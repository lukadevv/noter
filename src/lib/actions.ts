import { notes } from '$lib/stores/notes.svelte'
import { theme } from '$lib/stores/theme.svelte'
import { ui } from '$lib/stores/ui.svelte'
import { PRESETS } from '$lib/theme/presets'
import { emptyTrash, derivedTitle } from '$lib/db/repo/notes'
import { pickImages } from '$lib/images/insert'
import { todayKey } from '$lib/db/repo/daily'
import { addDays } from '$lib/utils/dates'
import { goTo } from '$lib/nav'
import { trashWithUndo } from '$lib/menus/note'
import { navigate } from '../routes/router'
import { vaultStatus } from '$lib/secrets/status.svelte'
import { t } from '$lib/i18n/index.svelte'

export interface Action {
  id: string
  label: string
  /** Secondary text: a shortcut, or a note of what the action will do. */
  hint?: string
  icon?: string
  group: 'Create' | 'Note' | 'Go' | 'View' | 'Appearance' | 'App'
  /** Hidden when this returns false, so the palette never offers a no-op. */
  available?: () => boolean
  run: () => void | Promise<void>
}

/**
 * The single registry of things the app can do.
 *
 * The command palette, the keyboard shortcuts and the menus all read from here,
 * so an action can never exist in one surface and be missing from another.
 */
