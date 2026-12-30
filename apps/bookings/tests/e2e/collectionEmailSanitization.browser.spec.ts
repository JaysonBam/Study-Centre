import { test, expect } from '@playwright/test'
import { accounts, createAccessDatabase } from '../helpers/accessDatabase'
import { prepareBookingContext } from '../helpers/bookingBrowser'

let db: Awaited<ReturnType<typeof createAccessDatabase>>
test.beforeEach(async () => { db = await createAccessDatabase() })
test.afterEach(async () => { await db.close() })

test('collection email preview strips SVG xlink XSS, data:image/svg+xml, style injection, template payloads, and control-char URLs while keeping safe formatting', async ({ page, context }) => {
  await prepareBookingContext(context, db, accounts.user)

  const maliciousHtml = [
    '<p>Good day <strong>Student</strong>,</p>',
    '<p><a href="https://status.example.com/ABC12">View your print</a></p>',
    '<svg><a xlink:href="javascript:window.__xss=1"><text>SVG link</text></a></svg>',
    '<a id="svg-data-link" href="data:image/svg+xml,<svg xmlns=http://www.w3.org/2000/svg onload=window.__xss=2/>">Bad data link</a>',
    '<a id="ctrl-js-link" href="\u0001javascript:window.__xss=3">Control js link</a>',
    '<style id="injected-style">body { background: rgb(255, 0, 255) !important; }</style>',
    '<template id="injected-template"><img src="x" onerror="window.__xss=4"></template>',
    '<video poster="javascript:window.__xss=5"></video>',
  ].join('')

  await context.route('http://127.0.0.1:55441/functions/v1/bookings-collection**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/board')) {
      return route.fulfill({
        json: {
          data: [
            {
              project_code: 'ABC12',
              priority_number: 42,
              student_name: 'Fixture Student',
              student_number: '12345678',
              state: 'READY_FOR_COLLECTION',
              group: 'help_desk',
              print_label: 'Shelf A',
              total_parts: 1,
              completed_parts: 1,
              collected_parts: 0,
              remaining_parts: 1,
              all_parts_completed: true,
              thumbnail_url: null,
              thumbnail_part_name: null,
              thumbnail_weight: 0,
              payment_outstanding: false,
              last_activity_at: '2026-10-01T10:00:00Z',
            },
          ],
        },
      })
    }
    if (url.pathname.endsWith('/email')) {
      return route.fulfill({
        json: {
          data: {
            to: 'student@example.com',
            student_number: '12345678',
            subject: 'Collection ready',
            body: 'Good day Student',
            html_body: maliciousHtml,
          },
        },
      })
    }
    return route.fulfill({ json: { data: [] } })
  })

  await page.goto('/collections')
  await expect(page.getByText('Fixture Student')).toBeVisible()
  await page.getByRole('button', { name: 'Show email detail', exact: true }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Message preview')).toBeVisible()

  const emailBody = dialog.getByTestId('collection-email-body')

  // Safe content and safe link preserved
  await expect(emailBody.getByText('Good day Student,')).toBeVisible()
  const safeLink = emailBody.getByRole('link', { name: 'View your print' })
  await expect(safeLink).toHaveAttribute('href', 'https://status.example.com/ABC12')
  await expect(safeLink).toHaveAttribute('rel', 'noopener noreferrer')

  // All dangerous elements and unsafe URLs must be stripped
  await expect(emailBody.locator('svg')).toHaveCount(0)
  await expect(emailBody.locator('style')).toHaveCount(0)
  await expect(emailBody.locator('template')).toHaveCount(0)
  await expect(emailBody.locator('video')).toHaveCount(0)
  await expect(emailBody.locator('[xlink\\:href]')).toHaveCount(0)
  await expect(emailBody.locator('a[href^="data:"]')).toHaveCount(0)
  await expect(emailBody.locator('a[href*="javascript:"]')).toHaveCount(0)
  const xssFlag = await page.evaluate(() => (window as { __xss?: unknown }).__xss)
  expect(xssFlag).toBeUndefined()
})
