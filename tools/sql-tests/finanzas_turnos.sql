-- Who can read/write expenses, manual revenue and shift data.
-- The begin/rollback below MUST stay: this creates fake users, a shift and a sale.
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
      (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'fin-' || k || '@prueba.invalid', json_build_object('full_name', 'Prueba ' || k)::jsonb);
    update profiles set role = k, org_id = pg_temp.id('org') where id = u;
    insert into t_ids values (k, u);
  end loop;
end $$;
create temp table t_real on commit drop as select (select count(*) from expenses where org_id = pg_temp.id('org')) e, (select count(*) from manual_revenue where org_id = pg_temp.id('org')) r,
  (select count(*) from shifts where org_id = pg_temp.id('org')) s, (select count(*) from shift_point_events where org_id = pg_temp.id('org')) p,
  (select md5(string_agg(v::text, '|' order by v.shift_id)) from shift_points_summary v where org_id = pg_temp.id('org')) h;
grant select on t_real to authenticated;

-- staff read exactly what the owner of the database sees
create function pg_temp.lee(quien text) returns void language plpgsql as $$
begin
  insert into t_res (prueba, ok, detalle)
  select quien || ' lee gastos, ingresos, turnos y puntos completos',
    (select count(*) from expenses) = e and (select count(*) from manual_revenue) = r and (select count(*) from shifts) = s
    and (select count(*) from shift_point_events) = p2.p and (select md5(string_agg(v::text, '|' order by v.shift_id)) from shift_points_summary v) = h, e || '/' || r || '/' || s || '/' || p2.p
  from (select * from t_real) p2;
end $$;
select pg_temp.soy('admin'); set local role authenticated; select pg_temp.lee('admin'); reset role;
select pg_temp.soy('pos'); set local role authenticated; select pg_temp.lee('pos'); reset role;
select pg_temp.soy('inventory'); set local role authenticated; select pg_temp.lee('inventory'); reset role;
select pg_temp.soy('doctor'); set local role authenticated; select pg_temp.lee('doctor'); reset role;

-- cashier: open shift, sell, get points, log an activity, close
select pg_temp.soy('pos'); set local role authenticated;
insert into shifts (org_id, location_id, opened_by, opened_by_name, opened_at, starting_cash, status) values (pg_temp.id('org'), pg_temp.id('loc'), pg_temp.id('pos'), 'Prueba pos', now(), 100, 'open');
insert into t_ids select 'turno', id from shifts where opened_by = pg_temp.id('pos');
insert into sales (org_id, location_id, shift_id, salesperson_id, payment_method, subtotal, total, timestamp, salesperson) values (pg_temp.id('org'), pg_temp.id('loc'), pg_temp.id('turno'), pg_temp.id('pos'), 'cash', 85, 85, now(), 'Prueba pos');
select set_shift_activity_count(pg_temp.id('turno'), 'volantes', 1);
insert into t_res (prueba, ok, detalle) select 'caja: abre turno, vende y suma puntos', sales_points = 85 and activity_counts ->> 'volantes' = '1', total_points::text from shift_points_summary where shift_id = pg_temp.id('turno');
select close_shift(pg_temp.id('turno'), 185, null);
insert into t_res (prueba, ok, detalle) select 'caja: cierra turno', status = 'closed' and closing_cash = 185, status from shifts where id = pg_temp.id('turno');
update shifts set status = 'open' where id = pg_temp.id('turno');
select pg_temp.falla('caja no usa el cierre masivo de admin', format('select * from close_all_open_shifts(%L,%L)', pg_temp.id('org'), pg_temp.id('pos')));
reset role;

-- customer: nothing
select pg_temp.soy('customer'); set local role authenticated;
insert into t_res (prueba, ok, detalle) select 'cliente no lee nada', e + r + c + p + s + v + sr + ss = 0, concat_ws('/', e, r, c, p, s, v, sr, ss) from (select (select count(*) from expenses) e, (select count(*) from manual_revenue) r, (select count(*) from shift_activity_counts) c,
  (select count(*) from shift_point_events) p, (select count(*) from shifts) s, (select count(*) from shift_points_summary) v, (select count(*) from shift_report) sr, (select count(*) from sales_by_shift) ss) x;
select pg_temp.falla('cliente no agrega gastos', format('insert into expenses (org_id, date, description, amount, category) values (%L, current_date, ''x'', 1, ''x'')', pg_temp.id('org')));
select pg_temp.falla('cliente no agrega ingresos', format('insert into manual_revenue (org_id, date, description, amount) values (%L, current_date, ''x'', 1)', pg_temp.id('org')));
select pg_temp.falla('cliente no agrega puntos', format('insert into shift_point_events (org_id, shift_id, kind, points) values (%L, %L, ''sale'', 1)', pg_temp.id('org'), pg_temp.id('turno')));
select pg_temp.falla('cliente no cambia actividades', format('select set_shift_activity_count(%L, ''volantes'', 9)', pg_temp.id('turno')));
select pg_temp.falla('cliente no cierra un turno', format('select close_shift(%L, 0, null)', pg_temp.id('turno')));
select pg_temp.falla('cliente no cierra todos los turnos', format('select * from close_all_open_shifts(%L,%L)', pg_temp.id('org'), pg_temp.id('customer')));
reset role;
insert into t_res (prueba, ok) select 'el turno sigue abierto', status = 'open' from shifts where id = pg_temp.id('turno');

-- no login
select set_config('request.jwt.claims', '{"role":"anon"}', true); set local role anon;
select pg_temp.falla('sin sesión: gastos', 'select 1 from expenses');
select pg_temp.falla('sin sesión: ingresos', 'select 1 from manual_revenue');
select pg_temp.falla('sin sesión: resumen de puntos', 'select 1 from shift_points_summary');
select pg_temp.falla('sin sesión: puntos', 'select 1 from shift_point_events');
reset role;

-- admin: accounting create/edit/delete and mass close
select pg_temp.soy('admin'); set local role authenticated;
insert into expenses (org_id, date, description, amount, category, created_by) values (pg_temp.id('org'), current_date, 'PRUEBA fin', 1, 'x', pg_temp.id('admin'));
update expenses set amount = 2 where description = 'PRUEBA fin';
insert into manual_revenue (org_id, date, description, amount) values (pg_temp.id('org'), current_date, 'PRUEBA fin', 1);
insert into t_res (prueba, ok) select 'admin agrega y edita gasto e ingreso', (select amount from expenses where description = 'PRUEBA fin') = 2 and exists (select 1 from manual_revenue where description = 'PRUEBA fin');
delete from expenses where description = 'PRUEBA fin'; delete from manual_revenue where description = 'PRUEBA fin';
insert into t_res (prueba, ok) select 'admin borra gasto e ingreso', not exists (select 1 from expenses where description = 'PRUEBA fin') and not exists (select 1 from manual_revenue where description = 'PRUEBA fin');
insert into t_res (prueba, ok) select 'admin cierra todos los turnos', bool_or(closed_shift_id = pg_temp.id('turno')) from close_all_open_shifts(pg_temp.id('org'), pg_temp.id('admin'));
reset role;
select n, prueba, ok, detalle from t_res order by ok, n;
rollback;
