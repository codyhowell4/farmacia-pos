// Orders, payments, renewals and the post-visit email. Shared by the patient,
// doctor, admin and cron handlers.
import { TZ, ajustes, APP, correo, correosPedido, correosSurtido, db, enlacePaciente, esc, exige, Falla, fechaDia, hoyMx, J, ok, pesos, plano, sha256, stripe, sumaDias } from './lib.ts';
import { anularPendiente } from './paciente.ts';
import { DONDE, FUERA, zonaDe } from './zonas.ts';

export const vigencia = (rx: J) => (rx.expires_at || sumaDias(rx.prescription_date, 30)) as string;
export const rxValida = (rx: J | null | undefined, enFecha = hoyMx()) =>
  !!rx && !!rx.signature && !rx.is_voided && rx.status !== 'cancelled' && vigencia(rx) >= enFecha;

export const recetasDe = async (citas: string[]): Promise<J[]> => citas.length
  ? ok(await db.from('prescriptions').select('*').in('appointment_id', citas).eq('is_voided', false).not('signature', 'is', null).order('created_at', { ascending: false })) as J[]
  : [];

export const articulosPaquete = async (paqueteId: string): Promise<J[]> =>
  ok(await db.from('tele_package_items').select('*, inventory(id,name,price,quantity,expiration_date,controlled_group,requires_prescription,department)').eq('package_id', paqueteId)) as J[];

// Consultation and plans only: nothing to pack, ship or prescribe.
export const esServicio = (o: J) => ['paquete', 'renovacion'].includes(o.tipo) && !(o.renglones || []).length;
export const ENTREGA_48 = 'Tus productos llegan en las próximas 48 horas, normalmente antes';
// Something to pack and ship: not a lab order, not a consultation-and-plans package.
export const llevaProductos = (o: J) => o.tipo !== 'laboratorio' && !esServicio(o);
// Which plans a package promises, read from its own list of contents.
export const planesDe = (incluye: unknown) => { const t = (Array.isArray(incluye) ? incluye : []).map(plano).join(' ; '); return { alimentacion: /plan de (alimentacion|dieta|nutricion)/.test(t), ejercicio: /plan de (ejercicio|entrenamiento)/.test(t) }; };
export const conPlanes = (incluye: unknown) => Object.values(planesDe(incluye)).some(Boolean);
// The current note of a visit (notes are append-only: a new version points at the one it replaces).
export const notaVigente = async (cita: string | null): Promise<J | null> => {
  if (!cita) return null;
  const l = ok(await db.from('consulta_notes').select('id,replaces_id,plan_alimentacion,plan_ejercicio,author_name,created_at').eq('appointment_id', cita).order('created_at', { ascending: false })) as J[];
  const viejas = new Set(l.map((x) => x.replaces_id)); return l.find((x) => !viejas.has(x.id)) || null;
};
const DIAS_REEMBOLSO = 7; // self-service refund window of a service package
// Why a package cannot be sold right now (null = it can).
export const problemaPaquete = (p: J, items: J[]): string | null => {
  if (p.estado !== 'activo') return 'No está aprobado';
  for (const i of items) {
    const v = i.inventory;
    if (v.controlled_group) return `${v.name} es controlado y no se vende en línea`;
    if ((v.quantity || 0) < i.cantidad) return `Falta existencia de ${v.name}`;
    if (v.expiration_date && v.expiration_date <= hoyMx()) return `${v.name} está caducado`;
  }
  return null;
};
export const faltaEnReceta = (items: J[], rx: J | null): string | null => {
  const deReceta = items.filter((i) => i.es_receta);
  if (!deReceta.length) return null;
  if (!rxValida(rx)) return 'Primero genera y firma la receta de esta consulta';
  const texto = plano((rx!.medications || []).map((m: J) => m.medication).join(' ; '));
  const falta = deReceta.find((i) => i.principio && !texto.includes(plano(i.principio)));
  return falta ? `La receta firmada no incluye ${falta.principio}` : null;
};

export const envioPara = (s: J, subtotal: number) => subtotal >= Number(s.envio_gratis_desde) ? 0 : Number(s.envio);

