import React, { useState, useEffect } from 'react';
import { Helmet } from 'react-helmet';
import { Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Users, Package, ShoppingCart, LogOut, BarChart3, Ticket, Menu, X, Clock, Shield,
  Settings, Truck, FileText, TrendingUp, TrendingDown, BookOpen, UserCircle, Stethoscope, Smartphone,
  ClipboardList, Pill, CalendarDays, AlertTriangle, ChevronDown, ChevronRight, UserPlus,
  Video, Award, FileSignature, HeartHandshake, FileWarning, Target, Coins,
} from 'lucide-react';
import ApoloBrand from '@/components/ApoloBrand';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import AdminUsers from '@/components/admin/AdminUsers';
import AdminSales from '@/components/admin/AdminSales';
import AdminInventory from '@/components/admin/AdminInventory';
import AdminOverview from '@/components/admin/AdminOverview';
import AdminDiscounts from '@/components/admin/AdminDiscounts';
import AdminShifts from '@/components/admin/AdminShifts';
import AdminAuditLog from '@/components/admin/AdminAuditLog';
import AdminSettings from '@/pages/AdminSettings';
import AdminSuppliers from '@/components/admin/AdminSuppliers';
import ReportsPage from './ReportsPage';
import AdminReports from '@/components/admin/AdminReports';
import AdminAccounting from '@/components/admin/AdminAccounting';
import AdminCustomers from '@/components/admin/AdminCustomers';
import AdminDoctors from '@/components/admin/AdminDoctors';
import AdminPrescriptions from '@/components/admin/AdminPrescriptions';
import AdminPreorders from '@/components/admin/AdminPreorders';
import AdminAppointments from '@/components/admin/AdminAppointments';
import AdminOrders from '@/components/admin/AdminOrders';
import AdminCustomerProfile from '@/components/admin/AdminCustomerProfile';
import AdminReorderReport from '@/components/admin/AdminReorderReport';
import AdminLostSales from '@/components/admin/AdminLostSales';
import MembershipRegistration from '@/components/admin/MembershipRegistration';
import AdminMemberships from '@/components/admin/AdminMemberships';
import AdminConsents from '@/components/admin/AdminConsents';
import AdminArco from '@/components/admin/AdminArco';
import AdminPartners from '@/components/admin/AdminPartners';
import AdminKpis from '@/components/admin/AdminKpis';
import StaffProfile from '@/components/StaffProfile';
import AdminRnpServicios from '@/components/admin/AdminRnpServicios';
import AdminMonedas from '@/components/admin/AdminMonedas';
import AdminTelesalud from '@/components/admin/AdminTelesalud';
import AvisoPedidos, { useAvisosPedidos } from '@/components/admin/AvisoPedidos';
import { countRnpPending, getRnpBalance } from '@/lib/db';
import { isRnpBalanceLow, RNP_LOW_BALANCE_DEFAULT } from '@/lib/rnpServices';
import { formatMXN } from '@/lib/currency';

