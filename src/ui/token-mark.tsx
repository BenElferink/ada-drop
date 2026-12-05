import { cn } from './cn'

/** Round token avatar: an image when there is one, else 1–2 letters on a color. */
export function TokenMark({ label, color = '#2563EB', src, size = 20, className }: { label: string; color?: string; src?: string; size?: number; className?: string }) {
  // A lone ₳ is a narrow glyph: it fills more of the circle than two letters can.
  const isAda = label === '₳'
  const scale = isAda ? 0.75 : 0.45
  const style = { width: size, height: size, fontSize: Math.max(8, Math.round(size * scale)) }
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt='' style={style} className={cn('shrink-0 rounded-full object-cover', className)} />
  }
  return (
    <span aria-hidden='true' style={{ ...style, background: color }} className={cn('grid shrink-0 place-items-center rounded-full leading-none text-white', isAda ? 'font-medium' : 'font-bold', className)}>
      {label.slice(0, 2)}
    </span>
  )
}
