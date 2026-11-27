// Смоук-тест демо-режима в headless Chrome (без камеры): node test/smoke.mjs
// Сам поднимает статический сервер и Chrome, сам всё закрывает. На VM без GPU идёт ~1–2 минуты.
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(import.meta.dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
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

const chromePath = process.env.CHROME || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(p => fs.existsSync(p));
if (!chromePath) { console.error('Chrome не найден, задай CHROME=путь'); process.exit(2); }
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-chrome-'));
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--enable-unsafe-swiftshader', '--no-first-run', '--mute-audio', 'about:blank'], { stdio: 'ignore' });

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok, info }); console.log((ok ? 'ok   ' : 'FAIL ') + name + (info ? '  ' + info : '')); };
let exitCode = 1;

try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  let browserPort = null;
  for (let t = 0; t < 60 && !browserPort; t++) {
    if (fs.existsSync(portFile)) browserPort = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim() || null;
    if (!browserPort) await sleep(500);
  }
  if (!browserPort) throw new Error('Chrome не запустился');
  const list = await (await fetch('http://127.0.0.1:' + browserPort + '/json/list')).json();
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
  const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const click = async (x, y) => { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); };
  const waitFor = async (expr, ms) => { for (let t = 0; t < ms; t += 500) { const v = await ev(expr); if (v) return v; await sleep(500); } return null; };
  const ENEMY = "(() => { const g = __dbg.game; const u = g && g.units.find(u => u.kind === 'enemy' && u.state === 'walk' && !u._tested); if (!u) return null; u._tested = true; const i = u._tid = Math.random().toString(36).slice(2); const s = g.screenOf(u); return { i, x: s[0], y: s[1] } })()";

  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
  check('страница и модули загрузились', !!await waitFor("!!window.__dbg", 20000));

  await ev("document.getElementById('bDemo').click()");
  check('демо запустилось', await waitFor("__dbg.game?.state === 'placeBase'", 5000) === true);

  await click(640, 420);
  check('замок поставлен', await waitFor("__dbg.game.state === 'play'", 5000) === true);

  let e = await waitFor(ENEMY, 30000);
  check('враги появились', !!e);
  if (e) {
    await mouse('mousePressed', e.x, e.y); await sleep(100);
    check('враг схвачен', await ev("[...__dbg.game.held.values()].some(u => u.kind === 'enemy')") === true);
    for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', e.x + i * 60, e.y - i * 10); await sleep(16); }
    await mouse('mouseReleased', e.x + 480, e.y - 80); await sleep(200);
    const st = await ev('__dbg.game.units.find(u => u._tid === \'' + e.i + '\')?.state');
    check('враг брошен', st === 'flying' || st === 'falling' || st === undefined, 'state=' + st);
  }

  e = await waitFor(ENEMY, 30000);
  if (e) {
    const before = await ev('__dbg.game.units.find(u => u._tid === \'' + e.i + '\').hp');
    await click(e.x + 48, e.y + 5); await sleep(60); await click(e.x + 48, e.y + 5); await sleep(150);
    const after = await ev('__dbg.game.units.find(u => u._tid === \'' + e.i + '\')?.hp');
    check('удар ладонью (двойной тап) ранит врага', after === undefined || after < before, before + ' -> ' + after);
  } else check('второй враг для удара', false);

  check('нет исключений в консоли', errors.length === 0, errors.join(' | '));
  exitCode = results.every(r => r.ok) ? 0 : 1;
} catch (err) {
  console.error('Ошибка теста:', err.message);
} finally {
  // Chrome плодит процессы; закрываем все, что запущены с нашим временным профилем
  if (process.platform === 'win32') {
    const ps = "Get-CimInstance Win32_Process -Filter \"Name='" + path.basename(chromePath) + "'\" | Where-Object { $_.CommandLine -like '*" + path.basename(profile) + "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    spawnSync('powershell', ['-NoProfile', '-Command', ps]);
  } else chrome.kill('SIGKILL');
  server.close();
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(exitCode);
