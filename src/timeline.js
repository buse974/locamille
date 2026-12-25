// Découpe une suite de positions en « arrêts » et « trajets » (journal de la journée).
import { distanceM, placeAt } from './geofence.js';

const STAY_RADIUS_M = 150; // rayon d'un arrêt
const MIN_STAY_S = 6 * 60; // durée minimale d'un arrêt
const GAP_STAY_S = 15 * 60; // un silence de 15 min au même endroit = arrêt (mode « significant » : peu de points à l'arrêt)
const ASSUMED_SPEED_MS = 4; // ~14 km/h pour estimer le départ quand on n'a pas de point intermédiaire
const MERGE_TRIP_M = 250; // trajet plus court que ça entre deux arrêts proches = même arrêt

function centroid(pts) {
  let lat = 0, lon = 0;
  for (const p of pts) { lat += p.lat; lon += p.lon; }
  return { lat: lat / pts.length, lon: lon / pts.length };
}

function pathLength(path) {
  let d = 0;
  for (let i = 1; i < path.length; i++) d += distanceM(path[i - 1], path[i]);
  return d;
}

function travelMode(kmh) {
  if (kmh < 7) return 'walk';
  if (kmh < 22) return 'bike';
  return 'vehicle';
}

/**
 * @param points positions triées par tst croissant (peut inclure un point juste avant `from`)
 * @param opts { from, to, now, staleS, places }
 */
