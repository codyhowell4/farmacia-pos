import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, KeyRound, PlayCircle, Radio, Video, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import Tutorial from '@/components/telesalud/Tutorial';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTele } from '@/components/telesalud/TeleContext';
import { Etiquetas, SEXO } from '@/components/doctor/FichaTele';
import Hilos from '@/components/telesalud/Hilos';
import { tele, pesos, fechaHora, activarSonido } from '@/lib/telesalud';
import { parseDateLocal } from '@/lib/timezone';

const Tarjeta = ({ children, className = '' }) => <section className={`bg-white rounded-xl border border-slate-200 p-5 ${className}`}>{children}</section>;

const Pagos = () => {
  const [d, setD] = useState(null);
  useEffect(() => { tele('dr_pagos').then(setD).catch((e) => toast.error(e.message)); }, []);
  if (!d) return <p className="text-sm text-slate-500">Cargando…</p>;
  const pend = d.movimientos.filter((m) => !m.payout_id);
  const semana = (s) => parseDateLocal(s).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
  return (
    <div className="space-y-4">
      <Tarjeta><p className="text-sm text-slate-500">Por cobrar</p><p className="text-3xl font-bold text-slate-900">{pesos(pend.reduce((t, m) => t + Number(m.monto), 0))}</p>
        <p className="text-sm text-slate-600 mt-1">Se paga cada semana por transferencia a tu CLABE.</p></Tarjeta>
      <Tarjeta><h3 className="font-semibold mb-3">Movimientos</h3>
        {!d.movimientos.length ? <p className="text-sm text-slate-500">Aquí verás cada consulta terminada.</p> : (
          <ul className="divide-y divide-slate-100 text-sm">{d.movimientos.map((m, i) => (
            <li key={i} className="py-2 flex justify-between gap-3"><span>{{ consulta: 'Consulta', comision: `Comisión ${Number(m.pct)}%`, ajuste: 'Ajuste por devolución' }[m.tipo]}<span className="block text-xs text-slate-500">{fechaHora(m.created_at)}{m.payout_id ? ' · Pagado' : ''}</span></span><b className="tabular-nums">{pesos(m.monto)}</b></li>
          ))}</ul>)}
      </Tarjeta>
      {d.pagos.length > 0 && <Tarjeta><h3 className="font-semibold mb-3">Pagos recibidos</h3><ul className="text-sm divide-y divide-slate-100">{d.pagos.map((p) => <li key={p.id} className="py-2 flex justify-between"><span>Semana del {semana(p.semana)}{p.referencia ? ` · ${p.referencia}` : ''}</span><b>{pesos(p.total)}</b></li>)}</ul></Tarjeta>}
    </div>
  );
};

const Cuenta = ({ m, actualizar }) => {
  const [tel, setTel] = useState(m.telefono || '');
  const [b, setB] = useState({ clabe: '', banco: m.banco?.banco || '', titular: m.banco?.titular || '' });
  const guardar = async (c, ok) => { try { await tele('dr_perfil', c); toast.success(ok); actualizar(); } catch (e) { toast.error(e.message); } };
  return (
    <div className="space-y-4">
      <Tarjeta className="space-y-3"><h3 className="font-semibold">Avisos de pacientes</h3>
        <p className="text-sm text-slate-600">Te avisamos con sonido en esta página y por correo. {m.whatsapp_listo ? 'También por WhatsApp si lo activas.' : 'El aviso por WhatsApp se activará cuando la farmacia conecte su número.'}</p>
        <div><Label htmlFor="tele-tel">Celular (10 dígitos)</Label><Input id="tele-tel" inputMode="numeric" value={tel} onChange={(e) => setTel(e.target.value)} /></div>
        <label className="flex items-center gap-3 text-sm min-h-[44px]"><Switch checked={m.alerta_whatsapp} onCheckedChange={(v) => guardar({ alerta_whatsapp: v }, 'Preferencia guardada')} /> Quiero avisos por WhatsApp</label>
        <Button variant="outline" onClick={() => guardar({ telefono: tel }, 'Celular guardado')}>Guardar celular</Button>
      </Tarjeta>
      <Tarjeta className="space-y-3"><h3 className="font-semibold">Cuenta para tus pagos</h3>
        <p className="text-sm text-slate-600">{m.banco ? `Registrada: ${m.banco.titular}, CLABE ${m.banco.clabe}` : 'Todavía no registras tu CLABE.'}</p>
        <div className="grid sm:grid-cols-3 gap-3">
          <div><Label htmlFor="tele-clabe">CLABE (18 dígitos)</Label><Input id="tele-clabe" inputMode="numeric" value={b.clabe} onChange={(e) => setB({ ...b, clabe: e.target.value })} /></div>
          <div><Label htmlFor="tele-banco">Banco</Label><Input id="tele-banco" value={b.banco} onChange={(e) => setB({ ...b, banco: e.target.value })} /></div>
          <div><Label htmlFor="tele-titular">Titular</Label><Input id="tele-titular" value={b.titular} onChange={(e) => setB({ ...b, titular: e.target.value })} /></div>
        </div>
        <Button variant="outline" disabled={!b.clabe} onClick={() => guardar(b, 'CLABE guardada').then(() => setB({ ...b, clabe: '' }))}>Guardar CLABE</Button>
      </Tarjeta>
      <p className="text-sm text-slate-600">Tus horarios, cédula y e.firma están en <Link className="text-[#1E2A8A] underline" to="/doctor/profile">Mi perfil</Link>.</p>
    </div>
  );
};

