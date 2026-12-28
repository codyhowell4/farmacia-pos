// Farmacia Apolo — /consulta: day and time (reason known from the ad), then
// contact, which already saves the request; then patient data and consents, and
// the shared patient portal (telesalud.js). Clicks and steps: medida.js (own).
// PRIVACY: nothing typed or chosen here is ever sent to Google or Meta. The
// Meta pixel only reports PageView and Lead, with cookies accepted, and never
// on a private link. Meta's script (fbevents.js) is NOT loaded: see meta().
(function () {
  'use strict';
  var C = window.APOLO_TELE, T = window.ApoloTele, M = window.ApoloMide, esc = T.esc, caja = document.getElementById('telesalud');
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
  if (q.get('prueba')) guardar('apolo_prueba', q.get('prueba') !== '0' || null); // ?prueba=1: marked as a test everywhere, for this tab
  var prueba = !!leer('apolo_prueba') || navigator.webdriver === true;
  // Campaign attribution stays with us: it goes only into our own lead record.
  // Kept for this tab so a reload does not lose it.
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach(function (k) { if (q.get(k)) origen[k] = q.get(k).slice(0, 80); });
  if (Object.keys(origen).length) guardar('apolo_origen', origen); else origen = leer('apolo_origen') || {};
  // Same for the reason. A new campaign address replaces the previous one.
  if (pistas.some(Boolean)) guardar('apolo_motivo', motivo || null); else if (q.get('nueva')) guardar('apolo_motivo', null); else motivo = leer('apolo_motivo') || '';
  var privado = !!token || !!leer('apolo_tele');

  var api = T.cliente({ url: C.url, anon: C.anon });
  var D = { config: null, inicio: null, oferta: motivo, datos: {}, dia: '', turno: '', hora: '', ahora: false, tocoAhora: false, intento: '' };
  M.iniciar({ campana: origen.utm_campaign, contenido: origen.utm_content, prueba: prueba, enlace: privado });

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
    var id = String((D.inicio && D.inicio.meta_pixel_id) || '');
    if (pixel || !ok || !/^\d{10,20}$/.test(id) || privado) return;
    pixel = id; meta('PageView'); if (D.leadEnviado) meta('Lead');
  }
  document.addEventListener('apolo-cookies', cargarPixel);

  var vivo = null;
  function portal(t, v) {
    M.parar(); document.body.classList.add('en-consulta'); caja.innerHTML = ''; window.scrollTo(0, 0);
    vivo = T.montar(caja, { url: C.url, anon: C.anon, pk: C.pk, appUrl: C.appUrl, token: t, vista: v, completar: function (c) { return completar(t, c); } });
  }

  // ── Steps ─────────────────────────────────────────────────
  var fallo = function (m) { var x = caja.querySelector('.ts-error'); if (x) { x.textContent = m || ''; x.hidden = !m; if (m) x.scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
  var pantalla = function (html, paso) { document.body.classList.add('en-consulta'); caja.innerHTML = html; window.scrollTo(0, 0); var t = caja.querySelector('h2'); if (t) { t.tabIndex = -1; t.focus({ preventScroll: true }); } if (paso) M.paso(paso); };
  var error = '<div class="ts-error" role="alert" hidden></div>';
  var EMERGENCIA = '<p class="ts-nota">Si es una emergencia, llama al 911.</p>';
  var primera = caja.innerHTML; // the first screen comes in the page itself
  var cual = function (slug) { return ((D.inicio || D.config).ofertas).find(function (o) { return o.slug === slug; }); };
  var selector = function () { return '<label class="ts-motivo"><span>Motivo</span><select name="oferta" required><option value="">Elige uno</option>' + D.inicio.ofertas.map(function (o) { return '<option value="' + esc(o.slug) + '"' + (o.slug === D.oferta ? ' selected' : '') + '>' + esc(o.nombre) + '</option>'; }).join('') + '</select></label>'; };

  // 1. Day and time
  var TZ = 'America/Mexico_City';
  var TURNOS = [['manana', 'Mañana', 6, 12], ['tarde', 'Tarde', 12, 19], ['noche', 'Noche', 19, 24], ['madrugada', 'Madrugada', 0, 6]];
  var diaDe = function (h) { return new Date(h).toLocaleDateString('en-CA', { timeZone: TZ }); };
  var horaDe = function (h) { return Number(new Date(h).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit' }).slice(0, 2)); };
  var turnoDe = function (h) { var n = horaDe(h); return TURNOS.find(function (t) { return n >= t[2] && n < t[3]; })[0]; };
  function pintaHoras(aviso) {
    var c = caja.querySelector('.ts-horarios'); if (!c) return;
    var hs = D.inicio.horarios, dias = [];
    hs.forEach(function (h) { var k = diaDe(h); if (dias.indexOf(k) < 0) dias.push(k); });
    if (!hs.length) { c.innerHTML = '<p>Por ahora no hay horarios abiertos.</p>'; return; }
    if (dias.indexOf(D.dia) < 0) { D.dia = dias[0]; D.turno = ''; }
    var deDia = hs.filter(function (h) { return diaDe(h) === D.dia; }), hay = TURNOS.filter(function (t) { return deDia.some(function (h) { return turnoDe(h) === t[0]; }); });
    if (!hay.some(function (t) { return t[0] === D.turno; })) D.turno = D.dia === diaDe(Date.now()) ? turnoDe(deDia[0]) : hay[0][0];
    var antes = c.querySelector('.ts-dias'), x = antes ? antes.scrollLeft : 0;
    c.innerHTML = (aviso ? '<p class="ts-ok" role="status">' + esc(aviso) + '</p>' : '') + '<div class="ts-dias" role="group" aria-label="Día">' + dias.map(function (k, i) { var h = hs.find(function (y) { return diaDe(y) === k; }); return '<button type="button" data-dia="' + k + '" data-ev="dia_' + (i + 1) + '" aria-pressed="' + (k === D.dia) + '">' + (k === diaDe(Date.now()) ? 'Hoy' : esc(T.dia(h, { weekday: 'short', day: 'numeric', month: undefined }).replace(',', ''))) + '</button>'; }).join('') + '</div>' +
      '<div class="ts-turnos" role="group" aria-label="Parte del día">' + hay.map(function (t) { return '<button type="button" data-turno="' + t[0] + '" data-ev="turno_' + t[0] + '" aria-pressed="' + (t[0] === D.turno) + '">' + t[1] + '</button>'; }).join('') + '</div>' +
      '<div class="ts-horas">' + deDia.filter(function (h) { return turnoDe(h) === D.turno; }).map(function (h) { return '<button type="button" data-hora="' + h + '" data-ev="hora_' + String(horaDe(h)).padStart(2, '0') + '">' + esc(T.hora(h)) + '</button>'; }).join('') + '</div><p class="ts-nota">Hora de la Ciudad de México.</p>';
    c.querySelector('.ts-dias').scrollLeft = x;
  }
  function pasoHorario(aviso) {
    document.body.classList.remove('en-consulta'); caja.innerHTML = primera; caja.querySelector('.ts-motivo').outerHTML = selector(); pintaHoras(aviso); window.scrollTo(0, 0); M.paso('horario');
  }
  async function pedirInicio(ya) {
    for (var i = 0; ; i++) {
      try { return await (i === 0 && ya ? ya : api('inicio')); } catch (e) { M.error('api:inicio:' + (e && (e.status || e.codigo) || e || 'red')); if (i >= 2) throw e; await new Promise(function (z) { setTimeout(z, 700 * (i + 1)); }); }
    }
  }
  async function empezar(ya) {
    try { D.inicio = await pedirInicio(ya); } catch (e) {
      caja.querySelector('.ts-horarios').innerHTML = '<p>No pudimos cargar los horarios. Revisa tu internet e intenta de nuevo.</p><button type="button" class="ts-btn" data-reintentar data-ev="reintentar">Intentar de nuevo</button>'; return false;
    }
    if (D.oferta && !cual(D.oferta)) D.oferta = '';
    cargarPixel();
    if (!D.inicio.activo) { sinServicio(); return false; }
    if (!caja.querySelector('.ts-reserva')) return true;
    caja.querySelector('.ts-motivo').outerHTML = selector(); pintaHoras(); M.carga('horarios'); M.paso('horario'); return true;
  }

  // 2. Contact. Sending it saves the request with the time.
  var cita = function (h) { var d = T.dia(h); return d.charAt(0).toUpperCase() + d.slice(1) + ', ' + T.hora(h); };
  function pasoContacto() {
    var d = D.datos;
    pantalla('<form class="ts-tarjeta" data-paso="contacto" novalidate><h2>' + (D.ahora ? '¿Cómo te contactamos?' : '¿Dónde te confirmamos tu cita?') + '</h2>' +
      '<div class="ts-cita-elegida"><div><b>' + (D.ahora ? 'Consulta lo antes posible' : esc(cita(D.hora))) + '</b>' + (D.oferta ? '<span>' + esc(cual(D.oferta).nombre) + '</span>' : '') + '</div><button type="button" class="ts-texto" data-cambiar data-ev="cambiar_horario">Cambiar</button></div>' + (D.oferta ? '' : selector()) +
      '<label class="ts-campo"><span>Nombre completo</span><input name="nombre" autocomplete="name" required value="' + esc(d.nombre) + '"></label><label class="ts-campo"><span>Celular (10 dígitos)</span><input name="telefono" type="tel" inputmode="numeric" autocomplete="tel-national" required value="' + esc(d.telefono) + '"></label><label class="ts-campo"><span>Correo</span><input name="email" type="email" autocomplete="email" required value="' + esc(d.email) + '"></label>' +
      '<label class="ts-trampa" aria-hidden="true">Sitio web<input name="sitio_web" tabindex="-1" autocomplete="off"></label>' + error + '<button class="ts-btn" data-ev="enviar_contacto">' + (D.ahora ? 'Continuar' : 'Pedir mi cita') + '</button>' +
      '<p class="ts-nota">Usaremos tus datos para darte la consulta. Lee nuestro <a href="/aviso-de-privacidad" target="_blank">aviso de privacidad</a>.</p></form>', 'contacto');
    pedirConfig().catch(function () {}); // the next step's documents, meanwhile
  }
  function sinServicio() {
    pantalla('<form class="ts-tarjeta" data-paso="lista" novalidate><h2>Déjanos tus datos</h2><p>En este momento no hay consultas por video. Te escribimos en cuanto podamos atenderte.</p><label class="ts-campo"><span>Nombre completo</span><input name="nombre" autocomplete="name" required></label><label class="ts-campo"><span>Celular (10 dígitos)</span><input name="telefono" type="tel" inputmode="numeric" autocomplete="tel-national" required></label><label class="ts-campo"><span>Correo</span><input name="email" type="email" autocomplete="email" required></label><label class="ts-trampa" aria-hidden="true">Sitio web<input name="sitio_web" tabindex="-1" autocomplete="off"></label>' + error + '<button class="ts-btn" data-ev="enviar_contacto">Enviar</button><p class="ts-nota">Lee nuestro <a href="/aviso-de-privacidad" target="_blank">aviso de privacidad</a>.</p>' + EMERGENCIA + '</form>', 'contacto');
  }

  // 3. Patient data and consents, on a request that is already saved.
  var pidiendo = null;
  var pedirConfig = function () { pidiendo = pidiendo || api('config').then(function (c) { D.config = c; return c; }).catch(function (e) { pidiendo = null; throw e; }); return pidiendo; };
  async function completar(t, c) { // from the private link or after a reload
    await pedirConfig(); if (vivo) { vivo.destruir(); vivo = null; }
    D.t = t; D.oferta = c.oferta; D.ahora = !c.programada; D.hora = c.programada; D.datos = { nombre: c.contacto }; M.seguir(); pasoDatos(c.por_confirmar);
  }
  var ETIQ = { privacidad: 'He leído y acepto el aviso de privacidad y el uso de mis datos de salud', general: 'Acepto la atención médica', teleconsulta: 'Acepto la consulta por video', firma_electronica: 'Acepto firmar y recibir documentos electrónicos', transcripcion: 'Opcional: acepto que se guarde en mi expediente un texto de la conversación. El audio no se guarda.' };
  function pasoDatos(porConfirmar) {
    var menores = (D.config.ofertas.find(function (o) { return o.slug === D.oferta; }) || {}).permite_menores, d = D.datos, extras = D.config.ofertas.filter(function (o) { return o.slug !== D.oferta; });
    pantalla('<div class="ts-tarjeta ts-aviso"><h2>Recibimos tu solicitud</h2>' + (D.ahora ? '<p>Completa los datos del paciente para entrar con el médico.</p>' : '<p class="ts-grande">' + esc(cita(D.hora)) + '</p><p>' + (porConfirmar === false ? 'Tu cita ya está confirmada.' : '<b>La farmacia te contactará para confirmar tu cita.</b>') + ' Ya quedó guardada: también te enviamos el enlace por correo.</p>') + '</div>' +
      '<form class="ts-tarjeta" data-paso="datos" novalidate><h2>Datos del paciente</h2><p>Los necesitamos antes de tu videollamada. Toma un par de minutos.</p><label class="ts-campo"><span>Nombre completo del paciente</span><input name="nombre" required autocomplete="name" value="' + esc(d.nombre) + '"></label>' +
      '<div class="ts-dos"><label class="ts-campo"><span>Fecha de nacimiento</span><input name="nacimiento" type="date" required autocomplete="bday" min="1905-01-01" max="' + new Date().toLocaleDateString('en-CA') + '"></label><label class="ts-campo"><span>Sexo</span><select name="sexo" required><option value="">Elige</option><option value="M">Mujer</option><option value="H">Hombre</option><option value="O">Otro</option></select></label></div>' +
      '<label class="ts-campo"><span>¿En qué colonia y ciudad estás ahora?</span><input name="ubicacion" required maxlength="160" autocomplete="off"></label><label class="ts-campo"><span>¿Qué te gustaría contarle al médico? (opcional)</span><textarea name="motivo" rows="3" maxlength="500"></textarea></label>' +
      '<details class="ts-detalle"><summary data-ev="algo_mas">¿Te interesa algo más? (opcional)</summary><div class="ts-extras">' + extras.map(function (o) { return '<label class="ts-check"><input type="checkbox" name="mas_' + esc(o.slug) + '"><span>' + esc(o.nombre) + '</span></label>'; }).join('') + '</div></details>' +
      (menores ? '<fieldset class="ts-doc" data-tutor hidden disabled><legend><b>Madre, padre o tutor</b></legend><p class="ts-nota">El paciente es menor de edad. Necesitas estar presente toda la consulta y mostrar tu identificación. Si elegiste algo más, solo aplica para mayores de 18 años.</p><label class="ts-campo"><span>Tu nombre completo</span><input name="tutor_nombre" required></label><label class="ts-campo"><span>Parentesco</span><select name="tutor_parentesco" required><option value="">Elige</option><option>Madre</option><option>Padre</option><option>Tutor legal</option></select></label><label class="ts-campo"><span>Últimos 4 caracteres de tu INE o pasaporte</span><input name="tutor_id" required maxlength="4" autocomplete="off"></label><label class="ts-check"><input type="checkbox" name="tutor_presente" required><span>Estaré presente durante toda la consulta</span></label></fieldset>' : '') +
      '<h3>Documentos</h3>' + D.config.consentimientos.sort(function (a, b) { return Object.keys(ETIQ).indexOf(a.type) - Object.keys(ETIQ).indexOf(b.type); }).map(function (c) { return '<div class="ts-doc"><label class="ts-check"><input type="checkbox" name="c_' + esc(c.type) + '"' + (c.type === 'transcripcion' ? '' : ' required') + '><span>' + esc(ETIQ[c.type] || c.title) + '</span></label><details><summary class="ts-liga">Leer documento</summary><pre>' + esc(c.content) + '</pre></details></div>'; }).join('') +
      '<label class="ts-campo"><span data-firma>Firma escribiendo tu nombre completo</span><input name="firma" required autocomplete="off"></label>' + error + '<button class="ts-btn" data-ev="enviar_datos">Guardar mis datos</button><button type="button" class="ts-texto" data-despues data-ev="hacerlo_despues">Hacerlo después</button><p class="ts-nota">Tu firma queda guardada con fecha y hora en tu expediente.</p>' + EMERGENCIA + '</form>', 'datos');
  }
  var edad = function (s) { var p = s.split('-').map(Number), n = new Date(), a = n.getFullYear() - p[0]; if (n.getMonth() + 1 < p[1] || (n.getMonth() + 1 === p[1] && n.getDate() < p[2])) a--; return a; };
  var MENOR = 'La consulta por video es para mayores de 18 años. Te esperamos en sucursal.';
  var valida = function (campo, m) { M.error('valida:' + campo); var x = caja.querySelector('[name=' + campo + ']'); if (x) x.focus({ preventScroll: true }); var e = new Error(m); e.visto = true; throw e; };
  function contacto(d) {
    d.nombre = d.nombre.trim().replace(/\s+/g, ' '); D.datos = { nombre: d.nombre, telefono: d.telefono, email: d.email };
    if (d.nombre.split(' ').length < 2) valida('nombre', 'Escribe tu nombre y apellido');
    if (d.telefono.replace(/\D/g, '').slice(-10).length !== 10) valida('telefono', 'Escribe los 10 dígitos de tu celular');
    if (!/^\S+@\S+\.\S+$/.test(d.email.trim())) valida('email', 'Revisa tu correo');
  }
  function enviado() { D.leadEnviado = true; if (pixel) meta('Lead'); if (window.apoloTrack) window.apoloTrack('generate_lead', { button_location: 'consulta_video' }); }
  var nuevoIntento = function () { return window.crypto && crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, function (c) { return (+c ^ Math.random() * 16 >> +c / 4).toString(16); }); };

  var ENVIO = {
    contacto: async function (d) {
      D.oferta = d.oferta || D.oferta; if (!D.oferta) valida('oferta', 'Elige el motivo de tu consulta');
      contacto(d);
      D.intento = D.intento || nuevoIntento(); // same number if the answer gets lost and they tap again: one request only
      var r;
      try { r = await api('reservar', { intento: D.intento, inicio: D.hora || undefined, ahora: D.ahora, toco_ahora: D.tocoAhora, oferta: D.oferta, origen: origen, prueba: prueba, nombre: d.nombre, telefono: d.telefono, email: d.email, sitio_web: d.sitio_web }); } catch (e) {
        if (e.codigo !== 'HORARIO') throw e;
        M.error('api:reservar:horario_ocupado'); D.intento = ''; D.hora = ''; D.inicio = await pedirInicio(); pasoHorario('Ese horario se acaba de ocupar. Elige otro; tus datos siguen aquí.'); return;
      }
      if (!r.t) { pantalla('<div class="ts-tarjeta"><h2>Recibimos tus datos</h2></div>'); return; }
      M.logro('reserva'); enviado(); D.t = r.t; D.intento = ''; guardar('apolo_tele', r.t);
      try { await pedirConfig(); } catch (e) { return portal(r.t, ''); } // saved anyway: they can finish from their link
      pasoDatos();
    },
    lista: async function (d) { // service off or no doctors: contact only
      contacto(d); await api('lead', { oferta: D.oferta || null, origen: origen, prueba: prueba, nombre: d.nombre, telefono: d.telefono, email: d.email, sitio_web: d.sitio_web }); M.logro('contacto'); enviado();
      pantalla('<div class="ts-tarjeta"><h2>Recibimos tus datos</h2><p>Te escribiremos por correo o a tu celular en cuanto podamos atenderte.</p>' + EMERGENCIA + '<a class="ts-btn ts-claro" href="/sitio/consulta-en-sucursal">Ver consulta en sucursal</a></div>');
    },
    datos: async function (d) {
      var c = {}; D.config.consentimientos.forEach(function (x) { c[x.type] = !!d['c_' + x.type]; });
      try {
        await api('iniciar', { t: D.t, adicionales: D.config.ofertas.map(function (o) { return o.slug; }).filter(function (x) { return d['mas_' + x]; }), nombre: d.nombre, nacimiento: d.nacimiento, sexo: d.sexo, ubicacion: d.ubicacion, motivo: d.motivo, firma: d.firma, consentimientos: c, tutor: d.tutor_nombre ? { nombre: d.tutor_nombre, parentesco: d.tutor_parentesco, identificacion: d.tutor_id, presente: !!d.tutor_presente } : undefined });
      } catch (e) { if (e.codigo === 'EDAD') e.message += ' Tu solicitud sigue guardada y la farmacia te contactará.'; throw e; }
      M.logro('datos'); if (D.ahora) await api('ver_medico', { t: D.t }).catch(function () {}); portal(D.t, '');
    },
  };
  document.addEventListener('submit', async function (e) {
    var f = e.target.closest && e.target.closest('form[data-paso]'); if (!f) return;
    e.preventDefault(); fallo('');
    var falta = f.querySelector(':invalid:not(fieldset)');
    if (falta && f.dataset.paso === 'datos') { M.error('valida:' + falta.name); fallo(falta.type === 'checkbox' ? 'Acepta los documentos para continuar' : 'Completa los campos que faltan'); falta.focus(); return; }
    var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
    var b = f.querySelector('.ts-btn'), t = b.textContent; b.disabled = true; b.textContent = 'Un momento…';
    try { await ENVIO[f.dataset.paso](d); } catch (x) { if (!x.visto) M.error('api:' + f.dataset.paso + ':' + (x.codigo || x.status || 'js')); fallo(x.message); } finally { if (b.isConnected) { b.disabled = false; b.textContent = t; } }
  });
  document.addEventListener('click', async function (e) {
    var x = function (s) { return e.target.closest(s); }, b;
    if ((b = x('[data-dia]'))) { D.dia = b.dataset.dia; D.turno = ''; return pintaHoras(); }
    if ((b = x('[data-turno]'))) { D.turno = b.dataset.turno; return pintaHoras(); }
    if ((b = x('[data-hora]'))) { D.hora = b.dataset.hora; D.ahora = false; D.intento = ''; return pasoContacto(); }
    if (x('[data-cambiar]')) { var f = caja.querySelector('form'); D.datos = { nombre: f.nombre.value, telefono: f.telefono.value, email: f.email.value }; return pasoHorario(); }
    if (x('[data-despues]')) return portal(D.t, '');
    if (x('[data-reintentar]')) { caja.querySelector('.ts-horarios').innerHTML = '<p class="ts-cargando">Buscando horarios…</p>'; return empezar(); }
    if ((b = x('[data-ahora]'))) {
      b.disabled = true; if (!D.inicio) { try { await listo; } catch (y) { /* shown on screen */ } } if (b.isConnected) b.disabled = false; if (!D.inicio || !D.inicio.activo) return;
      D.tocoAhora = true;
      if (!D.inicio.con_cita) { D.ahora = true; D.hora = ''; D.intento = ''; return pasoContacto(); }
      pintaHoras('Por ahora atendemos con cita. Elige el horario más cercano y te contactamos para confirmarlo.'); caja.scrollIntoView({ block: 'start', behavior: 'smooth' }); return;
    }
    if ((b = x('[data-motivo]'))) { D.oferta = b.dataset.motivo; var s = caja.querySelector('[name=oferta]'); if (s) s.value = D.oferta; caja.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  });
  document.addEventListener('change', function (e) {
    if (e.target.name === 'oferta') { D.oferta = e.target.value; return; }
    if (e.target.name !== 'nacimiento' || !e.target.value) return;
    var t = caja.querySelector('[data-tutor]'), menor = edad(e.target.value) < 18;
    if (t) { t.hidden = !menor; t.disabled = !menor; }
    caja.querySelector('[data-firma]').textContent = menor && t ? 'Firma del tutor: escribe tu nombre completo' : 'Firma escribiendo tu nombre completo';
    fallo(menor && !t ? MENOR + ' Tu solicitud sigue guardada y la farmacia te contactará.' : '');
  });

  if (token) guardar('apolo_tele', token);
  var t0 = token || leer('apolo_tele'), listo = null;
  if (t0) {
    if (vista !== 'datos') return portal(t0, vista);
    document.body.classList.add('en-consulta'); caja.innerHTML = '<p class="ts-cargando">Cargando…</p>';
    api('estado', { t: t0 }).then(function (r) { return r.consulta && r.consulta.datos_pendientes ? completar(t0, r.consulta) : portal(t0, ''); }).catch(function () { portal(t0, ''); });
    return;
  }
  if (D.oferta) caja.querySelector('[name=oferta]').value = D.oferta;
  if (prueba && !navigator.webdriver) caja.insertAdjacentHTML('beforebegin', '<p class="ts-prueba">Modo de prueba: esta visita no cuenta.</p>');
  listo = empezar(window.APOLO_INICIO);
})();
