'use strict';

const POLL_MS = 20000;
const $ = (id) => document.getElementById(id);

const state = {
  cfg: { home: null, staleMinutes: 30, trackHours: 6 },
  hours: Number(localStorage.getItem('hours')) || 6,
  user: null,
  device: null,
  points: [],
  fitted: false,
};

// ---------- carte ----------
const map = L.map('map', { zoomControl: true }).setView([46.6, 2.4], 6);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; contributeurs OpenStreetMap',
}).addTo(map);

const trackLine = L.polyline([], { color: '#2563eb', weight: 3, opacity: 0.7 }).addTo(map);
const accCircle = L.circle([0, 0], { radius: 0, color: '#2563eb', weight: 1, fillOpacity: 0.12 });
const marker = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 2, fillColor: '#2563eb', fillOpacity: 1 });
const selMarker = L.circleMarker([0, 0], { radius: 6, color: '#f59e0b', weight: 3, fillOpacity: 0 });

// ---------- format ----------
const fmtTime = (tst) =>
  new Date(tst * 1000).toLocaleString('fr-FR', { hour: '2-digit', minute: '2-digit' });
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

// ---------- appareils ----------
async function loadDevices() {
  const list = await get('api/devices');
  const sel = $('device');
  const saved = localStorage.getItem('device');
  sel.innerHTML = list.length
    ? list.map((d) => {
        const v = `${d.user}|${d.device}`;
        return `<option value="${esc(v)}">${esc(d.user)} / ${esc(d.device)}</option>`;
      }).join('')
    : '<option value="">Aucun appareil</option>';
  sel.hidden = list.length <= 1;
  const pick = list.find((d) => `${d.user}|${d.device}` === saved) ?? list[0];
  if (pick) {
    sel.value = `${pick.user}|${pick.device}`;
    state.user = pick.user;
    state.device = pick.device;
  }
}

$('device').addEventListener('change', (e) => {
  const [u, d] = e.target.value.split('|');
  state.user = u;
  state.device = d;
  state.fitted = false;
  localStorage.setItem('device', e.target.value);
  refresh();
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

// ---------- rendu ----------
function renderLast(last) {
  const box = $('status');
  if (!last) {
    $('seen').textContent = 'Aucune position reçue pour l\'instant';
    box.classList.remove('stale');
    return;
  }
  $('seen').textContent = `Vu ${fmtAgo(last.age_s)} · ${fmtDateTime(last.tst)}`;
  box.classList.toggle('stale', last.stale);
  if (last.stale) $('seen').textContent = `⚠ Position ancienne : vu ${fmtAgo(last.age_s)}`;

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

  const ll = [last.lat, last.lon];
  marker.setLatLng(ll).addTo(map);
  marker.setStyle({ fillColor: last.stale ? '#dc2626' : '#2563eb' });
  accCircle.setLatLng(ll).setRadius(last.acc || 0).addTo(map);
  marker.bindPopup(
    `<b>${esc(fmtDateTime(last.tst))}</b><br>` +
      `Batterie : ${fmtBatt(last.batt)}<br>Vitesse : ${fmtVel(last.vel)}<br>Précision : ${fmtAcc(last.acc)}`,
  );
}

function renderTrack(points, last) {
  state.points = points;
  trackLine.setLatLngs(points.map((p) => [p.lat, p.lon]));
  if (!state.fitted) {
    if (points.length > 1) map.fitBounds(trackLine.getBounds(), { padding: [30, 30], maxZoom: 17 });
    else if (last) map.setView([last.lat, last.lon], 16);
    if (last) state.fitted = true;
  }

  $('count').textContent = points.length ? `(${points.length} point${points.length > 1 ? "s" : ""})` : '';
  const ul = $('history');
  if (!points.length) {
    ul.innerHTML = '<li class="muted">Aucune position sur la période</li>';
    return;
  }
  let html = '';
  let day = '';
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i];
    const d = fmtDay(p.tst);
    if (d !== day) {
      day = d;
      html += `<li class="muted small" style="cursor:default;grid-template-columns:1fr">${esc(d)}</li>`;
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
    ? events.map((e) =>
        `<li><span class="t">${esc(fmtDateTime(e.tst))}</span><span class="d"></span>` +
        `<span class="${e.event === 'enter' ? 'ok' : 'warn'}">${e.event === 'enter' ? 'Arrivée' : 'Départ'}</span></li>`,
      ).join('')
    : '<li class="muted">Aucun mouvement sur la période</li>';
}

// ---------- boucle ----------
let busy = false;
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    if (!state.device) await loadDevices();
    const sel = { user: state.user, device: state.device };
    const since = Math.floor(Date.now() / 1000) - state.hours * 3600;
    const [last, points, events] = await Promise.all([
      get('api/last', sel),
      get('api/track', { ...sel, since }),
      state.cfg.home ? get('api/zone-events', { ...sel, since }) : Promise.resolve([]),
    ]);
    renderLast(last);
    renderTrack(points, last);
    renderBattery(points);
    renderZone(events);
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
