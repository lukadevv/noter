import { expect, test, type Page } from '@playwright/test'
import { createFolder, createNoteWith, encryptFolder, folderMenu, noteMenu, openApp } from './helpers'

/** Folder names in tree order, with their nesting depth. */
async function tree(page: Page): Promise<{ name: string; depth: number }[]> {
  return page
    .getByRole('tree')
    .getByTestId('folder-row')
    .evaluateAll((rows) =>
      rows.map((row) => ({
        name: row.querySelector('.name')?.textContent?.trim() ?? '',
        depth: Number(getComputedStyle(row).getPropertyValue('--depth')) || 0,
      })),
    )
}

function names(entries: { name: string }[]): string[] {
  return entries.map((entry) => entry.name)
}

/**
 * Drops one folder onto another.
 *
 * The vertical position decides the outcome: the top and bottom bands of a row
 * reorder, the middle nests. A row is 30px, so the bands are 8px.
 */
async function dropFolder(page: Page, from: number, to: number, where: 'before' | 'into' | 'after') {
  const rows = page.getByRole('tree').getByTestId('folder-row')
  const box = await rows.nth(to).boundingBox()
  if (!box) throw new Error('target row has no box')

  const y = where === 'before' ? 2 : where === 'after' ? box.height - 2 : box.height / 2
  await rows.nth(from).dragTo(rows.nth(to), { targetPosition: { x: box.width / 2, y } })
}

test.describe('folder drag and drop', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
    for (const name of ['Alpha', 'Beta', 'Gamma']) await createFolder(page, name)
    expect(names(await tree(page))).toEqual(['Alpha', 'Beta', 'Gamma'])
  })

  test('moves the last folder to the top', async ({ page }) => {
    await dropFolder(page, 2, 0, 'before')
    await expect.poll(async () => names(await tree(page))).toEqual(['Gamma', 'Alpha', 'Beta'])
  })

  test('moves a folder to the bottom', async ({ page }) => {
    await dropFolder(page, 0, 2, 'after')
    await expect.poll(async () => names(await tree(page))).toEqual(['Beta', 'Gamma', 'Alpha'])
  })

  test('reorders adjacent folders', async ({ page }) => {
    await dropFolder(page, 1, 0, 'before')
    await expect.poll(async () => names(await tree(page))).toEqual(['Beta', 'Alpha', 'Gamma'])
  })

  test('nests a folder when dropped on the middle of a row', async ({ page }) => {
    await dropFolder(page, 2, 0, 'into')

    await expect
      .poll(async () => await tree(page))
      .toEqual([
        { name: 'Alpha', depth: 0 },
        { name: 'Gamma', depth: 1 },
        { name: 'Beta', depth: 0 },
      ])
  })

  test('survives a reload', async ({ page }) => {
    await dropFolder(page, 2, 0, 'before')
    await expect.poll(async () => names(await tree(page))).toEqual(['Gamma', 'Alpha', 'Beta'])

    await page.reload()
    await expect.poll(async () => names(await tree(page))).toEqual(['Gamma', 'Alpha', 'Beta'])
  })

  test('refuses to move a folder inside its own subtree', async ({ page }) => {
    await dropFolder(page, 1, 0, 'into')
    await expect.poll(async () => (await tree(page))[1]?.depth).toBe(1)

    // Alpha now contains Beta; dropping Alpha into Beta would orphan the branch.
    await dropFolder(page, 0, 1, 'into')

    await expect(
      page.getByTestId('toast').filter({ hasText: 'cannot be moved inside itself' }),
    ).toBeVisible()
    await expect
      .poll(async () => await tree(page))
      .toEqual([
        { name: 'Alpha', depth: 0 },
        { name: 'Beta', depth: 1 },
        { name: 'Gamma', depth: 0 },
      ])
  })

  test('unfiles a nested folder by dropping it below the tree', async ({ page }) => {
    await dropFolder(page, 2, 0, 'into')
    await expect.poll(async () => (await tree(page))[1]?.depth).toBe(1)

    // The empty space under the tree is the "no folder" drop target.
    const rows = page.getByRole('tree').getByTestId('folder-row')
    await rows.nth(1).dragTo(page.getByRole('tree'), { targetPosition: { x: 100, y: 260 } })

    await expect.poll(async () => (await tree(page)).every((entry) => entry.depth === 0)).toBe(true)
    // Unfiling appends, rather than colliding with an existing order value.
    await expect.poll(async () => names(await tree(page))).toEqual(['Alpha', 'Beta', 'Gamma'])
  })

  test('reorders with the keyboard', async ({ page }) => {
    const rows = page.getByRole('tree').getByTestId('folder-row')
    await rows.nth(2).getByTestId('folder-label').click()

    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(async () => names(await tree(page))).toEqual(['Alpha', 'Gamma', 'Beta'])

    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(async () => names(await tree(page))).toEqual(['Gamma', 'Alpha', 'Beta'])

    // Already first: nothing to do, and nothing breaks.
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(async () => names(await tree(page))).toEqual(['Gamma', 'Alpha', 'Beta'])

    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(async () => names(await tree(page))).toEqual(['Alpha', 'Gamma', 'Beta'])
  })

  test('moves a note into a folder by dropping it on the row', async ({ page }) => {
    await page.getByTestId('view-all').click()
    await createNoteWith(page, 'Portable note')

    const row = page.getByRole('tree').getByTestId('folder-row').filter({ hasText: 'Beta' })
    await page.getByTestId('note-item').first().dragTo(row)

    await expect(page.getByTestId('toast').filter({ hasText: 'Note moved' })).toBeVisible()
    await row.getByTestId('folder-label').click()
    await expect(page.getByTestId('note-item')).toHaveCount(1)
  })
})

