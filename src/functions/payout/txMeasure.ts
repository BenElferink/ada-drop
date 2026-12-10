/**
 * Exact serialization, size and fee helpers for the payout planner (Evolution SDK, no Mesh).
 * Pure: no wallet, browser or network.
 */
import { blake2b } from "@noble/hashes/blake2.js";
import { sha3_256 } from "@noble/hashes/sha3.js";
import * as Address from "@evolution-sdk/evolution/Address";
import * as AssetName from "@evolution-sdk/evolution/AssetName";
import * as Assets from "@evolution-sdk/evolution/Assets";
import * as BootstrapWitness from "@evolution-sdk/evolution/BootstrapWitness";
import * as CBOR from "@evolution-sdk/evolution/CBOR";
import * as Credential from "@evolution-sdk/evolution/Credential";
import * as Ed25519Signature from "@evolution-sdk/evolution/Ed25519Signature";
import * as MultiAsset from "@evolution-sdk/evolution/MultiAsset";
import * as PolicyId from "@evolution-sdk/evolution/PolicyId";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionBody from "@evolution-sdk/evolution/TransactionBody";
import * as TransactionHash from "@evolution-sdk/evolution/TransactionHash";
import * as TransactionInput from "@evolution-sdk/evolution/TransactionInput";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import * as TxOut from "@evolution-sdk/evolution/TxOut";
import * as VKey from "@evolution-sdk/evolution/VKey";
import type { PlannerAssets, PlannerProtocolParams, PlannerUtxo } from "./planTypes";
import { AIRDROP_AUXILIARY_DATA, AIRDROP_AUXILIARY_DATA_HASH } from "./txMessage";

/**
 * Bytes kept free below `maxTxSize`. The planner measures the TX with one placeholder witness per
 * required key, which serializes to exactly the size of the real signatures. The margin absorbs
 * what a wallet may change when it adds its witness set: set tags (3 bytes per set), indefinite
 * length encodings, or one unexpected extra vkey witness (~101 bytes). The fee is computed for
 * the measured size plus this margin, so such a TX still pays enough.
 */
export const SIZE_MARGIN_BYTES = 128;

/** Ledger constant added to an output's serialized size for its min UTxO (Babbage+). */
export const MIN_UTXO_OVERHEAD_BYTES = 160n;

/**
 * Every byte the planner measures, hashes or returns is canonical CBOR with map keys in bytewise
 * order (cardano-hw-cli re-encodes this way and compares before a hardware wallet signs). For a
 * payout TX this equals CIP-21's length-first order: all map keys are small ints, 28-byte policy
 * ids, or asset names whose CBOR header already orders them by length.
 */
export const TX_CODEC = CBOR.TX_HW_CLI_OPTIONS;
/**
 * Sizes are measured with Evolution's default definite-length minimal encoding, which is much
 * faster than canonical and differs from it only in map-key order, never in length. The plan
 * self-check re-measures every final TX canonically and requires the same size.
 */
const MEASURE_CODEC = CBOR.TX_DEFAULT_OPTIONS;
const VALUE_MEASURE_CODEC = CBOR.CML_DEFAULT_OPTIONS;

/** Largest coin a value can hold (u64); used to size the lovelace slot of a value before it is known. */
const MAX_COIN = 2n ** 64n - 1n;

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

