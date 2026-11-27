// Ведение руки оптическим потоком, когда MediaPipe её теряет (ладонь ребром, смаз, край кадра).
// Пока нейросеть видит руку — запоминаем точки на её суставах и костях. Как только потеряла —
// отслеживаем эти точки по пикселям (Лукас–Канаде) и двигаем руку на их медианное смещение.
import { lkTrack } from './tracker.js';
import { HAND_CONNECTIONS } from './hands.js';

export const FLOW_CFG = { minPts: 6, fbMax: 1.0, outlier: 2.5 };

function seed(lm, sc) {
  const pts = lm.map(p => [p[0] * sc, p[1] * sc]);
  for (const [a, b] of HAND_CONNECTIONS) pts.push([(lm[a][0] + lm[b][0]) / 2 * sc, (lm[a][1] + lm[b][1]) / 2 * sc]);
  return pts;
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

export class HandFlow {
  constructor() { this.prev = null; this.lastNow = null; }

  // tracks — треки рук (HandInput.tracks); pyr — пирамида текущего кадра; sc — масштаб «уменьшенный кадр / видео»
  update(tracks, pyr, sc, now) {
    const prev = this.prev, dt = this.lastNow == null ? 1 / 30 : Math.max(now - this.lastNow, 1 / 120);
    this.prev = pyr; this.lastNow = now;
    for (const tr of tracks) {
      if (!tr.lm) continue;
      if (tr.lastSeen === now) { tr.flowPts = seed(tr.lm, sc); tr.flowActive = false; continue; }
      if (!prev || !tr.flowPts || tr.flowPts.length < FLOW_CFG.minPts) { tr.flowActive = false; continue; }
      const moved = [], dxs = [], dys = [];
      for (const p of tr.flowPts) {
        const q = lkTrack(prev, pyr, p[0], p[1]);
        if (!q) continue;
        const b = lkTrack(pyr, prev, q[0], q[1]);
        if (!b || Math.hypot(b[0] - p[0], b[1] - p[1]) > FLOW_CFG.fbMax) continue;
        moved.push(q); dxs.push(q[0] - p[0]); dys.push(q[1] - p[1]);
      }
      if (moved.length < FLOW_CFG.minPts) { tr.flowActive = false; tr.flowPts = null; continue; }
      const mx = median(dxs), my = median(dys);
      tr.flowPts = moved.filter((q, i) => Math.hypot(dxs[i] - mx, dys[i] - my) < FLOW_CFG.outlier);
      const dx = mx / sc, dy = my / sc;
      tr.lm = tr.lm.map(p => [p[0] + dx, p[1] + dy]);
      if (tr.pinchPx) tr.pinchPx = [tr.pinchPx[0] + dx, tr.pinchPx[1] + dy];
      if (tr.palmPx) tr.palmPx = [tr.palmPx[0] + dx, tr.palmPx[1] + dy];
      const v = [dx / dt, dy / dt];
      tr.palmVel = tr.palmVel ? [tr.palmVel[0] * 0.3 + v[0] * 0.7, tr.palmVel[1] * 0.3 + v[1] * 0.7] : v;
      tr.flowActive = true; tr.ghost = true;
      tr.debug.flow = tr.flowPts.length;
    }
  }
}
