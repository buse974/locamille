const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

export function distanceM(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Marge de sortie : évite les entrées/sorties en rafale quand le GPS oscille au bord du cercle.
export const LEAVE_MARGIN_M = 60;

/** Le point est-il dans le lieu ? true / false / null (zone d'hystérésis : on ne tranche pas). */
export function insidePlace(place, pos) {
  const d = distanceM(place, pos);
  if (d <= place.radius) return true;
  if (d > place.radius + LEAVE_MARGIN_M) return false;
  return null;
}

/** Lieu enregistré le plus proche qui contient le point (ou null). */
export function placeAt(places, pos, slack = 0) {
  let best = null;
  let bestD = Infinity;
  for (const p of places) {
    const d = distanceM(p, pos);
    if (d <= p.radius + slack && d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}
