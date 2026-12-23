// learn.js -- what the app works out from your driving: suggested boxes, the aim, and the practice score.
//
// A photo knows where the robot stood (pose: x, y in mm and the heading in degrees, left = +). A pick-up tells where
// the toy lay. So the app can work out where that toy was in the photos from the minute before, and suggest a box.
import { settings } from './store.js';

const CAM_AHEAD = 80;                               // mm from the wheel axle to the camera
const CAM_HIGH = 50;                                // mm from the floor to the camera
const FINGERS = 115;                                // mm from the camera to the toy when the gripper closes (130 - 15)
const APPROACH_MS = 90000;                          // photos this long before a pick-up belong to it
const deg = Math.PI / 180;
const clip = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap = (d) => ((d % 360) + 540) % 360 - 180;
export const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

const horizon = () => (settings.horizons.length >= 5 ? median(settings.horizons) : 60);     // row where the floor ends far away
const focal = (camdeg) => (1.2 / camdeg) / deg;     // pixels; the robot's x runs from -100 to 100 over 240 pixels
export const mainBox = (p, t = 'toy') => (p.boxes || []).filter((b) => b.t === t).sort((a, b) => b.w * b.h - a.w * a.h)[0];

// A box inside the picture, or null when too little of it can be seen.
function boxAt(t, cx, bottom, w, h) {
  const x = clip(cx - w / 2, 0, 240), x2 = clip(cx + w / 2, 0, 240), y = clip(bottom - h, 0, 240), y2 = clip(bottom, 0, 240);
  if (x2 - x < 8 || y2 - y < 8 || (x2 - x) * (y2 - y) < w * h * 0.4) return null;
  return { t, x: Math.round(x), y: Math.round(y), w: Math.round(x2 - x), h: Math.round(y2 - y) };
}

const pickDist = (p) => (p.pick?.fwd || 165) + FINGERS;

// The toy right in front of the robot: where the finder saw it, or else on the white line.
export function guessFront(p, t, wide) {
  const d = pickDist(p), f = focal(p.camdeg), w = f * wide / d;
  const b = boxAt(t, 120 + 1.2 * (p.saw ? p.x : p.line || 0), horizon() + CAM_HIGH * f / d, w, w * 0.7);
  if (b) { p.boxes = [b]; p.guess = true; }
}

// The way to the toy box: three pictures at different distances, picked when you drop. at = where the robot stood then.
// Close up a box fills the whole picture, so the useful photos are the ones from the way there.
const BOX_WIDE = 300, BOX_HIGH = 100;               // mm
export function boxPhotos(way, at) {
  const r = (CAM_AHEAD + at.tof), bx = at.x + r * Math.cos(at.a * deg), by = at.y + r * Math.sin(at.a * deg), out = [];
  const seen = way.filter((q) => q.boot === at.boot).map((q) => {
    const dx = bx - q.x - CAM_AHEAD * Math.cos(q.a * deg), dy = by - q.y - CAM_AHEAD * Math.sin(q.a * deg);
    return { ...q, d: Math.hypot(dx, dy), px: -wrap(Math.atan2(dy, dx) / deg - q.a) / q.camdeg };
  }).filter((q) => Math.abs(q.px) < 70);
  for (const want of [600, 1000, 1600]) {
    const far = (q) => Math.abs(Math.log(q.d / want)), q = seen.filter((c) => !out.includes(c) && far(c) < 0.25).sort((a, b) => far(a) - far(b))[0];
    if (q) out.push(q);
  }
  for (const q of out) {
    const f = focal(q.camdeg);
    q.box = boxAt('box', 120 + 1.2 * q.px, horizon() + CAM_HIGH * f / q.d, BOX_WIDE * f / q.d, BOX_HIGH * f / q.d);
  }
  return out;
}

// Which group a photo belongs to: toy, back (background), box (toy box), leave (don't pick).
export function group(p, cats) {
  const has = (t) => p.boxes?.some((b) => b.t === t);
  if (p.label === 'leave') return 'leave';
  if (cats.includes(p.label) || has('toy')) return 'toy';
  if (has('leave')) return 'leave';
  if (p.label === 'box' || has('box')) return 'box';
  if (p.label !== 'none' && (p.saw || p.kind === 'grab')) return 'toy';        // the robot or you saw one: look for it first
  return 'back';
}

