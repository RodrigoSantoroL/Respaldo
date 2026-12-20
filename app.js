'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u => {
  const a = new Uint8Array(u); let s = '';
  for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode.apply(null, a.subarray(i, i + 32768));
  return btoa(s);
};
/* bucle simple: mucho más rápido que Uint8Array.from con función (se nota al abrir con miles de entregas) */
const unb64 = s => { const t = atob(s), a = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) a[i] = t.charCodeAt(i); return a; };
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
const copyJson = async () => {
  const p = await backupPass(), salt = crypto.getRandomValues(new Uint8Array(16));
  return JSON.stringify({ app: 'respaldo', v: 3, ios: 1, salt: b64(salt), box: await seal(records, await derive(p, salt)) });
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
    const all = await tx('rec', 'readonly', s => s.getAll());
    for (let i = 0; i < all.length; i += 200)
      records.push(...(await Promise.all(all.slice(i, i + 200).map(async r => {
        try { return { ...await unseal(r), id: r.id }; } catch { say('Hay una entrega que no se puede leer.'); return null; }
      }))).filter(Boolean));
    await purge(); auto = await tx('meta', 'readonly', s => s.get('auto')) || null;
    if (auto && auto.v !== 2) { auto = { v: 2 }; await tx('meta', 'readwrite', s => s.put(auto, 'auto')); setDirty(true); } pkData = true; if (pkOn) pkTidy(); render(); alerts(); autoView(); flush(); warmSearch(); OCR_EAGER && getOcr(); await restoreDraft(); window.Android?.ready?.();
  } catch { say('ERROR: no se han podido abrir los datos.'); }
}

/* --- entregas --- */
const getDays = () => Number(localStorage.getItem('days')) || 90;
async function purge() {
  const limit = Date.now() - getDays() * 864e5, old = records.filter(r => r.at < limit);
  if (old.length) await tx('rec', 'readwrite', s => { for (const r of old) s.delete(r.id); }); /* una sola escritura, no una por entrega */
  records = records.filter(r => r.at >= limit);
}
let sayT = 0;
const say = t => {
  $('#msg').textContent = t; clearTimeout(sayT);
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
  [/^1055\d{10}$/, 'Baterías online'], [/^0034\d{15}$/, 'Rituals'], [/^61\d{11}$/, 'iMile'], [/^3500\d{14}$/, 'Primor'], [/^1Z[0-9A-Z]{16}$/, 'UPS'],
  [/^584\d{6}$/, 'THG'], [/^601\d{6}$/, 'Maersk'],
  [/^B\d{11}$/, 'Bodeboca'], [/^399\d{17}$/, 'Lefties'], [/^\d{10}-\d{10}$/, 'Forum Sport'], [/^9450\d{19}$/, 'MediaMarkt'], [/^9451\d{12}$|^394\d{13}$/, 'Sephora']
];
function prov(code) { const c = String(code || '').trim(); for (const [re, n] of PROV) if (re.test(c)) return n; return ''; }
const who1 = r => r.company || (r.pudo ? '' : prov(r.code));

/* --- vista --- */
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
  /* el DNI se ve con asteriscos (solo las 4 últimas); al pulsarlo se copia entero */
  { const x = document.createElement('div'); x.className = 'doc dnimask'; x.setAttribute('role', 'button'); x.title = 'Toca para copiar el DNI';
    x.textContent = maskId(r.dni) + (r.letterCalc ? ' (letra calculada)' : '');
    x.onclick = e => { e.stopPropagation(); copyText(r.dni, 'DNI'); }; p.append(x); }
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
      await tx('rec', 'readwrite', s => s.delete(r.id)); records = records.filter(x => x.id !== r.id); changed(); render();
    })))); };
  const show = () => { if (opened.has(r.id)) build(); more.hidden = !opened.has(r.id); hint.textContent = more.hidden ? 'Toca para más opciones ▾' : 'Cerrar opciones ▴'; };
  d.onclick = () => { opened.has(r.id) ? opened.delete(r.id) : opened.add(r.id); show(); };
  show(); d.append(p, row(good(button('Copiar DNI', () => copyText(r.dni, 'DNI')))), hint, more); return d;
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
  const step = dl => { while (i < todo.length && (!dl || dl.timeRemaining() > 4)) hay(todo[i++]); if (i < todo.length) (window.requestIdleCallback || setTimeout)(step); };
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
  if (!$('#all').hidden) renderAll();
  $('#today').textContent = todayText();
  const q = plainT($('#q').value.trim());
  $('#total').hidden = $('#list').hidden = !!q;
  if (q) {
    const out = []; /* las más recientes primero, parando al llegar a 50 */
    for (const r of sortedRecords()) { if (hay(r).includes(q) && out.push(r) >= 50) break; }
    $('#results').replaceChildren(...out.map(card));
    if (!out.length) $('#results').textContent = 'Sin resultados.';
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
    t.textContent = `${open ? '▾' : '▸'} ${D(rs[0].at, 'full')} · ${rs.length}`;
    const toggle = () => { openDays.has(k) ? openDays.delete(k) : openDays.add(k); renderAll(); };
    t.onclick = toggle; t.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
    nodes.push(t);
    if (open) for (const r of rs) nodes.push(card(r));
  }
  $('#list').replaceChildren(...nodes);
  $('#total').textContent = sorted.length ? `${sorted.length} entregas guardadas` : 'Todavía no hay entregas.';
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
document.addEventListener('visibilitychange', () => { if (!document.hidden) alerts(); });

