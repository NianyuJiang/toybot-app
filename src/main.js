// main.js -- the screens of the ToyBot app.
import { CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { Robot, sleep } from './robot.js';
import { settings, loadSettings, saveSettings, claudeLeft, driveLeft, loadPhotos, savePhotos, addPhoto, photoB64, deletePhoto, photos, appendLog, newLogs, today } from './store.js';
import { MODELS, askToy, suggest } from './claude.js';
import { makePack, bytesToB64 } from './pack.js';
import { guessFront, guessApproach, boxPhotos, group, learnHorizon, mainBox, aim, score, AIM_NEED } from './learn.js';

const $ = (id) => document.getElementById(id);
const NAMES = { none: 'Background', leave: 'Don\'t pick', box: 'Toy box' };
const WHY = { big: 'too big', heavy: 'too heavy', fragile: 'fragile' };
const nice = (c) => (NAMES[c] ? NAMES[c] : c ? c[0].toUpperCase() + c.slice(1).replaceAll('_', ' ') : 'No label');
let robot, S = null;                                // S = the robot's last status, null = not connected
let cats = ['lego', 'cars', 'wood_blocks', 'others'];
let page = 'drive', mode = 'manual', logText = '';
let picAt = 0;                                      // when the last camera picture came

// ---------------- small helpers ----------------
let toastTimer;
function toast(text, bad = false) {
  $('toast').textContent = text;
  $('toast').className = bad ? 'on bad' : 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').className = ''; }, bad ? 5000 : 2600);
}
const buzz = () => Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
function seg(id, cb) {
  $(id).onclick = (e) => { const v = e.target.dataset?.v; if (v) { setSeg(id, v); cb(v); } };
}
function setSeg(id, v) { for (const b of $(id).children) b.classList.toggle('on', b.dataset.v === String(v)); }
async function send(c) {
  try { await robot.cmd(c); return true; } catch (e) { toast(e.message, true); return false; }
}
// A connected robot ignores new commands while it works; this says so instead of doing nothing.
const busy = () => Boolean(S?.job);

async function stop() {
  buzz();
  releaseStick();
  const ok = await robot.stop();
  if (ok) toast('Stopped');
  else toast('STOP did not reach the robot! Press a button on the robot or switch it off.', true);
}

// ---------------- drive page ----------------
function pickState() {
  const t = S.tof;
  if (!S.eyes) return ['', 'No camera', 'The robot does not hear the camera'];
  if (!S.link) return ['', 'No wheels', 'The robot board does not hear the Romi'];
  if (t <= 0) return ['bad', 'No distance', 'The ToF sensor sees nothing'];
  if (t < S.near) return ['bad', 'Too close', `${t} mm. Drive back a little`];
  if (t > S.far) return ['bad', 'Too far', `${t} mm. Drive closer`];
  return ['ok', 'Pick up', S.toy ? `${t} mm, in range` : `${t} mm, in range. The robot sees no toy, check the picture`];
}

function big(el, cls, title, sub) {
  const key = `${cls}|${title}|${sub}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.className = `big ${cls}`;
  el.replaceChildren(title, Object.assign(document.createElement('small'), { textContent: sub }));
}

// With the camera about 15 cm from the box, the robot drives 10 cm in and lets go.
function dropState() {
  if (S.dnear === undefined) return ['ok', 'Drive to a box, then drop the toy in:'];         // older sketch
  const t = S.tof, mid = Math.round((S.dnear + S.dfar) / 2);
  if (t <= 0) return ['bad', `No distance. Stop about ${mid} mm from the box.`];
  if (t > S.dfar) return ['bad', `Too far: ${t} mm. Stop about ${mid} mm from the box.`];
  if (t < S.dnear) return ['bad', `Too close: ${t} mm. Back up to about ${mid} mm.`];
  return ['ok', `${t} mm, good. Which box is it?`];
}
let lastSign = { v: '', t: 0 };                     // close to the box its sign is too big to see: remember it

function lastDoing() {                              // the newest log line that says what the robot is doing
  const m = logText.match(/^.*\b(GRAB|DROP|PICK|FETCH|TIDY|CLAUDE|SEEK|PHOTOS|SURVEY|BOX)\b.*$/gm);
  return m ? m[m.length - 1].replace(/^\s*[\d.]+\s+/, '') : '';
}

function drawDrive() {
  $('dot').className = S ? 'on' : '';
  $('conn').textContent = S ? (S.wifi === 'ok' && robot.host !== '192.168.4.1' ? 'Connected' : 'Connected to the robot\'s own Wi-Fi')
    : robot.wrongKey ? 'This phone is not paired: see Settings' : 'Looking for the robot';
  const v = S ? S.batt / 1000 : 0;
  $('batt').textContent = v ? `${v.toFixed(1)} V` : '';
  $('batt').className = v && v < 6.9 ? 'low' : '';

  $('manual').hidden = mode !== 'manual';
  $('auto').hidden = mode !== 'auto';
  const old = Date.now() - picAt > 2500;
  $('view').className = old ? 'old' : '';
  $('nocam').hidden = picAt > 0 && !old;
  $('nocam').textContent = !S ? 'Not connected' : !S.eyes ? 'The camera does not answer' : busy() ? '' : 'Waiting for the camera';
  $('line').hidden = !S || mode !== 'manual';
  if (S) $('line').style.left = `${50 + S.line / 2}%`;
  $('tof').textContent = S && S.tof > 0 ? `ToF ${S.tof} mm` : 'ToF --';
  $('sees').textContent = !S ? '' : S.sign ? `${nice(S.sign)} box` : S.toy ? `toy ${S.conf}%` : S.leave ? 'not for me' : '';

  const holding = Boolean(S?.hold) && !busy();
  $('drop').hidden = !holding;
  $('pick').hidden = holding;
  $('stick').classList.toggle('off', !S || busy());
  if (!S) { big($('pick'), '', 'Pick up', 'Not connected'); $('pick').disabled = true; $('force').hidden = true; }
  else if (busy()) { big($('pick'), '', S.job === 'dropin' ? 'Dropping' : 'Working', lastDoing()); $('pick').disabled = true; $('force').hidden = true; }
  else if (!holding) {
    const [cls, title, sub] = pickState();
    big($('pick'), cls, title, sub);
    $('pick').disabled = false;
    $('force').hidden = cls !== 'bad';
  } else $('force').hidden = true;
  $('leave').hidden = !S || busy() || asking || S.camdeg === undefined;
  $('leave').textContent = holding ? 'Too heavy or big: put it down' : 'Don\'t pick this one';
  $('why').hidden = !asking;
  if (asking) { $('pick').hidden = $('drop').hidden = $('force').hidden = true; }
  if (holding) {
    const [cls, where] = dropState();
    $('drop').className = cls;
    $('dropmsg').textContent = where;
    $('holdmsg').textContent = S.heavy && S.strain > S.heavy ? 'The arm hangs low: maybe too heavy.' : S.grip === 0 ? 'I don\'t feel a toy. Can you see one?' : '';
    if (S.sign) lastSign = { v: S.sign, t: Date.now() };
    const sign = Date.now() - lastSign.t < 15000 ? lastSign.v : '';
    for (const b of $('cats').children) {
      const here = b.dataset.v === sign;
      b.classList.toggle('here', here);
      b.lastChild.textContent = here ? 'in front of the robot' : '';
    }
  }

  // auto
  const tidying = S && (S.job === 'tidy' || S.job === 'autostart');
  $('tidy').disabled = !S || busy();
  if (!S) big($('tidy'), '', 'Start tidying', 'Not connected');
  else if (tidying) big($('tidy'), '', 'Tidying', `${S.done} ${S.done === 1 ? 'toy' : 'toys'} put away`);
  else if (busy()) big($('tidy'), '', 'Working', lastDoing());
  else big($('tidy'), 'ok', 'Start tidying', S.done ? `Last time: ${S.done} put away` : 'Face the robot to the boxes first');
  const left = claudeLeft();
  $('autohint').textContent = !settings.claudeKey ? 'Claude is off: add your API key in Settings. The robot uses its own small model.'
    : !settings.claudeOn ? 'Claude is switched off in Settings. The robot uses its own small model.'
      : left ? `Claude checks every toy before the robot grabs it. ${left} checks left today. Keep this app open.`
        : 'The Claude limit for today is used up. The robot uses its own small model.';
}

function drawFeed() {
  const lines = logText.split('\n').filter((l) => /\b(TIDY|FETCH|PICK|CLAUDE|DROP|SURVEY|STOP|GO|SEEK)\b/.test(l)).slice(-7);
  $('feed').replaceChildren(...lines.map((l) => Object.assign(document.createElement('li'), { textContent: l.replace(/^\s*[\d.]+\s+/, '') })));
}

// ---- joystick ----
let stickId = null;
function moveStick(e) {
  const r = $('stick').getBoundingClientRect(), R = r.width / 2 - 18;
  let x = (e.clientX - r.left - r.width / 2) / R, y = (e.clientY - r.top - r.height / 2) / R;
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  $('stick').firstElementChild.style.transform = `translate(${x * R}px,${y * R}px)`;
  const dead = (v) => (Math.abs(v) < 0.14 ? 0 : v);
  const fwd = -dead(y) * settings.speed, turn = dead(x) * settings.speed * 0.55;
  const cap = (v) => Math.round(Math.max(-200, Math.min(200, v)));
  robot.drive = { l: cap(fwd + turn), r: cap(fwd - turn) };
}
function releaseStick() {
  stickId = null;
  $('stick').firstElementChild.style.transform = '';
  if (robot.drive) {
    if (robot.drive.l || robot.drive.r) stoppedAt = Date.now();
    robot.drive = { l: 0, r: 0 };                   // say "stop" once or twice, then be quiet
    const mine = robot.drive;
    setTimeout(() => { if (robot.drive === mine) robot.drive = null; }, 450);
  }
}
function setupStick() {
  const st = $('stick');
  st.onpointerdown = (e) => {
    if (!S || busy()) { toast(S ? 'The robot is working. Press STOP first.' : 'Not connected'); return; }
    stickId = e.pointerId;
    st.setPointerCapture(e.pointerId);
    moveStick(e);
  };
  st.onpointermove = (e) => { if (e.pointerId === stickId) moveStick(e); };
  st.onpointerup = st.onpointercancel = st.onlostpointercapture = (e) => { if (e.pointerId === stickId) releaseStick(); };
}

// ---- pick up, drop = label ----
let dropping = null;                                // { id, label, why } while the robot lets go
let asking = false;                                 // "why not pick it?" is open
async function leaveIt(why) {                       // a toy the robot must not pick: photo (or put it down) and remember
  asking = false;
  buzz();
  releaseStick();
  if (S?.hold) { if (await send('release')) dropping = { id: settings.carry, label: 'leave', why }; }
  else if (await send(`shot leave ${why}`)) toast(`Photo saved: don't pick, ${WHY[why]}`);
  drawDrive();
}
async function pick(force) {
  if (!S || busy()) return;
  const [cls, , sub] = pickState();
  if (cls !== 'ok' && !force) { toast(sub, true); return; }
  buzz();
  releaseStick();
  settings.carry = null;
  way = [];
  if (await send(force ? 'grab force' : 'grab')) toast('Photo first, then the arm');
}
let dropSure = { label: '', t: 0 };
async function drop(label) {
  if (!S || busy()) return;
  const [cls, where] = dropState();
  if (label && cls !== 'ok' && !(dropSure.label === label && Date.now() - dropSure.t < 5000)) {
    dropSure = { label, t: Date.now() };
    toast(`${where} Tap ${nice(label)} again to drop anyway.`, true);
    return;
  }
  buzz();
  releaseStick();
  const at = cls === 'ok' && S.dnear !== undefined ? { x: S.px, y: S.py, a: S.pa, tof: S.tof, boot: S.boot } : null;
  if (await send(label ? `dropin ${label}` : 'release')) dropping = { id: settings.carry, label, at };
}
async function dropDone() {
  const { id, label, why, at } = dropping;
  dropping = null;
  if (at && cats.includes(label)) await keepBoxPhotos(at, label);
  way = [];
  settings.carry = null;
  saveSettings();
  const p = photos.find((q) => q.id === id);
  if (!p) { if (label) toast('Dropped. There was no photo of this one.'); return; }
  p.pick = { ...p.pick, ok: label === 'leave' ? undefined : cats.includes(label) };      // too heavy is not a bad aim
  p.sent = false;
  if (label === 'leave') { p.label = label; p.why = why; p.by = 'you'; guess(p); toast(`Remembered: don't pick, ${WHY[why]}`); }
  else if (label) {
    p.label = label; p.by = 'drop';
    guess(p);
    guessApproach(p, photos);
    toast(`Saved: this photo is "${nice(label)}"`);
  } else p.note = 'missed or let go';
  logLine(`${label ? 'drop' : 'missed'} ${label || ''}`);
  await savePhotos();
  drawPhotos();
}

function guess(p) {                                 // a first box around the toy in front, for you to check
  if (p.boxes?.length || !p.camdeg) return;
  if (p.label === 'leave') guessFront(p, 'leave', 90); else guessFront(p, 'toy', 45);
}

// ---------------- photos while driving, driving log ----------------
let stoppedAt = 0, lastKept = null;                 // when the joystick was let go; where the last such photo was taken
let way = [];                                        // pictures on the way to the box, in memory only
function rememberWay(bytes) {
  const st = S;
  if (mode !== 'manual' || !st?.hold || busy() || st.px === undefined || Math.abs(st.ml - st.mr) > 60) return;    // not while turning fast: blurred
  const w = way[way.length - 1];
  if (w && Math.hypot(st.px - w.x, st.py - w.y) < 80 && Math.abs(st.pa - w.a) < 6) return;
  way.push({ bytes, t: Date.now(), x: st.px, y: st.py, a: st.pa, boot: st.boot, camdeg: st.camdeg, tof: st.tof });
  if (way.length > 60) way.shift();
}
async function keepBoxPhotos(at, which) {
  for (const q of boxPhotos(way, at)) {
    await addPhoto(bytesToB64(q.bytes), { t: q.t, kind: 'box', label: 'box', which, by: 'drop', held: true, tof: q.tof, x: 0,
      boxes: q.box ? [q.box] : null, guess: Boolean(q.box), boot: q.boot, pose: [q.x, q.y, q.a], camdeg: q.camdeg });
  }
}
async function keepPicture(bytes) {
  if (!stoppedAt || Date.now() - stoppedAt < 1000 || robot.drive?.l || robot.drive?.r) return;
  const st = S, late = Date.now() - stoppedAt > 4000;
  stoppedAt = 0;
  if (late || mode !== 'manual' || !st || st.px === undefined || busy() || !driveLeft()) return;
  if (st.hold) return;                              // with a toy in the gripper: see rememberWay
  const w = lastKept;
  if (w && w.boot === st.boot && Math.hypot(st.px - w.x, st.py - w.y) < 100 && Math.abs(st.pa - w.a) < 6) return;
  lastKept = { boot: st.boot, x: st.px, y: st.py, a: st.pa };
  settings.drv++;
  saveSettings();
  await addPhoto(bytesToB64(bytes), { kind: 'drive', x: st.toy ? st.x : 0, tof: st.tof, held: false, ...seen(st.toy, st.conf, st, st.px, st.py, st.pa) });
  drawPhotos();
}
const seen = (saw, sure, st, x, y, a) => ({ saw, sure: saw ? sure : 0, boot: st.boot, pose: [x, y, a], camdeg: st.camdeg, line: st.line });

let logBuf = '', logAt = 0, logFlushed = 0;
function logLine(event = '') {
  if (!S || S.px === undefined) return;
  if (!logBuf && !logFlushed) logBuf = '# time_ms,x_mm,y_mm,heading_deg,toy_x,toy_sure,tof_mm,left,right,holding,sign,event\n';
  logBuf += [Date.now(), S.px, S.py, S.pa, S.toy ? S.x : '', S.toy ? S.conf : '', S.tof, S.ml, S.mr, S.hold ? 1 : 0, S.sign, event.trim()].join(',') + '\n';
  if (event) flushLog();                            // a pick-up or a drop is worth saving at once
}
function flushLog() {
  if (!logBuf) return;
  const t = logBuf;
  logBuf = ''; logFlushed = Date.now();
  return appendLog(t);
}

// ---------------- photos from the robot ----------------
let fetching = false;
let lastPic = null;                                 // { no, boot, p, b64 } the newest photo from the robot
async function fetchShot(st) {
  if (fetching || !st.shot) return;
  if (st.boot !== settings.lastBoot) { settings.lastBoot = st.boot; settings.lastShot = 0; }
  if (st.shot <= settings.lastShot) return;
  fetching = true;
  try {
    const r = await robot.get('/shot.jpg', { n: st.shot }, 4000);
    const b64 = bytesToB64(r.bytes);
    const info = { kind: st.kind, x: st.sx, tof: st.stof, label: cats.includes(st.label) ? st.label : '', by: st.label ? 'robot' : '' };
    if (st.ssaw !== undefined) Object.assign(info, seen(st.ssaw, st.sconf, st, st.spx, st.spy, st.spa));
    if (st.kind === 'leave') { info.label = 'leave'; info.why = st.label; info.by = 'you'; guess(info); }
    if (st.kind === 'heavy') { info.label = 'leave'; info.why = 'heavy'; info.note = 'The arm could not lift it'; guess(info); }
    const p = await addPhoto(b64, info);
    settings.lastShot = st.shot;
    if (st.kind === 'grab') { settings.carry = p.id; logLine('pick'); }
    saveSettings();
    lastPic = { no: st.shot, boot: st.boot, p, b64 };
    drawPhotos();
  } catch (e) {
    if (e.status === 404) settings.lastShot = st.shot;               // it has taken a newer one already
    else { console.error('photo', e); await sleep(500); }
  } finally { fetching = false; }
}

// The robot waits for this answer (st.ask = the number of the photo it asks about).
async function answerRobot(st) {
  if (!st.ask || !lastPic || lastPic.asked || lastPic.no !== st.ask || lastPic.boot !== st.boot) return;
  lastPic.asked = true;
  const { p, b64, no } = lastPic;
  let a;
  try {
    settings.used++;
    a = await askToy(settings.claudeKey, settings.model, b64, cats, { w: settings.gripW, g: settings.gripG });
  } catch (e) {
    toast(`Claude: ${claudeError(e)}`, true);
    a = { label: 'unknown', conf: 0, what: '' };    // the robot goes on with its own model at once
  }
  for (let i = 0; i < 3; i++) {
    try { await robot.get('/answer', { q: no, label: a.label === 'leave' && st.camdeg === undefined ? 'none' : a.label, conf: a.conf }); break; } catch (e) { if (e.status) break; }
  }
  if (a.label !== 'unknown') { p.label = a.label; if (a.why) p.why = a.why; p.by = 'claude'; p.note = `Claude: ${a.what}${a.why ? `, ${WHY[a.why]}` : ''} (${a.conf}%)`; if (a.label !== 'none') guess(p); await savePhotos(); drawPhotos(); }
  saveSettings();
}
function claudeError(e) {
  if (e.status === 401) return 'the API key is wrong';
  if (e.status === 429) return 'too many requests, or the credit is used up';
  return String(e.message || e).slice(0, 140);
}

// ---------------- photos page ----------------
let filter = 'new', kind = 'toy';
const shown = () => photos.filter((p) => p.checked === (filter === 'done') && group(p, cats) === kind).reverse();
const urls = new Map();
async function photoUrl(id) {
  if (!urls.has(id)) urls.set(id, `data:image/jpeg;base64,${await photoB64(id)}`);
  return urls.get(id);
}
const lazy = new IntersectionObserver((es) => {
  for (const e of es) if (e.isIntersecting) { lazy.unobserve(e.target); photoUrl(e.target.dataset.id).then((u) => { e.target.src = u; }).catch(() => {}); }
});

function drawPhotos() {
  const fresh = photos.filter((p) => !p.checked).length;
  $('badge').hidden = !fresh;
  $('badge').textContent = fresh;
  if (page !== 'photos') return;
  const list = shown();
  setSeg('kind', kind);
  for (const b of $('kind').children) {
    const n = photos.filter((p) => p.checked === (filter === 'done') && group(p, cats) === b.dataset.v).length;
    b.lastChild.textContent = n || '';
  }
  $('backhint').hidden = kind !== 'back' || filter !== 'new' || !list.length;
  $('grid').replaceChildren(...list.map((p) => {
    const b = document.createElement('button'), i = document.createElement('img'), s = document.createElement('span');
    i.dataset.id = p.id; i.alt = '';
    s.textContent = (p.label ? nice(p.label) : p.boxes?.length ? 'Toy' : p.saw ? 'Toy?' : kind === 'back' ? (p.asked ? 'No toy (Claude)' : 'Not checked') : 'No label') + (p.boxes?.length ? (p.guess ? ' ▢?' : ' ▢') : '');
    b.append(i, s);
    b.onclick = () => openPhoto(p);
    lazy.observe(i);
    return b;
  }));
  $('empty').hidden = list.length > 0;
  $('empty').textContent = filter === 'new' ? 'Nothing to check in this group.' : 'No checked photos in this group yet.';
  const done = photos.filter((p) => p.checked), n = (t) => done.filter((p) => p.boxes?.some((b) => b.t === t)).length;
  $('counts').textContent = `Checked photos for the finder: ${n('toy')} with toys, ${done.filter((p) => p.label === 'none').length} without, ${n('box')} with a toy box, ${n('leave')} "don't pick". `
    + `Categories: ${cats.map((c) => `${nice(c)} ${photos.filter((p) => p.label === c && (p.checked || p.by === 'drop')).length}`).join(', ')}.`;
  const sc = score(photos, cats);
  $('score').textContent = sc.n < 20 ? `Practice score: after ${20 - sc.n} more checked photos.`
    : `Practice score: the robot was right in ${Math.round(100 * sc.right / sc.n)}% of the last ${sc.n} photos. It missed ${sc.missed} ${sc.missed === 1 ? 'toy' : 'toys'} and saw ${sc.wrong} that ${sc.wrong === 1 ? 'was not' : 'were not'} there.`;
  const ask = askList().length;
  $('askall').hidden = !settings.claudeKey || (!ask && !asker);
  $('askall').textContent = asker ? `Claude is looking, ${ask} to go. Tap to stop` : filter === 'done' ? `Let Claude double-check ${Math.min(ask, claudeLeft())}` : `Ask Claude to look at ${Math.min(ask, claudeLeft())}`;
  $('askall').disabled = !asker && !claudeLeft();
  const unsent = photos.filter((p) => !p.sent).length;
  $('send').textContent = unsent ? `Send ${unsent} to laptop` : 'All on the laptop';
  $('send').disabled = !unsent;
  $('share').disabled = !photos.length;
}

// Claude draws the boxes in all photos that have none, or only a guess. You check them afterwards.
let asker = false;
const askList = () => (filter === 'done'
  ? photos.filter((p) => p.checked && !p.asked && group(p, cats) === 'back')                 // a second look at your background photos
  : photos.filter((p) => !p.checked && !p.asked && (!p.boxes?.length || p.guess)).sort((a, b) => (group(b, cats) === 'back') - (group(a, cats) === 'back')));
async function askAll() {
  if (asker) { asker = false; drawPhotos(); return; }
  asker = true;
  while (asker && claudeLeft() && askList().length) {
    drawPhotos();
    try { await askBoxes(askList()[0]); } catch (e) { toast(`Claude: ${claudeError(e)}`, true); break; }
  }
  asker = false;
  drawPhotos();
}
async function askBoxes(p) {
  settings.used++;
  saveSettings();
  const was = p.checked;
  const list = await suggest(settings.claudeKey, settings.model, await photoB64(p.id), cats, { w: settings.gripW, g: settings.gripG });
  if (p.checked !== was) return;                    // you were faster
  p.asked = true;
  if (was) {                                        // you said "background": only tell when Claude disagrees
    if (list.length) Object.assign(p, { boxes: list.map((t) => t.box), label: '', by: 'claude', checked: false, sent: false, guess: false, note: 'You said background, but Claude sees something here. Who is right?' });
    await savePhotos();
    return;
  }
  const sure = p.by === 'drop' || p.by === 'you' || p.label === 'box';
  if (list.length || !sure) { p.boxes = list.map((t) => t.box); p.guess = false; }
  const main = list.filter((t) => t.box.t !== 'box').sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];
  if (!sure) { p.label = main ? (main.box.t === 'leave' ? 'leave' : p.kind === 'drive' ? '' : main.cat) : list.length ? 'box' : 'none'; p.by = 'claude'; }
  p.sent = false;
  await savePhotos();
}

