import { Router } from 'express';
import { basicUser } from './auth.js';
import { insertPosition, lastPosition } from './db.js';
import { onPosition } from './alerts.js';

export const owntracks = Router();

// Commandes en attente par téléphone ("user|device" -> { action, at }).
// En mode HTTP, OwnTracks ne peut recevoir une commande que dans la réponse à son prochain envoi.
const pending = new Map();
const CMD_TTL_S = 3600;

export function requestLocation(user, device) {
  pending.set(`${user}|${device}`, { action: 'reportLocation', at: Math.floor(Date.now() / 1000) });
}

export function pendingRequest(user, device) {
  const c = pending.get(`${user}|${device}`);
  if (c && Math.floor(Date.now() / 1000) - c.at > CMD_TTL_S) {
    pending.delete(`${user}|${device}`);
    return null;
  }
  return c ?? null;
}

function takeCommands(user, device) {
  const c = pendingRequest(user, device);
  if (!c) return [];
  pending.delete(`${user}|${device}`);
  console.info(`[cmd] reportLocation envoyé à ${user}/${device}`);
  return [{ _type: 'cmd', action: c.action }];
}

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
  let reply = [];
  // Commande en attente : transmise quel que soit le type de message reçu.
  const hUser = basicUser(req) ?? clean(req.get('x-limit-u'));
  const hDevice = clean(req.get('x-limit-d'));
  if (hUser && hDevice) reply = takeCommands(hUser, hDevice);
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
        if (!reply.length) reply = takeCommands(pos.user, pos.device);
        const prev = await lastPosition(pos.user, pos.device);
        await insertPosition(pos);
        // Un point plus ancien que le dernier connu (envoi différé) ne change pas l'état courant.
        if (!prev || pos.tst >= prev.tst) {
          await onPosition(pos).catch((e) => console.error('[alertes]', e));
        }
      }
    }
  } catch (err) {
    // Erreur BDD : on renvoie 500 pour qu'OwnTracks garde le point et réessaie plus tard.
    console.error('[pub] erreur', err);
    // Le téléphone va réessayer : on remet la commande en attente.
    if (reply.length && hUser && hDevice) requestLocation(hUser, hDevice);
    return res.status(500).json([]);
  }
  res.status(200).json(reply);
});
