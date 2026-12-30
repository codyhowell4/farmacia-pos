-- Leads: people to call and book, for approved telesalud doctors and admins.
-- Owner, status, notes and history belong to the PHONE, so someone who left their data twice is one person.
-- Imported lists live in tele_leads with importado_at and are left out of every funnel number.
alter table tele_leads add column if not exists importado_at timestamptz,
  add column if not exists importado_por uuid references profiles(id) on delete set null,
  add column if not exists motivo text check (length(motivo) <= 120);
create index if not exists tele_leads_telefono on tele_leads (org_id, telefono);
create index if not exists tele_consults_telefono on tele_consults (org_id, telefono);

-- Where each person stands now. Ownership runs out by itself: 72 hours from tomado_at, whatever they do meanwhile.
create table if not exists tele_lead_seguimiento (
  org_id uuid not null references organizations(id), telefono text not null,
  estado text check (estado in ('llamado', 'no_contesto', 'llamar_despues', 'no_interesa')), estado_at timestamptz, estado_por uuid references profiles(id) on delete set null,
  nota text check (length(nota) <= 300), nota_at timestamptz, nota_por uuid references profiles(id) on delete set null,
  contacto_at timestamptz, contacto_por uuid references profiles(id) on delete set null, contacto_via text check (contacto_via in ('llamada', 'whatsapp')),
  tomado_at timestamptz, tomado_por uuid references profiles(id) on delete set null,
  primary key (org_id, telefono));
-- Everything that happened with them, kept when the owner changes.
create table if not exists tele_lead_historial (
  id bigint generated always as identity primary key, org_id uuid not null references organizations(id), telefono text not null,
  tipo text not null check (tipo in ('tomo', 'solto', 'asigno', 'quito', 'llamada', 'whatsapp', 'estado', 'nota', 'cita')),
  texto text check (length(texto) <= 300), por uuid references profiles(id) on delete set null, created_at timestamptz not null default now());
create index if not exists tele_lead_historial_persona on tele_lead_historial (org_id, telefono, id desc);
alter table tele_lead_seguimiento enable row level security; alter table tele_lead_historial enable row level security;
revoke all on tele_lead_seguimiento, tele_lead_historial from public, anon, authenticated;
grant select, insert, update, delete on tele_lead_seguimiento, tele_lead_historial to service_role;

-- marks set before this change
insert into tele_lead_seguimiento (org_id, telefono, estado, estado_at, estado_por, contacto_at, contacto_por, contacto_via)
select distinct on (org_id, telefono) org_id, telefono, gestion, gestion_at, gestion_por, gestion_at, gestion_por, 'llamada'
  from tele_leads where gestion is not null and not es_prueba order by org_id, telefono, gestion_at desc on conflict do nothing;

create or replace function tele_lead_vence(p_tomado timestamptz) returns timestamptz language sql immutable as $$ select p_tomado + interval '72 hours' $$;

-- Still owned: under 72 hours, and no visit booked since. One that is booked and then falls through goes to the pile, not back to the owner.
create or replace function tele_lead_vivo(s tele_lead_seguimiento) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(s.tomado_por is not null and tele_lead_vence(s.tomado_at) > now(), false)
    and not exists (select 1 from tele_consults c where c.org_id = s.org_id and c.telefono = s.telefono and not c.es_prueba and c.programada is not null and c.created_at > s.tomado_at)
$$;

-- Upcoming, in progress or finished visit. Cancelled, not attended, or a time that went by without a visit does not count.
create or replace function tele_lead_con_cita(p_org uuid, p_telefono text, p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from tele_consults c where c.org_id = p_org and not c.es_prueba and c.gestion is distinct from 'no_asistio'
    and (c.telefono = p_telefono or (p_email is not null and lower(c.email) = lower(p_email)))
    and (c.estado in ('aceptada', 'completada') or (c.estado = 'agendada' and c.programada > now() - interval '1 hour')
      or (c.estado = 'espera' and c.en_cola_desde > now() - interval '2 hours')))
$$;

