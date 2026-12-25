import { Router } from 'express';
import {
  lastPosition, track, devices, setLabel, listPlaces, createPlace, updatePlace, deletePlace,
  placeEvents, currentPlaces, getSettings, saveSettings, pool,
} from './db.js';
import { buildTimeline } from './timeline.js';
import { reverseMany, geoKey } from './geocode.js';
import { notify, notifyConfigured } from './notify.js';
import { config, DEFAULT_SETTINGS } from './config.js';
import { requestLocation, pendingRequest } from './owntracks.js';

export const api = Router();

const q = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const nowS = () => Math.floor(Date.now() / 1000);
const intParam = (v) => {
  const n = Number(v);
  return v !== undefined && Number.isInteger(n) && n > 0 ? n : null;
};
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

// Écritures : JSON obligatoire. Un formulaire d'un autre site ne peut pas envoyer
// ce Content-Type sans pré-vol CORS (protection CSRF, l'auth Basic étant envoyée automatiquement).
const jsonOnly = (req, res, next) =>
  req.is('application/json') ? next() : res.status(415).json({ error: 'Content-Type application/json attendu' });

// ---------- téléphones ----------
api.get(
  '/devices',
  wrap(async (_req, res) => {
    const t = nowS();
    const settings = await getSettings();
    const here = new Map((await currentPlaces()).map((c) => [`${c.user}|${c.device}`, c]));
    res.json(
      (await devices()).map((d) => {
        const c = here.get(`${d.user}|${d.device}`);
        return {
          ...d,
          age_s: t - d.tst,
          stale: t - d.tst > settings.staleMinutes * 60,
          place: c ? { id: c.id, name: c.name, icon: c.icon, since: c.since } : null,
          requested_at: pendingRequest(d.user, d.device)?.at ?? null,
        };
      }),
    );
  }),
);

api.post(
  '/devices/label',
  jsonOnly,
  wrap(async (req, res) => {
    const user = q(req.body?.user);
    const device = q(req.body?.device);
    const label = q(req.body?.label)?.slice(0, 40);
    if (!user || !device || !label) return res.status(400).json({ error: 'user, device et label requis' });
    res.json(await setLabel(user, device, label));
  }),
);

// Demande de position : transmise au téléphone dans la réponse à son prochain envoi.
api.post(
  '/devices/request',
  jsonOnly,
  wrap(async (req, res) => {
    const user = q(req.body?.user);
    const device = q(req.body?.device);
    if (!user || !device) return res.status(400).json({ error: 'user et device requis' });
    requestLocation(user, device);
    res.json({ ok: true, requested_at: pendingRequest(user, device).at });
  }),
);

api.get(
  '/last',
  wrap(async (req, res) => {
    const pos = await lastPosition(q(req.query.user), q(req.query.device));
    res.json(pos ? { ...pos, age_s: nowS() - pos.tst } : null);
  }),
);

api.get(
  '/track',
  wrap(async (req, res) => {
    const since = intParam(req.query.since) ?? nowS() - config.trackHours * 3600;
    res.json(await track(q(req.query.user), q(req.query.device), since, intParam(req.query.until)));
  }),
);

// ---------- journal (trajets / arrêts) ----------
// from / to : bornes en timestamp unix (le navigateur calcule minuit dans son fuseau).
api.get(
  '/timeline',
  wrap(async (req, res) => {
    const user = q(req.query.user);
    const device = q(req.query.device);
    if (!user || !device) return res.status(400).json({ error: 'user et device requis' });
    const now = nowS();
    const to = intParam(req.query.to) ?? now;
    const from = intParam(req.query.from) ?? to - 86400;
    if (to <= from || to - from > 8 * 86400) return res.status(400).json({ error: 'période invalide (8 jours max)' });

    // Le dernier point avant la période permet de savoir où l'on était à minuit.
    const before = await pool.query(
      `SELECT lat, lon, tst, acc, batt, vel FROM positions WHERE "user" = $1 AND device = $2 AND tst < $3
       ORDER BY tst DESC LIMIT 1`,
      [user, device, from],
    );
    const pts = await track(user, device, from, to);
    const all = before.rows[0] && from - before.rows[0].tst < 86400 ? [before.rows[0], ...pts] : pts;

    const [places, settings] = await Promise.all([listPlaces(), getSettings()]);
    const tl = buildTimeline(all, { from, to, now, staleS: settings.staleMinutes * 60, places });

    // Adresse des arrêts hors lieux enregistrés.
    const unnamed = tl.segments.filter((s) => s.type === 'stay' && !s.place);
    const labels = await reverseMany(unnamed);
    for (const s of unnamed) s.address = labels.get(geoKey(s.lat, s.lon)) ?? null;

    res.json({
      from,
      to,
      ...tl,
      points: pts.map((p) => ({ lat: p.lat, lon: p.lon, tst: p.tst, vel: p.vel, batt: p.batt, acc: p.acc })),
      events: await placeEvents(user, device, from, to),
    });
  }),
);

