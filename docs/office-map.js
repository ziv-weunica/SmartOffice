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
    { id: 'office3', x: 22, y: 612, w: 283, h: 374, group: 'office3', ac: ['office3'], bulbs: [[.3, .42], [.7, .42]], lab: [.5, .08], acAt: [[.5, .3]] },
    { id: 'common', x: 322, y: 128, w: 316, h: 580, group: 'common', ac: ['main'], bulbs: [[.3, .24], [.7, .24]], lab: [.5, .42], acAt: [[.5, .6]] },
    { id: 'kitchenette', x: 660, y: 128, w: 305, h: 222, group: 'kitchenette', ac: ['main'], bulbs: [[.28, .7], [.72, .7]], lab: [.45, .32], acAt: [] },
    { id: 'office4', x: 660, y: 356, w: 305, h: 630, group: 'office4', ac: ['office4', 'office5'], bulbs: [[.5, .27], [.5, .76]], lab: [.5, .06], acAt: [[.2, .17], [.2, .62]] },
    { id: 'meeting', x: 322, y: 716, w: 316, h: 270, group: 'meeting', ac: ['meeting'], bulbs: [[.18, .52], [.82, .52]], lab: [.5, .1], acAt: [[.5, .92]] }
  ];
  const SX = 1.4;                                       // the plan is drawn wider than the real proportions so it can fill the screen
  ROOMS.forEach((r) => { r.x *= SX; r.w *= SX; });
  const X = (x) => x * SX;
  const BULB = 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z';
  const FLAKE = 'M12 2v20M4.2 7l15.6 10M19.8 7 4.2 17';
  let selected = 'office1';

  const roomName = (r) => r.label || (r.group ? home.get(`groups.lights.${r.group}.name`) : r.id);
  const lightIds = (r) => (r.group ? home.keys('lights').filter((k) => home.get(`lights.${k}.group`) === r.group) : []);
  const switchEl = (on, attrs = '') => `<button class="switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" ${attrs}><span></span></button>`;
  const pill = (name, on, attr) => `<div class="master-pill${on ? ' on' : ''}"><div><b>${esc(name)}</b><small>${on ? 'ההזנה מחוברת' : 'ההזנה מנותקת'}</small></div>${switchEl(on, `${attr} aria-label="${esc(name)}"`)}</div>`;

  function planSvg() {
    const lp = home.get('power.lights.on'), cp = home.get('power.climate.on');
    const R = (x, y, w, h) => `<rect x="${X(x)}" y="${y}" width="${w * SX}" height="${h}"/>`;
    const C = (cx, cy, r) => `<circle cx="${X(cx)}" cy="${cy}" r="${r}"/>`;
    const furn = '<g class="mp-furn">' +
      /* office 1 + 2: long desks with two chairs */
      R(118, 150, 70, 190) + C(215, 190, 26) + C(215, 305, 26) +
      R(118, 394, 70, 190) + C(215, 435, 26) + C(215, 545, 26) +
      /* office 3: facing desks */
      R(92, 805, 150, 150) + C(60, 860, 24) + C(274, 860, 24) +
      /* office 4: two desk islands */
      R(775, 385, 105, 255) + C(745, 450, 24) + C(745, 575, 24) + C(910, 450, 24) + C(910, 575, 24) +
      R(775, 715, 105, 255) + C(745, 780, 24) + C(745, 905, 24) + C(910, 780, 24) + C(910, 905, 24) +
      /* meeting room: round table + six chairs (kept round) */
      C(480, 850, 62) + [0, 60, 120, 180, 240, 300].map((a) => `<circle cx="${X(480) + 100 * Math.sin(a * Math.PI / 180)}" cy="${850 - 100 * Math.cos(a * Math.PI / 180)}" r="22"/>`).join('') +
      /* kitchenette counter + stools */
      R(668, 136, 292, 50) + C(915, 232, 22) + C(915, 282, 22) +
      /* doors: hinge position follows the wide plan, the swing keeps its real size */
      `<path d="M${X(305)} 215 H${X(305) - 65} A65 65 0 0 1 ${X(305)} 150"/><path d="M${X(305)} 600 H${X(305) - 65} A65 65 0 0 0 ${X(305)} 535"/><path d="M${X(305)} 705 H${X(305) - 65} A65 65 0 0 0 ${X(305)} 640"/>` +
      `<path d="M${X(660)} 255 H${X(660) + 65} A65 65 0 0 1 ${X(660)} 320"/><path d="M${X(660)} 600 H${X(660) + 65} A65 65 0 0 0 ${X(660)} 535"/><path d="M${X(362)} 716 V786 A70 70 0 0 0 ${X(362) + 70} 716"/>` +
      `<path d="M${X(432)} 128 V22 A106 106 0 0 1 ${X(432) + 106} 128"/></g>` +
      `<g class="mp-plant"><circle cx="${X(585)}" cy="150" r="20"/><circle cx="${X(585) + 25}" cy="172" r="16"/><circle cx="${X(585) - 20}" cy="176" r="15"/></g>`;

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

    return `<svg class="mp-svg" viewBox="3 12 1394 986" role="img" aria-label="מפת המשרד">
      <defs><radialGradient id="mp-glow"><stop offset="0" style="stop-color:var(--warm);stop-opacity:.55"/><stop offset="1" style="stop-color:var(--warm);stop-opacity:0"/></radialGradient></defs>
      <rect class="mp-shell" x="${X(10)}" y="112" width="${978 * SX}" height="880" rx="14"/>
      ${rooms}${furn}</svg>`;
  }

  function sidePanel() {
    const r = ROOMS.find((x) => x.id === selected) || ROOMS[0];
    const lp = home.get('power.lights.on');
    const ids = lightIds(r), count = ids.filter((k) => home.get(`lights.${k}.on`)).length;
    const body = r.group
      ? `<div class="lg-sw mp-lights">${ids.map((k) => {
          const d = home.get(`lights.${k}`);
          return `<button class="lbtn${d.on && lp ? ' on' : ''}" data-l="${k}" ${lp ? '' : 'disabled'}>${icon('bulb')}<span>${esc(d.name)}</span><em>${lp ? (d.on ? 'דלוק' : 'כבוי') : 'אין הזנה'}</em></button>`;
        }).join('')}</div>`
      : '<div class="mp-note">לחלל הזה אין מתגי תאורה מוגדרים.</div>';
    return `<div class="mp-sec"><div class="mp-room-head"><h3>${esc(roomName(r))}</h3><span>${r.group ? (lp ? `${count} מתוך ${ids.length} דולקים` : 'ההזנה מנותקת') : ''}</span></div>${body}</div>`;
  }

  /* renders the whole lighting card in map mode: big plan on one side, title / view switch / master / room switches on the other */
  function render(el, h, ui) {
    el.innerHTML = `<div class="map-body"><div class="map-plan">${planSvg()}</div>
      <div class="map-side"><div class="map-top"><div class="card-title">${icon('bulb')}<h2>תאורה</h2></div>${ui.seg}</div>${ui.master}${sidePanel()}</div></div>`;
    el.querySelectorAll('.mp-room').forEach((g) => g.onclick = () => { selected = g.dataset.room; Widgets.refresh('lights'); });
    el.querySelectorAll('[data-l]').forEach((b) => b.onclick = () => h.set(`lights.${b.dataset.l}.on`, !h.get(`lights.${b.dataset.l}.on`)));
  }
  window.unica.officeMap = { render, select(id) { if (ROOMS.some((r) => r.id === id)) { selected = id; Widgets.refresh('lights'); } }, rooms: ROOMS.map((r) => r.id) };
})();
