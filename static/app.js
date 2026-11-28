/* Musicmap – Every Noise at Once als antippbares Universum.
 * Ebenen: grid (Kachel-Übersicht) → map (Genre-Karte) → artists (Künstler eines Genres)
 * Bedienprinzip: Tippen ist nie falsch. Kleine Wörter → Tipp zoomt heran. Grosse Wörter → Tipp wählt und spielt.
 */
'use strict';

const BASE_FONT = 14;                  // px bei Kamera-Zoom 1 und Grösse 100 %
const K_READABLE = 8.5 / BASE_FONT;    // Mindest-Zoom beim Öffnen eines Bands
const TAP_FONT = 15;                   // ab dieser Schriftgrösse (px) ist ein Wort antippbar
const TAP_RADIUS = 36;                 // Toleranz um ein Wort herum (px)
const N_BANDS = 12;
const TOPBAR = 68;
const FAV_COLOR = '#ff8fb1';          // Farbe der eigenen Lieder

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const $ = id => document.getElementById(id);
const audio = $('audio');

let W = 0, H = 0, DPR = 1;
let genres = null, MAP = null;
let bands = [], gridLayout = null;

const state = {
  mode: 'grid',
  cam: { x: 0, y: 0, k: 1 },
  scene: null,
  stack: [],
  hover: null,                 // nur Maus
  hoverTile: -1,
  transition: null,
  selected: null,              // {item, scene}  – die Auswahl-Karte
  playing: false,
  playlist: null,              // {songs:[{t,url}], idx} für eigene Lieder
  dirty: true,
};
const fav = { loaded: false, list: [], byName: new Map(), byGenre: new Map() };
const dz = { key: '', open: false, loggedIn: false, canWrite: false, tracks: [], byName: new Map(), sort: 'new' };   // sort: new | artist   // Deezer-Modus (Feature-Flag)
const cache = new Map();

// ---- Hilfsfunktionen ----
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeOut = t => 1 - Math.pow(1 - t, 3);
const smooth = (a, b, t) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const lerpCam = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), k: Math.exp(lerp(Math.log(a.k), Math.log(b.k), t)) });
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fontFamily = () => '"Gill Sans", "Gill Sans MT", "Trebuchet MS", system-ui, sans-serif';

function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b); let h = 0, s = 0; const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min; s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0); else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}
function brighten(hex) {
  const [h, s, l] = rgbToHsl(...hexToRgb(hex));
  return `hsl(${Math.round(h * 360)} ${Math.round(Math.min(1, s * 1.1 + 0.08) * 100)}% ${Math.round((0.56 + l * 0.38) * 100)}%)`;
}
function prepareItems(items) {
  ctx.save();
  for (const it of items) {
    it.col = brighten(it.c);
    const fpx = BASE_FONT * it.z / 100;
    ctx.font = `${fpx}px ${fontFamily()}`;
    it.w = ctx.measureText(it.n).width; it.h = fpx * 1.25;
    it.cx = it.x + it.w / 2; it.cy = it.y + it.h / 2;
  }
  ctx.restore();
  return items;
}

// ---- Kamera ----
function w2s(cam, wx, wy) { return [(wx - cam.x) * cam.k + W / 2, (wy - cam.y) * cam.k + H / 2]; }
function s2w(cam, sx, sy) { return [(sx - W / 2) / cam.k + cam.x, (sy - H / 2) / cam.k + cam.y]; }
function fitCam(wx0, wy0, wx1, wy1, rect, pad = 0) {
  const k = Math.min((rect.w - 2 * pad) / (wx1 - wx0), (rect.h - 2 * pad) / (wy1 - wy0));
  return camAt((wx0 + wx1) / 2, (wy0 + wy1) / 2, k, rect.x + rect.w / 2, rect.y + rect.h / 2);
}
function camAt(wx, wy, k, sx, sy) { return { x: wx - (sx - W / 2) / k, y: wy - (sy - H / 2) / k, k }; }
function viewRect(mode) {
  const bottom = mode === 'artists' ? 96 : 40, left = dz.open && W > 700 ? 340 : 0;
  return { x: left, y: TOPBAR, w: W - left, h: H - TOPBAR - bottom };
}
function viewCenter(mode) { const r = viewRect(mode); return [r.x + r.w / 2, r.y + r.h / 2]; }
function maxK() { return state.mode === 'artists' ? 10 : 7; }
function minK() {
  if (state.mode === 'artists') return artistsFitCam(state.scene).k * 0.7;
  return bandFitCam(0).k * 0.55;
}

// ---- Bänder & Kacheln ----
function buildBands() {
  const bh = MAP.h / N_BANDS;
  bands = Array.from({ length: N_BANDS }, (_, i) => ({ i, y0: i * bh, y1: (i + 1) * bh, items: [], top: [] }));
  for (const it of MAP.items) bands[clamp(Math.floor(it.cy / bh), 0, N_BANDS - 1)].items.push(it);
  for (const b of bands) {
    b.top = [...b.items].sort((p, q) => q.z - p.z).slice(0, 4);
    // Beschriftung: das prägendste Genre im linken, mittleren und rechten Drittel (die Karte ist horizontal
    // nach Klangcharakter sortiert, ein Band enthält also immer mehrere Welten)
    b.thirds = [0, 1, 2].map(i => b.items.filter(it => Math.floor(it.cx / (MAP.w / 3)) === i).sort((p, q) => q.z - p.z)[0]).filter(Boolean);
  }
}
function layoutGrid() {
  const area = { x: 54, y: TOPBAR + 8, w: W - 70, h: H - TOPBAR - 56 };
  const gap = 12, bw = MAP.w, bh = MAP.h / N_BANDS;
  let best = null;
  for (let cols = 1; cols <= N_BANDS; cols++) {
    const rows = Math.ceil(N_BANDS / cols);
    const tw = (area.w - gap * (cols - 1)) / cols, th = (area.h - gap * (rows - 1)) / rows;
    const k = Math.min((tw - 16) / bw, (th - 70) / bh);
    if (!best || k > best.k) best = { cols, rows, tw, th, k };
  }
  const tiles = [];
  for (let i = 0; i < N_BANDS; i++) {
    const c = i % best.cols, r = Math.floor(i / best.cols);
    const x = area.x + c * (best.tw + gap), y = area.y + r * (best.th + gap);
    tiles.push({ x, y, w: best.tw, h: best.th, k: best.k, cx: x + best.tw / 2, cy: y + (best.th - 62) / 2 + 4 });
  }
  gridLayout = { ...best, tiles };
}
function tileCam(i) { const t = gridLayout.tiles[i], b = bands[i]; return camAt(MAP.w / 2, (b.y0 + b.y1) / 2, t.k, t.cx, t.cy); }
function bandFitCam(i) {
  const b = bands[i], vr = viewRect('map');
  const fit = fitCam(0, b.y0, MAP.w, b.y1, vr, 20);
  const k = Math.min(vr.w / MAP.w, Math.max(fit.k, K_READABLE));
  return camAt(MAP.w / 2, (b.y0 + b.y1) / 2, k, vr.x + vr.w / 2, vr.y + vr.h / 2);
}
function bandOfCam(cam) { return clamp(Math.floor(cam.y / (MAP.h / N_BANDS)), 0, N_BANDS - 1); }
function bandLabel(i) { return bands[i].thirds.map(g => g.n).join(' · '); }

