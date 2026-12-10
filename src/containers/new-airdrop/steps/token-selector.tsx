import React, { forwardRef, useImperativeHandle, useMemo, useState } from 'react'
import { useConnectedWallet } from '@/hooks'
import { Button, Callout, CheckIcon, SearchIcon, Segmented, Skeleton, SummaryRow, TokenMark, cn } from '@/ui'
import { ErrorNote, LabeledInput, StepHeading, TextInput } from '../components'
import { Summary } from '../summary-panel'
import { deepClone } from '@/functions/deepClone'
import { ADA } from '@/constants'
import type { FormRef, PopulatedToken, TokenSelectionSettings } from '@/@types'
import { getTokenName, prettyNumber } from '@/functions'
import {
  AmountType,
  cleanAmountText,
  exactAmount,
  hasDecimalComma,
  hasExtraPercentDecimals,
  maxRecipientsFor,
  percentOf,
  percentOfToHundredths,
  percentText,
  toTokenAmount,
} from '../helpers/token-amount'
import { fixedQuickPick } from './quick-pick'

type Data = TokenSelectionSettings

interface TokenSelectorProps {
  defaultData: Data
  withAmount?: boolean
}

/** Past this many tokens the list gets a search field. */
const SEARCH_FROM = 7
/** Quick picks under the amount: a share of the balance. */
const QUICK_PERCENTS = [25, 50, 100]
/** An ADA airdrop leaving less than this in the wallet gets a fee warning. */
const ADA_FEE_ROOM = 5_000_000

/** A token amount with up to its own decimals (prettyNumber's second argument pads to it). */
const fmt = (n: number, decimals: number) => n.toLocaleString('en-US', { maximumFractionDigits: decimals })

/** The share as a label: a share that rounds to 0 reads as under 1%. */
const shareLabel = (onChain: number, balance: number) => (onChain && !percentOf(onChain, balance) ? 'under 1%' : `${percentOf(onChain, balance)}%`)

const numberError = (text: string) => (hasDecimalComma(text) ? 'Use a dot for decimals (1.5), commas only between thousands' : 'Enter a number')
const PERCENT_DECIMALS_ERROR = 'Use at most 2 decimals for a percent (e.g. 12.5 or 0.01)'

const EMPTY_TOKEN = { thumb: '', tokenId: '', tokenName: { onChain: '', display: '', ticker: '' }, tokenAmount: { onChain: 0, display: 0, decimals: 0 } }

