import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { accounts, createAccessDatabase } from '../helpers/accessDatabase'
import { prepareBookingContext } from '../helpers/bookingBrowser'

type Account = typeof accounts.admin
type Database = Awaited<ReturnType<typeof createAccessDatabase>>
let db: Database
test.beforeEach(async () => { db = await createAccessDatabase() })
test.afterEach(async () => { await db.close() })

const prepareContext = (context: BrowserContext, account: Account, appOrigin?: string) =>
  prepareBookingContext(context, db, account, appOrigin)

function makeBoardItem(projectCode: string, studentName: string, studentNumber: string) {
  return {
    project_code: projectCode,
    priority_number: 1,
    student_name: studentName,
    student_number: studentNumber,
    state: 'ready_for_collection',
    group: 'help_desk' as const,
    print_label: `Tray ${projectCode}`,
    total_parts: 1,
    completed_parts: 1,
    collected_parts: 0,
    remaining_parts: 1,
    all_parts_completed: true,
    thumbnail_url: null,
    thumbnail_part_name: null,
    thumbnail_weight: 0,
    payment_outstanding: false,
    last_activity_at: '2026-10-02T10:00:00Z',
  }
}

function makeProjectDetails(projectCode: string, studentName: string, studentNumber: string) {
  return {
    project_code: projectCode,
    priority_number: 1,
    collection_code: null,
    state: 'ready_for_collection',
    state_label: 'Ready for collection',
    state_description: 'Ready at the help desk',
    created_at: '2026-10-02T09:00:00Z',
    course: 'ENG101',
    lecturer: 'Dr Example',
    cost_total: 0,
    currency: 'ZAR',
    payment: {
      needs_payment: false,
      payment_state_label: 'Paid',
      receipt_number: null,
      module_paid: true,
      override_applied: null,
    },
    part_summary: {
      total_parts: 1,
      completed_parts: 1,
      printing_parts: 0,
      queued_parts: 0,
    },
    parts: [
      {
        part_id: `part-${projectCode}`,
        part_number: 1,
        part_name: `Part for ${projectCode}`,
        print_status: 'COMPLETED',
        print_status_label: 'Completed',
        thumbnail_url: null,
        printer_name: null,
        primary_material: 'PLA',
        primary_brand: 'Generic',
        primary_estimated_weight: 10,
        secondary_material: null,
        secondary_brand: null,
        secondary_estimated_weight: null,
        total_cost: 0,
      },
    ],
    collection: {
      student_name: studentName,
      student_number: studentNumber,
      print_label: `Tray ${projectCode}`,
      receipt_number: null,
      needs_payment: false,
      module_or_lecturer_pays: true,
      created_at: '2026-10-02T09:00:00Z',
    },
  }
}

async function seedBookingsClock(clockTime: string) {
  await db.exec(`
    delete from bookings;
    update settings set value = '{"start":"08:00","end":"17:00"}' where key = 'operation_hours';
    insert into settings(key, value) values ('testing_clock', '{"enabled":true,"date":"2026-10-02","time":"${clockTime}"}')
      on conflict (key) do update set value = excluded.value;
  `)
}

async function openEditDialog(page: Page, bookingText: string) {
  await page.locator('main').getByText(bookingText, { exact: true }).first().click()
  const edit = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /^Edit/ }) })
  await expect(edit).toBeVisible()
  return edit
}

