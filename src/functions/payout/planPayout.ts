/**
 * Pure payout planner (#64): turns wallet UTxOs + recipients into an ordered chain of unsigned
 * transactions, each filled to the protocol size limit. No wallet, browser, network or Mesh.
 *
 * - Size comes from serializing the final TX with one placeholder witness per required key.
 * - Coin selection is our own (see `selectAndBuild`).
 * - TX k+1 may spend TX k's change; every hash is known before signing, so the whole plan exists
 *   before the first signature.
 */
import { blake2b } from "@noble/hashes/blake2.js";
import * as Address from "@evolution-sdk/evolution/Address";
import * as Assets from "@evolution-sdk/evolution/Assets";
import * as AuxiliaryDataHash from "@evolution-sdk/evolution/AuxiliaryDataHash";
import * as Metadata from "@evolution-sdk/evolution/Metadata";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import type * as TransactionBody from "@evolution-sdk/evolution/TransactionBody";
import * as TransactionHash from "@evolution-sdk/evolution/TransactionHash";
import type * as TxOut from "@evolution-sdk/evolution/TxOut";
import { MIN_LOVELACES_PER_WALLET } from "@/constants/common";
import type { StakeKey } from "@/@types";
import {
  PayoutPlanError,
  type PayoutPlan,
  type PlanPayoutParams,
  type PlannedTx,
  type PlannerAssets,
  type PlannerProtocolParams,
  type PlannerUtxo,
  type SkippedRecipient,
} from "./planTypes";
import {
  SIZE_MARGIN_BYTES,
  TX_CODEC,
  auxiliaryDataHexOfCbor,
  bodyHash,
  cborHeadLen,
  encodedValueSize,
  hexToBytes,
  makeBody,
  makeOutput,
  minFeeForSize,
  minLovelaceFor,
  minLovelaceForBytes,
  minUtxoOf,
  multiAssetBytes,
  outputFixedBytes,
  outputSize,
  parseAddress,
  placeholderWitnessSet,
  signedSize,
  sortInputs,
  txHashOfCbor,
  splitAssetsByValueSize,
  unsignedCbor,
  utxoRef,
  valueSize,
  witnessNeeds,
} from "./txMeasure";
import { AIRDROP_AUXILIARY_DATA_HEX, AIRDROP_TX_MESSAGE, CIP20_LABEL } from "./txMessage";

const LOVELACE = "lovelace";
const MAX_U64 = 2n ** 64n - 1n;
const HEX = /^[0-9a-f]*$/;
/**
 * Bytes one more input adds: transaction id, index and array growth (40), plus a vkey witness
 * (101), since HD wallets often receive the top-up at an address with a new payment key. A
 * reported ADA shortfall includes the fee for these, since the missing ADA arrives as a new
 * UTxO the TX must spend.
 */
const TOP_UP_INPUT_BYTES = 40 + 101;
/** verifyPlan's tolerance above the minimum fee, in bytes' worth of fee. */
const FEE_SLACK_BYTES = 128;
/** Bytes one more input adds to the body (transaction id, index, array growth). */
const INPUT_BYTES = 40;

/** One payment output: a recipient or the dev fee. */
export type PreparedPayment = {
  stakeKey: StakeKey | null;
  address: string;
  output: TxOut.TransactionOutput;
  /** Serialized size of `output`, cached. */
  outputBytes: number;
  lovelace: bigint;
  /** Paid token quantity (0 for lovelace payouts and the dev fee). */
  tokenQuantity: bigint;
  /** Amount in the payout unit (lovelace or token). */
  quantity: bigint;
  isDev: boolean;
};

export type BuildContext = {
  params: PlannerProtocolParams;
  changeAddress: Address.Address;
  changeAddressText: string;
  /** Bytes of a change output other than its value (see `outputFixedBytes`). */
  changeFixedBytes: number;
  tokenUnit: string;
  sizeLimit: number;
  sizeMargin: number;
  ttl?: bigint;
};

/**
 * A TX that fits, described without its body. Sizes during the search are computed from a
 * serialized skeleton plus exact CBOR arithmetic for the change outputs (building NFT-heavy
 * change through Evolution costs hundreds of ms per output); `materialize` builds the body of the
 * chosen TX and requires its serialized size to match.
 */
export type BuiltTx = {
  inputs: PlannerUtxo[];
  payments: readonly PreparedPayment[];
  fee: bigint;
  size: number;
  change: { lovelace: bigint; assets: PlannerAssets }[];
  witnesses: { vkey: number; bootstrap: number };
  /** Part of `fee` that is leftover dust (below min UTxO) with no input left to carry it. */
  dustToFee: bigint;
};

export type BuildResult =
  | { ok: true; tx: BuiltTx }
  | { ok: false; reason: "size"; size: number }
  /** `shortfall`: lovelace that, added as one more UTxO of the wallet, lets this TX be built. */
  | { ok: false; reason: "ada"; shortfall: bigint }
  | { ok: false; reason: "token"; shortfall: bigint };

type Evaluation =
  | { ok: true; tx: BuiltTx }
  | { ok: false; reason: "size"; size: number }
  /**
   * `deficit`: lovelace to add before this selection can make valid change (a separate ADA-only
   * change output when `dust`). `shortfall`: the least lovelace to add, as one more input, when
   * a sub-min remainder may go to the fee instead (no input left to carry it).
   */
  | { ok: false; reason: "short"; deficit: bigint; shortfall: bigint; dust: boolean };

const sumAssets = (utxos: readonly PlannerUtxo[]): PlannerAssets => {
  const total: PlannerAssets = {};
  for (const u of utxos) for (const [unit, q] of Object.entries(u.assets)) total[unit] = (total[unit] ?? 0n) + q;
  return total;
};

const assetCount = (u: PlannerUtxo) => Object.keys(u.assets).length;

type ChangeOut = { lovelace: bigint; assets: PlannerAssets; fixed: number };

/**
 * Builds one TX for `payments` from the cheapest inputs in `pool`, given the selected inputs.
 * Change = inputs − payments − fee, split so no output exceeds `maxValueSize`, each output at
 * least its min UTxO. The fee is iterated from 0 up to its fixed point
 * `fee >= minFeeA * (signedSize + margin) + minFeeB`.
 */
