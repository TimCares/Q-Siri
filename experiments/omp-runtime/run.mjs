// Caller-independent launcher, including dependency installation and its caches.
import { experimentRoot } from './paths.mjs';
import { spawnSync } from 'node:child_process';
import { resolveBun } from './bun-runtime.mjs';
const [operation, ...args] = process.argv.slice(2);
const commands = {
  setup: ['setup-bun.mjs'],
  'gemini-check': ['gemini-check.ts'],
  'gemini-test': ['gemini-check.test.ts'],
  'gemini-runtime': ['gemini-runtime.ts'],
  'gemini-runtime-test': ['gemini-runtime.test.ts'],
  install: ['install', '--frozen-lockfile'],
  preflight: ['preflight.ts'],
  sdk: ['sdk-probe.ts'],
  controller: ['controller.ts'],
  check: ['check.mjs'],
  layout: ['layout-check.mjs'],
};
if (!Object.hasOwn(commands, operation) || (operation !== 'controller' && args.length)) {
  throw Error('Usage: node <experiment>/run.mjs setup|install|preflight|gemini-check|gemini-test|gemini-runtime|gemini-runtime-test|sdk|check|layout|controller [state-directory]');
}
let bun;
if(operation!=='setup') {
  try { bun=resolveBun(); } catch(error) { console.error(error.message); process.exit(1); }
  process.env.BUN_BIN=bun;
}
const nodeOperation = ['setup','check','layout'].includes(operation);
const result = spawnSync(nodeOperation ? process.execPath : bun, [...commands[operation], ...args], {
  cwd: experimentRoot, env: process.env, stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
