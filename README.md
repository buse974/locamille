# locamille

Récepteur [OwnTracks](https://owntracks.org/) en mode HTTP, avec une carte web privée pour la famille :

- tous les téléphones sur la carte, chacun nommé à sa première apparition ;
- journal de la journée : les arrêts (lieu enregistré ou adresse) et les trajets (mode, distance, durée) ;
- lieux enregistrés (maison, collège…), avec alertes d'arrivée et de départ ;
- notifications ntfy : lieux, batterie faible, téléphone silencieux ;
- demande de position à la demande ;
- installable comme une app (PWA), avec thème clair ou sombre automatique.

- Node 22, Express, PostgreSQL. Leaflet et les tuiles OSM côté navigateur, sans build front.
- Toute l'application (`/pub`, l'API et la carte) est derrière une Basic Auth gérée par Traefik. Seule `/health` répond sans donnée.

## Configurer OwnTracks (iOS)

Réglages → Connexion :

- **Mode** : HTTP
- **URL** : `https://locamille.51.77.223.61.nip.io/pub`
- **Authentification** : activée
  - **UserID** : le login Basic Auth (par ex. `fils`), qui sert aussi d'identifiant `user` en base
  - **Mot de passe** : celui du compte
- **DeviceID** : par ex. `iphone`. Il est envoyé dans l'en-tête `X-Limit-D` et devient `device` en base. Par défaut, c'est le `tid`
- **TrackerID** (`tid`) : 2 lettres, utilisé seulement si rien d'autre n'identifie l'appareil

### Demander une position

Le bouton « Demander sa position » met en attente une commande `reportLocation`. En mode HTTP, le serveur ne peut pas joindre le téléphone de lui-même : la commande part dans la réponse au prochain envoi du téléphone. Elle arrive vite en mode Move, plus lentement en mode Significant. Côté téléphone, il faut activer **Préférences → Avancé → Commandes à distance**.

### Plusieurs téléphones (toute la famille)

Chaque téléphone utilise **le même login** OwnTracks, mais un **DeviceID différent** (`tel-leo`, `tel-papa`…). Quand un téléphone inconnu envoie sa première position, la carte propose de le nommer (« Tel de Léo »). On peut le renommer à tout moment avec le lien « Renommer ». Tous les téléphones s'affichent en même temps sur la carte, chacun avec sa couleur. Un clic sur l'un d'eux affiche sa trace et son historique.

Mode de suivi conseillé : *Significant* (économe en batterie) ou *Move* (précis, consomme plus).

## Contrat `/pub`

- `POST /pub` avec un corps JSON. Une `_type: "location"` est validée puis stockée. Les autres `_type` (transition, waypoint, lwt…) sont seulement logués.
- La réponse est toujours `200 []`, même pour un payload invalide, sinon OwnTracks réessaie en boucle. Seule une erreur de base de données renvoie `500` : OwnTracks garde alors le point et le renverra plus tard.
- Identité : `user` est le login Basic, puis à défaut `X-Limit-U`, puis le `tid`. `device` est `X-Limit-D`, puis à défaut le `tid`.

## API (pour la carte)

Tous les paramètres sont optionnels. Sans `user` ni `device`, tous les appareils sont pris en compte.

- `GET /api/last?user=&device=` : dernière position, avec `age_s`, `stale`, `at_home` et `home_distance_m`
- `GET /api/track?user=&device=&since=` : points depuis `since` (timestamp unix). Par défaut, les `TRACK_HOURS` dernières heures
- `GET /api/timeline?user=&device=&from=&to=` : journal de la période (8 jours max) : `segments` (arrêts et trajets), `stats`, `points`, `events`
- `POST /api/devices/request` : `{"user","device"}` pour demander une position (commande `reportLocation` transmise au téléphone dans la réponse à son prochain envoi)
- `GET|POST /api/places`, `PUT|DELETE /api/places/:id` : lieux enregistrés (`name`, `icon`, `lat`, `lon`, `radius`, `notify`)
- `GET|PUT /api/settings` : réglages des alertes. `POST /api/notify/test` envoie une notification de test
- `GET /api/devices` : un téléphone par ligne, avec sa dernière position, son nom (`label`, `null` s'il n'a jamais été nommé) et sa couleur
- `POST /api/devices/label` : `{"user","device","label"}` pour nommer ou renommer. `Content-Type: application/json` est obligatoire
- `GET /api/config` : maison et seuils