-- Phones and emails someone typed inside a note, name or reason.
create or replace function tele_sin_contacto(p text) returns text language sql immutable as $$
  select regexp_replace(regexp_replace(p, '\S+@\S+', '[correo oculto]', 'g'), '(\+?\d[\s().-]*){9,}\d', '[número oculto]', 'g')
$$;

-- p_doctor: what that doctor may see, the free pile and their own. The free pile carries no phone or email: they come
-- only with the claim, so two doctors never hold the same number. A lead owned by someone else is not in the answer
-- at all. null = admin, everything.
create or replace function tele_leads_lista(p_org uuid, p_doctor uuid default null)
returns table (id uuid, nombre text, telefono text, email text, oferta text, motivo text, origen text, importado boolean, fecha timestamptz, quiere_ahora boolean,
  estado text, estado_at timestamptz, estado_por text, nota text, nota_at timestamptz, nota_por text,
  contacto_at timestamptz, contacto_por text, contacto_via text, tomado_id uuid, tomado_por text, tomado_at timestamptz, vence_at timestamptz, regreso text)
language sql stable security definer set search_path = public as $$
  with l as (
    select distinct on (x.telefono) x.*, max(x.quiere_ahora_at) over (partition by x.telefono) as ahora
      from tele_leads x where x.org_id = p_org and not x.es_prueba
     order by x.telefono, (x.importado_at is not null), x.created_at desc)
  select l.id, case when t.ve then l.nombre else tele_sin_contacto(l.nombre) end, case when t.ve then l.telefono end, case when t.ve then l.email end, l.oferta,
    case when t.ve then coalesce(o.nombre, l.motivo) else tele_sin_contacto(coalesce(o.nombre, l.motivo)) end,
    case when l.importado_at is not null then coalesce(l.origen->>'fuente', 'Lista') when nullif(l.origen->>'utm_campaign', '') is not null then 'Anuncio: ' || (l.origen->>'utm_campaign') else 'Página web' end,
    l.importado_at is not null, greatest(l.created_at, l.ahora), l.ahora is not null,
    s.estado, s.estado_at, pe.full_name, case when t.ve then s.nota else tele_sin_contacto(s.nota) end, s.nota_at, pn.full_name, s.contacto_at, pc.full_name, s.contacto_via,
    case when t.vivo then s.tomado_por end, case when t.vivo then pt.full_name end, case when t.vivo then s.tomado_at end, case when t.vivo then tele_lead_vence(s.tomado_at) end,
    (select case when c.estado = 'agendada' and c.por_confirmar then 'sin_confirmar' when c.estado = 'cancelada' and c.gestion is distinct from 'no_asistio' and c.aceptada_at is null then 'cancelo' else 'no_llego' end from tele_consults c
      where c.org_id = l.org_id and c.telefono = l.telefono and not c.es_prueba and c.programada is not null order by c.created_at desc limit 1)
    from l
    left join tele_offers o on o.slug = l.oferta
    left join tele_lead_seguimiento s on s.org_id = l.org_id and s.telefono = l.telefono
    left join profiles pe on pe.id = s.estado_por left join profiles pn on pn.id = s.nota_por
    left join profiles pc on pc.id = s.contacto_por left join profiles pt on pt.id = s.tomado_por
    cross join lateral (select v.vivo, p_doctor is null or (v.vivo and s.tomado_por = p_doctor) as ve from (select coalesce(tele_lead_vivo(s), false) as vivo) v) t
   where not tele_lead_con_cita(l.org_id, l.telefono, l.email)
     and (p_doctor is null or (s.estado is distinct from 'no_interesa' and (not t.vivo or s.tomado_por = p_doctor)))
   order by greatest(l.created_at, l.ahora) desc, l.id
$$;

