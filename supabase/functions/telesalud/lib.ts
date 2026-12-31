// Shared helpers for the telesalud edge function: DB client, auth scopes,
// private patient links, Stripe, Daily, email and WhatsApp.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

// deno-lint-ignore no-explicit-any
export type J = Record<string, any>;

export const SITIO = 'https://apolofarmacia.com.mx/consulta';
export const APP = 'https://app.apolofarmacia.com.mx';
export const TZ = 'America/Mexico_City';

const env = Deno.env.toObject();
export const db = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Message is shown to the user as is; everything else becomes a generic 500.
export class Falla extends Error {
  constructor(message: string, public status = 400, public codigo = '') { super(message); }
}
export const exige = (cond: unknown, msg: string, status = 400, codigo = ''): asserts cond => {
  if (!cond) throw new Falla(msg, status, codigo);
};
// deno-lint-ignore no-explicit-any
export const ok = <T = any>(r: { data: T; error: any }): NonNullable<T> => {
  if (r.error) throw r.error;
  return r.data as NonNullable<T>;
};

export const txt = (v: unknown, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
export const nombrePila = (s: string) => txt(s).split(' ')[0];
export const uuid = (v: unknown) => {
  const s = String(v ?? '');
  exige(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s), 'Solicitud inválida');
  return s.toLowerCase();
};
export const correoValido = (v: unknown) => {
  const s = txt(v, 160).toLowerCase();
  exige(/^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/.test(s), 'Revisa tu correo electrónico');
  return s;
};
export const telValido = (v: unknown) => {
  const s = String(v ?? '').replace(/\D/g, '').replace(/^52(1)?(?=\d{10}$)/, '');
  exige(/^\d{10}$/.test(s), 'Escribe tu teléfono a 10 dígitos');
  return s;
};
export const hoyMx = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
export const sumaDias = (iso: string, n: number) => {
  const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};
export const lunesDe = (iso: string) => {
  const d = new Date(iso + 'T12:00:00Z'); return sumaDias(iso, -((d.getUTCDay() + 6) % 7));
};
export const edad = (dob: string) => {
  const [y, m, d] = dob.split('-').map(Number); const [Y, M, D] = hoyMx().split('-').map(Number);
  return Y - y - (M < m || (M === m && D < d) ? 1 : 0);
};
export const fechaLarga = (iso: string) => new Intl.DateTimeFormat('es-MX', {
  timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit',
}).format(new Date(iso));
export const fechaDia = (iso: string) => new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
  .format(new Date(iso.slice(0, 10) + 'T12:00:00Z'));
export const pesos = (n: unknown) => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const plano = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export const b64u = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('');

// ── Private links ────────────────────────────────────────────
// n.<consult>.<mac> = the browser that filled the form: sees only that visit.
// c.<consult>.<mac> = only ever sent by email, so it proves the mailbox: sees
// the patient's telesalud history and may link an app account.
let clave: CryptoKey | null = null;
const firma = async (s: string) => {
  if (!clave) {
    const sec = ok<string>(await db.rpc('tele_link_secret'));
    clave = await crypto.subtle.importKey('raw', new TextEncoder().encode(sec), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  }
  return b64u(await crypto.subtle.sign('HMAC', clave, new TextEncoder().encode(s)));
};
export const hacerToken = async (tipo: 'n' | 'c' | 'b', id: string) => `${tipo}.${id}.${await firma(`${tipo}:${id}`)}`;
export const enlacePaciente = async (id: string, vista = '') => `${SITIO}#t=${await hacerToken('c', id)}${vista ? '&v=' + vista : ''}`;
// b.<consult>.<mac> = the unsubscribe link in reminder emails: opens nothing, only stops them.
export const leerToken = async (t: string, tipos = ['n', 'c']) => {
  const [tipo, id, mac] = String(t).split('.');
  exige(tipos.includes(tipo) && mac && /^[0-9a-f-]{36}$/.test(id || ''), 'Este enlace no es válido', 401);
  const esperado = await firma(`${tipo}:${id}`);
  let dif = esperado.length ^ mac.length;
  for (let i = 0; i < esperado.length; i++) dif |= esperado.charCodeAt(i) ^ (mac.charCodeAt(i) || 0);
  exige(dif === 0, 'Este enlace no es válido', 401);
  return { tipo, id };
};

// ── Sessions ─────────────────────────────────────────────────
export interface Usuario { id: string; role: string; org_id: string; full_name: string; email: string }
export const usuario = async (req: Request): Promise<Usuario | null> => {
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt || jwt.split('.').length !== 3) return null;
  const { data, error } = await db.auth.getUser(jwt);
  if (error || !data.user) return null;
  const { data: p } = await db.from('profiles').select('id,role,org_id,full_name,email,deactivated_at').eq('id', data.user.id).maybeSingle();
  if (!p || p.deactivated_at) return null;
  return { ...p, email: p.email || data.user.email || '' } as Usuario;
};
export const conRol = async (req: Request, roles: string[]) => {
  const u = await usuario(req);
  exige(u, 'Tu sesión expiró. Vuelve a entrar.', 401);
  exige(roles.includes(u.role), 'No tienes permiso para esta acción', 403);
  return u;
};

