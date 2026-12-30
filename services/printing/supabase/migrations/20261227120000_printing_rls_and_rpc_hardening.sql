-- Harden Printing/HexForge authorization, RPC execution, storage policies, and OAuth return paths.
-- Rollout note: apply to the Printing Supabase project before or alongside frontend deploys.
-- Existing active staff rows in public.profiles keep full access; pending users can still
-- activate their own profile once on first login; service_role keeps bookings-collection RPC access;
-- anon keeps public tracking via get_public_project_status(text) and public thumbnail/email-asset reads.

create or replace function public.check_printing_staff_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where auth.uid() is not null
      and lower(btrim(p.email)) = lower(btrim(coalesce(auth.jwt() ->> 'email', '')))
      and p.status = 'active'
      and (p.id is null or p.id = auth.uid())
  );
$$;
revoke all on function public.check_printing_staff_access() from public;
grant execute on function public.check_printing_staff_access() to anon, authenticated, service_role;

create or replace function public.is_printing_staff_or_service_role()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (
      coalesce(nullif(current_setting('role', true), ''), 'none') not in ('anon', 'authenticated')
      and coalesce(auth.jwt() ->> 'role', '') not in ('anon', 'authenticated')
    )
    or public.check_printing_staff_access();
$$;
revoke all on function public.is_printing_staff_or_service_role() from public;
grant execute on function public.is_printing_staff_or_service_role() to anon, authenticated, service_role;

-- Reject unauthorized direct writes explicitly instead of letting RLS filter them to 0 rows.
create or replace function public.require_printing_staff_access()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') and not public.check_printing_staff_access() then
    raise exception 'Active HexForge staff access is required.' using errcode = '42501';
  end if;
  return null;
end;
$$;
revoke all on function public.require_printing_staff_access() from public;

-- Allow first-time pending -> active profile activation and avatar/name sync, while blocking
-- email mutation, identity rebinding to another user, or arbitrary status changes.
create or replace function public.protect_printing_profile_access()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if lower(btrim(new.email)) is distinct from lower(btrim(old.email))
      or (new.id is distinct from old.id and (old.id is not null or new.id is distinct from auth.uid()))
      or (new.status is distinct from old.status and not (old.status = 'pending' and new.status = 'active'))
    then
      raise exception 'Profile identity and access status cannot be changed.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_printing_profile_access() from public;

drop trigger if exists protect_printing_profile_access on public.profiles;
create trigger protect_printing_profile_access
before update on public.profiles
for each row
execute function public.protect_printing_profile_access();

-- Revoke anon privileges and TRUNCATE (which bypasses RLS) across all staff tables,
-- and AND a restrictive active-staff policy onto every staff table.
revoke all on table public.profiles from anon;
revoke truncate on table public.profiles from anon, authenticated;

-- Audit events and print runs are maintained exclusively by workflow RPCs.
drop policy if exists audit_events_insert_authenticated on public.audit_events;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'projects',
    'parts',
    'config',
    'vendors',
    'audit_events',
    'print_runs',
    'project_cost_snapshots',
    'project_gmail_messages',
    'project_gmail_attachments',
    'gmail_hidden_threads'
  ]
  loop
    execute format('drop policy if exists "Require active staff profile" on public.%I', table_name);
    execute format(
      'create policy "Require active staff profile" on public.%I as restrictive for all to public
       using ((select public.check_printing_staff_access()))
       with check ((select public.check_printing_staff_access()))',
      table_name
    );
    execute format('drop trigger if exists require_printing_staff_access on public.%I', table_name);
    execute format(
      'create trigger require_printing_staff_access before insert or update or delete on public.%I
       for each statement execute function public.require_printing_staff_access()',
      table_name
    );
    execute format('revoke all on table public.%I from anon', table_name);
    execute format('revoke truncate on table public.%I from anon, authenticated', table_name);
  end loop;
end;
$$;

-- Prevent global_queue_parts view from bypassing underlying table RLS.
alter view public.global_queue_parts set (security_invoker = true);

-- Revoke public/anon/authenticated direct execution on internal SECURITY DEFINER helpers.
revoke all on function public.append_audit_event(
  text,
  text,
  text,
  uuid,
  public.project_state,
  public.project_state,
  public.part_status,
  public.part_status,
  text,
  text,
  jsonb
) from public, anon, authenticated;
grant execute on function public.append_audit_event(
  text,
  text,
  text,
  uuid,
  public.project_state,
  public.project_state,
  public.part_status,
  public.part_status,
  text,
  text,
  jsonb
) to service_role;

revoke all on function public.supersede_project_quote_snapshots(text, text, text) from public, anon, authenticated;
grant execute on function public.supersede_project_quote_snapshots(text, text, text) to service_role;

revoke all on function public.issue_project_quote_snapshot(text, text) from public, anon, authenticated;
grant execute on function public.issue_project_quote_snapshot(text, text) to service_role;

