import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildTree,
  createFolder,
  deleteFolder,
  deletionOutcome,
  flattenTree,
  isAncestor,
  neighboursFor,
} from '$lib/db/repo/folders'
import * as notesRepo from '$lib/db/repo/notes'
import { db } from '$lib/db/db'
import { ROOT, type Folder } from '$lib/db/schema'
import { useFreshDb } from './helpers/fresh-db'

function folder(id: string, parentId: string, order: number, collapsed = false): Folder {
  return {
    id,
    name: id,
    parentId,
    icon: 'lucide:folder',
    color: null,
    order,
    collapsed,
    encrypted: 0,
    kdf: null,
    verifier: null,
    createdAt: 0,
    updatedAt: 0,
  }
}

describe('folder tree', () => {
  it('nests children under their parents in order', () => {
    const tree = buildTree([
      folder('b', ROOT, 2000),
      folder('a', ROOT, 1000),
      folder('a2', 'a', 2000),
      folder('a1', 'a', 1000),
    ])

    expect(tree.map((n) => n.id)).toEqual(['a', 'b'])
    expect(tree[0]!.children.map((n) => n.id)).toEqual(['a1', 'a2'])
    expect(tree[0]!.children[0]!.depth).toBe(1)
  })

  it('re-attaches orphans to the root rather than dropping them', () => {
    const tree = buildTree([folder('lost', 'missing-parent', 1000)])
    expect(tree.map((n) => n.id)).toEqual(['lost'])
  })

  it('skips children of collapsed folders when flattening', () => {
    const tree = buildTree([folder('a', ROOT, 1000, true), folder('a1', 'a', 1000)])
    expect(flattenTree(tree).map((n) => n.id)).toEqual(['a'])
    expect(flattenTree(tree, false).map((n) => n.id)).toEqual(['a', 'a1'])
  })
})

describe('isAncestor', () => {
  const folders = [folder('a', ROOT, 1000), folder('b', 'a', 1000), folder('c', 'b', 1000)]

  it('detects transitive ancestry', () => {
    expect(isAncestor(folders, 'a', 'c')).toBe(true)
    expect(isAncestor(folders, 'b', 'c')).toBe(true)
  })

  it('treats a folder as its own ancestor, blocking self-drops', () => {
    expect(isAncestor(folders, 'a', 'a')).toBe(true)
  })

  it('returns false for unrelated folders', () => {
    expect(isAncestor(folders, 'c', 'a')).toBe(false)
  })
})

describe('neighboursFor', () => {
  const siblings = [folder('a', ROOT, 1000), folder('b', ROOT, 2000), folder('c', ROOT, 3000)]

  it('places an item before the first sibling', () => {
    expect(neighboursFor(siblings, 'c', 'a', 'before')).toEqual({
      parentId: ROOT,
      before: null,
      after: 'a',
    })
  })

  it('places an item after the last sibling', () => {
    expect(neighboursFor(siblings, 'a', 'c', 'after')).toEqual({
      parentId: ROOT,
      before: 'c',
      after: null,
    })
  })

  /**
   * The dragged folder is leaving its slot, so counting it as a neighbour would
   * position the item relative to where it no longer is.
   */
  it('ignores the dragged folder when finding neighbours', () => {
    expect(neighboursFor(siblings, 'b', 'c', 'before')).toEqual({
      parentId: ROOT,
      before: 'a',
      after: 'c',
    })
  })

  it('reports the target parent, so a drop reparents as well as reorders', () => {
    const nested = [...siblings, folder('child', 'a', 1000)]
    expect(neighboursFor(nested, 'c', 'child', 'after')?.parentId).toBe('a')
  })

  it('returns null for an unknown target', () => {
    expect(neighboursFor(siblings, 'a', 'missing', 'before')).toBeNull()
  })
})

describe('deleting a folder', () => {
  beforeEach(async () => {
    await useFreshDb('noter-delete-folder')
  })

  it('tells the notes it destroys from those it sends to the trash', async () => {
    const outer = await createFolder({ name: 'Outer' })
    const secret = await createFolder({ name: 'Secret', parentId: outer.id })
    await db.folders.update(secret.id, { encrypted: 1 })
    const open = [
      await notesRepo.createNote({ folderId: outer.id }),
      await notesRepo.createNote({ folderId: outer.id }),
    ]
    const sealed = await notesRepo.createNote({ folderId: secret.id, encrypted: 1 })
    const gone = await notesRepo.createNote({ folderId: outer.id })
    await notesRepo.trashNote(gone.id)

    expect(await deletionOutcome(outer.id)).toEqual({ lost: 1, trashed: 2 })
    expect(await deletionOutcome(secret.id)).toEqual({ lost: 1, trashed: 0 })

    await deleteFolder(outer.id)
    expect((await db.notes.get(open[0]!.id))!.deletedAt).toBeGreaterThan(0)
    expect(await db.notes.get(sealed.id)).toBeUndefined()
    expect(await db.folders.count()).toBe(0)
  })

  it('keeps what was saved in a note while its folder was going', async () => {
    const folder = await createFolder({ name: 'Going' })
    const note = await notesRepo.createNote({ folderId: folder.id, body: 'before' })
    const text = { title: '', body: 'typed at the last moment', tags: [] }

    // Another window saves at every point along the way.
    const deleting = deleteFolder(folder.id)
    let done = false
    void deleting.then(() => (done = true))
    for (let i = 0; !done; i++) {
      await notesRepo.writePlainText(note.id, { ...text, body: `${text.body} ${i}` })
      const saved = `${text.body} ${i}`
      expect((await db.notes.get(note.id))!.body).toBe(saved)
    }

    const after = (await db.notes.get(note.id))!
    expect(after.deletedAt).toBeGreaterThan(0)
    expect(after.body).toContain(text.body)
  })
})
