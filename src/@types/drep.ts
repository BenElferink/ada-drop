import type { DrepId } from './common'
import type { Delegator } from './pool'

export interface DrepInfo {
  /** canonical CIP-129 ID */
  drepId: DrepId
  /** CIP-119 givenName, '' when the DRep has none or its metadata can't be read */
  name: string
  /** voted or updated recently enough to count toward governance */
  active: boolean
  retired: boolean
  expired: boolean
}

export interface DrepDelegators {
  drepId: DrepId
  page: number
  delegators: Delegator[]
}
