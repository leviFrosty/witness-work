import { expect, test } from '@playwright/test'
import enUS from '../../src/components/landing/i18n/en-US.ts'
import {
  DEFAULT_LOCALE,
  HELP_LOCALES,
  localeDirection,
} from '../../src/lib/help-center/locales.ts'
import { WEB_APP } from '../../src/lib/links.ts'
import { landingPath, supportPath } from '../../src/lib/paths.ts'
import { SITE } from '../../src/lib/site.ts'

const ORIGIN = SITE.origin

for (const locale of HELP_LOCALES) {
  test(`landing page in ${locale}`, async ({ page }) => {
    const path = landingPath(locale)
    const response = await page.goto(path)
    expect(response?.status()).toBe(200)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await expect(page.locator('html')).toHaveAttribute(
      'dir',
      localeDirection(locale)
    )
    await expect(page).toHaveTitle(/WitnessWork/)
    await expect(page.locator('#main h1').first()).toBeVisible()
    await expect(page.locator('#reviews dt')).toHaveCount(3)
    await expect(page.locator('a[href*="play.google.com"]')).toHaveCount(0)
    await expect(
      page.locator(`a[href="/get/android?lang=${locale}"]`)
    ).toHaveCount(2)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      locale === DEFAULT_LOCALE ? `${ORIGIN}/` : `${ORIGIN}${path}`
    )
    await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(
      HELP_LOCALES.length + 1
    )
    await expect(
      page.locator('link[rel="alternate"][hreflang="x-default"]')
    ).toHaveAttribute('href', `${ORIGIN}/`)

    await expect(
      page.locator(`footer a[href="${supportPath(locale)}"]`)
    ).toHaveCount(1)
  })
}

test("the landing page's download QR code points at /get", async ({
  request,
}) => {
  const qr = await request.get('/images/get-qr.svg')
  expect(qr.ok()).toBe(true)

  expect(await qr.text()).toContain('viewBox="0 0 29 29"')
})

test('privacy policy', async ({ page }) => {
  await page.goto('/privacy')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Privacy Policy'
  )
  await expect(page.locator('main')).toContainText('support@witnesswork.app')
  await expect(page.locator('main')).not.toContainText('leviwilkerson.com')
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${ORIGIN}/privacy`
  )
})

test('terms of use', async ({ page }) => {
  await page.goto('/terms')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Terms of Use'
  )
  await expect(page.locator('main')).toContainText('support@witnesswork.app')
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${ORIGIN}/terms`
  )
})

