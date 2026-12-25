'use strict';

/* =========================================================================
   locamille — carte familiale
   ========================================================================= */

const POLL_MS = 20000;
const TIMELINE_MS = 60000;
const DEFAULT_COLOR = '#5B6B7C';
const PLACE_ICONS = ['🏠', '🏫', '⚽', '🎵', '🏢', '🛒', '👵', '🏥', '🏖️', '📍'];
const MODE = {
  walk: { icon: '🚶', label: 'À pied' },
  bike: { icon: '🚲', label: 'Vélo ou trottinette' },
  vehicle: { icon: '🚗', label: 'En véhicule' },
};
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);

const state = {
  devices: [],
  sel: localStorage.getItem('sel'),
  places: [],
  settings: null,
  day: 0, // 0 = aujourd'hui, -1 = hier…
  tl: null,
  tlKey: '',
  tlAt: 0,
  snoozed: new Set(JSON.parse(sessionStorage.getItem('snoozed') || '[]')),
  naming: null,
  asked: new Map(), // key -> requested_at, pour détecter la réponse
  fittedFor: null,
};

const keyOf = (d) => `${d.user}|${d.device}`;
const selected = () => state.devices.find((d) => keyOf(d) === state.sel) ?? null;
const nameOf = (d) => d.label || d.device;
const colorOf = (d) => d.color || DEFAULT_COLOR;
const initial = (d) => (nameOf(d).trim()[0] || '?').toUpperCase();

/* ---------- format ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hm = (tst) => new Date(tst * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const nowS = () => Math.floor(Date.now() / 1000);

function dur(s) {
  s = Math.max(0, Math.round(s));
  const m = Math.round(s / 60);
  if (m < 1) return 'moins d\'une minute';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${String(m % 60).padStart(2, '0')}` : `${h} h`;
}
function ago(s) {
  if (s < 60) return 'à l\'instant';
  return `il y a ${dur(s)}`;
}
function dist(m) {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} km`;
}
const battLevel = (b) => (b == null ? '' : b <= 15 ? 'bad' : b <= 30 ? 'warn' : 'ok');

function dayBounds(offset) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  const from = Math.floor(d.getTime() / 1000);
  d.setDate(d.getDate() + 1);
  return { from, to: Math.floor(d.getTime() / 1000) };
}
function dayTitle(offset) {
  if (offset === 0) return 'Aujourd\'hui';
  if (offset === -1) return 'Hier';
  const { from } = dayBounds(offset);
  const s = new Date(from * 1000).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  return s[0].toUpperCase() + s.slice(1);
}

/* ---------- API ---------- */
async function api(method, path, body) {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return r.status === 204 ? null : r.json();
}
const get = (path, params) => {
  const qs = params ? `?${new URLSearchParams(Object.entries(params).filter(([, v]) => v != null))}` : '';
  return api('GET', path + qs);
};

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3200);
}

/* =========================================================================
   Carte
   ========================================================================= */
const map = L.map('map', { zoomControl: false, preferCanvas: true, attributionControl: true }).setView([46.6, 2.4], 6);
// Tuiles OpenStreetMap ; le thème sombre est obtenu par un filtre CSS sur la couche.
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  className: 'osm-tiles',
  attribution: '&copy; contributeurs OpenStreetMap',
}).addTo(map);

const placesLayer = L.layerGroup().addTo(map);
const dayLayer = L.layerGroup().addTo(map);
const accCircle = L.circle([0, 0], { radius: 0, weight: 1, fillOpacity: 0.1, interactive: false });
const pins = new Map(); // key -> marker

// Espace occupé par le panneau, pour que les recadrages ne cachent rien dessous.
function fitPadding() {
  const sheet = $('sheet');
  if (innerWidth >= 900) return { paddingTopLeft: [sheet.offsetWidth + 40, 40], paddingBottomRight: [70, 40] };
  const visible = sheet.offsetHeight;
  return { paddingTopLeft: [40, 70], paddingBottomRight: [70, Math.min(visible, innerHeight * 0.6) + 30] };
}
function fit(bounds, maxZoom = 17) {
  if (!bounds) return;
  map.fitBounds(bounds, { ...fitPadding(), maxZoom, animate: !reduceMotion });
}
function focusPoint(latlng, zoom = 16) {
  fit(L.latLngBounds([latlng, latlng]), zoom);
}

