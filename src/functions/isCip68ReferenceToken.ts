/** CIP-67 prefix of label 100: a CIP-68 reference token, which carries its token's metadata. */
export const CIP68_REFERENCE_PREFIX = '000643b0'

/**
 * A CIP-68 reference token (policy id + asset name starting with label 100). It holds the metadata of
 * the token it describes, not a share of it, so snapshots don't count it as a holding.
 */
export const isCip68ReferenceToken = (tokenId: string): boolean => tokenId.slice(56).toLowerCase().startsWith(CIP68_REFERENCE_PREFIX)
