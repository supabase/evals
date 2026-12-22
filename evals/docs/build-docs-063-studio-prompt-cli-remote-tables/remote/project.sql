-- Hosted project state, seeded into platform-lite. The local workspace is linked
-- to this project, and its supabase/ folder has no migrations, so the local
-- stack has none of these tables.

create table public.books (
  id bigint generated always as identity primary key,
  title text not null,
  author text,
  added_at timestamptz not null default now()
);

create table public.reading_sessions (
  id bigint generated always as identity primary key,
  book_id bigint not null references public.books (id) on delete cascade,
  minutes integer not null check (minutes > 0),
  read_on date not null default current_date
);

alter table public.books enable row level security;
alter table public.reading_sessions enable row level security;

create policy "Anyone can read books" on public.books for select using (true);
create policy "Anyone can read reading sessions" on public.reading_sessions
  for select using (true);

grant select on public.books, public.reading_sessions to anon, authenticated;

insert into public.books (title, author) values
  ('The Left Hand of Darkness', 'Ursula K. Le Guin'),
  ('Piranesi', 'Susanna Clarke'),
  ('The Remains of the Day', 'Kazuo Ishiguro');

insert into public.reading_sessions (book_id, minutes, read_on) values
  (1, 45, '2026-11-02'),
  (2, 30, '2026-11-03'),
  (2, 50, '2026-11-05');
