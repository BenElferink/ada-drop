import { useMemo, useState } from 'react'
import { useCip30Api } from '@/containers/connect-wallet/weld'
import { useConnectedWallet } from '@/hooks'
import { Button, Callout } from '@/ui'
import { proveWaitingHistory, waitingForProof } from './helpers/payout-history'
import type { DataSigningApi } from './helpers/payout-proof'

/**
 * Earlier payouts of the connected wallet that aren't in the airdrop history yet, because their
 * proof was declined or has expired (#135). They are never dropped: this offers to prove them
 * (one wallet prompt per airdrop) and record them.
 */
export const PendingHistoryNotice = () => {
  const cip30Api = useCip30Api()
  const { stakeKey } = useConnectedWallet()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  // re-read after each attempt (the modal opens client-side, after a retry on load)
  const [tick, setTick] = useState(0)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tick re-reads the browser's storage
  const count = useMemo(() => (stakeKey ? waitingForProof(stakeKey).length : 0), [stakeKey, tick])
  // another account: its own note
  const [noteFor, setNoteFor] = useState(stakeKey)
  if (noteFor !== stakeKey) {
    setNoteFor(stakeKey)
    setNote(null)
  }

  if (!count || !stakeKey || !cip30Api) return null

  const save = async () => {
    setBusy(true)
    try {
      const { proven, failed } = await proveWaitingHistory(cip30Api as unknown as DataSigningApi, stakeKey, window.location.host)
      const why =
        failed?.ok === false &&
        (failed.reason === 'unsupported'
          ? "this wallet can't sign the confirmation message"
          : failed.reason === 'refused'
            ? "the server didn't accept the wallet's confirmation"
            : "the wallet didn't confirm it")
      setNote(why ? `${proven ? 'Some were saved; the rest were not' : 'Not saved'}: ${why}.` : null)
    } finally {
      setBusy(false)
      setTick((n) => n + 1)
    }
  }

  return (
    <Callout
      className='w-full'
      tone='warn'
      title='Earlier payouts not in the airdrop history'
      action={
        <Button size='sm' disabled={busy} onClick={() => void save()}>
          {busy ? 'Confirm in your wallet…' : 'Save to history'}
        </Button>
      }
    >
      {`${count} transaction(s) this wallet paid aren't saved to the airdrop history yet. Confirm them in your wallet (it can't move funds) to save them.`}
      {note && <span className='mt-1 block'>{note}</span>}
    </Callout>
  )
}
