-- Telesalud schedules. Apply AFTER the telesalud edge function is deployed.
select cron.schedule('tele-despacho', '10 seconds', 'select public.tele_cron()');
select cron.schedule('tele-mantenimiento', '7,17,27,37,47,57 * * * *',
  $c$select public.call_edge_internal('telesalud', 'tele-mantenimiento', '{"accion":"cron_mantenimiento"}'::jsonb)$c$);
-- The 10-second job logs one row per run; keep two days.
select cron.schedule('tele-limpia-bitacora', '23 9 * * *',
  $c$delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname = 'tele-despacho') and end_time < now() - interval '2 days'$c$);
