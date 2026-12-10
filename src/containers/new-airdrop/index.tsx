import React, { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useConnectedWalletKey, useStakeKey } from '@/containers/connect-wallet/weld'
import { useWalletDrawer } from '@/containers/connect-wallet/store'
import { forgetWalletProof, MIN_TOKEN_LIFE_MS, walletProofState } from '@/containers/connect-wallet/write-token'
import { useKeyDown } from '@/hooks/useKeyDown'
import { INIT_AIRDROP_SETTINGS } from '@/constants'
import { HoldersJourney } from './journeys/holders'
import { deepClone } from '@/functions/deepClone'
import { AirdropMethod } from './steps/airdrop-method'
import { DelegatorsJourney } from './journeys/delegators'
import { DrepDelegatorsJourney } from './journeys/drep-delegators'
import { CustomListJourney } from './journeys/custom-list'

import { AirdropMethodType, type FormRef, type PayoutRecipient, type AirdropSettings } from '@/@types'
import { Button as UiButton, Dialog, IconButton, CloseIcon, Stepper, cn, useTheme } from '@/ui'
import { createModalHandlers } from '@/ui/use-modal'
import { FooterSlotProvider, SummaryLayout } from './summary-panel'
import { UNPICKED_STEPS, flowOf, isBackLocked } from './flows'
import { createStepGuard } from './helpers/step-guard'
import { usePayoutRunning } from './helpers/payout-running'
import { retryPendingHistory } from './helpers/payout-history'
import { knownSetupFor, knownSetupSettings } from './helpers/known-setup'

interface NewAirdropProps {
  /** The button that opens the flow; `start` opens it. The caller checks the wallet. */
  renderTrigger: (start: () => void) => ReactNode
  /** Called after "Finish". */
  onFinished?: () => void
  /** Called once history kept by an earlier payout has been recorded: the airdrop may be listed only now (#201). */
  onRecorded?: () => void
}

