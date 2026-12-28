-- Whole chain of /consulta, from page load to paid package. Page part: anonymous events.
-- Booking part: tele_consults and tele_orders. The two are never linked to each other.

alter table tele_eventos drop constraint if exists tele_eventos_tipo_check;
alter table tele_eventos add constraint tele_eventos_tipo_check
  check (tipo in ('vista','paso','toque','campo','listo','intento','scroll','salida','error','carga','logro'));
alter table tele_eventos
  add column if not exists dispositivo text check (dispositivo in ('movil','tableta','computadora')),
  add column if not exists navegador text check (navegador in ('facebook','instagram','normal')),
  add column if not exists referente text check (referente ~ '^[a-z0-9.-]{1,60}$'),
  add column if not exists visita text check (visita in ('nueva','regresa'));
comment on column tele_eventos.referente is 'Domain of the previous page only, never the address.';

alter table tele_consults
  add column if not exists datos_vistos_at timestamptz,
  add column if not exists correo_paciente text check (correo_paciente in ('enviado','fallo')),
  add column if not exists correo_admin text check (correo_admin in ('enviado','fallo')),
  add column if not exists gestion text check (gestion in ('llamado','no_contesto','confirmado','asistio','no_asistio')),
  add column if not exists gestion_at timestamptz,
  add column if not exists gestion_por uuid references profiles(id) on delete set null;
comment on column tele_consults.gestion is 'Last follow-up status set by an administrator. Internal: it does not email the patient or confirm the visit.';