/* --- apariencia y limpiar --- */
function setTheme(t) { document.documentElement.classList.toggle('light', t === 'light'); try { window.Android?.bars?.(t === 'light'); } catch {} localStorage.setItem('theme', t); $('#theme').value = t; }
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
  const turn = ++camTurn; opening = true;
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
    const blob = await Promise.race([new ImageCapture(stream.getVideoTracks()[0]).takePhoto(), new Promise((_, ko) => setTimeout(ko, 3000))]);
    const im = await createImageBitmap(blob), k = Math.min(1, 2600 / Math.max(im.width, im.height));
    if (Math.max(im.width, im.height) < Math.max(v.videoWidth, v.videoHeight)) throw new Error('pequeña');
    const c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); return c;
  } catch { return snapshot(v); }
}
ZXingWASM.prepareZXingModule({ overrides: { locateFile: () => 'zxing_reader.wasm' } });
async function codes(canvas, hard = true, rescue = true) {
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const found = await ZXingWASM.readBarcodes(data, { tryHarder: hard, tryRotate: true, tryInvert: hard, maxNumberOfSymbols: hard ? 12 : 4 });
  const list = found.filter(f => f.isValid && f.text.trim().length > 3);
  /* refuerzo: si el lector propio no ve nada en un fotograma difícil, prueba el de Google (ML Kit) */
  return list.length || !hard || !rescue ? list : (await mlbar(canvas)).filter(f => f.text.trim().length > 3);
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
  const sorted = [...list].sort((a, b) => (SQUARE.test(a.format) - SQUARE.test(b.format)) || width(b) - width(a));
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
      let frame = liveBand(v);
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
        all = ranked([...seen, ...await codes(full).catch(() => [])]);
        if ($('#code').value === code) offer(all);
        return;
      }
      await new Promise(r => setTimeout(r, 30));
    }
  } catch (e) { if (e !== 'cancelada') { stopScan(); say('No se pudo usar el escáner. Revisa el permiso de cámara.'); } }
}
function flashView(on) { for (const f of [$('#flash'), ...$$('.pflash')]) { f.classList.toggle('on', on); f.setAttribute('aria-pressed', on); } }
async function torch(on) {
  const t = stream?.getVideoTracks()[0]; flashView(false); if (!t || !on) return t?.getCapabilities?.().torch && t.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {});
  try { await t.applyConstraints({ advanced: [{ torch: true }] }); flashView(true); } catch { say('Este móvil no deja encender el flash.'); }
}
function stopScan() { camTurn++; opening = false; $$('video').forEach(v => { v.classList.remove('live'); v.srcObject = null; }); $('#cam').classList.remove('on-air'); stream?.getTracks().forEach(t => t.stop()); stream = null; $('#cam').hidden = true; $$('.pcam').forEach(c => { c.hidden = true; c.classList.remove('on-air'); }); $$('.pg').forEach(g => g.querySelector('.pscan span').textContent = PNAME[g.dataset.k].scan); flashView(false); $('#shooter').hidden = true; $('#plus')?.classList.remove('on'); $('#fscan span').textContent = 'Escanear referencia'; $('#kscan span').textContent = 'Iniciar pick up'; $$('.pg .pscan, #fscan, #kscan').forEach(b => b.hidden = false); }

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
  /* 1.0.1: con la página aislada (la pone así sw.js) cada lector usa 2 núcleos; si el móvil no puede, se vuelve a 1 */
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
function mlkit(canvas) {
  if (typeof Android === 'undefined' || typeof Android.mlkit !== 'function') return Promise.resolve(null);
  return new Promise(done => {
    const id = ++mlId, t = setTimeout(() => { mlWait.delete(id); done(null); }, 8000);
    mlWait.set(id, r => { clearTimeout(t); done(r); });
    try { Android.mlkit(id, canvas.toDataURL('image/jpeg', 0.92).split(',')[1]); } catch { clearTimeout(t); mlWait.delete(id); done(null); }
  });
}
async function readText(canvas, side) {
  const ml = await mlkit(canvas);
  if (ml) { /* ML Kit respondió: se confía en él y no se gasta batería con el segundo lector */
    const chars = l => l.reduce((s, x) => s + x.text.length, 0);
    vertical = chars(ml.filter(x => Math.abs(Math.sin(x.a)) > 0.8)) > chars(ml) * 0.5;
    return ml.filter(x => x.text.trim().length > 1);
  }
  const boxes = await ask(0, { op: 'detect', side }, canvas), parts = getOcr().map(() => []), load = parts.map(() => 0);
  for (const b of [...boxes].sort((a, c) => c.w / c.h - a.w / a.h)) { const n = load.indexOf(Math.min(...load)); parts[n].push(b); load[n] += b.w / b.h; }
  const lines = (await Promise.all(parts.map((p, n) => ask(n, { op: 'read', boxes: p }, canvas)))).flat();
  /* si casi todo el texto está en vertical, la etiqueta está de lado */
  const chars = l => l.reduce((s, x) => s + x.text.length, 0);
  vertical = chars(lines.filter(x => Math.abs(Math.sin(x.a)) > 0.8)) > chars(lines) * 0.5;
  return lines;
}
/* --- zonas de reparto: códigos postales y nombres de calles y lugares --- */
const CPS = '36320 36690 36691 36693 36800 36810 36811 36812 36813 36814 36815 36816 36817 36818';
const NAMES = `Abetos
Abreavella
Acivro
Adella
Adro
Adro De Quintela
Adro De S. Pedro
Agrelo
Aguia
Albagueira
Albarren
Albarronda
Albarroz
Aldeas Infantis
Alexandre Boveda
Alexandre Bóveda
Alfonso R. Castelao
Alfonso Xii
Alto Da Torre
Alto Do Soutoxuste
Alto Do Viso
Alxán
Ameixeira
Amieiro
Amoedo
Andarizas
Anduriña
Animas
Antiga Via Do Tren
Antreleiras
Apeadeiro
Arango
Araucaria
Arcade O Viso
Arcade Piñeiro
Arcade de Riba
Arcipreste
Areeiro
Arribas
Artilleira
Arxal
Arxon
Aserradeiro
Asnelle De Abaixo
Asteleiro
Auga Enterrada
Avispeira
Baixada A Estacion
Baixada A Vieira
Baixada O Peirao
Baixada O Rio
Baladiña
Balado
Balandros
Baliza
Banca
Barcias
Barcias De Soutoxuste
Barlovento
Barracrista
Barranca De Covas
Barras
Barreiro
Barreiros
Barrileira
Barronca Nogueira
Barroncas
Besada
Besado Viso
Bidueiro
Blanco Amor
Boqueiro Do Monte
Bosques
Breavella
Bubela
Buraca
Buscal
Cabadesa
Cabadiña
Cabadiñas
Cabanas
Cabazo
Cabeiro
Cabeiro A Trasmaño
Cabo De Pedra
Cabo Dos Fumeiros
Cacharela
Cacharela De Reboreda
Cachopa
Cadaval
Caiosa
Calella
Calella De D. Basilio
Calima
Cambeiros
Campo Das Redes
Campo De Cedeira
Campo De Futbol
Campo De Quinteiro
Campo De Saramagoso
Campos Abertos
Canabal
Cancelos
Canedo
Canexa
Canos
Canudo Vilavella
Capela
Carambola
Caramboleira
Caramuxo
Carballal
Carballeira
Carballiño
Carballo
Carballo De Reboreda
Cardona
Carosiña
Carqueixa
Carrascal
Carrasqueira
Carreira
Carreira Lagüiña
Carreiras De Cabeiro
Carreiro Da Auga
Carreteira
Carrizas De Abaixo
Cartas
Casal
Casal De Reboreda
Casal Do Monte
Casal Viso
Casas Vellas
Casetas
Castañal
Castañal De Quintela
Castañal De S. Pedro
Castelao
Castelo
Castiñeira
Castiñeira-Amoedo
Castiñeiro
Castiñeiros
Casto Sampedro
Castro
Cavada
Cavadas De Vilar
Cavadiñas
Cañizo
Cedeira
Centro Cultural
Cerdeira
Cerqueiro
Cerrado Monte
Cesantes
Chachiñas
Chan Cova
Chan Da Cova De Vilar
Chan Das Pipas
Chans
Chapela
Chopo
Chousa
Cidadelle
Cimadevila
Cipreses
Cirina
Cocheiros
Cocheras
Cochiño
Cocho
Cocho De Cabeiro
Cocho Do Muiño
Cochos
Cochón
Cociña Aberta
Codeseiras
Colexio
Colexio De Reboreda
Colmeas
Condesa De Torrecedeira
Constitucion 1812
Contixe
Cooperativa
Corisco
Cormoran
Cornido
Correola
Cortes
Coruta
Coruxa
Coruxo
Costa Barreira
Costa Cabeiro
Costa Da Igrexa
Costa Da Peneda
Costa Da Torre
Costa De Pregal
Costa Mouriño
Costal
Costeira
Cotacha
Cotarelo
Cotiño
Cotiño Asnelle De Abaixo
Cotiño De Reboreda
Coto Da Raposa
Coto De Reboreda
Coto Do Coello
Coto Do Gran
Coutada
Coutada Grande
Coutada Nova
Coutadas
Coutade Costeira
Coutadiña
Coutavella
Couto
Cova Serpe
Covelo
Covelos
Coviñas
Crego
Cribeiro
Cristo
Cruceiro
Cruceiro De Ventosela
Cubillon
Cuncheira
Cupiño
Curros
Curtiñas
Cusqueiro
Devesa
Devesa De Quintela
Dia Da Muller Traballadora
Doctor Duran
Doctor Gonzalo Morant
Dorna
Driza
Eduardo Pondal
Eide Andrea
Eide Mouriño
Eidereitiño
Eido Da Neta
Eido Da Vella
Eido De Arriba
Eido De Bras
Eido Do Caroi
Eido Do Ferreiro
Eido Vello
Eidos
Eidos De S. Pedro
Eira Da Lamosa
Eira De Benita
Eira Pedriña
Eirado
Eivello Viso
Emigrante
Encrucillada
Ernestina Otero
Ervedo
Escredo
Esfarrapada
Espiga
Espirito Santo
Espiño
Estacion
Esteiro
Esteiron
Estorniño
Estripeiro
Estrobo
Figueiral
Figueiras De Reboreda
Figueroa
Fisga
Fixon Vilar
Fogueteiro
Folon
Fonderisco
Fondo De Ventosela
Fondo Do Canudo
Fontaíña
Fonte Agra
Fonte Costa
Fonte Coviña
Fonte Da Lama
Fonte Da Lata
Fonte Das Pexegueiras
Fonte De Neira
Fonte De Pousada
Fonte De Ribas
Fonte De Saramagoso
Fonte Do Cocho
Fonte Do Escredo
Fonte Do Mouro
Fonte Do Pazo
Fonte Do Rial
Fonte Do Santo
Fonte Dos Banquiños
Fontes
Fontiña
Fontiñas
Foque
Forestal
Formiga
Forneira
Forno
Frades
Fradesa
Fraga
Fragua
Frances
Francesa
Freixeiros
Freixo
Furna
Gaio
Gaivota
Galana
Galleiro
Gamela
Ganga
Gataladras
Gavian
Gorgollon
Gralla
Granxa De Vilar
Granxas
Grañas
Grila
Grilas
Guisas
Hedra
Horta
Hospital
Igrexa
Igrexa Cabeiro
Igrexa De Reboreda
Igrexa De Ventosela
Igrexa De Vilar
Igrexa Vella
Insua
Isidoro Queimaliños
Jose Fernandez Lopez
Jose Regojo
Lagoa
Lagoa De Millarada
Lagoeiro
Lagos
Lameira
Lameira De Quintela
Lameiriñas
Lameiro
Landin
Landra
Landreira
Lanzos
Laranxeira De Reboreda
Laranxo
Laredo
Laredo Abaixo
Laredo Arriba
Lavanco
Lavandeira
Lavandeira De Reboreda
Lavandeira Do Viso
Laxe
Laxes
Laxes De Reboreda
Leira
Leira Do Muiño
Leira Longa
Leiton
Limoeiro
Lomba
Lombo
Lombo De Ventosela
Longarela
Longra
Lopas
Loural
Loureiro
Loureiro De Reboreda
Loureiros
Louriña
Lousa
Luceiro
Lugar De Vaqueiro
Manolito
Manuel Rodriguez Casal
Marina
Marisma
Marote
Mato Do Lombo
Meixon Frio
Mellora
Mendiño
Merendeiro
Merlo
Milixosa
Millada
Mimosa
Minada
Miraflores
Miramar
Mision
Miña
Miñoteira
Moega
Monte Catuxa
Monte Da Costa
Monte Da Nogueira
Monte De Costeira
Monte De Ervela
Monte Do Cuco
Monte Gracia
Monte Leite
Monterraso
Moreira
Moreira De Soutoxuste
Moscalleira
Moucheiro
Moucho
Mouras
Mouriño
Mouriño De Vilar
Muiño
Muiño Muro
Muiño Porto
Muradas
Muro Novo
Muxeira
Navarros
Nebeda
Negueiride
Nespereira
Nisal
Nogueira
Nogueiral
Novas
Noves
Oliveira
Olmos
Outeiral
Outeiro
Outide
Padre Crespo
Padre Sarmiento
Palangre
Panelo
Panquente
Pantalla
Papuxa
Parada
Pardal
Parque
Parra
Parroco Don Luis
Parrulo
Pasan
Patelo
Patoucha
Patrimonio
Pazo De Soutoxuste
Pazon
Pazos De Borben
Pe Do Pandeiro
Pedreira
Pedriñas
Pedro Floriani
Pedro Morto
Peirao
Peiteados
Pelourenza
Penedo
Penedos
Penisal
Perdiz
Peregrinos
Pereira
Pereiras
Pereiriña
Pereiriñas
Petadarriba
Pexegueiro
Pica Morena
Picho
Picota
Picoto
Picoutos
Pillapiscos
Pinal
Pita Do Monte
Piñeiral
Piñeiro
Piñeiros
Piñon
Pomba
Ponteareas
Pontesampaio
Ponteseca
Porta Levada
Portavella
Portela
Porto Cabeiro
Porto Do Rio
Poste
Pousadoura
Pousiño
Pouso De Abaixo
Pouso De Arriba
Poza Da Lagoa
Poza Do Monico
Poza Do Rego
Pozo
Pozovello
Praia De Cabanas
Praia De Cesantes
Praia De Rande
Prata
Prego De Montaos
Presa
Punta Da Canteira
Punta Do Socorro
Quinta De Vilar
Quintan
Quinteiro
Quintela
Quirincosta
Quiringosta
Quiringosta De Ventosela
Rabadeira De Reboreda
Rabuñade
Raimundo Cal Fernandez
Rains
Real De Angoren
Real De Cesantes
Reboreda
Redondela
Redondela-Peinador
Reveriano Soutullo
Ribadavia
Ribeira
Riofrio
Rosalía de Castro
Salgueiral
San Antonio
San Pedro
San Telmo
San Xoan De Arcal
Santa Mariña
Santiago Apostolo
Santo Paio De Abaixo
Santo Paio De Arriba
Saxamonde
Sendeiro De Mirons
Sobreiro Do Carboeiro
Souto
Souto De Reboreda
Souto De Ventosela
Soutomaior
Soutoxuste
Subida A Estacion
Suso Vaamonde
Telleira
Telmo Bernardez
Torrade
Torre De Calle
Torreiro Do Viso
Torres Agrelo
Trasmañó
Trigueira
Troco
Valchamade
Varredoura
Veiga Da Porta Reboreda
Veiga Dos Eidos
Veiga do Eido
Vella De Quintela
Vello De Reboreda
Ventosela
Vilaflores
Vilar Do Mato
Vilar de Infesta
Xacobeo
Xeneral Rubin
Xestal
Xesteira
Xilgaro
Xirin
Xoan Manuel Pereira
Xosé Solla
Xunqueira
Yañez
Zabaris`;
const myCps = () => (localStorage.getItem('cps') || CPS).match(/\d{5}/g) || [];
/* los que añadas en Ajustes se suman a los de serie */
const ownNames = () => localStorage.getItem('names') || '';
const myNames = () => [...new Set((NAMES + '\n' + ownNames()).split('\n').map(n => n.trim()).filter(n => n.length > 3))];
const bare = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/* corrige solo coincidencias exactas salvo espacios, tildes y eñes ("Caste lao" -> "Castelao") */
const accents = t => (t.match(/[áéíóúüñ]/gi) || []).length;
function fixNames(address) {
  for (const name of myNames().sort((a, b) => b.length - a.length)) {
    const letters = [...bare(name).replace(/[^a-z0-9]/g, '')];
    const loose = letters.map(c => ({ a: '[aá]', e: '[eé]', i: '[ií]', o: '[oó]', u: '[uúü]', n: '[nñ]' })[c] || c).join('[\\s.]*');
    address = address.replace(new RegExp(`(?<!\\p{L})${loose}(?!\\p{L})`, 'giu'), found => accents(found) > accents(name) ? found : name); /* nunca quita una tilde o eñe ya leída */
  }
  return address;
}
/* La dirección se busca por posición: se parte del código postal y se sube por su columna hasta la calle */
const STREET = /(^|[\s:.,])(c\/|cl\.|calle|r[uú]a|av\.|avda\.?|avd\.?|avenida|lugar|lg\.|camino|cami[nñ]o|estrada|carretera|ctra\.?|plaza|praza|pza\.?|paseo|traves[ií]a|barrio|urbanizaci[oó]n|urb\.|pol[ií]gono|ronda|callej[oó]n|baixada|subida)(?=[\s.\/,]|$)/i;
const CPR = /(?<![\d.,+-])(0[1-9]|[1-4]\d|5[0-2])\d{3}(?![\d-])/g;
const TO = /destinatario|entregar|shipto|deliverto|enviara|consignee|receiver|recipient/i;
const FROM = /remitente|shipfrom|^from|sender|expedidor|devoluci|fulfil/i;
const NOISE = /^\s*(tel|tlf|m[oó]vil|phone)\b|@|www\.|\d\s*kg\b|\bkg\b|\d\s*x\s*\d|peso|etiquetad|timestamp|\bref\b|referencia|pedido|order|bultos?|\bpkg\b|fecha|tracking|seguimiento|\bsort\b|paack|imile|\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}|^\s*\d+\s*\/\s*\d+\s*$/i;
const PHONE = /(\+\s?34[\s.-]?)?(?<!\d)[6789]\d{2}([\s.-]?\d{2,3}){2,3}(?!\d)/g;
const ENE = { coruna: 'Coruña', espana: 'España', porrino: 'Porriño', caniza: 'Cañiza', vina: 'Viña', pena: 'Peña', montana: 'Montaña', lameirinas: 'Lameiriñas', fontaina: 'Fontaíña', rodino: 'Rodiño', camino: 'Camiño', camino: 'Camiño', ocana: 'Ocaña' };
const tidy = t => t.replace(PHONE, '').replace(/[|_~{}\[\]<>*=]/g, '').replace(/\s+/g, ' ').replace(/^[\s,;:.\/-]+|[\s,;:\/-]+$/g, '');
const squash = t => t.replace(/[\s:.]/g, '');
const junk = t => NOISE.test(t) || /\d{7,}/.test(t.replace(PHONE, '')) || /[A-Z]{2,}-?\d{5,}/.test(t);
const hasNumber = t => /(?<!\d)\d{1,4}[º°ª]?[A-Z]?(?!\d)|\bs\/n\b/i.test(t.replace(PHONE, ''));

