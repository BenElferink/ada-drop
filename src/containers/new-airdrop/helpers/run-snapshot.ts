import { type Dispatch, type SetStateAction } from 'react'
import api from '@/utils/api'
import cswap from '@/utils/cswap'
import { ADA, CHAIN_API_CONCURRENCY } from '@/constants'
import { ApiRequestError, chunk, eachLimit, formatTokenAmountFromChain, isCip68ReferenceToken } from '@/functions'
import { toBaseUnits } from './base-units'
import { includesLpFarmers } from './known-setup'
import type {
  AirdropSettings,
  Delegator,
  PayoutRecipient,
  PolicyId,
  PolicyHolders,
  PolicyInfo,
  PopulatedToken,
  RankedToken,
  SnapshotHolder,
  SnapshotProgressCounts,
  StakeKey,
  TokenOwners,
} from '@/@types'

/** DRep delegator pages fetched side by side (each one is a full scan on the chain API). */
export const DREP_PAGES_AT_ONCE = 4

// !! must handle catch outside
export const runSnapshot = async (
  stakeKey: StakeKey,
  settings: AirdropSettings,
  setProgress: Dispatch<SetStateAction<SnapshotProgressCounts>>
): Promise<PayoutRecipient[]> => {
  if (!settings) return []

  const { tokenAmount, policies, stakePools, blacklistWallets, blacklistTokens } = settings
  const dreps = settings.dreps || []
  // the known wallet's LP farmers, only when its own setup was chosen on the Airdrop Method step (#187)
  const knownWallet = includesLpFarmers(stakeKey, settings)

  const holders: SnapshotHolder[] = []
  const holderIndexByStakeKey = new Map<StakeKey, number>()
  const findHolderIndex = (stakeKey: StakeKey) => holderIndexByStakeKey.get(stakeKey) ?? -1
  const pushHolder = (holder: SnapshotHolder) => {
    holderIndexByStakeKey.set(holder.stakeKey, holders.length)
    holders.push(holder)
  }
  const fetchedTokens: Record<string, PopulatedToken[]> = {}
  const fetchedRankedTokens: Record<string, PolicyInfo['tokens']> = {}
  const includedTokenCounts: Record<string, number> = {}

  if (knownWallet) {
    const pId = knownWallet.lpTokens.forPolicyId
    if (!includedTokenCounts[pId]) includedTokenCounts[pId] = 0

    const farmers = await cswap.getFarmers(knownWallet.lpTokens.cswap)

    // TODO: re-use this
    farmers.forEach(({ stakeAddress, walletAddress, tokensB }) => {
      const isBlacklisted = !!blacklistWallets.find((str) => str === stakeAddress)

      if (!isBlacklisted) {
        const humanAmount = Math.floor(tokensB)
        const holderItem = {
          tokenId: pId,
          isFungible: true,
          humanAmount,
        }

        const foundHolderIndex = findHolderIndex(stakeAddress)

        if (foundHolderIndex === -1) {
          pushHolder({
            stakeKey: stakeAddress,
            addresses: [walletAddress],
            assets: {
              [pId]: [holderItem],
            },
          })
        } else {
          if (!holders[foundHolderIndex].addresses.includes(walletAddress)) {
            holders[foundHolderIndex].addresses.push(walletAddress)
          }

          if (Array.isArray(holders[foundHolderIndex].assets[pId])) {
            holders[foundHolderIndex].assets[pId].push(holderItem)
          } else {
            holders[foundHolderIndex].assets[pId] = [holderItem]
          }
        }

        includedTokenCounts[pId] += humanAmount
      }
    })
  }

  /**
   * Adds a policy's holders from one server-side scan of the policy, which also works for collections
   * of hundreds of thousands of tokens. Gives totals per stake key, enough for plain and whale options;
   * traits and ranks need each token, so those policies list tokens one by one.
   * False when the server can't scan (no Kupo key): the caller lists tokens one by one instead.
   */
  const addHoldersFromPolicyScan = async (policyId: PolicyId): Promise<boolean> => {
    const excludeTokens = blacklistTokens.filter((tokenId) => tokenId.startsWith(policyId))
    let after: string | undefined
    let listed = 0

    for (;;) {
      let fetched: PolicyHolders
      try {
        fetched = await api.policy.getHolders(policyId, { after, excludeTokens })
      } catch (error) {
        // 501: the server can't scan this policy (no Kupo key, or not worth a scan); decided by status, never the body
        if (after === undefined && error instanceof ApiRequestError && error.status === 501) return false
        throw error
      }
      listed += fetched.holders.length

      setProgress((prev) => ({
        ...prev,
        token: { ...prev.token, current: fetched.tokenCount, max: fetched.tokenCount },
        holder: { ...prev.holder, current: listed, max: Math.max(listed, fetched.holderCount) },
      }))

      for (const { stakeKey, address, nfts, fungibleAmount } of fetched.holders) {
        if (blacklistWallets.find((str) => str === stakeKey)) continue

        const holderItems: SnapshotHolder['assets'][PolicyId] = []
        if (nfts) holderItems.push({ tokenId: policyId, isFungible: false, humanAmount: nfts })
        if (fungibleAmount || !nfts) holderItems.push({ tokenId: policyId, isFungible: true, humanAmount: fungibleAmount })

        const foundHolderIndex = findHolderIndex(stakeKey)
        if (foundHolderIndex === -1) {
          pushHolder({ stakeKey, addresses: [address], assets: { [policyId]: holderItems } })
        } else {
          const holder = holders[foundHolderIndex]
          if (!holder.addresses.includes(address)) holder.addresses.push(address)
          holder.assets[policyId] = [...(holder.assets[policyId] || []), ...holderItems]
        }

        includedTokenCounts[policyId] += nfts + fungibleAmount
      }

      // pages run in stake-key order; a cursor that doesn't move forward would never end
      if (!fetched.next || (after !== undefined && fetched.next <= after)) return true
      after = fetched.next
    }
  }

  for (let pIdx = 0; pIdx < policies.length; pIdx++) {
    const { policyId, withRanks, withTraits } = policies[pIdx]
    if (!includedTokenCounts[policyId]) includedTokenCounts[policyId] = 0

    setProgress((prev) => ({
      ...prev,
      policy: { ...prev.policy, current: pIdx, max: policies.length },
    }))

    if (!withRanks && !withTraits && (await addHoldersFromPolicyScan(policyId))) continue

    const { tokens: policyTokens } = await api.policy.getData(policyId, { allTokens: true, withRanks })

    if (withRanks) {
      if (fetchedRankedTokens[policyId]) {
        fetchedRankedTokens[policyId].push(...policyTokens)
      } else {
        fetchedRankedTokens[policyId] = policyTokens
      }
    }

    for (let tIdx = 0; tIdx < policyTokens.length; tIdx++) {
      const { tokenId, isFungible, tokenAmount } = policyTokens[tIdx]

      setProgress((prev) => ({
        ...prev,
        token: { ...prev.token, current: tIdx, max: policyTokens.length },
      }))

      // CIP-68 reference tokens carry metadata, not a share of the token
      if (tokenId !== policyId && !isCip68ReferenceToken(tokenId)) {
        // token not burned & token not blacklisted
        if (tokenAmount.onChain !== 0 && !blacklistTokens.find((str) => str === tokenId)) {
          const fetchedToken = await api.token.getData(tokenId)
          const tokenOwners: TokenOwners['owners'] = []
          // A paged holder list can repeat a row when its order shifts between pages (the Blockfrost API on
          // Demeter breaks ties differently per request); count each address once so no one is paid twice
          const seenOwnerAddresses = new Set<string>()

          for (let page = 1; true; page++) {
            const fetched = await api.token.getOwners(tokenId, { page })

            if (isFungible)
              setProgress((prev) => ({
                ...prev,
                holder: { ...prev.holder, current: 0, max: (prev.holder?.max || 0) + fetched.owners.length },
              }))
            else
              setProgress((prev) => ({
                ...prev,
                holder: { ...prev.holder, current: 0, max: 0 },
              }))

            if (!fetched.owners.length) break
            for (const owner of fetched.owners) {
              const ownerAddress = owner.addresses[0]?.address
              if (ownerAddress && seenOwnerAddresses.has(ownerAddress)) continue
              if (ownerAddress) seenOwnerAddresses.add(ownerAddress)
              tokenOwners.push(owner)
            }

            if (fetched.owners.length < 100) break
          }

          for (let oIdx = 0; oIdx < tokenOwners.length; oIdx++) {
            const { quantity, stakeKey, addresses } = tokenOwners[oIdx]
            const { address, isScript } = addresses[0]

            if (isFungible)
              setProgress((prev) => ({
                ...prev,
                holder: { ...prev.holder, current: oIdx, max: tokenOwners.length },
              }))

            const isOnCardano = address.indexOf('addr1') === 0
            const isBlacklisted = !!blacklistWallets.find((str) => str === stakeKey)

            if (isOnCardano && !!stakeKey && !isScript && !isBlacklisted) {
              if (fetchedTokens[policyId]) {
                fetchedTokens[policyId].push(fetchedToken)
              } else {
                fetchedTokens[policyId] = [fetchedToken]
              }

              // TODO: re-use this
              const humanAmount = formatTokenAmountFromChain(quantity, fetchedToken.tokenAmount.decimals)
              const holderItem = {
                tokenId,
                isFungible,
                humanAmount,
              }

              const foundHolderIndex = findHolderIndex(stakeKey)

              if (foundHolderIndex === -1) {
                pushHolder({
                  stakeKey,
                  addresses: [address],
                  assets: {
                    [policyId]: [holderItem],
                  },
                })
              } else {
                if (!holders[foundHolderIndex].addresses.includes(address)) {
                  holders[foundHolderIndex].addresses.push(address)
                }

                if (Array.isArray(holders[foundHolderIndex].assets[policyId])) {
                  holders[foundHolderIndex].assets[policyId].push(holderItem)
                } else {
                  holders[foundHolderIndex].assets[policyId] = [holderItem]
                }
              }

              includedTokenCounts[policyId] += humanAmount
            }
          }

          if (isFungible)
            setProgress((prev) => ({
              ...prev,
              holder: { ...prev.holder, current: tokenOwners.length, max: tokenOwners.length },
            }))
        }
      }
    }
    setProgress((prev) => ({
      ...prev,
      token: { ...prev.token, current: policyTokens.length, max: policyTokens.length },
    }))
  }
  setProgress((prev) => ({
    ...prev,
    policy: { ...prev.policy, current: policies.length, max: policies.length },
  }))

  const delegators: Delegator[] = []
  // A stake key delegates to one DRep and one pool, so a key listed twice (a page repeated by the chain API, or a
  // pool listed twice) is paid once, its stake counted once (#183)
  const seenDrepDelegators = new Set<StakeKey>()
  const seenPoolDelegators = new Set<StakeKey>()

  /**
   * Adds every delegator of each pool or DRep, page by page, with its payout address (the stake key's first
   * address). Zero-stake and blacklisted delegators are skipped. Pages are fetched `pagesAtOnce` side by side
   * and read in page order up to the first empty page; with 1 this is the plain one-page-at-a-time loop.
   */
  const addDelegators = async <Id extends string>({
    ids,
    progressKey,
    pagesAtOnce,
    fetchPage,
    seen,
  }: {
    ids: Id[]
    progressKey: 'pool' | 'drep'
    pagesAtOnce: number
    fetchPage: (id: Id, page: number) => Promise<Delegator[]>
    seen?: Set<StakeKey>
  }) => {
    for (let sIdx = 0; sIdx < ids.length; sIdx++) {
      const id = ids[sIdx]

      setProgress((prev) => ({
        ...prev,
        [progressKey]: { ...prev[progressKey], current: sIdx, max: ids.length },
      }))

      let continueLoop = true
      let allFetched: Delegator[] = []
      for (let page = 1; continueLoop; page += pagesAtOnce) {
        const wave = await Promise.all(Array.from({ length: pagesAtOnce }, (_, i) => fetchPage(id, page + i)))

        for (const fetched of wave) {
          setProgress((prev) => ({
            ...prev,
            delegator: { ...prev.delegator, current: prev.delegator?.current || 0, max: (prev.delegator?.max || 0) + fetched.length },
          }))

          allFetched.push(...fetched)
          if (!fetched.length) {
            continueLoop = false
            break
          }
        }
      }

      if (seen) {
        allFetched = allFetched.filter(({ stakeKey }) => !seen.has(stakeKey) && !!seen.add(stakeKey))
      }

      await eachLimit<typeof allFetched>(chunk<(typeof allFetched)[0]>(allFetched || [], 10), CHAIN_API_CONCURRENCY, async (items) => {
        for (let dIdx = 0; dIdx < items.length; dIdx++) {
          const { stakeKey, delegatedLovelaces } = items[dIdx]
          const isBlacklisted = !!blacklistWallets.find((str) => str === stakeKey)

          setProgress((prev) => ({
            ...prev,
            delegator: { ...prev.delegator, current: (prev.delegator?.current || 0) + 1, max: allFetched.length },
          }))

          if (!!delegatedLovelaces && !isBlacklisted) {
            const { addresses } = await api.wallet.getData(stakeKey)
            const { address, isScript } = addresses[0]

            // like holders: a script or off-Cardano payout address is not paid, and its stake stays out of the split (#183)
            if (address.indexOf('addr1') === 0 && !isScript) delegators.push({ stakeKey, address, delegatedLovelaces })
          }
        }
      })

      setProgress((prev) => ({
        ...prev,
        delegator: { ...prev.delegator, current: allFetched.length, max: allFetched.length },
      }))
    }

    setProgress((prev) => ({
      ...prev,
      [progressKey]: { ...prev[progressKey], current: ids.length, max: ids.length },
    }))
  }

  await addDelegators({
    ids: stakePools,
    progressKey: 'pool',
    pagesAtOnce: 1,
    fetchPage: async (poolId, page) => (await api.stakePool.getDelegators(poolId, { page })).delegators,
    seen: seenPoolDelegators,
  })

  await addDelegators({
    ids: dreps,
    progressKey: 'drep',
    // each page is a full scan on the chain API (~6 s at any depth), so fetch a few side by side
    pagesAtOnce: DREP_PAGES_AT_ONCE,
    fetchPage: async (drepId, page) => (await api.drep.getDelegators(drepId, { page })).delegators,
    seen: seenDrepDelegators,
  })

  let divider = 0

  if (policies.length) {
    Object.entries(includedTokenCounts).forEach(([policyId, count]) => {
      const policyWeight = policies.find((item) => item.policyId === policyId)?.weight || 0
      divider += count * policyWeight
    })
  } else if (stakePools.length || dreps.length) {
    // pool and DRep delegators alike: each one's share is its delegated stake
    for (const { delegatedLovelaces } of delegators) {
      divider += formatTokenAmountFromChain(delegatedLovelaces, ADA['DECIMALS'])
    }
  }

  let sharePerToken = tokenAmount?.onChain / divider
  if (sharePerToken == Infinity || sharePerToken == null || isNaN(sharePerToken)) sharePerToken = 0

  const payoutWallets = (
    policies.length
      ? holders.map(({ stakeKey, addresses, assets }) => {
          let amountForAssets = 0
          let amountForTraits = 0
          let amountForRanks = 0
          let amountForWhale = 0

          Object.entries(assets).forEach(([heldPolicyId, heldPolicyAssets]) => {
            const policySetting = settings.policies.find((item) => item.policyId === heldPolicyId)
            const policyWeight = policySetting?.weight || 0
            let totalHumanAmountHeld = 0

            for (const { tokenId, isFungible, humanAmount } of heldPolicyAssets) {
              amountForAssets += humanAmount * sharePerToken * policyWeight
              if (!isFungible) totalHumanAmountHeld += humanAmount

              if (!isFungible && policySetting?.withTraits && !!policySetting.traitOptions?.length) {
                const asset = fetchedTokens[heldPolicyId].find((asset) => asset.tokenId === tokenId) as PopulatedToken
                const attributes: PopulatedToken['attributes'] = asset.attributes

                policySetting.traitOptions.forEach(({ category, trait, amount }) => {
                  if (attributes[category.toLowerCase()]?.toLowerCase() === trait.toLowerCase()) {
                    // calc here because it's not calculated at the time of input
                    // only token selection amount is calculated at the time of input
                    const onChainAmountConvertedWithDecimals = toBaseUnits(amount, settings.tokenAmount.decimals)
                    amountForTraits += onChainAmountConvertedWithDecimals
                  }
                })
              }

              if (!isFungible && policySetting?.withRanks && !!policySetting.rankOptions?.length) {
                const asset = fetchedRankedTokens[heldPolicyId].find((asset) => asset.tokenId === tokenId) as RankedToken

                policySetting.rankOptions.forEach(({ minRange, maxRange, amount }) => {
                  if (asset?.rarityRank && asset.rarityRank >= minRange && asset.rarityRank <= maxRange) {
                    // calc here because it's not calculated at the time of input
                    // only token selection amount is calculated at the time of input
                    const onChainAmountConvertedWithDecimals = toBaseUnits(amount, settings.tokenAmount.decimals)
                    amountForRanks += onChainAmountConvertedWithDecimals
                  }
                })
              }
            }

            if (policySetting?.withWhales && !!policySetting.whaleOptions?.length) {
              policySetting.whaleOptions
                .sort((a, b) => b.groupSize - a.groupSize)
                .forEach(({ shouldStack, groupSize, amount }) => {
                  // must be sorted by biggest group first, so the !amountForWhale rule is valid
                  if (!amountForWhale && totalHumanAmountHeld >= groupSize) {
                    // calc here because it's not calculated at the time of input
                    // only token selection amount is calculated at the time of input
                    const onChainAmountConvertedWithDecimals = toBaseUnits(amount, settings.tokenAmount.decimals)
                    amountForWhale += shouldStack
                      ? Math.floor(totalHumanAmountHeld / groupSize) * onChainAmountConvertedWithDecimals
                      : onChainAmountConvertedWithDecimals
                  }
                })
            }
          })

          const payout = Math.floor(amountForAssets + amountForTraits + amountForRanks + amountForWhale)

          return {
            stakeKey,
            address: addresses[0],
            payout,
            txHash: '',
          }
        })
      : stakePools.length || dreps.length
      ? delegators.map(({ stakeKey, address, delegatedLovelaces }) => {
          const amountForStake = formatTokenAmountFromChain(delegatedLovelaces, ADA['DECIMALS']) * sharePerToken
          const payout = Math.floor(amountForStake)

          return {
            stakeKey,
            address: address as string,
            payout,
            txHash: '',
          }
        })
      : []
  )
    .filter(({ payout }) => !!payout)
    .sort((a, b) => b.payout - a.payout)

  return payoutWallets
}
