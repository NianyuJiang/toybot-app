// robot.js -- talks to the XIAO on the robot (see XiaoToyBot/ToyNet.h for the other side).
import { CapacitorHttp } from '@capacitor/core';

export const ROBOT_WIFI = '192.168.4.1';            // the robot's own Wi-Fi "ToyBot"

export function b64ToBytes(b64) {
  const s = atob(b64 || '');
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// An error message comes as base64 on the iPhone and as plain text in a browser.
function asText(d) { try { return new TextDecoder().decode(b64ToBytes(d)); } catch (e) { return d; } }

export class Robot {
  constructor(settings) {
    this.set = settings;                            // { key, ip, test }
    this.host = null;                               // the address that answered last
    this.state = null;                              // last status, null = not connected
    this.logPos = 0;
    this.fails = 0;
    this.count = 0;
    this.drive = null;                              // { l, r } while the joystick is held
    this.claude = false;                            // can the app ask Claude now?
    this.onState = () => {};
    this.onLog = () => {};
    this.onLost = () => {};
    this.paused = false;
  }

  hosts() {
    if (this.set.test) return [this.set.test];
    return [...new Set([this.host, this.set.ip, 'toybot.local', ROBOT_WIFI].filter(Boolean))];
  }

  // Everything comes back as bytes: a log line with a broken character must not break the app.
  async request(host, path, params = {}, ms = 2500) {
    const q = new URLSearchParams({ ...params, k: this.set.key || '', t: ++this.count });   // t: never a cached answer
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer')), ms + 300); });
    try {
      const r = await Promise.race([
        CapacitorHttp.get({ url: `http://${host}${path}?${q}`, responseType: 'arraybuffer', connectTimeout: ms, readTimeout: ms }),
        late]);
      const isJson = typeof r.data !== 'string';    // the native side has already parsed JSON answers
      const ok = r.status < 400;
      return {
        status: r.status, headers: r.headers || {}, json: isJson ? r.data : null, bytes: isJson || !ok ? null : b64ToBytes(r.data),
        text: ok || isJson ? '' : asText(r.data),
      };
    } finally { clearTimeout(timer); }
  }

  async get(path, params, ms) {
    if (!this.host) throw new Error('The robot is not connected');
    const r = await this.request(this.host, path, params, ms);
    if (r.status >= 400) {
      const e = new Error(r.status === 403 ? 'The robot does not know this phone: do the Wi-Fi setup again' : r.text || `error ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return r;
  }

  cmd(c) { return this.get('/cmd', { c }); }

  // STOP goes to the robot again and again until it says "ok".
  async stop() {
    this.drive = null;
    for (let i = 0; i < 6; i++) {
      try { await this.get('/stop', {}, 900); return true; } catch (e) { if (!this.host) break; }
    }
    return false;
  }

  async poll(host) {
    const p = { from: this.logPos, phone: 1, claude: this.claude ? 1 : 0 };
    if (this.drive) { p.l = this.drive.l; p.r = this.drive.r; }
    const r = await this.request(host, '/state', p, this.state ? 1500 : 2500);
    if (r.status === 403) { const e = new Error('key'); e.status = 403; throw e; }
    if (r.status !== 200 || !r.bytes) throw new Error('not the robot');
    const text = new TextDecoder().decode(r.bytes);
    const a = text.indexOf('\n'), b = text.indexOf('\n', a + 1);
    const st = JSON.parse(text.slice(0, a));
    const pos = parseInt(text.slice(a + 1, b), 10) || 0;
    const restarted = this.state && st.boot !== this.state.boot;
    this.host = host;
    this.logPos = pos;
    this.fails = 0;
    this.wrongKey = false;
    const before = this.state;
    this.state = st;
    const log = text.slice(b + 1);
    if (log) this.onLog(log);
    this.onState(st, before, restarted);
  }

  async run() {
    for (;;) {
      if (this.paused) { await sleep(300); continue; }
      const t0 = Date.now();
      if (this.state) {
        try { await this.poll(this.host); }
        catch (e) { if (++this.fails >= 4 || e.status === 403) { this.state = null; this.logPos = 0; this.onLost(); } }
      } else {
        // Try all addresses at the same time; the first one that answers wins.
        const hosts = this.hosts();
        this.wrongKey = false;
        const found = await Promise.any(hosts.map(async (h) => {
          const r = await this.request(h, '/state', { from: 0 }, 2500);
          if (r.status === 403) this.wrongKey = true;
          if (r.status !== 200 || !r.bytes || r.bytes[0] !== 0x7b) throw new Error('no');
          return h;
        })).catch(() => null);
        if (found) { try { await this.poll(found); } catch (e) { /* next round */ } }
        else { this.host = null; this.onLost(); await sleep(800); }
      }
      const every = this.drive ? 110 : 220;
      await sleep(Math.max(20, every - (Date.now() - t0)));
    }
  }

  // The camera: ask for the next picture as soon as the last one is here.
  async runCamera(wanted, onPicture) {
    let no = 0;
    for (;;) {
      if (!this.state || this.paused || !wanted()) { await sleep(250); continue; }
      try {
        const r = await this.request(this.host, '/cam.jpg', { after: no }, 2000);
        if (r.status === 200 && r.bytes && r.bytes.length > 100) {
          no = parseInt(r.headers['x-no'] ?? r.headers['X-No'] ?? '0', 10) || no + 1;
          onPicture(r.bytes);
          await sleep(20);
        } else await sleep(90);
      } catch (e) { await sleep(400); }
    }
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
