// Farmacia Apolo — /consulta: contact, reason, quick screen, consents, then
// the shared patient portal (telesalud.js).
// PRIVACY: nothing typed or chosen here is ever sent to Google or Meta. The
// Meta pixel only reports PageView and Lead, with cookies accepted, and never
// on a private link. Meta's script (fbevents.js) is NOT loaded: see meta().
(function () {
  'use strict';
  var C = window.APOLO_TELE, T = window.ApoloTele, esc = T.esc, caja = document.getElementById('telesalud');
  var q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
  var token = h.get('t') || '', vista = h.get('v') || '', motivo = q.get('motivo') || '', origen = {};
  // The address keeps no parameters (campaign, reason, click ids, private
  // token): history, analytics and Meta must never see them.
  if (location.search || location.hash) history.replaceState(null, '', location.pathname);
  var leer = function (k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch (e) { return null; } };
  var guardar = function (k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } };
  if (q.get('nueva')) guardar('apolo_tele', null);
  // Campaign attribution stays with us: it goes only into our own lead record.
  // Kept for this tab so a reload does not lose it.
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach(function (k) { if (q.get(k)) origen[k] = q.get(k).slice(0, 80); });
  if (Object.keys(origen).length) guardar('apolo_origen', origen); else origen = leer('apolo_origen') || {};
  var privado = !!token || !!leer('apolo_tele');

  var api = T.cliente({ url: C.url, anon: C.anon });
  var D = { config: null, lead: null, oferta: motivo, datos: {}, respuestas: {} };

  // ── Meta pixel ────────────────────────────────────────────
  // Plain image request with fixed values instead of fbevents.js. That script
  // takes its behaviour from Events Manager (automatic button events, form
  // matching, page metadata, referrer), which this page cannot control, and
  // it would run next to a health form. The CSP in public/_headers blocks it.
  // Do not add parameters here: Meta only learns "a visit" or "a contact".
  var pixel = '';
  function meta(evento) {
    var img = new Image(); img.referrerPolicy = 'no-referrer';
    img.src = 'https://www.facebook.com/tr?id=' + pixel + '&ev=' + evento + '&dl=' + encodeURIComponent('https://apolofarmacia.com.mx/consulta') + '&noscript=1';
  }
  function cargarPixel() {
    var ok = false; try { ok = localStorage.getItem('apolo_cookies') === 'accepted'; } catch (e) { /* noop */ }
    var id = String((D.config && D.config.meta_pixel_id) || '');
    if (pixel || !ok || !/^\d{10,20}$/.test(id) || privado) return;
    pixel = id; meta('PageView'); if (D.leadEnviado) meta('Lead');
  }
  document.addEventListener('apolo-cookies', cargarPixel);

  function portal(t, v) {
    document.body.classList.add('en-consulta'); caja.innerHTML = ''; window.scrollTo(0, 0);
    T.montar(caja, { url: C.url, anon: C.anon, pk: C.pk, appUrl: C.appUrl, token: t, vista: v });
  }
  if (token) { guardar('apolo_tele', token); return portal(token, vista); }
  if (leer('apolo_tele')) return portal(leer('apolo_tele'), '');

  // ── Steps ─────────────────────────────────────────────────
  var fallo = function (m) { var x = caja.querySelector('.ts-error'); if (x) { x.textContent = m || ''; x.hidden = !m; if (m) x.scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
  var pantalla = function (html) { document.body.classList.add('en-consulta'); caja.innerHTML = html; window.scrollTo(0, 0); var t = caja.querySelector('h2'); if (t) { t.tabIndex = -1; t.focus({ preventScroll: true }); } };
  var oferta = function () { return D.config.ofertas.find(function (o) { return o.slug === D.oferta; }); };
  var error = '<div class="ts-error" role="alert" hidden></div>';

  function pasoMotivo() {
    pantalla('<div class="ts-tarjeta"><p class="ts-paso">Paso 1 de 3</p><h2>¿Qué te gustaría atender?</h2><div class="ts-motivos">' + D.config.ofertas.map(function (o) { return '<button type="button" data-motivo="' + esc(o.slug) + '"><b>' + esc(o.nombre) + '</b><span>' + esc(o.descripcion) + '</span></button>'; }).join('') + '</div></div>');
  }
  function pasoPreguntas() {
    pantalla('<form class="ts-tarjeta" data-paso="preguntas"><p class="ts-paso">Paso 2 de 3</p><h2>Unas preguntas rápidas</h2><p>Nos ayudan a saber si la consulta por video es segura para ti.</p>' + oferta().preguntas.map(function (p) {
      return '<fieldset class="ts-pregunta"><legend>' + esc(p.texto) + '</legend>' + [['si', 'Sí'], ['no', 'No']].map(function (x) { return '<label class="ts-sino"><input type="radio" required name="' + esc(p.id) + '" value="' + x[0] + '"><span>' + x[1] + '</span></label>'; }).join('') + '</fieldset>';
    }).join('') + error + '<button class="ts-btn">Continuar</button><button type="button" class="ts-texto" data-volver="motivo">Cambiar el motivo</button></form>');
  }
  function urgente() {
    pantalla('<div class="ts-tarjeta"><h2>Necesitas atención en persona ahora</h2><p>Por lo que nos cuentas, una videollamada no es segura para ti en este momento.</p><p><b>Llama al 911 o ve a la sala de urgencias más cercana.</b> Pide a alguien que te acompañe.</p><p class="ts-nota">Cuando te sientas mejor, aquí estaremos para darte seguimiento.</p><button type="button" class="ts-texto" data-volver="preguntas">Me equivoqué al responder</button></div>');
  }
  var ETIQ = { privacidad: 'He leído y acepto el aviso de privacidad y el uso de mis datos de salud', general: 'Acepto la atención médica', teleconsulta: 'Acepto la consulta por video', firma_electronica: 'Acepto firmar y recibir documentos electrónicos', transcripcion: 'Opcional: acepto que se guarde en mi expediente un texto de la conversación. El audio no se guarda.' };
  function pasoDatos() {
    var menores = oferta().permite_menores, d = D.datos;
    pantalla('<form class="ts-tarjeta" data-paso="datos"><p class="ts-paso">Paso 3 de 3</p><h2>Datos del paciente</h2><label class="ts-campo"><span>Nombre completo del paciente</span><input name="nombre" required autocomplete="name" value="' + esc(d.nombre) + '"></label>' +
      '<div class="ts-dos"><label class="ts-campo"><span>Fecha de nacimiento</span><input name="nacimiento" type="date" required autocomplete="bday" min="1905-01-01" max="' + new Date().toLocaleDateString('en-CA') + '"></label><label class="ts-campo"><span>Sexo</span><select name="sexo" required><option value="">Elige</option><option value="M">Mujer</option><option value="H">Hombre</option><option value="O">Otro</option></select></label></div>' +
      '<label class="ts-campo"><span>¿En qué colonia y ciudad estás ahora?</span><input name="ubicacion" required maxlength="160" autocomplete="off"></label><label class="ts-campo"><span>¿Qué te gustaría contarle al médico? (opcional)</span><textarea name="motivo" rows="3" maxlength="500"></textarea></label>' +
      (menores ? '<fieldset class="ts-doc" data-tutor hidden disabled><legend><b>Madre, padre o tutor</b></legend><p class="ts-nota">El paciente es menor de edad. Necesitas estar presente toda la consulta y mostrar tu identificación.</p><label class="ts-campo"><span>Tu nombre completo</span><input name="tutor_nombre" required></label><label class="ts-campo"><span>Parentesco</span><select name="tutor_parentesco" required><option value="">Elige</option><option>Madre</option><option>Padre</option><option>Tutor legal</option></select></label><label class="ts-campo"><span>Últimos 4 caracteres de tu INE o pasaporte</span><input name="tutor_id" required maxlength="4" autocomplete="off"></label><label class="ts-check"><input type="checkbox" name="tutor_presente" required><span>Estaré presente durante toda la consulta</span></label></fieldset>' : '') +
      '<h3>Documentos</h3>' + D.config.consentimientos.sort(function (a, b) { return Object.keys(ETIQ).indexOf(a.type) - Object.keys(ETIQ).indexOf(b.type); }).map(function (c) { return '<div class="ts-doc"><label class="ts-check"><input type="checkbox" name="c_' + esc(c.type) + '"' + (c.type === 'transcripcion' ? '' : ' required') + '><span>' + esc(ETIQ[c.type] || c.title) + '</span></label><details><summary class="ts-liga">Leer documento</summary><pre>' + esc(c.content) + '</pre></details></div>'; }).join('') +
      '<label class="ts-campo"><span data-firma>Firma escribiendo tu nombre completo</span><input name="firma" required autocomplete="off"></label>' + error + '<button class="ts-btn">Continuar</button><p class="ts-nota">Tu firma queda guardada con fecha y hora en tu expediente.</p></form>');
  }
  var edad = function (s) { var p = s.split('-').map(Number), n = new Date(), a = n.getFullYear() - p[0]; if (n.getMonth() + 1 < p[1] || (n.getMonth() + 1 === p[1] && n.getDate() < p[2])) a--; return a; };
  function elegir(slug) { D.oferta = slug; D.respuestas = {}; pasoPreguntas(); }

  var ENVIO = {
    contacto: async function (d) {
      d.nombre = d.nombre.trim();
      if (d.nombre.split(/\s+/).length < 2) throw new Error('Escribe tu nombre y apellido');
      if (d.telefono.replace(/\D/g, '').slice(-10).length !== 10) throw new Error('Escribe los 10 dígitos de tu celular');
      if (!/^\S+@\S+\.\S+$/.test(d.email.trim())) throw new Error('Revisa tu correo');
      D.datos = d; D.lead = (await api('lead', Object.assign({ oferta: D.oferta || null, origen: origen }, d))).lead;
      D.leadEnviado = true; if (pixel) meta('Lead');
      if (window.apoloTrack) window.apoloTrack('generate_lead', { button_location: 'consulta_video' });
      if (!D.config.activo || !D.config.hay_medicos) { pantalla('<div class="ts-tarjeta"><h2>Recibimos tus datos</h2><p>En este momento no hay médicos disponibles por video. Te escribiremos por correo o a tu celular en cuanto podamos atenderte.</p><p class="ts-nota">Si es una emergencia, llama al 911.</p><a class="ts-btn ts-claro" href="/sitio/consulta-en-sucursal">Ver consulta en sucursal</a></div>'); return; }
      if (D.oferta && oferta()) pasoPreguntas(); else pasoMotivo();
    },
    preguntas: async function (d) {
      var ps = oferta().preguntas; if (ps.some(function (p) { return !d[p.id]; })) throw new Error('Responde todas las preguntas');
      ps.forEach(function (p) { D.respuestas[p.id] = d[p.id] === 'si'; });
      if (ps.some(function (p) { return p.urgente && D.respuestas[p.id]; })) urgente(); else pasoDatos();
    },
    datos: async function (d) {
      var c = {}; D.config.consentimientos.forEach(function (x) { c[x.type] = !!d['c_' + x.type]; });
      var r = await api('iniciar', { lead: D.lead, oferta: D.oferta, respuestas: D.respuestas, nombre: d.nombre, email: D.datos.email, telefono: D.datos.telefono, nacimiento: d.nacimiento, sexo: d.sexo, ubicacion: d.ubicacion, motivo: d.motivo, firma: d.firma, consentimientos: c, tutor: d.tutor_nombre ? { nombre: d.tutor_nombre, parentesco: d.tutor_parentesco, identificacion: d.tutor_id, presente: !!d.tutor_presente } : undefined });
      if (r.urgente) return urgente();
      guardar('apolo_tele', r.t); portal(r.t, '');
    },
  };
  document.addEventListener('submit', async function (e) {
    var f = e.target.closest && e.target.closest('form[data-paso]'); if (!f) return;
    e.preventDefault(); fallo('');
    var falta = f.querySelector(':invalid:not(fieldset)');
    if (falta && f.dataset.paso !== 'contacto') { fallo(falta.type === 'radio' ? 'Responde todas las preguntas' : falta.type === 'checkbox' ? 'Acepta los documentos para continuar' : 'Completa los campos que faltan'); falta.focus(); return; }
    var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
    var b = f.querySelector('.ts-btn'), t = b.textContent; b.disabled = true; b.textContent = 'Un momento…';
    try { await ENVIO[f.dataset.paso](d); } catch (x) { fallo(x.message); } finally { if (b.isConnected) { b.disabled = false; b.textContent = t; } }
  });
  document.addEventListener('click', function (e) {
    var m = e.target.closest('[data-motivo]');
    if (m) { if (D.lead) elegir(m.dataset.motivo); else { D.oferta = m.dataset.motivo; caja.scrollIntoView({ block: 'start', behavior: 'smooth' }); caja.querySelector('[name=nombre]').focus({ preventScroll: true }); } return; }
    var v = e.target.closest('[data-volver]'); if (v) (v.dataset.volver === 'motivo' ? pasoMotivo : pasoPreguntas)();
  });
  document.addEventListener('change', function (e) {
    if (e.target.name !== 'nacimiento' || !e.target.value) return;
    var t = caja.querySelector('[data-tutor]'), menor = edad(e.target.value) < 18;
    if (t) { t.hidden = !menor; t.disabled = !menor; }
    caja.querySelector('[data-firma]').textContent = menor && t ? 'Firma del tutor: escribe tu nombre completo' : 'Firma escribiendo tu nombre completo';
    fallo(menor && !t ? 'La consulta por video es para mayores de 18 años. Te esperamos en sucursal.' : '');
  });
  api('config').then(function (c) { D.config = c; caja.querySelector('.ts-btn').disabled = false; cargarPixel(); if (D.oferta && !oferta()) D.oferta = ''; }).catch(function (e) { fallo(e.message); });
})();
