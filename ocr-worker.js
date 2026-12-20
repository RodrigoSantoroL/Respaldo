'use strict';
/* PaddleOCR PP-OCRv4: localiza cada línea de texto y la lee. Todo dentro del móvil. */
importScripts('ort.wasm.min.js');
ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = './'; /* 1.0.1: varios núcleos si la página lo permite (lo dice 'load') */
let models;
async function load() {
  const [det, rec, keys] = await Promise.all([
    ort.InferenceSession.create('det.onnx'), ort.InferenceSession.create('rec.onnx'),
    fetch('keys.txt').then(r => r.text())]);
  return { det, rec, chars: ['', ...keys.split('\n').map(k => k.replace('\r', '')).filter(k => k !== ''), ' '] };
}
function tensor(canvas, mean, std) {
  const { width: w, height: h } = canvas, px = canvas.getContext('2d').getImageData(0, 0, w, h).data, out = new Float32Array(3 * w * h);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) out[c * w * h + i] = (px[i * 4 + 2 - c] / 255 - mean[c]) / std[c];
  return new ort.Tensor('float32', out, [1, 3, h, w]);
}
async function detect(img, det, side) {
  const k = Math.min(1, side / Math.max(img.width, img.height));
  const W = Math.max(32, Math.round(img.width * k / 32) * 32), H = Math.max(32, Math.round(img.height * k / 32) * 32);
  const c = new OffscreenCanvas(W, H); c.getContext('2d').drawImage(img, 0, 0, W, H);
  const out = await det.run({ [det.inputNames[0]]: tensor(c, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]) });
  const p = out[det.outputNames[0]].data, seen = new Uint8Array(W * H), stack = [], boxes = [];
  for (let s = 0; s < W * H; s++) {
    if (seen[s] || p[s] < 0.3) continue;
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, score = 0; const pts = [];
    seen[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % W, y = (i - x) / W;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; score += p[i]; pts.push(x, y);
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W])
        if (j >= 0 && j < W * H && !seen[j] && p[j] >= 0.3) { seen[j] = 1; stack.push(j); }
    }
    if (n < 30 || score / n < 0.5) continue;
    /* rectángulo inclinado según la forma de la mancha */
    const cx = sx / n, cy = sy / n;
    const a = 0.5 * Math.atan2(2 * (sxy / n - cx * cy), (sxx / n - cx * cx) - (syy / n - cy * cy));
    const co = Math.cos(a), si = Math.sin(a); let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let i = 0; i < pts.length; i += 2) {
      const dx = pts[i] - cx, dy = pts[i + 1] - cy, u = dx * co + dy * si, v = dy * co - dx * si;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const bw = u1 - u0, bh = v1 - v0; if (bh < 4 || bw < 8) continue;
    const grow = (bw * bh * 1.6) / (2 * (bw + bh)), um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
    const sX = img.width / W, sY = img.height / H;
    boxes.push({ a, cx: (cx + um * co - vm * si) * sX, cy: (cy + um * si + vm * co) * sY, w: (bw + 2 * grow) * sX, h: (bh + 2 * grow) * sY });
  }
  return boxes.sort((x, y) => y.w * y.h - x.w * x.h).slice(0, 60);
}
async function recognize(img, b, { rec, chars }) {
  const W = Math.max(48, Math.min(1600, Math.round(b.w * 48 / b.h)));
  const c = new OffscreenCanvas(W, 48), g = c.getContext('2d');
  g.scale(W / b.w, 48 / b.h); g.translate(b.w / 2, b.h / 2); g.rotate(-b.a); g.translate(-b.cx, -b.cy); g.drawImage(img, 0, 0);
  /* se corta por los huecos entre palabras para no perder los espacios */
  const px = g.getImageData(0, 0, W, 48).data, lum = new Float32Array(W * 48); let lo = 255, hi = 0;
  for (let i = 0; i < W * 48; i++) { const l = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]; lum[i] = l; lo = Math.min(lo, l); hi = Math.max(hi, l); }
  const mid = (lo + hi) / 2; let dark = 0; for (let i = 0; i < W * 48; i++) if (lum[i] < mid) dark++;
  const ink = i => (dark < W * 24) === (lum[i] < mid);
  const words = []; let start = -1, end = -1;
  /* el hueco que cuenta como espacio depende de la altura real de la letra */
  let top = 48, bottom = 0;
  for (let y = 6; y < 42; y++) for (let x = 0; x < W; x++) if (ink(y * W + x)) { top = Math.min(top, y); bottom = Math.max(bottom, y); break; }
  const gaps = []; let prev = -1;
  for (let x = 0; x < W; x++) {
    let on = false; for (let y = 6; y < 42 && !on; y++) on = ink(y * W + x);
    if (!on) continue;
    if (prev >= 0 && x - prev > 1) gaps.push(x - prev);
    prev = x;
  }
  gaps.sort((a, b) => a - b);
  const gap = Math.max(6, (bottom - top) * 0.34, (gaps[Math.floor(gaps.length / 2)] || 0) * 2.2);
  for (let x = 0; x < W; x++) {
    let on = false; for (let y = 6; y < 42 && !on; y++) on = ink(y * W + x);
    if (!on) continue;
    if (start < 0) start = x; else if (x - end > gap) { words.push([start, end]); start = x; }
    end = x;
  }
  if (start >= 0) words.push([start, end]);
  const column = x => { const r = []; for (let y = 4; y < 44; y++) if (ink(y * W + x)) r.push(y); return r; };
  function raised(x0, x1, comma) {
    const glyphs = []; let g = null;
    for (let x = x0; x <= x1; x++) {
      const r = column(x);
      if (!r.length) { g = null; continue; }
      if (!g) glyphs.push(g = { top: 48, bottom: 0 });
      g.top = Math.min(g.top, r[0]); g.bottom = Math.max(g.bottom, r[r.length - 1]);
    }
    if (comma) glyphs.pop();
    const last = glyphs.pop(), first = glyphs[0]; if (!last || !first) return false;
    const h = first.bottom - first.top;
    return last.bottom < first.bottom - h * 0.2 && last.bottom - last.top < h * 0.85;
  }
  let text = '', conf = 0, n = 0;
  for (const [x0, x1] of words.length ? words : [[0, W - 1]]) {
    const from = Math.max(0, x0 - 4), sw = Math.min(W, x1 + 5) - from;
    const part = new OffscreenCanvas(Math.max(48, sw), 48), pg = part.getContext('2d');
    pg.drawImage(c, from, 0, 1, 48, 0, 0, part.width, 48); pg.drawImage(c, from, 0, sw, 48, 0, 0, sw, 48);
    const out = await rec.run({ [rec.inputNames[0]]: tensor(part, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]) });
    const t = out[rec.outputNames[0]], [, T, N] = t.dims; let word = '', last = 0;
    for (let s = 0; s < T; s++) {
      let best = 0; for (let i = 1; i < N; i++) if (t.data[s * N + i] > t.data[s * N + best]) best = i;
      if (best && best !== last) { word += chars[best] || ''; conf += t.data[s * N + best]; n++; }
      last = best;
    }
    /* "2º" suele leerse como "20": se reconoce porque el último signo es pequeño y va elevado */
    if (/^\d{1,2}[0°oO][,.]?$/.test(word.trim()) && raised(x0, x1, /[,.]$/.test(word.trim()))) word = word.trim().replace(/[0°oO]([,.]?)$/, 'º$1');
    text += ' ' + word.trim();
  }
  text = text.normalize('NFKC').replace(/[\u3000-\u9fff\uac00-\ud7af]/g, '').replace(/\b(\d{1,2})[o°](?=[\s,.]|$)/g, '$1º').replace(/\s+,/g, ',').replace(/\s+/g, ' ').replace(/(\d)°/g, '$1º').replace(/,(?=[^\s\d])|,(?=\d[º°ª])/g, ', ').replace(/(\b\d{5})(?=[A-Za-zÀ-ÿ])/g, '$1 ').trim();
  return { text, conf: n ? conf / n : 0 };
}
let queue = Promise.resolve();
onmessage = e => {
  queue = queue.then(async () => {
    const { id, op, img, boxes, side = 1600 } = e.data;
    if (op === 'load') {
      ort.env.wasm.numThreads = e.data.threads > 1 && self.crossOriginIsolated ? e.data.threads : 1;
      try { models ||= load(); await models; postMessage({ ready: ort.env.wasm.numThreads }); }
      catch (err) { models = null; postMessage({ fatal: String(err) }); }
      return;
    }
    try {
      models ||= load().catch(err => { models = null; throw err; });
      const m = await models;
      if (op === 'detect') return postMessage({ id, out: await detect(img, m.det, side) });
      if (op !== 'read') return;
      const lines = [];
      for (const b of boxes) {
        const r = await recognize(img, b, m);
        if (r.text.length > 1 && r.conf > 0.5) lines.push({ text: r.text, conf: r.conf, a: b.a, x: b.cx - b.w / 2, y: b.cy - b.h / 2, w: b.w, h: b.h });
      }
      postMessage({ id, out: lines });
    } catch (err) { postMessage({ id, error: String(err) }); }
  });
};
