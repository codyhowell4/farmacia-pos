import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Copy, Download, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import EmbudoPagina from './EmbudoPagina';
import GestionCita, { GESTION } from './GestionCita';
import Hilos from '@/components/telesalud/Hilos';
import { supabase } from '@/lib/supabase';
import { tele, pesos, fechaHora } from '@/lib/telesalud';
import { parseDateLocal } from '@/lib/timezone';

const Caja = ({ titulo, extra, children }) => <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5"><div className="flex flex-wrap items-center gap-2 mb-3"><h2 className="font-bold text-slate-900 flex-1">{titulo}</h2>{extra}</div>{children}</section>;
const Vacio = ({ children }) => <p className="text-sm text-slate-500">{children}</p>;
const Sel = ({ etiqueta, children, ...p }) => <label className="block text-sm text-slate-700">{etiqueta}<select className="mt-1 block w-full h-10 rounded-md border border-slate-300 bg-white px-2 text-sm" {...p}>{children}</select></label>;
const Txt = ({ etiqueta, ...p }) => <label className="block text-sm text-slate-700">{etiqueta}<Input className="mt-1" {...p} /></label>;
const useDatos = (accion, cuerpo) => {
  const [d, setD] = useState(null); const llave = JSON.stringify(cuerpo || {});
  const cargar = useCallback(() => tele(accion, JSON.parse(llave)).then(setD).catch((e) => toast.error(e.message)), [accion, llave]);
  useEffect(() => { cargar(); }, [cargar]);
  return [d, cargar];
};
const hacer = async (accion, c, ok, luego) => { try { const r = await tele(accion, c); if (ok) toast.success(ok); await luego?.(); return r; } catch (e) { toast.error(e.message); return null; } };
const copiar = (t) => navigator.clipboard.writeText(t).then(() => toast.success('Copiado'), () => toast.error('No se pudo copiar'));

