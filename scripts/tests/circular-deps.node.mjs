import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import {
  extractValueImports,
  findCircularDependencies,
} from '../check-circular-deps.mjs'

const dirs = []
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-cycles-'))
  dirs.push(dir)
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }
  return dir
}

test('ignores type-only imports and finds value imports', () => {
  const imports = extractValueImports(
    [
      "import type { Foo } from './a'",
      "import { type Bar, baz } from './b'",
      "export type { Qux } from './c'",
      "export { real } from './d'",
      'console.log(baz, real)',
    ].join('\n'),
    'sample.ts'
  )
  assert.deepEqual(imports, ['./b', './d'])
})

test('reports no cycles for acyclic graphs and type-only back-edges', () => {
  const root = makeRepo({
    'src/app/App.tsx':
      "import { a } from '@/a'\nexport const app = () => a()\n",
    'src/a.ts':
      "import { b } from './b'\nexport type AType = { x: number }\nexport const a = () => b()\n",
    'src/b/index.ts':
      "import type { AType } from '@/a'\nexport const b = (): AType => ({ x: 1 })\n",
  })
  const result = findCircularDependencies('src/app/App.tsx', { root })
  assert.equal(result.files, 3)
  assert.deepEqual(result.cycles, [])
})

test('detects direct and transitive circular value imports', () => {
  const root = makeRepo({
    'src/app/App.tsx': "import { a } from '@/a'\nexport const app = a\n",
    'src/a.ts': "import { b } from './b'\nexport const a = () => b()\n",
    'src/b.ts': "import { c } from './c'\nexport const b = () => c()\n",
    'src/c.ts': "import { a } from '@/a'\nexport const c = () => a()\n",
  })
  const result = findCircularDependencies('src/app/App.tsx', { root })
  assert.equal(result.files, 4)
  assert.deepEqual(result.cycles, [['src/a.ts', 'src/b.ts', 'src/c.ts']])
})
