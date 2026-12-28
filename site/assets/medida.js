// Farmacia Apolo — own click and step tracking for /consulta (table tele_eventos).
// Sent only to our own server. PRIVACY: a random id per tab, fixed names of
// steps, buttons and fields. Never what someone types or picks in the patient
// form, never text from inside the booking box, nothing in the private area
// (waiting room, recetas, payments). «Rechazar» in the cookie notice stops it.
(function () {
  'use strict';
  var C = window.APOLO_TELE, cola = [], reloj = null, activo = false, info = {}, paso = '', campos = {}, id = '';
  var rechazo = function () { try { return localStorage.getItem('apolo_cookies') === 'rejected'; } catch (e) { return false; } };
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
    if (el.dataset.ev) return el.dataset.ev;
    if (el.closest('.ck-actions')) return el.classList.contains('ck-reject') ? 'cookies_rechazar' : 'cookies_aceptar';
    if (el.tagName === 'A') {
      var h = el.getAttribute('href') || ''; if (/^tel:/i.test(h)) return 'llamar'; if (/^mailto:/i.test(h)) return 'escribir_correo';
      return 'liga:' + (el.hostname && el.hostname !== location.hostname ? el.hostname : '') + (el.pathname || '');
    }
    if (el.tagName === 'SUMMARY') return (el.closest('#telesalud') ? 'documento' : 'pregunta:' + simple(el.textContent));
    return el.closest('#telesalud') ? 'otro' : 'boton:' + (simple(el.getAttribute('aria-label') || el.textContent) || 'sin-nombre');
  }
  document.addEventListener('click', function (e) { var el = e.target && e.target.closest && e.target.closest('a,button,summary'); if (el) mide('toque', nombre(el)); }, true);
  var campo = function (e) {
    var x = e.target; if (!x || !x.name || !x.closest || !x.closest('#telesalud') || x.name === 'sitio_web') return;
    if (x.name === 'oferta') { if (e.type === 'change') mide('toque', 'motivo_' + (x.value || 'ninguno')); return; } // the reason is one of our fixed options
    var k = paso + ':' + x.name; if (campos[k]) return; campos[k] = 1; mide('campo', x.name);
  };
  document.addEventListener('input', campo, true); document.addEventListener('change', campo, true);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') enviar(); });
  window.addEventListener('pagehide', enviar);
  window.addEventListener('error', function (e) { mide('error', 'js:' + String(e.filename || '').split('/').pop().split('?')[0] + ':' + (e.lineno || 0)); });
  document.addEventListener('apolo-cookies', function (e) { if (e.detail === 'rejected') { enviar(); activo = false; try { sessionStorage.removeItem('apolo_medida'); } catch (x) { /* noop */ } } });

  window.ApoloMide = {
    iniciar: function (o) {
      if (rechazo() || !C) return; info = o; sesion(); activo = true; if (!window.APOLO_VISITA) { mide('vista', o.enlace ? 'enlace' : 'pagina'); enviar(); } // the page's first inline script already sent it
      var fin = function () { setTimeout(function () { var n = performance.getEntriesByType && performance.getEntriesByType('navigation')[0]; if (n) mide('carga', 'pagina', n.loadEventEnd); }, 0); };
      if (document.readyState === 'complete') fin(); else window.addEventListener('load', fin);
    },
    paso: function (p) { paso = p; mide('paso', p); enviar(); }, // at once: many leave right after
    error: function (e) { mide('error', e); }, logro: function (e) { mide('logro', e); enviar(); }, carga: function (e) { mide('carga', e, performance.now()); },
    parar: function () { enviar(); activo = false; },
    seguir: function () { if (!rechazo() && id) activo = true; },
  };
})();
