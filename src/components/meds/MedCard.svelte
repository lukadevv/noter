<script lang="ts">
  import Icon from '../Icon.svelte'
  import ProgressRing from '../ui/ProgressRing.svelte'
  import CheckBurst from '../ui/CheckBurst.svelte'
  import { confirm } from '$lib/stores/confirm.svelte'
  import { meds } from '$lib/meds/store.svelte'
  import { dosesLeft, formatSpan, lowStock } from '$lib/meds/schedule'
  import { clockTime, dayRecords, lastDays, markOf, recordOn, totals } from '$lib/meds/records'
  import { describeRecord } from '$lib/meds/labels'
  import { parseDayKey } from '$lib/utils/dates'
  import type { Med } from '$lib/db/schema'
  import { menu } from '$lib/stores/menu.svelte'
  import { contextmenu } from '$lib/ui/contextmenu'
  import type { MenuItem } from '$lib/ui-types'
  import { dateLocale } from '$lib/i18n/date-locale.svelte'
  import { t } from '$lib/i18n/index.svelte'

  interface Props {
    med: Med
    /** A compact card for the dashboard: no history, no secondary actions. */
    compact?: boolean
    onedit?: (med: Med) => void
    ontakeat?: (med: Med) => void
    onhistory?: (med: Med) => void
  }

  let { med, compact = false, onedit, ontakeat, onhistory }: Props = $props()

  let status = $derived(meds.statuses.get(med.id))
  let records = $derived(dayRecords(med, meds.doses, meds.now))
  let days = $derived(lastDays(meds.now, 7))
  let rate = $derived(totals(records, days[0]!, days.at(-1)!).adherence)
  /** When it was taken today, as text; empty when it was not. */
  let takenToday = $derived(
    recordOn(records, days.at(-1)!).taken === 0
      ? ''
      : meds.doses
          .filter(
            (d) =>
              d.medId === med.id &&
              d.status === 'taken' &&
              d.takenAt >= parseDayKey(days.at(-1)!)!.getTime(),
          )
          .map((d) => clockTime(d.takenAt))
          .join(', '),
  )
  /** Nothing to do for now: taken, and the next one is not close. */
  let settled = $derived(status?.state === 'ok')
  let left = $derived(dosesLeft(med))
  /** Replays the check animation after a dose is logged. */
  let logged = $state(0)
  let showCheck = $state(false)
  let checkTimer: ReturnType<typeof setTimeout> | undefined

  async function take(at?: number) {
    if (!(await meds.requestTake(med.id, at))) return
    logged++
    showCheck = true
    clearTimeout(checkTimer)
    checkTimer = setTimeout(() => (showCheck = false), 1400)
  }

  async function remove() {
    const ok = await confirm.ask({
      title: t('meds.deleteTitle', { name: med.name }),
      body: t('meds.deleteBody'),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    })
    if (ok) await meds.remove(med.id)
  }

  $effect(() => () => clearTimeout(checkTimer))

  /** A stock bar is out of three weeks' worth, so "low" (three days) reads as nearly empty. */
  let stockRatio = $derived(
    left === null ? null : Math.min(1, left / Math.max(1, (24 / med.intervalHours) * 21)),
  )

  const dayFormat = new Intl.DateTimeFormat(dateLocale(), { weekday: 'long', day: 'numeric' })

  const TONE = {
    first: 'var(--accent)',
    ok: 'var(--ok)',
    soon: 'var(--accent)',
    due: 'var(--warn)',
    overdue: 'var(--danger)',
    paused: 'var(--text-faint)',
  } as const

  let line = $derived.by(() => {
    if (!status) return ''
    switch (status.state) {
      case 'first':
        return t('meds.state.first')
      case 'paused':
        return t('meds.state.paused')
      case 'due':
        return t('meds.state.due')
      case 'overdue':
        return t('meds.state.overdue', { span: formatSpan(status.remaining) })
      default:
        return t('meds.state.next', {
          span: formatSpan(status.remaining),
          time: clockTime(status.nextDue!),
        })
    }
  })

  function items(): MenuItem[] {
    return [
      { id: 'take', label: t('meds.taken'), icon: 'circle-check', run: () => void take() },
      ...(ontakeat
        ? [{ id: 'take-at', label: t('meds.takenAt'), icon: 'clock', run: () => ontakeat(med) }]
        : []),
      { id: 'skip', label: t('meds.skip'), icon: 'arrow-down', run: () => void meds.skip(med) },
      ...(status?.last
        ? [
            {
              id: 'undo',
              label: t('meds.undoLast'),
              icon: 'restore',
              run: () => void meds.undo(status!.last!.id),
            },
          ]
        : []),
      ...(onhistory
        ? [
            {
              id: 'history',
              label: t('meds.history.title'),
              icon: 'history',
              separatorBefore: true,
              run: () => onhistory(med),
            },
          ]
        : []),
      ...(onedit
        ? [
            {
              id: 'edit',
              label: t('meds.edit'),
              icon: 'pencil',
              run: () => onedit(med),
            },
          ]
        : []),
      {
        id: 'pause',
        label: t(med.active ? 'meds.pause' : 'meds.resume'),
        icon: med.active ? 'pause' : 'play',
        run: () => void meds.setActive(med.id, !med.active),
      },
      {
        id: 'delete',
        label: t('common.delete'),
        icon: 'trash',
        danger: true,
        separatorBefore: true,
        run: () => void remove(),
      },
    ]
  }
