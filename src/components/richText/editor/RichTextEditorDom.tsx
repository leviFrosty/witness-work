'use dom'

import { useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react'
import {
  useDOMImperativeHandle,
  type DOMImperativeFactory,
  type DOMProps,
} from 'expo/dom'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Image from '@tiptap/extension-image'
import { CharacterCount, Placeholder } from '@tiptap/extensions'
import {
  Extension,
  Node as TiptapNode,
  type NodeViewRenderer,
} from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import {
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
} from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  EMBEDDED_NOTE_MAX_HEIGHT,
  EMBEDDED_NOTE_MIN_HEIGHT,
  NOTE_GUTTER,
  NOTE_MAX_WIDTH,
  type EditorCommand,
  type EditorFormatState,
  type EditorImageFile,
  type EditorImageSource,
  type EditorSetup,
} from '@/components/richText/editor/editorProtocol'
import { attachImageDrag } from '@/components/richText/editor/imageDrag'
import {
  pastedImageFiles,
  transferHasFiles,
} from '@/components/richText/editor/pastedImages'
import {
  DEFAULT_IMAGE_MAX_HEIGHT,
  IMAGE_ROW_GAP,
  MAX_IMAGES_PER_ROW,
  computeImageRowLayout,
  toEditorDoc,
} from '@/lib/richText/imageLayout'
import {
  MIN_IMAGE_SCALE,
  normalizeImageScale,
  snapImageScale,
} from '@/lib/richText/imageScale'
import { textDirection } from '@/lib/textDirection'
import type { RichTextDoc } from '@/types/richText'

export type BridgeValue = Parameters<DOMImperativeFactory[string]>[number]

export type RichTextEditorHandle = DOMImperativeFactory & {
  run: (command: BridgeValue) => void
}

type Props = {
  ref?: Ref<RichTextEditorHandle>
  dom?: DOMProps
  getSetup: () => Promise<EditorSetup>
  onReady: () => Promise<void>
  onChange: (doc: Record<string, unknown>) => Promise<void>
  onFormatState: (state: EditorFormatState) => Promise<void>
  onSubmit: () => Promise<void>

  onImageFiles: (
    files: EditorImageFile[],
    source: EditorImageSource,
    imagesInNote: number
  ) => Promise<void>

  onImageHandles: (rects: number[][]) => Promise<void>
}

const CHANGE_DEBOUNCE_MS = 300

const EMBEDDED_CLASS = 'note-embedded'

const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] }
const SELECTION_PREFILL_CHARS = 200

const imageSources = new Map<string, string>()
const imageElements = new Map<string, Set<HTMLImageElement>>()

const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right']

function contentWidth(element: HTMLElement | null): number {
  if (!element) return 0
  const style = getComputedStyle(element)
  return (
    element.clientWidth -
    parseFloat(style.paddingLeft) -
    parseFloat(style.paddingRight)
  )
}

function imageWidth(attrs: Record<string, unknown>): string {
  const scale = normalizeImageScale(attrs.scale)
  if (scale) return `${scale * 100}%`
  const ratio = Number(attrs.width) / Number(attrs.height)
  return ratio < 1
    ? `min(100%, ${Math.round(DEFAULT_IMAGE_MAX_HEIGHT * ratio)}px)`
    : '100%'
}

const handles = {
  frame: null as HTMLElement | null,
  report: (_rects: number[][]) => {},
  sent: '',
  pending: 0,
}

function reportHandles() {
  if (handles.pending) return
  handles.pending = requestAnimationFrame(() => {
    handles.pending = 0
    const rects = handles.frame
      ? Array.from(
          handles.frame.querySelectorAll('.note-image-handle'),
          (handle) => {
            const box = handle.getBoundingClientRect()
            return [box.left, box.top, box.width, box.height].map(Math.round)
          }
        )
      : []
    const key = JSON.stringify(rects)
    if (key === handles.sent) return
    handles.sent = key
    handles.report(rects)
  })
}

let photoMissingText = ''

function showImage(img: HTMLImageElement, src: string | undefined) {
  if (src) img.src = src
  else img.removeAttribute('src')
  setMissing(img, !src)
}

function setMissing(img: HTMLImageElement, missing: boolean) {
  const frame = img.parentElement
  if (!frame) return
  frame.classList.toggle('missing', missing)
  frame.querySelector('.note-image-missing')?.remove()
  if (!missing) return
  const label = document.createElement('div')
  label.className = 'note-image-missing'
  label.setAttribute('role', 'img')
  label.setAttribute('aria-label', photoMissingText)
  label.textContent = photoMissingText
  frame.insertBefore(label, img.nextSibling)
}