test('declining borrowed item return after accepting late overwrite preserves the late reservation and clears loading', async ({
  page,
  context,
}) => {
  await seedBookingsClock('10:20')
  await db.exec(`
    update rooms set borrowable_items = array['Projector'] where id = 1;
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state)
      values (1, 1, '2026-10-02', '10:00', '11:00', 'Late reservation', 'Reserved');
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state, borrowed_items)
      values (1, 1, '2026-10-02', '11:00', '12:00', 'Active booking', 'Active', array['Projector']);
  `)
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  await expect(page.locator('main').getByText('Active booking', { exact: true })).toBeVisible()

  const edit = await openEditDialog(page, 'Active booking')
  await edit.getByLabel('Start Time', { exact: true }).fill('10:00')
  await edit.getByLabel('State', { exact: true }).click()
  await page.getByRole('option', { name: 'Ended', exact: true }).click()
  await edit.getByRole('button', { name: 'Update', exact: true }).click()

  const overwriteDialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Overwrite Late Booking?', exact: true }) })
  await expect(overwriteDialog).toBeVisible()
  await overwriteDialog.getByRole('button', { name: 'Yes', exact: true }).click()

  const returnDialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Confirm Return', exact: true }) })
  await expect(returnDialog).toBeVisible()
  await returnDialog.getByRole('button', { name: 'No', exact: true }).click()

  await expect(returnDialog).not.toBeVisible()
  await expect(edit.getByRole('button', { name: 'Update', exact: true })).toBeEnabled()
  await expect(edit.getByRole('progressbar')).not.toBeVisible()

  const { rows } = await db.query(
    "select booked_by, state, start_time, end_time from bookings where booking_day = '2026-10-02' order by start_time",
  )
  expect(rows).toEqual([
    { booked_by: 'Late reservation', state: 'Reserved', start_time: '10:00:00', end_time: '11:00:00' },
    { booked_by: 'Active booking', state: 'Active', start_time: '11:00:00', end_time: '12:00:00' },
  ])
})

test('reclaim does not delete a late reservation activated by another workstation before confirmation', async ({
  page,
  context,
}) => {
  await seedBookingsClock('10:20')
  await db.exec(`
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state)
      values (1, 1, '2026-10-02', '10:00', '11:00', 'Late reservation', 'Reserved');
  `)
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  await expect(page.locator('main').getByText('Late reservation', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'BOOK', exact: true }).click()
  const panel = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /^New Booking/ }) })
  await panel.getByLabel('Room', { exact: true }).click()
  await page.getByRole('option', { name: /^Room 1/ }).click()
  await panel.getByLabel('Start Time', { exact: true }).fill('10:00')
  await panel.getByLabel('Duration', { exact: true }).click()
  await page.getByRole('option', { name: /^60 mins/ }).click()
  await panel.getByLabel('Staff Name', { exact: true }).fill('Workstation A')
  await panel
    .locator('.MuiFormControl-root')
    .filter({ has: page.locator('label').filter({ hasText: /^Course$/ }) })
    .locator('.MuiSelect-select')
    .click()
  await page.getByRole('option', { name: 'Course 1', exact: true }).click()
  await panel.getByRole('button', { name: 'Book (Active)', exact: true }).click()

  const overwriteDialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Overwrite Late Booking?', exact: true }) })
  await expect(overwriteDialog).toBeVisible()

  // Another workstation activates the reservation while this dialog is awaiting confirmation.
  await db.exec("update bookings set state = 'Active' where booked_by = 'Late reservation'")

  await overwriteDialog.getByRole('button', { name: 'Yes', exact: true }).click()

  await expect(panel.getByText('This time slot is already booked.', { exact: true })).toBeVisible()
  const { rows } = await db.query(
    "select booked_by, state from bookings where booking_day = '2026-10-02' order by id",
  )
  expect(rows).toEqual([{ booked_by: 'Late reservation', state: 'Active' }])
})

test('failed single extension does not permanently end the original booking', async ({ page, context }) => {
  await seedBookingsClock('10:30')
  await db.exec(`
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state)
      values (1, 1, '2026-10-02', '10:00', '11:00', 'Original session', 'Active');
  `)
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  await expect(page.locator('main').getByText('Original session', { exact: true })).toBeVisible()

  const edit = await openEditDialog(page, 'Original session')
  await edit.getByLabel('Extend', { exact: true }).click()
  await page.getByRole('option', { name: '+30 mins', exact: true }).click()

  // Another workstation books the 11:00–12:00 slot before extension executes.
  await db.exec(`
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state)
      values (1, 1, '2026-10-02', '11:00', '12:00', 'Concurrent booking', 'Reserved');
  `)

  await edit.getByRole('button', { name: 'Update', exact: true }).click()

  await expect(edit.getByText('This time slot is already booked.', { exact: true })).toBeVisible()
  const { rows } = await db.query(
    "select booked_by, state, start_time, end_time from bookings where booking_day = '2026-10-02' order by start_time",
  )
  expect(rows).toEqual([
    { booked_by: 'Original session', state: 'Active', start_time: '10:00:00', end_time: '11:00:00' },
    { booked_by: 'Concurrent booking', state: 'Reserved', start_time: '11:00:00', end_time: '12:00:00' },
  ])
})

