import { expect, test } from '@playwright/test';
import { accounts, createAccessDatabase } from '../helpers/accessDatabase';
import { prepareBookingContext } from '../helpers/bookingBrowser';

test('feedback keeps the current filter through submission and distinguishes failed reads from empty results', async ({
  page,
  context,
}) => {
  const db = await createAccessDatabase();
  const submitted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let fail = false;
  try {
    await prepareBookingContext(context, db, accounts.user);
    await page.route('**/rest/v1/bugs*', async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        submitted.resolve();
        await release.promise;
        return route.fulfill({ status: 201 });
      }
      if (fail) return route.fulfill({ status: 403, json: { message: 'Unavailable' } });
      const status = new URL(request.url()).searchParams.get('status');
      const json =
        status === 'eq.fixed' ? [] : [{ id: 1, description: 'Open issue', status: 'new', upvotes: 0 }];
      return route.fulfill({ json });
    });

    await page.goto('/bug');
    await expect(page.getByText('Open issue')).toBeVisible();
    const filter = page.getByRole('combobox');
    await expect.soft(filter).toHaveAccessibleName(/Filter by status/);
    const name = page.getByLabel('Your Name');
    const description = page.getByLabel('Bug Description');
    await name.fill('Tester');
    await description.fill('Sample report');
    await page.getByRole('button', { name: 'Submit Report' }).click();
    await submitted.promise;
    expect.soft(await name.isDisabled()).toBe(true);
    expect.soft(await description.isDisabled()).toBe(true);
    await filter.click();
    await page.getByRole('option', { name: 'Fixed', exact: true }).click();
    await expect(page.getByText('No bugs found.')).toBeVisible();

    const refresh = page.waitForRequest(
      (req) => req.method() === 'GET' && req.url().includes('/rest/v1/bugs'),
    );
    release.resolve();
    expect.soft(new URL((await refresh).url()).searchParams.get('status')).toBe('eq.fixed');
    await expect(description).toBeEnabled();
    await expect(description).toHaveValue('');

    fail = true;
    await filter.click();
    await page.getByRole('option', { name: 'New', exact: true }).click();
    await expect(page.getByRole('table')).toContainText('Failed to load bugs.');
    fail = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText('Open issue')).toBeVisible();
  } finally {
    release.resolve();
    await db.close();
  }
});
