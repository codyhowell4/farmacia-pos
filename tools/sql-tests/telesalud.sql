-- Telesalud end-to-end checks with two doctor accounts. The begin/rollback below MUST stay:
-- the script creates fake users, orders and stock movements and has to leave nothing.
begin;
create temp table t_res (n serial, prueba text, ok boolean, detalle text) on commit drop;
grant all on t_res to authenticated; grant usage on sequence t_res_n_seq to authenticated;
create temp table t_ids (k text primary key, v uuid) on commit drop;
grant select on t_ids to authenticated;
create function pg_temp.id(p text) returns uuid language sql as $$ select v from t_ids where k = p $$;
create function pg_temp.soy(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true); end $$;

insert into t_ids values ('org', (select id from organizations order by created_at limit 1));
do $$
declare k text; u uuid;
begin
  foreach k in array array['docA','docB','docStore','admin'] loop
    u := gen_random_uuid();
    insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data) values
      (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', k || '@prueba.invalid', json_build_object('full_name', 'Prueba ' || k)::jsonb);
    update profiles set role = case when k = 'admin' then 'admin' else 'doctor' end where id = u;
    if k <> 'admin' then
      insert into doctor_profiles (profile_id, license_number, is_active, availability) values (u, '1234567', true,
        (select jsonb_object_agg(d, '[["00:00","23:59"]]'::jsonb) from unnest(array['mon','tue','wed','thu','fri','sat','sun']) d));
    end if;
    insert into t_ids values (k, u);
  end loop;
  insert into tele_doctors (profile_id, org_id, estado, solo_tele, en_linea, last_seen) values
    (pg_temp.id('docA'), pg_temp.id('org'), 'aprobado', true, true, now()),
    (pg_temp.id('docB'), pg_temp.id('org'), 'aprobado', true, true, now());
  foreach k in array array['pac1','pac2','pacNadie'] loop
    insert into customers (org_id, full_name, email, date_of_birth) values (pg_temp.id('org'), 'Paciente ' || k, k || '@prueba.invalid', '1990-01-01') returning id into u;
    insert into t_ids values (k, u);
  end loop;
  insert into tele_offers (slug, nombre, descripcion, genera_comision) values ('zz_prueba', 'Prueba', 'x', true);
  foreach k in array array['pac1','pac2'] loop
    insert into tele_consults (org_id, token_hash, oferta, customer_id, email, telefono, ubicacion, estado, en_cola_desde, paciente_visto_at)
    values (pg_temp.id('org'), k, 'zz_prueba', pg_temp.id(k), k || '@prueba.invalid', '5500000000', 'CDMX', 'espera', now(), now()) returning id into u;
    insert into t_ids values ('con_' || k, u);
  end loop;
  -- other doctors must not interfere with the assertions below
  update tele_doctors set estado = 'suspendido' where profile_id not in (pg_temp.id('docA'), pg_temp.id('docB'));
end $$;

-- dispatch: first tick rings one doctor per patient; second one adds the other
select tele_tick();
insert into t_res (prueba, ok, detalle) select 'primer aviso: un solo médico por paciente', count(*) = 2, count(*)::text from tele_alerts where consult_id in (pg_temp.id('con_pac1'), pg_temp.id('con_pac2'));
update tele_consults set ultimo_aviso_at = now() - interval '31 seconds' where id = pg_temp.id('con_pac1');
select tele_tick();
insert into t_res (prueba, ok, detalle) select 'a los 30 s suena también el siguiente médico', count(*) = 2, count(*)::text from tele_alerts where consult_id = pg_temp.id('con_pac1') and estado = 'sonando';

-- before anyone accepts, both doctors may see a first-time waiting patient
select pg_temp.soy(pg_temp.id('docB')); set local role authenticated;
insert into t_res (prueba, ok) select 'B ve al paciente nuevo en espera', exists (select 1 from customers where id = pg_temp.id('pac1'));
insert into t_res (prueba, ok, detalle) select 'B no ve a nadie más', count(*) = 2, count(*)::text from customers where id not in (select id from customers where profile_id = pg_temp.id('docB'));
reset role; select set_config('request.jwt.claims', '', true);

select tele_aceptar(pg_temp.id('con_pac1'), pg_temp.id('docA'));
do $$ begin perform tele_aceptar(pg_temp.id('con_pac1'), pg_temp.id('docB')); insert into t_res (prueba, ok) values ('segundo médico no puede tomar la misma consulta', false);
exception when others then insert into t_res (prueba, ok, detalle) values ('segundo médico no puede tomar la misma consulta', sqlerrm = 'YA_TOMADA', sqlerrm); end $$;
do $$ begin perform tele_aceptar(pg_temp.id('con_pac2'), pg_temp.id('docA')); insert into t_res (prueba, ok) values ('un médico no toma dos consultas a la vez', false);
exception when others then insert into t_res (prueba, ok, detalle) values ('un médico no toma dos consultas a la vez', sqlerrm = 'MEDICO_OCUPADO', sqlerrm); end $$;
select tele_aceptar(pg_temp.id('con_pac2'), pg_temp.id('docB'));

-- follow-up: required by the database before a person saves the note or ends the visit
do $$ begin perform pg_temp.soy(pg_temp.id('docA')); insert into historia_clinica (org_id, customer_id, doctor_id, padecimiento_actual, created_by) values (pg_temp.id('org'), pg_temp.id('pac1'), pg_temp.id('docA'), 'x', pg_temp.id('docA')); insert into consulta_notes (org_id, appointment_id, customer_id, doctor_id, padecimiento_actual, diagnostico, plan, pronostico)
  select org_id, id, customer_id, doctor_id, 'x', 'x', 'x', 'x' from appointments where customer_id = pg_temp.id('pac1'); insert into t_res (prueba, ok) values ('nota sin seguimiento se rechaza', false);
exception when others then insert into t_res (prueba, ok, detalle) values ('nota sin seguimiento se rechaza', sqlerrm like 'Agenda la cita de seguimiento%', sqlerrm); end $$;
do $$ begin perform pg_temp.soy(pg_temp.id('docA')); update appointments set status = 'completed' where customer_id = pg_temp.id('pac1'); insert into t_res (prueba, ok) values ('terminar sin seguimiento se rechaza', false);
exception when others then insert into t_res (prueba, ok, detalle) values ('terminar sin seguimiento se rechaza', sqlerrm like 'Agenda la cita de seguimiento%', sqlerrm); end $$;
select set_config('request.jwt.claims', '', true);
do $$ declare r text; begin
  begin insert into historia_clinica (org_id, customer_id, doctor_id, padecimiento_actual, created_by) values (pg_temp.id('org'), pg_temp.id('pac1'), pg_temp.id('docA'), 'x', pg_temp.id('docA')); insert into consulta_notes (org_id, appointment_id, customer_id, doctor_id, padecimiento_actual, diagnostico, plan, pronostico) select org_id, id, customer_id, doctor_id, 'x', 'x', 'x', 'x' from appointments where customer_id = pg_temp.id('pac1'); raise exception 'BIEN';
  exception when others then r := sqlerrm; end; insert into t_res (prueba, ok, detalle) values ('el cierre automático (sin usuario) no se bloquea', r = 'BIEN', r); end $$;
do $$ declare s uuid := gen_random_uuid(); t timestamptz := date_trunc('hour', now()) + interval '30 days'; begin
  begin perform tele_agendar_seguimiento(pg_temp.id('con_pac1'), pg_temp.id('docB'), t, s, 'zs'); insert into t_res (prueba, ok) values ('otro médico no agenda el seguimiento', false);
  exception when others then insert into t_res (prueba, ok, detalle) values ('otro médico no agenda el seguimiento', sqlerrm = 'NO_DISPONIBLE', sqlerrm); end;
  insert into t_res (prueba, ok) select 'seguimiento: agendado, confirmado y con su médico', tele_agendar_seguimiento(pg_temp.id('con_pac1'), pg_temp.id('docA'), t, s, 'zs') = s;
  insert into t_res (prueba, ok) select 'seguimiento: cita real', c.estado = 'agendada' and not c.por_confirmar and a.status = 'confirmed' and a.doctor_id = pg_temp.id('docA') and a.appointment_date = t from tele_consults c join appointments a on a.id = c.appointment_id where c.id = s;
  insert into t_res (prueba, ok) select 'seguimiento: cambiar la hora no duplica', tele_agendar_seguimiento(pg_temp.id('con_pac1'), pg_temp.id('docA'), t + interval '1 day', gen_random_uuid(), 'zs2') = s and (select count(*) from tele_consults where seguimiento_de = pg_temp.id('con_pac1')) = 1;
end $$;
do $$ begin perform tele_agendar_seguimiento(pg_temp.id('con_pac2'), pg_temp.id('docB'), now() - interval '1 day', gen_random_uuid(), 'zs3'); insert into t_res (prueba, ok) values ('seguimiento: no en el pasado', false);
exception when others then insert into t_res (prueba, ok, detalle) values ('seguimiento: no en el pasado', sqlerrm = 'YA_PASO', sqlerrm); end $$;
insert into t_res (prueba, ok) select 'seguimiento: solo el servidor puede llamar la función', not has_function_privilege('authenticated', 'tele_agendar_seguimiento(uuid,uuid,timestamptz,uuid,text)', 'execute') and not has_function_privilege('anon', 'tele_agendar_seguimiento(uuid,uuid,timestamptz,uuid,text)', 'execute');

-- doctor A writes historia, note, receta for their patient
select pg_temp.soy(pg_temp.id('docA')); set local role authenticated;
insert into historia_clinica (org_id, customer_id, doctor_id, padecimiento_actual, created_by) values (pg_temp.id('org'), pg_temp.id('pac1'), pg_temp.id('docA'), 'x', pg_temp.id('docA'));
insert into consulta_notes (org_id, appointment_id, customer_id, doctor_id, padecimiento_actual, diagnostico, plan, pronostico, modality, created_by)
  select pg_temp.id('org'), id, customer_id, doctor_id, 'x', 'x', 'x', 'x', 'video', doctor_id from appointments where customer_id = pg_temp.id('pac1') and status <> 'confirmed';
insert into prescriptions (org_id, customer_id, doctor_id, patient_name, prescription_number, created_by, appointment_id, medications)
  select pg_temp.id('org'), pg_temp.id('pac1'), pg_temp.id('docA'), 'Paciente pac1', '', pg_temp.id('docA'), id, '[{"medication":"PRUEBA"}]' from appointments where customer_id = pg_temp.id('pac1') and status <> 'confirmed';
insert into t_res (prueba, ok) select 'A ve su paciente, nota y receta',
  exists (select 1 from customers where id = pg_temp.id('pac1')) and exists (select 1 from consulta_notes where customer_id = pg_temp.id('pac1')) and exists (select 1 from prescriptions where customer_id = pg_temp.id('pac1'));
insert into t_res (prueba, ok) select 'A no ve al paciente de B', not exists (select 1 from customers where id = pg_temp.id('pac2')) and not exists (select 1 from appointments where customer_id = pg_temp.id('pac2'));
insert into t_res (prueba, ok, detalle) select 'A (solo telesalud) no ve ventas, gastos ni membresías', (select count(*) from sales) + (select count(*) from expenses) + (select count(*) from memberships) = 0, '';
do $$ begin insert into prescriptions (org_id, customer_id, doctor_id, patient_name, prescription_number, created_by) values (pg_temp.id('org'), pg_temp.id('pac2'), pg_temp.id('docA'), 'x', '', pg_temp.id('docA'));
  insert into t_res (prueba, ok) values ('A no puede recetar al paciente de B', false); exception when insufficient_privilege then insert into t_res (prueba, ok) values ('A no puede recetar al paciente de B', true); end $$;
do $$ begin insert into appointments (org_id, customer_id, doctor_id, appointment_date, status) values (pg_temp.id('org'), pg_temp.id('pac2'), pg_temp.id('docA'), now(), 'confirmed');
  insert into t_res (prueba, ok) values ('A no puede auto-asignarse al paciente de B', false); exception when insufficient_privilege then insert into t_res (prueba, ok) values ('A no puede auto-asignarse al paciente de B', true); end $$;
do $$ begin perform * from tele_doctor_bank; insert into t_res (prueba, ok) values ('A no lee tablas bancarias', false); exception when insufficient_privilege then insert into t_res (prueba, ok) values ('A no lee tablas bancarias', true); end $$;
do $$ begin update customers set email = 'otro@x' where id = pg_temp.id('pac1'); insert into t_res (prueba, ok) values ('A no cambia el correo del paciente', false); exception when others then insert into t_res (prueba, ok, detalle) values ('A no cambia el correo del paciente', true, sqlerrm); end $$;
update customers set height = 170, medical_history = '{"alergias":[]}' where id = pg_temp.id('pac1');
insert into t_res (prueba, ok) select 'A sí actualiza datos clínicos', height = 170 from customers where id = pg_temp.id('pac1');
update appointments set status = 'completed', consulta_ended_at = now() where customer_id = pg_temp.id('pac1') and status <> 'confirmed';
reset role;
select pg_temp.soy(pg_temp.id('docB')); set local role authenticated;
insert into t_res (prueba, ok) select 'B no ve paciente, nota, receta ni historia de A', not exists (select 1 from customers where id = pg_temp.id('pac1')) and not exists (select 1 from consulta_notes where customer_id = pg_temp.id('pac1'))
  and not exists (select 1 from prescriptions where customer_id = pg_temp.id('pac1')) and not exists (select 1 from historia_clinica where customer_id = pg_temp.id('pac1'));
do $$ begin perform * from pos_search_customers('Paciente'); insert into t_res (prueba, ok) values ('B no usa el buscador de clientes del POS', false); exception when others then insert into t_res (prueba, ok, detalle) values ('B no usa el buscador de clientes del POS', true, sqlerrm); end $$;
reset role;
-- in-store doctor (org staff): same rule
select pg_temp.soy(pg_temp.id('docStore')); set local role authenticated;
insert into t_res (prueba, ok, detalle) select 'médico de sucursal nuevo no ve pacientes ajenos', count(*) = 0, count(*)::text from customers where profile_id is distinct from pg_temp.id('docStore');
insert into t_res (prueba, ok, detalle) select 'médico de sucursal sí ve inventario', count(*) > 0, count(*)::text from inventory;
insert into customers (org_id, full_name, email) values (pg_temp.id('org'), 'Registrado por médico', 'r@prueba.invalid');
insert into t_res (prueba, ok) select 'médico registra paciente y lo sigue viendo', exists (select 1 from customers where full_name = 'Registrado por médico');
insert into appointments (org_id, customer_id, doctor_id, appointment_date, status) select org_id, id, pg_temp.id('docStore'), now(), 'confirmed' from customers where full_name = 'Registrado por médico';
do $$ begin perform * from pos_search_customers('a'); insert into t_res (prueba, ok) values ('médico de sucursal no usa buscador POS', false); exception when others then insert into t_res (prueba, ok) values ('médico de sucursal no usa buscador POS', true); end $$;
reset role;
select pg_temp.soy(pg_temp.id('admin')); set local role authenticated;
insert into t_res (prueba, ok, detalle) select 'admin ve a todos', (select count(*) from customers) > 90 and (select count(*) from sales) > 0, (select count(*)::text from customers);
insert into t_res (prueba, ok, detalle) select 'admin usa buscador POS', count(*) > 0, count(*)::text from pos_search_customers('a');
reset role; select set_config('request.jwt.claims', '', true);

insert into t_res (prueba, ok, detalle) select 'consulta completada = $50 al médico', count(*) = 1 and min(monto) = 50, min(monto)::text from tele_payout_items where consult_id = pg_temp.id('con_pac1') and tipo = 'consulta';
-- paid orders
do $$
declare v_inv record; o1 uuid; o2 uuid; r jsonb;
begin
  select id, name, quantity, price into v_inv from inventory where quantity >= 3 and coalesce(expiration_date, '2099-01-01') > current_date and controlled_group is null and coalesce(item_type,'product') = 'product' limit 1;
  insert into t_ids values ('inv', v_inv.id);
  r := jsonb_build_array(jsonb_build_object('inventory_id', v_inv.id, 'name', v_inv.name, 'cantidad', 2, 'precio', 100, 'receta', true));
  insert into tele_orders (org_id, consult_id, customer_id, doctor_id, oferta, tipo, prescription_id, nombre, renglones, subtotal, envio, total, cp, estado, stripe_payment_intent)
  select pg_temp.id('org'), pg_temp.id('con_pac1'), pg_temp.id('pac1'), pg_temp.id('docA'), 'zz_prueba', 'paquete', (select id from prescriptions where customer_id = pg_temp.id('pac1')), 'P', r, 1000, 0, 1000, '06700', 'por_pagar', 'pi_1' returning id into o1;
  insert into tele_orders (org_id, consult_id, customer_id, doctor_id, oferta, tipo, nombre, renglones, subtotal, envio, total, cp, estado, stripe_payment_intent)
  select pg_temp.id('org'), pg_temp.id('con_pac1'), pg_temp.id('pac1'), pg_temp.id('docA'), 'zz_prueba', 'receta', 'P', r, 200, 50, 250, '06700', 'por_pagar', 'pi_2' returning id into o2;
  begin perform tele_marcar_pagado(o1, 'pi_1', 999); insert into t_res (prueba, ok) values ('monto distinto se rechaza', false);
  exception when others then insert into t_res (prueba, ok, detalle) values ('monto distinto se rechaza', sqlerrm = 'MONTO_NO_COINCIDE', sqlerrm); end;
  perform tele_marcar_pagado(o1, 'pi_1', 1000); perform tele_marcar_pagado(o1, 'pi_1', 1000);
  insert into t_res (prueba, ok, detalle) select 'pago crea UNA venta con total correcto', count(*) = 1 and sum(s.total) = 1000 and (select sum(price*quantity) from sale_items where sale_id = min(s.id::text)::uuid) = 1000, sum(s.total)::text from sales s where s.customer_id = pg_temp.id('pac1');
  insert into t_res (prueba, ok, detalle) select 'descuenta existencias', quantity = v_inv.quantity - 2, quantity::text from inventory where id = v_inv.id;
  perform tele_marcar_pagado(o2, 'pi_2', 250);
  insert into t_res (prueba, ok, detalle) select 'comisión 10% solo en la primera venta', count(*) = 1 and sum(monto) = 100, sum(monto)::text from tele_payout_items where tipo = 'comision' and paciente_clave = 'pac1@prueba.invalid';
  update tele_orders set entrega = 'en_camino' where id = o2;
  begin perform tele_reembolsado(o2, 're_2'); insert into t_res (prueba, ok) values ('no hay reembolso después de enviar', false);
  exception when others then insert into t_res (prueba, ok, detalle) values ('no hay reembolso después de enviar', sqlerrm = 'YA_ENVIADO', sqlerrm); end;
  perform tele_reembolsado(o1, 're_1');
  insert into t_res (prueba, ok, detalle) select 'reembolso regresa existencias y revierte comisión', (select quantity from inventory where id = v_inv.id) = v_inv.quantity - 2 and sum(monto) = 0, sum(monto)::text from tele_payout_items where tipo in ('comision','ajuste') and order_id = o1;
end $$;
-- package without products (consultation and plans): one sale, nothing to pack, commission and refund
do $$ declare o uuid; begin
  insert into tele_orders (org_id, consult_id, customer_id, doctor_id, oferta, tipo, nombre, renglones, subtotal, envio, total, estado, stripe_payment_intent)
  select pg_temp.id('org'), pg_temp.id('con_pac2'), pg_temp.id('pac2'), pg_temp.id('docB'), 'zz_prueba', 'paquete', 'Servicio', '[]', 1000, 0, 1000, 'por_pagar', 'pi_3' returning id into o;
  perform tele_marcar_pagado(o, 'pi_3', 1000);
  insert into t_res (prueba, ok, detalle) select 'servicio: pagado sin receta, dirección ni empaque', t.estado = 'pagado' and t.entrega = 'servicio' and t.faltantes = '[]' and s.total = 1000 and (select sum(price * quantity) from sale_items where sale_id = s.id) = 1000, t.entrega from tele_orders t join sales s on s.id = t.sale_id where t.id = o;
  insert into t_res (prueba, ok) select 'servicio: comisión al médico', exists (select 1 from tele_payout_items where order_id = o and monto = 100);
  perform tele_reembolsado(o, 're_3');
  insert into t_res (prueba, ok) select 'servicio: se puede devolver', estado = 'cancelado' and reembolso_estado = 'reembolsado' from tele_orders where id = o;
end $$;
insert into t_res (prueba, ok, detalle) select 'peso 1: activo, $1,000, sin receta ni productos', estado = 'activo' and precio = 1000 and not requiere_receta and not exists (select 1 from tele_package_items i where i.package_id = p.id), estado from tele_packages p where oferta = 'peso' and nivel = 1;
insert into t_res (prueba, ok, detalle) select 'peso 2: activo, $3,000, sin receta, suplementos vigentes y con existencia', estado = 'activo' and precio = 3000 and not requiere_receta and confirmar_suplementos
  and (select count(*) = 2 and bool_and(v.quantity >= i.cantidad and v.expiration_date > current_date and not i.es_receta) from tele_package_items i join inventory v on v.id = i.inventory_id where i.package_id = p.id), estado from tele_packages p where oferta = 'peso' and nivel = 2;
insert into t_res (prueba, ok, detalle) select 'peso 3: inactivo, sin precio, con receta y frío', estado = 'borrador' and precio is null and requiere_receta and cadena_frio and bloqueo is not null, estado from tele_packages where oferta = 'peso' and nivel = 3;
insert into t_res (prueba, ok) select 'sin orlistat en paquetes de peso', not exists (select 1 from tele_package_items i join tele_packages p on p.id = i.package_id join inventory v on v.id = i.inventory_id where p.oferta = 'peso' and v.name ilike '%orlistat%');
do $$ begin update tele_packages set bloqueo = null, estado = 'activo' where oferta = 'peso' and nivel = 3; insert into t_res (prueba, ok) values ('sin precio no se activa', false);
exception when check_violation then insert into t_res (prueba, ok) values ('sin precio no se activa', true); end $$;
-- returning patient: only their own doctor; booking respects it too
insert into tele_consults (org_id, token_hash, oferta, customer_id, email, telefono, ubicacion) values (pg_temp.id('org'), 'vuelve', 'zz_prueba', pg_temp.id('pac1'), 'pac1@prueba.invalid', '55', 'CDMX');
insert into t_ids select 'con_vuelve', id from tele_consults where token_hash = 'vuelve';
insert into t_res (prueba, ok) select 'paciente que regresa: solo su médico', tele_puede_tomar(pg_temp.id('con_vuelve'), pg_temp.id('docA')) and not tele_puede_tomar(pg_temp.id('con_vuelve'), pg_temp.id('docB'));
do $$ declare v timestamptz; a uuid; begin
  select min(inicio) into v from tele_slots_medico((now() at time zone 'America/Mexico_City')::date, 3) where doctor_id = pg_temp.id('docA');
  a := tele_agendar(pg_temp.id('con_vuelve'), v);
  insert into t_res (prueba, ok, detalle) select 'agenda con su médico', doctor_id = pg_temp.id('docA') and appointment_date = v, v::text from appointments where id = a;
  insert into t_res (prueba, ok) select 'el horario agendado deja de ofrecerse', not exists (select 1 from tele_slots_medico((v at time zone 'America/Mexico_City')::date, 1) where doctor_id = pg_temp.id('docA') and inicio = v);
end $$;
-- 3 minutes without a doctor
insert into tele_consults (org_id, token_hash, oferta, customer_id, email, telefono, ubicacion, estado, en_cola_desde, paciente_visto_at)
 values (pg_temp.id('org'), 'tarde', 'zz_prueba', pg_temp.id('pacNadie'), 'n@prueba.invalid', '55', 'CDMX', 'espera', now() - interval '181 seconds', now());
select tele_tick();
insert into t_res (prueba, ok, detalle) select 'a los 3 min: ofrecer cita y avisar al admin', estado = 'sin_medico' and aviso_admin_pendiente, estado from tele_consults where token_hash = 'tarde';
do $$ begin insert into doctor_efirma (profile_id, cer_base64, key_base64) values (pg_temp.id('docA'), 'x', 'LLAVE'); insert into t_res (prueba, ok) values ('la base rechaza guardar una llave privada', false);
exception when check_violation then insert into t_res (prueba, ok) values ('la base rechaza guardar una llave privada', true); end $$;
-- /consulta: time and contact saved before the patient data
update tele_settings set modo_sin_medico = true where org_id = pg_temp.id('org');
do $$ declare v timestamptz; r1 uuid; r2 uuid; begin
  select min(inicio) into v from tele_slots_publicos(pg_temp.id('org'));
  insert into tele_consults (org_id, token_hash, oferta, customer_id, email, telefono, ubicacion, datos_pendientes) values (pg_temp.id('org'), 'res1', 'zz_prueba', pg_temp.id('pac1'), 'r1@prueba.invalid', '55', '', true) returning id into r1;
  insert into tele_consults (org_id, token_hash, oferta, customer_id, email, telefono, ubicacion, datos_pendientes) values (pg_temp.id('org'), 'res2', 'zz_prueba', pg_temp.id('pac2'), 'r2@prueba.invalid', '55', '', true) returning id into r2;
  perform tele_reservar(r1, v);
  insert into t_res (prueba, ok, detalle) select 'solicitud sin datos: guardada por confirmar', estado = 'agendada' and por_confirmar and datos_pendientes and programada = v and appointment_id is null, v::text from tele_consults where id = r1;
  insert into t_res (prueba, ok) select 'el horario pedido deja de ofrecerse', not exists (select 1 from tele_slots_publicos(pg_temp.id('org')) where inicio = v);
  begin perform tele_reservar(r2, v); insert into t_res (prueba, ok) values ('un horario, una solicitud', false);
  exception when others then insert into t_res (prueba, ok, detalle) values ('un horario, una solicitud', sqlerrm = 'HORARIO_OCUPADO', sqlerrm); end;
  begin update tele_consults set estado = 'espera' where id = r1; insert into t_res (prueba, ok) values ('sin datos ni consentimientos no hay sala de espera', false);
  exception when check_violation then insert into t_res (prueba, ok) values ('sin datos ni consentimientos no hay sala de espera', true); end;
end $$;
-- own tracking
do $$ declare a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); c uuid := gen_random_uuid(); o uuid := pg_temp.id('org'); j jsonb; f text; begin
  perform tele_registrar_eventos(o, 'k', a, 'zz_camp', 'x', false, '[{"t":"vista","e":"botones"},{"t":"paso","e":"horario"},{"t":"toque","e":"dia_2","p":"horario"},{"t":"error","e":"js:navigation_performance_logger_android:1"}]');
  perform tele_registrar_eventos(o, 'k', b, 'zz_camp', 'x', true, '[{"t":"vista","e":"pagina"},{"t":"logro","e":"datos"}]');
  perform tele_registrar_eventos(o, 'k', c, 'zz_camp', 'x', false, '[{"t":"vista","e":"pagina"},{"t":"toque","e":"cookies_rechazar"}]');
  perform tele_registrar_eventos(o, 'k', c, 'zz_camp', 'x', false, '[{"t":"toque","e":"dia_2"}]');
  insert into t_res (prueba, ok) select 'rechazar: borra lo enviado y no guarda más', count(*) = 1 and bool_and(elemento = 'cookies_rechazar' and campana is null) from tele_eventos where sesion = c;
  perform tele_registrar_eventos(o, 'k', gen_random_uuid(), 'zz_camp', null, false, '[{"t":"vista","e":"botones"}]', '{"dispositivo":"movil","navegador":"instagram","referente":"l.instagram.com","visita":"nueva"}');
  perform tele_registrar_eventos(o, 'k', gen_random_uuid(), 'zz_camp', null, false, '[{"t":"vista","e":"pagina"},{"t":"paso","e":"horario"},{"t":"paso","e":"contacto"}]');
  insert into tele_leads (org_id, nombre, telefono, origen, es_prueba) values (o, 'Prueba', '56', '{"utm_campaign":"zz_camp"}', true);
  insert into tele_leads (id, org_id, nombre, telefono, email, origen) values (b, o, 'Prueba', '55', 'r1@prueba.invalid', '{"utm_campaign":"zz_camp","dispositivo":"movil"}');
  update tele_consults set lead_id = b, gestion = 'no_asistio', correo_admin = 'enviado', correo_paciente = 'fallo' where token_hash = 'res1';
  j := tele_embudo_completo(o, now() - interval '1 hour', now() + interval '1 hour', 'zz_camp');
  insert into t_res (prueba, ok, detalle) values ('embudo: página y solicitudes, sin pruebas ni rechazos', (select string_agg(p || ':' || t, ',' order by p) from (select (x->>'paso')::int p, sum((x->>'n')::int) t from jsonb_array_elements(j->'detalle') x group by 1) y) = '1:2,2:1,3:1,4:1,5:1,7:1,10:1,11:1' and j->'errores' = '[]' and j->'anterior' = '{"visitas":1,"vieron":1,"eligieron":1}' and (j->>'rechazaron')::int >= 1 and j->'correos'->>'paciente_fallo' = '1', (j->'detalle')::text);
  update tele_leads set quiere_ahora_at = now() where id = b;
  j := tele_embudo_completo(o, now() - interval '1 hour', now() + interval '1 hour', 'zz_camp');
  insert into t_res (prueba, ok) values ('embudo: cuántos pidieron consulta ahora', j->'eleccion' = '{"ahora":1,"despues":0}' and (select toco_ahora from tele_embudo(o) where campana = 'zz_camp') = 1);
  insert into tele_fila (id, org_id, campana, estado, visto_at, nombre_at, sin_medir, es_prueba) values
    (gen_random_uuid(), o, 'zz_camp', 'esperando', now(), now(), false, false), (gen_random_uuid(), o, 'zz_camp', 'esperando', now() - interval '1 minute', null, false, false), (gen_random_uuid(), o, 'zz_camp', 'salio', now(), null, false, false),
    (gen_random_uuid(), o, 'zz_camp', 'agotada', now(), null, false, false), (gen_random_uuid(), o, 'zz_camp', 'datos', now(), null, false, false), (gen_random_uuid(), o, 'zz_camp', 'tomada', now(), null, false, false),
    (gen_random_uuid(), o, 'zz_camp', 'datos', now(), null, true, false), (gen_random_uuid(), o, 'zz_camp', 'datos', now(), null, false, true);
  j := tele_embudo_completo(o, now() - interval '1 hour', now() + interval '1 hour', 'zz_camp');
  insert into t_res (prueba, ok) values ('embudo: la fila, sin pruebas ni rechazos', j->'fila' = '{"entraron":6,"nombre":1,"tomadas":1,"tres":2,"datos":1,"esperando":1,"salieron":2}');
  insert into t_res (prueba, ok) select 'fila: público y cuentas sin acceso a la tabla', bool_and(not has_table_privilege(r, 'public.tele_fila', p)) and (select relrowsecurity from pg_class where oid = 'public.tele_fila'::regclass) from unnest(array['anon','authenticated']) r, unnest(array['select','insert','update','delete']) p;
  j := tele_embudo_completo(o, now() - interval '1 hour', now() + interval '1 hour', 'zz_camp', 'movil');
  insert into t_res (prueba, ok) select 'embudo: filtro por dispositivo', sum((x->>'n')::int) filter (where x->>'paso' = '1') = 1 from jsonb_array_elements(j->'detalle') x;
  insert into rate_limit_events (bucket, key) select 'tele-evento', 'lleno' from generate_series(1, 300);
  insert into t_res (prueba, ok) values ('eventos: límite por conexión', tele_registrar_eventos(o, 'lleno', gen_random_uuid(), null, null, false, '[{"t":"vista","e":"pagina"}]') = 0);
  begin insert into tele_eventos (org_id, sesion, tipo, elemento) values (o, a, 'toque', 'ana@correo.com'); insert into t_res (prueba, ok) values ('eventos: no acepta un correo', false);
  exception when check_violation then insert into t_res (prueba, ok) values ('eventos: no acepta un correo', true); end;
  insert into t_res (prueba, ok) select 'eventos: público y cuentas sin acceso a la tabla', bool_and(not has_table_privilege(r, 'public.tele_eventos', p)) from unnest(array['anon','authenticated']) r, unnest(array['select','insert','update','delete']) p;
  insert into t_res (prueba, ok) select 'funciones nuevas solo para el servidor', count(*) = 4 and bool_and(not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute') and has_function_privilege('service_role', p.oid, 'execute'))
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('tele_slots_publicos','tele_reservar','tele_registrar_eventos','tele_embudo_completo');
end $$;
-- Messenger reminders
do $$ declare o uuid := pg_temp.id('org'); ms bigint := (extract(epoch from now()) * 1000)::bigint; m tele_msj; j jsonb; x record; d date := '2026-03-10'; z text := 'America/Mexico_City'; medio timestamptz := (now() at time zone 'America/Mexico_City')::date + time '18:00' at time zone 'America/Mexico_City';
  ev text := '[{"p":"%s","t":"%s","at":%s,"consulta":%s}]'; begin
  insert into t_res (prueba, ok) values
    ('msj: horario normal', tele_msj_cuando((d + time '10:00') at time zone z, 3) = (d + time '13:00') at time zone z),
    ('msj: 10 pm pasa a 8 am', tele_msj_cuando((d + time '19:30') at time zone z, 3) = (d + 1 + time '08:00') at time zone z and tele_msj_cuando((d + time '23:30') at time zone z, 3) = (d + 1 + time '08:00') at time zone z),
    ('msj: 20 h de madrugada pasa a 8 am si cabe', tele_msj_cuando((d + time '10:00') at time zone z, 20) = (d + 1 + time '08:00') at time zone z),
    ('msj: si a las 8 am ya pasaron 24 h, se omite', tele_msj_cuando((d + time '07:00') at time zone z, 20) is null and tele_msj_cuando((d + time '02:30') at time zone z, 20) is null),
    ('msj: apagado de fábrica', (select column_default = 'false' from information_schema.columns where table_name = 'tele_settings' and column_name = 'msj_activo'));
  delete from tele_msj; update tele_settings set msj_activo = false;
  perform tele_msj_eventos(format(ev, '900000001', 'mensaje', ms - 60000, 'false')::jsonb); select * into m from tele_msj;
  insert into t_res (prueba, ok) values ('msj: un mensaje abre el chat', m.origen = 'mensaje' and m.codigo ~ '^[A-Za-z0-9]{12}$' and m.persona <> '900000001');
  perform tele_msj_eventos(format(ev, '900000001', 'mensaje', ms - 50000, 'false')::jsonb);
  insert into t_res (prueba, ok) select 'msj: dos líneas seguidas siguen siendo la apertura', cancelado_at is null and inicio_at > m.inicio_at from tele_msj;
  perform tele_msj_eventos(format(ev, '900000001', 'pagina', ms - 40000, 'true')::jsonb); perform tele_msj_eventos(format(ev, '900000001', 'mensaje', ms - 50000, 'false')::jsonb);
  insert into t_res (prueba, ok) select 'msj: evento repetido no cancela', cancelado_at is null from tele_msj;
  perform tele_msj_eventos(format(ev, '900000001', 'mensaje', ms - 30000, 'false')::jsonb);
  insert into t_res (prueba, ok) select 'msj: contestar cancela', motivo = 'respondio' from tele_msj;
  perform tele_msj_eventos(format(ev, '900000001', 'lead', ms - 20000, 'false')::jsonb);
  insert into t_res (prueba, ok) select 'msj: terminar el formulario vuelve a empezar', cancelado_at is null and origen = 'lead' from tele_msj;
  perform tele_msj_eventos(format(ev, '900000001', 'alto', ms - 10000, 'false')::jsonb); perform tele_msj_eventos(format(ev, '900000001', 'lead', ms - 5000, 'false')::jsonb);
  insert into t_res (prueba, ok) select 'msj: ALTO es definitivo', baja_at is not null and motivo = 'alto' from tele_msj;
  perform tele_msj_eventos(format(ev, '900000002', 'pagina', ms, 'false')::jsonb); perform tele_msj_eventos(format(ev, '900000003', 'pagina', ms, 'true')::jsonb);
  insert into t_res (prueba, ok) select 'msj: la Página solo abre chat con el enlace', count(*) = 2 from tele_msj;
  -- sending: 6 pm Mexico City as "now"
  delete from tele_msj;
  insert into tele_msj (org_id, persona, psid, origen, inicio_at, motivo, cancelado_at, baja_at, es_prueba) values
    (o, repeat('1', 64), '900000011', 'mensaje', medio - interval '3 hours 1 minute', null, null, null, false), (o, repeat('2', 64), '900000012', 'mensaje', medio - interval '2 hours 50 minutes', null, null, null, false),
    (o, repeat('3', 64), '900000013', 'mensaje', medio - interval '20 hours 5 minutes', null, null, null, false), (o, repeat('4', 64), '900000014', 'mensaje', medio - interval '24 hours 1 minute', null, null, null, false),
    (o, repeat('5', 64), '900000015', 'mensaje', medio - interval '3 hours 1 minute', 'respondio', now(), null, false), (o, repeat('6', 64), '900000016', 'mensaje', medio - interval '3 hours 1 minute', 'alto', now(), now(), false),
    (o, repeat('7', 64), '900000017', 'prueba', medio - interval '3 hours 1 minute', null, null, null, true), (o, repeat('8', 64), '900000018', 'mensaje', medio - interval '8 hours', null, null, null, false);
  insert into t_res (prueba, ok) select 'msj: apagado no envía', count(*) = 0 from tele_msj_reclama(false, medio);
  update tele_settings set msj_activo = true;
  insert into t_res (prueba, ok) select 'msj: de noche no envía', count(*) = 0 from tele_msj_reclama(false, medio + interval '4 hours');
  insert into t_res (prueba, ok, detalle) select 'msj: solo a quien toca', string_agg(q.psid || ':' || q.n, ',' order by q.psid) = '900000011:1,900000013:2', string_agg(q.psid || ':' || q.n, ',') from tele_msj_reclama(false, medio) q;
  insert into t_res (prueba, ok) select 'msj: cada recordatorio una vez', count(*) = 0 from tele_msj_reclama(false, medio);
  insert into t_res (prueba, ok) select 'msj: la prueba solo toca chats de prueba', count(*) = 2 and bool_and(q.psid = '900000017') from tele_msj_reclama(true, medio) q;
  update tele_msj set r1_estado = 'enviado' where r1_at is not null; update tele_msj set r2_estado = 'enviado' where r2_at is not null;
  perform tele_msj_sitio((select codigo from tele_msj where psid = '900000011'), 1, 'toque', true); perform tele_msj_sitio((select codigo from tele_msj where psid = '900000013'), 2, 'cita', true);
  insert into t_res (prueba, ok) select 'msj: tocar no cancela, pedir cita sí', bool_or(psid = '900000011' and cancelado_at is null) and bool_or(psid = '900000013' and motivo = 'cita') from tele_msj;
  j := tele_msj_embudo(o, medio - interval '1 minute', medio + interval '1 minute');
  insert into t_res (prueba, ok, detalle) values ('msj: conteos del embudo, sin pruebas', j->'recordatorios' = '[{"n":1,"enviados":1,"fallaron":0,"tocaron":1,"fila":0,"datos":0,"citas":0},{"n":2,"enviados":1,"fallaron":0,"tocaron":1,"fila":0,"datos":0,"citas":1}]', (j->'recordatorios')::text);
  perform tele_msj_sitio((select codigo from tele_msj where psid = '900000018'), 1, 'fila', false);
  insert into t_res (prueba, ok) select 'msj: rechazó cookies, cancela sin contar', motivo = 'sitio' and toque1_at is null and fila_at is null from tele_msj where psid = '900000018';
  insert into t_res (prueba, ok) select 'msj: público y cuentas sin acceso', bool_and(not has_table_privilege(r, 'public.tele_msj', p)) from unnest(array['anon','authenticated']) r, unnest(array['select','insert','update','delete']) p;
  insert into t_res (prueba, ok) select 'msj: funciones solo para el servidor', count(*) = 6 and bool_and(not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'tele\_msj\_%';
end $$;

-- «Ver doctor ahora»: data after the call
do $$
declare o uuid := pg_temp.id('org'); k uuid; c uuid; a uuid; d uuid := pg_temp.id('docA'); m text;
begin
  insert into customers (org_id, full_name, phone) values (o, 'Prueba Rápida', '5500000099') returning id into k;
  insert into tele_consults (org_id, token_hash, oferta, customer_id, telefono, ubicacion, datos_pendientes, datos_despues, es_prueba) values (o, 'rapida', 'zz_prueba', k, '5500000099', '', true, true, true) returning id into c;
  insert into t_res (prueba, ok) values ('rápida: entra sin correo', true);
  begin insert into tele_consults (org_id, token_hash, oferta, customer_id, telefono, ubicacion) values (o, 'sincorreo', 'zz_prueba', k, '55', 'x'); m := 'pasó'; exception when check_violation then m := 'no'; end;
  insert into t_res (prueba, ok, detalle) values ('rápida: sin correo solo mientras faltan datos', m = 'no', m);
  insert into appointments (org_id, customer_id, doctor_id, appointment_date, status, type, service) values (o, k, d, now(), 'in_consulta', 'video', 'telesalud') returning id into a;
  update tele_consults set estado = 'aceptada', doctor_id = d, appointment_id = a where id = c;
  insert into t_res (prueba, ok) select 'rápida: la llamada no exige los datos', estado = 'aceptada' and datos_pendientes from tele_consults where id = c;
  begin insert into prescriptions (org_id, customer_id, doctor_id, appointment_id, patient_name, doctor_name, medication, prescription_date) values (o, k, d, a, 'x', 'x', 'x', current_date); m := 'pasó'; exception when others then m := sqlerrm; end;
  insert into t_res (prueba, ok, detalle) values ('rápida: receta sin edad ni sexo se rechaza', m like 'Captura la edad y el sexo%', m);
  update tele_consults set edad_referida = 40 where id = c; update customers set sexo = 'M' where id = k;
  begin insert into prescriptions (org_id, customer_id, doctor_id, appointment_id, patient_name, doctor_name, medication, prescription_date) values (o, k, d, a, 'x', 'x', 'x', current_date); m := 'pasó'; exception when others then m := sqlerrm; end;
  insert into t_res (prueba, ok, detalle) values ('rápida: con edad y sexo se emite', m = 'pasó', m);
  update tele_consults set menor_at = now() where id = c;
  begin update prescriptions set signature = 'x' where customer_id = k; m := 'pasó'; exception when others then m := sqlerrm; end;
  insert into t_res (prueba, ok, detalle) values ('rápida: menor sin tutor, no se firma', m like 'El paciente es menor de edad%', m);
  begin update tele_consults set edad_referida = 17 where id = c; m := 'pasó'; exception when check_violation then m := 'no'; end;
  insert into t_res (prueba, ok, detalle) values ('rápida: edad de menor no se guarda', m = 'no', m);
  insert into t_res (prueba, ok) select 'planes: columnas en la nota y en el cierre automático', count(*) = 2 and (select prosrc like '%planAlimentacion%' and prosrc like '%planEjercicio%' from pg_proc where proname = 'finalize_expired_consulta_drafts') from information_schema.columns where table_schema = 'public' and table_name = 'consulta_notes' and column_name in ('plan_alimentacion', 'plan_ejercicio');
end $$;
-- monthly orders, delivery area, reminder opt-out
do $$
declare o uuid := pg_temp.id('org'); k uuid; c uuid; p uuid; s uuid; x uuid; m text; mal text;
begin
  insert into customers (org_id, full_name, phone) values (o, 'Prueba Mensual', '5500000098') returning id into k;
  insert into tele_consults (org_id, token_hash, oferta, customer_id, telefono, ubicacion, email, es_prueba) values (o, 'mensual', 'zz_prueba', k, '5500000098', 'x', 'mensual@prueba.invalid', true) returning id into c;
  insert into tele_packages (oferta, nivel, nombre, precio) values ('zz_prueba', 2, 'Mensual', 100) returning id into p;
  insert into tele_subscriptions (org_id, consult_id, customer_id, package_id, precio, dias, proximo_cobro, vence, stripe_customer_id, stripe_payment_method, consentimiento_texto, consentimiento_at)
    values (o, c, k, p, 100, 30, now(), current_date + 90, 'cus', 'pm', 'x', now()) returning id into s;
  insert into tele_orders (org_id, consult_id, customer_id, oferta, tipo, package_id, subscription_id, mes, nombre, renglones, subtotal, total, estado, cp)
    values (o, c, k, 'zz_prueba', 'renovacion', p, s, 2, 'Mensual (mes 2)', '[]', 100, 100, 'por_pagar', '53000') returning id into x;
  begin insert into tele_orders (org_id, consult_id, customer_id, oferta, tipo, package_id, subscription_id, mes, nombre, renglones, subtotal, total, estado) values (o, c, k, 'zz_prueba', 'renovacion', p, s, 2, 'y', '[]', 100, 100, 'por_pagar'); m := 'pasó'; exception when unique_violation then m := 'no'; end;
  insert into t_res (prueba, ok, detalle) values ('mensual: un pedido por mes', m = 'no', m);
  update tele_orders set stripe_payment_intent = 'pi_mensual' where id = x;
  perform tele_marcar_pagado(x, 'pi_mensual', 100);
  insert into t_res (prueba, ok, detalle) select 'mensual: aviso a cada administrador, con el mes', count(*) > 0 and bool_and(title like 'Pedido mensual%' and message like '%mes 2%'), max(message) from notifications where related_id = x;
  foreach m in array array['01000', '16999', '52760', '52799', '52900', '52999', '53000', '53999', '54000', '54199'] loop
    begin update tele_orders set cp = m where id = x; exception when check_violation then mal := concat_ws(',', mal, m); end; end loop;
  foreach m in array array['00999', '17000', '50000', '52759', '52800', '52899', '54200', '55000', '57000', '64000', '5300'] loop
    begin update tele_orders set cp = m where id = x; mal := concat_ws(',', mal, m); exception when check_violation then null; end; end loop;
  insert into t_res (prueba, ok, detalle) values ('zona de entrega: límites', mal is null, mal);
  insert into t_res (prueba, ok) select 'bajas de correo: cerradas al navegador', relrowsecurity and not has_table_privilege('anon', oid, 'select,insert,update,delete') and not has_table_privilege('authenticated', oid, 'select,insert,update,delete') from pg_class where relname = 'tele_correo_bajas';
end $$;
-- leads: one owner, 72 hours, hidden from the rest, lists out of the funnel
do $$
declare o uuid := pg_temp.id('org'); a uuid := pg_temp.id('docA'); b uuid := pg_temp.id('docB'); ad uuid := pg_temp.id('admin'); l uuid; m text; antes text; v_l uuid; v timestamptz; c uuid := gen_random_uuid(); ap uuid;
begin
  insert into tele_leads (org_id, nombre, telefono) values (o, 'Prueba Lead', '5500000097') returning id into l;
  update tele_leads set email = 'lead@prueba.invalid' where id = l; perform tele_lead_accion(o, l, ad, true, 'nota', 'Mejor al 55 0000-0097 o lead@prueba.invalid, tarde');
  insert into t_res (prueba, ok, detalle) select 'leads: disponible sin celular ni correo', x::text !~ '0097|lead@' and x.nombre = 'Prueba Lead' and x.nota like 'Mejor al %oculto% tarde', x.nota from tele_leads_lista(o, a) x where x.id = l;
  insert into t_res (prueba, ok) select 'leads: historial sin celular ni correo', count(*) > 0 and bool_and(coalesce(texto, '') !~ '0097|lead@') from tele_lead_historia(o, l, a);
  insert into t_res (prueba, ok) select 'leads: el administrador sí los ve', x.telefono = '5500000097' and x.email = 'lead@prueba.invalid' and x.nota like '%0097%' from tele_leads_lista(o) x where x.id = l;
  perform tele_lead_accion(o, l, a, false, 'tomar');
  insert into t_res (prueba, ok) select 'leads: al tomarlo se ven', x.telefono = '5500000097' and x.email = 'lead@prueba.invalid' from tele_leads_lista(o, a) x where x.id = l;
  begin perform tele_lead_accion(o, l, b, false, 'tomar'); m := 'pasó'; exception when others then m := sqlerrm; end;
  insert into t_res (prueba, ok, detalle) values ('leads: un solo responsable', m = 'TOMADO', m);
  insert into t_res (prueba, ok) values ('leads: el otro médico no lo recibe', not exists (select 1 from tele_leads_lista(o, b) x where x.id = l) and exists (select 1 from tele_leads_lista(o, a) x where x.id = l and x.tomado_id = a));
  update tele_lead_seguimiento set tomado_at = now() - interval '71 hours' where telefono = '5500000097' returning tomado_at into v;
  perform tele_lead_accion(o, l, a, false, 'contacto', 'llamada'); perform tele_lead_accion(o, l, a, false, 'nota', 'Prueba'); perform tele_lead_accion(o, l, a, false, 'tomar');
  insert into t_res (prueba, ok) select 'leads: la actividad no extiende el plazo', tomado_at = v from tele_lead_seguimiento where telefono = '5500000097';
  update tele_lead_seguimiento set tomado_at = now() - interval '72 hours' where telefono = '5500000097';
  insert into t_res (prueba, ok) select 'leads: a las 72 h regresa con nota', x.tomado_id is null and x.nota = 'Prueba' and x.contacto_por is not null from tele_leads_lista(o, b) x where x.id = l;
  begin perform tele_agendar_lead(o, l, a, now() + interval '2 days', 'lead@prueba.invalid', 'zz_prueba', c, 'lead'); m := 'pasó'; exception when others then m := sqlerrm; end;
  insert into t_res (prueba, ok, detalle) values ('leads: vencido no agenda', m = 'SIN_TOMAR', m);
  perform tele_lead_accion(o, l, b, false, 'tomar'); ap := tele_agendar_lead(o, l, b, now() + interval '40 days', 'lead@prueba.invalid', 'zz_prueba', c, 'lead');
  insert into t_res (prueba, ok) select 'leads: cita confirmada y datos pendientes', x.estado = 'agendada' and x.datos_pendientes and not x.por_confirmar and x.doctor_id = b and y.status = 'confirmed' and not exists (select 1 from tele_leads_lista(o) z where z.id = l) from tele_consults x join appointments y on y.id = x.appointment_id where x.id = c;
  update appointments set status = 'cancelled' where id = ap;
  insert into t_res (prueba, ok) select 'leads: cancelada, regresa sin responsable', x.tomado_id is null and x.regreso = 'cancelo' from tele_leads_lista(o, a) x where x.id = l;
  perform tele_lead_accion(o, l, a, false, 'tomar'); perform tele_lead_accion(o, l, a, false, 'estado', 'no_interesa');
  begin perform tele_lead_accion(o, l, ad, true, 'asignar', a::text); m := 'pasó'; exception when others then m := sqlerrm; end;
  insert into t_res (prueba, ok, detalle) values ('leads: no le interesa, no regresa', m = 'NO_INTERESA' and not exists (select 1 from tele_leads_lista(o, a) x where x.id = l) and exists (select 1 from tele_leads_lista(o) x where x.id = l), m);
  insert into tele_leads (org_id, nombre, telefono) select o, 'Prueba ' || g, '55000001' || g from generate_series(10, 21) g;
  for v_l in select id from tele_leads where telefono between '5500000110' and '5500000119' loop perform tele_lead_accion(o, v_l, b, false, 'tomar'); end loop;
  select id into v_l from tele_leads where telefono = '5500000120';
  begin perform tele_lead_accion(o, v_l, b, false, 'tomar'); m := 'pasó'; exception when others then m := sqlerrm; end;
  insert into t_res (prueba, ok, detalle) values ('leads: máximo 10 por médico', m = 'MAXIMO', m);
  perform tele_lead_accion(o, v_l, ad, true, 'asignar', b::text);
  insert into t_res (prueba, ok, detalle) select 'leads: el administrador asigna más de 10', count(*) = 11, count(*)::text from tele_leads_lista(o, b) x where x.tomado_id = b;
  select string_agg(x::text, ';') || tele_embudo_completo(o, now() - interval '30 days', now() + interval '1 day')::text into antes from tele_embudo(o) x;
  insert into t_res (prueba, ok) values ('leads: lista subida, sin repetidos', tele_leads_importar(o, ad, '[{"nombre":"Lista","telefono":"5500000096"},{"nombre":"Lista","telefono":"5500000096"},{"nombre":"Ya","telefono":"5500000097"}]') = 1);
  insert into t_res (prueba, ok) select 'leads: la lista no cambia el embudo', antes = string_agg(x::text, ';') || tele_embudo_completo(o, now() - interval '30 days', now() + interval '1 day')::text from tele_embudo(o) x;
  insert into t_res (prueba, ok, detalle) select 'leads: cerrado al navegador', count(*) = 0, string_agg(n, ', ') from (
    select p.oid::regprocedure::text from pg_proc p where p.proname ~ '^tele_(lead|agendar_lead|sin_contacto)' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
    union all select r.relname from pg_class r where r.relname in ('tele_leads', 'tele_lead_seguimiento', 'tele_lead_historial') and (not r.relrowsecurity or has_table_privilege('anon', r.oid, 'select,insert,update,delete') or has_table_privilege('authenticated', r.oid, 'select,insert,update,delete'))) x(n);
  -- emails around a visit
  delete from appointments where doctor_id in (a, b) and appointment_date > now(); update tele_consults set estado = 'cancelada' where estado = 'agendada';
  insert into customers (org_id, full_name, phone) values (o, 'Prueba Correos', '5500000131') returning id into v_l;
  insert into tele_consults (org_id, token_hash, oferta, customer_id, email, telefono, ubicacion, estado, por_confirmar, programada, doctor_id, datos_pendientes, es_prueba)
    select o, 'correo' || g, (select slug from tele_offers limit 1), v_l, 'p' || g || '@prueba.invalid', '5500000131', '', case when g = 5 then 'cancelada' else 'agendada' end, g in (2, 7), now() + case when g = 6 then interval '30 hours' else interval '23 hours 50 minutes' end, case when g not in (2, 7) then a end, true, g in (4, 7) from generate_series(1, 7) g;
  insert into t_res (prueba, ok, detalle) select 'correos: recién agendada no recibe el de 24 h', count(*) = 0, count(*)::text from tele_reclama_24h() x join tele_consults c on c.id = x.consult_id where c.customer_id = v_l;
  update tele_consults set hora_fijada_at = now() - interval '3 days', medico_fijado_at = now() - interval '3 days', medico_avisado = doctor_id where customer_id = v_l;
  update tele_consults set medico_fijado_at = now() where token_hash = 'correo3';
  insert into t_res (prueba, ok, detalle) select 'correos: 24 h solo con médico, sin pruebas ni canceladas', string_agg(c.token_hash || x.para, ',' order by x.para) = 'correo1medico,correo1paciente', string_agg(c.token_hash || x.para, ',') from tele_reclama_24h() x join tele_consults c on c.id = x.consult_id where c.customer_id = v_l;
  insert into t_res (prueba, ok) select 'correos: 24 h una sola vez', count(*) = 0 from tele_reclama_24h() x join tele_consults c on c.id = x.consult_id where c.customer_id = v_l;
  insert into t_res (prueba, ok, detalle) select 'correos: alerta sin médico, una', string_agg(c.token_hash, ',') = 'correo2', string_agg(c.token_hash, ',') from tele_reclama_sin_medico() x join tele_consults c on c.id = x.consult_id where c.customer_id = v_l;
  insert into t_res (prueba, ok) select 'correos: alerta no se repite', count(*) = 0 from tele_reclama_sin_medico() x join tele_consults c on c.id = x.consult_id where c.customer_id = v_l;
  update tele_consults set doctor_id = b where token_hash in ('correo1', 'correo4', 'correo5');
  insert into t_res (prueba, ok, detalle) select 'correos: cambio de médico anotado', medico_fijado_at = now() and medico_avisado = a, medico_fijado_at::text from tele_consults where token_hash = 'correo1';
  select count(*)::text || (select count(*) from tele_reclama_medico((select id from tele_consults where token_hash = 'correo1'))) || (select count(*) from tele_reclama_medico((select id from tele_consults where token_hash = 'correo4'))) || (select count(*) from tele_reclama_medico((select id from tele_consults where token_hash = 'correo5'))) into m from tele_reclama_medico((select id from tele_consults where token_hash = 'correo1'));
  insert into t_res (prueba, ok, detalle) values ('correos: cambio de médico, una vez; no a prueba ni cancelada', m = '1000', m);
  insert into t_res (prueba, ok) select 'correos: cerrados al navegador', relrowsecurity and not has_table_privilege('anon', oid, 'select,insert,update,delete') and not has_table_privilege('authenticated', oid, 'select,insert,update,delete')
    and not exists (select 1 from pg_proc p where p.proname in ('tele_reclama_medico', 'tele_reclama_24h', 'tele_reclama_sin_medico', 'tele_reclama_recordatorio_5', 'tele_marca_cambios') and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) from pg_class where oid = 'tele_correos'::regclass;
end $$;
select n, prueba, ok, detalle from t_res order by ok, n;
rollback;
