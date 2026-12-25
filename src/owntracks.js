import { Router } from 'express';
import { basicUser } from './auth.js';
import { insertPosition, lastPosition, insertZoneEvent } from './db.js';
import { isHome } from './geofence.js';
import { config } from './config.js';

export const owntracks = Router();

const optNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clean = (s) => (typeof s === 'string' ? s.trim().slice(0, 64) : '') || null;

// Retourne une position normalisée, ou une raison d'invalidité.
export function parseLocation(body, req) {
  const { lat, lon, tst } = body;
  if (typeof lat !== 'number' || lat < -90 || lat > 90) return { error: 'lat invalide' };
  if (typeof lon !== 'number' || lon < -180 || lon > 180) return { error: 'lon invalide' };
  if (!Number.isInteger(tst) || tst <= 0) return { error: 'tst invalide' };

  const tid = clean(body.tid);
  // Identité : login Basic (UserID OwnTracks), à défaut le tid.
  const user = basicUser(req) ?? clean(req.get('x-limit-u')) ?? tid;
  // Appareil : en-tête envoyé par OwnTracks (DeviceID), sinon le tid.
  const device = clean(req.get('x-limit-d')) ?? tid ?? 'default';
  if (!user) return { error: 'utilisateur inconnu (ni auth Basic, ni tid)' };

  const batt = optNum(body.batt);
  return {
    pos: {
      user,
      device,
      lat,
      lon,
      tst,
      acc: optNum(body.acc),
      alt: optNum(body.alt),
      batt: batt === null ? null : Math.round(batt),
      vel: optNum(body.vel),
    },
  };
}

owntracks.post('/pub', async (req, res) => {
  // OwnTracks réessaie tant qu'il ne reçoit pas 200 + tableau JSON.
  // On répond donc toujours [] (même si le payload est invalide), on se contente de loguer.
  const body = req.body;
  try {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      console.warn('[pub] corps non JSON ou vide, ignoré');
    } else if (body._type !== 'location') {
      console.info(`[pub] _type=${body._type ?? '?'} ignoré`);
    } else {
      const { pos, error } = parseLocation(body, req);
      if (error) {
        console.warn(`[pub] location rejetée : ${error}`);
      } else {
        const prev = config.home ? await lastPosition(pos.user, pos.device) : null;
        await insertPosition(pos);
        await trackZone(prev, pos);
      }
    }
  } catch (err) {
    // Erreur BDD : on renvoie 500 pour qu'OwnTracks garde le point et réessaie plus tard.
    console.error('[pub] erreur', err);
    return res.status(500).json([]);
  }
  res.status(200).json([]);
});

async function trackZone(prev, pos) {
  if (!config.home) return;
  // Un point plus ancien que le dernier connu (envoi différé) ne change pas l'état.
  if (prev && prev.tst > pos.tst) return;
  const before = isHome(config.home, prev);
  const now = isHome(config.home, pos);
  if (before === null || before === now) return;
  await insertZoneEvent(pos.user, pos.device, now ? 'enter' : 'leave', pos.tst);
  console.info(`[geofence] ${pos.user}/${pos.device} ${now ? 'arrive à' : 'quitte'} la maison`);
}
