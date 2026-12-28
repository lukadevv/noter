import { beforeEach, describe, expect, it } from 'vitest'
import { useFreshDb } from './helpers/fresh-db'
import { ROOT } from '$lib/db/schema'
import * as notesRepo from '$lib/db/repo/notes'
import * as foldersRepo from '$lib/db/repo/folders'

describe('note lifecycle', () => {
  beforeEach(async () => {
    await useFreshDb('noter-notes')
  })

  it('creates notes at the end of their folder', async () => {
    const first = await notesRepo.createNote({ title: 'first' })
    const second = await notesRepo.createNote({ title: 'second' })
    expect(second.order).toBeGreaterThan(first.order)
  })

  it('hides trashed notes from the live list and shows them in trash', async () => {
    const note = await notesRepo.createNote({ title: 'doomed' })
    await notesRepo.trashNote(note.id)

    expect(await notesRepo.listAll()).toHaveLength(0)
    const trashed = await notesRepo.listTrashed()
    expect(trashed.map((n) => n.id)).toEqual([note.id])
  })

  it('restores a trashed note', async () => {
    const note = await notesRepo.createNote({ title: 'oops' })
    await notesRepo.trashNote(note.id)
    await notesRepo.restoreNote(note.id)

    expect((await notesRepo.listAll()).map((n) => n.id)).toEqual([note.id])
  })

  it('purges trash past the retention window and keeps the rest', async () => {
    const old = await notesRepo.createNote({ title: 'old' })
    const recent = await notesRepo.createNote({ title: 'recent' })
    const shared = (await import('$lib/db/db')).db
    await shared.notes.update(old.id, { deletedAt: Date.now() - 40 * 86_400_000 })
    await shared.notes.update(recent.id, { deletedAt: Date.now() - 2 * 86_400_000 })

    expect(await notesRepo.purgeExpiredTrash(30)).toBe(1)
    expect((await notesRepo.listTrashed()).map((n) => n.id)).toEqual([recent.id])
  })

  it('deletes a note together with its version history', async () => {
    const shared = (await import('$lib/db/db')).db
    const note = await notesRepo.createNote({ title: 'versioned' })
    await shared.versions.add({
      id: 'v1',
      noteId: note.id,
      title: 'versioned',
      body: 'old',
      createdAt: Date.now(),
    })

    await notesRepo.deleteNoteForever(note.id)
    expect(await shared.versions.where('noteId').equals(note.id).count()).toBe(0)
  })

  it('lists only the notes of the requested folder', async () => {
    const folder = await foldersRepo.createFolder({ name: 'Projects' })
    await notesRepo.createNote({ title: 'inside', folderId: folder.id })
    await notesRepo.createNote({ title: 'outside' })

    const inFolder = await notesRepo.listByFolder(folder.id)
    expect(inFolder.map((n) => n.title)).toEqual(['inside'])
    expect((await notesRepo.listByFolder(ROOT)).map((n) => n.title)).toEqual(['outside'])
  })

  it('moves a folder subtree to trash instead of destroying it', async () => {
    const parent = await foldersRepo.createFolder({ name: 'Parent' })
    const child = await foldersRepo.createFolder({ name: 'Child', parentId: parent.id })
    const note = await notesRepo.createNote({ title: 'nested', folderId: child.id })

    await foldersRepo.deleteFolder(parent.id)

    expect(await foldersRepo.allFolders()).toHaveLength(0)
    const trashed = await notesRepo.listTrashed()
    expect(trashed.map((n) => n.id)).toEqual([note.id])
  })

  it('appends a moved note after the folder it lands in', async () => {
    const folder = await foldersRepo.createFolder({ name: 'Target' })
    const first = await notesRepo.createNote({ title: 'first', folderId: folder.id })
    const second = await notesRepo.createNote({ title: 'second', folderId: folder.id })
    const incoming = await notesRepo.createNote({ title: 'incoming' })

    // No neighbours given: a fixed step would collide with what is already
    // there and leave the list in an arbitrary order.
    await notesRepo.moveNote(incoming.id, folder.id, null, null)

    const inFolder = (await notesRepo.listByFolder(folder.id)).sort((a, b) => a.order - b.order)
    expect(inFolder.map((n) => n.title)).toEqual(['first', 'second', 'incoming'])
    expect(inFolder[2]!.order).toBeGreaterThan(second.order)
    expect(second.order).toBeGreaterThan(first.order)
  })

  it('places a moved note between two neighbours', async () => {
    const folder = await foldersRepo.createFolder({ name: 'Target' })
    const first = await notesRepo.createNote({ title: 'first', folderId: folder.id })
    const second = await notesRepo.createNote({ title: 'second', folderId: folder.id })
    const incoming = await notesRepo.createNote({ title: 'incoming' })

    await notesRepo.moveNote(incoming.id, folder.id, first.id, second.id)

    const placed = (await notesRepo.listByFolder(folder.id)).sort((a, b) => a.order - b.order)
    expect(placed.map((n) => n.title)).toEqual(['first', 'incoming', 'second'])
  })
})