// Suggest the toy of this pick-up in the photos you took on the way to it. Returns how many.
export function guessApproach(pick, photos) {
  const b = mainBox(pick);
  if (!b || !pick.pose || pick.pick?.ok !== true) return 0;
  const d0 = pickDist(pick), hor = horizon(), [px, py, pa] = pick.pose;
  const a0 = (pa - (b.x + b.w / 2 - 120) / 1.2 * pick.camdeg) * deg;
  const tx = px + CAM_AHEAD * Math.cos(pa * deg) + d0 * Math.cos(a0), ty = py + CAM_AHEAD * Math.sin(pa * deg) + d0 * Math.sin(a0);
  let n = 0;
  for (const q of photos) {
    if (q.kind !== 'drive' || q.checked || q.held || q.boot !== pick.boot || q.t >= pick.t || pick.t - q.t > APPROACH_MS) continue;
    if (q.boxes?.length && !q.guess) continue;      // you or Claude have drawn there
    const [qx, qy, qa] = q.pose, dx = tx - qx - CAM_AHEAD * Math.cos(qa * deg), dy = ty - qy - CAM_AHEAD * Math.sin(qa * deg);
    const d = Math.hypot(dx, dy);
    let x = -wrap(Math.atan2(dy, dx) / deg - qa) / q.camdeg;
    q.boxes = null; q.guess = false; delete q.dist;
    if (d < 150 || d > 2500 || Math.abs(x) > 100) continue;
    if (q.saw && Math.abs(q.x - x) < 25) x = q.x;   // the finder saw it about there: it knows better
    const s = d0 / d, box = boxAt('toy', 120 + 1.2 * x, hor + (b.y + b.h - hor) * s, Math.max(10, b.w * s), Math.max(10, b.h * s));
    if (!box) continue;
    q.boxes = [box]; q.guess = true; q.dist = Math.round(d); q.of = pick.id;
    n++;
  }
  return n;
}

// You have corrected a suggested box: that shows how the camera really looks at the floor.
export function learnHorizon(q, photos) {
  const pick = photos.find((p) => p.id === q.of), a = q.guess ? null : mainBox(q), b = pick && !pick.guess && mainBox(pick);
  if (!a || !b || !q.dist || (q.boxes || []).length !== 1) return;
  const d0 = pickDist(pick);
  if (q.dist < 1.5 * d0) return;
  const h = ((a.y + a.h) * q.dist - (b.y + b.h) * d0) / (q.dist - d0);
  if (h > 0 && h < 120) settings.horizons = [...settings.horizons, Math.round(h)].slice(-20);
}

// ---- the aim, from your good pick-ups ----
export const AIM_NEED = 30;
export function aim(photos) {
  const all = photos.filter((p) => p.pick?.ok === true || p.pick?.ok === false).slice(-100);
  const good = all.filter((p) => p.pick.ok);
  const xs = good.map((p) => { const b = !p.guess && mainBox(p); return b ? (b.x + b.w / 2 - 120) / 1.2 : p.saw ? p.x : null; }).filter((x) => x !== null);
  const tofs = good.map((p) => p.tof).filter((t) => t > 0).sort((a, b) => a - b);
  const at = (f) => tofs[Math.round((tofs.length - 1) * f)];
  const r = { good: good.length, missed: all.length - good.length, x: null, near: null, far: null };
  if (xs.length >= 5) r.x = Math.round(median(xs));
  if (tofs.length >= 5) { r.near = clip(Math.floor(at(0.1) / 10) * 10 - 20, 50, 780); r.far = clip(Math.ceil(at(0.9) / 10) * 10 + 20, r.near + 20, 800); }
  return r;
}

// ---- practice score: did the robot itself see what you know is there? ----
export function score(photos, cats) {
  const known = photos.filter((p) => p.saw !== undefined && p.label !== 'box' && !p.held && (p.checked || p.pick?.ok === true)).slice(-100);
  const r = { n: known.length, missed: 0, wrong: 0, right: 0 };
  for (const p of known) {
    const toy = Boolean(mainBox(p)) || cats.includes(p.label);
    if (toy === p.saw) r.right++; else if (toy) r.missed++; else r.wrong++;
  }
  return r;
}
