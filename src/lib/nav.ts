/**
 * Moving between the app's areas.
 *
 * Every section has a URL, so navigation is just a hash change and the router
 * in App.svelte does the rest. Browser Back therefore works between sections,
 * and a reload lands where you were.
 */
import { ui } from '$lib/stores/ui.svelte'
import {
  ALL_NOTES,
  formatRoute,
  navigate,
  parseHash,
  sectionOf,
  type Route,
  type Section,
} from '../routes/router'

/** Where to return when the settings page closes. */
let beforeSettings: string | null = null

/**
 * The list and note last on screen, kept per device: which note is open on this
 * computer says nothing about another, so it stays out of settings and backups.
 */
const LAST_NOTES_KEY = 'noter.notes'
let lastNotes: Route | null = null

/** Called as the list or the open note change, so Notes can be left and come back to. */
export function rememberNotes(route: Route): void {
  lastNotes = route
  // What was searched for is not written down; coming back to it while the app
  // stays open works all the same.
  if (route.kind === 'search') return
  try {
    localStorage.setItem(LAST_NOTES_KEY, formatRoute(route))
  } catch {
    // Storage can be off or full. The place is then remembered until the app closes.
  }
}

/** Where Notes was left: this session, or the last one. */
export function lastNotesRoute(): Route {
  if (lastNotes) return lastNotes
  try {
    const route = parseHash(localStorage.getItem(LAST_NOTES_KEY) ?? '')
    if (sectionOf(route) === 'notes') return route
  } catch {
    // Unreadable or damaged: start from the whole list.
  }
  return ALL_NOTES
}

export function goTo(section: Section): void {
  // Already there: going again would only lose the place within it.
  if (section === ui.section) return
  if (section === 'notes') navigate(lastNotesRoute())
  else navigate({ kind: section })
}

/** Shows one note, in the notes section, under "All notes". */
export function openNote(noteId: string): void {
  navigate({ kind: 'notes', folderId: null, noteId })
}

/** Shows the whole list with nothing open, whatever Notes was left on. */
export function openAllNotes(): void {
  navigate(ALL_NOTES)
  if (ui.narrow) ui.showPane('list')
}

export function openSettings(section: string | null = null): void {
  if (!location.hash.startsWith('#/settings')) beforeSettings = location.hash || '#/'
  // Phones start at the list of sections; wide layouts return to the last one open.
  navigate({ kind: 'settings', section: section ?? (ui.narrow ? null : ui.settingsSection) })
}

export function closeSettings(): void {
  const target = beforeSettings ?? formatRoute({ kind: 'home' })
  beforeSettings = null
  location.hash = target
}
