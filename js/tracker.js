// Слежение за столом без ARKit: точки узора стола отслеживаются по видео (пирамидальный Лукас–Канаде),
// по ним каждый кадр заново считается гомография «стол -> картинка» (RANSAC) и из неё поза камеры.
// У каждой точки запомнены её координаты на столе, поэтому ошибка не копится от кадра к кадру.
// Модуль без DOM: на вход — серая картинка Float32Array (0..1) уменьшенного кадра.
import { solveLinear, solveHomography, poseFromHomography, tableHomography } from './calib.js';

export const TRACK_CFG = {
  long: 320,          // длинная сторона уменьшенного кадра для слежения
  levels: 4,          // уровни пирамиды (больше — переживает более резкие движения)
  win: 4,             // окно ЛК: (2*win+1)^2
  iters: 12,
  maxPts: 160, minPts: 90,
  cell: 14,           // сетка поиска новых точек (в пикселях уменьшенного кадра)
  fbMax: 0.8,         // проверка «вперёд-назад», пикселей уменьшенного кадра
  ransacIters: 90, ransacPx: 6, // порог в пикселях видео
  minInliers: 14, minRatio: 0.35,
  redetectEvery: 6,
  zoneMargin: 0.2,    // точки берём и чуть за пределами зоны — это та же плоскость
};

// ---------- матрицы 3x3 ----------
export function applyH(H, x, y) {
  const w = H[2][0] * x + H[2][1] * y + H[2][2];
  return [(H[0][0] * x + H[0][1] * y + H[0][2]) / w, (H[1][0] * x + H[1][1] * y + H[1][2]) / w];
}
function mul3(A, B) {
  return A.map((r, i) => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
}
export function inv3(m) {
  const [a, b, c] = m[0], [d, e, f] = m[1], [g, h, i] = m[2];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}
function normalizer(pts) {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= pts.length; cy /= pts.length;
  let d = 0;
  for (const p of pts) d += Math.hypot(p[0] - cx, p[1] - cy);
  const s = Math.SQRT2 / Math.max(d / pts.length, 1e-12);
  return { T: [[s, 0, -s * cx], [0, s, -s * cy], [0, 0, 1]], Ti: [[1 / s, 0, cx], [0, 1 / s, cy], [0, 0, 1]], s, cx, cy };
}
// Гомография по N>=4 парам (нормализованный DLT, МНК)
export function fitHomography(src, dst) {
  const ns = normalizer(src), nd = normalizer(dst);
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0)), Atb = new Array(8).fill(0);
  for (let k = 0; k < src.length; k++) {
    const x = (src[k][0] - ns.cx) * ns.s, y = (src[k][1] - ns.cy) * ns.s;
    const u = (dst[k][0] - nd.cx) * nd.s, v = (dst[k][1] - nd.cy) * nd.s;
    for (const [row, rhs] of [[[x, y, 1, 0, 0, 0, -u * x, -u * y], u], [[0, 0, 0, x, y, 1, -v * x, -v * y], v]]) {
      for (let i = 0; i < 8; i++) { Atb[i] += row[i] * rhs; for (let j = 0; j < 8; j++) AtA[i][j] += row[i] * row[j]; }
    }
  }
  const h = solveLinear(AtA, Atb);
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
  const H = mul3(mul3(nd.Ti, Hn), ns.T);
  const k = H[2][2];
  return H.map(r => r.map(v => v / k));
}

