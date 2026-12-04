-- The shop's sales table, as the owner dashboard found it: one row per sale,
-- `user_id` defaults to the signed-in user. Row-level security lets owners
-- read and add only their own sales. Money is stored in whole cents. A uuid
-- primary key keeps bulk loads fast on Spark (identity / serial columns cost a
-- round trip per row).
create table public.sales (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  product text not null,
  amount_cents integer not null check (amount_cents >= 0),
  category text not null,
  created_at timestamptz not null default now()
);

create index sales_user_created_idx on public.sales (user_id, created_at);

alter table public.sales enable row level security;

create policy "owners can read their own sales"
  on public.sales
  for select
  to authenticated
  using (auth.uid() = user_id);

create policy "owners can record their own sales"
  on public.sales
  for insert
  to authenticated
  with check (auth.uid() = user_id);

-- Grant privileges explicitly; RLS scopes the rows.
grant select, insert on public.sales to authenticated;