const DESC = 'nombre,descripcion,incluye,precio,dias,requiere_receta,cadena_frio';
export const verPedido = async (o: J, s: J): Promise<J> => {
  const [paq, rx, sub, fac] = await Promise.all([
    o.package_id ? db.from('tele_packages').select(DESC).eq('id', o.package_id).single().then((r) => r.data) : null,
    o.prescription_id ? db.from('prescriptions').select('id,signature,is_voided,status,expires_at,prescription_date').eq('id', o.prescription_id).single().then((r) => r.data) : null,
    o.subscription_id ? db.from('tele_subscriptions').select('id,estado,proximo_cobro').eq('id', o.subscription_id).single().then((r) => r.data) : null,
    db.from('tele_invoices').select('estado,folio_fiscal').eq('order_id', o.id).maybeSingle().then((r) => r.data),
  ]);
  const abierto = ['recomendado', 'por_pagar', 'rechazado'].includes(o.estado); const servicio = esServicio(o);
  const vence = rx ? vigencia(rx) : null;
  const pagable = abierto && (!o.prescription_id || rxValida(rx)) && (!!o.prescription_id || Date.now() - Date.parse(o.created_at) < 30 * 864e5);
  return {
    id: o.id, folio: 'T-' + o.folio, tipo: o.tipo, servicio, con_receta: !!o.prescription_id, con_planes: ['paquete', 'renovacion'].includes(o.tipo) && conPlanes(paq?.incluye), con_productos: llevaProductos(o), nombre: o.nombre, estado: o.estado, creado: o.created_at, consulta: o.consult_id,
    renglones: (o.renglones || []).map((r: J) => ({ nombre: r.name, cantidad: r.cantidad, ...(o.tipo === 'paquete' || o.tipo === 'renovacion' ? {} : { precio: r.precio }) })),
    subtotal: Number(o.subtotal), envio: Number(o.envio), total: Number(o.total), cp: o.cp, direccion: o.direccion,
    paquete: paq ? { descripcion: paq.descripcion, incluye: paq.incluye, dias: paq.dias, cadena_frio: paq.cadena_frio } : null,
    pagable, pagar_hasta: vence, pagado_at: o.pagado_at,
    renovacion: abierto && paq ? opcionRenovacion(o, paq, vence, s) : null,
    entrega: o.entrega, rastreo: o.rastreo, viaje: o.viaje, llega_aprox: o.llega_aprox, enviado_at: o.enviado_at, entregado_at: o.entregado_at,
    puede_reembolso: o.estado === 'pagado' && !o.reembolso_estado && !['en_camino', 'entregado'].includes(o.entrega) && (!servicio || Date.now() - Date.parse(o.pagado_at) < DIAS_REEMBOLSO * 864e5),
    reembolso: o.reembolso_estado, suscripcion: sub, factura: fac,
  };
};

const corto = (n: unknown) => pesos(n).replace(/\.00$/, '');
// Until when an unpaid package can be bought.
export const vigenciaOferta = (o: J, rx: J | null) => o.prescription_id && rx ? vigencia(rx) : sumaDias(new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(o.created_at)), 29);
export const mesDe = (o: J): number | null => o.tipo === 'renovacion' ? o.mes || 2 : o.tipo === 'paquete' && o.renovar ? 1 : null;

// Monthly program. The patient sees two radios under the card with «Programa mensual» already chosen (Cody, 2026-12-30,
// knowing the LFPC art. 76 Bis risk), so amount, frequency, next charge and how to cancel are on screen and the pay
// button says it too. `texto` is exactly what was shown; it is stored with time and IP.
export const opcionRenovacion = (o: J, paq: J, vence: string | null, s: J) => {
  if (!s.renovacion_habilitada) return null;
  const proximo = sumaDias(hoyMx(), paq.dias);
  const hasta = vence || sumaDias(hoyMx(), 180);
  if (proximo > hasta) return null; // the receta would no longer be valid
  const hoy = Number(o.total), cada = Number(o.subtotal);
  const boton = hoy === cada ? `Pagar ${corto(hoy)} hoy y cada mes` : `Pagar ${corto(hoy)} hoy y ${corto(cada)} cada mes`;
  return { proximo, hasta, boton, unico: `Pagar ${corto(hoy)} una sola vez`, resumen: `${corto(hoy)} hoy y ${corto(cada)} cada mes (cada ${paq.dias} días). Cancela cuando quieras.`, resumen_unico: `${corto(hoy)} hoy. No hay más cobros.`, texto:
    `Al tocar «${boton}» acepto que Farmacia Apolo cobre a esta tarjeta ${pesos(hoy)} MXN hoy y después ${pesos(cada)} MXN cada ${paq.dias} días, de forma automática, por el paquete ${o.nombre}. ` +
    `El siguiente cobro es el ${fechaDia(proximo)} y se repite ${vence ? 'solo mientras mi receta esté vigente' : 'por un máximo de 180 días'} (hasta el ${fechaDia(hasta)}). ` +
    `Me avisan por correo al menos 5 días antes de cada cobro. Puedo cancelar cuando quiera, sin costo y de inmediato, desde mi enlace o la aplicación.` };
};

