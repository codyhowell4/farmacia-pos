import React, { useState, useEffect, useRef } from 'react';
import { Helmet } from 'react-helmet';
import { motion, AnimatePresence } from 'framer-motion';
import { Truck, ShoppingCart, Plus, Minus, Trash2, LogOut, Search, DollarSign, Barcode, Ticket, CreditCard, Stethoscope, XCircle, AlertTriangle, Clock, RotateCcw, Building2, TrendingDown, Trash2 as TrashIcon, Award, UserPlus, UserCircle, Receipt, Coins, ChevronDown, LayoutDashboard } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { useShift } from '@/contexts/ShiftContext';
import CloseShiftModal from '@/components/CloseShiftModal';
import ReceiptModal from '@/components/ReceiptModal';
import PatientModal from '@/components/PatientModal';
import ReturnModal from '@/components/ReturnModal';
import LostSaleModal from '@/components/LostSaleModal';
import PrescriptionModal from '@/components/PrescriptionModal';
import MembershipPosLookup from '@/components/MembershipPosLookup';
import MembershipSignupDialog, { MEMBERSHIP_SIGNUP_PLANS } from '@/components/MembershipSignupDialog';
import StaffProfile from '@/components/StaffProfile';
import ApoloBrand from '@/components/ApoloBrand';
import { logAudit, AUDIT_ACTIONS } from '@/lib/auditLog';
import { formatMXN, getTaxSettings, calcIVA } from '@/lib/currency';
import {
  getInventory, createSale, createSaleWithPayments, getRecentSales, voidSale, findDiscount, coinsLinkRedemptionSale,
  getTaxSettingsDb, getBankAccounts, createPrescription, linkPrescriptionToSale, searchCustomersPos, createCustomerPos,
  processMembershipRenewals, ensureMembershipConsultationProduct, decrementMembershipVisits,
  fulfillMembershipTrackers, getMembershipByIdPos, isServiceItem,
  ensureMembershipRevisionProducts, getPendingMemberRevisions, markMembershipRevisionUsed,
  validateMembershipCheckout, clearSaleMembershipVisitsUsed, createControlledRegisterRows,
  registerMembershipAtPos, ensureMembershipPlanProducts,
} from '@/lib/db';
import { supabase } from '@/lib/supabase';
import { loadStripe } from '@stripe/stripe-js';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/components/ui/use-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { enqueueRxJob, flushRxQueue } from '@/lib/rxQueue';
import ServiciosModal from '@/components/ServiciosModal';
import OnlineOrdersButton from '@/components/OnlineOrdersButton';
import MonedasModal from '@/components/MonedasModal';
import ServiciosResultDialog from '@/components/ServiciosResultDialog';
import {
  isRnpCartLine, isRnpServiceLine, cartHasRnp, rnpLinesTotal, sendRnpLine, linkRnpOpsToSale,
  isRefundableStatus, RNP_ALLOWED_PAYMENT_METHODS, RNP_SEND_CUSTOMER_EMAIL, RNP_STORE_EMAIL, formatPhone,
} from '@/lib/rnpServices';
import { fmtDate, fmtDateTime, fmtTime, isDateExpired } from '@/lib/dateFormat';

const PAYMENT_METHODS = [
  { id: 'cash', label: 'Efectivo', icon: DollarSign, color: 'from-green-500 to-emerald-600' },
  { id: 'card', label: 'Tarjeta', icon: CreditCard, color: 'from-blue-500 to-indigo-600' },
  { id: 'transferencia', label: 'Transferencia', icon: Building2, color: 'from-orange-500 to-red-600' },
  { id: 'insurance', label: 'Seguro', icon: Stethoscope, color: 'from-purple-500 to-pink-600' },
];

// Mexican Peso denominations
const PESO_DENOMINATIONS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