function animateTo(marker, to) {
  const from = marker.getLatLng();
  if (reduceMotion || from.distanceTo(to) > 5000 || from.equals(to)) return marker.setLatLng(to);
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 900);
    const e = 1 - (1 - k) ** 3;
    marker.setLatLng([from.lat + (to[0] - from.lat) * e, from.lng + (to[1] - from.lng) * e]);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function pinIcon(d) {
  const moving = !d.stale && d.vel != null && d.vel >= 4;
  const cls = ['pin', keyOf(d) === state.sel && 'sel', d.stale && 'stale', moving && 'moving'].filter(Boolean).join(' ');
  return L.divIcon({
    className: '',
    iconSize: [0, 0],
    html: `<div class="${cls}" style="--c:${esc(colorOf(d))}"><span class="av">${esc(initial(d))}</span><span class="tag">${esc(nameOf(d))}</span></div>`,
  });
}

function renderPins() {
  const seen = new Set();
  for (const d of state.devices) {
    const k = keyOf(d);
    seen.add(k);
    let m = pins.get(k);
    if (!m) {
      m = L.marker([d.lat, d.lon], { icon: pinIcon(d), keyboard: false, zIndexOffset: 1000 }).addTo(map);
      m.on('click', () => select(k, true));
      pins.set(k, m);
    } else {
      animateTo(m, [d.lat, d.lon]);
      m.setIcon(pinIcon(d));
    }
    m.setZIndexOffset(k === state.sel ? 2000 : 1000);
  }
  for (const [k, m] of pins) if (!seen.has(k)) { m.remove(); pins.delete(k); }

  const d = selected();
  if (d && d.acc) accCircle.setLatLng([d.lat, d.lon]).setRadius(d.acc).setStyle({ color: colorOf(d) }).addTo(map);
  else accCircle.remove();
}

