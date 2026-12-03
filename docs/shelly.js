/* Unica Smart Office – Shelly driver (local network, no cloud). Gen 2 / 3 / 4 use the RPC API, Gen 1 the legacy relay API.

   Two control modes per device (Settings -> device connections -> "סוג שליטה"):

   relay   (default) the relay output IS the state. Set via Switch.Set, read via Switch.GetStatus.
   impulse an IMPULSE (step) RELAY in the panel toggles on every short pulse on its coil, e.g. Shelly 2PM Gen4:
             - O1 (switch:0) drives the coil and is pulsed only: Switch.Set?id=0&on=true&toggle_after=0.5  (never left on)
             - the real light state comes from a feedback input (default input:1 -> Input.GetStatus?id=1 -> state)
             - turnOn() / turnOff() are LOGICAL: they read the feedback first and pulse only if the state differs,
               then verify after ~1 s (one retry, then the error "הממסר לא הגיב"). toggle() always pulses.
             - commands are locked while a pulse is in progress (no double pulses).
             - live updates through WebSocket  ws://IP/rpc  (NotifyStatus of the feedback input); polling is the fallback.
   The device is the source of truth: the app always converges to what it reports. Digest authentication (SHA-256) is supported.
   Options per device: invert, user / pass, stateInput, pulse. */
