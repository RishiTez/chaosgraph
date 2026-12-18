import { DURATION_LIMITS_SEC } from './durationLimits.js';
import { POLL_TIMEOUT_MS } from './polling.js';

const NODE_ENVS = ['development', 'test', 'production'];

function fail(message) {
  throw new Error(`Invalid environment configuration: ${message}`);
}

function positiveInt(env, key, fallback) {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) fail(`${key} must be a positive integer, got "${raw}"`);
  return n;
}

// A default phase duration, held to the same rule as a per-run value so the UI's prefill is valid.
function durationMs(env, key, field, fallback) {
  const ms = positiveInt(env, key, fallback);
  const { min, max } = DURATION_LIMITS_SEC[field];
  if (ms % 1000 !== 0 || ms < min * 1000 || ms > max * 1000) {
    fail(`${key} must be whole seconds between ${min * 1000} and ${max * 1000}, got "${env[key]}"`);
  }
  return ms;
}

function pollInterval(env) {
  const ms = positiveInt(env, 'POLL_INTERVAL_MS', 1000);
  if (ms <= POLL_TIMEOUT_MS) {
    fail(`POLL_INTERVAL_MS must be greater than the ${POLL_TIMEOUT_MS} ms health probe timeout, got "${env.POLL_INTERVAL_MS}"`);
  }
  return ms;
}

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV ?? 'development';
  if (!NODE_ENVS.includes(nodeEnv)) {
    fail(`NODE_ENV must be one of ${NODE_ENVS.join(', ')}, got "${nodeEnv}"`);
  }

  const port = Number(env.PORT ?? 4100);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    fail(`PORT must be an integer between 0 and 65535, got "${env.PORT}"`);
  }

  const corsOrigins = (env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (nodeEnv === 'production' && corsOrigins.length === 0) {
    fail('CORS_ORIGINS must be set in production');
  }

  const mongoUri = env.MONGO_URI?.trim() || undefined;
  const servicesPath = env.SERVICES_PATH?.trim() || '../../services';

  return Object.freeze({
    nodeEnv,
    port,
    corsOrigins,
    mongoUri,
    servicesPath,
    pollIntervalMs: pollInterval(env),
    phaseDurationsMs: Object.freeze({
      baseline: durationMs(env, 'BASELINE_MS', 'baselineSec', 10000),
      hold: durationMs(env, 'HOLD_MS', 'holdSec', 30000),
      recoveryMax: durationMs(env, 'RECOVERY_MAX_MS', 'recoveryMaxSec', 30000),
    }),
  });
}