const imageView: NodeViewRenderer = ({ node, getPos, editor }) => {
  let current = node
  let isDragging = false
  const id = String(node.attrs.id)
  const frame = document.createElement('div')
  frame.className = 'note-image'
  frame.style.setProperty('--note-image-width', imageWidth(node.attrs))
  const img = document.createElement('img')
  img.setAttribute('data-note-image', id)
  img.style.aspectRatio = `${node.attrs.width} / ${node.attrs.height}`
  img.draggable = false
  frame.append(img)
  showImage(img, imageSources.get(id))

  img.addEventListener('error', () => {
    if (img.hasAttribute('src')) setMissing(img, true)
  })
  img.addEventListener('load', () => setMissing(img, false))
  const set = imageElements.get(id) ?? new Set()
  set.add(img)
  imageElements.set(id, set)

  const detachDrag = attachImageDrag({
    frame,
    img,
    getPos: () => {
      const pos = getPos()
      return typeof pos === 'number' ? pos : undefined
    },
    getView: () => editor.view,
    isEditable: () => editor.isEditable,
    onDragChange: (dragging) => {
      isDragging = dragging
      reportHandles()
    },
  })

  const applyRowPreview = (
    rowEl: HTMLElement,
    siblings: { width: number; height: number; scale?: number }[],
    childIndex: number,
    previewScale: number | undefined
  ) => {
    const next = siblings.map((item, i) =>
      i === childIndex ? { ...item, scale: previewScale } : item
    )
    const layout = computeImageRowLayout(next)
    rowEl.style.width =
      layout.maxWidthPx !== null
        ? `min(100%, ${layout.maxWidthPx}px)`
        : layout.widthPercent !== null
          ? `${layout.widthPercent}%`
          : '100%'
    const children = Array.from(rowEl.children).filter(
      (el): el is HTMLElement => el.classList.contains('note-image')
    )
    children.forEach((child, i) => {
      const weight = layout.weights[i]
      if (weight !== undefined) {
        child.style.setProperty('--note-image-flex', String(weight))
      }
    })
  }

  const commit = (scale: number) => {
    const pos = getPos()
    if (typeof pos !== 'number' || current.attrs.scale === scale) {
      frame.style.setProperty('--note-image-width', imageWidth(current.attrs))
      return
    }
    const $pos = editor.state.doc.resolve(pos)
    const inRow = $pos.parent.type.name === 'imageRow'
    editor
      .chain()
      .command(({ tr }) => {
        if (!inRow) {
          tr.setNodeMarkup(pos, undefined, { ...current.attrs, scale })
          return true
        }
        const rowNode = $pos.parent
        const rowStart = $pos.start($pos.depth)
        const targetIndex = $pos.index($pos.depth)
        const children: { node: ProseMirrorNode; pos: number }[] = []
        rowNode.forEach((child, offset) => {
          children.push({ node: child, pos: rowStart + offset })
        })

        const otherScaled = children
          .map((entry, idx) => ({
            idx,
            scale: normalizeImageScale(entry.node.attrs.scale),
          }))
          .filter(
            (entry): entry is { idx: number; scale: number } =>
              entry.idx !== targetIndex && entry.scale !== undefined
          )
        const otherUnscaledCount = children.length - 1 - otherScaled.length
        const budget = Math.max(
          0,
          1 - scale - otherUnscaledCount * MIN_IMAGE_SCALE
        )
        const otherScaledSum = otherScaled.reduce((s, e) => s + e.scale, 0)

        tr.setNodeMarkup(pos, undefined, { ...current.attrs, scale })
        if (otherScaledSum > budget && otherScaledSum > 0) {
          const factor = budget / otherScaledSum
          for (const entry of otherScaled) {
            const adjusted =
              normalizeImageScale(
                Math.max(MIN_IMAGE_SCALE, entry.scale * factor)
              ) ?? MIN_IMAGE_SCALE
            const child = children[entry.idx]
            if (adjusted !== child.node.attrs.scale) {
              tr.setNodeMarkup(child.pos, undefined, {
                ...child.node.attrs,
                scale: adjusted,
              })
            }
          }
        }
        return true
      })
      .setNodeSelection(pos)
      .run()
  }

  const startResize = (
    event: PointerEvent,
    handle: HTMLElement,
    side: 1 | -1
  ) => {
    const rowEl = frame.parentElement?.classList.contains('note-image-row')
      ? frame.parentElement
      : null
    const available = contentWidth(
      rowEl ? rowEl.parentElement : frame.parentElement
    )
    if (!editor.isEditable || !event.isPrimary || !available) return
    event.preventDefault()
    event.stopPropagation()
    handle.setPointerCapture(event.pointerId)
    const startWidth = frame.getBoundingClientRect().width
    const startX = event.clientX
    let scale: number | null = null

    let rowSiblings:
      | { width: number; height: number; scale?: number }[]
      | null = null
    let rowChildIndex = -1
    if (rowEl) {
      const pos = getPos()
      if (typeof pos === 'number') {
        const $pos = editor.state.doc.resolve(pos)
        if ($pos.parent.type.name === 'imageRow') {
          rowChildIndex = $pos.index($pos.depth)
          rowSiblings = []
          $pos.parent.forEach((child) => {
            rowSiblings!.push({
              width: Number(child.attrs.width),
              height: Number(child.attrs.height),
              scale: normalizeImageScale(child.attrs.scale),
            })
          })
        }
      }
    }

    const maxRowScale = rowSiblings
      ? Math.max(
          MIN_IMAGE_SCALE,
          1 - (rowSiblings.length - 1) * MIN_IMAGE_SCALE
        )
      : 1

    frame.classList.add('resizing')
    const move = (moved: PointerEvent) => {
      const multiplier = rowEl ? 1 : 2
      const width = startWidth + multiplier * side * (moved.clientX - startX)
      const snapped = snapImageScale(width / available)
      scale = rowEl ? Math.min(maxRowScale, snapped) : snapped
      if (rowEl && rowSiblings && rowChildIndex !== -1) {
        applyRowPreview(rowEl, rowSiblings, rowChildIndex, scale)
      } else {
        frame.style.setProperty('--note-image-width', `${scale * 100}%`)
      }
    }
    const end = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      frame.classList.remove('resizing')

      if (scale !== null) {
        commit(scale)
      } else if (rowEl && rowSiblings && rowChildIndex !== -1) {
        applyRowPreview(
          rowEl,
          rowSiblings,
          rowChildIndex,
          normalizeImageScale(current.attrs.scale)
        )
      }
      reportHandles()
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }

  for (const corner of CORNERS) {
    const handle = document.createElement('div')
    handle.className = `note-image-handle ${corner}`
    handle.setAttribute('aria-hidden', 'true')
    const side = corner.endsWith('right') ? 1 : -1
    handle.addEventListener('pointerdown', (event) =>
      startResize(event, handle, side)
    )
    frame.append(handle)
  }

  return {
    dom: frame,
    update: (next) => {
      if (next.type !== current.type || next.attrs.id !== current.attrs.id) {
        return false
      }
      current = next
      frame.style.setProperty('--note-image-width', imageWidth(next.attrs))
      return true
    },

    selectNode: () => {
      frame.classList.add('ProseMirror-selectednode')
      handles.frame = frame
      reportHandles()
    },
    deselectNode: () => {
      frame.classList.remove('ProseMirror-selectednode')
      if (handles.frame === frame) handles.frame = null
      reportHandles()
    },
    stopEvent: (event) =>
      isDragging ||
      event.type === 'dragstart' ||
      (event.type === 'mousedown' &&
        frame.classList.contains('ProseMirror-selectednode')) ||
      (event.target instanceof Element &&
        event.target.closest('.note-image-handle') !== null),
    destroy: () => {
      detachDrag()
      imageElements.get(id)?.delete(img)
      if (handles.frame === frame) handles.frame = null
      reportHandles()
    },
  }
}

