// ============================================================
// db.js — All Supabase data operations in one place
// Each function maps 1:1 to what was previously a localStorage call
// ============================================================
import { supabase } from './supabase';
import { createClient } from '@supabase/supabase-js';


// ── helpers ─────────────────────────────────────────────────

// org_id never changes for a signed-in user, so cache it module-wide.
// Before this, every db call did auth.getUser() (a network JWT validation)
// plus a profiles lookup — two extra round trips per call that serialized
// into 10s+ page loads. getSession() reads the local session (no network).
let _orgIdCache = null; // { userId, orgId }
// Doctor med-autocomplete catalog cache (see getDoctorInventoryCached below).
let _doctorInventoryCache = { at: 0, rows: null };
supabase.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') {
    _orgIdCache = null;
    _doctorInventoryCache = { at: 0, rows: null };
  }
});

const getOrgId = async () => {
  const { data: { session } } = await supabase.auth.getSession();
  const user = session?.user;
  if (!user) throw new Error('No autenticado');
  if (_orgIdCache?.userId === user.id) return _orgIdCache.orgId;
  const { data } = await supabase.from('profiles').select('org_id').eq('id', user.id).single();
  _orgIdCache = { userId: user.id, orgId: data?.org_id };
  return data?.org_id;
};

// Public accessor (e.g. realtime filters) — same cached value.
export const getMyOrgId = () => getOrgId();

// PostgREST caps responses (~1000 rows). Page through with .range() so
// large tables never silently truncate. buildQuery must return a FRESH
// query builder each call (supabase builders are mutable).
const PAGE_SIZE = 1000;
export const fetchAllPages = async (buildQuery, pageSize = PAGE_SIZE) => {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return rows;
};

// ── AUTH ────────────────────────────────────────────────────

export const signIn = async (email, password) => {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
};

export const signOut = async () => {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
};

export const getSession = () => supabase.auth.getSession();

export const onAuthStateChange = (cb) => supabase.auth.onAuthStateChange(cb);

export const getMyProfile = async () => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from('profiles')
    .select('*, locations(name), organizations(name, slug)')
    .eq('id', user.id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { ...data, email: user.email };
};

// ── LOCATIONS ───────────────────────────────────────────────

export const getLocations = async () => {
  const orgId = await getOrgId();
  const { data, error } = await supabase.from('locations').select('*').eq('org_id', orgId).order('name');
  if (error) throw error;
  return data;
};

// ── PROFILES / USERS ─────────────────────────────────────────

export const getUsers = async () => {
  return fetchAllPages(() =>
    supabase
      .from('profiles')
      .select('*, locations(name)')
      .order('full_name')
  );
};

export const createUser = async ({ email, password, full_name, role, location_id, pin, invite = true }) => {
  const adminOrgId = await getOrgId();

  // Invite flow: without an explicit password the account gets a random one
  // nobody knows, and the user sets their own from the activation email.
  const effectivePassword = password || `${crypto.randomUUID()}Aa1!`;

  // Step 1: Create the Supabase auth user using a temporary client
  // (so we don't sign out the current admin)
  const tempSupabase = createClient(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );

  const { data: authData, error: authError } = await tempSupabase.auth.signUp({
    email,
    password: effectivePassword,
    options: { data: { full_name } },
  });

  if (authError) throw authError;
  if (!authData.user) throw new Error('No se pudo crear el usuario en Auth.');

  const newUserId = authData.user.id;

  // Step 2: Upsert the profile row directly.
  // Using upsert handles both: the trigger already created a bare row OR it hasn't fired yet.
  // We use the admin's existing session which has permission via admin_profiles_all policy.
  // NOTE: PINs never touch profiles (pin_hash only, via RPC) — set it below.
  const { data, error: profileError } = await supabase
    .from('profiles')
    .upsert({
      id: newUserId,
      full_name,
      email,
      role,
      location_id: location_id || null,
      org_id: adminOrgId,
    }, { onConflict: 'id' })
    .select()
    .single();

  if (profileError) throw profileError;

  if (pin) {
    await setProfilePin(newUserId, pin);
  }

  // Step 3: activation email — the user picks their own password at
  // /reset-password. Non-fatal: the account exists either way and the admin
  // can resend from Usuarios.
  let inviteSent = false;
  if (invite && !password) {
    const { error: inviteError } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    if (inviteError) {
      console.error('[createUser] invite email failed:', inviteError);
    } else {
      inviteSent = true;
    }
  }

  return { ...data, inviteSent };
};

// Re-send the activation/reset email (e.g. the first link expired).
export const resendUserInvite = async (email) => {
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/reset-password`,
  });
  if (error) throw error;
};

export const updateProfile = async (id, updates) => {
  const { data, error } = await supabase.from('profiles').update(updates).eq('id', id).select().single();
  if (error) throw error;
  return data;
};

export const deleteProfile = async (id) => {
  const { error } = await supabase.from('profiles').delete().eq('id', id);
  if (error) throw error;
};

// PINs live hashed in profiles.pin_hash and are only comparable server-side.
// The RPC returns a table of { id, full_name } — empty array means wrong PIN.
// It also audit-logs attempts, so keep calling it instead of any local check.
export const verifyAdminPin = async (pin) => {
  const { data, error } = await supabase.rpc('verify_admin_pin', { p_pin: pin });
  if (error) {
    console.error('[verifyAdminPin] RPC error:', error);
    return null;
  }
  return data?.[0] || null;
};

// Admin-only: sets (or clears, when pin is empty/null) a user's PIN.
export const setProfilePin = async (userId, pin) => {
  const { error } = await supabase.rpc('admin_set_profile_pin', { p_user_id: userId, p_pin: pin || null });
  if (error) throw error;
};

// Screen-lock unlock: verifies the CALLER's own PIN (any role) against
// profiles.pin_hash. A profile with no PIN set accepts the default '1234'.
// Attempts are audit-logged server-side. Returns true/false, or null when the
// RPC itself failed (network/session) so the UI can tell both apart.
export const verifyProfilePin = async (pin) => {
  const { data, error } = await supabase.rpc('verify_profile_pin', { p_pin: pin });
  if (error) {
    console.error('[verifyProfilePin] RPC error:', error);
    return null;
  }
  return data === true;
};

// Self-service PIN change for the screen lock (4–6 digits, hashed server-side).
export const setMyProfilePin = async (pin) => {
  const { error } = await supabase.rpc('set_my_profile_pin', { p_pin: pin });
  if (error) throw error;
};

// ── INVENTORY ───────────────────────────────────────────────

export const getInventory = async (locationId = null) => {
  return fetchAllPages(() => {
    let query = supabase.from('inventory').select('*').order('name');
    if (locationId) query = query.or(`location_id.eq.${locationId},location_id.is.null`);
    return query;
  });
};

// Product photos live in the public `inventory-images` bucket (staff-only
// writes); the public URL is stored on inventory.image_url.
const INVENTORY_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const uploadInventoryImage = async (file) => {
  if (!file) throw new Error('No se seleccionó imagen');
  if (!(file.type || '').startsWith('image/')) throw new Error('El archivo debe ser una imagen');
  if (file.size > INVENTORY_IMAGE_MAX_BYTES) throw new Error('La imagen no debe pesar más de 2 MB');
  const orgId = await getOrgId();
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = `${orgId}/${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from('inventory-images').upload(path, file);
  if (error) throw error;
  const { data } = supabase.storage.from('inventory-images').getPublicUrl(path);
  return data.publicUrl;
};

export const upsertInventoryItem = async (item) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  
  // Enforce barcode uniqueness within the organization
  if (item.barcode) {
    const { data: existing, error: lookupError } = await supabase
      .from('inventory')
      .select('id, name')
      .eq('org_id', orgId)
      .eq('barcode', item.barcode)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (existing && existing.id !== item.id) {
      throw new Error(`El código de barras "${item.barcode}" ya está asignado a "${existing.name}". Usa un código diferente.`);
    }
  }
  
  // If editing, check for quantity change to log movement
  let prevQty = 0;
  let isNew = true;
  if (item.id) {
    const { data: existing } = await supabase
      .from('inventory')
      .select('quantity')
      .eq('id', item.id)
      .single();
    if (existing) {
      prevQty = existing.quantity || 0;
      isNew = false;
    }
  }
  
  const { data, error } = await supabase
    .from('inventory')
    .upsert({ ...item, org_id: orgId, updated_at: new Date().toISOString() })
    .select().single();
  if (error) throw error;
  
  // Log movement if quantity changed on edit
  if (!isNew && item.quantity !== undefined && item.quantity !== prevQty) {
    await logInventoryMovement({
      inventory_id: item.id,
      type: 'edit',
      quantity_change: item.quantity - prevQty,
      previous_quantity: prevQty,
      new_quantity: item.quantity,
      reference_id: item.id,
      reference_type: 'inventory_edit',
      user_name: user?.email,
      reason: `Edición de producto: ${item.name}`,
    });
  }
  
  return data;
};

export const deleteInventoryItem = async (id) => {
  const { error } = await supabase.from('inventory').delete().eq('id', id);
  if (error) throw error;
};

// Services (tipo = 'Servicio') don't track stock. Values seen in the wild:
// 'service' (UI/CSV import) and legacy 'servicio' (CONSULTA MEDICA MEMBRESIA).
export const isServiceItem = (item) =>
  ['service', 'servicio'].includes((item?.item_type || 'product').toString().trim().toLowerCase());

// ── PRODUCT LINKS (Productos vinculados) ────────────────────
// Symmetric links between two inventory items that can cover each
// other (same product from another brand / discounted equivalent).
// Rows are stored once per pair in canonical order
// (product_a_id < product_b_id); lookups check both columns.

export const getProductLinks = async (inventoryId) => {
  const { data, error } = await supabase
    .from('product_links')
    .select('id, product_a_id, product_b_id')
    .or(`product_a_id.eq.${inventoryId},product_b_id.eq.${inventoryId}`);
  if (error) throw error;
  return data || [];
};

export const getAllProductLinks = async () => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('product_links')
    .select('id, product_a_id, product_b_id')
    .eq('org_id', orgId);
  if (error) throw error;
  return data || [];
};

export const addProductLink = async (productAId, productBId) => {
  const orgId = await getOrgId();
  const [a, b] = [productAId, productBId].sort();
  const { data, error } = await supabase
    .from('product_links')
    .insert({ org_id: orgId, product_a_id: a, product_b_id: b })
    .select()
    .single();
  if (error) {
    if (error.code === '23505') throw new Error('Estos productos ya están vinculados.');
    throw error;
  }
  return data;
};

export const removeProductLink = async (linkId) => {
  const { error } = await supabase.from('product_links').delete().eq('id', linkId);
  if (error) throw error;
};

// Pure helper shared by every reorder surface: given the full inventory
// list and all links, returns Map<inventoryId, { linkedQty, linkedItems }>
// where linkedQty is the total stock available in linked products.
export const buildLinkedStockMap = (inventory, links) => {
  const byId = new Map((inventory || []).map(item => [item.id, item]));
  const map = new Map();
  const add = (productId, linkedItem) => {
    const entry = map.get(productId) || { linkedQty: 0, linkedItems: [] };
    entry.linkedQty += linkedItem.quantity || 0;
    entry.linkedItems.push({ id: linkedItem.id, name: linkedItem.name, quantity: linkedItem.quantity || 0 });
    map.set(productId, entry);
  };
  (links || []).forEach(link => {
    const a = byId.get(link.product_a_id);
    const b = byId.get(link.product_b_id);
    if (a && b) {
      add(link.product_a_id, b);
      add(link.product_b_id, a);
    }
  });
  return map;
};

// sessionUser: pass the already-resolved session user (or null) to skip the
// remote auth.getUser() call; when omitted the legacy remote lookup runs.
export const logInventoryMovement = async (movement, sessionUser = undefined) => {
  try {
    const orgId = await getOrgId();
    let userEmail = sessionUser?.email;
    if (sessionUser === undefined && !movement.user_name) {
      const { data: { user } } = await supabase.auth.getUser();
      userEmail = user?.email;
    }
    const { error } = await supabase.from('inventory_movements').insert({
      ...movement,
      org_id: orgId,
      user_name: movement.user_name || userEmail,
    });
    if (error) {
      console.error('[logInventoryMovement] insert error:', error);
      throw error;
    }
  } catch (err) {
    console.error('[logInventoryMovement] failed:', err);
    throw err;
  }
};

export const getInventoryMovements = async (inventoryId) => {
  return fetchAllPages(() =>
    supabase
      .from('inventory_movements')
      .select('*')
      .eq('inventory_id', inventoryId)
      .order('created_at', { ascending: false })
  );
};

export const decrementInventory = async (items, referenceId = null, referenceType = 'sale', sessionUser = undefined) => {
  // items: [{ inventory_id, quantity, name }] - inventory_id is the FK to inventory table
  const entries = (items || [])
    .map(item => ({ item, inventoryId: item.inventory_id || item.id }))
    .filter(({ item, inventoryId }) => {
      if (!inventoryId) {
        console.error('[decrementInventory] No inventory_id found for item:', item);
        return false;
      }
      return true;
    });
  if (entries.length === 0) return;

  // Resolve the movement author once per batch: the sale flow passes the
  // session user down (getSession is a local read); other callers fall back
  // to a single remote getUser() instead of one per movement row.
  let batchUser = sessionUser;
  if (batchUser === undefined) {
    const { data: { user } } = await supabase.auth.getUser();
    batchUser = user || null;
  }

  // One batched read of every item's pre-decrement state (movement rows need
  // previous/new quantity; service detection comes from here too). When the
  // read fails we can't decrement safely — same as the old per-item fetch
  // failure, which skipped the item.
  const ids = [...new Set(entries.map(e => e.inventoryId))];
  const { data: currentRows, error: fetchError } = await supabase
    .from('inventory')
    .select('id, quantity, sales_count, item_type')
    .in('id', ids);
  if (fetchError) {
    console.error('[decrementInventory] Failed to fetch current inventory:', fetchError);
    return;
  }
  const currentById = new Map((currentRows || []).map(r => [r.id, r]));

  const decrements = [];
  for (const { item, inventoryId } of entries) {
    const current = currentById.get(inventoryId);
    if (!current) {
      console.error('[decrementInventory] Failed to fetch current inventory for id:', inventoryId);
      continue;
    }
    // Services don't track stock — nothing to decrement
    if (isServiceItem(current)) continue;
    const prevQty = current?.quantity || 0;
    decrements.push({ item, inventoryId, current, prevQty, newQty: Math.max(0, prevQty - item.quantity) });
  }

  // Decrement everything in parallel; an RPC failure falls back to a manual
  // update (same as before). An item whose decrement fails entirely gets no
  // movement row, matching the old continue-on-error behavior.
  const succeeded = await Promise.all(decrements.map(async (d) => {
    const { error } = await supabase.rpc('decrement_inventory', {
      p_id: d.inventoryId,
      p_qty: d.item.quantity,
    });
    if (error) {
      console.error('[decrementInventory] RPC decrement_inventory failed:', error);
      // Fallback: manual update
      const { error: updateError } = await supabase.from('inventory').update({
        quantity: d.newQty,
        sales_count: (d.current?.sales_count || 0) + d.item.quantity,
        updated_at: new Date().toISOString(),
      }).eq('id', d.inventoryId);
      if (updateError) {
        console.error('[decrementInventory] Failed to update inventory:', updateError);
        return null;
      }
    }
    return d;
  }));

  // One batched insert for the whole NOM audit trail — same fields as the
  // old per-item logInventoryMovement calls.
  const movementRows = succeeded.filter(Boolean).map(d => ({
    inventory_id: d.inventoryId,
    type: referenceType,
    quantity_change: -d.item.quantity,
    previous_quantity: d.prevQty,
    new_quantity: d.newQty,
    reference_id: referenceId,
    reference_type: referenceType,
    reason: d.item.name || referenceType,
  }));
  if (movementRows.length === 0) return;
  console.log('[decrementInventory] Logging movements:', { count: movementRows.length, referenceType, referenceId });
  try {
    const orgId = await getOrgId();
    const rows = movementRows.map(m => ({ ...m, org_id: orgId, user_name: batchUser?.email }));
    const { error } = await supabase.from('inventory_movements').insert(rows);
    if (error) throw error;
    console.log('[decrementInventory] Movements logged successfully');
  } catch (batchErr) {
    // One bad row must not drop the rest of the trail — retry row by row.
    // Never throws: the sale succeeds even if audit logging fails.
    console.error('[decrementInventory] Batched movement insert failed, retrying row by row:', batchErr);
    for (const row of movementRows) {
      try {
        await logInventoryMovement(row, batchUser);
      } catch (logErr) {
        console.error('[decrementInventory] Failed to log movement:', logErr);
      }
    }
  }
};

