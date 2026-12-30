import Module from 'node:module'
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => {
  const Mod = require('node:module') as typeof Module & {
    _load: (
      request: string,
      parent: NodeModule | null,
      isMain: boolean
    ) => unknown
  }
  const originalLoad = Mod._load
  Mod._load = (request, parent, isMain) => {
    if (request === '@expo-google-fonts/kalam/400Regular/Kalam_400Regular.ttf')
      return 3
    if (request === '@expo-google-fonts/kalam/700Bold/Kalam_700Bold.ttf')
      return 4
    return originalLoad(request, parent, isMain)
  }
  return {
    loaded: new Set<string>(),
    loadAsync: vi.fn<(map: Record<string, unknown>) => Promise<void>>(),
    loadFonts: vi.fn<(map: Record<string, number>) => Promise<void>>(),
  }
})

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
}))

vi.mock('expo-font', () => ({
  isLoaded: (family: string) => runtime.loaded.has(family),
  loadAsync: (map: Record<string, unknown>) => runtime.loadAsync(map),
}))

vi.mock('@expo-google-fonts/aref-ruqaa', () => ({
  ArefRuqaa_400Regular: 1,
  ArefRuqaa_700Bold: 2,
}))

vi.mock('@/constants/links', () => ({
  default: { handwritingFonts: 'https://cdn.example.com/fonts' },
}))

vi.mock('@/constants/theme', () => ({
  fonts: { regular: 'SystemRegular', bold: 'SystemBold' },
}))

vi.mock('@/lib/fonts/loadFonts', () => ({
  loadFonts: (map: Record<string, number>) => runtime.loadFonts(map),
}))

import { useHandwritingFonts } from '@/features/service-reports/lib/handwritingFont'

let latest: { regular: string; bold: string } | null = null
const recordFonts = (fonts: { regular: string; bold: string }) => {
  latest = fonts
}

const Harness = ({
  locale,
  onRender,
}: {
  locale: string
  onRender: (fonts: { regular: string; bold: string }) => void
}) => {
  const fonts = useHandwritingFonts(locale)
  React.useEffect(() => {
    onRender(fonts)
  }, [fonts, onRender])
  return null
}

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  vi.clearAllMocks()
  latest = null
  runtime.loaded = new Set(['Kalam_400Regular', 'Kalam_700Bold'])
  runtime.loadFonts.mockResolvedValue(undefined)
  runtime.loadAsync.mockResolvedValue(undefined)
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('useHandwritingFonts', () => {
  it('does not return unloaded locale fonts while loading or after load failure on locale change', async () => {
    let resolveKo!: () => void
    runtime.loadAsync.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveKo = () => {
            runtime.loaded.add('Gaegu_400Regular')
            runtime.loaded.add('Gaegu_700Bold')
            resolve()
          }
        })
    )

    await act(async () => {
      renderer = create(<Harness locale='en-US' onRender={recordFonts} />)
    })
    expect(latest).toEqual({
      regular: 'Kalam_400Regular',
      bold: 'Kalam_700Bold',
    })

    await act(async () => {
      renderer!.update(<Harness locale='ko-KR' onRender={recordFonts} />)
    })
    expect(latest).toEqual({
      regular: 'Kalam_400Regular',
      bold: 'Kalam_700Bold',
    })

    await act(async () => {
      resolveKo()
      await Promise.resolve()
    })
    expect(latest).toEqual({
      regular: 'Gaegu_400Regular',
      bold: 'Gaegu_700Bold',
    })

    runtime.loadAsync.mockRejectedValueOnce(new Error('network error'))
    await act(async () => {
      renderer!.update(<Harness locale='ja-JP' onRender={recordFonts} />)
      await Promise.resolve()
    })
    expect(latest).toEqual({
      regular: 'Kalam_400Regular',
      bold: 'Kalam_700Bold',
    })
  })
})
