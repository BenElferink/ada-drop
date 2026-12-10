/**
 * Deterministic test wallets for the payout planner: real ed25519 keys, generated UTxO shapes,
 * and helpers that sign, decode and re-check a plan without trusting the planner's metadata.
 */
import * as Address from "@evolution-sdk/evolution/Address";
import * as Assets from "@evolution-sdk/evolution/Assets";
import * as KeyHash from "@evolution-sdk/evolution/KeyHash";
import * as PrivateKey from "@evolution-sdk/evolution/PrivateKey";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionBody from "@evolution-sdk/evolution/TransactionBody";
import * as TransactionHash from "@evolution-sdk/evolution/TransactionHash";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import * as VKey from "@evolution-sdk/evolution/VKey";
import type { PayoutRecipient, StakeKey } from "@/@types";
import type { PayoutPlan, PlannerAssets, PlannerUtxo } from "../planTypes";
import { bootstrapWitnessRoot } from "../txMeasure";

/** mulberry32: small seeded PRNG so every generated wallet is reproducible. */
export const rng = (seed: number) => {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    bigint: (min: bigint, max: bigint) => min + BigInt(Math.floor(next() * Number(max - min + 1n))),
    hex: (bytes: number) =>
      Array.from({ length: bytes }, () => Math.floor(next() * 256).toString(16).padStart(2, "0")).join(""),
  };
};
export type Rng = ReturnType<typeof rng>;

export type TestKey = {
  privateKey: PrivateKey.PrivateKey;
  vkey: VKey.VKey;
  keyHash: string;
  credential: KeyHash.KeyHash;
};

export const makeKey = (r: Rng): TestKey => {
  const privateKey = PrivateKey.fromBytes(Uint8Array.from(Buffer.from(r.hex(32), "hex")));
  const vkey = VKey.fromPrivateKey(privateKey);
  const credential = KeyHash.fromVKey(vkey);
  return { privateKey, vkey, credential, keyHash: Buffer.from(credential.hash).toString("hex") };
};

export const baseAddress = (payment: TestKey, stake: TestKey = payment, networkId = 1) =>
  Address.toBech32(
    new Address.Address({ networkId, paymentCredential: payment.credential, stakingCredential: stake.credential }),
  );

export const enterpriseAddress = (payment: TestKey, networkId = 1) =>
  Address.toBech32(new Address.Address({ networkId, paymentCredential: payment.credential }));

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58Encode = (bytes: Uint8Array) => {
  let value = BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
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

/** A Byron-shaped address (`[tag24(bytes), crc]`) of realistic length, for witness sizing. */
export const byronLikeAddress = (r: Rng, payloadBytes = 66) => {
  const payload = Buffer.from(r.hex(payloadBytes), "hex");
  const bytes = Buffer.concat([Buffer.from([0x82, 0xd8, 0x18, 0x58, payloadBytes]), payload, Buffer.from([0x1a, 1, 2, 3, 4])]);
  return base58Encode(bytes);
};

/**
 * A real Byron address for `key`: its root is blake2b-224(sha3-256([0, [0, pub ‖ chainCode],
 * attributes])), so a bootstrap witness made with the same key, chain code and attributes matches it.
 */
export const byronAddressFor = (key: TestKey, chainCode: Uint8Array, attributes = new Uint8Array([0xa0])) => {
  const root = bootstrapWitnessRoot(key.vkey.bytes, chainCode, attributes);
  const payload = Buffer.from([0x83, 0x58, 0x1c, ...root, ...attributes, 0x00]);
  const bytes = Buffer.concat([Buffer.from([0x82, 0xd8, 0x18, 0x58, payload.length]), payload, Buffer.from([0x1a, 1, 2, 3, 4])]);
  return base58Encode(bytes);
};

export const ada = (n: number) => BigInt(Math.round(n * 1_000_000));

export const utxo = (r: Rng, address: string, lovelace: bigint, assets: PlannerAssets = {}): PlannerUtxo => ({
  txHash: r.hex(32),
  outputIndex: r.int(0, 5),
  address,
  lovelace,
  assets,
  hasScriptRef: false,
});

export const policy = (r: Rng) => r.hex(28);
export const nftUnit = (r: Rng, policyId: string) => `${policyId}${Buffer.from(`NFT${r.int(0, 99999999)}`).toString("hex")}`;

export const makeRecipients = (
  r: Rng,
  count: number,
  payout: () => number,
  { networkId = 1, enterpriseShare = 0.1 } = {},
): PayoutRecipient[] =>
  Array.from({ length: count }, (_, i) => {
    const pay = makeKey(r);
    const stake = makeKey(r);
    const address = r.next() < enterpriseShare ? enterpriseAddress(pay, networkId) : baseAddress(pay, stake, networkId);
    return { stakeKey: `stake1test${i}_${stake.keyHash.slice(0, 16)}` as StakeKey, address, payout: payout() };
  });

/** Signs every TX with the wallet's real keys (one witness per required key), CIP-30 style. */
export const signPlan = (plan: PayoutPlan, keys: Map<string, TestKey>, addressKey: (address: string) => string | null) =>
  plan.txs.map((planned) => {
    const bodyBytes = Transaction.extractBodyBytes(Buffer.from(planned.cbor, "hex"));
    const hash = TransactionBody.toHashFromBytes(bodyBytes);
    const hashBytes = TransactionHash.toBytes(hash);
    const needed = new Set<string>();
    for (const input of planned.inputs) {
      const keyHash = addressKey(input.address);
      if (keyHash) needed.add(keyHash);
    }
    const witnesses = [...needed].map((keyHash) => {
      const key = keys.get(keyHash);
      if (!key) throw new Error(`no test key for ${keyHash}`);
      return new TransactionWitnessSet.VKeyWitness({ vkey: key.vkey, signature: PrivateKey.sign(key.privateKey, hashBytes) });
    });
    const witnessSetHex = TransactionWitnessSet.toCBORHex(TransactionWitnessSet.fromVKeyWitnesses(witnesses));
    const signed = Transaction.addVKeyWitnessesHex(planned.cbor, witnessSetHex);
    return { signed, size: signed.length / 2, hash: TransactionHash.toHex(hash), witnesses };
  });

export const assetsOf = (assets: Assets.Assets): PlannerAssets => {
  const out: PlannerAssets = {};
  for (const unit of Assets.getUnits(assets)) if (unit !== "lovelace") out[unit] = Assets.getByUnit(assets, unit);
  return out;
};
