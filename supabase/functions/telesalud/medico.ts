// Doctor side: invitation sign-up, online status, alerts, call, packages.
import { ajustes, correo, correosAdmin, correoValido, conRol, db, edad, enLlamada, exige, Falla, hacerToken, hoyMx, ipDe, J, limite, lunesDe, ok, pase, sala, sha256, stripe, telValido, txt, uuid, Usuario, whatsappListo } from './lib.ts';
import { articulosPaquete, conPlanes, correoVisita, envioPara, faltaEnReceta, finalizarPago, planesDe, problemaPaquete, recetasDe, rxValida, vigencia } from './pedidos.ts';
import { leadsMedico } from './leads.ts';
import { anularPendiente, avisarSeguimiento, esMenor, filaTomar, filaViva } from './paciente.ts';

const DIAS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const horarioValido = (h: J): J => {
  const r: J = {};
  for (const d of DIAS) {
    const v = (Array.isArray(h?.[d]) ? h[d] : []) as string[][];
    r[d] = v.filter((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x?.[0]) && /^([01]\d|2[0-3]):[0-5]\d$/.test(x?.[1]) && x[0] < x[1]).slice(0, 4).map((x) => [x[0], x[1]]);
  }
  return r;
};
// Official CLABE check digit (weights 3-7-1).
export const clabeValida = (v: unknown) => {
  const c = String(v ?? '').replace(/\s/g, '');
  exige(/^\d{18}$/.test(c), 'La CLABE debe tener 18 dígitos');
  const s = [...c.slice(0, 17)].reduce((t, d, i) => t + (Number(d) * [3, 7, 1][i % 3]) % 10, 0);
  exige((10 - (s % 10)) % 10 === Number(c[17]), 'Revisa tu CLABE: algún dígito no coincide');
  return c;
};
const invitacion = async (token: unknown) => {
  const { data: i } = await db.from('tele_invites').select('*').eq('token_hash', await sha256(txt(token, 100))).maybeSingle();
  exige(i && !i.revoked_at && !i.used_at && Date.parse(i.expires_at) > Date.now(), 'Esta invitación ya no es válida. Pide una nueva a la farmacia.', 410);
  return i as J;
};
const registro = async (req: Request, b: J) => {
  await limite('tele-registro', ipDe(req), 10, 60);
  const i = await invitacion(b.invitacion); const s = await ajustes();
  const nombre = txt(b.nombre, 120), email = correoValido(b.email), cedula = String(b.cedula || '').replace(/\D/g, ''), telefono = telValido(b.telefono);
  exige(nombre.split(' ').length >= 2, 'Escribe tu nombre completo');
  exige(/^\d{7,8}$/.test(cedula), 'La cédula profesional debe tener 7 u 8 dígitos');
  exige(typeof b.password === 'string' && b.password.length >= 10 && /[A-Za-z]/.test(b.password) && /\d/.test(b.password), 'La contraseña debe tener al menos 10 caracteres, con letras y números');
  exige(txt(b.escuela, 160), 'Escribe la institución que expidió tu título');
  const clabe = clabeValida(b.clabe), titular = txt(b.titular, 120); exige(titular, 'Escribe el titular de la cuenta');
  const horario = horarioValido(b.horario); exige(Object.values(horario).some((v) => (v as unknown[]).length), 'Agrega al menos un horario');
  exige(b.acepta === true, 'Acepta los términos para continuar');
  // Claim the invitation first so it cannot be used twice at the same time.
  exige((await db.from('tele_invites').update({ used_at: new Date().toISOString() }).eq('id', i.id).is('used_at', null).select('id').maybeSingle()).data, 'Esta invitación ya se usó.', 410);
  let uid = '';
  try {
    const { data, error } = await db.auth.admin.createUser({ email, password: b.password, email_confirm: true, user_metadata: { full_name: nombre } });
    if (error) throw new Falla(/already|exist|registered/i.test(error.message) ? 'Ese correo ya tiene una cuenta. Usa otro o pide a la farmacia que active la tuya.' : 'No pudimos crear tu cuenta. Revisa tus datos.', 409);
    uid = data.user.id;
    ok(await db.from('profiles').update({ role: 'doctor', full_name: nombre, email, phone: telefono, org_id: s.org_id }).eq('id', uid).select('id').single());
    await db.from('customers').delete().eq('profile_id', uid); // row the sign-up trigger makes for customers
    // is_active stays false: in-store screens never assign walk-ins to them
    ok(await db.from('doctor_profiles').insert({ profile_id: uid, license_number: cedula, specialty: txt(b.especialidad, 80) || 'Medicina general', escuela: txt(b.escuela, 160), phone: telefono, availability: horario, is_active: false }).select('id').single());
    ok(await db.from('tele_doctors').insert({ profile_id: uid, org_id: s.org_id, estado: 'pendiente', solo_tele: true, telefono, alerta_whatsapp: b.alerta_whatsapp === true, terminos_aceptados_at: new Date().toISOString() }).select('profile_id').single());
    ok(await db.from('tele_doctor_bank').insert({ profile_id: uid, clabe, banco: txt(b.banco, 60) || null, titular }).select('profile_id').single());
    await db.from('tele_invites').update({ used_by: uid }).eq('id', i.id);
  } catch (e) {
    if (uid) {
      for (const t of ['tele_doctor_bank', 'tele_doctors', 'doctor_profiles']) await db.from(t).delete().eq('profile_id', uid);
      await db.from('customers').delete().eq('profile_id', uid); await db.from('profiles').delete().eq('id', uid); await db.auth.admin.deleteUser(uid);
    }
    await db.from('tele_invites').update({ used_at: null }).eq('id', i.id);
    throw e;
  }
  await correo(await correosAdmin(s), 'Nuevo médico por aprobar', { titulo: 'Un médico terminó su registro', parrafos: [`${nombre}, cédula ${cedula}. Verifica la cédula en el Registro Nacional de Profesionistas y apruébale en el panel.`], boton: ['Revisar médico', 'https://app.apolofarmacia.com.mx/admin/telesalud'], pie: 'Aviso interno.' });
  return { ok: true, email };
};

