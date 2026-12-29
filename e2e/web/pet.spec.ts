import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import sharp from 'sharp'
import { expect, test } from './fixtures'

const today = new Date().toISOString().slice(0, 10)

const petState = {
  petCompanion: {
    pet: {
      id: 'pet',
      species: 'dog',
      coat: 'gold',
      name: 'Navi',
      adoptedOn: today,
      wakes: [],
      keepsakes: [],
      seed: 'abc1234def5678',
      updatedAt: 1700000000000,
    },
    room: {
      id: 'pet-room',
      wallPattern: 'brick',
      wallColor: 'terracotta',
      wallColors: {},
      floor: 'oak',
      bed: 'basket',
      shelf: 'books',
      light: 'lamp',
      rug: 'braided',
      window: { time: 'day', season: 'spring' },
      sign: 'none',
      hat: 'duck',
      unlockedItems: [],
      purchases: [{ item: 'hat:duck', price: 0, on: today }],
      updatedAt: 1700000000000,
    },
    deletedPetRecords: [],
  },
}

test.use({
  colorScheme: 'dark',
  storeState: { ...petState, labs: { choices: { pixelLight: false } } },
})

test.describe('Room lighting', () => {
  test.use({
    preferences: { developerTools: true },
    storeState: {
      ...petState,
      labs: { choices: { pixelLight: true } },
      'pixel-room-graphics': { monitor: true, profile: 'high' },
    },
  })

  test('renders the room with WebGL2 and repaints in 2D after context loss', async ({
    app,
  }, testInfo) => {
    const supported = await app.evaluate(() => {
      const context = document.createElement('canvas').getContext('webgl2')
      const loss = context?.getExtension('WEBGL_lose_context')
      loss?.loseContext()
      return Boolean(loss)
    })
    test.skip(!supported, 'No WebGL2 context loss extension')
    await app.getByText('Navi', { exact: true }).first().click()
    await expect(app.getByText('No hat', { exact: true })).toBeVisible()
    const monitor = app.getByTestId('room-monitor')
    await expect(monitor).toBeVisible({ timeout: 20000 })
    await expect(monitor).toContainText('WebGL2')
    await expect(monitor).toContainText('High')
    const room = app.locator('canvas[width="292"][height="180"]:visible').last()
    await expect(room).toBeVisible()
    const style =
      '[data-testid="room-monitor"] { visibility: hidden !important }'
    await expect
      .poll(async () => {
        const { channels } = await sharp(
          await room.screenshot({ style })
        ).stats()
        return channels.slice(0, 3).some(({ stdev }) => stdev > 10)
      })
      .toBe(true)
    const captureDir = process.env.WW_PET_SHOTS
    if (captureDir)
      await app.screenshot({
        style,
        path: path.join(captureDir, `room-webgl-${testInfo.project.name}.png`),
      })
    const lost = await room.evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('webgl2')
      const loss = context?.getExtension('WEBGL_lose_context')
      loss?.loseContext()
      return Boolean(loss)
    })
    expect(lost).toBe(true)
    await expect(monitor).not.toBeVisible()
    const fallback = app
      .locator('canvas[width="146"][height="90"]:visible')
      .last()
    await expect
      .poll(() =>
        fallback.evaluate(
          (canvas: HTMLCanvasElement) =>
            canvas.getContext('2d')?.getImageData(73, 45, 1, 1).data[3]
        )
      )
      .toBe(255)
  })
})

async function inspectCanvases(page: Page) {
  return page.evaluate(() => {
    const canvases = Array.from(document.querySelectorAll('canvas'))
    let context2dCount = 0
    let webglCount = 0
    let blankVisible = 0
    for (const c of canvases) {
      const rect = c.getBoundingClientRect()
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        getComputedStyle(c).visibility !== 'hidden'
      if (!visible) continue
      const ctx2d = c.getContext('2d')
      if (ctx2d) {
        context2dCount++
        if (c.width === 0 || c.height === 0) {
          blankVisible++
          continue
        }
        const { data } = ctx2d.getImageData(0, 0, c.width, c.height)
        let hasPixel = false
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] !== 0) {
            hasPixel = true
            break
          }
        }
        if (!hasPixel) blankVisible++
      } else {
        webglCount++
      }
    }
    return {
      context2dCount,
      webglCount,
      blankVisible,
    }
  })
}

