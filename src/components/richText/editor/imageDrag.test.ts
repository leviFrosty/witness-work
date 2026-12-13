import { describe, expect, it } from 'vitest'
import { Schema } from '@tiptap/pm/model'
import { EditorState, NodeSelection } from '@tiptap/pm/state'
import {
  findImageDropTarget,
  moveImageToTarget,
  type BlockCandidate,
  type Rect,
} from '@/components/richText/editor/imageDrag'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    image: {
      group: 'block',
      atom: true,
      attrs: {
        id: { default: null },
        width: { default: 600 },
        height: { default: 800 },
      },
    },
    imageRow: {
      group: 'block',
      content: 'image+',
    },
    text: { group: 'inline' },
  },
})

const img = (id: string) =>
  schema.nodes.image.create({ id, width: 600, height: 800 })
const row = (...ids: string[]) =>
  schema.nodes.imageRow.create(null, ids.map(img))
const para = (value?: string) =>
  schema.nodes.paragraph.create(null, value ? [schema.text(value)] : [])

const rect = (
  left: number,
  top: number,
  width: number,
  height: number
): Rect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
})

function summarize(state: EditorState) {
  const out: (string | string[])[] = []
  state.doc.forEach((node) => {
    if (node.type.name === 'paragraph') out.push(`p:${node.textContent}`)
    else if (node.type.name === 'image') out.push(`img:${node.attrs.id}`)
    else if (node.type.name === 'imageRow') {
      const ids: string[] = []
      node.forEach((child) => {
        ids.push(String(child.attrs.id))
      })
      out.push(ids)
    }
  })
  return out
}

describe('findImageDropTarget', () => {
  const contentRect = { left: 16, right: 359, width: 343 }

  it('targets right/left of a centered portrait image even from empty margin space', () => {
    const img1Rect = rect(120, 60, 135, 180)
    const img2Rect = rect(120, 248, 135, 180)
    const candidates: BlockCandidate[] = [
      { kind: 'other', pos: 0, rect: rect(16, 20, 343, 30) },
      {
        kind: 'image',
        pos: 10,
        rect: img1Rect,
        items: [{ pos: 10, rect: img1Rect }],
      },
      {
        kind: 'image',
        pos: 11,
        rect: img2Rect,
        items: [{ pos: 11, rect: img2Rect }],
      },
    ]
    const source = { pos: 11, blockPos: 11, inRow: false, slot: 0 }

    const right = findImageDropTarget({
      x: 330,
      y: 150,
      source,
      candidates,
      contentRect,
      isRtl: false,
    })
    expect(right).toMatchObject({ kind: 'row', blockPos: 10, slot: 1 })
    expect(right?.indicator.orientation).toBe('vertical')

    const left = findImageDropTarget({
      x: 30,
      y: 150,
      source,
      candidates,
      contentRect,
      isRtl: false,
    })
    expect(left).toMatchObject({ kind: 'row', blockPos: 10, slot: 0 })
    expect(left?.indicator.orientation).toBe('vertical')

    const rtlRight = findImageDropTarget({
      x: 330,
      y: 150,
      source,
      candidates,
      contentRect,
      isRtl: true,
    })
    expect(rtlRight).toMatchObject({ kind: 'row', blockPos: 10, slot: 0 })
  })

  it('targets top/bottom edge as a new row and falls back to new row when row is full', () => {
    const items = [0, 1, 2, 3].map((i) => ({
      pos: 11 + i,
      rect: rect(16 + i * 86, 100, 80, 100),
    }))
    const candidates: BlockCandidate[] = [
      { kind: 'image', pos: 10, rect: rect(16, 100, 343, 100), items },
      {
        kind: 'image',
        pos: 16,
        rect: rect(120, 210, 135, 180),
        items: [{ pos: 16, rect: rect(120, 210, 135, 180) }],
      },
    ]
    const source = { pos: 16, blockPos: 16, inRow: false, slot: 0 }

    const fullRow = findImageDropTarget({
      x: 200,
      y: 130,
      source,
      candidates,
      contentRect,
      isRtl: false,
    })
    expect(fullRow).toMatchObject({
      kind: 'block',
      blockPos: 10,
      side: 'before',
    })
    expect(fullRow?.indicator.orientation).toBe('horizontal')
  })

  it('returns null for no-op drops on self or adjacent same-row slot', () => {
    const items = [
      { pos: 1, rect: rect(16, 100, 165, 180) },
      { pos: 2, rect: rect(190, 100, 165, 180) },
    ]
    const candidates: BlockCandidate[] = [
      { kind: 'image', pos: 0, rect: rect(16, 100, 343, 180), items },
    ]
    const source = { pos: 2, blockPos: 0, inRow: true, slot: 1 }

    expect(
      findImageDropTarget({
        x: 320,
        y: 190,
        source,
        candidates,
        contentRect,
        isRtl: false,
      })
    ).toBeNull()

    expect(
      findImageDropTarget({
        x: 40,
        y: 190,
        source,
        candidates,
        contentRect,
        isRtl: false,
      })
    ).toMatchObject({ kind: 'row', blockPos: 0, slot: 0 })
  })
})

