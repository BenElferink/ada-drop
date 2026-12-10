import { afterEach, describe, expect, it } from "vitest";
import * as Address from "@evolution-sdk/evolution/Address";
import * as Assets from "@evolution-sdk/evolution/Assets";
import * as CBOR from "@evolution-sdk/evolution/CBOR";
import * as Credential from "@evolution-sdk/evolution/Credential";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionHash from "@evolution-sdk/evolution/TransactionHash";
import * as TxOut from "@evolution-sdk/evolution/TxOut";
import * as VKey from "@evolution-sdk/evolution/VKey";
import type { PayoutRecipient, StakeKey } from "@/@types";
import { MIN_LOVELACES_PER_WALLET } from "@/constants/common";
import { buildPayoutTx, feeProblem, isPayableAddress, planPayout, preparePlan, verifyPayoutPlan } from "./planPayout";
import { PayoutPlanError, type PayoutPlan, type PlanPayoutParams, type PlannerAssets, type PlannerUtxo } from "./planTypes";
import * as TransactionBody from "@evolution-sdk/evolution/TransactionBody";
import * as TransactionInput from "@evolution-sdk/evolution/TransactionInput";
import {
  SIZE_MARGIN_BYTES,
  TX_CODEC,
  cborHeadLen,
  minLovelaceForBytes,
  txHashOfCbor,
  minLovelaceFor,
  multiAssetBytes,
  outputFixedBytes,
  splitAssetsByValueSize,
  toEvolutionAssets,
  valueSize,
} from "./txMeasure";
import { MAINNET_PROTOCOL_PARAMS as PP } from "./fixtures/mainnetProtocolParams";
import {
  ada,
  assetsOf,
  baseAddress,
  byronLikeAddress,
  enterpriseAddress,
  makeKey,
  makeRecipients,
  nftUnit,
  policy,
  rng,
  signPlan,
  utxo,
  type Rng,
  type TestKey,
} from "./fixtures/plannerWallets";

type Wallet = {
  utxos: PlannerUtxo[];
  changeAddress: string;
  keys: Map<string, TestKey>;
};

const paymentKeyOf = (address: string): string | null => {
  try {
    const parsed = Address.fromBech32(address);
    return parsed.paymentCredential._tag === "KeyHash" ? Buffer.from(parsed.paymentCredential.hash).toString("hex") : null;
  } catch {
    return null;
  }
};

const walletWithKeys = (r: Rng, keyCount: number) => {
  const stake = makeKey(r);
  const keys = Array.from({ length: keyCount }, () => makeKey(r));
  const map = new Map(keys.map((k) => [k.keyHash, k]));
  return { stake, keys, map, address: (i: number) => baseAddress(keys[i % keys.length], stake) };
};

const DEV_FEE = (r: Rng) => {
  const k = makeKey(r);
  return { address: baseAddress(k), stakeKey: `stake1dev${k.keyHash.slice(0, 8)}` as StakeKey, lovelace: 3_000_000 };
};

const outputUnits = (out: TxOut.TransactionOutput): PlannerAssets => assetsOf(out.assets);

const sizeRows: string[] = [];

// The planner is synchronous: yield to the event loop between tests so vitest's worker RPC is
// answered (otherwise a long run of CPU-bound tests can time it out on a busy machine).
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/**
 * Checks the plan from the signed bytes alone: sizes, signatures, value conservation, output
 * limits, fees, exactly-once payment, chaining, and that packing is maximal.
 */