// ---------- lieux ----------
function parsePlace(b) {
  const name = q(b?.name)?.slice(0, 40);
  const icon = (q(b?.icon) ?? '📍').slice(0, 8);
  const lat = Number(b?.lat);
  const lon = Number(b?.lon);
  const radius = Math.round(Number(b?.radius ?? 120));
  if (!name) return { error: 'nom requis' };
  if (!(lat >= -90 && lat <= 90) || !(lon >= -180 && lon <= 180)) return { error: 'coordonnées invalides' };
  if (!(radius >= 30 && radius <= 2000)) return { error: 'rayon entre 30 et 2000 m' };
  return { place: { name, icon, lat, lon, radius, notify: b?.notify !== false } };
}

api.get('/places', wrap(async (_req, res) => res.json(await listPlaces())));

api.post(
  '/places',
  jsonOnly,
  wrap(async (req, res) => {
    const { place, error } = parsePlace(req.body);
    if (error) return res.status(400).json({ error });
    res.status(201).json(await createPlace(place));
  }),
);

api.put(
  '/places/:id',
  jsonOnly,
  wrap(async (req, res) => {
    const id = intParam(req.params.id);
    const { place, error } = parsePlace(req.body);
    if (!id) return res.status(400).json({ error: 'id invalide' });
    if (error) return res.status(400).json({ error });
    const saved = await updatePlace(id, place);
    if (!saved) return res.status(404).json({ error: 'lieu introuvable' });
    res.json(saved);
  }),
);

api.delete(
  '/places/:id',
  wrap(async (req, res) => {
    // DELETE déclenche toujours un pré-vol CORS : pas besoin d'exiger du JSON.
    const id = intParam(req.params.id);
    if (!id || !(await deletePlace(id))) return res.status(404).json({ error: 'lieu introuvable' });
    res.status(204).end();
  }),
);

// ---------- réglages & notifications ----------
api.get(
  '/settings',
  wrap(async (_req, res) => {
    res.json({
      ...(await getSettings()),
      ntfy: notifyConfigured() ? { url: config.ntfy.url, topic: config.ntfy.topic } : null,
      geocoder: config.geocoder,
    });
  }),
);

api.put(
  '/settings',
  jsonOnly,
  wrap(async (req, res) => {
    const b = req.body ?? {};
    const cur = await getSettings();
    const next = { ...cur };
    for (const k of ['notifyPlaces', 'notifyBattery', 'notifyStale']) if (typeof b[k] === 'boolean') next[k] = b[k];
    const bt = Number(b.batteryThreshold);
    if (Number.isInteger(bt) && bt >= 5 && bt <= 50) next.batteryThreshold = bt;
    const sm = Number(b.staleMinutes);
    if (Number.isInteger(sm) && sm >= 10 && sm <= 24 * 60) next.staleMinutes = sm;
    // On ne garde que les clés connues.
    const clean = Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, next[k]]));
    res.json(await saveSettings(clean));
  }),
);

api.post(
  '/notify/test',
  jsonOnly,
  wrap(async (_req, res) => {
    if (!notifyConfigured()) return res.status(409).json({ error: 'ntfy n\'est pas configuré sur le serveur' });
    const ok = await notify({ title: 'locamille', message: 'Les notifications fonctionnent.', tags: ['bell'] });
    res.status(ok ? 200 : 502).json({ ok });
  }),
);