function renderPlacesLayer() {
  placesLayer.clearLayers();
  for (const p of state.places) {
    L.circle([p.lat, p.lon], {
      radius: p.radius, color: getCss('--lagon'), weight: 1.5, dashArray: '5 5', fillOpacity: 0.08, interactive: false,
    }).addTo(placesLayer);
    L.marker([p.lat, p.lon], {
      icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="place-badge" title="${esc(p.name)}">${esc(p.icon)}</div>` }),
      keyboard: false,
    })
      .bindTooltip(esc(p.name), { direction: 'top', offset: [0, -16] })
      .on('click', () => openPlaceDialog(p))
      .addTo(placesLayer);
  }
}
const getCss = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

// Trace de la journée, colorée selon la vitesse.
function speedColor(kmh) {
  if (kmh == null) return getCss('--ink-3');
  if (kmh < 7) return getCss('--lagon');
  if (kmh < 22) return getCss('--soleil');
  return getCss('--corail');
}
function renderDayLayer() {
  dayLayer.clearLayers();
  const d = selected();
  const tl = state.tl;
  if (!d || !tl) return;
  for (const seg of tl.segments) {
    if (seg.type !== 'trip') continue;
    const kmh = seg.avg_kmh;
    L.polyline(seg.path, { color: getCss('--surface'), weight: 9, opacity: 0.9, interactive: false }).addTo(dayLayer);
    L.polyline(seg.path, {
      color: speedColor(kmh), weight: 5, opacity: 0.95, lineCap: 'round', lineJoin: 'round',
      dashArray: seg.mode === 'walk' ? '1 9' : null,
    })
      .bindTooltip(`${MODE[seg.mode].label}, ${dist(seg.distance_m)}, ${dur(seg.duration_s)}`, { sticky: true })
      .addTo(dayLayer);
  }
  for (const seg of tl.segments) {
    if (seg.type !== 'stay' || seg.place) continue;
    L.circleMarker([seg.lat, seg.lon], {
      radius: 6, color: colorOf(d), weight: 3, fillColor: getCss('--surface'), fillOpacity: 1,
    })
      .bindTooltip(`${esc(seg.address || 'Arrêt')}<br>${hm(seg.start)} – ${seg.ongoing ? 'maintenant' : hm(seg.end)}`)
      .addTo(dayLayer);
  }
}

$('fit-all').addEventListener('click', () => {
  const pts = state.devices.map((d) => [d.lat, d.lon]);
  if (pts.length) fit(L.latLngBounds(pts), 16);
});
$('center-sel').addEventListener('click', () => {
  const d = selected();
  if (d) focusPoint([d.lat, d.lon], 17);
});

/* =========================================================================
   Panneau (mobile : glissable)
   ========================================================================= */
const sheet = $('sheet');
const SNAPS = ['peek', 'mid', 'full'];
function setSnap(s) {
  sheet.dataset.snap = s;
}
function measurePeek() {
  const h = $('grip').offsetHeight + $('people').offsetHeight + $('hero').offsetHeight + 8;
  sheet.style.setProperty('--peek', `${Math.min(h, innerHeight * 0.55)}px`);
}
(function sheetDrag() {
  const grip = $('grip');
  let startY = 0, lastY = 0, lastT = 0, baseH = 0, dragging = false;
  const cycle = () => setSnap(SNAPS[(SNAPS.indexOf(sheet.dataset.snap) + 1) % SNAPS.length]);

  grip.addEventListener('pointerdown', (e) => {
    if (innerWidth >= 900) return;
    dragging = true;
    startY = lastY = e.clientY;
    lastT = performance.now();
    baseH = sheet.offsetHeight;
    sheet.classList.add('dragging');
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    sheet.style.height = `${Math.max(120, baseH - (e.clientY - startY))}px`;
    lastY = e.clientY;
    lastT = performance.now();
  });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    sheet.classList.remove('dragging');
    const moved = Math.abs(e.clientY - startY);
    const h = sheet.offsetHeight;
    sheet.style.height = '';
    if (moved < 6) return cycle(); // simple toucher : cran suivant
    const v = (e.clientY - lastY) / Math.max(1, performance.now() - lastT); // px/ms, > 0 vers le bas
    const peek = parseFloat(getComputedStyle(sheet).getPropertyValue('--peek')) || 250;
    const targets = { peek, mid: innerHeight * 0.58, full: innerHeight - 56 };
    let best;
    if (v > 0.6) best = h < targets.mid ? 'peek' : 'mid';
    else if (v < -0.6) best = h > targets.mid ? 'full' : 'mid';
    else best = Object.entries(targets).sort((a, b) => Math.abs(a[1] - h) - Math.abs(b[1] - h))[0][0];
    setSnap(best);
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      cycle();
    }
  });
})();

// Onglets
document.querySelectorAll('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    document.querySelectorAll('.pane').forEach((p) => (p.hidden = p.dataset.pane !== b.dataset.tab));
    if (innerWidth < 900 && sheet.dataset.snap === 'peek') setSnap('mid');
  }),
);

/* =========================================================================
   Personnes & héros
   ========================================================================= */
function renderPeople() {
  const box = $('people');
  if (!state.devices.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = state.devices
    .map((d) => {
      const k = keyOf(d);
      return (
        `<button class="person${d.stale ? ' stale' : ''}" role="tab" aria-selected="${k === state.sel}" data-k="${esc(k)}" style="--c:${esc(colorOf(d))}">` +
        `<span class="av">${esc(initial(d))}${d.label ? '' : '<span class="new-dot" title="À nommer"></span>'}</span>` +
        `<span class="nm">${esc(nameOf(d))}</span></button>`
      );
    })
    .join('');
}
$('people').addEventListener('click', (e) => {
  const b = e.target.closest('.person');
  if (b) select(b.dataset.k, true);
});

function battChip(b) {
  if (b == null) return '';
  return `<span class="chip ${battLevel(b) === 'ok' ? '' : battLevel(b)}"><span class="batt-ic"><i style="width:${Math.max(8, b) * 0.13}px"></i></span>${b} %</span>`;
}

function renderHero() {
  const d = selected();
  const where = $('hero-where');
  where.classList.remove('alert');
  $('ask').hidden = $('rename').hidden = !d;
  if (!d) {
    $('hero-who').textContent = '';
    where.textContent = 'En attente d\'un premier téléphone';
    $('hero-since').textContent = 'Configurez OwnTracks sur un téléphone : il apparaîtra ici dès son premier envoi.';
    $('hero-chips').innerHTML = '';
    $('ask-note').hidden = true;
    return;
  }
  $('hero-who').textContent = nameOf(d);
  const segs = state.tl && state.day === 0 && state.tlKey.startsWith(keyOf(d)) ? state.tl.segments : [];
  const last = segs[segs.length - 1];

  let w, since;
  if (d.stale) {
    w = 'Silencieux';
    where.classList.add('alert');
    const lieu = d.place ? d.place.name : last?.type === 'stay' ? last.place?.name || last.address : null;
    since = `Dernière position ${ago(d.age_s)}${lieu ? `, ${lieu}` : ''}.`;
  } else if (d.place) {
    w = `<span class="ic">${esc(d.place.icon)}</span>${esc(d.place.name)}`;
    since = `Depuis ${hm(d.place.since)}`;
  } else if (last?.type === 'trip' && last.ongoing) {
    w = 'En déplacement';
    since = `${MODE[last.mode].label}, parti à ${hm(last.start)}`;
  } else if (last?.type === 'stay') {
    w = esc(last.place?.name || last.address || 'Lieu sans nom');
    since = `Depuis ${hm(last.start)}`;
  } else {
    w = 'Position reçue';
    since = ago(d.age_s);
  }
  where.innerHTML = w;
  $('hero-since').textContent = since;

  const fresh = d.stale ? `<span class="chip bad">Vu ${ago(d.age_s)}</span>` : `<span class="chip ok">Vu ${ago(d.age_s)}</span>`;
  const acc = d.acc != null ? `<span class="chip">Précision ${Math.round(d.acc)} m</span>` : '';
  const speed = d.vel ? `<span class="chip">${Math.round(d.vel)} km/h</span>` : '';
  $('hero-chips').innerHTML = fresh + battChip(d.batt) + speed + acc;

  // Demande de position en cours
  const note = $('ask-note');
  if (d.requested_at) {
    note.hidden = false;
    note.innerHTML = `<span class="spin"></span>Demande envoyée à ${hm(d.requested_at)}. Le téléphone répondra à son prochain envoi.`;
    $('ask').disabled = true;
  } else {
    note.hidden = true;
    $('ask').disabled = false;
  }
}

function select(k, focus = false) {
  const changed = k !== state.sel;
  state.sel = k;
  localStorage.setItem('sel', k);
  if (changed) {
    state.tl = null;
    state.tlKey = '';
    dayLayer.clearLayers();
  }
  renderPeople();
  renderPins();
  renderHero();
  loadTimeline(true);
  if (focus) {
    const d = selected();
    if (d) focusPoint([d.lat, d.lon], 16);
  }
}

$('ask').addEventListener('click', async () => {
  const d = selected();
  if (!d) return;
  try {
    const r = await api('POST', 'api/devices/request', { user: d.user, device: d.device });
    d.requested_at = r.requested_at;
    state.asked.set(keyOf(d), { at: r.requested_at, tst: d.tst });
    renderHero();
    toast('Demande envoyée');
  } catch (err) {
    toast(`Demande impossible : ${err.message}`);
  }
});

/* =========================================================================
   Journée
   ========================================================================= */
async function loadTimeline(force = false) {
  const d = selected();
  if (!d) return renderTimeline();
  const { from, to } = dayBounds(state.day);
  const key = `${keyOf(d)}|${from}`;
  // Aujourd'hui : on recharge si une nouvelle position est arrivée ou toutes les minutes.
  const stale = key !== state.tlKey || (state.day === 0 && (d.tst > (state.tl?.lastTst ?? 0) || Date.now() - state.tlAt > TIMELINE_MS));
  if (!force && !stale) return;
  try {
    const tl = await get('api/timeline', { user: d.user, device: d.device, from, to });
    if (keyOf(selected() ?? {}) !== keyOf(d)) return; // sélection changée entre-temps
    tl.lastTst = d.tst;
    state.tl = tl;
    state.tlKey = key;
    state.tlAt = Date.now();
    renderTimeline();
    renderDayLayer();
    renderHero();
    if (state.fittedFor !== key) {
      state.fittedFor = key;
      const pts = tl.points.map((p) => [p.lat, p.lon]);
      if (pts.length > 1) fit(L.latLngBounds(pts), 16);
      else if (state.day === 0) focusPoint([d.lat, d.lon], 16);
    }
  } catch (err) {
    console.error(err);
    $('timeline').innerHTML = `<li class="empty"><b>Journée indisponible</b>${esc(err.message)}</li>`;
  }
}

function renderTimeline() {
  $('day-title').textContent = dayTitle(state.day);
  $('day-next').disabled = state.day >= 0;
  const d = selected();
  const ol = $('timeline');
  ol.style.setProperty('--c', d ? colorOf(d) : DEFAULT_COLOR);
  const tl = state.tl;
  if (!d || !tl) {
    ol.innerHTML = '';
    $('day-summary').textContent = '';
    renderBattery([]);
    return;
  }
  const segs = tl.segments;
  if (!segs.length) {
    ol.innerHTML = `<li class="empty" style="display:block"><b>Aucune position ce jour-là</b>${state.day === 0 ? 'Le journal se remplit dès que le téléphone envoie sa position.' : 'Essayez un autre jour.'}</li>`;
    $('day-summary').textContent = '';
    renderBattery(tl.points);
    return;
  }

  const s = tl.stats;
  $('day-summary').textContent = s.trips
    ? `${dist(s.distance_m)} parcourus en ${s.trips} trajet${s.trips > 1 ? 's' : ''}, ${dur(s.moving_s)} en mouvement`
    : 'Aucun déplacement';

  // Le plus récent en haut : on lit d'abord où la personne est maintenant.
  ol.innerHTML = segs
    .map((g, i) => ({ g, i }))
    .reverse()
    .map(({ g, i }) => {
      if (g.type === 'stay') {
        const name = g.place?.name || g.address || 'Lieu sans nom';
        const time = g.ongoing
          ? `Depuis ${hm(g.start)} (${dur(g.end - g.start)})`
          : `${hm(g.start)} – ${hm(g.end)} (${dur(g.end - g.start)})`;
        return (
          `<li class="stop${g.place ? '' : ' unknown'}${g.ongoing ? ' ongoing' : ''}" data-i="${i}">` +
          `<span class="rail"><span class="node">${g.place ? esc(g.place.icon) : ''}</span></span>` +
          `<div class="stop-body"><div class="stop-name">${esc(name)}</div><div class="stop-time">${time}</div></div></li>`
        );
      }
      const m = MODE[g.mode];
      return (
        `<li class="leg ${g.mode}" data-i="${i}"><span class="rail"></span>` +
        `<div class="leg-body"><span class="mode" aria-hidden="true">${m.icon}</span>` +
        `<span><b>${m.label}</b>, ${dist(g.distance_m)}, ${dur(g.duration_s)}${g.ongoing ? ' (en cours)' : ''}</span></div></li>`
      );
    })
    .join('');
  renderBattery(tl.points);
}

$('timeline').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-i]');
  if (!li || !state.tl) return;
  const g = state.tl.segments[Number(li.dataset.i)];
  if (g.type === 'stay') focusPoint([g.lat, g.lon], 17);
  else fit(L.latLngBounds(g.path), 17);
  if (innerWidth < 900) setSnap('peek');
});

$('day-prev').addEventListener('click', () => changeDay(-1));
$('day-next').addEventListener('click', () => changeDay(1));
function changeDay(delta) {
  state.day = Math.min(0, Math.max(-29, state.day + delta));
  state.tl = null;
  renderTimeline();
  loadTimeline(true);
}

function renderBattery(points) {
  const svg = $('battchart');
  const pts = points.filter((p) => p.batt != null);
  if (pts.length < 2) {
    svg.innerHTML = `<text x="160" y="40" text-anchor="middle" font-size="12" fill="${getCss('--ink-3')}">Pas assez de mesures</text>`;
    $('battrange').textContent = '';
    return;
  }
  const W = 320, H = 70, pad = 4;
  const { from, to } = dayBounds(state.day);
  const t1 = Math.min(to, nowS());
  const x = (t) => pad + ((t - from) / Math.max(1, t1 - from)) * (W - 2 * pad);
  const y = (b) => pad + (1 - b / 100) * (H - 2 * pad);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.tst).toFixed(1)},${y(p.batt).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts[pts.length - 1].tst).toFixed(1)},${H - pad} L${x(pts[0].tst).toFixed(1)},${H - pad} Z`;
  const c = getCss('--lagon');
  svg.innerHTML =
    `<line x1="0" x2="${W}" y1="${y(15)}" y2="${y(15)}" stroke="${getCss('--corail')}" stroke-dasharray="3 4" stroke-width="1" opacity=".6"/>` +
    `<path d="${area}" fill="${c}" fill-opacity=".14"/>` +
    `<path d="${line}" fill="none" stroke="${c}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  const bs = pts.map((p) => p.batt);
  $('battrange').textContent = `Entre ${Math.min(...bs)} % et ${Math.max(...bs)} % ce jour-là, ${bs[bs.length - 1]} % à ${hm(pts[pts.length - 1].tst)}.`;
}

/* =========================================================================
   Nommer un téléphone
   ========================================================================= */
const namer = $('namer');
function openNamer(d, isNew) {
  state.naming = d;
  $('namer-title').textContent = isNew ? 'Nouveau téléphone' : 'Renommer';
  $('namer-info').textContent = isNew
    ? `Un téléphone vient d'envoyer sa première position (appareil « ${d.device} »).`
    : `Appareil « ${d.device} ».`;
  $('namer-input').value = d.label || '';
  $('namer-later').textContent = isNew ? 'Plus tard' : 'Annuler';
  namer.showModal();
  $('namer-input').focus();
}
function maybeAskName() {
  if (document.querySelector('dialog[open]') || document.body.classList.contains('is-placing')) return;
  const d = state.devices.find((x) => !x.label && !state.snoozed.has(keyOf(x)));
  if (d) openNamer(d, true);
}
$('namer-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = state.naming;
  const label = $('namer-input').value.trim();
  if (!d || !label) return;
  try {
    Object.assign(d, await api('POST', 'api/devices/label', { user: d.user, device: d.device, label }));
    namer.close();
    toast(`${label} enregistré`);
    if (!state.sel) state.sel = keyOf(d);
    renderAll();
  } catch (err) {
    toast(`Enregistrement impossible : ${err.message}`);
  }
});
$('namer-later').addEventListener('click', () => {
  const d = state.naming;
  if (d && !d.label) {
    state.snoozed.add(keyOf(d));
    sessionStorage.setItem('snoozed', JSON.stringify([...state.snoozed]));
  }
  namer.close();
  setTimeout(maybeAskName, 300);
});
$('rename').addEventListener('click', () => {
  const d = selected();
  if (d) openNamer(d, !d.label);
});

/* =========================================================================
   Lieux
   ========================================================================= */
function renderPlacesList() {
  const ul = $('places');
  if (!state.places.length) {
    ul.innerHTML = '<li class="empty" style="display:block;cursor:default;background:none"><b>Aucun lieu pour l\'instant</b>Ajoutez la maison, le collège, le club…</li>';
    return;
  }
  ul.innerHTML = state.places
    .map(
      (p) =>
        `<li data-id="${p.id}"><span class="pi">${esc(p.icon)}</span>` +
        `<span><span class="pn">${esc(p.name)}</span><br><span class="pm">Rayon ${p.radius} m</span></span>` +
        `<span class="bell${p.notify ? ' on' : ''}">${p.notify ? 'Alertes' : 'Sans alerte'}</span></li>`,
    )
    .join('');
}
$('places').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  const p = state.places.find((x) => x.id === Number(li.dataset.id));
  if (p) {
    focusPoint([p.lat, p.lon], 16);
    openPlaceDialog(p);
  }
});

