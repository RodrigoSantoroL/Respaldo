'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const enc = new TextEncoder(), dec = new TextDecoder();
/* (8.6.7) si el WebView lo trae, base64 lo hace el propio navegador, mucho más rápido; si no, como siempre */
const b64 = u => {
  const a = new Uint8Array(u); if (a.toBase64) return a.toBase64(); let s = '';
  for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode.apply(null, a.subarray(i, i + 32768));
  return btoa(s);
};
/* bucle simple: mucho más rápido que Uint8Array.from con función (se nota al abrir con miles de entregas) */
const unb64 = s => { if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s); const t = atob(s), a = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i); return a; };
const TABS = ['new', 'quick', 'all', 'pudo', 'pickup', 'cfg'];
var pkOn = false, pkData = false; /* PickUp listo (se define más abajo) y entregas ya leídas */
let db, key, records = [], company = '', who = 'Titular', freeId = false, stream = null;

/* --- almacenamiento --- */
const open = () => new Promise((ok, ko) => {
  const r = indexedDB.open('respaldo', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('meta'); r.result.createObjectStore('rec', { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
});
const tx = (store, mode, fn) => new Promise((ok, ko) => {
  const t = db.transaction(store, mode), r = fn(t.objectStore(store));
  t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => ko(t.error);
});

/* --- cifrado --- */
async function derive(pin, s) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: s, iterations: 600000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(obj, k = key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(JSON.stringify(obj)));
  return { iv: b64(iv), data: b64(data) };
}
const unseal = async (box, k = key) =>
  JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, k, unb64(box.data))));

/* iPhone: la web es pública, así que las copias se cifran con una contraseña tuya (se pide la primera vez
   y queda guardada cifrada en este móvil). Para restaurar en otro móvil hace falta esa contraseña. */
let bpass = null;
async function savedPass() {
  if (bpass) return bpass;
  try { const b = await tx('meta', 'readonly', s => s.get('bpass')); if (b) bpass = (await unseal(b)).p; } catch { }
  return bpass;
}
async function backupPass(fresh) {
  if (!fresh && await savedPass()) return bpass;
  for (;;) {
    const a = prompt('Elige una contraseña para tus copias de seguridad (6 caracteres o más). Apúntala: sin ella no se puede restaurar la copia en otro móvil.');
    if (a === null) throw 'sin contraseña';
    if (a.length < 6) { alert('La contraseña debe tener 6 caracteres o más.'); continue; }
    const b = prompt('Repite la contraseña');
    if (b === null) throw 'sin contraseña';
    if (a !== b) { alert('Las contraseñas no coinciden.'); continue; }
    const box = await seal({ p: a }); await tx('meta', 'readwrite', s => s.put(box, 'bpass'));
    return bpass = a;
  }
}
/* (8.6.0) la copia lleva también los resúmenes, para no perder los de los días ya borrados al cambiar de móvil */
const copyJson = async () => {
  const p = await backupPass(), salt = crypto.getRandomValues(new Uint8Array(16)), k = await derive(p, salt);
  return JSON.stringify({ app: 'respaldo', v: 3, ios: 1, salt: b64(salt), box: await seal(records, k), sums: await seal(syncSums(), k) });
};

/* --- DNI / NIE --- */
function checkId(v) {
  const m = v.match(/^([XYZ]?)(\d+)([A-Z]?)$/);
  if (!m || m[2].length !== (m[1] ? 7 : 8)) return null;
  const n = Number((m[1] ? 'XYZ'.indexOf(m[1]) : '') + m[2]);
  const letter = 'TRWAGMYFPDXBNJZSQVHLCKE'[n % 23];
  return { full: m[1] + m[2] + letter, ok: !m[3] || m[3] === letter, typed: !!m[3] };
}

/* --- arranque: clave interna del móvil, sin PIN --- */
async function start() {
  try {
    db = await open();
    key = await tx('meta', 'readonly', s => s.get('key'));
    if (!key) {
      key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await tx('meta', 'readwrite', s => s.put(key, 'key'));
    }
    records = [];
    /* (8.5.4) por tandas de 700: mientras se descifra una tanda ya se está leyendo la siguiente (mismo orden que antes) */
    const bad = () => { say('Hay una entrega que no se puede leer.'); return null; };
    const part = after => tx('rec', 'readonly', s => s.getAll(after == null ? null : IDBKeyRange.lowerBound(after, true), 700));
    for (let next = part(null); ;) {
      const chunk = await next; if (!chunk.length) break;
      next = chunk.length < 700 ? Promise.resolve([]) : part(chunk[chunk.length - 1].id);
      for (let i = 0; i < chunk.length; i += 250)
        for (const r of await Promise.all(chunk.slice(i, i + 250).map(r => unseal(r).then(o => (o.id = r.id, o), bad)))) if (r) records.push(r);
    }
    await purge(); auto = await tx('meta', 'readonly', s => s.get('auto')) || null;
    if (auto && auto.v !== 2) { auto = { v: 2 }; await tx('meta', 'readwrite', s => s.put(auto, 'auto')); setDirty(true); } pkData = true; if (pkOn) pkTidy(); render(); alerts(); autoView(); flush(); warmSearch(); OCR_EAGER && getOcr(); await restoreDraft(); window.Android?.ready?.();
  } catch { say('ERROR: no se han podido abrir los datos.'); }
}

/* --- entregas --- */
const getDays = () => Number(localStorage.getItem('days')) || 90;
async function purge() {
  const limit = Date.now() - getDays() * 864e5, old = records.filter(r => r.at < limit);
  if (old.length) syncSums(); /* antes de borrarlas, su resumen queda guardado */
  if (old.length) await tx('rec', 'readwrite', s => { for (const r of old) s.delete(r.id); }); /* una sola escritura, no una por entrega */
  records = records.filter(r => r.at >= limit);
}
/* borrar una entrega a mano; el resumen de su día se rehace sin ella */
async function dropRec(r) {
  try { await tx('rec', 'readwrite', s => s.delete(r.id)); } catch { return say('ERROR: no se ha borrado.'); }
  records = records.filter(x => x.id !== r.id); dropSum(r.at); changed(); render();
}
let sayT = 0;
/* (8.6.4) con letra blanca solo lo que confirma o informa; lo que no esté aquí es un fallo o algo que falta y sale con la letra roja y ⚠ */
const sayOk = t => /✓$|…$| copiado$|^(Etiqueta leída|Encuadra la etiqueta|Restauradas |Otras zonas guardadas|Códigos postales guardados|Lista de calles guardada|Pick up borrado)/.test(t);
const say = t => {
  $('#msg').classList.toggle('bad', !!t && !sayOk(t)); $('#msg').classList.toggle('long', !!t && t.length > 72); $('#msg').textContent = t; clearTimeout(sayT);
  if (t && !/ERROR|FALL|NO |…$/.test(t)) sayT = setTimeout(() => { $('#msg').textContent = ''; }, 4500);
};
async function save() {
  const code = $('#code').value.trim();
  let dni = $('#dni').value.toUpperCase().replace(/[\s.-]/g, '');
  if (!code) return say('Falta el nº de seguimiento.');
  if (!dni) return say('Falta el documento.');
  if (!freeId) {
    const c = checkId(dni);
    if (!c) return say('DNI incompleto. Si es otro documento, pulsa "No es DNI/NIE".');
    if (!c.ok) return say('La letra no cuadra: revisa el DNI.');
    dni = c.full;
  }
  if (records.some(r => r.code === code || r.extra?.includes(code) || r.pudo?.codes.includes(code)) && !confirm('Ese seguimiento ya está guardado. ¿Guardar otra vez?')) return;
  const rec = { code, dni, who, company, name: who === 'Titular' ? '' : $('#name').value.trim(), address: $('#address').value.trim(), addressee: $('#addressee').value.trim(), at: Date.now(),
    letterCalc: !freeId && !checkId($('#dni').value.toUpperCase().replace(/[\s.-]/g, '')).typed, ...(extras.length ? { extra: extras.filter(x => x !== code) } : {}) };
  const id = crypto.randomUUID();
  const box = await seal(rec);
  await tx('rec', 'readwrite', s => s.put({ id, ...box }));
  records.push({ ...rec, id }); changed();
  if (job && job.code === code) { job.saved = id; job = null; }
  $('#code').value = $('#dni').value = $('#name').value = $('#address').value = $('#addressee').value = ''; $('#codes').replaceChildren(); $('#names2').replaceChildren(); extras = []; extrasView(); dupView();
  setWho('Titular'); setFree(false); navigator.vibrate?.(80); try { Android.copy(rec.dni); say('Guardado ✓ · DNI copiado'); } catch { say('Guardado ✓'); } preview(); render(); saveDraft();
}

/* --- entrada rápida: solo nombre y documento, a mano --- */
async function saveQuick() {
  const addressee = $('#fname').value.trim();
  let dni = $('#fdni').value.toUpperCase().replace(/[\s.-]/g, '');
  if (!addressee) return say('Falta el nombre.');
  if (!dni) return say('Falta el documento.');
  const c = checkId(dni);
  if (c && !c.ok) return say('La letra no cuadra: revisa el DNI.');
  if (!c && !confirm('No parece un DNI/NIE completo. ¿Guardar así?')) return;
  const code = $('#fcode').value.trim();
  if (code && records.some(r => r.code === code || r.extra?.includes(code) || r.pudo?.codes.includes(code)) && !confirm('Esa referencia ya está guardada. ¿Guardar otra vez?')) return;
  const det = $('#fdetails').value.trim();
  const rec = { code, dni: c ? c.full : dni, who: 'Titular', company, name: '', address: '', addressee, ...(det ? { details: det } : {}), at: Date.now(), letterCalc: !!c && !c.typed };
  const id = crypto.randomUUID(), box = await seal(rec);
  await tx('rec', 'readwrite', s => s.put({ id, ...box }));
  records.push({ ...rec, id }); changed();
  $('#fcode').value = $('#fname').value = $('#fdetails').value = $('#fdni').value = ''; $('#fletter').textContent = ''; fdupView();
  navigator.vibrate?.(80); try { Android.copy(rec.dni); say('Guardado ✓ · DNI copiado'); } catch { say('Guardado ✓'); } render(); saveDraft(); $('#fname').focus();
}

/* --- proveedor según el formato del código (solo si encaja con claridad; si no, nada) --- */
const PROV = [
  [/^TBA\d{12}$|^534\d{15}$/, 'Amazon'], [/^[A-Z]\d{14}$/, 'Shein'], [/^\d{8}[A-Z]\d{6}$/, "mS2"], [/^FC\d{9}ES$/, 'Fnac'],
  [/^1055\d{10}$/, 'Baterías online'], [/^0034\d{15}$/, 'Rituals'], [/^61\d{11}$/, 'iMile'], [/^3500\d{14}$/, 'Primor'],
  [/^584\d{6}$/, 'THG'], [/^601\d{6}$/, 'Maersk'],
  [/^B\d{11}$/, 'Bodeboca'], [/^399\d{17}$/, 'Lefties'], [/^\d{10}-\d{10}$/, 'Forum Sport'], [/^9450\d{19}$/, 'MediaMarkt'], [/^9451\d{12}$|^394\d{13}$/, 'Sephora'],
  /* InterFlora (va por Paack): 20 cifras, 3151138030 + nº de pedido de 10 (etiqueta real: 31511380301105587593) */
  [/^3151138030\d{10}$/, 'InterFlora']
];
function prov(code) { const c = String(code || '').trim(); for (const [re, n] of PROV) if (re.test(c)) return n; return ''; }
/* Amazon: si el código de barras está dañado, el QR de la esquina lleva el mismo número dentro; se saca de ahí */
const AZIN = /TBA\d{12}(?!\d)|(?<!\d)534\d{15}(?!\d)/;
/* (8.6.5) códigos que nunca son el de la entrega: el del producto (GS1 «(01)…»), enlaces web y los internos de Amazon («SUXH6K7qWC_001_v») */
const junkCode = t => /^\(01\)|^01\d{14}$|^https?:|^www\.|_\d{3}_v$/i.test(t.trim());
function amzQr(list) {
  list = list.filter(f => !junkCode(f.text));
  for (const f of list) { const t = f.text.trim(); if (t.length > 15 && !prov(t)) { const m = t.match(AZIN); if (m) f.text = m[0]; } }
  /* etiqueta de Amazon: solo valen el código de barras y el cuadrado de arriba a la derecha (llevan el número de Amazon).
     Los cuadrados de abajo (una fila de 3 o 4 Data Matrix) son internos de Amazon y no se guardan nunca */
  const az = f => prov(f.text.trim()) === 'Amazon';
  if (list.some(az)) return list.filter(az);
  if (list.filter(f => /DataMatrix/i.test(f.format)).length >= 3) return list.filter(f => !/DataMatrix/i.test(f.format));
  return list;
}
const who1 = r => r.company || (r.pudo ? '' : prov(r.code));

/* --- vista --- */
/* cifra grande con su texto al lado; si no hay nada, un aviso */
function bigCount(el, n, txt, none) {
  el.classList.toggle('cnt', !!n); el.classList.toggle('none', !n);
  if (!n) { el.textContent = none; return; }
  const b = document.createElement('b'); b.textContent = n; el.replaceChildren(b, txt);
}
const fmt = t => { const d = new Date(t), p = n => (n < 10 ? '0' : '') + n; return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`; };
const text = r => `${who1(r) ? who1(r) + ' · ' : ''}${r.code || 'Entrada rápida'}${r.extra?.length ? '\nMás referencias: ' + r.extra.join(', ') : ''}${r.addressee ? '\nPara: ' + r.addressee : ''}${r.details ? '\nDetalles: ' + r.details : ''}${r.address ? '\n' + r.address : ''}\nEntregado: ${fmt(r.at)}\nRecibe: ${r.who}${r.name ? ' – ' + r.name : ''}\nDocumento: ${r.dni}${r.letterCalc ? ' (letra calculada)' : ''}${r.edited ? '\nEditado: ' + fmt(r.edited) : ''}`;
const opened = new Set();
function button(label, fn) {
  const b = document.createElement('button'); b.textContent = label;
  b.onclick = e => { e.stopPropagation(); fn(); }; return b;
}
const good = b => { b.className = 'good'; return b; };
const danger = b => {
  b.className = 'danger';
  b.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>');
  return b;
};
const maskId = d => { const s = String(d || ''); return s.length > 4 ? '*'.repeat(s.length - 4) + s.slice(-4) : s; };
const copyText = (t, what) => { Android.copy(t); say(what + ' copiado'); };
function card(r) {
  if (r.pudo) return pudoCard(r);
  const d = document.createElement('div'); d.className = 'item';
  const p = document.createElement('div'); p.className = 'info';
  const line = (cls, t) => { if (!t) return; const x = document.createElement('div'); x.className = cls; x.textContent = t; p.append(x); };
  { const x = document.createElement('div'), pv = who1(r); x.className = 'meta';
    if (pv) { const s = document.createElement('span'); s.className = 'prov'; s.textContent = pv; x.append(s, ' · '); }
    x.append(r.code || 'Entrada rápida'); p.append(x); }
  line('who', r.addressee);
  line('meta', r.details ? 'Detalles: ' + r.details : '');
  line('addr', r.address);
  const idr = document.createElement('div'); idr.className = 'idrow';
  /* el DNI se ve con asteriscos (solo las 4 últimas); al pulsarlo se copia entero */
  { const x = document.createElement('div'); x.className = 'doc dnimask'; x.setAttribute('role', 'button'); x.title = 'Toca para copiar el DNI';
    x.textContent = maskId(r.dni); if (r.letterCalc) { const s = document.createElement('small'); s.textContent = '(letra calculada)'; x.append(s); }
    x.onclick = e => { e.stopPropagation(); copyText(r.dni, 'DNI'); }; idr.append(x, good(button('Copiar DNI', () => copyText(r.dni, 'DNI')))); }
  if (r.extra?.length) line('meta', `+${r.extra.length} referencia${r.extra.length > 1 ? 's' : ''}: ${r.extra.join(', ')}`);
  line('meta', `${fmt(r.at)} · Recibe: ${r.who}${r.name ? ' – ' + r.name : ''}`);
  line('meta', r.edited ? 'Editado: ' + fmt(r.edited) : '');
  const hint = document.createElement('small');
  const more = document.createElement('div');
  const row = (...n) => { const x = document.createElement('div'); x.className = 'row actions'; x.append(...n); return x; };
  /* las opciones se crean la primera vez que se abren: el Archivo se pinta más rápido */
  const build = () => { if (!more.childElementCount) more.append(
    row(button('Copiar todo', () => copyText(text(r), 'Texto')), ...(r.code ? [button('Copiar seguimiento', () => copyText(r.code, 'Seguimiento'))] : [])),
    row(button('Editar', () => edit(r)), ...(r.address ? [button('Copiar dirección', () => copyText(r.address, 'Dirección'))] : []), ...(r.addressee ? [button('Copiar destinatario', () => copyText(r.addressee, 'Destinatario'))] : []), ...(r.name ? [button('Copiar nombre', () => copyText(r.name, 'Nombre'))] : []), danger(button('Borrar', async () => {
      if (!confirm('¿Borrar esta entrega?')) return;
      await dropRec(r);
    })))); };
  const show = () => { if (opened.has(r.id)) build(); more.hidden = !opened.has(r.id); hint.textContent = more.hidden ? 'Toca para más opciones ▾' : 'Cerrar opciones ▴'; };
  d.onclick = () => { opened.has(r.id) ? opened.delete(r.id) : opened.add(r.id); show(); };
  show(); d.append(p, idr, hint, more); return d;
}
/* --- frase motivadora bajo el contador de hoy (compara con el día anterior a la misma hora) --- */
const MOT = {
  es: {
    up: ['¡{d} más que {when}! 💪', '¡Vas {d} por delante de {when}! 🚀', '{d} más que {when}. ¡Qué ritmo, crack! 🔥', '¡Vas volando! {d} más que {when} ⚡', '¡{d} de ventaja sobre {when}! Sigue así 👏', '¡Día fuerte! {d} más que {when} 🏆', '¡Menudo ritmo! Ya llevas {d} más que {when} 😎'],
    eq: ['igual que {when}. ¡A por una más!', 'empate con {when}. ¡Una más y lo superas! 😉', 'mismo ritmo que {when}. ¡Tú puedes! 💪'],
    down: ['{m} menos que {when} ({p}). ¡Puedes alcanzarlo!', 'te faltan {m} para igualar {when} ({p}). ¡Ánimo! 💪', '{when} llevabas {p}. ¡Con {m} más lo igualas! 🙌', '{m} menos que {when}, pero queda día por delante. ¡Vas a remontar! 🚚', 'poco a poco: {m} para llegar a {when} ({p}). ¡Sin prisa pero sin pausa! 🐢'],
    start: ['{when} llevabas {p}. ¡A por ellas! 🚀', 'arrancamos: {when} ya tenías {p}. ¡Vamos! 💪'],
    word: { one: 'entrega', many: 'entregas', today: 'Hoy', yest: 'ayer', the: 'el', here: 'a esta hora' }
  },
  gl: {
    up: ['{d} máis ca {when}! 💪', 'Vas {d} por diante de {when}! 🚀', '{d} máis ca {when}. Vaia ritmo, crack! 🔥', 'Vas voando! {d} máis ca {when} ⚡', '{d} de vantaxe sobre {when}! Segue así 👏', 'Día forte! {d} máis ca {when} 🏆', 'Vaia ritmo! Xa levas {d} máis ca {when} 😎'],
    eq: ['igual ca {when}. A por unha máis!', 'empate con {when}. Unha máis e superalo! 😉', 'mesmo ritmo ca {when}. Ti podes! 💪'],
    down: ['{m} menos ca {when} ({p}). Podes alcanzalo!', 'fáltanche {m} para igualar {when} ({p}). Ánimo! 💪', '{when} levabas {p}. Con {m} máis igualalo! 🙌', '{m} menos ca {when}, pero aínda queda día. Vas remontar! 🚚', 'pouco a pouco: {m} para chegar a {when} ({p}). Sen présa pero sen pausa! 🐢'],
    start: ['{when} levabas {p}. A por elas! 🚀', 'arrancamos: {when} xa tiñas {p}. Veña! 💪'],
    word: { one: 'entrega', many: 'entregas', today: 'Hoxe', yest: 'onte', the: 'o', here: 'a esta hora' }
  }
};
function todayText() {
  const M = MOT[LANG], W = M.word, w = r => r.pudo ? r.pudo.codes.length : 1, by = {}, tod = t => t - new Date(t).setHours(0, 0, 0, 0);
  for (const r of records) { const k = memoOf(r).day; by[k] = (by[k] || 0) + w(r); }
  const today = dayKey(Date.now()), n = by[today] || 0, base = `${W.today}: ${n} ${n === 1 ? W.one : W.many}`;
  const prevKey = Object.keys(by).filter(k => k < today).sort().pop();
  if (!prevKey) return base;
  const now = tod(Date.now());
  const p = records.reduce((a, r) => a + (memoOf(r).day === prevKey && tod(r.at) <= now ? w(r) : 0), 0);
  if (!p && !n) return base;
  const y = new Date(); y.setDate(y.getDate() - 1);
  const when = (prevKey === dayKey(y) ? W.yest : `${W.the} ${D(prevKey + 'T12:00', 'wd')}`) + ' ' + W.here;
  const d = n - p, list = !n ? M.start : d > 0 ? M.up : d === 0 ? M.eq : M.down;
  /* la frase cambia con el número de entregas, pero no parpadea al repintar */
  let h = 0; for (const c of `${today}:${n}`) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const msg = list[h % list.length].replace(/\{d\}/g, d).replace(/\{m\}/g, -d).replace(/\{p\}/g, p).replace(/\{when\}/g, when);
  return `${base} · ${msg}`;
}
/* caché por entrega (las ediciones crean un objeto nuevo, así que se renueva sola) */
const memo = new WeakMap();
const plainT = t => t.normalize('NFD').replace(/[\u0300-\u036f\s]/g, '').toLowerCase();
const memoOf = r => { let m = memo.get(r); if (!m) memo.set(r, m = { day: dayKey(r.at) }); return m; };
const two = n => (n < 10 ? '0' : '') + n;
const fastFmt = t => { const d = new Date(t); return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}, ${two(d.getHours())}:${two(d.getMinutes())}`; };
const hay = r => memoOf(r).s ??= plainT(`${r.code} ${who1(r)} ${(r.extra || []).join(' ')} ${r.dni} ${r.name} ${r.addressee || ''} ${r.details || ''} ${r.address || ''} ${fastFmt(r.at)}`);
/* con el móvil en reposo se prepara el texto de búsqueda para que la primera búsqueda sea instantánea */
function warmSearch() {
  const todo = records.filter(r => !memoOf(r).s); let i = 0;
  /* después, también en reposo: la lista ordenada del Archivo y lo que usa la lectura de etiquetas
     (nombres de tus clientes y calles por código postal). Así ni el Archivo ni la primera etiqueta esperan */
  const later = [() => sortedRecords(), () => knownList(), () => spHistory(), () => fixNames('')];
  const step = dl => {
    while (i < todo.length && (!dl || dl.timeRemaining() > 4)) hay(todo[i++]);
    if (i >= todo.length && later.length) later.shift()();
    if (i < todo.length || later.length) (window.requestIdleCallback || setTimeout)(step);
  };
  (window.requestIdleCallback || setTimeout)(step);
}
const newest = (a, b) => b.at - a.at;
/* lista ordenada (más recientes primero) guardada mientras no cambien las entregas */
let byNew = null, byNewOf = null, byNewLen = -1;
const sortedRecords = () => {
  if (byNewOf !== records || byNewLen !== records.length) { byNew = [...records].sort(newest); byNewOf = records; byNewLen = records.length; }
  return byNew;
};
function render() {
  const q = plainT($('#q').value.trim());
  if (!$('#all').hidden && !q) renderAll(); /* (8.6.7) buscando, la lista por días no se ve: no se rehace hasta borrar la búsqueda */
  $('#today').textContent = todayText();
  $('#total').hidden = $('#list').hidden = !!q;
  if (q) {
    const out = []; /* las más recientes primero, parando al llegar a 50 */
    for (const r of sortedRecords()) { if (hay(r).includes(q) && out.push(r) >= 50) break; }
    $('#results').replaceChildren(...out.map(card));
    if (!out.length) $('#results').textContent = 'Sin resultados.';
    else if (out.length >= 50) $('#results').append(Object.assign(document.createElement('p'), { className: 'help', textContent: 'Solo se ven las 50 más recientes. Escribe algo más para afinar.' }));
  } else $('#results').replaceChildren();
  const lastB = Math.max(Number(localStorage.getItem('backup')), Number(localStorage.getItem('autoAt')));
  $('#info').textContent = `${records.length} entregas guardadas. Última copia: ${lastB ? fmt(lastB) : 'nunca'}.`;
  $('#days').value = getDays();
  if (pkOn) pkView();
}

/* --- archivo: todas las entregas agrupadas por días; cada día se despliega al pulsar encima --- */
const openDays = new Set();
function renderAll() {
  const sorted = sortedRecords(), perDay = new Map(), nodes = [];
  for (const r of sorted) { const k = memoOf(r).day; (perDay.get(k) || perDay.set(k, []).get(k)).push(r); }
  for (const [k, rs] of perDay) {
    const open = openDays.has(k), t = document.createElement('h3');
    t.className = 'day'; t.setAttribute('role', 'button'); t.tabIndex = 0; t.setAttribute('aria-expanded', open);
    const head = o => `${o ? '▾' : '▸'} ${D(rs[0].at, 'full')} · ${rs.length}`;
    t.textContent = head(open);
    /* (8.6.7) al abrir o cerrar un día solo se tocan sus tarjetas; los demás días abiertos se quedan como están */
    const toggle = () => {
      const o = !openDays.has(k); o ? openDays.add(k) : openDays.delete(k);
      t.setAttribute('aria-expanded', o); t.textContent = head(o);
      if (o) return t.after(...rs.map(card));
      while (t.nextSibling && !t.nextSibling.classList.contains('day')) t.nextSibling.remove();
    };
    t.onclick = toggle; t.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
    nodes.push(t);
    if (open) for (const r of rs) nodes.push(card(r));
  }
  $('#list').replaceChildren(...nodes);
  bigCount($('#total'), sorted.length, ' entregas guardadas', 'Todavía no hay entregas.');
}

