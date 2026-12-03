/* Unica Smart Office – Shelly driver (local network, no cloud).
   Gen 2 / 3 / 4 devices use the RPC API:  /rpc/Switch.Set?id=0&on=true   and   /rpc/Switch.GetStatus?id=0
   Gen 1 devices use:                       /relay/0?turn=on|off          and   /relay/0
   A device configured in Settings -> device connections is driven automatically:
     - changing its state in the app (button, scene, automation) sends the command to the device;
     - a failed command is rolled back and reported;
     - the device state is polled so changes made elsewhere (Shelly app, wall switch) show up here. */
(function () {
  'use strict';
  const { home, Widgets, toast, Devices } = window.unica;
  const TIMEOUT = 4000, LOCK_MS = 3000;
  let pollMs = 5000, timer = 0;
  const st = {};                                       // entity id -> { online, lastOk, lock }
  const ensure = (id) => st[id] || (st[id] = { online: null, lastOk: 0, lock: 0 });

  /* app paths that can be driven by a device: master feeds and individual light switches */
  const entityOf = (path) => { const m = /^(power\.(?:lights|climate)|lights\.[^.]+)\.on$/.exec(path); return m ? m[1] : null; };
  const pathOf = (id) => id + '.on';
  const cfgOf = (id) => { const c = Devices.get(id); return c && c.driver === 'shelly' && c.host ? c : null; };
  const hostOf = (c) => String(c.host).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const nameOf = (id) => (id.startsWith('power.') ? home.get(`${id}.name`) : home.get(`${id}.name`)) || id;

  async function getJson(url) {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      const r = await fetch(url, { signal: ctrl.signal });
      if (r.status === 401) throw new Error('auth');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const isGen1 = (c) => String(c.gen) === '1';
  const ch = (c) => encodeURIComponent(c.channel || 0);

  async function sendOn(c, on) {
    const base = 'http://' + hostOf(c);
    return isGen1(c) ? getJson(`${base}/relay/${ch(c)}?turn=${on ? 'on' : 'off'}`) : getJson(`${base}/rpc/Switch.Set?id=${ch(c)}&on=${on ? 'true' : 'false'}`);
  }
  async function readOn(c) {
    const base = 'http://' + hostOf(c);
    if (isGen1(c)) return !!(await getJson(`${base}/relay/${ch(c)}`)).ison;
    return !!(await getJson(`${base}/rpc/Switch.GetStatus?id=${ch(c)}`)).output;
  }

  const refreshUi = () => { Widgets.refresh('lights'); Widgets.refresh('climate'); };
  function mark(id, online) {
    const s = ensure(id), changed = s.online !== online;
    s.online = online; if (online) s.lastOk = Date.now();
    if (changed) refreshUi();
  }

  /* app -> device */
  home.onCommand = (path, val, prev) => {
    const id = entityOf(path); if (!id) return;
    const c = cfgOf(id); if (!c) return;
    const s = ensure(id); s.lock = Date.now() + LOCK_MS;      // ignore stale polls while the command is in flight
    sendOn(c, !!val).then(() => { s.lock = Date.now() + 800; mark(id, true); })
      .catch((e) => {
        s.lock = 0; mark(id, false);
        home.set(path, prev, { fromDevice: true });             // roll back, the device did not change
        toast(`אין תקשורת עם "${nameOf(id)}" – הפעולה בוטלה${e && e.message === 'auth' ? ' (נדרשת סיסמה)' : ''}`);
      });
  };

  /* device -> app */
  async function pollOnce() {
    if (document.hidden) return;
    const ids = ['power.lights', 'power.climate', ...home.keys('lights').map((k) => 'lights.' + k)].filter(cfgOf);
    await Promise.all(ids.map(async (id) => {
      const s = ensure(id);
      try {
        const on = await readOn(cfgOf(id));
        mark(id, true);
        if (Date.now() > s.lock && home.get(pathOf(id)) !== on) home.set(pathOf(id), on, { fromDevice: true });
      } catch (e) { mark(id, false); }
    }));
  }
  function start() { clearInterval(timer); timer = setInterval(pollOnce, pollMs); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollOnce(); });
  window.addEventListener('load', () => { setTimeout(pollOnce, 600); start(); });

  window.unica.Shelly = {
    status: (id) => (cfgOf(id) ? ensure(id) : null),
    poll: pollOnce,
    setPollMs(ms) { pollMs = Math.max(300, +ms || 5000); start(); },
    send: (id, on) => { const c = cfgOf(id); return c ? sendOn(c, on) : Promise.reject(new Error('not configured')); }
  };
})();
