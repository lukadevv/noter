// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  arrowCurve,
  boundsOf,
  boxAt,
  boxHeight,
  extentOf,
  indexOf,
  itemAt,
  moveItems,
  placeBeside,
  removeItems,
  simplify,
  toStroke,
  wrapText,
  type Arrow,
  type Box,
  type Point,
  type SketchItem,
} from '$lib/sketch/model'
import { formatSketch, nextId, parseSketch } from '$lib/sketch/text'
import { sketchMarkup } from '$lib/sketch/svg'
import { findFences, wrapFence } from '$lib/md/fences'

const box = (id: number, x: number, y: number, text = '', extra: Partial<Box> = {}): Box => ({
  kind: 'box',
  id,
  color: 'blue',
  x,
  y,
  w: 160,
  h: 60,
  text,
  ...extra,
})
const arrow = (id: number, from: Arrow['from'], to: Arrow['to']): Arrow => ({
  kind: 'arrow',
  id,
  color: 'ink',
  width: 2,
  from,
  to,
})

/** A small deterministic generator, so a failure can be repeated. */
function random(seed: number) {
  let state = seed
  return (from: number, to: number) => {
    state = (state * 48271) % 2147483647
    return from + (state % (to - from + 1))
  }
}

describe('drawing as text', () => {
  const WORDS = [
    '',
    'Portfolio',
    ' spaces around ',
    'two\nlines',
    'C:\\notes\\new',
    '```',
    '~~~~\n```sketch',
    '#tag [[Link]] - [ ] task',
    'b1 0 0 10 10 red',
    '🧉 ñandú 漢字 عربي',
    '\n\n',
    '<img src=x onerror=alert(1)>',
  ]

  it('reads back exactly what it wrote', () => {
    const pick = random(7)
    for (let round = 0; round < 300; round++) {
      const at = () => pick(-90000, 90000)
      const items: SketchItem[] = [
        box(1, at(), at(), WORDS[round % WORDS.length]!, { w: pick(1, 900), h: pick(1, 900) }),
        { kind: 'label', id: 2, color: 'red', x: at(), y: at(), text: WORDS[(round * 5) % WORDS.length]! },
        arrow(3, { box: 1 }, { x: at(), y: at() }),
        {
          kind: 'stroke',
          id: 4,
          color: 'violet',
          width: 8,
          points: Array.from({ length: pick(1, 40) }, (): Point => [at() / 2, at() / 2]),
        },
      ]
      expect(parseSketch(formatSketch(items))).toEqual({ items, unknown: [] })
    }
  })

  it('survives inside a fence whatever its words say', () => {
    const items = WORDS.map((words, i) => box(i + 1, i, i, words))
    const note = `before\n\n${wrapFence('sketch', formatSketch(items))}\n\nafter`
    const fences = findFences(note)
    expect(fences).toHaveLength(1)
    expect(fences[0]!.closed).toBe(true)
    expect(parseSketch(fences[0]!.inner).items).toEqual(items)
  })

  it('leaves no stray space at the end of a line, and does not need one', () => {
    expect(formatSketch([box(1, 0, 0)])).toBe('b1 0 0 160 60 blue')
    expect(parseSketch('b1 0 0 160 60 blue ').items).toEqual([box(1, 0, 0)])
  })

  it('reads text that came through Windows line endings', () => {
    const text = 'b1 0 0 160 60 blue A\r\nt2 5 5 ink B\r\na3 b1 9,9 ink 2\r\np4 red 4 2 2 4 4\r\n'
    const { items, unknown } = parseSketch(text)
    expect(unknown).toEqual([])
    expect(items.map((item) => item.kind)).toEqual(['box', 'label', 'arrow', 'stroke'])
    expect(items[0]).toMatchObject({ text: 'A' })
  })

  it('keeps the lines it cannot read, without drawing them', () => {
    const odd = [
      'z9 something from the future',
      'b2 1 2 three 4 blue',
      'b3 99999999999 0 10 10 blue far',
      'b4 0 0 0 10 blue flat',
      'p5 red 4 1 2 3',
      'p6 red 4 9000000 9000000',
      'just words',
      'b1 9 9 9 9 blue the same id again',
    ]
    const good = 'b1 0 0 160 60 blue A'
    const parsed = parseSketch([good, ...odd].join('\n'))
    expect(parsed.items).toEqual([box(1, 0, 0, 'A')])
    expect(parsed.unknown).toEqual(odd)
    expect(formatSketch(parsed.items, parsed.unknown)).toBe([good, ...odd].join('\n'))
  })

  it('falls back on a colour it does not know and drops arrows to missing boxes', () => {
    const { items } = parseSketch('b1 0 0 160 60 teal A\na2 b1 b7 ink 2\na3 b1 5,5 ink 99')
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ color: 'ink' })
    expect(items[1]).toMatchObject({ kind: 'arrow', width: 24 })
  })

  it('never hands out an id that is taken, even by a line it cannot read', () => {
    expect(nextId(parseSketch(''))).toBe(1)
    expect(nextId(parseSketch('b3 0 0 160 60 blue\nz9 later'))).toBe(10)
    expect(nextId(parseSketch('b1 0 0 160 60 blue\nb999999999 0 0 160 60 blue'))).toBe(2)
  })
})

