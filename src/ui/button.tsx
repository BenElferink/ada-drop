import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { cn } from './cn'
import { Kbd } from './kbd'
import { Spinner } from './spinner'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent font-semibold text-on-accent hover:bg-accent/90',
  secondary: 'border border-line bg-surface text-fg hover:bg-hover',
  ghost: 'text-muted hover:bg-hover hover:text-fg',
  danger: 'bg-danger font-semibold text-on-danger hover:bg-danger/90',
}

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-7 gap-1.5 rounded-md px-2.5 text-xs',
  md: 'h-8 gap-2 rounded-lg px-3',
  lg: 'h-[34px] gap-2 rounded-lg px-3.5',
}

const ICON_SIZES: Record<ButtonSize, string> = {
  sm: 'size-7 rounded-md',
  md: 'size-8 rounded-lg',
  lg: 'size-[34px] rounded-lg',
}

/** Class string for things that should look like a button but aren't one (e.g. a Next `<Link>`). */
export function buttonClass({ variant = 'secondary', size = 'md', icon, className }: { variant?: ButtonVariant; size?: ButtonSize; icon?: boolean; className?: string } = {}) {
  return cn(
    'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium transition-colors disabled:opacity-55 [&_svg]:shrink-0',
    VARIANTS[variant],
    icon ? ICON_SIZES[size] : SIZES[size],
    className,
  )
}

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: ButtonSize
  /** Shows a spinner and disables the button. 'overlay' puts it over the label, so the width stays. */
  loading?: boolean | 'overlay'
  /** Keyboard shortcut hint rendered inside the button, e.g. `↵` or `N`. */
  kbd?: string
  leading?: ReactNode
  /** Square, icon-only sizing. Prefer <IconButton>, which also requires an aria-label. */
  icon?: boolean
  ref?: Ref<HTMLButtonElement>
}

export function Button({ variant = 'secondary', size = 'md', icon, loading, kbd, leading, disabled, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || !!loading}
      aria-busy={!!loading || undefined}
      className={buttonClass({ variant, size, icon, className: cn(loading === 'overlay' && 'relative', className) })}
      {...rest}
    >
      {loading === 'overlay' ? (
        <>
          <Spinner className='absolute inset-0 m-auto' />
          {/* transparent, not hidden: the label still names the button */}
          <span className='opacity-0'>{children}</span>
        </>
      ) : (
        <>
          {loading ? <Spinner /> : leading}
          {children}
        </>
      )}
      {kbd && <Kbd tone={variant === 'primary' || variant === 'danger' ? 'inverse' : 'default'}>{kbd}</Kbd>}
    </button>
  )
}

export type IconButtonProps = Omit<ButtonProps, 'kbd' | 'leading' | 'icon' | 'aria-label'> & {
  /** Required: icon-only buttons need an accessible name. */
  'aria-label': string
}

export function IconButton(props: IconButtonProps) {
  return <Button icon {...props} />
}