const checkPlan = (name: string, plan: PayoutPlan, params: PlanPayoutParams, wallet: Wallet) => {
  const { protocolParams } = params;
  const signed = signPlan(plan, wallet.keys, paymentKeyOf);
  const known = new Map<string, { lovelace: bigint; assets: PlannerAssets; address: string }>(
    params.utxos.map((u) => [`${u.txHash}#${u.outputIndex}`, { lovelace: u.lovelace, assets: u.assets, address: u.address }]),
  );
  const paidCount = new Map<string, number>();
  const recipientsByKey = new Map<string, PayoutRecipient>(params.recipients.filter((r) => !r.txHash).map((r) => [r.stakeKey, r]));
  const { minFeeA, minFeeB } = protocolParams;
  const minFee = (bytes: number) => BigInt(minFeeA) * BigInt(bytes) + BigInt(minFeeB);
  let devOutputs = 0;
  const decoded: Transaction.Transaction[] = [];
  const changeRefs = new Set<string>();

  signed.forEach((s, k) => {
    const planned = plan.txs[k];
    expect(s.size).toBeLessThanOrEqual(protocolParams.maxTxSize);
    expect(s.size).toBeLessThanOrEqual(plan.sizeLimit);
    expect(s.size).toBe(planned.size);
    expect(s.hash).toBe(planned.txHash);
    const tx = Transaction.fromCBORHex(s.signed);
    decoded.push(tx);
    // Canonical CBOR, as hardware wallets (cardano-hw-cli) require: re-encoding changes nothing.
    const unsigned = Transaction.fromCBORHex(planned.cbor);
    expect(Transaction.toCBORHex(unsigned, CBOR.TX_HW_CLI_OPTIONS)).toBe(planned.cbor);
    expect(Transaction.toCBORHex(unsigned, CBOR.TX_CANONICAL_OPTIONS)).toBe(planned.cbor);
    for (const w of tx.witnessSet.vkeyWitnesses ?? []) {
      expect(VKey.verify(w.vkey, TransactionHash.toBytes(TransactionHash.fromHex(planned.txHash)), w.signature.bytes)).toBe(true);
    }
    expect(tx.body.fee).toBeGreaterThanOrEqual(minFee(s.size + SIZE_MARGIN_BYTES));
    // No overpaying: beyond the size-based fee, only dust with nowhere else to go (checked
    // against the pool below), plus a few bytes when change shrank while the fee converged.
    expect(tx.body.fee - planned.dustToFee).toBeLessThanOrEqual(minFee(s.size + SIZE_MARGIN_BYTES + 80));
    expect(planned.dustToFee).toBeLessThan(protocolParams.coinsPerUtxoByte * 300n);
    // Payment outputs, by the roles the plan declares; each is checked against the input list.
    const roles = new Map<number, { stakeKey: string | null; address: string; payout: bigint }>();
    if (planned.devFee) {
      expect(k).toBe(0);
      expect(planned.devFee.outputIndex).toBe(0);
      roles.set(0, { stakeKey: null, address: params.devFee!.address, payout: BigInt(params.devFee!.lovelace) });
    }
    for (const declared of planned.recipients) {
      const recipient = recipientsByKey.get(declared.stakeKey);
      expect(recipient, `TX ${k} pays ${declared.stakeKey}, who is not an unpaid recipient`).toBeDefined();
      expect(roles.has(declared.outputIndex)).toBe(false);
      roles.set(declared.outputIndex, { stakeKey: recipient!.stakeKey, address: recipient!.address, payout: BigInt(recipient!.payout) });
    }

    let lovelace = 0n;
    const balance: PlannerAssets = {};
    for (const input of tx.body.inputs) {
      const key = `${TransactionHash.toHex(input.transactionId)}#${Number(input.index)}`;
      const spent = known.get(key);
      expect(spent, `input ${key} of TX ${k} is unknown or already spent`).toBeDefined();
      known.delete(key);
      lovelace += spent!.lovelace;
      for (const [u, q] of Object.entries(spent!.assets)) balance[u] = (balance[u] ?? 0n) + q;
    }
    lovelace -= tx.body.fee;
    tx.body.outputs.forEach((out, index) => {
      const address = Address.toBech32(out.address);
      const units = outputUnits(out);
      lovelace -= out.assets.lovelace;
      for (const [u, q] of Object.entries(units)) balance[u] = (balance[u] ?? 0n) - q;
      expect(Assets.toCBORBytes(out.assets).length).toBeLessThanOrEqual(protocolParams.maxValueSize);
      const minUtxo = protocolParams.coinsPerUtxoByte * (160n + BigInt(TxOut.toCBORBytes(out).length));
      expect(out.assets.lovelace).toBeGreaterThanOrEqual(minUtxo);
      known.set(`${planned.txHash}#${index}`, { lovelace: out.assets.lovelace, assets: units, address });

      const role = roles.get(index);
      if (!role) {
        // Not a payment: must be change, after every payment output.
        expect(address, `TX ${k} output ${index} is neither a payment nor change`).toBe(wallet.changeAddress);
        expect(index).toBeGreaterThanOrEqual(roles.size);
        changeRefs.add(`${planned.txHash}#${index}`);
        return;
      }
      expect(address, `TX ${k} output ${index} goes to the wrong address`).toBe(role.address);
      if (role.stakeKey === null) {
        expect(out.assets.lovelace).toBe(role.payout);
        expect(Object.keys(units)).toHaveLength(0);
        devOutputs++;
        return;
      }
      if (params.tokenUnit === "lovelace") {
        expect(out.assets.lovelace).toBe(role.payout);
        expect(Object.keys(units)).toHaveLength(0);
      } else {
        expect(units).toEqual({ [params.tokenUnit]: role.payout });
        // Token outputs carry exactly their min ADA: the smallest coin whose own encoding is counted.
        expect(out.assets.lovelace).toBe(minUtxo);
      }
      paidCount.set(role.stakeKey, (paidCount.get(role.stakeKey) ?? 0) + 1);
    });
    expect(lovelace, `TX ${k} lovelace conservation`).toBe(0n);
    expect(Object.entries(balance).filter(([, q]) => q !== 0n), `TX ${k} asset conservation`).toEqual([]);
  });

  // Exactly once, with the dev fee once in TX 0.
  const expected = params.recipients.filter(
    (r) => !r.txHash && (params.tokenUnit !== "lovelace" || r.payout >= MIN_LOVELACES_PER_WALLET),
  );
  expect(paidCount.size).toBe(expected.length);
  for (const r of expected) expect(paidCount.get(r.stakeKey)).toBe(1);
  expect(devOutputs).toBe(params.devFee ? 1 : 0);

  // Across the chain: wallet inputs = recipient outputs + dev fee + fees + change still unspent.
  const consumed = params.utxos.filter((u) => !known.has(`${u.txHash}#${u.outputIndex}`));
  const consumedLovelace = consumed.reduce((s, u) => s + u.lovelace, 0n);
  const leftoverChange = [...known.entries()].filter(([ref]) => changeRefs.has(ref)).reduce((s, [, v]) => s + v.lovelace, 0n);
  const fees = decoded.reduce((s, t) => s + t.body.fee, 0n);
  expect(fees).toBe(plan.totals.fees);
  expect(consumedLovelace).toBe(plan.totals.recipientLovelace + plan.totals.devFeeLovelace + fees + leftoverChange);

  // Maximal packing: one more recipient makes any non-final TX exceed the limit.
  const prepared = preparePlan(params);
  let pool = prepared.pool;
  let start = 0;
  plan.txs.forEach((planned, k) => {
    const count = planned.recipients.length;
    expect(prepared.queue.slice(start, start + count).map((p) => p.stakeKey)).toEqual(planned.recipients.map((r) => r.stakeKey));
    if (k < plan.txs.length - 1) {
      const payments = [...(k === 0 && prepared.devPayment ? [prepared.devPayment] : []), ...prepared.queue.slice(start, start + count + 1)];
      const result = buildPayoutTx(prepared.ctx, pool, payments);
      expect(result.ok, `TX ${k} could take one more recipient`).toBe(false);
      expect(!result.ok && result.reason).toBe("size");
      expect(!result.ok && result.reason === "size" && result.size).toBeGreaterThan(plan.sizeLimit);
    }
    const tx = decoded[k];
    if (planned.dustToFee > 0n) {
      // Dust goes to the fee only when no unspent ADA-only UTxO could have carried it.
      const spentNow = new Set(tx.body.inputs.map((i) => `${TransactionHash.toHex(i.transactionId)}#${Number(i.index)}`));
      expect(pool.filter((u) => !spentNow.has(`${u.txHash}#${u.outputIndex}`) && !Object.keys(u.assets).length)).toEqual([]);
    }
    const spent = new Set(tx.body.inputs.map((i) => `${TransactionHash.toHex(i.transactionId)}#${Number(i.index)}`));
    pool = [
      ...pool.filter((u) => !spent.has(`${u.txHash}#${u.outputIndex}`)),
      ...tx.body.outputs
        .map((out, index) => ({ out, index }))
        .filter(({ index }) => changeRefs.has(`${planned.txHash}#${index}`))
        .map(({ out, index }) => ({
          txHash: planned.txHash,
          outputIndex: index,
          address: wallet.changeAddress,
          lovelace: out.assets.lovelace,
          assets: outputUnits(out),
          hasScriptRef: false,
        })),
    ];
    start += count;
  });

  const sizes = signed.map((s) => s.size);
  sizeRows.push(
    `| ${name} | ${expected.length} | ${plan.txs.length} | ${sizes.join(", ")} | ${Math.max(...sizes)} / ${protocolParams.maxTxSize} | ${Math.max(...plan.txs.map((t) => t.witnesses.vkey))} | ${plan.txs.reduce((s, t) => s + t.inputs.length, 0)} |`,
  );
  return { signed, decoded };
};

const run = (params: PlanPayoutParams, wallet: Wallet, name: string) => {
  const plan = planPayout(params);
  return { plan, ...checkPlan(name, plan, params, wallet) };
};

