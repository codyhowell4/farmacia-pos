-- Messenger reminders for the Farmacia Apolo Page: two at most per person, 3 h and 20 h after they last
-- wrote (or the lead chat opened). Meta's own auto reply sends the first message; we never do.
-- No text, name or phone is stored: only the Page-scoped id, erased after 48 h, its hash and dates.
create table if not exists tele_msj (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id),
  persona text not null unique check (length(persona) = 64), -- hash of the id: keeps "only once" after psid is gone
  psid text check (psid ~ '^\d{5,30}$'),
  codigo text not null unique default substr(translate(encode(sha256(uuid_send(gen_random_uuid())), 'base64'), '+/=OIl01', 'abcdefgh'), 1, 12) check (codigo ~ '^[A-Za-z0-9]{12}$'),
  created_at timestamptz not null default now(),
  origen text not null check (origen in ('mensaje', 'abre', 'lead', 'pagina', 'alto', 'prueba')),
  inicio_at timestamptz not null,  -- both reminders and the 24 h window count from here
  pagina_at timestamptz,           -- the Page (Meta's auto reply or staff) already answered
  cancelado_at timestamptz,
  motivo text check (motivo in ('respondio', 'alto', 'fila', 'datos', 'cita', 'sitio', 'meta')),
  baja_at timestamptz,             -- asked to stop: never again
  r1_at timestamptz, r1_estado text check (r1_estado in ('enviando', 'enviado', 'fallo')), r1_error text check (length(r1_error) <= 200),
  r2_at timestamptz, r2_estado text check (r2_estado in ('enviando', 'enviado', 'fallo')), r2_error text check (length(r2_error) <= 200),
  toque1_at timestamptz, toque2_at timestamptz,
  via smallint check (via in (1, 2)), -- reminder whose link they used
  fila_at timestamptz, datos_at timestamptz, cita_at timestamptz,
  es_prueba boolean not null default false
);
comment on table tele_msj is 'Messenger reminders. Written only by the messenger and telesalud edge functions.';
create index if not exists tele_msj_inicio on tele_msj (inicio_at);
alter table tele_msj enable row level security;
revoke all on tele_msj from public, anon, authenticated;
grant select, insert, update, delete on tele_msj to service_role;

alter table tele_settings add column if not exists msj_activo boolean not null default false,
  add column if not exists msj_prueba_ok_at timestamptz, add column if not exists msj_webhook_at timestamptz;

-- When a reminder is due: never 10 pm to 8 am in Mexico City (moved to 8 am), null if that no longer fits in 24 h.
create or replace function public.tele_msj_cuando(p_inicio timestamptz, p_horas integer)
returns timestamptz language sql stable set search_path to 'public' as $$
  select case when t < p_inicio + interval '23 hours 45 minutes' then t end from (
    select case when l::time >= '21:50' then ((l::date + 1) + time '08:00') at time zone 'America/Mexico_City'
                when l::time < '08:00' then (l::date + time '08:00') at time zone 'America/Mexico_City'
                else p_inicio + make_interval(hours => p_horas) end as t
      from (select (p_inicio + make_interval(hours => p_horas)) at time zone 'America/Mexico_City' as l) x) y
$$;

