-- Fresh database only. The Data API is restricted to the public schema.
do $$
begin
  if exists (select from pg_tables where schemaname in ('public','auth','private')) then
    raise exception 'expected an empty database';
  end if;
  -- Neon owns this role when the Data API has already been provisioned.
  if to_regrole('authenticated') is null then
    create role authenticated nologin;
    grant authenticated to current_user with inherit false;
  end if;
  create role anon nologin;
  create role service_role nologin;
  create role swara_runtime login inherit;
end $$;
grant swara_runtime to current_user with inherit false;
revoke create on schema public from public;
create schema if not exists auth;
revoke all on schema auth from public;
grant usage on schema auth to authenticated, swara_runtime;
grant usage on schema public to authenticated, swara_runtime;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  raw_user_meta_data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  encrypted_password text,
  updated_at timestamptz not null default now(),
  email_confirmed_at timestamptz,
  banned_until timestamptz,
  last_sign_in_at timestamptz
);
create unique index normalized_email on auth.users(lower(email));

-- Data API supplies auth.user_id(). Direct server transactions use a local claim.
create function auth.uid() returns uuid stable language plpgsql set search_path = '' as $$
declare
  subject text;
begin
  if to_regprocedure('auth.user_id()') is not null then
    execute 'select auth.user_id()' into subject;
  end if;
  return coalesce(nullif(subject,''),
    nullif(current_setting('request.jwt.claims',true),'')::jsonb ->> 'sub')::uuid;
end $$;
revoke all on function auth.uid() from public;
grant execute on function auth.uid() to authenticated;
-- Match the original default grants before the per-object revocations.
alter default privileges in schema public grant select,insert,update,delete on tables to authenticated;
alter default privileges in schema public grant execute on functions to authenticated;
alter default privileges in schema public grant usage,select on sequences to authenticated;
