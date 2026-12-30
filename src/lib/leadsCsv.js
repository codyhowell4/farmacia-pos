// Reads a pasted or uploaded list. Accepts comma, semicolon or tab (pasting from Excel) and quoted cells.
const CAMPOS = ['nombre', 'telefono', 'correo', 'motivo', 'origen', 'fecha'];
const ALIAS = { celular: 'telefono', tel: 'telefono', numero: 'telefono', whatsapp: 'telefono', phone: 'telefono', email: 'correo', 'e-mail': 'correo', mail: 'correo', 'correo electronico': 'correo', 'nombre completo': 'nombre', name: 'nombre', interes: 'motivo', fuente: 'origen' };
const plano = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const celdas = (texto, sep) => {
  const filas = []; let fila = []; let c = ''; let comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const x = texto[i];
    if (comillas) { if (x === '"') { if (texto[i + 1] === '"') { c += '"'; i++; } else comillas = false; } else c += x; }
    else if (x === '"' && !c.trim()) { comillas = true; c = ''; }
    else if (x === sep) { fila.push(c); c = ''; }
    else if (x === '\n') { fila.push(c); filas.push(fila); fila = []; c = ''; }
    else c += x;
  }
  fila.push(c); filas.push(fila);
  return filas.map((f) => f.map((v) => v.trim())).filter((f) => f.some(Boolean));
};
export const leerLista = (crudo) => {
  const texto = crudo.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'); const linea = texto.split('\n').find((l) => l.trim()) || '';
  const sep = ['\t', ';', ','].map((s) => [s, linea.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const filas = celdas(texto, sep); if (!filas.length) return [];
  const titulos = filas[0].map((t) => { const p = plano(t); return ALIAS[p] || p; }); const hay = titulos.includes('nombre') || titulos.includes('telefono');
  const orden = hay ? titulos : CAMPOS;
  return filas.slice(hay ? 1 : 0).map((f) => Object.fromEntries(CAMPOS.map((k) => [k, f[orden.indexOf(k)] || ''])));
};
// Excel in Spanish often saves CSV as Windows-1252, not UTF-8.
export const leerArchivo = async (archivo) => { const b = await archivo.arrayBuffer(); try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); } };
