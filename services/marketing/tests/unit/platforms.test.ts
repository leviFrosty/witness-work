import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  HelpCenterError,
  loadHelpCenter,
} from '../../src/lib/help-center/load.ts'

const FIXTURE = path.join(import.meta.dirname, 'fixtures/help')
const QUESTION = 'content/help/en-US/general/contact-support.mdx'

async function load(platformsLine: string | null) {
  const root = await mkdtemp(path.join(tmpdir(), 'ww-help-platforms-'))
  await cp(FIXTURE, root, { recursive: true })
  const file = path.join(root, QUESTION)
  const source = (await readFile(file, 'utf8')).replace(
    /^platforms: .*\n/m,
    platformsLine === null ? '' : `${platformsLine}\n`
  )
  await writeFile(file, source)
  return loadHelpCenter(root)
}

const platformsOf = (center: Awaited<ReturnType<typeof load>>) =>
  center.questions.find((q) => q.id === 'contactSupport')!.platforms

describe('platforms front matter', () => {
  test('omitting platforms means every platform', async () => {
    expect(platformsOf(await load(null))).toEqual(['ios', 'android', 'web'])
  })

  test('accepts web alone and any subset, in a fixed order', async () => {
    expect(platformsOf(await load('platforms: [web]'))).toEqual(['web'])
    expect(platformsOf(await load('platforms: [web, ios]'))).toEqual([
      'ios',
      'web',
    ])
    expect(platformsOf(await load('platforms: [android, ios]'))).toEqual([
      'ios',
      'android',
    ])
    expect(platformsOf(await load('platforms: [web, android, ios]'))).toEqual([
      'ios',
      'android',
      'web',
    ])
  })

  test.each([
    ['an empty list', 'platforms: []'],
    ['an unknown platform', 'platforms: [ios, desktop]'],
    ['a repeated platform', 'platforms: [web, web]'],
    ['a bare string', 'platforms: web'],
  ])('rejects %s and names the valid values', async (_, line) => {
    const error = await load(line).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HelpCenterError)
    expect((error as HelpCenterError).message).toContain(
      '"platforms" must be a list of ios, android and/or web'
    )
  })
})