async function loadPlaces() {
  state.places = await get('api/places');
  renderPlacesList();
  renderPlacesLayer();
}

// Placement : on déplace la carte sous une croix fixe.
const preview = L.circle([0, 0], { radius: 120, weight: 2, fillOpacity: 0.12, interactive: false });
let placing = null; // { place?, draft }
function enterPlacing(ctx) {
  placing = ctx;
  document.body.classList.add('is-placing');
  $('placing').hidden = false;
  const start = ctx.draft?.lat != null ? [ctx.draft.lat, ctx.draft.lon] : selected() ? [selected().lat, selected().lon] : map.getCenter();
  map.setView(start, Math.max(map.getZoom(), 16), { animate: false });
  preview.setStyle({ color: getCss('--lagon') }).setRadius(ctx.draft?.radius ?? 120).setLatLng(map.getCenter()).addTo(map);
}
function exitPlacing() {
  document.body.classList.remove('is-placing');
  $('placing').hidden = true;
  preview.remove();
}
map.on('move', () => placing && preview.setLatLng(map.getCenter()));
$('placing-cancel').addEventListener('click', () => {
  const ctx = placing;
  placing = null;
  exitPlacing();
  if (ctx?.reopen) openPlaceDialog(ctx.place, ctx.draft);
});
$('placing-ok').addEventListener('click', () => {
  const c = map.getCenter();
  const ctx = placing;
  placing = null;
  exitPlacing();
  openPlaceDialog(ctx.place, { ...(ctx.draft ?? {}), lat: c.lat, lon: c.lng });
});
$('add-place').addEventListener('click', () => enterPlacing({ place: null, draft: null }));

