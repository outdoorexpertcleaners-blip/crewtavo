-- Database tests for the nightly backup key (202612010002001_backup_keys.sql): backup_file_list
-- lists only the business's own folder of the files bucket, in path order a page at a time, with
-- each file's size and MD5, backup_file_object finds only one of those by its exact name, and only
-- the server may call either; the owner sees their key's hint but
-- never its hash. Every name here is made up.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tbk;
grant usage on schema tbk to anon, authenticated, service_role;
create function tbk.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tbk.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
grant execute on all functions in schema tbk to anon, authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values ('b6000000-0000-0000-0000-000000000001', 'owner@backup-key.test', '{"full_name": "Kay Keys"}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "b6000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Key Wash', 'general', 'America/New_York') as co \gset
commit;

insert into storage.buckets (id, name, public) values ('files', 'files', false) on conflict (id) do nothing;
insert into storage.objects (bucket_id, name, metadata) values
  ('files', :'co' || '/visits/b.jpg', '{"size": 2048, "eTag": "\"0123456789abcdef0123456789abcdef\""}'),
  ('files', :'co' || '/visits/a.jpg', '{"size": 1024, "eTag": "\"fedcba9876543210fedcba9876543210\""}'),
  ('files', :'co' || '/plans/c.pdf', '{"size": 4096}'),
  ('files', 'b6000000-0000-0000-0000-0000000000ff/visits/someone-else.jpg', '{"size": 1}'),
  ('backups', :'co' || '/part-0001', '{"size": 5}');

set role service_role;
select tbk.check((select count(*) from public.backup_file_list(:'co')) = 3, 'lists the business''s three files, and nobody else''s or the backups bucket');
select tbk.check((select array_agg(name order by name collate "C") from public.backup_file_list(:'co')) =
  array[:'co' || '/plans/c.pdf', :'co' || '/visits/a.jpg', :'co' || '/visits/b.jpg'], 'in path order');
select tbk.check((select bytes = 1024 and etag = 'fedcba9876543210fedcba9876543210' from public.backup_file_list(:'co') where name like '%/a.jpg'), 'with its size and its ETag without the quotes');
select tbk.check((select etag is null and bytes = 4096 from public.backup_file_list(:'co') where name like '%/c.pdf'), 'a file without an ETag still comes, with its size');
select tbk.check((select count(*) from public.backup_file_list(:'co', :'co' || '/plans/c.pdf', 1)) = 1
  and (select name from public.backup_file_list(:'co', :'co' || '/plans/c.pdf', 1)) = :'co' || '/visits/a.jpg', 'a page at a time, after a path');
select tbk.check((select count(*) from public.backup_file_list(:'co', :'co' || '/visits/b.jpg')) = 0, 'and nothing after the last');
select tbk.check((select bytes from public.backup_file_object(:'co', :'co' || '/visits/a.jpg')) = 1024, 'finds one of the business''s files by its exact name, with its size');
select tbk.check((select count(*) from public.backup_file_object(:'co', :'co' || '/visits/nothing.jpg')) = 0, 'and nothing for a name that isn''t there');
select tbk.check((select count(*) from public.backup_file_object(:'co', 'b6000000-0000-0000-0000-0000000000ff/visits/someone-else.jpg')) = 0, 'nor for another business''s file');
select tbk.check((select count(*) from public.backup_file_object(:'co', :'co' || '/part-0001')) = 0, 'nor for one in another bucket');
select tbk.check((select count(*) from public.backup_file_object(:'co', :'co' || '/%2e%2e/b6000000-0000-0000-0000-0000000000ff/visits/someone-else.jpg')) = 0, 'nor for a path that climbs out of its folder');
reset role;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "b6000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select tbk.expect_error(format('select * from public.backup_file_list(%L)', :'co'), 'the owner signed in can''t call it: it''s the server''s');
commit;
set role anon;
select tbk.expect_error(format('select * from public.backup_file_list(%L)', :'co'), 'nor can a visitor');
select tbk.expect_error(format('select * from public.backup_file_object(%L, %L)', :'co', :'co' || '/visits/a.jpg'), 'nor look up a file');
reset role;

-- The key: the owner sees its hint, never its hash.
insert into public.backup_keys (company_id, key_hash, hint) values (:'co', repeat('a', 64), 'wxyz');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "b6000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select tbk.check((select hint from public.backup_keys where company_id = :'co') = 'wxyz', 'the owner sees the key''s last 4 characters');
select tbk.expect_error('select key_hash from public.backup_keys', 'but not its hash');
select tbk.expect_error(format('insert into public.backup_keys (company_id, key_hash, hint) values (%L, %L, %L)', :'co', repeat('b', 64), 'abcd'), 'and can''t make one in the database');
commit;
