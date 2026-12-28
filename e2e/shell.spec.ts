import { expect, test } from '@playwright/test'
import {
  APP_READY,
  closeSettings,
  createFolder,
  createNoteWith,
  folderMenu,
  openApp,
  openSettingsSection,
} from './helpers'

test.describe('app shell', () => {
  test('opens on Home and moves between sections from the rail', async ({ page }) => {
    await page.goto('/')
    await page.waitForSelector(APP_READY)
    await expect(page.getByTestId('home')).toBeVisible()

    await page.getByTestId('nav-notes').click()
    await expect(page).toHaveURL(/#\/notes$/)
    await expect(page.getByTestId('note-list')).toBeVisible()

    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home')).toBeVisible()

    // Browser Back returns to the notes, because sections are real addresses.
    await page.goBack()
    await expect(page.getByTestId('note-list')).toBeVisible()
  })

  test('switches sections with Ctrl+number', async ({ page }) => {
    await openApp(page)
    await page.keyboard.press('Control+1')
    await expect(page.getByTestId('home')).toBeVisible()
    await page.keyboard.press('Control+2')
    await expect(page.getByTestId('note-list')).toBeVisible()
  })

  test('opens a recent note from Home', async ({ page }) => {
    await openApp(page)
    await createNoteWith(page, 'Shown on home\nBody text.')
    await page.getByTestId('nav-home').click()
    await page.getByRole('button', { name: /Shown on home/ }).click()
    await expect(page.locator('.cm-content')).toContainText('Body text.')
  })

  test('opens the folder menu with a right-click', async ({ page }) => {
    await openApp(page)
    await createFolder(page, 'Projects')
    await page.getByTestId('folder-row').filter({ hasText: 'Projects' }).click({ button: 'right' })
    await expect(page.getByRole('menu')).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'New subfolder' })).toBeVisible()

    // Keyboard: arrows move, Escape closes.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()
  })

  test('offers a new folder from a right-click on the empty tree area', async ({ page }) => {
    await openApp(page)
    const tree = page.getByRole('tree')
    const box = (await tree.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 8, { button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'New folder' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'New folder' }).click()
    await expect(page.getByTestId('folder-row').first()).toBeVisible()
  })

  test('lists the notes of a folder under it in the tree and opens them from there', async ({ page }) => {
    await openApp(page)
    const row = await createFolder(page, 'Projects')
    await createNoteWith(page, 'Ideas list\nfirst idea')

    // Opening a note unfolds the way to it.
    const treeNote = page.getByTestId('tree-note')
    await expect(treeNote).toHaveCount(1)
    await expect(treeNote).toContainText('Ideas list')

    // Fold the folder, and the note goes with it.
    await row.getByLabel('Collapse folder').click()
    await expect(treeNote).toHaveCount(0)
    await row.getByLabel('Expand folder').click()
    await expect(treeNote).toHaveCount(1)

    // From another view, a click in the tree opens the note in its folder.
    await page.getByTestId('view-all').click()
    await treeNote.click()
    await expect(page.locator('.cm-content')).toContainText('first idea')
    await expect(row).toHaveClass(/row--active/)
  })

  test('gives each folder its own colour, without repainting the open note', async ({ page }) => {
    await openApp(page)
    const paint = async (name: string, swatch: number) => {
      const row = await createFolder(page, name)
      await createNoteWith(page, `${name} note`)
      await folderMenu(page, row, 'Appearance')
      await page
        .getByRole('button', { name: /^Accent #/ })
        .nth(swatch)
        .click()
      await page.getByRole('button', { name: 'Apply' }).click()
      await expect(page.getByRole('dialog')).toBeHidden()
      return row
    }
    const accentOf = (selector: string) =>
      page.evaluate(
        (s) => getComputedStyle(document.querySelector(s)!).getPropertyValue('--accent').trim(),
        selector,
      )
    const note = () => accentOf('[data-testid="note-view"]')
    const list = () => accentOf('[data-testid="note-list"]')
    const app = () => accentOf('nav.rail')

    const green = await paint('Green', 4)
    const pink = await paint('Pink', 0)
    // The pink folder's note is open, inside its own folder.
    await expect(page.getByTestId('note-title')).toHaveAttribute('placeholder', 'Pink note')
    const pinkAccent = await note()
    expect(await list()).toBe(pinkAccent)
    expect(await app()).not.toBe(pinkAccent)

    // Selecting another folder repaints the list, not the note.
    await green.getByTestId('folder-label').click()
    await expect.poll(list).not.toBe(pinkAccent)
    const greenAccent = await list()
    expect(await note()).toBe(pinkAccent)
    expect(greenAccent).not.toBe(await app())

    // "All notes" has the app's colour, and each note keeps its folder's.
    await page.getByTestId('view-all').click()
    await expect.poll(list).toBe(await app())
    expect(await note()).toBe(pinkAccent)
    await page.getByTestId('note-item').filter({ hasText: 'Green note' }).click()
    await expect.poll(note).toBe(greenAccent)

    // Nothing leaks to the rest of the app.
    await page.getByTestId('nav-vault').click()
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent'))).toBe(
      await app(),
    )
    void pink
  })

  test('can leave the notes out of the folder tree', async ({ page }) => {
    await openApp(page)
    await createFolder(page, 'Projects')
    await createNoteWith(page, 'Ideas list\nfirst idea')
    await expect(page.getByTestId('tree-note')).toHaveCount(1)

    await openSettingsSection(page, 'appearance')
    await page.getByTestId('notes-in-tree').uncheck()
    await closeSettings(page)
    await expect(page.getByTestId('tree-note')).toHaveCount(0)
  })

  test('moves a note to a folder from the note submenu', async ({ page }) => {
    await openApp(page)
    await createFolder(page, 'Archive box')
    await page.getByTestId('view-all').click()
    await createNoteWith(page, 'Movable\nText.')
    await page.getByTestId('note-item').filter({ hasText: 'Movable' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Move to', exact: true }).click()
    await page.getByRole('menuitem', { name: /Archive box/ }).click()

    await page
      .getByTestId('folder-row')
      .filter({ hasText: 'Archive box' })
      .getByTestId('folder-label')
      .click()
    await expect(page.getByTestId('note-item')).toHaveCount(1)
  })

  test('filters settings sections by what they contain', async ({ page }) => {
    await openApp(page)
    await page.getByTestId('open-settings').click()
    await page.getByRole('searchbox', { name: 'Search settings' }).fill('animations')
    await expect(page.getByTestId('settings-section-appearance')).toBeVisible()
    await expect(page.getByTestId('settings-section-backup')).toHaveCount(0)

    await page.getByTestId('settings-section-appearance').click()
    await page.getByTestId('motion-setting').getByRole('radio', { name: 'Off' }).click()
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.motion)).toBe('off')
  })

  test('hides and restores the folder sidebar', async ({ page }) => {
    await openApp(page)
    await page.getByRole('button', { name: 'Hide folders' }).click()
    await expect(page.getByTestId('sidebar')).not.toBeInViewport()
    await page.getByRole('button', { name: 'Show folders' }).click()
    await expect(page.getByTestId('sidebar')).toBeInViewport()
  })
})
