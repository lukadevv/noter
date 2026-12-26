import { expect, test, type Page } from '@playwright/test'
import {
  TINY_PNG,
  createFolder,
  createNote,
  createNoteWith,
  editorText,
  encryptFolder,
  insertBlock,
  noteBodies,
  noteByTitle,
  noteMenu,
  openApp,
  typeMarkdown,
} from './helpers'

/** Attaches an image through whichever file picker the app just opened. */
async function attachImage(page: Page, open: () => Promise<void>) {
  const chooser = page.waitForEvent('filechooser')
  await open()
  await (await chooser).setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: TINY_PNG })
}

test.describe('images', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
  })

  test('adds an image from the file picker and renders it inline', async ({ page }) => {
    await createNoteWith(page, 'Note with a picture')

    await attachImage(page, () => noteMenu(page, 'Add images'))

    // The editor renders the reference as a real <img> backed by a blob URL.
    const inline = page.locator('.cm-inline-image img')
    await expect(inline).toHaveCount(1)
    await expect(inline).toHaveAttribute('src', /^blob:/)
  })

  test('stores the image so it survives a reload', async ({ page }) => {
    await createNoteWith(page, 'Durable picture')
    await attachImage(page, () => noteMenu(page, 'Add images'))
    await expect(page.locator('.cm-inline-image img')).toHaveCount(1)

    await page.reload()
    await page.getByTestId('note-item').first().click()
    await expect(page.locator('.cm-inline-image img')).toHaveAttribute('src', /^blob:/)
  })

  test('deduplicates the same image added twice', async ({ page }) => {
    await createNoteWith(page, 'Twice over')
    await attachImage(page, () => noteMenu(page, 'Add images'))
    await expect(page.locator('.cm-inline-image')).toHaveCount(1)
    await attachImage(page, () => noteMenu(page, 'Add images'))
    await expect(page.locator('.cm-inline-image')).toHaveCount(2)

    // Two references, but the identical bytes are stored once.
    const assetCount = await page.evaluate(async () => {
      const open = indexedDB.open('noter')
      const database = await new Promise<IDBDatabase>((resolve) => {
        open.onsuccess = () => resolve(open.result)
      })
      const count = await new Promise<number>((resolve) => {
        const request = database.transaction('assets', 'readonly').objectStore('assets').count()
        request.onsuccess = () => resolve(request.result)
      })
      database.close()
      return count
    })
    expect(assetCount).toBe(1)
  })

  test('shows images in a gallery block and opens the lightbox', async ({ page }) => {
    await createNoteWith(page, 'Gallery note')
    await page.keyboard.press('Enter')
    // Choosing the gallery block opens the image picker straight away.
    await attachImage(page, () => insertBlock(page, 'gallery'))

    await expect(page.getByTestId('gallery-tile')).toHaveCount(1)
    await page.getByTestId('gallery-tile').first().click()
    await expect(page.getByTestId('lightbox')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('lightbox')).toBeHidden()
  })

  test('renders a stored image in the reading view', async ({ page }) => {
    await createNoteWith(page, 'Readable picture')
    await attachImage(page, () => noteMenu(page, 'Add images'))
    await expect(page.locator('.cm-inline-image img')).toHaveCount(1)

    // Notes in the trash are shown read-only, through the rendered view.
    await noteMenu(page, 'Move to trash')
    await page.getByTestId('view-trash').click()
    await page.getByTestId('note-item').first().click()
    await expect(page.locator('.prose img.asset')).toHaveAttribute('src', /^blob:/)
  })

  test('flags an image linked from a remote URL as external', async ({ page }) => {
    await createNote(page)
    // Rendered from markdown rather than pasted, so the test does not depend on
    // the network; the point is that remote images are visibly marked.
    await typeMarkdown(page, 'Remote picture\n\n![](https://example.invalid/a.png)')
    await noteMenu(page, 'Move to trash')
    await page.getByTestId('view-trash').click()
    await page.getByTestId('note-item').first().click()

    const image = page.locator('.prose img[data-external]')
    await expect(image).toHaveCount(1)
    await expect(image).toHaveAttribute('referrerpolicy', 'no-referrer')
  })

  test('cleans up images no note references any more', async ({ page }) => {
    await createNoteWith(page, 'Temporary picture')
    await attachImage(page, () => noteMenu(page, 'Add images'))
    await expect(page.locator('.cm-inline-image')).toHaveCount(1)

    await noteMenu(page, 'Move to trash')
    await page.getByTestId('view-trash').click()
    await page.getByRole('button', { name: 'Empty trash' }).click()

    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-section-storage').click()
    await page.getByRole('button', { name: 'Clean up unused images' }).click()
    // Several toasts can be stacked by this point, so match the one we mean.
    await expect(page.getByTestId('toast').filter({ hasText: 'unused image' })).toBeVisible()
  })

  test.describe('inside the editor', () => {
    const image = (page: Page) => page.locator('.cm-inline-image')

    /** A note with a line of text, an image on its own line, and more text. */
    async function noteWithImage(page: Page, title = 'Trip photos') {
      await createNoteWith(page, title)
      await attachImage(page, () => noteMenu(page, 'Add images'))
      await expect(image(page)).toHaveCount(1)
      await expect(image(page).locator('img')).toHaveAttribute('src', /^blob:/)
    }

    test('opens an image with a click, and never shows its reference', async ({ page }) => {
      await noteWithImage(page)
      await image(page).locator('img').click()
      await expect(page.getByTestId('lightbox')).toBeVisible()
      await expect(page.getByTestId('lightbox').locator('img.image')).toHaveAttribute('src', /^blob:/)
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('lightbox')).toBeHidden()

      expect(await editorText(page)).not.toContain('img:')
      // Nor with the cursor right against it, from either side.
      await page.locator('.cm-content').press('ControlOrMeta+End')
      expect(await editorText(page)).not.toContain('img:')
      await page.keyboard.press('ArrowLeft')
      expect(await editorText(page)).not.toContain('img:')
      await expect(image(page)).toHaveCount(1)
    })

    test('stays open on a double click', async ({ page }) => {
      await noteWithImage(page)
      await image(page).locator('img').dblclick()
      await expect(page.getByTestId('lightbox')).toBeVisible()
    })

    test('opens an image in a note locked for editing, and does not offer to remove it', async ({
      page,
    }) => {
      await noteWithImage(page)
      await page.getByTestId('edit-lock').click()
      await image(page).hover()
      await expect(page.getByLabel('Remove image')).toBeHidden()
      await image(page).locator('img').click()
      await expect(page.getByTestId('lightbox')).toBeVisible()
      await page.keyboard.press('Escape')
      expect(await editorText(page)).not.toContain('img:')
    })

    test('opens an image in an encrypted note', async ({ page }) => {
      const row = await createFolder(page, 'Private')
      await encryptFolder(page, row)
      await row.getByTestId('folder-label').click()

      await createNote(page)
      await typeMarkdown(page, 'Secret picture')
      await attachImage(page, () => noteMenu(page, 'Add images'))
      await expect(image(page)).toHaveCount(1)
      await image(page).locator('img').click()
      await expect(page.getByTestId('lightbox')).toBeVisible()
    })

    test('keeps the keyboard in the viewer while it is open', async ({ page }) => {
      await noteWithImage(page)
      await page.locator('.cm-content').press('ControlOrMeta+Home')
      await image(page).locator('img').click()
      await expect(page.getByTestId('lightbox')).toBeVisible()
      await page.keyboard.type('0typed behind')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('lightbox')).toBeHidden()
      expect(await editorText(page)).not.toContain('typed behind')
      // And gives it back: the note can be typed in straight away.
      await page.keyboard.type('Back ')
      expect(await editorText(page)).toContain('Back Trip photos')
    })

    test('takes an image out whole with Backspace, and puts it back with undo', async ({ page }) => {
      await noteWithImage(page)
      await page.locator('.cm-content').press('ControlOrMeta+End')
      await page.keyboard.press('Backspace')
      await expect(image(page)).toHaveCount(0)
      expect(await editorText(page)).not.toContain('img')
      await expect(page.locator('.cm-content')).toContainText('Trip photos')

      await page.keyboard.press('ControlOrMeta+z')
      await expect(image(page)).toHaveCount(1)
      // Delete does the same from the other side.
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Delete')
      await expect(image(page)).toHaveCount(0)
    })

    test('steps over an image with the arrow keys', async ({ page }) => {
      await noteWithImage(page)
      await page.locator('.cm-content').press('ControlOrMeta+End')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.type('x')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.type('y')
      await expect.poll(async () => (await noteBodies(page))[0]).toMatch(/x!\[\[img:[0-9a-f-]{36}\]\]y$/)
      await expect(image(page)).toHaveCount(1)
    })

    test('removes an image with its button, line and all, and undoes it', async ({ page }) => {
      await noteWithImage(page)
      const before = await expect
        .poll(async () => (await noteBodies(page))[0])
        .toMatch(/img:/)
        .then(async () => (await noteBodies(page))[0])
      await image(page).hover()
      await page.getByLabel('Remove image').click()
      await expect(image(page)).toHaveCount(0)
      await expect(page.getByTestId('lightbox')).toBeHidden()

      await page.getByTestId('toast').getByRole('button', { name: 'Undo' }).click()
      await expect(image(page)).toHaveCount(1)
      await expect.poll(async () => (await noteBodies(page))[0]).toBe(before)
    })

    test('does not write a removed image into another note when undone from there', async ({ page }) => {
      await createNoteWith(page, 'Bystander')
      await createNote(page)
      await typeMarkdown(page, 'Trip photos')
      await attachImage(page, () => noteMenu(page, 'Add images'))
      await expect(image(page)).toHaveCount(1)
      await image(page).hover()
      await page.getByLabel('Remove image').click()
      await noteByTitle(page, 'Bystander').click()
      await expect(page.locator('.cm-content')).toHaveText('Bystander')
      await page.getByTestId('toast').getByRole('button', { name: 'Undo' }).click()
      await expect(page.locator('.cm-content')).toHaveText('Bystander')
    })

    test('offers what can be done with an image on a right-click', async ({ page }) => {
      await noteWithImage(page)
      await image(page).locator('img').click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Remove image' }).click()
      await expect(image(page)).toHaveCount(0)
    })

    test('keeps an image that was cut and pasted elsewhere', async ({ page }) => {
      await noteWithImage(page)
      await page.locator('.cm-content').press('ControlOrMeta+End')
      await page.keyboard.press('Shift+ArrowLeft')
      await expect(page.locator('.cm-inline-image--selected')).toHaveCount(1)
      await page.keyboard.press('ControlOrMeta+x')
      await expect(image(page)).toHaveCount(0)
      await page.keyboard.press('ControlOrMeta+Home')
      await page.keyboard.press('ControlOrMeta+v')
      await expect(image(page)).toHaveCount(1)
      await expect(image(page).locator('img')).toHaveAttribute('src', /^blob:/)
    })

    test('shows an image reference inside code as written', async ({ page }) => {
      await createNote(page)
      await page.keyboard.insertText(
        'Sample\n\n```\n![[img:0b6f1c1e-7f0e-4c0e-9d6c-0f1f2a3b4c5d]]\n```\n\nend',
      )
      await expect(image(page)).toHaveCount(0)
      expect(await editorText(page)).toContain('img:0b6f1c1e')
    })
  })

  test('never uses an image as the title of a note', async ({ page }) => {
    await createNote(page)
    await attachImage(page, () => noteMenu(page, 'Add images'))
    const row = page.getByTestId('note-item').first()
    // Only an image: the note is named for what it is.
    await expect(row.getByTestId('note-item-title')).toHaveText('Image')
    await expect(row).not.toContainText('img:')

    await page.locator('.cm-content').press('ControlOrMeta+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Beach day')
    await expect(row.getByTestId('note-item-title')).toHaveText('Beach day')
    await expect(page.getByTestId('note-title')).toHaveAttribute('placeholder', 'Beach day')

    await page.getByTestId('nav-home').click()
    await expect(page.getByTestId('home')).toContainText('Beach day')
    await expect(page.getByTestId('home')).not.toContainText('img:')
  })
})
