create table cases (
  id bigint primary key generated always as identity,
  subject text not null,
  created_at timestamptz not null default now()
);

create table case_members (
  case_id bigint not null references cases on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  primary key (case_id, user_id)
);

create function public.is_case_member(target bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.case_members
    where case_id = target
      and user_id = (select auth.uid())
  );
$$;

revoke execute on function public.is_case_member(bigint) from public, anon;
grant execute on function public.is_case_member(bigint) to authenticated;

alter table cases enable row level security;
alter table case_members enable row level security;

grant select on table cases to authenticated;
grant select on table case_members to authenticated;

create policy "the team sees its cases"
on cases for select to authenticated
using ((select public.is_case_member(id)));

create policy "the team sees who else is on its cases"
on case_members for select to authenticated
using ((select public.is_case_member(case_id)));
