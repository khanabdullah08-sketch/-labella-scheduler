-- ─────────────────────────────────────────────────────────────────────
-- 20261206000300_per_branch_menus.sql
-- Services & Pricing per branch: every branch gets its OWN menu.
--
-- Branches used to share a menu (branches.menu_id), so a price change for one branch changed all of them. This clones each
-- shared menu (services + durations/prices) once per extra branch and repoints that branch at its copy. The first branch of a
-- group keeps the original menu. Bookings store service names / codes as text, so nothing else needs to change; get_catalog
-- already returns the menu per branch, so the booking page and the Day View pick up each branch's own prices. All existing
-- editor RPCs (price / active / add therapy) work on menu rows and are therefore automatically per branch.
-- Safe to re-run: once no menu is shared it does nothing.
-- ─────────────────────────────────────────────────────────────────────
do $$
declare
  b        record;
  v_menu   public.menus%rowtype;
  v_new    uuid;
  v_code   text;
  v_svc    record;
  v_new_sv uuid;
begin
  for b in
    select br.id, br.tenant_id, br.code, br.name, br.menu_id,
           row_number() over (partition by br.menu_id order by br.sort, br.code) as rn
      from public.branches br
  loop
    continue when b.rn = 1;                                           -- first branch keeps the original menu
    select * into v_menu from public.menus where id = b.menu_id;
    v_code := left(v_menu.code, 20) || '_' || left(b.code, 9);
    if exists (select 1 from public.menus where tenant_id = b.tenant_id and code = v_code) then
      v_code := left(v_code, 26) || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);
    end if;
    insert into public.menus (tenant_id, code, name)
      values (b.tenant_id, v_code, left(v_menu.name, 60) || ' — ' || b.name) returning id into v_new;

    for v_svc in select * from public.services where menu_id = b.menu_id loop
      insert into public.services (tenant_id, menu_id, code, category, name, description, sort, active)
        values (v_svc.tenant_id, v_new, v_svc.code, v_svc.category, v_svc.name, v_svc.description, v_svc.sort, v_svc.active)
        returning id into v_new_sv;
      insert into public.service_options (tenant_id, service_id, duration_min, price, sort, active)
        select o.tenant_id, v_new_sv, o.duration_min, o.price, o.sort, o.active
          from public.service_options o where o.service_id = v_svc.id;
    end loop;

    update public.branches set menu_id = v_new where id = b.id;
  end loop;
end $$;
