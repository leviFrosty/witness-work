import type { Page } from '@playwright/test'
import { expect, profile, test } from './fixtures'

test.use({ signedIn: true, colorScheme: 'dark' })

const buddiesEntry = (app: Page) =>
  app
    .getByRole('button', { name: 'Buddies', exact: true })
    .or(app.getByTestId('home-shortcut-buddies'))

test('a signed-in browser shows Buddies even when PostHog is blocked', async ({
  app,
  context,
  shot,
}) => {
  const proxy = new URL(profile.posthogOrigin).hostname
  await context.route(
    (url) => url.hostname === proxy || url.hostname.endsWith('posthog.com'),
    (route) => route.abort('blockedbyclient')
  )
  await app.reload()

  await expect(buddiesEntry(app)).toBeVisible()
  await shot('buddies-entry')
})

test('Buddies separates sending an invite from opening one', async ({
  app,
}) => {
  await buddiesEntry(app).click()
  await expect(
    app.getByText('Plan service together', { exact: true }).last()
  ).toBeVisible()
  await app.getByRole('button', { name: 'Add a Buddy', exact: true }).click()
  await expect(
    app.getByText('Share invite link', { exact: true })
  ).toBeVisible()
  await expect(app.getByText('Show QR code', { exact: true })).toBeVisible()
  await expect(
    app.getByText('Scan their QR code', { exact: true })
  ).toBeVisible()
  await app.getByText('Paste invite link', { exact: true }).click()
  await app.getByTestId('enter-invite-link-input').fill('not an invite')
  await app.getByTestId('enter-invite-link-submit').click()
  await expect(app.getByTestId('enter-invite-link-invalid')).toBeVisible()
})

test('a first invite can be reviewed and dismissed without making a link', async ({
  app,
}) => {
  await buddiesEntry(app).click()
  await app.getByRole('button', { name: 'Add a Buddy', exact: true }).click()
  await app.getByText('Share invite link', { exact: true }).click()
  await expect(
    app.getByText('How buddies see you', { exact: true })
  ).toBeVisible()
  await expect(app.getByText('Share my plans', { exact: true })).toBeVisible()
  await app.keyboard.press('Escape')
  await app.getByRole('button', { name: 'I have an invite' }).click()
  await expect(
    app.getByText('Scan their QR code', { exact: true })
  ).toBeVisible()
  await expect(app.getByText('Share invite link', { exact: true })).toHaveCount(
    0
  )
  await expect(app.getByText('Show QR code', { exact: true })).toHaveCount(0)
})
