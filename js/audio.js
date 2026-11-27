// Звуки синтезируются на лету — никаких файлов.
let ctx = null, master = null;
export function unlockAudio() {
  try {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain(); master.gain.value = 0.5; master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
  } catch (e) { ctx = null; }
}

export function setSound(on) { muted = !on; }
let muted = false;

function tone(freq, dur, type = 'sine', vol = 0.3, slideTo = null, delay = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
}

function noise(dur, vol = 0.4, freq = 800) {
  if (!ctx) return;
  const t = ctx.currentTime;
  const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  const s = ctx.createBufferSource(); s.buffer = buf;
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f); f.connect(g); g.connect(master); s.start(t);
}

const last = {};
export function sfx(name) {
  if (!ctx || muted) return;
  const now = performance.now();
  if (now - (last[name] || 0) < 40) return; // не спамим одинаковыми звуками
  last[name] = now;
  switch (name) {
    case 'grab': tone(500, 0.08, 'triangle', 0.25, 800); break;
    case 'whoosh': noise(0.25, 0.25, 2500); break;
    case 'thud': noise(0.12, 0.5, 400); tone(120, 0.12, 'sine', 0.4, 60); break;
    case 'slam': noise(0.35, 0.8, 300); tone(90, 0.3, 'sine', 0.6, 40); break;
    case 'flick': tone(900, 0.06, 'square', 0.15, 300); break;
    case 'pop': tone(700, 0.1, 'triangle', 0.25, 200); break;
    case 'ouch': tone(400, 0.2, 'sawtooth', 0.12, 200); break;
    case 'coin': tone(988, 0.08, 'square', 0.1); tone(1319, 0.2, 'square', 0.1, null, 0.08); break;
    case 'hit': tone(150, 0.08, 'square', 0.12, 90); break;
    case 'fall': tone(600, 0.5, 'sine', 0.2, 120); break;
    case 'horn': tone(220, 0.35, 'sawtooth', 0.15); tone(330, 0.5, 'sawtooth', 0.15, null, 0.3); break;
    case 'lose': tone(300, 0.4, 'sawtooth', 0.2, 200); tone(200, 0.8, 'sawtooth', 0.2, 100, 0.4); break;
  }
}
