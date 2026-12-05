import express from 'express';
import { config } from './config.js';
import { pool } from './db.js';
import { counters, errorHandler, notFoundHandler, requestContext } from './middleware/core.js';
import { auth } from './modules/auth.js';
import { billing } from './modules/billing.js';
import { catalog } from './modules/catalog.js';
import { media, storage } from './modules/media.js';
import { playback } from './modules/playback.js';
import { playlists } from './modules/playlists.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestContext);
  app.use((req, res, next) => { // minimal security headers + CORS allow-list
    res.set({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
    if (req.get('origin') === config.corsOrigin) {
      res.set({ 'access-control-allow-origin': config.corsOrigin, 'access-control-allow-headers': 'authorization,content-type,idempotency-key,x-request-id', 'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE', vary: 'Origin' });
      if (req.method === 'OPTIONS') return res.status(204).end();
    }
    next();
  });

  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  app.get('/readyz', async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready' }); } catch { res.status(503).json({ status: 'database unavailable' }); }
  });
  app.get('/metrics', (_req, res) => {
    const lines = ['# TYPE http_requests_total counter'];
    for (const [k, v] of counters.requests) { const [m, r, s] = k.split(' '); lines.push(`http_requests_total{method="${m}",route="${r}",status="${s}"} ${v}`); }
    lines.push('# TYPE process_uptime_seconds gauge', `process_uptime_seconds ${Math.round((Date.now() - counters.startedAt) / 1000)}`);
    res.type('text/plain').send(`${lines.join('\n')}\n`);
  });

  // The webhook needs the raw body, so it is mounted before the JSON parser.
  app.use('/api/v1', billing);
  app.use(express.json({ limit: '100kb' }));
  app.use('/api/v1', auth, catalog, playback, media, playlists);
  app.use(storage); // sandbox storage + CDN paths (/sandbox-storage, /cdn) live at the root, like a separate host would
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
