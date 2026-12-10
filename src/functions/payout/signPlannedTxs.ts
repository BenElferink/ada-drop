/**
 * Signing a planned payout chain with the connected CIP-30 wallet (#146).
 *
 * - Bulk: one CIP-103 `signTxs` call for the whole chain (`cip103`, then the `experimental` and
 *   direct namespaces some wallets use), called directly so the wallet's own error survives.
 * - Sequential: one `signTx` per TX (wallets without CIP-103, or after a wallet refused a
 *   chained TX). The witnesses signed before a refusal are kept, so that prefix can still be sent.
 *
 * Every witness set is checked before it is used: each signature must verify over its TX's hash,
 * every key the TX needs must be there (a wallet that signs with `partialSign` can leave out a
 * key it doesn't know, such as TX k's change), and each bootstrap witness must belong to the Byron
 * address it signs for.
 *
 * Decisions use the wallet's numeric CIP-30 codes only, never its wording.
 */
import type * as BootstrapWitness from "@evolution-sdk/evolution/BootstrapWitness";
import * as KeyHash from "@evolution-sdk/evolution/KeyHash";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import * as VKey from "@evolution-sdk/evolution/VKey";
import type { PlannedTx } from "./planTypes";
import { SIZE_MARGIN_BYTES, auxiliaryDataHexOfCbor, bootstrapWitnessRoot, byronAddressRoot, hexToBytes, txHashOfCbor, witnessNeeds } from "./txMeasure";
import type { PayoutWallet, TxSignatureRequest } from "./types";

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** What a wallet error says, without turning a CIP-30 `{ code, info }` into "[object Object]". */
export type WalletErrorInfo = { message: string; code?: number; info?: string };

/**
 * Finds the wallet's own error in `error` or its `cause` chain (Evolution wraps it in WalletError).
 * The wallet's CIP-30 `info` wins; otherwise the innermost message, since wrappers only add
 * context around it (and Evolution's put "[object Object]" in place of it).
 */
export const walletErrorInfo = (error: unknown): WalletErrorInfo => {
  let code: number | undefined;
  let info: string | undefined;
  let message: string | undefined;
  let current: unknown = error;
  for (let depth = 0; current != null && depth < 6; depth += 1) {
    if (typeof current === "string") {
      if (current) message = current;
      break;
    }
    if (typeof current !== "object") break;
    const e = current as { code?: unknown; info?: unknown; message?: unknown; cause?: unknown; response?: { data?: unknown } };
    if (code === undefined && typeof e.code === "number") code = e.code;
    if (info === undefined && typeof e.info === "string" && e.info) info = e.info;
    if (typeof e.message === "string" && e.message) message = e.message;
    if (typeof e.response?.data === "string" && e.response.data) message = e.response.data;
    current = e.cause;
  }
  const text = info ?? message ?? (code !== undefined ? `Wallet error ${code}` : "Unknown wallet error");
  return { message: text, ...(code !== undefined ? { code } : {}), ...(info ? { info } : {}) };
};

/**
 * The user said no (CIP-30 TxSignError 2 UserDeclined), or the wallet withdrew access
 * (APIError -3 Refused, -4 AccountChange). Signing stops: no other prompt is opened.
 * Decided by the numeric code alone: an error without one isn't a stop, so the fallback runs.
 */
export const isSignStop = ({ code }: WalletErrorInfo): boolean => code === 2 || code === -3 || code === -4;

/** CIP-30 APIError -1 InvalidRequest: e.g. more TXs in one `signTxs` call than the wallet takes. */
const INVALID_REQUEST = -1;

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

/** Key hashes (hex) a planned TX needs signatures for, and the Byron address roots it spends from. */
const requiredSigners = (tx: PlannedTx) => {
  const needs = witnessNeeds(tx.inputs);
  return { vkeys: new Set(needs.vkeyHashes), byronRoots: needs.byronAddresses.map((bytes) => byronAddressRoot(bytes)) };
};

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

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
  // One bootstrap witness per Byron address, whose key and attributes hash to that address's root.
  const offered = (ws.bootstrapWitnesses ?? []).filter((w) => signs(w.publicKey, w.signature));
  const bootstrap: BootstrapWitness.BootstrapWitness[] = [];
  for (const root of required.byronRoots) {
    const match = root && offered.find((w) => !bootstrap.includes(w) && sameBytes(bootstrapWitnessRoot(w.publicKey.bytes, w.chainCode, w.attributes), root));
    if (!match) return null;
    bootstrap.push(match);
  }
  if (byKey.size !== required.vkeys.size) return null;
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
    // the witness keys the unsigned TX had. The planned TX is `[body, {}, true, auxiliaryData]`,
    // so splice: same body bytes, the wallet's witness set in place of the empty one, same tail.
    const body = toHex(Transaction.extractBodyBytes(hexToBytes(tx.cbor)));
    const head = `84${body}a0`;
    if (!tx.cbor.startsWith(head)) throw new Error(`Planned TX ${tx.txHash} is not [body, {}, …]`);
    signed = `84${body}${TransactionWitnessSet.toCBORHex(witnesses)}${tx.cbor.slice(head.length)}`;
  }
  if (txHashOfCbor(signed) !== tx.txHash) throw new Error(`Signing changed the body of ${tx.txHash}`);
  // The body commits to the CIP-20 message's hash (#167): changed bytes would be refused at submit.
  if (auxiliaryDataHexOfCbor(signed) !== auxiliaryDataHexOfCbor(tx.cbor)) throw new Error(`Signing changed the auxiliary data of ${tx.txHash}`);
  // Its fee pays for `tx.size` plus the planner's margin: a bigger signed TX would be rejected.
  const size = signed.length / 2;
  const limit = tx.maxSignedSize ?? tx.size + SIZE_MARGIN_BYTES;
  if (size > limit) throw new Error(`Signed ${tx.txHash} is ${size} bytes, more than the ${limit} its fee covers`);
  return signed;
};