export const incrementInventory = async (items, referenceId = null, referenceType = 'return') => {
  // items: [{ inventory_id, returnQty, name }] - for returns/voids
  for (const item of items) {
    const inventoryId = item.inventory_id || item.id;
    const qty = item.returnQty || item.quantity || 0;
    if (!inventoryId) {
      console.error('[incrementInventory] No inventory_id found for item:', item);
      continue;
    }
    
    const { data: current, error: fetchError } = await supabase.from('inventory').select('quantity, sales_count, item_type').eq('id', inventoryId).single();
    if (fetchError) {
      console.error('[incrementInventory] Failed to fetch current inventory:', fetchError);
      continue;
    }

    // Services don't track stock — nothing to increment
    if (isServiceItem(current)) continue;

    const prevQty = current?.quantity || 0;
    const newQty = prevQty + qty;
    
    const { error: updateError } = await supabase.from('inventory').update({
      quantity: newQty,
      sales_count: Math.max(0, (current?.sales_count || 0) - qty),
      updated_at: new Date().toISOString(),
    }).eq('id', inventoryId);
    
    if (updateError) {
      console.error('[incrementInventory] Failed to update inventory:', updateError);
      continue;
    }
    
    // Log movement
    console.log('[incrementInventory] Logging movement:', { inventoryId, referenceType, referenceId, qty });
    try {
      await logInventoryMovement({
        inventory_id: inventoryId,
        type: referenceType,
        quantity_change: qty,
        previous_quantity: prevQty,
        new_quantity: newQty,
        reference_id: referenceId,
        reference_type: referenceType,
        reason: item.name || referenceType,
      });
      console.log('[incrementInventory] Movement logged successfully');
    } catch (logErr) {
      console.error('[incrementInventory] Failed to log movement:', logErr);
      // Do not throw — return/void should succeed even if audit logging fails
    }
  }
};

// ── DISCOUNTS ───────────────────────────────────────────────

export const getDiscounts = async () => {
  const { data, error } = await supabase.from('discounts').select('*').order('code');
  if (error) throw error;
  return data;
};

export const createDiscount = async (discount) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase.from('discounts').insert({ ...discount, org_id: orgId }).select().single();
  if (error) throw error;
  return data;
};

export const deleteDiscount = async (id) => {
  const { error } = await supabase.from('discounts').delete().eq('id', id);
  if (error) throw error;
};

export const findDiscount = async (code) => {
  const { data } = await supabase.from('discounts').select('*').ilike('code', code).single();
  return data || null;
};

// ── SHIFTS ──────────────────────────────────────────────────

export const getOpenShift = async (profileId, locationId) => {
  // Find ANY open shift at this location, not just one opened by the current user.
  // This allows different cashiers to close each other's shifts.
  // .limit(1): with 2+ stale open shifts piled up, maybeSingle() alone errors
  // (PGRST116) and the POS wrongly falls back to "no open shift", which locks
  // cashiers out of the close-shift flow. Always take the newest open shift.
  const { data, error } = await supabase
    .from('shifts')
    .select('*')
    .eq('location_id', locationId)
    .eq('status', 'open')
    .order('opened_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error('[getOpenShift] error:', error);
    return null;
  }
  return data || null;
};

export const createShift = async (shift) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase.from('shifts').insert({ ...shift, org_id: orgId }).select().single();
  if (error) throw error;
  return data;
};

export const closeShiftDb = async (id, updates) => {
  const { data, error } = await supabase.from('shifts').update({ ...updates, status: 'closed' }).eq('id', id).select().single();
  if (error) throw error;
  return data;
};

export const updateShift = async (id, updates) => {
  const { data, error } = await supabase.from('shifts').update(updates).eq('id', id).select().single();
  if (error) throw error;
  return data;
};

export const updateSale = async (id, updates) => {
  const { data, error } = await supabase.from('sales').update(updates).eq('id', id).select().single();
  if (error) throw error;
  return data;
};

export const getShifts = async () => {
  return fetchAllPages(() =>
    supabase.from('shifts').select('*, locations(name)').order('opened_at', { ascending: false })
  );
};

// ── PUNTOS / KPIs ───────────────────────────────────────────

export const getPointActivityTypes = async () => {
  const { data, error } = await supabase
    .from('point_activity_types')
    .select('*')
    .eq('active', true)
    .order('sort', { ascending: true });
  if (error) throw error;
  return data || [];
};