// ---- Rendering ----
function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = window.innerWidth; H = window.innerHeight;
  for (const [c, x] of [[canvas, ctx], [bgC, bgx], [fxC, fxx]]) {
    c.width = W * DPR; c.height = H * DPR; c.style.width = W + 'px'; c.style.height = H + 'px'; x.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  if (MAP) layoutGrid();
  state.dirty = true;
}
function drawBackground() { ctx.clearRect(0, 0, W, H); }
/** Items zeichnen. opts.tapDim: nicht antippbare Wörter dimmen. Gibt sichtbare Items mit Screen-Boxen zurück. */
function drawItems(items, cam, alpha = 1, opts = {}) {
  const vis = [];
  const k = cam.k, ox = W / 2 - cam.x * k, oy = H / 2 - cam.y * k;
  ctx.save(); ctx.textBaseline = 'top'; ctx.textAlign = 'left';
  let lastFont = '';
  for (const it of items) {
    const sx = it.x * k + ox, sy = it.y * k + oy, sw = it.w * k, sh = it.h * k;
    if (sx + sw < -50 || sx > W + 50 || sy + sh < -50 || sy > H + 50) continue;
    const px = BASE_FONT * it.z / 100 * k;
    const textA = smooth(5, 7, px), dotA = 1 - smooth(5, 7.5, px);
    const cx = it.cx * k + ox, cy = it.cy * k + oy;
    if (dotA > 0.01) {
      const r = (0.9 + it.z / 100 * 1.1) * clamp(0.55 + px / 6, 0.55, 1.25);
      ctx.globalAlpha = alpha * dotA * 0.22; ctx.fillStyle = it.col;
      ctx.beginPath(); ctx.arc(cx, cy, r * 2.6, 0, 6.2832); ctx.fill();
      ctx.globalAlpha = alpha * dotA; ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.2832); ctx.fill();
    }
    if (textA > 0.01) {
      const f = `${px}px ${fontFamily()}`;
      if (f !== lastFont) { ctx.font = f; lastFont = f; }
      let a = textA;
      if (opts.dim !== undefined && it !== opts.keep) a *= opts.dim;
      if (opts.tapDim) a *= 0.55 + 0.45 * smooth(TAP_FONT - 4, TAP_FONT, px);
      ctx.globalAlpha = alpha * a; ctx.fillStyle = it.col;
      ctx.fillText(it.n, sx, sy);
    }
    vis.push({ it, sx, sy, sw, sh, cx, cy, px });
  }
  ctx.restore();
  return vis;
}
/** Eigene Lieder: rosa Marker um das Genre-Label (Positionen in Weltkoordinaten, einmal berechnet) */
function favPositions(entry) {
  if (entry.pos) return entry.pos;
  const g = entry.genre, pos = [];
  entry.artists.forEach((a, i) => {
    const layer = Math.floor(i / 9), ang = i * 2.39996 + 0.7;
    const rx = g.w / 2 + 6 + layer * 7, ry = g.h * 0.85 + 4 + layer * 7;
    pos.push([g.cx + Math.cos(ang) * rx, g.cy + Math.sin(ang) * ry]);
  });
  entry.pos = pos;
  return pos;
}
let lastMarkers = [];
function drawMarkers(cam, alpha = 1, collect = false) {
  if (!fav.list.length) return;
  const k = cam.k, ox = W / 2 - cam.x * k, oy = H / 2 - cam.y * k;
  const r = clamp(1.6 + k * 2.2, 1.6, 5.5);
  ctx.save(); ctx.fillStyle = FAV_COLOR;
  for (const entry of fav.list) {
    const g = entry.genre;
    const gx = g.cx * k + ox, gy = g.cy * k + oy;
    if (gx < -80 || gx > W + 80 || gy < -80 || gy > H + 80) continue;
    const px = BASE_FONT * g.z / 100 * k;
    const pos = favPositions(entry);
    for (let i = 0; i < pos.length; i++) {
      const sx = pos[i][0] * k + ox, sy = pos[i][1] * k + oy;
      ctx.globalAlpha = alpha * 0.25; ctx.beginPath(); ctx.arc(sx, sy, r * 2.4, 0, 6.2832); ctx.fill();
      ctx.globalAlpha = alpha * 0.95; ctx.beginPath(); ctx.arc(sx, sy, r, 0, 6.2832); ctx.fill();
      if (collect) lastMarkers.push({ sx, sy, px, entry: entry.artists[i], genre: g });
    }
  }
  ctx.restore();
}
function hitMarker(sx, sy, radius = 26) {
  let best = null, bestD = radius;
  for (const m of lastMarkers) {
    if (m.px < TAP_FONT * 0.8) continue;
    const d = Math.hypot(m.sx - sx, m.sy - sy);
    if (d < bestD) { bestD = d; best = m; }
  }
  return best;
}
function drawHighlight(v, color, pulse = -1) {
  ctx.save();
  ctx.shadowColor = color; ctx.shadowBlur = 18 + Math.max(0, pulse) * 10; ctx.fillStyle = '#fff';
  if (v.px >= 6) { ctx.font = `${v.px}px ${fontFamily()}`; ctx.textBaseline = 'top'; ctx.fillText(v.it.n, v.sx, v.sy); }
  else { ctx.beginPath(); ctx.arc(v.cx, v.cy, 3.5, 0, 6.2832); ctx.fill(); }
  if (pulse >= 0) {
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.globalAlpha = 0.6 - pulse * 0.5; ctx.shadowBlur = 0;
    const r = Math.max(v.sw, v.sh) / 2 + 8 + pulse * 18;
    ctx.beginPath(); ctx.arc(v.sx + v.sw / 2, v.sy + v.sh / 2, r, 0, 6.2832); ctx.stroke();
  }
  ctx.restore();
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function drawGrid(alpha = 1, skipTile = -1) {
  for (let i = 0; i < N_BANDS; i++) {
    if (i === skipTile) continue;
    const t = gridLayout.tiles[i], b = bands[i];
    const hov = state.mode === 'grid' && state.hoverTile === i;
    ctx.save(); ctx.globalAlpha = alpha;
    roundRect(t.x, t.y, t.w, t.h, 16);
    ctx.fillStyle = hov ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.03)'; ctx.fill();
    ctx.strokeStyle = hov ? 'rgba(255,209,102,0.7)' : 'rgba(255,255,255,0.1)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.clip();
    const tc = tileCam(i);
    drawItems(MAP.items, tc, alpha * 0.22);
    drawItems(b.items, tc, alpha * (hov ? 1 : 0.85));
    drawMarkers(tc, alpha * 0.7);
    ctx.globalAlpha = alpha;
    // Fuss: drei Zeilen, links / Mitte / rechts des Bands
    ctx.fillStyle = 'rgba(7,8,15,0.8)'; ctx.fillRect(t.x, t.y + t.h - 62, t.w, 62);
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.font = `600 14px ${fontFamily()}`;
    const maxW = t.w - 24;
    // gestaffelt wie auf der Karte: links oben, Mitte, rechts unten
    const aligns = ['left', 'center', 'right'], xs = [t.x + 12, t.x + t.w / 2, t.x + t.w - 12];
    b.thirds.forEach((g, j) => {
      let name = g.n;
      while (ctx.measureText(name).width > maxW && name.length > 4) name = name.slice(0, -2).trimEnd() + '…';
      ctx.textAlign = aligns[j]; ctx.fillStyle = g.col; ctx.globalAlpha = alpha;
      ctx.fillText(name, xs[j], t.y + t.h - 50 + j * 19);
    });
    ctx.textAlign = 'left';
    ctx.restore();
  }
}
function makeWarp(color) { ocean.streamColor = color; }
/** Blasenstrom beim Ab-/Auftauchen: Intensität 0..1, Zentrum, Richtung (+1 abwärts = Blasen rasen nach oben) */
function drawWarp(p, cx, cy, alpha, dir = 1) { ocean.stream = Math.max(0, alpha); ocean.streamCenter = [cx, cy]; ocean.streamDir = dir; }
function drawSceneBackdrop(scene, cam, alpha) {
  const [cx, cy] = w2s(cam, scene.w / 2, scene.h / 2);
  ctx.save(); ctx.globalAlpha = alpha * 0.06; ctx.fillStyle = scene.genre.col;
  ctx.font = `700 ${Math.min(W, 220 * cam.k * 1.6)}px ${fontFamily()}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(scene.genre.n, cx, cy); ctx.restore();
}

let lastVis = [];
function render(now) {
  drawBackground();
  lastVis = [];
  const tr = state.transition;
  if (tr) { renderTransition(tr, now); return; }
  lastMarkers = [];
  if (state.mode === 'grid') drawGrid(1);
  else if (state.mode === 'map') { lastVis = drawItems(MAP.items, state.cam, 1, { tapDim: true }); drawMarkers(state.cam, 1, true); updateOrientation(); }
  else if (state.mode === 'artists' && state.scene) {
    drawSceneBackdrop(state.scene, state.cam, 1);
    lastVis = drawItems(state.scene.items, state.cam, 1, { tapDim: true });
  }
  if (state.hover) { const v = lastVis.find(v => v.it === state.hover); if (v) drawHighlight(v, v.it.col); }
  if (state.selected) {
    const v = lastVis.find(v => v.it === state.selected.item);
    if (v) drawHighlight(v, v.it.col, state.playing ? (now / 900) % 1 : -1);
    const m = state.selected.item.fav && lastMarkers.find(m => m.entry === state.selected.item.fav);
    if (m) drawMarkerHighlight(m, state.playing ? (now / 900) % 1 : -1);
  }
}
function drawMarkerHighlight(m, pulse) {
  ctx.save(); ctx.shadowColor = FAV_COLOR; ctx.shadowBlur = 16; ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(m.sx, m.sy, 6, 0, 6.2832); ctx.fill();
  ctx.shadowBlur = 0; ctx.strokeStyle = FAV_COLOR; ctx.lineWidth = 1.5; ctx.globalAlpha = pulse >= 0 ? 0.7 - pulse * 0.6 : 0.6;
  ctx.beginPath(); ctx.arc(m.sx, m.sy, 12 + Math.max(0, pulse) * 16, 0, 6.2832); ctx.stroke();
  ctx.restore();
}
function renderTransition(tr, now) {
  let t = clamp((now - tr.t0) / tr.dur, 0, 1);
  if (tr.waitFor && !tr.waitFor.ready && t > 0.5) { tr.t0 = now - 0.5 * tr.dur; t = 0.5; }
  tr.draw(t, (now - tr.started) / tr.dur);
  if (t >= 1) { state.transition = null; tr.done && tr.done(); state.dirty = true; }
}

// ---- Übergänge ----
function startTransition(tr) {
  tr.t0 = tr.started = performance.now();
  state.transition = tr; state.hover = null; state.dirty = true;
  if (tr.depth !== undefined) ocean.target = tr.depth;
}
function transGridToMap(band, targetCam, done) {
  const t0cam = tileCam(band), tile = gridLayout.tiles[band], full = { x: 0, y: 0, w: W, h: H };
  startTransition({
    dur: 850,
    draw(t) {
      const e = easeInOut(t);
      drawGrid(1 - smooth(0, 0.5, t), band);
      const r = { x: lerp(tile.x, full.x, e), y: lerp(tile.y, full.y, e), w: lerp(tile.w, full.w, e), h: lerp(tile.h, full.h, e) };
      ctx.save(); roundRect(r.x, r.y, r.w, r.h, lerp(16, 0, e)); ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.03)'; ctx.fill();
      const cm = lerpCam(t0cam, targetCam, e); drawItems(MAP.items, cm, 1, { tapDim: true }); drawMarkers(cm);
      ctx.restore();
    },
    done() { state.mode = 'map'; state.cam = targetCam; afterModeChange(); done && done(); },
    depth: 1,
  });
}
function transMapToGrid(done) {
  const band = bandOfCam(state.cam), cam0 = state.cam, t1cam = tileCam(band), tile = gridLayout.tiles[band], full = { x: 0, y: 0, w: W, h: H };
  startTransition({
    dur: 800,
    draw(t) {
      const e = easeInOut(t);
      drawGrid(smooth(0.3, 1, t), band);
      const r = { x: lerp(full.x, tile.x, e), y: lerp(full.y, tile.y, e), w: lerp(full.w, tile.w, e), h: lerp(full.h, tile.h, e) };
      ctx.save(); roundRect(r.x, r.y, r.w, r.h, lerp(0, 16, e)); ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.03)'; ctx.fill();
      const cm = lerpCam(cam0, t1cam, e); drawItems(MAP.items, cm, 1); drawMarkers(cm);
      ctx.restore();
    },
    done() { state.mode = 'grid'; afterModeChange(); done && done(); },
    depth: 0,
  });
}
function transDive(genre, loader, done) {
  const cam0 = state.cam, [gsx, gsy] = w2s(cam0, genre.cx, genre.cy);
  const camA1 = { x: genre.cx, y: genre.cy, k: cam0.k * 14 };
  let scene = null, camB1 = null, camB0 = null;
  const wait = { ready: false };
  loader.then(data => {
    scene = makeArtistScene(genre, data);
    camB1 = artistsFitCam(scene);
    camB0 = { ...camB1, k: camB1.k * 0.25 }; wait.ready = true;
  });
  makeWarp(genre.col);
  startTransition({
    dur: 1500, waitFor: wait, depth: 2,
    draw(t, tw) {
      const aA = 1 - smooth(0.25, 0.6, t);
      if (aA > 0) {
        const cam = lerpCam(cam0, camA1, easeInOut(smooth(0, 0.65, t)));
        drawItems(MAP.items, cam, aA, { dim: 1 - smooth(0.05, 0.4, t), keep: genre });
        const [sx, sy] = w2s(cam, genre.cx, genre.cy);
        ctx.save(); ctx.globalAlpha = aA * (1 - smooth(0.4, 0.65, t)); ctx.fillStyle = '#fff'; ctx.shadowColor = genre.col; ctx.shadowBlur = 30;
        ctx.font = `600 ${BASE_FONT * genre.z / 100 * cam.k}px ${fontFamily()}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(genre.n, sx, sy); ctx.restore();
      }
      const cx = lerp(gsx, W / 2, smooth(0, 0.5, t)), cy = lerp(gsy, H / 2, smooth(0, 0.5, t));
      drawWarp(tw * 1.4, cx, cy, Math.sin(Math.PI * clamp((t - 0.1) / 0.8, 0, 1)));
      if (scene && t > 0.5) {
        const aB = smooth(0.5, 0.85, t), cam = lerpCam(camB0, camB1, easeOut(smooth(0.5, 1, t)));
        drawSceneBackdrop(scene, cam, aB); drawItems(scene.items, cam, aB);
      }
      if (!scene && t >= 0.5) {
        ctx.save(); ctx.globalAlpha = 0.6; ctx.fillStyle = '#fff'; ctx.font = `16px ${fontFamily()}`; ctx.textAlign = 'center';
        ctx.fillText('lade ' + genre.n + ' …', W / 2, H / 2 + 40); ctx.restore();
      }
    },
    done() { state.mode = 'artists'; state.scene = scene; state.cam = camB1; afterModeChange(); done && done(); },
  });
}
function transSurface(mapCam, done) {
  const scene = state.scene, camA0 = state.cam, camA1 = { ...camA0, k: camA0.k * 0.25 }, g = scene.genre;
  const camB0 = { x: g.cx, y: g.cy, k: mapCam.k * 14 };
  makeWarp(g.col);
  startTransition({
    dur: 1100, depth: 1,
    draw(t) {
      const aA = 1 - smooth(0.1, 0.45, t);
      if (aA > 0) { const cam = lerpCam(camA0, camA1, easeInOut(t)); drawSceneBackdrop(scene, cam, aA); drawItems(scene.items, cam, aA); }
      drawWarp(0, W / 2, H / 2, Math.sin(Math.PI * t) * 0.7, -1);
      const aB = smooth(0.35, 0.75, t);
      if (aB > 0) { const cm = lerpCam(camB0, mapCam, easeOut(smooth(0.3, 1, t))); drawItems(MAP.items, cm, aB, { tapDim: true }); drawMarkers(cm, aB); }
    },
    done() { state.mode = 'map'; state.scene = null; state.cam = mapCam; afterModeChange(); done && done(); },
  });
}
function transHop(genre, loader, done) {
  const sceneA = state.scene, camA0 = state.cam, camA1 = { ...camA0, k: camA0.k * 3 };
  let scene = null, camB1 = null, camB0 = null;
  const wait = { ready: false };
  loader.then(data => {
    scene = makeArtistScene(genre, data);
    camB1 = artistsFitCam(scene);
    camB0 = { ...camB1, k: camB1.k * 0.3 }; wait.ready = true;
  });
  makeWarp(genre.col);
  startTransition({
    dur: 1200, waitFor: wait,
    draw(t, tw) {
      const aA = 1 - smooth(0.1, 0.5, t);
      if (aA > 0) { const cam = lerpCam(camA0, camA1, easeInOut(t)); drawSceneBackdrop(sceneA, cam, aA); drawItems(sceneA.items, cam, aA); }
      drawWarp(tw * 1.3, W / 2, H / 2, Math.sin(Math.PI * t) * 0.8);
      if (scene && t > 0.5) { const aB = smooth(0.5, 0.85, t), cam = lerpCam(camB0, camB1, easeOut(smooth(0.5, 1, t))); drawSceneBackdrop(scene, cam, aB); drawItems(scene.items, cam, aB); }
    },
    done() { state.mode = 'artists'; state.scene = scene; state.cam = camB1; afterModeChange(); done && done(); },
  });
}
function flyTo(target, dur = 650, done) {
  const cam0 = state.cam, mode = state.mode, items = mode === 'map' ? MAP.items : state.scene.items;
  startTransition({
    dur,
    draw(t) {
      const cam = lerpCam(cam0, target, easeInOut(t));
      if (mode === 'artists') drawSceneBackdrop(state.scene, cam, 1);
      lastVis = drawItems(items, cam, 1, { tapDim: true });
      if (mode === 'map') drawMarkers(cam);
      if (state.selected) { const v = lastVis.find(v => v.it === state.selected.item); if (v) drawHighlight(v, v.it.col, state.playing ? (performance.now() / 900) % 1 : -1); }
    },
    done() { state.cam = target; done && done(); },
  });
}
function artistsFitCam(scene) {
  const fit = fitCam(0, 0, scene.w, scene.h, viewRect('artists'), 30);
  const [vcx, vcy] = viewCenter('artists');
  return camAt(scene.w / 2, scene.h / 2, Math.max(fit.k, 0.8), vcx, vcy);
}
function makeArtistScene(genre, data) {
  const items = prepareItems(data.artists.map(a => ({ ...a })));
  for (const it of items) { const f = fav.byName.get(it.n); if (f) { it.fav = f; it.col = FAV_COLOR; } }
  return { type: 'artists', items, w: data.w || 1538, h: data.h || 936, genre, data };
}

