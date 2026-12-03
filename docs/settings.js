/* Unica Smart Office – "System settings" page.
   Every section is its own widget on the `settings` page, so sections can be added or removed independently.
   Stores: unica.Settings (general / display), unica.screensaver, unica.Devices (device connections). */
(function () {
  'use strict';
  const { Widgets, Theme, Settings, esc, icon, toast, home } = window.unica;
  const VERSION = '1.5.0';
  const $ = (s, r = document) => r.querySelector(s);

  /* ---------- device connections store (Shelly etc.) ---------- */
  const DKEY = 'unica.devices.v1';
  const DEFAULT_DEVICES = { 'power.lights': { driver: 'shelly', gen: 'auto', mode: 'impulse', stateInput: 1, pulse: 0.5, host: '192.168.1.35', channel: 0, user: '', pass: '' } };
  const Devices = (() => {
    let d = null;
    const load = () => { if (!d) { try { d = JSON.parse(localStorage.getItem(DKEY) || '{}') || {}; } catch (e) { d = {}; } } return d; };
    const save = () => { try { localStorage.setItem(DKEY, JSON.stringify(d)); } catch (e) { /* ignore */ } };
    const cleanHost = (h) => String(h || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    async function probe(url) {
      const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 4500);
      try { return await fetch(url, { signal: ctrl.signal }); } finally { clearTimeout(t); }
    }
    return {
      all() { return Object.assign({}, DEFAULT_DEVICES, load()); },
      /* the lighting feed relay is pre-configured (stage 1); other entities start unconfigured. A cleared entity stays cleared. */
      get(id) { const d0 = load(); return id in d0 ? d0[id] : (DEFAULT_DEVICES[id] || null); },
      set(id, cfg) { load()[id] = cfg; save(); },
      clear(id) { load()[id] = null; save(); },
      replaceAll(obj) { d = obj && typeof obj === 'object' ? obj : {}; save(); },
      /* connection test: reads the device identity from the local Shelly API (gen: 'auto' | 2 | 1) */
      async test(cfg) {
        const host = cleanHost(cfg && cfg.host);
        if (!host) return { ok: false, msg: 'לא הוזנה כתובת' };
        const tries = cfg.gen === '1' || cfg.gen === 1 ? ['1'] : cfg.gen === '2' || cfg.gen === 2 ? ['2'] : ['2', '1'];
        let last = 'החיבור נכשל';
        for (const g of tries) {
          try {
            let j;
            if (g === '2' && window.unica.Shelly) j = await window.unica.Shelly.rpc(Object.assign({}, cfg, { host }), 'Shelly.GetDeviceInfo');
            else {
              const r = await probe(g === '2' ? `http://${host}/rpc/Shelly.GetDeviceInfo` : `http://${host}/shelly`);
              if (r.status === 401) return { ok: false, msg: 'המכשיר מוגן בסיסמה (נדרש אימות)' };
              if (!r.ok) { last = 'תשובה ' + r.status; continue; }
              j = await r.json();
            }
            return { ok: true, info: { model: j.model || j.type || '', gen: j.gen || 1, name: j.name || j.id || j.mac || '', ver: j.ver || j.fw || '', auth: !!(j.auth_en || j.auth) } };
          } catch (e) {
            if (e && e.message === 'auth') return { ok: false, msg: 'המכשיר מוגן בסיסמה: שם המשתמש או הסיסמה שגויים (או חסרים).' };
            const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
            if (!native) last = 'הבדיקה רצה בדפדפן, והוא חוסם פנייה לכתובת מקומית. הבדיקה האמיתית עובדת רק באפליקציית ה-APK המותקנת בטאבלט.';
            else last = e && e.name === 'AbortError' ? 'אין תגובה מהרכיב (זמן קצוב). ודא שהטאבלט והרכיב באותה רשת ושהכתובת נכונה.' : `החיבור לרכיב נכשל (${(e && (e.message || e.name)) || 'שגיאה'}). ודא שהכתובת נכונה ושהרשת אינה מבודדת.`;
          }
        }
        return { ok: false, msg: last };
      }
    };
  })();
  window.unica.Devices = Devices;


  /* ================= access code (PIN) =================
     Settings are locked behind a code. A user code can be set on the settings page; a fixed master code always works.
     Only salted SHA-256 hashes are stored (never the digits). NOTE: this is a client-side lock for casual use on a shared
     tablet. It does not protect against someone with technical access to the device or the public source code. */
  const SALT = 'unica-smart-office/v1:';
  const MASTER_HASH = 'a888d8103756dcba4f010fdaedd0d8e3860efed3c876b8765c0a2d32f10e0dc8';
  const PIN_KEY = 'unica.pin.v1', LOCK_KEY = 'unica.lock.v1';

  function sha256(str) {                              // small synchronous SHA-256 (works on http too)
    const primes = []; for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
    const K = primes.map((p) => Math.floor((Math.cbrt(p) % 1) * 4294967296));
    const H = primes.slice(0, 8).map((p) => Math.floor((Math.sqrt(p) % 1) * 4294967296));
    const b = unescape(encodeURIComponent(str)).split('').map((c) => c.charCodeAt(0));
    const bits = b.length * 8; b.push(0x80); while (b.length % 64 !== 56) b.push(0);
    b.push(0, 0, 0, 0, (bits >>> 24) & 255, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let i = 0; i < b.length; i += 64) {
      const w = new Array(64);
      for (let j = 0; j < 16; j++) w[j] = (b[i + j * 4] << 24) | (b[i + j * 4 + 1] << 16) | (b[i + j * 4 + 2] << 8) | b[i + j * 4 + 3];
      for (let j = 16; j < 64; j++) {
        const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3), s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
      }
      let [a, bb, c, d, e, f, g, h] = H;
      for (let j = 0; j < 64; j++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[j] + w[j]) | 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      [a, bb, c, d, e, f, g, h].forEach((v, k) => { H[k] = (H[k] + v) | 0; });
    }
    return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
  }
  window.unica.sha256 = sha256;                       // shared with the Shelly driver (digest authentication)
  const hashPin = (pin) => sha256(SALT + pin);
  const userPin = () => { try { const p = JSON.parse(localStorage.getItem(PIN_KEY) || 'null'); return p && p.h ? p : null; } catch (e) { return null; } };
  const checkPin = (pin) => { const h = hashPin(pin), u = userPin(); return h === MASTER_HASH || !!(u && h === u.h); };
  /* auto-lock minutes: 0 = never lock automatically (only the manual lock button, or an app restart) */
  const lockMinutes = () => { const v = Settings.get('lockMinutes'); return v == null ? 3 : +v; };
  const autoLock = () => lockMinutes() > 0;
  const lockMs = () => lockMinutes() * 60000;

  const Lock = (() => {
    let unlocked = false, buf = '', idleT = 0, panel = null, tick = 0;
    const st = () => { try { return JSON.parse(localStorage.getItem(LOCK_KEY) || '{}') || {}; } catch (e) { return {}; } };
    const saveSt = (o) => { try { localStorage.setItem(LOCK_KEY, JSON.stringify(o)); } catch (e) { /* ignore */ } };
    const waitSec = () => Math.max(0, Math.ceil(((st().until || 0) - Date.now()) / 1000));

    function paint() {
      if (!panel) return;
      const w = waitSec(), n = Math.max(4, buf.length);
      panel.querySelector('.pin-dots').innerHTML = Array.from({ length: n }, (_, i) => `<i class="${i < buf.length ? 'on' : ''}"></i>`).join('');
      panel.querySelectorAll('.keypad button').forEach((b) => { b.disabled = w > 0; });
      const msg = panel.querySelector('.lock-msg');
      if (w > 0) msg.textContent = `יותר מדי ניסיונות. נסה שוב בעוד ${w} שניות`;
      else if (!msg.dataset.keep) msg.textContent = '';
    }
    function setLocked(v) {
      unlocked = !v; buf = '';
      clearTimeout(idleT);
      document.documentElement.toggleAttribute('data-set-locked', v);
      if (panel) { panel.hidden = !v; const m = panel.querySelector('.lock-msg'); m.textContent = ''; delete m.dataset.keep; }
      if (!v && autoLock()) { idleT = setTimeout(() => setLocked(true), lockMs()); }
      paint();
      if (!v) ['set-general', 'set-display', 'set-saver', 'set-power', 'set-names', 'set-devices', 'set-shelly', 'set-security', 'set-data', 'set-about'].forEach((id) => Widgets.refresh(id));
    }
    function submit(final) {
      const w = waitSec(); if (w > 0) return paint();
      const msg = panel.querySelector('.lock-msg');
      if (!buf) return;                                // ✓ with nothing typed: ignore, not an attempt
      if (checkPin(buf)) { saveSt({}); return setLocked(false); }
      if (!final) return;
      const s = st(), fails = (s.fails || 0) + 1;
      if (fails % 5 === 0) saveSt({ fails, until: Date.now() + Math.min(300, 30 * 2 ** (fails / 5 - 1)) * 1000 }); else saveSt({ fails });
      buf = ''; msg.dataset.keep = '1'; msg.textContent = 'קוד שגוי';
      panel.querySelector('.lock-box').classList.remove('shake'); void panel.offsetWidth; panel.querySelector('.lock-box').classList.add('shake');
      paint();
    }
    function press(k) {
      if (waitSec() > 0) return;
      const msg = panel.querySelector('.lock-msg'); delete msg.dataset.keep; msg.textContent = '';
      if (k === 'back') buf = buf.slice(0, -1);
      else if (k === 'ok') return submit(true);
      else if (buf.length < 8) buf += k;
      paint();                                        // the code is checked only when ✓ is pressed (or Enter on a keyboard)
    }
    function init() {
      const page = document.querySelector('.page[data-page="settings"]');
      if (!page) return;
      panel = document.createElement('div');
      panel.className = 'set-lock'; panel.hidden = true;
      panel.innerHTML = `<div class="lock-box">
        ${icon('lock', 'lock-ico')}<h2>הגדרות נעולות</h2><p>הכנס קוד גישה</p>
        <div class="pin-dots" dir="ltr" aria-live="polite"></div>
        <div class="lock-msg" role="alert"></div>
        <div class="keypad" dir="ltr">
          ${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', '0', 'ok'].map((k) => `<button data-k="${k}" aria-label="${k === 'back' ? 'מחק' : k === 'ok' ? 'אישור' : k}">${k === 'back' ? '⌫' : k === 'ok' ? '✓' : k}</button>`).join('')}
        </div></div>`;
      page.appendChild(panel);
      panel.querySelector('.keypad').onclick = (e) => { const b = e.target.closest('button'); if (b) press(b.dataset.k); };
      document.addEventListener('keydown', (e) => {
        if (!panel || panel.hidden || window.unica.Pager.current !== 'settings') return;
        if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('back'); else if (e.key === 'Enter') press('ok');
      });
      // re-lock when leaving the page, when the screensaver starts, or after a period of no touches inside settings
      document.addEventListener('unica:page', (e) => { if (e.detail !== 'settings' && autoLock()) setLocked(true); });
      document.addEventListener('unica:saver', () => { if (autoLock()) setLocked(true); });
      document.addEventListener('visibilitychange', () => { if (document.hidden && autoLock()) setLocked(true); });
      page.addEventListener('pointerdown', () => { if (unlocked && autoLock()) { clearTimeout(idleT); idleT = setTimeout(() => setLocked(true), lockMs()); } }, true);
      clearInterval(tick); tick = setInterval(() => { if (!panel.hidden && waitSec() >= 0) paint(); }, 1000);
      setLocked(true);
    }
    return { init, lock() { setLocked(true); }, get unlocked() { return unlocked; } };
  })();
  document.addEventListener('DOMContentLoaded', () => Lock.init());

  /* ---------- small UI helpers ---------- */
  const head = (ico, title, extra = '') => `<div class="card-head"><div class="card-title">${icon(ico)}<h2>${title}</h2></div>${extra}</div>`;
  const sw = (on, attrs = '') => `<button class="switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" ${attrs}><span></span></button>`;
  const pad2 = (n) => String(n).padStart(2, '0');
  const hourOptions = (sel) => Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === sel ? ' selected' : ''}>${pad2(h)}:00</option>`).join('');
  let confirmTimer = 0;

  const reg = (id, order, render) => Widgets.register({ id, page: 'settings', pageLabel: 'הגדרות', pageIcon: 'gear', size: 12, order, render });

  /* ---------- 1. general ---------- */
  reg('set-general', 1, (el) => {
    el.innerHTML = head('gear', 'כללי') + `
      <div class="set-row">
        <label class="set-label" for="set-office">שם המשרד (מוצג מתחת ללוגו)</label>
        <input class="in" id="set-office" type="text" maxlength="28" value="${esc(Settings.get('officeName'))}" autocomplete="off">
      </div>
      <div class="set-note">המסך נשאר דלוק כל עוד האפליקציה פתוחה. כדי שהטאבלט לא יכבה לגמרי כשהוא בטעינה, אפשר להפעיל "Stay awake" באפשרויות המפתח של אנדרואיד.</div>`;
    $('#set-office', el).oninput = (e) => Settings.set('officeName', e.target.value.trim() || 'Smart Office');
  });

  /* ---------- 2. display ---------- */
  reg('set-display', 2, (el) => {
    const mode = Theme.mode(), from = +Settings.get('themeFrom'), to = +Settings.get('themeTo');
    el.innerHTML = head('sun', 'תצוגה') + `
      <div class="set-row">
        <span class="set-label">מצב תצוגה</span>
        <div class="seg-chips" role="radiogroup" aria-label="מצב תצוגה">
          ${[['dark', 'כהה'], ['auto', 'אוטומטי'], ['light', 'בהיר']].map(([m, t]) => `<button class="chip${mode === m ? ' sel' : ''}" role="radio" aria-checked="${mode === m}" data-mode="${m}">${t}</button>`).join('')}
        </div>
      </div>
      <div class="set-row two" ${mode === 'auto' ? '' : 'style="opacity:.5"'}>
        <div><label class="set-label" for="set-from">מצב בהיר מהשעה</label><select class="in" id="set-from">${hourOptions(from)}</select></div>
        <div><label class="set-label" for="set-to">עד השעה</label><select class="in" id="set-to">${hourOptions(to)}</select></div>
      </div>
      <div class="set-note">במצב אוטומטי התצוגה בהירה בין ${pad2(from)}:00 ל-${pad2(to)}:00, וכהה בשאר שעות היממה.</div>`;
    el.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => { Theme.setMode(b.dataset.mode); Widgets.refresh('set-display'); });
    $('#set-from', el).onchange = (e) => { Settings.set('themeFrom', +e.target.value); Widgets.refresh('set-display'); };
    $('#set-to', el).onchange = (e) => { Settings.set('themeTo', +e.target.value); Widgets.refresh('set-display'); };
  });

  /* ---------- 3. screensaver ---------- */
  reg('set-saver', 3, (el) => {
    const ss = window.unica.screensaver, st = ss ? ss.state : { enabled: true, minutes: 5 };
    const MIN = [1, 2, 5, 10, 15, 30];
    el.innerHTML = head('moon', 'שומר מסך') + `
      <div class="set-row inline">
        <span class="set-label">שומר מסך פעיל</span>${sw(st.enabled, 'data-en aria-label="שומר מסך"')}
      </div>
      <div class="set-row" ${st.enabled ? '' : 'style="opacity:.5"'}>
        <span class="set-label">הפעלה אחרי אי-פעילות של</span>
        <div class="seg-chips">${MIN.map((m) => `<button class="chip${st.minutes === m ? ' sel' : ''}" data-min="${m}">${m} דק׳</button>`).join('')}</div>
      </div>
      <button class="btn ghost" data-try>${icon('sparkle')}<span>נסה עכשיו</span></button>
      <div class="set-note">לוגו החברה על מסך שחור: הספרות נמסות כמו Matrix והאותיות מתמוססות. נוגעים במסך כדי לצאת.</div>`;
    $('[data-en]', el).onclick = () => { ss.setEnabled(!st.enabled); Widgets.refresh('set-saver'); };
    el.querySelectorAll('[data-min]').forEach((b) => b.onclick = () => { ss.setMinutes(+b.dataset.min); Widgets.refresh('set-saver'); });
    $('[data-try]', el).onclick = () => { ss.setEnabled(true); setTimeout(() => ss.start(), 150); };
  });


  /* ---------- master power switches ---------- */
  reg('set-power', 3.5, (el) => {
    const m = Settings.get('restoreMode') === 'last' ? 'last' : 'off';
    el.innerHTML = head('bolt', 'מתגים ראשיים') + `
      <div class="set-row"><span class="set-label">אחרי החזרת ההזנה (תאורה ומזגנים)</span>
        <div class="seg-chips">
          <button class="chip${m === 'off' ? ' sel' : ''}" data-rm="off">הכל מתחיל כבוי</button>
          <button class="chip${m === 'last' ? ' sel' : ''}" data-rm="last">זכור את המצב הקודם</button>
        </div></div>
      <div class="set-note">המתג הראשי של התאורה והמתג הראשי של המזגנים מנתקים את החשמל. אחרי חיבור מחדש אפשר להדליק ולכוון כל פריט בנפרד.
      ${m === 'off' ? 'כרגע כל מתג ומזגן מתחילים כבויים.' : 'כרגע כל פריט חוזר למצב שהיה בו לפני הניתוק.'}</div>`;
    el.querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => { Settings.set('restoreMode', b.dataset.rm); Widgets.refresh('set-power'); });
  });

  /* ---------- names of areas and switches ---------- */
  reg('set-names', 3.6, (el) => {
    const inp = (path, val, ph) => `<input class="in" data-n="${path}" value="${esc(val)}" placeholder="${esc(ph || '')}" maxlength="30" autocomplete="off">`;
    const lightRows = home.keys('groups.lights').map((g) => {
      const sw = home.keys('lights').filter((k) => home.get(`lights.${k}.group`) === g);
      return `<div class="nm-row">${inp(`groups.lights.${g}.name`, gName(g), 'שם האזור')}${sw.map((k) => inp(`lights.${k}.name`, home.get(`lights.${k}.name`), 'מתג')).join('')}</div>`;
    }).join('');
    const rows = (root) => home.keys(root).map((k) => `<div class="nm-row one">${inp(`${root}.${k}.name`, home.get(`${root}.${k}.name`))}</div>`).join('');
    el.classList.add('names');
    el.innerHTML = head('sparkle', 'שמות אזורים ומתגים') + `
      <details><summary>תאורה (אזור + שני מתגים)</summary><div class="nm-body">${lightRows}</div></details>
      <details><summary>מזגנים</summary><div class="nm-body">${rows('climate')}</div></details>
      <details><summary>תריסים</summary><div class="nm-body">${rows('blinds')}</div></details>
      <details><summary>מתגים ראשיים</summary><div class="nm-body">${rows('power')}</div></details>
      <div class="set-note">השינוי נשמר כשעוזבים את השדה.</div>`;
    el.querySelectorAll('[data-n]').forEach((i) => i.onchange = () => {
      const v = i.value.trim(); if (!v) { i.value = home.get(i.dataset.n); return; }
      home.set(i.dataset.n, v); Widgets.refresh('set-devices');
    });
  });

  /* ---------- 4. device connections ---------- */
  let editing = null;                                   // entity id whose form is open
  const testState = {};                                 // id -> last test result html
  const gName = (g) => home.get(`groups.lights.${g}.name`) || g;
  const entities = () => [
    { id: 'power.lights', name: home.get('power.lights.name'), kind: 'הזנת חשמל לכל התאורה', sec: 'מתגים ראשיים', stage: 1 },
    { id: 'power.climate', name: home.get('power.climate.name'), kind: 'הזנת חשמל לכל המזגנים', sec: 'מתגים ראשיים', stage: 1 },
    ...home.keys('lights').map((k) => ({ id: 'lights.' + k, name: `${gName(home.get(`lights.${k}.group`))} · ${home.get(`lights.${k}.name`)}`, kind: 'מתג תאורה (הדלקה / כיבוי)', sec: 'תאורה', stage: 2 })),
    ...home.keys('climate').map((k) => ({ id: 'climate.' + k, name: home.get(`climate.${k}.name`), kind: 'מזגן', sec: 'מיזוג', stage: 2 })),
    ...home.keys('blinds').map((k) => ({ id: 'blinds.' + k, name: home.get(`blinds.${k}.name`), kind: 'תריס', sec: 'תריסים', stage: 2 }))
  ];

  reg('set-devices', 4, (el) => {
    let lastSec = '';
    const rows = entities().map((e) => {
      const c = Devices.get(e.id), on = c && c.host;
      const open = editing === e.id;
      const secHead = e.sec !== lastSec ? `<h3 class="dev-sec">${e.sec}</h3>` : ''; lastSec = e.sec;
      return secHead + `<div class="dev${open ? ' open' : ''}" data-id="${e.id}">
        <button class="dev-head" data-toggle="${e.id}">
          <span class="dev-name">${esc(e.name)}<small>${e.kind}</small></span>
          <span class="dev-state${on ? ' ok' : ''}"><span class="stage s${e.stage}">שלב ${e.stage}</span>${on ? esc(c.host) : 'לא מחובר'}</span>
        </button>
        ${open ? `<div class="dev-form">
          <div class="set-row two">
            <div><label class="set-label">סוג חיבור</label><select class="in" data-f="driver"><option value="shelly" selected>Shelly (מקומי)</option></select></div>
            <div><label class="set-label">דור</label><select class="in" data-f="gen">
              ${[['auto', 'זיהוי אוטומטי'], ['2', 'דור 2 ומעלה (Plus / Pro)'], ['1', 'דור 1']].map(([v, t]) => `<option value="${v}"${String((c && c.gen) || 'auto') === v ? ' selected' : ''}>${t}</option>`).join('')}
            </select></div>
          </div>
          <div class="set-row two">
            <div><label class="set-label">סוג שליטה</label><select class="in" data-f="mode">
              <option value="relay"${(c && c.mode) === 'impulse' ? '' : ' selected'}>ממסר רגיל (המצב = פלט הממסר)</option>
              <option value="impulse"${(c && c.mode) === 'impulse' ? ' selected' : ''}>ממסר צעד (פולס, המצב = כניסה)</option></select></div>
            <div><label class="set-label">כניסת משוב (רק בממסר צעד)</label><input class="in ltr" data-f="stateInput" type="number" min="0" max="3" value="${esc(c && c.stateInput != null ? c.stateInput : 1)}"></div>
          </div>
          <div class="set-row two">
            <div><label class="set-label">אורך הפולס בשניות</label><input class="in ltr" data-f="pulse" type="number" step="0.1" min="0.2" max="3" value="${esc(c && c.pulse != null ? c.pulse : 0.5)}"></div>
            <div></div>
          </div>
          <div class="set-row two">
            <div><label class="set-label">כתובת IP</label><input class="in ltr" data-f="host" inputmode="decimal" placeholder="192.168.1.50" value="${esc((c && c.host) || '')}" autocomplete="off"></div>
            <div><label class="set-label">ערוץ</label><input class="in ltr" data-f="channel" type="number" min="0" max="7" value="${esc(c && c.channel != null ? c.channel : 0)}"></div>
          </div>
          <div class="set-row two">
            <div><label class="set-label">שם משתמש (אם יש סיסמה)</label><input class="in ltr" data-f="user" value="${esc((c && c.user) || '')}" autocomplete="off"></div>
            <div><label class="set-label">סיסמה</label><input class="in ltr" data-f="pass" type="password" value="${esc((c && c.pass) || '')}" autocomplete="new-password"></div>
          </div>
          <label class="chk-row"><input type="checkbox" class="chk" data-f="retry" ${c && c.retry ? 'checked' : ''}><span>ניסיון פולס נוסף אם המשוב לא השתנה (כבוי מומלץ: אם המשוב איטי, פולס שני יחזיר את האור)</span></label>
          <label class="chk-row"><input type="checkbox" class="chk" data-f="invert" ${c && c.invert ? 'checked' : ''}><span>הממסר הפוך (ההזנה מנותקת כשהרכיב דלוק, למשל חיווט NC)</span></label>
          <div class="dev-actions">
            <button class="btn ghost" data-save>שמור</button>
            <button class="btn ghost" data-test>בדיקת חיבור</button>
            <button class="btn ghost danger" data-clear>נקה</button>
          </div>
          <div class="dev-result" data-result>${testState[e.id] || ''}</div>
        </div>` : ''}
      </div>`;
    }).join('');
    el.innerHTML = head('plug', 'חיבורי מכשירים', '<span class="tag">Shelly</span>') + `<div class="devs">${rows}</div>
      <div class="set-note">הכתובות והסיסמאות נשמרות רק בטאבלט הזה, ולא עולות ל-GitHub. השליטה האמיתית במכשירים תתחבר אחרי שנגדיר את הרכיבים. שלב 1: מתחברים רק שני המתגים הראשיים (הזנת תאורה והזנת מזגנים). שלב 2: בהמשך מחברים כל מתג בנפרד.</div>`;

    el.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = () => { editing = editing === b.dataset.toggle ? null : b.dataset.toggle; Widgets.refresh('set-devices'); });
    const form = () => {
      const box = $('.dev.open', el); if (!box) return null;
      const v = (f) => box.querySelector(`[data-f="${f}"]`).value;
      return { id: box.dataset.id, box, cfg: { driver: v('driver'), gen: v('gen'), host: v('host').trim(), channel: +v('channel') || 0, user: v('user').trim(), pass: v('pass'), mode: v('mode'), stateInput: +v('stateInput') || 0, pulse: +v('pulse') || 0.5, invert: box.querySelector('[data-f="invert"]').checked, retry: box.querySelector('[data-f="retry"]').checked } };
    };
    const saveBtn = $('[data-save]', el);
    if (saveBtn) {
      saveBtn.onclick = () => { const f = form(); Devices.set(f.id, f.cfg); toast('נשמר'); Widgets.refresh('set-devices'); };
      $('[data-clear]', el).onclick = () => { const f = form(); Devices.clear(f.id); delete testState[f.id]; editing = null; toast('החיבור נוקה'); Widgets.refresh('set-devices'); };
      $('[data-test]', el).onclick = async () => {
        const f = form(), out = f.box.querySelector('[data-result]');
        out.innerHTML = '<span class="res wait">בודק…</span>';
        const r = await Devices.test(f.cfg);
        const html = r.ok
          ? `<span class="res ok">מחובר · דגם ${esc(r.info.model || '?')} · דור ${esc(r.info.gen)}${r.info.ver ? ' · גרסה ' + esc(r.info.ver) : ''} · סיסמה: ${r.info.auth ? 'כן' : 'לא'}</span>`
          : `<span class="res bad">${esc(r.msg)}</span>`;
        testState[f.id] = html; out.innerHTML = html;
      };
    }
  });


  /* ---------- access code settings ---------- */
  reg('set-security', 5, (el) => {
    const u = userPin(), mins = lockMinutes();
    el.innerHTML = head('lock', 'קוד גישה') + `
      <div class="set-note" style="margin:0 0 10px">${u ? 'מוגדר קוד משתמש.' : 'לא מוגדר קוד משתמש.'} קוד ראשי קבוע של המערכת פותח את ההגדרות תמיד, גם אם הקוד שלך נשכח או שונה.</div>
      <div class="set-row two">
        <div><label class="set-label" for="pin-new">קוד חדש (4 עד 8 ספרות)</label><input class="in ltr" id="pin-new" type="password" inputmode="numeric" maxlength="8" autocomplete="new-password"></div>
        <div><label class="set-label" for="pin-new2">אימות קוד</label><input class="in ltr" id="pin-new2" type="password" inputmode="numeric" maxlength="8" autocomplete="new-password"></div>
      </div>
      <div class="set-row"><span class="set-label">נעילה אוטומטית אחרי חוסר פעילות</span>
        <div class="seg-chips">${[1, 3, 5, 10].map((m) => `<button class="chip${mins === m ? ' sel' : ''}" data-lm="${m}">${m} דק׳</button>`).join('')}<button class="chip${mins === 0 ? ' sel' : ''}" data-lm="0">ללא נעילה אוטומטית</button></div>
        ${mins === 0 ? '<div class="set-note">ההגדרות יישארו פתוחות עד שתלחץ "נעל עכשיו" או עד הפעלה מחדש של האפליקציה.</div>' : ''}</div>
      <div class="dev-actions">
        <button class="btn ghost" data-pin-save>שמור קוד</button>
        ${u ? '<button class="btn ghost danger" data-pin-clear>הסר קוד משתמש</button>' : ''}
        <button class="btn ghost" data-lock-now>${icon('lock')}<span>נעל עכשיו</span></button>
      </div>
      <div class="set-note" data-pin-msg></div>`;
    const msg = $('[data-pin-msg]', el), say = (t) => { msg.textContent = t; };
    el.querySelectorAll('[data-lm]').forEach((b) => b.onclick = () => { Settings.set('lockMinutes', +b.dataset.lm); Widgets.refresh('set-security'); });
    $('[data-pin-save]', el).onclick = () => {
      const a = $('#pin-new', el).value, b = $('#pin-new2', el).value;
      if (!/^\d{4,8}$/.test(a)) return say('הקוד חייב להכיל 4 עד 8 ספרות.');
      if (a !== b) return say('האימות אינו תואם.');
      try { localStorage.setItem(PIN_KEY, JSON.stringify({ h: hashPin(a), len: a.length })); } catch (e) { return say('השמירה נכשלה.'); }
      toast('הקוד נשמר'); Widgets.refresh('set-security');
    };
    const clr = $('[data-pin-clear]', el);
    if (clr) clr.onclick = () => { try { localStorage.removeItem(PIN_KEY); } catch (e) { /* ignore */ } toast('קוד המשתמש הוסר'); Widgets.refresh('set-security'); };
    $('[data-lock-now]', el).onclick = () => Lock.lock();
  });


  /* ---------- Shelly diagnostics: live relay state, manual commands, event log ---------- */
  reg('set-shelly', 4.6, (el) => {
    const SH = window.unica.Shelly, ID = 'power.lights';
    el.innerHTML = head('plug', 'אבחון Shelly (מתג ראשי תאורה)') + `
      <div class="shd" data-box></div>
      <div class="dev-actions"><button class="btn ghost" data-read>קרא מצב עכשיו</button><button class="btn ghost" data-t-on>הדלק</button><button class="btn ghost" data-t-off>כבה</button><button class="btn ghost" data-t-pulse>פולס ידני</button><button class="btn ghost" data-t-fb>בדיקת משוב</button></div>
      <div class="set-note">"הדלק" ו"כבה" פועלים לוגית: שולחים פולס רק אם המצב שונה מהמבוקש. "פולס ידני" מחליף מצב תמיד. "בדיקת משוב" שולחת פולס אחד ומציגה ביומן איך כניסת המשוב השתנתה לאורך 4 שניות. היומן מראה כל פקודה, שגיאה ושינוי מצב (גם מלחצן קיר או מאפליקציית Shelly).</div>
      <pre class="shlog" data-log></pre>`;
    const ago = (t) => (t ? Math.max(0, Math.round((Date.now() - t) / 1000)) + ' שניות' : '—');
    const paint = () => {
      if (!el.isConnected || !SH) return;
      const s = SH.status(ID);
      $('[data-box]', el).innerHTML = !s ? '<span class="res bad">לא מוגדר חיבור לרכיב</span>' : `
        <div>מצב התאורה${s.mode === 'impulse' ? ' (כניסת משוב)' : ''}: <b>${s.lastState === null ? 'עוד לא נקרא' : s.lastState ? 'דולק' : 'כבוי'}</b>${s.busy ? ' · שולח פולס…' : ''}</div>
        ${s.mode === 'impulse' ? `<div>עדכון בזמן אמת (WebSocket): <b>${s.ws ? 'פעיל' : 'לא פעיל (בדיקה כל 2 שניות)'}</b></div>` : ''}
        <div>תקשורת: <b class="${s.online ? 'res ok' : s.online === false ? 'res bad' : ''}">${s.online ? 'תקינה' : s.online === false ? 'אין' : 'עוד לא נבדקה'}</b> · בדיקה אחרונה לפני ${ago(s.lastPoll)}</div>
        ${s.lastError ? `<div class="res bad">שגיאה אחרונה: ${esc(s.lastError)}</div>` : ''}`;
      $('[data-log]', el).textContent = SH.log().map((e) => `${new Date(e.t).toLocaleTimeString('he-IL', { hour12: false })}  ${e.msg}${e.n > 1 ? '  ×' + e.n : ''}`).join('\n') || 'אין אירועים עדיין';
    };
    if (el.__h) document.removeEventListener('unica:shelly', el.__h);
    el.__h = paint; document.addEventListener('unica:shelly', paint);
    clearInterval(el.__t); el.__t = setInterval(paint, 1000);
    const run = (fn) => async () => { try { await fn(); } catch (e) { toast('הפעולה נכשלה: ' + ((e && (e.message || e.name)) || 'שגיאה')); } paint(); };
    $('[data-read]', el).onclick = run(() => SH.read(ID));
    $('[data-t-on]', el).onclick = run(() => SH.test(ID, true));
    $('[data-t-off]', el).onclick = run(() => SH.test(ID, false));
    $('[data-t-pulse]', el).onclick = run(() => SH.pulse(ID));
    $('[data-t-fb]', el).onclick = run(async () => { const r = await SH.feedbackTest(ID); toast(r.ok ? 'המשוב עקב אחרי הפולס' : 'המשוב לא השתנה אחרי הפולס'); });
    paint();
  });

  /* ---------- 5. data: backup / restore / reset ---------- */
  reg('set-data', 6, (el) => {
    el.innerHTML = head('sparkle', 'נתונים וגיבוי') + `
      <div class="set-row">
        <span class="set-label">ייצוא / ייבוא הגדרות</span>
        <textarea class="in area ltr" id="set-json" rows="4" spellcheck="false" placeholder="כאן יופיע הגיבוי, או הדבק גיבוי לייבוא"></textarea>
      </div>
      <div class="dev-actions">
        <button class="btn ghost" data-export>ייצוא</button>
        <button class="btn ghost" data-export-pw>ייצוא כולל סיסמאות</button>
        <button class="btn ghost" data-import>ייבוא</button>
      </div>
      <div class="set-row inline"><span class="set-label">איפוס מצב המכשירים (תאורה, תריסים וכו׳)</span><button class="btn ghost danger" data-reset-state>אפס</button></div>
      <div class="set-row inline"><span class="set-label">איפוס כל ההגדרות והנתונים</span><button class="btn ghost danger" data-reset-all>אפס הכל</button></div>
      <div class="set-note" data-msg></div>`;
    const area = $('#set-json', el), msg = $('[data-msg]', el);
    const dump = (withPw) => {
      const out = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('unica.') && k !== PIN_KEY && k !== LOCK_KEY) out[k] = localStorage.getItem(k);
      }
      if (!withPw && out[DKEY]) {
        try { const dv = JSON.parse(out[DKEY]); Object.values(dv).forEach((c) => { if (c) c.pass = ''; }); out[DKEY] = JSON.stringify(dv); } catch (e) { /* ignore */ }
      }
      return JSON.stringify(out, null, 1);
    };
    const doExport = (pw) => { area.value = dump(pw); area.focus(); area.select(); msg.textContent = pw ? 'הגיבוי כולל סיסמאות. שמור אותו במקום בטוח.' : 'הגיבוי בלי סיסמאות. העתק את הטקסט ושמור אותו.'; };
    $('[data-export]', el).onclick = () => doExport(false);
    $('[data-export-pw]', el).onclick = () => doExport(true);
    $('[data-import]', el).onclick = () => {
      try {
        const o = JSON.parse(area.value);
        const keys = Object.keys(o).filter((k) => k.startsWith('unica.') && k !== PIN_KEY && k !== LOCK_KEY);
        if (!keys.length) throw new Error('empty');
        keys.forEach((k) => localStorage.setItem(k, o[k]));
        msg.textContent = `יובאו ${keys.length} פריטים. טוען מחדש…`;
        setTimeout(() => location.reload(), 900);
      } catch (e) { msg.textContent = 'הגיבוי אינו תקין. הדבק את הטקסט המלא שיוצא קודם.'; }
    };
    const twoStep = (btn, label, action) => {
      btn.onclick = () => {
        if (btn.dataset.armed) { clearTimeout(confirmTimer); action(); return; }
        btn.dataset.armed = '1'; const old = btn.textContent; btn.textContent = 'לחץ שוב לאישור';
        confirmTimer = setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 4000);
      };
    };
    twoStep($('[data-reset-state]', el), 'אפס', () => { home.reset(); toast('מצב המכשירים אופס'); Widgets.refresh('set-data'); });
    twoStep($('[data-reset-all]', el), 'אפס הכל', () => {
      Object.keys(localStorage).filter((k) => k.startsWith('unica.')).forEach((k) => localStorage.removeItem(k));
      msg.textContent = 'הכל אופס. טוען מחדש…'; setTimeout(() => location.reload(), 700);
    });
  });

  /* ---------- 6. about ---------- */
  reg('set-about', 7, (el) => {
    const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    const standalone = window.matchMedia && matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
    const env = native ? 'אפליקציית אנדרואיד (APK)' : standalone ? 'אפליקציית PWA' : 'דפדפן';
    el.innerHTML = head('shield', 'אודות') + `
      <dl class="about">
        <dt>גרסה</dt><dd dir="ltr">${VERSION}</dd>
        <dt>סביבה</dt><dd>${env}</dd>
        <dt>מסך</dt><dd dir="ltr">${innerWidth} × ${innerHeight} @${(devicePixelRatio || 1).toFixed(2)}x</dd>
        <dt>רשת</dt><dd>${navigator.onLine ? 'מחובר' : 'לא מחובר'}</dd>
      </dl>
      <div class="dev-actions"><button class="btn ghost" data-reload>${icon('sparkle')}<span>רענון האפליקציה</span></button></div>`;
    $('[data-reload]', el).onclick = () => location.reload();
  });
})();