const evaluate = (
  ctx: BuildContext,
  selected: readonly PlannerUtxo[],
  payments: readonly PreparedPayment[],
  allowDustToFee: boolean,
): Evaluation => {
  const { params } = ctx;
  const inputs = sortInputs([...selected]);
  const inLovelace = inputs.reduce((s, u) => s + u.lovelace, 0n);
  const leftAssets = sumAssets(inputs);
  let payLovelace = 0n;
  for (const p of payments) {
    payLovelace += p.lovelace;
    if (p.tokenQuantity > 0n) leftAssets[ctx.tokenUnit] = (leftAssets[ctx.tokenUnit] ?? 0n) - p.tokenQuantity;
  }
  for (const [unit, q] of Object.entries(leftAssets)) {
    if (q < 0n) throw new Error(`selection is short of ${unit}`);
    if (q === 0n) delete leftAssets[unit];
  }
  const leftLovelace = inLovelace - payLovelace;
  // Change outputs other than their coin: fixed bytes, so each one's min ADA is exact arithmetic.
  const groups = splitAssetsByValueSize(leftAssets, params.maxValueSize).map((assets) => {
    const fixed = ctx.changeFixedBytes + multiAssetBytes(assets);
    return { assets, fixed, min: minLovelaceForBytes(fixed, params) };
  });
  const groupMinTotal = groups.reduce((s, g) => s + g.min, 0n);
  const adaOnlyMin = minLovelaceForBytes(ctx.changeFixedBytes, params);
  const needs = witnessNeeds(inputs);
  // Everything but the change and the fee, serialized once; the rest is CBOR arithmetic.
  const skeleton = signedSize(makeBody(inputs, payments.map((p) => p.output), 0n, ctx.ttl), placeholderWitnessSet(needs));
  const P = payments.length;
  const sizeOf = (fee: bigint, change: readonly ChangeOut[]) => {
    let size = skeleton - cborHeadLen(0n) + cborHeadLen(fee) - cborHeadLen(P) + cborHeadLen(P + change.length);
    for (const c of change) size += c.fixed + cborHeadLen(c.lovelace);
    return size;
  };
  // Least lovelace to add (as one more input) for this selection: change groups at their min
  // and the fee for that size; any remainder can be folded into a group or the fee.
  const shortfallOf = () => {
    const atMin = groups.map((g) => ({ lovelace: g.min, assets: g.assets, fixed: g.fixed }));
    let fee = 0n;
    for (let i = 0; i < 4; i++) fee = minFeeForSize(sizeOf(fee, atMin) + ctx.sizeMargin + TOP_UP_INPUT_BYTES, params);
    const missing = groupMinTotal + fee - leftLovelace;
    return missing > 0n ? missing : 1n;
  };

  let fee = 0n;
  for (let iteration = 0; iteration < 32; iteration++) {
    const changeLovelace = leftLovelace - fee;
    if (changeLovelace < groupMinTotal) {
      return { ok: false, reason: "short", deficit: groupMinTotal - changeLovelace, shortfall: shortfallOf(), dust: false };
    }
    const change: ChangeOut[] = groups.map((g) => ({ lovelace: g.min, assets: g.assets, fixed: g.fixed }));
    let rest = changeLovelace - groupMinTotal;
    let feeField = fee;
    let foldedDust = false;
    if (rest > 0n) {
      // A separate ADA-only output costs ~65 bytes; fold the rest into the last group instead
      // when that output alone would push the TX over the limit.
      const separateFits = !change.length || sizeOf(feeField, change) + ctx.changeFixedBytes + cborHeadLen(rest) + 1 <= ctx.sizeLimit;
      if (rest >= adaOnlyMin && separateFits) {
        change.push({ lovelace: rest, assets: {}, fixed: ctx.changeFixedBytes });
      } else if (change.length) {
        change[change.length - 1].lovelace += rest;
      } else if (allowDustToFee) {
        feeField += rest;
        foldedDust = true;
      } else {
        return { ok: false, reason: "short", deficit: adaOnlyMin - rest, shortfall: shortfallOf(), dust: true };
      }
      rest = 0n;
    }
    const size = sizeOf(feeField, change);
    const required = minFeeForSize(size + ctx.sizeMargin, params);
    if (feeField >= required) {
      if (size > ctx.sizeLimit) return { ok: false, reason: "size", size };
      for (const c of change) {
        const min = params.coinsPerUtxoByte * (160n + BigInt(c.fixed + cborHeadLen(c.lovelace)));
        // Only reachable when `rest` raised a group's lovelace encoding; ask for more ADA.
        if (c.lovelace < min) return { ok: false, reason: "short", deficit: min - c.lovelace, shortfall: shortfallOf(), dust: false };
      }
      return {
        ok: true,
        tx: {
          inputs,
          payments,
          fee: feeField,
          size,
          change: change.map(({ lovelace, assets }) => ({ lovelace, assets })),
          witnesses: { vkey: needs.vkeyHashes.length, bootstrap: needs.byronAddresses.length },
          // Everything above the minimum fee for the final size.
          dustToFee: foldedDust ? feeField - required : 0n,
        },
      };
    }
    fee = required > fee ? required : fee + 1n;
  }
  throw new Error("fee did not converge");
};

/** Builds the chosen TX's body and checks its serialized size against the computed one. */
export const materialize = (ctx: BuildContext, built: BuiltTx): TransactionBody.TransactionBody => {
  const outputs = [
    ...built.payments.map((p) => p.output),
    ...built.change.map((c) => makeOutput(ctx.changeAddress, c.lovelace, c.assets)),
  ];
  const body = makeBody(built.inputs, outputs, built.fee, ctx.ttl);
  const size = signedSize(body, placeholderWitnessSet(witnessNeeds(built.inputs)));
  if (size !== built.size) throw new PayoutPlanError("INTERNAL", `TX size model is off: ${size} bytes serialized, ${built.size} computed.`);
  return body;
};

/**
 * Coin selection + build for one TX.
 * Token payouts first take UTxOs holding the most of the token (fewest other assets on ties), so
 * the fewest inputs cover it. Lovelace then comes from UTxOs by the ADA they free: lovelace minus
 * the min ADA their native assets lock up in change (largest first, ADA-only first on ties).
 * Inputs are added only while the TX is short of lovelace.
 */
