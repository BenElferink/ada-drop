/**
 * A CIP-30 wallet over a tiny simulated ledger, for runBatchedPayout's unit tests (#146).
 *
 * The ledger checks what a node would for these payouts: every input exists and is unspent (in a
 * block or, unless refused, in the mempool), every key the inputs need has a valid signature, and
 * value is conserved (inputs = outputs + fee), and the body's auxiliary data hash matches the auxiliary
 * data the TX carries (#167). Blocks hold everything in the mempool. The wallet
 * signs with real ed25519 keys and can be told to behave like real wallets do: no CIP-103, refuse
 * or skip inputs it doesn't know (a chained TX's), fail or "fail" a submit, or decline.
 */
import { blake2b } from "@noble/hashes/blake2.js";
import * as Address from "@evolution-sdk/evolution/Address";
import * as AuxiliaryDataHash from "@evolution-sdk/evolution/AuxiliaryDataHash";
import * as KeyHash from "@evolution-sdk/evolution/KeyHash";
import * as PrivateKey from "@evolution-sdk/evolution/PrivateKey";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionHash from "@evolution-sdk/evolution/TransactionHash";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import * as VKey from "@evolution-sdk/evolution/VKey";
import { plannerUtxoToCip30Hex } from "../cip30Utxos";
import type { PlannerAssets, PlannerUtxo } from "../planTypes";
import { auxiliaryDataHexOfCbor, hexToBytes, parseAddress, txHashOfCbor, utxoRef } from "../txMeasure";
import type { PayoutWallet, TxSignatureRequest, UtxoSpentState } from "../types";
import { assetsOf, baseAddress, makeKey, rng, utxo, type TestKey } from "./plannerWallets";

const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** `not-submitted`: throws a `NotSubmittedError` without touching the ledger (the page refused to send). */
export type SubmitBehaviour = "ok" | "reject" | "accept-then-throw" | "not-submitted";

export type MockWalletOptions = {
  changeAddress: string;
  keys: TestKey[];
  utxos: PlannerUtxo[];
  /** Expose `cip103.signTxs` (default true). */
  cip103?: boolean;
  /** Signing a TX whose input the wallet doesn't know (not in a block): sign it anyway (default), throw, or leave that key's witness out. */
  unknownInputs?: "sign" | "throw" | "omit";
  /** The wallet's submit endpoint refuses inputs that are only in the mempool. */
  rejectMempoolInputs?: boolean;
  /** Per submit attempt (1-based): what happens. */
  submit?: (attempt: number, txHash: string) => SubmitBehaviour;
  /** The wallet's backend lags: `getUtxos` still lists UTxOs already spent in blocks. */
  staleView?: boolean;
  /** Per sign request (1-based, a bulk call counts once): decline it. */
  decline?: (call: number) => boolean;
  /** Most TXs one `signTxs` call takes; more is refused as InvalidRequest (-1), as Gero does past 10. */
  bulkLimit?: number;
  /** Per `getUtxos` call (1-based): leave out the outputs of TXs in blocks (a backend slow to index them). */
  hideNewOutputs?: (call: number) => boolean;
};

type LedgerTx = { hash: string; inputs: string[]; outputs: PlannerUtxo[]; fee: bigint };

