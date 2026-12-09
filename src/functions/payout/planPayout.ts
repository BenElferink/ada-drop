/**
 * Pure payout planner (#64): turns wallet UTxOs + recipients into an ordered chain of unsigned
 * transactions, each filled to the protocol size limit. No wallet, browser, network or Mesh.
 *
 * - Size comes from serializing the final TX with one placeholder witness per required key.
 * - Coin selection is our own (see `selectAndBuild`).
 * - TX k+1 may spend TX k's change; every hash is known before signing, so the whole plan exists
 *   before the first signature.
 */
import * as Address from "@evolution-sdk/evolution/Address";
import * as Assets from "@evolution-sdk/evolution/Assets";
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
  bodyHash,
  makeBody,
  makeOutput,
  minFeeForSize,
  minLovelaceFor,
  minUtxoOf,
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

const LOVELACE = "lovelace";
const MAX_U64 = 2n ** 64n - 1n;
const HEX = /^[0-9a-f]*$/;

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
  tokenUnit: string;
  sizeLimit: number;
  sizeMargin: number;
  ttl?: bigint;
};

export type BuiltTx = {
  body: TransactionBody.TransactionBody;
  inputs: PlannerUtxo[];
  outputs: TxOut.TransactionOutput[];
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
  | { ok: false; reason: "ada"; shortfall: bigint }
  | { ok: false; reason: "token"; shortfall: bigint };

type Evaluation =
  | { ok: true; tx: BuiltTx }
  | { ok: false; reason: "size"; size: number }
  | { ok: false; reason: "short"; deficit: bigint; dust: boolean };

const sumAssets = (utxos: readonly PlannerUtxo[]): PlannerAssets => {
  const total: PlannerAssets = {};
  for (const u of utxos) for (const [unit, q] of Object.entries(u.assets)) total[unit] = (total[unit] ?? 0n) + q;
  return total;
};

const assetCount = (u: PlannerUtxo) => Object.keys(u.assets).length;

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
  const groups = splitAssetsByValueSize(leftAssets, params.maxValueSize);
  const groupMins = groups.map((g) => minLovelaceFor(ctx.changeAddress, g, params));
  const groupMinTotal = groupMins.reduce((s, v) => s + v, 0n);
  const needs = witnessNeeds(inputs);
  const witnessSet = placeholderWitnessSet(needs);
  const paymentOutputs = payments.map((p) => p.output);

  let fee = 0n;
  for (let iteration = 0; iteration < 32; iteration++) {
    const changeLovelace = leftLovelace - fee;
    if (changeLovelace < groupMinTotal) {
      return { ok: false, reason: "short", deficit: groupMinTotal - changeLovelace, dust: false };
    }
    const change = groups.map((assets, i) => ({ lovelace: groupMins[i], assets }));
    let rest = changeLovelace - groupMinTotal;
    let feeField = fee;
    let foldedDust = false;
    if (rest > 0n) {
      const adaOnlyMin = minUtxoOf(makeOutput(ctx.changeAddress, rest, {}), params);
      if (rest >= adaOnlyMin) {
        change.push({ lovelace: rest, assets: {} });
      } else if (change.length) {
        change[change.length - 1].lovelace += rest;
      } else if (allowDustToFee) {
        feeField += rest;
        foldedDust = true;
      } else {
        return { ok: false, reason: "short", deficit: adaOnlyMin - rest, dust: true };
      }
      rest = 0n;
    }
    const changeOutputs = change.map((c) => makeOutput(ctx.changeAddress, c.lovelace, c.assets));
    const outputs = [...paymentOutputs, ...changeOutputs];
    const body = makeBody(inputs, outputs, feeField, ctx.ttl);
    const size = signedSize(body, witnessSet);
    const required = minFeeForSize(size + ctx.sizeMargin, params);
    if (feeField >= required) {
      if (size > ctx.sizeLimit) return { ok: false, reason: "size", size };
      for (let i = 0; i < changeOutputs.length; i++) {
        if (change[i].lovelace < minUtxoOf(changeOutputs[i], params)) {
          // Only reachable when `rest` raised a group's lovelace encoding; ask for more ADA.
          return { ok: false, reason: "short", deficit: minUtxoOf(changeOutputs[i], params) - change[i].lovelace, dust: false };
        }
      }
      return {
        ok: true,
        tx: {
          body,
          inputs,
          outputs,
          fee: feeField,
          size,
          change,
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

/**
 * Coin selection + build for one TX.
 * Token payouts first take UTxOs holding the token, fewest other assets first. Lovelace then
 * comes from ADA-only UTxOs (largest first), then UTxOs with the fewest assets. Inputs are added
 * only while the TX is short of lovelace.
 */
export const buildPayoutTx = (
  ctx: BuildContext,
  pool: readonly PlannerUtxo[],
  payments: readonly PreparedPayment[],
): BuildResult => {
  const selected: PlannerUtxo[] = [];
  const used = new Set<string>();
  const select = (u: PlannerUtxo) => {
    selected.push(u);
    used.add(utxoRef(u));
  };

  const tokenNeeded = payments.reduce((s, p) => s + p.tokenQuantity, 0n);
  if (tokenNeeded > 0n) {
    const unit = ctx.tokenUnit;
    const candidates = pool
      .filter((u) => (u.assets[unit] ?? 0n) > 0n)
      .sort(
        (a, b) =>
          assetCount(a) - assetCount(b) ||
          (b.assets[unit] > a.assets[unit] ? 1 : b.assets[unit] < a.assets[unit] ? -1 : 0) ||
          (b.lovelace > a.lovelace ? 1 : b.lovelace < a.lovelace ? -1 : 0) ||
          (utxoRef(a) < utxoRef(b) ? -1 : 1),
      );
    let have = 0n;
    for (const u of candidates) {
      if (have >= tokenNeeded) break;
      select(u);
      have += u.assets[unit];
    }
    if (have < tokenNeeded) return { ok: false, reason: "token", shortfall: tokenNeeded - have };
  }

  const adaCandidates = pool
    .filter((u) => !used.has(utxoRef(u)))
    .sort(
      (a, b) =>
        assetCount(a) - assetCount(b) ||
        (b.lovelace > a.lovelace ? 1 : b.lovelace < a.lovelace ? -1 : 0) ||
        (utxoRef(a) < utxoRef(b) ? -1 : 1),
    );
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
      const attempts = [...(ev.dust ? [selected] : []), ...(dustSnapshot ? [dustSnapshot] : [])];
      let sizeFailure: Evaluation | null = null;
      for (const attempt of attempts) {
        const last = evaluate(ctx, attempt, payments, true);
        if (last.ok) return last;
        if (last.reason === "size") sizeFailure ??= last;
      }
      if (sizeFailure && sizeFailure.ok === false && sizeFailure.reason === "size") return sizeFailure;
      return { ok: false, reason: "ada", shortfall: ev.deficit };
    }
  }
};

const formatAda = (lovelace: bigint) => {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
};

const invalid = (message: string, stakeKey?: StakeKey) =>
  new PayoutPlanError("INVALID_INPUT", message, stakeKey ? { stakeKey } : {});

const assertPositiveInt = (value: number, label: string) => {
  if (!Number.isSafeInteger(value) || value <= 0) throw invalid(`${label} must be a positive integer.`);
};

const validateUnit = (unit: string, label: string) => {
  if (unit.length < 56 || unit.length > 120 || unit.length % 2 || !HEX.test(unit)) {
    throw invalid(`${label} is not a valid asset unit (policy id + asset name hex): ${unit}`);
  }
};

const preparePool = (utxos: PlanPayoutParams["utxos"]): PlannerUtxo[] => {
  const seen = new Set<string>();
  const pool: PlannerUtxo[] = [];
  for (const u of utxos) {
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
  skipped: SkippedRecipient[];
};

/** Validates the input and prepares outputs and the UTxO pool. Exported for tests. */
export const preparePlan = (input: PlanPayoutParams): PreparedPlan => {
  const { protocolParams: params, tokenUnit } = input;
  assertPositiveInt(params.maxTxSize, "maxTxSize");
  assertPositiveInt(params.maxValueSize, "maxValueSize");
  assertPositiveInt(params.minFeeA, "minFeeA");
  if (!Number.isSafeInteger(params.minFeeB) || params.minFeeB < 0) throw invalid("minFeeB must be a non-negative integer.");
  if (typeof params.coinsPerUtxoByte !== "bigint" || params.coinsPerUtxoByte <= 0n) throw invalid("coinsPerUtxoByte must be positive.");
  const sizeMargin = input.sizeMarginBytes ?? SIZE_MARGIN_BYTES;
  if (!Number.isSafeInteger(sizeMargin) || sizeMargin < 0 || sizeMargin >= params.maxTxSize) throw invalid("sizeMarginBytes is out of range.");
  if (tokenUnit !== LOVELACE) validateUnit(tokenUnit, "tokenUnit");

  const change = parseAddress(input.changeAddress);
  if (!change || change.kind !== "shelley" || !change.paymentKeyHash) {
    throw invalid("Change address must be a Shelley base or enterprise address with a key payment credential.");
  }
  const networkId = change.networkId;

  const ctx: BuildContext = {
    params,
    changeAddress: change.address,
    changeAddressText: input.changeAddress,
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

  // Recipients: same skip rules as runBatchedPayout's getUnpaidRecipients.
  const skipped: SkippedRecipient[] = [];
  const queue: PreparedPayment[] = [];
  const seen = new Set<string>();
  for (const r of input.recipients) {
    if (r.isDev) throw invalid("Pass the dev fee as `devFee`, not as a recipient.", r.stakeKey);
    if (r.txHash) {
      skipped.push({ stakeKey: r.stakeKey, reason: "already-paid" });
      continue;
    }
    if (!Number.isSafeInteger(r.payout) || r.payout <= 0) throw invalid(`Recipient ${r.stakeKey} has an invalid payout: ${r.payout}`, r.stakeKey);
    if (tokenUnit === LOVELACE && r.payout < MIN_LOVELACES_PER_WALLET) {
      skipped.push({ stakeKey: r.stakeKey, reason: "below-min-lovelace" });
      continue;
    }
    if (seen.has(r.stakeKey)) throw invalid(`Recipient ${r.stakeKey} is listed twice.`, r.stakeKey);
    seen.add(r.stakeKey);
    queue.push(makePayment(r.stakeKey, r.address, BigInt(r.payout), false));
  }
  if (!queue.length) throw new PayoutPlanError("NOTHING_TO_PAY", "Nothing to pay: every recipient is already paid or below the minimum.");

  let devPayment: PreparedPayment | null = null;
  if (input.devFee) {
    assertPositiveInt(input.devFee.lovelace, "Dev fee lovelace");
    devPayment = makePayment(null, input.devFee.address, BigInt(input.devFee.lovelace), true);
  }

  const pool = preparePool(input.utxos);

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
    const shortfall = outLovelace + minFee - poolLovelace;
    throw new PayoutPlanError("INSUFFICIENT_ADA", `Not enough ADA: at least ${formatAda(shortfall)} ADA more is needed.`, { lovelaceShortfall: shortfall });
  }
  return { ctx, queue, devPayment, pool, skipped };
};

/**
 * Plans the whole payout. Throws `PayoutPlanError` with a code the UI can show:
 * NOTHING_TO_PAY, INSUFFICIENT_ADA (with `lovelaceShortfall`), INSUFFICIENT_TOKEN,
 * RECIPIENT_TOO_LARGE, INVALID_INPUT.
 */
export const planPayout = (input: PlanPayoutParams): PayoutPlan => {
  const prepared = preparePlan(input);
  const { ctx, queue, devPayment, skipped } = prepared;
  let pool = prepared.pool;
  const allRecipients = queue;
  const txs: PlannedTx[] = [];
  let remaining = queue;
  while (remaining.length) {
    const dev = txs.length === 0 ? devPayment : null;
    const paymentsFor = (n: number) => (dev ? [dev, ...remaining.slice(0, n)] : remaining.slice(0, n));
    const probe = (n: number): Extract<BuildResult, { ok: true } | { reason: "size" }> => {
      const result = buildPayoutTx(ctx, pool, paymentsFor(n));
      if (result.ok || result.reason === "size") return result;
      const rest = remaining.slice(n);
      if (result.reason === "token") {
        const shortfall = result.shortfall + rest.reduce((s, p) => s + p.tokenQuantity, 0n);
        throw new PayoutPlanError("INSUFFICIENT_TOKEN", `Not enough tokens: at least ${shortfall} more needed.`, { tokenShortfall: shortfall });
      }
      const shortfall = result.shortfall + rest.reduce((s, p) => s + p.lovelace, 0n);
      throw new PayoutPlanError("INSUFFICIENT_ADA", `Not enough ADA: at least ${formatAda(shortfall)} ADA more is needed (payouts, min ADA and network fees).`, { lovelaceShortfall: shortfall });
    };

    // Find the largest n that fits. Invariants: n = lo fits (0 = nothing yet); n = hiFail does not
    // fit, either probed, or `cap` (those outputs alone exceed the limit), or remaining.length + 1
    // (past the end). The search starts at the previous TX's count, since payouts are usually
    // similar, and gallops outward before bisecting.
    let smallestOutput = Infinity;
    let sampleBytes = 0;
    for (const p of remaining) if (p.outputBytes < smallestOutput) smallestOutput = p.outputBytes;
    const cap = Math.floor(ctx.sizeLimit / smallestOutput) + 1;
    let lo = 0;
    let best: BuiltTx | null = null;
    let hiFail = Math.min(remaining.length + 1, cap);
    let oneFailSize = 0;
    const tryN = (n: number) => {
      const result = probe(n);
      if (result.ok) {
        if (n > lo) {
          lo = n;
          best = result.tx;
        }
        return true;
      }
      if (n === 1) oneFailSize = result.size;
      if (n < hiFail) hiFail = n;
      return false;
    };
    const sample = remaining.slice(0, Math.min(remaining.length, 50));
    for (const p of sample) sampleBytes += p.outputBytes;
    const estimate = txs.length
      ? txs[txs.length - 1].recipients.length
      : Math.floor((ctx.sizeLimit - 400) / (sampleBytes / sample.length));
    const guess = Math.max(1, Math.min(estimate, hiFail - 1));
    if (tryN(guess)) {
      for (let step = 1; hiFail - lo > 1; step *= 2) {
        if (!tryN(Math.min(lo + step, hiFail - 1))) break;
      }
    } else {
      for (let step = 1; hiFail - lo > 1; step *= 2) {
        if (tryN(Math.max(hiFail - step, lo + 1))) break;
      }
    }
    while (hiFail - lo > 1) tryN(Math.floor((lo + hiFail) / 2));
    if (!best || lo === 0) {
      const r = remaining[0];
      throw new PayoutPlanError(
        "RECIPIENT_TOO_LARGE",
        `Recipient ${r.stakeKey} can't fit in one transaction with the inputs it needs (${oneFailSize} bytes > ${ctx.sizeLimit}). Consolidate the wallet's UTxOs and try again.`,
        { stakeKey: r.stakeKey ?? undefined },
      );
    }
    // Packing is maximal: one more recipient no longer fits.
    if (hiFail !== lo + 1) throw new PayoutPlanError("INTERNAL", "Packing search ended early.");
    const built: BuiltTx = best;

    const cbor = unsignedCbor(built.body);
    const txHash = txHashOfCbor(cbor);
    if (txHash !== bodyHash(built.body)) throw new PayoutPlanError("INTERNAL", "Body hash differs from the serialized body.");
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
  verifyPlan(plan, input, ctx, allRecipients, devPayment);
  return plan;
};

/**
 * Independent re-check of the finished plan from the serialized TXs: hashes, value conservation
 * per TX, output limits, sizes and fees, and that every recipient is paid exactly once.
 */
const verifyPlan = (
  plan: PayoutPlan,
  input: PlanPayoutParams,
  ctx: BuildContext,
  recipients: readonly PreparedPayment[],
  devPayment: PreparedPayment | null,
) => {
  const fail = (message: string) => {
    throw new PayoutPlanError("INTERNAL", `Plan self-check failed: ${message}`);
  };
  const { params } = ctx;
  const known = new Map<string, PlannerUtxo>(input.utxos.map((u) => [utxoRef(u), u]));
  const spent = new Set<string>();
  const paid = new Map<string, number>();
  const expectedBy = new Map(recipients.map((p) => [p.stakeKey, p]));
  let devCount = 0;
  for (const planned of plan.txs) {
    const tx = Transaction.fromCBORHex(planned.cbor);
    if (txHashOfCbor(planned.cbor) !== planned.txHash) fail(`TX ${planned.index} hash mismatch`);
    if (Transaction.toCBORHex(tx, TX_CODEC) !== planned.cbor) fail(`TX ${planned.index} is not canonical CBOR`);
    if (tx.witnessSet.vkeyWitnesses?.length || tx.witnessSet.bootstrapWitnesses?.length) fail("unsigned TX carries witnesses");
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
      if (valueSize(outLovelace, units) > params.maxValueSize) fail(`TX ${planned.index} output ${index} exceeds maxValueSize`);
      if (outLovelace < minUtxoOf(out, params)) fail(`TX ${planned.index} output ${index} is below min UTxO`);
      known.set(`${planned.txHash}#${index}`, {
        txHash: planned.txHash,
        outputIndex: index,
        address: "",
        lovelace: outLovelace,
        assets: units,
        hasScriptRef: false,
      });
    });
    if (lovelace !== 0n) fail(`TX ${planned.index} lovelace is not conserved (${lovelace})`);
    balance = Object.fromEntries(Object.entries(balance).filter(([, q]) => q !== 0n));
    if (Object.keys(balance).length) fail(`TX ${planned.index} assets are not conserved`);
    const witnessSet = placeholderWitnessSet(witnessNeeds(planned.inputs));
    const size = signedSize(tx.body, witnessSet, TX_CODEC);
    if (size !== planned.size || size > ctx.sizeLimit) fail(`TX ${planned.index} size ${size} exceeds ${ctx.sizeLimit}`);
    if (tx.body.fee < minFeeForSize(size + ctx.sizeMargin, params)) fail(`TX ${planned.index} fee is too low`);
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

/** Native assets of an output, keyed by unit. */
const outputAssets = (out: TxOut.TransactionOutput): PlannerAssets => {
  const units: PlannerAssets = {};
  for (const unit of Assets.getUnits(out.assets)) {
    if (unit !== LOVELACE) units[unit] = Assets.getByUnit(out.assets, unit);
  }
  return units;
};

