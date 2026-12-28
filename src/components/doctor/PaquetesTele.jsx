import { useState } from 'react';
import { Package } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { pesos } from '@/lib/telesalud';

/** One tab per reason, all its packages in each. Nothing is preselected or highlighted. */
const PaquetesTele = ({ paq, juntos, ocupado, onRecomendar }) => {
  const [tab, setTab] = useState('');
  const [confirmo, setConfirmo] = useState({}); // package id → supplements confirmed by the doctor
  const motivos = paq?.motivos || [];
  return (
    <section className="bg-white rounded-xl border border-slate-200 p-4">
      <h3 className="font-semibold text-slate-900 flex items-center gap-2 mb-2"><Package className="w-4 h-4 text-[#1E2A8A]" />Recomendar un paquete</h3>
      {!paq ? <p className="text-sm text-slate-500">Cargando…</p> : <>
        {!juntos && <p className="text-sm font-medium text-amber-800 mb-3">Podrás recomendar cuando el paciente esté contigo en la videollamada.</p>}
        <p className="text-sm text-slate-600 mb-3">Explica el paquete y su precio. Al recomendarlo, el paciente lo ve en su pantalla y decide si paga. Tú nunca ves su tarjeta.</p>
        <Tabs value={tab || motivos[0]?.slug} onValueChange={setTab}>
          <TabsList className="flex-wrap h-auto w-full justify-start">{motivos.map((m) => <TabsTrigger key={m.slug} value={m.slug} className="min-h-[36px]">{m.nombre}</TabsTrigger>)}</TabsList>
          {motivos.map((m) => { const l = paq.paquetes.filter((p) => p.motivo === m.slug); return (
            <TabsContent key={m.slug} value={m.slug} className="space-y-2">
              {!l.length && <p className="text-sm text-slate-600">Este motivo no tiene paquetes. Receta lo que el paciente necesite en su nota.</p>}
              {l.map((p) => (
                <div key={p.id} data-paquete={p.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex items-start gap-3"><p className="flex-1"><b>Paquete {p.nivel}: {p.nombre}</b><span className="block text-sm text-slate-600">{p.precio == null ? 'Precio por definir' : `${pesos(p.precio)} al mes`}{!p.activo && ' · Inactivo'}</span></p>
                    <Button aria-label={`Recomendar ${p.nombre}`} disabled={!juntos || !!p.problema || !!ocupado || (p.confirmar && !confirmo[p.id])} onClick={() => onRecomendar(p, !!confirmo[p.id])}>{ocupado === p.id ? 'Enviando…' : 'Recomendar'}</Button></div>
                  <ul className="mt-2 text-sm text-slate-600 list-disc pl-5">{(p.incluye || []).map((x) => <li key={x}>{x}</li>)}</ul>
                  {p.receta_pide.length > 0 && <p className="mt-2 text-sm text-slate-700">En la receta: {p.receta_pide.map((r) => r.producto).join(', ')}</p>}
                  {p.activo && !p.requiere_receta && <p className="mt-2 text-sm text-slate-700">No necesita receta.</p>}
                  {p.confirmar && p.activo && !p.problema && <label className="mt-2 flex items-start gap-2 text-sm text-slate-900 min-h-[36px]"><input type="checkbox" className="mt-0.5 h-4 w-4" checked={!!confirmo[p.id]} onChange={(e) => setConfirmo({ ...confirmo, [p.id]: e.target.checked })} /> Revisé alergias y antecedentes, y confirmo que estos suplementos son adecuados para este paciente.</label>}
                  {p.problema && <p className="mt-2 text-sm font-medium text-amber-800">{p.problema}</p>}
                </div>))}
            </TabsContent>); })}
        </Tabs></>}
    </section>
  );
};
export default PaquetesTele;