export const buildPayoutTx = (
  ctx: BuildContext,
  pool: readonly PlannerUtxo[],
  payments: readonly PreparedPayment[],
  required: readonly PlannerUtxo[] = [],
): BuildResult => {
  const selected: PlannerUtxo[] = [];
  const used = new Set<string>();
  const select = (u: PlannerUtxo) => {
    selected.push(u);
    used.add(utxoRef(u));
  };
  for (const u of required) if (!used.has(utxoRef(u))) select(u);

  const tokenNeeded = payments.reduce((s, p) => s + p.tokenQuantity, 0n);
  if (tokenNeeded > 0n) {
    const unit = ctx.tokenUnit;
    const candidates = pool
      .filter((u) => (u.assets[unit] ?? 0n) > 0n)
      .sort(
        (a, b) =>
          (b.assets[unit] > a.assets[unit] ? 1 : b.assets[unit] < a.assets[unit] ? -1 : 0) ||
          assetCount(a) - assetCount(b) ||
          (b.lovelace > a.lovelace ? 1 : b.lovelace < a.lovelace ? -1 : 0) ||
          (utxoRef(a) < utxoRef(b) ? -1 : 1),
      );
    let have = selected.reduce((s, u) => s + (u.assets[unit] ?? 0n), 0n);
    for (const u of candidates) {
      if (have >= tokenNeeded) break;
      if (used.has(utxoRef(u))) continue;
      select(u);
      have += u.assets[unit];
    }
    if (have < tokenNeeded) return { ok: false, reason: "token", shortfall: tokenNeeded - have };
  }

  // Lovelace an input frees (its coin minus the min ADA its assets lock up in change), per byte it
  // adds to the TX (the input itself plus those assets in change): NFT-heavy UTxOs free little
  // per byte, so they come after ADA-only ones of any size, and the TX stays within its limit.
  const freed = new Map<PlannerUtxo, { lovelace: bigint; perKb: bigint }>();
  for (const u of pool) {
    if (used.has(utxoRef(u))) continue;
    const assetBytes = multiAssetBytes(u.assets);
    const lovelace = u.lovelace - ctx.params.coinsPerUtxoByte * BigInt(assetBytes);
    freed.set(u, { lovelace, perKb: (lovelace * 1024n) / BigInt(INPUT_BYTES + assetBytes) });
  }
  const adaCandidates = [...freed.keys()].sort((a, b) => {
    const fa = freed.get(a)!;
    const fb = freed.get(b)!;
    return (
      (fb.perKb > fa.perKb ? 1 : fb.perKb < fa.perKb ? -1 : 0) ||
      (fb.lovelace > fa.lovelace ? 1 : fb.lovelace < fa.lovelace ? -1 : 0) ||
      assetCount(a) - assetCount(b) ||
      (utxoRef(a) < utxoRef(b) ? -1 : 1)
    );
  });
  // Rough fee cost of one more input (≈ 36-40 bytes, plus a witness if its key is new).
  const perInputFee = BigInt(ctx.params.minFeeA) * 48n;
  let cursor = 0;
  // Selection at the first point where only a sub-min-UTxO remainder was missing.
  let dustSnapshot: PlannerUtxo[] | null = null;
  for (;;) {
    const ev = evaluate(ctx, selected, payments, false);
    if (ev.ok) return ev;
    if (ev.reason === "size") return ev;
    if (ev.dust && !dustSnapshot) dustSnapshot = [...selected];
    let added = 0n;
    let addedCount = 0;
    while (cursor < adaCandidates.length && added < ev.deficit + perInputFee * BigInt(addedCount + 1)) {
      const u = adaCandidates[cursor++];
      select(u);
      added += u.lovelace;
      addedCount++;
    }
    if (addedCount === 0) {
      // No input left to carry a remainder below min UTxO: it goes to the fee instead. Try the
      // current selection, then the one where that first happened (later inputs may have brought
      // assets whose change needs more min ADA than the wallet has).
      // With the snapshot, first try adding back only the ADA-only UTxOs: they carry the
      // remainder as change without bringing assets.
      const inSnapshot = new Set(dustSnapshot ?? []);
      const snapshotPlusAda = dustSnapshot
        ? [...dustSnapshot, ...adaCandidates.filter((u) => !assetCount(u) && !inSnapshot.has(u))]
        : null;
      const attempts = [
        ...(ev.dust ? [selected] : []),
        ...(snapshotPlusAda && dustSnapshot && snapshotPlusAda.length > dustSnapshot.length ? [snapshotPlusAda] : []),
        ...(dustSnapshot ? [dustSnapshot] : []),
      ];
      let sizeFailure: Evaluation | null = null;
      for (const attempt of attempts) {
        const last = evaluate(ctx, attempt, payments, true);
        if (last.ok) return last;
        if (last.reason === "size") sizeFailure ??= last;
      }
      if (sizeFailure && sizeFailure.ok === false && sizeFailure.reason === "size") return sizeFailure;
      // Every input is selected, so `ev` holds the most lovelace this TX can have.
      return { ok: false, reason: "ada", shortfall: ev.shortfall };
    }
  }
};

const formatAda = (lovelace: bigint) => {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
};

/**
 * Whether a recipient address can be paid: a Shelley address whose payment part is a key. Byron
 * addresses and script payment credentials are left out (`unsupported-address`); anything that
 * doesn't parse fails the plan as invalid input.
 */
export const isPayableAddress = (address: string): boolean => {
  const parsed = typeof address === "string" ? parseAddress(address) : null;
  if (!parsed) return true; // not ours to skip: makePayment rejects it as invalid
  return parsed.kind === "shelley" && parsed.paymentKeyHash !== null;
};

/**
 * What's wrong with a TX's fee, or null: below the minimum for its size, above it by more than
 * the dust that had nowhere else to go (plus a few bytes' worth, as the fee converges while change
 * shrinks), or burning dust that could have been a change output: enough for the minimum UTxO and
 * the fee that output's own bytes add (#179).
 */
export const feeProblem = (
  t: { fee: bigint; minFee: bigint; dustToFee: bigint },
  params: PlannerProtocolParams,
  changeFixedBytes: number,
): string | null => {
  if (t.fee < t.minFee) return "is too low";
  // its bytes, with its coin's encoding, and the outputs array's length header if it grows (at
  // most one byte; else the bound is a byte loose)
  const changeOwnFee = BigInt(params.minFeeA) * BigInt(changeFixedBytes + cborHeadLen(t.dustToFee) + 1);
  if (t.dustToFee >= minLovelaceForBytes(changeFixedBytes, params) + changeOwnFee) return `burns ${t.dustToFee} lovelace that could be change`;
  if (t.fee > t.minFee + t.dustToFee + BigInt(params.minFeeA) * BigInt(FEE_SLACK_BYTES)) return `${t.fee} is above what it needs`;
  return null;
};

