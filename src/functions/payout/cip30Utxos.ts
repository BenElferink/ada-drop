/**
 * CIP-30 `getUtxos` CBOR ↔ planner UTxOs (#146).
 *
 * Decoded with the generic CBOR reader instead of Evolution's `TxOut`, which can't decode Byron or
 * pointer addresses. Byron addresses come out base58, Shelley ones bech32; the planner skips any
 * it can't spend (pointer, script-locked, reference script).
 */
import { bech32 } from "bech32";
import * as CBOR from "@evolution-sdk/evolution/CBOR";
import type { PlannerAssets, PlannerUtxo } from "./planTypes";

// No Buffer: this runs in the browser.
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58Encode = (bytes: Uint8Array): string => {
  let value = BigInt(`0x${toHex(bytes) || "0"}`);
  let out = "";
  while (value > 0n) {
    out = BASE58[Number(value % 58n)] + out;
    value /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
};

/** Address bytes → bech32 (Shelley: base, pointer, enterprise) or base58 (Byron). */
export const addressBytesToString = (bytes: Uint8Array): string => {
  if (!bytes.length) throw new Error("Empty address");
  const type = bytes[0] >> 4;
  if (type === 8) return base58Encode(bytes);
  if (type > 7) throw new Error(`Unsupported address type ${type}`);
  const prefix = (bytes[0] & 0x0f) === 1 ? "addr" : "addr_test";
  return bech32.encode(prefix, bech32.toWords(bytes), 1023);
};

const isBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array;
const asBigInt = (v: unknown, what: string): bigint => {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  throw new Error(`${what} is not an integer`);
};

/** Tag 258 (set) wraps arrays in Conway CBOR; maps aren't wrapped, but unwrap defensively. */
const untag = (v: CBOR.CBOR): CBOR.CBOR =>
  v && typeof v === "object" && "_tag" in v && v._tag === "Tag" ? (v as { value: CBOR.CBOR }).value : v;

const readValue = (value: CBOR.CBOR): { lovelace: bigint; assets: PlannerAssets } => {
  if (!Array.isArray(value)) return { lovelace: asBigInt(value, "Lovelace"), assets: {} };
  const [coin, multiAsset] = value as readonly CBOR.CBOR[];
  const assets: PlannerAssets = {};
  const policies = untag(multiAsset);
  if (!(policies instanceof Map)) throw new Error("Multi-asset is not a map");
  for (const [policy, names] of policies) {
    if (!isBytes(policy) || !(untag(names) instanceof Map)) throw new Error("Malformed multi-asset");
    for (const [name, quantity] of untag(names) as Map<CBOR.CBOR, CBOR.CBOR>) {
      if (!isBytes(name)) throw new Error("Malformed asset name");
      const q = asBigInt(quantity, "Asset quantity");
      if (q > 0n) assets[toHex(policy) + toHex(name)] = q;
    }
  }
  return { lovelace: asBigInt(coin, "Lovelace"), assets };
};

/** CIP-30 `getBalance` (a CBOR `Value`) → the native assets it holds, as `{ unit, quantity }` (no lovelace). */
export const cip30BalanceToAssets = (hex: string): { unit: string; quantity: string }[] =>
  Object.entries(readValue(CBOR.fromCBORHex(hex)).assets).map(([unit, quantity]) => ({ unit, quantity: quantity.toString() }));

/** One CIP-30 `TransactionUnspentOutput` (`[input, output]`) as a planner UTxO. */
export const cip30UtxoToPlannerUtxo = (hex: string): PlannerUtxo => {
  const decoded = CBOR.fromCBORHex(hex);
  if (!Array.isArray(decoded) || decoded.length !== 2) throw new Error("UTxO is not [input, output]");
  const [input, output] = decoded as readonly CBOR.CBOR[];
  if (!Array.isArray(input) || input.length !== 2 || !isBytes(input[0]) || input[0].length !== 32) {
    throw new Error("Malformed UTxO input");
  }
  const outputIndex = Number(asBigInt(input[1], "Output index"));

  let addressBytes: CBOR.CBOR;
  let value: CBOR.CBOR;
  let hasScriptRef = false;
  if (Array.isArray(output)) {
    // Legacy (pre-Babbage) output: [address, value, datum_hash?]
    [addressBytes, value] = output as readonly CBOR.CBOR[];
  } else if (output instanceof Map) {
    addressBytes = output.get(0n) as CBOR.CBOR;
    value = output.get(1n) as CBOR.CBOR;
    hasScriptRef = output.has(3n);
  } else {
    throw new Error("Malformed UTxO output");
  }
  if (!isBytes(addressBytes)) throw new Error("Malformed UTxO address");
  const { lovelace, assets } = readValue(value);
  return {
    txHash: toHex(input[0]),
    outputIndex,
    address: addressBytesToString(addressBytes),
    lovelace,
    assets,
    hasScriptRef,
  };
};

/**
 * Converts a CIP-30 `getUtxos` answer. A UTxO that can't be decoded is left out (the wallet keeps
 * it; the planner just doesn't spend it) and reported in `skipped`.
 */
export const cip30UtxosToPlannerUtxos = (
  hexes: readonly string[] | null | undefined,
): { utxos: PlannerUtxo[]; skipped: { hex: string; reason: string }[] } => {
  const utxos: PlannerUtxo[] = [];
  const skipped: { hex: string; reason: string }[] = [];
  for (const hex of hexes ?? []) {
    try {
      utxos.push(cip30UtxoToPlannerUtxo(hex));
    } catch (error) {
      skipped.push({ hex, reason: (error as Error).message });
    }
  }
  return { utxos, skipped };
};

const addressStringToBytes = (address: string): Uint8Array => {
  if (/^addr(_test)?1/.test(address)) {
    return Uint8Array.from(bech32.fromWords(bech32.decode(address, 1023).words));
  }
  let value = 0n;
  for (const c of address) {
    const i = BASE58.indexOf(c);
    if (i < 0) throw new Error(`Bad address ${address}`);
    value = value * 58n + BigInt(i);
  }
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const zeros = address.match(/^1*/)![0].length;
  return fromHex("00".repeat(zeros) + hex);
};

/** Planner UTxO → CIP-30 `TransactionUnspentOutput` CBOR hex (test wallets and the preprod harness). */
export const plannerUtxoToCip30Hex = (u: PlannerUtxo): string => {
  const units = Object.keys(u.assets).sort();
  let value: CBOR.CBOR = u.lovelace;
  if (units.length) {
    const policies = new Map<string, Map<string, bigint>>();
    for (const unit of units) {
      const policy = unit.slice(0, 56);
      if (!policies.has(policy)) policies.set(policy, new Map());
      policies.get(policy)!.set(unit.slice(56), u.assets[unit]);
    }
    const multiAsset = new Map<CBOR.CBOR, CBOR.CBOR>();
    for (const [policy, names] of policies) {
      const inner = new Map<CBOR.CBOR, CBOR.CBOR>();
      for (const [name, q] of names) inner.set(fromHex(name), q);
      multiAsset.set(fromHex(policy), inner);
    }
    value = [u.lovelace, multiAsset];
  }
  const output = new Map<CBOR.CBOR, CBOR.CBOR>([
    [0n, addressStringToBytes(u.address)],
    [1n, value],
  ]);
  if (u.hasScriptRef) output.set(3n, { _tag: "Tag", tag: 24, value: Uint8Array.from([0x82, 0x01, 0x40]) });
  return CBOR.toCBORHex([[fromHex(u.txHash), BigInt(u.outputIndex)], output]);
};
