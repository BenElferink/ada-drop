'use client'

import { useState, type ReactNode } from 'react'
import {
  Badge,
  Button,
  Callout,
  Checkbox,
  Dialog,
  Dot,
  Drawer,
  Field,
  FileDrop,
  IconButton,
  Input,
  Kbd,
  KbdHint,
  NeonTail,
  Progress,
  SearchIcon,
  Segmented,
  SegmentedProgress,
  Select,
  Skeleton,
  Stat,
  Stepper,
  SummaryRow,
  TD,
  TH,
  THead,
  TR,
  Table,
  Tabs,
  Textarea,
  ThemeToggle,
  Toaster,
  Toggle,
  TokenMark,
  Tooltip,
  cn,
  toast,
  useTheme,
} from '@/ui'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className='flex flex-col gap-3 border-b border-line py-6'>
      <h2 className='text-2xs tracking-[0.06em] text-muted uppercase'>{title}</h2>
      {children}
    </section>
  )
}

const Row = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn('flex flex-wrap items-center gap-3', className)}>{children}</div>

const NeonTile = ({ label, children, className }: { label: string; children: ReactNode; className?: string }) => (
  <div className={cn('relative flex h-24 items-end rounded-[12px] border border-line bg-surface p-3 text-xs text-muted', className)}>
    {label}
    {children}
  </div>
)

function NeonTails() {
  const [run, setRun] = useState(0)
  return (
    <Section title='Neon tail'>
      <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
        <NeonTile label='Loop · defaults'>
          <NeonTail />
        </NeonTile>
        <NeonTile label='Slow · long tail'>
          <NeonTail speed={70} tail={180} />
        </NeonTile>
        <NeonTile label='Fast · short tail'>
          <NeonTail speed={280} tail={40} />
        </NeonTile>
        <NeonTile label='Intensity 0.4'>
          <NeonTail intensity={0.4} />
        </NeonTile>
        <NeonTile key={`once-${run}`} label='One lap'>
          <NeonTail loop={false} speed={260} />
        </NeonTile>
        <button type='button' className='relative flex h-24 items-end rounded-[12px] border border-line bg-surface p-3 text-left text-xs text-muted hover:border-accent'>
          Hover or focus
          <NeonTail trigger='hover' speed={260} />
        </button>
        <NeonTile label='Inside edge · overflow hidden' className='overflow-hidden'>
          <NeonTail edge='inside' />
        </NeonTile>
        <NeonTile key={`left-${run}`} label='Left edge · one sweep' className='rounded-none border-0 border-l'>
          <NeonTail shape='left' loop={false} speed={160} tail={60} />
        </NeonTile>
      </div>
      <Row>
        <Button variant='primary' className='relative' kbd='N'>
          New airdrop
          <NeonTail speed={90} tail={56} />
        </Button>
        <Button size='sm' variant='ghost' onClick={() => setRun((r) => r + 1)}>
          Replay one-shots
        </Button>
        <span className='text-xs text-muted'>Off with reduced motion. Paused off screen and in a hidden tab.</span>
      </Row>
    </Section>
  )
}

const ROWS = [
  { date: '2025-03-18', mark: 'BC', color: '#B45309', amount: '60,000', token: 'BOK CHICK', sender: 'stake1uxrp0j…gpc2amehq', wallets: 60, txs: 1, mine: false },
  { date: '2025-03-12', mark: '₳', color: '#2563EB', amount: '1,229', token: 'ADA', sender: 'stake1u8mx80…yssnwkpz', wallets: 46, txs: 1, mine: false },
  { date: '2025-02-27', mark: '₳', color: '#2563EB', amount: '33,326', token: 'ADA', sender: 'stake1uyu566…usyw6cr', wallets: 677, txs: 3, mine: true },
  { date: '2025-01-28', mark: 'TA', color: '#0F766E', amount: '14,475,798', token: 'TALOS', sender: 'stake1u8vmmm…0agrf2p7t', wallets: 31, txs: 1, mine: false },
]

