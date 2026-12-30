import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { tele } from '@/lib/telesalud';
import { localDateString } from '@/lib/timezone';
import { GESTION } from './GestionCita';

// Whole chain of /consulta, page load to paid. Page steps are anonymous (a person = a browser tab);
// booking steps are the bookings themselves. Tests are left out by the server.
const PASOS = ['Abrieron la página', 'Tocaron «Ver doctor ahora» o «Ver doctor más tarde»', 'Empezaron a dejar sus datos', 'Nombre y celular guardados', 'Vieron los horarios', 'Eligieron un horario', 'Solicitud guardada', 'Vieron los datos del paciente', 'Completaron datos y consentimientos', 'Contactados por la farmacia', 'Cita confirmada', 'Asistieron', 'Consulta terminada', 'Paquete recomendado', 'Paquete pagado'];
const CORTO = ['Abrieron', 'Tocaron', 'Escribieron', 'Contacto', 'Horarios', 'Eligieron', 'Solicitud', 'Vieron datos', 'Datos listos', 'Contactados', 'Confirmada', 'Asistieron', 'Terminada', 'Recomendado', 'Pagado'];
const TRAMO = { 0: 'Primera pantalla y contacto', 4: 'Horario', 6: 'Solicitud', 12: 'Consulta y paquete' };
const DISP = { movil: 'Celular', tableta: 'Tableta', computadora: 'Computadora', '': 'Sin dato' };
const PERFIL = [['dispositivo', 'Dispositivo', DISP], ['navegador', 'Navegador', { facebook: 'Dentro de Facebook', instagram: 'Dentro de Instagram', normal: 'Navegador normal', '': 'Sin dato' }], ['visita', 'Visita', { nueva: 'Primera vez', regresa: 'Ya había venido', '': 'Sin dato' }], ['referente', 'De dónde llegan', { '': 'Directo o sin dato' }]];
const DONDE = { antes: 'Antes de que cargara la página', horario: 'Eligiendo horario', contacto: 'Nombre y celular', correo: 'Correo y motivo', fila: 'Aviso de que no hay médico conectado', botones: 'Los dos botones', espera: 'Esperando en la fila', sindoctor: 'Sin doctores, dejando sus datos', gracias: 'Ya dejó sus datos', pasar: 'Con doctor, dejando sus datos', aceptar: 'Con cita, confirmando nombre y casilla', datos: 'Datos del paciente' };
const MOTIVO = { general: 'Enfermedad general', peso: 'Control de peso', cabello: 'Caída del cabello', piel: 'Acné y piel', hombre: 'Salud masculina', cronicos: 'Diabetes y presión', ninguno: 'ninguno' };
const CAMPO = { oferta: 'motivo', nombre: 'nombre', telefono: 'celular', email: 'correo', nacimiento: 'fecha de nacimiento', sexo: 'sexo', ubicacion: 'colonia y ciudad', firma: 'firma', tutor_nombre: 'nombre del tutor', tutor_parentesco: 'parentesco', tutor_id: 'identificación del tutor', tutor_presente: 'tutor presente', acepta: 'casilla de 18 años y consentimiento', recibe: 'quién recibe', calle: 'calle', numero: 'número', interior: 'interior', colonia: 'colonia', alcaldia: 'alcaldía', cp: 'código postal', referencias: 'referencias' };
const FIJOS = { ver_ahora: 'Ver doctor ahora', ver_despues: 'Ver doctor más tarde', fila_nombre: 'Guardar nombre en la fila', fila_despues: 'Mejor ver doctor más tarde (desde la fila)', fila_salir: 'Salir de la fila', enviar_nombre: 'Ver horarios', enviar_sindoctor: 'Enviar mis datos', enviar_pasar: 'Entrar con el doctor', enviar_aceptar: 'Confirmar sus datos para entrar', pasar_menor: 'El paciente tiene menos de 18 años', enviar_menor: 'Continuar (menor de 18 años)', volver_llamada: 'Volver a la videollamada', consulta_ahora: 'Entrar a consulta ahora', agendar_despues: 'Agendar para después', fila_agendar: 'Agendar, tras el aviso de que no hay médico', consulta_gratis: 'Consulta gratis', corregir_contacto: 'Corregir celular', ver_medico_ahora: 'Ver a un médico ahora', cambiar_horario: 'Cambiar horario', enviar_contacto: 'Pedir mi cita', enviar_datos: 'Guardar mis datos', hacerlo_despues: 'Hacerlo después', algo_mas: '¿Te interesa algo más?', reintentar: 'Intentar de nuevo', documento: 'Leer un documento', llamar: 'Llamar a la farmacia', escribir_correo: 'Escribir un correo', cookies_aceptar: 'Cookies: Aceptar', cookies_rechazar: 'Cookies: Rechazar', turno_manana: 'Parte del día: Mañana', turno_tarde: 'Parte del día: Tarde', turno_noche: 'Parte del día: Noche', turno_madrugada: 'Parte del día: Madrugada', otro: 'Otro botón' };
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
  return `${{ inicio: 'No cargaron los horarios', reservar: 'No se guardó la solicitud', contacto: 'No se guardó el contacto', correo: 'No se guardó la solicitud', datos: 'No se guardaron los datos del paciente', lista: 'No se guardó el contacto', sindoctor: 'No se guardó el contacto', pasar: 'No se guardaron los datos', fila: 'Falló la conexión con la fila' }[a] || a} (${b === 'RED' || b === 'red' ? 'sin internet' : b})`;
};
const seg = (ms) => ms == null ? 'Sin datos' : `${(ms / 1000).toLocaleString('es-MX', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} s`;
const Tabla = ({ titulo, cabeza, filas, vacio }) => <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5"><h2 className="font-bold text-slate-900 mb-2">{titulo}</h2>{!filas.length ? <p className="text-sm text-slate-500">{vacio}</p> : <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-slate-500"><tr>{cabeza.map((h, i) => <th key={h} className={`py-2 font-medium ${i ? 'text-right pl-4' : 'text-left'}`}>{h}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{filas.map((f) => <tr key={f[0]}>{f.map((x, i) => <td key={i} className={`py-2 ${i ? 'text-right pl-4 tabular-nums' : 'break-words'}`}>{x}</td>)}</tr>)}</tbody></table></div>}</section>;

const accion = (a) => { if (a === 'ninguna') return 'Sin tocar nada'; const k = a.slice(0, a.indexOf(':')), e = a.slice(k.length + 1); return k === 'toque' ? boton(e) : k === 'campo' ? `Escribía: ${CAMPO[e] || e}` : k === 'intento' ? 'Tocó enviar' : k === 'scroll' ? `Bajó hasta ${e}% de la página` : problema(e); };
const pct = (a, b) => b ? `${Math.round((a / b) * 100)}%` : '0%';
const suma = (filas) => filas.reduce((n, x) => { n[x.paso - 1] += Number(x.n); return n; }, Array(PASOS.length).fill(0));
const grupos = (filas, llave) => { const g = new Map(); filas.forEach((x) => { const k = llave(x); g.set(k, [...(g.get(k) || []), x]); }); return [...g].map(([k, v]) => [k, suma(v), v[0]]); };
const POR = { campana: ['Campaña', (x) => x.campana || 'Sin campaña'], dia: ['Fecha', (x) => x.dia], dispositivo: ['Dispositivo', (x) => DISP[x.dispositivo]] };
const bajarCSV = (detalle, f) => {
  // a campaign name comes from the address: quote it and never let a spreadsheet run it as a formula
  const c = (v) => { let t = String(v); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
  const filas = [['Fecha', 'Campaña', 'Dispositivo', 'Número de paso', 'Paso', 'Personas', 'Se fueron', 'Porcentaje que se fue']];
  grupos(detalle, (x) => `${x.dia}|${x.dispositivo}|${x.campana}`).forEach(([, n, x]) => PASOS.forEach((p, i) => { const baja = i ? Math.max(0, n[i - 1] - n[i]) : 0; filas.push([x.dia, x.campana || 'Sin campaña', DISP[x.dispositivo], i + 1, p, n[i], baja, i && n[i - 1] ? Math.round((baja / n[i - 1]) * 100) : 0]); }));
  const url = URL.createObjectURL(new Blob([`\ufeff${filas.map((x) => x.map(c).join(',')).join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `embudo_consulta_${f.desde}_a_${f.hasta}.csv`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const Comparar = ({ detalle }) => {
  const [por, setPor] = useState('campana'); const filas = grupos(detalle, POR[por][1]); if (por !== 'dia') filas.sort((a, b) => b[1][0] - a[1][0]);
  return <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5"><div className="flex flex-wrap items-center justify-between gap-3 mb-2"><h2 className="font-bold text-slate-900">Comparar</h2><label className="text-sm text-slate-700">Por <select aria-label="Comparar por" className="ml-1 h-9 rounded-md border border-slate-300 bg-white px-2" value={por} onChange={(e) => setPor(e.target.value)}>{Object.entries(POR).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}</select></label></div>
    <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-slate-500"><tr><th className="py-2 pr-4 text-left font-medium">{POR[por][0]}</th>{CORTO.map((t) => <th key={t} className="py-2 px-2 text-right font-medium">{t}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{filas.map(([k, n]) => <tr key={k}><td className="py-2 pr-4 whitespace-nowrap">{k}</td>{n.map((v, i) => <td key={CORTO[i]} className="py-2 px-2 text-right tabular-nums align-top">{v}{i > 0 && n[i - 1] > v && <span className="block text-xs text-slate-500">−{pct(n[i - 1] - v, n[i - 1])}</span>}</td>)}</tr>)}</tbody></table></div>
    <p className="text-xs text-slate-500 mt-2">El porcentaje es la parte que se fue desde el paso anterior.</p></section>;
};

const hace = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return localDateString(d); };
const EmbudoPagina = () => {
  const [f, setF] = useState({ desde: hace(6), hasta: hace(0), campana: '*', dispositivo: '' }); const [d, setD] = useState(null);
  useEffect(() => {
    let vivo = true; if (!f.desde || !f.hasta) return undefined;
    const pedir = () => tele('ad_pagina', { desde: f.desde, hasta: f.hasta, dispositivo: f.dispositivo, ...(f.campana === '*' ? {} : { campana: f.campana }) }).then((r) => vivo && setD(r)).catch((e) => vivo && toast.error(e.message));
    pedir(); const t = setInterval(pedir, 30000); return () => { vivo = false; clearInterval(t); };
  }, [f]);
  const rango = [['Hoy', 0, 0], ['Ayer', 1, 1], ['7 días', 6, 0], ['30 días', 29, 0]];
  const n = suma(d?.detalle || []); const total = n[0]; const hay = n.some(Boolean); const g = d?.gestion || {}; const e = d?.correos || {};
  const lista = 'mt-1 block h-10 max-w-[260px] rounded-md border border-slate-300 bg-white px-2 text-sm';
  return <div className="space-y-4">
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex rounded-md border border-slate-300 overflow-hidden" role="group" aria-label="Periodo">{rango.map(([t, a, z]) => { const si = f.desde === hace(a) && f.hasta === hace(z); return <button key={t} type="button" aria-pressed={si} className={`h-10 px-3 text-sm font-medium ${si ? 'bg-[#1E2A8A] text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}`} onClick={() => setF({ ...f, desde: hace(a), hasta: hace(z) })}>{t}</button>; })}</div>
      <label className="text-sm text-slate-700">Desde<Input type="date" className="mt-1 w-40" max={f.hasta} value={f.desde} onChange={(x) => setF({ ...f, desde: x.target.value })} /></label>
      <label className="text-sm text-slate-700">Hasta<Input type="date" className="mt-1 w-40" min={f.desde} value={f.hasta} onChange={(x) => setF({ ...f, hasta: x.target.value })} /></label>
      <label className="text-sm text-slate-700">Campaña<select aria-label="Campaña" className={lista} value={f.campana} onChange={(x) => setF({ ...f, campana: x.target.value })}><option value="*">Todas</option>{[...new Set([...(d?.campanas || []), ...(f.campana === '*' ? [] : [f.campana])])].map((c) => <option key={c} value={c}>{c || 'Sin campaña'}</option>)}</select></label>
      <label className="text-sm text-slate-700">Dispositivo<select aria-label="Dispositivo" className={lista} value={f.dispositivo} onChange={(x) => setF({ ...f, dispositivo: x.target.value })}><option value="">Todos</option>{Object.entries(DISP).filter(([k]) => k).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
      <Button type="button" variant="outline" disabled={!hay} onClick={() => bajarCSV(d.detalle, f)}>Descargar CSV</Button>
    </div>
    {!d ? <p className="text-sm text-slate-500">Cargando…</p> : <>
      <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5"><h2 className="font-bold text-slate-900 mb-3">Del anuncio al paquete pagado</h2>
        {!hay ? <p className="text-sm text-slate-500">Todavía no hay visitas medidas en este periodo.</p> : <ol className="space-y-3">{PASOS.map((t, i) => { const p = total ? Math.min(100, Math.round((n[i] / total) * 100)) : 0; const baja = i ? n[i - 1] - n[i] : 0; return <li key={t}>{TRAMO[i] && <p className={`text-sm font-semibold text-slate-600 ${i ? 'pt-3 mb-2' : 'mb-2'}`}>{TRAMO[i]}</p>}<div className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm"><span className="font-medium text-slate-900">{i + 1}. {t}</span><span className="tabular-nums text-slate-700"><b className="text-slate-900">{n[i]}</b> ({p}%){baja > 0 && <span className="text-slate-500"> · se fueron {baja} ({pct(baja, n[i - 1])})</span>}</span></div><div className="mt-1 h-3 rounded bg-slate-100" aria-hidden="true"><div className="h-3 rounded bg-[#1E2A8A]" style={{ width: `${n[i] ? Math.max(p, 1) : 0}%` }} /></div></li>; })}</ol>}
        <p className="text-xs text-slate-500 mt-4">El porcentaje es sobre quienes abrieron la página. Pasos 1 a 3, 5 y 6: visitas, sin pruebas ni a quien rechaza cookies ({d.rechazaron} en el periodo). Paso 4: personas que dejaron su celular. Pasos 7 a 15: solicitudes por fecha en que se hicieron. Los pasos 4 y 7 a 15 incluyen a quien rechazó cookies. Quien entra a la fila no pasa por los horarios (paso 5); eso no significa que se haya ido. La medición no guarda lo que escriben.</p>{d.anterior?.visitas > 0 && <p className="text-sm text-slate-700 mt-3 rounded-lg bg-slate-50 p-3">Página anterior, que mostraba primero los horarios: {d.anterior.visitas} visitas, {d.anterior.vieron} vieron horarios y {d.anterior.eligieron} {d.anterior.eligieron === 1 ? 'eligió' : 'eligieron'} uno. No se suman aquí porque sus pasos iban en otro orden.</p>}{d.campos_antes?.visitas > 0 && <p className="text-sm text-slate-700 mt-3 rounded-lg bg-slate-50 p-3">Página anterior, que pedía primero nombre y celular: {d.campos_antes.visitas} visitas y {d.campos_antes.dejaron} {d.campos_antes.dejaron === 1 ? 'dejó' : 'dejaron'} sus datos. Tampoco se suman.</p>}</section>
      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <Tabla titulo="Los dos botones" cabeza={['Botón', 'Personas', 'Toques', 'De quienes abrieron']} filas={[['Ver doctor ahora', 'ver_ahora'], ['Ver doctor más tarde', 'ver_despues']].map(([t, k]) => [t, d.primera?.[k]?.personas || 0, d.primera?.[k]?.toques || 0, pct(d.primera?.[k]?.personas || 0, total)])} vacio="" />
        <Tabla titulo="Qué pasó en la fila de «Ver doctor ahora»" cabeza={['Paso', 'Entradas', 'Parte']} filas={d.fila?.entraron ? [['Entraron a la fila', 'entraron'], ['Escribieron su nombre', 'nombre'], ['Los tomó un doctor', 'tomadas'], ['Llegaron a los 3 minutos', 'tres'], ['Dejaron sus datos después de los 3 minutos', 'datos'], ['Se fueron mientras esperaban', 'salieron'], ['Esperando en este momento', 'esperando']].map(([t, k]) => [t, d.fila[k], pct(d.fila[k], d.fila.entraron)]) : []} vacio="Todavía nadie ha entrado a la fila en este periodo." />
      </div>
      {d.messenger && <div className="grid lg:grid-cols-2 gap-4 items-start">
        <div className="min-w-0"><Tabla titulo="Recordatorios por Messenger" cabeza={['Recordatorio', 'Enviados', 'Tocaron', 'Fila', 'Datos', 'Citas']} filas={(d.messenger.recordatorios || []).map((x) => [x.n === 1 ? '3 horas' : '20 horas', x.enviados, x.tocaron, x.fila, x.datos, x.citas])} vacio="" />
          <p className="text-xs text-slate-500 mt-2 px-1">Personas, por el día en que se envió el recordatorio. Sin pruebas ni a quien rechazó cookies. No cambia con los filtros de campaña ni dispositivo.</p></div>
        <Tabla titulo="Chats de Messenger" cabeza={['Qué pasó', 'Personas']} filas={d.messenger.chats?.total ? [['Escribieron o abrieron el chat', d.messenger.chats.total], ['Contestaron y se cancelaron', d.messenger.chats.respondio], ['Pidieron ALTO', d.messenger.chats.alto], ['Usaron el enlace y se cancelaron', d.messenger.chats.sitio], ['Recordatorios que Meta no aceptó', (d.messenger.recordatorios || []).reduce((a, x) => a + x.fallaron, 0)]] : []} vacio="Todavía no hay chats en este periodo." />
      </div>}
      {hay && <Comparar detalle={d.detalle} />}
      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <div className="space-y-4">
          <Tabla titulo="Dónde se quedaron quienes no pidieron cita" cabeza={['Último paso y última acción', 'Personas']} filas={d.salidas.map((x) => [`${DONDE[x.paso] || x.paso}: ${accion(x.accion)}`, x.personas])} vacio="Sin datos todavía." />
          <Tabla titulo="Campos que empezaron y no terminaron" cabeza={['Campo', 'Empezaron', 'Sin terminar']} filas={d.campos.map((x) => [`${CAMPO[x.elemento.replace(/^e\d_/, '')] || (x.elemento.startsWith('c_') ? `consentimiento ${x.elemento.slice(2).replace(/_/g, ' ')}` : x.elemento.startsWith('mas_') ? `también le interesa ${MOTIVO[x.elemento.slice(4)] || ''}` : x.elemento)} (${{ datos: 'datos del paciente', correo: 'para la cita', nombre: 'en la fila', espera: 'en la fila', sindoctor: 'sin doctores', pasar: 'con doctor' }[x.paso] || 'para más tarde'})`, x.empezaron, x.sin_terminar])} vacio="Todavía nadie ha empezado a escribir." />
          <Tabla titulo="Botones más tocados" cabeza={['Botón', 'Personas', 'Toques']} filas={d.botones.map((x) => [boton(x.elemento), x.personas, x.toques])} vacio="Todavía nadie ha tocado un botón." />
          <Tabla titulo="Preguntas frecuentes abiertas" cabeza={['Pregunta', 'Personas', 'Veces']} filas={d.preguntas.map((x) => [x.elemento.slice(9).replace(/-/g, ' '), x.personas, x.toques])} vacio="Nadie ha abierto una pregunta." />
        </div>
        <div className="space-y-4">
          <Tabla titulo="Después de la solicitud" cabeza={['Medida', 'Solicitudes']} filas={n[5] ? [['Correo a administradores enviado', e.admin_enviado], ['Correo a administradores falló', e.admin_fallo], ['Correo al paciente enviado', e.paciente_enviado], ['Correo al paciente falló', e.paciente_fallo], ...GESTION.map(([k, t]) => [`Marcadas: ${t}`, g[k] || 0]), ['Sin marcar', g.ninguna || 0]] : []} vacio="Todavía no hay solicitudes." />
          <Tabla titulo="Hasta dónde bajan y cuánto se quedan" cabeza={['Medida', 'Resultado']} filas={total ? [...d.scroll.map((x) => [`Bajaron al menos ${x.pct}% de la página`, `${x.personas} (${pct(x.personas, total)})`]), ['Tiempo con la página a la vista (mitad de las visitas)', seg(d.tiempo?.mediana)], ['Veces que enviaron nombre y celular para más tarde', d.intentos?.contacto?.veces || 0]] : []} vacio="Sin datos todavía." />
          <Tabla titulo="Espera para ver los horarios, ya con sus datos" cabeza={['Medida', 'Tiempo']} filas={d.carga?.visitas ? [['La mitad espera menos de', seg(d.carga.mediana)], ['9 de cada 10 esperan menos de', seg(d.carga.lentas)]] : []} vacio="Sin datos todavía." />
          {PERFIL.map(([k, t, nom]) => <Tabla key={k} titulo={t} cabeza={['Tipo', 'Personas', 'Dejaron datos', 'Pidieron cita']} filas={d.perfil.filter((x) => x.grupo === k).map((x) => [nom[x.valor] ?? x.valor, x.personas, x.dejaron, x.reservaron])} vacio="Sin datos todavía." />)}
          <Tabla titulo="Errores" cabeza={['Qué pasó', 'Personas', 'Veces']} filas={d.errores.map((x) => [problema(x.elemento), x.personas, x.veces])} vacio="Sin errores en este periodo." />
        </div>
      </div></>}
  </div>;
};
export default EmbudoPagina;
