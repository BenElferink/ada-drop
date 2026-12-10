/**
 * One payout run per token in this browser (#147, #155): its tabs share `navigator.locks`, and a
 * run whose modal closed still holds it. Without locks (an insecure context, an old browser) the
 * session's own checks at submit are what keep two runs from paying a wallet twice.
 */
export const payoutRunLockName = (tokenId: string) => `ada-drop:payout-run:${tokenId}`

const locks = () => (typeof navigator !== 'undefined' ? navigator.locks : undefined)

/** Another run of this token holds its lock right now (false without locks). */
export const isPayoutRunLocked = async (tokenId: string): Promise<boolean> => {
  try {
    const state = await locks()?.query()
    return !!state?.held?.some((l) => l.name === payoutRunLockName(tokenId))
  } catch {
    return false
  }
}

/** Runs `fn` holding the token's run lock; `{ ran: false }` if another run holds it. */
export const withPayoutRunLock = async <T>(tokenId: string, fn: () => Promise<T> | T): Promise<{ ran: true; value: T } | { ran: false }> => {
  const l = locks()
  if (!l) return { ran: true, value: await fn() }
  let out: { ran: true; value: T } | { ran: false } = { ran: false }
  await l.request(payoutRunLockName(tokenId), { ifAvailable: true }, async (lock) => {
    if (lock) out = { ran: true, value: await fn() }
  })
  return out
}
