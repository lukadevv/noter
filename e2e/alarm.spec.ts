import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { APP_READY } from './helpers'

/**
 * The alarm has to stop: whatever window it is stopped from, and at once.
 *
 * Sound itself cannot be heard here, so every beep the page starts is counted.
 */
async function listen(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const state = { started: 0 }
    ;(window as unknown as { __sound: typeof state }).__sound = state
    const original = AudioContext.prototype.createOscillator
    AudioContext.prototype.createOscillator = function (this: AudioContext) {
      const osc = original.call(this)
      const start = osc.start.bind(osc)
      osc.start = (when?: number) => {
        // The default alarm is a square wave; the interface's own clicks are not.
        if (osc.type === 'square') state.started++
        start(when)
      }
      return osc
    }
  })
}

const started = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sound: { started: number } }).__sound.started)

async function openTimers(page: Page): Promise<void> {
  await page.goto('/#/timers')
  await page.waitForSelector(APP_READY)
  await expect(page.getByTestId('timers')).toBeVisible()
}

/** Starts a timer short enough to ring for real, without a fake clock. */
async function startShort(page: Page, text = '2s'): Promise<void> {
  await page.getByTestId('quick-timer').fill(text)
  await page.getByTestId('quick-timer').press('Enter')
  await expect(page.getByTestId('running-timer')).toHaveCount(1)
}

/** Fails if any beep starts over two whole patterns of the default sound. */
async function expectSilence(page: Page): Promise<void> {
  // One pattern of the default sound lasts 1.4 s.
  await page.waitForTimeout(200)
  const before = await started(page)
  await page.waitForTimeout(3200)
  expect(await started(page), 'the alarm kept beeping').toBe(before)
}

test.describe('stopping the alarm', () => {
  test('goes quiet when it is stopped', async ({ page, context }) => {
    await listen(context)
    await openTimers(page)
    await startShort(page)
    await expect(page.getByTestId('ringing')).toBeVisible()
    await expect.poll(() => started(page)).toBeGreaterThan(0)
    await page.getByTestId('ringing').getByRole('button', { name: 'Stop' }).click()
    await expect(page.getByTestId('ringing')).toBeHidden()
    await expectSilence(page)
  })

  /**
   * Rings a timer with two windows open, and says which one is making the sound
   * and which is not.
   */
  async function ringInTwoWindows(page: Page, context: BrowserContext) {
    await listen(context)
    await openTimers(page)
    const second = await context.newPage()
    await openTimers(second)
    await startShort(page, '3s')
    await expect(second.getByTestId('running-timer')).toHaveCount(1)
    await expect(page.getByTestId('ringing')).toBeVisible()
    await expect(second.getByTestId('ringing')).toBeVisible()
    await expect.poll(async () => (await started(page)) + (await started(second))).toBeGreaterThan(0)
    return (await started(page)) > 0 ? { loud: page, quiet: second } : { loud: second, quiet: page }
  }

  for (const [name, button] of [
    ['stopped', 'Stop'],
    ['snoozed', '+1 min'],
    ['silenced', 'Silence'],
  ] as const) {
    test(`goes quiet in every window when it is ${name} from another`, async ({ page, context }) => {
      const { loud, quiet } = await ringInTwoWindows(page, context)
      await quiet.getByTestId('ringing').getByRole('button', { name: button }).click()

      await Promise.all([expectSilence(loud), expectSilence(quiet)])
      for (const window of [loud, quiet]) {
        // Silencing leaves the card up: the timer still waits to be dismissed.
        if (button === 'Silence') await expect(window.getByTestId('ringing')).toBeVisible()
        else await expect(window.getByTestId('ringing')).toBeHidden()
      }
    })
  }

  test('stops several alarms at once', async ({ page, context }) => {
    await listen(context)
    await openTimers(page)
    for (const text of ['2s', '3s']) {
      await page.getByTestId('quick-timer').fill(text)
      await page.getByTestId('quick-timer').press('Enter')
    }
    await expect(page.getByTestId('ringing')).toContainText('1 more', { timeout: 10_000 })
    await page.getByRole('button', { name: 'Stop all' }).click()
    await expect(page.getByTestId('ringing')).toBeHidden()
    await expect(page.getByTestId('running-timer')).toHaveCount(0)
    await expectSilence(page)
  })

  test('stays silent after a reload, and still asks to be dismissed', async ({ page, context }) => {
    await listen(context)
    await openTimers(page)
    await startShort(page)
    await expect(page.getByTestId('ringing')).toBeVisible()
    await page.reload()
    await expect(page.getByTestId('ringing')).toBeVisible()
    await expectSilence(page)
    await page.getByTestId('ringing').getByRole('button', { name: 'Stop' }).click()
    await expect(page.getByTestId('ringing')).toBeHidden()
  })
})
