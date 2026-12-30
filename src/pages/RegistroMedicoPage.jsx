import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Helmet } from 'react-helmet';
import { KeyRound } from 'lucide-react';
import ApoloBrand from '@/components/ApoloBrand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import DoctorAvailabilityEditor from '@/components/DoctorAvailabilityEditor';
import Tutorial from '@/components/telesalud/Tutorial';
import { supabase } from '@/lib/supabase';
import { tele } from '@/lib/telesalud';
import { validateEfirma, guardarEfirma, readFileAsBase64, setEfirmaSessionPassword } from '@/lib/efirma';

const Campo = ({ etiqueta, ayuda, ...p }) => (
  <label className="block text-sm font-medium text-slate-800">{etiqueta}<Input className="mt-1 h-12 text-base" {...p} />{ayuda && <span className="block mt-1 text-xs font-normal text-slate-600">{ayuda}</span>}</label>
);
const Bloque = ({ titulo, children }) => <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-4"><h2 className="text-lg font-bold text-[#141B3A]">{titulo}</h2>{children}</section>;

const RegistroMedicoPage = () => {
  const navigate = useNavigate();
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('i') || '');
  const [estado, setEstado] = useState('cargando');
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [f, setF] = useState({ nombre: '', email: '', password: '', cedula: '', especialidad: '', escuela: '', telefono: '', clabe: '', banco: '', titular: '', alerta_whatsapp: true, acepta: false });
  const [horario, setHorario] = useState({ mon: [['09:00', '14:00']], tue: [['09:00', '14:00']], wed: [['09:00', '14:00']], thu: [['09:00', '14:00']], fri: [['09:00', '14:00']] });
  const [fi, setFi] = useState({ cer: null, key: null, clave: '' });
  const [tutorial, setTutorial] = useState(false);
  useEffect(() => { if (estado === 'listo') tele('dr_estado').then((r) => setTutorial(!!r.tutorial?.activo)).catch(() => {}); }, [estado]);
  const pon = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  useEffect(() => {
    if (!token) { setEstado('invalida'); setError('Falta el enlace de invitación. Pide uno a la farmacia.'); return; }
    tele('dr_invitacion', { invitacion: token }).then((r) => { setF((x) => ({ ...x, nombre: r.nombre || '', email: r.email || '' })); setEstado('datos'); }).catch((e) => { setError(e.message); setEstado('invalida'); });
  }, [token]);

  const enviar = async (e) => {
    e.preventDefault(); setError(''); setOcupado(true);
    try {
      await tele('dr_registro', { invitacion: token, ...f, horario });
      const { error: err } = await supabase.auth.signInWithPassword({ email: f.email.trim().toLowerCase(), password: f.password });
      setEstado(err ? 'listo' : 'firma'); window.scrollTo(0, 0);
    } catch (x) { setError(x.message); } finally { setOcupado(false); }
  };
  const firmar = async (e) => {
    e.preventDefault(); setError(''); setOcupado(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const [cer_base64, key_base64] = await Promise.all([readFileAsBase64(fi.cer), readFileAsBase64(fi.key)]);
      const cert_serial = await validateEfirma({ cer_base64, key_base64, password: fi.clave });
      await guardarEfirma(user.id, { cer_base64, key_base64, cert_serial: cert_serial || null });
      setEfirmaSessionPassword(user.id, fi.clave);
      setFi({ cer: null, key: null, clave: '' }); setEstado('listo');
    } catch (x) { setError(x.message || 'Revisa tus archivos y contraseña'); } finally { setOcupado(false); }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FB] text-[#141B3A]">
      <Helmet><title>Registro de médicos | Farmacia Apolo</title><meta name="robots" content="noindex" /></Helmet>
      <header className="bg-white border-b border-slate-200"><div className="max-w-2xl mx-auto px-4 h-16 flex items-center"><ApoloBrand size="md" /></div></header>
      <main className="max-w-2xl mx-auto p-4 py-8 space-y-5">
        {error && <p role="alert" className="rounded-xl bg-red-50 border border-red-200 text-red-800 p-4 text-sm">{error}</p>}
        {estado === 'cargando' && <p>Revisando tu invitación…</p>}
        {estado === 'datos' && (
          <form onSubmit={enviar} className="space-y-5">
            <div><h1 className="text-2xl sm:text-3xl font-extrabold">Atiende por video con Farmacia Apolo</h1><p className="mt-2 text-slate-700">Llena tus datos. La farmacia revisará tu cédula antes de que recibas pacientes.</p></div>
            <Bloque titulo="Tus datos">
              <Campo etiqueta="Nombre completo" required autoComplete="name" value={f.nombre} onChange={pon('nombre')} ayuda="Como aparece en tu cédula profesional." />
              <Campo etiqueta="Correo" type="email" required autoComplete="email" value={f.email} onChange={pon('email')} />
              <Campo etiqueta="Celular (10 dígitos)" required inputMode="numeric" autoComplete="tel-national" value={f.telefono} onChange={pon('telefono')} />
              <Campo etiqueta="Contraseña" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={pon('password')} ayuda="Mínimo 10 caracteres, con letras y números." />
              <label className="flex items-center gap-3 text-sm min-h-[44px]"><input type="checkbox" className="w-5 h-5" checked={f.alerta_whatsapp} onChange={pon('alerta_whatsapp')} /> Avísame también por WhatsApp cuando haya un paciente</label>
            </Bloque>
            <Bloque titulo="Cédula profesional">
              <Campo etiqueta="Número de cédula" required inputMode="numeric" value={f.cedula} onChange={pon('cedula')} />
              <Campo etiqueta="Especialidad" value={f.especialidad} onChange={pon('especialidad')} ayuda="Escribe Medicina general si no tienes especialidad." />
              <Campo etiqueta="Institución que expidió tu título" required value={f.escuela} onChange={pon('escuela')} ayuda="Debe aparecer en tus recetas." />
            </Bloque>
            <Bloque titulo="Tus horarios"><p className="text-sm text-slate-700">Los pacientes podrán agendar en estos horarios. Hora de la Ciudad de México.</p><DoctorAvailabilityEditor value={horario} onChange={setHorario} /></Bloque>
            <Bloque titulo="Cuenta para tus pagos">
              <Campo etiqueta="CLABE interbancaria (18 dígitos)" required inputMode="numeric" value={f.clabe} onChange={pon('clabe')} />
              <Campo etiqueta="Banco" required value={f.banco} onChange={pon('banco')} /><Campo etiqueta="Titular de la cuenta" required value={f.titular} onChange={pon('titular')} />
            </Bloque>
            <label className="flex items-start gap-3 text-sm"><input type="checkbox" required className="w-5 h-5 mt-0.5" checked={f.acepta} onChange={pon('acepta')} /><span>Declaro que mis datos son correctos, que atenderé conforme a la normatividad mexicana y que no recetaré medicamentos controlados por este medio. Leí el <a className="underline text-[#1E2A8A]" target="_blank" rel="noreferrer" href="https://apolofarmacia.com.mx/aviso-de-privacidad">aviso de privacidad</a>.</span></label>
            <Button type="submit" disabled={ocupado} className="w-full h-14 text-base font-bold bg-[#1E2A8A] hover:bg-[#141B5E]">{ocupado ? 'Creando tu cuenta…' : 'Crear mi cuenta'}</Button>
          </form>
        )}
        {estado === 'firma' && (
          <form onSubmit={firmar} className="space-y-5">
            <h1 className="text-2xl font-extrabold">Ahora configura tu e.firma</h1>
            <Bloque titulo="Archivos del SAT"><p className="text-sm text-slate-700 flex gap-2"><KeyRound className="w-5 h-5 shrink-0 text-[#1E2A8A]" /> Tu llave privada y tu contraseña se quedan en este dispositivo. Nunca se envían a la farmacia.</p>
              <Campo etiqueta="Certificado (.cer)" type="file" accept=".cer" required onChange={(e) => setFi({ ...fi, cer: e.target.files[0] })} />
              <Campo etiqueta="Llave privada (.key)" type="file" accept=".key" required onChange={(e) => setFi({ ...fi, key: e.target.files[0] })} />
              <Campo etiqueta="Contraseña de la e.firma" type="password" required autoComplete="off" value={fi.clave} onChange={(e) => setFi({ ...fi, clave: e.target.value })} /></Bloque>
            <Button type="submit" disabled={ocupado} className="w-full h-14 text-base font-bold bg-[#1E2A8A] hover:bg-[#141B5E]">{ocupado ? 'Verificando…' : 'Guardar e.firma'}</Button>
            <Button type="button" variant="ghost" className="w-full h-12" onClick={() => { setError(''); setEstado('listo'); }}>Lo haré después</Button>
          </form>
        )}
        {estado === 'listo' && <Bloque titulo="Tu registro está listo"><p>La farmacia revisará tu cédula y te avisará por correo cuando puedas recibir pacientes.</p>{tutorial && <div className="space-y-2"><p className="font-semibold text-[#141B3A]">Mientras tanto, mira cómo atender por video (1 minuto)</p><Tutorial alTerminar={() => tele('dr_tutorial_visto').catch(() => {})} /></div>}<Button className="h-12" onClick={() => { navigate('/doctor/telesalud'); window.location.reload(); }}>Ir a mi panel</Button></Bloque>}
        {estado === 'invalida' && <p className="text-sm">¿Ya tienes cuenta? <Link className="underline text-[#1E2A8A]" to="/login">Inicia sesión</Link>.</p>}
      </main>
    </div>
  );
};
export default RegistroMedicoPage;
