// Caller-independent launcher, including dependency installation and its caches.
import { experimentRoot } from './paths.mjs';
import { spawnSync } from 'node:child_process';
const [operation, ...args] = process.argv.slice(2);
const commands = {
  install: ['install', '--frozen-lockfile'],
  preflight: ['preflight.ts'],
  sdk: ['sdk-probe.ts'],
  controller: ['controller.ts'],
  check: ['check.mjs'],
  layout: ['layout-check.mjs'],
};
if (!Object.hasOwn(commands, operation) || (operation !== 'controller' && args.length)) {
  throw Error('Usage: node <experiment>/run.mjs install|preflight|sdk|check|layout|controller [state-directory]');
}
const bun = process.env.BUN_BIN ?? 'bun';
const nodeOperation = operation === 'check' || operation === 'layout';
const result = spawnSync(nodeOperation ? process.execPath : bun, [...commands[operation], ...args], {
  cwd: experimentRoot, env: process.env, stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
