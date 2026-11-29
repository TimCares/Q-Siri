import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Host shell for oh-my-pi spawn paths. The bash tool itself runs in oh-my-pi's
 * embedded shell; macOS sandbox-exec is what keeps that shell's writes in the job folder.
 * This wrapper is the shell oh-my-pi uses when it spawns a host shell. It starts in the
 * job folder and skips a command once the working directory has left that folder.
 */
const WRAPPER = `#!/bin/bash
set +e
if [ -z "\${QSIRI_OPEN_JOB}" ] || [ ! -d "\${QSIRI_OPEN_JOB}" ]; then
  echo "shell refused: job folder is missing" >&2
  exit 126
fi
cd "\${QSIRI_OPEN_JOB}" || exit 126
rc="\${QSIRI_OPEN_JOB}/.omp-home/bash-rc"
cmd=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-c" ]; then
    cmd=$arg
    break
  fi
  prev=$arg
done
if [ -n "$cmd" ]; then
  exec /bin/bash --noprofile --norc -c 'source "$1" || exit 126; eval "$2"' _ "$rc" "$cmd"
fi
export BASH_ENV="$rc"
exec /bin/bash --noprofile --norc "$@"
`;

const RC = `cd "\${QSIRI_OPEN_JOB}" || exit 126
shopt -s extdebug
qsiri_stay_inside() {
  trap - DEBUG
  local here root
  root=$(cd "\${QSIRI_OPEN_JOB}" && pwd -P) || exit 126
  here=$(pwd -P 2>/dev/null) || exit 126
  case "\${here}/" in
    "\${root}/"*) trap 'qsiri_stay_inside' DEBUG; return 0 ;;
  esac
  cd "\${root}" || exit 126
  echo "shell refused: that command left the job folder" >&2
  trap 'qsiri_stay_inside' DEBUG
  return 1
}
trap 'qsiri_stay_inside' DEBUG
`;

export function installJobShell(jobDir) {
  const home = path.join(jobDir, '.omp-home');
  mkdirSync(home, { recursive: true });
  const shellPath = path.join(home, 'bash');
  const configPath = path.join(home, 'shell.yml');
  writeFileSync(shellPath, WRAPPER);
  chmodSync(shellPath, 0o755);
  writeFileSync(path.join(home, 'bash-rc'), RC);
  writeFileSync(configPath, `shellPath: ${shellPath}\n`);
  return { shellPath, configPath };
}
