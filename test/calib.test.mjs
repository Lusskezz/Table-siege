import { lookAtPose, project, calibrateFromTaps, cameraToWorld, rayToPlane, defaultFocal } from '../js/calib.js';
const W = 0.6, D = 0.4, w = 1280, h = 720, f = defaultFocal(w, h), cx = w / 2, cy = h / 2;
let fails = 0;
const check = (name, cond, info) => { if (!cond) { fails++; console.log('FAIL', name, info); } else console.log('ok  ', name); };
for (const [cam, tgt] of [[[0.3, 0.45, 0.75], [0.3, 0, 0.2]], [[0.1, 0.3, 0.7], [0.35, 0, 0.15]], [[0.48, 0.5, 0.8], [0.3, 0, 0.2]], [[0.3, 0.7, 0.45], [0.3, 0, 0.15]]]) {
  const truth = lookAtPose(cam, tgt, f, cx, cy, W, D);
  const corners = [[0, 0, 0], [W, 0, 0], [W, 0, D], [0, 0, D]].map(p => project(truth, p).slice(0, 2));
  const shuffled = [corners[2], corners[0], corners[3], corners[1]];
  const pose = calibrateFromTaps(shuffled, W, f, cx, cy)?.pose;
  check('pose found', !!pose);
  if (!pose) continue;
  check('depth recovered', Math.abs(pose.D - D) < 1e-3, pose.D);
  check('camera position', Math.hypot(...pose.C.map((v, i) => v - cam[i])) < 1e-3, pose.C);
  const p = project(pose, [0.2, 0.05, 0.1]), q = project(truth, [0.2, 0.05, 0.1]);
  check('3D point reprojects', Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5, [p, q]);
  const hit = rayToPlane(pose, q[0], q[1], 0.05);
  check('ray->plane', Math.hypot(hit[0] - 0.2, hit[2] - 0.1) < 1e-3, hit);
  const back = cameraToWorld(pose, q[0], q[1], q[2]);
  check('camera->world', Math.hypot(back[0] - 0.2, back[1] - 0.05, back[2] - 0.1) < 1e-3, back);
}
process.exit(fails ? 1 : 0);
