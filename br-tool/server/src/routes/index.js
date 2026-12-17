import { Router } from 'express';
import { healthRouter } from './health.js';
import { analyzerRouter } from '../api/routes.js';

export function apiRouter(config, deps = {}) {
  const router = Router();
  router.use('/health', healthRouter());
  router.use('/', analyzerRouter({ servicesPath: config.servicesPath, store: deps.snapshotStore }));
  return router;
}