// Each case plans, signs, decodes and re-probes hundreds of TXs; allow for a busy CI machine.
describe("planPayout wallet shapes", { timeout: 60_000 }, () => {
  it("one large ADA UTxO: chains TXs through change and fills each to the limit", () => {
    const r = rng(1);
    const w = walletWithKeys(r, 1);
    const wallet: Wallet = { utxos: [utxo(r, w.address(0), ada(1_000_000))], changeAddress: w.address(0), keys: w.map };
    const recipients = makeRecipients(r, 1200, () => r.int(1, 50) * 1_000_000);
    const params: PlanPayoutParams = { utxos: wallet.utxos, changeAddress: wallet.changeAddress, protocolParams: PP, recipients, tokenUnit: "lovelace", devFee: DEV_FEE(r) };
    const { plan } = run(params, wallet, "1 large ADA UTxO, ADA payout");
    expect(plan.txs.length).toBeGreaterThan(1);
    for (let k = 1; k < plan.txs.length; k++) {
      expect(plan.txs[k].inputs.map((i) => i.txHash)).toContain(plan.txs[k - 1].txHash);
    }
    expect(plan.txs[0].devFee?.outputIndex).toBe(0);
    for (const tx of plan.txs.slice(0, -1)) expect(tx.size).toBeGreaterThan(plan.sizeLimit - 120);
  });

  it("500 dust UTxOs", () => {
    const r = rng(2);
    const w = walletWithKeys(r, 1);
    const utxos = Array.from({ length: 500 }, () => utxo(r, w.address(0), r.bigint(ada(1), ada(2.5))));
    const wallet: Wallet = { utxos, changeAddress: w.address(0), keys: w.map };
    const recipients = makeRecipients(r, 250, () => r.int(1_000_000, 2_000_000));
    const params: PlanPayoutParams = { utxos, changeAddress: wallet.changeAddress, protocolParams: PP, recipients, tokenUnit: "lovelace", devFee: DEV_FEE(r) };
    const { plan } = run(params, wallet, "500 dust UTxOs, ADA payout");
    expect(plan.txs.reduce((s, t) => s + t.inputs.length, 0)).toBeGreaterThan(100);
  });

  it("NFT-heavy wallet with no ADA-only UTxO splits change by maxValueSize", () => {
    const r = rng(3);
    const w = walletWithKeys(r, 1);
    const policies = Array.from({ length: 6 }, () => policy(r));
    // 28-byte asset names, as most CIP-25/68 collections use; ~240 of them overflow one change value.
    const utxos = Array.from({ length: 40 }, () => {
      const assets: PlannerAssets = {};
      for (let i = 0; i < 8; i++) assets[`${policies[r.int(0, 5)]}${r.hex(28)}`] = 1n;
      return utxo(r, w.address(0), r.bigint(ada(20), ada(30)), assets);
    });
    expect(utxos.reduce((s, u) => s + Object.keys(u.assets).length, 0)).toBeGreaterThanOrEqual(300);
    const wallet: Wallet = { utxos, changeAddress: w.address(0), keys: w.map };
    const recipients = makeRecipients(r, 120, () => r.int(5, 8) * 1_000_000);
    const params: PlanPayoutParams = { utxos, changeAddress: wallet.changeAddress, protocolParams: PP, recipients, tokenUnit: "lovelace", devFee: DEV_FEE(r) };
    const { plan } = run(params, wallet, "NFT-heavy (320 assets), no ADA-only UTxO");
    expect(plan.txs.some((t) => t.change.filter((c) => Object.keys(c.assets).length).length > 1)).toBe(true);
  });

  it("multi-address wallet needs one witness per payment key", () => {
    const r = rng(4);
    const w = walletWithKeys(r, 6);
    const utxos = Array.from({ length: 60 }, (_, i) => utxo(r, w.address(i), ada(40)));
    const wallet: Wallet = { utxos, changeAddress: w.address(0), keys: w.map };
    const recipients = makeRecipients(r, 800, () => r.int(1_000_000, 2_500_000));
    const params: PlanPayoutParams = { utxos, changeAddress: wallet.changeAddress, protocolParams: PP, recipients, tokenUnit: "lovelace", devFee: DEV_FEE(r) };
    const { plan, signed } = run(params, wallet, "multi-address (6 payment keys)");
    expect(Math.max(...plan.txs.map((t) => t.witnesses.vkey))).toBeGreaterThan(1);
    signed.forEach((s, k) => expect(s.witnesses).toHaveLength(plan.txs[k].witnesses.vkey));
  });

  it("token payout with the token spread over many UTxOs", () => {
    const r = rng(5);
    const w = walletWithKeys(r, 2);
    const token = `${policy(r)}${Buffer.from("DROP").toString("hex")}`;
    const others = Array.from({ length: 4 }, () => policy(r));
    const utxos = [
      ...Array.from({ length: 120 }, (_, i) => {
        const assets: PlannerAssets = { [token]: r.bigint(50n, 500n) };
        for (let j = r.int(0, 3); j > 0; j--) assets[nftUnit(r, others[r.int(0, 3)])] = 1n;
        return utxo(r, w.address(i), r.bigint(ada(1.5), ada(3)), assets);
      }),
      ...Array.from({ length: 5 }, () => utxo(r, w.address(0), ada(300))),
    ];
    const wallet: Wallet = { utxos, changeAddress: w.address(0), keys: w.map };
    const recipients = makeRecipients(r, 600, () => r.int(10, 60));
    const params: PlanPayoutParams = { utxos, changeAddress: wallet.changeAddress, protocolParams: PP, recipients, tokenUnit: token, devFee: DEV_FEE(r) };
    const { plan } = run(params, wallet, "token spread over 120 UTxOs, token payout");
    expect(plan.totals.quantity).toBe(recipients.reduce((s, x) => s + BigInt(x.payout), 0n));
    expect(plan.totals.recipientLovelace).toBeGreaterThan(0n);
  });

  it("token payout from 400 small NFT-heavy UTxOs (no ADA-only UTxO) stays fast", () => {
    const r = rng(6);
    const w = walletWithKeys(r, 1);
    const token = `${policy(r)}${Buffer.from("DROP").toString("hex")}`;
    // 8000 assets in all: building their change through Assets.fromRecord took minutes.
    const utxos = Array.from({ length: 400 }, (_, i) => {
      const own = policy(r);
      const assets: PlannerAssets = {};
      for (let j = 0; j < 20; j++) assets[`${own}${r.hex(14)}`] = 1n;
      if (i % 3 === 0) assets[token] = 1000n;
      return utxo(r, w.address(0), ada(3), assets);
    });
    const wallet: Wallet = { utxos, changeAddress: w.address(0), keys: w.map };
    const recipients = makeRecipients(r, 200, () => r.int(100, 600));
    const params: PlanPayoutParams = { utxos, changeAddress: wallet.changeAddress, protocolParams: PP, recipients, tokenUnit: token, devFee: DEV_FEE(r) };
    const started = performance.now();
    const plan = planPayout(params);
    const seconds = (performance.now() - started) / 1000;
    checkPlan("400 NFT-heavy UTxOs (8000 assets), token payout", plan, params, wallet);
    expect(plan.txs.some((t) => t.change.length > 2)).toBe(true);
    expect(seconds, "planning time (s)").toBeLessThan(45);
  });
});

