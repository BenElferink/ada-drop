/**
 * #167: every airdrop TX carries the CIP-20 message "🪂 Airdropped with https://adadrop.app".
 * Planned, measured, paid for, signed (bulk and one by one), submitted and restored with it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { blake2b } from "@noble/hashes/blake2.js";
import * as Address from "@evolution-sdk/evolution/Address";
import * as AuxiliaryData from "@evolution-sdk/evolution/AuxiliaryData";
import * as AuxiliaryDataHash from "@evolution-sdk/evolution/AuxiliaryDataHash";
import * as Metadata from "@evolution-sdk/evolution/Metadata";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionBody from "@evolution-sdk/evolution/TransactionBody";
import * as TransactionHash from "@evolution-sdk/evolution/TransactionHash";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import type { StakeKey } from "@/@types";
import { MAINNET_PROTOCOL_PARAMS as PP } from "./fixtures/mainnetProtocolParams";
import { createMockLedger, testWallet } from "./fixtures/mockCip30Ledger";
import { ada, makeRecipients, rng } from "./fixtures/plannerWallets";
import { planPayout } from "./planPayout";
import type { PlanPayoutParams, PlannedTx } from "./planTypes";
import { signPlannedTxs } from "./signPlannedTxs";
import { SIZE_MARGIN_BYTES, TX_CODEC, auxiliaryDataHexOfCbor, hexToBytes, minFeeForSize, placeholderWitnessSet, txHashOfCbor, witnessNeeds } from "./txMeasure";
import { AIRDROP_AUXILIARY_DATA_HEX, AIRDROP_TX_MESSAGE, CIP20_LABEL } from "./txMessage";

afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** `{ 674: { "msg": ["🪂 Airdropped with https://adadrop.app"] } }`, written out by hand. */
const EXPECTED_AUX_HEX =
  "a1" + // map(1)
  "1902a2" + // 674
  "a1" + // map(1)
  "636d7367" + // "msg"
  "81" + // array(1)
  "7828" + // text(40)
  Buffer.from(AIRDROP_TX_MESSAGE, "utf8").toString("hex");

/** Bytes the message adds to a TX: the auxiliary data in place of `null` (f6), and `7: hash` in the body. */
const MESSAGE_BYTES = EXPECTED_AUX_HEX.length / 2 - 1 + (1 + 2 + 32);

const DEV = { address: "", stakeKey: "stake_test1dev" as StakeKey, lovelace: 5_000_000 };

const setup = (seed: number, recipients: number, shapes = [{ lovelace: ada(100_000) }]) => {
  const w = testWallet(seed, shapes);
  const list = makeRecipients(rng(seed + 1), recipients, () => 2_000_000, { networkId: 0 });
  const params: PlanPayoutParams = {
    utxos: w.utxos,
    changeAddress: w.address,
    protocolParams: PP,
    recipients: list,
    tokenUnit: "lovelace",
    devFee: { ...DEV, address: testWallet(seed + 2, []).address },
    ttl: 100_000_000n,
  };
  return { w, list, params };
};

/** The planned TX carries exactly the message, and its body commits to those bytes. */
const expectMessage = (cbor: string) => {
  const aux = auxiliaryDataHexOfCbor(cbor);
  expect(aux).toBe(EXPECTED_AUX_HEX);
  const tx = Transaction.fromCBORHex(cbor);
  expect(tx.body.auxiliaryDataHash && AuxiliaryDataHash.toHex(tx.body.auxiliaryDataHash)).toBe(toHex(blake2b(hexToBytes(aux), { dkLen: 32 })));
  const msg = Metadata.get(tx.auxiliaryData!.metadata!, CIP20_LABEL) as Map<string, string[]>;
  expect(msg.get("msg")).toEqual([AIRDROP_TX_MESSAGE]);
};

