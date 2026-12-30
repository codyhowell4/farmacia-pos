-- Telesalud orders: delivery area, monthly orders the pharmacy cannot miss, paid-order alerts, and reminders for «Ahora no».

-- Delivery: Mexico City plus Huixquilucan, Atizapán, Naucalpan and Tlalnepantla. Same list as supabase/functions/telesalud/zonas.ts.
alter table tele_orders drop constraint if exists tele_orders_cp_check;
alter table tele_orders add constraint tele_orders_cp_check check (cp ~ '^((0[1-9]|1[0-6])\d{3}|527[6-9]\d|529\d{2}|53\d{3}|54[01]\d{2})$');

alter table tele_orders add column if not exists mes integer,
  add column if not exists aviso_pedido_at timestamptz,
  add column if not exists rechazado_at timestamptz,
  add column if not exists seguimiento_n smallint not null default 0,
  add column if not exists seguimiento_at timestamptz;
comment on column tele_orders.mes is 'Monthly program: month number of a renewal order (2, 3…). The first order is month 1 and has renovar = true.';
comment on column tele_orders.aviso_pedido_at is 'Owner, doctor and packers were emailed that it is paid.';
comment on column tele_orders.rechazado_at is 'The patient tapped «Ahora no». Starts the reminder emails; null on older orders, which never get them.';
-- One order per monthly charge, whatever happens in between.
create unique index if not exists tele_orders_un_mes on tele_orders (subscription_id, mes) where tipo = 'renovacion' and estado <> 'cancelado';

alter table tele_subscriptions add column if not exists detenida_aviso_at timestamptz;
comment on column tele_subscriptions.detenida_aviso_at is 'Last time admins were told this renewal cannot be charged (no stock, address or email). At most once a day.';

alter table tele_settings add column if not exists pedidos_emails text, add column if not exists surtido_emails text,
  add column if not exists seguimiento_activo boolean not null default false; -- off until Cody approves the copy
comment on column tele_settings.pedidos_emails is 'Who is emailed each paid order (owner). Comma separated; empty = every active admin.';
comment on column tele_settings.surtido_emails is 'Who packs and delivers. Comma separated; empty = the support address.';

-- Unsubscribed from offer reminders. By address, because the same person can have several patient records.
create table if not exists tele_correo_bajas (email text primary key check (email = lower(email)), created_at timestamptz not null default now());
alter table tele_correo_bajas enable row level security;
revoke all on tele_correo_bajas from public, anon, authenticated;
grant select, insert on tele_correo_bajas to service_role;

-- The admin alert says whether the order is monthly and whether the address is missing.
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
    insert into sale_items (sale_id, name, quantity, price) values (v_sale, 'Envío a domicilio', 1, o.envio);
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
  select o.org_id, p.id, 'order', case when o.tipo = 'renovacion' then 'Pedido mensual de telesalud pagado' else 'Nuevo pedido de telesalud pagado' end,
         'Pedido T-' || o.folio || ' por $' || to_char(o.total, 'FM999,990.00') || case when o.tipo = 'renovacion' then ' (programa mensual, mes ' || coalesce(o.mes, 2) || ')' when o.renovar then ' (programa mensual, mes 1)' else '' end
             || case when o.tipo = 'laboratorio' then '. Estudios en sucursal.' when jsonb_array_length(o.renglones) = 0 then '. Es un servicio: no hay nada que empacar.'
                     when o.direccion is null then '. Falta la dirección del paciente.' else '. Listo para empacar.' end, o.id, 'tele_orders'
    from profiles p where p.org_id = o.org_id and p.role = 'admin' and p.deactivated_at is null;
  return true;
end $function$;
