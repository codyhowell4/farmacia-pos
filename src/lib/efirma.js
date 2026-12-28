// ============================================================
// efirma.js — e.firma (FIEL) session handling + receta signing
// ============================================================
// Everything secret stays on the doctor's device. The .key (still encrypted
// with the doctor's own SAT password) lives in this browser's IndexedDB, the
// password only in the tab's sessionStorage, and the signature is computed
// here with node-forge. The server receives the public certificate, the text
// and the finished signature — never the .key or its password (the database
// also rejects a stored key, see doctor_efirma_sin_llave_privada).

import { supabase } from '@/lib/supabase';
import { signPrescription, getMyEfirma, saveMyEfirma, deleteMyEfirma } from '@/lib/db';
import { buildRecetaCadena } from '@/lib/cda';

const storageKey = (userId) => `efirma_pw_${userId}`;

export const setEfirmaSessionPassword = (userId, password) => {
  try { sessionStorage.setItem(storageKey(userId), password); } catch { /* private mode */ }
};

export const getEfirmaSessionPassword = (userId) => {
  try { return sessionStorage.getItem(storageKey(userId)) || ''; } catch { return ''; }
};

export const clearEfirmaSessionPassword = (userId) => {
  try { sessionStorage.removeItem(storageKey(userId)); } catch { /* ignore */ }
};

// ── .key on this device (IndexedDB) ─────────────────────────
const conLlaves = (modo, fn) => new Promise((resolve, reject) => {
  const abre = indexedDB.open('apolo-efirma', 1);
  abre.onupgradeneeded = () => abre.result.createObjectStore('llaves');
  abre.onerror = () => reject(new Error('Este navegador no permite guardar tu e.firma'));
  abre.onsuccess = () => {
    const tx = abre.result.transaction('llaves', modo);
    const req = fn(tx.objectStore('llaves'));
    tx.oncomplete = () => { abre.result.close(); resolve(req.result); };
    tx.onerror = () => { abre.result.close(); reject(tx.error); };
  };
});

// Server row (certificate) + the key kept on this device, or null.
export const getEfirmaDispositivo = async (userId) => {
  const [fila, local] = await Promise.all([
    getMyEfirma(),
    conLlaves('readonly', (t) => t.get(userId)).catch(() => null),
  ]);
  if (!fila) return null;
  // A key saved for a previous certificate must not be paired with the new one.
  const sirve = local && local.cer_base64 === fila.cer_base64;
  return { ...fila, key_base64: sirve ? local.key_base64 : null };
};
export const guardarEfirma = async (userId, { cer_base64, key_base64, cert_serial }) => {
  await saveMyEfirma({ cer_base64, cert_serial });
  await conLlaves('readwrite', (t) => t.put({ cer_base64, key_base64 }, userId));
};
export const eliminarEfirma = async (userId) => {
  await conLlaves('readwrite', (t) => t.delete(userId));
  await deleteMyEfirma();
};

// `efirmaRow` comes from getEfirmaDispositivo(); true = can sign on this device.
export const hasStoredEfirma = (efirmaRow) =>
  !!(efirmaRow?.cer_base64 && efirmaRow?.key_base64);

// Reads a File as a base64 string (without the data: URL prefix).
export const readFileAsBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
    reader.readAsDataURL(file);
  });

// Signs in the browser (RSA PKCS#1 v1.5 / SHA-256), then asks the server to
// check the signature against the certificate.
const firmarLocal = async ({ cer_base64, key_base64, password, payload }) => {
  const forge = (await import('node-forge')).default;
  let privateKey;
  try {
    const info = forge.pki.decryptPrivateKeyInfo(forge.asn1.fromDer(forge.util.decode64(key_base64)), password);
    if (!info) throw new Error('password');
    privateKey = forge.pki.privateKeyFromAsn1(info);
  } catch {
    throw new Error('Contraseña incorrecta o archivo .key inválido');
  }
  const md = forge.md.sha256.create();
  md.update(payload, 'utf8');
  const signature_base64 = forge.util.encode64(privateKey.sign(md));

  const { data, error } = await supabase.functions.invoke('sign-document', {
    body: { cer_base64, payload, signature_base64 },
  });
  if (error) {
    let message = 'No se pudo firmar con la e.firma';
    try {
      const body = await error?.context?.json();
      message = body?.error || body?.message || message;
    } catch { /* keep default message */ }
    throw new Error(message);
  }
  if (data?.error) throw new Error(data.error);
  return { ...data, signature_base64 };
};

// Validates files + password by signing a throwaway payload. Returns the cert
// serial on success; throws a readable error (wrong password, bad files).
export const validateEfirma = async ({ cer_base64, key_base64, password }) => {
  const data = await firmarLocal({
    cer_base64,
    key_base64,
    password,
    payload: `VALIDACION|${new Date().toISOString()}`,
  });
  return data?.cert_serial || '';
};

// Signs a receta with the given files + password and persists the signature
// on the prescription row. `efirmaFiles` comes from getEfirmaDispositivo() (or an ad-hoc
// { cer_base64, key_base64 } pair for one-off signing).
export const signRecetaWithPassword = async (prescription, customer, efirmaFiles, password) => {
  const cadena = buildRecetaCadena(prescription, customer);
  const data = await firmarLocal({
    cer_base64: efirmaFiles.cer_base64,
    key_base64: efirmaFiles.key_base64,
    password,
    payload: cadena,
  });
  await signPrescription(prescription.id, {
    signed_payload: cadena,
    signature: data.signature_base64,
    signer_cert_serial: data.cert_serial,
    signed_at: new Date().toISOString(),
  });
  return data;
};

// Auto-sign at receta creation: only when the doctor has stored files AND an
// unlocked session password. Returns true when the receta was signed.
// (The doctorProfile param is kept for caller compatibility but ignored — the
// certificate comes from doctor_efirma and the key from this device.)
export const tryAutoSignReceta = async (prescription, customer, doctorProfile, userId) => {
  if (!prescription?.id || !userId) return false;
  const password = getEfirmaSessionPassword(userId);
  if (!password) return false;
  const efirma = await getEfirmaDispositivo(userId);
  if (!hasStoredEfirma(efirma)) return false;
  await signRecetaWithPassword(prescription, customer, efirma, password);
  return true;
};
