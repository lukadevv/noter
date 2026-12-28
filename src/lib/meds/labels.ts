import type { DayRecord } from './records'
import { t } from '$lib/i18n/index.svelte'

/** What a day amounts to, in words: "Taken: 2 · Missed: 1". */
export function describeRecord({ taken, missed, skipped }: DayRecord): string {
  const parts = [
    ['taken', taken],
    ['missed', missed.length],
    ['skipped', skipped],
  ] as const
  const said = parts.filter(([, count]) => count > 0)
  if (said.length === 0) return t('meds.history.nothing')
  return said.map(([name, count]) => `${t(`meds.history.${name}`)}: ${count}`).join(' · ')
}