## Variables d'environnement

- `DATABASE_URL` : chaîne de connexion Postgres (obligatoire)
- `PORT` : port d'écoute, 3000 par défaut
- `RETENTION_DAYS` : durée de conservation des positions en jours (30 par défaut), avec purge automatique toutes les heures
- `TRACK_HOURS` : période par défaut de `/api/track` en heures (6 par défaut)
- `STALE_MINUTES` : valeur par défaut du délai « téléphone silencieux » (45 min), modifiable ensuite dans l'interface
- `APP_URL` : URL de la carte, ouverte quand on touche une notification
- `NTFY_URL`, `NTFY_TOPIC`, `NTFY_TOKEN` : serveur ntfy, sujet et jeton de publication. Sans `NTFY_URL`, aucune notification n'est envoyée
- `GEOCODER` : `nominatim` (par défaut) pour retrouver l'adresse des arrêts hors lieux enregistrés, ou `off`. Les coordonnées sont alors envoyées à OpenStreetMap, arrondies à environ 100 m et mises en cache
- `HOME_LAT`, `HOME_LON`, `HOME_RADIUS_M` : ancien réglage. S'il est renseigné et qu'aucun lieu n'existe, le lieu « Maison » est créé au démarrage
- `TZ` : fuseau horaire des logs

## Développement local

Avec le PostgreSQL local (`localhost:5432`) :

```bash
sudo -u postgres psql -c "CREATE ROLE locamille LOGIN PASSWORD 'locamille_secret';" \
                      -c "CREATE DATABASE locamille OWNER locamille;"
cp .env.example .env
npm install
npm run dev          # migrations appliquées au démarrage
```

En local, il n'y a pas d'auth. Pour simuler un envoi :

```bash
curl -u fils:x -H 'X-Limit-D: iphone' \
  -d "{\"_type\":\"location\",\"lat\":43.56,\"lon\":7.07,\"tst\":$(date +%s),\"acc\":12,\"batt\":84,\"vel\":0,\"tid\":\"FS\"}" \
  http://localhost:3000/pub
```

## Déploiement

Un push sur `main` déclenche GitHub Actions : l'image est poussée sur `ghcr.io/buse974/locamille`, puis un SSH sur le VPS lance `docker compose pull && up -d`.

Sur le VPS, dans `~/infra/locamille/` :

- `docker-compose.yml` : voir `docker-compose.example.yml`
- `.env` : secrets, hors git

```bash
DB_PASSWORD=...
# Hash bcrypt générés avec : htpasswd -nbB <user> <mot de passe>
# Entre apostrophes pour que les $ ne soient pas interprétés.
BASIC_AUTH_USERS='fils:$2y$05$...,parent:$2y$05$...'
HOME_LAT=
HOME_LON=
```

Base : PostgreSQL installé sur le système du VPS, joignable depuis les containers via `172.17.0.1:5432`. Les migrations s'appliquent au démarrage du container (`npm run db:migrate` pour les lancer à la main).

### Notifications (ntfy)

Le serveur ntfy tourne sur le VPS (`~/infra/ntfy`, https://ntfy.51.77.223.61.nip.io). Personne n'y accède sans compte :

- `locamille-app` peut seulement publier sur le sujet `locamille`, avec le jeton `NTFY_TOKEN` rangé dans le `.env` de locamille ;
- `parent` peut seulement lire ce sujet : c'est le compte à saisir dans l'app ntfy du téléphone.

Pour ajouter un lecteur : `docker exec -it ntfy ntfy user add <nom>`, puis `docker exec ntfy ntfy access <nom> locamille read-only`.

Sur Android, l'app ntfy doit garder la **livraison instantanée** activée pour ce serveur (notification permanente), car un serveur auto-hébergé ne passe pas par Firebase.

Ajouter ou changer un compte : modifier `BASIC_AUTH_USERS` dans le `.env`, puis lancer `docker compose up -d`.
