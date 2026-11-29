-- =====================================================================
-- 0018  Branch Operating Hours – past-midnight support
--
--   Problem: branches.close_min had check (close_min between 0 and 1440)
--   which blocked any value > 1440. Branches that close after midnight
--   (e.g. 12:30 AM = 1470 minutes since the previous day's midnight)
--   could not be saved.
--
--   Changes:
--     1. Drop the column-level check on close_min and replace it with
--        check (close_min between 0 and 1800)  — allows up to 6:00 AM.
--     2. Drop and recreate the table-level check (open_min < close_min)
--        with the same semantics (name may differ per Postgres, so we
--        drop both possible names and add a new explicit one).
--     3. Create the manager_update_branch_hours(p_branch_id, p_open_min,
--        p_close_min) RPC, callable by owners and managers only.
--        Returns 'ok' | 'forbidden' | 'not_found' | 'invalid'.
-- =====================================================================

-- ─────────────────────────────────────────────────────────────────────
-- Part 1: Widen close_min to allow past-midnight values (up to 6 AM)
-- ─────────────────────────────────────────────────────────────────────

-- Drop the original column-level constraint (auto-named by Postgres)
alter table public.branches drop constraint if exists branches_close_min_check;

-- Drop the anonymous table-level check; Postgres names it branches_check
-- (first unnamed check = branches_check, next = branches_check1, etc.)
-- We drop all likely names to be safe across any Postgres version.
alter table public.branches drop constraint if exists branches_check;
alter table public.branches drop constraint if exists branches_check1;

-- Re-add column-level constraint allowing 0–1800 (6:00 AM next day)
alter table public.branches
  add constraint branches_close_min_check
    check (close_min between 0 and 1800);

-- Re-add table-level open < close constraint with an explicit name
alter table public.branches
  add constraint branches_open_before_close
    check (open_min < close_min);

-- ─────────────────────────────────────────────────────────────────────
-- Part 2: Create manager_update_branch_hours RPC
--   p_branch_id  uuid  – branches.id (UUID, NOT the short code)
--   p_open_min   int   – opening time in minutes since midnight (0–1439)
--   p_close_min  int   – closing time; >1440 means past midnight
--                        (1440 = 00:00, 1470 = 00:30 AM, 1800 = 06:00 AM)
--   Returns: 'ok' | 'forbidden' | 'not_found' | 'invalid'
-- ─────────────────────────────────────────────────────────────────────
create or replace function public.manager_update_branch_hours(
  p_branch_id uuid,
  p_open_min  int,
  p_close_min int
)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant uuid := private.my_tenant();
  b        public.branches%rowtype;
begin
  -- Must be authenticated and belong to a tenant
  if auth.uid() is null or v_tenant is null then
    return 'forbidden';
  end if;

  -- Only owners / managers may change branch hours
  if not private.is_manager(v_tenant) then
    return 'forbidden';
  end if;

  -- Validate inputs
  if p_open_min  is null or p_open_min  < 0   or p_open_min  > 1439 then return 'invalid'; end if;
  if p_close_min is null or p_close_min < 1   or p_close_min > 1800 then return 'invalid'; end if;
  if p_close_min <= p_open_min then return 'invalid'; end if;

  -- Fetch branch, confirming it belongs to this tenant
  select * into b
    from public.branches
   where id = p_branch_id
     and tenant_id = v_tenant
     and active;

  if not found then return 'not_found'; end if;

  -- Confirm caller may access this branch
  if not private.staff_ok(v_tenant, b.id) then return 'forbidden'; end if;

  update public.branches
     set open_min  = p_open_min,
         close_min = p_close_min
   where id = p_branch_id
     and tenant_id = v_tenant;

  return 'ok';
end $$;

-- Revoke default public/anon access; only authenticated staff may call it
revoke all on function
  public.manager_update_branch_hours(uuid, int, int)
from public, anon;

grant execute on function
  public.manager_update_branch_hours(uuid, int, int)
to authenticated;