// ---------- пирамида изображений ----------
function blur121(src, w, h) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, l = x > 0 ? src[i - 1] : src[i], r = x < w - 1 ? src[i + 1] : src[i];
    tmp[i] = (l + 2 * src[i] + r) * 0.25;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, u = y > 0 ? tmp[i - w] : tmp[i], d = y < h - 1 ? tmp[i + w] : tmp[i];
    out[i] = (u + 2 * tmp[i] + d) * 0.25;
  }
  return out;
}
export function buildPyramid(gray, w, h, levels) {
  const pyr = [];
  let img = blur121(gray, w, h), cw = w, ch = h;
  for (let L = 0; L < levels; L++) {
    const gx = new Float32Array(cw * ch), gy = new Float32Array(cw * ch);
    for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) {
      const i = y * cw + x;
      gx[i] = (img[i + 1] - img[i - 1]) * 0.5;
      gy[i] = (img[i + cw] - img[i - cw]) * 0.5;
    }
    pyr.push({ img, gx, gy, w: cw, h: ch });
    if (L < levels - 1) {
      const nw = cw >> 1, nh = ch >> 1, next = new Float32Array(nw * nh);
      for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
        const i = 2 * y * cw + 2 * x;
        next[y * nw + x] = (img[i] + img[i + 1] + img[i + cw] + img[i + cw + 1]) * 0.25;
      }
      img = next; cw = nw; ch = nh;
    }
  }
  return pyr;
}
function bil(a, w, x, y) {
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (a[i] * (1 - fx) + a[i + 1] * fx) * (1 - fy) + (a[i + w] * (1 - fx) + a[i + w + 1] * fx) * fy;
}

// ---------- Лукас–Канаде ----------
const WMAX = 81 * 4;
const bufI = new Float32Array(WMAX), bufX = new Float32Array(WMAX), bufY = new Float32Array(WMAX);
export function lkTrack(P, Q, x, y, win = TRACK_CFG.win, iters = TRACK_CFG.iters) {
  let gxs = 0, gys = 0;
  const n = (2 * win + 1) ** 2;
  for (let L = P.length - 1; L >= 0; L--) {
    const s = 1 << L, a = P[L], b = Q[L];
    const px = (x + 0.5) / s - 0.5, py = (y + 0.5) / s - 0.5;
    const lo = win + 1;
    if (px < lo || py < lo || px > a.w - lo - 1 || py > a.h - lo - 1) {
      if (L === 0) return null;
      gxs *= 2; gys *= 2; continue;
    }
    let sxx = 0, syy = 0, sxy = 0, k = 0;
    for (let dy = -win; dy <= win; dy++) for (let dx = -win; dx <= win; dx++, k++) {
      const xx = px + dx, yy = py + dy;
      bufI[k] = bil(a.img, a.w, xx, yy);
      const ix = bufX[k] = bil(a.gx, a.w, xx, yy), iy = bufY[k] = bil(a.gy, a.w, xx, yy);
      sxx += ix * ix; syy += iy * iy; sxy += ix * iy;
    }
    const det = sxx * syy - sxy * sxy;
    const minEig = (sxx + syy - Math.sqrt((sxx - syy) ** 2 + 4 * sxy * sxy)) / 2 / n;
    if (minEig < 1e-6 || det < 1e-14) {
      if (L === 0) return null;
      gxs *= 2; gys *= 2; continue;
    }
    let vx = 0, vy = 0;
    for (let it = 0; it < iters; it++) {
      const qx = px + gxs + vx, qy = py + gys + vy;
      if (qx < lo || qy < lo || qx > b.w - lo - 1 || qy > b.h - lo - 1) return null;
      let bx = 0, by = 0; k = 0;
      for (let dy = -win; dy <= win; dy++) for (let dx = -win; dx <= win; dx++, k++) {
        const diff = bufI[k] - bil(b.img, b.w, qx + dx, qy + dy);
        bx += diff * bufX[k]; by += diff * bufY[k];
      }
      const ex = (syy * bx - sxy * by) / det, ey = (sxx * by - sxy * bx) / det;
      vx += ex; vy += ey;
      if (ex * ex + ey * ey < 1e-4) break;
    }
    gxs += vx; gys += vy;
    if (L > 0) { gxs *= 2; gys *= 2; }
  }
  return [x + gxs, y + gys];
}