test('failed group extension does not permanently end the original group bookings', async ({
  page,
  context,
}) => {
  await seedBookingsClock('10:30')
  const groupId = '11111111-1111-4111-8111-111111111111'
  await db.exec(`
    insert into rooms(name, max_people, min_people) values ('Room 2', 8, 1);
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state, bulk_booking_id, student_numbers)
      values
        (1, 1, '2026-10-02', '10:00', '11:00', 'Group lead', 'Active', '${groupId}', 'bulk booking - ${groupId} - 10'),
        (2, 1, '2026-10-02', '10:00', '11:00', 'Group lead', 'Active', '${groupId}', 'bulk booking - ${groupId} - 10');
  `)
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  await expect(page.locator('main').getByText('Group lead', { exact: true }).first()).toBeVisible()

  const edit = await openEditDialog(page, 'Group lead')
  await edit.getByLabel('Extend', { exact: true }).click()
  await page.getByRole('option', { name: '+30 mins', exact: true }).click()

  // Simulate another workstation booking Room 2 after the client's pre-check conflict query runs,
  // right before the atomic group extension RPC executes.
  let conflictInjected = false
  await page.route('**/rest/v1/rpc/change_booking_group', async (route) => {
    if (!conflictInjected) {
      conflictInjected = true
      await db.exec(`
        insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state)
          values (2, 1, '2026-10-02', '11:00', '12:00', 'Concurrent Room 2', 'Reserved');
      `)
    }
    return route.fallback()
  })

  await edit.getByRole('button', { name: 'Update', exact: true }).click()
  const scopeDialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Extend Bulk Group', exact: true }) })
  await expect(scopeDialog).toBeVisible()
  await scopeDialog.getByRole('button', { name: 'Extend Entire Group', exact: true }).click()

  await expect(edit.getByText('This time slot is already booked.', { exact: true })).toBeVisible()
  const { rows } = await db.query(
    "select room_id, booked_by, state, start_time, end_time from bookings where booking_day = '2026-10-02' order by room_id, start_time",
  )
  expect(rows).toEqual([
    { room_id: 1, booked_by: 'Group lead', state: 'Active', start_time: '10:00:00', end_time: '11:00:00' },
    { room_id: 2, booked_by: 'Group lead', state: 'Active', start_time: '10:00:00', end_time: '11:00:00' },
    { room_id: 2, booked_by: 'Concurrent Room 2', state: 'Reserved', start_time: '11:00:00', end_time: '12:00:00' },
  ])
})

test('settings reports rejected writes, retains unfinished edits and pending deletions, and preserves maintenance labels', async ({
  page,
  context,
}) => {
  await db.exec(`
    update settings set value = '{"start":"08:00","end":"17:00"}' where key = 'operation_hours';
    insert into rooms(name, max_people, min_people) values ('Room 2', 6, 1);
  `)
  await prepareContext(context, accounts.admin)
  await page.goto('/settings')
  await expect(page.locator('input[value="Room 1"]')).toBeVisible()
  await expect(page.locator('input[value="Room 2"]')).toBeVisible()

  // Another workstation adds a maintenance issue label while Settings is open.
  await db.exec("update rooms set dynamic_labels = array['Lights 💡'] where name = 'Room 1'")

  // Edit Room 1 and delete Room 2 in Settings.
  await page.locator('input[value="Room 1"]').fill('Room 1 Renamed')
  await expect(page.locator('input[value="Room 1 Renamed"]')).toBeVisible()
  const room2Row = page.locator('tr').filter({ has: page.locator('input[value="Room 2"]') })
  await room2Row.getByRole('button').click()
  await expect(page.locator('input[value="Room 2"]')).not.toBeVisible()

  // Revoke settings permission before saving to cause rejected DB writes.
  await db.query('update profiles set settings = false where email = $1', [accounts.admin.email])
  await page.getByRole('button', { name: 'Save All Changes', exact: true }).click()

  await expect(page.getByText(/Error saving settings:/)).toBeVisible()
  await expect(page.getByText('All settings saved successfully', { exact: true })).not.toBeVisible()
  // Unfinished edits remain in the form instead of being clobbered.
  await expect(page.locator('input[value="Room 1 Renamed"]')).toBeVisible()
  // Room 2 was NOT deleted in DB yet.
  expect((await db.query("select id from rooms where name = 'Room 2'")).rows).toHaveLength(1)

  // Restore permission and retry save: pending deletion and edit now succeed without wiping maintenance labels.
  await db.query('update profiles set settings = true where email = $1', [accounts.admin.email])
  await page.getByRole('button', { name: 'Save All Changes', exact: true }).click()

  await expect(page.getByText('All settings saved successfully', { exact: true })).toBeVisible()
  const { rows: roomRows } = await db.query('select name, dynamic_labels from rooms order by id')
  expect(roomRows).toEqual([{ name: 'Room 1 Renamed', dynamic_labels: ['Lights 💡'] }])
})