const AdminDashboard = () => {
  const { logout, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  // Servicios RNP: pending-operation badge + low-balance alert (no RNP calls;
  // reads the log and the last known balance).
  const [rnpPending, setRnpPending] = useState(0);
  const [rnpBalance, setRnpBalance] = useState(null);
  useEffect(() => {
    let alive = true;
    Promise.all([countRnpPending().catch(() => 0), getRnpBalance().catch(() => null)]).then(([n, b]) => {
      if (!alive) return;
      setRnpPending(n || 0);
      setRnpBalance(b);
    });
    return () => { alive = false; };
  }, [location.pathname]);
  const rnpThreshold = Number(rnpBalance?.low_balance_threshold ?? RNP_LOW_BALANCE_DEFAULT);
  const rnpLow = [
    isRnpBalanceLow(rnpBalance?.saldo_recargas, rnpThreshold) && `recargas ${formatMXN(rnpBalance.saldo_recargas)}`,
    isRnpBalanceLow(rnpBalance?.saldo_servicios, rnpThreshold) && `servicios ${formatMXN(rnpBalance.saldo_servicios)}`,
  ].filter(Boolean);
  
  const getCurrentTab = () => {
    const path = location.pathname;
    if (path === '/admin') return 'overview';
    if (path.includes('/telesalud')) return 'telesalud';
    if (path.includes('/users')) return 'users';
    if (path.includes('/customers')) return 'customers';
    if (path.includes('/sales')) return 'sales';
    if (path.includes('/inventory')) return 'inventory';
    if (path.includes('/discounts')) return 'discounts';
    if (path.includes('/shifts')) return 'shifts';
    if (path.includes('/audit')) return 'audit';
    if (path.includes('/suppliers')) return 'suppliers';
    if (path.includes('/reports')) return 'reports';
    if (path.includes('/analytics')) return 'analytics';
    if (path.includes('/settings')) return 'settings';
    if (path.includes('/profile')) return 'profile';
    if (path.includes('/accounting')) return 'accounting';
    if (path.includes('/doctors')) return 'doctors';
    if (path.includes('/prescriptions')) return 'prescriptions';
    if (path.includes('/consents')) return 'consents';
    if (path.includes('/arco')) return 'arco';
    if (path.includes('/preorders')) return 'preorders';
    if (path.includes('/appointments')) return 'appointments';
    if (path.includes('/orders')) return 'orders';
    if (path.includes('/membership-register')) return 'membership-register';
    if (path.includes('/memberships')) return 'memberships';
    if (path.includes('/partners')) return 'partners';
    if (path.includes('/reorder-report')) return 'reorder-report';
    if (path.includes('/lost-sales')) return 'lost-sales';
    if (path.includes('/kpis')) return 'kpis';
    if (path.includes('/servicios-rnp')) return 'servicios-rnp';
    if (path.includes('/monedas')) return 'monedas';
    return 'overview';
  };
  
  const [activeTab, setActiveTab] = useState(getCurrentTab());
  const avisosPedidos = useAvisosPedidos(location.pathname.startsWith('/admin/orders'));

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const navigateTo = (path, id) => {
    setActiveTab(id);
    navigate(path);
    setIsMenuOpen(false);
  };

  const isActive = (id) => activeTab === id;

  const navButtonClass = (active) =>
    `w-full flex items-center space-x-3 px-4 py-3 rounded-lg transition-all ${
      active
        ? 'bg-white/15 text-white shadow-md'
        : 'text-white/70 hover:bg-white/10 hover:text-white'
    }`;

  const subNavButtonClass = (active) =>
    `w-full flex items-center space-x-3 px-4 py-2 rounded-lg transition-all text-sm ${
      active
        ? 'bg-white/10 text-white font-medium'
        : 'text-white/60 hover:bg-white/5 hover:text-white'
    }`;

  const SideNav = () => (
    <nav className="space-y-1">
      {/* Portal Cliente — Prominent external link */}
      <button
        onClick={() => window.open('/customer-app/', '_blank')}
        className="w-full flex items-center space-x-3 px-4 py-3 rounded-lg transition-all border-2 border-dashed border-white/30 text-white hover:bg-white/10 hover:border-white/50 mb-2"
      >
        <Smartphone className="w-5 h-5" />
        <span className="font-semibold">Portal Cliente</span>
      </button>

      {/* Main nav items */}
      <button onClick={() => navigateTo('/admin', 'overview')} className={navButtonClass(isActive('overview'))}>
        <BarChart3 className="w-5 h-5" />
        <span className="font-medium">Resumen</span>
      </button>

      <div className="py-2">
        <div className="h-px bg-white/15 mx-4" />
      </div>

      <button onClick={() => navigateTo('/admin/sales', 'sales')} className={navButtonClass(isActive('sales'))}>
        <ShoppingCart className="w-5 h-5" />
        <span className="font-medium">Ventas</span>
      </button>
      <button onClick={() => navigateTo('/admin/telesalud', 'telesalud')} className={navButtonClass(isActive('telesalud'))}>
        <Video className="w-5 h-5" />
        <span className="font-medium">Telesalud</span>
      </button>
      <button onClick={() => navigateTo('/admin/orders', 'orders')} className={navButtonClass(isActive('orders'))}>
        <Package className="w-5 h-5" />
        <span className="font-medium flex-1 text-left">Pedidos</span>
        {avisosPedidos.length > 0 && <span className="min-w-[1.5rem] px-1.5 py-0.5 rounded-full bg-white text-[#141B5E] text-xs font-bold text-center" aria-label={`${avisosPedidos.length} pedidos nuevos`}>{avisosPedidos.length}</span>}
      </button>
      <button onClick={() => navigateTo('/admin/inventory', 'inventory')} className={navButtonClass(isActive('inventory'))}>
        <Package className="w-5 h-5" />
        <span className="font-medium">Inventario</span>
      </button>
      <button onClick={() => navigateTo('/admin/suppliers', 'suppliers')} className={navButtonClass(isActive('suppliers'))}>
        <Truck className="w-5 h-5" />
        <span className="font-medium">Proveedores</span>
      </button>

      <div className="py-2">
        <div className="h-px bg-white/15 mx-4" />
      </div>

      {/* Configuración — Collapsible submenu */}
      <div>
        <button
          onClick={() => setConfigOpen(!configOpen)}
          className={`w-full flex items-center justify-between px-4 py-3 rounded-lg transition-all ${
            ['profile', 'users', 'doctors', 'customers', 'appointments', 'audit', 'settings'].includes(activeTab)
              ? 'bg-white/10 text-white'
              : 'text-white/70 hover:bg-white/10 hover:text-white'
          }`}
        >
          <div className="flex items-center space-x-3">
            <Settings className="w-5 h-5" />
            <span className="font-medium">Configuración</span>
          </div>
          {configOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>
        <AnimatePresence>
          {configOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden ml-2"
            >
              <div className="space-y-1 pt-1">
                <button onClick={() => navigateTo('/admin/profile', 'profile')} className={subNavButtonClass(isActive('profile'))}>
                  <UserCircle className="w-4 h-4" /><span>Mi Perfil</span>
                </button>
                <button onClick={() => navigateTo('/admin/users', 'users')} className={subNavButtonClass(isActive('users'))}>
                  <Users className="w-4 h-4" /><span>Usuarios</span>
                </button>
                <button onClick={() => navigateTo('/admin/doctors', 'doctors')} className={subNavButtonClass(isActive('doctors'))}>
                  <Stethoscope className="w-4 h-4" /><span>Médicos</span>
                </button>
                <button onClick={() => navigateTo('/admin/customers', 'customers')} className={subNavButtonClass(isActive('customers'))}>
                  <UserCircle className="w-4 h-4" /><span>Clientes</span>
                </button>
                <button onClick={() => navigateTo('/admin/appointments', 'appointments')} className={subNavButtonClass(isActive('appointments'))}>
                  <CalendarDays className="w-4 h-4" /><span>Citas</span>
                </button>
                <button onClick={() => navigateTo('/admin/audit', 'audit')} className={subNavButtonClass(isActive('audit'))}>
                  <Shield className="w-4 h-4" /><span>Auditoría</span>
                </button>
                <button onClick={() => navigateTo('/admin/settings', 'settings')} className={subNavButtonClass(isActive('settings'))}>
                  <Settings className="w-4 h-4" /><span>General (IVA, Bancos)</span>
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <button onClick={() => navigateTo('/admin/prescriptions', 'prescriptions')} className={navButtonClass(isActive('prescriptions'))}>
        <ClipboardList className="w-5 h-5" />
        <span className="font-medium">Recetas médicas</span>
      </button>
      <button onClick={() => navigateTo('/admin/consents', 'consents')} className={navButtonClass(isActive('consents'))}>
        <FileSignature className="w-5 h-5" />
        <span className="font-medium">Consentimientos</span>
      </button>
      <button onClick={() => navigateTo('/admin/arco', 'arco')} className={navButtonClass(isActive('arco'))}>
        <FileWarning className="w-5 h-5" />
        <span className="font-medium">ARCO / Privacidad</span>
      </button>
      <button onClick={() => navigateTo('/admin/memberships', 'memberships')} className={navButtonClass(isActive('memberships'))}>
        <Award className="w-5 h-5" />
        <span className="font-medium">Membresía</span>
      </button>
      <button onClick={() => navigateTo('/admin/monedas', 'monedas')} className={navButtonClass(isActive('monedas'))}>
        <Coins className="w-5 h-5" />
        <span className="font-medium">Monedas Apolo</span>
      </button>
      <button onClick={() => navigateTo('/admin/partners', 'partners')} className={navButtonClass(isActive('partners'))}>
        <HeartHandshake className="w-5 h-5" />
        <span className="font-medium">Afiliados</span>
      </button>

      {/* Análisis — Collapsible submenu */}
      <div>
        <button
          onClick={() => setAnalyticsOpen(!analyticsOpen)}
          className={`w-full flex items-center justify-between px-4 py-3 rounded-lg transition-all ${
            ['reports', 'reorder-report', 'analytics', 'lost-sales', 'kpis'].includes(activeTab)
              ? 'bg-white/10 text-white'
              : 'text-white/70 hover:bg-white/10 hover:text-white'
          }`}
        >
          <div className="flex items-center space-x-3">
            <TrendingUp className="w-5 h-5" />
            <span className="font-medium">Análisis</span>
          </div>
          {analyticsOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>
        <AnimatePresence>
          {analyticsOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden ml-2"
            >
              <div className="space-y-1 pt-1">
                <button onClick={() => navigateTo('/admin/kpis', 'kpis')} className={subNavButtonClass(isActive('kpis'))}>
                  <Target className="w-4 h-4" /><span>KPIs</span>
                </button>
                <button onClick={() => navigateTo('/admin/reports', 'reports')} className={subNavButtonClass(isActive('reports'))}>
                  <FileText className="w-4 h-4" /><span>Reporte COFEPRIS</span>
                </button>
                <button onClick={() => navigateTo('/admin/reorder-report', 'reorder-report')} className={subNavButtonClass(isActive('reorder-report'))}>
                  <AlertTriangle className="w-4 h-4" /><span>Reporte Reorden</span>
                </button>
                <button onClick={() => navigateTo('/admin/lost-sales', 'lost-sales')} className={subNavButtonClass(isActive('lost-sales'))}>
                  <TrendingDown className="w-4 h-4" /><span>Ventas perdidas</span>
                </button>
                <button onClick={() => navigateTo('/admin/analytics', 'analytics')} className={subNavButtonClass(isActive('analytics'))}>
                  <TrendingUp className="w-4 h-4" /><span>Ventas e Inventario</span>
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="py-2">
        <div className="h-px bg-white/15 mx-4" />
      </div>

      <button onClick={() => navigateTo('/admin/discounts', 'discounts')} className={navButtonClass(isActive('discounts'))}>
        <Ticket className="w-5 h-5" />
        <span className="font-medium">Descuentos</span>
      </button>
      <button onClick={() => navigateTo('/admin/shifts', 'shifts')} className={navButtonClass(isActive('shifts'))}>
        <Clock className="w-5 h-5" />
        <span className="font-medium">Turnos</span>
      </button>
      <button onClick={() => navigateTo('/admin/accounting', 'accounting')} className={navButtonClass(isActive('accounting'))}>
        <BookOpen className="w-5 h-5" />
        <span className="font-medium">Contabilidad</span>
      </button>
      <button onClick={() => navigateTo('/admin/servicios-rnp', 'servicios-rnp')} className={navButtonClass(isActive('servicios-rnp'))}>
        <Smartphone className="w-5 h-5" />
        <span className="font-medium flex-1 text-left">Servicios RNP</span>
        {rnpPending > 0 && (
          <span className="min-w-[1.5rem] px-1.5 py-0.5 rounded-full bg-orange-500 text-white text-xs font-bold text-center" aria-label={`${rnpPending} operaciones RNP pendientes`}>
            {rnpPending}
          </span>
        )}
        {rnpPending === 0 && rnpLow.length > 0 && <AlertTriangle className="w-4 h-4 text-amber-300" aria-label="Saldo RNP bajo" />}
      </button>
    </nav>
  );

  return (
    <>
      <Helmet>
        <title>Panel de administración - Farmacia</title>
        <meta name="description" content="Panel de administración del sistema de farmacia" />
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
                  <p className="text-xs text-slate-500">Bienvenido, {user?.name}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button onClick={() => navigate('/customer-register')} variant="outline" className="hidden sm:flex items-center space-x-2 border-apolo-navy/30 text-apolo-navy hover:bg-apolo-navy/5">
                  <UserPlus className="w-4 h-4" />
                  <span>Registrar cliente</span>
                </Button>
                <Button onClick={() => navigate('/admin/membership-register')} variant="outline" className="hidden sm:flex items-center space-x-2 border-apolo-gold/50 text-apolo-gold hover:bg-apolo-gold/10">
                  <Award className="w-4 h-4" />
                  <span>Registrar Membresía</span>
                </Button>
                <Button onClick={() => navigate('/pos')} className="bg-apolo-green hover:bg-apolo-green-dark text-white hidden sm:flex border-none">
                  Punto de Venta
                </Button>
                <Button onClick={() => navigate('/inventory')} className="bg-apolo-navy hover:bg-apolo-navy-dark text-white hidden sm:flex border-none">
                  Módulo Inventario
                </Button>
                <Button onClick={handleLogout} variant="outline" className="flex items-center space-x-2 ml-4">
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
                        className="fixed top-0 left-0 h-full w-80 bg-apolo-navy text-white shadow-xl p-4 overflow-y-auto no-scrollbar"
                        onClick={e => e.stopPropagation()}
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
            <aside className="hidden lg:block lg:col-span-4 xl:col-span-3">
                <div className="bg-apolo-navy text-white rounded-xl shadow-lg p-4 sticky top-24 max-h-[calc(100vh-8rem)] overflow-y-auto no-scrollbar">
                    <SideNav />
                </div>
            </aside>
            <main className="lg:col-span-8 xl:col-span-9">
              <AvisoPedidos avisos={avisosPedidos} abrir={() => navigateTo('/admin/orders', 'orders')} />
              {activeTab !== 'servicios-rnp' && (rnpPending > 0 || rnpLow.length > 0) && (
                <button
                  type="button"
                  onClick={() => navigateTo('/admin/servicios-rnp', 'servicios-rnp')}
                  className="w-full mb-4 flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-200 text-left text-sm text-amber-800 hover:bg-amber-100"
                >
                  <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <span>
                    <b>Servicios RNP:</b>{' '}
                    {[
                      rnpPending > 0 && `${rnpPending} operación${rnpPending === 1 ? '' : 'es'} pendiente${rnpPending === 1 ? '' : 's'} de confirmar`,
                      rnpLow.length > 0 && `saldo bajo (${rnpLow.join(', ')}; umbral ${formatMXN(rnpThreshold)})`,
                    ].filter(Boolean).join(' · ')}
                    . Ver detalles →
                  </span>
                </button>
              )}
              <Routes>
                <Route path="/" element={<AdminOverview />} />
                <Route path="/users" element={<AdminUsers />} />
                <Route path="/customers" element={<AdminCustomers />} />
                <Route path="/sales" element={<AdminSales />} />
                <Route path="/inventory" element={<AdminInventory />} />
                <Route path="/discounts" element={<AdminDiscounts />} />
                <Route path="/shifts" element={<AdminShifts />} />
                <Route path="/audit" element={<AdminAuditLog />} />
                <Route path="/suppliers" element={<AdminSuppliers />} />
                <Route path="/reports" element={<ReportsPage />} />
                <Route path="/analytics" element={<AdminReports />} />
                <Route path="/accounting" element={<AdminAccounting />} />
                <Route path="/doctors" element={<AdminDoctors />} />
                <Route path="/prescriptions" element={<AdminPrescriptions />} />
                <Route path="/consents" element={<AdminConsents />} />
                <Route path="/arco" element={<AdminArco />} />
                <Route path="/preorders" element={<AdminPreorders />} />
                <Route path="/appointments" element={<AdminAppointments />} />
                <Route path="/telesalud" element={<AdminTelesalud />} />
                <Route path="/orders" element={<AdminOrders />} />
                <Route path="/membership-register" element={<MembershipRegistration />} />
                <Route path="/memberships" element={<AdminMemberships />} />
                <Route path="/partners" element={<AdminPartners />} />
                <Route path="/customers/:customerId" element={<AdminCustomerProfile />} />
                <Route path="/reorder-report" element={<AdminReorderReport />} />
                <Route path="/lost-sales" element={<AdminLostSales />} />
                <Route path="/kpis" element={<AdminKpis />} />
                <Route path="/servicios-rnp" element={<AdminRnpServicios />} />
                <Route path="/monedas" element={<AdminMonedas />} />
                <Route path="/settings" element={<AdminSettings />} />
                <Route path="/profile" element={<StaffProfile />} />
              </Routes>
            </main>
          </div>
        </div>
      </div>
    </>
  );
};

export default AdminDashboard;