export type ParsedAddress =
  | { kind: "shelley"; address: Address.Address; paymentKeyHash: string | null; networkId: number }
  | { kind: "byron"; bytes: Uint8Array };

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const base58Decode = (input: string): Uint8Array | null => {
  if (!input.length) return null;
  let value = 0n;
  for (const char of input) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  for (const char of input) {
    if (char !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
};

const parsedCache = new Map<string, ParsedAddress | null>();

/**
 * Parses a payout or wallet address. Shelley base and enterprise addresses (bech32) and Byron
 * addresses (base58) are supported; pointer and reward addresses are not (Evolution 0.8.0's
 * output address type only encodes base and enterprise addresses).
 */
export const parseAddress = (address: string): ParsedAddress | null => {
  if (!parsedCache.has(address)) {
    if (parsedCache.size > 50_000) parsedCache.clear();
    parsedCache.set(address, parseAddressUncached(address));
  }
  return parsedCache.get(address)!;
};

const parseAddressUncached = (address: string): ParsedAddress | null => {
  if (/^addr(_test)?1/.test(address)) {
    try {
      const parsed = Address.fromBech32(address);
      return {
        kind: "shelley",
        address: parsed,
        paymentKeyHash:
          parsed.paymentCredential._tag === "KeyHash"
            ? Credential.toHex(parsed.paymentCredential)
            : null,
        networkId: Number(parsed.networkId),
      };
    } catch {
      return null;
    }
  }
  const bytes = base58Decode(address);
  // A Byron address is CBOR `[tag24(bytes), crc32]`: array of 2 (0x82), tag 24 (0xd8 0x18).
  if (bytes && bytes.length > 4 && bytes[0] === 0x82 && bytes[1] === 0xd8 && bytes[2] === 0x18) {
    return { kind: "byron", bytes };
  }
  return null;
};

/**
 * The 28-byte root a Byron address commits to (`[tag24([root, attributes, type]), crc]`), or null
 * if the bytes aren't shaped that way.
 */
export const byronAddressRoot = (bytes: Uint8Array): Uint8Array | null => {
  if (bytes[0] !== 0x82 || bytes[1] !== 0xd8 || bytes[2] !== 0x18) return null;
  const start = bytes[3] === 0x58 ? 5 : bytes[3] === 0x59 ? 6 : -1;
  if (start < 0 || bytes[start] !== 0x83 || bytes[start + 1] !== 0x58 || bytes[start + 2] !== 0x1c) return null;
  const root = bytes.slice(start + 3, start + 31);
  return root.length === 28 ? root : null;
};

/**
 * The address root a bootstrap witness's key belongs to: blake2b-224(sha3-256(cbor
 * `[0, [0, publicKey ‖ chainCode], attributes]`)), `attributes` being the witness's CBOR bytes.
 */
export const bootstrapWitnessRoot = (publicKey: Uint8Array, chainCode: Uint8Array, attributes: Uint8Array): Uint8Array => {
  const xpub = new Uint8Array([...publicKey, ...chainCode]);
  const spending = new Uint8Array([0x83, 0x00, 0x82, 0x00, 0x58, xpub.length, ...xpub, ...attributes]);
  return blake2b(sha3_256(spending), { dkLen: 28 });
};

// ---------------------------------------------------------------------------
// Values and outputs
// ---------------------------------------------------------------------------

/**
 * Builds Evolution assets directly from their maps. `Assets.fromRecord` merges one unit at a time
 * and takes ~0.9 ms per asset (hundreds of ms for an NFT-heavy change output); this is linear.
 */
export const toEvolutionAssets = (lovelace: bigint, assets: PlannerAssets): Assets.Assets => {
  const units = Object.keys(assets).sort(compareUnits);
  if (!units.length) return Assets.fromLovelace(lovelace);
  const byPolicy = new Map<string, Map<AssetName.AssetName, bigint>>();
  const map = new Map<PolicyId.PolicyId, Map<AssetName.AssetName, bigint>>();
  for (const unit of units) {
    const policyHex = unitPolicy(unit);
    let names = byPolicy.get(policyHex);
    if (!names) {
      names = new Map();
      byPolicy.set(policyHex, names);
      map.set(new PolicyId.PolicyId({ hash: hexToBytes(policyHex) }), names);
    }
    names.set(new AssetName.AssetName({ bytes: hexToBytes(unit.slice(56)) }), assets[unit]);
  }
  return Assets.withMultiAsset(lovelace, new MultiAsset.MultiAsset({ map }));
};

export const makeOutput = (
  address: Address.Address,
  lovelace: bigint,
  assets: PlannerAssets,
): TxOut.TransactionOutput =>
  new TxOut.TransactionOutput({ address, assets: toEvolutionAssets(lovelace, assets) });

export const outputSize = (output: TxOut.TransactionOutput): number =>
  TxOut.toCBORBytes(output, MEASURE_CODEC).length;

/** Serialized size of a value as Evolution encodes it (used by the plan self-check). */
export const encodedValueSize = (assets: Assets.Assets): number =>
  Assets.toCBORBytes(assets, VALUE_MEASURE_CODEC).length;

/**
 * Bytes a value's native assets add to it: with assets a value is `[coin, { policy: { name: qty } }]`,
 * so this is the array header plus the multi-asset map (0 for an ADA-only value, which is a bare
 * coin). Exact for definite-length minimal CBOR; tests compare it with Evolution's encoding.
 */
export const multiAssetBytes = (assets: PlannerAssets): number => {
  const policies = new Map<string, { count: number; bytes: number }>();
  for (const unit of Object.keys(assets)) {
    const policy = unitPolicy(unit);
    const nameLen = unitNameLen(unit);
    const entry = policies.get(policy) ?? { count: 0, bytes: 0 };
    entry.count++;
    entry.bytes += cborHeadLen(nameLen) + nameLen + cborHeadLen(assets[unit]);
    policies.set(policy, entry);
  }
  if (!policies.size) return 0;
  let bytes = 1 + cborHeadLen(policies.size);
  for (const { count, bytes: names } of policies.values()) bytes += 30 + cborHeadLen(count) + names;
  return bytes;
};

/** Serialized size of a value: its coin plus its native assets. */
export const valueSize = (lovelace: bigint, assets: PlannerAssets): number =>
  cborHeadLen(lovelace) + multiAssetBytes(assets);

/**
 * Bytes of an output to `address` other than its value. Outputs without datum or script ref are
 * encoded `[address, value]`, so this does not depend on the value.
 */
export const outputFixedBytes = (address: Address.Address): number =>
  outputSize(makeOutput(address, 0n, {})) - cborHeadLen(0n);

/** `coinsPerUtxoByte * (160 + serialized output size)`. */
export const minUtxoOf = (
  output: TxOut.TransactionOutput,
  params: PlannerProtocolParams,
): bigint => params.coinsPerUtxoByte * (MIN_UTXO_OVERHEAD_BYTES + BigInt(outputSize(output)));

/**
 * Smallest lovelace an output can hold when everything but its coin takes `fixedBytes`: the fixed
 * point where the coin's own encoding is counted.
 */
export const minLovelaceForBytes = (fixedBytes: number, params: PlannerProtocolParams): bigint => {
  let lovelace = 0n;
  for (let i = 0; i < 8; i++) {
    const required = params.coinsPerUtxoByte * (MIN_UTXO_OVERHEAD_BYTES + BigInt(fixedBytes + cborHeadLen(lovelace)));
    if (lovelace >= required) return lovelace;
    lovelace = required;
  }
  throw new Error("min UTxO did not converge");
};

/** Smallest lovelace an output to `address` holding `assets` can carry. */
export const minLovelaceFor = (
  address: Address.Address,
  assets: PlannerAssets,
  params: PlannerProtocolParams,
): bigint => minLovelaceForBytes(outputFixedBytes(address) + multiAssetBytes(assets), params);

export const cborHeadLen = (n: number | bigint): number => {
  const v = BigInt(n);
  if (v < 24n) return 1;
  if (v < 0x100n) return 2;
  if (v < 0x10000n) return 3;
  if (v < 0x100000000n) return 5;
  return 9;
};

const unitPolicy = (unit: string) => unit.slice(0, 56);
const unitNameLen = (unit: string) => (unit.length - 56) / 2;

/**
 * Canonical CBOR map-key order for asset units: policy ids are all 28 bytes, so compare policy,
 * then asset-name length, then bytes (length-first, RFC 7049 §3.9 / CIP-21; identical to bytewise
 * order on the encoded keys, which cardano-hw-cli checks).
 */
export const compareUnits = (a: string, b: string): number => {
  const pa = unitPolicy(a);
  const pb = unitPolicy(b);
  if (pa !== pb) return pa < pb ? -1 : 1;
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * Splits native assets into groups whose value (with any lovelace amount) stays within
 * `maxValueSize`. Assets of one policy stay together where they fit; a quantity above u64 is
 * split across groups. Units are in canonical order. Sizes are tracked incrementally from the
 * definite-length CBOR layout `[coin, { policy: { name: qty } }]`.
 */
export const splitAssetsByValueSize = (
  assets: PlannerAssets,
  maxValueSize: number,
): PlannerAssets[] => {
  const units = Object.keys(assets)
    .filter((u) => assets[u] > 0n)
    .sort(compareUnits);
  const groups: PlannerAssets[] = [];
  let group: PlannerAssets = {};
  let policyCounts = new Map<string, number>();
  let policyBytes = 0; // Σ over policies of (28-byte key + its header) + the inner map header
  let assetBytes = 0; // Σ over assets of name (with header) + quantity
  const size = () => 1 + cborHeadLen(MAX_COIN) + cborHeadLen(policyCounts.size) + policyBytes + assetBytes;
  const flush = () => {
    if (!Object.keys(group).length) return;
    groups.push(group);
    group = {};
    policyCounts = new Map();
    policyBytes = 0;
    assetBytes = 0;
  };
  const add = (unit: string, qty: bigint) => {
    const policy = unitPolicy(unit);
    const n = policyCounts.get(policy) ?? 0;
    const nameLen = unitNameLen(unit);
    policyBytes += n === 0 ? 30 + cborHeadLen(1) : cborHeadLen(n + 1) - cborHeadLen(n);
    policyCounts.set(policy, n + 1);
    assetBytes += cborHeadLen(nameLen) + nameLen + cborHeadLen(qty);
    group[unit] = qty;
  };
  const remove = (unit: string, qty: bigint) => {
    const policy = unitPolicy(unit);
    const n = policyCounts.get(policy)!;
    const nameLen = unitNameLen(unit);
    policyBytes -= n === 1 ? 30 + cborHeadLen(1) : cborHeadLen(n) - cborHeadLen(n - 1);
    if (n === 1) policyCounts.delete(policy);
    else policyCounts.set(policy, n - 1);
    assetBytes -= cborHeadLen(nameLen) + nameLen + cborHeadLen(qty);
    delete group[unit];
  };
  for (const unit of units) {
    let left = assets[unit];
    while (left > 0n) {
      const qty = left > MAX_COIN ? MAX_COIN : left;
      left -= qty;
      if (unit in group) flush();
      add(unit, qty);
      if (size() > maxValueSize) {
        remove(unit, qty);
        flush();
        add(unit, qty);
        if (size() > maxValueSize) throw new Error(`asset ${unit} alone exceeds maxValueSize`);
      }
    }
  }
  flush();
  return groups;
};

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

export const minFeeForSize = (size: number, params: PlannerProtocolParams): bigint =>
  BigInt(params.minFeeA) * BigInt(size) + BigInt(params.minFeeB);

export const utxoRef = (u: { txHash: string; outputIndex: number }) =>
  `${u.txHash}#${u.outputIndex}`;

/** Canonical input order: by tx hash, then index. */
export const sortInputs = <T extends { txHash: string; outputIndex: number }>(inputs: T[]): T[] =>
  [...inputs].sort((a, b) =>
    a.txHash === b.txHash ? a.outputIndex - b.outputIndex : a.txHash < b.txHash ? -1 : 1,
  );

export const makeBody = (
  inputs: readonly PlannerUtxo[],
  outputs: readonly TxOut.TransactionOutput[],
  fee: bigint,
  ttl?: bigint,
): TransactionBody.TransactionBody =>
  new TransactionBody.TransactionBody({
    inputs: inputs.map(
      (u) =>
        new TransactionInput.TransactionInput({
          transactionId: TransactionHash.fromHex(u.txHash),
          index: BigInt(u.outputIndex),
        }),
    ),
    outputs: [...outputs],
    fee,
    ...(ttl !== undefined ? { ttl } : {}),
    // Every payout TX carries the CIP-20 airdrop message (#167); see `makeTx`.
    auxiliaryDataHash: AIRDROP_AUXILIARY_DATA_HASH,
  });

export type WitnessNeeds = { vkeyHashes: string[]; byronAddresses: Uint8Array[] };

/** One vkey witness per distinct payment key hash; one bootstrap witness per distinct Byron address. */
export const witnessNeeds = (inputs: readonly PlannerUtxo[]): WitnessNeeds => {
  const vkeys = new Set<string>();
  const byron = new Map<string, Uint8Array>();
  for (const input of inputs) {
    const parsed = parseAddress(input.address);
    if (!parsed) throw new Error(`unsupported input address ${input.address}`);
    if (parsed.kind === "byron") byron.set(input.address, parsed.bytes);
    else if (parsed.paymentKeyHash) vkeys.add(parsed.paymentKeyHash);
    else throw new Error(`script-locked input ${utxoRef(input)} cannot be signed by a wallet`);
  }
  return { vkeyHashes: [...vkeys].sort(), byronAddresses: [...byron.values()] };
};

const placeholderBytes = (length: number, seed: number) => {
  const bytes = new Uint8Array(length);
  bytes[0] = seed & 0xff;
  bytes[1] = (seed >> 8) & 0xff;
  bytes[2] = 0xa5;
  return bytes;
};

/**
 * Witness set with one placeholder per required signature. Placeholders have the exact byte
 * length of real ones; a bootstrap witness's attributes are bounded by its address length.
 */
export const placeholderWitnessSet = (
  needs: WitnessNeeds,
): TransactionWitnessSet.TransactionWitnessSet => {
  const vkeyWitnesses = needs.vkeyHashes.map(
    (_, i) =>
      new TransactionWitnessSet.VKeyWitness({
        vkey: VKey.fromBytes(placeholderBytes(32, i + 1)),
        signature: Ed25519Signature.fromBytes(placeholderBytes(64, i + 1)),
      }),
  );
  const bootstrapWitnesses = needs.byronAddresses.map(
    (bytes, i) =>
      new BootstrapWitness.BootstrapWitness({
        publicKey: VKey.fromBytes(placeholderBytes(32, 0x8000 + i)),
        signature: Ed25519Signature.fromBytes(placeholderBytes(64, 0x8000 + i)),
        chainCode: placeholderBytes(32, 0x8000 + i),
        attributes: new Uint8Array(bytes.length),
      }),
  );
  return new TransactionWitnessSet.TransactionWitnessSet({
    ...(vkeyWitnesses.length ? { vkeyWitnesses } : {}),
    ...(bootstrapWitnesses.length ? { bootstrapWitnesses } : {}),
  });
};

/**
 * The TX with its witnesses and the CIP-20 airdrop message, whose hash `makeBody` puts in the
 * body. Every size the planner measures (`signedSize`) therefore counts both.
 */
export const makeTx = (
  body: TransactionBody.TransactionBody,
  witnessSet: TransactionWitnessSet.TransactionWitnessSet = TransactionWitnessSet.empty(),
): Transaction.Transaction =>
  new Transaction.Transaction({ body, witnessSet, isValid: true, auxiliaryData: AIRDROP_AUXILIARY_DATA });

/** Serialized size of the TX once signed (placeholder witnesses). */
export const signedSize = (
  body: TransactionBody.TransactionBody,
  witnessSet: TransactionWitnessSet.TransactionWitnessSet,
  codec: CBOR.TxCodecOptions = MEASURE_CODEC,
): number => Transaction.toCBORBytes(makeTx(body, witnessSet), codec).length;

export const unsignedCbor = (body: TransactionBody.TransactionBody): string =>
  Transaction.toCBORHex(makeTx(body), TX_CODEC);

export const bodyHash = (body: TransactionBody.TransactionBody): string =>
  TransactionHash.toHex(TransactionBody.toHashFromBytes(TransactionBody.toCBORBytes(body, TX_CODEC)));

/** Hash of the body bytes exactly as they appear in a serialized TX. */
export const txHashOfCbor = (cbor: string): string =>
  TransactionHash.toHex(TransactionBody.toHashFromBytes(Transaction.extractBodyBytes(hexToBytes(cbor))));

/**
 * The auxiliary data bytes of a serialized TX `[body, witnessSet, isValid, auxiliaryData]`,
 * exactly as they appear in it ("f6" when it has none).
 */
export const auxiliaryDataHexOfCbor = (cbor: string): string => {
  const bytes = hexToBytes(cbor);
  if (bytes[0] !== 0x84) throw new Error("TX is not a 4-element array");
  let offset = 1;
  for (let i = 0; i < 3; i++) offset = CBOR.decodeItemWithOffset(bytes, offset).newOffset;
  return cbor.slice(offset * 2);
};

export const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
