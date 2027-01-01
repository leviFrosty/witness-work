import { expect, test } from './fixtures'
import { selectUpcomingDate } from './calendarDate'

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
  await selectUpcomingDate(app, key)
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
  const today = app.getByRole('button', { name: /^Today, / })
  if (await today.count()) await today.click()
  else await button('Today').click()
  await expect(morning).toHaveCount(0)
  await selectUpcomingDate(app, key)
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

test('holding an empty half hour opens an editable plan for the selected day', async ({
  app,
}) => {
  await app
    .getByRole('button', { name: 'Calendar', exact: true })
    .first()
    .click()
  await app.getByRole('radio', { name: 'Day', exact: true }).click()
  await selectUpcomingDate(app, key)

  const hours = app.getByTestId('calendar-hours')
  const hour = hours.getByText('3 PM', { exact: true })
  await hour.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const grid = (await hours.boundingBox())!
  const label = (await hour.boundingBox())!
  const x = grid.x + grid.width / 2
  const y = label.y + label.height / 2 + 45
  await app.mouse.click(x, y, { delay: 700 })
  await expect(app.getByTestId('plan-start-row')).toContainText(
    '3:30 PM – 4:00 PM'
  )
  await app.getByTestId('plan-title-input').fill('Afternoon visits')
  await app.getByTestId('plan-save').click()
  await expect(app.getByTestId('calendar-date-' + key)).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await expect(
    hours.getByRole('button', { name: 'Afternoon visits, 3:30 PM – 4:00 PM' })
  ).toBeVisible()
})

test('Calendar Day opens the occurrence, untimed plan and follow-up', async ({
  app,
}) => {
  const button = (name: string) =>
    app.getByRole('button', { name, exact: true }).first()
  await button('Calendar').click()
  await app.getByRole('radio', { name: 'Day', exact: true }).click()
  await selectUpcomingDate(app, key)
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

test('Calendar Day keeps the hour when swiping and picks dates from the expanded week', async ({
  app,
  shot,
}) => {
  const button = (name: string) =>
    app.getByRole('button', { name, exact: true }).first()
  const strip = app.getByTestId('calendar-strip')
  const picker = app.getByTestId('calendar-picker')
  const selected = app.getByTestId('calendar-date-' + key)
  const hours = app.getByTestId('calendar-hours')
  const drag = async (target: typeof strip, dx: number, dy: number) => {
    const bounds = (await target.boundingBox())!
    const x = bounds.x + bounds.width / 2
    const y = bounds.y + bounds.height / 2
    await app.mouse.move(x, y)
    await app.mouse.down()
    await app.mouse.move(x + dx, y + dy, { steps: 12 })
    await app.mouse.up()
  }
  await button('Calendar').click()
  await app.getByRole('radio', { name: 'Day', exact: true }).click()
  await selectUpcomingDate(app, key)
  await expect(strip.getByRole('button')).toHaveCount(7)
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await drag(strip, -130, 3)
  const nextWeek = new Date(date)
  nextWeek.setUTCDate(nextWeek.getUTCDate() + 7)
  await expect(
    app.getByTestId('calendar-date-' + nextWeek.toISOString().slice(0, 10))
  ).toHaveAttribute('aria-pressed', 'true')
  await button('Today').click()
  await expect(button('Today')).toHaveCount(0)
  await expect(strip.getByRole('button', { name: /^Today, / })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await selectUpcomingDate(app, key)
  await drag(strip, 0, 90)
  await expect(picker).toHaveAttribute('aria-expanded', 'true')
  await shot('calendar-picker')
  await button('Next month').click()
  const nextMonth = new Date(
    Date.UTC(tomorrow.getFullYear(), tomorrow.getMonth() + 1, 15)
  )
    .toISOString()
    .slice(0, 10)
  const midMonth = app.getByTestId('calendar-date-' + nextMonth)
  await midMonth.click()
  await expect(midMonth).toHaveAttribute('aria-pressed', 'true')
  await expect(strip.getByRole('button')).toHaveCount(7)
  await picker.click()
  await button('Previous month').click()
  await selected.click()
  await expect(picker).toHaveAttribute('aria-expanded', 'false')
  await hours.hover()
  await app.mouse.wheel(0, 190)
  const offset = () => hours.evaluate((el) => el.scrollTop)
  await expect.poll(offset).toBeGreaterThan(520)
  const before = await offset()
  await drag(hours, -130, 3)
  const nextDay = new Date(date)
  nextDay.setUTCDate(nextDay.getUTCDate() + 1)
  await expect(
    app.getByTestId('calendar-date-' + nextDay.toISOString().slice(0, 10))
  ).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(offset).toBe(before)
  await drag(hours, 130, 3)
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(offset).toBe(before)
})
