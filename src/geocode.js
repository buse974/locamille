// Géocodage inverse (coordonnées -> « Rue, Ville ») via Nominatim / OpenStreetMap.
// Politique d'usage Nominatim : 1 requête/s max, User-Agent identifiable, résultats mis en cache.
import { config } from './config.js';
import { geocacheGet, geocachePut } from './db.js';

export const geoKey = (lat, lon) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

let chain = Promise.resolve();
const MIN_INTERVAL_MS = 1100;

function shortLabel(j) {
  const a = j.address ?? {};
  const street = a.road ?? a.pedestrian ?? a.footway ?? a.path ?? a.square ?? a.neighbourhood ?? a.suburb;
  const poi = j.name && j.name !== street ? j.name : null;
  const town = a.city ?? a.town ?? a.village ?? a.municipality ?? a.hamlet;
  const parts = [poi ?? street, town].filter(Boolean);
  return parts.length ? parts.join(', ') : (j.display_name ?? '').split(',').slice(0, 2).join(',').trim() || null;
}

function fetchOne(lat, lon) {
  const run = async () => {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=fr&lat=${lat}&lon=${lon}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'locamille/1.0 (self-hosted family location map)' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return shortLabel(await res.json());
  };
  const p = chain.then(run);
  // La chaîne attend toujours l'intervalle minimal, succès ou échec.
  chain = p.catch(() => {}).then(() => new Promise((r) => setTimeout(r, MIN_INTERVAL_MS)));
  return p;
}

/**
 * Résout une liste de points en libellés. Les points absents du cache sont géocodés
 * (au plus `maxLookups` par appel, pour garder l'API réactive : les suivants seront
 * résolus au prochain rafraîchissement).
 */
export async function reverseMany(points, maxLookups = 4) {
  if (config.geocoder === 'off' || !points.length) return new Map();
  const keys = [...new Set(points.map((p) => geoKey(p.lat, p.lon)))];
  const cached = await geocacheGet(keys);
  const out = new Map(cached);
  let budget = maxLookups;
  for (const k of keys) {
    if (out.has(k) || budget <= 0) continue;
    budget--;
    const [lat, lon] = k.split(',').map(Number);
    try {
      const label = await fetchOne(lat, lon);
      out.set(k, label);
      await geocachePut(k, label);
    } catch (err) {
      console.warn(`[geocode] ${k} : ${err.message}`);
    }
  }
  return out;
}
