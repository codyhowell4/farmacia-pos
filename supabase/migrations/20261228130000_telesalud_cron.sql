-- Telesalud schedules. Apply AFTER the telesalud edge function is deployed.
select cron.schedule('tele-despacho', '10 seconds', 'select public.tele_cron()');
select cron.schedule('tele-mantenimiento', '7,17,27,37,47,57 * * * *',
  $c$select public.call_edge_internal('telesalud', 'tele-mantenimiento', '{"accion":"cron_mantenimiento"}'::jsonb)$c$);
