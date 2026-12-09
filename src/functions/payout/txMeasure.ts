/**
 * Exact serialization, size and fee helpers for the payout planner (Evolution SDK, no Mesh).
 * Pure: no wallet, browser or network.
 */
import * as Address from "@evolution-sdk/evolution/Address";
import * as Assets from "@evolution-sdk/evolution/Assets";
import * as BootstrapWitness from "@evolution-sdk/evolution/BootstrapWitness";
import * as Credential from "@evolution-sdk/evolution/Credential";
import * as Ed25519Signature from "@evolution-sdk/evolution/Ed25519Signature";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionBody from "@evolution-sdk/evolution/TransactionBody";
import * as TransactionHash from "@evolution-sdk/evolution/TransactionHash";
import * as TransactionInput from "@evolution-sdk/evolution/TransactionInput";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import * as TxOut from "@evolution-sdk/evolution/TxOut";
import * as VKey from "@evolution-sdk/evolution/VKey";
import type { PlannerAssets, PlannerProtocolParams, PlannerUtxo } from "./planTypes";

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

// ---------------------------------------------------------------------------
// Values and outputs
// ---------------------------------------------------------------------------

export const toEvolutionAssets = (lovelace: bigint, assets: PlannerAssets): Assets.Assets =>
  Assets.fromRecord({ ...assets, lovelace });

export const makeOutput = (
  address: Address.Address,
  lovelace: bigint,
  assets: PlannerAssets,
): TxOut.TransactionOutput =>
  new TxOut.TransactionOutput({ address, assets: toEvolutionAssets(lovelace, assets) });

export const outputSize = (output: TxOut.TransactionOutput): number =>
  TxOut.toCBORBytes(output).length;

export const valueSize = (lovelace: bigint, assets: PlannerAssets): number =>
  Assets.toCBORBytes(toEvolutionAssets(lovelace, assets)).length;

/** `coinsPerUtxoByte * (160 + serialized output size)`. */
export const minUtxoOf = (
  output: TxOut.TransactionOutput,
  params: PlannerProtocolParams,
): bigint => params.coinsPerUtxoByte * (MIN_UTXO_OVERHEAD_BYTES + BigInt(outputSize(output)));

/**
 * Smallest lovelace this output can hold, at the fixed point where the lovelace field's own
 * encoding is counted. Never below `floor`.
 */
export const minLovelaceFor = (
  address: Address.Address,
  assets: PlannerAssets,
  params: PlannerProtocolParams,
  floor = 0n,
): bigint => {
  let lovelace = floor;
  for (let i = 0; i < 8; i++) {
    const required = minUtxoOf(makeOutput(address, lovelace, assets), params);
    if (lovelace >= required) return lovelace;
    lovelace = required;
  }
  throw new Error("min UTxO did not converge");
};

const cborHeadLen = (n: number | bigint): number => {
  const v = BigInt(n);
  if (v < 24n) return 1;
  if (v < 0x100n) return 2;
  if (v < 0x10000n) return 3;
  if (v < 0x100000000n) return 5;
  return 9;
};

const unitPolicy = (unit: string) => unit.slice(0, 56);
const unitNameLen = (unit: string) => (unit.length - 56) / 2;

/** Serialized size of `[coin, { policy: { name: qty } }]` with definite-length CBOR. */
const groupValueSize = (lovelace: bigint, byPolicy: Map<string, [string, bigint][]>): number => {
  if (!byPolicy.size) return cborHeadLen(lovelace);
  let size = 1 + cborHeadLen(lovelace) + cborHeadLen(byPolicy.size);
  for (const assets of byPolicy.values()) {
    size += 2 + 28 + cborHeadLen(assets.length);
    for (const [unit, qty] of assets) {
      const nameLen = unitNameLen(unit);
      size += cborHeadLen(nameLen) + nameLen + cborHeadLen(qty);
    }
  }
  return size;
};

/**
 * Splits native assets into groups whose value (with any lovelace amount) stays within
 * `maxValueSize`. Assets of one policy stay together where they fit. Deterministic order.
 */
export const splitAssetsByValueSize = (
  assets: PlannerAssets,
  maxValueSize: number,
): PlannerAssets[] => {
  const units = Object.keys(assets)
    .filter((u) => assets[u] > 0n)
    .sort();
  const groups: PlannerAssets[] = [];
  let current = new Map<string, [string, bigint][]>();
  const flush = () => {
    if (!current.size) return;
    const group: PlannerAssets = {};
    for (const list of current.values()) for (const [u, q] of list) group[u] = q;
    groups.push(group);
    current = new Map();
  };
  for (const unit of units) {
    const policy = unitPolicy(unit);
    const entry: [string, bigint] = [unit, assets[unit]];
    const tryAdd = () => {
      const list = current.get(policy);
      if (list) list.push(entry);
      else current.set(policy, [entry]);
    };
    const undo = () => {
      const list = current.get(policy)!;
      list.pop();
      if (!list.length) current.delete(policy);
    };
    tryAdd();
    if (groupValueSize(MAX_COIN, current) > maxValueSize) {
      undo();
      flush();
      tryAdd();
      if (groupValueSize(MAX_COIN, current) > maxValueSize) {
        throw new Error(`asset ${unit} alone exceeds maxValueSize`);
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

export const makeTx = (
  body: TransactionBody.TransactionBody,
  witnessSet: TransactionWitnessSet.TransactionWitnessSet = TransactionWitnessSet.empty(),
): Transaction.Transaction =>
  new Transaction.Transaction({ body, witnessSet, isValid: true, auxiliaryData: null });

/** Serialized size of the TX once signed (placeholder witnesses). */
export const signedSize = (
  body: TransactionBody.TransactionBody,
  witnessSet: TransactionWitnessSet.TransactionWitnessSet,
): number => Transaction.toCBORBytes(makeTx(body, witnessSet)).length;

export const unsignedCbor = (body: TransactionBody.TransactionBody): string =>
  Transaction.toCBORHex(makeTx(body));

export const bodyHash = (body: TransactionBody.TransactionBody): string =>
  TransactionHash.toHex(TransactionBody.toHash(body));
