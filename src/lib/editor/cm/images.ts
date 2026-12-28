import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { invertedEffects, isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
} from '@codemirror/state'
import { referencedAssetIds } from '$lib/db/repo/assets'
import { copyImage } from '$lib/images/clipboard'
import { assetUrl } from '$lib/images/urls'
import { lightbox } from '$lib/stores/lightbox.svelte'
import { ui } from '$lib/stores/ui.svelte'
import { t } from '$lib/i18n/index.svelte'
import type { MenuItem } from '$lib/ui-types'

/**
 * Images inside the note.
 *
 * A `![[img:id]]` reference is always drawn as its picture, never as text: the
 * id means nothing to a person, and a click is how you look at an image, not how
 * you edit one. It behaves as a single character instead - the cursor steps over
 * it, Backspace and Delete take it out whole, and copying a selection that
 * includes it keeps the reference, so it can be pasted somewhere else.
 */
const IMAGE_REF = /!\[\[img:([0-9a-f-]{36})\]\]/g

const REMOVE_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'

/** Opens the viewer on an image, with the rest of the note's images around it. */
function openImage(view: EditorView, assetId: string): void {
  // Read from the editor, not from the stored note: an encrypted note is only
  // readable here, and an image added a moment ago may not be saved yet.
  lightbox.show(referencedAssetIds(view.state.doc.toString()), assetId)
}

/**
 * Images taken out with the button, so its Undo can put them back. Positions
 * follow later edits, and the list lives in the note's own editor state: undoing
 * after switching notes finds nothing rather than writing into the wrong one.
 *
 * It is part of the undo history too. Ctrl+Z brings the image back and takes it
 * off this list, or the button's Undo would then add it a second time.
 */
interface Removed {
  key: number
  pos: number
  text: string
}
const follow = {
  map: (value: Removed, changes: ChangeDesc) => ({ ...value, pos: changes.mapPos(value.pos) }),
}
const removed = StateEffect.define<Removed>(follow)
const forgetRemoved = StateEffect.define<Removed>(follow)
const removedField = StateField.define<Removed[]>({
  create: () => [],
  update(list, tr) {
    let next = tr.docChanged ? list.map((r) => ({ ...r, pos: tr.changes.mapPos(r.pos) })) : list
    for (const effect of tr.effects) {
      if (effect.is(removed)) next = [...next, effect.value].slice(-5)
      else if (effect.is(forgetRemoved)) next = next.filter((r) => r.key !== effect.value.key)
    }
    return next
  },
})
const removedHistory = invertedEffects.of((tr) =>
  tr.effects.flatMap((effect) => {
    if (effect.is(removed)) return [forgetRemoved.of(effect.value)]
    if (effect.is(forgetRemoved)) return [removed.of(effect.value)]
    return []
  }),
)
let removals = 0

/** Takes an image out of the note, along with its line when it had one to itself. */
function removeImage(view: EditorView, dom: HTMLElement): void {
  if (view.state.readOnly) return
  const { doc } = view.state
  const pos = view.posAtDOM(dom)
  const line = doc.lineAt(pos)
  const match = [...line.text.matchAll(IMAGE_REF)].find((m) => line.from + m.index === pos)
  if (!match) return

  let from = pos
  let to = pos + match[0].length
  if (line.text.trim() === match[0]) {
    from = line.from
    to = line.to
    // Without this the image would leave a blank line behind.
    if (to < doc.length) to++
    else if (from > 0) from--
  }
  const key = ++removals
  view.dispatch({
    changes: { from, to },
    effects: removed.of({ key, pos: from, text: doc.sliceString(from, to) }),
    // A step of its own, so undoing it brings back the image and nothing else.
    annotations: isolateHistory.of('full'),
    userEvent: 'delete.image',
  })
  ui.toast(t('note.image.removed'), 'info', {
    label: t('toast.undo'),
    run: () => {
      const entry = view.state.field(removedField, false)?.find((r) => r.key === key)
      if (!entry || view.state.readOnly) return
      view.dispatch({
        changes: { from: entry.pos, insert: entry.text },
        effects: forgetRemoved.of(entry),
        annotations: isolateHistory.of('full'),
        userEvent: 'input.image',
      })
    },
  })
}

/** What a right-click on an image offers. */
export function imageMenuItems(view: EditorView, dom: HTMLElement): MenuItem[] {
  const id = dom.dataset.image ?? ''
  return [
    {
      id: 'open-image',
      label: t('gallery.openImage'),
      icon: 'image',
      run: () => openImage(view, id),
    },
    {
      id: 'copy-image',
      label: t('lightbox.copyImage'),
      icon: 'copy',
      run: () => void copyImage(id),
    },
    {
      id: 'remove-image',
      label: t('note.image.remove'),
      icon: 'trash',
      danger: true,
      separatorBefore: true,
      disabled: view.state.readOnly,
      run: () => removeImage(view, dom),
    },
  ]
}

class ImageWidget extends WidgetType {
  constructor(
    readonly assetId: string,
    readonly selected: boolean,
  ) {
    super()
  }

  override eq(other: ImageWidget): boolean {
    return other.assetId === this.assetId && other.selected === this.selected
  }

