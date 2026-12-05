'use client'

import { useRef, useState, type ReactNode } from 'react'
import { cn } from './cn'
import { UploadIcon } from './icons'

export type FileDropProps = {
  onFiles: (files: File[]) => void
  /** Same as <input accept>, e.g. `.xlsx,.csv`. Also shown to the user when no hint is given. */
  accept?: string
  multiple?: boolean
  disabled?: boolean
  label?: ReactNode
  hint?: ReactNode
  className?: string
}

/** Click, Enter/Space or drag-and-drop to pick files. Validation is the caller's. */
export function FileDrop({ onFiles, accept, multiple, disabled, label = 'Drop a file here or browse', hint, className }: FileDropProps) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)

  const take = (list: FileList | null) => {
    const files = Array.from(list ?? [])
    if (files.length) onFiles(multiple ? files : files.slice(0, 1))
  }

  return (
    <>
      <button
        type='button'
        disabled={disabled}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          if (!disabled) setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          if (!disabled) take(e.dataTransfer.files)
        }}
        className={cn(
          'flex w-full flex-col items-center justify-center gap-2 rounded-[10px] border border-dashed px-6 py-8 text-center transition-colors disabled:opacity-55',
          over ? 'border-accent bg-accent-soft' : 'border-line bg-surface-2 hover:border-muted/60',
          className,
        )}
      >
        <UploadIcon className={over ? 'text-accent' : 'text-muted'} />
        <span className='font-medium text-fg'>{label}</span>
        {(hint || accept) && <span className='text-xs text-muted'>{hint ?? accept}</span>}
      </button>
      {/* `hidden!`: the unlayered `input { all: unset }` rule in app/globals.css would otherwise beat the hidden attribute. */}
      <input
        ref={input}
        type='file'
        hidden
        tabIndex={-1}
        accept={accept}
        multiple={multiple}
        className='hidden!'
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ''
        }}
      />
    </>
  )
}
