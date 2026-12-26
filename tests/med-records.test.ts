import { describe, expect, it } from 'vitest'
import type { Dose, Med } from '$lib/db/schema'
import { dayRecords, lastDays, markOf, mergeRecords, recordOn, streak, totals } from '$lib/meds/records'

/** Local time in June 2026; the 1st is a Monday. */
const at = (day: number, hour = 0, minute = 0) => new Date(2026, 5, day, hour, minute).getTime()
const key = (day: number) => `2026-06-${String(day).padStart(2, '0')}`

function med(intervalHours: number, extra: Partial<Med> = {}): Med {
  return {
    id: 'm',
    name: 'Pill',
    dose: '',
    color: null,
    intervalHours,
    leadMinutes: 60,
    notes: '',
    stock: null,
    perDose: 1,
    active: 1,
    notifiedDue: 0,
    order: 1,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  }
}

const taken = (takenAt: number, extra: Partial<Dose> = {}): Dose => ({
  id: `d${takenAt}`,
  medId: 'm',
  takenAt,
  status: 'taken',
  createdAt: takenAt,
  updatedAt: takenAt,
  ...extra,
})

const marks = (m: Med, doses: Dose[], now: number, days: number[]) => {
  const records = dayRecords(m, doses, now)
  return days.map((d) => markOf(recordOn(records, key(d))))
}

describe('a daily medication', () => {
  it('marks a day green at whatever time the dose was taken', () => {
    // Earlier, later, almost at midnight: the reported bug was that taking it
    // before the hour of the first dose ever left the day grey.
    const doses = [at(1, 8), at(2, 7, 30), at(3, 13), at(4, 6), at(5, 23, 50), at(6, 9)].map((t) =>
      taken(t),
    )
    expect(marks(med(24), doses, at(6, 9, 1), [1, 2, 3, 4, 5, 6])).toEqual(Array(6).fill('full'))
  })

  it('marks a day without its dose as missed once the next has come round', () => {
    const doses = [taken(at(1, 8)), taken(at(3, 7, 30))]
    expect(marks(med(24), doses, at(3, 12), [1, 2, 3])).toEqual(['full', 'missed', 'full'])
    expect(recordOn(dayRecords(med(24), doses, at(3, 12)), key(2)).missed).toEqual([at(2, 8)])
  })

  it('does not call today missed while there is time to take it', () => {
    const doses = [taken(at(1, 8))]
    expect(marks(med(24), doses, at(2, 22), [1, 2])).toEqual(['full', 'none'])
    expect(marks(med(24), doses, at(3, 9), [1, 2, 3])).toEqual(['full', 'missed', 'none'])
  })

  it('does not blame the day before for a dose taken after midnight', () => {
    const doses = [taken(at(1, 22)), taken(at(3, 0, 30)), taken(at(3, 22))]
    expect(marks(med(24), doses, at(3, 23), [1, 2, 3])).toEqual(['full', 'none', 'full'])
  })

  it('turns a missed day green when the dose is logged afterwards', () => {
    const doses = [taken(at(1, 8)), taken(at(3, 8))]
    expect(marks(med(24), doses, at(3, 9), [2])).toEqual(['missed'])
    expect(marks(med(24), [...doses, taken(at(2, 21))], at(3, 9), [1, 2, 3])).toEqual(Array(3).fill('full'))
  })

  it('counts a dose skipped by mistake and then taken as taken', () => {
    const doses = [taken(at(1, 8)), taken(at(2, 8), { status: 'skipped' }), taken(at(2, 9))]
    expect(marks(med(24), doses, at(2, 10), [2])).toEqual(['full'])
    expect(marks(med(24), doses.slice(0, 2), at(2, 10), [2])).toEqual(['skipped'])
  })

  it('keeps a double dose from hiding anything', () => {
    const doses = [taken(at(1, 8)), taken(at(1, 8, 5)), taken(at(3, 8))]
    expect(marks(med(24), doses, at(3, 9), [1, 2, 3])).toEqual(['full', 'missed', 'full'])
  })

  it('stays in step across a clock change and a leap day', () => {
    const daily = (year: number, month: number, from: number, count: number) =>
      Array.from({ length: count }, (_, i) => taken(new Date(year, month, from + i, 8).getTime()))
    for (const [year, month, from] of [
      [2026, 2, 6], // US and European spring changes
      [2026, 9, 23], // and the autumn ones
      [2028, 1, 27], // 29 February
    ] as const) {
      const doses = daily(year, month, from, 25)
      const records = dayRecords(med(24), doses, doses.at(-1)!.takenAt + 1000)
      expect([...records.values()].map(markOf)).toEqual(Array(25).fill('full'))
    }
  })
})

