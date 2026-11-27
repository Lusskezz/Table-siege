// Рука потеряна нейросетью — проверяем, что оптический поток ведёт её дальше.
import { buildPyramid, TRACK_CFG } from '../js/tracker.js';
import { HandFlow } from '../js/handflow.js';

let fails = 0;
const check = (name, ok, info = '') => { if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (info ? '  ' + info : '')); };
const w = 320, h = 180, sc = 0.25; // видео 1280x720
function hash(i, j) { let q = Math.imul(i, 374761393) + Math.imul(j, 668265263) | 0; q = Math.imul(q ^ (q >>> 13), 1274126177); return ((q ^ (q >>> 16)) >>> 0) / 4294967296; }
function vn(x, y) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}
// фон неподвижен, «рука» — вытянутый эллипс со своей текстурой (кожа + складки), движется
function frame(hx, hy, handTex) {
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ex = (x - hx) / 14, ey = (y - hy) / 40;
    g[y * w + x] = ex * ex + ey * ey < 1 ? 0.6 + handTex * (vn((x - hx) / 2.5 + 100, (y - hy) / 2.5) - 0.5) : 0.3 + 0.4 * vn(x / 3, y / 3);
  }
  return g;
}
function run(name, handTex, expectFollow) {
  const flow = new HandFlow();
  let hx = 120, hy = 90;
  // рука видна: точки суставов внутри эллипса (в пикселях видео)
  const lm = Array.from({ length: 21 }, (_, i) => [(hx + 8 * Math.sin(i)) / sc, (hy - 30 + i * 3) / sc]);
  const tr = { lm, pinchPx: [hx / sc, hy / sc], palmPx: [hx / sc, hy / sc], lastSeen: 0, debug: {} };
  flow.update([tr], buildPyramid(frame(hx, hy, handTex), w, h, TRACK_CFG.levels), sc, 0);
  // нейросеть потеряла руку, рука уезжает вправо-вниз
  let maxErr = 0, active = 0;
  for (let k = 1; k <= 15; k++) {
    hx += 5; hy += 1.5;
    flow.update([tr], buildPyramid(frame(hx, hy, handTex), w, h, TRACK_CFG.levels), sc, k / 30);
    if (tr.flowActive) active++;
    maxErr = Math.max(maxErr, Math.hypot(tr.palmPx[0] * sc - hx, tr.palmPx[1] * sc - hy));
  }
  if (expectFollow) {
    check(name + ': рука ведётся все кадры', active === 15, active + ' из 15');
    check(name + ': положение совпадает', maxErr < 2, 'ошибка ' + maxErr.toFixed(2) + ' px малого кадра');
  } else check(name + ': без текстуры честно сдаётся', active < 15, 'активно ' + active + ' из 15');
}
run('рука с текстурой', 0.5, true);
run('гладкое пятно', 0, false);
process.exit(fails ? 1 : 0);
