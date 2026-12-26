/*
 * The Maps below are derived values, rebuilt whole on every recomputation and
 * never mutated in place, so a reactive SvelteMap would add overhead without
 * changing behaviour.
 */
/* eslint-disable svelte/prefer-svelte-reactivity */
import { untrack } from 'svelte'
import { liveQuery, type Subscription } from 'dexie'
import { ROOT, type Folder, type Note, type SmartFolder } from '$lib/db/schema'
import { buildTree, flattenTree, type FolderNode } from '$lib/db/repo/folders'
import * as notesRepo from '$lib/db/repo/notes'
import * as foldersRepo from '$lib/db/repo/folders'
import { debounce } from '$lib/utils/debounce'
import * as smartRepo from '$lib/db/repo/smartFolders'
import * as dailyRepo from '$lib/db/repo/daily'
import { bumpActivity, countWords } from '$lib/db/repo/activity'
import { buildBacklinks, extractTags, linkKey, renameWikiLinks, type BacklinkEntry } from '$lib/md/links'
import { searchIndex } from '$lib/search/index'
import {
  finishNoteMove,
  FolderLockedError,
  keyring,
  moveFolderWithNotes,
  planNoteMove,
  revealInFolder,
  revealNote,
  sealNote,
} from '$lib/crypto/keyring.svelte'
import { hidden, isPending } from '$lib/crypto/lock-root'
import { buildContext, matches } from '$lib/search/evaluate'
import { parseQuery, textTerms } from '$lib/search/query'
import {
  filterNotes,
  filtersForNewNote,
  NO_FILTERS,
  sortNotes,
  type NoteFilters,
} from '$lib/notes/list-view'
import { theme } from '$lib/stores/theme.svelte'
import { ui } from '$lib/stores/ui.svelte'
import { i18n, t } from '$lib/i18n/index.svelte'
import { uiSound } from '$lib/audio/ui-sounds'

export type ListScope =
  | { kind: 'folder'; id: string | null }
  | { kind: 'trash' }
  | { kind: 'archive' }
  | { kind: 'tag'; tag: string }
  | { kind: 'smart'; id: string }
  | { kind: 'search'; query: string }

