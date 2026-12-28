import { CalendarClock } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { fechaHora } from '@/lib/telesalud';

const TZ = 'America/Mexico_City';
export const OPCIONES_SEGUIMIENTO = [['2 semanas', { dias: 14 }], ['1 mes', { meses: 1 }], ['2 meses', { meses: 2 }], ['3 meses', { meses: 3 }]];
// CDMX calendar date and time as input values.
export const enCdmx = (d) => ({
  fecha: d.toLocaleDateString('en-CA', { timeZone: TZ }),
  hora: d.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }),
});
/** Suggested follow-up: same time of day as now, to the nearest earlier half hour. */
export const sugerir = ({ dias = 0, meses = 0 }, ahora = new Date()) => {
  const { fecha, hora } = enCdmx(ahora);
  const [a, m, d] = fecha.split('-').map(Number);
  const ultimo = new Date(Date.UTC(a, m - 1 + meses + 1, 0)).getUTCDate(); // Jan 31 + 1 month = last day of Feb
  const f = new Date(Date.UTC(a, m - 1 + meses, Math.min(d, ultimo) + dias));
  const [h, min] = hora.split(':').map(Number);
  return { fecha: f.toISOString().slice(0, 10), hora: `${String(h).padStart(2, '0')}:${min < 30 ? '00' : '30'}` };
};

/** Required follow-up of a telesalud note. value: { fecha, hora }. */
const SeguimientoCampo = ({ value, onChange, agendado, falta }) => {
  const abierta = agendado?.estado === 'agendada';
  if (agendado && !abierta) return <p className="text-sm text-slate-600">Seguimiento: {fechaHora(agendado.programada)} ({{ cancelada: 'cancelado', completada: 'terminado' }[agendado.estado] || 'en curso'}).</p>;
  return (
    <fieldset className={`rounded-lg border p-3 space-y-3 ${falta ? 'border-red-400 bg-red-50' : 'border-slate-200'}`}>
      <legend className="px-1 text-sm font-semibold text-slate-900 flex items-center gap-1"><CalendarClock className="w-4 h-4 text-[#1E2A8A]" /> Cita de seguimiento *</legend>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {OPCIONES_SEGUIMIENTO.map(([t, cuanto]) => {
          const s = sugerir(cuanto); const si = value.fecha === s.fecha;
          return <button key={t} type="button" aria-pressed={si} onClick={() => onChange({ fecha: s.fecha, hora: value.hora || s.hora })}
            className={`min-h-[44px] rounded-md border text-sm font-medium ${si ? 'border-[#1E2A8A] bg-[#1E2A8A] text-white' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'}`}>{t}</button>;
        })}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-sm text-slate-700">Fecha<Input type="date" className="mt-1" min={enCdmx(new Date()).fecha} value={value.fecha} onChange={(e) => onChange({ ...value, fecha: e.target.value })} /></label>
        <label className="text-sm text-slate-700">Hora<Input type="time" className="mt-1" step={900} value={value.hora} onChange={(e) => onChange({ ...value, hora: e.target.value })} /></label>
      </div>
      <p className="text-xs text-slate-600">{abierta ? `Agendada para ${fechaHora(agendado.programada)}. Puedes cambiarla aquí. ` : value.fecha && value.hora ? '' : 'Elige una opción para poder guardar la nota. '}Hora de la Ciudad de México. El paciente recibirá un correo.</p>
    </fieldset>
  );
};
export default SeguimientoCampo;