// ---- Daten ----
function loadGenre(slug) {
  if (!cache.has(slug)) {
    cache.set(slug, fetch('/api/genre/' + slug).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .catch(err => { cache.delete(slug); throw err; }));
  }
  return cache.get(slug);
}
async function loadFavorites() {
  try {
    const r = await fetch('/api/favorites'); if (!r.ok) return;
    const data = await r.json();
    for (const a of data.artists) {
      const g = genres.bySlug.get(a.primary); if (!g) continue;
      a.item = { n: a.name, col: FAV_COLOR, e: '', p: '', z: 100, w: 0, h: 0, fav: a, genre: g };   // Pseudo-Item für die Karte
      fav.byName.set(a.match, a);
      if (!fav.byGenre.has(a.primary)) fav.byGenre.set(a.primary, { genre: g, artists: [] });
      fav.byGenre.get(a.primary).artists.push(a);
    }
    fav.list = [...fav.byGenre.values()];
    fav.loaded = true; fav.stats = data.stats;
    state.dirty = true; updateHint();
  } catch (e) { console.warn('Favoriten nicht geladen', e); }
}
const emptyScene = () => ({ artists: [], w: 1538, h: 936, nearby: { items: [] }, mirror: { items: [] } });

// ---- Navigation ----
function pushState(label, color) { state.stack.push({ mode: state.mode, cam: { ...state.cam }, scene: state.scene, label, color }); }
function enterBand(i) { pushState('Oberfläche'); transGridToMap(i, bandFitCam(i)); }
function dive(genre) {
  if (state.transition) return;
  const loader = loadGenre(genre.s).catch(err => { console.error(err); return emptyScene(); });
  // Auswahl behalten, wenn das Genre gerade spielt – die Musik läuft durch den Warp weiter
  if (!(state.selected && (state.selected.item === genre || state.selected.item.genre === genre))) select(genre, false);
  if (state.mode === 'map') { pushState(bandLabel(bandOfCam(state.cam))); state.stack[state.stack.length - 1].genre = genre; transDive(genre, loader); }
  else if (state.mode === 'artists') { pushState(state.scene.genre.n, state.scene.genre.col); transHop(genre, loader); }
}
/** Karte-Kamera beim Auftauchen: dort, wo man eingetaucht ist – oder beim aktuellen Genre, falls man per Nachbar-Sprung weitergezogen ist */
function surfaceCam(entry) {
  const g = state.scene.genre;
  if (entry.genre === g) return entry.cam;
  const [vcx, vcy] = viewCenter('map');
  return camAt(g.cx, g.cy, entry.cam.k, vcx, vcy);
}
function goBack() {
  if (state.transition || !state.stack.length) return;
  const prev = state.stack.pop();
  if (state.mode === 'artists' && prev.mode === 'map') transSurface(surfaceCam(prev));
  else if (state.mode === 'artists' && prev.mode === 'artists') transHop(prev.scene.genre, Promise.resolve(prev.scene.data));
  else if (state.mode === 'map' && prev.mode === 'grid') transMapToGrid();
  else if (state.mode === 'artists' && prev.mode === 'grid') { state.stack.push(prev); transSurface(bandFitCam(bandOfCam({ y: state.scene.genre.cy }))); }
  else { state.mode = prev.mode; state.cam = prev.cam; state.scene = prev.scene; afterModeChange(); }
}
function goToStackIndex(i) {
  if (state.transition || i >= state.stack.length) return;
  const target = state.stack[i];
  state.stack.length = i + 1;
  const popped = state.stack.pop();
  if (target.mode === 'grid') {
    if (state.mode === 'map') transMapToGrid(); else { state.mode = 'grid'; state.scene = null; afterModeChange(); }
  } else if (target.mode === 'map') {
    if (state.mode === 'artists') transSurface(surfaceCam(popped)); else { state.cam = popped.cam; afterModeChange(); }
  } else transHop(popped.scene.genre, Promise.resolve(popped.scene.data));
}
function flyToGenre(genre) {
  if (state.transition) return;
  const k = Math.max(TAP_FONT + 6, 26) / (BASE_FONT * genre.z / 100);
  const [vcx, vcy] = viewCenter('map');
  const target = camAt(genre.cx, genre.cy, k, vcx, vcy);
  const after = () => select(genre, false);
  if (state.mode === 'grid') { pushState('Oberfläche'); transGridToMap(bandOfCam({ y: genre.cy }), target, after); }
  else if (state.mode === 'map') flyTo(target, 900, after);
  else {
    while (state.stack.length && state.stack[state.stack.length - 1].mode !== 'map') state.stack.pop();
    if (!state.stack.length) state.stack.push({ mode: 'grid', cam: { x: 0, y: 0, k: 1 }, scene: null, label: 'Oberfläche' });
    if (state.stack[state.stack.length - 1].mode === 'map') state.stack.pop();
    transSurface(target, after);
  }
}
/** Zoom an einen Bildschirmpunkt: so weit, dass Wörter dort antippbar werden */
function zoomInAt(sx, sy) {
  const k = clamp(Math.max(state.cam.k * 1.7, TAP_FONT / BASE_FONT), minK(), maxK());
  if (k <= state.cam.k * 1.01) return;
  const [wx, wy] = s2w(state.cam, sx, sy);
  const [vcx, vcy] = viewCenter(state.mode);
  flyTo(camAt(wx, wy, k, vcx, vcy), 600);
}

