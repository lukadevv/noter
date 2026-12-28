import { expect, test, type Page } from '@playwright/test'
import { APP_READY, createNote, openApp } from './helpers'

/**
 * The desktop shell from the page's side: a stand-in for the bridge Tauri
 * injects records what the page asks for and can send it the shell's events.
 * What the shell does with it lives in src-tauri/src/desktop.rs.
 */
interface FakeShell {
  calls: { cmd: string; args: Record<string, unknown> }[]
  autostart: 'on' | 'off' | 'blocked'
  refuse: boolean
  emit: (event: string) => void
}
declare global {
  interface Window {
    shell: FakeShell
  }
}

async function desktop(page: Page, options: { autostart?: FakeShell['autostart']; tray?: boolean } = {}) {
  await page.addInitScript(({ autostart = 'off', tray = true }) => {
    const callbacks = new Map<number, (message: unknown) => void>()
    const listeners = new Map<string, number[]>()
    let next = 1
    window.shell = {
      calls: [],
      autostart,
      refuse: false,
      emit: (event) => {
        for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload: null })
      },
    }
    const invoke = async (cmd: string, args: Record<string, unknown> = {}) => {
      const shell = window.shell
      shell.calls.push({ cmd, args })
      if (cmd === 'plugin:event|listen') {
        const event = args.event as string
        listeners.set(event, [...(listeners.get(event) ?? []), args.handler as number])
        return args.handler
      }
      if (cmd === 'install_kind') return 'installer'
      if (cmd === 'configure_shell') return tray
      if (cmd === 'autostart') {
        if (args.enable !== undefined && shell.refuse) throw new Error('refused')
        if (args.enable !== undefined) shell.autostart = args.enable ? 'on' : 'off'
        return shell.autostart
      }
      return null
    }
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke,
        transformCallback: (callback: (message: unknown) => void) => {
          callbacks.set(next, callback)
          return next++
        },
      },
    })
  }, options)
}

const calls = (page: Page, cmd: string) =>
  page.evaluate(
    (cmd) => window.shell.calls.filter((call) => call.cmd === cmd).map((call) => call.args),
    cmd,
  )

async function emit(page: Page, event: string) {
  // The page starts listening once its settings are loaded.
  await expect
    .poll(async () => (await calls(page, 'plugin:event|listen')).map((args) => args.event))
    .toContain(event)
  await page.evaluate((event) => window.shell.emit(event), event)
}

async function openSettings(page: Page) {
  await page.goto('/#/settings')
  await page.waitForSelector(APP_READY)
}

/** The checkbox itself is invisible: a person clicks its label. */
const flip = (page: Page, testid: string) =>
  page
    .locator('label.switch')
    .filter({ has: page.getByTestId(testid) })
    .click()

test('starting with the computer is switched on and off', async ({ page }) => {
  await desktop(page)
  await openSettings(page)
  const autostart = page.getByTestId('autostart')
  await expect(autostart).toBeEnabled()
  await expect(autostart).not.toBeChecked()
  await flip(page, 'autostart')
  await expect.poll(() => page.evaluate(() => window.shell.autostart)).toBe('on')
  await expect(autostart).toBeChecked()
  await flip(page, 'autostart')
  await expect.poll(() => page.evaluate(() => window.shell.autostart)).toBe('off')
})

test('a refused change says so and the switch goes back', async ({ page }) => {
  await desktop(page)
  await openSettings(page)
  await expect(page.getByTestId('autostart')).toBeEnabled()
  await page.evaluate(() => (window.shell.refuse = true))
  await flip(page, 'autostart')
  await expect(page.getByText('The system did not allow the change.')).toBeVisible()
  await expect(page.getByTestId('autostart')).not.toBeChecked()
})

test('turned off in Task Manager: explained, not switchable, and noticed when it changes', async ({
  page,
}) => {
  await desktop(page, { autostart: 'blocked' })
  await openSettings(page)
  await expect(page.getByText('Task Manager')).toBeVisible()
  await expect(page.getByTestId('autostart')).toBeDisabled()
  await page.evaluate(() => {
    window.shell.autostart = 'on'
    window.dispatchEvent(new Event('focus'))
  })
  await expect(page.getByTestId('autostart')).toBeChecked()
  await expect(page.getByTestId('autostart')).toBeEnabled()
})

