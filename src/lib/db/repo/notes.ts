import { db } from '../db'
import { ROOT, TRASH_RETENTION_DAYS, now, type Flag, type Note, type ViewMode } from '../schema'
import { uuid } from '$lib/utils/uuid'
import { orderAfterLast, orderBetween } from '$lib/utils/order'
import { findFences, isFenceLine, maskCode, maskDrawings } from '$lib/md/fences'
import { t } from '$lib/i18n/index.svelte'

const DAY_MS = 86_400_000

export interface NewNoteInput {
  title?: string
  body?: string
  folderId?: string
  view?: ViewMode
  tags?: string[]
  daily?: string | null
  system?: Note['system']
  template?: Flag
  encrypted?: Flag
  assetRefs?: string[]
}

export function emptyNote(input: NewNoteInput = {}): Note {
  const ts = now()
  return {
    id: uuid(),
    title: input.title ?? '',
    folderId: input.folderId ?? ROOT,
    body: input.body ?? '',
    view: input.view ?? 'doc',
    tags: input.tags ?? [],
    pinned: 0,
    pinnedInFolder: 0,
    order: 0,
    color: null,
    icon: null,
    status: null,
    lang: null,
    template: input.template ?? 0,
    archivedAt: 0,
    deletedAt: 0,
    encrypted: input.encrypted ?? 0,
    ...(input.assetRefs ? { assetRefs: input.assetRefs } : {}),
    daily: input.daily ?? null,
    system: input.system ?? null,
    createdAt: ts,
    updatedAt: ts,
  }
}

export async function createNote(input: NewNoteInput = {}): Promise<Note> {
  const folderId = input.folderId ?? ROOT
  const siblings = await db.notes.where('folderId').equals(folderId).toArray()
  const note = { ...emptyNote(input), order: orderAfterLast(siblings) }
  await db.notes.add(note)
  return note
}

export async function getNote(id: string): Promise<Note | undefined> {
  return db.notes.get(id)
}

export async function updateNote(id: string, patch: Partial<Note>): Promise<void> {
  await db.notes.update(id, { ...patch, updatedAt: now() })
}

/**
 * Writes a note's text in the clear, unless the stored note is encrypted: then
 * nothing is written and this returns false, so the caller seals the text
 * first. Checked in the write itself, whatever the caller believed of the note -
 * plaintext over ciphertext would be readable on disk and never open again.
 */
export async function writePlainText(
  id: string,
  text: Pick<Note, 'title' | 'body' | 'tags'>,
): Promise<boolean> {
  let sealed = false
  await db.notes
    .where('id')
    .equals(id)
    .modify((note) => {
      sealed = note.encrypted === 1
      if (!sealed) Object.assign(note, text, { updatedAt: now() })
    })
  return !sealed
}

/**
 * Changes how a note behaves without counting as an edit: locking, pinning or
 * archiving a note is not writing in it, so it keeps its place in "recently
 * modified". Trashing, restoring and moving one follow the same rule below.
 */
export async function setNoteFlags(
  id: string,
  patch: Pick<Partial<Note>, 'archivedAt' | 'editLock' | 'pinned' | 'pinnedInFolder' | 'template'>,
): Promise<void> {
  await db.notes.update(id, patch)
}

/** Flips a note's pin, wherever the note is - the archive included. */
export async function toggleNotePin(id: string): Promise<void> {
  await db.transaction('rw', db.notes, async () => {
    const note = await db.notes.get(id)
    if (!note || note.deletedAt > 0) return
    // A note pinned the old way, in its folder only, also shows as pinned.
    const pinned = note.pinned === 1 || note.pinnedInFolder === 1
    await db.notes.update(id, { pinned: pinned ? 0 : 1, pinnedInFolder: 0 })
  })
}

/** The notes the app keeps for itself, such as the scratchpad. They appear in no list. */
export async function listSystem(): Promise<Note[]> {
  return db.notes.where('system').above('').toArray()
}

/**
 * Live notes in a folder. Trashed and archived notes are excluded here; the
 * dedicated trash and archive views query them explicitly.
 */
export async function listByFolder(folderId: string): Promise<Note[]> {
  const notes = await db.notes.where('[folderId+deletedAt]').equals([folderId, 0]).toArray()
  return notes.filter((n) => n.archivedAt === 0 && n.system === null)
}

export async function listAll(): Promise<Note[]> {
  const notes = await db.notes.where('deletedAt').equals(0).toArray()
  return notes.filter((n) => n.archivedAt === 0 && n.system === null)
}

export async function listTrashed(): Promise<Note[]> {
  return (await db.notes.where('deletedAt').above(0).toArray()).sort((a, b) => b.deletedAt - a.deletedAt)
}

export async function listArchived(): Promise<Note[]> {
  const notes = await db.notes.where('archivedAt').above(0).toArray()
  return notes.filter((n) => n.deletedAt === 0).sort((a, b) => b.archivedAt - a.archivedAt)
}

/**
 * Moves a note to the trash, and unpins it: a pin says "keep this at hand",
 * which a deleted note no longer is. Returns the note as it was, so an undo can
 * put the pin back.
 */
