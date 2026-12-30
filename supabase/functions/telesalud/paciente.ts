// Patient side: public booking page (token) and customer app (JWT).
import {
  ajustes, Alcance, alcance, correo, correosAdmin, correoValido, db, edad, enlacePaciente, enLlamada, exige, Falla, fechaLarga, hacerToken,
  hoyMx, ipDe, J, limite, ok, pase, plano, sala, sha256, stripe, telValido, todosAdmins, txt, usuario, uuid,
} from './lib.ts';
import { msjSitio } from './mensajes.ts';
import QRCode from 'npm:qrcode@1.5.4';
import { FUERA, zonaDe } from './zonas.ts';
import { darBaja } from './seguimiento.ts';
import { avisarDireccion, esServicio, cancelarSuscripcion, correoPago, correoVisita, envioPara, finalizarPago, llevaProductos, notaVigente, prepararPago, recetasDe, reembolsar, rxValida, verPedido, vigencia } from './pedidos.ts';

const CONSENTS = ['privacidad', 'general', 'teleconsulta', 'firma_electronica'];
const medicoPublico = async (id: string | null) => {
  if (!id) return null;
  const { data } = await db.from('profiles').select('full_name, doctor_profiles(license_number,specialty,escuela)').eq('id', id).single();
  const d = ([] as J[]).concat((data as J)?.doctor_profiles || [])[0] || {};
  return { nombre: data?.full_name, cedula: d.license_number, especialidad: d.specialty || 'Médico general', escuela: d.escuela };
};
const nombrePila = (s: string) => txt(s).split(' ')[0];

// A doctor connected right now (their panel reports every few seconds). Decides whether «Entrar a consulta ahora» is live.
const medicoEnLinea = async () => (ok(await db.from('tele_doctors').select('profile_id').eq('estado', 'aprobado').eq('en_linea', true).gte('last_seen', new Date(Date.now() - 150000).toISOString()).limit(1)) as J[]).length > 0;

// Public configuration. Never includes prices or packages.
const config = async () => {
  const s = await ajustes();
  const [of, tx, { count }, online] = await Promise.all([
    db.from('tele_offers').select('slug,nombre,descripcion,consejos,permite_menores').eq('activo', true).order('orden'),
    db.from('consent_texts').select('type,version,title,content').eq('active', true).in('type', [...CONSENTS, ...(s.transcripcion_habilitada ? ['transcripcion'] : [])]),
    db.from('tele_doctors').select('profile_id', { count: 'exact', head: true }).eq('estado', 'aprobado'),
    medicoEnLinea(),
  ]);
  return {
    activo: s.activo, hay_medicos: (count || 0) > 0 || s.modo_sin_medico /* the page then runs the full flow */, medico_en_linea: online,
    ofertas: (ok(of) as J[]).map((o) => ({ ...o, preguntas: [] /* pages cached before the symptom screen was removed */, permite_menores: o.permite_menores && s.menores_habilitado })),
    consentimientos: ok(tx), meta_pixel_id: s.meta_pixel_id, soporte_email: s.soporte_email,
  };
};

// First screen of /consulta in one call: open times and reasons, without the consent texts.
const inicio = async () => {
  const s = await ajustes();
  const [of, { count }, sl, enLinea] = await Promise.all([
    db.from('tele_offers').select('slug,nombre,descripcion,permite_menores').eq('activo', true).order('orden'),
    db.from('tele_doctors').select('profile_id', { count: 'exact', head: true }).eq('estado', 'aprobado'),
    s.activo ? db.rpc('tele_slots_publicos', { p_org: s.org_id }).limit(5000) : { data: [], error: null },
    medicoEnLinea(),
  ]);
  return { activo: s.activo && ((count || 0) > 0 || s.modo_sin_medico), con_cita: s.modo_sin_medico, medico_en_linea: s.activo && enLinea, meta_pixel_id: s.meta_pixel_id,
    ofertas: (ok(of) as J[]).map((o) => ({ ...o, permite_menores: o.permite_menores && s.menores_habilitado })),
    horarios: (ok(sl) as J[]).map((x) => new Date(x.inicio).toISOString()) };
};

// ── Own tracking of /consulta (tele_eventos). Only fixed names pass; anything else is dropped, never cleaned up and kept.
const BOTS = /bot|crawl|spider|facebookexternalhit|meta-external|preview|headless|lighthouse/i;
const etiqueta = (v: unknown) => { const x = txt(v, 80); return /@/.test(x) || /(^|\D)\d{10,13}(\D|$)/.test(x) ? '' : x; }; // an address or phone pasted into a campaign link
// Only the category is kept, never the browser's full description.
const dispositivoDe = (ua: string) => /iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i.test(ua) ? 'tableta' : /Mobi|iPhone|iPod|Android/i.test(ua) ? 'movil' : 'computadora';
const navegadorDe = (ua: string) => /Instagram/i.test(ua) ? 'instagram' : /FBAN|FBAV|FB_IAB|FBIOS/i.test(ua) ? 'facebook' : 'normal';
const evento = async (req: Request, b: J) => {
  if (!/^[0-9a-f-]{36}$/.test(String(b.s || '')) || !Array.isArray(b.ev) || BOTS.test(req.headers.get('user-agent') || '')) return { ok: true };
  const ev = (b.ev as J[]).slice(0, 40).filter((x) => x && ['vista', 'paso', 'toque', 'campo', 'listo', 'intento', 'scroll', 'salida', 'error', 'carga', 'logro'].includes(x.t) && /^[a-z0-9_:./-]{1,80}$/.test(String(x.e)) && !/\d{7}/.test(x.e) && !/^js:(:|navigation_performance_logger)/.test(x.e) && (x.t !== 'scroll' || ['25', '50', '75', '100'].includes(x.e)) && (!x.p || /^[a-z]{1,20}$/.test(x.p)))
    .map((x) => ({ t: x.t, e: x.e, p: x.p || '', ...(Number.isFinite(x.ms) ? { ms: Math.max(0, Math.min(600000, Math.round(x.ms))) } : {}) }));
  if (!ev.length) return { ok: true };
  const ua = req.headers.get('user-agent') || '', ref = String(b.r || '').toLowerCase();
  const contexto = { dispositivo: dispositivoDe(ua), navegador: navegadorDe(ua), referente: /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(ref) && ref.length <= 60 && !/\d{7}/.test(ref) ? ref : '', visita: ['nueva', 'regresa'].includes(b.v) ? b.v : '' };
  const s = await ajustes(); // the IP is never stored: only a key that changes every day
  const { error } = await db.rpc('tele_registrar_eventos', { p_org: s.org_id, p_llave: (await sha256(`${hoyMx()}|${ipDe(req)}|${s.org_id}`)).slice(0, 24), p_sesion: b.s, p_campana: etiqueta(b.c), p_contenido: etiqueta(b.n), p_prueba: b.prueba === true, p_eventos: ev, p_contexto: contexto });
  if (error) console.error('[telesalud] evento', error.message);
  return { ok: true };
};