test('support page offers the Help Center, email, and GitHub', async ({
  page,
}) => {
  await page.goto('/support')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    enUS.footer.contact
  )
  await expect(page.getByRole('link', { name: enUS.faq.more })).toHaveAttribute(
    'href',
    '/help'
  )
  await expect(
    page.getByRole('link', { name: 'support@witnesswork.app' })
  ).toHaveAttribute('href', 'mailto:support@witnesswork.app')
  await expect(page.getByRole('link', { name: 'Report Bug' })).toHaveAttribute(
    'href',
    /github\.com\/leviFrosty\/witness-work\/issues\/new\?.*labels=bug/
  )
  await expect(
    page.getByRole('link', { name: 'Feature Request' })
  ).toHaveAttribute('href', /labels=enhancement/)
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${ORIGIN}/support`
  )
})

test('a landing page opened at #support moves on to the support page', async ({
  page,
}) => {
  const path = () => new URL(page.url()).pathname + new URL(page.url()).hash
  await page.goto('/#support')
  await expect.poll(path).toBe(supportPath(DEFAULT_LOCALE))
  await page.goto('/de-DE#support')
  await expect.poll(path).toBe(supportPath('de-DE'))
  await page.goto('/ar#support')
  await expect.poll(path).toBe(supportPath('ar'))

  await page.goto('/privacy#support')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Privacy Policy'
  )
  expect(path()).toBe('/privacy#support')
})

test('the hero offers the web app, App Store, and regional Android download', async ({
  page,
}) => {
  await page.goto('/')
  const hero = page.locator('.ww-hero')
  const links = hero.locator('a[href]')
  await expect(links.first()).toHaveAttribute('href', WEB_APP)
  await expect(links.first()).toHaveText(enUS.web.open)
  await expect(hero.locator('a[href*="apps.apple.com"]')).toBeVisible()
  await expect(
    hero.getByRole('link', { name: 'Get it for Android' })
  ).toHaveAttribute('href', '/get/android?lang=en-US')
  await expect(
    page.locator('#download a[href="' + WEB_APP + '"]')
  ).toBeVisible()
})

test('the return visit example switches from a note to a follow-up and a map', async ({
  page,
}) => {
  await page.goto('/')
  await page.locator('.ww-next').click()
  await expect(page).toHaveURL(/#features$/)
  await expect(page.locator('#ww-conversation')).toBeVisible()
  await expect(page.locator('#ww-conversation')).toContainText(
    enUS.visits.note.text
  )
  await page.getByText(enUS.visits.followUp).click()
  await expect(page.locator('#ww-followUp')).toBeVisible()
  await expect(page.locator('#ww-followUp')).toContainText(
    enUS.visits.note.next
  )
  await expect(page.locator('#ww-conversation')).toBeHidden()
  await page.getByText(enUS.visits.nearby).click()
  await expect(page.getByAltText(enUS.visits.mapAlt)).toBeVisible()
  await expect(page.locator('#ww-followUp')).toBeHidden()
  await expect(page.locator('#main > section').first()).toHaveClass(/ww-hero/)
  await expect(page.locator('#features + #scribe + #privacy')).toHaveCount(1)
})

test('the return visit example and Android link work without scripts @desktop', async ({
  browser,
  baseURL,
}) => {
  const page = await browser.newPage({ javaScriptEnabled: false, baseURL })
  await page.goto('/')
  await page.getByText(enUS.visits.nearby).click()
  await expect(page.getByAltText(enUS.visits.mapAlt)).toBeVisible()
  await expect(page.locator('.ww-hero .ww-android-link')).toBeVisible()
  await page.close()
})

test('the Scribe example waits for the visitor to confirm both entries', async ({
  page,
}) => {
  await page.goto('/#scribe')
  const demo = page.locator('#scribe')
  const add = demo.getByRole('checkbox', { name: enUS.scribe.demo.add })
  await expect(demo.locator('.ww-proposal')).toHaveCount(2)
  const report = demo.locator('.ww-report')
  await expect(report.getByText(enUS.scribe.demo.report.before)).toBeVisible()
  await expect(add).not.toBeChecked()
  await demo.locator('label').click()
  await expect(add).toBeChecked()
  await expect(report.getByText(enUS.scribe.demo.report.after)).toBeVisible()
  await expect(report.getByText(enUS.scribe.demo.report.before)).toBeHidden()
  await expect(demo.locator('.ww-scribe-added')).toHaveCSS('opacity', '1')
})

test('devices and sync sections include the web app', async ({ page }) => {
  await page.goto('/')
  const devices = page.locator('#devices')
  const webTab = devices.locator('label[for="ww-dev-web"]')
  await expect(webTab).toHaveText(enUS.devices.tabs.web.name)
  await webTab.click()
  const webPanel = devices.locator('[data-panel="web"]')
  await expect(webPanel).toBeVisible()
  await expect(webPanel.locator('h3')).toHaveText(enUS.devices.tabs.web.title)
  await expect(webPanel.locator('img')).toHaveAttribute(
    'alt',
    enUS.devices.webAlt
  )

  const syncWeb = page.locator('#sync [data-node="web"]')
  await expect(syncWeb).toBeVisible()
  await expect(syncWeb.locator('.ww-node-name')).toHaveText(
    enUS.devices.tabs.web.name
  )
})

test('support page in Arabic, right to left', async ({ page }) => {
  await page.goto('/ar/support')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.locator('main')).toContainText('support@witnesswork.app')
  await expect(page.locator('main a[href="/help/ar"]')).toBeVisible()
})

test("/get shows the web app, App Store, and Android download on a computer and isn't indexed @desktop", async ({
  page,
}) => {
  await page.goto('/get')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    'content',
    'noindex'
  )
  await expect(page.locator(`a[href="${WEB_APP}"]`)).toBeVisible()
  await expect(page.locator('a[href*="apps.apple.com"]')).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Get it for Android' })
  ).toHaveAttribute('href', '/get/android?lang=en-US')
})

test('/get uses the same regional redirect for Android QR scans @android', async ({
  page,
}) => {
  await page.route('https://play.google.com/**', (route) =>
    route.fulfill({ body: 'Google Play' })
  )
  const redirect = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/get/android'
  )
  await page.goto('/get')
  const response = await redirect
  expect(response.status()).toBe(302)
  expect(response.headers()['cache-control']).toContain('no-store')
  const target = new URL(response.headers().location!, response.url())
  expect(target.pathname).toMatch(
    /^\/(help\/general\/android-web-app|android|store\/apps\/details)$/
  )
  await expect(page).toHaveURL(target.href)
})

test('direct Android downloads match the live version check @android', async ({
  page,
}) => {
  const response = await page.request.get('/get/android/version.json')
  expect(response.ok()).toBe(true)
  const { version } = await response.json()
  await page.goto('/get/android?source=direct')
  await expect(page).toHaveURL(/\/android$/)
  await expect(page.locator(`a[href="${WEB_APP}"]`)).toBeVisible()
  await expect(page.locator('a[href*="play.google.com"]')).toHaveCount(0)
  await expect(page.locator('a[href$=".apk"]')).toHaveCount(version ? 1 : 0)
  await expect(page.getByRole('link', { name: 'Obtainium' })).toHaveCount(
    version ? 1 : 0
  )
  if (version) {
    await expect(page.locator('a[href$=".apk"]')).toHaveAttribute(
      'href',
      `https://github.com/leviFrosty/witness-work/releases/download/v${version}/WitnessWork.apk`
    )
  }
  await page.locator('main a[href^="/help/"]').click()
  await expect(page).toHaveURL(/\/help\/general\/android-(download|web-app)$/)
})

