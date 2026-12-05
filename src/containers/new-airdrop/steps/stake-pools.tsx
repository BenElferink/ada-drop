import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import api from '@/utils/api'
import { debounce } from '@/functions'
import { getExplorerUrl } from '@/functions/getExplorerUrl'
import { SummaryRow } from '@/ui'
import { ErrorNote, InputList, Loading, ResolvedList, ResolvedListSkeleton, StepHeading } from '../components'
import { Summary } from '../summary-panel'
import { deepClone } from '@/functions/deepClone'
import { type PoolLookup, resolvePools, resolveStakePools } from './stake-pools-resolve'
import type { DelegatorSettings, FormRef, PoolInfo } from '@/@types'

type Data = DelegatorSettings

interface StakePoolsProps {
  defaultData: Data
}

const lookupPool: PoolLookup = (pool) => api.stakePool.getData(pool)

/**
 * Turns each typed pool into its `pool1…` ID (de-duplicated). Rows that fail keep what was typed.
 * `infos` (ticker per pool) is only for display.
 */
export const resolvePoolIds = (pools: string[]) => resolvePools(pools, lookupPool)

export const StakePools = forwardRef<FormRef<Data>, StakePoolsProps>(({ defaultData }, ref) => {
  const [errors, setErrors] = useState({ message: '', stakePools: '' })
  const [data, setData] = useState(deepClone(defaultData))
  const [infos, setInfos] = useState<PoolInfo[]>([])

  const [isLoading, setIsLoading] = useState(false)
  const [isFetchingPoolIds, setIsFetchingPoolIds] = useState(false)
  const latestPoolsRef = useRef<string[]>([])
  const [isChecking, setIsChecking] = useState(false)
  // placeholders for the pools already chosen, until they are looked up again
  const [isRestoring, setIsRestoring] = useState(!!defaultData.stakePools.length)

  const nonEmpties = useMemo(() => data.stakePools.filter((str) => !!str), [data.stakePools])

  // Back from a later step: list the pools already chosen, with their tickers (display only)
  useEffect(() => {
    if (!defaultData.stakePools.length) return
    resolvePoolIds(defaultData.stakePools).then(({ infos }) => {
      // the user edited the rows meanwhile: their own lookup owns the list now
      if (!latestPoolsRef.current.length) setInfos(infos)
      setIsRestoring(false)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The pools validate() resolved, until an input changes: getData() hands them on even if the inputs haven't
  // re-rendered with them yet, so a pool confirmed right after typing goes out as its pool ID (#123)
  const resolvedRef = useRef<Data | null>(null)

  useImperativeHandle(ref, () => ({
    getData: () =>
      resolvedRef.current || {
        ...data,
        stakePools: nonEmpties,
      },
    validate: async () => {
      resolvedRef.current = null

      if (!nonEmpties.length) {
        setErrors({ message: 'Missing required fields', stakePools: 'Please enter at least one pool ID' })
        return false
      }

      setIsLoading(true)
      setErrors({ message: '', stakePools: '' })

      let isOk = true

      const { data: resolved, infos, hasError } = await resolveStakePools({ ...data, stakePools: nonEmpties }, lookupPool)
      if (hasError) {
        isOk = false
        setErrors({ message: 'Invalid Stake Pool IDs', stakePools: 'Contains invalid pool IDs' })
      } else {
        resolvedRef.current = resolved
        // a debounced lookup still pending for the old inputs no longer applies. The inputs show the resolved pools
        // because <Loading> replaced them during the check, so InputList remounts seeded from `resolved`.
        latestPoolsRef.current = resolved.stakePools
        setIsChecking(false)
        setData(resolved)
        setInfos(infos)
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
      <StepHeading
        title='Stake Pools'
        description='Enter the stake pools whose delegators receive the airdrop. Each delegator gets a share by how much ADA they delegate.'
      />
      {!!errors.message && <ErrorNote message={errors.message} />}

      {isFetchingPoolIds ? (
        <Loading label='Resolving Pool IDs...' />
      ) : (
        <InputList
          title='Pool IDs'
          busy={isChecking}
          tooltip='ID must begin with pool1...'
          value={data.stakePools}
          onChange={(arr) => {
            resolvedRef.current = null
            latestPoolsRef.current = arr
            setIsChecking(true)

            setData((prev) => ({ ...prev, stakePools: arr }))
            setErrors({ message: '', stakePools: '' })

            debounce(
              resolvePoolIds,
              1000
            )(arr).then(({ poolIds, infos, hasError }) => {
              // Only apply if input hasn't changed
              if (JSON.stringify(latestPoolsRef.current) === JSON.stringify(arr)) {
                // This toggle is after the debounce to trigger a re-render of the input list with new values
                setIsChecking(false)
                setIsFetchingPoolIds(true)

                setData((prev) => ({ ...prev, stakePools: poolIds }))
                setInfos(infos)
                if (hasError) setErrors({ message: '', stakePools: 'Contains invalid pool IDs' })

                setTimeout(() => setIsFetchingPoolIds(false), 1000)
              }
            })
          }}
          errorMessage={errors.stakePools}
        />
      )}

      {isRestoring && !infos.length && <ResolvedListSkeleton label='Loading pools' count={defaultData.stakePools.length} />}

      {!!infos.length && (
        <ResolvedList
          label='Resolved pools'
          items={infos.map(({ poolId, ticker }) => ({ id: poolId, name: ticker || undefined, href: getExplorerUrl('pool', poolId) }))}
        />
      )}

      {!!nonEmpties.length && (
        <Summary>
          <span className='text-2xs tracking-[0.06em] text-muted uppercase'>Summary</span>
          <SummaryRow label='Pools' value={nonEmpties.length} />
          {!!infos.length && <SummaryRow label='Tickers' value={infos.map(({ ticker, poolId }) => ticker || poolId.slice(0, 10)).join(', ')} />}
          <span className='flex-1' />
          <div className='rounded-[9px] border border-line bg-surface px-3 py-2.5 text-xs leading-normal text-muted'>
            Delegators share the amount by ADA delegated at the snapshot. You can leave wallets out on the next step.
          </div>
        </Summary>
      )}
    </>
  )
})

StakePools.displayName = StakePools.name
