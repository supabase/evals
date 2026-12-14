create table public.customers (
  id text primary key,
  name text not null,
  owner_id uuid not null references auth.users(id)
);

alter table public.customers enable row level security;
grant select on public.customers to authenticated;

create policy "Accounts read their customers"
on public.customers for select to authenticated
using (owner_id = (select auth.uid()));
