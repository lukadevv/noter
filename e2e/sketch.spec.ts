import { devices, expect, test, type Locator, type Page } from '@playwright/test'
import {
  PASSPHRASE,
  closeSettings,
  createFolder,
  createNote,
  createNoteWith,
  encryptFolder,
  insertBlock,
  noteBodies,
  noteMenu,
  openApp,
  openPalette,
  openSettingsSection,
  typeMarkdown,
} from './helpers'

const canvas = (page: Page) => page.getByTestId('sketch-editor')
const stage = (page: Page) => canvas(page).locator('.stage')
const tool = (page: Page, name: string) => canvas(page).locator(`button[data-tool="${name}"]`)
const items = (page: Page, kind: string) => canvas(page).locator(`[data-item="${kind}"]`)
const block = (page: Page) => page.getByTestId('sketch-block')

/** A note with two boxes and an arrow, put in place without drawing it. */
const DRAWING = ['b1 0 0 160 60 blue Portfolio', 'b2 260 0 160 60 green Total', 'a3 b1 b2 blue 2'].join(
  '\n',
)

/** What is between the fences of each drawing in the only note there is. */
async function drawings(page: Page): Promise<string[]> {
  const [body] = await noteBodies(page)
  return [...(body ?? '').matchAll(/```sketch\n([\s\S]*?)\n?```/g)].map((match) => match[1]!)
}

/** Opens a new drawing from the `/` menu and waits for its canvas, which loads on demand. */
async function newDrawing(page: Page): Promise<void> {
  await insertBlock(page, 'drawing')
  await expect(canvas(page)).toBeFocused()
}

async function openDrawing(page: Page, nth = 0): Promise<void> {
  await block(page).nth(nth).getByTestId('sketch-open').click()
  await expect(canvas(page)).toBeFocused()
}

async function drag(page: Page, points: [number, number][]): Promise<void> {
  const [first, ...rest] = points
  await page.mouse.move(...first!)
  await page.mouse.down()
  for (const point of rest) await page.mouse.move(...point, { steps: 6 })
  await page.mouse.up()
}

/** A note whose body is replaced in the database, for text nobody would type. */
async function openNoteWith(page: Page, body: string): Promise<void> {
  await createNoteWith(page, 'Seed')
  await page.evaluate(async (text) => {
    const open = indexedDB.open('noter')
    const database = await new Promise<IDBDatabase>(
      (resolve) => (open.onsuccess = () => resolve(open.result)),
    )
    const store = database.transaction('notes', 'readwrite').objectStore('notes')
    const all = store.getAll()
    await new Promise<void>((resolve) => {
      all.onsuccess = () => {
        const put = store.put({ ...all.result[0], body: text })
        put.onsuccess = () => resolve()
      }
    })
    database.close()
  }, body)
  await page.reload()
  await page.getByTestId('note-item').first().click()
}

async function boxOf(locator: Locator) {
  const box = (await locator.boundingBox())!
  return { ...box, cx: box.x + box.width / 2, cy: box.y + box.height / 2 }
}