export const getShiftPointsSummary = async (shiftId) => {
  const { data, error } = await supabase
    .from('shift_points_summary')
    .select('*')
    .eq('shift_id', shiftId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
};

export const getShiftActivityCounts = async (shiftId) => {
  const { data, error } = await supabase
    .from('shift_activity_counts')
    .select('*')
    .eq('shift_id', shiftId);
  if (error) throw error;
  return data || [];
};

export const setShiftActivityCount = async (shiftId, activity, count) => {
  const { data, error } = await supabase.rpc('set_shift_activity_count', {
    p_shift_id: shiftId,
    p_activity: activity,
    p_count: count,
  });
  if (error) throw error;
  return data;
};

export const getShiftPointsSummaries = async (sinceIso) => {
  return fetchAllPages(() =>
    supabase
      .from('shift_points_summary')
      .select('*')
      .gte('opened_at', sinceIso)
      .order('opened_at', { ascending: false })
  );
};

// ── EXPENSES ────────────────────────────────────────────────

export const getExpenses = async (startDate = null, endDate = null) => {
  const orgId = await getOrgId();
  return fetchAllPages(() => {
    let query = supabase
      .from('expenses')
      .select('*')
      .eq('org_id', orgId)
      .order('date', { ascending: false });

    if (startDate) query = query.gte('date', startDate);
    if (endDate) query = query.lte('date', endDate);
    return query;
  });
};

export const createExpense = async (expense) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('expenses')
    .insert({ ...expense, org_id: orgId, created_by: user?.id })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateExpense = async (id, updates) => {
  const { data, error } = await supabase
    .from('expenses')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteExpense = async (id) => {
  const { error } = await supabase.from('expenses').delete().eq('id', id);
  if (error) throw error;
};

// ── MANUAL REVENUE ───────────────────────────────────────────

export const getManualRevenue = async (startDate = null, endDate = null) => {
  const orgId = await getOrgId();
  return fetchAllPages(() => {
    let query = supabase
      .from('manual_revenue')
      .select('*')
      .eq('org_id', orgId)
      .order('date', { ascending: false });

    if (startDate) query = query.gte('date', startDate);
    if (endDate) query = query.lte('date', endDate);
    return query;
  });
};

export const createManualRevenue = async (entry) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('manual_revenue')
    .insert({ ...entry, org_id: orgId, created_by: user?.id })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateManualRevenue = async (id, updates) => {
  const { data, error } = await supabase
    .from('manual_revenue')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteManualRevenue = async (id) => {
  const { error } = await supabase.from('manual_revenue').delete().eq('id', id);
  if (error) throw error;
};

// ── SALES ───────────────────────────────────────────────────

export const createSale = async (sale, items) => {
  const orgId = await getOrgId();
  const { data: saleRow, error } = await supabase
    .from('sales')
    .insert({ ...sale, org_id: orgId })
    .select().single();
  if (error) throw error;

  if (items?.length) {
    const { error: itemsError } = await supabase.from('sale_items').insert(
      items.map(i => ({ ...i, sale_id: saleRow.id }))
    );
    if (itemsError) throw itemsError;
  }

  await decrementInventory(items || [], saleRow.id, 'sale');
  return saleRow;
};

export const getSales = async () => {
  return fetchAllPages(() =>
    supabase
      .from('sales')
      .select('*, sale_items(*), sale_payments(*), customers(id, full_name, phone, curp, email, profile_id)')
      .order('timestamp', { ascending: false })
  );
};

// ── ONLINE STORE ORDERS (POS) ──────────────────────────────
// Orders placed through place_store_order (website /tienda + customer app):
// sales with no shift, not voided, still to be picked up. POS-safe: no
// customers embed (pos role cannot read customers). Stock was already
// decremented by the RPC.
export const getActiveOnlineOrders = async () => {
  const { data, error } = await supabase
    .from('sales')
    .select('id, timestamp, patient_name, total, status, payment_method, sale_items(id, name, quantity, price)')
    .is('shift_id', null)
    .eq('voided', false)
    // Telesalud orders are already paid and are packed in /empaque, not here.
    .or('salesperson.is.null,salesperson.neq.Telesalud')
    .in('status', ['pending', 'processing', 'ready'])
    .order('timestamp', { ascending: true })
    .limit(100);
  if (error) throw error;
  return data || [];
};

// Optimistic guard on the current status so two cashiers can't act on the
// same order at once.
export const markOnlineOrderReady = async (id, currentStatus) => {
  const { data, error } = await supabase
    .from('sales')
    .update({ status: 'ready' })
    .eq('id', id)
    .eq('status', currentStatus)
    .is('shift_id', null)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('El pedido cambió de estado; recarga la lista.');
  return data;
};

// Customer paid at the counter: attach the order to the open shift with the
// payment method so closeShift counts it. No inventory change here.
export const completeOnlineOrderAtPos = async (id, currentStatus, { shiftId, paymentMethod, user }) => {
  if (!['cash', 'card'].includes(paymentMethod)) throw new Error('Método de pago no válido');
  const { data, error } = await supabase
    .from('sales')
    .update({
      status: 'completed',
      shift_id: shiftId,
      payment_method: paymentMethod,
      salesperson_id: user?.id || null,
      salesperson_name: user?.name || null,
    })
    .eq('id', id)
    .eq('status', currentStatus)
    .is('shift_id', null)
    .eq('voided', false)
    .select('id, total')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('El pedido cambió de estado; recarga la lista.');
  return data;
};

// True when the sale already took its stock at creation time (online store
// orders: place_store_order logs 'sale' movements referencing the sale).
export const saleStockAlreadyTaken = async (saleId) => {
  const { count, error } = await supabase
    .from('inventory_movements')
    .select('id', { count: 'exact', head: true })
    .eq('reference_id', saleId)
    .eq('type', 'sale');
  if (error) throw error;
  return (count || 0) > 0;
};

// POS-safe shift sales for the close-shift flow: no customers embed
// (pos/inventory roles cannot read the customers table).
export const getShiftSales = async (shiftId) => {
  return fetchAllPages(() =>
    supabase
      .from('sales')
      .select('*, sale_items(*), sale_payments(*)')
      .eq('shift_id', shiftId)
      .eq('voided', false)
      .order('timestamp', { ascending: false })
  );
};

// Recent sale ids for the returns folio lookup (pos-safe: no joins).
// The full record is then fetched with getSaleForReturnPos.
export const listRecentSaleIds = async (limit = 500) => {
  const { data, error } = await supabase
    .from('sales')
    .select('id')
    .order('timestamp', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
};

export const getRecentSales = async (locationId, limit = 10) => {
  const { data, error } = await supabase
    .from('sales')
    .select('*, sale_items(*)')
    .eq('location_id', locationId)
    .eq('voided', false)
    .order('timestamp', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data;
};

export const getSalesInRange = async (startDate, endDate) => {
  return fetchAllPages(() =>
    supabase
      .from('sales')
      .select('*, sale_items(*)')
      .eq('voided', false)
      .gte('timestamp', startDate)
      .lte('timestamp', endDate + 'T23:59:59')
      .order('timestamp', { ascending: false })
  );
};

export const getSalesSince = async (since) => {
  return fetchAllPages(() =>
    supabase
      .from('sales')
      .select('*, sale_payments(*)')
      .gte('timestamp', since)
      .order('timestamp', { ascending: false })
  );
};

export const voidSale = async (saleId, voidedByName, reason = null) => {
  const { data: sale, error: fetchError } = await supabase
    .from('sales')
    .select('*, sale_items(*)')
    .eq('id', saleId)
    .single();
  if (fetchError) throw fetchError;
  if (sale.voided) throw new Error('Venta ya fue anulada');

  // Servicios RNP (recargas / pagos / tarjetas de regalo) have no refunds
  // at the provider: voiding would refund money RNP already consumed.
  if ((sale.sale_items || []).some(i => i.rnp_op_id)) {
    throw new Error('Esta venta incluye servicios RNP (recargas/pagos/tarjetas), que no tienen devolución. Usa Devolución solo para los productos.');
  }

  // Membership-payment bookings (plan products in the 'membresias' department,
  // created by record_membership_payment) must not be voided here: voiding
  // removes the revenue row but leaves payments_made/visits/revisions intact,
  // so the books diverge. Refuse before making any change.
  const itemInventoryIds = (sale.sale_items || []).map(i => i.inventory_id).filter(Boolean);
  if (itemInventoryIds.length > 0) {
    const { data: itemProducts, error: deptError } = await supabase
      .from('inventory')
      .select('id, department')
      .in('id', itemInventoryIds);
    if (deptError) throw deptError;
    if ((itemProducts || []).some(p => p.department === 'membresias')) {
      throw new Error('Los pagos de membresía no se pueden anular desde aquí. Gestiona el reembolso en Stripe/PayPal según el procesador de la membresía.');
    }
  }

  await incrementInventory(
    sale.sale_items.map(i => ({ ...i, returnQty: i.quantity })),
    saleId,
    'void'
  );

  const { error } = await supabase.from('sales').update({
    voided: true,
    voided_by: voidedByName,
    voided_at: new Date().toISOString(),
    voided_reason: reason || null,
  }).eq('id', saleId);
  if (error) throw error;

  // Las recetas ligadas a esta venta se anulan en cascada por el trigger de
  // BD sales_void_cascade_trg (hereda voided_reason) — no anularlas aquí.

  // Give back any membership benefits this ticket consumed (visits and
  // revision usages). Non-fatal: the void itself already succeeded.
  if (sale.membership_id) {
    try {
      await supabase.rpc('restore_membership_sale_benefits', { p_sale_id: saleId });
    } catch (restoreErr) {
      console.warn('restore_membership_sale_benefits failed for sale', saleId, restoreErr);
    }
  }
};

// ── LOST SALES (Ventas Perdidas) ────────────────────────────
// Freeform log of sales lost because a product/service was
// unavailable. Independent of inventory on purpose — item_name
// values feed back as suggestions in the POS modal.

export const searchLostSaleItems = async (query = '', limit = 8) => {
  let q = supabase
    .from('lost_sales')
    .select('item_name')
    .order('created_at', { ascending: false })
    .limit(300);
  if (query.trim()) q = q.ilike('item_name', `%${query.trim()}%`);
  const { data, error } = await q;
  if (error) throw error;
  const seen = new Map();
  for (const row of data || []) {
    const key = row.item_name.trim().toLowerCase();
    if (!seen.has(key)) seen.set(key, row.item_name.trim());
    if (seen.size >= limit) break;
  }
  return [...seen.values()];
};

export const logLostSale = async ({ itemName, note = null, locationId = null }) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('lost_sales')
    .insert({
      org_id: orgId,
      location_id: locationId,
      item_name: itemName.trim(),
      note: note?.trim() || null,
      created_by: user?.id || null,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getLostSales = async ({ since, locationId } = {}) => {
  return fetchAllPages(() => {
    let q = supabase
      .from('lost_sales')
      .select('*, profiles(full_name), locations(name)')
      .order('created_at', { ascending: false });
    if (since) q = q.gte('created_at', since);
    if (locationId) q = q.eq('location_id', locationId);
    return q;
  });
};

export const deleteLostSale = async (id) => {
  const { error } = await supabase.from('lost_sales').delete().eq('id', id);
  if (error) throw error;
};

// ── RETURNS ─────────────────────────────────────────────────

// Flags used to decide return disposition (restock vs merma) and to badge
// items in the returns UI before staff confirms.
export const getInventoryFlags = async (ids) => {
  if (!ids?.length) return [];
  const { data, error } = await supabase
    .from('inventory')
    .select('id, requires_prescription, controlled_group')
    .in('id', ids);
  if (error) throw error;
  return data || [];
};

// The ONLY place a return restocks inventory. Rx meds and controlled
// substances (grupo II/III) never go back to sellable stock — they are
// recorded with disposition 'merma' (COFEPRIS); everything else restocks.
export const createReturn = async (returnRecord, items) => {
  const orgId = await getOrgId();
  const { data: ret, error } = await supabase
    .from('returns')
    .insert({ ...returnRecord, org_id: orgId })
    .select().single();
  if (error) throw error;

  const inventoryIds = [...new Set((items || []).map(i => i.inventory_id).filter(Boolean))];
  let flagsById = new Map();
  if (inventoryIds.length > 0) {
    const { data: invRows, error: invError } = await supabase
      .from('inventory')
      .select('id, requires_prescription, controlled_group, item_type')
      .in('id', inventoryIds);
    if (invError) throw invError;
    flagsById = new Map((invRows || []).map(r => [r.id, r]));
  }

  const itemsWithDisposition = (items || []).map(i => {
    const inv = i.inventory_id ? flagsById.get(i.inventory_id) : null;
    const disposition = inv && (inv.requires_prescription || inv.controlled_group) ? 'merma' : 'restock';
    return { ...i, disposition };
  });

  if (itemsWithDisposition.length) {
    const { error: itemsError } = await supabase
      .from('return_items')
      .insert(itemsWithDisposition.map(i => ({ ...i, return_id: ret.id })));
    if (itemsError) throw itemsError;
  }

  const restockItems = itemsWithDisposition.filter(i => i.disposition === 'restock');
  if (restockItems.length) {
    await incrementInventory(
      restockItems.map(i => ({ inventory_id: i.inventory_id, returnQty: i.return_qty, name: i.name })),
      ret.id,
      'return'
    );
  }

  const mermaCount = itemsWithDisposition.length - restockItems.length;
  return { ...ret, mermaCount, restockCount: restockItems.length };
};

export const getReturnsBySaleId = async (saleId) => {
  const { data } = await supabase
    .from('returns')
    .select('*, return_items(*)')
    .eq('original_sale_id', saleId);
  return data || [];
};

// ── CONTROLLED SUBSTANCES REGISTER (COFEPRIS foliada) ───────
// One row per controlled item sold; staff-only via RLS. org_id is
// stamped here so callers only pass the business fields.

export const createControlledRegisterRows = async (rows) => {
  if (!rows?.length) return [];
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('controlled_register')
    .insert(rows.map(r => ({ ...r, org_id: orgId })))
    .select();
  if (error) throw error;
  return data;
};

// ── SUPPLIERS ───────────────────────────────────────────────

export const getSuppliers = async () => {
  return fetchAllPages(() => supabase.from('suppliers').select('*').order('name'));
};

export const upsertSupplier = async (supplier) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('suppliers')
    .upsert({ ...supplier, org_id: orgId })
    .select().single();
  if (error) throw error;
  return data;
};

export const deleteSupplier = async (id) => {
  const { error } = await supabase.from('suppliers').delete().eq('id', id);
  if (error) throw error;
};

// ── PURCHASE ORDERS ─────────────────────────────────────────

export const getPurchaseOrders = async () => {
  return fetchAllPages(() =>
    supabase
      .from('purchase_orders')
      .select('*, purchase_order_items(*), suppliers(name)')
      .order('created_at', { ascending: false })
  );
};

export const createPurchaseOrder = async (po, items) => {
  const orgId = await getOrgId();
  const { data: poRow, error } = await supabase
    .from('purchase_orders')
    .insert({ ...po, org_id: orgId })
    .select().single();
  if (error) throw error;

  if (items?.length) {
    await supabase.from('purchase_order_items').insert(items.map(i => ({ ...i, po_id: poRow.id })));
  }
  return poRow;
};

export const updatePurchaseOrder = async (poId, updates, items) => {
  // Update PO header
  const { data: poRow, error } = await supabase
    .from('purchase_orders')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', poId)
    .select().single();
  if (error) throw error;

  // Replace items: delete old, insert new
  if (items) {
    await supabase.from('purchase_order_items').delete().eq('po_id', poId);
    if (items.length) {
      await supabase.from('purchase_order_items').insert(items.map(i => ({ ...i, po_id: poId })));
    }
  }
  return poRow;
};

export const receivePurchaseOrder = async (poId) => {
  const { data: po, error } = await supabase
    .from('purchase_orders')
    .select('*, purchase_order_items(*)')
    .eq('id', poId)
    .single();
  if (error) throw error;

  // Increment inventory for matching items by name
  for (const item of po.purchase_order_items) {
    const { data: inv } = await supabase
      .from('inventory')
      .select('id, quantity, name')
      .ilike('name', item.medicine_name)
      .single();
    if (inv) {
      const newQty = inv.quantity + item.quantity;
      await supabase.from('inventory').update({
        quantity: newQty,
        cost: item.unit_cost,
        updated_at: new Date().toISOString(),
      }).eq('id', inv.id);
      
      // Log purchase movement
      await logInventoryMovement({
        inventory_id: inv.id,
        type: 'purchase',
        quantity_change: item.quantity,
        previous_quantity: inv.quantity,
        new_quantity: newQty,
        reference_id: poId,
        reference_type: 'purchase_order',
        reason: `Recepción OC: ${item.medicine_name}`,
      });
    }
  }

  const { data: updated, error: updateError } = await supabase
    .from('purchase_orders')
    .update({ status: 'received', received_at: new Date().toISOString() })
    .eq('id', poId)
    .select().single();
  if (updateError) throw updateError;
  return updated;
};

// ── AUDIT LOG ───────────────────────────────────────────────

export const writeAuditLog = async ({ action, userName, userRole, locationId, details, orgId }) => {
  const { data: { user } } = await supabase.auth.getUser();
  // The error is returned (not thrown) so fire-and-forget callers like
  // logAudit can detect and retry a dropped audit write.
  const { error } = await supabase.from('audit_log').insert({
    org_id: orgId,
    user_id: user?.id || null,
    user_name: userName,
    user_role: userRole,
    location_id: locationId || null,
    action,
    details,
  });
  if (error) {
    console.error('writeAuditLog failed:', error);
    return error;
  }
  return null;
};

export const getAuditLog = async () => {
  const { data, error } = await supabase
    .from('audit_log')
    .select('*')
    .order('timestamp', { ascending: false })
    .limit(2000);
  if (error) throw error;
  return data;
};

// ── INVENTORY BATCH MANAGEMENT ───────────────────────────────

export const getInventoryWithBatches = async (locationId = null) => {
  return fetchAllPages(() => {
    let query = supabase
      .from('inventory')
      .select('*, suppliers(name)')
      .order('expiration_date', { ascending: true })
      .order('created_at', { ascending: true });

    if (locationId) query = query.eq('location_id', locationId);
    return query;
  });
};

export const addInventoryBatch = async (batch) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('inventory')
    .insert({ ...batch, org_id: orgId })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const bulkInsertInventory = async (rows) => {
  const orgId = await getOrgId();
  const BATCH_SIZE = 500;
  let inserted = 0;
  const errors = [];

  const now = new Date().toISOString();
  const rowsWithOrg = rows.map((r) => ({
    ...r,
    org_id: orgId,
    updated_at: now,
  }));

  for (let i = 0; i < rowsWithOrg.length; i += BATCH_SIZE) {
    const batch = rowsWithOrg.slice(i, i + BATCH_SIZE);
    const { error } = await supabase.from('inventory').insert(batch);
    if (error) {
      errors.push({ batchIndex: i / BATCH_SIZE, error });
    } else {
      inserted += batch.length;
    }
  }

  return { inserted, errors };
};

// Delete ALL inventory for the org (optionally scoped to a location).
// Used by CSV import "replace" mode.
export const deleteAllInventory = async (locationId = null) => {
  const orgId = await getOrgId();
  let query = supabase.from('inventory').delete().eq('org_id', orgId);
  if (locationId) {
    query = query.eq('location_id', locationId);
  } else {
    query = query.is('location_id', null);
  }
  const { error } = await query;
  if (error) throw error;
};

// ── STOCK ADJUSTMENTS ────────────────────────────────────────

export const createStockAdjustment = async (adjustment) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  
  // Get current profile for name
  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name')
    .eq('id', user.id)
    .single();
  
  const { data, error } = await supabase
    .from('stock_adjustments')
    .insert({
      ...adjustment,
      org_id: orgId,
      adjusted_by: user?.id,
      adjusted_by_name: profile?.full_name || user?.email,
    })
    .select()
    .single();
  
  if (error) throw error;
  
  // Update inventory quantity
  const { error: updateError } = await supabase
    .from('inventory')
    .update({ 
      quantity: adjustment.new_quantity,
      updated_at: new Date().toISOString(),
    })
    .eq('id', adjustment.inventory_id);
  
  if (updateError) throw updateError;
  
  // Log unified movement
  await logInventoryMovement({
    inventory_id: adjustment.inventory_id,
    type: 'adjustment',
    quantity_change: adjustment.new_quantity - adjustment.previous_quantity,
    previous_quantity: adjustment.previous_quantity,
    new_quantity: adjustment.new_quantity,
    reference_id: data?.id,
    reference_type: 'stock_adjustment',
    user_name: profile?.full_name || user?.email,
    reason: adjustment.reason,
  });
  
  return data;
};

export const getStockAdjustments = async (inventoryId = null) => {
  return fetchAllPages(() => {
    let query = supabase
      .from('stock_adjustments')
      .select('*')
      .order('created_at', { ascending: false });

    if (inventoryId) query = query.eq('inventory_id', inventoryId);
    return query;
  });
};

// ── TAX SETTINGS ─────────────────────────────────────────────

export const getTaxSettingsDb = async () => {
  const orgId = await getOrgId();
  const { data } = await supabase.from('tax_settings').select('*').eq('org_id', orgId).single();
  return data || { iva_enabled: true, iva_rate: 16 };
};

export const saveTaxSettingsDb = async (settings) => {
  const orgId = await getOrgId();
  const { error } = await supabase
    .from('tax_settings')
    .upsert({
      org_id: orgId,
      iva_enabled: settings.ivaEnabled,
      iva_rate: settings.ivaRate,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'org_id' });
  if (error) throw error;
};

// ── BANK ACCOUNTS ────────────────────────────────────────────

export const getBankAccounts = async () => {
  const { data, error } = await supabase
    .from('bank_accounts')
    .select('*')
    .eq('is_active', true)
    .order('is_default', { ascending: false });
  if (error) throw error;
  return data || [];
};

export const createBankAccount = async (account) => {
  const orgId = await getOrgId();
  
  // If this is the first account or marked as default, handle defaults
  if (account.is_default) {
    await supabase.from('bank_accounts')
      .update({ is_default: false })
      .eq('org_id', orgId);
  }
  
  const { data, error } = await supabase
    .from('bank_accounts')
    .insert({ ...account, org_id: orgId })
    .select().single();
  if (error) throw error;
  return data;
};

export const updateBankAccount = async (id, updates) => {
  const orgId = await getOrgId();
  
  // Handle default flag
  if (updates.is_default) {
    await supabase.from('bank_accounts')
      .update({ is_default: false })
      .eq('org_id', orgId);
  }
  
  const { data, error } = await supabase
    .from('bank_accounts')
    .update(updates)
    .eq('id', id)
    .select().single();
  if (error) throw error;
  return data;
};

export const deleteBankAccount = async (id) => {
  const { error } = await supabase
    .from('bank_accounts')
    .update({ is_active: false })
    .eq('id', id);
  if (error) throw error;
};

// ── SPLIT PAYMENTS ───────────────────────────────────────────

export const createSaleWithPayments = async (sale, items, payments) => {
  const orgId = await getOrgId();
  // Resolve the session user once up front (getSession is a local read) and
  // pass it down so the inventory work doesn't re-resolve auth per item.
  const { data: { session } } = await supabase.auth.getSession();
  const sessionUser = session?.user || null;

  // Create the sale
  const { data: saleRow, error } = await supabase
    .from('sales')
    .insert({ ...sale, org_id: orgId, is_split_payment: payments.length > 1 })
    .select().single();
  if (error) throw error;

  // Create sale items
  if (items?.length) {
    const { error: itemsError } = await supabase.from('sale_items').insert(
      items.map(i => ({ ...i, sale_id: saleRow.id }))
    );
    if (itemsError) throw itemsError;
  }

  // Create payment records
  if (payments?.length) {
    const { error: paymentsError } = await supabase.from('sale_payments').insert(
      payments.map(p => ({ ...p, sale_id: saleRow.id }))
    );
    if (paymentsError) throw paymentsError;
  }

  // Update inventory
  await decrementInventory(items || [], saleRow.id, 'sale', sessionUser);

  return saleRow;
};

// ── PRESCRIPTIONS (COFEPRIS) ─────────────────────────────────

export const createPrescription = async (prescription) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  
  const { data, error } = await supabase
    .from('prescriptions')
    .insert({
      ...prescription,
      org_id: orgId,
      created_by: user?.id,
    })
    .select().single();
  if (error) throw error;
  return data;
};

export const getPrescriptions = async (filters = {}) => {
  return fetchAllPages(() => {
    let query = supabase
      .from('prescriptions')
      .select('*, sales(timestamp, total)')
      .order('created_at', { ascending: false });

    if (filters.startDate) {
      query = query.gte('prescription_date', filters.startDate);
    }
    if (filters.endDate) {
      query = query.lte('prescription_date', filters.endDate);
    }
    if (filters.isVoided !== undefined) {
      query = query.eq('is_voided', filters.isVoided);
    }
    return query;
  });
};

export const voidPrescription = async (prescriptionId, voidedBy) => {
  const { error } = await supabase
    .from('prescriptions')
    .update({
      is_voided: true,
      voided_at: new Date().toISOString(),
      voided_by: voidedBy,
    })
    .eq('id', prescriptionId);
  if (error) throw error;
};

// ── CUSTOMERS ────────────────────────────────────────────────

export const getCustomers = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('customers')
      .select('*')
      .eq('org_id', orgId)
      .order('full_name')
  );
};

export const getCustomerById = async (id) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('customers')
    .select('*')
    .eq('id', id)
    .eq('org_id', orgId)
    .single();
  if (error) throw error;
  return data;
};

export const searchCustomers = async (query) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('customers')
    .select('*')
    .eq('org_id', orgId)
    .or(`full_name.ilike.%${query}%,phone.ilike.%${query}%,curp.ilike.%${query}%`)
    .order('full_name')
    .limit(20);
  if (error) throw error;
  return data || [];
};