const invalid = (message: string, stakeKey?: StakeKey) =>
  new PayoutPlanError("INVALID_INPUT", message, stakeKey ? { stakeKey } : {});

const assertPositiveInt = (value: number, label: string) => {
  if (!Number.isSafeInteger(value) || value <= 0) throw invalid(`${label} must be a positive integer.`);
};

/**
 * Plausible ranges for the protocol parameters, far around every value Cardano has used: a value
 * outside them is a bad answer from the chain API (wrong field, wrong unit), and paying with it
 * could overpay fees or build TXs the node rejects. Not limits on the payout itself.
 */
const PARAM_RANGES = {
  maxTxSize: [4_096, 1_048_576],
  maxValueSize: [1_000, 1_048_576],
  minFeeA: [1, 1_000],
  minFeeB: [0, 10_000_000],
} as const;
const COINS_PER_UTXO_BYTE_RANGE = [1n, 100_000n] as const;

const assertPlausibleParams = (params: PlannerProtocolParams) => {
  for (const [name, [lo, hi]] of Object.entries(PARAM_RANGES)) {
    const value = params[name as keyof typeof PARAM_RANGES];
    if (value < lo || value > hi) throw invalid(`Protocol parameter ${name} looks wrong (${value}); not building TXs with it. Try again later.`);
  }
  const [lo, hi] = COINS_PER_UTXO_BYTE_RANGE;
  if (params.coinsPerUtxoByte < lo || params.coinsPerUtxoByte > hi) {
    throw invalid(`Protocol parameter coinsPerUtxoByte looks wrong (${params.coinsPerUtxoByte}); not building TXs with it. Try again later.`);
  }
};

const validateUnit = (unit: string, label: string) => {
  if (unit.length < 56 || unit.length > 120 || unit.length % 2 || !HEX.test(unit)) {
    throw invalid(`${label} is not a valid asset unit (policy id + asset name hex): ${unit}`);
  }
};

const isRecord = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const preparePool = (utxos: PlanPayoutParams["utxos"]): PlannerUtxo[] => {
  if (!Array.isArray(utxos)) throw invalid("Wallet UTxOs must be a list.");
  const seen = new Set<string>();
  const pool: PlannerUtxo[] = [];
  for (const u of utxos) {
    if (!isRecord(u) || typeof u.address !== "string" || !isRecord(u.assets) || typeof u.txHash !== "string") {
      throw invalid("Wallet UTxO is malformed (needs txHash, outputIndex, address, lovelace and assets).");
    }
    if (!/^[0-9a-f]{64}$/.test(u.txHash) || !Number.isSafeInteger(u.outputIndex) || u.outputIndex < 0 || u.outputIndex > 0xffff) {
      throw invalid(`Wallet UTxO ${u.txHash}#${u.outputIndex} has an invalid reference.`);
    }
    const ref = utxoRef(u);
    if (seen.has(ref)) throw invalid(`Wallet UTxO ${ref} is listed twice.`);
    seen.add(ref);
    if (typeof u.lovelace !== "bigint" || u.lovelace <= 0n || u.lovelace > MAX_U64) throw invalid(`Wallet UTxO ${ref} has an invalid lovelace amount.`);
    for (const [unit, q] of Object.entries(u.assets)) {
      validateUnit(unit, `Wallet UTxO ${ref} asset`);
      if (typeof q !== "bigint" || q <= 0n || q > MAX_U64) throw invalid(`Wallet UTxO ${ref} has an invalid ${unit} quantity.`);
    }
    // Reference scripts add a Conway fee the planner doesn't charge; anything but an explicit
    // `false` is treated as having one.
    if (u.hasScriptRef !== false) continue;
    const parsed = parseAddress(u.address);
    // Script-locked outputs need a script witness the wallet can't provide; skip them.
    if (!parsed || (parsed.kind === "shelley" && !parsed.paymentKeyHash)) continue;
    pool.push({ ...u, assets: { ...u.assets } });
  }
  return pool;
};

export type PreparedPlan = {
  ctx: BuildContext;
  /** Recipients to pay, in input order. */
  queue: PreparedPayment[];
  devPayment: PreparedPayment | null;
  /** Spendable wallet UTxOs (script-locked and reference-script outputs removed). */
  pool: PlannerUtxo[];
  /** UTxOs the first TX must spend (each also in `pool`). */
  required: PlannerUtxo[];
  skipped: SkippedRecipient[];
};

