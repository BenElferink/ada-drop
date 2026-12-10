import { describe, expect, it } from "vitest";
import * as BootstrapWitness from "@evolution-sdk/evolution/BootstrapWitness";
import * as CBOR from "@evolution-sdk/evolution/CBOR";
import * as Ed25519Signature from "@evolution-sdk/evolution/Ed25519Signature";
import * as PrivateKey from "@evolution-sdk/evolution/PrivateKey";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import { addressBytesToString, cip30UtxoToPlannerUtxo, cip30UtxosToPlannerUtxos, plannerUtxoToCip30Hex } from "./cip30Utxos";
import { MAINNET_PROTOCOL_PARAMS as PP } from "./fixtures/mainnetProtocolParams";
import { ada, baseAddress, byronAddressFor, byronLikeAddress, enterpriseAddress, makeKey, makeRecipients, nftUnit, policy, rng, utxo } from "./fixtures/plannerWallets";
import { planPayout } from "./planPayout";
import { attachWitnesses, isSignStop, pickWitnesses, supportsBulkSigning, walletErrorInfo } from "./signPlannedTxs";
import { SIZE_MARGIN_BYTES, auxiliaryDataHexOfCbor, hexToBytes, txHashOfCbor } from "./txMeasure";
import { AIRDROP_AUXILIARY_DATA_HEX } from "./txMessage";

describe("CIP-30 UTxO conversion", () => {
  const r = rng(11);
  const key = makeKey(r);

  it("round-trips base, enterprise and Byron UTxOs with assets and a script ref", () => {
    const pol = policy(r);
    const cases = [
      utxo(r, baseAddress(key, key, 1), ada(3), { [nftUnit(r, pol)]: 1n, [`${pol}`]: 5n }),
      utxo(r, enterpriseAddress(key, 0), ada(1)),
      utxo(r, byronLikeAddress(r), ada(2)),
      { ...utxo(r, baseAddress(key, key, 0), ada(4)), hasScriptRef: true },
    ];
    for (const u of cases) expect(cip30UtxoToPlannerUtxo(plannerUtxoToCip30Hex(u))).toEqual(u);
  });

  it("reads legacy [address, value, datumHash] outputs", () => {
    const address = baseAddress(key, key, 1);
    const u = cip30UtxoToPlannerUtxo(plannerUtxoToCip30Hex(utxo(r, address, ada(1))));
    const decoded = CBOR.fromCBORHex(plannerUtxoToCip30Hex(u)) as unknown as [CBOR.CBOR, Map<bigint, CBOR.CBOR>];
    const legacy = CBOR.toCBORHex([decoded[0], [decoded[1].get(0n)!, 2_000_000n, new Uint8Array(32)]]);
    expect(cip30UtxoToPlannerUtxo(legacy)).toEqual({ ...u, lovelace: 2_000_000n });
  });

  it("encodes Shelley address bytes as bech32 on the right network", () => {
    expect(addressBytesToString(hexToBytes(`61${"00".repeat(28)}`)).startsWith("addr1")).toBe(true);
    expect(addressBytesToString(hexToBytes(`60${"00".repeat(28)}`)).startsWith("addr_test1")).toBe(true);
  });

  it("leaves out UTxOs it can't read instead of failing the payout", () => {
    const good = plannerUtxoToCip30Hex(utxo(r, baseAddress(key, key, 1), ada(1)));
    const { utxos, skipped } = cip30UtxosToPlannerUtxos([good, "82", "deadbeef"]);
    expect(utxos).toHaveLength(1);
    expect(skipped).toHaveLength(2);
    expect(cip30UtxosToPlannerUtxos(null).utxos).toEqual([]);
  });
});

