// Doctor how-to video. To replace it, overwrite public/ayuda/tutorial-medicos.mp4 (and its .jpg cover) with the same name.
// Never starts by itself: the doctor presses play.
import { Helmet } from 'react-helmet';
import ApoloBrand from '@/components/ApoloBrand';

const Tutorial = ({ alTerminar }) => (
  <video controls playsInline preload="metadata" poster="/ayuda/tutorial-medicos.jpg" src="/ayuda/tutorial-medicos.mp4" aria-label="Cómo atender por video"
    className="aspect-video w-full rounded-lg bg-[#141B5E]" onEnded={alTerminar}>Tu navegador no puede mostrar este video.</video>
);
// Where the approval email points: works without signing in.
export const TutorialPage = () => (
  <div className="min-h-screen bg-slate-50"><Helmet><title>Cómo atender por video | Farmacia Apolo</title><meta name="robots" content="noindex" /></Helmet>
    <header className="border-b border-slate-200 bg-white px-4 py-3"><ApoloBrand /></header>
    <main className="mx-auto max-w-3xl space-y-4 px-4 py-8"><h1 className="text-2xl font-extrabold text-[#141B3A]">Cómo atender por video</h1><p className="text-slate-700">Guía de un minuto para médicos.</p><Tutorial />
      <a className="inline-flex h-12 items-center rounded-md bg-[#1E2A8A] px-5 font-semibold text-white hover:bg-[#141B5E]" href="/doctor/telesalud">Abrir mi panel</a></main></div>
);
export default Tutorial;
