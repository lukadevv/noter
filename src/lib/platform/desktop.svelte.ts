import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { db } from '$lib/db/db'
import { HIDDEN_EVENT } from './native'
import { confirm } from '$lib/stores/confirm.svelte'
import { notes } from '$lib/stores/notes.svelte'
import { theme } from '$lib/stores/theme.svelte'
import { timers } from '$lib/timers/store.svelte'
import { t } from '$lib/i18n/index.svelte'

/**
 * The page's half of src-tauri/src/desktop.rs: the tray, closing to it and
 * starting with the computer. Only ever imported inside the desktop shell.
 */

/** Starts with the computer; `blocked` is off by the system's own switch, which wins. */
export type Autostart = 'on' | 'off' | 'blocked'

class Desktop {
  /** Whether there is a tray to close to; some Linux desktops have none. */
  tray = $state(false)
  /** Null until asked for. */
  autostart = $state<Autostart | null>(null)

  #started = false
  #explaining = false

  /** Called once, after the settings are loaded. */
  start(): void {
    if (this.#started) return
    this.#started = true
    void listen('noter://hidden', () => void this.#onHidden())
    void listen('noter://quit', () => void this.#onQuit())
    void listen('noter://explain-tray', () => void this.#explain())
    $effect.root(() => {
      $effect(() => void this.#configure())
      $effect(() => {
        if (timers.ringing.length > 0) void invoke('reveal_for_alarm')
      })
    })
  }

  async #configure(): Promise<void> {
    const { closeToTray, trayExplained } = theme.settings.desktop
    this.tray = await invoke<boolean>('configure_shell', {
      keepInTray: closeToTray,
      explainFirst: !trayExplained,
      openLabel: t('settings.desktop.trayOpen'),
      quitLabel: t('settings.desktop.trayQuit'),
    })
  }

  async readAutostart(): Promise<void> {
    this.autostart = await invoke<Autostart>('autostart', {})
  }

  /** The state it ends up in is the system's answer, which may not be what was asked. */
  async setAutostart(enable: boolean): Promise<void> {
    this.autostart = await invoke<Autostart>('autostart', { enable })
  }

  async #save(): Promise<void> {
    await notes.flushPending()
    theme.flush()
    // Every write before this one is committed once this one is.
    await db.transaction('rw', db.tables, () => db.settings.count())
  }

  async #onHidden(): Promise<void> {
    // Closed again over the explanation: that is an answer to it.
    if (this.#explaining) confirm.answer(true)
    window.dispatchEvent(new Event(HIDDEN_EVENT))
    // With the window gone there is nothing left to stop an alarm with.
    void timers.dismissAll()
    await this.#save()
  }

  async #onQuit(): Promise<void> {
    try {
      await this.#save()
    } finally {
      await invoke('quit_now')
    }
  }

  /** Closing a window usually ends the app, so the first time says that it does not. */
  async #explain(): Promise<void> {
    if (this.#explaining) return
    this.#explaining = true
    const ok = await confirm.ask({
      title: t('settings.desktop.trayTitle'),
      body: t('settings.desktop.trayBody'),
      confirmLabel: t('settings.desktop.trayOk'),
      cancelLabel: t('common.cancel'),
      icon: 'bell',
    })
    this.#explaining = false
    if (!ok) {
      // Not closed after all, so the next time explains it again.
      await this.#configure()
      return
    }
    theme.update({ desktop: { ...theme.settings.desktop, trayExplained: true } })
    await invoke('hide_to_tray')
  }
}

export const desktop = new Desktop()
