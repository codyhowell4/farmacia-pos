-- Telesalud: private links, visit follow-up email marks, and telesalud-only
-- doctors stay is_active=false in doctor_profiles so the in-store pickers
-- (tablet, kiosk, app) never assign them walk-in patients.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'tele_link_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'tele_link_secret',
                                'HMAC key of the private patient links (telesalud edge function)');
  end if;
end $$;
create or replace function public.tele_link_secret()
returns text language sql stable security definer set search_path to '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'tele_link_secret'
$$;
revoke all on function public.tele_link_secret() from public, anon, authenticated;
grant execute on function public.tele_link_secret() to service_role;

alter table public.tele_consults add column if not exists correo_visita_at timestamptz;
alter table public.tele_consults add column if not exists sala_url text;
alter table public.tele_orders add column if not exists correo_pago_at timestamptz;
alter table public.tele_orders add column if not exists solicitud_reembolso_por uuid references public.profiles(id);

create or replace function public.tele_medicos_disponibles(p_consult uuid)
returns table (doctor_id uuid, en_linea boolean) language sql stable security definer set search_path to 'public' as $$
  with ahora as (select now() at time zone 'America/Mexico_City' as t)
  select t.profile_id, (t.en_linea and t.last_seen > now() - interval '150 seconds') as online
    from tele_doctors t
    join profiles p on p.id = t.profile_id and p.role = 'doctor' and p.deactivated_at is null
    join doctor_profiles d on d.profile_id = t.profile_id and (d.is_active or t.solo_tele)
    cross join ahora
   where t.estado = 'aprobado'
     and not exists (select 1 from tele_alerts a where a.consult_id = p_consult and a.doctor_id = t.profile_id)
     and not exists (select 1 from tele_consults b where b.doctor_id = t.profile_id and b.estado = 'aceptada'
                       and b.aceptada_at > now() - interval '90 minutes')
     and public.tele_puede_tomar(p_consult, t.profile_id)
     and ((t.en_linea and t.last_seen > now() - interval '150 seconds')
          -- not connected, but inside their published hours: email/WhatsApp only
          or exists (select 1 from jsonb_array_elements(coalesce(d.availability -> lower(to_char(ahora.t, 'dy')), '[]'::jsonb)) w
                      where to_char(ahora.t, 'HH24:MI') >= w->>0 and to_char(ahora.t, 'HH24:MI') < w->>1))
   order by online desc, t.last_alerted_at nulls first, t.created_at
$$;

create or replace function public.tele_slots_medico(p_desde date, p_dias integer)
returns table (doctor_id uuid, inicio timestamptz) language sql stable security definer set search_path to 'public' as $$
  select t.profile_id, x.inicio
    from tele_doctors t
    join profiles p on p.id = t.profile_id and p.role = 'doctor' and p.deactivated_at is null
    join doctor_profiles d on d.profile_id = t.profile_id and (d.is_active or t.solo_tele)
    cross join generate_series(0, least(greatest(p_dias, 1), 21) - 1) n
    cross join lateral jsonb_array_elements(coalesce(d.availability -> lower(to_char(p_desde + n, 'dy')), '[]'::jsonb)) w
    cross join lateral (
      select g at time zone 'America/Mexico_City' as inicio
        from generate_series((p_desde + n)::timestamp + (w->>0)::interval,
                             (p_desde + n)::timestamp + (w->>1)::interval - interval '30 minutes', interval '30 minutes') g) x
   where t.estado = 'aprobado'
     and x.inicio > now() + interval '30 minutes'
     and not exists (select 1 from appointments a where a.doctor_id = t.profile_id
                       and a.status in ('pending','confirmed','in_consulta')
                       and a.appointment_date > x.inicio - interval '30 minutes'
                       and a.appointment_date < x.inicio + interval '30 minutes'
                       and not (a.status = 'pending' and a.payment_status in ('unpaid','membership_half')
                                and a.created_at < now() - interval '10 minutes'))
$$;

create or replace function public.paciente_sin_medico_en_espera(p_customer uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select (exists (select 1 from appointments a where a.customer_id = p_customer and a.doctor_id is null
                    and a.status in ('pending','confirmed','in_consulta'))
          or exists (select 1 from tele_consults t where t.customer_id = p_customer and t.estado = 'espera'))
     and not exists (
       select 1 from profiles p join doctor_profiles d on d.profile_id = p.id
          and (d.is_active or exists (select 1 from tele_doctors t where t.profile_id = p.id and t.estado = 'aprobado'))
        where p.role = 'doctor' and p.deactivated_at is null and public.medico_trata(p.id, p_customer))
$$;