const DEPTH = { grid: 0, map: 1, artists: 2 };
function afterModeChange() {
  ocean.target = DEPTH[state.mode]; ocean.stream = 0;
  updateCrumbs(); updateChips(); updateHash(); updateHint();
  $('axis').classList.add('show');
  updateOrientation(true);
  $('credit').classList.toggle('show', state.mode === 'grid');
  $('back').disabled = !state.stack.length;
  if (state.mode === 'artists') $('card').classList.add('no-dive');
  if (state.mode === 'grid') clearSelection();
  state.dirty = true;
}
let orientBand = -1;
function updateOrientation(force = false) {
  const el = $('orient');
  if (state.mode === 'grid') { el.classList.remove('show'); orientBand = -1; return; }
  if (state.mode === 'artists') {
    if (force || orientBand !== -2) { el.querySelector('.l').textContent = 'dicht · atmosphärisch'; el.querySelector('.c').textContent = state.scene.genre.n; el.querySelector('.r').textContent = 'spitz · tanzbar'; orientBand = -2; }
    el.classList.add('show'); return;
  }
  const band = bandOfCam(state.cam);
  if (force || band !== orientBand) {
    orientBand = band;
    const th = bands[band].thirds;
    el.querySelector('.l').textContent = th[0] ? th[0].n : ''; el.querySelector('.c').textContent = th[1] ? th[1].n : ''; el.querySelector('.r').textContent = th[2] ? th[2].n : '';
    el.querySelector('.l').style.color = th[0] ? th[0].col : ''; el.querySelector('.c').style.color = th[1] ? th[1].col : ''; el.querySelector('.r').style.color = th[2] ? th[2].col : '';
  }
  el.classList.add('show');
}
function updateHint() {
  const h = $('hint');
  h.textContent = state.mode === 'grid' ? (fav.loaded ? 'Tippe auf eine Region, um abzutauchen · rosa Punkte sind deine Lieder' : 'Tippe auf eine Region, um abzutauchen')
    : state.mode === 'map' ? 'Tippe, um näher zu kommen · tippe ein leuchtendes Wort, um es zu hören'
    : 'Tippe einen Künstler, um ihn zu hören';
  h.classList.toggle('lifted', state.mode === 'artists');
}
function updateCrumbs() {
  const el = $('crumbs'); el.innerHTML = '';
  state.stack.forEach((e, i) => {
    const s = document.createElement('span'); s.className = 'crumb' + (i === 0 ? ' first' : ''); s.textContent = e.label || 'Oberfläche';
    s.onclick = () => goToStackIndex(i);
    if (e.color) { const d = document.createElement('i'); d.className = 'dot'; d.style.background = e.color; s.prepend(d); }
    el.appendChild(s);
    const sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '›'; el.appendChild(sep);
  });
  const c = document.createElement('span'); c.className = 'crumb current';
  if (state.mode === 'grid') c.textContent = 'Ozean der Musik';
  else if (state.mode === 'map') c.textContent = bandLabel(bandOfCam(state.cam));
  else { c.textContent = state.scene.genre.n; const d = document.createElement('i'); d.className = 'dot'; d.style.background = state.scene.genre.col; c.prepend(d); }
  el.appendChild(c);
}
function updateChips() {
  const el = $('chips'); el.innerHTML = '';
  const open = state.mode === 'artists';
  el.classList.toggle('show', open); document.body.classList.toggle('chips-open', open); $('card').classList.toggle('chips-open', open);
  if (!open) return;
  const g = state.scene.genre, data = state.scene.data;
  const up = document.createElement('button'); up.className = 'chip up'; up.textContent = '↑ Auftauchen';
  up.onclick = goBack; el.appendChild(up);
  const lab = document.createElement('span'); lab.className = 'label'; lab.textContent = 'Nachbarn'; el.appendChild(lab);
  for (const it of (data.nearby && data.nearby.items) || []) {
    const target = genres.bySlug.get(it.s);
    if (!target || target === g) continue;
    const b = document.createElement('button'); b.className = 'chip';
    const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = target.col;
    b.appendChild(sw); b.appendChild(document.createTextNode(target.n));
    b.onclick = () => dive(target);
    el.appendChild(b);
  }
}
function updateHash() {
  const h = state.mode === 'artists' ? '#/' + state.scene.genre.s : '';
  if (location.hash !== h) history.replaceState(null, '', location.pathname + h);
}

