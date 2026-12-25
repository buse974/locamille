// Règles d'alerte : entrées/sorties de lieux, batterie faible, téléphone silencieux.
import {
  listPlaces, presences, setPresence, insertPlaceEvent, deviceState, setDeviceState,
  getSettings, deviceLabel, devices,
} from './db.js';
import { insidePlace } from './geofence.js';
import { notify } from './notify.js';

const nameOf = async (user, device) => (await deviceLabel(user, device)) ?? device;
const hhmm = (tst) =>
  new Date(tst * 1000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: process.env.TZ });

/** Appelé après l'enregistrement d'une nouvelle position (la plus récente du téléphone). */
export async function onPosition(pos) {
  const settings = await getSettings();
  await checkPlaces(pos, settings);
  await checkDevice(pos, settings);
}

async function checkPlaces(pos, settings) {
  const places = await listPlaces();
  if (!places.length) return;
  // Un point très imprécis (antenne relais) ne doit pas déclencher d'entrée/sortie.
  if (pos.acc != null && pos.acc > 250) return;

  const known = new Map((await presences(pos.user, pos.device)).map((p) => [p.place_id, p]));
  for (const place of places) {
    const now = insidePlace(place, pos);
    const prev = known.get(place.id);
    if (now === null) continue; // zone d'hystérésis
    if (!prev) {
      // Premier calcul pour ce lieu : on enregistre l'état sans notifier.
      await setPresence(pos.user, pos.device, place.id, now, pos.tst);
      continue;
    }
    if (prev.inside === now) continue;

    const event = now ? 'enter' : 'leave';
    await setPresence(pos.user, pos.device, place.id, now, pos.tst);
    await insertPlaceEvent(pos.user, pos.device, place, event, pos.tst);
    const who = await nameOf(pos.user, pos.device);
    console.info(`[lieux] ${who} ${event === 'enter' ? 'arrive à' : 'quitte'} ${place.name}`);
    if (settings.notifyPlaces && place.notify) {
      await notify({
        title: `${who} ${event === 'enter' ? 'arrive à' : 'quitte'} ${place.name}`,
        message: `${place.icon} ${hhmm(pos.tst)}`,
        tags: [event === 'enter' ? 'round_pushpin' : 'wave'],
      });
    }
  }
}

async function checkDevice(pos, settings) {
  const state = await deviceState(pos.user, pos.device);
  const patch = {};
  const who = () => nameOf(pos.user, pos.device);

  // De retour après une alerte « silencieux ».
  if (state.stale) {
    patch.stale = false;
    if (settings.notifyStale) {
      await notify({ title: `${await who()} donne à nouveau sa position`, message: `Reçue à ${hhmm(pos.tst)}`, tags: ['white_check_mark'] });
    }
  }

  if (pos.batt != null) {
    const low = pos.batt <= settings.batteryThreshold;
    // Réarmement avec une marge de 5 % pour éviter les alertes en rafale autour du seuil.
    if (low && !state.batt_low) {
      patch.batt_low = true;
      if (settings.notifyBattery) {
        await notify({ title: `Batterie faible : ${await who()}`, message: `${pos.batt} % restants`, tags: ['battery'], priority: 4 });
      }
    } else if (!low && state.batt_low && pos.batt > settings.batteryThreshold + 5) {
      patch.batt_low = false;
    }
  }

  if (Object.keys(patch).length) await setDeviceState(pos.user, pos.device, patch);
}

/** Vérification périodique des téléphones qui n'envoient plus rien. */
export async function checkStale() {
  const settings = await getSettings();
  const now = Math.floor(Date.now() / 1000);
  for (const d of await devices()) {
    if (now - d.tst <= settings.staleMinutes * 60) continue;
    const state = await deviceState(d.user, d.device);
    if (state.stale) continue;
    await setDeviceState(d.user, d.device, { stale: true });
    // Pas d'alerte pour un téléphone abandonné depuis plus de 2 jours.
    if (settings.notifyStale && now - d.tst < 2 * 86400) {
      const mins = Math.round((now - d.tst) / 60);
      await notify({
        title: `Pas de nouvelles de ${d.label ?? d.device}`,
        message: `Dernière position il y a ${mins >= 120 ? `${Math.floor(mins / 60)} h` : `${mins} min`} (${hhmm(d.tst)})`,
        tags: ['warning'],
        priority: 4,
      });
    }
  }
}
