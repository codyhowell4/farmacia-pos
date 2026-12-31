-- Emails around a booked video visit: confirmation, doctor assigned, 24 h, 1 h, 5 min, and the alert to admins.
-- One row per email and recipient, so Admin can show what went out. The address itself is not stored here.
create table if not exists tele_correos (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  consult_id uuid not null references tele_consults(id) on delete cascade,
  tipo text not null check (tipo in ('confirmacion', 'medico', '24h', '1h', '5min', 'sin_medico')),
  para text not null check (para in ('paciente', 'medico', 'admin')),
  cita timestamptz not null,
  doctor_id uuid,
  estado text not null default 'enviando' check (estado in ('enviando', 'enviado', 'fallo', 'sin_correo', 'omitido')),
  intentos smallint not null default 1,
  proveedor_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table tele_correos is 'enviado = the mail provider accepted it (proveedor_id finds it there), not that it was opened.';
comment on column tele_correos.cita is 'Visit time the email was about. A moved visit gets its own reminders.';
create index if not exists tele_correos_consult on tele_correos (consult_id, created_at);
create unique index if not exists tele_correos_una_vez on tele_correos (consult_id, tipo, para, cita) where tipo in ('24h', 'sin_medico');
alter table tele_correos enable row level security;
revoke all on tele_correos from public, anon, authenticated;
grant all on tele_correos to service_role;

-- Since when the visit has its current time and doctor, whoever changed them, and the last doctor the patient was told about.
alter table tele_consults add column if not exists hora_fijada_at timestamptz, add column if not exists medico_fijado_at timestamptz, add column if not exists medico_avisado uuid;

-- Visits that already exist: nothing goes out for what already happened. Those under 24 h away skip that reminder and the alert;
-- the rest get theirs when their time comes.
do $$ begin
  if not exists (select 1 from tele_consults where hora_fijada_at is not null) then
    update tele_consults set hora_fijada_at = now(), medico_fijado_at = case when doctor_id is not null then now() end, medico_avisado = doctor_id where programada is not null or doctor_id is not null;
    insert into tele_correos (org_id, consult_id, tipo, para, cita, estado) select org_id, id, 'sin_medico', 'admin', programada, 'omitido'
      from tele_consults where estado = 'agendada' and programada > now() and programada <= now() + interval '24 hours' on conflict do nothing;
    insert into tele_correos (org_id, consult_id, tipo, para, cita, estado, created_at, updated_at) select org_id, id, 'confirmacion', 'paciente', programada, correo_paciente, coalesce(agendo_at, created_at), coalesce(agendo_at, created_at)
      from tele_consults where estado = 'agendada' and programada is not null and correo_paciente in ('enviado', 'fallo');
  end if;
end $$;

create or replace function public.tele_marca_cambios() returns trigger language plpgsql set search_path to 'public' as $$
begin
  if new.programada is not null and (tg_op = 'INSERT' or new.programada is distinct from old.programada) then new.hora_fijada_at := now(); end if;
  if new.doctor_id is not null and (tg_op = 'INSERT' or new.doctor_id is distinct from old.doctor_id) then new.medico_fijado_at := now(); end if;
  return new;
end $$;
drop trigger if exists tele_marca_cambios_trg on tele_consults;
create trigger tele_marca_cambios_trg before insert or update of programada, doctor_id on tele_consults for each row execute function tele_marca_cambios();

-- A doctor the patient has not been told about. Marks first, so two runs cannot send twice.
-- Without p_consult: the sweep, for any change that did not send its own email. It leaves alone a follow-up
-- whose first visit is still open, and gives the action that made the change a minute to send its own.
create or replace function public.tele_reclama_medico(p_consult uuid default null)
returns table (id uuid, antes uuid) language sql security definer set search_path to 'public' as $$
  with v as (select c.id, c.medico_avisado from tele_consults c
     where (p_consult is null or c.id = p_consult) and c.estado = 'agendada' and not c.por_confirmar and not c.es_prueba and c.doctor_id is not null
       and c.programada > now() and c.medico_avisado is distinct from c.doctor_id
       and (p_consult is not null or (c.medico_fijado_at < now() - interval '1 minute' and (c.seguimiento_de is null or c.aviso_cita_at is not null)))
     for update skip locked)
  update tele_consults c set medico_avisado = c.doctor_id from v where c.id = v.id returning c.id, v.medico_avisado;
$$;

-- 24 h before: only with a doctor, and only if both the time and the doctor were already set by then
-- (otherwise the confirmation or the doctor email has just said the same). A refused email is tried up to 3 times.
create or replace function public.tele_reclama_24h()
returns table (envio uuid, para text, consult_id uuid) language sql security definer set search_path to 'public' as $$
  insert into tele_correos as t (org_id, consult_id, tipo, para, cita, doctor_id)
  select c.org_id, c.id, '24h', p.para, c.programada, c.doctor_id from tele_consults c cross join (values ('paciente'), ('medico')) p(para)
   where c.estado = 'agendada' and not c.por_confirmar and not c.es_prueba and c.doctor_id is not null
     and c.programada > now() + interval '22 hours' and c.programada <= now() + interval '24 hours'
     and c.hora_fijada_at <= c.programada - interval '24 hours' and c.medico_fijado_at <= c.programada - interval '24 hours'
  on conflict (consult_id, tipo, para, cita) where tipo in ('24h', 'sin_medico')
    do update set estado = 'enviando', intentos = t.intentos + 1, doctor_id = excluded.doctor_id, updated_at = now() where t.estado = 'fallo' and t.intentos < 3
  returning t.id, t.para, t.consult_id;
$$;

-- Under 24 h away and nobody assigned: one alert per visit time. A visit booked at short notice waits 30 minutes,
-- because admins just got the email of the new booking, unless it starts within the hour.
create or replace function public.tele_reclama_sin_medico()
returns table (envio uuid, consult_id uuid) language sql security definer set search_path to 'public' as $$
  insert into tele_correos as t (org_id, consult_id, tipo, para, cita)
  select c.org_id, c.id, 'sin_medico', 'admin', c.programada from tele_consults c
   where c.estado = 'agendada' and (c.por_confirmar or c.doctor_id is null) and not c.es_prueba
     and c.programada > now() and c.programada <= now() + interval '24 hours'
     and (c.hora_fijada_at < now() - interval '30 minutes' or c.programada < now() + interval '1 hour')
  on conflict (consult_id, tipo, para, cita) where tipo in ('24h', 'sin_medico')
    do update set estado = 'enviando', intentos = t.intentos + 1, updated_at = now() where t.estado = 'fallo' and t.intentos < 3
  returning t.id, t.consult_id;
$$;

-- 5 minutes before: as it was, now without test visits.
create or replace function public.tele_reclama_recordatorio_5()
returns table (id uuid, email text, programada timestamptz, doctor_id uuid, datos_pendientes boolean, estado text)
language sql security definer set search_path to 'public' as $$
  update tele_consults c set recordatorio_5_para = c.programada, recordatorio_at = coalesce(c.recordatorio_at, now())
   where c.estado in ('agendada', 'espera', 'sin_medico', 'aceptada') and not c.por_confirmar and c.doctor_id is not null and not c.es_prueba
     and c.programada > now() and c.programada <= now() + interval '5 minutes 30 seconds'
     and c.recordatorio_5_para is distinct from c.programada
  returning c.id, c.email, c.programada, c.doctor_id, c.datos_pendientes, c.estado;
$$;
create or replace function public.tele_recordatorio_5_cron() returns void
language plpgsql security definer set search_path to 'public' as $$
begin
  if exists (select 1 from tele_consults where estado in ('agendada', 'espera', 'sin_medico', 'aceptada') and not por_confirmar and doctor_id is not null and not es_prueba
     and programada > now() and programada <= now() + interval '5 minutes 30 seconds' and recordatorio_5_para is distinct from programada) then
    perform public.call_edge_internal('telesalud', 'tele-recordatorio-5', '{"accion":"cron_recordatorio_5"}'::jsonb);
  end if;
end $$;

revoke all on function public.tele_marca_cambios(), public.tele_reclama_medico(uuid), public.tele_reclama_24h(), public.tele_reclama_sin_medico(), public.tele_reclama_recordatorio_5(), public.tele_recordatorio_5_cron() from public, anon, authenticated;
grant execute on function public.tele_reclama_medico(uuid), public.tele_reclama_24h(), public.tele_reclama_sin_medico(), public.tele_reclama_recordatorio_5(), public.tele_recordatorio_5_cron() to service_role;
