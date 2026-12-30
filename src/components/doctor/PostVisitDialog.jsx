import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Trash2, Pill, Activity, FileText, Search, ShieldAlert, FileSignature, UserPlus, Printer, FileDown, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle
} from '@/components/ui/dialog';
import { useAuth } from '@/contexts/AuthContext';
import {
  updateAppointment, createDoctorPrescription,
  createConsultaNote, getConsultaNotesByAppointment, getDoctorProfile,
  getDoctorInventoryCached, needsHistoriaClinica, getCustomerById, hasAllConsentsSigned,
  getConsultaDraft, saveConsultaDraft, deleteConsultaDraft, getPrescriptionById
} from '@/lib/db';
import { logAudit, AUDIT_ACTIONS } from '@/lib/auditLog';
import { localDateString } from '@/lib/timezone';
import { findControlledMed, controlledMedMessage, CONTROLLED_MED_MESSAGE } from '@/lib/controlledMeds';
import { findAllergyConflicts, summarizeAllergies, allergyOverrideNote } from '@/lib/allergyCheck';
import Cie10Search from './Cie10Search';
import HistoriaClinicaModal from './HistoriaClinicaModal';
import PrintablePrescription from './PrintablePrescription';
import { downloadPrescriptionPDF } from '@/lib/pdf';
import { tryAutoSignReceta } from '@/lib/efirma';
import { tele } from '@/lib/telesalud';
import DatosBasicos, { faltaBasico } from './DatosBasicos';
import SeguimientoCampo, { enCdmx } from './SeguimientoCampo';
import { toast } from 'sonner';

const emptyMed = () => ({ medication: '', dosage: '', via: '', frequency: '', duration: '', notes: '' });
const emptyVitals = () => ({
  edad: '', height_cm: '', weight_kg: '', temperatura: '',
  ta: '', fc: '', fr: '', so2: '', glicemia: '', alergias: '',
});

// Negation strings saved when the doctor declares a section was not done —
// the note must never carry a silent null for these sections (NOM-004 5.2).
const NEGATED_SECTION_TEXT = {
  exploracion: 'No se realizó exploración física (declarado).',
  resultados: 'Sin resultados de estudios (declarado).',
  vitals: 'No se tomaron signos vitales (declarado).',
  // Telesalud: vitals are optional, nothing to declare (NOM-004 6.2.2 "según se considere necesario")
  vitalsTele: 'Sin signos vitales registrados en la consulta por video.',
};

// Labels for the consent documents that must be signed before saving any
// nota de evolución or receta for a registered patient (REQUIRED_CONSENT_TYPES).
const REQUIRED_CONSENT_LABELS = {
  privacidad: 'Aviso de privacidad',
  general: 'Consentimiento informado general',
  teleconsulta: 'Consentimiento informado para teleconsulta',
  firma_electronica: 'Consentimiento de firma electrónica y documentos digitales',
};

// Merge a stored vitals jsonb (nurse capture or a previous note) over the
// empty grid, coercing nulls to '' so the inputs stay controlled. Keys
// prefixed with '_' are attribution metadata (_recorded_by/_edited_by/
// _negated), not editable fields — they stay out of the form.
const mergeVitals = (stored) => {
  const clinicalOnly = Object.fromEntries(
    Object.entries(stored || {}).filter(([k]) => !k.startsWith('_'))
  );
  const merged = { ...emptyVitals(), ...clinicalOnly };
  return Object.fromEntries(Object.entries(merged).map(([k, v]) => [k, v ?? '']));
};

/**
 * Structured NOM-004 nota de evolución shown when a doctor marks a cita as
 * Completada (or re-opens a completed one). Padecimiento actual, diagnóstico,
 * pronóstico and plan are required; exploración física, resultados de
 * estudios and signos vitales require content or an explicit negation (never
 * a silent null); the receta is optional. Notes live in consulta_notes,
 * which is append-only: re-saving a completed cita inserts a new version
 * with replaces_id pointing at the previous note. Signos vitales are
 * prefilled from the nurse capture (appointments.nurse_vitals) and stored on
 * the note itself, with _recorded_by/_edited_by attribution metadata.
 * Walk-in citas (no customer_id) cannot save notes — the patient must be
 * registered first, and registered patients need the required consent
 * documents signed (hasAllConsentsSigned).
 *
 * BORRADOR: while the consulta is unfinished (and the patient is registered)
 * the working copy autosaves to consulta_drafts, so the dialog can be closed
 * — to update the historia, check the expediente, or attend another patient —
 * and reopened with «Continuar consulta» without losing anything. Drafts are
 * not part of the legal expediente; a pg_cron job finalizes them
 * automatically 24 h after the first save (NOM-004 expects the note after
 * each attention). Finalizing here deletes the draft.
 *
 * RECETA: «Guardar e imprimir receta» issues + signs the receta and opens the
 * print preview without finishing the consulta; finishing the consulta with
 * medications also opens the preview automatically. A signed receta is final
 * (sign-once / void-only).
 */