test('Pet Room, Pet Shop, and Pet Share render crisply via 2D canvas without WebGL or CanvasKit', async ({
  app,
}, testInfo) => {
  const captureDir = process.env.WW_PET_SHOTS
  if (captureDir) fs.mkdirSync(captureDir, { recursive: true })

  const webglWarnings: string[] = []
  app.on('console', (msg) => {
    if (/too many active webgl|context.*lost/i.test(msg.text()))
      webglWarnings.push(msg.text())
  })

  const navi = app.getByText('Navi', { exact: true }).first()
  await expect(navi).toBeVisible({ timeout: 30_000 })
  await app.waitForTimeout(500)
  if (captureDir)
    await app.screenshot({
      path: path.join(captureDir, `after-home-${testInfo.project.name}.png`),
    })

  await navi.click()
  await expect(app.getByText('No hat', { exact: true })).toBeVisible({
    timeout: 20_000,
  })
  await expect
    .poll(async () => {
      const s = await inspectCanvases(app)
      return s.context2dCount >= 20 && s.blankVisible === 0
    })
    .toBe(true)

  const roomStats = await inspectCanvases(app)
  expect(roomStats.context2dCount).toBeGreaterThanOrEqual(20)
  expect(roomStats.webglCount).toBeLessThanOrEqual(1)
  expect(roomStats.blankVisible).toBe(0)
  expect(webglWarnings).toEqual([])

  if (captureDir)
    await app.screenshot({
      path: path.join(
        captureDir,
        `after-pet-room-${testInfo.project.name}.png`
      ),
    })

  await app.getByRole('tab', { name: /^Wall/ }).click()
  await expect(app.getByText(/Wall/i).first()).toBeVisible()
  await app.getByRole('tab', { name: /^Hat/ }).click()
  await app.getByRole('radio', { name: 'No hat' }).click()
  await expect(app.getByText('No hat on')).toBeVisible()

  await app.getByRole('button', { name: 'Shop', exact: true }).click()
  await expect(app.getByRole('heading', { name: 'Shop' })).toBeVisible({
    timeout: 15_000,
  })
  await expect
    .poll(async () => {
      const s = await inspectCanvases(app)
      return s.context2dCount >= 80 && s.blankVisible === 0
    })
    .toBe(true)

  const shopStats = await inspectCanvases(app)
  expect(shopStats.context2dCount).toBeGreaterThanOrEqual(80)
  expect(shopStats.webglCount).toBeLessThanOrEqual(1)
  expect(shopStats.blankVisible).toBe(0)
  expect(webglWarnings).toEqual([])

  if (captureDir)
    await app.screenshot({
      path: path.join(
        captureDir,
        `after-pet-shop-${testInfo.project.name}.png`
      ),
    })

  await app.getByRole('button', { name: 'Back' }).click()
  await expect(app.getByText('No hat', { exact: true })).toBeVisible()
  await app.getByRole('button', { name: 'Share' }).click()
  await expect(app.getByRole('heading', { name: /Share Navi/i })).toBeVisible({
    timeout: 15_000,
  })
  const shareImgCount = await app.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll('img')).filter((img) =>
      img.src.startsWith('data:image/png;base64,')
    )
    return imgs.filter((img) => img.complete && img.naturalWidth > 0).length
  })
  expect(shareImgCount).toBeGreaterThanOrEqual(2)
})

test('Pet Picker renders every species sprite above its card frame', async ({
  app,
}) => {
  await app.getByText('Navi', { exact: true }).first().click()
  await expect(app.getByRole('button', { name: 'Settings' })).toBeVisible({
    timeout: 20_000,
  })
  await app.getByRole('button', { name: 'Settings' }).click()
  await expect(app.getByText('Change pet', { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  await app.getByText('Change pet', { exact: true }).click()

  const species = ['Lion cub', 'Pup', 'Kitten', 'Donkey', 'Lamb']
  for (const label of species) {
    const card = app.getByRole('radio', { name: label })
    await expect(card).toBeVisible({ timeout: 15_000 })
    const sprite = card.locator('canvas[width="32"][height="32"]')
    await expect(sprite).toBeVisible()

    const state = await sprite.evaluate((canvas: HTMLCanvasElement) => {
      const style = getComputedStyle(canvas)
      const ctx = canvas.getContext('2d')
      const data = ctx?.getImageData(0, 0, canvas.width, canvas.height).data
      let nonEmpty = 0
      if (data) {
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] !== 0) nonEmpty++
        }
      }
      return { position: style.position, nonEmpty }
    })
    expect(state.position).not.toBe('static')
    expect(state.nonEmpty).toBeGreaterThan(100)

    const png = await sprite.screenshot()
    const { data, info } = await sharp(png)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const colors = new Set<number>()
    for (let i = 0; i < data.length; i += info.channels) {
      colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
    }
    expect(colors.size).toBeGreaterThan(5)
  }
})