/* une los trozos que están en la misma fila */
const CPTOWN = { 36690: 'Soutomaior', 36691: 'Soutomaior', 36320: 'Vilaboa' };
const TOWNS = ['Redondela', 'Soutomaior', 'Pontevedra', 'Vilaboa', 'Cangas', 'Moaña', 'Vigo', 'Marín', 'Mos', 'Porriño', 'Arcade', 'Ponte Caldelas', 'Cotobade', 'Cuntis', 'Caldas de Reis'];
const CPFIX = { O: '0', Q: '0', D: '0', U: '0', H: '8', B: '8', S: '5', I: '1', l: '1', Z: '2' };
const cleanRow = t => t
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
const NOTNAME = /paack|imile|amazon|sephora|aliexpress|cainiao|logistic|shipping|(?<!\p{L})(zara|temu|sort|spain|espa[nñ]a|pontevedra|redondela|soutomaior|arcade|ship|to|from|destinatario|entregar|remitente|fulfill?ment|center|express|standard|bajo|piso|puerta|portal|peso|fecha)(?!\p{L})/iu;
const HEAD = /^.*?(ship\s*to|destinatario|entregar\s*a|deliver\s*to|enviar\s*a|consignee|recipient)\s*[:.]?\s*/i;
const looksName = t => /^[\p{L}'’.\- ]{3,45}$/u.test(t) && /[aeiouáéíóú]/i.test(t) && !NOTNAME.test(t) && !STREET.test(t) && !NOISE.test(t);
const PARTICLE = /^(de|del|da|das|do|dos|la|las|los|y|e|i|san|van|von)$/i;
const ACC = 'Fernández González Pérez Martínez López Rodríguez Sánchez Gómez Díaz Álvarez Jiménez Hernández Muñoz Ramírez Vázquez Méndez Núñez Suárez Giménez Domínguez Márquez Ibáñez Gutiérrez Benítez Román Sáez Peña Rodiño Pérez Ángel Ángeles María José Raúl Álvaro Sofía Lucía Andrés Adrián Julián Inés Mónica Rubén Germán Sebastián Tomás Jesús Nicolás Joaquín Víctor Héctor Óscar Verónica Cristián Ramón Simón Marín Martín Fontán Cabaleiro Iglesias Outeiro García Menéndez Meléndez Peláez Velázquez Páez Antúnez Muñiz Bóveda Cañas Cerdán Galán Beltrán Íñiguez Bermúdez Valcárcel'.split(' ');
const SURN = 'Rodrigues Varajao Teodosio Prado Rey Castro Vidal Otero Lage Lorenzo Iglesias Alonso Garrido Pazos Soto Costa Varela Rial Bouzas Pereira Couto Cordeiro Santos Silva Ferreira Abalde Alfonso Ramos Gil Garcia Torres Romero Navarro Ruiz Moreno Alvarez Blanco Vilas Mariño Barros Campos Carballo Comesaña Docampo Estévez Fraga Lamas Louro Mosquera Nogueira Pena Piñeiro Pousa Rama Rey Seoane Troncoso Vilar'.split(' ');
const norm = t => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const ACCENTED = new Map(ACC.map(w => [norm(w), w]));
const SURNAMES = [...new Set([...SURN, ...ACC])].map(w => [norm(w), w]);
const near = (a, b) => { /* distancia de edición <= 1 */
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const x = a.slice(i + 1), y = b.slice(i + 1);
  return a.length === b.length ? x === y : a.length > b.length ? x === b.slice(i) : a.slice(i) === y;
};
const FIRST = 'Mercedes Carlos Raquel Ledicia Manuel María José Antonio Francisco Javier David Daniel Laura Marta Carmen Lucía Paula Sandra Cristina Elena Isabel Pilar Teresa Beatriz Alberto Alejandro Andrés Ángel Antía Brais Iria Uxía Xoán Xosé Miguel Pablo Pedro Rubén Sergio Víctor Marcos Jorge Álvaro Adrián Alicia Patricia Silvia Rocío Nuria Montserrat Dolores Josefa Manuela Concepción Esperanza Susana Verónica Natalia Yolanda Inés Claudia Lorena Noelia Tamara Vanesa Mónica Raúl Óscar Iván Diego Mario Jesús Roberto Fernando Ricardo Rafael Enrique Joaquín Santiago Gonzalo Ramón Emilio Eduardo Ángeles Amparo Sonia Celia Estefanía Lidia Irene Rebeca Marina Nerea Aitana Gloria Margarita Soledad Milagros Begoña Remedios Consuelo Encarnación Fátima Leticia Miriam Rodrigo Adolfo Agustín Alfonso Alfredo Alonso Amadeo Ambrosio Anselmo Aurelio Baltasar Benjamín Bernardo Bruno Camilo Cándido Cayetano César Cipriano Clemente Cristian Cristóbal Damián Darío Delfín Demetrio Domingo Edgar Edmundo Efraín Elías Eloy Emanuel Ernesto Esteban Eugenio Evaristo Ezequiel Fabián Federico Felipe Félix Fermín Fidel Florencio Froilán Gabriel Gerardo Germán Gregorio Guillermo Gustavo Héctor Hilario Hipólito Honorio Horacio Hugo Ignacio Ildefonso Isaac Isidro Ismael Jacinto Jaime Jairo Jerónimo Joan Joel Jonatan Jordi Josué Juan Julián Julio Lázaro Leandro Leonardo León Lisandro Lorenzo Luciano Lucas Luis Marcelo Marco Martín Mateo Matías Mauricio Máximo Maximino Melchor Mohamed Moisés Nacho Nicolás Noé Norberto Octavio Olegario Omar Orlando Osvaldo Oswaldo Pascual Patricio Paulino Plácido Rafa Raimundo Reinaldo Remigio Renato Ricard Rigoberto Rogelio Román Salvador Samuel Saúl Sebastián Segundo Severino Silvestre Simón Tadeo Telmo Teodoro Tomás Toño Tristán Ulises Urbano Valentín Vicente Virgilio Xabier Xaime Xacobe Xurxo Xesús Xavier Yago Yeray Zacarías Alex Aleix Aitor Alan Aarón Abel Abraham Adán Aníbal Arturo Axel Bartolomé Benito Blas Borja Bosco Carles Cosme Dionisio Eder Edu Eladio Elisardo Eliseo Emiliano Enzo Eusebio Fausto Faustino Genaro Gumersindo Iker Iñaki Iñigo Isaías Jon Kevin Leo Lino Lluís Manu Marc Marino Marcelino Mikel Nelson Néstor Nuno Oier Oliver Oriol Pau Paco Pepe Pol Quique Ramiro Roque Rufino Santos Sixto Tiago Toni Vasco Walter Wilson Xoel Xián Xerardo Xulio Anxo Aldán Breixo Cibrán Denís Duarte Hadrián Lois Martiño Roi Rodolfo Rosendo Uxío Xaquín Ahmed Ali Youssef Rachid Karim Hamid Ibrahim Mustafa João Paulo Rui Luca Andrei Alexandru Marius Florin Mihai Bogdan Lucian Albano Alexis Amancio Amaro Andoni Aser Atilano Avelino Bautista Bernabé Casimiro Celso Cirilo Crisanto Dámaso Eleuterio Epifanio Eutimio Eulogio Feliciano Fulgencio Gaspar Gervasio Graciano Hermenegildo Higinio Ireneo Isidoro Jenaro Lamberto Ladislao Liborio Macario Macías Nazario Nemesio Olimpio Onofre Pancracio Pelayo Perfecto Porfirio Primitivo Prudencio Querubín Robustiano Rómulo Rosario Rufo Servando Sinforiano Tiburcio Timoteo Tirso Toribio Venancio Vidal Zenón Adela Adelaida Adoración África Agustina Aida Ainhoa Alba Alejandra Alexandra Alma Almudena Amalia Amelia Ana Anabel Andrea Ángela Angelina Anna Antonia Araceli Aránzazu Ariadna Asunción Aurora Azucena Bárbara Belén Berta Blanca Brenda Brígida Candela Carla Carlota Carolina Catalina Cecilia Celestina Chus Clara Clotilde Concha Constanza Cora Dafne Daniela Débora Delia Diana Dolors Dora Edith Elisa Elisabet Elvira Emma Eugenia Eva Ester Estela Fabiola Felisa Fernanda Filomena Flora Francisca Frida Gabriela Gema Genoveva Georgina Gisela Graciela Guadalupe Helena Herminia Hortensia Ida Inma Inmaculada Ione Irma Isabella Jessica Jimena Joana Josefina Juana Judith Julia Juliana Karen Karina Katia Lara Lourdes Lola Luisa Luna Luz Macarena Magdalena Maite Manoli Mar Marga Maribel Marisa Marisol Marlene Martina Matilde Maruja Mayte Melania Mercè Mireia Mireya Naiara Nancy Natividad Noa Nieves Nora Norma Olalla Olga Olivia Oriana Paloma Penélope Petra Pura Purificación Rita Rosa Rosalía Rosana Roxana Sabela Sabrina Sara Saray Selena Sheila Sofía Sol Soraya Tania Tatiana Tere Trinidad Valeria Vanessa Vega Virginia Vera Vicenta Victoria Violeta Vivian Wendy Ximena Yaiza Yasmina Yurena Zaida Zoe Xiana Xiomara Xenia Xoana Anxela Dores Estrela Icía Lúa Maruxa Carme Montse Pili Puri Conchi Charo Chelo Loli Merche Nati Paqui Rosi Tati Yoli Marian Lucrecia Leire Maialen Nahia Idoia Miren Amaia Garazi Edurne Jenifer Jennifer Yoana Amina Ioana Mihaela Oana Abigail Alondra Anais Alejandrina Anunciación Aurelia Baltasara Bernarda Bibiana Camila Cándida Casilda Cayetana Clementina Dalia Damiana Elia Eloísa Emilia Engracia Esmeralda Etelvina Eulalia Fabiana Flavia Florentina Gertrudis Gracia Heidi Honorina Hilda Imelda Iratxe Isolina Jacinta Jazmín Jordana Laia Lilian Liliana Lina Lorenza Lucila Maica Malena Marcela Marcelina Margot Mariana Marilú Mauricia Mina Nélida Nicolasa Nilda Noemí Octavia Ofelia Palmira Paola Pascuala Patrocinio Paulina Perla Piedad Priscila Rafaela Raimunda Regina Reyes Rufina Salomé Salud Samanta Silvana Socorro Sonsoles Telma Tomasa Ursula Valentina Valle Vilma Wilma Yanira Zulema'.split(' ').map(w => [norm(w), w]);
function fixName(t) {
  const first = t.split(' ')[0], fk = norm(first);
  const known = ACCENTED.has(fk) || FIRST.some(([n]) => n === fk) || SURNAMES.some(([n]) => n === fk);
  if (fk.length >= 5 && !known) {
    const c = FIRST.map(([n, w]) => [alike(fk, n), w]).sort((a, b) => b[0] - a[0])[0];
    if (c && c[0] >= 0.74) t = c[1] + t.slice(first.length);
  } else if (fk.length === 4 && !known) { /* nombre corto con una letra perdida (Ulio → Julio): se elige entre los candidatos de la lista */
    const c = FIRST.filter(([n]) => n.length === 5 && [...n].some((_, i) => n.slice(0, i) + n.slice(i + 1) === fk));
    if (c.length) t = c[0][1] + t.slice(first.length); /* si hay varios (Julio/Xulio) gana el que va antes en la lista */
  }
  return t.split(' ').map(w => {
    const k = norm(w); if (k.length < 3 || PARTICLE.test(k)) return w;
    if (ACCENTED.has(k)) return ACCENTED.get(k);
    if (SURNAMES.some(([n]) => n === k)) return w;
    if (k.length >= 5) { const c = SURNAMES.filter(([n]) => near(k, n)); if (c.length === 1) return c[0][1]; }
    return w;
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
    else words.push(x);
  }
  /* "MANUEL MARTINEZ" o "maria" se escriben como un nombre */
  const flat = words.join(' ').replace(/\b\p{Lu}{3,}\b/gu, w => PARTICLE.test(w.toLowerCase()) ? w.toLowerCase() : w[0] + w.slice(1).toLowerCase()), mixed = /\p{Ll}/u.test(flat) && /\p{Lu}/u.test(flat);
  return fixName(mixed ? flat : words.map((x, i) => { const low = x.toLowerCase(); return i && PARTICLE.test(low) ? low : low.replace(/(^|[-'’])\p{L}/gu, m => m.toUpperCase()); }).join(' '));
}
const asName = r => { const t = cleanName(r.text); return looksName(t) ? { t, conf: r.conf ?? 0.9 } : null; };
function findName(block, at, header, headerRow) {
  const none = { t: '', conf: 0 };
  const inline = header === 'to' && headerRow ? cleanName(headerRow.text.replace(HEAD, '')) : '';
  if (inline && looksName(inline)) return { t: inline, conf: headerRow.conf ?? 0.9 };
  const rest = block.slice(at + 1);
  if (header === 'to') return rest.map(asName).reverse().find(Boolean) || none;
  const found = []; let below = block[at], skipped = 0;
  for (const r of rest) {
    if (below && below.y - (r.y + r.h) > Math.max(r.h, below.h) * 3) break;
    const n = asName(r); below = r;
    if (n) found.unshift(n); else if (found.length || ++skipped > 2) break;
    if (found.length === 2) break;
  }
  return found.length ? { t: found.map(f => f.t).join(' '), conf: Math.min(...found.map(f => f.conf)) } : none;
}
/* clientes que ya has guardado: corrigen la lectura y, por dirección, sugieren el nombre */
const key1 = t => bare(t || '').replace(/[^a-z0-9]/g, '');
const addrKey = t => { const k = key1((t || '').replace(/\b36\d{3}\b.*$/, '')); return k.length >= 6 ? k + ((t || '').match(/\b\d{5}\b/) || [''])[0] : ''; };
function alike(a, b) {
  if (!a || !b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let k = 1; k <= b.length; k++) cur[k] = Math.min(prev[k] + 1, cur[k - 1] + 1, prev[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}
function known(name, address) {
  const n = key1(name), ad = addrKey(address), cp = (address.match(/\b\d{5}\b/) || [])[0];
  let best = '', score = 0; const here = [];
  for (const r of [...records].sort((a, b) => (b.edited || b.at) - (a.edited || a.at))) {
    if (!r.addressee) continue;
    const same = ad && addrKey(r.address) === ad;
    if (same && !here.includes(r.addressee)) here.push(r.addressee);
    if (!n || !(same || (cp && (r.address || '').includes(cp)))) continue;
    const m = key1(r.addressee); if (Math.abs(m.length - n.length) > n.length * 0.4) continue;
    const s = alike(n, m);
    if (s > score && s >= (same ? 0.7 : 0.9)) { score = s; best = r.addressee; }
  }
  return { best, here: here.slice(0, 3) };
}
/* toques rápidos para cambiar el nombre si no es el bueno */
function suggest(list) {
  const seen = new Set([key1($('#addressee').value)]);
  $('#names2').replaceChildren(...list.filter(t => t && !seen.has(key1(t)) && seen.add(key1(t))).slice(0, 4).map(t => {
    const b = document.createElement('button'); b.textContent = t; b.type = 'button';
    b.onclick = () => { const old = $('#addressee').value; $('#addressee').value = t; if (old) b.textContent = old, t = old; else b.remove(); };
    return b;
  }));
}
function candidates(lines) {
  const rows = toRows(lines), out = [];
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
    const side = !tidy(text.replace(cp, '')).replace(/\b(ES|ESP|Spain)\b/gi, '').trim() &&
      rows.find(r => r !== row && r.x > row.x + row.w - 4 && Math.abs((r.y + r.h / 2) - (row.y + row.h / 2)) < Math.max(r.h, row.h) * 1.1 && !junk(r.text) && /\p{L}{4}/u.test(r.text));
    /* dónde empieza el bloque: en un título de destinatario o remitente */
    let header = '', stop = above.length, headerRow = null;
    for (let i = 0; i < above.length; i++) {
      const s = squash(above[i].text);
      if (TO.test(s) || FROM.test(s)) { header = TO.test(s) ? 'to' : 'from'; stop = i; headerRow = above[i]; break; }
    }
    if (FROM.test(squash(text))) header = 'from';
    const block = above.slice(0, stop).filter(r => r !== side && !junk(r.text) && ![...tidy(r.text).matchAll(CPR)].length && tidy(r.text).length > 1);
    /* la localidad puede ir en la línea de encima del código postal */
    let townAbove = side ? tidy(side.text).replace(/^[^\p{L}]*\p{L}{0,2}\s+(?=\p{L}{4})/u, '') : '';
    if (!townAbove && !tidy(text.slice(m.index + 5)).replace(/\b(ES|ESP|Spain|Espa[nñ]a)\b/gi, '').trim() && !tidy(text.slice(0, m.index))) {
      const r0 = block[0];
      if (r0 && !hasNumber(r0.text) && !STREET.test(r0.text) && tidy(r0.text).split(' ').length <= 4 && tidy(r0.text).split(' ').some(w => w.length >= 6 && TOWNS.some(n => alike(norm(w), norm(n)) >= 0.75))) { townAbove = tidy(r0.text); block.shift(); }
    }
    /* la calle: la primera línea hacia arriba con palabra de vía o, si no, con número de portal */
    let at = block.findIndex((r, i) => i < 5 && STREET.test(r.text));
    const keyword = at >= 0;
    if (at < 0) at = block.findIndex((r, i) => i < 5 && hasNumber(r.text));
    const before = tidy(text.slice(0, m.index)), after = tidy(text.slice(m.index + 5));
    let street = [];
    const inline = before.match(STREET);
    if (inline) street = [before.slice(inline.index + inline[1].length)];
    else if (at >= 0) {
      /* "1, 1º" suelto: el nombre del lugar está en la línea de encima */
      if ((block[at].text.match(/\p{L}/gu) || []).length < 3 && block[at + 1]) at++;
      street = block.slice(0, at + 1).reverse().map(r => tidy(r.text));
    } else if (header === 'to' && block.length > 1) street = block.slice(0, -1).reverse().map(r => tidy(r.text));

    /* tira de la etiqueta Paack: "Nombre Apellidos   36691   1/1" en una sola línea */
    const stripName = (() => {
      const left = rows.find(r => r !== row && r.x + r.w <= row.x + 4 && Math.abs((r.y + r.h / 2) - (row.y + row.h / 2)) < Math.max(r.h, row.h) * 1.1 && !junk(r.text));
      const src = before || left?.text || '';
      if (header || inline || !src || townAbove) return '';
      const n = cleanName(src);
      return looksName(n) && n.split(' ').length >= 2 && !tidy(after.replace(/\b1\s*\/\s*\d+\b/g, '')).replace(/\b(ES|ESP|Spain)\b/gi, '') ? n : '';
    })();
    let town = (townAbove || after).replace(/\b(ES|ESP|Spain|Espa[nñ]a|Espano)\b/gi, '');
    town = tidy(town);
    if (!town && !inline && !stripName && before && /\p{L}{3}/u.test(before)) town = before.replace(/\s+pontevedra$/i, '');
    if (!town) {
      const next = rows.filter(r => r !== row && r.y > row.y && r.y - (row.y + row.h) < row.h * 1.5 && sameColumn(r, row))[0];
      if (next && !junk(next.text) && !hasNumber(next.text)) town = tidy(tidy(next.text).replace(/\b(ES|ESP|Spain|Espa[nñ]a|Espano)\b/gi, ''));
    }
    town = town.replace(/\s*\([^)]*\)/g, '').replace(/\s+pontevedra$/i, '').replace(/\s+E\s?S$/i, '').replace(/^[A-Z0]\s+(?=\p{L}{3})/u, 'O ').trim();
    if (town && !(/\p{Ll}/u.test(town) && /\p{Lu}/u.test(town))) town = town.toLowerCase().replace(/(^|\s)\p{L}/gu, c => c.toUpperCase()).replace(/\s(De|Del|Do|Da|Das|Dos|La)(?=\s)/g, c => c.toLowerCase());
    { const k = norm(town); const hit = TOWNS.find(n => near(k, norm(n)) && k.length >= 6); if (hit) town = hit; }
    if (/\s/.test(town)) { const w = town.split(' ').find(x => x.length >= 6 && TOWNS.some(n => alike(norm(x), norm(n)) >= 0.75)); if (w) town = TOWNS.find(n => alike(norm(w), norm(n)) >= 0.75); }
    if (/^pontevedr|^ponteuedr/i.test(town)) town = 'Pontevedra';
    let first = (street[0] || '').replace(/^.*?\b(direcci[oó]n|address|domicilio)\s*:\s*/i, '').replace(/^c[\/¢cet]{1,2}\.?\s+(?=\p{L})/iu, '');
    first = first.replace(/\bmar\s*2[0o]\b/i, 'Marzo').replace(/^c?amino\b/i, 'Camino').replace(/^u[ae]\s+(?=\d)/i, 'Rúa ');
    const k = first.match(STREET); if (k) first = first.slice(k.index + k[1].length);
    if (street.length) street[0] = first;
    /* una "calle" sin ninguna palabra, o una localidad sin letras, es una mala lectura */
    { const j = street.join(' '); if (!(/\p{L}{4}/u.test(j) || (/\p{L}{3}/u.test(j) && /\d/.test(j)))) street = []; }
    if (!/\p{L}{3}/u.test(town)) town = '';
    /* primero tus zonas; el resto se lee igual que antes */
    const region = mine || /^36/.test(cp) ? 20 : /^(15|27|32)/.test(cp) ? 8 : 0;
    const score = region + (street.length ? 6 : 0) + (keyword || inline ? 3 : 0) + (town ? 4 : 0) + (header === 'to' ? 15 : header === 'from' ? -40 : 0);
    let who = header === 'from' || (!header && at < 0) ? { t: '', conf: 0 } : /* sin calle ni título, la línea de encima es la calle, no el nombre */ findName(block, at, header, headerRow);
    if (stripName && !who.t) who = { t: stripName, conf: row.conf ?? 0.9 };
    if (!town) town = CPTOWN[cp] || (/^368(0|1)/.test(cp) ? 'Redondela' : '');
    const others = block.slice(Math.max(0, at)).map(asName).filter(Boolean).map(n => n.t);
    out.push({ score: score + (mine ? 5 : 0), mine, name: who.t, conf: who.conf, others, street: street.length > 0, address: [...street, `${cp} ${town}`.trim()].filter(Boolean).join(', ') });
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
  return { mine: best.mine, score: best.score, name: best.name, conf: best.conf, others: best.others, address: low(fix(best.address.replace(/(\d)\. (?=\d+[º°])/g, '$1, ').replace(/\bRua\b/g, 'Rúa').replace(/(^|, |Lugar |R[uú]a )0 (?=[A-ZÀ-Ý])/g, '$1O ')
    .replace(/(?<![\p{L}])(coruna|espana|porrino|caniza|vina|pena|montana|lameirinas|fontaina|cami[nk]?o|ocana)(?![\p{L}])/giu, w => ENE[w.toLowerCase().replace(/^cami.*o$/, 'camino')] || w))) };
}
function rotate(c, quarters) {
  const r = document.createElement('canvas'); r.width = c.height; r.height = c.width;
  const g = r.getContext('2d'); g.translate(r.width / 2, r.height / 2); g.rotate(quarters * Math.PI / 2); g.drawImage(c, -c.width / 2, -c.height / 2);
  return r;
}
/* 1.0.1: mira la foto entera en pequeño para saber si la etiqueta está de lado y hacia qué lado (0, 1 o 3 cuartos) */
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
    const read = async (c, side) => {
      const lines = await readText(c, side);
      for (const l of lines) for (const d of l.text.replace(/\s/g, '').match(/\d{10,}/g) || []) printed.add(d);
      const r = bestAddress(lines);
      /* un "nombre" que es parte de la calle no es un nombre */
      return r.name && r.address && norm(r.address).includes(norm(r.name)) ? { ...r, name: '', conf: 0 } : r;
    };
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
    /* la franja casi nunca dice si la etiqueta está de lado: se mira la foto entera */
    if (!vertical && raw && !sure(best)) { turn = await sideOf(await raw); if (turn) best = { score: 0, name: '', conf: 0, address: '', others: [] }; }
    const sideways = !!turn, good = () => best.score >= 30 && best.name && best.conf >= 0.85;
    const skip = () => job !== mine && !mine.saved;
    let rawDone = false;
    if (sideways) {
      /* etiqueta girada: la franja corta las líneas, así que se usa la foto entera */
      if (raw) canvas = await raw; else if (photo) canvas = await photo;
      best = await read(rotate(canvas, turn));
      if (!good() && !skip()) merge(await read(rotate(canvas, 4 - turn)));
      if (!good() && !skip()) merge(await read(canvas));
    } else if (!sure(best) && !skip()) {
      if (job === mine) fill(best.address, best.name); /* lo que ya se sabe, a la vista */
      if (photo) canvas = await photo;
      merge(await read(canvas));
      if (raw && !skip()) { rawDone = true; if (job === mine) say('Buscando en toda la etiqueta…'); merge(await read(await raw), 10); }
      for (const turn of [1, 3]) {
        if (good() || skip()) break; /* girar solo si no se ha leído ni la dirección */
        merge(await read(rotate(canvas, turn)));
      }
    }
    /* la foto entera confirma nombre y números (en la franja un 1 se lee como 7) */
    if (raw && !rawDone && !sideways && !skip()) { if (job === mine) say('Confirmando datos…'); merge(await read(await raw), 10); }
    for (const b of $$('#codes button')) { /* el código cuyo número coincide con el impreso */
      const t = b.textContent.replace(/^[^:]+:\s*/, '');
      if (printed.has(t) && $('#code').value !== t && !printed.has($('#code').value) && job === mine) { $('#code').value = t; mine.code = t; pickCode(t); }
    }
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

/* --- foto a la galería: un disparo y vuelve a la app --- */
async function openShooter() {
  stopScan();
  try {
    $('#shooter').hidden = false; $('#pshot').disabled = true; $('#pflash').hidden = true; say('');
    const s = stream = await getCamera();
    s.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    const v = $('#pvideo'); v.srcObject = s; await v.play();
    $('#pshot').disabled = false; $('#pflash').classList.remove('on'); $('#pflash').hidden = !s.getVideoTracks()[0].getCapabilities?.().torch;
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
    stamp(c, d);
    const who = ($('#quick').hidden ? $('#code').value.trim() || $('#addressee').value.trim() : $('#fname').value.trim()).replace(/[^\p{L}\d]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40);
    const name = ['Respaldo', who, `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`].filter(Boolean).join('_') + '.jpg';
    stopScan(); navigator.vibrate?.(80); say('Preparando foto…');
    Android.savePhoto(name, c.toDataURL('image/jpeg', 0.9).split(',')[1]);
  } catch (e) { stopScan(); window.photoSaved(false, String(e)); }
}
/* marca de agua abajo a la derecha: «Respaldo» y debajo la fecha y la hora de la foto */
/* logo de la app para la marca de agua: se carga una vez y se tiñe del rojo de la app (fondo transparente) */
const stampLogo = new Image(); stampLogo.src = 'logo.png';
let stampTint = null;
function tintedLogo(h) {
  if (!stampLogo.complete || !stampLogo.naturalWidth) return null;
  const w = Math.round(h * stampLogo.naturalWidth / stampLogo.naturalHeight);
  if (stampTint && stampTint.height === h) return stampTint;
  const o = document.createElement('canvas'); o.width = w; o.height = h;
  const g = o.getContext('2d'); g.drawImage(stampLogo, 0, 0, w, h);
  g.globalCompositeOperation = 'source-in'; g.fillStyle = '#e90202'; g.fillRect(0, 0, w, h);
  return stampTint = o;
}
function stamp(c, d) {
  const x = c.getContext('2d'), two = n => String(n).padStart(2, '0');
  const lines = ['Respaldo App ©', `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`];
  const fs = Math.max(16, Math.round(Math.min(c.width, c.height) * 0.04)), pad = Math.round(fs * 0.5), gap = Math.round(fs * 0.25);
  x.save();
  x.font = `700 ${fs}px system-ui, sans-serif`; x.textAlign = 'right'; x.textBaseline = 'bottom';
  /* el logo va justo a la izquierda de la R de «Respaldo», a la altura del texto */
  const logo = tintedLogo(Math.round(fs * 1.3)), lw = logo ? logo.width + gap * 1.5 : 0;
  const w0 = x.measureText(lines[0]).width;
  const w = Math.max(w0 + lw, x.measureText(lines[1]).width), h = fs * 2 + gap;
  const right = c.width - pad * 2, bottom = c.height - pad * 2;
  x.fillStyle = 'rgba(0,0,0,0.45)';
  x.beginPath(); x.roundRect ? x.roundRect(right - w - pad, bottom - h - pad, w + pad * 2, h + pad * 2, pad) : x.rect(right - w - pad, bottom - h - pad, w + pad * 2, h + pad * 2); x.fill();
  x.fillStyle = '#fff';
  x.fillText(lines[0], right, bottom - fs - gap);
  x.fillText(lines[1], right, bottom);
  if (logo) x.drawImage(logo, Math.round(right - w0 - lw), Math.round(bottom - fs - gap - fs * 0.98 - (logo.height - fs) / 2));
  x.restore();
}
window.photoSaved = (ok, why) => say(ok ? 'Foto guardada ✓' : `La foto NO se ha guardado (${why || 'error desconocido'}).`);

/* --- copias --- */
/* el resultado del último intento queda escrito en Ajustes */
function note(t) { localStorage.setItem('copyState', `${fmt(Date.now())} · ${t}`); $('#copyState').textContent = localStorage.getItem('copyState'); }
async function download() {
  if (!records.length) return say('Todavía no hay entregas que copiar.');
  try {
    const d = new Date(), two = n => String(n).padStart(2, '0');
    Android.saveDownload(`respaldo-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.json`, await copyJson());
  } catch (e) { window.downloaded(false, String(e)); }
}
window.downloaded = (ok, why) => {
  if (ok) localStorage.setItem('backup', Date.now());
  const t = ok ? 'Copia guardada ✓' : `La copia NO se ha guardado (${why || 'error desconocido'}).`;
  note(t); render(); alerts(); say(t);
};
async function exportCopy() {
  try { Android.save(`respaldo-${new Date().toISOString().slice(0, 10)}.json`, await copyJson()); }
  catch (e) { say(`La copia NO se ha guardado (${e}).`); }
}
window.saved = (ok, why) => {
  if (ok) localStorage.setItem('backup', Date.now());
  const t = ok ? 'Copia guardada ✓' : `La copia NO se ha guardado (${why || 'error desconocido'}).`;
  note(t); render(); alerts(); say(t);
};
async function importCopy(f) {
  try {
    const j = JSON.parse(await f.text());
    if (j.v === 2) return say('Esta copia es de la app de Android y no se puede abrir en iPhone.');
    let list; const salt = unb64(j.salt);
    try { const p = await savedPass(); if (!p) throw 0; list = await unseal(j.box, await derive(p, salt)); }
    catch { const pass = prompt('Contraseña de la copia'); if (!pass) return; list = await unseal(j.box, await derive(pass, salt)); }
    const have = new Set(records.map(r => r.id)), limit = Date.now() - getDays() * 864e5; let n = 0;
    const old = list.filter(r => r.at < limit).length;
    const add = list.filter(r => !have.has(r.id) && r.at >= limit), rows = [];
    for (let i = 0; i < add.length; i += 200)
      rows.push(...await Promise.all(add.slice(i, i + 200).map(async r => { const { id, ...rec } = r; return { id, ...await seal(rec) }; })));
    if (rows.length) await tx('rec', 'readwrite', s => { for (const x of rows) s.put(x); });
    records.push(...add); n = add.length;
    changed(); render(); alerts(); say(`Restauradas ${n} entregas.` + (old ? ` ${old} se han omitido por ser más antiguas que el límite de días (Ajustes).` : ''));
  } catch { say('No se pudo leer la copia (¿contraseña correcta? ¿es de esta app?).'); }
}

/* --- eventos --- */
function pick(attr, val) { $$(`[data-${attr}]`).forEach(b => b.classList.toggle('on', b.dataset[attr] === val)); }
function setWho(v) { who = v; pick('who', v); $('#name').hidden = v === 'Titular'; }
function setFree(v) { freeId = v; $('#other').classList.toggle('on', v); $('#dni').inputMode = v ? 'text' : 'numeric'; $('#dni').placeholder = v ? 'Documento' : 'DNI / NIE'; }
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
let indRaf = 0, indExtra = 0;
document.addEventListener('touchmove', e => {
  if (!sw) return;
  const t = e.touches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y;
  if (Math.abs(dx) < 12 || Math.abs(dy) > Math.abs(dx)) return;
  if (!sw.left) { const bs = $$('nav [data-tab]'); sw.left = bs.map(b => b.offsetLeft); sw.i = bs.findIndex(b => b.classList.contains('on')); }
  const i = sw.i, j = i + (dx < 0 ? 1 : -1);
  if (j < 0 || j >= sw.left.length) return;
  indExtra = (sw.left[j] - sw.left[i]) * Math.min(1, Math.abs(dx) / (innerWidth * 0.45));
  if (!indRaf) indRaf = requestAnimationFrame(() => { indRaf = 0; ind.style.transition = 'none'; moveInd(indExtra); });
}, { passive: true });
['touchend', 'touchcancel'].forEach(n => document.addEventListener(n, () => { if (indRaf) { cancelAnimationFrame(indRaf); indRaf = 0; } ind.style.transition = ''; moveInd(); }, { passive: true }));
$$('[data-tab]').forEach(b => b.onclick = () => { stopScan(); say(''); pick('tab', b.dataset.tab); moveInd(); TABS.forEach(i => $('#' + i).hidden = i !== b.dataset.tab); render(); if (b.dataset.tab === 'all') gate(); });
addEventListener('resize', () => document.body.classList.toggle('kb', innerHeight < screen.height * 0.6));
$$('[data-co]').forEach(b => b.onclick = () => { company = b.dataset.co; pick('co', company); });
const fpreview = () => { const c = checkId($('#fdni').value.toUpperCase().replace(/[\s.-]/g, '')); $('#fletter').textContent = c ? (c.ok ? c.full : 'La letra no cuadra') : ''; };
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
$('#cps').value = myCps().join(' '); $('#names').value = ownNames();
$('#cps').onchange = e => { localStorage.setItem('cps', e.target.value); e.target.value = myCps().join(' '); say('Códigos postales guardados.'); };
$('#names').onchange = e => { localStorage.setItem('names', e.target.value); say('Lista de calles guardada.'); };
$('#lang').value = LANG; $('#lang').onchange = e => { localStorage.setItem('lang', e.target.value); location.reload(); };
/* --- cambiar de pestaña deslizando (opción en Ajustes; por defecto, solo tocando) --- */
$('#nav').value = localStorage.getItem('nav') === 'swipe' ? 'swipe' : 'manual';
let navSwipe = localStorage.getItem('nav') === 'swipe';
$('#nav').onchange = e => { localStorage.setItem('nav', e.target.value); navSwipe = e.target.value === 'swipe'; };
let sw = null;
const scrollsSideways = el => { for (; el && el !== document.body; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true; return false; };
document.addEventListener('touchstart', e => {
  const t = e.touches[0];
  sw = e.touches.length === 1 && navSwipe && !e.target.closest('input,textarea,select,video,.pcam,#cam,#shooter,#editor,[data-noswipe]') && !scrollsSideways(e.target)
    ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
}, { passive: true });
document.addEventListener('touchend', e => {
  if (!sw || stream || !$('#editor').hidden) return;
  const t = e.changedTouches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y; const quick = Date.now() - sw.at < 700; sw = null;
  if (!quick || Math.abs(dx) < 80 || Math.abs(dy) > Math.abs(dx) * 0.5) return;
  const i = TABS.findIndex(id => !$('#' + id).hidden), j = i + (dx < 0 ? 1 : -1);
  if (i >= 0 && j >= 0 && j < TABS.length) { navigator.vibrate?.(15); $(`[data-tab="${TABS[j]}"]`).click(); window.scrollTo(0, 0); }
}, { passive: true });
setTheme(localStorage.getItem('theme') || 'dark'); $('#theme').onchange = e => setTheme(e.target.value); $('#shot').onclick = shot; let typing = 0; $('#q').oninput = () => { clearTimeout(typing); typing = setTimeout(render, 150); };
$('#days').onchange = async e => {
  const d = Math.min(365, Math.max(7, Number(e.target.value) || 90));
  if (d < getDays() && !confirm(`Se borrará lo anterior a ${d} días. ¿Seguir?`)) return render();
  localStorage.setItem('days', d); await purge(); render(); alerts();
};
$('#export').onclick = exportCopy; $('#bpass') && ($('#bpass').onclick = async () => { try { await backupPass(true); say('Contraseña de las copias cambiada ✓'); } catch { } }); $('#down').onclick = download; $('#copyState').textContent = localStorage.getItem('copyState') || ''; $('#file').onchange = e => { if (e.target.files[0]) importCopy(e.target.files[0]); e.target.value = ''; };
document.addEventListener('visibilitychange', () => { if (document.hidden) { stopScan(); flush(); saveDraft(); } });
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
start();

/* --- letra a la vista mientras se teclea --- */
function preview() {
  const c = freeId ? null : checkId($('#dni').value.toUpperCase().replace(/[\s.-]/g, ''));
  $('#letter').textContent = c ? (c.ok ? c.full : 'La letra no cuadra') : '';
}
$('#dni').addEventListener('input', preview);
$('#other').addEventListener('click', preview);

/* --- resúmenes diario, semanal y mensual (se guardan sin datos personales) --- */
const SUM_KEY = 'resumenes';
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const hhmm = t => { const d = new Date(t), p = n => (n < 10 ? '0' : '') + n; return `${p(d.getHours())}:${p(d.getMinutes())}`; };
function loadSums() { try { return JSON.parse(localStorage.getItem(SUM_KEY)) || {}; } catch { return {}; } }
function syncSums() {
  const all = loadSums(), by = {}, now = Date.now(), today = dayKey(now), late = new Date().getHours() >= 23;
  for (const r of records) (by[memoOf(r).day] ||= []).push(r);
  for (const [k, rs] of Object.entries(by)) {
    const ts = rs.map(r => r.at), co = {}, w = r => r.pudo ? r.pudo.codes.length : 1;
    for (const r of rs) { const c = who1(r) === 'iMile' ? 'iMile' : 'Paack'; co[c] = (co[c] || 0) + w(r); }
    const prev = all[k];
    /* si ya estaba cerrado y quedan menos entregas (purgadas), se conserva el cerrado */
    if (prev && prev.closed && prev.n > rs.reduce((a, r) => a + w(r), 0)) continue;
    all[k] = { n: rs.reduce((a, r) => a + w(r), 0), first: Math.min(...ts), last: Math.max(...ts), co, closed: k < today || late };
  }
  localStorage.setItem(SUM_KEY, JSON.stringify(all));
  return all;
}
function rate(n, ms) { return n < 2 || ms < 6e4 ? '—' : (n / (ms / 36e5)).toFixed(1).replace('.', ','); }
function duration(ms) { const m = Math.round(ms / 6e4); return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; }
function sumCard(title, items, note) {
  const n = items.reduce((a, x) => a + x.n, 0), ms = items.reduce((a, x) => a + (x.last - x.first), 0), co = {};
  for (const x of items) for (const [c0, v] of Object.entries(x.co)) { const c = c0 === 'iMile' ? 'iMile' : 'Paack'; co[c] = (co[c] || 0) + v; }
  const el = document.createElement('div'); el.className = 'sum';
  const b = document.createElement('b'); b.textContent = title; el.append(b);
  const big = document.createElement('span'); big.className = 'big'; big.textContent = `${n} entregas · ${rate(n, ms)}/h`; el.append(big);
  const lines = [];
  if (items.length === 1) lines.push(`De ${hhmm(items[0].first)} a ${hhmm(items[0].last)} (${duration(ms)})`);
  else lines.push(`${items.length} días trabajados · ${duration(ms)} en total · ${(n / items.length).toFixed(1).replace('.', ',')} entregas/día`);
  if (note) lines.push(note);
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
  if (sumMode === 'd') for (const k of keys.slice(0, 31)) out.push(sumCard(date(k), [all[k]], all[k].closed ? '' : 'En curso: se cierra a las 23:00'));
  else {
    const groups = {};
    for (const k of keys) {
      let g;
      if (sumMode === 'm') g = k.slice(0, 7);
      else { const d = new Date(k + 'T12:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); g = dayKey(d); }
      (groups[g] ||= []).push(all[k]);
    }
    for (const g of Object.keys(groups).sort().reverse().slice(0, sumMode === 'm' ? 12 : 12)) {
      const title = sumMode === 'm'
        ? D(g + '-01T12:00', 'my')
        : `Semana del ${D(g + 'T12:00', 'dm')}`;
      out.push(sumCard(title, groups[g]));
    }
  }
  $('#sumOut').replaceChildren(...out);
}
$$('[data-sum]').forEach(b => b.onclick = () => { sumMode = b.dataset.sum; $$('[data-sum]').forEach(x => x.classList.toggle('on', x === b)); showSums(); });
$('#sumGo').onclick = showSums;
$('#sumCard').addEventListener('toggle', () => { if ($('#sumCard').open) showSums(); });
let lastSumDay = '';
setInterval(() => {
  if (new Date().getHours() === 23 && lastSumDay !== dayKey(Date.now())) { lastSumDay = dayKey(Date.now()); syncSums(); if ($('#sumOut').children.length) showSums(); }
}, 6e4);
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncSums(); });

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
  g.querySelector('.pcount').textContent = n ? `${n} ${n > 1 ? w.many : w.one}` : 'Sin referencias todavía.';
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
  const frame = liveBand(v, box);
  if (typeof Android !== 'undefined' && typeof Android.mlbar === 'function') {
    const k = Math.min(1, 1280 / frame.width), small = canvasFor('small', Math.round(frame.width * k), Math.round(frame.height * k));
    small.getContext('2d').drawImage(frame, 0, 0, small.width, small.height);
    const r = (await mlbar(small, 0.75)).filter(f => f.text.trim().length > 3);
    if (r.length || n % 3) return r;
  }
  return codes(frame, n % 4 === 0, false);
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
async function pudoEnd(k) {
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
    await tx('rec', 'readwrite', s => s.delete(r.id)); records = records.filter(x => x.id !== r.id); changed(); render();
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
  $('#kcount').textContent = n ? `Entregados ${got} de ${n} · Quedan ${left.length}` : 'Sin paquetes todavía.';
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
$('#van').onclick = () => $('[data-tab=pickup]').click();
setInterval(() => { if (pk.codes.length) { pkTidy(); pkView(); } }, 6e4);
document.addEventListener('visibilitychange', () => { if (!document.hidden && pk.codes.length) { pkTidy(); pkView(); } });
pkTidy(); pkOn = true;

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
