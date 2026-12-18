insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  email_change_token_current, phone_change_token, reauthentication_token
)
select '00000000-0000-0000-0000-000000000000', accounts.id, 'authenticated', 'authenticated',
  accounts.email, extensions.crypt('local-customers-check', extensions.gen_salt('bf')),
  now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(),
  '', '', '', '', '', '', ''
from (values
  ('70c00000-0000-4000-8000-000000000001'::uuid, 'ops@customers.example'),
  ('70c00000-0000-4000-8000-000000000002'::uuid, 'new@customers.example'),
  ('70c00000-0000-4000-8000-000000000003'::uuid, 'others@customers.example'),
  ('70c00000-0000-4000-8000-000000000004'::uuid, 'demo@customers.example')
) as accounts(id, email);

insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
select gen_random_uuid(), id, id::text, 'email',
  jsonb_build_object('sub', id::text, 'email', email, 'email_verified', true), now(), now()
from auth.users
where email like '%@customers.example';

insert into public.customers (id, name, owner_id) values
  ('cust_201', 'Aster Workshop', '70c00000-0000-4000-8000-000000000001'),
  ('cust_202', 'Northline Goods', '70c00000-0000-4000-8000-000000000001'),
  ('cust_301', 'Other Account Motors', '70c00000-0000-4000-8000-000000000003');
