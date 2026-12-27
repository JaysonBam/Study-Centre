-- HexForge embeds part statuses per dashboard project and fetches parts by project ID.
create index if not exists idx_parts_project_id on public.parts ("projectId");
