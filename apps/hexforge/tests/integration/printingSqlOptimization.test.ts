import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const STAFF_ACCOUNT = {
  id: '00000000-0000-4000-8000-000000000021',
  email: 'printing@example.com',
} as const;

const OPTIMIZATION_MIGRATION = '20261228120000_optimize_printing_hot_queries.sql';

async function createPrintingDatabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema extensions;
    create schema storage;

    create table auth.users (id uuid primary key, email text);
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
    $$;
    create function auth.uid() returns uuid language sql stable as $$
      select (auth.jwt() ->> 'sub')::uuid;
    $$;
    create function auth.role() returns text language sql stable as $$
      select coalesce(auth.jwt() ->> 'role', current_setting('role', true));
    $$;

    create table storage.buckets (id text primary key, name text not null, public boolean not null default false);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text not null, name text not null);
    alter table storage.objects enable row level security;

    grant usage on schema public, auth, storage to anon, authenticated, service_role;
    grant all on table storage.objects to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `);

  const migrationsDir = new URL('../../../../services/printing/supabase/migrations/', import.meta.url);
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();
  assert.ok(files.includes(OPTIMIZATION_MIGRATION), `Expected migration ${OPTIMIZATION_MIGRATION} to exist`);

  for (const name of files) {
    let sql = await readFile(new URL(name, migrationsDir), 'utf8');
    sql = sql.replace(/create\s+extension\s+if\s+not\s+exists\s+"?pg_net"?[^;]*;/gi, '');
    if (name === '20260331083510_restore_storage_policies.sql') {
      await db.exec(`
        drop policy if exists "Authenticated Upload Access" on storage.objects;
        drop policy if exists "Authenticated Update Access" on storage.objects;
        drop policy if exists "Authenticated Delete Access" on storage.objects;
      `);
    }
    await db.exec(sql);
  }

  await db.exec(`
    insert into auth.users (id, email) values ('${STAFF_ACCOUNT.id}', '${STAFF_ACCOUNT.email}');
    insert into public.profiles (id, email, full_name, status)
    values ('${STAFF_ACCOUNT.id}', '${STAFF_ACCOUNT.email}', 'Fixture Staff', 'active');

    insert into public.projects (
      id, "priorityNumber", "studentName", "studentNumber", email, course, lecturer,
      state, archived, "printLabel", "receiptNumber", "needsPayment", "moduleOrLecturerPays",
      "createdAt"
    )
    select
      'P' || lpad(n::text, 4, '0'),
      n,
      case when n in (2960, 2990) then 'Target Student' else 'Student ' || n end,
      lpad((10000000 + n)::text, 8, '0'),
      'u' || (10000000 + n) || '@example.com',
      'MPR 310',
      'Fixture Lecturer',
      (case
        when n <= 2900 then 'CLOSED'
        when n <= 2950 then 'CANCELLED'
        when n <= 2965 then 'READY_FOR_COLLECTION'
        when n <= 2975 then 'PARTIALLY_COLLECTED'
        when n <= 2990 then 'IN_PRODUCTION'
        else 'QUOTE'
      end)::public.project_state,
      (n <= 2000),
      case when n > 2950 then 'B' || (n - 2950) else null end,
      case when n <= 2970 then 'RCP-' || n else null end,
      true,
      false,
      to_char(timestamptz '2022-01-01T00:00:00Z' + (n * interval '2 hours'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    from generate_series(1, 3000) n;

    insert into public.parts ("projectId", "partNumber", "partName", "printStatus", "primaryEstimatedWeight")
    select
      'P' || lpad(n::text, 4, '0'),
      k,
      'Part ' || k,
      (case
        when n <= 2950 then 'COLLECTED'
        when n <= 2975 then 'PRINTED'
        when n <= 2990 then (case when k = 1 then 'PRINTING' else 'READY' end)
        else 'DRAFT'
      end)::public.part_status,
      30.0
    from generate_series(1, 3000) n
    cross join generate_series(1, 2) k;

    insert into public.project_cost_snapshots (
      project_id, snapshot_version, status, total_cost,
      generated_by_user_id, generated_by_email, generated_by_technician,
      superseded_by_user_id, superseded_by_email, superseded_by_technician, superseded_reason,
      line_summary
    )
    select
      'P' || lpad(n::text, 4, '0'),
      v,
      case when v = 2 then 'ISSUED' else 'SUPERSEDED' end,
      100.00 * v,
      '${STAFF_ACCOUNT.id}'::uuid,
      '${STAFF_ACCOUNT.email}',
      'Fixture Technician',
      case when v = 1 then '${STAFF_ACCOUNT.id}'::uuid else null end,
      case when v = 1 then '${STAFF_ACCOUNT.email}' else null end,
      case when v = 1 then 'Fixture Technician' else null end,
      case when v = 1 then 'Superseded by newer quote snapshot.' else null end,
      jsonb_build_array(jsonb_build_object('part_number', 1, 'total_cost', 100 * v))
    from generate_series(1, 3000) n
    cross join generate_series(1, 2) v;

    insert into public.print_runs (part_id, project_id, machine_name, started_by, started_at, outcome)
    select
      p.id,
      p."projectId",
      case when run_seq = 2 then 'Bambu-2' else 'Bambu-1' end,
      'Fixture Technician',
      timestamptz '2025-01-01T00:00:00Z' + ((run_seq * 10000 + row_number() over ()) * interval '1 minute'),
      case when run_seq = 2 then 'PRINTED' else 'FAILED' end
    from public.parts p
    cross join generate_series(1, 2) run_seq;

    alter table public.gmail_hidden_threads disable trigger check_hidden_gmail_thread;
    insert into public.gmail_hidden_threads (gmail_account_email, gmail_thread_id, hidden_by_email, hidden_at)
    select
      '${STAFF_ACCOUNT.email}',
      'thread-' || lpad(n::text, 5, '0'),
      '${STAFF_ACCOUNT.email}',
      case
        when n <= 3900 then timestamptz '2022-01-01T00:00:00Z' + (n * interval '4 hours')
        else timestamptz '2026-02-01T00:00:00Z' + ((n - 3900) * interval '1 hour')
      end
    from generate_series(1, 4000) n;
    alter table public.gmail_hidden_threads enable trigger check_hidden_gmail_thread;
  `);
  await db.exec('vacuum analyze;');

  return db;
}

async function asStaff<T>(
  db: PGlite,
  sql: string,
  params: unknown[] = [],
): Promise<{ rows: T[] }> {
  return db.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: STAFF_ACCOUNT.id, email: STAFF_ACCOUNT.email, role: 'authenticated' }),
    ]);
    return tx.query<T>(sql, params);
  });
}

let db: PGlite;

before(async () => {
  db = await createPrintingDatabase();
});

after(async () => {
  await db?.close();
});

test('Collection Desk /board and /search queries use partial index idx_projects_open_unarchived_created_at without sorting', async () => {
  const boardPlan = await db.query<{ 'QUERY PLAN': string }>(`
    explain (analyze, buffers)
    select id, state, "createdAt"
    from public.projects
    where archived = false
      and state in ('IN_PRODUCTION', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED')
    order by "createdAt" desc
  `);
  const boardText = boardPlan.rows.map((r) => r['QUERY PLAN']).join('\n');
  assert.match(boardText, /Index Scan using idx_projects_open_unarchived_created_at/);
  assert.doesNotMatch(boardText, /Seq Scan on projects/);
  assert.doesNotMatch(boardText, /Sort Key:/);

  const searchPlan = await db.query<{ 'QUERY PLAN': string }>(`
    explain (analyze, buffers)
    select id, state, "createdAt"
    from public.projects
    where archived = false
      and state not in ('CLOSED', 'CANCELLED')
      and (
        id ilike '%target%'
        or "studentName" ilike '%target%'
        or "studentNumber" ilike '%target%'
        or "printLabel" ilike '%target%'
      )
    order by "createdAt" desc
    limit 25
  `);
  const searchText = searchPlan.rows.map((r) => r['QUERY PLAN']).join('\n');
  assert.match(searchText, /Index Scan using idx_projects_open_unarchived_created_at/);
  assert.doesNotMatch(searchText, /Seq Scan on projects/);
});

test('yearly gmail_hidden_threads reads under RLS use covering index idx_gmail_hidden_threads_account_hidden_at_thread', async () => {
  const plan = await asStaff<{ 'QUERY PLAN': string }>(
    db,
    `
      explain (analyze, buffers)
      select gmail_thread_id, gmail_account_email
      from public.gmail_hidden_threads
      where hidden_at >= '2026-01-01T00:00:00Z'
      order by gmail_thread_id
      limit 1000 offset 0
    `,
  );
  const planText = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
  assert.match(planText, /idx_gmail_hidden_threads_account_hidden_at_thread/);
  assert.doesNotMatch(planText, /Seq Scan on gmail_hidden_threads/);

  const rows = await asStaff<{ gmail_thread_id: string }>(
    db,
    `
      select gmail_thread_id
      from public.gmail_hidden_threads
      where hidden_at >= '2026-01-01T00:00:00Z'
      order by gmail_thread_id
    `,
  );
  assert.equal(rows.rows.length, 100);
});

test('read_active_project_cache returns complete active project data, trims unused snapshot audit fields, and skips unchanged versions', async () => {
  type CacheRow = {
    project_id: string;
    version: string;
    project_data: {
      project: { id: string; state: string };
      parts: Array<{ partNumber: number; projectId: string }>;
      snapshots: Array<Record<string, unknown>>;
      print_runs: Array<{ id: number; started_at: string; project_id: string }>;
    } | null;
  };

  const initial = await asStaff<CacheRow>(
    db,
    `select project_id, version, project_data from public.read_active_project_cache('{}'::jsonb)`,
  );

  // Projects 2976..3000 are active (15 IN_PRODUCTION + 10 QUOTE = 25).
  assert.equal(initial.rows.length, 25);
  const sample = initial.rows.find((row) => row.project_id === 'P2990');
  assert.ok(sample?.project_data);
  assert.equal(sample.project_data.parts.length, 2);
  assert.deepEqual(
    sample.project_data.parts.map((p) => p.partNumber),
    [1, 2],
  );
  assert.equal(sample.project_data.snapshots.length, 2);
  assert.deepEqual(
    Object.keys(sample.project_data.snapshots[0]).sort(),
    ['currency', 'generated_at', 'line_summary', 'project_id', 'snapshot_version', 'status', 'total_cost'],
  );
  assert.equal(sample.project_data.print_runs.length, 4);
  assert.ok(sample.project_data.print_runs[0].started_at >= sample.project_data.print_runs[1].started_at);

  const knownVersions = Object.fromEntries(initial.rows.map((row) => [row.project_id, row.version]));
  const unchanged = await asStaff<CacheRow>(
    db,
    `select project_id, version, project_data from public.read_active_project_cache($1::jsonb)`,
    [JSON.stringify(knownVersions)],
  );
  assert.equal(unchanged.rows.length, 25);
  assert.ok(unchanged.rows.every((row) => row.project_data === null));

  // Verify empty active set edge case inside a rolled-back transaction.
  await db.transaction(async (tx) => {
    await tx.exec(`
      select set_config('app.transition_rpc', 'on', true);
      update public.projects set state = 'CLOSED'
      where state not in ('CLOSED', 'CANCELLED', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED');
    `);
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: STAFF_ACCOUNT.id, email: STAFF_ACCOUNT.email, role: 'authenticated' }),
    ]);
    const empty = await tx.query(`select * from public.read_active_project_cache('{}'::jsonb)`);
    assert.equal(empty.rows.length, 0);
    await tx.rollback();
  });
});

test('global_queue_parts preserves security_invoker, returns latest print run per open part, and uses indexed lookups', async () => {
  const viewOpts = await db.query<{ reloptions: string[] | null }>(`
    select c.reloptions
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'global_queue_parts'
  `);
  assert.ok(
    viewOpts.rows[0]?.reloptions?.includes('security_invoker=true'),
    'Expected global_queue_parts to preserve security_invoker = true',
  );

  const plan = await db.query<{ 'QUERY PLAN': string }>(`
    explain (analyze, buffers)
    select * from public.global_queue_parts
    order by priority_number asc, project_created_at asc, part_number asc
  `);
  const planText = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
  assert.match(planText, /idx_parts_open_queue_status/);
  assert.match(planText, /idx_print_runs_part_id/);
  assert.doesNotMatch(planText, /Seq Scan on parts/);
  assert.doesNotMatch(planText, /Unique/);

  const queue = await db.query<{
    project_id: string;
    part_number: number;
    latest_machine_name: string | null;
    latest_outcome: string | null;
  }>(`select project_id, part_number, latest_machine_name, latest_outcome from public.get_global_queue()`);
  // 25 active projects * 2 parts = 50 open queue parts.
  assert.equal(queue.rows.length, 50);
  assert.ok(queue.rows.every((row) => row.latest_machine_name === 'Bambu-2' && row.latest_outcome === 'PRINTED'));
});

test('simultaneous print runs use the most recently inserted run', async () => {
  const { rows: [run] } = await db.query(`
    insert into public.print_runs (part_id, project_id, machine_name, started_by, started_at)
    select part_id, project_id, 'Replacement', 'Fixture', latest_started_at
    from public.global_queue_parts limit 1 returning id, part_id
  `);
  const latest = await db.query('select latest_run_id from public.global_queue_parts where part_id = $1', [run.part_id]);
  assert.equal(latest.rows[0].latest_run_id, run.id);
});
