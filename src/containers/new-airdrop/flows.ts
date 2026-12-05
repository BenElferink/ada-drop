import { AirdropMethodType } from '@/@types'

type Method = Exclude<AirdropMethodType, AirdropMethodType.EMPTY>

interface Flow {
  /** Stepper titles; step N is `steps[N - 1]`, and the last step is "Finish". */
  steps: string[]
  /** Steps that can't go Back (the payout, which only follows a snapshot or a loaded file). */
  backLocked: number[]
  /** The "Review & Snapshot" step: Back works there until the snapshot starts, then locks. */
  snapshotStep?: number
}

/** One entry per method: what the step-1 card leads to. */
export const FLOWS: Record<Method, Flow> = {
  [AirdropMethodType.Holders]: {
    steps: ['Airdrop Method', 'Choose Token', 'Policy IDs', 'Review & Snapshot', 'Run Payout'],
    backLocked: [5],
    snapshotStep: 4,
  },
  [AirdropMethodType.PoolDelegators]: {
    steps: ['Airdrop Method', 'Choose Token', 'Stake Pools', 'Review & Snapshot', 'Run Payout'],
    backLocked: [5],
    snapshotStep: 4,
  },
  [AirdropMethodType.DrepDelegators]: {
    steps: ['Airdrop Method', 'Choose Token', 'DReps', 'Review & Snapshot', 'Run Payout'],
    backLocked: [5],
    snapshotStep: 4,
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

/** Back is hidden on a locked step, and on the snapshot step once the snapshot has started. */
export const isBackLocked = (flow: Flow | undefined, step: number, snapshotStarted: boolean): boolean =>
  !!flow && (flow.backLocked.includes(step) || (step === flow.snapshotStep && snapshotStarted))
