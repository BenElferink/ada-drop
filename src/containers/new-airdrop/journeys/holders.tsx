import React, { type Dispatch, forwardRef, type SetStateAction } from 'react'
import { Policies } from '../steps/policies'
import { Blacklist } from '../steps/blacklist'
import { RunPayout } from '../steps/run-payout'
import { RunSnapshot } from '../steps/run-snapshot'
import { TokenSelector } from '../steps/token-selector'
import type { AirdropSettings, FormRef, HolderKind, PayoutRecipient } from '@/@types'

type Data = AirdropSettings

interface HoldersJourneyProps {
  /** NFT Holders or Token Holders: same steps, the policies and blacklist steps show only that kind's fields. */
  kind: HolderKind
  step: number
  defaultData: Data
  payoutRecipients: PayoutRecipient[]
  setPayoutRecipients: Dispatch<SetStateAction<PayoutRecipient[]>>
}

export const HoldersJourney = forwardRef<FormRef<Data>, HoldersJourneyProps>(({ kind, step, defaultData, payoutRecipients, setPayoutRecipients }, ref) => {
  return step === 2 ? (
    <TokenSelector ref={ref} defaultData={defaultData} withAmount />
  ) : step === 3 ? (
    <Policies ref={ref} kind={kind} defaultData={defaultData} />
  ) : step === 4 ? (
    <Blacklist ref={ref} defaultData={defaultData} withWallets withTokenIds={kind === 'token' ? 'advanced' : true} />
  ) : step === 5 ? (
    <RunSnapshot ref={ref} defaultData={defaultData} payoutRecipients={payoutRecipients} setPayoutRecipients={setPayoutRecipients} />
  ) : step === 6 ? (
    <RunPayout ref={ref} defaultData={defaultData} payoutRecipients={payoutRecipients} />
  ) : null
})

HoldersJourney.displayName = HoldersJourney.name
