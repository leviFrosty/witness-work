import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))

import { MAX_TOASTS, resetToasts, toast, useToasts } from '@/stores/toasts'

const shown = () => useToasts.getState().toasts

beforeEach(() => resetToasts())

describe('toast', () => {
  it('shows the same feedback once', () => {
    toast.success('copied')
    toast.success('copied')
    expect(shown()).toHaveLength(1)
  })

  it('stacks unlocks, and lets an unlock replace one with its key', () => {
    const onClose = vi.fn()
    toast.unlock({ title: 'Beret', key: 'pet-item:hat:beret', onClose })
    toast.unlock({ title: 'Year Round', key: 'badge:yearRound.2' })
    expect(shown().map((t) => t.title)).toEqual(['Beret', 'Year Round'])
    toast.unlock({ title: 'Beret again', key: 'pet-item:hat:beret' })
    expect(shown().map((t) => t.title)).toEqual(['Year Round', 'Beret again'])
    expect(onClose).toHaveBeenCalledWith('replaced')
  })

  it('keeps at most a few per edge, closing the oldest as replaced', () => {
    const first = vi.fn()
    toast.unlock({ title: 'first', onClose: first })
    for (let i = 1; i < MAX_TOASTS; i++) toast.unlock({ title: `r${i}` })
    toast.success('copied')
    expect(first).not.toHaveBeenCalled()
    toast.unlock({ title: 'one more' })
    expect(first).toHaveBeenCalledWith('replaced')
    expect(shown()).toHaveLength(MAX_TOASTS + 1)
  })

  it('closes once, with why', () => {
    const onClose = vi.fn()
    const id = toast.unlock({ title: 'Beret', onClose })
    toast.dismiss(id, 'swiped')
    toast.dismiss(id, 'timeout')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledWith('swiped')
    expect(shown()).toEqual([])
  })
})