export type SignResult = {
  /** Signed CBOR of TXs 0..k-1 (k ≤ txs.length), ready to submit in order. */
  signed: string[];
  /**
   * Set when not every TX could be signed: where and why. `declined`: the user (or the wallet)
   * stopped after TXs 0..index-1 were signed; those are kept, and no other prompt is opened.
   */
  stoppedAt?: { index: number; reason: "refused" | "missing-witness" | "invalid-witness" | "declined"; wallet?: WalletErrorInfo };
  method: "bulk" | "sequential";
  /** Wallet signing requests made (one bulk call, or one per TX). */
  calls: number;
  /** Most TXs one accepted request signed (1 when signing one at a time). */
  largestCall: number;
};

/**
 * Signs `txs` (a planned chain, in order). Throws `PayoutSignError` when the user declines or the
 * wallet withdraws access before anything is signed; after that, a decline returns the signed
 * prefix with `stoppedAt.reason` "declined". Any other refusal returns the signed prefix too.
 *
 * Bulk: a wallet that refuses a `signTxs` call as an invalid request (-1, e.g. more TXs than it
 * takes at once) is asked for each half in turn, down to single TXs if need be.
 */
export const signPlannedTxs = async (
  api: PayoutWallet,
  txs: readonly PlannedTx[],
  opts: { bulk: boolean },
): Promise<SignResult> => {
  const signed: string[] = [];
  let stoppedAt: SignResult["stoppedAt"];
  let calls = 0;
  let largestCall = 0;
  const signTxs = opts.bulk ? bulkSignTxs(api) : undefined;
  const method: SignResult["method"] = signTxs ? "bulk" : "sequential";
  /**
   * Records a refusal at TX i. A stop (decline, withdrawn access, or a rejection with nothing at
   * all, as when the popup is closed) throws while nothing is signed; with a signed prefix it
   * ends signing and keeps the prefix. Returns whether signing may go on another way.
   */
  const refuse = (i: number, error: unknown): boolean => {
    const wallet = error == null ? { message: "The wallet closed the signing request" } : walletErrorInfo(error);
    const stop = error == null || isSignStop(wallet);
    if (stop && !signed.length) throw new PayoutSignError(wallet, error);
    stoppedAt = { index: i, reason: stop ? "declined" : "refused", wallet };
    return !stop;
  };
  /** Adds TX i's checked witnesses; false (and `stoppedAt`) when one it needs is missing or bad. */
  const accept = (i: number, witnessSetHex: string) => {
    const witnesses = pickWitnesses(txs[i], witnessSetHex);
    if (!witnesses) {
      stoppedAt = { index: i, reason: "missing-witness" };
      return false;
    }
    try {
      signed.push(attachWitnesses(txs[i], witnesses));
    } catch (error) {
      stoppedAt = { index: i, reason: "invalid-witness", wallet: walletErrorInfo(error) };
      return false;
    }
    return true;
  };

  /** Signs txs[from..to) in one call (halving on InvalidRequest); true when all were accepted. */
  const signRange = async (sign: SignTxs, from: number, to: number): Promise<boolean> => {
    let sets: readonly string[];
    try {
      calls += 1;
      sets = await sign(txs.slice(from, to).map((t) => ({ cbor: t.cbor, partialSign: true })));
    } catch (error) {
      const wallet = error == null ? undefined : walletErrorInfo(error);
      if (wallet?.code === INVALID_REQUEST && to - from > 1) {
        const mid = from + Math.ceil((to - from) / 2);
        return (await signRange(sign, from, mid)) && signRange(sign, mid, to);
      }
      refuse(from, error);
      return false;
    }
    if (!Array.isArray(sets) || sets.length !== to - from) {
      stoppedAt = {
        index: from,
        reason: "refused",
        wallet: { message: `Wallet returned ${Array.isArray(sets) ? sets.length : "no"} witness sets for ${to - from} transactions` },
      };
      return false;
    }
    for (let i = from; i < to; i += 1) {
      if (!accept(i, sets[i - from])) {
        largestCall = Math.max(largestCall, i - from);
        return false;
      }
    }
    largestCall = Math.max(largestCall, to - from);
    return true;
  };

  if (signTxs) {
    await signRange(signTxs, 0, txs.length);
  } else {
    // One prompt per TX, each checked before the next prompt: a wallet that can't sign TX k
    // (its chained input) isn't asked for TX k+1..n in vain.
    for (let i = 0; i < txs.length; i += 1) {
      let witnessSetHex: string;
      try {
        calls += 1;
        witnessSetHex = await api.signTx(txs[i].cbor, true);
      } catch (error) {
        refuse(i, error);
        break;
      }
      if (!accept(i, witnessSetHex)) break;
    }
  }
  if (method === "sequential" && signed.length) largestCall = 1;
  return { signed, method, calls, largestCall, ...(stoppedAt ? { stoppedAt } : {}) };
};
