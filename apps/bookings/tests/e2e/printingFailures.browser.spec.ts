import { expect, test } from '@playwright/test'
import { accounts, createAccessDatabase } from '../helpers/accessDatabase'
import { prepareBookingContext } from '../helpers/bookingBrowser'

let db: Awaited<ReturnType<typeof createAccessDatabase>>
test.beforeEach(async ({ context }) => {
  db = await createAccessDatabase()
  await prepareBookingContext(context, db, accounts.admin)
})
test.afterEach(async () => { await db.close() })

test('a truncated collection board response offers a working retry', async ({ page }) => {
  const board = '**/functions/v1/bookings-collection/board'
  await page.route(board, route => route.fulfill({ body: '{"data":[' }))
  await page.goto('/collections')
  const retry = page.getByRole('button', { name: 'Try again' })
  await expect(retry).toBeVisible()
  await page.unroute(board)
  await retry.click()
  await expect(page.getByText('No projects in this section').first()).toBeVisible()
  await expect(retry).toBeHidden()
})

test('an unconfirmed printing profile save keeps the email and shows an error', async ({ page }) => {
  await page.route('**/functions/v1/bookings-profile-access', route =>
    route.request().method() === 'POST' ? route.fulfill({ json: {} }) : route.fallback())
  await page.goto('/access')
  await page.getByRole('button', { name: 'Add 3D Printing User' }).click()
  const email = page.getByRole('textbox', { name: /Gmail Address/ })
  await email.fill('printing@example.com')
  await page.getByRole('button', { name: 'Add User', exact: true }).click()
  await expect(page.getByText(/HexForge request failed/)).toBeVisible()
  await expect(email).toHaveValue('printing@example.com')
})