describe("planPayout properties on generated wallets", { timeout: 60_000 }, () => {
  for (let seed = 100; seed < 112; seed++) {
    it(`seed ${seed}`, () => {
      const r = rng(seed);
      const w = walletWithKeys(r, r.int(1, 4));
      const isToken = r.next() < 0.4;
      const token = `${policy(r)}${r.hex(r.int(0, 12))}`;
      const policies = Array.from({ length: 3 }, () => policy(r));
      const utxos: PlannerUtxo[] = [];
      for (let i = r.int(5, 150); i > 0; i--) {
        const assets: PlannerAssets = {};
        for (let j = r.int(0, r.next() < 0.3 ? 12 : 1); j > 0; j--) assets[nftUnit(r, policies[r.int(0, 2)])] = BigInt(r.int(1, 3));
        if (isToken && r.next() < 0.5) assets[token] = r.bigint(1n, 400n);
        utxos.push(utxo(r, w.address(r.int(0, 3)), r.bigint(ada(1.2), ada(r.next() < 0.1 ? 5000 : 40)), assets));
      }
      const tokenTotal = utxos.reduce((s, u) => s + (u.assets[token] ?? 0n), 0n);
      const lovelaceTotal = utxos.reduce((s, u) => s + u.lovelace, 0n);
      const count = r.int(1, 400);
      const recipients = isToken
        ? makeRecipients(r, count, () => Math.max(1, Math.floor(Number(tokenTotal) / count / 2)))
        : makeRecipients(r, count, () => Math.max(1, Math.floor((Number(lovelaceTotal) / count) * 0.6) - r.int(0, 300_000)));
      // Some already paid, some below the minimum (both skipped), one paid at the change address.
      if (recipients.length > 3) recipients[1].txHash = "ab".repeat(32);
      if (!isToken && recipients.length > 5) {
        recipients[2].payout = r.int(0, MIN_LOVELACES_PER_WALLET - 1);
        recipients[4].payout = -1;
      }
      if (recipients.length > 6 && r.next() < 0.5) recipients[6].address = w.address(0);
      const wallet: Wallet = { utxos, changeAddress: w.address(0), keys: w.map };
      const params: PlanPayoutParams = {
        utxos,
        changeAddress: wallet.changeAddress,
        protocolParams: PP,
        recipients,
        tokenUnit: isToken ? token : "lovelace",
        devFee: r.next() < 0.5 ? DEV_FEE(r) : null,
      };
      if (isToken && tokenTotal === 0n) {
        expect(() => planPayout(params)).toThrow(PayoutPlanError);
        return;
      }
      let plan: PayoutPlan;
      try {
        plan = planPayout(params);
      } catch (error) {
        // Only clean, coded errors are allowed for wallets that can't cover the payout.
        expect(error).toBeInstanceOf(PayoutPlanError);
        expect(["INSUFFICIENT_ADA", "INSUFFICIENT_TOKEN", "NOTHING_TO_PAY", "INVALID_INPUT"]).toContain((error as PayoutPlanError).code);
        return;
      }
      checkPlan(`seed ${seed}`, plan, params, wallet);
    });
  }
});

