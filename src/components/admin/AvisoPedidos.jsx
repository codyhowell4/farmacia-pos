import { useEffect, useRef, useState } from 'react';
import { PackageCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { activarSonido, timbre } from '@/lib/telesalud';

// Unread alerts written by tele_marcar_pagado, one per admin. They stay until this admin opens Pedidos.
export const useAvisosPedidos = (enPedidos) => {
  const { user } = useAuth();
  const [avisos, setAvisos] = useState([]);
  const vistos = useRef(null);
  useEffect(() => {
    if (!user?.id) return undefined;
    let vivo = true; // a read that started before opening Pedidos must not bring the alert back
    const leer = async () => {
      const { data, error } = await supabase.from('notifications').select('id,title,message').eq('profile_id', user.id)
        .eq('related_table', 'tele_orders').eq('is_read', false).order('created_at', { ascending: false }).limit(50);
      if (error || !vivo) return; // next round
      const nuevos = vistos.current ? data.filter((x) => !vistos.current.has(x.id)) : [];
      vistos.current = new Set([...(vistos.current || []), ...data.map((x) => x.id)]);
      if (nuevos.length) { timbre(); nuevos.slice(0, 3).forEach((x) => toast.info(x.title, { description: x.message, duration: 15000 })); }
      setAvisos(enPedidos ? [] : data);
      if (enPedidos && data.length) await supabase.from('notifications').update({ is_read: true }).in('id', data.map((x) => x.id));
    };
    leer(); const t = setInterval(leer, 30000);
    return () => { vivo = false; clearInterval(t); };
  }, [user?.id, enPedidos]);
  useEffect(() => { // browsers only allow sound after a tap
    const f = () => activarSonido().catch(() => {});
    window.addEventListener('pointerdown', f, { once: true });
    return () => window.removeEventListener('pointerdown', f);
  }, []);
  return avisos;
};

const AvisoPedidos = ({ avisos, abrir }) => avisos.length > 0 && (
  <button type="button" onClick={abrir} className="w-full mb-4 flex items-start gap-3 p-4 rounded-lg bg-[#1E2A8A] text-white text-left text-sm hover:bg-[#141B5E]">
    <PackageCheck className="w-5 h-5 mt-0.5 flex-shrink-0" />
    <span><b className="text-base">{avisos.length === 1 ? avisos[0].title : `${avisos.length} pedidos de telesalud pagados sin revisar`}</b>
      {avisos.slice(0, 3).map((x) => <span key={x.id} className="block">{x.message}</span>)}<span className="block underline mt-1">Ver pedidos</span></span>
  </button>
);
export default AvisoPedidos;