export interface Alcance { consultas: J[]; actual: J; verificado: boolean; usuario: Usuario | null }
// Which visit the app opens: the one in progress, one about to start, the one that just ended, or the newest.
// (A follow-up is created while its visit is still on video: it must not take over the patient's screen.)
const vigente = (l: J[]) => { const ya = Date.now(); const en = (d: unknown) => Date.parse(String(d)) - ya;
  return l.find((c) => ['espera', 'aceptada'].includes(c.estado)) || l.find((c) => c.estado === 'agendada' && !c.por_confirmar && en(c.programada) < 2 * 36e5 && en(c.programada) > -36e5)
    || (l[0]?.seguimiento_de && l.find((c) => c.id === l[0].seguimiento_de && c.terminada_at && en(c.terminada_at) > -30 * 60000)) || l[0]; };
export const alcance = async (req: Request, b: J): Promise<Alcance> => {
  if (b.t) {
    const { tipo, id } = await leerToken(b.t);
    const c = ok(await db.from('tele_consults').select('*').eq('id', id).maybeSingle()) as J;
    exige(c?.id, 'Este enlace no es válido', 401);
    if (tipo === 'n') return { consultas: [c, ...((await db.from('tele_consults').select('*').eq('seguimiento_de', c.id)).data || [])], actual: c, verificado: false, usuario: null };
    if (!c.email) return { consultas: [c], actual: c, verificado: false, usuario: null }; // no mailbox to prove yet
    const todas = ok(await db.from('tele_consults').select('*').eq('customer_id', c.customer_id).eq('email', c.email).order('created_at', { ascending: false })) as J[];
    return { consultas: todas, actual: b.consulta ? todas.find((x) => x.id === b.consulta) || c : c, verificado: true, usuario: null };
  }
  const u = await usuario(req);
  exige(u, 'Entra a tu cuenta o abre el enlace que te enviamos por correo.', 401);
  const [{ data: cs }, { data: ls }] = await Promise.all([
    db.from('customers').select('id').eq('profile_id', u.id),
    db.from('tele_account_links').select('customer_id').eq('profile_id', u.id),
  ]);
  const ids = [...new Set([...(cs || []).map((x) => x.id), ...(ls || []).map((x) => x.customer_id)])];
  const todas = ids.length ? ok(await db.from('tele_consults').select('*').in('customer_id', ids).order('created_at', { ascending: false })) as J[] : [];
  return { consultas: todas, actual: (b.consulta ? todas.find((x) => x.id === b.consulta) : vigente(todas)) as J, verificado: true, usuario: u };
};

export const ipDe = (req: Request) => (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'x';
export const limite = async (bucket: string, key: string, max: number, minutos: number) => {
  const desde = new Date(Date.now() - minutos * 60000).toISOString();
  const { count, error } = await db.from('rate_limit_events').select('id', { count: 'exact', head: true }).eq('bucket', bucket).eq('key', key).gte('created_at', desde);
  if (error) { console.warn('rate limit', error.message); return; }
  exige((count || 0) < max, 'Recibimos muchas solicitudes. Espera unos minutos e intenta de nuevo.', 429);
  await db.from('rate_limit_events').insert({ bucket, key });
};

export const ajustes = async (): Promise<J> => ok(await db.from('tele_settings').select('*').limit(1).single()) as J;

// ── Stripe (form-encoded REST) ───────────────────────────────
export const stripe = async (metodo: 'GET' | 'POST', ruta: string, cuerpo: Record<string, string> = {}, idem = ''): Promise<J> => {
  const r = await fetch('https://api.stripe.com/v1/' + ruta, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Stripe-Version': '2026-09-30.endive',
      ...(idem ? { 'Idempotency-Key': idem } : {}),
    },
    ...(metodo === 'POST' ? { body: new URLSearchParams(cuerpo) } : {}),
  });
  const d = await r.json();
  if (!r.ok) {
    console.error('[telesalud] stripe', ruta.split('/')[0], r.status, d?.error?.code, d?.error?.type, d?.error?.param, d?.error?.message);
    const e = new Falla('No pudimos procesar el pago en este momento. Intenta de nuevo.', 502, 'STRIPE_' + [d?.error?.code || r.status, d?.error?.type, d?.error?.param].filter(Boolean).join(':'));
    (e as J).detalle = d?.error; throw e;
  }
  return d;
};