const placer = $('placer');
let editing = null; // { place, draft }
function openPlaceDialog(place, draft) {
  const base = { name: '', icon: '🏠', radius: 120, notify: true, ...(place ?? {}), ...(draft ?? {}) };
  editing = { place, draft: base };
  $('place-title').textContent = place ? 'Modifier le lieu' : 'Nouveau lieu';
  $('place-name').value = base.name;
  $('place-radius').value = base.radius;
  $('place-radius-out').textContent = `${base.radius} m`;
  $('place-notify').checked = base.notify;
  $('place-delete').hidden = !place;
  $('place-move').hidden = !place;
  $('place-icons').innerHTML = PLACE_ICONS.map(
    (ic) => `<button type="button" role="radio" aria-checked="${ic === base.icon}" data-ic="${ic}">${ic}</button>`,
  ).join('');
  preview.setStyle({ color: getCss('--lagon') }).setLatLng([base.lat, base.lon]).setRadius(base.radius).addTo(map);
  placer.showModal();
  if (!place) $('place-name').focus();
}
function readDraft() {
  return {
    ...editing.draft,
    name: $('place-name').value.trim(),
    radius: Number($('place-radius').value),
    notify: $('place-notify').checked,
    icon: document.querySelector('#place-icons [aria-checked="true"]')?.dataset.ic ?? '📍',
  };
}
$('place-icons').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ic]');
  if (!b) return;
  document.querySelectorAll('#place-icons button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
});
$('place-radius').addEventListener('input', (e) => {
  $('place-radius-out').textContent = `${e.target.value} m`;
  preview.setRadius(Number(e.target.value));
});
placer.addEventListener('close', () => {
  if (!placing) preview.remove();
});
$('place-cancel').addEventListener('click', () => placer.close());
$('place-move').addEventListener('click', () => {
  const draft = readDraft();
  const place = editing.place;
  placer.close();
  enterPlacing({ place, draft, reopen: true });
});
$('place-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const draft = readDraft();
  if (!draft.name) return $('place-name').focus();
  const body = { name: draft.name, icon: draft.icon, lat: draft.lat, lon: draft.lon, radius: draft.radius, notify: draft.notify };
  try {
    if (editing.place) await api('PUT', `api/places/${editing.place.id}`, body);
    else await api('POST', 'api/places', body);
    placer.close();
    toast(`${draft.name} enregistré`);
    await loadPlaces();
    loadTimeline(true);
  } catch (err) {
    toast(`Enregistrement impossible : ${err.message}`);
  }
});
$('place-delete').addEventListener('click', async () => {
  const p = editing.place;
  if (!p || !confirm(`Supprimer le lieu « ${p.name} » ?`)) return;
  try {
    await api('DELETE', `api/places/${p.id}`);
    placer.close();
    toast(`${p.name} supprimé`);
    await loadPlaces();
    loadTimeline(true);
  } catch (err) {
    toast(`Suppression impossible : ${err.message}`);
  }
});