export function buildActions(open: { settings: () => void; daily: () => void }): Action[] {
  const current = () => notes.activeNote
  /** The open note, unless it is in the trash, where nothing about it changes. */
  const live = () => (notes.activeNote?.deletedAt === 0 ? notes.activeNote : null)

  const actions: Action[] = [
    {
      id: 'note.new',
      label: t('actions.newNote'),
      hint: 'Mod+N',
      icon: 'plus',
      group: 'Create',
      run: () => void notes.newNote(),
    },
    {
      id: 'folder.new',
      label: t('actions.newFolder'),
      icon: 'folder-plus',
      group: 'Create',
      run: () => void notes.newFolder(),
    },
    {
      id: 'daily.today',
      label: t('actions.openToday'),
      hint: 'Mod+Shift+D',
      icon: 'calendar',
      group: 'Create',
      run: () => open.daily(),
    },
    {
      id: 'scratchpad.open',
      label: t('actions.openScratchpad'),
      hint: 'Mod+Shift+Space',
      icon: 'lightbulb',
      group: 'Create',
      run: async () => {
        const note = await notes.openScratchpad()
        notes.select(note.id)
        if (ui.narrow) ui.showPane('note')
      },
    },
    {
      id: 'images.add',
      label: t('actions.addImages'),
      icon: 'image',
      group: 'Note',
      available: () => live() !== null && live()!.editLock !== 1,
      run: async () => {
        const id = live()?.id
        if (!id) return
        const snippets = await pickImages()
        if (snippets.length > 0 && !(await notes.appendTo(id, snippets))) {
          ui.toast(t('toast.folderLocked'), 'warn')
        }
      },
    },
    {
      id: 'note.pin',
      label: t('actions.togglePin'),
      icon: 'pin',
      group: 'Note',
      available: () => live() !== null,
      run: () => {
        const note = current()
        if (note) void notes.togglePin(note.id)
      },
    },
    {
      id: 'note.archive',
      label: t('actions.archive'),
      icon: 'archive',
      group: 'Note',
      available: () => current() !== null && current()!.archivedAt === 0,
      run: () => {
        const note = current()
        if (note) void notes.setArchived(note.id, true)
      },
    },
    {
      id: 'note.template',
      label: t('actions.asTemplate'),
      icon: 'copy',
      group: 'Note',
      available: () => live() !== null,
      run: () => {
        const note = current()
        if (!note) return
        void notes.toggleTemplate(note.id)
        ui.toast(t(note.template ? 'toast.templateRemoved' : 'toast.templateSaved'), 'ok')
      },
    },
    {
      id: 'note.trash',
      label: t('actions.trash'),
      icon: 'trash',
      group: 'Note',
      available: () => current() !== null && current()!.deletedAt === 0,
      run: () => {
        const note = current()
        if (note) void trashWithUndo(note.id)
      },
    },
    {
      id: 'note.focus',
      label: t(ui.focusMode ? 'note.exitFocus' : 'note.focus'),
      hint: 'Mod+Shift+F',
      icon: ui.focusMode ? 'minimize-2' : 'maximize-2',
      group: 'View',
      available: () => !ui.narrow && current() !== null,
      run: () => {
        ui.section = 'notes'
        ui.focusMode = !ui.focusMode
      },
    },
    {
      id: 'go.all',
      label: t('actions.goAll'),
      icon: 'file-text',
      group: 'Go',
      run: () => notes.browse({ kind: 'folder', id: null }),
    },
    {
      id: 'go.archive',
      label: t('actions.goArchive'),
      icon: 'archive',
      group: 'Go',
      run: () => notes.browse({ kind: 'archive' }),
    },
    {
      id: 'go.trash',
      label: t('actions.goTrash'),
      icon: 'trash',
      group: 'Go',
      run: () => notes.browse({ kind: 'trash' }),
    },
    {
      id: 'trash.empty',
      label: t('actions.emptyTrash'),
      icon: 'trash',
      group: 'App',
      available: () => notes.trashed.length > 0,
      run: async () => {
        const removed = await emptyTrash()
        ui.toast(t('toast.notesDeleted', { count: removed }), 'warn')
      },
    },
    {
      id: 'settings.open',
      label: t('actions.openSettings'),
      hint: 'Mod+,',
      icon: 'settings',
      group: 'App',
      run: () => open.settings(),
    },
    {
      id: 'appearance.toggle',
      label: t('actions.toggleTheme'),
      icon: 'lightbulb',
      group: 'Appearance',
      run: () => theme.applyThemeId(theme.settings.themeId === 'dark' ? 'light' : 'dark'),
    },
  ]

  actions.push(
    {
      id: 'go.home',
      label: t('actions.goHome'),
      icon: 'house',
      hint: 'Mod+1',
      group: 'Go',
      run: () => goTo('home'),
    },
    {
      id: 'go.timers',
      label: t('actions.goTimers'),
      icon: 'timer',
      hint: 'Mod+3',
      group: 'Go',
      run: () => goTo('timers'),
    },
    {
      id: 'go.habits',
      label: t('actions.goHabits'),
      icon: 'target',
      hint: 'Mod+4',
      group: 'Go',
      run: () => goTo('habits'),
    },
    {
      id: 'timers.focus',
      label: t('actions.startFocus'),
      icon: 'target',
      group: 'Create',
      run: async () => {
        const { timers } = await import('$lib/timers/store.svelte')
        timers.start()
        if (!timers.pomodoro) await timers.startPomodoro()
        navigate({ kind: 'timers', tab: 'pomodoro' })
      },
    },
    {
      id: 'timers.stopwatch',
      label: t('actions.openStopwatch'),
      icon: 'timer',
      group: 'Go',
      run: () => navigate({ kind: 'timers', tab: 'stopwatch' }),
    },
    {
      id: 'app.tour',
      label: t('actions.tour'),
      icon: 'compass',
      group: 'App',
      run: () => {
        ui.tourOpen = true
      },
    },
    {
      id: 'go.meds',
      label: t('actions.goMeds'),
      icon: 'pill',
      hint: 'Mod+5',
      group: 'Go',
      run: () => goTo('meds'),
    },
    {
      id: 'go.vault',
      label: t('actions.goVault'),
      icon: 'shield',
      hint: 'Mod+6',
      group: 'Go',
      run: () => goTo('vault'),
    },
    {
      id: 'vault.lock',
      label: t('actions.lockVault'),
      icon: 'lock-keyhole',
      group: 'App',
      available: () => vaultStatus.unlocked,
      run: () => void import('$lib/secrets/store.svelte').then(({ secrets }) => secrets.lock()),
    },
    {
      id: 'note.lock',
      label: t('actions.toggleLock'),
      icon: 'lock-keyhole',
      hint: 'Mod+Shift+L',
      group: 'Note',
      available: () => current() !== null && !current()!.deletedAt,
      run: () => {
        const note = current()
        if (note) void notes.setEditLock(note.id, note.editLock !== 1)
      },
    },
  )

  for (const preset of PRESETS) {
    actions.push({
      id: `theme.${preset.id}`,
      label: t('actions.themeNamed', { name: preset.name }),
      icon: 'lightbulb',
      group: 'Appearance',
      available: () => theme.settings.themeId !== preset.id,
      run: () => theme.applyThemeId(preset.id),
    })
  }

  for (const template of notes.templates) {
    actions.push({
      id: `template.${template.id}`,
      label: t('actions.fromTemplate', { title: derivedTitle(template) }),
      icon: 'copy',
      group: 'Create',
      run: () => void notes.newFromTemplate(template.id),
    })
  }

  {
    actions.push(
      {
        id: 'daily.yesterday',
        label: t('actions.openYesterday'),
        icon: 'calendar',
        group: 'Create',
        run: () => void notes.openDaily(addDays(todayKey(), -1), theme.settings.dailyNotes),
      },
      {
        id: 'daily.tomorrow',
        label: t('actions.openTomorrow'),
        icon: 'calendar',
        group: 'Create',
        run: () => void notes.openDaily(addDays(todayKey(), 1), theme.settings.dailyNotes),
      },
    )
  }

  return actions.filter((action) => action.available?.() ?? true)
}