-- What the webhook saw, already reduced to { p: person, t: kind, at: ms, consulta: the Page sent our link }.
create or replace function public.tele_msj_eventos(p_eventos jsonb)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare e record; m tele_msj; h text; org uuid; hechos integer := 0;
begin
  select org_id into org from tele_settings limit 1;
  update tele_settings set msj_webhook_at = now() where org_id = org;
  for e in select x->>'p' as p, x->>'t' as t, least(to_timestamp((x->>'at')::numeric / 1000), now()) as at, coalesce((x->>'consulta')::boolean, false) as consulta
             from jsonb_array_elements(p_eventos) x where x->>'p' ~ '^\d{5,30}$' order by (x->>'at')::numeric loop
    continue when e.at < now() - interval '24 hours'; -- late delivery: nothing could be sent anyway
    h := encode(sha256(convert_to(e.p, 'UTF8')), 'hex');
    perform pg_advisory_xact_lock(hashtext('tele_msj' || h));
    select * into m from tele_msj where persona = h for update;
    hechos := hechos + 1;
    if not found then
      -- a message of the Page only opens a chat for us when it carries the booking link (the auto reply of the lead form)
      continue when e.t = 'pagina' and not e.consulta;
      insert into tele_msj (org_id, persona, psid, origen, inicio_at, pagina_at, es_prueba, baja_at, cancelado_at, motivo)
      values (org, h, e.p, e.t, e.at, case when e.t = 'pagina' then e.at end, e.t = 'prueba',
        case when e.t = 'alto' then e.at end, case when e.t = 'alto' then e.at end, case when e.t = 'alto' then 'alto' end);
    elsif e.t = 'pagina' then
      update tele_msj set pagina_at = e.at where id = m.id and e.at >= m.inicio_at and pagina_at is null;
    elsif e.t = 'alto' then
      update tele_msj set baja_at = coalesce(baja_at, now()), cancelado_at = coalesce(cancelado_at, now()), motivo = 'alto' where id = m.id;
    elsif e.t = 'prueba' then -- "PRUEBA APOLO": becomes a test chat and starts over
      update tele_msj set es_prueba = true, psid = e.p, origen = 'prueba', inicio_at = e.at, pagina_at = null, cancelado_at = null, motivo = null, baja_at = null,
        r1_at = null, r1_estado = null, r1_error = null, r2_at = null, r2_estado = null, r2_error = null, toque1_at = null, toque2_at = null, via = null, fila_at = null, datos_at = null, cita_at = null
        where id = m.id and e.at > m.inicio_at;
    elsif e.t = 'lead' then -- finished the lead form: its answers were messages, the clock starts now
      update tele_msj set psid = e.p, origen = 'lead', inicio_at = e.at, pagina_at = null, cancelado_at = null, motivo = null
        where id = m.id and e.at > m.inicio_at and baja_at is null and r1_at is null and r2_at is null and (motivo is null or motivo = 'respondio');
    elsif e.t in ('mensaje', 'abre') and e.at > m.inicio_at + interval '24 hours' and m.cancelado_at is null and m.r1_at is null and m.r2_at is null then
      update tele_msj set psid = e.p, inicio_at = e.at, pagina_at = null where id = m.id; -- nothing was ever sent and they come back another day: a new chat
    elsif e.t = 'mensaje' and e.at > m.inicio_at then
      -- lines sent in a row before any answer are still the opening; anything after that is writing back
      if m.pagina_at is null and m.r1_at is null and m.r2_at is null and e.at < m.inicio_at + interval '5 minutes' then
        update tele_msj set inicio_at = e.at where id = m.id;
      else
        update tele_msj set cancelado_at = now(), motivo = 'respondio' where id = m.id and cancelado_at is null;
      end if;
    end if;
  end loop;
  return hechos;
end $$;

-- Takes the reminders to send now, marking them first: a crash or an overlap can lose one, never repeat it.
-- p_prueba: the test button, only chats marked Prueba, without waiting the 3 and 20 hours.
create or replace function public.tele_msj_reclama(p_prueba boolean default false, p_ahora timestamptz default now())
returns table (id uuid, psid text, codigo text, n integer, es_prueba boolean) language plpgsql security definer set search_path to 'public' as $$
#variable_conflict use_column
begin
  if extract(hour from p_ahora at time zone 'America/Mexico_City') not between 8 and 21 then return; end if;
  if not p_prueba and not coalesce((select msj_activo from tele_settings limit 1), false) then return; end if;
  return query update tele_msj m set r1_at = p_ahora, r1_estado = 'enviando'
    from (select x.id from tele_msj x where x.r1_at is null and x.psid is not null and x.cancelado_at is null and x.baja_at is null and x.es_prueba = p_prueba
            and x.inicio_at > p_ahora - interval '23 hours 55 minutes'
            and (p_prueba or p_ahora >= tele_msj_cuando(x.inicio_at, 3) and p_ahora < tele_msj_cuando(x.inicio_at, 3) + interval '2 hours' and x.r2_at is null)
          order by x.inicio_at limit 50 for update skip locked) y where m.id = y.id returning m.id, m.psid, m.codigo, 1, m.es_prueba;
  return query update tele_msj m set r2_at = p_ahora, r2_estado = 'enviando'
    from (select x.id from tele_msj x where x.r2_at is null and x.psid is not null and x.cancelado_at is null and x.baja_at is null and x.es_prueba = p_prueba
            and x.inicio_at > p_ahora - interval '23 hours 55 minutes'
            and (p_prueba or p_ahora >= tele_msj_cuando(x.inicio_at, 20) and p_ahora < tele_msj_cuando(x.inicio_at, 20) + interval '2 hours')
          order by x.inicio_at limit 50 for update skip locked) y where m.id = y.id returning m.id, m.psid, m.codigo, 2, m.es_prueba;
