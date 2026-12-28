-- Expenses, manual revenue and shift data: staff only.
-- The old org_isolation policies only compared org_id, and every customer
-- profile has the pharmacy's org_id, so any logged-in customer could read
-- (and write) these tables. No data is changed.
-- Point-writing triggers are SECURITY DEFINER, so sales keep awarding points.

drop policy if exists org_isolation on public.expenses;
drop policy if exists expenses_staff on public.expenses;
create policy expenses_staff on public.expenses for all to authenticated
  using (org_id = (select public.get_my_org_id()) and (select public.is_org_staff()))
  with check (org_id = (select public.get_my_org_id()) and (select public.is_org_staff()));

drop policy if exists org_isolation on public.manual_revenue;
drop policy if exists manual_revenue_staff on public.manual_revenue;
create policy manual_revenue_staff on public.manual_revenue for all to authenticated
  using (org_id = (select public.get_my_org_id()) and (select public.is_org_staff()))
  with check (org_id = (select public.get_my_org_id()) and (select public.is_org_staff()));

drop policy if exists shift_activity_counts_org_isolation on public.shift_activity_counts;
drop policy if exists shift_activity_counts_staff on public.shift_activity_counts;
create policy shift_activity_counts_staff on public.shift_activity_counts for all to authenticated
  using (org_id = (select public.get_my_org_id()) and (select public.is_org_staff()))
  with check (org_id = (select public.get_my_org_id()) and (select public.is_org_staff()));

drop policy if exists shift_point_events_org_isolation on public.shift_point_events;
drop policy if exists shift_point_events_staff on public.shift_point_events;
create policy shift_point_events_staff on public.shift_point_events for all to authenticated
  using (org_id = (select public.get_my_org_id()) and (select public.is_org_staff()))
  with check (org_id = (select public.get_my_org_id()) and (select public.is_org_staff()));

-- The view ran with its owner's rights and skipped RLS.
alter view public.shift_points_summary set (security_invoker = true);

revoke all on public.expenses, public.manual_revenue, public.shift_activity_counts,
  public.shift_point_events, public.shift_points_summary from anon;

-- SECURITY DEFINER shift functions: same rule inside.
create or replace function public.close_shift(p_shift_id uuid, p_closing_cash numeric, p_notes text default null::text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
begin
  if not public.is_org_staff() then
    raise exception 'No autorizado';
  end if;
  update shifts
  set status = 'closed',
      closed_at = now(),
      closing_cash = p_closing_cash,
      notes = coalesce(p_notes, notes)
  where id = p_shift_id
    and org_id = public.get_my_org_id()
    and status = 'open';

  if not found then
    raise exception 'Shift not found or already closed';
  end if;
end;
$function$;

create or replace function public.close_all_open_shifts(p_org_id uuid, p_closed_by uuid)
returns table(closed_shift_id uuid, cashier_name text) language plpgsql security definer set search_path to 'public'
as $function$
begin
  if not public.is_admin() or p_org_id is distinct from public.get_my_org_id() then
    raise exception 'No autorizado';
  end if;
  return query
  update shifts
  set status = 'closed',
      closed_at = now(),
      closing_cash = starting_cash,
      notes = coalesce(notes, '') || E'\n[Auto-cerrado por administrador]'
  where org_id = p_org_id
    and status = 'open'
  returning shifts.id, (select full_name from profiles where id = shifts.opened_by);
end;
$function$;

create or replace function public.set_shift_activity_count(p_shift_id uuid, p_activity text, p_count integer)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_shift public.shifts%rowtype;
  v_type public.point_activity_types%rowtype;
  v_count int;
  v_row public.shift_activity_counts%rowtype;
begin
  if not public.is_org_staff() then
    raise exception 'No autorizado';
  end if;
  select * into v_shift from public.shifts where id = p_shift_id;
  if not found then
    raise exception 'Turno no encontrado';
  end if;
  if v_shift.org_id is distinct from public.get_my_org_id() then
    raise exception 'No autorizado';
  end if;
  select * into v_type from public.point_activity_types where key = p_activity and active;
  if not found then
    raise exception 'Actividad desconocida';
  end if;
  v_count := greatest(0, coalesce(p_count, 0));
  if v_type.max_per_shift is not null then
    v_count := least(v_count, v_type.max_per_shift);
  end if;
  insert into public.shift_activity_counts (shift_id, activity, org_id, count, updated_by, updated_at)
  values (p_shift_id, p_activity, v_shift.org_id, v_count, auth.uid(), now())
  on conflict (shift_id, activity)
  do update set count = excluded.count,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at
  returning * into v_row;
  return to_jsonb(v_row);
end $function$;

revoke execute on function public.set_shift_activity_count(uuid, text, integer) from public, anon;
grant execute on function public.set_shift_activity_count(uuid, text, integer) to authenticated, service_role;
