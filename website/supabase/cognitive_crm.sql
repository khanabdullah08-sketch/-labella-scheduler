-- Cognitive Systems CRM. Run once in the Supabase project that should hold website leads (SQL editor).
-- Visitors never touch these tables: the Netlify functions /api/crm-lead and /api/crm-admin use the
-- service_role key (server-side only). RLS is on with NO public policy, so the anon key can read or write nothing.

create table if not exists public.crm_leads (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  full_name text not null default '' check (length(full_name) <= 120),
  business_name text not null default '' check (length(business_name) <= 160),
  vertical text not null default 'spa' check (vertical in ('spa', 'salon', 'clinic')),
  branch_count int not null default 1 check (branch_count between 1 and 500),
  phone text not null default '' check (length(phone) <= 30),
  email text not null default '' check (length(email) <= 200),
  city text not null default '' check (length(city) <= 80),
  stage text not null default 'new' check (stage in ('new', 'demo_started', 'demo_completed', 'call_booked', 'qualified', 'won', 'lost')),
  source_campaign text not null default '' check (length(source_campaign) <= 120),
  consent boolean not null default false,
  generated_tenant_json jsonb check (pg_column_size(generated_tenant_json) < 100000),
  generated_catalog_json jsonb check (pg_column_size(generated_catalog_json) < 100000),
  notes text not null default '' check (length(notes) <= 4000),
  -- proves a later event comes from the browser that launched the demo; returned once, never listed to other visitors
  session_token uuid not null default gen_random_uuid()
);

create table if not exists public.crm_activities (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.crm_leads (id) on delete cascade,
  created_at timestamptz not null default now(),
  event_type text not null check (event_type in ('walkthrough_started', 'stage_viewed', 'sandbox_used', 'handover_requested', 'status_changed')),
  metadata jsonb not null default '{}' check (pg_column_size(metadata) < 8000)
);

create index if not exists crm_leads_stage_idx on public.crm_leads (stage, created_at desc);
create index if not exists crm_activities_lead_idx on public.crm_activities (lead_id, created_at desc);

create or replace function public.crm_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists crm_leads_touch on public.crm_leads;
create trigger crm_leads_touch before update on public.crm_leads for each row execute function public.crm_touch();

-- Admins who may read and manage everything when signed in with Supabase Auth.
-- Add yourself once:  insert into public.crm_admins (user_id) select id from auth.users where email = 'you@example.com';
create table if not exists public.crm_admins (user_id uuid primary key references auth.users (id) on delete cascade);
alter table public.crm_admins enable row level security;

alter table public.crm_leads enable row level security;
alter table public.crm_activities enable row level security;
revoke all on public.crm_leads, public.crm_activities, public.crm_admins from anon, authenticated;
grant select, insert, update, delete on public.crm_leads, public.crm_activities to authenticated;
grant select on public.crm_admins to authenticated;

drop policy if exists crm_admins_self on public.crm_admins;
create policy crm_admins_self on public.crm_admins for select to authenticated using (user_id = auth.uid());
drop policy if exists crm_leads_admin on public.crm_leads;
create policy crm_leads_admin on public.crm_leads for all to authenticated
  using (exists (select 1 from public.crm_admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.crm_admins a where a.user_id = auth.uid()));
drop policy if exists crm_activities_admin on public.crm_activities;
create policy crm_activities_admin on public.crm_activities for all to authenticated
  using (exists (select 1 from public.crm_admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.crm_admins a where a.user_id = auth.uid()));