const NoteImage = Image.extend({
  draggable: false,
  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-note-image'),
      },
      width: { default: null },
      height: { default: null },
      scale: {
        default: null,
        parseHTML: (element) =>
          normalizeImageScale(Number(element.getAttribute('data-scale'))) ??
          null,
      },
    }
  },

  parseHTML() {
    return [{ tag: 'img[data-note-image]' }]
  },
  renderHTML({ node }) {
    return [
      'img',
      {
        'data-note-image': node.attrs.id,
        ...(node.attrs.scale ? { 'data-scale': String(node.attrs.scale) } : {}),
        src: imageSources.get(node.attrs.id) ?? '',
        width: node.attrs.width,
        height: node.attrs.height,
      },
    ]
  },
  addNodeView() {
    return imageView
  },
}).configure({ inline: false, allowBase64: false })

function imageRowDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'imageRow') return true
    const images: { width: number; height: number; scale?: number }[] = []
    const positions: { pos: number; size: number }[] = []
    node.forEach((child, offset) => {
      images.push({
        width: Number(child.attrs.width),
        height: Number(child.attrs.height),
        scale: normalizeImageScale(child.attrs.scale),
      })
      positions.push({ pos: pos + 1 + offset, size: child.nodeSize })
    })
    const layout = computeImageRowLayout(images)
    const rowWidth =
      layout.maxWidthPx !== null
        ? `min(100%, ${layout.maxWidthPx}px)`
        : layout.widthPercent !== null
          ? `${layout.widthPercent}%`
          : '100%'
    decorations.push(
      Decoration.node(pos, pos + node.nodeSize, { style: `width:${rowWidth};` })
    )
    positions.forEach((entry, index) => {
      const weight = layout.weights[index]
      if (weight !== undefined) {
        decorations.push(
          Decoration.node(entry.pos, entry.pos + entry.size, {
            style: `;--note-image-flex:${weight};`,
          })
        )
      }
    })
    return false
  })
  return DecorationSet.create(doc, decorations)
}

const imageRowLayoutKey = new PluginKey<DecorationSet>('noteImageRowLayout')

