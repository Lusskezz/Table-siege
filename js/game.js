import * as THREE from 'three';
import { project, rayToPlane, cameraToWorld } from './calib.js';
import { sfx } from './audio.js';

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const SWEEP_SPEED = 1.2;   // скорость ладони (в ширинах стола/с), с которой она сметает фигурки
const SWEEP_HEIGHT = 0.15; // ладонь должна быть не выше этой доли ширины стола над столом
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 > 1e-12 ? clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1) : 0;
  return Math.hypot(px - ax - t * dx, pz - az - t * dz);
}

const MAT = {};
function mat(color, opts = {}) {
  const key = color + JSON.stringify(opts);
  return MAT[key] ||= new THREE.MeshLambertMaterial({ color, ...opts });
}

// ---------- модели (из примитивов) ----------
function makeFigure(kind, S) {
  const g = new THREE.Group();
  const H = S * 0.06; // рост фигурки
  const rig = new THREE.Group(); g.add(rig);
  const palette = {
    villager: { body: 0x8a5a2b, legs: 0x4a3a2a, head: 0xf0c8a0, hat: 0xc9a14a },
    enemy: { body: 0x8b1e1e, legs: 0x2a2a2a, head: 0x9aa4ad, hat: 0x5c646b },
    brute: { body: 0x3d0f0f, legs: 0x1a1a1a, head: 0x6b737a, hat: 0x2d3338 },
  }[kind];
  const legGeo = new THREE.BoxGeometry(H * 0.12, H * 0.38, H * 0.12);
  legGeo.translate(0, -H * 0.19, 0);
  const legs = [-1, 1].map(s => {
    const leg = new THREE.Mesh(legGeo, mat(palette.legs));
    leg.position.set(s * H * 0.08, H * 0.38, 0);
    rig.add(leg); return leg;
  });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(H * 0.14, H * 0.19, H * 0.38, 8), mat(palette.body));
  body.position.y = H * 0.56; rig.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(H * 0.13, 10, 8), mat(palette.head));
  head.position.y = H * 0.85; rig.add(head);
  if (kind === 'villager') {
    const hat = new THREE.Mesh(new THREE.ConeGeometry(H * 0.17, H * 0.16, 8), mat(palette.hat));
    hat.position.y = H * 0.98; rig.add(hat);
  } else {
    const helm = new THREE.Mesh(new THREE.SphereGeometry(H * 0.145, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(palette.hat));
    helm.position.y = H * 0.87; rig.add(helm);
    const sword = new THREE.Mesh(new THREE.BoxGeometry(H * 0.04, H * 0.04, H * 0.42), mat(0xd8dde2));
    sword.position.set(H * 0.2, H * 0.55, H * 0.18); rig.add(sword);
    g.userData.sword = sword;
  }
  const arms = [-1, 1].map(s => {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(H * 0.08, H * 0.3, H * 0.08), mat(palette.body));
    arm.geometry.translate(0, -H * 0.13, 0);
    arm.position.set(s * H * 0.21, H * 0.72, 0); rig.add(arm); return arm;
  });
  // тень-пятно
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(H * 0.28, 16), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  g.userData = { ...g.userData, rig, legs, arms, shadow, H };
  return g;
}

function makeCastle(S) {
  const g = new THREE.Group();
  const R = S * 0.07;
  const stone = mat(0xb9b1a3), dark = mat(0x8c8476), roof = mat(0x2f5fa8), wood = mat(0x5a3a1e);
  const keep = new THREE.Mesh(new THREE.BoxGeometry(R * 1.2, R * 1.3, R * 1.2), stone);
  keep.position.y = R * 0.65; g.add(keep);
  const keepRoof = new THREE.Mesh(new THREE.ConeGeometry(R * 0.95, R * 0.7, 4), roof);
  keepRoof.position.y = R * 1.65; keepRoof.rotation.y = Math.PI / 4; g.add(keepRoof);
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const tw = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.28, R * 0.32, R * 1.6, 10), dark);
    tw.position.set(x * R * 0.8, R * 0.8, z * R * 0.8); g.add(tw);
    const tr = new THREE.Mesh(new THREE.ConeGeometry(R * 0.36, R * 0.55, 10), roof);
    tr.position.set(x * R * 0.8, R * 1.87, z * R * 0.8); g.add(tr);
  }
  const gate = new THREE.Mesh(new THREE.BoxGeometry(R * 0.4, R * 0.55, R * 0.05), wood);
  gate.position.set(0, R * 0.28, R * 0.61); g.add(gate);
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(R * 0.35, R * 0.22), new THREE.MeshLambertMaterial({ color: 0xe8c547, side: THREE.DoubleSide }));
  flag.position.set(R * 0.18, R * 2.2, 0); g.add(flag);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.015, R * 0.015, R * 0.5), wood);
  pole.position.set(0, R * 2.15, 0); g.add(pole);
  g.userData = { R, flag };
  return g;
}

