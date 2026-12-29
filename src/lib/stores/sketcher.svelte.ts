/**
 * The drawing open on the full-screen canvas, if any.
 *
 * The canvas knows nothing about notes: whoever opens it hands over the text of
 * a drawing and a way to store changes, and keeps both up to date from its side.
 */
export interface SketchSession {
  source: string
  readOnly: boolean
  /** Stores the drawing. Called after every gesture, so there is nothing to lose. */
  commit: (source: string) => void
  /** The canvas went away, whoever closed it. */
  onclose?: () => void
}

class SketcherStore {
  #session: SketchSession | null = null
  open = $state(false)
  source = $state('')
  readOnly = $state(false)

  show(session: SketchSession): void {
    this.close()
    this.#session = session
    this.source = session.source
    this.readOnly = session.readOnly
    this.open = true
  }

  /** The drawing as it is now in the note, which may have changed from outside. */
  sync(source: string, readOnly: boolean): void {
    if (!this.open) return
    this.source = source
    this.readOnly = readOnly
  }

  commit(source: string): void {
    if (!this.#session || this.readOnly) return
    this.source = source
    this.#session.commit(source)
  }

  close(): void {
    const session = this.#session
    this.#session = null
    this.open = false
    session?.onclose?.()
  }
}

export const sketcher = new SketcherStore()
