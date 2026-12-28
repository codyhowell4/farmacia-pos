-- Follow-up visits booked by the doctor. A telesalud note cannot be saved by a
-- person until its follow-up exists (tele_consults.seguimiento_de). In-store
-- consultas are not affected. The 24 h automatic close of a draft (pg_cron, no
-- user) still works, so a note is never lost because of scheduling (NOM-004).
begin;
alter table public.tele_consults
  add column if not exists seguimiento_de uuid references public.tele_consults(id),
  add column if not exists aviso_cita_at timestamptz;
create unique index if not exists tele_consults_un_seguimiento on public.tele_consults (seguimiento_de) where seguimiento_de is not null and estado <> 'cancelada';

create or replace function public.tele_agendar_seguimiento(p_consult uuid, p_doctor uuid, p_inicio timestamptz, p_id uuid, p_token_hash text)
returns uuid language plpgsql security definer set search_path = public as $$
declare c tele_consults; s tele_consults; v_appt uuid;
begin
  perform pg_advisory_xact_lock(hashtext('tele_agendar'));
  select * into c from tele_consults where id = p_consult and doctor_id = p_doctor for update;
  if c.id is null or c.estado not in ('aceptada','completada') then raise exception 'NO_DISPONIBLE'; end if;
  if p_inicio < now() + interval '30 minutes' then raise exception 'YA_PASO'; end if;
  if p_inicio > now() + interval '1 year' then raise exception 'MUY_LEJOS'; end if;
  select * into s from tele_consults where seguimiento_de = c.id and estado <> 'cancelada' for update;
  if s.id is not null and s.estado <> 'agendada' then raise exception 'NO_DISPONIBLE'; end if;
  if s.id is not null and s.programada = p_inicio then return s.id; end if;
  if exists (select 1 from appointments a where a.doctor_id = p_doctor and a.id is distinct from s.appointment_id
               and a.status in ('pending','confirmed','in_consulta')
               and a.appointment_date > p_inicio - interval '30 minutes' and a.appointment_date < p_inicio + interval '30 minutes'
               and not (a.status = 'pending' and a.payment_status in ('unpaid','membership_half') and a.created_at < now() - interval '10 minutes')) then
    raise exception 'MEDICO_OCUPADO';
  end if;
  if s.id is not null then
    update appointments set appointment_date = p_inicio where id = s.appointment_id;
    update tele_consults set programada = p_inicio, recordatorio_at = null, aviso_cita_at = null where id = s.id;
    return s.id;
  end if;
  insert into appointments (org_id, customer_id, doctor_id, appointment_date, status, type, payment_status, service)
  values (c.org_id, c.customer_id, p_doctor, p_inicio, 'confirmed', 'video', 'waived', 'telesalud') returning id into v_appt;
  -- consent to transcribe is given per visit, so it is not carried over
  insert into tele_consults (id, org_id, token_hash, lead_id, oferta, adicionales, motivo, customer_id, email, telefono, ubicacion, es_menor,
                             consentimiento_transcripcion, estado, programada, doctor_id, appointment_id, es_prueba, seguimiento_de)
  values (p_id, c.org_id, p_token_hash, c.lead_id, c.oferta, c.adicionales, c.motivo, c.customer_id, c.email, c.telefono, c.ubicacion, c.es_menor,
          false, 'agendada', p_inicio, p_doctor, v_appt, c.es_prueba, c.id);
  return p_id;
end $$;
revoke all on function public.tele_agendar_seguimiento(uuid, uuid, timestamptz, uuid, text) from public, anon, authenticated;
grant execute on function public.tele_agendar_seguimiento(uuid, uuid, timestamptz, uuid, text) to service_role;

create or replace function public.tele_exige_seguimiento() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_appt uuid;
begin
  if auth.uid() is null then return new; end if; -- cron and server flows
  if tg_table_name = 'appointments' then
    if new.service is distinct from 'telesalud' or new.status is not distinct from old.status or new.status <> 'completed' then return new; end if;
    v_appt := new.id;
  else
    v_appt := new.appointment_id;
  end if;
  if exists (select 1 from tele_consults c where c.appointment_id = v_appt
               and not exists (select 1 from tele_consults s where s.seguimiento_de = c.id)) then
    raise exception 'Agenda la cita de seguimiento antes de guardar la nota.';
  end if;
  return new;
end $$;
revoke all on function public.tele_exige_seguimiento() from public, anon, authenticated;
drop trigger if exists tele_exige_seguimiento_nota on public.consulta_notes;
create trigger tele_exige_seguimiento_nota before insert on public.consulta_notes for each row execute function public.tele_exige_seguimiento();
drop trigger if exists tele_exige_seguimiento_cita on public.appointments;
create trigger tele_exige_seguimiento_cita before update of status on public.appointments for each row execute function public.tele_exige_seguimiento();

-- Follow-ups are not new interest: keep them out of the counts by ad.
create or replace function public.tele_embudo(p_org uuid, p_desde timestamptz default null)
returns table (campana text, contactos bigint, toco_ahora bigint, agendo bigint) language sql stable security definer set search_path = public as $$
  with p as (
    select coalesce(nullif(lower(btrim(l.origen->>'utm_campaign')), ''), '') as campana, lower(l.email) as quien,
           exists (select 1 from tele_consults c where c.lead_id = l.id and c.seguimiento_de is null and not c.es_prueba and c.toco_ahora_at is not null) as ahora,
           exists (select 1 from tele_consults c where c.lead_id = l.id and c.seguimiento_de is null and not c.es_prueba and c.agendo_at is not null) as cita
      from tele_leads l where l.org_id = p_org and not l.es_prueba and (p_desde is null or l.created_at >= p_desde)
    union all
    select '', lower(c.email), c.toco_ahora_at is not null, c.agendo_at is not null
      from tele_consults c where c.org_id = p_org and c.lead_id is null and c.seguimiento_de is null and not c.es_prueba and (p_desde is null or c.created_at >= p_desde))
  select campana, count(distinct quien), count(distinct quien) filter (where ahora), count(distinct quien) filter (where cita)
    from p group by campana order by 2 desc, 1
$$;
commit;