/** Validates the input and prepares outputs and the UTxO pool. Exported for tests. */
export const preparePlan = (input: PlanPayoutParams): PreparedPlan => {
  if (!isRecord(input) || !isRecord(input.protocolParams) || !Array.isArray(input.recipients) || typeof input.tokenUnit !== "string" || typeof input.changeAddress !== "string") {
    throw invalid("Payout input is malformed (needs utxos, changeAddress, protocolParams, recipients and tokenUnit).");
  }
  const { protocolParams: params, tokenUnit } = input;
  assertPositiveInt(params.maxTxSize, "maxTxSize");
  assertPositiveInt(params.maxValueSize, "maxValueSize");
  assertPositiveInt(params.minFeeA, "minFeeA");
  if (!Number.isSafeInteger(params.minFeeB) || params.minFeeB < 0) throw invalid("minFeeB must be a non-negative integer.");
  if (typeof params.coinsPerUtxoByte !== "bigint" || params.coinsPerUtxoByte <= 0n) throw invalid("coinsPerUtxoByte must be positive.");
  assertPlausibleParams(params);
  const sizeMargin = input.sizeMarginBytes ?? SIZE_MARGIN_BYTES;
  if (!Number.isSafeInteger(sizeMargin) || sizeMargin < 0 || sizeMargin >= params.maxTxSize) throw invalid("sizeMarginBytes is out of range.");
  if (tokenUnit !== LOVELACE) validateUnit(tokenUnit, "tokenUnit");
  // invalid_hereafter is a u64 slot; anything else serializes to bytes the ledger rejects.
  if (input.ttl !== undefined && (typeof input.ttl !== "bigint" || input.ttl < 0n || input.ttl > MAX_U64)) {
    throw invalid("ttl must be a slot number (bigint, 0 to 2^64 - 1).");
  }

  const change = parseAddress(input.changeAddress);
  if (!change || change.kind !== "shelley" || !change.paymentKeyHash) {
    throw invalid("Change address must be a Shelley base or enterprise address with a key payment credential.");
  }
  const networkId = change.networkId;

  const ctx: BuildContext = {
    params,
    changeAddress: change.address,
    changeAddressText: input.changeAddress,
    changeFixedBytes: outputFixedBytes(change.address),
    tokenUnit,
    sizeLimit: params.maxTxSize - sizeMargin,
    sizeMargin,
    ttl: input.ttl,
  };

  const makePayment = (
    stakeKey: StakeKey | null,
    address: string,
    quantity: bigint,
    isDev: boolean,
  ): PreparedPayment => {
    const who = isDev ? "Dev fee" : `Recipient ${stakeKey}`;
    const parsed = parseAddress(address);
    if (!parsed || parsed.kind !== "shelley") {
      throw invalid(`${who} address is not a supported Shelley base or enterprise address: ${address}`, stakeKey ?? undefined);
    }
    if (parsed.networkId !== networkId) throw invalid(`${who} address is on another network: ${address}`, stakeKey ?? undefined);
    if (tokenUnit === LOVELACE || isDev) {
      const output = makeOutput(parsed.address, quantity, {});
      const min = minUtxoOf(output, params);
      if (quantity < min) {
        throw invalid(`${who} gets ${formatAda(quantity)} ADA, below the ${formatAda(min)} ADA min UTxO for its address.`, stakeKey ?? undefined);
      }
      return { stakeKey, address, output, outputBytes: outputSize(output), lovelace: quantity, tokenQuantity: 0n, quantity, isDev };
    }
    const assets = { [tokenUnit]: quantity };
    const lovelace = minLovelaceFor(parsed.address, assets, params);
    const output = makeOutput(parsed.address, lovelace, assets);
    if (valueSize(lovelace, assets) > params.maxValueSize) throw invalid(`${who} output exceeds maxValueSize.`, stakeKey ?? undefined);
    return { stakeKey, address, output, outputBytes: outputSize(output), lovelace, tokenQuantity: quantity, quantity, isDev };
  };

  // Recipients. Skips match runBatchedPayout's getUnpaidRecipients: rows with a txHash, and
  // lovelace payouts below MIN_LOVELACES_PER_WALLET (0 and negatives included). Stricter where
  // getUnpaidRecipients would pay wrongly or twice: a stake key listed twice, or a payout that is
  // not a whole number of base units, fails the plan instead (merge or fix such rows first).
  // A resumed payout must carry each paid row's txHash (getUnpaidRecipients' paidStakeKeys).
  const skipped: SkippedRecipient[] = [];
  const queue: PreparedPayment[] = [];
  const seen = new Set<string>();
  for (const r of input.recipients) {
    if (!isRecord(r) || typeof r.stakeKey !== "string") throw invalid("Recipient is malformed (needs stakeKey, address and payout).");
  }
  // A stake key with any paid row counts as paid: another row for it is not paid again.
  const paidKeys = new Set(input.recipients.filter((r) => r.txHash && !r.isDev).map((r) => r.stakeKey));
  for (const r of input.recipients) {
    if (r.isDev) throw invalid("Pass the dev fee as `devFee`, not as a recipient.", r.stakeKey);
    if (r.txHash || paidKeys.has(r.stakeKey)) {
      skipped.push({ stakeKey: r.stakeKey, reason: "already-paid" });
      continue;
    }
    if (typeof r.address !== "string" || typeof r.payout !== "number") {
      throw invalid("Recipient is malformed (needs stakeKey, address and payout).", r.stakeKey);
    }
    if (tokenUnit === LOVELACE && r.payout < MIN_LOVELACES_PER_WALLET) {
      skipped.push({ stakeKey: r.stakeKey, reason: "below-min-lovelace" });
      continue;
    }
    // Token amounts above 2^53 can't be represented exactly in `payout: number`; refuse them.
    if (!Number.isSafeInteger(r.payout) || r.payout <= 0) throw invalid(`Recipient ${r.stakeKey} has an invalid payout: ${r.payout}`, r.stakeKey);
    if (seen.has(r.stakeKey)) throw invalid(`Recipient ${r.stakeKey} is listed twice.`, r.stakeKey);
    seen.add(r.stakeKey);
    if (!isPayableAddress(r.address)) {
      skipped.push({ stakeKey: r.stakeKey, reason: "unsupported-address" });
      continue;
    }
    queue.push(makePayment(r.stakeKey, r.address, BigInt(r.payout), false));
  }
  if (!queue.length) throw new PayoutPlanError("NOTHING_TO_PAY", "Nothing to pay: every recipient is already paid, below the minimum or at an address that can't be paid.");

  let devPayment: PreparedPayment | null = null;
  if (input.devFee) {
    if (!isRecord(input.devFee) || typeof input.devFee.address !== "string") throw invalid("Dev fee is malformed (needs address and lovelace).");
    assertPositiveInt(input.devFee.lovelace, "Dev fee lovelace");
    devPayment = makePayment(null, input.devFee.address, BigInt(input.devFee.lovelace), true);
  }

  const requiredRefs = new Set<string>();
  if (input.requiredInputs !== undefined) {
    const required = preparePool(input.requiredInputs);
    if (required.length !== input.requiredInputs.length) throw invalid("A required input can't be spent by this wallet (script-locked or with a reference script).");
    for (const u of required) requiredRefs.add(utxoRef(u));
  }
  if (!Array.isArray(input.utxos)) throw invalid("Wallet UTxOs must be a list.");
  const listed = input.utxos;
  const listedRefs = new Set(listed.map((u) => (isRecord(u) ? utxoRef(u) : "")));
  const pool = preparePool([...listed, ...(input.requiredInputs ?? []).filter((u) => !listedRefs.has(utxoRef(u)))]);
  const required = pool.filter((u) => requiredRefs.has(utxoRef(u)));

  // Up-front totals, so a short wallet fails before any building.
  const poolLovelace = pool.reduce((s, u) => s + u.lovelace, 0n);
  const outLovelace = queue.reduce((s, p) => s + p.lovelace, 0n) + (devPayment?.lovelace ?? 0n);
  if (tokenUnit !== LOVELACE) {
    const needed = queue.reduce((s, p) => s + p.tokenQuantity, 0n);
    const have = pool.reduce((s, u) => s + (u.assets[tokenUnit] ?? 0n), 0n);
    if (have < needed) {
      throw new PayoutPlanError("INSUFFICIENT_TOKEN", `Not enough tokens: ${needed - have} more needed.`, { tokenShortfall: needed - have });
    }
  }
  const minFee = minFeeForSize(0, params);
  if (poolLovelace < outLovelace + minFee) {
    // Same meaning as the builder's figure: enough to cover payouts and estimated fees.
    const payments = devPayment ? [devPayment, ...queue] : queue;
    const shortfall = outLovelace + estimateFees(payments, ctx) + BigInt(params.minFeeA) * BigInt(TOP_UP_INPUT_BYTES) - poolLovelace;
    throw new PayoutPlanError("INSUFFICIENT_ADA", adaMessage(shortfall), { lovelaceShortfall: shortfall });
  }
  return { ctx, queue, devPayment, pool, required, skipped };
};

