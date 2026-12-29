<script lang="ts">
  import { onMount } from 'svelte'
  import NotesShell from '$components/shell/NotesShell.svelte'
  import NavRail from '$components/shell/NavRail.svelte'
  import BottomBar from '$components/shell/BottomBar.svelte'
  import Skeleton from '$components/ui/Skeleton.svelte'
  import Toasts from '$components/Toasts.svelte'
  import Lazy from '$components/Lazy.svelte'
  import ContextMenu from '$components/ContextMenu.svelte'
  import { dialogs } from '$lib/stores/dialogs.svelte'
  import { lightbox } from '$lib/stores/lightbox.svelte'
  import { sketcher } from '$lib/stores/sketcher.svelte'
  import { confirm } from '$lib/stores/confirm.svelte'
  import { alerts } from '$lib/stores/alerts.svelte'
  import { notes } from '$lib/stores/notes.svelte'
  import { theme } from '$lib/stores/theme.svelte'
  import { SECTIONS } from '$lib/sections'
  import { ui } from '$lib/stores/ui.svelte'
  import { initUiSounds, uiSound } from '$lib/audio/ui-sounds'
  import {
    currentRoute,
    navigate,
    onRouteChange,
    replaceRoute,
    sectionOf,
    type Route,
  } from './routes/router'
  import { goTo, lastNotesRoute, openNote, openSettings, rememberNotes } from '$lib/nav'
  import { keepScroll } from '$lib/ui/keep-scroll'
  import { snapshot } from '$lib/db/repo/versions'
  import { purgeExpiredTrash } from '$lib/db/repo/notes'
  import * as notesRepo from '$lib/db/repo/notes'
  import { purgeOrphanAssets } from '$lib/db/repo/assets'
  import { requestPersistence } from '$lib/db/db'
  import { isTauri } from '$lib/platform/native'
  import { todayKey } from '$lib/db/repo/daily'
  import { t } from '$lib/i18n/index.svelte'
  import { FolderLockedError } from '$lib/crypto/keyring.svelte'

  let paletteOpen = $state(false)
  /** The reminder engine has loaded, so the ringing dialog can be mounted. */
  let remindersReady = $state(false)
  /** Non-null while a shared link is open, which replaces the whole shell. */
  let sharedPayload = $state<string | null>(null)
  /** Set while applying a route, so the reverse sync does not fight it. */
  let applyingRoute = false
  /** The first route is the app opening, not the user moving, so it stays silent. */
  let routed = false

  function applyRoute(route: Route) {
    applyingRoute = true
    if (route.kind !== 'share') sharedPayload = null
    const section = sectionOf(route)
    // A click on the nav already made its sound; this covers shortcuts and links.
    if (section && routed && section !== ui.section) uiSound.play('tab')
    if (section) ui.section = section
    switch (route.kind) {
      case 'notes':
        notes.setScope({ kind: 'folder', id: route.folderId })
        notes.select(route.noteId)
        break
      case 'trash':
        notes.setScope({ kind: 'trash' })
        notes.select(route.noteId)
        break
      case 'archive':
        notes.setScope({ kind: 'archive' })
        notes.select(route.noteId)
        break
      case 'tag':
        notes.setScope({ kind: 'tag', tag: route.tag })
        notes.select(route.noteId)
        break
      case 'smart':
        notes.setScope({ kind: 'smart', id: route.id })
        notes.select(route.noteId)
        break
      case 'search':
        notes.setScope({ kind: 'search', query: route.query })
        notes.select(route.noteId)
        break
      case 'timers':
        if (route.tab) ui.timersTab = route.tab
        break
      case 'settings':
        ui.section = 'settings'
        ui.settingsSection = route.section
        break
      case 'share':
        sharedPayload = route.payload
        break
    }
    applyingRoute = false
    routed = true
  }

  // First run: Home offers the tour rather than forcing it on anyone.
  alerts.register('tour', () =>
    theme.loaded && !theme.settings.tourDone && !ui.tourOpen
      ? [
          {
            id: 'tour',
            section: 'home',
            tone: 'info',
            icon: 'compass',
            title: t('tour.invite.title'),
            body: t('tour.invite.body'),
            action: { label: t('tour.invite.start'), run: () => (ui.tourOpen = true) },
            dismiss: () => theme.update({ tourDone: true }),
          },
        ]
      : [],
  )

  // Once, whatever it reads: an effect would start the app over when any of it changes.
  onMount(() => {
    const stopLive = notes.start()
    const stopViewport = ui.watchViewport()
    const stopRoute = onRouteChange(applyRoute)
    const stopSounds = initUiSounds(() => theme.settings.sounds)

    // Opening the app with no address shows the start section the user chose.
    // Settings are loaded first so that choice is known before the first route.
    void theme.load().then(() => {
      if (isTauri()) void import('$lib/platform/desktop.svelte').then(({ desktop }) => desktop.start())
      if (!location.hash && theme.settings.startSection === 'notes') replaceRoute(lastNotesRoute())
      applyRoute(currentRoute())
    })
    applyRoute(currentRoute())
    void requestPersistence()
    // Timers ring from any section, so their engine starts with the app - but
    // at idle, after the first paint, and from its own chunk.
    // The limit is for a window that starts in the tray, which is never idle.
    const idle = (fn: () => void) =>
      'requestIdleCallback' in window
        ? window.requestIdleCallback(fn, { timeout: 3000 })
        : setTimeout(fn, 800)
    idle(() => {
      void import('$lib/timers/store.svelte').then(({ timers }) => {
        timers.start()
        remindersReady = true
      })
      // Medication and habit reminders and alerts run from any section too.
      void import('$lib/meds/store.svelte').then(({ meds }) => meds.start())
      void import('$lib/habits/store.svelte').then(({ habits }) => habits.start())
    })
    void maybeRunScheduledBackup()
    // Native builds look for a newer release once a day (web builds are kept
    // current by the service worker). The module is tiny until it finds one.
    idle(() => void import('$lib/platform/updates.svelte').then(({ updates }) => updates.autoCheck()))
    void purgeExpiredTrash().then(async (count) => {
      if (count > 0) ui.toast(t('toast.trashPurged', { count }), 'info')
      // Images belonging to purged notes are only unreferenced once those notes
      // are actually gone, so this runs after the trash sweep.
      await purgeOrphanAssets()
    })

    return () => {
      stopLive()
      stopViewport()
      stopRoute()
      stopSounds()
    }
  })

  /**
   * Runs a scheduled disk backup on startup if one is due. Browsers give a web
   * app no background scheduler, so "daily" means "the first time you open it
   * on a new day" - which is the honest thing to promise.
   */
  async function maybeRunScheduledBackup() {
    // Imported dynamically: the backup layer pulls in the zip and vault codecs,
    // which have no business in the initial payload.
    const { loadBackupState, isDue, runBackup, ensurePermission } = await import('$lib/backup/fsaccess')
    const state = await loadBackupState()
    if (!isDue(state)) return
    if (!(await ensurePermission())) return
    const result = await runBackup()
    if (result.vaultSkipped) ui.toast(t('toast.backupNeedsPassphrase'), 'warn')
    else if (result.ok) ui.toast(t('toast.backupWritten'), 'ok')
  }

  async function openToday() {
    const note = await notes.openDaily(todayKey(), theme.settings.dailyNotes)
    // Straight to the note: a bare "notes" address would select nothing, and
    // leaving the fresh daily note unselected discards it as empty.
    openNote(note.id)
    if (ui.narrow) ui.showPane('note')
  }

  // A daily note the user opened but never wrote in is removed when they leave
  // it, so the app never accumulates empty dated files.
  $effect(() => {
    const selected = notes.selectedNoteId
    const previous = notes.openedDaily
    if (previous && previous !== selected) {
      notes.openedDaily = null
      void notes.discardEmptyDaily(previous)
    }
  })

  /**
   * Snapshot a note when the user leaves it. Closing a note is the moment its
   * text is most likely to matter later, and the repo declines to store
   * duplicates, so this is cheap.
   */
  let lastOpenNoteId: string | null = null

  $effect(() => {
    const selected = notes.selectedNoteId
    const previous = lastOpenNoteId
    lastOpenNoteId = selected
    if (!previous || previous === selected) return
    // Snapshot the committed text, not whatever was in the database before the
    // last keystroke landed.
    void notes.flushPending().then(async () => {
      const note = await notesRepo.getNote(previous)
      if (note) await snapshot(note)
    })
  })

  // Keep the address bar in step with the selection, so a reload or a bookmark
  // reopens exactly where the user left off.
  $effect(() => {
    const scope = notes.scope
    const noteId = notes.selectedNoteId
    // Only while the notes are on screen: elsewhere this would drag the
    // address back to a notes route and throw the user out of their section.
    if (applyingRoute || sharedPayload || ui.section !== 'notes') return
    const route: Route =
      scope.kind === 'folder' ? { kind: 'notes', folderId: scope.id, noteId } : { ...scope, noteId }
    rememberNotes(route)
    // Moving around the notes rewrites one history entry; arriving from another
    // section adds one, so Back leads there again.
    if (sectionOf(currentRoute()) === 'notes') replaceRoute(route)
    else navigate(route)
  })

  /** Nothing may be lost on tab switch, navigation away or app close. */
  function flushAll() {
    // Fire-and-forget by necessity: an unload handler cannot await an IndexedDB
    // transaction. `visibilitychange` fires first and is the one that reliably
    // completes, which is why all three are wired up.
    void notes.flushPending()
    theme.flush()
  }

  function onKeydown(event: KeyboardEvent) {
    const meta = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()

    if (meta && key === 'k') {
      event.preventDefault()
      paletteOpen = !paletteOpen
      return
    }
    if (meta && key === 'n' && !event.shiftKey) {
      event.preventDefault()
      void newNote()
      return
    }
    if (meta && key === ',') {
      event.preventDefault()
      openSettings()
      return
    }
    if (meta && key === '\\') {
      event.preventDefault()
      theme.update({ sidebarCollapsed: !theme.settings.sidebarCollapsed })
      return
    }
    if (meta && event.shiftKey && key === 'f') {
      // Only where it means something; anywhere else the browser keeps the keys.
      if (ui.section !== 'notes' || ui.narrow || !notes.activeNote) return
      event.preventDefault()
      ui.focusMode = !ui.focusMode
      return
    }
    if (meta && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key)) {
      const entry = SECTIONS[Number(event.key) - 1]
      if (entry) {
        event.preventDefault()
        goTo(entry.id)
      }
      return
    }
    if (meta && event.shiftKey && key === 'd') {
      event.preventDefault()
      void openToday()
      return
    }
    if (meta && event.shiftKey && event.code === 'Space') {
      event.preventDefault()
      void notes.openScratchpad().then((note) => {
        notes.select(note.id)
        if (ui.narrow) ui.showPane('note')
      })
      return
    }
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (paletteOpen) paletteOpen = false
    // Escape belongs to whatever is open on top first.
    else if (ui.focusMode && ui.section === 'notes' && !document.querySelector(OVERLAYS))
      ui.focusMode = false
  }

  const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"]'

  /** New notes always land in the notes section, wherever they were started from. */
  async function newNote() {
    await notes.newNote()
    if (ui.narrow) ui.showPane('note')
  }
