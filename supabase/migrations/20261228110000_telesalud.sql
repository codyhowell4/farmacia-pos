-- ============================================================
-- Telesalud Apolo: free first video consult, round-robin doctor dispatch,
-- packages sold during the call, home delivery, doctor pay.
--
-- Access model: every tele_* table has RLS ON and NO policies for browsers
-- (except the transcript, part of the expediente). All reads/writes go
-- through the `telesalud` edge function, which authorizes by patient token
-- (only its SHA-256 is stored), doctor/admin JWT or the Vault cron token.
-- Money and state changes that must be atomic live in SQL functions that
-- only service_role can execute.
--
-- EVERY doctor (in store and telesalud) sees only their own patients, plus
-- waiting patients who have never met a doctor (doctor_sees). It is enforced
-- with RESTRICTIVE policies, so no other policy can widen it. Doctors who
-- only do telesalud (tele_doctors.solo_tele) are in addition NOT org staff.
-- Additive: nothing is dropped, no rows are deleted.
-- ============================================================

-- 1. Settings ---------------------------------------------------------------
create table if not exists public.tele_settings (
  org_id uuid primary key references public.organizations(id),
  activo boolean not null default true,
  segundos_entre_medicos integer not null default 30 check (segundos_entre_medicos between 10 and 300),
  segundos_max_espera integer not null default 180 check (segundos_max_espera between 60 and 900),
  pago_consulta numeric not null default 50 check (pago_consulta >= 0),
  comision_pct numeric not null default 10 check (comision_pct between 0 and 100),
  envio numeric not null default 50 check (envio >= 0),
  envio_gratis_desde numeric not null default 400,
  menores_habilitado boolean not null default false,
  transcripcion_habilitada boolean not null default false,
  whatsapp_habilitado boolean not null default false,
  antibioticos_en_linea boolean not null default false,
  renovacion_habilitada boolean not null default true,
  comisiones_habilitadas boolean not null default true,
  soporte_email text,
  meta_pixel_id text check (meta_pixel_id is null or meta_pixel_id ~ '^\d{10,20}$'),
  revision_sanitaria jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into public.tele_settings (org_id) select id from public.organizations order by created_at limit 1
on conflict do nothing;

-- 2. Catalog ----------------------------------------------------------------
create table if not exists public.tele_offers (
  slug text primary key,
  nombre text not null,
  descripcion text not null,
  orden integer not null default 0,
  activo boolean not null default true,
  genera_comision boolean not null default true,
  permite_menores boolean not null default false,
  preguntas jsonb not null default '[]'::jsonb,
  consejos jsonb not null default '[]'::jsonb
);

create table if not exists public.tele_packages (
  id uuid primary key default gen_random_uuid(),
  oferta text not null references public.tele_offers(slug),
  nivel integer not null check (nivel between 1 and 3),
  nombre text not null,
  descripcion text not null default '',
  incluye jsonb not null default '[]'::jsonb,
  precio numeric not null check (precio > 0),
  dias integer not null default 30 check (dias between 7 and 90),
  requiere_receta boolean not null default true,
  cadena_frio boolean not null default false,       -- ships with gel ice pack
  insumos text,                                     -- supplies the packer adds
  estado text not null default 'borrador' check (estado in ('borrador','activo')),
  bloqueo text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id),
  unique (oferta, nivel),
  constraint tele_packages_bloqueo_inactivo check (bloqueo is null or estado = 'borrador')
);
create table if not exists public.tele_package_items (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references public.tele_packages(id) on delete cascade,
  inventory_id uuid not null references public.inventory(id),
  cantidad integer not null check (cantidad between 1 and 20),
  es_receta boolean not null default false,
  principio text -- active ingredient that the signed receta must mention
);