// ---------- поиск хороших точек (Ши–Томаси) ----------
function detectCorners(lv, allowed, occupied, cell, maxNew) {
  const { gx, gy, w, h } = lv, W1 = w + 1;
  const ixx = new Float64Array(W1 * (h + 1)), iyy = new Float64Array(W1 * (h + 1)), ixy = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rxx = 0, ryy = 0, rxy = 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      rxx += gx[i] * gx[i]; ryy += gy[i] * gy[i]; rxy += gx[i] * gy[i];
      const j = (y + 1) * W1 + x + 1;
      ixx[j] = ixx[j - W1] + rxx; iyy[j] = iyy[j - W1] + ryy; ixy[j] = ixy[j - W1] + rxy;
    }
  }
  const r = 2, box = (I, x, y) => I[(y + r + 1) * W1 + x + r + 1] - I[(y - r) * W1 + x + r + 1] - I[(y + r + 1) * W1 + x - r] + I[(y - r) * W1 + x - r];
  const cands = [];
  let best = 0;
  const border = TRACK_CFG.win + 3;
  for (let cy = 0; cy < h; cy += cell) for (let cx = 0; cx < w; cx += cell) {
    if (occupied.has(((cy / cell) | 0) * 1000 + ((cx / cell) | 0))) continue;
    let top = null;
    for (let y = Math.max(cy, border); y < Math.min(cy + cell, h - border); y += 2)
      for (let x = Math.max(cx, border); x < Math.min(cx + cell, w - border); x += 2) {
        const a = box(ixx, x, y), b = box(iyy, x, y), c = box(ixy, x, y);
        const e = (a + b - Math.sqrt((a - b) ** 2 + 4 * c * c)) / 2;
        if (!top || e > top.e) top = { x, y, e };
      }
    if (top) { cands.push(top); if (top.e > best) best = top.e; }
  }
  const thr = Math.max(best * 0.03, 25 * 2e-5);
  return cands.filter(c => c.e > thr && allowed(c.x, c.y)).sort((a, b) => b.e - a.e).slice(0, maxNew);
}

// ---------- RANSAC ----------
function ransacH(src, dst, iters, thr) {
  const n = src.length;
  let best = null, bestCount = 0;
  const thr2 = thr * thr;
  for (let it = 0; it < iters; it++) {
    const idx = new Set();
    while (idx.size < 4) idx.add((Math.random() * n) | 0);
    const ii = [...idx];
    let H;
    try { H = fitHomography(ii.map(i => src[i]), ii.map(i => dst[i])); } catch (e) { continue; }
    if (!H.every(r => r.every(Number.isFinite))) continue;
    let count = 0;
    for (let k = 0; k < n; k++) {
      const p = applyH(H, src[k][0], src[k][1]);
      if ((p[0] - dst[k][0]) ** 2 + (p[1] - dst[k][1]) ** 2 < thr2) count++;
    }
    if (count > bestCount) { bestCount = count; best = H; }
  }
  if (!best) return null;
  const inl = [];
  for (let k = 0; k < n; k++) {
    const p = applyH(best, src[k][0], src[k][1]);
    if ((p[0] - dst[k][0]) ** 2 + (p[1] - dst[k][1]) ** 2 < thr2) inl.push(k);
  }
  return inl;
}

// ---------- трекер ----------
export class TableTracker {
  constructor(vw, vh) {
    this.sc = TRACK_CFG.long / Math.max(vw, vh);
    this.w = Math.round(vw * this.sc); this.h = Math.round(vh * this.sc);
    this.pts = []; this.prev = null; this.frame = 0; this.lost = 0;
    this.stats = {};
  }

  // начать заново от известной позы (после разметки)
  reset(pose) {
    this.pose = pose; this.base = pose;
    this.H = tableHomography(pose);
    this.pts = []; this.prev = null; this.sm = null; this.lost = 0;
  }

  // gray — Float32Array(w*h); allowed(vx, vy) — можно ли брать точку (в пикселях видео), напр. не на руке
  update(gray, allowed = () => true) {
    return this.updatePyramid(buildPyramid(gray, this.w, this.h, TRACK_CFG.levels), allowed);
  }

