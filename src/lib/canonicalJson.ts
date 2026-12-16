export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined && typeof item !== 'function')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function canonicalEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  if (a === null || b === null) {
    if (typeof a === 'number' && !Number.isFinite(a)) return b === null
    if (typeof b === 'number' && !Number.isFinite(b)) return a === null
    return false
  }
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Number.isFinite(a) && !Number.isFinite(b)) return true
    return a === b
  }
  if (a instanceof Date || b instanceof Date) {
    if (a instanceof Date && b instanceof Date) {
      const ta = a.getTime()
      const tb = b.getTime()
      return ta === tb || (Number.isNaN(ta) && Number.isNaN(tb))
    }
    if (a instanceof Date && typeof b === 'string') {
      return !Number.isNaN(a.getTime()) && a.toISOString() === b
    }
    if (b instanceof Date && typeof a === 'string') {
      return !Number.isNaN(b.getTime()) && b.toISOString() === a
    }
    return false
  }
  if (typeof a !== 'object' || typeof b !== 'object') return false
  const aIsArray = Array.isArray(a)
  const bIsArray = Array.isArray(b)
  if (aIsArray || bIsArray) {
    if (!aIsArray || !bIsArray || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!canonicalEquals(a[i], b[i])) return false
    }
    return true
  }
  const objA = a as Record<string, unknown>
  const objB = b as Record<string, unknown>
  let countA = 0
  for (const k in objA) {
    if (!Object.prototype.hasOwnProperty.call(objA, k)) continue
    const va = objA[k]
    if (va === undefined || typeof va === 'function') continue
    countA++
    if (!Object.prototype.hasOwnProperty.call(objB, k)) return false
    const vb = objB[k]
    if (vb === undefined || typeof vb === 'function') return false
    if (!canonicalEquals(va, vb)) return false
  }
  let countB = 0
  for (const k in objB) {
    if (!Object.prototype.hasOwnProperty.call(objB, k)) continue
    const vb = objB[k]
    if (vb !== undefined && typeof vb !== 'function') countB++
  }
  return countA === countB
}
