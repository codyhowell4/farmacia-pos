import { toast } from 'sonner';
import { tele } from '@/lib/telesalud';

export const GESTION = [['llamado', 'Llamado'], ['no_contesto', 'No contestó'], ['confirmado', 'Confirmado'], ['asistio', 'Asistió'], ['no_asistio', 'No asistió']];
// One tap per booking. Internal only: it does not email the patient. Tapping the active one clears it.
// Also for contacts without a booking: opciones and id say what is being marked.
const GestionCita = ({ c, cargar, opciones = GESTION, id = { consulta: c.id } }) => <div className="mt-1 flex flex-wrap gap-1" role="group" aria-label={`Seguimiento de ${c.paciente || c.nombre}`}>{opciones.map(([k, t]) => { const si = c.gestion === k; return <button key={k} type="button" aria-pressed={si} className={`h-9 rounded-md border px-2 text-xs font-medium ${si ? 'border-[#1E2A8A] bg-[#1E2A8A] text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`} onClick={async () => { try { await tele('ad_gestion', { ...id, gestion: si ? null : k }); await cargar(); } catch (e) { toast.error(e.message); } }}>{t}</button>; })}</div>;
export default GestionCita;