describe("planPayout errors and rules", { timeout: 60_000 }, () => {
  const r = rng(9);
  const w = walletWithKeys(r, 1);
  const base = (over: Partial<PlanPayoutParams> = {}): PlanPayoutParams => ({
    utxos: [utxo(r, w.address(0), ada(100))],
    changeAddress: w.address(0),
    protocolParams: PP,
    recipients: makeRecipients(r, 3, () => 2_000_000),
    tokenUnit: "lovelace",
    ...over,
  });
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      return error;
    }
    return null;
  };

  it("skips already-paid and below-minimum recipients, like getUnpaidRecipients", () => {
    const recipients = makeRecipients(r, 4, () => 2_000_000);
    recipients[0].txHash = "cd".repeat(32);
    recipients[1].payout = MIN_LOVELACES_PER_WALLET - 1;
    const plan = planPayout(base({ recipients }));
    expect(plan.skipped).toEqual([
      { stakeKey: recipients[0].stakeKey, reason: "already-paid" },
      { stakeKey: recipients[1].stakeKey, reason: "below-min-lovelace" },
    ]);
    expect(plan.txs.flatMap((t) => t.recipients.map((x) => x.stakeKey))).toEqual([recipients[2].stakeKey, recipients[3].stakeKey]);
  });

  it("NOTHING_TO_PAY when everyone is paid or skipped", () => {
    const recipients = makeRecipients(r, 2, () => 500_000);
    expect((code(() => planPayout(base({ recipients }))) as PayoutPlanError).code).toBe("NOTHING_TO_PAY");
  });

  it("INSUFFICIENT_ADA reports an amount that, once added, is enough (up-front check)", () => {
    const recipients = makeRecipients(r, 10, () => 20_000_000);
    const params = base({ recipients });
    const error = code(() => planPayout(params)) as PayoutPlanError;
    expect(error.code).toBe("INSUFFICIENT_ADA");
    expect(error.lovelaceShortfall).toBeGreaterThanOrEqual(ada(100));
    expect(error.lovelaceShortfall).toBeLessThan(ada(101));
    expect(error.message).toMatch(/^Not enough ADA: add [\d.]+ ADA/);
    expect(planPayout({ ...params, utxos: [...params.utxos, utxo(r, w.address(0), error.lovelaceShortfall!)] }).txs).toHaveLength(1);
  });

  it("never pays a stake key again when another row for it is already paid", () => {
    const recipients = makeRecipients(r, 3, () => 2_000_000);
    const paid = { ...recipients[0], txHash: "cd".repeat(32) };
    const again = { ...recipients[0], address: recipients[1].address };
    const oddPaid = { ...recipients[2], stakeKey: "stake1odd" as StakeKey, payout: "5" as unknown as number, txHash: "ef".repeat(32) };
    const plan = planPayout(base({ recipients: [paid, again, recipients[1], oddPaid] }));
    expect(plan.skipped).toEqual([
      { stakeKey: recipients[0].stakeKey, reason: "already-paid" },
      { stakeKey: recipients[0].stakeKey, reason: "already-paid" },
      { stakeKey: "stake1odd", reason: "already-paid" },
    ]);
    expect(plan.txs.flatMap((t) => t.recipients.map((x) => x.stakeKey))).toEqual([recipients[1].stakeKey]);
  });

  it("INSUFFICIENT_ADA when fees and min ADA tip it over", () => {
    const recipients = makeRecipients(r, 2, () => 49_950_000);
    const error = code(() => planPayout(base({ recipients }))) as PayoutPlanError;
    expect(error.code).toBe("INSUFFICIENT_ADA");
    expect(error.lovelaceShortfall).toBeGreaterThan(0n);
  });

  it("INSUFFICIENT_TOKEN", () => {
    const token = `${policy(r)}00`;
    const error = code(() =>
      planPayout(base({ tokenUnit: token, utxos: [utxo(r, w.address(0), ada(100), { [token]: 5n })], recipients: makeRecipients(r, 2, () => 3) })),
    ) as PayoutPlanError;
    expect(error.code).toBe("INSUFFICIENT_TOKEN");
    expect(error.tokenShortfall).toBe(1n);
  });

  it("RECIPIENT_TOO_LARGE when one payout needs more inputs than a TX can hold", () => {
    const utxos = Array.from({ length: 600 }, () => utxo(r, w.address(0), ada(1.1)));
    const error = code(() => planPayout(base({ utxos, recipients: makeRecipients(r, 1, () => 600_000_000) }))) as PayoutPlanError;
    expect(error.code).toBe("RECIPIENT_TOO_LARGE");
    expect(error.stakeKey).toBeDefined();
  });

  it("rejects duplicate recipients, dev rows in the list, bad amounts and foreign networks", () => {
    const recipients = makeRecipients(r, 2, () => 2_000_000);
    expect((code(() => planPayout(base({ recipients: [recipients[0], { ...recipients[1], stakeKey: recipients[0].stakeKey }] }))) as PayoutPlanError).code).toBe("INVALID_INPUT");
    expect((code(() => planPayout(base({ recipients: [{ ...recipients[0], isDev: true }] }))) as PayoutPlanError).code).toBe("INVALID_INPUT");
    expect((code(() => planPayout(base({ recipients: [{ ...recipients[0], payout: 1.5e6 + 0.5 }] }))) as PayoutPlanError).code).toBe("INVALID_INPUT");
    const testnet = makeRecipients(r, 1, () => 2_000_000, { networkId: 0 });
    expect((code(() => planPayout(base({ recipients: testnet }))) as PayoutPlanError).code).toBe("INVALID_INPUT");
    expect((code(() => planPayout(base({ changeAddress: "addr1notvalid" }))) as PayoutPlanError).code).toBe("INVALID_INPUT");
  });

  it("rejects a lovelace output below its min UTxO", () => {
    const recipients = makeRecipients(r, 1, () => 2_000_000);
    const error = code(() => planPayout(base({ recipients, devFee: { address: recipients[0].address, stakeKey: "stake1x" as StakeKey, lovelace: 500_000 } }))) as PayoutPlanError;
    expect(error.code).toBe("INVALID_INPUT");
    expect(error.message).toMatch(/min UTxO/);
  });

  it("never spends script-locked or reference-script UTxOs", () => {
    const scriptAddr = Address.toBech32(
      new Address.Address({ networkId: 1, paymentCredential: Credential.makeScriptHash(new Uint8Array(28).fill(7)) }),
    );
    const utxos = [
      utxo(r, scriptAddr, ada(1000)),
      { ...utxo(r, w.address(0), ada(1000)), hasScriptRef: true },
      utxo(r, w.address(0), ada(50)),
    ];
    const plan = planPayout(base({ utxos }));
    expect(plan.txs[0].inputs).toEqual([utxos[2]]);
  });

  it("requiredInputs: TX 0 spends every one of them, even when the wallet doesn't list them (#156)", () => {
    const big = utxo(r, w.address(0), ada(1000));
    const small = utxo(r, w.address(0), ada(5));
    // Alone, the planner would take only the big UTxO.
    expect(planPayout(base({ utxos: [big, small] })).txs[0].inputs).toEqual([big]);
    const plan = planPayout(base({ utxos: [big], requiredInputs: [small] }));
    expect(plan.txs[0].inputs.map((u) => `${u.txHash}#${u.outputIndex}`)).toContain(`${small.txHash}#${small.outputIndex}`);
    const both = planPayout(base({ utxos: [big, small], requiredInputs: [small, big] }));
    expect(both.txs[0].inputs).toHaveLength(2);
  });

  it("requiredInputs the wallet can't spend (reference script) are refused (#156)", () => {
    const refScript = { ...utxo(r, w.address(0), ada(10)), hasScriptRef: true };
    expect(code(() => planPayout(base({ requiredInputs: [refScript] })))).toMatchObject({ code: "INVALID_INPUT" });
  });

  it("measures a bootstrap witness for Byron inputs", () => {
    const byron = byronLikeAddress(r);
    const utxos = [utxo(r, byron, ada(100))];
    const plan = planPayout(base({ utxos }));
    expect(plan.txs[0].witnesses).toEqual({ vkey: 0, bootstrap: 1 });
    const withShelley = planPayout(base({ utxos: [{ ...utxos[0], address: w.address(0) }] }));
    // A bootstrap witness (key, signature, chain code, attributes) is larger than a vkey witness.
    expect(plan.txs[0].size - withShelley.txs[0].size).toBeGreaterThan(32 + 60);
  });

  it("keeps the size margin and pays fee for it", () => {
    const plan = planPayout(base());
    const tx = plan.txs[0];
    expect(plan.sizeLimit).toBe(PP.maxTxSize - SIZE_MARGIN_BYTES);
    expect(tx.fee).toBeGreaterThanOrEqual(BigInt(PP.minFeeA) * BigInt(tx.size + SIZE_MARGIN_BYTES) + BigInt(PP.minFeeB));
    expect(tx.fee).toBeLessThan(BigInt(PP.minFeeA) * BigInt(tx.size + SIZE_MARGIN_BYTES + 12) + BigInt(PP.minFeeB));
  });

  it("marks dust that goes to the fee when the wallet is fully spent", () => {
    const k = makeKey(r);
    const utxos = [utxo(r, w.address(0), ada(2)), utxo(r, w.address(0), ada(0.17)), utxo(r, w.address(0), ada(0.9))];
    const plan = planPayout(base({ utxos, recipients: [{ stakeKey: "stake1dust" as StakeKey, address: baseAddress(k), payout: 2_000_000 }] }));
    const tx = plan.txs[0];
    expect(tx.change).toHaveLength(0);
    expect(tx.dustToFee).toBeGreaterThan(0n);
    expect(tx.fee - tx.dustToFee).toBeLessThan(BigInt(PP.minFeeA) * BigInt(tx.size + SIZE_MARGIN_BYTES + 12) + BigInt(PP.minFeeB));
    expect(planPayout(base()).txs[0].dustToFee).toBe(0n);
  });

  it("adds an input to carry a sub-min remainder instead of burning it as fee", () => {
    const k = makeKey(r);
    const utxos = [utxo(r, w.address(0), ada(10)), utxo(r, w.address(0), ada(5))];
    const plan = planPayout(base({ utxos, recipients: [{ stakeKey: "stake1carry" as StakeKey, address: baseAddress(k), payout: 9_500_000 }] }));
    const tx = plan.txs[0];
    expect(tx.inputs).toHaveLength(2);
    expect(tx.dustToFee).toBe(0n);
    expect(tx.fee).toBeLessThan(BigInt(PP.minFeeA) * BigInt(tx.size + SIZE_MARGIN_BYTES + 80) + BigInt(PP.minFeeB));
  });

  it("pays when only folding a sub-min remainder into the fee works (inputs run out)", () => {
    // B holds an NFT and exactly its min UTxO at a (shorter) enterprise address. As change at the
    // base change address it needs more, so adding B can't help: A's small remainder goes to the fee.
    const nft = `${policy(r)}${r.hex(10)}`;
    const k = makeKey(r);
    const bAddress = enterpriseAddress(w.keys[0]);
    const minB = minLovelaceFor(Address.fromBech32(bAddress), { [nft]: 1n }, PP);
    const utxos = [utxo(r, w.address(0), ada(10)), utxo(r, bAddress, minB, { [nft]: 1n })];
    let folded = 0;
    for (let payout = 9_800_000; payout <= 9_820_000; payout += 1000) {
      const recipients = [{ stakeKey: "stake1edge" as StakeKey, address: baseAddress(k), payout }];
      const plan = planPayout(base({ utxos, recipients }));
      expect(plan.txs).toHaveLength(1);
      if (plan.txs[0].dustToFee > 0n) folded++;
    }
    expect(folded).toBeGreaterThan(0);
  });

  it("splits a change quantity above u64 across outputs", () => {
    const token = `${policy(r)}${r.hex(4)}`;
    const big = 2n ** 63n + 5n;
    const utxos = [utxo(r, w.address(0), ada(5), { [token]: big }), utxo(r, w.address(0), ada(5), { [token]: big })];
    const k = makeKey(r);
    const plan = planPayout(base({ utxos, recipients: [{ stakeKey: "stake1big" as StakeKey, address: baseAddress(k), payout: 4_000_000 }] }));
    const change = plan.txs[0].change.filter((c) => c.assets[token]);
    expect(change.length).toBe(2);
    expect(change.reduce((s, c) => s + c.assets[token], 0n)).toBe(2n * big);
    for (const c of change) expect(c.assets[token]).toBeLessThanOrEqual(2n ** 64n - 1n);
  });

  it("treats a UTxO without an explicit hasScriptRef: false as unspendable", () => {
    const loose = { ...utxo(r, w.address(0), ada(1000)) } as Partial<PlannerUtxo>;
    delete loose.hasScriptRef;
    const utxos = [loose as PlannerUtxo, utxo(r, w.address(0), ada(50))];
    expect(planPayout(base({ utxos })).txs[0].inputs).toEqual([utxos[1]]);
  });

  it("orders change assets canonically (shorter asset names first)", () => {
    const p = policy(r);
    const units = [`${p}0000`, `${p}ff`, `${p}`, `${p}aa00bb`];
    const groups = splitAssetsByValueSize(Object.fromEntries(units.map((u) => [u, 1n])), PP.maxValueSize);
    expect(Object.keys(groups[0])).toEqual([`${p}`, `${p}ff`, `${p}0000`, `${p}aa00bb`]);
    const utxos = [utxo(r, w.address(0), ada(100), Object.fromEntries(units.map((u) => [u, 1n])))];
    const plan = planPayout(base({ utxos }));
    const tx = Transaction.fromCBORHex(plan.txs[0].cbor);
    expect(Transaction.toCBORHex(tx, CBOR.TX_HW_CLI_OPTIONS)).toBe(plan.txs[0].cbor);
  });

  it("writes the optional TTL", () => {
    const plan = planPayout(base({ ttl: 123_456_789n }));
    expect(Transaction.fromCBORHex(plan.txs[0].cbor).body.ttl).toBe(123_456_789n);
  });

  it("pays everyone left when only n − 1 recipients run short of ADA (token change needs its own min ADA)", () => {
    // Recipients on enterprise addresses (small min ADA); token change at the base change
    // address needs more min ADA than one such recipient frees. Funded to the exact amount
    // paying everyone in one TX needs, all but one recipient is short while all of them fit.
    const token = `${policy(r)}${Buffer.from("DROP").toString("hex")}`;
    const rr = rng(77);
    const recipients = makeRecipients(rr, 260, () => 1000, { enterpriseShare: 1 });
    const wallet = (lovelace: bigint, list: PayoutRecipient[]) =>
      base({
        tokenUnit: token,
        recipients: list,
        utxos: [{ ...utxo(rr, w.address(0), lovelace, { [token]: BigInt(list.length * 1000) }), txHash: "ee".repeat(32), outputIndex: 0 }],
      });
    // N = one more than the planner's first guess (size limit / output bytes), so it probes N − 1.
    const sizing = preparePlan(wallet(ada(10_000), recipients));
    const N = Math.floor((sizing.ctx.sizeLimit - 400) / sizing.queue[0].outputBytes) + 1;
    const plain = recipients.slice(0, N);
    const rich = preparePlan(wallet(ada(10_000), plain));
    const all = buildPayoutTx(rich.ctx, rich.pool, rich.queue);
    if (!all.ok) throw new Error(`all ${N} recipients should fit in one TX: ${all.reason}`);
    const exact = all.tx.payments.reduce((s, p) => s + p.lovelace, 0n) + all.tx.fee;
    const tight = preparePlan(wallet(exact, plain));
    expect(buildPayoutTx(tight.ctx, tight.pool, tight.queue).ok).toBe(true);
    const nMinus1 = buildPayoutTx(tight.ctx, tight.pool, tight.queue.slice(0, N - 1));
    expect(!nMinus1.ok && nMinus1.reason).toBe("ada");
    const plan = planPayout(wallet(exact, plain));
    expect(plan.txs).toHaveLength(1);
    expect(plan.txs[0].recipients).toHaveLength(N);
  });

  it("prefers one large UTxO over hundreds of small ones when it frees more ADA", () => {
    const nft = `${policy(r)}${r.hex(8)}`;
    const small = Array.from({ length: 700 }, () => utxo(r, w.address(0), ada(1.5)));
    const big = utxo(r, w.address(0), ada(10_000), { [nft]: 1n });
    const plan = planPayout(base({ utxos: [...small, big], recipients: makeRecipients(r, 1, () => 1_000_000_000) }));
    expect(plan.txs[0].inputs).toEqual([big]);

    const token = `${policy(r)}${r.hex(4)}`;
    const crumbs = Array.from({ length: 600 }, () => utxo(r, w.address(0), ada(1.3), { [token]: 10n }));
    const hoard = utxo(r, w.address(0), ada(50), { [token]: 1_000_000n, [nft]: 1n });
    const tokenPlan = planPayout(base({ tokenUnit: token, utxos: [...crumbs, hoard], recipients: makeRecipients(r, 1, () => 5000) }));
    expect(tokenPlan.txs[0].inputs).toEqual([hoard]);
  });

  it("reports an ADA shortfall that, once added, is enough", () => {
    const k = makeKey(r);
    const shortfallOf = (params: PlanPayoutParams) => {
      const error = code(() => planPayout(params)) as PayoutPlanError;
      expect(error.code).toBe("INSUFFICIENT_ADA");
      return error.lovelaceShortfall!;
    };
    const cases: [PlannerUtxo[], number][] = [
      // Passes the up-front check; the fee and the NFT's change min ADA tip it over.
      [[utxo(r, w.address(0), ada(100), { [`${policy(r)}${r.hex(6)}`]: 1n })], 99_500_000],
      // The remainder is below min UTxO and the fee alone is a little short.
      [[utxo(r, w.address(0), ada(10))], 9_840_000],
    ];
    for (const [utxos, payout] of cases) {
      const recipients = [{ stakeKey: "stake1short" as StakeKey, address: baseAddress(k), payout }];
      const shortfall = shortfallOf(base({ utxos, recipients }));
      // Tight: within one input's fee of the true gap, not the min UTxO of a change output.
      expect(shortfall).toBeLessThan(ada(0.9));
      const topUp = utxo(r, w.address(0), shortfall);
      const plan = planPayout(base({ utxos: [...utxos, topUp], recipients }));
      expect(plan.txs).toHaveLength(1);
    }
    expect(shortfallOf(base({ utxos: [utxo(r, w.address(0), ada(10))], recipients: [{ stakeKey: "stake1short" as StakeKey, address: baseAddress(k), payout: 9_840_000 }] }))).toBeLessThan(ada(0.05));
  });

  it("rejects an out-of-range TTL and malformed containers with INVALID_INPUT", () => {
    for (const ttl of [-1n, 2n ** 64n, 5 as unknown as bigint]) {
      expect((code(() => planPayout(base({ ttl }))) as PayoutPlanError).code).toBe("INVALID_INPUT");
    }
    expect(planPayout(base({ ttl: 2n ** 64n - 1n })).txs).toHaveLength(1);
    const good = base();
    const broken: Partial<PlanPayoutParams>[] = [
      { utxos: [{ ...good.utxos[0], assets: undefined as unknown as PlannerAssets }] },
      { utxos: [{ ...good.utxos[0], address: undefined as unknown as string }] },
      { utxos: null as unknown as PlannerUtxo[] },
      { recipients: null as unknown as PayoutRecipient[] },
      { recipients: [null as unknown as PayoutRecipient] },
      { devFee: { address: undefined as unknown as string, stakeKey: "stake1x" as StakeKey, lovelace: 3_000_000 } },
    ];
    for (const over of broken) {
      const error = code(() => planPayout(base(over)));
      expect(error).toBeInstanceOf(PayoutPlanError);
      expect((error as PayoutPlanError).code).toBe("INVALID_INPUT");
    }
  });

  it("skips zero and negative lovelace payouts like getUnpaidRecipients", () => {
    const recipients = makeRecipients(r, 3, () => 2_000_000);
    recipients[0].payout = 0;
    recipients[1].payout = -5;
    const plan = planPayout(base({ recipients }));
    expect(plan.skipped.map((x) => x.reason)).toEqual(["below-min-lovelace", "below-min-lovelace"]);
    expect(plan.txs[0].recipients.map((x) => x.stakeKey)).toEqual([recipients[2].stakeKey]);
  });

  it("computes value and output sizes exactly as Evolution serializes them", () => {
    const rr = rng(55);
    for (let trial = 0; trial < 21; trial++) {
      const assets: PlannerAssets = {};
      const policies = Array.from({ length: rr.int(1, 30) }, () => policy(rr));
      for (let i = rr.int(0, 300); i > 0; i--) {
        assets[`${policies[rr.int(0, policies.length - 1)]}${rr.hex(rr.int(0, 32))}`] = rr.bigint(1n, rr.next() < 0.5 ? 30n : 2n ** 64n - 1n);
      }
      const lovelace = [0n, 23n, 24n, 255n, 65_536n, 2n ** 32n, 2n ** 64n - 1n][trial % 7];
      const fast = toEvolutionAssets(lovelace, assets);
      const reference = Assets.fromRecord({ ...assets, lovelace });
      const hex = (a: Assets.Assets) => Buffer.from(Assets.toCBORBytes(a, CBOR.CANONICAL_OPTIONS)).toString("hex");
      expect(hex(fast)).toBe(hex(reference));
      expect(valueSize(lovelace, assets)).toBe(Assets.toCBORBytes(reference).length);
      const address = Address.fromBech32(trial % 2 ? w.address(0) : enterpriseAddress(w.keys[0]));
      const out = new TxOut.TransactionOutput({ address, assets: reference });
      expect(outputFixedBytes(address) + valueSize(lovelace, assets)).toBe(TxOut.toCBORBytes(out).length);
      expect(multiAssetBytes(assets) === 0).toBe(Object.keys(assets).length === 0);
    }
  });

  it("splits change groups to fit maxValueSize exactly as serialized", () => {
    const p = policy(r);
    const assets: PlannerAssets = {};
    for (let i = 0; i < 400; i++) assets[`${p}${r.hex(r.int(0, 32))}`] = r.bigint(1n, 2n ** 40n);
    const groups = splitAssetsByValueSize(assets, PP.maxValueSize);
    expect(groups.length).toBeGreaterThan(1);
    for (const g of groups) expect(Assets.toCBORBytes(Assets.fromRecord({ ...g, lovelace: 2n ** 64n - 1n })).length).toBeLessThanOrEqual(PP.maxValueSize);
    const merged: PlannerAssets = Object.assign({}, ...groups);
    expect(merged).toEqual(Object.fromEntries(Object.entries(assets).filter(([, q]) => q > 0n)));
  });
});

