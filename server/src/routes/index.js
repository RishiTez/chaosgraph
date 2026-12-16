import { Router } from 'express';
import { healthRouter } from './health.js';

export function apiRouter() {
  const router = Router();
  router.use('/health', healthRouter());
  return router;
}