describe('other intervals', () => {
  it.each([
    [12, [8, 20]],
    [8, [7, 15, 23]],
    [4, [0, 4, 8, 12, 16, 20]],
    [6, [6, 12, 18, 23.9]],
  ])('marks every day green when all doses of an every-%i-hours course are taken', (hours, times) => {
    const doses = [1, 2, 3, 4].flatMap((d) => times.map((h) => taken(at(d) + h * 3_600_000)))
    expect(marks(med(hours), doses, at(4, 23, 59), [1, 2, 3, 4])).toEqual(Array(4).fill('full'))
  })

  it('marks a day with some doses missing as partial', () => {
    const doses = [taken(at(1, 8)), taken(at(1, 20)), taken(at(2, 8)), taken(at(3, 8))]
    expect(marks(med(12), doses, at(3, 9), [1, 2, 3])).toEqual(['full', 'partial', 'full'])
    expect(recordOn(dayRecords(med(12), doses, at(3, 9)), key(2)).missed).toEqual([at(2, 20)])
  })

  it('lets a late dose move the next one', () => {
    // Every 12 h: 8, 14 h late at 22, then on from there.
    const doses = [taken(at(1, 8)), taken(at(1, 22)), taken(at(2, 10)), taken(at(2, 21))]
    expect(marks(med(12), doses, at(2, 22), [1, 2])).toEqual(['full', 'full'])
  })

  it('expects nothing on the days in between when it is every other day', () => {
    const doses = [taken(at(1, 8)), taken(at(3, 9)), taken(at(7, 8))]
    expect(marks(med(48), doses, at(7, 9), [1, 2, 3, 4, 5, 6, 7])).toEqual([
      'full',
      'none',
      'full',
      'none',
      'missed',
      'none',
      'full',
    ])
  })
})

describe('changes to the course', () => {
  it('misses nothing while reminders are paused', () => {
    const doses = [taken(at(1, 8)), taken(at(10, 8))]
    const pauses = [{ from: at(2, 7), to: at(9, 12) }]
    expect(totals(dayRecords(med(24, { pauses }), doses, at(10, 9)), key(1), key(10)).missed).toBe(0)
    const still = med(24, { active: 0, pauses: [{ from: at(3, 7), to: null }] })
    expect(marks(still, doses.slice(0, 1), at(20), [2, 3, 10])).toEqual(['missed', 'none', 'none'])
    // Paused by an earlier version, which did not write down when.
    expect(marks(med(24, { active: 0 }), doses.slice(0, 1), at(20), [2, 3])).toEqual(['none', 'none'])
  })

  it('judges past doses by the interval they were taken under', () => {
    const daily = [1, 2, 3].map((d) => taken(at(d, 8), { intervalHours: 24 }))
    const now = med(8)
    const doses = [...daily, taken(at(4, 8)), taken(at(4, 16)), taken(at(4, 23))]
    expect(marks(now, doses, at(4, 23, 30), [1, 2, 3, 4])).toEqual(Array(4).fill('full'))
  })

  it('ignores other medication and has nothing before the first dose', () => {
    expect(dayRecords(med(24), [], at(5)).size).toBe(0)
    expect(dayRecords(med(24), [taken(at(1), { medId: 'other' })], at(5)).size).toBe(0)
    expect(marks(med(24), [taken(at(3, 8))], at(3, 9), [1, 2, 3])).toEqual(['none', 'none', 'full'])
  })
})

describe('summaries', () => {
  const doses = [1, 2, 4, 5, 6].map((d) => taken(at(d, 8)))
  const records = dayRecords(med(24), doses, at(6, 9))

  it('adds up a period', () => {
    expect(totals(records, key(1), key(6))).toEqual({ taken: 5, skipped: 0, missed: 1, adherence: 5 / 6 })
    expect(totals(records, key(4), key(5)).adherence).toBe(1)
    expect(totals(records, '2025-01-01', '2025-12-31').adherence).toBeNull()
  })

  it('counts the days since the last miss', () => {
    expect(streak(records, key(6))).toBe(3)
    // Not taken yet today: the streak stands, without today.
    expect(streak(dayRecords(med(24), doses, at(7, 7)), key(7))).toBe(3)
    expect(streak(dayRecords(med(24), doses, at(9, 9)), key(9))).toBe(0)
    expect(streak(new Map(), key(6))).toBe(0)
  })

  it('merges medications day by day', () => {
    const other = dayRecords(
      med(24, { id: 'o' }),
      [1, 3, 6].map((d) => taken(at(d, 9), { medId: 'o' })),
      at(6, 10),
    )
    const both = mergeRecords([records, other])
    expect([1, 2, 3, 4, 6].map((d) => markOf(recordOn(both, key(d))))).toEqual([
      'full',
      'partial',
      'partial',
      'partial',
      'full',
    ])
    // The parts are left alone.
    expect(recordOn(records, key(1)).taken).toBe(1)
  })

  it('lists the last days, oldest first', () => {
    expect(lastDays(at(2, 12), 3)).toEqual(['2026-05-31', '2026-06-01', '2026-06-02'])
  })
})
