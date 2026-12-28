import { expect, test, type Page } from '@playwright/test'
import {
  createFolder,
  createNote,
  createNoteWith,
  editorText,
  folderMenu,
  noteByTitle,
  noteMenu,
  openApp,
  openPalette,
} from './helpers'

const SECTIONS = ['home', 'timers', 'habits', 'meds', 'vault'] as const

/** Adds many notes straight to the database, enough for the list and the tree to scroll. */
async function fill(page: Page, count: number, folderId: string) {
  await page.evaluate(
    async ({ count, folderId }) => {
      const open = indexedDB.open('noter')
      const database = await new Promise<IDBDatabase>((resolve) => {
        open.onsuccess = () => resolve(open.result)
      })
      const store = database.transaction('notes', 'readwrite').objectStore('notes')
      const sample = await new Promise<Record<string, unknown>>((resolve) => {
        const request = store.getAll()
        request.onsuccess = () => resolve(request.result[0] as Record<string, unknown>)
      })
      for (let i = 0; i < count; i++) {
        const name = `Filler ${String(i).padStart(3, '0')}`
        store.put({ ...sample, id: `filler-${i}`, title: name, body: name, folderId, updatedAt: 1000 + i })
      }
      await new Promise((resolve) => (store.transaction.oncomplete = resolve))
      database.close()
    },
    { count, folderId },
  )
  await page.reload()
}

const scrollOf = (page: Page, selector: string) =>
  page.evaluate((s) => Math.round(document.querySelector(s)!.scrollTop), selector)

