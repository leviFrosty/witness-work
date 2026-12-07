import { expect, test } from './fixtures'

test.use({
  colorScheme: 'dark',
})

const PET_STORE_STATE = {
  petCompanion: {
    pet: {
      id: 'pet',
      species: 'dog',
      coat: 'gold',
      name: 'Navi',
      adoptedOn: '2026-01-01',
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
      purchases: [{ item: 'hat:duck', price: 0, on: '2026-01-01' }],
      updatedAt: 1700000000000,
    },
    deletedPetRecords: [],
  },
}

test.describe('add time confetti, coin counting, and reward sounds', () => {
  test.use({
    preferences: {
      audioEnabled: true,
      rewardAnimations: true,
      rewardSounds: 'signature',
      role: 'regularPioneer',
      roleHistory: null,
    },
    storeState: PET_STORE_STATE,
  })

  test('renders Lottie confetti, animates coin counting, and plays Web Audio reward sounds', async ({
    app,
  }) => {
    await app.waitForTimeout(1500)

    await app.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      const rates: number[] = []
      const phases: string[] = []
      const shownValues: number[] = []
      w.__rates = rates
      w.__phases = phases
      w.__shownValues = shownValues

      const origStart = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        rates.push(Number(this.playbackRate.value.toFixed(2)))
        return origStart.apply(this, args as [])
      }

      const dev = (
        globalThis as unknown as {
          __WW_DEV__?: {
            stores: {
              rewardStack: {
                subscribe: (
                  fn: (s: { run: Record<string, unknown> | null }) => void
                ) => void
              }
            }
          }
        }
      ).__WW_DEV__
      dev?.stores.rewardStack.subscribe((state) => {
        if (!state.run) return
        phases.push(String(state.run.phase))
        shownValues.push(Number(state.run.shown))
      })
    })

    await app.getByRole('button', { name: 'Quick Action' }).click()
    await app
      .getByRole('dialog')
      .getByRole('button', { name: 'Add Time' })
      .click()
    await app.getByTestId('time-entry-duration-pill').click()
    await app.getByRole('listbox', { name: 'Hours' }).selectOption('2')
    await app.getByRole('button', { name: 'Done' }).click()
    await app.getByTestId('time-entry-save').click()

    await expect
      .poll(() =>
        app.evaluate(
          () =>
            document.querySelectorAll('svg[viewBox="0 0 1080 1000"] path')
              .length
        )
      )
      .toBeGreaterThan(0)

    await expect(app.getByTestId('reward-stack-skip')).toBeVisible({
      timeout: 5_000,
    })

    await expect
      .poll(
        () =>
          app.evaluate(() => {
            const w = window as unknown as Record<string, unknown>
            return (w.__shownValues as number[]).includes(10)
          }),
        { timeout: 6_000 }
      )
      .toBe(true)

    const report = await app.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      return {
        rates: w.__rates as number[],
        phases: w.__phases as string[],
        shownValues: w.__shownValues as number[],
      }
    })

    expect(report.phases).toContain('play')
    expect(report.phases).toContain('fly')
    expect(report.phases).toContain('count')
    expect(report.shownValues[0]).toBe(0)
    expect(report.shownValues[report.shownValues.length - 1]).toBe(10)
    expect(report.rates.length).toBeGreaterThanOrEqual(10)
    expect(Math.max(...report.rates)).toBeGreaterThan(1.3)
  })

  test('plays multi-line reward sample with slam, fly, count, and sounds', async ({
    app,
  }) => {
    await app.waitForTimeout(1500)

    await app.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      const rates: number[] = []
      const phases: string[] = []
      w.__rates = rates
      w.__phases = phases

      const origStart = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        rates.push(Number(this.playbackRate.value.toFixed(2)))
        return origStart.apply(this, args as [])
      }

      const dev = (
        globalThis as unknown as {
          __WW_DEV__?: {
            stores: {
              rewardStack: {
                subscribe: (
                  fn: (s: { run: Record<string, unknown> | null }) => void
                ) => void
              }
            }
          }
        }
      ).__WW_DEV__
      dev?.stores.rewardStack.subscribe((state) => {
        if (state.run) phases.push(String(state.run.phase))
      })
    })

    await app.getByRole('button', { name: 'Settings', exact: true }).click()
    await app.getByPlaceholder('Search settings').fill('Rewards')
    await app
      .getByRole('button', { name: /Rewards/i })
      .first()
      .click()

    const sampleBtn = app.getByRole('button', { name: 'Play a sample' })
    await expect(sampleBtn).toBeVisible({ timeout: 10_000 })
    await app.getByRole('button', { name: /^Signature/ }).click()
    await app.waitForTimeout(400)
    await sampleBtn.click()

    await expect
      .poll(
        () =>
          app.evaluate(() => {
            const w = window as unknown as Record<string, unknown>
            return (w.__phases as string[]).includes('count')
          }),
        { timeout: 8_000 }
      )
      .toBe(true)

    await app.waitForTimeout(1000)

    const report = await app.evaluate(() => {
      const w = window as unknown as Record<string, unknown>
      return {
        rates: w.__rates as number[],
        phases: w.__phases as string[],
      }
    })
    expect(report.phases).toContain('play')
    expect(report.phases).toContain('slam')
    expect(report.phases).toContain('fly')
    expect(report.phases).toContain('count')
    expect(report.rates.length).toBeGreaterThanOrEqual(12)
  })
})

test.describe('publisher checkbox checkmark Lottie', () => {
  test.use({
    preferences: {
      audioEnabled: true,
      role: 'publisher',
      roleHistory: null,
      trackPublisherHours: false,
    },
  })

  test('renders checkMark Lottie SVG when checking off monthly participation', async ({
    app,
  }) => {
    const checkbox = app.getByRole('checkbox', {
      name: /Shared the good news/i,
    })
    await expect(checkbox).toBeVisible({ timeout: 20_000 })
    await checkbox.click()

    await expect
      .poll(() =>
        app.evaluate(
          () =>
            document.querySelectorAll('svg[viewBox="0 0 1920 1080"] path')
              .length
        )
      )
      .toBeGreaterThan(0)
  })
})

test.describe('monthly goal Skia fireworks and normal toast duration', () => {
  test.use({
    preferences: {
      audioEnabled: true,
      role: 'regularPioneer',
      roleHistory: null,
    },
  })

  test('fires Skia fireworks on first monthly goal crossing and auto-dismisses toast without screen-reader delay', async ({
    app,
  }) => {
    await app.getByRole('button', { name: 'Quick Action' }).click()
    await app
      .getByRole('dialog')
      .getByRole('button', { name: 'Add Time' })
      .click()
    await app.getByTestId('time-entry-duration-pill').click()
    await app.getByRole('listbox', { name: 'Hours' }).selectOption('50')
    await app.getByRole('button', { name: 'Done' }).click()
    await app.getByTestId('time-entry-save').click()

    const toast = app.getByTestId('toast-success')
    await expect(toast).toBeVisible({ timeout: 3_000 })
    const appearedAt = Date.now()

    await app.getByRole('button', { name: 'Progress', exact: true }).click()

    await expect
      .poll(
        () =>
          app.evaluate(() =>
            Array.from(document.querySelectorAll('canvas')).some((canvas) => {
              const rect = canvas.getBoundingClientRect()
              return (
                rect.width >= window.innerWidth * 0.8 &&
                rect.height >= window.innerHeight * 0.8
              )
            })
          ),
        { timeout: 10_000 }
      )
      .toBe(true)

    await expect(toast).toBeHidden({ timeout: 8_000 })
    expect(Date.now() - appearedAt).toBeLessThan(8_500)
  })
})
