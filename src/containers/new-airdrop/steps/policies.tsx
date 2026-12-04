import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import api from '@/utils/api'
import { Badge, Button, Checkbox, IconButton, Spinner, Toggle } from '@/ui'
import { Disclosure, ErrorNote, Hint, LabeledInput, Loading, PlusIcon, StepHeading, TrashIcon } from '../components'
import { deepClone } from '@/functions/deepClone'
import { INIT_POLICY_SETTINGS, INIT_RANK_POINTS, INIT_TRAIT_POINTS, INIT_WHALE_POINTS } from '@/constants'
import type { FormRef, PolicyKind, PolicyRankOptions, PolicySettings, PolicyTraitOptions, PolicyWhaleOptions } from '@/@types'
import { hasPointsOn, isPolicyIdShaped, kindOfTokens, pointsPlacement, toPolicySettings, weightVisibility } from '../helpers/policy-settings'

type Data = PolicySettings

interface PoliciesProps {
  defaultData: Data
}

/** What each policy turned out to hold, shown under its ID. */
const KIND_BADGES: Record<Exclude<PolicyKind, 'unknown'>, string> = {
  nft: 'NFT collection',
  token: 'Fungible token',
  mixed: 'NFTs and tokens',
}

const WEIGHT_HINT = 'The multiplier of this Policy ID (e.g. give Pass/Key/Card holders 2x more than PFP holders).'

/** How long to wait after typing before looking a policy up. */
const LOOKUP_DELAY_MS = 500

