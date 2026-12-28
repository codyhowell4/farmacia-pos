import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { tele, fechaHora } from '@/lib/telesalud';

// Chat with patients. accion: 'dr_mensajes' (doctor) | 'ad_mensajes' (support).
const Hilos = ({ accion, yo, inicial = null }) => {
  const [hilos, setHilos] = useState(null);
  const [abierto, setAbierto] = useState(inicial);
  const [mensajes, setMensajes] = useState([]);
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const fin = useRef(null);

  const lista = useCallback(() => tele(accion).then((r) => setHilos(r.hilos)).catch((e) => toast.error(e.message)), [accion]);
  const hilo = useCallback((id) => tele(accion, { paciente: id }).then((r) => setMensajes(r.mensajes)).catch(() => {}), [accion]);
  useEffect(() => { lista(); }, [lista]);
  useEffect(() => {
    if (!abierto) return undefined;
    setMensajes([]); hilo(abierto.id);
    const t = setInterval(() => hilo(abierto.id), 8000);
    return () => clearInterval(t);
  }, [abierto, hilo]);
  useEffect(() => { fin.current?.scrollIntoView({ block: 'nearest' }); }, [mensajes.length]);

  const enviar = async () => {
    if (!texto.trim()) return;
    setEnviando(true);
    try { const r = await tele(accion, { paciente: abierto.id, texto: texto.trim() }); setMensajes(r.mensajes); setTexto(''); }
    catch (e) { toast.error(e.message); } finally { setEnviando(false); }
  };

  if (abierto) return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col">
      <button type="button" className="flex items-center gap-2 font-semibold text-slate-900 min-h-[44px]" onClick={() => { setAbierto(null); lista(); }}><ArrowLeft className="w-4 h-4" /> {abierto.nombre}</button>
      <div className="flex-1 min-h-[240px] max-h-[50vh] overflow-y-auto space-y-2 py-3">
        {mensajes.length === 0 && <p className="text-sm text-slate-500">Todavía no hay mensajes.</p>}
        {mensajes.map((m) => (
          <div key={m.id} className={`max-w-[85%] rounded-2xl px-4 py-2 text-sm whitespace-pre-wrap break-words ${m.de === yo ? 'ml-auto bg-[#1E2A8A] text-white' : 'bg-slate-100 text-slate-900'}`}>
            {m.texto}<span className={`block text-xs mt-1 ${m.de === yo ? 'text-white/70' : 'text-slate-500'}`}>{fechaHora(m.created_at)}</span>
          </div>
        ))}
        <div ref={fin} />
      </div>
      <div className="flex gap-2 items-end">
        <Textarea aria-label="Mensaje" rows={2} value={texto} maxLength={2000} onChange={(e) => setTexto(e.target.value)} placeholder="Escribe tu mensaje" />
        <Button className="h-11" disabled={enviando || !texto.trim()} onClick={enviar} aria-label="Enviar"><Send className="w-4 h-4" /></Button>
      </div>
    </div>
  );
  if (!hilos) return <p className="text-sm text-slate-500">Cargando…</p>;
  if (!hilos.length) return <p className="text-sm text-slate-500 bg-white rounded-xl border border-slate-200 p-6">No hay conversaciones todavía.</p>;
  return (
    <ul className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
      {hilos.map((h) => (
        <li key={h.id}><button type="button" className="w-full text-left px-4 py-3 min-h-[56px] hover:bg-slate-50 flex items-center gap-3" onClick={() => setAbierto(h)}>
          <span className="flex-1 min-w-0"><span className="block font-medium text-slate-900">{h.nombre}</span><span className="block text-sm text-slate-500 truncate">{h.ultimo || 'Sin mensajes'}</span></span>
          {h.nuevos > 0 && <span className="rounded-full bg-[#1E2A8A] text-white text-xs font-bold px-2 py-1">{h.nuevos}</span>}
        </button></li>
      ))}
    </ul>
  );
};
export default Hilos;
