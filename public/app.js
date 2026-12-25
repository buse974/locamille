'use strict';

const POLL_MS = 20000;
const DEFAULT_COLOR = '#6b7280';
const $ = (id) => document.getElementById(id);

const state = {
  cfg: { home: null, staleMinutes: 30, trackHours: 6 },
  hours: Number(localStorage.getItem('hours')) || 6,
  devices: [],
  sel: localStorage.getItem('sel'), // "user|device"
  points: [],
  fitted: false,
  snoozed: new Set(JSON.parse(sessionStorage.getItem('snoozed') || '[]')),
  naming: null, // appareil en cours de nommage
};

const keyOf = (d) => `${d.user}|${d.device}`;
const selected = () => state.devices.find((d) => keyOf(d) === state.sel) ?? null;
const nameOf = (d) => d.label || `Nouveau : ${d.device}`;
const colorOf = (d) => d.color || DEFAULT_COLOR;

// ---------- carte ----------
const map = L.map('map', { zoomControl: true }).setView([46.6, 2.4], 6);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; contributeurs OpenStreetMap',
}).addTo(map);

const trackLine = L.polyline([], { weight: 3, opacity: 0.75 }).addTo(map);
const accCircle = L.circle([0, 0], { radius: 0, weight: 1, fillOpacity: 0.12 });
const selMarker = L.circleMarker([0, 0], { radius: 6, color: '#f59e0b', weight: 3, fillOpacity: 0 });
const devLayers = new Map(); // key -> circleMarker

// ---------- format ----------
const fmtTime = (tst) => new Date(tst * 1000).toLocaleString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fmtDateTime = (tst) =>
  new Date(tst * 1000).toLocaleString('fr-FR', {
    weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
const fmtDay = (tst) =>
  new Date(tst * 1000).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

function fmtAgo(s) {
  if (s < 60) return 'à l\'instant';
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h ${String(m % 60).padStart(2, '0')}`;
  const d = Math.floor(h / 24);
  return `il y a ${d} j ${h % 24} h`;
}
const battClass = (b) => (b == null ? '' : b <= 15 ? 'bad' : b <= 30 ? 'warn' : 'ok');
const fmtBatt = (b) => (b == null ? '–' : `${b} %`);
const fmtVel = (v) => (v == null ? '–' : `${Math.round(v)} km/h`);
const fmtAcc = (a) => (a == null ? '–' : `± ${Math.round(a)} m`);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function get(path, params = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null));
  const r = await fetch(`${path}?${qs}`, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`${path} : HTTP ${r.status}`);
  return r.json();
}

async function post(path, body) {
  const r = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${path} : HTTP ${r.status}`);
  return r.json();
}

// ---------- téléphones ----------
function renderDevices() {
  const ul = $('devices');
  if (!state.devices.length) {
    ul.innerHTML = '<li class="muted" style="cursor:default;grid-template-columns:1fr">Aucun téléphone pour l\'instant</li>';
  } else {
    ul.innerHTML = state.devices
      .map((d) => {
        const sub = d.stale ? `<span class="bad">⚠ ${fmtAgo(d.age_s)}</span>` : fmtAgo(d.age_s);
        const home = state.cfg.home ? ` · ${d.at_home ? 'maison' : 'absent'}` : '';
        return (
          `<li data-k="${esc(keyOf(d))}" class="${keyOf(d) === state.sel ? 'sel' : ''}">` +
          `<span class="dot" style="background:${esc(colorOf(d))}"></span>` +
          `<span><span class="name">${esc(nameOf(d))}</span>${d.label ? '' : '<span class="new">à nommer</span>'}` +
          `<br><span class="sub">${sub}${home}</span></span>` +
          `<span class="right ${battClass(d.batt)}">${fmtBatt(d.batt)}</span></li>`
        );
      })
      .join('');
  }

  // Marqueurs : un par téléphone, nom affiché en permanence.
  const seen = new Set();
  for (const d of state.devices) {
    const k = keyOf(d);
    seen.add(k);
    const c = d.stale ? '#dc2626' : colorOf(d);
    let m = devLayers.get(k);
    if (!m) {
      m = L.circleMarker([d.lat, d.lon], { radius: 8, color: '#fff', weight: 2, fillOpacity: 1 }).addTo(map);
      m.bindTooltip('', { permanent: true, direction: 'top', offset: [0, -8], className: 'dev-label' });
      m.on('click', () => select(k));
      devLayers.set(k, m);
    }
    m.setLatLng([d.lat, d.lon]).setStyle({ fillColor: c });
    m.setTooltipContent(esc(nameOf(d)));
    const el = m.getTooltip().getElement();
    if (el) el.style.color = colorOf(d);
  }
  for (const [k, m] of devLayers) {
    if (!seen.has(k)) {
      m.remove();
      devLayers.delete(k);
    }
  }
}

$('devices').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-k]');
  if (li) select(li.dataset.k);
});

function select(k) {
  if (k === state.sel) return;
  state.sel = k;
  state.fitted = false;
  localStorage.setItem('sel', k);
  map.removeLayer(selMarker);
  refresh();
}

