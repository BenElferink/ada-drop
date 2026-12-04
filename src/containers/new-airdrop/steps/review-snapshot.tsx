import { type Dispatch, forwardRef, type SetStateAction, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Button } from '@/ui'
import { StepHeading } from '../components'
import { Blacklist } from './blacklist'
import { RunSnapshot } from './run-snapshot'
import { snapshotSettings } from '../helpers/snapshot-settings'
import { FooterAction, Summary, SummaryPanel } from '../summary-panel'
import type { AirdropSettings, BlacklistSettings, FormRef, PayoutRecipient } from '@/@types'

type Data = AirdropSettings

interface ReviewSnapshotProps {
  defaultData: Data
  /** Holders also blacklist asset IDs. */
  withTokenIds?: boolean
  payoutRecipients: PayoutRecipient[]
  setPayoutRecipients: Dispatch<SetStateAction<PayoutRecipient[]>>
  /** Called once the snapshot starts: Back locks from then on. */
  onSnapshotStart: () => void
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * One step for the summary, the blacklist and the snapshot (#108). The snapshot starts only on "Run snapshot",
 * with the settings the Blacklist step used to hand it; from there it is the unchanged Run Snapshot step.
 */
export const ReviewSnapshot = forwardRef<FormRef<Data>, ReviewSnapshotProps>(
  ({ defaultData, withTokenIds, payoutRecipients, setPayoutRecipients, onSnapshotStart }, ref) => {
    const blacklistRef = useRef<FormRef<BlacklistSettings>>(null)
    const snapshotRef = useRef<FormRef<Data>>(null)

    // null until "Run snapshot": then the settings the snapshot runs with
    const [settings, setSettings] = useState<Data | null>(null)
    const [isChecking, setIsChecking] = useState(false)

    // Back still works while the blacklist is checked: a check that ends after leaving the step starts nothing
    const mounted = useRef(true)
    useEffect(() => {
      mounted.current = true
      return () => {
        mounted.current = false
      }
    }, [])

    useImperativeHandle(ref, () => ({
      getData: () => snapshotRef.current?.getData() || settings || defaultData,
      // Next stays hidden until the snapshot starts; from then on it waits for the snapshot as before
      validate: () => snapshotRef.current?.validate() || Promise.resolve(false),
    }))

    const runSnapshot = async () => {
      if (!blacklistRef.current || isChecking || settings) return

      setIsChecking(true)
      const isOk = await blacklistRef.current.validate()
      if (!mounted.current || !blacklistRef.current) return
      setIsChecking(false)
      if (!isOk) return

      onSnapshotStart()
      // read the handle again, as the old Next did: a wallet resolved to its stake key during the check must count
      setSettings(snapshotSettings(defaultData, blacklistRef.current.getData()))
    }

    const shown = settings || defaultData
    const ticker = shown.tokenName.ticker || shown.tokenName.display || shown.tokenName.onChain
    const rows = [
      { label: 'Method', value: shown.airdropMethod },
      { label: 'Token', value: ticker },
      ...(shown.policies.length ? [{ label: 'Policy IDs', value: String(shown.policies.length) }] : []),
      ...(shown.stakePools.length ? [{ label: 'Stake pools', value: String(shown.stakePools.length) }] : []),
      ...(shown.dreps?.length ? [{ label: 'DReps', value: String(shown.dreps.length) }] : []),
      // the blacklist is final once the snapshot runs; before that its inputs are on the left
      ...(settings
        ? [
            { label: 'Blacklisted', value: count(settings.blacklistWallets.length, 'wallet') },
            ...(withTokenIds ? [{ label: 'Blacklisted assets', value: count(settings.blacklistTokens.length, 'asset ID') }] : []),
          ]
        : []),
    ]

    const summary = (
      <Summary>
        <SummaryPanel
          rows={rows}
          total={`${shown.tokenAmount.display.toLocaleString()} ${ticker}`}
          note={
            settings
              ? 'The snapshot uses these choices, so Back is locked: to change them, cancel and start over.'
              : 'Back still works here. Once the snapshot starts, Back locks.'
          }
        />
      </Summary>
    )

    if (settings) {
      return (
        <>
          <RunSnapshot ref={snapshotRef} defaultData={settings} payoutRecipients={payoutRecipients} setPayoutRecipients={setPayoutRecipients} />
          {summary}
        </>
      )
    }

    return (
      <>
        <StepHeading title='Review & Snapshot' description='Check your choices and add any blacklist, then run the snapshot.' />
        <Blacklist ref={blacklistRef} defaultData={defaultData} withWallets withTokenIds={withTokenIds} />
        {summary}

        {/* The snapshot starts only here; the modal's Next shows once it has started. */}
        <FooterAction holdNext>
          <p className='min-w-48 flex-1 text-xs leading-snug text-muted max-sm:min-w-0 max-sm:basis-full'>The snapshot starts only when you run it.</p>
          <Button size='lg' variant='primary' loading={isChecking} onClick={runSnapshot}>
            Run snapshot
          </Button>
        </FooterAction>
      </>
    )
  }
)

ReviewSnapshot.displayName = ReviewSnapshot.name
