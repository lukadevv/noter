<script lang="ts">
  import Icon from './Icon.svelte'
  import type { Note } from '$lib/db/schema'
  import { derivedTitle } from '$lib/db/repo/notes'
  import { notes } from '$lib/stores/notes.svelte'
  import { theme } from '$lib/stores/theme.svelte'
  import { ui } from '$lib/stores/ui.svelte'
  import { folderAccent } from '$lib/theme/apply'
  import { noteMenuItems } from '$lib/menus/note'
  import { contextmenu } from '$lib/ui/contextmenu'
  import { t } from '$lib/i18n/index.svelte'

  interface Props {
    note: Note
    /** How deep its folder sits; the note is one step further in. */
    depth: number
    active: boolean
    onselect: (note: Note) => void
    /** Something was dropped here: it goes to this note's folder, never "into" the note. */
    ondropnote: (noteId: string, folderId: string) => void
    ondropfolder: (draggedId: string, folderId: string) => void
    /** Lights up the folder a drop would land in. */
    ondraghover: (folderId: string | null) => void
  }

  let { note, depth, active, onselect, ondropnote, ondropfolder, ondraghover }: Props = $props()

  let title = $derived(note.encrypted ? t('list.lockedNote') : derivedTitle(note))
  let accent = $derived(folderAccent(notes.folderColor(note.folderId), theme.tokens))

  /** Dropping a note on one of its own folder's notes, or a folder on its own, changes nothing. */
  function pointless(): boolean {
    const drag = ui.dragging
    if (!drag) return false
    if (drag.kind === 'folder') return drag.id === note.folderId
    return notes.notes.find((n) => n.id === drag.id)?.folderId === note.folderId
  }

  // Both stop here: the tree behind treats a drop as "take it out of its
  // folder", which is how a note dropped on another one used to vanish.
  function onDragOver(event: DragEvent) {
    const types = event.dataTransfer?.types ?? []
    if (!types.includes('application/x-noter-note') && !types.includes('application/x-noter-folder')) return
    event.stopPropagation()
    if (pointless()) {
      ondraghover(null)
      return
    }
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    ondraghover(note.folderId)
  }

  function onDrop(event: DragEvent) {
    const noteId = event.dataTransfer?.getData('application/x-noter-note')
    const folderId = event.dataTransfer?.getData('application/x-noter-folder')
    if (!noteId && !folderId) return
    event.preventDefault()
    event.stopPropagation()
    ondraghover(null)
    if (noteId) ondropnote(noteId, note.folderId)
    else if (folderId && folderId !== note.folderId) ondropfolder(folderId, note.folderId)
  }
</script>

<div
  class="row"
  data-testid="tree-note"
  class:row--active={active}
  style="--depth: {depth}; {accent ?? ''}"
  role="treeitem"
  tabindex="-1"
  aria-selected={active}
  draggable="true"
  ondragstart={(e) => {
    e.dataTransfer?.setData('application/x-noter-note', note.id)
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    ui.dragging = { kind: 'note', id: note.id }
  }}
  ondragend={() => {
    ui.dragging = null
    ondraghover(null)
  }}
  ondragover={onDragOver}
  ondragleave={(e) => {
    // Crossing into the row's own label is not leaving it.
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
    ondraghover(null)
  }}
  ondrop={onDrop}
  use:contextmenu={() => noteMenuItems(note)}
>
  <!-- Same width as a folder's twisty, so the icons line up with the folders'. -->
  <span class="spacer"></span>
  <button class="label" data-ui-sound="note" onclick={() => onselect(note)}>
    <span class="icon"><Icon name="file-text" size={15} /></span>
    <span class="name truncate">{title}</span>
    {#if note.encrypted}
      <span class="lock" title={t('list.encrypted')}><Icon name="lock" size={11} /></span>
    {/if}
  </button>
</div>

<style>
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 2px;
    height: var(--row-height);
    padding-inline: var(--space-1) var(--space-2);
    padding-inline-start: calc(var(--space-1) + var(--depth) * 14px);
    border-radius: var(--radius);
    color: var(--text-dim);
    cursor: default;
    user-select: none;
  }

  .row:hover {
    background: var(--surface-2);
    color: var(--text);
  }

  /* The bar tells the open note apart from the selected folder above it. */
  .row--active {
    background: var(--accent-soft);
    color: var(--text);
    font-weight: 550;
  }

  .row--active::before {
    content: '';
    position: absolute;
    inset-block: 5px;
    inset-inline-start: 0;
    width: 3px;
    border-radius: var(--radius-full);
    background: var(--accent);
  }

  .spacer {
    flex: none;
    width: 16px;
  }

  .label {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: 1;
    min-width: 0;
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    text-align: start;
    cursor: pointer;
  }

  .icon,
  .lock {
    display: flex;
    flex: none;
    color: var(--text-faint);
  }

  .row--active .icon,
  .row:hover .icon {
    color: inherit;
  }

  .name {
    min-width: 0;
  }
</style>