// ── Anonymous queue: «Ver doctor ahora» ──────────────────────
// One tap = one entry, whether or not a doctor is connected. The tab reports every 5 s; without news for 45 s
// it left. After 3 minutes it leaves the queue and the page asks for name and phone.
const ESPERA_FILA = 180, VISTO_FILA = 45;
const haceSeg = (n: number) => new Date(Date.now() - n * 1000).toISOString();
const filaEntrar = async (req: Request, b: J) => {
  const ua = req.headers.get('user-agent') || ''; if (BOTS.test(ua)) return { estado: 'esperando', segundos: 0 };
  const id = uuid(b.fila); if ((await db.from('tele_fila').select('id').eq('id', id).maybeSingle()).data) return await filaEstado(b); // the answer got lost and they sent it again
  await limite('tele-fila', ipDe(req), 60, 15); // mobile carriers share one address between many people
  const s = await ajustes(), nombre = txt(b.nombre, 120) || null;
  const { data: of } = b.oferta ? await db.from('tele_offers').select('slug').eq('slug', txt(b.oferta, 30)).maybeSingle() : { data: null };
  ok(await db.from('tele_fila').upsert({ id, org_id: s.org_id, oferta: of?.slug || null, campana: b.sin_medir === true ? null : etiqueta(b.campana) || null, dispositivo: b.sin_medir === true ? null : dispositivoDe(ua),
    nombre, nombre_at: nombre ? new Date().toISOString() : null, sin_medir: b.sin_medir === true, es_prueba: b.prueba === true }, { onConflict: 'id', ignoreDuplicates: true }).select('id'));
  await msjSitio(b, 'fila');
  return { estado: 'esperando', segundos: 0 };
};
const filaEstado = async (b: J) => {
  const id = uuid(b.fila); const lee = async () => (await db.from('tele_fila').select('estado,created_at,doctor_id').eq('id', id).maybeSingle()).data;
  let f = await lee(); exige(f, 'Ya no estás en la fila.', 404, 'FILA');
  const segundos = Math.floor((Date.now() - Date.parse(f!.created_at)) / 1000), ya = new Date().toISOString();
  if (['esperando', 'salio'].includes(f!.estado)) {
    ok(await db.from('tele_fila').update(segundos >= ESPERA_FILA ? { estado: 'agotada', agotada_at: ya, visto_at: ya } : { estado: 'esperando', salio_at: null, visto_at: ya }).eq('id', id).in('estado', ['esperando', 'salio']).select('id'));
    f = await lee(); // a doctor may have taken it in that same second
  } else if (f!.estado === 'tomada') await db.from('tele_fila').update({ visto_at: ya, salio_at: null }).eq('id', id);
  return { estado: f!.estado, segundos, medico: f!.estado === 'tomada' ? await medicoPublico(f!.doctor_id) : undefined };
};
const filaNombre = async (b: J) => {
  const nombre = txt(b.nombre, 120); exige(nombre.length >= 2, 'Escribe tu nombre');
  exige((ok(await db.from('tele_fila').update({ nombre, nombre_at: new Date().toISOString() }).eq('id', uuid(b.fila)).in('estado', ['esperando', 'salio', 'tomada']).select('id')) as J[]).length, 'Ya no estás en la fila.', 404, 'FILA');
  return { ok: true };
};
const filaSalir = async (b: J) => {
  const id = uuid(b.fila), ya = new Date().toISOString();
  await db.from('tele_fila').update({ estado: 'salio', salio_at: ya }).eq('id', id).eq('estado', 'esperando');
  await db.from('tele_fila').update({ salio_at: ya }).eq('id', id).eq('estado', 'tomada');
  return { ok: true };
};
// Who is there right now. With a doctor: the ones waiting plus the ones that doctor took. Without: all (admin).
export const filaViva = async (org: string, medico?: string) => {
  const [fs, of] = await Promise.all([
    db.from('tele_fila').select('id,created_at,estado,oferta,campana,nombre,es_prueba,doctor_id,profiles(full_name)').eq('org_id', org).in('estado', ['esperando', 'tomada']).is('salio_at', null).gte('visto_at', haceSeg(VISTO_FILA)).order('created_at').limit(100),
    db.from('tele_offers').select('slug,nombre')]);
  return (ok(fs) as J[]).filter((f) => f.estado === 'esperando' ? Date.now() - Date.parse(f.created_at) < (ESPERA_FILA + 10) * 1000 : !medico || f.doctor_id === medico)
    .map((f) => ({ id: f.id, desde: f.created_at, nombre: f.nombre, motivo: (ok(of) as J[]).find((o) => o.slug === f.oferta)?.nombre || null, anuncio: medico ? undefined : f.campana, tomada: f.estado === 'tomada', medico: medico ? undefined : f.profiles?.full_name || null, es_prueba: f.es_prueba }));
};
export const filaTomar = async (u: { id: string; org_id: string }, id: string) => {
  exige(!(await db.from('tele_consults').select('id').eq('doctor_id', u.id).eq('estado', 'aceptada').gte('aceptada_at', haceSeg(5400)).limit(1).maybeSingle()).data, 'Termina tu consulta actual antes de tomar otra.', 409);
  exige(!(await db.from('tele_fila').select('id').eq('doctor_id', u.id).eq('estado', 'tomada').neq('id', id).is('salio_at', null).gte('visto_at', haceSeg(VISTO_FILA)).limit(1).maybeSingle()).data, 'Ya tomaste a otro paciente que está llenando sus datos.', 409);
  const { data } = await db.from('tele_fila').update({ estado: 'tomada', doctor_id: u.id, tomada_at: new Date().toISOString() }).eq('id', id).eq('org_id', u.org_id).eq('estado', 'esperando').gte('visto_at', haceSeg(VISTO_FILA)).gte('created_at', haceSeg(ESPERA_FILA + 10)).select('id').maybeSingle();
  exige(data, 'Este paciente ya no está en la fila.', 409);
  return { ok: true };
};

const guardarLead = async (req: Request, s: J, b: J, x: J) => {
  const o: J = {}; if (b.sin_medir !== true) { // cookies rejected: no campaign and no device on the record
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) if (b.origen?.[k]) o[k] = txt(b.origen[k], 80);
    o.dispositivo = dispositivoDe(req.headers.get('user-agent') || '');
  }
  const { data: of } = b.oferta ? await db.from('tele_offers').select('slug').eq('slug', txt(b.oferta, 30)).maybeSingle() : { data: null };
  return (ok(await db.from('tele_leads').insert({ org_id: s.org_id, ...x, oferta: of?.slug || null, origen: o, es_prueba: b.prueba === true }).select('id').single()) as J).id as string;
};
// Contact (lead) + time + email = the request is saved, before any patient data (completarDatos adds it later).
const reservar = async (req: Request, b: J) => {
  if (b.sitio_web) return { t: '', estado: 'agendada' }; // honeypot
  // The contact was saved in the first step; its id is only known to that tab.
  const dejo = b.lead ? (await db.from('tele_leads').select('id,nombre,telefono,es_prueba,quiere_ahora_at').eq('id', uuid(b.lead)).maybeSingle()).data : null;
  exige(dejo || !b.lead, 'Escribe otra vez tu nombre y celular.', 409, 'CONTACTO');
  if (dejo) b = { ...b, nombre: dejo.nombre, telefono: dejo.telefono, prueba: b.prueba === true || dejo.es_prueba };
  const id = uuid(b.intento), nombre = txt(b.nombre, 120), email = correoValido(b.email), telefono = telValido(b.telefono);
  exige(dejo || nombre.split(' ').length >= 2, 'Escribe tu nombre y apellido');
  // The phone lost the answer and sent it again: same request, not a second one.
  const { data: previa } = await db.from('tele_consults').select('id,email,telefono,estado,programada').eq('id', id).maybeSingle();
  if (previa) { exige(previa.email === email && previa.telefono === telefono, 'Actualiza la página e intenta de nuevo.', 409); return { t: await hacerToken('n', id), estado: previa.estado, programada: previa.programada }; }
  await limite('tele-reservar', ipDe(req), 20, 15); // mobile carriers share one address between many people
  const s = await ajustes(); exige(s.activo, 'La consulta por video no está disponible en este momento.', 503);
  const of = ok(await db.from('tele_offers').select('slug').eq('slug', txt(b.oferta, 30)).eq('activo', true).maybeSingle().then((r) => ({ ...r, data: r.data || {} }))) as J; exige(of.slug, 'Elige el motivo de tu consulta');
  const cuando = b.ahora === true ? null : new Date(String(b.inicio)); exige(!cuando || !Number.isNaN(cuando.getTime()), 'Elige un horario');
  // Taken from the queue: that doctor is waiting for them.
  const tomada = b.fila ? (await db.from('tele_fila').select('id').eq('id', uuid(b.fila)).eq('estado', 'tomada').maybeSingle()).data : null;
  if (!cuando && !tomada && !(await medicoEnLinea())) { // the doctor left meanwhile: no waiting room, the pharmacy calls
    if (dejo && !dejo.quiere_ahora_at) {
      ok(await db.from('tele_leads').update({ quiere_ahora_at: new Date().toISOString() }).eq('id', dejo.id).select('id'));
    }
    if (dejo && b.prueba !== true) await correoLead(s, { nombre, telefono, email: null, campana: '', ahora: true });
    throw new Falla('En este momento no hay un médico conectado. Ya guardamos tu número y te vamos a llamar.', 409, 'SIN_MEDICO');
  }
  if (cuando) exige((ok(await db.rpc('tele_slots_publicos', { p_org: s.org_id }).limit(5000)) as J[]).some((x) => Date.parse(x.inicio) === cuando.getTime()), 'Ese horario se acaba de ocupar. Elige otro.', 409, 'HORARIO');
  if (dejo) ok(await db.from('tele_leads').update({ email, oferta: of.slug, es_prueba: b.prueba }).eq('id', dejo.id).select('id'));
  const lead = dejo?.id || await guardarLead(req, s, b, { nombre, telefono, email });
  const cli = ok(await db.from('customers').insert({ org_id: s.org_id, full_name: nombre, email, phone: telefono, notes: 'Registro por telesalud' }).select('id').single()) as J;
  const token = await hacerToken('n', id), ya = new Date().toISOString();
  ok(await db.from('tele_consults').insert({ id, org_id: s.org_id, token_hash: await sha256(token), lead_id: lead, oferta: of.slug, customer_id: cli.id, email, telefono, ubicacion: '', datos_pendientes: true, es_prueba: b.prueba === true, paciente_visto_at: ya, toco_ahora_at: b.ahora === true || b.toco_ahora === true ? ya : null }).select('id'));
  if (cuando) {
    const { error } = await db.rpc('tele_reservar', { p_consult: id, p_inicio: cuando.toISOString() });
    if (error) { // someone took it in the same second: nothing stays saved as a booking, only the contact
      await db.from('tele_consults').delete().eq('id', id); await db.from('customers').delete().eq('id', cli.id);
      if (/HORARIO_OCUPADO/.test(error.message)) throw new Falla('Ese horario se acaba de ocupar. Elige otro.', 409, 'HORARIO'); throw error;
    }
  }
  if (tomada) ok(await db.from('tele_fila').update({ consult_id: id, lead_id: lead }).eq('id', tomada.id).select('id'));
  await msjSitio(b, 'cita');
  const n = ok(await db.from('tele_consults').select('*').eq('id', id).single()) as J;
  await Promise.all([cuando ? avisarCita(id, 'nueva') : anotaCorreo(id, 'correo_paciente', await correo(email, 'Tu enlace para la consulta', { titulo: `Hola, ${nombrePila(nombre)}`, parrafos: ['Recibimos tu solicitud. Con este enlace privado puedes entrar a tu consulta por video.', MENORES], boton: ['Entrar a mi consulta', await enlacePaciente(id, 'datos')] })), avisarAdmins(n)]);
  return { t: token, estado: n.estado, programada: n.programada };
};

const correoLead = async (s: J, x: { nombre: string; telefono: string; email: string | null; campana: string; ahora: boolean }) => await correo(await correosAdmin(s), x.ahora ? 'Alguien quiere consulta por video ahora' : 'Nueva persona interesada en consulta por video', {
  titulo: x.ahora ? 'Hay que llamar a alguien que quiere consulta ahora' : 'Alguien dejó sus datos',
  parrafos: [x.ahora ? 'Tocó «Ver doctor ahora» y no hubo un doctor disponible. Le dijimos que le vamos a contactar.' : 'Todavía no hay médicos aprobados en telesalud, así que hay que contactarle.', [x.nombre, telVisible(x.telefono), x.email].filter(Boolean).join(' · '), ...(x.campana ? [`Anuncio: ${x.campana}`] : [])],
  boton: ['Abrir Telesalud', 'https://app.apolofarmacia.com.mx/admin/telesalud'], pie: 'Aviso interno.' });
