import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { accounts, asAccount, createAccessDatabase } from '../helpers/accessDatabase.ts'

let db: Awaited<ReturnType<typeof createAccessDatabase>>
beforeEach(async () => {
  db = await createAccessDatabase()
  await db.exec('delete from bookings')
})
afterEach(async () => {
  await db?.close()
})

const asUser = (sql: string, params: unknown[] = []) => asAccount(db, accounts.user, sql, params)

test('save_booking_with_reclaim atomically reclaims a late reservation and saves', async () => {
  const late = await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '10:00', '11:00', 'Late', 'Reserved') returning id",
  )

  const saved = await asUser(
    'select public.save_booking_with_reclaim($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) as id',
    [
      null,
      1,
      1,
      null,
      '2026-10-02',
      '10:00:00',
      '11:00:00',
      null,
      [],
      'Workstation A',
      'Active',
      [late.rows[0].id],
      '2026-10-02 10:20:00',
    ],
  )

  assert.ok(saved.rows[0].id > 0)
  const { rows } = await db.query(
    "select booked_by, state, start_time, end_time from bookings where booking_day = '2026-10-02'",
  )
  assert.deepEqual(rows, [
    { booked_by: 'Workstation A', state: 'Active', start_time: '10:00:00', end_time: '11:00:00' },
  ])
})

test('save_booking_with_reclaim rolls back all deletions if another workstation activated a candidate', async () => {
  const first = await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '10:00', '10:30', 'Still late', 'Reserved') returning id",
  )
  const second = await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '10:30', '11:00', 'Activated by B', 'Active') returning id",
  )

  await assert.rejects(
    asUser(
      'select public.save_booking_with_reclaim($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [
        null,
        1,
        1,
        null,
        '2026-10-02',
        '10:00:00',
        '11:00:00',
        null,
        [],
        'Workstation A',
        'Active',
        [first.rows[0].id, second.rows[0].id],
        '2026-10-02 10:45:00',
      ],
    ),
    /conflicting key value violates exclusion constraint/,
  )

  const { rows } = await db.query(
    "select booked_by, state from bookings where booking_day = '2026-10-02' order by start_time",
  )
  assert.deepEqual(rows, [
    { booked_by: 'Still late', state: 'Reserved' },
    { booked_by: 'Activated by B', state: 'Active' },
  ])
})

test('extension rejects a stale student list and allows an intentional edit after reopening', async () => {
  const { rows: [original] } = await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '10:00', '11:00', 'A', 'Active') returning id, student_numbers",
  )
  await asUser("update bookings set student_numbers = '22222222', booked_by = 'B' where id = $1", [original.id])
  const extend = (expected: unknown) => asUser(
    "select public.extend_booking($1,1,1,null,'2026-10-02','10:00','11:00','11:30','11111111','{}','A',$2)",
    [original.id, expected],
  )
  await assert.rejects(extend(original.student_numbers), /Booking changed/)
  assert.deepEqual((await db.query('select student_numbers, booked_by, state from bookings')).rows, [
    { student_numbers: '22222222', booked_by: 'B', state: 'Active' },
  ])
  await extend('22222222')
  assert.deepEqual((await db.query('select student_numbers, state from bookings order by start_time')).rows, [
    { student_numbers: '11111111', state: 'Ended' },
    { student_numbers: '11111111', state: 'Active' },
  ])
})

test('extend_booking rolls back ending the original when the successor conflicts', async () => {
  const original = await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '10:00', '11:00', 'Original', 'Active') returning id",
  )
  await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '11:00', '12:00', 'Blocker', 'Reserved')",
  )

  await assert.rejects(
    asUser('select public.extend_booking($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)', [
      original.rows[0].id,
      1,
      1,
      null,
      '2026-10-02',
      '10:00:00',
      '11:00:00',
      '11:30:00',
      null,
      [],
      'Original',
      null,
      null,
      null,
    ]),
    /conflicting key value violates exclusion constraint/,
  )

  const { rows } = await db.query(
    "select booked_by, state, start_time, end_time from bookings where booking_day = '2026-10-02' order by start_time",
  )
  assert.deepEqual(rows, [
    { booked_by: 'Original', state: 'Active', start_time: '10:00:00', end_time: '11:00:00' },
    { booked_by: 'Blocker', state: 'Reserved', start_time: '11:00:00', end_time: '12:00:00' },
  ])
})

