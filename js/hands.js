// Трекинг рук (MediaPipe) + распознавание жестов. Всё в пикселях видео.
// Жесты: щипок (большой+указательный) = схватить; разжать в движении = бросок;
// щелчок = из щипка резко выпрямить указательный; удар = открытая ладонь резко опускается и останавливается.

const MP_VER = '0.10.14';
const MP_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MP_VER;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export const CFG = {
  pinchOn: 0.032,      // м между кончиками большого и указательного — щипок
  pinchOff: 0.05,      // м — отпустили
  flickOpen: 0.075,    // м — указательный выпрямлен после щипка
  flickWindow: 0.18,   // с — за сколько надо выпрямить
  slamFast: 4.0,       // скорость ладони (в «ладонях»/с), чтобы считалось замахом
  slamStop: 1.6,       // скорость, ниже которой считаем, что ладонь остановилась
  slamCooldown: 0.7,
  lostGrace: 0.3,      // с — сколько держим руку после потери трекинга (по инерции)
  flowGrace: 1.2,      // с — сколько держим руку, если её удаётся вести оптическим потоком (handflow.js)
};

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

let nextId = 1;

class HandTrack {
  constructor() {
    this.id = 'h' + nextId++;
    this.kind = 'hand';
    this.lm = null;            // 21 точка [x,y] в пикселях видео (сглажено)
    this.scalePx = 80;
    this.pinching = false; this.justPinched = false; this.justReleased = false;
    this.pinchPx = [0, 0];
    this.open = false;
    this.consumed = false;     // игра пометила: этот щипок уже что-то схватил
    this.lastSeen = 0;
    this.pinchEnd = -1; this.flickDone = true; this.tipAtRelease = null;
    this.palmHist = [];        // [t, x, y]
    this.lastSlam = -10;
    this.debug = {};
  }
}

export class HandInput {
  constructor() {
    this.tracks = [];
    this.events = [];
    this.landmarker = null;
    this.lastVideoTime = -1; this.lastTs = 0;
    this.detectMs = 0;
    this.pointer = null;       // виртуальная «рука» от касания/мыши
  }

