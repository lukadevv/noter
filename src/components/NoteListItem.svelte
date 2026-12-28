<script lang="ts">
  import Icon from './Icon.svelte'
  import type { Note } from '$lib/db/schema'
  import { derivedTitle, preview } from '$lib/db/repo/notes'
  import { relativeTime } from '$lib/utils/dates'
  import { t } from '$lib/i18n/index.svelte'
  import { contextmenu } from '$lib/ui/contextmenu'
  import { menu } from '$lib/stores/menu.svelte'
  import { notes } from '$lib/stores/notes.svelte'
  import { theme } from '$lib/stores/theme.svelte'
  import { ui } from '$lib/stores/ui.svelte'
  import { folderAccent } from '$lib/theme/apply'
  import { noteMenuItems } from '$lib/menus/note'

  interface Props {
    note: Note
    active: boolean
    marked: boolean
    /** True while any note is multi-selected, which reveals every checkbox. */
    selecting: boolean
    height: number
    onselect: (id: string, event: MouseEvent | KeyboardEvent) => void
    onmark: (id: string, event: MouseEvent) => void
  }

  let { note, active, marked, selecting, height, onselect, onmark }: Props = $props()

  /**
   * Dragging a row to a folder needs a mouse. On touch the same gesture is the
   * long-press that opens the menu, and "Move to" in there does the job.
   */
  const finePointer = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches

  // A locked note shows nothing but the fact that it is locked; its title is
  // ciphertext and rendering that would be noise.
  let title = $derived(note.encrypted ? t('list.lockedNote') : derivedTitle(note))
  let accent = $derived(folderAccent(notes.folderColor(note.folderId), theme.tokens))
  let snippet = $derived(note.encrypted ? t('list.encrypted') : preview(note.body))
  // Notes trashed by an older version may still carry a pin, which means nothing there.
  let pinned = $derived(note.deletedAt === 0 && (note.pinned === 1 || note.pinnedInFolder === 1))
</script>

<div
  class="item"
  data-testid="note-item"
  class:item--active={active}
  class:item--marked={marked}
  style="height: {height}px; {accent ?? ''}"
  role="option"
  tabindex="-1"
  aria-selected={active}
  draggable={finePointer}
  ondragstart={(e) => {
    e.dataTransfer?.setData('application/x-noter-note', note.id)
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    ui.dragging = { kind: 'note', id: note.id }
  }}
  ondragend={() => (ui.dragging = null)}
  onclick={(e) => onselect(note.id, e)}
  onkeydown={(e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onselect(note.id, e)
    }
  }}
  use:contextmenu={() => noteMenuItems(note)}
>
  <div class="line">
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <span
      class="mark"
      class:mark--visible={selecting || marked}
      onclick={(e) => {
        e.stopPropagation()
        onmark(note.id, e)
      }}
    >
      <input type="checkbox" checked={marked} tabindex="-1" aria-label={t('list.selectNote')} />
    </span>
    {#if note.encrypted}
      <span class="pin" title={t('list.encrypted')}><Icon name="lock" size={12} /></span>
    {/if}
    {#if pinned}
      <span class="pin" title={t('list.pinned')}><Icon name="pin" size={12} /></span>
    {/if}
    <span class="title truncate" data-testid="note-item-title">{title}</span>
    <!-- In the trash, when it was thrown away: that is what its time left there counts from. -->
    <span class="time">{relativeTime(note.deletedAt || note.updatedAt, Date.now(), t)}</span>
    <!-- The same actions as the right-click menu. Right-click does not exist on
         touch, so this button is the only way in there. -->
    <button
      class="actions"
      aria-label={t('note.noteActions')}
      onclick={(e) => {
        e.stopPropagation()
        menu.open(noteMenuItems(note), e.currentTarget as HTMLElement, t('note.noteActions'))
      }}
    >
      <Icon name="more" size={14} />
    </button>
  </div>
  <p class="snippet">{snippet || t('list.emptyNote')}</p>
</div>

<style>
  .item {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
    padding: 0 var(--space-3);
    border-bottom: 1px solid var(--border);
    cursor: pointer;
    overflow: hidden;
  }

  .item:hover {
    background: var(--surface);
  }

  .item--active {
    background: var(--accent-soft);
  }

  .item--active::before {
    content: '';
    position: absolute;
    inset-block: 0;
    inset-inline-start: 0;
    width: 3px;
    background: var(--accent);
  }

  .item--marked {
    background: color-mix(in oklab, var(--accent-soft) 70%, var(--surface));
  }

  /* On a pointer device the checkbox appears on hover, keeping the default list
     clean. On touch there is no hover, so it is always there - otherwise
     multi-select would be unreachable on a phone. */
  .mark {
    display: flex;
    align-items: center;
    flex: none;
    align-self: center;
  }

  @media (hover: hover) and (pointer: fine) {
    .mark {
      display: none;
    }

    .mark--visible,
    .item:hover .mark,
    .item:focus-within .mark {
      display: flex;
    }
  }

  .mark input {
    accent-color: var(--accent);
    cursor: pointer;
    margin: 0;
  }

  .line {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
  }

  .pin {
    display: flex;
    align-self: center;
    flex: none;
    color: var(--accent);
  }

  .title {
    flex: 1;
    min-width: 0;
    font-weight: 550;
    color: var(--text);
  }

  .time {
    flex: none;
    font-size: 11px;
    color: var(--text-faint);
    white-space: nowrap;
  }

  .actions {
    display: flex;
    align-items: center;
    flex: none;
    padding: 2px;
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-faint);
    cursor: pointer;
  }

  .actions:hover {
    background: var(--surface-2);
    color: var(--text);
  }

  @media (hover: hover) and (pointer: fine) {
    .actions {
      opacity: 0;
    }

    .item:hover .actions,
    .actions:focus-visible {
      opacity: 1;
    }
  }

  .snippet {
    font-size: 12px;
    color: var(--text-dim);
    line-height: 1.4;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
</style>
