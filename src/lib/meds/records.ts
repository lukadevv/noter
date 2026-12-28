/**
 * What happened on each day: doses taken, skipped and missed.
 *
 * A dose is due one interval after the one before it, however late that one
 * was, so missed doses are the gaps in the chain of doses actually logged -
 * not slots on a fixed timetable. Someone who takes a daily pill at eight one
 * day and at eleven the next has missed nothing. Pure functions over plain
 * data; the page and the history panel both draw from here.
 */
import type { Dose, Med } from '$lib/db/schema'
import { addDays, dayKey, parseDayKey } from '$lib/utils/dates'
import { HOUR, perDay } from './schedule'

export interface DayRecord {
  taken: number
  skipped: number
  /** When each missed dose was due. */
  missed: number[]
}

export type DayRecords = Map<string, DayRecord>

/** `full` is every dose of the day, `partial` some of them, `none` nothing due or logged. */
export type DayMark = 'full' | 'partial' | 'missed' | 'skipped' | 'none'

/**
 * How much of an interval early a dose may come and still leave the previous
 * one missed: at eight on Monday and half past seven on Wednesday, Tuesday's
 * was missed even though two whole intervals have not gone by.
 */
const EARLY = 0.25

const NOTHING: DayRecord = { taken: 0, skipped: 0, missed: [] }

const paused = (med: Med, at: number) =>
  med.pauses?.some((p) => at >= p.from && (p.to === null || at < p.to)) ?? false

/** Every day anything happened or should have, from the first dose logged up to `now`. */
export function dayRecords(med: Med, doses: Dose[], now: number): DayRecords {
  const own = doses.filter((d) => d.medId === med.id).sort((a, b) => a.takenAt - b.takenAt)
  const days: DayRecords = new Map()
  /** Doses that make a day complete, for medication taken at least daily. */
  const complete = new Map<string, number>()

  const on = (at: number, hours: number): DayRecord => {
    const key = dayKey(new Date(at))
    let record = days.get(key)
    if (!record) days.set(key, (record = { taken: 0, skipped: 0, missed: [] }))
    if (hours <= 24) complete.set(key, Math.max(complete.get(key) ?? 0, perDay({ intervalHours: hours })))
    return record
  }

  own.forEach((dose, i) => {
    const next = own[i + 1]
    // The interval it was taken under: changing it later does not rewrite the past.
    const hours = next ? (dose.intervalHours ?? med.intervalHours) : med.intervalHours
    on(dose.takenAt, hours)[dose.status]++

    // Paused before pauses were recorded: there is no telling since when.
    const untracked = !next && !med.active && !med.pauses?.some((p) => p.to === null)
    const until = next ? next.takenAt : untracked ? dose.takenAt : now
    const interval = hours * HOUR
    const gaps = Math.floor((until - dose.takenAt) / interval + EARLY) - 1
    for (let k = 1; k <= gaps; k++) {
      const due = dose.takenAt + k * interval
      if (!paused(med, due)) on(due, hours).missed.push(due)
    }
  })

  // A day with all its doses is complete at whatever hours they were taken, and
  // a dose skipped by mistake and then taken was not skipped.
  for (const [key, record] of days) {
    const limit = complete.get(key)
    if (limit === undefined) continue
    const room = Math.max(0, limit - record.taken)
    record.skipped = Math.min(record.skipped, room)
    record.missed.splice(0, record.missed.length - Math.max(0, room - record.skipped))
  }
  return days
}

/** The records of several medications as one. */
export function mergeRecords(all: DayRecords[]): DayRecords {
  if (all.length === 1) return all[0]!
  const merged: DayRecords = new Map()
  for (const days of all) {
    for (const [key, record] of days) {
      const sum = merged.get(key) ?? NOTHING
      merged.set(key, {
        taken: sum.taken + record.taken,
        skipped: sum.skipped + record.skipped,
        missed: [...sum.missed, ...record.missed],
      })
    }
  }
  return merged
}

export const recordOn = (days: DayRecords, day: string): DayRecord => days.get(day) ?? NOTHING

export function markOf({ taken, skipped, missed }: DayRecord): DayMark {
  if (taken > 0) return missed.length + skipped > 0 ? 'partial' : 'full'
  if (missed.length > 0) return 'missed'
  return skipped > 0 ? 'skipped' : 'none'
}

/** The last `count` day keys, oldest first, ending with the day of `now`. */
export function lastDays(now: number, count: number): string[] {
  const today = dayKey(new Date(now))
  return Array.from({ length: count }, (_, i) => addDays(today, i - count + 1))
}

export interface Totals {
  taken: number
  skipped: number
  missed: number
  /** Share of the doses due that were taken, 0–1; null when none were. */
  adherence: number | null
}

/** Totals from `first` to `last`, both included (day keys sort as dates). */
export function totals(days: DayRecords, first: string, last: string): Totals {
  const sum = { taken: 0, skipped: 0, missed: 0 }
  for (const [key, record] of days) {
    if (key < first || key > last) continue
    sum.taken += record.taken
    sum.skipped += record.skipped
    sum.missed += record.missed.length
  }
  const due = sum.taken + sum.skipped + sum.missed
  return { ...sum, adherence: due ? sum.taken / due : null }
}

/**
 * Days in a row without missing a dose, up to today. Today only counts once
 * something was taken: the day is not over.
 */
export function streak(days: DayRecords, today: string): number {
  let first = today
  for (const key of days.keys()) if (key < first) first = key
  let count = 0
  for (let day = today; day >= first; day = addDays(day, -1)) {
    const record = recordOn(days, day)
    if (record.missed.length > 0) break
    if (day !== today || record.taken > 0) count++
  }
  return count
}

/** "08:05" on a given day as a timestamp, or null when either is missing. */
export function atTime(day: string, time: string): number | null {
  const date = parseDayKey(day)
  const parts = /^(\d{1,2}):(\d{2})/.exec(time)
  if (!date || !parts) return null
  date.setHours(Number(parts[1]), Number(parts[2]), 0, 0)
  return date.getTime()
}

/** The value of a time field for a moment: always 24 h with a leading zero. */
export function timeValue(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** That moment as people read it, in their locale. */
export const clockTime = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
