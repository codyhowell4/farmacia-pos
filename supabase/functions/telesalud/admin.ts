// Admin panel and packers.
import { ajustes, b64u, conRol, correo, correoValido, db, enlacePaciente, exige, Falla, fechaLarga, hacerToken, hoyMx, J, listaCorreos, lunesDe, ok, secretos, sha256, SITIO, sumaDias, txt, uuid } from './lib.ts';
import { estadoLead, leadsAdmin } from './leads.ts';
import { adminMensajes } from './mensajes.ts';
import { avisarCita, avisarMedico } from './citas.ts';
import { cancelar, fijarHora, horarios, filaViva } from './paciente.ts';
import { ZONAS, zonaDe } from './zonas.ts';
import { articulosPaquete, cancelarSuscripcion, mesDe, problemaPaquete, reembolsar, sinReembolso } from './pedidos.ts';

const P = 'https://app.apolofarmacia.com.mx';
const num = (v: unknown, min: number, max: number, msg: string) => { const n = Number(v); exige(v !== '' && v !== null && Number.isFinite(n) && n >= min && n <= max, msg); return n; };
const pedidos = async (todos: boolean, admin: boolean) => {
  let q = db.from('tele_orders').select('*, customers(full_name,phone), tele_packages(cadena_frio,insumos,nombre), prescriptions(prescription_number,signature,expires_at), tele_consults(es_prueba)').not('pagado_at', 'is', null).order('pagado_at', { ascending: false }).limit(300);
  const pend = 'entrega.in.(por_empacar,empacado,en_camino,en_sucursal)';
  // Admins also see service packages for 3 days: nothing to pack, but the new-order alert must lead to something.
  if (!todos) q = q.eq('estado', 'pagado').or(admin ? `${pend},and(entrega.eq.servicio,pagado_at.gt.${new Date(Date.now() - 3 * 864e5).toISOString()})` : pend);
  return { pedidos: (ok(await q) as J[]).map((o) => ({ id: o.id, folio: 'T-' + o.folio, tipo: o.tipo, nombre: o.nombre, estado: o.estado, entrega: o.entrega, total: Number(o.total), pagado_at: o.pagado_at, paciente: o.customers?.full_name,
    mes: mesDe(o), prueba: !!o.tele_consults?.es_prueba, estado_mx: zonaDe(o.direccion?.cp)?.estado || null, direccion: o.direccion, telefono: o.direccion?.telefono || o.customers?.phone, renglones: o.renglones, faltantes: o.faltantes, cadena_frio: o.tele_packages?.cadena_frio || false, insumos: o.tele_packages?.insumos || null,
    receta: o.prescriptions?.prescription_number || null, empacado_por: o.empacado_por, rastreo: o.rastreo, viaje: o.viaje, llega_aprox: o.llega_aprox, enviado_at: o.enviado_at, entregado_at: o.entregado_at, reembolso: o.reembolso_estado })) };
};
const empaque = async (accion: string, req: Request, b: J) => {
  const u = await conRol(req, ['admin', 'pos', 'inventory']);
  if (accion === 'pe_lista') return await pedidos(!!b.todos, u.role === 'admin');
  const { data: o } = await db.from('tele_orders').select('*').eq('id', uuid(b.pedido)).maybeSingle(); exige(o, 'No encontramos ese pedido', 404);
  const cambia = async (de: string[], x: J) => { const { data } = await sinReembolso(db.from('tele_orders').update(x).eq('id', o.id).eq('estado', 'pagado').in('entrega', de), o).select('*').maybeSingle(); exige(data, 'El pedido cambió de estado. Actualiza la lista.', 409); return data as J; };
  const ya = new Date().toISOString(); const aviso = async (asunto: string, titulo: string, parrafos: string[]) => { const { data: c } = await db.from('tele_consults').select('email').eq('id', o.consult_id).single(); await correo(c!.email, asunto, { titulo, parrafos, boton: ['Seguir mi pedido', await enlacePaciente(o.consult_id, 'pedidos')] }); };
  switch (accion) {
    case 'pe_empacar': { const por = txt(b.por, 60); exige(por, 'Elige quién empacó'); exige(o.tipo !== 'laboratorio', 'Los estudios se atienden en sucursal'); await cambia(['por_empacar', 'empacado'], { entrega: 'empacado', empacado_por: por, empacado_at: ya }); return { ok: true }; }
    case 'pe_enviar': {
      exige(o.direccion, 'El paciente todavía no captura su dirección.', 409); const r = txt(b.rastreo, 300); exige(r, 'Pega el número o enlace de rastreo');
      if (/^\w+:/.test(r)) exige(/^https:\/\//.test(r), 'El enlace debe empezar con https://');
      const min = num(b.minutos, 5, 600, 'Escribe en cuántos minutos llega'); const llega = new Date(Date.now() + min * 60000).toISOString();
      await cambia(['empacado', 'en_camino'], { entrega: 'en_camino', rastreo: r, viaje: txt(b.viaje, 200) || null, llega_aprox: llega, enviado_at: o.enviado_at || ya });
      if (o.entrega !== 'en_camino') await aviso(`Tu pedido T-${o.folio} va en camino`, 'Tu pedido va en camino', [`Llega aproximadamente el ${fechaLarga(llega)}.`, 'Ten a la mano una identificación para recibirlo.']);
      return { ok: true }; }
    case 'pe_entregar': await cambia(['en_camino', 'en_sucursal'], { entrega: 'entregado', entregado_at: ya }); if (o.tipo !== 'laboratorio') await aviso(`Pedido T-${o.folio} entregado`, 'Tu pedido fue entregado', ['Si algo no llegó bien, escríbenos desde tu enlace.']); return { ok: true };
    case 'pe_reembolsar': exige(u.role === 'admin', 'Solo un administrador puede devolver pagos.', 403); await reembolsar(o, u.id); return { ok: true };
  }
  return null;
};

const paquetes = async () => {
  const ps = ok(await db.from('tele_packages').select('*').order('oferta').order('nivel')) as J[];
  return { ofertas: ok(await db.from('tele_offers').select('slug,nombre,activo,genera_comision').order('orden')), paquetes: await Promise.all(ps.map(async (p) => { const it = await articulosPaquete(p.id);
    return { ...p, precio: p.precio === null ? null : Number(p.precio), problema: problemaPaquete({ ...p, estado: 'activo' }, it), items: it.map((i) => ({ inventory_id: i.inventory_id, nombre: i.inventory.name, precio: Number(i.inventory.price), existencia: i.inventory.quantity, cantidad: i.cantidad, es_receta: i.es_receta, principio: i.principio })) }; })) };
};
const paqueteGuardar = async (uid: string, b: J) => {
  const id = uuid(b.id); const p = ok(await db.from('tele_packages').select('*').eq('id', id).single()) as J;
  const c: J = { updated_at: new Date().toISOString(), updated_by: uid };
  if (b.nombre !== undefined) { c.nombre = txt(b.nombre, 80); exige(c.nombre, 'Escribe el nombre'); }
  if (b.descripcion !== undefined) c.descripcion = txt(b.descripcion, 300);
  if (b.incluye !== undefined) c.incluye = (b.incluye as unknown[]).map((x) => txt(x, 160)).filter(Boolean).slice(0, 10);
  if (b.precio !== undefined && !(p.precio === null && b.precio === '')) c.precio = num(b.precio, 1, 50000, 'Revisa el precio');
  if (b.insumos !== undefined) c.insumos = txt(b.insumos, 300) || null;
  if (typeof b.cadena_frio === 'boolean') c.cadena_frio = b.cadena_frio;
  if (Array.isArray(b.items)) {
    const it = (b.items as J[]).map((i) => ({ package_id: id, inventory_id: uuid(i.inventory_id), cantidad: num(i.cantidad, 1, 20, 'Revisa las cantidades'), es_receta: i.es_receta === true, principio: plano1(i.principio) }));
    exige(it.every((i) => !i.es_receta || i.principio), 'Escribe el principio activo de cada producto con receta');
    const ab = ok(await db.from('inventory').select('id,name').in('id', it.map((i) => i.inventory_id)).ilike('department', '%antibi%')) as J[]; const sin = ab.find((x) => !it.find((i) => i.inventory_id === x.id)!.es_receta); exige(!sin, `${sin?.name} es antibiótico: márcalo con receta`);
    const ctl = ok(await db.from('inventory').select('name').in('id', it.map((i) => i.inventory_id)).not('controlled_group', 'is', null)) as J[]; exige(!ctl.length, 'No se pueden vender medicamentos controlados en línea');
    ok(await db.from('tele_package_items').delete().eq('package_id', id).select('id')); if (it.length) ok(await db.from('tele_package_items').insert(it).select('id'));
    c.requiere_receta = it.some((i) => i.es_receta) || (p.requiere_receta && !!p.bloqueo); // a blocked package keeps needing a receta until its medicine is added
  }
  if (b.quitar_bloqueo === true && p.bloqueo) { exige((c.precio ?? p.precio) !== null, 'Fija el precio primero'); exige((await articulosPaquete(id)).some((i) => i.es_receta), 'Agrega el medicamento y márcalo «Con receta» primero'); exige(txt(b.registro_sanitario, 60), 'Escribe el registro sanitario del producto'); c.bloqueo = null; c.insumos = c.insumos ?? p.insumos; }
  if (b.estado) {
    exige(['borrador', 'activo'].includes(b.estado), 'Estado inválido');
    if (b.estado === 'activo') { exige(!p.bloqueo || c.bloqueo === null, p.bloqueo || '', 409); exige((c.precio ?? p.precio) !== null, 'Fija el precio antes de activarlo');
      const it = await articulosPaquete(id); exige(!(c.requiere_receta ?? p.requiere_receta) && !(c.cadena_frio ?? p.cadena_frio) || it.some((i) => i.es_receta), 'Agrega el medicamento y márcalo «Con receta» antes de activarlo'); }
    c.estado = b.estado;
  }
  ok(await db.from('tele_packages').update(c).eq('id', id).select('id').single());
  if (c.bloqueo === null) await db.from('tele_packages').update({ descripcion: `${c.descripcion ?? p.descripcion} · Registro sanitario ${txt(b.registro_sanitario, 60)}` }).eq('id', id);
  return { ok: true };
};
const plano1 = (v: unknown) => txt(v, 80).toLowerCase() || null;

const medicos = async () => {
  const [ds, pr, inv] = await Promise.all([
    db.from('tele_doctors').select('*, profiles!tele_doctors_profile_id_fkey(full_name,email,doctor_profiles(license_number,specialty,escuela,availability)), tele_doctor_bank:profile_id(id)').order('created_at').then((r) => r.error ? db.from('tele_doctors').select('*, profiles!tele_doctors_profile_id_fkey(full_name,email,doctor_profiles(license_number,specialty,escuela,availability))').order('created_at') : r),
    db.from('profiles').select('id,full_name,email,doctor_profiles(license_number,is_active)').eq('role', 'doctor').is('deactivated_at', null),
    db.from('tele_invites').select('id,nombre,email,created_at,expires_at').is('used_at', null).is('revoked_at', null).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false })]);
  const l = ok(ds) as J[]; const ids = l.map((d) => d.profile_id);
  const [bk, ef] = await Promise.all([db.from('tele_doctor_bank').select('*').in('profile_id', ids), db.from('doctor_efirma').select('profile_id,cert_serial').in('profile_id', ids)]);
  return { medicos: l.map((d) => { const x = ([] as J[]).concat(d.profiles?.doctor_profiles || [])[0] || {}; const k = (bk.data || []).find((y) => y.profile_id === d.profile_id);
    return { id: d.profile_id, nombre: d.profiles?.full_name, email: d.profiles?.email, telefono: d.telefono, estado: d.estado, solo_tele: d.solo_tele, cedula: x.license_number, especialidad: x.specialty, escuela: x.escuela, horario: x.availability,
      en_linea: d.en_linea && Date.now() - Date.parse(d.last_seen || 0) < 150000, pago_consulta: d.pago_consulta, comision_pct: d.comision_pct, clabe: k?.clabe || null, banco: k?.banco || null, titular: k?.titular || null, efirma: !!(ef.data || []).find((y) => y.profile_id === d.profile_id)?.cert_serial, creado: d.created_at }; }),
    otros: (ok(pr) as J[]).filter((p) => !ids.includes(p.id)).map((p) => ({ id: p.id, nombre: p.full_name, activo: ([] as J[]).concat(p.doctor_profiles || [])[0]?.is_active ?? false })), invitaciones: ok(inv) };
};
const pagos = async (b: J) => {
  const semana = b.semana ? lunesDe(String(b.semana).slice(0, 10)) : lunesDe(sumaDias(hoyMx(), -7));
  const [it, pg, md] = await Promise.all([db.from('tele_payout_items').select('*').eq('semana', semana), db.from('tele_payouts').select('*').eq('semana', semana), medicos()]);
  const filas = md.medicos.map((m) => { const x = (ok(it) as J[]).filter((y) => y.doctor_id === m.id); const s = (t: string) => Math.round(x.filter((y) => y.tipo === t).reduce((a, y) => a + Number(y.monto), 0) * 100) / 100; const p = (ok(pg) as J[]).find((y) => y.doctor_id === m.id);
    return { id: m.id, nombre: m.nombre, clabe: m.clabe, banco: m.banco, titular: m.titular, consultas: x.filter((y) => y.tipo === 'consulta').length, monto_consultas: s('consulta'), comisiones: s('comision'), ajustes: s('ajuste'), total: Math.round((s('consulta') + s('comision') + s('ajuste')) * 100) / 100, pagado: p ? { fecha: p.pagado_at, referencia: p.referencia } : null }; });
  return { semana, fin: sumaDias(semana, 6), cerrada: semana < lunesDe(hoyMx()), filas };
};

