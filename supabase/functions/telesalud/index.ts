// Supabase Edge Function: telesalud — one entry point, body { accion, … }.
// verify_jwt is OFF (patients have no session): every action authorizes itself
// with a signed private link, a doctor/admin/staff JWT, or the Vault cron token.
// See docs/TELESALUD.md.
import { Falla, J } from './lib.ts';
import { paciente } from './paciente.ts';
import { medico } from './medico.ts';
import { admin } from './admin.ts';
import { cron } from './cron.ts';
import { darBaja } from './seguimiento.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const res = (b: J, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return res({ error: 'Método no permitido' }, 405);
  let accion = '';
  try {
    // One-click unsubscribe sent by the mail app itself (RFC 8058): the token travels in the address.
    const baja = new URL(req.url).searchParams.get('baja');
    if (baja) return res(await darBaja(baja));
    const b = await req.json().catch(() => ({})) as J; accion = String(b?.accion || '').slice(0, 40);
    const r = (await cron(accion, req)) ?? (await medico(accion, req, b)) ?? (await admin(accion, req, b)) ?? (await paciente(accion, req, b));
    return r ? res(r) : res({ error: 'Acción desconocida' }, 404);
  } catch (e) {
    if (e instanceof Falla) return res({ error: e.message, codigo: e.codigo || undefined }, e.status);
    // DB detail stays in the log, never in the response.
    console.error('[telesalud]', accion, (e as J)?.code || '', (e as Error)?.message || e);
    return res({ error: 'Algo falló de nuestro lado. Intenta de nuevo en un momento.' }, 500);
  }
});
