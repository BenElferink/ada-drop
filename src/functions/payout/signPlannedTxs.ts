/**
 * Signing a planned payout chain with the connected CIP-30 wallet (#146).
 *
 * - Bulk: one CIP-103 `signTxs` call for the whole chain, through Evolution's CIP-30 wallet.
 * - Sequential: one `signTx` per TX (wallets without CIP-103, or after a wallet refused a
 *   chained TX). The witnesses signed before a refusal are kept, so that prefix can still be sent.
 *
 * Every witness set is checked against the keys its TX needs before it is used; a wallet that
 * signs with `partialSign` can return a set that misses a key it doesn't know (TX k's change).
 */
import * as Client from "@evolution-sdk/evolution/sdk/client/Client";
import { mainnet, preprod } from "@evolution-sdk/evolution/sdk/client/Chain";
import type * as Wallet from "@evolution-sdk/evolution/sdk/wallet/Wallet";
import * as KeyHash from "@evolution-sdk/evolution/KeyHash";
import * as Transaction from "@evolution-sdk/evolution/Transaction";
import * as TransactionWitnessSet from "@evolution-sdk/evolution/TransactionWitnessSet";
import type { PlannedTx } from "./planTypes";
import { hexToBytes, txHashOfCbor, witnessNeeds } from "./txMeasure";
import type { PayoutWallet } from "./types";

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

type BulkApi = Required<Pick<Wallet.WalletApi, "cip103">>["cip103"];

/** The wallet signs many TXs in one approval (CIP-103, or the namespaces Evolution also tries). */
export const supportsBulkSigning = (api: PayoutWallet): boolean => {
  const a = api as { cip103?: Partial<BulkApi>; experimental?: { signTxs?: unknown }; signTxs?: unknown };
  return typeof a.cip103?.signTxs === "function" || typeof a.experimental?.signTxs === "function" || typeof a.signTxs === "function";
};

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
  const ws = TransactionWitnessSet.fromCBORHex(witnessSetHex);
  const byKey = new Map<string, TransactionWitnessSet.VKeyWitness>();
  for (const w of ws.vkeyWitnesses ?? []) {
    const keyHash = toHex(KeyHash.fromVKey(w.vkey).hash);
    if (required.vkeys.has(keyHash) && !byKey.has(keyHash)) byKey.set(keyHash, w);
  }
  const bootstrap = (ws.bootstrapWitnesses ?? []).slice(0, required.bootstrap);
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
  let witnessHexes: string[] = [];
  let stoppedAt: SignResult["stoppedAt"];
  let calls = 0;
  const method: SignResult["method"] = opts.bulk && supportsBulkSigning(api) ? "bulk" : "sequential";

  if (method === "bulk") {
    const client = Client.make(opts.networkId === 1 ? mainnet : preprod).withCip30(api as unknown as Wallet.WalletApi);
    try {
      calls += 1;
      const sets = await client.signTxs(txs.map((t) => t.cbor));
      if (sets.length !== txs.length) throw new Error(`Wallet returned ${sets.length} witness sets for ${txs.length} transactions`);
      witnessHexes = sets.map((ws) => TransactionWitnessSet.toCBORHex(ws));
    } catch (error) {
      const wallet = walletErrorInfo(error);
      if (isSignStop(wallet)) throw new PayoutSignError(wallet, error);
      stoppedAt = { index: 0, reason: "refused", wallet };
    }
  } else {
    for (let i = 0; i < txs.length; i += 1) {
      try {
        calls += 1;
        witnessHexes.push(await api.signTx(txs[i].cbor, true));
      } catch (error) {
        const wallet = walletErrorInfo(error);
        if (isSignStop(wallet)) throw new PayoutSignError(wallet, error);
        stoppedAt = { index: i, reason: "refused", wallet };
        break;
      }
    }
  }

  const signed: string[] = [];
  for (let i = 0; i < witnessHexes.length; i += 1) {
    const witnesses = pickWitnesses(txs[i], witnessHexes[i]);
    if (!witnesses) {
      stoppedAt = { index: i, reason: "missing-witness" };
      break;
    }
    signed.push(attachWitnesses(txs[i], witnesses));
  }
  return { signed, method, calls, ...(stoppedAt ? { stoppedAt } : {}) };
};
