// Emails around a booked video visit. Never for test entries, cancelled visits or past times.
// Every email leaves a row in tele_correos (who, which one, for what time, accepted or refused), without the address.
import { ajustes, APP, Correo, db, enlacePaciente, enviarCorreo, fechaLarga, J, nombrePila, ok, todosAdmins, TZ } from './lib.ts';

export const CASILLA = 'Al entrar solo confirmas tu nombre y celular y marcas una casilla. Puedes hacerlo desde hoy.';
export const MENORES = 'Si el paciente es menor de 18 años, su madre, padre o tutor debe llenar sus datos en el enlace antes de la cita.';
const PANEL: [string, string] = ['Abrir mi panel', `${APP}/doctor/telesalud`], PIE_MEDICO = 'Aviso para médicos de Farmacia Apolo.';
const ENTRAR = 'Podrás entrar desde 10 minutos antes. Busca un lugar tranquilo, con buena luz y buen internet.';

type Tipo = 'confirmacion' | 'medico' | '24h' | '1h' | '5min' | 'sin_medico'; type Para = 'paciente' | 'medico' | 'admin';
export const cuando = (iso: string) => `${fechaLarga(iso)} (hora de la Ciudad de México)`;
const dia = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ms));
const esHoy = (iso: string) => dia(Date.parse(iso)) === dia(Date.now()); // a visit under 24 h away is today or tomorrow
export const vigenteCita = (c: J) => c.estado === 'agendada' && !c.es_prueba && !!c.programada && Date.parse(c.programada) > Date.now();
const visita = async (id: string) => ok(await db.from('tele_consults').select('*, customers(full_name)').eq('id', id).single()) as J;
const hola = (c: J, resto: string) => { const n = nombrePila(c.customers?.full_name || ''); return n ? `Hola, ${n}. ${resto}` : resto; };
const medicoDe = async (id: string | null): Promise<J | null> => id ? (await db.from('profiles').select('full_name,email').eq('id', id).maybeSingle()).data : null;

// Sends (a refused email is tried once more) and records the result: on the row already claimed, or on new ones.
export const enviar = async (c: J, tipos: Tipo[], para: Para, a: string | string[] | null | undefined, asunto: string, m: Correo, envio?: string): Promise<boolean> => {
  let r: { ok: boolean; id: string | null } = { ok: false, id: null }; const hay = Array.isArray(a) ? a.length > 0 : !!a;
  if (hay) { r = await enviarCorreo(a!, asunto, m); if (!r.ok) { await new Promise((z) => setTimeout(z, 1500)); r = await enviarCorreo(a!, asunto, m); } }
  const fila = { estado: r.ok ? 'enviado' : hay ? 'fallo' : 'sin_correo', proveedor_id: r.id, updated_at: new Date().toISOString() };
  const { error } = envio ? await db.from('tele_correos').update(fila).eq('id', envio)
    : await db.from('tele_correos').insert(tipos.map((tipo) => ({ org_id: c.org_id, consult_id: c.id, tipo, para, cita: c.programada, doctor_id: c.doctor_id, ...fila })));
  if (error) console.error('[telesalud] bitácora de correos', error.message); // the email is out already
  if (hay && !r.ok) console.error('[telesalud] correo de cita sin enviar', tipos.join(), para);
  return r.ok;
};
const botones = async (c: J): Promise<Pick<Correo, 'boton' | 'secundario'>> => ({ boton: ['Entrar a mi cita', await enlacePaciente(c.id, c.datos_pendientes ? 'datos' : '')], secundario: ['¿No puedes ese día? Cancelar mi cita', await enlacePaciente(c.id)] });
const faltan = (c: J) => c.datos_pendientes && !c.datos_despues ? [CASILLA, MENORES] : [];

