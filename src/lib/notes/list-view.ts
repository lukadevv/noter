import type { Note } from '$lib/db/schema'
import { hasImages, textTitle } from '$lib/db/repo/notes'
import { taskStats } from '$lib/md/tasks'
import { addDays, dayKey, parseDayKey } from '$lib/utils/dates'

/**
 * How the notes of a list are ordered and narrowed down. Pure, so the list pane
 * and the folder tree cannot disagree about it.
 */

export const SORT_FIELDS = ['updated', 'created', 'title'] as const
export type SortField = (typeof SORT_FIELDS)[number]

export interface NoteSort {
  by: SortField
  /** Newest first, or Z to A. */
  desc: boolean
}

export const DEFAULT_SORT: NoteSort = { by: 'updated', desc: true }

/** Days back a note must have been modified in, today included. 0 is any time. */
export const SINCE_DAYS = [0, 1, 7, 30] as const
export type SinceDays = (typeof SINCE_DAYS)[number]

export interface NoteFilters {
  pinned: boolean
  /** Has a checklist item still to do. */
  tasks: boolean
  images: boolean
  since: SinceDays
}

export const NO_FILTERS: NoteFilters = { pinned: false, tasks: false, images: false, since: 0 }

export function isFiltering(filters: NoteFilters): boolean {
  return filters.pinned || filters.tasks || filters.images || filters.since > 0
}

const isPinned = (note: Note) => note.pinned === 1 || note.pinnedInFolder === 1

/**
 * Pinned notes first, whatever the order; then by the chosen field. Notes with
 * no words to sort by - encrypted ones, and ones left blank - close an
 * alphabetical list in either direction, most recent first.
 */
export function sortNotes(notes: Note[], sort: NoteSort, locale?: string): Note[] {
  const direction = sort.desc ? -1 : 1
  const newest = (a: Note, b: Note) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt
  const byPin = (a: Note, b: Note) => Number(isPinned(b)) - Number(isPinned(a))

  if (sort.by === 'title') {
    // "Nota 2" comes before "Nota 10", and "Árbol" next to "Arbol".
    const { compare } = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })
    return notes
      .map((note) => ({ note, title: note.encrypted === 1 ? '' : textTitle(note) }))
      .sort(
        (a, b) =>
          byPin(a.note, b.note) ||
          Number(a.title === '') - Number(b.title === '') ||
          compare(a.title, b.title) * direction ||
          newest(a.note, b.note),
      )
      .map((entry) => entry.note)
  }

  const key = sort.by === 'created' ? 'createdAt' : 'updatedAt'
  return [...notes].sort((a, b) => byPin(a, b) || (a[key] - b[key]) * direction || newest(a, b))
}

/** The start of the first day a "modified in the last N days" filter covers. */
function sinceTimestamp(days: SinceDays, now: number): number {
  const first = addDays(dayKey(new Date(now)), 1 - days)
  return parseDayKey(first)?.getTime() ?? 0
}

/**
 * The notes that pass every active filter. An encrypted note's text is not
 * readable here, so it never counts as having tasks or images.
 */
export function filterNotes(notes: Note[], filters: NoteFilters, now: number = Date.now()): Note[] {
  if (!isFiltering(filters)) return notes
  const since = filters.since > 0 ? sinceTimestamp(filters.since, now) : 0
  return notes.filter((note) => {
    if (filters.pinned && !isPinned(note)) return false
    if (note.updatedAt < since) return false
    if ((filters.tasks || filters.images) && note.encrypted === 1) return false
    if (filters.images && !hasImages(note)) return false
    if (filters.tasks) {
      const { done, total } = taskStats(note.body)
      if (done >= total) return false
    }
    return true
  })
}

/** The filters without those that would hide a note created just now. */
export function filtersForNewNote(filters: NoteFilters): NoteFilters {
  return { ...NO_FILTERS, since: filters.since }
}
