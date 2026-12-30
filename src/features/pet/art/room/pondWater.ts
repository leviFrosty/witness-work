import {
  createBuffer,
  createMask,
  type PixelBuffer,
  type PixelMask,
} from '@/lib/pixelArt'
import { blend, isDarkTime } from '../fx'
import { SCENE_H, SCENE_W } from '../layout'
import { OPTIC, writeOptics } from '../optics'
import { FLOOR_TOP, visitWaterPixels } from './floor'
import type { RoomMoment } from './live'

const START = FLOOR_TOP * SCENE_W
const ROWS = SCENE_H - FLOOR_TOP
const STRIDE = SCENE_W + 2

export function swell(x: number, y: number, tMs: number) {
  return Math.sin((x + 3 * y) * 0.113 - tMs * 0.00132)
}

export class PondWater {
  private readonly wet = createMask(SCENE_W, SCENE_H)
  readonly exposed = createMask(SCENE_W, SCENE_H)
  readonly scales = new Float32Array(SCENE_W * SCENE_H)
  private readonly heights = new Float32Array(STRIDE * (ROWS + 2))
  private readonly submerged = new Uint8ClampedArray(4 * SCENE_W * ROWS)
  private readonly swellLine = new Float32Array(STRIDE + 3 * (ROWS + 1))
  private readonly cross = new Float32Array(STRIDE + 2 * (ROWS + 1))
  private readonly ripple = new Float32Array(STRIDE + 5 * (ROWS + 1))

  constructor() {
    visitWaterPixels(createBuffer(SCENE_W, SCENE_H), 'koi', (p) => {
      this.wet.data[p] = 1
    })
  }

  begin(open: PixelMask, tMs: number) {
    const wet = this.exposed.data
    for (let p = START; p < wet.length; p++)
      wet[p] = open.data[p] & this.wet.data[p]
    this.scales.fill(0, START)
    for (let i = 0; i < this.swellLine.length; i++)
      this.swellLine[i] = 1.24 * swell(i - 1, FLOOR_TOP - 1, tMs)
    for (let i = 0; i < this.cross.length; i++) {
      this.cross[i] = 0.88 * Math.sin(0.195 * i - 0.00174 * tMs)
    }
    for (let i = 0; i < this.ripple.length; i++) {
      this.ripple[i] = 0.5 * Math.sin(0.175 * i + 0.00223 * tMs)
    }
    for (let y = 0; y < ROWS + 2; y++)
      for (let x = 0; x < STRIDE; x++)
        this.heights[y * STRIDE + x] =
          this.swellLine[x + 3 * y] +
          this.cross[x + 2 * (ROWS + 1 - y)] +
          this.ripple[x + 5 * y]
  }

  wake(cx: number, cy: number, phase: number, strength: number) {
    const radius = 1.5 + 6 * phase
    const amplitude = strength * Math.sin(Math.PI * phase)
    const left = Math.max(-1, Math.floor(cx - 9))
    const right = Math.min(SCENE_W, Math.ceil(cx + 9))
    const top = Math.max(FLOOR_TOP - 1, Math.floor(cy - 5))
    const bottom = Math.min(SCENE_H, Math.ceil(cy + 5))
    for (let y = top; y <= bottom; y++) {
      const dy = (y - cy) * 1.9
      for (let x = left; x <= right; x++) {
        const dx = x - cx
        const d = Math.sqrt(dx * dx + dy * dy) - radius
        if (Math.abs(d) < 1.5)
          this.heights[(y - FLOOR_TOP + 1) * STRIDE + x + 1] +=
            amplitude * (1 - (d * d) / 2.25)
      }
    }
  }

  render(buf: PixelBuffer, m: RoomMoment) {
    const data = buf.data
    const source = this.submerged
    source.set(data.subarray(START * 4))
    const wet = this.exposed.data
    const h = this.heights
    const relief = m.relief?.data
    const glow = isDarkTime(m.time) ? 0.19 : 0.065
    for (let y = 0; y < ROWS; y++) {
      const depth = y / ROWS
      for (let x = 0; x < SCENE_W; x++) {
        const p = START + y * SCENE_W + x
        if (!wet[p]) continue
        const i = (y + 1) * STRIDE + x + 1
        const height = h[i]
        if (relief)
          relief[p] =
            (relief[p] & 0xf0) |
            Math.round(4 + Math.max(-3, Math.min(3, height)))
        const dx = h[i + 1] - h[i - 1]
        const dy = h[i + STRIDE] - h[i - STRIDE]
        let across = p + (dx < 0 ? -1 : 1)
        let along = p + (dy < 0 ? -SCENE_W : SCENE_W)
        if (x === 0 || x === SCENE_W - 1 || !wet[across]) across = p
        if (!wet[along]) along = p
        const ax = Math.abs(dx) * 0.6
        const ay = Math.abs(dy) * 0.26
        const nearFish = Math.max(
          this.scales[p],
          this.scales[across],
          this.scales[along]
        )
        const scale = (1 - 0.72 * nearFish) / Math.max(1, (ax + ay) / 0.78)
        const u = ax * scale
        const v = ay * scale
        const w = 1 - u - v
        const fish =
          w * this.scales[p] + u * this.scales[across] + v * this.scales[along]
        const curvature =
          4 * height - h[i + 1] - h[i - 1] - h[i + STRIDE] - h[i - STRIDE]
        const focus = Math.min(1, Math.max(0, (curvature - 0.52) * 2.7))
        const gleam = Math.max(0, Math.min(1, (dy - 1.52) * 3))
        const veil = (0.23 + 0.28 * depth - 0.075 * height) * (1 - 0.94 * fish)
        const light = (focus * focus * 0.5 + gleam * 0.46) * (1 - 0.48 * fish)
        const a = (p - START) * 4
        const b = (across - START) * 4
        const c = (along - START) * 4
        const k = p * 4
        for (let channel = 0; channel < 3; channel++) {
          const color =
            w * source[a + channel] +
            u * source[b + channel] +
            v * source[c + channel]
          const transmitted = color + (DEEP[channel] - color) * veil
          data[k + channel] =
            transmitted + (FOAM[channel] - transmitted) * light
        }
        if (fish > 0 && m.optics) {
          const color = (data[k] << 16) | (data[k + 1] << 8) | data[k + 2]
          writeOptics(
            m.optics,
            p,
            OPTIC.glass,
            color,
            fish * (glow + focus * 0.13)
          )
        }
      }
    }
  }

  twinkle(
    buf: PixelBuffer,
    m: RoomMoment,
    x: number,
    y: number,
    strength: number
  ) {
    if (strength <= 0) return
    const cx = Math.round(x)
    const cy = Math.round(y)
    for (const [dx, dy] of SPARK) {
      const col = cx + dx
      const row = cy + dy
      if (col < 0 || col >= SCENE_W || row < FLOOR_TOP || row >= SCENE_H)
        continue
      const p = row * SCENE_W + col
      if (!this.exposed.data[p]) continue
      const a = dx || dy ? Math.max(0, strength - 0.45) : strength
      if (!a) continue
      blend(buf, col, row, 0xf4fffa, a)
      if (m.optics && a * 255 > m.optics.data[p * 4 + 2])
        writeOptics(m.optics, p, OPTIC.glass, 0x96fbff, a)
    }
  }
}

const DEEP = [3, 48, 115]
const FOAM = [184, 254, 240]
const SPARK = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
] as const