export const createCustomer = async (customer) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('customers')
    .insert({ ...customer, org_id: orgId })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateCustomer = async (id, updates) => {
  const { data, error } = await supabase
    .from('customers')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteCustomer = async (id) => {
  const { error } = await supabase.from('customers').delete().eq('id', id);
  if (error) throw error;
};

export const getCustomersForSync = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('customers')
      .select('*')
      .eq('org_id', orgId)
      .order('full_name')
  );
};

// ── POS SELF-SERVICE RPCs (R2-14) ────────────────────────────
// Narrow security-definer surfaces so pos/inventory roles never read
// customers or other clinical tables directly. Direct-access functions
// above stay for admin/doctor (clinical) callers.

export const searchCustomersPos = async (query) => {
  const { data, error } = await supabase.rpc('pos_search_customers', { p_query: query });
  if (error) throw error;
  return data || [];
};

export const createCustomerPos = async ({ full_name, phone, email, curp, date_of_birth, guardian_name, guardian_relationship } = {}) => {
  const { data, error } = await supabase.rpc('pos_create_customer', {
    p_full_name: full_name,
    p_phone: phone || null,
    p_email: email || null,
    p_curp: curp || null,
    p_date_of_birth: date_of_birth || null,
    p_guardian_name: guardian_name || null,
    p_guardian_relationship: guardian_relationship || null,
  });
  if (error) throw error;
  return data?.[0] || null;
};

// Flat RPC rows are mapped back to the embedded shape POS components
// already consume (customers{...} / profiles{...}).
export const searchPrescriptionsPos = async (query) => {
  const { data, error } = await supabase.rpc('pos_search_prescriptions', { p_query: query });
  if (error) throw error;
  return (data || []).map((row) => {
    const {
      customer_full_name, customer_phone, customer_height, customer_weight,
      doctor_full_name, ...rx
    } = row;
    return {
      ...rx,
      customers: (customer_full_name || customer_phone)
        ? { full_name: customer_full_name, phone: customer_phone, height: customer_height, weight: customer_weight }
        : null,
      profiles: doctor_full_name ? { full_name: doctor_full_name } : null,
    };
  });
};

export const searchMembershipsPos = async (term) => {
  const { data, error } = await supabase.rpc('pos_search_memberships', { p_term: term });
  if (error) throw error;
  return data || [];
};

export const getMembershipByIdPos = async (id) => {
  const { data, error } = await supabase.rpc('pos_get_membership', { p_id: id });
  if (error) throw error;
  return data || null;
};

export const getSaleForReturnPos = async (saleId) => {
  const { data, error } = await supabase.rpc('pos_get_sale_for_return', { p_sale_id: saleId });
  if (error) throw error;
  return data || null;
};

// ── ARCO REQUESTS (R2-22, LFPDPPP) ───────────────────────────
// Admin-only register of access/rectification/cancellation/opposition/
// revocation requests from data subjects.

export const getArcoRequests = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('arco_requests')
      .select('*, customers(full_name, email, phone)')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
  );
};

export const updateArcoRequest = async (id, updates) => {
  const { data, error } = await supabase
    .from('arco_requests')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};


// ── DOCTOR PORTAL ───────────────────────────────────────────

const getUserId = async () => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('No autenticado');
  return user.id;
};

// ── APPOINTMENTS ────────────────────────────────────────────

export const getAppointments = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('appointments')
      .select('*, customers(id, full_name, phone, curp, date_of_birth, profile_id), profiles!appointments_doctor_id_fkey(full_name)')
      .eq('org_id', orgId)
      .order('appointment_date', { ascending: true })
  );
};

export const getAppointmentsByDoctor = async (doctorId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('appointments')
      .select('*, customers(full_name, phone, curp, date_of_birth)')
      .eq('org_id', orgId)
      .eq('doctor_id', doctorId)
      .order('appointment_date', { ascending: true })
  );
};

// Full agenda of one patient across all doctors (expediente export, NOM-024 6.6.6)
export const getAppointmentsByCustomer = async (customerId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('appointments')
      .select('*, profiles!appointments_doctor_id_fkey(full_name)')
      .eq('org_id', orgId)
      .eq('customer_id', customerId)
      .order('appointment_date', { ascending: false })
  );
};

export const createAppointment = async (appointment) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('appointments')
    .insert({ ...appointment, org_id: orgId })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateAppointment = async (id, updates) => {
  const { data, error } = await supabase
    .from('appointments')
    .update(updates)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteAppointment = async (id) => {
  const { error } = await supabase.from('appointments').delete().eq('id', id);
  if (error) throw error;
};

// Confirms a video appointment via the video-room edge function.
// The function validates payment/membership, creates the Daily.co room,
// sets meeting_url + status='confirmed' and returns { meeting_url, status, visits_remaining }.
// Throws Error with the function's message (e.g. 'Pago requerido…', 'Sin visitas disponibles…').
export const confirmVideoAppointment = async (appointmentId) => {
  const { data, error } = await supabase.functions.invoke('video-room', {
    body: { appointment_id: appointmentId },
  });
  if (error) {
    let message = 'No se pudo crear la sala de video';
    try {
      const body = await error?.context?.json();
      message = body?.error || body?.message || message;
    } catch { /* keep default message */ }
    throw new Error(message);
  }
  if (data?.error) throw new Error(data.error);
  return data;
};

// ── DOCTOR SHIFTS (clock-in/clock-out) ──────────────────────
// A doctor_shifts row with clock_out_at IS NULL = doctor is on shift.
// Doctors can only insert/update their own rows (RLS); all org staff
// can read who is on shift (needed for the coverage view).

export const getActiveDoctorShift = async (doctorId) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('doctor_shifts')
    .select('*')
    .eq('org_id', orgId)
    .eq('doctor_id', doctorId)
    .is('clock_out_at', null)
    .order('clock_in_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
};

export const clockInDoctor = async (doctorId) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('doctor_shifts')
    .insert({ org_id: orgId, doctor_id: doctorId })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const clockOutDoctor = async (shiftId) => {
  const { data, error } = await supabase
    .from('doctor_shifts')
    .update({ clock_out_at: new Date().toISOString() })
    .eq('id', shiftId)
    .select()
    .single();
  if (error) throw error;
  return data;
};

// profile ids of every doctor currently on shift in this org
export const getClockedInDoctorIds = async () => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('doctor_shifts')
    .select('doctor_id')
    .eq('org_id', orgId)
    .is('clock_out_at', null);
  if (error) throw error;
  return [...new Set((data || []).map(r => r.doctor_id))];
};

// Doctor id → display name map via the public RPC (RLS-safe for staff)
export const getOrgDoctorNames = async () => {
  const orgId = await getOrgId();
  const { data, error } = await supabase.rpc('get_public_doctors', { p_org_id: orgId });
  if (error) throw error;
  return Object.fromEntries((data || []).map(d => [d.id, d.full_name]));
};

// ── CONSULTA QUEUE & COVERAGE ───────────────────────────────
// Salon-style: unassigned in-person citas (doctor_id null) are free
// to grab; citas of doctors who are not clocked in can be taken over.

export const getOrgAppointmentsForDate = async (day = new Date()) => {
  const orgId = await getOrgId();
  const start = new Date(day); start.setHours(0, 0, 0, 0);
  const end = new Date(day); end.setHours(23, 59, 59, 999);
  const { data, error } = await supabase
    .from('appointments')
    .select('*, customers(full_name, phone)')
    .eq('org_id', orgId)
    .gte('appointment_date', start.toISOString())
    .lte('appointment_date', end.toISOString())
    .in('status', ['pending', 'confirmed', 'in_consulta'])
    .order('appointment_date', { ascending: true });
  if (error) throw error;
  return data || [];
};

// Safety net: consultas abandoned in_consulta > 24 h (any date). Draftless
// ones never auto-finalize, so the citas queue surfaces them for recovery.
export const getStuckConsultas = async () => {
  const orgId = await getOrgId();
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('appointments')
    .select('*, customers(full_name, phone)')
    .eq('org_id', orgId)
    .eq('status', 'in_consulta')
    .not('consulta_started_at', 'is', null)
    .lt('consulta_started_at', cutoff)
    .order('consulta_started_at', { ascending: true });
  if (error) throw error;
  return data || [];
};

// Empezar Consulta: confirmed → in_consulta (two-step; ends in PostVisitDialog)
export const startConsulta = async (id) => {
  return updateAppointment(id, {
    status: 'in_consulta',
    consulta_started_at: new Date().toISOString(),
  });
};

// Claim an unassigned queue cita (doctor_id null → me)
export const claimAppointment = async (id, doctorId) => {
  return updateAppointment(id, { doctor_id: doctorId });
};

// Take over a cita from a doctor who is not clocked in
export const takeoverAppointment = async (id, newDoctorId, originalDoctorId) => {
  return updateAppointment(id, {
    doctor_id: newDoctorId,
    original_doctor_id: originalDoctorId,
    taken_over_by: newDoctorId,
    taken_over_at: new Date().toISOString(),
  });
};

// Staff cancellation with membership-visit refund (server-side RPC).
// Returns { cancelled: true, visit_refunded: boolean }.
export const cancelAppointmentStaff = async (id, reason) => {
  const { data, error } = await supabase.rpc('cancel_appointment_staff', {
    p_appointment_id: id,
    p_reason: reason || null,
  });
  if (error) throw error;
  return data;
};


// ── PREORDERS ───────────────────────────────────────────────

export const getPreorders = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('preorders')
      .select('*, customers(id, full_name, profile_id), inventory(name, price, quantity)')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
  );
};

export const getPreordersByDoctor = async (doctorId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('preorders')
      .select('*, customers(full_name), inventory(name, price, quantity)')
      .eq('org_id', orgId)
      .eq('doctor_id', doctorId)
      .order('created_at', { ascending: false })
  );
};

export const createPreorder = async (preorder) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('preorders')
    .insert({ ...preorder, org_id: orgId })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updatePreorderStatus = async (id, status) => {
  const { data, error } = await supabase
    .from('preorders')
    .update({ status })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

// ── MEDICAL NOTES ───────────────────────────────────────────

export const getMedicalNotesByCustomer = async (customerId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('medical_notes')
      .select('*, profiles(full_name)')
      .eq('org_id', orgId)
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false })
  );
};

export const getMedicalNotesByDoctor = async (doctorId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('medical_notes')
      .select('*, customers(full_name)')
      .eq('org_id', orgId)
      .eq('doctor_id', doctorId)
      .order('created_at', { ascending: false })
  );
};

export const getMedicalNoteByAppointment = async (appointmentId) => {
  const { data, error } = await supabase
    .from('medical_notes')
    .select('*')
    .eq('appointment_id', appointmentId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data || null;
};

export const createMedicalNote = async (note) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('medical_notes')
    .insert({ ...note, org_id: orgId })
    .select()
    .single();
  if (error) throw error;
  return data;
};

// ── DOCTOR CUSTOMERS ────────────────────────────────────────

export const getCustomersForDoctor = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('customers')
      .select('*')
      .eq('org_id', orgId)
      .order('full_name')
  );
};

export const getCustomerPurchaseHistory = async (customerId) => {
  const { data, error } = await supabase
    .from('sales')
    .select('*, sale_items(*)')
    .eq('customer_id', customerId)
    .eq('voided', false)
    .order('timestamp', { ascending: false })
    .limit(20);
  if (error) throw error;
  return data || [];
};

export const getCustomerMedicalNoteCount = async (customerId) => {
  const { count, error } = await supabase
    .from('medical_notes')
    .select('*', { count: 'exact', head: true })
    .eq('customer_id', customerId);
  if (error) throw error;
  return count || 0;
};

// ── DOCTOR DASHBOARD STATS ──────────────────────────────────

export const getDoctorDashboardStats = async (doctorId) => {
  const orgId = await getOrgId();
  const today = new Date().toISOString().split('T')[0];

  // Independent count queries — fire in parallel. Supabase resolves with
  // { count, error } (never rejects), so a failed count degrades to 0
  // exactly like the old sequential version.
  const [apptRes, customerRes, rxRes, upcomingRes] = await Promise.all([
    supabase
      .from('appointments')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .eq('doctor_id', doctorId)
      .gte('appointment_date', `${today}T00:00:00`)
      .lte('appointment_date', `${today}T23:59:59`),
    supabase
      .from('customers')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', orgId),
    supabase
      .from('prescriptions')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .eq('doctor_id', doctorId)
      .eq('status', 'active'),
    supabase
      .from('appointments')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .eq('doctor_id', doctorId)
      .gte('appointment_date', `${today}T00:00:00`)
      .in('status', ['pending', 'confirmed']),
  ]);

  return {
    appointmentsToday: apptRes.count || 0,
    totalCustomers: customerRes.count || 0,
    activePrescriptions: rxRes.count || 0,
    upcomingAppointments: upcomingRes.count || 0,
  };
};

// ── CONSULTA NOTES (NOM-004 structured, append-only) ────────
// Notes are immutable rows; "editing" inserts a new row with
// replaces_id pointing at the previous version.

export const createConsultaNote = async (note) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('consulta_notes')
    .insert({ ...note, org_id: orgId, created_by: user?.id })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getConsultaNotesByAppointment = async (appointmentId) => {
  const { data, error } = await supabase
    .from('consulta_notes')
    .select('*, profiles:doctor_id(full_name)')
    .eq('appointment_id', appointmentId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
};

export const getConsultaNotesByCustomer = async (customerId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('consulta_notes')
      .select('*, profiles:doctor_id(full_name)')
      .eq('org_id', orgId)
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false })
  );
};

// ── HISTORIA CLÍNICA DE PRIMERA VEZ (NOM-004 6.1, append-only) ──
// One row per patient; a DB trigger rejects the first nota de evolución
// when neither this nor a prior consulta note exists.

