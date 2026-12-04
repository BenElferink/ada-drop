import { cn } from './cn'

/** Round token avatar: an image when there is one, else 1–2 letters on a color. */
export function TokenMark({ label, color = '#2563EB', src, size = 20, className }: { label: string; color?: string; src?: string; size?: number; className?: string }) {
  const style = { width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.45)) }
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt='' style={style} className={cn('shrink-0 rounded-full object-cover', className)} />
  }
  return (
    <span aria-hidden='true' style={{ ...style, background: color }} className={cn('grid shrink-0 place-items-center rounded-full font-bold text-white', className)}>
      {label.slice(0, 2)}
    </span>
  )
}
