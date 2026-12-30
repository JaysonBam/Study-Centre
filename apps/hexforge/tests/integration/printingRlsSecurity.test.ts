import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

type Account = { id: string; email: string };

const accounts = {
  activeStaff: { id: '00000000-0000-4000-8000-000000000011', email: 'staff@example.com' },
  pendingStaff: { id: '00000000-0000-4000-8000-000000000012', email: 'pending@example.com' },
  outsider: { id: '00000000-0000-4000-8000-000000000013', email: 'outsider@example.com' },
  revokedStaff: { id: '00000000-0000-4000-8000-000000000014', email: 'revoked@example.com' },
} as const;

const SAMPLE_PROJECT_ID = 'ABC12';
const SAMPLE_PART_ID = '11111111-1111-4111-8111-111111111111';

async function createPrintingDatabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema extensions;
    create schema storage;

    create table auth.users (
      id uuid primary key,
      email text
    );
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
    $$;
    create function auth.uid() returns uuid language sql stable as $$
      select (auth.jwt() ->> 'sub')::uuid;
    $$;
    create function auth.role() returns text language sql stable as $$
      select coalesce(auth.jwt() ->> 'role', current_setting('role', true));
    $$;

    create table storage.buckets (
      id text primary key,
      name text not null,
      public boolean not null default false
    );
    create table storage.objects (
      id uuid primary key default gen_random_uuid(),
      bucket_id text not null,
      name text not null
    );
    alter table storage.objects enable row level security;

    grant usage on schema public, auth, storage to anon, authenticated, service_role;
    grant all on table storage.objects to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `);

  for (const account of Object.values(accounts)) {
    await db.query('insert into auth.users (id, email) values ($1, $2)', [account.id, account.email]);
  }
  const migrationsDir = new URL('../../../../services/printing/supabase/migrations/', import.meta.url);
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();
  for (const name of files) {
    let sql = await readFile(new URL(name, migrationsDir), 'utf8');
    // pg_net is a Supabase-hosted background HTTP extension unavailable in embedded PGlite.
    sql = sql.replace(/create\s+extension\s+if\s+not\s+exists\s+"?pg_net"?[^;]*;/gi, '');
    if (name === '20260331083510_restore_storage_policies.sql') {
      await db.exec(`
        drop policy if exists "Authenticated Upload Access" on storage.objects;
        drop policy if exists "Authenticated Update Access" on storage.objects;
        drop policy if exists "Authenticated Delete Access" on storage.objects;
      `);
    }
    if (name === '20261227120000_printing_rls_and_rpc_hardening.sql') {
      await db.query(
        `insert into public.gmail_oauth_states (state_hash, user_id, user_email, verifier_ciphertext, verifier_iv, return_path, expires_at)
         values ('legacy', $1, $2, 'ct', 'iv', '/\\invalid.example', now() + interval '5 minutes')`,
        [accounts.activeStaff.id, accounts.activeStaff.email],
      );
    }
    await db.exec(sql);
  }

  await db.query(
    `insert into public.profiles (id, email, full_name, status) values
      ($1, $2, 'Active Staff', 'active'),
      (null, $3, null, 'pending'),
      ($4, $5, 'Revoked Staff', 'active')`,
    [
      accounts.activeStaff.id,
      accounts.activeStaff.email,
      accounts.pendingStaff.email,
      accounts.revokedStaff.id,
      accounts.revokedStaff.email,
    ],
  );
  await db.query(
    `insert into public.config (key, value) values ('settings_filaments', '[{"type":"PLA","pricePerGram":2.5}]'::jsonb)
     on conflict (key) do update set value = excluded.value`,
  );
  await db.query(
    `insert into public.vendors (filament_type, vendor_name, price, price_per_gram) values ('PLA', 'Fixture Vendor', 350, 0.35)`,
  );
  await db.query(
    `insert into public.projects (id, "priorityNumber", "studentName", "studentNumber", email, "needsPayment", "receiptNumber", state, "createdAt", "gmailThreadId", "gmailAccountEmail")
     values ($1, 7, 'Fixture Student', '12345678', 'student@example.com', true, 'REC-100', 'IN_PRODUCTION', '2026-10-01T10:00:00Z', 'thread-1', $2)`,
    [SAMPLE_PROJECT_ID, accounts.activeStaff.email],
  );
  await db.query(
    `insert into public.parts (id, "projectId", "partNumber", "partName", "primaryMaterial", "primaryEstimatedWeight", "printStatus")
     values ($1, $2, 1, 'Bracket', 'PLA', 20, 'PRINTED')`,
    [SAMPLE_PART_ID, SAMPLE_PROJECT_ID],
  );
  await db.query(
    `insert into public.project_gmail_messages (project_id, gmail_message_id, gmail_thread_id, sender_name, sender_email, subject, body_text, message_date, direction)
     values ($1, 'msg-1', 'thread-1', 'Fixture Student', 'student@example.com', 'Print request', 'Private student message', '2026-10-01T10:00:00Z', 'incoming')`,
    [SAMPLE_PROJECT_ID],
  );
  await db.query(
    `insert into public.project_gmail_attachments (project_id, gmail_message_id, mime_part_id, filename, size_bytes)
     values ($1, 'msg-1', '1', 'bracket.stl', 1024)`,
    [SAMPLE_PROJECT_ID],
  );
  await db.query(
    `insert into public.print_runs (part_id, project_id, machine_name, started_by, outcome)
     values ($1, $2, 'Printer A', 'Active Staff', 'PRINTED')`,
    [SAMPLE_PART_ID, SAMPLE_PROJECT_ID],
  );
  await db.query(
    `select public.issue_project_quote_snapshot($1, 'Active Staff')`,
    [SAMPLE_PROJECT_ID],
  );
  await db.query(
    `insert into storage.objects (bucket_id, name) values ('thumbnails', 'p1.png'), ('email-assets', 'sig.png')`,
  );

  return db;
}

async function asRole(
  db: PGlite,
  role: 'anon' | 'authenticated' | 'service_role',
  account: Account | null,
  sql: string,
  params: unknown[] = [],
) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    const claims =
      role === 'authenticated' && account
        ? { sub: account.id, email: account.email, role: 'authenticated' }
        : { role };
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    return tx.query(sql, params);
  });
}

let db: PGlite;
before(async () => {
  db = await createPrintingDatabase();
});
after(async () => {
  await db?.close();
});

test('unauthenticated anon cannot call internal SECURITY DEFINER helpers or truncate tables, while public tracking still works', async () => {
  const publicStatus = await asRole(db, 'anon', null, 'select public.get_public_project_status($1) as status', [
    SAMPLE_PROJECT_ID,
  ]);
  assert.equal((publicStatus.rows[0] as { status: { project_code: string } }).status.project_code, SAMPLE_PROJECT_ID);

  await assert.rejects(
    asRole(
      db,
      'anon',
      null,
      `select public.append_audit_event('FORGED', 'Anon', $1, null, null, null, null, null, null, null, '{}'::jsonb)`,
      [SAMPLE_PROJECT_ID],
    ),
    /permission denied/,
  );
  await assert.rejects(
    asRole(db, 'anon', null, `select public.supersede_project_quote_snapshots($1, 'Anon', 'forged')`, [
      SAMPLE_PROJECT_ID,
    ]),
    /permission denied/,
  );
  await assert.rejects(
    asRole(db, 'anon', null, `select public.issue_project_quote_snapshot($1, 'Anon')`, [SAMPLE_PROJECT_ID]),
    /permission denied/,
  );

  for (const table of ['profiles', 'projects', 'parts', 'config', 'vendors', 'audit_events', 'print_runs', 'project_cost_snapshots']) {
    await assert.rejects(asRole(db, 'anon', null, `truncate public.${table} cascade`), /permission denied/);
  }
});

test('non-staff authenticated user cannot read, mutate, truncate, upload storage, or run workflow RPCs', async () => {
  const staffTables = [
    'projects',
    'parts',
    'config',
    'vendors',
    'audit_events',
    'print_runs',
    'project_cost_snapshots',
    'project_gmail_messages',
    'project_gmail_attachments',
    'gmail_hidden_threads',
  ];

  for (const table of staffTables) {
    const result = await asRole(db, 'authenticated', accounts.outsider, `select * from public.${table}`);
    assert.equal(result.rows.length, 0, `outsider must not read ${table}`);
    await assert.rejects(
      asRole(db, 'authenticated', accounts.outsider, `truncate public.${table} cascade`),
      /permission denied/,
    );
  }

  const queueView = await asRole(db, 'authenticated', accounts.outsider, 'select * from public.global_queue_parts');
  assert.equal(queueView.rows.length, 0, 'outsider must not read global_queue_parts');

  const cache = await asRole(db, 'authenticated', accounts.outsider, 'select * from public.read_active_project_cache()');
  assert.equal(cache.rows.length, 0, 'outsider must not read active project cache');

  const queueRpc = await asRole(db, 'authenticated', accounts.outsider, 'select * from public.get_global_queue()');
  assert.equal(queueRpc.rows.length, 0, 'outsider must not read get_global_queue');

  await assert.rejects(
    asRole(db, 'authenticated', accounts.outsider, `select public.transition_project_state($1, 'CANCEL_PROJECT', 'Outsider')`, [
      SAMPLE_PROJECT_ID,
    ]),
    /Active HexForge staff access is required|permission denied/,
  );
  await assert.rejects(
    asRole(
      db,
      'authenticated',
      accounts.outsider,
      `select public.transition_part_status($1, $2, 'COLLECT_PART', 'Outsider')`,
      [SAMPLE_PROJECT_ID, SAMPLE_PART_ID],
    ),
    /Active HexForge staff access is required|permission denied/,
  );
  await assert.rejects(
    asRole(
      db,
      'authenticated',
      accounts.outsider,
      `select public.collect_project_parts($1, array[$2::uuid], 'Outsider', '12345678')`,
      [SAMPLE_PROJECT_ID, SAMPLE_PART_ID],
    ),
    /Active HexForge staff access is required|permission denied/,
  );
  await assert.rejects(
    asRole(
      db,
      'authenticated',
      accounts.outsider,
      `insert into storage.objects (bucket_id, name) values ('thumbnails', 'forged.png')`,
    ),
    /row-level security/,
  );
  await assert.rejects(
    asRole(
      db,
      'authenticated',
      accounts.outsider,
      `insert into storage.objects (bucket_id, name) values ('email-assets', 'forged.png')`,
    ),
    /row-level security/,
  );
});

test('pending staff cannot access data until activated, can activate own profile once, and cannot rebind id', async () => {
  const beforeProjects = await asRole(db, 'authenticated', accounts.pendingStaff, 'select * from public.projects');
  assert.equal(beforeProjects.rows.length, 0);

  await assert.rejects(
    asRole(
      db,
      'authenticated',
      accounts.pendingStaff,
      `update public.profiles set id = $1, status = 'active' where email = $2`,
      [accounts.activeStaff.id, accounts.pendingStaff.email],
    ),
    /Profile identity and access status cannot be changed|row-level security/i,
  );

  await asRole(
    db,
    'authenticated',
    accounts.pendingStaff,
    `update public.profiles set id = $1, status = 'active', full_name = 'Activated Staff' where email = $2`,
    [accounts.pendingStaff.id, accounts.pendingStaff.email],
  );

  const afterProjects = await asRole(db, 'authenticated', accounts.pendingStaff, 'select id from public.projects');
  assert.equal(afterProjects.rows.length, 1);

  await assert.rejects(
    asRole(
      db,
      'authenticated',
      accounts.pendingStaff,
      `update public.profiles set id = $1 where email = $2`,
      [accounts.outsider.id, accounts.pendingStaff.email],
    ),
    /Profile identity and access status cannot be changed|row-level security/i,
  );
});

test('a legacy OAuth state does not block migration and can be consumed once', async () => {
  const consume = () => db.query("delete from public.gmail_oauth_states where state_hash = 'legacy' returning state_hash");
  assert.equal((await consume()).rows.length, 1);
  assert.equal((await consume()).rows.length, 0);
});

test('an existing staff email cannot be rebound by another account', async () => {
  const stale = { ...accounts.activeStaff, id: accounts.outsider.id };
  const projects = await asRole(db, 'authenticated', stale, 'select id from public.projects');
  assert.deepEqual(projects.rows, []);
  await assert.rejects(
    asRole(db, 'authenticated', stale, 'update public.profiles set id = $1 where email = $2', [stale.id, stale.email]),
    /Profile identity and access status cannot be changed/,
  );
});

test('an unbound active profile can bind on login and refresh its name without losing access', async () => {
  const staff = accounts.activeStaff;
  await db.query('update public.profiles set id = null where email = $1', [staff.email]);
  for (const name of ['First login', 'Returning staff']) {
    const result = await asRole(db, 'authenticated', staff,
      'update public.profiles set id = $1, full_name = $2 where email = $3 returning id',
      [staff.id, name, staff.email]);
    assert.deepEqual(result.rows, [{ id: staff.id }]);
    const projects = await asRole(db, 'authenticated', staff, 'select id from public.projects');
    assert.equal(projects.rows.length, 1);
  }
});

test('active staff keep workflow access, revoked staff lose access immediately, and service_role keeps bookings collection RPCs', async () => {
  const projects = await asRole(db, 'authenticated', accounts.activeStaff, 'select id from public.projects');
  assert.equal(projects.rows.length, 1);

  const cache = await asRole(db, 'authenticated', accounts.activeStaff, 'select project_id from public.read_active_project_cache()');
  assert.equal(cache.rows.length, 1);

  await asRole(
    db,
    'authenticated',
    accounts.activeStaff,
    `insert into storage.objects (bucket_id, name) values ('thumbnails', 'staff-upload.png')`,
  );

  // Revoke revokedStaff by deleting their profile row (same action bookings-profile-access performs).
  await db.query('delete from public.profiles where email = $1', [accounts.revokedStaff.email]);
  const revokedProjects = await asRole(db, 'authenticated', accounts.revokedStaff, 'select id from public.projects');
  assert.equal(revokedProjects.rows.length, 0);
  await assert.rejects(
    asRole(db, 'authenticated', accounts.revokedStaff, `select public.transition_project_state($1, 'CANCEL_PROJECT', 'Revoked')`, [
      SAMPLE_PROJECT_ID,
    ]),
    /Active HexForge staff access is required|permission denied/,
  );

  // service_role (bookings-collection edge function) can still release and collect projects.
  const released = await asRole(
    db,
    'service_role',
    null,
    `select public.release_project_to_collection_from_bookings($1, 'Bookings Staff', 'Shelf A') as res`,
    [SAMPLE_PROJECT_ID],
  );
  assert.equal((released.rows[0] as { res: { ok: boolean } }).res.ok, true);

  const collected = await asRole(
    db,
    'service_role',
    null,
    `select public.collect_project_parts($1, array[$2::uuid], 'Bookings Staff', '12345678') as res`,
    [SAMPLE_PROJECT_ID, SAMPLE_PART_ID],
  );
  assert.equal((collected.rows[0] as { res: { ok: boolean } }).res.ok, true);

  // Backslash open-redirect return_path is rejected by gmail_oauth_states CHECK constraint.
  await assert.rejects(
    db.query(
      `insert into public.gmail_oauth_states (state_hash, user_id, user_email, verifier_ciphertext, verifier_iv, return_path, expires_at)
       values ('hash-backslash', $1, $2, 'ct', 'iv', '/\\evil.example/phish', now() + interval '5 minutes')`,
      [accounts.activeStaff.id, accounts.activeStaff.email],
    ),
    /check constraint/,
  );
});
