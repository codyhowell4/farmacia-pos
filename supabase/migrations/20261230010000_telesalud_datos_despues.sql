-- Telesalud: «Ver doctor ahora» asks only for name, phone and one box before the call.
-- The rest of the data and consents come right after hanging up. Adults only; «Ver doctor más tarde» and minors stay as they were.
alter table tele_consults add column if not exists datos_despues boolean not null default false,
  add column if not exists edad_referida smallint check (edad_referida between 18 and 120),
  add column if not exists menor_at timestamptz,
  add column if not exists aviso_datos_at timestamptz,
  add column if not exists correo_visita_contenido text;
comment on column tele_consults.datos_despues is 'Came through the queue: declared 18+, accepted teleconsulta and privacy notice with one box; full data and the other consents after the call.';
comment on column tele_consults.edad_referida is 'Age the doctor asked for and entered during the call, while the birth date is still missing.';
comment on column tele_consults.menor_at is 'Declared 18+ but the doctor or the patient''s birth date says otherwise: needs a guardian, staff was told.';
comment on column tele_consults.aviso_datos_at is 'Admins were told once that the visit ended without the patient''s data.';
comment on column tele_consults.correo_visita_contenido is 'What the visit email already carried (receta ids and a hash of the plans), so a later receta or plan is sent once.';
alter table tele_consults alter column email drop not null;
alter table tele_consults drop constraint if exists tele_consults_datos_antes_de_video;
alter table tele_consults add constraint tele_consults_datos_antes_de_video
  check (not datos_pendientes or datos_despues or estado in ('lista','agendada','sin_medico','cancelada'));
-- Without an email nothing can be sent, so only a visit still missing its data may lack one.
alter table tele_consults drop constraint if exists tele_consults_correo_completo;
alter table tele_consults add constraint tele_consults_correo_completo check (email is not null or datos_pendientes);

-- Diet and exercise plans: part of the note (append-only, versioned like the rest).
alter table consulta_notes add column if not exists plan_alimentacion text, add column if not exists plan_ejercicio text;

-- No receta (issued or signed) without age and sex while the patient's data is missing (NOM-004 identification data).
create or replace function public.tele_receta_edad_sexo() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.customer_id is null or (tg_op = 'UPDATE' and new.signature is not distinct from old.signature) then return new; end if;
  if exists (select 1 from tele_consults where customer_id = new.customer_id and menor_at is not null and datos_pendientes and estado in ('aceptada','completada')) then
    raise exception 'El paciente es menor de edad: no se puede emitir ni firmar la receta sin su madre, padre o tutor.';
  end if;
  if exists (select 1 from tele_consults c join customers p on p.id = c.customer_id
              where c.customer_id = new.customer_id and c.datos_despues and c.datos_pendientes and c.estado in ('aceptada','completada')
                and (p.sexo is null or (p.date_of_birth is null and c.edad_referida is null))) then
    raise exception 'Captura la edad y el sexo del paciente antes de emitir o firmar la receta.';
  end if;
  return new;
end $$;
revoke all on function public.tele_receta_edad_sexo() from public, anon, authenticated;
drop trigger if exists tele_receta_edad_sexo on prescriptions;
create trigger tele_receta_edad_sexo before insert or update of signature on prescriptions for each row execute function public.tele_receta_edad_sexo();

-- A follow-up of a visit without data still needs that data before its own video call (normal flow).
CREATE OR REPLACE FUNCTION public.tele_agendar_seguimiento(p_consult uuid, p_doctor uuid, p_inicio timestamp with time zone, p_id uuid, p_token_hash text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
                             consentimiento_transcripcion, estado, programada, doctor_id, appointment_id, es_prueba, seguimiento_de, datos_pendientes)
  values (p_id, c.org_id, p_token_hash, c.lead_id, c.oferta, c.adicionales, c.motivo, c.customer_id, c.email, c.telefono, c.ubicacion, c.es_menor,
          false, 'agendada', p_inicio, p_doctor, v_appt, c.es_prueba, c.id, c.datos_pendientes);
  return p_id;
end $function$;

-- Drafts closed by the 24 h job keep the plans too.
CREATE OR REPLACE FUNCTION public.finalize_expired_consulta_drafts()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  d record;
  v_count integer := 0;
  v_marker constant text := 'Sección no capturada al cierre automático del borrador (24 h) — el médico tratante debe consignarla como nueva versión.';
  v_vitals jsonb;
  v_med_names text;
