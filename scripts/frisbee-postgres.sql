begin;
create table if not exists public.frisbee_records (
  kind text not null,
  id text not null,
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  revision uuid not null default gen_random_uuid(),
  primary key (kind, id)
);
alter table public.frisbee_records enable row level security;
revoke all on public.frisbee_records from public, anon, authenticated;
grant select, insert, update, delete on public.frisbee_records to service_role;
create index if not exists frisbee_body on public.frisbee_records using gin (body jsonb_path_ops);

-- Validate the read set and apply every write in one PostgreSQL transaction.
create or replace function public.frisbee_commit(checks jsonb, changes jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  item jsonb;
  actual uuid;
begin
  perform pg_advisory_xact_lock(hashtext('frisbee_commit'));
  for item in select * from jsonb_array_elements(checks) loop
    select revision into actual from public.frisbee_records
      where kind = item->>'kind' and id = item->>'id';
    if actual is distinct from (item->>'revision')::uuid then
      raise exception 'frisbee transaction conflict' using errcode = '40001';
    end if;
  end loop;
  for item in select * from jsonb_array_elements(changes) loop
    case item->>'op'
    when 'remove' then
      delete from public.frisbee_records where kind = item->>'kind' and id = item->>'id';
    when 'set' then
      insert into public.frisbee_records(kind, id, body)
      values (item->>'kind', item->>'id', item->'body')
      on conflict (kind,id) do update set body = excluded.body, revision = gen_random_uuid();
    when 'update' then
      update public.frisbee_records set body = body || (item->'body'), revision = gen_random_uuid()
        where kind = item->>'kind' and id = item->>'id';
      if not found then raise exception 'frisbee record missing'; end if;
    else raise exception 'unknown operation';
    end case;
  end loop;
  return true;
end;
$$;
revoke all on function public.frisbee_commit(jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.frisbee_commit(jsonb,jsonb) to service_role;
insert into storage.buckets(id, name, public, created_at, updated_at)
values ('frisbee-media','frisbee-media',false,now(),now()) on conflict (id) do nothing;
notify pgrst, 'reload schema';
commit;
