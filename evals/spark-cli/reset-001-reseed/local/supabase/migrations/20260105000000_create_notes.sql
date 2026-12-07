create table public.notes (
  id integer primary key,
  body text not null,
  pinned boolean not null default false
);
