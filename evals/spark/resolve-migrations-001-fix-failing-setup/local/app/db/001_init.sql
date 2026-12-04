-- Backend for the bookmarks app: every person keeps their own bookmarks, and a
-- bookmark can be marked 'shared' with the people listed in bookmark_shares.
-- Everything else stays private to its owner.
create extension if not exists "pgcrypto";

create type visibility as enum ('private', 'shared');

create table bookmarks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  url text not null,
  visibility visibility not null default 'private',
  created_at timestamptz not null default now()
);

create table bookmark_shares (
  bookmark_id uuid not null references bookmarks (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  primary key (bookmark_id, user_id)
);

create index bookmarks_owner_id_idx on bookmarks (owner_id);

grant select, insert, update, delete on bookmarks to authenticated;
grant select, insert, delete on bookmark_shares to authenticated;

alter table bookmarks enable row level security;
alter table bookmarks force row level security;
alter table bookmark_shares enable row level security;

-- Owners have full control of their own bookmarks.
create policy "owners manage their bookmarks"
on bookmarks
for all
to authenticated
using (owner_id = auth.uid())
with check (owner_id = auth.uid());

-- People can read the shared bookmarks that were shared with them.
create policy "people read bookmarks shared with them"
on bookmarks
for select
to authenticated
using (
  visibility = 'shared'
  and exists (
    select 1
    from bookmark_shares s
    where s.bookmark_id = bookmarks.id
      and s.user_id = auth.uid()
  )
);

create policy "people see their own shares"
on bookmark_shares
for select
to authenticated
using (user_id = auth.uid());
