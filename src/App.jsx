import React from 'react';
import { BrowserRouter as Router, Routes, Route, useLocation } from 'react-router-dom';
import { Toaster } from '@/components/ui/toaster';
import { Toaster as SonnerToaster } from 'sonner';
import LoginPage from '@/pages/LoginPage';
import ForgotPasswordPage from '@/pages/ForgotPasswordPage';
import ResetPasswordPage from '@/pages/ResetPasswordPage';
import CustomerRegisterPage from '@/pages/CustomerRegisterPage';
import HomePage from '@/pages/HomePage';
import MembershipPublicPage from '@/pages/MembershipPublicPage';
import MembershipTermsPage from '@/pages/MembershipTermsPage';
import MembresiaNegociosPage from '@/pages/MembresiaNegociosPage';
import MembresiaNegociosSetupPage from '@/pages/MembresiaNegociosSetupPage';
import AdminDashboard from '@/pages/AdminDashboard';
import PoSDashboard from '@/pages/PoSDashboard';
import InventoryDashboard from '@/pages/InventoryDashboard';
import DoctorDashboard from '@/pages/DoctorDashboard';
import RegistroMedicoPage from '@/pages/RegistroMedicoPage';
import { TutorialPage } from '@/components/telesalud/Tutorial';
import EmpaquePage from '@/pages/EmpaquePage';
import { AuthProvider } from '@/contexts/AuthContext';
import { ShiftProvider } from '@/contexts/ShiftContext';
import { LockProvider } from '@/contexts/LockContext';
import ProtectedRoute from '@/components/ProtectedRoute';
import ShiftGate from '@/components/ShiftGate';
import ScreenLock from '@/components/ScreenLock';
import useIdleLock from '@/hooks/useIdleLock';
import { trackPublicPageView } from '@/lib/publicAnalytics';

// Inactivity screen lock; must live inside AuthProvider (useAuth), LockProvider
// (useScreenLock) and Router (useLocation).
const IdleLockWatcher = () => {
  useIdleLock();
  return null;
};

// GA4 on the public website routes only (page_views come from the tag +
// Enhanced Measurement history events; see src/lib/publicAnalytics.js).
// Staff/patient screens and token URLs are hard-disabled.
const PublicAnalytics = () => {
  const { pathname } = useLocation();
  React.useEffect(() => {
    trackPublicPageView(pathname);
  }, [pathname]);
  return null;
};

function App() {
  return (
    <AuthProvider>
      <ShiftProvider>
        <LockProvider>
          <Router>
            <IdleLockWatcher />
            <PublicAnalytics />
            <ScreenLock />
            <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/customer-register" element={<CustomerRegisterPage />} />
            <Route path="/membresias" element={<MembershipPublicPage />} />
            <Route path="/membresias/terminos" element={<MembershipTermsPage />} />
            <Route path="/membresia-negocios" element={<MembresiaNegociosPage />} />
            <Route path="/membresia-negocios/activar" element={<MembresiaNegociosSetupPage />} />
            <Route path="/registro-medico" element={<RegistroMedicoPage />} />
            <Route path="/tutorial-medicos" element={<TutorialPage />} />
            <Route
              path="/empaque"
              element={
                <ProtectedRoute allowedRoles={['admin', 'pos', 'inventory']}>
                  <EmpaquePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/*"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <AdminDashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/pos"
              element={
                <ProtectedRoute allowedRoles={['pos', 'admin']}>
                  <ShiftGate>
                    <PoSDashboard />
                  </ShiftGate>
                </ProtectedRoute>
              }
            />
            <Route
              path="/inventory"
              element={
                <ProtectedRoute allowedRoles={['inventory', 'admin']}>
                  <InventoryDashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/doctor/*"
              element={
                <ProtectedRoute allowedRoles={['doctor', 'admin', 'secretary', 'nurse']}>
                  <DoctorDashboard />
                </ProtectedRoute>
              }
            />
          </Routes>
          <Toaster />
          <SonnerToaster richColors closeButton position="top-right" />
          </Router>
        </LockProvider>
      </ShiftProvider>
    </AuthProvider>
  );
}

export default App;
