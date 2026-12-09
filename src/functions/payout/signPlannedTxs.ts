/**
 * Signing a planned payout chain with the connected CIP-30 wallet (#146).
 *
 * - Bulk: one CIP-103 `signTxs` call for the whole chain (`cip103`, then the `experimental` and
 *   direct namespaces some wallets use), called directly so the wallet's own error survives.
 * - Sequential: one `signTx` per TX (wallets without CIP-103, or after a wallet refused a
 *   chained TX). The witnesses signed before a refusal are kept, so that prefix can still be sent.
 *
 * Every witness set is checked before it is used: each signature must verify over its TX's hash,
 * and every key the TX needs must be there (a wallet that signs with `partialSign` can leave out a
 * key it doesn't know, such as TX k's change).
 */
import * as KeyHash from "@evolution-sdk/evolution/KeyHash";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import * as VKey from "@evolution-sdk/evolution/VKey";
import type { PlannedTx } from "./planTypes";
import { hexToBytes, txHashOfCbor, witnessNeeds } from "./txMeasure";
import type { PayoutWallet, TxSignatureRequest } from "./types";

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** What a wallet error says, without turning a CIP-30 `{ code, info }` into "[object Object]". */
export type WalletErrorInfo = { message: string; code?: number; info?: string };

/** Finds the wallet's own error in `error` or its `cause` chain (Evolution wraps it in WalletError). */
export const walletErrorInfo = (error: unknown): WalletErrorInfo => {
  let code: number | undefined;
  let info: string | undefined;
  let message: string | undefined;
  let current: unknown = error;
  for (let depth = 0; current != null && depth < 6; depth += 1) {
    if (typeof current === "string") {
      message ??= current;
      break;
    }
    if (typeof current !== "object") break;
    const e = current as { code?: unknown; info?: unknown; message?: unknown; cause?: unknown; response?: { data?: unknown } };
    if (code === undefined && typeof e.code === "number") code = e.code;
    if (info === undefined && typeof e.info === "string" && e.info) info = e.info;
    if (typeof e.response?.data === "string" && e.response.data) message ??= e.response.data;
    // Evolution's "Failed to …: [object Object]" hides the cause; skip messages that do.
    if (typeof e.message === "string" && e.message && !e.message.includes("[object Object]")) message ??= e.message;
    current = e.cause;
  }
  const text = info ?? message ?? (code !== undefined ? `Wallet error ${code}` : "Unknown wallet error");
  return { message: text, ...(code !== undefined ? { code } : {}), ...(info ? { info } : {}) };
};

/**
 * The user said no (CIP-30 TxSignError 2 UserDeclined), or the wallet withdrew access
 * (APIError -3 Refused, -4 AccountChange). Signing stops: no other prompt is opened.
 * A numeric code decides on its own; the wording is read only when there is none, and then
 * "rejected" alone (as in "rejected: unknown input") doesn't count, so the fallback still runs.
 */
export const isSignStop = ({ code, message }: WalletErrorInfo): boolean =>
  code !== undefined
    ? code === 2 || code === -3 || code === -4
    : /declin|cancel|denied|abort|user reject|rejected by (the )?user/i.test(message);

/** Signing stopped by the user or the wallet. Nothing signed in that call is used. */
export class PayoutSignError extends Error {
  readonly wallet: WalletErrorInfo;
  constructor(wallet: WalletErrorInfo, readonly cause?: unknown) {
    super(wallet.message);
    this.name = "PayoutSignError";
    this.wallet = wallet;
  }
}

type SignTxs = (requests: readonly TxSignatureRequest[]) => Promise<readonly string[]>;

/** The wallet's CIP-103 `signTxs` (or the `experimental` / direct namespace some wallets use). */
const bulkSignTxs = (api: PayoutWallet): SignTxs | undefined => {
  const a = api as { cip103?: { signTxs?: unknown }; experimental?: { signTxs?: unknown }; signTxs?: unknown };
  if (typeof a.cip103?.signTxs === "function") return (a.cip103.signTxs as SignTxs).bind(a.cip103);
  if (typeof a.experimental?.signTxs === "function") return (a.experimental.signTxs as SignTxs).bind(a.experimental);
  if (typeof a.signTxs === "function") return (a.signTxs as SignTxs).bind(api);
  return undefined;
};

/** The wallet signs many TXs in one approval. */
export const supportsBulkSigning = (api: PayoutWallet): boolean => !!bulkSignTxs(api);

/** Key hashes (hex) a planned TX needs signatures for, and how many bootstrap witnesses. */
const requiredSigners = (tx: PlannedTx) => {
  const needs = witnessNeeds(tx.inputs);
  return { vkeys: new Set(needs.vkeyHashes), bootstrap: needs.byronAddresses.length };
};

/**
 * Keeps only the wallet witnesses this TX needs (an extra one would make the TX bigger than its
 * fee pays for). Returns null when a needed signature is missing.
 */
