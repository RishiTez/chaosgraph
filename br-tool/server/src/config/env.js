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
    pollIntervalMs: positiveInt(env, 'POLL_INTERVAL_MS', 1000),
    phaseDurationsMs: Object.freeze({
      baseline: positiveInt(env, 'BASELINE_MS', 10000),
      hold: positiveInt(env, 'HOLD_MS', 30000),
      recoveryMax: positiveInt(env, 'RECOVERY_MAX_MS', 30000),
    }),
  });
}
