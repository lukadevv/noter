<script lang="ts">
  import { tick, untrack } from 'svelte'
  import Icon from './Icon.svelte'
  import type { FolderNode } from '$lib/db/repo/folders'
  import type { DropPosition } from '$lib/ui-types'
  import { t } from '$lib/i18n/index.svelte'
  import { contextmenu } from '$lib/ui/contextmenu'
  import { menu } from '$lib/stores/menu.svelte'
  import { keyring } from '$lib/crypto/keyring.svelte'
  import { folderMenuItems } from '$lib/menus/folder'
  import { theme } from '$lib/stores/theme.svelte'
  import { ui } from '$lib/stores/ui.svelte'
  import { folderAccent } from '$lib/theme/apply'

  interface Props {
    node: FolderNode
    active: boolean
    count: number
    /** Something is unfolded under this folder: subfolders, or its notes in the tree. */
    expanded: boolean
    /** Whether there is anything to unfold, subfolders or notes. */
    foldable: boolean
    dropTarget: DropPosition | null
    /** Its name is being typed; the store decides which, so a new folder can start that way. */
    renaming: boolean
    onselect: (id: string, event: MouseEvent) => void
    ontoggle: (id: string) => void
    /** Starts typing the name. */
    onrenamestart: (id: string) => void
    /** Done typing. Null leaves the name as it was. */
    onrename: (id: string, name: string | null) => void
    ondropfolder: (draggedId: string, targetId: string, position: DropPosition) => void
    ondropnote: (noteId: string, folderId: string) => void
    ondraghover: (id: string | null, position: DropPosition | null) => void
    onnudge: (id: string, direction: -1 | 1) => void
  }

  let {
    node,
    active,
    count,
    expanded,
    foldable,
    dropTarget,
    renaming,
    onselect,
    ontoggle,
    onrenamestart,
    onrename,
    ondropfolder,
    ondropnote,
    ondraghover,
    onnudge,
  }: Props = $props()

  let draft = $state('')
  let menuButton = $state<HTMLElement | null>(null)
  let renameInput = $state<HTMLInputElement | null>(null)
  let row = $state<HTMLElement | null>(null)

  // The `autofocus` attribute is unreliable for elements added after load, so
  // the rename field is focused (and its text selected) explicitly.
  $effect(() => {
    if (!renameInput) return
    draft = renameInput.value = untrack(() => node.name)
    renameInput.focus()
    renameInput.select()
  })

  const startRename = () => onrenamestart(node.id)

  function finishRename(keep: boolean) {
    // Closing the field also takes its focus away, which would finish it twice.
    if (!renaming) return
    const name = draft.trim()
    onrename(node.id, keep && name && name !== node.name ? name : null)
  }

  function onRenameKey(event: KeyboardEvent) {
    // Nothing typed here is meant for the tree behind it, and the Enter that
    // accepts a suggestion from an input method is not the end of the name.
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    event.preventDefault()
    finishRename(event.key === 'Enter')
    // Back to the row, so the keyboard carries on from the folder just named.
    void tick().then(() => row?.querySelector<HTMLElement>('[data-testid="folder-label"]')?.focus())
  }

  function onDragStart(event: DragEvent) {
    event.dataTransfer?.setData('application/x-noter-folder', node.id)
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
    ui.dragging = { kind: 'folder', id: node.id }
  }

  /**
   * Where a drop lands: the top and bottom bands reorder, the middle nests.
   *
   * The bands are a share of the row with a pixel floor. At 30px a quarter of
   * the row is a 7px target, which is far too small to hit on purpose - so in
   * practice every reorder turned into a nest.
   */
  const EDGE_RATIO = 0.3
  const MIN_EDGE_PX = 8

  function positionFor(event: DragEvent, element: HTMLElement): DropPosition {
    const rect = element.getBoundingClientRect()
    const edge = Math.max(MIN_EDGE_PX, rect.height * EDGE_RATIO)
    const offset = event.clientY - rect.top

    if (offset < edge) return 'before'
    if (offset > rect.height - edge) return 'after'
    return 'inside'
  }

  // Both handlers stop propagation: the tree container has its own drop target
  // for unfiling to the root, and letting these events reach it would undo the
  // row's decision a moment after it was made.
  function onDragOver(event: DragEvent) {
    const types = event.dataTransfer?.types ?? []
    const isFolder = types.includes('application/x-noter-folder')
    const isNote = types.includes('application/x-noter-note')
    if (!isFolder && !isNote) return

    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    ondraghover(node.id, isNote ? 'inside' : positionFor(event, event.currentTarget as HTMLElement))
  }

  function onDrop(event: DragEvent) {
    const folderId = event.dataTransfer?.getData('application/x-noter-folder')
    const noteId = event.dataTransfer?.getData('application/x-noter-note')

    event.preventDefault()
    event.stopPropagation()
    ondraghover(null, null)

    if (noteId) ondropnote(noteId, node.id)
    else if (folderId && folderId !== node.id) {
      ondropfolder(folderId, node.id, positionFor(event, event.currentTarget as HTMLElement))
    }
  }

  /**
   * `dragleave` also fires when the pointer crosses into a child element, which
   * would blink the drop indicator off while the pointer is still over the row.
   * Only a move to something outside the row counts as leaving it.
   */
  function onDragLeave(event: DragEvent) {
    const next = event.relatedTarget
    if (next instanceof Node && (event.currentTarget as HTMLElement).contains(next)) return
    ondraghover(null, null)
  }

  function onKeydown(event: KeyboardEvent) {
    // Alt+Arrow reorders without a mouse; drag and drop is not reachable from a
    // keyboard at all. F2 renames, as in every file manager.
    if (event.key === 'F2' && !renaming) {
      event.preventDefault()
      startRename()
      return
    }
    if (!event.altKey) return
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      onnudge(node.id, -1)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      onnudge(node.id, 1)
    }
  }
