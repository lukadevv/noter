<script lang="ts" module>
  /** Month or year, as it was last looked at. */
  const view = $state<{ mode: 'month' | 'year' }>({ mode: 'month' })
</script>

<script lang="ts">
  import { liveQuery } from 'dexie'
  import { tick, untrack } from 'svelte'
  import Icon from '../Icon.svelte'
  import Dialog from '../ui/Dialog.svelte'
  import Segmented from '../ui/Segmented.svelte'
  import { db } from '$lib/db/db'
  import type { Dose, Med } from '$lib/db/schema'
  import { meds } from '$lib/meds/store.svelte'
  import {
    atTime,
    clockTime,
    dayRecords,
    markOf,
    mergeRecords,
    recordOn,
    streak,
    timeValue,
    totals,
    type DayMark,
  } from '$lib/meds/records'
  import { describeRecord } from '$lib/meds/labels'
  import { monthGrid } from '$lib/stats/home'
  import { addDays, dayKey, parseDayKey } from '$lib/utils/dates'
  import { dateLocale } from '$lib/i18n/date-locale.svelte'
  import { t } from '$lib/i18n/index.svelte'

  /**
   * Every dose ever logged, a month or a year at a time. The selected day
   * drives all of it: which period is shown, and the doses listed below it,
   * which can be corrected, added or removed there.
   */
  interface Props {
    /** The medication it opens on, or null for all of them. */
    med: Med | null
    onclose: () => void
  }

  let { med, onclose }: Props = $props()

  let chosen = $state(untrack(() => med?.id ?? ''))
  // The page only holds the last weeks; this reads the whole log.
  let doses = $state.raw<Dose[]>([])
  $effect(() => {
    const sub = liveQuery(() => db.doses.orderBy('takenAt').toArray()).subscribe((rows) => (doses = rows))
    return () => sub.unsubscribe()
  })

  let today = $derived(dayKey(new Date(meds.now)))
  let day = $state(untrack(() => today))
  let year = $derived(Number(day.slice(0, 4)))
  let month = $derived(Number(day.slice(5, 7)) - 1)

  let shown = $derived(chosen ? meds.meds.filter((m) => m.id === chosen) : meds.meds)
  let byMed = $derived(new Map(shown.map((m) => [m.id, dayRecords(m, doses, meds.now)])))
  let records = $derived(mergeRecords([...byMed.values()]))

  let period = $derived(
    view.mode === 'year'
      ? { first: `${day.slice(0, 4)}-01-01`, last: `${day.slice(0, 4)}-12-31` }
      : { first: `${day.slice(0, 8)}01`, last: dayKey(new Date(year, month + 1, 0)) },
  )
  let sum = $derived(totals(records, period.first, period.last))
  let run = $derived(streak(records, today))

  let title = $derived(
    view.mode === 'year'
      ? day.slice(0, 4)
      : new Date(year, month, 1).toLocaleDateString(dateLocale(), { month: 'long', year: 'numeric' }),
  )

  const weekdayFormat = new Intl.DateTimeFormat(dateLocale(), { weekday: 'short' })
  const monthFormat = new Intl.DateTimeFormat(dateLocale(), { month: 'short' })
  const dateFormat = new Intl.DateTimeFormat(dateLocale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })
  // Monday first, like every calendar here.
  const weekdays = Array.from({ length: 7 }, (_, i) => weekdayFormat.format(new Date(2026, 8, 28 + i)))

  const MARKS: Record<DayMark, { icon: string | null; label: string | null }> = {
    full: { icon: 'check', label: 'meds.history.full' },
    partial: { icon: 'minus', label: 'meds.history.partial' },
    missed: { icon: 'x', label: 'meds.history.missed' },
    skipped: { icon: 'arrow-down', label: 'meds.history.skipped' },
    none: { icon: null, label: null },
  }
  const LEGEND = ['full', 'partial', 'missed', 'skipped'] as const

  /** The days of the year as rows of weekdays and columns of weeks. */
  let yearCells = $derived.by(() => {
    const cells: { day: string; row: number; column: number }[] = []
    let at = period.first
    let column = 1
    let row = (parseDayKey(at)!.getDay() + 6) % 7
    for (; at <= period.last; at = addDays(at, 1)) {
      cells.push({ day: at, row: row + 1, column })
      if (++row === 7) {
        row = 0
        column++
      }
    }
    return cells
  })
  let monthLabels = $derived(
    yearCells
      .filter((c) => c.day.endsWith('-01'))
      .map((c) => ({ column: c.column, name: monthFormat.format(parseDayKey(c.day)!) })),
  )

  function describe(key: string): string {
    return `${dateFormat.format(parseDayKey(key)!)}: ${describeRecord(recordOn(records, key))}`
  }

  // --- Moving around ----------------------------------------------------------

  let grid = $state<HTMLElement>()
  let tip = $state<{ text: string; x: number; y: number } | null>(null)

  function go(to: string) {
    day = to > today ? today : to
  }

  function shift(delta: number) {
    const months = view.mode === 'year' ? delta * 12 : delta
    // The same day of that month, or its last one.
    const length = new Date(year, month + months + 1, 0).getDate()
    go(dayKey(new Date(year, month + months, Math.min(Number(day.slice(8)), length))))
  }

  async function onGridKey(event: KeyboardEvent) {
    const across = document.documentElement.dir === 'rtl' ? -1 : 1
    // A step sideways is a day in the month, a week in the year.
    const [side, down] = view.mode === 'year' ? [7, 1] : [1, 7]
    const step = { ArrowLeft: -side * across, ArrowRight: side * across, ArrowUp: -down, ArrowDown: down }[
      event.key
    ]
    if (step !== undefined) go(addDays(day, step))
    else if (event.key === 'PageUp') shift(-1)
    else if (event.key === 'PageDown') shift(1)
    else return
    event.preventDefault()
    await tick()
    grid?.querySelector<HTMLElement>(`[data-day="${day}"]`)?.focus()
  }

  // A year is wider than a phone: bring the selected day into view.
  $effect(() => {
    if (view.mode !== 'year' || !grid) return
    void year
    untrack(() => grid?.querySelector(`[data-day="${day}"]`))?.scrollIntoView({
      inline: 'center',
      block: 'nearest',
    })
  })

  function showTip(event: PointerEvent, key: string) {
    // In the month every day is spelled out already, beside its doses.
    if (event.pointerType !== 'mouse' || view.mode !== 'year') return
    const cell = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const box = grid!.parentElement!.parentElement!.getBoundingClientRect()
    // Kept off the edges, where it would be cut.
    const margin = Math.min(box.width / 2, 170)
    const x = Math.min(Math.max(cell.left + cell.width / 2 - box.left, margin), box.width - margin)
    tip = { text: describe(key), x, y: cell.top - box.top }
  }

  // --- The selected day ---------------------------------------------------------

  interface Entry {
    key: string
    med: Med
    at: number
    /** Null for a dose that was missed. */
    dose: Dose | null
  }

  let entries = $derived.by(() => {
    const list: Entry[] = []
    for (const m of shown) {
      for (const dose of doses) {
        if (dose.medId === m.id && dayKey(new Date(dose.takenAt)) === day)
          list.push({ key: dose.id, med: m, at: dose.takenAt, dose })
      }
      for (const at of recordOn(byMed.get(m.id)!, day).missed)
        list.push({ key: `${m.id}-${at}`, med: m, at, dose: null })
    }
    return list.sort((a, b) => a.at - b.at)
  })

  let editing = $state<{ id: string; time: string } | null>(null)
  let editedAt = $derived(editing ? atTime(day, editing.time) : null)

  async function saveTime(dose: Dose) {
    // Read before the field goes away, and the time in it with it.
    const at = editedAt
    if (at === null || at > Date.now()) return
    editing = null
    await meds.moveDose(dose, at)
  }

  let addTo = $state('')
  let addTime = $state(timeValue(Date.now()))
  let addMed = $derived(shown.find((m) => m.id === addTo) ?? shown[0])
  let addAt = $derived(atTime(day, addTime))

  async function add(event: SubmitEvent) {
    event.preventDefault()
    if (!addMed || addAt === null || addAt > Date.now()) return
    await meds.take(addMed.id, addAt)
  }

  const colour = (m: Med) => m.color ?? 'var(--accent)'
