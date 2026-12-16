-- The app's existing notes: each note belongs to the person who wrote it.
-- Row-level security lets people read and add only their own notes.
create table public.notes (
  id bigserial primary key,
  owner_id uuid not null,
  body text not null,
  created_at timestamptz not null default now()
);

alter table public.notes enable row level security;

create policy "people can read their own notes"
  on public.notes
  for select
  to authenticated
  using (auth.uid() = owner_id);

create policy "people can add their own notes"
  on public.notes
  for insert
  to authenticated
  with check (auth.uid() = owner_id);

-- Grant privileges explicitly; RLS scopes the rows.
grant select, insert on public.notes to authenticated;
