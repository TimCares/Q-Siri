// Run before OMP imports: all mutable runtime paths belong to this experiment.
import { mkdirSync, realpathSync, existsSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
export const experimentRoot = realpathSync(dirname(fileURLToPath(import.meta.url)));
function inside(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..' + '/') && rel !== '..' && !isAbsolute(rel));
}
// Check existing ancestors before creating anything, including symlink targets.
function contained(root, path) {
  if (!inside(root, path)) throw Error('Path must remain inside ' + root);
  let ancestor = path;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  if (!inside(root, realpathSync(ancestor))) throw Error('Symlink escapes experiment directory');
  return path;
}
export const stateRoot = contained(experimentRoot, join(experimentRoot, '.state'));
mkdirSync(stateRoot, { recursive: true });
export function stateDirectory(value = '.state/controller') {
  const path = contained(stateRoot, resolve(experimentRoot, value));
  mkdirSync(path, { recursive: true });
  return path;
}
export function evidencePath(name) {
  const root = contained(experimentRoot, join(experimentRoot, 'evidence'));
  mkdirSync(root, { recursive: true });
  return contained(root, join(root, name));
}
// Override inherited profile/cache/temp locations only for these fixture processes.
// HOME and credentials are never read, copied or reassigned here.
for (const [key, path] of Object.entries({
  PI_CODING_AGENT_DIR: stateDirectory('.state/agent'),
  XDG_CACHE_HOME: stateDirectory('.state/cache'),
  XDG_DATA_HOME: stateDirectory('.state/data'),
  XDG_CONFIG_HOME: stateDirectory('.state/config'),
  TMPDIR: stateDirectory('.state/tmp'),
  BUN_INSTALL_CACHE_DIR: stateDirectory('.state/bun-cache'),
})) process.env[key] = path;
process.env.OMP_PROFILE = '';
process.env.PI_PROFILE = '';
