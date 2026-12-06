import * as Font from 'expo-font'

const inFlight = new Map<string, Promise<void>>()

export async function loadFonts(fontModules: Record<string, number>) {
  const toStart: Record<string, number> = {}
  const waits: Promise<void>[] = []
  for (const [family, module] of Object.entries(fontModules)) {
    const existing = inFlight.get(family)
    if (existing) {
      waits.push(existing)
    } else if (!Font.isLoaded(family) || Font.isLoading(family)) {
      toStart[family] = module
    }
  }

  const startFamilies = Object.keys(toStart)
  if (startFamilies.length > 0) {
    const promise = Font.loadAsync(toStart).finally(() => {
      for (const family of startFamilies) inFlight.delete(family)
    })
    for (const family of startFamilies) inFlight.set(family, promise)
    waits.push(promise)
  }

  if (waits.length > 0) await Promise.all(waits)
}
