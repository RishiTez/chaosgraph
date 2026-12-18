// One-command launcher (AGENTS.md 2): starts MongoDB if needed, the 8 shop services, then the BR
// server (API and UI).
// Ctrl+C (SIGINT), SIGTERM or SIGHUP stops all of them; so does the BR server exiting on its own.
//
//   npm start
//
// Settings come from br-tool/server/.env if present, else from the environment; either way MongoDB
// is then external and left alone. With neither, the local port 27017 is used: a MongoDB already
// listening there is reused (and left running), otherwise `mongod` from PATH is started with its
// data in .mongo-data/ and stopped on exit.
// KNOWN LIMIT: if this process is killed with SIGKILL it cannot clean up, and its children keep
// running until stopped by hand.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startShop } from './shop.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BR_DIR = path.join(ROOT, 'br-tool', 'server');
const MONGO_PORT = 27017;
const DEFAULT_MONGO_URI = `mongodb://127.0.0.1:${MONGO_PORT}/chaosgraph`;
const MONGO_DATA_DIR = path.join(ROOT, '.mongo-data');
const MONGO_READY_TIMEOUT_MS = 30_000;
const STOP_GRACE_MS = 5_000;

let shop = null;
let br = null; // { child, exited }
let mongo = null; // { child, exited }, only when this script started mongod
let shuttingDown = null;

function track(child) {
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve(signal ?? `code ${code}`));
    child.once('error', (err) => resolve(err.message));
  });
  return { child, exited };
}

async function stopChild(proc) {
  if (!proc || proc.child.exitCode !== null || proc.child.signalCode !== null) return;
  const killer = setTimeout(() => proc.child.kill('SIGKILL'), STOP_GRACE_MS);
  proc.child.kill('SIGTERM');
  await proc.exited;
  clearTimeout(killer);
}

const isListening = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (up) => {
      socket.destroy();
      resolve(up);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

async function ensureMongo() {
  if (existsSync(path.join(BR_DIR, '.env')) || process.env.MONGO_URI) return;
  if (await isListening(MONGO_PORT)) {
    console.log(`using the MongoDB already listening on port ${MONGO_PORT}`);
    return;
  }

  mkdirSync(MONGO_DATA_DIR, { recursive: true });
  const logPath = path.join(MONGO_DATA_DIR, 'mongod.log');
  console.log(`starting mongod on port ${MONGO_PORT} (data and log in ${MONGO_DATA_DIR})`);
  // detached: Ctrl+C must not reach mongod before the BR server has disconnected.
  mongo = track(
    spawn(
      'mongod',
      ['--dbpath', MONGO_DATA_DIR, '--port', String(MONGO_PORT), '--bind_ip', '127.0.0.1', '--logpath', logPath, '--logappend'],
      { stdio: 'ignore', detached: true },
    ),
  );
  let gone = null;
  mongo.exited.then((how) => {
    gone = how;
  });

  const deadline = Date.now() + MONGO_READY_TIMEOUT_MS;
  while (!(await isListening(MONGO_PORT))) {
    if (gone) throw new Error(`mongod did not start (${gone}); is MongoDB installed? See ${logPath}`);
    if (Date.now() > deadline) throw new Error(`mongod was not ready in time; see ${logPath}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  mongo.exited.then((how) => shutdown(`mongod exited (${how})`, 1));
}

function startBrServer() {
  const args = ['src/server.js'];
  const env = { ...process.env };
  if (existsSync(path.join(BR_DIR, '.env'))) {
    args.unshift('--env-file=.env');
  } else if (!env.MONGO_URI) {
    env.MONGO_URI = DEFAULT_MONGO_URI;
    console.log(`MONGO_URI not set, using ${DEFAULT_MONGO_URI}`);
  }
  return track(spawn(process.execPath, args, { cwd: BR_DIR, env, stdio: 'inherit' }));
}

// The BR server stops first so its poller does not see the shop disappearing.
function shutdown(reason, exitCode) {
  shuttingDown ??= (async () => {
    console.log(`${reason}, stopping all services`);
    await starting; // a signal can arrive while the shop is still booting
    await stopChild(br);
    await shop?.stop();
    await stopChild(mongo);
    console.log('all services stopped');
    process.exit(exitCode);
  })();
}

async function start() {
  try {
    await ensureMongo();
    if (shuttingDown) return;
    shop = await startShop();
    if (shuttingDown) return;
    br = startBrServer();
    br.exited.then((how) => shutdown(`BR server exited (${how})`, 1));
  } catch (err) {
    // startShop has already stopped its own children. During a shutdown this is expected.
    if (!shuttingDown) shutdown(`startup failed: ${err.message}`, 1);
  }
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => shutdown(`${sig} received`, 0));
}
const starting = start();