// `docked`: used beside the telesalud video call — the panel sits at the side,
// doesn't block the page behind it and only closes with its own buttons.
const MENOS_COMUNES = [['temperatura', 'Temperatura'], ['ta', 'Presión (T/A)'], ['fc', 'Frec. cardiaca'], ['fr', 'Frec. respiratoria'], ['so2', 'Oxígeno (SO2%)'], ['glicemia', 'Glicemia']];
const VIGENCIAS = [['30', '30 días'], ['60', '60 días'], ['90', '90 días'], ['180', '6 meses']];
const PostVisitDialog = ({ open, onOpenChange, appointment, onSaved, onGoToConsents, docked = false, ubicacionPaciente = '', enVivo = null, planesPaquete = null, onDatos }) => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [padecimiento, setPadecimiento] = useState('');
  const [exploracion, setExploracion] = useState('');
  const [resultados, setResultados] = useState('');
  const [diagnostico, setDiagnostico] = useState('');
  const [cie10, setCie10] = useState([]);
  const [pronostico, setPronostico] = useState('');
  const [plan, setPlan] = useState('');
  // Telesalud packages that include them: part of the note, emailed to the patient
  const [planAlimentacion, setPlanAlimentacion] = useState('');
  const [planEjercicio, setPlanEjercicio] = useState('');
  // Explicit negations — a section is content OR its declared negation
  const [noExploracion, setNoExploracion] = useState(false);
  const [noResultados, setNoResultados] = useState(false);
  const [noVitals, setNoVitals] = useState(false);
  const [vitals, setVitals] = useState(emptyVitals());
  const [previousNote, setPreviousNote] = useState(null);
  const [doctorProfile, setDoctorProfile] = useState(null);
  const [showRx, setShowRx] = useState(false);
  const guardarTrasHistoria = useRef(false);
  const [medications, setMedications] = useState([emptyMed()]);
  const [rxIndicaciones, setRxIndicaciones] = useState('');
  const [vigenciaDias, setVigenciaDias] = useState('30');
  const [inventory, setInventory] = useState([]);
  const [medSearchOpen, setMedSearchOpen] = useState({});
  // NOM-027 teleconsulta record-keeping (video citas only)
  const [teleLocation, setTeleLocation] = useState('');
  const [teleIdentity, setTeleIdentity] = useState(false);
  // NOM-004 6.1: first nota de evolución requires the historia clínica
  const [needsHistoria, setNeedsHistoria] = useState(false);
  const [historiaOpen, setHistoriaOpen] = useState(false);
  // Alergias del expediente (customers.medical_history.alergias) y
  // conflictos med↔alergia pendientes de confirmación del médico
  const [patientAllergies, setPatientAllergies] = useState([]);
  const [allergyConflicts, setAllergyConflicts] = useState([]);
  const [showMedErrors, setShowMedErrors] = useState(false);
  // R2-35 gates: walk-ins cannot save notes; registered patients need consents
  const [walkinBlockOpen, setWalkinBlockOpen] = useState(false);
  const [missingConsents, setMissingConsents] = useState([]);
  // Borrador (consulta_drafts) + receta print preview
  const [draft, setDraft] = useState(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const [rxPrinting, setRxPrinting] = useState(false);
  const [printRx, setPrintRx] = useState(null);
  const draftLoadedRef = useRef(false);
  // Telesalud: values known before the visit, less common vitals and follow-up
  const [conocidos, setConocidos] = useState(null);
  const [fichaTele, setFichaTele] = useState(null);
  const [masSignos, setMasSignos] = useState(false);
  const [seguimiento, setSeguimiento] = useState({ fecha: '', hora: '' });
  const [citaSeguimiento, setCitaSeguimiento] = useState(null);
  const [faltaSeguimiento, setFaltaSeguimiento] = useState(false);
  // Set when the allergy-override dialog was triggered by «Guardar e imprimir
  // receta» — "Continuar de todas formas" reroutes to the rx-print flow.
  const rxPrintPendingRef = useRef(false);

  const patientName = appointment?.customers?.full_name || appointment?.walkin_name || 'Paciente';
  const hasCustomer = !!appointment?.customer_id;
  const alreadyCompleted = appointment?.status === 'completed';
  const inConsulta = appointment?.status === 'in_consulta';
  const isVideoVisit = appointment?.type === 'video';
  const isTelesalud = appointment?.service === 'telesalud';

  // Hours left before the borrador auto-finalizes (24 h from first save)
  const draftHoursLeft = draft?.created_at
    ? Math.max(0, Math.ceil((new Date(draft.created_at).getTime() + 24 * 3600 * 1000 - Date.now()) / 3600000))
    : null;

  useEffect(() => {
    if (!open || !appointment?.id) return;
    setPadecimiento('');
    setExploracion('');
    setResultados('');
    setDiagnostico('');
    setCie10([]);
    setPronostico('');
    setPlan('');
    setPlanAlimentacion('');
    setPlanEjercicio('');
    setFichaTele(null);
    setNoExploracion(false);
    setNoResultados(false);
    setNoVitals(false);
    setVitals(mergeVitals(appointment.nurse_vitals));
    setPreviousNote(null);
    setDoctorProfile(null);
    setShowRx(false);
    setMedications([emptyMed()]);
    setRxIndicaciones('');
    setTeleLocation(ubicacionPaciente || '');
    setVigenciaDias('30');
    setTeleIdentity(false);
    setNeedsHistoria(false);
    setHistoriaOpen(false);
    setPatientAllergies([]);
    setAllergyConflicts([]);
    setShowMedErrors(false);
    setWalkinBlockOpen(false);
    setMissingConsents([]);
    setDraft(null);
    setDraftSaving(false);
    setRxPrinting(false);
    setPrintRx(null);
    rxPrintPendingRef.current = false;
    draftLoadedRef.current = false;
    setConocidos(null);
    setMasSignos(false);
    setSeguimiento({ fecha: '', hora: '' });
    setCitaSeguimiento(null);
    setFaltaSeguimiento(false);
    if (appointment.service === 'telesalud') {
      // Only fills blanks: a draft or a typed value always wins
      tele('dr_ficha', { cita: appointment.id }).then((f) => {
        const k = { edad: f.paciente?.edad, height_cm: f.talla?.valor, weight_kg: f.peso?.valor };
        setConocidos(k);
        setFichaTele(f);
        if (appointment.status !== 'completed') {
          setVitals((prev) => Object.fromEntries(Object.entries(prev).map(([c, v]) => [c, String(v ?? '').trim() || k[c] == null ? v : String(k[c])])));
        }
        setCitaSeguimiento(f.cita_seguimiento);
        if (f.cita_seguimiento?.estado === 'agendada') setSeguimiento(enCdmx(new Date(f.cita_seguimiento.programada)));
      }).catch((e) => toast.error(e.message));
    }
    // NOM-004 6.1 gate: no prior consulta notes and no historia clínica →
    // the historia must be captured before the first nota de evolución.
    // Walk-ins (no customer_id) never reach this gate — they are blocked
    // from saving notes entirely (see handleSave).
    if (appointment.customer_id) {
      needsHistoriaClinica(appointment.customer_id)
        .then(setNeedsHistoria)
        .catch(err => console.error('needsHistoriaClinica failed:', err));
    }
    // Alergias: prefill the receta field from the patient's recorded history
    // when empty (the appointments query only embeds name/phone). Never
    // overwrites a nurse-captured or doctor-typed value.
    if (appointment.customer_id) {
      getCustomerById(appointment.customer_id)
        .then(cust => {
          const list = Array.isArray(cust?.medical_history?.alergias) ? cust.medical_history.alergias : [];
          setPatientAllergies(list);
          const recorded = summarizeAllergies(list);
          if (recorded) {
            setVitals(prev => (prev.alergias?.trim() ? prev : { ...prev, alergias: recorded }));
          }
        })
        .catch(err => console.error('getCustomerById failed:', err));
    }
    // The receta needs the doctor's cédula profesional from doctor_profiles
    if (user?.id) {
      getDoctorProfile(user.id)
        .then(setDoctorProfile)
        .catch(err => console.error('getDoctorProfile failed:', err));
    }
    // Inventory for the medication autocomplete (stock badges included) —
    // shared 5-minute module cache, so re-opening the dialog doesn't refetch
    getDoctorInventoryCached()
      .then(rows => setInventory(Array.isArray(rows) ? rows : []))
      .catch(err => console.error('getInventoryForDoctor failed:', err));
    // Borrador: restore the autosaved working copy for unfinished consultas.
    // It is newer than any prefill above, so it wins on every field.
    if (appointment.customer_id && appointment.status !== 'completed') {
      getConsultaDraft(appointment.id)
        .then((d) => {
          setDraft(d);
          const p = d?.payload;
          if (!p) return;
          setPadecimiento(p.padecimiento || '');
          setExploracion(p.exploracion || '');
          setResultados(p.resultados || '');
          setDiagnostico(p.diagnostico || '');
          setCie10(Array.isArray(p.cie10) ? p.cie10 : []);
          setPronostico(p.pronostico || '');
          setPlan(p.plan || '');
          setPlanAlimentacion(p.planAlimentacion || '');
          setPlanEjercicio(p.planEjercicio || '');
          setNoExploracion(!!p.noExploracion);
          setNoResultados(!!p.noResultados);
          setNoVitals(!!p.noVitals);
          if (p.vitals && typeof p.vitals === 'object') setVitals(mergeVitals(p.vitals));
          const draftMeds = Array.isArray(p.medications) && p.medications.length > 0
            ? p.medications.map(m => ({ ...emptyMed(), ...m }))
            : null;
          if (draftMeds) setMedications(draftMeds);
          setRxIndicaciones(p.rxIndicaciones || '');
          setTeleLocation(p.teleLocation || '');
          setTeleIdentity(!!p.teleIdentity);
          if (p.seguimiento?.fecha) setSeguimiento((prev) => (prev.fecha ? prev : p.seguimiento));
          const hasMeds = draftMeds?.some(m => Object.values(m).some(v => (v || '').trim()));
          if (hasMeds || (p.rxIndicaciones || '').trim()) setShowRx(true);
        })
        .catch(err => console.error('getConsultaDraft failed:', err))
        .finally(() => { draftLoadedRef.current = true; });
    } else {
      draftLoadedRef.current = true;
    }
    // Re-opening a completed consulta: preload the latest note version so the
    // doctor can correct it — saving inserts a new version (append-only).
    if (appointment.status === 'completed') {
      getConsultaNotesByAppointment(appointment.id)
        .then(notes => {
          const latest = notes?.[0];
          if (!latest) return;
          setPreviousNote(latest);
          setPadecimiento(latest.padecimiento_actual || '');
          // Declared negations round-trip into their checkboxes
          const prevExpl = latest.exploracion_fisica || '';
          setNoExploracion(prevExpl === NEGATED_SECTION_TEXT.exploracion);
          setExploracion(prevExpl === NEGATED_SECTION_TEXT.exploracion ? '' : prevExpl);
          const prevRes = latest.resultados_estudios || '';
          setNoResultados(prevRes === NEGATED_SECTION_TEXT.resultados);
          setResultados(prevRes === NEGATED_SECTION_TEXT.resultados ? '' : prevRes);
          setDiagnostico(latest.diagnostico || '');
          setPronostico(latest.pronostico || '');
          setPlan(latest.plan || '');
          setPlanAlimentacion(latest.plan_alimentacion || '');
          setPlanEjercicio(latest.plan_ejercicio || '');
          setCie10(Array.isArray(latest.cie10_codes) ? latest.cie10_codes : []);
          if (latest.vitals?._negated) {
            setNoVitals(true);
            setVitals(emptyVitals());
          } else if (latest.vitals) {
            setVitals(mergeVitals(latest.vitals));
          }
          setTeleLocation(latest.tele_patient_location || '');
          setTeleIdentity(!!latest.tele_identity_verified);
        })
        .catch(err => console.error('getConsultaNotesByAppointment failed:', err));
    }
  }, [open, appointment?.id, appointment?.status, appointment?.nurse_vitals, appointment?.customer_id, user?.id]);

  const updateMed = (idx, field, value) => {
    const updated = [...medications];
    updated[idx] = { ...updated[idx], [field]: value };
    setMedications(updated);
  };

  const setVital = (field) => (e) => setVitals({ ...vitals, [field]: e.target.value });

  // Trimmed vitals for the note's jsonb column; null when nothing was captured
  const cleanedVitals = () => {
    const obj = Object.fromEntries(
      Object.entries(vitals).map(([k, v]) => [k, (v ?? '').toString().trim() || null])
    );
    return Object.values(obj).every(v => v === null) ? null : obj;
  };

  // Final vitals payload for the note: the explicit negation, or the clinical
  // values plus attribution metadata (R2-39). Nurse-captured values stay
  // credited to enfermería (_recorded_by); the doctor is credited as editor
  // (_edited_by) only when the prefilled values actually changed.
  const buildNoteVitals = (doctorName) => {
    if (noVitals && !isTelesalud) return { _negated: NEGATED_SECTION_TEXT.vitals };
    const base = cleanedVitals();
    if (!base) return isTelesalud ? { _negated: NEGATED_SECTION_TEXT.vitalsTele } : null;
    const prefill = previousNote?.vitals || appointment?.nurse_vitals || null;
    const recordedBy = previousNote?.vitals?._recorded_by
      || appointment?.nurse_vitals_by_name
      || (appointment?.nurse_vitals ? 'enfermería' : null);
    const meta = {};
    if (recordedBy) meta._recorded_by = recordedBy;
    if (prefill) {
      const edited = Object.entries(base).some(([k, v]) => v !== (prefill[k] ?? null));
      if (edited) meta._edited_by = doctorName;
    }
    // Say when height or weight came from the record instead of today's visit
    if (isTelesalud && !alreadyCompleted && conocidos) {
      const previos = [['height_cm', 'talla'], ['weight_kg', 'peso']].filter(([k]) => base[k] && base[k] === String(conocidos[k] ?? '')).map(([, t]) => t);
      if (previos.length) meta._source = `${previos.join(' y ')} según el expediente`;
    }
    return { ...base, ...meta };
  };

  // ── BORRADOR (consulta_drafts) ─────────────────────────────────────────
  const buildDraftPayload = () => ({
    padecimiento, exploracion, resultados, diagnostico, cie10, pronostico, plan,
    noExploracion, noResultados, noVitals, vitals,
    medications, rxIndicaciones, teleLocation, teleIdentity,
    ...(isTelesalud ? { seguimiento, planAlimentacion, planEjercicio } : {}),
    modality: isVideoVisit ? 'video' : 'in_person',
  });

  // Vitals alone don't make a draft: they come prefilled from the nurse
  // capture / patient history, so checking them would create a borrador for
  // every dialog that is merely opened and closed.
  const draftHasContent = () =>
    [padecimiento, exploracion, resultados, diagnostico, pronostico, plan, planAlimentacion, planEjercicio, teleLocation, rxIndicaciones]
      .some(v => (v || '').trim())
    || cie10.length > 0
    || noExploracion || noResultados || noVitals
    || medications.some(m => [m.medication, m.dosage, m.via, m.frequency, m.duration, m.notes].some(v => (v || '').trim()));

  // Autosave the working copy (debounced). Never autosaves a pristine,
  // untouched form, and never for completed consultas (those version directly).
  useEffect(() => {
    if (!open || alreadyCompleted || !hasCustomer || !appointment?.id || !user?.id) return undefined;
    if (!draftLoadedRef.current) return undefined;
    if (!draftHasContent()) return undefined;
    const timer = setTimeout(() => {
      saveConsultaDraft({
        appointmentId: appointment.id,
        customerId: appointment.customer_id,
        doctorId: user.id,
        payload: buildDraftPayload(),
      })
        .then(setDraft)
        .catch(err => console.error('consulta draft autosave failed:', err));
    }, 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, appointment?.id, user?.id, padecimiento, exploracion, resultados, diagnostico, cie10, pronostico, plan, planAlimentacion, planEjercicio, noExploracion, noResultados, noVitals, vitals, medications, rxIndicaciones, teleLocation, teleIdentity, seguimiento]);

  // «Guardar progreso»: persist the borrador and close — the cita stays
  // En consulta and «Continuar consulta» reopens everything as left.
  const handleSaveProgress = async () => {
    if (!hasCustomer || alreadyCompleted || !appointment?.id || !user?.id) return;
    if (!draftHasContent()) {
      toast.info('Aún no has capturado nada en esta consulta');
      return;
    }
    setDraftSaving(true);
    try {
      const row = await saveConsultaDraft({
        appointmentId: appointment.id,
        customerId: appointment.customer_id,
        doctorId: user.id,
        payload: buildDraftPayload(),
      });
      setDraft(row);
      toast.success('Progreso guardado — puedes cerrar y continuar después. El borrador se cierra automáticamente a las 24 h del primer guardado.');
      onOpenChange(false);
    } catch (err) {
      console.error('saveConsultaDraft failed:', err);
      toast.error('No se pudo guardar el progreso');
    } finally {
      setDraftSaving(false);
    }
  };

  // ── Receta gates (shared by "Guardar y terminar" and "Guardar e imprimir") ──

  // Telesalud, live (TeleLlamada refreshes it) or as loaded with the record
  const datosTele = enVivo || fichaTele;
  const esRapida = isTelesalud && !!datosTele?.rapida; // came in with name, phone and one box
  const planesTele = planesPaquete || fichaTele?.planes || {};
  const conPlan = { alimentacion: isTelesalud && (planesTele.alimentacion || !!planAlimentacion), ejercicio: isTelesalud && (planesTele.ejercicio || !!planEjercicio) };
  const basicosGuardados = ({ edad, sexo }) => {
    setFichaTele((f) => (f ? { ...f, menor: false, paciente: { ...f.paciente, edad, sexo } } : f));
    setVitals((v) => ({ ...v, edad: String(edad) }));
    onDatos?.();
  };

  // LGS 42 Bis + LGS 245-255: cédula, dosis/vía/frecuencia completas, y
  // ningún controlado (esos van en receta foliada COFEPRIS, nunca aquí).
  const validateRecetaMeds = (validMeds) => {
    if (isTelesalud) {
      if (!datosTele) { toast.error('Espera un momento: estamos cargando los datos del paciente.'); return false; }
      const falta = faltaBasico(datosTele.paciente);
      if (falta) { toast.error(`Falta ${falta} del paciente. Captúralo arriba antes de emitir la receta.`); return false; }
      if (esRapida && datosTele.datos_pendientes && (datosTele.menor || (vitals.edad && Number(vitals.edad) < 18))) { toast.error('El paciente es menor de edad y no hay un tutor registrado. No se puede emitir la receta.'); return false; }
    }
    if (!doctorProfile?.license_number?.trim()) {
      toast.error('Capture su cédula profesional en su perfil antes de emitir recetas (LGS 42 Bis).');
      return false;
    }
    const incompleteMed = validMeds.find(m => !m.dosage.trim() || !m.via.trim() || !m.frequency.trim());
    if (incompleteMed) {
      setShowMedErrors(true);
      const missing = [
        !incompleteMed.dosage.trim() && 'dosis',
        !incompleteMed.via.trim() && 'vía',
        !incompleteMed.frequency.trim() && 'frecuencia',
      ].filter(Boolean).join(', ');
      toast.error(`Faltan datos en "${incompleteMed.medication.trim()}" (${missing}) — dosis, vía y frecuencia son obligatorias para emitir la receta.`);
      return false;
    }
    const controlledHit = findControlledMed(validMeds.map(m => m.medication), inventory);
    if (controlledHit) {
      toast.error(controlledMedMessage(controlledHit));
      return false;
    }
    return true;
  };

  // R2-35: the required consent documents must be signed before any nota or receta
  const checkConsentsGate = async () => {
    try {
      let missing = await hasAllConsentsSigned(appointment.customer_id);
      // «Ver doctor ahora»: teleconsulta and privacy were accepted before the call; the other two come in the form after it
      if (esRapida && datosTele.datos_pendientes) missing = missing.filter((t) => ['privacidad', 'teleconsulta'].includes(t));
      if (missing.length > 0) {
        setMissingConsents(missing);
        return false;
      }
      return true;
    } catch (err) {
      console.error('hasAllConsentsSigned failed:', err);
      toast.error('No se pudo verificar los consentimientos del paciente');
      return false;
    }
  };

  // NOM-004 6.2 / patient safety: a med matching a recorded allergy stops the
  // flow until the doctor confirms the override in the dialog.
  const checkAllergyGate = (validMeds, allergyOverride) => {
    if (validMeds.length > 0 && hasCustomer && !allergyOverride) {
      const conflicts = findAllergyConflicts(validMeds.map(m => m.medication), patientAllergies, vitals.alergias);
      if (conflicts.length > 0) {
        setAllergyConflicts(conflicts);
        return false;
      }
    }
    return true;
  };

  // Creates the receta (with the allergy-override note printed on it when
  // applicable), auto-signs it with the doctor's e.firma when the session is
  // unlocked, and returns the fresh row for the print preview.
  const createAndSignReceta = async (validMeds, doctorName, allergyOverride) => {
    // On an allergy override the decision is printed on the receta itself
    const medsToSave = allergyOverride && allergyConflicts.length > 0
      ? validMeds.map(m => {
          const lines = allergyConflicts
            .filter(c => c.medication === m.medication.trim())
            .map(c => allergyOverrideNote(c.medication, c.allergy));
          return lines.length > 0
            ? { ...m, notes: [m.notes.trim(), ...lines].filter(Boolean).join('\n') }
            : m;
        })
      : validMeds;
    const first = medsToSave[0];
    // Telesalud recetas state until when they can be filled (orders and
    // renewals stop on that date).
    let vigencia = {};
    if (isTelesalud) {
      const hasta = new Date();
      hasta.setDate(hasta.getDate() + Number(vigenciaDias));
      const texto = `Vigencia de la receta: hasta el ${hasta.toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' })}.`;
      vigencia = { expires_at: localDateString(hasta), indicaciones: [rxIndicaciones.trim(), texto].filter(Boolean).join('\n') };
    }
    // The patient may have completed their full name after this window was opened
    const alDia = isTelesalud ? await getCustomerById(appointment.customer_id).catch(() => null) : null;
    const createdRx = await createDoctorPrescription({
      customer_id: appointment.customer_id,
      appointment_id: appointment.id,
      patient_name: alDia?.full_name || patientName,
      patient_curp: appointment?.customers?.curp || null,
      doctor_name: doctorName,
      doctor_license_number: doctorProfile?.license_number || '',
      // Solo se envía cuando hay escuela: si la migración 20261018120000
      // aún no corre en producción, las recetas sin escuela no fallan.
      ...(doctorProfile?.escuela?.trim() ? { doctor_escuela: doctorProfile.escuela.trim() } : {}),
      medication: first.medication.trim(),
      dosage: first.dosage.trim() || null,
      frequency: first.frequency.trim() || null,
      duration: first.duration.trim() || null,
      notes: first.notes.trim() || null,
      prescription_date: localDateString(),
      height_cm: vitals.height_cm ? parseFloat(vitals.height_cm) : null,
      weight_kg: vitals.weight_kg ? parseFloat(vitals.weight_kg) : null,
      medications: medsToSave.map(m => ({
        medication: m.medication.trim(),
        dosage: m.dosage.trim() || null,
        via: m.via.trim() || null,
        frequency: m.frequency.trim() || null,
        duration: m.duration.trim() || null,
        notes: m.notes.trim() || null,
      })),
      edad: vitals.edad ? parseInt(vitals.edad) : isTelesalud ? datosTele?.paciente?.edad ?? null : null,
      temperatura: vitals.temperatura.trim() || null,
      ta: vitals.ta.trim() || null,
      fc: vitals.fc.trim() || null,
      fr: vitals.fr.trim() || null,
      so2: vitals.so2.trim() || null,
      glicemia: vitals.glicemia.trim() || null,
      alergias: vitals.alergias.trim() || null,
      indicaciones: rxIndicaciones.trim() || null,
      next_appointment: null,
      ...vigencia,
    });
    // NOM-024 audit: prescribing despite a recorded allergy is always logged
    if (allergyOverride && allergyConflicts.length > 0) {
      await logAudit({
        action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE,
        user,
        details: `Receta emitida pese a alergia registrada — médico ${doctorName} (céd. ${doctorProfile?.license_number || '-'}) — paciente ${patientName} — ${allergyConflicts.map(c => `${c.medication} ↔ ${c.allergy}`).join('; ')}`,
      });
    }
    // Auto-sign with the doctor's stored e.firma when the session is unlocked
    let previewRx = createdRx;
    try {
      const signed = await tryAutoSignReceta(createdRx, alDia || appointment?.customers, doctorProfile, user.id);
      if (signed) {
        toast.success('Receta firmada electrónicamente con tu e.firma');
        // Refetch so the preview shows the signature + verification QR
        previewRx = await getPrescriptionById(createdRx.id).catch(() => createdRx);
      }
    } catch (signErr) {
      toast.error(`Receta creada, pero no se pudo firmar: ${signErr.message}`);
    }
    return previewRx;
  };

  // skipHistoriaGate: set when handleHistoriaSaved re-invokes the pending save —
  // the setNeedsHistoria(false) state update hasn't flushed yet in that call.
  // allergyOverride: set when the doctor confirms prescribing despite a
  // recorded allergy (conflict check already passed through the dialog).
  const handleSave = async (skipHistoriaGate = false, allergyOverride = false) => {
    // R2-35: walk-in citas (sin expediente) cannot save notes — the note
    // would be orphaned (customer_id null). The patient must be registered
    // first so the note lands in a real expediente clínico.
    if (!hasCustomer) {
      setWalkinBlockOpen(true);
      return;
    }
    if (!padecimiento.trim()) {
      toast.error('El padecimiento actual es obligatorio');
      return;
    }
    if (!noExploracion && !exploracion.trim()) {
      toast.error('Capture la exploración física o marque "No se realizó (declarado)"');
      return;
    }
    if (!noResultados && !resultados.trim()) {
      toast.error('Capture los resultados de estudios o marque "Sin resultados de estudios (declarado)"');
      return;
    }
    const doctorName = doctorProfile?.profiles?.full_name || user?.name || user?.email || '';
    const noteVitals = buildNoteVitals(doctorName);
    if (!noVitals && !noteVitals) {
      toast.error('Capture los signos vitales o marque "No se tomaron signos (declarado)"');
      return;
    }
    if (!diagnostico.trim()) {
      toast.error('El diagnóstico es obligatorio');
      return;
    }
    if (!pronostico.trim()) {
      toast.error('El pronóstico es obligatorio');
      return;
    }
    if (!plan.trim()) {
      toast.error('El plan / indicación terapéutica es obligatorio');
      return;
    }
    // NOM-027: teleconsulta notes must record the patient's stated location
    // and that identity was verified at the start of the video consulta.
    if (isVideoVisit && !teleLocation.trim()) {
      toast.error('Capture la ubicación declarada del paciente durante la teleconsulta');
      return;
    }
    if (isVideoVisit && !teleIdentity) {
      toast.error('Confirme que verificó la identidad del paciente al inicio de la teleconsulta');
      return;
    }
    // Telesalud: the note needs its follow-up booked (also enforced in the database)
    const pideSeguimiento = isTelesalud && (!citaSeguimiento || citaSeguimiento.estado === 'agendada');
    if (pideSeguimiento && (!seguimiento.fecha || !seguimiento.hora)) {
      setFaltaSeguimiento(true);
      toast.error('Agenda la cita de seguimiento para poder guardar la nota');
      return;
    }
    const sinPlan = [conPlan.alimentacion && !planAlimentacion.trim() && 'el plan de alimentación', conPlan.ejercicio && !planEjercicio.trim() && 'el plan de ejercicio'].filter(Boolean).join(' y ');
    if (sinPlan && planesTele.pagado && !skipHistoriaGate && !window.confirm(`El paciente ya pagó un paquete que incluye ${sinPlan}. ¿Guardar la nota sin escribirlo? Podrás agregarlo después en una nueva versión de la nota y le llegará por correo.`)) return;
    const validMeds = medications.filter(m => m.medication.trim());
    if (validMeds.length > 0 && hasCustomer && !validateRecetaMeds(validMeds)) return;
    if (!appointment?.id || !user?.id) return;
    if (!(await checkConsentsGate())) return;
    // NOM-004 6.1: capture the historia clínica de primera vez before the
    // first nota de evolución; the pending note save proceeds on onSaved.
    // Re-checked on save: it may have been captured in the expediente meanwhile
    if (hasCustomer && needsHistoria && !skipHistoriaGate && await needsHistoriaClinica(appointment.customer_id).catch(() => true)) {
      toast.error('Este paciente aún no tiene historia clínica de primera vez. Captúrela antes de la primera nota de evolución (NOM-004 6.1).');
      guardarTrasHistoria.current = true;
      setHistoriaOpen(true);
      return;
    }
    if (!checkAllergyGate(validMeds, allergyOverride)) return;
    setSaving(true);
    try {
      if (pideSeguimiento) {
        const s = await tele('dr_seguimiento', { cita: appointment.id, ...seguimiento });
        setCitaSeguimiento({ ...s, estado: 'agendada' });
        setFaltaSeguimiento(false);
      }
      if (!alreadyCompleted) {
        await updateAppointment(appointment.id, {
          status: 'completed',
          consulta_ended_at: new Date().toISOString(),
        });
      }

      // consulta_notes is append-only — saving over a completed consulta
      // inserts a new version pointing at the previous note.
      await createConsultaNote({
        appointment_id: appointment.id,
        customer_id: appointment.customer_id || null,
        doctor_id: user.id,
        padecimiento_actual: padecimiento.trim(),
        exploracion_fisica: noExploracion ? NEGATED_SECTION_TEXT.exploracion : exploracion.trim(),
        resultados_estudios: noResultados ? NEGATED_SECTION_TEXT.resultados : resultados.trim(),
        vitals: noteVitals,
        diagnostico: diagnostico.trim(),
        cie10_codes: cie10,
        pronostico: pronostico.trim(),
        plan: plan.trim(),
        ...(isTelesalud ? { plan_alimentacion: planAlimentacion.trim() || null, plan_ejercicio: planEjercicio.trim() || null } : {}),
        modality: isVideoVisit ? 'video' : 'in_person',
        tele_patient_location: isVideoVisit ? teleLocation.trim() : null,
        tele_identity_verified: isVideoVisit ? true : false,
        replaces_id: previousNote?.id || null,
      });
      await logAudit({
        action: AUDIT_ACTIONS.CLINICAL_NOTE_CREATE,
        user,
        details: `Nota de evolución para ${patientName} (cita ${appointment.id})` +
          (previousNote?.id ? ` — reemplaza nota ${previousNote.id}` : ''),
      });

      let createdRx = null;
      if (validMeds.length > 0 && hasCustomer) {
        createdRx = await createAndSignReceta(validMeds, doctorName, allergyOverride);
      }

      // A new version may bring plans the patient has not received (nothing new, nothing sent)
      if (isTelesalud && alreadyCompleted) tele('dr_planes', { cita: appointment.id }).then((r) => { if (r.enviado) toast.success('Le enviamos lo nuevo al paciente por correo'); }).catch((err) => console.error('dr_planes failed:', err));

      // The note is final — the borrador has served its purpose
      deleteConsultaDraft(appointment.id)
        .catch(err => console.error('deleteConsultaDraft failed:', err));
      setDraft(null);

      toast.success(alreadyCompleted ? 'Nota guardada (nueva versión)' : 'Consulta terminada');
      setAllergyConflicts([]);
      // Auto-open the receta preview (firma + print) when a receta was issued
      if (createdRx) setPrintRx(createdRx);
      onOpenChange(false);
      onSaved?.();
    } catch (err) {
      toast.error(err.message || 'Error guardando la nota de evolución');
      console.error(err);
    } finally {
      setSaving(false);
    }
  };

  // «Guardar e imprimir receta»: issues + signs the receta and opens the
  // print preview WITHOUT finishing the consulta — the note stays a borrador.
  // The receta is a legal document from this moment (sign-once / void-only).
  const handleRxPrint = async (allergyOverride = false) => {
    if (!hasCustomer || alreadyCompleted || !appointment?.id || !user?.id) return;
    const validMeds = medications.filter(m => m.medication.trim());
    if (validMeds.length === 0) {
      toast.error('Agrega al menos un medicamento para emitir la receta');
      return;
    }
    if (!validateRecetaMeds(validMeds)) return;
    if (!(await checkConsentsGate())) return;
    if (!checkAllergyGate(validMeds, allergyOverride)) {
      rxPrintPendingRef.current = true;
      return;
    }
    setRxPrinting(true);
    try {
      const doctorName = doctorProfile?.profiles?.full_name || user?.name || user?.email || '';
      const previewRx = await createAndSignReceta(validMeds, doctorName, allergyOverride);
      setAllergyConflicts([]);
      setPrintRx(previewRx);
      // The receta is issued — clear the med form so finishing the consulta
      // later doesn't prescribe the same meds twice.
      setMedications([emptyMed()]);
      setRxIndicaciones('');
      toast.success('Receta emitida — la consulta sigue en curso (borrador)');
    } catch (err) {
      console.error('handleRxPrint failed:', err);
      toast.error(err.message || 'Error emitiendo la receta');
    } finally {
      setRxPrinting(false);
    }
  };

  // Historia saved from the NOM-004 gate: proceed with the pending note save
  const handleHistoriaSaved = () => {
    setNeedsHistoria(false);
    // Only resume the save when the save is what asked for the historia
    if (guardarTrasHistoria.current) handleSave(true);
    guardarTrasHistoria.current = false;
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange} modal={!docked}>
      <DialogContent
        className={docked ? 'max-w-xl overflow-y-auto shadow-2xl' : 'max-w-2xl max-h-[90vh] overflow-y-auto'}
        {...(docked ? {
          style: { left: 'auto', right: 12, top: 76, transform: 'none', maxHeight: 'calc(100vh - 88px)', width: 'min(36rem, calc(100vw - 24px))' },
          onInteractOutside: (e) => e.preventDefault(),
          onEscapeKeyDown: (e) => e.preventDefault(),
        } : {})}
      >
        <DialogHeader>
          <DialogTitle>
            {alreadyCompleted ? 'Nota de evolución' : inConsulta ? 'Consulta en curso' : 'Completar consulta'} — {patientName}
          </DialogTitle>
        </DialogHeader>

        {hasCustomer && needsHistoria && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 flex items-center justify-between gap-2 flex-wrap">
            <span>
              <strong>Historia clínica pendiente.</strong> Este paciente no tiene historia
              clínica de primera vez ni notas previas — la NOM-004 (6.1) exige capturarla
              antes de la primera nota de evolución.
            </span>
            <Button size="sm" variant="outline" className="border-amber-300 text-amber-800" onClick={() => { guardarTrasHistoria.current = false; setHistoriaOpen(true); }}>
              Capturar historia
            </Button>
          </div>
        )}

        {!alreadyCompleted && hasCustomer && draft && (
          <div className={`rounded-lg border px-3 py-2 text-xs ${draft.finalize_error ? 'border-red-200 bg-red-50 text-red-800' : 'border-cyan-200 bg-cyan-50 text-cyan-800'}`}>
            {draft.finalize_error ? (
              <span>
                <strong>El cierre automático del borrador falló.</strong> Motivo: {draft.finalize_error}.{' '}
                Termina la consulta manualmente (captura la historia clínica si se solicita).
              </span>
            ) : (
              <span>
                <strong>Borrador en curso.</strong> Tu trabajo se guarda automáticamente — puedes
                cerrar esta ventana, actualizar la historia o revisar el expediente, y continuar
                después con «Continuar consulta». El borrador se cierra automáticamente a las 24 h
                del primer guardado{draftHoursLeft != null ? ` (quedan ~${draftHoursLeft} h)` : ''}.
              </span>
            )}
          </div>
        )}

        {alreadyCompleted && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <strong>Nota ya firmada.</strong> Según la NOM-004 la nota original no puede
            modificarse ni eliminarse: al guardar se creará una <strong>nueva versión</strong> (nota
            de evolución) con tu nombre y fecha, y el historial completo se conserva en el expediente.
          </div>
        )}

        {!hasCustomer && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            <strong>Paciente sin registrar.</strong> Esta cita es walk-in y no tiene expediente:
            la nota de evolución no puede guardarse hasta que el paciente esté registrado
            (la NOM-004 exige que toda nota se asiente en un expediente clínico).
          </div>
        )}

        <div className="space-y-4">
          {/* Nota de evolución (NOM-004) */}
          <div className="space-y-2">
            <Label className="flex items-center gap-1">
              <FileText className="w-4 h-4" /> Padecimiento actual *
            </Label>
            <Textarea
              placeholder="Motivo de consulta y evolución del padecimiento actual..."
              value={padecimiento}
              onChange={(e) => setPadecimiento(e.target.value)}
              rows={3}
            />
          </div>

          <div className="space-y-2">
            <Label>Exploración física *</Label>
            <Textarea
              placeholder="Hallazgos de la exploración física..."
              value={exploracion}
              onChange={(e) => setExploracion(e.target.value)}
              rows={3}
              disabled={noExploracion}
            />
            <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={noExploracion}
                onChange={(e) => setNoExploracion(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 cursor-pointer"
              />
              No se realizó (declarado)
            </label>
          </div>

          <div className="space-y-2">
            <Label>Resultados de estudios *</Label>
            <Textarea
              placeholder="Resultados relevantes de laboratorio, gabinete u otros estudios solicitados previamente..."
              value={resultados}
              onChange={(e) => setResultados(e.target.value)}
              rows={2}
              disabled={noResultados}
            />
            <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={noResultados}
                onChange={(e) => setNoResultados(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 cursor-pointer"
              />
              Sin resultados de estudios (declarado)
            </label>
          </div>

          <div className="space-y-2">
            <Label className="flex items-center gap-1">
              <Activity className="w-4 h-4" /> Signos vitales {isTelesalud ? '(opcional)' : '*'}
              {appointment?.nurse_vitals && (
                <span className="text-xs font-normal text-teal-600 ml-1">
                  {appointment?.nurse_vitals_by_name
                    ? `(precargados por enfermería: ${appointment.nurse_vitals_by_name})`
                    : '(precargados por enfermería)'}
                </span>
              )}
            </Label>
            {isTelesalud ? (
              <div className="space-y-2">
                {esRapida && datosTele.datos_pendientes && <DatosBasicos key={`${datosTele.paciente?.edad}${datosTele.paciente?.sexo}`} cita={appointment.id} p={datosTele.paciente} menor={datosTele.menor} onGuardado={basicosGuardados} />}
                <div className="grid grid-cols-3 gap-2">
                  {[['edad', 'Edad'], ['height_cm', 'Talla (cm)'], ['weight_kg', 'Peso (kg)']].map(([k, t]) => (
                    <label key={k} className="text-xs text-slate-600">{t}<Input className="mt-1" inputMode="decimal" value={vitals[k]} onChange={setVital(k)} /></label>
                  ))}
                </div>
                <label className="block text-xs text-slate-600">Alergias<Input className="mt-1" value={vitals.alergias} onChange={setVital('alergias')} /></label>
                {(conocidos?.height_cm || conocidos?.weight_kg) && !alreadyCompleted && <p className="text-xs text-slate-600">Talla y peso vienen del expediente. Actualízalos si cambiaron.</p>}
                <button type="button" className="min-h-[36px] text-sm font-medium text-[#1E2A8A] underline" aria-expanded={masSignos} onClick={() => setMasSignos(!masSignos)}>{masSignos ? 'Ocultar otros signos' : 'Agregar otros signos'}</button>
                {(masSignos || MENOS_COMUNES.some(([k]) => vitals[k])) && (
                  <div className="grid grid-cols-3 gap-2">{MENOS_COMUNES.map(([k, t]) => <label key={k} className="text-xs text-slate-600">{t}<Input className="mt-1" value={vitals[k]} onChange={setVital(k)} /></label>)}</div>
                )}
              </div>
            ) : (<>
            <fieldset disabled={noVitals} className="space-y-2 disabled:opacity-50">
              <div className="grid grid-cols-3 gap-2">
                <Input placeholder="Edad" value={vitals.edad} onChange={setVital('edad')} />
                <Input placeholder="Talla (cm)" value={vitals.height_cm} onChange={setVital('height_cm')} />
                <Input placeholder="Peso (kg)" value={vitals.weight_kg} onChange={setVital('weight_kg')} />
                <Input placeholder="Temp" value={vitals.temperatura} onChange={setVital('temperatura')} />
                <Input placeholder="T/A" value={vitals.ta} onChange={setVital('ta')} />
                <Input placeholder="FC" value={vitals.fc} onChange={setVital('fc')} />
                <Input placeholder="FR" value={vitals.fr} onChange={setVital('fr')} />
                <Input placeholder="So2%" value={vitals.so2} onChange={setVital('so2')} />
                <Input placeholder="Glicemia" value={vitals.glicemia} onChange={setVital('glicemia')} />
              </div>
              <Input placeholder="Alergias" value={vitals.alergias} onChange={setVital('alergias')} />
            </fieldset>
            <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={noVitals}
                onChange={(e) => setNoVitals(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 cursor-pointer"
              />
              No se tomaron signos (declarado)
            </label>
            </>)}
          </div>

          <div className="space-y-2">
            <Label>Diagnóstico *</Label>
            <Textarea
              placeholder="Diagnóstico clínico..."
              value={diagnostico}
              onChange={(e) => setDiagnostico(e.target.value)}
              rows={2}
            />
          </div>

          <div className="space-y-2">
            <Label>Diagnósticos CIE-10</Label>
            <Cie10Search value={cie10} onChange={setCie10} />
          </div>

          <div className="space-y-2">
            <Label>Pronóstico *</Label>
            <Textarea
              placeholder="Pronóstico (vida, función, complicaciones)..."
              value={pronostico}
              onChange={(e) => setPronostico(e.target.value)}
              rows={2}
            />
          </div>

          <div className="space-y-2">
            <Label>Plan / indicación terapéutica *</Label>
            <Textarea
              placeholder="Plan de tratamiento, indicaciones, estudios solicitados..."
              value={plan}
              onChange={(e) => setPlan(e.target.value)}
              rows={2}
            />
          </div>

          {/* Plans promised by the package: saved in the note, emailed when the visit ends */}
          {(conPlan.alimentacion || conPlan.ejercicio) && (
            <div className="space-y-3 rounded-lg border border-[#1E2A8A]/30 bg-[#1E2A8A]/5 p-3" data-planes>
              <p className="text-sm font-semibold text-[#141B5E]">Planes del paquete</p>
              <p className="text-xs text-slate-600">Quedan en el expediente y le llegan al paciente por correo al terminar. Escríbelos para que los entienda sin ayuda.</p>
              {conPlan.alimentacion && <div className="space-y-1"><Label htmlFor="plan-alimentacion">Plan de alimentación</Label><Textarea id="plan-alimentacion" placeholder={'Desayuno: …\nComida: …\nCena: …\nEvitar: …'} rows={6} maxLength={8000} value={planAlimentacion} onChange={(e) => setPlanAlimentacion(e.target.value)} /></div>}
              {conPlan.ejercicio && <div className="space-y-1"><Label htmlFor="plan-ejercicio">Plan de ejercicio</Label><Textarea id="plan-ejercicio" placeholder={'Días por semana: …\nActividad y duración: …\nCuándo parar: …'} rows={6} maxLength={8000} value={planEjercicio} onChange={(e) => setPlanEjercicio(e.target.value)} /></div>}
            </div>
          )}

          {/* Teleconsulta (NOM-027) — required for video citas */}
          {isVideoVisit && (
            <div className="space-y-3 rounded-lg border border-indigo-200 bg-indigo-50/50 p-3">
              <p className="text-sm font-semibold text-indigo-800">Teleconsulta</p>
              <div className="space-y-2">
                <Label>Ubicación declarada del paciente durante la consulta *</Label>
                {esRapida && datosTele.datos_pendientes && <p className="text-xs text-slate-600">No se le pidió antes de la llamada: pregúntale en qué colonia y ciudad está, por si hay una emergencia.</p>}
                <Input
                  placeholder="Ej. Guadalajara, Jalisco (domicilio particular)"
                  value={teleLocation}
                  onChange={(e) => setTeleLocation(e.target.value)}
                />
              </div>
              <label className="flex items-start gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={teleIdentity}
                  onChange={(e) => setTeleIdentity(e.target.checked)}
                  className="w-4 h-4 mt-0.5 rounded border-slate-300 cursor-pointer"
                />
                Verifiqué la identidad del paciente al inicio de la teleconsulta *
              </label>
            </div>
          )}

          {/* Receta (optional) */}
          {hasCustomer ? (
            <div className="border border-slate-200 rounded-lg">
              <button
                type="button"
                className="w-full flex items-center justify-between px-4 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50"
                onClick={() => setShowRx(!showRx)}
              >
                <span className="flex items-center gap-2">
                  <Pill className="w-4 h-4 text-teal-600" /> Receta (opcional)
                </span>
                <span className="text-slate-400">{showRx ? '−' : '+'}</span>
              </button>
              {showRx && (
                <div className="px-4 pb-4 space-y-3">
                  {medications.map((med, idx) => (
                    <div key={idx} className="bg-slate-50 rounded-lg p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">Medicamento {idx + 1}</span>
                        {medications.length > 1 && (
                          <Button size="sm" variant="ghost" className="text-red-600 h-6 px-2"
                            onClick={() => setMedications(medications.filter((_, i) => i !== idx))}>
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {/* Medication search with inventory autocomplete */}
                        <div className="relative">
                          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                          <Input placeholder="Nombre del medicamento *" value={med.medication}
                            className="pl-8"
                            onChange={(e) => {
                              updateMed(idx, 'medication', e.target.value);
                              setMedSearchOpen({ ...medSearchOpen, [idx]: true });
                            }}
                            onFocus={() => setMedSearchOpen({ ...medSearchOpen, [idx]: true })}
                            onBlur={() => setTimeout(() => setMedSearchOpen(prev => ({ ...prev, [idx]: false })), 150)}
                          />
                          {medSearchOpen[idx] && med.medication.trim().length >= 1 && (
                            <div className="absolute z-10 w-full mt-1 bg-white border border-slate-200 rounded-md shadow-lg max-h-40 overflow-y-auto">
                              {(() => {
                                const q = med.medication.toLowerCase();
                                // Controlled items (Grupo II/III) are never suggested:
                                // they require a COFEPRIS foliada paper receta
                                const exactControlled = findControlledMed([med.medication], inventory);
                                const matches = inventory.filter(item => !item.controlled_group && item.name.toLowerCase().includes(q)).slice(0, 5);
                                if (matches.length === 0) {
                                  return (
                                    <div className="px-3 py-2 text-xs text-slate-500">
                                      {exactControlled
                                        ? <span className="text-red-600 font-medium">{CONTROLLED_MED_MESSAGE}</span>
                                        : 'No encontrado en inventario. Puede escribir un medicamento manualmente.'}
                                    </div>
                                  );
                                }
                                return (
                                  <>
                                    {exactControlled && (
                                      <div className="px-3 py-2 text-xs text-red-600 font-medium border-b border-red-100">
                                        {CONTROLLED_MED_MESSAGE}
                                      </div>
                                    )}
                                    {matches.map(item => {
                                  const stockColor = item.quantity > 10 ? 'bg-green-500' : item.quantity > 0 ? 'bg-yellow-500' : 'bg-red-500';
                                  const stockText = item.quantity === 0
                                    ? 'Agotado (0 unidades)'
                                    : `Stock: ${item.quantity} unidad${item.quantity !== 1 ? 'es' : ''}`;
                                  return (
                                    <button
                                      key={item.id}
                                      type="button"
                                      className="w-full text-left px-3 py-2 text-sm hover:bg-blue-50 transition-colors"
                                      onMouseDown={(e) => {
                                        e.preventDefault();
                                        updateMed(idx, 'medication', item.name);
                                        setMedSearchOpen(prev => ({ ...prev, [idx]: false }));
                                      }}
                                    >
                                      <div className="flex items-center justify-between">
                                        <span className="font-medium">{item.name}</span>
                                        {item.requires_prescription && (
                                          <span className="text-[10px] bg-amber-100 text-amber-700 px-1 rounded">Rx</span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-1.5 mt-0.5">
                                        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${stockColor}`} />
                                        <span className={`text-xs ${item.quantity === 0 ? 'text-red-600 font-medium' : 'text-slate-500'}`}>{stockText}</span>
                                      </div>
                                    </button>
                                  );
                                    })}
                                  </>
                                );
                              })()}
                            </div>
                          )}
                        </div>
                        <Input placeholder="Dosis *" value={med.dosage}
                          className={showMedErrors && !med.dosage.trim() ? 'border-red-500 ring-1 ring-red-500' : ''}
                          onChange={(e) => updateMed(idx, 'dosage', e.target.value)} />
                        <Input placeholder="Vía (oral, tópica, IM...) *" value={med.via}
                          className={showMedErrors && !med.via.trim() ? 'border-red-500 ring-1 ring-red-500' : ''}
                          onChange={(e) => updateMed(idx, 'via', e.target.value)} />
                        <Input placeholder="Frecuencia *" value={med.frequency}
                          className={showMedErrors && !med.frequency.trim() ? 'border-red-500 ring-1 ring-red-500' : ''}
                          onChange={(e) => updateMed(idx, 'frequency', e.target.value)} />
                        <Input placeholder="Duración" value={med.duration}
                          onChange={(e) => updateMed(idx, 'duration', e.target.value)} />
                      </div>
                      <Textarea placeholder="Notas del medicamento..." value={med.notes}
                        onChange={(e) => updateMed(idx, 'notes', e.target.value)} rows={2} className="text-sm" />
                    </div>
                  ))}
                  <Button size="sm" variant="outline"
                    onClick={() => setMedications([...medications, emptyMed()])}>
                    <Plus className="w-3 h-3 mr-1" /> Agregar medicamento
                  </Button>
                  <Textarea
                    placeholder="Indicaciones extras para la receta (opcional) — ej. Evitar grasas, tomar después de los alimentos…"
                    value={rxIndicaciones}
                    onChange={(e) => setRxIndicaciones(e.target.value)}
                    rows={2}
                    className="text-sm"
                  />
                  {isTelesalud && (
                    <label className="flex items-center gap-2 text-sm text-slate-700">
                      Vigencia de la receta
                      <select
                        value={vigenciaDias}
                        onChange={(e) => setVigenciaDias(e.target.value)}
                        className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm"
                      >
                        {VIGENCIAS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                      </select>
                    </label>
                  )}
                  {!alreadyCompleted && (
                    <div className="pt-1 border-t border-slate-100">
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-teal-300 text-teal-700 hover:bg-teal-50"
                        onClick={() => handleRxPrint(false)}
                        disabled={saving || rxPrinting || draftSaving}
                      >
                        <Printer className="w-3.5 h-3.5 mr-1" />
                        {rxPrinting ? 'Emitiendo...' : 'Guardar e imprimir receta'}
                      </Button>
                      <p className="text-[11px] text-slate-400 mt-1">
                        Emite y firma la receta ahora y abre la vista de impresión, sin terminar
                        la consulta. Una vez firmada, la receta ya no puede editarse (solo cancelarse).
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-400">
              La receta solo está disponible para pacientes registrados.
            </p>
          )}

          {isTelesalud && <SeguimientoCampo value={seguimiento} onChange={(v) => { setSeguimiento(v); setFaltaSeguimiento(false); }} agendado={citaSeguimiento} falta={faltaSeguimiento} />}

          <div className="flex gap-3 pt-2">
            <Button variant="outline" className="flex-1" onClick={() => onOpenChange(false)} disabled={saving || rxPrinting}>
              Cancelar
            </Button>
            {!alreadyCompleted && hasCustomer && (
              <Button
                variant="outline"
                className="flex-1 border-cyan-300 text-cyan-700 hover:bg-cyan-50"
                onClick={handleSaveProgress}
                disabled={saving || draftSaving || rxPrinting}
              >
                <Save className="w-4 h-4 mr-1" />
                {draftSaving ? 'Guardando...' : 'Guardar progreso'}
              </Button>
            )}
            <Button className="flex-1 bg-gradient-to-r from-teal-500 to-emerald-600" onClick={() => handleSave()} disabled={saving || rxPrinting}>
              {saving ? 'Guardando...' : alreadyCompleted ? 'Guardar nueva versión' : 'Guardar y terminar consulta'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    {/* Bloqueo por posible alergia — requiere confirmación explícita del médico */}
    <Dialog open={allergyConflicts.length > 0} onOpenChange={(o) => { if (!o) { setAllergyConflicts([]); rxPrintPendingRef.current = false; } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-700">
            <ShieldAlert className="w-5 h-5" /> Posible reacción alérgica
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-slate-700">
            La receta incluye medicamentos que coinciden con alergias registradas del paciente:
          </p>
          <ul className="space-y-1.5">
            {allergyConflicts.map((c, i) => (
              <li key={i} className="text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                <span className="font-semibold text-red-800">{c.medication}</span>
                <span className="text-slate-600"> ↔ alergia registrada: </span>
                <span className="font-semibold text-red-800">{c.allergy}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-500">
            Si continúa, la prescripción quedará anotada en la receta y en la bitácora (NOM-024).
          </p>
          <div className="flex gap-3 pt-1">
            <Button variant="outline" className="flex-1" onClick={() => { setAllergyConflicts([]); rxPrintPendingRef.current = false; }} disabled={saving || rxPrinting}>
              Volver y corregir
            </Button>
            <Button
              className="flex-1 bg-red-600 hover:bg-red-700"
              onClick={() => {
                const forRxPrint = rxPrintPendingRef.current;
                rxPrintPendingRef.current = false;
                if (forRxPrint) handleRxPrint(true);
                else handleSave(false, true);
              }}
              disabled={saving || rxPrinting}
            >
              {saving || rxPrinting ? 'Guardando...' : 'Continuar de todas formas'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    {/* R2-35: walk-in block — the note needs a registered expediente */}
    <Dialog open={walkinBlockOpen} onOpenChange={setWalkinBlockOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-700">
            <UserPlus className="w-5 h-5" /> Paciente sin registrar
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-slate-700">
            Esta cita es <strong>walk-in</strong> y no está vinculada a un expediente.
            La NOM-004 exige que toda nota de evolución se asiente en el expediente
            clínico del paciente — registra al paciente antes de guardar la nota.
          </p>
          <p className="text-xs text-slate-500">
            Recepción también puede registrar al paciente desde la tableta de registro;
            después vincula la cita al expediente y vuelve a terminar la consulta.
          </p>
          <div className="flex gap-3 pt-1">
            <Button variant="outline" className="flex-1" onClick={() => setWalkinBlockOpen(false)}>
              Volver
            </Button>
            <Button
              className="flex-1 bg-gradient-to-r from-teal-500 to-emerald-600"
              onClick={() => {
                setWalkinBlockOpen(false);
                onOpenChange(false);
                navigate('/doctor/customers');
              }}
            >
              <UserPlus className="w-4 h-4 mr-1" /> Registrar paciente
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    {/* R2-35: consent gate — required documents must be signed first */}
    <Dialog open={missingConsents.length > 0} onOpenChange={(o) => { if (!o) setMissingConsents([]); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-700">
            <FileSignature className="w-5 h-5" /> Consentimientos pendientes
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-slate-700">
            Antes de guardar la nota o emitir la receta, el paciente debe tener
            firmados los siguientes documentos:
          </p>
          <ul className="space-y-1.5">
            {missingConsents.map((t) => (
              <li key={t} className="text-sm bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-amber-800 font-medium">
                {REQUIRED_CONSENT_LABELS[t] || t}
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-500">
            Captura las firmas en la pestaña <strong>Consent.</strong> del expediente;
            después podrás continuar la consulta.
          </p>
          <div className="flex gap-3 pt-1">
            <Button variant="outline" className="flex-1" onClick={() => setMissingConsents([])}>
              Volver
            </Button>
            <Button
              className="flex-1 bg-gradient-to-r from-teal-500 to-emerald-600"
              onClick={() => {
                setMissingConsents([]);
                onOpenChange(false);
                if (onGoToConsents) onGoToConsents();
                else if (appointment?.customer_id) navigate(`/doctor/customers/${appointment.customer_id}`);
              }}
            >
              Ir a Consentimientos
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    {/* NOM-004 6.1 gate: historia clínica de primera vez (registered patients) */}
    <HistoriaClinicaModal
      open={historiaOpen}
      onOpenChange={setHistoriaOpen}
      customer={appointment?.customer_id
        ? { ...(appointment?.customers || {}), id: appointment.customer_id, full_name: patientName }
        : null}
      onSaved={handleHistoriaSaved}
    />

    {/* Vista previa de receta (firma + impresión): se abre al emitir la receta
        desde la consulta o al terminar la consulta con medicamentos */}
    <Dialog open={!!printRx} onOpenChange={(o) => { if (!o) setPrintRx(null); }}>
      <DialogContent className="max-w-4xl max-h-[95vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Vista previa de receta</DialogTitle>
        </DialogHeader>
        {printRx && (
          <PrintablePrescription
            prescription={printRx}
            customer={printRx?.customers || appointment?.customers}
          />
        )}
        <div className="flex justify-end gap-2 no-print">
          <Button variant="outline" onClick={() => setPrintRx(null)}>Cerrar</Button>
          <Button variant="outline" onClick={() => downloadPrescriptionPDF(printRx, printRx?.customers || appointment?.customers, `Receta_${printRx?.prescription_number || 'sinfolio'}.pdf`)}>
            <FileDown className="w-4 h-4 mr-2" /> Descargar PDF
          </Button>
          <Button onClick={() => window.print()}>
            <Printer className="w-4 h-4 mr-2" /> Imprimir
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
};

export default PostVisitDialog;
