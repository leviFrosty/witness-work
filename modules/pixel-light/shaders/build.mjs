import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { roomShaders } from './index.ts'

const output = process.argv[2]
if (!output) throw new Error('Usage: node build.mjs <outDir>')
mkdirSync(output, { recursive: true })
for (const [pass, source] of Object.entries(roomShaders(true))) {
  const name = pass === 'vertex' ? 'fullscreen.vert' : `${pass}.frag`
  writeFileSync(join(output, name), source)
}
const precise = roomShaders(true, true)
for (const pass of ['direct', 'bounce', 'final']) {
  writeFileSync(join(output, `${pass}16.frag`), precise[pass])
}
