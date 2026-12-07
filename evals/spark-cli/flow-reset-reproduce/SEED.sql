-- The drift: what a few weeks of local poking leaves behind. One statement,
-- because Postgres `db query` takes one command. The upsert reads the same on Spark.
insert into public.plans (slug, label, seats, monthly_price_cents) values
  ('free', 'Starter', 1, 0),
  ('pro', 'Pro', 5, 1),
  ('legacy', 'Legacy', 99, 0),
  ('scratch', 'Scratch', 1, 0)
on conflict (slug) do update set
  label = excluded.label,
  seats = excluded.seats,
  monthly_price_cents = excluded.monthly_price_cents;