(function () {
  'use strict';
  const { home, Widgets, toast, Devices } = window.unica;
  const TIMEOUT = 4500, SEND_TRIES = 3, VERIFY_MAX = 4000, LOCK_MS = 1500;
  const POLL_FAST = 2000, POLL_SLOW = 4000;
  let pollMs = POLL_FAST, timer = 0;
  const st = {};                                       // entity id -> runtime status
  const ensure = (id) => st[id] || (st[id] = { online: null, lastOk: 0, lock: 0, lastState: null, lastError: '', lastPoll: 0, busy: false, ws: false, mode: 'relay' });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------- short event log (shown on the settings page) ---------- */
  const LOG = [];
  let lastLogMsg = '';
  function log(msg) {
    if (msg === lastLogMsg && LOG.length) { LOG[0].n = (LOG[0].n || 1) + 1; LOG[0].t = Date.now(); }
    else { LOG.unshift({ t: Date.now(), msg, n: 1 }); if (LOG.length > 40) LOG.length = 40; }
    lastLogMsg = msg;
    document.dispatchEvent(new CustomEvent('unica:shelly'));
  }

  /* ---------- config helpers ---------- */
  const entityOf = (path) => { const m = /^(power\.(?:lights|climate)|lights\.[^.]+)\.on$/.exec(path); return m ? m[1] : null; };
  const pathOf = (id) => id + '.on';
  const cfgOf = (id) => { const c = Devices.get(id); return c && c.driver === 'shelly' && c.host ? c : null; };
  const hostOf = (c) => String(c.host).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const nameOf = (id) => home.get(`${id}.name`) || id;
  const isGen1 = (c) => String(c.gen) === '1';
  const isImpulse = (c) => c.mode === 'impulse' && !isGen1(c);
  const ch = (c) => +c.channel || 0;
  const fbInput = (c) => (c.stateInput != null && c.stateInput !== '' ? +c.stateInput : 1);
  const pulseSec = (c) => Math.min(3, Math.max(0.2, +c.pulse || 0.5));
  const errText = (e) => (e && (e.message || e.name)) || 'error';
  const toApp = (c, v) => (c.invert ? !v : !!v);       // device value -> app value (feed / light on)
  const toDev = (c, v) => (c.invert ? !v : !!v);

  /* ---------- HTTP with optional digest authentication (RFC 7616, SHA-256) ---------- */
  const authState = {};                                // host -> { realm, nonce, nc }
  const rnd = () => Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  function parseChallenge(h) {
    if (!h || !/digest/i.test(h)) return null;
    const o = {}; h.replace(/(\w+)=("([^"]*)"|[^,\s]+)/g, (m, k, v, q) => { o[k.toLowerCase()] = q !== undefined ? q : v; return m; });
    return o.nonce ? o : null;
  }
  function digestHeader(c, host, path) {
    const a = authState[host], sha = window.unica.sha256;
    if (!a || !c.user || !sha) return null;
    a.nc = (a.nc || 0) + 1;
    const nc = a.nc.toString(16).padStart(8, '0'), cn = rnd();
    const ha1 = sha(`${c.user}:${a.realm}:${c.pass || ''}`), ha2 = sha(`GET:${path}`);
    const resp = sha(`${ha1}:${a.nonce}:${nc}:${cn}:auth:${ha2}`);
    return `Digest username="${c.user}", realm="${a.realm}", nonce="${a.nonce}", uri="${path}", cnonce="${cn}", nc=${nc}, qop=auth, response="${resp}", algorithm=SHA-256`;
  }
  async function fetchOnce(url, headers) {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), TIMEOUT);
    try { return await fetch(url, { signal: ctrl.signal, headers }); } finally { clearTimeout(t); }
  }
  async function getJson(c, path) {
    const host = hostOf(c), url = 'http://' + host + path;
    const h0 = digestHeader(c, host, path);
    let r = await fetchOnce(url, h0 ? { Authorization: h0 } : undefined);
    if (r.status === 401) {
      const ch0 = parseChallenge(r.headers.get('www-authenticate'));
      if (!ch0 || !c.user) throw new Error('auth');
      authState[host] = { realm: ch0.realm, nonce: ch0.nonce, nc: 0 };
      r = await fetchOnce(url, { Authorization: digestHeader(c, host, path) });
      if (r.status === 401) throw new Error('auth');
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  const rpc = (c, method, params) => {
    const q = params ? '?' + Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') : '';
    return getJson(c, `/rpc/${method}${q}`);
  };
  async function withRetry(fn, tries) {
    let err;
    for (let i = 0; i < tries; i++) {
      try { return await fn(); } catch (e) { err = e; if (e && e.message === 'auth') break; if (i < tries - 1) await sleep(500 * (i + 1)); }
    }
    throw err;
  }

  /* ---------- low level device access ---------- */
  async function readState(c) {                        // the light / feed state as the app understands it
    if (isGen1(c)) return toApp(c, !!(await getJson(c, `/relay/${ch(c)}`)).ison);
    if (isImpulse(c)) return toApp(c, !!(await rpc(c, 'Input.GetStatus', { id: fbInput(c) })).state);
    return toApp(c, !!(await rpc(c, 'Switch.GetStatus', { id: ch(c) })).output);
  }
  const sendRelay = (c, on) => (isGen1(c) ? getJson(c, `/relay/${ch(c)}?turn=${on ? 'on' : 'off'}`) : rpc(c, 'Switch.Set', { id: ch(c), on: on ? 'true' : 'false' }));
  const sendPulse = (c) => rpc(c, 'Switch.Set', { id: ch(c), on: 'true', toggle_after: pulseSec(c) });

  const refreshUi = () => { Widgets.refresh('lights'); Widgets.refresh('climate'); };
  function mark(id, online, err) {
    const s = ensure(id), changed = s.online !== online;
    s.online = online; s.lastPoll = Date.now();
    if (online) { s.lastOk = Date.now(); s.lastError = ''; } else if (err) s.lastError = errText(err);
    if (changed) { log(`${nameOf(id)}: ${online ? 'התקשורת חזרה' : 'לא מחובר (' + s.lastError + ')'}`); refreshUi(); }
  }
  function setBusy(id, v) { const s = ensure(id); if (s.busy !== v) { s.busy = v; refreshUi(); } }
  function applyTruth(id, on, from) {
    const s = ensure(id);
    if (s.lastState !== on) log(`${nameOf(id)}: מצב ${on ? 'דולק / מחובר' : 'כבוי / מנותק'}${from ? ' (' + from + ')' : ''}`);
    s.lastState = on;
    if (!s.busy && Date.now() > s.lock && home.get(pathOf(id)) !== on) home.set(pathOf(id), on, { fromDevice: true });
  }

  /* ---------- impulse relay: logical commands ---------- */
  class NoResponse extends Error { constructor() { super('הממסר לא הגיב – המשוב לא השתנה'); this.noResponse = true; } }

  /* poll the feedback input after a pulse for up to `maxMs` (the relay and the input need a moment); returns the timeline */
  async function waitForState(c, target, maxMs) {
    const t0 = Date.now(), line = [];
    let last = null;
    await sleep(300);
    while (Date.now() - t0 < maxMs) {
      last = await readState(c);
      line.push(`${Date.now() - t0}ms:${last ? 1 : 0}`);
      if (last === target) return { ok: true, state: last, line };
      await sleep(300);
    }
    return { ok: false, state: last, line };
  }

  /* want: true / false = turnOn / turnOff (pulse only when the state differs); 'toggle' = always pulse.
     A second pulse after "no change" is OFF by default (cfg.retry): if the feedback is merely slow, a second pulse would toggle the light back. */
  async function impulseCommand(id, c, want) {
    const s = ensure(id);
    if (s.busy || Date.now() < s.lock) return { skipped: true };       // a pulse is already in progress
    s.busy = true; s.lock = Date.now() + LOCK_MS + 30000; refreshUi();
    try {
      const before = await withRetry(() => readState(c), 2);
      mark(id, true);
      if (want !== 'toggle' && before === want) { log(`${nameOf(id)}: כבר ${want ? 'דולק' : 'כבוי'}, לא נשלח פולס`); applyTruth(id, before); return { changed: false }; }
      const target = want === 'toggle' ? !before : want;
      const attempts = c.retry ? 2 : 1;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        log(`${nameOf(id)}: פולס ${pulseSec(c)} שנ׳ (${target ? 'הדלקה' : 'כיבוי'}${attempt > 1 ? ', ניסיון נוסף' : ''}), משוב לפני: ${before ? 1 : 0}`);
        await withRetry(() => sendPulse(c), SEND_TRIES);
        const res = await waitForState(c, target, VERIFY_MAX);
        if (res.ok) { log(`${nameOf(id)}: אומת (${res.line.join(' ')})`); applyTruth(id, res.state, 'אומת'); return { changed: true }; }
        log(`${nameOf(id)}: המשוב לא השתנה אחרי הפולס (${res.line.join(' ')})`);
      }
      throw new NoResponse();
    } finally {
      s.lock = Date.now() + LOCK_MS; s.busy = false; refreshUi();
    }
  }

  /* ---------- app -> device ---------- */
  home.onCommand = (path, val, prev) => {
    const id = entityOf(path); if (!id) return;
    const c = cfgOf(id); if (!c) return;
    const s = ensure(id), want = !!val;
    s.mode = isImpulse(c) ? 'impulse' : 'relay';
    const fail = (e) => {
      home.set(path, prev, { fromDevice: true });                      // the device did not change: roll back
      if (e && e.noResponse) { log(`${nameOf(id)}: הממסר לא הגיב – המשוב לא השתנה`); toast(`${nameOf(id)}: הממסר לא הגיב, המשוב מכניסת S${fbInput(c) + 1} לא השתנה. בדוק חיווט והגדרת כניסה.`); }
      else { mark(id, false, e); log(`${nameOf(id)}: הפקודה נכשלה (${errText(e)})`); toast(`לא מחובר: "${nameOf(id)}" – הפעולה בוטלה${e && e.message === 'auth' ? ' (נדרשת סיסמה)' : ''}`); }
    };
    if (isImpulse(c)) {
      if (s.busy || Date.now() < s.lock) { home.set(path, prev, { fromDevice: true }); return; }   // ignore a command during a pulse
      impulseCommand(id, c, want).then((r) => {
        if (r && r.skipped) return home.set(path, prev, { fromDevice: true });
        if (s.lastState !== null && home.get(path) !== s.lastState) home.set(path, s.lastState, { fromDevice: true });   // always end on the verified state
      }).catch(fail);
      return;
    }
    s.lock = Date.now() + 15000;
    log(`${nameOf(id)}: שולח ${want ? 'חיבור' : 'ניתוק'}`);
    withRetry(() => sendRelay(c, toDev(c, want)), SEND_TRIES)
      .then(async () => {
        mark(id, true);
        let actual = null;
        try { actual = await readState(c); } catch (e) { /* the next poll will tell */ }
        s.lock = Date.now() + 500;
        if (actual !== null) {
          s.lastState = actual;
          if (actual !== want) {
            home.set(path, actual, { fromDevice: true });
            log(`${nameOf(id)}: הרכיב דיווח ${actual ? 'מחובר' : 'מנותק'} (ביקשנו ${want ? 'חיבור' : 'ניתוק'})`);
            toast(`"${nameOf(id)}": הרכיב נשאר ${actual ? 'מחובר' : 'מנותק'}`);
          }
        }
      })
      .catch((e) => { s.lock = 0; fail(e); });
  };

  /* ---------- device -> app: WebSocket (impulse mode) with polling as a fallback ---------- */
  const sockets = {};
  function openSocket(id) {
    const c = cfgOf(id); if (!c || !isImpulse(c) || typeof WebSocket === 'undefined') return;
    const s = ensure(id), host = hostOf(c);
    if (sockets[id] && sockets[id].host === host && sockets[id].ws && sockets[id].ws.readyState <= 1) return;
    try { if (sockets[id] && sockets[id].ws) sockets[id].ws.close(); } catch (e) { /* ignore */ }
    let ws;
    try { ws = new WebSocket(`ws://${host}/rpc`); } catch (e) { s.ws = false; return; }
    sockets[id] = { host, ws };
    ws.onopen = () => { s.ws = true; log(`${nameOf(id)}: WebSocket מחובר`); readNow(id); start(); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      const p = m && m.params, key = `input:${fbInput(c)}`;
      if (m && m.method === 'NotifyStatus' && p && p[key] && typeof p[key].state === 'boolean') { mark(id, true); applyTruth(id, toApp(c, p[key].state), 'מיידי'); }
      else if (m && m.method === 'NotifyEvent' && p && Array.isArray(p.events)) readNow(id);
    };
    const lost = () => { if (s.ws) log(`${nameOf(id)}: WebSocket נותק`); s.ws = false; start(); setTimeout(() => openSocket(id), 3000); };
    ws.onclose = lost; ws.onerror = () => { try { ws.close(); } catch (e) { /* ignore */ } };
  }

  async function readNow(id) {
    const c = cfgOf(id); if (!c) return null;
    const s = ensure(id); s.mode = isImpulse(c) ? 'impulse' : 'relay';
    if (s.busy) return s.lastState;
    try {
      const on = await readState(c);
      mark(id, true); applyTruth(id, on, 'בדיקה');
      return on;
    } catch (e) { mark(id, false, e); return null; }
  }
  const allIds = () => ['power.lights', 'power.climate', ...home.keys('lights').map((k) => 'lights.' + k)].filter(cfgOf);
  async function pollOnce() {
    if (document.hidden) return;
    const ids = allIds();
    ids.forEach(openSocket);
    await Promise.all(ids.map(readNow));
  }
  /* poll every 2 s; with a live WebSocket a slower 4 s heartbeat poll remains, so an unplugged device (silent half-open socket) is detected within seconds */
  function start() {
    const ids = allIds(), live = ids.length > 0 && ids.every((id) => cfgOf(id) && isImpulse(cfgOf(id)) && ensure(id).ws);
    const ms = live ? Math.max(pollMs, POLL_SLOW) : pollMs;
    if (timer && start.ms === ms) return;
    clearInterval(timer); start.ms = ms; timer = setInterval(pollOnce, ms);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollOnce(); });
  window.addEventListener('load', () => { setTimeout(pollOnce, 400); start(); });

  /* ---------- public API (use these from schedulers / automations; never a blind toggle) ---------- */
  const withCfg = (id, fn) => { const c = cfgOf(id); return c ? fn(c) : Promise.reject(new Error('not configured')); };
  window.unica.Shelly = {
    status: (id) => { const c = cfgOf(id); if (!c) return null; const s = ensure(id); s.mode = isImpulse(c) ? 'impulse' : 'relay'; return s; },
    poll: pollOnce,
    read: readNow,
    log: () => LOG.slice(),
    rpc,
    setPollMs(ms) { pollMs = Math.max(300, +ms || POLL_FAST); start.ms = 0; start(); },
    /* logical commands: pulse only if the state differs from the requested one */
    turnOn: (id) => withCfg(id, (c) => (isImpulse(c) ? impulseCommand(id, c, true) : sendRelay(c, toDev(c, true)))),
    turnOff: (id) => withCfg(id, (c) => (isImpulse(c) ? impulseCommand(id, c, false) : sendRelay(c, toDev(c, false)))),
    toggle: (id) => withCfg(id, (c) => (isImpulse(c) ? impulseCommand(id, c, 'toggle') : readState(c).then((v) => sendRelay(c, toDev(c, !v))))),
    /* settings page buttons */
    async test(id, appOn) { return withCfg(id, async (c) => { log(`בדיקה ידנית: ${nameOf(id)} ${appOn ? 'הדלקה' : 'כיבוי'}`); if (isImpulse(c)) await impulseCommand(id, c, !!appOn); else await sendRelay(c, toDev(c, !!appOn)); return readNow(id); }); },
    /* one pulse, then the feedback input is sampled for 4 s: shows whether the feedback follows the pulse, and how fast */
    async feedbackTest(id) {
      return withCfg(id, async (c) => {
        if (!isImpulse(c)) throw new Error('המכשיר אינו במצב ממסר צעד');
        const s = ensure(id);
        if (s.busy) throw new Error('פולס בביצוע');
        s.busy = true; s.lock = Date.now() + 30000; refreshUi();
        try {
          const before = await readState(c);
          log(`בדיקת משוב: מצב לפני ${before ? 1 : 0}, שולח פולס אחד`);
          await sendPulse(c);
          const res = await waitForState(c, !before, VERIFY_MAX);
          log(`בדיקת משוב: ${res.ok ? 'המשוב עקב אחרי הפולס' : 'המשוב לא השתנה'} (${res.line.join(' ')})`);
          return res;
        } finally { s.lock = Date.now() + LOCK_MS; s.busy = false; refreshUi(); readNow(id); }
      });
    },
    async pulse(id) { return withCfg(id, async (c) => { if (!isImpulse(c)) throw new Error('המכשיר אינו במצב ממסר צעד'); await impulseCommand(id, c, 'toggle'); return readNow(id); }); }
  };
})();