/* --- editar (se conserva la fecha de entrega y queda anotado el cambio) --- */
let editing = null;
function edit(r) {
  editing = r;
  $('#eco').value = r.company; $('#ecode').value = r.code; $('#edni').value = r.dni; $('#ewho').value = r.who; $('#ename').value = r.name; $('#eaddr').value = r.address || ''; $('#eadd').value = r.addressee || ''; $('#edetails').value = r.details || '';
  $('#emsg').textContent = ''; $('#editor').hidden = false; epreview();
}
/* letra del DNI/NIE mientras se corrige; si no cuadra, un toque pone la correcta */
function epreview() {
  const c = checkId($('#edni').value.toUpperCase().replace(/[\s.-]/g, '')), el = $('#eletter');
  el.classList.toggle('bad', !!c && !c.ok);
  el.textContent = !c ? '' : c.ok ? c.full : `La letra no cuadra: toca para poner ${c.full}`;
  el.onclick = c && !c.ok ? () => { $('#edni').value = c.full; $('#emsg').textContent = ''; epreview(); } : null;
}
const closeEdit = () => { editing = null; $('#editor').hidden = true; };
async function saveEdit() {
  const old = editing; if (!old) return;
  const code = $('#ecode').value.trim();
  let dni = $('#edni').value.toUpperCase().replace(/[\s.-]/g, ''), letterCalc = false;
  if ((!code && old.code) || !dni) return $('#emsg').textContent = 'Faltan el seguimiento o el documento.';
  const c = checkId(dni);
  if (c && !c.ok) return $('#emsg').textContent = 'La letra no cuadra: revisa el DNI.';
  if (c) { letterCalc = dni === old.dni ? old.letterCalc : !c.typed; dni = c.full; }
  else if (/^[XYZ]?\d+[A-Z]?$/.test(dni) && !confirm('No parece un DNI/NIE completo. ¿Guardar así?')) return;
  const { id, ...rest } = old;
  const rec = { ...rest, code, dni, letterCalc, company: $('#eco').value, who: $('#ewho').value, name: $('#ename').value.trim(), address: $('#eaddr').value.trim(), addressee: $('#eadd').value.trim(), details: $('#edetails').value.trim() };
  if (!rec.details && !old.details) delete rec.details;
  if (['code', 'dni', 'company', 'who', 'name', 'address', 'addressee', 'details'].every(k => rec[k] === (old[k] ?? ''))) return closeEdit();
  rec.edited = Date.now();
  const box = await seal(rec);
  await tx('rec', 'readwrite', s => s.put({ id, ...box }));
  records = records.map(x => x.id === id ? { ...rec, id } : x);
  closeEdit(); changed(); render(); say('Cambios guardados ✓');
}

/* --- copia automática: la app reescribe el archivo elegido en Drive --- */
let auto = null, timer = 0, writing = false, manualCopy = false, dirty = localStorage.getItem('dirty') === '1';
function setDirty(v) { dirty = v; localStorage.setItem('dirty', v ? '1' : '0'); }
function changed() {
  if (!auto) return;
  setDirty(true); schedule(); autoView();
}
const freq = () => Number(localStorage.getItem('freq') ?? 0);
function schedule() {
  clearTimeout(timer);
  if (!auto || !dirty || freq() < 0) return;
  const wait = freq() ? Number(localStorage.getItem('autoAt') || 0) + freq() * 60000 - Date.now() : 30000;
  timer = setTimeout(flush, Math.max(5000, wait));
}
/* sin "force" respeta la frecuencia elegida */
async function flush(force) {
  if (!auto || writing || !dirty || !records.length) return;
  if (force !== true && (freq() < 0 || (freq() && Date.now() - Number(localStorage.getItem('autoAt') || 0) < freq() * 60000))) return schedule();
  clearTimeout(timer);
  writing = true; setDirty(false);
  /* preparar la copia (todas las entregas cifradas) lleva un momento: se espera a que el móvil esté libre
     (como mucho 2 s) para no dar tirones mientras escaneas o escribes. Al salir de la app se hace al momento */
  if (!document.hidden && window.requestIdleCallback) await new Promise(r => requestIdleCallback(r, { timeout: 2000 }));
  try { Android.autoWrite(await copyJson()); } catch { window.autoDone(false); }
}
window.autoDone = (ok, why) => {
  writing = false;
  localStorage.setItem('autoError', ok ? '' : '1');
  if (ok) { localStorage.setItem('autoAt', Date.now()); schedule(); if (manualCopy) say('Copia en Drive hecha ✓'); }
  else { setDirty(true); say(`La copia en Drive ha FALLADO (${why || 'error desconocido'}).`); }
  note(ok ? 'Copia automática escrita ✓' : `La copia automática ha fallado (${why || 'error desconocido'}).`);
  manualCopy = false; render(); autoView(); alerts();
};
function autoView() {
  const at = Number(localStorage.getItem('autoAt')), bad = localStorage.getItem('autoError') === '1';
  $('#autoInfo').textContent = !auto ? 'Desactivada.' :
    `${bad ? '⚠ La última copia falló. ' : ''}Última escritura: ${at ? fmt(at) : 'ninguna'}.${dirty ? ' Hay cambios pendientes.' : ''}`;
  $('#autoOn').textContent = auto ? 'Cambiar archivo' : 'Activar';
  $('#autoNow').hidden = $('#autoOff').hidden = $('#freq').hidden = !auto;
}
async function autoOn() {
  localStorage.setItem('picking', '1'); /* sobrevive si Android cierra la app mientras eliges */
  Android.pickAuto('respaldo-automatico.json', await copyJson());
}
window.autoPicked = async (ok, why) => {
  const asked = localStorage.getItem('picking') === '1'; localStorage.removeItem('picking');
  if (!ok || !asked) { const t = `No se ha activado (${why || 'sin motivo'}). Prueba a elegir Drive otra vez.`; note(t); return say(t); }
  auto = { v: 2 };
  await tx('meta', 'readwrite', s => s.put(auto, 'auto'));
  setDirty(false); window.autoDone(true); say('Copia automática activada ✓');
};
async function autoOff() {
  if (!confirm('¿Desactivar la copia automática? El archivo de Drive no se borra.')) return;
  auto = null; clearTimeout(timer); setDirty(false); localStorage.removeItem('autoAt'); localStorage.removeItem('autoError');
  await tx('meta', 'readwrite', s => s.delete('auto')); Android.autoOff(); autoView();
}


/* --- avisos de seguridad: copia de seguridad atrasada y entregas a punto de borrarse --- */
function alerts() {
  const box = $('#alert'), now = Date.now(), lines = [], today = new Date().toDateString();
  if (records.length && localStorage.getItem('alertOff') !== today) {
    const last = Math.max(Number(localStorage.getItem('backup')) || 0, auto ? Number(localStorage.getItem('autoAt')) || 0 : 0);
    if (auto && localStorage.getItem('autoError') === '1') lines.push('⚠ La copia automática de Drive ha fallado.');
    else if (last) { const d = Math.floor((now - last) / 864e5); const every = Number(localStorage.getItem('remind') ?? 1); if (every > 0 && d >= every) lines.push(`⚠ Llevas ${d} días sin copia de seguridad.`); }
    else if (records.reduce((m, r) => Math.min(m, r.at), now) < now - 864e5) lines.push('⚠ Aún no has hecho ninguna copia de seguridad.');
    const limit = now - (getDays() - 7) * 864e5, n = records.reduce((c, r) => c + (r.at < limit), 0);
    if (n) lines.push(`⚠ ${n} ${n === 1 ? 'entrega se borrará' : 'entregas se borrarán'} en menos de 7 días (límite: ${getDays()} días). Súbelo en Ajustes.`);
  }
  try { if (localStorage.getItem('alertOff') !== today) lines.push(...(window.iosAlerts?.() || [])); } catch { }
  box.replaceChildren(); box.hidden = !lines.length;
  if (!lines.length) return;
  const t = document.createElement('div'); t.className = 'at';
  for (const l of lines) { const x = document.createElement('div'); x.textContent = l; t.append(x); }
  t.onclick = () => $('[data-tab=cfg]').click();
  const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', 'Ocultar hoy'); b.textContent = '✕';
  b.onclick = () => { localStorage.setItem('alertOff', today); alerts(); };
  box.append(t, b);
}
window.alertsNow = () => { localStorage.removeItem('alertOff'); alerts(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) { alerts(); if (pkData) $('#today').textContent = todayText(); } }); /* al volver otro día, «Hoy» ya es el nuevo día */

/* --- apariencia y limpiar --- */
function setTheme(t) { document.documentElement.classList.toggle('light', t === 'light'); try { window.Android?.bars?.(t === 'light'); window.Android?.bg?.(t === 'light'); } catch {} localStorage.setItem('theme', t); $('#theme').value = t; }
/* borrador: lo escrito y no guardado sobrevive a cambiar de app o a que Android cierre esta */
const DRAFT = ['code', 'dni', 'name', 'address', 'addressee', 'fname', 'fdni', 'fcode', 'fdetails'];
let draftTurn = 0, draftTimer = 0;
async function saveDraft() {
  const turn = ++draftTurn, d = Object.fromEntries(DRAFT.map(k => [k, $('#' + k).value]));
  if (!DRAFT.some(k => d[k].trim())) return localStorage.removeItem('draft');
  d.who = who; d.company = company; d.free = freeId; d.tab = $$('[data-tab]').find(b => b.classList.contains('on'))?.dataset.tab;
  try { const box = await seal(d); if (turn === draftTurn) localStorage.setItem('draft', JSON.stringify(box)); } catch { }
}
const draftSoon = () => { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 400); };
async function restoreDraft() {
  try {
    const raw = localStorage.getItem('draft'); if (!raw) return;
    const d = await unseal(JSON.parse(raw));
    if (DRAFT.some(k => $('#' + k).value)) return;
    for (const k of DRAFT) $('#' + k).value = d[k] || '';
    company = d.company || company; pick('co', company); setWho(d.who || 'Titular'); setFree(!!d.free); preview(); fpreview();
    if (d.tab && d.tab !== 'cfg') $(`[data-tab=${d.tab}]`)?.click();
  } catch { localStorage.removeItem('draft'); }
}
function clearQuick() { stopScan(); $('#fcode').value = $('#fname').value = $('#fdetails').value = $('#fdni').value = ''; $('#fletter').textContent = ''; fdupView(); saveDraft(); $('#fname').focus(); }
function clearForm() {
  stopScan(); job = null;
  $('#code').value = $('#dni').value = $('#name').value = $('#address').value = $('#addressee').value = '';
  $('#codes').replaceChildren(); $('#names2').replaceChildren(); extras = []; extrasView(); dupView();
  setWho('Titular'); setFree(false); preview(); say(''); saveDraft();
}

/* --- escáner --- */
let camTurn = 0, opening = false;
async function getCamera() {
  const turn = ++camTurn; opening = true; calmRef = null;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (turn !== camTurn) { s.getTracks().forEach(t => t.stop()); throw 'cancelada'; }
    return s;
  } finally { if (turn === camTurn) opening = false; }
}
async function openCamera() {
  $('#cam').hidden = false; $('#flash').hidden = true;
  const s = stream = await getCamera();
  s.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  const v = $('#video'); v.srcObject = s; await v.play();
  torch(false); $('#flash').hidden = !s.getVideoTracks()[0].getCapabilities?.().torch; return s;
}
/* foto a resolución completa; si el móvil no deja, se usa el fotograma del vídeo */
async function takePhoto(v) {
  try {
    /* (8.4.8) vuelve la foto de siempre: pedirle al móvil un tamaño concreto (8.4.6) le obligaba a reiniciar la cámara y daba tirones */
    const blob = await Promise.race([new ImageCapture(stream.getVideoTracks()[0]).takePhoto(), new Promise((_, ko) => setTimeout(ko, 3000))]);
    const im = await createImageBitmap(blob), k = Math.min(1, 2600 / Math.max(im.width, im.height));
    if (Math.max(im.width, im.height) < Math.max(v.videoWidth, v.videoHeight)) throw new Error('pequeña');
    const c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); im.close?.(); return c;
  } catch { return snapshot(v); }
}
ZXingWASM.prepareZXingModule({ overrides: { locateFile: () => 'zxing_reader.wasm' } });
async function codes(canvas, hard = true, rescue = true) {
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const found = await ZXingWASM.readBarcodes(data, { tryHarder: hard, tryRotate: true, tryInvert: hard, maxNumberOfSymbols: hard ? 12 : 4 });
  let list = amzQr(found.filter(f => f.isValid && f.text.trim().length > 3));
  /* (8.6.5) en una foto grande el lector propio a veces no ve un código que sí ve en una copia más pequeña
     (con tus fotos: de 11 etiquetas sin código, 6 salen así). Solo se intenta si no ha salido nada */
  if (!list.length && hard && Math.max(canvas.width, canvas.height) > 1600) for (const S of [2000, 1400, 1000]) {
    const k = S / Math.max(canvas.width, canvas.height); if (k >= 1) continue;
    const o = document.createElement('canvas'); o.width = Math.round(canvas.width * k); o.height = Math.round(canvas.height * k);
    const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(canvas, 0, 0, o.width, o.height);
    const f2 = await ZXingWASM.readBarcodes(o.getContext('2d').getImageData(0, 0, o.width, o.height), { tryHarder: true, tryRotate: true, tryInvert: true, maxNumberOfSymbols: 12 });
    list = amzQr(f2.filter(f => f.isValid && f.text.trim().length > 3)).map(f => ({ ...f, position: Object.fromEntries(Object.entries(f.position).map(([n, q]) => [n, { x: q.x / k, y: q.y / k }])) }));
    if (list.length) break;
  }
  /* refuerzo: si el lector propio no ve nada en un fotograma difícil, prueba el de Google (ML Kit) */
  return list.length || !hard || !rescue ? list : amzQr((await mlbar(canvas)).filter(f => f.text.trim().length > 3));
}
const barWait = new Map(); let barId = 0;
window.mlbarDone = (id, json) => { const r = barWait.get(id); if (r) { barWait.delete(id); r(json ? JSON.parse(json) : []); } };
function mlbar(canvas, q = 0.85) {
  if (typeof Android === 'undefined' || typeof Android.mlbar !== 'function') return Promise.resolve([]);
  return new Promise(done => {
    const id = ++barId, t = setTimeout(() => { barWait.delete(id); done([]); }, 3000);
    barWait.set(id, r => { clearTimeout(t); done(r.map(b => { const p = b.c, pt = i => ({ x: p[2 * i], y: p[2 * i + 1] });
      return { text: b.text, format: b.format, isValid: true, position: { topLeft: pt(0), topRight: pt(1), bottomRight: pt(2), bottomLeft: pt(3) } }; })); });
    try { Android.mlbar(id, canvas.toDataURL('image/jpeg', q).split(',')[1]); } catch { clearTimeout(t); barWait.delete(id); done([]); }
  });
}
/* primero los códigos de barras (suelen ser el nº de seguimiento), después QR y Data Matrix */
const SQUARE = /QR|DataMatrix|Aztec|PDF417|MaxiCode/i;
const width = f => Math.hypot(f.position.topRight.x - f.position.topLeft.x, f.position.topRight.y - f.position.topLeft.y);
function ranked(list) {
  const az = f => prov(f.text.trim()) === 'Amazon'; /* el número de Amazon primero, venga del código de barras o del QR */
  /* después de Amazon, los códigos con formato conocido de una empresa (Paack, Shein, iMile…) van antes que los desconocidos */
  const known = f => !!prov(f.text.trim());
  const sorted = [...list].sort((a, b) => (az(b) - az(a)) || (known(b) - known(a)) || (SQUARE.test(a.format) - SQUARE.test(b.format)) || width(b) - width(a));
  const mid = f => [(f.position.topLeft.x + f.position.bottomRight.x) / 2, (f.position.topLeft.y + f.position.bottomRight.y) / 2];
  const kept = [];
  for (const f of sorted) {
    const [x, y] = mid(f), w = width(f);
    if (kept.some(g => g.text === f.text || (!SQUARE.test(f.format) && !SQUARE.test(g.format) && Math.abs(mid(g)[0] - x) < w / 2 && Math.abs(mid(g)[1] - y) < w / 4))) continue;
    kept.push(f);
  }
  return kept;
}
function offer(list) {
  $('#codes').replaceChildren(...(list.length < 2 ? [] : list.map(f => {
    const b = document.createElement('button'); b.textContent = `${SQUARE.test(f.format) ? 'QR' : 'Barras'}: ${f.text.slice(0, 40)}`;
    b.onclick = () => { $('#code').value = f.text; pickCode(f.text); if (job) job.code = f.text; };
    return b;
  })));
  pickCode($('#code').value);
}
function dupView() {
  const t = $('#code').value.trim(), d = t && records.find(r => r.code === t || r.extra?.includes(t) || r.pudo?.codes.includes(t));
  $('#dup').textContent = d ? `⚠ Ya guardado el ${fmt(d.at)}` : '';
}
$('#code').addEventListener('input', dupView);
const pickCode = v => { dupView(); [...$('#codes').children].forEach(b => b.classList.toggle('on', b.textContent.endsWith(v.slice(0, 40)))); };
async function scan() {
  if (stream || opening) return stopScan();
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); /* se activa con el toque */
    const s = await openCamera(), v = $('#video');
    for (let n = 1; stream === s; n++) {
      let frame = await calm(v, () => liveBand(v));
      if (stream !== s) break;
      let seen = await codes(frame, n % 4 === 0);
      if (!seen.length && n % 4 === 0) seen = await crossing(snapshot(v)); /* códigos en vertical, más altos que la franja */
      if (seen.length && stream === s) {
        frame = cloneCanvas(frame); /* copia propia para la lectura de la dirección */
        /* el código y la lectura empiezan ya; la foto se hace a la vez por si hace falta */
        let all = ranked(seen);
        /* etiqueta de Amazon: se queda solo con su código y no ofrece los demás de la etiqueta (la dirección se lee igual) */
        const az = all.find(f => prov(f.text.trim()) === 'Amazon');
        if (az) all = [az];
        $('#code').value = all[0].text; $('#address').value = $('#addressee').value = ''; $('#names2').replaceChildren();
        offer(all); navigator.vibrate?.(120); chime();
        const raw = takePhoto(v), photo = raw.then(band);
        readAddress(frame, photo, raw);
        const full = await photo, code = $('#code').value;
        if (stream !== s) return;
        await torch(false); stopScan(); $('#dni').focus();
        if (az) return;
        /* los demás códigos de la foto entera se buscan cuando el móvil está libre (no mientras se abre el teclado) */
        await new Promise(r => (window.requestIdleCallback || setTimeout)(r, { timeout: 1200 }));
        all = ranked([...seen, ...await fullCodes(full)]);
        if ($('#code').value !== code) return;
        /* si el código leído primero no es de ninguna empresa conocida y en la foto hay uno que sí, se pone ese */
        if (!prov(code) && all[0] && prov(all[0].text.trim()) && all[0].text !== code) {
          $('#code').value = all[0].text; if (job && job.code === code) job.code = all[0].text;
        }
        offer(all);
        return;
      }
      await new Promise(r => setTimeout(r, 30));
    }
  } catch (e) { if (e !== 'cancelada') { stopScan(); say('No se pudo usar el escáner. Revisa el permiso de cámara.'); } }
}
/* (8.5.6) los códigos de la foto entera los busca ML Kit, que trabaja fuera de la pantalla, en una copia de 2000 px.
   Con el lector propio la app se quedaba casi un segundo parada justo después de leer la etiqueta */
async function fullCodes(c) {
  if (typeof Android === 'undefined' || typeof Android.mlbar !== 'function') return codes(c).catch(() => []);
  const k = Math.min(1, 2000 / Math.max(c.width, c.height)), o = document.createElement('canvas');
  o.width = Math.round(c.width * k); o.height = Math.round(c.height * k); o.getContext('2d').drawImage(c, 0, 0, o.width, o.height);
  let r = amzQr((await mlbar(o, 0.85)).filter(f => f.text.trim().length > 3));
  if (!r.length && Math.max(o.width, o.height) > 1400) { /* (8.6.5) nada en grande: otra vez en más pequeño */
    const j = 1400 / Math.max(o.width, o.height), q = document.createElement('canvas'); q.width = Math.round(o.width * j); q.height = Math.round(o.height * j);
    const g = q.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(o, 0, 0, q.width, q.height);
    r = amzQr((await mlbar(q, 0.85)).filter(f => f.text.trim().length > 3)).map(f => ({ ...f, position: Object.fromEntries(Object.entries(f.position).map(([n, v]) => [n, { x: v.x / j, y: v.y / j }])) }));
  }
  return r;
}
function flashView(on) { for (const f of [$('#flash'), ...$$('.pflash')]) { f.classList.toggle('on', on); f.setAttribute('aria-pressed', on); } }
async function torch(on) {
  const t = stream?.getVideoTracks()[0]; flashView(false); if (!t || !on) return t?.getCapabilities?.().torch && t.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {});
  try { await t.applyConstraints({ advanced: [{ torch: true }] }); flashView(true); } catch { say('Este móvil no deja encender el flash.'); }
}
function stopScan() { camTurn++; opening = false; $$('video').forEach(v => { v.classList.remove('live'); v.srcObject = null; }); $('#cam').classList.remove('on-air'); stream?.getTracks().forEach(t => t.stop()); stream = null; $('#cam').hidden = true; $$('.pcam').forEach(c => { c.hidden = true; c.classList.remove('on-air'); }); $$('.pg').forEach(g => g.querySelector('.pscan span').textContent = PNAME[g.dataset.k].scan); flashView(false); $('#shooter').hidden = true; $('#plus')?.classList.remove('on'); $('#fscan span').textContent = 'Escanear referencia'; $('#kscan span').textContent = 'Iniciar pick up'; $$('.pg .pscan, #fscan, #kscan').forEach(b => b.hidden = false); if (audio) audioNap(); gpsStop(); }

/* --- dirección de la etiqueta (OCR en el propio móvil) --- */
let vertical = false, ocr = null, ocrQueue = Promise.resolve(), job = null;
/* zona de lectura: franja estrecha alrededor de la línea (36 % de lo que se ve), igual que la que se dibuja */
const BAND = 0.42;
function band(c, box = $('#cam')) {
  const view = box.clientWidth / (box.clientHeight || 1);
  let w = c.width, h = c.height;
  if (w / h > view) w = h * view; else h = w / view; /* object-fit: cover recorta lo que sobra */
  const bh = Math.round(h * BAND), x = Math.round((c.width - w) / 2), y = Math.round((c.height - bh) / 2);
  const o = document.createElement('canvas'); o.width = Math.round(w); o.height = bh;
  o.getContext('2d').drawImage(c, x, y, o.width, bh, 0, 0, o.width, bh); return o;
}
/* en cada fotograma la franja se copia directamente del vídeo a un lienzo que se reutiliza
   (antes se creaban dos lienzos a resolución completa por fotograma); willReadFrequently acelera la lectura de píxeles */
const reuse = {};
function canvasFor(slot, w, h) {
  let c = reuse[slot];
  if (!c) { c = reuse[slot] = document.createElement('canvas'); c.getContext('2d', { willReadFrequently: true }); }
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
  return c;
}
function liveBand(v, box = $('#cam')) {
  const view = box.clientWidth / (box.clientHeight || 1), W = v.videoWidth, H = v.videoHeight;
  let w = W, h = H;
  if (w / h > view) w = h * view; else h = w / view;
  const bh = Math.round(h * BAND), x = Math.round((W - w) / 2), y = Math.round((H - bh) / 2);
  const o = canvasFor('band', Math.round(w), bh);
  o.getContext('2d').drawImage(v, x, y, o.width, bh, 0, 0, o.width, bh); return o;
}
/* escena quieta: si la cámara lleva más de 3 s viendo lo mismo (el móvil apoyado, sin etiqueta delante),
   se lee como mucho cada ~0,4 s en vez de 8-9 veces por segundo. En cuanto algo se mueve vuelve al ritmo normal
   (se mira en cada fotograma con una miniatura de 32x16, que cuesta casi nada). Nada se pierde: aun quieta se sigue leyendo */
let calmRef = null, calmSince = 0;
const calmC = document.createElement('canvas'); calmC.width = 32; calmC.height = 16;
const calmX = calmC.getContext('2d', { willReadFrequently: true });
function calmIdle(f) {
  if (!f.width || !f.height) return false;
  calmX.drawImage(f, 0, 0, 32, 16);
  const d = calmX.getImageData(0, 0, 32, 16).data, g = new Uint8Array(512), now = performance.now();
  for (let i = 0; i < 512; i++) g[i] = (d[4 * i] * 77 + d[4 * i + 1] * 150 + d[4 * i + 2] * 29) >> 8;
  let diff = 0;
  if (calmRef) for (let i = 0; i < 512; i++) diff += Math.abs(g[i] - calmRef[i]);
  if (!calmRef || diff > 512 * 6) { calmRef = g; calmSince = now; return false; }
  return now - calmSince > 3000;
}
/* en cuanto se ve algún código o dirección se vuelve al ritmo normal (la confirmación llega enseguida) */
const calmWake = () => { calmSince = performance.now(); };
async function calm(v, grab) {
  let f = grab();
  if (!calmIdle(f)) return f;
  const until = performance.now() + 400;
  while (performance.now() < until) {
    /* (8.4.8) se mira cada 0,12 s y no en cada fotograma: copiar la imagen de la cámara 30 veces por segundo daba tirones */
    await new Promise(r => setTimeout(r, 120));
    if (!v.srcObject || document.hidden) return f;
    f = grab(); if (!calmIdle(f)) return f;
  }
  return f;
}
const cloneCanvas = c => { const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; o.getContext('2d').drawImage(c, 0, 0); return o; };
/* códigos puestos en vertical (etiquetas Inditex): se leen en toda la altura, pero solo vale el que cruza la línea verde */
async function crossing(c) {
  const box = $('#cam'), view = box.clientWidth / (box.clientHeight || 1);
  let w = c.width, h = c.height;
  if (w / h > view) w = h * view; else h = w / view;
  const o = document.createElement('canvas'); o.width = Math.round(w); o.height = Math.round(h);
  o.getContext('2d').drawImage(c, Math.round((c.width - w) / 2), Math.round((c.height - h) / 2), o.width, o.height, 0, 0, o.width, o.height);
  const mid = o.height / 2;
  return (await codes(o, true).catch(() => [])).filter(f => {
    if (SQUARE.test(f.format)) return false;
    const ys = Object.values(f.position).map(p => p.y), xs = Object.values(f.position).map(p => p.x);
    return Math.min(...ys) <= mid && Math.max(...ys) >= mid && Math.max(...ys) - Math.min(...ys) > (Math.max(...xs) - Math.min(...xs)) * 1.2;
  });
}
/* pitido corto y agradable: dos notas altas con caída suave */
let audio = null;
function chime() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const t = audio.currentTime;
    [[1318.5, 0], [1760, 0.09]].forEach(([f, d]) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.28, t + d + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.22);
      o.start(t + d); o.stop(t + d + 0.24);
    });
  } catch { }
  audioNap();
}
/* el audio se duerme cuando no hace falta: un AudioContext despierto mantiene abierta la salida de sonido
   y gasta batería todo el rato, también con la app en segundo plano. Con el escáner abierto sigue despierto
   (el pitido sale al instante); 8 s después de cerrarlo, o al salir de la app, se duerme. chime() lo despierta */