test.describe('coming back to a section', () => {
  test('finds Notes exactly as it was, after a visit to every other one', async ({ page }) => {
    await openApp(page)
    const row = await createFolder(page, 'Projects')
    await createNoteWith(page, 'Reference')
    const folderId = (await row.getAttribute('data-folder-id'))!
    await fill(page, 80, folderId)

    const list = '[data-testid="note-list"] .scroller'
    const sidebar = '[role="tree"]'
    await expect(page.getByTestId('list-heading')).toHaveText('Projects')
    await page.locator(list).evaluate((el) => el.scrollTo({ top: 1500 }))
    await page.locator(sidebar).evaluate((el) => el.scrollTo({ top: 700 }))
    const target = page.getByTestId('note-item').filter({ hasText: 'Filler 050' })
    await target.click()
    await expect(page.locator('.cm-content')).toHaveText('Filler 050')
    await page.locator('.cm-content').press('ControlOrMeta+Home')
    await page.keyboard.press('ArrowRight')
    await page
      .getByTestId('note-item')
      .filter({ hasText: 'Filler 049' })
      .click({ modifiers: ['ControlOrMeta'] })
    await expect(page.locator('.bulk-count')).toHaveText('2')
    await page.waitForTimeout(300)

    const before = {
      list: await scrollOf(page, list),
      tree: await scrollOf(page, sidebar),
      url: page.url(),
    }
    expect(before.list).toBeGreaterThan(500)
    expect(before.tree).toBeGreaterThan(300)

    for (const section of SECTIONS) {
      await page.getByTestId(`nav-${section}`).click()
      await expect(page.getByTestId('note-view')).toBeHidden()
      await page.getByTestId('nav-notes').click()
      await expect(page.getByTestId('note-view')).toBeVisible()
      expect(page.url(), section).toBe(before.url)
      expect(await scrollOf(page, list), section).toBe(before.list)
      expect(await scrollOf(page, sidebar), section).toBe(before.tree)
      await expect(page.getByTestId('list-heading')).toHaveText('Projects')
      await expect(page.locator('.cm-content')).toHaveText('Filler 050')
      await expect(page.locator('.bulk-count')).toHaveText('2')
    }

    // The cursor is where it was: one letter in.
    await page.locator('.cm-content').focus()
    await page.keyboard.type('X')
    expect(await editorText(page)).toContain('FXiller 050')
  })

  test('returns from settings, and through Back, to the open note', async ({ page }) => {
    await openApp(page)
    await createFolder(page, 'Projects')
    await createNoteWith(page, 'Open note')
    const url = page.url()

    await page.getByTestId('open-settings').click()
    await expect(page.getByTestId('settings-dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(url)
    await expect(page.locator('.cm-content')).toHaveText('Open note')

    await page.getByTestId('nav-meds').click()
    await page.goBack()
    await expect(page).toHaveURL(url)
    await expect(page.locator('.cm-content')).toHaveText('Open note')

    // Clicking Notes while in Notes does not lose the place either.
    await page.getByTestId('nav-notes').click()
    await expect(page).toHaveURL(url)
  })

  test('goes back to the section a note was opened from', async ({ page }) => {
    await openApp(page)
    await createNoteWith(page, 'Somewhere')
    await page.getByTestId('nav-habits').click()
    await openPalette(page)
    await page.getByTestId('palette-input').fill('Somewhere')
    await page.getByTestId('palette-row').filter({ hasText: 'Somewhere' }).first().click()
    await expect(page.locator('.cm-content')).toHaveText('Somewhere')
    await page.goBack()
    await expect(page.getByTestId('habits')).toBeVisible()
  })

  test('remembers the place after closing the app', async ({ page, context }) => {
    await openApp(page)
    await createFolder(page, 'Projects')
    await createNoteWith(page, 'Yesterday')
    await page.close()

    const again = await context.newPage()
    await again.goto('/')
    await expect(again.getByTestId('home')).toBeVisible()
    await again.getByTestId('nav-notes').click()
    await expect(again.getByTestId('list-heading')).toHaveText('Projects')
    await expect(again.locator('.cm-content')).toHaveText('Yesterday')
  })

  test('copes with the open note or folder being deleted meanwhile', async ({ page, context }) => {
    await openApp(page)
    const row = await createFolder(page, 'Doomed')
    await createNoteWith(page, 'Doomed note')
    await page.getByTestId('nav-habits').click()

    const other = await context.newPage()
    await openApp(other)
    await folderMenu(other, other.getByTestId('folder-row').first(), 'Delete folder')
    await other.getByTestId('view-trash').click()
    await other.getByRole('button', { name: 'Empty trash' }).click()
    await expect(other.getByTestId('note-item')).toHaveCount(0)
    await expect(row).toHaveCount(0)

    await page.getByTestId('nav-notes').click()
    await expect(page.getByTestId('list-heading')).toHaveText('All notes')
    await expect(page.getByTestId('new-note-empty')).toBeVisible()
  })

  test('still shows every note from "see all" on Home', async ({ page }) => {
    await openApp(page)
    await createNoteWith(page, 'Loose')
    await createFolder(page, 'Projects')
    await createNoteWith(page, 'Filed')
    await page.getByTestId('nav-home').click()
    await page.getByRole('button', { name: 'See all' }).first().click()
    await expect(page.getByTestId('list-heading')).toHaveText('All notes')
    await expect(page.getByTestId('note-item')).toHaveCount(2)
  })

  test('opens the scratchpad from its shortcut and keeps what is written in it', async ({ page }) => {
    await openApp(page)
    await createNoteWith(page, 'Ordinary')
    await page.keyboard.press('Control+Shift+Space')
    await expect(page.getByTestId('note-title')).toHaveValue('Scratchpad')
    await page.locator('.cm-content').click()
    await page.keyboard.type('quick thought')
    await noteByTitle(page, 'Ordinary').click()
    await expect(page.locator('.cm-content')).toHaveText('Ordinary')
    await page.keyboard.press('Control+Shift+Space')
    await expect(page.locator('.cm-content')).toHaveText('quick thought')
    // It is not a note among the others.
    await expect(page.getByTestId('note-item')).toHaveCount(1)
  })

  test('keeps the scroll of a long page', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 420 })
    await page.goto('/#/home')
    await expect(page.getByTestId('home')).toBeVisible()
    const home = '.section--scroll'
    await page.mouse.move(600, 300)
    await page.mouse.wheel(0, 260)
    await expect.poll(() => scrollOf(page, home)).toBeGreaterThan(100)
    await page.waitForTimeout(300)
    const before = await scrollOf(page, home)
    await page.getByTestId('nav-habits').click()
    await expect(page.getByTestId('habits')).toBeVisible()
    expect(await scrollOf(page, home)).toBe(0)
    await page.getByTestId('nav-home').click()
    await expect.poll(() => scrollOf(page, home)).toBe(before)
  })
})