describe("size table", () => {
  it("prints TX sizes per wallet shape (PLAN_TABLE=1)", () => {
    if (process.env.PLAN_TABLE) {
      console.info(["| Wallet shape | Recipients | TXs | Signed sizes (bytes) | Max / maxTxSize | Max vkey witnesses | Inputs |", "|---|---|---|---|---|---|---|", ...sizeRows].join("\n"));
    }
    expect(true).toBe(true);
  });
});

describe("planPayout: parameters, fees, recipients and input choice (#156)", { timeout: 60_000 }, () => {
  const r = rng(156);
  const w = walletWithKeys(r, 1);
  const base = (over: Partial<PlanPayoutParams> = {}): PlanPayoutParams => ({
    utxos: [utxo(r, w.address(0), ada(100))],
    changeAddress: w.address(0),
    protocolParams: PP,
    recipients: makeRecipients(r, 3, () => 2_000_000),
    tokenUnit: "lovelace",
    ...over,
  });
  const thrown = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      return error as PayoutPlanError;
    }
    throw new Error("expected a PayoutPlanError");
  };
  const scriptAddress = Address.toBech32(new Address.Address({ networkId: 1, paymentCredential: Credential.makeScriptHash(new Uint8Array(28).fill(9)) }));

  it("refuses protocol parameters no Cardano network has used (a bad chain API answer), before building", () => {
    const bad: Partial<typeof PP>[] = [
      { maxTxSize: 2_000 },
      { maxTxSize: 4_000_000 },
      { maxValueSize: 200 },
      { minFeeA: 44_000 },
      { minFeeB: 50_000_000 },
      { coinsPerUtxoByte: 4_310_000n },
    ];
    for (const over of bad) {
      const error = thrown(() => planPayout(base({ protocolParams: { ...PP, ...over } })));
      expect(error.code, JSON.stringify(over, (_, v) => (typeof v === "bigint" ? `${v}` : v))).toBe("INVALID_INPUT");
      expect(error.message).toMatch(/looks wrong/);
    }
    expect(planPayout(base()).txs).toHaveLength(1);
  });

  it("a TX fee is bounded both ways: at least the minimum, at most minimum + dust + a few bytes, and no change-sized dust burnt", () => {
    const changeBytes = 67;
    const minFee = 200_000n;
    const slack = BigInt(PP.minFeeA) * 128n;
    expect(feeProblem({ fee: minFee, minFee, dustToFee: 0n }, PP, changeBytes)).toBeNull();
    expect(feeProblem({ fee: minFee + 500_000n + slack, minFee, dustToFee: 500_000n }, PP, changeBytes)).toBeNull();
    expect(feeProblem({ fee: minFee - 1n, minFee, dustToFee: 0n }, PP, changeBytes)).toMatch(/too low/);
    expect(feeProblem({ fee: minFee + slack + 1n, minFee, dustToFee: 0n }, PP, changeBytes)).toMatch(/above what it needs/);
    expect(feeProblem({ fee: minFee + ada(2), minFee, dustToFee: ada(2) }, PP, changeBytes)).toMatch(/could be change/);
    // Every TX a real plan builds is inside the bounds (verifyPlan checks each one).
    const plan = planPayout(base({ utxos: Array.from({ length: 50 }, () => utxo(r, w.address(0), ada(3))), recipients: makeRecipients(r, 40, () => 2_000_000) }));
    expect(plan.txs.length).toBeGreaterThan(0);
  });

  it("leaves out recipients at a Byron or script-payment address (unsupported-address) and pays the rest", () => {
    const recipients = makeRecipients(r, 4, () => 2_000_000);
    recipients[0].address = byronLikeAddress(r);
    recipients[1].address = scriptAddress;
    expect([isPayableAddress(recipients[0].address), isPayableAddress(recipients[1].address), isPayableAddress(recipients[2].address)]).toEqual([false, false, true]);
    const plan = planPayout(base({ recipients }));
    expect(plan.skipped).toEqual([
      { stakeKey: recipients[0].stakeKey, reason: "unsupported-address" },
      { stakeKey: recipients[1].stakeKey, reason: "unsupported-address" },
    ]);
    expect(plan.txs.flatMap((t) => t.recipients.map((x) => x.stakeKey))).toEqual([recipients[2].stakeKey, recipients[3].stakeKey]);
    expect(thrown(() => planPayout(base({ recipients: recipients.slice(0, 2) }))).code).toBe("NOTHING_TO_PAY");
  });

  it("spends an ADA-only UTxO before an NFT-heavy one that frees more ADA but costs far more bytes", () => {
    const pol = policy(r);
    const nfts: PlannerAssets = {};
    for (let i = 0; i < 30; i += 1) nfts[nftUnit(r, pol)] = 1n;
    const heavy = utxo(r, w.address(0), ada(60), nfts);
    const plain = utxo(r, w.address(0), ada(8));
    const plan = planPayout(base({ utxos: [heavy, plain], recipients: makeRecipients(r, 1, () => 3_000_000) }));
    expect(plan.txs[0].inputs).toEqual([plain]);
  });

  it("a wallet with enough plain ADA isn't refused as RECIPIENT_TOO_LARGE because its NFT-heavy UTxOs hold more ADA each", () => {
    const utxos: PlannerUtxo[] = [];
    for (let i = 0; i < 20; i += 1) {
      const pol = policy(r);
      const assets: PlannerAssets = {};
      for (let j = 0; j < 60; j += 1) assets[nftUnit(r, pol)] = 1n;
      utxos.push(utxo(r, w.address(0), ada(60), assets));
    }
    for (let i = 0; i < 25; i += 1) utxos.push(utxo(r, w.address(0), ada(50)));
    const plan = planPayout(base({ utxos, recipients: makeRecipients(r, 1, () => 1_100_000_000) }));
    expect(plan.txs).toHaveLength(1);
    expect(plan.txs[0].inputs.every((u) => !Object.keys(u.assets).length)).toBe(true);
  });
});