export function buildTimeline(points, { from, to, now, staleS, places }) {
  const pts = points
    .filter((p) => p.acc == null || p.acc <= 1000)
    .map((p) => ({ ...p, tst: Math.max(p.tst, from) }));
  const n = pts.length;
  const segs = [];
  if (!n) return { segments: [], stats: emptyStats() };

  // 1. Détection des arrêts : groupes de points proches dans le temps et l'espace.
  const raw = []; // { type: 'stay', i, k } ou { type: 'move', i }
  let i = 0;
  while (i < n) {
    let k = i;
    let group = [pts[i]];
    let c = centroid(group);
    while (k + 1 < n) {
      const q = pts[k + 1];
      const tol = Math.max(STAY_RADIUS_M, Math.min(q.acc ?? 0, 300));
      if (distanceM(c, q) > tol) break;
      k++;
      group.push(q);
      c = centroid(group);
    }
    const dur = pts[k].tst - pts[i].tst;
    const nextGap = k + 1 < n ? pts[k + 1].tst - pts[k].tst : 0;
    // Dernier point isolé : arrêt, sauf si le téléphone roulait à ce moment-là.
    const isLast = k === n - 1 && !(k === i && (pts[k].vel ?? 0) >= 8);
    if (dur >= MIN_STAY_S || nextGap >= GAP_STAY_S || isLast) {
      raw.push({ type: 'stay', i, k, c });
      i = k + 1;
    } else {
      raw.push({ type: 'move', i });
      i++;
    }
  }

  // 2. Assemblage : arrêts + trajets entre deux arrêts.
  let moving = [];
  let prevStay = null;
  const flushTrip = (nextStay) => {
    const startPt = prevStay ? pts[prevStay.k] : null;
    const endPt = nextStay ? pts[nextStay.i] : null;
    const path = [startPt, ...moving, endPt].filter(Boolean);
    if (path.length < 2 && !(prevStay && nextStay)) {
      moving = [];
      return;
    }
    segs.push({ type: 'trip', path, moving: [...moving] });
    moving = [];
  };

  for (const r of raw) {
    if (r.type === 'move') {
      moving.push(pts[r.i]);
      continue;
    }
    if (prevStay || moving.length) flushTrip(r);
    const group = pts.slice(r.i, r.k + 1);
    segs.push({ type: 'stay', start: pts[r.i].tst, end: pts[r.k].tst, ...r.c, count: group.length, firstIdx: r.i, lastIdx: r.k });
    prevStay = r;
  }
  if (moving.length) flushTrip(null);

  // 3. Fusion des arrêts séparés par un « trajet » insignifiant (bruit GPS).
  const merged = [];
  for (const s of segs) {
    const last = merged[merged.length - 1];
    const prev = merged[merged.length - 2];
    if (s.type === 'stay' && last?.type === 'trip' && prev?.type === 'stay') {
      const len = pathLength(last.path);
      if (len < MERGE_TRIP_M && distanceM(prev, s) < STAY_RADIUS_M * 1.5) {
        merged.pop();
        prev.end = s.end;
        prev.count += s.count;
        continue;
      }
    }
    merged.push(s);
  }

  // 4. Calcul des horaires, distances, lieux.
  const out = [];
  for (let j = 0; j < merged.length; j++) {
    const s = merged[j];
    if (s.type === 'stay') {
      const place = placeAt(places, s, 50);
      out.push({
        type: 'stay',
        start: s.start,
        end: s.end,
        lat: s.lat,
        lon: s.lon,
        place: place ? { id: place.id, name: place.name, icon: place.icon } : null,
        points: s.count,
      });
    } else {
      const prev = merged[j - 1];
      const next = merged[j + 1];
      const first = s.moving[0] ?? s.path[s.path.length - 1];
      const dist = pathLength(s.path);
      // Départ : si l'on n'a pas de point pendant longtemps, on estime l'heure de départ.
      let start = prev ? prev.end : s.path[0].tst;
      if (prev && first && first.tst - prev.end > 10 * 60) {
        const est = distanceM(prev, first) / ASSUMED_SPEED_MS;
        start = Math.max(prev.end, first.tst - est);
        prev.end = start; // l'arrêt précédent dure jusqu'au départ estimé
      }
      let end = next ? next.start : s.path[s.path.length - 1].tst;
      if (end < start) end = start;
      const duration = end - start;
      const avg = duration > 0 ? (dist / duration) * 3.6 : 0;
      const vels = s.moving.map((p) => p.vel).filter((v) => v != null);
      // Peu de points : la vitesse moyenne est sous-estimée, on retient aussi la vitesse médiane mesurée.
      const median = vels.length ? [...vels].sort((a, b) => a - b)[Math.floor(vels.length / 2)] : 0;
      out.push({
        type: 'trip',
        start,
        end,
        distance_m: Math.round(dist),
        duration_s: duration,
        avg_kmh: Math.round(avg * 10) / 10,
        max_kmh: vels.length ? Math.max(...vels) : null,
        mode: travelMode(Math.max(avg, median)),
        path: s.path.map((p) => [p.lat, p.lon]),
      });
    }
  }
  // Les fins d'arrêt ont pu être ajustées par l'estimation de départ : on resynchronise.
  for (let j = 0; j < out.length; j++) {
    const m = merged[j];
    if (out[j].type === 'stay' && m.type === 'stay') out[j].end = m.end;
  }

  // 5. Segment en cours (aujourd'hui, téléphone actif).
  const last = out[out.length - 1];
  const lastTst = pts[n - 1].tst;
  if (last && to > now && now - lastTst <= staleS) {
    last.ongoing = true;
    last.end = now;
    if (last.type === 'trip') last.duration_s = now - last.start;
  }

  return { segments: out, stats: stats(out) };
}

function emptyStats() {
  return { distance_m: 0, trips: 0, moving_s: 0, places: [] };
}

function stats(segs) {
  const s = emptyStats();
  const byPlace = new Map();
  for (const g of segs) {
    if (g.type === 'trip') {
      s.trips++;
      s.distance_m += g.distance_m;
      s.moving_s += Math.round(g.duration_s);
    } else if (g.place) {
      const cur = byPlace.get(g.place.id) ?? { ...g.place, seconds: 0 };
      cur.seconds += Math.round(g.end - g.start);
      byPlace.set(g.place.id, cur);
    }
  }
  s.places = [...byPlace.values()].sort((a, b) => b.seconds - a.seconds);
  return s;
}