// The historia is versioned (append-only): updates insert a new row with
// replaces_id pointing at the previous version. The "current" historia is
// the latest version.
export const getHistoriaClinica = async (customerId) => {
  const { data, error } = await supabase
    .from('historia_clinica')
    .select('*, profiles:doctor_id(full_name)')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data || null;
};

export const getHistoriaClinicaVersions = async (customerId) => {
  const { data, error } = await supabase
    .from('historia_clinica')
    .select('*, profiles:doctor_id(full_name)')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
};

export const createHistoriaClinica = async (historia) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('historia_clinica')
    .insert({ ...historia, org_id: orgId, doctor_id: user?.id, created_by: user?.id })
    .select()
    .single();
  if (error) throw error;
  return data;
};

// First-time gate (R2-19): the patient needs the historia clínica before the
// first nota de evolución. Walk-ins (customerId null) are exempt.
export const needsHistoriaClinica = async (customerId) => {
  if (!customerId) return false;
  const [notesRes, historiaRes] = await Promise.all([
    supabase
      .from('consulta_notes')
      .select('*', { count: 'exact', head: true })
      .eq('customer_id', customerId),
    supabase
      .from('historia_clinica')
      .select('id')
      .eq('customer_id', customerId)
      .limit(1)
      .maybeSingle(),
  ]);
  if (notesRes.error) throw notesRes.error;
  if (historiaRes.error) throw historiaRes.error;
  return (notesRes.count || 0) === 0 && !historiaRes.data;
};

// ── BORRADORES (consulta / historia) ─────────────────────────────────────
// Working copies while a consulta or historia capture is in progress. They
// are NOT part of the legal expediente: mutable, excluded from exports, and
// deleted on finalize. A pg_cron job finalizes consulta drafts 24 h after
// the first save (finalize_expired_consulta_drafts).

export const getConsultaDraft = async (appointmentId) => {
  const { data, error } = await supabase
    .from('consulta_drafts')
    .select('*')
    .eq('appointment_id', appointmentId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
};

export const saveConsultaDraft = async ({ appointmentId, customerId, doctorId, payload }) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('consulta_drafts')
    .upsert({
      appointment_id: appointmentId,
      customer_id: customerId,
      doctor_id: doctorId,
      org_id: orgId,
      payload,
      // A human touch clears a previous auto-finalize failure so the cron
      // retries on its next run.
      finalize_error: null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'appointment_id' })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteConsultaDraft = async (appointmentId) => {
  const { error } = await supabase
    .from('consulta_drafts')
    .delete()
    .eq('appointment_id', appointmentId);
  if (error) throw error;
};

// appointment_id → draft row, for the "Borrador" badge on the citas list
export const getConsultaDraftsMap = async () => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('consulta_drafts')
    .select('appointment_id, created_at, updated_at, finalize_error')
    .eq('org_id', orgId);
  if (error) throw error;
  const map = {};
  (data || []).forEach((r) => { map[r.appointment_id] = r; });
  return map;
};

export const getHistoriaDraft = async (customerId) => {
  const { data, error } = await supabase
    .from('historia_drafts')
    .select('*')
    .eq('customer_id', customerId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
};

export const saveHistoriaDraft = async ({ customerId, doctorId, payload }) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('historia_drafts')
    .upsert({
      customer_id: customerId,
      doctor_id: doctorId,
      org_id: orgId,
      payload,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'customer_id' })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteHistoriaDraft = async (customerId) => {
  const { error } = await supabase
    .from('historia_drafts')
    .delete()
    .eq('customer_id', customerId);
  if (error) throw error;
};

export const getConsultaNotesByDoctor = async (doctorId, { from = null, to = null } = {}) => {
  const orgId = await getOrgId();
  return fetchAllPages(() => {
    let query = supabase
      .from('consulta_notes')
      .select('*')
      .eq('org_id', orgId)
      .eq('doctor_id', doctorId)
      .order('created_at', { ascending: false });
    if (from) query = query.gte('created_at', from);
    if (to) query = query.lte('created_at', to);
    return query;
  });
};

// ── CIE-10 CATALOG ──────────────────────────────────────────

export const searchCie10 = async (query, limit = 15) => {
  const q = (query || '').trim();
  if (q.length < 2) return [];
  const { data, error } = await supabase
    .from('cie10_codes')
    .select('code, description, chapter')
    .or(`code.ilike.${q}%,description.ilike.%${q}%`)
    .order('code')
    .limit(limit);
  if (error) throw error;
  return data || [];
};

// ── MEDICAL HISTORY VERSIONS ────────────────────────────────

export const saveMedicalHistoryVersion = async ({ customerId, snapshot, changeSummary = null }) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('medical_history_versions')
    .insert({ org_id: orgId, customer_id: customerId, snapshot, change_summary: changeSummary, changed_by: user?.id })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getMedicalHistoryVersions = async (customerId) => {
  const { data, error } = await supabase
    .from('medical_history_versions')
    .select('id, change_summary, changed_by, created_at, profiles:changed_by(full_name)')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw error;
  return data || [];
};

// ── CONSENT DOCUMENTS ───────────────────────────────────────

export const createConsentDocument = async (doc) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('consent_documents')
    .insert({ ...doc, org_id: orgId, created_by: user?.id })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getConsentDocuments = async (customerId) => {
  const { data, error } = await supabase
    .from('consent_documents')
    .select('*')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
};

// Required signed consents before any clinical note/receta is saved for a
// registered patient (R2-35: in-person consultas had no consent gate).
export const REQUIRED_CONSENT_TYPES = ['privacidad', 'general', 'teleconsulta', 'firma_electronica'];

// Returns the list of REQUIRED_CONSENT_TYPES with no signed consent_document
// yet — an empty array means the patient is fully covered. Clinical staff
// (doctor/nurse roles) can read consent_documents per RLS.
export const hasAllConsentsSigned = async (customerId) => {
  if (!customerId) return [...REQUIRED_CONSENT_TYPES];
  const { data, error } = await supabase
    .from('consent_documents')
    .select('type')
    .eq('customer_id', customerId)
    .eq('status', 'signed')
    .in('type', REQUIRED_CONSENT_TYPES);
  if (error) throw error;
  const signed = new Set((data || []).map(r => r.type));
  return REQUIRED_CONSENT_TYPES.filter(t => !signed.has(t));
};

// Org-wide list for the admin "Consentimientos" page (staff RLS policy).
export const getAllConsentDocuments = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('consent_documents')
      .select('*, customers(full_name, email)')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
  );
};

export const updateConsentStatus = async (id, { status, signer_name = null, recorded_by_name = null }) => {
  const updates = { status, signer_name, signed_at: status === 'signed' ? new Date().toISOString() : null };
  // Staff member who collected the signature in person (portal flow). Null on
  // kiosk/app signatures, which carry their own IP/UA attribution instead.
  if (recorded_by_name) updates.recorded_by_name = recorded_by_name;
  const { data, error } = await supabase
    .from('consent_documents')
    .update(updates)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

// ── PATIENT ATTACHMENTS (customer_documents + storage) ──────

export const getCustomerDocuments = async (customerId) => {
  const { data, error } = await supabase
    .from('customer_documents')
    .select('*')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
};

export const uploadPatientDocument = async (customerId, file, { documentType = 'otro', notes = null } = {}) => {
  const orgId = await getOrgId();
  const path = `${orgId}/${customerId}/${Date.now()}_${file.name}`;
  const { error: upErr } = await supabase.storage
    .from('patient-documents')
    .upload(path, file);
  if (upErr) throw upErr;
  const { data, error } = await supabase
    .from('customer_documents')
    .insert({ org_id: orgId, customer_id: customerId, document_type: documentType, file_url: path, notes, status: 'approved' })
    .select()
    .single();
  if (error) throw error;
  return data;
};

// Bucket is private — generate a short-lived signed URL for viewing
export const getPatientDocumentUrl = async (path) => {
  const { data, error } = await supabase.storage
    .from('patient-documents')
    .createSignedUrl(path, 3600);
  if (error) throw error;
  return data?.signedUrl;
};

// ── NURSE PRE-CONSULTA VITALS ───────────────────────────────

export const saveNurseVitals = async (appointmentId, vitals, recordedBy = null, nurseName = null) => {
  const { data, error } = await supabase
    .from('appointments')
    .update({ nurse_vitals: vitals, nurse_vitals_by: recordedBy, nurse_vitals_by_name: nurseName })
    .eq('id', appointmentId)
    .select()
    .single();
  if (error) throw error;
  return data;
};

// ── RECETA ELECTRONIC SIGNATURE ─────────────────────────────

export const signPrescription = async (id, { signed_payload, signature, signer_cert_serial, signed_at }) => {
  const { data, error } = await supabase
    .from('prescriptions')
    .update({ signed_payload, signature, signer_cert_serial, signed_at })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

// ── DOCTOR E.FIRMA (FIEL) ───────────────────────────────────
// Only the public certificate is stored (RLS: each doctor sees only their own
// row). The .key never leaves the doctor's device — see src/lib/efirma.js.

export const getMyEfirma = async () => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from('doctor_efirma')
    .select('*')
    .eq('profile_id', user.id)
    .maybeSingle();
  if (error) throw error;
  return data;
};

export const saveMyEfirma = async ({ cer_base64, cert_serial }) => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('No autenticado');
  const { data, error } = await supabase
    .from('doctor_efirma')
    .upsert({
      profile_id: user.id,
      cer_base64,
      cert_serial,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'profile_id' })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteMyEfirma = async () => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('No autenticado');
  const { error } = await supabase
    .from('doctor_efirma')
    .delete()
    .eq('profile_id', user.id);
  if (error) throw error;
};


// ── DOCTOR PROFILES ─────────────────────────────────────────

export const getDoctorProfile = async (profileId) => {
  console.log('[getDoctorProfile] profileId:', profileId);
  const { data, error } = await supabase
    .from('doctor_profiles')
    .select('*, profiles(full_name, email)')
    .eq('profile_id', profileId)
    .maybeSingle();
  if (error) {
    console.error('[getDoctorProfile] error:', error);
    throw error;
  }
  return data;
};

export const getDoctorUsersWithProfiles = async () => {
  const orgId = await getOrgId();
  console.log('[getDoctorUsersWithProfiles] orgId:', orgId);

  // Try explicit select (includes email). If the email column does not exist yet
  // (migration not run), fall back to * so the page does not crash.
  let query = supabase
    .from('profiles')
    .select('id, full_name, email, role, org_id, location_id, created_at, doctor_profiles(*)')
    .eq('org_id', orgId)
    .eq('role', 'doctor')
    .order('full_name');

  let { data, error } = await query;

  if (error?.message?.includes('email') && error.message.includes('does not exist')) {
    console.warn('[getDoctorUsersWithProfiles] email column missing, falling back to *');
    const fallback = await supabase
      .from('profiles')
      .select('*, doctor_profiles(*)')
      .eq('org_id', orgId)
      .eq('role', 'doctor')
      .order('full_name');
    data = fallback.data;
    error = fallback.error;
  }

  if (error) {
    console.error('[getDoctorUsersWithProfiles] error:', error);
    throw error;
  }
  console.log('[getDoctorUsersWithProfiles] rows:', data?.length || 0);
  return data || [];
};

export const upsertDoctorProfile = async (profileId, data) => {
  console.log('[upsertDoctorProfile] profileId:', profileId);

  // 1. Check if row already exists
  const { data: existing, error: findError } = await supabase
    .from('doctor_profiles')
    .select('id')
    .eq('profile_id', profileId)
    .maybeSingle();

  if (findError) {
    console.error('[upsertDoctorProfile] find error:', findError);
    throw findError;
  }

  console.log('[upsertDoctorProfile] existing row:', existing);

  if (existing?.id) {
    // 2. UPDATE existing row
    const { error: updateError } = await supabase
      .from('doctor_profiles')
      .update(data)
      .eq('id', existing.id);
    if (updateError) {
      console.error('[upsertDoctorProfile] update error:', updateError);
      throw updateError;
    }
    console.log('[upsertDoctorProfile] updated row id:', existing.id);
  } else {
    // 3. INSERT new row
    const { error: insertError } = await supabase
      .from('doctor_profiles')
      .insert({ profile_id: profileId, ...data });
    if (insertError) {
      console.error('[upsertDoctorProfile] insert error:', insertError);
      throw insertError;
    }
    console.log('[upsertDoctorProfile] inserted new row for profile_id:', profileId);
  }
};

// ── SUPPLIER PRODUCTS ───────────────────────────────────────

export const getSupplierProducts = async (supplierId = null) => {
  return fetchAllPages(() => {
    let query = supabase
      .from('supplier_products')
      .select('*, suppliers(name), inventory(name, barcode)')
      .order('created_at', { ascending: false });
    if (supplierId) query = query.eq('supplier_id', supplierId);
    return query;
  });
};

export const upsertSupplierProduct = async (sp) => {
  const { data, error } = await supabase
    .from('supplier_products')
    .upsert(sp)
    .select().single();
  if (error) throw error;
  return data;
};

export const deleteSupplierProduct = async (id) => {
  const { error } = await supabase.from('supplier_products').delete().eq('id', id);
  if (error) throw error;
};

// ── INVENTORY BATCHES ───────────────────────────────────────

export const getInventoryBatches = async (inventoryId) => {
  const { data, error } = await supabase
    .from('inventory_batches')
    .select('*')
    .eq('inventory_id', inventoryId)
    .order('expiration_date', { ascending: true });
  if (error) throw error;
  return data || [];
};

export const createInventoryBatch = async (batch) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('inventory_batches')
    .insert({ ...batch, org_id: orgId })
    .select().single();
  if (error) throw error;
  return data;
};

export const updateInventoryBatch = async (id, updates) => {
  // inventory_batches has created_at/received_date, but no updated_at column.
  // Sending one makes PostgREST reject the entire correction.
  const { data, error } = await supabase
    .from('inventory_batches')
    .update(updates)
    .eq('id', id)
    .select().single();
  if (error) throw error;
  return data;
};

export const getAllInventoryBatches = async () => {
  return fetchAllPages(() =>
    supabase
      .from('inventory_batches')
      .select('*')
      .order('expiration_date', { ascending: true })
  );
};

// Register a purchase/restock: creates a batch record (with its own cost,
// expiration and lote), adds to the item's total quantity and logs a
// 'purchase' movement. Batch quantity is a receipt record — it does not
// decrement on sales.
export const restockInventoryItem = async ({ inventoryId, quantityAdded, expirationDate = null, batchNumber = null, cost = null }) => {
  // 1. Create the batch record
  await createInventoryBatch({
    inventory_id: inventoryId,
    batch_number: batchNumber,
    quantity: quantityAdded,
    expiration_date: expirationDate,
    cost,
  });

  // 2. Add to item quantity; keep item cost at latest purchase cost
  const { data: current, error: fetchError } = await supabase
    .from('inventory').select('quantity').eq('id', inventoryId).single();
  if (fetchError) throw fetchError;
  const prevQty = current?.quantity || 0;
  const newQty = prevQty + quantityAdded;
  const updates = { quantity: newQty, updated_at: new Date().toISOString() };
  if (cost != null) updates.cost = cost;
  const { error: updateError } = await supabase.from('inventory').update(updates).eq('id', inventoryId);
  if (updateError) throw updateError;

  // 3. Log unified movement
  await logInventoryMovement({
    inventory_id: inventoryId,
    type: 'purchase',
    quantity_change: quantityAdded,
    previous_quantity: prevQty,
    new_quantity: newQty,
    reference_type: 'restock',
    reason: [
      'Compra / reposición',
      batchNumber ? `Lote: ${batchNumber}` : null,
      expirationDate ? `Caduca: ${expirationDate}` : null,
      cost != null ? `Costo: ${cost}` : null,
    ].filter(Boolean).join(' · '),
  });

  return { previous_quantity: prevQty, new_quantity: newQty };
};