</script>

<svelte:window
  onkeydown={onKeydown}
  onbeforeunload={flushAll}
  onpagehide={flushAll}
  onvisibilitychange={() => {
    if (document.visibilityState === 'hidden') flushAll()
  }}
  onunhandledrejection={(event) => {
    // A locked folder refusing a new or moved note is an expected outcome of
    // many different buttons; one handler turns it into a message for all.
    if (event.reason instanceof FolderLockedError) {
      event.preventDefault()
      ui.toast(t('toast.folderLocked'), 'warn')
    } else if (/QuotaExceeded|DataClone/.test(`${event.reason?.name} ${event.reason?.inner?.name}`)) {
      // The database turned a write down. What is on screen is not stored, and
      // nobody would find out until it was gone.
      ui.toast(t('toast.notSaved'), 'warn')
    }
  }}
/>

{#if sharedPayload}
  <!-- Reading a shared link is a rare path, so its decoder is fetched on demand. -->
  <Lazy load={() => import('$components/SharedNote.svelte')} props={{ payload: sharedPayload }} />
{:else}
  <div class="app" class:app--narrow={ui.narrow} data-testid="app-shell">
    {#if !ui.narrow}
      <NavRail onsearch={() => (paletteOpen = true)} />
    {/if}

    <main class="content">
      <!-- The notes stay mounted while other sections are open, so the editor
           keeps its cursor, scroll and undo history across a trip to Home. -->
      <div class="section" class:section--hidden={ui.section !== 'notes'} inert={ui.section !== 'notes'}>
        <NotesShell onopenpalette={() => (paletteOpen = true)} />
      </div>

      {#key ui.section}
        {#if ui.section !== 'notes'}
          <div class="section section--scroll" use:keepScroll={ui.section}>
            {#if ui.section === 'home'}
              <Lazy
                load={() => import('$components/sections/Home.svelte')}
                props={{
                  onnewnote: () => void newNote(),
                  ontoday: () => void openToday(),
                  onsearch: () => (paletteOpen = true),
                }}
              >
                {#snippet fallback()}<Skeleton rows={6} />{/snippet}
              </Lazy>
            {:else if ui.section === 'timers'}
              <Lazy load={() => import('$components/sections/Timers.svelte')}>
                {#snippet fallback()}<Skeleton rows={6} />{/snippet}
              </Lazy>
            {:else if ui.section === 'habits'}
              <Lazy load={() => import('$components/sections/Habits.svelte')}>
                {#snippet fallback()}<Skeleton rows={6} />{/snippet}
              </Lazy>
            {:else if ui.section === 'meds'}
              <Lazy load={() => import('$components/sections/Meds.svelte')}>
                {#snippet fallback()}<Skeleton rows={6} />{/snippet}
              </Lazy>
            {:else if ui.section === 'vault'}
              <Lazy load={() => import('$components/sections/Vault.svelte')}>
                {#snippet fallback()}<Skeleton rows={6} />{/snippet}
              </Lazy>
            {:else if ui.section === 'settings'}
              <Lazy load={() => import('$components/settings/SettingsPage.svelte')}>
                {#snippet fallback()}<Skeleton rows={6} />{/snippet}
              </Lazy>
            {/if}
          </div>
        {/if}
      {/key}
    </main>

    {#if ui.narrow && !(ui.section === 'notes' && ui.pane === 'note')}
      <BottomBar />
    {/if}
  </div>
{/if}

{#if paletteOpen}
  <Lazy
    load={() => import('$components/Palette.svelte')}
    props={{
      onclose: () => (paletteOpen = false),
      onsettings: () => openSettings(),
      ondaily: () => void openToday(),
    }}
  />
{/if}

{#if dialogs.current?.kind === 'folderStyle' || dialogs.current?.kind === 'folderLock'}
  {@const kind = dialogs.current.kind}
  {@const folder = notes.folders.find((f) => f.id === dialogs.current?.id)}
  {#if folder}
    <Lazy
      load={() =>
        kind === 'folderStyle'
          ? import('$components/FolderStyle.svelte')
          : import('$components/FolderLock.svelte')}
      props={{ folder, onclose: () => dialogs.close() }}
    />
  {/if}
{/if}

{#if remindersReady}
  <!-- Rings over any section; loaded once the reminder engine is up. -->
  <Lazy load={() => import('$components/timers/RingingDialog.svelte')} />
{/if}

<Lazy load={() => import('$components/UpdateBanner.svelte')} />

{#if ui.tourOpen}
  <Lazy load={() => import('$components/Tour.svelte')} />
{/if}

{#if confirm.current}
  <Lazy load={() => import('$components/ui/ConfirmDialog.svelte')} />
{/if}

<ContextMenu />
{#if lightbox.open}
  <Lazy load={() => import('$components/Lightbox.svelte')} />
{/if}
{#if sketcher.open}
  <Lazy
    load={() =>
      import('$components/SketchEditor.svelte').catch((error: unknown) => {
        // Not there (offline on a stale deploy): open to nothing, it could not be tried again.
        sketcher.close()
        throw error
      })}
  />
{/if}
<Toasts />

<style>
  .app {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    height: 100dvh;
    overflow: hidden;
  }

  .app--narrow {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto;
  }

  .content {
    position: relative;
    min-width: 0;
    min-height: 0;
  }

  .section {
    position: absolute;
    inset: 0;
  }

  .section--hidden {
    visibility: hidden;
  }

  .section--scroll {
    overflow-y: auto;
    background: var(--bg);
  }
</style>
