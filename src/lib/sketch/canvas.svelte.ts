/* eslint-disable svelte/prefer-svelte-reactivity -- sets are replaced here, never changed once shared */
/**
 * The full-screen canvas without its markup: the drawing being edited, the view
 * over it, and what every gesture and key does.
 *
 * One finger or the left button uses the tool in hand; two fingers, the wheel or
 * space move the paper. Each finished gesture is one undo step and is handed to
 * `save` at once, so closing the app in the middle of a drawing loses nothing.
 */
import {
  BOX_FONT,
  BOX_PADDING,
  LABEL_FONT,
  MIN_BOX,
  SIDES,
  boundsOf,
  boxAt,
  boxHeight,
  boxLines,
  extentOf,
  indexOf,
  itemAt,
  moveItems,
  placeBeside,
  removeItems,
  toStroke,
  touches,
  type Arrow,
  type ArrowEnd,
  type Bounds,
  type Box,
  type Point,
  type Side,
  type SketchColor,
  type SketchItem,
} from './model'
import { formatSketch, nextId, parseSketch } from './text'

export const SKETCH_TOOLS = ['select', 'pen', 'box', 'arrow', 'text', 'eraser'] as const
export type SketchTool = (typeof SKETCH_TOOLS)[number]

/** Screen = drawing * zoom + offset. */
export interface Viewport {
  x: number
  y: number
  zoom: number
}

interface GestureStart {
  /** Where it began, on screen and in the drawing. */
  screen: Point
  origin: Point
  before: SketchItem[]
  touch: boolean
  /** It went far enough to be a drag rather than a tap. */
  moved: boolean
}

type Gesture = GestureStart &
  (
    | { kind: 'pan'; view: Viewport; tap: boolean }
    | { kind: 'pinch'; view: Viewport; span: number; middle: Point }
    | { kind: 'pen'; points: Point[] }
    | { kind: 'eraser'; last: Point }
    | { kind: 'box'; id: number }
    | { kind: 'text' }
    | { kind: 'arrow'; id: number; from: ArrowEnd }
    | { kind: 'link'; id: number; from: Box; side: Side }
    | { kind: 'resize'; box: Box }
    | { kind: 'move'; item: SketchItem }
    | { kind: 'marquee'; keep: ReadonlySet<number> }
  )

const NONE: ReadonlySet<number> = new Set()
const MIN_ZOOM = 0.1
const MAX_ZOOM = 8
const NEW_BOX = { w: 160, h: 60 }
const MAX_UNDO = 200
/** Room for the bars at the top and the bottom. */
const BARS = { top: 76, bottom: 92 }

const clampZoom = (zoom: number): number => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom))
const rounded = ([x, y]: Point): { x: number; y: number } => ({ x: Math.round(x), y: Math.round(y) })
const apart = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1])

export class SketchCanvas {
  items = $state.raw<SketchItem[]>([])
  selection = $state.raw<ReadonlySet<number>>(NONE)
  tool = $state<SketchTool>('select')
  color = $state<SketchColor>('ink')
  width = $state(2)
  view = $state.raw<Viewport>({ x: 0, y: 0, zoom: 1 })
  size = $state.raw({ w: 0, h: 0 })

  /** The box or label whose words are being typed. */
  editing = $state<number | null>(null)
  /** Points of the stroke under the pen. */
  ink = $state.raw<Point[] | null>(null)
  /** What the eraser went over so far. */
  erasing = $state.raw<ReadonlySet<number>>(NONE)
  /** The box an arrow would hook to if it were let go now. */
  target = $state<number | null>(null)
  /** The selection rectangle, on screen. */
  marquee = $state.raw<Bounds | null>(null)
  dragging = $state(false)
  panning = $state(false)
  /** Space is held: the next drag moves the paper. */
  spaceHeld = $state(false)

  index = $derived(indexOf(this.items))
  selected = $derived(
    this.selection.size === 1 ? (this.items.find((item) => this.selection.has(item.id)) ?? null) : null,
  )

