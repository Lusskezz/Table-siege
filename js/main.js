import { Game } from './game.js';
import { HandInput, HAND_CONNECTIONS } from './hands.js';
import { calibrateFromTaps, defaultFocal, lookAtPose, project } from './calib.js';
import { TableTracker, TRACK_CFG, buildPyramid } from './tracker.js';
import { HandFlow } from './handflow.js';
import { unlockAudio, setSound } from './audio.js';

const $ = id => document.getElementById(id);
const video = $('video'), gl = $('gl'), overlay = $('overlay');
const octx = overlay.getContext('2d');

const hands = new HandInput();
let mode = 'start';       // start | calib | game
let demo = false;
let vw = 1280, vh = 720;  // размер кадра (в демо — виртуальный)
let fit = { s: 1, x: 0, y: 0 };
let taps = [];
let game = null;
let calibDims = null;
let pose = null;
let fovFactor = +(localStorage.getItem('fov') || 1);
let widthCm = +(localStorage.getItem('widthCm') || 60);
let debugOn = false;
// слежение за столом: можно двигать телефон
let tracker = null, trackOn = localStorage.getItem('track') !== '0';
let lastTrackTime = -1, lostFrames = 0, trackStatus = '—';
const handFlow = new HandFlow();
const tcan = document.createElement('canvas');
const tctx = tcan.getContext('2d', { willReadFrequently: true });

// ---------- раскладка: кадр «cover» на весь экран ----------
function layout() {
  const W = innerWidth, H = innerHeight;
  const s = Math.max(W / vw, H / vh);
  fit = { s, x: (W - vw * s) / 2, y: (H - vh * s) / 2 };
  for (const el of [video, gl, overlay]) {
    Object.assign(el.style, { left: fit.x + 'px', top: fit.y + 'px', width: vw * s + 'px', height: vh * s + 'px' });
  }
  if (overlay.width !== vw || overlay.height !== vh) { overlay.width = vw; overlay.height = vh; }
}
addEventListener('resize', layout);
const toVideo = (cx, cy) => [(cx - fit.x) / fit.s, (cy - fit.y) / fit.s];

// ---------- старт ----------
const status = t => { $('status').textContent = t; };

$('bCamera').onclick = async () => {
  unlockAudio(); keepAwake();
  if (!navigator.mediaDevices?.getUserMedia) { status('Камера недоступна: открой страницу по https в Safari.'); return; }
  try {
    status('Запрашиваю камеру…');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    video.srcObject = stream;
    await video.play();
    if (!video.videoWidth) await new Promise(r => video.addEventListener('loadedmetadata', r, { once: true }));
    vw = video.videoWidth; vh = video.videoHeight;
    layout();
  } catch (e) {
    status('Нет доступа к камере: ' + e.message);
    return;
  }
  hands.init(status).catch(e => { status('Не загрузилась нейросеть рук: ' + e.message + '. Можно играть касаниями.'); $('calibText').textContent = 'Трекинг рук не загрузился — играй касаниями. Отметь 4 угла.'; });
  $('start').hidden = true;
  enterCalib();
};

$('bDemo').onclick = () => {
  unlockAudio();
  demo = true; vw = 1280; vh = 720; layout();
  video.hidden = true;
  const W = 0.6, D = 0.4, f = defaultFocal(vw, vh);
  pose = lookAtPose([W / 2, 0.42, D + 0.36], [W / 2, 0, D * 0.42], f, vw / 2, vh / 2, W, D);
  $('start').hidden = true;
  startGame();
};

// ---------- разметка стола ----------
function enterCalib(msg) {
  mode = 'calib'; taps = [];
  $('hud').hidden = true; $('message').textContent = '';
  $('calib').hidden = false;
  $('iWidth').value = widthCm;
  if (msg) $('calibText').textContent = msg;
  const saved = JSON.parse(localStorage.getItem('taps') || 'null');
  $('bCalibLast').hidden = !(saved && saved.vw === vw && saved.vh === vh);
  $('bCalibDone').disabled = true;
}

$('bCalibReset').onclick = () => { taps = []; $('bCalibDone').disabled = true; };
$('bCalibLast').onclick = () => {
  const saved = JSON.parse(localStorage.getItem('taps'));
  taps = saved.taps; $('bCalibDone').disabled = false;
};
$('bCalibDone').onclick = () => {
  widthCm = Math.max(20, +$('iWidth').value || 60);
  localStorage.setItem('widthCm', widthCm);
  if (!computePose()) { $('calibText').textContent = 'Не получилось — отметь углы заново, по краям стола'; taps = []; $('bCalibDone').disabled = true; return; }
  localStorage.setItem('taps', JSON.stringify({ taps, vw, vh }));
  calibDims = [vw, vh];
  $('calib').hidden = true;
  startGame();
};