function Components() {
  const [filter, setFilter] = useState<'all' | 'mine'>('all')
  const [tab, setTab] = useState<'txs' | 'wallets'>('txs')
  const [selected, setSelected] = useState(2)
  const [dialog, setDialog] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState<string>()

  return (
    <div className='flex flex-col'>
      <Section title='Button'>
        <Row>
          <Button variant='primary' kbd='N'>
            New airdrop
          </Button>
          <Button>Secondary</Button>
          <Button variant='ghost'>Ghost</Button>
          <Button variant='danger'>Delete</Button>
          <Button variant='primary' loading={busy} onClick={() => (setBusy(true), setTimeout(() => setBusy(false), 1500))}>
            {busy ? 'Building TXs…' : 'Click to load'}
          </Button>
          <Button disabled>Disabled</Button>
        </Row>
        <Row>
          <Button size='sm'>Small</Button>
          <Button size='md'>Medium</Button>
          <Button size='lg' variant='primary' kbd='↵'>
            Finish
          </Button>
          <IconButton aria-label='Search' size='sm'>
            <SearchIcon />
          </IconButton>
          <ThemeToggle />
        </Row>
      </Section>

      <Section title='Input · Textarea · Select · Field'>
        <div className='grid gap-4 sm:grid-cols-2'>
          <Input aria-label='Search' placeholder='Search airdrops, stake keys, tx hashes…' leading={<SearchIcon />} trailing={<Kbd>⌘K</Kbd>} />
          <Input aria-label='Stake key' mono defaultValue='stake1u92xauxvn…qldg2fcfcp8nkhy' />
          <Field label='Amount per wallet' hint='Whole tokens, no decimals.'>
            {(p) => <Input {...p} inputMode='numeric' placeholder='1,000' trailing='BOK' />}
          </Field>
          <Field label='Blacklist' error='Not a valid stake key.'>
            {(p) => <Input {...p} mono defaultValue='stake1xyz' />}
          </Field>
          <Field label='Token'>
            {(p) => (
              <Select
                {...p}
                placeholder='Choose a token'
                defaultValue=''
                options={[
                  { value: 'ada', label: 'ADA' },
                  { value: 'bok', label: 'BOK CHICK' },
                  { value: 'talos', label: 'TALOS' },
                ]}
              />
            )}
          </Field>
          <Input aria-label='Disabled' placeholder='Disabled' disabled dense />
          <Field label='Notes' className='sm:col-span-2'>
            {(p) => <Textarea {...p} rows={3} placeholder='Optional' />}
          </Field>
        </div>
      </Section>

      <Section title='Checkbox · Toggle · Segmented · Tabs'>
        <Row className='gap-6'>
          <Checkbox label='Include delegators' defaultChecked />
          <Checkbox label='Exclude exchanges' description='Known exchange wallets are skipped.' />
          <Checkbox label='Disabled' disabled />
          <Toggle label='Hold until confirmed' defaultChecked />
          <Toggle label='Off' />
        </Row>
        <Row>
          <Segmented
            aria-label='Filter'
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: 'All' },
              { value: 'mine', label: 'Mine' },
            ]}
          />
        </Row>
        <Tabs
          aria-label='Inspector'
          value={tab}
          onChange={setTab}
          items={[
            { value: 'txs', label: 'Transactions', count: 3 },
            { value: 'wallets', label: 'Wallets', count: 677 },
          ]}
        >
          <p className='text-muted'>{tab === 'txs' ? '3 transactions' : '677 wallets'} (arrow keys move between tabs)</p>
        </Tabs>
      </Section>

      <Section title='Stepper'>
        <Stepper steps={['Airdrop method', 'Choose token', 'Load file', 'Run payout']} current={2} />
      </Section>

      <Section title='Table'>
        <div className='-mx-5 rounded-none border-y border-line sm:mx-0 sm:rounded-[10px] sm:border'>
          <Table minWidth={640}>
            <THead>
              <tr>
                <TH>Date</TH>
                <TH>Amount</TH>
                <TH>Sent by</TH>
                <TH numeric>Wallets</TH>
                <TH numeric>TXs</TH>
              </tr>
            </THead>
            <tbody>
              {ROWS.map((r, i) => (
                <TR key={r.date} interactive selected={i === selected} onClick={() => setSelected(i)}>
                  <TD mono muted>
                    {r.date}
                  </TD>
                  <TD>
                    <span className='flex items-center gap-2'>
                      <TokenMark label={r.mark} color={r.color} />
                      <span className='font-mono font-medium'>{r.amount}</span>
                      <span className='text-muted'>{r.token}</span>
                      {r.mine && <Badge tone='accent'>you</Badge>}
                    </span>
                  </TD>
                  <TD mono muted>
                    {r.sender}
                  </TD>
                  <TD numeric>{r.wallets}</TD>
                  <TD numeric muted>
                    {r.txs}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </div>
        <Row className='gap-4'>
          <KbdHint keys={['↑', '↓']}>navigate</KbdHint>
          <KbdHint keys={['↵']}>open</KbdHint>
          <KbdHint keys={['esc']}>close</KbdHint>
        </Row>
      </Section>

      <Section title='Badge · Dot · Kbd · Tooltip'>
        <Row>
          <Badge>neutral</Badge>
          <Badge tone='accent'>you</Badge>
          <Badge tone='ok' dot>
            confirmed
          </Badge>
          <Badge tone='warn' dot>
            pending
          </Badge>
          <Badge tone='danger' dot>
            failed
          </Badge>
          <span className='inline-flex items-center gap-1.5 font-mono text-xs text-muted'>
            <Dot tone='ok' /> load 8.0 · 10.8 · 12.7%
          </span>
          <Kbd>⌘K</Kbd>
          <Kbd>esc</Kbd>
          <Tooltip content='Copied to clipboard on click'>
            <Button size='sm'>Hover or focus me</Button>
          </Tooltip>
          <Tooltip content='Below' side='bottom'>
            <Button size='sm' variant='ghost'>
              Bottom tooltip
            </Button>
          </Tooltip>
        </Row>
      </Section>

      <Section title='Progress · Skeleton · Stat · Callout'>
        <div className='grid gap-4 sm:grid-cols-2'>
          <div className='flex flex-col gap-2'>
            <div className='flex justify-between text-xs'>
              <span className='text-muted'>TX batches</span>
              <span className='font-mono'>2 / 3 · awaiting confirmation</span>
            </div>
            <SegmentedProgress label='TX batches' segments={['done', 'active', 'pending']} />
            <Progress label='Snapshot' value={0.62} />
            <Progress label='Done' value={1} tone='ok' />
          </div>
          <div className='flex flex-col gap-2'>
            <Skeleton className='w-2/3' />
            <Skeleton />
            <Skeleton className='h-8 w-1/2' />
          </div>
        </div>
        <div className='grid grid-cols-3 divide-x divide-line rounded-[10px] border border-line'>
          <Stat label='Wallets' value='677' className='px-4 py-3' />
          <Stat label='TXs' value='3' className='px-4 py-3' />
          <Stat label='Avg / wallet' value='₳49.22' className='px-4 py-3' />
        </div>
        <div className='flex max-w-sm flex-col gap-3'>
          <SummaryRow label='Per wallet' value='1,000' />
          <SummaryRow label='Service fee' value='₳30.00' />
        </div>
        <Callout
          tone='accent'
          title='3 wallets below ₳1.'
          action={
            <a href='#' className='text-xs font-semibold text-accent'>
              Round up
            </a>
          }
        >
          They are skipped unless you round them up.
        </Callout>
        <Callout tone='danger' title='Snapshot failed.'>
          The chain API timed out; retry in a minute.
        </Callout>
      </Section>

      <NeonTails />

      <Section title='File drop'>
        <FileDrop accept='.xlsx,.csv' hint='.xlsx or .csv · stake key + amount columns' onFiles={(f) => setFile(f[0]?.name)} />
        {file && <p className='text-xs text-muted'>Picked: {file}</p>}
      </Section>

      <Section title='Dialog · Drawer · Toast'>
        <Row>
          <Button onClick={() => setDialog(true)}>Open dialog</Button>
          <Button onClick={() => setDrawer(true)}>Open drawer</Button>
          <Button onClick={() => toast({ title: 'Airdrop saved', tone: 'ok', description: '60 wallets · 1 transaction' })}>Toast: ok</Button>
          <Button onClick={() => toast({ title: 'Transaction failed', tone: 'danger', description: 'Insufficient collateral.' })}>Toast: danger</Button>
        </Row>
      </Section>

      <Dialog
        open={dialog}
        onClose={() => setDialog(false)}
        title='New airdrop'
        size='lg'
        header={<Stepper steps={['Method', 'Token', 'Load file', 'Payout']} current={1} />}
        footer={
          <>
            <Button variant='ghost' onClick={() => setDialog(false)}>
              Cancel
            </Button>
            <span className='flex-1' />
            <Button disabled>Back</Button>
            <Button variant='primary' kbd='↵' onClick={() => setDialog(false)}>
              Next
            </Button>
          </>
        }
      >
        <div className='flex flex-col gap-4'>
          <h3 className='text-xl font-semibold tracking-[-0.01em]'>Choose token</h3>
          <Field label='Token'>{(p) => <Input {...p} placeholder='Search your wallet tokens' leading={<SearchIcon />} />}</Field>
          <p className='text-xs text-muted'>Selecting text above and releasing over the backdrop keeps the dialog open.</p>
          <form method='dialog'>
            <Button type='submit' size='sm' variant='ghost'>
              Close natively (form method=dialog)
            </Button>
          </form>
        </div>
      </Dialog>

      <Drawer open={drawer} onClose={() => setDrawer(false)} title='Connect wallet' description='Choose a CIP-30 wallet'>
        <ul className='flex flex-col gap-1 p-3'>
          {['Eternl', 'Lace', 'Typhon', 'Vespr'].map((w) => (
            <li key={w}>
              <button type='button' className='flex h-11 w-full items-center gap-3 rounded-lg px-3 text-left hover:bg-hover'>
                <TokenMark label={w} color='#57534E' size={24} />
                <span className='flex-1'>{w}</span>
                <Badge tone='ok'>installed</Badge>
              </button>
            </li>
          ))}
        </ul>
      </Drawer>
    </div>
  )
}

/** `/ui` shows every Console component; `/ui?view=both` renders light and dark side by side. */
export function Gallery({ initialView = 'theme' }: { initialView?: 'theme' | 'both' }) {
  const { theme, resetTheme } = useTheme()
  const [view, setView] = useState(initialView)

  return (
    <div className='console min-h-screen'>
      <header className='sticky top-0 z-10 flex h-14 items-center gap-3 border-b border-line bg-bg px-5'>
        <span className='font-semibold whitespace-nowrap'>ada-drop · UI</span>
        <Badge>{theme}</Badge>
        <span className='flex-1' />
        <Segmented
          className='max-sm:hidden'
          aria-label='View'
          value={view}
          onChange={setView}
          options={[
            { value: 'theme', label: 'Current theme' },
            { value: 'both', label: 'Side by side' },
          ]}
        />
        <Button size='sm' variant='ghost' className='max-sm:hidden' onClick={resetTheme}>
          Follow OS
        </Button>
        <ThemeToggle />
      </header>
      {view === 'theme' ? (
        <main className='mx-auto max-w-[960px] px-5'>
          <Components />
        </main>
      ) : (
        <main className='grid lg:grid-cols-2'>
          <div className='console light px-5'>
            <Components />
          </div>
          <div className='console dark px-5'>
            <Components />
          </div>
        </main>
      )}
      <Toaster />
    </div>
  )
}
