-- The shop's catalogue. Everyone who is signed in can read it; nothing grants
-- anyone the right to change it from a client, so stock is only ever changed
-- by trusted backend code (the secret key bypasses RLS). Orders are not here:
-- the checkout feature creates what it needs.
create table public.products (
  id bigint generated always as identity primary key,
  name text not null unique,
  stock int not null check (stock >= 0)
);

alter table public.products enable row level security;

create policy products_read on public.products
  for select to authenticated using (true);

grant select on public.products to authenticated;

insert into public.products (name, stock) values
  ('Limited-edition sneakers', 1),
  ('Enamel mug', 3),
  ('Art print', 1),
  ('Tote bag', 3),
  ('Notebook', 10),
  ('Sticker pack', 10);