// ── INVENTORY (doctor-scoped) ───────────────────────────────

export const getInventoryForDoctor = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('inventory')
      .select('id, name, quantity, price, requires_prescription, controlled_group, barcode')
      .eq('org_id', orgId)
      .order('name')
  );
};

// The doctor catalog (~whole org inventory) is only needed once the Rx /
// post-visit dialogs open — cache it module-wide for 5 minutes so neither
// the expediente mount nor repeated dialog opens refetch it. Pass
// { force: true } to bypass the TTL.
const DOCTOR_INVENTORY_TTL = 5 * 60 * 1000;
export const getDoctorInventoryCached = async ({ force = false } = {}) => {
  if (!force && _doctorInventoryCache.rows && Date.now() - _doctorInventoryCache.at < DOCTOR_INVENTORY_TTL) {
    return _doctorInventoryCache.rows;
  }
  const rows = await getInventoryForDoctor();
  _doctorInventoryCache = { at: Date.now(), rows };
  return rows;
};

// ── CUSTOMER DOCUMENTS (PRESCRIPTIONS) ──────────────────────

export const updateCustomerDocumentStatus = async (id, status) => {
  const { data, error } = await supabase
    .from('customer_documents')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

// ── SALES / ORDERS ──────────────────────────────────────────

export const updateSaleStatus = async (id, status) => {
  const { data, error } = await supabase
    .from('sales')
    .update({ status })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

// ── CUSTOMER STATS & PROFILE ────────────────────────────────

export const getCustomerStats = async (customerId) => {
  const orgId = await getOrgId();
  // Verify customer belongs to org before counting
  const { data: customer, error: custError } = await supabase
    .from('customers')
    .select('id')
    .eq('id', customerId)
    .eq('org_id', orgId)
    .single();
  if (custError || !customer) {
    return { prescriptions: 0, preorders: 0, appointments: 0, orders: 0 };
  }
  const [{ count: prescriptions }, { count: preorders }, { count: appointments }, { count: orders }] = await Promise.all([
    supabase.from('prescriptions').select('*', { count: 'exact', head: true }).eq('customer_id', customerId).eq('org_id', orgId),
    supabase.from('preorders').select('*', { count: 'exact', head: true }).eq('customer_id', customerId).eq('org_id', orgId),
    supabase.from('appointments').select('*', { count: 'exact', head: true }).eq('customer_id', customerId).eq('org_id', orgId),
    supabase.from('sales').select('*', { count: 'exact', head: true }).eq('customer_id', customerId).eq('voided', false).eq('org_id', orgId),
  ]);
  return {
    prescriptions: prescriptions || 0,
    preorders: preorders || 0,
    appointments: appointments || 0,
    orders: orders || 0,
  };
};

export const getCustomerPrescriptions = async (customerId) => {
  const orgId = await getOrgId();
  // Verify customer belongs to org (customer_documents may not have org_id column)
  const { data: customer, error: custError } = await supabase
    .from('customers')
    .select('id')
    .eq('id', customerId)
    .eq('org_id', orgId)
    .single();
  if (custError || !customer) return [];

  const data = await fetchAllPages(() =>
    supabase
      .from('prescriptions')
      .select('*, profiles:doctor_id(full_name)')
      .eq('customer_id', customerId)
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
  );
  return data;
};

export const getCustomerPreorders = async (customerId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('preorders')
      .select('*, inventory(name, price)')
      .eq('customer_id', customerId)
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
  );
};

export const getCustomerAppointments = async (customerId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('appointments')
      .select('*, profiles!appointments_doctor_id_fkey(full_name)')
      .eq('customer_id', customerId)
      .eq('org_id', orgId)
      .order('appointment_date', { ascending: false })
  );
};

export const getCustomerOrders = async (customerId) => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('sales')
      .select('*, sale_items(*)')
      .eq('customer_id', customerId)
      .eq('voided', false)
      .eq('org_id', orgId)
      .order('timestamp', { ascending: false })
  );
};

// ── NOTIFICATIONS ───────────────────────────────────────────

export const getNotifications = async () => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('notifications')
    .select('*, customers(full_name)')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return data || [];
};

export const getUnreadNotificationsCount = async (customerId = null, profileId = null) => {
  let query = supabase.from('notifications').select('*', { count: 'exact', head: true }).eq('is_read', false);
  if (customerId) query = query.eq('customer_id', customerId);
  if (profileId) query = query.eq('profile_id', profileId);
  const { count, error } = await query;
  if (error) throw error;
  return count || 0;
};

export const createNotification = async (notification) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('notifications')
    .insert({ ...notification, org_id: orgId })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const markNotificationRead = async (id) => {
  const { data, error } = await supabase
    .from('notifications')
    .update({ is_read: true })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const markAllNotificationsRead = async (customerId = null, profileId = null) => {
  let query = supabase.from('notifications').update({ is_read: true }).eq('is_read', false);
  if (customerId) query = query.eq('customer_id', customerId);
  if (profileId) query = query.eq('profile_id', profileId);
  const { error } = await query;
  if (error) throw error;
};

// ── INVENTORY / REORDER ─────────────────────────────────────

export const getInventoryQuantity = async (inventoryId) => {
  const { data, error } = await supabase
    .from('inventory')
    .select('quantity, name')
    .eq('id', inventoryId)
    .single();
  if (error) throw error;
  return data;
};

export const decrementInventoryItem = async (inventoryId, quantity) => {
  const { data, error } = await supabase
    .rpc('decrement_inventory', { p_id: inventoryId, p_qty: quantity });
  if (error) throw error;
  return data;
};

export const getInventoryLowStock = async () => {
  const orgId = await getOrgId();
  const data = await fetchAllPages(() =>
    supabase
      .from('inventory')
      .select('*, suppliers(name)')
      .eq('org_id', orgId)
      .order('quantity', { ascending: true })
  );
  return data.filter(item =>
    item.quantity <= (item.low_stock_threshold ?? 0) || item.quantity === 0
  );
};

// ── PHASE 2: DOCTOR PRESCRIPTIONS ────────────────────────────

export const createDoctorPrescription = async (prescription) => {
  const orgId = await getOrgId();
  const { data: { user } } = await supabase.auth.getUser();
  
  const { data, error } = await supabase
    .from('prescriptions')
    .insert({
      ...prescription,
      org_id: orgId,
      doctor_id: user?.id,
      created_by: user?.id,
      status: prescription.status || 'active',
    })
    .select('*, customers(full_name), profiles:doctor_id(full_name)')
    .single();
  if (error) throw error;
  return data;
};

export const getDoctorPrescriptions = async (customerId = null) => {
  const orgId = await getOrgId();
  return fetchAllPages(() => {
    let query = supabase
      .from('prescriptions')
      .select('*, customers(full_name), profiles:doctor_id(full_name)')
      .eq('org_id', orgId)
      .not('doctor_id', 'is', null)
      .order('created_at', { ascending: false });

    if (customerId) {
      query = query.eq('customer_id', customerId);
    }
    return query;
  });
};

export const getPrescriptionByNumber = async (number) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('prescriptions')
    .select('*, customers(full_name, phone, curp, height, weight), profiles:doctor_id(full_name)')
    .eq('org_id', orgId)
    .eq('prescription_number', number)
    .maybeSingle();
  if (error) throw error;
  return data;
};

export const getPrescriptionById = async (id) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('prescriptions')
    .select('*, customers(full_name, phone, curp, height, weight), profiles:doctor_id(full_name)')
    .eq('org_id', orgId)
    .eq('id', id)
    .single();
  if (error) throw error;
  return data;
};

export const searchPrescriptions = async (query) => {
  const orgId = await getOrgId();
  const q = `%${query}%`;

  // Search 1: direct prescription fields (prescription_number, patient_name)
  // NOTE: PostgREST cannot parse .or() containing foreign table columns
  // like customers.full_name. We search base table fields separately.
  const { data: rxResults, error: rxErr } = await supabase
    .from('prescriptions')
    .select('*, customers(full_name, phone), profiles:doctor_id(full_name)')
    .eq('org_id', orgId)
    .or(`prescription_number.ilike.${q},patient_name.ilike.${q}`)
    .limit(20);
  if (rxErr) throw rxErr;

  // Search 2: find customers by name, then find their prescriptions
  const { data: matchingCustomers } = await supabase
    .from('customers')
    .select('id')
    .eq('org_id', orgId)
    .ilike('full_name', q);

  let customerResults = [];
  if (matchingCustomers?.length > 0) {
    const customerIds = matchingCustomers.map(c => c.id);
    const { data: custRx, error: custErr } = await supabase
      .from('prescriptions')
      .select('*, customers(full_name, phone), profiles:doctor_id(full_name)')
      .eq('org_id', orgId)
      .in('customer_id', customerIds)
      .limit(20);
    if (custErr) throw custErr;
    customerResults = custRx || [];
  }

  // Merge and deduplicate by id
  const all = [...(rxResults || []), ...customerResults];
  const seen = new Set();
  return all.filter(r => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
};

export const linkPrescriptionToSale = async (prescriptionId, saleId) => {
  const { data, error } = await supabase
    .from('prescriptions')
    .update({
      sale_id: saleId,
      status: 'fulfilled',
      fulfilled_at: new Date().toISOString(),
    })
    .eq('id', prescriptionId)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updatePrescriptionStatus = async (id, status) => {
  const updates = { status };
  if (status === 'fulfilled') {
    updates.fulfilled_at = new Date().toISOString();
  }
  const { data, error } = await supabase
    .from('prescriptions')
    .update(updates)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const cancelDoctorPrescription = async (id) => {
  const { data, error } = await supabase
    .from('prescriptions')
    .update({ status: 'cancelled' })
    .eq('id', id)
    .eq('status', 'active')
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getActivePrescriptionCount = async () => {
  const orgId = await getOrgId();
  const { count, error } = await supabase
    .from('prescriptions')
    .select('*', { count: 'exact', head: true })
    .eq('org_id', orgId)
    .eq('status', 'active')
    .not('doctor_id', 'is', null);
  if (error) throw error;
  return count || 0;
};

// ── PUBLIC CUSTOMER REGISTRATION ─────────────────────────────

export const registerCustomer = async ({ email, password, fullName, phone }) => {
  // Step 1: Create auth user with customer role
  const { data: authData, error: authError } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name: fullName,
        role: 'customer',
      },
    },
  });

  if (authError) throw authError;
  if (!authData.user) throw new Error('No se pudo crear el usuario.');

  // Step 2: The handle_new_user trigger should have created profile + customer rows.
  // But we need to update the customer record with phone number.
  // Wait a moment for trigger to complete, then update.
  await new Promise(resolve => setTimeout(resolve, 500));

  const { data: customerRow, error: customerError } = await supabase
    .from('customers')
    .update({ phone })
    .eq('profile_id', authData.user.id)
    .select()
    .single();

  if (customerError) {
    console.warn('[registerCustomer] Could not update phone:', customerError);
  }

  return {
    user: authData.user,
    customer: customerRow,
  };
};

// ── INVENTORY WITH SUPPLIER ──────────────────────────────────

export const getInventoryWithSupplier = async (locationId = null) => {
  return fetchAllPages(() => {
    let query = supabase
      .from('inventory')
      .select('*, suppliers(id, name)')
      .order('name');
    if (locationId) query = query.eq('location_id', locationId);
    return query;
  });
};


// Live single-item lookup by barcode. Used by the add form so a product
// created after the page loaded (other PC/tab) is found before the user
// fills the whole form and hits the duplicate-barcode error at save time.
export const getInventoryItemByBarcode = async (barcode) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('inventory')
    .select('*, suppliers(id, name)')
    .eq('org_id', orgId)
    .eq('barcode', barcode)
    .maybeSingle();
  if (error) throw error;
  return data;
};


// ── INVENTORY INTELLIGENCE (PHASE 3) ─────────────────────────

export const getInventorySettings = async () => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('inventory_settings')
    .select('*')
    .eq('org_id', orgId)
    .maybeSingle();
  if (error) throw error;
  // Return defaults if no row exists
  return data || {
    default_lead_time_days: 7,
    critical_safety_stock_days: 7,
    normal_safety_stock_days: 3,
    reorder_lookback_days: 30,
    critical_medication_types: ['prescription'],
  };
};

export const upsertInventorySettings = async (settings) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('inventory_settings')
    .upsert({
      ...settings,
      org_id: orgId,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'org_id' })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getInventoryIntelligence = async (locationId = null) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .rpc('get_inventory_intelligence', {
      p_org_id: orgId,
      p_location_id: locationId,
    });
  if (error) throw error;
  return data || [];
};

// The intelligence RPC doesn't return item_type — fetch service ids separately
// so analytics views can exclude services from stock/alert logic.
export const getServiceItemIds = async () => {
  const orgId = await getOrgId();
  // .order('id') added: offset pagination needs a deterministic order; callers
  // only consume the id list, whose order was previously unspecified anyway.
  const data = await fetchAllPages(() =>
    supabase
      .from('inventory')
      .select('id')
      .eq('org_id', orgId)
      .eq('item_type', 'service')
      .order('id')
  );
  return data.map(r => r.id);
};

export const getReorderRecommendations = async (locationId = null) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .rpc('get_reorder_recommendations', {
      p_org_id: orgId,
      p_location_id: locationId,
    });
  if (error) throw error;
  return data || [];
};

// ── MEMBERSHIPS ─────────────────────────────────────────────

const addMonthsWithLastDayRule = (date, months) => {
  const d = new Date(date);
  const originalDay = d.getDate();
  d.setMonth(d.getMonth() + months);
  if (d.getDate() !== originalDay) {
    // Month is shorter than the original day; use its last day
    d.setDate(0);
  }
  return d;
};

// Server-side renewal processing (also scheduled daily via pg_cron job
// 'membership-renewals-daily'). Returns the number of memberships whose
// status changed so existing callers can report a count.
export const processMembershipRenewals = async () => {
  const { data, error } = await supabase.rpc('process_membership_renewals');
  if (error) throw error;
  return (data?.cancelled || 0) + (data?.pending_payment || 0);
};

const membershipStatusLabelEs = (status) => ({
  active: 'activa',
  paused: 'pausada',
  pending_payment: 'pendiente de pago',
  cancelled: 'cancelada',
  expired: 'expirada',
}[status] || status);

