export function compareVersions(first: string, second: string): number {
  const left = first.split('.').map((part) => parseInt(part, 10) || 0)
  const right = second.split('.').map((part) => parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}
