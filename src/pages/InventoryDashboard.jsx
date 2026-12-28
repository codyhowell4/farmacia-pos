import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Helmet } from 'react-helmet';
import { Truck, Plus, Edit, Trash2, LogOut, Search, AlertTriangle, Clock, Barcode, History, SlidersHorizontal, Upload, FileSpreadsheet, ChevronDown, ChevronUp, Link2, X, RefreshCw, UserCircle, ImagePlus } from 'lucide-react';
import ApoloBrand from '@/components/ApoloBrand';
import StaffProfile from '@/components/StaffProfile';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/components/ui/use-toast';
import { logAudit, AUDIT_ACTIONS } from '@/lib/auditLog';
import { formatMXN } from '@/lib/currency';
import { getInventoryWithSupplier, getInventoryItemByBarcode, upsertInventoryItem, deleteInventoryItem, deleteAllInventory, createStockAdjustment, getInventoryMovements, getSuppliers, bulkInsertInventory, getAllInventoryBatches, restockInventoryItem, updateInventoryBatch, isServiceItem, getProductLinks, getAllProductLinks, addProductLink, removeProductLink, buildLinkedStockMap, uploadInventoryImage } from '@/lib/db';
import { isAntibioticName } from '@/lib/antibiotics';
import { fmtDate, daysUntil, expiryLabel } from '@/lib/dateFormat';

const LOW_STOCK_THRESHOLD = 0;
const waitForDialogUnmount = () => new Promise(resolve => setTimeout(resolve, 0));

// Cache-first loading: the full catalog (~1000 rows) renders instantly from
// the last snapshot while fresh data loads in the background. All staff see
// the same org catalog, so the snapshot is shared across users of this PC.
const INV_CACHE_PREFIX = 'inv_cache_v1_';
const readInvCache = (key) => {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || 'null');
    return parsed && Array.isArray(parsed.items) ? parsed : null;
  } catch { return null; }
};
const findInvCache = () => {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(INV_CACHE_PREFIX)) {
        const cached = readInvCache(k);
        if (cached) return cached;
      }
    }
  } catch { /* localStorage unavailable */ }
  return null;
};

const getExpiryStatus = (expirationDate) => {
  if (!expirationDate) return null;
  // Local calendar days (no UTC off-by-one): a product expires AFTER its date
  const daysUntilExpiry = daysUntil(expirationDate);
  if (daysUntilExpiry == null) return null;
  const label = expiryLabel(daysUntilExpiry);
  const date = fmtDate(expirationDate);
  if (daysUntilExpiry < 0) return { label, date, color: 'bg-red-100 text-red-700', days: daysUntilExpiry };
  if (daysUntilExpiry <= 30) return { label, date, color: 'bg-orange-100 text-orange-700', days: daysUntilExpiry };
  if (daysUntilExpiry <= 90) return { label, date, color: 'bg-yellow-100 text-yellow-700', days: daysUntilExpiry };
  return { label, date, color: 'bg-green-100 text-green-700', days: daysUntilExpiry };
};