const CitaAgenda = ({ c }) => (
  <li className="rounded-lg border border-slate-200 p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-lg font-bold text-[#1E2A8A] first-letter:uppercase">{new Date(c.programada).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' })}</p><Etiquetas c={c} /></div>
    <p className="mt-1 text-base font-semibold text-slate-900">{[c.paciente.nombre, c.paciente.edad != null && `${c.paciente.edad} años`, SEXO[c.paciente.sexo]].filter(Boolean).join(', ')}</p>
    {c.datos_pendientes && <p className="mt-1 text-sm text-slate-700">{c.rapida ? 'Ya aceptó la consulta por video.' : 'Al entrar confirma su nombre y acepta la consulta por video.'} Al empezar pregúntale su edad, sexo, alergias y en dónde está. Sus demás datos se le piden al terminar.</p>}
    <dl className="mt-2 space-y-1 text-slate-800">
      <div><dt className="inline font-medium">Motivo: </dt><dd className="inline">{c.oferta}</dd></div>
      {c.adicionales?.length > 0 && <div><dt className="inline font-medium">También le interesa: </dt><dd className="inline">{c.adicionales.join(', ')}</dd></div>}
      <div><dt className="inline font-medium">En sus palabras: </dt><dd className="inline">{c.motivo || 'No escribió nada.'}</dd></div>
      <div><dt className="inline font-medium">{c.seguimiento ? 'Se conectó desde (última vez): ' : 'Se conecta desde: '}</dt><dd className="inline">{c.ubicacion || (c.datos_pendientes ? 'Pregúntale al inicio: colonia y ciudad' : 'Sin capturar')}</dd></div>
      {c.tutor && <div className="text-amber-800"><dt className="inline font-medium">Menor de edad. Tutor: </dt><dd className="inline">{c.tutor}</dd></div>}
    </dl>
    <Button asChild variant="outline" className="mt-3"><Link to={`/doctor/customers/${c.paciente.id}`}>Abrir expediente</Link></Button>
  </li>
);

const DoctorTelesalud = () => {
  const { estado, actualizar, tomar, tomando } = useTele();
  const [cambiando, setCambiando] = useState(false); const [verTutorial, setVerTutorial] = useState(false); const [cerrado, setCerrado] = useState(false); const [terminado, setTerminado] = useState(false);
  if (!estado) return <p className="text-slate-500">Cargando…</p>;
  const m = estado.medico;
  if (!m) return <Tarjeta><h2 className="text-xl font-bold">Telesalud</h2><p className="mt-2 text-slate-600">Tu cuenta todavía no está activada para consultas por video. Pide a la administración que te agregue.</p></Tarjeta>;

  // the card stays until they watch or close it; after watching it does not vanish under them
  const tarjeta = estado.tutorial?.activo && !cerrado && (!estado.tutorial.visto || terminado);
  const visto = () => tele('dr_tutorial_visto').then(actualizar).catch(() => {});
  const linea = async (v) => {
    setCambiando(true);
    try {
      if (v) { await activarSonido().catch(() => {}); if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); }
      await tele('dr_linea', { en_linea: v }); await actualizar();
    } catch (e) { toast.error(e.message); } finally { setCambiando(false); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-2xl font-bold text-slate-900">Telesalud</h2>{estado.tutorial?.activo && <button type="button" className="inline-flex min-h-[44px] items-center gap-1.5 font-medium text-[#1E2A8A] underline" onClick={() => setVerTutorial(true)}><PlayCircle className="h-4 w-4" />Ver tutorial</button>}</div>
      {tarjeta && <Tarjeta className="border-[#1E2A8A]"><div className="mb-3 flex items-start justify-between gap-3"><div><h3 className="text-lg font-bold text-slate-900">Cómo atender por video</h3><p className="text-sm text-slate-600">Un minuto para conocer la plataforma.</p></div><Button variant="outline" className="h-11 shrink-0" onClick={() => { setCerrado(true); visto(); }}>Cerrar</Button></div><div className="mx-auto max-w-2xl"><Tutorial alTerminar={() => { setTerminado(true); visto(); }} /></div></Tarjeta>}
      {verTutorial && <Dialog open onOpenChange={setVerTutorial}><DialogContent aria-describedby={undefined} className="max-w-[calc(100vw-1.5rem)] rounded-xl p-4 sm:max-w-3xl sm:p-6"><DialogHeader><DialogTitle className="text-left">Cómo atender por video</DialogTitle></DialogHeader><Tutorial alTerminar={visto} /></DialogContent></Dialog>}
      {m.estado !== 'aprobado' && (
        <Tarjeta className="border-amber-300 bg-amber-50"><h3 className="font-semibold text-amber-900">{m.estado === 'pendiente' ? 'Tu cuenta está en revisión' : 'Tu cuenta no está activa'}</h3>
          <p className="text-sm text-amber-900 mt-1">{m.estado === 'pendiente' ? 'La farmacia revisará tu cédula y te avisará por correo cuando puedas atender. Mientras tanto, configura tu e.firma.' : 'Comunícate con la farmacia.'}</p></Tarjeta>
      )}
      {!m.efirma && <Tarjeta className="flex flex-wrap items-center gap-3"><KeyRound className="w-5 h-5 text-[#1E2A8A]" /><p className="flex-1 text-sm min-w-[200px]">Configura tu e.firma para poder firmar recetas.</p><Button asChild variant="outline"><Link to="/doctor/profile">Configurar e.firma</Link></Button></Tarjeta>}
      {estado.activas.map((c) => (
        <Tarjeta key={c.id} className="border-[#1E2A8A] flex flex-wrap items-center gap-3"><Video className="w-5 h-5 text-[#1E2A8A]" /><p className="flex-1 min-w-[180px]"><b>Consulta en curso:</b> {c.paciente.nombre}</p><Button asChild><Link to={`/doctor/telesalud/${c.id}`}>Volver a la consulta</Link></Button></Tarjeta>
      ))}
      {m.estado === 'aprobado' && (
        <Tarjeta className="flex flex-wrap items-center gap-4">
          <Radio className={`w-7 h-7 ${m.en_linea ? 'text-emerald-600' : 'text-slate-400'}`} />
          <div className="flex-1 min-w-[200px]"><p className="font-bold text-lg">{m.en_linea ? 'Estás en línea' : 'Estás fuera de línea'}</p>
            <p className="text-sm text-slate-600">{m.en_linea ? 'Mantén esta página abierta. Sonará cuando llegue un paciente.' : 'Actívalo para recibir pacientes.'}</p></div>
          <Switch aria-label="En línea" checked={m.en_linea} disabled={cambiando} onCheckedChange={linea} />
        </Tarjeta>
      )}
      {m.estado === 'aprobado' && (
        <Tarjeta><h3 className="font-semibold mb-2">En la fila ahora{estado.fila?.length > 0 && ` (${estado.fila.length})`}</h3>
          {!estado.fila?.length ? <p className="text-sm text-slate-500">Nadie está esperando.</p> : <ul className="divide-y divide-slate-100 text-sm">{estado.fila.map((f) => (
            <li key={f.id} className="py-3 flex flex-wrap items-center gap-3"><span className="flex-1 min-w-[180px]"><b className="text-slate-900">{f.nombre || 'Sin nombre'}{f.es_prueba && ' (Prueba)'}</b><span className="block text-slate-600">{f.motivo || 'Motivo sin indicar'} · Entró {fechaHora(f.desde)}</span></span>
              {f.tomada ? <span className="font-medium text-[#1E2A8A]">Está llenando sus datos</span> : <Button disabled={!!tomando} onClick={() => tomar(f.id)}>Atender</Button>}</li>))}</ul>}
        </Tarjeta>
      )}
      <Tabs defaultValue="agenda">
        <TabsList className="flex-wrap h-auto"><TabsTrigger value="agenda">Agenda</TabsTrigger><TabsTrigger value="mensajes">Mensajes{estado.mensajes_nuevos > 0 ? ` (${estado.mensajes_nuevos})` : ''}</TabsTrigger><TabsTrigger value="pagos">Pagos</TabsTrigger><TabsTrigger value="cuenta">Mi cuenta</TabsTrigger></TabsList>
        <TabsContent value="agenda">
          <Tarjeta><h3 className="font-semibold flex items-center gap-2 mb-3"><CalendarClock className="w-4 h-4" /> Próximas citas por video</h3>
            {!estado.agenda.length ? <p className="text-sm text-slate-500">No tienes citas agendadas.</p> : <ul className="space-y-3">{estado.agenda.map((c) => <CitaAgenda key={c.id} c={c} />)}</ul>}
            <p className="text-sm text-slate-600 mt-3">Cuando el paciente se conecte, sonará el aviso para que aceptes la llamada.</p></Tarjeta>
          <p className="mt-4 text-sm text-slate-600 flex items-center gap-2"><Wallet className="w-4 h-4" /> {pesos(m.pago_consulta)} por consulta terminada{m.comision_pct > 0 ? ` y ${m.comision_pct}% de la primera venta en tratamientos` : ''}.</p>
        </TabsContent>
        <TabsContent value="mensajes"><Hilos accion="dr_mensajes" yo="medico" /></TabsContent>
        <TabsContent value="pagos"><Pagos /></TabsContent>
        <TabsContent value="cuenta"><Cuenta m={m} actualizar={actualizar} /></TabsContent>
      </Tabs>
    </div>
  );
};
export default DoctorTelesalud;
