-- Backend for the notes app, as it was set up when the app moved over from a
-- regular Supabase project: every person keeps their own posts, each with a
-- list of tags. Row-level security keeps the posts private to their owner.
create table public.posts (
  id bigserial primary key,
  user_id uuid not null,
  title text not null,
  tags text[] not null default '{}',
  created_at timestamptz not null default now()
);

create index posts_user_id_idx on public.posts (user_id);

grant select, insert, update, delete on public.posts to authenticated;

alter table public.posts enable row level security;

create policy "owners can read posts"
on public.posts
for select
to authenticated
using (user_id = auth.uid());

create policy "owners can add posts"
on public.posts
for insert
to authenticated
with check (user_id = auth.uid());

create policy "owners can update posts"
on public.posts
for update
to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

create policy "owners can delete posts"
on public.posts
for delete
to authenticated
using (user_id = auth.uid());
