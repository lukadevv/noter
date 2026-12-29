/**
 * A drawing, and everything that can be done to one without a screen.
 *
 * A drawing is an immutable list of items in stacking order. Changing it always
 * produces a new list that reuses the untouched items, so undo is keeping the
 * old list and a renderer can tell what changed by identity.
 */

export type Point = readonly [number, number]
/** Left, top, right, bottom. */
export type Bounds = readonly [number, number, number, number]

export const SKETCH_COLORS = ['ink', 'red', 'amber', 'green', 'blue', 'violet'] as const
export type SketchColor = (typeof SKETCH_COLORS)[number]

export const SKETCH_WIDTHS = [2, 4, 8] as const

export interface Stroke {
  kind: 'stroke'
  id: number
  color: SketchColor
  width: number
  points: Point[]
}

export interface Box {
  kind: 'box'
  id: number
  color: SketchColor
  x: number
  y: number
  w: number
  h: number
  text: string
}

export interface Label {
  kind: 'label'
  id: number
  color: SketchColor
  x: number
  y: number
  text: string
}

/** An arrow end: hooked to a box, which it then follows, or loose at a point. */
export type ArrowEnd = { box: number } | { x: number; y: number }

export interface Arrow {
  kind: 'arrow'
  id: number
  color: SketchColor
  width: number
  from: ArrowEnd
  to: ArrowEnd
}

export type SketchItem = Stroke | Box | Label | Arrow
export type SketchIndex = Map<number, SketchItem>

/**
 * One font for every drawing, whatever font the interface uses: sizes and line
 * breaks are part of the drawing and must not move when a setting changes.
 */
export const SKETCH_FONT =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
export const BOX_FONT = { size: 15, line: 20 } as const
export const LABEL_FONT = { size: 18, line: 24 } as const
export const BOX_PADDING = 12
export const MIN_BOX = { w: 64, h: 44 } as const

let ruler: CanvasRenderingContext2D | null | undefined

/** The width of a line of text, in drawing units. */
export function measure(text: string, size: number): number {
  if (ruler === undefined) {
    ruler = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  }
  // Without a canvas (tests, a hardened browser), an average width is close enough.
  if (!ruler) return text.length * size * 0.55
  ruler.font = `${size}px ${SKETCH_FONT}`
  return ruler.measureText(text).width
}

const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1])

function unit(x: number, y: number): Point {
  const length = Math.hypot(x, y) || 1
  return [x / length, y / length]
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const length = dx * dx + dy * dy
  const along = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0
  return Math.hypot(p[0] - a[0] - along * dx, p[1] - a[1] - along * dy)
}

/** Ramer-Douglas-Peucker: drops the points that do not change the shape. */
export function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length < 3) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const pending: [number, number][] = [[0, points.length - 1]]
  while (pending.length > 0) {
    const [start, end] = pending.pop()!
    let farthest = 0
    let at = 0
    for (let i = start + 1; i < end; i++) {
      const d = distanceToSegment(points[i]!, points[start]!, points[end]!)
      if (d > farthest) {
        farthest = d
        at = i
      }
    }
    if (farthest > tolerance) {
      keep[at] = 1
      pending.push([start, at], [at, end])
    }
  }
  return points.filter((_, i) => keep[i])
}

/**
 * Turns the raw points of a gesture into a stroke worth storing: simplified and
 * snapped to half units. Drawing while zoomed in keeps proportionally more detail.
 */
export function toStroke(raw: Point[], zoom = 1): Point[] {
  const out: Point[] = []
  for (const [x, y] of simplify(raw, 0.7 / Math.max(zoom, 0.5))) {
    const point: Point = [Math.round(x * 2) / 2, Math.round(y * 2) / 2]
    const last = out[out.length - 1]
    if (!last || last[0] !== point[0] || last[1] !== point[1]) out.push(point)
  }
  return out
}

/**
 * How many of `chars`, from `start`, fit in `max`; at least one. Tries longer and
 * longer runs and then narrows down, so an endless word costs what its lines do.
 */
function fitting(chars: string[], start: number, max: number, size: number): number {
  let count = 1
  let step = 1
  const fits = (n: number) =>
    measure(
      chars
        .slice(start, start + n)
        .join('')
        .trimEnd(),
      size,
    ) <= max
  while (start + count < chars.length && fits(count + step)) {
    count += step
    step *= 2
  }
  for (; step >= 1; step = Math.floor(step / 2)) {
    if (start + count + step <= chars.length && fits(count + step)) count += step
  }
  return Math.min(count, chars.length - start)
}