const mio = async (u: Usuario) => (await db.from('tele_doctors').select('*').eq('profile_id', u.id).maybeSingle()).data as J | null;
const consultaMia = async (u: Usuario, id: unknown) => {
  const { data: c } = await db.from('tele_consults').select('*').eq('id', uuid(id)).eq('doctor_id', u.id).maybeSingle();
  exige(c, 'Esta consulta no está asignada a ti.', 403); return c as J;
};
const motivosDe = (c: J): string[] => [c.oferta, ...(c.adicionales || [])];
// Through the queue nobody asked for the reason: the doctor finds out in the call, so every reason is open.
const motivosPaquetes = async (c: J): Promise<string[]> => !c.datos_despues ? motivosDe(c) : [...new Set([c.oferta, ...(ok(await db.from('tele_offers').select('slug').eq('activo', true).order('orden')) as J[]).map((o) => o.slug as string)])];
// Plans the patient is owed or was offered: this visit's package, or one paid in the last 45 days (monthly visit).
const planesPaquete = async (c: J) => {
  const { data } = await db.from('tele_orders').select('estado,consult_id,tele_packages(incluye)').eq('customer_id', c.customer_id).in('tipo', ['paquete', 'renovacion']).in('estado', ['recomendado', 'por_pagar', 'pagado']).gte('created_at', new Date(Date.now() - 45 * 864e5).toISOString());
  const l = ((data || []) as J[]).filter((o) => o.consult_id === c.id || o.estado === 'pagado').map((o) => ({ ...planesDe(o.tele_packages?.incluye), pagado: o.estado === 'pagado' }));
  return { alimentacion: l.some((x) => x.alimentacion), ejercicio: l.some((x) => x.ejercicio), pagado: l.some((x) => x.pagado && (x.alimentacion || x.ejercicio)) };
};
const edadDe = (c: J, cli: J) => cli.date_of_birth ? edad(cli.date_of_birth) : c.edad_referida ?? null;
// Age and sex asked by the doctor in the call, while the patient's own data is missing.
const datosBasicos = async (u: Usuario, b: J) => {
  let c: J | null = null;
  if (b.cita) { c = (await db.from('tele_consults').select('*').eq('appointment_id', uuid(b.cita)).eq('doctor_id', u.id).maybeSingle()).data; exige(c, 'Esta consulta no está asignada a ti.', 403); } else c = await consultaMia(u, b.consulta);
  const cli = ok(await db.from('customers').select('date_of_birth,sexo').eq('id', c!.customer_id).single()) as J;
  if (!c!.datos_pendientes) return { edad: edadDe(c!, cli), sexo: cli.sexo }; // the patient completed them meanwhile: theirs stay
  const n = Number(b.edad); exige(Number.isInteger(n) && n >= 0 && n <= 120, 'Revisa la edad'); exige(['M', 'H', 'O'].includes(b.sexo), 'Elige el sexo');
  if (n < 18) { await esMenor(c!); throw new Falla('Es menor de 18 años y esta entrada es solo para adultos. No emitas receta. Pide que su madre, padre o tutor pida otra consulta y toque «El paciente tiene menos de 18 años».', 409, 'MENOR'); }
  ok(await db.from('tele_consults').update({ edad_referida: n, menor_at: null }).eq('id', c!.id).select('id')); ok(await db.from('customers').update({ sexo: b.sexo }).eq('id', c!.customer_id).is('date_of_birth', null).select('id'));
  return { edad: n, sexo: b.sexo };
};
// Everything the doctor needs before opening a visit, for many visits in few queries.
const resumenes = async (cs: J[]): Promise<J[]> => {
  if (!cs.length) return [];
  const ids = [...new Set(cs.map((c) => c.customer_id))];
  const [clis, ofs, notas, citas] = await Promise.all([
    db.from('customers').select('id,full_name,date_of_birth,sexo,guardian_name,guardian_relationship').in('id', ids), db.from('tele_offers').select('slug,nombre,orden').order('orden'),
    db.from('consulta_notes').select('customer_id,appointment_id').in('customer_id', ids).order('created_at', { ascending: false }).limit(1000), db.from('appointments').select('id,customer_id').in('customer_id', ids).eq('status', 'completed').order('appointment_date', { ascending: false }).limit(1000)]);
  const of = ok(ofs) as J[]; const antes = [...(ok(notas) as J[]).map((n) => [n.customer_id, n.appointment_id]), ...(ok(citas) as J[]).map((a) => [a.customer_id, a.id])];
  return cs.map((c) => { const cli = (ok(clis) as J[]).find((x) => x.id === c.customer_id)!;
    return { id: c.id, estado: c.estado, oferta: c.respuestas?.sin_motivo ? 'Motivo sin indicar' : of.find((o) => o.slug === c.oferta)?.nombre, adicionales: of.filter((o) => o.slug !== c.oferta && (c.adicionales || []).includes(o.slug)).map((o) => o.nombre), cita: c.appointment_id,
      paciente: { id: cli.id, nombre: cli.full_name, edad: edadDe(c, cli), sexo: cli.sexo }, regresa: antes.some(([p, a]) => p === c.customer_id && a !== c.appointment_id), seguimiento: !!c.seguimiento_de,
      tutor: c.es_menor ? `${cli.guardian_name} (${cli.guardian_relationship})` : null, ubicacion: c.ubicacion, motivo: c.motivo, datos_pendientes: c.datos_pendientes, rapida: c.datos_despues, menor: !!c.menor_at, sin_correo: !c.email,
      programada: c.programada, en_cola_desde: c.en_cola_desde, aceptada_at: c.aceptada_at, paciente_conectado: !!c.paciente_visto_at && Date.now() - Date.parse(c.paciente_visto_at) < 45000, transcripcion: c.consentimiento_transcripcion }; });
};
const resumen = async (c: J) => (await resumenes([c]))[0];
// Loaded once per visit (not in the 3 s refresh): contact data, record basics, consents and earlier visits.
const ficha = async (u: Usuario, b: J) => {
  let c: J | null = null;
  if (b.cita) { c = (await db.from('tele_consults').select('*').eq('appointment_id', uuid(b.cita)).eq('doctor_id', u.id).maybeSingle()).data as J | null; exige(c, 'Esta consulta no está asignada a ti.', 403); }
  else c = await consultaMia(u, b.consulta);
  const [r, cli, notas, rxs, cons, lead, seg] = await Promise.all([resumen(c!),
    db.from('customers').select('date_of_birth,height,weight,medical_history').eq('id', c!.customer_id).single(),
    db.from('consulta_notes').select('id,replaces_id,appointment_id,created_at,author_name,diagnostico,plan,plan_alimentacion,plan_ejercicio,vitals,modality').eq('customer_id', c!.customer_id).order('created_at', { ascending: false }).limit(60),
    db.from('prescriptions').select('height_cm,weight_kg,created_at').eq('customer_id', c!.customer_id).order('created_at', { ascending: false }).limit(20),
    db.from('consent_documents').select('type,title,signed_at,status').eq('customer_id', c!.customer_id).in('status', ['signed', 'revoked']).order('signed_at', { ascending: false }),
    c!.lead_id ? db.from('tele_leads').select('origen').eq('id', c!.lead_id).maybeSingle() : { data: null, error: null }, seguimientoDe(c!.id)]);
  const planes = await planesPaquete(c!);
  const p = ok(cli) as J; const n = ok(notas) as J[]; const viejas = new Set(n.map((x) => x.replaces_id).filter(Boolean)); const vistos = new Set<string>();
  // Latest recorded value wins: note, then the patient's record, then a receta.
  const medida = (nota: string, propio: string, rx: string) => { const x = n.find((y) => Number(y.vitals?.[nota]) > 0); if (x) return { valor: Number(x.vitals[nota]), fecha: x.created_at };
    if (Number(p[propio]) > 0) return { valor: Number(p[propio]), fecha: null }; const z = (ok(rxs) as J[]).find((y) => Number(y[rx]) > 0); return z ? { valor: Number(z[rx]), fecha: z.created_at } : null; };
  return { ...r, nacimiento: p.date_of_birth, telefono: c!.telefono, email: c!.email, talla: medida('height_cm', 'height', 'height_cm'), peso: medida('weight_kg', 'weight', 'weight_kg'),
    alergias: Array.isArray(p.medical_history?.alergias) ? p.medical_history.alergias : null, anuncio: lead.data?.origen && Object.keys(lead.data.origen).length ? { campana: lead.data.origen.utm_campaign || null, fuente: lead.data.origen.utm_source || null } : null,
    consentimientos: (ok(cons) as J[]).filter((x) => !vistos.has(x.type) && vistos.add(x.type)).map((x) => ({ tipo: x.type, titulo: x.title, firmado: x.signed_at, vigente: x.status === 'signed' })),
    visitas: n.filter((x) => !viejas.has(x.id) && x.appointment_id !== c!.appointment_id).slice(0, 10).map((x) => ({ id: x.id, fecha: x.created_at, medico: x.author_name, diagnostico: x.diagnostico, plan: x.plan, plan_alimentacion: x.plan_alimentacion, plan_ejercicio: x.plan_ejercicio, video: x.modality === 'video' })),
    cita_seguimiento: seg, planes };
};
const seguimientoDe = async (id: string) => { const { data } = await db.from('tele_consults').select('id,programada,estado').eq('seguimiento_de', id).order('created_at', { ascending: false }).limit(1).maybeSingle(); return data; };
// Books (or moves) the follow-up. The patient is told once the note is saved, or right away when moving it later.
const seguimiento = async (u: Usuario, b: J) => {
  const { data: c } = await db.from('tele_consults').select('id,estado').eq('appointment_id', uuid(b.cita)).eq('doctor_id', u.id).maybeSingle(); exige(c, 'Esta consulta no está asignada a ti.', 403);
  exige(/^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha)) && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.hora)), 'Elige la fecha y la hora del seguimiento');
  const inicio = new Date(`${b.fecha}T${b.hora}:00-06:00`); exige(!Number.isNaN(inicio.getTime()) && new Date(inicio.getTime() - 6 * 36e5).toISOString().slice(0, 10) === b.fecha, 'Revisa la fecha del seguimiento'); // Mexico City has no DST
  const antes = await seguimientoDe(c!.id); const id = crypto.randomUUID();
  const { data, error } = await db.rpc('tele_agendar_seguimiento', { p_consult: c!.id, p_doctor: u.id, p_inicio: inicio.toISOString(), p_id: id, p_token_hash: await sha256(await hacerToken('n', id)) });
  if (error) { const m: J = { MEDICO_OCUPADO: 'Ya tienes una cita a esa hora. Elige otra hora para el seguimiento.', YA_PASO: 'Elige una fecha futura para el seguimiento.', MUY_LEJOS: 'El seguimiento debe ser dentro de un año.', NO_DISPONIBLE: 'Este seguimiento ya no se puede cambiar.' };
    const k = Object.keys(m).find((x) => error.message.includes(x)); if (!k) throw error; throw new Falla(m[k], 409, k); }
  if (c!.estado === 'completada') await avisarSeguimiento(c!.id, antes?.id === data && Date.parse(antes!.programada) !== inicio.getTime() ? 'movida' : 'seguimiento');
  return { id: data, programada: inicio.toISOString() };
};
const estado = async (u: Usuario, b: J) => {
  const d = await mio(u); const s = await ajustes();
  if (!d) return { medico: null };
  if (d.estado === 'aprobado' && d.en_linea && b.latido) await db.from('tele_doctors').update({ last_seen: new Date().toISOString() }).eq('profile_id', u.id);
  const vacio = Promise.resolve({ data: [] as J[] }); const ap = d.estado === 'aprobado';
  const [al, act, ag, nm, pagos, banco, fir, fila] = await Promise.all([
    ap ? db.from('tele_alerts').select('consult_id,tele_consults!inner(*)').eq('doctor_id', u.id).eq('estado', 'sonando').eq('tele_consults.estado', 'espera') : vacio,
    ap ? db.from('tele_consults').select('*').eq('doctor_id', u.id).eq('estado', 'aceptada').order('aceptada_at', { ascending: false }) : vacio,
    ap ? db.from('tele_consults').select('*').eq('doctor_id', u.id).eq('estado', 'agendada').gte('programada', new Date(Date.now() - 36e5).toISOString()).order('programada').limit(100) : vacio,
    db.from('tele_messages').select('id', { count: 'exact', head: true }).eq('doctor_id', u.id).eq('de', 'paciente').is('leido_at', null),
    db.from('tele_payout_items').select('tipo,monto').eq('doctor_id', u.id).is('payout_id', null),
    db.from('tele_doctor_bank').select('clabe,banco,titular').eq('profile_id', u.id).maybeSingle(),
    db.from('doctor_efirma').select('cert_serial').eq('profile_id', u.id).maybeSingle(),
    ap ? filaViva(u.org_id, u.id) : [],
  ]);
  return {
    ahora: new Date().toISOString(), fila, tutorial: { activo: s.tutorial_activo === true, visto: !!d.tutorial_visto_at },
    medico: { estado: d.estado, en_linea: d.en_linea, solo_tele: d.solo_tele, telefono: d.telefono, alerta_whatsapp: d.alerta_whatsapp, whatsapp_listo: whatsappListo(s),
      pago_consulta: Number(d.pago_consulta ?? s.pago_consulta), comision_pct: s.comisiones_habilitadas ? Number(d.comision_pct ?? s.comision_pct) : 0, efirma: !!fir.data?.cert_serial,
      banco: banco.data ? { banco: banco.data.banco, titular: banco.data.titular, clabe: '•••• ' + banco.data.clabe.slice(-4) } : null },
    alertas: await Promise.all(((al.data || []) as J[]).map(async (x) => { const r = await resumen(x.tele_consults); return { ...r, paciente: { nombre: r.paciente.nombre.split(' ')[0], edad: r.paciente.edad } }; })),
    activas: await resumenes((act.data || []) as J[]), agenda: await resumenes((ag.data || []) as J[]),
    mensajes_nuevos: nm.count || 0, por_cobrar: ((pagos.data || []) as J[]).reduce((t, x) => t + Number(x.monto), 0),
  };
};
const aceptar = async (u: Usuario, id: string) => {
  const { data: cita, error } = await db.rpc('tele_aceptar', { p_consult: id, p_doctor: u.id });
  if (error) {
    const m: J = { YA_TOMADA: 'Otro médico ya tomó esta consulta.', MEDICO_OCUPADO: 'Termina tu consulta actual antes de tomar otra.', NO_ASIGNADO: 'Este paciente ya tiene médico asignado.', MEDICO_NO_APROBADO: 'Tu cuenta todavía no está aprobada.' };
    const k = Object.keys(m).find((x) => error.message.includes(x)); if (!k) throw error; throw new Falla(m[k], 409, k);
  }
  const c = await consultaMia(u, id); const r = await resumen(c);
  await sala(c);
  const notas = [`Telesalud. Motivo principal: ${r.oferta}`, r.adicionales.length ? `También le interesa: ${r.adicionales.join(', ')}` : '', r.motivo ? `En sus palabras: ${r.motivo}` : '', r.ubicacion ? `Ubicación referida: ${r.ubicacion}` : '', r.tutor ? `Tutor presente: ${r.tutor}` : ''].filter(Boolean).join('\n');
  await db.from('appointments').update({ notes: notas }).eq('id', cita).is('notes', null);
  return { consulta: r };
};

