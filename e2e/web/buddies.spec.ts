import type { Page } from '@playwright/test'
import { expect, profile, test } from './fixtures'

test.use({
  signedIn: true,
  colorScheme: 'dark',
  preferences: { badgesWelcome: 'done', showBadges: false },
})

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

test.describe('planning with a group', () => {
  const people = [
    'Anna Brooks',
    'Bea Ruiz',
    'Carla Wang',
    'Diego Silva',
    'Emma Jones',
    'Fiona Miles',
  ].map((name, index) => ({
    name,
    inboxId: 'friend' + index,
    status: 'active',
    pairedAt: Date.now(),
    colorIndex: index,
    dhPub: '',
    inviteSecret: '',
  }))
  const today = new Date()
  const date = new Date(
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + 2, 12)
  )
  const day = date.toISOString().slice(0, 10)
  test.use({
    storeState: {
      buddies: {
        onboardingComplete: true,
        buddies: people,
        cards: Object.fromEntries(
          [0, 5].map((i) => [
            'friend' + i,
            {
              name: people[i].name,
              receivedAt: Date.now(),
              updatedAt: Date.now(),
              days: [
                {
                  d: day,
                  p:
                    i === 0
                      ? [
                          { s: 540, m: 120 },
                          { s: 900, m: 60 },
                        ]
                      : [{ s: 615, m: 90 }],
                },
              ],
            },
          ])
        ),
        incomingShares: {
          'friend0|invite': {
            from: 'friend0',
            shareId: 'invite',
            suggestFor: 1,
            type: 'plan',
            status: 'pending',
            rev: 1,
            details: { d: day, s: 540, m: 120, title: 'Morning service' },
            receivedAt: Date.now(),
            expiresAt: date.getTime() + 86400000,
          },
        },
        lastSyncAt: Date.now(),
      },
      serviceReports: {
        dayPlans: [
          {
            id: 'private',
            title: 'Letter writing',
            date: date.toISOString(),
            startTimeInMinutes: 600,
            minutes: 90,
          },
        ],
      },
      labs: { choices: { buddyPlanning: true } },
    },
  })

  test('Calendar Day opens a pending invitation with its conflict and guest actions', async ({
    app,
  }) => {
    await app
      .getByRole('button', { name: 'Calendar', exact: true })
      .first()
      .click()
    await app.getByRole('radio', { name: 'Day', exact: true }).click()
    const next = app.getByRole('button', { name: 'Next Day', exact: true })
    await next.click()
    await next.click()
    const invitation = app.getByTestId('calendar-share-friend0|invite')
    await expect(invitation).toBeInViewport()
    await invitation.click()
    await expect(
      app.getByTestId('invitation-timeline').getByText('Letter writing')
    ).toBeVisible()
    await expect(
      app.getByRole('button', { name: 'Suggest Another Time' })
    ).toBeVisible()
    await expect(
      app.getByRole('button', { name: 'Edit', exact: true })
    ).toHaveCount(0)
  })

  test('searching for another buddy keeps the first selection in a new Plan', async ({
    app,
    shot,
  }) => {
    await buddiesEntry(app).click()
    await app.getByTestId('buddies-find-time').click()
    const search = app.getByTestId('buddy-picker-search')
    await search.fill('anna')
    await app.getByText('Anna Brooks', { exact: true }).last().click()
    await search.fill('fio')
    await app.getByText('Fiona Miles', { exact: true }).last().click()
    await search.fill('')
    await expect(
      app.getByRole('checkbox', { name: /Anna Brooks/, checked: true })
    ).toBeVisible()
    await expect(
      app.getByRole('checkbox', { name: /Fiona Miles/, checked: true })
    ).toBeVisible()
    await app.getByTestId('schedule-done').click()
    await expect(app.getByTestId('schedule-time')).toHaveAccessibleName(/10:15/)
    await expect(
      app.getByRole('button', { name: 'Anna Brooks, Shared time' })
    ).toBeVisible()
    await shot('buddies-schedule')
    const block = app.getByTestId('schedule-move')
    const box = (await block.boundingBox())!
    const wide = box.height > box.width
    const drag = async (target: string, distance: number) => {
      const handle = (await app.getByTestId(target).boundingBox())!
      const x = handle.x + handle.width / 2
      const y = handle.y + handle.height / 2
      await app.mouse.move(x, y)
      await app.mouse.down()
      await app.mouse.move(
        x + (wide ? distance : 0),
        y + (wide ? 0 : distance),
        { steps: 6 }
      )
      await app.mouse.up()
    }
    const quarterHour = (wide ? box.width : box.height) / 3
    await drag('schedule-move', quarterHour * 2)
    await expect(app.getByTestId('schedule-time')).toHaveAccessibleName(/10:45/)
    await expect(
      app.getByRole('button', { name: 'Anna Brooks, Shared time' })
    ).toHaveCount(0)
    await drag('schedule-end', quarterHour)
    await expect(app.getByTestId('schedule-time')).toHaveAccessibleName(/11:45/)
    await drag('schedule-start', -quarterHour)
    await expect(app.getByTestId('schedule-time')).toHaveAccessibleName(/10:30/)
    await app.getByTestId('find-time-date').click()
    await shot('buddies-dates')
    await app.getByTestId('schedule-day-' + day).click()
    await app.getByTestId('find-time-new-plan').click()
    await expect(app.getByText(/Anna Brooks, Fiona Miles/).last()).toBeVisible()
    await expect(
      app.getByText('10:15 AM – 11:00 AM', { exact: true }).last()
    ).toBeVisible()
    await shot('buddies-group-plan')
  })

  test('unshared times stay unknown and an existing Plan can be reused', async ({
    app,
    shot,
  }) => {
    await buddiesEntry(app).click()
    await app.getByTestId('buddies-find-time').click()
    await app.getByRole('checkbox', { name: /Anna Brooks/ }).click()
    await app.getByRole('checkbox', { name: /Bea Ruiz/ }).click()
    await app.getByTestId('schedule-done').click()
    await expect(
      app.getByRole('button', { name: 'Bea Ruiz, Shared time' })
    ).toHaveCount(0)
    await app.getByRole('button', { name: 'Bea Ruiz, No exact time' }).click()
    await expect(app.getByText('No plans shared for this day.')).toBeVisible()
    await app.getByRole('button', { name: 'Close', exact: true }).last().click()
    await app.getByRole('button', { name: 'Anna Brooks, Shared time' }).click()
    await expect(
      app.getByText('Ask to Join', { exact: true }).last()
    ).toBeVisible()
    await app.getByRole('button', { name: 'Close', exact: true }).last().click()
    await app.getByTestId('schedule-time').click()
    await expect(app.getByText('End time', { exact: true })).toBeVisible()
    await shot('buddies-manual-time')
    await app
      .getByRole('combobox', { name: 'Hour', exact: true })
      .first()
      .selectOption('10')
    await expect(app.getByTestId('schedule-time')).toHaveAccessibleName(
      '10:00 AM – 12:00 PM'
    )
    await app.getByRole('button', { name: 'Choose buddies' }).click()
    await app.getByRole('checkbox', { name: /Bea Ruiz/ }).click()
    await app.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(
      app.getByRole('button', { name: 'Bea Ruiz, No exact time' })
    ).toBeVisible()
    await expect(app.getByTestId('schedule-time')).toHaveAccessibleName(
      '10:00 AM – 12:00 PM'
    )
    await app.getByRole('button', { name: 'You, Outside shared times' }).click()
    await app.getByText('Use This Plan', { exact: true }).click()
    await expect(app.getByText(/Anna Brooks, Bea Ruiz/).last()).toBeVisible()
  })

  test('canceling a conflict lets the guest review it again and keep both Plans', async ({
    app,
    shot,
  }) => {
    await buddiesEntry(app).click()
    await app.getByText('Anna Brooks', { exact: true }).last().click()
    await app.getByText('Morning service', { exact: true }).last().click()
    await expect(
      app.getByText("Who's Going", { exact: true }).filter({ visible: true })
    ).toBeVisible()
    const preview = app.getByTestId('invitation-timeline')
    await expect(preview.getByText('Letter writing')).toBeVisible()
    await expect(
      app.getByText('Schedule conflict', { exact: true })
    ).toBeVisible()
    await shot('plan-invitation')
    const summary = app.getByTestId('invitation-summary')
    await summary.click()
    await expect(preview).toHaveCount(0)
    await summary.click()
    await expect(preview).toBeVisible()
    await app.getByRole('button', { name: 'Suggest Another Time' }).click()
    await expect(
      app.getByText('Send Suggestion', { exact: true })
    ).toBeVisible()
    await app.getByRole('button', { name: 'Cancel', exact: true }).click()
    const going = app.getByRole('button', { name: 'Going', exact: true })
    await expect(going).toBeVisible()
    await going.click()
    const review = app.getByTestId('buddy-plan-conflicts')
    await expect(review.getByText('Letter writing')).toBeVisible()
    await review.getByRole('button', { name: 'Cancel' }).click()
    await expect(review).toHaveCount(0)
    await going.click()
    await expect(review.getByText('Letter writing')).toBeVisible()
    await review.getByText('Keep Both').click()
    await expect(review).toHaveCount(0)
    await expect(
      app.getByText('2 going', { exact: true }).filter({ visible: true })
    ).toBeVisible()
  })
})