// Interest per ad. People, not visits; entries marked as test are left out.
const Embudo = ({ version }) => {
  const [dias, setDias] = useState(''); const [d, cargar] = useDatos('ad_embudo', { dias });
  useEffect(() => { if (version) cargar(); }, [version, cargar]);
  const f = (d?.filas || []).map((x) => ({ ...x, falta: x.contactos - x.agendo })); const total = (k) => f.reduce((a, x) => a + Number(x[k]), 0);
  const fila = (n, x) => <><td className="py-2 pr-4">{n}</td>{['contactos', 'toco_ahora', 'agendo', 'falta'].map((k) => <td key={k} className="pr-4 text-right tabular-nums">{x(k)}</td>)}</>;
  return <Caja titulo="Interés por anuncio" extra={<select aria-label="Periodo" className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm" value={dias} onChange={(e) => setDias(e.target.value)}><option value="">Todo</option><option value="7">Últimos 7 días</option><option value="30">Últimos 30 días</option></select>}>
    {!d ? <Vacio>Cargando…</Vacio> : !f.length ? <Vacio>Todavía nadie ha dejado sus datos en este periodo.</Vacio> : <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-slate-500"><tr><th className="py-2 pr-4 font-medium">Anuncio</th>{['Dejaron sus datos', 'Quieren consulta ahora', 'Eligieron horario', 'Falta horario'].map((h) => <th key={h} className="pr-4 font-medium text-right">{h}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{f.map((x) => <tr key={x.campana}>{fila(x.campana || 'Sin anuncio', (k) => x[k])}</tr>)}</tbody><tfoot><tr className="border-t border-slate-300 font-bold">{fila('Total', total)}</tr></tfoot></table></div>}
    <p className="text-xs text-slate-500 mt-2">Cuenta personas por celular, sin las marcadas como prueba. Incluye a quien después canceló.</p></Caja>;
};
// Cancel or move one booked visit. The patient gets an email either way.
const Cita = ({ c, cargar }) => {
  const [h, setH] = useState(null);
  const abrir = async () => { const r = await hacer('ad_horarios', { consulta: c.id }); if (r) { if (r.horarios.length) setH(r.horarios); else toast.error('No hay horarios abiertos'); } };
  return <div className="mt-1 flex flex-wrap gap-2">{h ? <><select autoFocus aria-label={`Nuevo horario de ${c.paciente}`} className="h-9 rounded-md border border-slate-300 bg-white px-2" defaultValue="" onChange={async (e) => { const inicio = e.target.value; if (inicio && window.confirm(`¿Mover la cita de ${c.paciente} al ${fechaHora(inicio)}? Le avisaremos por correo.`)) await hacer('ad_cita_mover', { consulta: c.id, inicio }, 'Cita movida', cargar); setH(null); }}><option value="">Elige horario</option>{h.map((x) => <option key={x} value={x}>{fechaHora(x)}</option>)}</select><Button size="sm" variant="ghost" onClick={() => setH(null)}>Cerrar</Button></>
    : <><Button size="sm" variant="outline" onClick={abrir}>Mover</Button><Button size="sm" variant="ghost" onClick={() => window.confirm(`¿Cancelar la cita de ${c.paciente}? Le avisaremos por correo.`) && hacer('ad_cita_cancelar', { consulta: c.id }, 'Cita cancelada', cargar)}>Cancelar cita</Button></>}</div>;
};
const Prueba = ({ x, id, luego }) => <label className="flex items-center gap-1.5 text-xs text-slate-500 whitespace-nowrap"><input type="checkbox" checked={!!x.es_prueba} onChange={(e) => hacer('ad_prueba', { ...id, es_prueba: e.target.checked }, e.target.checked ? 'Marcado como prueba' : 'Vuelve a contar', luego)} />Prueba</label>;

// Live queue of «Ver doctor ahora»: one tap, no data. Leaves by itself when the visitor goes or after 3 minutes.
const FilaAhora = () => {
  const [d, setD] = useState(null); const [falla, setFalla] = useState(false);
  useEffect(() => { let vivo = true; const pedir = () => tele('ad_fila').then((r) => { if (vivo) { setD(r); setFalla(false); } }).catch(() => vivo && setFalla(true)); pedir(); const t = setInterval(pedir, 5000); return () => { vivo = false; clearInterval(t); }; }, []);
  const f = d?.fila || [];
  return <Caja titulo={`En la fila ahora${f.length ? ` (${f.length})` : ''}`}>{!d ? <Vacio>{falla ? 'No pudimos cargar la fila. Reintentando…' : 'Cargando…'}</Vacio> : !f.length ? <Vacio>Nadie está esperando en este momento. Los totales están en Embudo.</Vacio>
    : <ul className="divide-y divide-slate-100 text-sm">{f.map((x) => { const s = Math.max(0, Math.round((Date.parse(d.ahora) - Date.parse(x.desde)) / 1000)); return <li key={x.id} className="py-3 flex flex-wrap items-center gap-x-6 gap-y-1"><span className="min-w-[160px] flex-1"><b className="text-slate-900">{x.nombre || 'Sin nombre'}</b>{x.es_prueba && <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-700">Prueba</span>}<span className="block text-slate-600">{x.motivo || 'Motivo sin indicar'}{x.anuncio ? ` · Anuncio: ${x.anuncio}` : ''}</span></span><span className="text-slate-600">Tocó «Ver doctor ahora»<span className="block text-xs text-slate-500">{fechaHora(x.desde)}</span></span><b className="tabular-nums text-[#1E2A8A]">{x.tomada ? `Con ${x.medico || 'un doctor'}` : `Espera ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</b></li>; })}</ul>}</Caja>;
};

// Left name and phone on /consulta and never picked a time: the pharmacy calls them. One row per phone, tests out.
// Those who asked for a consultation now carry a mark and go first, in order of arrival.
const PorLlamar = ({ contactos, cargar }) => {
  const pidio = new Map(); contactos.forEach((x) => { if (x.quiere_ahora_at && !x.es_prueba && !x.inicio_consulta) pidio.set(x.telefono, x.quiere_ahora_at); });
  const vistos = new Set(); const f = contactos.filter((x) => !x.es_prueba && !x.inicio_consulta && !vistos.has(x.telefono) && vistos.add(x.telefono));
  const lista = [...f.filter((x) => pidio.has(x.telefono)).sort((a, b) => (pidio.get(a.telefono) < pidio.get(b.telefono) ? -1 : 1)), ...f.filter((x) => !pidio.has(x.telefono))]; const faltan = f.filter((x) => !x.gestion).length; const ya = f.filter((x) => pidio.has(x.telefono)).length;
  return <Caja titulo={`Por llamar: dejaron sus datos y no han elegido horario${f.length ? ` (${f.length})` : ''}`}>{lista.length === 0 ? <Vacio>Nadie pendiente por ahora.</Vacio> : <>
    <p className="text-sm text-slate-600 mb-1">{ya > 0 && `${ya} ${ya === 1 ? 'quiere' : 'quieren'} consulta ahora. `}{faltan ? `${faltan} sin marcar.` : 'Todos están marcados.'} Toca el celular para llamar.</p>
    <ul className="divide-y divide-slate-100 text-sm">{lista.map((x) => { const ahora = pidio.get(x.telefono); return <li key={x.id} className="py-3 flex flex-wrap items-center gap-x-6 gap-y-1"><span className="min-w-[160px] flex-1"><b className="text-slate-900">{x.nombre}</b>{ahora && <span className="ml-2 inline-block rounded-full bg-[#1E2A8A] px-2 py-0.5 text-xs font-medium text-white">Quiere consulta ahora</span>}<a className="block text-base font-medium text-[#1E2A8A] hover:underline tabular-nums" href={`tel:+52${x.telefono}`}>{x.telefono}</a></span><span className="min-w-[150px] text-slate-600">{x.origen?.utm_campaign ? `Anuncio: ${x.origen.utm_campaign}` : 'Sin anuncio'}<span className="block text-xs text-slate-500">{fechaHora(ahora || x.created_at)}</span></span><GestionCita c={x} cargar={cargar} id={{ lead: x.id }} opciones={GESTION.slice(0, 2)} /></li>; })}</ul></>}</Caja>;
};

const ESTADO = { lista: 'Registrado', espera: 'En espera', sin_medico: 'Nadie aceptó', agendada: 'Agendada', aceptada: 'En consulta', completada: 'Terminada', cancelada: 'Cancelada' };
const Consultas = () => {
  const [d, traer] = useDatos('ad_consultas'); const [m] = useDatos('ad_medicos'); const [version, setVersion] = useState(0);
  const cargar = useCallback(async () => { await traer(); setVersion((v) => v + 1); }, [traer]);
  useEffect(() => { const t = setInterval(cargar, 20000); return () => clearInterval(t); }, [cargar]);
  if (!d) return <Vacio>Cargando…</Vacio>;
  const activos = [...(m?.medicos || []).filter((x) => x.estado === 'aprobado'), ...(m?.otros || []).filter((x) => x.activo)];
  return <div className="space-y-4">
    <FilaAhora />
    <PorLlamar contactos={d.contactos} cargar={cargar} />
    <Embudo version={version} />
    <Caja titulo="Consultas">{!d.consultas.length ? <Vacio>Todavía no hay consultas.</Vacio> : <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-slate-500"><tr>{['Paciente', 'Motivo', 'Estado', 'Médico', 'Fecha', ''].map((h) => <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{d.consultas.map((c) => <tr key={c.id}><td className="py-2 pr-4"><Link className="font-medium text-[#1E2A8A] hover:underline" to={`/admin/customers/${c.customer_id}`}>{c.paciente}</Link><span className="block text-xs text-slate-500">{c.telefono}</span></td><td className="pr-4">{c.oferta}</td><td className="pr-4 whitespace-nowrap">{c.estado === 'agendada' && c.por_confirmar ? <b className="text-amber-700">Por confirmar</b> : ESTADO[c.estado] || c.estado}{c.datos_pendientes && c.estado !== 'cancelada' && <span className="block text-xs text-slate-600">Faltan datos y consentimientos{c.datos_despues && <button type="button" className="ml-1 text-[#1E2A8A] underline" onClick={async () => { const r = await hacer('ad_enlace', { consulta: c.id }); if (r) { try { await navigator.clipboard.writeText(r.url); toast.success('Enlace copiado. Envíaselo solo al paciente.'); } catch { window.prompt('Copia el enlace y envíaselo solo al paciente', r.url); } } }}>Copiar su enlace</button>}</span>}{c.menor_at && <b className="block text-xs text-red-700">Es menor de edad: hablar con su tutor</b>}{['correo_paciente', 'correo_admin'].filter((k) => c[k] === 'fallo').map((k) => <span key={k} className="block text-xs font-medium text-red-700">{k === 'correo_admin' ? 'No salió el correo a administradores' : 'No salió el correo al paciente'}</span>)}{c.seguimiento_de && <span className="block text-xs text-slate-500">Seguimiento</span>}{c.estado !== 'cancelada' && <GestionCita c={c} cargar={cargar} />}</td>
        <td className="pr-4">{c.estado === 'aceptada' ? c.medico : <select aria-label={`Médico de ${c.paciente}`} className="h-9 rounded-md border border-slate-300 bg-white px-2 max-w-[180px]" value={c.doctor_id || ''} onChange={(e) => e.target.value && window.confirm(c.por_confirmar && c.estado === 'agendada' ? '¿Confirmar la cita con este médico? El paciente recibirá el enlace para entrar.' : '¿Asignar este paciente a otro médico? El médico anterior dejará de ver su expediente.') && hacer('ad_asignar', { paciente: c.customer_id, medico: e.target.value }, 'Paciente asignado', cargar)}><option value="">Sin asignar</option>{c.doctor_id && !activos.some((x) => x.id === c.doctor_id) && <option value={c.doctor_id}>{c.medico}</option>}{activos.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select>}</td><td className="py-2 pr-4 whitespace-nowrap">{fechaHora(c.programada || c.created_at)}{c.estado === 'agendada' && <Cita c={c} cargar={cargar} />}</td><td><Prueba x={c} id={{ consulta: c.id }} luego={cargar} /></td></tr>)}</tbody></table></div>}</Caja>
    <Caja titulo="Contactos de la página">{!d.contactos.length ? <Vacio>Aquí verás a quienes dejen sus datos.</Vacio> : <div className="overflow-x-auto"><table className="w-full text-sm"><tbody className="divide-y divide-slate-100">{d.contactos.map((x) => <tr key={x.id}><td className="py-2 pr-4 font-medium">{x.nombre}</td><td className="pr-4">{x.telefono}</td><td className="pr-4">{x.email}</td><td className="pr-4">{x.oferta}</td><td className="pr-4">{x.inicio_consulta ? 'Eligió horario' : <b className="text-amber-700">Falta horario</b>}</td><td className="pr-4">{x.origen?.utm_campaign}</td><td className="pr-4 whitespace-nowrap">{fechaHora(x.created_at)}</td><td><Prueba x={x} id={{ lead: x.id }} luego={cargar} /></td></tr>)}</tbody></table></div>}</Caja>
    {d.facturas.length > 0 && <Caja titulo="Facturas solicitadas"><ul className="divide-y divide-slate-100 text-sm">{d.facturas.map((x) => <Factura key={x.id} x={x} cargar={cargar} />)}</ul></Caja>}
  </div>;
};
const Factura = ({ x, cargar }) => { const [folio, setFolio] = useState(''); return <li className="py-3 flex flex-wrap items-center gap-3"><span className="flex-1 min-w-[240px]"><b>T-{x.tele_orders?.folio}</b> · {pesos(x.tele_orders?.total)} · {x.razon_social} · {x.rfc}<span className="block text-slate-600">Régimen {x.regimen} · C.P. {x.cp_fiscal} · Uso {x.uso_cfdi} · {x.email}</span></span>{x.estado === 'emitida' ? <span className="text-emerald-700">Emitida {x.folio_fiscal}</span> : <><Input aria-label="Folio fiscal" placeholder="Folio fiscal" className="w-48" value={folio} onChange={(e) => setFolio(e.target.value)} /><Button onClick={() => hacer('ad_factura', { id: x.id, folio_fiscal: folio }, 'Factura marcada', cargar)}>Marcar emitida</Button></>}</li>; };

const Medicos = () => {
  const [d, cargar] = useDatos('ad_medicos'); const [f, setF] = useState({ nombre: '', email: '' }); const [url, setUrl] = useState('');
  const invitar = async (enviar) => { const r = await hacer('ad_invitar', { ...f, enviar }, null, cargar); if (r) { setUrl(r.url); toast.success(r.enviado ? 'Invitación enviada por correo' : 'Enlace creado'); } };
  if (!d) return <Vacio>Cargando…</Vacio>;
  return <div className="space-y-4">
    <Caja titulo="Invitar a un médico"><div className="grid sm:grid-cols-2 gap-3"><Txt etiqueta="Nombre" value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} /><Txt etiqueta="Correo" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
      <div className="flex flex-wrap gap-2 mt-3"><Button onClick={() => invitar(false)}>Crear enlace</Button><Button variant="outline" disabled={!f.email} onClick={() => invitar(true)}>Crear y enviar por correo</Button></div>
      {url && <div className="mt-3 flex gap-2"><Input readOnly aria-label="Enlace de invitación" value={url} onFocus={(e) => e.target.select()} /><Button variant="outline" onClick={() => copiar(url)}><Copy className="w-4 h-4 mr-2" />Copiar</Button></div>}
      {url && <p className="text-sm text-slate-600 mt-2">Cada enlace sirve una vez y vence en 7 días. Cópialo ahora: por seguridad no se vuelve a mostrar.</p>}
      {d.invitaciones.length > 0 && <ul className="mt-4 divide-y divide-slate-100 text-sm">{d.invitaciones.map((i) => <li key={i.id} className="py-2 flex items-center gap-3"><span className="flex-1">{i.nombre || i.email || 'Sin nombre'} · vence {fechaHora(i.expires_at)}</span><Button variant="ghost" size="sm" onClick={() => hacer('ad_revocar_invitacion', { id: i.id }, 'Invitación cancelada', cargar)}>Cancelar</Button></li>)}</ul>}</Caja>
    {d.medicos.map((m) => <Medico key={m.id} m={m} cargar={cargar} />)}
    {d.otros.length > 0 && <Caja titulo="Médicos de la sucursal"><Vacio>Agrégalos si también atenderán por video.</Vacio><ul className="divide-y divide-slate-100 text-sm mt-2">{d.otros.map((o) => <li key={o.id} className="py-2 flex items-center gap-3"><span className="flex-1">{o.nombre}</span><Button variant="outline" size="sm" onClick={() => window.confirm(`¿Aprobar a ${o.nombre} para telesalud?`) && hacer('ad_medico', { id: o.id, estado: 'aprobado' }, 'Médico agregado', cargar)}>Agregar a telesalud</Button></li>)}</ul></Caja>}
  </div>;
};
const Medico = ({ m, cargar }) => {
  const [p, setP] = useState({ pago_consulta: m.pago_consulta ?? '', comision_pct: m.comision_pct ?? '' });
  return <Caja titulo={m.nombre} extra={<span className={`text-sm font-semibold ${m.estado === 'aprobado' ? 'text-emerald-700' : 'text-amber-700'}`}>{{ pendiente: 'Por aprobar', aprobado: m.en_linea ? 'En línea' : 'Aprobado', suspendido: 'Suspendido', rechazado: 'Rechazado' }[m.estado]}</span>}>
    <p className="text-sm text-slate-700">Cédula <b>{m.cedula || 'sin capturar'}</b>{m.especialidad ? ` · ${m.especialidad}` : ''}{m.escuela ? ` · ${m.escuela}` : ''} · <a className="text-[#1E2A8A] underline" href="https://www.cedulaprofesional.sep.gob.mx/" target="_blank" rel="noreferrer">Verificar en la SEP</a></p>
    <p className="text-sm text-slate-700">{m.email} · {m.telefono} · e.firma {m.efirma ? 'configurada' : 'pendiente'}</p>
    <p className="text-sm text-slate-700">{m.clabe ? `CLABE ${m.clabe} · ${m.banco || ''} · ${m.titular || ''}` : 'Sin CLABE registrada'}</p>
    <div className="flex flex-wrap items-end gap-3 mt-3"><div className="w-36"><Txt etiqueta="Pago por consulta" inputMode="decimal" placeholder="General" value={p.pago_consulta} onChange={(e) => setP({ ...p, pago_consulta: e.target.value })} /></div><div className="w-36"><Txt etiqueta="Comisión %" inputMode="decimal" placeholder="General" value={p.comision_pct} onChange={(e) => setP({ ...p, comision_pct: e.target.value })} /></div><Button variant="outline" onClick={() => hacer('ad_medico', { id: m.id, ...p }, 'Pago actualizado', cargar)}>Guardar</Button>
      {m.estado !== 'aprobado' ? <Button onClick={() => window.confirm(`¿Verificaste la cédula de ${m.nombre} y apruebas que atienda pacientes?`) && hacer('ad_medico', { id: m.id, estado: 'aprobado' }, 'Médico aprobado', cargar)}>Aprobar</Button> : <Button variant="outline" onClick={() => window.confirm('¿Suspender a este médico?') && hacer('ad_medico', { id: m.id, estado: 'suspendido' }, 'Médico suspendido', cargar)}>Suspender</Button>}
      {m.estado === 'pendiente' && <Button variant="ghost" onClick={() => window.confirm('¿Rechazar este registro?') && hacer('ad_medico', { id: m.id, estado: 'rechazado' }, 'Registro rechazado', cargar)}>Rechazar</Button>}</div></Caja>;
};

const Paquetes = () => {
  const [d, cargar] = useDatos('ad_paquetes');
  if (!d) return <Vacio>Cargando…</Vacio>;
  return <div className="space-y-6"><p className="text-sm text-slate-700">Los pacientes solo ven un paquete cuando el médico lo recomienda. Los borradores no se pueden recomendar hasta que los actives.</p>
    {d.ofertas.filter((o) => d.paquetes.some((p) => p.oferta === o.slug)).map((o) => <div key={o.slug} className="space-y-3"><h2 className="text-lg font-bold">{o.nombre}{o.genera_comision ? '' : ' (sin comisión)'}</h2>{d.paquetes.filter((p) => p.oferta === o.slug).map((p) => <Paquete key={p.id + p.updated_at} p={p} cargar={cargar} />)}</div>)}</div>;
};
const Paquete = ({ p, cargar }) => {
  const [editar, setEditar] = useState(false); const [reg, setReg] = useState('');
  const [f, setF] = useState({ nombre: p.nombre, descripcion: p.descripcion || '', precio: p.precio == null ? '' : String(p.precio), incluye: (p.incluye || []).join('\n'), insumos: p.insumos || '', cadena_frio: p.cadena_frio, items: p.items });
  const [q, setQ] = useState(''); const [res, setRes] = useState([]);
  const buscar = async () => { const r = await hacer('ad_buscar', { q }); if (r) setRes(r.items); };
  const item = (i, x) => setF({ ...f, items: f.items.map((y, j) => (j === i ? { ...y, ...x } : y)) });
  const costo = p.items.reduce((t, i) => t + i.precio * i.cantidad, 0);
  return <Caja titulo={`Paquete ${p.nivel}: ${p.nombre} · ${p.precio == null ? 'Precio por definir' : `${pesos(p.precio)} al mes`}`} extra={<span className={`text-sm font-semibold ${p.estado === 'activo' ? 'text-emerald-700' : 'text-slate-500'}`}>{p.estado === 'activo' ? 'Activo' : 'Borrador'}</span>}>
    <p className="text-sm text-slate-600">{p.descripcion}</p>
    <ul className="text-sm mt-2 space-y-1">{p.items.map((i) => <li key={i.inventory_id}>{i.cantidad} × {i.nombre}{i.es_receta ? ' (con receta)' : ''} <span className={i.existencia < i.cantidad ? 'text-red-700 font-medium' : 'text-slate-500'}>· existencia {i.existencia}</span></li>)}</ul>
    {!p.items.length && <p className="text-sm text-slate-600 mt-1">Sin productos: solo consulta y planes, sin envío.</p>}
    {p.confirmar_suplementos && <p className="text-sm text-slate-600 mt-1">El médico debe confirmar que los suplementos son adecuados para el paciente.</p>}
    {p.items.length > 0 && <p className="text-sm text-slate-600 mt-1">Precio de venta de los productos por separado: {pesos(costo)}</p>}
    {p.problema && <p className="text-sm text-amber-800 font-medium mt-2">{p.problema}</p>}
    {p.bloqueo && <p className="text-sm text-amber-800 font-medium mt-2">{p.bloqueo}</p>}
    {p.bloqueo && <div className="mt-3 flex flex-wrap items-end gap-2"><div className="w-64"><Txt etiqueta="Registro sanitario COFEPRIS del producto" value={reg} onChange={(e) => setReg(e.target.value)} /></div><Button variant="outline" disabled={!reg.trim()} onClick={() => hacer('ad_paquete', { id: p.id, quitar_bloqueo: true, registro_sanitario: reg }, 'Registro guardado', cargar)}>Guardar registro</Button></div>}
    <div className="flex flex-wrap gap-2 mt-3"><Button variant="outline" onClick={() => setEditar(!editar)}>{editar ? 'Cerrar edición' : 'Editar'}</Button>{p.estado === 'activo' ? <Button variant="outline" onClick={() => hacer('ad_paquete', { id: p.id, estado: 'borrador' }, 'Paquete oculto', cargar)}>Ocultar</Button> : <Button disabled={!!p.bloqueo} onClick={() => hacer('ad_paquete', { id: p.id, estado: 'activo' }, 'Paquete activo', cargar)}>Aprobar y activar</Button>}</div>
    {editar && <div className="mt-4 space-y-3 border-t border-slate-200 pt-4"><div className="grid sm:grid-cols-2 gap-3"><Txt etiqueta="Nombre" value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} /><Txt etiqueta="Precio mensual (MXN)" inputMode="decimal" value={f.precio} onChange={(e) => setF({ ...f, precio: e.target.value })} /></div><Txt etiqueta="Descripción" value={f.descripcion} onChange={(e) => setF({ ...f, descripcion: e.target.value })} />
      <label className="block text-sm">Qué incluye (una línea por punto)<Textarea rows={4} value={f.incluye} onChange={(e) => setF({ ...f, incluye: e.target.value })} /></label><Txt etiqueta="Insumos para empacar (jeringas, gel, etc.)" value={f.insumos} onChange={(e) => setF({ ...f, insumos: e.target.value })} />
      <label className="flex items-center gap-3 text-sm"><Switch checked={f.cadena_frio} onCheckedChange={(v) => setF({ ...f, cadena_frio: v })} /> Se envía refrigerado</label>
      <div className="space-y-2">{f.items.map((i, n) => <div key={i.inventory_id} className="flex flex-wrap items-center gap-2 text-sm rounded-lg bg-slate-50 p-2"><span className="flex-1 min-w-[180px]">{i.nombre}</span><Input aria-label="Cantidad" className="w-16" inputMode="numeric" value={i.cantidad} onChange={(e) => item(n, { cantidad: e.target.value })} /><label className="flex items-center gap-2"><input type="checkbox" checked={i.es_receta} onChange={(e) => item(n, { es_receta: e.target.checked })} /> Con receta</label>{i.es_receta && <Input aria-label="Principio activo" placeholder="Principio activo" className="w-40" value={i.principio || ''} onChange={(e) => item(n, { principio: e.target.value })} />}<Button variant="ghost" size="icon" aria-label="Quitar" onClick={() => setF({ ...f, items: f.items.filter((_, j) => j !== n) })}><Trash2 className="w-4 h-4" /></Button></div>)}</div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); buscar(); }}><Input aria-label="Buscar producto" placeholder="Buscar en inventario" value={q} onChange={(e) => setQ(e.target.value)} /><Button type="submit" variant="outline"><Search className="w-4 h-4" /></Button></form>
      {res.map((r) => <button key={r.id} type="button" className="block w-full text-left text-sm p-2 rounded hover:bg-slate-50" onClick={() => { if (!f.items.some((i) => i.inventory_id === r.id)) setF({ ...f, items: [...f.items, { inventory_id: r.id, nombre: r.name, cantidad: 1, es_receta: !!r.requires_prescription, principio: '' }] }); setRes([]); setQ(''); }}>{r.name} · {pesos(r.price)} · existencia {r.quantity}</button>)}
      <Button onClick={() => hacer('ad_paquete', { id: p.id, ...f, incluye: f.incluye.split('\n'), items: f.items }, 'Paquete guardado', cargar)}>Guardar cambios</Button></div>}
  </Caja>;
};

const Videos = () => {
  const [d, cargar] = useDatos('ad_videos'); const [pk] = useDatos('ad_paquetes'); const base = { titulo: '', descripcion: '', oferta: '', paquete: '', enlace: '', avisar: true };
  const [f, setF] = useState(base); const [arch, setArch] = useState(null); const [sube, setSube] = useState(false);
  const guardar = async (e) => { e.preventDefault(); setSube(true);
    try { let archivo; if (arch) { const s = await tele('ad_video_subida', { tipo: arch.type }); const { error } = await supabase.storage.from('telesalud-videos').uploadToSignedUrl(s.ruta, s.token, arch, { contentType: arch.type }); if (error) throw new Error('No se pudo subir el video. Revisa que no sea demasiado grande.'); archivo = s.ruta; }
      const r = await tele('ad_video', { ...f, archivo }); toast.success(r.avisados ? `Video guardado. Avisamos a ${r.avisados} pacientes.` : 'Video guardado'); setF(base); setArch(null); e.target.reset(); cargar(); } catch (x) { toast.error(x.message); } finally { setSube(false); } };
  return <div className="space-y-4"><Caja titulo="Agregar video para pacientes"><form onSubmit={guardar} className="space-y-3"><div className="grid sm:grid-cols-2 gap-3"><Txt etiqueta="Título" required value={f.titulo} onChange={(e) => setF({ ...f, titulo: e.target.value })} /><Txt etiqueta="Descripción" value={f.descripcion} onChange={(e) => setF({ ...f, descripcion: e.target.value })} />
    <Sel etiqueta="Tratamiento" required value={f.oferta} onChange={(e) => setF({ ...f, oferta: e.target.value, paquete: '' })}><option value="">Elige uno</option>{(pk?.ofertas || []).map((o) => <option key={o.slug} value={o.slug}>{o.nombre}</option>)}</Sel><Sel etiqueta="Paquete" value={f.paquete} onChange={(e) => setF({ ...f, paquete: e.target.value })}><option value="">Todos</option>{(pk?.paquetes || []).filter((p) => p.oferta === f.oferta).map((p) => <option key={p.id} value={p.id}>{p.nivel}: {p.nombre}</option>)}</Sel>
    <Txt etiqueta="Subir video (MP4, MOV o WebM)" type="file" accept="video/mp4,video/quicktime,video/webm" onChange={(e) => setArch(e.target.files[0] || null)} /><Txt etiqueta="O pegar un enlace" type="url" disabled={!!arch} placeholder="https://" value={f.enlace} onChange={(e) => setF({ ...f, enlace: e.target.value })} /></div>
    <label className="flex items-center gap-3 text-sm"><Switch checked={f.avisar} onCheckedChange={(v) => setF({ ...f, avisar: v })} /> Avisar por correo a los pacientes de este tratamiento</label><Button disabled={sube || (!arch && !f.enlace)}>{sube ? 'Guardando…' : 'Guardar video'}</Button></form></Caja>
    <Caja titulo="Videos publicados">{!d?.videos.length ? <Vacio>Todavía no hay videos.</Vacio> : <ul className="divide-y divide-slate-100 text-sm">{d.videos.map((v) => <li key={v.id} className="py-3 flex flex-wrap items-center gap-3"><span className="flex-1 min-w-[200px]"><b>{v.titulo}</b><span className="block text-slate-600">{v.oferta} · {v.paquete || 'Todos los paquetes'} · {v.archivo ? 'Archivo' : 'Enlace'}</span></span><Switch aria-label="Visible" checked={v.activo} onCheckedChange={(a) => hacer('ad_video', { id: v.id, activo: a }, 'Guardado', cargar)} /><Button variant="ghost" size="icon" aria-label="Borrar" onClick={() => window.confirm('¿Borrar este video?') && hacer('ad_video', { id: v.id, borrar: true }, 'Video borrado', cargar)}><Trash2 className="w-4 h-4" /></Button></li>)}</ul>}</Caja></div>;
};

const dia = (s) => parseDateLocal(s).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
const Pagos = () => {
  const [semana, setSemana] = useState(null); const [d, cargar] = useDatos('ad_pagos', semana ? { semana } : {}); const [ref, setRef] = useState({});
  if (!d) return <Vacio>Cargando…</Vacio>;
  const mover = (n) => { const x = parseDateLocal(d.semana); x.setDate(x.getDate() + n); setSemana(x.toLocaleDateString('en-CA')); };
  const csv = () => { const q = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
    const filas = [['Médico', 'Titular', 'Banco', 'CLABE', 'Consultas', 'Pago consultas', 'Comisiones', 'Ajustes', 'Total', 'Pagado'], ...d.filas.map((f) => [f.nombre, f.titular, f.banco, `CLABE ${f.clabe || ''}`, f.consultas, f.monto_consultas, f.comisiones, f.ajustes, f.total, f.pagado ? 'Sí' : 'No'])];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + filas.map((f) => f.map(q).join(',')).join('\r\n')], { type: 'text/csv' })); a.download = `pagos-medicos-${d.semana}.csv`; a.click(); };
  return <Caja titulo={`Semana del ${dia(d.semana)} al ${dia(d.fin)}`} extra={<><Button variant="outline" onClick={() => mover(-7)}>Anterior</Button><Button variant="outline" onClick={() => mover(7)}>Siguiente</Button><Button variant="outline" onClick={csv}><Download className="w-4 h-4 mr-2" />CSV</Button></>}>
    {!d.cerrada && <p className="text-sm text-amber-800 mb-3">Esta semana sigue abierta. Podrás marcar pagos cuando termine.</p>}
    {!d.filas.length ? <Vacio>Todavía no hay médicos.</Vacio> : <ul className="divide-y divide-slate-100 text-sm">{d.filas.map((f) => <li key={f.id} className="py-3 flex flex-wrap items-center gap-3"><span className="flex-1 min-w-[240px]"><b>{f.nombre}</b><span className="block text-slate-600">{f.consultas} consultas {pesos(f.monto_consultas)} · comisiones {pesos(f.comisiones)}{f.ajustes ? ` · ajustes ${pesos(f.ajustes)}` : ''}</span><span className="block text-slate-600">{f.clabe ? <>CLABE {f.clabe} · {f.banco} · {f.titular} <button type="button" className="underline text-[#1E2A8A]" onClick={() => copiar(f.clabe)}>Copiar</button></> : 'Sin CLABE'}</span></span><b className="text-lg">{pesos(f.total)}</b>
      {f.pagado ? <span className="text-emerald-700">Pagado {fechaHora(f.pagado.fecha)} {f.pagado.referencia}</span> : d.cerrada && f.total > 0 && <><Input aria-label="Referencia" placeholder="Referencia" className="w-40" value={ref[f.id] || ''} onChange={(e) => setRef({ ...ref, [f.id]: e.target.value })} /><Button onClick={() => window.confirm(`¿Ya hiciste la transferencia de ${pesos(f.total)} a ${f.nombre}?`) && hacer('ad_pagar', { semana: d.semana, medico: f.id, referencia: ref[f.id] }, 'Pago registrado', cargar)}>Marcar pagado</Button></>}</li>)}</ul>}</Caja>;
};
const Suscripciones = () => { const [d, cargar] = useDatos('ad_suscripciones'); if (!d) return <Vacio>Cargando…</Vacio>;
  return <Caja titulo="Renovaciones mensuales">{!d.suscripciones.length ? <Vacio>Nadie ha activado la renovación mensual.</Vacio> : <ul className="divide-y divide-slate-100 text-sm">{d.suscripciones.map((s) => <li key={s.id} className="py-3 flex flex-wrap items-center gap-3"><span className="flex-1 min-w-[220px]"><b>{s.paciente}</b> · {s.paquete} · {pesos(s.precio)}<span className="block text-slate-600">{s.estado === 'activa' ? `Próximo cobro ${dia(s.proximo_cobro)}. Receta vigente hasta ${dia(s.vence)}.` : { cancelada: 'Cancelada', terminada: 'Terminada', pago_fallido: 'El último cobro no pasó' }[s.estado]}</span></span>{s.estado === 'activa' && <Button variant="outline" onClick={() => window.confirm('¿Cancelar esta renovación?') && hacer('ad_cancelar_suscripcion', { id: s.id }, 'Renovación cancelada', cargar)}>Cancelar</Button>}</li>)}</ul>}</Caja>; };