let napT = 0;
function audioNap() {
  clearTimeout(napT);
  napT = setTimeout(() => { if (stream || opening) return audioNap(); if (audio?.state === 'running') audio.suspend().catch(() => {}); }, 8000);
}
function snapshot(v) {
  const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0); return c;
}
/* dos lectores trabajando a la vez (tres en móviles con mucha memoria) */
const jobs = new Map(); let jobId = 0;
const OCR_EAGER = typeof Android === 'undefined' || typeof Android.mlkit !== 'function'; /* con ML Kit el lector propio solo se carga si hace falta */
const WORKERS = navigator.deviceMemory >= 4 && navigator.hardwareConcurrency >= 8 ? 3 : 2;
function getOcr() {
  if (ocr) return ocr;
  /* iPhone: con la página aislada (la pone así sw.js) cada lector usa 2 núcleos; si el móvil no puede, se vuelve a 1 */
  const threads = self.crossOriginIsolated && localStorage.getItem('ocrThreads') !== '0' ? Math.min(2, Math.max(1, (navigator.hardwareConcurrency || 2) >> 1)) : 1;
  ocr = Array.from({ length: WORKERS }, () => {
    const w = new Worker('ocr-worker.js');
    w.onmessage = e => {
      if (e.data.fatal) { if (threads > 1 && ocr) { localStorage.setItem('ocrThreads', '0'); jobs.forEach(j => j.ko()); jobs.clear(); ocr.forEach(x => x.terminate()); ocr = null; getOcr(); } return; }
      if (e.data.ready) return;
      const j = jobs.get(e.data.id); jobs.delete(e.data.id); if (j) e.data.error ? j.ko(e.data.error) : j.ok(e.data.out); };
    w.onerror = () => { jobs.forEach(j => j.ko()); jobs.clear(); ocr.forEach(x => x.terminate()); ocr = null; };
    w.postMessage({ op: 'load', threads });
    return w;
  });
  return ocr;
}
async function ask(n, message, canvas) {
  const img = await createImageBitmap(canvas), id = ++jobId;
  return new Promise((ok, ko) => { jobs.set(id, { ok, ko }); getOcr()[n].postMessage({ ...message, id, img }, [img]); });
}
/* lector de Google (ML Kit) cuando la app lo trae; si falla o no ve casi nada, se usa el propio */
const mlWait = new Map(); let mlId = 0;
window.mlkitDone = (id, json) => { const r = mlWait.get(id); if (r) { mlWait.delete(id); r(json ? JSON.parse(json) : null); } };
function mlkit(canvas, ink = false) {
  if (typeof Android === 'undefined' || typeof Android.mlkit !== 'function') return Promise.resolve(null);
  if (ink && typeof Android.mlkitInk !== 'function') { canvas = inked(canvas); ink = false; }
  return new Promise(done => {
    const id = ++mlId, t = setTimeout(() => { mlWait.delete(id); done(null); }, 8000);
    mlWait.set(id, r => { clearTimeout(t); done(r); });
    try { Android[ink ? 'mlkitInk' : 'mlkit'](id, canvas.toDataURL('image/jpeg', 0.92).split(',')[1]); } catch { clearTimeout(t); mlWait.delete(id); done(null); }
  });
}
/* (8.7.3) ML Kit lee igual de bien una etiqueta de lado o del revés, pero da las líneas con las posiciones de la foto.
   Aquí se ponen derechas según hacia dónde va la mayoría del texto: así cualquier lectura vale y no hace falta girar la foto y repetir */
let byMl = false;
function upright(lines) {
  const w = [0, 0, 0, 0], turn = l => ((Math.round((l.a ?? 0) / (Math.PI / 2)) % 4) + 4) % 4;
  for (const l of lines) w[turn(l)] += l.text.length;
  const q = w.indexOf(Math.max(...w)); if (!q) return lines;
  const c = [1, 0, -1, 0][q], s = [0, 1, 0, -1][q];
  return lines.map(l => { const cx = l.x + l.w / 2, cy = l.y + l.h / 2, nx = cx * c + cy * s, ny = -cx * s + cy * c; let a = (l.a ?? 0) - q * Math.PI / 2; a = Math.atan2(Math.sin(a), Math.cos(a)); return { ...l, a, x: nx - l.w / 2, y: ny - l.h / 2 }; });
}
async function readText(canvas, side, ink = false) {
  byMl = false;
  const ml = await mlkit(canvas, ink);
  if (ml) { /* ML Kit respondió: se confía en él y no se gasta batería con el segundo lector */
    vertical = false; byMl = true;
    return upright(ml.filter(x => x.text.trim().length > 1));
  }
  if (ink) canvas = inked(canvas);
  const boxes = await ask(0, { op: 'detect', side }, canvas), parts = getOcr().map(() => []), load = parts.map(() => 0);
  for (const b of [...boxes].sort((a, c) => c.w / c.h - a.w / a.h)) { const n = load.indexOf(Math.min(...load)); parts[n].push(b); load[n] += b.w / b.h; }
  const lines = (await Promise.all(parts.map((p, n) => ask(n, { op: 'read', boxes: p }, canvas)))).flat();
  /* si casi todo el texto está en vertical, la etiqueta está de lado */
  const chars = l => l.reduce((s, x) => s + x.text.length, 0);
  vertical = chars(lines.filter(x => Math.abs(Math.sin(x.a)) > 0.8)) > chars(lines) * 0.5;
  return lines;
}
/* --- zonas de reparto: códigos postales y nombres de calles y lugares --- */
const CPS = '36940 36945 36946 36947 36949 36950 36954 36955 36957 36958 36959'; /* iPhone: Cangas y Moaña */
const NAMES = `Cangas
1ª Tr Felix Ozamiz
1ª Trav. Av. Lugo
25 de Xullo
A Canexa
A Costa
A Costa da Rocha
A Costa do San Blas
A Magdalena
A Marrúa
A Pandiña
A Pedreira
A Recta do Viso
A Retirosa
A Seara
A Serra De Poente
Abelendo
Ag-46
Agrela
Agualevada
Alada
Alcalde Agustín Echeverri
Alcalde Fandiño
Alcalde Pancho Eiroa
Aldan
Aldea de Arriba
Aldán
Alexandre Cribeiro
Alfredo Saralegui
Almirante Méndez Núñez
Alta
Alvaro Guitian
Ameixoada
Andalucía
Andias
Antonio Graña González
Antonio Nores
Antonio Soage Jalda
Aragón
Arco
Area
Area das Patas
Areacova
Areeiro
Arneles
Arturo Garrido García
As Gruncheiras
Atenas 2004
Atranco
Auga Ferida
Ave do Mar
B.canicho
B.navarra
Bacelar
Baiona
Baixado o Rapallo
Balea
Balea Centro
Balea Centro 2
Barbate
Barreira
Barreira de Donon
Barreiras
Barreiriño
Barreiro
Barreiros
Barro Pozo Negro
Barxas
Bastón
Benigno Soage
Berbetaña
Berducedo
Berenguela
Bernardiño Graña
Berobreo
Bocal
Bondiñeiro
Boticaria
Bouza
Bouza da Laxe
Bouza Nova
Bouza Vella
Broullón
Buenos Aires
Bueu
Busaco
Bxda Praia de Vilariño
Caiña
Calexón Daniel Castelao
Calumbra
Calvar
Camiño de Pías
Campo
Campuxas
Canaval
Canaves
Canaves de Abaixo
Canaves de Arriba
Cancelo
Canexa
Canexa de Cándida Lago
Cangas
Cangas Do Morrazo
Cangas Vilaboa
Canixada
Canles
Cano
Cantalarrana
Canudo
Capela
Capellan
Capilla S.bartolome
Carballadasna
Carballal
Carballas
Carballido
Carballo
Carballos
Carlos Casares
Carrachal
Carril
Casal
Casas
Castelao
Castelo
Castillo
Castiñeira
Castiñeiros
Castrillon
Castro
Castro Miranda
Castros
Catadouro
Catalina de la Iglesia
Cativos
Cavada
Cañoto
Cega
Cela
Celso Emilio Ferreiro
Centoleira
Centro Balea
Centro Espiñeira
Cervantes
Cg-4.1
Chamiceira
Chan
Choupana
Cima De Vila
Cimadevila
Coiro
Colón
Con do Ramil
Concepción Arenal
Congorza
Constitución
Coop. Airiños do Monte
Corredoura da Insua
Corte das Bouzas
Cortes
Coruña
Corvos
Costa
Costa da Area
Costeira
Coto
Couso
Coutivada
Couñal
Cova da Galiña
Cruceiro
Cruxa
Cruxeira
Cruz
Cufete
Cumariño
Cunchido
Cunchido de Abaixo
Cunchido de Arriba
Cunchido de Baixo
Curres Alada
Curros Enríquez
Daniel Castelao
Darbo
Daríns
David Cal
de Agualevada
de Angustes
de Antelas
de Antonio Garelly
de Beiramar
de Curras
de Fora
de Fora Vilariño
de Gonzalito
de Lagares
de Laxielas
de Mendiño
de Ourelo
de Pentes
de Recanles
de Rodeiriña
de Romarigo
de Samperes
de San Antón
de San Lorenzo a Laxe
de Santa Marta
de Sartasens
de Trementelo
de Viacova
de Xan Portela
de Xanfreira
Derribo
Devesa
Diego Xelmirez
Domaio
Don José Pazó Rodríguez
Donato B Sotelo
Donon
Donón
Eduardo Pondal
Eduardo Vicenti
Eido da Rita
Eira Vella
Eirado do Costal
Eirado do Sinal
Eiras
Elvira Martínez
Enriba dos Carballiños
Enrique Rubido De La Gándara
Ensinanza
Entrevalos
Enxerto
Ep-0106
Ep-1001
Ep-1002
Ep-1003
Ep-1004
Ep-1005
Ep-1006
Ep-1007
Ep-1008
Ep-1009
Ep-1010
Ep-1101
Ep-1102
Ep-1103
Ep-1104
Escote
Espiritu Santo
Espiñeira
Espírito Santo
Esqueiro
Estrada Darbo
Estrada de Bueu
Estrela
Estripeira
Eugenio Sequeiros
Faixa
Fanequeira
Fariñeira
Faroleira
Fenteiras
Fernando García Arenal
Ferrol
Ferruxiña
Fiadores
Finca Mas
Flores
Florida
Fomento
Fondelo
Fontaíña
Fonte
Fonte da Tella
Fonte do Galo
Fonte do Piñeiro
Fonte do Sapo
Fonte do Unicornio
Fonte Ferreira
Fonte Vella
Fontejafa
Fontenla
Fontenova
Fontes
Fontevieita
Fontican
Forte de Balea
Foxo
Fragas
Fragata Almansa
Fragata Batalla Callao
Fragata Batalla Del Callao
Fragata Blanca
Fragata Lealtad
Fragata Navas de Tolosa
Fragata Villa de Madrid
Franco
Francón
Freixo
Frondoal
Frontera
Furnas
Fuxiaño
Félix Ozámiz
Galicia
Gandon
Gandón
Garita
Gatañal
Gondarán
Gondesendes
Gondomar
Gorgosiño
Gorgullón
Granda
Granxa da Boubeta
Granxa de Ximeu
Granxa do Telleiro
Granxa do Tobal
Graña
Gruncheiras
Guarda
Guia
Gándara
Herbello
Herbello a Magdalena
Herois de 1617
Hervello
Hospital
Hío
Iglesario
Igrexario
Infestas
Isamil
José Abal Rúa
José Costa Alonso
José Graña
José Novas
Lagar
Lagoa de Afora
Lagoiña
Laguiños
Lajes do Pico
Lameira
Lapiña
Latas
Laton
Laxe
Laxe (Nerga)
Laxe da Folgueira
Laxe da Santiña
Laxe do Prado
Laxe Negra
Laxes
Laxes do Barro
Leira Chan
Liméns
Lirio
Lisboa
Lola Diz
Longarelas
Longán
Lontreira
Lopo
Loteiria
Loureiro
Loureiros
Lubrei
Lugo
Maceira
Magdalena
Manuel Duarte Tronceda
Manuel Graña
Manuel Vivero
Maria Soliña
Marina
Marrua
Martinga
María Martín
Marín
Marítimo
Medio da Aldea
Medio de Trigás
Meira
Meiral
Menduiña
Menduíña
Merlin
Mestre Carballo
Mestre Tenreiro
Miguel Enríquez
Mingalleira
Miranda
Miranda B
Moaña
Moca
Monte
Monte de San Antoniño
Monte de San Cibran
Monte do Carrizo
Montecarrasco
Montenegro
Montero Ríos
Moscallos
Moureira
Muelle
Méndez Núñez
Nazaret
Nerga
Nerga a Liméns
Nogueira
Noria
Nova
O Calvar
O Camiño Vello de Barreiros
O Casal
O Con
O Cruceiro
O Espírito Santo
O Forte
O Hío
O Piñeiro
O Seixo
Obispo Cerviño
Orense 4
Oriente
Ourelo
Ourense
Outeiro
Outeiro Agudo
Outeiro de Balea
Outeiro de Coiro
Outeiro de Herbello
Outeiro de Menduiña
Outeiro do Gato
Pablo Iglesias
Palma
Palmas
Palomar
Parada
Paradela
Paraísa
Paraíso
Pardellas
Pardiñeiro
Pazó
Pedra Choca
Pedra da Lan
Pedralta
Pedreira
Peirao de Ojea
Peirao de Salgueirón
Pello
Peniche
Pepe Durán
Pepe Simón
Pereira
Pereiriña
Pico
Pinela
Pinos
Pintens
Piolleira
Pios
Piñeiro
Piñeiros
Pleamar
Po-313
Po-315
Po-551
Po-554
Poio
Pombal
Ponte da Fraga
Ponte de Meira
Ponte de Pozo Negro
Ponte de Sabaceda
Ponte de San Cibrán
Ponte de Vilariño
Pontes
Pontevedra
Pontillon
Pontillón
Porta de Nerga
Porta do Sol
Portal del Almacen
Porteliña
Portiña do Sol
Porto
Prado
Prado das Barxas
Pragueira
Praia
Praia de Castiñeiras
Praia de Nerga
Praia de Vilariño
Praia do Rio Esteiro
Praia Menduiña
Preguntorio
Privado
Progreso
Provexeiras
Puntillon
Pura P. Prado
Párroco D. Enrique Rubido de la Gándara
Quintela
Quintela Pazó
Quiringosta
Rabans
Rabuxiño
Ramal do Paraíso
Ramón Cabanillas
Ramón Franco
Rapadouro
Raposa
Raposiña
Ravandeira
Ravelo
Raíñas
Real
Reboredo
Redondela
Redondo
Refoxos
Regueira
Regueiro
Reibera
Reibon
Remuiño
República de Cuba
Retama
Retirosa
Riazón
Ribeira
Rio da Canle
Rioesteiro
Rochido
Rodal
Rodeira
Romarigo
Rosada
Rosalía de Castro
Rozada
Rubiña
Río de Bouzas
Río Donón
Ríos
S.lourenzo
Sabaceda
Salgueirón
San Amaro
San Benito
San Cibrán
San Cosme
San Francisco
San Martiño
San Pedro
San Roque
San Roque Do Monte
San Xosé
San Xoán de Cangas
Santa Baia
Santa Marta
Santa Pola
Santas
Santiago
Santo Domingo
Santoña
Seara
Seca
Seixo
Seixo Branco
Sendeiro litoral de Areamilla
Senra
Serra
Serra de Nacente
Serra Nacente de Abaixo
Serra Poente
Sierra Naciente
Sierra Poniente
Sixalde
Sobreiriña
Sobrido
Socotelo
Solmar
Sopillo
Souto
Suárez
Síngulis
Tella
Telleiro
Tercianas
Testada
Tirán
Tobal
Tomadas
Tombos
Torre
Torre do Galo
Torreiro
Tortoucido
Toxeira
Tralaviña
Travesia das Barreiras
Trigal
Uchas
Unión
Valentín Losada
Vello
Vello de Rodeira
Vello de San Roque
Vello Pintens
Verbeneta
Verdeal
Verducedo
Vereda
Verín
Vg-4.5
Vg-4.6
Viaduto da Ameixoada
Vidas
Videira
Vigo
Vila do Pedroso
Vilaboa
Vilanova
Vilariño
Vilela
Vinte e Cinco de Xullo
Virxe Do Carme
Viveiro
Viñal
Viño
Xalde
Xaldeiro
Xareira
Xegadas
Xeira
Xestas
Xibás
Xielas
Ximeu
Xistro
Xián
Xoan Piñeiro
Xogo Da Bóla
Xosé Cornide
Xosé Felix Soaxe
Xosé María Castroviejo
Xunqueira`;
const myCps = () => (localStorage.getItem('cps') || CPS).match(/\d{5}/g) || [];
/* otras zonas (Ajustes): "36500 Lalín", una por línea; la localidad es opcional. Sirven para corregir direcciones */
const otherZones = () => { const m = new Map(); for (const [, cp, t] of (localStorage.getItem('cps2') || '').matchAll(/(\d{5})[ \t]*([^\d\n,;]*)/g)) m.set(cp, t.trim()); return m; };
/* los que añadas en Ajustes se suman a los de serie */
const ownNames = () => localStorage.getItem('names') || '';
const myNames = () => [...new Set((NAMES + '\n' + ownNames()).split('\n').map(n => n.trim()).filter(n => n.length > 3))];
const bare = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/* corrige solo coincidencias exactas salvo espacios, tildes y eñes ("Caste lao" -> "Castelao") */
const accents = t => (t.match(/[áéíóúüñ]/gi) || []).length;
/* (8.5.6) los ~600 patrones se preparan una vez (antes se rehacían en cada lectura: medio segundo parado justo al leer la etiqueta) */
let fixC = { own: null, list: null };
function fixNames(address) {
  if (fixC.own !== ownNames()) fixC = { own: ownNames(), list: myNames().sort((a, b) => b.length - a.length).map(name => {
    const letters = [...bare(name).replace(/[^a-z0-9]/g, '')];
    const loose = letters.map(c => ({ a: '[aá]', e: '[eé]', i: '[ií]', o: '[oó]', u: '[uúü]', n: '[nñ]' })[c] || c).join('[\\s.]*');
    return { name, re: new RegExp(`(?<!\\p{L})${loose}(?!\\p{L})`, 'giu') };
  }) };
  for (const { name, re } of fixC.list) { re.lastIndex = 0; address = address.replace(re, found => accents(found) > accents(name) ? found : name); } /* nunca quita una tilde o eñe ya leída */
  return address;
}
/* La dirección se busca por posición: se parte del código postal y se sube por su columna hasta la calle */
const STREET = /(^|[\s:.,])(c\/|cl\.|calle|r[uú]a|av\.|avda\.?|avd\.?|avenida|lugar|lg\.|camino|cami[nñ]o|estrada|carretera|ctra\.?|plaza|praza|pza\.?|paseo|traves[ií]a|barrio|urbanizaci[oó]n|urb\.|pol[ií]gono|ronda|callej[oó]n|baixada|subida)(?=[\s.\/,]|$)/i;
const CPR = /(?<![\d.,+-])(0[1-9]|[1-4]\d|5[0-2])\d{3}(?![\d-])/g;
const TO = /destinatario|entregar|shipto|deliverto|enviara|consignee|receiver|recipient/i;
const FROM = /remitente|shipfrom|^from|sender|expedidor|devoluci|fulfil/i;
/* «TO» o «FROM» sueltos son el icono de iMile, no parte de la dirección */
const NOISE = /^\s*(to|from)\s*:?\s*$|^\s*(domicilio|apellidos?|datos\s+de\s+env[ií]o|tel[eé]fonos?|observaciones|operaci[oó]n\s+de|documentos|oleada|franja\s+horaria|reembolso)\b|^\s*(tel|tlf|m[oó]vil|phone)\b|@|www\.|\d\s*kg\b|\bkg\b|\d\s*x\s*\d|peso|etiquetad|timestamp|\bref\b|referencia|pedido|order|bultos?|\bpkg\b|fecha|tracking|seguimiento|\bsort\b|paack|imile|\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}|^\s*\d+\s*\/\s*\d+\s*$/i;
const PHONE = /(\+\s?34[\s.-]?)?(?<!\d)[6789]\d{2}([\s.-]?\d{2,3}){2,3}(?!\d)/g;
const ENE = { coruna: 'Coruña', espana: 'España', porrino: 'Porriño', caniza: 'Cañiza', vina: 'Viña', pena: 'Peña', montana: 'Montaña', lameirinas: 'Lameiriñas', fontaina: 'Fontaíña', rodino: 'Rodiño', camino: 'Camiño', camino: 'Camiño', ocana: 'Ocaña' };
const tidy = t => t.replace(PHONE, '').replace(/[|_~{}\[\]<>*=]/g, '').replace(/\s+/g, ' ').replace(/^[\s,;:.\/-]+|[\s,;:\/-]+$/g, '');
const squash = t => t.replace(/[\s:.]/g, '');
/* (8.7.3) ML Kit parte a veces estas palabras («Fecha et i quetado», «Dom icilio»): se miran también sin espacios */
const NOISEQ = /etiquetad|^fechaet|timestamp|^domicil|^(lpo|cnes)[a-z0-9]{0,2}$/;
const junk = t => NOISE.test(t) || NOISEQ.test(norm(t).replace(/[^a-z0-9]/g, '')) || /\d{7,}/.test(t.replace(PHONE, '')) || /[A-Z]{2,}-?\d{5,}/.test(t);
const hasNumber = t => /(?<!\d)\d{1,4}[º°ª]?[A-Z]?(?!\d)|\bs\/n\b/i.test(t.replace(PHONE, ''));

