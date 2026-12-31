// Leads: people to call and book. Contact data and reason only, nothing clinical.
import { correoValido, db, exige, Falla, hacerToken, J, limite, ok, sha256, telValido, txt, uuid, Usuario } from './lib.ts';
import { avisarCita } from './citas.ts';
import { avisarAdmins } from './paciente.ts';

const MAXIMO = 10; // the limit itself is in tele_lead_accion
const ERRORES: J = {
  TOMADO: 'Otro médico lo tomó primero.', SIN_TOMAR: 'Este prospecto ya no es tuyo. Actualizamos la lista.', MAXIMO: `Ya tienes ${MAXIMO} prospectos, el máximo a la vez. Agenda una cita o libera uno para tomar otro.`, NO_INTERESA: 'Esta persona dijo que no le interesa.', MEDICO_NO_VALIDO: 'Elige un médico aprobado de telesalud.', YA_TIENE_CITA: 'Esta persona ya tiene una cita.',
  YA_PASO: 'Elige una hora con al menos 15 minutos de anticipación.', MUY_LEJOS: 'La cita debe ser dentro de un año.', MEDICO_OCUPADO: 'Ya tienes una cita a esa hora. Elige otra.',
  MEDICO_NO_APROBADO: 'Tu cuenta todavía no está aprobada para ver pacientes.', NO_EXISTE: 'Ya no encontramos a esta persona. Actualiza la lista.',
};
const falla = (e: J) => { const k = Object.keys(ERRORES).find((x) => String(e.message).includes(x)); if (!k) throw e; throw new Falla(ERRORES[k], 409, k); };
const ESTADOS = ['llamado', 'no_contesto', 'llamar_despues', 'no_interesa'];
const mover = async (u: Usuario, lead: unknown, accion: string, valor: string | null = null, admin = false) => {
  const { error } = await db.rpc('tele_lead_accion', { p_org: u.org_id, p_lead: uuid(lead), p_quien: u.id, p_admin: admin, p_accion: accion, p_valor: valor });
  if (error) falla(error); return { ok: true };
};
export const estadoLead = async (u: Usuario, lead: unknown, g: unknown, admin = false) => { exige(!g || ESTADOS.includes(String(g)), 'Estado no válido'); return await mover(u, lead, 'estado', g ? String(g) : null, admin); };
const lista = async (u: Usuario, doctor: string | null) => { // PostgREST answers at most 1000 rows at a time
  const r: J[] = []; for (let i = 0; i < 10; i++) { const x = ok(await db.rpc('tele_leads_lista', { p_org: u.org_id, p_doctor: doctor }).range(i * 1000, i * 1000 + 999)) as J[]; r.push(...x); if (x.length < 1000) break; }
  return r;
};
const ofertas = async () => ok(await db.from('tele_offers').select('slug,nombre').eq('activo', true).order('orden')) as J[];

const historia = async (u: Usuario, lead: unknown, doctor: string | null) => { const { data, error } = await db.rpc('tele_lead_historia', { p_org: u.org_id, p_lead: uuid(lead), p_doctor: doctor }); if (error) falla(error); return { historia: data }; };

export const leadsMedico = async (accion: string, u: Usuario, b: J): Promise<J | null> => {
  switch (accion) {
    case 'dr_leads': return { yo: u.id, maximo: MAXIMO, ahora: new Date().toISOString(), leads: await lista(u, u.id), motivos: await ofertas() };
    case 'dr_lead_historia': return await historia(u, b.lead, u.id);
    case 'dr_lead_tomar': return await mover(u, b.lead, 'tomar');
    case 'dr_lead_soltar': return await mover(u, b.lead, 'soltar');
    case 'dr_lead_contacto': return await mover(u, b.lead, 'contacto', b.via === 'whatsapp' ? 'whatsapp' : 'llamada');
    case 'dr_lead_nota': { const n = txt(b.nota, 300); exige(n, 'Escribe la nota'); return await mover(u, b.lead, 'nota', n); }
    case 'dr_lead_estado': return await estadoLead(u, b.lead, b.estado);
    case 'dr_lead_agendar': {
      const email = correoValido(b.email);
      exige(/^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha)) && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.hora)), 'Elige la fecha y la hora de la cita');
      const inicio = new Date(`${b.fecha}T${b.hora}:00-06:00`); exige(!Number.isNaN(inicio.getTime()) && new Date(inicio.getTime() - 6 * 36e5).toISOString().slice(0, 10) === b.fecha, 'Revisa la fecha de la cita'); // Mexico City has no DST
      const of = (await ofertas()).find((o) => o.slug === b.oferta); exige(of, 'Elige el motivo de la consulta');
      await limite('tele-lead', u.id, 40, 60); const id = crypto.randomUUID();
      const { error } = await db.rpc('tele_agendar_lead', { p_org: u.org_id, p_lead: uuid(b.lead), p_doctor: u.id, p_inicio: inicio.toISOString(), p_email: email, p_oferta: of!.slug, p_id: id, p_token_hash: await sha256(await hacerToken('n', id)) });
      if (error) falla(error);
      // The visit exists from here on: a failed email must not look like a failed booking.
      try { await avisarAdmins(await avisarCita(id, 'nueva')); } catch (e) { console.error('[telesalud] cita de lead sin aviso', (e as Error).message); }
      const c = ok(await db.from('tele_consults').select('correo_paciente').eq('id', id).single()) as J;
      return { programada: inicio.toISOString(), correo: c.correo_paciente === 'enviado' };
    }
  }
  return null;
};

