-- /consulta: «Consulta gratis ahora» (queue) next to «Agendar para después».
alter table tele_leads add column if not exists quiere_ahora_at timestamptz;
comment on column tele_leads.quiere_ahora_at is 'When the person asked for a consultation right now. Without a doctor attending they wait in the queue of Admin > Telesalud and the pharmacy calls them.';

-- Interest per ad: people are told apart by phone, since the email may never come.
create or replace function public.tele_embudo(p_org uuid, p_desde timestamptz default null)
returns table (campana text, contactos bigint, toco_ahora bigint, agendo bigint) language sql stable security definer set search_path = public as $$
  with p as (
    select coalesce(nullif(lower(btrim(l.origen->>'utm_campaign')), ''), '') as campana, l.telefono as quien,
           l.quiere_ahora_at is not null or exists (select 1 from tele_consults c where c.lead_id = l.id and c.seguimiento_de is null and not c.es_prueba and c.toco_ahora_at is not null) as ahora,
           exists (select 1 from tele_consults c where c.lead_id = l.id and c.seguimiento_de is null and not c.es_prueba and c.agendo_at is not null) as cita
      from tele_leads l where l.org_id = p_org and not l.es_prueba and (p_desde is null or l.created_at >= p_desde)
    union all
    select '', c.telefono, c.toco_ahora_at is not null, c.agendo_at is not null
      from tele_consults c where c.org_id = p_org and c.lead_id is null and c.seguimiento_de is null and not c.es_prueba and (p_desde is null or c.created_at >= p_desde))
  select campana, count(distinct quien), count(distinct quien) filter (where ahora), count(distinct quien) filter (where cita)
    from p group by campana order by 2 desc, 1
$$;

-- Steps: 1-3 and 5-6 page visits, 4 saved contacts (tele_leads), 7-15 bookings.
-- A visit to the previous page (times first) starts with vista/pagina, the current one with vista/inicio;
-- the previous ones are only summed up in 'anterior', their steps came in another order.
create or replace function public.tele_embudo_completo(p_org uuid, p_desde timestamptz, p_hasta timestamptz, p_campana text default null, p_dispositivo text default null)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  with todo as materialized (
    select * from tele_eventos where org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba
      -- scripts the Facebook and Instagram apps inject into every page, not ours
      and not (tipo = 'error' and (elemento like 'js::%' or elemento like 'js:navigation_performance_logger%'))),
  ses0 as (
    select sesion, (min(created_at) at time zone 'America/Mexico_City')::date as dia, max(coalesce(lower(btrim(campana)), '')) as campana,
      coalesce(max(dispositivo), '') as dispositivo, coalesce(max(navegador), '') as navegador, coalesce(max(referente), '') as referente,
      coalesce((array_agg(visita order by id) filter (where visita is not null))[1], '') as visita,
      bool_or(tipo = 'vista' and elemento = 'inicio') as propia, bool_or(tipo = 'vista' and elemento = 'pagina') as anterior,
      bool_or(tipo = 'paso' and elemento = 'horario') as vio, bool_or(tipo = 'paso' and elemento = 'contacto') as eligio,
      bool_or(tipo = 'logro' and elemento = 'contacto') as dejo,
      bool_or(tipo = 'logro' and elemento = 'reserva') as reservo,
      coalesce(max(elemento::int) filter (where tipo = 'scroll'), 0) as scroll,
      sum(ms) filter (where tipo = 'salida') as visible,
      (array_agg(elemento order by id desc) filter (where tipo = 'paso'))[1] as ultimo_paso,
      (array_agg(tipo || ':' || elemento order by id desc) filter (where tipo in ('toque','campo','intento','error','scroll')))[1] as ultima_accion,
      max(case when tipo = 'paso' and elemento = 'correo' or tipo = 'logro' and elemento = 'reserva' then 6
               when tipo = 'paso' and elemento = 'horario' then 5
               when tipo = 'intento' and elemento = 'contacto' or tipo = 'logro' and elemento = 'contacto' then 3
               when tipo = 'campo' and paso = 'contacto' then 2 else 1 end) as n
      from todo group by sesion),
  ses as (select * from ses0 where propia),
  s as (select * from ses where (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
  ev as (select t.* from todo t join s using (sesion)),
  ld as (select * from (
    select distinct on (telefono) (created_at at time zone 'America/Mexico_City')::date as dia, coalesce(lower(btrim(origen->>'utm_campaign')), '') as campana, coalesce(origen->>'dispositivo', '') as dispositivo
      from tele_leads where org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba order by telefono, created_at) x
     where (p_campana is null or campana = lower(btrim(p_campana))) and (p_dispositivo is null or dispositivo = p_dispositivo)),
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
        (f.tipo = 'listo' and f.elemento = c.elemento and f.paso = c.paso or f.tipo = 'logro' and f.elemento = case c.paso when 'correo' then 'reserva' else c.paso end))) as sin_terminar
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
      select telefono, bool_or(quiere_ahora_at is not null) as q from tele_leads where org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba
         and (p_campana is null or coalesce(lower(btrim(origen->>'utm_campaign')), '') = lower(btrim(p_campana))) and (p_dispositivo is null or coalesce(origen->>'dispositivo', '') = p_dispositivo) group by telefono) x),
    'rechazaron', (select count(distinct sesion) from todo where elemento = 'cookies_rechazar'),
    'campanas', (select coalesce(jsonb_agg(campana order by campana), '[]') from (select campana from ses union select campana from bk0) x))
$$;
revoke all on function public.tele_embudo_completo(uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.tele_embudo_completo(uuid, timestamptz, timestamptz, text, text) to service_role;
