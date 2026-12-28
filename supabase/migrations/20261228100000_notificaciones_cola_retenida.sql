-- ============================================================
-- Notification queue: reconnect the sender WITHOUT flushing the backlog.
--
-- Since 2026-10-07 send-notifications answered 401 to pg_cron and to the
-- enqueue trigger (neither sent the x-cron-secret header), so messages piled
-- up as 'pending'. The owner decided nothing old may be sent: every row that
-- is pending today becomes 'held' (kept, never sent, listed for his review).
--
-- 1. held: backlog parked.
-- 2. internal cron token: random, generated here, stored in Vault (never in
--    the repo). check_internal_cron_token() lets edge functions verify it.
-- 3. trigger + cron send that token.
-- The edge function also parks (never sends) rows more than 24 h late, so a
-- future outage cannot end in a burst of stale messages.
-- ============================================================

update public.notification_queue
   set status = 'held',
       error = 'Retenido 2026-12-28: acumulado mientras el envío estaba caído; no enviar sin autorización del dueño'
 where status = 'pending'
   and created_at < now();

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'internal_cron_token') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'internal_cron_token',
                                'pg_cron/pg_net → edge functions (send-notifications, telesalud)');
  end if;
end $$;

create or replace function public.check_internal_cron_token(p_token text)
returns boolean language sql stable security definer set search_path to '' as $$
  select coalesce(length(p_token), 0) = 64 and exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'internal_cron_token' and s.decrypted_secret = p_token)
$$;
revoke all on function public.check_internal_cron_token(text) from public, anon, authenticated;
grant execute on function public.check_internal_cron_token(text) to service_role;

-- Only postgres (cron jobs and definer triggers) may call this one.
create or replace function public.call_edge_internal(p_function text, p_job text, p_body jsonb default '{}'::jsonb)
returns bigint language sql security definer set search_path to '' as $$
  select net.http_post(
    url := 'https://ieinjhonepkudxxpmuly.supabase.co/functions/v1/' || p_function,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-job', p_job,
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'internal_cron_token')),
    body := p_body,
    timeout_milliseconds := 20000)
$$;
revoke all on function public.call_edge_internal(text, text, jsonb) from public, anon, authenticated, service_role;

create or replace function public.flush_notification_queue()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  perform public.call_edge_internal('send-notifications', 'enqueue-trigger');
  return new;
end $$;

select cron.alter_job(
  job_id := (select jobid from cron.job where command like '%send-notifications%' limit 1),
  command := $c$select public.call_edge_internal('send-notifications', 'send-notifications-flush')$c$);
