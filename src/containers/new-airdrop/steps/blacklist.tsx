import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react'
import api from '@/utils/api'
import { debounce } from '@/functions'
import { Disclosure, ErrorNote, InputList, Loading } from '../components'
import { deepClone } from '@/functions/deepClone'
import { type BlacklistLookups, resolveBlacklist, resolveEntries } from './blacklist-resolve'
import type { BlacklistSettings, FormRef } from '@/@types'

// TODO: add support for populating tokens based on block-height

type Data = BlacklistSettings

interface BlacklistProps {
  defaultData: Data
  withWallets?: boolean
  /** 'advanced': the asset IDs list sits in a collapsed "Advanced" section (Token Holders), opened when it has values or errors. */
  withTokenIds?: boolean | 'advanced'
}

const lookups: BlacklistLookups = {
  stakeKey: async (wallet) => (await api.wallet.getData(wallet)).stakeKey,
  tokenId: async (token) => (await api.token.getData(token)).tokenId,
}

const resolveStakeKeys = async (wallets: string[]) => {
  const { values, hasError } = await resolveEntries(wallets, lookups.stakeKey)
  return { sKeys: values, hasError }
}

const resolveTokenIds = async (tokens: string[]) => {
  const { values, hasError } = await resolveEntries(tokens, lookups.tokenId)
  return { tokenIds: values, hasError }
}