describe("plan self-check (#179)", { timeout: 120_000 }, () => {
  it("a last TX whose leftover is too small to pay for its own change output passes, over a sweep of one-UTxO wallets", () => {
    const r = rng(179);
    const address = baseAddress(makeKey(r), makeKey(r));
    const recipients = makeRecipients(r, 3, () => 2_000_000);
    const internal: bigint[] = [];
    let folded = 0;
    // the band that failed was ~2.9k lovelace wide, around 7.15 ₳ for this list
    for (let x = 7_100_000n; x <= 7_200_000n; x += 211n) {
      try {
        const plan = planPayout({ utxos: [utxo(r, address, x)], changeAddress: address, protocolParams: PP, recipients, tokenUnit: "lovelace" });
        if (!plan.txs[0].change.length) folded += 1;
      } catch (error) {
        if (error instanceof PayoutPlanError && error.code === "INTERNAL") internal.push(x);
      }
    }
    expect(internal).toEqual([]);
    expect(folded).toBeGreaterThan(0);
  });

  it("dust only counts as burnt change when it could pay for its own output: the minimum UTxO plus the fee its bytes add", () => {
    const changeBytes = 67;
    const minFee = 200_000n;
    const changeMin = minLovelaceForBytes(changeBytes, PP);
    const ownFee = (dust: bigint) => BigInt(PP.minFeeA) * BigInt(changeBytes + cborHeadLen(dust) + 1);
    const atBound = changeMin + ownFee(changeMin);
    expect(feeProblem({ fee: minFee + changeMin, minFee, dustToFee: changeMin }, PP, changeBytes)).toBeNull();
    expect(feeProblem({ fee: minFee + atBound - 1n, minFee, dustToFee: atBound - 1n }, PP, changeBytes)).toBeNull();
    expect(feeProblem({ fee: minFee + atBound, minFee, dustToFee: atBound }, PP, changeBytes)).toMatch(/could be change/);
  });

  it("a later TX may spend only an earlier TX's change, never a recipient's output", () => {
    const r = rng(1790);
    const w = walletWithKeys(r, 1);
    const input: PlanPayoutParams = {
      utxos: [utxo(r, w.address(0), ada(4_000))],
      changeAddress: w.address(0),
      protocolParams: PP,
      recipients: makeRecipients(r, 600, () => 2_000_000),
      tokenUnit: "lovelace",
    };
    const plan = planPayout(input);
    expect(plan.txs.length).toBeGreaterThan(1);
    expect(() => verifyPayoutPlan(plan, input)).not.toThrow();

    // TX 1 spends TX 0's first recipient output in place of TX 0's change
    const [tx0, tx1] = plan.txs;
    const decoded = Transaction.fromCBORHex(tx1.cbor);
    const inputs = decoded.body.inputs.map((i) =>
      TransactionHash.toHex(i.transactionId) === tx0.txHash ? new TransactionInput.TransactionInput({ transactionId: i.transactionId, index: BigInt(tx0.recipients[0].outputIndex) }) : i,
    );
    const body = new TransactionBody.TransactionBody({ ...decoded.body, inputs });
    const cbor = Transaction.toCBORHex(new Transaction.Transaction({ ...decoded, body }), TX_CODEC);
    const tampered: PayoutPlan = { ...plan, txs: [tx0, { ...tx1, cbor, txHash: txHashOfCbor(cbor) }, ...plan.txs.slice(2)] };
    const error = (() => {
      try {
        verifyPayoutPlan(tampered, input);
      } catch (e) {
        return e as PayoutPlanError;
      }
      return null;
    })();
    expect(error?.code).toBe("INTERNAL");
    expect(error?.message).toMatch(new RegExp(`TX 1 spends unknown ${tx0.txHash}#${tx0.recipients[0].outputIndex}`));
  });
});

