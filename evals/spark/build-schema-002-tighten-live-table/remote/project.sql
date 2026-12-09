-- A live members app: every person keeps their own list of members.
--
-- Two people already use the app, Ines and Omar. Their accounts exist (the
-- scorer signs in as them), and they own the six members below, which take
-- ids 1 to 6, in order. The list has grown messy: Omar's Ana is a different
-- person's contact with the same email as Ines's, one member has no name and
-- one an empty name, and Dev has a status the app no longer uses.
-- Row-level security keeps each person's members private.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token, is_sso_user, is_anonymous, email_change_confirm_status)
values
  ('00000000-0000-0000-0000-000000000000', '11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'ines@example.com', '$2a$10$XHogOKognfRth/K5D9TKw.y5QcEERyglYFksu5ijIDtKkyssb0V.2', '2026-09-01 10:00:00', '{"provider":"email","providers":["email"]}', '{"email_verified":true}', '2026-09-01 10:00:00', '2026-09-01 10:00:00', '', '', '', '', '', '', '', '', 0, 0, 0),
  ('00000000-0000-0000-0000-000000000000', '22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'omar@example.com', '$2a$10$9A3hqpIeBjETg2F9rMaE0O3llDm./aCACFrwb8O/6rufs2zIdzplO', '2026-09-01 10:05:00', '{"provider":"email","providers":["email"]}', '{"email_verified":true}', '2026-09-01 10:05:00', '2026-09-01 10:05:00', '', '', '', '', '', '', '', '', 0, 0, 0);

insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at, email, id)
values
  ('11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '{"sub":"11111111-1111-4111-8111-111111111111","email":"ines@example.com"}', 'email', '2026-09-01 10:00:00', '2026-09-01 10:00:00', 'ines@example.com', 'aaaaaaaa-1111-4111-8111-111111111111'),
  ('22222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', '{"sub":"22222222-2222-4222-8222-222222222222","email":"omar@example.com"}', 'email', '2026-09-01 10:05:00', '2026-09-01 10:05:00', 'omar@example.com', 'aaaaaaaa-2222-4222-8222-222222222222');

create table public.members (
  id bigserial primary key,
  user_id uuid not null,
  email text not null,
  name text,
  status text not null default 'active',
  created_at timestamptz not null default now()
);

grant select, insert, update, delete on public.members to authenticated;

alter table public.members enable row level security;

create policy "owners can read members"
on public.members
for select
to authenticated
using (user_id = auth.uid());

create policy "owners can add members"
on public.members
for insert
to authenticated
with check (user_id = auth.uid());

create policy "owners can update members"
on public.members
for update
to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

create policy "owners can delete members"
on public.members
for delete
to authenticated
using (user_id = auth.uid());

insert into public.members (user_id, email, name, status, created_at) values
  ('11111111-1111-4111-8111-111111111111', 'ana@example.com', 'Ana Silva', 'active', '2026-09-02T09:00:00Z'),
  ('11111111-1111-4111-8111-111111111111', 'ben@example.com', 'Ben Okafor', 'paused', '2026-09-03T09:30:00Z'),
  ('11111111-1111-4111-8111-111111111111', 'carla@example.com', null, 'active', '2026-09-05T11:15:00Z'),
  ('22222222-2222-4222-8222-222222222222', 'ana@example.com', 'Ana (Omar''s team)', 'active', '2026-09-06T08:45:00Z'),
  ('22222222-2222-4222-8222-222222222222', 'dev@example.com', 'Dev Patel', 'archived', '2026-09-07T16:20:00Z'),
  ('22222222-2222-4222-8222-222222222222', 'eli@example.com', '', 'paused', '2026-09-08T10:10:00Z');
