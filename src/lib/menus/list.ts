import type { MenuItem } from '$lib/ui-types'
import { SINCE_DAYS, SORT_FIELDS, NO_FILTERS, isFiltering, type SinceDays } from '$lib/notes/list-view'
import { notes } from '$lib/stores/notes.svelte'
import { theme } from '$lib/stores/theme.svelte'
import { t } from '$lib/i18n/index.svelte'

export const sinceLabel = (days: SinceDays): string => t(`list.since.${days}`)

/** The order of the list and what narrows it down, in one menu. */
export function listViewMenuItems(): MenuItem[] {
  const sort = theme.settings.noteSort
  const filters = notes.filters
  const alphabetical = sort.by === 'title'

  const order: MenuItem[] = [
    ...SORT_FIELDS.map((by) => ({
      id: `sort-${by}`,
      label: t(`list.sort.${by}`),
      checked: sort.by === by,
      // Each order starts the way it is usually read: newest first, or A to Z.
      run: () => {
        if (sort.by !== by) theme.update({ noteSort: { by, desc: by !== 'title' } })
      },
    })),
    ...[true, false].map((first) => {
      const desc = alphabetical ? !first : first
      return {
        id: first ? 'sort-first' : 'sort-last',
        label: t(
          alphabetical
            ? first
              ? 'list.sort.az'
              : 'list.sort.za'
            : first
              ? 'list.sort.newest'
              : 'list.sort.oldest',
        ),
        checked: sort.desc === desc,
        separatorBefore: first,
        run: () => theme.update({ noteSort: { ...sort, desc } }),
      }
    }),
  ]

  return [
    // A search puts the best matches first, so there is no order to choose.
    ...(notes.ranked ? [] : order),
    ...(['pinned', 'tasks', 'images'] as const).map((key, i) => ({
      id: `filter-${key}`,
      label: t(`list.filter.${key}`),
      checked: filters[key],
      separatorBefore: i === 0 && !notes.ranked,
      run: () => notes.setFilters({ [key]: !filters[key] }),
    })),
    {
      id: 'filter-since',
      label: t('list.filter.since'),
      submenu: SINCE_DAYS.map((since) => ({
        id: `since-${since}`,
        label: sinceLabel(since),
        checked: filters.since === since,
        run: () => notes.setFilters({ since }),
      })),
    },
    ...(isFiltering(filters)
      ? [
          {
            id: 'filter-clear',
            label: t('list.clearFilters'),
            icon: 'x',
            separatorBefore: true,
            run: () => notes.setFilters(NO_FILTERS),
          },
        ]
      : []),
  ]
}