test('one room edit writes only that field and a stale edit cannot overwrite another desk', async ({ page, context }) => {
  await db.exec("insert into rooms(name, max_people, min_people) values ('Room 2', 6, 1)")
  await prepareContext(context, accounts.admin)
  await page.goto('/settings')
  const name = page.locator('input[value="Room 1"]')
  const save = page.getByRole('button', { name: 'Save All Changes' })
  await expect(save).toBeEnabled()
  await name.fill('Studio')
  await db.exec("update rooms set max_people = 12 where id = 1; update rooms set name = 'Other desk' where name = 'Room 2'")
  const writes: unknown[] = []
  page.on('request', request => {
    if (request.url().includes('/rest/v1/') && request.method() !== 'GET') writes.push(request.postDataJSON())
  })
  await save.click()
  await expect(page.getByText('All settings saved successfully')).toBeVisible()
  expect(writes).toEqual([{ name: 'Studio' }])
  expect((await db.query('select name, max_people from rooms order by id')).rows).toEqual([
    { name: 'Studio', max_people: 12 }, { name: 'Other desk', max_people: 6 },
  ])
  await page.locator('input[value="Room 2"]').fill('Stale')
  await save.click()
  await expect(page.getByText(/Could not update room/)).toBeVisible()
  expect(writes).toEqual([{ name: 'Studio' }, { name: 'Stale' }])
  expect((await db.query("select id from rooms where name = 'Other desk'")).rows).toHaveLength(1)
})

test('a stale maintenance toggle keeps the other workstation labels and displays no unconfirmed issue', async ({ page, context }) => {
  await prepareContext(context, accounts.admin)
  await page.goto('/maintenance')
  const lights = page.getByTitle('Lights').first()
  await expect(lights).toBeVisible()
  await db.exec("update rooms set dynamic_labels = array['Other issue'] where id = 1")
  await lights.click()
  await expect(page.getByText(/Room update failed/)).toBeVisible()
  await expect(lights).not.toHaveClass(/MuiButton-contained/)
  expect((await db.query('select dynamic_labels from rooms where id = 1')).rows).toEqual([{ dynamic_labels: ['Other issue'] }])
})

