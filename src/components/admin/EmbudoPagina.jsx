import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { tele } from '@/lib/telesalud';
import { localDateString } from '@/lib/timezone';

// Steps and taps on /consulta (own tracking, table tele_eventos). Anonymous: people = browser tabs.
const PASOS = ['Abrieron la página', 'Vieron los horarios', 'Eligieron un horario', 'Empezaron a escribir sus datos', 'Enviaron su solicitud', 'Empezaron los datos del paciente', 'Completaron datos y consentimientos'];
const MOTIVO = { general: 'Enfermedad general', peso: 'Control de peso', cabello: 'Caída del cabello', piel: 'Acné y piel', hombre: 'Salud masculina', cronicos: 'Diabetes y presión', ninguno: 'ninguno' };
const CAMPO = { oferta: 'motivo', nombre: 'nombre', telefono: 'celular', email: 'correo', nacimiento: 'fecha de nacimiento', sexo: 'sexo', ubicacion: 'colonia y ciudad', firma: 'firma', tutor_nombre: 'nombre del tutor', tutor_parentesco: 'parentesco', tutor_id: 'identificación del tutor', tutor_presente: 'tutor presente' };
const FIJOS = { ver_medico_ahora: 'Ver a un médico ahora', cambiar_horario: 'Cambiar horario', enviar_contacto: 'Pedir mi cita', enviar_datos: 'Guardar mis datos', hacerlo_despues: 'Hacerlo después', algo_mas: '¿Te interesa algo más?', reintentar: 'Intentar de nuevo', documento: 'Leer un documento', llamar: 'Llamar a la farmacia', escribir_correo: 'Escribir un correo', cookies_aceptar: 'Cookies: Aceptar', cookies_rechazar: 'Cookies: Rechazar', turno_manana: 'Parte del día: Mañana', turno_tarde: 'Parte del día: Tarde', turno_noche: 'Parte del día: Noche', turno_madrugada: 'Parte del día: Madrugada', otro: 'Otro botón' };
const boton = (e) => {
  if (FIJOS[e]) return FIJOS[e];
  const [, k, v] = e.match(/^(dia|hora|motivo|tarjeta)_(.+)$/) || [];
  if (k === 'dia') return `Día: opción ${v}`;
  if (k === 'hora') return `Horario: ${v}:00 a ${v}:59`;
  if (k === 'motivo') return `Cambió el motivo a ${MOTIVO[v] || v}`;
  if (k === 'tarjeta') return `Tarjeta: ${MOTIVO[v] || v}`;
  if (e.startsWith('liga:')) return `Enlace: ${e.slice(5)}`;
  if (e.startsWith('pregunta:')) return `Pregunta: ${e.slice(9).replace(/-/g, ' ')}`;
  return e.replace(/^boton:/, 'Botón: ').replace(/-/g, ' ');
};
const problema = (e) => {
  const [k, a, b] = e.split(':');
  if (k === 'valida') return `Dato por corregir: ${CAMPO[a] || (a.startsWith('c_') ? 'consentimientos' : a)}`;
  if (k === 'js') return `Falla de la página (${a}, línea ${b})`;
  if (b === 'horario_ocupado') return 'El horario se acababa de ocupar';
  return `${{ inicio: 'No cargaron los horarios', reservar: 'No se guardó la solicitud', contacto: 'No se guardó la solicitud', datos: 'No se guardaron los datos del paciente', lista: 'No se guardó el contacto' }[a] || a} (${b === 'RED' || b === 'red' ? 'sin internet' : b})`;
};
const seg = (ms) => ms == null ? 'Sin datos' : `${(ms / 1000).toLocaleString('es-MX', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} s`;
const Tabla = ({ titulo, cabeza, filas, vacio }) => <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5"><h2 className="font-bold text-slate-900 mb-2">{titulo}</h2>{!filas.length ? <p className="text-sm text-slate-500">{vacio}</p> : <table className="w-full text-sm"><thead className="text-slate-500"><tr>{cabeza.map((h, i) => <th key={h} className={`py-2 font-medium ${i ? 'text-right pl-4' : 'text-left'}`}>{h}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{filas.map((f) => <tr key={f[0]}>{f.map((x, i) => <td key={i} className={`py-2 ${i ? 'text-right pl-4 tabular-nums' : 'break-words'}`}>{x}</td>)}</tr>)}</tbody></table>}</section>;

