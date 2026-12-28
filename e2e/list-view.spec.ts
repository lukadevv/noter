import { expect, test, type Page } from '@playwright/test'
import {
  createFolder,
  createNote,
  createNoteWith,
  noteByTitle,
  noteMenu,
  openApp,
  settleAutosave,
} from './helpers'

const titles = (page: Page) => page.getByTestId('note-item-title').allInnerTexts()

async function choose(page: Page, ...path: string[]) {
  await page.getByTestId('list-view').click()
  for (const name of path) await page.getByRole('menuitem', { name, exact: true }).click()
}

test.describe('ordering notes', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
    for (const title of ['Beta', 'Árbol', 'Capa 10', 'Capa 2']) await createNoteWith(page, title)
  })

  test('puts the note modified last on top', async ({ page }) => {
    await expect.poll(() => titles(page)).toEqual(['Capa 2', 'Capa 10', 'Árbol', 'Beta'])

    await noteByTitle(page, 'Beta').click()
    await page.locator('.cm-content').press('ControlOrMeta+End')
    await page.keyboard.type(' edited')
    await expect.poll(() => titles(page)).toEqual(['Beta edited', 'Capa 2', 'Capa 10', 'Árbol'])

    // Pinning is not an edit: unpinned again, the note is back in its place.
    await noteByTitle(page, 'Árbol').click()
    await page.getByTestId('pin-note').click()
    await expect.poll(() => titles(page)).toEqual(['Árbol', 'Beta edited', 'Capa 2', 'Capa 10'])
    await page.getByTestId('pin-note').click()
    await expect.poll(() => titles(page)).toEqual(['Beta edited', 'Capa 2', 'Capa 10', 'Árbol'])
  })

  test('puts a note back in its place when trashing it, moving it or archiving it is undone', async ({
    page,
  }) => {
    const order = ['Capa 2', 'Capa 10', 'Árbol', 'Beta']
    await expect.poll(() => titles(page)).toEqual(order)
    const undo = () => page.getByTestId('toast').getByRole('button', { name: 'Undo' }).last().click()

    await noteByTitle(page, 'Árbol').click()
    await noteMenu(page, 'Move to trash')
    await expect.poll(() => titles(page)).toEqual(['Capa 2', 'Capa 10', 'Beta'])
    await undo()
    await expect.poll(() => titles(page)).toEqual(order)

    await createFolder(page, 'Elsewhere')
    await page.getByTestId('view-all').click()
    await noteByTitle(page, 'Beta').dragTo(page.getByTestId('folder-row').filter({ hasText: 'Elsewhere' }))
    await expect(page.getByTestId('toast').filter({ hasText: 'Note moved' })).toBeVisible()
    expect(await titles(page)).toEqual(order)
    await undo()
    await expect(page.getByTestId('toast').filter({ hasText: 'Note moved' })).toBeHidden()

    await noteByTitle(page, 'Capa 10').click()
    await noteMenu(page, 'Archive')
    await expect.poll(() => titles(page)).toEqual(['Capa 2', 'Árbol', 'Beta'])
    await page.getByTestId('view-archive').click()
    await page.getByTestId('note-item').click()
    await noteMenu(page, 'Unarchive')
    await page.getByTestId('view-all').click()
    await expect.poll(() => titles(page)).toEqual(order)
  })

  test('orders by title or date, either way, and remembers it', async ({ page }) => {
    await choose(page, 'Title')
    await expect.poll(() => titles(page)).toEqual(['Árbol', 'Beta', 'Capa 2', 'Capa 10'])
    await choose(page, 'Z to A')
    await expect.poll(() => titles(page)).toEqual(['Capa 10', 'Capa 2', 'Beta', 'Árbol'])
    await choose(page, 'Date created')
    await expect.poll(() => titles(page)).toEqual(['Capa 2', 'Capa 10', 'Árbol', 'Beta'])
    await choose(page, 'Oldest first')
    await expect.poll(() => titles(page)).toEqual(['Beta', 'Árbol', 'Capa 10', 'Capa 2'])

    await page.waitForTimeout(500)
    await page.reload()
    await expect.poll(() => titles(page)).toEqual(['Beta', 'Árbol', 'Capa 10', 'Capa 2'])
  })

  test('orders the notes of the tree the same way', async ({ page }) => {
    await createFolder(page, 'Box')
    for (const title of ['Uno', 'Dos']) await createNoteWith(page, title)
    const inTree = page.getByTestId('tree-note')
    await expect(inTree).toHaveText(['Dos', 'Uno'])
    await choose(page, 'Oldest first')
    await expect(inTree).toHaveText(['Uno', 'Dos'])
  })
})

test.describe('filtering notes', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
    await createNoteWith(page, 'Plain')
    await createNoteWith(page, 'Shopping\n- [ ] bread')
    await createNoteWith(page, 'Finished\n- [x] all of it')
    await createNoteWith(page, 'Kept')
    await page.getByTestId('pin-note').click()
  })

  test('narrows the list, shows what is on and takes it off', async ({ page }) => {
    await choose(page, 'With open tasks')
    await expect.poll(() => titles(page)).toEqual(['Shopping'])
    await choose(page, 'Pinned')
    await expect(page.getByTestId('note-item')).toHaveCount(0)
    await expect(page.getByText('No notes match these filters.')).toBeVisible()
    await expect(page.getByTestId('filter-chip')).toHaveText(['Pinned', 'With open tasks'])

    await page.getByLabel('Remove filter: With open tasks').click()
    await expect.poll(() => titles(page)).toEqual(['Kept'])
    await choose(page, 'Modified', 'Last 7 days')
    await expect(page.getByTestId('filter-chip')).toHaveText(['Pinned', 'Last 7 days'])
    await expect.poll(() => titles(page)).toEqual(['Kept'])
    await choose(page, 'Clear filters')
    await expect(page.getByTestId('note-item')).toHaveCount(4)
    await expect(page.getByTestId('list-filters')).toHaveCount(0)
  })

  test('never leaves a new note out of sight', async ({ page }) => {
    await choose(page, 'Pinned')
    await createNote(page)
    await page.keyboard.type('Brand new')
    await settleAutosave(page, 'Brand new')
    await expect(page.getByTestId('note-item')).toHaveCount(5)
  })

  test('drops hidden notes from a selection', async ({ page }) => {
    await noteByTitle(page, 'Plain').click()
    await noteByTitle(page, 'Kept').click({ modifiers: ['ControlOrMeta'] })
    await expect(page.locator('.bulk-count')).toHaveText('2')
    await choose(page, 'Pinned')
    await expect(page.locator('.bulk-count')).toHaveText('1')
    await page.getByLabel('Move selected notes to trash').click()
    await expect(page.getByTestId('view-trash')).toContainText('1')
    await expect(page.getByTestId('view-all')).toContainText('3')
  })

  test('leaves the trash unfiltered', async ({ page }) => {
    await noteByTitle(page, 'Plain').click()
    await noteMenu(page, 'Move to trash')
    await choose(page, 'Pinned')
    await page.getByTestId('view-trash').click()
    await expect.poll(() => titles(page)).toEqual(['Plain'])
    await expect(page.getByTestId('list-view')).toHaveCount(0)
    await expect(page.getByTestId('list-filters')).toHaveCount(0)
  })
})
