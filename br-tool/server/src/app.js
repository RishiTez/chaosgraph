import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { apiRouter } from './routes/index.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';
import { shopForwarder } from './shop/forwarder.js';

const require = createRequire(import.meta.url);
const CLIENT_DIR = fileURLToPath(new URL('../../client/', import.meta.url));
const SHOP_DIR = fileURLToPath(new URL('../../shop/', import.meta.url));
const THRESHOLDS_FILE = require.resolve('@chaosgraph/shared/thresholds.js');
// React's package exports map hides umd/, so locate each package root via its main entry.
const umd = (pkg, file) => path.join(path.dirname(require.resolve(pkg)), 'umd', file);

// The repo may be cloned under a dot-directory (e.g. ~/.local); sendFile would 404 on it by default.
const SEND_OPTS = { dotfiles: 'allow' };

export function createApp(config, deps = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/vendor/react.development.js', (_req, res) => res.sendFile(umd('react', 'react.development.js'), SEND_OPTS));
  app.get('/vendor/react-dom.development.js', (_req, res) =>
    res.sendFile(umd('react-dom', 'react-dom.development.js'), SEND_OPTS),
  );
  app.use('/api', apiRouter(config, deps));

  // Storefront UI and its narrow forwarder to the gateway. deps.shop overrides are for tests.
  app.use('/shop-api', shopForwarder(deps.shop));
  app.get('/shop/thresholds.js', (_req, res) => res.sendFile(THRESHOLDS_FILE, SEND_OPTS));
  app.use('/shop', express.static(SHOP_DIR, { index: 'index.html' }));

  app.use(express.static(CLIENT_DIR, { index: 'index.html' }));

  app.use(notFound);
  app.use(errorHandler(config));
  return app;
}
