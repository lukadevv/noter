import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { sketcher } from '$lib/stores/sketcher.svelte'
import { contentFences, writeFence } from './fences.svelte'

/**
 * Ties the full-screen canvas to the ```sketch block it was opened from.
 *
 * The canvas outlives the widget - scrolling or a phone keyboard can unmount
 * that at any time - so the link is a position in the note, moved along with
 * every edit. When the note goes away (another note, a folder that locks), this
 * plugin is destroyed with the editor state, and the canvas closes with it.
 */
const canvasLink = ViewPlugin.fromClass(
  class {
    pos: number | null = null

    constructor(readonly view: EditorView) {}

    show(pos: number) {
      const fence = this.fenceAt(pos)
      if (!fence) return
      // The canvas takes a moment to load; keys pressed meanwhile are not for the note.
      this.view.contentDOM.blur()
      sketcher.show({
        source: fence.inner,
        readOnly: this.view.state.readOnly,
        commit: (source) => {
          const current = this.pos === null ? null : this.fenceAt(this.pos)
          if (current) writeFence(this.view, current, source)
        },
        onclose: () => {
          this.pos = null
          // Ready to undo from the note. With a finger, though, focus would only
          // bring the on-screen keyboard up.
          if (!matchMedia('(pointer: coarse)').matches) this.view.focus()
        },
      })
      this.pos = pos
    }

    fenceAt(pos: number) {
      return contentFences(this.view.state.doc).find((f) => f.from === pos && f.info === 'sketch') ?? null
    }

    update(update: ViewUpdate) {
      if (this.pos === null) return
      if (update.docChanged) this.pos = update.changes.mapPos(this.pos, 1)
      const fence = this.fenceAt(this.pos)
      if (fence) sketcher.sync(fence.inner, update.state.readOnly)
      else sketcher.close()
    }

    destroy() {
      if (this.pos !== null) sketcher.close()
    }
  },
)

/** Opens the drawing whose fence starts at `pos`. */
export function openSketch(view: EditorView, pos: number): void {
  view.plugin(canvasLink)?.show(pos)
}

export const sketchCanvas = canvasLink
