import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, Clock3, FileText, FlaskConical, FolderOpen, UserX } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { supabase } from '@/lib/supabase';
import { getPrescriptionById } from '@/lib/db';
import { useTele } from '@/components/telesalud/TeleContext';
import { tele, pesos } from '@/lib/telesalud';
import PostVisitDialog from './PostVisitDialog';
import SignRecetaButton from './SignRecetaButton';
import FichaTele, { SEXO } from './FichaTele';
import DatosBasicos, { faltaBasico } from './DatosBasicos';
import PaquetesTele from './PaquetesTele';
import PatientWorkspace from './PatientWorkspace';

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
  const [ficha, setFicha] = useState(null);
  const [expediente, setExpediente] = useState(''); // tab to open, '' = closed
  const lado = nota || !!expediente; // keep the patient's face visible beside the panel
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

  const estadoConsulta = d?.consulta?.estado;
  const completo = d?.consulta?.datos_pendientes === false; // their form arrived: refresh email, birth date and consents
  useEffect(() => { if (estadoConsulta) tele('dr_ficha', { consulta: consultaId }).then(setFicha).catch((e) => toast.error(e.message)); }, [consultaId, estadoConsulta, completo]);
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
  const recomendar = (p, confirmo) => accion(p.id, async () => { await tele('dr_recomendar', { consulta: consultaId, paquete: p.id, confirmo }); toast.success('El paciente ya ve tu recomendación'); });

  const terminada = async () => {
    if (terminando.current) return;
    terminando.current = true;
    try {
      if (lineas.current.length) await tele('dr_transcripcion', { consulta: consultaId, lineas: lineas.current }).catch(() => toast.error('No se pudo guardar la transcripción'));
      await revisarRecetas();
      await tele('dr_terminada', { consulta: consultaId });
      toast.success(d?.consulta?.sin_correo ? 'Consulta terminada. Su receta y sus planes le llegarán en cuanto deje su correo.' : 'Consulta terminada. El paciente recibirá su receta por correo.');
    } catch (e) { toast.error(e.message); } finally { terminando.current = false; actualizar(); cargar(); }
  };

  if (error && !d) return <div className="bg-white rounded-xl border p-6"><p className="text-slate-800">{error}</p><Button className="mt-4" onClick={() => navigate('/doctor/telesalud')}>Volver a Telesalud</Button></div>;
  const c = d?.consulta;
  const activa = c?.estado === 'aceptada';
  const faltaRx = c?.rapida && c.datos_pendientes ? (c.menor ? 'un tutor: el paciente es menor de edad' : faltaBasico(c.paciente)) : '';
  const juntos = c?.en_llamada === true; // the server refuses recommendations otherwise
  const pagado = d?.pedidos?.some((p) => p.tipo === 'paquete' && p.estado === 'pagado');

  return (
    <div className="space-y-4 pb-24">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-bold text-slate-900 flex-1 min-w-[200px]">{c ? [c.paciente.nombre, c.paciente.edad != null && `${c.paciente.edad} años`, SEXO[c.paciente.sexo]].filter(Boolean).join(', ') : 'Consulta'}</h2>
        {c && activa && <span className={`text-sm font-medium ${juntos ? 'text-emerald-700' : 'text-amber-700'}`}>{juntos ? 'Paciente en la videollamada' : c.paciente_conectado ? 'Paciente en línea, aún no entra a la videollamada' : 'El paciente aún no se conecta'}</span>}
      </div>
      {error && <p className="rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm p-3">{error}</p>}
      <div className={`grid gap-4 ${lado ? '' : 'xl:grid-cols-5'}`}>
        <div className={lado ? 'xl:max-w-[calc(50vw-204px)]' : 'xl:col-span-3'}>
          {conVideo && <div ref={marco} className="w-full h-[56vh] min-h-[320px] rounded-2xl bg-[#141B5E]" />}
          {c && !conVideo && <p className="rounded-xl border border-slate-200 bg-white p-4 text-slate-700">Esta consulta ya terminó.</p>}
          {transcribe && <p className="text-sm text-slate-600 mt-2">{{ activa: 'Transcripción activa con permiso del paciente.', detenida: 'Transcripción detenida.', error: 'La transcripción no está disponible; la consulta sigue normal.' }[transcribe]} {transcribe === 'activa' && <button type="button" className="underline" onClick={() => llamada.current?.stopTranscription()}>Detener</button>}</p>}
          <div className="flex flex-wrap gap-2 mt-3">
            {activa && <Button className="h-12 bg-[#1E2A8A] hover:bg-[#141B5E]" disabled={!cita} onClick={() => setNota(true)}><FileText className="w-4 h-4 mr-2" /> Nota y receta</Button>}
            {cliente && <Button variant="outline" className="h-12" onClick={() => setExpediente('consulta')}><FolderOpen className="w-4 h-4 mr-2" /> Abrir expediente</Button>}
            {activa && firmadas === 0 && !c.paciente_conectado && <Button variant="ghost" className="h-12 text-slate-600" onClick={() => window.confirm('¿Cerrar la consulta porque el paciente no se conectó? No genera pago.') && accion('no', async () => { await tele('dr_no_llego', { consulta: consultaId }); actualizar(); navigate('/doctor/telesalud'); })}><UserX className="w-4 h-4 mr-2" /> No se conectó</Button>}
            {activa && firmadas === 0 && c.menor && <Button variant="ghost" className="h-12 text-slate-600" onClick={() => window.confirm('¿Cerrar la consulta porque es menor de edad y no hay tutor? No genera pago. La farmacia ya recibió el aviso para llamar.') && accion('no', async () => { await tele('dr_no_llego', { consulta: consultaId }); actualizar(); navigate('/doctor/telesalud'); })}><UserX className="w-4 h-4 mr-2" /> Cerrar: es menor de edad</Button>}
            {c && !activa && <Button className="h-12" onClick={() => navigate('/doctor/telesalud')}>Volver a Telesalud</Button>}
          </div>
        </div>
        <div className={`space-y-4 ${lado ? 'xl:max-w-[calc(50vw-204px)]' : 'xl:col-span-2'}`}>
          {sinFirmar.map((rx) => (
            <section key={rx.id} className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center gap-3"><p className="flex-1 text-sm text-amber-900 min-w-[180px]">La receta {rx.prescription_number} no está firmada. El paciente no la verá hasta que la firmes.</p>
              {faltaRx ? <p className="text-sm font-medium text-amber-900">Para firmarla falta {faltaRx}.</p> : <SignRecetaButton prescription={rx} customer={rx.customers} onSigned={async () => { await getPrescriptionById(rx.id).catch(() => {}); revisarRecetas(); cargar(); if (!activa) tele('dr_terminada', { consulta: consultaId }).catch(() => {}); }} />}</section>
          ))}
          {c?.rapida && c.datos_pendientes && c.cita && <DatosBasicos key={`${c.paciente.edad}${c.paciente.sexo}`} cita={c.cita} p={c.paciente} menor={c.menor} onGuardado={cargar} />}
          {c && <FichaTele c={c} f={ficha} />}
          {(d?.pedidos || []).filter((p) => PEDIDO[p.estado]).map((p) => (
            <section key={p.id} aria-live="polite" className="bg-white rounded-xl border border-slate-200 p-4 flex items-center gap-3">
              {p.estado === 'pagado' ? <CheckCircle2 className="w-6 h-6 text-emerald-600" /> : <Clock3 className="w-6 h-6 text-amber-600" />}
              <p className="flex-1 text-sm"><b>{p.nombre}</b> · {pesos(p.total)}<span className={`block font-semibold ${PEDIDO[p.estado][1]}`}>{PEDIDO[p.estado][0]}</span>{p.estado === 'pagado' && p.con_planes && <span className="block text-slate-700">Escribe sus planes en la nota: le llegan por correo al terminar. Agenda su próxima consulta a 1 mes en la nota.</span>}</p>
            </section>
          ))}
          {activa && !pagado && <PaquetesTele paq={paq} juntos={juntos} ocupado={ocupado} onRecomendar={recomendar} />}
          {activa && paq && <Caja icono={FlaskConical} titulo="Estudios de laboratorio">
            {!verLabs ? <Button variant="outline" onClick={() => setVerLabs(true)}>Elegir estudios</Button> : (
              <><p className="text-sm text-slate-600 mb-2">Se pagan aparte y se toman en sucursal.{!juntos && ' Podrás enviarlos cuando el paciente esté en la videollamada.'}</p>
              <div className="max-h-56 overflow-y-auto space-y-1">{paq.laboratorios.map((l) => <label key={l.id} className="flex items-center gap-3 text-sm min-h-[40px]"><input type="checkbox" className="w-5 h-5" checked={labs.includes(l.id)} onChange={(e) => setLabs(e.target.checked ? [...labs, l.id] : labs.filter((x) => x !== l.id))} /><span className="flex-1">{l.nombre}</span>{pesos(l.precio)}</label>)}</div>
              <Button className="mt-3" disabled={!juntos || !labs.length || !!ocupado} onClick={() => accion('lab', async () => { await tele('dr_recomendar_lab', { consulta: consultaId, estudios: labs }); setLabs([]); setVerLabs(false); toast.success('El paciente ya ve los estudios'); })}>Enviar al paciente</Button></>)}
          </Caja>}
        </div>
      </div>
      {cita && <PostVisitDialog docked open={nota} onOpenChange={setNota} appointment={cita} ubicacionPaciente={c?.seguimiento ? '' : c?.ubicacion || ''} enVivo={c?.cita ? c : null} planesPaquete={d?.planes} onDatos={cargar} onSaved={terminada} onGoToConsents={() => setExpediente('consent')} />}
      {/* Over the call, not instead of it: the video frame stays mounted and visible at the side */}
      <Dialog open={!!expediente && !!cliente} onOpenChange={(o) => { if (!o) setExpediente(''); }} modal={false}>
        <DialogContent className="max-w-none p-4 sm:p-6 shadow-2xl border-slate-300 bg-slate-50 content-start" aria-describedby={undefined}
          style={{ left: 'auto', right: 12, top: 76, transform: 'none', height: 'calc(100vh - 88px)', maxHeight: 'none', width: window.innerWidth >= 1280 ? 'calc(50vw - 144px)' : 'calc(100vw - 24px)' }}
          onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader><DialogTitle>Expediente del paciente</DialogTitle></DialogHeader>
          {expediente && <PatientWorkspace key={expediente} embebido pacienteId={cliente} pestana={expediente} />}
        </DialogContent>
      </Dialog>
    </div>
  );
};
export default TeleLlamada;
