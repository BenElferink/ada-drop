import { type ReactNode, forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import api from '@/utils/api'
import { Badge, Button, Checkbox, IconButton, Spinner, SummaryRow, Toggle } from '@/ui'
import { Disclosure, ErrorNote, Hint, LabeledInput, Loading, PlusIcon, StepHeading, TrashIcon } from '../components'
import { Summary } from '../summary-panel'
import { deepClone } from '@/functions/deepClone'
import { getTokenName } from '@/functions'
import { INIT_POLICY_SETTINGS, INIT_RANK_POINTS, INIT_TRAIT_POINTS, INIT_WHALE_POINTS } from '@/constants'
import type { FormRef, PolicyKind, PolicySettings, TokenSelectionSettings } from '@/@types'
import {
  hasPointsOn,
  isPolicyIdShaped,
  isRankRowComplete,
  isTraitRowComplete,
  isWhaleRowComplete,
  kindOfTokens,
  pointsPlacement,
  pointsRowsOnToggle,
  withoutPointsRow,
  toPolicySettings,
  weightVisibility,
} from '../helpers/policy-settings'

type Data = PolicySettings
type Policy = Data['policies'][number]

interface PoliciesProps {
  /** The whole airdrop settings; the token only names the points' unit. */
  defaultData: Data & Partial<TokenSelectionSettings>
}

/** What each policy turned out to hold, shown under its ID. */
const KIND_BADGES: Record<Exclude<PolicyKind, 'unknown'>, string> = {
  nft: 'NFT collection',
  token: 'Fungible token',
  mixed: 'NFTs and tokens',
}

const WEIGHT_HINT = 'The multiplier of this Policy ID (e.g. give Pass/Key/Card holders 2x more than PFP holders).'
const POINTS_HINT = 'Applies only to NFTs. Additional to the base weight!'

/** How long to wait after typing before looking a policy up. */
const LOOKUP_DELAY_MS = 500

const shortId = (id: string) => (id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id)

/** A number field's old rule: not a number or below 0 leaves the value as it was. */
const asPoints = (v: string): number | null => {
  const n = Number(v)
  return isNaN(n) || n < 0 ? null : n
}

type OptionsKey = 'traitOptions' | 'rankOptions' | 'whaleOptions'

interface Field<Row> {
  key: keyof Row
  label: string
  placeholder: string
  numeric?: boolean
  narrow?: boolean
}

interface PointsListProps<Row> {
  label: string
  description: ReactNode
  on: boolean
  disabled: boolean
  rows: Row[]
  fields: Field<Row>[]
  /** The whale rows' "Stackable" box. */
  stack?: { key: keyof Row; label: string; hint: string }
  isComplete: (row: Row) => boolean
  incompleteHint: string
  onToggle: (on: boolean) => void
  onChangeRow: (idx: number, key: keyof Row, value: unknown) => void
  onAddRow: () => void
  onRemoveRow: (idx: number) => void
}

/** One kind of bonus points: a switch, then rows of fields. Rows that aren't complete are kept but said to be ignored. */
function PointsList<Row extends object>({
  label,
  description,
  on,
  disabled,
  rows,
  fields,
  stack,
  isComplete,
  incompleteHint,
  onToggle,
  onChangeRow,
  onAddRow,
  onRemoveRow,
}: PointsListProps<Row>) {
  return (
    <div className='flex flex-col gap-3 rounded-[9px] border border-line bg-surface-2 px-3.5 py-3'>
      <div className='flex flex-wrap items-center gap-x-3 gap-y-1'>
        <div className='flex items-center gap-2'>
          <Toggle label={label} disabled={disabled} checked={on} onChange={(e) => onToggle(e.target.checked)} />
          <Hint text={POINTS_HINT} />
        </div>
        <span className={`text-xs text-muted ${disabled ? 'opacity-55' : ''}`}>{description}</span>
      </div>

      {on &&
        rows.map((row, rowIdx) => {
          const incomplete = !isComplete(row)

          return (
            <div key={`${label}-${rowIdx}-${rows.length}`} className='flex flex-col gap-1'>
              <div className='flex flex-wrap items-end gap-2'>
                {fields.map(({ key, label: fieldLabel, placeholder, numeric, narrow }) => (
                  <LabeledInput
                    key={String(key)}
                    label={fieldLabel}
                    wrapperClassName={narrow ? 'w-24' : 'min-w-24 flex-1'}
                    placeholder={placeholder}
                    required
                    inputMode={numeric ? 'decimal' : undefined}
                    value={(row[key] as string | number) || ''}
                    onChange={(e) => {
                      if (!numeric) return onChangeRow(rowIdx, key, e.target.value)
                      const n = asPoints(e.target.value)
                      if (n !== null) onChangeRow(rowIdx, key, n)
                    }}
                  />
                ))}

                {stack && (
                  <div className='flex h-[34px] items-center gap-1.5'>
                    <Checkbox label={stack.label} checked={!!row[stack.key]} onChange={(e) => onChangeRow(rowIdx, stack.key, e.target.checked)} />
                    <Hint text={stack.hint} />
                  </div>
                )}

                <IconButton aria-label='Remove row' variant='ghost' className='ml-auto' onClick={() => onRemoveRow(rowIdx)}>
                  <TrashIcon />
                </IconButton>
              </div>
              {incomplete && <span className='text-xs text-muted'>{incompleteHint}</span>}
            </div>
          )
        })}

      {on && (
        <Button size='sm' variant='ghost' className='self-start' leading={<PlusIcon />} onClick={onAddRow}>
          Add row
        </Button>
      )}
    </div>
  )
}

export const Policies = forwardRef<FormRef<Data>, PoliciesProps>(({ defaultData }, ref) => {
  const [isLoading, setIsLoading] = useState(false)
  const [errors, setErrors] = useState<{ [key: string]: string }>({ message: '' })
  const [notice, setNotice] = useState('')
  const [data, setData] = useState({
    ...deepClone(defaultData),
    policies: defaultData['policies'].length ? defaultData['policies'] : [deepClone(INIT_POLICY_SETTINGS)],
  })

  const nonEmpties = useMemo(() => data.policies.filter(({ policyId }) => !!policyId), [data.policies])
  const unit = defaultData.tokenName ? getTokenName(defaultData.tokenName) : 'tokens'

  // Each policy is looked up once while typing, to show the fields its holders can earn by (see `pointsPlacement`).
  const [kinds, setKinds] = useState<Record<string, PolicyKind | 'checking'>>({})
  // the latest answers, ahead of the render that shows them (see `validate`)
  const latestKinds = useRef<Record<string, PolicyKind | 'checking'>>({})
  const lookedUp = useRef(new Set<string>())
  const [openPoints, setOpenPoints] = useState<Record<number, boolean>>({})

  const setKind = (id: string, kind: PolicyKind | 'checking') => {
    latestKinds.current = { ...latestKinds.current, [id]: kind }
    setKinds((prev) => ({ ...prev, [id]: kind }))
  }

  const kindIn =
    (from: Record<string, PolicyKind | 'checking'>) =>
    (policyId: string): PolicyKind => {
      const k = from[policyId]
      return !k || k === 'checking' ? 'unknown' : k
    }
  const kindOf = kindIn(kinds)
  const shownWeights = weightVisibility(data.policies, kindOf)

  useEffect(() => {
    const ids = data.policies.map(({ policyId }) => policyId).filter((id) => isPolicyIdShaped(id) && !lookedUp.current.has(id))
    if (!ids.length) return

    const timer = setTimeout(() => {
      for (const id of ids) {
        if (lookedUp.current.has(id)) continue
        lookedUp.current.add(id)
        setKind(id, 'checking')

        api.policy
          .getData(id)
          .then(({ tokens }) => setKind(id, kindOfTokens(tokens)))
          .catch(() => {
            // unknown shows every field; the next edit tries again, and Next still verifies the ID
            lookedUp.current.delete(id)
            setKind(id, 'unknown')
          })
      }
    }, LOOKUP_DELAY_MS)

    return () => clearTimeout(timer)
  }, [data.policies])

  useImperativeHandle(ref, () => ({
    getData: () => ({
      ...data,
      policies: toPolicySettings(data.policies, kindOf),
    }),
    validate: async () => {
      if (!nonEmpties.length) {
        setErrors({ message: 'Missing required fields' })
        return false
      }

      setIsLoading(true)
      setNotice('')

      let isOk = true
      for await (const { policyId } of nonEmpties) {
        try {
          await api.policy.getData(policyId)
          setErrors((prev) => ({ ...prev, [policyId]: '' }))
        } catch (error) {
          console.error(error)
          isOk = false
          setErrors((prev) => ({ ...prev, message: 'Invalid Policy IDs', [policyId]: 'Invalid Policy ID' }))
        }
      }

      setIsLoading(false)
      if (!isOk) return false

      // A lookup that answered while verifying can hide or show a Weight the creator hasn't seen yet: show it first.
      const shownNow = weightVisibility(data.policies, kindIn(latestKinds.current))
      if (shownNow.some((shown, idx) => shown !== shownWeights[idx])) {
        setNotice('Policy details just loaded: check the fields, then press Next again.')
        return false
      }

      return true
    },
  }))

  /** Changes one policy, as every field of the old step did: a deep copy with that policy's fields replaced. */
  const updatePolicy = (policyIdx: number, change: (policy: Policy) => Partial<Policy>) =>
    setData((prev) => {
      const payload = deepClone(prev)
      payload.policies[policyIdx] = { ...payload.policies[policyIdx], ...change(payload.policies[policyIdx]) }
      return payload
    })

  /** The add / remove / edit rules shared by the three kinds of points rows. */
  const rowsOf = <K extends OptionsKey>(policyIdx: number, key: K, init: NonNullable<Policy[K]>[number]) => ({
    onChangeRow: (rowIdx: number, field: PropertyKey, value: unknown) =>
      updatePolicy(policyIdx, (p) => {
        const arr = deepClone((p[key] || []) as object[]) as Record<PropertyKey, unknown>[]
        arr[rowIdx][field] = value
        return { [key]: arr } as Partial<Policy>
      }),
    onAddRow: () =>
      setData((prev) => {
        const payload = deepClone<PolicySettings>(prev)
        ;(payload.policies[policyIdx][key] as object[] | undefined)?.push(deepClone(init))
        return payload
      }),
    onRemoveRow: (rowIdx: number) => updatePolicy(policyIdx, (p) => ({ [key]: withoutPointsRow((p[key] || []) as object[], rowIdx, init) }) as Partial<Policy>),
  })

  if (isLoading) {
    return <Loading label='Verifying Data...' />
  }

  return (
    <>
      <StepHeading
        title='Policy IDs'
        description='Enter the Policy IDs of the NFTs or tokens whose holders receive the airdrop. Each holder gets a share by how much they hold; NFT collections can also earn bonus points.'
      />
      {!!errors.message && <ErrorNote message={errors.message} />}
      {!!notice && <ErrorNote message={notice} />}

      {data.policies?.map((policy, policyIdx) => {
        const { policyId, weight, withTraits, traitOptions, withRanks, rankOptions, withWhales, whaleOptions } = policy
        const kind = kindOf(policyId)
        const looksWrong = !!policyId && !isPolicyIdShaped(policyId)

        return (
          <div
            key={`policy-${policyIdx}-${data.policies.length}`}
            className='flex w-full flex-col gap-4 rounded-[10px] border border-line p-4'
            // Enter on the "NFT points" toggle opens it, instead of reaching the modal's "Next" key handler
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.target as HTMLElement).hasAttribute('aria-expanded')) e.stopPropagation()
            }}
          >
            <div className='flex items-center gap-2'>
              <span className='text-2xs tracking-[0.06em] text-muted uppercase'>Policy {policyIdx + 1}</span>
              {kinds[policyId] === 'checking' ? (
                <span className='flex items-center gap-1.5 text-xs text-muted'>
                  <Spinner className='text-accent' /> Checking what this policy holds...
                </span>
              ) : kind !== 'unknown' ? (
                <Badge tone='accent'>{KIND_BADGES[kind]}</Badge>
              ) : null}
              <span className='flex-1' />
              <IconButton
                aria-label='Remove Policy ID'
                variant='ghost'
                onClick={() => {
                  setData((prev) => {
                    const payload = deepClone(prev)
                    if (data.policies.length > 1) payload.policies.splice(policyIdx, 1)
                    else payload.policies[0] = deepClone(INIT_POLICY_SETTINGS)
                    return payload
                  })
                  setOpenPoints({})
                }}
              >
                <TrashIcon />
              </IconButton>
            </div>

            <div className='-mt-2 flex flex-wrap items-start gap-3'>
              <div className='flex min-w-56 flex-1 flex-col gap-1'>
                <LabeledInput
                  label='Policy ID'
                  required
                  mono
                  placeholder='56 characters, 0-9 and a-f'
                  error={errors[policyId] || errors.message}
                  value={policyId}
                  onChange={(e) => {
                    const v = e.target.value
                    updatePolicy(policyIdx, () => ({ policyId: v }))
                    setErrors((prev) => ({ ...prev, message: '' }))
                  }}
                />
                {looksWrong && !errors[policyId] && !errors.message && (
                  <span className='text-xs text-warn'>A policy ID is 56 characters of 0-9 and a-f ({policyId.length} typed).</span>
                )}
              </div>

              {shownWeights[policyIdx] && (
                <LabeledInput
                  label='Weight'
                  wrapperClassName='w-24'
                  hint={WEIGHT_HINT}
                  required
                  inputMode='decimal'
                  disabled={!policyId}
                  value={weight}
                  onChange={(e) => {
                    const n = asPoints(e.target.value)
                    if (n !== null) updatePolicy(policyIdx, () => ({ weight: n }))
                  }}
                />
              )}
            </div>

            {shownWeights[policyIdx] && weight === 0 && !!policyId && (
              <span className='-mt-2 text-xs text-muted'>Weight 0: these holders get no base share, only the bonus points below.</span>
            )}

            <Disclosure
              collapsible={pointsPlacement(kind) === 'collapsed'}
              label='NFT points (traits, ranks, whales)'
              // points that are on are never hidden
              open={!!openPoints[policyIdx] || hasPointsOn(data.policies[policyIdx])}
              onToggle={() => {
                if (!hasPointsOn(data.policies[policyIdx])) setOpenPoints((prev) => ({ ...prev, [policyIdx]: !prev[policyIdx] }))
              }}
            >
              <div className='flex flex-col gap-2.5'>
                {pointsPlacement(kind) === 'open' && (
                  <span className='text-xs text-muted'>
                    Bonus points (optional), in {unit}, paid on top of the share: trait and rank points per NFT held, whale points per holder.
                  </span>
                )}

                <PointsList
                  label='Trait Points'
                  description='For NFTs with a given trait.'
                  on={!!withTraits}
                  disabled={!policyId}
                  rows={traitOptions || []}
                  fields={[
                    { key: 'category', label: 'Category', placeholder: 'e.g. Eyewear' },
                    { key: 'trait', label: 'Value', placeholder: 'e.g. 3D Glasses' },
                    { key: 'amount', label: 'Points', placeholder: 'e.g. 5', numeric: true, narrow: true },
                  ]}
                  isComplete={isTraitRowComplete}
                  incompleteHint='Ignored until Category, Value and Points are filled.'
                  onToggle={(bool) => updatePolicy(policyIdx, () => ({ withTraits: bool, traitOptions: pointsRowsOnToggle(bool, INIT_TRAIT_POINTS) }))}
                  {...rowsOf(policyIdx, 'traitOptions', INIT_TRAIT_POINTS)}
                />

                <PointsList
                  label='Rank Points'
                  description={
                    <span className='inline-flex items-center gap-1.5'>
                      For NFTs within a rarity rank range, from
                      <Image src='/assets/cnfttools.png' alt='' width={12} height={12} priority unoptimized />
                      <Link href='https://cnft.tools' target='_blank' rel='noopener noreferrer'>
                        <span className='text-fg underline'>cnft.tools</span>
                      </Link>
                    </span>
                  }
                  on={!!withRanks}
                  disabled={!policyId}
                  rows={rankOptions || []}
                  fields={[
                    { key: 'minRange', label: 'Min. Range', placeholder: 'e.g. 1', numeric: true },
                    { key: 'maxRange', label: 'Max. Range', placeholder: 'e.g. 1000', numeric: true },
                    { key: 'amount', label: 'Points', placeholder: 'e.g. 5', numeric: true, narrow: true },
                  ]}
                  isComplete={isRankRowComplete}
                  incompleteHint='Ignored until Min. Range (from 1), Max. Range and Points are filled.'
                  onToggle={(bool) => updatePolicy(policyIdx, () => ({ withRanks: bool, rankOptions: pointsRowsOnToggle(bool, INIT_RANK_POINTS) }))}
                  {...rowsOf(policyIdx, 'rankOptions', INIT_RANK_POINTS)}
                />

                <PointsList
                  label='Whale Points'
                  description='For holders of many NFTs.'
                  on={!!withWhales}
                  disabled={!policyId}
                  rows={whaleOptions || []}
                  fields={[
                    { key: 'groupSize', label: 'Group Size', placeholder: 'e.g. 50+', numeric: true },
                    { key: 'amount', label: 'Points', placeholder: 'e.g. 5', numeric: true },
                  ]}
                  stack={{
                    key: 'shouldStack',
                    label: 'Stackable',
                    hint: 'Off: a holder gets the points of the largest group size they reach, once. On: the points for every full group they hold.',
                  }}
                  isComplete={isWhaleRowComplete}
                  incompleteHint='Ignored until Group Size and Points are filled.'
                  onToggle={(bool) => updatePolicy(policyIdx, () => ({ withWhales: bool, whaleOptions: pointsRowsOnToggle(bool, INIT_WHALE_POINTS) }))}
                  {...rowsOf(policyIdx, 'whaleOptions', INIT_WHALE_POINTS)}
                />
              </div>
            </Disclosure>
          </div>
        )
      })}

      <Button
        className='self-start'
        leading={<PlusIcon />}
        disabled={!nonEmpties.length}
        onClick={() =>
          setData((prev) => {
            const payload = deepClone<PolicySettings>(prev)
            payload.policies.push(deepClone(INIT_POLICY_SETTINGS))
            return payload
          })
        }
      >
        Add another Policy ID
      </Button>

      {!!nonEmpties.length && (
        <Summary>
          <span className='text-2xs tracking-[0.06em] text-muted uppercase'>Summary</span>
          {data.policies.map((p, idx) => {
            if (!p.policyId) return null
            const k = kindOf(p.policyId)
            const points = [
              p.withTraits && `${(p.traitOptions || []).filter(isTraitRowComplete).length} trait`,
              p.withRanks && `${(p.rankOptions || []).filter(isRankRowComplete).length} rank`,
              p.withWhales && `${(p.whaleOptions || []).filter(isWhaleRowComplete).length} whale`,
            ].filter(Boolean)

            return (
              <div key={idx} className='flex flex-col gap-1.5 border-b border-dashed border-line pb-3'>
                <span className='font-mono text-xs' title={p.policyId}>
                  {shortId(p.policyId)}
                </span>
                <span className='text-xs text-muted'>
                  {k === 'unknown' ? 'Not checked yet' : KIND_BADGES[k]}
                  {shownWeights[idx] && ` · weight ${p.weight}`}
                  {!!points.length && ` · ${points.join(', ')} rows`}
                </span>
              </div>
            )
          })}
          <SummaryRow label='Policies' value={nonEmpties.length} />
          <span className='flex-1' />
          <div className='rounded-[9px] border border-line bg-surface px-3 py-2.5 text-xs leading-normal text-muted'>
            Holders share the amount by how much they hold{nonEmpties.length > 1 ? ', times each policy’s weight' : ''}. Bonus points are paid on top.
          </div>
        </Summary>
      )}
    </>
  )
})

Policies.displayName = Policies.name