const NoteImageRow = TiptapNode.create({
  name: 'imageRow',
  group: 'block',
  content: 'image+',
  selectable: false,
  isolating: false,
  draggable: false,
  parseHTML() {
    return [{ tag: 'div.note-image-row' }]
  },
  renderHTML() {
    return ['div', { class: 'note-image-row' }, 0]
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor
        const { selection } = state
        if (
          !(selection instanceof NodeSelection) ||
          selection.node.type.name !== 'image'
        ) {
          return false
        }
        const $from = selection.$from
        if ($from.parent.type.name !== 'imageRow') return false
        const afterPos = $from.after($from.depth)
        const tr = state.tr.insert(
          afterPos,
          state.schema.nodes.paragraph.create()
        )
        tr.setSelection(TextSelection.create(tr.doc, afterPos + 1))
        view.dispatch(tr.scrollIntoView())
        return true
      },
    }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: imageRowLayoutKey,
        state: {
          init: (_, state) => imageRowDecorations(state.doc),
          apply: (tr, prev) =>
            tr.docChanged ? imageRowDecorations(tr.doc) : prev,
        },
        props: {
          decorations: (state) => imageRowLayoutKey.getState(state),
        },
        appendTransaction: (transactions, _old, state) => {
          if (!transactions.some((tr) => tr.docChanged)) return null
          const fixes: {
            from: number
            to: number
            nodes: ProseMirrorNode[]
          }[] = []
          const rowType = state.schema.nodes.imageRow
          state.doc.descendants((node, pos) => {
            if (node.type.name !== 'imageRow') return true
            if (node.childCount === 0) {
              fixes.push({ from: pos, to: pos + node.nodeSize, nodes: [] })
            } else if (node.childCount === 1) {
              fixes.push({
                from: pos,
                to: pos + node.nodeSize,
                nodes: [node.firstChild!],
              })
            } else if (node.childCount > MAX_IMAGES_PER_ROW) {
              const children: ProseMirrorNode[] = []
              node.forEach((child) => {
                children.push(child)
              })
              const chunks: ProseMirrorNode[] = []
              for (let i = 0; i < children.length; i += MAX_IMAGES_PER_ROW) {
                const slice = children.slice(i, i + MAX_IMAGES_PER_ROW)
                chunks.push(
                  slice.length === 1 ? slice[0] : rowType.create(null, slice)
                )
              }
              fixes.push({ from: pos, to: pos + node.nodeSize, nodes: chunks })
            }
            return false
          })
          if (!fixes.length) return null
          const tr = state.tr
          for (let i = fixes.length - 1; i >= 0; i--) {
            const fix = fixes[i]
            if (!fix.nodes.length) tr.delete(fix.from, fix.to)
            else tr.replaceWith(fix.from, fix.to, fix.nodes)
          }
          return tr
        },
      }),
    ]
  },
})

const DIRECTED_NODES = new Set(['paragraph', 'heading', 'listItem', 'taskItem'])

function collectDirections(
  node: ProseMirrorNode,
  contentStart: number,
  decorations: Decoration[]
): 'ltr' | 'rtl' | undefined {
  if (node.isTextblock) return textDirection(node.textContent)
  let first: 'ltr' | 'rtl' | undefined
  node.forEach((child, offset) => {
    const pos = contentStart + offset
    const dir = collectDirections(child, pos + 1, decorations)
    if (dir && DIRECTED_NODES.has(child.type.name)) {
      decorations.push(Decoration.node(pos, pos + child.nodeSize, { dir }))
    }
    first ??= dir
  })
  return first
}

function textDirections(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  collectDirections(doc, 0, decorations)
  return DecorationSet.create(doc, decorations)
}

const textDirectionsKey = new PluginKey<DecorationSet>('noteTextDirections')

const TextDirections = Extension.create({
  name: 'noteTextDirections',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: textDirectionsKey,
        state: {
          init: (_, state) => textDirections(state.doc),
          apply: (tr, directions) =>
            tr.docChanged ? textDirections(tr.doc) : directions,
        },
        props: {
          decorations: (state) => textDirectionsKey.getState(state),
        },
      }),
    ]
  },
})

type DocJson = { content?: { type?: string }[] }

const isImageBlockType = (type: string | undefined) =>
  type === 'image' || type === 'imageRow'

function withTrailingParagraph<T extends DocJson>(doc: T): T {
  const last = doc.content?.[doc.content.length - 1]
  if (!isImageBlockType(last?.type)) return doc
  return { ...doc, content: [...doc.content!, { type: 'paragraph' }] }
}

const TrailingParagraph = Extension.create({
  name: 'noteTrailingParagraph',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('noteTrailingParagraph'),
        appendTransaction: (transactions, _old, state) => {
          if (!transactions.some((tr) => tr.docChanged)) return null
          const { doc, schema } = state
          if (!isImageBlockType(doc.lastChild?.type.name)) return null
          return state.tr.insert(
            doc.content.size,
            schema.nodes.paragraph.create()
          )
        },
      }),
    ]
  },
})

