import React, { forwardRef, useImperativeHandle, useMemo, useState } from 'react'
import { useConnectedWallet } from '@/hooks'
import { CheckIcon, Segmented, Skeleton, TokenMark, cn } from '@/ui'
import { ErrorNote, LabeledInput, StepHeading } from '../components'
import { deepClone } from '@/functions/deepClone'
import type { FormRef, PopulatedToken, TokenSelectionSettings } from '@/@types'
import { formatTokenAmountFromChain, formatTokenAmountToChain, getTokenName, prettyNumber } from '@/functions'

type Data = TokenSelectionSettings

enum AmountType {
  Fixed = 'FIXED',
  Percent = 'PERCENT',
}

interface TokenSelectorProps {
  defaultData: Data
  withAmount?: boolean
}

export const TokenSelector = forwardRef<FormRef<Data>, TokenSelectorProps>(({ defaultData, withAmount }, ref) => {
  const [data, setData] = useState(deepClone(defaultData))
  const [errors, setErrors] = useState({
    tokenId: '',
    tokenAmount: '',
  })

  useImperativeHandle(ref, () => ({
    getData: () => data,
    validate: () => {
      const hasId = !!data.tokenId
      const hasAmount = !withAmount || (withAmount && !!data.tokenAmount.onChain)
      const isOk = hasId && hasAmount

      if (isOk) {
        setErrors({ tokenId: '', tokenAmount: '' })
        return Promise.resolve(true)
      } else {
        setErrors({
          tokenId: !hasId ? 'Please select a token to airdrop' : '',
          tokenAmount: !!hasId && !hasAmount ? 'Please select an amount to airdrop' : '',
        })
        return Promise.resolve(false)
      }
    },
  }))

  const { isFetching, tokens } = useConnectedWallet()

  const [amountType, setAmountType] = useState<AmountType>(AmountType.Fixed)

  const maxTokenAmount = useMemo(() => {
    return tokens.find((c) => c.tokenId === data.tokenId)?.tokenAmount
  }, [tokens, data])

  if (isFetching) {
    // the heading and rows of the loaded step, so nothing moves when the balances arrive
    return (
      <>
        <StepHeading title='Choose Token to Airdrop' description='You can airdrop ADA or any Fungible Tokens.' />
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

  const handleClick = (isSelected: boolean, coin: PopulatedToken) => {
    setData((prev) =>
      isSelected
        ? {
            ...prev,
            thumb: '',
            tokenId: '',
            tokenName: { onChain: '', display: '', ticker: '' },
            tokenAmount: { onChain: 0, display: 0, decimals: 0 },
          }
        : {
            ...prev,
            thumb: coin.image.ipfs || coin.image.url,
            tokenId: coin.tokenId,
            tokenName: coin.tokenName,
            tokenAmount: { onChain: 0, display: 0, decimals: coin.tokenAmount.decimals },
          }
    )
  }

  const handleAmountChange = (val: string) => {
    let v = Number(val)

    if (!isNaN(v)) {
      if (amountType === AmountType.Fixed) v = formatTokenAmountToChain(v, data.tokenAmount.decimals)
      v = Math.floor(v)

      if (amountType === AmountType.Fixed) {
        const min = 0
        const max = maxTokenAmount?.onChain || 0

        // verify the amount is between the min and max ranges (with the help of available balance)
        v = v < min ? min : v > max ? max : v

        setData((prev) => ({
          ...prev,
          tokenAmount: {
            onChain: v,
            display: formatTokenAmountFromChain(v, prev.tokenAmount.decimals),
            decimals: prev.tokenAmount.decimals,
          },
        }))
      }

      if (amountType === AmountType.Percent) {
        const min = 0
        const max = 100

        v = v < min ? min : v > max ? max : v
        v = Math.floor((maxTokenAmount?.onChain || 0) * (v / 100))

        setData((prev) => ({
          ...prev,
          tokenAmount: {
            onChain: v,
            display: formatTokenAmountFromChain(v, prev.tokenAmount.decimals),
            decimals: prev.tokenAmount.decimals,
          },
        }))
      }
    }
  }

  return (
    <>
      <StepHeading title='Choose Token to Airdrop' description='You can airdrop ADA or any Fungible Tokens.' />
      {(!!errors.tokenId || !!errors.tokenAmount) && <ErrorNote message={errors.tokenId || errors.tokenAmount} />}

      <div className='flex w-full flex-col gap-2'>
        {tokens.map((t) => {
          const { tokenId, tokenName, tokenAmount, image } = t
          const isSelected = data.tokenId === tokenId

          if (!!data.tokenId && !isSelected && withAmount) {
            return null
          }

          return (
            <button
              key={tokenId}
              type='button'
              aria-pressed={isSelected}
              onClick={() => {
                handleClick(isSelected, t)
                setErrors({ tokenId: '', tokenAmount: '' })
              }}
              className={cn(
                'flex w-full items-center gap-3 rounded-[10px] border px-3.5 py-2.5 text-left transition-colors',
                isSelected ? 'border-accent bg-accent-soft' : errors.tokenId ? 'border-danger hover:bg-hover' : 'border-line hover:bg-hover'
              )}
            >
              <TokenMark label={getTokenName(tokenName)} src={image.url} size={28} />
              <span className='min-w-0 flex-1 truncate font-medium'>{getTokenName(tokenName)}</span>
              <span className='font-mono text-xs text-muted'>{prettyNumber(tokenAmount.display)}</span>
              <CheckIcon className={cn('shrink-0 text-accent', !isSelected && 'invisible')} />
            </button>
          )
        })}
      </div>

      {!!data.tokenId && withAmount && (
        <div className='flex w-full flex-col gap-2.5'>
          <span className='font-medium'>Choose amount to airdrop</span>

          <Segmented
            aria-label='Amount type'
            className='self-start'
            value={amountType}
            onChange={setAmountType}
            options={[
              { value: AmountType.Fixed, label: 'Fixed Amount' },
              { value: AmountType.Percent, label: 'Percent Amount' },
            ]}
          />

          <LabeledInput
            label='Amount'
            mono
            error={errors.tokenAmount ? 'Invalid amount' : undefined}
            value={
              amountType === AmountType.Fixed
                ? prettyNumber(data.tokenAmount.display)
                : amountType === AmountType.Percent
                  ? `${Math.round((100 / (maxTokenAmount?.display || 0)) * data.tokenAmount.display)}%`
                  : 0
            }
            onChange={(e) => {
              handleAmountChange(e.target.value.replace('%', '').replaceAll(',', ''))
              setErrors({ tokenId: '', tokenAmount: '' })
            }}
          />

          {amountType === AmountType.Fixed && !errors.tokenAmount ? (
            <span className='text-xs text-muted'>Translates to: {Math.round((100 / (maxTokenAmount?.display || 0)) * data.tokenAmount.display)}%</span>
          ) : amountType === AmountType.Percent && !errors.tokenAmount ? (
            <span className='text-xs text-muted'>
              Translates to: {prettyNumber(data.tokenAmount.display)} {getTokenName(data.tokenName)}
            </span>
          ) : null}
        </div>
      )}
    </>
  )
})

TokenSelector.displayName = TokenSelector.name