</script>

<div
  class="row"
  bind:this={row}
  data-testid="folder-row"
  data-folder-id={node.id}
  class:row--active={active}
  class:row--inside={dropTarget === 'inside'}
  class:row--before={dropTarget === 'before'}
  class:row--after={dropTarget === 'after'}
  style="--depth: {node.depth}; {folderAccent(node.color, theme.tokens) ?? ''}"
  draggable={!renaming}
  role="treeitem"
  tabindex="-1"
  aria-selected={active}
  aria-expanded={foldable ? expanded : undefined}
  ondragstart={onDragStart}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
  ondragend={() => {
    ui.dragging = null
    ondraghover(null, null)
  }}
  onkeydown={onKeydown}
  use:contextmenu={() => (renaming ? [] : folderMenuItems(node.id))}
>
  <button
    class="twisty"
    class:twisty--hidden={!foldable}
    aria-label={t(expanded ? 'sidebar.collapseFolder' : 'sidebar.expandFolder')}
    onclick={(e) => {
      e.stopPropagation()
      ontoggle(node.id)
    }}
  >
    <Icon name="chevron-right" size={13} class={expanded ? 'rotated' : ''} />
  </button>

  {#snippet icon()}
    <span class="icon" style={node.color ? `color: ${node.color}` : ''}>
      <Icon name={node.icon} size={15} />
    </span>
  {/snippet}

  <!-- Not a button while its name is typed: a space in the name would press it. -->
  {#if renaming}
    <div class="label">
      {@render icon()}
      <input
        class="rename"
        aria-label={t('sidebar.folderName')}
        bind:this={renameInput}
        bind:value={draft}
        onblur={() => finishRename(true)}
        onkeydown={onRenameKey}
      />
    </div>
  {:else}
    <button
      class="label"
      data-testid="folder-label"
      onclick={(e) => onselect(node.id, e)}
      ondblclick={startRename}
    >
      {@render icon()}
      <span class="name truncate">{node.name}</span>
      {#if node.encrypted || keyring.isProtected(node.id)}
        <span class="lock" title={t('sidebar.encryptedFolder')}><Icon name="lock" size={11} /></span>
      {/if}
    </button>
  {/if}

  {#if !renaming}
    <span class="count" class:count--hidden={count === 0}>{count}</span>
    <button
      class="menu"
      bind:this={menuButton}
      aria-label={t('sidebar.folderActions')}
      onclick={(e) => {
        e.stopPropagation()
        if (menuButton) menu.open(folderMenuItems(node.id), menuButton, t('sidebar.folderActions'))
      }}
    >
      <Icon name="more" size={14} />
    </button>
  {/if}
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

  .row--active {
    background: var(--accent-soft);
    color: var(--text);
  }

  /* Drop feedback: a line for reordering, a ring for dropping inside. */
  .row--before::after,
  .row--after::after {
    content: '';
    position: absolute;
    /* Logical, so the indent guide stays on the reading side in RTL. */
    inset-inline-start: calc(var(--depth) * 14px);
    inset-inline-end: 0;
    height: 2px;
    background: var(--accent);
    border-radius: 2px;
    /* Above the neighbouring row's background, so the line is never clipped. */
    z-index: 1;
  }

  .row--before::after {
    top: -1px;
  }

  .row--after::after {
    bottom: -1px;
  }

  .row--inside {
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }

  .twisty {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    flex: none;
    padding: 0;
    border: none;
    background: none;
    color: var(--text-faint);
    cursor: pointer;
    transition: transform var(--transition);
  }

  .twisty--hidden {
    visibility: hidden;
  }

  .twisty :global(.rotated) {
    transform: rotate(90deg);
    transition: transform var(--transition);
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

  .icon {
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

  .rename {
    flex: 1;
    min-width: 0;
    height: 22px;
    padding: 0 var(--space-1);
    border: 1px solid var(--accent);
    border-radius: var(--radius-sm);
    background: var(--bg-2);
  }

  .rename:focus {
    outline: none;
  }

  .lock {
    display: flex;
    flex: none;
    color: var(--text-faint);
  }

  .count {
    flex: none;
    font-size: 11px;
    color: var(--text-faint);
    font-variant-numeric: tabular-nums;
  }

  .count--hidden {
    visibility: hidden;
  }

  .menu {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 20px;
    height: 20px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-faint);
    cursor: pointer;
  }

  /* Revealed on hover only where hover exists. On a touch screen this is the
     single entry point to every folder action, so it has to stay visible. */
  @media (hover: hover) and (pointer: fine) {
    .menu {
      opacity: 0;
    }

    .row:hover .menu,
    .menu:focus-visible {
      opacity: 1;
    }
  }

  .menu:hover {
    background: var(--surface-3);
    color: var(--text);
  }
</style>
