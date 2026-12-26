import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { alarm, hzToNote, noteToHz, parseMelody, patternMs, BUILTIN_SOUNDS } from '$lib/audio/beeps'

describe('alarm sounds', () => {
  it('converts note names and pitches both ways', () => {
    expect(noteToHz('A4')).toBe(440)
    expect(noteToHz('A5')).toBe(880)
    expect(noteToHz('C#5')).toBeCloseTo(554.37, 1)
    expect(noteToHz('-')).toBe(0)
    expect(noteToHz('H2')).toBeNull()
    expect(hzToNote(440)).toBe('A4')
    expect(hzToNote(1046.5)).toBe('C6')
    expect(hzToNote(0)).toBe('-')
  })

  it('parses a melody and rejects nonsense', () => {
    expect(parseMelody('A5 - A5')).toEqual([880, 0, 880])
    expect(parseMelody('A5 nope')).toBeNull()
    expect(parseMelody('')).toBeNull()
  })

  it('round-trips every built-in pitch through its note name', () => {
    for (const sound of BUILTIN_SOUNDS) {
      for (const hz of sound.recipe.notes) {
        if (hz > 0) expect(noteToHz(hzToNote(hz))).toBeCloseTo(hz, 0)
      }
      expect(patternMs(sound.recipe)).toBeGreaterThan(0)
    }
  })
})

/** Just enough Web Audio to see what is started and what it still plays through. */
class FakeContext {
  static state: AudioContextState = 'running'
  static beeps = 0
  static outputs: { connected: boolean }[] = []
  currentTime = 0
  destination = {}
  get state() {
    return FakeContext.state
  }
  resume() {
    return Promise.resolve()
  }
  createOscillator() {
    const node = { type: 'sine', frequency: { value: 0 }, connect: (to: unknown) => to, stop: () => {} }
    return { ...node, start: () => void FakeContext.beeps++ }
  }
  createGain() {
    const param = { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }
    const node = { connected: false, gain: param, connect: (to: unknown) => to, disconnect: () => {} }
    node.connect = (to) => {
      if (to === this.destination) {
        node.connected = true
        FakeContext.outputs.push(node)
      }
      return to
    }
    node.disconnect = () => void (node.connected = false)
    return node
  }
}

describe('a ringing alarm', () => {
  const recipe = BUILTIN_SOUNDS[0]!.recipe

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('AudioContext', FakeContext)
    FakeContext.state = 'running'
    FakeContext.beeps = 0
    FakeContext.outputs = []
  })

  afterEach(() => {
    alarm.stopAll()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('cuts the sound at once when it is stopped, and starts no more', () => {
    alarm.ring('a', recipe)
    expect(FakeContext.beeps).toBeGreaterThan(0)
    expect(FakeContext.outputs.some((o) => o.connected)).toBe(true)

    alarm.stop('a')
    expect(FakeContext.outputs.some((o) => o.connected)).toBe(false)
    const beeps = FakeContext.beeps
    vi.advanceTimersByTime(120_000)
    expect(FakeContext.beeps).toBe(beeps)
    expect(alarm.ringing).toEqual([])
  })

  it('stops one alarm without touching another', () => {
    alarm.ring('a', recipe)
    alarm.ring('b', recipe)
    alarm.stop('a')
    expect(alarm.ringing).toEqual(['b'])
    expect(FakeContext.outputs.filter((o) => o.connected)).toHaveLength(1)
  })

  it('ends by itself, even when its length setting is damaged', () => {
    alarm.ring('a', recipe, 1, 5000)
    alarm.ring('b', recipe, 1, Number.NaN)
    alarm.ring('c', recipe, 1, Infinity)
    vi.advanceTimersByTime(10_000)
    expect(alarm.ringing).toEqual(['b', 'c'])
    vi.advanceTimersByTime(60_000)
    expect(alarm.ringing).toEqual([])
  })

  it('does not pile up beeps while the browser holds sound back', () => {
    FakeContext.state = 'suspended'
    alarm.ring('a', recipe)
    vi.advanceTimersByTime(10_000)
    expect(FakeContext.beeps).toBe(0)

    FakeContext.state = 'running'
    vi.advanceTimersByTime(600)
    const onePattern = recipe.notes.filter((hz) => hz > 0).length
    expect(FakeContext.beeps).toBe(onePattern)
  })
})