export async function trashNote(id: string): Promise<Note | undefined> {
  return db.transaction('rw', db.notes, async () => {
    const before = await db.notes.get(id)
    if (!before) return undefined
    await db.notes.update(id, { deletedAt: now(), pinned: 0, pinnedInFolder: 0 })
    return before
  })
}

/**
 * Takes a note out of the trash. Its folder may have been deleted meanwhile, in
 * which case it comes back unfiled rather than inside a folder nobody can open.
 */
export async function restoreNote(
  id: string,
  pins: Partial<Pick<Note, 'pinned' | 'pinnedInFolder'>> = {},
): Promise<void> {
  await db.transaction('rw', db.notes, db.folders, async () => {
    const note = await db.notes.get(id)
    if (!note) return
    const filed = note.folderId === ROOT || (await db.folders.get(note.folderId)) !== undefined
    await db.notes.update(id, {
      pinned: pins.pinned ?? 0,
      pinnedInFolder: pins.pinnedInFolder ?? 0,
      deletedAt: 0,
      ...(filed ? {} : { folderId: ROOT }),
    })
  })
}

export async function deleteNoteForever(id: string): Promise<void> {
  await db.transaction('rw', db.notes, db.versions, async () => {
    await db.versions.where('noteId').equals(id).delete()
    await db.notes.delete(id)
  })
}

export async function emptyTrash(): Promise<number> {
  const trashed = await listTrashed()
  await Promise.all(trashed.map((n) => deleteNoteForever(n.id)))
  return trashed.length
}

/** Drops trashed notes past the retention window. Called once on startup. */
export async function purgeExpiredTrash(retentionDays = TRASH_RETENTION_DAYS): Promise<number> {
  const cutoff = now() - retentionDays * DAY_MS
  const expired = await db.notes.where('deletedAt').between(1, cutoff).toArray()
  await Promise.all(expired.map((n) => deleteNoteForever(n.id)))
  return expired.length
}

/**
 * Moves a note into a folder, optionally between two of its notes.
 *
 * With no neighbours the note lands at the end of the target folder. That order
 * is read from the folder's actual contents: a fixed step would collide with
 * whatever is already there and leave the list in an arbitrary order.
 */
export async function moveNote(
  id: string,
  folderId: string,
  before: string | null,
  after: string | null,
  patch: Partial<Note> = {},
): Promise<void> {
  if (before === null && after === null) {
    const siblings = (await db.notes.where('folderId').equals(folderId).toArray()).filter(
      (n) => n.id !== id,
    )
    await db.notes.update(id, { ...patch, folderId, order: orderAfterLast(siblings) })
    return
  }

  const ids = [before, after].filter((x): x is string => x !== null)
  const neighbours = await db.notes.bulkGet(ids)
  const byId = new Map(neighbours.filter((n): n is Note => !!n).map((n) => [n.id, n]))
  const order = orderBetween(
    before ? (byId.get(before)?.order ?? null) : null,
    after ? (byId.get(after)?.order ?? null) : null,
  )
  await db.notes.update(id, { ...patch, folderId, order })
}

/** Images, in every form a note can hold them. Never words, so never a title or a preview. */
const IMAGES = /!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)/g

/** A link left with no text once the image inside it is taken out. */
const EMPTY_LINKS = /\[\s*\]\([^)\n]*\)/g

function withoutImages(text: string): string {
  return text.replace(IMAGES, ' ').replace(EMPTY_LINKS, ' ')
}

/**
 * The words a note is known by: its own title, or the first line that has any.
 * Empty when there are none, which is what link matching needs - a note called
 * "Untitled" by the interface is not a note titled "Untitled".
 */
export function textTitle(note: Pick<Note, 'title' | 'body'>): string {
  if (note.title.trim()) return note.title.trim()
  for (const line of maskDrawings(note.body).split('\n')) {
    // A fence line is markup, not a title: a note that starts with a board
    // takes its title from the board's first column instead.
    if (isFenceLine(line)) continue
    const words = withoutImages(line)
    const text = words
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, '')
      .trim()
    // Markup that only held an image (a quote mark, a list number) is not a title.
    if (words !== line && !/[\p{L}\p{N}]/u.test(text.replace(/^\d+[.)]/, ''))) continue
    if (text) return text.replace(/\s+/g, ' ').slice(0, 120)
  }
  return ''
}

/** What a note is called on screen: its words, or a name for a note without any. */
export function derivedTitle(note: Pick<Note, 'title' | 'body'>): string {
  const title = textTitle(note)
  if (title) return title
  if (hasImages(note)) return t('common.imageNote')
  const drawing = findFences(note.body).some((fence) => fence.info === 'sketch')
  return t(drawing ? 'blocks.sketch' : 'common.untitled')
}

/** Whether a note shows any picture, stored or linked from the web. */
export function hasImages(note: Pick<Note, 'body'>): boolean {
  return note.body.search(IMAGES) >= 0
}

/** Plain-text preview for note lists, with markdown noise stripped out. */
export function preview(body: string, max = 160): string {
  const text = withoutImages(maskCode(body))
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/gm, '')
    .replace(/\[\[([^\]|]+)(\|[^\]]+)?\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^>\s*\[![a-z]+\]\s*/gim, '')
    .replace(/[*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? text.slice(0, max) + '…' : text
}
