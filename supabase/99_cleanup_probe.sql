-- Limpieza total del esquema desechable de Fase 0.5 antes de iniciar Fase 1B
drop policy if exists "probe_photos_delete_own" on storage.objects;
drop policy if exists "probe_photos_update_own" on storage.objects;
drop policy if exists "probe_photos_insert_own" on storage.objects;
drop policy if exists "probe_photos_select_own" on storage.objects;

-- Nota: En Supabase Storage se recomienda vaciar el bucket desde Dashboard o Storage API
-- antes de borrar la fila de storage.buckets si contiene objetos.
delete from storage.objects where bucket_id = 'probe-photos';
delete from storage.buckets where id = 'probe-photos';

drop table if exists public.probe_entries cascade;
