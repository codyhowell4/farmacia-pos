// Farmacia Apolo — /consulta. The first screen (two buttons) is in the page itself (site/pages/consulta.html).
// «Ver doctor ahora»: anonymous queue on that tap (tele_fila), at most 3 minutes. If a doctor takes them:
// name, phone and one box, then the video call; the rest of the data and consents right after hanging up
// (pasoDespues). Under 18: full data before the call, as in «Ver doctor más tarde». If nobody takes them: name and phone, and the pharmacy calls.
// «Ver doctor más tarde»: name and phone (saved at once), day and time, email, which saves the request; then
// patient data and consents, and the shared patient portal (telesalud.js). Clicks and steps: medida.js (own).
// PRIVACY: nothing typed or chosen here is ever sent to Google or Meta. The
// Meta pixel only reports PageView, Lead (tap on one of the two first buttons) and Contact (contact saved), unless cookies were rejected, and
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
  if (q.get('nueva')) { guardar('apolo_tele', null); guardar('apolo_lead', null); guardar('apolo_fila', null); guardar('apolo_colgo', null); }
  if (q.get('prueba')) guardar('apolo_prueba', q.get('prueba') !== '0' || null); // ?prueba=1: marked as a test everywhere, for this tab
  var prueba = !!leer('apolo_prueba') || navigator.webdriver === true;
  // Campaign attribution stays with us: it goes only into our own lead record.
  // Kept for this tab so a reload does not lose it.
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach(function (k) { if (q.get(k)) origen[k] = q.get(k).slice(0, 80); });
  if (Object.keys(origen).length) guardar('apolo_origen', origen); else origen = leer('apolo_origen') || {};
  if (/^[A-Za-z0-9]{12}[12]$/.test(q.get('r') || '')) guardar('apolo_msj', q.get('r')); // link of a Messenger reminder: using it stops the reminders
  var recordatorio = leer('apolo_msj') || undefined;
  if (P.nuevo) guardar('apolo_motivo', P.motivo || null); // same for the reason
  var privado = !!token || !!leer('apolo_tele');

  var api = T.cliente({ url: C.url, anon: C.anon });
  var D = { config: null, inicio: null, oferta: P.motivo, lead: leer('apolo_lead') || '', datos: {}, dia: '', turno: '', hora: '', ahora: false, nuevoLead: '', pedido: 0, intento: '' };
  if (h.get('baja')) { // from a reminder email: nothing else on this page applies, and nothing is tracked
    document.body.classList.add('en-consulta');
    caja.innerHTML = '<div class="ts-tarjeta"><h2>¿Ya no quieres recordatorios?</h2><p>Dejaremos de escribirte sobre lo que te recomendó tu médico y otras promociones. Tus recetas, recibos y avisos de cobro te seguirán llegando.</p><button class="ts-btn">No quiero más recordatorios</button></div>';
    caja.querySelector('button').addEventListener('click', function () {
      var b = this; b.disabled = true;
      api('baja', { b: h.get('baja') }).then(function () { caja.innerHTML = '<div class="ts-tarjeta" role="status"><h2>Listo</h2><p>Ya no te enviaremos recordatorios.</p></div>'; })
        .catch(function (e) { b.disabled = false; b.insertAdjacentHTML('beforebegin', '<p class="ts-error" role="alert">' + esc(e.message) + '</p>'); });
    });
    return;
  }
  M.iniciar({ campana: origen.utm_campaign, contenido: origen.utm_content, prueba: prueba, enlace: privado });
  if (q.get('r') && recordatorio && !M.rechazo()) api('msj_toque', { r: recordatorio }).catch(function () {});
  document.addEventListener('apolo-cookies', function (e) { if (recordatorio && e.detail === 'rejected') api('msj_toque', { r: recordatorio, olvida: true }).catch(function () {}); });

  // ── Meta pixel ────────────────────────────────────────────
  // PageView goes out from the inline script at the top of the page (PRIMERO in
  // tools/build-site.mjs), which also defines APOLO_META. It is an image with
  // fixed values, not fbevents.js: that script takes its behaviour from Events
  // Manager and would run next to a health form. The CSP blocks it.
  // Runs unless «Rechazar». Do not add parameters: Meta only learns "a visit", "a lead" or "a contact".

  var vivo = null, listo = null;
  function portal(t, v, entrar) {
    if (vivo) vivo.destruir(); dejarFila(); M.parar(); document.body.classList.add('en-consulta'); caja.innerHTML = ''; window.scrollTo(0, 0);
    vivo = T.montar(caja, { url: C.url, anon: C.anon, pk: C.pk, appUrl: C.appUrl, token: t, vista: v, entrar: entrar, colgo: leer('apolo_colgo') === t, alColgar: function (si) { guardar('apolo_colgo', si ? t : null); }, completar: function (c, enviar) { return completar(t, c, enviar); } });
  }

  // ── Steps ─────────────────────────────────────────────────
  var fallo = function (m) { var x = caja.querySelector('.ts-error'); if (x) { x.textContent = m || ''; x.hidden = !m; if (m) x.scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
  var pantalla = function (html, paso) { document.body.classList.add('en-consulta'); caja.innerHTML = html; window.scrollTo(0, 0); var t = caja.querySelector('h2'); if (t) { t.tabIndex = -1; t.focus({ preventScroll: true }); } if (paso) M.paso(paso); };
  var error = '<div class="ts-error" role="alert" hidden></div>';
  var EMERGENCIA = '<p class="ts-nota">Si es una emergencia, llama al 911.</p>';
  if (P.pendiente) caja.querySelectorAll('.ts-btn').forEach(function (b) { b.disabled = false; });
  var primera = caja.innerHTML; // the first screen comes in the page itself
  var ACEPTA = '<p class="ts-nota">Al continuar confirmas que tienes 18 años o más y aceptas el <a href="/aviso-de-privacidad" target="_blank">Aviso de privacidad</a>.</p>';
  var CONTACTO = function () {
    return '<label class="ts-campo"><span>Nombre</span><input name="nombre" autocomplete="name" autocapitalize="words" enterkeyhint="next" required maxlength="120" value="' + esc(D.datos.nombre || '') + '"></label>' +
      '<label class="ts-campo"><span>Celular (10 dígitos)</span><input name="telefono" type="tel" inputmode="numeric" autocomplete="tel-national" required maxlength="20" value="' + esc(D.datos.telefono || '') + '"></label>' +
      '<label class="ts-trampa" aria-hidden="true">Sitio web<input name="sitio_web" tabindex="-1" autocomplete="off"></label>';
  };
  var cual = function (slug) { return ((D.inicio || D.config).ofertas).find(function (o) { return o.slug === slug; }); };
  var selector = function () { return '<label class="ts-motivo"><span>Motivo</span><select name="oferta" required><option value="">Elige uno</option>' + (D.inicio || D.config).ofertas.map(function (o) { return '<option value="' + esc(o.slug) + '"' + (o.slug === D.oferta ? ' selected' : '') + '>' + esc(o.nombre) + '</option>'; }).join('') + '</select></label>'; };

  // 2. Day and time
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

  // ── Queue ─────────────────────────────────────────────────
  // The server keeps the time and decides; the tab says every 5 s that it is still there.
  var ESPERA = 180000, F = {};
  var guardaFila = function () { guardar('apolo_fila', F.id ? { id: F.id, desde: F.desde, nombre: F.nombre, dentro: F.dentro, fin: F.fin } : null); };
  function entrarFila() { dejarFila(); F = { id: nuevoIntento(), desde: Date.now(), nombre: '', enviado: '', fallas: 0 }; guardaFila(); pasoEspera(); latido(); }
  function dejarFila() { clearTimeout(F.reloj); clearInterval(F.tic); if (F.id) { F = {}; guardaFila(); } }
  // Leaving the page, or the queue: take the entry out at once instead of waiting for it to go silent.
  function avisaSalida() { if (!F.id || F.fin) return; try { fetch(C.url + '/functions/v1/telesalud', { method: 'POST', keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ accion: 'fila_salir', fila: F.id }) }).catch(function () {}); } catch (e) { /* it goes silent */ } }
  window.addEventListener('pagehide', avisaSalida);
  window.addEventListener('pageshow', function (e) { if (e.persisted) latido(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') latido(); });
  async function latido() {
    var f = F; if (!f.id || f.fin) return; clearTimeout(f.reloj);
    if (f.ocupado) return; f.ocupado = true;
    try {
      var r = f.dentro ? await api('fila_estado', { fila: f.id }) : await api('fila_entrar', { fila: f.id, r: recordatorio, oferta: D.oferta, campana: origen.utm_campaign, sin_medir: M.rechazo(), prueba: prueba });
      if (f !== F) return; if (!f.dentro) { f.dentro = true; guardaFila(); } f.fallas = 0;
      if (r.estado === 'tomada') { if (!f.medico) { f.medico = r.medico || {}; clearInterval(f.tic); pasoPasar(); } } else if (r.estado !== 'esperando' && r.estado !== 'salio') return pasoSinDoctor(); else f.desde = Date.now() - r.segundos * 1000;
      if (f.nombre && f.nombre !== f.enviado) { await api('fila_nombre', { fila: f.id, nombre: f.nombre }); f.enviado = f.nombre; }
    } catch (e) {
      if (f !== F) return; if (++f.fallas === 3) M.error('api:fila:' + (e.codigo || e.status || 'js')); if (e.codigo === 'FILA') f.dentro = false;
      if (!f.medico && (Date.now() - f.desde >= ESPERA || !f.dentro && f.fallas >= 6)) return pasoSinDoctor(); // no connection: do not keep them waiting for nothing
    } finally { f.ocupado = false; }
    if (f === F && !f.fin) f.reloj = setTimeout(latido, f.fallas ? 2500 : 5000);
  }
  function cuentaFila() {
    var x = caja.querySelector('.ts-cuenta'), s = Math.max(0, Math.ceil((F.desde + ESPERA - Date.now()) / 1000)); if (!x) return;
    x.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); if (!s) latido();
  }
  function pasoEspera() {
    pantalla('<div class="ts-tarjeta ts-fila"><h2>Estás en la fila</h2><p class="ts-cuenta" role="timer" aria-label="Tiempo máximo de espera">3:00</p><p>Si un doctor está disponible, te atiende aquí mismo. No cierres esta página. Si en 3 minutos nadie puede atenderte, te pedimos tus datos para contactarte.</p>' +
      '<form data-paso="nombre" novalidate><label class="ts-campo"><span>¿Cómo te llamas? (opcional)</span><input name="nombre" autocomplete="name" autocapitalize="words" enterkeyhint="done" maxlength="120" value="' + esc(F.nombre || '') + '"></label><button class="ts-btn ts-claro" data-ev="fila_nombre">Guardar nombre</button><p class="ts-ok" role="status" hidden></p></form>' +
      '<button type="button" class="ts-texto" data-agendar data-ev="fila_despues">Mejor ver doctor más tarde</button><button type="button" class="ts-texto" data-salir data-ev="fila_salir">Salir de la fila</button>' + EMERGENCIA + '</div>', 'espera');
    clearInterval(F.tic); F.tic = setInterval(cuentaFila, 1000); cuentaFila();
  }
  function guardaNombre(n) { // optional, for whoever takes them
    n = String(n || '').trim().replace(/\s+/g, ' '); if (n.length < 2 || !F.id || n === F.nombre) return;
    F.nombre = D.datos.nombre = n; guardaFila(); M.logro('nombre'); if (F.dentro) latido();
    var x = caja.querySelector('form[data-paso=nombre] .ts-ok'); if (x) { x.textContent = 'Gracias, ' + n.split(' ')[0] + '. El doctor verá tu nombre.'; x.hidden = false; }
  }
  // A doctor took them: what the call needs, then patient data and consents as always.
  async function pasoPasar() {
    var f = F, m = f.medico || {}; document.title = 'Un doctor te va a atender | Farmacia Apolo';
    if (!D.inicio && !D.config) { try { D.inicio = await (listo || pedir()); } catch (e) { listo = null; if (f !== F) return; return void pantalla('<div class="ts-tarjeta"><h2>Un doctor te va a atender</h2><p>No pudimos cargar la página que sigue. Revisa tu internet.</p><button type="button" class="ts-btn" data-reintentar data-ev="reintentar">Intentar de nuevo</button></div>', 'pasar'); } }
    if (f !== F) return; if (D.oferta && !cual(D.oferta)) D.oferta = '';
    pantalla('<form class="ts-tarjeta" data-paso="pasar" novalidate><h2>Un doctor te va a atender</h2>' + DOCTOR(m) + '<p>Dinos cómo te llamas y entra a tu videollamada.</p>' + CONTACTO() +
      CASILLA() + error + '<button class="ts-btn" data-ev="enviar_pasar">Entrar con el doctor</button><button type="button" class="ts-texto" data-menor data-ev="pasar_menor">El paciente tiene menos de 18 años</button>' + EMERGENCIA + '</form>', 'pasar');
    leerTeleconsulta();
  }
  var DOCTOR = function (m) { return m.nombre ? '<p class="ts-medico"><b>' + esc(m.nombre) + '</b><span>' + esc(m.especialidad || '') + (m.cedula ? '. Cédula ' + esc(m.cedula) : '') + '</span></p>' : ''; };
  // Under 18: everything before the call, with the guardian.
  function pasoMenor() {
    var x = caja.querySelector('form'); if (x) { D.datos.nombre = x.nombre.value; D.datos.telefono = x.telefono.value; }
    pantalla('<form class="ts-tarjeta" data-paso="menor" novalidate><h2>Consulta para menores de 18 años</h2><p>La madre, el padre o tutor debe estar presente. Antes de la videollamada necesitamos estos datos.</p>' + CONTACTO().replace('<span>Nombre</span>', '<span>Nombre del paciente</span>') +
      '<label class="ts-campo"><span>Correo</span><input name="email" type="email" autocomplete="email" required value="' + esc(D.datos.email || '') + '"></label>' + selector() + error + '<button class="ts-btn" data-ev="enviar_menor">Continuar</button><button type="button" class="ts-texto" data-mayor>El paciente tiene 18 años o más</button><p class="ts-nota">Al continuar confirmas que eres mayor de edad y aceptas el <a href="/aviso-de-privacidad" target="_blank">Aviso de privacidad</a>.</p>' + EMERGENCIA + '</form>', 'pasar');
    pedirConfig().catch(function () {});
  }
  // Three minutes and nobody: name and phone, for the pharmacy to call.
  function pasoSinDoctor() {
    clearTimeout(F.reloj); clearInterval(F.tic); F.fin = true; guardaFila();
    pantalla('<form class="ts-tarjeta" data-paso="sindoctor" novalidate><h2>En este momento no hay doctores disponibles.</h2><p>Deja tus datos y te contactamos.</p>' + CONTACTO() + error +
      '<button class="ts-btn" data-ev="enviar_sindoctor">Enviar mis datos</button><button type="button" class="ts-texto" data-agendar data-ev="fila_despues">Mejor ver doctor más tarde</button>' + ACEPTA + EMERGENCIA + '</form>', 'sindoctor');
  }
  function pasoGracias() {
    pantalla('<div class="ts-tarjeta"><h2>Recibimos tus datos</h2><p>' + (D.datos.nombre ? 'Gracias, ' + esc(D.datos.nombre.split(' ')[0]) + '. ' : '') + 'Te vamos a contactar' + (D.datos.telefono ? ' al <b>' + esc(D.datos.telefono) + '</b>' : '') + ' para tu consulta.</p>' +
      (D.datos.telefono ? '<p class="ts-nota">¿No es tu número? <button type="button" class="ts-liga" data-corregir data-ev="corregir_contacto">Corregir</button></p>' : '') + '<p>También puedes elegir el día y la hora.</p><button type="button" class="ts-btn ts-claro" data-agendar data-ev="fila_despues">Ver doctor más tarde</button>' + EMERGENCIA + '</div>', 'gracias');
  }

  // 1. «Ver doctor más tarde»: name and phone, saved at once
  function pasoContacto() {
    pantalla('<form class="ts-tarjeta" data-paso="contacto" novalidate><h2>Ver doctor más tarde</h2><p>Déjanos tu nombre y celular, y elige el día y la hora.</p>' + CONTACTO() + error + '<button class="ts-btn" data-ev="enviar_nombre">Ver horarios</button>' + ACEPTA + EMERGENCIA + '</form>', 'contacto');
  }
  function pasoPrimero() { document.body.classList.remove('en-consulta'); caja.innerHTML = primera; window.scrollTo(0, 0); M.paso('botones'); }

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
  async function completar(t, c, enviar) { // from the private link, after a reload or after hanging up
    var tras = c.rapida && ['aceptada', 'completada'].indexOf(c.estado) >= 0;
    if (tras) { if (vivo) { vivo.destruir(); vivo = null; } D.t = t; D.trasLlamada = { c: c, enviar: enviar || [] }; return pasoDespues(); }
    if (c.rapida) return portal(t, ''); // the box is already ticked: straight to their visit
    if (vivo) { vivo.destruir(); vivo = null; } D.trasLlamada = null; D.pideCorreo = c.pide_correo; D.porConfirmar = c.por_confirmar;
    D.t = t; D.oferta = c.oferta; D.ahora = !c.programada; D.hora = c.programada; D.datos = { nombre: c.contacto, telefono: c.contacto_tel }; D.medico = c.medico; M.seguir(); pasoAceptar();
  }
  // A booked adult, any time before the call: name, phone and one box. The rest is asked after hanging up.
  var GUARDADA = function () { return '<div class="ts-tarjeta ts-aviso"><h2>' + (D.ahora ? 'Recibimos tu solicitud' : D.porConfirmar === false ? 'Tu cita está lista' : 'Ya guardamos tu horario') + '</h2>' + (D.ahora ? '<p>Ya casi entras con el médico.</p>' : '<p class="ts-grande">' + esc(cita(D.hora)) + '</p><p>' + (D.porConfirmar === false ? 'Tu cita ya está confirmada.' : '<b>Estamos asignando a tu médico.</b>' + (D.pideCorreo ? '' : ' Te mandaremos su nombre por correo.')) + ' Podrás entrar desde 10 minutos antes' + (D.pideCorreo ? '.</p>' : ', con el enlace que te enviamos por correo.</p>')) + '</div>'; };
  var CASILLA = function () { return '<div class="ts-doc"><label class="ts-check"><input type="checkbox" name="acepta" required><span>Tengo 18 años o más, acepto la consulta por video y acepto el <a href="/aviso-de-privacidad" target="_blank">Aviso de privacidad</a> y el uso de mis datos de salud para atenderme.</span></label><details data-teleconsulta><summary class="ts-liga">Leer el consentimiento de consulta por video</summary><pre>Cargando…</pre></details></div>'; };
  function leerTeleconsulta() { pedirConfig().then(function (g) { var x = caja.querySelector('[data-teleconsulta] pre'), t = g.consentimientos.find(function (y) { return y.type === 'teleconsulta'; }); if (x && t) x.textContent = t.content; }).catch(function () {}); }
  var yaEsHora = function () { return D.ahora || D.porConfirmar === false && Date.parse(D.hora) - Date.now() < 10 * 60000; };
  function pasoAceptar() {
    document.title = 'Tu cita | Farmacia Apolo';
    pantalla(GUARDADA() + '<form class="ts-tarjeta" data-paso="aceptar" novalidate><h2>Confirma tus datos para entrar</h2>' + (D.medico ? DOCTOR(D.medico) : '') + CONTACTO() + (D.pideCorreo ? '<label class="ts-campo"><span>Correo</span><input name="email" type="email" autocomplete="email" required></label>' : '') + CASILLA() +
      error + '<button class="ts-btn" data-ev="enviar_aceptar">' + (yaEsHora() ? 'Entrar a mi cita' : 'Listo') + '</button><button type="button" class="ts-texto" data-menorcita data-ev="pasar_menor">El paciente tiene menos de 18 años</button>' + (yaEsHora() ? '' : '<button type="button" class="ts-texto" data-despues data-ev="hacerlo_despues">Hacerlo después</button>') + '<p class="ts-nota">Lo demás te lo pedimos al terminar tu consulta.</p>' + EMERGENCIA + '</form>', 'aceptar');
    leerTeleconsulta();
    if (!M.rechazo()) api('datos_vistos', { t: D.t }).catch(function () {});
  }
  // After the call (queue only). Never Daily's own goodbye screen: telesalud.js sends them here.
  async function pasoDespues() {
    var x = D.trasLlamada, c = x.c, volver = c.estado === 'aceptada' ? '<button type="button" class="ts-btn ts-claro" data-volver data-ev="volver_llamada">Volver a la videollamada</button>' : '';
    M.seguir(); document.title = 'Tus datos | Farmacia Apolo';
    if (c.menor) return void pantalla('<div class="ts-tarjeta"><h2>Vamos a llamarte</h2><p>El paciente es menor de 18 años. Para continuar necesitamos hablar con su madre, padre o tutor: la farmacia te va a llamar' + (c.contacto_tel ? ' al <b>' + esc(c.contacto_tel) + '</b>' : '') + '.</p>' + volver + EMERGENCIA + '</div>', 'datos');
    if (!D.config) {
      pantalla('<div class="ts-tarjeta"><h2>' + TRAS + '</h2><p class="ts-cargando">Cargando…</p>' + volver + '</div>');
      try { await pedirConfig(); } catch (e) { if (D.trasLlamada !== x) return; return void pantalla('<div class="ts-tarjeta"><h2>' + TRAS + '</h2><p>No pudimos cargar la página que sigue. Revisa tu internet.</p><button type="button" class="ts-btn" data-reintentar data-ev="reintentar">Intentar de nuevo</button>' + volver + '</div>'); }
      if (D.trasLlamada !== x) return;
    }
    var docs = D.config.consentimientos.filter(function (y) { return y.type !== 'transcripcion'; }), leer1 = function (y) { return '<details><summary class="ts-liga">Leer documento</summary><pre>' + esc(y.content) + '</pre></details>'; }, ya = ['privacidad', 'teleconsulta'];
    pantalla('<form class="ts-tarjeta" data-paso="despues" novalidate><h2>' + TRAS + '</h2>' + (volver ? '<p>¿Se cortó la llamada? Todavía puedes regresar con tu médico.</p>' + volver : '') +
      '<label class="ts-campo"><span>Nombre completo del paciente</span><input name="nombre" required autocomplete="name" maxlength="120" value="' + esc(c.contacto || '') + '"></label>' + (c.pide_correo ? '<label class="ts-campo"><span>Correo</span><input name="email" type="email" autocomplete="email" required></label>' : '') +
      '<div class="ts-dos">' + NACIO() + '</div><label class="ts-campo"><span>¿En qué colonia y ciudad estás?</span><input name="ubicacion" required maxlength="160" autocomplete="off"></label>' +
      x.enviar.map(function (p, i) { return '<fieldset class="ts-doc" data-envio="' + esc(p.id) + '"><legend><b>¿A dónde enviamos tus productos?</b></legend><p>' + esc(p.nombre) + (i ? '' : '. ' + T.ENTREGA_48 + '.') + '</p>' + T.camposDireccion(p, 'e' + i + '_', { nombre: c.contacto, telefono: c.contacto_tel }) + '</fieldset>'; }).join('') +
      '<h3>Documentos</h3>' + docs.filter(function (y) { return ya.indexOf(y.type) < 0; }).map(function (y) { return '<div class="ts-doc"><label class="ts-check"><input type="checkbox" name="c_' + esc(y.type) + '" required><span>' + esc(ETIQ[y.type] || y.title) + '</span></label>' + leer1(y) + '</div>'; }).join('') +
      '<div class="ts-doc"><p>Con tu firma confirmas también lo que aceptaste antes de la llamada:</p>' + docs.filter(function (y) { return ya.indexOf(y.type) >= 0; }).map(function (y) { return '<p><b>' + esc(y.title) + '</b></p>' + leer1(y); }).join('') + '</div>' +
      '<label class="ts-campo"><span>Firma escribiendo tu nombre completo</span><input name="firma" required autocomplete="off"></label>' + error + '<button class="ts-btn" data-ev="enviar_datos">Enviar mis datos</button><p class="ts-nota">Tu firma queda guardada con fecha y hora en tu expediente.</p>' + EMERGENCIA + '</form>', 'datos');
    if (!M.rechazo()) api('datos_vistos', { t: D.t }).catch(function () {});
  }
  var TRAS = 'Para enviarte tu receta y tus productos necesitamos unos datos';
  var NACIO = function () { return '<label class="ts-campo"><span>Fecha de nacimiento</span><input name="nacimiento" type="date" required autocomplete="bday" min="1905-01-01" max="' + new Date().toLocaleDateString('en-CA') + '"></label><label class="ts-campo"><span>Sexo</span><select name="sexo" required><option value="">Elige</option><option value="M">Mujer</option><option value="H">Hombre</option><option value="O">Otro</option></select></label>'; };
  var ETIQ = { privacidad: 'He leído y acepto el aviso de privacidad y el uso de mis datos de salud', general: 'Acepto la atención médica', teleconsulta: 'Acepto la consulta por video', firma_electronica: 'Acepto firmar y recibir documentos electrónicos', transcripcion: 'Opcional: acepto que se guarde en mi expediente un texto de la conversación. El audio no se guarda.' };
  // Under 18: everything before the call, with the guardian.
  function pasoDatos() {
    var menores = (D.config.ofertas.find(function (o) { return o.slug === D.oferta; }) || {}).permite_menores, d = D.datos, extras = D.config.ofertas.filter(function (o) { return o.slug !== D.oferta; });
    pantalla(GUARDADA() +
      '<form class="ts-tarjeta" data-paso="datos" novalidate><h2>Datos del paciente</h2><p>Si el paciente es menor de 18 años, los necesitamos antes de la videollamada, con su madre, padre o tutor presente.</p><label class="ts-campo"><span>Nombre completo del paciente</span><input name="nombre" required autocomplete="name" value="' + esc(d.nombre) + '"></label>' + (D.pideCorreo ? '<label class="ts-campo"><span>Correo</span><input name="email" type="email" autocomplete="email" required value="' + esc(d.email || '') + '"></label>' : '') +
      '<div class="ts-dos">' + NACIO() + '</div>' +
      '<label class="ts-campo"><span>¿En qué colonia y ciudad estás ahora?</span><input name="ubicacion" required maxlength="160" autocomplete="off"></label><label class="ts-campo"><span>¿Qué te gustaría contarle al médico? (opcional)</span><textarea name="motivo" rows="3" maxlength="500"></textarea></label>' +
      '<details class="ts-detalle"><summary data-ev="algo_mas">¿Te interesa algo más? (opcional)</summary><div class="ts-extras">' + extras.map(function (o) { return '<label class="ts-check"><input type="checkbox" name="mas_' + esc(o.slug) + '"><span>' + esc(o.nombre) + '</span></label>'; }).join('') + '</div></details>' +
      (menores ? '<fieldset class="ts-doc" data-tutor hidden disabled><legend><b>Madre, padre o tutor</b></legend><p class="ts-nota">El paciente es menor de edad. Necesitas estar presente toda la consulta y mostrar tu identificación. Si elegiste algo más, solo aplica para mayores de 18 años.</p><label class="ts-campo"><span>Tu nombre completo</span><input name="tutor_nombre" required></label><label class="ts-campo"><span>Parentesco</span><select name="tutor_parentesco" required><option value="">Elige</option><option>Madre</option><option>Padre</option><option>Tutor legal</option></select></label><label class="ts-campo"><span>Últimos 4 caracteres de tu INE o pasaporte</span><input name="tutor_id" required maxlength="4" autocomplete="off"></label><label class="ts-check"><input type="checkbox" name="tutor_presente" required><span>Estaré presente durante toda la consulta</span></label></fieldset>' : '') +
      '<h3>Documentos</h3>' + D.config.consentimientos.sort(function (a, b) { return Object.keys(ETIQ).indexOf(a.type) - Object.keys(ETIQ).indexOf(b.type); }).map(function (c) { return '<div class="ts-doc"><label class="ts-check"><input type="checkbox" name="c_' + esc(c.type) + '"' + (c.type === 'transcripcion' ? '' : ' required') + '><span>' + esc(ETIQ[c.type] || c.title) + '</span></label><details><summary class="ts-liga">Leer documento</summary><pre>' + esc(c.content) + '</pre></details></div>'; }).join('') +
      '<label class="ts-campo"><span data-firma>Firma escribiendo tu nombre completo</span><input name="firma" required autocomplete="off"></label>' + error + '<button class="ts-btn" data-ev="enviar_datos">Guardar mis datos</button><button type="button" class="ts-texto" data-mayorcita>El paciente tiene 18 años o más</button><button type="button" class="ts-texto" data-despues data-ev="hacerlo_despues">Hacerlo después</button><p class="ts-nota">Tu firma queda guardada con fecha y hora en tu expediente.</p>' + EMERGENCIA + '</form>', 'datos');
    if (!M.rechazo()) api('datos_vistos', { t: D.t }).catch(function () {});
  }
  var edad = function (s) { var p = s.split('-').map(Number), n = new Date(), a = n.getFullYear() - p[0]; if (n.getMonth() + 1 < p[1] || (n.getMonth() + 1 === p[1] && n.getDate() < p[2])) a--; return a; };
  var MENOR = 'La consulta por video es para mayores de 18 años. Te esperamos en sucursal.';
  var valida = function (campo, m) { M.error('valida:' + campo); var x = caja.querySelector('[name=' + campo + ']'); if (x) x.focus({ preventScroll: true }); var e = new Error(m); e.visto = true; throw e; };
  function enviado() { if (window.APOLO_META) window.APOLO_META('Contact'); if (window.apoloTrack) window.apoloTrack('generate_lead', { button_location: 'consulta_video' }); }
  var nuevoIntento = function () { return window.crypto && crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, function (c) { return (+c ^ Math.random() * 16 >> +c / 4).toString(16); }); };

  async function guardaContacto(d, ahora) {
    d.nombre = d.nombre.trim().replace(/\s+/g, ' ');
    if (d.nombre.length < 2) valida('nombre', 'Escribe tu nombre');
    if (!/^(52)?1?\d{10}$/.test(d.telefono.replace(/\D/g, ''))) valida('telefono', 'Escribe los 10 dígitos de tu celular');
    d.telefono = d.telefono.replace(/\D/g, '').slice(-10);
    D.datos = { nombre: d.nombre, telefono: d.telefono, email: D.datos.email }; D.nuevoLead = D.nuevoLead || nuevoIntento(); // same number if they tap again: one contact only
    var primeraVez = !D.lead, r = await api('lead', { ahora: ahora, r: recordatorio, fila: ahora && F.id || undefined, intento: D.lead || D.nuevoLead, acepta: true, origen: origen, sin_medir: M.rechazo(), prueba: prueba, nombre: d.nombre, telefono: d.telefono, sitio_web: d.sitio_web });
    D.lead = r.lead; guardar('apolo_lead', r.lead); if (primeraVez && !d.sitio_web) { M.logro('contacto'); enviado(); }
  }
  var ENVIO = {
    nombre: async function (d) { guardaNombre(d.nombre); if (document.activeElement) document.activeElement.blur(); },
    contacto: async function (d) { D.menor = false; await guardaContacto(d, false); pasoHorario(); },
    sindoctor: async function (d) { await guardaContacto(d, true); M.logro('sindoctor'); dejarFila(); guardar('apolo_fila', { listo: true }); pasoGracias(); },
    pasar: async function (d) {
      if (!d.acepta) valida('acepta', 'Marca la casilla para entrar con el doctor');
      await guardaContacto(d, true); D.intento = D.intento || nuevoIntento(); var r;
      try { r = await api('pasar', { intento: D.intento, r: recordatorio, sin_medir: M.rechazo(), lead: D.lead, fila: F.id, oferta: D.oferta || undefined, acepta: true, prueba: prueba }); } catch (e) {
        if (e.codigo === 'CONTACTO') { D.lead = D.nuevoLead = ''; guardar('apolo_lead', null); }
        if (e.codigo === 'FILA') { D.intento = ''; pasoSinDoctor(); return; }
        throw e;
      }
      M.logro('reserva'); D.t = r.t; D.intento = ''; guardar('apolo_tele', r.t); guardar('apolo_lead', null); guardar('apolo_fila', null); guardar('apolo_colgo', null); portal(r.t, '');
    },
    despues: async function (d) {
      var c = {}, x = D.trasLlamada; D.config.consentimientos.forEach(function (y) { c[y.type] = !!d['c_' + y.type]; });
      if (edad(d.nacimiento) >= 18) for (var i = 0; i < x.enviar.length; i++) { // first, so the emails already know where it goes; sending it again changes nothing
        var a = {}; Object.keys(d).forEach(function (k) { if (k.indexOf('e' + i + '_') === 0) a[k.slice(('e' + i + '_').length)] = d[k]; });
        await api('direccion', { t: D.t, pedido: x.enviar[i].id, direccion: a });
      }
      try { await api('iniciar', { t: D.t, nombre: d.nombre, email: d.email ? d.email.trim() : undefined, nacimiento: d.nacimiento, sexo: d.sexo, ubicacion: d.ubicacion, firma: d.firma, consentimientos: c }); } catch (e) { if (e.codigo !== 'MENOR') throw e; x.c.menor = true; return void pasoDespues(); }
      M.logro('datos'); D.trasLlamada = null; portal(D.t, x.enviar.length ? 'pedidos' : x.c.estado === 'aceptada' ? '' : 'recetas');
    },
    menor: async function (d) {
      if (!/^\S+@\S+\.\S+$/.test(d.email.trim())) valida('email', 'Revisa tu correo'); if (!d.oferta) valida('oferta', 'Elige el motivo de tu consulta');
      await guardaContacto(d, true); D.ahora = D.menor = true; D.hora = ''; await ENVIO.correo(d);
    },
    correo: async function (d) {
      D.oferta = d.oferta || ''; D.datos.email = d.email = d.email.trim();
      if (!/^\S+@\S+\.\S+$/.test(d.email)) valida('email', 'Revisa tu correo');
      if (!D.oferta) valida('oferta', 'Elige el motivo de tu consulta');
      D.intento = D.intento || nuevoIntento(); // same number if the answer gets lost and they tap again: one request only
      var r;
      try { r = await api('reservar', { intento: D.intento, r: recordatorio, sin_medir: M.rechazo(), lead: D.lead, fila: D.ahora && F.id || undefined, inicio: D.hora || undefined, ahora: D.ahora, toco_ahora: D.ahora, oferta: D.oferta, prueba: prueba, email: d.email }); } catch (e) {
        if (e.codigo === 'CONTACTO') { D.lead = D.nuevoLead = ''; guardar('apolo_lead', null); pasoContacto(); throw e; }
        if (e.codigo === 'SIN_MEDICO') { D.ahora = false; D.intento = ''; guardar('apolo_fila', { listo: true }); pasoGracias(); return; } // the doctor left meanwhile
        if (e.codigo !== 'HORARIO') throw e;
        M.error('api:reservar:horario_ocupado'); D.intento = ''; D.hora = ''; D.inicio = null; pasoHorario('Ese horario se acaba de ocupar. Elige otro; tus datos siguen aquí.'); return;
      }
      M.logro('reserva'); D.t = r.t; D.intento = ''; guardar('apolo_tele', r.t); guardar('apolo_lead', null); guardar('apolo_fila', null);
      D.porConfirmar = r.estado === 'agendada' ? r.por_confirmar !== false : undefined; D.pideCorreo = false; D.medico = null;
      if (!D.menor) return pasoAceptar();
      try { await pedirConfig(); } catch (e) { return portal(r.t, ''); } // saved anyway: they can finish from their link
      pasoDatos();
    },
    aceptar: async function (d) {
      d.nombre = d.nombre.trim().replace(/\s+/g, ' ');
      if (d.nombre.length < 2) valida('nombre', 'Escribe tu nombre');
      if (!/^(52)?1?\d{10}$/.test(d.telefono.replace(/\D/g, ''))) valida('telefono', 'Escribe los 10 dígitos de tu celular');
      if (D.pideCorreo && !/^\S+@\S+\.\S+$/.test(d.email.trim())) valida('email', 'Revisa tu correo');
      if (!d.acepta) valida('acepta', 'Marca la casilla para continuar');
      await api('aceptar_cita', { t: D.t, nombre: d.nombre, telefono: d.telefono, email: D.pideCorreo ? d.email.trim() : undefined, acepta: true });
      if (yaEsHora()) await api('ver_medico', { t: D.t }).catch(function () {}); portal(D.t, '');
    },
    datos: async function (d) {
      var c = {}; D.config.consentimientos.forEach(function (x) { c[x.type] = !!d['c_' + x.type]; });
      try {
        await api('iniciar', { t: D.t, adicionales: D.config.ofertas.map(function (o) { return o.slug; }).filter(function (x) { return d['mas_' + x]; }), nombre: d.nombre, email: d.email, nacimiento: d.nacimiento, sexo: d.sexo, ubicacion: d.ubicacion, motivo: d.motivo, firma: d.firma, consentimientos: c, tutor: d.tutor_nombre ? { nombre: d.tutor_nombre, parentesco: d.tutor_parentesco, identificacion: d.tutor_id, presente: !!d.tutor_presente } : undefined });
      } catch (e) { if (e.codigo === 'EDAD') e.message += ' Tu solicitud sigue guardada y la farmacia te contactará.'; throw e; }
      M.logro('datos'); if (D.ahora) await api('ver_medico', { t: D.t }).catch(function () {}); portal(D.t, '');
    },
  };
  document.addEventListener('submit', async function (e) {
    var f = e.target.closest && e.target.closest('form[data-paso]'); if (!f) return;
    e.preventDefault(); fallo(''); M.intento(f.dataset.paso);
    var falta = f.querySelector(':invalid:not(fieldset)');
    if (falta && (f.dataset.paso === 'datos' || f.dataset.paso === 'despues')) { M.error('valida:' + falta.name); fallo(falta.type === 'checkbox' ? 'Acepta los documentos para continuar' : 'Completa los campos que faltan'); falta.focus(); return; }
    var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
    var b = f.querySelector('.ts-btn:not([type=button])'), t = b.textContent; b.disabled = true; b.textContent = 'Un momento…';
    try { await ENVIO[f.dataset.paso](d); } catch (x) { if (!x.visto) M.error('api:' + f.dataset.paso + ':' + (x.codigo || x.status || 'js')); fallo(x.message); } finally { if (b.isConnected) { b.disabled = false; b.textContent = t; } }
  });
  document.addEventListener('click', async function (e) {
    var x = function (s) { return e.target.closest(s); }, b;
    if ((b = x('[data-cuando]'))) { if (!P.listo) return; if (b.dataset.cuando === 'ahora') return entrarFila(); return D.lead ? pasoHorario() : pasoContacto(); }
    if (x('[data-salir]')) { avisaSalida(); dejarFila(); return pasoPrimero(); }
    if ((b = x('[data-dia]'))) { D.dia = b.dataset.dia; D.turno = ''; return pintaHoras(); }
    if ((b = x('[data-turno]'))) { D.turno = b.dataset.turno; return pintaHoras(); }
    if ((b = x('[data-hora]'))) { D.hora = b.dataset.hora; D.ahora = false; D.intento = ''; return pasoCorreo(); }
    if (x('[data-cambiar]')) { var f = caja.querySelector('form'); D.datos.email = f.email.value; D.oferta = f.oferta.value; return pasoHorario(); }
    if (x('[data-corregir]')) return leer('apolo_fila') ? pasoSinDoctor() : pasoContacto();
    if (x('[data-agendar]')) { avisaSalida(); dejarFila(); guardar('apolo_fila', null); return D.lead ? pasoHorario() : pasoContacto(); }
    if (x('[data-despues]')) return portal(D.t, '');
    if ((b = x('[data-volver]'))) { // only if the doctor is still there: otherwise what they typed stays
      b.disabled = true; var sigue = true; try { sigue = (await api('estado', { t: D.t })).consulta.estado === 'aceptada'; } catch (z) { /* the call screen will say it */ }
      if (!sigue) { b.insertAdjacentHTML('afterend', '<p role="status"><b>Tu médico ya terminó la consulta.</b> Solo faltan tus datos.</p>'); b.remove(); D.trasLlamada.c.estado = 'completada'; return; }
      guardar('apolo_colgo', null); D.trasLlamada = null; return portal(D.t, '', true);
    }
    if (x('[data-menor]')) return pasoMenor();
    if (x('[data-mayor]')) { D.menor = false; return pasoPasar(); }
    if (x('[data-menorcita]')) { var g = caja.querySelector('form'); D.datos.nombre = g.nombre.value; if (g.email) D.datos.email = g.email.value; try { await pedirConfig(); } catch (z) { return fallo(z.message); } return pasoDatos(); }
    if (x('[data-mayorcita]')) return pasoAceptar();
    if (x('[data-reintentar]')) return D.trasLlamada ? pasoDespues() : F.medico ? pasoPasar() : pasoHorario();
    if (x('[data-ahora]')) { D.ahora = true; D.hora = ''; D.intento = ''; return pasoCorreo(); }
    if ((b = x('[data-motivo]'))) { D.oferta = b.dataset.motivo; guardar('apolo_motivo', D.oferta); P.titulo(D.oferta); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  });
  document.addEventListener('change', function (e) {
    if (e.target.name === 'oferta') { D.oferta = e.target.value; return; }
    if (e.target.name === 'nombre' && e.target.closest('form[data-paso=nombre]')) return guardaNombre(e.target.value); // typed and moved on without the button
    if (e.target.name !== 'nacimiento' || !e.target.value) return;
    var t = caja.querySelector('[data-tutor]'), menor = edad(e.target.value) < 18;
    if (t) { t.hidden = !menor; t.disabled = !menor; }
    var fi = caja.querySelector('[data-firma]'); if (fi) fi.textContent = menor && t ? 'Firma del tutor: escribe tu nombre completo' : 'Firma escribiendo tu nombre completo';
    fallo(menor && !t ? MENOR + ' Tu solicitud sigue guardada y la farmacia te contactará.' : '');
  });

  if (token) guardar('apolo_tele', token);
  var t0 = token || leer('apolo_tele');
  if (t0) {
    if (vista !== 'datos') return portal(t0, vista);
    document.body.classList.add('en-consulta'); caja.innerHTML = '<p class="ts-cargando">Cargando…</p>';
    api('estado', { t: t0 }).then(function (r) { return r.consulta && r.consulta.datos_pendientes ? completar(t0, r.consulta, r.por_enviar) : portal(t0, ''); }).catch(function () { portal(t0, ''); });
    return;
  }
  if (prueba && !navigator.webdriver) caja.insertAdjacentHTML('beforebegin', '<p class="ts-prueba">Modo de prueba: esta visita no cuenta.</p>');
  listo = pedir(); listo.catch(function () {}); // shown, if it fails, when they get to the times
  var fl = leer('apolo_fila'); // reload: back to where they were
  P.listo = true;
  if (fl && fl.id && Date.now() - fl.desde < 1800000) {
    F = { id: fl.id, desde: fl.desde, nombre: fl.nombre || '', enviado: '', fallas: 0, dentro: fl.dentro }; D.datos.nombre = F.nombre;
    if (fl.fin) return void pasoSinDoctor(); pasoEspera(); return void latido();
  }
  if (D.lead) return void (fl && fl.listo ? pasoGracias() : pasoHorario());
  M.paso('botones');
  if (P.pendiente) caja.querySelector('[data-cuando=' + (P.cuando || 'despues') + ']').click(); // tapped before this script arrived
})();
