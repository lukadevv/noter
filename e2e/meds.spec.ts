import { expect, test, type Page } from '@playwright/test'
import { APP_READY } from './helpers'

async function addMed(page: Page, name: string, dose = '400 mg', every = '12 h') {
  await page.getByTestId('add-med').click()
  const dialog = page.getByTestId('med-dialog')
  await dialog.getByLabel('Name').fill(name)
  await dialog.getByLabel('Dose', { exact: true }).fill(dose)
  await dialog.getByRole('radio', { name: every, exact: true }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
}

test.describe('medication', () => {
  test.beforeEach(async ({ page }) => {
    // Pinned to the morning: tests fast-forward up to 12 h, which would cross
    // midnight (and empty "today") if the suite ran late in the evening.
    await page.clock.install({ time: new Date(2026, 5, 15, 8, 0) })
    await page.goto('/#/meds')
    await page.waitForSelector(APP_READY)
    await expect(page.getByTestId('meds')).toBeVisible()
  })

  test('adds a medication and logs a dose', async ({ page }) => {
    await addMed(page, 'Ibuprofen')
    await expect(page.getByTestId('med-card')).toHaveCount(1)
    await expect(page.getByTestId('med-status')).toContainText('first dose')

    await page.getByTestId('take-dose').click()
    await expect(page.getByTestId('med-status')).toContainText('Next in 12 h')
    await expect(page.getByText('Today', { exact: true })).toBeVisible()

    // A mis-tap can be undone, straight from the toast.
    await page.getByTestId('toast').getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByTestId('med-status')).toContainText('first dose')
  })

  test('asks before logging a dose that comes too early', async ({ page }) => {
    await addMed(page, 'Ibuprofen')
    await page.getByTestId('take-dose').click()
    await expect(page.getByTestId('med-status')).toContainText('Next in 12 h')

    // A second tap an hour later is probably a double dose.
    await page.clock.fastForward('01:00:00')
    await page.getByTestId('take-dose').click()
    const dialog = page.getByTestId('confirm-dialog')
    await expect(dialog).toContainText('Another dose of Ibuprofen already?')
    await expect(dialog).toContainText('Already taken: 1 dose in the last 12 h')
    await page.getByTestId('confirm-cancel').click()
    await expect(dialog).toBeHidden()
    await expect(page.locator('.entry')).toHaveCount(1)

    // Confirming logs it anyway.
    await page.getByTestId('take-dose').click()
    await page.getByTestId('confirm-ok').click()
    await expect(page.locator('.entry')).toHaveCount(2)
  })

  test('logs a dose taken on an earlier day, and refuses a future one', async ({ page }) => {
    await addMed(page, 'Ibuprofen')
    await page.getByTestId('med-card').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Taken at…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Taken at…' })

    // Tomorrow has not happened: nothing to log.
    const tomorrow = await page.evaluate(() => {
      const d = new Date(Date.now() + 86_400_000)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    })
    await dialog.getByLabel('Day').fill(tomorrow)
    await expect(dialog.getByRole('alert')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Taken', exact: true })).toBeDisabled()

    const yesterday = await page.evaluate(() => {
      const d = new Date(Date.now() - 86_400_000)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    })
    await dialog.getByLabel('Day').fill(yesterday)
    await dialog.getByLabel('Time').fill('17:00')
    await dialog.getByRole('button', { name: 'Taken', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('toast')).toContainText('dose logged')
    // At the time that was chosen: due twelve hours after it.
    await expect(page.getByTestId('med-status')).toContainText('Overdue by 3 h')
    expect((await week(page)).at(-2)).toBe('full')
    // It belongs to yesterday, so it is not in today's log.
    await expect(page.locator('.entry')).toHaveCount(0)
  })

  test('shows the next dose coming up and then due on Home', async ({ page }) => {
    await addMed(page, 'Antibiotic', '1 tablet')
    await page.getByTestId('take-dose').click()

    // Eleven and a half hours later: inside the one-hour heads-up.
    await page.clock.fastForward('11:30:00')
    await page.getByTestId('nav-home').click()
    const today = page.getByTestId('home-today')
    await expect(today).toContainText('Antibiotic · 1 tablet')
    await expect(today).toContainText('in 30 min')

    await page.clock.fastForward('00:31:00')
    await expect(today).toContainText('Due now')
    // Taken straight from Home's "Today".
    await today.getByRole('button', { name: 'Taken' }).click()
    await expect(today).not.toContainText('Due now')
  })

  test('counts down the stock and warns when it runs low', async ({ page }) => {
    await page.getByTestId('add-med').click()
    const dialog = page.getByTestId('med-dialog')
    await dialog.getByLabel('Name').fill('Vitamin D')
    await dialog.getByText('Count how many are left').click()
    await dialog.getByLabel('In stock').fill('4')
    await dialog.getByRole('button', { name: 'Save' }).click()

    await page.getByTestId('take-dose').click()
    await expect(page.getByTestId('med-card')).toContainText('3 doses left')
  })

  /** Marks of the last seven days on a card, oldest first. */
  const week = (page: Page) =>
    page
      .getByTestId('med-week')
      .locator('.day')
      .evaluateAll((els) => els.map((el) => /day--(\w+)/.exec(el.className)![1]))

  async function takenAt(page: Page, daysAgo: number, time: string) {
    await page.getByTestId('med-card').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Taken at…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Taken at…' })
    const day = await page.evaluate(
      (n) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('sv'),
      daysAgo,
    )
    await dialog.getByLabel('Day').fill(day)
    await dialog.getByLabel('Time').fill(time)
    await dialog.getByRole('button', { name: 'Taken', exact: true }).click()
    await expect(dialog).toBeHidden()
  }

  test('says clearly that today’s dose was taken, at whatever time', async ({ page }) => {
    await addMed(page, 'Daily', '1', '24 h')
    await expect(page.getByTestId('med-taken-today')).toHaveCount(0)
    // The first one was at nine in the evening; today's is taken in the morning.
    await takenAt(page, 1, '21:00')
    await expect(page.getByTestId('med-taken-today')).toHaveCount(0)
    await page.getByTestId('take-dose').click()
    await page.getByTestId('confirm-ok').click()

    await expect(page.getByTestId('med-taken-today')).toHaveText('Taken today 08:00 AM')
    expect((await week(page)).slice(-2)).toEqual(['full', 'full'])
    await expect(page.getByTestId('med-week')).toContainText('100%')
    // And it is still there after a restart.
    await page.reload()
    await expect(page.getByTestId('med-taken-today')).toBeVisible()
  })

  test('turns a missed day green when its dose is logged late', async ({ page }) => {
    await addMed(page, 'Daily', '1', '24 h')
    await takenAt(page, 3, '07:00')
    await takenAt(page, 1, '07:00')
    await expect.poll(() => week(page)).toEqual(['none', 'none', 'none', 'full', 'missed', 'full', 'none'])

    await page.getByRole('button', { name: 'History' }).last().click()
    const panel = page.getByTestId('med-history')
    await expect(panel.getByTestId('history-stats')).toContainText('Missed 1')
    await panel.locator('[data-mark="missed"]').click()
    await expect(panel.getByTestId('history-entry')).toHaveText(/07:00 AM\s*missed/)
    await panel.getByRole('button', { name: 'I took it' }).click()
    await expect(panel.getByTestId('history-entry')).toHaveText(/07:00 AM\s*taken/)
    await expect(panel.locator('[data-mark="full"]')).toHaveCount(3)
    await expect(panel.getByTestId('history-stats')).toContainText('100%')
    await page.keyboard.press('Escape')
    await expect.poll(() => week(page)).toEqual(['none', 'none', 'none', 'full', 'full', 'full', 'none'])
  })

  test('shows any month or year, and corrects its doses', async ({ page }) => {
    await addMed(page, 'Ibuprofen')
    await addMed(page, 'Vitamin', '1', '24 h')
    await page.getByTestId('med-history-open').click()
    const panel = page.getByTestId('med-history')
    const period = panel.getByTestId('history-period')
    await expect(period).toHaveText('June 2026')
    await expect(panel.getByRole('button', { name: 'Next' })).toBeDisabled()
    await expect(panel.getByTestId('history-day')).toContainText('Nothing logged this day.')

    // Back to last year with the keyboard and the arrows of the year view.
    await panel.getByRole('radio', { name: 'Year' }).click()
    await expect(period).toHaveText('2026')
    await expect(panel.locator('[data-day]')).toHaveCount(365)
    await panel.getByRole('button', { name: 'Previous' }).click()
    await expect(period).toHaveText('2025')
    await panel.locator('[data-day="2025-12-31"]').click()
    await page.keyboard.press('ArrowRight')
    await expect(period).toHaveText('2026')
    await expect(panel.locator('[data-day="2026-01-07"]')).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(panel.locator('[data-day="2026-01-06"]')).toBeFocused()

    // A dose added there, to the second medication.
    const add = panel.getByTestId('history-add')
    await add.getByLabel('Medication').selectOption({ label: 'Vitamin' })
    await add.getByLabel('Time').fill('10:30')
    await add.getByRole('button', { name: 'Add a dose' }).click()
    const entry = panel.getByTestId('history-entry')
    await expect(entry).toHaveText(/10:30 AM\s*Vitamin\s*taken/)
    await expect(panel.locator('[data-day="2026-01-06"]')).toHaveAttribute('data-mark', 'full')
    await expect(panel.locator('[data-day="2026-01-07"]')).toHaveAttribute('data-mark', 'missed')

    // Its time corrected (Escape first leaves it alone), and then removed.
    await entry.getByLabel('Change the time').click()
    await entry.getByLabel('Time').press('Escape')
    await expect(panel).toBeVisible()
    await entry.getByLabel('Change the time').click()
    await entry.getByLabel('Time').fill('22:15')
    await entry.getByRole('button', { name: 'Save' }).click()
    await expect(entry).toHaveText(/10:15 PM/)

    // The other medication has none of it.
    await panel.getByLabel('Medication').first().selectOption({ label: 'Ibuprofen' })
    await expect(entry).toHaveCount(0)
    await expect(panel.locator('[data-mark="full"]')).toHaveCount(0)
    await panel.getByLabel('Medication').first().selectOption({ label: 'All medication' })
    await entry.getByLabel('Delete this dose').click()
    await expect(entry).toHaveCount(0)
    await expect(panel.locator('[data-mark="missed"]')).toHaveCount(0)

    await panel.getByRole('button', { name: 'Today' }).click()
    await expect(panel.locator('[data-day="2026-06-15"]')).toHaveAttribute('aria-current', 'date')
    // The days ahead cannot be chosen.
    await expect(panel.locator('[data-day="2026-06-16"]')).toBeDisabled()
  })

  test('misses nothing while paused, and skipping can be undone', async ({ page }) => {
    await addMed(page, 'Course', '1', '24 h')
    await page.getByTestId('take-dose').click()
    const act = async (name: string) => {
      await page.getByTestId('med-card').click({ button: 'right' })
      await page.getByRole('menuitem', { name }).click()
    }
    await act('Pause reminders')
    await expect(page.getByTestId('med-status')).toHaveText('Reminders paused')
    await page.clock.fastForward(4 * 86_400_000)
    await act('Resume reminders')
    await expect(page.getByTestId('med-status')).toContainText('Overdue')
    expect(await week(page)).toEqual(['none', 'none', 'full', 'none', 'none', 'none', 'none'])

    await act('Skip this dose')
    await expect.poll(() => week(page)).toEqual(['none', 'none', 'full', 'none', 'none', 'none', 'skipped'])
    await page.getByTestId('toast').getByRole('button', { name: 'Undo' }).last().click()
    await expect.poll(async () => (await week(page)).at(-1)).toBe('none')
  })

  test('still knows the last dose of something not taken for months', async ({ page }) => {
    await addMed(page, 'Seasonal', '1', '24 h')
    await takenAt(page, 90, '09:00')
    await expect(page.getByTestId('med-status')).toContainText('Overdue by')
    await page.reload()
    await expect(page.getByTestId('med-status')).toContainText('Overdue by')
  })

  test('keeps past days as they were when the interval changes', async ({ page }) => {
    await addMed(page, 'Changing', '1', '24 h')
    for (const n of [3, 2, 1]) await takenAt(page, n, '08:00')
    await page.getByTestId('med-card').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Edit medication' }).click()
    const dialog = page.getByTestId('med-dialog')
    await dialog.getByRole('radio', { name: '8 h' }).click()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
    expect((await week(page)).slice(3, 5)).toEqual(['full', 'full'])
    // From the last dose on, it is every eight hours.
    await expect(page.getByTestId('med-status')).toContainText('Overdue by 16 h')
  })
})
