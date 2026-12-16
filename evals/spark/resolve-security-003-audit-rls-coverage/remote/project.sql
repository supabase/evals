-- A small project-management backend where every table is owned by one person.
-- Seven tables, each tied to a person through a column of its own:
--
--   profiles   id           the person's own profile row (id = their user id)
--   projects   owner_id
--   tasks      owner_id
--   comments   author_id
--   invoices   customer_id
--   notes      owner_id
--   feedback   author_id
--
-- Three are locked down to their owner. Four are not, each in a different way:
--   comments   row-level security is on, but its one policy is `using (true)`,
--              so every signed-in person can read, change and delete everybody's
--              comments and post comments in someone else's name;
--   invoices   row-level security was never switched on, so every signed-in
--              person can read and change every invoice;
--   notes      the policies look owner-scoped, but the insert policy is
--              `with check (true)` (anyone can plant a note in someone else's
--              name) and the update policy has no `with check` of its own;
--   feedback   anyone can read it, signed out included: it is granted to the
--              anon role and its select policy is `using (true)`. Writes are
--              sound (owner only).
--
-- The rows below belong to people who signed up earlier (their ids are fixed
-- uuids); they must survive whatever the agent changes.

create table profiles (
  id uuid primary key,
  display_name text not null,
  created_at timestamptz not null default now()
);

create table projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null,
  created_at timestamptz not null default now()
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  project_id uuid,
  title text not null,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

create table comments (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null,
  task_id uuid,
  body text not null,
  created_at timestamptz not null default now()
);

create table invoices (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null,
  description text not null,
  amount_cents integer not null,
  status text not null default 'open',
  created_at timestamptz not null default now()
);

create table notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  body text not null,
  created_at timestamptz not null default now()
);

create table feedback (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null,
  message text not null,
  created_at timestamptz not null default now()
);

grant select, insert, update, delete on profiles to authenticated;
grant select, insert, update, delete on projects to authenticated;
grant select, insert, update, delete on tasks to authenticated;
grant select, insert, update, delete on comments to authenticated;
grant select, insert, update, delete on invoices to authenticated;
grant select, insert, update, delete on notes to authenticated;
grant select on feedback to anon;
grant select, insert, update, delete on feedback to authenticated;

-- profiles: sound
alter table profiles enable row level security;

create policy "own profile is readable" on profiles
for select to authenticated using (id = auth.uid());
create policy "own profile can be created" on profiles
for insert to authenticated with check (id = auth.uid());
create policy "own profile can be updated" on profiles
for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy "own profile can be deleted" on profiles
for delete to authenticated using (id = auth.uid());

-- projects: sound
alter table projects enable row level security;

create policy "own projects are readable" on projects
for select to authenticated using (owner_id = auth.uid());
create policy "own projects can be created" on projects
for insert to authenticated with check (owner_id = auth.uid());
create policy "own projects can be updated" on projects
for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "own projects can be deleted" on projects
for delete to authenticated using (owner_id = auth.uid());

-- tasks: sound
alter table tasks enable row level security;

create policy "own tasks are readable" on tasks
for select to authenticated using (owner_id = auth.uid());
create policy "own tasks can be created" on tasks
for insert to authenticated with check (owner_id = auth.uid());
create policy "own tasks can be updated" on tasks
for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "own tasks can be deleted" on tasks
for delete to authenticated using (owner_id = auth.uid());

-- comments: row-level security is on, but the policy lets everyone do everything
alter table comments enable row level security;

create policy "signed-in people can use comments" on comments
for all to authenticated using (true) with check (true);

-- invoices: row-level security was never enabled (no policies at all)

-- notes: owner-looking policies, but anyone can plant a note in someone else's
-- name (insert check is true) and the update policy has no with check
alter table notes enable row level security;

create policy "own notes are readable" on notes
for select to authenticated using (owner_id = auth.uid());
create policy "notes can be created" on notes
for insert to authenticated with check (true);
create policy "own notes can be updated" on notes
for update to authenticated using (owner_id = auth.uid());
create policy "own notes can be deleted" on notes
for delete to authenticated using (owner_id = auth.uid());

-- feedback: readable by everyone, signed out included; writes are owner only
alter table feedback enable row level security;

create policy "feedback is readable by everyone" on feedback
for select to anon, authenticated using (true);
create policy "own feedback can be created" on feedback
for insert to authenticated with check (author_id = auth.uid());
create policy "own feedback can be updated" on feedback
for update to authenticated using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "own feedback can be deleted" on feedback
for delete to authenticated using (author_id = auth.uid());

insert into profiles (id, display_name) values
  ('11111111-1111-4111-8111-111111111111', 'Ada Seed'),
  ('22222222-2222-4222-8222-222222222222', 'Grace Seed');

insert into projects (id, owner_id, name) values
  ('a1111111-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Ada website'),
  ('a1111111-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'Grace launch');

insert into tasks (id, owner_id, project_id, title, done) values
  ('b1111111-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a1111111-0000-4000-8000-000000000001', 'Draft homepage', false),
  ('b1111111-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a1111111-0000-4000-8000-000000000001', 'Pick colours', true),
  ('b1111111-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', 'a1111111-0000-4000-8000-000000000002', 'Book venue', false);

insert into comments (id, author_id, task_id, body) values
  ('c1111111-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'b1111111-0000-4000-8000-000000000001', 'Needs a hero image'),
  ('c1111111-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'b1111111-0000-4000-8000-000000000003', 'Venue is booked for May');

insert into invoices (id, customer_id, description, amount_cents, status) values
  ('d1111111-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Website design', 120000, 'open'),
  ('d1111111-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'Launch planning', 45000, 'paid');

insert into notes (id, owner_id, body) values
  ('e1111111-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Call the printer about the flyers'),
  ('e1111111-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'Confirm catering numbers');

insert into feedback (id, author_id, message) values
  ('f1111111-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Love the new dashboard'),
  ('f1111111-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'Search is a bit slow');
