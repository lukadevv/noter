import { describe, expect, it } from 'vitest'
import { emptyNote } from '$lib/db/repo/notes'
import {
  DEFAULT_SORT,
  NO_FILTERS,
  filterNotes,
  filtersForNewNote,
  isFiltering,
  sortNotes,
} from '$lib/notes/list-view'
import { migrateSettings } from '$lib/db/repo/settings'
import type { Note } from '$lib/db/schema'

const note = (title: string, patch: Partial<Note> = {}): Note => ({
  ...emptyNote({ title }),
  createdAt: 0,
  updatedAt: 0,
  ...patch,
})

const titles = (list: Note[]) => list.map((n) => n.title)

describe('the order of a list', () => {
  it('puts the note modified last on top unless told otherwise', () => {
    const list = [
      note('old', { createdAt: 3, updatedAt: 1 }),
      note('new', { createdAt: 1, updatedAt: 3 }),
      note('middle', { createdAt: 2, updatedAt: 2 }),
    ]
    expect(titles(sortNotes(list, DEFAULT_SORT))).toEqual(['new', 'middle', 'old'])
    expect(titles(sortNotes(list, { by: 'updated', desc: false }))).toEqual(['old', 'middle', 'new'])
    expect(titles(sortNotes(list, { by: 'created', desc: true }))).toEqual(['old', 'middle', 'new'])
    expect(titles(sortNotes(list, { by: 'created', desc: false }))).toEqual(['new', 'middle', 'old'])
  })

  it('does not touch the list it was given', () => {
    const list = [note('a', { updatedAt: 1 }), note('b', { updatedAt: 2 })]
    for (const by of ['updated', 'created', 'title'] as const) sortNotes(list, { by, desc: true })
    expect(titles(list)).toEqual(['a', 'b'])
  })

  it('keeps pinned notes on top in every order and direction', () => {
    const list = [
      note('b', { updatedAt: 9, createdAt: 9 }),
      note('a', { updatedAt: 5, createdAt: 5, pinned: 1 }),
      note('c', { updatedAt: 1, createdAt: 1, pinnedInFolder: 1 }),
    ]
    for (const by of ['updated', 'created', 'title'] as const) {
      for (const desc of [true, false]) {
        expect(titles(sortNotes(list, { by, desc })).at(-1), `${by} ${desc}`).toBe('b')
      }
    }
  })

  it('sorts titles as people read them: accents, case and numbers', () => {
    const list = ['Nota 10', 'zorro', 'Árbol', 'nota 2', 'Ñandú', 'arena'].map((title) => note(title))
    expect(titles(sortNotes(list, { by: 'title', desc: false }, 'es'))).toEqual([
      'Árbol',
      'arena',
      'nota 2',
      'Nota 10',
      'Ñandú',
      'zorro',
    ])
    expect(titles(sortNotes(list, { by: 'title', desc: true }, 'es'))[0]).toBe('zorro')
  })

  it('uses the first line of a note without a title, and leaves the rest for the end', () => {
    const list = [
      note('', { body: '', updatedAt: 1, id: 'blank' }),
      note('ciphertext', { encrypted: 1, updatedAt: 2, id: 'locked' }),
      note('', { body: '# Bread', id: 'bread' }),
      note('Zebra', { id: 'zebra' }),
    ]
    const ids = (desc: boolean) => sortNotes(list, { by: 'title', desc }, 'en').map((n) => n.id)
    expect(ids(false)).toEqual(['bread', 'zebra', 'locked', 'blank'])
    expect(ids(true)).toEqual(['zebra', 'bread', 'locked', 'blank'])
  })
})

describe('the filters of a list', () => {
  const now = new Date(2026, 6, 15, 10, 30).getTime()
  const at = (day: number, hour = 0, minute = 0) => new Date(2026, 6, day, hour, minute).getTime()

  it('shows everything when none is on', () => {
    const list = [note('a')]
    expect(isFiltering(NO_FILTERS)).toBe(false)
    expect(filterNotes(list, NO_FILTERS, now)).toBe(list)
  })

  it('narrows by pin, open tasks and images, and combines them', () => {
    const list = [
      note('pinned', { pinned: 1 }),
      note('todo', { body: '- [x] one\n- [ ] two' }),
      note('done', { body: '- [x] one' }),
      note('stored', { body: '![[img:0b6f1c1e-7f0e-4c0e-9d6c-0f1f2a3b4c5d]]' }),
      note('linked', { body: '![photo](https://example.com/a.png)' }),
      note('both', { pinned: 1, body: '- [ ] buy ![photo](https://example.com/a.png)' }),
    ]
    const only = (patch: Partial<typeof NO_FILTERS>) =>
      titles(filterNotes(list, { ...NO_FILTERS, ...patch }, now))
    expect(only({ pinned: true })).toEqual(['pinned', 'both'])
    expect(only({ tasks: true })).toEqual(['todo', 'both'])
    expect(only({ images: true })).toEqual(['stored', 'linked', 'both'])
    expect(only({ pinned: true, tasks: true, images: true })).toEqual(['both'])
  })

  it('never claims to know what is inside an encrypted note', () => {
    const locked = note('x', { encrypted: 1, body: '- [ ] looks like a task ![a](b)', pinned: 1 })
    expect(filterNotes([locked], { ...NO_FILTERS, tasks: true }, now)).toEqual([])
    expect(filterNotes([locked], { ...NO_FILTERS, images: true }, now)).toEqual([])
    expect(filterNotes([locked], { ...NO_FILTERS, pinned: true }, now)).toEqual([locked])
  })

  it('counts days from midnight, today included', () => {
    const list = [
      note('just now', { updatedAt: now }),
      note('midnight', { updatedAt: at(15) }),
      note('last night', { updatedAt: at(14, 23, 59) }),
      note('6 days ago', { updatedAt: at(9) }),
      note('7 days ago', { updatedAt: at(8, 23, 59) }),
    ]
    const since = (days: 1 | 7 | 30) => titles(filterNotes(list, { ...NO_FILTERS, since: days }, now))
    expect(since(1)).toEqual(['just now', 'midnight'])
    expect(since(7)).toEqual(['just now', 'midnight', 'last night', '6 days ago'])
    expect(since(30)).toHaveLength(5)
  })

  it('lets a note created just now through', () => {
    const all = { pinned: true, tasks: true, images: true, since: 1 as const }
    const fresh = note('', { updatedAt: now })
    expect(filterNotes([fresh], filtersForNewNote(all), now)).toEqual([fresh])
    expect(filtersForNewNote(all).since).toBe(1)
  })
})

describe('the sort setting', () => {
  it('starts as last modified for people coming from an older version', () => {
    expect(migrateSettings({ themeId: 'dark' }).noteSort).toEqual({ by: 'updated', desc: true })
    expect(migrateSettings({ noteSort: { by: 'title', desc: false } }).noteSort).toEqual({
      by: 'title',
      desc: false,
    })
  })
})
