import React, { type Dispatch, forwardRef, type SetStateAction } from 'react'
import { Policies } from '../steps/policies'
import { RunPayout } from '../steps/run-payout'
import { ReviewSnapshot } from '../steps/review-snapshot'
import { TokenSelector } from '../steps/token-selector'
import type { AirdropSettings, FormRef, PayoutRecipient } from '@/@types'

type Data = AirdropSettings

interface HoldersJourneyProps {
  step: number
  defaultData: Data
  payoutRecipients: PayoutRecipient[]
  setPayoutRecipients: Dispatch<SetStateAction<PayoutRecipient[]>>
  onSnapshotStart: () => void
}

export const HoldersJourney = forwardRef<FormRef<Data>, HoldersJourneyProps>(({ step, defaultData, payoutRecipients, setPayoutRecipients, onSnapshotStart }, ref) => {
  return step === 2 ? (
    <TokenSelector ref={ref} defaultData={defaultData} withAmount />
  ) : step === 3 ? (
    <Policies ref={ref} defaultData={defaultData} />
  ) : step === 4 ? (
    <ReviewSnapshot
      ref={ref}
      defaultData={defaultData}
      withTokenIds
      payoutRecipients={payoutRecipients}
      setPayoutRecipients={setPayoutRecipients}
      onSnapshotStart={onSnapshotStart}
    />
  ) : step === 5 ? (
    <RunPayout ref={ref} defaultData={defaultData} payoutRecipients={payoutRecipients} />
  ) : null
})

HoldersJourney.displayName = HoldersJourney.name
