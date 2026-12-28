-- SECURITY DEFINER functions without a caller check were executable with the
-- public anon key. Grants only; no function body changes.
-- No browser code calls these three (edge functions use service_role):
revoke execute on function public.void_prescription(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.decrement_inventory_allow_negative(uuid, integer) from public, anon, authenticated;
revoke execute on function public.ensure_basic_tracker_product(uuid) from public, anon, authenticated;
grant execute on function public.void_prescription(uuid, uuid, text) to service_role;
grant execute on function public.decrement_inventory_allow_negative(uuid, integer) to service_role;
grant execute on function public.ensure_basic_tracker_product(uuid) to service_role;
-- Used by signed-in staff screens:
do $$
declare f text;
begin
  foreach f in array array['close_shift(uuid,numeric,text)','close_all_open_shifts(uuid,uuid)',
    'ensure_membership_revision_products(uuid)','get_inventory_intelligence(uuid,uuid)','get_reorder_recommendations(uuid,uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;