// First step of /consulta: name and phone, saved at once so the pharmacy can call.
const lead = async (req: Request, b: J) => {
  if (b.sitio_web) return { lead: crypto.randomUUID() }; // honeypot
  await limite('tele-lead', ipDe(req), 40, 15); // mobile carriers share one address between many people
  const s = await ajustes();
  const nombre = txt(b.nombre, 120), email = b.email ? correoValido(b.email) : null, telefono = telValido(b.telefono);
  exige(nombre.length >= 2, 'Escribe tu nombre');
  // Sent again (lost answer) or corrected from the next step: same row.
  const id = b.intento ? uuid(b.intento) : crypto.randomUUID();
  const { count } = await db.from('tele_doctors').select('profile_id', { count: 'exact', head: true }).eq('estado', 'aprobado');
  // From the queue: with a doctor who took them, or after three minutes without one (they get a call).
  const enFila = b.fila ? (await db.from('tele_fila').select('id,estado').eq('id', uuid(b.fila)).maybeSingle()).data : null;
  const fila = enFila ? enFila.estado !== 'tomada' : !s.activo || !(await medicoEnLinea());
  const enlaza = async () => { if (!enFila) return; const t = new Date().toISOString(); ok(await db.from('tele_fila').update({ lead_id: id }).eq('id', enFila.id).select('id'));
    if (fila) { await db.from('tele_fila').update({ agotada_at: t }).eq('id', enFila.id).is('agotada_at', null); ok(await db.from('tele_fila').update({ estado: 'datos', datos_at: t }).eq('id', enFila.id).neq('estado', 'tomada').select('id')); } };
  const ahora = b.ahora === true ? { quiere_ahora_at: new Date().toISOString() } : {};
  // A person waiting right now: tell the admins once. Tests send nothing.
  const avisa = () => correoLead(s, { nombre, telefono, email, campana: b.sin_medir === true ? '' : txt(b.origen?.utm_campaign, 80), ahora: b.ahora === true });
  const { data: previo } = await db.from('tele_leads').select('id,quiere_ahora_at,es_prueba').eq('id', id).maybeSingle();
  if (previo) {
    const { data: usado } = await db.from('tele_consults').select('id').eq('lead_id', id).limit(1).maybeSingle();
    if (!usado) ok(await db.from('tele_leads').update({ nombre, telefono, ...(previo.quiere_ahora_at ? {} : ahora) }).eq('id', id).select('id'));
    await enlaza();
    if (!usado && fila && b.ahora === true && !previo.quiere_ahora_at && !previo.es_prueba) await avisa();
    return { lead: id, fila };
  }
  const { data: av } = b.acepta === true ? await db.from('consent_texts').select('version').eq('type', 'privacidad').eq('active', true).maybeSingle() : { data: null };
  const l = { id: await guardarLead(req, s, b, { id, nombre, telefono, email, ...ahora, ...(b.acepta === true ? { acepto_at: new Date().toISOString(), aviso_version: av?.version || null } : {}) }) };
  await enlaza(); await msjSitio(b, 'datos');
  if (b.prueba !== true && (b.ahora === true ? fila : !s.activo || (!count && !s.modo_sin_medico))) await avisa();
  return { lead: l.id, fila };
};

// The single box before a call: 18 or older, teleconsulta and privacy notice.
const textosCasilla = async () => { const l = ok(await db.from('consent_texts').select('*').eq('active', true).in('type', ['privacidad', 'teleconsulta'])) as J[]; exige(l.length === 2, 'No pudimos cargar los documentos. Intenta de nuevo.', 503); return l; };
const anotaCasilla = async (req: Request, org: string, cliente: string, nombre: string, textos: J[]) => ok(await db.from('consent_documents').insert(textos.map((x) => ({ org_id: org, customer_id: cliente, type: x.type, title: x.title, content: x.content, status: 'signed', signer_name: nombre, signed_at: new Date().toISOString(),
  signer_ip: ipDe(req), signer_user_agent: (req.headers.get('user-agent') || '').slice(0, 300), signer_relationship: 'Paciente', recorded_by_name: 'casilla de la página, antes de la videollamada (declaró 18 años o más)' }))).select('id'));
// Booked visit, adult: name, phone and that box, any time before the call. The rest comes after hanging up, as in the queue.
const aceptarCita = async (req: Request, c: J, b: J) => {
  exige(b.acepta === true, 'Marca la casilla para continuar.');
  if (!c.datos_pendientes || c.datos_despues) return { ok: true }; // already done, here or in another tab
  exige(['lista', 'agendada', 'sin_medico'].includes(c.estado), 'Esta solicitud ya se canceló. Agenda otra consulta.', 409);
  const nombre = txt(b.nombre, 120), telefono = telValido(b.telefono); exige(nombre.length >= 2, 'Escribe tu nombre'); const email = c.email || correoValido(b.email);
  const textos = await textosCasilla();
  const { data: n } = await db.from('tele_consults').update({ datos_despues: true, telefono, email }).eq('id', c.id).eq('datos_pendientes', true).eq('datos_despues', false).in('estado', ['lista', 'agendada', 'sin_medico']).select('*').maybeSingle();
  if (!n) return { ok: true };
  try { await anotaCasilla(req, c.org_id, c.customer_id, nombre, textos); } catch (e) { await db.from('tele_consults').update({ datos_despues: false }).eq('id', c.id); throw e; } // never let in without the record of the box
  ok(await db.from('customers').update({ full_name: nombre, phone: telefono, email }).eq('id', c.customer_id).select('id'));
  const conf = await confirmaSola(n);
  if (!c.email) { if (c.lead_id) await db.from('tele_leads').update({ email }).eq('id', c.lead_id).is('email', null); if (c.estado === 'agendada' && !conf) await avisarCita(c.id, 'nueva'); }
  return { ok: true };
};
// With doctors attending, the requested time becomes a normal appointment; if it cannot, the pharmacy still confirms it by phone.
const confirmaSola = async (n: J) => {
  if (n.estado !== 'agendada' || !n.por_confirmar || (await ajustes()).modo_sin_medico) return false;
  const { error } = await db.rpc('tele_agendar', { p_consult: n.id, p_inicio: n.programada });
  if (error) { console.warn('[telesalud] por confirmar', error.message); return false; }
  await avisarCita(n.id, 'confirmada'); return true;
};
// «Ver doctor ahora», taken by a doctor: name, phone and one box (18+, teleconsulta, privacy notice), then the call.
// Email, birth date, sex, place, the other consents and the signature come after hanging up (iniciar).
const pasar = async (req: Request, b: J) => {
  exige(b.acepta === true, 'Marca la casilla para continuar.');
  const { data: dejo } = await db.from('tele_leads').select('id,nombre,telefono,es_prueba').eq('id', uuid(b.lead)).maybeSingle();
  exige(dejo, 'Escribe otra vez tu nombre y celular.', 409, 'CONTACTO');
  const id = uuid(b.intento), t = await hacerToken('n', id);
  const { data: previa } = await db.from('tele_consults').select('id,lead_id,estado').eq('id', id).maybeSingle();
  if (previa) { exige(previa.lead_id === dejo!.id, 'Actualiza la página e intenta de nuevo.', 409); return { t, estado: previa.estado }; } // the answer got lost and they sent it again
  await limite('tele-reservar', ipDe(req), 20, 15);
  const s = await ajustes(); exige(s.activo, 'La consulta por video no está disponible en este momento.', 503);
  const { data: f } = await db.from('tele_fila').select('id,oferta,es_prueba,consult_id').eq('id', uuid(b.fila)).eq('estado', 'tomada').maybeSingle();
  exige(f && !f.consult_id, 'Ya no estás en la fila.', 409, 'FILA');
  const { data: ofs } = await db.from('tele_offers').select('slug').eq('activo', true).order('orden'); const hay = (ofs || []).map((o) => o.slug as string);
  const pidio = [txt(b.oferta, 30), f!.oferta].find((x) => x && hay.includes(x)); const oferta = pidio || (hay.includes('general') ? 'general' : hay[0]); exige(oferta, 'La consulta por video no está disponible en este momento.', 503);
  const textos = await textosCasilla();
  const prueba = b.prueba === true || dejo!.es_prueba || f!.es_prueba, ya = new Date().toISOString();
  const cli = ok(await db.from('customers').insert({ org_id: s.org_id, full_name: dejo!.nombre, phone: dejo!.telefono, notes: 'Registro por telesalud' }).select('id').single()) as J;
  await anotaCasilla(req, s.org_id, cli.id, dejo!.nombre, textos);
  ok(await db.from('tele_consults').insert({ id, org_id: s.org_id, token_hash: await sha256(t), lead_id: dejo!.id, oferta, respuestas: pidio ? {} : { sin_motivo: true }, customer_id: cli.id, email: null, telefono: dejo!.telefono, ubicacion: '', datos_pendientes: true, datos_despues: true, es_prueba: prueba, paciente_visto_at: ya, toco_ahora_at: ya }).select('id'));
  ok(await db.from('tele_fila').update({ consult_id: id, lead_id: dejo!.id }).eq('id', f!.id).select('id')); await msjSitio(b, 'cita');
  const n = ok(await db.from('tele_consults').select('*').eq('id', id).single()) as J;
  const r = await verMedico({ consultas: [n], actual: n, verificado: false, usuario: null });
  await avisarAdmins(n);
  return { t, estado: r.estado };
};
// Declared 18+, and the doctor or the birth date says otherwise: nothing more goes on without a guardian. Staff is told once.
export const esMenor = async (c: J) => {
  const { data } = await db.from('tele_consults').update({ menor_at: new Date().toISOString() }).eq('id', c.id).is('menor_at', null).select('telefono,es_prueba,doctor_id,customers(full_name)').maybeSingle();
  if (!data || data.es_prueba) return; const s = await ajustes(); const { data: d } = await db.from('profiles').select('email').eq('id', data.doctor_id).maybeSingle();
  await correo([...new Set([...await correosAdmin(s), d?.email].filter(Boolean))] as string[], 'Revisar una consulta: el paciente es menor de edad', { titulo: 'El paciente es menor de 18 años', parrafos: ['Al entrar declaró ser mayor de edad. Hay que hablar con su madre, padre o tutor antes de continuar, y revisar lo que se haya recetado o vendido.', `${(data as J).customers?.full_name || ''} · ${telVisible(data.telefono)}`], boton: ['Abrir Telesalud', 'https://app.apolofarmacia.com.mx/admin/telesalud'], pie: 'Aviso interno.' });
};

