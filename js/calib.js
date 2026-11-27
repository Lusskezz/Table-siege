// Калибровка стола: 4 угла на картинке -> поза камеры относительно стола.
// Мир (как в three.js): X вправо, Y вверх, Z к игроку. Стол: x∈[0,W], z∈[0,D], y=0.
// z=0 — дальний край, z=D — ближний (сторона игрока).
// Камера (как в OpenCV): x вправо, y вниз, z вперёд. Xc = R·Xw + t.

export function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) throw new Error('вырожденная система');
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// Гомография src -> dst (по 4 точки), матрица 3x3 построчно, h33 = 1
export function solveHomography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solveLinear(A, b);
  return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a); return [a[0] / l, a[1] / l, a[2] / l]; };
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

// Упорядочить 4 тапа: [дальний-левый, дальний-правый, ближний-правый, ближний-левый]
export function sortCorners(pts) {
  const byY = [...pts].sort((a, b) => a[1] - b[1]);
  const far = byY.slice(0, 2).sort((a, b) => a[0] - b[0]);
  const near = byY.slice(2).sort((a, b) => a[0] - b[0]);
  return [far[0], far[1], near[1], near[0]];
}

// Из 4 тапов в любом порядке: обходим по кругу и берём поворот,
// где ближний край (сторона игрока) ниже всего на экране, а поза корректна.
export function calibrateFromTaps(taps, widthM, f, cx, cy) {
  const mx = taps.reduce((s, p) => s + p[0], 0) / 4, my = taps.reduce((s, p) => s + p[1], 0) / 4;
  const ring = [...taps].sort((a, b) => Math.atan2(a[1] - my, a[0] - mx) - Math.atan2(b[1] - my, b[0] - mx));
  let best = null;
  for (let k = 0; k < 4; k++) {
    const c = [0, 1, 2, 3].map(i => ring[(i + k) % 4]);
    const pose = computePose(c, widthM, f, cx, cy);
    if (!pose) continue;
    const nearY = (c[2][1] + c[3][1]) / 2;
    if (!best || nearY > best.nearY) best = { pose, corners: c, nearY };
  }
  return best;
}

// corners: [FL, FR, NR, NL] в пикселях видео. widthM — реальная ширина зоны в метрах.
export function computePose(corners, widthM, f, cx, cy) {
  const H = solveHomography([[0, 0], [1, 0], [1, 1], [0, 1]], corners);
  const col = j => [(H[0][j] - cx * H[2][j]) / f, (H[1][j] - cy * H[2][j]) / f, H[2][j]];
  let m1 = col(0), m2 = col(1), m3 = col(2);
  if (m3[2] < 0) { m1 = scale(m1, -1); m2 = scale(m2, -1); m3 = scale(m3, -1); }
  const s = len(m1) / widthM;
  const D = len(m2) / s;
  const t = scale(m3, 1 / s);
  const xw = norm(m1);
  const zRaw = norm(m2);
  const ortho = dot(xw, zRaw); // 0 = идеально; большое значение = неточный FOV
  const yw = norm(cross(zRaw, xw));
  const zw = cross(xw, yw);
  // Верх стола должен смотреть в сторону камеры
  if (dot(yw, t) > 0) return null;
  const R = [
    [xw[0], yw[0], zw[0]],
    [xw[1], yw[1], zw[1]],
    [xw[2], yw[2], zw[2]],
  ];
  return makePose(R, t, f, cx, cy, widthM, D, ortho);
}

export function makePose(R, t, f, cx, cy, W, D, ortho = 0) {
  // позиция камеры в мире: C = -Rᵀ t
  const Rt = [[R[0][0], R[1][0], R[2][0]], [R[0][1], R[1][1], R[2][1]], [R[0][2], R[1][2], R[2][2]]];
  const C = scale([dot(Rt[0], t), dot(Rt[1], t), dot(Rt[2], t)], -1);
  return { R, Rt, t, C, f, cx, cy, W, D, ortho };
}

// Синтетическая поза (для демо-режима и тестов): камера в C смотрит на target
export function lookAtPose(C, target, f, cx, cy, W, D) {
  const fw = norm(sub(target, C));
  const right = norm(cross(fw, [0, 1, 0]));
  const down = cross(fw, right);
  const R = [right, down, fw];
  const t = scale([dot(R[0], C), dot(R[1], C), dot(R[2], C)], -1);
  return makePose(R, t, f, cx, cy, W, D);
}

// Мир -> пиксели видео. Возвращает [px, py, depth] или null, если точка за камерой.
export function project(pose, p) {
  const { R, t, f, cx, cy } = pose;
  const x = dot(R[0], p) + t[0], y = dot(R[1], p) + t[1], z = dot(R[2], p) + t[2];
  if (z <= 1e-6) return null;
  return [f * x / z + cx, f * y / z + cy, z];
}

// Пиксель -> точка пересечения луча с горизонтальной плоскостью y = h
export function rayToPlane(pose, px, py, h = 0) {
  const { Rt, C, f, cx, cy } = pose;
  const dc = [(px - cx) / f, (py - cy) / f, 1];
  const d = [dot(Rt[0], dc), dot(Rt[1], dc), dot(Rt[2], dc)];
  if (Math.abs(d[1]) < 1e-9) return null;
  const k = (h - C[1]) / d[1];
  if (k <= 0) return null;
  return [C[0] + d[0] * k, h, C[2] + d[2] * k];
}

// Поза камеры по гомографии «стол (x,z в метрах) -> пиксели» при известных размерах стола (для слежения)
export function poseFromHomography(H, f, cx, cy, W, D) {
  const col = j => [(H[0][j] - cx * H[2][j]) / f, (H[1][j] - cy * H[2][j]) / f, H[2][j]];
  let m1 = col(0), m2 = col(1), m3 = col(2);
  if (m3[2] < 0) { m1 = scale(m1, -1); m2 = scale(m2, -1); m3 = scale(m3, -1); }
  const s = Math.sqrt(len(m1) * len(m2));
  if (!(s > 0)) return null;
  const t = scale(m3, 1 / s);
  const xw = norm(m1), zRaw = norm(m2);
  const yw = norm(cross(zRaw, xw));
  const zw = cross(xw, yw);
  if (dot(yw, t) > 0) return null;
  const R = [[xw[0], yw[0], zw[0]], [xw[1], yw[1], zw[1]], [xw[2], yw[2], zw[2]]];
  return makePose(R, t, f, cx, cy, W, D, dot(xw, zRaw));
}

// Гомография «стол -> пиксели» из позы
export function tableHomography(pose) {
  const { W, D } = pose;
  const tc = [[0, 0], [W, 0], [W, D], [0, D]];
  return solveHomography(tc, tc.map(([x, z]) => project(pose, [x, 0, z]).slice(0, 2)));
}

// Пиксель + глубина вдоль оси камеры (м) -> точка в мире
export function cameraToWorld(pose, px, py, Z) {
  const { Rt, t, f, cx, cy } = pose;
  const c = [(px - cx) / f * Z - t[0], (py - cy) / f * Z - t[1], Z - t[2]];
  return [dot(Rt[0], c), dot(Rt[1], c), dot(Rt[2], c)];
}

// Фокус по умолчанию: основная камера iPhone ≈ 26 мм экв. → горизонтальный FOV ≈ 67° по длинной стороне
export function defaultFocal(w, h, factor = 1) {
  return 0.751 * Math.max(w, h) * factor;
}
