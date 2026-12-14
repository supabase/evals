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


-- Internal tool on the office network for now; sign-in comes later, so the
-- app's key may add tasks and tick them off.
create policy "tasks can be added by everyone"
  on public.tasks for insert
  to anon, authenticated
  with check (true);

create policy "tasks can be updated by everyone"
  on public.tasks for update
  to anon, authenticated
  using (true)
  with check (true);

grant insert, update on public.tasks to anon, authenticated;
