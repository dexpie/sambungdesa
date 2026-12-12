create table if not exists public.sambung_desa_demo (
  id integer primary key check (id=1),
  revision integer not null default 0,
  epoch uuid not null default gen_random_uuid(),
  session_data jsonb
);
alter table public.sambung_desa_demo enable row level security;
revoke all on public.sambung_desa_demo from public, anon, authenticated;
grant select, update on public.sambung_desa_demo to service_role;
insert into public.sambung_desa_demo(id) values(1) on conflict do nothing;