function computePose() {
  const f = defaultFocal(vw, vh, fovFactor);
  const res = calibrateFromTaps(taps, widthCm / 100, f, vw / 2, vh / 2);
  if (!res) return false;
  pose = res.pose; taps = res.corners;
  return true;
}

// ---------- игра ----------
function startGame() {
  mode = 'game';
  if (!game) game = new Game(gl, demo);
  game.setPose(pose, vw, vh);
  game.reset();
  if (!demo) { tracker = new TableTracker(vw, vh); tracker.reset(pose); lostFrames = 0; }
  $('hud').hidden = false; $('over').hidden = true;
}

// ---------- ввод касанием / мышью ----------
let lastTap = { t: 0, x: 0, y: 0 };
overlay.addEventListener('pointerdown', e => {
  e.preventDefault();
  const p = toVideo(e.clientX, e.clientY), now = performance.now() / 1000;
  if (mode === 'calib') {
    if (taps.length < 4) taps.push(p);
    $('bCalibDone').disabled = taps.length < 4;
    return;
  }
  if (mode !== 'game') return;
  if (now - lastTap.t < 0.3 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
    hands.pointerUp(p, now, e.pointerType === 'touch'); // отпустить то, что схватил первый тап
    hands.pointerSlam(p); lastTap.t = 0; return;
  }
  lastTap = { t: now, x: e.clientX, y: e.clientY };
  overlay.setPointerCapture(e.pointerId);
  hands.pointerDown(p, now);
});
overlay.addEventListener('pointermove', e => { if (mode === 'game') hands.pointerMove(toVideo(e.clientX, e.clientY), performance.now() / 1000, e.pointerType === 'touch'); });
overlay.addEventListener('pointerup', e => { if (mode === 'game') hands.pointerUp(toVideo(e.clientX, e.clientY), performance.now() / 1000, e.pointerType === 'touch'); });
overlay.addEventListener('pointercancel', e => { if (mode === 'game') hands.pointerUp(toVideo(e.clientX, e.clientY), performance.now() / 1000, true); });
overlay.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('gesturestart', e => e.preventDefault());

// ---------- настройки ----------
$('bSettings').onclick = () => {
  $('sWidth').value = widthCm; $('sFov').value = fovFactor; $('sFovVal').textContent = fovFactor.toFixed(2);
  $('settings').hidden = false;
};
// пересчёт позы с новыми настройками — от текущего положения углов (телефон мог сдвинуться после разметки)
function currentCorners() {
  if (!pose) return taps;
  const c = [[0, 0, 0], [pose.W, 0, 0], [pose.W, 0, pose.D], [0, 0, pose.D]].map(p => project(pose, p));
  return c.every(Boolean) ? c.map(p => p.slice(0, 2)) : taps;
}
function reposeFromSettings() {
  if (demo) return;
  taps = currentCorners();
  if (computePose()) { game.setPose(pose, vw, vh); tracker?.reset(pose); }
}
$('sFov').oninput = () => {
  fovFactor = +$('sFov').value; $('sFovVal').textContent = fovFactor.toFixed(2);
  localStorage.setItem('fov', fovFactor);
  reposeFromSettings();
};
$('sWidth').onchange = () => {
  widthCm = Math.max(20, +$('sWidth').value || 60); localStorage.setItem('widthCm', widthCm);
  reposeFromSettings();
};
$('sTrack').checked = trackOn;
$('sTrack').onchange = () => {
  trackOn = $('sTrack').checked; localStorage.setItem('track', trackOn ? '1' : '0');
  if (trackOn && pose) tracker?.reset(pose);
  lostFrames = 0;
};
$('sDebug').onchange = () => { debugOn = $('sDebug').checked; $('debug').hidden = !debugOn; };
$('sSound').onchange = () => setSound($('sSound').checked);
$('bClose').onclick = () => { $('settings').hidden = true; };
$('bRestart').onclick = () => { $('settings').hidden = true; game.reset(); };
$('bRecalib').onclick = () => {
  $('settings').hidden = true;
  if (demo) return;
  enterCalib('Коснись 4 углов игровой зоны на столе');
};
$('bAgain').onclick = () => { $('over').hidden = true; game.reset(); };

// ---------- экран не гаснет ----------
let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) { /* не страшно */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && mode !== 'start' && !demo) keepAwake(); });

