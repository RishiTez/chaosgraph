// Shop launcher (AGENTS.md 3.1, 8): starts the 8 real Express services as child processes, with
// ports read from each service's manifest.json, and multiplexes their output into one log stream
// (every line prefixed with the service name). Ctrl+C (SIGINT) or SIGTERM stops all of them.
//
//   npm run shop        start the shop and keep it running
//
// Also importable: startShop() resolves once every service answers GET /health, and returns
// { ports, stop }. stop() resolves only after every child has exited, so no orphan is left behind.
// KNOWN LIMIT: if this process is killed with SIGKILL it cannot clean up, and its children keep
// running until stopped by hand.

import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVICES_DIR = path.join(ROOT, 'services');
const READY_TIMEOUT_MS = 15_000;
const STOP_GRACE_MS = 3_000;

/** Read every services/<name>/manifest.json; returns [{ name, port }] sorted by port. */
export function loadServices(servicesDir = SERVICES_DIR) {
  const services = readdirSync(servicesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const manifest = JSON.parse(readFileSync(path.join(servicesDir, d.name, 'manifest.json'), 'utf8'));
      if (manifest.name !== d.name) throw new Error(`manifest name '${manifest.name}' does not match folder '${d.name}'`);
      if (!Number.isInteger(manifest.port)) throw new Error(`manifest for '${d.name}' has no integer port`);
      return { name: d.name, port: manifest.port, dir: path.join(servicesDir, d.name) };
    })
    .sort((a, b) => a.port - b.port);
  if (new Set(services.map((s) => s.port)).size !== services.length) throw new Error('two services share a port');
  return services;
}

async function waitHealthy({ name, port }, deadline) {
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
      if (res.ok) return;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${name} did not answer /health on port ${port} in time (${lastErr?.message ?? 'no response'})`);
}

/**
 * @param {{ log?: (line: string) => void, servicesDir?: string }} [options]
 * @returns {Promise<{ ports: Record<string, number>, stop: () => Promise<void> }>}
 */
export async function startShop({ log = (line) => console.log(line), servicesDir = SERVICES_DIR } = {}) {
  const services = loadServices(servicesDir);
  const width = Math.max(...services.map((s) => s.name.length));
  const children = [];
  let stopping = null;

  function stop() {
    if (stopping) return stopping;
    stopping = Promise.all(
      children.map(
        ({ child, exited }) =>
          new Promise((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
            const killer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
            exited.then(() => {
              clearTimeout(killer);
              resolve();
            });
            child.kill('SIGTERM');
          }),
      ),
    ).then(() => undefined);
    return stopping;
  }

  for (const svc of services) {
    const child = spawn(process.execPath, ['index.js'], { cwd: svc.dir, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = new Promise((resolve) => child.once('close', resolve));
    const prefix = `[${svc.name.padEnd(width)}]`;
    for (const stream of [child.stdout, child.stderr]) {
      readline.createInterface({ input: stream }).on('line', (line) => log(`${prefix} ${line}`));
    }
    child.once('error', (err) => log(`${prefix} failed to start: ${err.message}`));
    children.push({ child, exited, svc });
  }

  try {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    const dead = new Promise((_, reject) => {
      for (const { child, svc } of children) {
        child.once('exit', (code, signal) => {
          if (!stopping) reject(new Error(`${svc.name} exited early (code ${code}, signal ${signal})`));
        });
      }
    });
    await Promise.race([Promise.all(services.map((s) => waitHealthy(s, deadline))), dead]);
  } catch (err) {
    await stop();
    throw err;
  }

  return { ports: Object.fromEntries(services.map((s) => [s.name, s.port])), stop };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    const shop = await startShop();
    console.log(`shop up: ${Object.entries(shop.ports).map(([n, p]) => `${n}:${p}`).join(' ')}  (Ctrl+C to stop)`);
    let shuttingDown = false;
    const shutdown = async (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`${signal} received, stopping shop`);
      await shop.stop();
      process.exit(0);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (err) {
    console.error(`shop failed to start: ${err.message}`);
    process.exit(1);
  }
}
