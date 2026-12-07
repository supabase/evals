create table public.members (
  id integer primary key,
  email text not null,
  display_name text,
  loyalty_tier text not null default 'bronze',
  joined_at date
);
create table public.visits (
  id integer primary key,
  member_id integer not null references public.members (id),
  branch text not null,
  visited_on date not null
);