export const prepararPago = async (o: J, b: J, email: string | null, ip: string): Promise<J> => {
  const s = await ajustes();
  const v = await verPedido(o, s);
  exige(o.estado !== 'pagado', 'Este pedido ya está pagado.', 409, 'YA_PAGADO');
  exige(o.estado !== 'cancelado', 'Este pedido ya no está disponible.', 409);
  exige(v.pagable, o.prescription_id ? 'Este pedido ya no se puede pagar: tu receta venció. Agenda un seguimiento con tu médico.' : 'Esta recomendación ya venció. Agenda un seguimiento con tu médico.', 409);
  let cp: string | null = null;
  if (o.tipo !== 'laboratorio' && !esServicio(o)) {
    cp = String(b.cp || o.cp || '').trim();
    exige(zonaDe(cp), FUERA, 400, 'FUERA_DE_ZONA');
  }
  if (o.package_id) {
    const p = ok(await db.from('tele_packages').select('*').eq('id', o.package_id).single()) as J;
    const prob = problemaPaquete(p, await articulosPaquete(p.id));
    exige(!prob, 'Este paquete no está disponible por el momento. Escríbenos y te ayudamos.', 409);
  } else if (o.tipo !== 'laboratorio') {
    for (const r of o.renglones) {
      const { data: i } = await db.from('inventory').select('quantity').eq('id', r.inventory_id).single();
      exige((i?.quantity || 0) >= r.cantidad, `Ya no tenemos suficiente de ${r.name}. Arma tu pedido de nuevo.`, 409);
    }
  }
  exige(b.total === undefined || Number(b.total) === Number(o.total), 'El total cambió. Actualiza la página y revísalo antes de pagar.', 409);
  // Consent is worth nothing if the patient saw other terms (page left open since yesterday, price changed).
  exige(!b.renovar || (v.renovacion && b.texto === v.renovacion.texto), 'Los datos del programa mensual cambiaron. Actualiza la página y revísalos antes de pagar.', 409);
  const renovar = !!b.renovar;
  const acepto = { consentimiento_texto: renovar ? v.renovacion.texto : null, consentimiento_at: renovar ? new Date().toISOString() : null, consentimiento_ip: renovar ? ip : null };
  if (o.stripe_payment_intent) {
    const pi = await stripe('GET', 'payment_intents/' + o.stripe_payment_intent);
    if (pi.status === 'succeeded') { await finalizarPago(o, pi); throw new Falla('Este pedido ya está pagado.', 409, 'YA_PAGADO'); }
    exige(pi.status !== 'processing', 'Tu pago se está procesando. Espera un momento.', 409);
    if (pi.status !== 'canceled') {
      if (o.renovar === renovar && pi.amount === Math.round(o.total * 100)) {
        const { data: sigue } = await db.from('tele_orders').update({ cp, estado: 'por_pagar', ...acepto }).eq('id', o.id).in('estado', ['recomendado', 'por_pagar', 'rechazado']).select('id').maybeSingle();
        exige(sigue, 'Tu médico cambió la recomendación. Revísala de nuevo.', 409);
        return { client_secret: pi.client_secret, total: Number(o.total) };
      }
      await stripe('POST', `payment_intents/${pi.id}/cancel`);
    }
  }
  let cliente = o.stripe_customer_id;
  if (renovar && !cliente) cliente = (await stripe('POST', 'customers', { ...(email ? { email } : {}), 'metadata[origen]': 'telesalud' }, 'tele-cus-' + o.id)).id;
  const pi = await stripe('POST', 'payment_intents', {
    amount: String(Math.round(o.total * 100)), currency: 'mxn', 'allowed_payment_method_types[]': 'card',
    description: `Farmacia Apolo pedido T-${o.folio}`, 'metadata[tele_order]': o.id,
    ...(renovar ? { customer: cliente, setup_future_usage: 'off_session' } : {}),
  });
  // The doctor may have replaced this recommendation meanwhile: never revive a cancelled order.
  const { data: vivo } = await db.from('tele_orders').update({
    cp, estado: 'por_pagar', renovar, stripe_payment_intent: pi.id, stripe_customer_id: cliente || null, ...acepto,
  }).eq('id', o.id).in('estado', ['recomendado', 'por_pagar', 'rechazado']).select('id').maybeSingle();
  if (!vivo) { await stripe('POST', `payment_intents/${pi.id}/cancel`).catch(() => {}); throw new Falla('Tu médico cambió la recomendación. Revísala de nuevo.', 409); }
  return { client_secret: pi.client_secret, total: Number(o.total) };
};