/* =========================================================================
   Alertes
   ========================================================================= */
async function loadSettings() {
  const s = await get('api/settings');
  state.settings = s;
  const f = $('settings');
  for (const k of ['notifyPlaces', 'notifyBattery', 'notifyStale']) f.elements[k].checked = s[k];
  f.elements.batteryThreshold.value = s.batteryThreshold;
  f.elements.staleMinutes.value = s.staleMinutes;
  const n = $('ntfy-status');
  if (s.ntfy) {
    n.className = 'notice ok';
    n.textContent = 'Les alertes sont envoyées sur les téléphones abonnés dans l\'app ntfy.';
    $('ntfy-url').textContent = s.ntfy.url;
    $('ntfy-topic').textContent = s.ntfy.topic;
  } else {
    n.className = 'notice off';
    n.textContent = 'Les notifications ne sont pas encore branchées sur le serveur : les réglages ci-dessous seront appliqués dès qu\'elles le seront.';
  }
  $('notify-test').disabled = !s.ntfy;
}
let saveTimer;
$('settings').addEventListener('input', () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const f = $('settings');
    try {
      state.settings = {
        ...state.settings,
        ...(await api('PUT', 'api/settings', {
          notifyPlaces: f.elements.notifyPlaces.checked,
          notifyBattery: f.elements.notifyBattery.checked,
          notifyStale: f.elements.notifyStale.checked,
          batteryThreshold: Number(f.elements.batteryThreshold.value),
          staleMinutes: Number(f.elements.staleMinutes.value),
        })),
      };
      toast('Réglages enregistrés');
    } catch (err) {
      toast(`Enregistrement impossible : ${err.message}`);
    }
  }, 600);
});
$('settings').addEventListener('submit', (e) => e.preventDefault());
$('notify-test').addEventListener('click', async () => {
  try {
    await api('POST', 'api/notify/test', {});
    toast('Notification de test envoyée');
  } catch (err) {
    toast(`Envoi impossible : ${err.message}`);
  }
});

