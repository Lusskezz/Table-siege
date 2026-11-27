// Сквозной тест слежения в реальном браузере: синтетическое видео «покрывала» подаётся как веб-камера Chrome.
// В каждый кадр вшит его номер (8 квадратиков в углу) — по нему сравниваем позу игры с истинной.
// node test/camera-sim.mjs   (~1–2 мин на VM без GPU; нейросеть рук блокируется, чтобы не грузить CPU)
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { lookAtPose, project, rayToPlane, defaultFocal } from '../js/calib.js';

const root = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const VW = 640, VH = 360, F = defaultFocal(VW, VH), W = 0.6, D = 0.4, N = 120;

// ---------- синтетическое видео ----------
function hash(i, j) { let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, y) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}
const tex = (x, z) => 0.45 * vnoise(x / 0.015, z / 0.015) + 0.35 * vnoise(x / 0.005 + 50, z / 0.005) + 0.2 * vnoise(x / 0.04 + 7, z / 0.04);
// 30 кадров стоим, потом плавно наезжаем/уходим вбок и возвращаемся (видео зациклено без скачка)
function truthAt(k) {
  const m = k < 30 ? 0 : Math.sin(Math.PI * (k - 30) / (N - 30)) ** 2;
  const sway = k < 30 ? 0 : Math.sin(2 * Math.PI * (k - 30) / (N - 30));
  return lookAtPose([0.3 + 0.07 * sway, 0.42 - 0.05 * m, 0.76 - 0.14 * m], [0.3 + 0.03 * sway, 0, 0.2], F, VW / 2, VH / 2, W, D);
}
function writeY4M(file) {
  const fd = fs.openSync(file, 'w');
  fs.writeSync(fd, 'YUV4MPEG2 W' + VW + ' H' + VH + ' F15:1 Ip A1:1 C420jpeg\n');
  const Y = Buffer.alloc(VW * VH), UV = Buffer.alloc(VW * VH / 2, 128);
  for (let k = 0; k < N; k++) {
    const pose = truthAt(k);
    for (let y = 0; y < VH; y++) for (let x = 0; x < VW; x++) {
      const p = rayToPlane(pose, x, y, 0);
      Y[y * VW + x] = p ? 30 + tex(p[0], p[2]) * 190 : 128;
    }
    for (let b = 0; b < 8; b++) for (let y = 2; y < 14; y++) for (let x = 2 + b * 14; x < 14 + b * 14; x++) Y[y * VW + x] = (k >> b) & 1 ? 235 : 16;
    fs.writeSync(fd, 'FRAME\n'); fs.writeSync(fd, Y); fs.writeSync(fd, UV);
  }
  fs.closeSync(fd);
}

// ---------- сервер и браузер ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const chromePath = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-chrome-'));
const video = path.join(profile, 'cam.y4m');
console.log('рисую синтетическое видео…');
writeY4M(video);
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--enable-unsafe-swiftshader',
  '--no-first-run', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--use-file-for-fake-video-capture=' + video, 'about:blank'], { stdio: 'ignore' });

let exitCode = 1;
const check = (name, ok, info = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (info ? '  ' + info : '')); return ok; };
try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  let bport = null;
  for (let t = 0; t < 60 && !bport; t++) { if (fs.existsSync(portFile)) bport = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim() || null; if (!bport) await sleep(500); }
  if (!bport) throw new Error('Chrome не запустился');
  const list = await (await fetch('http://127.0.0.1:' + bport + '/json/list')).json();
  const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result?.result?.value;
  const click = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }); };
  const waitFor = async (expr, ms) => { for (let t = 0; t < ms; t += 300) { const v = await ev(expr); if (v) return v; await sleep(300); } return null; };
  const FRAME = "(() => { const v = document.getElementById('video'); const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const x = c.getContext('2d'); x.drawImage(v, 0, 0); let k = 0; for (let b = 0; b < 8; b++) if (x.getImageData(8 + b * 14, 8, 1, 1).data[0] > 128) k |= 1 << b; return k; })()";

  await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['*@mediapipe*', '*mediapipe-models*'] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
  await waitFor('!!window.__dbg', 20000);
  await ev("document.getElementById('bCamera').click()");
  const dims = await waitFor("(() => { const v = document.getElementById('video'); return !document.getElementById('calib').hidden && v.videoWidth ? v.videoWidth + 'x' + v.videoHeight : null })()", 20000);
  check('камера (синтетическая) открылась, экран разметки', dims === VW + 'x' + VH, dims);

  // ждём неподвижный участок и тапаем истинные углы (экран 1280x720 = видео x2)
  let k = -1;
  for (let t = 0; t < 100; t++) { k = await ev(FRAME); if (k >= 2 && k < 22) break; await sleep(100); }
  const truth0 = truthAt(k);
  for (const p of [[0, 0, 0], [W, 0, 0], [W, 0, D], [0, 0, D]]) { const q = project(truth0, p); await click(q[0] * 2, q[1] * 2); }
  await ev("document.getElementById('bCalibDone').click()");
  check('разметка принята, игра началась', await waitFor("__dbg.game?.state === 'placeBase'", 5000) === true);

  // следим за позой, пока камера двигается
  const errs = [];
  let lostSamples = 0, samples = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 16000) {
    const r = await ev("(() => { const g = __dbg.game, t = __dbg.tracker; return { pose: g.pose, st: t.stats, lost: t.lost } })()");
    const kk = await ev(FRAME);
    samples++;
    if (r.lost > 0) lostSamples++;
    const pose = r.pose, tr = truthAt(kk);
    const e = Math.max(...[[0, 0, 0], [W, 0, 0], [W, 0, D], [0, 0, D]].map(p => { const a = project(pose, p), b = project(tr, p); return Math.hypot(a[0] - b[0], a[1] - b[1]); }));
    errs.push({ k: kk, e });
    await sleep(250);
  }
  errs.sort((a, b) => a.e - b.e);
  const med = errs[errs.length >> 1].e, p90 = errs[Math.floor(errs.length * 0.9)].e;
  const moved = errs.some(x => x.k >= 45 && x.k <= 105);
  check('камера двигалась во время теста', moved, 'кадры ' + [...new Set(errs.map(x => x.k))].sort((a, b) => a - b).slice(0, 40).join(','));
  check('поза игры совпадает с настоящей (медиана)', med < 6, med.toFixed(1) + ' px из ' + VW);
  check('поза игры совпадает с настоящей (90%)', p90 < 14, p90.toFixed(1) + ' px');
  check('слежение не терялось', lostSamples <= samples * 0.1, lostSamples + ' из ' + samples);
  check('нет исключений', errors.length === 0, errors.join(' | '));
  exitCode = med < 6 && p90 < 14 && moved && errors.length === 0 && lostSamples <= samples * 0.1 ? 0 : 1;
} catch (err) {
  console.error('Ошибка теста:', err.message);
} finally {
  if (process.platform === 'win32') {
    const ps = "Get-CimInstance Win32_Process -Filter \"Name='" + path.basename(chromePath) + "'\" | Where-Object { $_.CommandLine -like '*" + path.basename(profile) + "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    spawnSync('powershell', ['-NoProfile', '-Command', ps]);
  } else chrome.kill('SIGKILL');
  server.close();
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(exitCode);
