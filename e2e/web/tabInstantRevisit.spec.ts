import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

test.use({
  preferences: {
    role: 'regularPioneer',
    roleHistory: null,
    mapLocationPromptSeen: true,
  },
  signedIn: true,
})

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 768

async function watchSpinners(page: Page) {
  await page.evaluate(() => {
    const win = window as unknown as {
      __wwSpinners: string[]
      __wwPhase: string
    }
    win.__wwSpinners = []
    win.__wwPhase = 'init'
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof HTMLElement)) continue
          const bars = node.matches('[role="progressbar"]')
            ? [node]
            : [...node.querySelectorAll('[role="progressbar"]')]
          if (bars.length > 0) win.__wwSpinners.push(win.__wwPhase)
        }
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
}

const setPhase = (page: Page, phase: string) =>
  page.evaluate((value) => {
    ;(window as unknown as { __wwPhase: string }).__wwPhase = value
  }, phase)

const readSpinners = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __wwSpinners: string[] }).__wwSpinners
  )

async function clickTab(page: Page, name: string) {
  await page
    .getByRole('button', { name, exact: true })
    .filter({ visible: true })
    .first()
    .click()
}

test('previously visited tab bar screens switch instantly with no spinner in-session and after reload', async ({
  app,
}) => {
  const tabs = isPhone(app)
    ? ['Schedule', 'Contacts', 'Progress', 'Territories']
    : ['Schedule', 'Contacts', 'Progress', 'Territories', 'Settings']

  for (const name of tabs) {
    await clickTab(app, name)
    if (name === 'Schedule') {
      await expect(
        app.getByText('Today', { exact: true }).first()
      ).toBeVisible()
    } else if (name === 'Contacts') {
      await expect(
        app.getByRole('button', { name: 'Add Contact' }).first()
      ).toBeVisible()
    } else if (name === 'Progress') {
      await expect(
        app.getByRole('heading', { name: 'Progress', exact: true })
      ).toBeVisible()
    } else if (name === 'Territories') {
      await expect(
        app.getByRole('heading', { name: 'Territories', exact: true })
      ).toBeVisible()
    } else if (name === 'Settings') {
      await expect(app.getByText('Features', { exact: true })).toBeVisible()
    }
  }
  await clickTab(app, 'Home')
  await expect(app.getByRole('button', { name: 'Quick Action' })).toBeVisible()

  await watchSpinners(app)
  for (const name of tabs) {
    await setPhase(app, `revisit:${name}`)
    await clickTab(app, name)
  }
  await setPhase(app, 'revisit:Home')
  await clickTab(app, 'Home')
  expect(await readSpinners(app), 'same-session revisit spinners').toEqual([])

  await app.reload()
  await expect(app.getByRole('button', { name: 'Quick Action' })).toBeVisible()

  await expect
    .poll(
      () =>
        app.evaluate(
          () => document.querySelectorAll('input[placeholder^="Search"]').length
        ),
      { timeout: 10_000 }
    )
    .toBeGreaterThan(0)

  expect(
    await app
      .locator('input[placeholder^="Search"]')
      .first()
      .evaluate((input) => !!input.closest('[inert]'))
  ).toBe(true)

  await watchSpinners(app)
  for (const name of tabs) {
    await setPhase(app, `afterReload:${name}`)
    await clickTab(app, name)
  }
  await setPhase(app, 'afterReload:Home')
  await clickTab(app, 'Home')

  expect(
    await readSpinners(app),
    'spinners on previously visited tabs after reload'
  ).toEqual([])
})

test('previously visited Map preloads its chunk without mounting the map iframe in the background', async ({
  app,
}) => {
  test.skip(isPhone(app), 'Map is its own sidebar tab on wide windows')
  await clickTab(app, 'Map')
  await expect(app.getByTestId('map-view')).toBeVisible()
  await clickTab(app, 'Home')

  await app.reload()
  await expect(app.getByRole('button', { name: 'Quick Action' })).toBeVisible()

  await app.waitForTimeout(1500)
  await expect(app.locator('iframe')).toHaveCount(0)

  await watchSpinners(app)
  await setPhase(app, 'afterReload:Map')
  await clickTab(app, 'Map')
  await expect(app.getByTestId('map-view')).toBeVisible()
  expect(await readSpinners(app), 'Map tab spinners after reload').toEqual([])
})
