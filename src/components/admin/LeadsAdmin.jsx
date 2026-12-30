import { useCallback, useEffect, useState } from 'react';
import { Search, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import LeadInfo, { ESTADO_LEAD, filtrar, Historia, quedan, telBonito } from '@/components/telesalud/LeadInfo';
import { leerArchivo, leerLista } from '@/lib/leadsCsv';
import { tele } from '@/lib/telesalud';
import GestionCita from './GestionCita';

const OPCIONES = Object.entries(ESTADO_LEAD);
const Caja = ({ titulo, children }) => <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5"><h2 className="font-bold text-slate-900 mb-3">{titulo}</h2>{children}</section>;

const Lead = ({ x, medicos, ahora, cargar }) => {
  const [nota, setNota] = useState(null); const [h, setH] = useState(null); const [ver, setVer] = useState(false);
  const hacer = async (accion, c, ok) => { try { await tele(accion, { lead: x.id, ...c }); toast.success(ok); setNota(null); setVer(false); } catch (e) { toast.error(e.message); } finally { await cargar(); } };
  const dueno = (e) => { const m = e.target.value; if (m) hacer('ad_lead_asignar', { medico: m }, 'Prospecto asignado por 3 días'); else hacer('ad_lead_soltar', {}, 'Regresó a Disponibles'); };
  const historia = async () => { if (ver) return setVer(false); setH(null); setVer(true); try { setH((await tele('ad_lead_historia', { lead: x.id })).historia); } catch (e) { toast.error(e.message); setVer(false); } };
  return <li className="flex flex-wrap items-start gap-x-6 gap-y-3 py-4"><LeadInfo x={x} contacto={<><a className="font-medium text-[#1E2A8A] hover:underline" href={`tel:+52${x.telefono}`}>{telBonito(x.telefono)}</a>{x.email && <span className="ml-3 break-all text-slate-600">{x.email}</span>}</>}>{ver && <div className="pt-2"><Historia h={h} /></div>}</LeadInfo>
    <div className="w-full text-sm sm:w-80">
      {x.estado !== 'no_interesa' && <label className="block text-slate-700">Responsable<select className="mt-1 block h-10 w-full rounded-md border border-slate-300 bg-white px-2" value={x.tomado_id || ''} onChange={dueno}><option value="">Nadie: está en Disponibles</option>{medicos.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}{x.tomado_id && !medicos.some((m) => m.id === x.tomado_id) && <option value={x.tomado_id}>{x.tomado_por}</option>}</select></label>}
      {x.tomado_id && <p className="mt-1 text-slate-600">{quedan(x.vence_at, ahora).texto.replace(/^Te /, 'Le ')}</p>}
      <GestionCita c={{ ...x, gestion: x.estado }} cargar={cargar} id={{ lead: x.id }} opciones={OPCIONES} />
      {nota === null ? <div className="mt-2 flex flex-wrap items-center gap-4"><button type="button" className="min-h-[32px] text-[#1E2A8A] underline" onClick={() => setNota('')}>Agregar nota</button><button type="button" aria-expanded={ver} className="min-h-[32px] text-[#1E2A8A] underline" onClick={historia}>{ver ? 'Ocultar historial' : 'Ver historial'}</button>
        <label className="flex items-center gap-1.5 text-slate-600"><input type="checkbox" checked={false} onChange={() => window.confirm(`¿Marcar a ${x.nombre} como prueba? Deja de aparecer en esta lista.`) && hacer('ad_prueba', { es_prueba: true }, 'Marcado como prueba')} />Prueba</label></div>
        : <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (nota.trim()) hacer('ad_lead_nota', { nota }, 'Nota guardada'); else setNota(null); }}><Input autoFocus aria-label={`Nota de ${x.nombre}`} maxLength={300} value={nota} onChange={(e) => setNota(e.target.value)} /><Button size="sm" type="submit" className="h-10">Guardar</Button></form>}
    </div></li>;
};