test('confirmed reserve and update render immediately while reconciliation is delayed, and rejected writes never mutate the grid', async ({
  page,
  context,
}) => {
  await seedBookingsClock('10:00')
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  await expect(page.getByRole('button', { name: 'BOOK', exact: true })).toBeVisible()

  // Hold post-write day reconciliation GETs until we verify immediate confirmed UI updates.
  let holdDayReads = false
  const heldDayReads: Array<() => void> = []
  await page.route('**/rest/v1/bookings*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (holdDayReads && req.method() === 'GET' && url.searchParams.get('select')?.includes('courses(')) {
      await new Promise<void>((resolve) => heldDayReads.push(resolve))
    }
    return route.fallback()
  })

  await page.getByRole('button', { name: 'BOOK', exact: true }).click()
  const panel = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /^New Booking/ }) })
  await panel.getByLabel('Room', { exact: true }).click()
  await page.getByRole('option', { name: /^Room 1/ }).click()
  await panel.getByLabel('Start Time', { exact: true }).fill('13:00')
  await panel.getByLabel('Duration', { exact: true }).click()
  await page.getByRole('option', { name: /^30 mins/ }).click()
  await panel.getByLabel('Staff Name', { exact: true }).fill('Confirmed desk')
  await panel
    .locator('.MuiFormControl-root')
    .filter({ has: page.locator('label').filter({ hasText: /^Course$/ }) })
    .locator('.MuiSelect-select')
    .click()
  await page.getByRole('option', { name: 'Course 1', exact: true }).click()

  holdDayReads = true
  await panel.getByRole('button', { name: 'Reserve', exact: true }).click()
  // Dialog closes immediately and confirmed booking is visible even while day reconciliation is still pending.
  await expect(panel).not.toBeVisible()
  await expect(page.locator('main').getByText('Confirmed desk', { exact: true })).toBeVisible()

  // Release background reconciliation and verify concurrent conflict rejects without mutating the grid.
  holdDayReads = false
  while (heldDayReads.length) heldDayReads.shift()!()

  await page.getByRole('button', { name: 'BOOK', exact: true }).click()
  await panel.getByLabel('Room', { exact: true }).click()
  await page.getByRole('option', { name: /^Room 1/ }).click()
  await panel.getByLabel('Start Time', { exact: true }).fill('14:00')
  await panel.getByLabel('Duration', { exact: true }).click()
  await page.getByRole('option', { name: /^30 mins/ }).click()
  await panel.getByLabel('Staff Name', { exact: true }).fill('Rejected desk')
  await panel
    .locator('.MuiFormControl-root')
    .filter({ has: page.locator('label').filter({ hasText: /^Course$/ }) })
    .locator('.MuiSelect-select')
    .click()
  await page.getByRole('option', { name: 'Course 1', exact: true }).click()
  // Another workstation takes the slot before Reserve executes.
  await db.exec(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '14:00', '14:30', 'Other workstation', 'Reserved')",
  )
  await panel.getByRole('button', { name: 'Reserve', exact: true }).click()
  await expect(panel.getByText('This time slot is already booked.', { exact: true })).toBeVisible()
  await expect(page.locator('main').getByText('Rejected desk', { exact: true })).not.toBeVisible()
})

test('reclaim save does not hide a late reservation that another workstation moved to another room', async ({
  page,
  context,
}) => {
  await seedBookingsClock('10:20')
  await db.exec(`
    insert into rooms(name, max_people, min_people) values ('Room 2', 8, 1);
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state)
      values (1, 1, '2026-10-02', '10:00', '11:00', 'Moved late booking', 'Reserved');
  `)
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  await expect(page.locator('main').getByText('Moved late booking', { exact: true })).toBeVisible()

  let holdDayReads = false
  const heldDayReads: Array<() => void> = []
  await page.route('**/rest/v1/bookings*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (holdDayReads && req.method() === 'GET' && url.searchParams.get('select')?.includes('courses(')) {
      await new Promise<void>((resolve) => heldDayReads.push(resolve))
    }
    return route.fallback()
  })

  await page.getByRole('button', { name: 'BOOK', exact: true }).click()
  const panel = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /^New Booking/ }) })
  await panel.getByLabel('Room', { exact: true }).click()
  await page.getByRole('option', { name: /^Room 1/ }).click()
  await panel.getByLabel('Start Time', { exact: true }).fill('10:00')
  await panel.getByLabel('Duration', { exact: true }).click()
  await page.getByRole('option', { name: /^60 mins/ }).click()
  await panel.getByLabel('Staff Name', { exact: true }).fill('New Room 1 booking')
  await panel
    .locator('.MuiFormControl-root')
    .filter({ has: page.locator('label').filter({ hasText: /^Course$/ }) })
    .locator('.MuiSelect-select')
    .click()
  await page.getByRole('option', { name: 'Course 1', exact: true }).click()
  await panel.getByRole('button', { name: 'Reserve', exact: true }).click()

  const overwriteDialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('heading', { name: 'Overwrite Late Booking?', exact: true }) })
  await expect(overwriteDialog).toBeVisible()

  // Another workstation moves the late reservation to Room 2 before reclaim executes.
  await db.exec("update bookings set room_id = 2 where booked_by = 'Moved late booking'")

  holdDayReads = true
  await overwriteDialog.getByRole('button', { name: 'Yes', exact: true }).click()
  await expect(panel).not.toBeVisible()
  // The confirmed replacement must render immediately even while day reconciliation is delayed.
  await expect(page.locator('main').getByText('New Room 1 booking', { exact: true })).toBeVisible()

  holdDayReads = false
  while (heldDayReads.length) heldDayReads.shift()!()
  await expect(page.locator('main').getByText('New Room 1 booking', { exact: true })).toBeVisible()
  await expect(page.locator('main').getByText('Moved late booking', { exact: true })).toBeVisible()
  const { rows } = await db.query(
    "select room_id, booked_by from bookings where booking_day = '2026-10-02' order by room_id",
  )
  expect(rows).toEqual([
    { room_id: 1, booked_by: 'New Room 1 booking' },
    { room_id: 2, booked_by: 'Moved late booking' },
  ])
})