const SubmitShortcut = Extension.create<{ onSubmit: () => void }>({
  name: 'noteSubmitShortcut',
  priority: 1000,
  addOptions() {
    return { onSubmit: () => {} }
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Enter': () => {
        this.options.onSubmit()
        return true
      },
    }
  },
})

function setImageSource(id: string, src: string) {
  imageSources.set(id, src)
  for (const img of imageElements.get(id) ?? []) showImage(img, src)
}

function formatState(editor: Editor): EditorFormatState {
  const { from, to, empty } = editor.state.selection
  const images = countImages(editor.state.doc)
  const can = editor.can()
  return {
    focused: editor.isFocused,
    bold: editor.isActive('bold'),
    italic: editor.isActive('italic'),
    underline: editor.isActive('underline'),
    strike: editor.isActive('strike'),
    block: editor.isActive('heading', { level: 1 })
      ? 'heading1'
      : editor.isActive('heading', { level: 2 })
        ? 'heading2'
        : 'paragraph',
    list: editor.isActive('taskList')
      ? 'taskList'
      : editor.isActive('orderedList')
        ? 'orderedList'
        : editor.isActive('bulletList')
          ? 'bulletList'
          : null,
    link: (editor.getAttributes('link').href as string | undefined) ?? null,
    selection: empty
      ? ''
      : editor.state.doc
          .textBetween(from, to, ' ')
          .slice(0, SELECTION_PREFILL_CHARS),
    canIndent: can.sinkListItem('listItem') || can.sinkListItem('taskItem'),
    canOutdent: can.liftListItem('listItem') || can.liftListItem('taskItem'),
    canUndo: can.undo(),
    canRedo: can.redo(),
    images,
  }
}

function runCommand(editor: Editor, command: EditorCommand) {
  const chain = () => editor.chain().focus()
  switch (command.type) {
    case 'focus':
      editor.commands.focus(command.at ?? null)
      return
    case 'blur':
      editor.commands.blur()
      return
    case 'flush':
      return
    case 'toggleMark':
      chain().toggleMark(command.mark).run()
      return
    case 'setBlock':
      if (command.block === 'paragraph') chain().setParagraph().run()
      else {
        chain()
          .toggleHeading({ level: command.block === 'heading1' ? 1 : 2 })
          .run()
      }
      return
    case 'toggleList':
      if (command.list === 'bulletList') chain().toggleBulletList().run()
      else if (command.list === 'orderedList') chain().toggleOrderedList().run()
      else chain().toggleTaskList().run()
      return
    case 'indent':
      if (!chain().sinkListItem('listItem').run()) {
        chain().sinkListItem('taskItem').run()
      }
      return
    case 'outdent':
      if (!chain().liftListItem('listItem').run()) {
        chain().liftListItem('taskItem').run()
      }
      return
    case 'setLink': {
      const { href, text } = command
      if (editor.isActive('link')) {
        chain().extendMarkRange('link').setLink({ href }).run()
      } else if (editor.state.selection.empty) {
        const label = text?.trim() || href
        chain()
          .insertContent({
            type: 'text',
            text: label,
            marks: [{ type: 'link', attrs: { href } }],
          })
          .unsetMark('link')
          .insertContent({ type: 'text', text: ' ' })
          .run()
      } else {
        chain().setLink({ href }).run()
      }
      return
    }
    case 'unsetLink':
      chain().extendMarkRange('link').unsetLink().run()
      return
    case 'insertImage': {
      setImageSource(command.image.id, command.src)
      const { selection } = editor.state
      if (
        selection instanceof NodeSelection &&
        selection.node.type.name === 'image'
      ) {
        const $from = selection.$from
        const afterPos =
          $from.parent.type.name === 'imageRow'
            ? $from.after($from.depth)
            : selection.to
        chain()
          .insertContentAt(afterPos, [
            { type: 'image', attrs: command.image },
            { type: 'paragraph' },
          ])
          .run()
        return
      }
      chain()
        .insertContent([
          { type: 'image', attrs: command.image },
          { type: 'paragraph' },
        ])
        .run()
      return
    }
    case 'undo':
      chain().undo().run()
      return
    case 'redo':
      chain().redo().run()
      return
  }
}

function fontFaces(setup: EditorSetup): string {
  const faces: [string | undefined, number, string][] = [
    [setup.fonts.regular, 400, 'normal'],
    [setup.fonts.bold, 700, 'normal'],
    [setup.fonts.italic, 400, 'italic'],
    [setup.fonts.boldItalic, 700, 'italic'],
  ]
  return faces
    .filter(([src]) => src)
    .map(
      ([src, weight, style]) =>
        `@font-face{font-family:NoteInter;src:url("${src}");font-weight:${weight};font-style:${style};}`
    )
    .join('')
}

