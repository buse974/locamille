import { Router } from 'express';
import { lastPosition, track, devices, zoneEvents, setLabel } from './db.js';
import { isHome, distanceM } from './geofence.js';
import { config } from './config.js';

export const api = Router();

const q = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const nowS = () => Math.floor(Date.now() / 1000);

function sinceParam(raw) {
  const n = Number(raw);
  if (raw !== undefined && Number.isInteger(n) && n > 0) return n;
  return nowS() - config.trackHours * 3600;
}

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

api.get(
  '/last',
  wrap(async (req, res) => {
    const pos = await lastPosition(q(req.query.user), q(req.query.device));
    if (!pos) return res.json(null);
    const home = config.home;
    res.json({
      ...pos,
      age_s: nowS() - pos.tst,
      stale: nowS() - pos.tst > config.staleMinutes * 60,
      at_home: isHome(home, pos),
      home_distance_m: home ? Math.round(distanceM(home, pos)) : null,
    });
  }),
);

api.get(
  '/track',
  wrap(async (req, res) => {
    res.json(await track(q(req.query.user), q(req.query.device), sinceParam(req.query.since)));
  }),
);

api.get(
  '/zone-events',
  wrap(async (req, res) => {
    res.json(await zoneEvents(q(req.query.user), q(req.query.device), sinceParam(req.query.since)));
  }),
);

api.get(
  '/devices',
  wrap(async (_req, res) => {
    const t = nowS();
    const home = config.home;
    res.json(
      (await devices()).map((d) => ({
        ...d,
        age_s: t - d.tst,
        stale: t - d.tst > config.staleMinutes * 60,
        at_home: isHome(home, d),
      })),
    );
  }),
);

// Nommer / renommer un téléphone. JSON obligatoire : un formulaire d'un autre site
// ne peut pas envoyer ce Content-Type sans pré-vol CORS (protection CSRF).
api.post(
  '/devices/label',
  wrap(async (req, res) => {
    if (!req.is('application/json')) return res.status(415).json({ error: 'JSON attendu' });
    const user = q(req.body?.user);
    const device = q(req.body?.device);
    const label = q(req.body?.label)?.slice(0, 40);
    if (!user || !device || !label) return res.status(400).json({ error: 'user, device et label requis' });
    res.json(await setLabel(user, device, label));
  }),
);

api.get('/config', (_req, res) => {
  res.json({ home: config.home, staleMinutes: config.staleMinutes, trackHours: config.trackHours });
});