export const TokenSelector = forwardRef<FormRef<Data>, TokenSelectorProps>(({ defaultData, withAmount }, ref) => {
  const [data, setData] = useState(deepClone(defaultData))
  const [errors, setErrors] = useState({ tokenId: '', tokenAmount: '' })
  const [amountType, setAmountType] = useState<AmountType>(AmountType.Fixed)
  // what the creator typed; the amount sent is always `toTokenAmount` of it
  const [text, setText] = useState(defaultData.tokenAmount.onChain ? String(exactAmount(defaultData.tokenAmount.onChain, defaultData.tokenAmount.decimals)) : '')
  const [query, setQuery] = useState('')

  const { isFetching, tokens } = useConnectedWallet()

  const balance = useMemo(() => tokens.find((c) => c.tokenId === data.tokenId)?.tokenAmount, [tokens, data.tokenId])
  const balanceOnChain = balance?.onChain || 0
  const lovelaceBalance = useMemo(() => tokens.find((c) => c.tokenId === 'lovelace')?.tokenAmount.onChain || 0, [tokens])

  // a decimal comma counts as not a number: the old rule would read `1,5` as 15
  const isNumber = !isNaN(Number(cleanAmountText(text))) && !hasDecimalComma(text)
  // a percent is taken to 0.01%: more decimals are asked to be removed rather than silently dropped
  const isPreciseEnough = amountType !== AmountType.Percent || !hasExtraPercentDecimals(text)

  useImperativeHandle(ref, () => ({
    getData: () => data,
    validate: () => {
      const hasId = !!data.tokenId
      const hasAmount = !withAmount || (withAmount && !!data.tokenAmount.onChain && isNumber && isPreciseEnough)
      const isOk = hasId && hasAmount

      setErrors({
        tokenId: !hasId ? 'Please select a token to airdrop' : '',
        tokenAmount: !!hasId && !hasAmount ? (!isNumber ? numberError(text) : !isPreciseEnough ? PERCENT_DECIMALS_ERROR : 'Enter an amount above 0') : '',
      })

      return Promise.resolve(isOk)
    },
  }))

  const heading = (
    <StepHeading
      title='Choose Token'
      description={
        withAmount
          ? 'Pick the token to airdrop (ADA or any fungible token in this wallet), then how much of it the recipients share.'
          : 'Pick the token your list pays out. The amount per wallet comes from your file.'
      }
    />
  )

  if (isFetching) {
    // the heading and rows of the loaded step, so nothing moves when the balances arrive
    return (
      <>
        {heading}
        <div role='status' aria-label='Loading balances' className='flex w-full flex-col gap-2'>
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className='flex h-[50px] w-full items-center gap-3 rounded-[10px] border border-line px-3.5'>
              <Skeleton className='size-7 shrink-0 rounded-full' />
              <Skeleton className='h-3 w-32' />
              <span className='flex-1' />
              <Skeleton className='h-3 w-16' />
            </div>
          ))}
        </div>
      </>
    )
  }

  if (!tokens.length) {
    return (
      <div className='flex w-full flex-col items-center gap-1 py-10 text-center'>
        <span className='font-semibold'>No tokens or ADA in wallet</span>
        <span className='text-muted'>Please send the required balance to this wallet, or try connecting another wallet</span>
      </div>
    )
  }

  const pick = (isSelected: boolean, coin: PopulatedToken) => {
    setData((prev) =>
      isSelected
        ? { ...prev, ...deepClone(EMPTY_TOKEN) }
        : {
            ...prev,
            thumb: coin.image.ipfs || coin.image.url,
            tokenId: coin.tokenId,
            tokenName: coin.tokenName,
            tokenAmount: { onChain: 0, display: 0, decimals: coin.tokenAmount.decimals },
          }
    )
    setText('')
    setErrors({ tokenId: '', tokenAmount: '' })
  }

  const applyText = (val: string, type: AmountType) => {
    setText(val)
    setErrors({ tokenId: '', tokenAmount: '' })
    const isRejected = hasDecimalComma(val) || (type === AmountType.Percent && hasExtraPercentDecimals(val))
    const next = isRejected ? null : toTokenAmount(val, type, data.tokenAmount.decimals, balanceOnChain)
    // not a number, or a percent past 0.01%: the amount stays, and Next asks for a fix
    if (next) setData((prev) => ({ ...prev, tokenAmount: next }))
  }

  const switchType = (type: AmountType) => {
    if (type === amountType) return
    setAmountType(type)
    // the same amount, in the other unit; a share to 0.01% is taken of the balance again, so the amount is always
    // what the field says (1 of 3 shows 33.33% and sends 33.33% of 3, i.e. 0)
    const { onChain, decimals } = data.tokenAmount
    if (!onChain) setText('')
    else if (type === AmountType.Percent) applyText(String(percentOfToHundredths(onChain, balanceOnChain)), type)
    else setText(String(exactAmount(onChain, decimals)))
  }

  const ticker = getTokenName(data.tokenName)
  const isLovelace = data.tokenId === 'lovelace'
  const { onChain, decimals } = data.tokenAmount
  const typed = Number(cleanAmountText(text))
  const isCapped = amountType === AmountType.Fixed && isNumber && !!balance && typed > exactAmount(balanceOnChain, decimals)
  const reach = isLovelace ? maxRecipientsFor(onChain, true) : maxRecipientsFor(lovelaceBalance, false)
  const amountError = errors.tokenAmount || (!isNumber ? numberError(text) : !isPreciseEnough ? PERCENT_DECIMALS_ERROR : '')

  const visible = tokens.filter((t) => {
    if (!!data.tokenId && withAmount) return t.tokenId === data.tokenId
    if (!query.trim()) return true
    const q = query.trim().toLowerCase()
    return getTokenName(t.tokenName).toLowerCase().includes(q) || t.tokenId.toLowerCase().includes(q)
  })

  return (
    <>
      {heading}
      {!!errors.tokenId && <ErrorNote message={errors.tokenId} />}

      <section aria-label='Token to airdrop' className='flex w-full flex-col gap-2'>
        {tokens.length >= SEARCH_FROM && !(withAmount && !!data.tokenId) && (
          <TextInput
            aria-label='Search tokens'
            placeholder='Search by name or token ID'
            leading={<SearchIcon />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}

        {visible.map((t) => {
          const { tokenId, tokenName, tokenAmount, image } = t
          const isSelected = data.tokenId === tokenId

          return (
            <button
              key={tokenId}
              type='button'
              aria-pressed={isSelected}
              onClick={() => pick(isSelected, t)}
              className={cn(
                'flex w-full items-center gap-3 rounded-[10px] border px-3.5 py-2.5 text-left transition-colors',
                isSelected ? 'border-accent bg-accent-soft' : errors.tokenId ? 'border-danger hover:bg-hover' : 'border-line hover:bg-hover'
              )}
            >
              {tokenId === 'lovelace' ? (
                <TokenMark label={ADA.SYMBOL} size={28} />
              ) : (
                <TokenMark label={getTokenName(tokenName)} src={image.url} size={28} />
              )}
              <span className='flex min-w-0 flex-1 flex-col'>
                <span className='truncate font-medium'>{getTokenName(tokenName)}</span>
                {isSelected && withAmount && <span className='text-xs text-muted'>Selected · press to choose another token</span>}
              </span>
              <span className='font-mono text-xs text-muted'>{prettyNumber(tokenAmount.display)}</span>
              <CheckIcon className={cn('shrink-0 text-accent', !isSelected && 'invisible')} />
            </button>
          )
        })}

        {!visible.length && <span className='py-3 text-center text-muted'>No token matches “{query}”</span>}
      </section>

      {!!data.tokenId && withAmount && (
        <section aria-label='Amount to airdrop' className='flex w-full flex-col gap-3'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <span className='font-medium'>How much to airdrop</span>
            <Segmented
              aria-label='Amount type'
              value={amountType}
              onChange={switchType}
              options={[
                { value: AmountType.Fixed, label: `Fixed ${ticker}` },
                { value: AmountType.Percent, label: '% of balance' },
              ]}
            />
          </div>

          <LabeledInput
            label='Amount'
            mono
            autoFocus={!text}
            placeholder={amountType === AmountType.Fixed ? `e.g. ${prettyNumber(Math.min(1000, exactAmount(balanceOnChain, decimals)))}` : 'e.g. 50'}
            trailing={<span className='text-xs'>{amountType === AmountType.Fixed ? ticker : '%'}</span>}
            error={amountError || undefined}
            value={text}
            onChange={(e) => applyText(e.target.value, amountType)}
            onBlur={() => {
              // show the amount that will be sent, e.g. a capped or floored value, or the percent it's taken at
              if (isNumber && isPreciseEnough && text.trim() && !!onChain)
                setText(amountType === AmountType.Fixed ? String(exactAmount(onChain, decimals)) : percentText(text))
            }}
          />

          <div className='flex flex-wrap items-center gap-2'>
            {QUICK_PERCENTS.map((p) => (
              <Button
                key={p}
                size='sm'
                onClick={() => {
                  if (amountType === AmountType.Percent) {
                    applyText(String(p), AmountType.Percent)
                    return
                  }
                  // Fixed stays Fixed: the same share of the balance, shown as a fixed amount
                  const quick = fixedQuickPick(p, decimals, balanceOnChain)
                  setText(quick.text)
                  setErrors({ tokenId: '', tokenAmount: '' })
                  setData((prev) => ({ ...prev, tokenAmount: quick.tokenAmount }))
                }}
              >
                {p === 100 ? 'Max' : `${p}%`}
              </Button>
            ))}
            <span className='ml-auto text-xs text-muted'>
              Balance: <span className='font-mono'>{fmt(exactAmount(balanceOnChain, decimals), decimals)}</span> {ticker}
            </span>
          </div>

          {!amountError && !!onChain && (
            <span className='text-xs text-muted'>
              {amountType === AmountType.Fixed
                ? `That's ${shareLabel(onChain, balanceOnChain)} of your balance.`
                : `That's ${fmt(exactAmount(onChain, decimals), decimals)} ${ticker}.`}
            </span>
          )}

          {isCapped && (
            <Callout tone='warn' title='Capped at your balance.'>
              {fmt(exactAmount(balanceOnChain, decimals), decimals)} {ticker} is all this wallet holds.
            </Callout>
          )}
          {isLovelace && !!onChain && balanceOnChain - onChain < ADA_FEE_ROOM && (
            <Callout tone='warn' title='Leave some ADA for fees.'>
              Network and service fees are paid from this wallet too. The payout step checks the exact figure before anything is sent.
            </Callout>
          )}
        </section>
      )}

      {!!data.tokenId && (
        <Summary>
          <span className='text-2xs tracking-[0.06em] text-muted uppercase'>Summary</span>
          <SummaryRow label='Token' value={ticker} />
          {withAmount && (
            <>
              <SummaryRow label='Amount' value={onChain ? `${fmt(exactAmount(onChain, decimals), decimals)} ${ticker}` : '—'} />
              <SummaryRow label='Of balance' value={onChain ? shareLabel(onChain, balanceOnChain) : '—'} />
            </>
          )}
          <span className='flex-1' />
          <div className='rounded-[9px] border border-line bg-surface px-3 py-2.5 text-xs leading-normal text-muted'>
            {isLovelace
              ? withAmount
                ? `Each wallet must receive at least ${ADA['SYMBOL']}1, so this amount reaches at most ${prettyNumber(reach)} wallets.`
                : `Each wallet must receive at least ${ADA['SYMBOL']}1.`
              : `Each wallet also gets ${ADA['SYMBOL']}1.2 from your ADA beside the token: your ${ADA['SYMBOL']}${prettyNumber(exactAmount(lovelaceBalance, ADA['DECIMALS']))} covers about ${prettyNumber(reach)} wallets before fees.`}
          </div>
        </Summary>
      )}
    </>
  )
})

TokenSelector.displayName = TokenSelector.name
