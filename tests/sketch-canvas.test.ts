import { describe, expect, it, vi } from 'vitest'
import { SketchCanvas } from '$lib/sketch/canvas.svelte'
import type { Point } from '$lib/sketch/model'

const DRAWING = 'b1 0 0 160 60 blue A\nb2 400 0 160 60 blue B\na3 b1 b2 ink 2'

function open(text = '', options: { coarse?: boolean } = {}) {
  const save = vi.fn<(text: string) => void>()
  const canvas = new SketchCanvas(save, options.coarse ?? false)
  canvas.load(text)
  canvas.resize(1000, 800)
  canvas.view = { x: 0, y: 0, zoom: 1 }
  const event = (pointerType: string, pointerId: number, extra = {}) =>
    ({ pointerType, pointerId, button: 0, shiftKey: false, ...extra }) as PointerEvent
  return {
    canvas,
    save,
    down: (at: Point, type = 'mouse', id = 1, handle?: string) => canvas.down(event(type, id), at, handle),
    move: (at: Point, type = 'mouse', id = 1) => canvas.move(event(type, id), at),
    up: (at: Point, type = 'mouse', id = 1) => canvas.up(event(type, id), at),
    key: (key: string, extra = {}) => canvas.key({ key, ...extra } as KeyboardEvent),
  }
}

describe('the canvas', () => {
  it('stores each stroke as it ends, and undoes one at a time', () => {
    const { canvas, save, down, move, up } = open()
    canvas.pick('pen')
    for (const y of [10, 50]) {
      down([10, y])
      move([60, y])
      up([60, y])
    }
    expect(save).toHaveBeenCalledTimes(2)
    expect(canvas.items).toHaveLength(2)
    canvas.undo()
    expect(save.mock.lastCall![0].split('\n')).toHaveLength(1)
    canvas.redo()
    expect(canvas.items).toHaveLength(2)
    expect(canvas.canRedo).toBe(false)
  })

  it('gives up a stroke when a second finger lands, and pinches instead', () => {
    const { canvas, save, down, move, up } = open()
    canvas.pick('pen')
    down([100, 100], 'touch', 1)
    move([140, 100], 'touch', 1)
    down([300, 100], 'touch', 2)
    expect(canvas.ink).toBeNull()
    move([460, 100], 'touch', 2)
    expect(canvas.view.zoom).toBe(2)
    up([460, 100], 'touch', 2)
    up([140, 100], 'touch', 1)
    expect(canvas.items).toHaveLength(0)
    expect(save).not.toHaveBeenCalled()

    // The fingers going up were not the first half of a double tap.
    canvas.pick('select')
    down([460, 100], 'touch')
    up([460, 100], 'touch')
    expect(canvas.items).toHaveLength(0)
  })

  it('keeps the palm from drawing once a stylus was used', () => {
    const { canvas, down, move, up } = open()
    canvas.pick('pen')
    down([10, 10], 'pen')
    move([90, 10], 'pen')
    up([90, 10], 'pen')
    down([200, 200], 'touch', 2)
    move([260, 230], 'touch', 2)
    up([260, 230], 'touch', 2)
    expect(canvas.items).toHaveLength(1)
    expect(canvas.view).toMatchObject({ x: 60, y: 30 })
  })

  it('adds no step for what changed nothing', () => {
    const { canvas, save, down, up, key } = open(DRAWING)
    // An arrow hooked at both ends has nowhere to go.
    canvas.selection = new Set([3])
    key('ArrowRight')
    // Opened and closed without typing.
    canvas.edit(1)
    canvas.endText()
    // A label nobody wrote in.
    canvas.pick('text')
    down([700, 700])
    up([700, 700])
    expect(canvas.editing).not.toBeNull()
    canvas.endText()
    expect(canvas.items).toHaveLength(3)
    expect(canvas.canUndo).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })

  it('makes a new box and its words one step', () => {
    vi.useFakeTimers()
    const { canvas, save, down, up } = open()
    canvas.pick('box')
    down([300, 300])
    up([300, 300])
    canvas.type('Hal')
    vi.advanceTimersByTime(400)
    expect(save.mock.lastCall![0]).toContain('Hal')
    canvas.type('Half')
    canvas.endText()
    expect(save.mock.lastCall![0]).toContain('Half')
    canvas.undo()
    expect(canvas.items).toHaveLength(0)
    expect(canvas.canUndo).toBe(false)
    expect(save.mock.lastCall![0]).toBe('')
    vi.useRealTimers()
  })

  it('joins a new box from a side of another, or where the arrow is let go', () => {
    const { canvas, down, move, up } = open('b1 0 0 160 60 green A')
    canvas.selection = new Set([1])
    down([184, 30], 'mouse', 1, 'right')
    up([184, 30])
    expect(canvas.items[1]).toMatchObject({ kind: 'box', x: 240, color: 'green' })
    expect(canvas.items[2]).toMatchObject({ from: { box: 1 }, to: { box: 2 } })
    canvas.endText()

    // The paper moved to show the new box whole.
    expect(canvas.view.y).toBeGreaterThan(0)
    canvas.view = { x: 0, y: 0, zoom: 1 }
    canvas.selection = new Set([1])
    down([184, 30], 'mouse', 1, 'right')
    move([500, 500])
    up([500, 500])
    expect(canvas.items[3]).toMatchObject({ kind: 'box', x: 420, y: 470 })
  })

  it('changes nothing in a drawing that is only for reading', () => {
    const { canvas, save, down, move, up, key } = open(DRAWING)
    canvas.readOnly = true
    key('a', { ctrlKey: true })
    key('2')
    key('Delete')
    down([80, 30])
    move([180, 130])
    up([180, 130])
    canvas.edit(1)
    expect(canvas.view).toMatchObject({ x: 100, y: 100 })
    expect(canvas.tool).toBe('select')
    expect(canvas.editing).toBeNull()
    expect(canvas.items).toHaveLength(3)
    expect(save).not.toHaveBeenCalled()
  })

  it('takes what the note says, and forgets steps that no longer apply', () => {
    const { canvas, save, down, move, up } = open(DRAWING)
    down([80, 30])
    move([80, 90])
    up([80, 90])
    const own = save.mock.lastCall![0]
    canvas.load(own)
    expect(canvas.canUndo).toBe(true)

    down([80, 100])
    move([80, 140])
    canvas.load('t9 0 0 red other\nz1 unknown')
    expect(canvas.items).toHaveLength(1)
    expect(canvas.canUndo).toBe(false)
    expect(canvas.busy).toBe(false)
    canvas.selectAll()
    canvas.removeSelected()
    // What this version cannot read stays in the note.
    expect(save.mock.lastCall![0]).toBe('z1 unknown')
  })
})