const llamada = async (c: J) => {
  const { data: peds } = await db.from('tele_orders').select('*,tele_packages(incluye)').eq('consult_id', c.id).neq('tipo', 'renovacion').order('created_at', { ascending: false });
  for (const o of peds || []) if (o.estado === 'por_pagar' && o.stripe_payment_intent) { // real-time paid/pending
    const pi = await stripe('GET', 'payment_intents/' + o.stripe_payment_intent).catch(() => null);
    if (pi?.status === 'succeeded') { await finalizarPago(o, pi); o.estado = 'pagado'; }
  }
  const rxs = c.appointment_id ? await recetasDe([c.appointment_id]) : [];
  return { consulta: { ...(await resumen(c)), en_llamada: await enLlamada(c) }, recetas: rxs.map((r) => ({ id: r.id, folio: r.prescription_number, vence: vigencia(r), medicamentos: (r.medications || []).map((m: J) => m.medication) })),
    pedidos: (peds || []).map((o) => ({ id: o.id, tipo: o.tipo, package_id: o.package_id, nombre: o.nombre, total: Number(o.total), estado: o.estado, con_planes: o.tipo === 'paquete' && conPlanes(o.tele_packages?.incluye) })), planes: await planesPaquete(c) };
};
const paquetes = async (c: J) => {
  const mot = await motivosPaquetes(c);
  const [ps, lab, rxs] = await Promise.all([
    db.from('tele_packages').select('*').in('oferta', mot).order('nivel'),
    db.from('inventory').select('id,name,price,department').eq('org_id', c.org_id).ilike('department', 'LABORATORIO%').gt('price', 0).order('name'),
    c.appointment_id ? recetasDe([c.appointment_id]) : []]);
  const rx = rxs.find((r) => rxValida(r)) || null;
  const { data: ofs } = await db.from('tele_offers').select('slug,nombre').in('slug', mot);
  const orden = (p: J) => mot.indexOf(p.oferta) * 10 + p.nivel;
  return {
    motivos: mot.filter((x, i, l) => l.indexOf(x) === i).map((x) => ({ slug: x, nombre: ofs?.find((o) => o.slug === x)?.nombre || x })), // main reason first
    paquetes: await Promise.all((ok(ps) as J[]).sort((a, z) => orden(a) - orden(z)).map(async (p) => { const it = await articulosPaquete(p.id); const activo = p.estado === 'activo'; const prob = activo ? problemaPaquete(p, it) || faltaEnReceta(it, rx) || (p.requiere_receta && !rx ? 'Primero genera y firma la receta de esta consulta' : null) : p.bloqueo || 'La farmacia todavía no activa este paquete.';
      return { id: p.id, activo, motivo: p.oferta, oferta: ofs?.find((o) => o.slug === p.oferta)?.nombre, nivel: p.nivel, nombre: p.nombre, descripcion: p.descripcion, incluye: p.incluye, precio: p.precio === null ? null : Number(p.precio), requiere_receta: p.requiere_receta, confirmar: p.confirmar_suplementos, problema: prob,
        receta_pide: it.filter((i) => i.es_receta).map((i) => ({ principio: i.principio, producto: i.inventory.name, cantidad: i.cantidad })) }; })),
    laboratorios: (ok(lab) as J[]).map((x) => ({ id: x.id, nombre: x.name, precio: Number(x.price) })),
  };
};
const limpiar = async (c: J, tipo: string[]) => {
  const { data } = await db.from('tele_orders').select('*').eq('consult_id', c.id).in('tipo', tipo).in('estado', ['recomendado', 'por_pagar', 'rechazado']);
  for (const o of data || []) await anularPendiente(o);
};
// Recommendations appear on the patient's screen over the video, so the call must be in progress.
const exigeLlamada = async (c: J) => {
  const v = await enLlamada(c);
  exige(v !== null, 'No pudimos confirmar la videollamada. Intenta de nuevo en unos segundos.', 503, 'SIN_LLAMADA');
  exige(v, 'Espera a que el paciente esté contigo en la videollamada para enviarle una recomendación.', 409, 'SIN_LLAMADA');
};
const recomendar = async (u: Usuario, b: J) => {
  const c = await consultaMia(u, b.consulta); const s = await ajustes();
  exige(c.estado === 'aceptada', 'Solo puedes recomendar durante la consulta.', 409); await exigeLlamada(c);
  exige(!c.menor_at, 'El paciente es menor de edad y no hay un tutor registrado.', 409);
  const p = ok(await db.from('tele_packages').select('*').eq('id', uuid(b.paquete)).in('oferta', await motivosPaquetes(c)).single()) as J;
  const it = await articulosPaquete(p.id); const rx = (await recetasDe([c.appointment_id])).find((r) => r.doctor_id === u.id && rxValida(r)) || null;
  const prob = problemaPaquete(p, it) || faltaEnReceta(it, rx) || (p.requiere_receta && !rx ? 'Primero genera y firma la receta de esta consulta' : null);
  exige(!prob, prob || '', 409);
  exige(!(await db.from('tele_orders').select('id').eq('consult_id', c.id).eq('tipo', 'paquete').eq('estado', 'pagado').limit(1).maybeSingle()).data, 'El paciente ya pagó un paquete en esta consulta.', 409);
  exige(!p.confirmar_suplementos || b.confirmo === true, 'Confirma que los suplementos son adecuados para este paciente.', 409);
  const rxId = p.requiere_receta ? rx!.id : null; // a package without medicine never depends on a receta
  // Clicking the same package twice must not replace what the patient is paying.
  const { data: igual } = await db.from('tele_orders').select('id').eq('consult_id', c.id).eq('package_id', p.id).filter('prescription_id', rxId ? 'eq' : 'is', rxId || 'null').eq('subtotal', Number(p.precio)).in('estado', ['recomendado', 'por_pagar']).limit(1).maybeSingle();
  if (igual) return { pedido: igual.id };
  await limpiar(c, ['paquete', 'receta']);
  const sub = Number(p.precio), envio = it.length ? envioPara(s, sub) : 0;
  // Line prices: list price, scaled down only if the list total exceeds the package price.
  const lista = it.reduce((t, i) => t + Number(i.inventory.price) * i.cantidad, 0); const f = lista > sub ? sub / lista : 1;
  const o = ok(await db.from('tele_orders').insert({ org_id: c.org_id, consult_id: c.id, customer_id: c.customer_id, doctor_id: u.id, oferta: p.oferta, tipo: 'paquete', package_id: p.id, prescription_id: rxId, suplementos_confirmados_at: p.confirmar_suplementos ? new Date().toISOString() : null, nombre: p.nombre,
    renglones: it.map((i) => ({ inventory_id: i.inventory_id, name: i.inventory.name, cantidad: i.cantidad, precio: Math.floor(Number(i.inventory.price) * f * 100) / 100, receta: i.es_receta })), subtotal: sub, envio, total: sub + envio }).select('id').single()) as J;
  return { pedido: o.id };
};
const recomendarLab = async (u: Usuario, b: J) => {
  const c = await consultaMia(u, b.consulta); exige(c.estado === 'aceptada', 'Solo puedes pedir estudios durante la consulta.', 409); await exigeLlamada(c);
  const ids = [...new Set((b.estudios || []).map(uuid))].slice(0, 12); exige(ids.length, 'Elige al menos un estudio');
  const inv = ok(await db.from('inventory').select('id,name,price').in('id', ids).ilike('department', 'LABORATORIO%').gt('price', 0)) as J[]; exige(inv.length === ids.length, 'Algún estudio ya no está disponible');
  await limpiar(c, ['laboratorio']); const sub = inv.reduce((t, x) => t + Number(x.price), 0);
  const o = ok(await db.from('tele_orders').insert({ org_id: c.org_id, consult_id: c.id, customer_id: c.customer_id, doctor_id: u.id, oferta: c.oferta, tipo: 'laboratorio', nombre: 'Estudios de laboratorio',
    renglones: inv.map((x) => ({ inventory_id: x.id, name: x.name, cantidad: 1, precio: Number(x.price), receta: false })), subtotal: sub, envio: 0, total: sub }).select('id').single()) as J;
  return { pedido: o.id };
};

