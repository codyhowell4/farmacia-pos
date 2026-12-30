// Reminders for a patient who tapped «Ahora no» on the doctor's package and has not paid: three emails,
// 1, 3 and 7 days later, with an unsubscribe link. No package name, reason or price in the text.
import { correo, db, enlacePaciente, fechaDia, hacerToken, hoyMx, J, leerToken, ok, TZ, txt } from './lib.ts';
import { articulosPaquete, llevaProductos, opcionRenovacion, problemaPaquete, rxValida, vigencia, vigenciaOferta } from './pedidos.ts';

const DIAS = [1, 3, 7];
interface Datos { nombre: string; medico: string; hasta: string; mensual: boolean; productos: boolean }
// Copy for Cody's approval. docs/TELESALUD.md has the same text.
export const TEXTOS: ((d: Datos) => { asunto: string; titulo: string; parrafos: string[]; boton: string })[] = [
  (d) => ({ asunto: '¿Quieres inscribirte al programa que te recomendó tu médico?', titulo: 'Tu recomendación sigue disponible', boton: 'Ver mi recomendación', parrafos: [
    `Hola, ${d.nombre}. En tu consulta, ${d.medico} te recomendó un programa y preferiste pensarlo. Está bien, tú decides.`,
    `Si quieres inscribirte, puedes hacerlo hasta el ${d.hasta}. En tu enlace ves qué incluye y cuánto cuesta.`,
    '¿Tienes dudas? Escríbele a tu médico desde el mismo enlace, en Mensajes.'] }),
  (d) => ({ asunto: '¿Te ayudamos a decidir?', titulo: '¿Quieres inscribirte?', boton: 'Quiero inscribirme', parrafos: [
    `Hola, ${d.nombre}. Todavía puedes contratar lo que te recomendó ${d.medico}.`,
    ...(d.mensual ? ['Puedes elegir el programa mensual o pagar solo una vez. Si eliges el mensual, cancelas cuando quieras.'] : []),
    ...(d.productos ? ['Tus productos llegan en las 48 horas después de tu pago, normalmente antes.'] : []),
    `Tienes hasta el ${d.hasta}.`] }),
  (d) => ({ asunto: 'Último recordatorio de tu recomendación médica', titulo: 'Este es nuestro último recordatorio', boton: 'Ver mi recomendación', parrafos: [
    `Hola, ${d.nombre}. Lo que te recomendó ${d.medico} sigue disponible hasta el ${d.hasta}.`,
    'Si quieres inscribirte, entra a tu enlace. Si no te interesa, no tienes que hacer nada: ya no te escribiremos sobre esto.'] }),
];

export const seguirOfertas = async (s: J) => {
  const hora = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  if (!s.seguimiento_activo || hora < 9 || hora >= 20) return;
  const ahora = Date.now(); const iso = (ms: number) => new Date(ms).toISOString();
  const l = ok(await db.from('tele_orders').select('*, tele_consults!inner(id,email,customer_id,doctor_id,es_menor,menor_at)').eq('tipo', 'paquete').in('estado', ['rechazado', 'por_pagar'])
    .lt('seguimiento_n', DIAS.length).lt('rechazado_at', iso(ahora - DIAS[0] * 864e5)).gt('rechazado_at', iso(ahora - 40 * 864e5)).or(`seguimiento_at.is.null,seguimiento_at.lt.${iso(ahora - 20 * 36e5)}`)
    .not('tele_consults.email', 'is', null).is('tele_consults.menor_at', null).eq('tele_consults.es_menor', false).order('rechazado_at').limit(100)) as J[];
  for (const o of l) {
    if (ahora < Date.parse(o.rechazado_at) + DIAS[o.seguimiento_n] * 864e5) continue;
    try { await seguir(o, o.tele_consults, s); } catch (e) { console.error('[telesalud] seguimiento', (e as Error)?.message || e); } // one bad row must not stop the rest
  }
};