test('delayed collection project responses cannot overwrite or close a newly selected project', async ({
  page,
  context,
}) => {
  await prepareContext(context, accounts.user)

  let releaseSlowSuccess!: () => void
  let slowSuccessArrived!: () => void
  const slowSuccessGate = new Promise<void>((resolve) => { releaseSlowSuccess = resolve })
  const slowSuccessStarted = new Promise<void>((resolve) => { slowSuccessArrived = resolve })

  let releaseSlowFailure!: () => void
  let slowFailureArrived!: () => void
  const slowFailureGate = new Promise<void>((resolve) => { releaseSlowFailure = resolve })
  const slowFailureStarted = new Promise<void>((resolve) => { slowFailureArrived = resolve })

  const board = [
    makeBoardItem('PRJ01', 'Alice First', '11111111'),
    makeBoardItem('PRJ02', 'Bob Second', '22222222'),
    makeBoardItem('PRJ03', 'Carol Failing', '33333333'),
  ]

  await page.route('http://127.0.0.1:55441/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/board')) {
      return route.fulfill({ json: { data: board } })
    }
    const code = url.searchParams.get('code')
    if (code === 'PRJ01') {
      slowSuccessArrived()
      await slowSuccessGate
      return route.fulfill({ json: { data: makeProjectDetails('PRJ01', 'Alice First', '11111111') } })
    }
    if (code === 'PRJ02') {
      return route.fulfill({ json: { data: makeProjectDetails('PRJ02', 'Bob Second', '22222222') } })
    }
    if (code === 'PRJ03') {
      slowFailureArrived()
      await slowFailureGate
      return route.fulfill({ status: 500, json: { error: 'Delayed PRJ03 failure' } })
    }
    return route.fulfill({ json: { data: [] } })
  })

  await page.goto('/collections')
  await expect(page.getByText('PRJ01', { exact: true })).toBeVisible()
  await expect(page.getByText('PRJ02', { exact: true })).toBeVisible()

  // Scenario 1: Open slow PRJ01 -> close -> open fast PRJ02 -> slow PRJ01 resolves.
  await page.getByText('PRJ01', { exact: true }).click()
  await slowSuccessStarted
  await page.getByRole('button', { name: 'Close collection workspace', exact: true }).click()
  await page.getByText('PRJ02', { exact: true }).click()

  const workspace = page.getByRole('dialog')
  await expect(workspace.getByRole('heading', { name: 'PRJ02', exact: true })).toBeVisible()
  await expect(workspace.getByText('Bob Second', { exact: true })).toBeVisible()

  const prj01Done = page.waitForResponse((res) => res.url().includes('code=PRJ01'))
  releaseSlowSuccess()
  await prj01Done

  await expect(workspace.getByRole('heading', { name: 'PRJ02', exact: true })).toBeVisible()
  await expect(workspace.getByText('Bob Second', { exact: true })).toBeVisible()
  await expect(workspace.getByText('Alice First', { exact: true })).not.toBeVisible()

  // Scenario 2: Close PRJ02 -> open slow failing PRJ03 -> close -> reopen PRJ02 -> PRJ03 rejects.
  await page.getByRole('button', { name: 'Close collection workspace', exact: true }).click()
  await page.getByText('PRJ03', { exact: true }).click()
  await slowFailureStarted
  await page.getByRole('button', { name: 'Close collection workspace', exact: true }).click()
  await page.getByText('PRJ02', { exact: true }).click()

  await expect(workspace.getByRole('heading', { name: 'PRJ02', exact: true })).toBeVisible()
  await expect(workspace.getByRole('progressbar')).not.toBeVisible()

  const prj03Done = page.waitForResponse((res) => res.url().includes('code=PRJ03'))
  releaseSlowFailure()
  await prj03Done

  await expect(workspace).toBeVisible()
  await expect(workspace.getByRole('heading', { name: 'PRJ02', exact: true })).toBeVisible()
  await expect(page.getByText('Delayed PRJ03 failure', { exact: true })).not.toBeVisible()
})

