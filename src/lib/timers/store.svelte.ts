import { liveQuery, type Subscription } from 'dexie'
import { db } from '$lib/db/db'
import type {
  FocusSession,
  PomodoroPhase,
  RunningTimer,
  Sound,
  SoundRecipe,
  TimerPreset,
} from '$lib/db/schema'
import { uuid } from '$lib/utils/uuid'
import { orderAfterLast, orderBetween } from '$lib/utils/order'
import { alarm, BUILTIN_SOUNDS, DEFAULT_SOUND_ID } from '$lib/audio/beeps'
import { reminders } from '$lib/reminders/engine'
import { alerts } from '$lib/stores/alerts.svelte'
import { theme } from '$lib/stores/theme.svelte'
import * as notify from '$lib/platform/notify'
import { formatLength } from './duration'
import { nextStep, phaseMinutes, type PomodoroStep } from './pomodoro'
import { addDays, dayKey } from '$lib/utils/dates'
import { t } from '$lib/i18n/index.svelte'

/** One, three, five… the timers people reach for most, created on first run. */
const DEFAULT_PRESETS: [number, string][] = [
  [60, 'timers.defaults.quick'],
  [180, 'timers.defaults.tea'],
  [300, 'timers.defaults.break'],
  [600, 'timers.defaults.oven'],
  [900, 'timers.defaults.focus'],
  [1800, 'timers.defaults.nap'],
  [3600, 'timers.defaults.hour'],
]

/**
 * Timers: presets you start with one tap, the timers counting down, and the
 * custom alarm sounds. Everything lives in IndexedDB with absolute end times,
 * so a reload, a second tab or a sleeping laptop never loses a timer.
 */
class TimersStore {
  presets = $state<TimerPreset[]>([])
  running = $state<RunningTimer[]>([])
  sounds = $state<Sound[]>([])
  /** Finished focus sessions of the last few weeks, oldest first. */
  focus = $state<FocusSession[]>([])
  loaded = $state(false)

  #subs: Subscription[] = []
  #started = false

  ringing: RunningTimer[] = $derived(this.running.filter((timer) => timer.firedAt > 0))

  /** Plain countdowns, the "Alarms" tab: everything but the pomodoro. */
  alarms: RunningTimer[] = $derived(this.running.filter((timer) => timer.kind !== 'pomodoro'))

  /** The pomodoro phase in progress (running, paused or ringing), if any. */
  pomodoro: RunningTimer | null = $derived(this.running.find((timer) => timer.kind === 'pomodoro') ?? null)

