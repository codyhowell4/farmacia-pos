// Messenger reminders (tele_msj): sending, the admin card and what the website reports back.
// The webhook that fills the table is the separate `messenger` function. Keys live only in Supabase secrets.
import { ajustes, db, exige, Falla, J, ok } from './lib.ts';

const env = (k: string) => Deno.env.get(k) || '';
const GRAPH = env('MESSENGER_GRAPH_URL') || 'https://graph.facebook.com/v27.0';
const LLAVES = ['MESSENGER_APP_SECRET', 'MESSENGER_PAGE_TOKEN', 'MESSENGER_VERIFY_TOKEN'];
const CAMPOS = 'messages,messaging_postbacks,messaging_referrals,message_echoes,standby';
const faltan = () => LLAVES.filter((k) => !env(k));
// Fixed texts approved by Cody. Never a name, a reason or anything about health.
const TEXTO: Record<number, (l: string) => string> = {
  1: (l) => `Hola, tu primera consulta gratis sigue disponible. ¿Quieres ver a un doctor ahora o más tarde? Escoge aquí: ${l}`,
  2: (l) => `Último recordatorio: tu consulta gratis por video te espera. Toma un minuto escoger: ${l}. Si ya no te interesa, responde ALTO.`,
};
const liga = (x: J) => `https://apolofarmacia.com.mx/consulta?utm_source=messenger&utm_medium=recordatorio&utm_campaign=messenger&r=${x.codigo}${x.n}${x.es_prueba ? '&prueba=1' : ''}`;

const graph = async (metodo: string, ruta: string, token: string, cuerpo?: J) => {
  const r = await fetch(`${GRAPH}/${ruta}`, { method: metodo, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined, signal: AbortSignal.timeout(12000) });
  const d = await r.json().catch(() => ({})) as J;
  if (!r.ok || d.error) { const e = new Error(String(d.error?.message || `HTTP ${r.status}`).replace(/EAA\w+/g, '…').slice(0, 160)) as Error & { meta?: number }; e.meta = Number(d.error?.code) || r.status; throw e; }
  return d;
};

const enviar = async (prueba: boolean) => {
  if (faltan().length) return []; // before claiming: nothing gets marked as sent without keys
  const xs = ok(await db.rpc('tele_msj_reclama', { p_prueba: prueba })) as J[];
  const uno = async (x: J) => {
    const c = `r${x.n}`; let estado = 'enviado', error: string | null = null, cancela = false;
    try { await graph('POST', 'me/messages', env('MESSENGER_PAGE_TOKEN'), { recipient: { id: x.psid }, messaging_type: 'UPDATE', message: { text: TEXTO[x.n](liga(x)) } }); }
    catch (e) { const m = (e as J).meta; estado = 'fallo'; error = `${m || 'red'}: ${(e as Error).message}`.slice(0, 200); cancela = m === 10 || m === 551; } // window closed or person not available: no second try
    await db.from('tele_msj').update({ [`${c}_estado`]: estado, [`${c}_error`]: error }).eq('id', x.id);
    if (cancela) await db.from('tele_msj').update({ cancelado_at: new Date().toISOString(), motivo: 'meta' }).eq('id', x.id).is('cancelado_at', null);
    if (error) console.error('[telesalud] messenger', error);
    return { n: x.n, estado, error };
  };
  const r: J[] = [];
  if (prueba) for (const x of xs.sort((a, b) => a.n - b.n)) r.push(await uno(x)); // in order
  else for (let i = 0; i < xs.length; i += 10) r.push(...await Promise.all(xs.slice(i, i + 10).map(uno)));
  return r;
};
export const cronMensajes = async () => ({ enviados: (await enviar(false)).length });

