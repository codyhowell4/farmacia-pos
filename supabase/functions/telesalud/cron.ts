// pg_cron entry points (Vault token). Every step claims its row first, so an
// overlapping run cannot send or charge twice.
import { ajustes, correo, correosAdmin, db, enlacePaciente, exige, fechaDia, fechaLarga, hoyMx, J, ok, pesos, stripe, whatsappMedico } from './lib.ts';
import { cronMensajes } from './mensajes.ts';
import { avisarSeguimiento } from './paciente.ts';
import { articulosPaquete, correoPago, correoVisita, esServicio, finalizarPago, problemaPaquete, rxValida } from './pedidos.ts';

const P = 'https://app.apolofarmacia.com.mx';
const paso = async (n: string, f: () => Promise<unknown>) => { try { await f(); } catch (e) { console.error(`[telesalud] cron ${n}:`, (e as Error)?.message || e); } };

export const avisos = async () => {
  const s = await ajustes(); const ya = new Date().toISOString();
  const { data: al } = await db.from('tele_alerts').update({ aviso_enviado_at: ya }).eq('estado', 'sonando').is('aviso_enviado_at', null).select('doctor_id');
  await Promise.all((al || []).map((a) => paso('aviso', async () => {
    const [{ data: p }, { data: d }] = await Promise.all([db.from('profiles').select('email').eq('id', a.doctor_id).single(), db.from('tele_doctors').select('telefono,alerta_whatsapp').eq('profile_id', a.doctor_id).single()]);
    // No name, reason or any health data in the alert.
    await Promise.all([p?.email ? correo(p.email, 'Hay un paciente en espera', { titulo: 'Un paciente te está esperando', parrafos: ['Entra a tu panel para aceptar la consulta. Si no puedes tomarla, le avisaremos a otro médico.'], boton: ['Atender ahora', `${P}/doctor/telesalud`], pie: 'Aviso para médicos de Farmacia Apolo.' }) : null,
      d?.alerta_whatsapp && d.telefono ? whatsappMedico(s, d.telefono) : null]);
  })));
  const { data: ad } = await db.from('tele_consults').update({ aviso_admin_pendiente: false, aviso_admin_at: ya }).eq('aviso_admin_pendiente', true).select('id,org_id');
  if (ad?.length) {
    await correo(await correosAdmin(s), 'Paciente sin médico en telesalud', { titulo: 'Ningún médico tomó la consulta', parrafos: [`${ad.length === 1 ? 'Un paciente esperó' : ad.length + ' pacientes esperaron'} sin que un médico aceptara. Ya le ofrecimos agendar una cita.`], boton: ['Ver consultas', `${P}/admin/telesalud`], pie: 'Aviso interno.' });
    const { data: adm } = await db.from('profiles').select('id').eq('role', 'admin').is('deactivated_at', null);
    await db.from('notifications').insert((adm || []).flatMap((x) => ad.map((c) => ({ org_id: c.org_id, profile_id: x.id, type: 'appointment', title: 'Paciente sin médico en telesalud', message: 'Nadie aceptó la consulta a tiempo.', related_id: c.id, related_table: 'tele_consults' }))));
  }
  return { medicos: al?.length || 0, sin_medico: ad?.length || 0 };
};

