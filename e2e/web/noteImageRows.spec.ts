import type { Page } from '@playwright/test'
import { contentHash } from '../../src/lib/contentHash'
import { expect, readStoreRow, strings, test } from './fixtures'
import { makePng } from './testFiles'

const en = strings('en-US')

const CONTACT = 'a1b2c3d4-0000-4000-8000-000000000011'
const VISIT = 'b1b2c3d4-0000-4000-8000-000000000012'
const NOTE = 'Field service photos'

const contact = {
  id: CONTACT,
  createdAt: '2026-10-01T10:00:00.000Z',
  name: 'Daniel Okafor',
  address: { line1: '', line2: '', city: '', state: '', zip: '', country: '' },
  email: '',
  phone: '',
  phoneRegionCode: 'US',
  customFields: {},
  updatedAt: 1793403316101,
}

const visit = {
  id: VISIT,
  contact: { id: CONTACT },
  date: '2026-10-02T10:00:00.000Z',
  note: NOTE,
  noteDoc: {
    v: 1,
    textHash: contentHash(NOTE),
    doc: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: NOTE }] }],
    },
  },
  updatedAt: 1793403316101,
}

type Node = {
  type?: string
  attrs?: Record<string, unknown>
  content?: Node[]
}

const storedVisit = async (page: Page) => {
  const row = (await readStoreRow(
    page,
    'mmkv.default',
    'conversations'
  )) as string
  return JSON.parse(row).state.conversations.find(
    (conversation: { id: string }) => conversation.id === VISIT
  )
}

const imagesIn = (doc: Node): Record<string, unknown>[] => {
  const found: Record<string, unknown>[] = []
  const walk = (node: Node) => {
    if (node.type === 'image') found.push(node.attrs ?? {})
    node.content?.forEach(walk)
  }
  walk(doc)
  return found
}

async function openContact(page: Page) {
  await page.getByRole('button', { name: 'Contacts', exact: true }).click()
  await page.getByText('Daniel Okafor').first().click()
  await page
    .getByText('Done', { exact: true })
    .click({ timeout: 8000 })
    .catch(() => undefined)
}

async function openNoteEditor(page: Page) {
  await openContact(page)
  await page.getByTestId(`visit-card-${VISIT}`).first().click()
  await expect(
    page.getByRole('heading', { name: en.visitDetails_title })
  ).toBeVisible()
  await page.getByRole('button', { name: en.edit }).last().click()
  await expect(
    page
      .getByText(en.editConversation, { exact: true })
      .filter({ visible: true })
  ).toBeVisible()
  const editor = page.locator('.ProseMirror')
  const isPhone = (page.viewportSize()?.width ?? 0) < 760
  if (isPhone) {
    await page.getByText(NOTE).filter({ visible: true }).last().click()
  }
  await expect(editor).toBeVisible()
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
}

async function saveNote(page: Page) {
  const done = page.getByTestId('note-editor-done')
  if (await done.isVisible().catch(() => false)) {
    await done.click()
    await page.waitForTimeout(800)
  } else {
    await page.waitForTimeout(400)
  }
  await page.getByRole('button', { name: en.save }).last().click()
}

const pasteFiles = (
  page: Page,
  files: { name: string; type: string; base64: string }[]
) =>
  page.evaluate((items) => {
    const data = new DataTransfer()
    for (const file of items) {
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))
      data.items.add(new File([bytes], file.name, { type: file.type }))
    }
    const editor = document.querySelector('.ProseMirror')!
    const event = new ClipboardEvent('paste', {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(event, 'clipboardData', { value: data })
    editor.dispatchEvent(event)
  }, files)

const png = async (
  name: string,
  width: number,
  height: number,
  flat = false
) => ({
  name,
  type: 'image/png',
  base64: (await makePng(width, height, { flat })).toString('base64'),
})

const shownPhotos = (page: Page) =>
  page.evaluate(
    () =>
      [
        ...document.querySelectorAll<HTMLImageElement>('.note-image img'),
      ].filter((img) => img.complete && img.naturalWidth > 0).length
  )

async function dragBetween(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number }
) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  const steps = 12
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps
    )
  }
  await page.mouse.up()
}