export const Policies = forwardRef<FormRef<Data>, PoliciesProps>(({ defaultData }, ref) => {
  const [isLoading, setIsLoading] = useState(false)
  const [errors, setErrors] = useState<{ [key: string]: string }>({ message: '' })
  const [notice, setNotice] = useState('')
  const [data, setData] = useState({
    ...deepClone(defaultData),
    policies: defaultData['policies'].length ? defaultData['policies'] : [deepClone(INIT_POLICY_SETTINGS)],
  })

  const nonEmpties = useMemo(() => data.policies.filter(({ policyId }) => !!policyId), [data.policies])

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
      // setErrors({ message: '' })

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

  if (isLoading) {
    return <Loading label='Verifying Data...' />
  }

  return (
    <>
      <StepHeading
        title='Policy IDs'
        description='Enter the Policy IDs of the NFTs or tokens you wish to airdrop to their holders. NFT collections can also earn trait, rank and whale points.'
      />
      {!!errors.message && <ErrorNote message={errors.message} />}
      {!!notice && <ErrorNote message={notice} />}

      {data.policies?.map(({ policyId, weight, withTraits, traitOptions, withRanks, rankOptions, withWhales, whaleOptions }, policyIdx) => (
        <div
          key={`policy-${policyIdx}-${data.policies.length}`}
          className='flex w-full flex-col gap-4 rounded-[10px] border border-line p-4'
          // Enter on the "NFT points" toggle opens it, instead of reaching the modal's "Next" key handler
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.target as HTMLElement).hasAttribute('aria-expanded')) e.stopPropagation()
          }}
        >
          <div className='flex flex-wrap items-start gap-3'>
            <LabeledInput
              label='Policy ID'
              required
              mono
              wrapperClassName='min-w-56 flex-1'
              error={errors[policyId] || errors.message}
              value={policyId}
              onChange={(e) => {
                const v = e.target.value

                setData((prev) => {
                  const payload = deepClone(prev)
                  payload.policies[policyIdx] = {
                    ...payload.policies[policyIdx],
                    policyId: v,
                  }
                  return payload
                })
                setErrors((prev) => ({ ...prev, message: '' }))
              }}
            />

            {shownWeights[policyIdx] && (
              <LabeledInput
                label='Weight'
                wrapperClassName='w-24'
                hint={WEIGHT_HINT}
                required
                disabled={!policyId}
                value={weight}
                onChange={(e) => {
                  const v = e.target.value
                  const n = Number(v)
                  if (isNaN(n) || n < 0) return

                  setData((prev) => {
                    const payload: PolicySettings = deepClone(prev)
                    payload.policies[policyIdx] = {
                      ...payload.policies[policyIdx],
                      weight: n,
                    }
                    return payload
                  })
                }}
              />
            )}

            <IconButton
              aria-label='Remove Policy ID'
              variant='ghost'
              className='mt-[22px]'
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

          {kinds[policyId] === 'checking' ? (
            <span className='-mt-2 flex items-center gap-1.5 text-xs text-muted'>
              <Spinner className='text-accent' /> Checking what this policy holds...
            </span>
          ) : kindOf(policyId) !== 'unknown' ? (
            <span className='-mt-2'>
              <Badge tone='accent'>{KIND_BADGES[kindOf(policyId) as Exclude<PolicyKind, 'unknown'>]}</Badge>
            </span>
          ) : null}

          <Disclosure
            collapsible={pointsPlacement(kindOf(policyId)) === 'collapsed'}
            label='NFT points (traits, ranks, whales)'
            // points that are on are never hidden
            open={!!openPoints[policyIdx] || hasPointsOn(data.policies[policyIdx])}
            onToggle={() => {
              if (!hasPointsOn(data.policies[policyIdx])) setOpenPoints((prev) => ({ ...prev, [policyIdx]: !prev[policyIdx] }))
            }}
          >
            <div className='flex flex-col gap-4'>
              <div className='flex flex-col gap-3'>
                <div className='flex items-center gap-2'>
                  <Toggle
                    label='Trait Points'
                    disabled={!policyId}
                    checked={!!withTraits}
                    onChange={(e) => {
                      const bool = e.target.checked
                      setData((prev) => {
                        const payload = deepClone(prev)
                        payload.policies[policyIdx] = {
                          ...payload.policies[policyIdx],
                          withTraits: bool,
                          traitOptions: bool ? [deepClone(INIT_TRAIT_POINTS)] : [],
                        }
                        return payload
                      })
                    }}
                  />
                  <Hint text='Applies only to NFTs. Additional to the base weight!' />
                </div>

                {withTraits &&
                  traitOptions?.map(({ category, trait, amount }, rewardingTraitsIdx) => (
                    <div
                      key={`policy-${policyIdx}-${data.policies.length}-trait-${rewardingTraitsIdx}-${traitOptions.length}`}
                      className='flex flex-wrap items-end gap-2'
                    >
                      <LabeledInput
                        label='Category'
                        wrapperClassName='min-w-24 flex-1'
                        placeholder='e.g. Eyewear'
                        required
                        disabled={!withTraits}
                        value={category || ''}
                        onChange={(e) => {
                          const v = e.target.value

                          setData((prev) => {
                            const payload = deepClone<PolicySettings>(prev)
                            const arr = deepClone<PolicyTraitOptions[]>(payload.policies[policyIdx].traitOptions || [])

                            arr[rewardingTraitsIdx].category = v
                            payload.policies[policyIdx] = {
                              ...payload.policies[policyIdx],
                              traitOptions: arr,
                            }

                            return payload
                          })
                        }}
                      />

                      <LabeledInput
                        label='Value'
                        wrapperClassName='min-w-24 flex-1'
                        placeholder='e.g. 3D Glasses'
                        required
                        disabled={!withTraits}
                        value={trait || ''}
                        onChange={(e) => {
                          const v = e.target.value

                          setData((prev) => {
                            const payload: PolicySettings = deepClone(prev)
                            const arr = deepClone<PolicyTraitOptions[]>(payload.policies[policyIdx].traitOptions || [])

                            arr[rewardingTraitsIdx].trait = v
                            payload.policies[policyIdx] = {
                              ...payload.policies[policyIdx],
                              traitOptions: arr,
                            }

                            return payload
                          })
                        }}
                      />

                      <LabeledInput
                        label='Points'
                        wrapperClassName='w-24'
                        placeholder='e.g. 5'
                        required
                        disabled={!withTraits}
                        value={amount || ''}
                        onChange={(e) => {
                          const v = e.target.value
                          const n = Number(v)
                          if (isNaN(n) || n < 0) return

                          setData((prev) => {
                            const payload: PolicySettings = deepClone(prev)
                            const arr = deepClone<PolicyTraitOptions[]>(payload.policies[policyIdx].traitOptions || [])

                            arr[rewardingTraitsIdx].amount = n
                            payload.policies[policyIdx] = {
                              ...payload.policies[policyIdx],
                              traitOptions: arr,
                            }

                            return payload
                          })
                        }}
                      />

                      <div>
                        <IconButton
                          aria-label='Add row'
                          variant='ghost'
                          onClick={() =>
                            setData((prev) => {
                              const payload = deepClone<PolicySettings>(prev)
                              payload.policies[policyIdx].traitOptions?.push(deepClone(INIT_TRAIT_POINTS))
                              return payload
                            })
                          }
                        >
                          <PlusIcon />
                        </IconButton>
                      </div>

                      <div>
                        <IconButton
                          aria-label='Remove row'
                          variant='ghost'
                          onClick={() => {
                            setData((prev) => {
                              const payload = deepClone(prev)
                              const arr = deepClone<PolicyTraitOptions[]>(payload.policies[policyIdx].traitOptions || [])

                              if (arr.length > 1) {
                                arr.splice(rewardingTraitsIdx, 1)
                                payload.policies[policyIdx] = {
                                  ...payload.policies[policyIdx],
                                  traitOptions: arr,
                                }
                              } else {
                                payload.policies[policyIdx] = {
                                  ...payload.policies[policyIdx],
                                  traitOptions: [deepClone(INIT_TRAIT_POINTS)],
                                }
                              }
                              return payload
                            })
                          }}
                        >
                          <TrashIcon />
                        </IconButton>
                      </div>
                    </div>
                  ))}
              </div>

              <div className='flex flex-col gap-3'>
                <div className='flex flex-col gap-1'>
                  <div className='flex items-center gap-2'>
                    <Toggle
                      label='Rank Points'
                      disabled={!policyId}
                      checked={!!withRanks}
                      onChange={(e) => {
                        const bool = e.target.checked
                        setData((prev) => {
                          const payload = deepClone(prev)
                          payload.policies[policyIdx] = {
                            ...payload.policies[policyIdx],
                            withRanks: bool,
                            rankOptions: bool ? [deepClone(INIT_RANK_POINTS)] : [],
                          }
                          return payload
                        })
                      }}
                    />
                    <Hint text='Applies only to NFTs. Additional to the base weight!' />
                  </div>

                  <div className={`flex items-center gap-1.5 text-xs text-muted ${!policyId ? 'opacity-55' : ''}`}>
                    <span>Ranks are obtained from</span>
                    <Image src='/assets/cnfttools.png' alt='' width={12} height={12} priority unoptimized />
                    <Link href='https://cnft.tools' target='_blank' rel='noopener noreferrer'>
                      <span className='text-fg underline'>cnft.tools</span>
                    </Link>
                  </div>
                </div>

                {withRanks &&
                  rankOptions?.map(({ minRange, maxRange, amount }, rewardingRanksIdx) => (
                    <div
                      key={`policy-${policyIdx}-${data.policies.length}-rank-${rewardingRanksIdx}-${rankOptions.length}`}
                      className='flex flex-wrap items-end gap-2'
                    >
                      <LabeledInput
                        label='Min. Range'
                        wrapperClassName='min-w-24 flex-1'
                        placeholder='e.g. 1'
                        required
                        disabled={!withRanks}
                        value={minRange || ''}
                        onChange={(e) => {
                          const v = e.target.value
                          const n = Number(v)
                          if (isNaN(n) || n < 0) return

                          setData((prev) => {
                            const payload = deepClone<PolicySettings>(prev)
                            const arr = deepClone<PolicyRankOptions[]>(prev.policies[policyIdx].rankOptions || [])

                            arr[rewardingRanksIdx].minRange = n
                            payload.policies[policyIdx] = {
                              ...payload.policies[policyIdx],
                              rankOptions: arr,
                            }

                            return payload
                          })
                        }}
                      />

                      <LabeledInput
                        label='Max. Range'
                        wrapperClassName='min-w-24 flex-1'
                        placeholder='e.g. 1000'
                        required
                        disabled={!withRanks}
                        value={maxRange || ''}
                        onChange={(e) => {
                          const v = e.target.value
                          const n = Number(v)
                          if (isNaN(n) || n < 0) return

                          setData((prev) => {
                            const payload = deepClone<PolicySettings>(prev)
                            const arr = deepClone<PolicyRankOptions[]>(prev.policies[policyIdx].rankOptions || [])

                            arr[rewardingRanksIdx].maxRange = n
                            payload.policies[policyIdx] = {
                              ...payload.policies[policyIdx],
                              rankOptions: arr,
                            }

                            return payload
                          })
                        }}
                      />

                      <LabeledInput
                        label='Points'
                        wrapperClassName='w-24'
                        placeholder='e.g. 5'
                        required
                        disabled={!withRanks}
                        value={amount || ''}
                        onChange={(e) => {
                          const v = e.target.value
                          const n = Number(v)
                          if (isNaN(n) || n < 0) return

                          setData((prev) => {
                            const payload = deepClone<PolicySettings>(prev)
                            const arr = deepClone<PolicyRankOptions[]>(prev.policies[policyIdx].rankOptions || [])

                            arr[rewardingRanksIdx].amount = n
                            payload.policies[policyIdx] = {
                              ...payload.policies[policyIdx],
                              rankOptions: arr,
                            }

                            return payload
                          })
                        }}
                      />

                      <div>
                        <IconButton
                          aria-label='Add row'
                          variant='ghost'
                          onClick={() =>
                            setData((prev) => {
                              const payload = deepClone<PolicySettings>(prev)
                              payload.policies[policyIdx].rankOptions?.push(deepClone(INIT_RANK_POINTS))
                              return payload
                            })
                          }
                        >
                          <PlusIcon />
                        </IconButton>
                      </div>

                      <div>
                        <IconButton
                          aria-label='Remove row'
                          variant='ghost'
                          onClick={() => {
                            setData((prev) => {
                              const payload = deepClone(prev)
                              const arr = deepClone<PolicyRankOptions[]>(prev.policies[policyIdx].rankOptions || [])

                              if (arr.length > 1) {
                                arr.splice(rewardingRanksIdx, 1)
                                payload.policies[policyIdx] = {
                                  ...payload.policies[policyIdx],
                                  rankOptions: arr,
                                }
                              } else {
                                payload.policies[policyIdx] = {
                                  ...payload.policies[policyIdx],
                                  rankOptions: [deepClone(INIT_RANK_POINTS)],
                                }
                              }
                              return payload
                            })
                          }}
                        >
                          <TrashIcon />
                        </IconButton>
                      </div>
                    </div>
                  ))}
              </div>

              <div className='flex flex-col gap-3'>
                <div className='flex items-center gap-2'>
                  <Toggle
                    label='Whale Points'
                    disabled={!policyId}
                    checked={!!withWhales}
                    onChange={(e) => {
                      const bool = e.target.checked
                      setData((prev) => {
                        const payload = deepClone(prev)
                        payload.policies[policyIdx] = {
                          ...payload.policies[policyIdx],
                          withWhales: bool,
                          whaleOptions: bool ? [deepClone(INIT_WHALE_POINTS)] : [],
                        }
                        return payload
                      })
                    }}
                  />
                  <Hint text='Applies only to NFTs. Additional to the base weight!' />
                </div>

                {withWhales &&
                  whaleOptions?.map(({ shouldStack, groupSize, amount }, rewardingWhalesIdx) => (
                    <div
                      key={`policy-${policyIdx}-${data.policies.length}-whale-${rewardingWhalesIdx}-${whaleOptions.length}`}
                      className='flex flex-wrap items-end gap-2'
                    >
                      <LabeledInput
                        label='Group Size'
                        placeholder='e.g. 50+'
                        required
                        disabled={!withWhales}
                        value={groupSize || ''}
                        onChange={(e) => {
                          const v = e.target.value
                          const n = Number(v)
                          if (isNaN(n) || n < 0) return

                          setData((prev) => {
                            const payload = deepClone<PolicySettings>(prev)
                            const arr = deepClone<PolicyWhaleOptions[]>(prev.policies[policyIdx].whaleOptions || [])

                            arr[rewardingWhalesIdx].groupSize = n
                            payload.policies[policyIdx] = {
                              ...payload.policies[policyIdx],
                              whaleOptions: arr,
                            }

                            return payload
                          })
                        }}
                        wrapperClassName='min-w-24 flex-1'
                      />

                      <LabeledInput
                        label='Points'
                        placeholder='e.g. 5'
                        required
                        disabled={!withWhales}
                        value={amount || ''}
                        onChange={(e) => {
                          const v = e.target.value
                          const n = Number(v)
                          if (isNaN(n) || n < 0) return

                          setData((prev) => {
                            const payload = deepClone<PolicySettings>(prev)
                            const arr = deepClone<PolicyWhaleOptions[]>(prev.policies[policyIdx].whaleOptions || [])

                            arr[rewardingWhalesIdx].amount = n
                            payload.policies[policyIdx] = {
                              ...payload.policies[policyIdx],
                              whaleOptions: arr,
                            }

                            return payload
                          })
                        }}
                        wrapperClassName='min-w-24 flex-1'
                      />

                      <div className='flex h-[34px] items-center'>
                        <Checkbox
                          label='Stackable'
                          disabled={!withWhales}
                          checked={!!shouldStack}
                          onChange={(e) => {
                            const bool = e.target.checked
                            setData((prev) => {
                              const payload = deepClone<PolicySettings>(prev)
                              const arr = deepClone<PolicyWhaleOptions[]>(prev.policies[policyIdx].whaleOptions || [])

                              arr[rewardingWhalesIdx].shouldStack = bool
                              payload.policies[policyIdx] = {
                                ...payload.policies[policyIdx],
                                whaleOptions: arr,
                              }

                              return payload
                            })
                          }}
                        />
                      </div>

                      <div className='ml-auto'>
                        <IconButton
                          aria-label='Add row'
                          variant='ghost'
                          onClick={() =>
                            setData((prev) => {
                              const payload = deepClone<PolicySettings>(prev)
                              payload.policies[policyIdx].whaleOptions?.push(deepClone(INIT_WHALE_POINTS))
                              return payload
                            })
                          }
                        >
                          <PlusIcon />
                        </IconButton>
                      </div>

                      <div>
                        <IconButton
                          aria-label='Remove row'
                          variant='ghost'
                          onClick={() => {
                            setData((prev) => {
                              const payload = deepClone(prev)
                              const arr = deepClone<PolicyWhaleOptions[]>(payload.policies[policyIdx].whaleOptions || [])

                              if (arr.length > 1) {
                                arr.splice(rewardingWhalesIdx, 1)
                                payload.policies[policyIdx] = {
                                  ...payload.policies[policyIdx],
                                  whaleOptions: arr,
                                }
                              } else {
                                payload.policies[policyIdx] = {
                                  ...payload.policies[policyIdx],
                                  whaleOptions: [deepClone(INIT_WHALE_POINTS)],
                                }
                              }
                              return payload
                            })
                          }}
                        >
                          <TrashIcon />
                        </IconButton>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          </Disclosure>
        </div>
      ))}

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
    </>
  )
})

Policies.displayName = Policies.name
