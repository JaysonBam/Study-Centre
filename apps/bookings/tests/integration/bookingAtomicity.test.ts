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

test('reclaim rolls back on a stale edit and succeeds after reopening', async () => {
  const { rows: [late, original] } = await asUser(`
    insert into bookings(room_id, booking_day, start_time, end_time, booked_by, state) values
      (1,'2026-10-02','10:00','10:30','Late','Reserved'),
      (1,'2026-10-02','10:30','11:00','Original','Active')
    returning id, to_jsonb(bookings) as snapshot`)
  const save = (snapshot: unknown) => asUser(
    `select public.save_booking_with_reclaim($1,1,1,null,'2026-10-02','10:00','11:00',null,'{}',
      'Updated','Active',$2,'2026-10-02 10:45:00',$3) as id`,
    [original.id, [late.id], JSON.stringify(snapshot)],
  )
  const changed = await db.query("update bookings set booked_by='Other desk' where id=$1 returning to_jsonb(bookings) as snapshot", [original.id])
  await assert.rejects(save(original.snapshot), /Booking changed/)
  assert.deepEqual((await db.query('select booked_by from bookings order by id')).rows, [{booked_by:'Late'}, {booked_by:'Other desk'}])
  assert.equal((await save(changed.rows[0].snapshot)).rows[0].id, original.id)
  assert.deepEqual((await db.query('select booked_by from bookings')).rows, [{booked_by:'Updated'}])
})

test('extension rejects a stale booking and allows an intentional edit after reopening', async () => {
  const { rows: [original] } = await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '10:00', '11:00', 'A', 'Active') returning id, to_jsonb(bookings) as snapshot",
  )
  const extend = (expected: unknown) => asUser(
    "select public.extend_booking($1,1,1,null,'2026-10-02','10:00','11:00','11:30','11111111','{}','A',$2)",
    [original.id, JSON.stringify(expected)],
  )
  const change = (fields: string) => asUser('update bookings set ' + fields + ' where id = $1 returning id, to_jsonb(bookings) as snapshot', [original.id])
  const { rows: [borrowed] } = await change("borrowed_items = array['Marker'], booked_by = 'B'")
  await assert.rejects(extend(original.snapshot), /Booking changed/)
  assert.deepEqual((await asUser('select id, to_jsonb(bookings) as snapshot from bookings')).rows, [borrowed])
  const { rows: [reopened] } = await change("student_numbers = '22222222'")
  await assert.rejects(extend(borrowed.snapshot), /Booking changed/)
  await extend(reopened.snapshot)
  assert.deepEqual((await db.query('select student_numbers, state from bookings order by start_time')).rows, [
    { student_numbers: '11111111', state: 'Ended' },
    { student_numbers: '11111111', state: 'Active' },
  ])
})

test('extend_booking rolls back ending the original when the successor conflicts', async () => {
  const original = await asUser(
    "insert into bookings(room_id, course_id, booking_day, start_time, end_time, booked_by, state) values (1, 1, '2026-10-02', '10:00', '11:00', 'Original', 'Active') returning id, to_jsonb(bookings) as snapshot",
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
      JSON.stringify(original.rows[0].snapshot),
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

test('group writes check the whole displayed group before changing any member', async () => {
  await db.exec(`
    insert into rooms(name,max_people,min_people) values ('Room 2',8,1);
    insert into bookings(room_id,booking_day,start_time,end_time,booked_by,state,bulk_booking_id)
    values (1,'2026-10-02','10:00','11:00','A','Reserved','g'),
           (2,'2026-10-02','10:00','11:00','A','Reserved','g');
  `)
  const snapshot = async () => (await asUser("select jsonb_agg(b order by id desc) as rows from bookings b where bulk_booking_id='g'")).rows[0].rows
  const change = (expected: unknown, action: string, changes: object = {}) =>
    asUser("select public.change_booking_group('g',$1,$2,$3) as result", [JSON.stringify(expected), action, JSON.stringify(changes)])
  const original = await snapshot()
  await db.exec("update bookings set booked_by='B' where room_id=2")
  await assert.rejects(change(original, 'update', { state: 'Active' }), /Booking group changed/)
  await db.exec("delete from bookings where room_id=2")
  for (const action of ['delete', 'update', 'extend']) {
    await assert.rejects(change(original, action, { state: 'Active' }), /Booking group changed/)
  }
  const remaining = await snapshot()
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].state, 'Reserved')
  await change(remaining, 'update', { state: 'Active' })
  const active = await snapshot()
  assert.equal(active[0].booked_by, 'A')
  assert.equal(active[0].state, 'Active')
  await change(active, 'extend', {
    p_new_bulk_booking_id: 'successor', p_end_time: '11:00', p_extended_end_time: '11:30', p_booked_by: 'A',
  })
  await change(await snapshot(), 'delete')
  assert.deepEqual((await db.query('select bulk_booking_id, state from bookings')).rows, [
    { bulk_booking_id: 'successor', state: 'Active' },
  ])
})

test('single edits and deletes require the row shown at confirmation', async () => {
  await db.exec(`insert into bookings(room_id, booking_day, start_time, end_time, booked_by, state)
    values (1,'2026-10-02','10:00','11:00','Original','Reserved')`)
  const read = async () => (await asUser('select jsonb_agg(b) as rows from bookings b')).rows[0].rows
  const write = (expected: unknown, action: string) =>
    asUser('select public.change_booking_group(null,$1,$2,$3)', [JSON.stringify(expected), action, JSON.stringify({state:'Active'})])
  const stale = await read()
  await db.exec("update bookings set booked_by = 'Other desk'")
  for (const action of ['delete', 'update']) await assert.rejects(write(stale, action), /Booking changed/)
  await write(await read(), 'update')
  const updated = await read()
  assert.equal(updated[0].booked_by, 'Other desk')
  assert.equal(updated[0].state, 'Active')
  await write(updated, 'delete')
  assert.equal(await read(), null)
})