const estado = async () => {
  const s = await ajustes(); const c = (f: (q: J) => J) => f(db.from('tele_msj').select('id', { count: 'exact', head: true }) as J);
  const [reales, prueba, error] = await Promise.all([c((q) => q.eq('es_prueba', false)), c((q) => q.eq('es_prueba', true).is('cancelado_at', null).gt('inicio_at', new Date(Date.now() - 86e6).toISOString())),
    db.from('tele_msj').select('r1_error,r2_error,inicio_at').or('r1_estado.eq.fallo,r2_estado.eq.fallo').order('inicio_at', { ascending: false }).limit(1).maybeSingle()]) as J[];
  return { activo: s.msj_activo, faltan: faltan(), prueba_ok_at: s.msj_prueba_ok_at, webhook_at: s.msj_webhook_at, chats: reales.count || 0, chats_prueba: prueba.count || 0, error: error.data?.r2_error || error.data?.r1_error || null };
};
// Points our Meta app at the webhook and the Page at our app, so nobody has to fill that in by hand.
const conectar = async () => {
  const t = env('MESSENGER_PAGE_TOKEN'), verifica = env('MESSENGER_VERIFY_TOKEN'), url = `${env('SUPABASE_URL')}/functions/v1/messenger`; let donde = 'la Página';
  try {
    const p = await graph('GET', 'me?fields=id,name', t); donde = 'la app'; const app = await graph('GET', 'app?fields=id,name', t);
    donde = 'la revisión de la llave'; const k = (await graph('GET', `debug_token?input_token=${encodeURIComponent(t)}`, `${app.id}|${env('MESSENGER_APP_SECRET')}`)).data || {};
    exige(k.type === 'PAGE', 'La llave que pegaste no es de la Página. Genera la de la Página Farmacia Apolo y pégala otra vez en Supabase.', 409);
    const permisos = ['pages_messaging', 'pages_manage_metadata'].filter((x) => !(k.scopes || []).includes(x)); exige(!permisos.length, `A la llave de la Página le falta permiso: ${permisos.join(', ')}`, 409);
    exige(!k.expires_at || k.expires_at * 1000 > Date.now() + 300 * 864e5, 'La llave de la Página caduca pronto. Hay que generar una que no caduque.', 409);
    donde = 'el webhook'; await graph('POST', `${app.id}/subscriptions`, `${app.id}|${env('MESSENGER_APP_SECRET')}`, { object: 'page', callback_url: url, verify_token: verifica, fields: CAMPOS, include_values: true });
    donde = 'la suscripción de la Página'; await graph('POST', `${p.id}/subscribed_apps`, t, { subscribed_fields: CAMPOS });
    return { ok: true, pagina: p.name, app: app.name };
  } catch (e) { if (e instanceof Falla) throw e; throw new Falla(`Meta no aceptó ${donde}: ${(e as Error).message}`, 502); }
};

export const adminMensajes = async (accion: string, b: J) => {
  if (accion === 'ad_msj') return await estado();
  const f = faltan(); if (accion === 'ad_msj_activar' && b.activo !== true) { ok(await db.from('tele_settings').update({ msj_activo: false }).eq('org_id', (await ajustes()).org_id).select('org_id')); return await estado(); }
  exige(!f.length, `Faltan llaves en Supabase: ${f.join(', ')}`, 409);
  if (accion === 'ad_msj_conectar') return await conectar();
  if (accion === 'ad_msj_activar') {
    const s = await ajustes(); exige(s.msj_prueba_ok_at, 'Primero haz la prueba.', 409);
    ok(await db.from('tele_settings').update({ msj_activo: true }).eq('org_id', s.org_id).select('org_id')); return await estado();
  }
  const r = await enviar(true); // ad_msj_probar
  exige(r.length, 'No hay un chat de prueba listo. Escribe PRUEBA APOLO a la Página y vuelve a intentar. De 10 de la noche a 8 de la mañana no se envía nada.', 409);
  const mal = r.find((x) => x.estado !== 'enviado'); if (mal) throw new Falla(`Meta no aceptó el mensaje (${mal.error})`, 502);
  if (r.some((x) => x.n === 1) && r.some((x) => x.n === 2)) ok(await db.from('tele_settings').update({ msj_prueba_ok_at: new Date().toISOString() }).eq('org_id', (await ajustes()).org_id).select('org_id'));
  return { ...await estado(), enviados: r.length };
};

// The page sends the code of the link with each step. It must never get in the way of a booking.
export const msjSitio = async (b: J, que: 'toque' | 'olvida' | 'fila' | 'datos' | 'cita') => {
  const m = /^([A-Za-z0-9]{12})([12])$/.exec(String(b.r || '')); if (!m) return { ok: true };
  try { const { error } = await db.rpc('tele_msj_sitio', { p_codigo: m[1], p_n: Number(m[2]), p_que: que, p_medir: b.sin_medir !== true }); if (error) throw error; }
  catch (e) { console.error('[telesalud] messenger sitio', (e as Error).message); }
  return { ok: true };
};