test.describe('dropping notes in the tree', () => {
  const treeNote = (page: Page, title: string) =>
    page.getByRole('tree').getByTestId('tree-note').filter({ hasText: title })
  const folder = (page: Page, name: string) =>
    page.getByRole('tree').getByTestId('folder-row').filter({ hasText: name })

  /** Which folder each note is in, by title, straight from the database. */
  async function filing(page: Page): Promise<Record<string, string>> {
    return page.evaluate(async () => {
      const open = indexedDB.open('noter')
      const database = await new Promise<IDBDatabase>((resolve) => {
        open.onsuccess = () => resolve(open.result)
      })
      const all = <T>(table: string) =>
        new Promise<T[]>((resolve) => {
          const request = database.transaction(table, 'readonly').objectStore(table).getAll()
          request.onsuccess = () => resolve(request.result as T[])
        })
      const folders = await all<{ id: string; name: string }>('folders')
      const notes = await all<{ body: string; folderId: string; deletedAt: number }>('notes')
      database.close()
      return Object.fromEntries(
        notes
          .filter((n) => n.deletedAt === 0)
          .map((n) => [n.body.split('\n')[0]!, folders.find((f) => f.id === n.folderId)?.name ?? '-']),
      )
    })
  }

  /** Two folders with a note each; every note is unfolded in the tree. */
  test.beforeEach(async ({ page }) => {
    await openApp(page)
    await createFolder(page, 'Alpha')
    await createNoteWith(page, 'First note')
    await createFolder(page, 'Beta')
    await createNoteWith(page, 'Second note')
    await expect(page.getByTestId('tree-note')).toHaveCount(2)
    expect(await filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Beta' })
  })

  test('files a note dropped on another one next to it, instead of losing it', async ({ page }) => {
    await treeNote(page, 'Second note').dragTo(treeNote(page, 'First note'))
    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Alpha' })
    // Still in the tree, under its new folder.
    await expect(treeNote(page, 'Second note')).toBeVisible()
    await expect(page.getByTestId('tree-note')).toHaveCount(2)

    await page.getByTestId('toast').getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Beta' })
  })

  test('changes nothing when a note is dropped on one of the same folder', async ({ page }) => {
    await folder(page, 'Beta').getByTestId('folder-label').hover()
    await page.getByTestId('new-note').click()
    await page.locator('.cm-content').click()
    await page.keyboard.type('Third note')
    await expect(page.getByTestId('tree-note')).toHaveCount(3)
    await treeNote(page, 'Third note').dragTo(treeNote(page, 'Second note'))
    await expect(page.getByTestId('tree-note')).toHaveCount(3)
    expect(await filing(page)).toMatchObject({ 'Third note': 'Beta', 'Second note': 'Beta' })
    await expect(page.getByTestId('toast')).toHaveCount(0)
  })

  test('files a note dragged from the list onto a note of the tree', async ({ page }) => {
    await page.getByTestId('view-all').click()
    await page
      .getByTestId('note-item')
      .filter({ hasText: 'Second note' })
      .dragTo(treeNote(page, 'First note'))
    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Alpha' })
  })

  test('takes a note out of its folder only on the empty space, and can undo it', async ({ page }) => {
    const box = (await page.getByRole('tree').boundingBox())!
    await treeNote(page, 'Second note').dragTo(page.getByRole('tree'), {
      targetPosition: { x: box.width / 2, y: box.height - 10 },
    })
    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': '-' })
    await expect(page.getByTestId('toast')).toContainText('out of its folder')
    await page.getByTestId('toast').getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Beta' })
    await expect(treeNote(page, 'Second note')).toBeVisible()
  })

  test('takes a note out of its folder when dropped on All notes', async ({ page }) => {
    await treeNote(page, 'First note').dragTo(page.getByTestId('view-all'))
    await expect.poll(() => filing(page)).toEqual({ 'First note': '-', 'Second note': 'Beta' })
  })

  test('nests a folder dropped on a note into that note’s folder', async ({ page }) => {
    await folder(page, 'Beta').dragTo(treeNote(page, 'First note'))
    await expect
      .poll(() => tree(page))
      .toEqual([
        { name: 'Alpha', depth: 0 },
        { name: 'Beta', depth: 1 },
      ])
    // Its notes went with it.
    expect(await filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Beta' })

    // A folder cannot go inside itself, by way of a note further down either.
    await folder(page, 'Alpha').dragTo(treeNote(page, 'Second note'))
    await expect(page.getByTestId('toast').filter({ hasText: 'inside itself' })).toBeVisible()
    await expect.poll(async () => names(await tree(page))).toEqual(['Alpha', 'Beta'])
  })

  test('unfolds a closed folder so the note is seen to land in it', async ({ page }) => {
    await folder(page, 'Alpha').getByLabel('Collapse folder').click()
    await expect(page.getByTestId('tree-note')).toHaveCount(1)
    await treeNote(page, 'Second note').dragTo(folder(page, 'Alpha'))
    await expect(treeNote(page, 'Second note')).toBeVisible()
    expect(await filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Alpha' })
  })

  test('moves every selected note when one of them is dragged', async ({ page }) => {
    await page.getByTestId('view-all').click()
    const items = page.getByTestId('note-item')
    await items.nth(0).click()
    await items.nth(1).click({ modifiers: ['ControlOrMeta'] })
    await expect(page.getByTestId('bulk-bar')).toBeVisible()
    await createFolder(page, 'Gamma')
    await page.getByTestId('view-all').click()
    await items.nth(0).click()
    await items.nth(1).click({ modifiers: ['ControlOrMeta'] })
    await items.nth(0).dragTo(folder(page, 'Gamma'))
    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Gamma', 'Second note': 'Gamma' })

    // Each goes back to the folder it came from.
    await page.getByTestId('toast').getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Beta' })
  })

  test('moves none of the selected notes when one is behind a locked folder', async ({ page }) => {
    await encryptFolder(page, folder(page, 'Beta'))
    await folderMenu(page, folder(page, 'Beta'), 'Lock now')
    await createFolder(page, 'Gamma')
    await page.getByTestId('view-all').click()
    const items = page.getByTestId('note-item')
    await expect(items).toHaveCount(2)
    await items.filter({ hasText: 'First note' }).click()
    await items.filter({ hasText: 'Locked note' }).click({ modifiers: ['ControlOrMeta'] })
    await items.filter({ hasText: 'First note' }).dragTo(folder(page, 'Gamma'))

    await expect(page.getByTestId('toast').filter({ hasText: 'Unlock the folder first' })).toBeVisible()
    expect((await filing(page))['First note']).toBe('Alpha')
    // Still selected, to try again once it is unlocked.
    await expect(page.getByTestId('bulk-bar')).toBeVisible()

    // The same from the selection's own button.
    await page.getByRole('button', { name: 'Move selected notes to a folder' }).click()
    await page.getByTestId('menu-item').filter({ hasText: 'Gamma' }).click()
    await expect(page.getByTestId('toast').filter({ hasText: 'Unlock the folder first' })).toBeVisible()
    expect((await filing(page))['First note']).toBe('Alpha')
  })

  test('files an archived note dropped on a folder, and leaves it archived', async ({ page }) => {
    await treeNote(page, 'First note').click()
    await noteMenu(page, 'Archive')
    await page.getByTestId('view-archive').click()
    const archived = page.getByTestId('note-item').filter({ hasText: 'First note' })
    await archived.dragTo(folder(page, 'Beta'))

    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Beta', 'Second note': 'Beta' })
    await expect(archived).toBeVisible()
    await page.getByTestId('toast').getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => filing(page)).toEqual({ 'First note': 'Alpha', 'Second note': 'Beta' })
  })
})
