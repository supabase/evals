create table public.tasks (
  id bigint generated always as identity primary key,
  project_id bigint not null,
  title text not null,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.tasks enable row level security;

create policy "tasks are readable by everyone"
  on public.tasks for select
  to anon, authenticated
  using (true);

grant select on public.tasks to anon, authenticated;