// Staff (cash) signup. Re-signups reuse the existing customer (matched by
// email OR phone) and REINSTATE a cancelled/expired membership instead of
// inserting a new one — payments_made is kept so revision progress
// continues. In all cases the signup is recorded as payment #1 through the
// record_membership_payment RPC (books the sale, fires welcome/receipt
// notifications). Returns the membership row (with customers(*) and
// membership_members(*)) augmented with `reinstated: boolean`.
export const createMembership = async ({
  customer,
  membership,
  familyMembers = [],
  termsAcceptedAt = null,
  amountCollected = null,
}) => {
  const orgId = await getOrgId();

  // Find an existing customer by email OR phone so a re-signup never
  // duplicates the customer row.
  const email = (customer?.email || '').trim().toLowerCase();
  const phone = (customer?.phone || '').trim();
  const matchClauses = [];
  if (email) matchClauses.push(`email.ilike.${email}`);
  if (phone) matchClauses.push(`phone.eq.${phone}`);

  let existingCustomer = null;
  if (matchClauses.length > 0) {
    const { data, error } = await supabase
      .from('customers')
      .select('*')
      .eq('org_id', orgId)
      .or(matchClauses.join(','))
      .limit(1);
    if (error) throw error;
    existingCustomer = data?.[0] || null;
  }

  let existingMemberships = [];
  if (existingCustomer) {
    const { data, error } = await supabase
      .from('memberships')
      .select('*, membership_members(*)')
      .eq('org_id', orgId)
      .eq('customer_id', existingCustomer.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    existingMemberships = data || [];
  }

  const blocking = existingMemberships.find((m) => ['active', 'paused', 'pending_payment'].includes(m.status));
  if (blocking) {
    throw new Error(
      `Este cliente ya tiene una membresía ${membershipStatusLabelEs(blocking.status)} (${blocking.plan_id}). Cancélala antes de registrar una nueva.`
    );
  }
  const restorable = existingMemberships.find((m) => ['cancelled', 'expired'].includes(m.status)) || null;

  const startDate = new Date();
  const nextRenewal = addMonthsWithLastDayRule(startDate, 1);
  const termsAt = termsAcceptedAt || membership.terms_accepted_at || null;

  let membershipId;
  let reinstated = false;

  if (restorable) {
    // ── Reinstate: keep payments_made so revision progress continues ──
    reinstated = true;
    const { data: updated, error } = await supabase
      .from('memberships')
      .update({
        plan_type: membership.plan_type,
        monthly_amount: membership.monthly_amount,
        visits_limit: membership.visits_limit,
        discount_percent: membership.discount_percent,
        status: 'active',
        visits_remaining: membership.visits_limit,
        basic_trackers_included: membership.basic_trackers_included ?? 0,
        basic_trackers_fulfilled: 0,
        next_renewal_date: nextRenewal.toISOString().split('T')[0],
        renewal_day: nextRenewal.getDate(),
        payment_method: 'cash',
        payment_processor: null,
        processor_customer_id: null,
        processor_subscription_id: null,
        card_token: null,
        card_last4: null,
        pending_cancellation: false,
        cancel_requested_at: null,
        terms_accepted_at: termsAt,
        // last_roster_change_at is intentionally left untouched on reinstate:
        // stamping it here would lock the roster for 90 days and block staff
        // from fixing a roster typo right after registration.
        updated_at: new Date().toISOString(),
      })
      .eq('id', restorable.id)
      .select('id, plan_id')
      .single();
    if (error) throw error;
    membershipId = updated.id;

    // Replace the roster. The titular row is KEPT (its id anchors the
    // titular's pending revisions); old family rows are replaced by the
    // new member list.
    const oldMembers = restorable.membership_members || [];
    const ownerRow = oldMembers.find((m) => m.is_owner) || null;

    const { error: delErr } = await supabase
      .from('membership_members')
      .delete()
      .eq('membership_id', membershipId)
      .eq('is_owner', false);
    if (delErr) throw delErr;

    if (ownerRow) {
      const { error: ownerErr } = await supabase
        .from('membership_members')
        .update({ name: customer.full_name })
        .eq('id', ownerRow.id);
      if (ownerErr) throw ownerErr;
    } else {
      const { error: ownerErr } = await supabase
        .from('membership_members')
        .insert({
          membership_id: membershipId,
          sub_id: `${updated.plan_id}-1`,
          name: customer.full_name,
          is_owner: true,
        });
      if (ownerErr) throw ownerErr;
    }

    const familyRows = (familyMembers || []).map((name, idx) => ({
      membership_id: membershipId,
      sub_id: `${updated.plan_id}-${idx + 2}`,
      name,
      is_owner: false,
    }));
    if (familyRows.length > 0) {
      const { error: famErr } = await supabase.from('membership_members').insert(familyRows);
      if (famErr) throw famErr;
    }
  } else {
    // ── New membership (reusing the matched customer row when found) ──
    const createdCustomer = existingCustomer || await createCustomer(customer);

    const { data: membershipRow, error } = await supabase
      .from('memberships')
      .insert({
        ...membership,
        org_id: orgId,
        customer_id: createdCustomer.id,
        visits_remaining: membership.visits_limit,
        basic_trackers_included: membership.basic_trackers_included ?? 0,
        basic_trackers_fulfilled: membership.basic_trackers_fulfilled ?? 0,
        next_renewal_date: nextRenewal.toISOString().split('T')[0],
        renewal_day: nextRenewal.getDate(),
        terms_accepted_at: termsAt,
      })
      .select('*, customers(*)')
      .single();
    if (error) throw error;
    membershipId = membershipRow.id;

    const members = [
      {
        membership_id: membershipId,
        sub_id: `${membershipRow.plan_id}-1`,
        name: customer.full_name,
        is_owner: true,
      },
    ];
    (familyMembers || []).forEach((name, idx) => {
      members.push({
        membership_id: membershipId,
        sub_id: `${membershipRow.plan_id}-${idx + 2}`,
        name,
        is_owner: false,
      });
    });

    if (members.length > 0) {
      const { error: mErr } = await supabase.from('membership_members').insert(members);
      if (mErr) throw mErr;
    }
  }

  // Signup = payment #1: counts the payment, books the sale, fires
  // welcome/receipt notifications. Guarded so a bookkeeping hiccup cannot
  // fail the signup itself (mirrors public_signup_membership).
  try {
    await recordMembershipPayment(membershipId, {
      amount: amountCollected ?? membership.monthly_amount ?? null,
      paymentMethod: 'cash',
      isSignup: true,
    });
  } catch (paymentErr) {
    console.warn('createMembership: signup payment recording failed for membership', membershipId, paymentErr);
  }

  // Re-read so the returned row reflects payments_made = 1 and the roster.
  const fresh = await getMembershipById(membershipId);
  return { ...fresh, reinstated };
};

export const getMemberships = async () => {
  const orgId = await getOrgId();
  return fetchAllPages(() =>
    supabase
      .from('memberships')
      .select('*, customers(*), membership_members(*)')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
  );
};

export const searchMemberships = async (searchTerm) => {
  const orgId = await getOrgId();
  const term = (searchTerm || '').trim().toLowerCase();
  const data = await fetchAllPages(() =>
    supabase
      .from('memberships')
      .select('*, customers(*), membership_members(*)')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
  );
  if (!term) return data;

  return data.filter((m) => {
    const inMembership =
      (m.plan_id || '').toLowerCase().includes(term) ||
      (m.status || '').toLowerCase().includes(term);
    const inCustomer =
      (m.customers?.full_name || '').toLowerCase().includes(term) ||
      (m.customers?.phone || '').toLowerCase().includes(term) ||
      (m.customers?.email || '').toLowerCase().includes(term);
    const inMembers = (m.membership_members || []).some(
      (mm) =>
        (mm.sub_id || '').toLowerCase().includes(term) ||
        (mm.name || '').toLowerCase().includes(term)
    );
    return inMembership || inCustomer || inMembers;
  });
};

export const getMembershipById = async (id) => {
  const { data, error } = await supabase
    .from('memberships')
    .select('*, customers(*), membership_members(*)')
    .eq('id', id)
    .single();
  if (error) throw error;
  return data;
};

export const updateMembership = async (id, { customerUpdates, membershipUpdates }) => {
  const { data: current, error: fetchErr } = await supabase
    .from('memberships')
    .select('customer_id')
    .eq('id', id)
    .single();
  if (fetchErr) throw fetchErr;

  if (customerUpdates && Object.keys(customerUpdates).length > 0) {
    await updateCustomer(current.customer_id, customerUpdates);
  }

  if (membershipUpdates && Object.keys(membershipUpdates).length > 0) {
    const { error } = await supabase
      .from('memberships')
      .update({ ...membershipUpdates, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw error;
  }

  return getMembershipById(id);
};

export const decrementMembershipVisits = async (membershipId, count) => {
  if (!membershipId) return;
  const { data, error } = await supabase.rpc('decrement_membership_visits', {
    p_membership_id: membershipId,
    p_count: count,
  });
  if (error) throw error;
  return data;
};

// Best-effort reconcile after a failed decrement_membership_visits: the sale
// row was already written claiming visits were consumed, so reset the counter
// to keep void refunds consistent with what the server actually took.
export const clearSaleMembershipVisitsUsed = async (saleId) => {
  if (!saleId) return;
  const { error } = await supabase
    .from('sales')
    .update({ membership_visits_used: 0 })
    .eq('id', saleId);
  if (error) throw error;
};

export const ensureMembershipConsultationProduct = async () => {
  const orgId = await getOrgId();

  // Look for an existing org-wide membership consultation product
  const { data: existing, error: fetchErr } = await supabase
    .from('inventory')
    .select('*')
    .eq('org_id', orgId)
    .eq('is_membership_consultation', true)
    .is('location_id', null)
    .maybeSingle();
  if (fetchErr) throw fetchErr;
  if (existing) return existing;

  // Also support legacy location-specific products if they exist
  const { data: legacy, error: legacyErr } = await supabase
    .from('inventory')
    .select('*')
    .eq('org_id', orgId)
    .eq('is_membership_consultation', true)
    .maybeSingle();
  if (legacyErr) throw legacyErr;
  if (legacy) return legacy;

  // Create an org-wide product so it is valid at every location
  const { data: created, error: createErr } = await supabase
    .from('inventory')
    .insert({
      org_id: orgId,
      location_id: null,
      name: 'CONSULTA MEDICA MEMBRESIA',
      item_type: 'service',
      department: 'consultorio',
      price: 100,
      cost: 0,
      quantity: 9999,
      low_stock_threshold: 0,
      is_membership_consultation: true,
    })
    .select()
    .single();
  if (createErr) throw createErr;
  return created;
};
export const getBasicTrackerProduct = async () => {
  const orgId = await getOrgId();

  const { data: existing, error: fetchErr } = await supabase
    .from('inventory')
    .select('*')
    .eq('org_id', orgId)
    .ilike('name', 'rastreador fitness basico')
    .eq('item_type', 'product')
    .is('location_id', null)
    .maybeSingle();
  if (fetchErr) throw fetchErr;
  if (existing) return existing;

  const { data: created, error: createErr } = await supabase
    .from('inventory')
    .insert({
      org_id: orgId,
      location_id: null,
      name: 'RASTREADOR FITNESS BASICO',
      item_type: 'product',
      department: 'accesorios',
      price: 0,
      cost: 0,
      quantity: 0,
      low_stock_threshold: 0,
    })
    .select()
    .single();
  if (createErr) throw createErr;
  return created;
};

export const decrementInventoryAllowNegative = async (inventoryId, qty, referenceType = 'membership_tracker', referenceId = null) => {
  if (!inventoryId || qty <= 0) return;
  const { data: product, error: fetchErr } = await supabase
    .from('inventory')
    .select('quantity, sales_count, name, org_id')
    .eq('id', inventoryId)
    .single();
  if (fetchErr) throw fetchErr;

  const prevQty = product?.quantity || 0;
  const newQty = prevQty - qty;

  const { error: updateErr } = await supabase
    .from('inventory')
    .update({
      quantity: newQty,
      sales_count: (product?.sales_count || 0) + qty,
      updated_at: new Date().toISOString(),
    })
    .eq('id', inventoryId);
  if (updateErr) throw updateErr;

  await logInventoryMovement({
    inventory_id: inventoryId,
    type: 'sale',
    quantity_change: -qty,
    previous_quantity: prevQty,
    new_quantity: newQty,
    reference_id: referenceId,
    reference_type: referenceType,
    reason: `${product?.name || 'Rastreador'} (entrega membresía)`,
  });
};

export const fulfillMembershipTrackers = async (membershipId, qty) => {
  if (!membershipId || qty <= 0) return { fulfilled: 0 };

  const { data: membership, error: fetchErr } = await supabase
    .from('memberships')
    .select('basic_trackers_included, basic_trackers_fulfilled')
    .eq('id', membershipId)
    .single();
  if (fetchErr) throw fetchErr;

  const alreadyFulfilled = membership?.basic_trackers_fulfilled || 0;
  const included = membership?.basic_trackers_included || 0;
  const remaining = Math.max(0, included - alreadyFulfilled);
  const toFulfill = Math.min(qty, remaining);

  if (toFulfill <= 0) return { fulfilled: 0 };

  const product = await getBasicTrackerProduct();
  await decrementInventoryAllowNegative(product.id, toFulfill, 'membership_tracker', membershipId);

  const { error: updateErr } = await supabase
    .from('memberships')
    .update({
      basic_trackers_fulfilled: alreadyFulfilled + toFulfill,
      updated_at: new Date().toISOString(),
    })
    .eq('id', membershipId);
  if (updateErr) throw updateErr;

  return { fulfilled: toFulfill, product };
};

export const getTrackerFulfillments = async () => {
  const orgId = await getOrgId();
  const data = await fetchAllPages(() =>
    supabase
      .from('memberships')
      .select('id, plan_id, plan_type, status, basic_trackers_included, basic_trackers_fulfilled, created_at, customers(full_name, phone)')
      .eq('org_id', orgId)
      .gt('basic_trackers_included', 0)
      .order('created_at', { ascending: true })
  );

  return data
    .map((m) => ({
      ...m,
      trackers_pending: Math.max(0, (m.basic_trackers_included || 0) - (m.basic_trackers_fulfilled || 0)),
    }))
    .sort((a, b) => b.trackers_pending - a.trackers_pending);
};

// Works both with just an id (admin "Registrar pago" button: amount is read
// from the membership row) and with explicit payment details (staff signup
// flow). staffId defaults to the current session user.
export const recordMembershipPayment = async (membershipId, { amount, paymentMethod = 'cash', staffId, isSignup = false } = {}) => {
  let resolvedAmount = amount;
  if (resolvedAmount === undefined || resolvedAmount === null) {
    const { data: membership, error: fetchErr } = await supabase
      .from('memberships')
      .select('monthly_amount')
      .eq('id', membershipId)
      .single();
    if (fetchErr) throw fetchErr;
    resolvedAmount = membership?.monthly_amount ?? null;
  }

  let resolvedStaffId = staffId;
  if (!resolvedStaffId) {
    const { data: { user } } = await supabase.auth.getUser();
    resolvedStaffId = user?.id || null;
  }

  const { data, error } = await supabase.rpc('record_membership_payment', {
    p_membership_id: membershipId,
    p_amount: resolvedAmount,
    p_payment_method: paymentMethod,
    p_staff_id: resolvedStaffId,
    p_is_signup: isSignup,
  });
  if (error) throw error;
  return data;
};

// POS membership signup ("Registrar Miembro"): the fee rode the POS ticket,
// so after the sale completes this security-definer RPC dedupes/creates the
// customer, creates or reinstates the membership, records payment #1 (emails
// + notifications, NO duplicate sale booking), links the sale, and deducts
// consulta visits consumed by the ticket.
export const registerMembershipAtPos = async ({
  saleId, planType, fullName, email, phone,
  paymentMethod = 'cash', visitsUsed = 0, termsAcceptedAt = null,
}) => {
  const { data, error } = await supabase.rpc('pos_register_membership', {
    p_sale_id: saleId,
    p_plan_type: planType,
    p_full_name: fullName,
    p_email: email,
    p_phone: phone,
    p_payment_method: paymentMethod,
    p_visits_used: visitsUsed,
    p_terms_accepted_at: termsAcceptedAt,
    p_free_first_month: true,
  });
  if (error) throw error;
  return data;
};

// Find-or-create the org-wide MEMBRESIA INDIVIDUAL/FAMILIAR service products
// (RPC ensure_membership_plan_products is granted to authenticated) and return
// them so the POS can add the fee to a ticket.
export const ensureMembershipPlanProducts = async () => {
  const orgId = await getOrgId();
  const { error } = await supabase.rpc('ensure_membership_plan_products', { p_org_id: orgId });
  if (error) throw error;
  const { data, error: fetchErr } = await supabase
    .from('inventory')
    .select('*')
    .eq('org_id', orgId)
    .is('location_id', null)
    .eq('department', 'membresias');
  if (fetchErr) throw fetchErr;
  return data || [];
};

// Read-only, server-authoritative pricing/entitlement check for the POS.
// items: [{ inventory_id, qty }]
export const validateMembershipCheckout = async (membershipId, memberId, items) => {
  const { data, error } = await supabase.rpc('validate_membership_checkout', {
    p_membership_id: membershipId,
    p_member_id: memberId || null,
    p_items: items,
  });
  if (error) throw error;
  return data;
};

export const getPendingMemberRevisions = async (membershipId) => {
  const { data, error } = await supabase.rpc('get_pending_member_revisions', {
    p_membership_id: membershipId,
  });
  if (error) throw error;
  return data || [];
};

export const markMembershipRevisionUsed = async (revisionId, saleId) => {
  const { error } = await supabase.rpc('use_membership_revision', {
    p_revision_id: revisionId,
    p_sale_id: saleId,
  });
  if (error) throw error;
};

export const ensureMembershipRevisionProducts = async () => {
  const orgId = await getOrgId();
  await supabase.rpc('ensure_membership_revision_products', { p_org_id: orgId });
  const { data, error } = await supabase
    .from('inventory')
    .select('*')
    .eq('org_id', orgId)
    .is('location_id', null)
    .or('is_membership_revision.eq.true,is_membership_blood_pressure.eq.true');
  if (error) throw error;
  return data || [];
};

export const getPartners = async () => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('partners')
    .select('*')
    .eq('org_id', orgId)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });
  if (error) throw error;
  return data || [];
};

