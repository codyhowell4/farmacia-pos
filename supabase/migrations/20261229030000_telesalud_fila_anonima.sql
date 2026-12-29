-- /consulta: «Ver doctor ahora» puts the visitor in a queue with one tap, without any data.
-- An entry only says that they tapped, when, and what for (from the ad). The name is optional.
create table if not exists tele_fila (
  id uuid primary key, -- made by the visitor's tab; knowing it is what lets that tab update its entry
  org_id uuid not null references organizations(id),
  created_at timestamptz not null default now(),
  visto_at timestamptz not null default now(), -- last sign of life; older than 45 s = left
  estado text not null default 'esperando' check (estado in ('esperando', 'salio', 'tomada', 'agotada', 'datos')),
  oferta text references tele_offers(slug),
  campana text check (length(campana) <= 80),
  dispositivo text,
  nombre text check (length(nombre) <= 120),
  nombre_at timestamptz,
  salio_at timestamptz,
  agotada_at timestamptz, -- three minutes without a doctor
  datos_at timestamptz,   -- then left name and phone
  doctor_id uuid references profiles(id),
  tomada_at timestamptz,
  lead_id uuid references tele_leads(id) on delete set null,
  consult_id uuid references tele_consults(id) on delete set null,
  sin_medir boolean not null default false, -- rejected cookies: in the queue, never in the statistics
  es_prueba boolean not null default false
);
comment on table tele_fila is 'Anonymous queue of /consulta («Ver doctor ahora»). Written only by the telesalud edge function.';
create index if not exists tele_fila_fecha on tele_fila (org_id, created_at);
create index if not exists tele_fila_viva on tele_fila (org_id, visto_at) where estado in ('esperando', 'tomada');
create index if not exists tele_fila_consulta on tele_fila (consult_id) where consult_id is not null;
alter table tele_fila enable row level security;
revoke all on tele_fila from public, anon, authenticated;
grant select, insert, update, delete on tele_fila to service_role;

-- Steps: 1-3 and 5-6 page visits, 4 saved contacts (tele_leads), 7-15 bookings.
-- The first event says which page they saw: vista/pagina (times first), vista/inicio (name and phone first),
-- vista/botones (the current one, two buttons). Earlier pages are only summed up: their steps came in another order.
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
      select telefono, bool_or(quiere_ahora_at is not null) as q from tele_leads where org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba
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
$$;
revoke all on function public.tele_embudo_completo(uuid, timestamptz, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.tele_embudo_completo(uuid, timestamptz, timestamptz, text, text) to service_role;