-- Enforce active-staff / service_role authorization inside SECURITY DEFINER workflow RPCs.
create or replace function public.get_global_queue()
returns table (
  project_id text,
  priority_number integer,
  project_created_at timestamptz,
  student_name text,
  student_number text,
  project_state public.project_state,
  part_id uuid,
  part_number integer,
  part_name text,
  part_status public.part_status,
  part_printer_name text,
  queue_bucket text,
  latest_run_id bigint,
  latest_machine_id text,
  latest_machine_name text,
  latest_started_by text,
  latest_started_at timestamptz,
  latest_ended_by text,
  latest_finished_at timestamptz,
  latest_failed_at timestamptz,
  latest_failure_reason text,
  latest_outcome text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    gq.project_id,
    gq.priority_number,
    gq.project_created_at,
    gq.student_name,
    gq.student_number,
    gq.project_state,
    gq.part_id,
    gq.part_number,
    gq.part_name,
    gq.part_status,
    gq.part_printer_name,
    gq.queue_bucket,
    gq.latest_run_id,
    gq.latest_machine_id,
    gq.latest_machine_name,
    gq.latest_started_by,
    gq.latest_started_at,
    gq.latest_ended_by,
    gq.latest_finished_at,
    gq.latest_failed_at,
    gq.latest_failure_reason,
    gq.latest_outcome
  from public.global_queue_parts gq
  where public.is_printing_staff_or_service_role()
  order by gq.priority_number asc, gq.project_created_at asc, gq.part_number asc;
$$;
revoke all on function public.get_global_queue() from public, anon;
grant execute on function public.get_global_queue() to authenticated, service_role;

create or replace function public.transition_project_state(
  p_project_id text,
  p_action text,
  p_technician_name text,
  p_reason text default null,
  p_override_note text default null,
  p_print_label text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_project public.projects%rowtype;
  v_from_state public.project_state;
  v_to_state public.project_state;
  v_action text;
  v_errors text[] := array[]::text[];
  v_warnings text[] := array[]::text[];
  v_total_parts integer := 0;
  v_review_ready_parts integer := 0;
  v_collection_ready_parts integer := 0;
  v_collected_parts integer := 0;
  v_payment_ok boolean := false;
  v_effective_label text;
  v_effective_override_note text;
  v_parts_promoted_to_ready integer := 0;
  v_quote_snapshot jsonb := null;
  v_superseded_snapshots integer := 0;
begin
  if not public.is_printing_staff_or_service_role() then
    raise exception 'Active HexForge staff access is required.' using errcode = '42501';
  end if;

  if nullif(trim(coalesce(p_technician_name, '')), '') is null then
    return jsonb_build_object(
      'ok', false,
      'errors', jsonb_build_array('Technician name is required.')
    );
  end if;

  select *
  into v_project
  from public.projects
  where id = upper(trim(p_project_id))
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'errors', jsonb_build_array('Project not found.')
    );
  end if;

  v_from_state := v_project.state;
  v_action := upper(trim(p_action));

  select
    count(*)::integer,
    count(*) filter (where "printStatus" in ('VERIFIED', 'READY', 'PRINTING', 'PRINTED', 'POST_PROCESSING', 'COLLECTED'))::integer,
    count(*) filter (where "printStatus" in ('PRINTED', 'POST_PROCESSING', 'COLLECTED'))::integer,
    count(*) filter (where "printStatus" = 'COLLECTED')::integer
  into
    v_total_parts,
    v_review_ready_parts,
    v_collection_ready_parts,
    v_collected_parts
  from public.parts
  where "projectId" = v_project.id;

  v_effective_override_note := coalesce(
    nullif(trim(coalesce(p_override_note, '')), ''),
    nullif(trim(coalesce(v_project."paymentOverrideNote", '')), '')
  );

  v_payment_ok := public.payment_gate_satisfied(
    v_project."needsPayment",
    v_project."receiptNumber",
    v_project."moduleOrLecturerPays",
    v_effective_override_note
  );

  if v_action = 'BEGIN_REVIEW' then
    if v_from_state not in ('INTAKE', 'REVIEW') then
      v_warnings := array_append(v_warnings, format('BEGIN_REVIEW from %s: allowing override by policy.', v_from_state));
    end if;
    v_to_state := 'REVIEW';

  elsif v_action = 'COMPLETE_REVIEW' then
    if v_from_state not in ('INTAKE', 'REVIEW') then
      v_warnings := array_append(v_warnings, format('COMPLETE_REVIEW from %s: allowing direct quote progression by policy.', v_from_state));
    end if;
    if v_total_parts = 0 then
      v_errors := array_append(v_errors, 'Add at least one part before completing review.');
    end if;
    if v_review_ready_parts <> v_total_parts then
      v_warnings := array_append(v_warnings, 'Not all parts are verified/ready. Proceeding by override policy.');
    end if;
    if array_length(v_errors, 1) is null then
      v_to_state := 'QUOTE';
    end if;

  elsif v_action = 'ISSUE_QUOTE' then
    if v_from_state not in ('QUOTE', 'AWAITING_PAYMENT', 'READY_FOR_PRINTING') then
      v_warnings := array_append(v_warnings, format('ISSUE_QUOTE from %s: allowing re-quote from any stage by policy.', v_from_state));
    end if;
    if v_total_parts = 0 then
      v_errors := array_append(v_errors, 'Cannot issue quote without parts.');
    end if;
    if v_review_ready_parts <> v_total_parts then
      v_warnings := array_append(v_warnings, 'Not all parts are verified/ready. Issuing quote anyway by override policy.');
    end if;
    if array_length(v_errors, 1) is null then
      if v_payment_ok then
        v_to_state := 'QUOTE';
      else
        v_to_state := 'AWAITING_PAYMENT';
      end if;
    end if;

  elsif v_action = 'MOVE_TO_PRINTING' then
    if v_from_state not in ('QUOTE', 'AWAITING_PAYMENT', 'READY_FOR_PRINTING', 'IN_PRODUCTION') then
      v_warnings := array_append(v_warnings, format('MOVE_TO_PRINTING from %s: allowing override by policy.', v_from_state));
    end if;
    if v_total_parts = 0 then
      v_errors := array_append(v_errors, 'Cannot start production without parts.');
    end if;
    if not v_payment_ok then
      v_errors := array_append(v_errors, 'Payment gate not satisfied. Add receipt, mark module/lecturer-paid, or provide an override note.');
    end if;
    if array_length(v_errors, 1) is null then
      if v_review_ready_parts <> v_total_parts then
        v_warnings := array_append(v_warnings, 'Not all parts are verified/ready. Proceeding to production by override policy.');
      end if;
      v_to_state := 'IN_PRODUCTION';
    end if;

  elsif v_action = 'MARK_READY_FOR_COLLECTION' then
    if v_from_state not in ('IN_PRODUCTION', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED') then
      v_warnings := array_append(v_warnings, format('MARK_READY_FOR_COLLECTION from %s: allowing override by policy.', v_from_state));
    end if;
    if v_total_parts = 0 then
      v_errors := array_append(v_errors, 'Cannot mark project ready for collection without parts.');
    end if;
    if array_length(v_errors, 1) is null then
      if v_collection_ready_parts <> v_total_parts then
        v_warnings := array_append(v_warnings, 'Not all parts are printed/post-processed/collected. Collection readiness forced by override policy.');
      end if;

      if v_collected_parts > 0 and v_collected_parts < v_total_parts then
        v_to_state := 'PARTIALLY_COLLECTED';
      elsif v_collected_parts = v_total_parts then
        v_to_state := 'CLOSED';
      else
        v_to_state := 'READY_FOR_COLLECTION';
      end if;
    end if;

  elsif v_action = 'CLOSE_PROJECT' then
    if v_total_parts = 0 then
      v_errors := array_append(v_errors, 'Cannot close an empty project.');
    end if;
    if v_collected_parts <> v_total_parts then
      v_warnings := array_append(v_warnings, 'Closing without all parts collected by override policy.');
    end if;
    if array_length(v_errors, 1) is null then
      v_to_state := 'CLOSED';
    end if;

  elsif v_action = 'CANCEL_PROJECT' then
    if v_project.state = 'CLOSED' then
      v_warnings := array_append(v_warnings, 'Cancelling a previously closed project by override policy.');
    end if;
    v_to_state := 'CANCELLED';

  elsif v_action = 'REOPEN_REVIEW' then
    if v_from_state not in ('QUOTE', 'AWAITING_PAYMENT', 'READY_FOR_PRINTING', 'IN_PRODUCTION', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED') then
      v_warnings := array_append(v_warnings, format('REOPEN_REVIEW from %s: allowing override by policy.', v_from_state));
    end if;
    if nullif(trim(coalesce(p_reason, '')), '') is null then
      v_warnings := array_append(v_warnings, 'Reopening review without a reason. Reason is recommended.');
    end if;
    v_to_state := 'REVIEW';

  else
    v_errors := array_append(v_errors, format('Unsupported action: %s', p_action));
  end if;

  if array_length(v_errors, 1) is not null then
    return jsonb_build_object(
      'ok', false,
      'action', v_action,
      'current_state', v_from_state,
      'errors', to_jsonb(v_errors),
      'warnings', to_jsonb(v_warnings)
    );
  end if;

  v_effective_label := nullif(trim(coalesce(p_print_label, '')), '');

  perform set_config('app.transition_rpc', 'on', true);

  update public.projects
  set
    state = v_to_state,
    "printLabel" = case
      when v_effective_label is not null then v_effective_label
      else "printLabel"
    end,
    "paymentOverrideNote" = case
      when nullif(trim(coalesce(p_override_note, '')), '') is not null then nullif(trim(coalesce(p_override_note, '')), '')
      else "paymentOverrideNote"
    end
  where id = v_project.id
  returning * into v_project;

  if v_action = 'MOVE_TO_PRINTING' then
    with promoted as (
      update public.parts
      set "printStatus" = 'READY'
      where "projectId" = v_project.id
        and "printStatus" = 'VERIFIED'
      returning id
    )
    select count(*)::integer into v_parts_promoted_to_ready from promoted;
  end if;

  if v_action = 'ISSUE_QUOTE' then
    v_quote_snapshot := public.issue_project_quote_snapshot(v_project.id, trim(p_technician_name));
  elsif v_action = 'REOPEN_REVIEW' then
    v_superseded_snapshots := public.supersede_project_quote_snapshots(
      p_project_id => v_project.id,
      p_technician_name => trim(p_technician_name),
      p_reason => nullif(trim(coalesce(p_reason, '')), '')
    );
  end if;

  perform public.append_audit_event(
    p_action_type => v_action,
    p_technician_name => trim(p_technician_name),
    p_project_id => v_project.id,
    p_part_id => null,
    p_from_project_state => v_from_state,
    p_to_project_state => v_to_state,
    p_from_part_status => null,
    p_to_part_status => null,
    p_reason => nullif(trim(coalesce(p_reason, '')), ''),
    p_override_note => nullif(trim(coalesce(p_override_note, '')), ''),
    p_payload => jsonb_build_object(
      'total_parts', v_total_parts,
      'payment_gate_passed', v_payment_ok,
      'print_label', coalesce(v_effective_label, v_project."printLabel"),
      'parts_promoted_to_ready', v_parts_promoted_to_ready,
      'module_or_lecturer_pays', coalesce(v_project."moduleOrLecturerPays", false),
      'payment_override_on_project', nullif(trim(coalesce(v_project."paymentOverrideNote", '')), '') is not null,
      'quote_snapshot', v_quote_snapshot,
      'superseded_snapshots', v_superseded_snapshots,
      'warnings', to_jsonb(v_warnings)
    )
  );

  return jsonb_build_object(
    'ok', true,
    'action', v_action,
    'from_state', v_from_state,
    'to_state', v_to_state,
    'project_id', v_project.id,
    'quote_snapshot', v_quote_snapshot,
    'warnings', to_jsonb(v_warnings)
  );
end;
$$;
revoke all on function public.transition_project_state(text, text, text, text, text, text) from public, anon;
grant execute on function public.transition_project_state(text, text, text, text, text, text) to authenticated, service_role;

create or replace function public.transition_part_status(
  p_project_id text,
  p_part_id uuid,
  p_action text,
  p_technician_name text,
  p_machine_name text default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_project public.projects%rowtype;
  v_part public.parts%rowtype;
  v_action text;
  v_errors text[] := array[]::text[];
  v_warnings text[] := array[]::text[];
  v_from_status public.part_status;
  v_to_status public.part_status;
  v_total_parts integer := 0;
  v_collected_parts integer := 0;
  v_collection_ready_parts integer := 0;
  v_project_from_state public.project_state;
  v_project_to_state public.project_state;
  v_tech text;
  v_machine text;
  v_active_run_id bigint;
  v_failure_reason text;
  v_previous_collection jsonb;
begin
  if not public.is_printing_staff_or_service_role() then
    raise exception 'Active HexForge staff access is required.' using errcode = '42501';
  end if;

  v_tech := nullif(trim(coalesce(p_technician_name, '')), '');
  v_machine := nullif(trim(coalesce(p_machine_name, '')), '');
  v_failure_reason := nullif(trim(coalesce(p_reason, '')), '');

  select *
  into v_project
  from public.projects
  where id = upper(trim(p_project_id))
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'errors', jsonb_build_array('Project not found.')
    );
  end if;

  select *
  into v_part
  from public.parts
  where id = p_part_id
    and "projectId" = v_project.id
  for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'errors', jsonb_build_array('Part not found for this project.')
    );
  end if;

  v_action := upper(trim(p_action));
  v_from_status := v_part."printStatus";
  v_project_from_state := v_project.state;

  if v_action in ('VERIFY_PART', 'MARK_PART_READY', 'START_PRINT', 'FINISH_PRINT', 'FAIL_PRINT', 'COLLECT_PART', 'RETURN_FOR_REPRINT')
     and v_tech is null then
    v_errors := array_append(v_errors, 'Technician name is required.');
  end if;

  if v_action = 'START_PRINT' then
    select id
    into v_active_run_id
    from public.print_runs
    where part_id = v_part.id
      and finished_at is null
      and failed_at is null
    order by started_at desc
    limit 1
    for update;

    if found then
      if v_from_status = 'PRINTING' then
        v_errors := array_append(v_errors, 'This part already has an active print run.');
      else
        v_warnings := array_append(v_warnings, 'Closed a stale active print run before starting a new run.');
      end if;
    end if;
  end if;

  if v_action in ('FINISH_PRINT', 'FAIL_PRINT', 'REQUEUE_PART') then
    select id
    into v_active_run_id
    from public.print_runs
    where part_id = v_part.id
      and finished_at is null
      and failed_at is null
    order by started_at desc
    limit 1
    for update;

    if v_action in ('FINISH_PRINT', 'FAIL_PRINT') and not found then
      v_errors := array_append(v_errors, 'No active print run found for this part.');
    end if;
  end if;

  if v_action = 'VERIFY_PART' then
    if v_from_status not in ('DRAFT', 'VERIFIED', 'READY') then
      v_errors := array_append(v_errors, format('Cannot verify part from status %s.', v_from_status));
    else
      v_to_status := 'VERIFIED';
    end if;

  elsif v_action = 'UNVERIFY_PART' then
    if v_from_status not in ('VERIFIED', 'READY') then
      v_errors := array_append(v_errors, format('Cannot unverify part from status %s.', v_from_status));
    else
      v_to_status := 'DRAFT';
    end if;

  elsif v_action = 'MARK_PART_READY' then
    if v_from_status not in ('VERIFIED', 'FAILED', 'DRAFT') then
      v_errors := array_append(v_errors, format('Cannot mark part ready from status %s.', v_from_status));
    else
      if v_from_status = 'DRAFT' and nullif(trim(coalesce(v_part."checkedBy", '')), '') is null and v_tech is null then
        v_errors := array_append(v_errors, 'Draft parts need verification before they can be marked ready.');
      else
        v_to_status := 'READY';
      end if;
    end if;

  elsif v_action = 'START_PRINT' then
    if v_machine is null then
      v_errors := array_append(v_errors, 'Machine/printer name is required to start a print.');
    end if;
    if v_project.state not in ('READY_FOR_PRINTING', 'IN_PRODUCTION') then
      v_errors := array_append(v_errors, format('Project must be READY_FOR_PRINTING or IN_PRODUCTION to start a print (current: %s).', v_project.state));
    end if;
    if v_from_status not in ('READY', 'VERIFIED', 'FAILED') then
      v_errors := array_append(v_errors, format('Cannot start print from status %s.', v_from_status));
    else
      v_to_status := 'PRINTING';
    end if;

  elsif v_action = 'FINISH_PRINT' then
    if v_from_status <> 'PRINTING' then
      v_errors := array_append(v_errors, format('Cannot finish print from status %s.', v_from_status));
    else
      v_to_status := 'PRINTED';
    end if;

  elsif v_action = 'FAIL_PRINT' then
    if v_from_status <> 'PRINTING' then
      v_errors := array_append(v_errors, format('Cannot fail print from status %s.', v_from_status));
    else
      if v_failure_reason is null then
        v_errors := array_append(v_errors, 'Failure reason is required to fail a print.');
      end if;
      v_to_status := 'FAILED';
    end if;

  elsif v_action = 'SEND_TO_POST_PROCESSING' then
    if v_from_status <> 'PRINTED' then
      v_errors := array_append(v_errors, format('Cannot send to post-processing from status %s.', v_from_status));
    else
      v_to_status := 'POST_PROCESSING';
    end if;

  elsif v_action = 'MARK_PRINTED_READY' then
    if v_from_status <> 'POST_PROCESSING' then
      v_errors := array_append(v_errors, format('Cannot mark printed-ready from status %s.', v_from_status));
    else
      v_to_status := 'PRINTED';
    end if;

  elsif v_action = 'COLLECT_PART' then
    if v_from_status not in ('PRINTED', 'POST_PROCESSING') then
      v_errors := array_append(v_errors, format('Cannot collect part from status %s.', v_from_status));
    else
      if coalesce(v_project."needsPayment", true) = true
         and nullif(trim(coalesce(v_project."receiptNumber", '')), '') is null then
        v_errors := array_append(v_errors, 'Receipt number is required before collection when payment is required.');
      end if;
      v_to_status := 'COLLECTED';
    end if;

  elsif v_action = 'RETURN_FOR_REPRINT' then
    if v_project.state not in ('READY_FOR_PRINTING', 'IN_PRODUCTION', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED', 'CLOSED') then
      v_errors := array_append(v_errors, format('Cannot return a part for reprint while project is %s.', v_project.state));
    end if;
    if v_from_status not in ('PRINTED', 'POST_PROCESSING', 'COLLECTED') then
      v_errors := array_append(v_errors, format('Cannot return part for reprint from status %s.', v_from_status));
    else
      v_to_status := 'READY';
      v_previous_collection := jsonb_build_object(
        'collected_by', v_part."collectedBy",
        'collected_by_student_number', v_part."collectedByStudentNumber",
        'collected_at', v_part."collectedAt"
      );
    end if;

  elsif v_action = 'REQUEUE_PART' then
    if v_from_status not in ('FAILED', 'PRINTED', 'POST_PROCESSING', 'PRINTING', 'READY', 'VERIFIED') then
      v_errors := array_append(v_errors, format('Cannot requeue part from status %s.', v_from_status));
    else
      v_to_status := 'READY';
    end if;

  else
    v_errors := array_append(v_errors, format('Unsupported action: %s', p_action));
  end if;

  if array_length(v_errors, 1) is not null then
    return jsonb_build_object(
      'ok', false,
      'action', v_action,
      'current_status', v_from_status,
      'errors', to_jsonb(v_errors)
    );
  end if;

  perform set_config('app.transition_rpc', 'on', true);

  update public.parts
  set
    "printStatus" = v_to_status,
    "checkedBy" = case
      when v_action = 'VERIFY_PART' then v_tech
      when v_action = 'UNVERIFY_PART' then null
      else "checkedBy"
    end,
    "printerName" = case
      when v_action = 'START_PRINT' then v_machine
      when v_action in ('REQUEUE_PART', 'RETURN_FOR_REPRINT') then null
      else "printerName"
    end,
    "startedBy" = case
      when v_action = 'START_PRINT' then v_tech
      when v_action in ('REQUEUE_PART', 'RETURN_FOR_REPRINT') then null
      else "startedBy"
    end,
    "removedBy" = case
      when v_action = 'RETURN_FOR_REPRINT' then null
      when v_action in ('FINISH_PRINT', 'FAIL_PRINT', 'REQUEUE_PART') then v_tech
      else "removedBy"
    end,
    "collectedBy" = case
      when v_action = 'COLLECT_PART' then v_tech
      when v_action = 'RETURN_FOR_REPRINT' then null
      else "collectedBy"
    end,
    "collectedByStudentNumber" = case
      when v_action = 'RETURN_FOR_REPRINT' then null
      else "collectedByStudentNumber"
    end,
    "collectedAt" = case
      when v_action = 'RETURN_FOR_REPRINT' then null
      else "collectedAt"
    end
  where id = v_part.id
  returning * into v_part;

  if v_action = 'START_PRINT' then
    if v_active_run_id is not null and v_from_status <> 'PRINTING' then
      update public.print_runs
      set
        failed_at = timezone('utc'::text, now()),
        ended_by = v_tech,
        failure_reason = coalesce(failure_reason, 'Automatically closed stale active print run before restart.'),
        outcome = 'FAILED'
      where id = v_active_run_id;
    end if;

    insert into public.print_runs (
      part_id,
      project_id,
      machine_name,
      started_by
    )
    values (
      v_part.id,
      v_project.id,
      v_machine,
      v_tech
    )
    returning id into v_active_run_id;
  elsif v_action = 'FINISH_PRINT' then
    update public.print_runs
    set
      finished_at = timezone('utc'::text, now()),
      ended_by = v_tech,
      outcome = 'PRINTED'
    where id = v_active_run_id;
  elsif v_action = 'FAIL_PRINT' then
    update public.print_runs
    set
      failed_at = timezone('utc'::text, now()),
      ended_by = v_tech,
      failure_reason = v_failure_reason,
      outcome = 'FAILED'
    where id = v_active_run_id;
  elsif v_action = 'REQUEUE_PART' and v_active_run_id is not null then
    update public.print_runs
    set
      failed_at = timezone('utc'::text, now()),
      ended_by = coalesce(v_tech, ended_by),
      failure_reason = coalesce(v_failure_reason, failure_reason, 'Requeued before completion.'),
      outcome = 'FAILED'
    where id = v_active_run_id;
  end if;

  perform public.append_audit_event(
    p_action_type => v_action,
    p_technician_name => coalesce(v_tech, 'Unknown Technician'),
    p_project_id => v_project.id,
    p_part_id => v_part.id,
    p_from_project_state => null,
    p_to_project_state => null,
    p_from_part_status => v_from_status,
    p_to_part_status => v_to_status,
    p_reason => nullif(trim(coalesce(p_reason, '')), ''),
    p_override_note => null,
    p_payload => jsonb_build_object(
      'machine_name', v_machine,
      'project_state', v_project.state,
      'print_run_id', v_active_run_id,
      'previous_collection', v_previous_collection
    )
  );

  if v_action = 'START_PRINT' and v_project.state <> 'IN_PRODUCTION' then
    v_project_to_state := 'IN_PRODUCTION';
    perform set_config('app.transition_rpc', 'on', true);
    update public.projects
    set state = v_project_to_state
    where id = v_project.id
    returning * into v_project;

    perform public.append_audit_event(
      p_action_type => 'AUTO_PROJECT_STATE_FROM_PART_START',
      p_technician_name => coalesce(v_tech, 'Unknown Technician'),
      p_project_id => v_project.id,
      p_part_id => v_part.id,
      p_from_project_state => v_project_from_state,
      p_to_project_state => v_project_to_state,
      p_from_part_status => null,
      p_to_part_status => null,
      p_reason => null,
      p_override_note => null,
      p_payload => '{}'::jsonb
    );

    v_project_from_state := v_project_to_state;
  end if;

  select
    count(*)::integer,
    count(*) filter (where "printStatus" = 'COLLECTED')::integer,
    count(*) filter (where "printStatus" in ('PRINTED', 'POST_PROCESSING', 'COLLECTED'))::integer
  into
    v_total_parts,
    v_collected_parts,
    v_collection_ready_parts
  from public.parts
  where "projectId" = v_project.id;

  v_project_to_state := v_project.state;

  if v_action = 'RETURN_FOR_REPRINT' then
    v_project_to_state := 'IN_PRODUCTION';
  elsif v_total_parts > 0 and v_collected_parts = v_total_parts then
    v_project_to_state := 'CLOSED';
  elsif v_project.state in ('READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED')
        and v_collection_ready_parts < v_total_parts then
    v_project_to_state := 'IN_PRODUCTION';
  elsif v_collected_parts > 0 and v_collected_parts < v_total_parts
        and v_collection_ready_parts = v_total_parts
        and (v_action = 'COLLECT_PART' or v_project.state in ('READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED')) then
    v_project_to_state := 'PARTIALLY_COLLECTED';
  end if;

  if v_project_to_state is distinct from v_project.state
     or (v_action = 'RETURN_FOR_REPRINT' and v_project.archived) then
    v_project_from_state := v_project.state;
    perform set_config('app.transition_rpc', 'on', true);
    update public.projects
    set state = v_project_to_state,
        archived = case when v_action = 'RETURN_FOR_REPRINT' then false else archived end
    where id = v_project.id
    returning * into v_project;

    perform public.append_audit_event(
      p_action_type => 'AUTO_PROJECT_STATE_FROM_PART_STATUS',
      p_technician_name => coalesce(v_tech, 'Unknown Technician'),
      p_project_id => v_project.id,
      p_part_id => v_part.id,
      p_from_project_state => v_project_from_state,
      p_to_project_state => v_project_to_state,
      p_from_part_status => null,
      p_to_part_status => null,
      p_reason => null,
      p_override_note => null,
      p_payload => jsonb_build_object('triggering_part_status', v_to_status)
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'action', v_action,
    'from_status', v_from_status,
    'to_status', v_to_status,
    'part_id', v_part.id,
    'project_id', v_project.id,
    'project_state', v_project.state,
    'warnings', to_jsonb(v_warnings)
  );
end;
$$;
revoke all on function public.transition_part_status(text, uuid, text, text, text, text) from public, anon;
grant execute on function public.transition_part_status(text, uuid, text, text, text, text) to authenticated, service_role;

create or replace function public.collect_project_parts(
  p_project_id text,
  p_part_ids uuid[],
  p_technician_name text,
  p_collected_by_student_number text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_project public.projects%rowtype;
  v_part public.parts%rowtype;
  v_part_ids uuid[];
  v_technician_name text;
  v_student_number text;
  v_requested_count integer := 0;
  v_total_parts integer := 0;
  v_collected_parts integer := 0;
  v_collection_ready_parts integer := 0;
  v_project_to_state public.project_state;
  v_project_from_state public.project_state;
  v_uncollectable_parts text[];
begin
  if not public.is_printing_staff_or_service_role() then
    raise exception 'Active HexForge staff access is required.' using errcode = '42501';
  end if;

  v_technician_name := nullif(trim(coalesce(p_technician_name, '')), '');
  v_student_number := nullif(trim(coalesce(p_collected_by_student_number, '')), '');

  if v_technician_name is null then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Technician name is required.'));
  end if;

  if v_student_number is null or v_student_number !~ '^\d{8}$' then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Enter the eight-digit student number of the person collecting.'));
  end if;

  if coalesce(cardinality(p_part_ids), 0) = 0 then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Select at least one part to collect.'));
  end if;

  select array_agg(distinct part_id order by part_id)
  into v_part_ids
  from unnest(p_part_ids) as requested(part_id);

  if cardinality(v_part_ids) <> cardinality(p_part_ids) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('A part was selected more than once.'));
  end if;

  select *
  into v_project
  from public.projects
  where id = upper(trim(p_project_id))
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Project not found.'));
  end if;

  if coalesce(v_project."needsPayment", true) = true
     and nullif(trim(coalesce(v_project."receiptNumber", '')), '') is null then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('Receipt number is required before collection when payment is required.'));
  end if;

  select count(*)::integer
  into v_requested_count
  from public.parts
  where "projectId" = v_project.id
    and id = any(v_part_ids);

  if v_requested_count <> cardinality(v_part_ids) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('One or more selected parts do not belong to this project.'));
  end if;

  perform 1
  from public.parts
  where "projectId" = v_project.id
    and id = any(v_part_ids)
  order by id
  for update;

  select array_agg(format('Part %s is %s.', "partNumber", "printStatus") order by "partNumber")
  into v_uncollectable_parts
  from public.parts
  where "projectId" = v_project.id
    and id = any(v_part_ids)
    and "printStatus" not in ('PRINTED', 'POST_PROCESSING');

  if coalesce(cardinality(v_uncollectable_parts), 0) > 0 then
    return jsonb_build_object('ok', false, 'errors', to_jsonb(v_uncollectable_parts));
  end if;

  perform set_config('app.transition_rpc', 'on', true);

  for v_part in
    select *
    from public.parts
    where "projectId" = v_project.id
      and id = any(v_part_ids)
    order by "partNumber", id
  loop
    update public.parts
    set
      "printStatus" = 'COLLECTED',
      "collectedBy" = v_technician_name,
      "collectedByStudentNumber" = v_student_number
    where id = v_part.id;

    perform public.append_audit_event(
      p_action_type => 'COLLECT_PART',
      p_technician_name => v_technician_name,
      p_project_id => v_project.id,
      p_part_id => v_part.id,
      p_from_project_state => null,
      p_to_project_state => null,
      p_from_part_status => v_part."printStatus",
      p_to_part_status => 'COLLECTED',
      p_reason => null,
      p_override_note => null,
      p_payload => jsonb_build_object('collected_by_student_number', v_student_number)
    );
  end loop;

  select
    count(*)::integer,
    count(*) filter (where "printStatus" = 'COLLECTED')::integer,
    count(*) filter (where "printStatus" in ('PRINTED', 'POST_PROCESSING', 'COLLECTED'))::integer
  into v_total_parts, v_collected_parts, v_collection_ready_parts
  from public.parts
  where "projectId" = v_project.id;

  v_project_to_state := v_project.state;
  if v_total_parts > 0 and v_collected_parts = v_total_parts then
    v_project_to_state := 'CLOSED';
  elsif v_collected_parts > 0 and v_collected_parts < v_total_parts then
    v_project_to_state := 'PARTIALLY_COLLECTED';
  elsif v_project.state = 'READY_FOR_COLLECTION' and v_collection_ready_parts < v_total_parts then
    v_project_to_state := 'IN_PRODUCTION';
  end if;

  if v_project_to_state is distinct from v_project.state then
    v_project_from_state := v_project.state;
    update public.projects
    set state = v_project_to_state
    where id = v_project.id
    returning * into v_project;

    perform public.append_audit_event(
      p_action_type => 'AUTO_PROJECT_STATE_FROM_PART_STATUS',
      p_technician_name => v_technician_name,
      p_project_id => v_project.id,
      p_part_id => null,
      p_from_project_state => v_project_from_state,
      p_to_project_state => v_project_to_state,
      p_from_part_status => null,
      p_to_part_status => null,
      p_reason => null,
      p_override_note => null,
      p_payload => jsonb_build_object('collected_part_ids', v_part_ids)
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'part_ids', to_jsonb(v_part_ids),
    'project_id', v_project.id,
    'project_state', v_project.state,
    'warnings', '[]'::jsonb
  );
end;
$$;
revoke all on function public.collect_project_parts(text, uuid[], text, text) from public, anon;
grant execute on function public.collect_project_parts(text, uuid[], text, text) to authenticated, service_role;

-- Harden storage write policies so only active HexForge staff can upload, update, or delete objects.
do $$
begin
  if to_regclass('storage.objects') is not null then
    drop policy if exists "Authenticated Upload Access" on storage.objects;
    drop policy if exists "Authenticated Update Access" on storage.objects;
    drop policy if exists "Authenticated Delete Access" on storage.objects;

    create policy "Authenticated Upload Access"
      on storage.objects for insert
      with check (lower(bucket_id) = 'thumbnails' and public.check_printing_staff_access());

    create policy "Authenticated Update Access"
      on storage.objects for update
      using (lower(bucket_id) = 'thumbnails' and public.check_printing_staff_access())
      with check (lower(bucket_id) = 'thumbnails' and public.check_printing_staff_access());

    create policy "Authenticated Delete Access"
      on storage.objects for delete
      using (lower(bucket_id) = 'thumbnails' and public.check_printing_staff_access());

    drop policy if exists "Email Assets Authenticated Upload" on storage.objects;
    drop policy if exists "Email Assets Authenticated Update" on storage.objects;
    drop policy if exists "Email Assets Authenticated Delete" on storage.objects;

    create policy "Email Assets Authenticated Upload"
      on storage.objects for insert
      with check (bucket_id = 'email-assets' and public.check_printing_staff_access());

    create policy "Email Assets Authenticated Update"
      on storage.objects for update
      using (bucket_id = 'email-assets' and public.check_printing_staff_access())
      with check (bucket_id = 'email-assets' and public.check_printing_staff_access());

    create policy "Email Assets Authenticated Delete"
      on storage.objects for delete
      using (bucket_id = 'email-assets' and public.check_printing_staff_access());
  end if;
end;
$$;

-- Check new OAuth states immediately. Pre-existing short-lived states must not block
-- the staff rollout. The callback also validates return paths before redirecting.
alter table public.gmail_oauth_states
  drop constraint if exists gmail_oauth_states_safe_return_path;
alter table public.gmail_oauth_states
  add constraint gmail_oauth_states_safe_return_path
  check (return_path !~ '^/[/\\]' and return_path !~ '[[:cntrl:]]') not valid;
