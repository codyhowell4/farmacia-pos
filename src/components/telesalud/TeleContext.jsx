import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellRing, Video, VolumeX } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { tele, reloj, sonar, sonidoListo, activarSonido } from '@/lib/telesalud';

const Ctx = createContext({ estado: null });
export const useTele = () => useContext(Ctx);

/**
 * Keeps the doctor's telesalud state fresh on every doctor screen: heartbeat
 * while online, the ringing alert (repeats until accepted or passed) and the
 * system notification. In-store doctors who are not in telesalud: one request.
 */
export const TeleProvider = ({ children }) => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [estado, setEstado] = useState(null);
  const [aceptando, setAceptando] = useState('');
  const [mudo, setMudo] = useState(false);
  const enCurso = useRef(false);
  const vistas = useRef(new Set());
  const esMedico = user?.role === 'doctor';

  const actualizar = useCallback(async () => {
    if (enCurso.current) return;
    enCurso.current = true;
    try { setEstado(await tele('dr_estado', { latido: true })); } catch { /* next tick retries */ } finally { enCurso.current = false; }
  }, []);

  const aprobado = estado?.medico?.estado === 'aprobado';
  const enLinea = aprobado && estado?.medico?.en_linea;
  useEffect(() => { if (esMedico) actualizar(); }, [esMedico, actualizar]);
  useEffect(() => {
    if (!esMedico || !estado?.medico) return undefined;
    return reloj(actualizar, enLinea ? 5000 : 30000);
  }, [esMedico, !!estado?.medico, enLinea, actualizar]); // eslint-disable-line react-hooks/exhaustive-deps

  // Browsers only allow sound after a touch: unlock it on the first one.
  useEffect(() => {
    if (!enLinea) return undefined;
    const abrir = () => activarSonido().then((ok) => { if (ok) { setMudo(false); window.removeEventListener('click', abrir); } }).catch(() => {});
    window.addEventListener('click', abrir);
    return () => window.removeEventListener('click', abrir);
  }, [enLinea]);

  const alertas = estado?.alertas || [];
  // Tapped «Ver doctor ahora» on the page and nobody has taken them. Out as soon as they leave or after 3 minutes.
  const fila = enLinea ? (estado?.fila || []).filter((f) => !f.tomada) : [];
  const conPaciente = (estado?.fila || []).some((f) => f.tomada);
  const primero = !conPaciente && fila[0];
  const ocupado = (estado?.activas || []).length > 0;
  useEffect(() => {
    const suena = (alertas.length > 0 || !!primero) && !ocupado;
    sonar(suena);
    setMudo(suena && !sonidoListo());
    if (suena && 'Notification' in window && Notification.permission === 'granted') {
      [...alertas, ...(primero ? [primero] : [])].filter((a) => !vistas.current.has(a.id)).forEach((a) => {
        vistas.current.add(a.id);
        const n = new Notification('Hay un paciente en espera', { body: 'Toca para abrir tu panel de telesalud.', tag: a.id, requireInteraction: true });
        n.onclick = () => { window.focus(); n.close(); };
      });
    }
    return () => sonar(false);
  }, [alertas.length, primero?.id, ocupado]); // eslint-disable-line react-hooks/exhaustive-deps

  const aceptar = async (id) => {
    setAceptando(id);
    try {
      await tele('dr_aceptar', { consulta: id });
      navigate(`/doctor/telesalud/${id}`);
    } catch (e) { toast.error(e.message); } finally { setAceptando(''); actualizar(); }
  };
  const tomar = async (id) => {
    setAceptando(id);
    try { await tele('dr_fila', { fila: id }); toast.success('El paciente está llenando sus datos. Te avisamos cuando esté listo.'); } catch (e) { toast.error(e.message); } finally { setAceptando(''); actualizar(); }
  };
  const pasar = async (id) => { try { await tele('dr_pasar', { consulta: id }); } catch (e) { toast.error(e.message); } actualizar(); };

  return (
    <Ctx.Provider value={{ estado, actualizar, aceptar, tomar, tomando: aceptando }}>
      {children}
      {!ocupado && (alertas.length > 0 || primero) && (
        <div role="alertdialog" aria-label="Paciente en espera" className="fixed inset-x-3 bottom-3 sm:left-auto sm:right-4 sm:w-96 z-[70] space-y-3">
          {primero && (
            <div className="rounded-2xl bg-[#141B5E] text-white shadow-2xl p-5">
              <p className="flex items-center gap-2 text-sm text-white/80"><BellRing className="w-5 h-5 animate-bounce" /> Quiere ver doctor ahora{fila.length > 1 && ` (${fila.length} en la fila)`}</p>
              <p className="mt-1 text-lg font-bold">{primero.nombre || 'Sin nombre'}{primero.es_prueba && ' (Prueba)'}</p>
              <p className="text-sm text-white/80">{primero.motivo || 'Motivo sin indicar'}</p>
              <Button className="mt-4 w-full h-12 bg-white text-[#141B5E] hover:bg-slate-100 font-bold" disabled={!!aceptando} onClick={() => tomar(primero.id)}><Video className="w-5 h-5 mr-2" /> Atender</Button>
              {mudo && !alertas.length && <button type="button" className="mt-3 flex items-center gap-2 text-sm underline" onClick={async () => { await activarSonido(); setMudo(false); sonar(false); sonar(true); }}><VolumeX className="w-4 h-4" /> El sonido está bloqueado. Activar sonido</button>}
            </div>
          )}
          {alertas.map((a) => (
            <div key={a.id} className="rounded-2xl bg-[#141B5E] text-white shadow-2xl p-5">
              <p className="flex items-center gap-2 text-sm text-white/80"><BellRing className="w-5 h-5 animate-bounce" /> Paciente en espera</p>
              <p className="mt-1 text-lg font-bold">{a.paciente.nombre}{a.paciente.edad != null ? `, ${a.paciente.edad} años` : ''}</p>
              <p className="text-sm text-white/80">{a.oferta}{a.adicionales?.length > 0 && `. También: ${a.adicionales.join(', ')}`}</p>
              <div className="mt-4 flex gap-2">
                <Button className="flex-1 h-12 bg-white text-[#141B5E] hover:bg-slate-100 font-bold" disabled={!!aceptando} onClick={() => aceptar(a.id)}>
                  <Video className="w-5 h-5 mr-2" /> {aceptando === a.id ? 'Abriendo…' : 'Aceptar'}
                </Button>
                <Button variant="outline" className="h-12 bg-transparent border-white/40 text-white hover:bg-white/10 hover:text-white" onClick={() => pasar(a.id)}>No puedo</Button>
              </div>
              {mudo && (
                <button type="button" className="mt-3 flex items-center gap-2 text-sm underline" onClick={async () => { await activarSonido(); setMudo(false); sonar(false); sonar(true); }}>
                  <VolumeX className="w-4 h-4" /> El sonido está bloqueado. Activar sonido
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Ctx.Provider>
  );
};
