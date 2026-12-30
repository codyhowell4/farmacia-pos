import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CalendarPlus, Clock, MessageCircle, Phone, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import LeadInfo, { ESTADO_LEAD, filtrar, Historia, quedan, telBonito } from '@/components/telesalud/LeadInfo';
import { enCdmx } from '@/components/doctor/SeguimientoCampo';
import { useAuth } from '@/contexts/AuthContext';
import { fechaHora, tele } from '@/lib/telesalud';

// One tap per result. Internal only: the person is not told.
const RESULTADOS = ['no_contesto', 'llamar_despues', 'no_interesa'];

const Agendar = ({ x, motivos, volver, listo }) => {
  const [f, setF] = useState({ email: x.email || '', oferta: x.oferta || '', fecha: '', hora: '' }); const [error, setError] = useState(''); const [va, setVa] = useState(false);
  const pon = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setError(''); };
  const enviar = async (e) => {
    e.preventDefault(); if (va) return; setVa(true); setError('');
    try {
      const r = await tele('dr_lead_agendar', { lead: x.id, ...f });
      if (r.correo) toast.success(`Cita confirmada: ${fechaHora(r.programada)}. Le enviamos el correo con su enlace.`);
      else toast.warning(`La cita quedó confirmada (${fechaHora(r.programada)}), pero no salió el correo. Avisa a la farmacia.`, { duration: 15000 });
      listo();
    } catch (err) { setError(err.message); setVa(false); }
  };
  return <>
    <DialogHeader><DialogTitle className="pr-6 text-left">Agendar cita con {x.nombre}</DialogTitle><p className="text-left text-sm text-slate-600">Queda confirmada contigo. Puede ser fuera de tu horario, si no tienes otra cita a esa hora.</p></DialogHeader>
    <form onSubmit={enviar} className="space-y-4">
      <div className="grid grid-cols-[1.2fr_1fr] gap-3">
        <label className="block text-sm font-medium text-slate-800">Fecha<Input name="fecha" type="date" required className="mt-1 h-11 px-2 text-base" min={enCdmx(new Date()).fecha} value={f.fecha} onChange={pon('fecha')} /></label>
        <label className="block text-sm font-medium text-slate-800">Hora<Input name="hora" type="time" required className="mt-1 h-11 text-base" value={f.hora} onChange={pon('hora')} /></label>
      </div>
      <p className="!mt-1 text-xs text-slate-600">Hora de la Ciudad de México.</p>
      <label className="block text-sm font-medium text-slate-800">Motivo<select name="oferta" required className="mt-1 block h-11 w-full rounded-md border border-slate-300 bg-white px-2 text-base font-normal" value={f.oferta} onChange={pon('oferta')}><option value="">Elige el motivo</option>{motivos.map((m) => <option key={m.slug} value={m.slug}>{m.nombre}</option>)}</select>{!x.oferta && x.motivo && <span className="text-xs font-normal text-slate-600">En la lista dice: {x.motivo}</span>}</label>
      <label className="block text-sm font-medium text-slate-800">Correo del paciente<Input name="email" type="email" required autoComplete="off" className="mt-1 h-11 text-base" value={f.email} onChange={pon('email')} /><span className="text-xs font-normal text-slate-600">{x.email ? 'Confírmalo en la llamada: ahí llega su enlace privado.' : 'No lo tenemos. Pídeselo en la llamada: ahí llega su enlace privado.'}</span></label>
      <p className="rounded-lg bg-[#EEF1FB] p-3 text-sm text-slate-800">Le enviamos un correo con el botón «Entrar a mi cita» y sus recordatorios. Al entrar, el paciente confirma su nombre y acepta la consulta por video. Tú no puedes aceptarlo por él.</p>
      {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
      <div className="flex gap-2"><Button type="button" variant="outline" className="h-12" disabled={va} onClick={volver}><ArrowLeft className="mr-2 h-4 w-4" />Volver</Button><Button type="submit" disabled={va} className="h-12 flex-1">{va ? 'Agendando…' : 'Confirmar cita'}</Button></div>
    </form></>;
};

const Plazo = ({ x, ahora }) => { const q = quedan(x.vence_at, ahora); return <p className={`flex items-center gap-1.5 text-sm font-medium ${q.poco ? 'text-amber-800' : 'text-[#1E2A8A]'}`}><Clock className="h-4 w-4 shrink-0" /><span>Responsable: tú · {q.texto}</span></p>; };