-- 3. Doctors ----------------------------------------------------------------
create table if not exists public.tele_invites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  token_hash text not null unique,
  nombre text,
  email text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid references public.profiles(id),
  revoked_at timestamptz
);
create table if not exists public.tele_doctors (
  profile_id uuid primary key references public.profiles(id),
  org_id uuid not null references public.organizations(id),
  estado text not null default 'pendiente' check (estado in ('pendiente','aprobado','rechazado','suspendido')),
  solo_tele boolean not null default true,
  telefono text,
  alerta_whatsapp boolean not null default false,
  en_linea boolean not null default false,
  last_seen timestamptz,
  last_alerted_at timestamptz,
  pago_consulta numeric check (pago_consulta >= 0),          -- null = general setting
  comision_pct numeric check (comision_pct between 0 and 100), -- null = general setting
  terminos_aceptados_at timestamptz,
  aprobado_por uuid references public.profiles(id),
  aprobado_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.tele_doctor_bank (
  profile_id uuid primary key references public.profiles(id),
  clabe text not null check (clabe ~ '^\d{18}$'),
  banco text,
  titular text not null,
  updated_at timestamptz not null default now()
);

-- 4. Leads and consults -------------------------------------------------------
create table if not exists public.tele_leads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  nombre text not null,
  telefono text not null,
  email text not null,
  oferta text references public.tele_offers(slug),
  origen jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.tele_consults (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  token_hash text not null unique,
  lead_id uuid references public.tele_leads(id),
  oferta text not null references public.tele_offers(slug),
  customer_id uuid not null references public.customers(id),
  email text not null,
  telefono text not null,
  ubicacion text not null,
  respuestas jsonb not null default '{}'::jsonb,
  motivo text,
  es_menor boolean not null default false,
  consentimiento_transcripcion boolean not null default false,
  estado text not null default 'lista' check (estado in
    ('lista','espera','aceptada','completada','sin_medico','agendada','cancelada')),
  programada timestamptz,
  doctor_id uuid references public.profiles(id),
  appointment_id uuid unique references public.appointments(id),
  en_cola_desde timestamptz,
  ultimo_aviso_at timestamptz,
  paciente_visto_at timestamptz,
  aceptada_at timestamptz,
  paciente_entro_at timestamptz,
  terminada_at timestamptz,
  aviso_admin_at timestamptz,
  aviso_admin_pendiente boolean not null default false,
  recordatorio_at timestamptz,
  origen jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists tele_consults_estado_idx on public.tele_consults (estado);
create index if not exists tele_consults_customer_idx on public.tele_consults (customer_id);
create index if not exists tele_consults_doctor_idx on public.tele_consults (doctor_id, estado);

create table if not exists public.tele_alerts (
  id uuid primary key default gen_random_uuid(),
  consult_id uuid not null references public.tele_consults(id),
  doctor_id uuid not null references public.profiles(id),
  estado text not null default 'sonando' check (estado in ('sonando','aceptada','rechazada','cerrada')),
  aviso_enviado_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists tele_alerts_sonando_idx on public.tele_alerts (doctor_id) where estado = 'sonando';
create index if not exists tele_alerts_consult_idx on public.tele_alerts (consult_id);

create table if not exists public.tele_transcripts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  consult_id uuid not null unique references public.tele_consults(id),
  appointment_id uuid references public.appointments(id),
  customer_id uuid not null references public.customers(id),
  doctor_id uuid not null references public.profiles(id),
  lineas jsonb not null,
  created_at timestamptz not null default now()
);

-- 5. Recommendations, orders, subscriptions -----------------------------------
create table if not exists public.tele_subscriptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  consult_id uuid not null references public.tele_consults(id),
  customer_id uuid not null references public.customers(id),
  package_id uuid not null references public.tele_packages(id),
  prescription_id uuid references public.prescriptions(id),
  precio numeric not null,
  dias integer not null,
  estado text not null default 'activa' check (estado in ('activa','cancelada','terminada','pago_fallido')),
  proximo_cobro timestamptz not null,
  vence date not null,
  stripe_customer_id text not null,
  stripe_payment_method text not null,
  periodo integer not null default 1,
  intentos integer not null default 0,
  consentimiento_texto text not null,
  consentimiento_at timestamptz not null,
  consentimiento_ip text,
  aviso_enviado_para timestamptz,
  cancelada_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.tele_orders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  folio bigint generated always as identity,
  consult_id uuid not null references public.tele_consults(id),
  customer_id uuid not null references public.customers(id),
  doctor_id uuid references public.profiles(id),
  oferta text not null references public.tele_offers(slug),
  tipo text not null check (tipo in ('paquete','receta','renovacion','laboratorio')),
  package_id uuid references public.tele_packages(id),
  prescription_id uuid references public.prescriptions(id),
  subscription_id uuid references public.tele_subscriptions(id),
  nombre text not null,
  renglones jsonb not null,          -- [{inventory_id,name,cantidad,precio,receta}]
  subtotal numeric not null check (subtotal > 0),
  envio numeric not null default 0,
  total numeric not null,
  cp text not null check (cp ~ '^(0[1-9]|1[0-6])\d{3}$'),
  direccion jsonb,
  estado text not null default 'recomendado' check (estado in
    ('recomendado','por_pagar','pagado','rechazado','cancelado')),
  renovar boolean not null default false,
  consentimiento_texto text,
  consentimiento_at timestamptz,
  consentimiento_ip text,
  stripe_customer_id text,
  stripe_payment_intent text unique,
  pagado_at timestamptz,
  sale_id uuid references public.sales(id),
  entrega text not null default 'por_empacar' check (entrega in ('por_empacar','empacado','en_camino','entregado','en_sucursal')),
  empacado_por text,
  empacado_at timestamptz,
  rastreo text,
  viaje text,
  llega_aprox timestamptz,
  enviado_at timestamptz,
  entregado_at timestamptz,
  faltantes jsonb not null default '[]'::jsonb,
  reembolso_estado text check (reembolso_estado in ('en_proceso','reembolsado','fallido')),
  reembolso_id text,
  reembolso_at timestamptz,
  aviso_pago_enviado_at timestamptz,
  created_at timestamptz not null default now()
);
-- A recommendation exists before the patient types the CP.
alter table public.tele_orders alter column cp drop not null;
create index if not exists tele_orders_consult_idx on public.tele_orders (consult_id);
create index if not exists tele_orders_estado_idx on public.tele_orders (estado, entrega);

-- Videos (patient education), chat, invoices, account links -------------------
create table if not exists public.tele_videos (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  titulo text not null,
  descripcion text not null default '',
  oferta text not null references public.tele_offers(slug),
  package_id uuid references public.tele_packages(id), -- null = whole offer
  enlace text check (enlace is null or enlace ~ '^https://'),
  archivo text,
  activo boolean not null default true,
  orden integer not null default 0,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check ((enlace is null) <> (archivo is null))
);
create table if not exists public.tele_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  customer_id uuid not null references public.customers(id),
  hilo text not null check (hilo in ('medico','soporte')),
  doctor_id uuid references public.profiles(id), -- thread owner when hilo = 'medico'
  de text not null check (de in ('paciente','medico','admin')),
  autor_id uuid references public.profiles(id),
  texto text not null check (length(texto) between 1 and 2000),
  leido_at timestamptz,
  aviso_enviado_at timestamptz,
  created_at timestamptz not null default now(),
  check ((hilo = 'medico') = (doctor_id is not null))
);
create index if not exists tele_messages_idx on public.tele_messages (customer_id, hilo, created_at);
create table if not exists public.tele_invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  order_id uuid not null unique references public.tele_orders(id),
  rfc text not null, razon_social text not null, regimen text not null, cp_fiscal text not null,
  uso_cfdi text not null, email text not null,
  estado text not null default 'solicitada' check (estado in ('solicitada','emitida')),
  folio_fiscal text,
  emitida_at timestamptz,
  created_at timestamptz not null default now()
);
-- An app account that proved it holds the emailed private link.
create table if not exists public.tele_account_links (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  customer_id uuid not null references public.customers(id),
  created_at timestamptz not null default now(),
  primary key (profile_id, customer_id)
);
create table if not exists public.patient_assignments (
  customer_id uuid not null references public.customers(id) on delete cascade,
  doctor_id uuid not null references public.profiles(id),
  assigned_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key (customer_id, doctor_id)
);

-- 6. Doctor pay ---------------------------------------------------------------
create table if not exists public.tele_payouts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  doctor_id uuid not null references public.profiles(id),
  semana date not null,
  total numeric not null,
  referencia text,
  pagado_por uuid references public.profiles(id),
  pagado_at timestamptz not null default now(),
  unique (doctor_id, semana)
);
create table if not exists public.tele_payout_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  doctor_id uuid not null references public.profiles(id),
  tipo text not null check (tipo in ('consulta','comision','ajuste')),
  consult_id uuid references public.tele_consults(id),
  order_id uuid references public.tele_orders(id),
  oferta text,
  paciente_clave text, -- lower(email): first sale per patient and offer
  base numeric not null default 0,
  pct numeric,
  monto numeric not null,
  semana date not null,
  payout_id uuid references public.tele_payouts(id),
  created_at timestamptz not null default now()
);
create unique index if not exists tele_payout_consulta_uq on public.tele_payout_items (consult_id) where tipo = 'consulta';
create unique index if not exists tele_payout_comision_uq on public.tele_payout_items (paciente_clave, oferta) where tipo = 'comision';
create unique index if not exists tele_payout_ajuste_uq on public.tele_payout_items (order_id) where tipo = 'ajuste';

