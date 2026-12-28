import { useNavigate } from 'react-router-dom';
import ApoloBrand from '@/components/ApoloBrand';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import PedidosTelesalud from '@/components/telesalud/PedidosTelesalud';

// Packing desk (Yoss, Lety): paid telesalud orders only, no clinical data.
const EmpaquePage = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const volver = { admin: '/admin/orders', pos: '/pos', inventory: '/inventory' }[user?.role] || '/login';
  return (
    <div className="min-h-screen bg-apolo-bg">
      <header className="bg-white border-b border-slate-200"><div className="max-w-3xl mx-auto px-4 h-16 flex items-center justify-between"><ApoloBrand size="md" /><Button variant="outline" onClick={() => navigate(volver)}>Volver</Button></div></header>
      <main className="max-w-3xl mx-auto p-4"><PedidosTelesalud /></main>
    </div>
  );
};
export default EmpaquePage;