export const NewAirdrop = ({ renderTrigger, onFinished, onRecorded }: NewAirdropProps) => {
  // the console surfaces follow the page's theme
  const { theme } = useTheme()
  // Still subscribed so this re-renders on wallet changes exactly as before #69 (the removed default trigger read it).
  useConnectedWalletKey()

  const [isOpen, setIsOpen] = useState(false)

  // While a payout sends, closing the modal wouldn't stop it: Cancel, Escape and the scrim say so
  // instead of closing, and the cancel dialog can't be open (#155)
  const payoutRunning = usePayoutRunning()
  const [isRunningNoticeOpen, setIsRunningNoticeOpen] = useState(false)
  const [isWarningOpen, setIsWarningOpen] = useState(false)
  const toggleIsWarningOpen = () => setIsWarningOpen((prev) => !prev)
  const requestClose = () => (payoutRunning ? setIsRunningNoticeOpen(true) : setIsWarningOpen(true))
  // a run starting or ending closes both dialogs
  const [wasRunning, setWasRunning] = useState(payoutRunning)
  if (wasRunning !== payoutRunning) {
    setWasRunning(payoutRunning)
    setIsWarningOpen(false)
    setIsRunningNoticeOpen(false)
  }

  // airdrop history a finished payout couldn't record yet (#155); the list refreshes once some landed (#201)
  const onRecordedRef = useRef(onRecorded)
  useEffect(() => {
    onRecordedRef.current = onRecorded
  }, [onRecorded])
  useEffect(() => {
    void retryPendingHistory().then((recorded) => recorded && onRecordedRef.current?.())
  }, [])

  // The airdrop history needs the wallet's proof for the whole payout: one that expires within the
  // hour is signed again first, through connect (#135).
  const stakeKey = useStakeKey()
  const requestReconnect = useWalletDrawer((s) => s.requestReconnect)
  const start = () => {
    if (stakeKey && walletProofState(stakeKey, { minLifeMs: MIN_TOKEN_LIFE_MS }) === 'missing') {
      forgetWalletProof(stakeKey)
      requestReconnect("Your wallet's confirmation expires within the hour. Connect again and sign it, then start the airdrop.")
      return
    }
    setIsOpen(true)
  }

  const [step, setStep] = useState(1)
  const incrementStep = () => setStep((prev) => prev + 1)
  const decrementStep = () => setStep((prev) => prev - 1)

  const [settings, setSettings] = useState<AirdropSettings>(deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS))
  const formRef = useRef<FormRef>({
    validate: () => Promise.resolve(false),
    getData: () => deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS),
  })

  const [payoutRecipients, setPayoutRecipients] = useState<PayoutRecipient[]>([])

  // set by "Run snapshot": from then on Back stays locked on the snapshot step
  const [snapshotStarted, setSnapshotStarted] = useState(false)
  const onSnapshotStart = () => setSnapshotStarted(true)

  // "Finish": nothing to confirm
  const resetAndClose = () => {
    // reset data
    setStep(1)
    setSettings(deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS))
    setPayoutRecipients([])
    setSnapshotStarted(false)

    // close modal
    setIsOpen(false)
  }

  // "Yes" in the cancel dialog
  const handleClose = () => {
    setIsWarningOpen(false)
    if (payoutRunning) return setIsRunningNoticeOpen(true)
    resetAndClose()
  }

  const flow = flowOf(settings.airdropMethod)

  const stepData = useMemo(() => {
    if (step === 1) return UNPICKED_STEPS

    return flow?.steps.map((title, i) => ({ stepNumber: i + 1, title })) || []
  }, [step, flow])

  // A locked step hides Back rather than showing a dead button; the step says why.
  const backLocked = isBackLocked(flow, step, snapshotStarted)

  // A step can hold Next / Finish while it has its own action in the footer (the payout, until every tx is submitted).
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null)
  const [nextHeld, setNextHeld] = useState(false)
  const footer = useMemo(() => ({ slot: footerSlot, holdNext: setNextHeld }), [footerSlot])

  const nextDisabled = nextHeld

  const nextIsComplete = !!flow && step === flow.steps.length

  // One step forward at a time: a second Enter / Next / card click while a step's check is pending,
  // or before the next step has rendered, is ignored (#128). Freed once the shown step changes.
  const [stepGuard] = useState(createStepGuard)
  useEffect(() => {
    stepGuard.settle()
  }, [step, isOpen, stepGuard])

  const onNext = () => {
    if (nextDisabled) return

    void stepGuard.check(
      () => formRef.current?.validate() ?? Promise.resolve(false),
      () => {
        if (step === 1) {
          // reset when swithching methods
          setSettings({ ...deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS), ...formRef.current.getData() })
          setPayoutRecipients([])
          setSnapshotStarted(false)
        } else if (nextIsComplete) {
          resetAndClose()
          onFinished?.()
          return // the reset already put the flow on step 1
        } else {
          setSettings((prev) => ({ ...prev, ...formRef.current.getData() }))
        }

        incrementStep()
      }
    )
  }

  // Step 1: a method card starts its flow at once, from fresh settings (what "Next" does there)
  const startFlow = (fresh: AirdropSettings) => {
    if (!stepGuard.hold()) return

    setSettings(fresh)
    setPayoutRecipients([])
    setSnapshotStarted(false)
    incrementStep()
  }
  const onPick = (airdropMethod: AirdropMethodType) => startFlow({ ...deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS), airdropMethod })

  // a known wallet's own setup is offered on step 1 and applies only when picked (#187)
  const knownSetup = useMemo(() => knownSetupFor(stakeKey), [stakeKey])
  const onPickKnown = () => knownSetup && startFlow(knownSetupSettings(knownSetup))

  // Enter confirms the cancel dialog (registered before "Next", same order as before)
  useKeyDown({ active: isWarningOpen, key: 'Enter' }, handleClose)
  useKeyDown({ active: isOpen, key: 'Enter' }, onNext)
  useKeyDown({ active: isOpen && !isWarningOpen && !isRunningNoticeOpen, key: 'Escape' }, requestClose)

  // only a press that starts and ends on the scrim asks to cancel (not a text selection dragged out of an input)
  const pressedScrim = useRef(false)
  const scrimHandlers = () => createModalHandlers({ open: isOpen, dismissible: true, onClose: requestClose }, pressedScrim)

  const currentStepIndex = Math.max(
    0,
    stepData.findIndex(({ stepNumber }) => stepNumber === step)
  )
  const themeClass = theme

  return (
    <Fragment>
      {renderTrigger(start)}

      {/* Not a native <dialog>: the payout step's own popups render into <body> and must stay above this. */}
      {isOpen &&
        createPortal(
          <div className={cn('console contents', themeClass)}>
            <div
              className='fixed inset-0 z-[999] flex items-center justify-center bg-scrim'
              onPointerDown={(e) => scrimHandlers().onPointerDown(e)}
              onClick={(e) => scrimHandlers().onClick(e)}
            >
              <div
                role='dialog'
                aria-modal='true'
                aria-label='New airdrop'
                data-id='modal-New-Airdrop'
                onClick={(e) => e.stopPropagation()}
                className='flex h-[min(740px,calc(100dvh-32px))] w-[min(1120px,calc(100vw-32px))] animate-pop-in flex-col overflow-hidden rounded-[14px] border border-line bg-surface shadow-[0_40px_100px_var(--c-shadow)] max-sm:h-dvh max-sm:w-screen max-sm:rounded-none max-sm:border-0'
              >
                <div className='flex min-h-[52px] shrink-0 items-center gap-3 border-b border-line px-[18px] py-2'>
                  <span className='text-sm font-semibold whitespace-nowrap'>New airdrop</span>
                  <Stepper steps={stepData.map(({ title }) => title)} current={currentStepIndex} className='max-md:hidden!' />
                  <span className='text-xs text-muted md:hidden'>
                    <span className='font-mono text-accent'>{String(step).padStart(2, '0')}</span> {stepData[currentStepIndex]?.title}
                  </span>
                  <span className='flex-1' />
                  {step > 1 && (
                    <span className='text-xs text-muted max-lg:hidden'>
                      {settings.airdropMethod}
                      {settings.knownSetup && knownSetup ? ` · ${knownSetup.name} setup` : ''}
                    </span>
                  )}
                  <IconButton aria-label='Cancel airdrop' size='sm' variant='ghost' className='border border-line' onClick={requestClose}>
                    <CloseIcon />
                  </IconButton>
                </div>

                <FooterSlotProvider value={footer}>
                <SummaryLayout>
                  <div className='mx-auto flex w-full max-w-[680px] flex-col items-center gap-4'>
                    {step === 1 ? (
                      <AirdropMethod ref={formRef} defaultData={settings} onPick={onPick} knownSetup={knownSetup} onPickKnown={onPickKnown} />
                    ) : settings.airdropMethod === AirdropMethodType.Holders ? (
                      <HoldersJourney
                        ref={formRef}
                        step={step}
                        defaultData={settings}
                        payoutRecipients={payoutRecipients}
                        setPayoutRecipients={setPayoutRecipients}
                        onSnapshotStart={onSnapshotStart}
                      />
                    ) : settings.airdropMethod === AirdropMethodType.PoolDelegators ? (
                      <DelegatorsJourney
                        ref={formRef}
                        step={step}
                        defaultData={settings}
                        payoutRecipients={payoutRecipients}
                        setPayoutRecipients={setPayoutRecipients}
                        onSnapshotStart={onSnapshotStart}
                      />
                    ) : settings.airdropMethod === AirdropMethodType.DrepDelegators ? (
                      <DrepDelegatorsJourney
                        ref={formRef}
                        step={step}
                        defaultData={settings}
                        payoutRecipients={payoutRecipients}
                        setPayoutRecipients={setPayoutRecipients}
                        onSnapshotStart={onSnapshotStart}
                      />
                    ) : settings.airdropMethod === AirdropMethodType.CustomList ? (
                      <CustomListJourney
                        ref={formRef}
                        step={step}
                        defaultData={settings}
                        payoutRecipients={payoutRecipients}
                        setPayoutRecipients={setPayoutRecipients}
                      />
                    ) : null}
                  </div>
                </SummaryLayout>

                <div className='flex min-h-[60px] shrink-0 items-center gap-2.5 border-t border-line px-[18px] py-3 max-sm:flex-wrap'>
                  <UiButton size='lg' variant='ghost' onClick={requestClose}>
                    Cancel
                  </UiButton>
                  {/* on phones a step's line and action take their own row above Cancel / Finish */}
                  <div
                    ref={setFooterSlot}
                    className='flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-2.5 gap-y-2 max-sm:order-first max-sm:basis-full max-sm:empty:hidden'
                  />
                  <span className='flex-1 sm:hidden' />
                  {!backLocked && (
                    <UiButton size='lg' disabled={step === 1} onClick={decrementStep}>
                      Back
                    </UiButton>
                  )}
                  {!nextHeld && (
                    <UiButton size='lg' variant='primary' kbd={String.fromCodePoint(0x21b5)} onClick={onNext}>
                      {nextIsComplete ? 'Finish' : 'Next'}
                    </UiButton>
                  )}
                </div>
                </FooterSlotProvider>
              </div>
            </div>
          </div>,
          document.body
        )}

      <div className={cn('console contents', themeClass)}>
        <Dialog
          open={isWarningOpen}
          onClose={toggleIsWarningOpen}
          size='sm'
          title='Cancel Airdrop'
          footer={
            <>
              <span className='flex-1' />
              <UiButton size='lg' onClick={toggleIsWarningOpen}>
                No
              </UiButton>
              <UiButton size='lg' variant='danger' kbd={String.fromCodePoint(0x21b5)} onClick={handleClose}>
                Yes
              </UiButton>
            </>
          }
        >
          <p className='text-muted'>Are you sure you want to cancel this airdrop?</p>
        </Dialog>
        <Dialog
          open={isRunningNoticeOpen}
          onClose={() => setIsRunningNoticeOpen(false)}
          size='sm'
          title='The payout is still sending'
          footer={
            <>
              <span className='flex-1' />
              <UiButton size='lg' variant='primary' onClick={() => setIsRunningNoticeOpen(false)}>
                Keep open
              </UiButton>
            </>
          }
        >
          <p className='text-muted'>
            Closing this window now wouldn&apos;t stop it: transactions would keep going out, out of sight. Keep it open until the payout shows Done. To
            stop it, decline the next request in your wallet.
          </p>
        </Dialog>
      </div>
    </Fragment>
  )
}
