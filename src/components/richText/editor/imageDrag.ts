import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import {
  NodeSelection,
  type EditorState,
  type Transaction,
} from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { MAX_IMAGES_PER_ROW } from '@/lib/richText/imageLayout'

export type Rect = {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export type BlockCandidate =
  | {
      kind: 'image'
      pos: number
      rect: Rect
      items: { pos: number; rect: Rect }[]
    }
  | {
      kind: 'other'
      pos: number
      rect: Rect
    }

export type DropTarget =
  | {
      kind: 'row'
      blockPos: number
      slot: number
      indicator: {
        orientation: 'vertical'
        left: number
        top: number
        height: number
      }
    }
  | {
      kind: 'block'
      blockPos: number
      side: 'before' | 'after'
      indicator: {
        orientation: 'horizontal'
        left: number
        top: number
        width: number
      }
    }

export type DragSourceInfo = {
  pos: number
  blockPos: number
  inRow: boolean
  slot: number
}

const ROW_EDGE_MAX_PX = 24
const ROW_EDGE_RATIO = 0.2
const INDICATOR_THICKNESS = 4
const INDICATOR_GAP_OFFSET = 4

export function resolveDragSource(
  doc: ProseMirrorNode,
  imagePos: number
): DragSourceInfo | null {
  const node = doc.nodeAt(imagePos)
  if (!node || node.type.name !== 'image') return null
  const $pos = doc.resolve(imagePos)
  if ($pos.parent.type.name === 'imageRow') {
    return {
      pos: imagePos,
      blockPos: $pos.before($pos.depth),
      inRow: true,
      slot: $pos.index($pos.depth),
    }
  }
  return {
    pos: imagePos,
    blockPos: imagePos,
    inRow: false,
    slot: 0,
  }
}

export function findImageDropTarget(args: {
  x: number
  y: number
  source: DragSourceInfo
  candidates: BlockCandidate[]
  contentRect: Pick<Rect, 'left' | 'right' | 'width'>
  isRtl: boolean
}): DropTarget | null {
  const { x, y, source, candidates, contentRect, isRtl } = args
  if (!candidates.length) return null

  const sourceBlockIndex = candidates.findIndex(
    (candidate) => candidate.pos === source.blockPos
  )

  const blockTarget = (
    candidate: BlockCandidate,
    candidateIndex: number,
    side: 'before' | 'after'
  ): DropTarget | null => {
    if (!source.inRow && sourceBlockIndex !== -1) {
      if (candidateIndex === sourceBlockIndex) return null
      if (side === 'after' && candidateIndex === sourceBlockIndex - 1) {
        return null
      }
      if (side === 'before' && candidateIndex === sourceBlockIndex + 1) {
        return null
      }
    }
    const top =
      side === 'before'
        ? candidate.rect.top - INDICATOR_THICKNESS / 2
        : candidate.rect.bottom - INDICATOR_THICKNESS / 2
    return {
      kind: 'block',
      blockPos: candidate.pos,
      side,
      indicator: {
        orientation: 'horizontal',
        left: contentRect.left,
        top,
        width: contentRect.width,
      },
    }
  }

  if (y < candidates[0].rect.top) {
    return blockTarget(candidates[0], 0, 'before')
  }
  const lastIndex = candidates.length - 1
  if (y > candidates[lastIndex].rect.bottom) {
    return blockTarget(candidates[lastIndex], lastIndex, 'after')
  }

  let matchIndex = 0
  for (let i = 0; i < candidates.length; i++) {
    const bandTop =
      i === 0
        ? -Infinity
        : (candidates[i - 1].rect.bottom + candidates[i].rect.top) / 2
    const bandBottom =
      i === lastIndex
        ? Infinity
        : (candidates[i].rect.bottom + candidates[i + 1].rect.top) / 2
    if (y >= bandTop && y <= bandBottom) {
      matchIndex = i
      break
    }
  }

  const candidate = candidates[matchIndex]
  if (candidate.kind === 'other') {
    const midY = (candidate.rect.top + candidate.rect.bottom) / 2
    return blockTarget(candidate, matchIndex, y < midY ? 'before' : 'after')
  }

  const edge = Math.min(ROW_EDGE_MAX_PX, candidate.rect.height * ROW_EDGE_RATIO)
  if (y < candidate.rect.top + edge) {
    return blockTarget(candidate, matchIndex, 'before')
  }
  if (y > candidate.rect.bottom - edge) {
    return blockTarget(candidate, matchIndex, 'after')
  }

  const isSameBlock = candidate.pos === source.blockPos
  const canJoin = isSameBlock || candidate.items.length < MAX_IMAGES_PER_ROW
  if (!canJoin) {
    const midY = (candidate.rect.top + candidate.rect.bottom) / 2
    return blockTarget(candidate, matchIndex, y < midY ? 'before' : 'after')
  }

  if (isSameBlock && candidate.items.length === 1) {
    return null
  }

  let slot = 0
  for (const item of candidate.items) {
    const midX = (item.rect.left + item.rect.right) / 2
    if (isRtl ? x <= midX : x >= midX) slot++
  }

  if (isSameBlock && (slot === source.slot || slot === source.slot + 1)) {
    return null
  }

  const items = candidate.items
  let lineLeft: number
  if (slot === 0) {
    lineLeft = isRtl
      ? items[0].rect.right + INDICATOR_GAP_OFFSET
      : items[0].rect.left - INDICATOR_GAP_OFFSET - INDICATOR_THICKNESS
  } else if (slot === items.length) {
    const last = items[items.length - 1]
    lineLeft = isRtl
      ? last.rect.left - INDICATOR_GAP_OFFSET - INDICATOR_THICKNESS
      : last.rect.right + INDICATOR_GAP_OFFSET
  } else {
    const prev = items[slot - 1].rect
    const next = items[slot].rect
    const mid = isRtl
      ? (prev.left + next.right) / 2
      : (prev.right + next.left) / 2
    lineLeft = mid - INDICATOR_THICKNESS / 2
  }

  const clampedLeft = Math.min(
    Math.max(lineLeft, contentRect.left),
    contentRect.right - INDICATOR_THICKNESS
  )

  return {
    kind: 'row',
    blockPos: candidate.pos,
    slot,
    indicator: {
      orientation: 'vertical',
      left: clampedLeft,
      top: candidate.rect.top,
      height: candidate.rect.height,
    },
  }
}

function rowChildren(row: ProseMirrorNode): ProseMirrorNode[] {
  const children: ProseMirrorNode[] = []
  row.forEach((child) => {
    children.push(child)
  })
  return children
}

function replacementForRemovedSource(
  doc: ProseMirrorNode,
  source: DragSourceInfo,
  imageRowType: EditorState['schema']['nodes'][string]
): {
  from: number
  to: number
  node: ProseMirrorNode | null
  size: number
} {
  if (!source.inRow) {
    const node = doc.nodeAt(source.pos)!
    return {
      from: source.pos,
      to: source.pos + node.nodeSize,
      node: null,
      size: 0,
    }
  }
  const rowNode = doc.nodeAt(source.blockPos)!
  const remaining = rowChildren(rowNode).filter(
    (_, index) => index !== source.slot
  )
  if (!remaining.length) {
    return {
      from: source.blockPos,
      to: source.blockPos + rowNode.nodeSize,
      node: null,
      size: 0,
    }
  }
  const replacement =
    remaining.length === 1 ? remaining[0] : imageRowType.create(null, remaining)
  return {
    from: source.blockPos,
    to: source.blockPos + rowNode.nodeSize,
    node: replacement,
    size: replacement.nodeSize,
  }
}

function applyRemoval(
  tr: Transaction,
  removal: ReturnType<typeof replacementForRemovedSource>
) {
  if (removal.node) {
    tr.replaceWith(removal.from, removal.to, removal.node)
  } else {
    tr.delete(removal.from, removal.to)
  }
}

export function moveImageToTarget(
  state: EditorState,
  sourcePos: number,
  target: DropTarget
): Transaction | null {
  const { doc, schema } = state
  const imageRowType = schema.nodes.imageRow
  if (!imageRowType) return null

  const source = resolveDragSource(doc, sourcePos)
  if (!source) return null
  const sourceNode = doc.nodeAt(source.pos)
  if (!sourceNode) return null

  const targetNode = doc.nodeAt(target.blockPos)
  if (!targetNode) return null

  const tr = state.tr

  if (target.kind === 'row') {
    if (source.inRow && source.blockPos === target.blockPos) {
      if (target.slot === source.slot || target.slot === source.slot + 1) {
        return null
      }
      const children = rowChildren(targetNode)
      children.splice(source.slot, 1)
      const insertAt = target.slot > source.slot ? target.slot - 1 : target.slot
      children.splice(insertAt, 0, sourceNode)
      tr.replaceWith(
        target.blockPos,
        target.blockPos + targetNode.nodeSize,
        imageRowType.create(null, children)
      )
      const offset = children
        .slice(0, insertAt)
        .reduce((sum, child) => sum + child.nodeSize, 0)
      tr.setSelection(
        NodeSelection.create(tr.doc, target.blockPos + 1 + offset)
      )
      return tr
    }

    if (!source.inRow && source.pos === target.blockPos) return null
    if (
      targetNode.type.name !== 'image' &&
      targetNode.type.name !== 'imageRow'
    ) {
      return null
    }
    const existing =
      targetNode.type.name === 'imageRow'
        ? rowChildren(targetNode)
        : [targetNode]
    if (existing.length >= MAX_IMAGES_PER_ROW) return null

    const insertAt = Math.min(Math.max(0, target.slot), existing.length)
    const nextChildren = [...existing]
    nextChildren.splice(insertAt, 0, sourceNode)
    const nextRow = imageRowType.create(null, nextChildren)
    const removal = replacementForRemovedSource(doc, source, imageRowType)

    if (removal.from > target.blockPos) {
      applyRemoval(tr, removal)
      tr.replaceWith(
        target.blockPos,
        target.blockPos + targetNode.nodeSize,
        nextRow
      )
      const offset = nextChildren
        .slice(0, insertAt)
        .reduce((sum, child) => sum + child.nodeSize, 0)
      tr.setSelection(
        NodeSelection.create(tr.doc, target.blockPos + 1 + offset)
      )
      return tr
    }

    tr.replaceWith(
      target.blockPos,
      target.blockPos + targetNode.nodeSize,
      nextRow
    )
    applyRemoval(tr, removal)
    const delta = removal.size - (removal.to - removal.from)
    const finalRowPos = target.blockPos + delta
    const offset = nextChildren
      .slice(0, insertAt)
      .reduce((sum, child) => sum + child.nodeSize, 0)
    tr.setSelection(NodeSelection.create(tr.doc, finalRowPos + 1 + offset))
    return tr
  }

  const insertPos =
    target.side === 'before'
      ? target.blockPos
      : target.blockPos + targetNode.nodeSize

  if (
    !source.inRow &&
    (insertPos === source.pos || insertPos === source.pos + sourceNode.nodeSize)
  ) {
    return null
  }

  const removal = replacementForRemovedSource(doc, source, imageRowType)

  if (source.inRow && target.blockPos === source.blockPos) {
    if (!removal.node) return null
    const fragment =
      target.side === 'before'
        ? Fragment.from([sourceNode, removal.node])
        : Fragment.from([removal.node, sourceNode])
    tr.replaceWith(removal.from, removal.to, fragment)
    const finalImagePos =
      target.side === 'before'
        ? removal.from
        : removal.from + removal.node.nodeSize
    tr.setSelection(NodeSelection.create(tr.doc, finalImagePos))
    return tr
  }

  if (insertPos >= removal.to) {
    tr.insert(insertPos, sourceNode)
    applyRemoval(tr, removal)
    const delta = removal.size - (removal.to - removal.from)
    tr.setSelection(NodeSelection.create(tr.doc, insertPos + delta))
    return tr
  }

  applyRemoval(tr, removal)
  tr.insert(insertPos, sourceNode)
  tr.setSelection(NodeSelection.create(tr.doc, insertPos))
  return tr
}

function toRect(domRect: DOMRect): Rect {
  return {
    left: domRect.left,
    top: domRect.top,
    right: domRect.right,
    bottom: domRect.bottom,
    width: domRect.width,
    height: domRect.height,
  }
}

function collectCandidates(
  view: EditorView,
  source: DragSourceInfo
): {
  candidates: BlockCandidate[]
  contentRect: Pick<Rect, 'left' | 'right' | 'width'>
  isRtl: boolean
} {
  const { doc } = view.state
  const $block = doc.resolve(source.blockPos)
  const containerDepth = $block.depth
  const container = $block.node(containerDepth)
  const containerStart = containerDepth === 0 ? 0 : $block.start(containerDepth)

  const candidates: BlockCandidate[] = []
  container.forEach((child, offset) => {
    const pos = containerStart + offset
    const dom = view.nodeDOM(pos)
    if (!(dom instanceof HTMLElement)) return
    const rect = toRect(dom.getBoundingClientRect())
    if (rect.width === 0 && rect.height === 0) return

    if (child.type.name === 'image') {
      candidates.push({
        kind: 'image',
        pos,
        rect,
        items: [{ pos, rect }],
      })
    } else if (child.type.name === 'imageRow') {
      const items: { pos: number; rect: Rect }[] = []
      child.forEach((img, imgOffset) => {
        if (img.type.name !== 'image') return
        const imgPos = pos + 1 + imgOffset
        const imgDom = view.nodeDOM(imgPos)
        if (!(imgDom instanceof HTMLElement)) return
        items.push({
          pos: imgPos,
          rect: toRect(imgDom.getBoundingClientRect()),
        })
      })
      if (items.length) {
        candidates.push({ kind: 'image', pos, rect, items })
      }
    } else {
      candidates.push({ kind: 'other', pos, rect })
    }
  })

  const editorRect = view.dom.getBoundingClientRect()
  const style = getComputedStyle(view.dom)
  const padLeft = parseFloat(style.paddingLeft) || 0
  const padRight = parseFloat(style.paddingRight) || 0
  const left = editorRect.left + padLeft
  const right = editorRect.right - padRight
  const isRtl = style.direction === 'rtl'

  return {
    candidates,
    contentRect: { left, right, width: Math.max(0, right - left) },
    isRtl,
  }
}

function findScrollContainer(element: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = element.parentElement
  while (
    current &&
    current !== document.body &&
    current !== document.documentElement
  ) {
    const style = getComputedStyle(current)
    if (
      /(auto|scroll)/.test(style.overflowY) &&
      current.scrollHeight > current.clientHeight
    ) {
      return current
    }
    current = current.parentElement
  }
  return null
}

const MOUSE_DRAG_DISTANCE = 6
const TOUCH_DRAG_DISTANCE = 8
const LONG_PRESS_MS = 280
const LONG_PRESS_CANCEL_DISTANCE = 10
const AUTO_SCROLL_MARGIN = 56
const AUTO_SCROLL_STEP = 10
const GHOST_MAX_SIZE = 96

export function attachImageDrag(args: {
  frame: HTMLElement
  img: HTMLImageElement
  getPos: () => number | undefined
  getView: () => EditorView
  isEditable: () => boolean
  onDragChange?: (dragging: boolean) => void
}): () => void {
  const { frame, img, getPos, getView, isEditable, onDragChange } = args
  let cleanupActive: (() => void) | null = null

  const preventDragStart = (event: DragEvent) => {
    event.preventDefault()
  }

  const onPointerDown = (down: PointerEvent) => {
    if (!isEditable() || !down.isPrimary) return
    if (down.pointerType === 'mouse' && down.button !== 0) return
    if (
      down.target instanceof Element &&
      down.target.closest('.note-image-handle') !== null
    ) {
      return
    }
    frame.draggable = false

    const pos = getPos()
    if (typeof pos !== 'number') return
    const view = getView()
    const source = resolveDragSource(view.state.doc, pos)
    if (!source) return

    const isTouch = down.pointerType === 'touch'
    const isSelected = frame.classList.contains('ProseMirror-selectednode')
    const startX = down.clientX
    const startY = down.clientY
    let lastX = startX
    let lastY = startY
    let active = false
    let longPressTimer: ReturnType<typeof setTimeout> | null = null
    let ghost: HTMLDivElement | null = null
    let indicator: HTMLDivElement | null = null
    let currentTarget: DropTarget | null = null
    let scrollRaf = 0
    let ghostHalfW = 40
    let ghostHalfH = 40

    const scrollContainer = findScrollContainer(view.dom)

    const updateGhost = (x: number, y: number) => {
      if (!ghost) return
      ghost.style.transform = `translate3d(${Math.round(x - ghostHalfW)}px, ${Math.round(y - ghostHalfH)}px, 0)`
    }

    const updateIndicator = (target: DropTarget | null) => {
      if (!indicator) return
      if (!target) {
        indicator.style.display = 'none'
        return
      }
      indicator.style.display = 'block'
      if (target.indicator.orientation === 'vertical') {
        indicator.style.left = `${Math.round(target.indicator.left)}px`
        indicator.style.top = `${Math.round(target.indicator.top)}px`
        indicator.style.width = `${INDICATOR_THICKNESS}px`
        indicator.style.height = `${Math.round(target.indicator.height)}px`
      } else {
        indicator.style.left = `${Math.round(target.indicator.left)}px`
        indicator.style.top = `${Math.round(target.indicator.top)}px`
        indicator.style.width = `${Math.round(target.indicator.width)}px`
        indicator.style.height = `${INDICATOR_THICKNESS}px`
      }
    }

    const recomputeTarget = () => {
      const livePos = getPos()
      if (typeof livePos !== 'number') {
        currentTarget = null
        updateIndicator(null)
        return
      }
      const liveSource = resolveDragSource(view.state.doc, livePos)
      if (!liveSource) {
        currentTarget = null
        updateIndicator(null)
        return
      }
      const { candidates, contentRect, isRtl } = collectCandidates(
        view,
        liveSource
      )
      currentTarget = findImageDropTarget({
        x: lastX,
        y: lastY,
        source: liveSource,
        candidates,
        contentRect,
        isRtl,
      })
      updateIndicator(currentTarget)
    }

    const tickAutoScroll = () => {
      scrollRaf = 0
      if (!active) return
      const bounds = scrollContainer
        ? scrollContainer.getBoundingClientRect()
        : { top: 0, bottom: window.innerHeight }
      let dy = 0
      if (lastY < bounds.top + AUTO_SCROLL_MARGIN) {
        dy = -AUTO_SCROLL_STEP
      } else if (lastY > bounds.bottom - AUTO_SCROLL_MARGIN) {
        dy = AUTO_SCROLL_STEP
      }
      if (dy !== 0) {
        if (scrollContainer) scrollContainer.scrollTop += dy
        else window.scrollBy(0, dy)
        recomputeTarget()
        scrollRaf = requestAnimationFrame(tickAutoScroll)
      }
    }

    const ensureAutoScroll = () => {
      if (!scrollRaf) scrollRaf = requestAnimationFrame(tickAutoScroll)
    }

    const beginDrag = () => {
      if (active) return
      active = true
      onDragChange?.(true)
      window.getSelection()?.removeAllRanges()
      frame.classList.add('dragging-source')
      document.documentElement.classList.add('note-image-dragging')

      const livePos = getPos()
      if (typeof livePos === 'number' && !isSelected) {
        try {
          view.dispatch(
            view.state.tr.setSelection(
              NodeSelection.create(view.state.doc, livePos)
            )
          )
        } catch {}
      }

      const rect = frame.getBoundingClientRect()
      const ratio = rect.height > 0 ? rect.width / rect.height : 1
      const ghostW =
        ratio >= 1 ? GHOST_MAX_SIZE : Math.round(GHOST_MAX_SIZE * ratio)
      const ghostH =
        ratio >= 1 ? Math.round(GHOST_MAX_SIZE / ratio) : GHOST_MAX_SIZE
      ghostHalfW = ghostW / 2
      ghostHalfH = ghostH / 2

      ghost = document.createElement('div')
      ghost.className = 'note-image-ghost'
      ghost.style.width = `${ghostW}px`
      ghost.style.height = `${ghostH}px`
      if (img.src) {
        const preview = document.createElement('img')
        preview.src = img.src
        preview.draggable = false
        ghost.append(preview)
      }
      document.body.append(ghost)
      updateGhost(lastX, lastY)

      indicator = document.createElement('div')
      indicator.className = 'note-image-drop-indicator'
      indicator.style.display = 'none'
      document.body.append(indicator)

      recomputeTarget()
    }

    const suppressNextClick = (click: MouseEvent) => {
      if (
        click.target instanceof globalThis.Node &&
        view.dom.contains(click.target)
      ) {
        click.preventDefault()
        click.stopPropagation()
      }
    }

    const finish = (commit: boolean) => {
      if (longPressTimer) {
        clearTimeout(longPressTimer)
        longPressTimer = null
      }
      if (scrollRaf) {
        cancelAnimationFrame(scrollRaf)
        scrollRaf = 0
      }
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchCancel)
      window.removeEventListener('keydown', onKeyDown)
      cleanupActive = null

      const wasActive = active
      active = false
      const dropTarget = currentTarget
      currentTarget = null

      frame.classList.remove('dragging-source')
      document.documentElement.classList.remove('note-image-dragging')
      ghost?.remove()
      ghost = null
      indicator?.remove()
      indicator = null

      if (wasActive) {
        onDragChange?.(false)
        window.addEventListener('click', suppressNextClick, {
          capture: true,
          once: true,
        })
        setTimeout(() => {
          window.removeEventListener('click', suppressNextClick, {
            capture: true,
          })
        }, 120)
      }

      if (wasActive && commit && dropTarget) {
        const livePos = getPos()
        if (typeof livePos === 'number') {
          const tr = moveImageToTarget(view.state, livePos, dropTarget)
          if (tr) view.dispatch(tr)
        }
      }
    }

    const handleMove = (x: number, y: number) => {
      lastX = x
      lastY = y
      const dist = Math.hypot(x - startX, y - startY)
      if (!active) {
        if (isTouch && !isSelected) {
          if (dist > LONG_PRESS_CANCEL_DISTANCE) finish(false)
          return
        }
        const threshold = isTouch ? TOUCH_DRAG_DISTANCE : MOUSE_DRAG_DISTANCE
        if (dist >= threshold) beginDrag()
        return
      }
      updateGhost(x, y)
      recomputeTarget()
      ensureAutoScroll()
    }

    const onPointerMove = (moved: PointerEvent) => {
      if (moved.pointerId !== down.pointerId) return
      if (active) moved.preventDefault()
      handleMove(moved.clientX, moved.clientY)
    }

    const onTouchMove = (moved: TouchEvent) => {
      if (!active) return
      moved.preventDefault()
      const touch = moved.touches[0]
      if (touch) handleMove(touch.clientX, touch.clientY)
    }

    const onPointerUp = (up: PointerEvent) => {
      if (up.pointerId !== down.pointerId) return
      finish(true)
    }

    const onPointerCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId !== down.pointerId) return
      finish(false)
    }

    const onTouchEnd = () => {
      if (active) finish(true)
    }

    const onTouchCancel = () => {
      if (active) finish(false)
    }

    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key === 'Escape') finish(false)
    }

    if (isTouch && !isSelected) {
      longPressTimer = setTimeout(() => {
        longPressTimer = null
        beginDrag()
      }, LONG_PRESS_MS)
    }

    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onTouchEnd)
    window.addEventListener('touchcancel', onTouchCancel)
    window.addEventListener('keydown', onKeyDown)
    cleanupActive = () => finish(false)
  }

  frame.addEventListener('dragstart', preventDragStart)
  frame.addEventListener('pointerdown', onPointerDown)
  return () => {
    cleanupActive?.()
    frame.removeEventListener('dragstart', preventDragStart)
    frame.removeEventListener('pointerdown', onPointerDown)
  }
}
