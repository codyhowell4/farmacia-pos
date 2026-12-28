import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, Clock3, FileText, FlaskConical, Package, UserX } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { supabase } from '@/lib/supabase';
import { getPrescriptionById } from '@/lib/db';
import { useTele } from '@/components/telesalud/TeleContext';
import { tele, pesos } from '@/lib/telesalud';
import PostVisitDialog from './PostVisitDialog';
import SignRecetaButton from './SignRecetaButton';

const PEDIDO = { recomendado: ['El paciente está viendo la recomendación', 'text-amber-700'], por_pagar: ['Pago pendiente', 'text-amber-700'], pagado: ['Pagado', 'text-emerald-700'], rechazado: ['El paciente prefirió no pagar ahora', 'text-slate-600'] };
const Caja = ({ icono: I, titulo, children }) => <section className="bg-white rounded-xl border border-slate-200 p-4"><h3 className="font-semibold text-slate-900 flex items-center gap-2 mb-2"><I className="w-4 h-4 text-[#1E2A8A]" />{titulo}</h3>{children}</section>;

/** Video visit: call, patient summary, note + receta (docked), packages and live payment status. */
const TeleLlamada = () => {
  const { consultaId } = useParams();
  const navigate = useNavigate();
  const { actualizar } = useTele();
  const marco = useRef(null);
  const llamada = useRef(null);
  const lineas = useRef([]);
  const [d, setD] = useState(null);
  const [cita, setCita] = useState(null);
  const [paq, setPaq] = useState(null);
  const [sinFirmar, setSinFirmar] = useState([]);
  const [error, setError] = useState('');
  const [transcribe, setTranscribe] = useState('');
  const [nota, setNota] = useState(false);
  const [labs, setLabs] = useState([]);
  const [verLabs, setVerLabs] = useState(false);
  const [ocupado, setOcupado] = useState('');
  const terminando = useRef(false);

  const cargar = useCallback(async () => {
    try { setD(await tele('dr_llamada', { consulta: consultaId })); } catch (e) { setError(e.message); }
  }, [consultaId]);
  const paquetes = useCallback(() => tele('dr_paquetes', { consulta: consultaId }).then(setPaq).catch((e) => toast.error(e.message)), [consultaId]);

  useEffect(() => { cargar(); const t = setInterval(cargar, 3000); return () => clearInterval(t); }, [cargar]);
  // A newly signed receta can unlock the packages.
  const firmadas = d?.recetas?.length || 0;
  const abierta = d?.consulta?.estado === 'aceptada';
  useEffect(() => { if (abierta) paquetes(); }, [abierta, firmadas, paquetes]);
  // Opens once for a visit in progress and stays up while the doctor wraps up.
  const [conVideo, setConVideo] = useState(false);
  useEffect(() => { if (abierta) setConVideo(true); }, [abierta]);

  const citaId = d?.consulta?.cita;
  const cliente = cita?.customer_id;
  const revisarRecetas = useCallback(async () => {
    if (!citaId) return;
    const { data } = await supabase.from('prescriptions').select('*, customers(full_name, curp, date_of_birth, sexo, height, weight)').eq('appointment_id', citaId).is('signature', null).eq('is_voided', false);
    setSinFirmar(data || []);
  }, [citaId]);
  useEffect(() => {
    if (!citaId) return;
    supabase.from('appointments').select('*, customers(full_name, phone, email, curp, date_of_birth, sexo, height, weight)').eq('id', citaId).single().then(({ data }) => setCita(data));
    revisarRecetas();
  }, [citaId, revisarRecetas]);
  useEffect(() => { if (!nota) revisarRecetas(); }, [nota, firmadas, revisarRecetas]);

  // Video (Daily). Never recorded. The transcript starts only with the
  // patient's signed consent and the setting on; only text is kept.
  useEffect(() => {
    if (!conVideo) return undefined;
    let vivo = true;
    (async () => {
      try {
        const [{ default: Daily }, v] = await Promise.all([import('@daily-co/daily-js'), tele('dr_entrar', { consulta: consultaId })]);
        if (!vivo || !marco.current) return;
        const c = Daily.createFrame(marco.current, { iframeStyle: { width: '100%', height: '100%', border: '0', borderRadius: '16px' }, showLeaveButton: false, showFullscreenButton: true, lang: 'es' });
        llamada.current = c;
        if (v.transcribir) {
          c.on('transcription-started', () => setTranscribe('activa'));
          c.on('transcription-stopped', () => setTranscribe('detenida'));
          c.on('transcription-error', () => setTranscribe('error'));
          c.on('transcription-message', (m) => {
            const local = c.participants().local?.session_id;
            lineas.current.push({ quien: m.participantId === local ? 'medico' : 'paciente', texto: m.text, t: new Date(m.timestamp || Date.now()).toISOString() });
          });
          c.on('joined-meeting', () => { try { c.startTranscription({ language: 'es', model: 'nova-2', punctuate: true }); } catch { setTranscribe('error'); } });
        }
        await c.join({ url: v.url, token: v.token });
      } catch (e) { if (vivo) setError(e?.message || 'No se pudo abrir la videollamada'); }
    })();
    return () => { vivo = false; llamada.current?.destroy(); llamada.current = null; };
  }, [consultaId, conVideo]);

  const accion = async (nombre, fn) => { setOcupado(nombre); try { await fn(); await cargar(); } catch (e) { toast.error(e.message); } finally { setOcupado(''); } };
  const recomendar = (p) => accion(p.id, async () => { await tele('dr_recomendar', { consulta: consultaId, paquete: p.id }); toast.success('El paciente ya ve tu recomendación'); });

  const terminada = async () => {
    if (terminando.current) return;
    terminando.current = true;
    try {
      if (lineas.current.length) await tele('dr_transcripcion', { consulta: consultaId, lineas: lineas.current }).catch(() => toast.error('No se pudo guardar la transcripción'));
      await revisarRecetas();
      await tele('dr_terminada', { consulta: consultaId });
      toast.success('Consulta terminada. El paciente recibirá su receta por correo.');
    } catch (e) { toast.error(e.message); } finally { terminando.current = false; actualizar(); cargar(); }
  };

  if (error && !d) return <div className="bg-white rounded-xl border p-6"><p className="text-slate-800">{error}</p><Button className="mt-4" onClick={() => navigate('/doctor/telesalud')}>Volver a Telesalud</Button></div>;
  const c = d?.consulta;
  const activa = c?.estado === 'aceptada';
  const juntos = c?.en_llamada === true; // the server refuses recommendations otherwise
  const pagado = d?.pedidos?.some((p) => p.tipo === 'paquete' && p.estado === 'pagado');

  return (
    <div className="space-y-4 pb-24">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-bold text-slate-900 flex-1 min-w-[200px]">{c ? `${c.paciente.nombre}${c.paciente.edad != null ? `, ${c.paciente.edad} años` : ''}` : 'Consulta'}</h2>
        {c && activa && <span className={`text-sm font-medium ${juntos ? 'text-emerald-700' : 'text-amber-700'}`}>{juntos ? 'Paciente en la videollamada' : c.paciente_conectado ? 'Paciente en línea, aún no entra a la videollamada' : 'El paciente aún no se conecta'}</span>}
      </div>
      {error && <p className="rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm p-3">{error}</p>}
      <div className={`grid gap-4 ${nota ? '' : 'xl:grid-cols-5'}`}>
        <div className={nota ? 'xl:max-w-[calc(50vw-204px)]' : 'xl:col-span-3'}>
          {conVideo && <div ref={marco} className="w-full h-[56vh] min-h-[320px] rounded-2xl bg-[#141B5E]" />}
          {c && !conVideo && <p className="rounded-xl border border-slate-200 bg-white p-4 text-slate-700">Esta consulta ya terminó.</p>}
          {transcribe && <p className="text-sm text-slate-600 mt-2">{{ activa: 'Transcripción activa con permiso del paciente.', detenida: 'Transcripción detenida.', error: 'La transcripción no está disponible; la consulta sigue normal.' }[transcribe]} {transcribe === 'activa' && <button type="button" className="underline" onClick={() => llamada.current?.stopTranscription()}>Detener</button>}</p>}
          <div className="flex flex-wrap gap-2 mt-3">
            {activa && <Button className="h-12 bg-[#1E2A8A] hover:bg-[#141B5E]" disabled={!cita} onClick={() => setNota(true)}><FileText className="w-4 h-4 mr-2" /> Nota y receta</Button>}
            {cliente && <Button variant="outline" className="h-12" onClick={() => window.open(`/doctor/customers/${cliente}`, '_blank')}>Abrir expediente</Button>}
            {activa && firmadas === 0 && !c.paciente_conectado && <Button variant="ghost" className="h-12 text-slate-600" onClick={() => window.confirm('¿Cerrar la consulta porque el paciente no se conectó? No genera pago.') && accion('no', async () => { await tele('dr_no_llego', { consulta: consultaId }); actualizar(); navigate('/doctor/telesalud'); })}><UserX className="w-4 h-4 mr-2" /> No se conectó</Button>}
            {c && !activa && <Button className="h-12" onClick={() => navigate('/doctor/telesalud')}>Volver a Telesalud</Button>}
          </div>
        </div>
        <div className={`space-y-4 ${nota ? 'xl:max-w-[calc(50vw-204px)]' : 'xl:col-span-2'}`}>
          {sinFirmar.map((rx) => (
            <section key={rx.id} className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center gap-3"><p className="flex-1 text-sm text-amber-900 min-w-[180px]">La receta {rx.prescription_number} no está firmada. El paciente no la verá hasta que la firmes.</p>
              <SignRecetaButton prescription={rx} customer={rx.customers} onSigned={async () => { await getPrescriptionById(rx.id).catch(() => {}); revisarRecetas(); cargar(); if (!activa) tele('dr_terminada', { consulta: consultaId }).catch(() => {}); }} /></section>
          ))}
          {c && <Caja icono={FileText} titulo={`Motivo principal: ${c.oferta}`}>
            <dl className="text-sm space-y-1 text-slate-700">
              {c.adicionales?.length > 0 && <div className="font-semibold text-slate-900"><dt className="inline">También le interesa: </dt><dd className="inline">{c.adicionales.join(', ')}</dd></div>}
              {c.motivo && <div><dt className="inline font-medium">En sus palabras: </dt><dd className="inline">{c.motivo}</dd></div>}
              <div><dt className="inline font-medium">Se conecta desde: </dt><dd className="inline">{c.ubicacion}</dd></div>
              {c.tutor && <div className="text-amber-800"><dt className="inline font-medium">Menor de edad. Tutor presente: </dt><dd className="inline">{c.tutor}</dd></div>}
            </dl></Caja>}
          {(d?.pedidos || []).filter((p) => PEDIDO[p.estado]).map((p) => (
            <section key={p.id} aria-live="polite" className="bg-white rounded-xl border border-slate-200 p-4 flex items-center gap-3">
              {p.estado === 'pagado' ? <CheckCircle2 className="w-6 h-6 text-emerald-600" /> : <Clock3 className="w-6 h-6 text-amber-600" />}
              <p className="flex-1 text-sm"><b>{p.nombre}</b> · {pesos(p.total)}<span className={`block font-semibold ${PEDIDO[p.estado][1]}`}>{PEDIDO[p.estado][0]}</span></p>
            </section>
          ))}
          {activa && !pagado && <Caja icono={Package} titulo="Recomendar un paquete">
            {!paq ? <p className="text-sm text-slate-500">Cargando…</p> : !paq.paquetes.length ? <p className="text-sm text-slate-500">No hay paquetes activos para este motivo.</p> : (
              <>{!juntos && <p className="text-sm font-medium text-amber-800 mb-3">Podrás recomendar cuando el paciente esté contigo en la videollamada.</p>}<p className="text-sm text-slate-600 mb-3">Explica el paquete y su precio. Al tocarlo, el paciente lo ve en su pantalla y decide si paga. Tú nunca ves su tarjeta.</p>
              <div className="space-y-2">{paq.paquetes.map((p) => (
                <div key={p.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex items-center gap-3"><p className="flex-1">{c.adicionales?.length > 0 && <span className="block text-xs font-semibold text-[#1E2A8A]">{p.oferta}</span>}<b>Paquete {p.nivel}: {p.nombre}</b><span className="block text-sm text-slate-600">{pesos(p.precio)} al mes</span></p>
                    <Button disabled={!juntos || !!p.problema || !!ocupado} onClick={() => recomendar(p)}>{ocupado === p.id ? 'Enviando…' : 'Recomendar'}</Button></div>
                  <ul className="mt-2 text-sm text-slate-600 list-disc pl-5">{(p.incluye || []).map((x) => <li key={x}>{x}</li>)}</ul>
                  {p.receta_pide.length > 0 && <p className="mt-2 text-sm text-slate-700">En la receta: {p.receta_pide.map((r) => r.producto).join(', ')}</p>}
                  {p.problema && <p className="mt-2 text-sm font-medium text-amber-800">{p.problema}</p>}
                </div>))}</div></>)}
          </Caja>}
          {activa && paq && <Caja icono={FlaskConical} titulo="Estudios de laboratorio">
            {!verLabs ? <Button variant="outline" onClick={() => setVerLabs(true)}>Elegir estudios</Button> : (
              <><p className="text-sm text-slate-600 mb-2">Se pagan aparte y se toman en sucursal.{!juntos && ' Podrás enviarlos cuando el paciente esté en la videollamada.'}</p>
              <div className="max-h-56 overflow-y-auto space-y-1">{paq.laboratorios.map((l) => <label key={l.id} className="flex items-center gap-3 text-sm min-h-[40px]"><input type="checkbox" className="w-5 h-5" checked={labs.includes(l.id)} onChange={(e) => setLabs(e.target.checked ? [...labs, l.id] : labs.filter((x) => x !== l.id))} /><span className="flex-1">{l.nombre}</span>{pesos(l.precio)}</label>)}</div>
              <Button className="mt-3" disabled={!juntos || !labs.length || !!ocupado} onClick={() => accion('lab', async () => { await tele('dr_recomendar_lab', { consulta: consultaId, estudios: labs }); setLabs([]); setVerLabs(false); toast.success('El paciente ya ve los estudios'); })}>Enviar al paciente</Button></>)}
          </Caja>}
        </div>
      </div>
      {cita && <PostVisitDialog docked open={nota} onOpenChange={setNota} appointment={cita} ubicacionPaciente={c?.ubicacion || ''} onSaved={terminada} />}
    </div>
  );
};
export default TeleLlamada;