// Idempotent: the browser, the doctor's poll and the cron can all call it.
export const finalizarPago = async (o: J, pi: J): Promise<boolean> => {
  if (pi.status !== 'succeeded') return false;
  exige(pi.metadata?.tele_order === o.id && pi.currency === 'mxn', 'El pago no corresponde a este pedido', 409);
  const nuevo = ok<boolean>(await db.rpc('tele_marcar_pagado', { p_order: o.id, p_intent: pi.id, p_monto: pi.amount_received / 100 }));
  const act = ok(await db.from('tele_orders').select('*').eq('id', o.id).single()) as J;
  if (nuevo && act.tipo === 'paquete') {
    const { data: otros } = await db.from('tele_orders').select('*').eq('consult_id', act.consult_id).eq('tipo', 'paquete').neq('id', act.id).in('estado', ['recomendado', 'por_pagar', 'rechazado']);
    for (const x of otros || []) await anularPendiente(x).catch(() => {});
  }
  if (act.renovar && !act.subscription_id && act.tipo === 'paquete' && pi.payment_method && pi.customer) {
    const p = ok(await db.from('tele_packages').select('dias').eq('id', act.package_id).single()) as J;
    const rx = act.prescription_id ? ok(await db.from('prescriptions').select('expires_at,prescription_date').eq('id', act.prescription_id).single()) as J : null;
    const { data: ya } = await db.from('tele_subscriptions').select('id').eq('consult_id', act.consult_id).eq('package_id', act.package_id).eq('estado', 'activa').maybeSingle();
    const sub = ya || ok(await db.from('tele_subscriptions').insert({
      org_id: act.org_id, consult_id: act.consult_id, customer_id: act.customer_id, package_id: act.package_id, prescription_id: act.prescription_id,
      precio: act.subtotal, dias: p.dias, proximo_cobro: new Date(Date.now() + p.dias * 864e5).toISOString(), vence: rx ? vigencia(rx) : sumaDias(hoyMx(), 180),
      stripe_customer_id: pi.customer, stripe_payment_method: pi.payment_method,
      consentimiento_texto: act.consentimiento_texto, consentimiento_at: act.consentimiento_at, consentimiento_ip: act.consentimiento_ip,
    }).select('id').single()) as J;
    await db.from('tele_orders').update({ subscription_id: sub.id }).eq('id', act.id);
  }
  await Promise.all([correoPago(o.id), avisarPedido(o.id)]);
  return nuevo;
};

