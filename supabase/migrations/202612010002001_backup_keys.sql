-- The nightly backup key (apps/api/src/routes/backupKey.ts): the office Mac keeps an off-site copy
-- of the business's database backups and stored files with it, without the owner's password.
--
-- It has a table of its own rather than a kind on import_keys, so the two can't be mixed up: an
-- import key is only ever looked up in import_keys and a backup key only in backup_keys, and each
-- business has at most one of each. Like import_keys, only the key's SHA-256 hash and its last 4
-- characters are kept, and only the server writes it.
--
-- backup_file_list lists the business's stored files (its own folder of the "files" bucket) for the
-- Mac to mirror: a page at a time by path, with each file's size, ETag (its MD5) and when it last
-- changed, so only new and changed files are downloaded. The server's alone.

create table public.backup_keys (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null unique references public.companies (id) on delete cascade,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  hint text not null check (length(hint) between 1 and 8),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
comment on table public.backup_keys is 'The key the office Mac uses to copy the business''s database backups and stored files every night: its SHA-256 hash and last 4 characters. Written only by the server.';
alter table public.backup_keys enable row level security;
create policy backup_keys_read on public.backup_keys for select to authenticated using (private.has_role(company_id, '{owner}'));
revoke all on public.backup_keys from anon, authenticated;
-- The owner sees that there is one, its last 4 characters and when it was last used; never its hash.
grant select (id, company_id, hint, created_by, created_at, last_used_at) on public.backup_keys to authenticated;

create function public.backup_file_list(p_company uuid, p_after text default '', p_limit integer default 1000)
returns table (name text, bytes bigint, etag text, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  -- archived_at and is_delete_marker came with Storage's object versioning; to_jsonb reads them
  -- (and updated_at) without failing on a Storage that's older (as services/storageBucket.ts does).
  select o.name,
         private.storage_object_bytes(o.metadata),
         nullif(btrim(o.metadata ->> 'eTag', '"'), ''),
         greatest(o.created_at, (to_jsonb(o) ->> 'updated_at')::timestamptz)
    from storage.objects o
   where o.bucket_id = 'files'
     and o.name collate "C" >= p_company::text || '/' and o.name collate "C" < p_company::text || '0'
     and o.name collate "C" > coalesce(p_after, '')
     and (to_jsonb(o) ->> 'archived_at') is null
     and coalesce((to_jsonb(o) ->> 'is_delete_marker')::boolean, false) = false
   order by o.name collate "C"
   limit least(greatest(coalesce(p_limit, 1000), 1), 5000)
$$;
comment on function public.backup_file_list(uuid, text, integer) is 'A business''s stored files after a path, in path order, for the nightly off-site copy (routes/backupKey.ts). The server''s alone.';
revoke execute on function public.backup_file_list(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.backup_file_list(uuid, text, integer) to service_role;

-- backup_file_object: one of the business's stored files by its exact name, or nothing. The key's
-- download (routes/backupKey.ts) asks this first and fetches only a name that is really there, in
-- the business's own folder of "files", so no spelling of a path (an encoded "..", say, that a URL
-- would fold away) can reach another business's files or another bucket. The server's alone.
create function public.backup_file_object(p_company uuid, p_name text)
returns table (name text, bytes bigint)
language sql stable security definer set search_path = '' as $$
  select o.name, private.storage_object_bytes(o.metadata)
    from storage.objects o
   where o.bucket_id = 'files'
     and o.name = p_name
     and o.name collate "C" >= p_company::text || '/' and o.name collate "C" < p_company::text || '0'
     and (to_jsonb(o) ->> 'archived_at') is null
     and coalesce((to_jsonb(o) ->> 'is_delete_marker')::boolean, false) = false
   limit 1
$$;
comment on function public.backup_file_object(uuid, text) is 'One of a business''s stored files by its exact name, for the nightly off-site copy''s download (routes/backupKey.ts). The server''s alone.';
revoke execute on function public.backup_file_object(uuid, text) from public, anon, authenticated;
grant execute on function public.backup_file_object(uuid, text) to service_role;