/** Signed size of the same TX without the message (no auxiliary data, no hash in the body). */
const sizeWithoutMessage = (planned: PlannedTx) => {
  const { body } = Transaction.fromCBORHex(planned.cbor);
  const bare = new TransactionBody.TransactionBody({ inputs: body.inputs, outputs: body.outputs, fee: body.fee, ...(body.ttl !== undefined ? { ttl: body.ttl } : {}) });
  const tx = new Transaction.Transaction({ body: bare, witnessSet: placeholderWitnessSet(witnessNeeds(planned.inputs)), isValid: true, auxiliaryData: null });
  return Transaction.toCBORBytes(tx, TX_CODEC).length;
};

describe("CIP-20 airdrop message (#167)", { timeout: 120_000 }, () => {
  it("is label 674 with the one 40-byte line, encoded as expected", () => {
    expect(Buffer.byteLength(AIRDROP_TX_MESSAGE, "utf8")).toBe(40);
    expect(AIRDROP_AUXILIARY_DATA_HEX).toBe(EXPECTED_AUX_HEX);
    const decoded = AuxiliaryData.fromCBORHex(AIRDROP_AUXILIARY_DATA_HEX);
    expect([...decoded.metadata!.keys()]).toEqual([674n]);
    expect(MESSAGE_BYTES).toBe(86);
  });

  it("every TX of a chained plan carries it, with a matching hash, and the planned hash covers it", () => {
    const { params } = setup(1, 900);
    const plan = planPayout(params);
    expect(plan.txs.length).toBeGreaterThan(2);
    expect(plan.txs[1].inputs.some((u) => u.txHash === plan.txs[0].txHash)).toBe(true); // chained through change
    for (const planned of plan.txs) {
      expectMessage(planned.cbor);
      expect(txHashOfCbor(planned.cbor)).toBe(planned.txHash);
    }
  });

  it("the measured size and the fee count the message and its hash", () => {
    const { params } = setup(2, 900);
    const plan = planPayout(params);
    for (const planned of plan.txs) {
      // Unsigned CBOR (message included) with the empty witness set swapped for the placeholders.
      const witnessBytes = TransactionWitnessSet.toCBORBytes(placeholderWitnessSet(witnessNeeds(planned.inputs))).length;
      expect(planned.cbor.length / 2 - 1 + witnessBytes).toBe(planned.size);
      expect(planned.size - sizeWithoutMessage(planned)).toBe(MESSAGE_BYTES);
      expect(planned.fee).toBeGreaterThanOrEqual(minFeeForSize(planned.size + SIZE_MARGIN_BYTES, PP));
      expect(planned.maxSignedSize).toBe(planned.size + SIZE_MARGIN_BYTES);
    }
  });

  it("a TX packed right up to the size limit still fits with the message, signed", async () => {
    const { w, params } = setup(3, 900);
    const plan = planPayout(params);
    const full = plan.txs[0];
    // Maximal packing: under the limit, with less room left than one more recipient output needs.
    expect(full.size).toBeLessThanOrEqual(plan.sizeLimit);
    expect(plan.sizeLimit - full.size).toBeLessThan(70);
    expect(full.maxSignedSize!).toBeLessThanOrEqual(PP.maxTxSize);
    const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos });
    const { signed } = await signPlannedTxs(ledger.wallet, [full], { bulk: true });
    expect(signed[0].length / 2).toBeLessThanOrEqual(full.maxSignedSize!);
    expect(signed[0].length / 2).toBeLessThanOrEqual(PP.maxTxSize);
    expectMessage(signed[0]);
  });

  for (const bulk of [true, false]) {
    it(`${bulk ? "bulk (CIP-103)" : "sequential"} signing keeps it byte-exact; the ledger accepts the chain`, async () => {
      const { w, list, params } = setup(4, 700);
      const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos, cip103: bulk });
      const plan = planPayout(params);
      const result = await signPlannedTxs(ledger.wallet, plan.txs, { bulk });
      expect(result.method).toBe(bulk ? "bulk" : "sequential");
      expect(result.signed).toHaveLength(plan.txs.length);
      result.signed.forEach((cbor, i) => {
        const planned = plan.txs[i];
        expect(txHashOfCbor(cbor)).toBe(planned.txHash);
        expect(auxiliaryDataHexOfCbor(cbor)).toBe(auxiliaryDataHexOfCbor(planned.cbor));
        expect(cbor.length / 2).toBeLessThanOrEqual(planned.maxSignedSize!);
        expectMessage(cbor);
      });
      // The mock node checks the auxiliary data hash, signatures and value on submit.
      for (const cbor of result.signed) await ledger.wallet.submitTx(cbor);
      await ledger.confirmTx(plan.txs[plan.txs.length - 1].txHash);
      for (const r of list) expect(ledger.paidTo(r.address)).toHaveLength(1);
    });
  }

  it("the mock node refuses a TX whose auxiliary data doesn't match its body's hash", async () => {
    const { w, params } = setup(5, 3);
    const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos });
    const plan = planPayout(params);
    const { signed } = await signPlannedTxs(ledger.wallet, plan.txs, { bulk: true });
    const tampered = signed[0].replace(Buffer.from("adadrop", "utf8").toString("hex"), Buffer.from("evildrp", "utf8").toString("hex"));
    expect(txHashOfCbor(tampered)).toBe(plan.txs[0].txHash);
    await expect(ledger.wallet.submitTx(tampered)).rejects.toMatchObject({ info: "ConflictingMetadataHash" });
  });

  it("an in-flight TX restored from its saved CBOR (readInFlight's path) still decodes", async () => {
    const { w, list, params } = setup(6, 5);
    const ledger = createMockLedger({ changeAddress: w.address, keys: [w.key], utxos: w.utxos });
    const plan = planPayout(params);
    for (const cbor of [plan.txs[0].cbor, (await signPlannedTxs(ledger.wallet, plan.txs, { bulk: true })).signed[0]]) {
      // What payout-store.ts readInFlight does with `tx.cbor`.
      const decoded = Transaction.fromCBORHex(cbor);
      const addresses = decoded.body.outputs.map((o) => Address.toBech32(o.address));
      expect(addresses[0]).toBe(params.devFee!.address);
      for (const r of list) expect(addresses).toContain(r.address);
      expect(decoded.body.inputs.map((i) => `${TransactionHash.toHex(i.transactionId)}#${Number(i.index)}`)).toEqual(
        plan.txs[0].inputs.map((u) => `${u.txHash}#${u.outputIndex}`),
      );
      expect(decoded.body.ttl).toBe(100_000_000n);
      expect(txHashOfCbor(cbor)).toBe(plan.txs[0].txHash);
    }
  });

  it("a replacement plan (requiredInputs) carries it too", () => {
    const { w, params } = setup(7, 3, [{ lovelace: ada(1_000) }, { lovelace: ada(5) }]);
    const replacement = planPayout({ ...params, utxos: [w.utxos[0]], requiredInputs: [w.utxos[1]] });
    expect(replacement.txs[0].inputs).toContainEqual(w.utxos[1]);
    replacement.txs.forEach((t) => expectMessage(t.cbor));
  });

  it("the fee wallet on the list still gets both its payout and the separate fee", () => {
    const { list, params } = setup(8, 300);
    const row = list[150];
    const plan = planPayout({ ...params, devFee: { address: row.address, stakeKey: row.stakeKey, lovelace: 5_000_000 } });
    const outputs = plan.txs.flatMap((t) => Transaction.fromCBORHex(t.cbor).body.outputs.map((o) => ({ address: Address.toBech32(o.address), lovelace: o.assets.lovelace })));
    const toDev = outputs.filter((o) => o.address === row.address).map((o) => o.lovelace).sort();
    expect(toDev).toEqual([2_000_000n, 5_000_000n]);
    plan.txs.forEach((t) => expectMessage(t.cbor));
  });
});
