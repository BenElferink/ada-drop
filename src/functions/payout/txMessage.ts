/**
 * The CIP-20 message every airdrop TX carries (#167): explorers (Cardanoscan, Cexplorer) and some
 * wallets show it, so recipients see where an airdrop came from.
 *
 * Auxiliary data in the Shelley format (a bare metadata map, the smallest encoding and the one
 * Mesh/CSL produced): `{ 674: { "msg": [AIRDROP_TX_MESSAGE] } }`. Its bytes and hash are fixed, so
 * they are computed once and every TX body commits to the same `auxiliary_data_hash`.
 */
import * as AuxiliaryData from "@evolution-sdk/evolution/AuxiliaryData";
import * as AuxiliaryDataHash from "@evolution-sdk/evolution/AuxiliaryDataHash";
import * as CBOR from "@evolution-sdk/evolution/CBOR";
import * as Metadata from "@evolution-sdk/evolution/Metadata";
import * as TransactionMetadatum from "@evolution-sdk/evolution/TransactionMetadatum";

/** Shown on explorers and in wallets. 40 UTF-8 bytes: CIP-20 allows up to 64 per line. */
export const AIRDROP_TX_MESSAGE = "🪂 Airdropped with https://adadrop.app";

/** CIP-20 transaction message label. */
export const CIP20_LABEL = 674n;

/** The ledger codec of the TX itself (`TX_CODEC.ledger` in txMeasure): the hash must cover the bytes as sent. */
const CODEC = CBOR.HW_CLI_OPTIONS;

export const AIRDROP_AUXILIARY_DATA: AuxiliaryData.AuxiliaryData = AuxiliaryData.shelley({
  metadata: Metadata.fromEntries([
    [
      CIP20_LABEL,
      TransactionMetadatum.fromEntries([
        [TransactionMetadatum.text("msg"), TransactionMetadatum.array([TransactionMetadatum.text(AIRDROP_TX_MESSAGE)])],
      ]),
    ],
  ]),
});

/** The auxiliary data exactly as it appears in a planned TX. */
export const AIRDROP_AUXILIARY_DATA_HEX = AuxiliaryData.toCBORHex(AIRDROP_AUXILIARY_DATA, CODEC);

/** What every planned TX body carries as `auxiliary_data_hash` (blake2b-256 of the bytes above). */
export const AIRDROP_AUXILIARY_DATA_HASH: AuxiliaryDataHash.AuxiliaryDataHash = AuxiliaryData.toHash(AIRDROP_AUXILIARY_DATA, CODEC);