const renovar = async (sub: J, s: J) => {
  const { data: c } = await db.from('tele_consults').select('*').eq('id', sub.consult_id).single(); const link = await enlacePaciente(sub.consult_id, 'paquetes');
  const rx = sub.prescription_id ? (await db.from('prescriptions').select('*').eq('id', sub.prescription_id).single()).data : null; const p = ok(await db.from('tele_packages').select('*').eq('id', sub.package_id).single()) as J;
  if (hoyMx() > sub.vence || (sub.prescription_id && !rxValida(rx))) {
    const { data } = await db.from('tele_subscriptions').update({ estado: 'terminada' }).eq('id', sub.id).eq('estado', 'activa').select('id').maybeSingle();
    if (data) await correo(c!.email, 'Tu renovación terminó', { titulo: sub.prescription_id ? 'Tu receta ya no está vigente' : 'Tu renovación llegó a su fecha final', parrafos: [sub.prescription_id ? 'Por eso no hicimos ningún cobro. Agenda un seguimiento con tu médico para continuar tu tratamiento.' : 'No haremos más cobros. Agenda un seguimiento con tu médico para continuar.'], boton: ['Agendar seguimiento', link] }); return;
  }
  // No charge without the ≥5-day notice for THIS date (LFPC art. 76 Bis VIII).
  if (!sub.aviso_enviado_para || Date.parse(sub.aviso_enviado_para) !== Date.parse(sub.proximo_cobro)) return;
  const items = await articulosPaquete(p.id); const prob = problemaPaquete({ ...p, estado: 'activo' }, items);
  if (prob) { await db.from('tele_subscriptions').update({ proximo_cobro: sub.proximo_cobro }).eq('id', sub.id); await correo(await correosAdmin(s), 'Renovación detenida por existencias', { titulo: 'No se cobró una renovación', parrafos: [`${p.nombre}: ${prob}. Se intentará de nuevo cuando haya existencia.`], pie: 'Aviso interno.' }); throw new Error('sin existencia'); }
  const { data: ult } = await db.from('tele_orders').select('direccion,cp').eq('subscription_id', sub.id).not('direccion', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!ult && items.length) return; // products need an address; a service package does not
  let { data: o } = await db.from('tele_orders').select('*').eq('subscription_id', sub.id).eq('tipo', 'renovacion').eq('estado', 'por_pagar').maybeSingle();
  if (!o) { const t = Number(sub.precio), lista = items.reduce((a, i) => a + Number(i.inventory.price) * i.cantidad, 0), f = lista > t ? t / lista : 1;
    o = ok(await db.from('tele_orders').insert({ org_id: sub.org_id, consult_id: sub.consult_id, customer_id: sub.customer_id, doctor_id: c!.doctor_id, oferta: p.oferta, tipo: 'renovacion', package_id: p.id, prescription_id: sub.prescription_id, subscription_id: sub.id, nombre: `${p.nombre} (renovación)`,
      renglones: items.map((i) => ({ inventory_id: i.inventory_id, name: i.inventory.name, cantidad: i.cantidad, precio: Math.floor(Number(i.inventory.price) * f * 100) / 100, receta: i.es_receta })), subtotal: t, envio: 0, total: t, cp: ult?.cp || null, direccion: ult?.direccion || null, estado: 'por_pagar' }).select('*').single()); }
  let pi: J | null = null;
  try { pi = await stripe('POST', 'payment_intents', { amount: String(Math.round(Number(o!.total) * 100)), currency: 'mxn', customer: sub.stripe_customer_id, payment_method: sub.stripe_payment_method, 'allowed_payment_method_types[]': 'card', off_session: 'true', confirm: 'true', description: `Farmacia Apolo renovación T-${o!.folio}`, 'metadata[tele_order]': o!.id }, `tele-renov-${sub.id}-${sub.periodo}-${sub.intentos}`); }
  catch (e) { const d = (e as J).detalle; if (d?.type !== 'card_error') throw e; }
  if (pi?.status === 'succeeded') {
    ok(await db.from('tele_orders').update({ stripe_payment_intent: pi.id }).eq('id', o!.id).select('id'));
    await finalizarPago({ ...o!, stripe_payment_intent: pi.id }, pi);
    await db.from('tele_subscriptions').update({ periodo: sub.periodo + 1, intentos: 0, proximo_cobro: new Date(Date.parse(sub.proximo_cobro) + sub.dias * 864e5).toISOString() }).eq('id', sub.id).eq('periodo', sub.periodo);
  } else {
    const n = sub.intentos + 1; await db.from('tele_subscriptions').update({ intentos: n, ...(n >= 3 ? { estado: 'pago_fallido' } : {}) }).eq('id', sub.id);
    if (n >= 3) await db.from('tele_orders').update({ estado: 'cancelado' }).eq('id', o!.id).eq('estado', 'por_pagar');
    await correo(c!.email, 'No pudimos renovar tu paquete', { titulo: 'Tu banco no aceptó el cobro', parrafos: [n >= 3 ? 'Detuvimos la renovación y no haremos más intentos. Escríbenos o habla con tu médico para continuar.' : 'Lo intentaremos otra vez mañana. Si prefieres, puedes cancelar la renovación sin costo.'], boton: ['Ver mi paquete', link] });
  }
};