// ---------- nommage ----------
const dlg = $('namer');

function openNamer(d, isNew) {
  state.naming = d;
  $('namer-title').textContent = isNew ? '📱 Nouveau téléphone détecté' : '✏️ Renommer le téléphone';
  $('namer-info').textContent =
    `Compte « ${d.user} », appareil « ${d.device} » · premier envoi ${fmtDateTime(d.first_tst ?? d.tst)}`;
  $('namer-input').value = d.label || '';
  $('namer-later').textContent = isNew ? 'Plus tard' : 'Annuler';
  dlg.showModal();
  $('namer-input').focus();
}

function maybeAskName() {
  if (dlg.open) return;
  const d = state.devices.find((x) => !x.label && !state.snoozed.has(keyOf(x)));
  if (d) openNamer(d, true);
}

$('namer-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = state.naming;
  const label = $('namer-input').value.trim();
  if (!d || !label) return;
  try {
    const saved = await post('api/devices/label', { user: d.user, device: d.device, label });
    Object.assign(d, saved);
    dlg.close();
    if (!state.sel) state.sel = keyOf(d);
    renderDevices();
    refresh();
  } catch (err) {
    alert(`Impossible d'enregistrer : ${err.message}`);
  }
});

$('namer-later').addEventListener('click', () => {
  const d = state.naming;
  if (d && !d.label) {
    state.snoozed.add(keyOf(d));
    sessionStorage.setItem('snoozed', JSON.stringify([...state.snoozed]));
  }
  dlg.close();
  setTimeout(maybeAskName, 300); // d'autres téléphones à nommer ?
});

$('rename').addEventListener('click', () => {
  const d = selected();
  if (d) openNamer(d, !d.label);
});

// ---------- période ----------
function setPeriod(h) {
  state.hours = h;
  localStorage.setItem('hours', h);
  document.querySelectorAll('#period button').forEach((b) => b.classList.toggle('active', Number(b.dataset.h) === h));
}
document.querySelectorAll('#period button').forEach((b) =>
  b.addEventListener('click', () => {
    setPeriod(Number(b.dataset.h));
    state.fitted = false;
    refresh();
  }),
);

// ---------- appareil sélectionné ----------
function renderLast(d, last) {
  const box = $('status');
  $('sel-name').textContent = d ? nameOf(d) : '–';
  $('rename').hidden = !d;
  if (!last) {
    $('seen').textContent = 'Aucune position reçue pour l\'instant';
    box.classList.remove('stale');
    map.removeLayer(accCircle);
    return;
  }
  $('seen').textContent = last.stale
    ? `⚠ Position ancienne : vu ${fmtAgo(last.age_s)}`
    : `Vu ${fmtAgo(last.age_s)} · ${fmtDateTime(last.tst)}`;
  box.classList.toggle('stale', last.stale);

  const b = $('batt');
  b.textContent = fmtBatt(last.batt);
  b.className = battClass(last.batt);
  $('vel').textContent = fmtVel(last.vel);
  $('acc').textContent = fmtAcc(last.acc);

  if (state.cfg.home) {
    $('home-box').hidden = false;
    const h = $('home');
    h.textContent = last.at_home ? 'À la maison' : `Absent (${(last.home_distance_m / 1000).toFixed(1)} km)`;
    h.className = last.at_home ? 'ok' : '';
  }

  const c = colorOf(d);
  accCircle.setLatLng([last.lat, last.lon]).setRadius(last.acc || 0).setStyle({ color: c }).addTo(map);
  devLayers.get(keyOf(d))?.bindPopup(
    `<b>${esc(nameOf(d))}</b><br>${esc(fmtDateTime(last.tst))}<br>` +
      `Batterie : ${fmtBatt(last.batt)}<br>Vitesse : ${fmtVel(last.vel)}<br>Précision : ${fmtAcc(last.acc)}`,
  );
}

function fitAll() {
  const pts = state.devices.map((d) => [d.lat, d.lon]);
  if (pts.length > 1) map.fitBounds(pts, { padding: [40, 40], maxZoom: 16 });
  else if (pts.length === 1) map.setView(pts[0], 16);
}

function renderTrack(d, points) {
  state.points = points;
  trackLine.setLatLngs(points.map((p) => [p.lat, p.lon])).setStyle({ color: d ? colorOf(d) : DEFAULT_COLOR });
  if (!state.fitted && d) {
    if (points.length > 1) map.fitBounds(trackLine.getBounds(), { padding: [30, 30], maxZoom: 17 });
    else map.setView([d.lat, d.lon], 16);
    state.fitted = true;
  }

  $('count').textContent = points.length ? `(${points.length} point${points.length > 1 ? 's' : ''})` : '';
  const ul = $('history');
  if (!points.length) {
    ul.innerHTML = '<li class="muted">Aucune position sur la période</li>';
    return;
  }
  let html = '';
  let day = '';
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i];
    const dd = fmtDay(p.tst);
    if (dd !== day) {
      day = dd;
      html += `<li class="muted small" style="cursor:default;grid-template-columns:1fr">${esc(dd)}</li>`;
    }
    html +=
      `<li data-i="${i}"><span class="t">${fmtTime(p.tst)}</span>` +
      `<span class="d">${fmtVel(p.vel)} · ${fmtAcc(p.acc)}</span>` +
      `<span class="${battClass(p.batt)}">${fmtBatt(p.batt)}</span></li>`;
  }
  ul.innerHTML = html;
}