// ---------- слежение за столом ----------
// уменьшенный серый кадр — общий для слежения за столом и ведения руки
const small = () => { const sc = TRACK_CFG.long / Math.max(vw, vh); return { sc, w: Math.round(vw * sc), h: Math.round(vh * sc) }; };
function grabGray() {
  const { w, h } = small();
  if (tcan.width !== w || tcan.height !== h) { tcan.width = w; tcan.height = h; }
  tctx.drawImage(video, 0, 0, w, h);
  const d = tctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 0.299 + d[j + 1] * 0.587 + d[j + 2] * 0.114) / 255;
  return g;
}
// Руки и предплечья двигаются сами по себе — точки на них для слежения не годятся
function handMask(list) {
  const boxes = [];
  for (const h of list) {
    if (h.kind !== 'hand' || !h.lm) continue;
    const L = h.lm, arm = [L[0][0] + (L[0][0] - L[9][0]) * 3, L[0][1] + (L[0][1] - L[9][1]) * 3];
    let x0 = arm[0], y0 = arm[1], x1 = arm[0], y1 = arm[1];
    for (const p of L) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    const m = h.scalePx * 0.4;
    boxes.push([x0 - m, y0 - m, x1 + m, y1 + m]);
  }
  return (x, y) => !boxes.some(b => x > b[0] && x < b[2] && y > b[1] && y < b[3]);
}
function processFrame(list, now) {
  if (mode !== 'game' || demo || video.readyState < 2 || video.currentTime === lastTrackTime) return;
  lastTrackTime = video.currentTime;
  const { sc, w, h } = small();
  const pyr = buildPyramid(grabGray(), w, h, TRACK_CFG.levels);
  handFlow.update(hands.tracks, pyr, sc, now);
  if (!trackOn || !tracker) return;
  const res = tracker.updatePyramid(pyr, handMask(list));
  trackStatus = res.status;
  if (res.pose) { pose = res.pose; game.setPose(pose, vw, vh); lostFrames = 0; }
  else if (res.status === 'lost') lostFrames++;
}

// ---------- отрисовка рук и разметки ----------
function drawOverlay(list) {
  octx.clearRect(0, 0, overlay.width, overlay.height);
  if (mode === 'calib') {
    octx.lineWidth = 3; octx.strokeStyle = '#7fe3ff'; octx.fillStyle = 'rgba(127,227,255,0.12)';
    if (taps.length >= 2) {
      octx.beginPath(); taps.forEach((p, i) => i ? octx.lineTo(...p) : octx.moveTo(...p));
      if (taps.length === 4) { octx.closePath(); octx.fill(); }
      octx.stroke();
    }
    taps.forEach((p, i) => {
      octx.beginPath(); octx.arc(p[0], p[1], 12, 0, Math.PI * 2); octx.fillStyle = '#f0c35a'; octx.fill();
      octx.fillStyle = '#000'; octx.font = 'bold 14px sans-serif'; octx.textAlign = 'center'; octx.textBaseline = 'middle';
      octx.fillText(i + 1, p[0], p[1]);
    });
  }
  if (debugOn && tracker && mode === 'game' && !demo) {
    octx.fillStyle = trackStatus === 'ok' ? 'rgba(80,255,120,0.9)' : 'rgba(255,80,80,0.9)';
    for (const p of tracker.pts) octx.fillRect(p.x / tracker.sc - 2, p.y / tracker.sc - 2, 4, 4);
  }
  const held = game && mode === 'game' ? game.heldIds() : new Set();
  for (const h of list) {
    const holding = held.has(h.id);
    const col = holding ? '255,160,60' : h.sweeping ? '210,140,255' : h.pinching ? '255,220,90' : h.open ? '150,255,170' : '120,220,255';
    octx.globalAlpha = h.ghost ? 0.45 : 1;
    if (h.kind === 'hand' && h.lm) {
      const L = h.lm, w = h.scalePx;
      octx.lineCap = 'round'; octx.lineJoin = 'round';
      octx.fillStyle = 'rgba(' + col + ',0.22)';
      octx.beginPath(); [0, 1, 5, 9, 13, 17].forEach((i, k) => k ? octx.lineTo(...L[i]) : octx.moveTo(...L[i])); octx.closePath(); octx.fill();
      octx.strokeStyle = 'rgba(' + col + ',0.25)'; octx.lineWidth = w * 0.3;
      octx.beginPath(); for (const [a, b] of HAND_CONNECTIONS) { octx.moveTo(...L[a]); octx.lineTo(...L[b]); } octx.stroke();
      octx.strokeStyle = 'rgba(' + col + ',0.9)'; octx.lineWidth = Math.max(2, w * 0.035);
      octx.beginPath(); for (const [a, b] of HAND_CONNECTIONS) { octx.moveTo(...L[a]); octx.lineTo(...L[b]); } octx.stroke();
      for (const i of [4, 8, 12, 16, 20]) { octx.beginPath(); octx.arc(L[i][0], L[i][1], Math.max(3, w * 0.06), 0, Math.PI * 2); octx.fillStyle = 'rgba(' + col + ',0.95)'; octx.fill(); }
    }
    if (debugOn && h.flowActive && h.flowPts) {
      const s = small().sc;
      octx.fillStyle = 'rgba(255,80,255,0.9)';
      for (const p of h.flowPts) octx.fillRect(p[0] / s - 2, p[1] / s - 2, 4, 4);
    }
    if (mode === 'game' && (h.kind === 'pointer' || h.pinching)) {
      octx.beginPath(); octx.arc(h.pinchPx[0], h.pinchPx[1], h.pinching ? 14 : 18, 0, Math.PI * 2);
      octx.lineWidth = 3; octx.strokeStyle = 'rgba(' + col + ',0.95)'; octx.stroke();
    }
  }
}