  async init(onStatus = () => {}) {
    onStatus('Загружаю нейросеть рук…');
    const vision = await import(MP_URL + '/vision_bundle.mjs');
    const fileset = await vision.FilesetResolver.forVisionTasks(MP_URL + '/wasm');
    const opts = delegate => ({
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: 'VIDEO', numHands: 2,
      // пониже пороги удержания, чтобы руку не теряли при повороте ребром
      minHandDetectionConfidence: 0.4, minHandPresenceConfidence: 0.3, minTrackingConfidence: 0.3,
    });
    try {
      this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, opts('GPU'));
      this.delegate = 'GPU';
    } catch (e) {
      console.warn('GPU delegate failed, using CPU', e);
      this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, opts('CPU'));
      this.delegate = 'CPU';
    }
    onStatus('');
  }

  // Вызывать каждый кадр. now — секунды.
  update(video, now) {
    this.events = [];
    if (this.landmarker && video && video.readyState >= 2 && video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = video.currentTime;
      const ts = Math.max(performance.now(), this.lastTs + 1);
      this.lastTs = ts;
      const t0 = performance.now();
      const res = this.landmarker.detectForVideo(video, ts);
      this.detectMs = this.detectMs * 0.9 + (performance.now() - t0) * 0.1;
      this.ingest(res, video.videoWidth, video.videoHeight, now);
    }
    // рука пропала на мгновение (например, повернули ребром) — ведём её дальше по инерции
    for (const tr of this.tracks) {
      const age = now - tr.lastSeen;
      if (age > 0.04 && tr.palmVel && tr.lm && !tr.flowActive) {
        const dt = now - (tr.lastStep ?? now), k = Math.max(0, 1 - age / CFG.lostGrace) * dt;
        const dx = tr.palmVel[0] * k, dy = tr.palmVel[1] * k;
        tr.lm = tr.lm.map(p => [p[0] + dx, p[1] + dy]);
        tr.pinchPx = [tr.pinchPx[0] + dx, tr.pinchPx[1] + dy];
        tr.palmPx = [tr.palmPx[0] + dx, tr.palmPx[1] + dy];
        tr.ghost = true;
      }
      tr.lastStep = now;
    }
    // потерянные руки: отпускаем после паузы
    for (const tr of this.tracks) {
      tr.justPinched = false;
      if (tr._jp) { tr.justPinched = true; tr._jp = false; }
      tr.justReleased = false;
      if (tr._jr) { tr.justReleased = true; tr._jr = false; }
    }
    this.tracks = this.tracks.filter(tr => {
      if (now - tr.lastSeen < (tr.flowActive ? CFG.flowGrace : CFG.lostGrace)) return true;
      if (tr.pinching) { tr.pinching = false; tr.justReleased = true; this.lostReleased = tr; }
      return false;
    });
    const list = [...this.tracks];
    if (this.lostReleased) { list.push(this.lostReleased); this.lostReleased = null; }
    if (this.pointer) {
      const p = this.pointer;
      p.justPinched = p._jp; p._jp = false;
      p.justReleased = p._jr; p._jr = false;
      list.push(p);
      if (!p.pinching && !p.justReleased && !p.hover) this.pointer = null;
    }
    return list;
  }

  ingest(res, vw, vh, now) {
    const lms = res.landmarks || [], wls = res.worldLandmarks || [];
    const dets = lms.map((lm, i) => ({ px: lm.map(p => [p.x * vw, p.y * vh]), world: wls[i] }));
    // сопоставляем с прошлыми треками по положению запястья
    const free = new Set(this.tracks);
    for (const det of dets) {
      let best = null, bestD = vw * 0.35;
      for (const tr of free) {
        const dd = d2(tr.lm[0], det.px[0]);
        if (dd < bestD) { bestD = dd; best = tr; }
      }
      if (best) free.delete(best); else { best = new HandTrack(); this.tracks.push(best); }
      this.updateTrack(best, det, now);
    }
  }

  updateTrack(tr, det, now) {
    const a = 0.55; // сглаживание
    tr.lm = tr.lm && now - tr.lastSeen < 0.2 ? det.px.map((p, i) => [tr.lm[i][0] + (p[0] - tr.lm[i][0]) * a, tr.lm[i][1] + (p[1] - tr.lm[i][1]) * a]) : det.px;
    tr.lastSeen = now; tr.ghost = false;
    const L = tr.lm, W = det.world;
    // масштаб «пикселей на метр» руки: отношение разброса точек на картинке к разбросу 3D-точек (в метрах).
    // Учитывает поворот руки, потому что 3D-точки повёрнуты так же. Глубина = f·k / pxPerM (k — поправка на размер руки).
    if (W) {
      let ix = 0, iy = 0, wx = 0, wy = 0;
      for (let i = 0; i < 21; i++) { ix += det.px[i][0] / 21; iy += det.px[i][1] / 21; wx += W[i].x / 21; wy += W[i].y / 21; }
      let num = 0, den = 0;
      for (let i = 0; i < 21; i++) {
        num += (det.px[i][0] - ix) ** 2 + (det.px[i][1] - iy) ** 2;
        den += (W[i].x - wx) ** 2 + (W[i].y - wy) ** 2;
      }
      if (den > 1e-8) { const s = Math.sqrt(num / den); tr.pxPerM = tr.pxPerM ? tr.pxPerM + (s - tr.pxPerM) * 0.35 : s; }
    }
    tr.scalePx = Math.max(d2(L[0], L[9]), d2(L[0], L[5]), d2(L[5], L[17]) * 1.5, 20);

    // --- щипок (по 3D-точкам в метрах — не зависит от наклона руки)
    const pinchD = W ? d3(W[4], W[8]) : d2(L[4], L[8]) / tr.scalePx * 0.09;
    tr.debug.pinchMm = Math.round(pinchD * 1000);
    tr.pinchPx = [(L[4][0] + L[8][0]) / 2, (L[4][1] + L[8][1]) / 2];
    if (!tr.pinching && pinchD < CFG.pinchOn) {
      tr.pinching = true; tr._jp = true; tr.consumed = false;
    } else if (tr.pinching && pinchD > CFG.pinchOff) {
      tr.pinching = false; tr._jr = true;
      tr.pinchEnd = now; tr.flickDone = false; tr.tipAtRelease = [...L[8]];
    }

    // --- щелчок: после щипка указательный быстро распрямился
    if (!tr.pinching && !tr.flickDone) {
      if (now - tr.pinchEnd > CFG.flickWindow) tr.flickDone = true;
      else if (pinchD > CFG.flickOpen) {
        tr.flickDone = true;
        if (!tr.consumed) {
          const from = tr.tipAtRelease, to = L[8];
          const dir = [to[0] - from[0], to[1] - from[1]];
          if (Math.hypot(dir[0], dir[1]) < tr.scalePx * 0.1) { dir[0] = L[8][0] - L[5][0]; dir[1] = L[8][1] - L[5][1]; }
          this.events.push({ type: 'flick', hand: tr, px: [...L[8]], from, dir });
        }
      }
    }

    // --- открытая ладонь
    if (W) {
      let ext = 0;
      for (const [tip, pip] of [[8, 6], [12, 10], [16, 14], [20, 18]]) if (d3(W[0], W[tip]) > d3(W[0], W[pip]) * 1.12) ext++;
      tr.open = ext >= 3;
    }

    // --- удар ладонью: быстрое движение вниз по экрану, затем резкая остановка
    const pc = [0, 5, 9, 13, 17].reduce((s, i) => [s[0] + L[i][0] / 5, s[1] + L[i][1] / 5], [0, 0]);
    tr.palmPx = pc;
    const H = tr.palmHist;
    H.push([now, pc[0], pc[1]]);
    while (H.length && now - H[0][0] > 0.35) H.shift();
    let speed = 0, maxDown = 0;
    if (H.length >= 2) {
      const p = H[H.length - 2], dt = Math.max(now - p[0], 1 / 120);
      speed = Math.hypot(pc[0] - p[1], pc[1] - p[2]) / dt / tr.scalePx;
      const v = [(pc[0] - p[1]) / dt, (pc[1] - p[2]) / dt];
      tr.palmVel = tr.palmVel ? [tr.palmVel[0] * 0.5 + v[0] * 0.5, tr.palmVel[1] * 0.5 + v[1] * 0.5] : v;
      for (let i = 1; i < H.length - 1; i++) {
        const q = H[i - 1], r = H[i], dtq = Math.max(r[0] - q[0], 1 / 120);
        const vx = (r[1] - q[1]) / dtq / tr.scalePx, vy = (r[2] - q[2]) / dtq / tr.scalePx;
        const v = Math.hypot(vx, vy);
        if (vy > 0.5 * v) maxDown = Math.max(maxDown, v);
      }
    }
    tr.debug.palmSpeed = speed.toFixed(1); tr.debug.maxDown = maxDown.toFixed(1);
    if (tr.open && !tr.pinching && maxDown > CFG.slamFast && speed < CFG.slamStop && now - tr.lastSlam > CFG.slamCooldown) {
      tr.lastSlam = now; H.length = 0;
      this.events.push({ type: 'slam', hand: tr, px: pc });
    }
  }

  // ---------- касание / мышь как «виртуальная рука» ----------
  pointerDown(px, now) {
    this.pointer = { id: 'ptr', kind: 'pointer', pinching: true, _jp: true, _jr: false, consumed: false, pinchPx: px, scalePx: 70, hist: [[now, ...px]], hover: true, debug: {} };
  }
  pointerMove(px, now, isTouch) {
    if (!this.pointer) {
      if (isTouch) return;
      this.pointer = { id: 'ptr', kind: 'pointer', pinching: false, consumed: false, pinchPx: px, scalePx: 70, hist: [], hover: true, debug: {} };
    }
    const p = this.pointer;
    p.pinchPx = px;
    p.hist.push([now, ...px]);
    while (p.hist.length && now - p.hist[0][0] > 0.15) p.hist.shift();
  }
  pointerUp(px, now, isTouch) {
    const p = this.pointer;
    if (!p || !p.pinching) return;
    p.pinching = false; p._jr = true; p.pinchPx = px; p.hover = !isTouch;
    // свайп не по фигурке = щелчок в направлении свайпа
    if (!p.consumed && p.hist.length) {
      const h0 = p.hist[0];
      const dir = [px[0] - h0[1], px[1] - h0[2]];
      if (Math.hypot(dir[0], dir[1]) > 25) this.pendingEvents = [{ type: 'flick', hand: p, px: [h0[1], h0[2]], from: [h0[1], h0[2]], dir }];
    }
  }
  pointerSlam(px) { (this.pendingEvents ||= []).push({ type: 'slam', hand: this.pointer || { id: 'ptr' }, px }); }
  takeEvents() {
    const ev = [...this.events, ...(this.pendingEvents || [])];
    this.pendingEvents = null;
    return ev;
  }
}
