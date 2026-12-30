/* Grabación de visitas propia. Guarda todas las visitas del sitio.
   Qué guarda: lo que se ve en la pantalla (rrweb), clics, hasta dónde baja, qué campos toca y qué escribe.
   Nombre, mail y teléfono van tapados (PRIVATE): si manda el formulario, la visita queda unida a su lead.
   Para no grabarse uno mismo: entrar una vez con ?sin-grabar. Para volver: ?grabar.
   Las páginas suman pasos propios con efVisita.push(['nombre', {detalle}]). */
(function () {
  'use strict';
  var me = document.currentScript, API = me.dataset.api || 'https://api.sales.efcloud.tech/api/public/web-sessions/';
  var PRIVATE = ['name', 'email', 'phone'];
  var IDLE = 30 * 60e3, EVERY = 5000, SMALL = 60000;
  var queue = window.efVisita = window.efVisita || [];

  if (window.top !== window || !(me.dataset.api || /(^|\.)efcloud\.tech$/.test(location.hostname))) return;
  function read(store, k) { try { return JSON.parse(store.getItem(k)) || null; } catch (e) { return null; } }
  function write(store, k, v) { try { store.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var local, tab;
  try { local = localStorage; tab = sessionStorage; } catch (e) { local = tab = { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} }; }
  var q = new URLSearchParams(location.search);
  if (q.has('grabar')) local.removeItem('ef_sin_grabar');
  if (q.has('sin-grabar')) write(local, 'ef_sin_grabar', 1);
  if (read(local, 'ef_sin_grabar')) return;

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); });
  }

  // El visitante es el navegador (localStorage) y la visita es la pestaña, hasta 30 minutos sin actividad.
  var visitor = read(local, 'ef_visitante') || { id: uuid(), n: 0 }, visit, load, seq, lastActive;
  function open(fresh) {
    var saved = fresh ? null : read(tab, 'ef_visita'), now = Date.now();
    if (saved && now - saved.at < IDLE) visit = saved;
    else { visit = { id: uuid(), at: now }; visitor.n++; write(local, 'ef_visitante', visitor); }
    load = uuid(); seq = 0; lastActive = now; visit.at = now; write(tab, 'ef_visita', visit);
    api.id = visit.id;
  }
  var api = { id: null, push: function (m) { mark(m[0], m[1]); } };

  var root = document.documentElement, events = [], marks = [], stats = { visible: 0, clicks: 0, scroll: 0 }, seenSince = 0, deepest = 0;
  function mark(name, detail) { marks.push({ t: Date.now(), p: location.pathname, n: name, d: detail || {} }); }
  function clip(s, n) { s = (s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) : s; }

  // De dónde vino: el clic del anuncio (Google o Meta) o los utm del link.
  function meta() {
    var types = ['gclid', 'gbraid', 'wbraid', 'fbclid'], type = types.filter(function (k) { return q.get(k); })[0], google = type && type !== 'fbclid';
    return {
      visit: visitor.n, ref: document.referrer, source: q.get('utm_source') || (google ? 'google' : type ? 'meta' : undefined),
      medium: q.get('utm_medium') || (google ? 'cpc' : undefined), campaign: q.get('gad_campaignid') || q.get('utm_campaign') || undefined,
      ad: q.get('utm_content') || undefined, click: type ? q.get(type) : undefined, clickType: type,
      vw: innerWidth, vh: innerHeight, touch: navigator.maxTouchPoints > 0, webdriver: navigator.webdriver === true,
      ua: navigator.userAgent, lang: navigator.language, tz: (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {} })()
    };
  }

  // ── envío: un pedazo cada 5 s, de a uno, y lo que quede al irse ──
  var sending = null, waiting = [];
  function take() {
    // Cuenta el tiempo con la pestaña a la vista, salvo que lleve más de un minuto sin mover nada.
    if (seenSince) { var now = Date.now(); if (now - lastActive < 60e3) stats.visible += now - seenSince; seenSince = document.hidden ? 0 : now; }
    if (seq && !events.length && !marks.length && stats.visible < 15000) return null;
    var body = { site: 'efcloud', visitor: visitor.id, load: load, seq: seq, path: location.pathname, meta: meta(), stats: stats, marks: marks, events: events };
    seq++; events = []; marks = []; stats = { visible: 0, clicks: 0, scroll: deepest };
    return { url: API + visit.id, text: JSON.stringify(body), tries: 0 };
  }
  function zip(text) {
    if (!window.CompressionStream || text.length < 1000) return Promise.resolve(text);
    return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob()
      .then(function (b) { return new Blob([b], { type: 'text/plain' }); }).catch(function () { return text; });
  }
  function post(url, body, keep) {
    return fetch(url, { method: 'POST', body: body, keepalive: !!keep, credentials: 'omit', headers: { 'content-type': 'text/plain' } });
  }
  function pump() {
    if (sending || !waiting.length) return;
    var item = waiting.shift();
    sending = zip(item.text).then(function (b) { return post(item.url, b, (b.size || b.length) < SMALL); })
      .then(function (r) { return r.ok || (r.status < 500 && r.status !== 429); }, function () { return false; })
      .then(function (ok) {
        sending = null;
        if (ok) pump();
        else if (++item.tries < 4) { waiting.unshift(item); setTimeout(pump, 4000 * item.tries); }
      });
  }
  function flush() { var item = take(); if (item) waiting.push(item); pump(); }
  // Al irse no hay tiempo de comprimir algo grande: lo chico sale directo y lo demás se intenta igual.
  function leave() {
    var item = take();
    if (item && item.text.length < SMALL && !sending && !waiting.length) { post(item.url, item.text, true).catch(function () {}); return; }
    if (item) waiting.push(item);
    pump();
  }

  // ── qué hizo ──
  function selector(el) {
    var parts = [];
    for (var n = el; n && n !== document.body && parts.length < 4; n = n.parentElement) {
      if (n.id) { parts.unshift('#' + n.id); break; }
      parts.unshift(n.tagName.toLowerCase() + (typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\s+/)[0] : ''));
    }
    return clip(parts.join(' > '), 160);
  }
  var burst = [], last = {};
  addEventListener('click', function (e) {
    var el = e.target instanceof Element ? e.target : null; if (!el) return;
    // Enter en un formulario y tocar la etiqueta de una opción disparan otro clic que nadie hizo.
    if (!e.detail || (e.timeStamp - last.t < 50 && e.pageX === last.x && e.pageY === last.y)) return;
    last = { t: e.timeStamp, x: e.pageX, y: e.pageY };
    var hit = el.closest('a,button,label,input,select,textarea,summary,[role=button]'), href = hit && hit.href || '', now = Date.now();
    stats.clicks++;
    mark('clic', { x: +(e.pageX / Math.max(1, root.scrollWidth)).toFixed(4), y: +(e.pageY / Math.max(1, root.scrollHeight)).toFixed(4), vw: innerWidth,
      el: selector(hit || el), texto: clip((hit || el).innerText || (hit || el).getAttribute('aria-label') || (hit || el).getAttribute('alt'), 60), sirve: !!hit });
    if (/wa\.me|whatsapp/.test(href)) mark('whatsapp'); else if (/^mailto:/.test(href)) mark('mail'); else if (/^tel:/.test(href)) mark('telefono');
    burst = burst.filter(function (b) { return now - b.t < 1000 && Math.abs(b.x - e.clientX) < 30 && Math.abs(b.y - e.clientY) < 30; });
    if (!field(el)) burst.push({ t: now, x: e.clientX, y: e.clientY }); // en un campo, tres clics seleccionan el texto
    if (burst.length === 3) mark('clics_repetidos', { el: selector(hit || el) });
  }, true);

  function depth() {
    var max = root.scrollHeight, pct = max ? Math.min(100, Math.round((scrollY + innerHeight) / max * 100)) : 100;
    if (pct <= deepest) return;
    if (Math.floor(pct / 10) > Math.floor(deepest / 10)) mark('bajo', { pct: Math.floor(pct / 10) * 10 });
    deepest = stats.scroll = pct;
  }
  var ticking = 0;
  addEventListener('scroll', function () { if (!ticking) ticking = setTimeout(function () { ticking = 0; depth(); }, 200); }, { passive: true });

  // Formularios: qué campo tocó, cuánto estuvo y si lo dejó completo. En los tapados va el largo, no el texto.
  var touched = false, since = {};
  function field(el) { return el && el.name && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && el.type !== 'hidden' && !el.closest('.hp') ? el.name : null; }
  addEventListener('focusin', function (e) {
    var f = field(e.target); if (!f) return;
    if (!touched) { touched = true; mark('formulario', { campo: f }); }
    since[f] = Date.now();
  }, true);
  function left(el) {
    var f = field(el); if (!f) return;
    var pick = el.type === 'radio' || el.type === 'checkbox', on = pick ? !!(el.form || document).querySelector('[name="' + f + '"]:checked') : !!el.value.trim();
    mark('campo', { campo: f, completo: on, largo: pick ? undefined : el.value.length, valor: pick && on ? el.value : undefined, ms: since[f] ? Date.now() - since[f] : undefined });
  }
  addEventListener('focusout', function (e) { if (e.target.type !== 'radio' && e.target.type !== 'checkbox') left(e.target); }, true);
  addEventListener('change', function (e) { if (e.target.type === 'radio' || e.target.type === 'checkbox') left(e.target); }, true);
  addEventListener('error', function (e) { if (e.message) mark('error_js', { texto: clip(e.message, 200), archivo: clip(e.filename, 200), linea: e.lineno }); });

  // ── arranque ──
  open(false);
  seenSince = document.hidden ? 0 : Date.now();
  mark('pagina', { titulo: clip(document.title, 120), alto: root.scrollHeight, ref: clip(document.referrer, 300) });
  depth();
  queue.forEach(api.push); window.efVisita = api;
  flush(); // la visita queda registrada aunque se vaya enseguida

  addEventListener('visibilitychange', function () {
    if (document.hidden) { mark('se_fue'); leave(); }
    else { seenSince = Date.now(); mark('volvio'); }
  });
  addEventListener('pagehide', leave);
  setInterval(function () { visit.at = lastActive; write(tab, 'ef_visita', visit); flush(); }, EVERY);

  var s = document.createElement('script');
  s.src = me.src.replace(/visitas\.js.*$/, 'rrweb-record.min.js');
  s.onload = function () {
    var record = window.rrwebRecord && rrwebRecord.record; if (!record) return;
    var USER = 3; // cambios incrementales: 1 a 6 y 12 a 14 son del visitante (mouse, clic, scroll, escribir)
    record({
      emit: function (ev) {
        var now = Date.now(), human = ev.type === USER && ev.data.source > 0 && ev.data.source < 7;
        if (human && now - lastActive > IDLE) { flush(); open(true); touched = false; deepest = 0; mark('pagina', { titulo: clip(document.title, 120), alto: root.scrollHeight }); depth(); record.takeFullSnapshot(true); }
        if (human) lastActive = now;
        events.push(ev);
        if (events.length > 1500) flush();
      },
      maskInputOptions: { text: true, email: true, tel: true, textarea: true, search: true, password: true },
      maskInputFn: function (text, el) { return el && (el.type === 'password' || PRIVATE.indexOf(el.name) >= 0) ? text.replace(/\S/g, '•') : text; },
      inlineStylesheet: true, sampling: { mousemove: 50, scroll: 150 }, errorHandler: function () { return true; }
    });
    setTimeout(flush, 300);
  };
  document.head.appendChild(s);
})();
