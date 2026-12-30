import { useCallback, useEffect, useState } from 'react';
import { Car, MapPin, PackageCheck, RefreshCw, Snowflake, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { tele, pesos, fechaHora } from '@/lib/telesalud';

const ORIGEN = 'Farmacia Apolo, Cometa 4, San Antonio Zomeyucan, 53750 Naucalpan de Juárez, México';
const ENTREGA = { por_empacar: 'Por empacar', empacado: 'Empacado', en_camino: 'En camino', en_sucursal: 'Estudios en sucursal', entregado: 'Entregado', servicio: 'Servicio, sin envío' };
const dirTexto = (d, estado) => d && [`${d.calle} ${d.numero}${d.interior ? `, int. ${d.interior}` : ''}`, `Col. ${d.colonia}`, d.alcaldia, estado, `C.P. ${d.cp}`].filter(Boolean).join(', ');
// Uber accepts prefilled pickup and dropoff addresses in its web/app link.
const uber = (d, estado) => {
  const p = new URLSearchParams({ action: 'setPickup', 'pickup[formatted_address]': ORIGEN, 'dropoff[formatted_address]': `${d.calle} ${d.numero}, ${d.colonia}, ${d.alcaldia}, ${estado || 'Ciudad de México'}, ${d.cp}, México`, 'dropoff[nickname]': d.recibe || 'Paciente' });
  return `https://m.uber.com/ul/?${p}`;
};

const Pedido = ({ o, admin, refrescar }) => {
  const [por, setPor] = useState('');
  const [otro, setOtro] = useState('');
  const [f, setF] = useState({ rastreo: o.rastreo || '', viaje: o.viaje || '', minutos: '45' });
  const [ocupado, setOcupado] = useState(false);
  const hacer = async (accion, datos, ok) => {
    setOcupado(true);
    try { await tele(accion, { pedido: o.id, ...datos }); toast.success(ok); await refrescar(); } catch (e) { toast.error(e.message); } finally { setOcupado(false); }
  };
  const activo = o.estado === 'pagado' && (!o.reembolso || o.reembolso === 'fallido');
  const quien = por === 'Otro' ? otro.trim() : por;
  return (
    <li className="p-4 space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3"><b className="text-slate-900">{o.folio}</b>{o.mes ? <span className="rounded-full bg-[#1E2A8A] text-white text-xs font-bold px-2.5 py-1">Programa mensual · mes {o.mes}</span> : o.tipo === 'paquete' && <span className="rounded-full border border-slate-300 text-xs font-semibold px-2.5 py-1">Una sola vez</span>}{o.prueba && <span className="rounded-full bg-red-800 text-white text-xs font-bold px-2.5 py-1">Prueba</span>}<span>{o.paciente}</span><span className="font-semibold text-[#1E2A8A]">{o.reembolso === 'reembolsado' ? 'Pago devuelto' : ENTREGA[o.entrega] || o.entrega}</span><span className="ml-auto text-sm text-slate-600">{pesos(o.total)} · pagado {fechaHora(o.pagado_at)}</span></div>
      <p className="text-sm font-medium">{o.nombre}{o.receta ? ` · Receta ${o.receta}` : ''}</p>
      <ul className="text-sm text-slate-700 list-disc pl-5">{(o.renglones || []).map((r, i) => <li key={i}>{r.cantidad ?? r.quantity ?? 1} × {r.nombre || r.name}</li>)}</ul>
      {o.insumos && <p className="text-sm text-slate-700">Agregar: {o.insumos}</p>}
      {o.cadena_frio && <p className="text-sm font-semibold text-[#1E2A8A] flex items-center gap-2"><Snowflake className="w-4 h-4" /> Producto refrigerado: envíalo con gel congelante y sus insumos.</p>}
      {o.faltantes && (!Array.isArray(o.faltantes) || o.faltantes.length > 0) && <p className="text-sm font-medium text-amber-800">Falta existencia de: {Array.isArray(o.faltantes) ? o.faltantes.map((x) => `${x.name} (${x.faltan})`).join(', ') : String(o.faltantes)}</p>}
      {o.tipo !== 'laboratorio' && o.entrega !== 'servicio' && <p className="text-sm flex gap-2"><MapPin className="w-4 h-4 mt-0.5 shrink-0" />{o.direccion ? <span>{dirTexto(o.direccion, o.estado_mx)}<span className="block text-slate-600">Recibe {o.direccion.recibe} · {o.telefono}{o.direccion.referencias ? ` · ${o.direccion.referencias}` : ''}</span></span> : <span className="text-amber-800">El paciente todavía no captura su dirección.</span>}</p>}
      {activo && o.entrega === 'por_empacar' && (
        <div className="flex flex-wrap items-center gap-2"><span className="text-sm">¿Quién empaca?</span>
          {['Yoss', 'Lety', 'Otro'].map((n) => <Button key={n} type="button" variant={por === n ? 'default' : 'outline'} className="h-11" onClick={() => setPor(n)}>{n}</Button>)}
          {por === 'Otro' && <Input aria-label="Nombre de quien empaca" className="w-40" value={otro} onChange={(e) => setOtro(e.target.value)} />}
          <Button className="h-11" disabled={!quien || ocupado} onClick={() => hacer('pe_empacar', { por: quien }, 'Pedido empacado')}><PackageCheck className="w-4 h-4 mr-2" /> Marcar empacado</Button></div>
      )}
      {activo && ['empacado', 'en_camino'].includes(o.entrega) && o.direccion && (
        <div className="space-y-2">
          <Button asChild className="h-11 bg-black hover:bg-slate-800 text-white"><a href={uber(o.direccion, o.estado_mx)} target="_blank" rel="noopener noreferrer"><Car className="w-4 h-4 mr-2" /> Pedir Uber</a></Button>
          <div className="grid sm:grid-cols-3 gap-2">
            <label className="text-sm">Número o enlace de rastreo<Input value={f.rastreo} onChange={(e) => setF({ ...f, rastreo: e.target.value })} /></label>
            <label className="text-sm">Datos del viaje (auto, placas)<Input value={f.viaje} onChange={(e) => setF({ ...f, viaje: e.target.value })} /></label>
            <label className="text-sm">Llega en (minutos)<Input inputMode="numeric" value={f.minutos} onChange={(e) => setF({ ...f, minutos: e.target.value })} /></label>
          </div>
          <Button variant="outline" className="h-11" disabled={ocupado || !f.rastreo.trim()} onClick={() => hacer('pe_enviar', f, o.entrega === 'en_camino' ? 'Datos actualizados' : 'El paciente ya puede seguir su envío')}>{o.entrega === 'en_camino' ? 'Actualizar datos' : 'Marcar enviado'}</Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {activo && ['en_camino', 'en_sucursal'].includes(o.entrega) && <Button className="h-11" disabled={ocupado} onClick={() => hacer('pe_entregar', {}, 'Pedido entregado')}>{o.entrega === 'en_sucursal' ? 'Estudios realizados' : 'Marcar entregado'}</Button>}
        {admin && o.estado === 'pagado' && o.reembolso !== 'en_proceso' && ['por_empacar', 'empacado', 'en_sucursal', 'servicio'].includes(o.entrega) && <Button variant="ghost" className="h-11 text-red-700" disabled={ocupado} onClick={() => window.confirm(`¿Devolver ${pesos(o.total)} a la tarjeta del paciente?`) && hacer('pe_reembolsar', {}, 'Devolución enviada')}><Undo2 className="w-4 h-4 mr-2" /> Devolver pago</Button>}
      </div>
      {(o.empacado_por || o.entrega === 'en_camino') && <p className="text-xs text-slate-500">{o.empacado_por ? `Empacó ${o.empacado_por}. ` : ''}{o.llega_aprox && o.entrega === 'en_camino' ? `Llega aprox. ${fechaHora(o.llega_aprox)}.` : ''}</p>}
    </li>
  );
};

const PedidosTelesalud = ({ ocultarVacio = false }) => {
  const { user } = useAuth();
  const [pedidos, setPedidos] = useState(null);
  const [todos, setTodos] = useState(false);
  const cargar = useCallback(() => tele('pe_lista', { todos }).then((r) => setPedidos(r.pedidos)).catch(() => setPedidos((p) => p || [])), [todos]);
  useEffect(() => { cargar(); const t = setInterval(cargar, 30000); return () => clearInterval(t); }, [cargar]);
  if (!pedidos || (ocultarVacio && !pedidos.length)) return null;
  return (
    <section className="bg-white rounded-xl border border-slate-200">
      <header className="flex flex-wrap items-center gap-2 p-4 border-b border-slate-200"><h2 className="font-bold text-lg text-slate-900 flex-1">Envíos de telesalud</h2>
        <Button variant="outline" onClick={() => setTodos(!todos)}>{todos ? 'Ver pendientes' : 'Ver todos'}</Button><Button variant="outline" size="icon" aria-label="Actualizar" onClick={cargar}><RefreshCw className="w-4 h-4" /></Button></header>
      {pedidos.length ? <ul className="divide-y divide-slate-200">{pedidos.map((o) => <Pedido key={o.id} o={o} admin={user?.role === 'admin'} refrescar={cargar} />)}</ul> : <p className="p-6 text-sm text-slate-500">No hay envíos pendientes.</p>}
    </section>
  );
};
export default PedidosTelesalud;
