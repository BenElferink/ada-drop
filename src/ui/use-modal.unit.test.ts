import { describe, expect, it, vi } from 'vitest'
import { createModalHandlers } from './use-modal'

const dialog = { showModal: vi.fn() }
const inner = {}

function setup(over: Partial<{ open: boolean; dismissible: boolean }> = {}) {
  const onClose = vi.fn()
  const h = createModalHandlers({ open: true, dismissible: true, onClose, ...over }, { current: false })
  return { h, onClose }
}

const on = (target: unknown) => ({ target, currentTarget: dialog })

describe('createModalHandlers', () => {
  it('closes on a press that starts and ends on the backdrop', () => {
    const { h, onClose } = setup()
    h.onPointerDown(on(dialog))
    h.onClick(on(dialog))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('stays open when a drag starts inside and is released over the backdrop', () => {
    const { h, onClose } = setup()
    h.onPointerDown(on(inner))
    h.onClick(on(dialog))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('stays open when a drag starts on the backdrop and ends inside', () => {
    const { h, onClose } = setup()
    h.onPointerDown(on(dialog))
    h.onClick(on(inner))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('does not reuse an earlier backdrop press for a later click', () => {
    const { h, onClose } = setup()
    h.onPointerDown(on(dialog))
    h.onClick(on(inner))
    h.onClick(on(dialog)) // e.g. a keyboard-triggered click with no pointerdown
    expect(onClose).not.toHaveBeenCalled()
  })

  it('ignores backdrop presses and Escape when not dismissible', () => {
    const { h, onClose } = setup({ dismissible: false })
    const preventDefault = vi.fn()
    h.onPointerDown(on(dialog))
    h.onClick(on(dialog))
    h.onCancel({ preventDefault })
    expect(onClose).not.toHaveBeenCalled()
    expect(preventDefault).toHaveBeenCalled()
  })

  it('reports Escape through onClose instead of letting the browser close it', () => {
    const { h, onClose } = setup()
    const preventDefault = vi.fn()
    h.onCancel({ preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('syncs a native close (form method=dialog) back to React', () => {
    const { h, onClose } = setup()
    h.onClose({ currentTarget: dialog })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('does not call onClose again when React closed it (open=false)', () => {
    const { h, onClose } = setup({ open: false })
    h.onClose({ currentTarget: dialog })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('reopens a non-dismissible dialog the browser closed', () => {
    dialog.showModal.mockClear()
    const { h, onClose } = setup({ dismissible: false })
    h.onClose({ currentTarget: dialog })
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog.showModal).toHaveBeenCalledOnce()
  })
})