function styles(setup: EditorSetup): string {
  const t = setup.theme

  const inlineScroll = setup.inline
    ? 'div:has(>.ProseMirror){height:100%;overflow-y:auto;}\n'
    : ''
  const typography = `color:${t.text};font-family:NoteInter,-apple-system,system-ui,Roboto,sans-serif;font-size:${t.fontSize}px;line-height:1.45;`
  const page = setup.embedded
    ? ''
    : `/* expo/dom's #root is a flex row, which shrinks the note to its widest line; as a column the note fills the width, so right-aligned text and lists sit at the edge and a resized photo's share is of the whole width, as when the note is shown. */
#root{flex-direction:column;}
html,body{margin:0;padding:0;min-height:100%;overflow-x:hidden;background:${t.background};-webkit-text-size-adjust:100%;}
body{${typography}-webkit-tap-highlight-color:transparent;}
`
  const embedded = setup.embedded
    ? `/* In a form the note is one field among others: it grows with its text up to a limit and scrolls past it, and it styles only itself, never the page around it. The selectors outrank the full-screen editor's, whose style sheet can be on the page at the same time. */
div.${EMBEDDED_CLASS}:has(>.ProseMirror){height:auto;max-height:${EMBEDDED_NOTE_MAX_HEIGHT}px;overflow-x:hidden;overflow-y:auto;}
.${EMBEDDED_CLASS} .ProseMirror{min-height:${EMBEDDED_NOTE_MIN_HEIGHT}px;padding:12px ${NOTE_GUTTER}px;${typography}}
`
    : ''
  return `${fontFaces(setup)}
:root{color-scheme:${t.scheme};}
${page}/* Tiptap's own base rules. It doesn't write them itself (\`injectCSS: false\`): the web's CSP refuses a \`<style>\` filled through \`innerHTML\` (ADR 0037 §5). They come before the note's, as Tiptap's did. */
.ProseMirror{position:relative;word-wrap:break-word;white-space:pre-wrap;white-space:break-spaces;-webkit-font-variant-ligatures:none;font-variant-ligatures:none;font-feature-settings:"liga" 0;}
.ProseMirror [contenteditable="false"]{white-space:normal;}
.ProseMirror [contenteditable="false"] [contenteditable="true"]{white-space:pre-wrap;}
img.ProseMirror-separator{display:inline !important;border:none !important;margin:0 !important;width:0 !important;height:0 !important;}
.ProseMirror-gapcursor{display:none;pointer-events:none;position:absolute;margin:0;}
.ProseMirror-gapcursor:after{content:"";display:block;position:absolute;top:-2px;width:20px;border-top:1px solid black;animation:ProseMirror-cursor-blink 1.1s steps(2,start) infinite;}
@keyframes ProseMirror-cursor-blink{to{visibility:hidden;}}
.ProseMirror-hideselection *::selection{background:transparent;}
.ProseMirror-hideselection *{caret-color:transparent;}
.ProseMirror-focused .ProseMirror-gapcursor{display:block;}
${inlineScroll}${embedded}/* On a wide screen the side padding grows so the text keeps to a ${NOTE_MAX_WIDTH}px column, while a tap beside it still reaches the note. A photo's share is of that column. */
.ProseMirror{outline:none;box-sizing:border-box;min-height:${setup.inline ? '100%' : '100vh'};padding:12px max(${NOTE_GUTTER}px,calc((100% - ${NOTE_MAX_WIDTH}px) / 2 + ${NOTE_GUTTER}px)) 96px;caret-color:${t.accent};white-space:pre-wrap;word-wrap:break-word;-webkit-user-select:text;user-select:text;}
.ProseMirror p{margin:0 0 6px;}
.ProseMirror h1{font-size:1.43em;font-weight:700;line-height:1.25;margin:4px 0 6px;}
.ProseMirror h2{font-size:1.15em;font-weight:700;line-height:1.3;margin:4px 0 6px;}
.ProseMirror p,.ProseMirror h1,.ProseMirror h2{text-align:start;}
.ProseMirror ul,.ProseMirror ol{margin:0 0 6px;padding:0;}
.ProseMirror li{margin-inline-start:24px;}
.ProseMirror li>p{margin:0 0 4px;}
.ProseMirror ul[data-type=taskList]{list-style:none;}
.ProseMirror ul[data-type=taskList]>li{margin-inline-start:2px;}
.ProseMirror ul[data-type=taskList] li{display:flex;gap:8px;align-items:flex-start;}
.ProseMirror ul[data-type=taskList] li>label{flex:0 0 auto;margin-top:1px;}
.ProseMirror ul[data-type=taskList] li>div{flex:1 1 auto;min-width:0;}
.ProseMirror ul[data-type=taskList] li[data-checked=true]>div{color:${t.textAlt};text-decoration:line-through;}
.ProseMirror input[type=checkbox]{accent-color:${t.accent};width:18px;height:18px;margin:0;}
.ProseMirror a{color:${t.accent};text-decoration:underline;}
.note-image{position:relative;width:var(--note-image-width,100%);max-width:100%;margin:6px auto;cursor:grab;-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;}
.note-image.ProseMirror-selectednode{touch-action:none;}
.note-image.dragging-source{opacity:.35;}
.note-image.dragging-source .note-image-handle{display:none;}
.note-image-row{display:flex;flex-direction:row;align-items:flex-start;gap:${IMAGE_ROW_GAP}px;max-width:100%;margin:6px auto;}
.note-image-row>.note-image{width:auto;flex:var(--note-image-flex,1) 1 0;min-width:0;margin:0;}
.note-image img{display:block;width:100%;height:auto;border-radius:10px;background:${t.border};-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;}
.note-image.ProseMirror-selectednode img,.note-image.ProseMirror-selectednode .note-image-missing{outline:3px solid ${t.accent};}
.note-image.missing img{display:none;}
.note-image-missing{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:96px;max-height:160px;padding:12px;border-radius:10px;background:${t.border};color:${t.textAlt};font-size:.85em;line-height:1.3;text-align:center;}
.note-image.resizing img{opacity:.85;}
.note-image-ghost{position:fixed;left:0;top:0;z-index:9999;pointer-events:none;border-radius:10px;overflow:hidden;box-shadow:0 12px 28px rgba(0,0,0,.45);outline:2px solid ${t.accent};opacity:.94;will-change:transform;}
.note-image-ghost img{display:block;width:100%;height:100%;object-fit:cover;}
.note-image-drop-indicator{position:fixed;z-index:9998;pointer-events:none;border-radius:2px;background:${t.accent};box-shadow:0 0 0 2px ${t.background};}
html.note-image-dragging,html.note-image-dragging .ProseMirror{user-select:none !important;-webkit-user-select:none !important;cursor:grabbing !important;}
.note-image-handle{display:none;position:absolute;z-index:1;width:44px;height:44px;touch-action:none;-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;}
.note-image.ProseMirror-selectednode .note-image-handle{display:block;}
.note-image-handle::after{content:"";position:absolute;left:13px;top:13px;width:18px;height:18px;box-sizing:border-box;border-radius:50%;background:${t.accent};border:3px solid ${t.background};box-shadow:0 1px 3px rgba(0,0,0,.35);}
.note-image-handle.top-left{left:-22px;top:-22px;cursor:nwse-resize;}
.note-image-handle.top-right{right:-22px;top:-22px;cursor:nesw-resize;}
.note-image-handle.bottom-left{left:-22px;bottom:-22px;cursor:nesw-resize;}
.note-image-handle.bottom-right{right:-22px;bottom:-22px;cursor:nwse-resize;}
.ProseMirror p.is-editor-empty:first-child::before{content:attr(data-placeholder);color:${t.textAlt};float:${setup.direction === 'rtl' ? 'right' : 'left'};height:0;pointer-events:none;}`
}

