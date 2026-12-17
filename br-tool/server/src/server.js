import { fileURLToPath } from 'node:url';
import { loadConfig } from './config/env.js';
import { createApp } from './app.js';
import { connectDb, disconnectDb } from './db.js';

/** Connects to Mongo (throws if MONGO_URI is missing) then listens. Returns {server, close}. */
export async function startServer(config) {
  await connectDb(config);
  const app = createApp(config);
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(config.port, () => resolve(s));
    s.once('error', reject);
  });
  const close = async () => {
    await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await disconnectDb();
  };
  return { server, close };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const config = loadConfig();
    const { server, close } = await startServer(config);
    console.log(`BR server listening on port ${server.address().port} (${config.nodeEnv})`);
    for (const sig of ['SIGINT', 'SIGTERM']) {
      process.on(sig, () => {
        console.log(`${sig} received, shutting down`);
        close().then(() => process.exit(0), () => process.exit(1));
      });
    }
  } catch (err) {
    console.error(`Startup failed: ${err.message}`);
    process.exit(1);
  }
}
