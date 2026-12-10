import React, { type Dispatch, forwardRef, type SetStateAction, useImperativeHandle, useMemo, useState } from 'react'
import api from '@/utils/api'
import { StatusType } from '@/@types/status'
import { Button, Callout, FileDrop, Progress, Spinner, SummaryRow, TD, TH, THead, TR, Table, WarnIcon } from '@/ui'
import { StepHeading } from '../components'
import { Summary } from '../summary-panel'
import { getTokenName } from '@/functions'
import { parseRecipientRows, type RowError } from '../helpers/recipient-rows'
import type { AirdropSettings, FormRef, PayoutRecipient } from '@/@types'

type Data = AirdropSettings

interface LoadFileProps {
  defaultData: Data
  payoutRecipients: PayoutRecipient[]
  setPayoutRecipients: Dispatch<SetStateAction<PayoutRecipient[]>>
}

const EXAMPLE_ROWS = [
  { Amount: 11, Wallet: 'addr1...' },
  { Amount: 420.69, Wallet: 'stake1...' },
  { Amount: 555555.5, Wallet: '$handle' },
]

const NO_PAYABLE_WALLET = 'No wallet in this file can receive a payout'

/** A starter sheet with the two columns the step reads. */
const downloadTemplate = async () => {
  // xlsx is loaded only when a sheet is read or written (#158)
  const { utils, writeFile } = await import('xlsx')
  const wb = utils.book_new()
  utils.book_append_sheet(wb, utils.json_to_sheet(EXAMPLE_ROWS), 'Recipients')
  writeFile(wb, 'ada-drop-custom-list.xlsx')
}