export const createMockLedger = (opts: MockWalletOptions) => {
  const keyByHash = new Map(opts.keys.map((k) => [k.keyHash, k]));
  const utxoSet = new Map<string, PlannerUtxo>(opts.utxos.map((u) => [utxoRef(u), u]));
  const mempool: LedgerTx[] = [];
  const blocks: LedgerTx[] = [];
  /** UTxOs spent in blocks, for `staleView`. */
  const spentInBlocks = new Map<string, PlannerUtxo>();
  /** Which block TX spent each UTxO. */
  const spentBy = new Map<string, string>();
  const events: string[] = [];
  const signCalls: { kind: "bulk" | "single"; txs: number }[] = [];
  let submitAttempts = 0;
  let getUtxosCalls = 0;

  const decode = (cbor: string): LedgerTx & { tx: Transaction.Transaction } => {
    const tx = Transaction.fromCBORHex(cbor);
    const hash = txHashOfCbor(cbor);
    return {
      tx,
      hash,
      fee: tx.body.fee,
      inputs: tx.body.inputs.map((i) => `${TransactionHash.toHex(i.transactionId)}#${Number(i.index)}`),
      outputs: tx.body.outputs.map((o, index) => ({
        txHash: hash,
        outputIndex: index,
        address: Address.toBech32(o.address),
        lovelace: o.assets.lovelace,
        assets: assetsOf(o.assets) as PlannerAssets,
        hasScriptRef: false,
      })),
    };
  };

  const keyOf = (address: string): string | null => {
    const parsed = parseAddress(address);
    return parsed?.kind === "shelley" ? parsed.paymentKeyHash : null;
  };

  const mempoolOutputs = () => new Map(mempool.flatMap((t) => t.outputs.map((o) => [utxoRef(o), o] as const)));
  const mempoolSpent = () => new Set(mempool.flatMap((t) => t.inputs));

  /** The wallet's view: its UTxOs in blocks, minus what its own pending TXs spend. */
  const walletUtxos = () => {
    const spent = mempoolSpent();
    const listed = opts.staleView ? [...utxoSet.values(), ...spentInBlocks.values()] : [...utxoSet.values()];
    getUtxosCalls += 1;
    const hidden = opts.hideNewOutputs?.(getUtxosCalls) ? new Set(blocks.map((b) => b.hash)) : new Set<string>();
    return listed.filter((u) => !spent.has(utxoRef(u)) && !hidden.has(u.txHash) && keyByHash.has(keyOf(u.address) ?? ""));
  };

  const signOne = (cbor: string): string => {
    const { hash, inputs } = decode(cbor);
    const hashBytes = hexToBytes(hash);
    const needed = new Set<string>();
    for (const ref of inputs) {
      const known = utxoSet.get(ref);
      if (!known) {
        if (opts.unknownInputs === "throw") throw { code: 1, info: `Unknown input ${ref}` };
        if (opts.unknownInputs === "omit") continue;
        // "sign": a wallet resolving inputs from its own address; our chained change is ours.
        needed.add(opts.keys[0].keyHash);
        continue;
      }
      const k = keyOf(known.address);
      if (k && keyByHash.has(k)) needed.add(k);
    }
    const witnesses = [...needed].map((k) => {
      const key = keyByHash.get(k)!;
      return new TransactionWitnessSet.VKeyWitness({ vkey: key.vkey, signature: PrivateKey.sign(key.privateKey, hashBytes) });
    });
    return TransactionWitnessSet.toCBORHex(
      witnesses.length ? TransactionWitnessSet.fromVKeyWitnesses(witnesses) : TransactionWitnessSet.empty(),
    );
  };

  const declineIfAsked = () => {
    if (opts.decline?.(signCalls.length)) throw { code: 2, info: "User declined to sign the transaction." };
  };

  const wallet: PayoutWallet = {
    getUtxos: async () => walletUtxos().map(plannerUtxoToCip30Hex),
    getChangeAddress: async () => toHex(Address.toBytes(Address.fromBech32(opts.changeAddress))),
    signTx: async (cbor: string) => {
      signCalls.push({ kind: "single", txs: 1 });
      events.push("sign:1");
      declineIfAsked();
      return signOne(cbor);
    },
    submitTx: async (cbor: string) => {
      submitAttempts += 1;
      const t = decode(cbor);
      const behaviour = opts.submit?.(submitAttempts, t.hash) ?? "ok";
      if (behaviour === "reject") throw { code: 2, info: `Submit refused (attempt ${submitAttempts})` };
      if (behaviour === "not-submitted") throw Object.assign(new Error("Progress could not be saved"), { notSubmitted: true });
      const inMempool = mempoolOutputs();
      const spent = mempoolSpent();
      if (mempool.some((m) => m.hash === t.hash) || blocks.some((b) => b.hash === t.hash)) {
        throw { code: 2, info: `BadInputsUTxO: ${t.hash} already submitted` };
      }
      // Auxiliary data: the body commits to exactly the bytes the TX carries (ConflictingMetadataHash).
      const aux = auxiliaryDataHexOfCbor(cbor);
      const auxHash = t.tx.body.auxiliaryDataHash;
      const auxOk = aux === "f6" ? !auxHash : !!auxHash && AuxiliaryDataHash.toHex(auxHash) === toHex(blake2b(hexToBytes(aux), { dkLen: 32 }));
      if (!auxOk) throw { code: 2, info: "ConflictingMetadataHash" };
      let inLovelace = 0n;
      const inAssets: Record<string, bigint> = {};
      const required = new Set<string>();
      for (const ref of t.inputs) {
        const u = utxoSet.get(ref) ?? inMempool.get(ref);
        if (!u || spent.has(ref)) throw { code: 2, info: `BadInputsUTxO ${ref}` };
        if (!utxoSet.has(ref) && opts.rejectMempoolInputs) throw { code: 2, info: `Unknown input ${ref} (not in a block)` };
        inLovelace += u.lovelace;
        for (const [unit, q] of Object.entries(u.assets)) inAssets[unit] = (inAssets[unit] ?? 0n) + q;
        const k = keyOf(u.address);
        if (k) required.add(k);
      }
      // Signatures: every required key, each valid over the body hash.
      const hashBytes = hexToBytes(t.hash);
      const signedBy = new Set<string>();
      for (const w of t.tx.witnessSet.vkeyWitnesses ?? []) {
        const k = toHex(KeyHash.fromVKey(w.vkey).hash);
        if (!VKey.verify(w.vkey, hashBytes, w.signature.bytes)) {
          throw { code: 2, info: `InvalidWitnessesUTXOW ${k}` };
        }
        signedBy.add(k);
      }
      for (const k of required) if (!signedBy.has(k)) throw { code: 2, info: `MissingVKeyWitnessesUTXOW ${k}` };
      // Value is conserved.
      let outLovelace = t.fee;
      const outAssets: Record<string, bigint> = {};
      for (const o of t.outputs) {
        outLovelace += o.lovelace;
        for (const [unit, q] of Object.entries(o.assets)) outAssets[unit] = (outAssets[unit] ?? 0n) + q;
      }
      if (outLovelace !== inLovelace) throw { code: 2, info: `ValueNotConservedUTxO lovelace ${inLovelace} != ${outLovelace}` };
      for (const unit of new Set([...Object.keys(inAssets), ...Object.keys(outAssets)])) {
        if ((inAssets[unit] ?? 0n) !== (outAssets[unit] ?? 0n)) throw { code: 2, info: `ValueNotConservedUTxO ${unit}` };
      }
      mempool.push({ hash: t.hash, inputs: t.inputs, outputs: t.outputs, fee: t.fee });
      events.push(`submit:${t.hash}`);
      if (behaviour === "accept-then-throw") throw new Error("Network error: request timed out");
      return t.hash;
    },
  };

  const bulk = {
    signTxs: async (requests: readonly TxSignatureRequest[]) => {
      signCalls.push({ kind: "bulk", txs: requests.length });
      events.push(`sign:${requests.length}`);
      if (opts.bulkLimit && requests.length > opts.bulkLimit) throw { code: -1, info: `At most ${opts.bulkLimit} transactions per request` };
      declineIfAsked();
      return requests.map((r) => signOne(r.cbor));
    },
  };
  if (opts.cip103 !== false) (wallet as PayoutWallet).cip103 = bulk;

  /** Puts every mempool TX in a block. */
  const mine = () => {
    while (mempool.length) {
      const t = mempool.shift()!;
      for (const ref of t.inputs) {
        const gone = utxoSet.get(ref);
        if (gone) spentInBlocks.set(ref, gone);
        utxoSet.delete(ref);
        spentBy.set(ref, t.hash);
      }
      for (const o of t.outputs) utxoSet.set(utxoRef(o), o);
      blocks.push(t);
    }
  };

  return {
    wallet,
    events,
    signCalls,
    blocks,
    mempool,
    mine,
    /** `confirmTx` for runBatchedPayout: mines, then requires the TX in a block. */
    confirmTx: async (txHash: string) => {
      mine();
      events.push(`confirm:${txHash}`);
      if (!blocks.some((b) => b.hash === txHash)) throw new Error(`${txHash} never reached a block`);
    },
    isTxOnChain: async (txHash: string) => {
      mine();
      return blocks.some((b) => b.hash === txHash);
    },
    /** `getUtxoSpentState` for runBatchedPayout: what the chain (blocks only) says about a UTxO. */
    utxoSpentState: async (ref: string): Promise<UtxoSpentState> => {
      if (utxoSet.has(ref)) return { status: "unspent" };
      const by = spentBy.get(ref);
      if (by) return { status: "spent", by };
      return { status: "no-output" };
    },
    /** The node drops `txHash` from its mempool, and every mempool TX that spends its outputs. */
    evict: (txHash: string) => {
      const gone = new Set([txHash]);
      for (let changed = true; changed; ) {
        changed = false;
        for (let i = mempool.length - 1; i >= 0; i -= 1) {
          const t = mempool[i];
          if (gone.has(t.hash) || t.inputs.some((ref) => gone.has(ref.split("#")[0]))) {
            if (!gone.has(t.hash)) changed = true;
            gone.add(t.hash);
            mempool.splice(i, 1);
          }
        }
      }
      return [...gone];
    },
    /** Every output in a block paying `address`. */
    paidTo: (address: string) => blocks.flatMap((b) => b.outputs.filter((o) => o.address === address)),
  };
};

/** A wallet with one base address of a fresh test key, holding UTxOs of the given shapes. */
export const testWallet = (
  seed: number,
  shapes: { lovelace: bigint; assets?: PlannerAssets }[],
  networkId = 0,
) => {
  const r = rng(seed);
  const key = makeKey(r);
  const stake = makeKey(r);
  const address = baseAddress(key, stake, networkId);
  const utxos = shapes.map((s) => utxo(r, address, s.lovelace, s.assets ?? {}));
  return { r, key, address, utxos };
};
