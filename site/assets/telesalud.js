// Farmacia Apolo — patient side of telesalud: choose now/later, waiting room,
// video, recommendation + card payment, recetas, orders, plan, videos, chat.
// Shared by /consulta (private link token) and the customer app (session).
// Everything goes through the `telesalud` edge function; no table access.
(function () {
  'use strict';
  var TZ = 'America/Mexico_City';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var pesos = function (n) { return '$' + Number(n || 0).toLocaleString('es-MX', { maximumFractionDigits: 2 }); };
  var dia = function (iso, o) { return new Date(iso).toLocaleDateString('es-MX', Object.assign({ timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }, o || {})); };
  var hora = function (iso) { return new Date(iso).toLocaleTimeString('es-MX', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }); };
  // date columns (YYYY-MM-DD) are read at noon so they never shift a day
  var fecha = function (s) { return s ? new Date(String(s).slice(0, 10) + 'T12:00:00').toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' }) : ''; };
  var linkSeguro = function (u) { return /^https:\/\//i.test(u || '') ? u : ''; };

  function cliente(o) {
    return async function (accion, datos) {
      var jwt = o.jwt ? await o.jwt() : null;
      var r, d;
      try {
        r = await fetch(o.url + '/functions/v1/telesalud', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: o.anon, Authorization: 'Bearer ' + (jwt || o.anon) }, body: JSON.stringify(Object.assign({ accion: accion }, o.token ? { t: o.token } : {}, datos || {})) });
        d = await r.json();
      } catch (e) { var x = new Error('No hay conexión. Revisa tu internet e intenta de nuevo.'); x.codigo = 'RED'; throw x; }
      if (!r.ok) { var f = new Error(d && d.error || 'Algo salió mal. Intenta de nuevo.'); f.codigo = d && d.codigo; f.status = r.status; throw f; }
      return d;
    };
  }

  var stripeListo = null;
  function cargarStripe(pk) {
    stripeListo = stripeListo || new Promise(function (ok, mal) {
      if (window.Stripe) return ok(window.Stripe(pk));
      var s = document.createElement('script'); s.src = 'https://js.stripe.com/v3/';
      s.onload = function () { ok(window.Stripe(pk)); };
      s.onerror = function () { stripeListo = null; mal(new Error('No se pudo abrir el pago seguro. Revisa tu internet.')); };
      document.head.appendChild(s);
    });
    return stripeListo;
  }
  var audio = null;
  function aviso() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      [[660, 0], [880, 0.25], [1100, 0.5]].forEach(function (n) {
        var o = audio.createOscillator(), g = audio.createGain(), i = audio.currentTime + n[1];
        o.frequency.value = n[0]; o.connect(g); g.connect(audio.destination);
        g.gain.setValueAtTime(0.0001, i); g.gain.exponentialRampToValueAtTime(0.3, i + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, i + 0.23); o.start(i); o.stop(i + 0.25);
      });
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    } catch (e) { /* sound is optional */ }
  }

  var ENTREGA = { por_empacar: ['Preparando tu pedido', 1], empacado: ['Empacado', 2], en_camino: ['En camino', 3], entregado: ['Entregado', 4], en_sucursal: ['Te esperamos en sucursal', 1] };
  var REGIMENES = [['605', 'Sueldos y salarios'], ['612', 'Personas físicas con actividad empresarial'], ['626', 'Régimen simplificado de confianza'], ['616', 'Sin obligaciones fiscales'], ['606', 'Arrendamiento'], ['601', 'General de ley personas morales'], ['603', 'Personas morales sin fines de lucro']];
  var USOS = [['D01', 'Honorarios médicos y gastos hospitalarios'], ['G03', 'Gastos en general'], ['S01', 'Sin efectos fiscales']];
  var opciones = function (l) { return l.map(function (x) { return '<option value="' + x[0] + '">' + x[0] + ' ' + esc(x[1]) + '</option>'; }).join(''); };
  var campo = function (n, t, v, extra) { return '<label class="ts-campo"><span>' + t + '</span><input name="' + n + '" value="' + esc(v || '') + '" ' + (extra || '') + '></label>'; };

  // The call runs in Daily's own frame. Its library (served by us, only when a call opens) tells when the patient
  // hangs up; without it Daily's goodbye screen would stay there. If it cannot load, a plain frame and our own button.
  var DAILY = (document.currentScript && document.currentScript.src || '/sitio/').replace(/\/[^\/]*$/, '/') + 'daily.js?v=0.96.0', dailyListo = null;
  function cargarDaily() {
    dailyListo = dailyListo || new Promise(function (ok, mal) {
      if (window.DailyIframe) return ok(window.DailyIframe);
      var s = document.createElement('script'), no = function () { dailyListo = null; mal(new Error('daily')); }, r = setTimeout(no, 8000); s.src = DAILY; s.onerror = no;
      s.onload = function () { clearTimeout(r); if (window.DailyIframe) ok(window.DailyIframe); else no(); }; document.head.appendChild(s);
    });
    return dailyListo;
  }
  var ENTREGA_48 = 'Tus productos llegan en las próximas 48 horas, normalmente antes';
  // pre: prefix of the field names, for a form that carries more than one thing
  var DONDE = 'Entregamos en la Ciudad de México, Naucalpan, Tlalnepantla, Atizapán y Huixquilucan.';
  function camposDireccion(p, pre, de) {
    var d = p.direccion || { recibe: de && de.nombre, telefono: de && de.telefono }, c = function (n, t, v, x) { return campo(pre + n, t, v, x); };
    return c('recibe', 'Nombre de quien recibe', d.recibe, 'required autocomplete="name"') + c('telefono', 'Celular', d.telefono, 'required inputmode="numeric" autocomplete="tel-national"') + c('calle', 'Calle', d.calle, 'required autocomplete="address-line1"') + '<div class="ts-dos">' + c('numero', 'Número', d.numero, 'required') + c('interior', 'Interior (opcional)', d.interior) + '</div>' + c('colonia', 'Colonia', d.colonia, 'required') + '<div class="ts-dos">' + c('alcaldia', 'Alcaldía o municipio', d.alcaldia, 'required') + c('cp', 'Código postal', d.cp || p.cp, 'required inputmode="numeric" maxlength="5"') + '</div>' + c('referencias', 'Referencias (opcional)', d.referencias) + '<p class="ts-nota">' + DONDE + '</p>';
  }

  // o: { url, anon, pk, token | jwt, vista, enApp, entrar, colgo, alColgar, completar }
  function montar(el, o) {
    var api = cliente(o), vivo = true, reloj = null, tic = null, desfase = 0;
    var S = { e: null, p: null, pantalla: '', vista: o.vista || '', pago: {}, carrito: {}, enLlamada: false, tip: 0, hilo: null, abierto: {}, colgo: !!o.colgo };
    var marco = null; // Daily's call object while the call is on screen
    el.classList.add('ts'); el.setAttribute('data-track-skip', '');
    el.innerHTML = '<div class="ts-error" role="alert" hidden></div><div class="ts-cuerpo"><p class="ts-cargando">Cargando…</p></div><div class="ts-hoja" hidden></div>';
    var cuerpo = el.querySelector('.ts-cuerpo'), hoja = el.querySelector('.ts-hoja'), cajaError = el.querySelector('.ts-error');
    var error = function (m) { cajaError.hidden = !m; cajaError.textContent = m || ''; if (m && !hoja.hidden) { mensaje(m); return; } if (m) cajaError.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
    var pinta = function (clave, html) { if (S.pantalla === clave) return false; S.pantalla = clave; cuerpo.innerHTML = html; return true; };
    var repetir = function (ms) { clearTimeout(reloj); if (vivo) reloj = setTimeout(ciclo, ms); };

    async function ciclo() {
      if (!vivo) return;
      try {
        S.e = await api('estado'); if (!vivo) return; desfase = Date.parse(S.e.ahora || new Date()) - Date.now();
        if (cajaError.dataset.red) { delete cajaError.dataset.red; error(''); }
        dibujar();
      } catch (e) {
        if (e.status === 401) { cuerpo.innerHTML = '<div class="ts-tarjeta"><h2>Este enlace no es válido</h2><p>' + esc(e.message) + '</p></div>'; return; }
        cajaError.dataset.red = '1'; error(e.message);
      }
      var c = S.e && S.e.consulta, est = c && c.estado;
      if (est === 'espera' || est === 'aceptada') repetir(3000);
      else if (est === 'agendada' && !S.vista) repetir(15000);
      else if (S.enLlamada) repetir(3000);
      else if (S.vista === 'mensajes') repetir(8000);
      else if (S.vista) repetir(S.recien ? 6000 : 20000);
    }

    var pagando = function () { return Object.keys(S.pago).some(function (k) { return S.pago[k].tarjeta; }); };
    var esVisita = function (c) { return c && ['lista', 'espera', 'sin_medico', 'agendada', 'aceptada'].indexOf(c.estado) >= 0; };
    var porEnviar = function (q) { return q && q.estado === 'pagado' && q.con_productos && !q.direccion; };
    async function soltar() { var m = marco; marco = null; if (m) try { await m.destroy(); } catch (e) { /* already gone */ } }
    // Out of the call, by Daily's button or ours. Never leaves them on Daily's screen.
    async function salio() {
      if (!S.enLlamada || S.colgo) return; S.colgo = true; if (o.alColgar) o.alColgar(true); soltar();
      cuerpo.innerHTML = '<div class="ts-tarjeta ts-centro"><p class="ts-cargando">' + (pagando() ? 'Saliste de la videollamada. Termina tu pago.' : 'Un momento…') + '</p></div>'; await ciclo(); // fresh: they may have paid a second ago
      if (S.enLlamada && S.e) dibujar();
    }
    function dibujar() {
      var c = S.e.consulta;
      if (S.enLlamada && S.colgo && c && c.estado === 'aceptada') { // they hung up; the doctor is still finishing
        if (pagando()) return;
        S.enLlamada = false; S.pantalla = ''; hoja.hidden = true;
        if (!c.datos_pendientes && porEnviar(S.e.pedido)) S.vista = 'pedidos';
      }
      if (!vivo) return;
      if (o.completar && c && c.rapida && c.datos_pendientes && !pagando() && (c.estado === 'completada' || c.estado === 'aceptada' && S.colgo)) { soltar(); hoja.hidden = true; return o.completar(c, S.e.por_enviar); }
      if (S.enLlamada && (!c || c.estado !== 'aceptada')) {
        if (pagando()) return; // the doctor hung up while the card form is open: let the patient finish
        var q = S.e.pedido; soltar(); S.enLlamada = false; S.vista = porEnviar(q) ? 'pedidos' : 'recetas'; S.recien = true; S.pantalla = ''; hoja.hidden = true;
      }
      if (esVisita(c) && (!S.vista || c.estado === 'aceptada' && S.enLlamada)) return visita(c);
      if (!S.vista) S.vista = c || o.enApp ? 'recetas' : 'recetas';
      return portal();
    }

    // ── Visit ───────────────────────────────────────────────
    var medico = function (m) { return m ? '<p class="ts-medico"><b>' + esc(m.nombre) + '</b><span>' + esc(m.especialidad || '') + (m.cedula ? '. Cédula ' + esc(m.cedula) : '') + '</span></p>' : ''; };
    // Saved with time and contact only. o.completar opens the patient data form (only /consulta has it).
    var faltan = function (c) { return !c.datos_pendientes || c.rapida ? '' : '<p>Para entrar solo confirma tu nombre y celular y marca una casilla.</p>' + (o.completar ? '<button class="ts-btn" data-a="completar">' + (c.por_confirmar || falta(c) ? 'Confirmar mis datos' : 'Entrar a mi cita') + '</button>' : '<p>Hazlo desde el enlace que te enviamos por correo.</p>'); };
    function visita(c) {
      if (c.estado === 'aceptada') return S.enLlamada ? llamada(c) : listo(c);
      if (c.estado === 'espera') return espera(c);
      if (c.estado === 'agendada') return agendada(c);
      if (c.datos_pendientes && !c.rapida) { pinta('faltan', '<div class="ts-tarjeta"><h2>Recibimos tu solicitud</h2>' + faltan(c) + '<button class="ts-texto" data-a="cancelar">Cancelar mi solicitud</button></div>'); return; }
      var sin = c.estado === 'sin_medico';
      if (pinta('elige:' + c.estado, '<div class="ts-tarjeta"><h2>' + (sin ? 'Nuestros médicos están ocupados' : 'Hola, ' + esc(c.nombre) + '. ¿Cuándo quieres tu consulta?') + '</h2>' +
        '<p>' + (sin ? 'Nadie pudo tomar tu consulta en este momento. Elige un horario y te esperamos con tu médico.' : 'Tu primera consulta es gratis.' + (c.pide_correo ? '' : ' También te enviamos tu enlace privado por correo.')) + '</p>' +
        '<button class="ts-btn" data-a="ahora">' + (sin ? 'Volver a intentar ahora' : 'Ver a un médico ahora') + '</button>' +
        '<h3 data-elige tabindex="-1">O elige día y hora</h3><div class="ts-horarios"><p>Cargando horarios…</p></div><button class="ts-texto" data-a="cancelar">Cancelar mi consulta</button></div>')) horarios();
    }
    async function horarios() {
      var caja = cuerpo.querySelector('.ts-horarios'); if (!caja) return;
      try {
        var r = await api('horarios'), dias = {};
        r.horarios.forEach(function (h) { var k = new Date(h).toLocaleDateString('en-CA', { timeZone: TZ }); (dias[k] = dias[k] || []).push(h); });
        S.dias = dias; var ks = Object.keys(dias);
        if (!ks.length) { caja.innerHTML = '<p>Por ahora no hay horarios abiertos. Te podemos atender en cuanto un médico esté en línea.</p>'; return; }
        verDia(ks[0]);
      } catch (e) { caja.innerHTML = '<p>' + esc(e.message) + '</p>'; }
    }
    function verDia(k) {
      var caja = cuerpo.querySelector('.ts-horarios');
      caja.innerHTML = '<div class="ts-dias">' + Object.keys(S.dias).map(function (d) { return '<button type="button" aria-pressed="' + (d === k) + '" data-a="dia" data-v="' + d + '">' + esc(dia(S.dias[d][0], { weekday: 'short', day: 'numeric', month: 'short' })) + '</button>'; }).join('') + '</div><div class="ts-horas">' +
        S.dias[k].map(function (h) { return '<button type="button" data-a="hora" data-v="' + h + '">' + esc(hora(h)) + '</button>'; }).join('') + '</div><p class="ts-nota">Hora de la Ciudad de México.</p>';
    }
    function falta(c) { return Date.parse(c.programada) - Date.now() - desfase >= 600000; } // more than 10 minutes to go
    function desdeQue(c) { return 'las ' + esc(hora(new Date(Date.parse(c.programada) - 600000).toISOString())) + ' (10 minutos antes)'; }
    function agendada(c) {
      if (c.por_confirmar) { // no doctor yet: a request, never a way into a call
        var paso = Date.parse(c.programada) < Date.now() + desfase;
        pinta('solicitud:' + paso + c.datos_pendientes + c.rapida + c.programada, '<div class="ts-tarjeta"><h2>' + (paso ? 'Tu horario ya pasó' : 'Ya guardamos tu horario') + '</h2><p class="ts-grande">' + esc(dia(c.programada)) + ', ' + esc(hora(c.programada)) + '</p><p>' + (paso ? 'No alcanzamos a asignarte un médico. La farmacia te contactará para elegir otro horario.' : '<b>Estamos asignando a tu médico.</b> Te mandaremos su nombre por correo. Podrás entrar desde ' + desdeQue(c) + ', con este mismo enlace.') + '</p>' + (paso ? '' : faltan(c)) + '<button class="ts-texto" data-a="cancelar">Cancelar mi cita</button></div>');
        return;
      }
      pinta('agendada:' + c.puede_entrar + falta(c) + c.datos_pendientes + c.rapida + c.programada, '<div class="ts-tarjeta"><h2>Tu cita está lista</h2><p class="ts-grande">' + esc(dia(c.programada)) + ', ' + esc(hora(c.programada)) + '</p>' + medico(c.medico) +
        (c.datos_pendientes && !c.rapida ? (falta(c) ? '<p>Podrás entrar desde ' + desdeQue(c) + ', con este mismo enlace.</p>' : '') + faltan(c) : c.puede_entrar ? '<button class="ts-btn" data-a="ahora">Entrar a mi cita</button>' : '<p>Podrás entrar desde ' + desdeQue(c) + ', con este mismo enlace.</p>') +
        '<button class="ts-texto" data-a="cancelar">Cancelar mi cita</button></div>');
    }
    function espera(c) {
      if (pinta('espera', '<div class="ts-tarjeta ts-centro"><h2>Estamos conectándote con tu médico</h2><p class="ts-cuenta" role="timer" aria-label="Tiempo estimado de espera">5:00</p><p class="ts-estado" aria-live="polite"></p>' +
        '<div class="ts-tip" aria-live="polite"></div><p class="ts-nota">Deja esta página abierta y ten tu identificación a la mano. Si te sientes peor o es una emergencia, llama al 911.</p><button class="ts-texto" data-a="cancelar">Salir de la espera</button></div>')) { S.tip = Math.floor(Math.random() * 20); consejo(); }
      var n = c.medicos_avisados, t = cuerpo.querySelector('.ts-estado');
      var m = n > 1 ? 'Ya avisamos a ' + n + ' médicos. Uno de ellos te atenderá.' : n === 1 ? 'Ya avisamos a un médico. Está por responder.' : 'Tu lugar está apartado. Te atenderá el siguiente médico disponible.';
      if (t.textContent !== m) t.textContent = m;
      cuenta();
    }
    function cuenta() {
      var c = S.e && S.e.consulta, x = cuerpo.querySelector('.ts-cuenta'); if (!x || !c || !c.en_cola_desde) return;
      var s = Math.max(0, Math.round((Date.parse(c.en_cola_desde) + 300000 - Date.now() - desfase) / 1000));
      x.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    }
    function consejo() { var x = cuerpo.querySelector('.ts-tip'), l = S.e && S.e.consulta && S.e.consulta.consejos; if (x && l && l.length) { x.innerHTML = '<b>¿Sabías que…?</b><p>' + esc(l[S.tip++ % l.length]) + '</p>'; } }
    tic = setInterval(function () { cuenta(); if (Math.floor(Date.now() / 1000) % 9 === 0) consejo(); }, 1000);
    function listo(c) {
      hoja.hidden = true; // offers belong to the call, never to this screen
      if (S.colgo) { pinta('colgo', '<div class="ts-tarjeta ts-centro"><h2>Saliste de la videollamada</h2><p>Tu médico está terminando tu consulta. Si te recetó, tu receta aparecerá aquí en cuanto la firme y te llegará por correo.</p><button class="ts-btn" data-a="entrar">Volver a la videollamada</button><button class="ts-texto" data-a="ver" data-v="recetas">Ver mis recetas y pedidos</button></div>'); return; }
      if (o.entrar) { o.entrar = false; corre(A.entrar); return; } // came back from the form
      if (pinta('listo', '<div class="ts-tarjeta ts-centro"><h2>Tu médico está listo</h2>' + medico(c.medico) + '<button class="ts-btn" data-a="entrar">Entrar a la videollamada</button><p class="ts-nota">Permite el uso de tu cámara y micrófono. La videollamada no se graba.' + (c.transcripcion ? ' Con tu permiso, se guardará un texto de la conversación en tu expediente.' : '') + '</p></div>')) { aviso(); document.title = 'Tu médico está listo | Farmacia Apolo'; }
    }
    // Offers show over the video and only while the server confirms that patient
    // and doctor are both in the call. The iframe is never touched here.
    function llamada() {
      var ped = S.e.pedido, juntos = S.e.en_llamada;
      if (pagando()) return;
      S.fuera = juntos === false ? (S.fuera || 0) + 1 : 0;
      if (!ped && S.ofrecido && (juntos == null || S.fuera === 1)) return; // one missed check is not a hang-up
      var firma = ped ? [ped.id, ped.estado, ped.entrega, !!ped.direccion].join() : (S.e.receta_lista ? 'receta' : '');
      if (S.firma === firma) return;
      S.firma = firma; S.ofrecido = ped;
      if (!ped) { hoja.hidden = true; return; }
      if (ped.estado === 'rechazado') { hoja.hidden = true; return; }
      hoja.hidden = false; hoja.innerHTML = '<div class="ts-hoja-cab"><b>' + (ped.estado === 'pagado' ? 'Tu compra' : ped.tipo === 'laboratorio' ? 'Tu médico te pide estos estudios' : ped.tipo === 'paquete' ? 'Tu médico te recomienda' : 'Tu pedido') + '</b><button type="button" class="ts-texto" data-a="plegar" aria-expanded="true">Ocultar</button></div><div class="ts-hoja-cuerpo">' + pedido(ped) + '</div>';
      if (ped.estado === 'recomendado') aviso();
    }

    // ── Orders ──────────────────────────────────────────────
    function pedido(p) {
      var h = '<article class="ts-pedido" data-pedido="' + p.id + '"><h3>' + esc(p.nombre) + '</h3>';
      if (p.paquete && p.estado !== 'pagado') h += '<p>' + esc(p.paquete.descripcion) + '</p><ul class="ts-lista">' + (p.paquete.incluye || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' + (p.paquete.cadena_frio ? '<p class="ts-nota">Se envía refrigerado, con gel congelante e insumos.</p>' : '');
      else h += '<ul class="ts-lista">' + p.renglones.map(function (r) { return '<li>' + r.cantidad + ' × ' + esc(r.nombre) + (r.precio ? ' <span>' + pesos(r.precio * r.cantidad) + '</span>' : '') + '</li>'; }).concat(p.servicio && p.paquete ? (p.paquete.incluye || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }) : []).join('') + '</ul>';
      h += '<dl class="ts-total"><div><dt>' + (p.paquete ? 'Primer mes' : 'Subtotal') + '</dt><dd>' + pesos(p.subtotal) + '</dd></div>' + (p.tipo === 'laboratorio' || p.servicio ? '' : '<div><dt>Envío a domicilio</dt><dd>' + (p.envio ? pesos(p.envio) : 'Gratis') + '</dd></div>') + '<div class="ts-suma"><dt>Total</dt><dd>' + pesos(p.total) + '</dd></div></dl>';
      if (p.reembolso === 'reembolsado') return h + '<p class="ts-ok">Tu pago fue devuelto. Tu banco lo mostrará en 5 a 10 días hábiles.</p></article>';
      if (p.reembolso === 'en_proceso') return h + '<p>Tu devolución está en proceso.</p></article>';
      if (p.estado === 'pagado') return h + pagado(p) + '</article>';
      if (!p.pagable) return h + '<p>' + (p.con_receta ? 'Tu receta ya venció. Agenda un seguimiento para renovarla.' : 'Esta recomendación ya venció. Agenda un seguimiento con tu médico.') + '</p></article>';
      return h + '<div class="ts-pago">' + paso(p) + '</div></article>';
    }
    // The offer is a yes or no; yes opens the card form right there.
    function paso(p) {
      var lab = p.tipo === 'laboratorio', no = p.estado !== 'rechazado';
      return '<div class="ts-fila"><button class="ts-btn" data-a="quiero">' + (lab ? 'Quiero estos estudios' : p.tipo === 'receta' ? 'Ir a pagar' : 'Quiero este paquete') + '</button>' + (no ? '<button class="ts-btn ts-claro" data-a="no">' + (p.tipo === 'receta' ? 'Solo quiero mi receta' : 'Ahora no') + '</button>' : '') + '</div>' +
        (no ? '<p class="ts-nota">Tú decides.' + (p.paquete && !p.con_receta ? ' Si lo piensas, podrás contratarlo después desde tu enlace.' : ' Si prefieres no comprar, recibirás tu receta por correo.') + '</p>' : '');
    }
    function pagado(p) {
      var h = '<p class="ts-ok">Pago recibido. Pedido ' + esc(p.folio) + '.</p>', e = ENTREGA[p.entrega] || ['', 0];
      if (p.tipo === 'laboratorio') h += '<p>' + (p.entrega === 'entregado' ? 'Estudios realizados.' : 'Muestra tu número de pedido en Farmacia Apolo, Cometa 4, San Antonio Zomeyucan, Naucalpan. Abierto de 8:00 a 22:00.') + '</p>';
      else if (p.servicio) h += '<p>Tu consulta médica mensual y tus planes ya están incluidos. No necesitas dar una dirección.</p>';
      else if (!p.direccion || S.abierto['dir' + p.id]) h += (p.direccion ? '' : '<p><b>' + ENTREGA_48 + '.</b></p>') + direccion(p);
      else {
        h += '<ol class="ts-ruta">' + ['Preparando', 'Empacado', 'En camino', 'Entregado'].map(function (t, i) { return '<li' + (i < e[1] ? ' class="ya"' : '') + (i === e[1] - 1 ? ' aria-current="step"' : '') + '>' + t + '</li>'; }).join('') + '</ol>';
        if (['por_empacar', 'empacado'].indexOf(p.entrega) >= 0) h += '<p><b>' + ENTREGA_48 + '.</b></p>';
        if (p.entrega === 'en_camino') h += '<p><b>Llega aproximadamente a las ' + esc(hora(p.llega_aprox)) + '</b></p>' + (p.viaje ? '<p>Tu envío: ' + esc(p.viaje) + '</p>' : '') + (linkSeguro(p.rastreo) ? '<a class="ts-btn" target="_blank" rel="noopener noreferrer" href="' + esc(linkSeguro(p.rastreo)) + '">Seguir mi envío</a>' : p.rastreo ? '<p>Rastreo: <b>' + esc(p.rastreo) + '</b></p>' : '');
        h += '<p class="ts-nota">Se entrega en ' + esc(p.direccion.calle + ' ' + p.direccion.numero + ', ' + p.direccion.colonia) + '.' + (['por_empacar', 'empacado'].indexOf(p.entrega) >= 0 ? ' <button type="button" class="ts-liga" data-a="dir">Cambiar</button>' : '') + '</p>';
      }
      if (p.con_planes) h += '<p>Tu médico escribe tus planes en tu consulta. Te llegan por correo y los encuentras en <b>Mi paquete</b>.</p>';
      if (p.factura) h += '<p class="ts-nota">' + (p.factura.estado === 'emitida' ? 'Tu factura ya fue emitida. ' + esc(p.factura.folio_fiscal || '') : 'Estamos preparando tu factura.') + '</p>';
      else if (!S.enLlamada) h += '<details class="ts-detalle"><summary>Pedir factura</summary><form data-f="factura">' + campo('rfc', 'RFC', '', 'maxlength="13" required autocapitalize="characters"') + campo('razon_social', 'Nombre o razón social', '', 'required') + '<label class="ts-campo"><span>Régimen fiscal</span><select name="regimen">' + opciones(REGIMENES) + '</select></label>' + campo('cp_fiscal', 'Código postal fiscal', '', 'inputmode="numeric" maxlength="5" required') + '<label class="ts-campo"><span>Uso de la factura</span><select name="uso_cfdi">' + opciones(USOS) + '</select></label>' + campo('email', 'Correo para enviarla', '', 'type="email" required') + '<button class="ts-btn">Enviar datos</button></form></details>';
      if (p.puede_reembolso && !S.enLlamada) h += '<button class="ts-texto" data-a="devolver">Cancelar y recibir mi devolución</button>';
      return h;
    }
    function direccion(p) { return '<form data-f="direccion"><h4>¿A dónde lo enviamos?</h4>' + camposDireccion(p, '') + '<button class="ts-btn">Guardar dirección</button></form>'; }
    var buscar = function (id) { return (S.e && S.e.pedido && S.e.pedido.id === id && S.enLlamada) ? S.e.pedido : (S.enLlamada && S.ofrecido && S.ofrecido.id === id) ? S.ofrecido : (S.p && S.p.pedidos.find(function (x) { return x.id === id; })) || S.carritoPedido || (S.e && S.e.pedido); };
    var redibuja = function (art, p) { var t = document.createElement('div'); t.innerHTML = pedido(p); art.replaceWith(t.firstChild); };

    var corto = function (n) { return pesos(n).replace(/\.00$/, ''); };
    // Card first, then how they want to pay, then a button that says exactly what is charged. Nothing is created at
    // Stripe until they press it.
    async function cobro(art, p) {
      var caja = art.querySelector('.ts-pago'), r = p.renovacion;
      S.pago[p.id] = { tarjeta: true }; // from here on no refresh repaints it
      caja.innerHTML = '<p class="ts-cargando">Abriendo el pago seguro…</p>';
      try {
        var stripe = await cargarStripe(o.pk);
        var els = stripe.elements({ mode: 'payment', amount: Math.round(p.total * 100), currency: 'mxn', paymentMethodTypes: ['card'], setupFutureUsage: r ? 'off_session' : null, locale: 'es-419', appearance: { theme: 'stripe', variables: { colorPrimary: '#1E2A8A', colorText: '#141B3A', borderRadius: '12px', fontSizeBase: '16px' } } });
        var plan = function (v, t, d, x) { return '<label class="ts-check"><input type="radio" name="plan" value="' + v + '"' + x + '><span><b>' + t + '</b><br>' + esc(d) + '</span></label>'; };
        caja.innerHTML = '<form data-f="tarjeta">' + (p.tipo === 'laboratorio' ? '<p class="ts-nota">Los estudios se realizan en Farmacia Apolo, Cometa 4, San Antonio Zomeyucan, Naucalpan.</p>' : p.servicio ? '<p class="ts-nota">Este paquete no lleva envío: es tu consulta mensual y tus planes.</p>' : campo('cp', 'Código postal de entrega', p.cp, 'inputmode="numeric" maxlength="5" pattern="[0-9]{5}" required autocomplete="postal-code"') + '<p class="ts-nota">' + DONDE + '</p>') +
          '<div class="ts-stripe"></div>' +
          (r ? '<fieldset class="ts-doc"><legend><b>¿Cómo quieres pagar?</b></legend>' + plan('mensual', 'Programa mensual', r.resumen, ' checked') + plan('unico', 'Solo una vez', r.resumen_unico, '') + '<p class="ts-nota" data-terminos>' + esc(r.texto) + '</p></fieldset>' : '') +
          '<button class="ts-btn" disabled>' + esc(r ? r.boton : 'Pagar ' + corto(p.total)) + '</button><p class="ts-nota">Pago seguro con Stripe. Tu médico no ve los datos de tu tarjeta. ' + (p.tipo === 'laboratorio' ? 'Puedes pedir la devolución completa antes de realizarte los estudios.' : p.servicio ? 'Puedes pedir la devolución completa dentro de los 7 días después de tu pago.' : 'Devolución completa si cancelas antes del envío. Después del envío no hay devoluciones en medicamentos.') + (p.pagar_hasta ? ' Puedes pagar hasta el ' + fecha(p.pagar_hasta) + ', mientras tu receta esté vigente.' : '') + '</p></form><button class="ts-texto" data-a="atras">Volver</button>';
        var boton = caja.querySelector('.ts-btn'), radios = caja.querySelectorAll('[name=plan]');
        radios.forEach(function (x) { x.addEventListener('change', function () {
          var m = caja.querySelector('[name=plan]:checked').value === 'mensual';
          els.update({ setupFutureUsage: m ? 'off_session' : null }); boton.textContent = m ? r.boton : r.unico; caja.querySelector('[data-terminos]').hidden = !m;
        }); });
        var pe = els.create('payment', { defaultValues: { billingDetails: { address: { country: 'MX' } } }, wallets: { applePay: 'never', googlePay: 'never', link: 'never' } });
        pe.on('ready', function () { boton.disabled = false; });
        pe.on('loaderror', function () { error('No se pudo abrir el formulario de tarjeta. Intenta de nuevo.'); });
        pe.mount(caja.querySelector('.ts-stripe'));
      } catch (e) { delete S.pago[p.id]; caja.innerHTML = paso(p); throw e; }
      var pagarCon = async function (d) {
        var m = d.plan === 'mensual', x = await els.submit(); if (x.error) throw new Error(x.error.message);
        var i = await api('pagar', { pedido: p.id, cp: d.cp, total: p.total, renovar: m, texto: m ? r.texto : undefined });
        x = await stripe.confirmPayment({ elements: els, clientSecret: i.client_secret, redirect: 'if_required', confirmParams: { return_url: location.origin + location.pathname } });
        if (x.error) throw new Error(x.error.message || 'Tu banco no aceptó el pago. Intenta con otra tarjeta.');
        var q = null;
        for (var n = 0; n < 8; n++) { q = (await api('pago_listo', { pedido: p.id })).pedido; if (q.estado === 'pagado') break; await new Promise(function (z) { setTimeout(z, 1500); }); }
        if (q.estado !== 'pagado') throw new Error('Tu banco está confirmando el pago. Espera un momento; no vuelvas a pagar.');
        delete S.pago[p.id]; return q;
      };
      S.pago[p.id].cobrar = async function (d) { // the choice cannot change while it is being charged
        var fijo = caja.querySelectorAll('[name=plan], [data-a=atras]'); fijo.forEach(function (x) { x.disabled = true; });
        try { return await pagarCon(d); } finally { fijo.forEach(function (x) { x.disabled = false; }); }
      };
    }

    // ── Portal ──────────────────────────────────────────────
    async function portal(forzar) {
      if (S.vista === 'paquetes') S.vista = 'plan';
      var llave = S.vista;
      if (S.pantalla === 'portal:' + llave && !forzar) {
        // quiet refresh: never while someone is typing or paying
        if (cuerpo.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT|IFRAME/.test(document.activeElement.tagName)) return;
        if (pagando() || cuerpo.querySelector('details[open], .ts-carrito:not(:empty)')) return;
      }
      try { S.p = await api('portal'); } catch (e) { return error(e.message); }
      if (S.vista !== llave || !vivo) return;
      var p = S.p, nuevos = p.mensajes.filter(function (m) { return m.de !== 'paciente' && !m.leido_at; }).length;
      var plan = p.pedidos.filter(function (x) { return x.tipo === 'paquete' && ['pagado', 'cancelado'].indexOf(x.estado) < 0; }), peds = p.pedidos.filter(function (x) { return plan.indexOf(x) < 0; });
      var tabs = [['citas', 'Citas'], ['recetas', 'Recetas'], ['pedidos', 'Pedidos'], ['plan', 'Mi paquete'], ['videos', 'Videos'], ['mensajes', 'Mensajes' + (nuevos ? ' (' + nuevos + ')' : '')]];
      var h = '<nav class="ts-tabs" aria-label="Mi atención">' + tabs.map(function (t) { return '<button type="button" data-a="ver" data-v="' + t[0] + '"' + (t[0] === S.vista ? ' aria-current="page"' : '') + '>' + t[1] + '</button>'; }).join('') + '</nav>';
      var c = S.e && S.e.consulta;
      if (esVisita(c)) h += '<div class="ts-tarjeta ts-aviso"><p><b>' + (c.estado === 'agendada' ? (c.por_confirmar ? 'Guardamos tu cita para el ' : 'Tienes una cita el ') + esc(dia(c.programada)) + ', ' + esc(hora(c.programada)) : 'Tienes una consulta abierta') + '</b></p><button class="ts-btn" data-a="consulta">Abrir mi consulta</button></div>';
      h += '<div class="ts-panel">' + ({ citas: citas, recetas: recetas, pedidos: function () { return lista(peds, 'Aquí verás tus compras y su entrega.'); }, plan: function () { return miPlan(plan); }, videos: videos, mensajes: mensajes }[S.vista] || recetas)() + '</div>';
      if (!o.enApp && p.verificado && o.appUrl) h += '<p class="ts-nota">¿Quieres ver todo desde la app de Apolo? <a href="' + esc(o.appUrl) + '#vincular=' + encodeURIComponent(o.token) + '">Guardar en mi cuenta</a></p>';
      if (p.soporte_email) h += '<p class="ts-nota">¿Necesitas ayuda? Escribe a <a href="mailto:' + esc(p.soporte_email) + '">' + esc(p.soporte_email) + '</a>.</p>';
      S.pantalla = 'portal:' + llave; cuerpo.innerHTML = h;
      if (S.vista === 'recetas' && S.recien && p.recetas[0] && p.recetas[0].vigente && !p.pedidos.some(function (x) { return x.consulta === p.recetas[0].consulta; })) { S.recien = false; carrito(p.recetas[0].id); }
      if (S.vista === 'mensajes') { var b = cuerpo.querySelector('.ts-chat'); if (b) b.scrollTop = b.scrollHeight; if (nuevos && S.hilo) api('mensajes', S.hilo === 'soporte' ? { leidos: true, hilo: 'soporte' } : { leidos: true, hilo: 'medico' }).catch(function () {}); }
    }
    var vacio = function (t) { return '<div class="ts-tarjeta"><p>' + t + '</p></div>'; };
    var EST = { lista: 'Por comenzar', espera: 'En espera', sin_medico: 'Por agendar', agendada: 'Agendada', aceptada: 'En curso', completada: 'Terminada', cancelada: 'Cancelada' };
    function citas() {
      return (S.p.consultas.length ? S.p.consultas.map(function (c) { return '<div class="ts-tarjeta ts-renglon"><div><b>' + esc(c.oferta) + '</b><p>' + esc(dia(c.fecha)) + ', ' + esc(hora(c.fecha)) + (c.medico ? '<br>' + esc(c.medico) : '') + '</p></div><span>' + (c.por_confirmar ? 'Por confirmar' : EST[c.estado] || '') + '</span></div>'; }).join('') : vacio('Todavía no tienes citas.')) + '<a class="ts-btn ts-claro" href="https://apolofarmacia.com.mx/consulta?nueva=1">Agendar otra consulta</a>';
    }
    function recetas() {
      if (!S.p.recetas.length) return vacio(S.recien || (S.e && S.e.consulta && S.e.consulta.estado === 'completada') ? '<b>Tu consulta terminó.</b> Si tu médico te recetó, tu receta aparecerá aquí en cuanto la firme y te llegará por correo.' : 'Aquí verás tus recetas firmadas.');
      return S.p.recetas.map(function (r) {
        return '<div class="ts-tarjeta" data-receta="' + r.id + '" data-consulta="' + esc(r.consulta || '') + '"><h3>Receta ' + esc(r.folio) + '</h3><p>' + esc(fecha(r.fecha)) + '. ' + esc(r.medico || '') + '</p><ul class="ts-lista">' + r.medicamentos.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul><p class="ts-nota">' + (r.vigente ? 'Vigente hasta el ' + fecha(r.vence) : 'Esta receta ya venció') + '. Puedes surtirla en la farmacia que prefieras.</p>' +
          '<div class="ts-fila"><button class="ts-btn ts-claro" data-a="receta">Ver receta</button><button class="ts-btn ts-claro" data-a="correo">Enviar a mi correo</button></div>' + (r.vigente ? '<button class="ts-btn" data-a="comprar">Comprar mis medicamentos</button>' : '') + '<div class="ts-carrito"></div></div>';
      }).join('');
    }
    function lista(l, t) { return l.length ? l.map(function (p) { return '<div class="ts-tarjeta">' + pedido(p) + '</div>'; }).join('') : vacio(t); }
    function miPlan(plan) {
      var s = S.p.suscripciones.map(function (x) { return '<div class="ts-tarjeta" data-sub="' + x.id + '"><h3>' + esc(x.nombre) + '</h3><p>' + (x.estado === 'activa' ? 'Programa mensual: ' + pesos(x.precio) + ' cada ' + x.dias + ' días. Próximo cobro: <b>' + fecha(x.proximo_cobro) + '</b>. Termina el ' + fecha(x.vence) + (x.con_receta ? ', cuando vence tu receta.' : '.') : x.estado === 'pago_fallido' ? 'El último cobro no pasó. Escríbenos si quieres continuar.' : 'La renovación está cancelada. No habrá más cobros.') + '</p>' + (x.estado === 'activa' ? '<button class="ts-btn ts-claro" data-a="cancelar-sub">Cancelar renovación</button>' : '') + '</div>'; }).join('');
      var pl = (S.p.planes || []).map(function (x) { return [['Plan de alimentación', x.alimentacion], ['Plan de ejercicio', x.ejercicio]].filter(function (y) { return y[1]; }).map(function (y) { return '<div class="ts-tarjeta ts-plan"><h3>' + y[0] + '</h3><p class="ts-nota">' + esc(dia(x.fecha, { weekday: undefined, year: 'numeric' })) + (x.medico ? '. ' + esc(x.medico) : '') + '</p><p class="ts-escrito">' + esc(y[1]) + '</p></div>'; }).join(''); }).join('');
      if (pl) return pl + s + (plan.length ? lista(plan) : '');
      return s + (plan.length ? lista(plan) : s ? '' : vacio('Aquí verás el paquete que te recomiende tu médico y tu renovación mensual.'));
    }
    function videos() {
      return S.p.videos.length ? S.p.videos.map(function (v) { return '<div class="ts-tarjeta"><h3>' + esc(v.titulo) + '</h3><p>' + esc(v.descripcion || '') + '</p>' + (v.url ? '<video controls preload="metadata" playsinline src="' + esc(v.url) + '"></video>' : linkSeguro(v.enlace) ? '<a class="ts-btn ts-claro" target="_blank" rel="noopener noreferrer" href="' + esc(linkSeguro(v.enlace)) + '">Ver video</a>' : '') + '</div>'; }).join('') : vacio('Aquí verás los videos de orientación de tu tratamiento.');
    }
    function mensajes() {
      var hs = S.p.medicos.map(function (m) { return [m.id, m.nombre]; }).concat([['soporte', 'Farmacia Apolo']]);
      if (!S.hilo || !hs.some(function (h) { return h[0] === S.hilo; })) S.hilo = hs[0][0];
      var l = S.p.mensajes.filter(function (m) { return S.hilo === 'soporte' ? m.hilo === 'soporte' : m.hilo === 'medico' && m.doctor_id === S.hilo; });
      return '<div class="ts-tarjeta"><div class="ts-dias">' + hs.map(function (h) { return '<button type="button" data-a="hilo" data-v="' + h[0] + '" aria-pressed="' + (h[0] === S.hilo) + '">' + esc(h[1]) + '</button>'; }).join('') + '</div><div class="ts-chat">' + (l.length ? l.map(function (m) { return '<div class="' + (m.de === 'paciente' ? 'mio' : '') + '"><p>' + esc(m.texto) + '</p><small>' + esc(dia(m.created_at, { weekday: undefined, month: 'short' })) + ', ' + esc(hora(m.created_at)) + '</small></div>'; }).join('') : '<p class="ts-nota">Escribe tu duda. Te avisaremos por correo cuando te respondan.</p>') +
        '</div><form data-f="mensaje"><label class="ts-campo"><span>Tu mensaje</span><textarea name="texto" rows="3" maxlength="2000" required></textarea></label><button class="ts-btn">Enviar</button></form><p class="ts-nota">Este chat no es para emergencias. En una emergencia llama al 911.</p></div>';
    }
    async function carrito(id) {
      var caja = cuerpo.querySelector('[data-receta="' + id + '"] .ts-carrito'); if (!caja) return;
      caja.innerHTML = '<p>Preparando tu carrito…</p>';
      try {
        var k = S.carrito[id] = await api('carrito', { receta: id });
        caja.innerHTML = (k.items.length ? '<form data-f="carrito"><h4>Tu carrito</h4>' + k.items.map(function (i) { return '<div class="ts-item"><div><b>' + esc(i.nombre) + '</b><small>' + esc(i.detalle || '') + '</small></div><span>' + pesos(i.precio) + '</span><select name="' + i.id + '" aria-label="Cantidad de ' + esc(i.nombre) + '">' + Array.from({ length: i.max + 1 }, function (_, n) { return '<option' + (n === 1 ? ' selected' : '') + '>' + n + '</option>'; }).join('') + '</select></div>'; }).join('') + '<p class="ts-sumas"></p><button class="ts-btn">Continuar al pago</button></form>' : '') +
          (k.fuera.length ? '<p class="ts-nota">' + k.fuera.map(function (f) { return '<b>' + esc(f.nombre) + ':</b> ' + esc(f.motivo); }).join('<br>') + '</p>' : '');
        sumar(id);
      } catch (e) { caja.innerHTML = '<p>' + esc(e.message) + '</p>'; }
    }
    function sumar(id) {
      var k = S.carrito[id], f = cuerpo.querySelector('[data-receta="' + id + '"] form[data-f=carrito]'); if (!f) return;
      var s = k.items.reduce(function (t, i) { return t + i.precio * Number(f.elements[i.id].value); }, 0), e = s >= k.gratis_desde ? 0 : k.envio;
      f.querySelector('.ts-sumas').innerHTML = 'Envío a domicilio: ' + (e ? pesos(e) + ' (gratis desde ' + pesos(k.gratis_desde) + ')' : 'gratis') + '<br><b>Total: ' + pesos(s ? s + e : 0) + '</b>'; f.querySelector('.ts-btn').disabled = !s;
    }

    // ── Events ──────────────────────────────────────────────
    var A = {
      ahora: async function () { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) { /* optional */ } var r = await api('ver_medico');
        if (r.elige_hora) { // no-doctor mode: straight to the time picker
          var t = cuerpo.querySelector('[data-elige]'); if (!t) return;
          t.textContent = 'Elige tu horario'; if (!cuerpo.querySelector('.ts-cita')) t.insertAdjacentHTML('afterend', '<p class="ts-ok ts-cita" role="status">Por ahora atendemos con cita. Elige el horario que mejor te quede y te contactamos para confirmarlo.</p>');
          t.scrollIntoView({ block: 'start', behavior: 'smooth' }); t.focus({ preventScroll: true }); return;
        }
        S.vista = ''; S.pantalla = ''; await ciclo(); },
      dia: function (b) { verDia(b.dataset.v); }, consulta: function () { S.vista = ''; S.pantalla = ''; dibujar(); repetir(3000); },
      hora: async function (b) { if (!confirm('¿Agendar el ' + dia(b.dataset.v) + ' a las ' + hora(b.dataset.v) + '?')) return; try { await api('agendar', { inicio: b.dataset.v }); S.pantalla = ''; await ciclo(); window.scrollTo(0, 0); } catch (e) { horarios(); throw e; } },
      cancelar: async function () { if (!confirm('¿Seguro que quieres cancelar?')) return; await api('cancelar'); S.vista = 'citas'; S.pantalla = ''; await ciclo(); },
      entrar: async function () {
        var v = await api('video'); await soltar(); S.enLlamada = true; S.colgo = false; if (o.alColgar) o.alColgar(false); S.firma = null; S.ofrecido = null; S.pago = {}; hoja.hidden = true; S.pantalla = 'llamada';
        cuerpo.innerHTML = '<div class="ts-video"></div><p class="ts-nota">¿No ves o no escuchas a tu médico? <button type="button" class="ts-liga" data-a="entrar">Reconectar la llamada</button></p><button type="button" class="ts-texto" data-a="colgar">Terminar la videollamada</button>'; cuerpo.scrollIntoView({ block: 'start' });
        var marcoEn = cuerpo.querySelector('.ts-video'), Daily = await cargarDaily().catch(function () { return null; }); if (!vivo || !marcoEn.isConnected) return;
        if (Daily) try {
          var yo = marco = Daily.createFrame(marcoEn, { showLeaveButton: true, iframeStyle: { width: '100%', height: '100%', border: '0' } }), dentro = false;
          yo.iframe().title = 'Videollamada con tu médico';
          yo.on('joined-meeting', function () { dentro = true; });
          yo.on('left-meeting', function () { if (marco === yo) salio(); });
          yo.on('error', function () { if (marco !== yo) return; if (dentro) return salio(); marcoEn.innerHTML = '<div class="ts-video-falla"><p>No pudimos abrir la videollamada. Toca «Reconectar la llamada».</p></div>'; soltar(); }); // room closed or connection lost for good: the next screen has the way back
          yo.join({ url: v.url, token: v.token }).catch(function () {}); // Daily explains it in the frame, and «Reconectar» is below
        } catch (e) { soltar(); Daily = null; }
        if (!Daily) marcoEn.innerHTML = '<iframe title="Videollamada con tu médico" allow="camera; microphone; autoplay; fullscreen; display-capture" allowfullscreen src="' + esc(v.url + (v.url.indexOf('?') < 0 ? '?' : '&') + 't=' + v.token) + '"></iframe>';
        await ciclo();
      },
      colgar: async function () { if (!confirm('¿Terminar la videollamada?')) return; var m = marco; if (m) await Promise.race([m.leave().catch(function () {}), new Promise(function (z) { setTimeout(z, 1500); })]); await salio(); },
      completar: function () { return o.completar(S.e.consulta, S.e.por_enviar); },
      plegar: function (b) { var x = hoja.querySelector('.ts-hoja-cuerpo'); x.hidden = !x.hidden; b.textContent = x.hidden ? 'Ver' : 'Ocultar'; b.setAttribute('aria-expanded', String(!x.hidden)); },
      ver: async function (b) { S.vista = b.dataset.v; S.recien = false; await portal(true); repetir(S.vista === 'mensajes' ? 8000 : 20000); },
      quiero: async function (b, art, p) { await cobro(art, p); },
      no: async function (b, art, p) { await api('rechazar', { pedido: p.id }); delete S.pago[p.id]; if (S.enLlamada) { hoja.innerHTML = '<div class="ts-hoja-cab"><b>' + (p.paquete && !p.con_receta ? 'Está bien. Podrás contratarlo después desde el enlace que te enviaremos por correo.' : 'Está bien. Te enviaremos tu receta y el enlace de pago por correo.') + '</b><button type="button" class="ts-texto" data-a="cerrar">Cerrar</button></div>'; S.firma = [p.id, 'rechazado', p.entrega, !!p.direccion].join(); } else { var con = S.p && S.p.recetas.find(function (r) { return r.consulta === p.consulta; }); S.vista = 'recetas'; await portal(true); if (con && p.tipo !== 'laboratorio') { await api('receta_correo', { consulta: con.consulta }); mensaje('Te enviamos tu receta por correo.'); } } },
      cerrar: function () { hoja.hidden = true; },
      atras: async function (b, art, p) { delete S.pago[p.id]; art.querySelector('.ts-pago').innerHTML = paso(p); },
      dir: function (b, art, p) { S.abierto['dir' + p.id] = true; redibuja(art, p); },
      devolver: async function (b, art, p) { if (!confirm('¿Cancelar tu pedido y recibir ' + pesos(p.total) + ' en tu tarjeta?')) return; await api('devolucion', { pedido: p.id }); mensaje('Tu devolución va en camino.'); await portal(true); },
      'cancelar-sub': async function (b) { if (!confirm('¿Cancelar la renovación mensual? No habrá más cobros.')) return; await api('cancelar_renovacion', { suscripcion: b.closest('[data-sub]').dataset.sub }); mensaje('Tu renovación quedó cancelada.'); await portal(true); },
      comprar: async function (b) { await carrito(b.closest('[data-receta]').dataset.receta); },
      correo: async function (b) { var r = await api('receta_correo', { consulta: b.closest('[data-receta]').dataset.consulta || undefined }); mensaje('Enviamos tu receta a ' + r.email + '.'); },
      receta: function (b) { var id = b.closest('[data-receta]').dataset.receta; window.open('/receta-view/?rx=' + id + (o.token ? '#t=' + encodeURIComponent(o.token) : '#s=1'), '_blank'); },
      hilo: async function (b) { S.hilo = b.dataset.v; await portal(true); },
    };
    var F = {
      tarjeta: async function (d, art, p) { var q = await S.pago[p.id].cobrar(d); if (S.enLlamada) S.e.pedido = q; S.firma = null; mensaje('¡Listo! Recibimos tu pago.'); if (S.enLlamada) dibujar(); else { redibuja(art, q); } },
      direccion: async function (d, art, p) { var r = await api('direccion', { pedido: p.id, direccion: d }); delete S.abierto['dir' + p.id]; redibuja(art, r.pedido); if (S.enLlamada) { S.e.pedido = r.pedido; S.firma = [r.pedido.id, r.pedido.estado, r.pedido.entrega, true].join(); } mensaje('Guardamos tu dirección. ' + ENTREGA_48 + '.'); },
      factura: async function (d, art, p) { await api('factura', Object.assign({ pedido: p.id }, d)); mensaje('Recibimos tus datos. Te enviaremos la factura por correo.'); await portal(true); },
      mensaje: async function (d) { await api('mensaje', S.hilo === 'soporte' ? { hilo: 'soporte', texto: d.texto } : { hilo: 'medico', medico: S.hilo, texto: d.texto }); await portal(true); },
      carrito: async function (d, art, p, f) { var id = f.closest('[data-receta]').dataset.receta; var r = await api('carrito_pedir', { receta: id, items: S.carrito[id].items.map(function (i) { return { id: i.id, cantidad: Number(d[i.id]) }; }).filter(function (i) { return i.cantidad > 0; }) }); S.p.pedidos.unshift(r.pedido); var cj = f.parentNode; cj.innerHTML = pedido(r.pedido); await cobro(cj.querySelector('[data-pedido]'), r.pedido); },
    };
    function mensaje(t) { var m = document.createElement('div'); m.className = 'ts-toast'; m.setAttribute('role', 'status'); m.textContent = t; document.body.appendChild(m); setTimeout(function () { m.remove(); }, 5000); }
    async function corre(fn, boton) { error(''); if (boton) boton.disabled = true; try { await fn(); } catch (e) { error(e.message); if (e.codigo === 'YA_PAGADO') { S.pantalla = ''; S.firma = null; ciclo(); } } finally { if (boton && boton.isConnected) boton.disabled = false; } }
    // el outlives this screen: after destruir() the next one owns the taps
    el.addEventListener('click', function (ev) { if (!vivo) return; var b = ev.target.closest('[data-a]'); if (!b || !el.contains(b) || !A[b.dataset.a]) return; var art = b.closest('[data-pedido]'); corre(function () { return A[b.dataset.a](b, art, art && buscar(art.dataset.pedido)); }, b); });
    el.addEventListener('submit', function (ev) { if (!vivo) return; var f = ev.target.closest('form[data-f]'); if (!f) return; ev.preventDefault(); var art = f.closest('[data-pedido]'); var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; }); corre(function () { return F[f.dataset.f](d, art, art && buscar(art.dataset.pedido), f); }, f.querySelector('.ts-btn')); });
    el.addEventListener('change', function (ev) { if (!vivo) return; var f = ev.target.closest('form[data-f=carrito]'); if (f) sumar(f.closest('[data-receta]').dataset.receta); });
    ciclo();
    return { destruir: function () { vivo = false; clearTimeout(reloj); clearInterval(tic); soltar(); el.innerHTML = ''; }, api: api };
  }
  window.ApoloTele = { ENTREGA_48: ENTREGA_48, camposDireccion: camposDireccion, montar: montar, cliente: cliente, esc: esc, dia: dia, hora: hora };
})();