export const LoadFile = forwardRef<FormRef<Data>, LoadFileProps>(({ defaultData, payoutRecipients, setPayoutRecipients }, ref) => {
  const [fileErrors, setFileErrors] = useState<RowError[]>([])
  const [skippedRows, setSkippedRows] = useState<RowError[]>([])
  const [status, setStatus] = useState({ type: StatusType.Info, title: '', message: '' })
  const [started, setStarted] = useState(false)
  const [ended, setEnded] = useState(false)
  const [progress, setProgress] = useState({ row: { current: 0, max: 0 } })
  const [fileName, setFileName] = useState('')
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
      if (isOk && ended && !payoutRecipients.length) {
        isOk = false
        setStatus({ type: StatusType.Warning, title: '', message: NO_PAYABLE_WALLET })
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

    setFileName(file.name)
    setPayoutRecipients([])
    setFileErrors([])
    setSkippedRows([])
    setStarted(true)
    setEnded(false)
    setStatus({ type: StatusType.Info, title: '', message: '' })
    setProgress({ row: { current: 0, max: 0 } })

    try {
      const buffer = await file.arrayBuffer()
      const { read, utils } = await import('xlsx')
      const wb = read(buffer, { type: 'buffer' })
      const rows: Record<string, any>[] = utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])

      const { recipients, errors } = await parseRecipientRows(rows, defaultData.tokenAmount.decimals, {
        getWallet: (id) => api.wallet.getData(id),
        onError: (e) => setFileErrors((prev) => [...prev, e]),
        onSkip: (e) => setSkippedRows((prev) => [...prev, e]),
        onRow: (current, max) => setProgress({ row: { current, max } }),
      })

      setPayoutRecipients(recipients)
      setStarted(false)
      setEnded(true)
      // a sheet of only script wallets loads without problems but pays no one: say so now, not on Next
      setStatus(
        !errors.length && !recipients.length
          ? { type: StatusType.Warning, title: '', message: NO_PAYABLE_WALLET }
          : { type: StatusType.Info, title: '', message: '' }
      )
    } catch (error: any) {
      const errMsg = error?.response?.data || error?.message || error?.toString() || 'UNKNOWN ERROR'
      setStarted(false)
      setEnded(false)
      setStatus({ type: StatusType.Error, title: 'Error loading file', message: errMsg })
      setProgress({ row: { current: 0, max: 0 } })
    }
  }

  const ticker = getTokenName(defaultData.tokenName)
  const decimals = defaultData.tokenAmount.decimals
  const isLoadedOk = ended && status.type !== StatusType.Error && !fileErrors.length && !!payoutRecipients.length
  const percent = progress.row.max ? Math.round((100 / progress.row.max) * progress.row.current) : 0
  // script wallet rows are never recipients (#121); rows with a wallet problem have no address and block Next
  const paying = useMemo(() => payoutRecipients.filter(({ address }) => !!address), [payoutRecipients])
  const skippedCount = skippedRows.length
  const total = useMemo(() => paying.reduce((sum, { payout }) => sum + payout, 0), [paying])
  const rowsWithProblems = useMemo(() => new Set(fileErrors.map(({ row }) => row)).size, [fileErrors])
  const fmt = (onChain: number) => (onChain / 10 ** decimals).toLocaleString('en-US', { maximumFractionDigits: decimals })

  return (
    <>
      <StepHeading
        title='Upload Your List'
        description={
          <>
            An Excel sheet (.xlsx or .xls) with one row per wallet: an <b>Amount</b> column in {ticker}, and a <b>Wallet</b> column with an address,
            stake key or $handle.
          </>
        }
        action={
          !started && (
            <Button size='sm' onClick={() => void downloadTemplate()}>
              Download template
            </Button>
          )
        }
      />

      {isLoadedOk && (
        <Callout className='w-full' tone='ok' title='File loaded successfully'>
          {paying.length} wallets will receive {fmt(total)} {ticker}.{skippedCount ? ` ${skippedCount} script wallet ${skippedCount === 1 ? 'row is' : 'rows are'} skipped.` : ''} You can proceed to the next step.
        </Callout>
      )}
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
          <Callout className='w-full' tone='danger' title='Only .xlsx or .xls files'>
            {ended && !!payoutRecipients.length ? 'The file loaded before is kept.' : undefined}
          </Callout>
        </div>
      )}

      {started ? (
        <div className='flex w-full flex-col gap-2 rounded-[10px] border border-line px-4 py-3.5'>
          <div className='flex items-center justify-between gap-3 text-xs'>
            <span className='flex min-w-0 items-center gap-2'>
              <Spinner className='text-accent' />
              <span className='truncate'>{progress.row.max ? `Checking the wallets in ${fileName}` : `Reading ${fileName}…`}</span>
            </span>
            {!!progress.row.max && (
              <span className='font-mono'>
                {progress.row.current} / {progress.row.max} · {percent}%
              </span>
            )}
          </div>
          {!!progress.row.max && <Progress label='File Rows' tone='accent' value={progress.row.current / progress.row.max} />}
          <span className='text-xs text-muted'>&quot;Script&quot; wallets (for example jpg.store, Mutant Labs) are not included.</span>
        </div>
      ) : (
        <FileDrop
          accept='.xlsx, .xls'
          label={ended ? `Use another file (loaded: ${fileName})` : 'Upload File'}
          hint='Drop an .xlsx / .xls file here, or click to browse'
          onFiles={(files) => handleFile(files[0])}
        />
      )}

      {!started && !ended && (
        <div className='flex w-full flex-col gap-2'>
          <span className='text-xs font-medium text-muted'>Example</span>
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
          <span className='text-xs text-muted'>
            Other accepted wallet column names: Address, Stake Key, Handle, ADA Handle. Column names ignore case.
          </span>
        </div>
      )}

      {!!fileErrors.length && (
        <div className='flex w-full flex-col gap-2'>
          <span className='font-medium'>
            {rowsWithProblems} {rowsWithProblems === 1 ? 'row needs' : 'rows need'} fixing
            <span className='font-normal text-muted'> · fix them in the file, then upload it again</span>
          </span>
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
        </div>
      )}

      {!!skippedRows.length && (
        <div className='flex w-full flex-col gap-2'>
          <span className='font-medium'>
            {skippedCount} {skippedCount === 1 ? 'row is' : 'rows are'} skipped
            <span className='font-normal text-muted'> · script wallets can&apos;t receive a payout, so these rows are not paid</span>
          </span>
          <Table minWidth={480}>
            <THead>
              <tr>
                <TH aria-label='Status' />
                <TH>File Row</TH>
                <TH>Reason</TH>
                <TH>Value</TH>
              </tr>
            </THead>
            <tbody>
              {skippedRows.map((e, i) => (
                <TR key={i}>
                  <TD>
                    <WarnIcon className='text-warn' />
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
        </div>
      )}

      <Summary>
        <span className='text-2xs tracking-[0.06em] text-muted uppercase'>Summary</span>
        <SummaryRow label='Token' value={ticker} />
        <SummaryRow label='File' value={fileName || '—'} className='min-w-0 [&>span:last-child]:truncate' />
        <SummaryRow label='Rows read' value={progress.row.max ? `${progress.row.current} / ${progress.row.max}` : '—'} />
        <SummaryRow label='Rows to fix' value={rowsWithProblems ? <span className='text-danger'>{rowsWithProblems}</span> : '—'} />
        <SummaryRow label='Wallets' value={ended ? paying.length : '—'} />
        {!!skippedCount && <SummaryRow label='Rows skipped' value={skippedCount} />}
        <div className='flex items-baseline justify-between gap-3 pt-1'>
          <span className='font-semibold'>Total</span>
          <span className='text-right font-mono text-[15px] font-medium'>{ended ? `${fmt(total)} ${ticker}` : '—'}</span>
        </div>
      </Summary>
    </>
  )
})

LoadFile.displayName = LoadFile.name