$('history').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-i]');
  if (!li) return;
  const p = state.points[Number(li.dataset.i)];
  document.querySelectorAll('#history li.sel').forEach((x) => x.classList.remove('sel'));
  li.classList.add('sel');
  selMarker
    .setLatLng([p.lat, p.lon])
    .addTo(map)
    .bindPopup(`<b>${esc(fmtDateTime(p.tst))}</b><br>Batterie : ${fmtBatt(p.batt)}<br>Vitesse : ${fmtVel(p.vel)}`)
    .openPopup();
  map.setView([p.lat, p.lon], Math.max(map.getZoom(), 16));
});

function renderBattery(points) {
  const svg = $('battchart');
  const pts = points.filter((p) => p.batt != null);
  if (pts.length < 2) {
    svg.innerHTML = '<text x="150" y="44" text-anchor="middle" font-size="11" fill="#6b7280">Pas assez de données</text>';
    $('battrange').textContent = '';
    return;
  }
  const W = 300, H = 80, pad = 4;
  const t0 = pts[0].tst, t1 = pts[pts.length - 1].tst || t0 + 1;
  const x = (t) => pad + ((t - t0) / Math.max(1, t1 - t0)) * (W - 2 * pad);
  const y = (b) => pad + (1 - b / 100) * (H - 2 * pad);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.tst).toFixed(1)},${y(p.batt).toFixed(1)}`).join(' ');
  const area = `${d} L${x(t1).toFixed(1)},${H - pad} L${x(t0).toFixed(1)},${H - pad} Z`;
  svg.innerHTML =
    [20, 50, 80].map((v) => `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="#e5e7eb" stroke-width="1"/>`).join('') +
    `<line x1="0" x2="${W}" y1="${y(15)}" y2="${y(15)}" stroke="#fca5a5" stroke-dasharray="3 3" stroke-width="1"/>` +
    `<path d="${area}" fill="#16a34a" fill-opacity=".12"/>` +
    `<path d="${d}" fill="none" stroke="#16a34a" stroke-width="1.8" vector-effect="non-scaling-stroke"/>`;
  const bs = pts.map((p) => p.batt);
  $('battrange').textContent =
    `${fmtTime(t0)} → ${fmtTime(t1)} · min ${Math.min(...bs)} % · max ${Math.max(...bs)} % · actuel ${bs[bs.length - 1]} %`;
}

function renderZone(events) {
  if (!state.cfg.home) return;
  $('zone-card').hidden = false;
  $('zone').innerHTML = events.length
    ? events
        .map(
          (e) =>
            `<li><span class="t">${esc(fmtDateTime(e.tst))}</span><span class="d"></span>` +
            `<span class="${e.event === 'enter' ? 'ok' : 'warn'}">${e.event === 'enter' ? 'Arrivée' : 'Départ'}</span></li>`,
        )
        .join('')
    : '<li class="muted">Aucun mouvement sur la période</li>';
}

// ---------- boucle ----------
let busy = false;
let firstLoad = true;
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    state.devices = await get('api/devices');
    if (!selected()) state.sel = state.devices[0] ? keyOf(state.devices[0]) : null;
    renderDevices();
    if (firstLoad && state.devices.length > 1) {
      fitAll();
      state.fitted = true;
    }
    firstLoad = false;

    const d = selected();
    if (d) {
      const sel = { user: d.user, device: d.device };
      const since = Math.floor(Date.now() / 1000) - state.hours * 3600;
      const [last, points, events] = await Promise.all([
        get('api/last', sel),
        get('api/track', { ...sel, since }),
        state.cfg.home ? get('api/zone-events', { ...sel, since }) : Promise.resolve([]),
      ]);
      renderLast(d, last);
      renderTrack(d, points);
      renderBattery(points);
      renderZone(events);
    } else {
      renderLast(null, null);
      renderTrack(null, []);
      renderBattery([]);
    }
    maybeAskName();
  } catch (err) {
    console.error(err);
    $('seen').textContent = `Erreur de chargement (${err.message})`;
  } finally {
    busy = false;
  }
}

(async function init() {
  setPeriod(state.hours);
  try {
    state.cfg = await get('api/config');
    if (state.cfg.home) {
      const { lat, lon, radius } = state.cfg.home;
      L.circle([lat, lon], { radius, color: '#16a34a', weight: 1, dashArray: '4 4', fillOpacity: 0.06 })
        .bindTooltip('Maison')
        .addTo(map);
    }
  } catch (err) {
    console.error(err);
  }
  await refresh();
  setInterval(refresh, POLL_MS);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refresh());
})();