  override toDOM(view: EditorView): HTMLElement {
    const figure = document.createElement('span')
    figure.className = 'cm-inline-image'
    figure.dataset.image = this.assetId
    figure.classList.toggle('cm-inline-image--selected', this.selected)

    const image = document.createElement('img')
    image.alt = ''
    image.loading = 'lazy'
    image.draggable = false
    image.title = t('gallery.openImage')

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'cm-inline-image-remove'
    remove.tabIndex = -1
    remove.title = t('note.image.remove')
    remove.setAttribute('aria-label', t('note.image.remove'))
    remove.innerHTML = REMOVE_ICON
    figure.append(image, remove)

    // The press itself must not move the cursor or raise a phone's keyboard;
    // what the click does is decided below.
    figure.addEventListener('mousedown', (event) => {
      if (event.button === 0) event.preventDefault()
    })
    figure.addEventListener('click', (event) => {
      event.preventDefault()
      if (remove.contains(event.target as Node)) removeImage(view, figure)
      else if (!figure.classList.contains('cm-inline-image--missing')) {
        openImage(view, figure.dataset.image!)
      }
    })

    this.#load(figure, view)
    return figure
  }

  #load(figure: HTMLElement, view: EditorView): void {
    const id = this.assetId
    const image = figure.querySelector('img')!
    // The line's height is only known once the picture is in.
    image.addEventListener('load', () => view.requestMeasure(), { once: true })
    void assetUrl(id, 'thumb').then((url) => {
      if (figure.dataset.image !== id) return
      if (url) image.src = url
      else {
        figure.classList.add('cm-inline-image--missing')
        figure.dataset.missing = t('gallery.missing')
        view.requestMeasure()
      }
    })
  }

  override updateDOM(dom: HTMLElement): boolean {
    // Only the selection ring changed: keep the picture instead of reloading it.
    if (dom.dataset.image !== this.assetId) return false
    dom.classList.toggle('cm-inline-image--selected', this.selected)
    return true
  }

  override ignoreEvent(event: Event): boolean {
    // The note's own right-click menu and file drops still apply over an image.
    return !['contextmenu', 'dragenter', 'dragover', 'drop'].includes(event.type)
  }
}

/** Code shows its text as written, image references included. */
function inCode(state: EditorState, pos: number): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n.parent; n = n.parent) {
    if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'InlineCode') return true
  }
  return false
}

function buildDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  const { state } = view

  for (const { from, to } of view.visibleRanges) {
    const text = state.doc.sliceString(from, to)
    for (const match of text.matchAll(IMAGE_REF)) {
      const start = from + match.index
      const end = start + match[0].length
      if (inCode(state, start)) continue
      const selected = state.selection.ranges.some((r) => !r.empty && r.from <= start && r.to >= end)
      builder.add(start, end, Decoration.replace({ widget: new ImageWidget(match[1]!, selected) }))
    }
  }

  return builder.finish()
}

const imageDecorations = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view)
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        // Parsing catches up in the background, which can reveal a code block.
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = buildDecorations(update.view)
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none),
  },
)

export const inlineImages = [removedField, removedHistory, imageDecorations]

export interface PasteHandlers {
  /** Receives images pasted or dropped into the editor; returns markdown to insert. */
  onImages: (files: File[]) => Promise<string[]>
  /** Receives a pasted URL; returns markdown, or null to paste it as plain text. */
  onUrl: (url: string) => Promise<string | null>
}

function insertAtCursor(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    scrollIntoView: true,
  })
}

const BARE_URL = /^https?:\/\/\S+$/i

/**
 * Intercepts image pastes and drops.
 *
 * Insertion happens asynchronously (encoding and hashing take a moment), so the
 * position is captured up front and a placeholder holds the spot, otherwise a
 * fast typist would have their image land in the middle of the next sentence.
 */
export function imageInput(handlers: PasteHandlers) {
  const insertLater = (view: EditorView, work: Promise<string[]>) => {
    const placeholder = '![uploading…]()'
    const { from, to } = view.state.selection.main
    view.dispatch({
      changes: { from, to, insert: placeholder },
      selection: { anchor: from + placeholder.length },
    })

    void work.then((snippets) => {
      const text = snippets.join('\n')
      const doc = view.state.doc.toString()
      const at = doc.indexOf(placeholder)
      if (at === -1) {
        // The placeholder was edited away; fall back to the cursor.
        if (text) insertAtCursor(view, text)
        return
      }
      view.dispatch({
        changes: { from: at, to: at + placeholder.length, insert: text },
        selection: { anchor: at + text.length },
      })
    })
  }

  return EditorView.domEventHandlers({
    paste(event, view) {
      const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'))
      if (files.length > 0) {
        event.preventDefault()
        insertLater(view, handlers.onImages(files))
        return true
      }

      const text = event.clipboardData?.getData('text/plain')?.trim() ?? ''
      if (BARE_URL.test(text)) {
        event.preventDefault()
        insertLater(
          view,
          handlers.onUrl(text).then((markdown) => [markdown ?? text]),
        )
        return true
      }
      return false
    },

    drop(event, view) {
      const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'))
      if (files.length === 0) return false
      event.preventDefault()

      // Drop at the pointer, not wherever the caret happened to be.
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      if (pos !== null) view.dispatch({ selection: { anchor: pos } })
      insertLater(view, handlers.onImages(files))
      return true
    },

    dragover(event) {
      if ([...(event.dataTransfer?.types ?? [])].includes('Files')) {
        event.preventDefault()
        return true
      }
      return false
    },
  })
}
