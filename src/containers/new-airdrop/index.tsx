import React, { Fragment, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Image from 'next/image'
import { useAirdrops } from '@/hooks'
import { useDarkMode } from '@odigos/ui-kit/store'
import Theme from '@odigos/ui-kit/theme'
import { useWallet } from '@meshsdk/react'
import { PlusIcon } from '@odigos/ui-kit/icons'
import { useKeyDown } from '@odigos/ui-kit/hooks'
import { INIT_AIRDROP_SETTINGS } from '@/constants'
import { HoldersJourney } from './journeys/holders'
import { deepClone } from '@odigos/ui-kit/functions'
import { AirdropMethod } from './steps/airdrop-method'
import { DelegatorsJourney } from './journeys/delegators'
import { CustomListJourney } from './journeys/custom-list'

import { AirdropMethodType, type FormRef, type PayoutRecipient, type AirdropSettings } from '@/@types'
import { Button, Tooltip } from '@odigos/ui-kit/components'
import { Button as UiButton, Dialog, IconButton, CloseIcon, Stepper, cn } from '@/ui'
import { createModalHandlers } from '@/ui/use-modal'
import { SummaryLayout } from './summary-panel'

interface NewAirdropProps {
  /** Replaces the default button; `start` opens the Unfrack prompt. The caller checks the wallet. */
  renderTrigger?: (start: () => void) => ReactNode
  /** Called after "Finish". */
  onFinished?: () => void
}

export const NewAirdrop = ({ renderTrigger, onFinished }: NewAirdropProps = {}) => {
  const theme = Theme.useTheme()
  // the console surfaces follow the page's dark mode, so the not-yet-restyled steps stay readable
  const { darkMode } = useDarkMode()
  const { connected } = useWallet()
  const { refetch } = useAirdrops()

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

  const handleClose = () => {
    // reset data
    setStep(1)
    setSettings(deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS))
    setPayoutRecipients([])

    // close modal
    toggleIsWarningOpen()
    toggleIsOpen()
  }

  const stepData = useMemo(() => {
    if (step === 1)
      return [
        { stepNumber: 1, title: 'Airdrop Method' },
        { stepNumber: 2, title: 'Choose Token' },
        { stepNumber: 4, title: '...' },
      ]

    switch (settings.airdropMethod) {
      case AirdropMethodType.HolderSnapshot:
        return [
          { stepNumber: 1, title: 'Airdrop Method' },
          { stepNumber: 2, title: 'Choose Token' },
          { stepNumber: 3, title: 'Policy IDs' },
          { stepNumber: 4, title: 'Blacklist' },
          { stepNumber: 5, title: 'Run Snapshot' },
          { stepNumber: 6, title: 'Run Payout' },
        ]

      case AirdropMethodType.DelegatorSnapshot:
        return [
          { stepNumber: 1, title: 'Airdrop Method' },
          { stepNumber: 2, title: 'Choose Token' },
          { stepNumber: 3, title: 'Stake Pools' },
          { stepNumber: 4, title: 'Blacklist' },
          { stepNumber: 5, title: 'Run Snapshot' },
          { stepNumber: 6, title: 'Run Payout' },
        ]

      case AirdropMethodType.CustomList:
        return [
          { stepNumber: 1, title: 'Airdrop Method' },
          { stepNumber: 2, title: 'Choose Token' },
          { stepNumber: 3, title: 'Load File' },
          { stepNumber: 4, title: 'Run Payout' },
        ]

      default:
        return []
    }
  }, [step, settings.airdropMethod])

  const backDisabled =
    step === 1 ||
    (settings.airdropMethod === AirdropMethodType.HolderSnapshot && [5, 6].includes(step)) ||
    (settings.airdropMethod === AirdropMethodType.DelegatorSnapshot && [5, 6].includes(step)) ||
    (settings.airdropMethod === AirdropMethodType.CustomList && [4].includes(step))

  const nextDisabled = false

  const nextIsComplete =
    (settings.airdropMethod === AirdropMethodType.HolderSnapshot && step === 6) ||
    (settings.airdropMethod === AirdropMethodType.DelegatorSnapshot && step === 6) ||
    (settings.airdropMethod === AirdropMethodType.CustomList && step === 4)

  const onNext = () => {
    if (nextDisabled) return

    formRef.current?.validate().then((isOk) => {
      if (isOk) {
        if (step === 1) {
          // reset when swithching methods
          setSettings({ ...deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS), ...formRef.current.getData() })
          setPayoutRecipients([])
        } else if (nextIsComplete) {
          handleClose()
          refetch()
          onFinished?.()
        } else {
          setSettings((prev) => ({ ...prev, ...formRef.current.getData() }))
        }

        incrementStep()
      }
    })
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
  const themeClass = darkMode ? 'dark' : 'light'

  return (
    <Fragment>
      {renderTrigger ? (
        renderTrigger(toggleIsUnfrackOpen)
      ) : (
        <Tooltip text={!connected ? 'Wallet must be connected to process a new airdrop' : ''}>
          <Button
            variant='primary'
            onClick={() => {
              // toggleIsOpen()
              toggleIsUnfrackOpen()
            }}
            disabled={!connected}
          >
            <PlusIcon fill={!connected ? theme.text.secondary : theme.text.primary} size={20} />
            {'New Airdrop'}
          </Button>
        </Tooltip>
      )}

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

                <SummaryLayout>
                  <div className='mx-auto flex w-full max-w-[680px] flex-col items-center gap-4'>
                    {step === 1 ? (
                      <AirdropMethod ref={formRef} defaultData={settings} />
                    ) : settings.airdropMethod === AirdropMethodType.HolderSnapshot ? (
                      <HoldersJourney
                        ref={formRef}
                        step={step}
                        defaultData={settings}
                        payoutRecipients={payoutRecipients}
                        setPayoutRecipients={setPayoutRecipients}
                      />
                    ) : settings.airdropMethod === AirdropMethodType.DelegatorSnapshot ? (
                      <DelegatorsJourney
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

                <div className='flex min-h-[60px] shrink-0 items-center gap-2.5 border-t border-line px-[18px] py-3'>
                  <UiButton size='lg' variant='ghost' onClick={toggleIsWarningOpen}>
                    Cancel
                  </UiButton>
                  <span className='flex-1' />
                  <UiButton size='lg' disabled={backDisabled} onClick={decrementStep}>
                    Back
                  </UiButton>
                  <UiButton size='lg' variant='primary' kbd={String.fromCodePoint(0x21b5)} disabled={nextDisabled} onClick={onNext}>
                    {nextIsComplete ? 'Finish' : 'Next'}
                  </UiButton>
                </div>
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