// ── Daily ────────────────────────────────────────────────────
export const daily = async (metodo: string, ruta: string, cuerpo?: J): Promise<J | null> => {
  const r = await fetch('https://api.daily.co/v1/' + ruta, {
    method: metodo,
    headers: { Authorization: `Bearer ${env.DAILY_API_KEY}`, 'Content-Type': 'application/json' },
    ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}),
  });
  if (r.status === 404 && metodo === 'GET') return null;
  if (!r.ok) {
    console.error('[telesalud] daily', metodo, ruta.split('/')[0], r.status, (await r.text()).slice(0, 300));
    throw new Falla('No pudimos abrir la videollamada. Intenta de nuevo.', 502);
  }
  return await r.json();
};
// Private room, never recorded. Valid 90 minutes from the moment it is opened.
export const sala = async (c: J): Promise<string> => {
  const nombre = 'tele-' + c.id;
  const ahora = Math.floor(Date.now() / 1000);
  const actual = await daily('GET', 'rooms/' + nombre);
  if (actual && (actual.config?.exp || 0) > ahora + 300) return actual.url;
  if (actual) await daily('DELETE', 'rooms/' + nombre);
  let nueva: J | null; try { nueva = await daily('POST', 'rooms', {
    name: nombre, privacy: 'private',
    properties: { nbf: ahora - 300, exp: ahora + 90 * 60, eject_at_room_exp: true, lang: 'es', max_participants: 4,
      enable_screenshare: false, enable_chat: false, enable_prejoin_ui: false, enable_people_ui: false },
  }); } catch (e) { nueva = await daily('GET', 'rooms/' + nombre); if (!nueva) throw e; } // doctor and patient opened it at the same moment
  return nueva!.url;
};
// Are doctor and patient both inside the room right now? null = Daily did not answer.
export const enLlamada = async (c: J): Promise<boolean | null> => {
  if (c.estado !== 'aceptada' || !c.paciente_entro_at) return false;
  try {
    const p = ((await daily('GET', `rooms/tele-${c.id}/presence`))?.data || []) as J[];
    if (p.length < 2) return false;
    let medico = (x: J) => x.userId === 'medico';
    if (!p.some(medico)) { const { data } = await db.from('profiles').select('full_name').eq('id', c.doctor_id).single(); medico = (x) => !!data?.full_name && x.userName === data.full_name; }
    return p.some(medico) && p.some((x) => !medico(x)); // the room is private: whoever is not the doctor is the patient
  } catch { return null; }
};
export const pase = async (c: J, nombre: string, medico: boolean) => {
  const d = await daily('POST', 'meeting-tokens', { properties: {
    room_name: 'tele-' + c.id, user_name: nombre, user_id: medico ? 'medico' : 'paciente', exp: Math.floor(Date.now() / 1000) + 90 * 60, is_owner: medico } });
  return d!.token as string;
};

