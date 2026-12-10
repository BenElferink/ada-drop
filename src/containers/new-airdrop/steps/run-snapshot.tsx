import { type Dispatch, forwardRef, type SetStateAction, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { useConnectedWallet } from '@/hooks'
import { StatusType } from '@/@types/status'
import { runSnapshot } from '../helpers/run-snapshot'
import { formatTokenAmountFromChain } from '@/functions'
import { Button, Callout, Tooltip } from '@/ui'
import { StepHeading } from '../components'
import { DownloadIcon, ProgressRow, StatusNote } from '../run-ui'
import { AirdropMethodType, type AirdropSettings, type FormRef, type PayoutRecipient, type SnapshotProgressCounts } from '@/@types'

type Data = AirdropSettings

interface RunSnapshotProps {
  defaultData: Data
  payoutRecipients: PayoutRecipient[]
  setPayoutRecipients: Dispatch<SetStateAction<PayoutRecipient[]>>
}

export const RunSnapshot = forwardRef<FormRef<Data>, RunSnapshotProps>(({ defaultData, payoutRecipients, setPayoutRecipients }, ref) => {
  const { stakeKey } = useConnectedWallet()

  const [status, setStatus] = useState({ type: StatusType.Info, title: '', message: '' })
  const [ended, setEnded] = useState(!!payoutRecipients.length)
  const [progress, setProgress] = useState<SnapshotProgressCounts>({
    policy: {
      current: !!payoutRecipients.length ? defaultData.policies.length || 0 : 0,
      max: defaultData.policies.length || 0,
    },
    token: {
      current: 0,
      max: 0,
    },
    holder: {
      current: 0,
      max: 0,
    },
    pool: {
      current: !!payoutRecipients.length ? defaultData.stakePools.length || 0 : 0,
      max: defaultData.stakePools.length || 0,
    },
    drep: {
      current: !!payoutRecipients.length ? defaultData.dreps?.length || 0 : 0,
      max: defaultData.dreps?.length || 0,
    },
    delegator: {
      current: 0,
      max: 0,
    },
  })

  useImperativeHandle(ref, () => ({
    getData: () => defaultData,
    validate: () => {
      let isOk = status.type !== StatusType.Error

      if (isOk && !ended) {
        isOk = false
        setStatus({ type: StatusType.Warning, title: '', message: 'Snapshot is still running, please wait until it ends' })
      }

      return Promise.resolve(isOk)
    },
  }))

  const runRef = useRef(false)
  useEffect(() => {
    if (runRef.current || !stakeKey) return
    runRef.current = true

    runSnapshot(stakeKey, defaultData, setProgress)
      .then((recipients) => {
        setPayoutRecipients(recipients)
        setEnded(true)
        setStatus({ type: StatusType.Info, title: '', message: '' })
      })
      .catch((error) => {
        const errMsg = error?.response?.data || error?.message || error?.toString() || 'UNKNOWN ERROR'
        setStatus({ type: StatusType.Error, title: 'Error running snapshot', message: errMsg })
      })

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stakeKey, defaultData])

  const downloadSnapshot = useCallback(async () => {
    try {
      // xlsx is loaded only for the download (#158)
      const { utils, writeFileXLSX } = await import('xlsx')
      const wb = utils.book_new()
      const ws = utils.json_to_sheet(
        payoutRecipients.map((item) => ({
          amount: formatTokenAmountFromChain(item.payout, defaultData.tokenAmount.decimals),
          tokenName: defaultData.tokenName.ticker || defaultData.tokenName.display || defaultData.tokenName.onChain,
          address: item.address,
          stakeKey: item.stakeKey,
        })),
        { header: ['amount', 'tokenName', 'address', 'stakeKey'] }
      )

      ws['!cols'] = [{ width: 20 }, { width: 15 }, { width: 100 }, { width: 70 }]
      utils.book_append_sheet(wb, ws, 'snapshot')

      writeFileXLSX(wb, `ADA Drop - snapshot (${new Date().toLocaleDateString()}).xlsx`)
      setStatus({ type: StatusType.Info, title: '', message: '' })
    } catch (error: any) {
      const errMsg = error?.response?.data || error?.message || error?.toString() || 'UNKNOWN ERROR'
      setStatus({ type: StatusType.Error, title: 'Error downloading snapshot', message: errMsg })
    }
  }, [payoutRecipients, defaultData])

  return (
    <>
      <StepHeading
        title='Snapshot'
        description={ended ? '' : "We're collecting on-chain data, in the meantime just sit back & enjoy 🍺"}
        action={
          ended && (
            <Tooltip
              side='bottom'
              content={
                <span className='block w-60 whitespace-normal'>{`You can use this file with the "${AirdropMethodType.CustomList}" method, or just keep it for your records.`}</span>
              }
            >
              <Button size='lg' className='text-ok' leading={<DownloadIcon />} onClick={() => void downloadSnapshot()}>
                Download Copy
              </Button>
            </Tooltip>
          )
        }
      />
      {ended ? (
        <Callout className='w-full' tone='ok' title='Snapshot ready'>
          You can download a copy, or skip to the next step
        </Callout>
      ) : (
        <Callout className='w-full' title='"Script" wallets not included, for example:'>
          jpg.store, Mutant Labs, etc.
        </Callout>
      )}
      <StatusNote type={status.type} title={status.title} message={status.message} />

      <div className='flex w-full flex-col gap-5 border-t border-line pt-5 empty:hidden'>
        <ProgressRow label='Policy IDs' max={progress.policy?.max || 0} current={progress.policy?.current || 0} />
        <ProgressRow label='Asset IDs' max={progress.token?.max || 0} current={progress.token?.current || 0} />
        <ProgressRow label='Asset Holders' max={progress.holder?.max || 0} current={progress.holder?.current || 0} />

        <ProgressRow label='Stake Pools' max={progress.pool?.max || 0} current={progress.pool?.current || 0} />
        <ProgressRow label='DReps' max={progress.drep?.max || 0} current={progress.drep?.current || 0} />
        <ProgressRow
          label={defaultData.dreps?.length ? 'DRep Delegators' : 'Pool Delegators'}
          max={progress.delegator?.max || 0}
          current={progress.delegator?.current || 0}
        />
      </div>
    </>
  )
})

RunSnapshot.displayName = RunSnapshot.name
