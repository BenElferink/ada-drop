import React, { type Dispatch, forwardRef, type SetStateAction } from 'react'
import { Blacklist } from '../steps/blacklist'
import { RunPayout } from '../steps/run-payout'
import { Dreps } from '../steps/dreps'
import { RunSnapshot } from '../steps/run-snapshot'
import { TokenSelector } from '../steps/token-selector'
import type { AirdropSettings, FormRef, PayoutRecipient } from '@/@types'

type Data = AirdropSettings

interface DrepDelegatorsJourneyProps {
  step: number
  defaultData: Data
  payoutRecipients: PayoutRecipient[]
  setPayoutRecipients: Dispatch<SetStateAction<PayoutRecipient[]>>
}

export const DrepDelegatorsJourney = forwardRef<FormRef<Data>, DrepDelegatorsJourneyProps>(
  ({ step, defaultData, payoutRecipients, setPayoutRecipients }, ref) => {
    return step === 2 ? (
      <TokenSelector ref={ref} defaultData={defaultData} withAmount />
    ) : step === 3 ? (
      <Dreps ref={ref} defaultData={defaultData} />
    ) : step === 4 ? (
      <Blacklist ref={ref} defaultData={defaultData} withWallets />
    ) : step === 5 ? (
      <RunSnapshot ref={ref} defaultData={defaultData} payoutRecipients={payoutRecipients} setPayoutRecipients={setPayoutRecipients} />
    ) : step === 6 ? (
      <RunPayout ref={ref} defaultData={defaultData} payoutRecipients={payoutRecipients} />
    ) : null
  }
)

DrepDelegatorsJourney.displayName = DrepDelegatorsJourney.name
