// ============================================================
// js/api.js - Farmacia API Abstraction Layer
// ============================================================
// Connects farmacia-app to the farmacia-pos Supabase backend.
// Every method tries Supabase first, then falls back to the
// existing localStorage data layer so the app never breaks.
//
// Available on window.FarmaciaAPI:
//   getCurrentUser, signIn, signOut,
//   getCustomerProfile, getProducts,
//   getCustomerOrders, getAppointments, getPrescriptions,
//   getDoctors, getDoctorBookedSlots, getMembershipDetails, getConsultPrice,
//   getMembershipTier, getMembershipRevisions,
//   cancelMyMembership, familyMemberSignup,
//   createAppointment, updateAppointment,
//   getConsultaNotes, getConsentDocuments, signConsentDocument,
//   getMySignedConsentTypes, acceptConsentDocuments, updateMyCustomerPhone,
//   submitArcoRequest, getMyArcoRequests, revokeMyConsents,
//   getMarketingOptOut, setMarketingOptOut
// ============================================================

window.FarmaciaAPI = (function () {
  'use strict';

  const sb = window.farmaciaSupabase;
  const isSupabaseAvailable = !!sb;

  // Last error message from ensureCustomerProfile — lets signup surface
  // DB rejections (e.g. a minor without guardian evidence) while the
  // method keeps its id-or-null contract for older callers.
  let lastCustomerProfileError = null;

  // Helper: check if a string is a valid UUID
  function isValidUuid(str) {
    return typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str);
  }

  // Helper: fetch every page of a PostgREST query. PostgREST silently
  // truncates responses at ~1000 rows, so large reads (catalog, order
  // history) loop .range() until a short page arrives. `buildQuery`
  // returns a fresh query builder per page (builders are single-use).
  // Throws on error.
  async function _fetchAllPages(buildQuery, pageSize = 1000) {
    const all = [];
    let from = 0;
    for (;;) {
      const { data, error } = await buildQuery().range(from, from + pageSize - 1);
      if (error) throw error;
      const rows = data || [];
      all.push(...rows);
      if (rows.length < pageSize) break;
      from += pageSize;
    }
    return all;
  }

  if (!isSupabaseAvailable) {
    console.log('[FarmaciaAPI] Fallback mode active - Supabase not available');
  }

  // ------------------------------------------------------------------
  // localStorage helpers (fallback)
  // ------------------------------------------------------------------
  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  // ------------------------------------------------------------------
  // Auth helpers
  // ------------------------------------------------------------------
  // Session cache: getSession() reads the locally persisted session (no
  // network — supabase-js refreshes the token only when it's expired),
  // replacing the old getUser() JWT-validation round trip that ran before
  // every API method. RLS still authorizes every query server-side.
  async function getAuthUser() {
    if (!sb) return null;
    try {
      const { data, error } = await sb.auth.getSession();
      if (error) throw error;
      return data.session?.user || null;
    } catch (err) {
      return null;
    }
  }

  // The customers-row id never changes for a signed-in user, so resolve it
  // once per user instead of re-querying before every API method. Only
  // positive hits are cached: a "no row yet" result must stay uncached so
  // ensureCustomerProfile's freshly created row is seen. Cleared on signOut.
  let _customerIdCache = null; // { userId, customerId }

  async function getCustomerId() {
    const user = await getAuthUser();
    if (!user) return null;
    if (_customerIdCache?.userId === user.id) return _customerIdCache.customerId;
    try {
      const { data, error } = await sb
        .from('customers')
        .select('id')
        .eq('profile_id', user.id)
        .single();
      if (error) {
        if (error.code === 'PGRST116') return null; // no rows
        throw error;
      }
      if (data) _customerIdCache = { userId: user.id, customerId: data.id };
      return data ? data.id : null;
    } catch (err) {
      console.warn('[FarmaciaAPI] getCustomerId failed:', err.message);
      return null;
    }
  }

  // Claimed-family-member lookup: the member's own customers row (created by
  // the handle_new_user trigger at signup) owns no membership; their access
  // comes from membership_members.claimed_user_id pointing at their auth uid.
  // Both tables are readable through the same org-scoped RLS policies the
  // titular path relies on (the member's profile is provisioned with the
  // org id). Returns { membership, member } or null.
  async function getClaimedFamilyMembership() {
    const user = await getAuthUser();
    if (!user) return null;
    try {
      const { data: member, error: memberError } = await sb
        .from('membership_members')
        .select('id, membership_id, sub_id, name')
        .eq('claimed_user_id', user.id)
        .limit(1)
        .maybeSingle();
      if (memberError) throw memberError;
      if (!member) return null;

      const { data: membership, error: membershipError } = await sb
        .from('memberships')
        .select('id, status, visits_remaining, discount_percent, plan_id, plan_type, visits_limit, monthly_amount, next_renewal_date, payments_made, pending_cancellation, cancel_requested_at, payment_processor, customer_id')
        .eq('id', member.membership_id)
        .maybeSingle();
      if (membershipError) throw membershipError;
      if (!membership) return null;

      return { membership, member };
    } catch (err) {
      // Pre-migration DBs lack claimed_user_id / the new columns: no family path
      console.warn('[FarmaciaAPI] getClaimedFamilyMembership failed:', err.message);
      return null;
    }
  }

  // ------------------------------------------------------------------
  // Status mappers
  // ------------------------------------------------------------------
  function mapOrderStatus(status) {
    const map = {
      processing: 'Procesando',
      shipped:    'Enviado',
      delivered:  'Entregado',
      cancelled:  'Cancelado'
    };
    return map[status] || status || 'Procesando';
  }

  function mapPaymentMethod(pm) {
    if (pm === 'card')      return 'Tarjeta';
    if (pm === 'insurance') return 'Seguro';
    return 'Efectivo';
  }

  // ------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------
  return {
    /**
     * Returns true when the Supabase client is connected.
     */
    isSupabaseAvailable() {
      return isSupabaseAvailable;
    },

    /**
     * Get the currently signed-in Supabase Auth user.
     */
    async getCurrentUser() {
      const user = await getAuthUser();
      if (user) {
        console.log('[FarmaciaAPI] Current user session found');
      }
      return user;
    },

    /**
     * Sign in with email, phone, or membership # and password.
     * Non-email identifiers are resolved to the account email via the
     * rate-limited lookup-login-email edge function (the direct RPC is
     * revoked from anon/authenticated — R2-16). Called pre-auth, so the
     * anon key goes as apikey + Authorization bearer like the app's
     * other public function calls.
     */
    async signIn(identifier, password) {
      if (!sb) {
        console.warn('[FarmaciaAPI] signIn fallback - Supabase not available');
        return { data: null, error: new Error('Supabase not available') };
      }
      try {
        let email = (identifier || '').trim();

        // Phone or membership # (e.g. APOLO-00001) → resolve to account email
        if (email && !email.includes('@')) {
          const cfg = window.farmaciaSupabaseConfig || {};
          const res = await fetch(cfg.URL + '/functions/v1/lookup-login-email', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(cfg.ANON_KEY ? { apikey: cfg.ANON_KEY } : {}),
              ...(cfg.ANON_KEY ? { Authorization: 'Bearer ' + cfg.ANON_KEY } : {}),
            },
            body: JSON.stringify({ identifier: email, org_id: cfg.DEFAULT_ORG_ID }),
          });
          if (res.status === 429) {
            throw new Error('Demasiados intentos — espera unos minutos');
          }
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json.email) {
            throw new Error('No encontramos una cuenta con esos datos');
          }
          email = json.email;
        }

        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
        console.log('[FarmaciaAPI] User signed in');
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] signIn failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Sign out the current user.
     */
    async signOut() {
      if (!sb) {
        console.warn('[FarmaciaAPI] signOut fallback - Supabase not available');
        return { error: null };
      }
      try {
        const { error } = await sb.auth.signOut();
        if (error) throw error;
        _customerIdCache = null;
        console.log('[FarmaciaAPI] User signed out');
        return { error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] signOut failed:', err.message);
        return { error: err };
      }
    },

    /**
     * Send a password-reset email with a link back to the customer app.
     */
    async requestPasswordReset(email) {
      if (!sb) {
        console.warn('[FarmaciaAPI] requestPasswordReset fallback - Supabase not available');
        return { data: null, error: new Error('Supabase not available') };
      }
      try {
        const { data, error } = await sb.auth.resetPasswordForEmail(email, {
          redirectTo: window.location.origin + '/customer-app/'
        });
        if (error) throw error;
        console.log('[FarmaciaAPI] Password reset email requested');
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] requestPasswordReset failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Update the signed-in user's password (used from the recovery link).
     */
    async updatePassword(newPassword) {
      if (!sb) {
        console.warn('[FarmaciaAPI] updatePassword fallback - Supabase not available');
        return { data: null, error: new Error('Supabase not available') };
      }
      try {
        const { data, error } = await sb.auth.updateUser({ password: newPassword });
        if (error) throw error;
        console.log('[FarmaciaAPI] Password updated');
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] updatePassword failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Resolve the membership tier for the current customer.
     * Returns 'paid' only when an ACTIVE membership is in reach — the
     * titular's own row or (for claimed family members) the parent
     * membership. Lapsed statuses stay 'free'. Fails closed on any error.
     */
    async getMembershipTier() {
      if (!sb) return 'free';
      try {
        const details = await this.getMembershipDetails();
        return details && details.status === 'active' ? 'paid' : 'free';
      } catch (err) {
        console.warn('[FarmaciaAPI] getMembershipTier error:', err.message);
        return 'free';
      }
    },

    /**
     * Get the customer profile linked to the current auth user.
     * Falls back to localStorage userProfile.
     */
    async getCustomerProfile() {
      const fallback = () =>
        lsGet('userProfile', { name: '', height: null, birthdate: '', gender: '' });

      if (!sb) {
        console.log('[FarmaciaAPI] getCustomerProfile fallback');
        return fallback();
      }

      try {
        const user = await getAuthUser();
        if (!user) {
          console.log('[FarmaciaAPI] No auth user, profile fallback');
          return fallback();
        }

        const { data, error } = await sb
          .from('customers')
          .select('id, full_name, phone, email, address, date_of_birth, profile_id, guardian_name, guardian_relationship, marketing_opt_out')
          .eq('profile_id', user.id)
          .single();

        if (error) {
          if (error.code === 'PGRST116') {
            console.log('[FarmaciaAPI] No customer record yet, profile fallback');
            return fallback();
          }
          throw error;
        }

        console.log('[FarmaciaAPI] Customer profile loaded from Supabase');
        return {
          id:                   data.id,
          name:                 data.full_name,
          phone:                data.phone,
          email:                data.email,
          address:              data.address,
          birthdate:            data.date_of_birth,
          profileId:            data.profile_id,
          guardianName:         data.guardian_name || null,
          guardianRelationship: data.guardian_relationship || null,
          marketingOptOut:      !!data.marketing_opt_out,
          source:               'supabase'
        };
      } catch (err) {
        console.warn('[FarmaciaAPI] getCustomerProfile error:', err.message);
        return fallback();
      }
    },

    /**
     * Get the product catalog (inventory) for the online store.
     * Reads the store_catalog view: the SAME online-sale rule as the
     * website /tienda (inventory_sold_online: no Rx, no controlled group,
     * sell_online, no antibiotics/injectables/services by name, stock and
     * price > 0). place_store_order enforces the same rule server-side.
     * Paginates past PostgREST's 1000-row cap via _fetchAllPages.
     * Real catalog only: no local/demo fallback (an error shows an empty shop).
     */
    async getProducts() {
      const fallback = () => [];

      if (!sb) {
        console.log('[FarmaciaAPI] getProducts fallback');
        return fallback();
      }

      try {
        const data = await _fetchAllPages(() => sb
          .from('store_catalog')
          .select('id, name, "use", price, quantity, requires_prescription, category, image_url, barcode, low_stock_threshold, laboratorio')
          .gt('quantity', 0)
          .or('requires_prescription.is.null,requires_prescription.eq.false')
          .order('name'));

        if (data && data.length > 0) {
          console.log('[FarmaciaAPI] Products loaded from Supabase:', data.length);
          return data.map(item => ({
            id:                   item.id,
            name:                 item.name,
            // Brand = the product's laboratorio (never the barcode).
            brand:                item.laboratorio || '',
            price:                parseFloat(item.price) || 0,
            category:             item.category || 'otc',
            description:          item.use || '',
            stock:                item.quantity || 0,
            requiresPrescription: item.requires_prescription || false,
            imageUrl:             item.image_url || null,
            lowStockThreshold:    item.low_stock_threshold ?? 0,
            source:               'supabase'
          }));
        }

        console.log('[FarmaciaAPI] No products from Supabase, fallback');
        return fallback();
      } catch (err) {
        console.warn('[FarmaciaAPI] getProducts error:', err.message);
        return fallback();
      }
    },

    /**
     * Get orders for the current customer.
     * Falls back to localStorage apollo_orders.
     */
    async getCustomerOrders() {
      const fallback = () => lsGet('apollo_orders', []);

      if (!sb) {
        console.log('[FarmaciaAPI] getCustomerOrders fallback');
        return fallback();
      }

      try {
        const customerId = await getCustomerId();
        if (!customerId) {
          console.log('[FarmaciaAPI] No customer link, orders fallback');
          return fallback();
        }

        const data = await _fetchAllPages(() => sb
          .from('sales')
          .select('*, sale_items(*)')
          .eq('customer_id', customerId)
          .eq('voided', false)
          .order('timestamp', { ascending: false }));

        if (data && data.length > 0) {
          console.log('[FarmaciaAPI] Orders loaded from Supabase:', data.length);
          return data.map(order => ({
            id:       order.id,
            date:     order.timestamp ? order.timestamp.split('T')[0] : '',
            status:   mapOrderStatus(order.status),
            total:    parseFloat(order.total) || 0,
            items:    (order.sale_items || []).map(item => ({
              name:     item.name,
              quantity: item.quantity,
              price:    parseFloat(item.price) || 0
            })),
            payment:  mapPaymentMethod(order.payment_method),
            delivery: 'Recogida en tienda',
            source:   'supabase'
          }));
        }

        console.log('[FarmaciaAPI] No orders from Supabase, fallback');
        return fallback();
      } catch (err) {
        console.warn('[FarmaciaAPI] getCustomerOrders error:', err.message);
        return fallback();
      }
    },

    /**
     * Get appointments for the current user.
     * Falls back to localStorage appointments + videoConsultations.
     */
    async getAppointments() {
      const fallback = () => {
        const local = lsGet('appointments', []);
        const video = lsGet('videoConsultations', []);
        return [...local, ...video];
      };

      if (!sb) {
        console.log('[FarmaciaAPI] getAppointments fallback');
        return fallback();
      }

      try {
        // appointments.customer_id references the customers row, not the auth user
        const customerId = await getCustomerId();
        if (!customerId) {
          console.log('[FarmaciaAPI] No customer link, appointments fallback');
          return fallback();
        }

        const { data, error } = await sb
          .from('appointments')
          .select('*')
          .eq('customer_id', customerId)
          .order('appointment_date', { ascending: false });

        if (error) throw error;

        // Resolve doctor display names via the public doctors RPC
        // (RLS-safe for any signed-in user; appointment rows only carry doctor_id)
        let doctorsById = {};
        try {
          const defaultOrgId = (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
          const { data: docs } = await sb.rpc('get_public_doctors', { p_org_id: defaultOrgId });
          (docs || []).forEach(d => { doctorsById[d.id] = d; });
        } catch (docErr) {
          console.warn('[FarmaciaAPI] doctors lookup failed:', docErr.message);
        }

        if (data && data.length > 0) {
          console.log('[FarmaciaAPI] Appointments loaded from Supabase:', data.length);
          return data.map(appt => ({
            id:         appt.id,
            date:       appt.appointment_date ? appt.appointment_date.split('T')[0] : '',
            time:       appt.appointment_date ? appt.appointment_date.split('T')[1]?.slice(0, 5) : '',
            dateTime:   appt.appointment_date || null,
            status:     appt.status,
            type:       appt.type || 'in_person',
            meetingUrl: appt.meeting_url || null,
            meetingId:  appt.meeting_id || null,
            notes:      appt.notes || '',
            doctorId:   appt.doctor_id,
            doctorName: doctorsById[appt.doctor_id]?.full_name || null,
            doctorSpecialty: doctorsById[appt.doctor_id]?.specialty || null,
            paymentStatus: appt.payment_status || null,
            paymentRef: appt.payment_ref || null,
            source:     'supabase'
          }));
        }

        console.log('[FarmaciaAPI] No appointments from Supabase, fallback');
        return fallback();
      } catch (err) {
        console.warn('[FarmaciaAPI] getAppointments error:', err.message);
        return fallback();
      }
    },

    /**
     * Get prescriptions for the current user.
     * Combines customer_documents (type='receta') + medical_notes
     * + doctor-issued prescriptions (recetas with medications).
     * Falls back to localStorage allPrescriptions.
     */
    async getPrescriptions() {
      const fallback = () => lsGet('allPrescriptions', []);

      if (!sb) {
        console.log('[FarmaciaAPI] getPrescriptions fallback');
        return fallback();
      }

      try {
        const user = await getAuthUser();
        if (!user) {
          console.log('[FarmaciaAPI] No auth user, prescriptions fallback');
          return fallback();
        }

        const { data: customer, error: custErr } = await sb
          .from('customers')
          .select('id')
          .eq('profile_id', user.id)
          .single();
        if (custErr || !customer) {
          console.log('[FarmaciaAPI] No customer record, prescriptions fallback');
          return fallback();
        }

        const [docsRes, notesRes, rxRes] = await Promise.all([
          sb.from('customer_documents')
            .select('*')
            .eq('customer_id', customer.id)
            .eq('document_type', 'receta'),
          sb.from('medical_notes')
            .select('*')
            .eq('customer_id', customer.id),
          sb.from('prescriptions')
            .select('*')
            .eq('customer_id', customer.id)
        ]);

        const prescriptions = [];

        if (!docsRes.error && docsRes.data) {
          // file_url now stores the storage PATH (private bucket), so mint a
          // short-lived signed URL per document for display. Legacy absolute
          // URLs and the 'pending' placeholder pass through untouched.
          const docs = await Promise.all(docsRes.data.map(async (doc) => {
            let fileUrl = doc.file_url;
            if (fileUrl && !fileUrl.startsWith('http') && fileUrl !== 'pending') {
              try {
                const { data: signed, error: signErr } = await sb.storage
                  .from('customer-documents')
                  .createSignedUrl(fileUrl, 3600);
                fileUrl = (!signErr && signed?.signedUrl) ? signed.signedUrl : null;
              } catch {
                fileUrl = null;
              }
            }
            return {
              id:        doc.id,
              type:      'document',
              fileUrl:   fileUrl,
              notes:     doc.notes,
              createdAt: doc.created_at,
              source:    'supabase'
            };
          }));
          docs.forEach(d => prescriptions.push(d));
        }

        if (!notesRes.error && notesRes.data) {
          notesRes.data.forEach(note => {
            prescriptions.push({
              id:        note.id,
              type:      'note',
              doctorId:  note.doctor_id,
              content:   note.note,
              createdAt: note.created_at,
              source:    'supabase'
            });
          });
        }

        // Doctor-issued recetas (medications + vitals from the consulta)
        if (!rxRes.error && rxRes.data) {
          rxRes.data.forEach(rx => {
            const meds = Array.isArray(rx.medications) && rx.medications.length > 0
              ? rx.medications
              : rx.medication
                ? [{ medication: rx.medication, dosage: rx.dosage, frequency: rx.frequency, duration: rx.duration, notes: rx.notes }]
                : [];
            prescriptions.push({
              id:                 rx.id,
              type:               'receta',
              doctorName:         rx.doctor_name,
              prescriptionNumber: rx.prescription_number,
              medications:        meds,
              createdAt:          rx.created_at,
              source:             'supabase'
            });
          });
        }

        if (prescriptions.length > 0) {
          console.log('[FarmaciaAPI] Prescriptions loaded from Supabase:', prescriptions.length);
          return prescriptions.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        }

        console.log('[FarmaciaAPI] No prescriptions from Supabase, fallback');
        return fallback();
      } catch (err) {
        console.warn('[FarmaciaAPI] getPrescriptions error:', err.message);
        return fallback();
      }
    },

    /**
     * Sign up a new user with email and password.
     */
    async signUp(email, password, fullName) {
      if (!sb) {
        console.warn('[FarmaciaAPI] signUp fallback - Supabase not available');
        return { data: null, error: new Error('Supabase not available') };
      }
      try {
        const { data, error } = await sb.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName }
          }
        });
        if (error) throw error;
        console.log('[FarmaciaAPI] User signed up');
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] signUp failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Ensure the current auth user has a customers row.
     * Creates one if missing. Requires SUPABASE_CONFIG.DEFAULT_ORG_ID.
     * `extras` may carry date_of_birth (ISO YYYY-MM-DD) and, for minors,
     * guardian_name + guardian_relationship — the customers insert
     * forwards them; the DB rejects a minor without guardian evidence.
     * On failure the last DB error message is readable via
     * getLastCustomerProfileError() so signup can surface it.
     */
    async ensureCustomerProfile(fullName, extras) {
      lastCustomerProfileError = null;
      if (!sb) {
        console.log('[FarmaciaAPI] ensureCustomerProfile skipped - Supabase not available');
        return null;
      }
      try {
        const user = await getAuthUser();
        if (!user) {
          console.log('[FarmaciaAPI] ensureCustomerProfile skipped - no auth user');
          return null;
        }

        // Check if customer record already exists
        const { data: existing, error: checkErr } = await sb
          .from('customers')
          .select('id')
          .eq('profile_id', user.id)
          .single();

        if (checkErr && checkErr.code !== 'PGRST116') {
          throw checkErr;
        }

        if (existing) {
          // The handle_new_user trigger pre-creates the customers row at
          // auth signup with a blank DOB — fill in the signup-collected
          // DOB + guardian evidence (fill-in-only: never overwrite an
          // existing date_of_birth). The minor-guardian DB trigger
          // validates the combination; its message is surfaced to signup.
          const ex0 = extras || {};
          const fill = {};
          if (ex0.date_of_birth) fill.date_of_birth = ex0.date_of_birth;
          if (ex0.guardian_name) fill.guardian_name = ex0.guardian_name;
          if (ex0.guardian_relationship) fill.guardian_relationship = ex0.guardian_relationship;
          if (Object.keys(fill).length > 0) {
            const { error: fillErr } = await sb
              .from('customers')
              .update(fill)
              .eq('id', existing.id)
              .is('date_of_birth', null);
            if (fillErr) throw fillErr;
          }
          console.log('[FarmaciaAPI] Customer profile already exists');
          return existing.id;
        }

        // Need org_id to create customer
        const defaultOrgId = (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        if (!defaultOrgId) {
          console.warn('[FarmaciaAPI] Cannot create customer: SUPABASE_CONFIG.DEFAULT_ORG_ID not set');
          return null;
        }

        const ex = extras || {};
        const { data: newCustomer, error: createErr } = await sb
          .from('customers')
          .insert({
            org_id: defaultOrgId,
            profile_id: user.id,
            full_name: fullName || user.user_metadata?.full_name || user.email,
            email: user.email,
            phone: null,
            address: null,
            date_of_birth: ex.date_of_birth || null,
            guardian_name: ex.guardian_name || null,
            guardian_relationship: ex.guardian_relationship || null,
            notes: null
          })
          .select('id')
          .single();

        if (createErr) throw createErr;
        console.log('[FarmaciaAPI] Customer profile created:', newCustomer.id);
        return newCustomer.id;
      } catch (err) {
        lastCustomerProfileError = err.message || null;
        console.error('[FarmaciaAPI] ensureCustomerProfile failed:', err.message);
        return null;
      }
    },

    /**
     * Last error message from ensureCustomerProfile (e.g. the DB
     * minor-guardian rejection), null when the last call succeeded.
     */
    getLastCustomerProfileError() {
      return lastCustomerProfileError;
    },

    /**
     * Place an order in Supabase.
     * Creates a sale header + sale_items, then deducts inventory.
     * Requires authenticated user with a customers row.
     */
    /**
     * Create an appointment in Supabase.
     */
    async createAppointment(appointmentData) {
      if (!sb) {
        return { data: null, error: new Error('Supabase not available') };
      }
      const user = await getAuthUser();
      if (!user) {
        return { data: null, error: new Error('Not authenticated') };
      }
      try {
        const { data: customer, error: custErr } = await sb
          .from('customers')
          .select('id, org_id')
          .eq('profile_id', user.id)
          .single();
        if (custErr) throw custErr;
        if (!customer) throw new Error('Customer record not found');

        const orgId = customer.org_id || (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        if (!orgId) throw new Error('org_id not available');

        const appointment = {
          org_id: orgId,
          customer_id: customer.id,
          doctor_id: isValidUuid(appointmentData.doctorId) ? appointmentData.doctorId : null,
          appointment_date: appointmentData.appointmentDate || new Date().toISOString(),
          status: 'pending',
          type: appointmentData.type || 'in_person',
          meeting_url: appointmentData.meetingUrl || null,
          meeting_id: appointmentData.meetingId || null,
          notes: appointmentData.notes || appointmentData.reason || null,
          payment_status: appointmentData.paymentStatus || 'unpaid'
        };

        const { data, error } = await sb
          .from('appointments')
          .insert(appointment)
          .select()
          .single();

        if (error) throw error;
        console.log('[createAppointment] Supabase appointment created:', data.id);
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] createAppointment failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Get the public list of doctors for the org (for video consulta booking).
     * Uses the get_public_doctors RPC. Returns [] on any error.
     */
    async getDoctors() {
      if (!sb) {
        console.log('[FarmaciaAPI] getDoctors fallback - Supabase not available');
        return [];
      }
      try {
        const orgId = (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        const { data, error } = await sb.rpc('get_public_doctors', { p_org_id: orgId });
        if (error) throw error;
        console.log('[FarmaciaAPI] Doctors loaded:', (data || []).length);
        // Pass through weekly availability windows ({ mon: [["09:00","14:00"]], ... })
        return (data || []).map(doc => ({ ...doc, availability: doc.availability || {} }));
      } catch (err) {
        console.warn('[FarmaciaAPI] getDoctors error:', err.message);
        return [];
      }
    },

    /**
     * Get the already-booked time slots ("HH:MM", clinic local time) for a
     * doctor on a date ('YYYY-MM-DD') via the get_doctor_booked_slots RPC.
     * Fails open: returns [] on any error so booking keeps working.
     */
    async getDoctorBookedSlots(doctorId, dateStr) {
      if (!sb) return [];
      try {
        const { data, error } = await sb.rpc('get_doctor_booked_slots', {
          p_doctor_id: doctorId,
          p_date: dateStr
        });
        if (error) throw error;
        return data || [];
      } catch (err) {
        console.warn('[FarmaciaAPI] getDoctorBookedSlots error:', err.message);
        return [];
      }
    },

    /**
     * Live consultorio queue status (doctors on shift, patients waiting,
     * estimated wait) via the get_queue_status RPC. Fails open: returns
     * null on any error so the UI keeps the schedule-based estimate.
     * estimated_wait_minutes is null when no doctor is clocked in.
     */
    // ── App Apolo: Monedas Apolo + Ahorro + Chequeo (2026-11-25) ──
    // Every coin rule is enforced server-side (coins_* RPCs). Only the fact
    // that a goal was met is sent — never health values (aviso §7).
    async coinsMyStatus() {
      if (!sb) return null;
      try {
        const { data, error } = await sb.rpc('coins_my_status');
        if (error) throw error;
        return data || null;
      } catch (err) {
        console.warn('[FarmaciaAPI] coinsMyStatus error:', err.message);
        return null;
      }
    },

    async coinsEnroll(consentVersion) {
      if (!sb) return { error: new Error('Sin conexión') };
      const { data, error } = await sb.rpc('coins_enroll', { p_consent_version: consentVersion });
      return { data, error };
    },

    async coinsUnenroll() {
      if (!sb) return { error: new Error('Sin conexión') };
      const { data, error } = await sb.rpc('coins_unenroll');
      return { data, error };
    },

    // kind: 'steps' | 'weight' | 'dose' (slot 'HH:MM' for doses)
    async coinsClaim(kind, slot = null) {
      if (!sb) return { data: null, error: new Error('Sin conexión') };
      const { data, error } = await sb.rpc('coins_claim', { p_kind: kind, p_slot: slot });
      return { data, error };
    },

    // Public rewards ladder (shown to guests too).
    async getCoinTiersPublic() {
      if (!sb) return [];
      try {
        const orgId = (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        const { data, error } = await sb.from('coin_reward_tiers').select('id, coins, title, kind, percent, cap_amount, applies_to')
          .eq('org_id', orgId).eq('active', true).order('coins');
        if (error) throw error;
        return data || [];
      } catch (err) {
        console.warn('[FarmaciaAPI] getCoinTiersPublic error:', err.message);
        return [];
      }
    },

    // In-store readings (nurse vitals on the customer's own appointments:
    // chequeos and consultas). Read-only, RLS: own appointments only.
    async getMyStoreVitals() {
      if (!sb) return [];
      const user = await getAuthUser();
      if (!user) return [];
      try {
        const { data: customer } = await sb.from('customers').select('id').eq('profile_id', user.id).maybeSingle();
        if (!customer) return [];
        const { data, error } = await sb.from('appointments').select('appointment_date, nurse_vitals, service')
          .eq('customer_id', customer.id).not('nurse_vitals', 'is', null)
          .order('appointment_date', { ascending: false }).limit(40);
        if (error) throw error;
        return data || [];
      } catch (err) {
        console.warn('[FarmaciaAPI] getMyStoreVitals error:', err.message);
        return [];
      }
    },

    async getGenericOptions(query = null) {
      if (!sb) return [];
      try {
        const orgId = (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        const { data, error } = await sb.rpc('apolo_generic_search', { p_org_id: orgId, p_query: query || null });
        if (error) throw error;
        return Array.isArray(data) ? data : [];
      } catch (err) {
        console.warn('[FarmaciaAPI] getGenericOptions error:', err.message);
        return [];
      }
    },

    async getMySavings() {
      if (!sb) return null;
      try {
        const { data, error } = await sb.rpc('apolo_my_savings');
        if (error) throw error;
        return data || null;
      } catch (err) {
        console.warn('[FarmaciaAPI] getMySavings error:', err.message);
        return null;
      }
    },

    // Chequeo en sucursal: lands in appointments (type in_person,
    // service 'chequeo') so staff see it in their agenda.
    async createChequeoAppointment({ dateIso, tests, notes }) {
      if (!sb) return { data: null, error: new Error('Sin conexión') };
      const user = await getAuthUser();
      if (!user) return { data: null, error: new Error('Inicia sesión para agendar') };
      try {
        const { data: customer, error: custErr } = await sb.from('customers').select('id, org_id').eq('profile_id', user.id).single();
        if (custErr) throw custErr;
        const labels = { glucosa: 'Glucosa', presion: 'Presión', peso: 'Peso e IMC' };
        const { data, error } = await sb.from('appointments').insert({
          org_id: customer.org_id || (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID,
          customer_id: customer.id,
          appointment_date: dateIso,
          status: 'pending',
          type: 'in_person',
          service: 'chequeo',
          service_detail: { tests, notes: notes || null },
          notes: `Chequeo: ${tests.map((t) => labels[t] || t).join(', ')}${notes ? ` · ${notes}` : ''}`,
        }).select().single();
        if (error) throw error;
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] createChequeoAppointment failed:', err.message);
        return { data: null, error: err };
      }
    },

    async getQueueStatus() {
      if (!sb) return null;
      try {
        const orgId = (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        const { data, error } = await sb.rpc('get_queue_status', { p_org_id: orgId });
        if (error) throw error;
        return data || null;
      } catch (err) {
        console.warn('[FarmaciaAPI] getQueueStatus error:', err.message);
        return null;
      }
    },

    /**
     * Get the membership row for the current customer.
     * Returns the active row (status, visits_remaining, discount_percent, plan_id,
     * plan_type, visits_limit, monthly_amount, next_renewal_date, payments_made,
     * pending_cancellation, cancel_requested_at, payment_processor) with
     * isActive: true. Lapsed memberships (cancelled/expired/paused/
     * pending_payment) are returned with isActive: false so the Membresías tab
     * can show a reactivation state; claimed family members get the PARENT
     * membership plus isFamilyMember/memberName/memberSubId. When there is no
     * membership at all, returns the 'free' fallback shape.
     */
    async getMembershipDetails() {
      const freeFallback = { status: null, visits_remaining: 0, isActive: false };
      if (!sb) return freeFallback;
      try {
        const customerId = await getCustomerId();
        if (customerId) {
          // Extended select; if the live DB is missing any of the newer
          // columns, retry with the original minimal set.
          let { data, error } = await sb
            .from('memberships')
            .select('id, status, visits_remaining, discount_percent, plan_id, plan_type, visits_limit, monthly_amount, next_renewal_date, payments_made, pending_cancellation, cancel_requested_at, payment_processor')
            .eq('customer_id', customerId)
            .order('created_at', { ascending: false });
          if (error) {
            const retry = await sb
              .from('memberships')
              .select('id, status, visits_remaining, discount_percent, plan_id')
              .eq('customer_id', customerId);
            if (retry.error) throw retry.error;
            data = retry.data;
          }

          const rows = data || [];
          const active = rows.find(row => row.status === 'active');
          if (active) return { ...active, isActive: true };

          // Lapsed membership: surface it (with pagos acumulados) so the UI
          // can offer reactivation instead of looking like a free user.
          const lapsed = rows.find(row =>
            ['cancelled', 'expired', 'paused', 'pending_payment'].includes(row.status)
          );
          if (lapsed) return { ...lapsed, isActive: false };
        }

        // Claimed family member: no membership on their own customers row —
        // resolve the parent membership through membership_members.
        const family = await getClaimedFamilyMembership();
        if (family) {
          return {
            ...family.membership,
            isActive: family.membership.status === 'active',
            isFamilyMember: true,
            memberId: family.member.id,
            memberName: family.member.name,
            memberSubId: family.member.sub_id,
          };
        }

        return freeFallback;
      } catch (err) {
        console.warn('[FarmaciaAPI] getMembershipDetails error:', err.message);
        return freeFallback;
      }
    },

    /**
     * Get pending membership revisions for the current customer's active membership.
     * Claimed family members get only their own revisions (filtered by member_id).
     */
    async getMembershipRevisions() {
      if (!sb) return [];
      try {
        const customerId = await getCustomerId();
        let membershipId = null;
        let onlyMemberId = null;

        if (customerId) {
          const { data: membership, error: membershipError } = await sb
            .from('memberships')
            .select('id')
            .eq('customer_id', customerId)
            .eq('status', 'active')
            .maybeSingle();
          if (membershipError) throw membershipError;
          membershipId = membership?.id || null;
        }

        if (!membershipId) {
          // Claimed family member: revisions live on the parent membership
          const family = await getClaimedFamilyMembership();
          if (family && family.membership.status === 'active') {
            membershipId = family.membership.id;
            onlyMemberId = family.member.id;
          }
        }

        if (!membershipId) return [];

        const { data, error } = await sb.rpc('get_pending_member_revisions', {
          p_membership_id: membershipId,
        });
        if (error) throw error;
        const rows = data || [];
        return onlyMemberId ? rows.filter(r => r.member_id === onlyMemberId) : rows;
      } catch (err) {
        console.warn('[FarmaciaAPI] getMembershipRevisions error:', err.message);
        return [];
      }
    },

    /**
     * Self-service membership cancellation via the cancel-my-membership
     * edge function (verify_jwt on; sends the session access token).
     * action 'cancel' → { success, effective_date, paypal_cancelled, warning? }
     * action 'resume' → { success } or { success: false, reason, message }
     *   ('paypal_resignup' for PayPal and Stripe memberships, which must
     *   re-sign up at /membresias).
     * Returns { data, error } like the other API methods.
     */
    async cancelMyMembership(membershipId, action) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const { data: sessionData } = await sb.auth.getSession();
        const token = sessionData?.session?.access_token;
        if (!token) throw new Error('Inicia sesión para continuar');

        const cfg = window.farmaciaSupabaseConfig || {};
        const res = await fetch(cfg.URL + '/functions/v1/cancel-my-membership', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(cfg.ANON_KEY ? { apikey: cfg.ANON_KEY } : {}),
            Authorization: 'Bearer ' + token,
          },
          body: JSON.stringify({ membership_id: membershipId, action }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || 'No se pudo procesar la solicitud');
        return { data: json, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] cancelMyMembership failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Activate a family member's own portal account (plan familiar) via the
     * public family-member-signup edge function. On success the caller can
     * sign in with the email + password they just registered.
     * Sends org_id (SUPABASE_CONFIG.DEFAULT_ORG_ID) so the function scopes
     * the sub_id lookup to this org; omitted automatically if unset.
     */
    async familyMemberSignup({ sub_id, name, email, password, birth_date }) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const cfg = window.farmaciaSupabaseConfig || {};
        const res = await fetch(cfg.URL + '/functions/v1/family-member-signup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(cfg.ANON_KEY ? { apikey: cfg.ANON_KEY } : {}),
          },
          body: JSON.stringify({ sub_id, name, email, password, birth_date, org_id: cfg.DEFAULT_ORG_ID }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.error) {
          throw new Error(json.error || 'No se pudo activar tu cuenta');
        }
        return { data: json, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] familyMemberSignup failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Employer roster management via the empresa-roster edge function
     * (verify_jwt on; sends the session access token).
     * action 'list'   → { membership_id, plan_id, company_name, seats,
     *                   seats_used, monthly_amount, price_per_seat, members }
     *                   — 403/404 when the caller owns no empresa membership
     * action 'add'    → { name, email?, phone? } — bumps the Stripe seat
     *                   quantity when full; returns the updated roster
     * action 'remove' → { member_id } — decrements the Stripe seat quantity
     * Returns { data, error } like the other API methods; error.status
     * carries the HTTP status so callers can hide the UI on 403/404.
     */
    async empresaRoster(payload) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const { data: sessionData } = await sb.auth.getSession();
        const token = sessionData?.session?.access_token;
        if (!token) throw new Error('Inicia sesión para continuar');

        const cfg = window.farmaciaSupabaseConfig || {};
        const res = await fetch(cfg.URL + '/functions/v1/empresa-roster', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(cfg.ANON_KEY ? { apikey: cfg.ANON_KEY } : {}),
            Authorization: 'Bearer ' + token,
          },
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(json.error || 'No se pudo procesar la solicitud');
          err.status = res.status;
          throw err;
        }
        return { data: json, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] empresaRoster failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Get the consult price from the org's CONSULTA MEDICA MEMBRESIA
     * inventory item. Falls back to 100 if the query fails.
     */
    async getConsultPrice() {
      if (!sb) return 100;
      try {
        const { data, error } = await sb
          .from('inventory_catalog')
          .select('price')
          .eq('name', 'CONSULTA MEDICA MEMBRESIA')
          .maybeSingle();
        if (error) throw error;
        const price = parseFloat(data?.price);
        return Number.isFinite(price) && price > 0 ? price : 100;
      } catch (err) {
        console.warn('[FarmaciaAPI] getConsultPrice error:', err.message);
        return 100;
      }
    },

    /**
     * Get the org's active partner businesses (member discounts/perks).
     * Public RPC — works for guests too. Falls back to [] on error or
     * when the partners migration has not been applied yet.
     */
    async getPartners() {
      if (!sb) return [];
      try {
        const orgId = (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        const { data, error } = await sb.rpc('get_public_partners', { p_org_id: orgId });
        if (error) throw error;
        return data || [];
      } catch (err) {
        console.warn('[FarmaciaAPI] getPartners error:', err.message);
        return [];
      }
    },

    /**
     * Update one of the current customer's appointments by id (RLS-scoped).
     * Used for cancellations and status updates.
     */
    async updateAppointment(id, updates) {
      if (!sb) {
        return { data: null, error: new Error('Supabase not available') };
      }
      try {
        const { data, error } = await sb
          .from('appointments')
          .update(updates)
          .eq('id', id)
          .select()
          .single();
        if (error) throw error;
        console.log('[FarmaciaAPI] Appointment updated:', id);
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] updateAppointment failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Upload a prescription document to Supabase Storage and create a customer_documents row.
     */
    async uploadPrescription(fileOrData) {
      if (!sb) {
        return { data: null, error: new Error('Supabase not available') };
      }
      const user = await getAuthUser();
      if (!user) {
        return { data: null, error: new Error('Not authenticated') };
      }
      try {
        const { data: customer, error: custErr } = await sb
          .from('customers')
          .select('id, org_id')
          .eq('profile_id', user.id)
          .single();
        if (custErr) throw custErr;
        if (!customer) throw new Error('Customer record not found');

        const orgId = customer.org_id || (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        if (!orgId) throw new Error('org_id not available');

        let fileUrl = null;
        // If a File object is provided, upload to Storage
        if (fileOrData && fileOrData instanceof File) {
          const filePath = `recetas/${orgId}/${customer.id}/${Date.now()}_${fileOrData.name}`;
          const { error: uploadErr } = await sb.storage
            .from('customer-documents')
            .upload(filePath, fileOrData);
          if (uploadErr) {
            console.warn('[uploadPrescription] Storage upload failed:', uploadErr.message);
          } else {
            // The bucket is private: store the storage path — signed URLs are
            // minted at display time (getPrescriptions).
            fileUrl = filePath;
          }
        }

        const doc = {
          org_id: orgId,
          customer_id: customer.id,
          document_type: 'receta',
          file_url: fileUrl || 'pending',
          notes: fileOrData?.notes || fileOrData?.medicine || null
        };

        const { data, error } = await sb
          .from('customer_documents')
          .insert(doc)
          .select()
          .single();

        if (error) throw error;
        console.log('[uploadPrescription] Supabase document uploaded:', data.id);
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] uploadPrescription failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Create a refill/preorder request in Supabase preorders table.
     */
    async requestRefill(refillData) {
      if (!sb) {
        return { data: null, error: new Error('Supabase not available') };
      }
      const user = await getAuthUser();
      if (!user) {
        return { data: null, error: new Error('Not authenticated') };
      }
      try {
        const { data: customer, error: custErr } = await sb
          .from('customers')
          .select('id, org_id')
          .eq('profile_id', user.id)
          .single();
        if (custErr) throw custErr;
        if (!customer) throw new Error('Customer record not found');

        const orgId = customer.org_id || (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        if (!orgId) throw new Error('org_id not available');

        const preorder = {
          org_id: orgId,
          customer_id: customer.id,
          inventory_id: isValidUuid(refillData.inventoryId) ? refillData.inventoryId : null,
          quantity: refillData.quantity || 1,
          status: 'pending',
          notes: refillData.notes || refillData.medicine || null
        };

        const { data, error } = await sb
          .from('preorders')
          .insert(preorder)
          .select()
          .single();

        if (error) throw error;
        console.log('[requestRefill] Supabase preorder created:', data.id);
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] requestRefill failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Place a store order via the security-definer RPC place_store_order.
     * The server validates stock atomically, rejects Rx-only products, and
     * computes every price itself (member discount included) — the client
     * sends only { inventory_id, quantity } items, so there is no
     * client-side price to tamper with. The returned `total` is
     * authoritative; any client-side total is a display estimate only.
     * On failure, `error.message` is one of our own user-safe Spanish
     * strings (shown to the shopper by the caller).
     */
    async placeOrder(cartItems, checkoutData) {
      if (!sb) {
        console.log('[FarmaciaAPI] placeOrder fallback - Supabase not available');
        return { order: null, error: new Error('Supabase not available') };
      }

      const user = await getAuthUser();
      if (!user) {
        console.log('[FarmaciaAPI] placeOrder fallback - not authenticated');
        return { order: null, error: new Error('Not authenticated') };
      }

      // Map the cart to the RPC shape. Every item must carry a real
      // inventory uuid — no partial orders.
      const pItems = [];
      for (const item of cartItems || []) {
        const inventoryId = item.medicineId || item.id;
        if (!isValidUuid(inventoryId)) {
          console.warn('[FarmaciaAPI] placeOrder - invalid cart item id:', inventoryId);
          return { order: null, error: new Error('Artículo inválido en el carrito') };
        }
        pItems.push({ inventory_id: inventoryId, quantity: item.quantity });
      }

      try {
        const { data, error } = await sb.rpc('place_store_order', {
          p_items: pItems,
          p_patient_name: checkoutData.patientName || 'Paciente',
          p_payment_method: checkoutData.paymentMethod || 'cash'
        });

        if (error) {
          console.warn('[FarmaciaAPI] placeOrder RPC rejected:', error.message, error.details || '', error.hint || '');
          return { order: null, error };
        }

        console.log('[FarmaciaAPI] placeOrder created server-side:', data.sale_id);
        return {
          order: {
            id:       data.sale_id,
            date:     new Date().toISOString().split('T')[0],
            status:   'Procesando',
            total:    parseFloat(data.total) || 0,
            items:    cartItems,
            payment:  mapPaymentMethod(checkoutData.paymentMethod),
            delivery: 'Recogida en tienda',
            source:   'supabase'
          },
          error: null
        };
      } catch (err) {
        console.warn('[FarmaciaAPI] placeOrder RPC failed:', err.message);
        return { order: null, error: err };
      }
    },

    /**
     * Get notifications for the current user.
     */
    async getNotifications() {
      const fallback = () => lsGet('notifications', []);
      if (!sb) return fallback();
      try {
        const user = await getAuthUser();
        if (!user) return fallback();
        const { data: customer } = await sb.from('customers').select('id').eq('profile_id', user.id).maybeSingle();
        let query = sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(50);
        if (customer?.id) {
          query = query.or(`customer_id.eq.${customer.id},profile_id.eq.${user.id}`);
        } else {
          query = query.eq('profile_id', user.id);
        }
        const { data, error } = await query;
        if (error) throw error;
        return (data || []).map(n => ({
          id: n.id,
          title: n.title,
          message: n.message,
          type: n.type,
          isRead: n.is_read,
          createdAt: n.created_at,
          source: 'supabase'
        }));
      } catch (err) {
        return fallback();
      }
    },

    async getUnreadNotificationCount() {
      if (!sb) return 0;
      try {
        const user = await getAuthUser();
        if (!user) return 0;
        const { data: customer } = await sb.from('customers').select('id').eq('profile_id', user.id).maybeSingle();
        let query = sb.from('notifications').select('*', { count: 'exact', head: true }).eq('is_read', false);
        if (customer?.id) {
          query = query.or(`customer_id.eq.${customer.id},profile_id.eq.${user.id}`);
        } else {
          query = query.eq('profile_id', user.id);
        }
        const { count, error } = await query;
        if (error) throw error;
        return count || 0;
      } catch (err) {
        return 0;
      }
    },

    async markNotificationRead(id) {
      if (!sb) return { error: new Error('Supabase not available') };
      try {
        const { data, error } = await sb.from('notifications').update({ is_read: true }).eq('id', id).select().single();
        if (error) throw error;
        return { data, error: null };
      } catch (err) {
        return { data: null, error: err };
      }
    },

    async markAllNotificationsRead() {
      if (!sb) return { error: new Error('Supabase not available') };
      try {
        const user = await getAuthUser();
        if (!user) return { error: new Error('No user') };
        const { data: customer } = await sb.from('customers').select('id').eq('profile_id', user.id).maybeSingle();
        let query = sb.from('notifications').update({ is_read: true }).eq('is_read', false);
        if (customer?.id) {
          query = query.or(`customer_id.eq.${customer.id},profile_id.eq.${user.id}`);
        } else {
          query = query.eq('profile_id', user.id);
        }
        const { error } = await query;
        if (error) throw error;
        return { error: null };
      } catch (err) {
        return { error: err };
      }
    },

    /**
     * Get consulta notes (notas de consulta) for the current user.
     * consulta_notes rows are linked via customers.profile_id = auth.uid().
     * Returns [] when unavailable so the Recetas page degrades gracefully.
     */
    async getConsultaNotes() {
      if (!sb) {
        console.log('[FarmaciaAPI] getConsultaNotes fallback - Supabase not available');
        return [];
      }
      try {
        const user = await getAuthUser();
        if (!user) return [];

        const { data: customer, error: custErr } = await sb
          .from('customers')
          .select('id')
          .eq('profile_id', user.id)
          .single();
        if (custErr || !customer) {
          console.log('[FarmaciaAPI] No customer record, consulta notes empty');
          return [];
        }

        const { data, error } = await sb
          .from('consulta_notes')
          .select('*')
          .eq('customer_id', customer.id)
          .order('created_at', { ascending: false });
        if (error) throw error;

        console.log('[FarmaciaAPI] Consulta notes loaded:', (data || []).length);
        return (data || []).map(n => ({
          id:                  n.id,
          customerId:          n.customer_id,
          doctorId:            n.doctor_id,
          padecimientoActual:  n.padecimiento_actual || '',
          exploracionFisica:   n.exploracion_fisica || '',
          vitals:              n.vitals || null,
          diagnostico:         n.diagnostico || '',
          cie10Codes:          Array.isArray(n.cie10_codes) ? n.cie10_codes : [],
          pronostico:          n.pronostico || '',
          plan:                n.plan || '',
          planAlimentacion:    n.plan_alimentacion || '',
          planEjercicio:       n.plan_ejercicio || '',
          replacesId:          n.replaces_id || null,
          createdAt:           n.created_at,
          source:              'supabase'
        }));
      } catch (err) {
        console.warn('[FarmaciaAPI] getConsultaNotes error:', err.message);
        return [];
      }
    },

    /**
     * Get consent documents for the current user (all statuses).
     * Returns [] when unavailable.
     */
    async getConsentDocuments() {
      if (!sb) {
        console.log('[FarmaciaAPI] getConsentDocuments fallback - Supabase not available');
        return [];
      }
      try {
        const user = await getAuthUser();
        if (!user) return [];

        const { data: customer, error: custErr } = await sb
          .from('customers')
          .select('id')
          .eq('profile_id', user.id)
          .single();
        if (custErr || !customer) {
          console.log('[FarmaciaAPI] No customer record, consent documents empty');
          return [];
        }

        const { data, error } = await sb
          .from('consent_documents')
          .select('*')
          .eq('customer_id', customer.id)
          .order('created_at', { ascending: false });
        if (error) throw error;

        return (data || []).map(d => ({
          id:         d.id,
          customerId: d.customer_id,
          type:       d.type || '',
          title:      d.title || 'Documento de consentimiento',
          content:    d.content || '',
          status:     d.status || 'pending',
          signerName: d.signer_name || null,
          signedAt:   d.signed_at || null,
          createdAt:  d.created_at,
          source:     'supabase'
        }));
      } catch (err) {
        console.warn('[FarmaciaAPI] getConsentDocuments error:', err.message);
        return [];
      }
    },

    /**
     * Sign a consent document as the current customer.
     * NOTE: requires the RLS policy 'consent_documents_customer_sign'
     * (see supabase/migrations/MIGRATION_consent_customer_sign.sql) —
     * without it the UPDATE is rejected because customers only have SELECT.
     */
    async signConsentDocument(id, signerName) {
      if (!sb) {
        return { data: null, error: new Error('Supabase not available') };
      }
      try {
        const { data, error } = await sb
          .from('consent_documents')
          .update({
            status:      'signed',
            signer_name: signerName,
            signed_at:   new Date().toISOString()
          })
          .eq('id', id)
          .select()
          .single();
        if (error) throw error;
        console.log('[FarmaciaAPI] Consent document signed:', id);
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] signConsentDocument failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Get the consent document TYPES the current customer has already
     * signed. Used by the consent-onboarding gate in app.js to decide
     * which standard documents (window.APOLO_CONSENT_DOCS) are still
     * missing. Returns [] only when the query succeeded and nothing is
     * signed; returns null on any failure so the caller can show its
     * fail-closed retry view (R2-32) instead of a wrong document list.
     */
    async getMySignedConsentTypes() {
      if (!sb) return null;
      try {
        const user = await getAuthUser();
        if (!user) return null;

        const { data: customer, error: custErr } = await sb
          .from('customers')
          .select('id')
          .eq('profile_id', user.id)
          .single();
        if (custErr || !customer) return null;

        // Version-aware (Aviso v3): a type counts only when the customer's
        // latest signed copy IS the active text (RPC my_consent_currency).
        const { data, error } = await sb.rpc('my_consent_currency');
        if (error) throw error;
        if (!data) return null;
        return Object.keys(data).filter((t) => data[t] === true);
      } catch (err) {
        console.warn('[FarmaciaAPI] getMySignedConsentTypes error:', err.message);
        return null;
      }
    },

    /**
     * Sign consent documents for the current customer via the
     * security-definer RPC sign_consent_documents (consent-onboarding
     * gate). Each doc: { type }. The server is authoritative for the
     * document text (D-N3): it substitutes the canonical title/content
     * from the consent_texts table, so the client no longer sends them.
     * The server derives the customer row from auth.uid(), validates each
     * type, and forces status 'signed' / signed_at now() — clients can no
     * longer insert consent rows directly (INSERT policy revoked, R2-31).
     * `opts.signerRelationship` (padre/madre/tutor) is recorded for a
     * MINOR patient: the guardian signs, so the row must carry the
     * parentesco alongside signer_name (parental consent, R2-21).
     * The RPC is idempotent (already-signed types are skipped), so a
     * retry after a failure never duplicates documents.
     */
    async acceptConsentDocuments(docs, signerName, opts) {
      if (!sb) {
        return { data: null, error: new Error('Supabase not available') };
      }
      const user = await getAuthUser();
      if (!user) {
        return { data: null, error: new Error('Not authenticated') };
      }
      try {
        const signerRelationship = (opts && opts.signerRelationship) || null;
        const signerUserAgent = (typeof navigator !== 'undefined' && navigator.userAgent) || null;
        const pDocs = (docs || []).map(doc => ({
          type:        doc.type,
          signer_name: signerName,
          ...(signerRelationship ? { signer_relationship: signerRelationship } : {}),
          ...(signerUserAgent ? { signer_user_agent: signerUserAgent } : {})
        }));
        if (pDocs.length === 0) throw new Error('No consent documents provided');

        const { data, error } = await sb.rpc('sign_consent_documents', { p_docs: pDocs });
        if (error) throw error;
        console.log('[FarmaciaAPI] Consent documents signed server-side:', data);
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] acceptConsentDocuments failed:', err.message);
        // User-facing Spanish message — no silent direct-insert fallback
        // (the INSERT policy is revoked) and no PostgREST text in the UI.
        return { data: null, error: new Error('No pudimos registrar tus documentos de consentimiento. Intenta de nuevo; si el problema continúa, avisa al personal.') };
      }
    },

    /**
     * Best-effort: save the phone number on the current user's customers
     * row (used by the public sign-and-register view, ?firma=1). Fails
     * quietly — signing must not depend on this succeeding.
     */
    async updateMyCustomerPhone(phone) {
      if (!sb || !phone) return;
      try {
        const user = await getAuthUser();
        if (!user) return;
        const { error } = await sb
          .from('customers')
          .update({ phone })
          .eq('profile_id', user.id);
        if (error) throw error;
      } catch (err) {
        console.warn('[FarmaciaAPI] updateMyCustomerPhone failed (best-effort):', err.message);
      }
    },

    /**
     * Full customer row for the "Mis datos" editor (expediente fields).
     */
    async getMyCustomerDetails() {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const user = await getAuthUser();
        if (!user) return { data: null, error: new Error('Not authenticated') };
        const { data, error } = await sb
          .from('customers')
          .select('full_name, email, phone, curp, sexo, date_of_birth, birth_state, height, weight, medical_history, health_onboarding_completed_at, created_at')
          .eq('profile_id', user.id)
          .single();
        if (error) throw error;
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] getMyCustomerDetails failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Patient self-service profile update. Goes through the
     * update_my_customer_profile RPC (security definer, column whitelist)
     * so patients can only touch their own expediente fields.
     */
    async updateMyProfile(fields) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const f = fields || {};
        const { error } = await sb.rpc('update_my_customer_profile', {
          p_full_name: f.full_name || null,
          p_phone: f.phone || null,
          p_curp: f.curp || null,
          p_sexo: f.sexo || null,
          p_date_of_birth: f.date_of_birth || null,
          p_birth_state: f.birth_state || null,
          p_height: f.height || null,
          p_weight: f.weight || null,
        });
        if (error) throw error;
        return { data: true, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] updateMyProfile failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Patient self-reported allergy: appended to medical_history.alergias
     * with "agregada por el paciente" attribution via security-definer RPC.
     */
    async addMyAllergy(label, value) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const { error } = await sb.rpc('add_my_allergy', {
          p_label: label,
          p_value: value || null,
        });
        if (error) throw error;
        return { data: true, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] addMyAllergy failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Patient self-reported medical history entry (any whitelisted section:
     * alergias, patologicos, no_patologicos, heredofamiliares,
     * gineco_obstetricos, vacunacion, perinatales). Appended with
     * "agregada por el paciente" attribution via security-definer RPC.
     */
    async addMyHistoryEntry(section, label, value, status) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const { error } = await sb.rpc('add_my_history_entry', {
          p_section: section,
          p_label: label,
          p_value: value || null,
          p_status: status || 'positive',
        });
        if (error) throw error;
        return { data: true, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] addMyHistoryEntry failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Marks the first-login health onboarding as done (completed or skipped)
     * on the caller's own customers row.
     */
    async completeMyHealthOnboarding() {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const { error } = await sb.rpc('complete_my_health_onboarding');
        if (error) throw error;
        return { data: true, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] completeMyHealthOnboarding failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * File an ARCO rights request (acceso/rectificacion/cancelacion/
     * oposicion/revocacion) for the signed-in customer. RLS requires
     * profile_id = auth.uid(); status starts as 'pendiente'.
     */
    async submitArcoRequest(tipo, details) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const user = await getAuthUser();
        if (!user) return { data: null, error: new Error('Not authenticated') };

        const { data: customer, error: custErr } = await sb
          .from('customers')
          .select('id, org_id')
          .eq('profile_id', user.id)
          .single();
        if (custErr) throw custErr;
        if (!customer) throw new Error('Customer record not found');

        const orgId = customer.org_id || (window.farmaciaSupabaseConfig || {}).DEFAULT_ORG_ID;
        if (!orgId) throw new Error('org_id not available');

        const { data, error } = await sb
          .from('arco_requests')
          .insert({
            org_id:      orgId,
            customer_id: customer.id,
            profile_id:  user.id,
            tipo,
            details:     details || null
          })
          .select('id')
          .single();
        if (error) throw error;
        console.log('[FarmaciaAPI] ARCO request filed:', data.id);
        return { data, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] submitArcoRequest failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * The signed-in customer's own ARCO requests, newest first
     * (RLS scopes to profile_id = auth.uid()).
     */
    async getMyArcoRequests() {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const user = await getAuthUser();
        if (!user) return { data: null, error: new Error('Not authenticated') };
        const { data, error } = await sb
          .from('arco_requests')
          .select('id, tipo, details, status, response, created_at, resolved_at')
          .eq('profile_id', user.id)
          .order('created_at', { ascending: false });
        if (error) throw error;
        return { data: data || [], error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] getMyArcoRequests failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Revoke the signed-in customer's consent documents via the
     * revoke_consent RPC. Pass 'all' (or null) for every signed document,
     * or a specific document type. Rows flip to status='revoked' (evidence
     * kept) so the consent gate and video-room stop honoring them at once.
     * Returns the number of documents revoked.
     */
    async revokeMyConsents(pType) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const { data, error } = await sb.rpc('revoke_consent', {
          p_type: pType || 'all'
        });
        if (error) throw error;
        return { data: typeof data === 'number' ? data : 0, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] revokeMyConsents failed:', err.message);
        return { data: null, error: err };
      }
    },

    /**
     * Secondary-purposes suppression flag (customers.marketing_opt_out)
     * for the signed-in customer. Returns null when it can't be read so
     * the UI can leave the control untouched instead of guessing.
     */
    // true only when the customer's latest signed 'privacidad' document is
    // the active aviso text (RPC my_consent_currency, Aviso v3 work).
    // Any error/missing RPC → false (analytics stays off).
    async hasSignedCurrentAviso() {
      if (!sb) return false;
      try {
        const { data, error } = await sb.rpc('my_consent_currency');
        if (error) throw error;
        return data?.privacidad === true;
      } catch (err) {
        return false;
      }
    },

    async getMarketingOptOut() {
      if (!sb) return null;
      try {
        const user = await getAuthUser();
        if (!user) return null;
        const { data, error } = await sb
          .from('customers')
          .select('marketing_opt_out')
          .eq('profile_id', user.id)
          .single();
        if (error) throw error;
        return !!data?.marketing_opt_out;
      } catch (err) {
        console.warn('[FarmaciaAPI] getMarketingOptOut failed:', err.message);
        return null;
      }
    },

    /**
     * Set customers.marketing_opt_out on the signed-in customer's own row
     * (existing self-update policy). true = no promociones/mercadotecnia.
     */
    async setMarketingOptOut(optOut) {
      if (!sb) return { data: null, error: new Error('Supabase not available') };
      try {
        const user = await getAuthUser();
        if (!user) return { data: null, error: new Error('Not authenticated') };
        const { error } = await sb
          .from('customers')
          .update({ marketing_opt_out: !!optOut })
          .eq('profile_id', user.id);
        if (error) throw error;
        return { data: true, error: null };
      } catch (err) {
        console.error('[FarmaciaAPI] setMarketingOptOut failed:', err.message);
        return { data: null, error: err };
      }
    }
  };
})();
