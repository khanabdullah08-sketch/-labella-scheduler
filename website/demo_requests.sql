-- Run once in the Supabase project that should receive website leads. The public may only INSERT.
create table if not exists public.demo_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null check (length(name) <= 120),
  business text not null check (length(business) <= 160),
  email text not null check (length(email) <= 200),
  phone text not null check (length(phone) <= 30),
  locations int not null check (locations between 1 and 500),
  category text not null check (length(category) <= 60),
  notes text check (length(notes) <= 2000),
  consent boolean not null check (consent),
  demo_config jsonb check (pg_column_size(demo_config) < 100000)
);
alter table public.demo_requests enable row level security;
revoke all on public.demo_requests from anon, authenticated;
grant insert on public.demo_requests to anon;
create policy demo_requests_insert on public.demo_requests for insert to anon with check (true);
