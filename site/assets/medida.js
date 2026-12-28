// Farmacia Apolo — own click and step tracking for /consulta (table tele_eventos).
// Sent only to our own server. PRIVACY: a random id per tab, fixed names of
// steps, buttons and fields. Never what someone types or picks in the patient
// form, never text from inside the booking box, nothing in the private area
// (waiting room, recetas, payments). «Rechazar» in the cookie notice stops it
// and the server deletes what the tab had sent.
(function () {
  'use strict';
  var C = window.APOLO_TELE, cola = [], reloj = null, activo = false, info = {}, paso = '', campos = {}, id = '';
  var negado = false, rechazo = function () { try { if (negado) return true; return localStorage.getItem('apolo_cookies') === 'rejected'; } catch (e) { return false; } };
  function sesion() {
    try { id = sessionStorage.getItem('apolo_medida') || ''; } catch (e) { /* private mode */ }
    if (!id) { id = window.crypto && crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, function (c) { return (+c ^ Math.random() * 16 >> +c / 4).toString(16); }); try { sessionStorage.setItem('apolo_medida', id); } catch (e) { /* noop */ } }
  }
  function enviar() {
    clearTimeout(reloj); reloj = null; if (!cola.length) return;
    var ev = cola.splice(0, 40);
    // text/plain: no extra CORS round trip. keepalive: survives leaving the page.
    try { fetch(C.url + '/functions/v1/telesalud', { method: 'POST', keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ accion: 'evento', s: id, c: info.campana, n: info.contenido, prueba: info.prueba, ev: ev }) }).catch(function () {}); } catch (e) { /* never in the way */ }
    if (cola.length) enviar();
  }
  function mide(t, e, ms) {
    if (!activo) return;
    e = String(e).toLowerCase().replace(/[^a-z0-9_:.\/-]+/g, '-').slice(0, 80); if (!e) return;
    var x = { t: t, e: e }; if (paso) x.p = paso; if (ms != null) x.ms = Math.round(ms);
    cola.push(x); if (!reloj) reloj = setTimeout(enviar, 1500);
  }
  var simple = function (s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); };
  function nombre(el) {
    if (el.dataset.ev) return el.tagName === 'SUMMARY' && el.parentNode.open ? '' : el.dataset.ev;
    if (el.closest('.ck-actions')) return el.classList.contains('ck-reject') ? 'cookies_rechazar' : 'cookies_aceptar';
    if (el.tagName === 'A') {
      var h = el.getAttribute('href') || ''; if (/^tel:/i.test(h)) return 'llamar'; if (/^mailto:/i.test(h)) return 'escribir_correo';
      return 'liga:' + (el.hostname && el.hostname !== location.hostname ? el.hostname : '') + (el.pathname || '');
    }
    if (el.tagName === 'SUMMARY') return el.parentNode.open ? '' : (el.closest('#telesalud') ? 'documento' : 'pregunta:' + simple(el.textContent)); // only when it opens
    return el.closest('#telesalud') ? 'otro' : 'boton:' + (simple(el.getAttribute('aria-label') || el.textContent) || 'sin-nombre');
  }
  document.addEventListener('click', function (e) { var el = e.target && e.target.closest && e.target.closest('a,button,summary'); if (el) mide('toque', nombre(el)); }, true);
  // Started vs finished: "finished" only means it looks complete. The value never leaves the page.
  var completo = function (x) {
    var v = String(x.value || '').trim(); if (x.type === 'checkbox') return x.checked; if (!v || (x.validity && !x.validity.valid)) return false;
    if (x.name === 'nombre' && paso === 'contacto') return v.length >= 2; return x.name === 'nombre' || x.name === 'firma' || x.name === 'tutor_nombre' ? /\S+\s+\S+/.test(v) : x.name === 'telefono' ? v.replace(/\D/g, '').length >= 10 : x.name === 'email' ? /^\S+@\S+\.\S+$/.test(v) : true;
  };
  var campo = function (e) {
    var x = e.target; if (!x || !x.name || !x.closest || !x.closest('#telesalud') || x.name === 'sitio_web') return;
    if (x.name === 'oferta') { if (e.type === 'change') mide('toque', 'motivo_' + (x.value || 'ninguno')); return; } // the reason is one of our fixed options
    var k = paso + ':' + x.name; if (!campos[k]) { campos[k] = 1; mide('campo', x.name); }
    if (campos[k] === 1 && completo(x)) { campos[k] = 2; mide('listo', x.name); }
  };
  document.addEventListener('input', campo, true); document.addEventListener('change', campo, true);
  // Depth reached and time with the page on screen (sent in pieces, each time it is hidden).
  var hondo = 0, desde = document.visibilityState === 'hidden' ? 0 : 1, espera = 0;
  function baja() {
    espera = 0; if (!activo || document.body.classList.contains('en-consulta')) return; // the form steps replace the page
    var d = document.documentElement, p = (window.scrollY + window.innerHeight) / d.scrollHeight * 100;
    [25, 50, 75, 100].forEach(function (k) { if (k > hondo && p >= k - 1) { hondo = k; mide('scroll', k); } });
  }
  window.addEventListener('scroll', function () { if (!espera) espera = setTimeout(baja, 200); }, { passive: true });
  function salida() { if (desde) { mide('salida', 'pagina', performance.now() - desde); desde = 0; } enviar(); }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') salida(); else if (!desde) desde = performance.now(); });
  window.addEventListener('pagehide', salida); window.addEventListener('pageshow', function (e) { if (e.persisted && !desde) desde = performance.now(); });
  // Only our own files: the Facebook and Instagram apps inject scripts of theirs
  // (navigation_performance_logger_android, or no file name) that fail on every site.
  window.addEventListener('error', function (e) { if (String(e.filename || '').indexOf(location.origin + '/') !== 0 || /navigation_performance_logger/.test(e.filename)) return; mide('error', 'js:' + String(e.filename || '').split('/').pop().split('?')[0] + ':' + (e.lineno || 0)); });
  document.addEventListener('apolo-cookies', function (e) { negado = e.detail === 'rejected'; if (negado) { cola = [{ t: 'toque', e: 'cookies_rechazar' }]; if (activo) enviar(); activo = false; try { sessionStorage.removeItem('apolo_medida'); localStorage.removeItem('apolo_visita'); } catch (x) { /* noop */ } } });

  window.ApoloMide = {
    iniciar: function (o) {
      if (rechazo() || !C) return; info = o; sesion(); activo = true; if (!window.APOLO_VISITA) { mide('vista', o.enlace ? 'enlace' : 'inicio'); enviar(); } // the page's first inline script already sent it
      var fin = function () { setTimeout(function () { var n = performance.getEntriesByType && performance.getEntriesByType('navigation')[0]; if (n) mide('carga', 'pagina', n.loadEventEnd); }, 0); };
      if (document.readyState === 'complete') fin(); else window.addEventListener('load', fin);
    },
    paso: function (p) { paso = p; mide('paso', p); enviar(); }, // at once: many leave right after
    error: function (e) { mide('error', e); }, logro: function (e) { mide('logro', e); enviar(); }, carga: function (e, t0) { mide('carga', e, performance.now() - (t0 || 0)); },
    intento: function (e) { mide('intento', e); },
    rechazo: rechazo,
    parar: function () { salida(); activo = false; },
    seguir: function () { if (!rechazo() && id) { activo = true; desde = desde || performance.now(); } },
  };
})();
