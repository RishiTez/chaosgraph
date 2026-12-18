// One-command launcher (AGENTS.md 2): starts the 8 shop services, then the BR server (API and UI).
// Ctrl+C (SIGINT), SIGTERM or SIGHUP stops all of them; so does the BR server exiting on its own.
//
//   npm start
//
// MongoDB is external: this script neither starts nor stops it. Settings come from
// br-tool/server/.env if present, else from the environment; with neither, MONGO_URI defaults to a
// local database and the default is logged.
// KNOWN LIMIT: if this process is killed with SIGKILL it cannot clean up, and its children keep
// running until stopped by hand.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startShop } from './shop.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BR_DIR = path.join(ROOT, 'br-tool', 'server');
const DEFAULT_MONGO_URI = 'mongodb://127.0.0.1:27017/chaosgraph';
const STOP_GRACE_MS = 5_000;

let shop = null;
let br = null; // { child, exited }
let shuttingDown = null;

function startBrServer() {
  const args = ['src/server.js'];
  const env = { ...process.env };
  if (existsSync(path.join(BR_DIR, '.env'))) {
    args.unshift('--env-file=.env');
  } else if (!env.MONGO_URI) {
    env.MONGO_URI = DEFAULT_MONGO_URI;
    console.log(`MONGO_URI not set, using ${DEFAULT_MONGO_URI}`);
  }
  const child = spawn(process.execPath, args, { cwd: BR_DIR, env, stdio: 'inherit' });
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve(signal ?? `code ${code}`));
    child.once('error', (err) => resolve(err.message));
  });
  return { child, exited };
}

async function stopBrServer() {
  if (!br || br.child.exitCode !== null || br.child.signalCode !== null) return;
  const killer = setTimeout(() => br.child.kill('SIGKILL'), STOP_GRACE_MS);
  br.child.kill('SIGTERM');
  await br.exited;
  clearTimeout(killer);
}

// The BR server stops first so its poller does not see the shop disappearing.
function shutdown(reason, exitCode) {
  shuttingDown ??= (async () => {
    console.log(`${reason}, stopping all services`);
    await starting; // a signal can arrive while the shop is still booting
    await stopBrServer();
    await shop?.stop();
    console.log('all services stopped');
    process.exit(exitCode);
  })();
}

async function start() {
  try {
    shop = await startShop();
    if (shuttingDown) return;
    br = startBrServer();
    br.exited.then((how) => shutdown(`BR server exited (${how})`, 1));
  } catch (err) {
    // startShop has already stopped its own children. During a shutdown this is expected.
    if (!shuttingDown) {
      console.error(`startup failed: ${err.message}`);
      process.exit(1);
    }
  }
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => shutdown(`${sig} received`, 0));
}
const starting = start();