export const createPartner = async (partner) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('partners')
    .insert({ ...partner, org_id: orgId })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updatePartner = async (id, updates) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase
    .from('partners')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('org_id', orgId)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deletePartner = async (id) => {
  const orgId = await getOrgId();
  const { error } = await supabase
    .from('partners')
    .delete()
    .eq('id', id)
    .eq('org_id', orgId);
  if (error) throw error;
};

// ── Servicios RNP: pendientes, devoluciones, corte y saldos (2026-11-24) ──
// rnp_transactions is admin-read (RLS); writes go through definer RPCs.
const RNP_SALE_METHODS = ['realizarRecarga', 'realizarServicio'];

// Pending = no confirmation from RNP (timeout / unreadable) or stuck while
// sending. Never resend: the admin resolves them from the RNP portal.
export const listRnpPending = async () => {
  const { data, error } = await supabase
    .from('rnp_transactions')
    .select('id, created_at, created_by_name, category, carrier, product_name, phone, email, amount, fee, status, error_text, sale_id, shift_id, op_id, location_id')
    .in('method', RNP_SALE_METHODS)
    .in('status', ['pendiente', 'enviando'])
    .is('resolution', null)
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) throw error;
  return data || [];
};

export const countRnpPending = async () => {
  const { count, error } = await supabase
    .from('rnp_transactions')
    .select('id', { count: 'exact', head: true })
    .in('method', RNP_SALE_METHODS)
    .in('status', ['pendiente', 'enviando'])
    .is('resolution', null);
  if (error) throw error;
  return count || 0;
};

export const listRnpRefundsDue = async () => {
  const { data, error } = await supabase
    .from('rnp_transactions')
    .select('id, created_at, created_by_name, category, carrier, product_name, phone, amount, fee, refund_amount, refund_method, sale_id, shift_id, location_id, resolved_by_name, resolved_at, resolution_note, op_id')
    .eq('resolution', 'fallida')
    .eq('refund_status', 'por_devolver')
    .order('resolved_at', { ascending: true })
    .limit(500);
  if (error) throw error;
  return data || [];
};

export const listRnpResolved = async (limit = 30) => {
  const { data, error } = await supabase
    .from('rnp_transactions')
    .select('id, created_at, created_by_name, category, carrier, product_name, phone, amount, fee, status, resolution, autorizacion, resolved_by_name, resolved_at, resolution_note, refund_amount, refund_status, refund_method, refunded_by_name, refunded_at, sale_id, op_id')
    .not('resolution', 'is', null)
    .order('resolved_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
};

// Ticket info for a set of sale ids (folio = #last 8 of the id, as printed
// on the ticket).
export const getSaleFoliosByIds = async (ids) => {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (unique.length === 0) return {};
  const { data, error } = await supabase.from('sales').select('id, timestamp, payment_method, total').in('id', unique);
  if (error) throw error;
  return Object.fromEntries((data || []).map((s) => [s.id, { ...s, folio: `#${s.id.slice(-8).toUpperCase()}` }]));
};

// Sale id for ops not yet linked (vincular runs after the sale saves).
export const getSaleIdsByRnpOps = async (opIds) => {
  const unique = [...new Set((opIds || []).filter(Boolean))];
  if (unique.length === 0) return {};
  const { data, error } = await supabase.from('sale_items').select('sale_id, rnp_op_id').in('rnp_op_id', unique);
  if (error) throw error;
  return Object.fromEntries((data || []).map((r) => [r.rnp_op_id, r.sale_id]));
};

export const resolveRnpPending = async (id, resolution, { autorizacion = null, note = null } = {}) => {
  const { data, error } = await supabase.rpc('rnp_resolve_pending', {
    p_id: id, p_resolution: resolution, p_autorizacion: autorizacion, p_note: note,
  });
  if (error) throw error;
  return data;
};

export const markRnpRefunded = async (id, shiftId = null) => {
  const { data, error } = await supabase.rpc('rnp_mark_refunded', { p_id: id, p_shift_id: shiftId });
  if (error) throw error;
  return data;
};

// Open shifts (drawer a cash refund can come out of).
export const listOpenShiftsForRefund = async () => {
  const { data, error } = await supabase
    .from('shifts')
    .select('id, opened_by_name, opened_at, location_id')
    .eq('status', 'open')
    .order('opened_at', { ascending: false });
  if (error) throw error;
  return data || [];
};

// Corte de caja: RNP lines + drawer adjustments (any org staff).
export const getRnpShiftSummary = async (shiftId) => {
  const { data, error } = await supabase.rpc('rnp_shift_summary', { p_shift_id: shiftId });
  if (error) throw error;
  return data || null;
};

export const getRnpBalance = async () => {
  const { data, error } = await supabase
    .from('rnp_balance')
    .select('saldo_recargas, saldo_servicios, recargas_at, servicios_at, recargas_source, servicios_source, low_balance_threshold')
    .maybeSingle();
  if (error) throw error;
  return data || null;
};

export const setRnpLowBalanceThreshold = async (threshold) => {
  const { data, error } = await supabase.rpc('rnp_set_low_balance_threshold', { p_threshold: threshold });
  if (error) throw error;
  return data;
};

// Contabilidad: RNP lines (service + comisión) per shift, so closed-shift
// revenue can be booked as Ingresos › Servicios instead of Medicamento.
// Returns { [shiftId]: { current, atClose, ops } } where
//   current = RNP income now (Fallida lines are zeroed on the sale)
//   atClose = RNP amount that was inside shifts.total_revenue when the
//             shift closed (a Fallida resolved AFTER the close was still
//             counted then at its original price)
export const getRnpTotalsByShift = async (shifts) => {
  const byId = Object.fromEntries((shifts || []).filter((s) => s?.id).map((s) => [s.id, s]));
  const ids = Object.keys(byId);
  if (ids.length === 0) return {};
  const items = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const rows = await fetchAllPages(() =>
      supabase
        .from('sale_items')
        .select('price, original_price, quantity, rnp_op_id, sales!inner(shift_id, voided)')
        .not('rnp_op_id', 'is', null)
        .in('sales.shift_id', chunk)
        .eq('sales.voided', false)
    );
    items.push(...(rows || []));
  }
  if (items.length === 0) return {};
  const opIds = [...new Set(items.map((r) => r.rnp_op_id))];
  // Fallida ops: refund_amount = exactly what was zeroed on the sale (what
  // the customer was charged; $0 on a personal-code test sale).
  const fallida = {};
  for (let i = 0; i < opIds.length; i += 200) {
    const { data, error } = await supabase
      .from('rnp_transactions')
      .select('op_id, resolution, resolved_at, refund_amount')
      .in('op_id', opIds.slice(i, i + 200))
      .eq('resolution', 'fallida');
    if (error) throw error;
    (data || []).forEach((t) => { fallida[t.op_id] = t; });
  }
  const out = {};
  const perOp = {}; // `${shiftId}|${opId}` → current
  items.forEach((r) => {
    const shiftId = r.sales?.shift_id;
    if (!byId[shiftId]) return;
    const key = `${shiftId}|${r.rnp_op_id}`;
    perOp[key] = (perOp[key] || 0) + Number(r.price || 0) * Number(r.quantity || 0);
  });
  Object.entries(perOp).forEach(([key, current]) => {
    const [shiftId, opId] = key.split('|');
    const shift = byId[shiftId];
    const f = fallida[opId];
    // A Fallida resolved AFTER the close was still inside total_revenue then.
    const afterClose = f && shift.closed_at && f.resolved_at && new Date(f.resolved_at) > new Date(shift.closed_at);
    const atClose = current + (afterClose ? Number(f.refund_amount || 0) : 0);
    const o = (out[shiftId] ||= { current: 0, atClose: 0, ops: 0 });
    o.current += current;
    o.atClose += atClose;
    o.ops += 1;
  });
  Object.values(out).forEach((o) => {
    o.current = Math.round(o.current * 100) / 100;
    o.atClose = Math.round(o.atClose * 100) / 100;
  });
  return out;
};

// ── Monedas Apolo (programa de lealtad, 2026-11-25) ───────────
// Coins are NOT cash: they are spent only on the rewards ladder. All
// earning/spending goes through definer RPCs (rules enforced server-side).
export const coinsStaffLookup = async (query) => {
  const { data, error } = await supabase.rpc('coins_staff_lookup', { p_query: query });
  if (error) throw error;
  return data || [];
};

export const coinsRedeem = async (customerId, tierId) => {
  const { data, error } = await supabase.rpc('coins_redeem', { p_customer: customerId, p_tier: tierId });
  if (error) throw error;
  return data;
};

export const coinsCancelRedemption = async (redemptionId, reason = null) => {
  const { data, error } = await supabase.rpc('coins_cancel_redemption', { p_redemption: redemptionId, p_reason: reason });
  if (error) throw error;
  return data;
};

export const coinsLinkRedemptionSale = async (redemptionId, saleId) => {
  const { data, error } = await supabase.rpc('coins_link_redemption_sale', { p_redemption: redemptionId, p_sale: saleId });
  if (error) throw error;
  return data;
};

export const coinsCompleteChequeo = async (customerId, appointmentId = null) => {
  const { data, error } = await supabase.rpc('coins_complete_chequeo', { p_customer: customerId, p_appointment: appointmentId });
  if (error) throw error;
  return data;
};

export const coinsStaffChequeos = async (customerId) => {
  const { data, error } = await supabase.rpc('coins_staff_chequeos', { p_customer: customerId });
  if (error) throw error;
  return data || [];
};

export const getCoinTiers = async () => {
  const { data, error } = await supabase.from('coin_reward_tiers').select('*').order('coins');
  if (error) throw error;
  return data || [];
};

export const saveCoinTier = async (tier) => {
  const orgId = await getOrgId();
  const row = { ...tier, org_id: orgId, updated_at: new Date().toISOString() };
  const { data, error } = tier.id
    ? await supabase.from('coin_reward_tiers').update(row).eq('id', tier.id).select().single()
    : await supabase.from('coin_reward_tiers').insert(row).select().single();
  if (error) throw error;
  return data;
};

export const getCoinsSettings = async () => {
  const { data, error } = await supabase.from('coins_settings').select('*').maybeSingle();
  if (error) throw error;
  return data || null;
};

export const saveCoinsSettings = async (patch) => {
  const orgId = await getOrgId();
  const { data, error } = await supabase.from('coins_settings')
    .update({ ...patch, updated_at: new Date().toISOString() }).eq('org_id', orgId).select().single();
  if (error) throw error;
  return data;
};

// Recent redemptions (staff; optionally one customer's).
export const getCoinRedemptions = async ({ customerId = null, limit = 50 } = {}) => {
  let q = supabase.from('coin_redemptions').select('*, customers(full_name, phone)').order('redeemed_at', { ascending: false }).limit(limit);
  if (customerId) q = q.eq('customer_id', customerId);
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
};

export const getCoinsProgramStats = async () => {
  const [{ count: enrolled }, { data: ledger }] = await Promise.all([
    supabase.from('coin_enrollments').select('customer_id', { count: 'exact', head: true }).is('revoked_at', null),
    supabase.from('coin_ledger').select('coins').gte('created_at', new Date(Date.now() - 30 * 86400000).toISOString()).limit(10000),
  ]);
  const earned = (ledger || []).filter((r) => r.coins > 0).reduce((s, r) => s + r.coins, 0);
  const spent = (ledger || []).filter((r) => r.coins < 0).reduce((s, r) => s - r.coins, 0);
  return { enrolled: enrolled || 0, earned30: earned, spent30: spent };
};

// ── Registrado por el paciente, no verificado (Aviso v3 §7) ─────
// Health records the patient captured in the customer app. Read-only for
// clinical staff (RLS: is_clinical_staff + org); never mixed with
// clinical vitals/notes.
export const getPatientReportedData = async (customerId) => {
  const [recs, em] = await Promise.all([
    supabase.from('patient_health_records')
      .select('kind, client_id, recorded_at, updated_at, data')
      .eq('customer_id', customerId)
      .order('recorded_at', { ascending: false, nullsFirst: false })
      .limit(1000),
    supabase.from('patient_emergency_info').select('info, contacts, updated_at').eq('customer_id', customerId).maybeSingle(),
  ]);
  if (recs.error) throw recs.error;
  if (em.error) throw em.error;
  return { records: recs.data || [], emergency: em.data || null };
};