test('settings wait for every list and preserve concurrent color and hours edits', async ({ page, context }) => {
  await prepareContext(context, accounts.admin)
  const release = Promise.withResolvers<void>()
  await page.route('**/rest/v1/rooms*', async route => {
    await release.promise
    await route.fallback()
  })
  await page.goto('/settings')
  const course = page.locator('input[value="Course 1"]')
  await expect(course).toBeDisabled()
  release.resolve()
  await expect(course).toBeEnabled()
  await course.fill('Renamed')
  await db.exec(`update courses set color_hex = '#456789';
    update settings set value = '{"start":"07:00","end":"18:00"}' where key = 'operation_hours'`)
  await page.getByLabel('Start Time', { exact: true }).first().fill('09:00')
  await page.getByRole('button', { name: 'Save All Changes' }).click()
  await expect(page.getByText(/Settings changed at another desk/)).toBeVisible()
  expect((await db.query('select name, color_hex from courses')).rows).toEqual([{ name: 'Renamed', color_hex: '#456789' }])
  expect((await db.query("select value from settings where key = 'operation_hours'")).rows[0].value).toEqual({ start: '07:00', end: '18:00' })
})

test('report refuses a duplicate booking across full pages even if the count stays equal', async ({ page, context }) => {
  await prepareContext(context, accounts.admin)
  const orders: (string | null)[] = []
  await page.route('**/rest/v1/bookings*', route => {
    const params = new URL(route.request().url()).searchParams
    orders.push(params.get('order'))
    const offset = Number(params.get('offset'))
    return route.fulfill({
      headers: { 'Access-Control-Expose-Headers': 'Content-Range', 'Content-Range': offset ? '1-1/2' : '0-0/2' },
      json: [{ id: 1, room_id: 1, booking_day: '2026-10-02', start_time: '09:00', end_time: '10:00' }],
    })
  })
  await page.goto('/report')
  await page.getByRole('button', { name: 'Download Excel Report' }).click()
  await expect(page.getByText('Bookings changed during export. Please retry.')).toBeVisible()
  expect(orders).toEqual(['id.asc', 'id.asc'])
})

test('course deletion refuses a concurrent rename', async ({ page, context }) => {
  await prepareContext(context, accounts.admin)
  await page.goto('/settings')
  const course = page.locator('input[value="Course 1"]')
  await expect(course).toBeEnabled()
  await page.getByRole('row').filter({ has: course }).getByRole('button').click()
  await db.exec("update courses set name = 'Other desk'")
  await page.getByRole('button', { name: 'Save All Changes' }).click()
  await expect(page.getByText(/Could not delete course/)).toBeVisible()
  expect((await db.query('select name from courses')).rows).toEqual([{ name: 'Other desk' }])
})

test('retry after a rejected second course keeps the first ID without duplicating it', async ({ page, context }) => {
  await prepareContext(context, accounts.admin)
  let inserts = 0
  await page.route('**/rest/v1/courses*', route => {
    if (route.request().method() === 'POST' && ++inserts === 2)
      return route.fulfill({ status: 403, json: { message: 'Second insert rejected' } })
    return route.fallback()
  })
  await page.goto('/settings')
  const name = page.getByPlaceholder('New Course Name')
  for (const value of ['First', 'Second']) {
    await name.fill(value)
    await page.getByRole('row').filter({ has: name }).getByRole('button').click()
  }
  const save = page.getByRole('button', { name: 'Save All Changes' })
  await save.click()
  await expect(page.getByText(/Error saving settings/)).toBeVisible()
  const first = (await db.query("select id from courses where name = 'First'")).rows[0]
  await page.locator('input[value="First"]').fill('Changed')
  await save.click()
  await expect(page.getByText('All settings saved successfully')).toBeVisible()
  expect(inserts).toBe(3)
  expect((await db.query("select id from courses where name = 'Changed'")).rows).toEqual([first])
  expect((await db.query('select name from courses order by id')).rows.map(row => row.name)).toEqual(['Course 1', 'Changed', 'Second'])
})