do $$
declare t text;
begin
  foreach t in array array['tele_settings','tele_offers','tele_packages','tele_package_items','tele_invites',
    'tele_doctors','tele_doctor_bank','tele_leads','tele_consults','tele_alerts','tele_transcripts',
    'tele_subscriptions','tele_orders','tele_payouts','tele_payout_items','tele_videos','tele_messages',
    'tele_invoices','tele_account_links','patient_assignments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('telesalud-videos', 'telesalud-videos', false, 524288000, array['video/mp4','video/quicktime','video/webm'])
on conflict (id) do nothing;

-- 7. Existing tables ------------------------------------------------------------
alter table public.prescriptions add column if not exists appointment_id uuid references public.appointments(id);
create index if not exists prescriptions_appointment_idx on public.prescriptions (appointment_id);

-- Who registered the patient: a doctor keeps access to patients they register.
alter table public.customers add column if not exists registrado_por uuid default auth.uid();

alter table public.appointments drop constraint appointments_service_check;
alter table public.appointments add constraint appointments_service_check
  check (service is null or service in ('chequeo','telesalud'));

-- e.firma: the private key never reaches the server any more. No row had one.
alter table public.doctor_efirma alter column key_base64 drop not null;
alter table public.doctor_efirma add constraint doctor_efirma_sin_llave_privada check (key_base64 is null);
alter table public.doctor_profiles add constraint doctor_profiles_sin_llave_privada check (efirma_key_base64 is null);

-- Telesalud sends its own emails; the generic booking emails do not apply.
create or replace function public.enqueue_appointment_notifications()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_customer record;
begin
  if new.customer_id is null then return new; end if;
  if new.service = 'telesalud' then return new; end if;

  select email, phone, full_name into v_customer
  from customers where id = new.customer_id;

  if v_customer.email is not null then
    insert into notification_queue (org_id, channel, recipient, template, payload, scheduled_for)
    values (new.org_id, 'email', v_customer.email, 'booking_confirmation',
            jsonb_build_object('appointment_id', new.id, 'patient_name', v_customer.full_name,
                               'appointment_date', new.appointment_date, 'type', new.type),
            now());
    if new.appointment_date > now() + interval '24 hours' then
      insert into notification_queue (org_id, channel, recipient, template, payload, scheduled_for)
      values (new.org_id, 'email', v_customer.email, 'appointment_reminder',
              jsonb_build_object('appointment_id', new.id, 'patient_name', v_customer.full_name,
                                 'appointment_date', new.appointment_date, 'type', new.type),
              new.appointment_date - interval '24 hours');
    end if;
  end if;

  if v_customer.phone is not null then
    insert into notification_queue (org_id, channel, recipient, template, payload, scheduled_for)
    values (new.org_id, 'whatsapp', v_customer.phone, 'booking_confirmation',
            jsonb_build_object('appointment_id', new.id, 'patient_name', v_customer.full_name,
                               'appointment_date', new.appointment_date, 'type', new.type),
            now());
  end if;

  return new;
end;
$function$;

-- 8. Telesalud-only doctors: isolation ---------------------------------------------
create or replace function public.is_tele_only()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from tele_doctors where profile_id = auth.uid() and solo_tele)
$$;
create or replace function public.is_tele_doctor()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from tele_doctors t join profiles p on p.id = t.profile_id
                  where t.profile_id = auth.uid() and t.estado = 'aprobado'
                    and p.role = 'doctor' and p.deactivated_at is null)
$$;
create or replace function public.is_doctor_user()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'doctor')
$$;
-- Org staff who are not doctors (POS search functions).
create or replace function public.is_pos_staff()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.is_org_staff() and not public.is_doctor_user()
$$;
-- Is p_doctor this patient's doctor? (assigned, booked with, or has attended)
create or replace function public.medico_trata(p_doctor uuid, p_customer uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from appointments a where a.customer_id = p_customer and a.doctor_id = p_doctor and a.status <> 'cancelled')
      or exists (select 1 from patient_assignments x where x.customer_id = p_customer and x.doctor_id = p_doctor)
      or exists (select 1 from consulta_notes n where n.customer_id = p_customer and n.doctor_id = p_doctor)
      or exists (select 1 from medical_notes m where m.customer_id = p_customer and m.doctor_id = p_doctor)
      or exists (select 1 from prescriptions r where r.customer_id = p_customer and r.doctor_id = p_doctor)
      or exists (select 1 from customers c where c.id = p_customer and c.registrado_por = p_doctor)
