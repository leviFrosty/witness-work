import { capture } from './capture.mjs'
import { encode } from './encode.mjs'

const before = capture(true)
if (!process.argv.includes('--baseline-only')) {
  const after = capture(false, before)
  await encode(before, after)
}