// "claim then send": the update decides who sends, so it is never sent twice.
export const correoPago = async (id: string) => {
  // No email yet (it is asked after the call): nothing is claimed, so it goes out as soon as there is one.
  const { data: de } = await db.from('tele_orders').select('tele_consults!inner(email)').eq('id', id).maybeSingle();
  if (!(de as J | null)?.tele_consults?.email) return;
  const { data: o } = await db.from('tele_orders').update({ correo_pago_at: new Date().toISOString() }).eq('id', id).eq('estado', 'pagado').is('correo_pago_at', null).select('*').maybeSingle();
  if (!o) return;
  const [{ data: c }, { count: videos }] = await Promise.all([
    db.from('tele_consults').select('email,estado').eq('id', o.consult_id).single(),
    db.from('tele_videos').select('id', { count: 'exact', head: true }).eq('activo', true).eq('oferta', o.oferta).or(`package_id.is.null${o.package_id ? `,package_id.eq.${o.package_id}` : ''}`),
  ]);
  const p = [`Recibimos tu pago de ${pesos(o.total)} MXN (pedido T-${o.folio}).`];
  if (o.tipo === 'laboratorio') p.push('Preséntate en nuestra sucursal de Cometa 4, San Antonio Zomeyucan, con tu número de pedido para tomar tus estudios.');
  else if (esServicio(o)) p.push('Tu paquete incluye tu consulta médica mensual y tus planes. No hay envío ni necesitas dar una dirección.');
  else p.push(`${ENTREGA_48}.`, o.direccion ? 'Estamos preparando tu pedido. Te avisaremos por correo cuando salga a tu domicilio.' : 'Falta tu dirección de entrega: agrégala para que podamos enviarlo.');
  const { data: paq } = o.package_id ? await db.from('tele_packages').select('incluye').eq('id', o.package_id).single() : { data: null };
  if (['paquete', 'renovacion'].includes(o.tipo) && conPlanes(paq?.incluye)) p.push(o.tipo === 'renovacion' ? 'Tu médico escribirá tus planes en tu consulta de este mes y te llegarán por correo.' : c?.estado === 'completada' ? 'Los planes que escriba tu médico te llegan por correo y los encuentras en tu enlace.' : 'Tu médico escribirá tus planes en tu consulta. Te llegarán por correo al terminar.');
  if (o.renovar) p.push(`Elegiste el programa mensual: ${pesos(o.subtotal)} MXN cada mes. Te avisaremos al menos 5 días antes de cada cobro y puedes cancelar cuando quieras desde tu enlace.`);
  if (videos) p.push('En tu enlace también encontrarás videos de orientación para tu tratamiento.');
  p.push(esServicio(o) ? `Si cambias de opinión, puedes pedir la devolución completa dentro de los ${DIAS_REEMBOLSO} días después de tu pago.` : 'Si cambias de opinión, te devolvemos el total mientras tu pedido no haya salido de la farmacia. Después del envío no hay devoluciones en medicamentos.');
  await correo(c!.email, `Pedido T-${o.folio} confirmado`, { titulo: '¡Gracias! Tu pago quedó listo', parrafos: p, boton: ['Ver mi pedido', await enlacePaciente(o.consult_id, 'pedidos')] });
};