const REVISION = [['aviso_privacidad', 'Aviso de privacidad versión 7 (datos de salud, telesalud y proveedores)'], ['consentimientos', 'Consentimiento de teleconsulta, transcripción y firma electrónica'], ['menores', 'Pacientes de 12 a 17 años con tutor presente'], ['antibioticos', 'Antibióticos con receta electrónica en pedidos en línea'], ['comisiones', 'Pago por consulta y comisión a médicos'], ['paquetes', 'Productos, textos y precios de los paquetes'], ['publicidad', 'Permiso o aviso de publicidad ante COFEPRIS para los anuncios'], ['peptidos', 'Registro sanitario y cadena de frío de los péptidos']];
const PasoMsj = ({ ok, children }) => <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3"><span className={`w-5 text-center font-bold ${ok ? 'text-emerald-700' : 'text-slate-400'}`} aria-label={ok ? 'Listo' : 'Pendiente'}>{ok ? '✓' : '·'}</span>{children}</li>;
// Keys are pasted in Supabase, never here. Stays off until they exist and the test chat got both messages.
const RecordatoriosMessenger = () => {
  const [d, cargar] = useDatos('ad_msj'); const [ocupado, setOcupado] = useState(false); if (!d) return null;
  const listo = !d.faltan.length; const va = async (accion, x, m) => { setOcupado(true); await hacer(accion, x, m, cargar); setOcupado(false); };
  return <Caja titulo="Recordatorios por Messenger"><p className="text-sm text-slate-600">Dos mensajes como máximo, 3 y 20 horas después de que la persona escribe a la Página o abre el chat del formulario. Se cancelan si contesta, pide ALTO, entra a la fila, deja sus datos o pide cita desde el enlace. Nunca de 10 de la noche a 8 de la mañana.</p>
    <ol className="divide-y divide-slate-100 text-sm mt-2">
      <PasoMsj ok={listo}><span className="flex-1 min-w-[200px]">{listo ? 'Las llaves están en Supabase.' : <>Faltan en Supabase: <b>{d.faltan.join(', ')}</b></>}</span></PasoMsj>
      <PasoMsj ok={!!d.webhook_at}><span className="flex-1 min-w-[200px]">{d.webhook_at ? `Meta ya nos avisa de los mensajes. Chats de personas: ${d.chats}. Último aviso: ${fechaHora(d.webhook_at)}` : 'Conectar con Meta.'}</span><Button variant="outline" disabled={!listo || ocupado} onClick={() => va('ad_msj_conectar', {}, 'Conectado con Meta')}>Conectar</Button></PasoMsj>
      <PasoMsj ok={!!d.prueba_ok_at}><span className="flex-1 min-w-[200px]">{d.prueba_ok_at ? `Prueba correcta: ${fechaHora(d.prueba_ok_at)}` : <>Escribe <b>PRUEBA APOLO</b> a la Página desde tu Messenger y toca el botón.</>}{d.chats_prueba > 0 && ' · Hay un chat de prueba listo'}</span><Button variant="outline" disabled={!listo || ocupado} onClick={() => va('ad_msj_probar', {}, 'Enviamos los dos mensajes al chat de prueba')}>Enviar prueba</Button></PasoMsj>
      <PasoMsj ok={d.activo}><span className="flex-1 min-w-[200px]"><b>{d.activo ? 'Encendido' : 'Apagado'}</b></span><Switch aria-label="Enviar recordatorios por Messenger" checked={d.activo} disabled={ocupado || (!d.activo && (!listo || !d.prueba_ok_at))} onCheckedChange={(x) => va('ad_msj_activar', { activo: x }, x ? 'Recordatorios encendidos' : 'Recordatorios apagados')} /></PasoMsj>
    </ol>{d.error && <p className="text-sm text-red-700 mt-2">Último error de Meta: {d.error}</p>}</Caja>;
};

