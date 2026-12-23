// store.js -- photos and settings on the iPhone.
//   Files app > On My iPhone > ToyBot:   photos/<id>.jpg  and  photos.json (labels, boxes, ...)
//   logs/<day>.csv: the driving log
//   Keychain: settings, with the robot's key and the Claude key.
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';

const dir = Directory.Documents;
export const settings = {
  key: '', ip: '', claudeKey: '', claudeOn: true, model: 'claude-opus-5-6', limit: 100, used: 0, usedDay: '',
  speed: 100, laptop: '', pin: '', lastBoot: 0, lastShot: 0, carry: null, test: '',
  driveMax: 60, drv: 0, drvDay: '', gripW: 40, gripG: 100, horizons: [], logSent: '',
};
let saveFails = false;

export async function loadSettings() {
  try { Object.assign(settings, (await SecureStorage.get('settings')) || {}); } catch (e) { saveFails = true; }
  if (!settings.key) {
    settings.key = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await saveSettings();
  }
}
export async function saveSettings() {
  try { await SecureStorage.set('settings', { ...settings }); saveFails = false; } catch (e) { saveFails = true; }
  return !saveFails;
}

export const today = () => new Date().toLocaleDateString('sv');       // 2026-12-22
export function claudeLeft() {
  if (settings.usedDay !== today()) { settings.usedDay = today(); settings.used = 0; }
  return Math.max(0, settings.limit - settings.used);
}

export function driveLeft() {                       // photos while driving, still allowed today
  if (settings.drvDay !== today()) { settings.drvDay = today(); settings.drv = 0; }
  return Math.max(0, settings.driveMax - settings.drv);
}

// ---- driving log ----
export async function appendLog(text) {
  const path = `logs/${today()}.csv`;
  try { await Filesystem.appendFile({ path, directory: dir, data: text, encoding: Encoding.UTF8 }); }
  catch (e) {
    try { await Filesystem.mkdir({ path: 'logs', directory: dir, recursive: true }); } catch (e2) { /* exists */ }
    try { await Filesystem.appendFile({ path, directory: dir, data: text, encoding: Encoding.UTF8 }); } catch (e2) { console.error('log', e2); }
  }
}
// The logs from the last day that was sent on: { '2026-12-23.csv': text }
export async function newLogs() {
  const out = {};
  try {
    const { files } = await Filesystem.readdir({ path: 'logs', directory: dir });
    for (const f of files) {
      const name = f.name || f;
      if (name.slice(0, 10) >= settings.logSent) out[name] = (await Filesystem.readFile({ path: `logs/${name}`, directory: dir, encoding: Encoding.UTF8 })).data;
    }
  } catch (e) { /* no log yet */ }
  return out;
}

// ---- photos ----
export let photos = [];                             // newest last
let writing = Promise.resolve();

export async function loadPhotos() {
  try { await Filesystem.mkdir({ path: 'photos', directory: dir, recursive: true }); } catch (e) { /* exists */ }
  for (const name of ['photos.json', 'photos.old.json']) {
    try {
      const r = await Filesystem.readFile({ path: name, directory: dir, encoding: Encoding.UTF8 });
      photos = JSON.parse(r.data);
      return;
    } catch (e) { /* first start, or a half-written file: use the older one */ }
  }
}

// One write at a time, and always one good copy on the disk.
export function savePhotos() {
  writing = writing.then(async () => {
    const data = JSON.stringify(photos);
    for (const path of ['photos.json', 'photos.old.json'])
      await Filesystem.writeFile({ path, directory: dir, data, encoding: Encoding.UTF8 });
  }).catch((e) => console.error('saving photos.json failed', e));
  return writing;
}

export async function addPhoto(jpegB64, info) {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  let id = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  while (photos.some((q) => q.id === id)) id += 'b';
  await Filesystem.writeFile({ path: `photos/${id}.jpg`, directory: dir, data: jpegB64 });
  const ph = { id, t: d.getTime(), label: '', by: '', boxes: null, checked: false, sent: false, note: '', ...info };
  photos.push(ph);
  await savePhotos();
  return ph;
}

export async function photoB64(id) {
  const r = await Filesystem.readFile({ path: `photos/${id}.jpg`, directory: dir });
  return r.data;
}

export async function deletePhoto(id) {
  const i = photos.findIndex((q) => q.id === id);
  if (i < 0) return;
  photos.splice(i, 1);
  await savePhotos();
  try { await Filesystem.deleteFile({ path: `photos/${id}.jpg`, directory: dir }); } catch (e) { /* already gone */ }
}