const mensajes = async (u: Usuario, b: J) => {
  if (b.paciente) {
    const cid = uuid(b.paciente);
    exige((await db.from('tele_consults').select('id').eq('doctor_id', u.id).eq('customer_id', cid).limit(1).maybeSingle()).data, 'Este paciente no está asignado a ti.', 403);
    if (b.texto) { ok(await db.from('tele_messages').insert({ org_id: u.org_id, customer_id: cid, hilo: 'medico', doctor_id: u.id, de: 'medico', autor_id: u.id, texto: String(b.texto).trim().slice(0, 2000) }).select('id').single()); }
    await db.from('tele_messages').update({ leido_at: new Date().toISOString() }).eq('doctor_id', u.id).eq('customer_id', cid).eq('de', 'paciente').is('leido_at', null);
    return { mensajes: ok(await db.from('tele_messages').select('id,de,texto,created_at').eq('doctor_id', u.id).eq('customer_id', cid).order('created_at').limit(500)) };
  }
  const { data: cs } = await db.from('tele_consults').select('customer_id, customers(full_name)').eq('doctor_id', u.id).in('estado', ['aceptada', 'completada', 'agendada']).order('created_at', { ascending: false }).limit(500);
  const { data: ms } = await db.from('tele_messages').select('customer_id,de,texto,created_at,leido_at').eq('doctor_id', u.id).order('created_at', { ascending: false }).limit(1000);
  const m = new Map<string, J>();
  for (const c of (cs || []) as J[]) if (!m.has(c.customer_id)) { const x = (ms || []).filter((y) => y.customer_id === c.customer_id);
    m.set(c.customer_id, { id: c.customer_id, nombre: c.customers?.full_name, ultimo: x[0]?.texto || null, fecha: x[0]?.created_at || null, nuevos: x.filter((y) => y.de === 'paciente' && !y.leido_at).length }); }
  return { hilos: [...m.values()].sort((a, z) => String(z.fecha || '').localeCompare(String(a.fecha || ''))) };
};

