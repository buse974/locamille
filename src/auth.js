// L'authentification est faite en amont par Traefik (middleware basicauth).
// Ici on lit seulement le login transmis dans l'en-tête Authorization,
// pour savoir quel utilisateur OwnTracks envoie la position.
export function basicUser(req) {
  const h = req.get('authorization');
  if (!h || !h.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(h.slice(6), 'base64').toString('utf8');
    const i = decoded.indexOf(':');
    const user = (i === -1 ? decoded : decoded.slice(0, i)).trim();
    return user || null;
  } catch {
    return null;
  }
}