const TRAS_ENTRAR = ['espera', 'aceptada', 'completada'];
const iniciar = async (req: Request, b: J) => {
  await limite('tele-iniciar', ipDe(req), 20, 30);
  const s = await ajustes();
  // Second step of a request already saved (reservar): same checks, on the same row.
  const pend = b.t ? (await alcance(req, { t: b.t })).actual : null;
  if (pend && !pend.datos_pendientes) return { t: b.t, estado: pend.estado };
  if (pend) { exige(['lista', 'agendada', 'sin_medico', ...(pend.datos_despues ? TRAS_ENTRAR : [])].includes(pend.estado), 'Esta solicitud ya se canceló. Agenda otra consulta.', 409); b = { ...b, oferta: pend.oferta, email: pend.email || b.email, telefono: pend.telefono }; }
  const despues = !!pend?.datos_despues && TRAS_ENTRAR.includes(pend.estado); // after the call: teleconsulta and privacy notice were accepted before it, and the signature confirms them
  exige(s.activo || pend, 'La consulta por video no está disponible en este momento.', 503);
  const of = ok(await db.from('tele_offers').select('*').eq('slug', txt(b.oferta, 30)).maybeSingle().then((r) => ({ ...r, data: r.data?.activo || (pend && r.data) ? r.data : {} }))) as J;
  exige(of?.slug, 'Elige el motivo de tu consulta');

  const nombre = txt(b.nombre, 120), email = correoValido(b.email), telefono = telValido(b.telefono);
  exige(nombre.split(' ').length >= 2, 'Escribe tu nombre completo');
  const dob = String(b.nacimiento || '');
  exige(/^\d{4}-\d{2}-\d{2}$/.test(dob) && !Number.isNaN(Date.parse(dob)) && dob <= hoyMx() && dob > '1900-01-01', 'Revisa la fecha de nacimiento');
  const anios = edad(dob), menor = anios < 18;
  exige(['M', 'H', 'O'].includes(b.sexo), 'Elige el sexo del paciente');
  const ubicacion = txt(b.ubicacion, 160);
  exige(ubicacion.length >= 3, 'Dinos en qué ciudad y colonia estás');
  if (despues && (menor || pend.menor_at)) { await esMenor(pend); throw new Falla('El paciente es menor de 18 años. Para continuar necesitamos hablar con su madre, padre o tutor: la farmacia te va a llamar.', 403, 'MENOR'); }
  if (menor) {
    exige(s.menores_habilitado && of.permite_menores && anios >= 12, s.menores_habilitado && of.permite_menores
      ? 'La consulta por video es a partir de los 12 años. Te esperamos en sucursal.' : 'La consulta por video es para mayores de 18 años. Te esperamos en sucursal.', 403, 'EDAD');
    exige(txt(b.tutor?.nombre).split(' ').length >= 2 && txt(b.tutor?.parentesco) && /^[A-Za-z0-9]{4}$/.test(String(b.tutor?.identificacion || '')) && b.tutor?.presente === true,
      'Necesitamos los datos de la madre, el padre o tutor, y que esté presente en la consulta.');
  }
  // Optional add-ons. For a minor only the reasons open to minors are kept.
  const pide = (Array.isArray(b.adicionales) ? b.adicionales : []).slice(0, 10).map((x: unknown) => txt(x, 30));
  const { data: mas } = pide.length ? await db.from('tele_offers').select('slug,permite_menores').eq('activo', true).neq('slug', of.slug).in('slug', pide) : { data: [] };
  const adicionales = (mas || []).filter((o) => !menor || o.permite_menores).map((o) => o.slug);
  const firmante = txt(b.firma, 120);
  exige(plano(firmante) === plano(menor ? txt(b.tutor.nombre, 120) : nombre), menor ? 'La firma debe ser el nombre completo del tutor' : 'Firma con tu nombre completo, tal como lo escribiste arriba');
  exige(CONSENTS.every((t) => b.consentimientos?.[t] === true || despues && ['privacidad', 'teleconsulta'].includes(t)), 'Acepta los documentos para continuar');

  // Reuse the record only when email + birth date + phone all match.
  const { data: iguales } = await db.from('customers').select('*').eq('org_id', s.org_id).ilike('email', email.replace(/([%_\\])/g, '\\$1')).eq('date_of_birth', dob);
  let cli = (iguales || []).find((c) => String(c.phone || '').replace(/\D/g, '').slice(-10) === telefono && plano(c.full_name).split(' ')[0] === plano(nombre).split(' ')[0]) as J | undefined;
  const tutor = menor ? { guardian_name: txt(b.tutor.nombre, 120), guardian_relationship: txt(b.tutor.parentesco, 40), guardian_id_ref: String(b.tutor.identificacion).toUpperCase() } : {};
  const provisional = pend?.customer_id as string | undefined;
  if (cli && pend?.appointment_id && cli.id !== provisional) cli = undefined; // already confirmed with a doctor under this record: keep it
  const suyo = { full_name: nombre, date_of_birth: dob, sexo: b.sexo, email, ...tutor };
  if (!cli && provisional) cli = ok(await db.from('customers').update(suyo).eq('id', provisional).select('*').single()) as J;
  else if (!cli) cli = ok(await db.from('customers').insert({ org_id: s.org_id, full_name: nombre, email, phone: telefono, date_of_birth: dob, sexo: b.sexo, notes: 'Registro por telesalud', ...tutor }).select('*').single()) as J;
  else if (menor) await db.from('customers').update(tutor).eq('id', cli.id);

  const { data: abierta } = await db.from('tele_consults').select('id').eq('customer_id', cli.id).in('estado', ['espera', 'aceptada']).neq('id', pend?.id || crypto.randomUUID()).gte('created_at', new Date(Date.now() - 2 * 36e5).toISOString()).limit(1).maybeSingle();
  exige(!abierta || pend?.programada || despues, 'Ya tienes una consulta en curso. Ábrela desde el enlace que te enviamos por correo.', 409);

  const tipos = [...CONSENTS, ...(s.transcripcion_habilitada && b.consentimientos.transcripcion === true ? ['transcripcion'] : [])];
  const textos = ok(await db.from('consent_texts').select('*').eq('active', true).in('type', tipos)) as J[];
  exige(textos.length === tipos.length, 'No pudimos cargar los documentos. Intenta de nuevo.', 503);
  const { data: firmados } = await db.from('consent_documents').select('type,content').eq('customer_id', cli.id).eq('status', 'signed');
  const faltan = textos.filter((t) => despues || t.type === 'transcripcion' || !(firmados || []).some((f) => f.type === t.type && f.content === t.content));
  const id = pend?.id || crypto.randomUUID();
  if (faltan.length) ok(await db.from('consent_documents').insert(faltan.map((t) => ({
    org_id: s.org_id, customer_id: cli!.id, type: t.type, title: t.title, content: t.content, status: 'signed', signer_name: firmante, signed_at: new Date().toISOString(),
    signer_ip: ipDe(req), signer_user_agent: (req.headers.get('user-agent') || '').slice(0, 300),
    signer_relationship: menor ? tutor.guardian_relationship : 'Paciente', signer_id_ref: menor ? tutor.guardian_id_ref : null,
  }))).select('id'));
  if (pend) return await completarDatos(pend, cli!, { ubicacion, email, adicionales, motivo: txt(b.motivo, 500) || null, es_menor: menor, consentimiento_transcripcion: tipos.includes('transcripcion'), ...(despues ? {} : { datos_despues: false }) }, b.t);
  const token = await hacerToken('n', id);
  let leadId: string | null = null;
  if (/^[0-9a-f-]{36}$/.test(b.lead || '')) leadId = (await db.from('tele_leads').select('id').eq('id', b.lead).maybeSingle()).data?.id || null;
  const c = ok(await db.from('tele_consults').insert({
    id, org_id: s.org_id, token_hash: await sha256(token), lead_id: leadId, oferta: of.slug, customer_id: cli.id, email, telefono, ubicacion,
    adicionales, motivo: txt(b.motivo, 500) || null, es_menor: menor, consentimiento_transcripcion: tipos.includes('transcripcion'), paciente_visto_at: new Date().toISOString(),
  }).select('*').single()) as J;
  if (s.modo_sin_medico) await correo(email, 'Tu enlace privado de Farmacia Apolo', { titulo: `Hola, ${nombrePila(nombre)}`, parrafos: ['Con este enlace privado puedes elegir el horario de tu consulta por video, ver tu solicitud o cancelarla.', 'La farmacia te contactará para confirmar tu cita. Guarda este correo.'], boton: ['Ver mi solicitud', await enlacePaciente(c.id)] });
  else await correo(email, 'Tu enlace para la consulta', { titulo: `Hola, ${nombrePila(nombre)}`, parrafos: ['Este es tu enlace privado para volver a tu consulta, ver tu receta, tus pedidos y escribirle a tu médico.', 'Guárdalo: lo vas a necesitar.'], boton: ['Abrir mi consulta', await enlacePaciente(c.id)] });
  return { t: token, estado: c.estado };
};

