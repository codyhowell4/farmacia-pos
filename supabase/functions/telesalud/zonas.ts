// Where we deliver. The same ranges are in the check on tele_orders.cp (migration 20261230020000).
// Ranges from the Correos de México catalog (SEPOMEX, 2026-11-12): no other municipality falls inside them.
export const ZONAS = [
  { nombre: 'Ciudad de México (las 16 alcaldías)', estado: 'Ciudad de México', de: '01000', a: '16999' },
  { nombre: 'Huixquilucan', estado: 'Estado de México', de: '52760', a: '52799' },
  { nombre: 'Atizapán de Zaragoza', estado: 'Estado de México', de: '52900', a: '52999' },
  { nombre: 'Naucalpan de Juárez', estado: 'Estado de México', de: '53000', a: '53999' },
  { nombre: 'Tlalnepantla de Baz', estado: 'Estado de México', de: '54000', a: '54199' },
];
export const DONDE = 'la Ciudad de México, Naucalpan, Tlalnepantla, Atizapán y Huixquilucan';
export const FUERA = `Por ahora solo entregamos en ${DONDE}. Revisa tu código postal.`;
export const zonaDe = (cp: unknown) => { const x = String(cp ?? '').trim(); return /^\d{5}$/.test(x) ? ZONAS.find((z) => x >= z.de && x <= z.a) || null : null; };