</script>

<article
  class="card surface card--{status?.state ?? 'first'}"
  class:card--compact={compact}
  style={med.color ? `--med: ${med.color}` : ''}
  data-testid="med-card"
  use:contextmenu={items}
>
  <div class="dial">
    <ProgressRing
      value={status?.state === 'first' || !status
        ? 0
        : settled || status.state === 'soon'
          ? 1 - status.progress
          : 1}
      size={compact ? 52 : 72}
      stroke={compact ? 5 : 6}
      color={TONE[status?.state ?? 'first']}
      label={med.name}
    >
      {#if showCheck}
        {#key logged}<CheckBurst size={compact ? 26 : 34} />{/key}
      {:else}
        <span class="pill-icon" class:pill-icon--taken={settled && takenToday}>
          <Icon name={settled && takenToday ? 'check' : 'pill'} size={compact ? 18 : 22} />
        </span>
      {/if}
    </ProgressRing>
  </div>

  <div class="info">
    <div class="title">
      <strong class="truncate">{med.name}</strong>
      {#if med.dose}<span class="dose faint">{med.dose}</span>{/if}
    </div>
    <span class="status status--{status?.state}" data-testid="med-status">{line}</span>
    {#if takenToday}
      <span class="taken" data-testid="med-taken-today">
        <Icon name="check" size={13} />{t('meds.takenToday', { times: takenToday })}
      </span>
    {/if}
    {#if !compact}
      <span class="meta faint">
        <Icon name="clock" size={12} />
        {t('meds.everyN', { hours: med.intervalHours })}
        {#if left !== null}
          <span class="stock" class:low={lowStock(med)}>
            <span class="stock-bar"
              ><span class="stock-fill" style="width: {(stockRatio ?? 0) * 100}%"></span></span
            >
            {t('meds.left', { count: left })}
          </span>
        {/if}
      </span>
      <div class="days" role="group" aria-label={t('meds.lastWeek')} data-testid="med-week">
        {#each days as day (day)}
          {@const record = recordOn(records, day)}
          {@const label = `${dayFormat.format(parseDayKey(day)!)}: ${describeRecord(record)}`}
          <span class="day day--{markOf(record)}" role="img" aria-label={label} title={label}></span>
        {/each}
        {#if rate !== null}<span class="rate faint">{Math.round(rate * 100)}%</span>{/if}
        {#if onhistory}
          <button class="link" onclick={() => onhistory(med)}>{t('meds.history.title')}</button>
        {/if}
      </div>
    {/if}
  </div>

  <div class="actions">
    <button
      class="btn btn--pill take"
      class:btn--primary={!settled}
      data-testid="take-dose"
      onclick={() => void take()}
    >
      <Icon name="check" size={15} />{t('meds.taken')}
    </button>
    <button
      class="btn btn--ghost btn--icon"
      aria-label={t('meds.actions')}
      onclick={(e) => menu.open(items(), e.currentTarget, med.name)}
    >
      <Icon name="more" size={15} />
    </button>
  </div>
</article>

<style>
  .card {
    --med: var(--accent);
    display: flex;
    align-items: center;
    gap: var(--space-4);
    padding: var(--space-4);
    transition: border-color var(--dur-2);
  }

  .card::before {
    content: '';
    position: absolute;
    inset-block: 12px;
    inset-inline-start: 0;
    width: 3px;
    border-start-end-radius: 3px;
    border-end-end-radius: 3px;
    background: var(--med);
    opacity: 0.8;
  }

  .pill-icon {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: color-mix(in oklab, var(--med) 16%, transparent);
    color: var(--med);
  }

  .pill-icon--taken {
    background: var(--ok-soft);
    color: var(--ok);
  }

  .taken {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--ok);
    font-size: var(--text-md);
    font-weight: 600;
  }

  .link {
    margin-inline-start: var(--space-2);
    padding: 0;
    border: none;
    background: none;
    color: var(--text-dim);
    font: inherit;
    font-size: var(--text-sm);
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }

  .link:hover {
    color: var(--text);
  }

  .meta {
    display: flex;
    align-items: center;
    gap: var(--space-1) var(--space-2);
    flex-wrap: wrap;
  }

  .stock {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
  }

  .stock-bar {
    width: 44px;
    height: 5px;
    border-radius: 3px;
    background: var(--surface-3);
    overflow: hidden;
  }

  .stock-fill {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--ok);
    transition: width var(--dur-3) var(--ease-out);
  }

  .low .stock-fill {
    background: var(--warn);
  }

  .card--due {
    border-color: var(--warn);
  }

  .card--overdue {
    border-color: var(--danger);
  }

  .card--paused {
    opacity: 0.65;
  }

  .card--compact {
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
  }

  .info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .title {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    min-width: 0;
  }

  .title strong {
    font-size: var(--text-lg);
  }

  .card--compact .title strong {
    font-size: var(--text-md);
  }

  .dose {
    font-size: var(--text-md);
    white-space: nowrap;
  }

  .status {
    font-size: var(--text-md);
    color: var(--text-dim);
  }

  .status--due {
    color: var(--warn);
    font-weight: 600;
  }

  .status--overdue {
    color: var(--danger);
    font-weight: 600;
  }

  .meta {
    font-size: var(--text-sm);
  }

  .card--due .pill-icon,
  .card--overdue .pill-icon {
    animation: pulse-ring 1.6s var(--ease-out) infinite;
    --pulse: var(--warn);
  }

  .low {
    color: var(--warn);
    font-weight: 600;
  }

  .days {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-top: var(--space-1);
  }

  .day {
    width: 14px;
    height: 14px;
    border-radius: 4px;
    background: var(--surface-3);
  }

  .day--full {
    background: var(--ok);
  }

  .day--partial {
    background: linear-gradient(135deg, var(--warn) 50%, var(--warn-soft) 50%);
    box-shadow: inset 0 0 0 1px var(--warn);
  }

  .day--skipped {
    box-shadow: inset 0 0 0 1px var(--text-faint);
  }

  .day--missed {
    background: var(--danger-soft);
    box-shadow: inset 0 0 0 1px var(--danger);
  }

  .rate {
    margin-inline-start: var(--space-2);
    font-size: var(--text-sm);
    font-variant-numeric: tabular-nums;
  }

  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .take {
    height: 34px;
  }

  @media (max-width: 560px) {
    .card:not(.card--compact) {
      flex-wrap: wrap;
    }

    .card:not(.card--compact) .actions {
      width: 100%;
    }

    .card:not(.card--compact) .take {
      flex: 1;
    }
  }
</style>
