import type { MenuItem } from '$lib/ui-types'
import { notes } from '$lib/stores/notes.svelte'
import { ui } from '$lib/stores/ui.svelte'
import { dialogs } from '$lib/stores/dialogs.svelte'
import { keyring } from '$lib/crypto/keyring.svelte'
import { confirm } from '$lib/stores/confirm.svelte'
import { deletionOutcome, nudgeFolder } from '$lib/db/repo/folders'
import { t } from '$lib/i18n/index.svelte'

/** Keyboard and menu reordering, one slot at a time, keeping focus on the row. */
export async function nudge(id: string, direction: -1 | 1): Promise<void> {
  const moved = await nudgeFolder(id, direction)
  if (!moved) return
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(`[data-folder-id="${id}"] .label`)?.focus()
  })
}

/**
 * Everything you can do to a folder. The "…" button and a right-click on the
 * row open this same list, so neither can drift from the other.
 */
export function folderMenuItems(id: string): MenuItem[] {
  const folder = notes.folders.find((f) => f.id === id)
  if (!folder) return []
  // A folder inside an encrypted one is protected by it, and locks with it.
  const protectedFolder = keyring.isProtected(id)
  const locked = protectedFolder && !keyring.isUnlocked(id)

  return [
    {
      id: 'new-note',
      label: t('sidebar.newNoteHere'),
      icon: 'plus',
      run: () => {
        notes.setScope({ kind: 'folder', id })
        void notes.newNote()
      },
    },
    {
      id: 'new-subfolder',
      label: t('sidebar.newSubfolder'),
      icon: 'folder-plus',
      run: () => void notes.newFolder(id),
    },
    { id: 'rename', label: t('sidebar.rename'), icon: 'pencil', run: () => notes.renameInTree(id) },
    {
      id: 'appearance',
      label: t('sidebar.appearance'),
      icon: 'palette',
      separatorBefore: true,
      run: () => dialogs.open('folderStyle', id),
    },
    {
      id: 'encryption',
      label: t(protectedFolder ? 'sidebar.encryption' : 'sidebar.encryptFolder'),
      icon: 'lock',
      run: () => dialogs.open('folderLock', id),
    },
    ...(protectedFolder && !locked
      ? [{ id: 'lock-now', label: t('lock.lockNow'), icon: 'lock', run: () => keyring.lock(id) }]
      : []),
    // Reordering by menu as well as by drag: dragging is unavailable on touch
    // and awkward for anyone who finds fine pointer work hard.
    {
      id: 'move-up',
      label: t('sidebar.moveUp'),
      icon: 'arrow-up',
      separatorBefore: true,
      shortcut: 'Alt+↑',
      run: () => void nudge(id, -1),
    },
    {
      id: 'move-down',
      label: t('sidebar.moveDown'),
      icon: 'arrow-down',
      shortcut: 'Alt+↓',
      run: () => void nudge(id, 1),
    },
    ...(notes.folders.some((f) => f.parentId === id)
      ? [
          {
            id: 'collapse',
            label: t(folder.collapsed ? 'sidebar.expand' : 'sidebar.collapse'),
            icon: folder.collapsed ? 'chevron-down' : 'chevron-up',
            run: () => void notes.toggleCollapsed(id),
          },
        ]
      : []),
    {
      id: 'delete',
      label: t('sidebar.deleteFolder'),
      icon: 'trash',
      danger: true,
      separatorBefore: true,
      run: () => void deleteFolder(id, folder.name),
    },
  ]
}

async function deleteFolder(id: string, name: string): Promise<void> {
  const { lost, trashed } = await deletionOutcome(id)
  if (lost > 0) {
    // Either the folder itself is the encrypted one, or one somewhere inside it
    // is, among notes that can wait in the trash like any other.
    const ok = await confirm.ask(
      keyring.isProtected(id)
        ? {
            title: t('sidebar.deleteEncryptedTitle', { name }),
            body: t('sidebar.deleteEncryptedBody', { count: lost }),
            confirmLabel: t('note.menu.deleteForever'),
            tone: 'danger',
          }
        : {
            title: t('sidebar.deleteMixedTitle', { name }),
            body: [
              t('sidebar.deleteMixedLost', { count: lost }),
              ...(trashed > 0 ? [t('sidebar.deleteMixedTrashed', { count: trashed })] : []),
            ].join(' '),
            confirmLabel: t('sidebar.deleteFolder'),
            tone: 'danger',
          },
    )
    if (!ok) return
  }
  await notes.deleteFolder(id)
  ui.toast(
    trashed > 0 ? t('toast.folderDeletedWithNotes', { count: trashed }) : t('toast.folderDeleted'),
    'info',
  )
}

/** Right-click on the empty part of the folder tree, where no row owns the menu. */
export function treeMenuItems(): MenuItem[] {
  return [
    {
      id: 'new-folder',
      label: t('sidebar.newFolder'),
      icon: 'folder-plus',
      run: () => void notes.newFolder(),
    },
  ]
}

export function smartFolderMenuItems(id: string): MenuItem[] {
  return [
    {
      id: 'delete',
      label: t('sidebar.deleteSavedSearch'),
      icon: 'trash',
      danger: true,
      run: () => void notes.deleteSmartFolder(id),
    },
  ]
}

export function tagMenuItems(tag: string): MenuItem[] {
  return [
    {
      id: 'open',
      label: t('menu.showNotesTagged', { tag }),
      icon: 'hash',
      run: () => notes.browse({ kind: 'tag', tag }),
    },
    {
      id: 'search',
      label: t('menu.searchTag'),
      icon: 'search',
      run: () => notes.browse({ kind: 'search', query: `tag:${tag}` }),
    },
  ]
}
