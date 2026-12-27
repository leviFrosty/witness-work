import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  FrameMessage,
  MapFrameOptions,
} from '../../../src/lib/mapsFrame/protocol'
import { createMapKitEngine } from './mapkitEngine'

const baseOptions: MapFrameOptions = {
  colorScheme: 'light',
  layer: 'standard',
  padding: { top: 0, right: 0, bottom: 0, left: 0 },
  interactive: true,
  showsPointsOfInterest: true,
}

const sampleRegion = {
  latitude: 40.7,
  longitude: -74.0,
  latitudeDelta: 0.1,
  longitudeDelta: 0.1,
}

function pointerEvent(
  type: string,
  init: { pointerId?: number; pointerType?: string; buttons?: number } = {}
) {
  const event = new Event(type)
  Object.assign(event, init)
  return event
}

function wheelEvent(
  init: { deltaX?: number; deltaY?: number; deltaZ?: number } = { deltaY: -100 }
) {
  const event = new Event('wheel')
  Object.assign(event, { deltaX: 0, deltaY: 0, deltaZ: 0, ...init })
  return event
}

async function setup(options: MapFrameOptions = baseOptions) {
  vi.useFakeTimers()
  const win = new EventTarget() as EventTarget & {
    mapkit?: unknown
    scrollX: number
    scrollY: number
  }
  win.scrollX = 0
  win.scrollY = 0

  const doc = new EventTarget() as EventTarget & { hidden: boolean }
  doc.hidden = false

  const elementTarget = new EventTarget()
  const element = Object.assign(elementTarget, {
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 400,
      height: 300,
    }),
  }) as unknown as HTMLElement

  const mapListeners = new Map<string, ((event?: unknown) => void)[]>()
  const emitMap = (type: string, event?: unknown) => {
    for (const listener of mapListeners.get(type) ?? []) listener(event)
  }

  let resizeCallback: (() => void) | null = null
  class FakeResizeObserver {
    constructor(cb: () => void) {
      resizeCallback = cb
    }
    observe() {}
    disconnect() {}
  }

  let rafCallbacks: (() => void)[] = []
  const flushRaf = () => {
    const next = rafCallbacks
    rafCallbacks = []
    next.forEach((cb) => cb())
  }

  let mapInstance: {
    padding: { top: number; right: number; bottom: number; left: number }
    region: {
      center: { latitude: number; longitude: number }
      span: { latitudeDelta: number; longitudeDelta: number }
    }
    visibleMapRect: {
      origin: { x: number; y: number }
      size: { width: number; height: number }
    }
    isScrollEnabled: boolean
    isZoomEnabled: boolean
    setRegionAnimated: ReturnType<typeof vi.fn>
    setCenterAnimated: ReturnType<typeof vi.fn>
    addEventListener: (type: string, fn: (event?: unknown) => void) => void
  } | null = null

  class FakePadding {
    constructor(
      public top: number,
      public right: number,
      public bottom: number,
      public left: number
    ) {}
  }
  class FakeCoordinate {
    constructor(
      public latitude: number,
      public longitude: number
    ) {}
  }
  class FakeCoordinateSpan {
    constructor(
      public latitudeDelta: number,
      public longitudeDelta: number
    ) {}
  }
  class FakeCoordinateRegion {
    constructor(
      public center: FakeCoordinate,
      public span: FakeCoordinateSpan
    ) {}
  }
  class FakeMap {
    static MapTypes = {
      Standard: 'standard',
      Satellite: 'satellite',
      Hybrid: 'hybrid',
    }
    static ColorSchemes = { Light: 'light', Dark: 'dark' }
    padding: FakePadding
    isScrollEnabled: boolean
    isZoomEnabled: boolean
    region = new FakeCoordinateRegion(
      new FakeCoordinate(sampleRegion.latitude, sampleRegion.longitude),
      new FakeCoordinateSpan(
        sampleRegion.latitudeDelta,
        sampleRegion.longitudeDelta
      )
    )
    visibleMapRect = {
      origin: { x: 0.25, y: 0.25 },
      size: { width: 0.1, height: 0.1 },
    }
    setRegionAnimated = vi.fn()
    setCenterAnimated = vi.fn()

    constructor(_el: HTMLElement, opts: Record<string, unknown>) {
      this.padding = opts.padding as FakePadding
      this.isScrollEnabled = Boolean(opts.isScrollEnabled)
      this.isZoomEnabled = Boolean(opts.isZoomEnabled)
    }

    addEventListener(type: string, fn: (event?: unknown) => void) {
      const list = mapListeners.get(type) ?? []
      list.push(fn)
      mapListeners.set(type, list)
    }
  }

  win.mapkit = {
    FeatureVisibility: { Hidden: 'hidden' },
    Padding: FakePadding,
    Coordinate: FakeCoordinate,
    CoordinateSpan: FakeCoordinateSpan,
    CoordinateRegion: FakeCoordinateRegion,
    Map: new Proxy(FakeMap, {
      construct(Target, args, newTarget) {
        const created = Reflect.construct(Target, args, newTarget) as FakeMap
        mapInstance = created
        return created
      },
    }),
    addEventListener: vi.fn(),
    init: vi.fn(),
    load: vi.fn(async () => {}),
  }

  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    rafCallbacks.push(cb)
    return rafCallbacks.length
  })

  const messages: FrameMessage[] = []
  const engine = createMapKitEngine(element)
  await engine.start(
    {
      language: 'en-US',
      options,
      token: async () => 'token',
    },
    (message) => messages.push(message)
  )
  messages.length = 0

  const regionEvents = () =>
    messages
      .filter(
        (m): m is Extract<FrameMessage, { type: 'region' }> =>
          m.type === 'region'
      )
      .map(({ phase, byUser }) => ({ phase, byUser }))

  return {
    engine,
    element,
    win,
    doc,
    map: mapInstance!,
    messages,
    regionEvents,
    emitMap,
    flushRaf,
    triggerResize: () => resizeCallback?.(),
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('createMapKitEngine gesture attribution', () => {
  it('attributes pointer drag as byUser and resets after region-change-end', async () => {
    const ctx = await setup()
    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse' })
    )
    ctx.emitMap('region-change-start')
    ctx.win.dispatchEvent(
      pointerEvent('pointerup', { pointerId: 1, pointerType: 'mouse' })
    )
    ctx.flushRaf()
    ctx.emitMap('region-change-end')

    ctx.engine.setCamera(sampleRegion, 300)
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    expect(ctx.regionEvents()).toEqual([
      { phase: 'start', byUser: true },
      { phase: 'change', byUser: true },
      { phase: 'end', byUser: true },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
    ])
  })

  it('clears pointer state on pointercancel so subsequent programmatic moves are not byUser', async () => {
    const ctx = await setup()
    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 7, pointerType: 'touch' })
    )
    ctx.win.dispatchEvent(
      pointerEvent('pointercancel', { pointerId: 7, pointerType: 'touch' })
    )

    ctx.engine.setCenter({ latitude: 41, longitude: -73 }, 200)
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    expect(ctx.regionEvents()).toEqual([
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
    ])
  })

  it('clears pointer state on window blur, hidden document, mouse pointerleave, and unpressed pointermove', async () => {
    const ctx = await setup()

    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse' })
    )
    ctx.win.dispatchEvent(new Event('blur'))
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 2, pointerType: 'touch' })
    )
    ctx.doc.hidden = true
    ctx.doc.dispatchEvent(new Event('visibilitychange'))
    ctx.doc.hidden = false
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 3, pointerType: 'mouse' })
    )
    ctx.element.dispatchEvent(
      pointerEvent('pointerleave', { pointerId: 3, pointerType: 'mouse' })
    )
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 4, pointerType: 'mouse' })
    )
    ctx.win.dispatchEvent(
      pointerEvent('pointermove', {
        pointerId: 4,
        pointerType: 'mouse',
        buttons: 0,
      })
    )
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    expect(ctx.regionEvents()).toEqual([
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
    ])
  })

  it('tracks multi-touch pointers independently', async () => {
    const ctx = await setup()
    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 1, pointerType: 'touch' })
    )
    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 2, pointerType: 'touch' })
    )
    ctx.win.dispatchEvent(
      pointerEvent('pointerup', { pointerId: 1, pointerType: 'touch' })
    )

    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    ctx.win.dispatchEvent(
      pointerEvent('pointerup', { pointerId: 2, pointerType: 'touch' })
    )
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    expect(ctx.regionEvents()).toEqual([
      { phase: 'start', byUser: true },
      { phase: 'end', byUser: true },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
    ])
  })

  it('attributes wheel zoom as byUser when region-change-start fires promptly', async () => {
    const ctx = await setup()
    ctx.element.dispatchEvent(wheelEvent({ deltaY: -120 }))
    vi.advanceTimersByTime(20)
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    expect(ctx.regionEvents()).toEqual([
      { phase: 'start', byUser: true },
      { phase: 'end', byUser: true },
    ])
  })

  it('does not leave byUser stuck after wheel in non-interactive mode', async () => {
    const ctx = await setup({ ...baseOptions, interactive: false })
    ctx.element.dispatchEvent(wheelEvent({ deltaY: -120 }))
    ctx.triggerResize()

    ctx.engine.setCamera(sampleRegion, 0)
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    expect(ctx.regionEvents()).toEqual([
      { phase: 'end', byUser: false },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
    ])
  })

  it('does not taint programmatic moves, resize, or later region changes after a no-op wheel', async () => {
    const ctx = await setup()

    ctx.element.dispatchEvent(wheelEvent({ deltaY: -120 }))
    ctx.triggerResize()
    ctx.engine.setCamera(sampleRegion, 300)
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    ctx.element.dispatchEvent(wheelEvent({ deltaY: -120 }))
    ctx.engine.fit(
      [
        { latitude: 40.7, longitude: -74.0 },
        { latitude: 40.8, longitude: -73.9 },
      ],
      { top: 0, right: 0, bottom: 0, left: 0 },
      true
    )
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    ctx.element.dispatchEvent(wheelEvent({ deltaY: -120 }))
    vi.advanceTimersByTime(300)
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    expect(ctx.regionEvents()).toEqual([
      { phase: 'end', byUser: false },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
    ])
  })

  it('attributes synchronous programmatic moves as not byUser even while a pointer is down', async () => {
    const ctx = await setup()
    ctx.map.setRegionAnimated.mockImplementation(() => {
      ctx.emitMap('region-change-start')
      ctx.emitMap('region-change-end')
    })

    ctx.element.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse' })
    )
    ctx.engine.setCamera(sampleRegion, 0)

    expect(ctx.regionEvents()).toEqual([
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
    ])
  })

  it('preserves a fresh wheel gesture that interrupts a programmatic animation', async () => {
    const ctx = await setup()
    ctx.engine.setCamera(sampleRegion, 500)
    ctx.emitMap('region-change-start')

    ctx.element.dispatchEvent(wheelEvent({ deltaY: -120 }))
    ctx.emitMap('region-change-end')
    ctx.emitMap('region-change-start')
    ctx.emitMap('region-change-end')

    expect(ctx.regionEvents()).toEqual([
      { phase: 'start', byUser: false },
      { phase: 'end', byUser: false },
      { phase: 'start', byUser: true },
      { phase: 'end', byUser: true },
    ])
  })
})