// ---- Auswahl & Wiedergabe ----
function favSongs(entry) { return entry.songs.filter(s => s.id).map(s => ({ t: s.t, url: '/api/deezer/' + s.id + '.mp3' })); }
function updateCardText() {
  const item = state.selected.item;
  $('card-name').textContent = item.n; $('card-name').style.color = item.col;
  if (state.playlist) {
    const pl = state.playlist, n = pl.songs.length;
    $('card-example').textContent = n > 1 ? `♥ ${n} Lieder · ${pl.idx + 1}/${n}: ${pl.songs[pl.idx].t}` : `♥ ${pl.songs[0].t}`;
  } else if (item.fav) $('card-example').textContent = '♥ ' + item.fav.songs.map(s => s.t).join(' · ');
  else $('card-example').textContent = item.e || '';
}
function select(item, autoplay = true) {
  const scene = state.mode === 'artists' && state.scene.items.includes(item) ? state.scene : MAP;
  const same = state.selected && state.selected.item === item;
  if (!same) { const songs = item.fav ? favSongs(item.fav) : []; state.playlist = songs.length ? { songs, idx: 0 } : null; }
  state.selected = { item, scene };
  const card = $('card');
  updateCardText();
  updateHeartButton();
  card.classList.toggle('no-dive', scene !== MAP);
  card.classList.add('show'); document.body.classList.add('card-open');
  if (autoplay && !same) play(item);
  state.dirty = true;
}
function clearSelection() {
  stopPlayback();
  state.selected = null;
  $('card').classList.remove('show'); document.body.classList.remove('card-open');
  state.dirty = true;
}
function play(item) {
  const src = state.playlist ? state.playlist.songs[state.playlist.idx].url : item.p;
  if (!src) return;
  audio.src = src; audio.play().catch(() => {});
  state.playing = true; $('card-play').classList.add('playing'); state.dirty = true;
}
function stopPlayback() {
  if (!state.playing && !audio.src) return;
  audio.pause(); audio.removeAttribute('src'); audio.load();
  state.playing = false; $('card-play').classList.remove('playing'); $('card-prog').style.width = '0'; state.dirty = true;
}
audio.addEventListener('ended', () => {
  const pl = state.playlist;
  if (pl && pl.idx + 1 < pl.songs.length && state.selected) { pl.idx++; updateCardText(); play(state.selected.item); return; }
  state.playing = false; $('card-play').classList.remove('playing'); $('card-prog').style.width = '0'; state.dirty = true;
});
audio.addEventListener('error', () => { state.playing = false; $('card-play').classList.remove('playing'); });
audio.addEventListener('timeupdate', () => { if (audio.duration) $('card-prog').style.width = (audio.currentTime / audio.duration * 100) + '%'; });
$('card-play').onclick = () => { if (!state.selected) return; if (state.playing) stopPlayback(); else play(state.selected.item); };
$('card-close').onclick = clearSelection;
$('card-dive').onclick = () => { if (state.selected && state.selected.scene === MAP) dive(state.selected.item.genre || state.selected.item); };

// ---- Treffer-Erkennung ----
function tappable(v) { return v.px >= TAP_FONT; }
/** Nächstes antippbares Wort um (sx,sy) innerhalb TAP_RADIUS; null, wenn keines */
function hitItem(sx, sy, radius = TAP_RADIUS) {
  let best = null, bestD = radius;
  for (const v of lastVis) {
    if (!tappable(v)) continue;
    const dx = Math.max(v.sx - sx, 0, sx - (v.sx + v.sw)), dy = Math.max(v.sy - sy, 0, sy - (v.sy + v.sh));
    const d = Math.hypot(dx, dy);
    if (d < bestD) { bestD = d; best = v.it; }
  }
  return best;
}
function hitTile(sx, sy) { return gridLayout ? gridLayout.tiles.findIndex(t => sx >= t.x && sx <= t.x + t.w && sy >= t.y && sy <= t.y + t.h) : -1; }

