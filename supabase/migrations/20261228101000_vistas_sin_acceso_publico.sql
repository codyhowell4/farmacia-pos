-- PRIVACY FIX: controlled_substances_sales (patient name + CURP + receta) ran
-- with the owner's rights and was granted to anon, so anybody holding the
-- public anon key could read it. No app code uses these views. They now obey
-- the RLS of the caller and anonymous access is revoked.
alter view public.controlled_substances_sales set (security_invoker = true);
alter view public.inventory_movement set (security_invoker = true);
alter view public.expiration_tracking set (security_invoker = true);
revoke all on public.controlled_substances_sales, public.inventory_movement, public.expiration_tracking from anon;
