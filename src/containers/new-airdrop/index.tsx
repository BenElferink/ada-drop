import React, { Fragment, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Image from 'next/image'
import { useWallet } from '@meshsdk/react'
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
import { UNPICKED_STEPS, flowOf } from './flows'

interface NewAirdropProps {
  /** The button that opens the flow; `start` opens the Unfrack prompt. The caller checks the wallet. */
  renderTrigger: (start: () => void) => ReactNode
  /** Called after "Finish". */
  onFinished?: () => void
}

export const NewAirdrop = ({ renderTrigger, onFinished }: NewAirdropProps) => {
  // the console surfaces follow the page's theme
  const { theme } = useTheme()
  // Still subscribed so this re-renders on wallet changes exactly as before #69 (the removed default trigger read it).
  useWallet()

  const [isOpen, setIsOpen] = useState(false)
  const toggleIsOpen = () => setIsOpen((prev) => !prev)

  const [isWarningOpen, setIsWarningOpen] = useState(false)
  const toggleIsWarningOpen = () => setIsWarningOpen((prev) => !prev)

  const [isUnfrackOpen, setIsUnfrackOpen] = useState(false)
  const toggleIsUnfrackOpen = () => setIsUnfrackOpen((prev) => !prev)

  const [step, setStep] = useState(1)
  const incrementStep = () => setStep((prev) => prev + 1)
  const decrementStep = () => setStep((prev) => prev - 1)

  const [settings, setSettings] = useState<AirdropSettings>(deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS))
  const formRef = useRef<FormRef>({
    validate: () => Promise.resolve(false),
    getData: () => deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS),
  })

  const [payoutRecipients, setPayoutRecipients] = useState<PayoutRecipient[]>([])

  // "Finish": nothing to confirm
  const resetAndClose = () => {
    // reset data
    setStep(1)
    setSettings(deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS))
    setPayoutRecipients([])

    // close modal
    setIsOpen(false)
  }

  // "Yes" in the cancel dialog
  const handleClose = () => {
    setIsWarningOpen(false)
    resetAndClose()
  }

  const flow = flowOf(settings.airdropMethod)

  const stepData = useMemo(() => {
    if (step === 1) return UNPICKED_STEPS

    return flow?.steps.map((title, i) => ({ stepNumber: i + 1, title })) || []
  }, [step, flow])

  // A locked step hides Back rather than showing a dead button; the step says why.
  const backLocked = !!flow?.backLocked.includes(step)

  // A step can hold Next / Finish while it has its own action in the footer (the payout, until every tx is submitted).
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null)
  const [nextHeld, setNextHeld] = useState(false)
  const footer = useMemo(() => ({ slot: footerSlot, holdNext: setNextHeld }), [footerSlot])

  const nextDisabled = nextHeld

  const nextIsComplete = !!flow && step === flow.steps.length

  const onNext = () => {
    if (nextDisabled) return

    formRef.current?.validate().then((isOk) => {
      if (isOk) {
        if (step === 1) {
          // reset when swithching methods
          setSettings({ ...deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS), ...formRef.current.getData() })
          setPayoutRecipients([])
        } else if (nextIsComplete) {
          resetAndClose()
          onFinished?.()
          return // the reset already put the flow on step 1
        } else {
          setSettings((prev) => ({ ...prev, ...formRef.current.getData() }))
        }

        incrementStep()
      }
    })
  }

  // Step 1: a method card starts its flow at once, from fresh settings (what "Next" does there)
  const onPick = (airdropMethod: AirdropMethodType) => {
    setSettings({ ...deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS), airdropMethod })
    setPayoutRecipients([])
    incrementStep()
  }

  // Enter confirms the cancel dialog (registered before "Next", same order as before)
  useKeyDown({ active: isWarningOpen, key: 'Enter' }, handleClose)
  useKeyDown({ active: isOpen, key: 'Enter' }, onNext)
  useKeyDown({ active: isOpen && !isWarningOpen, key: 'Escape' }, toggleIsWarningOpen)

  // only a press that starts and ends on the scrim asks to cancel (not a text selection dragged out of an input)
  const pressedScrim = useRef(false)
  const scrimHandlers = () => createModalHandlers({ open: isOpen, dismissible: true, onClose: toggleIsWarningOpen }, pressedScrim)

  const currentStepIndex = Math.max(
    0,
    stepData.findIndex(({ stepNumber }) => stepNumber === step)
  )
  const themeClass = theme

  return (
    <Fragment>
      {renderTrigger(toggleIsUnfrackOpen)}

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
                  {step > 1 && <span className='text-xs text-muted max-lg:hidden'>{settings.airdropMethod}</span>}
                  <IconButton aria-label='Cancel airdrop' size='sm' variant='ghost' className='border border-line' onClick={toggleIsWarningOpen}>
                    <CloseIcon />
                  </IconButton>
                </div>

                <FooterSlotProvider value={footer}>
                <SummaryLayout>
                  <div className='mx-auto flex w-full max-w-[680px] flex-col items-center gap-4'>
                    {step === 1 ? (
                      <AirdropMethod ref={formRef} defaultData={settings} onPick={onPick} />
                    ) : settings.airdropMethod === AirdropMethodType.Holders ? (
                      <HoldersJourney
                        ref={formRef}
                        step={step}
                        defaultData={settings}
                        payoutRecipients={payoutRecipients}
                        setPayoutRecipients={setPayoutRecipients}
                      />
                    ) : settings.airdropMethod === AirdropMethodType.PoolDelegators ? (
                      <DelegatorsJourney
                        ref={formRef}
                        step={step}
                        defaultData={settings}
                        payoutRecipients={payoutRecipients}
                        setPayoutRecipients={setPayoutRecipients}
                      />
                    ) : settings.airdropMethod === AirdropMethodType.DrepDelegators ? (
                      <DrepDelegatorsJourney
                        ref={formRef}
                        step={step}
                        defaultData={settings}
                        payoutRecipients={payoutRecipients}
                        setPayoutRecipients={setPayoutRecipients}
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
                  <UiButton size='lg' variant='ghost' onClick={toggleIsWarningOpen}>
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
          open={isUnfrackOpen}
          onClose={toggleIsUnfrackOpen}
          size='sm'
          title='Before you start'
          footer={
            <>
              <span className='flex-1' />
              <UiButton size='lg' onClick={() => window.open('https://unfrack.it', '_blank', 'noopener noreferrer')}>
                Unfrack.it
              </UiButton>
              <UiButton
                size='lg'
                variant='primary'
                onClick={() => {
                  toggleIsUnfrackOpen()
                  toggleIsOpen()
                }}
              >
                Ignore
              </UiButton>
            </>
          }
        >
          <div className='flex flex-col items-center gap-4 text-center'>
            <div className='w-full rounded-[10px] bg-white p-4'>
              <Image src='/assets/unfrack.svg' alt='Unfrack.it' width={556.31} height={143.15} className='h-auto w-full' />
            </div>
            <p>We recommend unfracking your wallet before running an airdrop.</p>
          </div>
        </Dialog>
      </div>
    </Fragment>
  )
}