  /** Focus minutes per day key. */
  focusByDay: Map<string, number> = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- rebuilt whole on every change
    const map = new Map<string, number>()
    for (const session of this.focus) map.set(session.day, (map.get(session.day) ?? 0) + session.minutes)
    return map
  })

  start(): void {
    if (this.#started) return
    this.#started = true
    this.#subs.push(
      liveQuery(() => db.timerPresets.orderBy('order').toArray()).subscribe((presets) => {
        this.presets = presets
        this.loaded = true
      }),
      liveQuery(() => db.timers.toArray()).subscribe((timers) => {
        this.running = timers.sort((a, b) => a.createdAt - b.createdAt)
        void this.#syncSound()
        reminders.poke()
      }),
      liveQuery(() => db.sounds.toArray()).subscribe((sounds) => {
        this.sounds = sounds
      }),
      liveQuery(() =>
        db.focusSessions.where('day').aboveOrEqual(addDays(dayKey(), -90)).toArray(),
      ).subscribe((sessions) => {
        this.focus = sessions.sort((a, b) => a.startedAt - b.startedAt)
      }),
    )
    void this.#seed()

    reminders.register('timers', () =>
      this.running
        .filter((timer) => timer.endAt > 0 && timer.firedAt === 0)
        .map((timer) => ({ key: timer.id, at: timer.endAt, fire: () => this.#fire(timer.id) })),
    )
    alerts.register('timers', () =>
      this.ringing.map((timer) => ({
        id: `timer-${timer.id}`,
        section: 'timers' as const,
        tone: 'danger' as const,
        icon: 'alarm-clock',
        title: t('timers.ringingTitle', { label: timer.label || t('timers.timer') }),
        action: {
          label: timer.kind === 'pomodoro' ? t('pomodoro.next') : t('timers.stop'),
          run: () => void this.dismiss(timer.id),
        },
      })),
    )
  }

  async #seed(): Promise<void> {
    // Settings load asynchronously; wait until they have, or a returning user
    // who deleted every preset would get the defaults back.
    await theme.ready
    if (theme.settings.timers.seeded) return
    if ((await db.timerPresets.count()) === 0) {
      const now = Date.now()
      await db.timerPresets.bulkAdd(
        DEFAULT_PRESETS.map(([seconds, label], index) => ({
          id: uuid(),
          label: t(label),
          seconds,
          soundId: DEFAULT_SOUND_ID,
          color: null,
          repeat: 0 as const,
          order: index + 1,
          createdAt: now,
          updatedAt: now,
        })),
      )
    }
    theme.update({ timers: { ...theme.settings.timers, seeded: true } })
  }

  recipe(soundId: string): SoundRecipe {
    return (
      BUILTIN_SOUNDS.find((s) => s.id === soundId)?.recipe ??
      this.sounds.find((s) => s.id === soundId)?.recipe ??
      BUILTIN_SOUNDS[0]!.recipe
    )
  }

  soundName(soundId: string): string {
    const builtin = BUILTIN_SOUNDS.find((s) => s.id === soundId)
    if (builtin) return t(builtin.label)
    return this.sounds.find((s) => s.id === soundId)?.name ?? t(BUILTIN_SOUNDS[0]!.label)
  }

  // --- Running timers -------------------------------------------------------

  async startTimer(input: {
    seconds: number
    label?: string
    soundId?: string
    presetId?: string | null
    repeat?: boolean
  }): Promise<RunningTimer> {
    // Starting is the user gesture that allows the alarm to make sound later.
    alarm.unlock()
    const now = Date.now()
    const timer: RunningTimer = {
      id: uuid(),
      presetId: input.presetId ?? null,
      label: input.label ?? '',
      seconds: input.seconds,
      endAt: now + input.seconds * 1000,
      pausedRemaining: null,
      soundId: input.soundId ?? theme.settings.timers.defaultSoundId,
      repeat: input.repeat ? 1 : 0,
      firedAt: 0,
      createdAt: now,
    }
    await db.timers.add(timer)
    void this.#scheduleNative(timer)
    return timer
  }

  async startPreset(preset: TimerPreset): Promise<void> {
    await this.startTimer({
      seconds: preset.seconds,
      label: preset.label,
      soundId: preset.soundId,
      presetId: preset.id,
      repeat: preset.repeat === 1,
    })
  }

  async pause(id: string): Promise<void> {
    const timer = await db.timers.get(id)
    if (!timer || timer.endAt === 0 || timer.firedAt) return
    await db.timers.update(id, { pausedRemaining: Math.max(0, timer.endAt - Date.now()), endAt: 0 })
    void notify.cancel(id)
  }

  async resume(id: string): Promise<void> {
    alarm.unlock()
    const timer = await db.timers.get(id)
    if (!timer || timer.pausedRemaining === null) return
    const endAt = Date.now() + timer.pausedRemaining
    await db.timers.update(id, { endAt, pausedRemaining: null })
    void this.#scheduleNative({ ...timer, endAt })
  }

  async addTime(id: string, seconds: number): Promise<void> {
    alarm.stop(id)
    const timer = await db.timers.get(id)
    if (!timer) return
    if (timer.pausedRemaining !== null) {
      await db.timers.update(id, { pausedRemaining: timer.pausedRemaining + seconds * 1000 })
      return
    }
    // Adding time to a ringing timer turns it back into a countdown: a snooze.
    const base = timer.firedAt ? Date.now() : timer.endAt
    const endAt = base + seconds * 1000
    await db.timers.update(id, {
      endAt,
      firedAt: 0,
      silenced: 0,
      seconds: timer.firedAt ? seconds : timer.seconds + seconds,
    })
    void this.#scheduleNative({ ...timer, endAt })
  }

  async restart(id: string): Promise<void> {
    alarm.stop(id)
    alarm.unlock()
    const timer = await db.timers.get(id)
    if (!timer) return
    const endAt = Date.now() + timer.seconds * 1000
    await db.timers.update(id, { endAt, pausedRemaining: null, firedAt: 0, silenced: 0 })
    void this.#scheduleNative({ ...timer, endAt })
  }

  async cancel(id: string): Promise<void> {
    alarm.stop(id)
    await db.timers.delete(id)
    void notify.cancel(id)
  }

  /** Stops a ringing timer: a repeating one starts over, anything else is done. */
  async dismiss(id: string): Promise<void> {
    // Silence comes first: whatever happens to the rest, the noise ends now.
    alarm.stop(id)
    const timer = await db.timers.get(id)
    if (timer?.kind === 'pomodoro') await this.#advancePomodoro(timer, false)
    else if (timer?.repeat) await this.restart(id)
    else await this.cancel(id)
  }

  /** Stops everything that is ringing, each the way its own Stop would. */
  async dismissAll(): Promise<void> {
    const ids = this.ringing.map((timer) => timer.id)
    for (const id of ids) alarm.stop(id)
    for (const id of ids) await this.dismiss(id)
  }

  /**
   * Turns off the sound and leaves the alarm on screen. Stored with the timer,
   * because the window making the noise may be another one.
   */
  async silence(id: string): Promise<void> {
    alarm.stop(id)
    await db.timers.update(id, { silenced: 1 })
  }

  // --- Pomodoro ---------------------------------------------------------------

  /** Starts a focus session (or the given phase) now, replacing any pomodoro in progress. */
  async startPomodoro(step: PomodoroStep = { phase: 'focus', cycle: 0 }, running = true): Promise<void> {
    alarm.unlock()
    const current = this.pomodoro
    if (current) await this.cancel(current.id)
    await this.#createPhase(step, running)
  }

  /** Ends the current phase early and lines up the next one, ready to start. */
  async skipPomodoro(): Promise<void> {
    const current = this.pomodoro
    if (current) await this.#advancePomodoro(current, true)
  }

  async resetPomodoro(): Promise<void> {
    const current = this.pomodoro
    if (current) await this.cancel(current.id)
  }

  async #createPhase(step: PomodoroStep, running: boolean): Promise<void> {
    const settings = theme.settings.pomodoro
    const seconds = Math.max(1, Math.round(phaseMinutes(step.phase, settings) * 60))
    const now = Date.now()
    const timer: RunningTimer = {
      id: uuid(),
      presetId: null,
      label: t(`pomodoro.phase.${step.phase}`),
      seconds,
      endAt: running ? now + seconds * 1000 : 0,
      pausedRemaining: running ? null : seconds * 1000,
      soundId: settings.soundId,
      repeat: 0,
      firedAt: 0,
      createdAt: now,
      kind: 'pomodoro',
      phase: step.phase,
      cycle: step.cycle,
    }
    await db.timers.add(timer)
    if (running) void this.#scheduleNative(timer)
  }

  /**
   * Moves a pomodoro on to its next phase. A phase that ran out moves on by
   * itself when auto-start is on; a skipped one waits for Start.
   */
  async #advancePomodoro(timer: RunningTimer, skipped: boolean): Promise<void> {
    const next = nextStep(
      { phase: timer.phase ?? 'focus', cycle: timer.cycle ?? 0 },
      theme.settings.pomodoro,
    )
    await this.cancel(timer.id)
    await this.#createPhase(next, !skipped && theme.settings.pomodoro.autoStart)
  }

  /** Focus minutes on each of the last `days` days, oldest first. */
  focusSeries(days: number): number[] {
    const today = dayKey()
    return Array.from({ length: days }, (_, i) => this.focusByDay.get(addDays(today, i - days + 1)) ?? 0)
  }

  phaseOf(timer: RunningTimer): PomodoroPhase {
    return timer.phase ?? 'focus'
  }

  async snooze(id: string, minutes: number): Promise<void> {
    await this.addTime(id, minutes * 60)
  }

  async #fire(id: string): Promise<void> {
    const now = Date.now()
    const claimed = await db.transaction('rw', db.timers, async () => {
      const timer = await db.timers.get(id)
      if (!timer || timer.firedAt || !timer.endAt || timer.endAt > now) return null
      await db.timers.update(id, { firedAt: now })
      return timer
    })
    if (!claimed) return
    const settings = theme.settings.timers
    if (claimed.kind === 'pomodoro') {
      if (claimed.phase === 'focus') {
        await db.focusSessions.add({
          id: uuid(),
          day: dayKey(new Date(claimed.endAt)),
          startedAt: claimed.endAt - claimed.seconds * 1000,
          minutes: Math.round(claimed.seconds / 60),
          createdAt: now,
          updatedAt: now,
        })
      }
      // With auto-start the next phase simply begins: a short chime, not an alarm.
      if (theme.settings.pomodoro.autoStart) {
        alarm.preview(this.recipe(claimed.soundId), settings.volume)
        await this.#advancePomodoro(claimed, false)
        this.#notifyFired(claimed)
        return
      }
    }
    alarm.ring(id, this.recipe(claimed.soundId), settings.volume, settings.ringSeconds * 1000)
    this.#notifyFired(claimed)
    // It may have been stopped in another window between being claimed and now.
    void this.#syncSound()
  }

  #notifyFired(timer: RunningTimer): void {
    if (!theme.settings.notifications) return
    void notify.notify({
      id: timer.id,
      title: t('timers.ringingTitle', { label: timer.label || t('timers.timer') }),
      body: t('timers.ringingBody', { length: formatLength(timer.seconds) }),
    })
  }

  /**
   * Stops every alarm sounding in this window that should not be: stopped,
   * snoozed, silenced or deleted from another window.
   *
   * Goes by what is sounding, not by the list of timers - a stopped timer is no
   * longer in that list - and by the database, because the list can be a moment
   * behind and would silence an alarm that has only just started.
   */
  async #syncSound(): Promise<void> {
    for (const id of alarm.ringing) {
      const timer = await db.timers.get(id).catch(() => undefined)
      if (!timer?.firedAt || timer.silenced) alarm.stop(id)
    }
  }

  async #scheduleNative(timer: RunningTimer): Promise<void> {
    if (!theme.settings.notifications || !notify.canSchedule()) return
    await notify.schedule({
      id: timer.id,
      at: timer.endAt,
      title: t('timers.ringingTitle', { label: timer.label || t('timers.timer') }),
      body: t('timers.ringingBody', { length: formatLength(timer.seconds) }),
    })
  }

  // --- Presets --------------------------------------------------------------

  async savePreset(input: Omit<TimerPreset, 'id' | 'order' | 'createdAt' | 'updatedAt'> & { id?: string }) {
    const now = Date.now()
    if (input.id) {
      const { id, ...patch } = input
      await db.timerPresets.update(id, { ...patch, updatedAt: now })
      return
    }
    await db.timerPresets.add({
      ...input,
      id: uuid(),
      order: orderAfterLast(this.presets),
      createdAt: now,
      updatedAt: now,
    })
  }

  async duplicatePreset(id: string): Promise<void> {
    const preset = this.presets.find((p) => p.id === id)
    if (!preset) return
    const { id: _id, order: _order, createdAt: _c, updatedAt: _u, ...rest } = preset
    await this.savePreset({ ...rest, label: `${preset.label} ${t('timers.copySuffix')}` })
  }

  async deletePreset(id: string): Promise<void> {
    await db.timerPresets.delete(id)
  }

  /** Moves a preset to sit between two others (null = an end). */
  async movePreset(id: string, before: string | null, after: string | null): Promise<void> {
    const orderOf = (key: string | null) =>
      key ? (this.presets.find((p) => p.id === key)?.order ?? null) : null
    await db.timerPresets.update(id, {
      order: orderBetween(orderOf(before), orderOf(after)),
      updatedAt: Date.now(),
    })
  }

  /** Keyboard reordering: one slot up (-1) or down (+1). */
  async nudgePreset(id: string, direction: -1 | 1): Promise<void> {
    const index = this.presets.findIndex((p) => p.id === id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= this.presets.length) return
    const ids = this.presets.map((p) => p.id)
    ids.splice(index, 1)
    ids.splice(target, 0, id)
    const position = ids.indexOf(id)
    await this.movePreset(id, ids[position - 1] ?? null, ids[position + 1] ?? null)
  }

  // --- Custom sounds ----------------------------------------------------------

  async saveSound(input: { id?: string; name: string; recipe: SoundRecipe }): Promise<string> {
    const now = Date.now()
    if (input.id) {
      await db.sounds.update(input.id, { name: input.name, recipe: input.recipe, updatedAt: now })
      return input.id
    }
    const id = uuid()
    await db.sounds.add({ id, name: input.name, recipe: input.recipe, createdAt: now, updatedAt: now })
    return id
  }

  async deleteSound(id: string): Promise<void> {
    await db.sounds.delete(id)
  }
}

export const timers = new TimersStore()