const BOXCOLOR = { toy: '#35e07f', box: '#4aa3ff', leave: '#ff9f40' };
let cur = null, curImg = null, boxType = 'toy', draft = null;
async function openPhoto(p) {
  cur = p; curImg = null; draft = null;
  looked = new Set(); setZoom(0);
  setBoxType(p.label === 'leave' || p.label === 'box' ? p.label : 'toy');
  $('sheet').hidden = false;
  $('sheet').scrollTop = 0;
  $('when').textContent = new Date(p.t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  drawSheet();
  const img = new Image();
  img.src = await photoUrl(p.id).catch(() => '');
  await img.decode().catch(() => {});
  if (cur === p) { curImg = img; drawSheet(); }
}
// Closer views of the far floor, left and right (x, y, size in the photo). A small toy hides there.
const VIEWS = [[0, 0, 240], [0, 35, 130], [110, 35, 130]];
let zoom = 0, looked = new Set();
function setZoom(i) { zoom = i; looked.add(i); setSeg('zoom', String(i)); }
const isBack = () => !cur.boxes?.length && (!cur.label || cur.label === 'none');
function setBoxType(v) { boxType = v; setSeg('boxtype', v); }
function setLabel(c) {
  const was = cur.label;
  cur.label = c; cur.by = 'you'; cur.sent = false;
  if (c === 'none') cur.boxes = [];
  if (c === 'leave' && !cur.why) cur.why = 'big';
  if (c !== 'leave') delete cur.why;
  // the main thing changed its kind: so does its box
  const from = was === 'leave' || was === 'box' ? was : 'toy', to = c === 'leave' || c === 'box' ? c : 'toy', b = mainBox(cur, from);
  if (b && from !== to) b.t = to;
  if (c !== 'none') setBoxType(to);
  savePhotos();
  drawSheet();
}
function drawSheet() {
  $('note').textContent = cur.guess ? 'The box is a guess from your driving. Wrong? Tap it away and draw a new one.' : cur.note || (isBack() && cur.saw ? `The robot thought it saw a toy here (${cur.sure}% sure). Is there one?` : isBack() && cur.asked ? 'Claude saw no toy. Do you agree?' : cur.kind === 'box' ? 'Taken on the way to the box' : cur.kind === 'drive' ? 'Taken when you stopped driving' : cur.by === 'drop' ? 'Labelled by the box you dropped it in' : cur.kind === 'collect' ? 'Training photo' : '');
  $('labels').replaceChildren(...[...cats, 'none', 'leave', 'box'].map((c) => {
    const b = document.createElement('button');
    b.textContent = c === 'none' ? 'No toy: background' : nice(c);
    b.className = cur.label === c ? 'on' : '';
    b.onclick = () => setLabel(c);
    return b;
  }));
  $('reason').hidden = cur.label !== 'leave';
  if (cur.label === 'leave') setSeg('reason', cur.why);
  const more = isBack() && !cur.checked && looked.size < VIEWS.length;
  $('ok').textContent = more ? `No toy here, look closer (${looked.size} of ${VIEWS.length})` : isBack() ? 'No toy anywhere: background'
    : cur.boxes?.length ? 'Looks right' : 'Looks right, but the finder needs a box';
  $('ok').className = more ? 'big next' : 'big ok';
  $('backnote').hidden = !isBack();
  const g = $('edit').getContext('2d');
  const [vx, vy, vs] = VIEWS[zoom], k = 480 / vs;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#101614'; g.fillRect(0, 0, 480, 480);
  g.setTransform(k, 0, 0, k, -vx * k, -vy * k);
  g.imageSmoothingQuality = 'high';
  if (curImg?.naturalWidth) g.drawImage(curImg, 0, 0, 240, 240);
  g.lineWidth = 4 / k;
  for (const b of [...(cur.boxes || []), ...(draft ? [draft] : [])]) {
    g.strokeStyle = BOXCOLOR[b.t];
    g.setLineDash(cur.guess && b !== draft ? [6, 5] : []);
    g.strokeRect(b.x, b.y, b.w, b.h);
  }
  g.setLineDash([]);
}
function setupSheet() {
  const c = $('edit');
  let from = null;
  const at = (e) => { const r = c.getBoundingClientRect(), [vx, vy, vs] = VIEWS[zoom], f = vs / r.width; const k = (v, o) => Math.max(o, Math.min(o + vs, Math.round(o + v * f))); return { x: k(e.clientX - r.left, vx), y: k(e.clientY - r.top, vy) }; };
  c.onpointerdown = (e) => { from = at(e); c.setPointerCapture(e.pointerId); };
  c.onpointermove = (e) => {
    if (!from) return;
    const p = at(e);
    draft = { t: boxType, x: Math.min(from.x, p.x), y: Math.min(from.y, p.y), w: Math.abs(p.x - from.x), h: Math.abs(p.y - from.y) };
    drawSheet();
  };
  c.onpointerup = () => {
    if (!from) return;
    const p = from;
    from = null;
    cur.boxes ||= [];
    if (draft && draft.w >= 5 && draft.h >= 5) cur.boxes.push(draft);
    else if (!draft || (draft.w < 4 && draft.h < 4)) {
      const i = cur.boxes.findLastIndex((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
      if (i >= 0) cur.boxes.splice(i, 1);
    }
    draft = null;
    cur.guess = false;
    if (cur.label === 'none' && cur.boxes.length) cur.label = '';
    cur.sent = false;
    savePhotos();
    drawSheet();
  };
  c.onpointercancel = () => { from = draft = null; drawSheet(); };
  seg('boxtype', (v) => { boxType = v; });
  seg('zoom', (v) => { setZoom(Number(v)); drawSheet(); });
  seg('reason', (v) => { cur.why = v; cur.sent = false; savePhotos(); });
  const close = () => { cur = null; $('sheet').hidden = true; drawPhotos(); };
  $('close').onclick = close;
  $('del').onclick = async () => { const id = cur.id; close(); await deletePhoto(id); drawPhotos(); toast('Deleted'); };
  $('ok').onclick = async () => {                   // next photo, so checking many goes fast
    const was = cur.checked;
    if (isBack()) {
      const next = VIEWS.findIndex((v, i) => !looked.has(i));
      if (!was && next >= 0) { setZoom(next); drawSheet(); return; }
      if (!cur.label) { cur.label = 'none'; cur.by = 'you'; }
    }
    cur.checked = true;
    if (!was) cur.sent = false;
    learnHorizon(cur, photos);
    cur.guess = false;
    if (cur.kind === 'grab') guessApproach(cur, photos);        // your box is better than the guess
    saveSettings();
    await savePhotos();
    const list = shown();                           // the next one of the same group
    if (!was && list.length) openPhoto(list[0]); else close();
  };
  $('suggest').onclick = async () => {
    if (!settings.claudeKey) { toast('Add your Claude API key in Settings', true); return; }
    if (!claudeLeft()) { toast('The Claude limit for today is used up', true); return; }
    const p = cur;
    $('suggest').disabled = true; $('suggest').textContent = 'Claude is looking';
    try {
      await askBoxes(p);
      if (cur === p) drawSheet();
    } catch (e) { toast(`Claude: ${claudeError(e)}`, true); }
    $('suggest').disabled = false; $('suggest').textContent = 'Ask Claude';
  };
}

const packName = () => `toybot_${new Date().toLocaleString('sv').replace(' ', '_').replace(/:/g, '').slice(0, 17)}`;
async function sendToLaptop() {
  if (!settings.laptop || !settings.pin) { toast('Add the laptop address and PIN in Settings', true); return; }
  const list = photos.filter((p) => !p.sent), name = packName(), GROUP = 100;
  const total = { finder: 0, namer: 0 };
  $('send').disabled = true;
  try {
    await flushLog();
    for (let i = 0; i < list.length; i += GROUP) {  // small groups: a big one would not fit in the memory
      $('send').textContent = list.length > GROUP ? `Sending, ${i} of ${list.length} done` : 'Sending';
      const part = list.slice(i, i + GROUP), last = i + GROUP >= list.length;
      const pack = await makePack(part, cats, last ? await newLogs() : {});
      await postPack(pack, name);
      for (const p of part) p.sent = true;
      await savePhotos();
      total.finder += pack.finder; total.namer += pack.namer;
    }
    settings.logSent = today();
    saveSettings();
    toast(`${list.length} photos on the laptop: ${total.finder} for the finder, ${total.namer} for the categories`);
  } catch (e) { toast(`Not all sent: ${e.message || 'the laptop does not answer'}. Is toybot_laptop.py running?`, true); }
  drawPhotos();
}
async function postPack(pack, name) {
    const host = settings.laptop.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const r = await CapacitorHttp.post({
      url: `http://${host.includes(':') ? host : `${host}:8765`}/pack`, connectTimeout: 60000, readTimeout: 60000,
      headers: { 'Content-Type': 'application/json' }, data: { pin: settings.pin, name, zip: bytesToB64(pack.zip) },
    });
    if (r.status !== 200) throw new Error(r.status === 403 ? 'the PIN is wrong' : `the laptop said ${r.status}`);
}
async function shareZip() {
  try {
    const pack = await makePack(photos, cats);
    const path = `${packName()}.zip`;
    const f = await Filesystem.writeFile({ path, directory: Directory.Cache, data: bytesToB64(pack.zip) });
    await Share.share({ title: 'ToyBot photos', files: [f.uri] });
  } catch (e) { if (!/cancel/i.test(e.message || '')) toast(`Could not share: ${e.message}`, true); }
}

// ---------------- settings page ----------------
let wantWifi = false;
async function loadNetworks(again) {
  if (!S) { $('ssids').replaceChildren(new Option('Connect to ToyBot first', '')); return; }
  try {
    if (again) { await robot.get('/scan', { again: 1 }); await sleep(3500); }
    const r = await robot.get('/scan');
    const list = r.json || JSON.parse(new TextDecoder().decode(r.bytes));
    $('ssids').replaceChildren(...list.map((n) => new Option(n, n)), new Option('Another network', ''));
  } catch (e) { $('ssids').replaceChildren(new Option('Another network', '')); }
  $('othernet').hidden = $('ssids').value !== '';
}
function drawSettings() {
  drawArm();
  drawAim();
  const done = S?.wifi === 'ok';
  $('wifinow').textContent = !S ? 'The robot is not connected.' : done ? `The robot is on your home Wi-Fi (${S.ip}, signal ${S.rssi} dBm).`
    : S.wifi === 'joining' ? 'The robot is joining your home Wi-Fi.' : S.wifi === 'failed' ? 'The robot could not join your home Wi-Fi.' : 'The robot is not on your home Wi-Fi yet.';
  $('wifisetup').hidden = done && !wantWifi;
  $('changewifi').hidden = !done || wantWifi;
}
async function joinWifi() {
  const ssid = $('ssids').value || $('ssid').value.trim();
  if (!S) { toast('Join the Wi-Fi "ToyBot" on the iPhone first', true); return; }
  if (!ssid) { toast('Choose a network', true); return; }
  $('join').disabled = true;
  $('joinmsg').textContent = 'The robot is joining. This takes up to 20 seconds.';
  let msg = 'I lost the robot. Is the iPhone still on the Wi-Fi "ToyBot"?';
  try {
    await robot.get('/setup', { ssid, pass: $('wpass').value, key: settings.key });
    const t0 = Date.now();
    await sleep(2500);
    while (Date.now() - t0 < 40000) {
      if (S?.wifi === 'ok' && S.ip) {
        settings.ip = S.ip;
        await saveSettings();
        $('wpass').value = '';
        wantWifi = false;
        msg = `Done. Now put the iPhone back on "${ssid}".`;
        toast(msg);
        break;
      }
      if (S?.wifi === 'failed') { msg = 'It did not work. Check the password, and that this is a 2.4 GHz network.'; break; }
      await sleep(400);
    }
  } catch (e) { msg = e.message; }
  $('joinmsg').textContent = msg;
  $('join').disabled = false;
  drawSettings();
}

function setupSettings() {
  $('model').replaceChildren(...MODELS.map(([v, t]) => new Option(t, v)));
  const bind = (id, key, get = (e) => e.value.trim()) => {
    const e = $(id);
    if (e.type === 'checkbox') e.checked = settings[key]; else e.value = settings[key];
    e.onchange = async () => { settings[key] = get(e); if (!(await saveSettings())) toast('The iPhone could not save this setting', true); drawDrive(); };
  };
  bind('claudeOn', 'claudeOn', (e) => e.checked);
  bind('ckey', 'claudeKey');
  bind('model', 'model', (e) => e.value);
  bind('limit', 'limit', (e) => Math.max(0, parseInt(e.value, 10) || 0));
  bind('driveMax', 'driveMax', (e) => Math.max(0, parseInt(e.value, 10) || 0));
  bind('gripW', 'gripW', (e) => Math.max(5, parseInt(e.value, 10) || 40));
  bind('gripG', 'gripG', (e) => Math.max(5, parseInt(e.value, 10) || 100));
  bind('laptop', 'laptop');
  bind('pin', 'pin');
  $('ssids').onchange = () => { $('othernet').hidden = $('ssids').value !== ''; };
  $('join').onclick = joinWifi;
  $('rescan').onclick = () => { toast('Searching'); loadNetworks(true); };
  $('changewifi').onclick = () => { wantWifi = true; drawSettings(); loadNetworks(); };
  $('ctest').onclick = async () => {
    const p = photos[photos.length - 1];
    if (!settings.claudeKey) { $('cmsg').textContent = 'Type your API key first.'; return; }
    if (!p) { $('cmsg').textContent = 'Take a photo first: press Pick up once.'; return; }
    $('cmsg').textContent = 'Asking about the newest photo';
    try {
      settings.used++;
      saveSettings();
      const t0 = Date.now(), a = await askToy(settings.claudeKey, settings.model, await photoB64(p.id), cats, { w: settings.gripW, g: settings.gripG });
      $('cmsg').textContent = `It works: "${a.what}", ${nice(a.label)}, ${a.conf}% sure, ${((Date.now() - t0) / 1000).toFixed(1)} s.`;
    } catch (e) { $('cmsg').textContent = `Not working: ${claudeError(e)}`; }
  };
  $('range').onclick = async () => {
    const a = parseInt($('near').value, 10), b = parseInt($('far').value, 10);
    if (!(a >= 50 && b > a && b <= 800)) { toast('Use numbers between 50 and 800, the small one first', true); return; }
    if (await send(`range ${a} ${b}`)) toast('Saved on the robot');
  };
  $('aimuse').onclick = async () => {
    const a = aim(photos);
    $('aimuse').disabled = true;
    if (await send(`range ${a.near} ${a.far}`)) {
      for (let i = 0; i < 20; i++) {                // the second command waits until the first is done
        await sleep(300);
        try { await robot.cmd(`pickx ${a.x}`); toast('Saved on the robot'); break; } catch (e) { if (e.status !== 409) { toast(e.message, true); break; } }
      }
      await sleep(600);
      if (S) fillRobot();
    }
  };
  $('creepset').onclick = async () => {
    const mm = parseInt($('creep').value, 10);
    if (!(mm >= 0 && mm <= 400)) { toast('Use a number between 0 and 400', true); return; }
    if (await send(`creepin ${mm}`)) toast('Saved on the robot');
  };
  $('drange').onclick = async () => {
    const a = parseInt($('dnear').value, 10), b = parseInt($('dfar').value, 10);
    if (!(a >= 50 && b > a && b <= 400)) { toast('Use numbers between 50 and 400, the small one first', true); return; }
    if (await send(`droprange ${a} ${b}`)) toast('Saved on the robot');
  };
  $('dfwdset').onclick = async () => {
    const mm = parseInt($('dfwd').value, 10);
    if (!(mm >= 0 && mm <= 200)) { toast('Use a number between 0 and 200', true); return; }
    if (await send(`dropfwd ${mm}`)) toast('Saved on the robot');
  };
  const tilt = async (by) => { if (S && !busy()) await send(`picktilt ${Math.max(-350, Math.min(300, S.tilt + by))}`); };
  $('tiltmore').onclick = () => tilt(-50);
  $('tiltless').onclick = () => tilt(50);
  $('armdown').onclick = async () => { if (await send('pose ready')) toast('The arm goes down like in a pick-up'); };
  $('armup').onclick = async () => { if (await send('release')) toast('Arm up'); };
  $('floorcal').onclick = async () => { if (await send('floorcal')) toast('The robot is learning the floor. See the log below.'); };
  $('spin').onclick = async () => { if (await send('photos 12')) { toast('The robot turns once and takes 12 photos'); show('drive'); } };
  $('cmdform').onsubmit = async (e) => { e.preventDefault(); const c = $('cmdline').value.trim(); if (c && await send(c)) $('cmdline').value = ''; };
}

// ---------------- pages ----------------
function show(p) {
  page = p;
  releaseStick();
  for (const id of ['drive', 'photos', 'settings']) $(id).hidden = id !== p;
  for (const b of document.querySelectorAll('nav button')) b.classList.toggle('on', b.dataset.p === p);
  if (p === 'photos') drawPhotos();
  if (p === 'settings') {
    drawSettings();
    if (S) fillRobot();
    if (!$('wifisetup').hidden) loadNetworks();
    drawLog(true);
  }
}
function fillRobot() { $('near').value = S.near; $('far').value = S.far; $('creep').value = S.creep ?? ''; $('dnear').value = S.dnear ?? ''; $('dfar').value = S.dfar ?? ''; $('dfwd').value = S.dfwd ?? ''; }

// The arm card shows what the robot has saved. An older XIAO sketch doesn't send these values.
const ARM_TEXT = ['The arm has no power while you drive. It can sink slowly.', 'The arm has no power, but the robot lifts it again when it feels that it has sunk.', 'The arm is held up all the time. This uses more battery.'];
function drawAim() {
  if (page !== 'settings') return;
  const a = aim(photos), full = a.x !== null && a.near !== null;
  $('aimtext').textContent = !a.good ? 'Nothing yet. Every toy you drop in a box counts as a good pick-up.'
    : `${a.good} good, ${a.missed} missed.${full ? ` In the good ones the toy was at x ${a.x} in the picture (the robot aims at ${S?.line ?? '?'}), with the ToF from ${a.near} to ${a.far} mm.` : ''}${a.good < AIM_NEED ? ` The robot can use this after ${AIM_NEED - a.good} more.` : ''}`;
  $('aimuse').hidden = !full || a.good < AIM_NEED;
  $('aimuse').disabled = !S || busy();
}
function drawArm() {
  if (page !== 'settings') return;
  const known = S?.arm !== undefined, stuck = !known || busy() || S.hold;
  $('armold').hidden = !S || known;
  for (const id of ['tiltmore', 'tiltless', 'armdown', 'armup', 'creepset']) $(id).disabled = stuck;
  for (const b of $('armmode').children) b.disabled = !known || busy();
  if (!known) return;
  setSeg('armmode', String(S.arm));
  $('armtext').textContent = ARM_TEXT[S.arm];
  $('tiltnow').textContent = S.tilt === 0 ? 'Now: the saved pose' : `Now: about ${Math.round(Math.abs(S.tilt) / 10)}° ${S.tilt < 0 ? 'more' : 'less'} than the saved pose`;
}
function drawLog(jump) {
  if (page !== 'settings') return;
  const el = $('log'), end = jump || el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  el.textContent = logText.slice(-6000);
  if (end) el.scrollTop = el.scrollHeight;
}

function onState(st, before, restarted) {
  const first = !S;
  S = st;
  if (st.cats?.length && st.cats.join() !== cats.join()) { cats = st.cats; drawCats(); }
  if (first && st.wifi === 'ok' && st.ip && st.ip !== settings.ip) { settings.ip = st.ip; saveSettings(); }
  if (restarted) toast(`The robot restarted (${st.reset})`, true);
  if (first && page === 'settings') { fillRobot(); if (!$('wifisetup').hidden) loadNetworks(); }
  if (first && (st.job === 'tidy' || st.job === 'autostart')) { mode = 'auto'; setSeg('mode', 'auto'); }
  if (before?.job && !st.job && before.job === 'grab' && !st.hold) toast(/not in range/.test(lastDoing()) ? 'Not in range any more' : 'Not picked up', true);
  if (before?.job === 'grab' && !st.job && st.fwd !== undefined) {
    const p = photos.find((q) => q.id === settings.carry);
    if (p) { p.pick = { fwd: st.fwd, grip: st.grip, strain: st.strain, ok: st.hold ? null : undefined }; savePhotos(); }
  }
  if (st.job && asking) asking = false;
  if ((st.ml || st.mr || stoppedAt) && Date.now() - logAt > 180) { logAt = Date.now(); logLine(); }
  if (Date.now() - logFlushed > 10000) flushLog();
  if (dropping && !st.job && !st.hold) dropDone();
  else if (dropping && before?.job && !st.job) { dropping = null; toast('The robot did not let go. Try again.', true); }
  robot.claude = Boolean(settings.claudeKey && settings.claudeOn && claudeLeft());
  fetchShot(st);
  answerRobot(st);
  if (page === 'drive') drawDrive(); else { $('dot').className = 'on'; $('conn').textContent = 'Connected'; }
  if (page === 'settings') drawSettings();
}

function drawCats() {
  $('cats').replaceChildren(...cats.map((c) => {
    const b = document.createElement('button');
    b.dataset.v = c;
    b.append(nice(c), document.createElement('small'));
    b.onclick = () => drop(c);
    return b;
  }));
}

async function start() {
  await loadSettings();
  await loadPhotos();
  if (globalThis.TOYBOT_TEST) settings.test = globalThis.TOYBOT_TEST; else settings.test = '';
  robot = new Robot(settings);
  drawCats();
  setupStick();
  setupSheet();
  setupSettings();
  setSeg('speed', settings.speed);
  seg('speed', (v) => { settings.speed = Number(v); saveSettings(); });
  seg('armmode', (v) => { send(`drivearm ${v}`); });
  seg('filter', (v) => { asker = false; filter = v; drawPhotos(); });
  seg('kind', (v) => { kind = v; drawPhotos(); });
  seg('mode', (v) => { if (v === 'manual' && mode === 'auto' && S) stop(); mode = v; releaseStick(); drawDrive(); drawFeed(); });
  for (const b of document.querySelectorAll('.stop')) b.onclick = stop;
  $('pick').onclick = () => pick(false);
  $('force').onclick = () => pick(true);
  $('missed').onclick = () => drop('');
  $('leave').onclick = () => { asking = true; drawDrive(); };
  for (const b of $('why').querySelectorAll('button')) b.onclick = () => { if (b.dataset.v) leaveIt(b.dataset.v); else { asking = false; drawDrive(); } };
  $('askall').onclick = askAll;
  $('tidy').onclick = async () => { if (S?.hold) { toast('The robot still holds a toy: drop it in Manual first', true); return; } buzz(); if (await send('tidy')) toast('Started'); };
  $('send').onclick = sendToLaptop;
  $('share').onclick = shareZip;
  for (const b of document.querySelectorAll('nav button')) b.onclick = () => show(b.dataset.p);

  robot.onState = onState;
  robot.onLost = () => { if (S || robot.wrongKey) { S = null; } releaseStick(); robot.drive = null; drawDrive(); if (page === 'settings') drawSettings(); };
  robot.onLog = (t) => { logText = (logText + t).slice(-40000); drawFeed(); drawLog(); };
  document.addEventListener('visibilitychange', () => {
    robot.paused = document.hidden;                 // the wheels stop by themselves 0.7 s later
    if (document.hidden) { releaseStick(); robot.drive = null; flushLog(); }
  });
  KeepAwake.keepAwake().catch(() => {});
  drawDrive();
  drawPhotos();
  robot.run();
  robot.runCamera(() => page === 'drive', (bytes) => {
    const u = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    const old = $('view').src;
    $('view').onload = () => { if (old.startsWith('blob:')) URL.revokeObjectURL(old); };
    $('view').src = u;
    picAt = Date.now();
    rememberWay(bytes);
    keepPicture(bytes).catch((e) => console.error('photo', e));
  });
  setInterval(() => { if (page === 'drive') drawDrive(); }, 1000);
}
start();
