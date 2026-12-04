'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from './cn'

export type NeonTailProps = {
  /** Glide speed along the border, in px per second. The same speed on any size. Default 140. */
  speed?: number
  /** Length of the fading tail behind the head, in px (capped at half the path). Default 96. */
  tail?: number
  /** 0–1: how bright the light is. Default 0.85. */
  intensity?: number
  /** true (default): laps forever. false: one lap, then the light leaves the frame. */
  loop?: boolean
  /** 'always' (default) runs on mount. 'hover' runs only while the parent is hovered or keyboard-focused. */
  trigger?: 'always' | 'hover'
  /** Seconds before the first lap. */
  delay?: number
  /** 'frame' follows the whole (rounded) border. A side sweeps that border only: top to bottom, or left to right. */
  shape?: NeonShape
  /**
   * 'border' (default) draws on the border line itself.
   * 'inside' draws just inside it: use it when the parent clips its content (`overflow: hidden`),
   * which would cut off a light drawn on the border.
   */
  edge?: 'border' | 'inside'
  className?: string
}

export type NeonShape = 'frame' | 'left' | 'right' | 'top' | 'bottom'

type Geometry = { left: number; top: number; width: number; height: number; d: string; length: number }

// The tail is several dashes that all end at the head; the overlap makes the light fade towards the back.
const TAIL_LAYERS = [1, 5 / 6, 4 / 6, 3 / 6, 2 / 6, 1 / 6]
const HEAD = 8 // px
const THIN = 1.5 // px stroke

const px = (v: string) => parseFloat(v) || 0

type Size = { w: number; h: number }

/**
 * The SVG covers the parent's border box ('border') or its padding box ('inside', so a clipping
 * parent gets no overflow from it). Radii are read as px: one value per corner, from the top-left one.
 */
function measure(host: HTMLElement, shape: NeonShape, edge: 'border' | 'inside', size?: Size): Geometry | null {
  const s = getComputedStyle(host)
  const bl = px(s.borderLeftWidth)
  const bt = px(s.borderTopWidth)
  const br = px(s.borderRightWidth)
  const bb = px(s.borderBottomWidth)
  // layout size, not scaled or moved by an opening transform; fractional when the observer gives it
  const w = size?.w ?? host.offsetWidth
  const h = size?.h ?? host.offsetHeight
  if (!w || !h) return null
  const inside = edge === 'inside'
  // origin of the SVG, in border-box coordinates
  const ox = inside ? bl : 0
  const oy = inside ? bt : 0
  const box = inside ? { left: 0, top: 0, width: w - bl - br, height: h - bt - bb } : { left: -bl, top: -bt, width: w, height: h }
  if (box.width <= 0 || box.height <= 0) return null
  // distance from the outer edge to the line: the middle of the border, or just inside it
  const at = (bw: number) => (inside ? bw + THIN / 2 : bw / 2)

  if (shape === 'left') return { ...box, d: `M${at(bl) - ox} 0V${box.height}`, length: box.height }
  if (shape === 'right') return { ...box, d: `M${w - at(br) - ox} 0V${box.height}`, length: box.height }
  if (shape === 'top') return { ...box, d: `M0 ${at(bt) - oy}H${box.width}`, length: box.width }
  if (shape === 'bottom') return { ...box, d: `M0 ${h - at(bb) - oy}H${box.width}`, length: box.width }

  const inset = at(bl)
  const iw = w - 2 * inset
  const ih = h - 2 * inset
  if (iw <= 0 || ih <= 0) return null
  const r = Math.max(0, Math.min(px(s.borderTopLeftRadius) - inset, iw / 2, ih / 2))
  const x0 = inset - ox
  const y0 = inset - oy
  const x1 = w - inset - ox
  const y1 = h - inset - oy
  const a = `A${r} ${r} 0 0 1`
  const d =
    `M${x0 + r} ${y0}H${x1 - r}${a} ${x1} ${y0 + r}V${y1 - r}${a} ${x1 - r} ${y1}` +
    `H${x0 + r}${a} ${x0} ${y1 - r}V${y0 + r}${a} ${x0 + r} ${y0}Z`
  return { ...box, d, length: 2 * (iw + ih) - 8 * r + 2 * Math.PI * r }
}

