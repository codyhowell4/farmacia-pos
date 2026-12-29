// Reads Meta's webhook payload. Pure functions, no secrets, no storage.
// deno-lint-ignore no-explicit-any
type J = Record<string, any>;
export const iguales = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1)); return d === 0; };
export const firmaValida = async (cuerpo: Uint8Array, firma: string, secreto: string) => {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const s = new Uint8Array(await crypto.subtle.sign('HMAC', k, cuerpo as BufferSource));
  return iguales(firma, 'sha256=' + [...s].map((x) => x.toString(16).padStart(2, '0')).join(''));
};
const simple = (s: unknown) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/ +/g, ' ').trim();
export const tipoTexto = (s: unknown) => { const x = simple(s); return x === 'prueba apolo' ? 'prueba' : /^(alto|stop|baja|basta|parar|detener|cancelar)( [a-z]+){0,2}$/.test(x) || /\bno (me |nos )?(escrib|mand|envi|molest|interesa)/.test(x) || /\bya no (me|quiero|envi|mand|escrib)/.test(x) ? 'alto' : 'mensaje'; };
export const eventos = (b: J) => {
  if (b?.object !== 'page' || !Array.isArray(b.entry)) return [];
  const r: J[] = [];
  for (const en of b.entry) for (const m of [...(en.messaging || []), ...(en.standby || [])]) {
    const pagina = String(en.id || ''), de = String(m.sender?.id || ''), a = String(m.recipient?.id || ''), at = Number(m.timestamp) || Number(en.time); if (!at) continue;
    if (m.message?.is_echo) { if (de === pagina && a) r.push({ p: a, t: 'pagina', at, consulta: JSON.stringify(m.message).includes('apolofarmacia.com.mx/consulta') }); continue; }
    if (!de || de === pagina) continue;
    if (m.lead || /^LEAD_/.test(m.referral?.type || '')) r.push({ p: de, t: 'lead', at });
    else if (m.message) { if (!m.message.is_deleted) r.push({ p: de, t: tipoTexto(m.message.text), at }); }
    else if (m.postback) r.push({ p: de, t: 'mensaje', at });
    else if (m.referral) r.push({ p: de, t: 'abre', at });
    // deliveries, reads, reactions and typing say nothing we need
  }
  return r;
};
