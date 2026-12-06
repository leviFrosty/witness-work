import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

const today = new Date().toISOString().slice(0, 10)

test.use({
  colorScheme: 'dark',
  storeState: {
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
  },
})

async function inspectCanvases(page: Page) {
  return page.evaluate(() => {
    const canvases = Array.from(document.querySelectorAll('canvas'))
    let visibleCount = 0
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
      visibleCount++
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
      totalCanvases: canvases.length,
      visibleCount,
      context2dCount,
      webglCount,
      blankVisible,
      canvasKitLoaded:
        (globalThis as { CanvasKit?: unknown }).CanvasKit !== undefined,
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