  #past = $state.raw<SketchItem[][]>([])
  #future = $state.raw<SketchItem[][]>([])
  canUndo = $derived(this.#past.length > 0)
  canRedo = $derived(this.#future.length > 0)

  readOnly = $state(false)

  #text = ''
  #unknown: string[] = []
  #gesture = $state.raw<Gesture | null>(null)
  busy = $derived(this.#gesture !== null)
  #pointers = new Map<number, Point>()
  #beforeTyping: SketchItem[] = []
  #typingTimer: ReturnType<typeof setTimeout> | undefined
  #lastTap: { time: number; at: Point } | null = null
  /** A stylus was used: from then on fingers and palms only move the paper. */
  #penSeen = false

  constructor(
    readonly save: (text: string) => void,
    /** Whether the main pointer is a finger, which needs larger targets. */
    readonly coarse: boolean,
  ) {}

  /** Takes the drawing from the note, unless it is the one this canvas just wrote. */
  load(text: string): void {
    if (text === this.#text) return
    this.abort()
    clearTimeout(this.#typingTimer)
    this.editing = null
    const parsed = parseSketch(text)
    this.#text = text
    this.#unknown = parsed.unknown
    this.items = parsed.items
    this.selection = NONE
    this.#past = []
    this.#future = []
  }

  // ---------------------------------------------------------------- history

  #store(): void {
    clearTimeout(this.#typingTimer)
    const text = formatSketch(this.items, this.#unknown)
    if (text === this.#text) return
    this.#text = text
    this.save(text)
  }

  /** Makes everything since `before` one undo step, and stores it. */
  #commit(before: SketchItem[]): void {
    // Moving an arrow hooked at both ends, for one, leaves everything as it was.
    const changed = before.length !== this.items.length || this.items.some((item, i) => item !== before[i])
    if (changed) {
      this.#past = [...this.#past.slice(1 - MAX_UNDO), before]
      this.#future = []
    }
    this.#store()
  }

  #change(next: SketchItem[]): void {
    const before = this.items
    this.items = next
    this.#commit(before)
  }

  undo(): void {
    this.endText()
    const before = this.#past.at(-1)
    if (!before || this.readOnly) return
    this.#future = [...this.#future, this.items]
    this.#past = this.#past.slice(0, -1)
    this.#restore(before)
  }

  redo(): void {
    this.endText()
    const after = this.#future.at(-1)
    if (!after || this.readOnly) return
    this.#past = [...this.#past, this.items]
    this.#future = this.#future.slice(0, -1)
    this.#restore(after)
  }

  #restore(items: SketchItem[]): void {
    this.abort()
    this.items = items
    this.selection = new Set([...this.selection].filter((id) => this.index.has(id)))
    this.#store()
  }

  #nextId(): number {
    return nextId({ items: this.items, unknown: this.#unknown })
  }

  // ------------------------------------------------------------------- view

  toDrawing([x, y]: Point): Point {
    return [(x - this.view.x) / this.view.zoom, (y - this.view.y) / this.view.zoom]
  }

  /** An area of the drawing, as a rectangle on screen grown by `margin`. */
  onScreen([left, top, right, bottom]: Bounds, margin = 0) {
    const { x, y, zoom } = this.view
    return {
      x: left * zoom + x - margin,
      y: top * zoom + y - margin,
      width: (right - left) * zoom + margin * 2,
      height: (bottom - top) * zoom + margin * 2,
    }
  }

  /** Zooms keeping whatever is at `at` (the middle, by default) where it is. */
  zoomTo(zoom: number, at: Point = [this.size.w / 2, this.size.h / 2]): void {
    const [x, y] = this.toDrawing(at)
    const next = clampZoom(zoom)
    this.view = { x: at[0] - x * next, y: at[1] - y * next, zoom: next }
  }

  fit(): void {
    const { w, h } = this.size
    const extent = extentOf(this.items, this.index)
    if (!extent) {
      this.view = { x: w / 2, y: h / 2, zoom: 1 }
      return
    }
    const [left, top, right, bottom] = extent
    const side = Math.min(48, w * 0.06)
    const room = { w: w - side * 2, h: h - BARS.top - BARS.bottom }
    const zoom = Math.max(
      MIN_ZOOM,
      Math.min(1.25, room.w / (right - left || 1), room.h / (bottom - top || 1)),
    )
    this.view = {
      x: (w - (left + right) * zoom) / 2,
      y: BARS.top + (room.h - (top + bottom) * zoom) / 2,
      zoom,
    }
  }

  /** The stage changed size: what was in the middle stays there. */
  resize(w: number, h: number): void {
    // While typing, the change is the on-screen keyboard coming or going.
    if (this.editing !== null) return
    const first = this.size.w === 0
    const { x, y, zoom } = this.view
    this.view = { x: x + (w - this.size.w) / 2, y: y + (h - this.size.h) / 2, zoom }
    this.size = { w, h }
    if (first) this.fit()
  }

  wheel(at: Point, dx: number, dy: number, zooming: boolean): void {
    this.endText()
    if (zooming) this.zoomTo(this.view.zoom * Math.exp(-Math.max(-60, Math.min(60, dy)) * 0.006), at)
    else this.view = { ...this.view, x: this.view.x - dx, y: this.view.y - dy }
  }

  // ---------------------------------------------------------------- actions

  pick(tool: SketchTool): void {
    this.endText()
    if (this.readOnly) return
    this.tool = tool
    if (tool !== 'select') this.selection = NONE
  }

  selectAll(): void {
    this.endText()
    if (this.readOnly) return
    this.tool = 'select'
    this.selection = new Set(this.items.map((item) => item.id))
  }

  removeSelected(): void {
    const ids = this.selection
    this.selection = NONE
    this.#change(removeItems(this.items, ids))
  }

  nudge(dx: number, dy: number): void {
    this.#change(moveItems(this.items, this.selection, dx, dy))
  }

  setColor(color: SketchColor): void {
    this.color = color
    this.#restyle((item) => (item.color === color ? item : { ...item, color }))
  }

  setWidth(width: number): void {
    this.width = width
    this.#restyle((item) =>
      (item.kind === 'stroke' || item.kind === 'arrow') && item.width !== width ? { ...item, width } : item,
    )
  }

  #restyle(change: (item: SketchItem) => SketchItem): void {
    const next = this.items.map((item) => (this.selection.has(item.id) ? change(item) : item))
    if (next.some((item, i) => item !== this.items[i])) this.#change(next)
  }

  // ----------------------------------------------------------------- typing

  /** Starts typing in a box or a label; the rest of the gesture that made it joins the same step. */
  edit(id: number, before: SketchItem[] = this.items): void {
    const item = this.index.get(id)
    if (this.readOnly || (item?.kind !== 'box' && item?.kind !== 'label')) return
    this.#beforeTyping = before
    this.editing = id
    this.selection = new Set([id])
    this.tool = 'select'
    if (!this.coarse) return
    // With a keyboard on screen: large enough to read, and in the upper half.
    const font = item.kind === 'box' ? BOX_FONT : LABEL_FONT
    const zoom = Math.max(this.view.zoom, 16 / font.size)
    const [left, top, right] = boundsOf(item, this.index)
    this.view = {
      x: this.size.w / 2 - ((left + right) / 2) * zoom,
      y: this.size.h * 0.24 - top * zoom,
      zoom,
    }
  }

  type(text: string): void {
    this.items = this.items.map((item) => {
      if (item.id !== this.editing) return item
      if (item.kind === 'box') {
        const box = { ...item, text }
        return { ...box, h: boxHeight(box) }
      }
      return item.kind === 'label' ? { ...item, text } : item
    })
    // Stored at every pause, as the rest of the note is.
    clearTimeout(this.#typingTimer)
    this.#typingTimer = setTimeout(() => this.#store(), 300)
  }

  /** Stores what is being typed without waiting for a pause. */
  flush(): void {
    if (this.editing !== null) this.#store()
  }

  endText(): void {
    if (this.editing === null) return
    const id = this.editing
    const before = this.#beforeTyping
    this.editing = null
    const item = this.index.get(id)
    if (item?.kind === 'label' && !item.text.trim()) {
      this.items = this.items.filter((other) => other !== item)
      this.selection = NONE
    }
    // Opened and closed, or a label that came to nothing: not a step.
    if (formatSketch(before) === formatSketch(this.items)) this.items = before
    this.#commit(before)
  }

  /** Adds a box joined to another, beside it or where an arrow was let go. */
  addLinked(from: Box, side: Side, at?: Point): void {
    if (this.readOnly) return
    const before = this.items
    const id = this.#nextId()
    const spot = at
      ? rounded([at[0] - NEW_BOX.w / 2, at[1] - NEW_BOX.h / 2])
      : placeBeside(before, from, side, NEW_BOX)
    const box: Box = { kind: 'box', id, color: from.color, ...spot, ...NEW_BOX, text: '' }
    const arrow: Arrow = {
      kind: 'arrow',
      id: id + 1,
      color: from.color,
      width: this.width,
      from: { box: from.id },
      to: { box: id },
    }
    this.items = [...before, box, arrow]
    this.#reveal(box)
    this.edit(id, before)
  }

  /** Moves the paper just enough to see a box whole. */
  #reveal(box: Box): void {
    const { x, y, width, height } = this.onScreen(boundsOf(box, this.index))
    const shift = (at: number, size: number, low: number, high: number) =>
      at < low ? low - at : at + size > high ? Math.max(low - at, high - at - size) : 0
    this.view = {
      ...this.view,
      x: this.view.x + shift(x, width, 48, this.size.w - 48),
      y: this.view.y + shift(y, height, BARS.top + 8, this.size.h - BARS.bottom - 24),
    }
  }

  // --------------------------------------------------------------- gestures

  /** A finger, a stylus or a mouse button went down. `handle` is the control under it, if any. */
  down(event: PointerEvent, at: Point, handle?: string): void {
    this.endText()
    if (event.pointerType === 'pen') this.#penSeen = true
    this.#pointers.set(event.pointerId, at)
    if (this.#pointers.size === 1) {
      this.#gesture = this.#begin(event, at, handle)
      return
    }
    // A second finger: whatever the first one had started was not meant.
    this.abort()
    if (this.#pointers.size > 2) return
    const [a, b] = [...this.#pointers.values()] as [Point, Point]
    this.#gesture = {
      ...this.#start(at, true),
      kind: 'pinch',
      view: this.view,
      span: apart(a, b) || 1,
      middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
    }
  }

  #start(screen: Point, touch: boolean): GestureStart {
    return { screen, origin: this.toDrawing(screen), before: this.items, touch, moved: false }
  }

  #begin(event: PointerEvent, screen: Point, handle?: string): Gesture {
    const touch = event.pointerType === 'touch'
    const start = this.#start(screen, touch)
    const at = start.origin
    if (this.readOnly || event.button === 1 || this.spaceHeld || (touch && this.#penSeen)) {
      this.panning = true
      return { ...start, kind: 'pan', view: this.view, tap: false }
    }

    const box = this.selected
    if (handle && box?.kind === 'box') {
      if (handle === 'resize') return { ...start, kind: 'resize', box }
      return { ...start, kind: 'link', id: this.#nextId(), from: box, side: handle as Side }
    }

    switch (this.tool) {
      case 'pen':
        this.ink = [at]
        return { ...start, kind: 'pen', points: [at], moved: true }
      case 'eraser': {
        const gesture: Gesture = { ...start, kind: 'eraser', last: at, moved: true }
        this.#rub(gesture, at)
        return gesture
      }
      case 'box':
        return { ...start, kind: 'box', id: this.#nextId() }
      case 'text':
        return { ...start, kind: 'text' }
      case 'arrow':
        return { ...start, kind: 'arrow', id: this.#nextId(), from: this.#hook(at) }
    }

    const item = itemAt(this.items, at, (touch ? 14 : 7) / this.view.zoom, this.index)
    if (item) {
      const chosen = this.selection.has(item.id)
      if (event.shiftKey) {
        const next = new Set(this.selection)
        if (!next.delete(item.id)) next.add(item.id)
        this.selection = next
      } else if (!chosen) this.selection = new Set([item.id])
      return { ...start, kind: 'move', item }
    }
    if (touch) return { ...start, kind: 'pan', view: this.view, tap: true }
    if (!event.shiftKey) this.selection = NONE
    return { ...start, kind: 'marquee', keep: this.selection }
  }

  /** `trail` holds the points the browser grouped into this event, if it says. */
  move(event: PointerEvent, at: Point, trail: Point[] = []): void {
    if (!this.#pointers.has(event.pointerId)) return
    this.#pointers.set(event.pointerId, at)
    const gesture = this.#gesture
    if (!gesture) return

    if (gesture.kind === 'pinch') {
      const [a, b] = [...this.#pointers.values()] as [Point, Point]
      const { view, middle, span } = gesture
      const zoom = clampZoom((view.zoom * apart(a, b)) / span)
      this.view = {
        x: (a[0] + b[0]) / 2 - ((middle[0] - view.x) / view.zoom) * zoom,
        y: (a[1] + b[1]) / 2 - ((middle[1] - view.y) / view.zoom) * zoom,
        zoom,
      }
      return
    }

    if (!gesture.moved) {
      if (apart(at, gesture.screen) < (gesture.touch ? 7 : 3)) return
      gesture.moved = true
      this.dragging = true
    }
    const [x, y] = this.toDrawing(at)
    const dx = Math.round(x - gesture.origin[0])
    const dy = Math.round(y - gesture.origin[1])

    switch (gesture.kind) {
      case 'pan':
        this.view = {
          ...gesture.view,
          x: gesture.view.x + at[0] - gesture.screen[0],
          y: gesture.view.y + at[1] - gesture.screen[1],
        }
        break
      case 'pen':
        for (const point of trail.length > 0 ? trail : [at]) {
          const last = gesture.points.at(-1)!
          const [px, py] = this.toDrawing(point)
          if (Math.hypot(px - last[0], py - last[1]) * this.view.zoom < 1) continue
          // Pulled towards the pointer rather than put on it, which takes the shake out.
          gesture.points.push([last[0] + (px - last[0]) * 0.7, last[1] + (py - last[1]) * 0.7])
        }
        this.ink = [...gesture.points]
        break
      case 'eraser':
        this.#rub(gesture, [x, y])
        break
      case 'move':
        this.items = moveItems(gesture.before, this.selection, dx, dy)
        break
      case 'resize': {
        const { box } = gesture
        const next = { ...box, w: Math.max(MIN_BOX.w, box.w + dx), h: Math.max(MIN_BOX.h, box.h + dy) }
        next.h = boxHeight(next)
        this.items = gesture.before.map((item) => (item.id === box.id ? next : item))
        break
      }
      case 'box':
        this.items = [
          ...gesture.before,
          {
            kind: 'box',
            id: gesture.id,
            color: this.color,
            ...rounded([Math.min(gesture.origin[0], x), Math.min(gesture.origin[1], y)]),
            w: Math.max(24, Math.abs(dx)),
            h: Math.max(24, Math.abs(dy)),
            text: '',
          },
        ]
        break
      case 'arrow':
      case 'link': {
        const from: ArrowEnd = gesture.kind === 'link' ? { box: gesture.from.id } : gesture.from
        let to = this.#hook([x, y])
        if ('box' in to && 'box' in from && to.box === from.box) to = rounded([x, y])
        this.target = 'box' in to ? to.box : null
        const color = gesture.kind === 'link' ? gesture.from.color : this.color
        this.items = [
          ...gesture.before,
          { kind: 'arrow', id: gesture.id, color, width: this.width, from, to },
        ]
        break
      }
      case 'marquee': {
        const [sx, sy] = gesture.screen
        const area: Bounds = [
          Math.min(sx, at[0]),
          Math.min(sy, at[1]),
          Math.max(sx, at[0]),
          Math.max(sy, at[1]),
        ]
        const [left, top] = this.toDrawing([area[0], area[1]])
        const [right, bottom] = this.toDrawing([area[2], area[3]])
        const inside = this.items.filter((item) => {
          const [a, b, c, d] = boundsOf(item, this.index)
          return a < right && c > left && b < bottom && d > top
        })
        this.marquee = area
        this.selection = new Set([...gesture.keep, ...inside.map((item) => item.id)])
        break
      }
    }
  }

  up(event: PointerEvent, at: Point): void {
    if (!this.#pointers.delete(event.pointerId)) return
    const gesture = this.#gesture
    this.#clearGesture()
    if (!gesture || gesture.kind === 'pinch') return
    const { before } = gesture
    const point = this.toDrawing(at)

    if (gesture.kind === 'pen') {
      const stroke = toStroke([...gesture.points, point], this.view.zoom)
      this.#change([
        ...before,
        { kind: 'stroke', id: this.#nextId(), color: this.color, width: this.width, points: stroke },
      ])
      return
    }
    if (gesture.kind === 'eraser') {
      const ids = this.erasing
      this.erasing = NONE
      if (ids.size > 0) this.#change(removeItems(this.items, ids))
      return
    }

    if (gesture.moved) {
      const target = this.target
      this.target = null
      if (gesture.kind === 'link' && target === null) {
        this.items = before
        this.addLinked(gesture.from, gesture.side, point)
        return
      }
      if (gesture.kind === 'arrow') this.tool = 'select'
      if (gesture.kind === 'box') {
        this.items = this.items.map((item) =>
          item.id === gesture.id && item.kind === 'box'
            ? { ...item, w: Math.max(MIN_BOX.w, item.w), h: Math.max(MIN_BOX.h, item.h) }
            : item,
        )
        this.edit(gesture.id, before)
        return
      }
      this.#commit(before)
      return
    }

    this.#tap(gesture, at, point)
  }

  /** The pointer never moved: a tap, or the second half of a double tap. */
  #tap(gesture: Gesture, at: Point, point: Point): void {
    const now = performance.now()
    const twice =
      this.#lastTap !== null && now - this.#lastTap.time < 380 && apart(at, this.#lastTap.at) < 24
    this.#lastTap = twice ? null : { time: now, at }

    const onPaper = gesture.kind === 'marquee' || (gesture.kind === 'pan' && gesture.tap)
    if (gesture.kind === 'link') this.addLinked(gesture.from, gesture.side)
    else if (gesture.kind === 'box' || (onPaper && twice)) {
      const spot = rounded([point[0] - NEW_BOX.w / 2, point[1] - NEW_BOX.h / 2])
      this.#place({ kind: 'box', id: this.#nextId(), color: this.color, ...spot, ...NEW_BOX, text: '' })
    } else if (gesture.kind === 'text') {
      const spot = rounded([point[0], point[1] - LABEL_FONT.line / 2])
      this.#place({ kind: 'label', id: this.#nextId(), color: this.color, ...spot, text: '' })
    } else if (gesture.kind === 'move' && twice) this.edit(gesture.item.id)
    else if (onPaper && gesture.touch) this.selection = NONE
  }

  #place(item: Box | (SketchItem & { kind: 'label' })): void {
    const before = this.items
    this.items = [...before, item]
    this.edit(item.id, before)
  }

  /** The system took the pointer away, or the gesture was given up with Escape. */
  cancel(event: PointerEvent): void {
    this.#pointers.delete(event.pointerId)
    this.abort()
  }

  abort(): void {
    const gesture = this.#gesture
    if (!gesture) return
    this.#clearGesture()
    this.erasing = NONE
    this.target = null
    if (gesture.kind !== 'pan' && gesture.kind !== 'pinch') this.items = gesture.before
  }

  #clearGesture(): void {
    this.#gesture = null
    this.dragging = false
    this.panning = false
    this.ink = null
    this.marquee = null
  }

  #hook(at: Point): ArrowEnd {
    const box = boxAt(this.items, at)
    return box ? { box: box.id } : rounded(at)
  }

  /** Marks what lies between the last point of the eraser and this one. */
  #rub(gesture: Gesture & { kind: 'eraser' }, to: Point): void {
    const slack = (gesture.touch ? 12 : 6) / this.view.zoom
    const from = gesture.last
    const steps = Math.ceil(apart(from, to) / slack) || 1
    const hit = new Set(this.erasing)
    for (let i = 1; i <= steps; i++) {
      const at: Point = [
        from[0] + ((to[0] - from[0]) * i) / steps,
        from[1] + ((to[1] - from[1]) * i) / steps,
      ]
      for (const item of this.items) {
        if (!hit.has(item.id) && touches(item, at, slack, this.index)) hit.add(item.id)
      }
    }
    gesture.last = to
    if (hit.size !== this.erasing.size) this.erasing = hit
  }

  // --------------------------------------------------------------- keyboard

  /** Does what a key means on the canvas. False when it means nothing here. */
  key(event: KeyboardEvent): boolean {
    const key = event.key.toLowerCase()
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z') this[event.shiftKey ? 'redo' : 'undo']()
      else if (key === 'y') this.redo()
      else if (key === 'a') this.selectAll()
      else return false
      return true
    }
    if (event.altKey) return false
    if (key === '0') {
      this.fit()
      return true
    }
    const tool = SKETCH_TOOLS[Number(key) - 1]
    if (tool) {
      this.pick(tool)
      return true
    }
    if (key === 'escape') return this.#escape()
    if (this.selection.size === 0 || this.busy) return false
    if (key === 'delete' || key === 'backspace') {
      this.removeSelected()
      return true
    }
    if (key === 'enter' && this.selected) {
      this.edit(this.selected.id)
      return this.editing !== null
    }
    const step = event.shiftKey ? 10 : 1
    if (key === 'arrowleft') this.nudge(-step, 0)
    else if (key === 'arrowright') this.nudge(step, 0)
    else if (key === 'arrowup') this.nudge(0, -step)
    else if (key === 'arrowdown') this.nudge(0, step)
    else return false
    return true
  }

  /** Steps back one thing at a time. False when there is nothing left to step back from. */
  #escape(): boolean {
    if (this.#gesture) this.abort()
    else if (this.tool !== 'select') this.pick('select')
    else if (this.selection.size > 0) this.selection = NONE
    else return false
    return true
  }

  // ----------------------------------------------------------------- layout

  /** Where the box being typed in shows its words, for the field laid over them. */
  textFrame = $derived.by(() => {
    const item = this.editing === null ? undefined : this.index.get(this.editing)
    if (item?.kind === 'box') {
      const height = boxLines(item).length * BOX_FONT.line
      const top = item.y + (boxHeight(item) - height) / 2
      // A little wider than the words, or rounding would wrap a line that fits.
      const left = item.x + BOX_PADDING - 2
      const right = item.x + item.w - BOX_PADDING + 2
      return { ...this.onScreen([left, top, right, top + height]), font: BOX_FONT, item }
    }
    if (item?.kind === 'label') {
      const [left, top, right, bottom] = boundsOf(item, this.index)
      return { ...this.onScreen([left, top, right + 24, bottom]), font: LABEL_FONT, item }
    }
    return null
  })

  /** The four "add a box" buttons around the selected box. */
  ports = $derived.by(() => {
    const box = this.selected
    if (box?.kind !== 'box' || this.dragging || this.tool !== 'select' || this.readOnly) return []
    const { x, y, width, height } = this.onScreen(boundsOf(box, this.index))
    return (Object.keys(SIDES) as Side[]).map((side) => {
      const [nx, ny] = SIDES[side]
      return {
        side,
        x: x + width / 2 + nx * (width / 2 + 24),
        y: y + height / 2 + ny * (height / 2 + 24),
      }
    })
  })
}
