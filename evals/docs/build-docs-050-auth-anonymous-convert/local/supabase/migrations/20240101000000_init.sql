-- Sprout, an online plant shop. Visitors browse plants and fill a cart before
-- they sign in. The storefront starts a visitor's session as soon as they land
-- (see src/visitor.js), so a visitor already reaches the database as a
-- signed-in user with their own cart. A cart holds each plant once, with a
-- quantity.

create table plants (
  id bigint primary key generated always as identity,
  name text not null,
  price_cents integer not null
);

create table cart_items (
  id bigint primary key generated always as identity,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  plant_id bigint not null references plants,
  quantity integer not null default 1 check (quantity > 0),
  unique (user_id, plant_id)
);

-- Browsing and carts are settled and the storefront depends on them as they
-- are: everyone sees the plants, and each person sees and edits only their
-- own cart.

alter table plants enable row level security;
alter table cart_items enable row level security;

grant select on table plants to authenticated;
grant select, insert, update, delete on table cart_items to authenticated;

create policy "everyone browses plants"
on plants for select to authenticated
using (true);

create policy "everyone keeps their own cart"
on cart_items for all to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

insert into plants (name, price_cents) values
  ('Monstera', 3400),
  ('Snake plant', 2200),
  ('Pothos', 1500);
