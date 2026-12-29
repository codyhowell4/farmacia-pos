// Farmacia Apolo — /consulta: name and phone (saved at once, so the pharmacy can
// call), then day and time, then email, which saves the request; then patient data
// and consents, and the shared patient portal (telesalud.js). The first screen is
// in the page itself (site/pages/consulta.html). Clicks and steps: medida.js (own).
// PRIVACY: nothing typed or chosen here is ever sent to Google or Meta. The
// Meta pixel only reports PageView and Lead, unless cookies were rejected, and
// never on a private link. Meta's script (fbevents.js) is NOT loaded.
(function () {
  'use strict';
  var C = window.APOLO_TELE, T = window.ApoloTele, M = window.ApoloMide, esc = T.esc, caja = document.getElementById('telesalud');
  var q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
  var token = h.get('t') || '', vista = h.get('v') || '', origen = {};
  var P = window.APOLO_PRIMERA; // reason from the ad, worked out in the page
  // The address keeps no parameters (campaign, reason, click ids, private
  // token): history, analytics and Meta must never see them.
  if (location.search || location.hash) history.replaceState(null, '', location.pathname);
  var leer = function (k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch (e) { return null; } };
  var guardar = function (k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } };
  if (q.get('nueva')) { guardar('apolo_tele', null); guardar('apolo_lead', null); guardar('apolo_fila', null); }
  if (q.get('prueba')) guardar('apolo_prueba', q.get('prueba') !== '0' || null); // ?prueba=1: marked as a test everywhere, for this tab
  var prueba = !!leer('apolo_prueba') || navigator.webdriver === true;
  // Campaign attribution stays with us: it goes only into our own lead record.
  // Kept for this tab so a reload does not lose it.
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach(function (k) { if (q.get(k)) origen[k] = q.get(k).slice(0, 80); });
  if (Object.keys(origen).length) guardar('apolo_origen', origen); else origen = leer('apolo_origen') || {};
  if (P.nuevo) guardar('apolo_motivo', P.motivo || null); // same for the reason
  var privado = !!token || !!leer('apolo_tele');

  var api = T.cliente({ url: C.url, anon: C.anon });
  var D = { config: null, inicio: null, oferta: P.motivo, lead: leer('apolo_lead') || '', datos: {}, dia: '', turno: '', hora: '', ahora: false, nuevoLead: '', pedido: 0, intento: '' };
  M.iniciar({ campana: origen.utm_campaign, contenido: origen.utm_content, prueba: prueba, enlace: privado });

  // ── Meta pixel ────────────────────────────────────────────
  // PageView goes out from the inline script at the top of the page (PRIMERO in
  // tools/build-site.mjs), which also defines APOLO_META. It is an image with
  // fixed values, not fbevents.js: that script takes its behaviour from Events
  // Manager and would run next to a health form. The CSP blocks it.
  // Runs unless «Rechazar». Do not add parameters: Meta only learns "a visit" or "a contact".

  var vivo = null, listo = null;
  function portal(t, v) {
    M.parar(); document.body.classList.add('en-consulta'); caja.innerHTML = ''; window.scrollTo(0, 0);
    vivo = T.montar(caja, { url: C.url, anon: C.anon, pk: C.pk, appUrl: C.appUrl, token: t, vista: v, completar: function (c) { return completar(t, c); } });
  }

  // ── Steps ─────────────────────────────────────────────────
  var fallo = function (m) { var x = caja.querySelector('.ts-error'); if (x) { x.textContent = m || ''; x.hidden = !m; if (m) x.scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
  var pantalla = function (html, paso) { document.body.classList.add('en-consulta'); caja.innerHTML = html; window.scrollTo(0, 0); var t = caja.querySelector('h2'); if (t) { t.tabIndex = -1; t.focus({ preventScroll: true }); } if (paso) M.paso(paso); };
  var error = '<div class="ts-error" role="alert" hidden></div>';
  var EMERGENCIA = '<p class="ts-nota">Si es una emergencia, llama al 911.</p>';
  if (P.pendiente) caja.querySelectorAll('.ts-btn').forEach(function (b) { b.disabled = false; });
  var primera = caja.innerHTML; // the first screen comes in the page itself
  var cual = function (slug) { return ((D.inicio || D.config).ofertas).find(function (o) { return o.slug === slug; }); };
  var selector = function () { return '<label class="ts-motivo"><span>Motivo</span><select name="oferta" required><option value="">Elige uno</option>' + D.inicio.ofertas.map(function (o) { return '<option value="' + esc(o.slug) + '"' + (o.slug === D.oferta ? ' selected' : '') + '>' + esc(o.nombre) + '</option>'; }).join('') + '</select></label>'; };

  // 2. Day and time (1, the contact, is in the page)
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
  var HORARIOS = '<div class="ts-horarios"><p class="ts-cargando">Buscando horarios…</p></div>';
  async function pasoHorario(aviso) {
    var t0 = performance.now(), n = (D.datos.nombre || '').split(' ')[0];
    pantalla('<div class="ts-tarjeta ts-reserva"><p class="ts-ok" role="status">' + (n ? 'Gracias, ' + esc(n) + '. ' : '') + 'Ya tenemos tus datos.</p><h2>Elige día y hora</h2>' + HORARIOS + '<p class="ts-nota">Si ningún horario te queda, no te preocupes: te llamamos para encontrar uno.</p>' + (D.datos.telefono ? '<p class="ts-nota">Tu celular: <b>' + esc(D.datos.telefono) + '</b> <button type="button" class="ts-liga" data-corregir data-ev="corregir_contacto">Corregir</button></p>' : '') + EMERGENCIA + '</div>');
    var c = caja.querySelector('.ts-horarios'); if (Date.now() - D.pedido > 300000) listo = null;
    if (!D.inicio || Date.now() - D.pedido > 300000) {
      try { D.inicio = await (listo || pedir()); } catch (e) {
        if (!c.isConnected) return; M.paso('horario'); M.error('api:inicio:' + (e && (e.codigo || e.status) || 'red'));
        c.innerHTML = '<p>No pudimos cargar los horarios. Tus datos ya quedaron guardados: te llamamos para agendar, o inténtalo de nuevo.</p><button type="button" class="ts-btn" data-reintentar data-ev="reintentar">Intentar de nuevo</button>'; return;
      } finally { listo = null; }
      if (!c.isConnected) return;
    }
    if (D.oferta && !cual(D.oferta)) D.oferta = '';
    if (!D.inicio.activo || !D.inicio.horarios.length && D.inicio.con_cita) return sinHorarios();
    if (D.inicio.medico_en_linea) c.insertAdjacentHTML('afterend', '<button type="button" class="ts-btn ts-claro" data-ahora data-ev="ver_medico_ahora">Ver a un médico ahora</button>'); // only with a doctor connected
    pintaHoras(aviso); M.carga('horarios', t0); M.paso('horario'); // how long they waited after sending the contact
  }
  function sinHorarios() {
    pantalla('<div class="ts-tarjeta"><h2>Recibimos tus datos</h2><p>En este momento no hay horarios abiertos. Te llamamos para agendar tu consulta.</p>' + EMERGENCIA + '<a class="ts-btn ts-claro" href="/sitio/consulta-en-sucursal">Ver consulta en sucursal</a></div>');
  }
  // Asked for as soon as the page opens; tries again on its own. What the visitor sees decides if it is an error.
  function pedir() {
    D.pedido = Date.now(); var ya = window.APOLO_INICIO; window.APOLO_INICIO = null;
    return (async function () {
      for (var i = 0; ; i++) {
        try { return await (ya && i === 0 ? ya : api('inicio')); } catch (e) { if (i >= 2) throw e; await new Promise(function (z) { setTimeout(z, 700 * (i + 1)); }); }
      }
    })();
  }

  // Asked for a consultation now and no doctor is connected: say it at once. No waiting room and no health questions, the pharmacy calls them.
  function pasoFila() {
    pantalla('<div class="ts-tarjeta"><h2>Ahora no hay un médico conectado</h2><p>' + (D.datos.nombre ? 'Gracias, ' + esc(D.datos.nombre.split(' ')[0]) + '. ' : '') + 'Ya guardamos tu número y te vamos a llamar' + (D.datos.telefono ? ' al <b>' + esc(D.datos.telefono) + '</b>' : '') + ' para tu consulta.</p>' +
      (D.datos.telefono ? '<p class="ts-nota">¿No es tu número? <button type="button" class="ts-liga" data-corregir data-ev="corregir_contacto">Corregir</button></p>' : '') + '<p>También puedes elegir el día y la hora.</p><button type="button" class="ts-btn ts-claro" data-agendar data-ev="fila_agendar">Agendar para después</button>' + EMERGENCIA + '</div>', 'fila');
  }

  // 1 again, to correct the name or phone
  function pasoContacto() {
    document.body.classList.remove('en-consulta'); caja.innerHTML = primera; window.scrollTo(0, 0); var f = caja.querySelector('form');
    f.nombre.value = D.datos.nombre || ''; f.telefono.value = D.datos.telefono || ''; f.nombre.focus({ preventScroll: true }); M.paso('contacto');
  }

  // 3. Email. Sending it saves the request with the time.
  var cita = function (h) { var d = T.dia(h); return d.charAt(0).toUpperCase() + d.slice(1) + ', ' + T.hora(h); };
  function pasoCorreo() {
    pantalla('<form class="ts-tarjeta" data-paso="correo" novalidate><h2>Falta tu correo</h2>' +
      '<div class="ts-cita-elegida"><div><b>' + (D.ahora ? 'Consulta lo antes posible' : esc(cita(D.hora))) + '</b></div><button type="button" class="ts-texto" data-cambiar data-ev="cambiar_horario">Cambiar</button></div>' +
      '<label class="ts-campo"><span>Correo</span><input name="email" type="email" autocomplete="email" required value="' + esc(D.datos.email) + '"></label>' + selector() +
      error + '<button class="ts-btn" data-ev="enviar_contacto">' + (D.ahora ? 'Continuar' : 'Pedir mi cita') + '</button><p class="ts-nota">Te mandamos ahí el enlace para entrar a tu consulta.</p></form>', 'correo');
    pedirConfig().catch(function () {}); // the next step's documents, meanwhile
  }

  // 4. Patient data and consents, on a request that is already saved.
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
    if (!M.rechazo()) api('datos_vistos', { t: D.t }).catch(function () {});
  }
  var edad = function (s) { var p = s.split('-').map(Number), n = new Date(), a = n.getFullYear() - p[0]; if (n.getMonth() + 1 < p[1] || (n.getMonth() + 1 === p[1] && n.getDate() < p[2])) a--; return a; };
  var MENOR = 'La consulta por video es para mayores de 18 años. Te esperamos en sucursal.';
  var valida = function (campo, m) { M.error('valida:' + campo); var x = caja.querySelector('[name=' + campo + ']'); if (x) x.focus({ preventScroll: true }); var e = new Error(m); e.visto = true; throw e; };
  function enviado() { if (window.APOLO_META) window.APOLO_META('Lead'); if (window.apoloTrack) window.apoloTrack('generate_lead', { button_location: 'consulta_video' }); }
  var nuevoIntento = function () { return window.crypto && crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, function (c) { return (+c ^ Math.random() * 16 >> +c / 4).toString(16); }); };

  var ENVIO = {
    contacto: async function (d) {
      d.nombre = d.nombre.trim().replace(/\s+/g, ' ');
      if (d.nombre.length < 2) valida('nombre', 'Escribe tu nombre');
      if (!/^(52)?1?\d{10}$/.test(d.telefono.replace(/\D/g, ''))) valida('telefono', 'Escribe los 10 dígitos de tu celular');
      d.telefono = d.telefono.replace(/\D/g, '').slice(-10);
      D.datos = { nombre: d.nombre, telefono: d.telefono, email: D.datos.email }; D.nuevoLead = D.nuevoLead || nuevoIntento(); // same number if they tap again: one contact only
      var ya = P.cuando === 'ahora', primeraVez = !D.lead, r = await api('lead', { ahora: ya, intento: D.lead || D.nuevoLead, acepta: true, origen: origen, sin_medir: M.rechazo(), prueba: prueba, nombre: d.nombre, telefono: d.telefono, sitio_web: d.sitio_web });
      D.lead = r.lead; guardar('apolo_lead', r.lead); if (primeraVez && !d.sitio_web) { M.logro('contacto'); enviado(); }
      guardar('apolo_fila', ya && r.fila || null);
      if (!ya || d.sitio_web) return void pasoHorario();
      if (r.fila) return pasoFila();
      try { D.inicio = D.inicio || await listo; } catch (e) { return void pasoHorario(); }
      D.ahora = true; D.hora = ''; D.intento = ''; pasoCorreo(); // a doctor is connected: on to the waiting room
    },
    correo: async function (d) {
      D.oferta = d.oferta || ''; D.datos.email = d.email = d.email.trim();
      if (!/^\S+@\S+\.\S+$/.test(d.email)) valida('email', 'Revisa tu correo');
      if (!D.oferta) valida('oferta', 'Elige el motivo de tu consulta');
      D.intento = D.intento || nuevoIntento(); // same number if the answer gets lost and they tap again: one request only
      var r;
      try { r = await api('reservar', { intento: D.intento, lead: D.lead, inicio: D.hora || undefined, ahora: D.ahora, toco_ahora: D.ahora, oferta: D.oferta, prueba: prueba, email: d.email }); } catch (e) {
        if (e.codigo === 'CONTACTO') { D.lead = D.nuevoLead = ''; guardar('apolo_lead', null); pasoContacto(); throw e; }
        if (e.codigo === 'SIN_MEDICO') { D.ahora = false; D.intento = ''; guardar('apolo_fila', true); pasoFila(); return; } // the doctor left meanwhile
        if (e.codigo !== 'HORARIO') throw e;
        M.error('api:reservar:horario_ocupado'); D.intento = ''; D.hora = ''; D.inicio = null; pasoHorario('Ese horario se acaba de ocupar. Elige otro; tus datos siguen aquí.'); return;
      }
      M.logro('reserva'); D.t = r.t; D.intento = ''; guardar('apolo_tele', r.t); guardar('apolo_lead', null); guardar('apolo_fila', null);
      try { await pedirConfig(); } catch (e) { return portal(r.t, ''); } // saved anyway: they can finish from their link
      pasoDatos();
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
    e.preventDefault(); fallo(''); M.intento(f.dataset.paso);
    var falta = f.querySelector(':invalid:not(fieldset)');
    if (falta && f.dataset.paso === 'datos') { M.error('valida:' + falta.name); fallo(falta.type === 'checkbox' ? 'Acepta los documentos para continuar' : 'Completa los campos que faltan'); falta.focus(); return; }
    var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
    var bs = f.querySelectorAll('.ts-btn'), b = f.querySelector('[data-cuando=' + (P.cuando || 'ninguno') + ']') || bs[0], t = b.textContent; bs.forEach(function (y) { y.disabled = true; }); b.textContent = 'Un momento…';
    try { await ENVIO[f.dataset.paso](d); } catch (x) { if (!x.visto) M.error('api:' + f.dataset.paso + ':' + (x.codigo || x.status || 'js')); fallo(x.message); } finally { if (b.isConnected) { bs.forEach(function (y) { y.disabled = false; }); b.textContent = t; } }
  });
  document.addEventListener('click', async function (e) {
    var x = function (s) { return e.target.closest(s); }, b;
    if ((b = x('[data-dia]'))) { D.dia = b.dataset.dia; D.turno = ''; return pintaHoras(); }
    if ((b = x('[data-turno]'))) { D.turno = b.dataset.turno; return pintaHoras(); }
    if ((b = x('[data-hora]'))) { D.hora = b.dataset.hora; D.ahora = false; D.intento = ''; return pasoCorreo(); }
    if (x('[data-cambiar]')) { var f = caja.querySelector('form'); D.datos.email = f.email.value; D.oferta = f.oferta.value; return pasoHorario(); }
    if (x('[data-corregir]')) return pasoContacto();
    if (x('[data-agendar]')) { guardar('apolo_fila', null); return pasoHorario(); }
    if (x('[data-despues]')) return portal(D.t, '');
    if (x('[data-reintentar]')) return pasoHorario();
    if (x('[data-ahora]')) { D.ahora = true; D.hora = ''; D.intento = ''; return pasoCorreo(); }
    if ((b = x('[data-motivo]'))) { D.oferta = b.dataset.motivo; guardar('apolo_motivo', D.oferta); P.titulo(D.oferta); window.scrollTo({ top: 0, behavior: 'smooth' }); var i = caja.querySelector('[name=nombre]'); if (i) i.focus({ preventScroll: true }); }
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
  var t0 = token || leer('apolo_tele');
  if (t0) {
    if (vista !== 'datos') return portal(t0, vista);
    document.body.classList.add('en-consulta'); caja.innerHTML = '<p class="ts-cargando">Cargando…</p>';
    api('estado', { t: t0 }).then(function (r) { return r.consulta && r.consulta.datos_pendientes ? completar(t0, r.consulta) : portal(t0, ''); }).catch(function () { portal(t0, ''); });
    return;
  }
  if (prueba && !navigator.webdriver) caja.insertAdjacentHTML('beforebegin', '<p class="ts-prueba">Modo de prueba: esta visita no cuenta.</p>');
  listo = pedir(); listo.catch(function () {}); // shown, if it fails, when they get to the times
  if (D.lead) return void (leer('apolo_fila') ? pasoFila() : pasoHorario()); // reload after leaving the contact
  M.paso('contacto'); P.listo = true;
  caja.querySelectorAll('input').forEach(function (i) { if (i.value) i.dispatchEvent(new Event('input', { bubbles: true })); }); // typed before this script arrived
  if (P.pendiente) caja.querySelector('[data-cuando=' + (P.cuando || 'despues') + ']').click(); // tapped before this script arrived
})();