// The last email of each kind about the time and the doctor the visit has now.
const correosDe = (c: J) => { const m = new Map<string, J>(); if (!c.programada) return [];
  for (const x of [...(c.tele_correos || [])].sort((a, b) => a.updated_at < b.updated_at ? -1 : 1)) if (Date.parse(x.cita) === Date.parse(c.programada) && x.para !== 'admin' && x.estado !== 'omitido' && (x.tipo !== 'medico' || x.doctor_id === c.doctor_id)) m.set(x.tipo + x.para, { tipo: x.tipo, para: x.para, estado: x.estado, at: x.updated_at });
  return [...m.values()]; };
export const admin = async (accion: string, req: Request, b: J): Promise<J | null> => {
  if (accion.startsWith('pe_')) return await empaque(accion, req, b);
  if (!accion.startsWith('ad_')) return null;
  const u = await conRol(req, ['admin']); const ya = new Date().toISOString();
  if (accion.startsWith('ad_lead')) return await leadsAdmin(accion, u, b);
  switch (accion) {
    case 'ad_consultas': {
      const [cs, ls, ms, fa] = await Promise.all([
        db.from('tele_consults').select('id,estado,oferta,created_at,en_cola_desde,programada,aceptada_at,terminada_at,customer_id,doctor_id,telefono,email,por_confirmar,datos_pendientes,datos_despues,menor_at,correo_paciente,correo_admin,gestion,gestion_at,toco_ahora_at,es_prueba,adicionales,lead_id,seguimiento_de,hora_fijada_at,medico_fijado_at,tele_correos(tipo,para,estado,cita,doctor_id,updated_at),customers(full_name),profiles!tele_consults_doctor_id_fkey(full_name)').order('created_at', { ascending: false }).limit(500),
        db.from('tele_leads').select('*').is('importado_at', null).order('created_at', { ascending: false }).limit(500), db.from('tele_messages').select('id', { count: 'exact', head: true }).eq('hilo', 'soporte').eq('de', 'paciente').is('leido_at', null),
        db.from('tele_invoices').select('*, tele_orders(folio,total)').order('created_at', { ascending: false }).limit(100)]);
      const l = ok(cs) as J[]; // a booking made from this contact, or later by the same person
      const pidio = (x: J) => l.some((c) => c.lead_id === x.id || ((c.telefono === x.telefono || (x.email && c.email === x.email)) && c.created_at >= x.created_at));
      return { consultas: l.map((c) => ({ ...c, paciente: c.customers?.full_name, medico: c.profiles?.full_name, customers: undefined, profiles: undefined, tele_correos: undefined, correos: correosDe(c) })), contactos: (ok(ls) as J[]).map((x) => ({ ...x, inicio_consulta: pidio(x) })), facturas: ok(fa), mensajes_nuevos: ms.count || 0 }; }
    // Private link to complete the data, for staff to send by phone when the patient left without giving an email. Opens only that visit.
    case 'ad_enlace': { const c = ok(await db.from('tele_consults').select('id,datos_pendientes').eq('id', uuid(b.consulta)).eq('org_id', u.org_id).single()) as J; exige(c.datos_pendientes, 'Ese paciente ya completó sus datos.', 409); return { url: `${SITIO}#t=${await hacerToken('n', c.id)}&v=datos` }; }
    case 'ad_fila': return { ahora: new Date().toISOString(), fila: await filaViva(u.org_id) };
    case 'ad_embudo': { const dias = b.dias ? num(b.dias, 1, 365, 'Revisa el periodo') : 0; return { filas: ok(await db.rpc('tele_embudo', { p_org: u.org_id, p_desde: dias ? new Date(Date.now() - dias * 864e5).toISOString() : null })) }; }
    case 'ad_pagina': { // steps and taps on /consulta; whole days in Mexico City time
      const f = (v: unknown) => { exige(/^\d{4}-\d{2}-\d{2}$/.test(String(v)), 'Revisa las fechas'); return String(v); }; const desde = f(b.desde), hasta = f(b.hasta); exige(desde <= hasta, 'La fecha inicial debe ser antes de la final');
      const [d, m] = await Promise.all([db.rpc('tele_embudo_completo', { p_org: u.org_id, p_desde: `${desde}T00:00:00-06:00`, p_hasta: `${sumaDias(hasta, 1)}T00:00:00-06:00`, p_campana: typeof b.campana === 'string' ? txt(b.campana, 80) : null, p_dispositivo: ['movil', 'tableta', 'computadora'].includes(b.dispositivo) ? b.dispositivo : null }),
        db.rpc('tele_msj_embudo', { p_org: u.org_id, p_desde: `${desde}T00:00:00-06:00`, p_hasta: `${sumaDias(hasta, 1)}T00:00:00-06:00` })]);
      return { ...ok(d) as J, messenger: ok(m) }; }
    case 'ad_gestion': { // internal follow-up status, one tap; tapping the active one clears it
      const g = b.gestion || null; exige(b.lead || !g || ['llamado', 'no_contesto', 'confirmado', 'asistio', 'no_asistio'].includes(g), 'Estado no válido');
      if (b.lead) return await estadoLead(u, b.lead, g, true);
      ok(await db.from('tele_consults').update({ gestion: g, gestion_at: g ? new Date().toISOString() : null, gestion_por: g ? u.id : null }).eq('id', uuid(b.consulta)).eq('org_id', u.org_id).select('id').single()); return { ok: true }; }
    case 'ad_prueba': { // test entries stay on file but leave the counts
      const es_prueba = b.es_prueba === true; let lead = b.lead ? uuid(b.lead) : null;
      if (b.consulta) { const c = ok(await db.from('tele_consults').update({ es_prueba }).eq('id', uuid(b.consulta)).select('lead_id').single()) as J; lead = c.lead_id; }
      if (lead) { ok(await db.from('tele_leads').update({ es_prueba }).eq('id', lead).select('id')); ok(await db.from('tele_consults').update({ es_prueba }).eq('lead_id', lead).select('id')); }
      return { ok: true }; }
    case 'ad_horarios': case 'ad_cita_mover': case 'ad_cita_cancelar': {
      const c = ok(await db.from('tele_consults').select('*').eq('id', uuid(b.consulta)).single()) as J; exige(c.estado === 'agendada', 'Esa cita ya cambió. Actualiza la lista.', 409);
      if (accion === 'ad_horarios') return await horarios(c);
      if (accion === 'ad_cita_mover') { await fijarHora(c, b.inicio); await avisarCita(c.id, 'movida'); return { ok: true }; }
      await cancelar(c, 'Cancelada por la farmacia (telesalud)'); const cuando = `${fechaLarga(c.programada)} (hora de la Ciudad de México)`;
      await correo(c.email, 'Tu cita por video fue cancelada', { titulo: 'Cancelamos tu cita', parrafos: [`Tu cita del ${cuando} ya no se llevará a cabo.`, 'Puedes pedir otro horario cuando quieras.'], boton: ['Elegir otro horario', 'https://apolofarmacia.com.mx/consulta?nueva=1'], pie: 'Aviso de tu cita.' });
      if (c.doctor_id) { const { data: p } = await db.from('profiles').select('email').eq('id', c.doctor_id).single(); if (p?.email) await correo(p.email, 'Se canceló una cita por video', { titulo: 'Se canceló una cita', parrafos: [`${cuando}.`], boton: ['Abrir mi panel', `${P}/doctor/telesalud`], pie: 'Aviso para médicos de Farmacia Apolo.' }); }
      return { ok: true }; }
    case 'ad_medicos': return await medicos();
    case 'ad_invitar': { const t = b64u(crypto.getRandomValues(new Uint8Array(24))); const s = await ajustes(); const email = b.email ? correoValido(b.email) : null; const url = `${P}/registro-medico#i=${t}`;
      ok(await db.from('tele_invites').insert({ org_id: s.org_id, token_hash: await sha256(t), nombre: txt(b.nombre, 120) || null, email, created_by: u.id, expires_at: new Date(Date.now() + 7 * 864e5).toISOString() }).select('id').single());
      const enviado = email && b.enviar ? await correo(email, 'Invitación para atender en Farmacia Apolo', { titulo: 'Te invitamos a atender por video', parrafos: ['Farmacia Apolo te invita a dar consultas por video. Crea tu cuenta con este enlace; vence en 7 días.', 'Ten a la mano tu cédula profesional, tu CLABE y tu e.firma.'], boton: ['Crear mi cuenta', url] }) : false;
      return { url, enviado }; }
    case 'ad_revocar_invitacion': ok(await db.from('tele_invites').update({ revoked_at: ya }).eq('id', uuid(b.id)).is('used_at', null).select('id')); return { ok: true };
    case 'ad_medico': {
      const id = uuid(b.id); let { data: d } = await db.from('tele_doctors').select('*').eq('profile_id', id).maybeSingle();
      if (!d) { const p = ok(await db.from('profiles').select('id,phone,role').eq('id', id).eq('role', 'doctor').is('deactivated_at', null).single()) as J; const s = await ajustes(); // in-store doctor added to telesalud
        d = ok(await db.from('tele_doctors').insert({ profile_id: p.id, org_id: s.org_id, solo_tele: false, telefono: p.phone }).select('*').single()); }
      const c: J = {};
      if (b.pago_consulta !== undefined) c.pago_consulta = b.pago_consulta === null || b.pago_consulta === '' ? null : num(b.pago_consulta, 0, 5000, 'Revisa el pago por consulta');
      if (b.comision_pct !== undefined) c.comision_pct = b.comision_pct === null || b.comision_pct === '' ? null : num(b.comision_pct, 0, 100, 'Revisa la comisión');
      if (b.estado) { exige(['aprobado', 'rechazado', 'suspendido'].includes(b.estado), 'Estado inválido'); c.estado = b.estado; if (b.estado === 'aprobado') { c.aprobado_por = u.id; c.aprobado_at = ya; } else c.en_linea = false; }
      if (Object.keys(c).length) ok(await db.from('tele_doctors').update(c).eq('profile_id', id).select('profile_id').single());
      if (b.estado === 'aprobado' && d!.estado !== 'aprobado') { const { data: p } = await db.from('profiles').select('email').eq('id', id).single(); await correo(p!.email, 'Tu cuenta está aprobada', { titulo: '¡Ya puedes atender!', parrafos: ['Entra a tu panel, activa "En línea" y mantén la página abierta para escuchar cuando llegue un paciente.'],
        ...((await ajustes()).tutorial_activo ? { html: `<p style="margin:0 0 14px"><a href="${P}/tutorial-medicos" style="color:#1E2A8A;font-weight:bold">Ver tutorial: cómo atender por video (1 minuto)</a></p>` } : {}), boton: ['Abrir mi panel', `${P}/doctor/telesalud`], pie: 'Aviso para médicos de Farmacia Apolo.' }); }
      return { ok: true }; }
    case 'ad_asignar': {
      const cli = uuid(b.paciente), doc = uuid(b.medico); const { data: t } = await db.from('profiles').select('id').eq('id', doc).eq('role', 'doctor').is('deactivated_at', null).maybeSingle(); exige(t, 'Elige un médico activo');
      const { data: pend } = await db.from('tele_consults').select('id').eq('customer_id', cli).eq('estado', 'agendada').eq('por_confirmar', true).gt('programada', ya);
      for (const c of pend || []) { // requests without a doctor become confirmed visits
        const { error } = await db.rpc('tele_confirmar_cita', { p_consult: c.id, p_doctor: doc });
        if (error) throw new Falla(/MEDICO_NO_APROBADO/.test(error.message) ? 'Primero aprueba a este médico en la pestaña Médicos.' : /MEDICO_OCUPADO/.test(error.message) ? 'Ese médico ya tiene una cita a esa hora. Mueve la cita o elige otro.' : 'No pudimos confirmar la cita. Actualiza la lista.', 409);
        await avisarMedico(c.id);
      }
      ok(await db.from('patient_assignments').upsert({ customer_id: cli, doctor_id: doc, assigned_by: u.id }).select('customer_id'));
      const { data: ag } = await db.from('tele_consults').select('id,appointment_id').eq('customer_id', cli).eq('estado', 'agendada').eq('por_confirmar', false).neq('doctor_id', doc); // move booked visits too
      for (const c of ag || []) { ok(await db.from('appointments').update({ doctor_id: doc }).eq('id', c.appointment_id).select('id')); ok(await db.from('tele_consults').update({ doctor_id: doc }).eq('id', c.id).select('id')); await avisarMedico(c.id); }
      return { ok: true }; }
    case 'ad_paquetes': return await paquetes();
    case 'ad_paquete': return await paqueteGuardar(u.id, b);
    case 'ad_buscar': { const q = txt(b.q, 60).replace(/[%_\\,()]/g, ' '); if (q.length < 2) return { items: [] }; return { items: ok(await db.from('inventory').select('id,name,price,quantity,requires_prescription').eq('org_id', u.org_id).is('controlled_group', null).ilike('name', `%${q}%`).order('name').limit(15)) }; }
    case 'ad_pagos': return await pagos(b);
    case 'ad_pagar': { const r = await pagos({ semana: b.semana }); exige(r.cerrada, 'Espera a que termine la semana para marcar el pago.', 409); const f = r.filas.find((x) => x.id === b.medico); exige(f && !f.pagado, 'Ese pago ya está marcado.', 409); exige(f.total > 0, 'No hay nada que pagar', 409);
      const p = ok(await db.from('tele_payouts').insert({ org_id: u.org_id, doctor_id: f.id, semana: r.semana, total: f.total, referencia: txt(b.referencia, 80) || null, pagado_por: u.id }).select('id').single()) as J;
      ok(await db.from('tele_payout_items').update({ payout_id: p.id }).eq('doctor_id', f.id).eq('semana', r.semana).is('payout_id', null).select('id')); return { ok: true }; }
    case 'ad_videos': { const v = ok(await db.from('tele_videos').select('*, tele_packages(nombre)').order('oferta').order('orden').order('created_at')) as J[]; return { videos: v.map((x) => ({ ...x, paquete: x.tele_packages?.nombre || null })) }; }
    case 'ad_video_subida': { const ext = ({ 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' } as J)[b.tipo]; exige(ext, 'Sube un video MP4, MOV o WebM'); const ruta = `${crypto.randomUUID()}.${ext}`; const x = ok(await db.storage.from('telesalud-videos').createSignedUploadUrl(ruta)) as J; return { ruta, token: x.token }; }
    case 'ad_video': {
      if (b.id && b.borrar) { const v = ok(await db.from('tele_videos').delete().eq('id', uuid(b.id)).select('archivo').single()) as J; if (v.archivo) await db.storage.from('telesalud-videos').remove([v.archivo]); return { ok: true }; }
      if (b.id) { ok(await db.from('tele_videos').update({ activo: b.activo === true }).eq('id', uuid(b.id)).select('id').single()); return { ok: true }; }
      const x: J = { org_id: u.org_id, titulo: txt(b.titulo, 120), descripcion: txt(b.descripcion, 500), oferta: txt(b.oferta, 30), package_id: b.paquete ? uuid(b.paquete) : null, created_by: u.id, orden: Number(b.orden) || 0 }; exige(x.titulo && x.oferta, 'Escribe el título y elige el tratamiento');
      if (b.archivo) { exige(/^[0-9a-f-]{36}\.(mp4|mov|webm)$/.test(b.archivo), 'Archivo inválido'); x.archivo = b.archivo; } else { x.enlace = txt(b.enlace, 500); exige(/^https:\/\/[^\s"'<>]+$/.test(x.enlace), 'Pega un enlace que empiece con https://'); }
      const v = ok(await db.from('tele_videos').insert(x).select('id').single()) as J;
      // patients already in this treatment hear about the new video by email
      let avisados = 0;
      if (b.avisar) { let q = db.from('tele_orders').select('consult_id,customer_id').eq('estado', 'pagado').eq('oferta', x.oferta).gte('pagado_at', new Date(Date.now() - 60 * 864e5).toISOString()).limit(500); if (x.package_id) q = q.eq('package_id', x.package_id); const vis = new Set<string>();
        for (const o of ok(await q) as J[]) { if (vis.has(o.customer_id)) continue; vis.add(o.customer_id); const { data: c } = await db.from('tele_consults').select('email').eq('id', o.consult_id).single(); if (await correo(c!.email, 'Tienes un nuevo video de orientación', { titulo: 'Hay un nuevo video para ti', parrafos: ['Tu equipo de Farmacia Apolo agregó un video con orientación para tu tratamiento.'], boton: ['Ver video', await enlacePaciente(o.consult_id, 'videos')] })) avisados++; } }
      return { id: v.id, avisados }; }
    case 'ad_mensajes': {
      if (b.paciente) { const cli = uuid(b.paciente); const { data: c } = await db.from('tele_consults').select('org_id').eq('customer_id', cli).limit(1).maybeSingle(); exige(c, 'Paciente no encontrado', 404);
        if (b.texto) ok(await db.from('tele_messages').insert({ org_id: c.org_id, customer_id: cli, hilo: 'soporte', de: 'admin', autor_id: u.id, texto: String(b.texto).trim().slice(0, 2000) }).select('id').single());
        await db.from('tele_messages').update({ leido_at: ya }).eq('customer_id', cli).eq('hilo', 'soporte').eq('de', 'paciente').is('leido_at', null);
        return { mensajes: ok(await db.from('tele_messages').select('id,de,texto,created_at').eq('customer_id', cli).eq('hilo', 'soporte').order('created_at').limit(500)) }; }
      const m = ok(await db.from('tele_messages').select('customer_id,de,texto,created_at,leido_at,customers(full_name)').eq('hilo', 'soporte').order('created_at', { ascending: false }).limit(1000)) as J[]; const h = new Map<string, J>();
      for (const x of m) { const y = h.get(x.customer_id) || { id: x.customer_id, nombre: x.customers?.full_name, ultimo: x.texto, fecha: x.created_at, nuevos: 0 }; if (x.de === 'paciente' && !x.leido_at) y.nuevos++; h.set(x.customer_id, y); }
      return { hilos: [...h.values()] }; }
    case 'ad_suscripciones': return { suscripciones: (ok(await db.from('tele_subscriptions').select('*, customers(full_name), tele_packages(nombre)').order('created_at', { ascending: false }).limit(200)) as J[]).map((x) => ({ id: x.id, paciente: x.customers?.full_name, paquete: x.tele_packages?.nombre, precio: Number(x.precio), estado: x.estado, proximo_cobro: x.proximo_cobro, vence: x.vence, detenida: !!x.detenida_aviso_at })) };
    case 'ad_cancelar_suscripcion': await cancelarSuscripcion(ok(await db.from('tele_subscriptions').select('*').eq('id', uuid(b.id)).single()) as J); return { ok: true };
    case 'ad_factura': ok(await db.from('tele_invoices').update({ estado: 'emitida', folio_fiscal: txt(b.folio_fiscal, 60) || null, emitida_at: ya }).eq('id', uuid(b.id)).select('id').single()); return { ok: true };
    case 'ad_msj': case 'ad_msj_conectar': case 'ad_msj_probar': case 'ad_msj_activar': return await adminMensajes(accion, b);
    case 'ad_ajustes': return { ajustes: await ajustes(), servicios: secretos(), zonas: ZONAS };
    case 'ad_ajustes_guardar': {
      const c: J = { updated_at: ya }; const s = await ajustes();
      for (const k of ['activo', 'menores_habilitado', 'transcripcion_habilitada', 'whatsapp_habilitado', 'antibioticos_en_linea', 'renovacion_habilitada', 'comisiones_habilitadas', 'modo_sin_medico', 'seguimiento_activo', 'tutorial_activo']) if (typeof b[k] === 'boolean') c[k] = b[k];
      if (b.pago_consulta !== undefined) c.pago_consulta = num(b.pago_consulta, 0, 5000, 'Revisa el pago por consulta'); if (b.comision_pct !== undefined) c.comision_pct = num(b.comision_pct, 0, 100, 'Revisa la comisión');
      if (b.envio !== undefined) c.envio = num(b.envio, 0, 1000, 'Revisa el envío'); if (b.envio_gratis_desde !== undefined) c.envio_gratis_desde = num(b.envio_gratis_desde, 0, 100000, 'Revisa el envío gratis');
      for (const [k, min, max] of [['sin_medico_desde', 0, 23], ['sin_medico_hasta', 1, 24], ['sin_medico_dias', 1, 14]] as [string, number, number][]) if (b[k] !== undefined) { c[k] = num(b[k], min, max, 'Revisa el horario de citas sin médico'); exige(Number.isInteger(c[k]), 'Usa horas completas'); }
      exige((c.sin_medico_desde ?? s.sin_medico_desde) < (c.sin_medico_hasta ?? s.sin_medico_hasta), 'La hora de inicio debe ser menor que la de cierre');
      for (const k of ['pedidos_emails', 'surtido_emails']) if (b[k] !== undefined) { const l = listaCorreos(b[k]).map(correoValido); exige(l.length <= 6, 'Máximo 6 correos'); c[k] = l.join(', ') || null; }
      if (b.soporte_email !== undefined) c.soporte_email = b.soporte_email ? correoValido(b.soporte_email) : null;
      if (b.meta_pixel_id !== undefined) { const p = String(b.meta_pixel_id || '').trim(); exige(!p || /^\d{10,20}$/.test(p), 'El ID del píxel solo lleva números'); c.meta_pixel_id = p || null; }
      if (b.revision && /^[a-z_]{3,40}$/.test(b.revision.clave)) c.revision_sanitaria = { ...s.revision_sanitaria, [b.revision.clave]: b.revision.listo ? { listo: true, por: u.full_name, fecha: ya } : null };
      // The switches work on their own (Cody, 2026-12-28). revision_sanitaria is only a record, and WhatsApp
      // sends nothing until its secrets exist (whatsappListo).
      return { ajustes: ok(await db.from('tele_settings').update(c).eq('org_id', s.org_id).select('*').single()) }; }
  }
  return null;
};