export const mantenimiento = async () => {
  const s = await ajustes(); const ahora = Date.now(); const iso = (ms: number) => new Date(ms).toISOString();
  await paso('pagos', async () => { // browser closed right after paying
    for (const o of ok(await db.from('tele_orders').select('*').eq('estado', 'por_pagar').neq('tipo', 'renovacion').not('stripe_payment_intent', 'is', null).gte('created_at', iso(ahora - 40 * 864e5)).order('created_at', { ascending: false }).limit(60)) as J[])
      await paso('pago', async () => { const pi = await stripe('GET', 'payment_intents/' + o.stripe_payment_intent); if (pi.status === 'succeeded') await finalizarPago(o, pi); });
    for (const o of ok(await db.from('tele_orders').select('id').eq('estado', 'pagado').is('correo_pago_at', null).limit(50)) as J[]) await paso('recibo', () => correoPago(o.id));
  });
  await paso('visitas', async () => { for (const c of ok(await db.from('tele_consults').select('id').eq('estado', 'completada').is('correo_visita_at', null).lt('terminada_at', iso(ahora - 3 * 60000)).limit(50)) as J[]) await paso('visita', () => correoVisita(c.id));
    // the doctor closed the page right after the note: the follow-up email still goes out
    const seg = (ok(await db.from('tele_consults').select('seguimiento_de').eq('estado', 'agendada').not('seguimiento_de', 'is', null).is('aviso_cita_at', null).order('created_at', { ascending: false }).limit(50)) as J[]).map((c) => c.seguimiento_de);
    if (seg.length) for (const p of ok(await db.from('tele_consults').select('id').in('id', seg).eq('estado', 'completada').lt('terminada_at', iso(ahora - 3 * 60000))) as J[]) await paso('seguimiento', () => avisarSeguimiento(p.id)); });
  await paso('recordatorios', async () => {
    const { data } = await db.from('tele_consults').update({ recordatorio_at: iso(ahora) }).eq('estado', 'agendada').eq('por_confirmar', false).is('recordatorio_at', null).gte('programada', iso(ahora)).lte('programada', iso(ahora + 60 * 60000)).select('id,email,programada,doctor_id,datos_pendientes');
    for (const c of data || []) { await correo(c.email, 'Tu consulta por video es hoy', { titulo: 'Tu consulta está por empezar', parrafos: [`Te esperamos el ${fechaLarga(c.programada)}. ${c.datos_pendientes ? 'Para poder entrar, completa antes los datos del paciente.' : 'Puedes entrar desde 10 minutos antes.'}`], boton: [c.datos_pendientes ? 'Completar mis datos' : 'Entrar a mi cita', await enlacePaciente(c.id, c.datos_pendientes ? 'datos' : '')] });
      const { data: d } = await db.from('profiles').select('email').eq('id', c.doctor_id).single(); if (d?.email) await correo(d.email, 'Tienes una cita por video pronto', { titulo: 'Tu cita está por empezar', parrafos: [fechaLarga(c.programada)], boton: ['Abrir mi panel', `${P}/doctor/telesalud`], pie: 'Aviso para médicos de Farmacia Apolo.' }); } });
  await paso('no llegaron', async () => { for (const c of ok(await db.from('tele_consults').select('id,appointment_id').eq('estado', 'agendada').eq('por_confirmar', false).lt('programada', iso(ahora - 3 * 36e5)).limit(50)) as J[]) ok(await db.from('appointments').update({ status: 'cancelled', cancelled_reason: 'El paciente no se conectó (telesalud)' }).eq('id', c.appointment_id).select('id')); });
  await paso('fila', async () => { ok(await db.from('tele_fila').update({ nombre: null }).lt('created_at', iso(ahora - 864e5)).not('nombre', 'is', null).select('id')); }); // the name was only for the doctor; the counts stay
  await paso('direcciones', async () => { // paid, no address after an hour: one reminder
    for (const o of ok(await db.from('tele_orders').select('id,folio,consult_id').eq('estado', 'pagado').is('direccion', null).neq('tipo', 'laboratorio').neq('entrega', 'servicio').is('aviso_pago_enviado_at', null).lt('pagado_at', iso(ahora - 36e5)).limit(30)) as J[]) {
      const { data } = await db.from('tele_orders').update({ aviso_pago_enviado_at: iso(ahora) }).eq('id', o.id).is('aviso_pago_enviado_at', null).select('id').maybeSingle(); if (!data) continue; const { data: c } = await db.from('tele_consults').select('email').eq('id', o.consult_id).single();
      await correo(c!.email, `Falta tu dirección para el pedido T-${o.folio}`, { titulo: '¿A dónde lo enviamos?', parrafos: ['Tu pedido está listo para prepararse; solo falta tu dirección en la Ciudad de México.'], boton: ['Agregar mi dirección', await enlacePaciente(o.consult_id, 'pedidos')] }); } });
  await paso('mensajes', async () => { // unread for 5+ minutes → one email per recipient, no content
    const { data } = await db.from('tele_messages').update({ aviso_enviado_at: iso(ahora) }).is('leido_at', null).is('aviso_enviado_at', null).lt('created_at', iso(ahora - 5 * 60000)).select('customer_id,hilo,doctor_id,de'); const vis = new Set<string>();
    for (const m of data || []) { const k = m.de === 'paciente' ? (m.doctor_id || 'soporte') : 'p' + m.customer_id; if (vis.has(k)) continue; vis.add(k);
      if (m.de !== 'paciente') { const { data: c } = await db.from('tele_consults').select('id,email').eq('customer_id', m.customer_id).order('created_at', { ascending: false }).limit(1).single(); await correo(c!.email, 'Tienes un mensaje de Farmacia Apolo', { titulo: 'Tienes un mensaje nuevo', parrafos: [m.hilo === 'medico' ? 'Tu médico te respondió.' : 'El equipo de la farmacia te respondió.'], boton: ['Leer mensaje', await enlacePaciente(c!.id, 'mensajes')] }); }
      else if (m.doctor_id) { const { data: d } = await db.from('profiles').select('email').eq('id', m.doctor_id).single(); if (d?.email) await correo(d.email, 'Un paciente te escribió', { titulo: 'Tienes un mensaje de un paciente', parrafos: ['Respóndele desde tu panel.'], boton: ['Abrir mensajes', `${P}/doctor/telesalud`], pie: 'Aviso para médicos de Farmacia Apolo.' }); }
      else await correo(await correosAdmin(s), 'Un paciente escribió a soporte', { titulo: 'Mensaje nuevo de un paciente', parrafos: ['Respóndele desde el panel de Telesalud.'], boton: ['Abrir mensajes', `${P}/admin/telesalud`], pie: 'Aviso interno.' }); } });
  await paso('aviso de renovación', async () => {
    for (const x of ok(await db.from('tele_subscriptions').select('*, tele_packages(nombre)').eq('estado', 'activa').lte('proximo_cobro', iso(ahora + 6 * 864e5))) as J[]) {
      if (x.aviso_enviado_para && Date.parse(x.aviso_enviado_para) === Date.parse(x.proximo_cobro)) continue; if (String(x.proximo_cobro).slice(0, 10) > x.vence) continue;
      // Late notice (outage): push the charge so the 5 full days are always respected.
      const cobro = Date.parse(x.proximo_cobro) < ahora + 5 * 864e5 ? iso(ahora + 5.2 * 864e5) : x.proximo_cobro; const { data: c } = await db.from('tele_consults').select('email').eq('id', x.consult_id).single();
      const env = await correo(c!.email, 'Aviso: se acerca tu renovación', { titulo: 'Tu paquete se renueva pronto', parrafos: [`El ${fechaDia(cobro)} cobraremos ${pesos(x.precio)} MXN a tu tarjeta por ${x.tele_packages?.nombre}.`, 'Si no quieres continuar, cancélalo antes de esa fecha: es inmediato y sin costo.'], boton: ['Ver o cancelar', await enlacePaciente(x.consult_id, 'paquetes')] });
      if (env) await db.from('tele_subscriptions').update({ proximo_cobro: cobro, aviso_enviado_para: cobro }).eq('id', x.id).eq('estado', 'activa'); } });
  await paso('renovaciones', async () => {
    for (const x of ok(await db.from('tele_subscriptions').select('*').eq('estado', 'activa').lte('proximo_cobro', iso(ahora)).limit(50)) as J[]) { if (x.intentos && ahora < Date.parse(x.proximo_cobro) + x.intentos * 864e5) continue; await paso('renovación', () => renovar(x, s)); } });
  return { ok: true };
};

