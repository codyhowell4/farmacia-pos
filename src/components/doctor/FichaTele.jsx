import { Badge } from '@/components/ui/badge';
import { parseDateLocal } from '@/lib/timezone';
import { fechaHora } from '@/lib/telesalud';

export const SEXO = { M: 'Mujer', H: 'Hombre', O: 'Otro' };
const corta = (iso) => new Date(iso).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'short', year: 'numeric' });
export const Etiquetas = ({ c }) => (
  <span className="inline-flex flex-wrap gap-1.5">
    <Badge className={c.regresa ? 'bg-slate-100 text-slate-800 border-slate-200' : 'bg-emerald-100 text-emerald-900 border-emerald-200'}>{c.regresa ? 'Paciente que regresa' : 'Paciente nuevo'}</Badge>
    {c.seguimiento && <Badge className="bg-indigo-100 text-indigo-900 border-indigo-200">Seguimiento</Badge>}
  </span>
);
const Dato = ({ t, children, ancho }) => <div className={ancho ? 'col-span-2' : ''}><dt className="text-xs text-slate-500">{t}</dt><dd className="text-slate-900 break-words">{children || 'Sin registro'}</dd></div>;
const alergias = (l) => {
  if (!Array.isArray(l) || !l.length) return '';
  const si = l.filter((a) => a?.status !== 'denied').map((a) => (a.value ? `${a.label}: ${a.value}` : a.label)).filter(Boolean);
  return si.length ? si.join('; ') : 'Niega alergias';
};
const medida = (m, u) => (m ? `${m.valor} ${u}${m.fecha ? ` (${corta(m.fecha)})` : ''}` : '');

/** What we know about the patient, beside the call. c: live summary, f: dr_ficha (loaded once). */
const FichaTele = ({ c, f }) => {
  const al = f ? alergias(f.alergias) : '';
  return (
    <section className="bg-white rounded-xl border border-slate-200 p-4 space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-slate-900 text-base">{c.oferta}</h3><Etiquetas c={c} /></div>
      {c.adicionales?.length > 0 && <p><span className="font-medium">También le interesa:</span> {c.adicionales.join(', ')}</p>}
      <p><span className="font-medium">En sus palabras:</span> {c.motivo || (c.rapida && c.datos_pendientes ? 'No se le pidió antes de la llamada. Pregúntale el motivo.' : 'No escribió nada.')}</p>
      {c.rapida && c.datos_pendientes && <p className="rounded-lg bg-slate-50 border border-slate-200 p-2 text-slate-700">Aceptó la consulta por video y el aviso de privacidad, y declaró tener 18 años o más. Su fecha de nacimiento, ubicación y los demás consentimientos se le piden al terminar la llamada.</p>}
      {c.tutor && <p className="text-amber-800 font-medium">Menor de edad. Tutor presente: {c.tutor}</p>}
      {al && al !== 'Niega alergias' && <p className="rounded-lg bg-red-50 border border-red-200 text-red-800 p-2"><b>Alergias:</b> {al}</p>}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Dato t="Edad">{c.paciente.edad != null ? `${c.paciente.edad} años` : ''}</Dato><Dato t="Sexo">{SEXO[c.paciente.sexo]}</Dato>
        {f && <><Dato t="Nacimiento">{f.nacimiento ? parseDateLocal(f.nacimiento).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' }) : ''}</Dato>
          <Dato t="Cita">{c.programada ? fechaHora(c.programada) : 'Sin cita, entró a la espera'}</Dato></>}
        <Dato t={c.seguimiento ? 'Se conectó desde (última vez)' : 'Se conecta desde'} ancho>{c.ubicacion || (c.rapida && c.datos_pendientes ? 'Pregúntale al inicio: colonia y ciudad' : '')}</Dato>
        {f && <><Dato t="Teléfono"><a className="underline" href={`tel:${f.telefono}`}>{f.telefono}</a></Dato><Dato t="Correo">{f.email}</Dato>
          <Dato t="Talla">{medida(f.talla, 'cm')}</Dato><Dato t="Peso">{medida(f.peso, 'kg')}</Dato>
          {(!al || al === 'Niega alergias') && <Dato t="Alergias">{al}</Dato>}
          <Dato t="Anuncio">{f.anuncio ? [f.anuncio.campana, f.anuncio.fuente].filter(Boolean).join(' · ') : 'Sin anuncio'}</Dato></>}
      </dl>
      {!f ? <p className="text-slate-500">Cargando expediente…</p> : <>
        <div><h4 className="font-semibold text-slate-900 mb-1">Consentimientos</h4>
          {!f.consentimientos.length ? <p className="text-amber-800">No hay consentimientos firmados.</p> : <ul className="space-y-1">{f.consentimientos.map((x) => <li key={x.tipo} className={x.vigente ? 'text-slate-700' : 'text-red-800'}>{x.titulo}: {x.vigente ? `firmado${x.firmado ? ` el ${corta(x.firmado)}` : ''}` : 'revocado'}</li>)}</ul>}</div>
        <div><h4 className="font-semibold text-slate-900 mb-1">Consultas anteriores</h4>
          {!f.visitas.length ? <p className="text-slate-600">Es su primera consulta con nota.</p> : <ul className="divide-y divide-slate-100">{f.visitas.map((v) => (
            <li key={v.id} className="py-2"><p className="font-medium">{corta(v.fecha)} · {v.video ? 'Video' : 'En sucursal'}{v.medico ? ` · ${v.medico}` : ''}</p>
              <p className="whitespace-pre-wrap"><span className="text-slate-500">Diagnóstico:</span> {v.diagnostico || 'Sin registro'}</p><p className="whitespace-pre-wrap"><span className="text-slate-500">Plan:</span> {v.plan || 'Sin registro'}</p>{[['Plan de alimentación', v.plan_alimentacion], ['Plan de ejercicio', v.plan_ejercicio]].filter(([, x]) => x).map(([k, x]) => <details key={k}><summary className="cursor-pointer text-[#1E2A8A]">{k}</summary><p className="whitespace-pre-wrap">{x}</p></details>)}</li>))}</ul>}</div>
      </>}
    </section>
  );
};
export default FichaTele;