const Contactar = ({ x, doctor, hacer }) => {
  const saludo = `Hola, ${x.nombre.split(' ')[0]}. Soy ${doctor}, de Farmacia Apolo. ¿Tienes un momento?`;
  return <>
    <Button asChild className="h-12 flex-1 sm:flex-none"><a href={`tel:+52${x.telefono}`} onClick={() => hacer('dr_lead_contacto', x, { via: 'llamada' })}><Phone className="mr-2 h-4 w-4" />Llamar</a></Button>
    <Button asChild variant="outline" className="h-12 flex-1 sm:flex-none"><a href={`https://wa.me/52${x.telefono}?text=${encodeURIComponent(saludo)}`} target="_blank" rel="noopener noreferrer" onClick={() => hacer('dr_lead_contacto', x, { via: 'whatsapp' })}><MessageCircle className="mr-2 h-4 w-4" />WhatsApp</a></Button></>;
};

const Detalle = ({ x, mio, ahora, doctor, hacer, agendar, cerrar }) => {
  const [nota, setNota] = useState(''); const [h, setH] = useState(null);
  const sello = [x.contacto_at, x.nota_at, x.estado_at, x.tomado_at].join();
  useEffect(() => { let vivo = true; tele('dr_lead_historia', { lead: x.id }).then((r) => vivo && setH(r.historia)).catch(() => vivo && setH([])); return () => { vivo = false; }; }, [x.id, sello]);
  const marcar = (k) => { if (k === 'no_interesa' && !window.confirm(`¿Marcar que a ${x.nombre} no le interesa? Sale de la lista y ya no regresa.`)) return; hacer('dr_lead_estado', x, { estado: x.estado === k ? null : k }).then((ok) => ok && k === 'no_interesa' && cerrar()); };
  return <>
    <DialogHeader><DialogTitle className="pr-6 text-left text-xl">{x.nombre}</DialogTitle><p className="text-left text-sm text-slate-600">{x.motivo || 'Motivo sin indicar'} · {x.origen} · {fechaHora(x.fecha)}</p></DialogHeader>
    <div className="space-y-1">{mio ? <><p className="text-lg font-semibold tabular-nums text-slate-900">{telBonito(x.telefono)}</p>{x.email && <p className="break-all text-slate-800">{x.email}</p>}<Plazo x={x} ahora={ahora} /></> : <p className="text-sm text-slate-700">Al tomarlo verás su celular y su correo.</p>}</div>
    {!mio ? <Button className="h-12 w-full" onClick={() => hacer('dr_lead_tomar', x)}>Tomar</Button> : <>
      <div className="flex gap-2"><Contactar x={x} doctor={doctor} hacer={hacer} /></div>
      <Button variant="outline" className="h-12 w-full border-[#1E2A8A] text-[#1E2A8A]" onClick={agendar}><CalendarPlus className="mr-2 h-4 w-4" />Agendar cita</Button>
      <div><p className="mb-1.5 text-sm font-medium text-slate-800">¿Cómo te fue?</p><div className="grid grid-cols-3 gap-2" role="group" aria-label={`Resultado con ${x.nombre}`}>{RESULTADOS.map((k) => { const si = x.estado === k; return <button key={k} type="button" aria-pressed={si} onClick={() => marcar(k)} className={`min-h-[48px] rounded-md border px-1 text-sm font-medium leading-tight ${si ? 'border-[#1E2A8A] bg-[#1E2A8A] text-white' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'}`}>{ESTADO_LEAD[k]}</button>; })}</div></div>
      <form onSubmit={async (e) => { e.preventDefault(); if (nota.trim() && await hacer('dr_lead_nota', x, { nota }, 'Nota guardada')) setNota(''); }}><label className="block text-sm font-medium text-slate-800">Nota corta<Textarea rows={2} maxLength={300} className="mt-1 text-base font-normal" placeholder="Por ejemplo: llamar después de las 6. No escribas datos de salud." value={nota} onChange={(e) => setNota(e.target.value)} /></label><Button type="submit" variant="outline" className="mt-2 h-11" disabled={!nota.trim()}>Guardar nota</Button></form></>}
    <Historia h={h} />
    {mio && <button type="button" className="min-h-[44px] w-fit text-sm text-slate-600 underline" onClick={() => window.confirm(`¿Liberar a ${x.nombre}? Regresa a Disponibles con sus notas y llamadas.`) && hacer('dr_lead_soltar', x, {}, 'Regresó a Disponibles').then((ok) => ok && cerrar())}>Liberar prospecto</button>}
  </>;
};

