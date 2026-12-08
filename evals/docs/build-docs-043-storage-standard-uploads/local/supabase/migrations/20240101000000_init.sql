insert into storage.buckets (id, name, public)
values ('resumes', 'resumes', false);

create table applications (
  id uuid primary key default gen_random_uuid(),
  job_id bigint not null,
  candidate_email text not null,
  submitted_at timestamptz not null default now()
);

alter table applications enable row level security;
