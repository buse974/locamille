import { config } from './config.js';

export const notifyConfigured = () => Boolean(config.ntfy.url);

/**
 * Envoie une notification via ntfy (publication JSON : UTF-8 sûr pour les titres).
 * Ne lève jamais d'erreur : une notification ratée ne doit pas casser la réception OwnTracks.
 */
export async function notify({ title, message, tags = [], priority = 3 }) {
  if (!notifyConfigured()) return false;
  try {
    const res = await fetch(config.ntfy.url.replace(/\/+$/, ''), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.ntfy.token ? { Authorization: `Bearer ${config.ntfy.token}` } : {}),
      },
      body: JSON.stringify({
        topic: config.ntfy.topic,
        title,
        message,
        tags,
        priority,
        ...(config.appUrl ? { click: config.appUrl } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.warn(`[ntfy] HTTP ${res.status} : ${(await res.text()).slice(0, 200)}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[ntfy] échec : ${err.message}`);
    return false;
  }
}