// ---- Zeiger-Eingabe (Finger & Maus) ----
const pointers = new Map();
let gesture = null;     // {x0,y0,t0,cam,moved,pinch:{d0,k0,w}}
canvas.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetische Events */ }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) gesture = { x0: e.clientX, y0: e.clientY, t0: performance.now(), cam: { ...state.cam }, moved: false, pinch: null };
  else if (pointers.size === 2 && gesture) {
    const [a, b] = [...pointers.values()];
    gesture.pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), k0: state.cam.k, w: s2w(state.cam, (a.x + b.x) / 2, (a.y + b.y) / 2) };
    gesture.moved = true;
  }
});
canvas.addEventListener('pointermove', e => {
  const sx = e.clientX, sy = e.clientY;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: sx, y: sy });
  const canPan = (state.mode === 'map' || state.mode === 'artists') && !state.transition;
  if (gesture && pointers.size === 2 && gesture.pinch && canPan) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const k = clamp(gesture.pinch.k0 * d / gesture.pinch.d0, minK() * 0.8, maxK());
    state.cam = camAt(gesture.pinch.w[0], gesture.pinch.w[1], k, mx, my);
    state.dirty = true; return;
  }
  if (gesture && pointers.size === 1 && canPan) {
    const dx = sx - gesture.x0, dy = sy - gesture.y0;
    if (gesture.moved || Math.hypot(dx, dy) > 8) {
      gesture.moved = true;
      state.cam = { ...state.cam, x: gesture.cam.x - dx / state.cam.k, y: gesture.cam.y - dy / state.cam.k };
      canvas.className = 'grabbing'; state.hover = null; state.dirty = true; return;
    }
  }
  if (e.pointerType !== 'mouse' || state.transition) return;
  // Maus-Hover
  if (state.mode === 'grid') {
    const t = hitTile(sx, sy);
    if (t !== state.hoverTile) { state.hoverTile = t; state.dirty = true; }
    canvas.className = t >= 0 ? 'pointer' : '';
  } else {
    const it = hitItem(sx, sy);
    if (it !== state.hover) { state.hover = it; state.dirty = true; if (it && state.mode === 'map') prefetch(it.s); }
    canvas.className = (it || (state.mode === 'map' && hitMarker(sx, sy))) ? 'pointer' : 'grab';
  }
});
let lastTap = { t: 0, x: 0, y: 0 };
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (!gesture) return;
  if (pointers.size > 0) { gesture.moved = true; return; }        // Pinch endet erst, wenn alle Finger weg sind
  const g = gesture; gesture = null;
  if (state.mode !== 'grid') canvas.className = 'grab';
  if (g.moved || state.transition) { if (state.mode !== 'grid' && !state.transition) snapZoom(); return; }
  if (performance.now() - g.t0 > 600) return;
  const sx = e.clientX, sy = e.clientY;
  const now = performance.now(), dbl = now - lastTap.t < 320 && Math.hypot(sx - lastTap.x, sy - lastTap.y) < 30;
  lastTap = { t: now, x: sx, y: sy };
  tap(sx, sy, dbl);
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
function snapZoom() {   // nach Pinch: zu weit herausgezoomt → zur Übersicht bzw. zurück auf Minimum
  if (state.mode === 'map' && state.cam.k < minK()) { state.stack = []; transMapToGrid(() => afterModeChange()); }
  else if (state.mode === 'artists' && state.cam.k < minK()) flyTo({ ...state.cam, k: minK() }, 300);
}
function tap(sx, sy, dbl) {
  burst(sx, sy, 10);
  if (state.mode === 'grid') { const t = hitTile(sx, sy); if (t >= 0) enterBand(t); return; }
  const m = state.mode === 'map' ? hitMarker(sx, sy) : null;
  if (m) { if (!dbl) select(m.entry.item); return; }
  const it = hitItem(sx, sy);
  if (it) { if (!dbl) select(it); return; }
  zoomInAt(sx, sy);
}
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (state.transition || state.mode === 'grid') return;
  const [wx, wy] = s2w(state.cam, e.clientX, e.clientY);
  let k = state.cam.k * Math.exp(-e.deltaY * 0.0015);
  if (state.mode === 'map' && k < minK()) { state.stack = []; transMapToGrid(() => afterModeChange()); return; }
  k = clamp(k, minK(), maxK());
  state.cam = camAt(wx, wy, k, e.clientX, e.clientY);
  state.hover = null; state.dirty = true;
}, { passive: false });
canvas.addEventListener('contextmenu', e => { e.preventDefault(); goBack(); });
let prefetchTimer = 0;
function prefetch(slug) { clearTimeout(prefetchTimer); prefetchTimer = setTimeout(() => loadGenre(slug).catch(() => {}), 250); }

window.addEventListener('keydown', e => {
  if (e.target === $('search')) return;
  if (e.key === 'Escape' || e.key === 'Backspace') { e.preventDefault(); if (state.selected) clearSelection(); else goBack(); }
  if (e.key === ' ' && state.selected) { e.preventDefault(); $('card-play').click(); }
  if (e.key === 'Enter' && state.selected && state.selected.scene === MAP) dive(state.selected.item);
  if (e.key === '/') { e.preventDefault(); openSearch(); }
});
$('back').onclick = goBack;

// ---- Suche ----
let selIdx = -1, resultItems = [];
function openSearch() { $('searchbox').classList.add('open'); $('search').focus(); }
function closeSearch() { $('searchbox').classList.remove('open'); $('results').classList.remove('open'); $('search').blur(); }
$('search-btn').onclick = () => $('searchbox').classList.contains('open') ? closeSearch() : openSearch();
function doSearch(q) {
  const res = $('results'); q = q.trim().toLowerCase();
  if (!q) { res.classList.remove('open'); return; }
  const starts = [], contains = [];
  for (const g of MAP.items) {
    const i = g.n.toLowerCase().indexOf(q);
    if (i === 0) starts.push(g); else if (i > 0) contains.push(g);
    if (starts.length > 40) break;
  }
  resultItems = [...starts, ...contains].slice(0, 30); selIdx = resultItems.length ? 0 : -1;
  res.innerHTML = '';
  resultItems.forEach((g, i) => {
    const li = document.createElement('li'); li.innerHTML = `<span style="color:${g.col}">${esc(g.n)}</span><span class="ex">${esc(g.e || '')}</span>`;
    if (i === selIdx) li.classList.add('sel');
    li.onpointerdown = ev => { ev.preventDefault(); pickResult(g); };
    res.appendChild(li);
  });
  res.classList.toggle('open', resultItems.length > 0);
}
function pickResult(g) { $('search').value = ''; closeSearch(); flyToGenre(g); }
$('search').addEventListener('input', e => doSearch(e.target.value));
$('search').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); if (!resultItems.length) return;
    selIdx = (selIdx + (e.key === 'ArrowDown' ? 1 : -1) + resultItems.length) % resultItems.length;
    [...$('results').children].forEach((li, i) => li.classList.toggle('sel', i === selIdx));
  } else if (e.key === 'Enter') { if (selIdx >= 0) pickResult(resultItems[selIdx]); }
  else if (e.key === 'Escape') closeSearch();
});