const Ajustes = () => {
  const [d, cargar] = useDatos('ad_ajustes'); const [f, setF] = useState({});
  if (!d) return <Vacio>Cargando…</Vacio>;
  const s = d.ajustes; const v = (k) => f[k] ?? s[k] ?? ''; const cambia = (k) => (x) => hacer('ad_ajustes_guardar', { [k]: x }, 'Guardado', cargar);
  const falta = (k) => s.revision_sanitaria?.[k]?.listo ? '' : ' Pendiente: revisión del responsable sanitario.';
  const op = (k, t, ayuda) => <label className="flex items-start gap-3 py-3 text-sm"><Switch checked={!!s[k]} onCheckedChange={cambia(k)} /><span><b>{t}</b><span className="block text-slate-600">{ayuda}</span></span></label>;
  const campo = (k, t) => <Txt etiqueta={t} value={v(k)} onChange={(e) => setF({ ...f, [k]: e.target.value })} />;
  return <div className="space-y-4"><Caja titulo="Servicio"><div className="divide-y divide-slate-100">{op('activo', 'Consultas abiertas', 'Apágalo para dejar de recibir pacientes nuevos.')}{op('modo_sin_medico', 'Citas sin médico (medir interés)', 'Los pacientes hacen todo el registro y piden un horario aunque no haya médicos. «Ver a un médico ahora» los lleva a elegir horario y la farmacia confirma cada cita. Apágalo cuando ya haya médicos atendiendo.')}{op('renovacion_habilitada', 'Renovación mensual', 'El paciente la elige con una casilla y puede cancelar cuando quiera.')}{op('comisiones_habilitadas', 'Comisión a médicos', 'Al apagarla solo se paga la cuota fija por consulta.')}{op('menores_habilitado', 'Atender de 12 a 17 años', 'Solo malestar general, con madre, padre o tutor presente durante la consulta.' + falta('menores'))}{op('antibioticos_en_linea', 'Vender antibióticos en línea', 'Solo con receta firmada en la consulta y una vez por receta. Controlados no se venden en línea.' + falta('antibioticos'))}{op('transcripcion_habilitada', 'Transcripción de la consulta', 'Solo con permiso del paciente; el audio no se guarda. Falta comprobar que la cuenta de Daily tenga plan de pago; sin él, la consulta sigue normal pero no se guarda texto.')}{op('whatsapp_habilitado', 'Avisos por WhatsApp a médicos', d.servicios.whatsapp ? 'Número conectado. Cada médico elige si quiere recibirlos.' : 'Falta conectar el número de WhatsApp Business (Meta). Mientras tanto no se envía nada por WhatsApp; los médicos reciben sonido y correo.')}</div></Caja>
    <RecordatoriosMessenger />
    <Caja titulo="Pagos y contacto"><div className="grid sm:grid-cols-2 gap-3">{campo('pago_consulta', 'Pago al médico por consulta (MXN)')}{campo('comision_pct', 'Comisión en primera venta (%)')}{campo('envio', 'Envío (MXN)')}{campo('envio_gratis_desde', 'Envío gratis desde (MXN)')}{campo('sin_medico_desde', 'Citas sin médico: desde (hora, 0 a 23)')}{campo('sin_medico_hasta', 'Citas sin médico: hasta (hora, 1 a 24)')}{campo('sin_medico_dias', 'Citas sin médico: días disponibles, contando hoy')}{campo('soporte_email', 'Correo de atención a pacientes')}</div><Button className="mt-3" disabled={!Object.keys(f).length} onClick={() => hacer('ad_ajustes_guardar', f, 'Ajustes guardados', async () => { await cargar(); setF({}); })}>Guardar</Button></Caja>
    <Caja titulo="Revisión del responsable sanitario"><p className="text-sm text-slate-600 mb-2">Marca cada punto cuando el responsable sanitario lo haya revisado. Es solo para tu registro: no bloquea los interruptores.</p><div className="divide-y divide-slate-100">{REVISION.map(([k, t]) => { const r = s.revision_sanitaria?.[k]; return <label key={k} className="flex items-start gap-3 py-3 text-sm"><input type="checkbox" className="w-5 h-5" checked={!!r?.listo} onChange={(e) => hacer('ad_ajustes_guardar', { revision: { clave: k, listo: e.target.checked } }, 'Guardado', cargar)} /><span>{t}{r?.listo && <span className="block text-slate-500">Revisado por {r.por}, {fechaHora(r.fecha)}</span>}</span></label>; })}</div></Caja></div>;
};

