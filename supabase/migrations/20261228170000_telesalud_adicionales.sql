-- Other reasons the patient added next to the main one ("¿Te interesa algo más?").
-- Slugs of tele_offers. The symptom screen was removed from /consulta: `respuestas`
-- and tele_offers.preguntas stay only for visits made before that change.
alter table public.tele_consults add column if not exists adicionales text[] not null default '{}';
comment on column public.tele_consults.adicionales is 'Motivos adicionales elegidos por el paciente (slugs de tele_offers); el principal es oferta';