const PoSDashboard = () => {
  const { logout, user, verifyAdminPin } = useAuth();
  const { activeShift } = useShift();
  const shiftOpenedAt = activeShift?.opened_at || activeShift?.openedAt;
  const shiftOpenedDate = shiftOpenedAt ? new Date(shiftOpenedAt) : null;
  const shiftOpenedValid = shiftOpenedDate && !Number.isNaN(shiftOpenedDate.getTime());
  const shiftOpenedTime = shiftOpenedValid ? fmtDateTime(shiftOpenedDate) : null;
  // Header: just the hour when the shift opened today (keeps the search wide)
  const shiftOpenedShort = shiftOpenedValid
    ? (fmtDate(shiftOpenedDate) === fmtDate(new Date()) ? fmtTime(shiftOpenedDate) : shiftOpenedTime)
    : null;
  const navigate = useNavigate();
  const { toast } = useToast();
  const [closeShiftOpen, setCloseShiftOpen] = useState(false);
  const [cart, setCart] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  // Keyboard highlight in the search dropdown (-1 = none: Enter keeps the
  // original submit behaviour, so barcode scanners are unaffected)
  const [activeResult, setActiveResult] = useState(-1);
  const resultsListRef = useRef(null);
  const [inventory, setInventory] = useState([]);
  const [displayItems, setDisplayItems] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isCompletingSale, setIsCompletingSale] = useState(false);
  const [view, setView] = useState('main');
  const [amountGiven, setAmountGiven] = useState('');
  const [change, setChange] = useState(0);
  const [discountCode, setDiscountCode] = useState('');
  const [discount, setDiscount] = useState(null);
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [splitPayments, setSplitPayments] = useState([]); // [{ method, amount, reference }]
  const [isSplitPayment, setIsSplitPayment] = useState(false);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [selectedBankAccount, setSelectedBankAccount] = useState(null);
  const [transferenciaReference, setTransferenciaReference] = useState('');
  const [cardReference, setCardReference] = useState('');
  const [isAdminPinOpen, setIsAdminPinOpen] = useState(false);
  const [adminPin, setAdminPin] = useState('');
  const [overrideData, setOverrideData] = useState(null);
  const [isVoidOpen, setIsVoidOpen] = useState(false);
  const [voidSaleId, setVoidSaleId] = useState('');
  const [voidPin, setVoidPin] = useState('');
  const [voidReason, setVoidReason] = useState('');
  const [recentSales, setRecentSales] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const [customerSearchResults, setCustomerSearchResults] = useState([]);
  const [showCustomerSearch, setShowCustomerSearch] = useState(false);
  const [showCreateCustomer, setShowCreateCustomer] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ full_name: '', phone: '', email: '', curp: '' });
  const [creatingCustomer, setCreatingCustomer] = useState(false);
  const [rxNumbers, setRxNumbers] = useState({}); // { [itemId]: rxNumber }
  const [taxSettings, setTaxSettings] = useState(getTaxSettings());
  const [completedSale, setCompletedSale] = useState(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [patientModalOpen, setPatientModalOpen] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [lostSaleOpen, setLostSaleOpen] = useState(false);
  const [prescriptionModalOpen, setPrescriptionModalOpen] = useState(false);
  const [prescriptionData, setPrescriptionData] = useState(null);
  const [controlledModalOpen, setControlledModalOpen] = useState(false);
  const [controlledData, setControlledData] = useState(null); // { folio, doctor_name, doctor_cedula }
  const [controlledForm, setControlledForm] = useState({ folio: '', doctor_name: '', doctor_cedula: '' });
  const [selectedMembership, setSelectedMembership] = useState(null);
  const [selectedMember, setSelectedMember] = useState(null);
  const [pendingRevisions, setPendingRevisions] = useState([]);
  const [fulfillingTrackers, setFulfillingTrackers] = useState(false);
  const [membershipConsultationProduct, setMembershipConsultationProduct] = useState(null);
  const [membershipRevisionProducts, setMembershipRevisionProducts] = useState([]);
  const [membershipPlanProducts, setMembershipPlanProducts] = useState([]);
  const [membershipSignupOpen, setMembershipSignupOpen] = useState(false);
  const [membershipSignupInitialPlan, setMembershipSignupInitialPlan] = useState(null);
  const [profileOpen, setProfileOpen] = useState(false);
  // Servicios RNP (recargas / paquetes / pagos de servicios / tarjetas de regalo)
  const [serviciosOpen, setServiciosOpen] = useState(false);
  const [monedasOpen, setMonedasOpen] = useState(false);
  const [rnpSending, setRnpSending] = useState(false);
  const [rnpOutcome, setRnpOutcome] = useState(null);
  const searchInputRef = useRef(null);
  const completingSaleRef = useRef(false);
  // Stripe card element (single card payments in checkout): the Stripe
  // instance is cached, the card Element mounts once per entry into card
  // mode and is destroyed on leave (see effect below).
  const stripePromiseRef = useRef(null);
  const stripeRef = useRef(null);
  const stripeCardElementRef = useRef(null);
  const cardElementMountRef = useRef(null);

  useEffect(() => {
    if (!user?.locationId) return;
    getInventory(user.locationId).then(items => {
      setInventory(items);
      setDisplayItems(
        items.filter(i => isSellable(i))
          .sort((a, b) => (b.sales_count || 0) - (a.sales_count || 0))
          .slice(0, 10)
      );
    }).catch(console.error);
    ensureMembershipConsultationProduct()
      .then((product) => {
        setMembershipConsultationProduct(product);
        setInventory((prev) => (prev.some((i) => i.id === product.id) ? prev : [...prev, product]));
        setDisplayItems((prev) => (prev.some((i) => i.id === product.id) ? prev : [...prev, product]));
      })
      .catch(console.error);
    ensureMembershipRevisionProducts()
      .then((products) => {
        setMembershipRevisionProducts(products);
        if (products.length > 0) {
          setInventory((prev) => {
            const merged = [...prev];
            products.forEach((p) => {
              if (!merged.some((i) => i.id === p.id)) merged.push(p);
            });
            return merged;
          });
          setDisplayItems((prev) => {
            const merged = [...prev];
            products.forEach((p) => {
              if (!merged.some((i) => i.id === p.id)) merged.push(p);
            });
            return merged;
          });
        }
      })
      .catch(console.error);
    ensureMembershipPlanProducts()
      .then((products) => {
        setMembershipPlanProducts(products);
        setInventory((prev) => {
          const missing = products.filter((p) => !prev.some((i) => i.id === p.id));
          return missing.length > 0 ? [...prev, ...missing] : prev;
        });
      })
      .catch(console.error);
    processMembershipRenewals().catch(console.error);
    getTaxSettingsDb().then(setTaxSettings).catch(console.error);
    retryRxQueue();
    getBankAccounts().then(accounts => {
      setBankAccounts(accounts);
      const defaultAccount = accounts.find(a => a.is_default);
      if (defaultAccount) setSelectedBankAccount(defaultAccount);
    }).catch(console.error);
    searchInputRef.current?.focus();
  }, [user?.locationId]);

  // Mount the Stripe card Element only when checkout is in single-payment
  // card mode AND the ticket carries a membership signup (department
  // 'membresias'). Everything else on card uses the external terminal with
  // a typed approval code, like before. Destroy on leave so re-entering
  // gets a fresh element.
  useEffect(() => {
    if (view !== 'checkout' || paymentMethod !== 'card' || isSplitPayment) return undefined;
    if (!cart.some((i) => i?.department === 'membresias')) return undefined;
    const stripeKey = import.meta.env.VITE_STRIPE_PUBLIC_KEY;
    if (!stripeKey || !cardElementMountRef.current) return undefined;
    let cancelled = false;
    if (!stripePromiseRef.current) {
      stripePromiseRef.current = loadStripe(stripeKey);
    }
    stripePromiseRef.current.then((stripe) => {
      if (cancelled || !stripe || !cardElementMountRef.current || stripeCardElementRef.current) return;
      stripeRef.current = stripe;
      const cardElement = stripe.elements().create('card', {
        hidePostalCode: true,
        style: { base: { fontSize: '16px', color: '#0f172a' } },
      });
      cardElement.mount(cardElementMountRef.current);
      stripeCardElementRef.current = cardElement;
    });
    return () => {
      cancelled = true;
      if (stripeCardElementRef.current) {
        stripeCardElementRef.current.unmount();
        stripeCardElementRef.current.destroy();
        stripeCardElementRef.current = null;
      }
    };
  }, [view, paymentMethod, isSplitPayment, cart]);

  const loadRecentSales = async () => {
    try {
      const sales = await getRecentSales(user?.locationId, 10);
      setRecentSales(sales);
    } catch (e) {
      console.error(e);
    }
  };

  // R2-26: reintenta los registros de receta/bitácora que fallaron tras
  // ventas anteriores (cola local rx_failed_queue).
  const retryRxQueue = async () => {
    try {
      const result = await flushRxQueue({
        createPrescriptionFn: createPrescription,
        insertControlledFn: createControlledRegisterRows,
      });
      if (result.flushed > 0) {
        toast({ title: 'Registros de receta recuperados', description: `Se completaron ${result.flushed} registro(s) sanitario(s) pendientes.` });
      }
    } catch { /* se reintenta en el próximo flush */ }
  };

  useEffect(() => {
    const onOnline = () => retryRxQueue();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  const handleLogout = () => { logout(); navigate('/login'); };

  const handleFulfillTracker = async () => {
    if (!selectedMembership) return;
    setFulfillingTrackers(true);
    try {
      const result = await fulfillMembershipTrackers(selectedMembership.id, 1);
      toast({
        title: 'Rastreador entregado',
        description: `Se entregó ${result.fulfilled} rastreador(es).`,
      });
      // Refresh selected membership data.
      const updated = await getMembershipByIdPos(selectedMembership.id);
      if (updated) setSelectedMembership(updated);
    } catch (err) {
      console.error(err);
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    } finally {
      setFulfillingTrackers(false);
    }
  };

  useEffect(() => {
    if (!selectedMembership) {
      setPendingRevisions([]);
      return;
    }
    getPendingMemberRevisions(selectedMembership.id)
      .then((data) => setPendingRevisions(data || []))
      .catch(console.error);
  }, [selectedMembership?.id]);

  const isExpired = (item) => {
    if (!item?.expiration_date) return false;
    // Local calendar days: `new Date('YYYY-MM-DD')` is UTC midnight and
    // flagged products as expired one day early in Mexico.
    return isDateExpired(item.expiration_date);
  };

  const isSellable = (item) => {
    // Services (consultas, certificados...) have no stock or expiry to track
    if (isServiceItem(item)) return true;
    return item && item.quantity > 0 && !isExpired(item);
  };

  const isMembershipConsultation = (item) => {
    if (!item) return false;
    return item.is_membership_consultation === true || item.name === 'CONSULTA MEDICA MEMBRESIA';
  };

  const isMembershipRevision = (item) => {
    if (!item) return false;
    return item.is_membership_revision === true;
  };

  const isMembershipBloodPressure = (item) => {
    if (!item) return false;
    return item.is_membership_blood_pressure === true;
  };

  // The membership signup fee (MEMBRESIA INDIVIDUAL/FAMILIAR) rides the ticket
  // at $0 ("Primer mes gratis" — billing starts day 30): never discounted,
  // never IVA'd (matches the membership-payment RPC bookings, which are
  // iva_enabled=false).
  const isMembershipFeeItem = (item) => !!item && item.department === 'membresias';
  // A just-registered member has no server row yet — the pseudo membership
  // carries the signup payload and bypasses server validation.
  const isSignupMembership = !!selectedMembership?._signup;

  const getRevisionType = (item) => item?.revision_type || null;

  // Pulsera Apolo Básico: with an active membership the selected member's
  // FIRST pulsera rides at $0. The redemption is tracked on the member's
  // account (membership_members.pulsera_redeemed_at), so one per member.
  const isMembershipPulsera = (item) => !!item && item.is_membership_pulsera === true;
  const pulseraEligibleMember = (membership, member) =>
    membership?.status === 'active' && member && !member.pulsera_redeemed_at ? member : null;

  // Reprices every pulsera line against a membership/member pair. At most
  // one free pulsera per ticket (the first eligible line wins); the rest
  // return to catalog price.
  const repricePulseraLines = (items, membership, member) => {
    const eligible = !!pulseraEligibleMember(membership, member);
    let freeClaimed = false;
    return items.map((item) => {
      if (!isMembershipPulsera(item)) return item;
      if (eligible && !freeClaimed) {
        freeClaimed = true;
        return { ...item, price: 0, quantity: 1 };
      }
      return { ...item, price: item.originalPrice ?? item.price };
    });
  };

  // Benefit pricing must never survive the benefit itself: when the attached
  // membership/member changes, revision lines (allocated to a specific
  // member) are removed, and — when no active membership remains —
  // blood-pressure and membership-consulta lines return to catalog price.
  // Pulsera lines reprice in both directions against the new pair.
  const repriceCartForMembershipChange = (currentCart, { membership, member }) => {
    const membershipStillActive = membership?.status === 'active';
    let removedRevisions = 0;
    const next = [];
    for (const item of currentCart) {
      if (isMembershipRevision(item)) {
        removedRevisions += 1;
        continue;
      }
      if (!membershipStillActive && (isMembershipBloodPressure(item) || isMembershipConsultation(item))) {
        next.push({ ...item, price: item.originalPrice });
        continue;
      }
      next.push(item);
    }
    return { next: repricePulseraLines(next, membership, member), removedRevisions };
  };

  const handleSelectMembership = (membership) => {
    const membershipChanged = membership?.id !== selectedMembership?.id;
    if (membershipChanged && cart.length > 0) {
      // Reprice against the owner, the member MembershipPosLookup will
      // auto-select (its own effect then finds nothing to change).
      const nextOwner = membership
        ? (membership.membership_members || []).find((m) => m.is_owner) || membership.membership_members?.[0] || null
        : null;
      const { next, removedRevisions } = repriceCartForMembershipChange(cart, {
        membership,
        member: nextOwner,
      });
      setCart(next);
      if (removedRevisions > 0) {
        toast({
          title: 'Revisiones eliminadas del carrito',
          description: 'Las revisiones requieren una membresía activa. Vuelve a agregarlas con la membresía seleccionada.',
        });
      }
    }
    // The selected member belongs to the previous membership's roster; reset
    // it so MembershipPosLookup auto-selects the new membership's owner.
    if (membershipChanged) {
      setSelectedMember(null);
    }
    setSelectedMembership(membership);
  };

  const handleSelectMember = (member) => {
    // Revision lines are member-specific: switching beneficiary drops them.
    // Blood-pressure/consulta pricing is a membership-level benefit and
    // stays while the membership is active. Pulsera pricing IS member-level
    // (one free per member), so it reprices on every beneficiary change.
    const memberChanged = member?.id !== selectedMember?.id;
    if (memberChanged && cart.length > 0) {
      const { next, removedRevisions } = repriceCartForMembershipChange(cart, {
        membership: selectedMembership,
        member,
      });
      setCart(next);
      if (removedRevisions > 0) {
        toast({
          title: 'Revisiones eliminadas del carrito',
          description: 'Las revisiones estaban asignadas a otro miembro. Vuelve a agregarlas para el nuevo beneficiario.',
        });
      }
    }
    setSelectedMember(member);
  };

  const handleClearMembership = () => {
    const wasSignup = !!selectedMembership?._signup;
    if (cart.length > 0) {
      const { next, removedRevisions } = repriceCartForMembershipChange(cart, {
        membership: null,
        member: null,
      });
      // A signup's fee product leaves the ticket along with its benefits.
      setCart(wasSignup ? next.filter((item) => !isMembershipFeeItem(item)) : next);
      if (removedRevisions > 0) {
        toast({
          title: 'Revisiones eliminadas del carrito',
          description: 'Las revisiones requieren una membresía activa.',
        });
      }
    }
    setSelectedMembership(null);
    setSelectedMember(null);
    if (wasSignup) {
      toast({ title: 'Registro de membresía cancelado', description: 'Los beneficios se quitaron del ticket.' });
    }
  };

  const handleMembershipSignupConfirm = ({ planKey, fullName, email, phone, termsAcceptedAt }) => {
    const plan = MEMBERSHIP_SIGNUP_PLANS[planKey];
    if (!plan) return;
    if (selectedMembership) {
      toast({ title: 'Ya hay una membresía aplicada', description: 'Quita la membresía actual antes de registrar una nueva.', variant: 'destructive' });
      return;
    }
    if (cart.some(isMembershipFeeItem)) {
      toast({ title: 'El ticket ya incluye una membresía', variant: 'destructive' });
      return;
    }
    const product = membershipPlanProducts.find((p) => p.name === plan.productName)
      || inventory.find((p) => p.department === 'membresias' && p.name === plan.productName);
    if (!product) {
      toast({ title: 'Producto de membresía no encontrado', description: 'Recarga el POS para regenerar los productos de membresía.', variant: 'destructive' });
      return;
    }
    setSelectedMembership({
      id: null,
      plan_id: 'NUEVA',
      plan_type: planKey,
      status: 'active',
      discount_percent: 10,
      visits_remaining: plan.visits,
      visits_limit: plan.visits,
      customers: { full_name: fullName, email, phone },
      membership_members: [{ id: null, sub_id: 'NUEVA-1', name: fullName, is_owner: true }],
      _signup: { planKey, fullName, email, phone, termsAcceptedAt },
    });
    setSelectedMember({ id: null, sub_id: 'NUEVA-1', name: fullName, is_owner: true });
    // Benefit pricing applies immediately: consultas ride free against the
    // fresh visit balance and regular items get the member % at totals level.
    // The fee rides at $0 ("Primer mes gratis" — billing starts day 30);
    // originalPrice keeps the catalog monthly price for reference.
    setCart([...cart, { ...product, quantity: 1, originalPrice: product.price, price: 0, overrideBy: null, revisionIds: [] }]);
    setMembershipSignupOpen(false);
    toast({ title: 'Membresía en el ticket', description: `${plan.name} de ${fullName} — primer mes gratis, cobros desde el día 30.` });
  };

  const findPendingRevisionForMember = (item, memberId) => {
    if (!memberId || !isMembershipRevision(item)) return null;
    const type = getRevisionType(item);
    const usedRevisionIds = new Set(
      cart.flatMap((i) => i.revisionIds || [])
    );
    const available = pendingRevisions.filter(
      (r) => r.member_id === memberId && r.package_type === type && !usedRevisionIds.has(r.revision_id)
    );
    return available.length > 0 ? available[0] : null;
  };

  const addToCart = (medicine, quantity = 1) => {
    // Fee products are never added directly: clicking one opens the
    // "Registrar Miembro" dialog with the matching plan preselected so the
    // titular's data is captured.
    if (isMembershipFeeItem(medicine)) {
      const planKey = Object.values(MEMBERSHIP_SIGNUP_PLANS)
        .find((plan) => plan.productName === medicine.name)?.key || null;
      setMembershipSignupInitialPlan(planKey);
      setMembershipSignupOpen(true);
      return;
    }
    const invItem = inventory.find(i => i.id === medicine.id);
    const service = isServiceItem(invItem);
    if (!service && (!invItem || invItem.quantity <= 0)) {
      toast({ title: 'Sin existencias', description: `${medicine.name} no está disponible.`, variant: 'destructive' });
      return;
    }
    if (!service && isExpired(invItem)) {
      toast({ title: 'Producto caducado', description: `${medicine.name} ha caducado (${fmtDate(invItem.expiration_date)}) y no puede venderse.`, variant: 'destructive' });
      return;
    }

    const membershipActive = selectedMembership?.status === 'active';
    let finalPrice = medicine.price;
    let newRevisionIds = [];

    // Membership blood pressure is always free for active members.
    if (membershipActive && isMembershipBloodPressure(medicine)) {
      finalPrice = 0;
    }

    // Pulsera Apolo Básico: the selected member's first one is a membership
    // benefit ($0); anything else sells at catalog. One free pulsera per
    // member per account — enforced again server-side at checkout.
    if (isMembershipPulsera(medicine)) {
      const eligible = !!pulseraEligibleMember(selectedMembership, selectedMember);
      const freeLineInCart = cart.some((i) => isMembershipPulsera(i) && Number(i.price) === 0);
      if (eligible && !freeLineInCart) {
        finalPrice = 0;
      } else if (eligible && freeLineInCart) {
        toast({
          title: '1 pulsera gratis por miembro',
          description: `La pulsera de ${selectedMember.name} ya está en el ticket. Esta se cobra a precio normal.`,
        });
      } else if (membershipActive && selectedMember?.pulsera_redeemed_at) {
        toast({
          title: 'Beneficio ya usado',
          description: `${selectedMember.name} ya recibió su pulsera gratis. Se cobra precio normal.`,
        });
      }
    }

    // Membership revisions require an eligible member and are discounted to $0.
    if (isMembershipRevision(medicine)) {
      if (!membershipActive || !selectedMember) {
        toast({
          title: 'Membresía requerida',
          description: 'Selecciona una membresía activa y un miembro para aplicar la revisión.',
          variant: 'destructive',
        });
        return;
      }
      for (let i = 0; i < quantity; i++) {
        const revision = findPendingRevisionForMember(medicine, selectedMember.id);
        if (!revision) {
          toast({
            title: 'Revisión no disponible',
            description: `El miembro ${selectedMember.name} no tiene suficientes revisiones ${getRevisionType(medicine) === 'bh_ego' ? 'BH + EGO' : 'QS12e'} pendientes.`,
            variant: 'destructive',
          });
          return;
        }
        newRevisionIds.push(revision.revision_id);
      }
      finalPrice = 0;
    }

    const existingItem = cart.find(item => item.id === medicine.id);
    let itemAdded = false;
    if (existingItem) {
      // The free membership pulsera is one per member — never past qty 1.
      if (isMembershipPulsera(existingItem) && Number(existingItem.price) === 0) {
        toast({
          title: '1 pulsera gratis por miembro',
          description: `${selectedMember?.name || 'Este miembro'} ya tiene su pulsera gratis en el ticket.`,
        });
        return;
      }
      const newQuantity = existingItem.quantity + quantity;
      if (service || newQuantity <= invItem.quantity) {
        setCart(cart.map(item => item.id === medicine.id ? {
          ...item,
          quantity: newQuantity,
          price: isMembershipRevision(item) ? 0 : item.price,
          revisionIds: [...(item.revisionIds || []), ...newRevisionIds],
        } : item));
        itemAdded = true;
      } else {
        toast({ title: 'Stock insuficiente', variant: 'destructive' });
      }
    } else {
      if (service || quantity <= invItem.quantity) {
        setCart([...cart, {
          ...medicine,
          quantity,
          originalPrice: medicine.price,
          price: finalPrice,
          overrideBy: null,
          revisionIds: newRevisionIds,
        }]);
        itemAdded = true;
      } else {
        toast({ title: 'Stock insuficiente', variant: 'destructive' });
      }
    }
    if (itemAdded) {
      setSearchResults([]); setSearchTerm(''); setIsSearching(false);
      setDisplayItems(inventory.filter(item => isSellable(item)).sort((a, b) => (b.sales || 0) - (a.sales || 0)).slice(0, 10));
      toast({ title: 'Artículo agregado', description: `${medicine.name} agregado al carrito.` });
    }
  };

  const updateQuantity = (id, delta) => {
    setCart(currentCart => {
      let blocked = false;
      const updated = currentCart.map(item => {
        if (item.id !== id) return item;
        // Servicios RNP: one operation per line, quantity fixed at 1.
        if (isRnpCartLine(item)) return item;
        // The membership fee quantity is fixed at 1 (one signup per ticket);
        // removing the line goes through removeFromCart, which cancels the signup.
        if (isMembershipFeeItem(item)) return item;
        const newQuantity = item.quantity + delta;
        // The free membership pulsera stays at qty 1 (one per member).
        if (delta > 0 && isMembershipPulsera(item) && Number(item.price) === 0) {
          toast({
            title: '1 pulsera gratis por miembro',
            description: 'Las unidades extra de la pulsera se cobran a precio normal.',
          });
          return item;
        }
        const inventoryItem = inventory.find(inv => inv.id === id);
        if (newQuantity <= 0) return { ...item, quantity: newQuantity };
        if (!isServiceItem(inventoryItem) && newQuantity > inventoryItem.quantity) {
          blocked = true;
          return item;
        }

        if (isMembershipRevision(item)) {
          if (delta > 0) {
            const revision = findPendingRevisionForMember(item, selectedMember?.id);
            if (!revision) {
              blocked = true;
              toast({
                title: 'Revisión no disponible',
                description: 'No hay más revisiones pendientes para este miembro.',
                variant: 'destructive',
              });
              return item;
            }
            return {
              ...item,
              quantity: newQuantity,
              revisionIds: [...(item.revisionIds || []), revision.revision_id],
            };
          }
          // delta < 0: release the last consumed revision
          const currentIds = item.revisionIds || [];
          return {
            ...item,
            quantity: newQuantity,
            revisionIds: currentIds.slice(0, -1),
          };
        }

        return { ...item, quantity: newQuantity };
      }).filter(item => item.quantity > 0);

      if (blocked && delta > 0) {
        toast({ title: 'Stock insuficiente', variant: 'destructive' });
      }
      return updated;
    });
  };

  const removeFromCart = (id) => {
    const removedItem = cart.find((item) => item.id === id);
    // Servicios RNP: the service line and its Comisión line leave together.
    if (isRnpCartLine(removedItem)) {
      const opId = removedItem.rnp?.opId || removedItem.rnpFeeFor;
      setCart(cart.filter((item) => (item.rnp?.opId || item.rnpFeeFor) !== opId));
      return;
    }
    const filtered = cart.filter((item) => item.id !== id);
    // Removing the signup fee cancels the whole signup: the pseudo membership
    // leaves with it and the remaining lines lose member pricing.
    if (isMembershipFeeItem(removedItem) && isSignupMembership) {
      const { next } = repriceCartForMembershipChange(filtered, { membership: null, member: null });
      setCart(next);
      setSelectedMembership(null);
      setSelectedMember(null);
      toast({ title: 'Registro de membresía cancelado', description: 'Los beneficios se quitaron del ticket.' });
    } else {
      // If the free pulsera line left the ticket, another pulsera line
      // inherits the benefit (still one per member).
      setCart(repricePulseraLines(filtered, selectedMembership, selectedMember));
    }
    setRxNumbers(prev => { const n = { ...prev }; delete n[id]; return n; });
  };

  const handleSearch = (e, updateGrid = false, rawTerm) => {
    e?.preventDefault();
    // Use the freshly-typed value when provided (onChange passes it) —
    // reading `searchTerm` state here would lag one keystroke behind,
    // which breaks rapid barcode-scanner input.
    const term = (rawTerm ?? searchTerm).trim();
    const lowerSearchTerm = term.toLowerCase();
    const searchWords = lowerSearchTerm.split(/\s+/).filter(Boolean);
    const matchesItem = (item) => {
      const barcode = String(item.barcode || '').trim();
      if (barcode === term) return true;
      const haystack = [
        item.name,
        item.use,
        item.department,
      ].filter(Boolean).map((s) => String(s).toLowerCase());
      // Every search word must appear in at least one field (name/use/department).
      // This makes queries like "cuidad de piel" match "CUIDADO DE LA PIEL".
      return searchWords.every((word) => haystack.some((field) => field.includes(word)));
    };
    // Sellable matches are clickable; out-of-stock/expired matches are still
    // shown (disabled, with the reason) so a scanned product is always found.
    const results = inventory.filter(item => matchesItem(item) && isSellable(item));
    const unavailable = term ? inventory.filter(item => matchesItem(item) && !isSellable(item)) : [];

    // Barcode scanner auto-add: if exact barcode match and only 1 result, add to cart immediately
    if (term && results.length === 1 && String(results[0].barcode || '').trim() === term) {
      addToCart(results[0]);
      setSearchTerm('');
      setSearchResults([]);
      // Play beep sound for barcode scan success
      const audio = new Audio('data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdJivrJBhNjVgodDbq2EcBj+a2/LDciUFLIHO8tiJNwgZaLvt559NEAxQp+PwtmMcBjiR1/LMeSwFJHfH8N2QQAoUXrTp66hVFApGn+DyvmwhBSuBzvLZiTYIG2m98OScTgwOUarm7blmFgU7k9n1unEiBC13yO/eizEIHWq+8+OWT');
      audio.play().catch(() => {});
      return;
    }

    if (updateGrid) {
      setDisplayItems(results); setIsSearching(true); setSearchResults([]);
    } else {
      if (!term) { setSearchResults([]); return; }
      setSearchResults([
        ...results.map(item => ({ ...item, _unavailable: false })),
        ...unavailable.map(item => ({ ...item, _unavailable: true })),
      ]);
    }
  };

  useEffect(() => { setActiveResult(-1); }, [searchResults]);

  // Header menus: after a menu closes without opening a dialog, give the
  // keyboard (and the barcode scanner) back to the search field.
  const refocusSearchAfterMenu = (e) => {
    e.preventDefault();
    setTimeout(() => {
      const a = document.activeElement;
      if (!a || a === document.body) searchInputRef.current?.focus();
    }, 0);
  };

  const handleSearchKeyDown = (e) => {
    if (searchResults.length === 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = searchResults.length;
      setActiveResult((i) => {
        let next = e.key === 'ArrowDown' ? (i + 1) % n : (i <= 0 ? n - 1 : i - 1);
        resultsListRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
        return next;
      });
    } else if (e.key === 'Enter' && activeResult >= 0) {
      e.preventDefault();
      const item = searchResults[activeResult];
      if (item && !item._unavailable) addToCart(item);
    } else if (e.key === 'Escape') {
      setSearchResults([]);
    }
  };

  useEffect(() => {
    if (!searchTerm) {
      setIsSearching(false);
      setDisplayItems(inventory.filter(item => item.quantity > 0).sort((a, b) => (b.sales || 0) - (a.sales || 0)).slice(0, 10));
    }
  }, [searchTerm, inventory]);

  const applyDiscount = async () => {
    try {
      const foundDiscount = await findDiscount(discountCode);
      // Restricted codes: CODY (test sales) only works for users with the
      // admin role; a profile-restricted code only for its owner. The server
      // refuses the sale too (trigger on sales) and records who used it.
      if (foundDiscount?.restricted_to_role && foundDiscount.restricted_to_role !== user?.role) {
        logAudit({
          action: AUDIT_ACTIONS.DISCOUNT_APPLIED,
          user,
          details: `Código ${foundDiscount.code} RECHAZADO: solo administradores (intento de ${user?.name || '—'}, rol ${user?.role || '—'})`,
        });
        toast({ title: 'Código no autorizado', description: 'Este código solo lo pueden usar administradores.', variant: 'destructive' });
        setDiscount(null);
        return;
      }
      if (foundDiscount?.restricted_to_profile_id && foundDiscount.restricted_to_profile_id !== user?.id) {
        logAudit({
          action: AUDIT_ACTIONS.DISCOUNT_APPLIED,
          user,
          details: `Código personal ${foundDiscount.code} RECHAZADO: no pertenece a este usuario`,
        });
        toast({ title: 'Código no autorizado', description: 'Este código es personal y no se puede usar con tu cuenta.', variant: 'destructive' });
        setDiscount(null);
        return;
      }
      if (foundDiscount) {
        setDiscount(foundDiscount);
        logAudit({
          action: AUDIT_ACTIONS.DISCOUNT_APPLIED,
          user,
          details: `Código ${foundDiscount.code} (${foundDiscount.type === 'cost_plus' ? `costo +${foundDiscount.value}%` : `${foundDiscount.value}%`}) | Subtotal del carrito: ${formatMXN(subtotal)}`,
        });
        toast({
          title: '¡Descuento aplicado!',
          description: foundDiscount.type === 'cost_plus'
            ? `Precio de costo + ${foundDiscount.value}% aplicado`
            : `${foundDiscount.value}% de descuento aplicado`
        });
      } else {
        toast({ title: 'Código inválido', variant: 'destructive' });
        setDiscount(null);
      }
    } catch {
      toast({ title: 'Código inválido', variant: 'destructive' });
      setDiscount(null);
    }
  };

  const handlePriceChange = (id, newPriceStr) => {
    // The membership fee price is the plan price — fixed, no manual overrides.
    if (isMembershipFeeItem(cart.find((item) => item.id === id))) return;
    // Servicios RNP: amount and comisión are fixed (the amount is what RNP charges).
    if (isRnpCartLine(cart.find((item) => item.id === id))) return;
    const newPrice = parseFloat(newPriceStr);
    if (isNaN(newPrice)) return;
    setCart(cart.map(item => item.id === id ? { ...item, price: newPrice } : item));
  };

  const handlePriceBlur = (id) => {
    const item = cart.find(item => item.id === id);
    if (!item || isMembershipFeeItem(item) || isRnpCartLine(item)) return;
    if (item.price === item.originalPrice) return;
    const discountPercentage = ((item.originalPrice - item.price) / item.originalPrice) * 100;
    // Cualquier aumento de precio requiere PIN de administrador (riesgo de
    // cobro de más / fraude), igual que un descuento >10% o precio negativo.
    if (item.price > item.originalPrice || discountPercentage > 10 || item.price < 0) {
      setOverrideData({ itemId: id, itemName: item.name, originalPrice: item.originalPrice, newPrice: item.price });
      setIsAdminPinOpen(true);
      setCart(cart.map(i => i.id === id ? { ...i, price: i.originalPrice } : i));
      toast({ title: 'Se requiere aprobación del administrador', description: 'Este cambio de precio requiere autorización del administrador.' });
    } else {
      // Descuento ≤10%: se auto-aprueba pero queda en la bitácora (R2-25).
      setCart(cart.map(i => i.id === id ? { ...i, overrideBy: 'auto-approved' } : i));
      logAudit({
        action: AUDIT_ACTIONS.PRICE_OVERRIDE,
        user,
        details: `${item.name}: ${formatMXN(item.originalPrice)} → ${formatMXN(item.price)} — auto-aprobado (≤10%)`,
      });
    }
  };

  const verifyPinAndOverride = async () => {
    const adminUser = await verifyAdminPin(adminPin);
    if (adminUser) {
      setCart(cart.map(item => item.id === overrideData.itemId ? { ...item, price: overrideData.newPrice, overrideBy: adminUser.full_name } : item));
      logAudit({
        action: AUDIT_ACTIONS.PRICE_OVERRIDE,
        user,
        details: `${overrideData.itemName}: ${formatMXN(overrideData.originalPrice)} → ${formatMXN(overrideData.newPrice)} — autorizado por ${adminUser.full_name}`,
      });
      setIsAdminPinOpen(false); setAdminPin(''); setOverrideData(null);
      toast({ title: '¡Precio modificado!' });
    } else {
      toast({ title: 'PIN inválido', variant: 'destructive' });
    }
  };

  const handleCheckoutClick = () => {
    // This is called from the checkout screen to finalize the sale
    completeSale(null, prescriptionData);
  };

  const proceedToCheckout = () => {
    // Always go straight to checkout; receta info is captured there.
    setView('checkout');
  };

  const handlePrescriptionConfirm = async (prescription) => {
    setPrescriptionData(prescription);
    // Also update Rx numbers from the prescription form
    if (prescription.rx_item_numbers) {
      setRxNumbers(prev => ({ ...prev, ...prescription.rx_item_numbers }));
    }
    setPrescriptionModalOpen(false);

    // Auto-register the patient as a customer when contact info was captured
    if ((prescription.patient_phone || prescription.patient_email) && !selectedCustomer) {
      try {
        const existing = await searchCustomersPos(prescription.patient_phone || prescription.patient_email);
        const duplicate = existing.find(c =>
          (prescription.patient_phone && c.phone === prescription.patient_phone) ||
          (prescription.patient_email && c.email === prescription.patient_email)
        );
        if (duplicate) {
          selectCustomer(duplicate);
          toast({ title: 'Cliente existente seleccionado', description: duplicate.full_name });
        } else {
          const created = await createCustomerPos({
            full_name: prescription.patient_name,
            phone: prescription.patient_phone || null,
            email: prescription.patient_email || null,
            curp: prescription.patient_curp || null,
          });
          selectCustomer(created);
          toast({ title: 'Cliente guardado', description: created.full_name });
        }
      } catch (custErr) {
        console.error('Auto-create customer failed:', custErr);
        toast({
          title: 'No se pudo registrar al cliente',
          description: 'La receta se guardó; registra al cliente manualmente si es necesario.',
          variant: 'destructive',
        });
      }
    }
  };

  const handlePatientConfirm = (patient) => {
    setPatientModalOpen(false);
    setPendingCheckout(false);
    completeSale(patient, prescriptionData);
  };

  // Receta foliada (controlled substances grupo II/III): folio + médico + cédula
  // are required at checkout whenever the cart holds a controlled item.
  const openControlledModal = () => {
    setControlledForm({
      folio: controlledData?.folio || '',
      doctor_name: controlledData?.doctor_name || '',
      doctor_cedula: controlledData?.doctor_cedula || '',
    });
    setControlledModalOpen(true);
  };

  const handleControlledConfirm = () => {
    const folio = controlledForm.folio.trim();
    const doctorName = controlledForm.doctor_name.trim();
    const cedula = controlledForm.doctor_cedula.trim();
    if (!folio) {
      toast({ title: 'Folio requerido', description: 'Ingresa el folio de la receta foliada', variant: 'destructive' });
      return;
    }
    if (!doctorName) {
      toast({ title: 'Médico requerido', description: 'Ingresa el nombre del médico', variant: 'destructive' });
      return;
    }
    if (!/^\d{6,8}$/.test(cedula)) {
      toast({ title: 'Cédula inválida', description: 'La cédula profesional debe tener 6 a 8 dígitos', variant: 'destructive' });
      return;
    }
    setControlledData({ folio, doctor_name: doctorName, doctor_cedula: cedula });
    setControlledModalOpen(false);
  };

  const handleCustomerSearch = async (query) => {
    setCustomerSearchQuery(query);
    if (!query.trim()) {
      setCustomerSearchResults([]);
      return;
    }
    try {
      const results = await searchCustomersPos(query);
      setCustomerSearchResults(results);
    } catch {
      setCustomerSearchResults([]);
    }
  };

  const selectCustomer = (customer) => {
    setSelectedCustomer(customer);
    setShowCustomerSearch(false);
    setCustomerSearchQuery('');
    setCustomerSearchResults([]);
  };

  const clearCustomer = () => {
    setSelectedCustomer(null);
    setShowCreateCustomer(false);
  };

  const handleCreateCustomer = async () => {
    if (!newCustomer.full_name.trim()) {
      toast({ title: 'Nombre requerido', description: 'Ingresa el nombre del cliente', variant: 'destructive' });
      return;
    }
    setCreatingCustomer(true);
    try {
      // Check for duplicates by phone, email, or CURP
      if (newCustomer.phone || newCustomer.email || newCustomer.curp) {
        const existing = await searchCustomersPos(
          newCustomer.phone || newCustomer.email || newCustomer.curp
        );
        const duplicate = existing.find(c =>
          (newCustomer.phone && c.phone === newCustomer.phone) ||
          (newCustomer.email && c.email === newCustomer.email) ||
          (newCustomer.curp && c.curp === newCustomer.curp)
        );
        if (duplicate) {
          toast({
            title: 'Cliente ya existe',
            description: `${duplicate.full_name} ya está registrado. Se seleccionó automáticamente.`,
          });
          selectCustomer(duplicate);
          setShowCreateCustomer(false);
          setNewCustomer({ full_name: '', phone: '', email: '', curp: '' });
          setCreatingCustomer(false);
          return;
        }
      }
      const created = await createCustomerPos({
        full_name: newCustomer.full_name.trim(),
        phone: newCustomer.phone.trim() || null,
        email: newCustomer.email.trim() || null,
        curp: newCustomer.curp.trim() || null,
      });
      toast({ title: 'Cliente guardado', description: created.full_name });
      selectCustomer(created);
      setShowCreateCustomer(false);
      setNewCustomer({ full_name: '', phone: '', email: '', curp: '' });
    } catch (err) {
      toast({ title: 'Error al guardar cliente', description: err.message, variant: 'destructive' });
    } finally {
      setCreatingCustomer(false);
    }
  };

  // Ticket data for an RNP cart line (service or comisión).
  const rnpTicketInfo = (item, outcomes) => {
    if (!item || !isRnpCartLine(item)) return null;
    if (item.rnpFeeFor) return { fee: true };
    const o = outcomes.find((x) => x.line.id === item.id);
    return {
      tag: item.rnp.tag,
      phone: item.rnp.refLabel ? item.rnp.phone : formatPhone(item.rnp.phone),
      refLabel: item.rnp.refLabel || null,
      status: o?.result?.status || 'pendiente',
      autorizacion: o?.result?.autorizacion || null,
      venta: o?.result?.venta || null,
      codigo: o?.result?.codigo || null,
    };
  };

  // Servicios RNP: lines come from ServiciosModal (service + comisión).
  // Membership signups are charged on their own ticket (Stripe card flow).
  const addRnpLines = (lines) => {
    if (cart.some((i) => i?.department === 'membresias')) {
      toast({ title: 'Ticket con membresía', description: 'Cobra la membresía en un ticket aparte antes de agregar servicios.', variant: 'destructive' });
      return;
    }
    setCart((prev) => [...prev, ...lines]);
    toast({ title: 'Servicio agregado', description: lines[0]?.name });
  };

  const completeSale = async (patient, prescription) => {
    if (completingSaleRef.current || isCompletingSale) return;
    completingSaleRef.current = true;
    setIsCompletingSale(true);
    try {
      // Servicios RNP: cash or card only, single payment, no membership signup.
      if (cartHasRnp(cart)) {
        if (isSplitPayment || !RNP_ALLOWED_PAYMENT_METHODS.includes(paymentMethod)) {
          toast({ title: 'Forma de pago no permitida', description: 'Los tickets con servicios se cobran solo en efectivo o tarjeta (un solo pago).', variant: 'destructive' });
          return;
        }
        if (cart.some((i) => i?.department === 'membresias')) {
          toast({ title: 'Ticket con membresía', description: 'Cobra la membresía en un ticket aparte.', variant: 'destructive' });
          return;
        }
      }

      // Build payments array
      let payments = [];

      if (isSplitPayment) {
        // Use split payments
        if (splitPayments.length === 0) {
          toast({ title: 'Error', description: 'Agrega al menos un pago', variant: 'destructive' });
          return;
        }
        const totalPaid = splitPayments.reduce((sum, p) => sum + p.amount, 0);
        if (Math.abs(totalPaid - finalTotal) > 0.01) {
          toast({ title: 'Error', description: `El total de pagos (${formatMXN(totalPaid)}) no coincide con el total (${formatMXN(finalTotal)})`, variant: 'destructive' });
          return;
        }
        payments = splitPayments;
      } else {
        // Single payment - build from current state
        let reference = '';
        let bankAccountId = null;

        if (paymentMethod === 'transferencia') {
          if (!transferenciaReference.trim()) {
            toast({ title: 'Referencia requerida', description: 'Ingresa el número de referencia de la transferencia', variant: 'destructive' });
            return;
          }
          reference = transferenciaReference;
          bankAccountId = selectedBankAccount?.id;
        } else if (paymentMethod === 'card') {
          // Membership tickets (signup fee in the cart) are charged with
          // Stripe below; the confirmed PaymentIntent id becomes the
          // reference. Everything else keeps the external-terminal flow:
          // typed approval number. (Split card payments validate in
          // addSplitPayment.)
          if (!cart.some((i) => i?.department === 'membresias') && !cardReference.trim()) {
            toast({ title: 'Aprobación requerida', description: 'Ingresa el número de aprobación', variant: 'destructive' });
            return;
          }
          reference = cardReference;
        }

        if (paymentMethod === 'cash') {
          if (finalTotal > parseFloat(amountGiven || 0)) {
            toast({ title: 'Fondos insuficientes', description: 'El efectivo entregado es menor al total', variant: 'destructive' });
            return;
          }
        }

        payments = [{
          payment_method: paymentMethod,
          amount: finalTotal,
          reference_number: reference || null,
          bank_account_id: bankAccountId,
        }];
      }

      if (cart.some(item => item.requires_prescription) && !prescriptionData) {
        toast({ title: 'Información de receta requerida', description: 'Completa la información de receta antes de finalizar la venta', variant: 'destructive' });
        return;
      }

      const missingRx = cart.filter(item => item.requires_prescription && !rxNumbers[item.id]?.trim());
      if (missingRx.length > 0) {
        toast({ title: 'Número de receta requerido', description: `Ingresa Rx # para: ${missingRx.map(i => i.name).join(', ')}`, variant: 'destructive' });
        return;
      }

      if (cart.some(item => item.controlled_group) &&
        (!controlledData?.folio?.trim() || !controlledData?.doctor_name?.trim() || !/^\d{6,8}$/.test(controlledData?.doctor_cedula || ''))) {
        toast({ title: 'Receta foliada requerida', description: 'Completa los datos de la receta foliada (controlados) antes de finalizar la venta', variant: 'destructive' });
        return;
      }

      // Revalidate cart items for expiry and stock before finalizing
      // (services have no stock/expiry to validate)
      const expiredCartItems = cart.map(item => inventory.find(i => i.id === item.id)).filter((invItem, idx) => invItem && !isServiceItem(invItem) && isExpired(invItem));
      if (expiredCartItems.length > 0) {
        toast({ title: 'Productos caducados en carrito', description: `Retira del carrito: ${expiredCartItems.map(i => i.name).join(', ')}`, variant: 'destructive' });
        return;
      }
      const outOfStockItems = cart.filter(item => {
        if (isRnpCartLine(item)) return false; // services RNP: no stock
        const invItem = inventory.find(i => i.id === item.id);
        if (isServiceItem(invItem)) return false;
        return !invItem || item.quantity > invItem.quantity;
      });
      if (outOfStockItems.length > 0) {
        toast({ title: 'Stock insuficiente', description: `Cantidad no disponible para: ${outOfStockItems.map(i => i.name).join(', ')}`, variant: 'destructive' });
        return;
      }

      // ── Server-authoritative membership validation ─────────────
      // Membership carts must not proceed unvalidated (owner requirement):
      // any RPC/network failure aborts the sale. Non-membership sales skip
      // this entirely.
      let membershipLineById = new Map();
      let serverRevisionIds = [];
      // Signup pseudo memberships have no server row yet: the local fallback
      // below computes the consulta free/50% split from the plan's full visit
      // count, and pos_register_membership deducts the visits after the sale.
      if (isMembershipActive && !isSignupMembership) {
        let validation;
        try {
          validation = await validateMembershipCheckout(
            selectedMembership.id,
            selectedMember?.id || null,
            cart.filter((item) => !isRnpCartLine(item)).map((item) => ({ inventory_id: item.id, qty: item.quantity }))
          );
        } catch (validationErr) {
          console.error('validate_membership_checkout failed:', validationErr);
          toast({
            title: 'No se pudo validar la membresía',
            description: 'El servidor no pudo verificar los beneficios de la membresía. Por seguridad la venta no se procesó — intenta de nuevo.',
            variant: 'destructive',
          });
          return;
        }

        if (!validation?.valid) {
          const reason = validation?.reason;
          toast({
            title: 'Membresía no válida para esta venta',
            description:
              reason === 'membership_not_active'
                ? `La membresía ya no está activa${validation?.membership_status ? ` (estado: ${validation.membership_status})` : ''}.`
                : reason === 'membership_not_found'
                  ? 'La membresía ya no existe en el servidor.'
                  : 'El servidor rechazó la validación de la membresía.',
            variant: 'destructive',
          });
          return;
        }

        const invalidLines = (validation.items || []).filter((line) => line.error);
        if (invalidLines.length > 0) {
          const line = invalidLines[0];
          toast({
            title: 'Beneficio no disponible',
            description:
              line.error === 'no_revision_available'
                ? `${line.name || 'La revisión'}: este miembro no tiene suficientes revisiones disponibles (disponibles: ${line.available ?? 0}). Ajusta el carrito.`
                : `${line.name || 'Un artículo'} no pudo validarse (${line.error}). Ajusta el carrito.`,
            variant: 'destructive',
          });
          return;
        }

        membershipLineById = new Map((validation.items || []).map((line) => [line.inventory_id, line]));
        serverRevisionIds = (validation.items || [])
          .filter((line) => Array.isArray(line.revision_ids))
          .flatMap((line) => line.revision_ids);

        // Reconcile non-consulta lines with server-authoritative prices.
        // (Consulta member pricing is applied at sale-item level below from
        // the same validation response.)
        const correctedNames = [];
        const reconciledCart = cart.map((item) => {
          const line = membershipLineById.get(item.id);
          if (!line || line.kind === 'membership_consultation') return item;
          const nextItem = Array.isArray(line.revision_ids) ? { ...item, revisionIds: line.revision_ids } : { ...item };
          // Admin-PIN price overrides are intentional; the server's catalog
          // price does not know about them, so leave those lines alone.
          if (item.overrideBy) return nextItem;
          const serverPrice = Number(line.unit_price ?? item.price);
          if (Number.isFinite(serverPrice) && Math.abs(serverPrice - item.price) > 0.01) {
            correctedNames.push(item.name);
            nextItem.price = serverPrice;
          }
          return nextItem;
        });

        const serverVisits = validation.visits_remaining;
        const visitsChanged = typeof serverVisits === 'number' && serverVisits !== (selectedMembership.visits_remaining || 0);
        // The server is also authoritative for the discount % (plan change or
        // admin edit since lookup): refresh it and re-confirm like any other
        // totals change. The ?? 10 fallback mirrors the totals block below.
        const serverDiscount = validation.discount_percent;
        const discountChanged = typeof serverDiscount === 'number'
          && serverDiscount !== (selectedMembership.discount_percent ?? 10);

        if (correctedNames.length > 0 || visitsChanged || discountChanged) {
          // Totals changed: update the cart and stop so the cashier can
          // confirm the corrected total before charging.
          setCart(reconciledCart);
          if (visitsChanged || discountChanged) {
            setSelectedMembership((prev) => (prev
              ? {
                  ...prev,
                  ...(visitsChanged ? { visits_remaining: serverVisits } : {}),
                  ...(discountChanged ? { discount_percent: serverDiscount } : {}),
                }
              : prev));
          }
          toast({
            title: 'Precios corregidos por el servidor',
            description: correctedNames.length > 0
              ? `Se ajustó el precio de: ${correctedNames.join(', ')}. Revisa el nuevo total y confirma la venta de nuevo.`
              : visitsChanged
                ? 'El saldo de consultas de la membresía cambió. Revisa el nuevo total y confirma la venta de nuevo.'
                : 'El porcentaje de descuento de la membresía cambió. Revisa el nuevo total y confirma la venta de nuevo.',
          });
          return;
        }
      }

      // ── Stripe card charge (single card payment) ──────────────────
      // Paid tickets: authorize the ticket total, confirm the card
      // client-side (3DS handled by Stripe), capture after the sale is
      // registered, void if the sale fails. $0 tickets (free-first-month
      // membership signup, "Primer mes gratis"): a SetupIntent saves the
      // card instead — nothing is charged, captured, or voided; the
      // subscription bills from day 30. Split card payments keep the
      // external-terminal flow (typed approval number).
      let stripeCharge = null; // { paymentIntentId?, setupIntentId?, stripeCustomerId, paymentMethodId, captured }
      // Stripe only for membership tickets — everything else on card keeps
      // the external-terminal flow (typed approval code, validated above).
      if (paymentMethod === 'card' && !isSplitPayment && cart.some((i) => i?.department === 'membresias')) {
        const stripe = stripeRef.current;
        const cardElement = stripeCardElementRef.current;
        if (!stripe || !cardElement) {
          toast({
            title: 'Formulario de tarjeta no listo',
            description: import.meta.env.VITE_STRIPE_PUBLIC_KEY
              ? 'El formulario de tarjeta aún se está cargando. Espera un momento e intenta de nuevo.'
              : 'Falta configurar la clave pública de Stripe (VITE_STRIPE_PUBLIC_KEY).',
            variant: 'destructive',
          });
          return;
        }
        const isFreeTicket = finalTotal <= 0;
        try {
          if (isFreeTicket) {
            // $0 ticket (primer mes gratis): save the card with a SetupIntent
            // so the subscription can bill from day 30. No charge happens.
            const { data: setupData, error: setupError } = await supabase.functions.invoke('stripe-pos-charge', {
              body: {
                action: 'setup',
                customer_email: selectedCustomer?.email || selectedMembership?._signup?.email || undefined,
                customer_name: selectedCustomer?.full_name || selectedMembership?._signup?.fullName || undefined,
              },
            });
            if (setupError || setupData?.error) {
              throw new Error(setupError?.message || setupData.error);
            }
            const { error: confirmError, setupIntent } = await stripe.confirmCardSetup(setupData.client_secret, {
              payment_method: { card: cardElement },
            });
            if (confirmError || !setupIntent) {
              throw new Error(confirmError?.message || 'No se pudo confirmar la tarjeta.');
            }
            stripeCharge = {
              setupIntentId: setupIntent.id,
              stripeCustomerId: setupData.stripe_customer_id,
              paymentMethodId: typeof setupIntent.payment_method === 'string'
                ? setupIntent.payment_method
                : setupIntent.payment_method?.id,
              captured: false,
            };
            // The SetupIntent id is the payment reference for this $0 card
            // sale (lands in sale_payments.reference_number).
            if (payments[0]) payments[0].reference_number = stripeCharge.setupIntentId;
            setCardReference(stripeCharge.setupIntentId);
          } else {
            const { data: authData, error: authError } = await supabase.functions.invoke('stripe-pos-charge', {
              body: {
                action: 'authorize',
                amount_mxn: finalTotal,
                customer_email: selectedCustomer?.email || selectedMembership?._signup?.email || undefined,
                customer_name: selectedCustomer?.full_name || selectedMembership?._signup?.fullName || undefined,
                has_membership_signup: isSignupMembership,
              },
            });
            if (authError || authData?.error) {
              throw new Error(authError?.message || authData.error);
            }
            const { error: confirmError, paymentIntent } = await stripe.confirmCardPayment(authData.client_secret, {
              payment_method: { card: cardElement },
            });
            if (confirmError || !paymentIntent) {
              // Release the authorization so the hold does not linger.
              try {
                await supabase.functions.invoke('stripe-pos-charge', {
                  body: { action: 'void', payment_intent_id: authData.payment_intent_id },
                });
              } catch (voidErr) {
                console.warn('Failed to void Stripe authorization after confirm failure:', voidErr);
              }
              throw new Error(confirmError?.message || 'No se pudo confirmar la tarjeta.');
            }
            stripeCharge = {
              paymentIntentId: authData.payment_intent_id,
              stripeCustomerId: authData.stripe_customer_id,
              paymentMethodId: typeof paymentIntent.payment_method === 'string'
                ? paymentIntent.payment_method
                : paymentIntent.payment_method?.id,
              captured: false,
            };
            // The confirmed PaymentIntent id is the payment reference
            // (lands in sale_payments.reference_number).
            if (payments[0]) payments[0].reference_number = stripeCharge.paymentIntentId;
            setCardReference(stripeCharge.paymentIntentId);
          }
        } catch (stripeErr) {
          console.error('Stripe card charge failed:', stripeErr);
          toast({
            title: isFreeTicket ? 'No se pudo registrar la tarjeta' : 'Cobro con tarjeta rechazado',
            description: stripeErr.message || 'La tarjeta fue rechazada. No se registró la venta.',
            variant: 'destructive',
          });
          return;
        }
      }

      // ── Servicios RNP ─────────────────────────────────────────
      // Payment is already collected (cash counted / card approval typed).
      // Each service line is sent ONCE, in order. Lines RNP explicitly
      // rejected (or that never left our server) leave the sale and their
      // amount + comisión is returned to the customer; aprobadas and
      // pendientes stay on the sale (pendiente = do NOT resend). The op_id
      // on each line makes a second "Completar venta" replay the stored
      // result instead of sending again.
      const rnpOutcomes = []; // [{ line, feeLine, result }]
      let rnpRefund = 0;
      let saleCart = cart;
      let saleFinalTotal = finalTotal;
      let saleSubtotal = subtotalAfterDiscount;
      if (cartHasRnp(cart)) {
        setRnpSending(true);
        try {
          const rnpEmail = (RNP_SEND_CUSTOMER_EMAIL && selectedCustomer?.email) || RNP_STORE_EMAIL || '';
          for (const line of cart.filter(isRnpServiceLine)) {
            const result = await sendRnpLine(line, { shiftId: activeShift?.id || null, email: rnpEmail });
            const feeLine = cart.find((i) => i.rnpFeeFor === line.rnp.opId) || null;
            // charged = what the customer paid for this service + comisión
            // ($0 with a personal include_rnp code like CODY).
            rnpOutcomes.push({ line, feeLine, result, charged: rnpCharged(line.price) + rnpCharged(feeLine?.price) });
          }
        } finally {
          setRnpSending(false);
        }
        const refundIds = new Set();
        rnpOutcomes.forEach((o) => {
          if (!isRefundableStatus(o.result.status)) return;
          refundIds.add(o.line.id);
          rnpRefund += rnpCharged(o.line.price);
          if (o.feeLine) {
            refundIds.add(o.feeLine.id);
            rnpRefund += rnpCharged(o.feeLine.price);
          }
        });
        rnpRefund = Math.round(rnpRefund * 100) / 100;
        saleCart = cart.filter((i) => !refundIds.has(i.id));
        saleFinalTotal = Math.round((finalTotal - rnpRefund) * 100) / 100;
        saleSubtotal = subtotalAfterDiscount - rnpRefund;
        payments = payments.map((p, idx) => (idx === 0 ? { ...p, amount: saleFinalTotal } : p));
        logAudit({
          action: AUDIT_ACTIONS.SALE_COMPLETE,
          user,
          details: `Servicios RNP: ${rnpOutcomes.map((o) => `${o.line.rnp.category} ${formatMXN(o.line.price)} …${String(o.line.rnp.phone).slice(-4)} → ${o.result.status}${o.result.autorizacion ? ` aut ${o.result.autorizacion}` : ''}`).join(' | ')}${rnpRefund > 0 ? ` | devolver ${formatMXN(rnpRefund)}` : ''}`,
        });

        // Every service was refused and nothing else is on the ticket: no
        // sale to record — return the full amount.
        if (saleCart.length === 0) {
          setRnpOutcome({
            outcomes: rnpOutcomes,
            refund: rnpRefund,
            paymentMethod,
            saleRecorded: false,
          });
          setCart([]); setDiscount(null); setDiscountCode(''); setAmountGiven(''); setChange(0);
          setPaymentMethod('cash'); setView('main'); setCardReference('');
          setSelectedCustomer(null);
          return;
        }
      }

      try {
        const cashPayment = payments?.find(p => p?.payment_method === 'cash');

        let remainingVisits = isMembershipActive ? (selectedMembership?.visits_remaining || 0) : 0;
        let usedVisits = 0;
        const saleItems = saleCart.map((item) => {
          let price = item.price;
          let originalPrice = item.originalPrice;
          // RNP lines covered by a personal include_rnp code are stored at the
          // charged price (original_price keeps the face value), so RNP
          // income reports read what was actually collected.
          if (rnpDiscountPct > 0 && isRnpCartLine(item)) {
            price = rnpCharged(item.price);
            originalPrice = item.price;
          }
          if (isMembershipActive && isMembershipConsultation(item)) {
            // Prefer the server-validated free/paid split so consumption
            // matches the authoritative validation.
            const validated = membershipLineById.get(item.id);
            const freeQty = validated
              ? Math.max(0, Math.min(item.quantity, validated.free_qty || 0))
              : Math.max(0, Math.min(item.quantity, remainingVisits));
            const paidUnitPrice = validated
              ? Number(validated.paid_unit_price ?? item.price * 0.5)
              : item.price * 0.5;
            const paidQty = item.quantity - freeQty;
            remainingVisits -= freeQty;
            usedVisits += freeQty;
            if (freeQty === item.quantity) {
              price = 0;
            } else if (paidQty === item.quantity) {
              price = paidUnitPrice;
            } else {
              price = (paidQty * paidUnitPrice) / item.quantity;
            }
          }
          return {
            inventory_id: isRnpCartLine(item) ? null : item.id,
            name: item.name,
            quantity: item.quantity,
            price,
            original_price: originalPrice,
            override_by: item.overrideBy || null,
            rx_number: rxNumbers[item.id] || null,
            // Only RNP lines carry the key, so regular sales never depend
            // on the rnp_op_id column.
            ...(isRnpCartLine(item) ? { rnp_op_id: item.rnp?.opId || item.rnpFeeFor } : {}),
          };
        });

        const saleRecord = {
          location_id: user.locationId,
          org_id: user.orgId,
          shift_id: activeShift?.id || null,
          salesperson_id: user?.id || null,
          salesperson_name: user?.name || null,
          total: saleFinalTotal,
          // Post-discount, pre-IVA subtotal (same semantics as the
          // membership-payment RPC bookings and total - iva_amount reporting).
          subtotal: saleSubtotal,
          payment_method: isSplitPayment ? (payments[0]?.payment_method || 'cash') : paymentMethod,
          amount_given: cashPayment ? cashPayment.amount : null,
          change_due: cashPayment ? (cashPayment.amount - (cashPayment.amountApplied || cashPayment.amount)) : null,
          discount_code: useMembershipDiscount ? 'MEMBRESIA' : (discount?.code || null),
          discount_value: useMembershipDiscount ? membershipDiscountPercent : (discount?.type === 'fixed' ? null : (discount?.value || null)),
          discount_amount: saleDiscountAmount || null,
          iva_enabled: taxSettings.ivaEnabled,
          iva_rate: taxSettings.ivaRate,
          iva_amount: ivaAmount || null,
          customer_id: selectedCustomer?.id || null,
          patient_name: patient?.name || selectedCustomer?.full_name || null,
          patient_curp: patient?.curp || selectedCustomer?.curp || null,
          timestamp: new Date().toISOString(),
          voided: false,
          is_split_payment: isSplitPayment,
          status: 'completed',
          membership_id: selectedMembership?.id || null,
          membership_visits_used: isMembershipActive ? usedVisits : 0,
        };

        console.log('Creating sale — items:', saleItems.length, '| payments:', payments.length);

        const sale = await createSaleWithPayments(saleRecord, saleItems, payments);

        if (isMembershipActive && !isSignupMembership && usedVisits > 0) {
          try {
            await decrementMembershipVisits(selectedMembership.id, usedVisits);
          } catch (visitErr) {
            console.warn('Failed to decrement membership visits:', visitErr);
            // The sale row above already claims visits were consumed; since
            // the decrement failed, reconcile it so a later void does not
            // refund visits the server never took. Best-effort only.
            try {
              await clearSaleMembershipVisitsUsed(sale.id);
            } catch (clearErr) {
              console.warn('Failed to clear membership_visits_used on sale', sale.id, clearErr);
            }
          }
        }

        // Mark any consumed membership revisions as used — prefer the ids the
        // server validation allocated so consumption and validation match.
        const revisionIdsToMark = serverRevisionIds.length > 0
          ? serverRevisionIds
          : cart.flatMap((item) => item.revisionIds || []);
        for (const revisionId of revisionIdsToMark) {
          try {
            await markMembershipRevisionUsed(revisionId, sale.id);
          } catch (revErr) {
            console.warn('Failed to mark revision as used:', revErr);
          }
        }

        // Pulsera Apolo Básico: stamp the benefit on the member's account so
        // it can only be claimed once. Signup memberships are stamped after
        // pos_register_membership creates the roster (see signupInfo below).
        const freePulseraInTicket = isMembershipActive
          && cart.some((item) => isMembershipPulsera(item) && Number(item.price) === 0);
        if (freePulseraInTicket && !isSignupMembership && selectedMember?.id) {
          try {
            const { error: pulseraErr } = await supabase
              .from('membership_members')
              .update({
                pulsera_redeemed_at: new Date().toISOString(),
                pulsera_redeemed_sale_id: sale.id,
              })
              .eq('id', selectedMember.id)
              .is('pulsera_redeemed_at', null);
            if (pulseraErr) throw pulseraErr;
          } catch (pulseraMarkErr) {
            console.warn('Failed to mark pulsera benefit:', pulseraMarkErr);
            toast({
              title: 'Venta cobrada, pero la entrega no quedó registrada',
              description: `Anota manualmente que ${selectedMember.name} recibió su pulsera (venta ${sale.id.slice(-6)}).`,
              variant: 'destructive',
            });
          }
        }

        console.log('Sale created:', sale.id);

        // POS membership signup: the fee rode this ticket — create/activate
        // the real membership now, link it to the sale, then email the
        // onboarding link (portal account + password setup).
        const signupInfo = isSignupMembership ? selectedMembership?._signup : null;
        let posSignupResult = null;
        if (signupInfo) {
          try {
            const signupResult = await registerMembershipAtPos({
              saleId: sale.id,
              planType: signupInfo.planKey,
              fullName: signupInfo.fullName,
              email: signupInfo.email,
              phone: signupInfo.phone,
              paymentMethod: saleRecord.payment_method,
              visitsUsed: usedVisits,
              termsAcceptedAt: signupInfo.termsAcceptedAt,
            });
            posSignupResult = signupResult;
            toast({ title: 'Membresía registrada', description: `Plan ID: ${signupResult.plan_id}` });
            // Stamp the free pulsera on the brand-new titular's account.
            if (freePulseraInTicket && signupResult?.membership_id) {
              try {
                await supabase
                  .from('membership_members')
                  .update({
                    pulsera_redeemed_at: new Date().toISOString(),
                    pulsera_redeemed_sale_id: sale.id,
                  })
                  .eq('membership_id', signupResult.membership_id)
                  .eq('is_owner', true)
                  .is('pulsera_redeemed_at', null);
              } catch (pulseraSignupErr) {
                console.warn('Failed to mark signup pulsera benefit:', pulseraSignupErr);
              }
            }
            try {
              const tempPassword = `${crypto.randomUUID()}Aa1!`;
              const { data: portalData, error: portalError } = await supabase.functions.invoke('create-portal-account', {
                body: {
                  customer_id: signupResult.customer_id,
                  email: signupInfo.email,
                  password: tempPassword,
                  full_name: signupInfo.fullName,
                },
              });
              if (portalError || portalData?.error) {
                throw new Error(portalError?.message || portalData.error);
              }
              if (portalData?.account_existed) {
                toast({ title: 'El cliente ya tenía cuenta en el portal', description: 'Puede entrar con su correo y contraseña actuales.' });
              } else {
                const { error: resetError } = await supabase.auth.resetPasswordForEmail(signupInfo.email, {
                  redirectTo: `${window.location.origin}/reset-password`,
                });
                if (resetError) throw resetError;
                toast({ title: 'Correo de activación enviado', description: `${signupInfo.email} recibirá un enlace para crear su contraseña.` });
              }
            } catch (portalErr) {
              console.error('Portal onboarding error:', portalErr);
              toast({
                title: 'Membresía activa, pero el correo de activación falló',
                description: 'Crea la cuenta del portal desde la ficha del cliente en Admin.',
                variant: 'destructive',
              });
            }
          } catch (signupErr) {
            console.error('POS membership signup failed:', signupErr);
            toast({
              title: 'Venta cobrada, pero la membresía no se creó',
              description: signupErr.message || 'Registra la membresía manualmente desde Admin y vincúlala al cliente.',
              variant: 'destructive',
            });
          }
        }

        // Stripe: capture the authorization now that the sale is registered
        // ($0 setup-intent tickets have nothing to capture). A capture
        // failure must NOT roll back the sale — flag it for admin.
        if (stripeCharge?.paymentIntentId) {
          try {
            const { data: capData, error: capError } = await supabase.functions.invoke('stripe-pos-charge', {
              body: { action: 'capture', payment_intent_id: stripeCharge.paymentIntentId },
            });
            if (capError || capData?.error) throw new Error(capError?.message || capData.error);
            stripeCharge.captured = true;
          } catch (captureErr) {
            console.error('Stripe capture failed:', captureErr);
            toast({
              title: 'Venta registrada, error al cobrar — revisa Stripe',
              description: `La venta quedó guardada pero el cobro no se capturó (${stripeCharge.paymentIntentId}). Revisa el panel de Stripe.`,
              variant: 'destructive',
            });
          }
        }
        // Card-paid membership signup: create the monthly subscription. The
        // first month is free ("Primer mes gratis"), so billing starts on
        // day 30 (trial_end handled server-side). Works for both flows:
        // payment_method_id comes from the confirmed PaymentIntent (mixed
        // ticket) or the SetupIntent ($0 ticket). Non-fatal — the membership
        // already works like a cash one if this fails.
        if (stripeCharge && posSignupResult?.membership_id && stripeCharge.stripeCustomerId && stripeCharge.paymentMethodId) {
          try {
            const { data: subData, error: subError } = await supabase.functions.invoke('stripe-pos-charge', {
              body: {
                action: 'subscribe',
                membership_id: posSignupResult.membership_id,
                stripe_customer_id: stripeCharge.stripeCustomerId,
                payment_method_id: stripeCharge.paymentMethodId,
                plan_type: signupInfo.planKey,
              },
            });
            if (subError || subData?.error) throw new Error(subError?.message || subData.error);
          } catch (subErr) {
            console.error('Stripe subscribe failed:', subErr);
            toast({
              title: 'Membresía activa, pero el cargo recurrente no quedó configurado',
              description: 'Configura la suscripción de la membresía manualmente desde Admin.',
              variant: 'destructive',
            });
          }
        }

        // Create or link prescription record if prescription data exists
        if (prescription) {
          // Se declara fuera del try para que el catch pueda encolar el
          // reintento (R2-26) con el mismo payload.
          let prescriptionRecord = null;
          try {
            if (prescription.linked_prescription_id) {
              // Link existing doctor prescription to this sale
              await linkPrescriptionToSale(prescription.linked_prescription_id, sale.id);
              logAudit({
                action: AUDIT_ACTIONS.PRESCRIPTION_ADDED,
                user,
                details: `Linked prescription ${prescription.prescription_number} to sale #${sale.id.slice(-6)}`,
              });
            } else {
              // Create new COFEPRIS prescription record
              prescriptionRecord = {
                sale_id: sale.id,
                customer_id: selectedCustomer?.id || null,
                patient_name: prescription.patient_name,
                patient_curp: prescription.patient_curp,
                doctor_name: prescription.doctor_name,
                doctor_license_number: prescription.doctor_license_number,
                doctor_office_address: prescription.doctor_office_address,
                doctor_phone: prescription.doctor_phone,
                prescription_number: prescription.prescription_number,
                prescription_date: prescription.prescription_date,
                receta_retenida: prescription.receta_retenida === true,
              };

              const createdPrescription = await createPrescription(prescriptionRecord);
              console.log('Prescription created:', createdPrescription?.id);

              logAudit({
                action: AUDIT_ACTIONS.PRESCRIPTION_ADDED,
                user,
                details: `Prescription #${prescription.prescription_number} for ${prescription.patient_name} - Dr. ${prescription.doctor_name}`,
              });
            }
          } catch (rxErr) {
            console.error('Failed to create prescription:', rxErr);
            // The DB trigger prescriptions_unique_folio rejects a folio that
            // already exists for the org (errcode 23505) — surface the same
            // friendly message the modal's pre-check uses if it raced.
            const isDuplicateFolio = rxErr?.code === '23505'
              || /folio de receta ya registrado/i.test(rxErr?.message || '');
            // Folio duplicado = error de captura del cajero → NO se encola;
            // cualquier otro fallo se reintenta automáticamente (R2-26).
            if (!isDuplicateFolio && prescriptionRecord) {
              enqueueRxJob({ kind: 'prescription', payload: prescriptionRecord });
            }
            toast({
              title: isDuplicateFolio ? 'Folio duplicado' : 'Advertencia',
              description: isDuplicateFolio
                ? 'Este folio ya fue registrado en otra venta. La venta se completó; corrige el folio de la receta con el administrador.'
                : 'La venta se completó; el registro de receta se reintentará automáticamente',
              variant: 'destructive',
            });
          }
        }

        // Controlled substances (grupo II/III): one row per controlled item in
        // the COFEPRIS foliada register. Non-fatal — the sale already succeeded;
        // a failure gets queued for automatic retry (R2-26).
        const controlledSold = cart.filter(item => item.controlled_group);
        if (controlledSold.length > 0) {
          const controlledRows = controlledSold.map(item => ({
            sale_id: sale.id,
            inventory_id: item.id,
            product_name: item.name,
            controlled_group: item.controlled_group,
            quantity: item.quantity,
            patient_name: prescription?.patient_name || selectedCustomer?.full_name || null,
            prescription_folio: controlledData.folio,
            doctor_name: controlledData.doctor_name,
            doctor_cedula: controlledData.doctor_cedula,
            created_by: user?.id || null,
          }));
          try {
            await createControlledRegisterRows(controlledRows);
          } catch (crErr) {
            console.error('Failed to write controlled_register:', crErr);
            enqueueRxJob({ kind: 'controlled_register', payload: controlledRows });
            toast({
              title: 'Advertencia',
              description: 'La venta se completó; el registro de receta se reintentará automáticamente',
              variant: 'destructive',
            });
          }
        }

        if (discount?.redemptionId && !useMembershipDiscount) {
          coinsLinkRedemptionSale(discount.redemptionId, sale.id)
            .catch((linkErr) => console.warn('Failed to link Monedas redemption to sale:', linkErr));
        }

        if (rnpOutcomes.length > 0) {
          linkRnpOpsToSale(sale.id, rnpOutcomes.map((o) => o.line.rnp.opId))
            .catch((linkErr) => console.warn('Failed to link RNP ops to sale:', linkErr));
        }

        logAudit({ action: AUDIT_ACTIONS.SALE_COMPLETE, user, details: `Sale #${sale.id.slice(-6)} | ${formatMXN(saleFinalTotal)} | ${isSplitPayment ? 'split' : paymentMethod} | ${cart.length} item(s)` });
        // Restricted code (CODY): record which admin used it on this sale
        // (the sale row also stores it in discount_authorized_by).
        if (!useMembershipDiscount && (discount?.restricted_to_role || discount?.restricted_to_profile_id)) {
          logAudit({
            action: AUDIT_ACTIONS.DISCOUNT_APPLIED,
            user,
            details: `Código ${discount.code} usado por ${user?.name || '—'} (${user?.email || user?.id}) en venta #${sale.id.slice(-6)} | Total cobrado ${formatMXN(saleFinalTotal)}`,
          });
        }
        toast({ title: '¡Venta completada!', description: `${formatMXN(saleFinalTotal)} ${isSplitPayment ? '(pago dividido)' : ''}` });

        // Prepare sale data for receipt. Los datos de receta salen del modal
        // de captura — el ticket los imprime aunque el registro en
        // `prescriptions` haya quedado en la cola de reintento (R2-26/R2-27).
        const recetaInfo = prescription ? {
          folio: prescription.prescription_number || null,
          doctor_name: prescription.doctor_name || null,
          doctor_license: prescription.doctor_license_number || null,
        } : null;
        const saleData = {
          ...sale,
          paymentMethod: saleRecord.payment_method,
          payment_method: saleRecord.payment_method,
          customer_name: selectedCustomer?.full_name || null,
          items: saleItems.map((item, idx) => ({
            ...item,
            rnp: rnpTicketInfo(saleCart[idx], rnpOutcomes),
            rxNumber: item.rx_number,
            requiresPrescription: cart.find(c => c.id === item.inventory_id)?.requires_prescription,
            receta: cart.find(c => c.id === item.inventory_id)?.requires_prescription ? recetaInfo : null,
          })),
          payments: payments,
          discount: (discount || useMembershipDiscount) && (saleDiscountAmount !== 0 || rnpDiscountPct > 0)
            ? {
                code: useMembershipDiscount ? 'MEMBRESIA' : (discount?.code || null),
                name: appliedDiscountLabel,
                percent: appliedDiscountPercent,
                amount: saleDiscountAmount,
              }
            : null,
          iva: { rate: taxSettings.ivaRate, amount: ivaAmount },
          pharmacyLocation: user?.pharmacyLocation || user?.locationId,
          amountGiven: cashPayment ? (paymentMethod === 'cash' && !isSplitPayment ? parseFloat(amountGiven) : cashPayment.amount) : null,
          changeDue: cashPayment ? ((paymentMethod === 'cash' && !isSplitPayment ? parseFloat(amountGiven) : cashPayment.amount) - saleFinalTotal) : null,
        };

        // Show receipt modal (tickets with services show the RNP result
        // first; its "Imprimir ticket" opens the receipt)
        setCompletedSale(saleData);
        if (rnpOutcomes.length > 0) {
          setRnpOutcome({
            outcomes: rnpOutcomes,
            refund: rnpRefund,
            paymentMethod,
            saleRecorded: true,
            saleTotal: saleFinalTotal,
            changeDue: saleData.changeDue,
          });
        } else {
          setReceiptOpen(true);
        }

        // Reintenta registros sanitarios pendientes de ventas anteriores
        retryRxQueue();

        // Apply the sold quantities to local inventory state (the DB rows
        // were already decremented inside createSaleWithPayments) instead of
        // refetching the whole catalog. Services don't track stock — same
        // skip as decrementInventory.
        const soldById = new Map();
        cart.forEach(item => {
          if (isServiceItem(item)) return;
          soldById.set(item.id, (soldById.get(item.id) || 0) + item.quantity);
        });
        const updatedInventory = inventory.map(i => {
          const sold = soldById.get(i.id);
          return sold
            ? { ...i, quantity: Math.max(0, (i.quantity || 0) - sold), sales_count: (i.sales_count || 0) + sold }
            : i;
        });
        setInventory(updatedInventory);
        setDisplayItems(
          updatedInventory.filter(i => i.quantity > 0)
            .sort((a, b) => (b.sales_count || 0) - (a.sales_count || 0))
            .slice(0, 10)
        );

        // Reset cart after a delay
        setTimeout(() => {
          setCart([]); setDiscount(null); setDiscountCode(''); setAmountGiven(''); setChange(0);
          setPaymentMethod('cash'); setView('main'); setRxNumbers({}); setPrescriptionData(null);
          setSplitPayments([]); setIsSplitPayment(false);
          setTransferenciaReference(''); setCardReference('');
          setSelectedCustomer(null); setSelectedMembership(null); setSelectedMember(null);
          setControlledData(null); setControlledModalOpen(false);
          searchInputRef.current?.focus();
        }, 500);
      } catch (e) {
        console.error('Sale error:', e);
        // A Stripe authorization exists but the sale failed — release the
        // hold. ($0 SetupIntent tickets have no paymentIntentId: nothing was
        // charged, so nothing needs voiding.)
        if (stripeCharge?.paymentIntentId && !stripeCharge.captured) {
          try {
            await supabase.functions.invoke('stripe-pos-charge', {
              body: { action: 'void', payment_intent_id: stripeCharge.paymentIntentId },
            });
          } catch (voidErr) {
            console.warn('Failed to void Stripe authorization after sale failure:', voidErr);
          }
        }
        toast({ title: 'Error al procesar venta', description: e.message || 'Error desconocido', variant: 'destructive' });
        // Services already went to RNP: show their result so nobody
        // re-sends them (a retry of this ticket replays the stored result).
        if (rnpOutcomes.length > 0) {
          setRnpOutcome({ outcomes: rnpOutcomes, refund: rnpRefund, paymentMethod, saleRecorded: false, saleFailed: true });
        }
      }
    } finally {
      completingSaleRef.current = false;
      setIsCompletingSale(false);
    }
  };

  const openVoidDialog = () => { loadRecentSales(); setIsVoidOpen(true); };

  const handleVoidSale = async () => {
    const adminUser = await verifyAdminPin(voidPin);
    if (!adminUser) { toast({ title: 'PIN inválido', variant: 'destructive' }); return; }
    if (!voidSaleId) { toast({ title: 'Selecciona una venta a anular', variant: 'destructive' }); return; }
    if (!voidReason.trim()) { toast({ title: 'Motivo requerido', description: 'Ingresa el motivo de la anulación', variant: 'destructive' }); return; }

    try {
      await voidSale(voidSaleId, adminUser.full_name || adminUser.name, voidReason.trim());

      const updatedInventory = await getInventory(user.locationId);
      setInventory(updatedInventory);
      setDisplayItems(
        updatedInventory.filter(i => i.quantity > 0)
          .sort((a, b) => (b.sales_count || 0) - (a.sales_count || 0))
          .slice(0, 10)
      );

      toast({ title: 'Sale Voided', description: `Venta #${voidSaleId.slice(-6)} anulada` });
      logAudit({ action: AUDIT_ACTIONS.SALE_VOID, user, details: `Venta #${voidSaleId.slice(-6)} anulada por ${adminUser.full_name || adminUser.name} — Motivo: ${voidReason.trim()}` });
      setIsVoidOpen(false); setVoidSaleId(''); setVoidPin(''); setVoidReason('');
    } catch (e) {
      toast({ title: e.message || 'Error al anular', variant: 'destructive' });
    }
  };

  // Membership-aware totals.
  // Membership consultas are ALWAYS member-priced (free up to the visit
  // balance, then 50%) — that is a benefit, not a discount, so consultas are
  // excluded from the discount base. For the remaining items the membership
  // % and the promo-code % compete on the SAME base and only the larger one
  // applies (no double-dip).
  const isMembershipActive = selectedMembership?.status === 'active';
  const originalSubtotal = cart.reduce((sum, item) => sum + (item.price * item.quantity), 0);
  const consultationItems = isMembershipActive ? cart.filter((item) => isMembershipConsultation(item)) : [];
  // Servicios RNP lines (service amount + comisión) are pass-through: no
  // discount, no IVA on top — they are added back at face value below.
  const regularItems = (isMembershipActive ? cart.filter((item) => !isMembershipConsultation(item) && !isMembershipFeeItem(item)) : cart)
    .filter((item) => !isRnpCartLine(item));
  const rnpSubtotal = rnpLinesTotal(cart);
  const regularSubtotal = regularItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);
  const feeSubtotal = cart.filter(isMembershipFeeItem).reduce((sum, item) => sum + item.price * item.quantity, 0);
  const originalConsultationSubtotal = consultationItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);

  let consultationEffectiveTotal = originalConsultationSubtotal;
  let membershipVisitsUsed = 0;
  if (isMembershipActive && consultationItems.length > 0) {
    let remaining = selectedMembership.visits_remaining || 0;
    consultationEffectiveTotal = 0;
    consultationItems.forEach((item) => {
      const qty = item.quantity;
      const freeQty = Math.max(0, Math.min(qty, remaining));
      const paidQty = qty - freeQty;
      remaining -= freeQty;
      membershipVisitsUsed += freeQty;
      consultationEffectiveTotal += paidQty * (item.price * 0.5); // 50% off remaining visits
    });
  }

  // Cost-plus pricing (employee codes): each item sells at cost * (1 + value/100).
  // Items without a recorded cost keep their regular price.
  const isCostPlus = discount?.type === 'cost_plus';
  const costPlusSubtotal = isCostPlus
    ? cart.reduce((sum, item) => {
        const base = item.cost > 0 ? item.cost * (1 + discount.value / 100) : item.price;
        return sum + base * item.quantity;
      }, 0)
    : 0;

  // Both %-discounts are measured over the same base (regularSubtotal = the
  // whole cart for non-members; everything except member-priced consultas
  // for members). The bigger one wins.
  const membershipDiscountPercent = isMembershipActive ? (selectedMembership.discount_percent ?? 10) : 0;
  const membershipDiscountAmount = isMembershipActive && !isCostPlus
    ? regularSubtotal * (membershipDiscountPercent / 100)
    : 0;
  // type 'fixed' (Monedas wellness-product reward) and `cap` (Monedas %
  // rewards) only exist on Monedas Apolo rewards; promo codes from the
  // discounts table have neither, so their amount is unchanged.
  const codeDiscountRaw = discount && !isCostPlus
    ? (discount.type === 'fixed' ? Math.min(regularSubtotal, Number(discount.value) || 0) : regularSubtotal * (discount.value / 100))
    : 0;
  const codeDiscountAmount = discount?.cap != null ? Math.min(codeDiscountRaw, Number(discount.cap)) : codeDiscountRaw;

  // The membership discount only "wins" when it actually discounts something
  // (> 0). A consulta-only cart has a zero discount base; without this guard
  // 0 >= 0 tags the sale MEMBRESIA with a null discount amount.
  const useMembershipDiscount = isMembershipActive && !isCostPlus && !discount?.redemptionId && membershipDiscountAmount > 0 && membershipDiscountAmount >= codeDiscountAmount;
  const appliedDiscountAmount = useMembershipDiscount ? membershipDiscountAmount : codeDiscountAmount;
  const appliedDiscountLabel = useMembershipDiscount
    ? `Membresía ${membershipDiscountPercent}%`
    : isCostPlus
      ? `${discount.code} (costo +${discount.value}%)`
      : discount?.redemptionId ? `Monedas Apolo: ${discount.title}` : discount?.code || null;
  const appliedDiscountPercent = useMembershipDiscount
    ? membershipDiscountPercent
    : isCostPlus || discount?.type === 'fixed'
      ? null
      : discount?.value || null;

  // Codes flagged include_rnp (only personal codes, e.g. CODY) also cover
  // the Servicios RNP lines + comisiones. Every other code leaves them at
  // face value (rnpDiscountPct = 0 → identical to before).
  const rnpDiscountPct = discount && !isCostPlus && !useMembershipDiscount && discount.include_rnp
    ? Math.min(100, Math.max(0, Number(discount.value) || 0))
    : 0;
  const rnpCharged = (price) => Math.round(Number(price || 0) * (1 - rnpDiscountPct / 100) * 100) / 100;
  const rnpDiscountAmount = Math.round((rnpSubtotal - rnpCharged(rnpSubtotal)) * 100) / 100;

  const subtotal = originalSubtotal;
  const discountAmount = (isCostPlus ? originalSubtotal - costPlusSubtotal : appliedDiscountAmount) + rnpDiscountAmount;
  // Discount stored on the sale: RNP lines are saved at the charged price,
  // so their share is not repeated in sales.discount_amount.
  const saleDiscountAmount = discountAmount - rnpDiscountAmount;
  const subtotalAfterDiscount = (isCostPlus
    ? costPlusSubtotal
    : regularSubtotal - appliedDiscountAmount + consultationEffectiveTotal + feeSubtotal + rnpSubtotal) - rnpDiscountAmount;
  // The signup fee generates no IVA (matches the membership-payment RPC
  // bookings, which are iva_enabled=false) — it rides at $0 anyway
  // ("Primer mes gratis"), but the exclusion stays for legacy priced fees.
  const ivaAmount = calcIVA(subtotalAfterDiscount + rnpDiscountAmount - feeSubtotal - rnpSubtotal, taxSettings);
  const finalTotal = subtotalAfterDiscount + ivaAmount;

  // Hypothetical member savings for the Cobrar upsell note: anything labeled
  // "Consulta" would be free, everything else gets the member 10%.
  // Informational only — real member pricing comes from selectedMembership.
  const isConsultaNamedItem = (item) => /consulta/i.test(item?.name || '');
  const upsellConsultaSavings = cart
    .filter((item) => !isRnpCartLine(item))
    .filter(isConsultaNamedItem)
    .reduce((sum, item) => sum + item.price * item.quantity, 0);
  const upsellOtherSavings = cart
    .filter((item) => !isConsultaNamedItem(item) && !isRnpCartLine(item))
    .reduce((sum, item) => sum + item.price * item.quantity, 0) * 0.1;
  const membershipUpsellSavings = upsellConsultaSavings + upsellOtherSavings;
  // What they'd pay today as a member (savings knock down the pre-IVA base).
  const upsellMemberBase = Math.max(0, subtotalAfterDiscount - membershipUpsellSavings);
  const membershipUpsellTotal = upsellMemberBase + calcIVA(upsellMemberBase, taxSettings);

  // Tickets with Servicios RNP: cash or card only, no split payment.
  const ticketHasRnp = cartHasRnp(cart);
  useEffect(() => {
    if (!ticketHasRnp) return;
    if (isSplitPayment) { setIsSplitPayment(false); setSplitPayments([]); }
    if (!RNP_ALLOWED_PAYMENT_METHODS.includes(paymentMethod)) setPaymentMethod('cash');
  }, [ticketHasRnp, isSplitPayment, paymentMethod]);

  useEffect(() => {
    const given = parseFloat(amountGiven);
    if (!isNaN(given)) { setChange(given - finalTotal); } else { setChange(-finalTotal); }
  }, [amountGiven, finalTotal]);

  if (view === 'checkout') {
    const rxItemsInCart = cart.filter(item => item.requires_prescription);
    const rxInfoMissing = rxItemsInCart.length > 0 &&
      (!prescriptionData || rxItemsInCart.some(item => !rxNumbers[item.id]?.trim()));
    const controlledItemsInCart = cart.filter(item => item.controlled_group);
    const controlledInfoMissing = controlledItemsInCart.length > 0 &&
      (!controlledData?.folio?.trim() || !controlledData?.doctor_name?.trim() || !/^\d{6,8}$/.test(controlledData?.doctor_cedula || ''));
    const isCash = paymentMethod === 'cash';
    const remainingForSplit = finalTotal - splitPayments.reduce((sum, p) => sum + p.amount, 0);
    
    const addSplitPayment = () => {
      let amount = remainingForSplit;
      let reference = '';
      let bankAccountId = null;
      
      if (paymentMethod === 'transferencia') {
        if (!transferenciaReference.trim()) {
          toast({ title: 'Referencia requerida', description: 'Ingresa el número de referencia de la transferencia', variant: 'destructive' });
          return;
        }
        reference = transferenciaReference;
        bankAccountId = selectedBankAccount?.id;
      } else if (paymentMethod === 'card') {
        if (!cardReference.trim()) {
          toast({ title: 'Aprobación requerida', description: 'Ingresa el número de aprobación', variant: 'destructive' });
          return;
        }
        reference = cardReference;
      }
      
      if (paymentMethod === 'cash' && parseFloat(amountGiven) > 0) {
        amount = parseFloat(amountGiven);
      }
      
      if (amount <= 0 || amount > remainingForSplit) {
        toast({ title: 'Monto inválido', description: `El monto debe ser entre $1 y ${formatMXN(remainingForSplit)}`, variant: 'destructive' });
        return;
      }
      
      setSplitPayments([...splitPayments, {
        payment_method: paymentMethod,
        amount,
        reference_number: reference,
        bank_account_id: bankAccountId,
      }]);
      
      setAmountGiven('');
      setTransferenciaReference('');
      setCardReference('');
    };
    
    const removeSplitPayment = (index) => {
      setSplitPayments(splitPayments.filter((_, i) => i !== index));
    };
    
    return (
      <div className="min-h-screen bg-apolo-bg p-4 sm:p-8 pb-28">
        <Helmet><title>Checkout - Pharmacy PoS</title></Helmet>
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="max-w-4xl mx-auto bg-white rounded-xl shadow-2xl p-4 sm:p-8">
          <h1 className="text-3xl sm:text-4xl font-bold text-center mb-6 sm:mb-8 bg-gradient-to-r from-green-600 to-emerald-600 bg-clip-text text-transparent">Cobrar</h1>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold mb-4">Resumen del pedido</h2>
              <div className="space-y-2 mb-4 max-h-60 overflow-y-auto">
                {cart.map(item => (
                  <div key={item.id} className="text-sm sm:text-base">
                    <div className="flex justify-between items-center">
                      <p>{item.name} <span className="text-slate-500">x{item.quantity}</span></p>
                      <p>{formatMXN((item.price * item.quantity))}</p>
                    </div>
                    {isMembershipFeeItem(item) && Number(item.price) === 0 && (
                      <p className="text-xs text-emerald-600">Primer mes gratis — cobros desde el día 30</p>
                    )}
                  </div>
                ))}
              </div>
              <div className="border-t pt-4 space-y-2 text-sm sm:text-base">
                <div className="flex justify-between"><p>Subtotal:</p><p>{formatMXN(subtotal)}</p></div>
                {appliedDiscountLabel && <div className="flex justify-between text-red-600"><p>Descuento ({appliedDiscountLabel}):</p><p>-{formatMXN(discountAmount)}</p></div>}
                {taxSettings.ivaEnabled && <div className="flex justify-between text-slate-500"><p>IVA ({taxSettings.ivaRate}%):</p><p>{formatMXN(ivaAmount)}</p></div>}
                <div className="flex justify-between text-lg sm:text-2xl font-bold">
                  <p>Total:</p>
                  <div className="text-right">
                    <p>{formatMXN(finalTotal)}</p>
                    {isSplitPayment && remainingForSplit > 0 && (
                      <p className="text-sm font-normal text-orange-600">Pendiente: {formatMXN(remainingForSplit)}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Membership upsell note — hypothetical savings, non-members only */}
              {!isMembershipActive && membershipUpsellSavings > 0 && (
                <div className="mt-4 bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-start gap-2">
                  <Award className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-amber-900">
                      Con membresía ahorraría {formatMXN(membershipUpsellSavings)} en esta compra
                    </p>
                    <p className="text-base font-bold text-amber-900 mt-0.5">
                      Su total hoy sería: {formatMXN(membershipUpsellTotal)}
                    </p>
                    <p className="text-xs text-amber-700">
                      {[
                        upsellConsultaSavings > 0 && `Consulta gratis: ${formatMXN(upsellConsultaSavings)}`,
                        upsellOtherSavings > 0 && `10% en el resto: ${formatMXN(upsellOtherSavings)}`,
                      ].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                </div>
              )}

              {/* Customer Selector */}
              <div className="mt-4 bg-slate-50 rounded-lg p-3">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-semibold text-sm">Cliente</h3>
                  {selectedCustomer && (
                    <button onClick={clearCustomer} className="text-xs text-red-600 hover:underline">Quitar</button>
                  )}
                </div>
                {selectedCustomer ? (
                  <div className="text-sm bg-white border rounded-md p-2">
                    <p className="font-medium text-slate-900">{selectedCustomer.full_name}</p>
                    {selectedCustomer.phone && <p className="text-slate-500 text-xs">{selectedCustomer.phone}</p>}
                    {selectedCustomer.curp && <p className="text-slate-500 text-xs font-mono">{selectedCustomer.curp}</p>}
                  </div>
                ) : showCreateCustomer ? (
                  <div className="space-y-2">
                    <div>
                      <Label className="text-xs">Nombre completo *</Label>
                      <Input
                        value={newCustomer.full_name}
                        onChange={(e) => setNewCustomer({ ...newCustomer, full_name: e.target.value })}
                        placeholder="Ej. Juan Pérez"
                        className="text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-xs">Teléfono</Label>
                        <Input
                          value={newCustomer.phone}
                          onChange={(e) => setNewCustomer({ ...newCustomer, phone: e.target.value })}
                          placeholder="5551234567"
                          className="text-sm"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Email</Label>
                        <Input
                          value={newCustomer.email}
                          onChange={(e) => setNewCustomer({ ...newCustomer, email: e.target.value })}
                          placeholder="opcional"
                          className="text-sm"
                        />
                      </div>
                    </div>
                    <div>
                      <Label className="text-xs">CURP</Label>
                      <Input
                        value={newCustomer.curp}
                        onChange={(e) => setNewCustomer({ ...newCustomer, curp: e.target.value.toUpperCase() })}
                        placeholder="opcional"
                        maxLength={18}
                        className="text-sm font-mono"
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        className="flex-1"
                        onClick={handleCreateCustomer}
                        disabled={creatingCustomer}
                      >
                        {creatingCustomer ? 'Guardando...' : 'Guardar cliente'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => { setShowCreateCustomer(false); setNewCustomer({ full_name: '', phone: '', email: '', curp: '' }); }}
                      >
                        Cancelar
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="relative">
                    <Input
                      placeholder="Buscar cliente..."
                      value={customerSearchQuery}
                      onChange={(e) => handleCustomerSearch(e.target.value)}
                      onFocus={() => setShowCustomerSearch(true)}
                      className="text-sm"
                    />
                    {showCustomerSearch && customerSearchResults.length > 0 && (
                      <div className="absolute z-10 w-full bg-white border rounded-md shadow-lg mt-1 max-h-40 overflow-y-auto">
                        {customerSearchResults.map((c) => (
                          <button
                            key={c.id}
                            onClick={() => selectCustomer(c)}
                            className="w-full text-left px-3 py-2 hover:bg-slate-50 text-sm"
                          >
                            <p className="font-medium">{c.full_name}</p>
                            <p className="text-xs text-slate-500">{c.phone || c.curp || c.email || ''}</p>
                          </button>
                        ))}
                      </div>
                    )}
                    {showCustomerSearch && customerSearchQuery && customerSearchResults.length === 0 && (
                      <div className="absolute z-10 w-full bg-white border rounded-md shadow-lg mt-1 px-3 py-2 text-sm text-slate-500">
                        No se encontraron clientes
                      </div>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="mt-2 w-full text-green-600 hover:text-green-700 hover:bg-green-50"
                      onClick={() => setShowCreateCustomer(true)}
                    >
                      + Agregar nuevo cliente
                    </Button>
                  </div>
                )}
              </div>

              {/* Membresía — searchable here so a just-registered member can be
                  applied to the sale without going back to the cart */}
              <div className="mt-4 bg-slate-50 rounded-lg p-3">
                <h3 className="font-semibold text-sm mb-2">Membresía</h3>
                <MembershipPosLookup
                  selectedMembership={selectedMembership}
                  selectedMember={selectedMember}
                  onSelect={handleSelectMembership}
                  onSelectMember={handleSelectMember}
                  onClear={handleClearMembership}
                  onFulfillTrackers={handleFulfillTracker}
                  fulfillingTrackers={fulfillingTrackers}
                />
                {!selectedMembership && (
                  <Button
                    variant="outline"
                    className="w-full mt-2 border-apolo-navy/30 text-apolo-navy hover:bg-apolo-navy/5"
                    onClick={() => { setMembershipSignupInitialPlan(null); setMembershipSignupOpen(true); }}
                  >
                    <UserPlus className="w-4 h-4 mr-2" /> Registrar Miembro
                  </Button>
                )}
              </div>

              {/* Receta (controlled meds) — captured here so checkout isn't blocked up front */}
              {cart.some(item => item.requires_prescription) && (
                <div className="mt-4 bg-slate-50 rounded-lg p-3">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-semibold text-sm">Receta médica</h3>
                    {prescriptionData ? (
                      <span className="text-xs font-semibold text-green-700 bg-green-100 px-2 py-0.5 rounded">Completa</span>
                    ) : (
                      <span className="text-xs font-semibold text-amber-700 bg-amber-100 px-2 py-0.5 rounded">Pendiente</span>
                    )}
                  </div>
                  {prescriptionData ? (
                    <div className="text-sm bg-white border rounded-md p-2 space-y-1">
                      <p className="font-medium text-slate-900">{prescriptionData.patient_name}</p>
                      {prescriptionData.doctor_name && <p className="text-slate-500 text-xs">Dr. {prescriptionData.doctor_name}</p>}
                      <p className="text-slate-500 text-xs font-mono">Rx # {prescriptionData.prescription_number}</p>
                      <div className="flex gap-2 pt-1">
                        <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={() => setPrescriptionModalOpen(true)}>Editar</Button>
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-red-600" onClick={() => {
                          setPrescriptionData(null);
                          setRxNumbers(prev => {
                            const next = { ...prev };
                            cart.filter(i => i.requires_prescription).forEach(i => delete next[i.id]);
                            return next;
                          });
                        }}>Quitar</Button>
                      </div>
                    </div>
                  ) : (
                    <Button variant="outline" className="w-full border-blue-300 text-blue-700 hover:bg-blue-50" onClick={() => setPrescriptionModalOpen(true)}>
                      <Stethoscope className="w-4 h-4 mr-2" />
                      Agregar información de receta
                    </Button>
                  )}
                </div>
              )}

              {/* Receta foliada (grupo II/III) — required before charging controlled items */}
              {controlledItemsInCart.length > 0 && (
                <div className="mt-4 bg-slate-50 rounded-lg p-3">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-semibold text-sm">Receta foliada (controlados)</h3>
                    {controlledInfoMissing ? (
                      <span className="text-xs font-semibold text-amber-700 bg-amber-100 px-2 py-0.5 rounded">Pendiente</span>
                    ) : (
                      <span className="text-xs font-semibold text-green-700 bg-green-100 px-2 py-0.5 rounded">Completa</span>
                    )}
                  </div>
                  {controlledData ? (
                    <div className="text-sm bg-white border rounded-md p-2 space-y-1">
                      <p className="font-medium text-slate-900 font-mono">Folio {controlledData.folio}</p>
                      <p className="text-slate-500 text-xs">Dr. {controlledData.doctor_name}</p>
                      <p className="text-slate-500 text-xs font-mono">Céd. prof. {controlledData.doctor_cedula}</p>
                      <div className="flex gap-2 pt-1">
                        <Button size="sm" variant="outline" className="flex-1 h-7 text-xs" onClick={openControlledModal}>Editar</Button>
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-red-600" onClick={() => setControlledData(null)}>Quitar</Button>
                      </div>
                    </div>
                  ) : (
                    <Button variant="outline" className="w-full border-purple-300 text-purple-700 hover:bg-purple-50" onClick={openControlledModal}>
                      <AlertTriangle className="w-4 h-4 mr-2" />
                      Agregar receta foliada
                    </Button>
                  )}
                </div>
              )}

              {/* Split Payments List */}
              {isSplitPayment && splitPayments.length > 0 && (
                <div className="mt-4 bg-slate-50 rounded-lg p-3">
                  <h3 className="font-semibold text-sm mb-2">Pagos agregados:</h3>
                  {splitPayments.map((payment, idx) => (
                    <div key={idx} className="flex justify-between items-center text-sm py-1 border-b border-slate-200 last:border-0">
                      <span className="capitalize">{PAYMENT_METHODS.find(m => m.id === payment?.payment_method)?.label || 'N/A'}</span>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold">{formatMXN(payment.amount)}</span>
                        <button onClick={() => removeSplitPayment(idx)} className="text-red-500 hover:text-red-700">
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="flex justify-between font-bold text-sm mt-2 pt-2 border-t">
                    <span>Total pagado:</span>
                    <span>{formatMXN(splitPayments.reduce((sum, p) => sum + p.amount, 0))}</span>
                  </div>
                </div>
              )}
            </div>
            <div>
              <h2 className="text-xl sm:text-2xl font-bold mb-4">Pago</h2>
              <div className="space-y-4">
                {ticketHasRnp && (
                  <div className="p-3 rounded-lg bg-apolo-navy/5 border border-apolo-navy/20 text-sm text-slate-700 space-y-1">
                    <p className="font-semibold text-apolo-navy">Este ticket lleva servicios: solo efectivo o tarjeta.</p>
                    <p>Se envían a Red Nacional de Pagos en cuanto se completa el cobro. Si alguno es rechazado, el sistema te indica cuánto devolver.</p>
                  </div>
                )}

                {/* Split Payment Toggle */}
                {!ticketHasRnp && (
                <div className="flex items-center justify-between bg-slate-50 p-3 rounded-lg">
                  <Label className="cursor-pointer">Pago dividido</Label>
                  <button
                    onClick={() => {
                      setIsSplitPayment(!isSplitPayment);
                      if (isSplitPayment) {
                        setSplitPayments([]);
                      }
                    }}
                    className={`relative flex items-center w-14 h-7 rounded-full transition-colors ${isSplitPayment ? 'bg-apolo-navy' : 'bg-slate-300'}`}
                  >
                    <span className={`inline-block w-5 h-5 bg-white rounded-full shadow-md transform transition-transform ${isSplitPayment ? 'translate-x-8' : 'translate-x-1'}`} />
                  </button>
                </div>
                )}

                {/* Payment Method */}
                <div>
                  <Label className="mb-2 block">{isSplitPayment ? 'Agregar pago:' : 'Método de pago'}</Label>
                  <div className="grid grid-cols-4 gap-2">
                    {PAYMENT_METHODS.filter(m => !ticketHasRnp || RNP_ALLOWED_PAYMENT_METHODS.includes(m.id)).map(m => {
                      const Icon = m.icon;
                      return (
                        <button key={m.id} onClick={() => { setPaymentMethod(m.id); setAmountGiven(''); }}
                          className={`flex flex-col items-center justify-center p-2 rounded-lg border-2 transition-all ${paymentMethod === m.id ? 'border-green-500 bg-green-50' : 'border-slate-200 hover:border-slate-300'}`}>
                          <Icon className={`w-4 h-4 mb-1 ${paymentMethod === m.id ? 'text-green-600' : 'text-slate-500'}`} />
                          <span className={`text-xs font-medium ${paymentMethod === m.id ? 'text-green-700' : 'text-slate-600'}`}>{m.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Cash Payment */}
                {paymentMethod === 'cash' && (
                  <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-3">
                    <Label>Monto en efectivo</Label>
                    <Input type="number" placeholder="0.00" value={amountGiven} onChange={e => setAmountGiven(e.target.value)} />
                    <div className="grid grid-cols-5 gap-2">
                      {PESO_DENOMINATIONS.slice(0, 5).map(val => (
                        <Button key={val} variant="outline" size="sm" onClick={() => setAmountGiven((parseFloat(amountGiven || 0) + val).toString())}>+${val}</Button>
                      ))}
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      {PESO_DENOMINATIONS.slice(5).map(val => (
                        <Button key={val} variant="outline" size="sm" onClick={() => setAmountGiven((parseFloat(amountGiven || 0) + val).toString())}>+${val}</Button>
                      ))}
                    </div>
                    {isSplitPayment && (
                      <Button onClick={addSplitPayment} className="w-full" variant="outline">Agregar pago en efectivo</Button>
                    )}
                    {!isSplitPayment && (
                      <div className={`text-center text-3xl font-bold p-4 rounded-lg ${change < 0 ? 'bg-red-100 text-red-600' : 'bg-green-100 text-green-600'}`}>
                        <p className="text-sm font-normal">{change < 0 ? 'Monto pendiente' : 'Cambio'}</p>
                        <p>{formatMXN(Math.abs(change))}</p>
                      </div>
                    )}
                  </motion.div>
                )}

                {/* Card Payment */}
                {paymentMethod === 'card' && (
                  <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-3">
                    {isSplitPayment ? (
                      <>
                        <Label>Número de Aprobación</Label>
                        <Input
                          placeholder="Ingresa número de aprobación"
                          value={cardReference}
                          onChange={e => setCardReference(e.target.value)}
                        />
                        <p className="text-sm text-slate-500">Monto a pagar: {formatMXN(remainingForSplit)}</p>
                        <Button onClick={addSplitPayment} className="w-full" variant="outline">Agregar pago con tarjeta</Button>
                      </>
                    ) : cart.some(isMembershipFeeItem) ? (
                      <>
                        <Label>Datos de la tarjeta</Label>
                        {import.meta.env.VITE_STRIPE_PUBLIC_KEY ? (
                          <div ref={cardElementMountRef} className="border border-slate-300 rounded-md p-3 bg-white" />
                        ) : (
                          <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg p-2">
                            Falta configurar la clave pública de Stripe (VITE_STRIPE_PUBLIC_KEY) — contacta al administrador.
                          </p>
                        )}
                        <p className="text-sm text-slate-500">Monto a pagar: {formatMXN(finalTotal)}</p>
                        {finalTotal <= 0 ? (
                          <p className="text-xs text-emerald-600">Primer mes gratis — hoy no se cobra nada; la tarjeta queda guardada y la membresía se cobra desde el día 30.</p>
                        ) : (
                          <p className="text-xs text-emerald-600">La membresía es gratis este mes — se cobra desde el día 30.</p>
                        )}
                        <p className="text-xs text-slate-400">El cobro se procesa con Stripe (incluye 3-D Secure) al presionar "Finalizar venta".</p>
                      </>
                    ) : (
                      <>
                        <Label>Número de Aprobación</Label>
                        <Input
                          placeholder="Ingresa número de aprobación"
                          value={cardReference}
                          onChange={e => setCardReference(e.target.value)}
                        />
                        <p className="text-sm text-slate-500">Monto a pagar: {formatMXN(finalTotal)}</p>
                      </>
                    )}
                  </motion.div>
                )}

                {/* Transferencia Payment */}
                {paymentMethod === 'transferencia' && (
                  <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-3">
                    {bankAccounts.length > 0 ? (
                      <>
                        <div className="bg-orange-50 border border-orange-200 rounded-lg p-4">
                          <p className="font-semibold text-orange-800 mb-2">Datos para transferencia:</p>
                          <select 
                            className="w-full p-2 border rounded mb-3"
                            value={selectedBankAccount?.id || ''}
                            onChange={e => setSelectedBankAccount(bankAccounts.find(a => a.id === e.target.value))}
                          >
                            {bankAccounts.map(account => (
                              <option key={account.id} value={account.id}>
                                {account.bank_name} - {account.account_number.slice(-4)}
                              </option>
                            ))}
                          </select>
                          {selectedBankAccount && (
                            <div className="text-sm space-y-1">
                              <p><strong>Banco:</strong> {selectedBankAccount.bank_name}</p>
                              <p><strong>Cuenta:</strong> {selectedBankAccount.account_number}</p>
                              {selectedBankAccount.clabe && <p><strong>CLABE:</strong> {selectedBankAccount.clabe}</p>}
                              {selectedBankAccount.account_holder && <p><strong>Titular:</strong> {selectedBankAccount.account_holder}</p>}
                            </div>
                          )}
                        </div>
                        <Label>Número de referencia de la transferencia</Label>
                        <Input 
                          placeholder="Ingresa número de referencia" 
                          value={transferenciaReference}
                          onChange={e => setTransferenciaReference(e.target.value)}
                        />
                        <p className="text-sm text-slate-500">Monto a transferir: {formatMXN(isSplitPayment ? remainingForSplit : finalTotal)}</p>
                        {isSplitPayment && (
                          <Button onClick={addSplitPayment} className="w-full" variant="outline">Agregar pago por transferencia</Button>
                        )}
                      </>
                    ) : (
                      <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-center">
                        <p className="text-red-700">No hay cuentas bancarias configuradas</p>
                        <p className="text-sm text-red-600">Contacta al administrador para configurar transferencias</p>
                      </div>
                    )}
                  </motion.div>
                )}

                {/* Insurance Payment */}
                {paymentMethod === 'insurance' && (
                  <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="p-4 bg-blue-50 rounded-lg text-center">
                    <p className="text-blue-700 font-medium">Enviar reclamación al seguro por</p>
                    <p className="text-3xl font-bold text-blue-800 mt-1">{formatMXN(isSplitPayment ? remainingForSplit : finalTotal)}</p>
                    {isSplitPayment && (
                      <Button onClick={addSplitPayment} className="w-full mt-3" variant="outline">Agregar pago por seguro</Button>
                    )}
                  </motion.div>
                )}

                {/* Rx Number Inputs - Show if any items require prescription */}
                {cart.some(item => item.requires_prescription) && (
                  <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 space-y-3">
                    <p className="font-semibold text-blue-800 flex items-center gap-2">
                      <Stethoscope className="w-4 h-4" />
                      Números de receta requeridos
                    </p>
                    {cart.filter(item => item.requires_prescription).map(item => (
                      <div key={item.id} className="space-y-1">
                        <Label className="text-sm text-blue-700">{item.name}</Label>
                        <Input
                          placeholder="Ingresa número de receta (Rx #)"
                          value={rxNumbers[item.id] || ''}
                          onChange={e => setRxNumbers(prev => ({ ...prev, [item.id]: e.target.value }))}
                          className={!rxNumbers[item.id]?.trim() ? 'border-red-300 bg-red-50' : 'border-green-300 bg-green-50'}
                        />
                        {!rxNumbers[item.id]?.trim() && (
                          <p className="text-xs text-red-600">Este medicamento requiere número de receta</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {rxInfoMissing && (
                  <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2 text-center">
                    Falta información de receta — usa "Agregar información de receta"
                  </p>
                )}
                {controlledInfoMissing && (
                  <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2 text-center">
                    Falta la receta foliada (controlados) — usa "Agregar receta foliada"
                  </p>
                )}
                <Button onClick={handleCheckoutClick} disabled={isCompletingSale || rxInfoMissing || controlledInfoMissing} className="w-full bg-gradient-to-r from-apolo-green to-apolo-green-dark text-lg py-6">
                  {isCompletingSale ? 'Procesando...' : 'Finalizar venta'}
                </Button>
                <Button onClick={() => setView('main')} variant="outline" className="w-full">Volver al carrito</Button>
              </div>
            </div>
          </div>
        </motion.div>
        <PrescriptionModal
          open={prescriptionModalOpen}
          onOpenChange={setPrescriptionModalOpen}
          cart={cart}
          onConfirm={handlePrescriptionConfirm}
          finalTotal={finalTotal}
          paymentMethod={paymentMethod}
          selectedCustomer={selectedCustomer}
          initialData={prescriptionData}
        />
        <Dialog open={controlledModalOpen} onOpenChange={setControlledModalOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Receta foliada (controlados)</DialogTitle></DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-slate-500">
                Requerida para vender medicamentos del grupo II/III. Los datos se registran en la bitácora de controlados (COFEPRIS).
              </p>
              <div className="space-y-2">
                <Label htmlFor="controlled-folio">Folio de la receta foliada *</Label>
                <Input
                  id="controlled-folio"
                  placeholder="Ej. A0001234"
                  value={controlledForm.folio}
                  onChange={e => setControlledForm(prev => ({ ...prev, folio: e.target.value }))}
                  autoFocus
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="controlled-doctor">Nombre del médico *</Label>
                <Input
                  id="controlled-doctor"
                  placeholder="Dr. Nombre Apellido"
                  value={controlledForm.doctor_name}
                  onChange={e => setControlledForm(prev => ({ ...prev, doctor_name: e.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="controlled-cedula">Cédula profesional *</Label>
                <Input
                  id="controlled-cedula"
                  placeholder="6 a 8 dígitos"
                  inputMode="numeric"
                  maxLength={8}
                  value={controlledForm.doctor_cedula}
                  onChange={e => setControlledForm(prev => ({ ...prev, doctor_cedula: e.target.value.replace(/\D/g, '') }))}
                  onKeyDown={e => e.key === 'Enter' && handleControlledConfirm()}
                />
              </div>
              <Button onClick={handleControlledConfirm} className="w-full">Guardar receta foliada</Button>
            </div>
          </DialogContent>
        </Dialog>
        <MembershipSignupDialog
          open={membershipSignupOpen}
          onOpenChange={setMembershipSignupOpen}
          onConfirm={handleMembershipSignupConfirm}
          initialPlan={membershipSignupInitialPlan}
        />
        <ServiciosResultDialog
          sending={rnpSending}
          outcome={rnpOutcome}
          onClose={() => setRnpOutcome(null)}
          onPrint={() => { setRnpOutcome(null); setReceiptOpen(true); }}
        />
      </div>
    );
  }

  return (
    <>
      <Helmet><title>Punto de Venta - Farmacia</title></Helmet>
      <div className="min-h-screen bg-apolo-bg pb-28">
        <nav className="bg-white border-b border-slate-200 shadow-sm sticky top-0 z-40">
          <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex justify-between items-center h-16 gap-3">
              <div className="flex flex-col justify-center shrink-0">
                <ApoloBrand size="md" />
                <div className="hidden md:flex items-center gap-2 text-[11px] leading-tight text-slate-500 max-w-[15rem]">
                  <span className="truncate" title={`Vendedor: ${user?.name || ''}`}>{user?.name}</span>
                  {activeShift && (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                      Turno {shiftOpenedShort || '—'}
                    </span>
                  )}
                </div>
              </div>
              <form onSubmit={(e) => handleSearch(e, true)} className="flex-1 min-w-[12rem] mx-1 sm:mx-3 relative" role="search">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-slate-400" />
                  <Barcode className="absolute right-3 top-1/2 -translate-y-1/2 h-5 w-5 text-slate-400" />
                  <Input
                    ref={searchInputRef}
                    placeholder="Buscar o escanear código de barras..."
                    value={searchTerm}
                    onChange={(e) => { setSearchTerm(e.target.value); handleSearch(null, false, e.target.value); }}
                    onKeyDown={handleSearchKeyDown}
                    role="combobox"
                    aria-expanded={searchResults.length > 0}
                    aria-controls="pos-search-results"
                    aria-activedescendant={activeResult >= 0 ? `pos-result-${activeResult}` : undefined}
                    autoComplete="off"
                    className="pl-10 pr-10 h-12 text-lg w-full"
                  />
                </div>
                {searchResults.length > 0 && (
                  // Readable size whatever the input width: at least 30rem
                  // (480px), never wider than the screen; anchored under the input.
                  <div className="absolute left-0 top-full mt-2 w-full min-w-[min(30rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] bg-white rounded-lg shadow-xl border border-slate-200 z-50">
                    <div className="px-3 py-1.5 text-[11px] text-slate-500 border-b border-slate-100 flex justify-between">
                      <span>{searchResults.length} resultado{searchResults.length === 1 ? '' : 's'}</span>
                      <span className="hidden sm:inline">↑ ↓ para elegir · Enter para agregar · Esc para cerrar</span>
                    </div>
                    <ul id="pos-search-results" role="listbox" ref={resultsListRef} className="max-h-[min(60vh,28rem)] overflow-y-auto divide-y divide-slate-100">
                      {searchResults.map((item, idx) => {
                        const service = isServiceItem(item);
                        const active = idx === activeResult;
                        return (
                          <li
                            key={item.id}
                            id={`pos-result-${idx}`}
                            role="option"
                            aria-selected={active}
                            aria-disabled={item._unavailable || undefined}
                            className={`px-3 py-2.5 flex justify-between items-center gap-3 ${item._unavailable ? 'opacity-60 cursor-not-allowed bg-slate-50' : 'cursor-pointer hover:bg-slate-100'} ${active ? 'bg-apolo-navy/10 ring-1 ring-inset ring-apolo-navy/40' : ''}`}
                            onMouseEnter={() => setActiveResult(idx)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => { if (!item._unavailable) addToCart(item); }}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              {item.image_url && (
                                <img src={item.image_url} alt="" loading="lazy" className="w-10 h-10 rounded-md object-contain bg-white border border-slate-100 flex-shrink-0" />
                              )}
                              <div className="min-w-0">
                                <p className="font-semibold text-slate-900 leading-snug break-words">
                                  {item.name}
                                  {item.requires_prescription && <span className="ml-1.5 align-middle px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-700">Rx</span>}
                                </p>
                                <p className="text-xs text-slate-500 leading-snug break-words">
                                  {[item.use, item.laboratorio].filter(Boolean).join(' · ')}
                                  {!service && item.expiration_date && !item._unavailable && <span className="ml-1 text-amber-700">· Cad: {fmtDate(item.expiration_date)}</span>}
                                </p>
                                {item._unavailable && (
                                  <p className="text-xs font-semibold text-red-600">
                                    {item.quantity <= 0 ? 'Sin existencias' : `Caducado (${fmtDate(item.expiration_date)})`}
                                  </p>
                                )}
                              </div>
                            </div>
                            <div className="text-right flex-shrink-0">
                              <p className="font-bold text-green-600 tabular-nums">{formatMXN(item.price)}</p>
                              <p className="text-xs text-slate-500 tabular-nums">{service ? 'Servicio' : `Stock: ${item.quantity}`}</p>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </form>
              <div className="flex items-center gap-1.5 shrink-0">
                <OnlineOrdersButton activeShift={activeShift} user={user} />
                <Button onClick={() => window.open('/empaque', '_blank')} variant="outline" size="sm" className="hidden sm:inline-flex text-apolo-navy border-apolo-navy/30 hover:bg-apolo-navy/5" title="Envíos de telesalud">
                  <Truck className="w-4 h-4 xl:mr-2" /><span className="hidden xl:inline">Envíos</span>
                </Button>
                <Button onClick={() => setServiciosOpen(true)} size="sm" className="hidden sm:inline-flex bg-apolo-navy hover:bg-apolo-navy-dark text-white" title="Servicios">
                  <Receipt className="w-4 h-4 xl:mr-2" /><span className="hidden xl:inline">Servicios</span>
                </Button>
                <Button onClick={() => setMonedasOpen(true)} variant="outline" size="sm" className="hidden sm:inline-flex text-apolo-navy border-apolo-navy/30 hover:bg-apolo-navy/5" title="Monedas">
                  <Coins className="w-4 h-4 xl:mr-2" /><span className="hidden xl:inline">Monedas</span>
                </Button>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="text-slate-700" title="Devolución o anular venta">
                      <RotateCcw className="w-4 h-4 xl:mr-1.5" /><span className="hidden xl:inline">Venta</span><ChevronDown className="w-3.5 h-3.5 ml-0.5 opacity-60" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52 z-[60]" onCloseAutoFocus={refocusSearchAfterMenu}>
                    <DropdownMenuLabel className="text-xs text-slate-500 font-normal">Venta</DropdownMenuLabel>
                    <DropdownMenuItem onSelect={() => setReturnOpen(true)} className="text-orange-700 cursor-pointer">
                      <RotateCcw className="w-4 h-4 mr-2" />Devolución
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={openVoidDialog} className="text-red-700 cursor-pointer">
                      <XCircle className="w-4 h-4 mr-2" />Anular venta
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="text-apolo-navy border-apolo-navy/30 hover:bg-apolo-navy/5" title="Mi perfil">
                      <UserCircle className="w-4 h-4 xl:mr-1.5" /><span className="hidden xl:inline">Mi perfil</span><ChevronDown className="w-3.5 h-3.5 ml-0.5 opacity-60" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56 z-[60]" onCloseAutoFocus={refocusSearchAfterMenu}>
                    <DropdownMenuLabel className="font-normal">
                      <p className="text-sm font-medium text-slate-900 truncate">{user?.name}</p>
                      {activeShift && <p className="text-xs text-slate-500">Turno desde {shiftOpenedTime || '—'}</p>}
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setProfileOpen(true)} className="cursor-pointer">
                      <UserCircle className="w-4 h-4 mr-2" />Mi Perfil
                    </DropdownMenuItem>
                    {user?.role === 'admin' && (
                      <DropdownMenuItem onSelect={() => navigate('/admin')} className="cursor-pointer">
                        <LayoutDashboard className="w-4 h-4 mr-2" />Admin
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => setCloseShiftOpen(true)} className="text-orange-700 cursor-pointer">
                      <Clock className="w-4 h-4 mr-2" />Cerrar turno
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={handleLogout} className="cursor-pointer">
                      <LogOut className="w-4 h-4 mr-2" />Cerrar sesión
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </div>
        </nav>
        <div className="apolo-greek-key" />

        <main className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start">
            <motion.div initial={{ x: -20, opacity: 0 }} animate={{ x: 0, opacity: 1 }} className="lg:col-span-8 xl:col-span-9 mb-6 lg:mb-0">
              <h2 className="text-lg sm:text-xl font-bold mb-4">{isSearching ? 'Resultados de búsqueda' : 'Artículos más vendidos'}</h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
                {displayItems.map((medicine) => {
                  const service = isServiceItem(medicine);
                  const expired = !service && isExpired(medicine);
                  const outOfStock = !service && medicine.quantity <= 0;
                  const disabled = expired || outOfStock;
                  return (
                    <motion.div key={medicine.id} whileHover={disabled ? {} : { scale: 1.03 }} className={`bg-white border border-slate-200 rounded-lg p-3 sm:p-4 transition-all flex flex-col justify-between ${disabled ? 'opacity-60 cursor-not-allowed' : 'hover:shadow-xl cursor-pointer'}`} onClick={() => !disabled && addToCart(medicine)}>
                      <div>
                        {medicine.image_url && (
                          <img
                            src={medicine.image_url}
                            alt={medicine.name}
                            loading="lazy"
                            className="w-full h-20 sm:h-24 object-contain rounded-md mb-2 bg-slate-50"
                          />
                        )}
                        <div className="flex items-center gap-1.5 mb-1">
                          <h3 className="font-semibold text-slate-900 truncate text-sm sm:text-base">{medicine.name}</h3>
                          {medicine.requires_prescription && <span className="px-1.5 py-0.5 rounded text-xs font-bold bg-blue-100 text-blue-700 flex-shrink-0">Rx</span>}
                        </div>
                        <p className="text-xs sm:text-sm text-slate-500 truncate">{medicine.use}</p>
                      </div>
                      <div className="flex justify-between items-center mt-3">
                        <span className={`text-base sm:text-lg font-bold ${disabled ? 'text-slate-400' : 'text-green-600'}`}>{formatMXN(medicine.price)}</span>
                        {service ? (
                          <span className="text-xs text-teal-600 bg-teal-50 px-2 py-1 rounded-full">Servicio</span>
                        ) : (
                          <span className="text-xs text-slate-500 bg-slate-100 px-2 py-1 rounded-full">Stock: {medicine.quantity}</span>
                        )}
                      </div>
                      {medicine.expiration_date && (
                        <span className={`text-[10px] mt-1 px-1.5 py-0.5 rounded-full self-start ${expired ? 'bg-red-100 text-red-700' : 'bg-amber-50 text-amber-700'}`}>
                          {expired ? 'Caducado — No vendible' : `Cad: ${fmtDate(medicine.expiration_date)}`}
                        </span>
                      )}
                      {outOfStock && (
                        <span className="text-[10px] mt-1 px-1.5 py-0.5 rounded-full self-start bg-slate-100 text-slate-600">
                          Sin existencias
                        </span>
                      )}
                    </motion.div>
                  );
                })}
                {isSearching && displayItems.length === 0 && <p className="col-span-full text-center text-slate-500 py-8">Ningún artículo coincide con tu búsqueda.</p>}
                {!isSearching && displayItems.length === 0 && <p className="col-span-full text-center text-slate-500 py-8">Sin artículos en existencia.</p>}
              </div>
            </motion.div>

            <motion.div initial={{ x: 20, opacity: 0 }} animate={{ x: 0, opacity: 1 }} className="lg:col-span-4 xl:col-span-3 bg-white rounded-xl shadow-2xl p-4 sm:p-6 h-fit lg:sticky lg:top-24">
              <h2 className="text-xl sm:text-2xl font-bold mb-4 flex items-center"><ShoppingCart className="w-6 h-6 mr-2" />Carrito</h2>
              <div className="space-y-3 max-h-[40vh] lg:max-h-[calc(100vh-380px)] overflow-y-auto mb-4 pr-2">
                {cart.map((item) => {
                  const stock = inventory.find(i => i.id === item.id)?.quantity;
                  return (
                  <div key={item.id} className="border border-slate-200 rounded-lg p-3">
                    <div className="flex justify-between items-start mb-2">
                      <div className="flex items-start gap-2 min-w-0">
                        {item.image_url && (
                          <img src={item.image_url} alt="" loading="lazy" className="w-10 h-10 rounded-md object-contain bg-slate-50 border border-slate-100 flex-shrink-0" />
                        )}
                        <div className="min-w-0">
                          {item.rnp && (
                            <span className="mr-2 px-1.5 py-0.5 rounded text-[10px] font-bold bg-apolo-navy/10 text-apolo-navy">{item.rnp.tag}</span>
                          )}
                          {item.rnpFeeFor && (
                            <span className="mr-2 px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600">COMISIÓN</span>
                          )}
                          <span className="font-medium text-sm">{item.name}</span>
                          {item.rnp && (
                            <p className="text-xs text-slate-500">{item.rnp.refLabel ? `Ref. ${item.rnp.phone}` : `Tel. ${formatPhone(item.rnp.phone)}`}</p>
                          )}
                        {item.requires_prescription && (
                          <span className="ml-2 px-1.5 py-0.5 rounded text-xs font-bold bg-blue-100 text-blue-700">Rx</span>
                        )}
                        {isMembershipPulsera(item) && Number(item.price) === 0 && (
                          <span className="ml-2 px-1.5 py-0.5 rounded text-xs font-bold bg-emerald-100 text-emerald-700">Gratis membresía</span>
                        )}
                        {isMembershipFeeItem(item) && Number(item.price) === 0 && (
                          <span className="ml-2 px-1.5 py-0.5 rounded text-xs font-bold bg-emerald-100 text-emerald-700">Primer mes gratis</span>
                        )}
                        {stock != null && (
                          <p className={`text-xs ${item.quantity >= stock ? 'text-amber-600 font-medium' : 'text-slate-500'}`}>
                            Stock: {stock}{item.quantity >= stock ? ' (máx. alcanzado)' : ''}
                          </p>
                        )}
                        {item.overrideBy && <p className="text-xs text-apolo-navy">Overridden by {item.overrideBy}</p>}
                        </div>
                      </div>
                      <button onClick={() => removeFromCart(item.id)} className="text-red-500 hover:text-red-700 p-1"><Trash2 className="w-4 h-4" /></button>
                    </div>
                    {isRnpCartLine(item) ? (
                    <div className="flex justify-between items-center">
                      <span className="text-xs text-slate-500">1 operación</span>
                      <span className="font-bold text-green-600">{formatMXN(item.price)}</span>
                    </div>
                    ) : (
                    <div className="flex justify-between items-center">
                      <div className="flex items-center space-x-2">
                        <button onClick={() => updateQuantity(item.id, -1)} className="bg-slate-100 hover:bg-slate-200 rounded p-1"><Minus className="w-4 h-4" /></button>
                        <span className="font-semibold w-6 text-center">{item.quantity}</span>
                        <button onClick={() => updateQuantity(item.id, 1)} className="bg-slate-100 hover:bg-slate-200 rounded p-1"><Plus className="w-4 h-4" /></button>
                      </div>
                      <div className="flex items-center">
                        <span className="text-sm mr-1">$</span>
                        <Input type="number" value={item.price} onChange={e => handlePriceChange(item.id, e.target.value)} onBlur={() => handlePriceBlur(item.id)} className="w-20 h-8 text-right font-bold text-green-600" />
                      </div>
                    </div>
                    )}
                    {isMembershipFeeItem(item) && Number(item.price) === 0 && (
                      <p className="text-xs text-emerald-600 mt-1">Primer mes gratis — cobros desde el día 30 ({formatMXN(item.originalPrice ?? 0)}/mes después)</p>
                    )}
                    {item.requires_prescription && (
                      <div className="mt-2">
                        <Input
                          placeholder="Rx # (required)"
                          value={rxNumbers[item.id] || ''}
                          onChange={e => setRxNumbers(prev => ({ ...prev, [item.id]: e.target.value }))}
                          className={`h-7 text-xs ${!rxNumbers[item.id]?.trim() ? 'border-blue-300 bg-blue-50' : 'border-green-300'}`}
                        />
                      </div>
                    )}
                  </div>
                  );
                })}
                {cart.length === 0 && <p className="text-slate-500 text-center py-8">Tu carrito está vacío</p>}
              </div>
              <div className="border-t border-slate-200 pt-4 space-y-4">
                <div className="flex space-x-2">
                  <Input placeholder="Código de descuento" value={discountCode} onChange={e => setDiscountCode(e.target.value)} />
                  <Button onClick={applyDiscount} variant="outline" size="icon"><Ticket className="w-4 h-4" /></Button>
                </div>
                <MembershipPosLookup
                  selectedMembership={selectedMembership}
                  selectedMember={selectedMember}
                  onSelect={handleSelectMembership}
                  onSelectMember={handleSelectMember}
                  onClear={handleClearMembership}
                  onFulfillTrackers={handleFulfillTracker}
                  fulfillingTrackers={fulfillingTrackers}
                />
                {!selectedMembership && (
                  <Button
                    variant="outline"
                    className="w-full mt-2 border-apolo-navy/30 text-apolo-navy hover:bg-apolo-navy/5"
                    onClick={() => { setMembershipSignupInitialPlan(null); setMembershipSignupOpen(true); }}
                  >
                    <UserPlus className="w-4 h-4 mr-2" /> Registrar Miembro
                  </Button>
                )}
                <div className="space-y-1 text-sm">
                  <div className="flex justify-between"><p>Subtotal:</p><p>{formatMXN(subtotal)}</p></div>
                  {appliedDiscountLabel && <div className="flex justify-between text-red-600"><p>Descuento ({appliedDiscountLabel}):</p><p>-{formatMXN(discountAmount)}</p></div>}
                  {taxSettings.ivaEnabled && <div className="flex justify-between text-slate-500 text-sm"><p>IVA ({taxSettings.ivaRate}%):</p><p>{formatMXN(ivaAmount)}</p></div>}
                </div>
                <div className="flex justify-between items-center text-xl sm:text-2xl font-bold"><p>Total:</p><p className="text-green-600">{formatMXN(finalTotal)}</p></div>
                <Button onClick={proceedToCheckout} disabled={cart.length === 0 || isCompletingSale} className="w-full bg-gradient-to-r from-apolo-green to-apolo-green-dark text-lg py-6"><DollarSign className="w-5 h-5 mr-2" />Ir a cobrar</Button>
                <Button onClick={() => setLostSaleOpen(true)} variant="outline" className="w-full border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700">
                  <TrendingDown className="w-4 h-4 mr-2" />Venta perdida
                </Button>
              </div>
            </motion.div>
          </div>
        </main>
      </div>

      {/* Admin PIN for price override */}
      <Dialog open={isAdminPinOpen} onOpenChange={setIsAdminPinOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Autorización de administrador requerida</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p>Este cambio de precio requiere aprobación del administrador.</p>
            <Label htmlFor="admin-pin">PIN de administrador</Label>
            <Input id="admin-pin" type="password" value={adminPin} onChange={e => setAdminPin(e.target.value)} onKeyDown={e => e.key === 'Enter' && verifyPinAndOverride()} />
            <Button onClick={verifyPinAndOverride} className="w-full">Autorizar</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Void Sale Dialog */}
      <Dialog open={isVoidOpen} onOpenChange={(open) => { setIsVoidOpen(open); if (!open) { setVoidSaleId(''); setVoidPin(''); setVoidReason(''); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle className="flex items-center gap-2"><AlertTriangle className="w-5 h-5 text-red-500" />Anular una venta</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label className="mb-2 block">Seleccionar venta a anular</Label>
              <div className="space-y-2 max-h-48 overflow-y-auto border rounded-lg p-2">
                {recentSales.length === 0 && <p className="text-sm text-slate-500 text-center py-4">No se encontraron ventas recientes</p>}
                {recentSales.map(sale => (
                  <button key={sale.id} onClick={() => setVoidSaleId(sale.id)}
                    className={`w-full text-left p-3 rounded-lg border transition-all ${voidSaleId === sale.id ? 'border-red-400 bg-red-50' : 'border-slate-200 hover:border-slate-300'}`}>
                    <div className="flex justify-between items-center">
                      <div>
                        <p className="text-sm font-medium">#{sale.id.slice(-6)} &middot; {sale.salesperson_name || sale.salesperson || 'N/A'}</p>
                        <p className="text-xs text-slate-500">{fmtDateTime(sale.timestamp)}</p>
                      </div>
                      <p className="font-bold text-green-600">{formatMXN(sale.total)}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="void-reason">Motivo de la anulación *</Label>
              <Textarea
                id="void-reason"
                placeholder="Ej. Error de captura, el cliente canceló la compra…"
                value={voidReason}
                onChange={e => setVoidReason(e.target.value)}
                rows={2}
              />
            </div>
            <div className="space-y-2">
              <Label>PIN de administrador para autorizar</Label>
              <Input type="password" placeholder="Ingresa el PIN de administrador" value={voidPin} onChange={e => setVoidPin(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleVoidSale()} />
            </div>
            <Button onClick={handleVoidSale} variant="destructive" className="w-full" disabled={!voidSaleId || !voidPin || !voidReason.trim()}>
              <XCircle className="w-4 h-4 mr-2" />Void Selected Sale
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <CloseShiftModal open={closeShiftOpen} onOpenChange={setCloseShiftOpen} />
      <ReceiptModal open={receiptOpen} onOpenChange={setReceiptOpen} sale={completedSale} autoPrint={true} />
      <ServiciosModal open={serviciosOpen} onOpenChange={setServiciosOpen} cart={cart} onAdd={addRnpLines} />
      <MonedasModal
        open={monedasOpen}
        onOpenChange={setMonedasOpen}
        hasDiscount={!!discount}
        onApplyReward={(reward) => {
          // Monedas Apolo reward (% with cap, or a fixed amount up to its
          // cap): becomes the ticket's discount, linked to the redemption.
          setDiscount(reward);
          setDiscountCode('');
          logAudit({ action: AUDIT_ACTIONS.DISCOUNT_APPLIED, user, details: `Monedas Apolo: ${reward.title} (canje ${String(reward.redemptionId).slice(0, 8)})` });
        }}
      />
      <ServiciosResultDialog
        sending={rnpSending}
        outcome={rnpOutcome}
        onClose={() => setRnpOutcome(null)}
        onPrint={() => { setRnpOutcome(null); setReceiptOpen(true); }}
      />
      <PatientModal open={patientModalOpen} onOpenChange={setPatientModalOpen} onConfirm={handlePatientConfirm} />
      <PrescriptionModal 
        open={prescriptionModalOpen} 
        onOpenChange={setPrescriptionModalOpen}
        cart={cart}
        onConfirm={handlePrescriptionConfirm}
        finalTotal={finalTotal}
        paymentMethod={paymentMethod}
        selectedCustomer={selectedCustomer}
        initialData={prescriptionData}
      />
      <ReturnModal open={returnOpen} onOpenChange={setReturnOpen} onReturnComplete={async () => {
        const updatedInventory = await getInventory(user?.locationId);
        setInventory(updatedInventory);
        setDisplayItems(
          updatedInventory.filter(i => i.quantity > 0)
            .sort((a, b) => (b.sales_count || 0) - (a.sales_count || 0))
            .slice(0, 10)
        );
      }} />
      <LostSaleModal open={lostSaleOpen} onOpenChange={setLostSaleOpen} />
      <Dialog open={profileOpen} onOpenChange={setProfileOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Mi Perfil</DialogTitle>
          </DialogHeader>
          <StaffProfile />
        </DialogContent>
      </Dialog>
      <MembershipSignupDialog
        open={membershipSignupOpen}
        onOpenChange={setMembershipSignupOpen}
        onConfirm={handleMembershipSignupConfirm}
        initialPlan={membershipSignupInitialPlan}
      />
    </>
  );
};

export default PoSDashboard;