test('extend_booking_group succeeds atomically and rolls back completely on a single-room conflict', async () => {
  await db.exec("insert into rooms(name, max_people, min_people) values ('Room 2', 8, 1)")
  const groupId = '11111111-1111-4111-8111-111111111111'
  const nextGroupId = '22222222-2222-4222-8222-222222222222'
  await asUser(
    `insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state, bulk_booking_id, student_numbers)
     values
       (1, 1, '2026-10-02', '10:00', '11:00', 'Group', 'Active', $1, $2),
       (2, 1, '2026-10-02', '10:00', '11:00', 'Group', 'Active', $1, $2)`,
    [groupId, `bulk booking - ${groupId} - 12`],
  )
  const blocker = await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (2, 1, '2026-10-02', '11:00', '12:00', 'Blocker', 'Reserved') returning id",
  )

  await assert.rejects(
    asUser('select public.extend_booking_group($1,$2,$3,$4,$5,$6,$7,$8)', [
      groupId,
      nextGroupId,
      '11:00:00',
      '11:30:00',
      'Group',
      1,
      null,
      `bulk booking - ${groupId} - 12`,
    ]),
    /conflicting key value violates exclusion constraint/,
  )

  const afterConflict = await db.query(
    'select room_id, state, bulk_booking_id from bookings where bulk_booking_id = $1 order by room_id',
    [groupId],
  )
  assert.deepEqual(afterConflict.rows, [
    { room_id: 1, state: 'Active', bulk_booking_id: groupId },
    { room_id: 2, state: 'Active', bulk_booking_id: groupId },
  ])

  // Once the conflict is removed, the group extension commits cleanly for all rooms.
  await asUser('delete from bookings where id = $1', [blocker.rows[0].id])
  const count = await asUser('select public.extend_booking_group($1,$2,$3,$4,$5,$6,$7,$8) as count', [
    groupId,
    nextGroupId,
    '11:00:00',
    '11:30:00',
    'Group',
    1,
    null,
    `bulk booking - ${groupId} - 14`,
  ])
  assert.equal(count.rows[0].count, 2)

  const finalRows = await db.query(
    "select room_id, state, start_time, end_time, bulk_booking_id, student_numbers from bookings where booking_day = '2026-10-02' order by start_time, room_id",
  )
  assert.deepEqual(finalRows.rows, [
    {
      room_id: 1,
      state: 'Ended',
      start_time: '10:00:00',
      end_time: '11:00:00',
      bulk_booking_id: groupId,
      student_numbers: `bulk booking - ${groupId} - 12`,
    },
    {
      room_id: 2,
      state: 'Ended',
      start_time: '10:00:00',
      end_time: '11:00:00',
      bulk_booking_id: groupId,
      student_numbers: `bulk booking - ${groupId} - 12`,
    },
    {
      room_id: 1,
      state: 'Active',
      start_time: '11:00:00',
      end_time: '11:30:00',
      bulk_booking_id: nextGroupId,
      student_numbers: `bulk booking - ${nextGroupId} - 14`,
    },
    {
      room_id: 2,
      state: 'Active',
      start_time: '11:00:00',
      end_time: '11:30:00',
      bulk_booking_id: nextGroupId,
      student_numbers: `bulk booking - ${nextGroupId} - 14`,
    },
  ])
})

test('expired users cannot invoke atomic booking RPCs', async () => {
  await assert.rejects(
    asAccount(
      db,
      accounts.expired,
      'select public.save_booking_with_reclaim($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [null, 1, 1, null, '2026-10-02', '10:00:00', '11:00:00', null, [], 'Expired', 'Active', null, null],
    ),
    /Access expired or inactive/,
  )
  await assert.rejects(
    asAccount(
      db,
      accounts.expired,
      'select public.extend_booking($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [1, 1, 1, null, '2026-10-02', '10:00:00', '11:00:00', '11:30:00', null, [], 'Expired', null, null, null],
    ),
    /Access expired or inactive/,
  )
  await assert.rejects(
    asAccount(db, accounts.expired, 'select public.extend_booking_group($1,$2,$3,$4,$5,$6,$7,$8)', [
      'group-1',
      'group-2',
      '11:00:00',
      '11:30:00',
      'Expired',
      1,
      null,
      null,
    ]),
    /Access expired or inactive/,
  )
})