const completarDatos = async (c: J, cli: J, x: J, t: string) => {
  const { data: n } = await db.from('tele_consults').update({ ...x, customer_id: cli.id, datos_pendientes: false }).eq('id', c.id).eq('datos_pendientes', true).select('*').maybeSingle();
  if (!n) return { t, estado: c.estado };
  if (cli.id !== c.customer_id) { // returning patient: the record made from the contact data is no longer needed
    await db.from('tele_messages').update({ customer_id: cli.id }).eq('customer_id', c.customer_id);
    const { error } = await db.from('customers').delete().eq('id', c.customer_id); if (error) console.warn('[telesalud] provisional', error.message);
  }
  await confirmaSola(n);
  // the follow-up booked in this visit was missing the same data
  ok(await db.from('tele_consults').update({ ubicacion: n.ubicacion, datos_pendientes: false }).eq('seguimiento_de', c.id).eq('datos_pendientes', true).not('email', 'is', null).select('id'));
  if (!c.email) await llegoCorreo(n);
  return { t, estado: n.estado };
};
// The email arrived after the call: whatever was waiting for it goes out now.
const llegoCorreo = async (c: J) => {
  await db.from('tele_consults').update({ email: c.email, ubicacion: c.ubicacion, datos_pendientes: false }).eq('seguimiento_de', c.id).is('email', null);
  if (c.lead_id) await db.from('tele_leads').update({ email: c.email }).eq('id', c.lead_id).is('email', null);
  await db.from('tele_messages').update({ aviso_enviado_at: null }).eq('customer_id', c.customer_id).neq('de', 'paciente').is('leido_at', null);
  if (c.estado === 'agendada') { if (c.por_confirmar) await avisarCita(c.id, 'nueva'); return; } // otherwise completarDatos or the booking already wrote to them
  if (c.estado === 'completada') { await correoVisita(c.id); await avisarSeguimiento(c.id); } // still in the call: the doctor finishing sends it
  for (const o of (await db.from('tele_orders').select('id').eq('consult_id', c.id).eq('estado', 'pagado').is('correo_pago_at', null)).data || []) await correoPago(o.id);
};

const ofrecido = (o: J) => ['paquete', 'laboratorio'].includes(o.tipo) && ['recomendado', 'por_pagar'].includes(o.estado);
const porEnviar = async (consulta: string, s: J) => {
  const l = ok(await db.from('tele_orders').select('*').eq('consult_id', consulta).eq('estado', 'pagado').is('direccion', null).order('created_at')) as J[];
  return Promise.all(l.filter(llevaProductos).map((o) => verPedido(o, s)));
};
const estado = async (a: Alcance) => {
  const c = a.actual;
  if (!c) return { consulta: null };
  const s = await ajustes();
  if (!a.usuario || ['espera', 'aceptada', 'agendada', 'lista', 'sin_medico'].includes(c.estado)) await db.from('tele_consults').update({ paciente_visto_at: new Date().toISOString() }).eq('id', c.id);
  const [{ data: of }, { data: cli }, med, { count }, { data: ped }, rxs, juntos] = await Promise.all([
    db.from('tele_offers').select('nombre,consejos').eq('slug', c.oferta).single(),
    db.from('customers').select('full_name').eq('id', c.customer_id).single(),
    ['aceptada', 'completada', 'agendada'].includes(c.estado) ? medicoPublico(c.doctor_id) : null,
    db.from('tele_alerts').select('id', { count: 'exact', head: true }).eq('consult_id', c.id),
    db.from('tele_orders').select('*').eq('consult_id', c.id).neq('estado', 'cancelado').neq('tipo', 'renovacion').order('created_at', { ascending: false }).limit(1).maybeSingle(),
    c.appointment_id ? recetasDe([c.appointment_id]) : [], enLlamada(c),
  ]);
  // During the visit an offer is only sent while patient and doctor are together in the call.
  const oculto = ped && c.estado === 'aceptada' && ofrecido(ped) && juntos !== true;
  return {
    ahora: new Date().toISOString(),
    consulta: {
      id: c.id, estado: c.estado, oferta: c.oferta, oferta_nombre: of?.nombre, consejos: of?.consejos || [], nombre: nombrePila(cli?.full_name || ''), medico: med,
      programada: c.programada, por_confirmar: c.estado === 'agendada' && c.por_confirmar, en_cola_desde: c.en_cola_desde, aceptada_at: c.aceptada_at, medicos_avisados: count || 0,
      datos_pendientes: c.datos_pendientes, contacto: c.datos_pendientes ? cli?.full_name : undefined,
      rapida: c.datos_despues, ya_entro: !!c.paciente_entro_at, menor: !!c.menor_at, pide_correo: !c.email, contacto_tel: c.datos_pendientes ? c.telefono : undefined,
      puede_entrar: c.estado === 'aceptada' || ((!c.datos_pendientes || c.datos_despues) && c.estado === 'agendada' && !c.por_confirmar && Date.parse(c.programada) - Date.now() < 10 * 60000), transcripcion: c.consentimiento_transcripcion,
    },
    // Paid products with nowhere to send them: the form after the call asks for the address too.
    por_enviar: c.datos_pendientes && c.datos_despues ? await porEnviar(c.id, s) : undefined,
    en_llamada: juntos, pedido: ped && !oculto ? await verPedido(ped, s) : null, receta_lista: rxs.length > 0, verificado: a.verificado,
  };
};

const verMedico = async (a: Alcance) => {
  const c = a.actual;
  if (['espera', 'aceptada'].includes(c.estado)) return { estado: c.estado };
  exige(['lista', 'sin_medico', 'agendada'].includes(c.estado), 'Esta consulta ya terminó.', 409);
  exige(!(c.estado === 'agendada' && c.por_confirmar), 'La farmacia te contactará para confirmar tu cita. Todavía no hay videollamada.', 409);
  exige(!c.datos_pendientes || c.datos_despues, 'Primero confirma tu nombre y celular y marca la casilla.', 409, 'DATOS');
  if (!c.toco_ahora_at && c.estado !== 'agendada') await db.from('tele_consults').update({ toco_ahora_at: new Date().toISOString() }).eq('id', c.id).is('toco_ahora_at', null);
  const { data: tomo } = await db.from('tele_fila').select('doctor_id').eq('consult_id', c.id).eq('estado', 'tomada').limit(1).maybeSingle(); // the doctor who took them from the queue
  if (!tomo && await sinMedico(c) && !(await medicoEnLinea())) return { estado: c.estado, elige_hora: true }; // no waiting room: nobody would answer
  if (c.estado === 'agendada') exige(Date.parse(c.programada) - Date.now() < 10 * 60000, 'Podrás entrar 10 minutos antes de tu cita.', 409);
  await db.from('tele_alerts').delete().eq('consult_id', c.id);
  const ya = new Date().toISOString();
  ok(await db.from('tele_consults').update({ estado: 'espera', en_cola_desde: ya, ultimo_aviso_at: null, paciente_visto_at: ya, aviso_admin_pendiente: false, aviso_admin_at: null }).eq('id', c.id).eq('estado', c.estado).select('id').single());
  if (tomo) { // that doctor rings first; if they do not answer, the next one as always
    ok(await db.from('tele_alerts').insert({ consult_id: c.id, doctor_id: tomo.doctor_id }).select('id'));
    await db.from('tele_consults').update({ ultimo_aviso_at: ya }).eq('id', c.id).eq('estado', 'espera');
  }
  await db.rpc('tele_tick'); // first doctor rings now, not at the next cron turn
  return { estado: 'espera' };
};

