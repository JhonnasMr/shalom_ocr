-- ============================================================================
-- 1. Tabla: public.boletas_envios
-- ============================================================================
create extension if not exists pgcrypto;

create table if not exists public.boletas_envios (
  id uuid primary key default gen_random_uuid(),
  dni text not null check (dni ~ '^[0-9]{8}$'),
  nombre_principal text null,
  storage_path text not null,
  public_url text null,
  credibilidad integer null check (credibilidad is null or (credibilidad >= 0 and credibilidad <= 100)),
  created_at timestamptz not null default now()
);

-- Migración segura para tablas existentes creadas antes de agregar `credibilidad`
alter table public.boletas_envios
  add column if not exists credibilidad integer null
  check (credibilidad is null or (credibilidad >= 0 and credibilidad <= 100));

create index if not exists idx_boletas_envios_dni
  on public.boletas_envios (dni);

create index if not exists idx_boletas_envios_created_at
  on public.boletas_envios (created_at desc);

alter table public.boletas_envios enable row level security;

-- Políticas básicas para pruebas rápidas usando SUPABASE_ANON_KEY.
-- NOTA: Si en servidor configuras SUPABASE_SERVICE_ROLE_KEY, estas políticas
-- no son necesarias para el backend y puedes eliminarlas o restringirlas a `authenticated`.
drop policy if exists "boletas_envios_select_anon" on public.boletas_envios;
create policy "boletas_envios_select_anon"
  on public.boletas_envios
  for select
  to anon, authenticated
  using (true);

drop policy if exists "boletas_envios_insert_anon" on public.boletas_envios;
create policy "boletas_envios_insert_anon"
  on public.boletas_envios
  for insert
  to anon, authenticated
  with check (dni ~ '^[0-9]{8}$');

drop policy if exists "boletas_envios_update_anon" on public.boletas_envios;
create policy "boletas_envios_update_anon"
  on public.boletas_envios
  for update
  to anon, authenticated
  using (true)
  with check (dni ~ '^[0-9]{8}$');

-- ============================================================================
-- 2. Bucket de Storage: boletas
-- ============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'boletas',
  'boletas',
  true, -- Cambia a false si deseas que el bucket sea privado
  10485760, -- 10 MB
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Políticas básicas sobre storage.objects para el bucket `boletas`
drop policy if exists "boletas_storage_read" on storage.objects;
create policy "boletas_storage_read"
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'boletas');

drop policy if exists "boletas_storage_insert" on storage.objects;
create policy "boletas_storage_insert"
  on storage.objects
  for insert
  to anon, authenticated
  with check (bucket_id = 'boletas');

drop policy if exists "boletas_storage_update" on storage.objects;
create policy "boletas_storage_update"
  on storage.objects
  for update
  to anon, authenticated
  using (bucket_id = 'boletas')
  with check (bucket_id = 'boletas');

drop policy if exists "boletas_storage_delete" on storage.objects;
create policy "boletas_storage_delete"
  on storage.objects
  for delete
  to anon, authenticated
  using (bucket_id = 'boletas');