/** Per-TX bytes besides the payment outputs: inputs, witnesses, change, and the CIP-20 message with its hash (#167). */
const TX_OVERHEAD_BYTES = 400 + AIRDROP_AUXILIARY_DATA_HEX.length / 2 + 35;

/** Fees for paying `payments` in full TXs, estimated from their output bytes plus per-TX overhead. */
const estimateFees = (payments: readonly PreparedPayment[], ctx: BuildContext): bigint => {
  const { minFeeA, minFeeB } = ctx.params;
  const bytes = payments.reduce((s, p) => s + p.outputBytes, 0);
  const txCount = Math.max(1, Math.ceil(bytes / (ctx.sizeLimit - TX_OVERHEAD_BYTES)));
  return BigInt(minFeeA) * BigInt(bytes + ctx.sizeMargin * txCount) + (BigInt(minFeeB) + BigInt(minFeeA) * BigInt(TX_OVERHEAD_BYTES)) * BigInt(txCount);
};

const adaMessage = (shortfall: bigint) =>
  `Not enough ADA: add ${formatAda(shortfall)} ADA to cover payouts, min ADA and network fees.`;

/**
 * The error for a TX that can't pay even its first recipient for lack of ADA or tokens. With
 * `all` (paying everyone left in one TX was probed) its shortfall is exact for this wallet; else
 * the first recipient's shortfall plus what the rest need, fees estimated from their bytes.
 */
const insufficient = (
  one: Exclude<BuildResult, { ok: true }>,
  all: Exclude<BuildResult, { ok: true }> | undefined,
  rest: readonly PreparedPayment[],
  ctx: BuildContext,
): PayoutPlanError => {
  if (one.reason === "token" || all?.reason === "token") {
    const shortfall = all?.reason === "token" ? all.shortfall : (one as { shortfall: bigint }).shortfall + rest.reduce((s, p) => s + p.tokenQuantity, 0n);
    return new PayoutPlanError("INSUFFICIENT_TOKEN", `Not enough tokens: ${shortfall} more needed.`, { tokenShortfall: shortfall });
  }
  let shortfall: bigint;
  if (all?.reason === "ada") {
    shortfall = all.shortfall;
  } else {
    const fees = rest.length ? estimateFees(rest, ctx) : 0n;
    shortfall = (one as { shortfall: bigint }).shortfall + rest.reduce((s, p) => s + p.lovelace, 0n) + fees;
  }
  return new PayoutPlanError("INSUFFICIENT_ADA", adaMessage(shortfall), { lovelaceShortfall: shortfall });
};

/**
 * Plans the whole payout. Throws `PayoutPlanError` with a code the UI can show:
 * NOTHING_TO_PAY, INSUFFICIENT_ADA (with `lovelaceShortfall`), INSUFFICIENT_TOKEN,
 * RECIPIENT_TOO_LARGE, INVALID_INPUT.
 */
