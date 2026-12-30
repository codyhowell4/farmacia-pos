import { useState, useEffect, useCallback } from 'react';
import { FileText, FileDown, Stethoscope } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/contexts/AuthContext';
import { getConsultaNotesByCustomer, getDoctorProfile, getConsentDocuments } from '@/lib/db';
import { buildConsultaCda, downloadCda } from '@/lib/cda';
import { VITALS_LABELS } from '@/lib/recordExport';
import { logAudit, AUDIT_ACTIONS } from '@/lib/auditLog';
import { toast } from 'sonner';

const formatDateTime = (ts) => {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.toLocaleDateString('es-MX')} ${d.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}`;
};

// consulta_notes is append-only: edits insert a new row with replaces_id
// pointing at the previous version. Version number = position in the chain.
const computeVersions = (notes) => {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const versions = new Map();
  const versionOf = (note, seen = new Set()) => {
    if (versions.has(note.id)) return versions.get(note.id);
    if (!note.replaces_id || seen.has(note.id)) return 1;
    seen.add(note.id);
    const parent = byId.get(note.replaces_id);
    const v = parent ? versionOf(parent, seen) + 1 : 1;
    versions.set(note.id, v);
    return v;
  };
  notes.forEach((n) => versions.set(n.id, versionOf(n)));
  return versions;
};

const Section = ({ label, children }) =>
  children ? (
    <div className="text-sm">
      <span className="font-semibold text-slate-700">{label}:</span>{' '}
      <span className="text-slate-600 whitespace-pre-wrap">{children}</span>
    </div>
  ) : null;

// Signos vitales jsonb → "Label: value" parts. Keys prefixed with '_' are
// attribution metadata (_negated/_recorded_by/_edited_by), never vitals.
const vitalsParts = (vitals) => {
  if (!vitals || typeof vitals !== 'object') return [];
  return Object.entries(VITALS_LABELS)
    .filter(([key]) => vitals[key] !== null && vitals[key] !== undefined && vitals[key] !== '')
    .map(([key, label]) => `${label}: ${vitals[key]}`);
};

// Attribution line from the '_' metadata written by PostVisitDialog (R2-39)
const vitalsAttribution = (vitals) => {
  if (!vitals || typeof vitals !== 'object') return '';
  return [
    vitals._recorded_by ? `registrados por ${vitals._recorded_by}` : null,
    vitals._edited_by ? `editados por ${vitals._edited_by}` : null,
    vitals._source || null,
  ].filter(Boolean).join(' · ');
};

/**
 * Structured NOM-004 consulta notes for a patient (read-only list).
 */
const ConsultaNotesList = ({ customer }) => {
  const { user } = useAuth();
  const [notes, setNotes] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!customer?.id) return;
    setLoading(true);
    try {
      const data = await getConsultaNotesByCustomer(customer.id);
      setNotes(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('getConsultaNotesByCustomer failed:', err);
      toast.error('Error cargando notas de consulta');
    } finally {
      setLoading(false);
    }
  }, [customer?.id]);

  useEffect(() => {
    load();
  }, [load]);

  const handleExportCda = async (note) => {
    try {
      // The CDA header needs the author's cédula (doctor_profiles) and the
      // patient's signed consent documents (<authorization> entries). The
      // author name comes from the note's immutable author_name snapshot.
      const [docProfile, signedConsents] = await Promise.all([
        note.doctor_id
          ? getDoctorProfile(note.doctor_id).catch(() => null)
          : Promise.resolve(null),
        getConsentDocuments(customer.id)
          .then(rows => (Array.isArray(rows) ? rows : []).filter(c => c.status === 'signed'))
          .catch(() => []),
      ]);
      const doctorName = note.author_name || docProfile?.profiles?.full_name || note.profiles?.full_name || user?.name || '';
      const xml = buildConsultaCda({
        note,
        customer,
        doctorName,
        doctorLicense: docProfile?.license_number || '',
        consents: signedConsents,
      });
      downloadCda(xml, `CDA_consulta_${note.id}.xml`);
      logAudit({
        action: AUDIT_ACTIONS.RECORD_EXPORT,
        user,
        details: `Nota de consulta ${note.id} exportada a CDA — paciente ${customer?.full_name || ''}`,
      });
    } catch (err) {
      console.error('CDA export failed:', err);
      toast.error('Error exportando CDA');
    }
  };

  if (loading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
      </div>
    );
  }

  if (notes.length === 0) {
    return (
      <div className="bg-white rounded-xl p-8 text-center border border-slate-200">
        <FileText className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <p className="text-slate-500">No hay notas de consulta registradas</p>
      </div>
    );
  }

  const versions = computeVersions(notes);

  return (
    <div className="space-y-3">
      {notes.map((note) => {
        const cie10 = Array.isArray(note.cie10_codes) ? note.cie10_codes : [];
        return (
          <div key={note.id} className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Stethoscope className="w-4 h-4 text-teal-600" />
                  <span className="text-sm font-medium text-slate-900">{formatDateTime(note.created_at)}</span>
                  {(note.author_name || note.profiles?.full_name) && (
                    <span className="text-sm text-slate-500">— {note.author_name || note.profiles?.full_name}</span>
                  )}
                  {note.replaces_id && (
                    <Badge className="bg-amber-100 text-amber-800">Versión {versions.get(note.id)}</Badge>
                  )}
                  {note.modality === 'video' && (
                    <Badge className="bg-indigo-100 text-indigo-800 border-indigo-200">Teleconsulta</Badge>
                  )}
                  {note.signed_at && (
                    <Badge className="bg-green-100 text-green-800">Firmada</Badge>
                  )}
                </div>

                {note.modality === 'video' && (
                  <div className="space-y-1">
                    <Section label="Ubicación del paciente">{note.tele_patient_location || '-'}</Section>
                    <Section label="Identidad verificada">{note.tele_identity_verified ? 'Sí' : 'No'}</Section>
                  </div>
                )}

                <Section label="Padecimiento actual">{note.padecimiento_actual}</Section>
                <Section label="Exploración física">{note.exploracion_fisica}</Section>
                <Section label="Resultados de estudios">{note.resultados_estudios}</Section>
                {note.vitals?._negated ? (
                  <Section label="Signos vitales">{note.vitals._negated}</Section>
                ) : (
                  <Section label="Signos vitales">{vitalsParts(note.vitals).join(' · ') || null}</Section>
                )}
                {vitalsAttribution(note.vitals) && (
                  <p className="text-xs text-slate-400">Signos vitales {vitalsAttribution(note.vitals)}</p>
                )}
                <Section label="Diagnóstico">{note.diagnostico}</Section>

                {cie10.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-semibold text-slate-700">CIE-10:</span>
                    {cie10.map((c, i) => (
                      <span
                        key={`${c.code}-${i}`}
                        title={c.description || c.code}
                        className="inline-flex items-center text-xs bg-teal-50 text-teal-800 border border-teal-200 rounded-full px-2 py-0.5"
                      >
                        <span className="font-mono font-semibold">{c.code}</span>
                        {c.description && <span className="ml-1 truncate max-w-[16rem]">{c.description}</span>}
                      </span>
                    ))}
                  </div>
                )}

                <Section label="Pronóstico">{note.pronostico}</Section>
                <Section label="Plan">{note.plan}</Section>
                <Section label="Plan de alimentación">{note.plan_alimentacion}</Section>
                <Section label="Plan de ejercicio">{note.plan_ejercicio}</Section>
              </div>

              <Button
                size="sm"
                variant="ghost"
                className="text-slate-500 shrink-0"
                title="Exportar CDA"
                onClick={() => handleExportCda(note)}
              >
                <FileDown className="w-4 h-4" />
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default ConsultaNotesList;
