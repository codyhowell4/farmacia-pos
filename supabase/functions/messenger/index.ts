// Supabase Edge Function: messenger — webhook of our own Meta app for the Farmacia Apolo Page.
// It only listens: the reminders are sent by telesalud/mensajes.ts. verify_jwt is OFF: Meta signs every call
// with the app secret and anything unsigned is refused. Message text is read here to spot ALTO and is never
// stored or logged. See docs/TELESALUD.md.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { eventos, firmaValida, iguales } from './leer.ts';

const env = (k: string) => Deno.env.get(k) || '';
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.method === 'GET') { // Meta checks the address once
    const q = new URL(req.url).searchParams, token = env('MESSENGER_VERIFY_TOKEN');
    return token && q.get('hub.mode') === 'subscribe' && iguales(q.get('hub.verify_token') || '', token)
      ? new Response(q.get('hub.challenge') || '', { headers: { 'Content-Type': 'text/plain' } }) : new Response('No autorizado', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('Método no permitido', { status: 405 });
  const secreto = env('MESSENGER_APP_SECRET'); if (!secreto) return new Response('Sin configurar', { status: 503 });
  if (Number(req.headers.get('content-length') || 0) > 1e6) return new Response('Demasiado grande', { status: 413 });
  const cuerpo = new Uint8Array(await req.arrayBuffer());
  if (!(await firmaValida(cuerpo, req.headers.get('x-hub-signature-256') || '', secreto))) return new Response('Firma no válida', { status: 401 });
  try {
    const ev = eventos(JSON.parse(new TextDecoder().decode(cuerpo)));
    if (ev.length) { const { error } = await db.rpc('tele_msj_eventos', { p_eventos: ev }); if (error) throw error; }
    return new Response('EVENT_RECEIVED');
  } catch (e) { // Meta sends it again; repeated events change nothing
    console.error('[messenger]', (e as Error)?.message || 'error'); return new Response('Error', { status: 500 });
  }
});
