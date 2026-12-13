-- Shared, private MAGMA API state for Vercel serverless instances.
-- The bearer token is encrypted by the application before it is stored here.
create table if not exists public.sambung_desa_magma_state (
  id integer primary key check (id = 1),
  revision bigint not null default 0 check (revision >= 0),
  state jsonb not null default '{"version":1,"token":null,"loginAt":null,"loginBlockedUntil":0,"dataAttempts":[],"dataBlockedUntil":0,"cache":null}'::jsonb
);

alter table public.sambung_desa_magma_state enable row level security;
revoke all on public.sambung_desa_magma_state from public, anon, authenticated;
grant select, update on public.sambung_desa_magma_state to service_role;

insert into public.sambung_desa_magma_state (id) values (1)
on conflict (id) do nothing;
