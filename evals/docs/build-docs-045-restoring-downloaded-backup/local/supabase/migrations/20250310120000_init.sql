create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  created_at timestamptz not null default now()
);

create table public.recipes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  servings integer,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.recipes enable row level security;

create policy "Owners read their profile"
  on public.profiles for select to authenticated
  using ((select auth.uid()) = id);

create policy "Owners update their profile"
  on public.profiles for update to authenticated
  using ((select auth.uid()) = id);

create policy "Owners read their recipes"
  on public.recipes for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy "Owners add recipes"
  on public.recipes for insert to authenticated
  with check ((select auth.uid()) = owner_id);

create policy "Owners change their recipes"
  on public.recipes for update to authenticated
  using ((select auth.uid()) = owner_id);

create policy "Owners delete their recipes"
  on public.recipes for delete to authenticated
  using ((select auth.uid()) = owner_id);