// ---------- HUD ----------
let fps = 60;
function updateHud() {
  if (!game || mode !== 'game') return;
  $('hWave').textContent = 'Волна ' + game.wave;
  $('hHp').style.width = Math.max(0, game.baseHp / game.baseMax * 100) + '%';
  $('hGold').textContent = game.gold; $('hKills').textContent = game.kills;
  $('message').textContent = (!demo && trackOn && lostFrames > 15)
    ? 'Потерял игровую зону — верни телефон, как было, или ⚙ → «Разметить заново»'
    : game.message || '';
  if (game.state === 'over' && $('over').hidden) {
    $('over').hidden = false;
    $('overText').textContent = 'Продержался ' + game.wave + ' волн(ы), врагов повержено: ' + game.kills + ', крестьян спасено: ' + game.gold + '.';
  }
}

function updateDebug(list) {
  if (!debugOn) return;
  const lines = ['fps ' + fps.toFixed(0) + '  руки: ' + (hands.delegate || '—') + ' ' + hands.detectMs.toFixed(1) + ' мс', 'кадр ' + vw + '×' + vh];
  if (game) lines.push('поправка руки k=' + game.handK.toFixed(2) + (game.handKCal ? '' : ' (ещё не подстроена — схвати фигурку)'));
  if (tracker && !demo) lines.push('слежение: ' + (trackOn ? trackStatus : 'выкл') + ', точек ' + (tracker.stats.tracked ?? 0) + '/' + (tracker.stats.total ?? 0) + ', совпало ' + (tracker.stats.inliers ?? 0) + (trackStatus === 'lost' ? ' (' + tracker.stats.reason + ')' : ''));
  if (pose) lines.push('стол ' + (pose.W * 100).toFixed(0) + '×' + (pose.D * 100).toFixed(0) + ' см, перекос ' + pose.ortho.toFixed(2) + ', камера на высоте ' + (pose.C[1] * 100).toFixed(0) + ' см');
  for (const h of list) if (h.kind === 'hand') lines.push(h.id + ': щипок ' + h.debug.pinchMm + ' мм ' + (h.pinching ? '[ЩИПОК]' : '') + ' ладонь ' + (h.open ? 'открыта' : 'нет') + ' скорость ' + h.debug.palmSpeed + ' замах ' + h.debug.maxDown + ' | высота ' + (h.debug.heightCm ?? '—') + ' см, смах ' + (h.debug.sweep ?? '—') + (h.sweeping ? ' [СМАХ]' : '') + (h.ghost ? (h.flowActive ? ' (ведём по пикселям, ' + h.debug.flow + ' точек)' : ' (по инерции)') : ''));
  $('debug').textContent = lines.join('\n');
}

// ---------- главный цикл ----------
let last = performance.now() / 1000;
function frame(tms) {
  const now = tms / 1000, dt = Math.max(0, now - last); last = now;
  fps = fps * 0.95 + (dt > 0 ? 1 / dt : 60) * 0.05;
  if (!demo && mode !== 'start' && video.videoWidth && (video.videoWidth !== vw || video.videoHeight !== vh)) {
    vw = video.videoWidth; vh = video.videoHeight; layout();
    if (mode === 'game') { $('hud').hidden = true; enterCalib('Телефон повернули — отметь углы заново'); }
  }
  const list = hands.update(demo ? null : video, now);
  const events = hands.takeEvents();
  processFrame(list, now);
  if (mode === 'game' && game) { game.update(dt, now, list, events); game.render(); }
  drawOverlay(list);
  octx.globalAlpha = 1;
  updateHud(); updateDebug(list);
  requestAnimationFrame(frame);
}
layout();
requestAnimationFrame(frame);
window.__dbg = { get game() { return game; }, get tracker() { return tracker; }, hands };
