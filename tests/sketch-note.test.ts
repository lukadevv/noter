// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { derivedTitle, emptyNote, preview, textTitle } from '$lib/db/repo/notes'
import { countWords } from '$lib/db/repo/activity'
import { maskCode, maskDrawings, wrapFence } from '$lib/md/fences'
import { buildBacklinks, extractTags, extractWikiLinks, renameWikiLinks } from '$lib/md/links'
import { renderMarkdown } from '$lib/md/parse'
import { insertionFor } from '$lib/md/blocks'
import { SearchIndex } from '$lib/search/index'
import { buildContext, matches } from '$lib/search/evaluate'
import { parseQuery } from '$lib/search/query'

const DRAWING = [
  'b1 0 100 160 64 blue Portfolio #finanzas',
  't2 54 200 ink see [[Budget]]\\nand C:\\\\temp',
  'a3 b1 40,60 green 2',
  'p4 red 4 551 401 52 -13 28 -3',
].join('\n')
const sketch = (inner: string) => wrapFence('sketch', inner)
const note = (body: string, title = '') => ({ ...emptyNote({ title }), id: 'n1', body })

describe('a note with a drawing', () => {
  it('keeps every offset when it hides the shapes', () => {
    const body = `intro\n\n${sketch(DRAWING)}\n\nend`
    for (const mask of [maskCode, maskDrawings]) {
      const masked = mask(body)
      expect(masked).toHaveLength(body.length)
      expect(masked.indexOf('Portfolio')).toBe(body.indexOf('Portfolio'))
      expect(masked).not.toMatch(/551|green|b1/)
    }
  })

  it('leaves notes without one, and code that mentions one, alone', () => {
    const plain = 'a sketch of b1 0 0 1 1 blue words'
    expect(maskDrawings(plain)).toBe(plain)
    const code = '````text\n```sketch\nb1 0 0 10 10 blue x\n```\n````'
    expect(maskDrawings(code)).toBe(code)
  })

  it('takes its title from the words, never from the numbers', () => {
    expect(textTitle(note(sketch(DRAWING)))).toBe('Portfolio #finanzas')
    expect(derivedTitle(note(sketch('p4 red 4 551 401 52 -13')))).toBe('Drawing')
    expect(textTitle(note(sketch('p4 red 4 551 401 52 -13')))).toBe('')
    expect(textTitle(note(`${sketch('p4 red 4 5 4')}\n\nAfter it`))).toBe('After it')
  })

  it('previews and counts only words', () => {
    const body = `Title\n\n${sketch(DRAWING)}`
    expect(preview(body)).toContain('Portfolio')
    expect(preview(body)).not.toMatch(/551|green|\d/)
    expect(countWords(maskDrawings(sketch(DRAWING)))).toBe(
      countWords('sketch Portfolio finanzas see Budget and C temp'),
    )
  })

  it('finds tags and links written in boxes', () => {
    expect(extractTags(sketch(DRAWING))).toEqual(['finanzas'])
    expect(extractWikiLinks(sketch(DRAWING)).map((link) => link.target)).toEqual(['Budget'])
    // The arrow and stroke lines hold nothing that looks like either.
    expect(extractTags(sketch('a3 b1 b2 green 2'))).toEqual([])

    const source = note(sketch(DRAWING), 'Plan')
    const backlinks = buildBacklinks([source, { ...note('', 'Budget'), id: 'n2' }], textTitle)
    const context = [...backlinks.values()].flat()[0]!.context
    expect(context).toContain('Budget')
    expect(context).not.toMatch(/\d/)

    const renamed = renameWikiLinks(source.body, 'Budget', 'Money')
    expect(renamed).toBe(source.body.replace('[[Budget]]', '[[Money]]'))
  })

  it('is searched by its words', () => {
    const drawn = note(sketch(DRAWING))
    const index = new SearchIndex()
    index.rebuild([drawn])
    expect(index.search(['portfolio']).map((hit) => hit.id)).toEqual(['n1'])
    expect(index.search(['551'])).toEqual([])

    const found = (query: string) => matches(drawn, parseQuery(query).node, buildContext([]))
    expect(found('portfolio')).toBe(true)
    expect(found('551')).toBe(false)
    expect(found('green')).toBe(false)
    expect(found('view:sketch')).toBe(true)
    expect(found('view:board')).toBe(false)
  })

  it('reads as a picture, with hostile words made harmless', () => {
    const words = '<img src=x onerror=alert(1)><script>alert(2)</script>" onload="x'
    const host = document.createElement('div')
    host.innerHTML = renderMarkdown(
      `before\n\n${sketch(`b1 0 0 400 60 blue ${words}\nt2 0 90 red ok`)}\n\nafter`,
    )
    const svg = host.querySelector('.md-sketch svg.sketch')!
    expect(svg.querySelector('rect.sketch-box')).not.toBeNull()
    expect(svg.querySelector('.sketch-red text')!.textContent).toBe('ok')
    expect(svg.getAttribute('viewBox')).toMatch(/^-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+$/)
    expect(svg.getAttribute('direction')).toBe('ltr')
    expect(host.querySelector('img, script, [onerror], [onload]')).toBeNull()
    expect(svg.textContent!.replace(/\s/g, '')).toContain('<imgsrc=xonerror=alert(1)>')
    expect(host.querySelector('.md-sketch')!.getAttribute('data-line')).toBe('2')
  })

  it('is inserted as an empty block that stands alone', () => {
    const insertion = insertionFor('sketch', { columns: ['a', 'b', 'c'], now: new Date(0) })
    expect(insertion).toMatchObject({ text: '```sketch\n\n```', standalone: true })
    expect(insertion.cursor).toBe(insertion.text.length)
  })
})