describe('pins', () => {
  beforeEach(async () => {
    await useFreshDb('noter-pins')
  })

  const read = async (id: string) => (await notesRepo.getNote(id))!

  it('takes the pin off a note moved to the trash', async () => {
    const note = await notesRepo.createNote({ title: 'pinned' })
    await notesRepo.toggleNotePin(note.id)
    expect((await read(note.id)).pinned).toBe(1)

    const before = await notesRepo.trashNote(note.id)
    expect(before?.pinned).toBe(1)
    expect((await read(note.id)).pinned).toBe(0)
  })

  it('puts the pin back only when the trashing is undone', async () => {
    const note = await notesRepo.createNote({ title: 'pinned' })
    await notesRepo.toggleNotePin(note.id)
    const before = await notesRepo.trashNote(note.id)

    await notesRepo.restoreNote(note.id, { pinned: before?.pinned })
    expect((await read(note.id)).pinned).toBe(1)

    // Restored later from the trash, it is an ordinary note.
    await notesRepo.trashNote(note.id)
    await notesRepo.restoreNote(note.id)
    expect((await read(note.id)).pinned).toBe(0)
  })

  it('pins an archived note, and never a trashed one', async () => {
    const shared = (await import('$lib/db/db')).db
    const note = await notesRepo.createNote({ title: 'kept' })
    await shared.notes.update(note.id, { archivedAt: Date.now() })
    await notesRepo.toggleNotePin(note.id)
    expect((await read(note.id)).pinned).toBe(1)

    await notesRepo.trashNote(note.id)
    await notesRepo.toggleNotePin(note.id)
    expect((await read(note.id)).pinned).toBe(0)
  })

  it('does not count pinning as an edit', async () => {
    const shared = (await import('$lib/db/db')).db
    const note = await notesRepo.createNote({ title: 'old' })
    await shared.notes.update(note.id, { updatedAt: 1000 })
    await notesRepo.toggleNotePin(note.id)
    expect((await read(note.id)).updatedAt).toBe(1000)
  })

  it('does not count trashing, restoring, archiving or moving as an edit', async () => {
    const shared = (await import('$lib/db/db')).db
    const folder = await foldersRepo.createFolder({ name: 'Somewhere' })
    const note = await notesRepo.createNote({ title: 'old' })
    await shared.notes.update(note.id, { updatedAt: 1000 })

    await notesRepo.trashNote(note.id)
    expect((await read(note.id)).updatedAt).toBe(1000)
    await notesRepo.restoreNote(note.id)
    await notesRepo.setNoteFlags(note.id, { archivedAt: Date.now() })
    await notesRepo.setNoteFlags(note.id, { archivedAt: 0 })
    await notesRepo.moveNote(note.id, folder.id, null, null)
    expect(await read(note.id)).toMatchObject({ updatedAt: 1000, deletedAt: 0, folderId: folder.id })
    await foldersRepo.deleteFolder(folder.id)
    expect((await read(note.id)).updatedAt).toBe(1000)
  })

  it('takes the pin off notes trashed with their folder', async () => {
    const folder = await foldersRepo.createFolder({ name: 'Doomed' })
    const note = await notesRepo.createNote({ title: 'inside', folderId: folder.id })
    await notesRepo.toggleNotePin(note.id)
    await foldersRepo.deleteFolder(folder.id)
    const after = await read(note.id)
    expect(after.deletedAt).toBeGreaterThan(0)
    expect(after.pinned).toBe(0)
  })

  it('restores a note whose folder is gone as unfiled', async () => {
    const folder = await foldersRepo.createFolder({ name: 'Gone' })
    const note = await notesRepo.createNote({ title: 'survivor', folderId: folder.id })
    // Trashed first, so deleting the folder leaves the note pointing at it.
    await notesRepo.trashNote(note.id)
    await foldersRepo.deleteFolder(folder.id)
    await notesRepo.restoreNote(note.id)
    expect((await read(note.id)).folderId).toBe(ROOT)
  })
})

