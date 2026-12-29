import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { APP_READY, createNote, notePersisted } from './helpers'

/**
 * New versions. The website is served from here rather than by the preview
 * server, because these tests need it to change under a page that is open:
 * `deploy()` puts out the same app under new file names, and the old files are
 * gone, as after a real one.
 */
const DIST = join(import.meta.dirname, '..', process.env.E2E_DIST ?? 'dist')
const TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
}

let server: Server
let url = ''
let build = 1
const deploy = () => (build += 1)

test.skip(process.env.E2E_DEV === '1', 'requires the production build')

test.beforeEach(async () => {
  build = 1
  server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    const name = path === '/' ? '/index.html' : path
    const folder = `/assets-${build}/`
    const file = join(DIST, name.replace(folder, '/assets/'))
    if (name.startsWith('/assets/') || !existsSync(file)) return response.writeHead(404).end()

    const type = TYPES[extname(name)] ?? 'application/octet-stream'
    let body: string | Buffer = readFileSync(file)
    if (/html|javascript|css/.test(type)) body = body.toString().replaceAll('assets/', folder.slice(1))
    if (name === '/index.html')
      body = body.toString().replace('<head>', `<head><meta name="build" content="${build}">`)
    if (name === '/sw.js') {
      body = body
        .toString()
        .replace(/"revision":"[^"]*","url":"index\.html"/, (entry) =>
          entry.replace('"revision":"', `$&${build}-`),
        )
      // Lets a test keep the worker busy.
      body += `;addEventListener('message', (e) => {
        if (e.data?.busy) e.waitUntil(new Promise((done) => setTimeout(done, e.data.busy)))
      })`
    }
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
    response.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  url = `http://localhost:${(server.address() as AddressInfo).port}/#/notes`
})

test.afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

const banner = (page: Page) => page.getByTestId('update-banner')
const expectBuild = (page: Page, expected: number) =>
  expect(page.locator('meta[name=build]')).toHaveAttribute('content', String(expected))

/** A first visit: the page opened before there was a service worker. */
async function visit(page: Page): Promise<void> {
  await page.goto(url)
  await page.waitForSelector(APP_READY)
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
}

/** The page as it is from the second visit on: served by the worker. */
async function visitAgain(page: Page): Promise<void> {
  await page.reload()
  await page.waitForSelector(APP_READY)
}

async function openAbout(page: Page): Promise<void> {
  await page.keyboard.press('Control+,')
  await page.getByTestId('settings-section-about').click()
  await expect(page.getByTestId('check-updates')).toBeVisible()
}

async function checkByHand(page: Page): Promise<void> {
  if (!(await page.getByTestId('settings-dialog').isVisible())) await openAbout(page)
  await page.getByTestId('check-updates').click()
}

test.describe('a new version of the website', () => {
  test('is offered when the app opens, and reloads into it', async ({ page }) => {
    await visit(page)
    await visitAgain(page)
    deploy()
    await visitAgain(page)

    await expect(banner(page)).toBeVisible()
    await expectBuild(page, 1)
    await page.getByTestId('update-apply').click()
    await expectBuild(page, 2)
    await expect(banner(page)).toBeHidden()
  })

  test('reloads on a first visit too', async ({ page }) => {
    await visit(page)
    deploy()
    await checkByHand(page)

    await expect(banner(page)).toBeVisible()
    await page.getByTestId('update-apply').click()
    await expectBuild(page, 2)
  })

  test('is found from a page opened with Ctrl+F5', async ({ page, context }) => {
    await visit(page)
    const devtools = await context.newCDPSession(page)
    await devtools.send('Page.reload', { ignoreCache: true })
    await page.waitForSelector(APP_READY)
    await page.waitForLoadState('load')
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull()
    // With no worker behind the page, its files are gone once there is another build.
    await openAbout(page)
    deploy()
    await checkByHand(page)

    // It has already taken over, but nobody is taken off the page unasked.
    await expect(banner(page)).toBeVisible()
    await expectBuild(page, 1)
    await page.getByTestId('update-apply').click()
    await expectBuild(page, 2)
  })

  test('is not offered to a page that already has it', async ({ page, context }) => {
    await visit(page)
    deploy()
    const devtools = await context.newCDPSession(page)
    await devtools.send('Page.reload', { ignoreCache: true })
    await expectBuild(page, 2)
    await page.waitForSelector(APP_READY)
    await checkByHand(page)
    await expect(page.getByTestId('update-status')).toHaveText('You have the latest version.')
    await expect(banner(page)).toBeHidden()
  })

  test('gets there, in every tab, when the old version is slow to let go', async ({ page, context }) => {
    await visit(page)
    const other = await context.newPage()
    await other.goto(url)
    await other.waitForSelector(APP_READY)
    deploy()
    await checkByHand(page)
    await expect(banner(page)).toBeVisible()

    await page.evaluate(() => navigator.serviceWorker.controller!.postMessage({ busy: 6000 }))
    await page.getByTestId('update-apply').click()
    await expectBuild(page, 2)
    await page.waitForSelector(APP_READY)
    await expectBuild(other, 2)
    await other.waitForSelector(APP_READY)
  })

  test('says so when there is none', async ({ page }) => {
    await visit(page)
    await checkByHand(page)
    await expect(page.getByTestId('update-status')).toHaveText('You have the latest version.')
    await expect(banner(page)).toBeHidden()
  })

  test('comes back after "Later" when looked for by hand', async ({ page }) => {
    await visit(page)
    deploy()
    await checkByHand(page)
    await banner(page).getByRole('button', { name: 'Later' }).click()
    await expect(banner(page)).toBeHidden()

    await checkByHand(page)
    await expect(banner(page)).toBeVisible()
    await expect(page.getByTestId('update-status')).toHaveText('A new version of Noter is ready')
    await expect(page.getByTestId('check-updates')).toBeEnabled()
  })

  test('is noticed on coming back to a tab left open', async ({ page }) => {
    await page.clock.install()
    // A first visit, which the browser does not follow with a check of its own.
    await visit(page)
    deploy()

    const comeBack = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await comeBack()
    await page.clock.runFor(1000)
    await expect(banner(page)).toBeHidden()

    await page.clock.fastForward('01:00:01')
    await comeBack()
    await expect(banner(page)).toBeVisible()
  })

  test('reaches every tab once one accepts it', async ({ page, context }) => {
    await visit(page)
    const other = await context.newPage()
    await other.goto(url)
    await other.waitForSelector(APP_READY)
    deploy()
    await checkByHand(page)
    await expect(banner(other)).toBeVisible()

    await page.getByTestId('update-apply').click()
    await expectBuild(page, 2)
    await expectBuild(other, 2)
  })

  test('keeps what was typed a moment before reloading', async ({ page }) => {
    await visit(page)
    deploy()
    await checkByHand(page)
    await expect(banner(page)).toBeVisible()
    await page.keyboard.press('Escape')

    await createNote(page)
    await page.keyboard.type('Typed just before the update')
    await page.getByTestId('update-apply').click()
    await expectBuild(page, 2)
    expect(await notePersisted(page, 'Typed just before the update')).toBe(true)
  })
})

