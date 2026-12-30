import { expect, test } from './fixtures'

const tomorrow = new Date()
tomorrow.setDate(tomorrow.getDate() + 1)
const date = new Date(
  Date.UTC(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 12)
).toISOString()
const key = date.slice(0, 10)
const cart = {
  id: 'cart',
  title: 'Cart witnessing',
  date,
  startTimeInMinutes: 540,
  minutes: 120,
}
test.use({
  colorScheme: 'dark',
  signedIn: true,
  preferences: {
    role: 'regularPioneer',
    roleHistory: null,
    badgesWelcome: 'done',
    showBadges: false,
  },
  seed: {
    contacts: [
      { id: 'chen', name: 'Chen Wei', createdAt: new Date().toISOString() },
    ],
    conversations: [
      {
        id: 'visit',
        contact: { id: 'chen' },
        date: new Date().toISOString(),
        isBibleStudy: false,
        followUp: {
          date: new Date(
            new Date(tomorrow).setHours(11, 45, 0, 0)
          ).toISOString(),
          notifyMe: false,
        },
      },
    ],
  },
  storeState: {
    serviceReports: {
      recurringPlans: [
        {
          id: 'group',
          startDate: date,
          title: 'Service group',
          startTimeInMinutes: 480,
          minutes: 45,
          recurrence: { frequency: 0, interval: 1, endDate: null },
        },
      ],
      dayPlans: [
        cart,
        {
          ...cart,
          id: 'study',
          title: 'Bible study',
          startTimeInMinutes: 615,
          minutes: 60,
        },
        {
          ...cart,
          id: 'letters',
          title: 'Letter writing',
          anytime: true,
          minutes: 45,
        },
        {
          ...cart,
          id: 'visits',
          title: 'Return visits',
          startTimeInMinutes: 765,
          minutes: 90,
        },
      ],
    },
  },
})

test('Calendar Day scrolls independently, keeps the date and opens the overlapping plan', async ({
  app,
  shot,
}) => {
  const button = (name: string) =>
    app.getByRole('button', { name, exact: true }).first()
  const view = (name: string) => app.getByRole('radio', { name, exact: true })
  await button('Calendar').click()
  await view('Day').click()
  await button('Next Day').click()
  const hours = app.getByTestId('calendar-hours')
  const morning = app.getByTestId('calendar-day-cart-' + key)
  const study = app.getByTestId('calendar-day-study-' + key)
  const anytime = app.getByTestId('calendar-day-letters-' + key)
  await expect(morning).toBeInViewport()
  await expect(study).toBeInViewport()
  await expect(anytime).toBeInViewport()
  const left = (await morning.boundingBox())!
  const right = (await study.boundingBox())!
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 1)
  expect(right.y).toBeGreaterThan(left.y)
  await shot('calendar-day')
  await hours.hover()
  await app.mouse.wheel(0, 800)
  await expect(morning).not.toBeInViewport()
  await expect(anytime).toBeInViewport()
  await button('Previous Day').click()
  await expect(morning).toHaveCount(0)
  await button('Next Day').click()
  await button('Today').click()
  await expect(morning).toHaveCount(0)
  await button('Next Day').click()
  await view('Month').click()
  await view('Day').click()
  await expect(study).toBeInViewport()
  await view('Year').click()
  await view('Day').click()
  await expect(study).toBeInViewport()
  await study.click()
  await expect(
    app.getByRole('heading', { name: 'Plan', exact: true })
  ).toBeVisible()
  await expect(
    app.getByText('Bible study', { exact: true }).last()
  ).toBeVisible()
  await button('Go Back').click()
  await expect(study).toBeInViewport()
  if ((app.viewportSize()?.width ?? 0) < 768) {
    await button('Day Details').click()
  }
  await expect(app.getByTestId('plan-row-cart')).toBeVisible()
})

test('Calendar Day opens the occurrence, untimed plan and follow-up', async ({
  app,
}) => {
  const button = (name: string) =>
    app.getByRole('button', { name, exact: true }).first()
  await button('Calendar').click()
  await app.getByRole('radio', { name: 'Day', exact: true }).click()
  await button('Next Day').click()
  for (const [id, heading] of [
    ['recurring-group-' + key, 'Plan'],
    ['day-letters-' + key, 'Plan'],
    ['visit-visit', 'Conversation'],
  ]) {
    const item = app.getByTestId('calendar-' + id)
    await item.scrollIntoViewIfNeeded()
    await item.click()
    await expect(
      app.getByRole('heading', { name: heading, exact: true })
    ).toBeVisible()
    await app
      .getByRole('button', { name: /^(Close|Go Back)$/ })
      .first()
      .click()
    await expect(item).toBeVisible()
  }
})