// About 5 minutes before a confirmed visit. The SQL function marks each one first; a refused email is tried once more.
export const recordatorio5 = async () => {
  const l = ok(await db.rpc('tele_reclama_recordatorio_5')) as J[];
  const envia = async (...a: Parameters<typeof correo>) => { if (await correo(...a)) return; await new Promise((z) => setTimeout(z, 1500)); if (!await correo(...a)) console.error('[telesalud] recordatorio de 5 minutos sin enviar'); };
  for (const c of l) await paso('recordatorio de 5 minutos', async () => {
    if (c.email) await envia(c.email, 'Tu consulta por video empieza en 5 minutos', { titulo: 'Tu consulta está por empezar', parrafos: [`Tu cita es el ${fechaLarga(c.programada)} (hora de la Ciudad de México).`, c.datos_pendientes ? 'Para poder entrar, completa antes los datos del paciente. Toma un par de minutos.' : 'Tu médico te espera. Ya puedes entrar.'], boton: [c.datos_pendientes ? 'Completar mis datos' : 'Entrar a mi cita', await enlacePaciente(c.id, c.datos_pendientes ? 'datos' : '')] });
    const { data: d } = await db.from('profiles').select('email').eq('id', c.doctor_id).single();
    if (d?.email) await envia(d.email, 'Tu cita por video empieza en 5 minutos', { titulo: 'Tu cita está por empezar', parrafos: [`${fechaLarga(c.programada)} (hora de la Ciudad de México).`, c.estado === 'aceptada' ? 'La videollamada ya está abierta.' : 'Abre tu panel, ponte en línea y déjalo abierto. Sonará cuando el paciente entre, para que lo aceptes.', ...(c.datos_pendientes ? ['El paciente todavía no completa sus datos. Podrá entrar en cuanto lo haga.'] : [])], boton: [c.estado === 'aceptada' ? 'Entrar a la videollamada' : 'Abrir mi panel', `${P}/doctor/telesalud${c.estado === 'aceptada' ? '/' + c.id : ''}`], pie: 'Aviso para médicos de Farmacia Apolo.' });
  });
  return { enviados: l.length };
};

export const cron = async (accion: string, req: Request) => {
  if (!['cron_avisos', 'cron_mantenimiento', 'cron_mensajes', 'cron_recordatorio_5'].includes(accion)) return null;
  const { data } = await db.rpc('check_internal_cron_token', { p_token: req.headers.get('x-cron-secret') || '' }); exige(data === true, 'No autorizado', 401);
  if (accion === 'cron_recordatorio_5') return await recordatorio5();
  if (accion === 'cron_mensajes') return await cronMensajes();
  return accion === 'cron_avisos' ? await avisos() : await mantenimiento();
};
