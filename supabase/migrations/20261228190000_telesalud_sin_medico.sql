-- No-doctor booking mode (interest test before doctors sign up). A booking made
-- in this mode is a request: tele_consults 'agendada' with por_confirmar = true,
-- no doctor and NO row in appointments, so no reminder, join link or doctor
-- screen can pick it up. An admin assigns an approved doctor to confirm it.
begin;
alter table public.tele_settings
  add column if not exists modo_sin_medico boolean not null default false,
  add column if not exists sin_medico_desde smallint not null default 9 check (sin_medico_desde between 0 and 23),
  add column if not exists sin_medico_hasta smallint not null default 21 check (sin_medico_hasta between 1 and 24),
  add column if not exists sin_medico_dias smallint not null default 5 check (sin_medico_dias between 1 and 14);
alter table public.tele_settings drop constraint if exists tele_settings_sin_medico_horas;
alter table public.tele_settings add constraint tele_settings_sin_medico_horas check (sin_medico_desde < sin_medico_hasta);
alter table public.tele_consults
  add column if not exists por_confirmar boolean not null default false,
  add column if not exists toco_ahora_at timestamptz,
  add column if not exists agendo_at timestamptz,
  add column if not exists es_prueba boolean not null default false;
alter table public.tele_leads add column if not exists es_prueba boolean not null default false;

-- Open times: every 30 minutes, CDMX hours, today plus the next days. One request per time.
create or replace function public.tele_slots_sin_medico(p_org uuid)
returns table (inicio timestamptz) language sql stable security definer set search_path = public as $$
  select g at time zone 'America/Mexico_City'
    from tele_settings s
    cross join generate_series(0, s.sin_medico_dias - 1) n
    cross join lateral (select (now() at time zone 'America/Mexico_City')::date + n as d) x
    cross join lateral generate_series(x.d::timestamp + make_interval(hours => s.sin_medico_desde),
                                       x.d::timestamp + make_interval(hours => s.sin_medico_hasta) - interval '30 minutes', interval '30 minutes') g
   where s.org_id = p_org
     and g at time zone 'America/Mexico_City' > now() + interval '1 hour'
     and not exists (select 1 from tele_consults c where c.org_id = p_org and c.estado = 'agendada' and c.por_confirmar
                       and c.programada > (g at time zone 'America/Mexico_City') - interval '30 minutes'
                       and c.programada < (g at time zone 'America/Mexico_City') + interval '30 minutes')
   order by 1
$$;

create or replace function public.tele_agendar_sin_medico(p_consult uuid, p_inicio timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare c tele_consults;
begin
  perform pg_advisory_xact_lock(hashtext('tele_agendar'));
  select * into c from tele_consults where id = p_consult for update;
  if c.id is null or c.appointment_id is not null or not (c.estado in ('lista','sin_medico') or (c.estado = 'agendada' and c.por_confirmar)) then
    raise exception 'NO_DISPONIBLE';
  end if;
  if not exists (select 1 from tele_slots_sin_medico(c.org_id) s where s.inicio = p_inicio) then raise exception 'HORARIO_OCUPADO'; end if;
  delete from tele_alerts where consult_id = c.id;
  update tele_consults set estado = 'agendada', por_confirmar = true, programada = p_inicio, doctor_id = null,
         en_cola_desde = null, ultimo_aviso_at = null, recordatorio_at = null, aviso_admin_pendiente = false where id = c.id;
end $$;

-- Admin picks an approved doctor: the request becomes a normal booked visit.
create or replace function public.tele_confirmar_cita(p_consult uuid, p_doctor uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare c tele_consults; v_appt uuid;
begin
  perform pg_advisory_xact_lock(hashtext('tele_agendar'));
  select * into c from tele_consults where id = p_consult for update;
  if c.id is null or c.estado <> 'agendada' or not c.por_confirmar then raise exception 'NO_DISPONIBLE'; end if;
  if c.programada < now() then raise exception 'YA_PASO'; end if;
  if not exists (select 1 from tele_doctors t join profiles p on p.id = t.profile_id
                  where t.profile_id = p_doctor and t.estado = 'aprobado' and p.role = 'doctor' and p.deactivated_at is null) then
    raise exception 'MEDICO_NO_APROBADO';
  end if;
  if exists (select 1 from appointments a where a.doctor_id = p_doctor and a.status in ('pending','confirmed','in_consulta')
               and a.appointment_date > c.programada - interval '30 minutes' and a.appointment_date < c.programada + interval '30 minutes') then
    raise exception 'MEDICO_OCUPADO';
  end if;
  insert into appointments (org_id, customer_id, doctor_id, appointment_date, status, type, payment_status, service)
  values (c.org_id, c.customer_id, p_doctor, c.programada, 'confirmed', 'video', 'waived', 'telesalud') returning id into v_appt;
  update tele_consults set por_confirmar = false, doctor_id = p_doctor, appointment_id = v_appt, recordatorio_at = null where id = c.id;
  return v_appt;
end $$;

-- People per ad: left contact info, tapped "Ver a un médico ahora", booked a time.
create or replace function public.tele_embudo(p_org uuid, p_desde timestamptz default null)
returns table (campana text, contactos bigint, toco_ahora bigint, agendo bigint) language sql stable security definer set search_path = public as $$
  with p as (
    select coalesce(nullif(lower(btrim(l.origen->>'utm_campaign')), ''), '') as campana, lower(l.email) as quien,
           exists (select 1 from tele_consults c where c.lead_id = l.id and not c.es_prueba and c.toco_ahora_at is not null) as ahora,
           exists (select 1 from tele_consults c where c.lead_id = l.id and not c.es_prueba and c.agendo_at is not null) as cita
      from tele_leads l where l.org_id = p_org and not l.es_prueba and (p_desde is null or l.created_at >= p_desde)
    union all
    select '', lower(c.email), c.toco_ahora_at is not null, c.agendo_at is not null
      from tele_consults c where c.org_id = p_org and c.lead_id is null and not c.es_prueba and (p_desde is null or c.created_at >= p_desde))
  select campana, count(distinct quien), count(distinct quien) filter (where ahora), count(distinct quien) filter (where cita)
    from p group by campana order by 2 desc, 1
$$;
do $$ declare f text; begin
  foreach f in array array['tele_slots_sin_medico(uuid)','tele_agendar_sin_medico(uuid,timestamptz)','tele_confirmar_cita(uuid,uuid)','tele_embudo(uuid,timestamptz)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
commit;