// ---- Ozean: Wasser, Lichtstrahlen, Fische, Blasen ----
const bgC = $('bg'), bgx = bgC.getContext('2d');
const fxC = $('fx'), fxx = fxC.getContext('2d');
const ocean = { depth: 0, target: 0, bubbles: [], fish: [], nextSchool: 0, rays: [], fxb: [], stream: 0, streamCenter: [0, 0], streamDir: 1, streamColor: '#fff', last: 0 };
const PALETTE = [['#0f4470', '#082a4c'], ['#082a4c', '#03142c'], ['#03122a', '#01050f']];   // [oben, unten] je Tiefe
function mixHex(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return `rgb(${Math.round(lerp(A[0], B[0], t))},${Math.round(lerp(A[1], B[1], t))},${Math.round(lerp(A[2], B[2], t))})`;
}
function oceanColor(idx) {
  const d = clamp(ocean.depth, 0, 2), i = Math.min(1, Math.floor(d)), t = d - i;
  return mixHex(PALETTE[i][idx], PALETTE[Math.min(2, i + 1)][idx], t);
}
function oceanInit() {
  ocean.bubbles = Array.from({ length: 26 }, () => ({ x: Math.random() * W, y: Math.random() * H, r: 1.5 + Math.random() * 3, v: 12 + Math.random() * 20, ph: Math.random() * 6.28 }));
  ocean.rays = Array.from({ length: 6 }, (_, i) => ({ x: (i + 0.5) / 6 + (Math.random() - 0.5) * 0.1, w: 0.05 + Math.random() * 0.08, sp: 0.15 + Math.random() * 0.2, ph: Math.random() * 6.28 }));
  ocean.nextSchool = performance.now() + 1500;
}
function spawnSchool(now) {
  const dir = Math.random() < 0.5 ? 1 : -1, big = Math.random() < 0.15;
  const n = big ? 1 : 4 + Math.floor(Math.random() * 8), baseY = TOPBAR + 40 + Math.random() * (H - TOPBAR - 160);
  const speed = (big ? 14 : 28 + Math.random() * 22), size = big ? 46 + Math.random() * 24 : 9 + Math.random() * 8;
  for (let i = 0; i < n; i++) {
    ocean.fish.push({ x: dir > 0 ? -60 - i * 34 - Math.random() * 30 : W + 60 + i * 34 + Math.random() * 30, y: baseY + (Math.random() - 0.5) * 70,
      vx: dir * speed * (0.9 + Math.random() * 0.2), s: size * (0.85 + Math.random() * 0.3), ph: Math.random() * 6.28, big });
  }
  ocean.nextSchool = now + 6000 + Math.random() * 8000;
}
function drawFish(f, now, col, alpha) {
  const dir = Math.sign(f.vx), s = f.s, wag = Math.sin(now / 160 + f.ph) * 0.35;
  bgx.save(); bgx.translate(f.x, f.y); bgx.scale(dir, 1); bgx.globalAlpha = alpha; bgx.fillStyle = col;
  bgx.beginPath(); bgx.ellipse(0, 0, s, s * 0.4, 0, 0, 6.2832); bgx.fill();
  bgx.beginPath(); bgx.moveTo(-s * 0.75, 0); bgx.lineTo(-s * 1.45, -s * 0.48 + wag * s); bgx.lineTo(-s * 1.45, s * 0.48 + wag * s); bgx.closePath(); bgx.fill();
  bgx.restore();
}
function drawOcean(now, dt) {
  ocean.depth += (ocean.target - ocean.depth) * Math.min(1, dt * 1.6);
  const d = clamp(ocean.depth, 0, 2);
  const g = bgx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, oceanColor(0)); g.addColorStop(1, oceanColor(1));
  bgx.fillStyle = g; bgx.fillRect(0, 0, W, H);
  // Lichtstrahlen von der Oberfläche
  const rayA = 0.1 * clamp(1 - d * 0.7, 0, 1);
  if (rayA > 0.005) {
    bgx.save(); bgx.globalCompositeOperation = 'lighter';
    for (const r of ocean.rays) {
      const sway = Math.sin(now / 1000 * r.sp + r.ph) * 0.06;
      const x0 = (r.x + sway) * W, w = r.w * W;
      const lg = bgx.createLinearGradient(0, 0, 0, H * 0.9);
      lg.addColorStop(0, `rgba(170,220,255,${rayA})`); lg.addColorStop(1, 'rgba(170,220,255,0)');
      bgx.fillStyle = lg; bgx.beginPath(); bgx.moveTo(x0 - w * 0.3, 0); bgx.lineTo(x0 + w * 0.3, 0); bgx.lineTo(x0 + w * 1.6 + sway * W, H * 0.9); bgx.lineTo(x0 - w * 1.6 + sway * W, H * 0.9); bgx.closePath(); bgx.fill();
    }
    bgx.restore();
  }
  // Fische: oben dunkle Silhouetten, in der Tiefe schwach leuchtend
  if (now > ocean.nextSchool) spawnSchool(now);
  const fishCol = `rgb(${Math.round(lerp(3, 130, d / 2))},${Math.round(lerp(14, 205, d / 2))},${Math.round(lerp(34, 255, d / 2))})`;
  const fishA = lerp(0.45, 0.28, d / 2);
  for (const f of ocean.fish) { f.x += f.vx * dt; f.y += Math.sin(now / 900 + f.ph) * 6 * dt; drawFish(f, now, fishCol, fishA * (f.big ? 0.6 : 1)); }
  ocean.fish = ocean.fish.filter(f => f.x > -200 && f.x < W + 200);
  // treibende Blasen
  bgx.save(); bgx.strokeStyle = 'rgba(200,235,255,0.35)'; bgx.lineWidth = 1;
  for (const b of ocean.bubbles) {
    b.y -= b.v * dt; b.x += Math.sin(now / 700 + b.ph) * 8 * dt;
    if (b.y < -10) { b.y = H + 10; b.x = Math.random() * W; }
    bgx.beginPath(); bgx.arc(b.x, b.y, b.r, 0, 6.2832); bgx.stroke();
  }
  bgx.restore();
}
/** Vordergrund-Effekte: Blasen-Bursts und Blasenstrom */
function burst(x, y, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 6.2832, v = 40 + Math.random() * 90;
    ocean.fxb.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, r: 2 + Math.random() * 4, life: 0.7 + Math.random() * 0.5, age: 0 });
  }
}
function drawFx(now, dt) {
  if (ocean.stream > 0.01) {
    const [cx, cy] = ocean.streamCenter, n = Math.round(ocean.stream * 9);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.2832, r0 = 10 + Math.random() * 40, sp = 200 + Math.random() * 500;
      ocean.fxb.push({ x: cx + Math.cos(a) * r0, y: cy + Math.sin(a) * r0, vx: Math.cos(a) * sp * ocean.stream, vy: Math.sin(a) * sp * ocean.stream - 160 * ocean.streamDir,
        r: 1.5 + Math.random() * 5, life: 0.5 + Math.random() * 0.5, age: 0, col: Math.random() < 0.5 ? ocean.streamColor : null });
    }
  }
  if (!ocean.fxb.length) { if (ocean.fxDirty) { fxx.clearRect(0, 0, W, H); ocean.fxDirty = false; } return; }
  fxx.clearRect(0, 0, W, H); ocean.fxDirty = true;
  fxx.save(); fxx.lineWidth = 1.2;
  for (const b of ocean.fxb) {
    b.age += dt; b.x += b.vx * dt; b.y += b.vy * dt; b.vy -= 50 * dt; b.vx *= (1 - 1.5 * dt);
    const a = clamp(1 - b.age / b.life, 0, 1);
    fxx.globalAlpha = a * 0.8; fxx.strokeStyle = b.col || 'rgba(220,245,255,1)';
    fxx.beginPath(); fxx.arc(b.x, b.y, b.r * (0.6 + 0.4 * a), 0, 6.2832); fxx.stroke();
    fxx.globalAlpha = a * 0.25; fxx.fillStyle = b.col || '#dff5ff'; fxx.fill();
  }
  fxx.restore();
  ocean.fxb = ocean.fxb.filter(b => b.age < b.life);
}

