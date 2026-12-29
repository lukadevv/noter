/**
 * Service worker registration.
 *
 * Updates are offered rather than applied silently: swapping the running app
 * out from under someone mid-edit is exactly the moment to not be clever. The
 * offer is the same corner banner the native builds use.
 *
 * Written by hand rather than taken from vite-plugin-pwa: its version only
 * reloads a page that was already under the previous worker when it opened. On
 * a first visit, or after Ctrl+F5, "Reload" swapped the worker and left the old
 * page on screen, without the files it had yet to load.
 */
import { isNative } from '$lib/platform/native'
import { notes } from '$lib/stores/notes.svelte'

/** Coming back to the tab looks for a new version at most this often. */
const CHECK_EVERY = 3_600_000
/**
 * How long the new worker gets to take over. It is normally instant, but the
 * browser holds it back for as long as the old one has something in hand.
 */
const TAKEOVER_LIMIT = 2_000

export function registerServiceWorker(): void {
  if (import.meta.env.DEV) return
  // The native shells already carry the whole app on disk. A service worker
  // there would only add a second, staler copy that outlives the installer.
  if (isNative() || !('serviceWorker' in navigator)) return

  const container = navigator.serviceWorker
  let controller = container.controller
  let accepted = false

  container.addEventListener('controllerchange', () => {
    // A page that had no worker is being given its first, or was opened with
    // Ctrl+F5. One that had another is now an old page over new files: someone
    // accepted the update, here or in another tab.
    const replaced = controller !== null
    controller = container.controller
    if (accepted || replaced) void reload()
  })

  async function register(): Promise<void> {
    const registration = await container.register('/sw.js', { scope: '/' })

    const offer = () =>
      void import('$lib/platform/updates.svelte').then(({ updates }) =>
        updates.offerWebReload(() => {
          accepted = true
          // Already in charge when no page was holding it back.
          if (!registration.waiting) return void reload()
          registration.waiting.postMessage({ type: 'SKIP_WAITING' })
          setTimeout(() => void goAround(registration), TAKEOVER_LIMIT)
        }),
      )

    const follow = (worker: ServiceWorker | null) => {
      // With nothing active before it, this is the first install.
      if (!worker || !registration.active) return
      const onStateChange = async () => {
        worker.removeEventListener('statechange', onStateChange)
        if (worker.state === 'redundant') return
        // With no worker, the page came from the network and may be this version already.
        if (container.controller || (await outdated())) offer()
      }
      worker.addEventListener('statechange', onStateChange)
    }

    follow(registration.installing)
    registration.addEventListener('updatefound', () => follow(registration.installing))

    // Another tab may have accepted the update while this one was opening.
    const waiting = registration.waiting && container.controller
    if (waiting || (registration.active && (await outdated()))) offer()

    // The browser only looks when a page opens, and this one can stay open for days.
    let checked = Date.now()
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - checked < CHECK_EVERY) return
      checked = Date.now()
      registration.update().catch(() => undefined)
    })
  }

  // Installing downloads the whole app, which should not compete with opening it.
  const start = () => void register().catch(() => undefined)
  if (document.readyState === 'complete') start()
  else window.addEventListener('load', start, { once: true })
}

/** Whether reloading would bring another version than the one on screen. */
async function outdated(): Promise<boolean> {
  const entry = document.querySelector('script[type="module"][src^="/"]')?.getAttribute('src')
  if (!entry) return false
  try {
    const response = await fetch('/')
    return response.ok && !(await response.text()).includes(entry)
  } catch {
    return false
  }
}

/**
 * Loads the new version from the network, past a worker that will not let go.
 * Just reloading would open the old page, whose files go away the moment the
 * new worker gets its turn. It registers again by itself once it opens.
 */
async function goAround(registration: ServiceWorkerRegistration): Promise<void> {
  try {
    // Not a GET, which the worker would answer from its copy.
    if (!(await fetch('/', { method: 'HEAD', cache: 'no-store' })).ok) return
  } catch {
    // Offline: the page follows when the new worker takes over.
    return
  }
  await reload(() => registration.unregister())
}

let reloading = false

async function reload(before?: () => Promise<unknown>): Promise<void> {
  if (reloading) return
  reloading = true
  try {
    await notes.flushPending()
    await before?.()
    location.reload()
  } catch {
    // The app says on screen that it could not save. Reloading would lose it.
    reloading = false
  }
}
