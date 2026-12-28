-- Who can read the inventory cost and sales report.
-- The begin/rollback below MUST stay: this creates fake users.
begin;
create temp table t_res (n serial, prueba text, ok boolean, detalle text) on commit drop;
grant all on t_res to authenticated, anon; grant usage on sequence t_res_n_seq to authenticated, anon;
create temp table t_ids (k text primary key, v uuid) on commit drop;
grant select, insert on t_ids to authenticated, anon;
create function pg_temp.id(p text) returns uuid language sql as $$ select v from t_ids where k = p $$;
create function pg_temp.soy(p text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p), 'role', 'authenticated')::text, true); end $$;
create function pg_temp.falla(p_nombre text, p_sql text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then insert into t_res (prueba, ok, detalle) values (p_nombre, sqlstate in ('42501','P0001'), sqlstate||' '||sqlerrm); return; end;
  insert into t_res (prueba, ok, detalle) values (p_nombre, false, 'no fue rechazado');
end $$;
insert into t_ids values ('org', (select id from organizations order by created_at limit 1)), ('loc', (select id from locations order by created_at limit 1));
do $$
declare k text; u uuid;
begin
  foreach k in array array['admin','pos','inventory','doctor','customer'] loop
    u := gen_random_uuid();
    insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data) values
      (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'inv-' || k || '@prueba.invalid', json_build_object('full_name', 'Prueba ' || k)::jsonb);
    update profiles set role = k, org_id = pg_temp.id('org') where id = u;
    insert into t_ids values (k, u);
  end loop;
end $$;
-- the full report as the staff account sees it is compared with a direct count of inventory
create temp table t_real on commit drop as select count(*) n, sum(quantity * cost) v from inventory where org_id = pg_temp.id('org');
grant select on t_real to authenticated;
create temp table t_huella (k text, h text) on commit drop; grant all on t_huella to authenticated;
create function pg_temp.lee(quien text) returns void language plpgsql as $$
begin
  insert into t_huella select quien, md5(string_agg(x::text, '|' order by x.id)) from get_inventory_intelligence(pg_temp.id('org'), null) x;
  insert into t_res (prueba, ok, detalle) select quien || ' ve el reporte completo', count(*) = (select n from t_real) and sum(x.inventory_value) = (select v from t_real), count(*)::text from get_inventory_intelligence(pg_temp.id('org'), null) x;
  insert into t_res (prueba, ok, detalle) select quien || ' ve el reporte de resurtido', count(*) > 0, count(*)::text from get_reorder_recommendations(pg_temp.id('org'), null);
end $$;
select pg_temp.soy('admin'); set local role authenticated; select pg_temp.lee('admin'); reset role;
select pg_temp.soy('pos'); set local role authenticated; select pg_temp.lee('pos'); reset role;
select pg_temp.soy('inventory'); set local role authenticated; select pg_temp.lee('inventory'); reset role;
select pg_temp.soy('doctor'); set local role authenticated; select pg_temp.lee('doctor'); reset role;
insert into t_res (prueba, ok) select 'todo el personal ve lo mismo', count(distinct h) = 1 and count(h) = 4 from t_huella where k <> 'antes';
insert into t_res (prueba, ok) select 'el reporte no cambió', count(distinct h) = 1 from t_huella;
select pg_temp.soy('admin'); set local role authenticated;
select pg_temp.falla('personal no ve otra organización', format('select * from get_inventory_intelligence(%L, null)', gen_random_uuid()));
reset role;
select pg_temp.soy('customer'); set local role authenticated;
select pg_temp.falla('cliente no ve costos ni ventas', format('select * from get_inventory_intelligence(%L, null)', pg_temp.id('org')));
select pg_temp.falla('cliente no ve resurtido', format('select * from get_reorder_recommendations(%L, null)', pg_temp.id('org')));
insert into t_res (prueba, ok) select 'cliente no lee inventario directo', (select count(*) from inventory) + (select count(*) from profit_report) + (select count(*) from top_products) + (select sum(item_count) from inventory_valuation) = 0;
insert into t_res (prueba, ok, detalle) select 'cliente sigue viendo la tienda', count(*) > 0, count(*)::text from get_store_catalog(pg_temp.id('org'));
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true); set local role anon;
select pg_temp.falla('sin sesión: reporte', format('select * from get_inventory_intelligence(%L, null)', pg_temp.id('org')));
reset role;
select n, prueba, ok, detalle from t_res order by ok, n;
rollback;
