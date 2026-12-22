// main.js -- the screens of the ToyBot app.
import { CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { Robot, sleep } from './robot.js';
import { settings, loadSettings, saveSettings, claudeLeft, loadPhotos, savePhotos, addPhoto, photoB64, deletePhoto, photos } from './store.js';
import { MODELS, askToy, suggest } from './claude.js';
import { makePack, bytesToB64 } from './pack.js';

const $ = (id) => document.getElementById(id);
const nice = (c) => (c === 'none' ? 'No toy' : c ? c[0].toUpperCase() + c.slice(1).replaceAll('_', ' ') : 'No label');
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
  $('sees').textContent = !S ? '' : S.sign ? `${nice(S.sign)} box` : S.toy ? `toy ${S.conf}%` : '';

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
  if (holding) {
    $('dropmsg').textContent = S.grip === 0 ? 'I don\'t feel a toy. If you see one, drive to its box and drop it in:' : 'Drive to a box, then drop the toy in:';
    for (const b of $('cats').children) {
      const here = b.dataset.v === S.sign;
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
let dropping = null;                                // { id, label } while the robot lets go
async function pick(force) {
  if (!S || busy()) return;
  const [cls, , sub] = pickState();
  if (cls !== 'ok' && !force) { toast(sub, true); return; }
  buzz();
  releaseStick();
  settings.carry = null;
  if (await send(force ? 'grab force' : 'grab')) toast('Photo first, then the arm');
}
async function drop(label) {
  buzz();
  releaseStick();
  if (await send(label ? `dropin ${label}` : 'release')) dropping = { id: settings.carry, label };
}
async function dropDone() {
  const { id, label } = dropping;
  dropping = null;
  settings.carry = null;
  saveSettings();
  const p = photos.find((q) => q.id === id);
  if (!p) { if (label) toast('Dropped. There was no photo of this one.'); return; }
  if (label) { p.label = label; p.by = 'drop'; p.checked = true; p.sent = false; toast(`Saved: this photo is "${nice(label)}"`); }
  else { p.note = 'missed or let go'; }
  await savePhotos();
  drawPhotos();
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
    const p = await addPhoto(b64, { kind: st.kind, x: st.sx, tof: st.stof, label: cats.includes(st.label) ? st.label : '', by: st.label ? 'robot' : '' });
    settings.lastShot = st.shot;
    if (st.kind === 'grab') settings.carry = p.id;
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
    a = await askToy(settings.claudeKey, settings.model, b64, cats);
  } catch (e) {
    toast(`Claude: ${claudeError(e)}`, true);
    a = { label: 'unknown', conf: 0, what: '' };    // the robot goes on with its own model at once
  }
  for (let i = 0; i < 3; i++) {
    try { await robot.get('/answer', { q: no, label: a.label, conf: a.conf }); break; } catch (e) { if (e.status) break; }
  }
  if (a.label !== 'unknown') { p.label = a.label; p.by = 'claude'; p.note = `Claude: ${a.what} (${a.conf}%)`; await savePhotos(); drawPhotos(); }
  saveSettings();
}
function claudeError(e) {
  if (e.status === 401) return 'the API key is wrong';
  if (e.status === 429) return 'too many requests, or the credit is used up';
  return String(e.message || e).slice(0, 140);
}

// ---------------- photos page ----------------
let filter = 'new';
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
  const list = photos.filter((p) => p.checked === (filter === 'done')).reverse();
  $('grid').replaceChildren(...list.map((p) => {
    const b = document.createElement('button'), i = document.createElement('img'), s = document.createElement('span');
    i.dataset.id = p.id; i.alt = '';
    s.textContent = nice(p.label) + (p.boxes?.length ? ' ▢' : '');
    b.append(i, s);
    b.onclick = () => openPhoto(p);
    lazy.observe(i);
    return b;
  }));
  $('empty').hidden = list.length > 0;
  $('empty').textContent = filter === 'new' ? 'Nothing to check. Photos come from the Pick up button and from auto mode.' : 'No checked photos yet.';
  const n = (c) => photos.filter((p) => p.checked && p.label === c).length;
  $('counts').textContent = `Ready for training: ${[...cats, 'none'].map((c) => `${nice(c)} ${n(c)}`).join(', ')}. With boxes: ${photos.filter((p) => p.checked && p.boxes?.length).length}.`;
  const unsent = photos.filter((p) => !p.sent).length;
  $('send').textContent = unsent ? `Send ${unsent} to laptop` : 'All on the laptop';
  $('send').disabled = !unsent;
  $('share').disabled = !photos.length;
}

let cur = null, curImg = null, boxType = 'toy', draft = null;
async function openPhoto(p) {
  cur = p; curImg = null; draft = null;
  $('sheet').hidden = false;
  $('sheet').scrollTop = 0;
  $('when').textContent = new Date(p.t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  drawSheet();
  const img = new Image();
  img.src = await photoUrl(p.id).catch(() => '');
  await img.decode().catch(() => {});
  if (cur === p) { curImg = img; drawSheet(); }
}
function drawSheet() {
  $('note').textContent = cur.note || (cur.by === 'drop' ? 'Labelled by the box you dropped it in' : cur.kind === 'collect' ? 'Training photo' : '');
  $('labels').replaceChildren(...[...cats, 'none'].map((c) => {
    const b = document.createElement('button');
    b.textContent = nice(c);
    b.className = cur.label === c ? 'on' : '';
    b.onclick = () => { cur.label = c; cur.by = 'you'; cur.sent = false; if (c === 'none') cur.boxes = []; savePhotos(); drawSheet(); };
    return b;
  }));
  $('ok').disabled = !cur.label;
  $('ok').textContent = cur.label ? 'Looks right' : 'Choose what it is first';
  $('ok').className = cur.label ? 'big ok' : 'big';
  const g = $('edit').getContext('2d');
  g.fillStyle = '#101614'; g.fillRect(0, 0, 240, 240);
  if (curImg?.naturalWidth) g.drawImage(curImg, 0, 0, 240, 240);
  g.lineWidth = 2;
  for (const b of [...(cur.boxes || []), ...(draft ? [draft] : [])]) {
    g.strokeStyle = b.t === 'box' ? '#4aa3ff' : '#35e07f';
    g.strokeRect(b.x, b.y, b.w, b.h);
  }
}
function setupSheet() {
  const c = $('edit');
  let from = null;
  const at = (e) => { const r = c.getBoundingClientRect(), f = 240 / r.width; const k = (v) => Math.max(0, Math.min(240, Math.round(v * f))); return { x: k(e.clientX - r.left), y: k(e.clientY - r.top) }; };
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
    if (draft && draft.w >= 8 && draft.h >= 8) cur.boxes.push(draft);
    else if (!draft || (draft.w < 5 && draft.h < 5)) {
      const i = cur.boxes.findLastIndex((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
      if (i >= 0) cur.boxes.splice(i, 1);
    }
    draft = null;
    cur.sent = false;
    savePhotos();
    drawSheet();
  };
  c.onpointercancel = () => { from = draft = null; drawSheet(); };
  seg('boxtype', (v) => { boxType = v; });
  const close = () => { cur = null; $('sheet').hidden = true; drawPhotos(); };
  $('close').onclick = close;
  $('del').onclick = async () => { const id = cur.id; close(); await deletePhoto(id); drawPhotos(); toast('Deleted'); };
  $('ok').onclick = async () => {                   // next photo, so checking many goes fast
    const was = cur.checked;
    cur.checked = true;
    if (!was) cur.sent = false;
    const list = photos.filter((p) => !p.checked);
    await savePhotos();
    if (!was && list.length) openPhoto(list[list.length - 1]); else close();
  };
  $('suggest').onclick = async () => {
    if (!settings.claudeKey) { toast('Add your Claude API key in Settings', true); return; }
    if (!claudeLeft()) { toast('The Claude limit for today is used up', true); return; }
    const p = cur;
    $('suggest').disabled = true; $('suggest').textContent = 'Claude is looking';
    try {
      settings.used++;
      saveSettings();
      const toys = await suggest(settings.claudeKey, settings.model, await photoB64(p.id), cats);
      p.boxes = [...(p.boxes || []).filter((b) => b.t === 'box'), ...toys.map((t) => t.box)];
      const main = toys.slice().sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];
      if (p.by !== 'drop' && p.by !== 'you') { p.label = main ? main.cat : 'none'; p.by = 'claude'; }
      p.sent = false;
      await savePhotos();
      if (cur === p) drawSheet();
    } catch (e) { toast(`Claude: ${claudeError(e)}`, true); }
    $('suggest').disabled = false; $('suggest').textContent = 'Ask Claude';
  };
}

const packName = () => `toybot_${new Date().toLocaleString('sv').replace(' ', '_').replace(/:/g, '').slice(0, 15)}`;
async function sendToLaptop() {
  if (!settings.laptop || !settings.pin) { toast('Add the laptop address and PIN in Settings', true); return; }
  const list = photos.filter((p) => !p.sent);
  $('send').disabled = true; $('send').textContent = 'Sending';
  try {
    const pack = await makePack(list, cats);
    const host = settings.laptop.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const r = await CapacitorHttp.post({
      url: `http://${host.includes(':') ? host : `${host}:8765`}/pack`, connectTimeout: 60000, readTimeout: 60000,
      headers: { 'Content-Type': 'application/json' }, data: { pin: settings.pin, name: packName(), zip: bytesToB64(pack.zip) },
    });
    if (r.status !== 200) throw new Error(r.status === 403 ? 'the PIN is wrong' : `the laptop said ${r.status}`);
    for (const p of list) p.sent = true;
    await savePhotos();
    toast(`${list.length} photos on the laptop: ${pack.finder} for the finder, ${pack.namer} for the categories`);
  } catch (e) { toast(`Not sent: ${e.message || 'the laptop does not answer'}. Is toybot_laptop.py running?`, true); }
  drawPhotos();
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
      const t0 = Date.now(), a = await askToy(settings.claudeKey, settings.model, await photoB64(p.id), cats);
      $('cmsg').textContent = `It works: "${a.what}", ${nice(a.label)}, ${a.conf}% sure, ${((Date.now() - t0) / 1000).toFixed(1)} s.`;
    } catch (e) { $('cmsg').textContent = `Not working: ${claudeError(e)}`; }
  };
  $('range').onclick = async () => {
    const a = parseInt($('near').value, 10), b = parseInt($('far').value, 10);
    if (!(a >= 50 && b > a && b <= 800)) { toast('Use numbers between 50 and 800, the small one first', true); return; }
    if (await send(`range ${a} ${b}`)) toast('Saved on the robot');
  };
  $('creepset').onclick = async () => {
    const mm = parseInt($('creep').value, 10);
    if (!(mm >= 0 && mm <= 400)) { toast('Use a number between 0 and 400', true); return; }
    if (await send(`creepin ${mm}`)) toast('Saved on the robot');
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
function fillRobot() { $('near').value = S.near; $('far').value = S.far; $('creep').value = S.creep ?? ''; }

// The arm card shows what the robot has saved. An older XIAO sketch doesn't send these values.
const ARM_TEXT = ['The arm has no power while you drive. It can sink slowly.', 'The arm has no power, but the robot lifts it again when it feels that it has sunk.', 'The arm is held up all the time. This uses more battery.'];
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
  seg('filter', (v) => { filter = v; drawPhotos(); });
  seg('mode', (v) => { if (v === 'manual' && mode === 'auto' && S) stop(); mode = v; releaseStick(); drawDrive(); drawFeed(); });
  for (const b of document.querySelectorAll('.stop')) b.onclick = stop;
  $('pick').onclick = () => pick(false);
  $('force').onclick = () => pick(true);
  $('missed').onclick = () => drop('');
  $('tidy').onclick = async () => { if (S?.hold) { toast('The robot still holds a toy: drop it in Manual first', true); return; } buzz(); if (await send('tidy')) toast('Started'); };
  $('send').onclick = sendToLaptop;
  $('share').onclick = shareZip;
  for (const b of document.querySelectorAll('nav button')) b.onclick = () => show(b.dataset.p);

  robot.onState = onState;
  robot.onLost = () => { if (S || robot.wrongKey) { S = null; } releaseStick(); robot.drive = null; drawDrive(); if (page === 'settings') drawSettings(); };
  robot.onLog = (t) => { logText = (logText + t).slice(-40000); drawFeed(); drawLog(); };
  document.addEventListener('visibilitychange', () => {
    robot.paused = document.hidden;                 // the wheels stop by themselves 0.7 s later
    if (document.hidden) { releaseStick(); robot.drive = null; }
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
  });
  setInterval(() => { if (page === 'drive') drawDrive(); }, 1000);
}
start();
