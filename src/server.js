import express from 'express';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config } from './config.js';
import { pool, purge } from './db.js';
import { migrate } from './migrate.js';
import { owntracks } from './owntracks.js';
import { api } from './api.js';

const app = express();
// Derrière Traefik : respecte X-Forwarded-For / -Proto / -Host.
app.set('trust proxy', true);
app.disable('x-powered-by');

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// OwnTracks envoie parfois sans Content-Type exact : on parse tout corps comme JSON.
app.use(express.json({ limit: '100kb', type: () => true, strict: false }));

app.use(owntracks);
app.use('/api', api);
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public')));

// JSON mal formé sur /pub : répondre quand même 200 [] (contrat OwnTracks).
app.use((err, req, res, _next) => {
  if (req.path === '/pub' && err.type === 'entity.parse.failed') {
    console.warn('[pub] JSON invalide, ignoré');
    return res.status(200).json([]);
  }
  if ((err.status || 500) >= 500) console.error(err);
  else console.warn(`[${req.method} ${req.path}] ${err.status} ${err.message}`);
  res.status(err.status || 500).json({ error: err.expose ? err.message : 'erreur serveur' });
});

await migrate();
const runPurge = () =>
  purge(config.retentionDays)
    .then((n) => n && console.info(`[purge] ${n} lignes supprimées (> ${config.retentionDays} j)`))
    .catch((e) => console.error('[purge]', e));
runPurge();
const purgeTimer = setInterval(runPurge, 3600 * 1000);

const server = app.listen(config.port, () => console.log(`locamille sur le port ${config.port}`));

const stop = () => {
  clearInterval(purgeTimer);
  server.close(() => pool.end().then(() => process.exit(0)));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
