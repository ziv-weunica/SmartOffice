/* Unica Smart Office – Shelly driver (local network, no cloud).
   Gen 2 / 3 / 4 devices use the RPC API:  /rpc/Switch.Set?id=0&on=true   and   /rpc/Switch.GetStatus?id=0
   Gen 1 devices use:                       /relay/0?turn=on|off          and   /relay/0
   A device configured in Settings -> device connections is driven automatically:
     - changing its state in the app (button, scene, automation) sends the command (with retries), then reads the real state back;
     - a command that still fails is rolled back and reported;
     - the device state is polled every 2 s, so changes made elsewhere (Shelly app, a spring wall switch) show up here.
   The relay is the single source of truth: the app always converges to what the device reports.
   Options per device: `invert` (relay ON means the feed is OFF, e.g. a normally-closed wiring). */
(function () {
  'use strict';
  const { home, Widgets, toast, Devices } = window.unica;
  const TIMEOUT = 4500, SEND_TRIES = 3;
  let pollMs = 2000, timer = 0;
  const st = {};                                       // entity id -> { online, lastOk, lock, lastState, lastError, lastPoll }
  const ensure = (id) => st[id] || (st[id] = { online: null, lastOk: 0, lock: 0, lastState: null, lastError: '', lastPoll: 0 });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* short in-memory event log, shown on the settings page for diagnosis */
  const LOG = [];
  let lastLogMsg = '';
  function log(msg) {
    if (msg === lastLogMsg && LOG.length) { LOG[0].n = (LOG[0].n || 1) + 1; LOG[0].t = Date.now(); }
    else { LOG.unshift({ t: Date.now(), msg, n: 1 }); if (LOG.length > 40) LOG.length = 40; }
    lastLogMsg = msg;
    document.dispatchEvent(new CustomEvent('unica:shelly'));
  }

  /* app paths that can be driven by a device: master feeds and individual light switches */
  const entityOf = (path) => { const m = /^(power\.(?:lights|climate)|lights\.[^.]+)\.on$/.exec(path); return m ? m[1] : null; };
  const pathOf = (id) => id + '.on';
  const cfgOf = (id) => { const c = Devices.get(id); return c && c.driver === 'shelly' && c.host ? c : null; };
  const hostOf = (c) => String(c.host).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const nameOf = (id) => home.get(`${id}.name`) || id;
  const isGen1 = (c) => String(c.gen) === '1';
  const ch = (c) => encodeURIComponent(c.channel || 0);
  const errText = (e) => (e && (e.message || e.name)) || 'error';

  async function getJson(url) {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      const r = await fetch(url, { signal: ctrl.signal });
      if (r.status === 401) throw new Error('auth');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  async function withRetry(fn, tries) {
    let err;
    for (let i = 0; i < tries; i++) {
      try { return await fn(); } catch (e) { err = e; if (e && e.message === 'auth') break; if (i < tries - 1) await sleep(500 * (i + 1)); }
    }
    throw err;
  }

  /* raw relay value (what the relay is doing), and the app value (feed on / off) with the invert option applied */
  async function sendRelay(c, relayOn) {
    const base = 'http://' + hostOf(c);
    return isGen1(c) ? getJson(`${base}/relay/${ch(c)}?turn=${relayOn ? 'on' : 'off'}`) : getJson(`${base}/rpc/Switch.Set?id=${ch(c)}&on=${relayOn ? 'true' : 'false'}`);
  }
  async function readRelay(c) {
    const base = 'http://' + hostOf(c);
    if (isGen1(c)) return !!(await getJson(`${base}/relay/${ch(c)}`)).ison;
    return !!(await getJson(`${base}/rpc/Switch.GetStatus?id=${ch(c)}`)).output;
  }
  const toRelay = (c, appOn) => (c.invert ? !appOn : !!appOn);
  const toApp = (c, relayOn) => (c.invert ? !relayOn : !!relayOn);

  const refreshUi = () => { Widgets.refresh('lights'); Widgets.refresh('climate'); };
  function mark(id, online, err) {
    const s = ensure(id), changed = s.online !== online;
    s.online = online; s.lastPoll = Date.now();
    if (online) { s.lastOk = Date.now(); s.lastError = ''; } else if (err) s.lastError = errText(err);
    if (changed) { log(`${nameOf(id)}: ${online ? 'התקשורת חזרה' : 'אין תקשורת (' + s.lastError + ')'}`); refreshUi(); }
  }

  /* app -> device */
  home.onCommand = (path, val, prev) => {
    const id = entityOf(path); if (!id) return;
    const c = cfgOf(id); if (!c) return;
    const s = ensure(id), want = !!val;
    s.lock = Date.now() + 15000;                           // ignore polls while the command (and its retries) are in flight
    log(`${nameOf(id)}: שולח ${want ? 'חיבור' : 'ניתוק'}`);
    withRetry(() => sendRelay(c, toRelay(c, want)), SEND_TRIES)
      .then(async () => {
        mark(id, true);
        let actual = null;
        try { actual = toApp(c, await readRelay(c)); } catch (e) { /* the next poll will tell */ }
        s.lock = Date.now() + 500;
        if (actual !== null) {
          s.lastState = actual;
          if (actual !== want) {                           // the device did not end up where we asked: trust the device
            home.set(path, actual, { fromDevice: true });
            log(`${nameOf(id)}: הרכיב דיווח ${actual ? 'מחובר' : 'מנותק'} (ביקשנו ${want ? 'חיבור' : 'ניתוק'})`);
            toast(`"${nameOf(id)}": הרכיב נשאר ${actual ? 'מחובר' : 'מנותק'}`);
          }
        }
      })
      .catch((e) => {
        s.lock = 0; mark(id, false, e);
        home.set(path, prev, { fromDevice: true });             // roll back, the device did not change
        log(`${nameOf(id)}: הפקודה נכשלה (${errText(e)})`);
        toast(`אין תקשורת עם "${nameOf(id)}" – הפעולה בוטלה${e && e.message === 'auth' ? ' (נדרשת סיסמה)' : ''}`);
      });
  };

  /* device -> app */
  async function readNow(id) {
    const c = cfgOf(id); if (!c) return null;
    const s = ensure(id);
    try {
      const on = toApp(c, await readRelay(c));
      mark(id, true);
      if (s.lastState !== on) log(`${nameOf(id)}: מצב ברכיב ${on ? 'מחובר' : 'מנותק'}`);
      s.lastState = on;
      if (Date.now() > s.lock && home.get(pathOf(id)) !== on) home.set(pathOf(id), on, { fromDevice: true });
      return on;
    } catch (e) { mark(id, false, e); return null; }
  }
  async function pollOnce() {
    if (document.hidden) return;
    const ids = ['power.lights', 'power.climate', ...home.keys('lights').map((k) => 'lights.' + k)].filter(cfgOf);
    await Promise.all(ids.map(readNow));
  }
  function start() { clearInterval(timer); timer = setInterval(pollOnce, pollMs); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollOnce(); });
  window.addEventListener('load', () => { setTimeout(pollOnce, 400); start(); });

  window.unica.Shelly = {
    status: (id) => (cfgOf(id) ? ensure(id) : null),
    poll: pollOnce,
    read: readNow,
    log: () => LOG.slice(),
    setPollMs(ms) { pollMs = Math.max(300, +ms || 2000); start(); },
    /* manual test from the settings page: sends the command straight to the relay without touching the app state */
    async test(id, appOn) { const c = cfgOf(id); if (!c) throw new Error('not configured'); log(`בדיקה ידנית: ${nameOf(id)} ${appOn ? 'חיבור' : 'ניתוק'}`); await sendRelay(c, toRelay(c, appOn)); return readNow(id); }
  };
})();