test('the tray follows the setting and the language', async ({ page }) => {
  await desktop(page)
  await openSettings(page)
  const last = async () => (await calls(page, 'configure_shell')).at(-1)
  await expect.poll(last).toMatchObject({ keepInTray: true, explainFirst: true, quitLabel: 'Quit' })
  await flip(page, 'close-to-tray')
  await expect.poll(last).toMatchObject({ keepInTray: false })
  await page.getByTestId('language-select').selectOption('es')
  await expect.poll(last).toMatchObject({ openLabel: 'Abrir Noter', quitLabel: 'Salir' })
})

test('without a tray there is nothing to close to', async ({ page }) => {
  await desktop(page, { tray: false })
  await openSettings(page)
  await expect(page.getByTestId('autostart')).toBeEnabled()
  await expect(page.getByTestId('close-to-tray')).toHaveCount(0)
})

test('the first close is explained; cancelling it leaves the window open', async ({ page }) => {
  await desktop(page)
  await openApp(page)
  await emit(page, 'noter://explain-tray')
  const dialog = page.getByTestId('confirm-dialog')
  await expect(dialog).toContainText('Noter stays in the tray')
  const before = (await calls(page, 'configure_shell')).length
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  // Told again to explain, since the window did not go.
  await expect.poll(async () => (await calls(page, 'configure_shell')).length).toBe(before + 1)
  expect((await calls(page, 'configure_shell')).at(-1)).toMatchObject({ explainFirst: true })
  expect(await calls(page, 'hide_to_tray')).toHaveLength(0)

  await emit(page, 'noter://explain-tray')
  await dialog.getByRole('button', { name: 'Got it' }).click()
  await expect.poll(async () => (await calls(page, 'hide_to_tray')).length).toBe(1)
  await expect
    .poll(async () => (await calls(page, 'configure_shell')).at(-1))
    .toMatchObject({ explainFirst: false })
})

/** What is stored for the only note, read past the app. */
const storedBody = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open('noter')
        open.onsuccess = () => {
          const all = open.result.transaction('notes').objectStore('notes').getAll()
          all.onsuccess = () => {
            open.result.close()
            resolve(all.result.map((note: { body: string }) => note.body).join('|'))
          }
        }
      }),
  )

test('quitting waits for the text typed just before', async ({ page }) => {
  await desktop(page)
  await openApp(page)
  await createNote(page)
  await page.keyboard.insertText('typed just before quitting')
  await emit(page, 'noter://quit')
  await expect.poll(async () => (await calls(page, 'quit_now')).length).toBe(1)
  expect(await storedBody(page)).toBe('typed just before quitting')
})

test('going to the tray ends a ringing alarm; ringing brings the window back', async ({ page }) => {
  await desktop(page)
  await page.clock.install()
  await page.goto('/#/timers')
  await page.waitForSelector(APP_READY)
  await page.getByTestId('timer-preset').first().click()
  await expect(page.getByTestId('running-timer')).toHaveCount(1)
  expect(await calls(page, 'reveal_for_alarm')).toHaveLength(0)
  await page.clock.fastForward('01:05')
  await expect(page.getByTestId('ringing')).toBeVisible()
  await expect.poll(async () => (await calls(page, 'reveal_for_alarm')).length).toBeGreaterThan(0)
  await emit(page, 'noter://hidden')
  await expect(page.getByTestId('ringing')).toBeHidden()
  await expect(page.getByTestId('running-timer')).toHaveCount(0)
})

test('in a browser there are no switches, only how to do it there', async ({ page }) => {
  await openSettings(page)
  await expect(page.getByText('chrome://apps')).toBeVisible()
  await expect(page.getByTestId('autostart')).toHaveCount(0)
  await expect(page.getByTestId('close-to-tray')).toHaveCount(0)
})
