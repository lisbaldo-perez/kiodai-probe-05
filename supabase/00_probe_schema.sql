-- Fase 0.5: Esquema mínimo desechable para prueba de conectividad, RLS y Storage sin VPN en VE
-- Cumple SPEC.md § 5.2 y supabase-postgres-best-practices.
-- Al cerrar Fase 0.5, ejecutar 99_cleanup_probe.sql antes de iniciar Fase 1B.

create table if not exists public.probe_entries (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  payload text not null,
  photo_path text,
  created_at timestamptz not null default now()
);

create index if not exists idx_probe_entries_user_created
  on public.probe_entries (user_id, created_at desc);

alter table public.probe_entries enable row level security;

revoke all on table public.probe_entries from anon, authenticated;
grant select, insert, update, delete on table public.probe_entries to authenticated;
grant all on table public.probe_entries to service_role;

drop policy if exists "probe_entries_select_own" on public.probe_entries;
create policy "probe_entries_select_own"
  on public.probe_entries
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "probe_entries_insert_own" on public.probe_entries;
create policy "probe_entries_insert_own"
  on public.probe_entries
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "probe_entries_update_own" on public.probe_entries;
create policy "probe_entries_update_own"
  on public.probe_entries
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "probe_entries_delete_own" on public.probe_entries;
create policy "probe_entries_delete_own"
  on public.probe_entries
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Bucket privado para prueba de foto 280x280 WebP (~20 KB)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('probe-photos', 'probe-photos', false, 524288, array['image/webp', 'image/jpeg'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "probe_photos_select_own" on storage.objects;
create policy "probe_photos_select_own"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'probe-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "probe_photos_insert_own" on storage.objects;
create policy "probe_photos_insert_own"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'probe-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "probe_photos_update_own" on storage.objects;
create policy "probe_photos_update_own"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'probe-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'probe-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "probe_photos_delete_own" on storage.objects;
create policy "probe_photos_delete_own"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'probe-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
