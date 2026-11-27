// Синтетический тест слежения: рисуем узор стола с движущейся камеры и проверяем, что трекер восстанавливает позу.
import { lookAtPose, project, rayToPlane, defaultFocal } from '../js/calib.js';
import { TableTracker } from '../js/tracker.js';

const vw = 1280, vh = 720, f = defaultFocal(vw, vh), W = 0.6, D = 0.4;
let fails = 0;
const check = (name, ok, info = '') => { if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (info ? '  ' + info : '')); };

function hash(i, j) {
  let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, y) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}
// «покрывало»: крупные пятна + мелкий узор
const tex = (x, z) => 0.45 * vnoise(x / 0.015, z / 0.015) + 0.35 * vnoise(x / 0.005 + 50, z / 0.005) + 0.2 * vnoise(x / 0.04 + 7, z / 0.04);

function render(pose, tr, occ) {
  const g = new Float32Array(tr.w * tr.h);
  for (let j = 0; j < tr.h; j++) for (let i = 0; i < tr.w; i++) {
    const vx = i / tr.sc, vy = j / tr.sc;
    if (occ && vx > occ[0] && vx < occ[2] && vy > occ[1] && vy < occ[3]) { g[j * tr.w + i] = 0.8; continue; }
    const p = rayToPlane(pose, vx, vy, 0);
    g[j * tr.w + i] = p ? tex(p[0], p[2]) + (Math.random() - 0.5) * 0.02 : 0.5;
  }
  return g;
}
const cornerErr = (a, b) => Math.max(...[[0, 0, 0], [W, 0, 0], [W, 0, D], [0, 0, D]].map(p => {
  const pa = project(a, p), pb = project(b, p);
  return Math.hypot(pa[0] - pb[0], pa[1] - pb[1]);
}));

function run(name, N, camAt, opts = {}) {
  const tr = new TableTracker(vw, vh);
  let truth = camAt(0);
  tr.reset(truth);
  let maxErr = 0, lost = 0, ms = 0, last = null;
  for (let k = 0; k <= N; k++) {
    truth = camAt(k);
    const occ = opts.hand ? (() => { const x = 200 + k * 25; return [x, 250, x + 260, 650]; })() : null;
    const g = render(truth, tr, occ);
    const t0 = performance.now();
    const res = tr.update(g, occ ? (x, y) => !(x > occ[0] - 20 && x < occ[2] + 20 && y > occ[1] - 20 && y < occ[3] + 20) : undefined);
    ms += performance.now() - t0;
    if (res.status === 'lost') lost++;
    if (k > 3) maxErr = Math.max(maxErr, cornerErr(tr.pose, truth));
    last = tr.pose;
  }
  check(name + ': углы стола совпадают', maxErr < 8, 'макс. ошибка ' + maxErr.toFixed(1) + ' px');
  check(name + ': без потерь', lost === 0, 'потерь ' + lost);
  const dC = Math.hypot(...last.C.map((v, i) => v - truth.C[i]));
  check(name + ': камера на месте', dC < 0.015, 'ошибка ' + (dC * 100).toFixed(1) + ' см, точек ' + tr.pts.length + ', ' + (ms / (N + 1)).toFixed(1) + ' мс/кадр');
}

const pose = (C, T) => lookAtPose(C, T, f, vw / 2, vh / 2, W, D);
// 1) приближаемся, уходим вбок и опускаемся
run('наезд и сдвиг', 40, k => pose([0.3 + 0.1 * Math.sin(k / 40 * 2 * Math.PI), 0.42 - 0.06 * k / 40, 0.76 - 0.18 * k / 40], [0.3 + 0.03 * Math.sin(k / 13), 0, 0.2]));
// 2) поворот телефона на месте
run('поворот', 30, k => pose([0.3, 0.42, 0.76], [0.3 + 0.12 * Math.sin(k / 30 * 2 * Math.PI), 0, 0.2 + 0.05 * Math.sin(k / 9)]));
// 3) рука закрывает часть узора и движется по кадру
run('рука в кадре', 30, k => pose([0.3 - 0.003 * k, 0.42, 0.76 - 0.002 * k], [0.3, 0, 0.2]), { hand: true });
process.exit(fails ? 1 : 0);