test.describe('focus mode', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
    await createFolder(page, 'Projects')
    await createNoteWith(page, 'Deep work')
  })

  const width = (page: Page, id: string) =>
    page.locator('.pane', { has: page.getByTestId(id) }).evaluate((el) => el.getBoundingClientRect().width)

  async function expectFocused(page: Page, focused: boolean) {
    for (const id of ['sidebar', 'note-list']) {
      if (focused) await expect.poll(() => width(page, id)).toBe(0)
      else await expect.poll(() => width(page, id)).toBeGreaterThan(180)
    }
    // The navigation stays put either way.
    await expect(page.getByTestId('nav-home')).toBeVisible()
  }

  test('hides both columns and brings them back, by button, shortcut and Escape', async ({ page }) => {
    await page.getByTestId('focus-mode').click()
    await expectFocused(page, true)
    await page.getByTestId('focus-mode').click()
    await expectFocused(page, false)

    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+Shift+F')
    await expectFocused(page, true)
    await page.keyboard.type('!')
    await expect(page.locator('.cm-content')).toContainText('!')
    // For a moment after a key, Escape calls off the suggestions being looked up.
    await page.waitForTimeout(400)
    await page.keyboard.press('Escape')
    await expectFocused(page, false)
  })

  test('leaves Escape to whatever is open on top', async ({ page }) => {
    await page.getByTestId('focus-mode').click()
    await expectFocused(page, true)

    await page.getByTestId('note-menu').click()
    await expect(page.getByRole('menu')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expectFocused(page, true)

    await openPalette(page)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('palette')).toBeHidden()
    await expectFocused(page, true)

    await page.locator('.cm-content').press('ControlOrMeta+End')
    await page.keyboard.type(' /')
    await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.cm-tooltip-autocomplete')).toBeHidden()
    await expectFocused(page, true)

    await page.keyboard.press('Escape')
    await expectFocused(page, false)
  })

  test('survives a trip to another section and moving to another note', async ({ page }) => {
    await page.getByTestId('focus-mode').click()
    await page.getByTestId('nav-habits').click()
    await expect(page.getByTestId('habits')).toBeVisible()
    // Escape elsewhere is not about the note.
    await page.keyboard.press('Escape')
    await page.getByTestId('nav-notes').click()
    await expectFocused(page, true)

    await page.keyboard.press('Control+n')
    await expect(page.locator('.cm-content')).not.toContainText('Deep work')
    await page.waitForTimeout(900)
    await expectFocused(page, true)
  })

  test('ends when its note goes away or a list is asked for', async ({ page }) => {
    await page.getByTestId('focus-mode').click()
    await noteMenu(page, 'Move to trash')
    await expectFocused(page, false)

    await createNoteWith(page, 'Another')
    await page.getByTestId('focus-mode').click()
    await expectFocused(page, true)
    await openPalette(page)
    await page.getByTestId('palette-input').fill('Go to archive')
    await page.keyboard.press('Enter')
    await expectFocused(page, false)
  })
})

test('says so when something cannot be saved', async ({ page }) => {
  await openApp(page)
  await createNote(page)
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('The disk is full', 'QuotaExceededError')
    }
  })
  await page.keyboard.insertText('no room for this')
  await expect(page.getByTestId('toast')).toContainText('could not be saved')
})
