// Client of the `telesalud` edge function (supabase/functions/telesalud).
// Every tele_* table is closed to the browser: all reads and writes go here.
import { supabase } from '@/lib/supabase';

export const tele = async (accion, cuerpo = {}) => {
  const { data, error } = await supabase.functions.invoke('telesalud', { body: { accion, ...cuerpo } });
  if (error) {
    let info = null;
    try { info = await error.context?.json(); } catch { /* network error */ }
    const e = new Error(info?.error || 'No hay conexión. Intenta de nuevo.');
    e.codigo = info?.codigo;
    throw e;
  }
  return data;
};

export const pesos = (n) => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
export const fechaHora = (iso) => iso
  ? new Date(iso).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  : '—';

// Ringing tone + a timer that browsers don't slow down in background tabs.
let audio = null;
let sonando = null;
export const activarSonido = async () => {
  audio = audio || new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state !== 'running') await audio.resume();
  return audio.state === 'running';
};
export const sonidoListo = () => audio?.state === 'running';
export const timbre = () => {
  if (!sonidoListo()) return;
  [[880, 0], [1175, 0.22], [880, 0.44]].forEach(([hz, t]) => {
    const o = audio.createOscillator(); const g = audio.createGain(); const i = audio.currentTime + t;
    o.frequency.value = hz; o.connect(g); g.connect(audio.destination);
    g.gain.setValueAtTime(0.0001, i); g.gain.exponentialRampToValueAtTime(0.35, i + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, i + 0.2);
    o.start(i); o.stop(i + 0.22);
  });
};
export const sonar = (si) => {
  if (si && !sonando) { timbre(); sonando = reloj(timbre, 2000); }
  if (!si && sonando) { sonando(); sonando = null; }
};
export const reloj = (fn, ms) => {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = fn;
    return () => { w.terminate(); URL.revokeObjectURL(url); };
  } catch {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  }
};
