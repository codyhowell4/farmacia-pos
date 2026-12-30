import React, { useState } from 'react';
import { Helmet } from 'react-helmet';
import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  BarChart3, Calendar, Users, UserCircle,
  LogOut, Menu, X, Package, PhoneCall, Video,
} from 'lucide-react';
import ApoloBrand from '@/components/ApoloBrand';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import DoctorOverview from '@/components/doctor/DoctorOverview';
import DoctorAppointments from '@/components/doctor/DoctorAppointments';
import DoctorClockIn from '@/components/doctor/DoctorClockIn';
import DoctorCustomers from '@/components/doctor/DoctorCustomers';
import DoctorProfile from '@/components/doctor/DoctorProfile';
import DoctorInventory from '@/components/doctor/DoctorInventory';
import DoctorReports from '@/components/doctor/DoctorReports';
import PatientWorkspace from '@/components/doctor/PatientWorkspace';
import DoctorTelesalud from '@/components/doctor/DoctorTelesalud';
import DoctorLeads from '@/components/doctor/DoctorLeads';
import TeleLlamada from '@/components/doctor/TeleLlamada';
import { TeleProvider, useTele } from '@/components/telesalud/TeleContext';

const DoctorPortal = () => {
  const { logout, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  const role = user?.role;
  const isSecretary = role === 'secretary';
  const canSeeAll = role === 'doctor' || role === 'admin';
  // Doctors who only do telesalud have no store screens (inventory, reports,
  // walk-in queue): the database hides that data from them.
  const { estado: teleEstado } = useTele();
  const enTelesalud = role === 'doctor' && !!teleEstado?.medico;
  const soloTele = enTelesalud && teleEstado.medico.solo_tele;
  const homePath = canSeeAll ? '/doctor' : '/doctor/appointments';

  const getCurrentTab = () => {
    const path = location.pathname;
    if (path.includes('/telesalud')) return 'telesalud';
    if (path.includes('/prospectos')) return 'prospectos';
    if (path.includes('/appointments')) return 'appointments';
    if (path.includes('/inventory')) return 'inventory';
    if (path.includes('/expiring')) return 'inventory'; // legacy route, redirects
    if (path.includes('/customers/')) return 'customers';
    if (path.includes('/customers')) return 'customers';
    if (path.includes('/reports')) return 'reports';
    if (path.includes('/profile')) return 'profile';
    return 'overview';
  };

  const activeTab = getCurrentTab();

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const allNavItems = [
    { id: 'overview', label: 'Resumen', icon: BarChart3, path: '/doctor', roles: ['doctor', 'admin'] },
    ...(enTelesalud ? [{ id: 'telesalud', label: 'Telesalud', icon: Video, path: '/doctor/telesalud', roles: ['doctor'] }] : []),
    ...(enTelesalud && teleEstado.medico.estado === 'aprobado' ? [{ id: 'prospectos', label: 'Prospectos', icon: PhoneCall, path: '/doctor/prospectos', roles: ['doctor'] }] : []),
    { id: 'appointments', label: 'Citas', icon: Calendar, path: '/doctor/appointments', roles: ['doctor', 'admin', 'secretary', 'nurse'] },
    { id: 'customers', label: 'Pacientes', icon: Users, path: '/doctor/customers', roles: ['doctor', 'admin', 'nurse'] },
    { id: 'inventory', label: 'Inventario', icon: Package, path: '/doctor/inventory', roles: ['doctor', 'admin', 'nurse'] },
    { id: 'reports', label: 'Reportes', icon: BarChart3, path: '/doctor/reports', roles: ['doctor', 'admin'] },
    { id: 'profile', label: 'Mi perfil', icon: UserCircle, path: '/doctor/profile', roles: ['doctor', 'admin', 'secretary', 'nurse'] },
  ];
  const navItems = allNavItems.filter((item) => item.roles.includes(role)
    && (!soloTele || ['telesalud', 'prospectos', 'customers', 'profile'].includes(item.id)));

  const SideNav = () => (
    <nav className="space-y-2">
      {navItems.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            onClick={() => {
              navigate(item.path);
              setIsMenuOpen(false);
            }}
            className={`w-full flex items-center space-x-3 px-4 py-3 rounded-lg transition-all ${
              activeTab === item.id
                ? 'bg-white/15 text-white shadow-md'
                : 'text-white/70 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Icon className="w-5 h-5" />
            <span className="font-medium">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );

  return (
    <>
      <Helmet>
        <title>Portal Médico - Farmacia</title>
        <meta name="description" content="Portal médico del sistema de farmacia" />
      </Helmet>

      <div className="min-h-screen bg-apolo-bg">
        <nav className="bg-white border-b border-slate-200 shadow-sm sticky top-0 z-40">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex justify-between items-center h-16">
              <div className="flex items-center space-x-3">
                <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setIsMenuOpen(!isMenuOpen)}>
                  <Menu className="w-6 h-6" />
                </Button>
                <ApoloBrand size="md" />
                <div>
                  <p className="text-xs text-slate-500">
                    Bienvenido, {role === 'nurse' ? 'Enf. ' : role === 'secretary' ? '' : 'Dr. '}{user?.name}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {(role === 'doctor' || role === 'admin') && !soloTele && <DoctorClockIn />}
                <Button onClick={handleLogout} variant="outline" className="flex items-center space-x-2">
                  <LogOut className="w-4 h-4" />
                  <span className="hidden sm:inline">Cerrar sesión</span>
                </Button>
              </div>
            </div>
          </div>
        </nav>
        <div className="apolo-greek-key" />

        {/* Mobile Menu */}
        <AnimatePresence>
          {isMenuOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/50 z-50 lg:hidden"
              onClick={() => setIsMenuOpen(false)}
            >
              <motion.div
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                className="fixed top-0 left-0 h-full w-72 bg-apolo-navy text-white shadow-xl p-4"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex justify-between items-center mb-6">
                  <h2 className="text-lg font-bold">Menú</h2>
                  <Button variant="ghost" size="icon" onClick={() => setIsMenuOpen(false)}>
                    <X className="w-6 h-6" />
                  </Button>
                </div>
                <SideNav />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="lg:grid lg:grid-cols-12 lg:gap-8">
            <aside className="hidden lg:block lg:col-span-3 xl:col-span-2">
              <div className="bg-apolo-navy text-white rounded-xl shadow-lg p-4 sticky top-24 max-h-[calc(100vh-8rem)] overflow-y-auto">
                <SideNav />
              </div>
            </aside>
            <main className="lg:col-span-9 xl:col-span-10">
              <Routes>
                <Route path="/" element={soloTele ? <Navigate to="/doctor/telesalud" replace /> : canSeeAll ? <DoctorOverview /> : <Navigate to="/doctor/appointments" replace />} />
                <Route path="/telesalud" element={<DoctorTelesalud />} />
                <Route path="/telesalud/:consultaId" element={<TeleLlamada />} />
                <Route path="/prospectos" element={<DoctorLeads />} />
                <Route path="/appointments" element={<DoctorAppointments />} />
                <Route path="/customers" element={isSecretary ? <Navigate to="/doctor/appointments" replace /> : <DoctorCustomers />} />
                <Route path="/customers/:customerId" element={isSecretary ? <Navigate to="/doctor/appointments" replace /> : <PatientWorkspace />} />
                <Route path="/inventory" element={isSecretary ? <Navigate to="/doctor/appointments" replace /> : <DoctorInventory />} />
                <Route path="/expiring" element={<Navigate to="/doctor/inventory" replace />} />
                <Route path="/reports" element={canSeeAll ? <DoctorReports /> : <Navigate to="/doctor/appointments" replace />} />
                <Route path="/profile" element={<DoctorProfile />} />
                <Route path="*" element={<Navigate to={homePath} replace />} />
              </Routes>
            </main>
          </div>
        </div>
      </div>
    </>
  );
};

const DoctorDashboard = () => (
  <TeleProvider>
    <DoctorPortal />
  </TeleProvider>
);

export default DoctorDashboard;
