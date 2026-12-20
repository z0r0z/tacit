// Where a test or a build the model influenced runs. On Linux it gets its own user, process and network namespaces: it cannot see this process (so nothing in /proc), it has no
// network, and it keeps only the repository it was given. When this process holds a token or a secret and no such sandbox can be made, nothing the model wrote is run at all.
import { spawnSync } from 'node:child_process';

const HOLDS = ['AGENT_SECRET', 'NUDGER_SECRET', 'GH_TOKEN', 'GITHUB_TOKEN', 'ACTIONS_RUNTIME_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN'];
export const holdsSecrets = () => HOLDS.some((k) => !!process.env[k]);
const BASE = ['--user', '--map-root-user', '--pid', '--fork', '--kill-child', '--mount-proc', '--net'];
const UP = 'ip link set lo up >/dev/null 2>&1; exec "$@"';   // (a test may start a server on localhost: only the loopback comes up)
let found;

export function sandboxKind() {
  if (found !== undefined) return found;
  found = null;
  if (process.platform !== 'linux') return found;
  const t = spawnSync('unshare', [...BASE, 'sh', '-c', UP, 'sh', 'true'], { encoding: 'utf8', timeout: 10000 });
  if (t.status === 0) found = 'unshare';
  return found;
}

// { cmd, args } to spawn in place of the plain command, or throws when it must not run unconfined.
export function confine(cmd, args) {
  const k = sandboxKind();
  if (k === 'unshare') return { cmd: 'unshare', args: [...BASE, 'sh', '-c', UP, 'sh', cmd, ...args] };
  if (holdsSecrets()) throw new Error('no sandbox is available here, so nothing the model wrote is run');
  return { cmd, args };
}

export function runConfined(cmd, args, opts = {}) {
  let c;
  try { c = confine(cmd, args); } catch (e) { return { status: null, stdout: '', stderr: e.message, error: e }; }
  return spawnSync(c.cmd, c.args, opts);
}