const RESULTADO = { nueva: 'Se agrega', repetida: 'Se omite', reto: 'Se omite', error: 'Con error' };
const Subir = ({ cargar }) => {
  const [texto, setTexto] = useState(''); const [filas, setFilas] = useState(null); const [r, setR] = useState(null); const [va, setVa] = useState(false);
  const revisar = async (t) => { const l = leerLista(t); if (!l.length) return toast.error('No encontramos personas en la lista.'); setVa(true); try { setR((await tele('ad_leads_revisar', { filas: l })).filas); setFilas(l); } catch (e) { toast.error(e.message); } finally { setVa(false); } };
  const archivo = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (/\.xlsx?$/i.test(f.name)) return toast.error('Guarda el archivo de Excel como CSV, o copia y pega las filas.'); const t = await leerArchivo(f); setTexto(t); await revisar(t); };
  const guardar = async () => { setVa(true); try { const { guardadas } = await tele('ad_leads_subir', { filas }); toast.success(`${guardadas} ${guardadas === 1 ? 'persona agregada' : 'personas agregadas'}. No se envió ningún correo ni mensaje.`); setR(null); setFilas(null); setTexto(''); await cargar(); } catch (e) { toast.error(e.message); } finally { setVa(false); } };
  const n = (k) => (r || []).filter((x) => k.includes(x.resultado)).length;
  return <Caja titulo="Agregar una lista de prospectos">{!r ? <>
    <p className="text-sm text-slate-600">Pega las filas desde Excel o sube un CSV con estas columnas: nombre, telefono, correo, motivo, origen, fecha. Solo nombre y teléfono son obligatorios. No se envía ningún correo ni mensaje.</p>
    <p className="mt-1 text-sm text-slate-600">Sube solo a personas que pidieron que las contactemos. Los participantes del Reto Apolo no van aquí.</p>
    <Textarea aria-label="Pega aquí las filas" rows={5} className="mt-3 font-mono text-xs" placeholder={'nombre,telefono,correo,motivo,origen,fecha'} value={texto} onChange={(e) => setTexto(e.target.value)} />
    <div className="mt-3 flex flex-wrap gap-2"><Button disabled={va || !texto.trim()} onClick={() => revisar(texto)}>{va ? 'Revisando…' : 'Revisar lista'}</Button><Button asChild variant="outline"><label className="cursor-pointer"><Upload className="w-4 h-4 mr-2" />Subir CSV<input type="file" accept=".csv,.txt,.tsv,text/csv" className="sr-only" onChange={archivo} /></label></Button></div></>
    : <><p className="text-sm text-slate-800"><b>{n(['nueva'])} se agregan</b>, {n(['repetida', 'reto'])} se omiten, {n(['error'])} con error. Todavía no se guarda nada.</p>
      <div className="mt-3 max-h-96 overflow-auto rounded-md border border-slate-200"><table className="w-full text-sm"><thead className="sticky top-0 bg-slate-100 text-left text-slate-700"><tr>{['Resultado', 'Nombre', 'Teléfono', 'Correo', 'Motivo', 'Origen', 'Fecha'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{r.map((x, i) => <tr key={i}><td className="px-3 py-2 min-w-[150px]"><b className={x.resultado === 'nueva' ? 'text-emerald-700' : x.resultado === 'error' ? 'text-red-700' : 'text-slate-600'}>{RESULTADO[x.resultado]}</b>{x.detalle && <span className="block text-xs text-slate-600">{x.detalle}</span>}</td><td className="px-3">{x.nombre}</td><td className="px-3 whitespace-nowrap tabular-nums">{telBonito(x.telefono)}</td><td className="px-3">{x.email}</td><td className="px-3">{x.motivo}</td><td className="px-3">{x.origen}</td><td className="px-3 whitespace-nowrap">{x.fecha ? new Date(x.fecha).toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' }) : ''}</td></tr>)}</tbody></table></div>
      <div className="mt-3 flex flex-wrap gap-2"><Button disabled={va || !n(['nueva'])} onClick={guardar}>{va ? 'Guardando…' : `Agregar ${n(['nueva'])}`}</Button><Button variant="outline" disabled={va} onClick={() => { setR(null); setFilas(null); }}>Corregir lista</Button></div></>}</Caja>;
};

const LeadsAdmin = () => {
  const [d, setD] = useState(null); const l = d?.leads; const [q, setQ] = useState(''); const [e, setE] = useState(''); const [n, setN] = useState(50);
  const cargar = useCallback(() => tele('ad_leads').then((r) => setD(r)).catch((x) => toast.error(x.message)), []);
  useEffect(() => { cargar(); const t = setInterval(() => document.visibilityState === 'visible' && cargar(), 20000); return () => clearInterval(t); }, [cargar]);
  const f = filtrar((l || []).filter((x) => (e === '' ? x.estado !== 'no_interesa' : e === 'libres' ? !x.tomado_id && x.estado !== 'no_interesa' : e === 'tomados' ? !!x.tomado_id : e === 'sin' ? !x.estado : x.estado === e)), q);
  return <div className="space-y-4">
    <Caja titulo={`Prospectos por llamar: no tienen cita${l ? ` (${l.filter((x) => x.estado !== 'no_interesa').length})` : ''}`}>
      <p className="text-sm text-slate-600">Quienes dejaron sus datos en la página y no eligieron horario, más las listas que subas. Los médicos aprobados las ven en su menú Prospectos y las toman por 3 días, hasta 10 a la vez. Aquí puedes asignar (también si ya tiene 10), cambiar o quitar al responsable.</p>
      <div className="mt-3 flex flex-wrap gap-2"><select aria-label="Filtrar por estado" className="h-10 rounded-md border border-slate-300 bg-white px-2 text-sm" value={e} onChange={(x) => { setE(x.target.value); setN(50); }}><option value="">Todos por llamar</option><option value="libres">Disponibles</option><option value="tomados">Con responsable</option><option value="sin">Sin marcar</option>{OPCIONES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <div className="relative flex-1 min-w-[200px]"><Search className="absolute left-3 top-3 w-4 h-4 text-slate-500" /><Input aria-label="Buscar por nombre, celular o motivo" placeholder="Buscar" className="pl-9" value={q} onChange={(x) => setQ(x.target.value)} /></div></div>
      {!l ? <p className="mt-3 text-sm text-slate-500">Cargando…</p> : !f.length ? <p className="mt-3 text-sm text-slate-500">Nadie en esta lista por ahora.</p> : <ul className="mt-2 divide-y divide-slate-100">{f.slice(0, n).map((x) => <Lead key={x.telefono} x={x} medicos={d.medicos} ahora={d.ahora} cargar={cargar} />)}</ul>}
      {f.length > n && <Button variant="outline" className="w-full" onClick={() => setN(n + 50)}>Ver más ({f.length - n})</Button>}</Caja>
    <Subir cargar={cargar} />
  </div>;
};
export default LeadsAdmin;