-- Every change to a lead. The row lock makes claiming atomic: of two doctors at once, one gets it and the other TOMADO.
create or replace function tele_lead_accion(p_org uuid, p_lead uuid, p_quien uuid, p_admin boolean, p_accion text, p_valor text default null) returns void
language plpgsql security definer set search_path = public as $$
declare l tele_leads; s tele_lead_seguimiento; v_vivo boolean; v_tipo text; v_texto text;
begin
  select * into l from tele_leads where id = p_lead and org_id = p_org and (p_admin or not es_prueba);
  if l.id is null then raise exception 'NO_EXISTE'; end if;
  -- one claim at a time per doctor, so quick taps on several people cannot pass the limit
  if p_accion = 'tomar' then perform pg_advisory_xact_lock(hashtext('tele_lead_tomar'), hashtext(p_quien::text)); end if;
  insert into tele_lead_seguimiento (org_id, telefono) values (p_org, l.telefono) on conflict do nothing;
  select * into s from tele_lead_seguimiento where org_id = p_org and telefono = l.telefono for update;
  v_vivo := tele_lead_vivo(s);
  if p_accion in ('tomar', 'asignar') then
    if p_accion = 'asignar' and not p_admin then raise exception 'NO_EXISTE'; end if;
    if s.estado = 'no_interesa' then raise exception 'NO_INTERESA'; end if;
    if tele_lead_con_cita(p_org, l.telefono, l.email) then raise exception 'YA_TIENE_CITA'; end if;
    if p_accion = 'tomar' then
      if v_vivo and s.tomado_por <> p_quien then raise exception 'TOMADO'; end if;
      if v_vivo then return; end if; -- already theirs: a second tap does not restart the 72 hours
      -- at most 10 open at a time, the ones an admin assigned included; an admin can assign over it
      if (select count(*) from tele_leads_lista(p_org, p_quien) x where x.tomado_id = p_quien) >= 10 then raise exception 'MAXIMO'; end if;
    elsif v_vivo and s.tomado_por = p_valor::uuid then return;
    elsif not exists (select 1 from tele_doctors t join profiles p on p.id = t.profile_id
                       where t.profile_id = p_valor::uuid and p.org_id = p_org and t.estado = 'aprobado' and p.role = 'doctor' and p.deactivated_at is null) then raise exception 'MEDICO_NO_VALIDO';
    end if;
    update tele_lead_seguimiento set tomado_por = case when p_accion = 'tomar' then p_quien else p_valor::uuid end, tomado_at = now() where org_id = p_org and telefono = l.telefono;
    insert into tele_lead_historial (org_id, telefono, tipo, texto, por) values (p_org, l.telefono, case when p_accion = 'tomar' then 'tomo' else 'asigno' end,
      case when p_accion = 'asignar' then (select full_name from profiles where id = p_valor::uuid) end, p_quien);
    return;
  end if;
  if not p_admin and not (v_vivo and s.tomado_por = p_quien) then raise exception 'SIN_TOMAR'; end if;
  if p_accion = 'soltar' then
    if not v_vivo then return; end if;
    update tele_lead_seguimiento set tomado_por = null, tomado_at = null where org_id = p_org and telefono = l.telefono;
    v_tipo := case when s.tomado_por = p_quien then 'solto' else 'quito' end;
  elsif p_accion = 'contacto' then
    update tele_lead_seguimiento set contacto_at = now(), contacto_por = p_quien, contacto_via = p_valor where org_id = p_org and telefono = l.telefono;
    v_tipo := p_valor;
  elsif p_accion = 'nota' then
    if coalesce(p_valor, '') = '' then return; end if;
    update tele_lead_seguimiento set nota = p_valor, nota_at = now(), nota_por = p_quien where org_id = p_org and telefono = l.telefono;
    v_tipo := 'nota'; v_texto := p_valor;
  elsif p_accion = 'estado' then
    if p_valor is not distinct from s.estado then return; end if;
    update tele_lead_seguimiento set estado = p_valor, estado_at = case when p_valor is not null then now() end, estado_por = case when p_valor is not null then p_quien end where org_id = p_org and telefono = l.telefono;
    -- marked without tapping the phone number first: it was still a call
    if p_valor is not null and (s.contacto_at is null or s.contacto_at < now() - interval '30 minutes' or s.contacto_por is distinct from p_quien) then
      update tele_lead_seguimiento set contacto_at = now(), contacto_por = p_quien, contacto_via = 'llamada' where org_id = p_org and telefono = l.telefono;
    end if;
    -- out of the pile for good; only an admin can undo it
    if p_valor = 'no_interesa' then update tele_lead_seguimiento set tomado_por = null, tomado_at = null where org_id = p_org and telefono = l.telefono; end if;
    v_tipo := 'estado'; v_texto := p_valor;
  else raise exception 'NO_EXISTE';
  end if;
  insert into tele_lead_historial (org_id, telefono, tipo, texto, por) values (p_org, l.telefono, v_tipo, v_texto, p_quien);