describe("wallet errors", () => {
  it("keeps a CIP-30 error's info (no [object Object])", () => {
    expect(walletErrorInfo({ code: 2, info: "User declined" })).toEqual({ code: 2, info: "User declined", message: "User declined" });
    const wrapped = Object.assign(new Error("Failed to batch sign transactions: [object Object]"), { cause: { code: 1, info: "Unknown input" } });
    expect(walletErrorInfo(wrapped).message).toBe("Unknown input");
    expect(walletErrorInfo(new Error("boom")).message).toBe("boom");
    expect(walletErrorInfo("plain").message).toBe("plain");
    expect(walletErrorInfo({}).message).toBe("Unknown wallet error");
  });

  it("stops on a decline or withdrawn access, falls back on anything else", () => {
    expect(isSignStop(walletErrorInfo({ code: 2, info: "x" }))).toBe(true);
    expect(isSignStop(walletErrorInfo({ code: -3, info: "x" }))).toBe(true);
    expect(isSignStop(walletErrorInfo({ code: -4, info: "x" }))).toBe(true);
    expect(isSignStop(walletErrorInfo({ code: 1, info: "ProofGeneration" }))).toBe(false);
    expect(isSignStop(walletErrorInfo({ code: -2, info: "Internal" }))).toBe(false);
  });

  it("decides by the numeric code only, never the wording (#156)", () => {
    expect(isSignStop(walletErrorInfo({ code: 1, info: "Transaction rejected by user" }))).toBe(false);
    expect(isSignStop(walletErrorInfo(new Error("user rejected the request")))).toBe(false);
    expect(isSignStop(walletErrorInfo(new Error("User canceled")))).toBe(false);
    expect(isSignStop(walletErrorInfo(Object.assign(new Error("Failed to sign"), { cause: { code: 2, info: "Declined" } })))).toBe(true);
  });

  it("names the innermost cause, whatever a wrapper's message says (#156)", () => {
    const wrapped = Object.assign(new Error("Failed to sign: something"), { cause: new Error("Unknown input abc#0") });
    expect(walletErrorInfo(wrapped).message).toBe("Unknown input abc#0");
    const objectCause = Object.assign(new Error("Failed to sign"), { cause: { code: 3 } });
    expect(walletErrorInfo(objectCause).message).toBe("Failed to sign");
  });

  it("detects CIP-103 and the namespaces Evolution also tries", () => {
    const base = { getUtxos: async () => [], getChangeAddress: async () => "", signTx: async () => "", submitTx: async () => "" };
    expect(supportsBulkSigning(base)).toBe(false);
    expect(supportsBulkSigning({ ...base, cip103: { signTxs: async () => [] } })).toBe(true);
    expect(supportsBulkSigning({ ...base, experimental: { signTxs: async () => [] } })).toBe(true);
    expect(supportsBulkSigning({ ...base, signTxs: async () => [] })).toBe(true);
  });
});

