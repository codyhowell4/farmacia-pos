import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { tele } from '@/lib/telesalud';

/** Patients from «Ver doctor ahora» give only name and phone before the call: the doctor asks age and sex here.
 *  cita: appointment id. p: { edad, sexo }. onGuardado receives { edad, sexo }. */
export const faltaBasico = (p) => [p?.edad == null && 'la edad', !p?.sexo && 'el sexo'].filter(Boolean).join(' y ');
const DatosBasicos = ({ cita, p, menor, onGuardado }) => {
  const [edad, setEdad] = useState(p?.edad ?? '');
  const [sexo, setSexo] = useState(p?.sexo || '');
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState('');
  const falta = faltaBasico(p);
  const guardar = async () => {
    if (edad === '' || !sexo) { toast.error('Escribe la edad y elige el sexo'); return; }
    setOcupado(true); setAviso('');
    try { const r = await tele('dr_datos', { cita, edad: Number(edad), sexo }); toast.success('Edad y sexo guardados'); onGuardado?.(r); } catch (e) { setAviso(e.message); } finally { setOcupado(false); }
  };
  return (
    <div className={`rounded-lg border p-3 space-y-2 text-sm ${falta || menor ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-700'}`} data-basicos>
      <p><b>{falta ? `Falta ${falta} del paciente.` : 'Edad y sexo que te dijo el paciente.'}</b> {falta ? 'Pregúntale y guárdalo: sin eso no puedes emitir ni firmar la receta.' : 'Sus datos completos llegan al terminar la llamada.'}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">Edad<input className="mt-1 block h-10 w-20 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900" inputMode="numeric" maxLength={3} value={edad} onChange={(e) => setEdad(e.target.value.replace(/\D/g, ''))} /></label>
        <label className="text-xs">Sexo<select className="mt-1 block h-10 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900" value={sexo} onChange={(e) => setSexo(e.target.value)}><option value="">Elige</option><option value="M">Mujer</option><option value="H">Hombre</option><option value="O">Otro</option></select></label>
        <Button type="button" size="sm" className="h-10" variant={falta ? 'default' : 'outline'} disabled={ocupado} onClick={guardar}>{ocupado ? 'Guardando…' : 'Guardar'}</Button>
      </div>
      {(aviso || menor) && <p role="alert" className="font-medium text-red-800">{aviso || 'Es menor de edad y no hay un tutor registrado. No emitas receta.'}</p>}
    </div>
  );
};
export default DatosBasicos;