export const planPayout = (input: PlanPayoutParams): PayoutPlan => {
  const prepared = preparePlan(input);
  const { ctx, queue, devPayment, skipped, required } = prepared;
  let pool = prepared.pool;
  const allRecipients = queue;
  const txs: PlannedTx[] = [];
  let remaining = queue;
  while (remaining.length) {
    const dev = txs.length === 0 ? devPayment : null;
    const paymentsFor = (n: number) => (dev ? [dev, ...remaining.slice(0, n)] : remaining.slice(0, n));

    // Find the largest n that fits. Invariants: n = lo fits (0 = nothing yet); n = hiFail does not
    // fit, either probed, or `cap` (those outputs alone exceed the limit), or remaining.length + 1
    // (past the end). The search starts at the previous TX's count, since payouts are usually
    // similar, and gallops outward before bisecting.
    const N = remaining.length;
    let smallestOutput = Infinity;
    let sampleBytes = 0;
    for (const p of remaining) if (p.outputBytes < smallestOutput) smallestOutput = p.outputBytes;
    const cap = Math.floor(ctx.sizeLimit / smallestOutput) + 1;
    let lo = 0;
    let best: BuiltTx | null = null;
    let hiFail = Math.min(N + 1, cap);
    const failures = new Map<number, Exclude<BuildResult, { ok: true }>>();
    const tryN = (n: number) => {
      const result = buildPayoutTx(ctx, pool, paymentsFor(n), txs.length === 0 ? required : []);
      if (result.ok) {
        if (n > lo) {
          lo = n;
          best = result.tx;
        }
        return true;
      }
      failures.set(n, result);
      if (n < hiFail) hiFail = n;
      return false;
    };
    const sample = remaining.slice(0, Math.min(N, 50));
    for (const p of sample) sampleBytes += p.outputBytes;
    const estimate = txs.length
      ? txs[txs.length - 1].recipients.length
      : Math.floor((ctx.sizeLimit - 400) / (sampleBytes / sample.length));
    const guess = Math.max(1, Math.min(estimate, hiFail - 1));
    const restBytes = remaining.reduce((s, p) => s + p.outputBytes, 0);
    const allFitByBytes = restBytes <= ctx.sizeLimit;
    if (tryN(guess)) {
      for (let step = 1; hiFail - lo > 1; step *= 2) {
        if (!tryN(Math.min(lo + step, hiFail - 1))) break;
      }
    } else if (failures.get(guess)!.reason !== "size" && (guess === N || (allFitByBytes && !tryN(N) && failures.get(N)!.reason !== "size"))) {
      // Short of ADA or tokens even when paying everyone left in one TX, with every input
      // selected. Splitting them over more TXs only adds fees, so stop instead of searching.
      const all = failures.get(N)!;
      throw insufficient(all, all, [], ctx);
    } else {
      for (let step = 1; hiFail - lo > 1; step *= 2) {
        if (tryN(Math.max(hiFail - step, lo + 1))) break;
      }
    }
    while (hiFail - lo > 1) tryN(Math.floor((lo + hiFail) / 2));
    // Size grows with n, but the ADA needed does not: paying all but a few token recipients
    // leaves token change that needs its own min ADA, which paying everyone left does not. So
    // when the first misfit was short of ADA (not of space), also try paying everyone left.
    const firstMisfit = failures.get(hiFail);
    if (lo < N && firstMisfit && firstMisfit.reason !== "size" && !failures.has(N) && allFitByBytes) tryN(N);
    if (!best || lo === 0) {
      const one = failures.get(1)!;
      const all = failures.get(N);
      if (one.reason === "size") {
        const r = remaining[0];
        throw new PayoutPlanError(
          "RECIPIENT_TOO_LARGE",
          `Recipient ${r.stakeKey} can't fit in one transaction with the inputs it needs (${one.size} bytes > ${ctx.sizeLimit}): the wallet's ADA sits in UTxOs that carry many other assets. Send ADA to this wallet as a plain ADA-only payment and try again.`,
          { stakeKey: r.stakeKey ?? undefined },
        );
      }
      throw insufficient(one, all, remaining.slice(1), ctx);
    }
    // Packing is maximal: one more recipient no longer fits (or everyone left is paid).
    if (lo !== N && hiFail !== lo + 1) throw new PayoutPlanError("INTERNAL", "Packing search ended early.");
    const built: BuiltTx = best;
    const body = materialize(ctx, built);

    const cbor = unsignedCbor(body);
    const txHash = txHashOfCbor(cbor);
    if (txHash !== bodyHash(body)) throw new PayoutPlanError("INTERNAL", "Body hash differs from the serialized body.");
    const payments = paymentsFor(lo);
    const changeStart = payments.length;
    const changeUtxos: PlannerUtxo[] = built.change.map((c, i) => ({
      txHash,
      outputIndex: changeStart + i,
      address: ctx.changeAddressText,
      lovelace: c.lovelace,
      assets: c.assets,
      hasScriptRef: false,
    }));
    txs.push({
      index: txs.length,
      cbor,
      txHash,
      size: built.size,
      maxSignedSize: built.size + ctx.sizeMargin,
      fee: built.fee,
      recipients: payments
        .map((p, outputIndex) => ({ p, outputIndex }))
        .filter(({ p }) => !p.isDev)
        .map(({ p, outputIndex }) => ({
          stakeKey: p.stakeKey!,
          address: p.address,
          quantity: p.quantity,
          lovelace: p.lovelace,
          outputIndex,
        })),
      devFee: dev ? { address: dev.address, lovelace: dev.lovelace, outputIndex: 0 } : null,
      inputs: built.inputs,
      change: changeUtxos,
      witnesses: built.witnesses,
      dustToFee: built.dustToFee,
    });
    const spent = new Set(built.inputs.map(utxoRef));
    pool = [...pool.filter((u) => !spent.has(utxoRef(u))), ...changeUtxos];
    remaining = remaining.slice(lo);
  }

  const plan: PayoutPlan = {
    txs,
    skipped,
    sizeLimit: ctx.sizeLimit,
    totals: {
      txCount: txs.length,
      recipientCount: allRecipients.length,
      fees: txs.reduce((s, t) => s + t.fee, 0n),
      quantity: allRecipients.reduce((s, p) => s + p.quantity, 0n),
      recipientLovelace: allRecipients.reduce((s, p) => s + p.lovelace, 0n),
      devFeeLovelace: devPayment?.lovelace ?? 0n,
      lovelaceNeeded: 0n,
    },
  };
  plan.totals.lovelaceNeeded = plan.totals.recipientLovelace + plan.totals.devFeeLovelace + plan.totals.fees;
  verifyPlan(plan, prepared, ctx, allRecipients, devPayment);
  return plan;
};

/**
 * Independent re-check of the finished plan from the serialized TXs: hashes, value conservation
 * per TX, output limits, sizes and fees, and that every recipient is paid exactly once.
 */