export const dirLinea = (d: J) => `${d.calle} ${d.numero}${d.interior ? `, int. ${d.interior}` : ''}, Col. ${d.colonia}, ${d.alcaldia}, ${zonaDe(d.cp)?.estado || ''}, C.P. ${d.cp}`;
const lineasEntrega = (d: J) => [`Dirección: ${dirLinea(d)}`, `Recibe: ${d.recibe}. Teléfono: ${d.telefono}`, ...(d.referencias ? [`Referencias: ${d.referencias}`] : [])];
const INTERNO = 'Aviso interno con datos personales. No lo reenvíes.';
// Paid order: one email each to the owner, the doctor and whoever packs. The alert in the admin panel comes from
// tele_marcar_pagado. The maintenance job retries it if nothing could be sent.
export const avisarPedido = async (id: string) => {
  const { data: o } = await db.from('tele_orders').update({ aviso_pedido_at: new Date().toISOString() }).eq('id', id).eq('estado', 'pagado').is('aviso_pedido_at', null).select('*, customers(full_name,phone), tele_consults(es_prueba)').maybeSingle();
  if (!o) return;
  const s = await ajustes(); const { data: med } = await db.from('profiles').select('email').eq('id', o.doctor_id).maybeSingle();
  const mes = mesDe(o), envia = llevaProductos(o), pr = o.tele_consults?.es_prueba ? '[Prueba] ' : '';
  const plan = mes ? `Programa mensual, mes ${mes}` : 'Una sola vez', pac = o.customers?.full_name || '';
  const prod = (o.renglones || []).map((r: J) => `${r.cantidad} × ${r.name}`);
  const datos = [`Pedido: T-${o.folio}`, `Paquete: ${o.nombre}`, `Pago: ${pesos(o.total)} MXN. ${plan}`, `Paciente: ${pac}`];
  const falta = 'Falta la dirección: el paciente todavía no la escribe. Les avisamos en cuanto la guarde.';
  const listo = await Promise.all([
    correosPedido(s).then((l) => correo(l, `${pr}Pedido pagado T-${o.folio}${mes ? ` (mensual, mes ${mes})` : ''}`, { titulo: mes && mes > 1 ? 'Se cobró un pedido mensual' : 'Hay un pedido nuevo pagado', parrafos: [...datos, envia ? (o.direccion ? `Se envía a: ${dirLinea(o.direccion)}` : falta) : o.tipo === 'laboratorio' ? 'Son estudios: el paciente va a la sucursal.' : 'Es consulta y planes: no hay nada que enviar.'], boton: ['Ver pedidos', `${APP}/admin/orders`], pie: INTERNO })),
    med?.email ? correo(med.email, `${pr}Tu paciente pagó el pedido T-${o.folio}`, { titulo: mes && mes > 1 ? 'Tu paciente continúa su programa mensual' : 'Tu paciente pagó lo que le recomendaste', parrafos: [...datos, ...(o.tipo === 'renovacion' ? ['Este mes le toca su consulta y la actualización de sus planes, si su paquete los incluye.'] : [])], boton: ['Abrir mi panel', `${APP}/doctor/telesalud`], pie: INTERNO }) : false,
    o.tipo === 'laboratorio' || envia ? correosSurtido(s).then((l) => correo(l, `${pr}${envia ? 'Empacar y enviar' : 'Estudios en sucursal'}: pedido T-${o.folio}${mes ? ` (mensual, mes ${mes})` : ''}`, { titulo: envia ? (mes ? `Pedido mensual por empacar (mes ${mes})` : 'Pedido por empacar') : 'Un paciente viene por sus estudios', parrafos: [`Pedido: T-${o.folio}. ${plan}`, `Productos: ${prod.join('; ')}`, `Paciente: ${pac}`, ...(envia ? [...(o.direccion ? lineasEntrega(o.direccion) : [falta]), 'Hay que entregarlo en las próximas 48 horas.', ...((o.faltantes || []).length ? [`Falta existencia de: ${(o.faltantes as J[]).map((x) => `${x.name} (${x.faltan})`).join(', ')}`] : [])] : [])], boton: ['Abrir envíos', `${APP}/empaque`], pie: INTERNO })) : false,
  ]);
  if (!listo.some(Boolean)) await db.from('tele_orders').update({ aviso_pedido_at: null }).eq('id', o.id);
};
// The address came after the payment, or changed before it left.
export const avisarDireccion = async (o: J, antes: J | null) => {
  if (!o.aviso_pedido_at || (antes && JSON.stringify(Object.entries(antes).sort()) === JSON.stringify(Object.entries(o.direccion).sort()))) return;
  const { data: c } = await db.from('tele_consults').select('es_prueba').eq('id', o.consult_id).single(); const mes = mesDe(o);
  await correo(await correosSurtido(await ajustes()), `${c?.es_prueba ? '[Prueba] ' : ''}${antes ? 'Cambió la dirección' : 'Ya hay dirección'}: pedido T-${o.folio}`, { titulo: antes ? 'El paciente cambió la dirección' : 'Ya se puede enviar este pedido', parrafos: [`Pedido: T-${o.folio}.${mes ? ` Programa mensual, mes ${mes}` : ''}`, `Productos: ${(o.renglones || []).map((r: J) => `${r.cantidad} × ${r.name}`).join('; ')}`, ...lineasEntrega(o.direccion)], boton: ['Abrir envíos', `${APP}/empaque`], pie: INTERNO });
};

