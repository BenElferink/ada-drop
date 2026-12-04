import { AirdropMethodType, type HolderKind } from '@/@types'

type Method = Exclude<AirdropMethodType, AirdropMethodType.EMPTY>

interface Flow {
  /** Stepper titles; step N is `steps[N - 1]`, and the last step is "Finish". */
  steps: string[]
  /** Steps that can't go Back (snapshot and payout already ran or are running). */
  backLocked: number[]
}

const HOLDER_STEPS = (policies: string) => ['Airdrop Method', 'Choose Token', policies, 'Blacklist', 'Run Snapshot', 'Run Payout']

/** One entry per method: what the step-1 card leads to. */
export const FLOWS: Record<Method, Flow> = {
  [AirdropMethodType.NftHolders]: { steps: HOLDER_STEPS('NFT Policy IDs'), backLocked: [5, 6] },
  [AirdropMethodType.TokenHolders]: { steps: HOLDER_STEPS('Token Policy IDs'), backLocked: [5, 6] },
  [AirdropMethodType.PoolDelegators]: {
    steps: ['Airdrop Method', 'Choose Token', 'Stake Pools', 'Blacklist', 'Run Snapshot', 'Run Payout'],
    backLocked: [5, 6],
  },
  [AirdropMethodType.DrepDelegators]: {
    steps: ['Airdrop Method', 'Choose Token', 'DReps', 'Blacklist', 'Run Snapshot', 'Run Payout'],
    backLocked: [5, 6],
  },
  [AirdropMethodType.CustomList]: { steps: ['Airdrop Method', 'Choose Token', 'Load File', 'Run Payout'], backLocked: [4] },
}

/** Step 1, before a method is picked. */
export const UNPICKED_STEPS = [
  { stepNumber: 1, title: 'Airdrop Method' },
  { stepNumber: 2, title: 'Choose Token' },
  { stepNumber: 4, title: '...' },
]

export const flowOf = (method: AirdropMethodType): Flow | undefined => (method === AirdropMethodType.EMPTY ? undefined : FLOWS[method])

/** The holder flows share one journey; this says which kind of holders it pays. */
export const holderKindOf = (method: AirdropMethodType): HolderKind | undefined =>
  method === AirdropMethodType.NftHolders ? 'nft' : method === AirdropMethodType.TokenHolders ? 'token' : undefined