const seguir = async (o: J, c: J, s: J) => {
  // The same person can have more than one patient record: look by address.
  const { data: cs } = await db.from('tele_consults').select('customer_id').eq('email', c.email); const ids = [...new Set([c.customer_id, ...(cs || []).map((x) => x.customer_id)])];
  const [baja, opt, pagado, nueva, paq, rx] = await Promise.all([
    db.from('tele_correo_bajas').select('email').eq('email', String(c.email).toLowerCase()).maybeSingle(),
    db.from('customers').select('id').in('id', ids).eq('marketing_opt_out', true).limit(1),
    db.from('tele_orders').select('id').in('customer_id', ids).in('tipo', ['paquete', 'renovacion']).eq('estado', 'pagado').gt('pagado_at', o.created_at).limit(1),
    db.from('tele_orders').select('id').in('customer_id', ids).eq('tipo', 'paquete').neq('estado', 'cancelado').gt('created_at', o.created_at).limit(1), // only the latest offer
    db.from('tele_packages').select('*').eq('id', o.package_id).single(),
    o.prescription_id ? db.from('prescriptions').select('*').eq('id', o.prescription_id).single() : { data: null, error: null },
  ]).then((r) => r.map((x) => ok(x as J) ?? null)) as [J | null, J[], J[], J[], J, J | null];
  const hasta = vigenciaOferta(o, rx);
  if (baja || opt.length || pagado.length || nueva.length || hoyMx() > hasta || (o.prescription_id && !rxValida(rx))) {
    await db.from('tele_orders').update({ seguimiento_n: DIAS.length }).eq('id', o.id); return; // over for good
  }
  if (Number(paq.precio) !== Number(o.subtotal) || problemaPaquete(paq, await articulosPaquete(paq.id))) return; // cannot be bought today
  // Claim first: an overlapping run cannot send it twice.
  const { data: mio } = await db.from('tele_orders').update({ seguimiento_n: o.seguimiento_n + 1, seguimiento_at: new Date().toISOString() }).eq('id', o.id).eq('seguimiento_n', o.seguimiento_n).in('estado', ['rechazado', 'por_pagar']).select('id').maybeSingle();
  if (!mio) return;
  const [{ data: cli }, { data: med }] = await Promise.all([db.from('customers').select('full_name').eq('id', o.customer_id).single(), db.from('profiles').select('full_name').eq('id', c.doctor_id || o.doctor_id).maybeSingle()]);
  const t = TEXTOS[o.seguimiento_n]({ nombre: txt(cli?.full_name).split(' ')[0], medico: med?.full_name || 'tu médico', hasta: fechaDia(hasta), productos: llevaProductos(o), mensual: !!opcionRenovacion(o, paq, rx ? vigencia(rx) : null, s) });
  const bien = await correo(c.email, t.asunto, { titulo: t.titulo, parrafos: t.parrafos, boton: [t.boton, await enlacePaciente(c.id, 'paquetes')], pie: 'Recibes este correo porque tu médico te hizo una recomendación en tu consulta. El enlace es personal: no lo compartas.', baja: await hacerToken('b', c.id) });
  if (!bien) await db.from('tele_orders').update({ seguimiento_n: o.seguimiento_n, seguimiento_at: o.seguimiento_at }).eq('id', o.id);
};

// Stops these reminders and marks the patient as not wanting promotions. Receipts, recetas and charge notices still go out.
export const darBaja = async (token: string) => {
  const { id } = await leerToken(token, ['b']);
  const c = ok(await db.from('tele_consults').select('email,customer_id').eq('id', id).single()) as J;
  if (c.email) ok(await db.from('tele_correo_bajas').upsert({ email: String(c.email).toLowerCase() }, { onConflict: 'email', ignoreDuplicates: true }).select('email'));
  ok(await db.from('customers').update({ marketing_opt_out: true }).eq('id', c.customer_id).select('id'));
  return { ok: true };
};
