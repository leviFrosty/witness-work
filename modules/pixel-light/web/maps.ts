export const width = 180
export const height = 100
const pixels = width * height
const empty = new Uint8Array(pixels)

function changedRows(previous: Uint8Array | undefined, bytes: Uint8Array) {
  if (previous === bytes) return
  if (!previous) return { start: 0, end: height }
  let first = 0
  while (first < bytes.length && previous[first] === bytes[first]) first++
  if (first === bytes.length) return
  let last = bytes.length - 1
  while (previous[last] === bytes[last]) last--
  const stride = bytes.length / height
  return {
    start: Math.floor(first / stride),
    end: Math.floor(last / stride) + 1,
  }
}

export class RoomMaps {
  readonly inputs: Uint8Array[] = []
  private readonly packed = new Uint8Array(pixels * 2)

  update(index: number, bytes: Uint8Array) {
    const mask = index === 1
    const stride = index === 0 || index === 3 ? width * 4 : width
    if (
      bytes.length !== stride * height &&
      !(mask && bytes.length === 2 * pixels)
    )
      throw new Error('Incorrect room map size')
    const previous = this.inputs[index]
    if (!mask) {
      const rows = changedRows(previous, bytes)
      if (!rows) return
      const offset = rows.start * stride
      const data = bytes.subarray(offset, rows.end * stride)
      let geometryChanged = index !== 0
      if (index === 3 && previous) {
        geometryChanged = false
        for (let tag = offset + 3; tag < rows.end * stride; tag += 4) {
          if (previous[tag] === bytes[tag]) continue
          geometryChanged = true
          break
        }
      }
      if (previous && index !== 3) previous.set(data, offset)
      else this.inputs[index] = bytes.slice()
      return { ...rows, data, geometryChanged }
    }
    const visible = bytes.subarray(0, pixels)
    const rows = changedRows(previous?.subarray(0, pixels), visible)
    const hidden = bytes.length === pixels ? empty : bytes.subarray(pixels)
    const behind = changedRows(
      previous?.length === 2 * pixels ? previous.subarray(pixels) : empty,
      hidden
    )
    if (!rows && !behind) return
    this.inputs[index] = bytes.slice()
    const start = Math.min(rows?.start ?? height, behind?.start ?? height)
    const end = Math.max(rows?.end ?? 0, behind?.end ?? 0)
    for (let pixel = start * width; pixel < end * width; pixel++) {
      this.packed[pixel * 2] = visible[pixel]
      this.packed[pixel * 2 + 1] = hidden[pixel]
    }
    return {
      start,
      end,
      geometryChanged: true,
      data: this.packed.subarray(start * width * 2, end * width * 2),
    }
  }
}