end $$;

-- Calls, notes and owners, newest first. A doctor can read it for the free pile and their own leads.
create or replace function tele_lead_historia(p_org uuid, p_lead uuid, p_doctor uuid default null) returns table (tipo text, texto text, por text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare v_tel text; v_ve boolean;
begin
  select l.telefono, p_doctor is null or coalesce(s.tomado_por = p_doctor and tele_lead_vivo(s), false) into v_tel, v_ve from tele_leads l left join tele_lead_seguimiento s on s.org_id = l.org_id and s.telefono = l.telefono
   where l.id = p_lead and l.org_id = p_org and (p_doctor is null or (not l.es_prueba and s.estado is distinct from 'no_interesa'
     and (s.telefono is null or s.tomado_por = p_doctor or not tele_lead_vivo(s))));
  if v_tel is null then raise exception 'SIN_TOMAR'; end if;
  return query select h.tipo, case when v_ve then h.texto else tele_sin_contacto(h.texto) end, p.full_name, h.created_at from tele_lead_historial h left join profiles p on p.id = h.por
    where h.org_id = p_org and h.telefono = v_tel order by h.id desc limit 60;
end $$;

-- Confirmed visit booked by the doctor who claimed the lead. May fall outside their set hours, never on
-- top of another appointment. Patient data and consents stay pending: only the patient completes them.
create or replace function tele_agendar_lead(p_org uuid, p_lead uuid, p_doctor uuid, p_inicio timestamptz, p_email text, p_oferta text, p_id uuid, p_token_hash text) returns uuid
language plpgsql security definer set search_path = public as $$
declare l tele_leads; v_cli uuid; v_appt uuid;
begin
  perform pg_advisory_xact_lock(hashtext('tele_agendar'));
  select * into l from tele_leads where id = p_lead and org_id = p_org and not es_prueba for update;
  if l.id is null then raise exception 'NO_EXISTE'; end if;
  if not exists (select 1 from tele_doctors t join profiles p on p.id = t.profile_id
                  where t.profile_id = p_doctor and t.estado = 'aprobado' and p.role = 'doctor' and p.deactivated_at is null) then raise exception 'MEDICO_NO_APROBADO'; end if;
  if not exists (select 1 from tele_lead_seguimiento s where s.org_id = p_org and s.telefono = l.telefono and s.tomado_por = p_doctor and tele_lead_vivo(s) for update) then raise exception 'SIN_TOMAR'; end if;
  if tele_lead_con_cita(p_org, l.telefono, null) then raise exception 'YA_TIENE_CITA'; end if;
  if p_inicio < now() + interval '15 minutes' then raise exception 'YA_PASO'; end if;
  if p_inicio > now() + interval '1 year' then raise exception 'MUY_LEJOS'; end if;
  if exists (select 1 from appointments a where a.doctor_id = p_doctor and a.status in ('pending', 'confirmed', 'in_consulta')
               and a.appointment_date > p_inicio - interval '30 minutes' and a.appointment_date < p_inicio + interval '30 minutes'
               and not (a.status = 'pending' and a.payment_status in ('unpaid', 'membership_half') and a.created_at < now() - interval '10 minutes')) then raise exception 'MEDICO_OCUPADO'; end if;
  insert into customers (org_id, full_name, email, phone, notes) values (p_org, l.nombre, p_email, l.telefono, 'Registro por telesalud') returning id into v_cli;
  insert into appointments (org_id, customer_id, doctor_id, appointment_date, status, type, payment_status, service)
  values (p_org, v_cli, p_doctor, p_inicio, 'confirmed', 'video', 'waived', 'telesalud') returning id into v_appt;
  -- under an hour away the confirmation email already does the work of the one-hour reminder
  insert into tele_consults (id, org_id, token_hash, lead_id, oferta, customer_id, email, telefono, ubicacion, datos_pendientes, estado, programada, doctor_id, appointment_id, agendo_at, recordatorio_at)
  values (p_id, p_org, p_token_hash, l.id, p_oferta, v_cli, p_email, l.telefono, '', true, 'agendada', p_inicio, p_doctor, v_appt, now(), case when p_inicio < now() + interval '1 hour' then now() end);
  update tele_leads set email = coalesce(email, p_email), oferta = coalesce(oferta, p_oferta) where id = l.id;
  update tele_lead_seguimiento set tomado_por = null, tomado_at = null, estado = null, estado_at = null, estado_por = null where org_id = p_org and telefono = l.telefono;
  insert into tele_lead_historial (org_id, telefono, tipo, texto, por) values (p_org, l.telefono, 'cita', to_char(p_inicio at time zone 'America/Mexico_City', 'DD/MM/YYYY HH24:MI'), p_doctor);
  return v_appt;
end $$;

-- Phones we already have, as a contact or with a visit. Test entries do not count.
create or replace function tele_leads_conocidos(p_org uuid, p_telefonos text[]) returns setof text
language sql stable security definer set search_path = public as $$
  select t from unnest(p_telefonos) t where exists (select 1 from tele_leads l where l.org_id = p_org and l.telefono = t and not l.es_prueba)
     or exists (select 1 from tele_consults c where c.org_id = p_org and c.telefono = t and not c.es_prueba)
$$;
-- Saves a checked list. Sends nothing and creates no patient or visit.
create or replace function tele_leads_importar(p_org uuid, p_quien uuid, p_filas jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  perform pg_advisory_xact_lock(hashtext('tele_leads_importar'));
  insert into tele_leads (org_id, nombre, telefono, email, oferta, motivo, origen, created_at, importado_at, importado_por)
  select distinct on (f->>'telefono') p_org, f->>'nombre', f->>'telefono', f->>'email', f->>'oferta', f->>'motivo', jsonb_strip_nulls(jsonb_build_object('fuente', f->>'origen')),
         least(coalesce((f->>'fecha')::timestamptz, now()), now()), now(), p_quien
    from jsonb_array_elements(p_filas) f where f->>'telefono' not in (select tele_leads_conocidos(p_org, array(select x->>'telefono' from jsonb_array_elements(p_filas) x)));
  get diagnostics n = row_count; return n;
end $$;

revoke all on function tele_lead_con_cita(uuid, text, text), tele_leads_lista(uuid, uuid), tele_lead_historia(uuid, uuid, uuid), tele_lead_vence(timestamptz), tele_sin_contacto(text), tele_lead_vivo(tele_lead_seguimiento), tele_lead_accion(uuid, uuid, uuid, boolean, text, text),
  tele_agendar_lead(uuid, uuid, uuid, timestamptz, text, text, uuid, text), tele_leads_conocidos(uuid, text[]), tele_leads_importar(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function tele_lead_con_cita(uuid, text, text), tele_leads_lista(uuid, uuid), tele_lead_historia(uuid, uuid, uuid), tele_lead_vence(timestamptz), tele_sin_contacto(text), tele_lead_vivo(tele_lead_seguimiento), tele_lead_accion(uuid, uuid, uuid, boolean, text, text),
  tele_agendar_lead(uuid, uuid, uuid, timestamptz, text, text, uuid, text), tele_leads_conocidos(uuid, text[]), tele_leads_importar(uuid, uuid, jsonb) to service_role;

-- Same funnel functions as before, without imported lists or the visits booked from them.
CREATE OR REPLACE FUNCTION public.tele_embudo(p_org uuid, p_desde timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(campana text, contactos bigint, toco_ahora bigint, agendo bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with p as (
    select coalesce(nullif(lower(btrim(l.origen->>'utm_campaign')), ''), '') as campana, l.telefono as quien,
           l.quiere_ahora_at is not null or exists (select 1 from tele_consults c where c.lead_id = l.id and c.seguimiento_de is null and not c.es_prueba and c.toco_ahora_at is not null) as ahora,
           exists (select 1 from tele_consults c where c.lead_id = l.id and c.seguimiento_de is null and not c.es_prueba and c.agendo_at is not null) as cita
      from tele_leads l where l.org_id = p_org and not l.es_prueba and l.importado_at is null and (p_desde is null or l.created_at >= p_desde)
    union all
    select '', c.telefono, c.toco_ahora_at is not null, c.agendo_at is not null
      from tele_consults c where c.org_id = p_org and c.lead_id is null and c.seguimiento_de is null and not c.es_prueba and (p_desde is null or c.created_at >= p_desde))
  select campana, count(distinct quien), count(distinct quien) filter (where ahora), count(distinct quien) filter (where cita)
    from p group by campana order by 2 desc, 1
$function$;
CREATE OR REPLACE FUNCTION public.tele_embudo_completo(p_org uuid, p_desde timestamp with time zone, p_hasta timestamp with time zone, p_campana text DEFAULT NULL::text, p_dispositivo text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with todo as materialized (
    select * from tele_eventos where org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba
      -- scripts the Facebook and Instagram apps inject into every page, not ours
      and not (tipo = 'error' and (elemento like 'js::%' or elemento like 'js:navigation_performance_logger%'))),
  ses0 as (
    select sesion, (min(created_at) at time zone 'America/Mexico_City')::date as dia, max(coalesce(lower(btrim(campana)), '')) as campana,
      coalesce(max(dispositivo), '') as dispositivo, coalesce(max(navegador), '') as navegador, coalesce(max(referente), '') as referente,
      coalesce((array_agg(visita order by id) filter (where visita is not null))[1], '') as visita,
      bool_or(tipo = 'vista' and elemento = 'botones') as propia, bool_or(tipo = 'vista' and elemento = 'pagina') as anterior, bool_or(tipo = 'vista' and elemento = 'inicio') as campos,
      bool_or(tipo = 'paso' and elemento = 'horario') as vio, bool_or(tipo = 'paso' and elemento = 'contacto') as eligio,
      bool_or(tipo = 'logro' and elemento = 'contacto') as dejo,
      bool_or(tipo = 'logro' and elemento = 'reserva') as reservo,
      coalesce(max(elemento::int) filter (where tipo = 'scroll'), 0) as scroll,
      sum(ms) filter (where tipo = 'salida') as visible,
      (array_agg(elemento order by id desc) filter (where tipo = 'paso'))[1] as ultimo_paso,
      (array_agg(tipo || ':' || elemento order by id desc) filter (where tipo in ('toque','campo','intento','error','scroll')))[1] as ultima_accion,
      max(case when tipo = 'paso' and elemento = 'correo' or tipo = 'logro' and elemento = 'reserva' then 6
               when tipo = 'paso' and elemento = 'horario' then 5
               when tipo in ('campo', 'intento') and coalesce(paso, elemento) in ('contacto', 'sindoctor', 'pasar') or tipo = 'logro' and elemento = 'contacto' then 3
               when tipo = 'toque' and elemento in ('ver_ahora', 'ver_despues') then 2 else 1 end) as n
      from todo group by sesion),
  ses as (select * from ses0 where propia),
  s as (select * from ses where (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
  ev as (select t.* from todo t join s using (sesion)),
  ld as (select * from (
    select distinct on (telefono) (created_at at time zone 'America/Mexico_City')::date as dia, coalesce(lower(btrim(origen->>'utm_campaign')), '') as campana, coalesce(origen->>'dispositivo', '') as dispositivo
      from tele_leads where importado_at is null and org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba order by telefono, created_at) x
     where (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
  bk0 as (
    select c.*, (c.created_at at time zone 'America/Mexico_City')::date as dia, coalesce(lower(btrim(l.origen->>'utm_campaign')), '') as campana, coalesce(l.origen->>'dispositivo', '') as dispositivo,
      exists (select 1 from tele_orders o where o.consult_id = c.id and o.tipo = 'paquete') as recomendado,
      exists (select 1 from tele_orders o where o.consult_id = c.id and o.tipo = 'paquete' and o.pagado_at is not null) as pagado
      from tele_consults c left join tele_leads l on l.id = c.lead_id
     where l.importado_at is null and c.org_id = p_org and c.created_at >= p_desde and c.created_at < p_hasta and not c.es_prueba and c.seguimiento_de is null),
  bk1 as (select *, coalesce(gestion = 'asistio', false) or paciente_entro_at is not null or estado = 'completada' as asistio from bk0
     where (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
  b as (select *, coalesce(gestion in ('confirmado','asistio','no_asistio'), false) or asistio or (appointment_id is not null and not por_confirmar) as confirmado from bk1),
  detalle as (
    select dia, campana, dispositivo, k as paso, count(*) as n from s cross join unnest(array[1, 2, 3, 5, 6]) k where s.n >= k group by 1, 2, 3, 4
    union all
    select dia, campana, dispositivo, 4, count(*) from ld group by 1, 2, 3
    union all
    select dia, campana, dispositivo, k::int + 6, count(*) from b
      cross join lateral unnest(array[true, datos_vistos_at is not null or not datos_pendientes, not datos_pendientes, gestion is not null or confirmado, confirmado, asistio, estado = 'completada', recomendado, pagado]) with ordinality x(si, k)
     where si group by 1, 2, 3, 4),
  campos as (
    select paso, elemento, count(distinct sesion) as empezaron,
      count(distinct sesion) filter (where not exists (select 1 from ev f where f.sesion = c.sesion and
        (f.tipo = 'listo' and f.elemento = c.elemento and f.paso = c.paso or f.tipo = 'logro' and f.elemento = case c.paso when 'correo' then 'reserva' when 'pasar' then 'reserva' else c.paso end))) as sin_terminar
      from ev c where tipo = 'campo' group by 1, 2)
  select jsonb_build_object(
    'detalle', (select coalesce(jsonb_agg(d order by d.dia, d.campana, d.dispositivo, d.paso), '[]') from detalle d),
    'botones', (select coalesce(jsonb_agg(x order by x.personas desc, x.toques desc), '[]') from
      (select elemento, count(*) as toques, count(distinct sesion) as personas from ev where tipo = 'toque' and elemento not like 'pregunta:%' group by 1 order by 3 desc, 2 desc limit 25) x),
    'preguntas', (select coalesce(jsonb_agg(x order by x.personas desc), '[]') from
      (select elemento, count(*) as toques, count(distinct sesion) as personas from ev where tipo = 'toque' and elemento like 'pregunta:%' group by 1 order by 3 desc limit 20) x),
    'errores', (select coalesce(jsonb_agg(x order by x.personas desc, x.veces desc), '[]') from
      (select elemento, count(*) as veces, count(distinct sesion) as personas from ev where tipo = 'error' group by 1 order by 3 desc, 2 desc limit 15) x),
    'salidas', (select coalesce(jsonb_agg(x order by x.personas desc), '[]') from
      (select coalesce(ultimo_paso, 'antes') as paso, coalesce(ultima_accion, 'ninguna') as accion, count(*) as personas from s where not reservo group by 1, 2 order by 3 desc limit 20) x),
    'campos', (select coalesce(jsonb_agg(x order by x.sin_terminar desc, x.empezaron desc), '[]') from campos x),
    'intentos', (select coalesce(jsonb_object_agg(elemento, jsonb_build_object('veces', v, 'personas', p)), '{}') from (select elemento, count(*) v, count(distinct sesion) p from ev where tipo = 'intento' group by 1) x),
    'scroll', (select jsonb_agg(jsonb_build_object('pct', k, 'personas', (select count(*) from s where scroll >= k)) order by k) from unnest(array[25, 50, 75, 100]) k),
    'tiempo', (select jsonb_build_object('visitas', count(visible), 'mediana', percentile_disc(0.5) within group (order by visible)) from s),
    'carga', (select jsonb_build_object('visitas', count(*), 'mediana', percentile_disc(0.5) within group (order by ms), 'lentas', percentile_disc(0.9) within group (order by ms))
      from ev where tipo = 'carga' and elemento = 'horarios'),
    'perfil', (select coalesce(jsonb_agg(x order by x.grupo, x.personas desc), '[]') from
      (select grupo, valor, count(*) as personas, count(*) filter (where dejo) as dejaron, count(*) filter (where reservo) as reservaron from s
         cross join lateral (values ('dispositivo', dispositivo), ('navegador', navegador), ('referente', referente), ('visita', visita)) g(grupo, valor) group by 1, 2) x),
    'correos', (select jsonb_build_object('admin_enviado', count(*) filter (where correo_admin = 'enviado'), 'admin_fallo', count(*) filter (where correo_admin = 'fallo'),
      'paciente_enviado', count(*) filter (where correo_paciente = 'enviado'), 'paciente_fallo', count(*) filter (where correo_paciente = 'fallo')) from b),
    'gestion', (select coalesce(jsonb_object_agg(g, c), '{}') from (select coalesce(gestion, 'ninguna') as g, count(*) as c from b group by 1) x),
    'anterior', (select jsonb_build_object('visitas', count(*), 'vieron', count(*) filter (where vio), 'eligieron', count(*) filter (where eligio)) from ses0
      where anterior and not propia and (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
    -- people (phones) who left their contact, by the button they used; 'ahora' wins if they used both
    'eleccion', (select jsonb_build_object('ahora', count(*) filter (where q), 'despues', count(*) filter (where not q)) from (
      select telefono, bool_or(quiere_ahora_at is not null) as q from tele_leads where importado_at is null and org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba
         and (p_campana is null or coalesce(lower(btrim(origen->>'utm_campaign')), '') = lower(btrim(p_campana))) and (p_dispositivo is null or coalesce(origen->>'dispositivo', '') = p_dispositivo) group by telefono) x),
    'campos_antes', (select jsonb_build_object('visitas', count(*), 'dejaron', count(*) filter (where dejo)) from ses0
      where campos and not propia and (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
    'primera', (select coalesce(jsonb_object_agg(elemento, jsonb_build_object('personas', p, 'toques', v)), '{}') from
      (select elemento, count(distinct sesion) p, count(*) v from ev where tipo = 'toque' and elemento in ('ver_ahora', 'ver_despues') group by 1) x),
    -- entries of the anonymous queue; every entry ends in exactly one of tomadas, tres, salieron or esperando
    'fila', (select jsonb_build_object('entraron', count(*), 'nombre', count(nombre_at), 'tomadas', count(*) filter (where estado = 'tomada'), 'tres', count(*) filter (where estado in ('agotada', 'datos')),
        'datos', count(*) filter (where estado = 'datos'), 'esperando', count(*) filter (where viva), 'salieron', count(*) filter (where estado = 'salio' or estado = 'esperando' and not viva))
      from (select *, estado = 'esperando' and visto_at > now() - interval '45 seconds' as viva from tele_fila where org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba and not sin_medir
        and (p_campana is null or coalesce(lower(btrim(campana)), '') = lower(btrim(p_campana))) and (p_dispositivo is null or coalesce(dispositivo, '') = p_dispositivo)) x),
    'rechazaron', (select count(distinct sesion) from todo where elemento = 'cookies_rechazar'),
    'campanas', (select coalesce(jsonb_agg(campana order by campana), '[]') from (select campana from ses union select campana from bk0) x))
$function$;