// Booked, moved, or a follow-up. With a doctor already, the same email says who: no second one for that.
export const avisarCita = async (id: string, tipo: 'nueva' | 'movida' | 'seguimiento') => {
  const n = await visita(id); if (!vigenteCita(n)) return n;
  if (n.por_confirmar || !n.doctor_id) {
    const bien = await enviar(n, ['confirmacion'], 'paciente', n.email, tipo === 'movida' ? 'Tu cita por video tiene nuevo horario' : 'Guardamos tu cita por video', { titulo: hola(n, tipo === 'movida' ? 'Ya guardamos tu nuevo horario' : 'Ya guardamos tu horario'), parrafos: [`Tu cita por video es el ${cuando(n.programada)}.`, 'Estamos asignando a tu médico. En cuanto lo tengamos te mandamos otro correo con su nombre.', 'Con este enlace privado podrás entrar desde 10 minutos antes.', ...faltan(n)], ...await botones(n) });
    await db.from('tele_consults').update({ correo_paciente: bien ? 'enviado' : n.email ? 'fallo' : null }).eq('id', id); return n;
  }
  await db.from('tele_consults').update({ medico_avisado: n.doctor_id }).eq('id', id);
  const d = await medicoDe(n.doctor_id);
  const [bien] = await Promise.all([
    enviar(n, ['confirmacion', 'medico'], 'paciente', n.email, { nueva: 'Tu cita por video está confirmada', movida: 'Tu cita por video tiene nuevo horario', seguimiento: 'Tu cita de seguimiento' }[tipo], { titulo: hola(n, { nueva: 'Tu cita está confirmada', movida: 'Tu cita tiene nuevo horario', seguimiento: 'Tu médico agendó tu seguimiento' }[tipo]), parrafos: [`Te esperamos el ${cuando(n.programada)} con ${d?.full_name}.`, ENTRAR, ...faltan(n)], ...await botones(n) }),
    tipo !== 'seguimiento' ? enviar(n, ['medico'], 'medico', d?.email, tipo === 'movida' ? 'Cambió una cita por video' : 'Nueva cita por video', { titulo: tipo === 'movida' ? 'Una cita por video cambió de horario' : 'Tienes una nueva cita por video', parrafos: [`${cuando(n.programada)}.`], boton: PANEL, pie: PIE_MEDICO }) : null,
  ]);
  await db.from('tele_consults').update({ correo_paciente: bien ? 'enviado' : n.email ? 'fallo' : null }).eq('id', id); return n;
};

// The visit got its doctor, or another one. Without id: whatever changed and nobody was told.
export const avisarMedico = async (id?: string) => {
  const l = ok(await db.rpc('tele_reclama_medico', id ? { p_consult: id } : {})) as J[];
  for (const x of l) {
    const c = await visita(x.id), d = await medicoDe(c.doctor_id), otro = !!x.antes; if (!vigenteCita(c)) continue;
    await Promise.all([
      enviar(c, ['medico'], 'paciente', c.email, otro ? 'Cambió el médico de tu cita por video' : 'Ya tienes médico para tu cita por video', { titulo: hola(c, otro ? 'Te va a atender otro médico' : 'Tu cita está confirmada'), parrafos: [otro ? `Ahora te atenderá ${d?.full_name}. Tu horario sigue igual: ${cuando(c.programada)}.` : `Te atenderá ${d?.full_name} el ${cuando(c.programada)}.`, ENTRAR, ...faltan(c)], ...await botones(c) }),
      enviar(c, ['medico'], 'medico', d?.email, 'Nueva cita por video', { titulo: 'Tienes una nueva cita por video', parrafos: [`${cuando(c.programada)}.`], boton: PANEL, pie: PIE_MEDICO }),
    ]);
  }
  return l.length;
};

export const recordatorio24 = async () => {
  const l = ok(await db.rpc('tele_reclama_24h')) as J[];
  for (const x of l) {
    const c = await visita(x.consult_id), d = await medicoDe(c.doctor_id), hoy = esHoy(c.programada);
    if (x.para === 'paciente') await enviar(c, ['24h'], 'paciente', c.email, hoy ? 'Tu cita por video es hoy' : 'Tu cita por video es mañana', { titulo: hola(c, hoy ? 'Nos vemos hoy' : 'Nos vemos mañana'), parrafos: [`Tu cita es el ${cuando(c.programada)} con ${d?.full_name}.`, ENTRAR, ...faltan(c)], ...await botones(c) }, x.envio);
    else await enviar(c, ['24h'], 'medico', d?.email, hoy ? 'Tienes una cita por video hoy' : 'Tienes una cita por video mañana', { titulo: hoy ? 'Tienes una cita por video hoy' : 'Tienes una cita por video mañana', parrafos: [`${cuando(c.programada)}.`, 'En tu panel puedes ver los datos de la visita.'], boton: PANEL, pie: PIE_MEDICO }, x.envio);
  }
  return l.length;
};

export const alertaSinMedico = async () => {
  const l = ok(await db.rpc('tele_reclama_sin_medico')) as J[]; if (!l.length) return 0; const para = await todosAdmins(await ajustes());
  for (const x of l) {
    const c = await visita(x.consult_id);
    await enviar(c, ['sin_medico'], 'admin', para, `Falta asignar médico a una cita de ${esHoy(c.programada) ? 'hoy' : 'mañana'}`, { titulo: 'Una cita todavía no tiene médico', parrafos: [`Paciente: ${c.customers?.full_name || ''}`, `Horario: ${cuando(c.programada)}`, 'Faltan menos de 24 horas. Al asignar al médico, el paciente recibe su nombre por correo.'], boton: ['Asignar médico', `${APP}/admin/telesalud?ver=consultas&cita=${c.id}`], pie: 'Aviso interno con datos personales. No lo reenvíes.' }, x.envio);
  }
  return l.length;
};
