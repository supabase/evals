insert into storage.buckets (id, name, public)
values ('resumes', 'resumes', false);

create table applications (
  id uuid primary key default gen_random_uuid(),
  job_id bigint not null,
  candidate_email text not null,
  submitted_at timestamptz not null default now()
);

alter table applications enable row level security;

create function public.is_larkspur_server()
returns boolean
language sql
stable
as $$
  select coalesce((select auth.uid()) = '5e7e7000-0000-4000-8000-000000000001', false)
$$;

create policy "The server reads applications"
on applications for select
to authenticated
using (public.is_larkspur_server());
