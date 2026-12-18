import { Router } from 'express';
import { healthRouter } from './health.js';
import { analyzerRouter, experimentRouter } from '../api/routes.js';

export function apiRouter(config, deps = {}) {
  const router = Router();
  router.use('/health', healthRouter());
  router.use(
    '/',
    analyzerRouter({
      servicesPath: config.servicesPath,
      store: deps.snapshotStore,
      experiments: deps.experimentStore,
    }),
  );
  router.use(
    '/',
    experimentRouter({
      servicesPath: config.servicesPath,
      durations: config.phaseDurationsMs,
      pollIntervalMs: config.pollIntervalMs,
      store: deps.experimentStore,
      runOptions: deps.runOptions,
    }),
  );
  return router;
}
