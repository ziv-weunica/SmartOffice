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
      all() { return Object.assign({}, load()); },
      get(id) { return load()[id] || null; },
      set(id, cfg) { load()[id] = cfg; save(); },
      clear(id) { delete load()[id]; save(); },
      replaceAll(obj) { d = obj && typeof obj === 'object' ? obj : {}; save(); },
      /* connection test: reads the device identity from the local Shelly API (gen: 'auto' | 2 | 1) */
      async test(cfg) {
        const host = cleanHost(cfg && cfg.host);
        if (!host) return { ok: false, msg: 'לא הוזנה כתובת' };
        const tries = cfg.gen === '1' || cfg.gen === 1 ? ['1'] : cfg.gen === '2' || cfg.gen === 2 ? ['2'] : ['2', '1'];
        let last = 'החיבור נכשל';
        for (const g of tries) {
          try {
            const r = await probe(g === '2' ? `http://${host}/rpc/Shelly.GetDeviceInfo` : `http://${host}/shelly`);
            if (r.status === 401) return { ok: false, msg: 'המכשיר מוגן בסיסמה (נדרש אימות)' };
            if (!r.ok) { last = 'תשובה ' + r.status; continue; }
            const j = await r.json();
            return { ok: true, info: { model: j.model || j.type || '', gen: j.gen || 1, name: j.name || j.id || j.mac || '', ver: j.ver || j.fw || '', auth: !!(j.auth_en || j.auth) } };
          } catch (e) {
            last = e && e.name === 'AbortError' ? 'אין תגובה מהכתובת (זמן קצוב)' : 'החיבור נחסם או נכשל. בדפדפן ב-HTTPS זה צפוי; באפליקציית ה-APK זה אמור לעבוד.';
          }
        }
        return { ok: false, msg: last };
      }
    };
  })();
  window.unica.Devices = Devices;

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

  /* ---------- 4. device connections ---------- */
  let editing = null;                                   // entity id whose form is open
  const testState = {};                                 // id -> last test result html
  const entities = () => [
    ...home.keys('lights').map((k) => ({ id: 'lights.' + k, name: home.get(`lights.${k}.name`), kind: 'תאורה' })),
    ...home.keys('blinds').map((k) => ({ id: 'blinds.' + k, name: home.get(`blinds.${k}.name`), kind: 'תריסים' }))
  ];

  reg('set-devices', 4, (el) => {
    const rows = entities().map((e) => {
      const c = Devices.get(e.id), on = c && c.host;
      const open = editing === e.id;
      return `<div class="dev${open ? ' open' : ''}" data-id="${e.id}">
        <button class="dev-head" data-toggle="${e.id}">
          <span class="dev-name">${esc(e.name)}<small>${e.kind}</small></span>
          <span class="dev-state${on ? ' ok' : ''}">${on ? esc(c.host) : 'לא מחובר'}</span>
        </button>
        ${open ? `<div class="dev-form">
          <div class="set-row two">
            <div><label class="set-label">סוג חיבור</label><select class="in" data-f="driver"><option value="shelly" selected>Shelly (מקומי)</option></select></div>
            <div><label class="set-label">דור</label><select class="in" data-f="gen">
              ${[['auto', 'זיהוי אוטומטי'], ['2', 'דור 2 ומעלה (Plus / Pro)'], ['1', 'דור 1']].map(([v, t]) => `<option value="${v}"${String((c && c.gen) || 'auto') === v ? ' selected' : ''}>${t}</option>`).join('')}
            </select></div>
          </div>
          <div class="set-row two">
            <div><label class="set-label">כתובת IP</label><input class="in ltr" data-f="host" inputmode="decimal" placeholder="192.168.1.50" value="${esc((c && c.host) || '')}" autocomplete="off"></div>
            <div><label class="set-label">ערוץ</label><input class="in ltr" data-f="channel" type="number" min="0" max="7" value="${esc(c && c.channel != null ? c.channel : 0)}"></div>
          </div>
          <div class="set-row two">
            <div><label class="set-label">שם משתמש (אם יש סיסמה)</label><input class="in ltr" data-f="user" value="${esc((c && c.user) || '')}" autocomplete="off"></div>
            <div><label class="set-label">סיסמה</label><input class="in ltr" data-f="pass" type="password" value="${esc((c && c.pass) || '')}" autocomplete="new-password"></div>
          </div>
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
      <div class="set-note">הכתובות והסיסמאות נשמרות רק בטאבלט הזה, ולא עולות ל-GitHub. השליטה האמיתית במכשירים תתחבר אחרי שנגדיר את הרכיבים. מיזוג יתווסף בהמשך.</div>`;

    el.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = () => { editing = editing === b.dataset.toggle ? null : b.dataset.toggle; Widgets.refresh('set-devices'); });
    const form = () => {
      const box = $('.dev.open', el); if (!box) return null;
      const v = (f) => box.querySelector(`[data-f="${f}"]`).value;
      return { id: box.dataset.id, box, cfg: { driver: v('driver'), gen: v('gen'), host: v('host').trim(), channel: +v('channel') || 0, user: v('user').trim(), pass: v('pass') } };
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

  /* ---------- 5. data: backup / restore / reset ---------- */
  reg('set-data', 5, (el) => {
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
        if (k && k.startsWith('unica.')) out[k] = localStorage.getItem(k);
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
        const keys = Object.keys(o).filter((k) => k.startsWith('unica.'));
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
  reg('set-about', 6, (el) => {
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