// ---- Deezer-Modus: Herzen-Panel und Herz-Knopf (optional, per ?deezer=<key>) ----
function dzFetch(path, opts = {}) {
  return fetch(path, { ...opts, headers: { 'X-Deezer-Key': dz.key, ...(opts.headers || {}) } }).then(r => r.json());
}
async function dzInit() {
  const m = location.search.match(/[?&]deezer=([^&]+)/);
  if (m) { localStorage.setItem('deezerKey', decodeURIComponent(m[1])); history.replaceState(null, '', location.pathname + location.hash); }
  dz.key = localStorage.getItem('deezerKey') || '';
  if (!dz.key) return;
  const me = await dzFetch('/api/deezer/me').catch(() => null);
  if (!me || me.error === 'deezer mode off' || me.error === 'bad key') { console.warn('Deezer-Modus nicht aktiv', me); return; }
  $('hearts-btn').hidden = false; $('hearts').hidden = false;
  dz.loggedIn = !!me.logged_in; dz.canWrite = me.can_write !== false; dz.profile = me.profile || me.name;
  $('hearts-status').textContent = dz.loggedIn
    ? (me.profile && me.profile !== me.name ? `Profil ${me.profile} · angemeldet als ${me.name}` : 'verbunden als ' + (me.name || ''))
    : (me.error ? String(me.error) : 'nicht verbunden');
  $('hearts-login').hidden = dz.loggedIn || /arl/i.test(me.error || '');
  if (dz.loggedIn) { dzLoadLoved(); dzTogglePanel(true); }
}
async function dzLoadLoved(refresh = false) {
  $('hearts-status').textContent = 'lade Herzen …';
  const r = await dzFetch('/api/deezer/loved' + (refresh ? '?refresh=1' : '')).catch(e => ({ error: String(e) }));
  if (r.error) { $('hearts-status').textContent = 'Fehler: ' + JSON.stringify(r.error).slice(0, 80); return; }
  dz.tracks = r.tracks;
  dz.byName = new Map();
  for (const t of dz.tracks) { if (!dz.byName.has(t.a)) dz.byName.set(t.a, []); dz.byName.get(t.a).push(t); }
  const located = dz.tracks.filter(t => t.s).length;
  $('hearts-status').textContent = `${dz.profile ? dz.profile + ': ' : ''}${dz.tracks.length} Lieder, ${located} auf der Karte` + (dz.canWrite ? '' : ' · Herzen setzen: Cookie vom Profil ' + dz.profile + ' nötig');
  dzMergeIntoFavorites();
  dzRenderList();
}
/** Live-Herzen als rosa Marker: Artists, die noch nicht aus der CSV bekannt sind, ergänzen */
function dzMergeIntoFavorites() {
  let added = 0;
  for (const [name, tracks] of dz.byName) {
    const slug = tracks.find(t => t.s)?.s; if (!slug) continue;
    const g = genres.bySlug.get(slug); if (!g) continue;
    const known = [...fav.byName.values()].find(a => a.name === name) || fav.byName.get(name);
    if (known) { known.live = tracks; continue; }
    const a = { name, match: name, primary: slug, genres: [{ s: slug, r: 0 }], songs: tracks.map(t => ({ t: t.t, id: String(t.id) })), live: tracks };
    a.item = { n: name, col: FAV_COLOR, e: '', p: '', z: 100, w: 0, h: 0, fav: a, genre: g };
    fav.byName.set(name, a);
    if (!fav.byGenre.has(slug)) fav.byGenre.set(slug, { genre: g, artists: [] });
    const entry = fav.byGenre.get(slug); entry.artists.push(a); entry.pos = null;
    added++;
  }
  fav.list = [...fav.byGenre.values()]; fav.loaded = true;
  if (added) { state.dirty = true; updateHint(); }
}
function dzRenderList() {
  const ul = $('hearts-list'); ul.innerHTML = '';
  const q = $('hearts-filter').value.trim().toLowerCase();
  const frag = document.createDocumentFragment();
  const list = dz.sort === 'artist' ? [...dz.tracks].sort((a, b) => a.a.localeCompare(b.a, 'de') || a.t.localeCompare(b.t, 'de')) : dz.tracks;
  for (const t of list) {
    if (q && !(t.t.toLowerCase().includes(q) || t.a.toLowerCase().includes(q))) continue;
    const li = document.createElement('li');
    const g = t.s && genres.bySlug.get(t.s);
    li.innerHTML = `<span class="t">${esc(t.t)}</span><span class="a">${esc(t.a)}${g ? ` · <i>${esc(g.n)}</i>` : ''}</span>`;
    if (!g) li.classList.add('nowhere');
    else li.onclick = () => dzJump(t, g);
    frag.appendChild(li);
  }
  ul.appendChild(frag);
}
/** Vom Herzen-Eintrag an die Stelle im Ozean springen */
function dzJump(track, g) {
  if (state.transition) return;
  const entry = fav.byName.get(track.a) || [...fav.byName.values()].find(a => a.name === track.a);
  const after = () => { if (entry && entry.item) { select(entry.item, false); } else select(g, false); };
  const k = Math.max(TAP_FONT + 6, 26) / (BASE_FONT * g.z / 100);
  const [vcx, vcy] = viewCenter('map');
  const target = camAt(g.cx, g.cy, k, vcx, vcy);
  if (state.mode === 'grid') { pushState('Oberfläche'); transGridToMap(bandOfCam({ y: g.cy }), target, after); }
  else if (state.mode === 'map') flyTo(target, 900, after);
  else {
    while (state.stack.length && state.stack[state.stack.length - 1].mode !== 'map') state.stack.pop();
    if (!state.stack.length) state.stack.push({ mode: 'grid', cam: { x: 0, y: 0, k: 1 }, scene: null, label: 'Oberfläche' });
    if (state.stack[state.stack.length - 1].mode === 'map') state.stack.pop();
    transSurface(target, after);
  }
  if (W <= 700) dzTogglePanel(false);
}
function dzTogglePanel(open) {
  dz.open = open === undefined ? !dz.open : open;
  $('hearts').classList.toggle('show', dz.open); $('hearts-btn').classList.toggle('on', dz.open); document.body.classList.toggle('hearts-open', dz.open);
  state.dirty = true;
}
/** Herz-Knopf auf der Karte: Beispielsong des gewählten Genres/Artists bei Deezer suchen und herzen */
function parseExample(e) { const m = (e || '').match(/^(.*?)\s+"(.*)"\s*$/); return m ? { a: m[1], t: m[2] } : null; }
function updateHeartButton() {
  const b = $('card-heart');
  if (!dz.key || !dz.loggedIn || !dz.canWrite || !state.selected) { b.hidden = true; return; }
  const item = state.selected.item;
  if (item.fav || !parseExample(item.e)) { b.hidden = true; return; }
  b.hidden = false; b.className = ''; b.textContent = '♥'; b.title = 'Diesen Song zu deinen Deezer-Herzen';
}
async function dzLoveCurrent() {
  const item = state.selected && state.selected.item, ex = item && parseExample(item.e);
  if (!ex) return;
  const b = $('card-heart'); b.classList.add('busy');
  const tries = [`artist:"${ex.a}" track:"${ex.t.replace(/\s*[-(].*$/, '')}"`, `${ex.a} ${ex.t}`];
  let hit = null;
  for (const q of tries) {
    const r = await dzFetch('/api/deezer/search?q=' + encodeURIComponent(q)).catch(() => null);
    if (r && r.results && r.results.length) { hit = r.results[0]; break; }
  }
  if (!hit) { b.classList.remove('busy'); b.textContent = '?'; b.title = 'Bei Deezer nicht gefunden'; return; }
  const res = await dzFetch('/api/deezer/love?track_id=' + hit.id, { method: 'POST' }).catch(() => null);
  b.classList.remove('busy');
  if (res && res.ok) {
    b.classList.add('done'); b.title = `Gespeichert: ${hit.a} – ${hit.t}`;
    $('card-example').textContent = (res.already ? '♥ schon in deinen Herzen: ' : '♥ gespeichert: ') + `${hit.a} – ${hit.t}`;
    if (res.already) return;
    dz.tracks.unshift({ id: hit.id, t: hit.t, a: hit.a, s: null }); dzRenderList();
    dzFetch('/api/locate?names=' + encodeURIComponent(hit.a)).then(loc => { const l = loc[hit.a]; if (l) { dz.tracks[0].s = l[0]; dz.byName = new Map(); for (const t of dz.tracks) { if (!dz.byName.has(t.a)) dz.byName.set(t.a, []); dz.byName.get(t.a).push(t); } dzMergeIntoFavorites(); dzRenderList(); } }).catch(() => {});
  } else { b.textContent = '!'; b.title = 'Speichern fehlgeschlagen: ' + JSON.stringify(res); }
}
$('hearts-btn').onclick = () => dzTogglePanel();
$('hearts-login').onclick = () => { location.href = '/deezer/login?key=' + encodeURIComponent(dz.key); };
$('hearts-filter').addEventListener('input', dzRenderList);
$('hearts-sort').onclick = () => { dz.sort = dz.sort === 'new' ? 'artist' : 'new'; $('hearts-sort').textContent = dz.sort === 'new' ? 'neueste' : 'A–Z'; dzRenderList(); };
$('card-heart').onclick = dzLoveCurrent;

// ---- Hauptschleife ----
function loop(now) {
  const dt = Math.min(0.05, (now - (ocean.last || now)) / 1000); ocean.last = now;
  drawOcean(now, dt);
  if (state.dirty || state.transition || state.playing) { state.dirty = false; render(now); }
  if (!state.transition) ocean.stream = 0;
  drawFx(now, dt);
  requestAnimationFrame(loop);
}

// ---- Start ----
async function init() {
  const hashMatch = location.hash.match(/^#\/([a-z0-9]+)$/);
  resize();
  const data = await fetch('/api/genres').then(r => r.json());
  genres = { bySlug: new Map() };
  MAP = { w: data.w, h: data.h, items: prepareItems(data.genres) };
  for (const g of MAP.items) genres.bySlug.set(g.s, g);
  buildBands(); layoutGrid(); oceanInit();
  loadFavorites().then(dzInit);
  window.addEventListener('resize', resize);
  $('loading').classList.add('hide');
  afterModeChange();
  requestAnimationFrame(loop);
  if (hashMatch && genres.bySlug.has(hashMatch[1])) {
    const g = genres.bySlug.get(hashMatch[1]);
    state.stack.push({ mode: 'grid', cam: { x: 0, y: 0, k: 1 }, scene: null, label: 'Oberfläche' });
    const k = 26 / (BASE_FONT * g.z / 100), [vcx, vcy] = viewCenter('map');
    state.mode = 'map'; state.cam = camAt(g.cx, g.cy, k, vcx, vcy);
    state.stack.push({ mode: 'map', cam: { ...state.cam }, scene: null, label: bandLabel(bandOfCam({ y: g.cy })) });
    select(g, false);
    transDive(g, loadGenre(g.s).catch(() => emptyScene()));
  }
}
init().catch(err => { $('loading').textContent = 'Fehler beim Laden: ' + err.message; console.error(err); });
