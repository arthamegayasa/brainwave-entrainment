create table auth.sessions (
  id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
  refresh_hash text unique not null, expires_at timestamptz not null
);
create index sessions_by_user on auth.sessions(user_id);
create table auth.rate_limits(key_hash text primary key, attempts integer not null, resets_at timestamptz not null);
create table auth.magic_links(token_hash text primary key, email text not null, expires_at timestamptz not null);
grant select,insert,update,delete on all tables in schema auth to swara_runtime;
grant service_role to swara_runtime;
grant usage on schema public to service_role;
grant usage,select on all sequences in schema public to swara_runtime;
-- Server role only. No direct user can assume this role.
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname='public' and tablename <> 'payment_events' loop
    execute format('grant select,insert,update,delete on public.%I to swara_runtime',t.tablename);
    execute format('create policy runtime_access on public.%I to swara_runtime using (true) with check (true)',t.tablename);
  end loop;
end $$;
alter default privileges in schema public revoke select,insert,update,delete on tables from authenticated;
alter default privileges in schema public revoke execute on functions from authenticated;
alter default privileges in schema public revoke usage,select on sequences from authenticated;