</script>

{#snippet cell(key: string, content: string)}
  {@const mark = key > today ? 'none' : markOf(recordOn(records, key))}
  <button
    class="cell cell--{mark}"
    class:cell--today={key === today}
    class:cell--selected={key === day}
    data-day={key}
    data-mark={mark}
    disabled={key > today}
    tabindex={key === day ? 0 : -1}
    aria-label={describe(key)}
    aria-pressed={key === day}
    aria-current={key === today ? 'date' : undefined}
    onclick={() => go(key)}
    onkeydown={onGridKey}
    onpointerenter={(e) => showTip(e, key)}
  >
    {#if content}
      <span>{content}</span>
      {#if MARKS[mark].icon}<Icon name={MARKS[mark].icon} size={13} />{/if}
    {/if}
  </button>
{/snippet}

<Dialog label={t('meds.history.title')} icon="history" size="xl" {onclose} testid="med-history">
  <div class="history">
    <div class="bar">
      <select class="input which" aria-label={t('meds.history.medication')} bind:value={chosen}>
        <option value="">{t('meds.history.all')}</option>
        {#each meds.meds as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
      </select>
      <Segmented
        label={t('meds.history.view')}
        value={view.mode}
        options={[
          { value: 'month', label: t('meds.history.month') },
          { value: 'year', label: t('meds.history.year') },
        ]}
        onchange={(value) => (view.mode = value)}
      />
      <div class="period">
        <button
          class="btn btn--ghost btn--icon flip"
          aria-label={t('meds.history.previous')}
          onclick={() => shift(-1)}
        >
          <Icon name="chevron-left" size={15} />
        </button>
        <strong class="period-name" data-testid="history-period" aria-live="polite">{title}</strong>
        <button
          class="btn btn--ghost btn--icon flip"
          aria-label={t('meds.history.next')}
          disabled={period.last >= today}
          onclick={() => shift(1)}
        >
          <Icon name="chevron-right" size={15} />
        </button>
        <button class="btn btn--sm" disabled={day === today} onclick={() => go(today)}
          >{t('meds.today')}</button
        >
      </div>
    </div>

    <dl class="stats" data-testid="history-stats">
      {#each [[t('meds.history.adherence'), sum.adherence === null ? '–' : `${Math.round(sum.adherence * 100)}%`], [t('meds.history.streak'), t( 'meds.history.days', { count: run } )], [t('meds.history.taken'), sum.taken], [t('meds.history.missed'), sum.missed], [t('meds.history.skipped'), sum.skipped]] as [name, value] (name)}
        <div>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      {/each}
    </dl>

    <div class="body body--{view.mode}">
      <div class="chart">
        <div class="scroller">
          <div
            class={view.mode}
            role="group"
            aria-label={title}
            bind:this={grid}
            onpointerleave={() => (tip = null)}
          >
            {#if view.mode === 'month'}
              {#each weekdays as weekday, i (i)}<span class="axis" aria-hidden="true">{weekday}</span
                >{/each}
              {#each monthGrid(year, month) as key, i (key ?? `blank-${i}`)}
                {#if key}{@render cell(key, String(Number(key.slice(8))))}{:else}<span></span>{/if}
              {/each}
            {:else}
              {#each monthLabels as label (label.column)}
                <span
                  class="axis"
                  aria-hidden="true"
                  style="grid-area: 1 / {label.column + 1} / auto / span 3">{label.name}</span
                >
              {/each}
              {#each [0, 2, 4] as row (row)}
                <span class="axis" aria-hidden="true" style="grid-area: {row + 2} / 1">{weekdays[row]}</span
                >
              {/each}
              {#each yearCells as at (at.day)}
                <span class="slot" style="grid-area: {at.row + 1} / {at.column + 1}"
                  >{@render cell(at.day, '')}</span
                >
              {/each}
            {/if}
          </div>
        </div>
        {#if tip}<div class="tip" style="left: {tip.x}px; top: {tip.y}px" aria-hidden="true">
            {tip.text}
          </div>{/if}
        <ul class="legend">
          {#each LEGEND as mark (mark)}
            <li><span class="swatch cell--{mark}"></span>{t(MARKS[mark].label!)}</li>
          {/each}
        </ul>
      </div>

      <section class="day" data-testid="history-day" aria-label={dateFormat.format(parseDayKey(day)!)}>
        <h3>{dateFormat.format(parseDayKey(day)!)}</h3>
        {#if entries.length === 0}<p class="faint">{t('meds.history.nothing')}</p>{/if}
        <ul class="entries">
          {#each entries as entry (entry.key)}
            {@const dose = entry.dose}
            <li class="entry" data-testid="history-entry">
              <span class="dot" style="--c: {colour(entry.med)}"></span>
              {#if dose && editing?.id === dose.id}
                <form
                  class="edit"
                  onsubmit={(e) => {
                    e.preventDefault()
                    void saveTime(dose)
                  }}
                >
                  <!-- svelte-ignore a11y_autofocus -->
                  <input
                    class="input"
                    type="time"
                    required
                    autofocus
                    aria-label={t('meds.takenTime')}
                    bind:value={editing.time}
                    onkeydown={(e) => {
                      if (e.key !== 'Escape') return
                      e.stopPropagation()
                      editing = null
                    }}
                  />
                  <button
                    class="btn btn--primary btn--sm"
                    disabled={editedAt === null || editedAt > meds.now + 60_000}>{t('common.save')}</button
                  >
                </form>
              {:else}
                <span class="time">{clockTime(entry.at)}</span>
                <span class="what">
                  {#if shown.length > 1}<span class="truncate">{entry.med.name}</span>{/if}
                  <span class="state state--{dose?.status ?? 'missed'}">
                    {dose
                      ? t(dose.status === 'skipped' ? 'meds.skipped' : 'meds.takenPast')
                      : t('meds.history.notTaken')}
                  </span>
                </span>
                {#if dose}
                  <button
                    class="btn btn--ghost btn--icon"
                    aria-label={t('meds.history.editTime')}
                    onclick={() => (editing = { id: dose.id, time: timeValue(dose.takenAt) })}
                  >
                    <Icon name="pencil" size={14} />
                  </button>
                  <button
                    class="btn btn--ghost btn--icon btn--danger"
                    aria-label={t('meds.deleteDose')}
                    onclick={() => void meds.undo(dose.id)}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                {:else}
                  <button class="btn btn--sm" onclick={() => void meds.take(entry.med.id, entry.at)}>
                    <Icon name="check" size={13} />{t('meds.history.tookIt')}
                  </button>
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
        {#if addMed}
          <form class="add" onsubmit={add} data-testid="history-add">
            {#if shown.length > 1}
              <select
                class="input"
                aria-label={t('meds.history.medication')}
                value={addMed.id}
                onchange={(e) => (addTo = e.currentTarget.value)}
              >
                {#each shown as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
              </select>
            {/if}
            <input
              class="input add-time"
              type="time"
              required
              aria-label={t('meds.takenTime')}
              bind:value={addTime}
            />
            <button class="btn" disabled={addAt === null || addAt > meds.now + 60_000}>
              <Icon name="plus" size={14} />{t('meds.history.add')}
            </button>
          </form>
        {/if}
      </section>
    </div>
  </div>
</Dialog>

<style>
  .history {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  .bar,
  .period,
  .edit,
  .add {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .bar {
    flex-wrap: wrap;
  }

  .which {
    width: auto;
    max-width: 14rem;
  }

  .period {
    margin-inline-start: auto;
  }

  .period-name {
    display: block;
    min-width: 9rem;
    text-align: center;
  }

  .period-name::first-letter {
    text-transform: uppercase;
  }

  :global([dir='rtl']) .flip {
    transform: scaleX(-1);
  }

  .stats {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: var(--space-2);
    margin: 0;
  }

  .stats div {
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius);
    background: var(--surface-2);
  }

  dt {
    color: var(--text-dim);
    font-size: var(--text-sm);
  }

  dd {
    margin: 0;
    font-size: var(--text-lg);
    font-weight: 650;
  }

  .body {
    display: grid;
    gap: var(--space-5);
  }

  .body--month {
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  }

  .chart {
    position: relative;
    min-width: 0;
  }

  .month {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
  }

  .year {
    --cell: 13px;
    display: grid;
    grid-template-columns: auto repeat(53, var(--cell));
    grid-template-rows: 16px repeat(7, var(--cell));
    gap: 3px;
    width: max-content;
    padding: 3px;
  }

  .scroller:has(.year) {
    overflow-x: auto;
  }

  .slot {
    display: grid;
  }

  .axis {
    color: var(--text-faint);
    font-size: var(--text-sm);
    line-height: 1.2;
    white-space: nowrap;
  }

  .month .axis {
    text-align: center;
  }

  .year .axis {
    padding-inline-end: 4px;
    font-size: 10px;
    line-height: var(--cell);
  }

  .cell {
    --edge: transparent;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 0;
    padding: 0;
    border: none;
    color: var(--text-dim);
    font: inherit;
    font-size: var(--text-md);
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }

  .month .cell {
    height: 42px;
    border-radius: var(--radius-sm);
  }

  .year .cell {
    width: var(--cell);
    height: var(--cell);
    border-radius: 3px;
  }

  .cell:disabled {
    opacity: 0.4;
    cursor: default;
  }

  /* Solid, half and hollow as well as green, amber and red. */
  .cell--none,
  .swatch {
    background: var(--surface-2);
  }

  .cell--full {
    background: var(--ok);
    color: var(--bg);
  }

  .cell--partial {
    background: linear-gradient(135deg, var(--warn) 50%, var(--warn-soft) 50%);
    box-shadow: inset 0 0 0 1px var(--warn);
  }

  .month .cell--partial {
    background: var(--warn-soft);
    color: var(--warn);
  }

  .cell--missed {
    background: var(--danger-soft);
    box-shadow: inset 0 0 0 1.5px var(--danger);
    color: var(--danger);
  }

  .cell--skipped {
    background: var(--surface-2);
    box-shadow: inset 0 0 0 1.5px var(--text-faint);
  }

  .cell--today {
    font-weight: 700;
  }

  .cell--today span {
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .cell--selected {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .tip {
    position: absolute;
    z-index: 2;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    box-shadow: var(--shadow-2);
    font-size: var(--text-sm);
    white-space: nowrap;
    pointer-events: none;
    transform: translate(-50%, calc(-100% - 6px));
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
    margin: var(--space-3) 0 0;
    padding: 0;
    list-style: none;
    color: var(--text-dim);
    font-size: var(--text-sm);
  }

  .legend li {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .swatch {
    width: 12px;
    height: 12px;
    border-radius: 3px;
  }

  .swatch.cell--full {
    background: var(--ok);
  }

  .swatch.cell--partial {
    background: linear-gradient(135deg, var(--warn) 50%, var(--warn-soft) 50%);
  }

  .swatch.cell--missed {
    background: var(--danger-soft);
  }

  .day {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  h3 {
    font-size: var(--text-lg);
  }

  h3::first-letter {
    text-transform: uppercase;
  }

  .entries {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .entry {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 40px;
    border-bottom: 1px solid var(--border);
  }

  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--c);
  }

  .time {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }

  .what {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--space-2);
    flex: 1;
    min-width: 0;
  }

  .state {
    color: var(--text-dim);
    font-size: var(--text-md);
  }

  .state--missed {
    color: var(--danger);
  }

  .edit {
    flex: 1;
  }

  .edit .input,
  .add-time {
    width: 7.5rem;
  }

  .add {
    flex-wrap: wrap;
  }

  .add select {
    flex: 1 1 8rem;
    min-width: 0;
    width: auto;
  }

  @media (max-width: 760px) {
    .body--month {
      grid-template-columns: minmax(0, 1fr);
    }

    .stats {
      grid-template-columns: repeat(6, 1fr);
    }

    .stats div {
      grid-column: span 2;
    }

    .stats div:nth-child(-n + 2) {
      grid-column: span 3;
    }

    .period {
      flex: 1 1 100%;
    }

    .period-name {
      flex: 1;
    }
  }
</style>