const send = (call: Promise<void>) => {
  call.catch(() => {})
}

const MAX_IMAGE_FILES = 20

function countImages(doc: ProseMirrorNode): number {
  let images = 0
  doc.descendants((node) => {
    if (node.type.name === 'image') images++
  })
  return images
}

function sendImageFiles(
  files: File[],
  source: EditorImageSource,
  doc: ProseMirrorNode,
  deliver: Props['onImageFiles']
) {
  const images = files.slice(0, MAX_IMAGE_FILES).map((file) => ({
    uri: URL.createObjectURL(file),
    size: file.size,
  }))
  const release = () => {
    for (const image of images) URL.revokeObjectURL(image.uri)
  }
  deliver(images, source, countImages(doc)).then(release, release)
}

const sameState = (a: EditorFormatState | null, b: EditorFormatState) =>
  !!a && JSON.stringify(a) === JSON.stringify(b)

export default function RichTextEditorDom(props: Props) {
  const bridge = useRef(props)
  useLayoutEffect(() => {
    bridge.current = props
  })
  const [setup, setSetup] = useState<EditorSetup | null>(null)
  const changeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastState = useRef<EditorFormatState | null>(null)
  const stateFrame = useRef<number | null>(null)
  const unsavedDoc = useRef<ProseMirrorNode | null>(null)

  useEffect(() => {
    let active = true
    void bridge.current.getSetup().then((value) => {
      if (!active) return
      for (const [id, src] of Object.entries(value.imageSources)) {
        imageSources.set(id, src)
      }
      photoMissingText = value.photoMissing
      setSetup(value)
    })
    return () => {
      active = false
    }
  }, [])

  const editor = useEditor(
    {
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
      autofocus: setup?.autofocus ? 'end' : false,

      content: withTrailingParagraph(
        setup?.doc
          ? toEditorDoc(setup.doc as unknown as RichTextDoc)
          : EMPTY_DOC
      ),
      injectCSS: false,
      editable: !!setup,
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2] },
          code: false,
          codeBlock: false,
          blockquote: false,
          horizontalRule: false,
          link: {
            openOnClick: false,
            autolink: true,
            linkOnPaste: true,
            defaultProtocol: 'https',
            HTMLAttributes: { target: null, rel: null },
            shouldAutoLink: (value) => /^(?:https?:\/\/|www\.)/i.test(value),
          },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        NoteImage,
        NoteImageRow,
        Placeholder.configure({ placeholder: setup?.placeholder ?? '' }),
        TextDirections,
        TrailingParagraph,
        CharacterCount.configure({ limit: setup?.characterLimit ?? null }),
        SubmitShortcut.configure({
          onSubmit: () => send(bridge.current.onSubmit()),
        }),
      ],
      editorProps: {
        attributes: {
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': setup?.label ?? '',
          ...(setup?.embedded && setup.inline
            ? {}
            : { 'data-submit-owner': '' }),

          dir: setup?.direction ?? 'ltr',
          autocapitalize: 'sentences',
          spellcheck: 'true',
        },
        handlePaste: (view, event) => {
          if (!setup?.takesImageFiles) return false
          const files = pastedImageFiles(event.clipboardData)
          if (!files.length) return false
          event.preventDefault()
          sendImageFiles(
            files,
            'paste',
            view.state.doc,
            bridge.current.onImageFiles
          )
          return true
        },
        handleDrop: (view, event, _slice, moved) => {
          if (!setup?.takesImageFiles || moved) return false
          if (!transferHasFiles(event.dataTransfer)) return false
          event.preventDefault()
          const at = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          })
          if (at) {
            const $pos = view.state.doc.resolve(at.pos)
            view.dispatch(view.state.tr.setSelection(Selection.near($pos)))
          }
          sendImageFiles(
            pastedImageFiles(event.dataTransfer),
            'drop',
            view.state.doc,
            bridge.current.onImageFiles
          )
          return true
        },
      },
      onCreate: () => {
        if (setup) send(bridge.current.onReady())
      },
      onUpdate: ({ editor: current }) => {
        if (setup?.embedded && setup.inline) {
          send(bridge.current.onChange(current.getJSON()))
          return
        }
        unsavedDoc.current = current.state.doc
        if (changeTimer.current) clearTimeout(changeTimer.current)
        changeTimer.current = setTimeout(() => {
          changeTimer.current = null
          send(bridge.current.onChange(current.getJSON()))
        }, CHANGE_DEBOUNCE_MS)
      },
      onTransaction: ({ editor: current }) => {
        if (handles.frame) reportHandles()
        if (stateFrame.current !== null) return
        stateFrame.current = requestAnimationFrame(() => {
          stateFrame.current = null
          const next = formatState(current)
          if (sameState(lastState.current, next)) return
          lastState.current = next
          send(bridge.current.onFormatState(next))
        })
      },
      onBlur: ({ editor: current }) => {
        if (changeTimer.current) {
          clearTimeout(changeTimer.current)
          changeTimer.current = null
          send(bridge.current.onChange(current.getJSON()))
        }
      },
    },
    [setup]
  )

  useEffect(
    () => () => {
      if (!changeTimer.current) return
      clearTimeout(changeTimer.current)
      changeTimer.current = null
      if (unsavedDoc.current)
        send(bridge.current.onChange(unsavedDoc.current.toJSON()))
    },
    []
  )

  const embeddedInPage = !!setup?.embedded && setup.inline
  useEffect(() => {
    if (!editor || embeddedInPage) return
    const focusEnd = (event: MouseEvent) => {
      if (editor.view.dom.contains(event.target as Node)) return
      event.preventDefault()
      editor.commands.focus('end')
    }
    document.addEventListener('click', focusEnd)
    return () => document.removeEventListener('click', focusEnd)
  }, [editor, embeddedInPage])

  useEffect(() => {
    handles.report = (rects) => send(bridge.current.onImageHandles(rects))
    const moved = () => {
      if (handles.frame) reportHandles()
    }

    window.addEventListener('scroll', moved, { passive: true, capture: true })
    window.addEventListener('resize', moved)
    return () => {
      window.removeEventListener('scroll', moved, { capture: true })
      window.removeEventListener('resize', moved)
    }
  }, [])

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport || !editor) return
    const keepCaretVisible = () => {
      if (editor.isFocused) editor.commands.scrollIntoView()
    }
    viewport.addEventListener('resize', keepCaretVisible)
    return () => viewport.removeEventListener('resize', keepCaretVisible)
  }, [editor])

  useDOMImperativeHandle(
    props.ref as Ref<RichTextEditorHandle>,
    () => ({
      run: (command) => {
        if (!editor) return
        const typed = command as unknown as EditorCommand
        if (typed.type === 'flush') {
          if (changeTimer.current) clearTimeout(changeTimer.current)
          changeTimer.current = null
          send(bridge.current.onChange(editor.getJSON()))
          return
        }
        runCommand(editor, typed)
      },
    }),
    [editor]
  )

  if (!setup) return null

  return (
    <>
      <style>{styles(setup)}</style>
      <EditorContent
        editor={editor}
        className={setup.embedded ? EMBEDDED_CLASS : undefined}
      />
    </>
  )
}