for (const resource of ['rooms', 'settings', 'bookings']) {
  test(`failed schedule read of ${resource} blocks the grid until retry`, async ({ page, context }) => {
    await seedBookingsClock('10:30')
    await prepareContext(context, accounts.user)
    const url = '**/rest/v1/' + resource + '*'
    await page.route(url, route => route.fulfill({ status: 403, json: { message: 'Unavailable' } }))
    await page.goto('/bookings')
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible({timeout:5000})
    await expect(page.locator('main table')).toHaveCount(0)
    await expect(page.getByText('Room 1', {exact:true})).toHaveCount(0)
    await page.unroute(url)
    await page.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(page.locator('main table')).toBeVisible()
    await expect(page.getByText('Room 1', {exact:true})).toBeVisible()
  })
}

test('empty group delete response keeps the edit open and never claims success', async ({ page, context }) => {
  await seedBookingsClock('10:30')
  await db.exec(`
    insert into rooms(name, max_people, min_people) values ('Room 2', 8, 1);
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state, bulk_booking_id)
    values (1,1,'2026-10-02','10:00','11:00','Group lead','Active','group-delete'),
           (2,1,'2026-10-02','10:00','11:00','Group lead','Active','group-delete');
  `)
  await prepareContext(context, accounts.user)
  await page.route('**/rest/v1/rpc/change_booking_group', route => route.fulfill({json:[]}))
  await page.goto('/bookings')
  const edit = await openEditDialog(page, 'Group lead')
  await edit.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('button', { name: 'Delete Entire Group' }).click()
  await expect(edit.getByText(/Could not confirm the entire group/)).toBeVisible({timeout:5000})
  await expect(page.getByText(/Booking deleted/)).toHaveCount(0)
  expect((await db.query('select id from bookings')).rows).toHaveLength(2)
})

test('returning to Bookings reads room changes made between visits', async ({ page, context }) => {
  await seedBookingsClock('10:30')
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  await expect(page.getByText('Room 1', { exact: true })).toBeVisible()
  for (const name of ['First rename', 'Second rename']) {
    await page.evaluate(() => {
      history.pushState({}, '', '/document')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(page.locator('main table')).toHaveCount(0)
    await db.query('update rooms set name = $1 where id = 1', [name])
    await page.goBack()
    await expect(page.getByText(name, { exact: true })).toBeVisible()
  }
})

test('removing a member while delete confirmation is open preserves the rest of the group', async ({ page, context }) => {
  await seedBookingsClock('10:30')
  await db.exec(`
    insert into rooms(name, max_people, min_people) values ('Room 2', 8, 1);
    insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state, bulk_booking_id)
    values (1,1,'2026-10-02','10:00','11:00','Group lead','Active','group-delete'),
           (2,1,'2026-10-02','10:00','11:00','Group lead','Active','group-delete');
  `)
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  const edit = await openEditDialog(page, 'Group lead')
  await edit.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText(/bulk group \(2 bookings\)/)).toBeVisible()
  await db.exec('delete from bookings where room_id=2')
  await page.getByRole('button', { name: 'Delete Entire Group' }).click()
  await expect(page.getByText(/Booking group changed/)).toBeVisible()
  await expect(edit).toBeVisible()
  expect((await db.query('select room_id from bookings')).rows).toEqual([{room_id: 1}])
})

test('cached hours never authorize an edit during or after a failed refresh', async ({ page, context }) => {
  await seedBookingsClock('10:30')
  await db.exec(`insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state)
    values (1,1,'2026-10-02','10:00','11:00','Hours check','Active')`)
  await prepareContext(context, accounts.user)
  await page.goto('/bookings')
  await expect(page.locator('main').getByText('Hours check')).toBeVisible()
  const release = Promise.withResolvers<void>()
  await page.route('**/rest/v1/settings*', async route => {
    if (new URL(route.request().url()).searchParams.get('key') !== 'eq.operation_hours') return route.fallback()
    await release.promise
    await route.fulfill({ status: 403, json: { message: 'Unavailable' } })
  })
  const edit = await openEditDialog(page, 'Hours check')
  const save = edit.getByRole('button', { name: 'Update', exact: true })
  await save.click()
  await expect(edit.getByText(/Opening hours have not loaded/)).toBeVisible()
  release.resolve()
  await expect(page.getByText(/Could not load opening hours/)).toBeVisible()
  await save.click()
  await expect(edit.getByText(/Opening hours have not loaded/)).toBeVisible()
})