/** Splits text into the lines that fit in `max`, breaking words only when it must. */
export function wrapText(text: string, max: number, size: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (let word of paragraph.split(/(?<=\s)/)) {
      if (line && measure((line + word).trimEnd(), size) > max) {
        lines.push(line)
        line = ''
      }
      if (!line && word.length > 1 && measure(word.trimEnd(), size) > max) {
        // By code point, so an emoji is never cut in half.
        const chars = [...word]
        let start = 0
        for (;;) {
          const count = fitting(chars, start, max, size)
          if (start + count >= chars.length) break
          lines.push(chars.slice(start, start + count).join(''))
          start += count
        }
        word = chars.slice(start).join('')
      }
      line += word
    }
    lines.push(line)
  }
  return lines
}

const lineCache = new WeakMap<Box, string[]>()

export function boxLines(box: Box): string[] {
  let lines = lineCache.get(box)
  if (!lines) {
    lines = wrapText(box.text, box.w - BOX_PADDING * 2, BOX_FONT.size)
    lineCache.set(box, lines)
  }
  return lines
}

/**
 * The height a box is drawn at. Never less than its text needs: the same words
 * can take one line more on a device whose system font is wider.
 */
export function boxHeight(box: Box): number {
  return Math.max(box.h, boxLines(box).length * BOX_FONT.line + BOX_PADDING * 2)
}

/** Gap between a box and the arrows hooked to it. */
const HOOK_GAP = 5

type Rect = { x: number; y: number; w: number; h: number }

function hook(rect: Rect, normal: Point): Point {
  return normal[0]
    ? [normal[0] > 0 ? rect.x + rect.w + HOOK_GAP : rect.x - HOOK_GAP, rect.y + rect.h / 2]
    : [rect.x + rect.w / 2, normal[1] > 0 ? rect.y + rect.h + HOOK_GAP : rect.y - HOOK_GAP]
}

function endRect(end: ArrowEnd, index: SketchIndex): { rect: Rect; hooked: boolean } {
  if ('box' in end) {
    const box = index.get(end.box)
    if (box?.kind === 'box')
      return { rect: { x: box.x, y: box.y, w: box.w, h: boxHeight(box) }, hooked: true }
    return { rect: { x: 0, y: 0, w: 0, h: 0 }, hooked: false }
  }
  return { rect: { x: end.x, y: end.y, w: 0, h: 0 }, hooked: false }
}

/** An arrow as a bezier: start, two controls, end. Hooked ends leave their box squarely. */
export function arrowCurve(arrow: Arrow, index: SketchIndex): [Point, Point, Point, Point] {
  const a = endRect(arrow.from, index)
  const b = endRect(arrow.to, index)
  const dx = b.rect.x + b.rect.w / 2 - a.rect.x - a.rect.w / 2
  const dy = b.rect.y + b.rect.h / 2 - a.rect.y - a.rect.h / 2
  const sideways = Math.abs(dx) - (a.rect.w + b.rect.w) / 2 > Math.abs(dy) - (a.rect.h + b.rect.h) / 2
  const normal: Point = sideways ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dy) || 1]

  const start: Point = a.hooked ? hook(a.rect, normal) : [a.rect.x, a.rect.y]
  const end: Point = b.hooked ? hook(b.rect, [-normal[0], -normal[1]]) : [b.rect.x, b.rect.y]
  const reach = distance(start, end) * 0.42
  const straight = unit(end[0] - start[0], end[1] - start[1])
  const leave = a.hooked ? normal : straight
  const arrive = b.hooked ? normal : straight
  return [
    start,
    [start[0] + leave[0] * reach, start[1] + leave[1] * reach],
    [end[0] - arrive[0] * reach, end[1] - arrive[1] * reach],
    end,
  ]
}

function curvePoints([p, c, d, q]: [Point, Point, Point, Point], steps = 18): Point[] {
  return Array.from({ length: steps + 1 }, (_, i): Point => {
    const t = i / steps
    const s = 1 - t
    const at = (k: 0 | 1) =>
      s * s * s * p[k] + 3 * s * s * t * c[k] + 3 * s * t * t * d[k] + t * t * t * q[k]
    return [at(0), at(1)]
  })
}

export function indexOf(items: SketchItem[]): SketchIndex {
  return new Map(items.map((item) => [item.id, item]))
}

export function boundsOf(item: SketchItem, index: SketchIndex): Bounds {
  if (item.kind === 'box') return [item.x, item.y, item.x + item.w, item.y + boxHeight(item)]
  if (item.kind === 'label') {
    const lines = item.text.split('\n')
    const width = Math.max(8, ...lines.map((line) => measure(line, LABEL_FONT.size)))
    return [item.x, item.y, item.x + width, item.y + lines.length * LABEL_FONT.line]
  }
  const points = item.kind === 'stroke' ? item.points : curvePoints(arrowCurve(item, index))
  const half = item.width / 2
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of points) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  return [left - half, top - half, right + half, bottom + half]
}