-- «Rechazar»: what the tab had sent is deleted and only the fact that someone rejected stays.
drop function if exists public.tele_registrar_eventos(uuid, text, uuid, text, text, boolean, jsonb);
create or replace function public.tele_registrar_eventos(p_org uuid, p_llave text, p_sesion uuid, p_campana text, p_contenido text, p_prueba boolean, p_eventos jsonb, p_contexto jsonb default '{}')
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  if jsonb_typeof(p_eventos) <> 'array' or jsonb_array_length(p_eventos) not between 1 and 40 then return 0; end if;
  perform pg_advisory_xact_lock(hashtext(p_sesion::text));
  if exists (select 1 from tele_eventos where sesion = p_sesion and elemento = 'cookies_rechazar') then return 0; end if;
  if exists (select 1 from jsonb_array_elements(p_eventos) e where e->>'e' = 'cookies_rechazar') then
    delete from tele_eventos where sesion = p_sesion;
    insert into tele_eventos (org_id, sesion, tipo, elemento, es_prueba) values (p_org, p_sesion, 'toque', 'cookies_rechazar', p_prueba);
    return 1;
  end if;
  if (select count(*) from rate_limit_events where bucket = 'tele-evento' and key = p_llave and created_at > now() - interval '10 minutes') >= 300 then return 0; end if;
  if (select count(*) from tele_eventos where sesion = p_sesion) >= 400 then return 0; end if;
  if (select count(*) from tele_eventos where org_id = p_org and created_at > now() - interval '1 minute') >= 3000 then return 0; end if;
  insert into rate_limit_events (bucket, key) values ('tele-evento', p_llave);
  if random() < 0.02 then delete from rate_limit_events where bucket = 'tele-evento' and created_at < now() - interval '1 day'; end if;
  insert into tele_eventos (org_id, sesion, tipo, elemento, paso, campana, contenido, ms, es_prueba, dispositivo, navegador, referente, visita)
  select p_org, p_sesion, e->>'t', e->>'e', nullif(e->>'p', ''), nullif(p_campana, ''), nullif(p_contenido, ''), (e->>'ms')::integer, p_prueba,
         case when v then nullif(p_contexto->>'dispositivo', '') end, case when v then nullif(p_contexto->>'navegador', '') end,
         case when v then nullif(p_contexto->>'referente', '') end, case when v then nullif(p_contexto->>'visita', '') end
    from jsonb_array_elements(p_eventos) with ordinality x(e, i), lateral (select e->>'t' = 'vista' as v) y order by i;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.tele_registrar_eventos(uuid, text, uuid, text, text, boolean, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.tele_registrar_eventos(uuid, text, uuid, text, text, boolean, jsonb, jsonb) to service_role;

-- detalle = people per day, campaign, device and step (1-5 page, 6-14 booking); the screen and the CSV add it up.
-- A page visit counts at the furthest step it reached. Booking steps are facts of each booking.
drop function if exists public.tele_embudo_pagina(uuid, timestamptz, timestamptz, text);
create or replace function public.tele_embudo_completo(p_org uuid, p_desde timestamptz, p_hasta timestamptz, p_campana text default null, p_dispositivo text default null)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  with todo as materialized (
    select * from tele_eventos where org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba),
  ses0 as (
    select sesion, (min(created_at) at time zone 'America/Mexico_City')::date as dia, max(coalesce(lower(btrim(campana)), '')) as campana,
      coalesce(max(dispositivo), '') as dispositivo, coalesce(max(navegador), '') as navegador, coalesce(max(referente), '') as referente,
      coalesce((array_agg(visita order by id) filter (where visita is not null))[1], '') as visita,
      bool_or(tipo = 'vista' and elemento = 'pagina') as propia,
      bool_or(tipo = 'logro' and elemento = 'reserva') as reservo,
      coalesce(max(elemento::int) filter (where tipo = 'scroll'), 0) as scroll,
      sum(ms) filter (where tipo = 'salida') as visible,
      (array_agg(elemento order by id desc) filter (where tipo = 'paso'))[1] as ultimo_paso,
      (array_agg(tipo || ':' || elemento order by id desc) filter (where tipo in ('toque','campo','intento','error','scroll')))[1] as ultima_accion,
      max(case when tipo = 'intento' and elemento = 'contacto' or tipo = 'logro' and elemento = 'reserva' then 5
               when tipo = 'campo' and paso = 'contacto' then 4
               when tipo = 'paso' and elemento = 'contacto' then 3
               when tipo = 'paso' and elemento = 'horario' then 2 else 1 end) as n
      from todo group by sesion),
  ses as (select * from ses0 where propia),
  s as (select * from ses where (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
  ev as (select t.* from todo t join s using (sesion)),
  bk0 as (
    select c.*, (c.created_at at time zone 'America/Mexico_City')::date as dia, coalesce(lower(btrim(l.origen->>'utm_campaign')), '') as campana, coalesce(l.origen->>'dispositivo', '') as dispositivo,
      exists (select 1 from tele_orders o where o.consult_id = c.id and o.tipo = 'paquete') as recomendado,
      exists (select 1 from tele_orders o where o.consult_id = c.id and o.tipo = 'paquete' and o.pagado_at is not null) as pagado
      from tele_consults c left join tele_leads l on l.id = c.lead_id
     where c.org_id = p_org and c.created_at >= p_desde and c.created_at < p_hasta and not c.es_prueba and c.seguimiento_de is null),
  bk1 as (select *, coalesce(gestion = 'asistio', false) or paciente_entro_at is not null or estado = 'completada' as asistio from bk0
     where (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
  b as (select *, coalesce(gestion in ('confirmado','asistio','no_asistio'), false) or asistio or (appointment_id is not null and not por_confirmar) as confirmado from bk1),
  detalle as (
    select dia, campana, dispositivo, k as paso, count(*) as n from s cross join generate_series(1, 5) k where s.n >= k group by 1, 2, 3, 4
    union all
    select dia, campana, dispositivo, k::int + 5, count(*) from b
      cross join lateral unnest(array[true, datos_vistos_at is not null or not datos_pendientes, not datos_pendientes, gestion is not null or confirmado, confirmado, asistio, estado = 'completada', recomendado, pagado]) with ordinality x(si, k)
     where si group by 1, 2, 3, 4),
  campos as (
    select paso, elemento, count(distinct sesion) as empezaron,
      count(distinct sesion) filter (where not exists (select 1 from ev f where f.sesion = c.sesion and
        (f.tipo = 'listo' and f.elemento = c.elemento and f.paso = c.paso or f.tipo = 'logro' and f.elemento = case c.paso when 'contacto' then 'reserva' else c.paso end))) as sin_terminar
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
      (select grupo, valor, count(*) as personas, count(*) filter (where reservo) as reservaron from s
         cross join lateral (values ('dispositivo', dispositivo), ('navegador', navegador), ('referente', referente), ('visita', visita)) g(grupo, valor) group by 1, 2) x),
    'correos', (select jsonb_build_object('admin_enviado', count(*) filter (where correo_admin = 'enviado'), 'admin_fallo', count(*) filter (where correo_admin = 'fallo'),
      'paciente_enviado', count(*) filter (where correo_paciente = 'enviado'), 'paciente_fallo', count(*) filter (where correo_paciente = 'fallo')) from b),
    'gestion', (select coalesce(jsonb_object_agg(g, c), '{}') from (select coalesce(gestion, 'ninguna') as g, count(*) as c from b group by 1) x),
    'rechazaron', (select count(distinct sesion) from todo where elemento = 'cookies_rechazar'),
    'campanas', (select coalesce(jsonb_agg(campana order by campana), '[]') from (select campana from ses union select campana from bk0) x))
$$;
revoke all on function public.tele_embudo_completo(uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.tele_embudo_completo(uuid, timestamptz, timestamptz, text, text) to service_role;
