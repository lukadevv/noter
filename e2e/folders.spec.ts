import { expect, test, type Page } from '@playwright/test'
import { createFolder, createNoteWith, folderMenu, openApp, openPalette } from './helpers'

const rows = (page: Page) => page.getByRole('tree').getByTestId('folder-row')
const nameField = (page: Page) => page.getByRole('tree').locator('input.rename')
/** Types the name a new folder asks for, once it asks. */
async function typeName(page: Page, name: string, key = 'Enter') {
  await expect(nameField(page)).toBeFocused()
  await page.keyboard.type(name)
  if (key) await page.keyboard.press(key)
}

const names = (page: Page) => rows(page).getByTestId('folder-label').allInnerTexts()

test.describe('naming a new folder', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
  })

  test('starts typing its name straight away', async ({ page }) => {
    await page.getByTestId('new-folder').click()
    await expect(nameField(page)).toBeFocused()
    // The suggested name is selected, so typing replaces it. Spaces are letters
    // here, not a press on the row.
    await typeName(page, 'Trabajo y cosas')
    await expect.poll(() => names(page)).toEqual(['Trabajo y cosas'])
    await expect(nameField(page)).toHaveCount(0)
  })

  test('keeps the suggested name on Escape, on an empty name and on a click elsewhere', async ({
    page,
  }) => {
    await page.getByTestId('new-folder').click()
    await typeName(page, 'Discarded', 'Escape')
    await expect.poll(() => names(page)).toEqual(['New folder'])

    await page.getByTestId('new-folder').click()
    await nameField(page).fill('   ')
    await page.keyboard.press('Enter')
    await expect.poll(() => names(page)).toEqual(['New folder', 'New folder'])

    // Clicking away accepts what was typed.
    await page.getByTestId('new-folder').click()
    await typeName(page, 'Third', '')
    await page.getByTestId('note-list').click()
    await expect.poll(() => names(page)).toEqual(['New folder', 'New folder', 'Third'])
  })

  test('opens a closed parent to name its new subfolder', async ({ page }) => {
    const parent = await createFolder(page, 'Parent')
    await folderMenu(page, parent, 'New subfolder')
    await typeName(page, 'One')
    await parent.getByLabel('Collapse folder').click()
    await expect(rows(page)).toHaveCount(1)

    await folderMenu(page, parent, 'New subfolder')
    await typeName(page, 'Two')
    await expect.poll(() => names(page)).toEqual(['Parent', 'One', 'Two'])
  })

  test('works from the palette, with the sidebar folded and from another section', async ({ page }) => {
    await page.getByLabel('Hide folders').click()
    await page.getByTestId('nav-habits').click()
    await openPalette(page)
    await page.getByTestId('palette-input').fill('New folder')
    await page.keyboard.press('Enter')
    await typeName(page, 'From afar')
    await expect.poll(() => names(page)).toEqual(['From afar'])
  })
})

test.describe('folding folders', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
  })

  test('a click selects a folder and folds or unfolds it, like its arrow', async ({ page }) => {
    const row = await createFolder(page, 'Projects')
    await createNoteWith(page, 'Ideas list')
    await folderMenu(page, row, 'New subfolder')
    await typeName(page, 'Inner')
    const parent = rows(page).first()
    const treeNote = page.getByTestId('tree-note')
    await expect(parent).toHaveAttribute('aria-expanded', 'true')

    await page.getByTestId('view-all').click()
    await parent.getByTestId('folder-label').click()
    await expect(parent).toHaveClass(/row--active/)
    await expect(parent).toHaveAttribute('aria-expanded', 'false')
    await expect(rows(page)).toHaveCount(1)
    await expect(treeNote).toHaveCount(0)
    // The folder is what is selected: its notes are in the list all the same.
    await expect(page.getByTestId('list-heading')).toHaveText('Projects')
    await expect(page.getByTestId('note-item')).toHaveCount(1)

    // Well apart from the first click, so it does not count as a double one.
    await page.waitForTimeout(600)
    await parent.getByTestId('folder-label').click()
    await expect(parent).toHaveAttribute('aria-expanded', 'true')
    await expect(rows(page)).toHaveCount(2)
    await expect(treeNote).toHaveCount(1)

    // From the keyboard too.
    await parent.getByTestId('folder-label').press('Enter')
    await expect(parent).toHaveAttribute('aria-expanded', 'false')
  })

  test('a double click renames and leaves the folder as it was', async ({ page }) => {
    const row = await createFolder(page, 'Projects')
    await createNoteWith(page, 'Ideas list')
    for (const expanded of ['true', 'false']) {
      await expect(row).toHaveAttribute('aria-expanded', expanded)
      await page.waitForTimeout(600)
      await row.getByTestId('folder-label').dblclick()
      await expect(nameField(page)).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(row).toHaveAttribute('aria-expanded', expanded)
      if (expanded === 'true') await row.getByLabel('Collapse folder').click()
    }
  })

  test('shows every note when the folder in view is deleted with its parent', async ({ page }) => {
    const parent = await createFolder(page, 'Parent')
    await folderMenu(page, parent, 'New subfolder')
    await typeName(page, 'Inner')
    await rows(page).nth(1).getByTestId('folder-label').click()
    await expect(page.getByTestId('list-heading')).toHaveText('Inner')
    await folderMenu(page, parent, 'Delete folder')
    await expect(page.getByTestId('list-heading')).toHaveText('All notes')
    await expect(page.getByTestId('view-all')).toHaveClass(/view--active/)
  })
})