describe('strokes', () => {
  it('reduces a straight line to its ends and keeps a corner', () => {
    const line = Array.from({ length: 50 }, (_, i): Point => [i, i])
    expect(simplify(line, 0.5)).toEqual([
      [0, 0],
      [49, 49],
    ])
    const corner = [...line, ...Array.from({ length: 50 }, (_, i): Point => [49 + i, 49 - i])]
    expect(simplify(corner, 0.5)).toContainEqual([49, 49])
  })

  it('never strays from the gesture by more than the tolerance', () => {
    const wave = Array.from({ length: 400 }, (_, i): Point => [i, 30 * Math.sin(i / 20)])
    const kept = simplify(wave, 0.7)
    expect(kept.length).toBeLessThan(80)
    const index = indexOf([])
    const drawn: SketchItem = { kind: 'stroke', id: 1, color: 'ink', width: 0, points: kept }
    for (const point of wave) expect(itemAt([drawn], point, 0.71, index)).toBe(drawn)
  })

  it('keeps a dot as a dot', () => {
    expect(toStroke([[3.2, 4.4]])).toEqual([[3, 4.5]])
    expect(
      toStroke([
        [3, 4],
        [3.1, 4.1],
      ]),
    ).toEqual([[3, 4]])
  })
})

describe('boxes and arrows', () => {
  it('hooks an arrow to the facing sides, and follows a box that moves', () => {
    const items = [box(1, 0, 0), box(2, 400, 0), arrow(3, { box: 1 }, { box: 2 })]
    const [start, , , end] = arrowCurve(items[2] as Arrow, indexOf(items))
    expect(start).toEqual([165, 30])
    expect(end).toEqual([395, 30])

    const moved = moveItems(items, new Set([2]), -400, 300)
    expect(moved[2]).toBe(items[2])
    const [below, , , above] = arrowCurve(moved[2] as Arrow, indexOf(moved))
    expect(below).toEqual([80, 65])
    expect(above).toEqual([80, 295])
  })

  it('moves only what was chosen, and nothing for a zero move', () => {
    const items = [box(1, 0, 0), arrow(2, { box: 1 }, { x: 10, y: 10 })]
    expect(moveItems(items, new Set([1]), 0, 0)).toBe(items)
    const moved = moveItems(items, new Set([2]), 5, 6)
    expect(moved[0]).toBe(items[0])
    expect(moved[1]).toMatchObject({ from: { box: 1 }, to: { x: 15, y: 16 } })
  })

  it('takes the arrows of a removed box with it', () => {
    const items = [
      box(1, 0, 0),
      box(2, 400, 0),
      arrow(3, { box: 1 }, { box: 2 }),
      arrow(4, { x: 0, y: 0 }, { box: 2 }),
    ]
    expect(removeItems(items, new Set([1])).map((item) => item.id)).toEqual([2, 4])
  })

  it('grows a box to hold its words', () => {
    const tall = box(1, 0, 0, 'one\ntwo\nthree\nfour\nfive')
    expect(boxHeight(tall)).toBe(124)
    expect(boundsOf(tall, indexOf([tall]))).toEqual([0, 0, 160, 124])
    expect(boxHeight(box(1, 0, 0, 'one'))).toBe(60)
  })

  it('wraps long words without cutting an emoji in half', () => {
    const lines = wrapText('🧉'.repeat(30), 60, 15)
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.join('')).toBe('🧉'.repeat(30))
    for (const line of lines) expect(line).toMatch(/^(🧉)+$/u)
  })

  it('wraps an endless word quickly, and to the same lines as going letter by letter', () => {
    const word = 'abcdefghij'.repeat(800)
    const started = performance.now()
    expect(wrapText(word, -20, 15)).toHaveLength(8000)
    expect(performance.now() - started).toBeLessThan(1500)

    // 0.55 em per letter in tests: 8.25 units each, so 12 fit in 100.
    const lines = wrapText(`short ${word} end`, 100, 15)
    expect(lines[0]).toBe('short ')
    expect(lines[1]).toHaveLength(12)
    expect(lines.join('')).toBe(`short ${word} end`)
    for (const line of lines) expect(line.trimEnd().length).toBeLessThanOrEqual(12)
  })

  it('places linked boxes without overlapping the ones already there', () => {
    const items: SketchItem[] = [box(1, 0, 0)]
    for (const side of ['right', 'right', 'right', 'bottom', 'left', 'top', 'top'] as const) {
      const spot = placeBeside(items, items[0] as Box, side, { w: 160, h: 60 })
      items.push(box(items.length + 1, spot.x, spot.y))
    }
    const boxes = items as Box[]
    for (const a of boxes)
      for (const b of boxes)
        if (a !== b)
          expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true)
  })

  it('finds what is on top, and boxes from just outside', () => {
    const items = [box(1, 0, 0), box(2, 50, 20)]
    expect(itemAt(items, [100, 40], 6)?.id).toBe(2)
    expect(itemAt(items, [10, 10], 6)?.id).toBe(1)
    expect(itemAt(items, [500, 500], 6)).toBeNull()
    expect(boxAt(items, [-8, 10])?.id).toBe(1)
    expect(boxAt(items, [-20, 10])).toBeNull()
  })

  it('measures the whole drawing', () => {
    expect(extentOf([])).toBeNull()
    expect(extentOf([box(1, 0, 0), box(2, 400, 300)])).toEqual([0, 0, 560, 360])
  })
})

describe('drawing as SVG', () => {
  it('shows nothing for an empty drawing', () => {
    expect(sketchMarkup('')).toBeNull()
    expect(sketchMarkup('not a drawing')).toBeNull()
  })

  it('escapes the words it draws', () => {
    const host = document.createElement('div')
    host.innerHTML = sketchMarkup('b1 0 0 400 60 blue <img src=x onerror=alert(1)> "quoted"')!
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelectorAll('svg *[onerror]')).toHaveLength(0)
    expect(host.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(host.querySelector('svg')!.getAttribute('aria-label')).toContain('"quoted"')
  })
})