// ── Uploaded lists ────────────────────────────────────────────
const plano = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const telLista = (v: unknown) => telValido(String(v ?? '').replace(/\D/g, '').replace(/^(044|045|01)(?=\d{10}$)/, ''));
// dd/mm/yyyy (also with 2-digit year) or yyyy-mm-dd, with or without a time after it. Noon in Mexico City.
export const fechaLista = (v: unknown): string | null => {
  const s = txt(v, 40); if (!s) return null;
  const a = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ,].*)?$/), d = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:[ ,].*)?$/);
  exige(a || d, 'La fecha debe ser día/mes/año');
  const [y, m, x] = a ? [+a[1], +a[2], +a[3]] : [+d![3] + (d![3].length === 2 ? 2000 : 0), +d![2], +d![1]]; const f = new Date(Date.UTC(y, m - 1, x, 18));
  exige(f.getUTCMonth() === m - 1 && f.getUTCDate() === x && y >= 2020, 'La fecha debe ser día/mes/año'); exige(f.getTime() < Date.now() + 864e5, 'La fecha está en el futuro');
  return f.toISOString();
};
const revisar = async (u: Usuario, filas: unknown) => {
  exige(Array.isArray(filas) && filas.length, 'No encontramos personas en la lista.'); exige((filas as J[]).length <= 1000, 'Sube hasta 1,000 personas a la vez.');
  const of = await ofertas(), vistos = new Set<string>();
  const r = (filas as J[]).map((f) => {
    const x: J = { nombre: txt(f?.nombre, 120), telefono: txt(f?.telefono, 30), email: txt(f?.correo, 160) || null, motivo: txt(f?.motivo, 120) || null, origen: txt(f?.origen, 60) || null, fecha: null, resultado: 'nueva', detalle: '' };
    try {
      exige(x.nombre, 'Falta el nombre'); x.telefono = telLista(x.telefono); x.fecha = fechaLista(f?.fecha);
      if (/\breto\b/.test(plano(x.origen) + ' ' + plano(x.motivo))) return { ...x, resultado: 'reto', detalle: 'Los participantes del Reto Apolo no van aquí' };
      if (x.email) { try { x.email = correoValido(x.email); } catch { x.email = null; x.detalle = 'Correo no válido: se guarda sin correo'; } }
      x.oferta = of.find((o) => plano(o.slug) === plano(x.motivo) || plano(o.nombre) === plano(x.motivo))?.slug || null;
      if (vistos.has(x.telefono)) return { ...x, resultado: 'repetida', detalle: 'Celular repetido en la lista' };
      vistos.add(x.telefono); return x;
    } catch (e) { if (!(e instanceof Falla)) throw e; return { ...x, resultado: 'error', detalle: e.message }; }
  });
  const ya = new Set((ok(await db.rpc('tele_leads_conocidos', { p_org: u.org_id, p_telefonos: [...vistos] })) as string[]));
  return r.map((x) => x.resultado === 'nueva' && ya.has(x.telefono) ? { ...x, resultado: 'repetida', detalle: 'Ya lo tenemos registrado' } : x) as J[];
};

const medicos = async (u: Usuario) => (ok(await db.from('tele_doctors').select('profile_id,profiles!tele_doctors_profile_id_fkey!inner(full_name,org_id,role,deactivated_at)').eq('estado', 'aprobado').eq('profiles.org_id', u.org_id).eq('profiles.role', 'doctor').is('profiles.deactivated_at', null)) as J[]).map((d) => ({ id: d.profile_id, nombre: d.profiles.full_name }));
export const leadsAdmin = async (accion: string, u: Usuario, b: J): Promise<J | null> => {
  switch (accion) {
    case 'ad_leads': return { ahora: new Date().toISOString(), leads: await lista(u, null), medicos: await medicos(u) };
    case 'ad_lead_historia': return await historia(u, b.lead, null);
    case 'ad_lead_asignar': return await mover(u, b.lead, 'asignar', uuid(b.medico), true);
    case 'ad_lead_nota': { const n = txt(b.nota, 300); exige(n, 'Escribe la nota'); return await mover(u, b.lead, 'nota', n, true); }
    case 'ad_lead_soltar': return await mover(u, b.lead, 'soltar', null, true);
    case 'ad_leads_revisar': return { filas: (await revisar(u, b.filas)).map(({ oferta: _o, ...x }) => x) };
    case 'ad_leads_subir': { // checked again here; sends no email or message
      const n = (await revisar(u, b.filas)).filter((x) => x.resultado === 'nueva');
      return { guardadas: n.length ? ok(await db.rpc('tele_leads_importar', { p_org: u.org_id, p_quien: u.id, p_filas: n })) : 0 }; }
  }
  return null;
};
