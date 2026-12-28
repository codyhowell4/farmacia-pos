-- /consulta: (1) the time and contact data are saved before the patient data; (2) own click and step tracking.

-- 1 ── Request without patient data yet
alter table tele_consults add column if not exists datos_pendientes boolean not null default false;
comment on column tele_consults.datos_pendientes is 'Saved with time and contact only: patient data and signed consents are still missing. Never reaches a waiting room or a video call.';
alter table tele_consults drop constraint if exists tele_consults_datos_antes_de_video;
alter table tele_consults add constraint tele_consults_datos_antes_de_video
  check (not datos_pendientes or estado in ('lista','agendada','sin_medico','cancelada'));

-- Times offered before knowing who the patient is.
create or replace function public.tele_slots_publicos(p_org uuid)
returns table(inicio timestamptz) language sql stable security definer set search_path to 'public' as $$
  select s.inicio from tele_slots_sin_medico(p_org) s where exists (select 1 from tele_settings t where t.org_id = p_org and t.modo_sin_medico)
  union all
  select d.inicio from (
    select m.inicio, count(*) as libres from tele_slots_medico((now() at time zone 'America/Mexico_City')::date, 14) m group by m.inicio) d
   where not exists (select 1 from tele_settings t where t.org_id = p_org and t.modo_sin_medico)
     and d.libres > (select count(*) from tele_consults c where c.org_id = p_org and c.estado = 'agendada' and c.por_confirmar
                       and c.programada > d.inicio - interval '30 minutes' and c.programada < d.inicio + interval '30 minutes')
   order by 1
$$;
-- Holds the chosen time as a request to confirm.
create or replace function public.tele_reservar(p_consult uuid, p_inicio timestamptz)
returns void language plpgsql security definer set search_path to 'public' as $$
declare c tele_consults;
begin
  perform pg_advisory_xact_lock(hashtext('tele_agendar'));
  select * into c from tele_consults where id = p_consult for update;
  if c.id is null or c.estado <> 'lista' or not c.datos_pendientes then raise exception 'NO_DISPONIBLE'; end if;
  if not exists (select 1 from tele_slots_publicos(c.org_id) s where s.inicio = p_inicio) then raise exception 'HORARIO_OCUPADO'; end if;
  update tele_consults set estado = 'agendada', por_confirmar = true, programada = p_inicio, agendo_at = now() where id = c.id;
