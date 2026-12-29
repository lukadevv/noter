/**
 * Drawings as SVG markup, shared by the note, the canvas and the reading view.
 *
 * Built as strings because the reading view is a markdown renderer. Everything
 * that reaches the markup is a number, a name from a fixed list or escaped text.
 */
import './sketch.css'
import {
  BOX_FONT,
  LABEL_FONT,
  SKETCH_FONT,
  arrowCurve,
  boxHeight,
  boxLines,
  extentOf,
  indexOf,
  type Arrow,
  type Point,
  type SketchIndex,
  type SketchItem,
} from './model'
import { parseSketch } from './text'

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const escapeHtml = (text: string): string => text.replace(/[&<>"]/g, (char) => ESCAPES[char]!)

const round = (n: number): number => Math.round(n * 100) / 100
const at = (p: Point): string => `${round(p[0])},${round(p[1])}`

function direction(a: Point, b: Point): Point {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
}

/** A smooth curve through the points that keeps sharp corners sharp. */
export function strokePath(points: Point[]): string {
  // A dot: a line too short to see, which its round caps turn into a circle.
  if (points.length === 1) return `M${at(points[0]!)}h.01`
  const legs = points.slice(1).map((point, i) => direction(points[i]!, point))
  const tangent = (i: number, own: Point): Point => {
    const before = legs[i - 1]
    const after = legs[i]
    if (!before || !after || before[0] * after[0] + before[1] * after[1] < 0.35) return own
    return direction([0, 0], [before[0] + after[0], before[1] + after[1]])
  }
  let path = `M${at(points[0]!)}`
  legs.forEach((leg, i) => {
    const a = points[i]!
    const b = points[i + 1]!
    const third = Math.hypot(b[0] - a[0], b[1] - a[1]) / 3
    const u = tangent(i, leg)
    const v = tangent(i + 1, leg)
    path += `C${at([a[0] + u[0] * third, a[1] + u[1] * third])} ${at([b[0] - v[0] * third, b[1] - v[1] * third])} ${at(b)}`
  })
  return path
}

function arrowPath(arrow: Arrow, index: SketchIndex): string {
  const [start, c1, c2, end] = arrowCurve(arrow, index)
  const [ux, uy] = direction(c2, end)
  const size = 8 + arrow.width * 1.6
  const wing = (side: 1 | -1): Point => [
    end[0] - size * (ux * 0.86 - side * uy * 0.5),
    end[1] - size * (uy * 0.86 + side * ux * 0.5),
  ]
  return `M${at(start)}C${at(c1)} ${at(c2)} ${at(end)}M${at(wing(1))}L${at(end)}L${at(wing(-1))}`
}

function textLines(
  lines: string[],
  font: { size: number; line: number },
  x: number,
  y: number,
  attributes: string,
): string {
  const spans = lines
    .map(
      (line, i) =>
        `<tspan x="${x}" y="${y + i * font.line + font.line * 0.72}">${escapeHtml(line)}</tspan>`,
    )
    .join('')
  return `<text class="sketch-words" font-size="${font.size}" ${attributes}>${spans}</text>`
}

/** One item, without its colour: that comes from the `sketch-<colour>` class around it. */
export function itemMarkup(item: SketchItem, index: SketchIndex): string {
  switch (item.kind) {
    case 'stroke':
      return `<path class="sketch-line" stroke-width="${item.width}" d="${strokePath(item.points)}"/>`
    case 'arrow':
      return `<path class="sketch-line" stroke-width="${item.width}" d="${arrowPath(item, index)}"/>`
    case 'label':
      return textLines(item.text.split('\n'), LABEL_FONT, item.x, item.y, 'fill="currentColor"')
    case 'box': {
      const lines = boxLines(item).map((line) => line.trimEnd())
      const height = boxHeight(item)
      const top = item.y + (height - lines.length * BOX_FONT.line) / 2
      return (
        `<rect class="sketch-box" x="${item.x}" y="${item.y}" width="${item.w}" height="${height}" rx="10"/>` +
        textLines(lines, BOX_FONT, item.x + item.w / 2, top, 'text-anchor="middle"')
      )
    }
  }
}

/** The words in a drawing, for a screen reader. */
export function sketchWords(items: SketchItem[]): string {
  return items
    .flatMap((item) => (item.kind === 'box' || item.kind === 'label' ? item.text.split(/\s+/) : []))
    .filter(Boolean)
    .join(' ')
}

/**
 * A whole drawing, framed to fit, or null when there is nothing to show. Small
 * drawings get a wider frame rather than being blown up to fill the note.
 */
export function sketchMarkup(source: string): string | null {
  const { items } = parseSketch(source)
  const index = indexOf(items)
  const extent = extentOf(items, index)
  if (!extent) return null
  const [left, top, right, bottom] = extent
  const margin = 24
  const width = Math.max(right - left, 320) + margin * 2
  const height = Math.max(bottom - top, 140) + margin * 2
  const frame = [(left + right - width) / 2, (top + bottom - height) / 2, width, height]
    .map(round)
    .join(' ')
  const drawn = items
    .map((item) => `<g class="sketch-${item.color}">${itemMarkup(item, index)}</g>`)
    .join('')
  // `direction` is fixed: in a right-to-left page, labels would grow the wrong way.
  return (
    `<svg class="sketch" viewBox="${frame}" direction="ltr" font-family="${escapeHtml(SKETCH_FONT)}" ` +
    `role="img" aria-label="${escapeHtml(sketchWords(items))}">${drawn}</svg>`
  )
}