/* une los trozos que están en la misma fila */
const CPTOWN = { 36690: 'Soutomaior', 36691: 'Soutomaior', 36320: 'Vilaboa', 36940: 'Cangas', 36945: 'Cangas', 36946: 'Cangas', 36947: 'Cangas', 36949: 'Cangas', 36950: 'Moaña', 36954: 'Moaña', 36955: 'Moaña', 36957: 'Moaña', 36958: 'Moaña', 36959: 'Moaña', 36930: 'Bueu' };
const TOWNS = ['Cangas', 'Moaña', 'Bueu', 'Redondela', 'Soutomaior', 'Pontevedra', 'Vilaboa', 'Vigo', 'Marín', 'Mos', 'Porriño', 'Arcade', 'Ponte Caldelas', 'Cotobade', 'Cuntis', 'Caldas de Reis'];
const CPFIX = { O: '0', Q: '0', D: '0', U: '0', H: '8', B: '8', S: '5', I: '1', l: '1', Z: '2' };
/* (8.6.5) el país al final de la dirección, también mal leído («SPAN», «Espagne», «Europe») */
const COUNTRY = /(?<![\p{L}\d])(ES|ESP|E5|Spain|Spaln|Span|Spa1n|Sprain|Espa[nñ]a|Espano|Espagne|Espagna|Europe)(?![\p{L}\d])/giu;
const cleanRow = t => t.replace(/(?<!\p{L})(dni|nif|nie)\s*[:.]?\s*[a-z]?\s*\d{5,8}\s*-?\s*[a-z]?(?![\p{L}\d])/giu, '').replace(/\s+n?[&#]\s*$/i, '')
  .replace(/\bpkg\s*\d+\s*(of|0f|de)\s*\d+.*$/i, '').replace(/\d+(?:[.,\s]\d+)?\s*kgs?\.?/gi, '').replace(/(?<!\d)\d{9,}(?!\d)/g, '')
  .replace(/(?<![\p{L}\d])36[0-9OQDUHBSIlZ]{3}(?![\p{L}\d])/gu, m => '36' + [...m.slice(2)].map(c => CPFIX[c] ?? c).join(''));
function toRows(all) {
  /* solo el texto que va en la orientación principal (se ignoran los números de los lados) y se endereza si la foto está torcida */
  const chars = a => a.reduce((n, l) => n + l.text.length, 0);
  const across = all.filter(l => Math.abs(Math.sin(l.a ?? 0)) > 0.8), along = all.filter(l => !(Math.abs(Math.sin(l.a ?? 0)) > 0.8));
  let lines = chars(along) >= chars(across) ? along : across;
  if (lines === along && lines.length > 4) {
    const as = lines.map(l => l.a ?? 0).sort((a, b) => a - b), med = as[as.length >> 1];
    if (Math.abs(med) > 0.04 && Math.abs(med) < 0.6) {
      const c = Math.cos(med), s = Math.sin(med);
      lines = lines.map(l => { const cx = l.x + l.w / 2, cy = l.y + l.h / 2, nx = cx * c + cy * s, ny = -cx * s + cy * c; return { ...l, x: nx - l.w / 2, y: ny - l.h / 2 }; });
    }
  }
  const rows = [];
  for (const l of [...lines].sort((a, b) => a.x - b.x)) {
    const r = rows.find(r => Math.abs((r.y + r.h / 2) - (l.y + l.h / 2)) < Math.min(r.h, l.h) * 0.5 && l.x - (r.x + r.w) < Math.min(r.h, l.h) * 1.5 && l.x >= r.x);
    if (r) { r.text += ' ' + l.text; r.w = l.x + l.w - r.x; } else rows.push({ ...l });
  }
  return rows.map(r => ({ ...r, text: cleanRow(r.text) })).sort((a, b) => a.y - b.y);
}
const sameColumn = (a, b) => Math.abs(a.x - b.x) < Math.max(a.h, b.h) * 2.5 || (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) > Math.min(a.w, b.w) * 0.5;

/* el destinatario es lo que va justo encima de la calle (o tras "Ship To") */
const NOTNAME = /paack|imile|amazon|sephora|aliexpress|cainiao|logistic|shipping|(?<!\p{L})(sender|shein|delivery|category|normal|zara|temu|sort|spain|espa[nñ]a|pontevedra|redondela|soutomaior|arcade|ship|to|from|destinatario|entregar|remitente|fulfill?ment|center|express|standard|bajo|piso|puerta|portal|peso|fecha)(?!\p{L})/iu;
const HEAD = /^.*?(ship\s*to|destinatario|entregar\s*a|deliver\s*to|enviar\s*a|consignee|recipient)\s*[:.]?\s*/i;
const looksName = t => /^[\p{L}'’.\- ]{3,45}$/u.test(t) && /[aeiouáéíóú]/i.test(t) && !NOTNAME.test(t) && !STREET.test(t) && !NOISE.test(t);
const PARTICLE = /^(de|del|da|das|do|dos|la|las|los|y|e|i|san|van|von)$/i;
const ACC = 'Fernández González Pérez Martínez López Rodríguez Sánchez Gómez Díaz Álvarez Jiménez Hernández Muñoz Ramírez Vázquez Méndez Núñez Suárez Giménez Domínguez Márquez Ibáñez Gutiérrez Benítez Román Sáez Peña Rodiño Pérez Ángel Ángeles María José Raúl Álvaro Sofía Lucía Andrés Adrián Julián Inés Mónica Rubén Germán Sebastián Tomás Jesús Nicolás Joaquín Víctor Héctor Óscar Verónica Cristián Ramón Simón Marín Martín Fontán Cabaleiro Iglesias Outeiro García Menéndez Meléndez Peláez Velázquez Páez Antúnez Muñiz Bóveda Cañas Cerdán Galán Beltrán Íñiguez Bermúdez Valcárcel'.split(' ');
const SURN = 'Rodrigues Varajao Teodosio Prado Rey Castro Vidal Otero Lage Lorenzo Iglesias Alonso Garrido Pazos Soto Costa Varela Rial Bouzas Pereira Couto Cordeiro Santos Silva Ferreira Abalde Alfonso Ramos Gil Garcia Torres Romero Navarro Ruiz Moreno Alvarez Blanco Vilas Mariño Barros Campos Carballo Comesaña Docampo Estévez Fraga Lamas Louro Mosquera Nogueira Pena Piñeiro Pousa Rama Rey Seoane Troncoso Vilar Lago Grela Abal Ucha Freire Novoa Paz Pazó Sobrino Vilariño Lema Losada Louzao Lourido Meis Pintos Porto Portela Quintas Quiroga Regueira Rivas Romay Salgado Sanmartín Sestelo Souto Taboada Teijeiro Tojo Torrado Valiño Veiga Vila Villar Vilaboa Calvo Cancela Carril Casas Castiñeira Cerdeira Conde Cores Couceiro Cruces Davila Dios Doval Durán Eiras Fariña Feijoo Feijóo Fervenza Figueroa Gago Gallego Galván Gondar Graña Guimeráns Hermida Insua Lamela Lestón Lires Loureiro Magdalena Maquieira Martinez Míguez Miguéns Montes Moreira Muíños Nieto Nine Nóvoa Oubiña Outón Padín Pampín Pardo Parada Paredes Pedreira Penas Pereiro Pombo Prieto Puga Queiroga Quintela Rajoy Raposo Refojo Ríos Rivera Rodas Rosende Rúa Sáa Santiago Sanjurjo Sayáns Sende Silvar Soage Sotelo Táboas Tilve Vaqueiro Vieites Villaverde Viñas Xil Agulla Alfaya Arca Area Areal Armada Bastos Barreiro Boullosa Bouzón Brea Bugallo Cabanelas Caamaño Cordal Costas Couñago Dacosta Ferreiro Fontenla Gestido Giráldez Lemos Lusquiños Mouriño Outeiral Requeixo Rosales Seijo Soliño'.split(' ');
const norm = t => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const ACCENTED = new Map(ACC.map(w => [norm(w), w]));
const SURNAMES = [...new Set([...SURN, ...ACC])].map(w => [norm(w), w]);
const near = (a, b) => { /* distancia de edición <= 1 */
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const x = a.slice(i + 1), y = b.slice(i + 1);
  return a.length === b.length ? x === y : a.length > b.length ? x === b.slice(i) : a.slice(i) === y;
};
const FIRST = 'Mercedes Carlos Raquel Ledicia Manuel María José Antonio Francisco Javier David Daniel Laura Marta Carmen Lucía Paula Sandra Cristina Elena Isabel Pilar Teresa Beatriz Alberto Alejandro Andrés Ángel Antía Brais Iria Uxía Xoán Xosé Miguel Pablo Pedro Rubén Sergio Víctor Marcos Jorge Álvaro Adrián Alicia Patricia Silvia Rocío Nuria Montserrat Dolores Josefa Manuela Concepción Esperanza Susana Verónica Natalia Yolanda Inés Claudia Lorena Noelia Tamara Vanesa Mónica Raúl Óscar Iván Diego Mario Jesús Roberto Fernando Ricardo Rafael Enrique Joaquín Santiago Gonzalo Ramón Emilio Eduardo Ángeles Amparo Sonia Celia Estefanía Lidia Irene Rebeca Marina Nerea Aitana Gloria Margarita Soledad Milagros Begoña Remedios Consuelo Encarnación Fátima Leticia Miriam Rodrigo Adolfo Agustín Alfonso Alfredo Alonso Amadeo Ambrosio Anselmo Aurelio Baltasar Benjamín Bernardo Bruno Camilo Cándido Cayetano César Cipriano Clemente Cristian Cristóbal Damián Darío Delfín Demetrio Domingo Edgar Edmundo Efraín Elías Eloy Emanuel Ernesto Esteban Eugenio Evaristo Ezequiel Fabián Federico Felipe Félix Fermín Fidel Florencio Froilán Gabriel Gerardo Germán Gregorio Guillermo Gustavo Héctor Hilario Hipólito Honorio Horacio Hugo Ignacio Ildefonso Isaac Isidro Ismael Jacinto Jaime Jairo Jerónimo Joan Joel Jonatan Jordi Josué Juan Julián Julio Lázaro Leandro Leonardo León Lisandro Lorenzo Luciano Lucas Luis Marcelo Marco Martín Mateo Matías Mauricio Máximo Maximino Melchor Mohamed Moisés Nacho Nicolás Noé Norberto Octavio Olegario Omar Orlando Osvaldo Oswaldo Pascual Patricio Paulino Plácido Rafa Raimundo Reinaldo Remigio Renato Ricard Rigoberto Rogelio Román Salvador Samuel Saúl Sebastián Segundo Severino Silvestre Simón Tadeo Telmo Teodoro Tomás Toño Tristán Ulises Urbano Valentín Vicente Virgilio Xabier Xaime Xacobe Xurxo Xesús Xavier Yago Yeray Zacarías Alex Aleix Aitor Alan Aarón Abel Abraham Adán Aníbal Arturo Axel Bartolomé Benito Blas Borja Bosco Carles Cosme Dionisio Eder Edu Eladio Elisardo Eliseo Emiliano Enzo Eusebio Fausto Faustino Genaro Gumersindo Iker Iñaki Iñigo Isaías Jon Kevin Leo Lino Lluís Manu Marc Marino Marcelino Mikel Nelson Néstor Nuno Oier Oliver Oriol Pau Paco Pepe Pol Quique Ramiro Roque Rufino Santos Sixto Tiago Toni Vasco Walter Wilson Xoel Xián Xerardo Xulio Anxo Aldán Breixo Cibrán Denís Duarte Hadrián Lois Martiño Roi Rodolfo Rosendo Uxío Xaquín Ahmed Ali Youssef Rachid Karim Hamid Ibrahim Mustafa João Paulo Rui Luca Andrei Alexandru Marius Florin Mihai Bogdan Lucian Albano Alexis Amancio Amaro Andoni Aser Atilano Avelino Bautista Bernabé Casimiro Celso Cirilo Crisanto Dámaso Eleuterio Epifanio Eutimio Eulogio Feliciano Fulgencio Gaspar Gervasio Graciano Hermenegildo Higinio Ireneo Isidoro Jenaro Lamberto Ladislao Liborio Macario Macías Nazario Nemesio Olimpio Onofre Pancracio Pelayo Perfecto Porfirio Primitivo Prudencio Querubín Robustiano Rómulo Rosario Rufo Servando Sinforiano Tiburcio Timoteo Tirso Toribio Venancio Vidal Zenón Adela Adelaida Adoración África Agustina Aida Ainhoa Alba Alejandra Alexandra Alma Almudena Amalia Amelia Ana Anabel Andrea Ángela Angelina Anna Antonia Araceli Aránzazu Ariadna Asunción Aurora Azucena Bárbara Belén Berta Blanca Brenda Brígida Candela Carla Carlota Carolina Catalina Cecilia Celestina Chus Clara Clotilde Concha Constanza Cora Dafne Daniela Débora Delia Diana Dolors Dora Edith Elisa Elisabet Elvira Emma Eugenia Eva Ester Estela Fabiola Felisa Fernanda Filomena Flora Francisca Frida Gabriela Gema Genoveva Georgina Gisela Graciela Guadalupe Helena Herminia Hortensia Ida Inma Inmaculada Ione Irma Isabella Jessica Jimena Joana Josefina Juana Judith Julia Juliana Karen Karina Katia Lara Lourdes Lola Luisa Luna Luz Macarena Magdalena Maite Manoli Mar Marga Maribel Marisa Marisol Marlene Martina Matilde Maruja Mayte Melania Mercè Mireia Mireya Naiara Nancy Natividad Noa Nieves Nora Norma Olalla Olga Olivia Oriana Paloma Penélope Petra Pura Purificación Rita Rosa Rosalía Rosana Roxana Sabela Sabrina Sara Saray Selena Sheila Sofía Sol Soraya Tania Tatiana Tere Trinidad Valeria Vanessa Vega Virginia Vera Vicenta Victoria Violeta Vivian Wendy Ximena Yaiza Yasmina Yurena Zaida Zoe Xiana Xiomara Xenia Xoana Anxela Dores Estrela Icía Lúa Maruxa Carme Montse Pili Puri Conchi Charo Chelo Loli Merche Nati Paqui Rosi Tati Yoli Marian Lucrecia Leire Maialen Nahia Idoia Miren Amaia Garazi Edurne Jenifer Jennifer Yoana Amina Ioana Mihaela Oana Abigail Alondra Anais Alejandrina Anunciación Aurelia Baltasara Bernarda Bibiana Camila Cándida Casilda Cayetana Clementina Dalia Damiana Elia Eloísa Emilia Engracia Esmeralda Etelvina Eulalia Fabiana Flavia Florentina Gertrudis Gracia Heidi Honorina Hilda Imelda Iratxe Isolina Jacinta Jazmín Jordana Laia Lilian Liliana Lina Lorenza Lucila Maica Malena Marcela Marcelina Margot Mariana Marilú Mauricia Mina Nélida Nicolasa Nilda Noemí Octavia Ofelia Palmira Paola Pascuala Patrocinio Paulina Perla Piedad Priscila Rafaela Raimunda Regina Reyes Rufina Salomé Salud Samanta Silvana Socorro Sonsoles Telma Tomasa Ursula Valentina Valle Vilma Wilma Yanira Zulema Adriana Aroa Ainara Ainoa Alana Mariña Iris Leyre Elsa Erika Érica Estíbaliz Gala Xulia Uxue Ruth Rut Mayra Mara Míriam Jéssica Luana Nayara Naira Nadia Nazaret Nekane Paz Pía Antonella Celeste Abril Carmela Mía Lía Gael Izan Thiago Unai Asier Ander Erik Eric Iago Antón Fran Dani Nico Javi Álex Martí Jacobo Teo Bieito Marcial Pío Fabio Adriano Hernán Gastón Facundo Florencia Micaela Yanina Yesica Romina Brisa Itziar Maider Naroa Mariola Encarna Pepa Alberta Bea Cris Belinda Fiona Greta Ivonne Lucinda Melisa Melissa Nayra Nidia Paulette Selene Xela'.split(' ').map(w => [norm(w), w]);
/* (8.6.3) Diccionario de lo que sale en las etiquetas de tu zona (nombres, apellidos, palabras de tus calles, localidades,
   tipos de vía y de piso) y arreglo de palabras mal leídas SOLO por los fallos típicos del lector: 0/o, I/l/1, rn/m, c/e/q, u/n…
   Una palabra que ya existe no se toca; una que no existe se cambia solo si hay un arreglo claro y único. */
const STYPES = 'Calle Rúa Avenida Lugar Camino Camiño Estrada Carretera Plaza Praza Paseo Travesía Barrio Urbanización Polígono Ronda Callejón Baixada Subida Número'.split(' ');
const DETW = 'Ayuntamiento Piso Bajo Baixo Portal Casa Puerta Escalera Planta Izquierda Derecha Izq Dcha Ático Local Bloque Chalet Nave Edificio Interior'.split(' ');
const OCRC = {}; /* pares de letras que el lector confunde (en los dos sentidos) */
for (const [x, y] of ['o0', 'il', 'l1', 'i1', 's5', 'b8', 'b6', 'ce', 'cq', 'co', 'eo', 'ue', 'un', 'ua', 'nr', 'ao', 'ae', 'lt', 'it', 'ft', 'hb', 'vy', 'gq', 'mn', 'pa']) { OCRC[x] = (OCRC[x] || '') + y; OCRC[y] = (OCRC[y] || '') + x; }
const skel = k => k.replace(/rn/g, 'm').replace(/cl/g, 'd').replace(/vv/g, 'w').replace(/[1l|!]/g, 'i').replace(/0/g, 'o').replace(/5/g, 's');
let lexC = null;
function lexicon() {
  const own = ownNames(); if (lexC && lexC.own === own) return lexC;
  const m = new Map(), sk = new Map();
  const add = (w, kind) => {
    const k = norm(w); if (k.length < 3 || PARTICLE.test(k)) return;
    const e = m.get(k); if (!e) m.set(k, { w, kinds: kind }); else { for (const c of kind) if (!e.kinds.includes(c)) e.kinds += c; if (accents(w) > accents(e.w)) e.w = w; }
  };
  for (const w of ACC) add(w, 'n');
  for (const [, w] of FIRST) add(w, 'nf');
  for (const [, w] of SURNAMES) add(w, 'n');
  for (const n of myNames()) for (const w of n.split(/[\s.\-]+/)) if (!/\d/.test(w)) add(w, 's');
  for (const t of [...TOWNS, 'Pontevedra', 'Cedeira', 'Cesantes', 'Chapela', 'Reboreda', 'Ventosela', 'Trasmañó', 'Vilar']) for (const w of t.split(' ')) add(w, 't');
  for (const w of STYPES) add(w, 's');
  for (const w of DETW) add(w, 'd');
  for (const [k, e] of m) { const x = skel(k); const o = sk.get(x); sk.set(x, o && o !== e ? 'many' : e); }
  return lexC = { own, m, sk };
}
/* la palabra arreglada con la forma de lo leído (MAYÚSCULAS, Título o minúsculas) */
const asCase = (w, like) => /^\P{Ll}+$/u.test(like) && like.length > 1 ? w.toUpperCase() : /^\p{Ll}/u.test(like) && !/\p{Lu}/u.test(like) ? w.toLowerCase() : w;
/* kinds: n = nombres y apellidos, s = calles, t = localidades, d = piso/portal… */
/* señales de una palabra mal leída (y no de una palabra rara pero buena): cifras, mayúsculas sueltas por dentro, letras dobles raras… */
const broken = (w, row = '') => /\p{L}\d|\d\p{L}/u.test(w) || /\p{Ll}\p{Lu}/u.test(w) || (/^\p{Lu}{2,}/u.test(w) && /\p{Ll}/u.test(w.slice(1))) || /^\p{Lu}\p{Ll}*\p{Lu}/u.test(w) && w.length > 3 && !/\p{Ll}\p{Lu}/u.test(w) && false
  || /(uu|ii|rn[iíaeo]n|nn[^a]|[bcdfgjklmnpqrstvxz]ñ|ñ[bcdfgjklmnpqrstvxzñ])/i.test(w) || (/^l\p{Lu}|^l[vbcdfgjkmnpqstvxz]/u.test(w)) || (/^\p{Ll}/u.test(w) && /(^|\s)\p{Lu}\p{Ll}/u.test(row) && !PARTICLE.test(w))
  || /^I[eaou](?!go|landa|ana|ago)/.test(w);
function lexFix(word, kinds = 'nstd') {
  const k = norm(word); if (k.length < 3) return word;
  const { m, sk } = lexicon(), ok = e => e && e !== 'many' && [...e.kinds].some(c => kinds.includes(c));
  const hit = m.get(k);
  if (hit) return ok(hit) && accents(hit.w) > accents(word) && norm(hit.w) === k ? asCase(hit.w, word) : word; /* existe: solo se le ponen tildes o eñe */
  if (k.length < 4 || !/^[\p{L}0-9|!]+$/u.test(word)) return word;
  const s1 = sk.get(skel(k)); if (ok(s1)) return asCase(s1.w, word);
  /* una letra cambiada por otra que el lector confunde (no la última vocal en nombres: Ferreiro/Ferreira son dos apellidos) */
  const found = new Set();
  for (let i = 0; i < k.length; i++) for (const r of OCRC[k[i]] || '') {
    if (i === k.length - 1 && /[aeo]/.test(k[i]) && /[aeo]/.test(r) && !kinds.includes('t')) continue;
    const e = m.get(k.slice(0, i) + r + k.slice(i + 1)); if (ok(e)) found.add(e);
  }
  if (k.length >= 4) for (const [a, b] of [['rn', 'm'], ['m', 'rn'], ['cl', 'd'], ['d', 'cl'], ['ii', 'u']]) {
    for (let i = k.indexOf(a); i >= 0; i = k.indexOf(a, i + 1)) { const e = m.get(k.slice(0, i) + b + k.slice(i + a.length)); if (ok(e)) found.add(e); }
  }
  return found.size === 1 ? asCase([...found][0].w, word) : word;
}
/* palabras partidas por un hueco («Car la», «AVE NIDA», «pon Teved Ra»): se juntan si juntas son una palabra conocida y sueltas no */
function lexJoin(t) {
  const { m } = lexicon(), known = w => { const k = norm(w); return k.length >= 3 && m.has(k); };
  const tok = t.split(' ');
  for (let i = 0; i < tok.length - 1; i++) {
    if (!/^\p{L}+[0-9]?$/u.test(tok[i]) || !/^\p{L}+[0-9]?$/u.test(tok[i + 1])) continue;
    for (const n of [3, 2]) {
      if (i + n > tok.length || !tok.slice(i, i + n).every(x => /^\p{L}+[0-9]?$/u.test(x))) continue;
      const parts = tok.slice(i, i + n), j = parts.join('');
      if (parts.filter(known).length === n && parts.every(x => x.length >= 3)) continue;
      if (parts.some(x => (known(x) && x.length >= 3) || SPLITOK.test(x.toLowerCase())) && !parts.some(x => !known(x) && !SPLITOK.test(x.toLowerCase()) && x.length >= 2)) continue; /* «Torre De» no se junta */
      const f = known(j) ? j : lexFix(j, 'nsd'); if (!known(f)) continue;
      tok.splice(i, n, /^\p{Lu}/u.test(parts[0]) && /\p{Ll}/u.test(j) ? f[0].toUpperCase() + f.slice(1) : f); break;
    }
  }
  return tok.join(' ');
}
function fixName(t) {
  const first = t.split(' ')[0], fk = norm(first);
  const known = ACCENTED.has(fk) || FIRST.some(([n]) => n === fk) || SURNAMES.some(([n]) => n === fk);
  if (fk.length >= 5 && !known) {
    const lf = lexFix(first, broken(first, t) ? 'n' : 'f'); if (lf !== first) return fixName(lf + t.slice(first.length)); /* el nombre de pila: la lista es grande, se arregla aunque no se vea roto */
    const c = broken(first, t) && FIRST.map(([n, w]) => [alike(fk, n), w, n]).sort((a, b) => b[0] - a[0])[0]; /* (8.6.3) solo si parece mal leído (Lisardo no pasa a Elisardo) */
    /* (8.6.2) un nombre que solo añade o quita letras al final de otro (Adriana/Adrián, Albert/Alberto) es otro nombre: no se cambia */
    const other = c && (fk.startsWith(c[2].slice(0, -1)) || c[2].startsWith(fk.slice(0, -1))) && fk.length !== c[2].length && /^\p{L}+$/u.test(first) && !/[0-9|]/.test(first);
    if (c && c[0] >= 0.74 && !other) t = c[1] + t.slice(first.length);
  } else if (fk.length === 4 && !known) { /* nombre corto con una letra perdida (Ulio → Julio): se elige entre los candidatos de la lista */
    const c = FIRST.filter(([n]) => n.length === 5 && n.slice(1) === fk); /* (8.6.5) solo la primera letra perdida (Ulio → Julio); «Jair» no pasa a «Jairo» */
    if (c.length) t = c[0][1] + t.slice(first.length); /* si hay varios (Julio/Xulio) gana el que va antes en la lista */
  }
  return t.split(' ').map(w => {
    const k = norm(w); if (k.length < 3 || PARTICLE.test(k)) return w;
    { const lw = w.toLowerCase(), f = FIRST.find(([, x]) => x.toLowerCase() === lw); if (f) return f[1]; } /* (8.6.2) escrito tal cual como un nombre de la lista (Mariña, Cristian): se respeta */
    if (ACCENTED.has(k)) return ACCENTED.get(k);
    if (SURNAMES.some(([n]) => n === k)) return w;
    { const f = FIRST.find(([n]) => n === k); if (f) return f[1]; } /* (8.6.2) un nombre de pila conocido no se cambia por otro parecido (Adriana ≠ Adrián) */
    /* (8.6.3) antes se cambiaba por cualquier apellido a una letra (Costas → Costa, Ferreiro → Ferreira); ahora solo por los fallos típicos del lector */
    return broken(w, t) ? lexFix(w, 'n') : w;
  }).join(' ');
}
/* limpia lo que el lector suele meter en un nombre: títulos, símbolos sueltos, ceros por oes y apellidos partidos */
function cleanName(t) {
  t = tidy(t).replace(/^\s*(nombre|name|att\.?|a\/a|para|cliente|sra?\.?|dña\.?|d\.)\s*[:.]?\s+/i, '')
    .replace(/(?<=\p{L}{2})[015|]|[015|](?=\p{L}{2})/gu, (c, i, all) => { const x = ({ 0: 'o', 1: 'i', 5: 's', '|': 'l' })[c]; return /\p{Lu}/u.test(all[i + 1] || all[i - 1]) ? x.toUpperCase() : x; })
    .replace(/(?<![\p{L}\d])[^\p{L}\d\s]+|[^\p{L}\d\s.'’\-]+/gu, ' ').replace(/^\d{1,2}\s+|\s+\d{1,2}$/g, '').replace(/\s+/g, ' ').trim();
  t = t.replace(/(?<![\p{L}])(?:(?!(?:de|la|el|do|da|y|e|a|o)(?![\p{L}]))\p{L}{1,2}\s+){2,}(?!(?:de|la|el|do|da|y|e|a|o)(?![\p{L}]))\p{L}{1,2}(?![\p{L}])/gu, m => m.replace(/\s+/g, ''));
  const words = [];
  for (const x of t.split(' ')) {
    const prev = words[words.length - 1];
    if (prev && /^\p{Lu}\p{Ll}+$/u.test(prev) && /^\p{Ll}{1,4}$/u.test(x) && !PARTICLE.test(x)) words[words.length - 1] += x;
    else if (prev && /^\p{Lu}\p{Ll}?$/u.test(prev) && !PARTICLE.test(prev) && /^\p{Ll}{3,}$/u.test(x)) words[words.length - 1] += x; /* (8.6.3) «He rminio» */
    else words.push(x);
  }
  { const row = words.join(' '); words.splice(0, words.length, ...words.map(w => { if (!broken(w, row)) return w; const f = lexFix(w, 'n'); if (f !== w) return f;
      /* sin arreglo conocido: al menos la I/l según el resto de la palabra («QUlROGA» → «QUIROGA», «outeiraI» → «outeiral») */
      return /\p{Lu}{2}/u.test(w) ? w.replace(/l/g, 'I') : w.length > 1 && /\p{Ll}{2}/u.test(w) ? w[0] + w.slice(1).replace(/I/g, 'l') : w; })); } /* (8.6.3) «CeIla», «QUlROGA», «lván» antes de pasar a mayúsculas/minúsculas */
  /* "MANUEL MARTINEZ" o "maria" se escriben como un nombre */
  const flat = words.join(' ').replace(/(?<![\p{L}\d])\p{Lu}{3,}(?![\p{L}\d])/gu, w => PARTICLE.test(w.toLowerCase()) ? w.toLowerCase() : w[0] + w.slice(1).toLowerCase()), mixed = /\p{Ll}/u.test(flat) && /\p{Lu}/u.test(flat);
  return fixName(mixed ? flat.split(' ').map((x, i) => /^\p{Ll}/u.test(x) && !(i && PARTICLE.test(x)) ? x[0].toUpperCase() + x.slice(1) : x).join(' ') /* (8.6.3) «Ieandra outeiral» → «Outeiral» */ : words.map((x, i) => { const low = x.toLowerCase(); return i && PARTICLE.test(low) ? low : low.replace(/(^|[-'’])\p{L}/gu, m => m.toUpperCase()); }).join(' '));
}
/* una línea con tipo de vía o con número es parte de la dirección, nunca un nombre (antes «Camiño De Antreleiras 5» salía como el nombre «Camilo De Antreleiras») */
/* (8.5.6) un «nombre» que en realidad es un trozo de dirección (calle de tu zona, localidad, portal, piso, casa…). Ante la duda, mejor sin nombre */
const ADDRW = /(?<!\p{L})(edificio|edif|bloque|blq|portal|escalera|esc|planta|bajo|baixo|piso|casa|chalet|nave|local|urbanizacion|parroquia|lugar|aldea|barrio|km|apartado|pudo|parcela|finca|vivienda|izq|izquierda|dcha|derecha|atico|interior|puerta|letra|numero|num)(?!\p{L})/u;
let streetKeys = null, firstSet = null, surSet = null;
const TMPLW = ['sender', 'delivery', 'category', 'normal', 'recipient', 'destinatario', 'remitente', 'shipping', 'return', 'weight', 'tracking', 'consignee'];
function addrish(t, address = '') {
  if (!t) return false;
  const n = norm(t), w = n.split(/\s+/).filter(Boolean), k = n.replace(/[^a-z0-9]/g, '');
  if (/\d/.test(t) || STREET.test(t) || NOTNAME.test(t) || ADDRW.test(n)) return true;
  /* (8.6.3) textos fijos de la plantilla mal leídos («Sunder», «Delivary», «Categorv») */
  if (w.length <= 2 && w.some(x => x.length >= 5 && TMPLW.some(y => alike(x, y) >= 0.7))) return true;
  if (TOWNS.some(x => norm(x) === n)) return true;
  firstSet ||= new Set(FIRST.map(([f]) => f)); surSet ||= new Set(SURNAMES.map(([f]) => f));
  const person = firstSet.has(w[0]);
  /* una calle o lugar de tu zona, tal cual (salvo que empiece por un nombre de pila: «Rosalía de Castro» puede ser una persona) */
  streetKeys ||= new Set(myNames().map(x => norm(x).replace(/[^a-z0-9]/g, '')));
  if (!person && k.length >= 5 && streetKeys.has(k)) return true;
  if (address) {
    const a = norm(address).replace(/[^a-z0-9]/g, '');
    if (k.length >= 5 && a.includes(k)) return true;
    /* dos palabras o más de la calle de esta misma dirección */
    const aw = new Set(norm(address.split(',')[0]).split(/[^a-z0-9]+/).filter(x => x.length >= 4));
    if (!person && w.filter(x => aw.has(x)).length >= 2) return true;
    /* una palabra que es el nombre de la calle de esta dirección y no es nombre ni apellido («Camilo De Antreleiras» con Camiño de Antreleiras) */
    if (w.some(x => x.length >= 5 && aw.has(x) && streetKeys.has(x) && !firstSet.has(x) && !surSet.has(x))) return true;
  }
  return false;
}
const asName = r => { if (STREET.test(r.text) || hasNumber(r.text) || junk(r.text)) return null; const t = cleanName(r.text); return looksName(t) && !addrish(t) && !lone(t) ? { t, conf: r.conf ?? 0.9 } : null; };
/* (8.7.3) una sola palabra que no es nombre ni apellido conocido («Lpo», «Veepee») no es un nombre */
const nameWord = w => { const e = lexicon().m.get(norm(w)); return !!e && /[nf]/.test(e.kinds); };
const lone = t => !/\s/.test(t.trim()) && t.trim().length < 5 && !nameWord(t);
const knownFirst = t => { const w = cleanName(t).split(' '); return w.length >= 2 && FIRST.some(([f]) => f === norm(w[0])); };
/* un apellido suelto debajo del nombre («María del Carmen Méndez» / «Fisteos») */
const lone1 = r => { if (STREET.test(r.text) || hasNumber(r.text) || junk(r.text)) return null; const t = cleanName(r.text); return /^\p{Lu}\p{Ll}{4,}$/u.test(t) && looksName(t) && !addrish(t) ? { t, conf: r.conf ?? 0.9, solo: true } : null; };
function findName(block, at, header, headerRow) {
  const none = { t: '', conf: 0 };
  const inline = header === 'to' && headerRow ? cleanName(headerRow.text.replace(HEAD, '')) : '';
  if (inline && looksName(inline)) return { t: inline, conf: headerRow.conf ?? 0.9 };
  const rest = block.slice(at + 1);
  if (header === 'to') return rest.map(asName).reverse().find(Boolean) || none;
  const found = []; let below = block[at], skipped = 0;
  for (const r of rest) {
    /* (8.5.6) entre el nombre y la calle puede ir una línea que no cuenta («PUDO: PaackGo…»): con un nombre de pila conocido se mira algo más lejos */
    const gapMax = Math.max(r.h, below?.h || 0) * (!found.length && knownFirst(r.text) ? 5.5 : 3);
    if (below && below.y - (r.y + r.h) > gapMax) break;
    const n = asName(r) || (found.length ? null : lone1(r)); below = r;
    /* (8.7.3) si la de abajo ya es un nombre completo, la de encima es otra cosa (remitente, ciudad…); solo se juntan un nombre partido en dos líneas */
    if (n && found.length && knownFirst(found[0].t) && !knownFirst(n.t)) break;
    if (n) found.unshift(n); else if (found.length || ++skipped > 2) break;
    if (found.length === 2) break;
  }
  if (found.length === 1 && found[0].solo) return none;
  return found.length ? { t: found.map(f => f.t).join(' '), conf: Math.min(...found.map(f => f.conf)) } : none;
}
/* clientes que ya has guardado: corrigen la lectura y, por dirección, sugieren el nombre */
const key1 = t => bare(t || '').replace(/[^a-z0-9]/g, '');
const addrKey = t => { const k = key1((t || '').replace(/\b36\d{3}\b.*$/, '')); return k.length >= 6 ? k + ((t || '').match(/\b\d{5}\b/) || [''])[0] : ''; };
/* parecido entre dos textos (1 = iguales). Mismo cálculo de siempre, pero con dos filas reutilizadas en vez de crear una por letra */
let alikeP = new Uint16Array(64), alikeC = new Uint16Array(64);
function alike(a, b) {
  if (!a || !b) return 0;
  const lb = b.length;
  if (alikeP.length <= lb) { alikeP = new Uint16Array(lb + 1); alikeC = new Uint16Array(lb + 1); }
  let prev = alikeP, cur = alikeC;
  for (let k = 0; k <= lb; k++) prev[k] = k;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i; const ca = a[i - 1];
    for (let k = 1; k <= lb; k++) { const x = prev[k] + 1, y = cur[k - 1] + 1, z = prev[k - 1] + (ca === b[k - 1] ? 0 : 1); cur[k] = x < y ? (x < z ? x : z) : (y < z ? y : z); }
    const t = prev; prev = cur; cur = t;
  }
  return 1 - prev[lb] / Math.max(a.length, lb);
}
/* entregas con destinatario, de la más reciente a la más antigua, con sus claves ya calculadas.
   Se rehace solo si cambian las entregas (antes se ordenaba todo y se recalculaba en cada lectura de etiqueta) */
let knownC = { of: null, n: -1, list: null };
function knownList() {
  if (knownC.of === records && knownC.n === records.length) return knownC.list;
  /* (8.5.6) si alguna entrega se guardó con un trozo de dirección como nombre, ese nombre no se propone (la entrega no se toca) */
  const list = records.filter(r => r.addressee && !addrish(r.addressee, r.address)).sort((a, b) => (b.edited || b.at) - (a.edited || a.at))
    .map(r => ({ who: r.addressee, address: r.address || '', ad: addrKey(r.address), m: key1(r.addressee) }));
  knownC = { of: records, n: records.length, list }; return list;
}
function known(name, address) {
  const n = key1(name), ad = addrKey(address), cp = (address.match(/\b\d{5}\b/) || [])[0];
  let best = '', score = 0; const here = [], seen = new Map();
  for (const r of knownList()) {
    const same = ad && r.ad === ad;
    if (same && !here.includes(r.who)) here.push(r.who);
    if (!n || !(same || (cp && r.address.includes(cp)))) continue;
    const m = r.m; if (Math.abs(m.length - n.length) > n.length * 0.4) continue;
    /* tope: nunca se parecen más que lo que permite la diferencia de longitud; si no llega, ni se calcula */
    const top = 1 - Math.abs(m.length - n.length) / Math.max(m.length, n.length, 1), need = same ? 0.7 : 0.9;
    if (top < need || top <= score) continue;
    let s = seen.get(m); if (s === undefined) seen.set(m, s = alike(n, m));
    if (s > score && s >= (same ? 0.7 : 0.9)) { score = s; best = r.who; }
  }
  return { best, here: here.slice(0, 3) };
}
/* toques rápidos para cambiar el nombre si no es el bueno */
function suggest(list) {
  const seen = new Set([key1($('#addressee').value)]);
  $('#names2').replaceChildren(...list.filter(t => t && !addrish(t, $('#address').value) && !seen.has(key1(t)) && seen.add(key1(t))).slice(0, 4).map(t => {
    const b = document.createElement('button'); b.textContent = t; b.type = 'button';
    b.onclick = () => { const old = $('#addressee').value; $('#addressee').value = t; if (old) b.textContent = old, t = old; else b.remove(); };
    return b;
  }));
}
/* (8.6.2) lo que el lector suele romper en algunas letras (iMile): «Cami ño», «Figuer oa», «Crucei ro» se juntan;
   el icono «TO» pegado a la calle se quita; la İ turca se lee como I */
const SPLITOK = /^(de|del|do|da|dos|das|la|las|los|el|en|no|na|nos|nas|ao|á|ó|y|e|o|a|as|os|con|por|sin|san|bis|esq|izq|dch|pta|km|ud|uds)$/;
const PIN = /^[(\[]?(?:T[O0]|FROM)[)\].:,]?$/;
function unsplit(t) {
  t = t.replace(/İ/g, 'I').replace(/ı/g, 'i').replace(/,(?=\p{L}{3})/gu, ', ')
    /* (8.7.3) una ele minúscula al empezar palabra y ante consonante es una I mayúscula («lglesias», «lgrexa», «lván»); «0tero» es «Otero» */
    .replace(/(?<![\p{L}\d])[lJ](?=[bcdfgkmnpqrstvxz]\p{Ll})/gu, 'I').replace(/(?<![\p{L}\d])0(?=\p{Ll}{3})/gu, 'O').replace(/(?<=\p{L})!/gu, '')
    /* (8.7.4) letras de más que mete el lector: la eñe no va pegada a otra ene («Montesiñna»), ni la O a un cero («EDUARDO0») */
    .replace(/(?<![\p{L}\d])J(?=gl|GL)/gu, 'I').replace(/ñ[nñ]+|n+ñ/g, 'ñ').replace(/Ñ[NÑ]+|N+Ñ/g, 'Ñ').replace(/(?<=\p{L}{2})(o0|0o)(?![\d])/gu, 'o').replace(/(?<=\p{L}{2})(O0|0O)(?![\d])/gu, 'O').replace(/(\p{L})\1{2,}(?=\p{L})/giu, '$1$1');
  /* el icono «TO» / «FROM» de iMile, con o sin signos pegados («TO)», «(TO», «T0»), suelto o pegado a otra línea; «SHIP TO:» se queda */
  const w = t.trim().split(/\s+/);
  if (w.length > 1 && !/^(ship|deliver|send|bill|return)$/i.test(w[w.length - 2]) && PIN.test(w[w.length - 1])) w.pop();
  if (w.length > 1 && PIN.test(w[0]) && /[)\]]$|^[(\[]/.test(w[0])) w.shift();
  t = w.join(' ');
  if (PIN.test(t) && /[)\](\[.,]|0/.test(t)) return 'TO';
  /* letras leídas como cifras dentro de una palabra («Vaqueir0», «LEMO5», «Baj0»); los códigos (C2104…, PON1) no se tocan */
  t = t.replace(/(?<![\p{L}\d])[\p{L}8][\p{L}01568]{2,}(?![\p{L}\d])/gu, x => {
    const d = (x.match(/\d/g) || []).length; if (!d || d > 1 || (x.match(/\p{L}/gu) || []).length < 3 || /^\p{Lu}+\d$/u.test(x) && x.length <= 4) return x;
    const f = lexFix(x); if (f !== x) return f; if (/[68]/.test(x)) return x; return x.replace(/0/g, /\p{Lu}/u.test(x.slice(-2)) ? 'O' : 'o').replace(/5/g, /\p{Lu}/u.test(x.slice(-2)) ? 'S' : 's');
  });
  t = t.replace(/(?<=\p{L}{4})([nN])(?=[º°]\s*\d)/gu, ' $1'); /* (8.7.4) «ARENALN° 24» es «ARENAL N° 24» */
  t = t.replace(/(?<=\p{Ll}{4})(?=\p{Lu}\p{Ll}{2})/gu, ' '); /* (8.7.5) «AvenidaSanta» son dos palabras */
  t = lexJoin(t);
  /* en una línea con número (dirección): palabras de calle, localidad o piso mal leídas («Lngar», «Plso», «Ustrada») */
  if (/\d/.test(t) && !/\d{6,}/.test(t)) t = t.replace(/(?<![\p{L}\d])\p{L}{4,}(?![\p{L}\d])/gu, x => lexFix(x, 'std'));
  return t.replace(/(?<!\p{L})(\p{Lu}\p{Ll}{2,}) (?!n\s*[°.\d])(\p{Ll}{1,3})(?![\p{L}\d\/])/gu, (m, a, b) => /* (8.7.4) la n de «n°18» no es de la calle («Marenco n°18» daba «Marencon°18») */ SPLITOK.test(b) || (b.length === 3 && (FIRST.some(([n]) => n === norm(b)) || SURNAMES.some(([n]) => n === norm(b)))) ? m : a + b);
}
/* «Cruceiro, O» → «O Cruceiro» (el artículo de las parroquias gallegas va delante) */
const townArt = a => a.replace(/(\d{5}\s+)([^,\d]+?),\s*(O|A|Os|As)\s*(?:\([^)]*\))?\s*,?\s*$/u, '$1$3 $2');
function candidates(lines) {
  lines = lines.map(l => { const t = unsplit(l.text); return t === l.text ? l : { ...l, text: t }; });
  const rows = toRows(lines), out = [];
  /* (8.5.6) código postal gastado («36640», «3669»): si la etiqueta trae aparte uno de tu zona bien impreso
     (Paack lo pone grande y girado junto al código de barras) y el de la línea de la localidad se le parece, vale el bueno */
  {
    const zoneCp = c => myCps().includes(c) || otherZones().has(c);
    const solo = [...new Set(lines.map(l => l.text.replace(/\s/g, '')).filter(t => /^\d{5}$/.test(t) && zoneCp(t)))];
    if (solo.length === 1) for (const r of rows) {
      const m = tidy(r.text).match(/^(\d{4,5})\s*[,.]?\s+(?=\p{L}{3})/u);
      if (m && m[1] !== solo[0] && !zoneCp(m[1]) && near(m[1], solo[0])) r.text = r.text.replace(m[1], solo[0]);
    }
  }
  /* (8.6.5) código postal con una cifra perdida («REDONDELA 3600»): si solo un código de tus zonas encaja, vale ese */
  if (!rows.some(r => !junk(r.text) && [...tidy(r.text).matchAll(CPR)].some(m => !/^288/.test(m[0])))) for (const r of rows) { /* (8.7.3) el 288xx del almacén de Amazon no cuenta */
    const m = r.text.match(/(?<![\d.,+-])36\d{2}(?![\d-])/); if (!m || !/\p{L}{4}/u.test(r.text)) continue;
    const fit = myCps().filter(c => [...c].some((_, i) => c.slice(0, i) + c.slice(i + 1) === m[0]));
    if (fit.length === 1) r.text = r.text.replace(m[0], fit[0]);
  }
  for (const row of rows) {
    if (junk(row.text)) continue;
    const text = tidy(row.text), m = [...text.matchAll(CPR)].pop();
    if (!m) continue;
    const cp = m[0];
    if (/^288\d\d$/.test(cp) || /alcal[aá]\s+de\s+henares|san\s+fernando\s+de\s+henares|torrej[oó]n\s+de\s+ardoz/i.test(text)) continue; /* almacén de Amazon: remitente, no destino */
    const mine = myCps().includes(cp);
    const upper = (col) => rows.filter(r => r !== row && r.y + r.h / 2 < row.y + row.h / 2 && col(r) &&
      row.y - (r.y + r.h) < Math.max(r.h, row.h) * 9).sort((a, b) => b.y - a.y);
    let above = upper(r => sameColumn(r, row));
    /* el código postal suele ir sangrado a la izquierda: se amplía la columna solo si no hay nada más */
    if (!above.some(r => !junk(r.text) && hasNumber(r.text) && ![...tidy(r.text).matchAll(CPR)].length)) above = upper(r => Math.abs(r.x - row.x) < Math.max(r.h, row.h) * 6);
    /* la localidad puede ir a la derecha del código postal, en la misma línea */
    const side = !tidy(text.replace(cp, '')).replace(COUNTRY, '').trim() &&
      rows.find(r => r !== row && r.x > row.x + row.w - 4 && Math.abs((r.y + r.h / 2) - (row.y + row.h / 2)) < Math.max(r.h, row.h) * 1.1 && !junk(r.text) && /\p{L}{4}/u.test(r.text));
    /* dónde empieza el bloque: en un título de destinatario o remitente */
    let header = '', stop = above.length, headerRow = null;
    for (let i = 0; i < above.length; i++) {
      /* otra dirección por encima (con su propio código postal): un título más arriba es de esa, no de esta
         (iMile: "Sender" y su dirección van encima del destinatario, sin título "To") */
      if ([...tidy(above[i].text).matchAll(CPR)].length) break;
      const s = squash(above[i].text);
      const toC = /^to:$/i.test(s); /* (8.6.5) «TO:» con dos puntos es el título del destinatario (el «TO» suelto de iMile es su icono) */
      if (TO.test(s) || toC || FROM.test(s)) { header = TO.test(s) || toC ? 'to' : 'from'; stop = i; headerRow = above[i]; break; }
    }
    if (FROM.test(squash(text))) header = 'from';
    const block = above.slice(0, stop).filter(r => r !== side && !junk(r.text) && ![...tidy(r.text).matchAll(CPR)].length && tidy(r.text).length > 1);
    /* la localidad puede ir en la línea de encima del código postal */
    let townAbove = side ? tidy(side.text).replace(/^[^\p{L}]*\p{L}{0,2}\s+(?=\p{L}{4})/u, '') : '';
    if (!townAbove && !tidy(text.slice(m.index + 5)).replace(COUNTRY, '').trim() && !tidy(text.slice(0, m.index))) {
      const r0 = block[0];
      /* «Pontevedra,REDONDELA,» (iMile) va pegado con comas: se mira cada palabra */
      if (r0 && !hasNumber(r0.text) && !STREET.test(r0.text) && tidy(r0.text).split(' ').length <= 4 && tidy(r0.text).split(/[\s,]+/).some(w => w.length >= 6 && TOWNS.some(n => alike(norm(w), norm(n)) >= 0.75))) { townAbove = tidy(r0.text); block.shift(); }
    }
    /* la calle: la primera línea hacia arriba con palabra de vía o, si no, con número de portal */
    let at = block.findIndex((r, i) => i < 5 && STREET.test(r.text));
    const keyword = at >= 0;
    if (at < 0) at = block.findIndex((r, i) => i < 5 && hasNumber(r.text));
    /* (8.7.3) una vía más arriba que la línea con número, con una persona en medio, es la del remitente («Polígono Industrial…» / «Alejandro Gómez» / «Concepción Arenal, 24») */
    if (at > 1) {
      const j = block.findIndex((r, i) => i < at && hasNumber(r.text) && /\p{L}{4}/u.test(r.text));
      if (j >= 0 && block.slice(j + 1, at).some(r => asName(r) && knownFirst(r.text))) at = j;
    }
    const before = tidy(text.slice(0, m.index)), after = tidy(text.slice(m.index + 5));
    let street = [];
    const inline = before.match(STREET);
    if (inline) street = [before.slice(inline.index + inline[1].length)];
    else if (at >= 0) {
      /* "1, 1º" suelto: el nombre del lugar está en la línea de encima */
      if ((block[at].text.match(/\p{L}/gu) || []).length < 3 && block[at + 1]) at++;
      /* (8.6.3) «Piso 1 D», «Bajo A», «Número 65» son el piso o el portal: la calle es la línea de encima
         (si esa no tiene número, solo si no empieza por un nombre de pila, para no tomar el nombre por la calle) */
      const DETL = /^\s*(piso|bajo|baixo|portal|casa|puerta|escalera|esc\.?|planta|bloque|local|[aá]tico|n[uú]mero|n[º°.]|\d{1,2}\s*[º°ª])(?![\p{L}])/iu;
      if (!keyword && DETL.test(block[at].text) && block[at + 1] && !junk(block[at + 1].text) && /\p{L}{4}/u.test(block[at + 1].text)) {
        const up = block[at + 1].text, fw = norm(tidy(up).split(' ')[0] || '');
        if (hasNumber(up) || (block[at + 2] && !FIRST.some(([n]) => n === fw))) at++;
      }
      street = block.slice(0, at + 1).reverse().map(r => tidy(r.text));
    } else if (header === 'to' && block.length > 1) street = block.slice(0, -1).reverse().map(r => tidy(r.text));
    /* la letra del piso sola en la línea de abajo («Praza Fonte Do Mouro 1 2º» + «B») */
    if (at >= 0 && /\d\s*[º°ª]$/.test(street[street.length - 1] || '')) {
      const s0 = block[0], lone = rows.find(r => /^[A-Za-z]$/.test(tidy(r.text)) && r.y > s0.y && r.y < row.y && r.y - (s0.y + s0.h) < Math.max(s0.h, r.h) * 1.5 && r.x < s0.x + s0.w);
      if (lone) street[street.length - 1] += ' ' + tidy(lone.text).toUpperCase();
    }

    /* tira de la etiqueta Paack: "Nombre Apellidos   36691   1/1" en una sola línea */
    const stripName = (() => {
      const left = rows.find(r => r !== row && r.x + r.w <= row.x + 4 && Math.abs((r.y + r.h / 2) - (row.y + row.h / 2)) < Math.max(r.h, row.h) * 1.1 && !junk(r.text));
      const src = before || left?.text || '';
      if (header || inline || !src || townAbove) return '';
      const n = cleanName(src);
      return looksName(n) && n.split(' ').length >= 2 && !tidy(after.replace(/\b1\s*\/\s*\d+\b/g, '')).replace(COUNTRY, '') ? n : '';
    })();
    let town = (townAbove || after).replace(COUNTRY, '');
    town = tidy(town).replace(/[.,;:\s]+$/, '');
    /* iMile: «Pontevedra,REDONDELA,» -> la provincia delante sobra */
    town = town.replace(/^pontevedra\s*,\s*(?=\p{L}{3})/iu, '').replace(/[\s,]+$/, '');
    if (!town && !inline && !stripName && before && /\p{L}{3}/u.test(before)) town = before.replace(/\s+pontevedra$/i, '');
    if (!town) {
      const next = rows.filter(r => r !== row && r.y > row.y && r.y - (row.y + row.h) < row.h * 1.5 && sameColumn(r, row))[0];
      if (next && !junk(next.text) && !hasNumber(next.text)) town = tidy(tidy(next.text).replace(COUNTRY, ''));
    }
    town = town.replace(/\s*\([^)]*\)/g, '').replace(/(?<=\p{L})[\s,]+pontevedra$/iu, '').replace(/\s+E\s?S$/i, '').replace(/^[A-Z0]\s+(?=\p{L}{3})/u, 'O ').trim();
    if (town && !(/\p{Ll}/u.test(town) && /\p{Lu}/u.test(town))) town = town.toLowerCase().replace(/(^|\s)\p{L}/gu, c => c.toUpperCase()).replace(/\s(De|Del|Do|Da|Das|Dos|La)(?=\s)/g, c => c.toLowerCase());
    { const k = norm(town); const hit = TOWNS.find(n => near(k, norm(n)) && k.length >= 6); if (hit) town = hit; }
    if (/\s/.test(town)) { const w = town.split(' ').find(x => x.length >= 6 && TOWNS.some(n => alike(norm(x), norm(n)) >= 0.75)); if (w) town = TOWNS.find(n => alike(norm(w), norm(n)) >= 0.75); }
    if (/^pontevedr|^ponteuedr/i.test(town) || (town.length >= 8 && alike(norm(town), 'pontevedra') >= 0.7)) town = 'Pontevedra';
    let first = (street[0] || '').replace(/^.*?\b(direcci[oó]n|address|domicilio)\s*:\s*/i, '').replace(/^c[\/¢cet]{1,2}\.?\s+(?=\p{L})/iu, '');
    first = first.replace(/\/\s*(?=n[uú]m)/iu, ', '); /* (8.7.3) «Castelao/número 35» */
    first = first.replace(/\bmar\s*2[0o]\b/i, 'Marzo').replace(/^c?amino\b/i, 'Camino').replace(/^u[ae]\s+(?=\d)/i, 'Rúa ');
    /* (8.5.6) letras gastadas: «tua», «lua», «ua» delante del nombre de la calle es «Rúa»; «rua» se escribe «Rúa» */
    first = first.replace(/^(?:[trlfi1]?u[ae]|r[uú]a)\s+(?=\p{L}{3})/iu, 'Rúa ');
    const k = first.match(STREET);
    /* nombre y calle en la misma línea («Giovanna Martínez Mouriño Camiño De Antreleiras 5»): lo de delante de la vía es el nombre */
    /* (8.6.1) «Torre de Calle 3»: si todo es el nombre de una calle de tu zona, ni se corta ni se toma lo de delante por un nombre */
    const whole = k && k.index > 0 && spKey(spStreet(first).name), known = whole && spNames().some(c => c.k === whole);
    let leadName = '';
    if (k && k.index > 0 && !known) { const n = cleanName(first.slice(0, k.index + k[1].length)); if (looksName(n) && n.split(' ').length >= 2 && n.split(' ').some(w => { const q = norm(w); return FIRST.some(([f]) => f === q) || SURNAMES.some(([f]) => f === q); })) leadName = n; }
    /* (8.6.5) «1 RUA VIMBIOS 2d»: un número solo delante del tipo de vía es el portal; va detrás del nombre */
    const numFirst = k && k.index > 0 && !leadName && first.slice(0, k.index + k[1].length).trim().match(/^(\d{1,4}[A-Za-z]?)$/);
    if (k && !known) first = first.slice(k.index + k[1].length);
    if (numFirst) { const nm = first.match(/^\s*\S+(?:\s+(?:de|do|da|del|dos|das|la|las|los)?\s*[\p{L}][\p{L}'’.-]*)*?(?=\s+\d|\s*,|\s*$)/u); first = nm ? nm[0] + ' ' + numFirst[1] + first.slice(nm[0].length) : first; }
    if (street.length) street[0] = first;
    /* una "calle" sin ninguna palabra, o una localidad sin letras, es una mala lectura */
    { const j = street.join(' '); if (!(/\p{L}{4}/u.test(j) || (/\p{L}{3}/u.test(j) && /\d/.test(j)))) street = []; }
    if (!/\p{L}{3}/u.test(town)) town = '';
    /* primero tus zonas; el resto se lee igual que antes */
    /* iPhone: remitente de Amazon (almacén o devoluciones): su nombre va pegado a la calle de ese bloque */
    if (header !== 'to') { const ia = block.findIndex(r => /amazon|amzl|devoluciones/i.test(r.text)); if ((ia >= 0 && ia <= Math.max(at, 0) + 2) || /amazon|amzl/i.test(text)) header = 'from'; }
    if (/^(08820|08107|08755|45200|19208|50197|41703|28906)$/.test(cp)) continue; /* otros almacenes de Amazon */
    const region = mine || /^36/.test(cp) || otherZones().has(cp) ? 20 : /^(15|27|32)/.test(cp) ? 8 : 0;
    const score = region + (street.length ? 6 : 0) + (keyword || inline ? 3 : 0) + (town ? 4 : 0) + (header === 'to' ? 15 : header === 'from' ? -40 : 0);
    let who = header === 'from' || (!header && at < 0) ? { t: '', conf: 0 } : /* sin calle ni título, la línea de encima es la calle, no el nombre */ findName(block, at, header, headerRow);
    if (stripName && !who.t) who = { t: stripName, conf: row.conf ?? 0.9 };
    if (leadName && (!who.t || header !== 'to')) who = { t: leadName, conf: row.conf ?? 0.9 };
    if (!town) town = CPTOWN[cp] || (/^368(0|1)/.test(cp) ? 'Redondela' : '');
    const others = block.slice(Math.max(0, at + 1)).map(asName).filter(Boolean).map(n => n.t);
    out.push({ score: score + (mine ? 5 : 0), mine, name: who.t, conf: who.conf, others, street: street.length > 0, address: [...street, `${cp} ${town}`.trim()].filter(Boolean).join(', ') });
  }
  /* (8.7.3) sin código postal a la vista (tapado o roto): al menos la calle con su número y el nombre de encima */
  if (!out.length) {
    const i = rows.findIndex((r, i) => !junk(r.text) && STREET.test(r.text) && hasNumber(r.text) && !rows.slice(Math.max(0, i - 4), i).some(q => FROM.test(squash(q.text))) && !/astronom[ií]a|fulfil|log[ií]stic/i.test(r.text));
    if (i >= 0) {
      const row = rows[i], block = rows.slice(0, i + 1).filter(r => r === row || (sameColumn(r, row) && row.y - (r.y + r.h) < Math.max(r.h, row.h) * 9 && !junk(r.text))).reverse();
      const who = findName(block, 0, '', null), k = tidy(row.text);
      out.push({ score: 10, mine: false, name: who.t, conf: who.conf, others: [], street: true, address: k.slice(Math.max(0, k.search(STREET))).replace(/^[\s:.,]+/, '') });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
function pickAddress(lines) { return bestAddress(lines).address; }
function bestAddress(lines) {
  const best = candidates(lines)[0];
  if (!best || best.score < 0) return { address: '', name: '', conf: 0, others: [], score: -1 };
  const fix = best.mine ? fixNames : a => a;
  best.address = best.address.replace(/(?<=\p{L} )(Do|Da|De|Del|Dos|Das)(?= )/gu, m => m.toLowerCase()).replace(/(?<!\p{L})N[º°.]?\s+(\d+[A-Za-z]?)\s+(\d{1,2})\s+([A-Za-z])(?![\p{L}\d])/u, ', $1, $2º $3').replace(/(?<!\p{L})N[º°.]?\s*(\d+)(?!\d)/u, ', $1').replace(/,\s*(\d+)\s+(casa|bajo|local|chalet|nave)\b/i, (m, n, w) => `, ${n}, ${w[0].toUpperCase()}${w.slice(1).toLowerCase()}`).replace(/\s+,/g, ',');
  const low = a => a.replace(/(?<=\p{L} )(Do|Da|De|Del|Dos|Das)(?= )/gu, m => m.toLowerCase());
  /* "NÚMERO 38 A" o "número 5": el número del portal va tras una coma, como en el resto */
  best.address = best.address.replace(/(,|\s)\s*n[uú]m(?:ero|\.)?\s*(?=\d)/giu, ', ');
  /* calle escrita toda en mayúsculas (Amazon): "ESTRADA DE SOUTOMAIOR" -> "Estrada de Soutomaior" (la localidad ya se arregla aparte) */
  { const parts = best.address.split(/,\s*/), cp = parts.pop();
    best.address = [...parts.map(t => /\p{Ll}/u.test(t) || !/\p{Lu}{3}/u.test(t) ? t : t.toLowerCase().split(' ').map((w, i) =>
      i && /^(de|del|do|da|dos|das|la|las|los|e|y)$/.test(w) ? w : CAPW[w] || (w.length === 1 ? w.toUpperCase() : w.replace(/^\p{L}/u, c => c.toUpperCase()))).join(' ')), cp].join(', '); }
  return { mine: best.mine, street: best.street, score: best.score, name: best.name, conf: best.conf, others: best.others, address: low(fix(best.address.replace(/(\d)\. (?=\d+[º°])/g, '$1, ').replace(/(?<![\p{L}\d])Rua(?![\p{L}\d])/gu, 'Rúa').replace(/(^|, |Lugar |R[uú]a )0 (?=[A-ZÀ-Ý])/g, '$1O ')
    .replace(/(?<![\p{L}])(coruna|espana|porrino|caniza|vina|pena|montana|lameirinas|fontaina|cami[nk]?o|ocana)(?![\p{L}])/giu, w => ENE[w.toLowerCase().replace(/^cami.*o$/, 'camino')] || w))) };
}
const CAPW = { atico: 'Ático', 'ático': 'Ático', rua: 'Rúa', camino: 'Camino', izquierda: 'Izquierda', izda: 'Izda', dcha: 'Dcha', bajo: 'Bajo' };
function rotate(c, quarters) {
  const r = document.createElement('canvas'); if (quarters % 2) { r.width = c.height; r.height = c.width; } else { r.width = c.width; r.height = c.height; }
  const g = r.getContext('2d'); g.translate(r.width / 2, r.height / 2); g.rotate(quarters * Math.PI / 2); g.drawImage(c, -c.width / 2, -c.height / 2);
  return r;
}
/* (8.7.3) la misma etiqueta se lee varias veces; antes mandaba una sola lectura. Ahora se elige entre todas:
   la dirección con más datos y más repetida, y el nombre palabra a palabra (gana la palabra conocida y, si no, la más repetida) */
const plain = t => norm(t || '').replace(/[^a-z0-9]/g, ''), low = t => t.toLowerCase().replace(/[\s.,]+/g, '');
function voteAddress(reads) {
  let top = null, high = -1e9;
  reads.forEach((r, i) => {
    if (!r.address) return;
    const line = r.address.split(',')[0], st = spStreet(line), k = plain(r.address);
    let q = r.score + (/\d/.test(r.address.replace(/\b\d{5}\b.*$/, '')) ? 3 : 0) + (st.k.length >= 4 && (realHit((r.address.match(/\b\d{5}\b/) || [''])[0], st.name) || spNames().some(c => c.k === st.k || (st.k.length > 6 && st.k.endsWith(c.k) && c.k.length > 5))) ? 4 : 0);
    q -= 2 * (r.address.match(/[^\p{L}\p{M}\d\s,.'’ºª°\/()-]|\p{Ll}\d\p{Ll}/gu) || []).length;
    q -= 1.5 * (line.match(/(?<![\p{L}\d])\p{L}{4,}(?![\p{L}\d])/gu) || []).filter(w => broken(w)).length; /* (8.7.4) palabras imposibles */
    q += reads.reduce((n, o, j) => { if (j === i || !o.address) return n; const a = alike(low(r.address), low(o.address)); return n + (a >= 0.8 ? 1.5 * a : 0); }, 0);
    if (q > high) { high = q; top = r; }
  });
  return top;
}
function voteName(list) { /* [{ t, conf }] de las lecturas, ya sin trozos de dirección */
  const word = w => PARTICLE.test(w) ? 0.2 : nameWord(w) ? 1 : w.length < 3 ? -0.6 : /[bcdfghjklmnpqrstvwxz]{4}/i.test(norm(w)) ? -0.5 : 0;
  const worth = n => { const w = n.t.split(' '); return w.reduce((s, x) => s + word(x), 0) + (FIRST.some(([f]) => f === norm(w[0])) ? 1 : 0) + (w.length > 5 ? -1 : 0); };
  let top = null, high = -1e9;
  for (const n of list) {
    const k = plain(n.t), v = worth(n) + 0.6 * list.filter(o => o !== n && alike(k, plain(o.t)) >= 0.8).length + (n.conf || 0) * 0.5;
    if (v > high) { high = v; top = n; }
  }
  if (!top) return null;
  const w = top.t.split(' '), same = list.filter(o => o.t.split(' ').length === w.length && alike(plain(top.t), plain(o.t)) >= 0.7).map(o => o.t.split(' '));
  const t = w.map((x, i) => {
    if (nameWord(x) || PARTICLE.test(x)) return x;
    const opts = same.map(o => o[i]).filter(o => alike(norm(o), norm(x)) >= 0.6), n = o => opts.reduce((t, p) => t + alike(norm(p), norm(o)), 0);
    return [...new Set(opts)].sort((a, b) => nameWord(b) - nameWord(a) || n(b) - n(a) || (b === x) - (a === x))[0] || x;
  }).join(' ');
  return { t, conf: top.conf || 0 };
}
function vote(reads, best) {
  const top = voteAddress(reads); if (!top) return best;
  const cp = a => (a.match(/(?<!\d)\d{5}(?!\d)/) || [''])[0], ok = reads.filter(r => r.name && (!r.address || !cp(r.address) || !cp(top.address) || cp(r.address) === cp(top.address)));
  const name = voteName(ok.filter(r => !addrish(r.name, top.address)).map(r => ({ t: r.name, conf: r.conf })));
  return { ...best, ...top, name: name ? name.t : '', conf: name ? name.conf : 0, others: best.others };
}
function shrink(c, k) { const o = document.createElement('canvas'); o.width = Math.round(c.width * k); o.height = Math.round(c.height * k); const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, o.width, o.height); return o; }
/* iPhone: mira la foto entera en pequeño para saber si la etiqueta está de lado y hacia qué lado (0, 1 o 3 cuartos) */
async function sideOf(c) {
  try {
    const boxes = await ask(0, { op: 'detect', side: 800 }, c);
    let all = 0, up = 0; for (const b of boxes) { const s = b.w * b.h; all += s; if (Math.abs(Math.sin(b.a)) > 0.8) up += s; }
    if (!all || up < all * 0.5) return 0;
    const tall = boxes.filter(b => Math.abs(Math.sin(b.a)) > 0.8).slice(0, 4);
    const score = async a => (await ask(0, { op: 'read', boxes: tall.map(b => ({ ...b, a })) }, c)).reduce((n, l) => n + l.conf * l.text.length, 0);
    const [m, p] = [await score(-Math.PI / 2), await score(Math.PI / 2)];
    return m >= p ? 1 : 3;
  } catch { return 0; }
}
function readAddress(canvas, photo, raw) {
  const mine = job = { code: $('#code').value.trim() };
  const put = {}, printed = new Set();
  const fill = (address, addressee) => {
    for (const [k, v] of Object.entries({ address, addressee })) {
      const el = $('#' + k);
      if (!el.value || el.value === put[k]) { if (v || el.value) el.value = put[k] = v || ''; }
    }
  };
  say('Leyendo etiqueta…');
  ocrQueue = ocrQueue.then(async () => {
    /* si la lectura no es clara se repite con la foto y, si hace falta, girada */
    const read = async (c, side, ink) => {
      const lines = await readText(c, side, ink);
      for (const l of lines) for (const d of l.text.replace(/\s/g, '').match(/\d{10,}/g) || []) printed.add(d);
      const r = bestAddress(lines);
      /* un "nombre" que es parte de la calle no es un nombre */
      const o = r.name && r.address && (norm(r.address).includes(norm(r.name)) || addrish(r.name, r.address)) ? { ...r, name: '', conf: 0 } : r;
      if (byMl) reads.push(o);
      seenText += '|' + lines.map(l => spKey(l.text)).join('|');
      return o;
    };
    seenText = ''; const reads = []; /* (8.7.3) todas las lecturas de ML Kit de esta etiqueta */
    const value = r => r.score + (r.name ? 8 + 10 * r.conf : 0);
    const sure = r => r.score >= 30 && r.name && (r.conf >= 0.9 || known(r.name, r.address).best);
    const names = [];
    /* la dirección se toma de la lectura con más puntos y el nombre de la más segura */
    const merge = (o, edge = 0) => {
      const top = o.score + edge >= best.score && o.address ? o : best;
      /* el nombre de un remitente (fuera de tus zonas) no vale si la dirección elegida es de tus zonas */
      const ok = r => r.name && (r.mine || !top.mine);
      names.push(...[best, o].filter(ok).map(r => r.name), ...best.others, ...o.others);
      const who = [best, o].filter(ok).sort((a, b) => b.conf - a.conf)[0] || { name: '', conf: 0 };
      best = { ...top, name: who.name, conf: who.conf, address: top.address || best.address || o.address };
    };
    /* primero una pasada rápida en pequeño; solo si hay dudas se repite en grande */
    let best = await read(canvas, 960);
    let turn = vertical ? 1 : 0;
    const first = best;
    if (!byMl && !vertical && raw && !sure(best) && best.score < 30) { turn = await sideOf(await raw); if (turn) best = { score: 0, name: '', conf: 0, address: '', others: [] }; }
    const sideways = !!turn, good = () => best.score >= 30 && best.name && best.conf >= 0.85;
    const skip = () => job !== mine && !mine.saved;
    let rawDone = false;
    if (sideways) {
      /* etiqueta girada: la franja corta las líneas, así que se usa la foto entera */
      if (raw) canvas = await raw; else if (photo) canvas = await photo;
      best = await read(rotate(canvas, turn));
      const half = () => best.address && best.name && best.conf >= 0.8;
      if (!good() && !half() && !skip()) merge(await read(rotate(canvas, 4 - turn)));
      if (!best.address && !skip()) merge(await read(canvas));
      if (first.score > best.score && first.address) merge(first);
    } else if (!sure(best) && !skip()) {
      if (job === mine) fill(best.address, best.name); /* lo que ya se sabe, a la vista */
      /* (8.7.3) con ML Kit se pasa ya a la foto entera: la franja de la misma foto daba casi siempre lo mismo que ella */
      if (!(byMl && raw)) {
        if (photo) canvas = await photo;
        merge(await read(canvas));
      }
      if (raw && !skip()) { rawDone = true; if (job === mine) say('Buscando en toda la etiqueta…'); merge(await read(await raw), 10); }
      for (const turn of [1, 3]) {
        if (byMl || good() || skip()) break; /* (8.7.3) ML Kit ya lee en cualquier sentido */ /* girar solo si no se ha leído ni la dirección */
        merge(await read(rotate(canvas, turn)));
      }
    }
    /* la foto entera confirma nombre y números (en la franja un 1 se lee como 7) */
    if (raw && !rawDone && !sideways && !skip()) { if (job === mine) say('Confirmando datos…'); merge(await read(await raw), 10); }
    /* (8.7.3) si las dos lecturas no dicen lo mismo, una tercera de la foto a otro tamaño desempata */
    if (byMl && raw && !skip()) {
      const agree = reads.length > 1 && reads[0].address && reads[0].name && plain(reads[0].address) === plain(reads[1].address) && plain(reads[0].name) === plain(reads[1].name);
      if (!agree) { if (job === mine) say('Confirmando datos…'); merge(await read(shrink(await raw, 0.62)), 1); }
    }
    /* (8.5.6) letras gastadas: si aún falta la calle o el nombre, una lectura más de la foto con la tinta reforzada (solo en ese caso) */
    if (raw && (!best.name || best.score < 34) && !sideways && !skip()) {
      if (job === mine) say('Repasando letras gastadas…');
      await new Promise(r => (window.requestIdleCallback || setTimeout)(r, { timeout: 300 }));
      merge(await read(await raw, undefined, true), 1);
    }
    /* (8.6.5) etiqueta del revés: si no ha salido ninguna dirección, una lectura más con la foto girada media vuelta */
    if (!byMl && !best.address && !skip()) { const base = raw ? await raw : photo ? await photo : canvas; merge(await read(rotate(base, 2))); }
    if (reads.length > 1) best = vote(reads, best);
    for (const b of $$('#codes button')) { /* el código cuyo número coincide con el impreso */
      const t = b.textContent.replace(/^[^:]+:\s*/, '');
      if (printed.has(t) && $('#code').value !== t && !printed.has($('#code').value) && job === mine) { $('#code').value = t; mine.code = t; pickCode(t); }
    }
    /* la dirección se corrige igual que en el lector de direcciones: la calle como la escribiste en tus entregas
       de ese código postal (o como se llama en tu zona) y la localidad que toca a ese código postal.
       Con la calle bien escrita, el nombre del cliente sale también de tus entregas anteriores a esa dirección */
    if (best.address) best.address = spFix(best.address);
    if (best.name && addrish(best.name, best.address)) best = { ...best, name: '', conf: 0 };
    const match = known(best.name, best.address);
    const found = { address: best.address, addressee: match.best || best.name || (match.here.length === 1 ? match.here[0] : '') };
    if (mine.saved) { await lateAddress(mine.saved, found); return; }
    if (job !== mine) return;
    fill(found.address, found.addressee);
    suggest([...match.here, best.name, ...names, ...best.others]);
    say(!found.address ? 'No se ha leído la dirección. Acerca la etiqueta y repite.' : !found.addressee ? 'Falta el nombre: tócalo abajo o acerca la etiqueta y repite.' : 'Etiqueta leída: compruébala.');
  }).catch(() => say('No se pudo leer la dirección.'));
}
/* si guardaste antes de que terminara la lectura, se añade a esa entrega */
/* tinta reforzada: gris, el papel a blanco y lo gris (letras gastadas) mucho más oscuro.
   Se mide en una miniatura y el cambio lo hace la tarjeta gráfica (filtro + multiplicar = curva), así no para la pantalla */
function inked(c) {
  const t = document.createElement('canvas'), tk = 160 / Math.max(c.width, c.height); t.width = Math.max(1, Math.round(c.width * tk)); t.height = Math.max(1, Math.round(c.height * tk));
  const tx2 = t.getContext('2d', { willReadFrequently: true }); tx2.drawImage(c, 0, 0, t.width, t.height);
  const d = tx2.getImageData(0, 0, t.width, t.height).data, n = d.length >> 2, hist = new Uint32Array(256);
  for (let j = 0; j < d.length; j += 4) hist[(d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8]++;
  let acc = 0, lo = 0, hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.01) { lo = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.1) { hi = v; break; } }
  const L = lo / 255, span = Math.max(24, hi - lo) / 255, ct = 1 + 2 * L / span, br = 1 / (span * ct);
  const k = Math.min(1, 2400 / Math.max(c.width, c.height)), o = document.createElement('canvas');
  o.width = Math.round(c.width * k); o.height = Math.round(c.height * k);
  const x = o.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, o.width, o.height);
  x.filter = `grayscale(1) brightness(${br.toFixed(4)}) contrast(${ct.toFixed(4)})`; x.drawImage(c, 0, 0, o.width, o.height);
  x.filter = 'none'; x.globalCompositeOperation = 'multiply'; x.drawImage(o, 0, 0); x.globalCompositeOperation = 'source-over';
  return o;
}
async function lateAddress(id, found) {
  const old = records.find(r => r.id === id); if (!old) return;
  const { id: _, ...rest } = old, rec = { ...rest };
  for (const k of ['address', 'addressee']) if (!rec[k] && found[k]) rec[k] = found[k];
  const box = await seal(rec);
  await tx('rec', 'readwrite', s => s.put({ id, ...box }));
  records = records.map(x => x.id === id ? { ...rec, id } : x); changed(); render();
}
async function shot() {
  if (stream) { const photo = await takePhoto($('#video')); await torch(false); stopScan(); $('#address').value = $('#addressee').value = ''; return readAddress(photo); }
  try {
    await openCamera(); $('#address').value = $('#addressee').value = ''; say('Encuadra la etiqueta y vuelve a pulsar el botón.');
  } catch (e) { if (e !== 'cancelada') { stopScan(); say('No se pudo abrir la cámara.'); } }
}

/* --- (8.7.7) coordenadas en la marca de agua: la ubicación solo está encendida con la cámara de la foto abierta.
   La foto nunca espera: si no hay un punto reciente y fiable (lo decide Main.java), sale sin coordenadas --- */
const canGps = typeof Android !== 'undefined' && typeof Android.gps === 'function';
const gpsWanted = () => canGps && localStorage.getItem('gps') !== 'off';
let gpsLive = false, photoNoGps = false;
function gpsStart() { if (gpsWanted() && Android.gpsOk()) { gpsLive = true; Android.gps(true); } }
function gpsStop() { if (gpsLive) { gpsLive = false; Android.gps(false); } }
/* respuesta al permiso: sin la ubicación precisa no se pone nada (la aproximada falla kilómetros) y el interruptor queda apagado */
window.gpsAsked = ok => {
  if (ok) { if (!$('#shooter').hidden) gpsStart(); }
  else { localStorage.setItem('gps', 'off'); say('Sin coordenadas: falta el permiso de ubicación precisa en los ajustes del móvil.'); }
  segView();
};

/* --- foto a la galería: un disparo y vuelve a la app --- */
async function openShooter() {
  stopScan();
  try {
    $('#shooter').hidden = false; $('#pshot').disabled = true; $('#pflash').hidden = true; say(''); gpsStart();
    const s = stream = await getCamera();
    s.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    const v = $('#pvideo'); v.srcObject = s; await v.play();
    $('#pshot').disabled = false; $('#pflash').classList.remove('on'); $('#pflash').hidden = !s.getVideoTracks()[0].getCapabilities?.().torch;
    if (stream === s && gpsWanted() && !Android.gpsOk()) Android.gpsAsk(); /* con la cámara ya en marcha, para no juntar los dos permisos */
  } catch (e) { if (e !== 'cancelada') { stopScan(); say('No se pudo abrir la cámara. Revisa el permiso.'); } }
}
async function photoFlash() {
  const on = !$('#pflash').classList.contains('on');
  try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }); $('#pflash').classList.toggle('on', on); $('#pflash').setAttribute('aria-pressed', on); }
  catch { say('Este móvil no deja encender el flash.'); }
}
async function snap() {
  const s = stream; if (!s || $('#pshot').disabled) return;
  $('#pshot').disabled = true;
  try {
    const c = await takePhoto($('#pvideo'));
    if (stream !== s) return; /* se cerró mientras tanto */
    const d = new Date(), two = n => String(n).padStart(2, '0');
    const at = gpsWanted() ? Android.gpsNow() : ''; photoNoGps = gpsWanted() && !at;
    stamp(c, d, at);
    const who = ($('#quick').hidden ? $('#code').value.trim() || $('#addressee').value.trim() : $('#fname').value.trim()).replace(/[^\p{L}\d]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40);
    const name = ['Respaldo', who, `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`].filter(Boolean).join('_') + '.jpg';
    stopScan(); navigator.vibrate?.(80); say('Preparando foto…');
    /* primero se cierra la cámara y se pinta la pantalla; después se comprime la foto (así no se queda congelada) */
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    Android.savePhoto(name, c.toDataURL('image/jpeg', 0.9).split(',')[1]);
  } catch (e) { stopScan(); window.photoSaved(false, String(e)); }
}
/* marca de agua abajo a la derecha: «Respaldo», debajo la fecha y la hora de la foto y, si las hay, las coordenadas */
/* logo de la app para la marca de agua: se carga una vez y se tiñe del rojo de la app (fondo transparente) */
/* (8.5.7) el logo de la marca de agua es el mismo que el icono de la app: círculo verde con reborde blanco, furgoneta blanca y el visto y las líneas en lima */
const stampLogo = new Image(); stampLogo.src = 'badge.png';
let stampTint = null;
function tintedLogo(h) {
  if (!stampLogo.complete || !stampLogo.naturalWidth) return null;
  if (stampTint && stampTint.h === h) return stampTint;
  const o = document.createElement('canvas'); o.width = o.height = Math.round(h * 1.35);
  const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(stampLogo, 0, 0, o.width, o.height);
  o.h = h; o.b = 0; return stampTint = o;
}
function stamp(c, d, at) {
  const x = c.getContext('2d'), two = n => String(n).padStart(2, '0');
  const lines = ['Respaldo App ©', `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`];
  if (at) lines.push(at);
  const fs = Math.max(16, Math.round(Math.min(c.width, c.height) * 0.04)), pad = Math.round(fs * 0.5), gap = Math.round(fs * 0.25);
  x.save();
  x.font = `700 ${fs}px system-ui, sans-serif`; x.textAlign = 'right'; x.textBaseline = 'bottom';
  /* el logo va justo a la izquierda de la R de «Respaldo», a la altura del texto */
  const logo = tintedLogo(Math.round(fs * 1.3)), lw = logo ? logo.width + gap * 1.5 : 0;
  const w0 = x.measureText(lines[0]).width;
  const w = Math.max(w0 + lw, ...lines.slice(1).map(t => x.measureText(t).width)), h = fs * lines.length + gap * (lines.length - 1);
  const right = c.width - pad * 2, bottom = c.height - pad * 2;
  x.fillStyle = 'rgba(0,0,0,0.45)';
  x.beginPath(); x.roundRect ? x.roundRect(right - w - pad, bottom - h - pad, w + pad * 2, h + pad * 2, pad) : x.rect(right - w - pad, bottom - h - pad, w + pad * 2, h + pad * 2); x.fill();
  x.fillStyle = '#fff';
  const top = bottom - (fs + gap) * (lines.length - 1); /* base de la primera línea */
  lines.forEach((t, i) => x.fillText(t, right, top + (fs + gap) * i));
  if (logo) x.drawImage(logo, Math.round(right - w0 - lw), Math.round(top - fs * 0.98 - (logo.height - fs) / 2));
  /* (el logo ya trae su reborde: su caja es un poco mayor y queda centrado igual que antes) */
  x.restore();
}
window.photoSaved = (ok, why) => say(ok ? (photoNoGps ? 'Foto guardada, pero sin coordenadas ✓' : 'Foto guardada ✓') : `La foto NO se ha guardado (${why || 'error desconocido'}).`);

/* --- copias --- */
/* el resultado del último intento queda escrito en Ajustes */
function note(t) { localStorage.setItem('copyState', `${fmt(Date.now())} · ${t}`); $('#copyState').textContent = localStorage.getItem('copyState'); }
async function download() {
  if (!records.length) return say('Todavía no hay entregas que copiar.');
  try {
    const d = new Date(), two = n => String(n).padStart(2, '0');
    Android.saveDownload(`respaldo-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.json`, await copyJson());
    say('Copiando…');
  } catch (e) { window.downloaded(false, String(e)); }
}
window.downloaded = (ok, why) => {
  if (ok) localStorage.setItem('backup', Date.now());
  const t = ok ? 'Copia guardada ✓' : `La copia NO se ha guardado (${why || 'error desconocido'}).`;
  note(t); render(); alerts(); say(t);
};
async function exportCopy() {
  try { Android.save(`respaldo-${dayKey(Date.now())}.json`, await copyJson()); }
  catch (e) { say(`La copia NO se ha guardado (${e}).`); }
}
window.saved = (ok, why) => {
  if (ok) localStorage.setItem('backup', Date.now());
  const t = ok ? 'Copia guardada ✓' : `La copia NO se ha guardado (${why || 'error desconocido'}).`;
  note(t); render(); alerts(); say(t);
};
/* (8.7.6) enviar la copia con el menú de compartir de Android (WhatsApp, correo, Telegram...).
   Android no dice si al final se ha enviado, así que no cuenta como copia hecha en «Última copia» */
async function shareCopy() {
  if (!records.length) return say('Todavía no hay entregas que copiar.');
  try { const d = new Date(), two = n => String(n).padStart(2, '0'); Android.shareCopy(`respaldo-${dayKey(d.getTime())}-${two(d.getHours())}${two(d.getMinutes())}.json`, await copyJson()); }
  catch (e) { window.shared(false, String(e)); }
}
window.shared = (ok, why) => {
  const t = ok ? 'Copia preparada para enviar. Comprueba que ha llegado.' : `La copia NO se ha podido enviar (${why || 'error desconocido'}).`;
  note(t); if (!ok) say(t);
};
async function importCopy(f) {
  try {
    const j = JSON.parse(await f.text());
    if (j.v === 2) return say('Esta copia es de la app de Android y no se puede abrir en iPhone.');
    let list, k; const salt = unb64(j.salt);
    try { const p = await savedPass(); if (!p) throw 0; k = await derive(p, salt); list = await unseal(j.box, k); }
    catch { const pass = prompt('Contraseña de la copia'); if (!pass) return; k = await derive(pass, salt); list = await unseal(j.box, k); }
    const have = new Set(records.map(r => r.id)), limit = Date.now() - getDays() * 864e5; let n = 0;
    const old = list.filter(r => r.at < limit).length;
    const add = list.filter(r => !have.has(r.id) && r.at >= limit), rows = [];
    for (let i = 0; i < add.length; i += 200)
      rows.push(...await Promise.all(add.slice(i, i + 200).map(async r => { const { id, ...rec } = r; return { id, ...await seal(rec) }; })));
    if (rows.length) await tx('rec', 'readwrite', s => { for (const x of rows) s.put(x); });
    records.push(...add); n = add.length;
    if (j.sums) await unseal(j.sums, k).then(mergeSums).catch(() => {});
    changed(); render(); alerts(); say(`Restauradas ${n} entregas.` + (old ? ` ${old} se han omitido por ser más antiguas que el límite de días (Ajustes).` : ''));
  } catch { say('No se pudo leer la copia (¿contraseña correcta? ¿es de esta app?).'); }
}

/* --- eventos --- */
function pick(attr, val) { $$(`[data-${attr}]`).forEach(b => b.classList.toggle('on', b.dataset[attr] === val)); }
function setWho(v) { who = v; pick('who', v); $('#name').hidden = v === 'Titular'; }
function setFree(v) { freeId = v; $('#other').classList.toggle('on', v); $('#dni').inputMode = v ? 'text' : 'numeric'; $('#dniT').textContent = $('#dni').placeholder = v ? 'Documento' : 'DNI / NIE'; }
/* --- bloqueo del Archivo con huella, cara o PIN del móvil (opcional, solo en la app de Android) --- */
const canLock = typeof Android !== 'undefined' && typeof Android.auth === 'function';
const lockOn = () => canLock && localStorage.getItem('lock') === 'on';
let unlockedAt = 0, authN = 0, noLockNote = false; const authWait = new Map();
window.authDone = (id, code) => { const r = authWait.get(id); if (r) { authWait.delete(id); r(code); } };
const askAuth = () => new Promise(res => { const id = ++authN; authWait.set(id, res); try { Android.auth(id); } catch { authWait.delete(id); res(0); } });
document.addEventListener('visibilitychange', () => { if (document.hidden) unlockedAt = 0; });
/* true si se puede pasar: no hay bloqueo, ya se desbloqueó hace poco o se acaba de desbloquear */
async function unlocked() {
  if (!lockOn() || Date.now() - unlockedAt < 12e4) return true;
  const r = await askAuth();
  if (r === 2) { noLockNote = true; return true; }
  if (r !== 1) { say('Archivo bloqueado.'); return false; }
  unlockedAt = Date.now(); return true;
}
$('#lock').value = lockOn() ? 'on' : 'off'; $('#lock').disabled = !canLock;
$('#lock').onchange = async e => {
  const want = e.target.value;
  if (!(await unlocked())) { e.target.value = lockOn() ? 'on' : 'off'; return; } /* para activarlo o quitarlo hay que identificarse */
  if (want === 'on') { const r = await askAuth(); if (r !== 1 && r !== 2) { e.target.value = 'off'; return say('No se ha podido activar el bloqueo.'); } unlockedAt = Date.now(); }
  localStorage.setItem('lock', want);
};
/* el Archivo se abre siempre, pero con los días difuminados hasta desbloquear */
let gating = false;
async function gate() {
  const all = $('#all');
  if (!lockOn() || Date.now() - unlockedAt < 12e4) { all.classList.remove('locked'); return; }
  all.classList.add('locked');
  if (gating) return; gating = true;
  try { if (await unlocked()) { all.classList.remove('locked'); if (noLockNote) { say('Activa el código del iPhone para proteger el Archivo.'); noLockNote = false; } } } finally { gating = false; }
}
$('#unl').onclick = gate;
document.addEventListener('visibilitychange', () => { if (document.hidden && lockOn() && !$('#all').hidden) $('#all').classList.add('locked'); });
/* barra roja con reflejo bajo la pestaña activa; sigue al dedo al deslizar */
const ind = $('#ind');
function moveInd(extra = 0) { const b = $('nav [data-tab].on'); if (!b) return; ind.style.width = b.offsetWidth + 'px'; ind.style.transform = `translateX(${b.offsetLeft + extra}px)`; }
new ResizeObserver(() => { ind.style.transition = 'none'; moveInd(); requestAnimationFrame(() => ind.style.transition = ''); }).observe($('nav'));
$$('[data-tab]').forEach(b => b.onclick = () => { stopScan(); say(''); pick('tab', b.dataset.tab); moveInd(); TABS.forEach(i => $('#' + i).hidden = i !== b.dataset.tab); render(); if (b.dataset.tab === 'all') gate(); });
/* (8.5.8) teclado abierto: la pantalla sube lo justo para que el campo en el que escribes quede a la vista,
   entre la barra de pestañas de arriba y los botones de abajo; al cerrarlo todo vuelve a su sitio */
let fullH = innerHeight, fullW = innerWidth;
const isTyping = el => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(button|checkbox|radio|file|range|color)$/.test(el.type)));
function keepVisible() {
  const el = document.activeElement, who = isTyping(el) && el.closest('#idbox'); if (!isTyping(el) || !(document.body.classList.contains('kb') || (who && typed))) return;
  const box = el.closest('#editor'); let r = el.getBoundingClientRect();
  const shown = x => x && x.getClientRects().length > 0; /* (los fijos no tienen offsetParent) */
  const navB = !box && shown($('nav')) ? $('nav').getBoundingClientRect().bottom : 0;
  const bar = $('#bar'), barT = !box && !$('#new').hidden && shown(bar) ? bar.getBoundingClientRect().top : innerHeight;
  const vv = window.visualViewport, vt = vv ? vv.offsetTop : 0, vb = vv ? vv.offsetTop + vv.height : innerHeight; /* iPhone: el teclado no encoge la ventana, solo el visor */
  const top = Math.max(0, navB, vt) + 10, bottom = Math.min(innerHeight, vb, barT) - 10;
  /* (8.7.9) al escribir quién recibe o su DNI se ve su tarjeta entera (Titular…, DNI, letra y botones), si cabe */
  if (who) { const w = who.getBoundingClientRect(); if (w.height <= bottom - top) r = w; }
  let dy = 0;
  if (r.bottom > bottom) dy = r.bottom - bottom; else if (r.top < top) dy = r.top - top;
  if (dy && r.height > bottom - top) dy = r.top - top; /* un campo más alto que el hueco: que se vea su principio */
  if (Math.abs(dy) > 1) (box || document.scrollingElement).scrollBy({ top: dy, behavior: 'smooth' });
}
let kbT = 0, typed = false;
const keepSoon = (ms = 60) => { clearTimeout(kbT); kbT = setTimeout(() => requestAnimationFrame(keepVisible), ms); };
addEventListener('resize', () => {
  if (Math.abs(innerWidth - fullW) > 40) { fullW = innerWidth; fullH = innerHeight; } /* al girar el móvil, nueva medida */
  if (!isTyping(document.activeElement) || innerHeight > fullH) fullH = innerHeight;
  const kb = innerHeight < fullH * 0.8 || innerHeight < screen.height * 0.6;
  document.body.classList.toggle('kb', kb);
  if (kb) keepSoon();
});
document.addEventListener('focusin', e => { typed = false; if (isTyping(e.target)) keepSoon(350); });
/* (8.7.9) al teclear, la pantalla vuelve a la casilla aunque se haya subido a revisar lo escaneado;
   y si la lectura de la etiqueta llega mientras se teclea y alarga la tarjeta de arriba, la sigue */
document.addEventListener('input', e => { if (e.target === document.activeElement && isTyping(e.target)) { typed = true; keepSoon(0); } });
new ResizeObserver(() => { const el = document.activeElement; if (typed && el?.closest('#idbox') && el.value) keepSoon(0); }).observe($('#new .card'));
$$('[data-co]').forEach(b => b.onclick = () => { company = b.dataset.co; pick('co', company); });
const fpreview = () => { const c = checkId($('#fdni').value.toUpperCase().replace(/[\s.-]/g, '')); $('#fletter').textContent = c ? (c.ok ? c.full : 'La letra no cuadra') : ''; $('#fletter').classList.toggle('bad', !!c && !c.ok); };
const doQuick = async () => { if (busy) return; busy = true; try { await saveQuick(); } catch { say('ERROR: no se ha guardado.'); } busy = false; };
$('#fsave').onclick = doQuick; $('#fdni').oninput = fpreview;
$('#fname').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#fdni').focus(); } };
$('#fdetails').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#fdni').focus(); } };
$('#fdni').onkeydown = e => { if (e.key === 'Enter') doQuick(); };
$('#fkb').onclick = () => { const d = $('#fdni'); d.blur(); d.inputMode = d.inputMode === 'numeric' ? 'text' : 'numeric'; d.focus(); };
$$('[data-who]').forEach(b => b.onclick = () => { setWho(b.dataset.who); if (who === 'Titular') $('#name').value = ''; else $('#name').focus(); });
$('#kb').onclick = () => { const d = $('#dni'); d.blur(); d.inputMode = d.inputMode === 'numeric' ? 'text' : 'numeric'; d.focus(); };
$('#other').onclick = () => setFree(!freeId);
let busy = false;
const doSave = async () => { if (busy) return; busy = true; try { await save(); } catch { say('ERROR: no se ha guardado.'); } busy = false; };
$('#save').onclick = doSave; $('#dni').addEventListener('keydown', e => { if (e.key === 'Enter') doSave(); });
$$('.photo').forEach(b => b.onclick = openShooter); $('#pshot').onclick = snap; $('#pclose').onclick = stopScan; $('#pflash').onclick = photoFlash;
$$('video').forEach(v => v.onplaying = () => { v.classList.add('live'); if (v.id === 'video') $('#cam').classList.add('on-air'); if (v.classList.contains('pvid')) v.parentElement.classList.add('on-air'); });
$('#scan').onclick = scan; $('#flash').onclick = () => torch(!$('#flash').classList.contains('on')); $('#clear').onclick = clearForm;
$('#cps').value = myCps().join(' '); $('#names').value = ownNames(); $('#cps2').value = localStorage.getItem('cps2') || '';
$('#cps2').onchange = e => { localStorage.setItem('cps2', e.target.value.trim()); say(`Otras zonas guardadas: ${otherZones().size} códigos postales.`); };
$('#cps').onchange = e => { localStorage.setItem('cps', e.target.value); e.target.value = myCps().join(' '); say('Códigos postales guardados.'); };
$('#names').onchange = e => { localStorage.setItem('names', e.target.value); spNamesC = null; streetKeys = null; fixC.own = null; say('Lista de calles guardada.'); };
$('#lang').value = LANG; $('#lang').onchange = e => { localStorage.setItem('lang', e.target.value); location.reload(); };
/* --- cambiar de pestaña deslizando (opción en Ajustes; por defecto, solo tocando) --- */
$('#nav').value = localStorage.getItem('nav') === 'swipe' ? 'swipe' : 'manual';
let navSwipe = localStorage.getItem('nav') === 'swipe';
const setSwipe = () => document.body.classList.toggle('swp', navSwipe); setSwipe();
$('#nav').onchange = e => { localStorage.setItem('nav', e.target.value); navSwipe = e.target.value === 'swipe'; setSwipe(); };
let sw = null;
const scrollsSideways = el => { for (; el && el !== document.body; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true; return false; };
/* (8.7.8) con body.swp el navegador solo se queda con lo vertical (touch-action en index.html); lo horizontal llega entero aquí.
   Cambia al pasar de un quinto de la pantalla, sin límite de tiempo, o antes si es un toque rápido; si el dedo vuelve atrás, no cambia. */
const typingIn = el => isTyping(document.activeElement) && document.activeElement.contains(el);
let indRaf = 0, indExtra = 0;
function swDrop() { /* fin del gesto sin cambio: la barra vuelve a su pestaña */
  const moved = sw?.left; sw = null;
  if (indRaf) { cancelAnimationFrame(indRaf); indRaf = 0; }
  if (moved) { ind.style.transition = ''; moveInd(); }
}
document.addEventListener('touchstart', e => {
  swDrop();
  const t = e.touches[0], el = e.target;
  if (!navSwipe || e.touches.length !== 1 || el.closest('video,.pcam,#cam,#shooter,#editor,[data-noswipe]') || typingIn(el) || scrollsSideways(el)) return;
  sw = { x: t.clientX, y: t.clientY, top: scrollY, el, pts: [[e.timeStamp, t.clientX]] };
}, { passive: true });
document.addEventListener('touchmove', e => {
  if (!sw) return;
  const t = e.touches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y, ax = Math.abs(dx), ay = Math.abs(dy);
  sw.pts.push([e.timeStamp, t.clientX]); if (sw.pts.length > 40) sw.pts.shift();
  if (Math.abs(scrollY - sw.top) > 4 || (!sw.left && ay > 24 && ay > ax)) return swDrop(); /* está moviendo la página */
  if (!sw.left) {
    if (ax < 10 || ay > ax) return;
    const bs = $$('nav [data-tab]'); sw.left = bs.map(b => b.offsetLeft); sw.i = bs.findIndex(b => b.classList.contains('on'));
  }
  const i = sw.i, j = i + (dx < 0 ? 1 : -1);
  indExtra = j < 0 || j >= sw.left.length ? 0 : (sw.left[j] - sw.left[i]) * Math.min(1, ax / (innerWidth * 0.3));
  if (!indRaf) indRaf = requestAnimationFrame(() => { indRaf = 0; ind.style.transition = 'none'; moveInd(indExtra); });
}, { passive: true });
document.addEventListener('touchcancel', swDrop, { passive: true });
document.addEventListener('touchend', e => {
  if (!sw) return;
  if (stream || !$('#editor').hidden || typingIn(sw.el)) return swDrop();
  const t = e.changedTouches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y, ax = Math.abs(dx);
  const p = sw.pts.find(q => e.timeStamp - q[0] <= 100); /* velocidad de los últimos 100 ms, hacia donde iba */
  const v = p ? (t.clientX - p[1]) * Math.sign(dx) / Math.max(8, e.timeStamp - p[0]) : 0;
  const go = Math.abs(dy) <= ax && ((ax >= innerWidth * 0.2 && v > -0.2) || (ax >= 30 && v > 0.35));
  const j = TABS.findIndex(id => !$('#' + id).hidden) + (dx < 0 ? 1 : -1);
  if (!go || j < 0 || j >= TABS.length) return swDrop();
  sw = null; if (indRaf) { cancelAnimationFrame(indRaf); indRaf = 0; }
  ind.style.transition = ''; navigator.vibrate?.(15); $(`[data-tab="${TABS[j]}"]`).click(); window.scrollTo(0, 0);
}, { passive: true });
setTheme(localStorage.getItem('theme') || 'dark'); $('#theme').onchange = e => setTheme(e.target.value); $('#shot').onclick = shot; let typing = 0; $('#q').oninput = () => { clearTimeout(typing); typing = setTimeout(render, 150); };
$('#days').onchange = async e => {
  const d = Math.min(365, Math.max(7, Number(e.target.value) || 90));
  if (d < getDays() && !confirm(`Se borrará lo anterior a ${d} días. ¿Seguir?`)) return render();
  localStorage.setItem('days', d); await purge(); render(); alerts();
};
$('#export').onclick = exportCopy; $('#bpass') && ($('#bpass').onclick = async () => { try { await backupPass(true); say('Contraseña de las copias cambiada ✓'); } catch { } }); $('#share').onclick = shareCopy; $('#down').onclick = download; $('#copyState').textContent = localStorage.getItem('copyState') || ''; $('#file').onchange = e => { if (e.target.files[0]) importCopy(e.target.files[0]); e.target.value = ''; };
document.addEventListener('visibilitychange', () => { if (document.hidden) { stopScan(); flush(); saveDraft(); } });
/* en segundo plano: sonido dormido, lienzos del escáner vaciados y, pasado 1 minuto, el lector propio (si estaba cargado)
   se descarga de la memoria. Así Android tiene menos motivos para cerrar la app, y al volver todo está como estaba */
let ocrDrop = 0;
document.addEventListener('visibilitychange', () => {
  clearTimeout(ocrDrop);
  if (document.hidden) {
    clearTimeout(napT); if (audio?.state === 'running') audio.suspend().catch(() => {});
    if (!stream && !opening) for (const c of Object.values(reuse)) { c.width = c.height = 1; }
    calmRef = null;
    ocrDrop = setTimeout(() => { if (document.hidden && ocr && !jobs.size && !OCR_EAGER) { ocr.forEach(w => w.terminate()); ocr = null; } }, 6e4);
  }
});
addEventListener('pagehide', saveDraft);
$$('input,textarea').forEach(e => e.addEventListener('input', draftSoon));
$$('[data-co],[data-who]').forEach(b => b.addEventListener('click', draftSoon));
$('#fclear').onclick = clearQuick;
$('#edni').oninput = epreview; $('#ecancel').onclick = closeEdit; $('#esave').onclick = () => saveEdit().catch(() => $('#emsg').textContent = 'ERROR: no se ha guardado.');
$('#autoOn').onclick = autoOn; $('#autoNow').onclick = () => {
  if (!records.length) return say('Todavía no hay entregas que copiar.');
  writing = false; manualCopy = true; setDirty(true); say('Copiando…'); flush(true);
};
$('#freq').value = String(freq()); $('#freq').onchange = e => { localStorage.setItem('freq', e.target.value); schedule(); flush(); }; $('#autoOff').onclick = autoOff;
/* selectores de Ajustes a la vista: mandan sobre los desplegables de siempre, que siguen guardando el valor */
const segView = () => {
  $$('[data-sel]').forEach(g => { const v = $('#' + g.dataset.sel).value; [...g.children].forEach(b => { const on = b.dataset.v === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); });
  $('#lockT').setAttribute('aria-checked', $('#lock').value === 'on'); $('#lockT').disabled = !canLock;
  $('#gpsT').setAttribute('aria-checked', gpsWanted()); $('#gpsT').disabled = !canGps;
};
$$('[data-sel] button').forEach(b => b.onclick = async () => {
  const s = $('#' + b.parentElement.dataset.sel); if (s.value === b.dataset.v) return;
  s.value = b.dataset.v; await s.onchange({ target: s }); segView();
});
let lockBusy = false;
$('#lockT').onclick = async () => {
  if (lockBusy) return; lockBusy = true;
  const s = $('#lock'); s.value = lockOn() ? 'off' : 'on';
  try { await s.onchange({ target: s }); } finally { lockBusy = false; segView(); }
};
$('#gpsT').onclick = () => {
  localStorage.setItem('gps', gpsWanted() ? 'off' : 'on'); segView();
  if (gpsWanted() && !Android.gpsOk()) Android.gpsAsk();
};
segView();
start();

/* --- letra a la vista mientras se teclea --- */
function preview() {
  const c = freeId ? null : checkId($('#dni').value.toUpperCase().replace(/[\s.-]/g, ''));
  $('#letter').textContent = c ? (c.ok ? c.full : 'La letra no cuadra') : ''; $('#letter').classList.toggle('bad', !!c && !c.ok);
}
$('#dni').addEventListener('input', preview);
$('#other').addEventListener('click', preview);

/* --- resúmenes diario, semanal y mensual (se guardan sin datos personales) --- */
const SUM_KEY = 'resumenes';
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const hhmm = t => { const d = new Date(t), p = n => (n < 10 ? '0' : '') + n; return `${p(d.getHours())}:${p(d.getMinutes())}`; };
function loadSums() { try { return JSON.parse(localStorage.getItem(SUM_KEY)) || {}; } catch { return {}; } }
function syncSums() {
  const all = loadSums(), by = {}, now = Date.now(), today = dayKey(now);
  for (const r of records) (by[memoOf(r).day] ||= []).push(r);
  for (const [k, rs] of Object.entries(by)) {
    const ts = rs.map(r => r.at), co = {}, w = r => r.pudo ? r.pudo.codes.length : 1;
    for (const r of rs) { const c = who1(r) === 'iMile' ? 'iMile' : 'Paack'; co[c] = (co[c] || 0) + w(r); }
    const prev = all[k];
    /* un día pasado del que quedan menos entregas (purgadas) conserva su resumen; el de hoy siempre se recalcula */
    if (k < today && prev && prev.closed && prev.n > rs.reduce((a, r) => a + w(r), 0)) continue;
    all[k] = { n: rs.reduce((a, r) => a + w(r), 0), first: Math.min(...ts), last: Math.max(...ts), co, closed: k < today };
  }
  localStorage.setItem(SUM_KEY, JSON.stringify(all));
  return all;
}
/* al borrar una entrega a mano se rehace el resumen de ese día (los días que ya se están purgando no se tocan) */
function dropSum(at) {
  const k = dayKey(at), all = loadSums(); if (!all[k] || k <= dayKey(Date.now() - getDays() * 864e5)) return;
  if (records.some(r => memoOf(r).day === k)) all[k].closed = false; else delete all[k];
  localStorage.setItem(SUM_KEY, JSON.stringify(all)); syncSums();
}
/* resúmenes de una copia: se añaden los días que faltan o los que tenían más entregas */
function mergeSums(o) {
  const all = loadSums();
  for (const [k, s] of Object.entries(o || {})) if (/^\d{4}-\d\d-\d\d$/.test(k) && s && s.n > 0 && s.first && s.last && s.co && !(all[k]?.n >= s.n)) all[k] = s;
  localStorage.setItem(SUM_KEY, JSON.stringify(all)); syncSums();
}
function rate(n, ms) { return n < 2 || ms < 6e4 ? '—' : (n / (ms / 36e5)).toFixed(1).replace('.', ','); }
function duration(ms) { const m = Math.round(ms / 6e4); return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; }
function sumCard(title, items) {
  const n = items.reduce((a, x) => a + x.n, 0), ms = items.reduce((a, x) => a + (x.last - x.first), 0), co = {};
  for (const x of items) for (const [c0, v] of Object.entries(x.co)) { const c = c0 === 'iMile' ? 'iMile' : 'Paack'; co[c] = (co[c] || 0) + v; }
  const el = document.createElement('div'); el.className = 'sum';
  const b = document.createElement('b'); b.textContent = title; el.append(b);
  const big = document.createElement('span'); big.className = 'big'; big.textContent = `${n} ${n === 1 ? 'entrega' : 'entregas'} · ${rate(n, ms)}/h`; el.append(big);
  const lines = [];
  if (items.length === 1) lines.push(`De ${hhmm(items[0].first)} a ${hhmm(items[0].last)} (${duration(ms)})`);
  else lines.push(`${items.length} días trabajados · ${duration(ms)} en total · ${(n / items.length).toFixed(1).replace('.', ',')} entregas/día`);
  for (const t of lines) { const s = document.createElement('small'); s.textContent = t; el.append(s); }
  for (const c of ['Paack', 'iMile', ...Object.keys(co).filter(k => k !== 'Paack' && k !== 'iMile')]) {
    if (!co[c] || (!c && !co.Paack && !co.iMile && Object.keys(co).length === 1)) continue; /* sin empresa: no hay desglose */
    const r = document.createElement('div'); r.className = 'co';
    const a = document.createElement('span'), z = document.createElement('span');
    a.textContent = c || 'Sin proveedor'; z.textContent = `${co[c]} · ${rate(co[c], ms)}/h`; r.append(a, z); el.append(r);
  }
  return el;
}
let sumMode = 'd';
function showSums() {
  const all = syncSums(), keys = Object.keys(all).sort().reverse(), out = [];
  const date = k => D(k + 'T12:00', 'full');
  if (!keys.length) out.push(Object.assign(document.createElement('p'), { textContent: 'Todavía no hay entregas.' }));
  if (sumMode === 'd') for (const k of keys.slice(0, 366)) out.push(sumCard(date(k), [all[k]]));
  else {
    const groups = {};
    for (const k of keys) {
      let g;
      if (sumMode === 'm') g = k.slice(0, 7);
      else { const d = new Date(k + 'T12:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); g = dayKey(d); }
      (groups[g] ||= []).push(all[k]);
    }
    for (const g of Object.keys(groups).sort().reverse().slice(0, sumMode === 'm' ? 24 : 53)) {
      const title = sumMode === 'm'
        ? D(g + '-01T12:00', 'my')
        : `Semana del ${D(g + 'T12:00', 'dm')}`;
      out.push(sumCard(title, groups[g]));
    }
  }
  const box = $('#sumOut'), at = box.scrollTop;
  box.replaceChildren(...out); fitSums(); box.scrollTop = at;
}
/* (8.5.9) a la vista solo dos resúmenes; el resto, deslizando dentro de la lista (la tercera asoma 14 px para que se note que hay más) */
function fitSums() {
  const box = $('#sumOut'), third = box.children[2];
  box.style.maxHeight = '';
  if (third?.offsetHeight) box.style.maxHeight = Math.ceil(third.getBoundingClientRect().top + 14 - box.getBoundingClientRect().top + box.scrollTop) + 'px';
  $('#sumBar').hidden = box.scrollHeight <= box.clientHeight + 1; $('#sumBox').classList.toggle('sc', !$('#sumBar').hidden); sumThumb();
}
/* (8.6.0) barra para moverse rápido: al mantenerla pulsada sale la fecha (o la semana, o el mes) por la que vas */
function sumThumb() {
  const box = $('#sumOut'), bar = $('#sumBar'), th = $('#sumThumb'); if (bar.hidden) return;
  const H = bar.clientHeight, h = Math.max(44, H * box.clientHeight / box.scrollHeight), f = Math.min(1, Math.max(0, box.scrollTop / (box.scrollHeight - box.clientHeight)));
  th.style.height = h + 'px'; th.style.transform = `translateY(${f * (H - h)}px)`;
  if (sumGrab == null) return;
  const y = box.scrollTop + f * box.clientHeight, cs = box.children; let a = 0, b = cs.length - 1;
  while (a < b) { const m = (a + b) >> 1; if (cs[m].offsetTop + cs[m].offsetHeight < y) a = m + 1; else b = m; }
  const tip = $('#sumTip'), t = cs[a].firstChild.textContent; if (tip.textContent !== t) tip.textContent = t;
  tip.style.top = bar.offsetTop + Math.min(H - tip.offsetHeight, Math.max(0, f * (H - h) + (h - tip.offsetHeight) / 2)) + 'px';
}
let sumGrab = null; /* punto del tirador por el que se tiene cogido */
{
  const bar = $('#sumBar'), box = $('#sumOut'), th = $('#sumThumb');
  const go = e => { const H = bar.clientHeight - th.offsetHeight, y = e.clientY - bar.getBoundingClientRect().top - sumGrab; box.scrollTop = Math.min(1, Math.max(0, y / H)) * (box.scrollHeight - box.clientHeight); sumThumb(); };
  bar.onpointerdown = e => {
    if (sumGrab != null) return; e.preventDefault(); bar.setPointerCapture(e.pointerId);
    const y = e.clientY - th.getBoundingClientRect().top, h = th.offsetHeight; sumGrab = y >= 0 && y <= h ? y : h / 2;
    $('#sumBox').classList.add('drag'); $('#sumTip').hidden = false; navigator.vibrate?.(15); go(e);
  };
  bar.onpointermove = e => { if (sumGrab != null && bar.hasPointerCapture(e.pointerId)) go(e); };
  bar.onlostpointercapture = () => { sumGrab = null; $('#sumBox').classList.remove('drag'); $('#sumTip').hidden = true; };
  box.addEventListener('scroll', sumThumb, { passive: true });
}
const sumsOpen = () => $('#sumCard').open && !$('#cfg').hidden;
$$('[data-sum]').forEach(b => b.onclick = () => { sumMode = b.dataset.sum; $$('[data-sum]').forEach(x => x.classList.toggle('on', x === b)); showSums(); $('#sumOut').scrollTop = 0; });
$('[data-tab=cfg]').addEventListener('click', () => { if (sumsOpen()) showSums(); }); /* al volver a Ajustes, al día */
window.addEventListener('resize', () => { if (sumsOpen()) fitSums(); });
$('#sumCard').addEventListener('toggle', () => { if ($('#sumCard').open) showSums(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) sumsOpen() ? showSums() : syncSums(); });

/* --- Pudo: solo referencias (código de barras o QR); un grupo para entregas y otro para recogidas --- */
const PNAME = { e: { scan: 'Escanear entregas', one: 'entrega', many: 'entregas', title: 'Entregas' }, r: { scan: 'Escanear recogidas', one: 'recogida', many: 'recogidas', title: 'Recogidas' } };
const emptyP = () => ({ e: { name: '', codes: [] }, r: { name: '', codes: [] } });
let pudo = (() => {
  try {
    const o = JSON.parse(localStorage.getItem('pudo')) || {};
    if (o.e || o.r) return { ...emptyP(), ...o };
    return { ...emptyP(), e: { name: o.name || '', codes: o.codes || [] } }; /* formato anterior */
  } catch { return emptyP(); }
})();
const pudoStore = () => localStorage.setItem('pudo', JSON.stringify(pudo));
const pbox = k => $(`.pg[data-k="${k}"]`);
function pudoView(k) {
  if (!k) return ['e', 'r'].forEach(pudoView);
  const g = pbox(k), d = pudo[k], n = d.codes.length, w = PNAME[k];
  g.querySelector('.pname').value = d.name;
  bigCount(g.querySelector('.pcount'), n, ' ' + (n > 1 ? w.many : w.one), 'Sin referencias todavía.');
  g.querySelector('.plist').replaceChildren(...[...d.codes].reverse().map(c => {
    const el = document.createElement('div'); el.className = 'pc';
    const t = document.createElement('span'); t.textContent = c;
    const x = document.createElement('button'); x.textContent = '✕'; x.setAttribute('aria-label', 'Quitar ' + c);
    x.onclick = () => { d.codes = d.codes.filter(q => q !== c); pudoStore(); pudoView(k); };
    el.append(t, x); return el;
  }));
}
/* lectura simple (Rápida y Pudo): solo códigos de barras o QR, dentro de la franja de la línea verde.
   Usa primero el lector de Google (ML Kit), mucho más fluido; el propio queda de apoyo cada pocos fotogramas */
/* pausa entre lecturas del escáner simple: la justa para no repetir la misma imagen de la cámara
   (al menos 40 ms desde la anterior) y dejar respirar la pantalla (al menos 8 ms). Antes eran 30 ms fijos de más */
const gap = at => new Promise(r => setTimeout(r, Math.max(8, 40 - (performance.now() - at))));
async function simpleCodes(v, box, n) {
  const frame = await calm(v, () => liveBand(v, box));
  if (typeof Android !== 'undefined' && typeof Android.mlbar === 'function') {
    const k = Math.min(1, 1280 / frame.width), small = canvasFor('small', Math.round(frame.width * k), Math.round(frame.height * k));
    small.getContext('2d').drawImage(frame, 0, 0, small.width, small.height);
    const r = amzQr((await mlbar(small, 0.75)).filter(f => f.text.trim().length > 3));
    if (r.length) calmWake();
    if (r.length || n % 3) return r;
  }
  const r = await codes(frame, n % 4 === 0, false);
  if (r.length) calmWake();
  return r;
}
async function pudoScan(k) {
  if (stream || opening) return stopScan();
  const g = pbox(k), cam = g.querySelector('.pcam'), flash = g.querySelector('.pflash'), d = pudo[k];
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.();
    cam.hidden = false; flash.hidden = true; g.querySelector('.pscan').hidden = true; /* se para con el botón de dentro del escáner */
    const s = stream = await getCamera();
    s.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    const v = g.querySelector('.pvid'); v.srcObject = s; await v.play();
    flash.hidden = !s.getVideoTracks()[0].getCapabilities?.().torch;
    const pending = new Map();
    for (let n = 1; stream === s; n++) {
      const at = performance.now(), seen = await simpleCodes(v, cam, n), now = new Set(seen.map(f => f.text.trim()));
      for (const t of now) {
        if (d.codes.includes(t)) continue;
        /* se confirma en dos fotogramas seguidos para no guardar lecturas falsas */
        if (pending.get(t)) { d.codes.push(t); pending.delete(t); pudoStore(); pudoView(k); navigator.vibrate?.(80); chime(); }
        else pending.set(t, 1);
      }
      for (const t of [...pending.keys()]) if (!now.has(t)) pending.delete(t);
      await gap(at);
    }
  } catch (e) { if (e !== 'cancelada') { stopScan(); say('No se pudo usar el escáner. Revisa el permiso de cámara.'); } }
}
/* --- Rápida: escaneo simple, solo lee el código de barras o QR (sin nombre ni dirección) --- */
function fdupView() {
  const t = $('#fcode').value.trim(), d = t && records.find(r => r.code === t || r.extra?.includes(t) || r.pudo?.codes.includes(t));
  $('#fdup').textContent = d ? `⚠ Ya guardado el ${fmt(d.at)}` : '';
}
$('#fcode').addEventListener('input', () => { fdupView(); draftSoon(); });
async function quickScan() {
  if (stream || opening) return stopScan();
  const cam = $('#fcam'), flash = cam.querySelector('.pflash');
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.();
    cam.hidden = false; flash.hidden = true; $('#fscan').hidden = true;
    const s = stream = await getCamera();
    s.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    const v = cam.querySelector('.pvid'); v.srcObject = s; await v.play();
    flash.hidden = !s.getVideoTracks()[0].getCapabilities?.().torch;
    let last = '';
    for (let n = 1; stream === s; n++) {
      const at = performance.now(), seen = ranked(await simpleCodes(v, cam, n)), t = seen[0]?.text.trim() || '';
      /* se confirma en dos fotogramas seguidos para no guardar lecturas falsas */
      if (t && t === last && stream === s) {
        $('#fcode').value = t; navigator.vibrate?.(80); chime();
        await torch(false); stopScan(); fdupView(); saveDraft(); $('#fname').focus(); return;
      }
      last = t;
      await gap(at);
    }
  } catch (e) { if (e !== 'cancelada') { stopScan(); say('No se pudo usar el escáner. Revisa el permiso de cámara.'); } }
}
$('#fscan').onclick = quickScan;
$('#fcam .pflash').onclick = () => torch(!$('#fcam .pflash').classList.contains('on'));
let pudoBusy = false;
async function pudoEnd(k) {
  if (pudoBusy) return; pudoBusy = true; /* un doble toque no guarda el grupo dos veces */
  try { await pudoSave(k); } catch { say('ERROR: no se ha guardado.'); } finally { pudoBusy = false; }
}
async function pudoSave(k) {
  const d = pudo[k];
  if (!d.codes.length) return say('Escanea alguna referencia antes de finalizar.');
  stopScan();
  const name = d.name.trim(), rec = { code: d.codes.join(' '), dni: '', who: '', company: 'PUDO ' + PNAME[k].many, name, address: '', addressee: '', at: Date.now(), pudo: { kind: k, name, codes: d.codes } };
  const id = crypto.randomUUID(), box = await seal(rec);
  await tx('rec', 'readwrite', s => s.put({ id, ...box }));
  records.push({ ...rec, id }); changed();
  pudo[k] = { name: '', codes: [] }; pudoStore(); pudoView(k); navigator.vibrate?.(80); say(`Pudo ${PNAME[k].many} guardado en Archivo ✓`); render();
}
function pudoCard(r) {
  const w = PNAME[r.pudo.kind || 'e'], n = r.pudo.codes.length;
  const d = document.createElement('div'); d.className = 'item';
  const p = document.createElement('div'); p.className = 'info';
  const line = (cls, t) => { const x = document.createElement('div'); x.className = cls; x.textContent = t; p.append(x); };
  line('meta', `PUDO ${w.many} · ${n} ${n > 1 ? w.many : w.one}`);
  if (r.pudo.name) line('who', r.pudo.name);
  line('meta', fmt(r.at));
  const hint = document.createElement('small'), more = document.createElement('div');
  for (const c of r.pudo.codes) { const x = document.createElement('div'); x.className = 'doc'; x.textContent = c; more.append(x); }
  const row = x => { const y = document.createElement('div'); y.className = 'row actions'; y.append(...x); return y; };
  more.append(row([button('Copiar todas', () => copyText(r.pudo.codes.join('\n'), 'Referencias')), danger(button('Borrar', async () => {
    if (!confirm('¿Borrar este grupo Pudo?')) return;
    await dropRec(r);
  }))]));
  const show = () => { more.hidden = !opened.has(r.id); hint.textContent = more.hidden ? 'Toca para ver las referencias ▾' : 'Cerrar ▴'; };
  d.onclick = () => { opened.has(r.id) ? opened.delete(r.id) : opened.add(r.id); show(); };
  show(); d.append(p, hint, more); return d;
}
for (const g of $$('.pg')) {
  const k = g.dataset.k;
  g.querySelector('.pscan').onclick = () => pudoScan(k);
  g.querySelector('.pflash').onclick = () => torch(!g.querySelector('.pflash').classList.contains('on'));
  g.querySelector('.pname').oninput = e => { pudo[k].name = e.target.value; pudoStore(); };
  g.querySelector('.pend').onclick = () => pudoEnd(k);
  g.querySelector('.pclear').onclick = () => { if (pudo[k].codes.length && !confirm('¿Quitar las referencias escaneadas?')) return; stopScan(); pudo[k] = { name: '', codes: [] }; pudoStore(); pudoView(k); };
}
pudoView();

/* --- PickUp: paquetes cargados hoy. Se van quitando al entregarlos en Estándar, Rápida o Pudo.
   Apagado mientras no se escanee nada aquí; lo que quede sin entregar se borra a las 23:00 --- */
const pkEmpty = () => ({ day: '', codes: [], closed: false });
let pk = (() => { try { const o = JSON.parse(localStorage.getItem('pickup')); return o && Array.isArray(o.codes) ? o : pkEmpty(); } catch { return pkEmpty(); } })();
let pkOpen = false, pkSig = null;
const pkStore = () => localStorage.setItem('pickup', JSON.stringify(pk));
const pkKey = t => String(t).trim().toUpperCase();
/* códigos entregados hoy (solo mira las entregas de hoy: las más recientes van primero) */
/* se guarda mientras no cambien las entregas ni el día: el contador no recorre nada al repintar */
let pkMemo = { of: null, t0: 0, set: null, st: null }, etaKey = '';
function pkDone() {
  const t0 = new Date().setHours(0, 0, 0, 0), list = sortedRecords();
  if (pkMemo.of === list && pkMemo.t0 === t0) return pkMemo.set;
  const s = new Set(), st = { n: 0, first: Infinity, last: 0 };
  for (const r of list) {
    if (r.at < t0) break;
    /* de paso, la media de hoy igual que en el resumen diario (un grupo Pudo cuenta sus referencias) */
    st.n += r.pudo ? r.pudo.codes.length : 1; if (r.at < st.first) st.first = r.at; if (r.at > st.last) st.last = r.at;
    if (r.pudo) { if (r.pudo.kind !== 'r') r.pudo.codes.forEach(c => s.add(pkKey(c))); continue; }
    if (r.code) s.add(pkKey(r.code));
    r.extra?.forEach(c => s.add(pkKey(c)));
  }
  pkMemo = { of: list, t0, set: s, st };
  return s;
}
function pkTidy() {
  if (!pk.codes.length) return;
  if (pk.day !== dayKey(Date.now())) { pk = pkEmpty(); pkStore(); return; }
  /* el borrado de las 23:00 espera a tener las entregas leídas, para no quitar las ya entregadas */
  if (pkData && new Date().getHours() >= 23) {
    const done = pkDone(), keep = pk.codes.filter(c => done.has(pkKey(c)));
    if (keep.length !== pk.codes.length) { pk.codes = keep; if (!keep.length) pk = pkEmpty(); pkStore(); }
  }
}
function pkView() {
  const n = pk.codes.length, done = n ? pkDone() : null;
  const left = n ? pk.codes.map((c, i) => [c, i]).filter(([c]) => !done.has(pkKey(c))) : [], got = n - left.length;
  /* el contador sale en Estándar y en Rápida */
  const onQ = !$('#quick').hidden, van = $('#van'); van.hidden = !n || (!onQ && $('#new').hidden);
  van.classList.toggle('q', onQ); $('#quick').classList.toggle('withvan', !!n && onQ);
  /* la barra (color del total) se va llenando con el verde de los entregados */
  /* hora estimada de fin: solo se recalcula si hay entregas nuevas o cambia el minuto */
  const eta = $('#eta'); eta.hidden = van.hidden; eta.classList.toggle('q', onQ);
  if (!eta.hidden) {
    const st = pkMemo.st, min = Math.floor(Date.now() / 6e4), key = `${min}|${left.length}|${st.n}|${st.last}`;
    if (key !== etaKey) {
      etaKey = key; const span = st.last - st.first;
      let t = '--:--';
      if (!left.length) t = got ? hhmm(st.last) : t;
      else if (st.n >= 2 && span >= 6e4) { const at = Date.now() + left.length * span / st.n; if (at - Date.now() < 16 * 36e5) t = hhmm(at); }
      if ($('#etaT').textContent !== t) $('#etaT').textContent = t;
    }
  }
  if (n) { $('#vanD').textContent = got; $('#vanT').textContent = n; $('#vanF').style.width = (got / n * 100) + '%'; }
  if ($('#pickup').hidden) return;
  const kc = $('#kcount'), ksig = n ? got + '/' + n : '-';
  if (kc.dataset.s !== ksig) {
    kc.dataset.s = ksig; kc.classList.toggle('none', !n); kc.classList.toggle('prog', !!n);
    /* aquí solo entran números: no hay texto de fuera */
    if (n) { kc.innerHTML = `<div class="n"><b>${got}</b>/${n}</div><div class="t"><b>Quedan ${left.length}</b>por entregar</div><div class="b"><i style="width:${got / n * 100}%"></i></div>`; kc.setAttribute('aria-label', `Entregados ${got} de ${n}`); }
    else { kc.textContent = 'Sin paquetes todavía.'; kc.removeAttribute('aria-label'); }
  }
  const folded = pk.closed && !pkOpen, fold = $('#kfold');
  fold.hidden = !pk.closed || !left.length;
  fold.textContent = folded ? `Ver la lista (${left.length}) ▾` : 'Ocultar la lista ▴';
  const list = $('#klist'); list.hidden = folded;
  /* la lista solo se rehace si ha cambiado (no en cada repintado) */
  const sig = folded ? '' : left.map(([c, i]) => i + c).join('|');
  if (sig === pkSig) return; pkSig = sig;
  list.replaceChildren(...(folded ? [] : left.reverse().map(([c, i]) => {
    const el = document.createElement('div'); el.className = 'pc';
    const nb = document.createElement('b'); nb.className = 'kn'; nb.textContent = i + 1;
    const t = document.createElement('span'); t.textContent = c;
    const x = document.createElement('button'); x.textContent = '✕'; x.setAttribute('aria-label', 'Quitar ' + c);
    x.onclick = () => { pk.codes = pk.codes.filter(q => q !== c); if (!pk.codes.length) pk = pkEmpty(); pkStore(); pkView(); };
    el.append(nb, t, x); return el;
  })));
}
async function pkScan() {
  if (stream || opening) return stopScan();
  pkTidy();
  const cam = $('#kcam'), flash = cam.querySelector('.pflash');
  pk.closed = false; pkOpen = false; pkView();
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.();
    cam.hidden = false; flash.hidden = true; $('#kscan').hidden = true;
    const s = stream = await getCamera();
    s.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    const v = cam.querySelector('.pvid'); v.srcObject = s; await v.play();
    flash.hidden = !s.getVideoTracks()[0].getCapabilities?.().torch;
    const pending = new Map();
    for (let n = 1; stream === s; n++) {
      const at = performance.now(), seen = await simpleCodes(v, cam, n), now = new Set(seen.map(f => f.text.trim()));
      for (const t of now) {
        if (pk.codes.includes(t)) continue;
        /* se confirma en dos fotogramas seguidos para no guardar lecturas falsas */
        if (pending.get(t)) { pk.day = dayKey(Date.now()); pk.codes.push(t); pending.delete(t); pkStore(); pkView(); navigator.vibrate?.(80); chime(); }
        else pending.set(t, 1);
      }
      for (const t of [...pending.keys()]) if (!now.has(t)) pending.delete(t);
      await gap(at);
    }
  } catch (e) { if (e !== 'cancelada') { stopScan(); say('No se pudo usar el escáner. Revisa el permiso de cámara.'); } }
}
$('#kscan').onclick = pkScan;
$('#kcam .pflash').onclick = () => torch(!$('#kcam .pflash').classList.contains('on'));
$('#kend').onclick = () => {
  if (!pk.codes.length) return say('Escanea algún paquete antes de finalizar.');
  stopScan(); pk.closed = true; pkOpen = false; pkStore(); pkView(); navigator.vibrate?.(80);
  say(`Pick up hecho: ${pk.codes.length} paquetes ✓`);
};
$('#kfold').onclick = () => { pkOpen = !pkOpen; pkView(); };
$('#kclear').onclick = () => {
  if (!pk.codes.length) return say('No hay ningún pick up que borrar.');
  if (!confirm('¿Borrar todo el pick up de hoy? No se puede deshacer.')) return;
  stopScan(); pk = pkEmpty(); pkOpen = false; pkSig = null; pkStore(); pkView(); say('Pick up borrado.');
};
setInterval(() => { if (pk.codes.length) { pkTidy(); pkView(); } }, 6e4);
document.addEventListener('visibilitychange', () => { if (!document.hidden && pk.codes.length) { pkTidy(); pkView(); } });
pkTidy(); pkOn = true;

/* (8.4.7) el lector de direcciones para Spoke se quitó de PickUp (irá en una app aparte).
   Se queda la corrección de calles y localidades, que usa la lectura de etiquetas de Estándar */
try { localStorage.removeItem('spoke'); } catch { }
const spKey = a => norm(a).replace(/[^a-z0-9]/g, '');
/* --- corrección con lo que ya conoces: calles de tu zona, tus entregas y la localidad de cada código postal --- */
let spNamesC = null, spHist = { of: null, n: -1, map: null };
const spNames = () => spNamesC ||= myNames().map(t => ({ t, k: spKey(t) })).filter(x => x.k.length >= 4);
/* "Rúa Castelao 12, 2º B" -> { pre: "Rúa ", name: "Castelao", tail: " 12" } */
function spStreet(p) {
  const m = p.match(STREET), end = m && m.index + m[1].length <= 1 ? m.index + m[0].length : 0;
  let pre = p.slice(0, end).trim(), rest = p.slice(end);
  /* "Estrada de Soutomaior": el "de" va con el tipo de vía, así al corregir el nombre no se pierde */
  if (pre) { const pm = rest.match(/^\s*((?:(?:de|del|do|da|dos|das|la|las|los)\s+)+)(?=\p{L})/iu); if (pm) { pre += ' ' + pm[1].trim(); rest = rest.slice(pm[0].length); } }
  const cut = rest.search(/\s*(?:(?<![\p{L}\d])n[º°.]?\s*\d|\d|(?<![\p{L}\d])s\/n(?![\p{L}\d]))/iu); /* (\b no sirve con letras acentuadas: «Alxán 61» cortaba en la n) */
  const name = (cut < 0 ? rest : rest.slice(0, cut)).trim(), tail = cut < 0 ? '' : rest.slice(cut);
  return { pre: pre ? pre + ' ' : '', name, tail, k: spKey(name) };
}
/* de tus entregas guardadas: por código postal, qué localidades y qué calles salen (se rehace solo si cambian) */
function spHistory() {
  if (spHist.of === records && spHist.n === records.length) return spHist.map;
  const m = new Map();
  for (const r of records) {
    if (!r.address) continue;
    const parts = r.address.split(/,\s*/), cm = parts[parts.length - 1].match(/\b(\d{5})\b\s*(.*)/); if (!cm) continue;
    let e = m.get(cm[1]); if (!e) m.set(cm[1], e = { towns: new Map(), streets: new Map() });
    const tw = cm[2].trim(); if (tw) e.towns.set(tw, (e.towns.get(tw) || 0) + 1);
    if (parts.length > 1) { const st = spStreet(parts[0]); if (st.k.length >= 4 && !e.streets.has(st.k)) e.streets.set(st.k, st.name); }
  }
  spHist = { of: records, n: records.length, map: m }; return m;
}
/* el nombre más parecido de una lista; solo si se parece mucho y no hay otro casi igual de bueno */
/* (8.7.4) corregir una calle no puede ser solo añadirle letras («Coto» no pasa a «Couto», ni «Marenco» a «Marencon»):
   si lo leído está entero dentro de la corrección, se deja lo leído, salvo que otra lectura de la misma etiqueta sí traiga la palabra completa */
let seenText = '';
const onlyAdds = (read, fixed) => { const f = spKey(fixed); if (f.length <= read.length || seenText.includes(f)) return false; let i = 0; for (const c of f) if (c === read[i]) i++; return i === read.length; };
/* (8.7.5) calles reales de cada código postal (calles.js): lo que existe no se cambia por otra parecida, y lo mal leído se arregla con las de su código */
const VIA_T = /^(?:r[uú]a|calle|cami[nñ]o|avenida|praza|plaza|praci[nñ]a|estrada|carretera|traves[ií]a|lugar|paseo|subida|baixada|bajada|rolda|ronda|urbanizaci[oó]n|barrio|calexa|calella|corredoira|carreiro)\s+/iu;
/* solo cambia el final («Cuncheiro» y «Cuncheira», «Leiras» y «Leira»): suelen ser dos calles distintas, no un fallo del lector */
const lastOnly = (a, b) => { const n = Math.min(a.length, b.length) - 1; if (a.slice(0, n) !== b.slice(0, n)) return false; return a.length === b.length ? a[n] !== b[n] && !/^(?:[lit1][lit1]|[ceo][ceo]|[un][un])$/.test(a[n] + b[n]) : a.length === b.length + 1 ? a.endsWith('s') : a.length < b.length; };
const wordEnds = (a, b) => { const x = a.split(/\s+/).map(spKey), y = b.split(/\s+/).map(spKey), d = x.map((w, i) => i).filter(i => x[i] !== y[i]); return x.length === y.length && d.length === 1 && x[d[0]].length === y[d[0]].length && x[d[0]].slice(0, -1) === y[d[0]].slice(0, -1) && /[aeo]$/.test(x[d[0]]) && /[aeo]$/.test(y[d[0]]); };
let realC = null;
const LEADP = /^(?:(?:d[aeo]s?|del|a|o|as|os)\s+)+(?=\p{L}{3})/iu;
const realStreets = cp => {
  if (!realC) { realC = new Map(); if (typeof CALLES === 'string') for (const l of CALLES.split('\n')) realC.set(l.slice(0, 5), l.slice(6)); }
  let v = realC.get(cp); if (!v) return [];
  if (typeof v === 'string') { v = [...new Map(v.split(';').map(t => { const n = t.replace(/^\*/, '').replace(VIA_T, '').replace(LEADP, ''); return [spKey(n), { t: n, k: spKey(n), off: t[0] === '*' }]; })).values()].filter(x => x.k.length >= 4); realC.set(cp, v); }
  return v;
};
const realHit = (cp, name) => { const k = spKey(name), k2 = spKey(name.replace(LEADP, '')); return realStreets(cp).find(c => c.k === k || c.k === k2); };
function spNear(k, list) {
  let best = null, b = 0, second = 0;
  for (const c of list) {
    if (Math.abs(c.k.length - k.length) > Math.max(2, k.length * 0.3)) continue;
    const s = c.k === k ? 1 : alike(k, c.k);
    if (s > b) { second = b; b = s; best = c; } else if (s > second) second = s;
  }
  return best && (b === 1 || (b >= 0.8 && b - second >= 0.06 && !onlyAdds(k, best.t) && !lastOnly(k, best.k))) ? best.t : '';
}
function spFix(address) {
  address = townArt(address);
  const parts = address.split(/,\s*/); if (parts.length < 2) return address;
  const cm = parts[parts.length - 1].match(/\b(\d{5})\b\s*(.*)/); if (!cm) return address;
  const cp = cm[1], hist = spHistory().get(cp), other = otherZones(), zone = myCps().includes(cp) || /^36/.test(cp) || other.has(cp);
  /* la calle: primero como la escribiste en tus entregas de ese código postal, si no, los nombres de tu zona */
  /* (8.6.1) el número del portal: «Alxán61A» → «Alxán 61A», «6IA» → «61A» */
  parts[0] = parts[0].replace(/(\p{Ll}{3})(\d{1,4}[A-Za-z]?)(?![\p{L}\d])/u, '$1 $2').replace(/(?<![\p{L}\d])(\d)[Il|](\d?[A-Za-z]?)(?![\p{L}\d])/gu, '$11$2');
  const st = spStreet(parts[0]);
  if (st.k.length >= 4) {
    const fromHist = hist ? spNear(st.k, [...hist.streets].map(([k, t]) => ({ k, t }))) : '';
    const real = realHit(cp, st.name), lead = (st.name.match(LEADP) || [''])[0];
    let fixed = fromHist || (zone && spNames().find(c => c.k === st.k)?.t) || (real ? '' : (f => f && !wordEnds(st.name.slice(lead.length), f) && lead + f)(spNear(spKey(st.name.slice(lead.length)), realStreets(cp))) || (zone ? spNear(st.k, spNames()) : ''));
    /* (8.7.3) «as Gortinas»: el artículo no está en la lista de calles; se corrige el nombre y se deja el artículo */
    if (!fixed && zone && !real) { const am = st.name.match(/^(a|o|as|os)\s+(?=\p{L}{5})/iu), f = am && spNear(spKey(st.name.slice(am[0].length)), spNames()); if (f) fixed = am[1][0].toUpperCase() + am[1].slice(1).toLowerCase() + ' ' + f; }
    /* (8.6.1) no se cambia si solo quita palabras de lo leído («Baixada A Estación» no pasa a «Baixada Estación») */
    const drops = fixed && st.name.split(/\s+/).length > fixed.split(/\s+/).length && fixed.split(/\s+/).every(w => st.name.split(/\s+/).some(v => spKey(v) === spKey(w)));
    if (fixed && fixed !== st.name && !drops) parts[0] = st.pre + fixed + st.tail;
  }
  /* la localidad que toca a ese código postal: la que más sale en tus entregas, o la conocida de la zona */
  let town = cm[2].trim();
  const seen = hist ? [...hist.towns].sort((a, b) => b[1] - a[1]) : [];
  const nearSeen = town && seen.find(([t]) => alike(spKey(town), spKey(t)) >= 0.7);
  const expected = nearSeen ? nearSeen[0] : seen[0]?.[1] >= 2 ? seen[0][0] : other.get(cp) || CPTOWN[cp] || (/^368(0|1)/.test(cp) ? 'Redondela' : '');
  if (expected && (!town || nearSeen || /^pontevedra$/i.test(town) || alike(spKey(town), spKey(expected)) >= 0.6)) town = expected;
  parts[parts.length - 1] = `${cp} ${town}`.trim();
  /* (8.6.1) la localidad repetida detrás del número («Alxán 61A soutomalor, 36691 Soutomaior») sobra */
  if (town && parts.length >= 2) {
    const tm = parts[0].match(/^(.*\d(?:\s?[A-Za-zº°ª]){0,2})\s+(\p{L}{3,}(?: \p{L}+)*)[.\s]*$/u), tw = tm ? tm[2].split(' ') : [];
    if (tm && tw.length <= 3 && tw.some(w => alike(spKey(w), spKey(town)) >= 0.75) && tw.every(w => alike(spKey(w), spKey(town)) >= 0.75 || /^(pontevedra|espa[nñ]a|spain|es)$/i.test(w))) parts[0] = tm[1];
  }
  parts[0] = parts[0].replace(/^\p{Ll}/u, c => c.toUpperCase()); /* (8.6.2) la calle empieza en mayúscula */
  return parts.join(', ');
}

/* --- botón +: referencias de más del mismo paquete (solo el código, varias seguidas) --- */
let extras = [];
function extrasView() {
  $('#extras').replaceChildren(...extras.map(c => {
    const b = document.createElement('button'); b.className = 'minor'; b.textContent = c + '  ✕'; b.setAttribute('aria-label', 'Quitar ' + c);
    b.onclick = () => { extras = extras.filter(x => x !== c); extrasView(); }; return b;
  }));
}
async function plusScan() {
  if (stream || opening) return stopScan();
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.();
    $('#plus').classList.add('on');
    const s = await openCamera(), v = $('#video'), pending = new Map();
    for (let n = 1; stream === s; n++) {
      const at = performance.now(), seen = await simpleCodes(v, $('#cam'), n), now = new Set(seen.map(f => f.text.trim()));
      for (const t of now) {
        if (t === $('#code').value.trim() || extras.includes(t)) continue;
        if (pending.get(t)) { extras.push(t); pending.delete(t); extrasView(); navigator.vibrate?.(80); chime(); }
        else pending.set(t, 1);
      }
      for (const t of [...pending.keys()]) if (!now.has(t)) pending.delete(t);
      await gap(at);
    }
  } catch (e) { if (e !== 'cancelada') { stopScan(); say('No se pudo usar el escáner. Revisa el permiso de cámara.'); } }
}
$('#plus').onclick = plusScan;

/* --- buscar por voz (diálogo de voz del sistema; no hace falta permiso de micrófono) --- */
$('#mic').onclick = () => { $('#mic').classList.add('on'); Android.listen(); };
window.voiced = (text, why) => {
  $('#mic').classList.remove('on');
  if (text) { $('#q').value = text; render(); } else if (why) say(why);
};

$$('.stopcam').forEach(b => b.onclick = () => { stopScan(); say(''); });