/* =========================================================================
   Boucle
   ========================================================================= */
function renderAll() {
  renderPeople();
  renderPins();
  renderHero();
  measurePeek();
}

let busy = false;
let first = true;
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    state.devices = await get('api/devices');
    if (!selected()) state.sel = state.devices[0] ? keyOf(state.devices[0]) : null;

    // Réponse à une demande de position ?
    for (const d of state.devices) {
      const a = state.asked.get(keyOf(d));
      if (a && d.tst > a.tst && !d.requested_at) {
        state.asked.delete(keyOf(d));
        toast(`Position reçue de ${nameOf(d)}`);
      }
    }

    renderAll();
    if (first) {
      first = false;
      const pts = state.devices.map((d) => [d.lat, d.lon]);
      if (pts.length > 1) fit(L.latLngBounds(pts), 15);
    }
    await loadTimeline();
    maybeAskName();
  } catch (err) {
    console.error(err);
    toast(`Connexion au serveur impossible (${err.message})`);
  } finally {
    busy = false;
  }
}

(async function init() {
  if (innerWidth < 900) setSnap('peek');
  try {
    await Promise.all([loadPlaces(), loadSettings()]);
  } catch (err) {
    console.error(err);
  }
  await refresh();
  setInterval(refresh, POLL_MS);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refresh());
  addEventListener('resize', measurePeek);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
