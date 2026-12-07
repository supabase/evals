create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) > 0),
  done boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.tasks enable row level security;

create policy "Users manage their own tasks" on public.tasks
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Spark grants the API roles only tables that have no grants yet, so grant explicitly.
grant all on public.tasks to anon, authenticated, service_role;
