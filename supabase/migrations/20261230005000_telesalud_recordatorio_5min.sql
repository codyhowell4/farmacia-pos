-- Second reminder, about 5 minutes before a confirmed video visit, to the patient and the doctor.
alter table tele_consults add column if not exists recordatorio_5_para timestamptz;
comment on column tele_consults.recordatorio_5_para is 'Visit time the 5-minute reminder went out for. A visit moved to another time gets a new one.';

-- «espera» and «sin_medico»: the patient came in early (allowed 10 minutes before) and the doctor is not there yet.
-- Marks before sending, so overlapping runs cannot send twice. Also marks the 60-minute reminder:
-- on a visit booked at the last minute it would arrive after this one.
create or replace function public.tele_reclama_recordatorio_5()
returns table (id uuid, email text, programada timestamptz, doctor_id uuid, datos_pendientes boolean, estado text)
language sql security definer set search_path to 'public' as $$
  update tele_consults c set recordatorio_5_para = c.programada, recordatorio_at = coalesce(c.recordatorio_at, now())
   where c.estado in ('agendada', 'espera', 'sin_medico', 'aceptada') and not c.por_confirmar and c.doctor_id is not null
     and c.programada > now() and c.programada <= now() + interval '5 minutes 30 seconds'
     and c.recordatorio_5_para is distinct from c.programada
  returning c.id, c.email, c.programada, c.doctor_id, c.datos_pendientes, c.estado;
$$;
revoke all on function public.tele_reclama_recordatorio_5() from public, anon, authenticated;
grant execute on function public.tele_reclama_recordatorio_5() to service_role;

-- Every minute, but the edge function is only called when a visit is due.
create or replace function public.tele_recordatorio_5_cron() returns void
language plpgsql security definer set search_path to 'public' as $$
begin
  if exists (select 1 from tele_consults where estado in ('agendada', 'espera', 'sin_medico', 'aceptada') and not por_confirmar and doctor_id is not null
     and programada > now() and programada <= now() + interval '5 minutes 30 seconds' and recordatorio_5_para is distinct from programada) then
    perform public.call_edge_internal('telesalud', 'tele-recordatorio-5', '{"accion":"cron_recordatorio_5"}'::jsonb);
  end if;
end $$;
revoke all on function public.tele_recordatorio_5_cron() from public, anon, authenticated;
grant execute on function public.tele_recordatorio_5_cron() to service_role;

select cron.schedule('tele-recordatorio-5', '* * * * *', 'select public.tele_recordatorio_5_cron()');