/** Stands in for the native shells, whose web half is this same build. */
const RELEASE = 'https://github.com/lukadevv/noter/releases/tag/v99.0.0'
const APK = 'https://github.com/lukadevv/noter/releases/download/v99.0.0/noter-99.0.0.apk'

async function openNative(page: Page, kind: 'installer' | 'store' | 'android'): Promise<void> {
  await page.route('https://api.github.com/**', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        tag_name: 'v99.0.0',
        html_url: RELEASE,
        assets: [{ name: 'noter-99.0.0.apk', browser_download_url: APK }],
      },
    }),
  )
  await page.addInitScript((kind) => {
    const opened: string[] = []
    if (kind === 'android') {
      Object.assign(window, {
        opened,
        Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} },
        open: (url: string) => void opened.push(url),
      })
      return
    }
    Object.assign(window, {
      opened,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1,
        unregisterCallback: () => undefined,
        invoke: async (command: string, args?: { url?: string }) => {
          if (command === 'install_kind') return kind
          if (command === 'open_release_page') opened.push(args?.url ?? '')
          // As in every release so far: there is no signing key, so no latest.json.
          if (command === 'plugin:updater|check') throw new Error('404')
          return null
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
    })
  }, kind)
  await page.goto(url)
  await page.waitForSelector(APP_READY)
}

const opened = (page: Page) => page.evaluate(() => (window as unknown as { opened: string[] }).opened)

test.describe('a new version of the installed apps', () => {
  test('from an installer, is offered as a download', async ({ page }) => {
    await openNative(page, 'installer')
    await expect(banner(page)).toContainText('99.0.0')
    await page.getByTestId('update-apply').click()
    await expect.poll(() => opened(page)).toEqual([RELEASE])
  })

  test('stays away once skipped, unless looked for by hand', async ({ page }) => {
    await openNative(page, 'installer')
    await banner(page).getByRole('button', { name: 'Skip this version' }).click()
    await expect(banner(page)).toBeHidden()

    await checkByHand(page)
    await expect(banner(page)).toBeVisible()
    await page.getByTestId('update-apply').click()
    await expect.poll(() => opened(page)).toEqual([RELEASE])
  })

  test('on Android, leads to the new package', async ({ page }) => {
    await openNative(page, 'android')
    await page.getByTestId('update-apply').click()
    await expect.poll(() => opened(page)).toEqual([APK])
  })

  test('from the Microsoft Store, is left to the Store', async ({ page }) => {
    await openNative(page, 'store')
    await openAbout(page)
    await expect(page.getByTestId('update-status')).toHaveText(
      'The Microsoft Store keeps this copy up to date.',
    )
    await expect(page.getByTestId('check-updates')).toBeDisabled()
    await expect(banner(page)).toBeHidden()
  })
})
