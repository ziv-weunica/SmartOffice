/* Unica Smart Office – interactive office map.
   A stylised floor plan of the office. Rooms glow when their lights are on, show their A/C status, and go dark when the
   master power feed is cut. Tap a room to control its light switches and A/C in the side panel. */
(function () {
  'use strict';
  const { Widgets, home, esc, icon } = window.unica;
  const NS = 'http://www.w3.org/2000/svg';

  /* room geometry (plan space 1000 x 1024, modelled on the real floor plan), light group, A/C zones, bulb / label / badge positions
     as fractions of the room. `ac` zone ids refer to home.climate. Office 4 is a long room with two A/C units (zones office4 + office5). */
  const ROOMS = [
    { id: 'office1', x: 22, y: 128, w: 283, h: 240, group: 'office1', ac: ['dev1'], bulbs: [[.3, .62], [.7, .62]], lab: [.5, .15], acAt: [[.5, .87]] },
    { id: 'office2', x: 22, y: 372, w: 283, h: 236, group: 'office2', ac: ['dev2'], bulbs: [[.3, .62], [.7, .62]], lab: [.5, .15], acAt: [[.5, .87]] },
    { id: 'office3', x: 22, y: 612, w: 283, h: 345, group: 'office3', ac: ['office3'], bulbs: [[.3, .42], [.7, .42]], lab: [.5, .08], acAt: [[.5, .3]] },
    { id: 'common', x: 322, y: 128, w: 316, h: 580, group: null, ac: ['main'], bulbs: [], lab: [.5, .42], acAt: [[.5, .56]], label: 'חלל משותף' },
    { id: 'kitchenette', x: 660, y: 128, w: 305, h: 222, group: 'kitchenette', ac: ['main'], bulbs: [[.28, .7], [.72, .7]], lab: [.45, .32], acAt: [] },
    { id: 'office4', x: 660, y: 356, w: 305, h: 630, group: 'office4', ac: ['office4', 'office5'], bulbs: [[.5, .27], [.5, .76]], lab: [.5, .06], acAt: [[.2, .17], [.2, .62]] },
    { id: 'meeting', x: 322, y: 716, w: 316, h: 270, group: 'meeting', ac: ['meeting'], bulbs: [[.18, .52], [.82, .52]], lab: [.5, .1], acAt: [[.5, .92]] }
  ];
  const BULB = 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z';
  const FLAKE = 'M12 2v20M4.2 7l15.6 10M19.8 7 4.2 17';
  let selected = 'office1';

  const roomName = (r) => r.label || (r.group ? home.get(`groups.lights.${r.group}.name`) : r.id);
  const lightIds = (r) => (r.group ? home.keys('lights').filter((k) => home.get(`lights.${k}.group`) === r.group) : []);
  const switchEl = (on, attrs = '') => `<button class="switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" ${attrs}><span></span></button>`;
  const pill = (name, on, attr) => `<div class="master-pill${on ? ' on' : ''}"><div><b>${esc(name)}</b><small>${on ? 'ההזנה מחוברת' : 'ההזנה מנותקת'}</small></div>${switchEl(on, `${attr} aria-label="${esc(name)}"`)}</div>`;

  function planSvg() {
    const lp = home.get('power.lights.on'), cp = home.get('power.climate.on');
    const furn = '<g class="mp-furn">' +
      /* office 1 + 2: long desks with two chairs */
      '<rect x="118" y="150" width="70" height="190"/><circle cx="215" cy="190" r="26"/><circle cx="215" cy="305" r="26"/>' +
      '<rect x="118" y="394" width="70" height="190"/><circle cx="215" cy="435" r="26"/><circle cx="215" cy="545" r="26"/>' +
      /* office 3: facing desks */
      '<rect x="92" y="805" width="150" height="130"/><circle cx="60" cy="860" r="24"/><circle cx="274" cy="860" r="24"/>' +
      /* office 4: two desk islands */
      '<rect x="775" y="385" width="105" height="255"/><circle cx="745" cy="450" r="24"/><circle cx="745" cy="575" r="24"/><circle cx="910" cy="450" r="24"/><circle cx="910" cy="575" r="24"/>' +
      '<rect x="775" y="715" width="105" height="255"/><circle cx="745" cy="780" r="24"/><circle cx="745" cy="905" r="24"/><circle cx="910" cy="780" r="24"/><circle cx="910" cy="905" r="24"/>' +
      /* meeting room: round table */
      '<circle cx="480" cy="850" r="62"/>' + [0, 60, 120, 180, 240, 300].map((a) => `<circle cx="${480 + 100 * Math.sin(a * Math.PI / 180)}" cy="${850 - 100 * Math.cos(a * Math.PI / 180)}" r="22"/>`).join('') +
      /* kitchenette counter + stools */
      '<rect x="668" y="136" width="292" height="50"/><circle cx="915" cy="232" r="22"/><circle cx="915" cy="282" r="22"/>' +
      /* doors */
      '<path d="M305 215 H240 A65 65 0 0 1 305 150"/><path d="M305 600 H240 A65 65 0 0 0 305 535"/><path d="M305 705 H240 A65 65 0 0 0 305 640"/>' +
      '<path d="M660 255 H725 A65 65 0 0 1 660 320"/><path d="M660 600 H725 A65 65 0 0 0 660 535"/><path d="M362 716 V786 A70 70 0 0 0 432 716"/>' +
      '<path d="M432 128 V22 A106 106 0 0 1 538 128"/></g>' +
      '<g class="mp-plant"><circle cx="585" cy="150" r="20"/><circle cx="610" cy="172" r="16"/><circle cx="565" cy="176" r="15"/></g>';

    const rooms = ROOMS.map((r) => {
      const ids = lightIds(r), on = ids.filter((k) => home.get(`lights.${k}.on`)).length;
      const lit = lp && on > 0;
      const cx = (f) => r.x + f * r.w, cy = (f) => r.y + f * r.h;
      const name = roomName(r), lw = Math.max(110, name.length * 24 + 46);
      const bulbs = r.bulbs.map(([fx, fy], i) => {
        const k = ids[i], isOn = k && lp && home.get(`lights.${k}.on`), x = cx(fx), y = cy(fy);
        return `<g class="mp-bulb${isOn ? ' on' : ''}${lp ? '' : ' dead'}" transform="translate(${x} ${y})">
          ${isOn ? '<circle class="mp-halo" r="86"/>' : ''}<circle class="mp-bdisc" r="30"/>
          <g transform="translate(-21 -21) scale(1.75)"><path d="${BULB}"/></g></g>`;
      }).join('');
      const badges = r.acAt.map(([fx, fy], i) => {
        const z = r.ac[i]; if (!z) return '';
        const d = home.get(`climate.${z}`), live = cp && d.on, x = cx(fx), y = cy(fy);
        return `<g class="mp-ac${live ? ' on' : ''}${cp ? '' : ' dead'}" transform="translate(${x} ${y})">
          <rect x="-62" y="-27" width="124" height="54" rx="27"/>
          <g transform="translate(-52 -17) scale(1.4)"><path d="${FLAKE}"/></g>
          <text x="14" y="9" text-anchor="middle">${live ? d.temp + '°' : cp ? 'כבוי' : '—'}</text></g>`;
      }).join('');
      return `<g class="mp-room${selected === r.id ? ' sel' : ''}${lit ? ' lit' : ''}${r.group && !lp ? ' nopow' : ''}" data-room="${r.id}">
        <rect class="mp-fill" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="10"/>
        ${lit ? `<rect class="mp-tint" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="10" style="opacity:${on >= 2 ? .34 : .2}"/>` : ''}
        ${bulbs}${badges}
        <g transform="translate(${cx(r.lab[0])} ${cy(r.lab[1])})" class="mp-lab"><rect x="${-lw / 2}" y="-27" width="${lw}" height="54" rx="14"/><text y="13" text-anchor="middle">${esc(name)}</text></g>
      </g>`;
    }).join('');

    return `<svg class="mp-svg" viewBox="0 4 1000 1000" role="img" aria-label="מפת המשרד">
      <defs><radialGradient id="mp-glow"><stop offset="0" style="stop-color:var(--warm);stop-opacity:.55"/><stop offset="1" style="stop-color:var(--warm);stop-opacity:0"/></radialGradient></defs>
      <rect class="mp-shell" x="10" y="112" width="978" height="880" rx="14"/>
      ${rooms}${furn}</svg>`;
  }

  function sidePanel() {
    const r = ROOMS.find((x) => x.id === selected) || ROOMS[0];
    const lp = home.get('power.lights.on'), cp = home.get('power.climate.on');
    const ids = lightIds(r);
    const lights = r.group ? `<div class="mp-sec"><div class="mp-h">תאורה</div><div class="lg-sw">${ids.map((k) => {
      const d = home.get(`lights.${k}`);
      return `<button class="lbtn${d.on && lp ? ' on' : ''}" data-l="${k}" ${lp ? '' : 'disabled'}>${icon('bulb')}<span>${esc(d.name)}</span><em>${lp ? (d.on ? 'דלוק' : 'כבוי') : 'אין הזנה'}</em></button>`;
    }).join('')}</div></div>` : '<div class="mp-note">לחלל הזה אין מתגי תאורה מוגדרים.</div>';
    const ac = r.ac.map((z) => {
      const d = home.get(`climate.${z}`), live = d.on && cp;
      return `<div class="zone${live ? ' active' : ''}" data-zone="${z}">
        <div class="zone-top"><span class="row-name">${esc(d.name)}</span>${switchEl(live, `aria-label="${esc(d.name)}" ${cp ? '' : 'disabled'}`)}</div>
        <div class="temp"><button class="round" data-d="-1" ${live ? '' : 'disabled'}>${icon('minus')}</button>
          <div class="temp-val"><b>${d.temp}</b><small>°C</small></div>
          <button class="round" data-d="1" ${live ? '' : 'disabled'}>${icon('plus')}</button></div></div>`;
    }).join('');
    const count = ids.filter((k) => home.get(`lights.${k}.on`)).length;
    return `<div class="mp-room-head"><h3>${esc(roomName(r))}</h3><span>${r.group ? (lp ? `${count} מתוך ${ids.length} דולקים` : 'ההזנה לתאורה מנותקת') : ''}</span></div>
      ${lights}<div class="mp-sec"><div class="mp-h">מיזוג</div><div class="mp-ac-list">${ac}</div></div>`;
  }

  Widgets.register({
    id: 'map', page: 'map', pageLabel: 'מפה', pageIcon: 'map', fill: true, size: 12, order: 1,
    render(el, h) {
      const lp = h.get('power.lights.on'), cp = h.get('power.climate.on');
      el.innerHTML = `<div class="card-head"><div class="card-title">${icon('map')}<h2>מפת המשרד</h2></div>
          <div class="head-tools">${pill(h.get('power.lights.name'), lp, 'data-pl')}${pill(h.get('power.climate.name'), cp, 'data-pc')}</div></div>
        <div class="map-body"><div class="map-plan">${planSvg()}</div><div class="map-side">${sidePanel()}</div></div>`;
      el.querySelector('[data-pl]').onclick = () => h.power('lights', !lp);
      el.querySelector('[data-pc]').onclick = () => h.power('climate', !cp);
      el.querySelectorAll('.mp-room').forEach((g) => g.onclick = () => { selected = g.dataset.room; Widgets.refresh('map'); });
      el.querySelectorAll('[data-l]').forEach((b) => b.onclick = () => h.set(`lights.${b.dataset.l}.on`, !h.get(`lights.${b.dataset.l}.on`)));
      el.querySelectorAll('.zone').forEach((zn) => {
        const z = zn.dataset.zone;
        zn.querySelector('.switch').onclick = () => h.set(`climate.${z}.on`, !h.get(`climate.${z}.on`));
        zn.querySelectorAll('[data-d]').forEach((b) => b.onclick = () => h.set(`climate.${z}.temp`, Math.min(30, Math.max(16, h.get(`climate.${z}.temp`) + +b.dataset.d))));
      });
    }
  });
  window.unica.officeMap = { select(id) { if (ROOMS.some((r) => r.id === id)) { selected = id; Widgets.refresh('map'); } }, rooms: ROOMS.map((r) => r.id) };
})();