begin
  for d in
    select cd.* from public.consulta_drafts cd
    where cd.finalize_error is null
      and cd.created_at < now() - interval '24 hours'
    order by cd.created_at
    limit 50
  loop
    begin
      -- Medications are never auto-prescribed; collect their names for the
      -- audit trail so the doctor can re-issue the receta manually.
      select string_agg(m->>'medication', ', ')
        into v_med_names
        from jsonb_array_elements(coalesce(d.payload->'medications', '[]'::jsonb)) m
       where nullif(m->>'medication', '') is not null;

      -- Vitals: declared negation → captured values (empty → null) →
      -- explicit "not captured at auto-close" negation (never a silent null).
      v_vitals := case
        when coalesce((d.payload->>'noVitals')::boolean, false)
          then jsonb_build_object('_negated', 'No se tomaron signos vitales (declarado).')
        when exists (
               select 1 from jsonb_object_keys(coalesce(d.payload->'vitals', '{}'::jsonb)) k
               where nullif(d.payload->'vitals'->>k, '') is not null)
          then (select jsonb_object_agg(k, nullif(d.payload->'vitals'->>k, ''))
                  from jsonb_object_keys(d.payload->'vitals') k)
        else jsonb_build_object('_negated', 'Signos vitales no capturados al cierre automático del borrador (24 h).')
      end;

      insert into public.consulta_notes (
        org_id, appointment_id, customer_id, doctor_id,
        padecimiento_actual, exploracion_fisica, resultados_estudios,
        vitals, diagnostico, cie10_codes, pronostico, plan, plan_alimentacion, plan_ejercicio,
        modality, tele_patient_location, tele_identity_verified, created_by
      ) values (
        d.org_id, d.appointment_id, d.customer_id, d.doctor_id,
        coalesce(nullif(btrim(d.payload->>'padecimiento'), ''), v_marker),
        coalesce(nullif(btrim(d.payload->>'exploracion'), ''),
                 case when coalesce((d.payload->>'noExploracion')::boolean, false)
                      then 'No se realizó exploración física (declarado).' else v_marker end),
        coalesce(nullif(btrim(d.payload->>'resultados'), ''),
                 case when coalesce((d.payload->>'noResultados')::boolean, false)
                      then 'Sin resultados de estudios (declarado).' else v_marker end),
        v_vitals,
        coalesce(nullif(btrim(d.payload->>'diagnostico'), ''), v_marker),
        coalesce(d.payload->'cie10', '[]'::jsonb),
        coalesce(nullif(btrim(d.payload->>'pronostico'), ''), v_marker),
        coalesce(nullif(btrim(d.payload->>'plan'), ''), v_marker),
        nullif(btrim(d.payload->>'planAlimentacion'), ''),
        nullif(btrim(d.payload->>'planEjercicio'), ''),
        coalesce(nullif(d.payload->>'modality', ''), 'in_person'),
        nullif(d.payload->>'teleLocation', ''),
        coalesce((d.payload->>'teleIdentity')::boolean, false),
        d.doctor_id
      );

      update public.appointments
         set status = 'completed', consulta_ended_at = now()
       where id = d.appointment_id and status <> 'completed';

      insert into public.audit_log (org_id, user_id, action, details, timestamp)
      values (
        d.org_id, d.doctor_id, 'CLINICAL_NOTE_AUTOFINALIZE',
        'Borrador de nota cerrado automáticamente a las 24 h — cita ' || d.appointment_id ||
        case when v_med_names is not null
             then '. Medicamentos del borrador NO emitidos como receta (re-emitir manualmente): ' || v_med_names
             else '' end,
        now()
      );

      delete from public.consulta_drafts where id = d.id;
      v_count := v_count + 1;
    exception when others then
      -- e.g. the NOM-004 6.1 gate (no historia clínica) rejects the note:
      -- keep the draft and flag it so the portal asks for manual completion.
      update public.consulta_drafts
         set finalize_error = sqlerrm, updated_at = now()
       where id = d.id;
      insert into public.audit_log (org_id, user_id, action, details, timestamp)
      values (d.org_id, d.doctor_id, 'CLINICAL_NOTE_AUTOFINALIZE_FAILED',
              'Cierre automático de borrador falló — cita ' || d.appointment_id || ': ' || sqlerrm, now());
    end;
  end loop;

  -- Heartbeat: proves the cron is alive (anon-readable, no PII — same
  -- pattern as send-notifications).
  begin
    insert into public.cron_heartbeat (job, source) values ('finalize-consulta-drafts', 'cron');
  exception when others then
    null;
  end;

  return v_count;
end;
$function$;
