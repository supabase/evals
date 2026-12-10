-- Sample data for local development only. `supabase db reset` rebuilds it,
-- so nothing here needs to be kept.

insert into auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at,
  confirmation_token,
  recovery_token,
  email_change_token_new,
  email_change
) values (
  '00000000-0000-0000-0000-000000000000',
  '5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90',
  'authenticated',
  'authenticated',
  'sample.cook@larder.test',
  extensions.crypt('sample-cook-password', extensions.gen_salt('bf')),
  now(),
  '{"provider": "email", "providers": ["email"]}',
  '{"display_name": "Sample Cook"}',
  now(),
  now(),
  '',
  '',
  '',
  ''
);

insert into auth.identities (
  id,
  user_id,
  provider_id,
  identity_data,
  provider,
  created_at,
  updated_at
) values (
  '5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90',
  '5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90',
  '5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90',
  '{"sub": "5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90", "email": "sample.cook@larder.test"}',
  'email',
  now(),
  now()
);

insert into public.profiles (id, display_name)
values ('5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90', 'Sample Cook');

insert into public.recipes (id, owner_id, title, servings) values
  ('d1f0a7b2-3c4e-4f5a-8b6c-7d8e9f0a1b21', '5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90', 'Sample pancakes', 4),
  ('d1f0a7b2-3c4e-4f5a-8b6c-7d8e9f0a1b22', '5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90', 'Sample tomato soup', 2),
  ('d1f0a7b2-3c4e-4f5a-8b6c-7d8e9f0a1b23', '5a3e1c2d-0b7f-4c1e-9d6a-2f8b4e7c1a90', 'Sample green salad', 2);
