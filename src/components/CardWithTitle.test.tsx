import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('@/components/ui/MyText', () => ({
  default: 'Text',
}))

vi.mock('@/components/ui/Card', () => ({
  default: 'Card',
}))

vi.mock('@/components/ui/Divider', () => ({
  default: 'Divider',
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { text: '#E2E2E2' },
    fonts: { semiBold: 'Inter_600SemiBold' },
    fontSize: () => 16,
  }),
}))

import CardWithTitle from '@/components/CardWithTitle'

describe('CardWithTitle', () => {
  it('renders a string title in Text above Card and not raw inside Card when titlePosition is omitted', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <CardWithTitle title='Section title'>
          <>{null}</>
        </CardWithTitle>
      )
    })

    const texts = renderer.root.findAllByType('Text' as never)
    expect(texts).toHaveLength(1)
    expect(texts[0].props.children).toBe('Section title')

    const card = renderer.root.findByType('Card' as never)
    const rawStringsInCard = card.children.filter(
      (child) => typeof child === 'string'
    )
    expect(rawStringsInCard).toEqual([])
    expect(card.findAllByType('Text' as never)).toHaveLength(0)

    act(() => {
      renderer.unmount()
    })
  })

  it('renders a ReactElement title above Card when titlePosition is omitted', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <CardWithTitle title={<div data-kind='header' />}>
          <div data-kind='body' />
        </CardWithTitle>
      )
    })

    const card = renderer.root.findByType('Card' as never)
    expect(
      card.findAll((node) => node.props['data-kind'] === 'header')
    ).toHaveLength(0)
    expect(
      renderer.root.findAll((node) => node.props['data-kind'] === 'header')
    ).toHaveLength(1)
    expect(
      card.findAll((node) => node.props['data-kind'] === 'body')
    ).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })

  it('renders a string title with Divider inside Card when titlePosition is inside', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <CardWithTitle title='Inside title' titlePosition='inside'>
          <div data-kind='body' />
        </CardWithTitle>
      )
    })

    const card = renderer.root.findByType('Card' as never)
    const texts = card.findAllByType('Text' as never)
    expect(texts).toHaveLength(1)
    expect(texts[0].props.children).toBe('Inside title')
    expect(card.findAllByType('Divider' as never)).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })

  it('renders a ReactElement title inside Card when titlePosition is inside', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <CardWithTitle
          title={<div data-kind='custom-inside' />}
          titlePosition='inside'
        >
          <div data-kind='body' />
        </CardWithTitle>
      )
    })

    const card = renderer.root.findByType('Card' as never)
    expect(
      card.findAll((node) => node.props['data-kind'] === 'custom-inside')
    ).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })
})