describe('moveImageToTarget', () => {
  it('combines two standalone images side by side into an imageRow', () => {
    const doc = schema.nodes.doc.create(null, [
      para('Top'),
      img('a'),
      img('b'),
      para('Bottom'),
    ])
    const state = EditorState.create({ doc })
    const tr = moveImageToTarget(state, 6, {
      kind: 'row',
      blockPos: 5,
      slot: 1,
      indicator: { orientation: 'vertical', left: 0, top: 0, height: 100 },
    })
    expect(tr).not.toBeNull()
    const next = state.apply(tr!)
    expect(summarize(next)).toEqual(['p:Top', ['a', 'b'], 'p:Bottom'])
    expect(next.selection).toBeInstanceOf(NodeSelection)
    expect((next.selection as NodeSelection).node.attrs.id).toBe('b')
  })

  it('adds a third image into an existing row and supports reordering', () => {
    const doc = schema.nodes.doc.create(null, [row('a', 'b'), img('c'), para()])
    const state = EditorState.create({ doc })
    const tr1 = moveImageToTarget(state, 4, {
      kind: 'row',
      blockPos: 0,
      slot: 1,
      indicator: { orientation: 'vertical', left: 0, top: 0, height: 100 },
    })
    const s1 = state.apply(tr1!)
    expect(summarize(s1)).toEqual([['a', 'c', 'b'], 'p:'])
    expect((s1.selection as NodeSelection).node.attrs.id).toBe('c')

    const tr2 = moveImageToTarget(s1, 3, {
      kind: 'row',
      blockPos: 0,
      slot: 0,
      indicator: { orientation: 'vertical', left: 0, top: 0, height: 100 },
    })
    const s2 = s1.apply(tr2!)
    expect(summarize(s2)).toEqual([['b', 'a', 'c'], 'p:'])
    expect((s2.selection as NodeSelection).node.attrs.id).toBe('b')
  })

  it('pulls an image out of a 2-image row onto its own line and unwraps the remaining image', () => {
    const doc = schema.nodes.doc.create(null, [row('a', 'b'), para()])
    const state = EditorState.create({ doc })
    const tr = moveImageToTarget(state, 2, {
      kind: 'block',
      blockPos: 0,
      side: 'after',
      indicator: { orientation: 'horizontal', left: 0, top: 0, width: 100 },
    })
    const next = state.apply(tr!)
    expect(summarize(next)).toEqual(['img:a', 'img:b', 'p:'])
    expect((next.selection as NodeSelection).node.attrs.id).toBe('b')
  })

  it('builds a 2x2 grid from four images and moves an image between rows', () => {
    const doc = schema.nodes.doc.create(null, [
      row('a', 'b'),
      row('c', 'd'),
      para(),
    ])
    const state = EditorState.create({ doc })
    const tr = moveImageToTarget(state, 6, {
      kind: 'row',
      blockPos: 0,
      slot: 2,
      indicator: { orientation: 'vertical', left: 0, top: 0, height: 100 },
    })
    const next = state.apply(tr!)
    expect(summarize(next)).toEqual([['a', 'b', 'd'], 'img:c', 'p:'])
    expect((next.selection as NodeSelection).node.attrs.id).toBe('d')
  })
})