// ── Email ────────────────────────────────────────────────────
export const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export interface Correo { titulo: string; parrafos: string[]; html?: string; boton?: [string, string]; secundario?: [string, string]; pie?: string; baja?: string }
export const plantilla = (c: Correo) => `<!doctype html><html lang="es"><body style="margin:0;background:#F5F7FB;font-family:Arial,Helvetica,sans-serif;color:#141B3A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:560px;background:#FFFFFF;border:1px solid #E3E8F2;border-radius:16px;overflow:hidden" cellpadding="0" cellspacing="0">
<tr><td style="background:#141B5E;padding:22px 28px;color:#FFFFFF;font-size:20px;font-weight:bold">Farmacia Apolo</td></tr>
<tr><td style="padding:28px"><h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#141B5E">${esc(c.titulo)}</h1>
${c.parrafos.map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.6">${esc(p)}</p>`).join('')}${c.html || ''}
${c.boton ? `<p style="margin:22px 0 8px"><a href="${esc(c.boton[1])}" style="display:inline-block;background:#1E2A8A;color:#FFFFFF;text-decoration:none;font-weight:bold;font-size:16px;padding:14px 24px;border-radius:12px">${esc(c.boton[0])}</a></p>` : ''}${c.secundario ? `<p style="margin:14px 0 0;font-size:14px"><a href="${esc(c.secundario[1])}" style="color:#4A5578">${esc(c.secundario[0])}</a></p>` : ''}
</td></tr><tr><td style="padding:18px 28px;background:#F5F7FB;font-size:13px;line-height:1.6;color:#4A5578">${esc(c.pie || 'Este enlace es personal: no lo compartas.')}${c.baja ? ` <a href="${esc(`${SITIO}#baja=${c.baja}`)}" style="color:#1E2A8A">No quiero más recordatorios</a>` : ''}<br>Farmacia Apolo · Cometa 4, San Antonio Zomeyucan, 53750 Naucalpan, Estado de México · <a href="https://apolofarmacia.com.mx/aviso-de-privacidad" style="color:#1E2A8A">Aviso de privacidad</a></td></tr></table></td></tr></table></body></html>`;

// Never throws: a mail problem must not undo a visit or a payment.
export const correo = async (para: string | string[], asunto: string, c: Correo, responderA?: string): Promise<boolean> => (await enviarCorreo(para, asunto, c, responderA)).ok;
// Same, with the provider's id of the message: it finds the email in their panel.
export const enviarCorreo = async (para: string | string[], asunto: string, c: Correo, responderA?: string): Promise<{ ok: boolean; id: string | null }> => {
  const no = { ok: false, id: null };
  const dest = (Array.isArray(para) ? para : [para]).filter(Boolean);
  if (!dest.length || !env.RESEND_API_KEY) return no;
  // reserved test domains are never handed to the provider
  if (dest.every((d) => /\.(invalid|test|example)$/i.test(d))) return { ok: true, id: null };
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM || 'Farmacia Apolo <citas@apolofarmacia.com.mx>', to: dest, subject: asunto, html: plantilla(c),
        text: [c.titulo, ...c.parrafos, c.boton ? `${c.boton[0]}: ${c.boton[1]}` : '', c.secundario ? `${c.secundario[0]}: ${c.secundario[1]}` : '', c.baja ? `No quiero más recordatorios: ${SITIO}#baja=${c.baja}` : ''].filter(Boolean).join('\n\n'),
        ...(responderA ? { reply_to: responderA } : {}),
        ...(c.baja ? { headers: { 'List-Unsubscribe': `<${env.SUPABASE_URL}/functions/v1/telesalud?baja=${c.baja}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}) }),
    });
    if (!r.ok) { console.error('[telesalud] resend', r.status, (await r.text()).slice(0, 200)); return no; }
    return { ok: true, id: (await r.json().catch(() => null))?.id || null };
  } catch (e) { console.error('[telesalud] resend', (e as Error).message); return no; }
};
export const correosAdmin = async (s: J): Promise<string[]> => {
  if (s.soporte_email) return [s.soporte_email];
  const { data } = await db.from('profiles').select('email').eq('role', 'admin').is('deactivated_at', null);
  return (data || []).map((x) => x.email).filter(Boolean);
};

// Every active admin plus the support address.
export const todosAdmins = async (s: J): Promise<string[]> => [...new Set([s.soporte_email, ...await correosAdmin({ ...s, soporte_email: null })].filter(Boolean).map((x) => String(x).toLowerCase()))];

export const listaCorreos = (x: unknown): string[] => [...new Set(String(x || '').toLowerCase().split(/[\s,;]+/).filter(Boolean))];
// Paid orders: the owner's list (every active admin while it is empty) and whoever packs (the support address while it is empty).
export const correosPedido = async (s: J) => { const l = listaCorreos(s.pedidos_emails); return l.length ? l : await todosAdmins(s); };
export const correosSurtido = async (s: J) => { const l = listaCorreos(s.surtido_emails); return l.length ? l : await correosAdmin(s); };

// WhatsApp Business Cloud API. OFF unless the setting is on AND both secrets
// exist. Outside the 24 h window Meta only delivers approved templates, so
// this sends the template WHATSAPP_TEMPLATE_MEDICO (no variables, no health data).
export const whatsappListo = (s: J) => !!(s.whatsapp_habilitado && env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID);
export const whatsappMedico = async (s: J, tel: string) => {
  if (!whatsappListo(s) || !tel) return false;
  try { // a Meta problem must not stop the email or the queue
    const r = await fetch(`https://graph.facebook.com/v21.0/${env.WHATSAPP_PHONE_ID}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: '52' + tel.replace(/\D/g, '').slice(-10), type: 'template',
        template: { name: env.WHATSAPP_TEMPLATE_MEDICO || 'paciente_en_espera', language: { code: 'es_MX' } } }),
    });
    if (!r.ok) console.error('[telesalud] whatsapp', r.status, (await r.text()).slice(0, 200));
    return r.ok;
  } catch (e) { console.error('[telesalud] whatsapp', (e as Error).message); return false; }
};
export const secretos = () => ({ whatsapp: !!(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID), daily: !!env.DAILY_API_KEY, stripe: !!env.STRIPE_SECRET_KEY, correo: !!env.RESEND_API_KEY });