const DoctorLeads = () => {
  const { user } = useAuth(); const [d, setD] = useState(null); const [falla, setFalla] = useState(''); const [q, setQ] = useState(''); const [ver, setVer] = useState('disponibles'); const [n, setN] = useState(50);
  const [abierto, setAbierto] = useState(null); const [agenda, setAgenda] = useState(false);
  const cargar = useCallback(() => tele('dr_leads').then((r) => { setD(r); setFalla(''); }).catch((e) => setFalla(e.message)), []);
  useEffect(() => { cargar(); const t = setInterval(() => document.visibilityState === 'visible' && cargar(), 20000); return () => clearInterval(t); }, [cargar]);
  const hacer = async (accion, x, mas, ok) => { try { await tele(accion, { lead: x.id, ...mas }); if (ok) toast.success(ok); return true; } catch (e) { toast.error(e.message); return false; } finally { await cargar(); } };
  const tomar = async (accion, x, ...r) => { const ok = await hacer(accion, x, ...r); if (ok && accion === 'dr_lead_tomar') { setVer('mios'); setAbierto(x.id); toast.success(`${x.nombre} quedó a tu cargo por 3 días.`); } return ok; };
  const abrir = (x, a = false) => { setAbierto(x.id); setAgenda(a); }; const cerrar = () => { setAbierto(null); setAgenda(false); };
  const grupos = { disponibles: (x) => !x.tomado_id, mios: (x) => x.tomado_id === d.yo };
  const cuantos = (k) => d.leads.filter(grupos[k]).length; const lista = d ? filtrar(d.leads.filter(grupos[ver]), q) : []; const doctor = user?.name || 'tu médico'; const busca = ver === 'mios' ? 'Buscar por nombre, celular o motivo' : 'Buscar por nombre o motivo';
  if (d && ver === 'mios') lista.sort((a, b) => (a.vence_at < b.vence_at ? -1 : 1)); // the one that runs out first, on top
  const x = d && abierto && d.leads.find((l) => l.id === abierto); const mio = x && x.tomado_id === d.yo;
  return <div className="space-y-4">
    <div><h2 className="text-2xl font-bold text-slate-900">Prospectos</h2><p className="text-slate-600">{ver === 'mios' ? `Solo tú puedes llamarles. Si en 3 días no agendan cita, regresan a Disponibles. Puedes tener hasta ${d?.maximo || 10} a la vez.` : 'Personas que pidieron informes y no tienen cita. Toca «Tomar» para ver su celular; quedan a tu cargo por 3 días.'}</p></div>
    {!d ? <p className="text-slate-600">{falla || 'Cargando…'}</p> : <>
      {falla && <p role="alert" className="text-sm text-red-700">No pudimos actualizar la lista. {falla}</p>}
      <div className="flex flex-wrap gap-2"><div className="grid w-full grid-cols-2 gap-1 rounded-lg bg-slate-200 p-1 sm:w-auto">{[['disponibles', 'Disponibles'], ['mios', 'Mis prospectos']].map(([k, t]) => <button key={k} type="button" aria-pressed={ver === k} onClick={() => { setVer(k); setN(50); }} className={`min-h-[44px] rounded-md px-5 text-sm font-semibold ${ver === k ? 'bg-[#1E2A8A] text-white' : 'text-slate-800'}`}>{t} ({cuantos(k)})</button>)}</div>
        <div className="relative min-w-[200px] flex-1"><Search className="absolute left-3 top-[18px] h-4 w-4 text-slate-500" /><Input aria-label={busca} placeholder={busca} className="h-[52px] bg-white pl-9 text-base" value={q} onChange={(e) => setQ(e.target.value)} /></div></div>
      {!lista.length ? <p className="rounded-xl border border-slate-200 bg-white p-6 text-slate-600">{q ? 'Nadie coincide con tu búsqueda.' : ver === 'mios' ? 'Todavía no tienes prospectos. Toma uno en Disponibles.' : 'No hay nadie disponible por ahora.'}</p>
        : <ul className="space-y-3">{lista.slice(0, n).map((l) => <li key={l.id} className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center">
          <LeadInfo x={l}>{ver === 'mios' && <Plazo x={l} ahora={d.ahora} />}</LeadInfo>
          <div className="flex shrink-0 gap-2">{ver === 'mios' ? <><Contactar x={l} doctor={doctor} hacer={hacer} /><Button variant="outline" className="h-12" onClick={() => abrir(l)}>Abrir</Button></>
            : <><Button className="h-12 flex-1 sm:w-28 sm:flex-none" onClick={() => tomar('dr_lead_tomar', l)}>Tomar</Button><Button variant="outline" className="h-12" onClick={() => abrir(l)}>Ver</Button></>}</div></li>)}</ul>}
      {lista.length > n && <Button variant="outline" className="h-11 w-full" onClick={() => setN(n + 50)}>Ver más ({lista.length - n})</Button>}
    </>}
    {x && <Dialog open onOpenChange={(o) => !o && cerrar()}><DialogContent aria-describedby={undefined} className="max-h-[92dvh] max-w-[calc(100vw-1.5rem)] rounded-xl p-5 sm:max-w-lg sm:p-6">
      {agenda && mio ? <Agendar key={x.id} x={x} motivos={d.motivos} volver={() => setAgenda(false)} listo={() => { cerrar(); cargar(); }} /> : <Detalle key={x.id} x={x} mio={mio} ahora={d.ahora} doctor={doctor} hacer={tomar} agendar={() => setAgenda(true)} cerrar={cerrar} />}
    </DialogContent></Dialog>}
  </div>;
};
export default DoctorLeads;