test.describe('arranging photos into rows and grids in notes', () => {
  test.use({
    colorScheme: 'dark',
    seed: { contacts: [contact], conversations: [visit] },
    preferences: { badgesWelcome: 'done', theme: 'dark' },
    signedIn: true,
  })

  test('drags photos side by side, builds a 2x2 grid, and renders them side by side when saved', async ({
    app,
    shot,
  }) => {
    await openNoteEditor(app)

    const isPhone = (app.viewportSize()?.width ?? 0) < 760
    const [w, h] = isPhone ? [300, 400] : [300, 180]
    await pasteFiles(app, [
      await png('p1.png', w, h, false),
      await png('p2.png', w, h, true),
      await png('p3.png', w, h, true),
      await png('p4.png', w, h, false),
    ])
    await expect.poll(() => shownPhotos(app)).toBe(4)

    const frames = app.locator('.note-image')
    await expect(frames).toHaveCount(4)
    await expect(app.locator('.note-image-row')).toHaveCount(0)

    await frames.nth(0).scrollIntoViewIfNeeded()
    const b0 = (await frames.nth(0).boundingBox())!
    const b1 = (await frames.nth(1).boundingBox())!
    expect(b1.y).toBeGreaterThan(b0.y + b0.height - 5)
    await shot('note-editor-before-stacked')

    if (!isPhone) {
      await frames.nth(1).scrollIntoViewIfNeeded()
    }
    const start0 = (await frames.nth(0).boundingBox())!
    const start1 = (await frames.nth(1).boundingBox())!
    await dragBetween(
      app,
      {
        x: start1.x + start1.width / 2,
        y: start1.y + Math.min(start1.height / 2, 40),
      },
      { x: start0.x + start0.width - 12, y: start0.y + start0.height / 2 }
    )

    await expect(app.locator('.note-image-row')).toHaveCount(1)
    const r1Img0 = (await frames.nth(0).boundingBox())!
    const r1Img1 = (await frames.nth(1).boundingBox())!
    expect(Math.abs(r1Img0.y - r1Img1.y)).toBeLessThan(4)
    expect(r1Img1.x).toBeGreaterThan(r1Img0.x + r1Img0.width - 2)
    await shot('note-editor-two-side-by-side')

    await frames.nth(3).scrollIntoViewIfNeeded()
    const b2 = (await frames.nth(2).boundingBox())!
    const b3 = (await frames.nth(3).boundingBox())!
    await dragBetween(
      app,
      { x: b3.x + b3.width / 2, y: b3.y + Math.min(b3.height / 2, 40) },
      { x: b2.x + b2.width - 12, y: b2.y + b2.height / 2 }
    )

    await expect(app.locator('.note-image-row')).toHaveCount(2)
    const r2Img0 = (await frames.nth(2).boundingBox())!
    const r2Img1 = (await frames.nth(3).boundingBox())!
    expect(Math.abs(r2Img0.y - r2Img1.y)).toBeLessThan(4)
    expect(r2Img1.x).toBeGreaterThan(r2Img0.x + r2Img0.width - 2)
    await shot('note-editor-2x2-grid')

    await frames.nth(0).scrollIntoViewIfNeeded()
    const r1Right = (await frames.nth(1).boundingBox())!
    const r2First = (await frames.nth(2).boundingBox())!
    await dragBetween(
      app,
      { x: r2First.x + r2First.width / 2, y: r2First.y + r2First.height / 2 },
      { x: r1Right.x + r1Right.width - 8, y: r1Right.y + r1Right.height / 2 }
    )
    await expect(app.locator('.note-image-row')).toHaveCount(1)
    await expect(app.locator('.note-image-row .note-image')).toHaveCount(3)

    const row1Third = (await frames.nth(2).boundingBox())!
    const fourth = (await frames.nth(3).boundingBox())!
    await dragBetween(
      app,
      {
        x: row1Third.x + row1Third.width / 2,
        y: row1Third.y + row1Third.height / 2,
      },
      { x: fourth.x + 12, y: fourth.y + Math.min(fourth.height / 2, 50) }
    )
    await expect(app.locator('.note-image-row')).toHaveCount(2)

    await saveNote(app)

    await expect
      .poll(async () => {
        const saved = await storedVisit(app)
        return imagesIn(saved.noteDoc.doc).map((img) => Boolean(img.sameRow))
      })
      .toEqual([false, true, false, true])

    const rendered = app.locator('img[src^="blob:"]')
    await expect(rendered).toHaveCount(4)
    const v0 = (await rendered.nth(0).boundingBox())!
    const v1 = (await rendered.nth(1).boundingBox())!
    const v2 = (await rendered.nth(2).boundingBox())!
    const v3 = (await rendered.nth(3).boundingBox())!
    expect(Math.abs(v0.y - v1.y)).toBeLessThan(4)
    expect(v1.x).toBeGreaterThan(v0.x + v0.width - 2)
    expect(Math.abs(v2.y - v3.y)).toBeLessThan(4)
    expect(v3.x).toBeGreaterThan(v2.x + v2.width - 2)
    expect(v2.y).toBeGreaterThan(v0.y + v0.height - 2)
    await shot('visit-details-2x2-grid')
  })
})