const same = (a: Geometry, b: Geometry) =>
  a.d === b.d && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height

/**
 * A short accent light with a fading tail that glides along its parent's border. Decorative only.
 *
 * Put it as the last child of an element with `position: relative` (or any positioned element).
 * It reads the parent's size, border widths and corner radius (px), and adds no layout.
 * Off under `prefers-reduced-motion`; paused while the tab is hidden or the parent is off screen.
 */
export function NeonTail({ speed = 140, tail = 96, intensity = 0.85, loop = true, trigger = 'always', delay = 0, shape = 'frame', edge = 'border', className }: NeonTailProps) {
  const ref = useRef<SVGSVGElement>(null)
  const [geo, setGeo] = useState<Geometry | null>(null)

  // Geometry: once, then on resize only (never per frame).
  useLayoutEffect(() => {
    const host = ref.current?.parentElement
    if (!host) return
    const update = (size?: Size) =>
      setGeo((prev) => {
        const next = measure(host, shape, edge, size)
        return prev && next && same(prev, next) ? prev : next
      })
    update()
    const ro = new ResizeObserver(([entry]) => {
      const b = entry.borderBoxSize?.[0]
      update(b ? { w: b.inlineSize, h: b.blockSize } : undefined)
    })
    ro.observe(host)
    return () => ro.disconnect()
  }, [shape, edge])

  // Pause while off screen or while the tab is hidden.
  useLayoutEffect(() => {
    const svg = ref.current
    const host = svg?.parentElement
    if (!svg || !host) return
    let onScreen = true
    const sync = () => svg.toggleAttribute('data-paused', !onScreen || document.hidden)
    const io = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting
      sync()
    })
    io.observe(host)
    document.addEventListener('visibilitychange', sync)
    return () => {
      io.disconnect()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  let paths = null
  let duration = 0
  if (geo) {
    const tailPx = Math.min(tail, geo.length / 2)
    // pathLength makes dash sizes independent of the element's size. The keyframes always move the
    // dashes by 100 units: one full lap when looping, or a lap plus the tail when it runs once, so the
    // tail leaves the frame instead of stopping on it.
    const units = loop ? 100 : 100 / (1 + tailPx / geo.length)
    const period = loop ? 100 : 200 // one dash per lap; 200 keeps the next dash off the path when it runs once
    const toUnits = (p: number) => (p / geo.length) * units
    // Dash pattern "0 gap len 0": the dash ends exactly where the pattern repeats, so every layer's
    // leading edge (the head) sits at the same point. (An even count, so the browser doesn't repeat it with dash and gap swapped.)
    const dash = (len: number) => `0 ${period - toUnits(len)} ${toUnits(len)} 0`
    duration = (geo.length + (loop ? 0 : tailPx)) / speed

    paths = (
      <>
        <path d={geo.d} pathLength={units} strokeDasharray={dash(tailPx * 0.5)} className='neon-glow' />
        {TAIL_LAYERS.map((f) => (
          <path key={f} d={geo.d} pathLength={units} strokeDasharray={dash(tailPx * f)} className='neon-trail' />
        ))}
        <path d={geo.d} pathLength={units} strokeDasharray={dash(Math.min(HEAD, tailPx))} className='neon-head' />
      </>
    )
  }

  return (
    <svg
      ref={ref}
      aria-hidden='true'
      focusable='false'
      data-trigger={trigger}
      className={cn('neon-tail', className)}
      style={{
        left: geo?.left,
        top: geo?.top,
        width: geo?.width ?? 0,
        height: geo?.height ?? 0,
        ['--neon-duration' as string]: `${duration}s`,
        ['--neon-delay' as string]: `${delay}s`,
        ['--neon-iterations' as string]: loop ? 'infinite' : '1',
      }}
    >
      <g opacity={Math.max(0, Math.min(1, intensity))}>{paths}</g>
    </svg>
  )
}
