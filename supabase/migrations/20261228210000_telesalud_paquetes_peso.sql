-- Weight loss packages redefined by the owner, and packages without products
-- (consultation and plans only) that can be recommended, paid, renewed and refunded.
begin;
-- A package without a price stays inactive.
alter table public.tele_packages alter column precio drop not null;
alter table public.tele_packages drop constraint if exists tele_packages_activo_con_precio;
alter table public.tele_packages add constraint tele_packages_activo_con_precio check (precio is not null or estado = 'borrador');
-- The doctor must confirm that the supplements suit the patient before recommending.
alter table public.tele_packages add column if not exists confirmar_suplementos boolean not null default false;
alter table public.tele_orders add column if not exists suplementos_confirmados_at timestamptz;
-- 'servicio' = paid, nothing to pack or ship
alter table public.tele_orders drop constraint if exists tele_orders_entrega_check;
alter table public.tele_orders add constraint tele_orders_entrega_check check (entrega in ('por_empacar','empacado','en_camino','entregado','en_sucursal','servicio'));

CREATE OR REPLACE FUNCTION public.tele_marcar_pagado(p_order uuid, p_intent text, p_monto numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o tele_orders; c tele_consults; r jsonb; v_inv record; v_sale uuid; v_cust record;
  v_faltan jsonb := '[]'::jsonb; v_qty integer; v_saca integer; v_suma numeric := 0; v_rx text; v_pct numeric; v_com boolean;
begin
  select * into o from tele_orders where id = p_order for update;
  if o.id is null then raise exception 'NO_EXISTE'; end if;
  if o.estado = 'pagado' or o.sale_id is not null then return false; end if; -- refunded orders are never re-opened
  if o.stripe_payment_intent is distinct from p_intent then raise exception 'PAGO_NO_CORRESPONDE'; end if;
  if round(p_monto, 2) <> round(o.total, 2) then raise exception 'MONTO_NO_COINCIDE'; end if;
  select * into c from tele_consults where id = o.consult_id;
  select full_name, curp into v_cust from customers where id = o.customer_id;
  select prescription_number into v_rx from prescriptions where id = o.prescription_id;

  insert into sales (org_id, location_id, customer_id, patient_name, patient_curp, payment_method,
                     subtotal, total, status, voided, timestamp, salesperson, salesperson_name)
  values (o.org_id, (select id from locations where org_id = o.org_id order by created_at limit 1), o.customer_id,
          v_cust.full_name, v_cust.curp, 'card', o.total, o.total, 'processing', false, now(), 'Telesalud', 'Telesalud')
  returning id into v_sale;

  for r in select value from jsonb_array_elements(o.renglones) loop
    v_qty := (r->>'cantidad')::integer;
    v_suma := v_suma + (r->>'precio')::numeric * v_qty;
    select id, name, quantity, expiration_date into v_inv from inventory where id = (r->>'inventory_id')::uuid for update;
    if v_inv.id is null or (v_inv.expiration_date is not null
         and v_inv.expiration_date < (now() at time zone 'America/Mexico_City')::date) then
      -- the payment already happened: record the line, flag it for the packer
      insert into sale_items (sale_id, name, quantity, price, requires_prescription, prescription_id, rx_number)
      values (v_sale, r->>'name', v_qty, (r->>'precio')::numeric, coalesce((r->>'receta')::boolean, false), o.prescription_id, v_rx);
      v_faltan := v_faltan || jsonb_build_object('name', r->>'name', 'faltan', v_qty);
      continue;
    end if;
    v_saca := case when o.tipo = 'laboratorio' then 0 else least(greatest(v_inv.quantity, 0), v_qty) end;
    insert into sale_items (sale_id, inventory_id, name, quantity, price, prescription_id, rx_number)
    values (v_sale, v_inv.id, v_inv.name, v_qty, (r->>'precio')::numeric,
            case when (r->>'receta')::boolean then o.prescription_id end,
            case when (r->>'receta')::boolean then v_rx end);
    if v_saca > 0 then
      update inventory set quantity = quantity - v_saca, sales_count = coalesce(sales_count, 0) + v_saca, updated_at = now() where id = v_inv.id;
      insert into inventory_movements (org_id, inventory_id, type, quantity_change, previous_quantity, new_quantity,
                                       reference_id, reference_type, reason, user_name)
      values (o.org_id, v_inv.id, 'sale', -v_saca, v_inv.quantity, v_inv.quantity - v_saca, v_sale, 'sale', v_inv.name, 'telesalud');
    end if;
    if v_saca < v_qty and o.tipo <> 'laboratorio' then
      v_faltan := v_faltan || jsonb_build_object('name', v_inv.name, 'faltan', v_qty - v_saca);
    end if;
  end loop;
  -- sale totals are recomputed from sale_items when the order is completed
  if o.subtotal - v_suma <> 0 then
    insert into sale_items (sale_id, name, quantity, price) values (v_sale, 'Programa mensual y seguimiento médico', 1, o.subtotal - v_suma);
  end if;
  if o.envio > 0 then
    insert into sale_items (sale_id, name, quantity, price) values (v_sale, 'Envío a domicilio CDMX', 1, o.envio);
  end if;
  insert into sale_payments (sale_id, payment_method, amount, reference_number) values (v_sale, 'card', o.total, p_intent);

  update tele_orders set estado = 'pagado', pagado_at = now(), sale_id = v_sale, faltantes = v_faltan,
         entrega = case when o.tipo = 'laboratorio' then 'en_sucursal' when jsonb_array_length(o.renglones) = 0 then 'servicio' else entrega end where id = o.id;

  select genera_comision into v_com from tele_offers where slug = o.oferta;
  if v_com and o.tipo in ('paquete','receta')
     and (select comisiones_habilitadas from tele_settings where org_id = o.org_id) and o.doctor_id is not null then
    select coalesce(d.comision_pct, s.comision_pct) into v_pct
      from tele_settings s left join tele_doctors d on d.profile_id = o.doctor_id where s.org_id = o.org_id;
    insert into tele_payout_items (org_id, doctor_id, tipo, consult_id, order_id, oferta, paciente_clave, base, pct, monto, semana)
    values (o.org_id, o.doctor_id, 'comision', o.consult_id, o.id, o.oferta, lower(c.email), o.subtotal, v_pct,
            round(o.subtotal * v_pct / 100, 2), date_trunc('week', now() at time zone 'America/Mexico_City')::date)
    on conflict do nothing;
  end if;

  insert into notifications (org_id, profile_id, type, title, message, related_id, related_table)
  select o.org_id, p.id, 'order', 'Nuevo pedido de telesalud pagado',
         'Pedido T-' || o.folio || ' por $' || to_char(o.total, 'FM999,990.00') || case when jsonb_array_length(o.renglones) = 0 then '. Es un servicio: no hay nada que empacar.' else ' listo para empacar.' end, o.id, 'tele_orders'
    from profiles p where p.org_id = o.org_id and p.role = 'admin' and p.deactivated_at is null;
  return true;
end $function$;

with n (oferta,nivel,nombre,descripcion,incluye,precio,requiere_receta,cadena_frio,insumos,estado,bloqueo) as (values
  ('peso',1,'Peso Esencial','Consulta médica mensual con plan de alimentación y de ejercicio. No incluye medicamentos.','["Consulta médica por video cada mes", "Plan de alimentación", "Plan de ejercicio"]'::jsonb,1000,false,false,null::text,'activo',null::text),
  ('peso',2,'Peso Completo','Consulta médica mensual, planes de alimentación y ejercicio, y suplementos. No incluye medicamentos.','["Consulta médica por video cada mes", "Plan de alimentación", "Plan de ejercicio", "Suplementos del mes: omega 3, 6 y 9 y vitamina C, si tu médico confirma que son adecuados para ti"]'::jsonb,3000,false,false,null,'activo',null),
  ('peso',3,'Peso Avanzado','Consulta médica mensual, planes, suplementos y Wegovy (semaglutida) con receta médica.','["Consulta médica por video cada mes", "Plan de alimentación", "Plan de ejercicio", "Suplementos del mes: omega 3, 6 y 9 y vitamina C, si tu médico confirma que son adecuados para ti", "Wegovy (semaglutida), con receta de tu médico", "Envío refrigerado"]'::jsonb,null,true,true,'Gel refrigerante, agujas, toallitas con alcohol y contenedor de punzocortantes','borrador','Falta fijar el precio y tener Wegovy (semaglutida) en inventario.'))
update public.tele_packages p set nombre = n.nombre, descripcion = n.descripcion, incluye = n.incluye, precio = n.precio::numeric, requiere_receta = n.requiere_receta,
       cadena_frio = n.cadena_frio, insumos = n.insumos, estado = n.estado, bloqueo = n.bloqueo, confirmar_suplementos = n.nivel > 1, updated_at = now()
  from n where p.oferta = n.oferta and p.nivel = n.nivel;
delete from public.tele_package_items i using public.tele_packages p where p.id = i.package_id and p.oferta = 'peso';
insert into public.tele_package_items (package_id,inventory_id,cantidad,es_receta)
  select p.id, x.id, 1, false from public.tele_packages p join public.inventory x on x.id in ('a31f7806-1fa5-4615-aea0-d7b0054507c9','e9a3b13d-7d0e-4ffa-9a55-33f8bcf087a1') where p.oferta = 'peso' and p.nivel > 1;
commit;