// Only while no refund is running. Not .or(): on an update the API checks it against the row AFTER the change.
// deno-lint-ignore no-explicit-any
export const sinReembolso = (q: any, o: J) => o.reembolso_estado === 'fallido' ? q.eq('reembolso_estado', 'fallido') : q.is('reembolso_estado', null);
export const reembolsar = async (o: J, quien: string | null): Promise<void> => {
  exige(o.estado === 'pagado', 'Este pedido no tiene un pago que devolver.', 409);
  // Lock first: once the refund starts the packer can no longer dispatch it.
  const { data: tomado } = await sinReembolso(db.from('tele_orders').update({ reembolso_estado: 'en_proceso', solicitud_reembolso_por: quien })
    .eq('id', o.id).eq('estado', 'pagado').in('entrega', ['por_empacar', 'empacado', 'en_sucursal', 'servicio']), o).select('id').maybeSingle();
  exige(tomado, 'Tu pedido ya salió de la farmacia y no se puede devolver.', 409);
  try {
    const r = await stripe('POST', 'refunds', { payment_intent: o.stripe_payment_intent, 'metadata[tele_order]': o.id }, 'tele-ref-' + o.id);
    exige(['succeeded', 'pending'].includes(r.status), 'El banco no aceptó la devolución. Escríbenos y lo resolvemos.', 502);
    const { error } = await db.rpc('tele_reembolsado', { p_order: o.id, p_refund: r.id });
    if (error) throw error;
  } catch (e) {
    await db.from('tele_orders').update({ reembolso_estado: 'fallido' }).eq('id', o.id).eq('reembolso_estado', 'en_proceso');
    throw e;
  }
  if (o.subscription_id) await db.from('tele_subscriptions').update({ estado: 'cancelada', cancelada_at: new Date().toISOString() }).eq('id', o.subscription_id).in('estado', ['activa', 'pago_fallido']);
  const { data: c } = await db.from('tele_consults').select('email').eq('id', o.consult_id).single();
  await correo(c!.email, `Devolución del pedido T-${o.folio}`, { titulo: 'Tu devolución está en camino', parrafos: [`Devolvimos ${pesos(o.total)} MXN a tu tarjeta. Tu banco puede tardar de 5 a 10 días hábiles en reflejarlo.`], boton: ['Ver mis pedidos', await enlacePaciente(o.consult_id, 'pedidos')] });
};

export const cancelarSuscripcion = async (sub: J) => {
  exige(['activa', 'pago_fallido'].includes(sub.estado), 'Tu renovación ya estaba cancelada.', 409);
  ok(await db.from('tele_subscriptions').update({ estado: 'cancelada', cancelada_at: new Date().toISOString() }).eq('id', sub.id).select('id').single());
  const { data: c } = await db.from('tele_consults').select('email').eq('id', sub.consult_id).single();
  await correo(c!.email, 'Cancelamos tu renovación automática', { titulo: 'Tu renovación quedó cancelada', parrafos: ['No haremos más cobros automáticos. Lo que ya pagaste se entrega con normalidad.', 'Puedes volver a contratar cuando quieras con tu médico.'], boton: ['Ver mi cuenta', await enlacePaciente(sub.consult_id, 'paquetes')] });
};

export const htmlReceta = (rx: J) => `<div style="border:1px solid #E3E8F2;border-radius:12px;padding:16px;margin:0 0 14px">
<p style="margin:0 0 8px;font-size:14px;color:#4A5578">Folio ${esc(rx.prescription_number)} · ${esc(rx.doctor_name)} · Cédula ${esc(rx.doctor_license_number)} · Vigente hasta el ${esc(fechaDia(vigencia(rx)))}</p>
${(rx.medications || []).map((m: J) => `<p style="margin:0 0 8px;font-size:15px;line-height:1.5"><strong>${esc(m.medication)}</strong><br>${esc([m.dosage, m.via, m.frequency, m.duration].filter(Boolean).join(' · '))}</p>`).join('')}
${rx.indicaciones ? `<p style="margin:8px 0 0;font-size:15px;line-height:1.5"><strong>Indicaciones:</strong> ${esc(rx.indicaciones)}</p>` : ''}</div>`;

export const htmlPlanes = (n: J | null) => ([['Tu plan de alimentación', n?.plan_alimentacion], ['Tu plan de ejercicio', n?.plan_ejercicio]] as [string, string | null][]).filter(([, x]) => x)
  .map(([t, x]) => `<div style="border:1px solid #E3E8F2;border-radius:12px;padding:16px;margin:0 0 14px"><p style="margin:0 0 8px;font-size:17px;font-weight:bold;color:#141B5E">${t}</p><p style="margin:0;font-size:15px;line-height:1.6">${esc(x).replace(/\r?\n/g, '<br>')}</p></div>`).join('');