$$;
-- Waiting right now and no ACTIVE doctor has them (patients of doctors who
-- left the pharmacy become unassigned again, or nobody could attend them).
create or replace function public.paciente_sin_medico_en_espera(p_customer uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select (exists (select 1 from appointments a where a.customer_id = p_customer and a.doctor_id is null
                    and a.status in ('pending','confirmed','in_consulta'))
          or exists (select 1 from tele_consults t where t.customer_id = p_customer and t.estado = 'espera'))
     and not exists (
       select 1 from profiles p join doctor_profiles d on d.profile_id = p.id and d.is_active
        where p.role = 'doctor' and p.deactivated_at is null and public.medico_trata(p.id, p_customer))
$$;
-- THE rule: a doctor sees their own patients, plus waiting patients who have
-- never met a doctor (any doctor may take those).
create or replace function public.doctor_sees(p_customer uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select p_customer is not null
     and exists (select 1 from profiles p where p.id = auth.uid() and p.role = 'doctor' and p.deactivated_at is null
                   and not exists (select 1 from tele_doctors t where t.profile_id = p.id and t.solo_tele and t.estado <> 'aprobado'))
     and (public.medico_trata(auth.uid(), p_customer) or public.paciente_sin_medico_en_espera(p_customer))
$$;
revoke all on function public.medico_trata(uuid, uuid), public.paciente_sin_medico_en_espera(uuid) from public, anon, authenticated;
grant execute on function public.medico_trata(uuid, uuid), public.paciente_sin_medico_en_espera(uuid) to service_role;
revoke all on function public.is_tele_only(), public.is_tele_doctor(), public.doctor_sees(uuid), public.is_doctor_user(), public.is_pos_staff() from public;
-- anon evaluates policies too, so it needs EXECUTE (always false for it)
grant execute on function public.is_tele_only(), public.is_tele_doctor(), public.doctor_sees(uuid), public.is_doctor_user(), public.is_pos_staff() to anon, authenticated, service_role;

create or replace function public.is_clinical_staff()
 returns boolean language sql stable security definer set search_path to 'public'
as $function$
  select exists (
    select 1 from profiles
    where id = auth.uid()
      and role in ('admin','doctor')
      and deactivated_at is null
      and not exists (select 1 from tele_doctors t where t.profile_id = profiles.id and t.solo_tele)
  )
$function$;
create or replace function public.is_org_staff()
 returns boolean language sql stable security definer set search_path to 'public'
as $function$
  select exists (
    select 1 from profiles
    where id = auth.uid()
      and role in ('admin','pos','inventory','doctor')
      and deactivated_at is null
      and not exists (select 1 from tele_doctors t where t.profile_id = profiles.id and t.solo_tele)
  )
$function$;

create policy tele_doctor_customers_select on public.customers for select to authenticated using ((public.is_tele_doctor() and public.doctor_sees(id)));
create policy tele_doctor_customers_update on public.customers for update to authenticated using ((public.is_tele_doctor() and public.doctor_sees(id))) with check ((public.is_tele_doctor() and public.doctor_sees(id)));
create policy tele_doctor_appointments_select on public.appointments for select to authenticated using (doctor_id = auth.uid() and public.is_tele_doctor());
create policy tele_doctor_appointments_update on public.appointments for update to authenticated
  using (doctor_id = auth.uid() and public.is_tele_doctor()) with check (doctor_id = auth.uid() and public.is_tele_doctor());
create policy tele_doctor_notes_select on public.consulta_notes for select to authenticated using ((public.is_tele_doctor() and public.doctor_sees(customer_id)));
create policy tele_doctor_notes_insert on public.consulta_notes for insert to authenticated
  with check (doctor_id = auth.uid() and org_id = public.get_my_org_id() and (public.is_tele_doctor() and public.doctor_sees(customer_id)));
create policy tele_doctor_drafts on public.consulta_drafts for all to authenticated
  using (doctor_id = auth.uid() and public.is_tele_doctor())
  with check (doctor_id = auth.uid() and org_id = public.get_my_org_id() and (public.is_tele_doctor() and public.doctor_sees(customer_id)));
create policy tele_doctor_historia_select on public.historia_clinica for select to authenticated using ((public.is_tele_doctor() and public.doctor_sees(customer_id)));
create policy tele_doctor_historia_insert on public.historia_clinica for insert to authenticated
  with check (doctor_id = auth.uid() and org_id = public.get_my_org_id() and (public.is_tele_doctor() and public.doctor_sees(customer_id)));
create policy tele_doctor_medical_notes_select on public.medical_notes for select to authenticated using ((public.is_tele_doctor() and public.doctor_sees(customer_id)));
create policy tele_doctor_rx_select on public.prescriptions for select to authenticated using ((public.is_tele_doctor() and public.doctor_sees(customer_id)));
create policy tele_doctor_rx_update on public.prescriptions for update to authenticated
  using (doctor_id = auth.uid() and public.is_tele_doctor()) with check (doctor_id = auth.uid() and public.is_tele_doctor());
create policy tele_doctor_consents_select on public.consent_documents for select to authenticated using ((public.is_tele_doctor() and public.doctor_sees(customer_id)));
create policy tele_doctor_inventory_select on public.inventory for select to authenticated using (org_id = public.get_my_org_id() and public.is_tele_doctor());
create policy tele_doctor_locations_select on public.locations for select to authenticated using (org_id = public.get_my_org_id() and public.is_tele_doctor());
create policy tele_doctor_shifts_select on public.doctor_shifts for select to authenticated using (doctor_id = auth.uid() and public.is_tele_doctor());
create policy tele_doctor_audit_insert on public.audit_log for insert to authenticated
  with check (user_id = auth.uid() and org_id = public.get_my_org_id() and public.is_tele_doctor());
grant select on public.tele_transcripts to authenticated;
create policy tele_transcripts_read on public.tele_transcripts for select to authenticated using (
  (org_id = public.get_my_org_id() and public.is_clinical_staff()) or (public.is_tele_doctor() and public.doctor_sees(customer_id))
  or customer_id in (select c.id from public.customers c where c.profile_id = auth.uid()));

-- 8b. ALL doctors: only their patients. RESTRICTIVE = ANDed with every other policy.
create policy medico_solo_sus_pacientes on public.customers as restrictive for all to authenticated
  using (not (select public.is_doctor_user()) or registrado_por = (select auth.uid()) or profile_id = (select auth.uid()) or public.doctor_sees(id))
  with check (not (select public.is_doctor_user()) or registrado_por = (select auth.uid()) or profile_id = (select auth.uid()) or public.doctor_sees(id));
create policy medico_solo_sus_pacientes on public.appointments as restrictive for all to authenticated
  using (not (select public.is_doctor_user())
         or (customer_id is null and (doctor_id is null or doctor_id = (select auth.uid()))) or public.doctor_sees(customer_id))
  with check (not (select public.is_doctor_user())
         or (customer_id is null and (doctor_id is null or doctor_id = (select auth.uid()))) or public.doctor_sees(customer_id));
do $$
declare t text;
begin
  -- tables with a treating doctor on the row: walk-ins (no customer) only if own
  foreach t in array array['consulta_notes','consulta_drafts','medical_notes','prescriptions','historia_clinica','historia_drafts'] loop
    execute format('create policy medico_solo_sus_pacientes on public.%I as restrictive for all to authenticated
      using (not (select public.is_doctor_user()) or (customer_id is null and doctor_id = (select auth.uid())) or public.doctor_sees(customer_id))
      with check (not (select public.is_doctor_user()) or (customer_id is null and doctor_id = (select auth.uid())) or public.doctor_sees(customer_id))', t);
  end loop;
  foreach t in array array['consent_documents','customer_documents','medical_history_versions','patient_health_records',
      'patient_emergency_info','sales','memberships','preorders','pulsera_daily','coin_enrollments','coin_ledger',
      'coin_redemptions'] loop
    execute format('create policy medico_solo_sus_pacientes on public.%I as restrictive for all to authenticated
      using (not (select public.is_doctor_user()) or public.doctor_sees(customer_id))
      with check (not (select public.is_doctor_user()) or public.doctor_sees(customer_id))', t);
  end loop;
end $$;
-- Controlled-drug register: patient names, no customer link → not for doctors.
create policy medico_solo_sus_pacientes on public.controlled_register as restrictive for all to authenticated
  using (not (select public.is_doctor_user())) with check (not (select public.is_doctor_user()));
-- Files: patient-documents/<org>/<customer>/… and customer-documents/recetas/<org>/<customer>/…
create or replace function public.doctor_sees_archivo(p_bucket text, p_name text)
returns boolean language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.is_doctor_user() or p_bucket not in ('patient-documents','customer-documents') then return true; end if;
  return public.doctor_sees((case when p_bucket = 'patient-documents' then split_part(p_name, '/', 2) else split_part(p_name, '/', 3) end)::uuid);
exception when others then return false;
end $$;
revoke all on function public.doctor_sees_archivo(text, text) from public;
grant execute on function public.doctor_sees_archivo(text, text) to anon, authenticated, service_role;
create policy medico_solo_sus_pacientes on storage.objects as restrictive for all to authenticated
  using (public.doctor_sees_archivo(bucket_id, name)) with check (public.doctor_sees_archivo(bucket_id, name));

-- Definer functions skip RLS: the POS search/lookup ones are for POS and
-- admin, not doctors (the doctor portal never calls them).
do $$
declare f record; d text;
begin
  for f in select oid, proname from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('pos_search_customers','pos_search_prescriptions','pos_search_memberships','pos_get_membership',
                      'pos_get_sale_for_return','pos_create_customer','coins_staff_lookup','coins_staff_chequeos') loop
    d := pg_get_functiondef(f.oid);
    if d !~ 'is_org_staff\(\)' then raise exception 'sin is_org_staff: %', f.proname; end if;
    execute replace(d, 'is_org_staff()', 'is_pos_staff()');
  end loop;
end $$;

-- Older policies that only compare org_id would let an outside doctor in.
create policy tele_only_fuera on public.expenses as restrictive for all to authenticated using (not public.is_tele_only()) with check (not public.is_tele_only());
create policy tele_only_fuera on public.manual_revenue as restrictive for all to authenticated using (not public.is_tele_only()) with check (not public.is_tele_only());
create policy tele_only_fuera on public.shift_point_events as restrictive for all to authenticated using (not public.is_tele_only()) with check (not public.is_tele_only());
create policy tele_only_fuera on public.shift_activity_counts as restrictive for all to authenticated using (not public.is_tele_only()) with check (not public.is_tele_only());

-- Cancelling a visit: doctors only for their own patients (telesalud included).
do $$
declare d text := pg_get_functiondef('public.cancel_appointment_staff(uuid,text)'::regprocedure);
begin
  if position('or not is_org_staff() then' in d) = 0 then raise exception 'cancel_appointment_staff cambió'; end if;
  execute replace(d, 'or not is_org_staff() then',
    'or not (is_org_staff() or is_tele_doctor())
     or (is_doctor_user() and v_appt.doctor_id is distinct from auth.uid()
         and not (v_appt.doctor_id is null and (v_appt.customer_id is null or doctor_sees(v_appt.customer_id)))) then');
end $$;

-- Guards that treat every non-staff caller as a patient.
create or replace function public.appointments_customer_update_guard()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  -- Telesalud doctor on their own consult: status and consult times only.
  if auth.uid() is not null and OLD.doctor_id = auth.uid() and OLD.service = 'telesalud' and public.is_tele_doctor() and not public.is_org_staff() then
    if to_jsonb(NEW) - array['status','consulta_started_at','consulta_ended_at','cancelled_reason','notes']
       is distinct from to_jsonb(OLD) - array['status','consulta_started_at','consulta_ended_at','cancelled_reason','notes'] then
      raise exception 'No puedes modificar los datos de la cita';
    end if;
    return NEW;
  end if;

  if current_user in ('postgres', 'supabase_admin', 'service_role')
     or current_setting('request.jwt.claims', true) is null
     or coalesce(current_setting('request.jwt.claims', true), '') like '%service_role%'
     or public.is_org_staff() then
    return NEW;
  end if;

  if NEW.status is distinct from OLD.status and NEW.status <> 'cancelled' then
    raise exception 'Solo puedes cancelar tu cita';
  end if;

  if NEW.id is distinct from OLD.id
     or NEW.org_id is distinct from OLD.org_id
     or NEW.customer_id is distinct from OLD.customer_id
     or NEW.doctor_id is distinct from OLD.doctor_id
     or NEW.walkin_name is distinct from OLD.walkin_name
     or NEW.walkin_phone is distinct from OLD.walkin_phone
     or NEW.appointment_date is distinct from OLD.appointment_date
     or NEW.notes is distinct from OLD.notes
     or NEW.type is distinct from OLD.type
     or NEW.meeting_url is distinct from OLD.meeting_url
     or NEW.meeting_id is distinct from OLD.meeting_id
     or NEW.meeting_url_staff is distinct from OLD.meeting_url_staff
     or NEW.payment_status is distinct from OLD.payment_status
     or NEW.payment_ref is distinct from OLD.payment_ref
     or NEW.nurse_vitals is distinct from OLD.nurse_vitals
     or NEW.nurse_vitals_by is distinct from OLD.nurse_vitals_by
     or NEW.nurse_vitals_by_name is distinct from OLD.nurse_vitals_by_name
     or NEW.consulta_started_at is distinct from OLD.consulta_started_at
     or NEW.consulta_ended_at is distinct from OLD.consulta_ended_at
     or NEW.original_doctor_id is distinct from OLD.original_doctor_id
     or NEW.taken_over_by is distinct from OLD.taken_over_by
     or NEW.taken_over_at is distinct from OLD.taken_over_at
     or NEW.created_at is distinct from OLD.created_at then
    raise exception 'No puedes modificar los datos de la cita';
  end if;

  return NEW;
end;
$function$;

create or replace function public.customers_self_update_guard()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  -- Telesalud doctor: only the clinical fields of their own patient.
  if auth.uid() is not null and OLD.profile_id is distinct from auth.uid() and public.is_tele_only() then
    if to_jsonb(NEW) - array['medical_history','height','weight','sexo','curp','birth_state','sexo_check','updated_at']
       is distinct from to_jsonb(OLD) - array['medical_history','height','weight','sexo','curp','birth_state','sexo_check','updated_at'] then
      raise exception 'Solo puedes actualizar los datos clínicos del paciente';
    end if;
    return NEW;
  end if;

  if current_user in ('postgres', 'supabase_admin', 'service_role')
     or current_setting('request.jwt.claims', true) is null
     or coalesce(current_setting('request.jwt.claims', true), '') like '%service_role%'
     or public.is_org_staff() then
    return NEW;
  end if;

  if NEW.id is distinct from OLD.id
     or NEW.org_id is distinct from OLD.org_id
     or NEW.email is distinct from OLD.email
     or NEW.notes is distinct from OLD.notes
     or NEW.medical_history is distinct from OLD.medical_history
     or NEW.guardian_name is distinct from OLD.guardian_name
     or NEW.guardian_relationship is distinct from OLD.guardian_relationship
     or NEW.guardian_id_ref is distinct from OLD.guardian_id_ref
     or NEW.profile_id is distinct from OLD.profile_id
     or NEW.created_at is distinct from OLD.created_at then
    raise exception 'No puedes modificar esos datos; pide ayuda en sucursal';
  end if;

  return NEW;
end;
$function$;

create or replace function public.tele_transcripts_inmutable()
returns trigger language plpgsql set search_path to '' as $$
begin raise exception 'La transcripción forma parte del expediente y no puede modificarse ni eliminarse'; end $$;
create trigger tele_transcripts_inmutable_trg before update or delete on public.tele_transcripts
  for each row execute function public.tele_transcripts_inmutable();

-- 9. Dispatch: one more doctor every N seconds until somebody accepts --------------------
-- A returning patient goes only to their own telesalud doctor(s); a patient
-- who has none may be taken by any approved doctor.
create or replace function public.tele_puede_tomar(p_consult uuid, p_doctor uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from tele_doctors where profile_id = p_doctor and estado = 'aprobado')
     and exists (select 1 from tele_consults c where c.id = p_consult and (
       public.medico_trata(p_doctor, c.customer_id)
       or not exists (select 1 from tele_doctors t join profiles p on p.id = t.profile_id and p.role = 'doctor' and p.deactivated_at is null
                       where t.estado = 'aprobado' and public.medico_trata(t.profile_id, c.customer_id))))
$$;

create or replace function public.tele_medicos_disponibles(p_consult uuid)
returns table (doctor_id uuid, en_linea boolean) language sql stable security definer set search_path to 'public' as $$
  with ahora as (select now() at time zone 'America/Mexico_City' as t)
  select t.profile_id, (t.en_linea and t.last_seen > now() - interval '150 seconds') as online
    from tele_doctors t
    join profiles p on p.id = t.profile_id and p.role = 'doctor' and p.deactivated_at is null
    join doctor_profiles d on d.profile_id = t.profile_id and d.is_active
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

create or replace function public.tele_tick()
returns integer language plpgsql security definer set search_path to 'public' as $$
declare
  c record;
  s record;
  v_doc uuid;
  v_max integer;
  n integer := 0;
begin
  for c in select * from tele_consults where estado = 'espera' for update skip locked loop
    select * into s from tele_settings where org_id = c.org_id;
    -- a booked visit waits longer: the assigned doctor may be finishing another one
    v_max := case when c.programada is not null then greatest(600, s.segundos_max_espera) else s.segundos_max_espera end;
    if c.paciente_visto_at < now() - interval '120 seconds' then
      update tele_alerts set estado = 'cerrada' where consult_id = c.id and estado = 'sonando';
      update tele_consults set estado = case when programada is not null then 'agendada' else 'lista' end,
             en_cola_desde = null, ultimo_aviso_at = null where id = c.id;
      delete from tele_alerts where consult_id = c.id; -- queue again from scratch if they return
      continue;
    end if;
    if c.ultimo_aviso_at is null or c.ultimo_aviso_at <= now() - make_interval(secs => s.segundos_entre_medicos) then
      v_doc := null;
      if c.programada is not null and c.doctor_id is not null
         and not exists (select 1 from tele_alerts a where a.consult_id = c.id) then
        v_doc := c.doctor_id; -- the booked doctor goes first
      else
        select m.doctor_id into v_doc from tele_medicos_disponibles(c.id) m limit 1;
      end if;
      if v_doc is not null then
        insert into tele_alerts (consult_id, doctor_id) values (c.id, v_doc);
        update tele_doctors set last_alerted_at = now() where profile_id = v_doc;
        update tele_consults set ultimo_aviso_at = now() where id = c.id;
        n := n + 1;
      end if;
    end if;
    if c.en_cola_desde < now() - make_interval(secs => v_max)
       or (v_doc is null and not exists (select 1 from tele_alerts a where a.consult_id = c.id and a.estado = 'sonando')) then
      update tele_alerts set estado = 'cerrada' where consult_id = c.id and estado = 'sonando';
      update tele_consults set estado = 'sin_medico', aviso_admin_pendiente = true where id = c.id;
    end if;
  end loop;
  return n;
end $$;

-- pg_cron entry point: dispatch, then wake the edge function only if there is
-- something to send. Emails are never sent from SQL.
create or replace function public.tele_cron()
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not exists (select 1 from tele_consults where estado = 'espera' or aviso_admin_pendiente)
     and not exists (select 1 from tele_alerts where aviso_enviado_at is null and estado = 'sonando') then
    return;
  end if;
  perform public.tele_tick();
  if exists (select 1 from tele_alerts where aviso_enviado_at is null and estado = 'sonando')
     or exists (select 1 from tele_consults where aviso_admin_pendiente) then
    perform public.call_edge_internal('telesalud', 'tele-avisos', '{"accion":"cron_avisos"}'::jsonb);
  end if;
end $$;

create or replace function public.tele_aceptar(p_consult uuid, p_doctor uuid)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare c tele_consults; v_appt uuid;
begin
  perform 1 from tele_doctors t join profiles p on p.id = t.profile_id
    where t.profile_id = p_doctor and t.estado = 'aprobado' and p.role = 'doctor' and p.deactivated_at is null
    for update of t;
  if not found then raise exception 'MEDICO_NO_APROBADO'; end if;
  if exists (select 1 from tele_consults where doctor_id = p_doctor and estado = 'aceptada' and id <> p_consult
              and aceptada_at > now() - interval '90 minutes') then
    raise exception 'MEDICO_OCUPADO';
  end if;
  select * into c from tele_consults where id = p_consult for update;
  if c.id is null then raise exception 'NO_EXISTE'; end if;
  if c.estado = 'aceptada' and c.doctor_id = p_doctor then return c.appointment_id; end if;
  if c.estado <> 'espera' then raise exception 'YA_TOMADA'; end if;
  if not public.tele_puede_tomar(p_consult, p_doctor) then raise exception 'NO_ASIGNADO'; end if;
  if c.appointment_id is null then
    insert into appointments (org_id, customer_id, doctor_id, appointment_date, status, type, payment_status, service, consulta_started_at)
    values (c.org_id, c.customer_id, p_doctor, now(), 'in_consulta', 'video', 'waived', 'telesalud', now())
    returning id into v_appt;
  else
    v_appt := c.appointment_id;
    update appointments set original_doctor_id = case when doctor_id is distinct from p_doctor then doctor_id else original_doctor_id end,
           doctor_id = p_doctor, status = 'in_consulta', consulta_started_at = now() where id = v_appt;
  end if;
  insert into patient_assignments (customer_id, doctor_id) values (c.customer_id, p_doctor) on conflict do nothing;
  update tele_consults set estado = 'aceptada', doctor_id = p_doctor, aceptada_at = now(), appointment_id = v_appt where id = p_consult;
  update tele_alerts set estado = case when doctor_id = p_doctor then 'aceptada' else 'cerrada' end
   where consult_id = p_consult and estado = 'sonando';
  return v_appt;
end $$;

-- Completed consult → fixed pay. Fires whichever screen closes the visit.
create or replace function public.tele_on_appointment_status()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare c tele_consults; v_pago numeric;
begin
  if new.service is distinct from 'telesalud' or new.status is not distinct from old.status then return new; end if;
  select * into c from tele_consults where appointment_id = new.id for update;
  if c.id is null then return new; end if;
  if new.status = 'completed' and c.estado = 'aceptada' then
    update tele_consults set estado = 'completada', terminada_at = now() where id = c.id;
    select coalesce(d.pago_consulta, s.pago_consulta) into v_pago
      from tele_settings s left join tele_doctors d on d.profile_id = c.doctor_id where s.org_id = c.org_id;
    insert into tele_payout_items (org_id, doctor_id, tipo, consult_id, oferta, base, monto, semana)
    values (c.org_id, c.doctor_id, 'consulta', c.id, c.oferta, v_pago, v_pago,
            date_trunc('week', now() at time zone 'America/Mexico_City')::date)
    on conflict do nothing;
  elsif new.status = 'cancelled' and c.estado not in ('completada','cancelada') then
    update tele_consults set estado = 'cancelada', terminada_at = now() where id = c.id;
    update tele_alerts set estado = 'cerrada' where consult_id = c.id and estado = 'sonando';
  end if;
  return new;
end $$;
create trigger tele_on_appointment_status_trg after update of status on public.appointments
  for each row execute function public.tele_on_appointment_status();

-- 10. Booking ---------------------------------------------------------------------------
create or replace function public.tele_slots_medico(p_desde date, p_dias integer)
returns table (doctor_id uuid, inicio timestamptz) language sql stable security definer set search_path to 'public' as $$
  select t.profile_id, x.inicio
    from tele_doctors t
    join profiles p on p.id = t.profile_id and p.role = 'doctor' and p.deactivated_at is null
    join doctor_profiles d on d.profile_id = t.profile_id and d.is_active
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
  update tele_consults set estado = 'agendada', programada = p_inicio, doctor_id = v_doc, appointment_id = v_appt,
         en_cola_desde = null, ultimo_aviso_at = null, recordatorio_at = null, aviso_admin_pendiente = false where id = c.id;
  return v_appt;
end $$;

-- 11. Paid order → sale, stock, commission (idempotent) -------------------------------------
create or replace function public.tele_marcar_pagado(p_order uuid, p_intent text, p_monto numeric)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare
  o tele_orders; c tele_consults; r jsonb; v_inv record; v_sale uuid; v_cust record;
  v_faltan jsonb := '[]'::jsonb; v_qty integer; v_saca integer; v_suma numeric := 0; v_rx text; v_pct numeric; v_com boolean;
begin
  select * into o from tele_orders where id = p_order for update;
  if o.id is null then raise exception 'NO_EXISTE'; end if;
  if o.estado = 'pagado' or o.sale_id is not null then return false; end if; -- refunded orders are never re-opened
  if o.stripe_payment_intent is distinct from p_intent then raise exception 'PAGO_NO_CORRESPONDE'; end if;
  if round(p_monto, 2) <> round(o.total, 2) then raise exception 'MONTO_NO_COINCIDE'; end if;
  select * into c from tele_consults where id = o.consult_id;
  select full_name, curp into v_cust from customers where id = o.customer_id;
  select prescription_number into v_rx from prescriptions where id = o.prescription_id;

  insert into sales (org_id, location_id, customer_id, patient_name, patient_curp, payment_method,
                     subtotal, total, status, voided, timestamp, salesperson, salesperson_name)
  values (o.org_id, (select id from locations where org_id = o.org_id order by created_at limit 1), o.customer_id,
          v_cust.full_name, v_cust.curp, 'card', o.total, o.total, 'processing', false, now(), 'Telesalud', 'Telesalud')
  returning id into v_sale;

  for r in select value from jsonb_array_elements(o.renglones) loop
    v_qty := (r->>'cantidad')::integer;
    v_suma := v_suma + (r->>'precio')::numeric * v_qty;
    select id, name, quantity, expiration_date into v_inv from inventory where id = (r->>'inventory_id')::uuid for update;
    if v_inv.id is null or (v_inv.expiration_date is not null
         and v_inv.expiration_date < (now() at time zone 'America/Mexico_City')::date) then
      -- the payment already happened: record the line, flag it for the packer
      insert into sale_items (sale_id, name, quantity, price, requires_prescription, prescription_id, rx_number)
      values (v_sale, r->>'name', v_qty, (r->>'precio')::numeric, coalesce((r->>'receta')::boolean, false), o.prescription_id, v_rx);
      v_faltan := v_faltan || jsonb_build_object('name', r->>'name', 'faltan', v_qty);
      continue;
    end if;
    v_saca := case when o.tipo = 'laboratorio' then 0 else least(greatest(v_inv.quantity, 0), v_qty) end;
    insert into sale_items (sale_id, inventory_id, name, quantity, price, prescription_id, rx_number)
    values (v_sale, v_inv.id, v_inv.name, v_qty, (r->>'precio')::numeric,
            case when (r->>'receta')::boolean then o.prescription_id end,
            case when (r->>'receta')::boolean then v_rx end);
    if v_saca > 0 then
      update inventory set quantity = quantity - v_saca, sales_count = coalesce(sales_count, 0) + v_saca, updated_at = now() where id = v_inv.id;
      insert into inventory_movements (org_id, inventory_id, type, quantity_change, previous_quantity, new_quantity,
                                       reference_id, reference_type, reason, user_name)
      values (o.org_id, v_inv.id, 'sale', -v_saca, v_inv.quantity, v_inv.quantity - v_saca, v_sale, 'sale', v_inv.name, 'telesalud');
    end if;
    if v_saca < v_qty and o.tipo <> 'laboratorio' then
      v_faltan := v_faltan || jsonb_build_object('name', v_inv.name, 'faltan', v_qty - v_saca);
    end if;
  end loop;
  -- sale totals are recomputed from sale_items when the order is completed
  if o.subtotal - v_suma <> 0 then
    insert into sale_items (sale_id, name, quantity, price) values (v_sale, 'Programa mensual y seguimiento médico', 1, o.subtotal - v_suma);
  end if;
  if o.envio > 0 then
    insert into sale_items (sale_id, name, quantity, price) values (v_sale, 'Envío a domicilio CDMX', 1, o.envio);
  end if;
  insert into sale_payments (sale_id, payment_method, amount, reference_number) values (v_sale, 'card', o.total, p_intent);

  update tele_orders set estado = 'pagado', pagado_at = now(), sale_id = v_sale, faltantes = v_faltan,
         entrega = case when o.tipo = 'laboratorio' then 'en_sucursal' else entrega end where id = o.id;

  select genera_comision into v_com from tele_offers where slug = o.oferta;
  if v_com and o.tipo in ('paquete','receta')
     and (select comisiones_habilitadas from tele_settings where org_id = o.org_id) and o.doctor_id is not null then
    select coalesce(d.comision_pct, s.comision_pct) into v_pct
      from tele_settings s left join tele_doctors d on d.profile_id = o.doctor_id where s.org_id = o.org_id;
    insert into tele_payout_items (org_id, doctor_id, tipo, consult_id, order_id, oferta, paciente_clave, base, pct, monto, semana)
    values (o.org_id, o.doctor_id, 'comision', o.consult_id, o.id, o.oferta, lower(c.email), o.subtotal, v_pct,
            round(o.subtotal * v_pct / 100, 2), date_trunc('week', now() at time zone 'America/Mexico_City')::date)
    on conflict do nothing;
  end if;

  insert into notifications (org_id, profile_id, type, title, message, related_id, related_table)
  select o.org_id, p.id, 'order', 'Nuevo pedido de telesalud pagado',
         'Pedido T-' || o.folio || ' por $' || to_char(o.total, 'FM999,990.00') || ' listo para empacar.', o.id, 'tele_orders'
    from profiles p where p.org_id = o.org_id and p.role = 'admin' and p.deactivated_at is null;
  return true;
end $$;

-- Stripe refund confirmed → void the sale and put the stock back.
create or replace function public.tele_reembolsado(p_order uuid, p_refund text)
returns void language plpgsql security definer set search_path to 'public' as $$
declare o tele_orders; m record;
begin
  select * into o from tele_orders where id = p_order for update;
  if o.reembolso_estado = 'reembolsado' then return; end if;
  if o.estado <> 'pagado' or o.entrega in ('en_camino','entregado') then raise exception 'YA_ENVIADO'; end if;
  update tele_orders set reembolso_estado = 'reembolsado', reembolso_id = p_refund, reembolso_at = now(), estado = 'cancelado' where id = o.id;
  for m in select inventory_id, sum(-quantity_change)::integer as q from inventory_movements
            where reference_id = o.sale_id and reference_type = 'sale' and type = 'sale' group by 1 loop
    insert into inventory_movements (org_id, inventory_id, type, quantity_change, previous_quantity, new_quantity, reference_id, reference_type, reason, user_name)
    select o.org_id, i.id, 'void', m.q, i.quantity, i.quantity + m.q, o.sale_id, 'sale', 'Reembolso telesalud T-' || o.folio, 'telesalud' from inventory i where i.id = m.inventory_id;
    update inventory set quantity = quantity + m.q, updated_at = now() where id = m.inventory_id;
  end loop;
  update sales set voided = true, status = 'cancelled', voided_by = 'Telesalud', voided_at = now(), voided_reason = 'Reembolso antes de envío' where id = o.sale_id;
end $$;

-- Voided sale → cancelled and the commission reversed.
create or replace function public.tele_on_sale_voided()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare o tele_orders; i tele_payout_items;
begin
  if not coalesce(new.voided, false) or coalesce(old.voided, false) then return new; end if;
  select * into o from tele_orders where sale_id = new.id for update;
  if o.id is null then return new; end if;
  update tele_orders set estado = 'cancelado' where id = o.id;
  select * into i from tele_payout_items where order_id = o.id and tipo = 'comision';
  if i.id is not null then
    insert into tele_payout_items (org_id, doctor_id, tipo, consult_id, order_id, oferta, base, pct, monto, semana)
    values (i.org_id, i.doctor_id, 'ajuste', i.consult_id, i.order_id, i.oferta, -i.base, i.pct, -i.monto,
            date_trunc('week', now() at time zone 'America/Mexico_City')::date)
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger tele_on_sale_voided_trg after update of voided on public.sales
  for each row execute function public.tele_on_sale_voided();

do $$
declare f text;
begin
  foreach f in array array['tele_puede_tomar(uuid,uuid)','tele_reembolsado(uuid,text)','tele_medicos_disponibles(uuid)','tele_tick()','tele_cron()','tele_aceptar(uuid,uuid)',
    'tele_slots_medico(date,integer)','tele_agendar(uuid,timestamptz)','tele_marcar_pagado(uuid,text,numeric)',
    'tele_on_appointment_status()','tele_on_sale_voided()','tele_transcripts_inmutable()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

