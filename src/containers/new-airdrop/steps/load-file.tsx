import React, { type Dispatch, forwardRef, type SetStateAction, useImperativeHandle, useState } from 'react'
import api from '@/utils/api'
import { read, utils } from 'xlsx'
import { StatusType } from '@/@types/status'
import { Callout, FileDrop, Progress, Spinner, TD, TH, THead, TR, Table, WarnIcon } from '@/ui'
import { StepHeading } from '../components'
import { formatTokenAmountToChain } from '@/functions'
import type { AirdropSettings, FormRef, PayoutRecipient } from '@/@types'

type Data = AirdropSettings

interface LoadFileProps {
  defaultData: Data
  payoutRecipients: PayoutRecipient[]
  setPayoutRecipients: Dispatch<SetStateAction<PayoutRecipient[]>>
}

export const LoadFile = forwardRef<FormRef<Data>, LoadFileProps>(({ defaultData, payoutRecipients, setPayoutRecipients }, ref) => {
  const [fileErrors, setFileErrors] = useState<{ row: number; type: StatusType; message: string; origin: string }[]>([])
  const [status, setStatus] = useState({ type: StatusType.Info, title: '', message: '' })
  const [started, setStarted] = useState(false)
  const [ended, setEnded] = useState(false)
  const [progress, setProgress] = useState({ row: { current: 0, max: 0 } })
  // kept apart from `status`, so a rejected drop doesn't change what `validate` says
  const [isWrongType, setIsWrongType] = useState(false)

  useImperativeHandle(ref, () => ({
    getData: () => defaultData,
    validate: async () => {
      let isOk = status.type !== StatusType.Error

      if (isOk && !!fileErrors.length) {
        isOk = false
        setStatus({ type: StatusType.Warning, title: '', message: 'Please fix the errors in the file' })
      }
      if (isOk && started) {
        isOk = false
        setStatus({ type: StatusType.Warning, title: '', message: 'File is still loading, please wait until it ends' })
      }
      if (isOk && (!payoutRecipients.length || !ended)) {
        isOk = false
        setStatus({ type: StatusType.Warning, title: '', message: 'Please upload a file' })
      }

      return Promise.resolve(isOk)
    },
  }))

  const handleFile = async (file?: File) => {
    // drag-and-drop skips the input's `accept`, so check the extension here too
    if (!file) return

    const isSpreadsheet = /\.xlsx?$/i.test(file.name)
    setIsWrongType(!isSpreadsheet)
    if (!isSpreadsheet) return

    setPayoutRecipients([])
    setFileErrors([])
    setStarted(true)
    setEnded(false)
    setStatus({ type: StatusType.Info, title: '', message: '' })
    setProgress({ row: { current: 0, max: 0 } })

    try {
      const buffer = await file.arrayBuffer()
      const wb = read(buffer, { type: 'buffer' })

      const rows: Record<string, any>[] = utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])
      const payload: PayoutRecipient[] = []

      const walletKeys = ['wallet', 'address', 'stakekey', 'stake-key', 'stake key', 'handle', 'adahandle', 'ada-handle', 'ada handle']
      const amountKeys = ['amount']

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]
        const detectedKeys = { wallet: false, amount: false }
        const payoutWallet: PayoutRecipient = { stakeKey: '', address: '', txHash: '', payout: 0 }

        for await (const [objKey, keyVal] of Object.entries(row)) {
          const key = objKey?.toString().trim().toLowerCase()
          const val = keyVal?.toString().trim()

          if (walletKeys.concat(amountKeys).includes(key)) {
            if (amountKeys.includes(key) && !detectedKeys['amount']) {
              detectedKeys['amount'] = true

              const n = Number(
                val
                  .replace(/[^\d.]/g, '') // remove everything except digits and dots
                  .replace(/^\.*/g, '') // remove leading dots
                  .replace(/\.{2,}/g, '.') // collapse multiple dots
                  .replace(/(\..*)\./g, '$1') // keep only the first dot
              )

              if (isNaN(n) || n <= 0) {
                setFileErrors((prev) => [...prev, { row: i + 1, type: StatusType.Error, message: 'Amount is invalid', origin: val }])
              } else {
                const amountOnChain = formatTokenAmountToChain(n, defaultData.tokenAmount.decimals)
                payoutWallet['payout'] = amountOnChain
              }
            }

            if (walletKeys.includes(key) && !detectedKeys['wallet']) {
              detectedKeys['wallet'] = true

              try {
                const { stakeKey, addresses } = await api.wallet.getData(val)

                if (addresses[0].address.indexOf('addr1') !== 0) {
                  setFileErrors((prev) => [...prev, { row: i + 1, type: StatusType.Error, message: 'Address is not on Cardano', origin: addresses[0].address }])
                } else if (addresses[0].isScript) {
                  // !! ignore script wallets
                } else if (!stakeKey) {
                  // TODO: undo this and rely on an address ??
                  setFileErrors((prev) => [
                    ...prev,
                    { row: i + 1, type: StatusType.Error, message: 'Address has no registered Stake Key', origin: addresses[0].address },
                  ])
                } else {
                  payoutWallet['address'] = addresses[0].address
                  payoutWallet['stakeKey'] = stakeKey
                }
              } catch (error: any) {
                const errMsg = error?.response?.data || error?.message || error?.toString() || 'UNKNOWN ERROR'
                setFileErrors((prev) => [
                  ...prev,
                  {
                    row: i + 1,
                    type: StatusType.Error,
                    message: errMsg.includes('provide a valid wallet') ? 'Invalid wallet identifier' : errMsg,
                    origin: val,
                  },
                ])
              }
            }
          }
        }

        if (!detectedKeys['wallet'] || !detectedKeys['amount']) {
          setFileErrors((prev) => [
            ...prev,
            {
              row: i + 1,
              type: StatusType.Error,
              message: 'Row is missing required columns',
              origin:
                (!detectedKeys['wallet'] ? 'wallet' : '') +
                (!detectedKeys['wallet'] && !detectedKeys['amount'] ? ' & ' : '') +
                (!detectedKeys['amount'] ? 'amount' : ''),
            },
          ])
        }

        payload.push(payoutWallet)
        setProgress((prev) => ({
          ...prev,
          row: { ...prev.row, current: prev.row.current + 1, max: rows.length },
        }))
      }

      setPayoutRecipients(payload.filter(({ payout }) => !!payout).sort((a, b) => b.payout - a.payout))
      setStarted(false)
      setEnded(true)
      setStatus({ type: StatusType.Info, title: '', message: '' })
    } catch (error: any) {
      const errMsg = error?.response?.data || error?.message || error?.toString() || 'UNKNOWN ERROR'
      setStarted(false)
      setEnded(false)
      setStatus({ type: StatusType.Error, title: 'Error loading file', message: errMsg })
      setProgress({ row: { current: 0, max: 0 } })
    }
  }

  const isLoaded = started || (ended && !fileErrors.length)
  const percent = progress.row.max ? Math.round((100 / progress.row.max) * progress.row.current) : 0

  return (
    <>
      <StepHeading title='Upload File' description='Load an Excel Spreadsheet with receiving wallets' />

      {!started && !ended ? (
        <Callout className='w-full' title='The columns must be named "Amount" and "Wallet"' />
      ) : started ? (
        <Callout className='w-full' title='"Script" wallets not included, for example:'>
          jpg.store, Mutant Labs, etc.
        </Callout>
      ) : ended && status.type !== StatusType.Error && !fileErrors.length ? (
        <Callout className='w-full' tone='ok' title='File loaded successfully'>
          You can proceed to the next step
        </Callout>
      ) : null}
      {(!!status.title || !!status.message) && (
        <div role='alert' className='w-full'>
          <Callout
            className='w-full'
            tone={status.type === StatusType.Error ? 'danger' : status.type === StatusType.Warning ? 'warn' : 'neutral'}
            title={status.title}
          >
            {status.message}
          </Callout>
        </div>
      )}

      {isWrongType && (
        <div role='alert' className='w-full'>
          <Callout className='w-full' tone='danger' title='Only .xlsx or .xls files' />
        </div>
      )}

      <FileDrop
        accept='.xlsx, .xls'
        label='Upload File'
        hint='Drop an .xlsx / .xls file here, or click to browse'
        disabled={isLoaded}
        onFiles={(files) => handleFile(files[0])}
      />

      {started && !progress.row.max && (
        <div role='status' className='flex items-center gap-2 text-xs text-muted'>
          <Spinner className='text-accent' />
          Reading file…
        </div>
      )}

      {isLoaded && !!progress.row.max && (
        <div className='flex w-full flex-col gap-2'>
          <div className='flex justify-between text-xs'>
            <span className='text-muted'>File Rows</span>
            <span className='font-mono'>
              {progress.row.current} / {progress.row.max} · {percent}%
            </span>
          </div>
          <Progress label='File Rows' tone={percent === 100 ? 'ok' : 'accent'} value={progress.row.current / progress.row.max} />
        </div>
      )}

      {!started && !ended && (
        <Table>
          <THead>
            <tr>
              <TH>Amount</TH>
              <TH>Wallet</TH>
            </tr>
          </THead>
          <tbody>
            {['11', '420.69', '555,555.5'].map((amount) => (
              <TR key={amount}>
                <TD mono>{amount}</TD>
                <TD mono muted>
                  addr1... / stake1... / $handle
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}

      {!!fileErrors.length && (
        <Table minWidth={480}>
          <THead>
            <tr>
              <TH aria-label='Status' />
              <TH>File Row</TH>
              <TH>Problem</TH>
              <TH>Value</TH>
            </tr>
          </THead>
          <tbody>
            {fileErrors.map((e, i) => (
              <TR key={i}>
                <TD>
                  <WarnIcon className='text-danger' />
                </TD>
                <TD mono>{e.row}</TD>
                <TD>{e.message}:</TD>
                <TD mono className='break-all'>
                  {e.origin}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </>
  )
})

LoadFile.displayName = LoadFile.name