describe('note text helpers', () => {
  const IMG = '![[img:0b6f1c1e-7f0e-4c0e-9d6c-0f1f2a3b4c5d]]'
  const title = (body: string, own = '') => notesRepo.derivedTitle({ title: own, body })

  it('never shows an image reference as the title', () => {
    expect(title(`${IMG}\n\nHoliday plan`)).toBe('Holiday plan')
    expect(title(`${IMG}\n${IMG}\n# Heading`)).toBe('Heading')
    expect(title(`${IMG} caption beside it`)).toBe('caption beside it')
    expect(title(`before ${IMG} after`)).toBe('before after')
    expect(title(`- ${IMG}\n> ${IMG}\n1. ${IMG}\nWords`)).toBe('Words')
    expect(title('![photo](https://example.com/a.png)\nWords')).toBe('Words')
    expect(title('[![badge](https://example.com/b.svg)](https://example.com)\nWords')).toBe('Words')
    expect(title('![uploading…]()\nWords')).toBe('Words')
    expect(title(IMG, 'My own title')).toBe('My own title')
  })

  it('names a note that only holds images', () => {
    expect(title(IMG)).toBe('Image')
    expect(title(`\n${IMG}\n\n${IMG}\n`)).toBe('Image')
    // Links have nothing to match it by, so it is not "titled" Image.
    expect(notesRepo.textTitle({ title: '', body: IMG })).toBe('')
    expect(notesRepo.textTitle({ title: '', body: '' })).toBe('')
  })

  it('leaves images out of previews, whichever way they are written', () => {
    expect(notesRepo.preview(`${IMG}\n\nWords ![alt](https://example.com/a.png) here`)).toBe('Words here')
    expect(notesRepo.preview('[![badge](b.svg)](https://example.com) Words')).toBe('Words')
    expect(notesRepo.preview(IMG)).toBe('')
  })

  it('falls back to the first meaningful line for a title', () => {
    expect(notesRepo.derivedTitle({ title: '', body: '# Heading\nrest' })).toBe('Heading')
    expect(notesRepo.derivedTitle({ title: '', body: '\n\n- [ ] a task' })).toBe('a task')
    expect(notesRepo.derivedTitle({ title: '  ', body: '   ' })).toBe('Untitled')
    expect(notesRepo.derivedTitle({ title: 'Explicit', body: '# Heading' })).toBe('Explicit')
  })

  it('strips markdown noise out of previews', () => {
    const body = '# Title\n\n![[img:abc]]\n\n- [x] **done** and `code`\n\n[[Another note]]'
    const result = notesRepo.preview(body)
    expect(result).not.toContain('![[')
    expect(result).not.toContain('**')
    expect(result).toContain('done')
    expect(result).toContain('Another note')
  })

  it('truncates long previews', () => {
    expect(notesRepo.preview('x'.repeat(500), 40)).toHaveLength(41)
  })
})