  // то же, но с готовой пирамидой кадра (её же использует ведение руки оптическим потоком)
  updatePyramid(cur, allowed = () => true) {
    const C = TRACK_CFG, sc = this.sc;
    this.frame++;
    if (!this.prev) { this.prev = cur; this.replenish(allowed); return { pose: this.pose, status: 'init' }; }
    const tracked = [];
    for (const p of this.pts) {
      const q = lkTrack(this.prev, cur, p.x, p.y);
      if (!q) continue;
      const back = lkTrack(cur, this.prev, q[0], q[1]);
      if (!back || Math.hypot(back[0] - p.x, back[1] - p.y) > C.fbMax) continue;
      if (!allowed(q[0] / sc, q[1] / sc)) continue;
      tracked.push({ x: q[0], y: q[1], tx: p.tx, tz: p.tz });
    }
    this.stats.tracked = tracked.length; this.stats.total = this.pts.length;
    if (tracked.length < 8) return this.fail('мало точек');
    const src = tracked.map(p => [p.tx, p.tz]), dst = tracked.map(p => [p.x / sc, p.y / sc]);
    const inl = ransacH(src, dst, C.ransacIters, C.ransacPx);
    this.stats.inliers = inl ? inl.length : 0;
    if (!inl || inl.length < C.minInliers || inl.length < tracked.length * C.minRatio) return this.fail('точки не сходятся');
    const H = fitHomography(inl.map(i => src[i]), inl.map(i => dst[i]));
    const pose = this.poseFrom(H);
    if (!pose) return this.fail('странная поза');
    this.H = H; this.pose = pose;
    this.pts = inl.map(i => tracked[i]);
    this.prev = cur; this.lost = 0;
    if (this.frame % C.redetectEvery === 0 || this.pts.length < C.minPts) this.replenish(allowed);
    return { pose, status: 'ok' };
  }

  // Сглаживаем углы стола на картинке: мелкое дрожание гасим, быстрые движения пропускаем
  poseFrom(H) {
    const { W, D, f, cx, cy } = this.base;
    const tc = [[0, 0], [W, 0], [W, D], [0, D]];
    const cs = tc.map(p => applyH(H, p[0], p[1]));
    if (!this.sm) this.sm = cs;
    else {
      const mv = Math.max(...cs.map((p, i) => Math.hypot(p[0] - this.sm[i][0], p[1] - this.sm[i][1])));
      const a = mv > 8 ? 0.9 : mv > 3 ? 0.6 : 0.35;
      this.sm = this.sm.map((p, i) => [p[0] + (cs[i][0] - p[0]) * a, p[1] + (cs[i][1] - p[1]) * a]);
    }
    let Hs;
    try { Hs = solveHomography(tc, this.sm); } catch (e) { return null; }
    return poseFromHomography(Hs, f, cx, cy, W, D);
  }

  fail(reason) {
    // остаёмся на последнем удачном кадре — если телефон вернут примерно туда же, слежение подхватится
    this.lost++; this.stats.reason = reason;
    return { pose: null, status: 'lost' };
  }

  replenish(allowed) {
    const C = TRACK_CFG, sc = this.sc, { W, D } = this.base;
    if (this.pts.length >= C.maxPts) return;
    let Hinv;
    try { Hinv = inv3(this.H); } catch (e) { return; }
    const occupied = new Set(this.pts.map(p => ((p.y / C.cell) | 0) * 1000 + ((p.x / C.cell) | 0)));
    const m = C.zoneMargin;
    const ok = (x, y) => {
      const vx = x / sc, vy = y / sc;
      if (!allowed(vx, vy)) return false;
      const t = applyH(Hinv, vx, vy);
      return t[0] > -m * W && t[0] < (1 + m) * W && t[1] > -m * D && t[1] < (1 + m) * D;
    };
    const found = detectCorners(this.prev[0], ok, occupied, C.cell, C.maxPts - this.pts.length);
    for (const c of found) {
      const t = applyH(Hinv, c.x / sc, c.y / sc);
      this.pts.push({ x: c.x, y: c.y, tx: t[0], tz: t[1] });
    }
    this.stats.added = found.length;
  }
}
