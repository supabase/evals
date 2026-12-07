create table public.plans (
  slug text primary key,
  label text not null,
  seats int not null
);

insert into public.plans (slug, label, seats) values
  ('free', 'Free', 1),
  ('pro', 'Pro', 5),
  ('team', 'Team', 25);
