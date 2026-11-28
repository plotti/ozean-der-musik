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
const INDEX_W = 200;                   // Breite der Genre-Leiste rechts
const K_JUMP = 1.4;                    // Zoom beim Sprung zu einem Genre (Leiste, Suche, Herzen): Nachbarschaft gut lesbar
const MAIN_GENRES = ['techno', 'house', 'drum and bass', 'trance', 'edm', 'reggaeton', 'schlager', 'dance pop', 'pop', 'k-pop', 'trap', 'rap', 'r&b',
  'latin pop', 'hip hop', 'reggae', 'punk', 'metal', 'german hip hop', 'indie rock', 'hard rock', 'rock', 'country', 'classic rock', 'kindermusik',
  'singer-songwriter', 'folk', 'hoerspiel', 'soul', 'blues', 'jazz', 'classical'];
const TOPBAR = 68;
const FAV_COLOR = '#ff8fb1';          // Farbe der eigenen Lieder

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const $ = id => document.getElementById(id);
const audio = $('audio');

let W = 0, H = 0, DPR = 1;
let genres = null, MAP = null;
let bands = [], mainGenres = [];

const state = {
  mode: 'map',
  cam: { x: 0, y: 0, k: 1 },
  scene: null,
  stack: [],
  hover: null,                 // nur Maus
  transition: null,
  selected: null,              // {item, scene}  – die Auswahl-Karte
  playing: false,
  playlist: null,              // {songs:[{t,url}], idx} für eigene Lieder
  dirty: true,
};
const fav = { loaded: false, list: [], byName: new Map(), byGenre: new Map() };
const dz = { key: '', open: false, loggedIn: false, canWrite: false, profile: '' };
const lib = { source: 'none', tracks: [], sort: 'new' };   // Lieblingslieder: {t, a, al, dz, sp, s, m, ts}; source: server | import | deezer   // Deezer-Modus (Feature-Flag)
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
  const bottom = mode === 'artists' ? 160 : 40, left = dz.open && W > 700 ? 340 : 0, right = mode === 'map' && W > 700 ? INDEX_W : 0;
  return { x: left, y: TOPBAR, w: W - left - right, h: H - TOPBAR - bottom };
}
function viewCenter(mode) { const r = viewRect(mode); return [r.x + r.w / 2, r.y + r.h / 2]; }
function maxK() { return state.mode === 'artists' ? 10 : 7; }
function minK() {
  if (state.mode === 'artists') return artistsFitCam(state.scene).k * 0.85;
  return fitWidthK() * 0.5;
}
function fitWidthK() { return (viewRect('map').w - 40) / MAP.w; }
/** Startansicht: Kartenbreite einpassen, oben beginnen */
function initialCam() {
  const vr = viewRect('map'), k = Math.max(fitWidthK(), K_READABLE);
  return camAt(MAP.w / 2, 0, k, vr.x + vr.w / 2, vr.y + 20);
}
/** Kamera auf die Karte begrenzen (etwas Rand erlaubt) */
function clampCam(cam, mode = state.mode) {
  // Grenzen: die Karte bzw. das Rechteck, in dem die Künstler tatsächlich liegen
  let bx0 = 0, by0 = 0, bx1 = MAP.w, by1 = MAP.h, m = 120;
  if (mode === 'artists') { if (!state.scene) return cam; const b = state.scene.bbox; bx0 = b.x0; by0 = b.y0; bx1 = b.x1; by1 = b.y1; m = 60; }
  const vr = viewRect(mode);
  const [x0, y0] = s2w(cam, vr.x, vr.y), [x1, y1] = s2w(cam, vr.x + vr.w, vr.y + vr.h);
  let dx = 0, dy = 0;
  if (x1 - x0 >= bx1 - bx0 + 2 * m) dx = (bx0 + bx1) / 2 - (x0 + x1) / 2;
  else if (x0 < bx0 - m) dx = bx0 - m - x0; else if (x1 > bx1 + m) dx = bx1 + m - x1;
  if (y1 - y0 >= by1 - by0 + 2 * m) dy = (by0 + by1) / 2 - (y0 + y1) / 2;
  else if (y0 < by0 - m) dy = by0 - m - y0; else if (y1 > by1 + m) dy = by1 + m - y1;
  return { ...cam, x: cam.x + dx, y: cam.y + dy };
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
  if (MAP && state.mode === 'map') state.cam = clampCam(state.cam);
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
      if (it.fav && px >= 9) { ctx.font = `${px * 0.7}px ${fontFamily()}`; ctx.fillText('♥', sx + sw + px * 0.25, sy + px * 0.15); lastFont = ''; }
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
  if (state.mode === 'map') { lastVis = drawItems(MAP.items, state.cam, 1, { tapDim: true }); drawMarkers(state.cam, 1, true); updateOrientation(); }
  else if (state.mode === 'artists' && state.scene) {
    drawSceneBackdrop(state.scene, state.cam, 1);
    lastVis = drawItems(state.scene.items, state.cam, 1, { tapDim: true });
  }
  if (state.mode === 'artists' && state.scene.exampleItem && !(state.selected && state.selected.scene === state.scene)) {
    const v = lastVis.find(v => v.it === state.scene.exampleItem); if (v) drawHighlight(v, '#ffffff');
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
    done() { state.mode = 'map'; state.scene = null; state.cam = mapCam; state.stack = []; afterModeChange(); done && done(); },
  });
}
function transHop(genre, loader, done) {
  // Nachbar-Sprung auf gleicher Tiefe: seitliches Verwischen in Richtung des Ziels, keine Blasen
  const sceneA = state.scene, camA0 = state.cam, g0 = sceneA.genre;
  let dx = genre.cx - g0.cx, dy = genre.cy - g0.cy; const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
  const D = Math.max(viewRect('artists').w, viewRect('artists').h) * 1.2;        // Strecke in Bildschirmpixeln
  let scene = null, camB1 = null;
  const wait = { ready: false };
  loader.then(data => { scene = makeArtistScene(genre, data); camB1 = artistsFitCam(scene); wait.ready = true; });
  startTransition({
    dur: 1100, waitFor: wait,
    draw(t) {
      const e = easeInOut(t), blur = Math.sin(Math.PI * t) * 12;
      ctx.save(); ctx.filter = `blur(${blur.toFixed(1)}px)`;
      const aA = 1 - smooth(0.3, 0.65, t);
      if (aA > 0) { const cam = { ...camA0, x: camA0.x + dx * e * D / camA0.k, y: camA0.y + dy * e * D / camA0.k }; drawSceneBackdrop(sceneA, cam, aA); drawItems(sceneA.items, cam, aA); }
      const aB = smooth(0.35, 0.7, t);
      if (scene && aB > 0) { const cam = { ...camB1, x: camB1.x - dx * (1 - e) * D / camB1.k, y: camB1.y - dy * (1 - e) * D / camB1.k }; drawSceneBackdrop(scene, cam, aB); drawItems(scene.items, cam, aB); }
      ctx.restore();
      if (!scene && t >= 0.5) {
        ctx.save(); ctx.globalAlpha = 0.6; ctx.fillStyle = '#fff'; ctx.font = `16px ${fontFamily()}`; ctx.textAlign = 'center';
        ctx.fillText('lade ' + genre.n + ' …', W / 2, H / 2 + 40); ctx.restore();
      }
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
  const b = scene.core, fit = fitCam(b.x0, b.y0, b.x1, b.y1, viewRect('artists'), 60);
  const [vcx, vcy] = viewCenter('artists');
  return camAt((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, clamp(fit.k, 0.8, 1.5), vcx, vcy);
}
function makeArtistScene(genre, data) {
  const items = prepareItems(data.artists.map(a => ({ ...a })));
  for (const it of items) { const f = fav.byName.get(it.n); if (f) { it.fav = f; it.col = FAV_COLOR; } }
  const bbox = items.length ? { x0: Math.min(...items.map(i => i.x)), y0: Math.min(...items.map(i => i.y)), x1: Math.max(...items.map(i => i.x + i.w)), y1: Math.max(...items.map(i => i.y + i.h)) }
    : { x0: 0, y0: 0, x1: data.w || 1538, y1: data.h || 936 };
  // Kern der Punkte (ohne Ausreisser): 8.–92. Perzentil, dafür wird die Startansicht zentriert
  const pct = (arr, p) => { const a = [...arr].sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; };
  const core = items.length >= 8 ? { x0: pct(items.map(i => i.cx), 0.08), x1: pct(items.map(i => i.cx), 0.92), y0: pct(items.map(i => i.cy), 0.08), y1: pct(items.map(i => i.cy), 0.92) } : bbox;
  const ex = parseExample(genre.e), exampleItem = ex ? items.find(i => i.n === ex.a) : null;
  return { type: 'artists', items, w: data.w || 1538, h: data.h || 936, genre, data, bbox, core, exampleItem };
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
  // Reihenfolge: im Browser importierte Sammlung > Beispielsammlung vom Server. Deezer-Live-Herzen kommen später in dzInit.
  const stored = libLoadStored();
  if (stored) { libApply(stored, 'import'); return; }
  try {
    const r = await fetch('/api/favorites'); if (!r.ok) return;
    const data = await r.json();
    const tracks = [];
    for (const a of data.artists) for (const sng of a.songs) tracks.push({ t: sng.t, a: a.name, m: a.match, dz: sng.id || '', s: a.primary, ts: sng.i || 0 });
    tracks.sort((x, y) => y.ts - x.ts);     // CSV-Export ist älteste zuerst → neueste nach oben
    libApply(tracks, 'server');
  } catch (e) { console.warn('Favoriten nicht geladen', e); }
}
const emptyScene = () => ({ artists: [], w: 1538, h: 936, nearby: { items: [] }, mirror: { items: [] } });

// ---- Navigation ----
function pushState(label, color) { state.stack.push({ mode: state.mode, cam: { ...state.cam }, scene: state.scene, label, color }); }
function dive(genre, after) {
  if (state.transition) return;
  const loader = loadGenre(genre.s).catch(err => { console.error(err); return emptyScene(); });
  // Auswahl behalten, wenn das Genre gerade spielt – die Musik läuft durch den Warp weiter
  if (!(state.selected && (state.selected.item === genre || state.selected.item.genre === genre))) select(genre, false);
  if (state.mode === 'map') { state.stack = [{ mode: 'map', label: 'Ozean' }]; transDive(genre, loader, after); }
  else if (state.mode === 'artists') transHop(genre, loader, after);
}
function goBack() {
  if (state.transition || state.mode !== 'artists') return;
  // Auftauchen: immer zur Karte, zentriert auf das Genre, in dem man gerade ist (auch nach Nachbar-Sprüngen)
  const g = state.scene.genre, [vcx, vcy] = viewCenter('map');
  state.stack = [];
  transSurface(clampCam(camAt(g.cx, g.cy, K_JUMP, vcx, vcy), 'map'), () => select(g, false));
}
function goToStackIndex() { goBack(); }
function flyToGenre(genre) {
  if (state.transition) return;
  const [vcx, vcy] = viewCenter('map');
  const target = camAt(genre.cx, genre.cy, K_JUMP, vcx, vcy);
  const after = () => select(genre, false);
  if (state.mode === 'map') flyTo(clampCam(target, 'map'), 900, after);
  else transSurface(clampCam(target, 'map'), after);
}
/** Künstler aus der Suche: ins Genre abtauchen und den Künstler auswählen */
function goToArtist(name, slug) {
  const g = genres.bySlug.get(slug); if (!g || state.transition) return;
  const pick = () => { const it = state.scene && state.scene.items.find(i => i.n === name); if (it) select(it, false); };
  if (state.mode === 'artists' && state.scene.genre === g) { pick(); return; }
  if (state.mode === 'artists') { dive(g, pick); return; }
  const [vcx, vcy] = viewCenter('map');
  flyTo(clampCam(camAt(g.cx, g.cy, K_JUMP, vcx, vcy), 'map'), 700, () => dive(g, pick));
}
/** Zoom an einen Bildschirmpunkt: so weit, dass Wörter dort antippbar werden */
function zoomInAt(sx, sy) {
  const k = clamp(Math.max(state.cam.k * 1.7, TAP_FONT / BASE_FONT), minK(), maxK());
  if (k <= state.cam.k * 1.01) return;
  const [wx, wy] = s2w(state.cam, sx, sy);
  const [vcx, vcy] = viewCenter(state.mode);
  flyTo(clampCam(camAt(wx, wy, k, vcx, vcy)), 600);
}

const DEPTH = { map: 1, artists: 2 };
function afterModeChange() {
  ocean.target = DEPTH[state.mode]; ocean.stream = 0;
  updateCrumbs(); updateChips(); updateHash(); updateHint();
  $('index').classList.toggle('show', state.mode === 'map');
  updateOrientation(true);
  $('credit').classList.toggle('show', state.mode === 'map');
  $('back').disabled = state.mode !== 'artists';
  if (state.mode === 'artists') $('card').classList.add('no-dive');
  state.dirty = true;
}
let orientBand = -1;
function updateOrientation(force = false) {
  const el = $('orient');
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
  updateIndexActive();
}
// ---- Genre-Leiste rechts: 32 Hauptgenres, Tipp scrollt dorthin ----
function buildIndex() {
  mainGenres = MAIN_GENRES.map(n => MAP.items.find(g => g.n === n)).filter(Boolean).sort((a, b) => a.cy - b.cy);
  const ul = $('index-list'); ul.innerHTML = '';
  for (const g of mainGenres) {
    const li = document.createElement('li'); li.textContent = g.n; li.style.color = g.col;
    li.onclick = () => flyToGenre(g);
    ul.appendChild(li);
  }
}
let indexActive = -1;
function updateIndexActive() {
  if (!mainGenres.length) return;
  const [, cy] = s2w(state.cam, 0, (viewRect('map').y + viewRect('map').y + viewRect('map').h) / 2);
  let best = 0;
  for (let i = 1; i < mainGenres.length; i++) if (Math.abs(mainGenres[i].cy - cy) < Math.abs(mainGenres[best].cy - cy)) best = i;
  if (best === indexActive) return;
  indexActive = best;
  const items = $('index-list').children;
  for (let i = 0; i < items.length; i++) items[i].classList.toggle('active', i === best);
  if (items[best]) items[best].scrollIntoView({ block: 'nearest' });
}
function updateHint() {
  const h = $('hint');
  h.textContent = state.mode === 'map' ? 'Wischen oder rechts ein Genre antippen · leuchtende Wörter spielen' + (fav.loaded ? ' · rosa Punkte: Lieblingslieder' : '')
    : 'Tippe einen Künstler, um ihn zu hören';
  h.classList.toggle('lifted', state.mode === 'artists');
}
function updateCrumbs() {
  // Zwei Ebenen: Ozean › Genre. Nachbar-Sprünge bleiben auf derselben Ebene und erzeugen keine weiteren Stufen.
  const el = $('crumbs'); el.innerHTML = '';
  const root = document.createElement('span'); root.className = 'crumb first' + (state.mode === 'map' ? ' current' : ''); root.textContent = state.mode === 'map' ? 'Ozean der Musik' : 'Ozean';
  if (state.mode !== 'map') root.onclick = goBack;
  el.appendChild(root);
  if (state.mode === 'artists') {
    const sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '›'; el.appendChild(sep);
    const c = document.createElement('span'); c.className = 'crumb current'; c.textContent = state.scene.genre.n;
    const d = document.createElement('i'); d.className = 'dot'; d.style.background = state.scene.genre.col; c.prepend(d);
    el.appendChild(c);
  }
}
function updateChips() {
  const el = $('chips'); el.innerHTML = '';
  const open = state.mode === 'artists';
  el.classList.toggle('show', open); document.body.classList.toggle('chips-open', open); $('card').classList.toggle('chips-open', open);
  if (!open) return;
  const g = state.scene.genre, data = state.scene.data;
  const up = document.createElement('button'); up.className = 'chip up'; up.textContent = '↑ Auftauchen';
  up.onclick = goBack; el.appendChild(up);
  const sep = document.createElement('span'); sep.className = 'sep'; el.appendChild(sep);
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
function favSongs(entry) { return entry.songs.map(s => ({ t: s.t, a: entry.name, id: s.id || '', sp: s.sp || '', url: s.id ? '/api/deezer/' + s.id + '.mp3' : '' })); }
/** Deezer-Titel zu Artist + Titel suchen (öffentliche Suche); null wenn nichts gefunden */
async function findDeezerTrack(artist, title) {
  const clean = title.replace(/\s*[-(].*$/, '');
  for (const q of [`artist:"${artist}" track:"${clean}"`, `${artist} ${clean}`]) {
    const r = await fetch('/api/deezer/search?q=' + encodeURIComponent(q)).then(r => r.json()).catch(() => null);
    const hit = r && r.results && r.results[0];
    if (hit) return hit;
  }
  return null;
}
function updateOpenLink() {
  // Vollständig abspielen geht nur bei den Diensten selbst: Links auf den aktuellen Titel bei Spotify und Deezer
  const a = $('card-open'), sp = $('card-spotify'), pl = state.playlist, item = state.selected && state.selected.item;
  const song = pl && pl.songs[pl.idx];
  a.textContent = 'Deezer ↗'; a.hidden = true; sp.hidden = true;
  const spId = song ? song.sp : (item && item.t);
  if (spId) { sp.href = 'https://open.spotify.com/track/' + spId; sp.hidden = false; }
  if (song && song.id) { a.href = 'https://www.deezer.com/track/' + song.id; a.hidden = false; return; }
  const q = song ? { a: song.a, t: song.t } : (item && parseExample(item.e));
  if (!q) return;
  findDeezerTrack(q.a, q.t).then(hit => {
    if (!hit || !state.selected || state.selected.item !== item) return;
    if (song) { song.id = hit.id; song.url = '/api/deezer/' + hit.id + '.mp3'; }
    a.href = 'https://www.deezer.com/track/' + hit.id; a.hidden = false;
  });
}
function updateCardText() {
  updateOpenLink();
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
  $('card').classList.remove('show'); document.body.classList.remove('card-open'); $('card-open').hidden = true; $('card-spotify').hidden = true;
  state.dirty = true;
}
function play(item) {
  const song = state.playlist && state.playlist.songs[state.playlist.idx];
  const src = song ? song.url : item.p;
  if (!src) {
    if (song && !song.tried) {        // Lied ohne Deezer-ID (z. B. Spotify-Import): Preview bei Deezer suchen
      song.tried = true;
      findDeezerTrack(song.a, song.t).then(hit => { if (hit && state.selected && state.selected.item === item) { song.id = hit.id; song.url = '/api/deezer/' + hit.id + '.mp3'; updateOpenLink(); play(item); } });
    }
    return;
  }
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
  const canPan = !state.transition;
  if (gesture && pointers.size === 2 && gesture.pinch && canPan) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const k = clamp(gesture.pinch.k0 * d / gesture.pinch.d0, minK() * 0.8, maxK());
    state.cam = clampCam(camAt(gesture.pinch.w[0], gesture.pinch.w[1], k, mx, my));
    state.dirty = true; return;
  }
  if (gesture && pointers.size === 1 && canPan) {
    const dx = sx - gesture.x0, dy = sy - gesture.y0;
    if (gesture.moved || Math.hypot(dx, dy) > 8) {
      gesture.moved = true;
      state.cam = clampCam({ ...state.cam, x: gesture.cam.x - dx / state.cam.k, y: gesture.cam.y - dy / state.cam.k });
      canvas.className = 'grabbing'; state.hover = null; state.dirty = true; return;
    }
  }
  if (e.pointerType !== 'mouse' || state.transition) return;
  // Maus-Hover
  const it = hitItem(sx, sy);
  if (it !== state.hover) { state.hover = it; state.dirty = true; if (it && state.mode === 'map') prefetch(it.s); }
  canvas.className = (it || (state.mode === 'map' && hitMarker(sx, sy))) ? 'pointer' : 'grab';
});
let lastTap = { t: 0, x: 0, y: 0 };
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (!gesture) return;
  if (pointers.size > 0) { gesture.moved = true; return; }        // Pinch endet erst, wenn alle Finger weg sind
  const g = gesture; gesture = null;
  canvas.className = 'grab';
  if (g.moved || state.transition) { if (!state.transition) snapZoom(); return; }
  if (performance.now() - g.t0 > 600) return;
  const sx = e.clientX, sy = e.clientY;
  const now = performance.now(), dbl = now - lastTap.t < 320 && Math.hypot(sx - lastTap.x, sy - lastTap.y) < 30;
  lastTap = { t: now, x: sx, y: sy };
  tap(sx, sy, dbl);
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
function snapZoom() {   // nach Pinch: zu weit herausgezoomt → zurück auf Minimum
  if (state.cam.k < minK()) flyTo(clampCam({ ...state.cam, k: minK() }), 300);
}
function tap(sx, sy, dbl) {
  burst(sx, sy, 10);
  const m = state.mode === 'map' ? hitMarker(sx, sy) : null;
  if (m) { if (!dbl) select(m.entry.item); return; }
  const it = hitItem(sx, sy);
  if (it) { if (!dbl) select(it); return; }
  zoomInAt(sx, sy);
}
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (state.transition) return;
  if (!e.ctrlKey && !e.metaKey) {       // Rad / Trackpad: scrollen wie auf der Originalseite
    state.cam = clampCam({ ...state.cam, x: state.cam.x + e.deltaX / state.cam.k, y: state.cam.y + e.deltaY / state.cam.k });
    state.hover = null; state.dirty = true; return;
  }
  const [wx, wy] = s2w(state.cam, e.clientX, e.clientY);     // Ctrl+Rad / Pinch am Trackpad: zoomen
  const k = clamp(state.cam.k * Math.exp(-e.deltaY * 0.01), minK(), maxK());
  state.cam = clampCam(camAt(wx, wy, k, e.clientX, e.clientY));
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
function zoomBy(f) {
  if (state.transition) return;
  const k = clamp(state.cam.k * f, minK(), maxK());
  const [vcx, vcy] = viewCenter(state.mode), [wx, wy] = s2w(state.cam, vcx, vcy);
  flyTo(clampCam(camAt(wx, wy, k, vcx, vcy)), 350);
}
$('zoom-in').onclick = () => zoomBy(1.6);
$('zoom-out').onclick = () => zoomBy(1 / 1.6);

// ---- Suche ----
let selIdx = -1, resultItems = [], searchSeq = 0;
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
  const genreHits = [...starts, ...contains].slice(0, 12).map(g => ({ kind: 'genre', g }));
  renderResults(genreHits, []);
  const seq = ++searchSeq;
  fetch('/api/artists?q=' + encodeURIComponent(q)).then(r => r.json()).then(r => {
    if (seq !== searchSeq) return;
    const hits = (r.results || []).map(a => ({ kind: 'artist', a }));
    if (q.length >= 3) hits.push({ kind: 'external', q });
    renderResults(genreHits, hits);
  }).catch(() => {});
}
/** Künstler ausserhalb des Katalogs: über Deezer und seine ähnlichen Künstler verorten */
async function locateExternal(q) {
  const res = $('results');
  res.innerHTML = `<li class="head">Suche „${esc(q)}“ bei Deezer …</li>`; res.classList.add('open');
  const r = await fetch('/api/locate_external?q=' + encodeURIComponent(q)).then(r => r.json()).catch(() => null);
  if (!r || !r.found || !r.slug) { res.innerHTML = `<li class="head">${r && r.found ? 'Keine Nachbarn im Katalog für ' + esc(r.name) : 'Bei Deezer nicht gefunden'}</li>`; return; }
  const g = genres.bySlug.get(r.slug);
  closeSearch(); $('search').value = '';
  const item = { n: r.name, col: '#ffffff', e: `≈ ${g.n}` + (r.via && r.via.length ? ` · ähnlich wie ${r.via.slice(0, 4).join(', ')}` : ''), p: r.top && r.top.id ? '/api/deezer/' + r.top.id + '.mp3' : '', z: 100, w: 0, h: 0, genre: g, ext: r };
  if (r.in_catalog) { goToArtist(r.name, r.slug); return; }
  const [vcx, vcy] = viewCenter('map');
  const target = clampCam(camAt(g.cx, g.cy, K_JUMP, vcx, vcy), 'map');
  const after = () => select(item, false);
  if (state.mode === 'map') flyTo(target, 900, after); else transSurface(target, after);
}
function renderResults(genreHits, artistHits) {
  const res = $('results');
  resultItems = [...genreHits, ...artistHits]; selIdx = resultItems.length ? 0 : -1;
  res.innerHTML = '';
  const addHead = txt => { const li = document.createElement('li'); li.className = 'head'; li.textContent = txt; res.appendChild(li); };
  if (genreHits.length) addHead('Genres');
  resultItems.forEach((it, i) => {
    if (i === genreHits.length && artistHits.length) addHead('Künstler');
    const li = document.createElement('li');
    if (it.kind === 'genre') li.innerHTML = `<span style="color:${it.g.col}">${esc(it.g.n)}</span><span class="ex">${esc(it.g.e || '')}</span>`;
    else if (it.kind === 'external') { li.className = 'external'; li.innerHTML = `<span>„${esc(it.q)}“ über Deezer verorten</span><span class="ex">nicht im Katalog?</span>`; }
    else { const g = genres.bySlug.get(it.a.s); li.innerHTML = `<span>${esc(it.a.n)}</span><span class="ex" style="color:${g ? g.col : ''}">${esc(g ? g.n : '')}</span>`; }
    if (i === selIdx) li.classList.add('sel');
    li.onpointerdown = ev => { ev.preventDefault(); pickResult(it); };
    res.appendChild(li);
  });
  res.classList.toggle('open', resultItems.length > 0);
}
function pickResult(it) {
  $('search').value = ''; closeSearch();
  if (it.kind === 'genre') flyToGenre(it.g); else if (it.kind === 'external') locateExternal(it.q); else goToArtist(it.a.n, it.a.s);
}
$('search').addEventListener('input', e => doSearch(e.target.value));
$('search').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); if (!resultItems.length) return;
    selIdx = (selIdx + (e.key === 'ArrowDown' ? 1 : -1) + resultItems.length) % resultItems.length;
    [...$('results').querySelectorAll('li:not(.head)')].forEach((li, i) => li.classList.toggle('sel', i === selIdx));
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

// ---- Lieblingslieder: Bibliothek (Import, Beispiel vom Server, Deezer-Live), Panel, Sprung ----
function libLoadStored() {
  try { const d = JSON.parse(localStorage.getItem('library') || 'null'); return d && Array.isArray(d.tracks) ? d.tracks : null; } catch (_) { return null; }
}
/** Bibliothek setzen: rosa Marker, Universum-Hervorhebung und Panel neu aufbauen */
function libApply(tracks, source) {
  lib.tracks = tracks; lib.source = source;
  fav.byName = new Map(); fav.byGenre = new Map();
  const byArtist = new Map();
  for (const t of tracks) { const k = t.a; if (!byArtist.has(k)) byArtist.set(k, []); byArtist.get(k).push(t); }
  for (const [name, list] of byArtist) {
    const first = list.find(t => t.s); if (!first) continue;
    const g = genres.bySlug.get(first.s); if (!g) continue;
    const a = { name, match: first.m || name, primary: first.s, songs: list.map(t => ({ t: t.t, id: t.dz ? String(t.dz) : '', sp: t.sp || '' })) };
    a.item = { n: name, col: FAV_COLOR, e: '', p: '', z: 100, w: 0, h: 0, fav: a, genre: g };
    fav.byName.set(a.match, a);
    if (!fav.byGenre.has(first.s)) fav.byGenre.set(first.s, { genre: g, artists: [] });
    fav.byGenre.get(first.s).artists.push(a);
  }
  fav.list = [...fav.byGenre.values()]; fav.loaded = tracks.length > 0;
  if (state.scene) for (const it of state.scene.items) { const f = fav.byName.get(it.n); it.fav = f || null; it.col = f ? FAV_COLOR : brighten(it.c); }
  libStatus(); libRenderList();
  $('import-help').hidden = source === 'import' || source === 'deezer';
  $('import-clear').hidden = source !== 'import';
  state.dirty = true; updateHint();
}
function libStatus() {
  const n = lib.tracks.length, m = lib.tracks.filter(t => t.s).length;
  const label = lib.source === 'import' ? 'Importiert' : lib.source === 'deezer' ? 'Deezer ' + (dz.profile || '') : lib.source === 'server' ? 'Beispiel: Plottis Sammlung' : '';
  $('hearts-status').textContent = n ? `${label} · ${n} Lieder, ${m} auf der Karte` : 'Noch keine Lieder';
}
function libRenderList() {
  const ul = $('hearts-list'); ul.innerHTML = '';
  const q = $('hearts-filter').value.trim().toLowerCase();
  const frag = document.createDocumentFragment();
  const list = lib.sort === 'artist' ? [...lib.tracks].sort((a, b) => a.a.localeCompare(b.a, 'de') || a.t.localeCompare(b.t, 'de'))
    : [...lib.tracks].sort((a, b) => (b.ts || 0) - (a.ts || 0));
  for (const t of list) {
    if (q && !(t.t.toLowerCase().includes(q) || t.a.toLowerCase().includes(q))) continue;
    const li = document.createElement('li');
    const g = t.s && genres.bySlug.get(t.s);
    li.innerHTML = `<span class="t">${esc(t.t)}</span><span class="a">${esc(t.a)}${g ? ` · <i>${esc(g.n)}</i>` : ''}</span>`;
    if (!g) li.classList.add('nowhere');
    else li.onclick = () => libJump(t, g);
    frag.appendChild(li);
  }
  ul.appendChild(frag);
}
/** Vom Listeneintrag an die Stelle im Ozean springen */
function libJump(track, g) {
  if (state.transition) return;
  const entry = [...fav.byName.values()].find(a => a.name === track.a);
  const after = () => { if (entry && entry.item) { select(entry.item, false); } else select(g, false); };
  const [vcx, vcy] = viewCenter('map');
  const target = clampCam(camAt(g.cx, g.cy, K_JUMP, vcx, vcy), 'map');
  if (state.mode === 'map') flyTo(target, 900, after);
  else transSurface(target, after);
  if (W <= 700) dzTogglePanel(false);
}
function dzTogglePanel(open) {
  dz.open = open === undefined ? !dz.open : open;
  $('hearts').classList.toggle('show', dz.open); $('hearts-btn').classList.toggle('on', dz.open); document.body.classList.toggle('hearts-open', dz.open);
  state.dirty = true;
}

// ---- Import: CSV aus TuneMyMusic (Deezer/Spotify → Datei), Exportify u. ä. ----
function parseCSV(text) {
  const rows = []; let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; } else field += c; }
    else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
function tracksFromCSV(text) {
  const rows = parseCSV(text.replace(/^﻿/, ''));
  if (rows.length < 2) throw new Error('Datei ist leer');
  const head = rows[0].map(h => h.trim().toLowerCase());
  const find = (...names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const findIncl = (...parts) => head.findIndex(h => parts.some(p => h.includes(p)));
  const iT = find('track name', 'title', 'track', 'song', 'track title', 'name'), iA = find('artist name', 'artist', 'artist name(s)', 'artists', 'artist names');
  if (iT < 0 || iA < 0) throw new Error('Spalten für Titel und Artist nicht gefunden (Kopfzeile: ' + rows[0].join(', ').slice(0, 80) + ')');
  const iAl = findIncl('album'), iDz = findIncl('deezer'), iSp = findIncl('spotify'), iUri = findIncl('uri'), iIsrc = findIncl('isrc');
  const iDate = find('added at', 'date added', 'added', 'date', 'time added', 'added_at');
  const out = [];
  rows.slice(1).forEach((r, idx) => {
    const t = (r[iT] || '').trim(), a = (r[iA] || '').trim(); if (!t || !a) return;
    let ts = idx + 1;                                        // ohne Datum: Dateireihenfolge, älteste zuerst (Deezer/TuneMyMusic)
    if (iDate >= 0 && r[iDate]) { const d = Date.parse(r[iDate]); if (!isNaN(d)) ts = d / 1000; }
    let sp = '';
    for (const i of [iSp, iUri]) { if (i >= 0 && r[i]) { const m = r[i].match(/([A-Za-z0-9]{22})/); if (m && (r[i].includes('spotify') || i === iSp)) { sp = m[1]; break; } } }
    const dzv = iDz >= 0 ? (r[iDz] || '').replace(/\D/g, '') : '';
    out.push({ t, a, al: iAl >= 0 ? (r[iAl] || '').trim() : '', dz: dzv, sp, isrc: iIsrc >= 0 ? (r[iIsrc] || '').trim() : '', ts });
  });
  if (!out.length) throw new Error('Keine Lieder in der Datei gefunden');
  return out;
}
async function locateTracks(tracks) {
  const names = [...new Set(tracks.map(t => t.a))];
  const loc = {};
  for (let i = 0; i < names.length; i += 500) {
    const r = await fetch('/api/locate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ names: names.slice(i, i + 500) }) }).then(r => r.json());
    Object.assign(loc, r);
  }
  for (const t of tracks) { const l = loc[t.a]; t.s = l ? l[0] : null; t.m = l ? l[2] : ''; }
  return tracks;
}
async function importFile(file) {
  const st = $('hearts-status');
  try {
    st.textContent = 'lese ' + file.name + ' …';
    const tracks = tracksFromCSV(await file.text());
    st.textContent = `${tracks.length} Lieder gelesen, verorte Artists …`;
    await locateTracks(tracks);
    localStorage.setItem('library', JSON.stringify({ v: 1, tracks, at: Date.now(), name: file.name }));
    libApply(tracks, 'import');
    locateMissingViaDeezer(tracks);
  } catch (e) { st.textContent = 'Import fehlgeschlagen: ' + e.message; }
  $('import-file').value = '';
}
/** Artists ohne Treffer im Katalog nachträglich über Deezer-Nachbarn verorten (im Hintergrund, max. 150) */
async function locateMissingViaDeezer(tracks) {
  const names = [...new Set(tracks.filter(t => !t.s).map(t => t.a))].slice(0, 150);
  if (!names.length) return;
  let done = 0, found = 0;
  for (const name of names) {
    if (lib.source !== 'import' || lib.tracks !== tracks) return;        // Bibliothek inzwischen gewechselt
    const r = await fetch('/api/locate_external?q=' + encodeURIComponent(name)).then(r => r.json()).catch(() => null);
    done++;
    if (r && r.found && r.slug) { found++; for (const t of tracks) if (t.a === name) { t.s = r.slug; t.m = r.in_catalog ? r.name : ''; t.ext = true; } }
    $('hearts-status').textContent = `verorte unbekannte Artists über Deezer … ${done}/${names.length}, ${found} gefunden`;
    if (done % 10 === 0) libApply(tracks, 'import');
  }
  localStorage.setItem('library', JSON.stringify({ v: 1, tracks, at: Date.now() }));
  libApply(tracks, 'import');
}
$('import-file').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; if (f) importFile(f); });
$('import-clear').onclick = () => { localStorage.removeItem('library'); libApply([], 'none'); loadFavorites(); };

// ---- Deezer-Modus (optional, per ?deezer=<key>): Live-Herzen und Herz-Knopf ----
function dzFetch(path, opts = {}) {
  return fetch(path, { ...opts, headers: { 'X-Deezer-Key': dz.key, ...(opts.headers || {}) } }).then(r => r.json());
}
function dzCaptureKey() {   // früh beim Start, bevor updateHash() die URL umschreibt
  const m = location.search.match(/[?&]deezer=([^&]+)/);
  if (m) { localStorage.setItem('deezerKey', decodeURIComponent(m[1])); history.replaceState(null, '', location.pathname + location.hash); }
}
async function dzInit() {
  dz.key = localStorage.getItem('deezerKey') || '';
  if (!dz.key) return;
  const me = await dzFetch('/api/deezer/me').catch(() => null);
  if (!me || me.error === 'deezer mode off' || me.error === 'bad key') { console.warn('Deezer-Modus nicht aktiv', me); return; }
  dz.loggedIn = !!me.logged_in; dz.canWrite = me.can_write !== false; dz.profile = me.profile || me.name || '';
  if (!dz.loggedIn) $('hearts-status').textContent = me.error ? String(me.error) : 'Deezer: nicht verbunden';
  $('hearts-login').hidden = dz.loggedIn || /arl/i.test(me.error || '');
  if (dz.loggedIn) { dzLoadLoved(); dzTogglePanel(true); }
  if (state.selected) { updateHeartButton(); updateOpenLink(); }
}
async function dzLoadLoved(refresh = false) {
  $('hearts-status').textContent = 'lade Herzen von Deezer …';
  const r = await dzFetch('/api/deezer/loved' + (refresh ? '?refresh=1' : '')).catch(e => ({ error: String(e) }));
  if (r.error) { $('hearts-status').textContent = 'Fehler: ' + JSON.stringify(r.error).slice(0, 80); return; }
  libApply(r.tracks.map(t => ({ t: t.t, a: t.a, al: t.al, dz: String(t.id), s: t.s, m: t.m || '', ts: t.ts })), 'deezer');
  if (!dz.canWrite) $('hearts-status').textContent += ' · Herzen setzen: Cookie vom Profil ' + dz.profile + ' nötig';
}
/** Herz-Knopf: Beispielsong des gewählten Genres/Artists bei Deezer suchen und herzen */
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
  const hit = await findDeezerTrack(ex.a, ex.t);
  if (!hit) { b.classList.remove('busy'); b.classList.add('err'); b.textContent = '?'; b.title = 'Bei Deezer nicht gefunden'; return; }
  const res = await dzFetch('/api/deezer/love?track_id=' + hit.id, { method: 'POST' }).catch(() => null);
  b.classList.remove('busy');
  if (res && res.ok) {
    b.classList.add('done'); b.title = `Gespeichert: ${hit.a} – ${hit.t}`;
    $('card-example').textContent = (res.already ? '♥ schon in deinen Herzen: ' : '♥ gespeichert: ') + `${hit.a} – ${hit.t}`;
    $('card-open').href = 'https://www.deezer.com/track/' + hit.id; $('card-open').hidden = false;
    if (res.already || lib.source !== 'deezer') return;
    const t = { t: hit.t, a: hit.a, al: hit.al, dz: String(hit.id), s: null, m: '' };
    const loc = await fetch('/api/locate?names=' + encodeURIComponent(hit.a)).then(r => r.json()).catch(() => ({}));
    if (loc[hit.a]) { t.s = loc[hit.a][0]; t.m = loc[hit.a][2]; }
    libApply([t, ...lib.tracks], 'deezer');
  } else { b.classList.add('err'); b.textContent = '!'; b.title = 'Speichern fehlgeschlagen: ' + JSON.stringify(res); }
}
$('hearts-btn').onclick = () => dzTogglePanel();
$('hearts-login').onclick = () => { location.href = '/deezer/login?key=' + encodeURIComponent(dz.key); };
$('hearts-filter').addEventListener('input', libRenderList);
$('hearts-sort').onclick = () => { lib.sort = lib.sort === 'new' ? 'artist' : 'new'; $('hearts-sort').textContent = lib.sort === 'new' ? 'neueste' : 'A–Z'; libRenderList(); };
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
  dzCaptureKey();
  resize();
  const data = await fetch('/api/genres').then(r => r.json());
  genres = { bySlug: new Map() };
  MAP = { w: data.w, h: data.h, items: prepareItems(data.genres) };
  for (const g of MAP.items) genres.bySlug.set(g.s, g);
  buildBands(); buildIndex(); oceanInit();
  ocean.depth = ocean.target = 1;
  state.cam = initialCam();
  loadFavorites().then(dzInit);
  window.addEventListener('resize', resize);
  $('loading').classList.add('hide');
  afterModeChange();
  requestAnimationFrame(loop);
  if (hashMatch && genres.bySlug.has(hashMatch[1])) {
    const g = genres.bySlug.get(hashMatch[1]);
    const k = 26 / (BASE_FONT * g.z / 100), [vcx, vcy] = viewCenter('map');
    state.cam = clampCam(camAt(g.cx, g.cy, k, vcx, vcy), 'map');
    state.stack.push({ mode: 'map', cam: { ...state.cam }, scene: null, label: 'Ozean', genre: g });
    select(g, false);
    transDive(g, loadGenre(g.s).catch(() => emptyScene()));
  }
}
init().catch(err => { $('loading').textContent = 'Fehler beim Laden: ' + err.message; console.error(err); });
