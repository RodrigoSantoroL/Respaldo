'use strict';
/* Respaldo iOS: sustituye el puente de la app de Android (window.Android) por funciones de la web.
   ML Kit no existe en iPhone, así que mlkit y mlbar NO se definen: app.js usa entonces su propio lector
   (PaddleOCR dentro del móvil) para nombre y dirección, y zxing para los códigos. */
(function () {
  const IOS_VERSION = '1.1.3';
  const sayIt = t => { try { say(t); } catch { } }; /* say() es de app.js */
  window.IOS_VERSION = IOS_VERSION;
  const call = (fn, ...a) => { try { const f = window[fn]; if (typeof f === 'function') f(...a); } catch (e) { console.error(e); } };
  const later = (fn, ...a) => setTimeout(() => call(fn, ...a), 0);
  const unb64 = s => { const t = atob(s), a = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i); return a; };
  const T = s => (window.tr ? window.tr(s) : s);
  if (window.LANG === 'gl') { const _p = window.prompt; window.prompt = (m, d) => _p.call(window, T(String(m)), d); }

  /* --- portapapeles --- */
  /* Safari solo deja copiar justo al tocar. Guardar una entrega tarda un momento (cifrar y escribir),
     así que al tocar «Guardar» se reserva el portapapeles y se rellena con el DNI cuando está guardado. */
  let pend = null;
  function reserve() {
    if (!window.ClipboardItem || !navigator.clipboard || !navigator.clipboard.write) return;
    if (pend) pend.no();
    let ok, no; const p = new Promise((a, b) => { ok = a; no = b; }); p.catch(() => { });
    const me = { ok, no: () => no(new Error('nada')), at: Date.now() }; pend = me;
    setTimeout(() => { if (pend === me) { pend = null; me.no(); } }, 4000);
    try { navigator.clipboard.write([new ClipboardItem({ 'text/plain': p })]).catch(() => { }); } catch { pend = null; }
  }
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#save,#fsave')) reserve(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target && /^(dni|fdni)$/.test(e.target.id)) reserve(); }, true);
  function copy(text) {
    text = String(text ?? '');
    if (pend) { const me = pend; pend = null; me.ok(new Blob([text], { type: 'text/plain' })); return; }
    const old = () => {
      const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', '');
      t.style.cssText = 'position:fixed;top:-100px;left:0;opacity:0;font-size:16px';
      document.body.append(t); t.select(); t.setSelectionRange(0, text.length);
      try { document.execCommand('copy'); } catch { } t.remove();
    };
    try { navigator.clipboard.writeText(text).catch(old); } catch { old(); }
  }

  /* --- compartir o guardar un archivo (fotos y copias) ---
     Safari solo deja abrir el menú de compartir justo después de tocar algo. Primero se intenta
     directamente; si Safari no deja, aparece una ventana con un botón para hacerlo. */
  let sheet = null;
  function closeSheet() { if (sheet) { const u = sheet.dataset.url; if (u) URL.revokeObjectURL(u); sheet.remove(); sheet = null; } }
  function canShare(file) { try { return !!navigator.share && !!navigator.canShare && navigator.canShare({ files: [file] }); } catch { return false; } }
  function downloadFile(file) {
    const u = URL.createObjectURL(file), a = document.createElement('a');
    a.href = u; a.download = file.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  }
  async function shareNow(file) {
    if (!canShare(file)) { downloadFile(file); return 'ok'; }
    try { await navigator.share({ files: [file] }); return 'ok'; }
    catch (e) { return e && e.name === 'AbortError' ? 'cancel' : e && e.name === 'NotAllowedError' ? 'gesture' : 'error:' + (e && e.message || e); }
  }
  function showSheet(file, o) {
    closeSheet();
    sheet = document.createElement('div'); sheet.id = 'iosSheet'; sheet.setAttribute('role', 'dialog');
    const box = document.createElement('div'); box.className = 'box';
    const h = document.createElement('p'); h.className = 'h'; h.textContent = T(o.title);
    box.append(h);
    if (o.image) {
      const u = URL.createObjectURL(file), im = document.createElement('img'); sheet.dataset.url = u;
      im.src = u; im.alt = ''; box.append(im);
      const p = document.createElement('p'); p.className = 'help'; p.textContent = T('En el menú elige «Guardar imagen». También puedes mantener pulsada la foto.'); box.append(p);
    } else {
      const p = document.createElement('p'); p.className = 'help'; p.textContent = T('En el menú elige «Guardar en Archivos» y luego iCloud Drive.'); box.append(p);
    }
    const go = document.createElement('button'); go.type = 'button'; go.className = 'ok'; go.textContent = T(o.button);
    const no = document.createElement('button'); no.type = 'button'; no.className = 'minor'; no.textContent = T('Cerrar');
    go.onclick = async () => {
      const r = await shareNow(file);
      if (r === 'ok') { closeSheet(); o.done(true); }
      else if (r.startsWith('error')) { closeSheet(); o.done(false, r.slice(6)); }
    };
    no.onclick = () => { closeSheet(); o.done(false, T('cancelado')); };
    box.append(go, no); sheet.append(box); document.body.append(sheet);
  }
  async function offer(file, o) {
    const r = await shareNow(file);
    if (r === 'ok') return o.done(true);
    if (r === 'cancel' && !o.image) return showSheet(file, o); /* se cerró el menú sin elegir: se puede repetir */
    showSheet(file, o);
  }
  /* nombre con fecha y hora, p. ej. Respaldo-copia-2026-12-20-2015.json */
  const jsonFile = (name, content) => { const d = new Date(), two = n => String(n).padStart(2, '0');
    return new File([content], `Respaldo-copia-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.json`, { type: 'application/json' }); };

  /* --- fotos (1.0.2): el iPhone no deja que una web las meta en la galería sin preguntar.
     Modo «app» (por defecto): se guardan al momento aquí, cifradas, y se pasan a Fotos todas juntas. */
  const PDB = () => new Promise((ok, ko) => { const r = indexedDB.open('respaldo-fotos', 1); r.onupgradeneeded = () => r.result.createObjectStore('p', { keyPath: 'id', autoIncrement: true }); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
  const ptx = async (mode, fn) => { const d = await PDB(); return new Promise((ok, ko) => { const t = d.transaction('p', mode), r = fn(t.objectStore('p')); t.oncomplete = () => { d.close(); ok(r && r.result); }; t.onerror = t.onabort = () => { d.close(); ko(t.error); }; }); };
  const photoKey = () => (typeof key !== 'undefined' && key) ? key : null; /* la misma clave del móvil que cifra las entregas */
  let pending = 0, ready = null; /* fotos sin pasar a Fotos; archivos ya preparados para el botón */
  async function photoCount() {
    try { const all = await ptx('readonly', st => st.getAll()); pending = all.filter(x => !x.saved).length; } catch { pending = 0; }
    const i = document.getElementById('photoInfo');
    if (i) i.textContent = T(pending ? `${pending} ${pending === 1 ? 'foto sin pasar' : 'fotos sin pasar'} a Fotos.` : 'Todas las fotos están ya en Fotos.');
    const b = document.getElementById('photoAll'); if (b) b.disabled = !pending;
    return pending;
  }
  async function prepare() {
    const k = photoKey(); if (!k) return [];
    const all = (await ptx('readonly', st => st.getAll())).filter(x => !x.saved);
    const out = [];
    for (const x of all) { try { const d = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: x.iv }, k, x.data); out.push({ id: x.id, file: new File([d], x.name, { type: 'image/jpeg' }) }); } catch { } }
    return ready = out;
  }
  async function keepPhoto(name, bytes) {
    const k = photoKey(); if (!k) throw new Error('sin clave');
    const iv = crypto.getRandomValues(new Uint8Array(12)), data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, bytes);
    await ptx('readwrite', st => st.add({ name, at: Date.now(), iv, data, saved: false }));
    ready = null; await photoCount();
  }
  async function saveAll() {
    const list = ready || await prepare();
    if (!list.length) return photoCount();
    const ids = list.map(x => x.id), files = list.map(x => x.file);
    const mark = async () => { await ptx('readwrite', st => { for (const id of ids) { const g = st.get(id); g.onsuccess = () => { const v = g.result; if (v) { v.saved = true; v.savedAt = Date.now(); st.put(v); } }; } }); ready = null; await photoCount(); sayIt(T(`${files.length} ${files.length === 1 ? 'foto pasada' : 'fotos pasadas'} a Fotos ✓`)); try { typeof alerts === 'function' && alerts(); } catch { } };
    const share = async () => { try { if (navigator.canShare && !navigator.canShare({ files })) throw Object.assign(new Error(), { name: 'x' }); await navigator.share({ files }); return 'ok'; } catch (e) { return e && e.name === 'AbortError' ? 'cancel' : e && e.name === 'NotAllowedError' ? 'gesture' : 'error'; } };
    const r = await share();
    if (r === 'ok') return mark();
    if (r === 'cancel') return;
    if (r === 'error') { for (const f of files) downloadFile(f); return; }
    /* Safari pidió otro toque: ventana con el botón */
    closeSheet(); sheet = document.createElement('div'); sheet.id = 'iosSheet';
    const box = document.createElement('div'); box.className = 'box';
    const h = document.createElement('p'); h.className = 'h'; h.textContent = T(`${files.length} ${files.length === 1 ? 'foto lista' : 'fotos listas'}`);
    const go = document.createElement('button'); go.className = 'ok'; go.type = 'button'; go.textContent = T('Guardar en Fotos');
    const no = document.createElement('button'); no.className = 'minor'; no.type = 'button'; no.textContent = T('Cerrar');
    go.onclick = async () => { const r2 = await share(); if (r2 !== 'gesture') closeSheet(); if (r2 === 'ok') mark(); };
    no.onclick = closeSheet; box.append(h, go, no); sheet.append(box); document.body.append(sheet);
  }
  async function tidyPhotos() { /* las ya pasadas a Fotos se borran a los 2 días */
    try { const lim = Date.now() - 2 * 864e5; await ptx('readwrite', st => { const r = st.openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return; if (c.value.saved && (c.value.savedAt || 0) < lim) c.delete(); c.continue(); }; }); } catch { }
  }
  window.iosAlerts = () => pending ? [T(`📷 ${pending} ${pending === 1 ? 'foto sin pasar' : 'fotos sin pasar'} a Fotos (Ajustes → Fotos de entregas).`)] : [];
  function savePhoto(name, b64) {
    const bytes = unb64(b64);
    if (localStorage.getItem('photoMode') !== 'now') {
      keepPhoto(name, bytes).then(() => { sayIt(T('Foto guardada ✓ (pásalas a Fotos en Ajustes)')); try { alerts(); } catch { } }, e => call('photoSaved', false, String(e && e.message || e)));
      return;
    }
    const file = new File([bytes], name, { type: 'image/jpeg' });
    offer(file, { image: true, title: 'Foto hecha con la marca de agua', button: 'Guardar en Fotos',
      done: (ok, why) => call('photoSaved', ok, why) });
  }
  /* (como Android 8.7.6) enviar la copia por WhatsApp u otra app: el mismo menú de compartir */
  function shareCopy(name, content) {
    offer(jsonFile(name, content), { title: 'Copia lista para enviar', button: 'Enviar', done: (ok, why) => call('shared', ok, why) });
  }

  /* --- (como Android 8.7.7) coordenadas en la foto: la ubicación solo se escucha con la cámara de la foto abierta.
     Un punto vale si su error es de 50 m o menos y tiene 15 s o menos al hacer la foto --- */
  let gWatch = null, gFix = null, gPerm = 'prompt';
  try { navigator.permissions && navigator.permissions.query({ name: 'geolocation' }).then(st => { gPerm = st.state; st.onchange = () => { gPerm = st.state; }; }).catch(() => { }); } catch { }
  const gpsOk = () => !!navigator.geolocation && gPerm === 'granted';
  function gps(on) {
    if (gWatch !== null) { try { navigator.geolocation.clearWatch(gWatch); } catch { } gWatch = null; }
    gFix = null;
    if (!on || !navigator.geolocation) return;
    gWatch = navigator.geolocation.watchPosition(p => {
      if (p.coords.accuracy > 50) return;
      if (!gFix || p.coords.accuracy <= gFix.acc || p.timestamp - gFix.t > 4000) gFix = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp };
    }, e => { if (e.code === 1) gPerm = 'denied'; }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  }
  function gpsAsk() {
    if (!navigator.geolocation) return later('gpsAsked', false);
    navigator.geolocation.getCurrentPosition(() => { gPerm = 'granted'; call('gpsAsked', true); },
      e => { if (e.code === 1) { gPerm = 'denied'; call('gpsAsked', false); } else { gPerm = 'granted'; call('gpsAsked', true); } },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }
  const gpsNow = () => gFix && Date.now() - gFix.t <= 15000 ? `${gFix.lat.toFixed(5)}, ${gFix.lon.toFixed(5)}` : '';

  function saveCopy(name, content, cb) {
    offer(jsonFile(name, content), { title: 'Copia de seguridad lista', button: 'Guardar en iCloud', done: (ok, why) => call(cb, ok, why) });
  }

  /* --- bloqueo del Archivo: Face ID / Touch ID (WebAuthn) y, de reserva, un PIN propio ---
     authDone(id, 1 = ok, 0 = cancelado o fallido) */
  const rnd = n => crypto.getRandomValues(new Uint8Array(n));
  const hex = u => [...new Uint8Array(u)].map(x => x.toString(16).padStart(2, '0')).join('');
  const unhex = s => new Uint8Array((s.match(/../g) || []).map(x => parseInt(x, 16)));
  async function pinHash(pin, salt) {
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' }, k, 256));
  }
  const hasBio = async () => { try { return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; } };
  async function bioCreate() {
    const c = await navigator.credentials.create({ publicKey: {
      rp: { name: 'Respaldo' }, user: { id: rnd(16), name: 'Respaldo', displayName: 'Respaldo (Archivo)' },
      challenge: rnd(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60000, attestation: 'none' } });
    localStorage.setItem('lockCred', hex(c.rawId));
  }
  async function bioGet() {
    const id = localStorage.getItem('lockCred'); if (!id) return false;
    await navigator.credentials.get({ publicKey: { challenge: rnd(32), allowCredentials: [{ type: 'public-key', id: unhex(id) }], userVerification: 'required', timeout: 60000 } });
    return true;
  }
  async function newPin() {
    for (;;) {
      const a = prompt('Elige un PIN para el Archivo (4 cifras o más). Sirve si Face ID falla.');
      if (a === null) return false;
      if (!/^\d{4,12}$/.test(a)) { alert('El PIN debe tener entre 4 y 12 cifras.'); continue; }
      const b = prompt('Repite el PIN');
      if (b === null) return false;
      if (a !== b) { alert('Los PIN no coinciden.'); continue; }
      const salt = rnd(16); localStorage.setItem('lockPin', JSON.stringify({ s: hex(salt), h: await pinHash(a, salt) }));
      return true;
    }
  }
  async function checkPin() {
    const p = JSON.parse(localStorage.getItem('lockPin') || 'null'); if (!p) return false;
    for (let i = 0; i < 3; i++) {
      const a = prompt(i ? 'PIN incorrecto. Vuelve a escribirlo' : 'PIN del Archivo');
      if (a === null) return false;
      if (await pinHash(a, unhex(p.s)) === p.h) return true;
    }
    return false;
  }
  let authBusy = false;
  async function auth(id) {
    if (authBusy) return later('authDone', id, 0);
    authBusy = true;
    let code = 0;
    try {
      const setting = localStorage.getItem('lock') !== 'on'; /* se está activando el bloqueo */
      if (setting || !localStorage.getItem('lockPin')) {
        /* al activar: primero Face ID (necesita el toque del usuario), luego el PIN de reserva */
        if (await hasBio()) { try { await bioCreate(); } catch { localStorage.removeItem('lockCred'); } }
        code = (await newPin()) ? 1 : 0;
      } else {
        let ok = false;
        if (localStorage.getItem('lockCred')) { try { ok = await bioGet(); } catch { ok = false; } }
        if (!ok) ok = await checkPin();
        code = ok ? 1 : 0;
      }
    } catch { code = 0; }
    authBusy = false;
    later('authDone', id, code);
  }

  /* --- buscar por voz --- */
  let rec = null;
  function listen() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { later('voiced', '', T('Usa el micrófono del teclado para dictar.')); setTimeout(() => document.getElementById('q')?.focus(), 50); return; }
    try { rec && rec.abort(); } catch { }
    let said = '', ended = false;
    rec = new SR(); rec.lang = window.LOC ? window.LOC() : 'es-ES'; rec.interimResults = false; rec.maxAlternatives = 1;
    rec.onresult = e => { said = e.results[0] && e.results[0][0] ? e.results[0][0].transcript : ''; };
    rec.onerror = e => { if (ended) return; ended = true; call('voiced', '', e.error === 'not-allowed' ? T('Permite el micrófono para buscar por voz.') : T('No se ha entendido. Prueba otra vez.')); };
    rec.onend = () => { if (ended) return; ended = true; call('voiced', said, said ? '' : T('No se ha entendido. Prueba otra vez.')); };
    try { rec.start(); } catch { ended = true; later('voiced', '', T('Usa el micrófono del teclado para dictar.')); }
  }

  /* --- color de la barra de arriba --- */
  function bars(light) {
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = light ? '#00665e' : '#012a1b';
  }

  window.Android = {
    copy, savePhoto,
    saveDownload: (name, content) => saveCopy(name, content, 'downloaded'),
    save: (name, content) => saveCopy(name, content, 'saved'),
    auth, listen, bars, bg() { }, shareCopy, gps, gpsOk, gpsAsk, gpsNow,
    ready() { },
    /* sin copia automática en Drive en iPhone */
    autoOff() { }, pickAuto() { later('autoPicked', false, 'no disponible en iPhone'); }, autoWrite() { later('autoDone', false, 'no disponible en iPhone'); }
  };

  /* --- teclado (1.0.2): nada se mueve; mientras está abierto, la barra de abajo se oculta ---
     (antes subía con el teclado y en iPhone daba saltos arriba y abajo) */
  const vv = window.visualViewport;
  if (vv) {
    let open = false;
    const kb = () => {
      const now = window.innerHeight - vv.height > 150;
      if (now !== open) { open = now; document.documentElement.classList.toggle('ioskb', now); }
    };
    vv.addEventListener('resize', kb);
  }
  /* alto de pantalla fijo: solo cambia si cambia el ancho (girar), no al desplazar ni con el teclado */
  let lastW = 0;
  const appvh = () => { if (window.innerWidth === lastW) return; lastW = window.innerWidth; document.documentElement.style.setProperty('--appvh', window.innerHeight + 'px'); };
  appvh(); addEventListener('resize', appvh);
  try { screen.orientation && screen.orientation.lock && screen.orientation.lock('portrait').catch(() => { }); } catch { }

  /* --- cámara (1.1.3): cada escaneo abre y cierra la cámara de verdad, como en Android ---
     (1.0.2–1.1.2 guardaban una copia abierta y el iPhone la seguía mostrando encendida en la Dynamic Island) */
  const md = navigator.mediaDevices;
  if (md && md.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    let granted = false, lastBtn = '', lastAt = 0;
    /* el último botón tocado (en iPhone los botones no se quedan con el foco) */
    document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('button[id]'); if (b) { lastBtn = b.id; lastAt = Date.now(); } }, true);
    md.getUserMedia = async c => {
      if (!c || !c.video || c.audio) return orig(c);
      try {
        const s = await orig(c); granted = true; sessionStorage.removeItem('camAgain');
        for (const t of s.getVideoTracks()) {
          /* parada desde el iPhone (Dynamic Island, llamada, Centro de control): el escáner se cierra en vez de quedarse congelado */
          t.addEventListener('ended', () => { if (window.stream === s || (typeof stream !== 'undefined' && stream === s)) { try { stopScan(); } catch { } sayIt('Cámara parada desde el iPhone. Toca para escanear otra vez.'); } });
        }
        return s;
      } catch (e) {
        /* el iPhone niega la cámara sin preguntar después de pararla desde la Dynamic Island: recargar una vez la vuelve a pedir */
        if (e && e.name === 'NotAllowedError' && granted && Date.now() - Number(sessionStorage.getItem('camAgain') || 0) > 60000) {
          sessionStorage.setItem('camAgain', String(Date.now()));
          if (lastBtn && Date.now() - lastAt < 3000) sessionStorage.setItem('camBtn', lastBtn);
          setTimeout(() => sayIt('Volviendo a pedir la cámara…'), 50); setTimeout(() => location.reload(), 900);
        }
        throw e;
      }
    };
    /* tras esa recarga, se vuelve a la pestaña y se toca el mismo botón */
    addEventListener('load', () => setTimeout(() => {
      const id = sessionStorage.getItem('camBtn'); sessionStorage.removeItem('camBtn'); if (!id) return;
      const b = document.getElementById(id), sec = b && b.closest('section[id]');
      const tab = sec && document.querySelector(`[data-tab="${sec.id}"]`); if (tab) tab.click();
      if (b) b.click();
    }, 1200));
  }

  /* --- que Safari no borre los datos, y funcionar sin internet --- */
  const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  window.IOS_STANDALONE = standalone;
  async function persist() {
    try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch { }
  }
  persist(); addEventListener('click', persist, { once: true });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (window.IOS_UPDATE && !reloading) { reloading = true; location.reload(); } });
    addEventListener('load', () => navigator.serviceWorker.register('sw.js').then(r => {
      window.IOS_REG = r;
      if (r.waiting && navigator.serviceWorker.controller) { const b = document.getElementById('iosUpd'); if (b) b.hidden = false; }
      r.addEventListener('updatefound', () => {
        const w = r.installing; if (!w) return;
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) {
            const b = document.getElementById('iosUpd'); if (b) b.hidden = false;
          }
        });
      });
    }).catch(() => { }));
  }

  /* --- ajustes propios de iPhone y aviso para instalarla --- */
  function setup() {
    const st = document.getElementById('storeState');
    if (st && navigator.storage && navigator.storage.persisted) navigator.storage.persisted().then(p => {
      st.textContent = T(p || standalone ? 'Datos protegidos: Safari no los borra mientras la app esté en la pantalla de inicio.' : '⚠ Añade la app a la pantalla de inicio para que Safari no borre los datos.');
    }).catch(() => { });
    const inst = document.getElementById('iosInstall');
    if (inst && !standalone && localStorage.getItem('installOff') !== '1') inst.hidden = false;
    const x = document.getElementById('iosInstallX'); if (x) x.onclick = () => { localStorage.setItem('installOff', '1'); inst.hidden = true; };
    const u = document.getElementById('iosUpd'); if (u) u.onclick = () => { const w = window.IOS_REG && window.IOS_REG.waiting; if (w) { window.IOS_UPDATE = true; w.postMessage('skip'); } else location.reload(); };
    const pm = document.getElementById('photoMode');
    if (pm) { pm.value = localStorage.getItem('photoMode') || 'app'; pm.onchange = e => localStorage.setItem('photoMode', e.target.value); }
    const pa = document.getElementById('photoAll'); if (pa) pa.onclick = saveAll;
    const pd = document.getElementById('photoDel'); if (pd) pd.onclick = async () => {
      if (!confirm('¿Borrar de la app las fotos que ya están en Fotos?')) return;
      try { await ptx('readwrite', st => { const r = st.openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return; if (c.value.saved) c.delete(); c.continue(); }; }); } catch { }
      sayIt(T('Fotos borradas de la app ✓')); photoCount();
    };
    const pc = document.getElementById('photoCard'); if (pc) pc.addEventListener('toggle', () => { if (pc.open) { photoCount(); prepare().catch(() => { }); } });
    tidyPhotos().then(photoCount).then(() => { try { pending && typeof alerts === 'function' && alerts(); } catch { } });
    const r = document.getElementById('remind');
    if (r) { r.value = localStorage.getItem('remind') || '1'; r.onchange = e => { localStorage.setItem('remind', e.target.value); try { window.alertsNow && window.alertsNow(); } catch { } }; }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup); else setup();
})();