function sameScope(a: ListScope, b: ListScope): boolean {
  // Every scope is a flat record of one or two strings.
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Holds the whole live note set in memory.
 *
 * The trade-off is deliberate: a personal notebook is thousands of records, not
 * millions, and keeping them resident makes list rendering, counts, search
 * indexing and backlinks synchronous. If a store ever outgrows this, only this
 * class and the repos change - components read through the derived getters.
 */
/** Fills a template's `{{date}}`, `{{time}}` and `{{title}}` placeholders. */
export function expandTemplate(body: string, title: string, at: Date): string {
  return body
    .replace(/\{\{date\}\}/g, at.toLocaleDateString())
    .replace(/\{\{time\}\}/g, at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
    .replace(/\{\{title\}\}/g, title)
    .replace(/\{\{cursor\}\}/g, '')
}

class NotesStore {
  folders = $state<Folder[]>([])
  smartFolders = $state<SmartFolder[]>([])
  /** What the notes are shown as: those still waiting for their folder's key look locked. */
  notes = $state<Note[]>([])
  trashed = $state<Note[]>([])
  archived = $state<Note[]>([])
  /** The scratchpad: open like any note, but in no list. */
  system = $state<Note[]>([])
  loading = $state(true)
  #foldersLoaded = $state(false)

  /** The notes as stored. Read through `notes`, `trashed` and `archived`, which hide what is not yet sealed. */
  #stored = $state.raw<{ live: Note[]; trashed: Note[]; archived: Note[] } | null>(null)
  #indexed = false

  scope = $state<ListScope>({ kind: 'folder', id: null })
  selectedNoteId = $state<string | null>(null)
  /** What narrows the list down, on top of its scope. Lasts until the app closes. */
  filters = $state<NoteFilters>({ ...NO_FILTERS })
  /** The folder whose name is being typed in the tree. */
  renamingFolder = $state<string | null>(null)
  /** Ids checked for a bulk action. Empty means "no multi-selection active". */
  marked = $state<string[]>([])

  #subs: Subscription[] = []

  tree: FolderNode[] = $derived(buildTree(this.folders))
  visibleFolders: FolderNode[] = $derived(flattenTree(this.tree))

  #folderColors: Map<string, string | null> = $derived(new Map(this.folders.map((f) => [f.id, f.color])))

  /** The colour a folder gives to its row, its list and its notes; null for the theme's own. */
  folderColor(folderId: string | null): string | null {
    return folderId ? (this.#folderColors.get(folderId) ?? null) : null
  }

  /** Note count per folder, including nested folders. */
  counts: Map<string, number> = $derived.by(() => {
    const direct = new Map<string, number>()
    for (const note of this.notes) {
      direct.set(note.folderId, (direct.get(note.folderId) ?? 0) + 1)
    }
    const total = new Map<string, number>()
    const walk = (node: FolderNode): number => {
      let sum = direct.get(node.id) ?? 0
      for (const child of node.children) sum += walk(child)
      total.set(node.id, sum)
      return sum
    }
    for (const root of this.tree) walk(root)
    return total
  })

  /** Tag to note count, across live notes. */
  tagCounts: Map<string, number> = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const note of this.notes) {
      for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return new Map([...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
  })

  /** "Which notes link here", keyed by target note id. */
  backlinks: Map<string, BacklinkEntry[]> = $derived.by(() =>
    buildBacklinks(this.notes, (note) => notesRepo.textTitle(note)),
  )

  /** Note titles to ids, for resolving `[[wiki links]]`. */
  titleIndex: Map<string, string> = $derived.by(() => {
    const index = new Map<string, string>()
    for (const note of this.notes) {
      const title = notesRepo.textTitle(note)
      if (title) index.set(linkKey(title), note.id)
    }
    return index
  })

  templates: Note[] = $derived(this.notes.filter((n) => n.template === 1))

  /** Notes in the order chosen for lists. The folder tree uses it too. */
  sorted(list: Note[]): Note[] {
    return sortNotes(list, theme.settings.noteSort, i18n.locale)
  }

  /** The notes of the current scope, before the list's filters. */
  scopeNotes: Note[] = $derived.by(() => {
    const scope = this.scope
    // The trash keeps its own order: what was thrown away last comes first.
    if (scope.kind === 'trash') return this.trashed
    if (scope.kind === 'archive') return this.sorted(this.archived)
    if (scope.kind === 'tag') return this.sorted(this.notes.filter((n) => n.tags.includes(scope.tag)))
    if (scope.kind === 'smart') {
      const smart = this.smartFolders.find((f) => f.id === scope.id)
      return smart ? this.runQuery(smart.query) : []
    }
    if (scope.kind === 'search') return this.runQuery(scope.query)
    if (scope.id === null) return this.sorted(this.notes)
    return this.sorted(this.notes.filter((n) => n.folderId === scope.id))
  })

  /** The notes shown in the middle pane. */
  listNotes: Note[] = $derived(
    this.scope.kind === 'trash' ? this.scopeNotes : filterNotes(this.scopeNotes, this.filters),
  )

  /** The list is a search with words in it, which orders its results by relevance. */
  ranked: boolean = $derived.by(() => {
    const scope = this.scope
    const query =
      scope.kind === 'search'
        ? scope.query
        : scope.kind === 'smart'
          ? this.smartFolders.find((f) => f.id === scope.id)?.query
          : undefined
    const node = query ? parseQuery(query).node : null
    return node ? textTerms(node).length > 0 : false
  })

  setFilters(patch: Partial<NoteFilters>): void {
    this.filters = { ...this.filters, ...patch }
    // A note that is no longer in sight must not be caught by a bulk action.
    const shown = new Set(this.listNotes.map((n) => n.id))
    this.marked = this.marked.filter((id) => shown.has(id))
  }

  /**
   * Runs a query string over the note set.
   *
   * Filters are applied by the evaluator, then the surviving notes are ordered
   * by full-text relevance where the query had free words - so `tag:bug parser`
   * both filters and ranks.
   */
  runQuery(query: string): Note[] {
    const { node } = parseQuery(query)
    if (!node) return this.sorted(this.notes)

    const context = buildContext(this.folders)
    // A trashed-note query has to look in the trash, not in the live set.
    const wantsTrash = query.includes('is:trashed')
    const wantsArchive = query.includes('is:archived')
    const pool = [
      ...this.notes,
      ...(wantsTrash ? this.trashed : []),
      ...(wantsArchive ? this.archived : []),
    ]

    const filtered = pool.filter((note) => matches(note, node, context))
    const terms = textTerms(node)
    if (terms.length === 0) return this.sorted(filtered)

    const scores = searchIndex.scores(terms)
    return [...filtered].sort(
      (a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0) || b.updatedAt - a.updatedAt,
    )
  }

  activeNote: Note | null = $derived(
    this.selectedNoteId === null
      ? null
      : ([...this.notes, ...this.trashed, ...this.archived, ...this.system].find(
          (n) => n.id === this.selectedNoteId,
        ) ?? null),
  )

  activeFolder: Folder | null = $derived.by(() => {
    const scope = this.scope
    if (scope.kind !== 'folder' || !scope.id) return null
    return this.folders.find((f) => f.id === scope.id) ?? null
  })

  /** Opens the live queries. Returns a teardown function. */
  start(): () => void {
    this.#subs.push(
      liveQuery(() => foldersRepo.allFolders()).subscribe((folders) => {
        this.folders = folders
        this.#foldersLoaded = true
        keyring.sync(folders)
      }),
      liveQuery(() => notesRepo.listSystem()).subscribe((system) => {
        this.system = system
      }),
      liveQuery(() => smartRepo.allSmartFolders()).subscribe((smart) => {
        this.smartFolders = smart
      }),
      liveQuery(() => notesRepo.listAll()).subscribe((live) => {
        this.#stored = {
          live,
          trashed: this.#stored?.trashed ?? [],
          archived: this.#stored?.archived ?? [],
        }
      }),
      liveQuery(() => notesRepo.listTrashed()).subscribe((trashed) => {
        this.#stored = { live: this.#stored?.live ?? [], trashed, archived: this.#stored?.archived ?? [] }
      }),
      liveQuery(() => notesRepo.listArchived()).subscribe((archived) => {
        this.#stored = { live: this.#stored?.live ?? [], trashed: this.#stored?.trashed ?? [], archived }
      }),
    )

    // A note inside an encrypted folder that is still stored in the clear (it
    // predates the subfolder inheriting the lock) is shown as locked, and sealed
    // as soon as its folder is unlocked. Both follow the notes, the folders and
    // which folders are unlocked, so the effect reads all three.
    const stopView = $effect.root(() => {
      // A folder deleted from under the list - along with its parent, in another
      // window, or since the address was bookmarked - gives way to every note.
      $effect(() => {
        const scope = this.scope
        if (!this.#foldersLoaded || scope.kind !== 'folder' || !scope.id) return
        if (!this.folders.some((f) => f.id === scope.id)) this.#show({ kind: 'folder', id: null })
      })

      $effect(() => {
        const stored = this.#stored
        if (!stored) return
        const roots = keyring.roots
        const show = (list: Note[]) =>
          list.map((n) => (isPending(n, roots) && !keyring.isUnlocked(n.folderId) ? hidden(n) : n))
        const live = show(stored.live)
        this.notes = live
        this.trashed = show(stored.trashed)
        this.archived = show(stored.archived)
        this.loading = false

        // The first load builds the index in idle slices; later changes are
        // reconciled incrementally, which is far cheaper than a rebuild.
        if (!this.#indexed) {
          this.#indexed = true
          searchIndex.rebuild(live)
        } else if (searchIndex.ready) searchIndex.sync(live)

        for (const root of new Set(
          stored.live
            .filter((n) => isPending(n, roots) && keyring.isUnlocked(n.folderId))
            .map((n) => roots.get(n.folderId)!),
        )) {
          void keyring.sealPending(root)
        }
      })
    })

    return () => {
      for (const sub of this.#subs) sub.unsubscribe()
      this.#subs = []
      stopView()
    }
  }

  /**
   * Opening a note or a list always brings the notes section on screen, from
   * whichever section the command came: the palette, Home, a shortcut.
   */
  select(noteId: string | null): void {
    this.selectedNoteId = noteId
    if (noteId !== null) ui.section = 'notes'
  }

  setScope(scope: ListScope): void {
    ui.section = 'notes'
    // Coming back to the list that is already there leaves it as it was.
    if (
      !sameScope(
        untrack(() => this.scope),
        scope,
      )
    )
      this.#show(scope)
  }

  /** Shows a list because it was asked for by name, bringing it on screen if it is hidden. */
  browse(scope: ListScope): void {
    this.setScope(scope)
    ui.focusMode = false
    if (ui.narrow) ui.showPane('list')
  }

  #show(scope: ListScope): void {
    this.scope = scope
    // A selection made in one folder means nothing in the next one.
    this.marked = []
  }

  isMarked(id: string): boolean {
    return this.marked.includes(id)
  }

  /**
   * Adds or removes a note from the multi-selection.
   *
   * When a selection starts, the note that is already open is folded in first.
   * Every file manager behaves this way: clicking one row and then ctrl-clicking
   * two more selects three, not two, and the highlighted row would otherwise be
   * silently left out of the bulk action.
   */
  toggleMark(id: string): void {
    if (this.marked.length === 0 && this.selectedNoteId && this.selectedNoteId !== id) {
      const anchor = this.selectedNoteId
      const inScope = this.listNotes.some((n) => n.id === anchor)
      this.marked = inScope ? [anchor, id] : [id]
      return
    }
    this.marked = this.isMarked(id) ? this.marked.filter((x) => x !== id) : [...this.marked, id]
  }

  /** Extends the selection from the last marked note to `id`, in list order. */
  markRangeTo(id: string): void {
    const ids = this.listNotes.map((n) => n.id)
    const anchor = this.marked.at(-1) ?? this.selectedNoteId
    const from = anchor ? ids.indexOf(anchor) : -1
    const to = ids.indexOf(id)
    if (from === -1 || to === -1) {
      this.toggleMark(id)
      return
    }
    const [start, end] = from <= to ? [from, to] : [to, from]
    const range = ids.slice(start, end + 1)
    this.marked = [...new Set([...this.marked, ...range])]
  }

  markAll(): void {
    this.marked = this.listNotes.map((n) => n.id)
  }

  clearMarks(): void {
    this.marked = []
  }

  /** Runs a mutation over every marked note, then clears the selection. */
  async applyToMarked(mutate: (id: string) => Promise<void>): Promise<number> {
    const ids = [...this.marked]
    for (const id of ids) await mutate(id)
    this.marked = []
    return ids.length
  }

  /**
   * Creates a note, sealing it first when its folder is encrypted.
   *
   * Every creation path goes through here: a note written in plaintext into a
   * locked folder would sit next to ciphertext looking protected while it isn't.
   * A locked folder refuses new notes with `FolderLockedError`.
   */
  async create(input: notesRepo.NewNoteInput = {}): Promise<Note> {
    const folderId = input.folderId ?? ROOT
    // A subfolder is guarded by the encrypted folder above it, so the folder
    // list is read fresh: one made a moment ago may not have reached the store.
    await keyring.refresh()
    let note: Note
    if (!keyring.isProtected(folderId)) {
      note = await notesRepo.createNote(input)
    } else {
      const sealed = await sealNote(folderId, input.title ?? '', input.body ?? '')
      if (!sealed) throw new FolderLockedError(keyring.rootOf(folderId) ?? folderId)
      note = await notesRepo.createNote({ ...input, ...sealed, tags: [], encrypted: 1 })
    }
    if (!input.system) void bumpActivity({ created: 1 })
    return note
  }

  async newNote(): Promise<Note> {
    uiSound.play('create')
    const folderId = this.scope.kind === 'folder' ? (this.scope.id ?? ROOT) : ROOT
    const note = await this.create({ folderId })
    this.filters = filtersForNewNote(this.filters)
    this.select(note.id)
    return note
  }

  /**
   * Moves a note to another folder, re-encrypting it for its destination.
   * Throws `FolderLockedError` when either folder's key is needed but missing.
   */
  async move(id: string, folderId: string, before: string | null = null, after: string | null = null) {
    await this.flushPending()
    const note = await notesRepo.getNote(id)
    if (!note) return
    const plan = await planNoteMove(note, folderId)
    await notesRepo.moveNote(id, folderId, before, after, plan?.patch ?? {})
    await finishNoteMove(plan)
  }

  /**
   * Moves a folder with its subfolders and notes. Into an encrypted folder the
   * notes are sealed with its key; out of one they are opened - either way the
   * folder involved must be unlocked, or this throws `FolderLockedError`.
   * Returns false when the folder would end up inside itself.
   */
  async moveFolder(
    id: string,
    parentId: string,
    before: string | null,
    after: string | null,
  ): Promise<boolean> {
    await this.flushPending()
    return moveFolderWithNotes(id, parentId, before, after)
  }

  /**
   * Body edits are written on a trailing debounce so a burst of keystrokes is a
   * single IndexedDB transaction. `flushPending` runs it early on blur, tab
   * switch and unload, which is what actually guarantees nothing is lost.
   */
  #pendingBody = new Map<
    string,
    { title: string; body: string; tags: string[]; folderId: string; encrypted: boolean }
  >()

  /** Resolves when the most recently started write batch has committed. */
  #inFlight: Promise<void> = Promise.resolve()

  /**
   * Word count of each note as of its last save this session, to count the
   * words each save adds. Seeded on the first edit from the text before it.
   */
  #wordsBefore = new Map<string, number>()

  #writeBodies = debounce(() => {
    const pending = [...this.#pendingBody.entries()]
    this.#pendingBody.clear()
    if (pending.length === 0) return

    let added = 0
    for (const [id, patch] of pending) {
      const words = countWords(patch.body)
      // An encrypted note's earlier text is not at hand, so its first save
      // only sets the baseline.
      added += Math.max(0, words - (this.#wordsBefore.get(id) ?? words))
      this.#wordsBefore.set(id, words)
    }
    void bumpActivity({ edits: pending.length, words: added })

    const batch = (async () => {
      for (const [id, patch] of pending) {
        const { title, body, tags } = patch
        let folderId = patch.folderId
        if (!patch.encrypted) {
          if (await notesRepo.writePlainText(id, { title, body, tags })) continue
          // Encrypted after all: a note no list had when it was edited.
          folderId = (await notesRepo.getNote(id))?.folderId ?? ROOT
        }
        // Sealing happens at write time, not per keystroke: the folder key is
        // already derived, so this is a cheap AES pass on the final text.
        const sealed = await sealNote(folderId, title, body)
        if (!sealed) {
          // The folder locked inside the debounce window. Keep the edit queued
          // rather than dropping it; it is written once the folder is unlocked.
          this.#pendingBody.set(id, { ...patch, folderId, encrypted: true })
          continue
        }
        await notesRepo.updateNote(id, { ...sealed, tags: [], encrypted: 1 })
      }
    })()
    this.#inFlight = batch
    // Whoever waits for this batch hears that it failed, and so does the
    // window, which says so on screen. What comes later must not: it would be
    // turned down for a failure that may be long over.
    void batch.catch((error: unknown) => {
      if (this.#inFlight === batch) this.#inFlight = Promise.resolve()
      throw error
    })
  }, 400)

  editBody(id: string, body: string, title: string): void {
    const note = [this.notes, this.archived, this.system].flat().find((n) => n.id === id)
    // A note still in the clear inside an unlocked encrypted folder is written
    // back sealed too, never as plaintext.
    const encrypted = note?.encrypted === 1 || (note ? keyring.isProtected(note.folderId) : false)
    // `tags` is a denormalised copy of the `#tags` in the text, kept only so
    // IndexedDB can index them. The markdown stays the source of truth. A
    // locked note contributes no tags at all, so nothing leaks through them.
    const tags = encrypted ? [] : extractTags(body)
    if (!encrypted && note && !this.#wordsBefore.has(id)) this.#wordsBefore.set(id, countWords(note.body))

    this.#pendingBody.set(id, {
      title,
      body,
      tags,
      folderId: note?.folderId ?? ROOT,
      encrypted,
    })

    // Reflect the edit locally right away so lists and previews stay in step
    // with the editor instead of lagging behind the debounce. Encrypted notes
    // keep their ciphertext in the store; only the open editor sees plaintext.
    if (!encrypted) {
      this.notes = this.notes.map((n) =>
        n.id === id ? { ...n, body, title, tags, updatedAt: Date.now() } : n,
      )
    }
    this.#writeBodies()
    if (encrypted && note) keyring.touch(note.folderId)
  }

  /**
   * Adds lines at the end of a note, reading its text fresh: an encrypted note's
   * copy in the store is ciphertext, and writing that back would destroy it.
   * Returns false when the note's folder is locked.
   */
  async appendTo(id: string, lines: string[]): Promise<boolean> {
    await this.flushPending()
    const note = await notesRepo.getNote(id)
    if (!note) return true
    const plain = note.encrypted === 1 ? await this.reveal(note) : note
    if (!plain) return false
    const body = plain.body.replace(/\s+$/, '')
    this.editBody(id, `${body}${body ? '\n\n' : ''}${lines.join('\n')}`, plain.title)
    await this.flushPending()
    return true
  }

  /** Plaintext of a note, or null when its folder is locked. */
  async reveal(note: Note): Promise<{ title: string; body: string } | null> {
    return revealNote(note)
  }

  /**
   * Writes any pending edit immediately.
   *
   * Returns a promise that settles once the write has committed, so anything
   * that reads the database straight afterwards - an export, a snapshot - sees
   * the current text rather than the state from before the last keystroke.
   */
  flushPending(): Promise<void> {
    this.#writeBodies.flush()
    return this.#inFlight
  }

  async update(id: string, patch: Partial<Note>): Promise<void> {
    await notesRepo.updateNote(id, patch)
  }

  /**
   * Moves a note to the trash, which also unpins it. Resolves to an undo that
   * puts it back as it was, pin included.
   */
  async trash(id: string): Promise<() => Promise<void>> {
    uiSound.play('delete')
    await this.flushPending()
    const before = await notesRepo.trashNote(id)
    if (this.selectedNoteId === id) this.selectedNoteId = null
    return () =>
      notesRepo.restoreNote(id, { pinned: before?.pinned, pinnedInFolder: before?.pinnedInFolder })
  }

  async restore(id: string): Promise<void> {
    await notesRepo.restoreNote(id)
  }

  async deleteForever(id: string): Promise<void> {
    uiSound.play('delete')
    await notesRepo.deleteNoteForever(id)
    if (this.selectedNoteId === id) this.selectedNoteId = null
  }

  async setArchived(id: string, archived: boolean): Promise<void> {
    await notesRepo.setNoteFlags(id, { archivedAt: archived ? Date.now() : 0 })
    if (archived && this.selectedNoteId === id) this.selectedNoteId = null
  }

  async setEditLock(id: string, locked: boolean): Promise<void> {
    await notesRepo.setNoteFlags(id, { editLock: locked ? 1 : 0 })
  }

  async togglePin(id: string): Promise<void> {
    await notesRepo.toggleNotePin(id)
  }

  // --- Wiki links ---------------------------------------------------------

  findByTitle(title: string): Note | null {
    const id = this.titleIndex.get(linkKey(title))
    return id ? (this.notes.find((n) => n.id === id) ?? null) : null
  }

  /**
   * Follows a `[[link]]`, creating the note if it does not exist yet. Creating
   * on click is what makes wiki-links usable for outlining: you write the link
   * first and fill the note in later.
   */
  async openLink(title: string): Promise<Note> {
    const existing = this.findByTitle(title)
    if (existing) {
      this.select(existing.id)
      return existing
    }
    const folderId = this.scope.kind === 'folder' ? (this.scope.id ?? ROOT) : ROOT
    const note = await this.create({ title, folderId })
    this.select(note.id)
    return note
  }

  /**
   * Repoints every `[[link]]` after a note was renamed.
   *
   * The previous title is passed in rather than read from the store: by the time
   * this runs the note already carries its new title, so the old one is gone.
   */
  async retitle(id: string, from: string, title: string): Promise<number> {
    // Nothing to repoint from, or to: links to a note left without any title
    // keep their text rather than turning into empty brackets.
    if (linkKey(from) === linkKey(title) || !from.trim() || !title.trim()) return 0

    let updated = 0
    for (const other of this.notes) {
      if (other.id === id) continue
      const rewritten = renameWikiLinks(other.body, from, title)
      if (rewritten !== other.body) {
        await notesRepo.updateNote(other.id, { body: rewritten, tags: extractTags(rewritten) })
        updated++
      }
    }
    return updated
  }

  // --- Templates ----------------------------------------------------------

  async toggleTemplate(id: string): Promise<void> {
    const note = this.notes.find((n) => n.id === id)
    if (!note) return
    await notesRepo.setNoteFlags(id, { template: note.template ? 0 : 1 })
  }

  /** Creates a note from a template, expanding its `{{date}}`-style variables. */
  async newFromTemplate(templateId: string): Promise<Note | null> {
    const template = this.notes.find((n) => n.id === templateId)
    if (!template) return null
    const plain = await this.#templateText(template)
    if (!plain) throw new FolderLockedError(template.folderId)

    const nowDate = new Date()
    const body = expandTemplate(plain.body, plain.title, nowDate)

    const folderId = this.scope.kind === 'folder' ? (this.scope.id ?? template.folderId) : template.folderId
    const note = await this.create({
      title: plain.title,
      body,
      folderId,
      tags: extractTags(body),
    })
    this.select(note.id)
    return note
  }

  /** A template's plaintext; null when it lives in a locked folder. */
  async #templateText(template: Note): Promise<{ title: string; body: string } | null> {
    if (!template.encrypted) return { title: template.title, body: template.body }
    const [title, body] = await Promise.all([
      revealInFolder(template.folderId, template.title),
      revealInFolder(template.folderId, template.body),
    ])
    return title === null || body === null ? null : { title, body }
  }

  // --- Daily notes and scratchpad -----------------------------------------

  /**
   * The daily note opened most recently, so it can be discarded when the user
   * leaves it empty - whether they go to another note or to the next day.
   */
  openedDaily: string | null = null

  /** Opens (creating if needed) the daily note for a day key. */
  async openDaily(key: string, settings: Parameters<typeof dailyRepo.openDailyNote>[1]): Promise<Note> {
    const source = settings.templateId ? this.notes.find((n) => n.id === settings.templateId) : undefined
    const plain = source ? await this.#templateText(source) : null
    const [year, month, day] = key.split('-').map(Number)
    // Placeholders take the day the note is for, not the day it was opened.
    const template = plain ? expandTemplate(plain.body, plain.title, new Date(year!, month! - 1, day)) : ''
    const note = await dailyRepo.openDailyNote(key, settings, template, (input) => this.create(input))
    const previous = this.openedDaily
    this.openedDaily = note.id
    if (previous && previous !== note.id) void this.discardEmptyDaily(previous)
    this.select(note.id)
    return note
  }

  /** Discards a daily note that was opened but never written in. */
  async discardEmptyDaily(id: string | null): Promise<void> {
    if (!id) return
    await this.flushPending()
    await dailyRepo.discardEmptyDailyNote(id)
  }

  async openScratchpad(): Promise<Note> {
    return dailyRepo.getScratchpad()
  }

  // --- Smart folders ------------------------------------------------------

  async newSmartFolder(name: string, query: string): Promise<SmartFolder> {
    return smartRepo.createSmartFolder({ name, query })
  }

  async deleteSmartFolder(id: string): Promise<void> {
    await smartRepo.deleteSmartFolder(id)
    if (this.scope.kind === 'smart' && this.scope.id === id) {
      this.setScope({ kind: 'folder', id: null })
    }
  }

  /** Creates a folder and leaves its name ready to be typed, wherever it was asked for. */
  async newFolder(parentId: string = ROOT): Promise<Folder> {
    uiSound.play('create')
    const folder = await foldersRepo.createFolder({ name: t('sidebar.defaultFolderName'), parentId })
    this.renameInTree(folder.id, parentId)
    return folder
  }

  /** Opens a folder's name for editing in the tree, making sure the tree is on screen. */
  renameInTree(id: string, parentId = this.folders.find((f) => f.id === id)?.parentId ?? ROOT): void {
    ui.section = 'notes'
    ui.focusMode = false
    if (ui.narrow) ui.showPane('folders')
    else if (theme.settings.sidebarCollapsed) theme.update({ sidebarCollapsed: false })
    this.unfoldTo(parentId)
    this.renamingFolder = id
  }

  /** Opens a folder and everything above it. */
  unfoldTo(id: string): void {
    for (let folder = this.#folder(id); folder; folder = this.#folder(folder.parentId)) {
      if (folder.collapsed) void this.setCollapsed(folder.id, false)
    }
  }

  #folder(id: string): Folder | undefined {
    return this.folders.find((f) => f.id === id)
  }

  async renameFolder(id: string, name: string): Promise<void> {
    await foldersRepo.updateFolder(id, { name: name.trim() || t('sidebar.defaultFolderName') })
  }

  /**
   * Shown at once and written behind it, so two quick clicks see each other's
   * effect instead of both reading the state from before the first.
   */
  async setCollapsed(id: string, collapsed: boolean): Promise<void> {
    if (this.#folder(id)?.collapsed === collapsed) return
    this.folders = this.folders.map((f) => (f.id === id ? { ...f, collapsed } : f))
    await foldersRepo.updateFolder(id, { collapsed })
  }

  async toggleCollapsed(id: string): Promise<void> {
    const folder = this.#folder(id)
    if (folder) await this.setCollapsed(id, !folder.collapsed)
  }

  async deleteFolder(id: string): Promise<void> {
    uiSound.play('delete')
    await foldersRepo.deleteFolder(id)
    if (this.scope.kind === 'folder' && this.scope.id === id) this.#show({ kind: 'folder', id: null })
  }
}

export const notes = new NotesStore()
