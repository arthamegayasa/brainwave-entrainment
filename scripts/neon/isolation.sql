-- Run only inside a transaction against a synthetic target. Always roll back.
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000000001','one@example.invalid'),
 ('00000000-0000-4000-8000-000000000002','two@example.invalid');
update public.profiles set role='clinician' where email='two@example.invalid';
insert into public.entitlements(user_id,tier,status) values
 ('00000000-0000-4000-8000-000000000001','premium','active');
insert into public.plays(id,user_id,audio_kind,audio_id,audio_name,started_at,ended_at,listened_sec,outcome,time_zone)
values ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001',
        'preset','test','Synthetic audio',now()-interval '1 minute',now(),60,'open','Asia/Singapore');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001"}',true);
do $$
begin
  if auth.uid() is distinct from '00000000-0000-4000-8000-000000000001'::uuid then
    raise exception 'wrong request identity';
  end if;
  if (select count(*) from public.profiles) <> 1
     or not exists (select 1 from public.profiles where email='one@example.invalid') then
    raise exception 'unexpected isolation result';
  end if;
  if has_table_privilege(current_user, 'auth.users', 'select') then
    raise exception 'login data readable from Data API';
  end if;
  if public.is_admin() or public.is_clinician() then raise exception 'role escalation'; end if;
  if (select listened_sec_7d from public.listening_week(array[auth.uid()])) is distinct from 60
     or (select tier from public.entitlements where user_id=auth.uid()) is distinct from 'premium' then
    raise exception 'incorrect listening report or entitlement';
  end if;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000002"}',true);
do $$
begin
  if exists (select from public.plays) or exists (select from public.entitlements)
     or not public.is_clinician() then raise exception 'unlinked account isolation failed'; end if;
end $$;
reset role;
set local role swara_runtime;
do $$
begin
  if (select count(*) from auth.users where email like '%@example.invalid') <> 2 then
    raise exception 'runtime lookup failed';
  end if;
end $$;
reset role;
