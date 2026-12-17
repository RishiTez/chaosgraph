import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { apiRouter } from './routes/index.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';

const require = createRequire(import.meta.url);
const CLIENT_DIR = fileURLToPath(new URL('../../client/', import.meta.url));
// React's package exports map hides umd/, so locate each package root via its main entry.
const umd = (pkg, file) => path.join(path.dirname(require.resolve(pkg)), 'umd', file);

export function createApp(config, deps = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/vendor/react.development.js', (_req, res) => res.sendFile(umd('react', 'react.development.js')));
  app.get('/vendor/react-dom.development.js', (_req, res) =>
    res.sendFile(umd('react-dom', 'react-dom.development.js')),
  );
  app.use('/api', apiRouter(config, deps));

  app.use(express.static(CLIENT_DIR, { index: 'index.html' }));

  app.use(notFound);
  app.use(errorHandler(config));
  return app;
}