const hace = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return localDateString(d); };
const EmbudoPagina = () => {
  const [f, setF] = useState({ desde: hace(6), hasta: hace(0), campana: '*' }); const [d, setD] = useState(null);
  useEffect(() => {
    let vivo = true; if (!f.desde || !f.hasta) return undefined;
    const pedir = () => tele('ad_pagina', { desde: f.desde, hasta: f.hasta, ...(f.campana === '*' ? {} : { campana: f.campana }) }).then((r) => vivo && setD(r)).catch((e) => vivo && toast.error(e.message));
    pedir(); const t = setInterval(pedir, 30000); return () => { vivo = false; clearInterval(t); };
  }, [f]);
  const rango = [['Hoy', 0, 0], ['Ayer', 1, 1], ['7 días', 6, 0], ['30 días', 29, 0]];
  const n = (d?.pasos || []).map((x) => Number(x.personas)); const total = n[0] || 0;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex rounded-md border border-slate-300 overflow-hidden" role="group" aria-label="Periodo">{rango.map(([t, a, z]) => { const si = f.desde === hace(a) && f.hasta === hace(z); return <button key={t} type="button" aria-pressed={si} className={`h-10 px-3 text-sm font-medium ${si ? 'bg-[#1E2A8A] text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`} onClick={() => setF({ ...f, desde: hace(a), hasta: hace(z) })}>{t}</button>; })}</div>
      <label className="text-sm text-slate-700">Desde<Input type="date" className="mt-1 w-40" max={f.hasta} value={f.desde} onChange={(e) => setF({ ...f, desde: e.target.value })} /></label>
      <label className="text-sm text-slate-700">Hasta<Input type="date" className="mt-1 w-40" min={f.desde} value={f.hasta} onChange={(e) => setF({ ...f, hasta: e.target.value })} /></label>
      <label className="text-sm text-slate-700">Campaña<select className="mt-1 block h-10 max-w-[260px] rounded-md border border-slate-300 bg-white px-2 text-sm" value={f.campana} onChange={(e) => setF({ ...f, campana: e.target.value })}><option value="*">Todas</option>{[...new Set([...(d?.campanas || []).map((c) => c.campana), ...(f.campana === '*' ? [] : [f.campana])])].map((c) => <option key={c} value={c}>{c || 'Sin campaña'}</option>)}</select></label>
    </div>
    {!d ? <p className="text-sm text-slate-500">Cargando…</p> : <>
      <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5"><h2 className="font-bold text-slate-900 mb-3">Hasta dónde llegan en la página de consulta</h2>
        {!total ? <p className="text-sm text-slate-500">Todavía no hay visitas medidas en este periodo.</p> : <ol className="space-y-3">{PASOS.map((t, i) => { const pct = Math.round((n[i] / total) * 100); const baja = i ? n[i - 1] - n[i] : 0; return <li key={t}><div className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm"><span className="font-medium text-slate-900">{i + 1}. {t}</span><span className="tabular-nums text-slate-700"><b className="text-slate-900">{n[i]}</b> ({pct}%){baja > 0 && <span className="text-slate-500"> · se fueron {baja} ({Math.round((baja / n[i - 1]) * 100)}%)</span>}</span></div><div className="mt-1 h-3 rounded bg-slate-100" aria-hidden="true"><div className="h-3 rounded bg-[#1E2A8A]" style={{ width: `${n[i] ? Math.max(pct, 1) : 0}%` }} /></div></li>; })}</ol>}
        <p className="text-xs text-slate-500 mt-4">Cada persona cuenta una vez, en el paso más lejano al que llegó. No incluye pruebas{d.rechazaron ? ` ni a ${d.rechazaron} que rechazó cookies` : ' ni a quien rechaza cookies'}. No guardamos nombres, teléfonos, correos ni lo que escriben.</p></section>
      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <Tabla titulo="Botones más tocados" cabeza={['Botón', 'Personas', 'Toques']} filas={d.botones.map((x) => [boton(x.elemento), x.personas, x.toques])} vacio="Todavía nadie ha tocado un botón." />
        <div className="space-y-4"><Tabla titulo="Errores" cabeza={['Qué pasó', 'Personas', 'Veces']} filas={d.errores.map((x) => [problema(x.elemento), x.personas, x.veces])} vacio="Sin errores en este periodo." />
          <Tabla titulo="Tiempo hasta ver los horarios" cabeza={['Medida', 'Tiempo']} filas={d.carga?.visitas ? [['La mitad de las visitas tarda menos de', seg(d.carga.mediana)], ['9 de cada 10 visitas tardan menos de', seg(d.carga.lentas)]] : []} vacio="Sin datos todavía." /></div>
      </div></>}
  </div>;
};
export default EmbudoPagina;