describe("attaching witnesses", () => {
  const r = rng(21);
  const key = makeKey(r);
  const other = makeKey(r);
  const address = baseAddress(key, key, 0);
  const chainCode = new Uint8Array(32).fill(5);
  const plan = planPayout({
    utxos: [utxo(r, address, ada(500)), utxo(r, byronAddressFor(other, chainCode), ada(500))],
    changeAddress: address,
    protocolParams: PP,
    recipients: makeRecipients(r, 300, () => 2_000_000, { networkId: 0 }),
    tokenUnit: "lovelace",
    ttl: 1_000n,
  });
  const tx = plan.txs.find((t) => t.witnesses.bootstrap > 0) ?? plan.txs[0];
  const signFor = (t: { txHash: string }, k: typeof key) =>
    new TransactionWitnessSet.VKeyWitness({ vkey: k.vkey, signature: PrivateKey.sign(k.privateKey, hexToBytes(t.txHash)) });
  const sign = (k: typeof key) =>
    new TransactionWitnessSet.VKeyWitness({ vkey: k.vkey, signature: PrivateKey.sign(k.privateKey, hexToBytes(tx.txHash)) });

  it("keeps only the needed keys and refuses a set that misses one", () => {
    const bootstrap = Array.from({ length: tx.witnesses.bootstrap }, () =>
      new BootstrapWitness.BootstrapWitness({
        publicKey: other.vkey,
        signature: PrivateKey.sign(other.privateKey, hexToBytes(tx.txHash)),
        chainCode,
        attributes: new Uint8Array([0xa0]),
      }),
    );
    const full = TransactionWitnessSet.toCBORHex(
      new TransactionWitnessSet.TransactionWitnessSet({ vkeyWitnesses: [sign(key), sign(other), sign(key)], ...(bootstrap.length ? { bootstrapWitnesses: bootstrap } : {}) }),
    );
    const picked = pickWitnesses(tx, full)!;
    expect(picked.vkeyWitnesses ?? []).toHaveLength(tx.witnesses.vkey);
    expect(picked.bootstrapWitnesses ?? []).toHaveLength(tx.witnesses.bootstrap);

    // A bootstrap witness by a key that isn't the address's root doesn't count, even signed over this TX (#156).
    const wrongRoot = bootstrap.map(
      () =>
        new BootstrapWitness.BootstrapWitness({
          publicKey: key.vkey,
          signature: PrivateKey.sign(key.privateKey, hexToBytes(tx.txHash)),
          chainCode,
          attributes: new Uint8Array([0xa0]),
        }),
    );
    const wrongRootSet = TransactionWitnessSet.toCBORHex(new TransactionWitnessSet.TransactionWitnessSet({ vkeyWitnesses: [sign(key)], bootstrapWitnesses: wrongRoot }));
    expect(pickWitnesses(tx, wrongRootSet)).toBeNull();
    // Same key, another chain code: another root.
    const otherChain = bootstrap.map((b) => new BootstrapWitness.BootstrapWitness({ ...b, chainCode: new Uint8Array(32).fill(6) }));
    expect(pickWitnesses(tx, TransactionWitnessSet.toCBORHex(new TransactionWitnessSet.TransactionWitnessSet({ vkeyWitnesses: [sign(key)], bootstrapWitnesses: otherChain })))).toBeNull();

    // A bootstrap witness whose signature isn't over this TX doesn't count.
    if (bootstrap.length) {
      const forged = bootstrap.map((b) => new BootstrapWitness.BootstrapWitness({ ...b, signature: Ed25519Signature.fromBytes(new Uint8Array(64).fill(7)) }));
      const badBootstrap = TransactionWitnessSet.toCBORHex(new TransactionWitnessSet.TransactionWitnessSet({ vkeyWitnesses: [sign(key)], bootstrapWitnesses: forged }));
      expect(pickWitnesses(tx, badBootstrap)).toBeNull();
    }

    const missing = TransactionWitnessSet.toCBORHex(TransactionWitnessSet.fromVKeyWitnesses([sign(other)]));
    expect(pickWitnesses(tx, missing)).toBeNull();
    const vkeyTx = plan.txs.find((t) => t.witnesses.vkey > 0 && t.witnesses.bootstrap === 0)!;
    expect(pickWitnesses(vkeyTx, missing)).toBeNull();
    // The right key, but signed over another TX of the chain (a misordered CIP-103 answer).
    const elsewhere = plan.txs.find((t) => t.txHash !== vkeyTx.txHash)!;
    expect(pickWitnesses(vkeyTx, TransactionWitnessSet.toCBORHex(TransactionWitnessSet.fromVKeyWitnesses([signFor(elsewhere, key)])))).toBeNull();
    const vkeySigned = attachWitnesses(vkeyTx, pickWitnesses(vkeyTx, TransactionWitnessSet.toCBORHex(TransactionWitnessSet.fromVKeyWitnesses([signFor(vkeyTx, key)])))!);
    expect(txHashOfCbor(vkeySigned)).toBe(vkeyTx.txHash);
    expect(auxiliaryDataHexOfCbor(vkeySigned)).toBe(AIRDROP_AUXILIARY_DATA_HEX);

    // Body bytes untouched: the hash the next chained TX spends from stays valid.
    const signed = attachWitnesses(tx, picked);
    expect(txHashOfCbor(signed)).toBe(tx.txHash);
    // The bootstrap splice keeps the TX's tail, the CIP-20 message included, byte for byte (#167).
    expect(auxiliaryDataHexOfCbor(signed)).toBe(AIRDROP_AUXILIARY_DATA_HEX);
    const decoded = Transaction.fromCBORHex(signed);
    expect(decoded.witnessSet.vkeyWitnesses ?? []).toHaveLength(tx.witnesses.vkey);
    expect(decoded.witnessSet.bootstrapWitnesses ?? []).toHaveLength(tx.witnesses.bootstrap);
    expect(tx.witnesses.bootstrap).toBeGreaterThan(0);
  });

  it("refuses a signed TX bigger than its fee pays for (#156)", () => {
    const vkeyTx = plan.txs.find((t) => t.witnesses.vkey > 0 && t.witnesses.bootstrap === 0)!;
    const extra = Array.from({ length: 20 }, () => signFor(vkeyTx, makeKey(r)));
    const bloated = new TransactionWitnessSet.TransactionWitnessSet({ vkeyWitnesses: [signFor(vkeyTx, key), ...extra] });
    expect(() => attachWitnesses(vkeyTx, bloated)).toThrow(/its fee covers/);
    // The limit is the plan's own: size plus the margin it was planned with.
    expect(vkeyTx.maxSignedSize).toBe(vkeyTx.size + SIZE_MARGIN_BYTES);
    const witnesses = TransactionWitnessSet.fromVKeyWitnesses([signFor(vkeyTx, key)]);
    expect(txHashOfCbor(attachWitnesses(vkeyTx, witnesses))).toBe(vkeyTx.txHash);
    expect(() => attachWitnesses({ ...vkeyTx, maxSignedSize: vkeyTx.size - 1 }, witnesses)).toThrow(/its fee covers/);
  });
});