// Bookings without a doctor yet (settings: modo_sin_medico). `sinMedico` says which kind this visit gets.
const sinMedico = async (c: J) => c.estado === 'agendada' ? c.por_confirmar === true : !c.appointment_id && (await ajustes()).modo_sin_medico === true; // a visit that already has its doctor stays normal
export const horarios = async (c: J) => {
  if (await sinMedico(c)) return { horarios: (ok(await db.rpc('tele_slots_sin_medico', { p_org: c.org_id })) as J[]).map((x) => new Date(x.inicio).toISOString()) };
  const sl = ok(await db.rpc('tele_slots_medico', { p_desde: hoyMx(), p_dias: 14 }).limit(5000)) as J[];
  const docs = [...new Set(sl.map((x) => x.doctor_id))]; const puede = new Set<string>();
  await Promise.all(docs.map(async (d) => { if ((await db.rpc('tele_puede_tomar', { p_consult: c.id, p_doctor: d })).data) puede.add(d); }));
  return { horarios: [...new Set(sl.filter((x) => puede.has(x.doctor_id)).map((x) => new Date(x.inicio).toISOString()))].sort() };
};
const telVisible = (t: string) => t.replace(/^(\d{2})(\d{4})(\d{4})$/, '$1 $2 $3');
// Whether the mail provider took the first emails of a booking (Admin shows the failures).
const anotaCorreo = async (id: string, cual: 'correo_paciente' | 'correo_admin', bien: boolean) => { if (!bien && cual === 'correo_paciente' && !(await db.from('tele_consults').select('email').eq('id', id).single()).data?.email) return; await db.from('tele_consults').update({ [cual]: bien ? 'enviado' : 'fallo' }).eq('id', id); };
export const CASILLA = 'Al entrar solo confirmas tu nombre y celular y marcas una casilla. Puedes hacerlo desde ahora con este mismo enlace. Los demás datos te los pedimos al terminar.';
const MENORES = 'Si el paciente es menor de 18 años, su madre, padre o tutor debe abrir el enlace antes de la cita para llenar sus datos.';
// Tells the patient (and the doctor, when there is one) about a booked, moved or confirmed time.
export const avisarCita = async (id: string, tipo: 'nueva' | 'movida' | 'confirmada' | 'seguimiento') => {
  const n = ok(await db.from('tele_consults').select('*').eq('id', id).single()) as J; const cuando = `${fechaLarga(n.programada)} (hora de la Ciudad de México)`; const link = await enlacePaciente(id, n.datos_pendientes ? 'datos' : '');
  const faltan = n.datos_pendientes ? n.datos_despues ? [] : [CASILLA, MENORES] : [];
  if (n.por_confirmar) {
    const ok1 = await correo(n.email, tipo === 'movida' ? 'Cambiamos el horario de tu solicitud' : 'Recibimos tu solicitud de cita', { titulo: tipo === 'movida' ? 'Tu solicitud tiene nuevo horario' : 'Recibimos tu solicitud', parrafos: [`Horario solicitado: ${cuando}.`, `Todavía no es una cita confirmada. La farmacia te contactará al ${telVisible(n.telefono)} o por correo para confirmarla.`, 'No necesitas conectarte hasta que te confirmemos.', ...faltan], boton: ['Ver o cancelar mi solicitud', await enlacePaciente(id, '')] });
    if (tipo === 'nueva') await anotaCorreo(id, 'correo_paciente', ok1);
    return n;
  }
  const { data: d } = await db.from('profiles').select('full_name,email').eq('id', n.doctor_id).single();
  const [ok2] = await Promise.all([
    correo(n.email, { nueva: 'Tu consulta por video está agendada', movida: 'Tu consulta por video cambió de horario', confirmada: 'Tu consulta por video está confirmada', seguimiento: 'Tu cita de seguimiento' }[tipo], { titulo: { nueva: 'Tu cita quedó lista', movida: 'Tu cita tiene nuevo horario', confirmada: 'Tu cita está confirmada', seguimiento: 'Tu médico agendó tu seguimiento' }[tipo], parrafos: [`Te esperamos el ${cuando} con ${d?.full_name}.`, 'Abre este enlace unos minutos antes, con buena luz y tu cámara y micrófono activados.', ...faltan, ...(tipo === 'seguimiento' ? ['Si no puedes ese día, cancela desde el mismo enlace y escríbenos para buscar otra fecha.'] : [])], boton: ['Entrar a mi cita', link] }),
    d?.email && tipo !== 'seguimiento' ? correo(d.email, tipo === 'movida' ? 'Cambió una cita por video' : 'Nueva cita por video', { titulo: tipo === 'movida' ? 'Una cita por video cambió de horario' : 'Tienes una nueva cita por video', parrafos: [`${cuando}.`], boton: ['Abrir mi panel', 'https://app.apolofarmacia.com.mx/doctor/telesalud'], pie: 'Aviso para médicos de Farmacia Apolo.' }) : null,
  ]);
  if (tipo === 'nueva') await anotaCorreo(id, 'correo_paciente', ok2);
  return n;
};
// Follow-up email: one per booked time, only after the visit it comes from is closed.
export const avisarSeguimiento = async (padre: string, tipo: 'seguimiento' | 'movida' = 'seguimiento') => {
  const { data } = await db.from('tele_consults').update({ aviso_cita_at: new Date().toISOString() }).eq('seguimiento_de', padre).eq('estado', 'agendada').not('email', 'is', null).is('aviso_cita_at', null).select('id').maybeSingle();
  if (data) await avisarCita(data.id, tipo);
};
// Internal email so someone can call the patient. Reason included at the owner's request (2026-12-28).
export const avisarAdmins = async (n: J) => {
  if (n.es_prueba && /\.invalid$/i.test(n.email || '')) return; // automated check on the live site: nobody is emailed
  const [s, { data: cli }, { data: ofs }] = await Promise.all([ajustes(), db.from('customers').select('full_name').eq('id', n.customer_id).single(), db.from('tele_offers').select('slug,nombre')]);
  const nom = (x: string) => (ofs || []).find((o) => o.slug === x)?.nombre || x;
  const bien = await correo(await todosAdmins(s), `${n.es_prueba ? '[Prueba] ' : ''}${n.programada ? 'Nueva cita de telesalud' : 'Paciente de telesalud quiere consulta ahora'}${n.por_confirmar ? ' por confirmar' : ''}`, { titulo: !n.programada ? 'Un paciente quiere ver a un médico ahora' : n.por_confirmar ? 'Hay que llamar para confirmar una cita' : 'Un paciente agendó una cita por video', parrafos: [
    `Nombre: ${cli?.full_name || ''}`, `Teléfono: ${telVisible(n.telefono)}`, `Horario: ${n.programada ? `${fechaLarga(n.programada)} (hora de la Ciudad de México)` : 'lo antes posible'}`, `Motivo: ${[n.oferta, ...(n.adicionales || [])].map(nom).join(', ')}`,
    ...(!n.datos_pendientes ? [] : n.datos_despues && !n.programada ? ['Entró por la fila: dejó nombre y celular. Sus demás datos y consentimientos se le piden al terminar la videollamada.'] : ['Para entrar solo confirma su nombre y celular y marca una casilla. Sus demás datos y consentimientos se le piden al terminar la videollamada. Si es menor de 18 años, van antes, con su madre, padre o tutor.']),
    !n.programada && n.datos_despues ? 'Un médico ya lo tomó de la fila.' : !n.programada ? 'Entrará a la sala de espera en cuanto marque la casilla.' : n.por_confirmar ? 'Todavía no tiene médico asignado. El paciente sabe que la farmacia lo contactará para confirmar.' : 'Ya tiene médico asignado y recibió su confirmación.'], boton: ['Ver, mover o cancelar', 'https://app.apolofarmacia.com.mx/admin/telesalud'], pie: 'Aviso interno con datos de salud. No lo reenvíes.' });
  await anotaCorreo(n.id, 'correo_admin', bien);
};
export const fijarHora = async (c: J, hora: unknown) => {
  const inicio = new Date(String(hora)); exige(!Number.isNaN(inicio.getTime()), 'Elige un horario');
  const { error } = await db.rpc(await sinMedico(c) ? 'tele_agendar_sin_medico' : 'tele_agendar', { p_consult: c.id, p_inicio: inicio.toISOString() });
  if (error) throw new Falla(/HORARIO_OCUPADO/.test(error.message) ? 'Ese horario se acaba de ocupar. Elige otro.' : 'No pudimos agendar. Actualiza la página e intenta de nuevo.', 409);
};
const agendar = async (c: J, b: J) => {
  await fijarHora(c, b.inicio);
  await db.from('tele_consults').update({ agendo_at: new Date().toISOString() }).eq('id', c.id).is('agendo_at', null);
  // From the queue to a booked time: a normal booking, which also needs their email (aceptarCita asks for it).
  if (c.datos_despues && c.datos_pendientes) ok(await db.from('tele_consults').update({ datos_despues: false }).eq('id', c.id).select('id'));
  const n = await avisarCita(c.id, 'nueva'); await avisarAdmins(n);
  return { programada: n.programada, por_confirmar: n.por_confirmar, medico: await medicoPublico(n.doctor_id) };
};
export const cancelar = async (c: J, motivo = 'Cancelada por el paciente (telesalud)') => {
  exige(['lista', 'espera', 'sin_medico', 'agendada'].includes(c.estado), 'Esta consulta ya no se puede cancelar.', 409);
  if (c.appointment_id) ok(await db.from('appointments').update({ status: 'cancelled', cancelled_reason: motivo }).eq('id', c.appointment_id).select('id'));
  ok(await db.from('tele_consults').update({ estado: 'cancelada', terminada_at: new Date().toISOString(), aviso_admin_pendiente: false }).eq('id', c.id).in('estado', ['lista', 'espera', 'sin_medico', 'agendada', 'cancelada']).select('id'));
  await db.from('tele_alerts').update({ estado: 'cerrada' }).eq('consult_id', c.id).eq('estado', 'sonando');
  return { ok: true };
};
const video = async (c: J) => {
  exige(c.estado === 'aceptada', 'Tu médico aún no está en la llamada.', 409);
  const { data: cli } = await db.from('customers').select('full_name').eq('id', c.customer_id).single();
  const url = await sala(c);
  await db.from('tele_consults').update({ paciente_entro_at: new Date().toISOString() }).eq('id', c.id).is('paciente_entro_at', null);
  return { url, token: await pase(c, cli?.full_name || 'Paciente', false) };
};

const pedidoDe = async (a: Alcance, id: unknown) => {
  const { data: o } = await db.from('tele_orders').select('*').eq('id', uuid(id)).maybeSingle();
  exige(o && a.consultas.some((c) => c.id === o.consult_id), 'No encontramos ese pedido', 404);
  return o as J;
};
const correoDe = (a: Alcance, consultId: string) => a.consultas.find((c) => c.id === consultId)!.email as string | null;

const direccion = async (o: J, b: J) => {
  const d = b.direccion || {};
  const n: J = { recibe: txt(d.recibe, 120), telefono: telValido(d.telefono), calle: txt(d.calle, 120), numero: txt(d.numero, 20), interior: txt(d.interior, 20), colonia: txt(d.colonia, 80), alcaldia: txt(d.alcaldia, 60), cp: String(d.cp || '').trim(), referencias: txt(d.referencias, 200) };
  exige(n.recibe && n.calle && n.numero && n.colonia && n.alcaldia, 'Completa tu dirección');
  exige(zonaDe(n.cp), FUERA, 400, 'FUERA_DE_ZONA');
  const r = await db.from('tele_orders').update({ direccion: n, cp: n.cp }).eq('id', o.id).eq('estado', 'pagado').in('entrega', ['por_empacar', 'empacado']).select('*').maybeSingle();
  exige(r.data, 'Tu pedido ya salió; escríbenos para cambiar la dirección.', 409);
  await avisarDireccion(r.data as J, o.direccion);
  return { pedido: await verPedido(r.data as J, await ajustes()) };
};