test('the install guide links straight to the web app @desktop', async ({
  page,
}) => {
  await page.goto('/help/general/android-web-app')
  await expect(
    page
      .locator('main')
      .getByRole('link', { name: 'app.witnesswork.app', exact: true })
  ).toHaveAttribute('href', 'https://app.witnesswork.app/')
})

test('/get forwards an iPhone to the App Store @ios', async ({ page }) => {
  await page.route('https://apps.apple.com/**', (route) =>
    route.fulfill({ body: 'App Store' })
  )
  await page.goto('/get')
  await expect(page).toHaveURL(/^https:\/\/apps\.apple\.com\/app\//)
})

test('an unknown path shows the 404 page', async ({ page }) => {
  const response = await page.goto('/no-such-page')
  expect(response?.status()).toBe(404)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Page not found'
  )
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute(
    'content',
    'noindex'
  )
})

test('a Help Center article in Arabic reads right to left', async ({
  page,
}) => {
  await page.goto('/help/ar/time/time-rollover')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.locator('main[data-help-center]')).toHaveAttribute(
    'dir',
    'rtl'
  )
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    `${ORIGIN}/help/ar/time/time-rollover`
  )
})

test('the Help Center loads without breaking its Content-Security-Policy', async ({
  page,
}) => {
  const violations: string[] = []
  page.on('console', (message) => {
    if (/Content.Security.Policy|CSP/i.test(message.text()))
      violations.push(message.text())
  })
  await page.route(`${SITE.helpSearchOrigin}/**`, (route) =>
    route.fulfill({
      json: { results: [{ slug: 'time-rollover', score: 1 }] },
      headers: { 'access-control-allow-origin': '*' },
    })
  )
  await page.goto('/help')
  await page.getByRole('searchbox').fill('leftover minutes zzq')
  await expect(
    page.locator('[data-results-source="remote"] [data-result-slug]')
  ).toHaveAttribute('data-result-slug', 'time-rollover')
  expect(violations).toEqual([])
})

test('device filter defaults from the user agent @ios', async ({ page }) => {
  await page.goto('/help')
  await expect(page.locator('html')).toHaveAttribute('data-ww-platform', 'ios')
  await expect(page.getByRole('radio', { name: 'iOS' })).toBeChecked()
  await page.locator('.ww-topic', { hasText: 'Backups & Sync' }).click()
  await expect(page.locator('[data-question="googleDriveSync"]')).toBeHidden()
  await expect(page.locator('[data-question="iCloudSync"]')).toBeVisible()
})