const textCache = new Map();
function textSprite(text, color, S) {
  const key = text + color;
  let tex = textCache.get(key);
  if (!tex) {
    const c = document.createElement('canvas'); c.width = 128; c.height = 64;
    const x = c.getContext('2d');
    x.font = 'bold 44px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = 8; x.strokeStyle = 'rgba(0,0,0,0.7)'; x.strokeText(text, 64, 34);
    x.fillStyle = color; x.fillText(text, 64, 34);
    tex = new THREE.CanvasTexture(c); textCache.set(key, tex);
  }
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sp.scale.set(S * 0.08, S * 0.04, 1);
  return sp;
}

// ---------- игра ----------
export class Game {
  constructor(canvas, demo) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.005, 30);
    this.scene.add(new THREE.HemisphereLight(0xfff6e8, 0x5a5040, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-1, 2, 1); this.scene.add(sun);
    this.demo = demo;
    this.world = new THREE.Group(); this.scene.add(this.world);
    // поправка на размер руки игрока (подстраивается сама при захватах и хлопках)
    this.handK = +(localStorage.getItem('handK') || 0) || 1;
    this.handKCal = !!localStorage.getItem('handK');
    this.handHist = new Map();
  }

  setPose(pose, vw, vh) {
    this.pose = pose;
    if (this._vw !== vw || this._vh !== vh) { this.renderer.setSize(vw, vh, false); this._vw = vw; this._vh = vh; }
    const cam = this.camera;
    cam.fov = 2 * Math.atan(vh / 2 / pose.f) * 180 / Math.PI;
    cam.aspect = vw / vh;
    // смещение главной точки (если cx,cy не в центре)
    cam.clearViewOffset();
    cam.updateProjectionMatrix();
    const R = pose.R;
    const right = new THREE.Vector3(R[0][0], R[0][1], R[0][2]);
    const up = new THREE.Vector3(-R[1][0], -R[1][1], -R[1][2]);
    const back = new THREE.Vector3(-R[2][0], -R[2][1], -R[2][2]);
    const m = new THREE.Matrix4().makeBasis(right, up, back).setPosition(...pose.C);
    m.decompose(cam.position, cam.quaternion, cam.scale);
    cam.updateMatrixWorld(true);
    if (this.S !== pose.W || this.D !== pose.D) this.buildTable(pose.W, pose.D);
  }

  buildTable(W, D) {
    this.S = W; this.D = D;
    const S = W;
    this.world.clear();
    this.G = S * 4;            // «игрушечная» гравитация
    this.HOLD_H = S * 0.1;     // высота, на которой висит схваченная фигурка
    const border = new THREE.Group();
    const bm = new THREE.MeshBasicMaterial({ color: 0x7fe3ff, transparent: true, opacity: 0.55, depthWrite: false });
    const th = S * 0.006;
    for (const [x, z, w, d] of [[W / 2, 0, W, th], [W / 2, D, W, th], [0, D / 2, th, D], [W, D / 2, th, D]]) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d), bm);
      p.rotation.x = -Math.PI / 2; p.position.set(x, S * 0.001, z); border.add(p);
    }
    this.world.add(border);
    if (this.demo) {
      const table = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshLambertMaterial({ color: 0x9b7650 }));
      table.rotation.x = -Math.PI / 2; table.position.set(W / 2, 0, D / 2);
      this.world.add(table);
      const grid = new THREE.GridHelper(Math.max(W, D), 12, 0x6d5236, 0x6d5236);
      grid.position.set(W / 2, S * 0.0005, D / 2); grid.scale.set(W / Math.max(W, D), 1, D / Math.max(W, D));
      this.world.add(grid);
    }
    this.units = []; this.fx = [];
    this.castle = null;
    this.ghost = makeCastle(S);
    this.ghost.traverse(o => { if (o.material) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.45; } });
    this.ghost.visible = false;
    this.world.add(this.ghost);
    this.reset();
  }

  reset() {
    for (const u of this.units || []) this.world.remove(u.mesh);
    for (const f of this.fx || []) this.world.remove(f.obj);
    if (this.castle) this.world.remove(this.castle);
    this.units = []; this.fx = []; this.held = new Map();
    this.castle = null; this.base = null;
    this.state = 'placeBase';
    this.wave = 0; this.gold = 0; this.kills = 0; this.baseHp = 100; this.baseMax = 100;
    this.waveLeft = 0; this.spawnT = 0; this.breakT = 0; this.villagerT = 1;
    this.message = 'Поставь замок: сведи большой и указательный пальцы над столом (или тапни)';
  }

  // ---------- вспомогательное ----------
  inside(x, z, m = 0) { return x >= m && x <= this.S - m && z >= m && z <= this.D - m; }
  screenOf(u) { return project(this.pose, [u.pos.x, u.pos.y + u.H * 0.5, u.pos.z]); }

  perimeterPoint(minFrac) {
    const W = this.S, D = this.D, m = W * 0.03;
    let best = null;
    for (let i = 0; i < 15; i++) {
      const per = 2 * (W + D), s = Math.random() * per;
      let x, z;
      if (s < W) { x = s; z = m; } else if (s < W + D) { x = W - m; z = s - W; } else if (s < 2 * W + D) { x = s - W - D; z = D - m; } else { x = m; z = s - 2 * W - D; }
      x = clamp(x, m, W - m); z = clamp(z, m, D - m);
      const dist = this.base ? Math.hypot(x - this.base.x, z - this.base.z) : 1;
      if (!best || dist > best.dist) best = { x, z, dist };
      if (this.base && dist > minFrac * Math.hypot(W, D)) break;
    }
    return best;
  }

  spawn(kind) {
    const S = this.S;
    const brute = kind === 'brute';
    const mesh = makeFigure(kind, S);
    const p = this.perimeterPoint(kind === 'villager' ? 0.3 : 0.55);
    const n = this.wave;
    const u = {
      kind: brute ? 'enemy' : kind, brute, mesh, H: mesh.userData.H * (brute ? 1.5 : 1),
      pos: new THREE.Vector3(p.x, 0, p.z), vel: new THREE.Vector3(),
      state: 'walk', t: Math.random() * 10, stun: 0, hitT: 0, dieT: 0, hitBy: new Set(),
    };
    if (brute) mesh.scale.setScalar(1.5);
    if (u.kind === 'enemy') {
      u.maxHp = u.hp = 30 * (1 + 0.3 * (n - 1)) * (brute ? 3.5 : 1);
      u.speed = S * 0.035 * Math.min(1.8, 1 + 0.07 * (n - 1)) * (brute ? 0.75 : 1);
      u.dps = brute ? 4 : 1.5; u.mass = brute ? 2.2 : 1;
      this.addHpBar(u);
    } else {
      u.maxHp = u.hp = 40; u.speed = S * 0.05 * rand(0.85, 1.15); u.mass = 1;
    }
    u.r = u.H * 0.25;
    this.world.add(mesh); this.world.add(mesh.userData.shadow);
    this.units.push(u);
    return u;
  }

  addHpBar(u) {
    const S = this.S, w = S * 0.04 * (u.brute ? 1.4 : 1), h = S * 0.006;
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: 0x220000, transparent: true, opacity: 0.7, depthTest: false }));
    const fg = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: 0xff4444, depthTest: false }));
    fg.geometry.translate(w / 2, 0, 0); fg.position.x = -w / 2; fg.position.z = 0.0001;
    bg.add(fg); bg.renderOrder = 10; fg.renderOrder = 11;
    bg.visible = false;
    u.hpBar = { bg, fg }; this.world.add(bg);
  }

  damage(u, amount, src) {
    if (u.state === 'dead' || u.state === 'falling' || amount <= 0) return;
    u.hp -= amount; u.hitT = 0.25;
    if (amount >= 5) this.popText('-' + Math.round(amount), u.kind === 'enemy' ? '#ffd24a' : '#ff6b6b', u.pos, u.H * 1.3);
    if (u.hp <= 0) this.kill(u, src);
  }

  kill(u, reason) {
    if (u.state === 'dead') return;
    u.state = 'dead'; u.dieT = 0;
    if (u.kind === 'enemy') { this.kills++; this.gold += u.brute ? 3 : 1; sfx('pop'); }
    else sfx('ouch');
    for (const [hid, hu] of this.held) if (hu === u) this.held.delete(hid);
  }

  popText(text, color, pos, h) {
    const sp = textSprite(text, color, this.S);
    sp.position.set(pos.x, pos.y + h, pos.z);
    this.world.add(sp);
    this.fx.push({ obj: sp, t: 0, life: 0.9, kind: 'text' });
  }

  ring(pos, radius, color) {
    const m = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
    m.rotation.x = -Math.PI / 2; m.position.set(pos.x, this.S * 0.002, pos.z);
    this.world.add(m);
    this.fx.push({ obj: m, t: 0, life: 0.45, kind: 'ring', radius });
  }

  dust(pos, n, spread) {
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(this.S * 0.008, 6, 4), new THREE.MeshBasicMaterial({ color: 0xd8c8a8, transparent: true, opacity: 0.8 }));
      m.position.set(pos.x + rand(-spread, spread), this.S * 0.005, pos.z + rand(-spread, spread));
      this.world.add(m);
      this.fx.push({ obj: m, t: 0, life: rand(0.4, 0.8), kind: 'dust', v: new THREE.Vector3(rand(-1, 1), rand(1, 2), rand(-1, 1)).multiplyScalar(this.S * 0.15) });
    }
  }

  launch(u, vx, vy, vz) {
    if (u.state === 'dead' || u.state === 'falling') return;
    u.state = 'flying'; u.vel.set(vx, vy, vz); u.hitBy.clear();
    if (u.pos.y < 0.0005) u.pos.y = 0.0005;
  }

  // ---------- глубина руки ----------
  handDepth(h) { return clamp(this.pose.f * this.handK / h.pxPerM, 0.05, 5); }
  calibrateHand(k) {
    if (!isFinite(k)) return;
    k = clamp(k, 0.6, 1.7);
    this.handK = this.handKCal ? this.handK * 0.6 + k * 0.4 : k;
    this.handKCal = true;
    try { localStorage.setItem('handK', this.handK.toFixed(3)); } catch (e) { /* приватный режим */ }
  }

  // Смахивание: ладонь быстро идёт низко над столом — фигурки на её пути улетают
  trackSweep(h, now) {
    const S = this.S, pose = this.pose;
    const P = cameraToWorld(pose, h.palmPx[0], h.palmPx[1], this.handDepth(h));
    h.debug.heightCm = Math.round(P[1] * 100);
    let hist = this.handHist.get(h.id);
    if (!hist) this.handHist.set(h.id, hist = []);
    hist.push([now, P]);
    while (hist.length > 2 && now - hist[0][0] > 0.12) hist.shift();
    h.sweeping = false;
    if (hist.length < 2 || h.pinching) return;
    const [t0, A] = hist[0], dt = Math.max(now - t0, 1 / 60);
    const vx = (P[0] - A[0]) / dt, vz = (P[2] - A[2]) / dt, sp = Math.hypot(vx, vz);
    h.debug.sweep = (sp / S).toFixed(1);
    if (sp < S * SWEEP_SPEED || Math.abs(P[1]) > S * SWEEP_HEIGHT) return;
    h.sweeping = true;
    const prev = hist[hist.length - 2][1], R = S * 0.07;
    let hit = 0;
    for (const u of this.units) {
      if (u.state !== 'walk' && u.state !== 'attack') continue;
      if (now - (u.sweptT ?? -9) < 0.4) continue;
      if (segDist(u.pos.x, u.pos.z, prev[0], prev[2], P[0], P[2]) > R + u.r) continue;
      u.sweptT = now; hit++;
      const k = Math.min(1.4, sp / S) / u.mass;
      this.damage(u, 6, 'sweep');
      this.launch(u, vx / sp * S * 1.6 * k + vx * 0.3, S * 0.5, vz / sp * S * 1.6 * k + vz * 0.3);
    }
    if (hit) sfx('whoosh');
  }

  // ---------- ввод ----------
  handleInput(hands, events, now) {
    const S = this.S, pose = this.pose;
    const present = new Set(hands.map(h => h.id));
    for (const [hid, u] of this.held) if (!present.has(hid)) this.release(hid, u);
    for (const hid of this.handHist.keys()) if (!present.has(hid)) this.handHist.delete(hid);

    for (const h of hands) {
      const [px, py] = h.pinchPx;
      if (this.state === 'placeBase') {
        const p = rayToPlane(pose, px, py, 0);
        const ok = p && this.inside(p[0], p[2], S * 0.08);
        this.ghost.visible = !!ok;
        if (ok) this.ghost.position.set(p[0], 0, p[2]);
        if (h.justPinched && ok) { h.consumed = true; this.placeBase(p[0], p[2]); }
        continue;
      }
      if (this.state !== 'play') continue;
      if (h.kind === 'hand' && h.pxPerM && h.palmPx && !this.held.has(h.id)) this.trackSweep(h, now);
      if (h.justPinched && !this.held.has(h.id)) {
        const radius = Math.max(h.scalePx * 0.5, 34);
        let best = null, bestD = radius;
        for (const u of this.units) {
          if (u.state === 'dead' || u.state === 'falling' || u.state === 'held') continue;
          const s = this.screenOf(u); if (!s) continue;
          const d = Math.hypot(s[0] - px, s[1] - py);
          if (d < bestD) { bestD = d; best = u; }
        }
        if (best) {
          h.consumed = true; best.state = 'held'; best.hist = []; this.held.set(h.id, best);
          best.holdMode = h.pxPerM ? '3d' : 'plane';
          if (h.pxPerM) {
            // фигурка стоит на столе — расстояние до неё известно, по нему уточняем размер руки
            const head = project(pose, [best.pos.x, best.pos.y + best.H * 0.85, best.pos.z]);
            if (head) this.calibrateHand(head[2] * h.pxPerM / pose.f);
          }
          sfx('grab');
        }
      }
      const u = this.held.get(h.id);
      if (u) {
        const grip = u.H * 0.85; // держим за голову
        let p;
        if (u.holdMode === '3d' && h.pxPerM) {
          // настоящая 3D-точка руки: поднёс к камере — фигурка ближе и крупнее
          p = cameraToWorld(pose, px, py, this.handDepth(h));
          if (p[1] < grip) p = rayToPlane(pose, px, py, grip) || p; // сквозь стол не проваливаемся
        } else p = rayToPlane(pose, px, py, this.HOLD_H);
        if (p) {
          u.pos.set(p[0], Math.max(0, p[1] - grip), p[2]);
          u.hist.push([now, u.pos.x, u.pos.y, u.pos.z]);
          while (u.hist.length > 2 && now - u.hist[0][0] > 0.12) u.hist.shift();
        }
        if (h.justReleased || !h.pinching) this.release(h.id, u, now);
      }
    }

    for (const ev of events) {
      if (this.state !== 'play') continue;
      if (ev.type === 'slam') this.slam(ev.px, ev.hand);
      if (ev.type === 'flick') this.flick(ev);
    }
  }

  release(hid, u) {
    this.held.delete(hid);
    if (u.state !== 'held') return;
    let vx = 0, vy = 0, vz = 0;
    const H = u.hist || [];
    if (H.length >= 2) {
      const a = H[0], b = H[H.length - 1], dt = Math.max(b[0] - a[0], 1 / 60);
      vx = (b[1] - a[1]) / dt; vy = (b[2] - a[2]) / dt; vz = (b[3] - a[3]) / dt;
    }
    const S = this.S, cap = S * 3 / u.mass, sp = Math.hypot(vx, vy, vz);
    if (sp > cap) { vx *= cap / sp; vy *= cap / sp; vz *= cap / sp; }
    const hs = Math.hypot(vx, vz), fast = hs > S * 0.6;
    // в 3D-режиме бросок идёт по реальному движению руки (можно и вверх, и вниз)
    if (u.holdMode === '3d') vy += fast ? S * 0.25 : 0;
    else vy = fast ? S * (0.5 + 0.3 * hs / S) : 0;
    this.launch(u, vx, vy, vz);
    if (fast) sfx('whoosh');
  }

  placeBase(x, z) {
    this.base = { x, z };
    this.castle = makeCastle(this.S);
    this.castle.position.set(x, 0, z);
    this.world.add(this.castle);
    this.ghost.visible = false;
    this.base.R = this.castle.userData.R * 1.25;
    this.state = 'play';
    this.breakT = 3; this.message = '';
    this.dust(this.castle.position, 10, this.S * 0.05);
    sfx('slam');
  }

  slam(px, hand) {
    const p = rayToPlane(this.pose, px[0], px[1], 0);
    if (!p || !this.inside(p[0], p[2], -this.S * 0.05)) return;
    if (hand?.pxPerM) { // ладонь лежит на столе — ещё одна точка для подстройки размера руки
      const q = project(this.pose, [p[0], this.S * 0.03, p[2]]);
      if (q) this.calibrateHand(q[2] * hand.pxPerM / this.pose.f);
    }
    const S = this.S, c = new THREE.Vector3(p[0], 0, p[2]), R = S * 0.12;
    this.ring(c, R, 0xffe08a); this.dust(c, 8, R * 0.4);
    sfx('slam');
    for (const u of this.units) {
      if (u.state === 'dead' || u.state === 'falling' || u.state === 'held') continue;
      const dx = u.pos.x - c.x, dz = u.pos.z - c.z, d = Math.hypot(dx, dz);
      if (d > R) continue;
      const k = 1 - 0.5 * d / R;
      this.damage(u, (u.kind === 'enemy' ? 35 : 15) * k, 'slam');
      const n = d > 1e-6 ? [dx / d, dz / d] : [0, 0];
      this.launch(u, n[0] * S * 0.8 * k / u.mass, S * 1.1 * k / u.mass, n[1] * S * 0.8 * k / u.mass);
    }
  }

  flick(ev) {
    const pose = this.pose, S = this.S;
    const a = rayToPlane(pose, ev.px[0], ev.px[1], 0);
    const len = Math.hypot(ev.dir[0], ev.dir[1]) || 1;
    const b = rayToPlane(pose, ev.px[0] + ev.dir[0] / len * 40, ev.px[1] + ev.dir[1] / len * 40, 0);
    if (!a || !b) return;
    let dx = b[0] - a[0], dz = b[2] - a[2];
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    const radius = Math.max((ev.hand.scalePx || 70) * 0.8, 45);
    let hit = 0;
    for (const u of this.units) {
      if (u.state === 'dead' || u.state === 'falling' || u.state === 'held') continue;
      const s = this.screenOf(u); if (!s) continue;
      const near = Math.min(Math.hypot(s[0] - ev.px[0], s[1] - ev.px[1]), ev.from ? Math.hypot(s[0] - ev.from[0], s[1] - ev.from[1]) : 1e9);
      if (near > radius) continue;
      hit++;
      this.damage(u, 8, 'flick');
      this.launch(u, dx * S * 2.2 / u.mass, S * 0.9 / u.mass, dz * S * 2.2 / u.mass);
    }
    if (hit) sfx('flick');
  }

  // ---------- шаг симуляции ----------
  update(dt, now, hands, events) {
    if (!this.pose) return;
    dt = Math.min(dt, 0.05);
    this.handleInput(hands, events, now);
    const S = this.S;

    if (this.state === 'play') {
      // волны
      if (this.waveLeft <= 0 && !this.units.some(u => u.kind === 'enemy' && u.state !== 'dead')) {
        if (this.breakT <= 0) this.breakT = 6;
        this.breakT -= dt;
        this.message = this.wave === 0 ? 'Враги скоро будут! Хватай их щипком и бросай' : 'Волна ' + this.wave + ' отбита! Следующая через ' + Math.ceil(this.breakT);
        if (this.breakT <= 0.001) {
          this.wave++; this.breakT = 0;
          this.waveLeft = 3 + 2 * this.wave;
          this.brutesLeft = Math.floor(this.wave / 3);
          this.spawnT = 0; this.message = '';
          sfx('horn');
        }
      }
      if (this.waveLeft > 0) {
        this.spawnT -= dt;
        if (this.spawnT <= 0) {
          this.spawnT = Math.max(0.6, 2.2 - 0.12 * this.wave);
          const brute = this.brutesLeft > 0 && Math.random() < this.brutesLeft / this.waveLeft;
          if (brute) this.brutesLeft--;
          this.spawn(brute ? 'brute' : 'enemy'); this.waveLeft--;
        }
      }
      this.villagerT -= dt;
      if (this.villagerT <= 0) {
        this.villagerT = rand(2.5, 4.5);
        if (this.units.filter(u => u.kind === 'villager' && u.state !== 'dead').length < 8) this.spawn('villager');
      }
    }

    const villagers = this.units.filter(u => u.kind === 'villager' && u.state === 'walk');
    for (const u of this.units) this.updateUnit(u, dt, villagers);
    this.units = this.units.filter(u => {
      if (u.remove) { this.world.remove(u.mesh); this.world.remove(u.mesh.userData.shadow); if (u.hpBar) this.world.remove(u.hpBar.bg); }
      return !u.remove;
    });

    // эффекты
    this.fx = this.fx.filter(f => {
      f.t += dt; const k = f.t / f.life;
      if (f.kind === 'ring') { f.obj.scale.setScalar(f.radius * (0.2 + 0.8 * k)); f.obj.material.opacity = 0.9 * (1 - k); }
      if (f.kind === 'text') { f.obj.position.y += S * 0.08 * dt; f.obj.material.opacity = 1 - k * k; }
      if (f.kind === 'dust') { f.obj.position.addScaledVector(f.v, dt); f.obj.scale.setScalar(1 + k * 1.5); f.obj.material.opacity = 0.8 * (1 - k); }
      if (k >= 1) { this.world.remove(f.obj); return false; }
      return true;
    });

    if (this.castle) {
      this.castle.userData.flag.rotation.y = Math.sin(now * 3) * 0.3;
      if (this.baseHp <= 0 && this.state === 'play') {
        this.state = 'over'; this.message = '';
        sfx('lose');
      }
    }
  }

  updateUnit(u, dt, villagers) {
    const S = this.S, ud = u.mesh.userData;
    u.t += dt; u.hitT = Math.max(0, u.hitT - dt);
    let walking = false;

    if (u.state === 'walk' || u.state === 'attack') {
      if (u.stun > 0) { u.stun -= dt; }
      else if (this.base) {
        let target = this.base, range = this.base.R + u.r;
        if (u.kind === 'enemy') {
          let best = null, bd = S * 0.08;
          for (const v of villagers) { const d = Math.hypot(v.pos.x - u.pos.x, v.pos.z - u.pos.z); if (d < bd) { bd = d; best = v; } }
          if (best) { target = { x: best.pos.x, z: best.pos.z, unit: best }; range = u.r * 2.5; }
        }
        const dx = target.x - u.pos.x, dz = target.z - u.pos.z, d = Math.hypot(dx, dz);
        if (d > range) {
          u.state = 'walk'; walking = true;
          u.pos.x += dx / d * u.speed * dt; u.pos.z += dz / d * u.speed * dt;
        } else if (u.kind === 'villager') {
          // дошёл до замка
          u.state = 'dead'; u.dieT = 0; u.arrived = true;
          this.gold++; this.baseHp = Math.min(this.baseMax, this.baseHp + 2);
          this.popText('+1', '#ffe066', u.pos, u.H); sfx('coin');
        } else {
          u.state = 'attack';
          if (target.unit) this.damage(target.unit, u.dps * 2.5 * dt, 'enemy');
          else {
            this.baseHp -= u.dps * dt;
            if (Math.floor(u.t * 2) !== Math.floor((u.t - dt) * 2)) sfx('hit');
          }
        }
        if (d > 1e-6) u.mesh.rotation.y = Math.atan2(dx, dz);
        // расталкиваемся, чтобы не сливаться в кучу
        for (const o of this.units) {
          if (o === u || o.state !== 'walk' && o.state !== 'attack') continue;
          const ox = u.pos.x - o.pos.x, oz = u.pos.z - o.pos.z, od = Math.hypot(ox, oz), min = u.r + o.r;
          if (od > 1e-6 && od < min) { u.pos.x += ox / od * (min - od) * 0.5; u.pos.z += oz / od * (min - od) * 0.5; }
        }
      }
      u.pos.y = 0;
    } else if (u.state === 'flying' || u.state === 'falling') {
      u.vel.y -= this.G * dt;
      u.pos.addScaledVector(u.vel, dt);
      u.mesh.rotation.x += dt * 6 * Math.min(1, u.vel.length() / S);
      // сбиваем других в полёте
      if (u.state === 'flying' && u.vel.length() > S * 0.8) {
        for (const o of this.units) {
          if (o === u || o.state !== 'walk' && o.state !== 'attack' || u.hitBy.has(o)) continue;
          if (u.pos.distanceTo(o.pos) < (u.r + o.r) * 1.6 && u.pos.y < o.H) {
            u.hitBy.add(o);
            this.damage(o, 10 * u.mass, 'bowl');
            this.launch(o, u.vel.x * 0.5, S * 0.5, u.vel.z * 0.5);
            sfx('thud');
          }
        }
      }
      if (u.state === 'flying' && u.pos.y <= 0) {
        if (this.inside(u.pos.x, u.pos.z)) {
          const impact = u.vel.length() / S;
          u.pos.y = 0; u.mesh.rotation.x = 0;
          const dmg = Math.max(0, impact - 0.9) * 45 * (u.kind === 'villager' ? 0.6 : 1);
          if (dmg > 0) { this.damage(u, dmg, 'fall'); this.dust(u.pos, 3, u.r); sfx('thud'); }
          if (u.state !== 'dead') { u.state = 'walk'; u.stun = Math.min(1.2, 0.3 + impact * 0.3); }
        } else {
          u.state = 'falling';
          this.popText(u.kind === 'enemy' ? 'Упал!' : 'Ой!', '#ffffff', u.pos, u.H * 0.5);
          if (u.kind === 'enemy') { this.kills++; this.gold += u.brute ? 3 : 1; }
          sfx('fall');
        }
      }
      if (u.state === 'falling' && u.pos.y < -S * 0.4) u.remove = true;
    } else if (u.state === 'held') {
      u.mesh.rotation.z = Math.sin(u.t * 14) * 0.35;
      ud.legs[0].rotation.x = Math.sin(u.t * 20) * 0.9; ud.legs[1].rotation.x = -ud.legs[0].rotation.x;
    } else if (u.state === 'dead') {
      u.dieT += dt;
      const k = u.dieT / 0.4;
      if (u.arrived) u.mesh.scale.setScalar((u.brute ? 1.5 : 1) * Math.max(0.01, 1 - k));
      else { u.mesh.rotation.x = Math.min(Math.PI / 2, k * Math.PI / 2); u.mesh.position.y = 0; }
      if (u.dieT > (u.arrived ? 0.4 : 1.2)) u.remove = true;
    }

    // анимация
    if (u.state === 'walk' || u.state === 'attack') {
      u.mesh.rotation.x = 0; u.mesh.rotation.z = 0;
      const sw = walking ? Math.sin(u.t * 12) * 0.6 : 0;
      ud.legs[0].rotation.x = sw; ud.legs[1].rotation.x = -sw;
      ud.arms[0].rotation.x = -sw; ud.arms[1].rotation.x = u.state === 'attack' ? -1.2 + Math.sin(u.t * 10) * 0.8 : sw;
      ud.rig.position.y = walking ? Math.abs(Math.sin(u.t * 12)) * u.H * 0.04 : 0;
    }
    u.mesh.position.copy(u.pos);
    ud.rig.visible = !(u.hitT > 0 && Math.floor(u.hitT * 30) % 2 === 0);
    const sh = ud.shadow;
    sh.visible = u.state !== 'falling' && this.inside(u.pos.x, u.pos.z);
    sh.position.set(u.pos.x, S * 0.0015, u.pos.z);
    sh.scale.setScalar((u.brute ? 1.5 : 1) * clamp(1 - u.pos.y / (S * 0.3), 0.3, 1));
    if (u.hpBar) {
      const b = u.hpBar.bg;
      b.visible = u.hp < u.maxHp && u.state !== 'dead' && u.state !== 'falling';
      b.position.set(u.pos.x, u.pos.y + u.H * 1.15, u.pos.z);
      b.quaternion.copy(this.camera.quaternion);
      u.hpBar.fg.scale.x = Math.max(0.001, u.hp / u.maxHp);
    }
  }

  render() { if (this.pose) this.renderer.render(this.scene, this.camera); }

  heldIds() { return new Set(this.held.keys()); }
}