/** The area the whole drawing takes, or null when there is nothing in it. */
export function extentOf(items: SketchItem[], index = indexOf(items)): Bounds | null {
  if (items.length === 0) return null
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const item of items) {
    const [a, b, c, d] = boundsOf(item, index)
    left = Math.min(left, a)
    top = Math.min(top, b)
    right = Math.max(right, c)
    bottom = Math.max(bottom, d)
  }
  return [left, top, right, bottom]
}

/** Whether a point lands on an item. Lines are given `slack` on both sides. */
export function touches(item: SketchItem, at: Point, slack: number, index: SketchIndex): boolean {
  if (item.kind === 'box' || item.kind === 'label') {
    const [left, top, right, bottom] = boundsOf(item, index)
    return at[0] >= left - 2 && at[0] <= right + 2 && at[1] >= top - 2 && at[1] <= bottom + 2
  }
  const points = item.kind === 'stroke' ? item.points : curvePoints(arrowCurve(item, index))
  const reach = item.width / 2 + slack
  if (points.length === 1) return distance(points[0]!, at) <= reach
  return points.some((p, i) => i > 0 && distanceToSegment(at, points[i - 1]!, p) <= reach)
}

/** The topmost item under a point. */
export function itemAt(
  items: SketchItem[],
  at: Point,
  slack: number,
  index = indexOf(items),
): SketchItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    if (touches(items[i]!, at, slack, index)) return items[i]!
  }
  return null
}

/** The topmost box at a point or just outside it, for hooking arrows. */
export function boxAt(items: SketchItem[], [x, y]: Point, margin = 10): Box | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind !== 'box') continue
    const inside =
      x >= item.x - margin &&
      x <= item.x + item.w + margin &&
      y >= item.y - margin &&
      y <= item.y + boxHeight(item) + margin
    if (inside) return item
  }
  return null
}

/** Moves the chosen items. Arrows hooked to a box need no moving: they follow it. */
export function moveItems(
  items: SketchItem[],
  ids: ReadonlySet<number>,
  dx: number,
  dy: number,
): SketchItem[] {
  if (dx === 0 && dy === 0) return items
  const shift = (end: ArrowEnd): ArrowEnd => ('box' in end ? end : { x: end.x + dx, y: end.y + dy })
  return items.map((item) => {
    if (!ids.has(item.id)) return item
    if (item.kind === 'stroke') {
      return { ...item, points: item.points.map(([x, y]): Point => [x + dx, y + dy]) }
    }
    if (item.kind === 'arrow') {
      if ('box' in item.from && 'box' in item.to) return item
      return { ...item, from: shift(item.from), to: shift(item.to) }
    }
    return { ...item, x: item.x + dx, y: item.y + dy }
  })
}

/** Removes the chosen items, and the arrows that would be left hooked to nothing. */
export function removeItems(items: SketchItem[], ids: ReadonlySet<number>): SketchItem[] {
  const gone = (end: ArrowEnd) => 'box' in end && ids.has(end.box)
  return items.filter(
    (item) => !ids.has(item.id) && !(item.kind === 'arrow' && (gone(item.from) || gone(item.to))),
  )
}

export type Side = 'right' | 'bottom' | 'left' | 'top'
export const SIDES: Record<Side, Point> = { right: [1, 0], bottom: [0, 1], left: [-1, 0], top: [0, -1] }

/** Where a new box goes on one side of another, stepping past the boxes already there. */
export function placeBeside(
  items: SketchItem[],
  from: Box,
  side: Side,
  size: { w: number; h: number },
): { x: number; y: number } {
  const [nx, ny] = SIDES[side]
  const height = boxHeight(from)
  let x = nx ? (nx > 0 ? from.x + from.w + 80 : from.x - 80 - size.w) : from.x + (from.w - size.w) / 2
  let y = ny ? (ny > 0 ? from.y + height + 64 : from.y - 64 - size.h) : from.y + (height - size.h) / 2
  const boxes = items.filter((item): item is Box => item.kind === 'box')
  const taken = () =>
    boxes.some(
      (box) =>
        box.x < x + size.w + 14 &&
        box.x + box.w + 14 > x &&
        box.y < y + size.h + 14 &&
        box.y + boxHeight(box) + 14 > y,
    )
  for (let tries = 0; tries < 60 && taken(); tries++) {
    if (nx) y += size.h + 20
    else x += size.w + 24
  }
  return { x: Math.round(x), y: Math.round(y) }
}
