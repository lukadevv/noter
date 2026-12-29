/**
 * A drawing as text: what sits between ```sketch and ``` in a note.
 *
 * One item per line, in stacking order, so a small change to a drawing is a
 * small edit of the note - which keeps undo, history and backups cheap.
 *
 *   b1 0 100 160 64 blue Portfolio      box: x y width height colour words
 *   t2 54 200 ink a loose label         label: x y colour words
 *   a3 b1 40,60 green 2                 arrow: from to colour thickness
 *   p4 red 4 551 401 52 -13 28 -3       stroke: colour thickness, then points
 *
 * Arrow ends are a box (`b1`) or a point (`40,60`). Stroke points are in half
 * units, each relative to the one before. Words escape newlines as `\n`.
 *
 * Notes can come from a stranger's link or be edited by hand, so nothing here
 * trusts its input: numbers are bounded, and lines that do not parse are kept
 * aside untouched instead of being drawn or lost.
 */
import { SKETCH_COLORS, type ArrowEnd, type Point, type SketchColor, type SketchItem } from './model'

export interface ParsedSketch {
  items: SketchItem[]
  /** Lines this version cannot read, written back as they were. */
  unknown: string[]
}

/** Far beyond any drawing; keeps a hostile number from breaking the maths. */
const LIMIT = 1_000_000

/** The words at the end of a line, or nothing at all: no line ends in a stray space. */
const words = (text: string): string =>
  text && ` ${text.replace(/\\/g, '\\\\').replace(/\r?\n|\r/g, '\\n')}`
const unescapeText = (text: string): string =>
  text.replace(/\\(.)/g, (_, char: string) => (char === 'n' ? '\n' : char))

const formatEnd = (end: ArrowEnd): string => ('box' in end ? `b${end.box}` : `${end.x},${end.y}`)

export function formatSketch(items: SketchItem[], unknown: string[] = []): string {
  const lines = items.map((item) => {
    switch (item.kind) {
      case 'box':
        return `b${item.id} ${item.x} ${item.y} ${item.w} ${item.h} ${item.color}${words(item.text)}`
      case 'label':
        return `t${item.id} ${item.x} ${item.y} ${item.color}${words(item.text)}`
      case 'arrow':
        return `a${item.id} ${formatEnd(item.from)} ${formatEnd(item.to)} ${item.color} ${item.width}`
      case 'stroke': {
        let x = 0
        let y = 0
        const steps = item.points.map((point) => {
          const step = `${point[0] * 2 - x} ${point[1] * 2 - y}`
          x = point[0] * 2
          y = point[1] * 2
          return step
        })
        return `p${item.id} ${item.color} ${item.width} ${steps.join(' ')}`
      }
    }
  })
  return [...lines, ...unknown].join('\n')
}

const LINE = /^\s*([btap])(\d{1,9}) (.*)$/
const BOX = /^(-?\d{1,7}) (-?\d{1,7}) (\d{1,7}) (\d{1,7}) ([a-z]+)(?: (.*))?$/
const LABEL = /^(-?\d{1,7}) (-?\d{1,7}) ([a-z]+)(?: (.*))?$/
const ARROW = /^(\S+) (\S+) ([a-z]+) (\d{1,2})$/
const STROKE = /^([a-z]+) (\d{1,2})((?: -?\d{1,7} -?\d{1,7})+)$/
const END = /^(?:b(\d{1,9})|(-?\d{1,7}),(-?\d{1,7}))$/

const colorOf = (name: string): SketchColor =>
  (SKETCH_COLORS as readonly string[]).includes(name) ? (name as SketchColor) : 'ink'

const widthOf = (digits: string): number => Math.max(1, Math.min(24, Number(digits)))

const inRange = (...values: number[]): boolean => values.every((value) => Math.abs(value) <= LIMIT)

function parseEnd(text: string): ArrowEnd | null {
  const match = END.exec(text)
  if (!match) return null
  if (match[1] !== undefined) return { box: Number(match[1]) }
  const end = { x: Number(match[2]), y: Number(match[3]) }
  return inRange(end.x, end.y) ? end : null
}

function parseLine(line: string): SketchItem | null {
  const match = LINE.exec(line)
  if (!match) return null
  const id = Number(match[2])
  const rest = match[3]!

  switch (match[1]) {
    case 'b': {
      const m = BOX.exec(rest)
      if (!m) return null
      const [x, y, w, h] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
      if (!inRange(x, y, w, h) || w === 0 || h === 0) return null
      return { kind: 'box', id, color: colorOf(m[5]!), x, y, w, h, text: unescapeText(m[6] ?? '') }
    }
    case 't': {
      const m = LABEL.exec(rest)
      if (!m) return null
      const [x, y] = [Number(m[1]), Number(m[2])]
      if (!inRange(x, y)) return null
      return { kind: 'label', id, color: colorOf(m[3]!), x, y, text: unescapeText(m[4] ?? '') }
    }
    case 'a': {
      const m = ARROW.exec(rest.trimEnd())
      const from = m && parseEnd(m[1]!)
      const to = m && parseEnd(m[2]!)
      if (!m || !from || !to) return null
      return { kind: 'arrow', id, color: colorOf(m[3]!), width: widthOf(m[4]!), from, to }
    }
    default: {
      const m = STROKE.exec(rest.trimEnd())
      if (!m) return null
      const numbers = m[3]!.trim().split(' ').map(Number)
      const points: Point[] = []
      let x = 0
      let y = 0
      for (let i = 0; i < numbers.length; i += 2) {
        x += numbers[i]!
        y += numbers[i + 1]!
        if (!inRange(x, y)) return null
        points.push([x / 2, y / 2])
      }
      return { kind: 'stroke', id, color: colorOf(m[1]!), width: widthOf(m[2]!), points }
    }
  }
}

export function parseSketch(text: string): ParsedSketch {
  const items: SketchItem[] = []
  const unknown: string[] = []
  const seen = new Set<number>()
  const boxes = new Set<number>()
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (!line.trim()) continue
    const item = parseLine(line)
    if (!item || seen.has(item.id)) {
      unknown.push(line)
      continue
    }
    seen.add(item.id)
    if (item.kind === 'box') boxes.add(item.id)
    items.push(item)
  }
  // An arrow whose box is gone points at nothing.
  const hooked = (end: ArrowEnd) => !('box' in end) || boxes.has(end.box)
  return {
    items: items.filter((item) => item.kind !== 'arrow' || (hooked(item.from) && hooked(item.to))),
    unknown,
  }
}

const MAX_ID = 999_999_999

/** An id no line uses, readable or not. */
export function nextId({ items, unknown }: ParsedSketch): number {
  const used = new Set(items.map((item) => item.id))
  for (const line of unknown) {
    const id = /^\s*[a-z]+(\d{1,9})\b/.exec(line)?.[1]
    if (id) used.add(Number(id))
  }
  let id = 0
  for (const taken of used) id = Math.max(id, taken)
  if (id < MAX_ID) return id + 1
  for (id = 1; used.has(id);) id++
  return id
}
