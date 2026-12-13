create table auth.sessions (
  id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
  refresh_hash text unique not null, expires_at timestamptz not null
);
create index sessions_by_user on auth.sessions(user_id);
create table auth.rate_limits(key_hash text primary key, attempts integer not null, resets_at timestamptz not null);
create table auth.magic_links(token_hash text primary key, email text not null, expires_at timestamptz not null);
-- Authentication and session rotation. No future tables inherit access.
grant select (id, email, created_at, email_confirmed_at, encrypted_password, banned_until),
      insert (email, email_confirmed_at, encrypted_password),
      update (email, email_confirmed_at, encrypted_password, updated_at, last_sign_in_at),
      delete on auth.users to swara_runtime;
grant select, insert, update (refresh_hash), delete on auth.sessions to swara_runtime;
grant select, insert, update (attempts, resets_at), delete on auth.rate_limits to swara_runtime;
grant select, insert, delete on auth.magic_links to swara_runtime;

-- The account API can run these specific routines, without inheriting any
-- other service_role rights. Its invoker routines need the grants below.
grant execute on function
  public.is_email_registered(text),
  public.password_login_email(text),
  public.username_state(text),
  public.change_username(uuid, text),
  public.link_new_patient(uuid, uuid, text, text, text, integer, text),
  public.complete_new_clinician(uuid, text, text),
  public.transfer_patients(uuid, uuid, uuid, integer),
  public.remove_clinician_role(uuid, uuid, integer),
  public.add_username_login(uuid, text, text, text, text),
  public.link_existing_patient(uuid, uuid, integer, text, text, text, text),
  public.delete_account(uuid, uuid)
to swara_runtime;

grant select (user_id, role, clinician_origin, username, display_name, email, contact_email, patient_limit),
      update (role, clinician_origin, username, display_name, email, contact_email, patient_limit)
      on public.profiles to swara_runtime;
create policy runtime_read on public.profiles for select to swara_runtime using (true);
create policy runtime_edit on public.profiles for update to swara_runtime using (true) with check (true);

grant select (clinician_id, patient_id, premium_grant), insert (clinician_id, patient_id),
      update (clinician_id, premium_grant), delete on public.patient_links to swara_runtime;
create policy runtime_links on public.patient_links to swara_runtime using (true) with check (true);

grant select, insert (user_id, ciphertext, updated_at), update (ciphertext, updated_at), delete
      on public.password_copies to swara_runtime;
create policy runtime_copies on public.password_copies to swara_runtime using (true) with check (true);

-- Both logs are append-only. Identity columns generate their own sequence IDs.
grant select, insert (viewer_id, target_id) on public.password_access_log to swara_runtime;
grant select, insert (username, user_id) on public.username_history to swara_runtime;
create policy runtime_read on public.password_access_log for select to swara_runtime using (true);
create policy runtime_append on public.password_access_log for insert to swara_runtime with check (true);
create policy runtime_read on public.username_history for select to swara_runtime using (true);
create policy runtime_append on public.username_history for insert to swara_runtime with check (true);

alter default privileges in schema public revoke select,insert,update,delete on tables from authenticated;
alter default privileges in schema public revoke execute on functions from authenticated;
alter default privileges in schema public revoke usage,select on sequences from authenticated;