// Prefilled cart from a signed receta (exact inventory name, as the doctor picked it).
const NO_LINEA = /antibi/i;
const nombreInv = (x: unknown) => String(x || '').trim().replace(/\s+/g, ' ').toLowerCase();
const carrito = async (a: Alcance, rxId: string) => {
  const citas = a.consultas.map((c) => c.appointment_id).filter(Boolean);
  const { data: rx } = await db.from('prescriptions').select('*').eq('id', uuid(rxId)).maybeSingle();
  exige(rx && citas.includes(rx.appointment_id), 'No encontramos esa receta', 404);
  exige(rxValida(rx), 'Esta receta ya venció. Agenda un seguimiento con tu médico.', 409);
  const s = await ajustes(); const items: J[] = []; const fuera: J[] = [];
  // An antibiotic is dispensed online once per receta (it would be retained at the counter).
  const { data: surt } = await db.from('tele_orders').select('renglones,reembolso_estado').eq('prescription_id', rx.id).eq('estado', 'pagado');
  const surtidos = new Set((surt || []).filter((o) => o.reembolso_estado !== 'reembolsado').flatMap((o) => (o.renglones || []).map((x: J) => x.inventory_id)));
  for (const m of (rx.medications || []) as J[]) {
    const { data: cand } = await db.from('inventory').select('id,name,price,quantity,department,controlled_group,expiration_date,item_type').eq('org_id', s.org_id).ilike('name', '%' + txt(m.medication).split(/\s+/)[0].replace(/([%_\\])/g, '\\$1') + '%').order('quantity', { ascending: false }).limit(1000);
    // Names in inventory carry stray spaces; compare them normalised.
    const inv = (cand || []).find((x) => nombreInv(x.name) === nombreInv(m.medication));
    const motivo = !inv || inv.item_type === 'service' ? 'No lo tenemos en línea; puedes surtirlo en la farmacia que prefieras.'
      : inv.controlled_group ? 'Solo se surte en persona con tu receta.'
      : NO_LINEA.test(inv.department || '') && !s.antibioticos_en_linea ? 'Los antibióticos se surten en sucursal con tu receta.'
      : NO_LINEA.test(inv.department || '') && surtidos.has(inv.id) ? 'Ya surtiste este antibiótico con esta receta. Para otro necesitas una receta nueva.'
      : inv.quantity < 1 || (inv.expiration_date && inv.expiration_date <= hoyMx()) ? 'Agotado por el momento.' : null;
    if (motivo) fuera.push({ nombre: m.medication, motivo }); else items.push({ id: inv!.id, nombre: inv!.name, precio: Number(inv!.price), max: Math.min(3, inv!.quantity), detalle: [m.dosage, m.frequency, m.duration].filter(Boolean).join(' · ') });
  }
  return { rx, items, fuera, envio: Number(s.envio), gratis_desde: Number(s.envio_gratis_desde) };
};
const carritoPedir = async (a: Alcance, b: J) => {
  const k = await carrito(a, b.receta);
  const reng = ((b.items || []) as J[]).map((x) => { const i = k.items.find((y) => y.id === x.id); const n = Number(x.cantidad); return i && Number.isInteger(n) && n > 0 && n <= i.max ? { inventory_id: i.id, name: i.nombre, cantidad: n, precio: i.precio, receta: true } : null; }).filter(Boolean) as J[];
  exige(reng.length, 'Elige al menos un producto');
  const c = a.consultas.find((x) => x.appointment_id === k.rx.appointment_id)!; const s = await ajustes();
  const { data: prev } = await db.from('tele_orders').select('*').eq('consult_id', c.id).eq('tipo', 'receta').in('estado', ['por_pagar', 'rechazado', 'recomendado']);
  for (const p of prev || []) await anularPendiente(p);
  const sub = Math.round(reng.reduce((t, r) => t + r.precio * r.cantidad, 0) * 100) / 100; const envio = envioPara(s, sub);
  const o = ok(await db.from('tele_orders').insert({ org_id: c.org_id, consult_id: c.id, customer_id: c.customer_id, doctor_id: c.doctor_id, oferta: c.oferta, tipo: 'receta', prescription_id: k.rx.id, nombre: 'Medicamentos de tu receta', renglones: reng, subtotal: sub, envio, total: sub + envio, estado: 'por_pagar' }).select('*').single()) as J;
  return { pedido: await verPedido(o, s) };
};
// Cancel an unpaid order; if Stripe says it was paid meanwhile, keep it as paid.
export const anularPendiente = async (o: J) => {
  if (o.stripe_payment_intent) {
    const pi = await stripe('GET', 'payment_intents/' + o.stripe_payment_intent);
    if (pi.status === 'succeeded') { await finalizarPago(o, pi); throw new Falla('El paciente ya pagó ese pedido.', 409, 'YA_PAGADO'); }
    exige(pi.status !== 'processing', 'El pago se está procesando. Espera un momento.', 409);
    if (pi.status !== 'canceled') await stripe('POST', `payment_intents/${pi.id}/cancel`);
  }
  await db.from('tele_orders').update({ estado: 'cancelado' }).eq('id', o.id).neq('estado', 'pagado');
};

export const videosPara = async (ofertas: string[], paquetes: string[]) => {
  if (!ofertas.length) return [];
  const { data } = await db.from('tele_videos').select('*').eq('activo', true).in('oferta', ofertas).order('orden').order('created_at');
  const vis = (data || []).filter((v) => !v.package_id || paquetes.includes(v.package_id));
  return await Promise.all(vis.map(async (v) => ({ id: v.id, titulo: v.titulo, descripcion: v.descripcion, oferta: v.oferta, enlace: v.enlace,
    url: v.archivo ? (await db.storage.from('telesalud-videos').createSignedUrl(v.archivo, 3 * 3600)).data?.signedUrl || null : null })));
};

const mensajesDe = async (a: Alcance) => {
  const cs = [...new Set(a.consultas.map((c) => c.customer_id))]; if (!cs.length) return [];
  let q = db.from('tele_messages').select('id,customer_id,hilo,doctor_id,de,texto,created_at,leido_at').in('customer_id', cs).order('created_at').limit(500);
  // An unverified browser link only sees what was written since its own visit started.
  if (!a.verificado) { q = q.gte('created_at', a.actual.created_at); if (a.actual.doctor_id) q = q.or(`hilo.eq.soporte,doctor_id.eq.${a.actual.doctor_id}`); else q = q.eq('hilo', 'soporte'); }
  return ok(await q) as J[];
};
const portal = async (a: Alcance) => {
  if (!a.consultas.length) return { consultas: [], recetas: [], pedidos: [], suscripciones: [], videos: [], mensajes: [], medicos: [] };
  const s = await ajustes(); const ids = a.consultas.map((c) => c.id);
  const docs = [...new Set(a.consultas.filter((c) => c.doctor_id && ['aceptada', 'completada', 'agendada'].includes(c.estado)).map((c) => c.doctor_id))];
  const [rxs, { data: peds }, { data: subs }, { data: ofs }, meds, mens] = await Promise.all([
    recetasDe(a.consultas.map((c) => c.appointment_id).filter(Boolean)),
    db.from('tele_orders').select('*').in('consult_id', ids).neq('estado', 'cancelado').order('created_at', { ascending: false }),
    db.from('tele_subscriptions').select('*, tele_packages(nombre)').in('consult_id', ids).order('created_at', { ascending: false }),
    db.from('tele_offers').select('slug,nombre'), Promise.all(docs.map(async (d) => ({ id: d, ...(await medicoPublico(d)) }))), mensajesDe(a),
  ]);
  const conNota = a.consultas.filter((c) => c.appointment_id && c.estado === 'completada');
  const notas = await Promise.all(conNota.map((c) => notaVigente(c.appointment_id)));
  const canc = ok(await db.from('tele_orders').select('*').in('consult_id', ids).eq('estado', 'cancelado').not('sale_id', 'is', null)) as J[];
  const enCurso = new Set(a.consultas.filter((c) => c.estado === 'aceptada').map((c) => c.id)); // those offers live in the call
  const pagados = (peds || []).filter((o) => o.estado === 'pagado');
  const nom = (sl: string) => (ofs || []).find((o) => o.slug === sl)?.nombre || '';
  return {
    consultas: a.consultas.map((c) => ({ id: c.id, estado: c.estado, oferta: nom(c.oferta), por_confirmar: c.estado === 'agendada' && c.por_confirmar, fecha: c.programada || c.aceptada_at || c.created_at, medico: (meds as J[]).find((m) => m.id === c.doctor_id)?.nombre || null })),
    recetas: rxs.map((r) => ({ id: r.id, consulta: a.consultas.find((c) => c.appointment_id === r.appointment_id)?.id || null, folio: r.prescription_number, fecha: r.prescription_date, medico: r.doctor_name, vence: vigencia(r), vigente: rxValida(r), medicamentos: (r.medications || []).map((m: J) => m.medication) })),
    pedidos: await Promise.all([...(peds || []).filter((o) => !(ofrecido(o) && enCurso.has(o.consult_id))), ...canc].map((o) => verPedido(o, s))),
    planes: conNota.map((c, i) => ({ consulta: c.id, fecha: notas[i]?.created_at, medico: notas[i]?.author_name, alimentacion: notas[i]?.plan_alimentacion, ejercicio: notas[i]?.plan_ejercicio })).filter((x) => x.alimentacion || x.ejercicio),
    suscripciones: (subs || []).map((x) => ({ id: x.id, nombre: (x as J).tele_packages?.nombre, precio: Number(x.precio), dias: x.dias, estado: x.estado, proximo_cobro: x.proximo_cobro, con_receta: !!x.prescription_id, vence: x.vence })),
    videos: await videosPara([...new Set(a.consultas.filter((c) => c.estado === 'completada' || pagados.some((o) => o.consult_id === c.id)).map((c) => c.oferta).concat(pagados.map((o) => o.oferta)))], pagados.map((o) => o.package_id).filter(Boolean)),
    mensajes: mens, medicos: meds, soporte_email: s.soporte_email, verificado: a.verificado,
  };
};