export const Blacklist = forwardRef<FormRef<Data>, BlacklistProps>(({ defaultData, withWallets, withTokenIds }, ref) => {
  const [errors, setErrors] = useState({ message: '', wallets: '', tokens: '' })
  const [data, setData] = useState(deepClone(defaultData))

  const [isLoading, setIsLoading] = useState(false)
  const [isFetchingStakeKeys, setIsFetchingStakeKeys] = useState(false)
  const [isFetchingTokenIds, setIsFetchingTokenIds] = useState(false)
  const latestWalletsRef = useRef<string[]>([])
  const latestTokensRef = useRef<string[]>([])
  const [isCheckingWallets, setIsCheckingWallets] = useState(false)
  const [isCheckingTokens, setIsCheckingTokens] = useState(false)

  const nonEmptyWallets = useMemo(() => data.blacklistWallets.filter((str) => !!str), [data.blacklistWallets])
  const nonEmptyTokens = useMemo(() => data.blacklistTokens.filter((str) => !!str), [data.blacklistTokens])

  const [isAdvancedOpen, setIsAdvancedOpen] = useState(!!nonEmptyTokens.length)

  // The blacklist validate() resolved, until an input changes: getData() hands it on even if the inputs
  // haven't re-rendered with it yet, so a wallet confirmed right after typing goes out as its stake key (#117)
  const resolvedRef = useRef<Data | null>(null)

  useImperativeHandle(ref, () => ({
    getData: () =>
      resolvedRef.current || {
        ...data,
        blacklistWallets: nonEmptyWallets,
        blacklistTokens: nonEmptyTokens,
      },
    validate: async () => {
      resolvedRef.current = null
      setIsLoading(true)
      setErrors({ message: '', wallets: '', tokens: '' })

      let isOk = true

      const { data: resolved, walletsError, tokensError } = await resolveBlacklist(
        { ...data, blacklistWallets: nonEmptyWallets, blacklistTokens: nonEmptyTokens },
        lookups
      )

      if (walletsError) {
        isOk = false
        setErrors((prev) => ({ ...prev, message: 'Invalid values', wallets: 'Contains invalid wallets' }))
      }

      if (tokensError) {
        isOk = false
        setErrors((prev) => ({ ...prev, message: 'Invalid values', tokens: 'Contains invalid asset IDs' }))
        setIsAdvancedOpen(true)
      }

      if (isOk) {
        resolvedRef.current = resolved
        // a debounced lookup still pending for the old inputs no longer applies. The inputs show the resolved values
        // because <Loading> replaced them during the check, so InputList remounts seeded from `resolved`.
        latestWalletsRef.current = resolved.blacklistWallets
        latestTokensRef.current = resolved.blacklistTokens
        setIsCheckingWallets(false)
        setIsCheckingTokens(false)
        setData(resolved)
      }

      setIsLoading(false)
      return Promise.resolve(isOk)
    },
  }))

  if (isLoading) {
    return <Loading label='Verifying Data...' />
  }

  return (
    <>
      {/* a section of the "Review & Snapshot" step */}
      <div className='flex w-full flex-col gap-1 border-t border-line pt-5'>
        <h3 className='font-semibold'>Blacklist</h3>
        <p className='text-sm text-muted'>Optional: wallets or assets to leave out of the airdrop.</p>
      </div>
      {!!errors.message && <ErrorNote message={errors.message} />}

      {withWallets && (
        <>
          {isFetchingStakeKeys ? (
            <Loading label='Resolving Stake Keys...' />
          ) : (
            <InputList
              title='Wallets to Blacklist'
              busy={isCheckingWallets}
              tooltip='Enter the wallets you want to blacklist from the airdrop. These wallets will not get any share of the airdrop.'
              value={data.blacklistWallets}
              onChange={(arr) => {
                resolvedRef.current = null
                latestWalletsRef.current = arr
                setIsCheckingWallets(true)

                setData((prev) => ({ ...prev, blacklistWallets: arr }))
                setErrors((prev) => ({ ...prev, message: '', wallets: '' }))

                debounce(
                  resolveStakeKeys,
                  1000
                )(arr).then(({ sKeys, hasError }) => {
                  // Only apply if input hasn't changed
                  if (JSON.stringify(latestWalletsRef.current) === JSON.stringify(arr)) {
                    // This toggle is after the debounce to trigger a re-render of the input list with new values
                    setIsCheckingWallets(false)
                    setIsFetchingStakeKeys(true)

                    setData((prev) => ({ ...prev, blacklistWallets: sKeys }))
                    if (hasError) setErrors((prev) => ({ ...prev, wallets: 'Contains invalid wallets' }))

                    setTimeout(() => setIsFetchingStakeKeys(false), 1000)
                  }
                })
              }}
              errorMessage={errors.wallets}
            />
          )}
        </>
      )}

      {!!withTokenIds && (
        <Disclosure
          collapsible={withTokenIds === 'advanced'}
          label={`Advanced${nonEmptyTokens.length ? ` · ${nonEmptyTokens.length} blacklisted asset ID${nonEmptyTokens.length === 1 ? '' : 's'}` : ''}`}
          open={isAdvancedOpen}
          onToggle={() => setIsAdvancedOpen((prev) => !prev)}
        >
          {isFetchingTokenIds ? (
            <Loading label='Resolving Asset IDs...' />
          ) : (
            <InputList
              title='Asset IDs to Blacklist'
              busy={isCheckingTokens}
              tooltip='Provide the asset IDs you want to blacklist. If a wallet meets other conditions but holds these assets, they will still get their share of the airdrop, minus these assets.'
              value={data.blacklistTokens}
              onChange={(arr) => {
                resolvedRef.current = null
                latestTokensRef.current = arr
                setIsCheckingTokens(true)

                setData((prev) => ({ ...prev, blacklistTokens: arr }))
                setErrors((prev) => ({ ...prev, message: '', tokens: '' }))

                debounce(
                  resolveTokenIds,
                  1000
                )(arr).then(({ tokenIds, hasError }) => {
                  // Only apply if input hasn't changed
                  if (JSON.stringify(latestTokensRef.current) === JSON.stringify(arr)) {
                    // This toggle is after the debounce to trigger a re-render of the input list with new values
                    setIsCheckingTokens(false)
                    setIsFetchingTokenIds(true)

                    setData((prev) => ({ ...prev, blacklistTokens: tokenIds }))
                    if (hasError) setErrors((prev) => ({ ...prev, tokens: 'Contains invalid asset IDs' }))

                    setTimeout(() => setIsFetchingTokenIds(false), 1000)
                  }
                })
              }}
              errorMessage={errors.tokens}
            />
          )}
        </Disclosure>
      )}
    </>
  )
})

Blacklist.displayName = Blacklist.name