end $$;
revoke all on function public.tele_slots_publicos(uuid), public.tele_reservar(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.tele_slots_publicos(uuid), public.tele_reservar(uuid, timestamptz) to service_role;

-- A request that gets its doctor by booking is no longer "to confirm" (only change: por_confirmar = false).
create or replace function public.tele_agendar(p_consult uuid, p_inicio timestamptz)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare c tele_consults; v_doc uuid; v_appt uuid;
begin
  perform pg_advisory_xact_lock(hashtext('tele_agendar'));
  select * into c from tele_consults where id = p_consult for update;
  if c.id is null or c.estado not in ('lista','sin_medico','agendada') then raise exception 'NO_DISPONIBLE'; end if;
  select s.doctor_id into v_doc
    from tele_slots_medico((p_inicio at time zone 'America/Mexico_City')::date, 1) s
   where s.inicio = p_inicio and public.tele_puede_tomar(p_consult, s.doctor_id)
   order by (select count(*) from appointments a where a.doctor_id = s.doctor_id and a.status = 'confirmed'
              and (a.appointment_date at time zone 'America/Mexico_City')::date = (p_inicio at time zone 'America/Mexico_City')::date), random()
   limit 1;
  if v_doc is null then raise exception 'HORARIO_OCUPADO'; end if;
  delete from tele_alerts where consult_id = c.id;
  if c.appointment_id is null then
    insert into appointments (org_id, customer_id, doctor_id, appointment_date, status, type, payment_status, service)
    values (c.org_id, c.customer_id, v_doc, p_inicio, 'confirmed', 'video', 'waived', 'telesalud') returning id into v_appt;
  else
    v_appt := c.appointment_id;
    update appointments set doctor_id = v_doc, appointment_date = p_inicio, status = 'confirmed' where id = v_appt;
  end if;
  update tele_consults set estado = 'agendada', por_confirmar = false, programada = p_inicio, doctor_id = v_doc, appointment_id = v_appt,
         en_cola_desde = null, ultimo_aviso_at = null, recordatorio_at = null, aviso_admin_pendiente = false where id = c.id;
  return v_appt;
end $$;

-- 2 ── Own tracking of /consulta. No names, emails, phones, typed text, IP or link to a patient.
create table if not exists tele_eventos (
  id bigint generated always as identity primary key,
  org_id uuid not null references organizations(id),
  created_at timestamptz not null default now(),
  sesion uuid not null,
  tipo text not null check (tipo in ('vista','paso','toque','campo','error','carga','logro')),
  elemento text not null check (elemento ~ '^[a-z0-9_:./-]{1,80}$'),
  paso text check (paso ~ '^[a-z]{1,20}$'),
  campana text check (length(campana) <= 80),
  contenido text check (length(contenido) <= 80),
  ms integer check (ms between 0 and 600000),
  es_prueba boolean not null default false
);
comment on table tele_eventos is 'Anonymous use of /consulta (random id per browser tab). Written only by the telesalud edge function; never typed values.';
create index if not exists tele_eventos_fecha on tele_eventos (org_id, created_at);
create index if not exists tele_eventos_sesion on tele_eventos (sesion);
alter table tele_eventos enable row level security;
revoke all on tele_eventos from public, anon, authenticated;
grant select, insert, delete on tele_eventos to service_role;

-- One batch from one tab. Limits: per connection (hashed key, many phones can share one), per tab and overall. Over a limit it is dropped silently.
create or replace function public.tele_registrar_eventos(p_org uuid, p_llave text, p_sesion uuid, p_campana text, p_contenido text, p_prueba boolean, p_eventos jsonb)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  if jsonb_typeof(p_eventos) <> 'array' or jsonb_array_length(p_eventos) not between 1 and 40 then return 0; end if;
  if (select count(*) from rate_limit_events where bucket = 'tele-evento' and key = p_llave and created_at > now() - interval '10 minutes') >= 300 then return 0; end if;
  if (select count(*) from tele_eventos where sesion = p_sesion) >= 400 then return 0; end if;
  if (select count(*) from tele_eventos where org_id = p_org and created_at > now() - interval '1 minute') >= 3000 then return 0; end if;
  insert into rate_limit_events (bucket, key) values ('tele-evento', p_llave);
  if random() < 0.02 then delete from rate_limit_events where bucket = 'tele-evento' and created_at < now() - interval '1 day'; end if;
  insert into tele_eventos (org_id, sesion, tipo, elemento, paso, campana, contenido, ms, es_prueba)
  select p_org, p_sesion, e->>'t', e->>'e', nullif(e->>'p', ''), nullif(p_campana, ''), nullif(p_contenido, ''), (e->>'ms')::integer, p_prueba
    from jsonb_array_elements(p_eventos) e;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.tele_registrar_eventos(uuid, text, uuid, text, text, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.tele_registrar_eventos(uuid, text, uuid, text, text, boolean, jsonb) to service_role;

-- Funnel. Each tab counts once at the furthest step it reached, so the numbers only go down.
-- Left out: tests, visits that came from a private link, and whoever rejected cookies (they stop being measured).
create or replace function public.tele_embudo_pagina(p_org uuid, p_desde timestamptz, p_hasta timestamptz, p_campana text default null)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  with todo as (
    select * from tele_eventos where org_id = p_org and created_at >= p_desde and created_at < p_hasta and not es_prueba),
  ses as (
    select sesion, max(coalesce(lower(btrim(campana)), '')) as campana,
      bool_or(tipo = 'vista' and elemento = 'pagina') as propia, bool_or(tipo = 'toque' and elemento = 'cookies_rechazar') as rechazo,
      max(case when tipo = 'logro' and elemento = 'datos' then 7
               when tipo = 'campo' and paso = 'datos' then 6
               when tipo = 'logro' and elemento = 'reserva' then 5
               when tipo = 'campo' and paso = 'contacto' then 4
               when tipo = 'paso' and elemento = 'contacto' then 3
               when tipo = 'paso' and elemento = 'horario' then 2 else 1 end) as n
      from todo group by sesion),
  buenas as (select * from ses where propia and not rechazo),
  s as (select * from buenas where p_campana is null or campana = lower(btrim(p_campana))),
  ev as (select t.* from todo t join s using (sesion))
  select jsonb_build_object(
    'pasos', (select jsonb_agg(jsonb_build_object('paso', k, 'personas', (select count(*) from s where n >= k)) order by k) from generate_series(1, 7) k),
    'botones', (select coalesce(jsonb_agg(x order by x.personas desc, x.toques desc), '[]') from
      (select elemento, count(*) as toques, count(distinct sesion) as personas from ev where tipo = 'toque' group by 1 order by 3 desc, 2 desc limit 25) x),
    'errores', (select coalesce(jsonb_agg(x order by x.personas desc, x.veces desc), '[]') from
      (select elemento, count(*) as veces, count(distinct sesion) as personas from ev where tipo = 'error' group by 1 order by 3 desc, 2 desc limit 15) x),
    'carga', (select jsonb_build_object('visitas', count(*), 'mediana', percentile_disc(0.5) within group (order by ms), 'lentas', percentile_disc(0.9) within group (order by ms))
      from ev where tipo = 'carga' and elemento = 'horarios'),
    'rechazaron', (select count(*) from ses where propia and rechazo and (p_campana is null or campana = lower(btrim(p_campana)))),
    'campanas', (select coalesce(jsonb_agg(x order by x.personas desc), '[]') from (select campana, count(*) as personas from buenas group by 1 order by 2 desc limit 50) x))
$$;
revoke all on function public.tele_embudo_pagina(uuid, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.tele_embudo_pagina(uuid, timestamptz, timestamptz, text) to service_role;