end $$;

-- The website used a reminder link. p_medir false = rejected cookies: it only cancels, nothing is counted.
create or replace function public.tele_msj_sitio(p_codigo text, p_n integer, p_que text, p_medir boolean)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if p_que = 'olvida' then update tele_msj set toque1_at = null, toque2_at = null, via = null where codigo = p_codigo; return; end if;
  if p_medir then
    update tele_msj set via = p_n, toque1_at = case when p_n = 1 then coalesce(toque1_at, now()) else toque1_at end, toque2_at = case when p_n = 2 then coalesce(toque2_at, now()) else toque2_at end,
      fila_at = case when p_que = 'fila' then coalesce(fila_at, now()) else fila_at end, datos_at = case when p_que = 'datos' then coalesce(datos_at, now()) else datos_at end,
      cita_at = case when p_que = 'cita' then coalesce(cita_at, now()) else cita_at end where codigo = p_codigo;
  end if;
  if p_que <> 'toque' then
    update tele_msj set cancelado_at = now(), motivo = case when p_medir then p_que else 'sitio' end where codigo = p_codigo and cancelado_at is null;
  end if;
end $$;

-- Embudo: reminders by the day they were sent; chats by the day they started. Tests excluded.
create or replace function public.tele_msj_embudo(p_org uuid, p_desde timestamptz, p_hasta timestamptz)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  with r as (
    select 1 as n, r1_at as at, r1_estado as estado, toque1_at as toque, via, fila_at, datos_at, cita_at from tele_msj where org_id = p_org and not es_prueba
    union all
    select 2, r2_at, r2_estado, toque2_at, via, fila_at, datos_at, cita_at from tele_msj where org_id = p_org and not es_prueba)
  select jsonb_build_object(
    'recordatorios', (select jsonb_agg(x order by x.n) from (select k as n, count(at) filter (where estado = 'enviado') as enviados, count(at) filter (where estado is distinct from 'enviado') as fallaron, count(toque) as tocaron,
        count(fila_at) filter (where via = k) as fila, count(datos_at) filter (where via = k) as datos, count(cita_at) filter (where via = k) as citas
      from unnest(array[1, 2]) k left join r on r.n = k and r.at >= p_desde and r.at < p_hasta group by k) x),
    'chats', (select jsonb_build_object('total', count(*), 'respondio', count(*) filter (where motivo = 'respondio'), 'alto', count(*) filter (where motivo = 'alto'), 'sitio', count(*) filter (where motivo in ('fila', 'datos', 'cita', 'sitio')))
      from tele_msj where org_id = p_org and not es_prueba and inicio_at >= p_desde and inicio_at < p_hasta))
$$;

create or replace function public.tele_msj_cron()
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  update tele_msj set psid = null where psid is not null and inicio_at < now() - interval '48 hours';
  if coalesce((select msj_activo from tele_settings limit 1), false)
     and exists (select 1 from tele_msj where inicio_at between now() - interval '24 hours' and now() - interval '3 hours' and cancelado_at is null and not es_prueba and psid is not null and (r1_at is null or r2_at is null)) then
    perform public.call_edge_internal('telesalud', 'tele-mensajes', '{"accion":"cron_mensajes"}'::jsonb);
  end if;
end $$;

do $$ declare f text; begin
  foreach f in array array['tele_msj_cuando(timestamptz,integer)', 'tele_msj_eventos(jsonb)', 'tele_msj_reclama(boolean,timestamptz)', 'tele_msj_sitio(text,integer,text,boolean)', 'tele_msj_embudo(uuid,timestamptz,timestamptz)', 'tele_msj_cron()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
select cron.schedule('tele-mensajes', '*/5 * * * *', 'select public.tele_msj_cron()');
