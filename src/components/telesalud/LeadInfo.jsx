// What doctors and admins both see of a lead: contact data, reason and follow-up. Nothing clinical.
// The server sends no phone or email to a doctor until they claim the lead.
import { fechaHora } from '@/lib/telesalud';

export const ESTADO_LEAD = { llamado: 'Llamado', no_contesto: 'No contestó', llamar_despues: 'Llamar después', no_interesa: 'No le interesa' };
const REGRESO = { cancelo: 'Canceló su cita', no_llego: 'No llegó a su cita', sin_confirmar: 'Su cita no se confirmó' };
export const telBonito = (t) => String(t).replace(/^(\d{2})(\d{4})(\d{4})$/, '$1 $2 $3');
export const filtrar = (l, q) => { const s = q.trim().toLowerCase(), n = s.replace(/\D/g, ''); return !s ? [...l] : l.filter((x) => x.nombre.toLowerCase().includes(s) || (n && (x.telefono || '').includes(n)) || (x.motivo || '').toLowerCase().includes(s)); };
// Counted from the server's clock, in case the phone's is wrong.
export const quedan = (vence, ahora) => {
  const m = Math.max(0, Math.floor((Date.parse(vence) - Date.parse(ahora)) / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  const u = (n, s) => `${n} ${s}${n === 1 ? '' : 's'}`; const partes = d ? [u(d, 'día'), h && `${h} h`] : h ? [u(h, 'hora')] : [u(m % 60, 'minuto')];
  const primero = d || h || m % 60; return { texto: `Te ${primero === 1 ? 'queda' : 'quedan'} ${partes.filter(Boolean).join(' y ')}`, poco: m < 720 };
};
const quien = (n) => n || 'alguien del equipo';

const LeadInfo = ({ x, children, contacto }) => (
  <div className="min-w-0 flex-1 space-y-0.5">
    <p className="flex flex-wrap items-center gap-2"><b className="break-words text-base text-slate-900">{x.nombre}</b>
      {x.regreso ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">{REGRESO[x.regreso]}</span> : x.quiere_ahora && <span className="rounded-full bg-[#1E2A8A] px-2 py-0.5 text-xs font-medium text-white">Quería consulta ahora</span>}
      {x.estado && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-800">{ESTADO_LEAD[x.estado]}</span>}</p>
    {(contacto || x.telefono) && <p className="tabular-nums text-slate-900">{contacto || telBonito(x.telefono)}</p>}
    <p className="text-sm text-slate-600">{x.motivo || 'Motivo sin indicar'} · {x.origen} · {fechaHora(x.fecha)}</p>
    <p className="text-sm text-slate-600">{x.contacto_at ? `${x.contacto_via === 'whatsapp' ? 'Último WhatsApp' : 'Última llamada'}: ${quien(x.contacto_por)}, ${fechaHora(x.contacto_at)}` : 'Nadie le ha llamado'}</p>
    {x.nota && <p className="break-words text-sm text-slate-900"><b>Nota:</b> {x.nota}</p>}
    {children}
  </div>
);

const HECHO = { tomo: 'Lo tomó', solto: 'Lo liberó', asigno: 'Lo asignó a', quito: 'Le quitó el responsable', llamada: 'Llamó', whatsapp: 'Abrió WhatsApp', estado: 'Marcó', nota: 'Nota', cita: 'Agendó cita' };
export const Historia = ({ h }) => (
  <div><p className="mb-1.5 text-sm font-medium text-slate-800">Llamadas y notas</p>
    {!h ? <p className="text-sm text-slate-600">Cargando…</p> : !h.length ? <p className="text-sm text-slate-600">Todavía no hay nada.</p>
      : <ol className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">{h.map((e, i) => <li key={`${e.created_at}${i}`} className="px-3 py-2 text-sm"><p className="break-words text-slate-900">{e.tipo === 'nota' ? e.texto : `${HECHO[e.tipo]}${e.tipo === 'estado' ? ` «${e.texto ? ESTADO_LEAD[e.texto] : 'Sin marcar'}»` : e.texto ? ` ${e.texto}` : ''}`}</p><p className="text-xs text-slate-600">{quien(e.por)} · {fechaHora(e.created_at)}</p></li>)}</ol>}
  </div>
);
export default LeadInfo;
