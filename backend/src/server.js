import 'dotenv/config';

import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import { pool } from '../db/index.js';
import { isAllowedLocalHttpOrigin } from './consts.js';

import googleAuthRouter from './google-auth.js';
import microsoftAuthRouter from './microsoft-auth.js';
import outlookSyncRouter from './routes/outlook-sync.js';
import reportsRouter from './routes/reports.js';

import pubsubEmailWebhook from './pubsub-email-webhook.js';

import schaduledGmailWatchRouter from './shaduled-gmail-watch.js';
import scheduledUnreplyRouter from './scheduled-unreply-handler.js';

import smsWebhookRouter, { telnyxSmsWebhook } from './sms-webhook.js';

import authRouter       from './routes/auth.js';
import settingsRouter   from './routes/settings.js';
import onboardingRouter from './routes/onboarding.js';
import dashboardRouter  from './routes/dashboard.js';
import leadsRouter      from './routes/leads.js';
import propertiesRouter from './routes/properties.js';
import messagesRouter   from './routes/messages.js';
import notesRouter      from './routes/notes.js';
import demoRouter from './routes/demo.js';
import zapierRouter from './routes/zapier.js';
import maintenanceRouter from './routes/maintenance.js';

const app = express();
const production = process.env.NODE_ENV === 'production';
const frontendOrigin = process.env.FRONTEND_URL ?? 'http://localhost:5173';
const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);

if (!Number.isInteger(proxyHops) || proxyHops < 0) throw new Error('TRUST_PROXY_HOPS must be a non-negative integer');
if (!process.env.DATABASE_URL || !process.env.JWT_SECRET) throw new Error('DATABASE_URL and JWT_SECRET are required');
if (production) {
  for (const key of ['JWT_SECRET', 'PASSWORD_RESET_SECRET']) {
    if ((process.env[key]?.length ?? 0) < 32) throw new Error(`${key} must be at least 32 characters`);
  }
  if (process.env.JWT_SECRET === process.env.PASSWORD_RESET_SECRET) throw new Error('Use distinct JWT and password-reset secrets');
  for (const key of ['FRONTEND_URL', 'APP_BASE_URL']) {
    const value = new URL(process.env[key]);
    if ((value.protocol !== 'https:' || value.origin !== process.env[key]) && !isAllowedLocalHttpOrigin(process.env[key])) {
      throw new Error(`${key} must be an HTTPS origin or an explicitly enabled loopback HTTP origin`);
    }
  }
}

app.set('trust proxy', proxyHops);
app.use(helmet({
  strictTransportSecurity: false,
  crossOriginEmbedderPolicy: false,
  // OpenStreetMap's tile servers require a Referer and serve "Access blocked"
  // tiles without one. Send only the origin to other sites, never the full URL.
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  contentSecurityPolicy: {
    directives: {
      imgSrc: ["'self'", 'data:', 'https://tile.openstreetmap.org', 'https://placehold.co'],
      upgradeInsecureRequests: null,
    },
  },
}));

app.use(cookieParser());
app.use(cors({
  origin: frontendOrigin,
  credentials: true,
}));
app.post('/webhook/telnyx/sms', express.raw({ type: 'application/json' }), telnyxSmsWebhook);
app.use(express.json());

app.use(['/api', '/auth/google', '/auth/microsoft'], (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const origin = req.get('Origin');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && origin !== frontendOrigin) {
    return res.status(403).json({ error: 'Request origin is not allowed.' });
  }
  next();
});

function limit(limit, { skipSuccessfulRequests = false } = {}) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    skipSuccessfulRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    validate: { xForwardedForHeader: proxyHops !== 0 },
    message: { error: 'Too many requests. Try again later.' },
  });
}

app.use('/api/auth/login', limit(20, { skipSuccessfulRequests: true }));
app.use(['/api/auth/signup', '/api/auth/change-password'], limit(30));
app.use('/api/auth/email/verification', limit(5));
app.use('/api/auth/email/confirm', limit(30));
app.use('/api/settings/notification-phone', limit(20));

app.use('/auth/google', googleAuthRouter);
app.use('/auth/microsoft', microsoftAuthRouter);

app.use('/webhook', pubsubEmailWebhook);
app.use('/webhook', smsWebhookRouter);
app.use('/webhook', zapierRouter);

app.use('/schaduler', schaduledGmailWatchRouter);
app.use('/schaduler', scheduledUnreplyRouter);
app.use('/schaduler', maintenanceRouter);
app.use('/schaduler', outlookSyncRouter);
app.use('/schaduler', reportsRouter);

app.use('/api/auth',       authRouter);
app.use('/api/settings',   settingsRouter);
app.use('/api/onboarding', onboardingRouter);
app.use('/api/dashboard',  dashboardRouter);
app.use('/api/leads',      leadsRouter);
app.use('/api/properties', propertiesRouter);
app.use('/api/messages',   messagesRouter);
app.use('/api/notes',      notesRouter);
app.use('/api/demo', demoRouter);

app.get('/healthz', (_req, res) => res.status(200).json({ status: 'ok' }));
const expectedMigrations = readdirSync(new URL('../db/migrations/', import.meta.url)).filter(name => /^\d{4}_.+\.sql$/.test(name));
app.get('/readyz', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const { rowCount } = await pool.query('SELECT name FROM public.keystone_migrations WHERE name = ANY($1)', [expectedMigrations]);
    if (rowCount === expectedMigrations.length) return res.json({ status: 'ready' });
  } catch (error) {
    console.error('Database readiness check failed:', error.code ?? error.name);
  }
  return res.status(503).json({ status: 'unavailable' });
});

// The container serves the built frontend from the same origin as the API.
if (production) {
  const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
  app.use(express.static(frontendDir));
  app.get(/.*/, (req, res, next) => {
    if (/^\/(api|auth|webhook|schaduler|assets)(\/|$)/.test(req.path) || path.extname(req.path)) return next();
    res.sendFile(path.join(frontendDir, 'index.html'));
  });
}

app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed request body.' });
  if (error.status === 413) return res.status(413).json({ error: 'Request is too large.' });
  if (error.status === 400 || error.status === 415) return res.status(error.status).json({ error: 'Invalid request.' });
  console.error('Request failed:', error.code ?? error.name);
  return res.status(500).json({ error: 'Internal server error.' });
});

const port = Number(process.env.PORT ?? 8080);
const server = app.listen(port, () => console.log(`Server running on port ${server.address().port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(async () => { await pool.end(); });
  });
}