export const medico = async (accion: string, req: Request, b: J): Promise<J | null> => {
  if (accion === 'dr_invitacion') { const i = await invitacion(b.invitacion); return { nombre: i.nombre, email: i.email }; }
  if (accion === 'dr_registro') return await registro(req, b);
  if (!accion.startsWith('dr_')) return null;
  const u = await conRol(req, ['doctor']);
  if (accion === 'dr_estado') return await estado(u, b);
  const d = await mio(u); exige(d, 'Tu cuenta no está activada en telesalud.', 403);
  if (accion === 'dr_tutorial_visto') { ok(await db.from('tele_doctors').update({ tutorial_visto_at: new Date().toISOString() }).eq('profile_id', u.id).select('profile_id').single()); return { ok: true }; }
  if (accion === 'dr_perfil') {
    const c: J = {}; if (b.telefono !== undefined) c.telefono = telValido(b.telefono); if (typeof b.alerta_whatsapp === 'boolean') c.alerta_whatsapp = b.alerta_whatsapp;
    if (Object.keys(c).length) ok(await db.from('tele_doctors').update(c).eq('profile_id', u.id).select('profile_id').single());
    if (b.clabe) { ok(await db.from('tele_doctor_bank').upsert({ profile_id: u.id, clabe: clabeValida(b.clabe), banco: txt(b.banco, 60) || null, titular: txt(b.titular, 120) || u.full_name, updated_at: new Date().toISOString() }).select('profile_id').single()); }
    return { ok: true };
  }
  exige(d.estado === 'aprobado', 'Tu cuenta todavía no está aprobada para ver pacientes.', 403);
  if (accion.startsWith('dr_lead')) return await leadsMedico(accion, u, b);
  switch (accion) {
    case 'dr_linea': ok(await db.from('tele_doctors').update({ en_linea: b.en_linea === true, last_seen: new Date().toISOString() }).eq('profile_id', u.id).select('profile_id').single()); return { en_linea: b.en_linea === true };
    case 'dr_fila': return await filaTomar(u, uuid(b.fila));
    case 'dr_aceptar': return await aceptar(u, uuid(b.consulta));
    case 'dr_pasar': await db.from('tele_alerts').update({ estado: 'rechazada' }).eq('consult_id', uuid(b.consulta)).eq('doctor_id', u.id).eq('estado', 'sonando');
      await db.from('tele_consults').update({ ultimo_aviso_at: null }).eq('id', uuid(b.consulta)).eq('estado', 'espera'); await db.rpc('tele_tick'); return { ok: true };
    case 'dr_entrar': { const c = await consultaMia(u, b.consulta); exige(c.estado === 'aceptada', 'Esta consulta ya terminó.', 409); const s = await ajustes();
      return { url: await sala(c), token: await pase(c, u.full_name, true), transcribir: s.transcripcion_habilitada && c.consentimiento_transcripcion }; }
    case 'dr_llamada': return await llamada(await consultaMia(u, b.consulta));
    case 'dr_paquetes': return await paquetes(await consultaMia(u, b.consulta));
    case 'dr_recomendar': return await recomendar(u, b);
    case 'dr_recomendar_lab': return await recomendarLab(u, b);
    case 'dr_retirar': { const c = await consultaMia(u, b.consulta); await limpiar(c, ['paquete', 'laboratorio']); return { ok: true }; }
    case 'dr_transcripcion': { const c = await consultaMia(u, b.consulta); exige(c.consentimiento_transcripcion, 'El paciente no autorizó la transcripción.', 403);
      const l = ((b.lineas || []) as J[]).slice(0, 5000).map((x) => ({ quien: x.quien === 'medico' ? 'medico' : 'paciente', texto: txt(x.texto, 1000), t: txt(x.t, 30) })).filter((x) => x.texto); if (!l.length) return { ok: true };
      const { error } = await db.from('tele_transcripts').insert({ org_id: c.org_id, consult_id: c.id, appointment_id: c.appointment_id, customer_id: c.customer_id, doctor_id: u.id, lineas: l }); if (error && error.code !== '23505') throw error; return { ok: true }; }
    case 'dr_terminada': { const c = await consultaMia(u, b.consulta); exige(c.estado === 'completada', 'Primero guarda la nota de la consulta.', 409); await correoVisita(c.id); await avisarSeguimiento(c.id); return { ok: true }; }
    // A plan added or corrected after the visit: the patient gets it by email. Sends nothing if nothing is new.
    case 'dr_planes': { const { data: c } = await db.from('tele_consults').select('id').eq('appointment_id', uuid(b.cita)).eq('doctor_id', u.id).maybeSingle(); exige(c, 'Esta consulta no está asignada a ti.', 403); return { enviado: await correoVisita(c!.id) }; }
    case 'dr_datos': return await datosBasicos(u, b);
    case 'dr_ficha': return await ficha(u, b);
    case 'dr_seguimiento': return await seguimiento(u, b);
    case 'dr_no_llego': { const c = await consultaMia(u, b.consulta); exige(c.estado === 'aceptada', 'Esta consulta ya terminó.', 409);
      exige(!(await recetasDe([c.appointment_id])).length, 'Ya hay una receta firmada: termina la consulta con su nota.', 409);
      ok(await db.from('appointments').update({ status: 'cancelled', cancelled_reason: c.menor_at ? 'Paciente menor de edad sin tutor (telesalud)' : 'El paciente no se conectó (telesalud)' }).eq('id', c.appointment_id).select('id'));
      const { data: sg } = await db.from('tele_consults').select('appointment_id').eq('seguimiento_de', c.id).eq('estado', 'agendada').maybeSingle(); // booked before the visit was closed as a no-show
      if (sg) ok(await db.from('appointments').update({ status: 'cancelled', cancelled_reason: 'La consulta previa no se realizó (telesalud)' }).eq('id', sg.appointment_id).select('id')); return { ok: true }; }
    case 'dr_mensajes': return await mensajes(u, b);
    case 'dr_pagos': { const it = ok(await db.from('tele_payout_items').select('tipo,oferta,base,pct,monto,semana,created_at,payout_id').eq('doctor_id', u.id).order('created_at', { ascending: false }).limit(300)) as J[];
      const pg = ok(await db.from('tele_payouts').select('id,semana,total,referencia,pagado_at').eq('doctor_id', u.id).order('semana', { ascending: false }).limit(60)); return { movimientos: it, pagos: pg, semana: lunesDe(hoyMx()) }; }
    case 'dr_horario': ok(await db.from('doctor_profiles').update({ availability: horarioValido(b.horario) }).eq('profile_id', u.id).select('id').single()); return { ok: true };
  }
  return null;
};
