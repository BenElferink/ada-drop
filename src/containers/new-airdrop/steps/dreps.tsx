import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import api from '@/utils/api'
import { debounce } from '@/functions'
import { deepClone } from '@/functions/deepClone'
import { getExplorerUrl } from '@/functions/getExplorerUrl'
import { normalizeDrepId } from '@/functions/normalizeDrepId'
import { Badge, Skeleton } from '@/ui'
import { ErrorNote, InputList, Loading, StepHeading } from '../components'
import type { DrepInfo, DrepSettings, FormRef } from '@/@types'

type Data = DrepSettings

interface DrepsProps {
  defaultData: Data
}

/**
 * Turns each typed ID into its canonical CIP-129 `drep1…` ID (de-duplicated) and checks the DRep exists.
 * Rows that fail keep what was typed; `error` is the first reason, for the field.
 */
export const resolveDrepIds = async (inputs: string[]) => {
  const drepIds: string[] = []
  const infos: DrepInfo[] = []
  let error = ''

  for await (const str of inputs) {
    if (!str) {
      drepIds.push('')
      continue
    }

    const normalized = normalizeDrepId(str)
    try {
      if (!normalized.ok) throw new Error(normalized.error)

      const info = await api.drep.getData(normalized.drepId)
      if (!info?.drepId) throw new Error('No such DRep')

      if (!drepIds.includes(info.drepId)) {
        drepIds.push(info.drepId)
        infos.push(info)
      }
    } catch {
      // a typed form we refuse says why; an ID the chain API doesn't know is just invalid
      if (!error) error = normalized.ok ? 'Contains invalid DRep IDs' : normalized.error
      drepIds.push(str)
    }
  }

  return { drepIds, infos, hasError: !!error, error }
}

const statusOf = ({ retired, expired, active }: DrepInfo) =>
  retired
    ? ({ tone: 'warn', label: 'Retired' } as const)
    : expired
    ? ({ tone: 'warn', label: 'Expired' } as const)
    : !active
    ? ({ tone: 'neutral', label: 'Inactive' } as const)
    : ({ tone: 'ok', label: 'Active' } as const)

const shortId = (id: string) => (id.length > 24 ? `${id.slice(0, 14)}…${id.slice(-8)}` : id)

export const Dreps = forwardRef<FormRef<Data>, DrepsProps>(({ defaultData }, ref) => {
  const [errors, setErrors] = useState({ message: '', dreps: '' })
  const [data, setData] = useState(deepClone(defaultData))
  const [infos, setInfos] = useState<DrepInfo[]>([])

  const [isLoading, setIsLoading] = useState(false)
  const [isFetchingDrepIds, setIsFetchingDrepIds] = useState(false)
  const latestDrepsRef = useRef<string[]>([])
  const [isChecking, setIsChecking] = useState(false)
  // placeholders for the list of DReps already chosen, until it is looked up again
  const [isRestoring, setIsRestoring] = useState(!!defaultData.dreps.length)

  const nonEmpties = useMemo(() => data.dreps.filter((str) => !!str), [data.dreps])
  // What the snapshot gets: canonical IDs, each DRep once, even if Next comes before the rows were rewritten
  // (the shell reads getData() right after validate(), before React re-renders)
  const canonicalDreps = useMemo(
    () => [...new Set(nonEmpties.map((str) => normalizeDrepId(str)).flatMap((r) => (r.ok ? [r.drepId] : [])))],
    [nonEmpties]
  )

  // Back from a later step: list the DReps already chosen, with their links
  useEffect(() => {
    if (!defaultData.dreps.length) return
    resolveDrepIds(defaultData.dreps).then(({ infos }) => {
      // the user edited the rows meanwhile: their own lookup owns the list now
      if (!latestDrepsRef.current.length) setInfos(infos)
      setIsRestoring(false)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useImperativeHandle(ref, () => ({
    getData: () => ({
      ...data,
      dreps: canonicalDreps,
    }),
    validate: async () => {
      if (!nonEmpties.length) {
        setErrors({ message: 'Missing required fields', dreps: 'Please enter at least one DRep ID' })
        return false
      }

      setIsLoading(true)
      setErrors({ message: '', dreps: '' })

      let isOk = true

      const { drepIds, infos, hasError, error } = await resolveDrepIds(nonEmpties)
      if (hasError) {
        isOk = false
        setErrors({ message: 'Invalid DRep IDs', dreps: error })
      } else {
        // pay each DRep's delegators once, under its canonical ID
        setData((prev) => ({ ...prev, dreps: drepIds }))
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
      <StepHeading title='DReps' description='Enter the IDs of the DReps you wish to airdrop to their delegators.' />
      {!!errors.message && <ErrorNote message={errors.message} />}

      {isFetchingDrepIds ? (
        <Loading label='Resolving DRep IDs...' />
      ) : (
        <InputList
          title='DRep IDs'
          busy={isChecking}
          tooltip='The drep1… ID (CIP-129 or legacy), or drep_script1…'
          value={data.dreps}
          onChange={(arr) => {
            latestDrepsRef.current = arr
            setIsChecking(true)

            setData((prev) => ({ ...prev, dreps: arr }))
            setErrors({ message: '', dreps: '' })

            debounce(
              resolveDrepIds,
              1000
            )(arr).then(({ drepIds, infos, error }) => {
              // Only apply if input hasn't changed
              if (JSON.stringify(latestDrepsRef.current) === JSON.stringify(arr)) {
                // This toggle is after the debounce to trigger a re-render of the input list with new values
                setIsChecking(false)
                setIsFetchingDrepIds(true)

                setData((prev) => ({ ...prev, dreps: drepIds }))
                setInfos(infos)
                if (error) setErrors({ message: '', dreps: error })

                setTimeout(() => setIsFetchingDrepIds(false), 1000)
              }
            })
          }}
          errorMessage={errors.dreps}
        />
      )}

      {isRestoring && !infos.length && (
        <div role='status' aria-label='Loading DReps' className='flex w-full flex-col rounded-[10px] border border-line'>
          {defaultData.dreps.map((id) => (
            <div key={id} className='flex h-10 items-center justify-between gap-3 border-b border-line px-3 last:border-b-0'>
              <Skeleton className='h-3 w-48' />
              <Skeleton className='h-3 w-16' />
            </div>
          ))}
        </div>
      )}

      {!!infos.length && (
        <ul aria-label='Resolved DReps' className='flex w-full flex-col rounded-[10px] border border-line'>
          {infos.map((info) => {
            const status = statusOf(info)

            return (
              <li key={info.drepId} className='flex h-10 items-center gap-3 border-b border-line px-3 last:border-b-0'>
                <span className='min-w-0 flex-1 truncate text-sm' title={info.drepId}>
                  {info.name ? (
                    <>
                      <span className='font-medium'>{info.name}</span> <span className='font-mono text-xs text-muted'>{shortId(info.drepId)}</span>
                    </>
                  ) : (
                    <span className='font-mono text-xs'>{shortId(info.drepId)}</span>
                  )}
                </span>
                <Badge tone={status.tone}>{status.label}</Badge>
                <a
                  href={getExplorerUrl('drep', info.drepId)}
                  target='_blank'
                  rel='noopener noreferrer'
                  aria-label={`Open ${info.name || info.drepId} on cardanoscan`}
                  className='text-xs whitespace-nowrap text-muted hover:text-accent'
                >
                  cardanoscan ↗
                </a>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
})

Dreps.displayName = Dreps.name