const InventoryDashboard = () => {
  const { logout, user } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  // Snapshot from the last visit — renders instantly, then the background
  // reload (mount effect) replaces it with fresh data.
  const initialCacheRef = useRef(undefined);
  if (initialCacheRef.current === undefined) initialCacheRef.current = findInvCache();
  const initialCache = initialCacheRef.current;
  const [inventory, setInventory] = useState(initialCache?.items || []);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState('name');
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [alertFilter, setAlertFilter] = useState(null);
  const [adjustmentItem, setAdjustmentItem] = useState(null);
  const [isAdjustmentDialogOpen, setIsAdjustmentDialogOpen] = useState(false);
  const [adjustmentHistory, setAdjustmentHistory] = useState([]);
  const [showHistoryItem, setShowHistoryItem] = useState(null);
  const [formData, setFormData] = useState({
    name: '', use: '', cost: '', price: '', quantity: '',
    lowStockThreshold: LOW_STOCK_THRESHOLD.toString(),
    pharmacyLocation: '', warehouseLocation: '', barcode: '', expirationDate: '',
    requiresPrescription: false, controlledGroup: '', batchNumber: '', supplierId: '', department: '', itemType: 'product',
    notes: '', laboratorio: '', imageUrl: '',
  });
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState('');
  const [suppliers, setSuppliers] = useState([]);
  const [adjustmentForm, setAdjustmentForm] = useState({
    newQuantity: '', reason: '',
  });

  // Restock (registrar compra) state
  const [restockItem, setRestockItem] = useState(null);
  const [isRestockOpen, setIsRestockOpen] = useState(false);
  const [restockForm, setRestockForm] = useState({ quantity: '', expirationDate: '', batchNumber: '', cost: '' });
  const [isRestockSaving, setIsRestockSaving] = useState(false);
  const [batchesByItem, setBatchesByItem] = useState(() => {
    const map = {};
    for (const b of initialCache?.batches || []) {
      if (!map[b.inventory_id]) map[b.inventory_id] = [];
      map[b.inventory_id].push(b);
    }
    return map;
  });
  const editingBatches = editingItem ? batchesByItem[editingItem.id] || [] : [];
  const [batchDateDrafts, setBatchDateDrafts] = useState({});
  const [savingBatchId, setSavingBatchId] = useState(null);

  // Productos vinculados: edit-modal list + org-wide links for the
  // low-stock banner's "cubierto por vinculados" annotation
  const [linkedProducts, setLinkedProducts] = useState([]);
  const [linkSearch, setLinkSearch] = useState('');
  const [allLinks, setAllLinks] = useState(initialCache?.links || []);

  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [isBulkEditOpen, setIsBulkEditOpen] = useState(false);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);
  const [bulkEditForm, setBulkEditForm] = useState({ department: '', supplierId: '', itemType: '', requiresPrescription: 'keep' });

  // CSV import state
  const [isImportDialogOpen, setIsImportDialogOpen] = useState(false);
  const [importRows, setImportRows] = useState([]);
  const [importErrors, setImportErrors] = useState([]);
  const [importFileName, setImportFileName] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [importMode, setImportMode] = useState('add'); // 'add' | 'replace'
  const [lowStockExpanded, setLowStockExpanded] = useState(false);
  const [expiringExpanded, setExpiringExpanded] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  useEffect(() => { loadInventory(); loadSuppliers(); }, [user?.locationId]);

  // Debounce state for the live barcode lookup in the add/edit form.
  const barcodeLookupRef = useRef({ timer: null, seq: 0 });
  useEffect(() => () => clearTimeout(barcodeLookupRef.current.timer), []);

  // Product photo: preview the picked file (object URL revoked on change)
  useEffect(() => {
    if (!imageFile) { setImagePreview(''); return undefined; }
    const url = URL.createObjectURL(imageFile);
    setImagePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  // The table renders the first slice only — rendering ~1000 rows at once is
  // what made the module feel slow. Reset the slice whenever the list shape changes.
  const [visibleCount, setVisibleCount] = useState(100);
  useEffect(() => { setVisibleCount(100); }, [searchTerm, alertFilter, sortBy]);

  const loadSuppliers = async () => {
    try {
      const data = await getSuppliers();
      setSuppliers(Array.isArray(data) ? data : []);
    } catch (e) {
      console.error(e);
    }
  };

  const loadInventory = async () => {
    // Independent queries — fire in parallel; each keeps its old fail-soft
    // behavior (a failed slice leaves its previous state untouched, except
    // links which default to []).
    const [items, batches, links] = await Promise.all([
      // Load the full org catalog (no location filter): the management
      // view must find every product, including items with no/other location.
      getInventoryWithSupplier().catch(e => {
        console.error(e);
        return null;
      }),
      getAllInventoryBatches().catch(e => {
        console.error('Could not load inventory batches:', e);
        return null;
      }),
      // product_links table may not exist yet (migration pending) — links are optional
      getAllProductLinks().catch(e => {
        console.warn('Could not load product links:', e?.message);
        return [];
      }),
    ]);
    if (items) setInventory(items);
    if (batches) {
      const map = {};
      for (const b of batches) {
        if (!map[b.inventory_id]) map[b.inventory_id] = [];
        map[b.inventory_id].push(b);
      }
      setBatchesByItem(map);
    }
    setAllLinks(links || []);
    // Refresh the snapshot for the next visit (only when the two critical
    // slices loaded, so a failed batches query doesn't poison the cache).
    if (items && batches) {
      try {
        localStorage.setItem(`${INV_CACHE_PREFIX}${user?.id || 'anon'}`, JSON.stringify({ ts: Date.now(), items, batches, links: links || [] }));
      } catch { /* quota exceeded — non-fatal */ }
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try { await loadInventory(); } finally { setIsRefreshing(false); }
  };

  const handleLogout = () => { logout(); navigate('/login'); };

  const handleSubmit = async (e) => {
    e.preventDefault();
    // R2-13: an antibiotic saved without the Rx flag slips past the register
    // barrier entirely — require an explicit confirmation to leave it off.
    if (!formData.requiresPrescription && isAntibioticName(formData.name)) {
      const ok = window.confirm('Este producto parece ser un antibiótico — normalmente requiere receta. ¿Continuar sin marcarlo?');
      if (!ok) return;
    }
    const threshold = parseInt(formData.lowStockThreshold) || LOW_STOCK_THRESHOLD;
    let productSaved = false;
    try {
      // Photo first: a failed upload aborts the save so the form data survives
      let imageUrl = formData.imageUrl || null;
      if (imageFile) {
        imageUrl = await uploadInventoryImage(imageFile);
      }
      const item = {
        ...(editingItem ? { id: editingItem.id } : {}),
        name: formData.name,
        use: formData.use,
        cost: parseFloat(formData.cost),
        price: parseFloat(formData.price),
        quantity: parseInt(formData.quantity),
        low_stock_threshold: threshold,
        location_id: user.locationId,
        warehouse_location: formData.warehouseLocation,
        barcode: formData.barcode || null,
        expiration_date: formData.expirationDate || null,
        requires_prescription: formData.requiresPrescription,
        controlled_group: formData.controlledGroup || null,
        batch_number: formData.batchNumber || null,
        supplier_id: formData.supplierId || null,
        department: formData.department || null,
        item_type: formData.itemType || 'product',
        notes: formData.notes.trim() || null,
        laboratorio: formData.laboratorio.trim() || null,
        image_url: imageUrl,
      };
      await upsertInventoryItem(item);
      productSaved = true;
      // A single registered lot controls the date shown in the inventory list.
      // Keep it in sync with the normal edit field so staff don't need SQL.
      const singleBatch = editingBatches.length === 1 ? editingBatches[0] : null;
      const batchDateChanged = singleBatch && (singleBatch.expiration_date || '') !== (item.expiration_date || '');
      if (batchDateChanged) {
        await updateInventoryBatch(singleBatch.id, { expiration_date: item.expiration_date });
      }
      logAudit({
        action: editingItem ? AUDIT_ACTIONS.INVENTORY_EDIT : AUDIT_ACTIONS.INVENTORY_ADD,
        user,
        details: editingItem
          ? `Editado: ${formData.name}${batchDateChanged ? ` | Caducidad de lote ${singleBatch.batch_number || 'sin número'}: ${fmtDate(singleBatch.expiration_date)} → ${fmtDate(item.expiration_date)}` : ''}`
          : `Agregado: ${formData.name} | Cantidad: ${formData.quantity} | Rx: ${formData.requiresPrescription ? 'sí' : 'no'}`,
      });
      toast({ title: editingItem ? 'Medicamento actualizado' : 'Medicamento agregado' });
      setIsDialogOpen(false);
      resetForm();
      await waitForDialogUnmount();
      await loadInventory();
    } catch (err) {
      toast({
        title: productSaved ? 'Guardado parcial' : 'Error',
        description: productSaved
          ? `El medicamento se actualizó, pero no se pudo corregir el lote: ${err.message}`
          : err.message,
        variant: 'destructive',
      });
    }
  };

  const startEditingItem = (item) => {
    const itemBatches = batchesByItem[item.id] || [];
    const singleBatch = itemBatches.length === 1 ? itemBatches[0] : null;
    setEditingItem(item);
    setBatchDateDrafts(Object.fromEntries(itemBatches.map(b => [b.id, b.expiration_date || ''])));
    setFormData({
      name: item.name,
      use: item.use,
      cost: item.cost.toString(),
      price: item.price.toString(),
      quantity: item.quantity.toString(),
      lowStockThreshold: (item.low_stock_threshold || LOW_STOCK_THRESHOLD).toString(),
      pharmacyLocation: item.location_id || '',
      warehouseLocation: item.warehouse_location || '',
      barcode: item.barcode || '',
      expirationDate: singleBatch ? singleBatch.expiration_date || '' : item.expiration_date || '',
      requiresPrescription: item.requires_prescription || false,
      controlledGroup: item.controlled_group || '',
      batchNumber: item.batch_number || '',
      supplierId: item.supplier_id || '',
      department: item.department || '',
      itemType: item.item_type || 'product',
      notes: item.notes || '',
      laboratorio: item.laboratorio || '',
      imageUrl: item.image_url || '',
    });
    setImageFile(null);
    loadProductLinks(item);
  };

  const handleEdit = (item) => {
    startEditingItem(item);
    setIsDialogOpen(true);
  };

  const handleSaveBatchDate = async (batch) => {
    const nextDate = batchDateDrafts[batch.id] || '';
    if ((batch.expiration_date || '') === nextDate) return;
    setSavingBatchId(batch.id);
    try {
      await updateInventoryBatch(batch.id, { expiration_date: nextDate || null });
      setBatchesByItem(prev => {
        const itemBatches = (prev[batch.inventory_id] || [])
          .map(b => b.id === batch.id ? { ...b, expiration_date: nextDate || null } : b)
          .sort((a, b) => (a.expiration_date || '9999-12-31').localeCompare(b.expiration_date || '9999-12-31'));
        return { ...prev, [batch.inventory_id]: itemBatches };
      });
      if (editingBatches.length === 1) {
        setFormData(prev => ({ ...prev, expirationDate: nextDate }));
      }
      logAudit({
        action: AUDIT_ACTIONS.INVENTORY_EDIT,
        user,
        details: `Caducidad de lote corregida: ${editingItem?.name || batch.inventory_id} | Lote ${batch.batch_number || 'sin número'}: ${fmtDate(batch.expiration_date)} → ${fmtDate(nextDate)}`,
      });
      toast({ title: 'Caducidad del lote actualizada', description: `${batch.batch_number || 'Lote sin número'}: ${fmtDate(nextDate)}` });
      await loadInventory();
    } catch (err) {
      toast({ title: 'No se pudo actualizar el lote', description: err.message, variant: 'destructive' });
    } finally {
      setSavingBatchId(null);
    }
  };

  // Linked products shown in the edit modal: resolve each link's other
  // side against the already-loaded inventory (no extra fetch needed).
  const loadProductLinks = async (item) => {
    setLinkedProducts([]);
    setLinkSearch('');
    try {
      const links = await getProductLinks(item.id);
      const resolved = links.map(link => {
        const otherId = link.product_a_id === item.id ? link.product_b_id : link.product_a_id;
        const linked = inventory.find(i => i.id === otherId);
        return linked
          ? { linkId: link.id, id: linked.id, name: linked.name, quantity: linked.quantity || 0, price: linked.price }
          : null;
      }).filter(Boolean);
      setLinkedProducts(resolved);
    } catch (e) {
      // product_links table may not exist yet (migration pending) — links are optional
      console.warn('Could not load product links:', e?.message);
    }
  };

  const handleAddLink = async (linkedItem) => {
    if (!editingItem) return;
    try {
      const link = await addProductLink(editingItem.id, linkedItem.id);
      setLinkedProducts(prev => [...prev, { linkId: link.id, id: linkedItem.id, name: linkedItem.name, quantity: linkedItem.quantity || 0, price: linkedItem.price }]);
      setAllLinks(prev => [...prev, { id: link.id, product_a_id: link.product_a_id, product_b_id: link.product_b_id }]);
      setLinkSearch('');
      toast({ title: 'Producto vinculado', description: linkedItem.name });
    } catch (err) {
      toast({ title: 'Error al vincular', description: err.message, variant: 'destructive' });
    }
  };

  const handleRemoveLink = async (entry) => {
    try {
      await removeProductLink(entry.linkId);
      setLinkedProducts(prev => prev.filter(p => p.linkId !== entry.linkId));
      setAllLinks(prev => prev.filter(l => l.id !== entry.linkId));
      toast({ title: 'Vínculo eliminado', description: entry.name });
    } catch (err) {
      toast({ title: 'Error al quitar el vínculo', description: err.message, variant: 'destructive' });
    }
  };

  const handleAdjustStock = (item) => {
    setAdjustmentItem(item);
    setAdjustmentForm({
      newQuantity: item.quantity.toString(),
      reason: '',
    });
    setIsAdjustmentDialogOpen(true);
  };

  const resetAdjustmentForm = () => {
    setAdjustmentForm({ newQuantity: '', reason: '' });
  };

  const closeAdjustmentModal = async () => {
    setIsAdjustmentDialogOpen(false);
    await waitForDialogUnmount();
    setAdjustmentItem(null);
    resetAdjustmentForm();
  };

  const submitAdjustment = async () => {
    if (!adjustmentForm.reason.trim()) {
      toast({ title: 'Motivo requerido', description: 'Debes proporcionar un motivo para el ajuste', variant: 'destructive' });
      return;
    }
    
    const newQty = parseInt(adjustmentForm.newQuantity);
    if (isNaN(newQty) || newQty < 0) {
      toast({ title: 'Cantidad inválida', description: 'La cantidad debe ser un número positivo', variant: 'destructive' });
      return;
    }

    try {
      await createStockAdjustment({
        inventory_id: adjustmentItem.id,
        previous_quantity: adjustmentItem.quantity,
        new_quantity: newQty,
        reason: adjustmentForm.reason,
      });
      
      logAudit({
        action: AUDIT_ACTIONS.INVENTORY_EDIT,
        user,
        details: `Ajuste de stock: ${adjustmentItem.name} de ${adjustmentItem.quantity} a ${newQty}. Motivo: ${adjustmentForm.reason}`,
      });
      
      toast({ title: 'Stock ajustado', description: `Cantidad actualizada de ${adjustmentItem.quantity} a ${newQty}` });
      await closeAdjustmentModal();
      await loadInventory();
    } catch (err) {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    }
  };

  const handleRestock = (item) => {
    setRestockItem(item);
    setRestockForm({
      quantity: '',
      expirationDate: '',
      batchNumber: '',
      cost: item.cost != null ? String(item.cost) : '',
    });
    setIsRestockOpen(true);
  };

  const closeRestockModal = async () => {
    setIsRestockOpen(false);
    await waitForDialogUnmount();
    setRestockItem(null);
    setRestockForm({ quantity: '', expirationDate: '', batchNumber: '', cost: '' });
  };

  const submitRestock = async () => {
    const qty = parseInt(restockForm.quantity);
    if (isNaN(qty) || qty <= 0) {
      toast({ title: 'Cantidad inválida', description: 'Ingresa la cantidad comprada (mayor a 0)', variant: 'destructive' });
      return;
    }
    const cost = restockForm.cost !== '' ? parseFloat(restockForm.cost) : null;
    if (restockForm.cost !== '' && (isNaN(cost) || cost < 0)) {
      toast({ title: 'Costo inválido', description: 'El costo debe ser un número positivo', variant: 'destructive' });
      return;
    }

    setIsRestockSaving(true);
    try {
      const result = await restockInventoryItem({
        inventoryId: restockItem.id,
        quantityAdded: qty,
        expirationDate: restockForm.expirationDate || null,
        batchNumber: restockForm.batchNumber.trim() || null,
        cost,
      });

      logAudit({
        action: AUDIT_ACTIONS.INVENTORY_EDIT,
        user,
        details: `Compra: ${restockItem.name} +${qty} unidades (${result.previous_quantity} → ${result.new_quantity})${restockForm.batchNumber ? `, lote ${restockForm.batchNumber}` : ''}${restockForm.expirationDate ? `, caduca ${fmtDate(restockForm.expirationDate)}` : ''}${cost != null ? `, costo ${formatMXN(cost)}` : ''}`,
      });

      toast({ title: 'Compra registrada', description: `${restockItem.name}: ${result.previous_quantity} → ${result.new_quantity} unidades` });
      await closeRestockModal();
      await loadInventory();
    } catch (err) {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    } finally {
      setIsRestockSaving(false);
    }
  };

  const viewAdjustmentHistory = async (item) => {
    try {
      const history = await getInventoryMovements(item.id);
      setAdjustmentHistory(history);
      setShowHistoryItem(item);
    } catch (e) {
      toast({ title: 'Error', description: 'No se pudo cargar el historial', variant: 'destructive' });
    }
  };

  const handleDelete = async (id) => {
    try {
      const item = inventory.find(i => i.id === id);
      await deleteInventoryItem(id);
      await loadInventory();
      logAudit({ action: AUDIT_ACTIONS.INVENTORY_DELETE, user, details: `Eliminado: ${item?.name || id}` });
      toast({ title: 'Medicamento eliminado' });
    } catch (e) {
      toast({ title: 'Error', description: e.message, variant: 'destructive' });
    }
  };

  // ── BULK SELECTION HANDLERS ──
  const toggleSelect = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (filteredInventory.length > 0 && selectedIds.size === filteredInventory.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredInventory.map(i => i.id)));
    }
  };

  const clearSelection = () => setSelectedIds(new Set());

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    if (!confirm(`¿Eliminar ${selectedIds.size} medicamento(s)? Esta acción no se puede deshacer.`)) return;
    setIsBulkProcessing(true);
    let failed = 0;
    for (const id of selectedIds) {
      try {
        await deleteInventoryItem(id);
      } catch {
        failed++;
      }
    }
    const succeeded = selectedIds.size - failed;
    logAudit({ action: AUDIT_ACTIONS.INVENTORY_DELETE, user, details: `Eliminación masiva: ${succeeded} artículo(s)${failed ? ` | ${failed} con error` : ''}` });
    toast({
      title: failed ? 'Eliminación parcial' : 'Medicamentos eliminados',
      description: failed ? `${succeeded} eliminados, ${failed} con error` : `${succeeded} medicamento(s) eliminados`,
      variant: failed ? 'destructive' : 'default',
    });
    clearSelection();
    setIsBulkProcessing(false);
    await loadInventory();
  };

  const openBulkEdit = () => {
    setBulkEditForm({ department: '', supplierId: '', itemType: '', requiresPrescription: 'keep' });
    setIsBulkEditOpen(true);
  };

  const handleBulkEdit = async () => {
    const updates = {};
    if (bulkEditForm.department.trim()) updates.department = bulkEditForm.department.trim();
    if (bulkEditForm.supplierId) updates.supplier_id = bulkEditForm.supplierId;
    if (bulkEditForm.itemType) updates.item_type = bulkEditForm.itemType;
    if (bulkEditForm.requiresPrescription !== 'keep') updates.requires_prescription = bulkEditForm.requiresPrescription === 'yes';

    if (Object.keys(updates).length === 0) {
      toast({ title: 'Sin cambios', description: 'Selecciona al menos un campo para actualizar', variant: 'destructive' });
      return;
    }

    setIsBulkProcessing(true);
    let failed = 0;
    for (const id of selectedIds) {
      const item = inventory.find(i => i.id === id);
      if (!item) { failed++; continue; }
      try {
        await upsertInventoryItem({ ...item, ...updates });
      } catch {
        failed++;
      }
    }
    const succeeded = selectedIds.size - failed;
    logAudit({ action: AUDIT_ACTIONS.INVENTORY_EDIT, user, details: `Edición masiva: ${succeeded} artículo(s): ${Object.keys(updates).map((k) => ({ department: 'departamento', supplier_id: 'proveedor', item_type: 'tipo', requires_prescription: 'receta' }[k] || k)).join(', ')}${failed ? ` | ${failed} con error` : ''}` });
    toast({
      title: failed ? 'Edición parcial' : 'Medicamentos actualizados',
      description: failed ? `${succeeded} actualizados, ${failed} con error` : `${succeeded} medicamento(s) actualizados`,
      variant: failed ? 'destructive' : 'default',
    });
    setIsBulkEditOpen(false);
    clearSelection();
    setIsBulkProcessing(false);
    await loadInventory();
  };

  const resetForm = () => {
    setFormData({ name: '', use: '', cost: '', price: '', quantity: '', lowStockThreshold: LOW_STOCK_THRESHOLD.toString(), pharmacyLocation: '', warehouseLocation: '', barcode: '', expirationDate: '', requiresPrescription: false, controlledGroup: '', batchNumber: '', supplierId: '', department: '', itemType: 'product', notes: '', laboratorio: '', imageUrl: '' });
    setImageFile(null);
    setEditingItem(null);
    setBatchDateDrafts({});
    setLinkedProducts([]);
    setLinkSearch('');
  };

  // CSV import helpers
  const parseMoney = (value) => {
    if (value === null || value === undefined || String(value).trim() === '') return 0;
    const cleaned = String(value).replace(/^\$/, '').replace(/,/g, '').trim();
    const number = parseFloat(cleaned);
    return Number.isFinite(number) ? Math.round(number * 100) / 100 : 0;
  };

  const parseQuantity = (value) => {
    if (value === null || value === undefined || String(value).trim() === '') return 0;
    const cleaned = String(value).replace(/,/g, '').trim();
    const number = parseFloat(cleaned);
    return Number.isFinite(number) ? Math.round(number) : 0;
  };

  const normalizeName = (value) => (value || '').toString().trim().replace(/\s+/g, ' ');
  const normalizeDepartment = (value) => (value || '').toString().trim();
  const normalizeText = (value) => {
    const s = (value ?? '').toString().trim();
    return s === '' ? null : s;
  };

  // Accepts YYYY-MM-DD or DD/MM/YYYY (Mexican order) — returns YYYY-MM-DD or null
  const parseDate = (value) => {
    const s = (value ?? '').toString().trim();
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (m) {
      const [, a, b, y] = m;
      const month = String(Math.min(Math.max(parseInt(b), 1), 12)).padStart(2, '0');
      const day = String(Math.min(Math.max(parseInt(a), 1), 31)).padStart(2, '0');
      return `${y}-${month}-${day}`;
    }
    return null;
  };

  const parseBool = (value) => {
    const s = (value ?? '').toString().trim().toLowerCase();
    return ['si', 'sí', 'yes', 'true', '1', 'rx'].includes(s);
  };

  // Look up a value from a CSV record trying multiple header variants
  const pick = (record, ...keys) => {
    for (const k of keys) {
      if (record[k] !== undefined && record[k] !== null && String(record[k]).trim() !== '') return record[k];
    }
    return undefined;
  };

  const parseCsvRows = (records) => {
    const rows = [];
    const errors = [];

    records.forEach((record, index) => {
      const line = index + 2;
      const name = normalizeName(pick(record, 'Producto', 'producto', 'PRODUCTO', 'Nombre', 'nombre', 'NOMBRE', 'Name', 'name'));
      const use = normalizeDepartment(pick(record, 'Para Que Es', 'para que es', 'ParaQueEs', 'Indicación', 'Indicacion', 'indicación', 'Uso', 'uso', 'Use', 'use'));
      const cost = parseMoney(pick(record, 'Costo', 'costo', 'COSTO', 'Cost', 'cost'));
      const price = parseMoney(pick(record, 'Venta', 'venta', 'VENTA', 'Precio', 'precio', 'Price', 'price'));
      const quantity = parseQuantity(pick(record, 'Existencia', 'existencia', 'EXISTENCIA', 'Cantidad', 'cantidad', 'Stock', 'stock', 'Quantity', 'quantity'));
      const department = normalizeDepartment(pick(record, 'Departamento', 'departamento', 'DEPARTAMENTO', 'Depto', 'depto', 'Categoria', 'Categoría', 'Category', 'category'));
      const threshold = pick(record, 'Umbral', 'umbral', 'Stock Mínimo', 'Stock Minimo', 'stock_minimo', 'Min Stock', 'low_stock_threshold');
      const barcode = normalizeText(pick(record, 'Codigo', 'codigo', 'CODIGO', 'Código', 'código', 'Codigo de Barras', 'codigo de barras', 'Código de Barras', 'Barcode', 'barcode', 'UPC', 'upc', 'EAN', 'ean', 'Clave', 'clave'));
      const expirationDate = parseDate(pick(record, 'Vencimiento', 'vencimiento', 'Caducidad', 'caducidad', 'Fecha de Vencimiento', 'Expiration', 'expiration_date', 'Expira'));
      const batchNumber = normalizeText(pick(record, 'Lote', 'lote', 'LOTE', 'Batch', 'batch_number', 'Numero de Lote', 'Número de Lote'));
      const warehouseLocation = normalizeText(pick(record, 'Almacén', 'almacen', 'Almacen', 'ALMACÉN', 'Ubicación', 'Ubicacion', 'ubicacion', 'Warehouse', 'warehouse_location', 'Pasillo'));
      const requiresPrescription = parseBool(pick(record, 'Receta', 'receta', 'Rx', 'rx', 'RX', 'Requiere Receta', 'requiere_receta', 'Prescription'));
      const supplierName = normalizeText(pick(record, 'Proveedor', 'proveedor', 'PROVEEDOR', 'Supplier', 'supplier'));
      const laboratorio = normalizeText(pick(record, 'Laboratorio', 'laboratorio', 'LABORATORIO', 'Lab', 'lab', 'Manufacturer', 'manufacturer'));
      const itemTypeRaw = (pick(record, 'Tipo', 'tipo', 'Type', 'item_type') ?? '').toString().trim().toLowerCase();
      const itemType = ['servicio', 'service'].includes(itemTypeRaw) ? 'service' : 'product';
      const notes = normalizeText(pick(record, 'Notas', 'notas', 'NOTAS', 'Notes', 'notes', 'Notas Generales'));

      if (!name) {
        errors.push({ line, reason: 'Falta el nombre del producto', record });
        return;
      }

      // Resolve supplier by name (case-insensitive); if not found, import without supplier
      let supplierId = null;
      if (supplierName) {
        const match = suppliers.find(s => s.name.toLowerCase() === supplierName.toLowerCase());
        if (match) supplierId = match.id;
      }

      rows.push({
        name,
        cost,
        price,
        quantity,
        department: department || null,
        use: use || department || null,
        laboratorio,
        low_stock_threshold: threshold !== undefined ? parseQuantity(threshold) : LOW_STOCK_THRESHOLD,
        location_id: user?.locationId || null,
        barcode,
        warehouse_location: warehouseLocation,
        expiration_date: expirationDate,
        // R2-13: antibiotics always import with the Rx flag on, even when the
        // CSV has no Receta column (same validator as tools/import-inventory-csv.js).
        requires_prescription: requiresPrescription || isAntibioticName(name),
        batch_number: batchNumber,
        supplier_id: supplierId,
        item_type: itemType,
        notes,
        sales_count: 0,
      });
    });

    return { rows, errors };
  };

  const handleImportFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportFileName(file.name);
    setImportRows([]);
    setImportErrors([]);
    setImportResult(null);

    try {
      const { parse } = await import('csv-parse/browser/esm/sync');
      const text = await file.text();
      const records = parse(text, { columns: true, skip_empty_lines: true, trim: true });
      const { rows, errors } = parseCsvRows(records);
      setImportRows(rows);
      setImportErrors(errors);
      if (rows.length === 0) {
        toast({ title: 'CSV vacío o inválido', description: 'No se encontraron productos válidos.', variant: 'destructive' });
      }
    } catch (err) {
      toast({ title: 'Error leyendo CSV', description: err.message, variant: 'destructive' });
      setImportFileName('');
    }
  };

  const handleImport = async () => {
    if (importRows.length === 0) return;

    if (importMode === 'replace') {
      const ok = confirm(
        `⚠️ MODO REEMPLAZO: Se eliminarán TODOS los productos actuales del inventario y se reemplazarán con los ${importRows.length} del CSV.\n\n¿Estás seguro de continuar?`
      );
      if (!ok) return;
    }

    setIsImporting(true);
    try {
      if (importMode === 'replace') {
        await deleteAllInventory(user?.locationId);
        logAudit({ action: AUDIT_ACTIONS.INVENTORY_DELETE, user, details: `CSV replace: wiped inventory before importing ${importFileName}` });
      }
      const { inserted, errors } = await bulkInsertInventory(importRows);
      setImportResult({ inserted, errors: errors.length });
      logAudit({ action: AUDIT_ACTIONS.INVENTORY_ADD, user, details: `CSV import (${importMode}): ${inserted} products from ${importFileName}` });
      toast({ title: 'Importación completada', description: `${inserted} productos importados.` });
      if (errors.length === 0) {
        setTimeout(() => {
          setIsImportDialogOpen(false);
          resetImportState();
          loadInventory();
        }, 1500);
      } else {
        loadInventory();
      }
    } catch (err) {
      toast({ title: 'Error al importar', description: err.message, variant: 'destructive' });
    } finally {
      setIsImporting(false);
    }
  };

  const resetImportState = () => {
    setImportRows([]);
    setImportErrors([]);
    setImportFileName('');
    setImportResult(null);
  };

  const closeImportDialog = () => {
    setIsImportDialogOpen(false);
    resetImportState();
  };

  // Handle barcode scan in the add/edit form. If the code already belongs to
  // a product, switch the dialog to editing THAT product — otherwise the save
  // fails with the duplicate-barcode error after filling the whole form.
  const handleBarcodeScan = (barcode) => {
    if (!barcode) return;
    const existingItem = inventory.find(item => item.barcode === barcode);
    if (existingItem) {
      if (editingItem?.id !== existingItem.id) {
        startEditingItem(existingItem);
        toast({ title: 'Código ya registrado', description: `Pertenece a "${existingItem.name}" — estás editando el producto existente.` });
      }
      return;
    }
    // Not in the loaded list — it may be stale (product added from another
    // PC/tab since page load). Debounce a live DB lookup to catch that.
    if (editingItem) return;
    const lookup = barcodeLookupRef.current;
    clearTimeout(lookup.timer);
    const seq = ++lookup.seq;
    lookup.timer = setTimeout(async () => {
      try {
        const found = await getInventoryItemByBarcode(barcode);
        if (seq !== barcodeLookupRef.current.seq) return; // user kept typing
        if (!found) return;
        setInventory(prev => prev.some(i => i.id === found.id) ? prev : [...prev, found]);
        startEditingItem(found);
        toast({ title: 'Código ya registrado', description: `Pertenece a "${found.name}" — estás editando el producto existente.` });
      } catch (e) {
        console.warn('Barcode lookup failed:', e?.message);
      }
    }, 400);
  };

  // Expiration is tracked per batch: the effective date is the earliest
  // expiring batch when batches exist, else the item-level field (legacy/CSV).
  // Sort here as well as in the query so a just-edited date takes effect
  // immediately, even before the next background reload finishes.
  const getItemExpiryDate = (item) => {
    const batches = batchesByItem[item.id];
    if (!batches || batches.length === 0) return item.expiration_date;
    const dated = batches
      .filter(b => b.expiration_date)
      .sort((a, b) => a.expiration_date.localeCompare(b.expiration_date));
    return dated.length > 0 ? dated[0].expiration_date : item.expiration_date;
  };

  const getItemBatchSummary = (item) => {
    const batches = batchesByItem[item.id];
    if (!batches || batches.length === 0) return item.batch_number || '-';
    const first = batches.find(b => b.expiration_date) || batches[0];
    const label = first?.batch_number || '-';
    return batches.length > 1 ? `${label} (+${batches.length - 1})` : label;
  };

  const isItemExpiring = (item) => {
    if (isServiceItem(item)) return false; // services have no expiry to track
    const d = getItemExpiryDate(item);
    if (!d) return false;
    const s = getExpiryStatus(d);
    return s && s.days <= 90;
  };

  // Services don't track stock — excluded from low-stock/alert logic
  const lowStockItems = useMemo(
    () => inventory.filter(item => !isServiceItem(item) && item.quantity > 0 && item.quantity <= (item.low_stock_threshold || LOW_STOCK_THRESHOLD)),
    [inventory]
  );
  const expiringItems = useMemo(() => inventory.filter(isItemExpiring), [inventory, batchesByItem]);
  const expiredCount = expiringItems.filter(i => {
    const s = getExpiryStatus(getItemExpiryDate(i));
    return s && s.days < 0;
  }).length;

  // Linked-stock coverage: productId -> { linkedQty, linkedItems }
  const linkedStockMap = useMemo(() => buildLinkedStockMap(inventory, allLinks), [inventory, allLinks]);

  // Candidates for the modal's "vincular producto" search (exclude self + already linked)
  const linkCandidates = (() => {
    if (!editingItem || !linkSearch.trim()) return [];
    const q = linkSearch.toLowerCase().trim();
    const linkedIds = new Set(linkedProducts.map(p => p.id));
    return inventory
      .filter(i => i.id !== editingItem.id && !linkedIds.has(i.id))
      .filter(i => (i.name && i.name.toLowerCase().includes(q)) || (i.barcode && i.barcode.toLowerCase().includes(q)))
      .slice(0, 6);
  })();

  const sortItems = (list) => {
    const sorted = [...list];
    switch (sortBy) {
      case 'sold':       return sorted.sort((a, b) => (b.sales_count || 0) - (a.sales_count || 0) || a.name.localeCompare(b.name));
      case 'most_stock': return sorted.sort((a, b) => (b.quantity || 0) - (a.quantity || 0) || a.name.localeCompare(b.name));
      case 'least_stock':return sorted.sort((a, b) => (a.quantity || 0) - (b.quantity || 0) || a.name.localeCompare(b.name));
      default:           return sorted.sort((a, b) => a.name.localeCompare(b.name));
    }
  };

  const filteredInventory = useMemo(() => sortItems(inventory.filter(item => {
    const q = searchTerm.toLowerCase().trim();
    const matchesSearch = !q || [
      item.name, item.use, item.department, item.barcode, item.batch_number,
      item.warehouse_location, item.pharmacy_location, item.suppliers?.name,
      item.item_type, item.notes, item.laboratorio,
    ].some(field => field && String(field).toLowerCase().includes(q));
    if (isServiceItem(item)) return matchesSearch && !alertFilter; // services never match stock/expiry alerts
    if (alertFilter === 'low_stock') return matchesSearch && item.quantity <= (item.low_stock_threshold || LOW_STOCK_THRESHOLD);
    if (alertFilter === 'expiring') return matchesSearch && isItemExpiring(item);
    return matchesSearch;
  })), [inventory, searchTerm, sortBy, alertFilter, batchesByItem]);

  const visibleItems = filteredInventory.slice(0, visibleCount);

  return (
    <>
      <Helmet><title>Gestión de inventario - Farmacia</title></Helmet>
      <div className="min-h-screen bg-apolo-bg">
        <nav className="bg-white border-b border-slate-200 shadow-sm">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex justify-between items-center h-16">
              <div className="flex items-center space-x-3">
                <ApoloBrand size="md" />
                <div><p className="text-xs text-slate-500">Gestor: {user?.name}</p></div>
              </div>
              <div className="flex items-center gap-2">
                {user?.role === 'admin' && (
                  <Button onClick={() => navigate('/admin')} variant="outline" className="text-apolo-navy border-apolo-navy/30 hover:bg-apolo-navy/5">
                    ← Admin
                  </Button>
                )}
                <Button onClick={() => window.open('/empaque', '_blank')} variant="outline" className="text-apolo-navy border-apolo-navy/30 hover:bg-apolo-navy/5">
                  <Truck className="w-4 h-4 mr-2" />Envíos
                </Button>
                <Button onClick={() => setProfileOpen(true)} variant="outline" className="text-apolo-navy border-apolo-navy/30 hover:bg-apolo-navy/5">
                  <UserCircle className="w-4 h-4 mr-2" />Mi Perfil
                </Button>
                <Button onClick={handleLogout} variant="outline"><LogOut className="w-4 h-4 mr-2" />Cerrar sesión</Button>
              </div>
            </div>
          </div>
        </nav>
        <div className="apolo-greek-key" />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-4">
          <>
            {lowStockItems.length > 0 && (
              <div className={`rounded-xl shadow border-2 transition-all ${alertFilter === 'low_stock' ? 'bg-orange-100 border-orange-500' : 'bg-orange-50 border-orange-200'}`}>
                <div
                  className="flex items-center justify-between p-4 cursor-pointer hover:border-orange-400"
                  onClick={() => setAlertFilter(alertFilter === 'low_stock' ? null : 'low_stock')}>
                  <div className="flex items-center space-x-3">
                    <AlertTriangle className="w-5 h-5 text-orange-600 flex-shrink-0" />
                    <p className="font-semibold text-orange-800">{lowStockItems.length} artículo{lowStockItems.length > 1 ? 's' : ''} con stock bajo</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-orange-600 font-medium whitespace-nowrap">{alertFilter === 'low_stock' ? 'Mostrar todos' : 'Ver artículos'}</span>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setLowStockExpanded(v => !v); }}
                      className="p-1 rounded hover:bg-orange-200 text-orange-700"
                      title={lowStockExpanded ? 'Ocultar lista' : 'Ver lista'}>
                      {lowStockExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                {lowStockExpanded && (
                  <div className="px-4 pb-4">
                    <ul className="text-sm text-orange-700 space-y-0.5">
                      {lowStockItems.map(i => {
                        const linked = linkedStockMap.get(i.id);
                        return (
                          <li key={i.id}>
                            {i.name}
                            {linked && linked.linkedQty > 0 && (
                              <span className="text-green-700 font-medium"> — cubierto por {linked.linkedQty} pzas en vinculados ({linked.linkedItems.map(li => li.name).join(', ')})</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            )}
            {expiringItems.length > 0 && (
              <div className={`rounded-xl shadow border-2 transition-all ${alertFilter === 'expiring' ? 'bg-red-100 border-red-500' : 'bg-red-50 border-red-200'}`}>
                <div
                  className="flex items-center justify-between p-4 cursor-pointer hover:border-red-400"
                  onClick={() => setAlertFilter(alertFilter === 'expiring' ? null : 'expiring')}>
                  <div className="flex items-center space-x-3">
                    <Clock className="w-5 h-5 text-red-600 flex-shrink-0" />
                    <p className="font-semibold text-red-800">{expiringItems.length} artículo{expiringItems.length > 1 ? 's' : ''} caduca{expiringItems.length > 1 ? 'n' : ''} en los próximos 90 días</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-red-600 font-medium whitespace-nowrap">{alertFilter === 'expiring' ? 'Mostrar todos' : 'Ver artículos'}</span>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setExpiringExpanded(v => !v); }}
                      className="p-1 rounded hover:bg-red-200 text-red-700"
                      title={expiringExpanded ? 'Ocultar lista' : 'Ver lista'}>
                      {expiringExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                {expiredCount > 0 && (
                  <p className="px-4 pb-3 text-xs font-semibold text-red-700">
                    {expiredCount} ya caducado{expiredCount === 1 ? '' : 's'} → ver cuarentena en Admin → Reportes
                  </p>
                )}
                {expiringExpanded && (
                  <div className="px-4 pb-4">
                    <p className="text-sm text-red-700">{expiringItems.map(i => i.name).join(', ')}</p>
                  </div>
                )}
              </div>
            )}
          </>

          <div className="bg-white rounded-xl shadow-lg p-6">
            <div className="flex justify-between items-center mb-6 gap-4">
              <div className="relative flex-1 max-w-md">
                <Search className="absolute left-3 top-3 h-5 w-5 text-slate-400" />
                <Input placeholder="Buscar por nombre, indicación, depto, código de barras..." value={searchTerm} onChange={(e) => { setSearchTerm(e.target.value); if (alertFilter) setAlertFilter(null); }} className="pl-10" />
              </div>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className="px-3 py-2 rounded-md border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-apolo-navy"
                title="Ordenar lista"
              >
                <option value="name">A–Z</option>
                <option value="sold">Más vendido</option>
                <option value="most_stock">Más stock</option>
                <option value="least_stock">Menos stock</option>
              </select>
              <Button variant="outline" onClick={handleRefresh} disabled={isRefreshing} title="Recargar la lista (por si otro equipo agregó o cambió productos)">
                <RefreshCw className={`w-4 h-4 mr-2 ${isRefreshing ? 'animate-spin' : ''}`} />Actualizar
              </Button>
              <Button variant="outline" onClick={() => setIsImportDialogOpen(true)}>
                <Upload className="w-4 h-4 mr-2" />Importar CSV
              </Button>
              <Dialog open={isDialogOpen} onOpenChange={(open) => { setIsDialogOpen(open); if (!open) resetForm(); }}>
                <DialogTrigger asChild>
                  <Button className="bg-gradient-to-r from-apolo-navy to-apolo-navy-dark hover:from-apolo-navy-dark hover:to-apolo-navy-dark"><Plus className="w-4 h-4 mr-2" />Agregar medicamento</Button>
                </DialogTrigger>
                <DialogContent className="max-w-2xl">
                  <DialogHeader><DialogTitle>{editingItem ? 'Editar medicamento' : 'Nuevo medicamento'}</DialogTitle></DialogHeader>
                  <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2"><Label>Nombre del medicamento</Label><Input value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} required /></div>
                      <div className="space-y-2"><Label>Para Que Es</Label><Input value={formData.use} onChange={(e) => setFormData({ ...formData, use: e.target.value })} required /></div>
                      <div className="space-y-2"><Label>Departamento</Label><Input value={formData.department} onChange={(e) => setFormData({ ...formData, department: e.target.value })} placeholder="Ej. Analgésicos, Antibióticos" /></div>
                      <div className="space-y-2"><Label>Laboratorio (opcional)</Label><Input value={formData.laboratorio} onChange={(e) => setFormData({ ...formData, laboratorio: e.target.value })} placeholder="Ej. Bayer, Pfizer, Genomma Lab" /></div>
                      <div className="space-y-2">
                        <Label>Tipo</Label>
                        <select
                          value={formData.itemType}
                          onChange={(e) => setFormData({ ...formData, itemType: e.target.value })}
                          className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-apolo-navy"
                        >
                          <option value="product">Producto</option>
                          <option value="service">Servicio</option>
                        </select>
                        {formData.itemType === 'service' && (
                          <p className="text-xs text-teal-700 bg-teal-50 rounded px-2 py-1">Los servicios no llevan control de inventario (stock, caducidad, alertas).</p>
                        )}
                      </div>
                      <div className="space-y-2"><Label>Costo (MXN)</Label><Input type="number" step="0.01" value={formData.cost} onChange={(e) => setFormData({ ...formData, cost: e.target.value })} required /></div>
                      <div className="space-y-2"><Label>Precio de venta (MXN)</Label><Input type="number" step="0.01" value={formData.price} onChange={(e) => setFormData({ ...formData, price: e.target.value })} required /></div>
                      <div className="space-y-2"><Label>Cantidad</Label><Input type="number" value={formData.quantity} onChange={(e) => setFormData({ ...formData, quantity: e.target.value })} required /></div>
                      <div className="space-y-2"><Label>Umbral de alerta de stock bajo</Label><Input type="number" value={formData.lowStockThreshold} onChange={(e) => setFormData({ ...formData, lowStockThreshold: e.target.value })} placeholder="10" /></div>
                      <div className="space-y-2">
                        <Label>{editingBatches.length === 1 ? 'Fecha de vencimiento del lote' : 'Fecha de vencimiento'}</Label>
                        <DateInput value={formData.expirationDate} onChange={(v) => setFormData({ ...formData, expirationDate: v })} />
                        {editingBatches.length === 1 && (
                          <p className="text-xs text-slate-500">Al guardar también se actualiza el lote {editingBatches[0].batch_number || 'sin número'}.</p>
                        )}
                        {editingBatches.length > 1 && (
                          <p className="text-xs text-amber-700">Hay varios lotes: corrige la fecha de cada uno en “Lotes registrados”.</p>
                        )}
                      </div>
                      <div className="space-y-2"><Label>Número de lote</Label><Input value={formData.batchNumber} onChange={(e) => setFormData({ ...formData, batchNumber: e.target.value })} placeholder="Ej. LOT-2024-001" /></div>
                      <div className="space-y-2"><Label>Código de barras (UPC)</Label>
                        <div className="relative">
                          <Barcode className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                          <Input 
                            className="pl-10"
                            value={formData.barcode} 
                            onChange={(e) => {
                              setFormData({ ...formData, barcode: e.target.value });
                              handleBarcodeScan(e.target.value);
                            }} 
                            placeholder="Escanear o escribir código"
                          />
                        </div>
                      </div>
                      <div className="space-y-2"><Label>Ubicación en almacén</Label><Input value={formData.warehouseLocation} onChange={(e) => setFormData({ ...formData, warehouseLocation: e.target.value })} required placeholder="Ej. Pasillo 5, Estante B" /></div>
                      <div className="space-y-2">
                        <Label>Proveedor</Label>
                        <select
                          value={formData.supplierId}
                          onChange={(e) => setFormData({ ...formData, supplierId: e.target.value })}
                          className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-apolo-navy"
                        >
                          <option value="">Sin proveedor</option>
                          {suppliers.map(s => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-2 flex items-center gap-3 pt-1">
                        <input
                          type="checkbox"
                          id="requiresPrescription"
                          checked={formData.requiresPrescription}
                          onChange={(e) => setFormData({ ...formData, requiresPrescription: e.target.checked })}
                          className="w-4 h-4 rounded border-slate-300 text-apolo-navy cursor-pointer"
                        />
                        <Label htmlFor="requiresPrescription" className="cursor-pointer">
                          Requiere receta médica (Rx) — el cajero debe ingresar el número de receta al cobrar
                        </Label>
                      </div>
                      <div className="space-y-2">
                        <Label>Sustancia controlada (LGS 245-255)</Label>
                        <select
                          value={formData.controlledGroup}
                          onChange={(e) => setFormData({ ...formData, controlledGroup: e.target.value })}
                          className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-apolo-navy"
                        >
                          <option value="">No controlado</option>
                          <option value="II">Grupo II — estupefaciente</option>
                          <option value="III">Grupo III — psicotrópico</option>
                        </select>
                        {formData.controlledGroup && (
                          <p className="text-xs text-red-700 bg-red-50 rounded px-2 py-1">
                            Requiere receta foliada COFEPRIS — no puede emitirse por vía electrónica.
                          </p>
                        )}
                      </div>
                      {editingBatches.length > 1 && (
                        <div className="md:col-span-2 space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3">
                          <div>
                            <Label>Lotes registrados</Label>
                            <p className="text-xs text-slate-500">La lista de inventario muestra la caducidad más próxima. Corrige cada lote por separado; estos cambios se guardan con su propio botón.</p>
                          </div>
                          <div className="space-y-2">
                            {editingBatches.map(batch => (
                              <div key={batch.id} className="grid grid-cols-1 gap-2 rounded-md bg-white p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                                <div className="text-sm">
                                  <p className="font-medium text-slate-800">{batch.batch_number || 'Lote sin número'}</p>
                                  <p className="text-xs text-slate-500">{batch.quantity} pzs registradas{batch.cost != null ? ` · ${formatMXN(batch.cost)}` : ''}</p>
                                </div>
                                <DateInput
                                  aria-label={`Caducidad del lote ${batch.batch_number || 'sin número'}`}
                                  value={batchDateDrafts[batch.id] ?? batch.expiration_date ?? ''}
                                  disabled={savingBatchId === batch.id}
                                  onChange={(value) => setBatchDateDrafts(prev => ({ ...prev, [batch.id]: value }))}
                                />
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={savingBatchId === batch.id || (batchDateDrafts[batch.id] ?? batch.expiration_date ?? '') === (batch.expiration_date || '')}
                                  onClick={() => handleSaveBatchDate(batch)}
                                >
                                  {savingBatchId === batch.id ? 'Guardando…' : 'Guardar fecha'}
                                </Button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="md:col-span-2 space-y-2">
                        <Label className="flex items-center gap-1.5"><Link2 className="w-4 h-4" />Productos vinculados</Label>
                        <p className="text-xs text-slate-500">
                          Productos equivalentes (otra marca o presentación) que pueden cubrir este artículo. Si un vinculado tiene stock, el sistema no recomendará reordenar este producto. Los vínculos se guardan al agregarlos o quitarlos.
                        </p>
                        {editingItem ? (
                          <>
                            {linkedProducts.length > 0 && (
                              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                                {linkedProducts.map(p => (
                                  <li key={p.linkId} className="flex items-center justify-between gap-2 px-3 py-2">
                                    <div className="min-w-0">
                                      <p className="text-sm font-medium text-slate-800 truncate">{p.name}</p>
                                      <p className="text-xs text-slate-500">{formatMXN(p.price || 0)}</p>
                                    </div>
                                    <div className="flex items-center gap-2 flex-shrink-0">
                                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${p.quantity > 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                        Stock: {p.quantity}
                                      </span>
                                      <button type="button" onClick={() => handleRemoveLink(p)} className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-red-600" title="Quitar vínculo">
                                        <X className="w-4 h-4" />
                                      </button>
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}
                            <div className="relative">
                              <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                              <Input
                                className="pl-10"
                                placeholder="Buscar producto para vincular (nombre o código)…"
                                value={linkSearch}
                                onChange={(e) => setLinkSearch(e.target.value)}
                              />
                              {linkSearch.trim() && (
                                <div className="absolute z-10 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-md shadow-lg max-h-56 overflow-y-auto">
                                  {linkCandidates.length > 0 ? linkCandidates.map(c => (
                                    <button
                                      key={c.id}
                                      type="button"
                                      onClick={() => handleAddLink(c)}
                                      className="w-full text-left px-3 py-2 hover:bg-slate-50 flex items-center justify-between gap-2"
                                    >
                                      <span className="text-sm text-slate-800 truncate">{c.name}</span>
                                      <span className={`text-xs font-semibold flex-shrink-0 ${c.quantity > 0 ? 'text-green-600' : 'text-red-600'}`}>Stock: {c.quantity}</span>
                                    </button>
                                  )) : (
                                    <p className="px-3 py-2 text-sm text-slate-500">Sin coincidencias</p>
                                  )}
                                </div>
                              )}
                            </div>
                          </>
                        ) : (
                          <p className="text-xs text-amber-700 bg-amber-50 rounded px-2 py-1">Guarda el producto primero para poder vincular otros productos.</p>
                        )}
                      </div>
                      <div className="md:col-span-2 space-y-2">
                        <Label>Notas generales</Label>
                        <Textarea
                          value={formData.notes}
                          onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                          placeholder="Notas internas sobre este medicamento (opcional)"
                          rows={3}
                        />
                      </div>
                      <div className="md:col-span-2 space-y-2">
                        <Label className="flex items-center gap-1.5"><ImagePlus className="w-4 h-4" />Foto del producto (opcional)</Label>
                        <div className="flex items-center gap-4">
                          {(imagePreview || formData.imageUrl) ? (
                            <img src={imagePreview || formData.imageUrl} alt="Foto del producto" className="w-20 h-20 rounded-lg object-cover border border-slate-200" />
                          ) : (
                            <div className="w-20 h-20 rounded-lg border-2 border-dashed border-slate-300 flex items-center justify-center text-slate-400">
                              <ImagePlus className="w-6 h-6" />
                            </div>
                          )}
                          <div className="space-y-1.5">
                            <Input
                              type="file"
                              accept="image/*"
                              onChange={(e) => setImageFile(e.target.files?.[0] || null)}
                            />
                            <p className="text-xs text-slate-400">JPG, PNG o WebP — máx. 2 MB. Se sube al guardar el producto.</p>
                            {(imagePreview || formData.imageUrl) && (
                              <button
                                type="button"
                                className="text-xs text-red-600 hover:underline"
                                onClick={() => { setImageFile(null); setFormData({ ...formData, imageUrl: '' }); }}
                              >
                                Quitar foto
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                    <Button type="submit" className="w-full">{editingItem ? 'Actualizar medicamento' : 'Agregar medicamento'}</Button>
                  </form>
                </DialogContent>
              </Dialog>
            </div>

            {alertFilter && (
              <div className="mb-4 flex items-center gap-2">
                <span className="text-sm text-slate-600">Filtrado: <strong>{alertFilter === 'low_stock' ? 'Stock bajo' : 'Próximos a vencer'}</strong></span>
                <button onClick={() => setAlertFilter(null)} className="text-xs text-apolo-navy underline">Quitar filtro</button>
              </div>
            )}

            {/* Bulk actions toolbar — visible when items are selected */}
            {selectedIds.size > 0 && (
              <div className="mb-4 flex items-center gap-3 bg-apolo-navy/5 border border-apolo-navy/20 rounded-lg px-4 py-2.5">
                <span className="text-sm font-semibold text-apolo-navy">{selectedIds.size} seleccionado(s)</span>
                <Button size="sm" variant="outline" onClick={openBulkEdit} disabled={isBulkProcessing}>
                  <Edit className="w-4 h-4 mr-1" />Editar seleccionados
                </Button>
                <Button size="sm" variant="outline" className="text-red-600 border-red-200 hover:bg-red-50" onClick={handleBulkDelete} disabled={isBulkProcessing}>
                  <Trash2 className="w-4 h-4 mr-1" />Eliminar seleccionados
                </Button>
                <button onClick={clearSelection} className="ml-auto text-xs text-apolo-navy underline">Limpiar selección</button>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 w-10">
                      <input
                        type="checkbox"
                        checked={filteredInventory.length > 0 && selectedIds.size === filteredInventory.length}
                        onChange={toggleSelectAll}
                        className="w-4 h-4 rounded border-slate-300 text-apolo-navy cursor-pointer"
                        title="Seleccionar todos"
                      />
                    </th>
                    {['Acciones','Nombre','Indicación','Depto','Costo','Precio','Cant','Receta','Vencimiento','Lote','Almacén','Proveedor'].map(h => (
                      <th key={h} className="px-4 py-3 text-left text-sm font-semibold text-slate-900">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {visibleItems.map((item) => {
                    const expiryStatus = getExpiryStatus(getItemExpiryDate(item));
                    const isLow = item.quantity <= (item.low_stock_threshold || LOW_STOCK_THRESHOLD);
                    const isSelected = selectedIds.has(item.id);
                    const linkedCov = isLow && !isServiceItem(item) ? linkedStockMap.get(item.id) : null;
                    return (
                      <tr key={item.id} className={`hover:bg-slate-50 transition-colors ${isSelected ? 'bg-apolo-navy/5' : ''}`}>
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelect(item.id)}
                            className="w-4 h-4 rounded border-slate-300 text-apolo-navy cursor-pointer"
                          />
                        </td>
                        <td className="px-4 py-3 text-sm">
                          <div className="flex space-x-2">
                            {!isServiceItem(item) && (
                              <>
                                <button onClick={() => handleRestock(item)} className="text-green-600 hover:text-green-800" title="Registrar compra"><Plus className="w-4 h-4" /></button>
                                <button onClick={() => handleEdit(item)} className="text-apolo-navy hover:text-apolo-navy-dark" title="Editar"><Edit className="w-4 h-4" /></button>
                                <button onClick={() => handleAdjustStock(item)} className="text-orange-600 hover:text-orange-800" title="Ajustar stock"><SlidersHorizontal className="w-4 h-4" /></button>
                              </>
                            )}
                            {isServiceItem(item) && (
                              <button onClick={() => handleEdit(item)} className="text-apolo-navy hover:text-apolo-navy-dark" title="Editar"><Edit className="w-4 h-4" /></button>
                            )}
                            <button onClick={() => viewAdjustmentHistory(item)} className="text-apolo-navy/70 hover:text-apolo-navy" title="Historial"><History className="w-4 h-4" /></button>
                            <button onClick={() => handleDelete(item.id)} className="text-red-600 hover:text-red-800" title="Eliminar"><Trash2 className="w-4 h-4" /></button>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-sm font-medium text-slate-900">
                          <div className="flex items-center gap-2.5">
                            {item.image_url ? (
                              <img src={item.image_url} alt="" className="w-9 h-9 rounded-md object-cover border border-slate-200 flex-shrink-0" loading="lazy" />
                            ) : null}
                            <div className="min-w-0">
                              <p className="truncate">{item.name}</p>
                              {item.laboratorio && <p className="text-xs font-normal text-slate-500 truncate">{item.laboratorio}</p>}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-sm text-slate-600">{item.use}</td>
                        <td className="px-4 py-3 text-sm text-slate-600">{item.department || '-'}</td>
                        <td className="px-4 py-3 text-sm text-slate-600">{formatMXN(item.cost)}</td>
                        <td className="px-4 py-3 text-sm font-semibold text-green-600">{formatMXN(item.price)}</td>
                        <td className="px-4 py-3 text-sm">
                          {isServiceItem(item) ? (
                            <span className="px-2 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-700 w-fit">Servicio</span>
                          ) : (
                            <>
                              <span className={`px-2 py-1 rounded-full text-xs font-semibold flex items-center gap-1 w-fit ${isLow ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                                {item.quantity} {isLow && <AlertTriangle className="w-3 h-3" />}
                              </span>
                              {linkedCov && linkedCov.linkedQty > 0 && (
                                <div className="mt-1 text-xs text-green-700 font-medium" title={linkedCov.linkedItems.map(li => `${li.name}: ${li.quantity}`).join(', ')}>
                                  cubierto: {linkedCov.linkedQty} pzas en vinculados
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td className="px-4 py-3 text-sm">
                          <div className="flex flex-col gap-1 items-start">
                            {item.requires_prescription
                              ? <span className="px-2 py-1 rounded-full text-xs font-bold bg-blue-100 text-blue-700">Rx</span>
                              : <span className="px-2 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-500">OTC</span>
                            }
                            {item.controlled_group && (
                              <span className="px-2 py-1 rounded-full text-xs font-bold bg-red-100 text-red-700">
                                Controlado G-{item.controlled_group}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-sm">
                          {expiryStatus ? (
                            <div className="flex flex-col items-start gap-1">
                              <span className="text-slate-700 tabular-nums whitespace-nowrap">{expiryStatus.date}</span>
                              <span className={`px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap ${expiryStatus.color}`}>{expiryStatus.label}</span>
                            </div>
                          ) : <span className="text-slate-400 text-xs">No establecida</span>}
                        </td>
                        <td className="px-4 py-3 text-sm text-slate-600">{getItemBatchSummary(item)}</td>
                        <td className="px-4 py-3 text-sm text-slate-600">{item.warehouse_location}</td>
                        <td className="px-4 py-3 text-sm text-slate-600">{item.suppliers?.name || '-'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {filteredInventory.length === 0 && <p className="text-center text-slate-500 py-8">Sin artículos encontrados.</p>}
              {filteredInventory.length > visibleCount && (
                <div className="flex items-center justify-center gap-3 py-3 border-t border-slate-200">
                  <span className="text-sm text-slate-500">Mostrando {visibleItems.length} de {filteredInventory.length}</span>
                  <Button variant="outline" size="sm" onClick={() => setVisibleCount(c => c + 200)}>Mostrar 200 más</Button>
                  <Button variant="ghost" size="sm" onClick={() => setVisibleCount(filteredInventory.length)}>Mostrar todos</Button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Bulk Edit Modal */}
        <Dialog open={isBulkEditOpen} onOpenChange={setIsBulkEditOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Editar {selectedIds.size} medicamento(s)</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-slate-500">Solo se actualizarán los campos que modifiques. Los demás quedan igual.</p>
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Departamento</Label>
                <Input
                  value={bulkEditForm.department}
                  onChange={(e) => setBulkEditForm({ ...bulkEditForm, department: e.target.value })}
                  placeholder="Dejar vacío para no cambiar"
                />
              </div>
              <div className="space-y-2">
                <Label>Proveedor</Label>
                <select
                  value={bulkEditForm.supplierId}
                  onChange={(e) => setBulkEditForm({ ...bulkEditForm, supplierId: e.target.value })}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-apolo-navy"
                >
                  <option value="">No cambiar</option>
                  {suppliers.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label>Tipo</Label>
                <select
                  value={bulkEditForm.itemType}
                  onChange={(e) => setBulkEditForm({ ...bulkEditForm, itemType: e.target.value })}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-apolo-navy"
                >
                  <option value="">No cambiar</option>
                  <option value="product">Producto</option>
                  <option value="service">Servicio</option>
                </select>
              </div>
              <div className="space-y-2">
                <Label>Requiere receta (Rx)</Label>
                <select
                  value={bulkEditForm.requiresPrescription}
                  onChange={(e) => setBulkEditForm({ ...bulkEditForm, requiresPrescription: e.target.value })}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-apolo-navy"
                >
                  <option value="keep">No cambiar</option>
                  <option value="yes">Sí requiere receta</option>
                  <option value="no">No requiere receta</option>
                </select>
              </div>
              <Button onClick={handleBulkEdit} disabled={isBulkProcessing} className="w-full bg-gradient-to-r from-apolo-navy to-apolo-navy-dark">
                {isBulkProcessing ? 'Aplicando...' : `Aplicar a ${selectedIds.size} medicamento(s)`}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Stock Adjustment Modal */}
        <Dialog open={isAdjustmentDialogOpen} onOpenChange={(open) => { if (!open) closeAdjustmentModal(); }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Ajustar Stock - {adjustmentItem?.name}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className="bg-slate-50 p-3 rounded">
                <p className="text-sm text-slate-600">Stock actual: <strong>{adjustmentItem?.quantity}</strong></p>
              </div>
              <div className="space-y-2">
                <Label>Nueva cantidad *</Label>
                <Input 
                  type="number" 
                  min="0"
                  value={adjustmentForm.newQuantity}
                  onChange={(e) => setAdjustmentForm({ ...adjustmentForm, newQuantity: e.target.value })}
                  placeholder="Ingresa la nueva cantidad"
                />
              </div>
              <div className="space-y-2">
                <Label>Motivo del ajuste *</Label>
                <Textarea 
                  value={adjustmentForm.reason}
                  onChange={(e) => setAdjustmentForm({ ...adjustmentForm, reason: e.target.value })}
                  placeholder="Ej: Conteo físico, Producto dañado, Corrección de inventario..."
                  rows={3}
                />
              </div>
              <div className="flex gap-2">
                <Button onClick={submitAdjustment} className="flex-1">Guardar ajuste</Button>
                <Button variant="outline" onClick={closeAdjustmentModal}>Cancelar</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Restock (Registrar Compra) Modal */}
        <Dialog open={isRestockOpen} onOpenChange={(open) => { if (!open) closeRestockModal(); }}>
          <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Registrar compra - {restockItem?.name}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className="bg-slate-50 p-3 rounded text-sm text-slate-600 space-y-1">
                <p>Stock actual: <strong>{restockItem?.quantity}</strong></p>
                <p>Departamento: <strong>{restockItem?.department || '-'}</strong></p>
                <p>Tipo: <strong>{restockItem?.item_type === 'service' ? 'Servicio' : 'Producto'}</strong></p>
                <p>Ubicación: <strong>{restockItem?.warehouse_location || restockItem?.pharmacy_location || '-'}</strong></p>
                <p>Proveedor: <strong>{restockItem?.suppliers?.name || '-'}</strong></p>
              </div>
              <div className="space-y-2">
                <Label>Cantidad comprada *</Label>
                <Input
                  type="number"
                  min="1"
                  value={restockForm.quantity}
                  onChange={(e) => setRestockForm({ ...restockForm, quantity: e.target.value })}
                  placeholder="Piezas que entran (se suman al stock)"
                />
              </div>
              <div className="space-y-2">
                <Label>Fecha de caducidad (nuevo lote)</Label>
                <DateInput
                  value={restockForm.expirationDate}
                  onChange={(v) => setRestockForm({ ...restockForm, expirationDate: v })}
                />
              </div>
              <div className="space-y-2">
                <Label>Número de lote (nuevo lote)</Label>
                <Input
                  value={restockForm.batchNumber}
                  onChange={(e) => setRestockForm({ ...restockForm, batchNumber: e.target.value })}
                  placeholder="Ej. LOT-2024-001"
                />
              </div>
              <div className="space-y-2">
                <Label>Costo unitario</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={restockForm.cost}
                  onChange={(e) => setRestockForm({ ...restockForm, cost: e.target.value })}
                  placeholder="Costo por pieza de esta compra"
                />
                <p className="text-xs text-slate-500">Se guarda en el lote y actualiza el costo actual del artículo.</p>
              </div>
              {(batchesByItem[restockItem?.id] || []).length > 0 && (
                <div className="space-y-2">
                  <Label>Lotes registrados</Label>
                  <div className="max-h-32 overflow-y-auto space-y-1">
                    {batchesByItem[restockItem?.id].map((b) => (
                      <div key={b.id} className="flex justify-between gap-2 text-xs bg-slate-50 rounded px-2 py-1 text-slate-600">
                        <span className="font-medium">{b.batch_number || 'Sin lote'}</span>
                        <span>{b.quantity} pzs</span>
                        <span>{b.cost != null ? formatMXN(b.cost) : '-'}</span>
                        <span>{b.expiration_date ? fmtDate(b.expiration_date) : 'Sin caducidad'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex gap-2">
                <Button onClick={submitRestock} disabled={isRestockSaving} className="flex-1">
                  {isRestockSaving ? 'Guardando...' : 'Guardar compra'}
                </Button>
                <Button variant="outline" onClick={closeRestockModal}>Cancelar</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* CSV Import Modal */}
        <Dialog open={isImportDialogOpen} onOpenChange={(open) => { if (!open) closeImportDialog(); }}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-apolo-navy" />
                Importar inventario desde CSV
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-800">
                <p className="font-semibold mb-1">Columnas soportadas (todas opcionales excepto Producto):</p>
                <p><code>Producto, Para Que Es, Costo, Venta, Existencia, Departamento, Umbral, Codigo, Vencimiento, Lote, Almacén, Receta, Proveedor, Laboratorio, Tipo, Notas</code></p>
                <p className="mt-1 text-blue-700">También se aceptan variantes en inglés (Name, Price, Stock, Barcode, UPC, Batch, Supplier, Notes...). El Proveedor se relaciona por nombre.</p>
              </div>

              {/* Import mode selector */}
              <div className="space-y-2">
                <Label>Modo de importación</Label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setImportMode('add')}
                    disabled={isImporting}
                    className={`p-3 rounded-lg border-2 text-left transition-all ${importMode === 'add' ? 'border-apolo-navy bg-apolo-navy/5' : 'border-slate-200 hover:border-slate-300'}`}
                  >
                    <p className={`text-sm font-semibold ${importMode === 'add' ? 'text-apolo-navy' : 'text-slate-700'}`}>Agregar</p>
                    <p className="text-xs text-slate-500">Conserva los productos actuales y agrega los del CSV</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportMode('replace')}
                    disabled={isImporting}
                    className={`p-3 rounded-lg border-2 text-left transition-all ${importMode === 'replace' ? 'border-red-500 bg-red-50' : 'border-slate-200 hover:border-slate-300'}`}
                  >
                    <p className={`text-sm font-semibold ${importMode === 'replace' ? 'text-red-700' : 'text-slate-700'}`}>Reemplazar</p>
                    <p className="text-xs text-slate-500">Borra todo el inventario y sube solo los del CSV</p>
                  </button>
                </div>
                {importMode === 'replace' && (
                  <p className="text-xs text-red-600 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> Se pedirá confirmación antes de borrar el inventario actual.
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label>Archivo CSV</Label>
                <Input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleImportFile}
                  disabled={isImporting}
                />
              </div>

              {importFileName && importRows.length > 0 && (
                <div className="bg-slate-50 rounded-lg p-4 border border-slate-200">
                  <p className="font-medium text-slate-900">{importFileName}</p>
                  <p className="text-sm text-slate-600">Productos listos para importar: <strong>{importRows.length}</strong></p>
                  {importErrors.length > 0 && (
                    <p className="text-sm text-orange-600 mt-1">Filas con error (se omitirán): <strong>{importErrors.length}</strong></p>
                  )}

                  <div className="mt-3 max-h-48 overflow-y-auto border border-slate-200 rounded">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-100 sticky top-0">
                        <tr>
                          <th className="px-2 py-1 text-left">Nombre</th>
                          <th className="px-2 py-1 text-right">Costo</th>
                          <th className="px-2 py-1 text-right">Venta</th>
                          <th className="px-2 py-1 text-right">Cant</th>
                          <th className="px-2 py-1 text-left">Depto</th>
                          <th className="px-2 py-1 text-left">Código</th>
                          <th className="px-2 py-1 text-left">Rx</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {importRows.slice(0, 20).map((row, idx) => (
                          <tr key={idx}>
                            <td className="px-2 py-1 text-slate-900">{row.name}</td>
                            <td className="px-2 py-1 text-right">{formatMXN(row.cost)}</td>
                            <td className="px-2 py-1 text-right">{formatMXN(row.price)}</td>
                            <td className="px-2 py-1 text-right">{row.quantity}</td>
                            <td className="px-2 py-1 text-slate-600">{row.department || '-'}</td>
                            <td className="px-2 py-1 text-slate-600">{row.barcode || '-'}</td>
                            <td className="px-2 py-1 text-slate-600">{row.requires_prescription ? 'Sí' : 'No'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {importRows.length > 20 && (
                      <p className="text-xs text-slate-500 p-2 text-center">...y {importRows.length - 20} productos más</p>
                    )}
                  </div>

                  {importErrors.length > 0 && (
                    <div className="mt-3 max-h-32 overflow-y-auto">
                      <p className="text-xs font-semibold text-orange-700 mb-1">Errores encontrados:</p>
                      {importErrors.slice(0, 5).map((err, idx) => (
                        <p key={idx} className="text-xs text-orange-600">Fila {err.line}: {err.reason}</p>
                      ))}
                      {importErrors.length > 5 && (
                        <p className="text-xs text-orange-600">...y {importErrors.length - 5} errores más</p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {importResult && (
                <div className={`rounded-lg p-4 border ${importResult.errors === 0 ? 'bg-green-50 border-green-200 text-green-800' : 'bg-orange-50 border-orange-200 text-orange-800'}`}>
                  <p className="font-medium">
                    {importResult.errors === 0 ? '✅ Importación exitosa' : '⚠️ Importación parcial'}
                  </p>
                  <p className="text-sm">Insertados: <strong>{importResult.inserted}</strong> | Errores: <strong>{importResult.errors}</strong></p>
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <Button
                  onClick={handleImport}
                  disabled={importRows.length === 0 || isImporting}
                  className="flex-1 bg-gradient-to-r from-apolo-navy to-apolo-navy-dark hover:from-apolo-navy-dark hover:to-apolo-navy-dark"
                >
                  {isImporting ? 'Importando...' : importMode === 'replace' ? `Reemplazar con ${importRows.length} productos` : `Importar ${importRows.length} productos`}
                </Button>
                <Button variant="outline" onClick={closeImportDialog} disabled={isImporting}>Cancelar</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Mi Perfil */}
        <Dialog open={profileOpen} onOpenChange={setProfileOpen}>
          <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Mi Perfil</DialogTitle>
            </DialogHeader>
            <StaffProfile />
          </DialogContent>
        </Dialog>

        {/* Adjustment History Modal */}
        <Dialog open={!!showHistoryItem} onOpenChange={() => setShowHistoryItem(null)}>
          <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Historial de Ajustes - {showHistoryItem?.name}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              {adjustmentHistory.length === 0 ? (
                <p className="text-center text-slate-500 py-8">No hay movimientos registrados para este producto</p>
              ) : (
                <div className="space-y-3">
                  {adjustmentHistory.map((movement) => {
                    const typeLabels = {
                      sale: 'Venta',
                      return: 'Devolución',
                      adjustment: 'Ajuste',
                      purchase: 'Compra',
                      void: 'Anulación',
                      edit: 'Edición',
                    };
                    const typeColors = {
                      sale: 'bg-red-100 text-red-700',
                      return: 'bg-green-100 text-green-700',
                      adjustment: 'bg-blue-100 text-blue-700',
                      purchase: 'bg-apolo-navy/10 text-apolo-navy',
                      void: 'bg-amber-100 text-amber-700',
                      edit: 'bg-slate-100 text-slate-700',
                    };
                    return (
                      <div key={movement.id} className="bg-slate-50 rounded-lg p-4 border border-slate-200">
                        <div className="flex justify-between items-start">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className={`text-xs px-2 py-0.5 rounded font-semibold ${typeColors[movement.type] || 'bg-slate-100 text-slate-700'}`}>
                                {typeLabels[movement.type] || movement.type}
                              </span>
                              <p className="font-medium text-sm">
                                {movement.previous_quantity} → {movement.new_quantity} unidades
                                <span className={`ml-2 text-xs px-2 py-0.5 rounded ${movement.quantity_change > 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                  {movement.quantity_change > 0 ? '+' : ''}{movement.quantity_change}
                                </span>
                              </p>
                            </div>
                            <p className="text-sm text-slate-600 mt-1">{movement.reason}</p>
                          </div>
                          <div className="text-right text-sm text-slate-500 ml-4 shrink-0">
                            <p>{fmtDate(movement.created_at)}</p>
                            <p className="text-xs">{movement.user_name || 'Sistema'}</p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <Button variant="outline" className="w-full" onClick={() => setShowHistoryItem(null)}>Cerrar</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </>
  );
};

export default InventoryDashboard;
