import type { Page } from '@playwright/test'
import { expect } from './fixtures'

export async function selectUpcomingDate(app: Page, day: string) {
  const date = app.getByTestId('calendar-date-' + day)
  await expect(app.getByTestId('calendar-strip')).toBeVisible()
  if (!(await date.count())) {
    await app.getByTestId('calendar-picker').click()
    const next = app.getByRole('button', { name: 'Next month', exact: true })
    await expect(next).toBeVisible()
    if (!(await date.count())) await next.click()
  }
  await date.click()
  await expect(date).toHaveAttribute('aria-pressed', 'true')
}