const TABS = [['consultas', 'Consultas', Consultas], ['pagina', 'Embudo', EmbudoPagina], ['medicos', 'Médicos', Medicos], ['paquetes', 'Paquetes', Paquetes], ['videos', 'Videos', Videos], ['mensajes', 'Mensajes', () => <Hilos accion="ad_mensajes" yo="admin" />], ['pagos', 'Pagos a médicos', Pagos], ['suscripciones', 'Renovaciones', Suscripciones], ['ajustes', 'Ajustes', Ajustes]];
const AdminTelesalud = () => {
  const [p, setP] = useSearchParams(); const tab = TABS.some(([k]) => k === p.get('ver')) ? p.get('ver') : 'consultas';
  return <div className="space-y-4"><div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-bold text-slate-900 flex-1">Telesalud</h1><Button variant="outline" onClick={() => copiar('https://apolofarmacia.com.mx/consulta')}><Copy className="w-4 h-4 mr-2" />Copiar enlace para pacientes</Button><Button asChild variant="outline"><Link to="/admin/orders">Ver envíos</Link></Button></div>
    <Tabs value={tab} onValueChange={(v) => setP({ ver: v })}><TabsList className="flex-wrap h-auto justify-start">{TABS.map(([k, t]) => <TabsTrigger key={k} value={k}>{t}</TabsTrigger>)}</TabsList>{TABS.map(([k, , C]) => <TabsContent key={k} value={k}><C /></TabsContent>)}</Tabs></div>;
};
export default AdminTelesalud;