test.describe('drawings', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
  })

  test('draws, joins boxes, undoes and keeps it all', async ({ page }) => {
    await createNote(page)
    await typeMarkdown(page, 'Ideas\n\n')
    await newDrawing(page)
    // An empty drawing starts with the pen in hand.
    await expect(tool(page, 'pen')).toHaveAttribute('aria-pressed', 'true')

    await drag(page, [
      [300, 500],
      [380, 440],
      [460, 520],
    ])
    await expect(items(page, 'stroke')).toHaveCount(1)
    await expect.poll(async () => (await drawings(page))[0]).toMatch(/^p1 ink 2 /)

    await tool(page, 'box').click()
    await page.mouse.click(400, 250)
    await page.keyboard.type('Portfolio')
    // Tab adds a joined box; Enter finishes typing.
    await page.keyboard.press('Tab')
    await page.keyboard.type('Total')
    await page.keyboard.press('Enter')
    await expect(items(page, 'box')).toHaveCount(2)
    await expect(items(page, 'arrow')).toHaveCount(1)

    // The arrow follows the box it is hooked to.
    const path = () => items(page, 'arrow').locator('path').getAttribute('d')
    const before = await path()
    const total = await boxOf(items(page, 'box').last())
    await drag(page, [
      [total.cx, total.cy],
      [total.cx + 80, total.cy + 160],
    ])
    expect(await path()).not.toBe(before)

    await canvas(page).getByLabel('Undo').click()
    expect(await path()).toBe(before)
    await canvas(page).getByLabel('Redo').click()
    expect(await path()).not.toBe(before)
    await page.keyboard.press('Control+z')
    expect(await path()).toBe(before)

    await page.getByTestId('sketch-done').click()
    await expect(canvas(page)).toBeHidden()
    await expect(block(page).locator('.sketch-box')).toHaveCount(2)
    await expect(block(page).locator('svg.sketch')).toContainText('Portfolio')

    await expect.poll(async () => (await drawings(page))[0]?.split('\n').length).toBe(4)
    await page.reload()
    await page.getByTestId('note-item').first().click()
    await expect(block(page).locator('.sketch-box')).toHaveCount(2)
    await expect(block(page).locator('.sketch-line')).toHaveCount(2)
  })

  test('undoes from the note what was drawn on the canvas', async ({ page }) => {
    await createNote(page)
    await newDrawing(page)
    await drag(page, [
      [300, 300],
      [400, 300],
    ])
    await drag(page, [
      [300, 400],
      [400, 400],
    ])
    await page.getByTestId('sketch-done').click()
    await expect(block(page).locator('.sketch-line')).toHaveCount(2)

    // The focus is back in the note, so its own undo takes over.
    await expect(page.locator('.cm-content')).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect(block(page).locator('.sketch-line')).toHaveCount(1)
    await page.keyboard.press('Control+z')
    await expect(block(page).locator('.sketch-line')).toHaveCount(0)
    await page.keyboard.press('Control+y')
    await expect(block(page).locator('.sketch-line')).toHaveCount(1)

    // The same when it was opened from its picture.
    await openDrawing(page)
    await tool(page, 'pen').click()
    await drag(page, [
      [300, 500],
      [400, 500],
    ])
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(block(page).locator('.sketch-line')).toHaveCount(2)
    await page.keyboard.press('Control+z')
    await expect(block(page).locator('.sketch-line')).toHaveCount(1)
  })

  test('changes one drawing and nothing else in the note', async ({ page }) => {
    const fence = (inner: string) => `\`\`\`sketch\n${inner}\n\`\`\``
    const second = 'b1 0 0 160 60 red Second'
    const body = `Top text #tag\n\n${fence(DRAWING)}\n\nMiddle\n\n${fence(second)}\n\nEnd`
    await openNoteWith(page, body)
    await expect(block(page)).toHaveCount(2)

    await openDrawing(page, 1)
    await expect(items(page, 'box')).toHaveCount(1)
    const box = await boxOf(items(page, 'box'))
    await page.mouse.dblclick(box.cx, box.cy)
    await page.keyboard.type(' box')
    await page.keyboard.press('Enter')
    await page.getByTestId('sketch-done').click()

    await expect.poll(async () => (await noteBodies(page))[0]).toBe(body.replace('Second', 'Second box'))
  })

  test('selects, recolours, resizes, erases and deletes', async ({ page }) => {
    await openNoteWith(page, `\`\`\`sketch\n${DRAWING}\n\`\`\``)
    await openDrawing(page)

    const first = await boxOf(items(page, 'box').first())
    await page.mouse.click(first.cx, first.cy)
    await canvas(page).getByLabel('Violet').click()
    await expect.poll(async () => (await drawings(page))[0]).toContain('b1 0 0 160 60 violet Portfolio')

    const corner = await boxOf(canvas(page).locator('[data-handle="resize"]'))
    await drag(page, [
      [corner.cx, corner.cy],
      [corner.cx, corner.cy + 60],
    ])
    expect((await boxOf(items(page, 'box').first())).height).toBeGreaterThan(first.height + 40)

    // Going over a box with the eraser takes its arrow too.
    await page.keyboard.press('6')
    await drag(page, [
      [first.cx, first.y - 40],
      [first.cx, first.cy],
    ])
    await expect(items(page, 'box')).toHaveCount(1)
    await expect(items(page, 'arrow')).toHaveCount(0)

    await page.keyboard.press('Control+z')
    await expect(items(page, 'arrow')).toHaveCount(1)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await expect(canvas(page).locator('[data-item]')).toHaveCount(0)
    await expect(canvas(page)).toContainText('Draw anything')
  })

  test('keeps the keyboard to itself while it is open', async ({ page }) => {
    await openNoteWith(page, `\`\`\`sketch\n${DRAWING}\n\`\`\``)
    await openDrawing(page)

    for (const keys of ['Control+n', 'Control+k', 'Control+,', 'Control+2']) await page.keyboard.press(keys)
    await expect(page.getByTestId('palette')).toBeHidden()
    await expect(page).toHaveURL(/#\/n/)
    await expect(canvas(page)).toBeVisible()

    // Tab goes round the buttons without leaving.
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab')
      expect(await canvas(page).evaluate((node) => node.contains(document.activeElement))).toBe(true)
    }

    // Escape steps back one thing at a time.
    await canvas(page).focus()
    await page.keyboard.press('2')
    await page.keyboard.press('Escape')
    await expect(tool(page, 'select')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Escape')
    await expect(canvas(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(canvas(page)).toBeHidden()

    await openPalette(page)
    expect(await noteBodies(page)).toHaveLength(1)
  })

  test('is found by its words, not by its numbers', async ({ page }) => {
    await openNoteWith(page, `\`\`\`sketch\nb1 0 731 160 60 blue Portfolio #money\n\`\`\``)
    await expect(page.getByTestId('note-item-title').first()).toContainText('Portfolio')
    await expect(page.getByTestId('note-item').first()).not.toContainText('731')

    await openPalette(page)
    await page.keyboard.type('portfolio')
    await expect(
      page.getByTestId('palette').getByRole('option').filter({ hasText: 'Portfolio #money' }),
    ).toHaveCount(1)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('731')
    await expect(
      page.getByTestId('palette').getByRole('option').filter({ hasText: 'Portfolio' }),
    ).toHaveCount(0)
  })

  test('only shows what cannot be edited', async ({ page }) => {
    await openNoteWith(page, `Locked\n\n\`\`\`sketch\n${DRAWING}\n\`\`\``)
    await page.getByTestId('edit-lock').click()
    await openDrawing(page)
    await expect(items(page, 'box')).toHaveCount(2)
    await expect(canvas(page).getByRole('toolbar')).toHaveCount(0)

    // Dragging moves the paper, not the box.
    const text = (await drawings(page))[0]
    const before = await boxOf(items(page, 'box').first())
    await drag(page, [
      [before.cx, before.cy],
      [before.cx + 50, before.cy + 30],
    ])
    const after = await boxOf(items(page, 'box').last())
    expect(after.cy - before.cy).toBeCloseTo(30, 0)
    await page.keyboard.press('Delete')
    await page.getByTestId('sketch-done').click()
    expect((await drawings(page))[0]).toBe(text)

    // The reading view of a note in the trash opens it the same way.
    await page.getByTestId('edit-lock').click()
    await noteMenu(page, 'Move to trash')
    await page.getByTestId('view-trash').click()
    await page.getByTestId('note-item').first().click()
    await page.locator('.md-sketch').click()
    await expect(items(page, 'box')).toHaveCount(2)
    await expect(canvas(page).getByRole('toolbar')).toHaveCount(0)
  })

  test('saves what is being typed without waiting for the end', async ({ page }) => {
    await createNote(page)
    await newDrawing(page)
    await page.keyboard.press('3')
    await page.mouse.click(500, 300)
    await page.keyboard.type('Half a thought')
    await expect.poll(async () => (await drawings(page))[0]).toContain('Half a thought')
  })

  test('stays under a ringing alarm', async ({ page }) => {
    await page.goto('/#/timers')
    await page.getByTestId('quick-timer').fill('4s')
    await page.getByTestId('quick-timer').press('Enter')
    await expect(page.getByTestId('running-timer')).toHaveCount(1)
    await page.goto('/#/notes')
    await createNote(page)
    await newDrawing(page)

    const stop = page.getByTestId('ringing').getByRole('button', { name: 'Stop' })
    await stop.click()
    await expect(page.getByTestId('ringing')).toBeHidden()
    await expect(canvas(page)).toBeVisible()
    await drag(page, [
      [300, 300],
      [400, 340],
    ])
    await expect(items(page, 'stroke')).toHaveCount(1)
  })
})

test.describe('drawings elsewhere', () => {
  test('are encrypted, and the canvas closes when the folder locks', async ({ page }) => {
    await page.clock.install()
    await openApp(page)
    const row = await createFolder(page, 'Private')
    await createNoteWith(page, 'Secret drawing\n')
    await encryptFolder(page, row)
    await page.getByTestId('note-item').first().click()
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+End')
    await newDrawing(page)
    await page.keyboard.press('3')
    await page.mouse.click(500, 300)
    await page.keyboard.type('CANARY')
    await page.keyboard.press('Enter')
    await page.clock.runFor(2000)
    expect((await noteBodies(page)).join()).not.toMatch(/CANARY|sketch/)

    await page.clock.fastForward('16:00')
    await expect(page.getByTestId('lock-prompt')).toBeAttached()
    await expect(canvas(page)).toBeHidden()

    await page.getByLabel('Folder passphrase').fill(PASSPHRASE)
    await page.getByRole('button', { name: 'Unlock' }).click()
    await expect(block(page).locator('svg.sketch')).toContainText('CANARY')
  })

  test('come back from the version history and from a backup', async ({ page, browser }) => {
    await openApp(page)
    await openNoteWith(page, `Plan\n\n\`\`\`sketch\n${DRAWING}\n\`\`\``)
    await createNoteWith(page, 'Another note')
    const plan = page.getByTestId('note-item').filter({ hasText: 'Plan' })
    await plan.click()
    await openDrawing(page)
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await page.getByTestId('sketch-done').click()
    await expect(block(page).locator('svg.sketch')).toHaveCount(0)

    await noteMenu(page, 'History')
    const dialog = page.getByTestId('history-dialog')
    await expect(dialog.locator('.line--removed svg.sketch')).toContainText('Portfolio')
    await expect(dialog).not.toContainText('b1 0 0')
    await expect(page.getByTestId('history-restore')).toBeInViewport({ ratio: 1 })
    await page.getByTestId('history-restore').click()
    await expect(block(page).locator('.sketch-box')).toHaveCount(2)
    await expect.poll(async () => (await noteBodies(page)).join()).toContain(DRAWING)

    await openSettingsSection(page, 'backup')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export .noter backup' }).click()
    const vault = await (await download).path()
    await closeSettings(page)

    const fresh = await browser.newContext()
    const restored = await fresh.newPage()
    await openApp(restored)
    await openSettingsSection(restored, 'backup')
    const chooser = restored.waitForEvent('filechooser')
    await restored.getByRole('button', { name: 'Import .noter backup…' }).click()
    await (await chooser).setFiles(vault)
    await restored.getByRole('button', { name: 'Replace everything' }).click()
    await restored.getByTestId('confirm-restore').click()
    await expect(restored.getByTestId('toast').filter({ hasText: 'Restored' })).toBeVisible()
    expect((await noteBodies(restored)).join()).toContain(DRAWING)
    await fresh.close()
  })

  test('travel inside a shared link, with nothing in them that runs', async ({ page, browser }) => {
    await openApp(page)
    const hostile =
      'b4 0 200 400 60 red <img src=x onerror="window.pwned=1"><script>window.pwned=1</script>'
    await openNoteWith(page, `Shared\n\n\`\`\`sketch\n${DRAWING}\n${hostile}\n\`\`\``)
    await noteMenu(page, 'Share a copy')
    await expect.poll(() => page.getByTestId('share-url').inputValue()).toMatch(/#\/s\//)
    const link = await page.getByTestId('share-url').inputValue()

    const guest = await browser.newContext()
    const reader = await guest.newPage()
    await reader.goto(link)
    await expect(reader.locator('.md-sketch .sketch-box')).toHaveCount(3)
    await reader.locator('.md-sketch').click()
    await expect(items(reader, 'box')).toHaveCount(3)
    await expect(reader.locator('svg img, svg script')).toHaveCount(0)
    expect(await reader.evaluate(() => 'pwned' in window)).toBe(false)
    await guest.close()
  })
})

test.describe('drawings on a phone', () => {
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7']
  test.use(phone)

  /** Real touches: `page.mouse` would be a mouse, and `tap` cannot drag or pinch. */
  async function fingers(page: Page) {
    const client = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      })
    return {
      async drag(...paths: [number, number][][]) {
        await send(
          'touchStart',
          paths.map((path) => path[0]!),
        )
        for (let i = 1; i < paths[0]!.length; i++) {
          await send(
            'touchMove',
            paths.map((path) => path[i]!),
          )
        }
        await send('touchEnd', [])
      },
    }
  }
  const line = (from: [number, number], to: [number, number]) =>
    Array.from({ length: 11 }, (_, i): [number, number] => [
      from[0] + ((to[0] - from[0]) * i) / 10,
      from[1] + ((to[1] - from[1]) * i) / 10,
    ])

  test('draws with one finger, zooms with two and adds a box with two taps', async ({ page }) => {
    await openApp(page)
    await createNote(page)
    await page.getByTestId('insert-bar').getByLabel('Drawing').tap()
    await expect(canvas(page)).toBeVisible()
    const touch = await fingers(page)

    await touch.drag(line([80, 300], [300, 380]))
    await expect(items(page, 'stroke')).toHaveCount(1)

    // Two fingers apart: larger, and no second stroke.
    const before = await boxOf(items(page, 'stroke'))
    await touch.drag(line([180, 340], [100, 340]), line([220, 340], [300, 340]))
    await expect(items(page, 'stroke')).toHaveCount(1)
    expect((await boxOf(items(page, 'stroke'))).width).toBeGreaterThan(before.width * 2)

    await canvas(page).getByLabel('Show everything').dispatchEvent('click')
    await tool(page, 'select').dispatchEvent('click')
    await stage(page).tap({ position: { x: 200, y: 640 } })
    await stage(page).tap({ position: { x: 200, y: 640 } })
    const field = canvas(page).getByRole('textbox')
    await expect(field).toBeFocused()
    // Large enough that the browser does not zoom the page in on it.
    expect(
      await field.evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
    ).toBeGreaterThanOrEqual(16)
    await page.keyboard.type('Compras')

    await page.getByTestId('sketch-done').dispatchEvent('click')
    await expect(canvas(page)).toBeHidden()
    await expect(block(page).locator('svg.sketch')).toContainText('Compras')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })

  test('keeps the colours behind a button and every control on screen', async ({ page }) => {
    await openApp(page)
    await createNote(page)
    await page.getByTestId('insert-bar').getByLabel('Drawing').tap()
    await expect(canvas(page).getByLabel('Red', { exact: true })).toBeHidden()
    await canvas(page).getByRole('button', { name: 'Color and thickness' }).tap()
    await canvas(page).getByLabel('Red', { exact: true }).tap()

    const { width, height } = page.viewportSize()!
    for (const button of await canvas(page).locator('button:visible').all()) {
      const box = await boxOf(button)
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(box.y + box.height).toBeLessThanOrEqual(height)
    }

    const touch = await fingers(page)
    await touch.drag(line([80, 300], [300, 380]))
    await expect(canvas(page).locator('.sketch-red[data-item="stroke"]')).toHaveCount(1)
    // Drawing puts the colours away.
    await expect(canvas(page).getByLabel('Red', { exact: true })).toBeHidden()
  })
})