export const paciente = async (accion: string, req: Request, b: J): Promise<J | null> => {
  switch (accion) {
    case 'config': return await config();
    case 'baja': return await darBaja(String(b.b || ''));
    case 'inicio': return await inicio();
    case 'evento': return await evento(req, b);
    case 'reservar': return await reservar(req, b);
    case 'lead': return await lead(req, b);
    case 'msj_toque': return BOTS.test(req.headers.get('user-agent') || '') ? { ok: true } : await msjSitio(b, b.olvida === true ? 'olvida' : 'toque');
    case 'fila_entrar': return await filaEntrar(req, b);
    case 'fila_estado': return await filaEstado(b);
    case 'fila_nombre': return await filaNombre(b);
    case 'fila_salir': return await filaSalir(b);
    case 'pasar': return await pasar(req, b);
    case 'iniciar': return await iniciar(req, b);
    case 'vincular': {
      const u = await usuario(req); exige(u, 'Entra a tu cuenta primero.', 401);
      const a = await alcance(req, { t: b.t }); exige(a.verificado, 'Abre el enlace que llegó a tu correo.', 403);
      ok(await db.from('tele_account_links').upsert({ profile_id: u.id, customer_id: a.actual.customer_id }).select('profile_id'));
      return { ok: true };
    }
  }
  if (!['estado', 'datos_vistos', 'aceptar_cita', 'ver_medico', 'horarios', 'agendar', 'cancelar', 'video', 'pagar', 'pago_listo', 'rechazar', 'direccion', 'devolucion', 'cancelar_renovacion', 'factura', 'receta', 'receta_correo', 'carrito', 'carrito_pedir', 'portal', 'mensaje', 'mensajes'].includes(accion)) return null;
  const a = await alcance(req, b);
  if (accion === 'portal') return await portal(a);
  if (accion === 'estado') return await estado(a);
  exige(a.actual, 'No encontramos tu consulta.', 404);
  const c = a.actual;
  switch (accion) {
    case 'aceptar_cita': return await aceptarCita(req, c, b);
    case 'ver_medico': return await verMedico(a);
    case 'horarios': return await horarios(c);
    case 'agendar': return await agendar(c, b);
    case 'cancelar': return await cancelar(c);
    case 'datos_vistos': await db.from('tele_consults').update({ datos_vistos_at: new Date().toISOString() }).eq('id', c.id).is('datos_vistos_at', null); return { ok: true };
    case 'video': return await video(c);
    case 'pagar': { const o = await pedidoDe(a, b.pedido); exige(!a.consultas.find((y) => y.id === o.consult_id)?.menor_at, 'Para continuar necesitamos hablar con la madre, el padre o tutor. La farmacia te va a llamar.', 409, 'MENOR'); await limite('tele-pagar', o.id, 25, 60); return await prepararPago(o, b, correoDe(a, o.consult_id), ipDe(req)); }
    case 'pago_listo': {
      const o = await pedidoDe(a, b.pedido);
      if (o.estado === 'por_pagar' && o.stripe_payment_intent) await finalizarPago(o, await stripe('GET', 'payment_intents/' + o.stripe_payment_intent));
      return { pedido: await verPedido(await pedidoDe(a, o.id), await ajustes()) };
    }
    case 'rechazar': { const o = await pedidoDe(a, b.pedido); await db.from('tele_orders').update({ estado: 'rechazado', rechazado_at: new Date().toISOString() }).eq('id', o.id).in('estado', ['recomendado', 'por_pagar']); return { ok: true }; }
    case 'direccion': { const o = await pedidoDe(a, b.pedido); return await direccion(o, b); }
    case 'devolucion': { const o = await pedidoDe(a, b.pedido); exige(!esServicio(o) || (await verPedido(o, await ajustes())).puede_reembolso, 'Ya pasaron los días para pedir la devolución desde aquí. Escríbenos y te ayudamos.', 409); await reembolsar(o, a.usuario?.id || null); return { ok: true }; }
    case 'cancelar_renovacion': {
      const { data: x } = await db.from('tele_subscriptions').select('*').eq('id', uuid(b.suscripcion)).maybeSingle();
      exige(x && a.consultas.some((y) => y.id === x.consult_id), 'No encontramos esa renovación', 404); await cancelarSuscripcion(x); return { ok: true };
    }
    case 'factura': {
      const o = await pedidoDe(a, b.pedido); exige(o.estado === 'pagado', 'Solo podemos facturar pedidos pagados.', 409);
      const f = { rfc: txt(b.rfc, 13).toUpperCase().replace(/[\s-]/g, ''), razon_social: txt(b.razon_social, 200).toUpperCase(), regimen: txt(b.regimen, 3), cp_fiscal: txt(b.cp_fiscal, 5), uso_cfdi: txt(b.uso_cfdi, 4).toUpperCase(), email: correoValido(b.email) };
      exige(/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(f.rfc), 'Revisa tu RFC'); exige(f.razon_social && /^\d{3}$/.test(f.regimen) && /^\d{5}$/.test(f.cp_fiscal) && /^[A-Z]{1,2}\d{2}$/.test(f.uso_cfdi), 'Completa tus datos fiscales');
      const { data: ya } = await db.from('tele_invoices').select('estado').eq('order_id', o.id).maybeSingle(); exige(!ya, 'Ya pediste la factura de este pedido.', 409);
      ok(await db.from('tele_invoices').insert({ org_id: o.org_id, order_id: o.id, ...f }).select('id').single());
      const s = await ajustes();
      await correo(await correosAdmin(s), `Solicitud de factura del pedido T-${o.folio}`, { titulo: 'Un paciente pidió factura', parrafos: [`Pedido T-${o.folio}. Los datos fiscales están en el panel.`], boton: ['Abrir Telesalud', 'https://app.apolofarmacia.com.mx/admin/telesalud'], pie: 'Aviso interno.' });
      return { ok: true };
    }
    case 'receta': {
      const { data: rx } = await db.from('prescriptions').select('*').eq('id', uuid(b.receta)).maybeSingle();
      const cx = rx && a.consultas.find((y) => y.appointment_id && y.appointment_id === rx.appointment_id);
      exige(cx && rx.signature, 'No encontramos esa receta', 404);
      const { data: cli } = await db.from('customers').select('full_name,date_of_birth,sexo,height,weight,curp').eq('id', cx.customer_id).single();
      // same text as buildRecetaQrText (src/lib/cda.js)
      const qr = await QRCode.toString(`https://app.apolofarmacia.com.mx/verifica/?f=${encodeURIComponent(rx.prescription_number || '')}&s=${encodeURIComponent(rx.signature.slice(0, 32))}`, { type: 'svg', margin: 0, color: { dark: '#1E2A8A' } });
      return { receta: rx, paciente: cli, qr };
    }
    case 'receta_correo': {
      const cx = a.consultas.find((y) => y.id === (b.consulta || c.id))!; exige(cx.email, 'Primero completa tus datos: ahí nos dejas tu correo.', 409, 'DATOS');
      exige(cx.appointment_id && (await recetasDe([cx.appointment_id])).length, 'Tu médico todavía no firma la receta.', 409);
      await limite('tele-receta-correo', cx.id, 4, 60); exige(await correoVisita(cx.id, true), 'No pudimos enviar el correo. Intenta de nuevo.', 502); return { ok: true, email: cx.email };
    }
    case 'carrito': { const k = await carrito(a, b.receta); return { items: k.items, fuera: k.fuera, envio: k.envio, gratis_desde: k.gratis_desde }; }
    case 'carrito_pedir': return await carritoPedir(a, b);
    case 'mensajes': {
      const m = await mensajesDe(a);
      if (b.leidos && m.length) await db.from('tele_messages').update({ leido_at: new Date().toISOString() }).in('id', m.filter((x) => x.de !== 'paciente' && !x.leido_at && (!b.hilo || x.hilo === b.hilo)).map((x) => x.id));
      return { mensajes: m };
    }
    case 'mensaje': {
      const texto = String(b.texto || '').trim().slice(0, 2000); exige(texto, 'Escribe tu mensaje');
      const medico = b.hilo === 'medico' ? uuid(b.medico || c.doctor_id) : null;
      const cx = medico ? a.consultas.find((y) => y.doctor_id === medico && ['aceptada', 'completada', 'agendada'].includes(y.estado)) : c;
      exige(cx, 'Podrás escribirle a tu médico después de tu primera consulta.', 403);
      await limite('tele-mensaje', cx.customer_id, 30, 60);
      return { mensaje: ok(await db.from('tele_messages').insert({ org_id: cx.org_id, customer_id: cx.customer_id, hilo: medico ? 'medico' : 'soporte', doctor_id: medico, de: 'paciente', autor_id: a.usuario?.id || null, texto }).select('id,customer_id,hilo,doctor_id,de,texto,created_at,leido_at').single()) };
    }
  }
  return null;
};
export { correoPago };
