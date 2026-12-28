// Farmacia Apolo — /consulta: contact, reason (known from the ad or
// asked), patient data and consents, then the shared patient portal (telesalud.js).
// PRIVACY: nothing typed or chosen here is ever sent to Google or Meta. The
// Meta pixel only reports PageView and Lead, with cookies accepted, and never
// on a private link. Meta's script (fbevents.js) is NOT loaded: see meta().
(function () {
  'use strict';
  var C = window.APOLO_TELE, T = window.ApoloTele, esc = T.esc, caja = document.getElementById('telesalud');
  var q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
  var token = h.get('t') || '', vista = h.get('v') || '', origen = {};
  // The ad (or the lead form's "continue" link) already says why they come:
  // ?motivo= wins, then utm_campaign, then utm_content. Whole words, any case,
  // accents and separators ignored; the first known word in the value counts.
  var CLAVES = {
    peso: 'peso obesidad sobrepeso adelgazar', cabello: 'cabello pelo caida calvicie alopecia hair', piel: 'piel acne espinillas manchas skin dermatologia',
    hombre: 'masculina masculino hombre hombres ereccion erectil', cronicos: 'presion hipertension diabetes glucosa azucar cronicos cronico', general: 'gripe gripa resfriado resfrio tos garganta catarro fiebre',
  };
  var motivoDe = function (v) {
    var w = String(v || '').replace(/([a-z])([A-Z])/g, '$1 $2').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/), r = '';
    w.some(function (x) { return x && Object.keys(CLAVES).some(function (k) { if (CLAVES[k].split(' ').indexOf(x) < 0) return false; r = k; return true; }); });
    return r || (w.indexOf('general') >= 0 ? 'general' : '');
  };
  var pistas = ['motivo', 'utm_campaign', 'utm_content'].map(function (k) { return q.get(k); }), motivo = pistas.map(motivoDe).filter(Boolean)[0] || '';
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
  // Same for the reason. A new campaign address replaces the previous one.
  if (pistas.some(Boolean)) guardar('apolo_motivo', motivo || null); else if (q.get('nueva')) guardar('apolo_motivo', null); else motivo = leer('apolo_motivo') || '';
  var privado = !!token || !!leer('apolo_tele');

  var api = T.cliente({ url: C.url, anon: C.anon });
  var D = { config: null, lead: null, oferta: motivo, datos: {}, adicionales: [] };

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

  var EMERGENCIA = '<p class="ts-nota">Si es una emergencia, llama al 911.</p>';
  // How the reason reads inside "Sabemos que vienes por …".
  var VIENES = { general: 'gripa o malestar general', peso: 'control de peso', cabello: 'caída de cabello', piel: 'acné o cuidado de la piel', hombre: 'salud masculina', cronicos: 'presión alta o diabetes' };

  function pasoMotivo() {
    pantalla('<div class="ts-tarjeta"><p class="ts-paso">Paso 1 de 2</p><h2>¿Qué te gustaría atender?</h2><div class="ts-motivos">' + D.config.ofertas.map(function (o) { return '<button type="button" data-motivo="' + esc(o.slug) + '"><b>' + esc(o.nombre) + '</b><span>' + esc(o.descripcion) + '</span></button>'; }).join('') + '</div>' + EMERGENCIA + '</div>');
  }
  // Reason already known: one tap on the big button skips this step.
  function pasoAdicionales() {
    pantalla('<form class="ts-tarjeta" data-paso="adicionales"><p class="ts-paso">Paso 1 de 2</p><h2>Sabemos que vienes por ' + esc(VIENES[D.oferta] || oferta().nombre.toLowerCase()) + '. ¿Te interesa algo más?</h2><p>Es opcional. Si no, solo continúa.</p><button class="ts-btn ts-enorme">Continuar</button><div class="ts-extras">' + D.config.ofertas.filter(function (o) { return o.slug !== D.oferta; }).map(function (o) { return '<label class="ts-check"><input type="checkbox" name="mas_' + esc(o.slug) + '"><span>' + esc(o.nombre) + '</span></label>'; }).join('') + '</div>' + error + '<button type="button" class="ts-texto" data-volver="motivo">Vengo por otro motivo</button>' + EMERGENCIA + '</form>');
  }
  var ETIQ = { privacidad: 'He leído y acepto el aviso de privacidad y el uso de mis datos de salud', general: 'Acepto la atención médica', teleconsulta: 'Acepto la consulta por video', firma_electronica: 'Acepto firmar y recibir documentos electrónicos', transcripcion: 'Opcional: acepto que se guarde en mi expediente un texto de la conversación. El audio no se guarda.' };
  function pasoDatos() {
    var menores = oferta().permite_menores, d = D.datos;
    pantalla('<form class="ts-tarjeta" data-paso="datos"><p class="ts-paso">Paso 2 de 2</p><h2>Datos del paciente</h2><label class="ts-campo"><span>Nombre completo del paciente</span><input name="nombre" required autocomplete="name" value="' + esc(d.nombre) + '"></label>' +
      '<div class="ts-dos"><label class="ts-campo"><span>Fecha de nacimiento</span><input name="nacimiento" type="date" required autocomplete="bday" min="1905-01-01" max="' + new Date().toLocaleDateString('en-CA') + '"></label><label class="ts-campo"><span>Sexo</span><select name="sexo" required><option value="">Elige</option><option value="M">Mujer</option><option value="H">Hombre</option><option value="O">Otro</option></select></label></div>' +
      '<label class="ts-campo"><span>¿En qué colonia y ciudad estás ahora?</span><input name="ubicacion" required maxlength="160" autocomplete="off"></label><label class="ts-campo"><span>¿Qué te gustaría contarle al médico? (opcional)</span><textarea name="motivo" rows="3" maxlength="500"></textarea></label>' +
      (menores ? '<fieldset class="ts-doc" data-tutor hidden disabled><legend><b>Madre, padre o tutor</b></legend><p class="ts-nota">El paciente es menor de edad. Necesitas estar presente toda la consulta y mostrar tu identificación.' + (D.adicionales.length ? ' Lo demás que elegiste es solo para mayores de 18 años.' : '') + '</p><label class="ts-campo"><span>Tu nombre completo</span><input name="tutor_nombre" required></label><label class="ts-campo"><span>Parentesco</span><select name="tutor_parentesco" required><option value="">Elige</option><option>Madre</option><option>Padre</option><option>Tutor legal</option></select></label><label class="ts-campo"><span>Últimos 4 caracteres de tu INE o pasaporte</span><input name="tutor_id" required maxlength="4" autocomplete="off"></label><label class="ts-check"><input type="checkbox" name="tutor_presente" required><span>Estaré presente durante toda la consulta</span></label></fieldset>' : '') +
      '<h3>Documentos</h3>' + D.config.consentimientos.sort(function (a, b) { return Object.keys(ETIQ).indexOf(a.type) - Object.keys(ETIQ).indexOf(b.type); }).map(function (c) { return '<div class="ts-doc"><label class="ts-check"><input type="checkbox" name="c_' + esc(c.type) + '"' + (c.type === 'transcripcion' ? '' : ' required') + '><span>' + esc(ETIQ[c.type] || c.title) + '</span></label><details><summary class="ts-liga">Leer documento</summary><pre>' + esc(c.content) + '</pre></details></div>'; }).join('') +
      '<label class="ts-campo"><span data-firma>Firma escribiendo tu nombre completo</span><input name="firma" required autocomplete="off"></label>' + error + '<button class="ts-btn">Continuar</button><p class="ts-nota">Tu firma queda guardada con fecha y hora en tu expediente.</p>' + EMERGENCIA + '</form>');
  }
  var edad = function (s) { var p = s.split('-').map(Number), n = new Date(), a = n.getFullYear() - p[0]; if (n.getMonth() + 1 < p[1] || (n.getMonth() + 1 === p[1] && n.getDate() < p[2])) a--; return a; };
  function elegir(slug) { D.oferta = slug; D.adicionales = []; pasoDatos(); }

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
      if (D.oferta && oferta()) pasoAdicionales(); else pasoMotivo();
    },
    adicionales: async function (d) {
      D.adicionales = D.config.ofertas.map(function (o) { return o.slug; }).filter(function (x) { return d['mas_' + x]; }); pasoDatos();
    },
    datos: async function (d) {
      var c = {}; D.config.consentimientos.forEach(function (x) { c[x.type] = !!d['c_' + x.type]; });
      var r = await api('iniciar', { lead: D.lead, oferta: D.oferta, adicionales: D.adicionales, nombre: d.nombre, email: D.datos.email, telefono: D.datos.telefono, nacimiento: d.nacimiento, sexo: d.sexo, ubicacion: d.ubicacion, motivo: d.motivo, firma: d.firma, consentimientos: c, tutor: d.tutor_nombre ? { nombre: d.tutor_nombre, parentesco: d.tutor_parentesco, identificacion: d.tutor_id, presente: !!d.tutor_presente } : undefined });
      guardar('apolo_tele', r.t); portal(r.t, '');
    },
  };
  document.addEventListener('submit', async function (e) {
    var f = e.target.closest && e.target.closest('form[data-paso]'); if (!f) return;
    e.preventDefault(); fallo('');
    var falta = f.querySelector(':invalid:not(fieldset)');
    if (falta && f.dataset.paso !== 'contacto') { fallo(falta.type === 'checkbox' ? 'Acepta los documentos para continuar' : 'Completa los campos que faltan'); falta.focus(); return; }
    var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
    var b = f.querySelector('.ts-btn'), t = b.textContent; b.disabled = true; b.textContent = 'Un momento…';
    try { await ENVIO[f.dataset.paso](d); } catch (x) { fallo(x.message); } finally { if (b.isConnected) { b.disabled = false; b.textContent = t; } }
  });
  document.addEventListener('click', function (e) {
    var m = e.target.closest('[data-motivo]');
    if (m) { if (D.lead) elegir(m.dataset.motivo); else { D.oferta = m.dataset.motivo; caja.scrollIntoView({ block: 'start', behavior: 'smooth' }); caja.querySelector('[name=nombre]').focus({ preventScroll: true }); } return; }
    var v = e.target.closest('[data-volver]'); if (v) pasoMotivo();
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