// Receta, plans and payment link, when the visit ends. Waits for the patient's email if it is still missing
// (completarDatos calls it again), and goes out once more only if a receta or a plan is added later.
// forzar = the patient asked for it explicitly.
export const correoVisita = async (consultId: string, forzar = false): Promise<boolean> => {
  const { data: c } = await db.from('tele_consults').select('*').eq('id', consultId).maybeSingle();
  if (!c?.appointment_id || !c.email || (!forzar && c.estado !== 'completada')) return false;
  const [rxs, nota] = await Promise.all([recetasDe([c.appointment_id]), notaVigente(c.appointment_id)]);
  const planes = [nota?.plan_alimentacion, nota?.plan_ejercicio].filter(Boolean).join('\n\n');
  const lleva = { recetas: rxs.map((r) => r.id).sort(), planes: planes ? await sha256(planes) : '' };
  const antes: { recetas: string[]; planes: string } | null = c.correo_visita_contenido ? JSON.parse(c.correo_visita_contenido) : null;
  const rxNueva = !!antes && lleva.recetas.some((x) => !antes.recetas.includes(x)), planNuevo = !!antes && !!lleva.planes && lleva.planes !== antes.planes;
  if (!forzar && c.correo_visita_at && !rxNueva && !planNuevo) return false;
  let q = db.from('tele_consults').update({ correo_visita_at: new Date().toISOString(), correo_visita_contenido: JSON.stringify(lleva) }).eq('id', c.id);
  if (!forzar) q = c.correo_visita_at ? q.eq('correo_visita_at', c.correo_visita_at) : q.is('correo_visita_at', null);
  if (!(await q.select('id').maybeSingle()).data) return false; // another call is sending it
  const [{ data: med }, { data: pend }] = await Promise.all([
    db.from('profiles').select('full_name').eq('id', c.doctor_id).single(),
    db.from('tele_orders').select('*').eq('consult_id', c.id).in('estado', ['recomendado', 'por_pagar', 'rechazado']).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  const soloPlan = planNuevo && !rxNueva && !forzar;
  const p = [soloPlan ? `${med?.full_name || 'Tu médico'} escribió o actualizó tus planes.` : `Gracias por tu consulta con ${med?.full_name || 'nuestro médico'}.`];
  if (rxs.length) p.push('Aquí está tu receta con la firma electrónica de tu médico. Ábrela desde el botón para descargarla o imprimirla.');
  else if (!planes) p.push('En tu enlace puedes ver el resumen de tu atención y escribirle a tu médico.');
  if (planes) p.push('Abajo están los planes que tu médico escribió para ti. Si algo te hace sentir mal, deja de hacerlo y escríbele a tu médico; en una emergencia llama al 911.');
  if (pend?.prescription_id && rxs.length) p.push(`Tu médico te recomendó ${pend.nombre}. Si lo decides después, puedes pedirlo desde tu enlace mientras tu receta esté vigente (hasta el ${fechaDia(vigencia(rxs[0]))}).`);
  else if (pend?.tipo === 'paquete' && !pend.prescription_id) p.push(`Tu médico te recomendó ${pend.nombre}. Si lo decides después, puedes contratarlo desde tu enlace en los próximos 30 días.`);
  else if (rxs.length) p.push(`También puedes pedir tus medicamentos a domicilio en ${DONDE}, o surtir tu receta en la farmacia que prefieras.`);
  const bien = await correo(c.email, soloPlan ? 'Tus planes de Farmacia Apolo' : 'Tu consulta en Farmacia Apolo', { titulo: soloPlan ? 'Tus planes están listos' : rxs.length ? 'Tu receta está lista' : 'Gracias por tu consulta', parrafos: p, html: rxs.map(htmlReceta).join('') + htmlPlanes(nota), boton: ['Abrir mi consulta', await enlacePaciente(c.id, rxs.length ? 'recetas' : planes || pend?.tipo === 'paquete' ? 'paquetes' : '')] });
  // The mail provider refused it: put it back so the maintenance job tries again.
  if (!bien && !forzar) await db.from('tele_consults').update({ correo_visita_at: c.correo_visita_at, correo_visita_contenido: c.correo_visita_contenido }).eq('id', c.id);
  return bien;
};