const verifyPlan = (
  plan: PayoutPlan,
  prepared: PreparedPlan,
  ctx: BuildContext,
  recipients: readonly PreparedPayment[],
  devPayment: PreparedPayment | null,
) => {
  const fail = (message: string) => {
    throw new PayoutPlanError("INTERNAL", `Plan self-check failed: ${message}`);
  };
  const { params } = ctx;
  // Only what the planner may spend: a UTxO left out of the pool (script, reference script) must
  // never show up as an input.
  const known = new Map<string, PlannerUtxo>(prepared.pool.map((u) => [utxoRef(u), u]));
  if (prepared.required.length) {
    const first = new Set(plan.txs[0]?.inputs.map(utxoRef));
    for (const u of prepared.required) if (!first.has(utxoRef(u))) fail(`TX 0 doesn't spend required input ${utxoRef(u)}`);
  }
  const spent = new Set<string>();
  const paid = new Map<string, number>();
  const expectedBy = new Map(recipients.map((p) => [p.stakeKey, p]));
  let devCount = 0;
  for (const planned of plan.txs) {
    const tx = Transaction.fromCBORHex(planned.cbor);
    if (txHashOfCbor(planned.cbor) !== planned.txHash) fail(`TX ${planned.index} hash mismatch`);
    if (Transaction.toCBORHex(tx, TX_CODEC) !== planned.cbor) fail(`TX ${planned.index} is not canonical CBOR`);
    if (tx.witnessSet.vkeyWitnesses?.length || tx.witnessSet.bootstrapWitnesses?.length) fail("unsigned TX carries witnesses");
    checkAirdropMessage(planned, tx, fail);
    let balance: PlannerAssets = {};
    let lovelace = 0n;
    for (const ref of tx.body.inputs) {
      const key = `${TransactionHash.toHex(ref.transactionId)}#${Number(ref.index)}`;
      const utxo = known.get(key);
      if (!utxo) fail(`TX ${planned.index} spends unknown ${key}`);
      if (spent.has(key)) fail(`${key} is spent twice`);
      spent.add(key);
      lovelace += utxo!.lovelace;
      for (const [u, q] of Object.entries(utxo!.assets)) balance[u] = (balance[u] ?? 0n) + q;
    }
    lovelace -= tx.body.fee;
    tx.body.outputs.forEach((out, index) => {
      const outLovelace = out.assets.lovelace;
      lovelace -= outLovelace;
      const units = outputAssets(out);
      for (const [unit, q] of Object.entries(units)) balance[unit] = (balance[unit] ?? 0n) - q;
      if (Object.values(units).some((q) => q > MAX_U64) || outLovelace > MAX_U64) fail(`TX ${planned.index} output ${index} exceeds u64`);
      if (encodedValueSize(out.assets) > params.maxValueSize) fail(`TX ${planned.index} output ${index} exceeds maxValueSize`);
      if (outLovelace < minUtxoOf(out, params)) fail(`TX ${planned.index} output ${index} is below min UTxO`);
    });
    if (lovelace !== 0n) fail(`TX ${planned.index} lovelace is not conserved (${lovelace})`);
    balance = Object.fromEntries(Object.entries(balance).filter(([, q]) => q !== 0n));
    if (Object.keys(balance).length) fail(`TX ${planned.index} assets are not conserved`);
    const witnessSet = placeholderWitnessSet(witnessNeeds(planned.inputs));
    const size = signedSize(tx.body, witnessSet, TX_CODEC);
    if (size !== planned.size || size > ctx.sizeLimit) fail(`TX ${planned.index} size ${size} exceeds ${ctx.sizeLimit}`);
    // dust goes to the fee only when there is no change to fold it into
    if (planned.dustToFee > 0n && planned.change.length) fail(`TX ${planned.index} folds dust into the fee but has change`);
    const feeIssue = feeProblem({ fee: tx.body.fee, minFee: minFeeForSize(size + ctx.sizeMargin, params), dustToFee: planned.dustToFee }, params, ctx.changeFixedBytes);
    if (feeIssue) fail(`TX ${planned.index} fee ${feeIssue}`);
    // Every output has exactly one role, checked by address and value: dev fee (TX 0, output 0),
    // a listed recipient, or change to the change address.
    const roles = new Map<number, PreparedPayment>();
    if (planned.devFee) {
      devCount++;
      if (planned.index !== 0 || planned.devFee.outputIndex !== 0 || !devPayment) fail("dev fee output misplaced");
      roles.set(0, devPayment!);
    }
    for (const r of planned.recipients) {
      const expected = expectedBy.get(r.stakeKey);
      if (!expected) fail(`TX ${planned.index} pays an unknown recipient ${r.stakeKey}`);
      if (roles.has(r.outputIndex)) fail(`TX ${planned.index} output ${r.outputIndex} has two roles`);
      roles.set(r.outputIndex, expected!);
      paid.set(r.stakeKey, (paid.get(r.stakeKey) ?? 0) + 1);
    }
    const paymentCount = roles.size;
    if ([...roles.keys()].some((i) => i >= paymentCount)) fail(`TX ${planned.index} payment outputs are not first`);
    if (tx.body.outputs.length - paymentCount !== planned.change.length) fail(`TX ${planned.index} change count mismatch`);
    const changeBech32 = Address.toBech32(ctx.changeAddress);
    tx.body.outputs.forEach((out, index) => {
      const address = Address.toBech32(out.address);
      const units = outputAssets(out);
      const role = roles.get(index);
      if (!role) {
        if (address !== changeBech32) fail(`TX ${planned.index} output ${index} is neither a payment nor change`);
        // only change can be spent by a later TX (the chain), never a payment (#179)
        known.set(`${planned.txHash}#${index}`, {
          txHash: planned.txHash,
          outputIndex: index,
          address: "",
          lovelace: out.assets.lovelace,
          assets: units,
          hasScriptRef: false,
        });
        return;
      }
      if (address !== Address.toBech32(role.output.address)) fail(`TX ${planned.index} output ${index} goes to the wrong address`);
      const tokenUnits = Object.keys(units);
      if (role.tokenQuantity > 0n) {
        if (tokenUnits.length !== 1 || units[ctx.tokenUnit] !== role.tokenQuantity) fail(`TX ${planned.index} output ${index} token amount mismatch`);
        if (out.assets.lovelace !== role.lovelace) fail(`TX ${planned.index} output ${index} min ADA mismatch`);
      } else if (tokenUnits.length || out.assets.lovelace !== role.lovelace) {
        fail(`TX ${planned.index} output ${index} lovelace amount mismatch`);
      }
    });
  }
  if (devPayment && devCount !== 1) fail("dev fee not paid exactly once");
  if (!devPayment && devCount) fail("unexpected dev fee");
  if (paid.size !== recipients.length || [...paid.values()].some((n) => n !== 1)) fail("a recipient is not paid exactly once");
};

/** The same independent re-check `planPayout` runs on its plan, for a plan of these inputs. */
export const verifyPayoutPlan = (plan: PayoutPlan, input: PlanPayoutParams): void => {
  const prepared = preparePlan(input);
  verifyPlan(plan, prepared, prepared.ctx, prepared.queue, prepared.devPayment);
};

/**
 * The TX carries exactly the CIP-20 airdrop message (#167): its auxiliary data bytes are the
 * expected ones, decode to `{ 674: { msg: [AIRDROP_TX_MESSAGE] } }`, and the body's
 * `auxiliary_data_hash` is the blake2b-256 of those bytes as they appear in the TX.
 */
const checkAirdropMessage = (planned: PlannedTx, tx: Transaction.Transaction, fail: (message: string) => never) => {
  const auxHex = auxiliaryDataHexOfCbor(planned.cbor);
  if (auxHex !== AIRDROP_AUXILIARY_DATA_HEX) fail(`TX ${planned.index} does not carry the airdrop message`);
  const metadata = tx.auxiliaryData?.metadata;
  const msg = metadata && Metadata.size(metadata) === 1 ? Metadata.get(metadata, CIP20_LABEL) : undefined;
  const lines = msg instanceof Map && msg.size === 1 ? msg.get("msg") : undefined;
  if (!Array.isArray(lines) || lines.length !== 1 || lines[0] !== AIRDROP_TX_MESSAGE) fail(`TX ${planned.index} message is not the airdrop message`);
  const hash = tx.body.auxiliaryDataHash;
  const actual = Array.from(blake2b(hexToBytes(auxHex), { dkLen: 32 }), (b) => b.toString(16).padStart(2, "0")).join("");
  if (!hash || AuxiliaryDataHash.toHex(hash) !== actual) fail(`TX ${planned.index} auxiliary data hash mismatch`);
};

/** Native assets of an output, keyed by unit. */
const outputAssets = (out: TxOut.TransactionOutput): PlannerAssets => {
  const units: PlannerAssets = {};
  for (const unit of Assets.getUnits(out.assets)) {
    if (unit !== LOVELACE) units[unit] = Assets.getByUnit(out.assets, unit);
  }
  return units;
};

