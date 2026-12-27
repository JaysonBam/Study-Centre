-- Speed up active dashboard/cache scans, Gmail inbox metadata reads, and hidden-thread link checks.
create index if not exists idx_projects_active_id
  on public.projects (id)
  where state not in ('CLOSED', 'CANCELLED', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED');

create index if not exists idx_projects_gmail_thread_account
  on public.projects ("gmailThreadId", lower(btrim("gmailAccountEmail")))
  where "gmailThreadId" is not null;

create index if not exists idx_projects_created_at
  on public.projects ("createdAt");