export const pickWitnesses = (tx: PlannedTx, witnessSetHex: string): TransactionWitnessSet.TransactionWitnessSet | null => {
  const required = requiredSigners(tx);
  let ws: TransactionWitnessSet.TransactionWitnessSet;
  try {
    ws = TransactionWitnessSet.fromCBORHex(witnessSetHex);
  } catch {
    return null;
  }
  // A signature over anything but this TX's hash (another TX of the chain, a re-encoded body)
  // would only fail at submit: drop it here, so the TX counts as missing that witness.
  const hash = hexToBytes(tx.txHash);
  const signs = (vkey: VKey.VKey, signature: { bytes: Uint8Array }) => {
    try {
      return VKey.verify(vkey, hash, signature.bytes);
    } catch {
      return false;
    }
  };
  const byKey = new Map<string, TransactionWitnessSet.VKeyWitness>();
  for (const w of ws.vkeyWitnesses ?? []) {
    const keyHash = toHex(KeyHash.fromVKey(w.vkey).hash);
    if (required.vkeys.has(keyHash) && !byKey.has(keyHash) && signs(w.vkey, w.signature)) byKey.set(keyHash, w);
  }
  const bootstrap = (ws.bootstrapWitnesses ?? []).filter((w) => signs(w.publicKey, w.signature)).slice(0, required.bootstrap);
  if (byKey.size !== required.vkeys.size || bootstrap.length !== required.bootstrap) return null;
  return new TransactionWitnessSet.TransactionWitnessSet({
    ...(byKey.size ? { vkeyWitnesses: [...byKey.values()] } : {}),
    ...(bootstrap.length ? { bootstrapWitnesses: bootstrap } : {}),
  });
};

/**
 * Adds the witnesses to the planned (unsigned) TX without re-encoding its body, so the planned
 * hash, which the next TX in the chain spends from, stays valid.
 */
export const attachWitnesses = (tx: PlannedTx, witnesses: TransactionWitnessSet.TransactionWitnessSet): string => {
  let signed: string;
  if (!witnesses.bootstrapWitnesses?.length) {
    signed = Transaction.addVKeyWitnessesHex(tx.cbor, TransactionWitnessSet.toCBORHex(witnesses));
  } else {
    // addVKeyWitnesses* drops bootstrap witnesses, and the format-preserving re-encode keeps only
    // the witness keys the unsigned TX had. The planned TX is `[body, {}, true, null]`, so splice:
    // same body bytes, the wallet's witness set in place of the empty one, same tail.
    const body = toHex(Transaction.extractBodyBytes(hexToBytes(tx.cbor)));
    const head = `84${body}a0`;
    if (!tx.cbor.startsWith(head)) throw new Error(`Planned TX ${tx.txHash} is not [body, {}, …]`);
    signed = `84${body}${TransactionWitnessSet.toCBORHex(witnesses)}${tx.cbor.slice(head.length)}`;
  }
  if (txHashOfCbor(signed) !== tx.txHash) throw new Error(`Signing changed the body of ${tx.txHash}`);
  return signed;
};

export type SignResult = {
  /** Signed CBOR of TXs 0..k-1 (k ≤ txs.length), ready to submit in order. */
  signed: string[];
  /** Set when not every TX could be signed: where and why. */
  stoppedAt?: { index: number; reason: "refused" | "missing-witness"; wallet?: WalletErrorInfo };
  method: "bulk" | "sequential";
  /** Wallet signing requests made (one bulk call, or one per TX). */
  calls: number;
};

/**
 * Signs `txs` (a planned chain, in order). Throws `PayoutSignError` when the user declines or the
 * wallet withdraws access; any other refusal returns the signed prefix with `stoppedAt`.
 */
export const signPlannedTxs = async (
  api: PayoutWallet,
  txs: readonly PlannedTx[],
  opts: { bulk: boolean; networkId: number },
): Promise<SignResult> => {
  const signed: string[] = [];
  let stoppedAt: SignResult["stoppedAt"];
  let calls = 0;
  const signTxs = opts.bulk ? bulkSignTxs(api) : undefined;
  const method: SignResult["method"] = signTxs ? "bulk" : "sequential";
  const refusal = (error: unknown) => {
    // A wallet that rejects with nothing at all (popup closed): treat it as the user saying no.
    const wallet = error == null ? { message: "The wallet closed the signing request" } : walletErrorInfo(error);
    if (error == null || isSignStop(wallet)) throw new PayoutSignError(wallet, error);
    return wallet;
  };
  /** Adds TX i's checked witnesses; false (and `stoppedAt`) when one it needs is missing or bad. */
  const accept = (i: number, witnessSetHex: string) => {
    const witnesses = pickWitnesses(txs[i], witnessSetHex);
    if (!witnesses) {
      stoppedAt = { index: i, reason: "missing-witness" };
      return false;
    }
    signed.push(attachWitnesses(txs[i], witnesses));
    return true;
  };

  if (signTxs) {
    let sets: readonly string[] = [];
    try {
      calls += 1;
      sets = await signTxs(txs.map((t) => ({ cbor: t.cbor, partialSign: true })));
      if (!Array.isArray(sets) || sets.length !== txs.length) {
        throw new Error(`Wallet returned ${Array.isArray(sets) ? sets.length : "no"} witness sets for ${txs.length} transactions`);
      }
    } catch (error) {
      stoppedAt = { index: 0, reason: "refused", wallet: refusal(error) };
      sets = [];
    }
    for (let i = 0; i < sets.length && accept(i, sets[i]); i += 1);
  } else {
    // One prompt per TX, each checked before the next prompt: a wallet that can't sign TX k
    // (its chained input) isn't asked for TX k+1..n in vain.
    for (let i = 0; i < txs.length; i += 1) {
      let witnessSetHex: string;
      try {
        calls += 1;
        witnessSetHex = await api.signTx(txs[i].cbor, true);
      } catch (error) {
        stoppedAt = { index: i, reason: "refused", wallet: refusal(error) };
        break;
      }
      if (!accept(i, witnessSetHex)) break;
    }
  }
  return { signed, method, calls, ...(stoppedAt ? { stoppedAt } : {}) };
};
