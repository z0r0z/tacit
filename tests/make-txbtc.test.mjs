// dapp/make-txbtc.sh as it is served (piped into `bash -s --`), with stand-ins for uname, id, apt-get, ps-visible systemd and memory, and the tools
// fetched from a local repository whose setup and runner only write down that they were called. Nothing here touches this machine's services or
// the network. What matters: the tools are the pinned commit or nothing runs; the seat's key is never asked for; the link names the maker; the maker
// joins while the setup still runs, and goes on afterwards; a second run starts nothing twice; another seat, a small machine and a bad address stop it.
// Run: node --test tests/make-txbtc.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = readFileSync(new URL('../dapp/make-txbtc.sh', import.meta.url), 'utf8'), SEAT = '0x1234567890abcdef1234567890abcdef12345678', MAKER = '0x' + 'ab'.repeat(20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15_000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) if (f()) return true; return false; };

function world({ mem = 264, limit = null, setup = 2 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'make-txbtc-')), bin = join(dir, 'bin'), repo = join(dir, 'repo'), calls = join(dir, 'calls');
  for (const d of [bin, join(repo, 'taxis/ops'), join(dir, 'proc'), join(dir, 'cgroup')]) mkdirSync(d, { recursive: true });
  const file = (p, body) => writeFileSync(p, body, { mode: 0o755 });
  file(join(bin, 'uname'), '#!/bin/sh\ncase "$1" in -m) echo x86_64 ;; -s) echo Linux ;; *) echo "Linux x86_64" ;; esac\n');
  file(join(bin, 'id'), '#!/bin/sh\necho 0\n'); file(join(bin, 'apt-get'), '#!/bin/sh\nexit 0\n');
  file(join(bin, 'setsid'), '#!/usr/bin/env python3\nimport os,sys\nos.setsid(); os.execvp(sys.argv[1], sys.argv[1:])\n');
  writeFileSync(join(dir, 'proc/meminfo'), `MemTotal:       ${mem}000000 kB\n`); if (limit) writeFileSync(join(dir, 'cgroup/memory.max'), `${limit}\n`);
  file(join(repo, 'taxis/ops/maker-setup.sh'), `#!/bin/bash\necho "setup \${1:-all}" >> ${calls}\n[ "\${1:-}" = first ] || { sleep ${setup}; echo "setup done" >> ${calls}; }\n`);
  file(join(repo, 'taxis/ops/maker-run.sh'), `#!/bin/bash\ncase \${2:-run} in account) echo ${MAKER}; exit ;; join-pass) [ -f ${join(dir, 'linked')} ]; exit ;; esac\necho "\${2:-run} holder=$HOLDER key=$KEY_FILE" >> ${calls}\ncase \${2:-run} in join|run) while :; do sleep 1; done ;; esac\n`.replaceAll('$HOLDER', '${HOLDER:-}').replaceAll('$KEY_FILE', '${KEY_FILE:-}'));
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'tools'); git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  return { dir, calls, repo, git, commit: git('rev-parse', 'HEAD'), home: join(dir, 'txbtc'), bin };
}
const go = (w, args = [SEAT], env = {}) => spawnSync('bash', ['-s', '--', ...args], { input: SCRIPT, encoding: 'utf8', timeout: 40_000,
  env: { PATH: `${w.bin}:${process.env.PATH}`, HOME: w.dir, TXBTC_HOME: w.home, TXBTC_REPO: `file://${w.repo}`, TXBTC_COMMIT: w.commit, TXBTC_PROC: join(w.dir, 'proc'), TXBTC_CGROUP: join(w.dir, 'cgroup'), TXBTC_SYSTEMD: join(w.dir, 'none'), TXBTC_MIN_GB: '0', TXBTC_AGAIN: '1', ...env } });
const calls = (w) => (existsSync(w.calls) ? readFileSync(w.calls, 'utf8').trim().split('\n') : []);

test('from nothing: the link, then joining while the setup runs, then the maker', async (t) => {
  const w = world(); t.after(() => go(w, ['--stop']));
  const r = go(w);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`https://tacit.finance/prove/#txbtc&maker=${MAKER}\n`), r.stdout);
  assert.equal(calls(w)[0], 'setup first', 'the account before the hour of building');
  assert.ok(await until(() => calls(w).some((c) => c.startsWith('run '))), calls(w).join('|'));
  const c = calls(w), k = join(w.home, 'maker/maker.key');
  assert.ok(c.indexOf(`join holder=${SEAT} key=${k}`) > 0 && c.indexOf(`join holder=${SEAT} key=${k}`) < c.indexOf('setup done'), 'it joins while the tools are built');
  assert.ok(c.indexOf(`run holder=${SEAT} key=${k}`) > c.indexOf('setup done'), 'the maker starts once they are');
  assert.equal(spawnSync('pgrep', ['-f', `${w.home}/maker join`]).status, 1, 'and the joining has ended');
  assert.equal(statSync(w.home).mode & 0o077, 0, 'nobody else reads the folder');
  // again: nothing twice, and nothing is built again
  const again = go(w); assert.equal(again.status, 0, again.stderr); await sleep(1500);
  assert.equal(calls(w).filter((x) => x.startsWith('run ')).length, 1); assert.equal(calls(w).filter((x) => x === 'setup all').length, 1);
  // stop: gone, and the same command brings it back without another setup
  assert.match(go(w, ['--stop']).stdout, /stopped/);
  assert.ok(await until(() => spawnSync('pgrep', ['-f', `${w.home}/(loop|run).sh|${w.home}/tacit-v2`]).status === 1), 'nothing is left running');
  assert.match(go(w, ['--status']).stdout, /^not running/); assert.ok(calls(w).some((x) => x.startsWith(`status holder=${SEAT}`)));
  go(w); assert.ok(await until(() => calls(w).filter((x) => x.startsWith('run ')).length === 2)); assert.equal(calls(w).filter((x) => x === 'setup all').length, 1);
  assert.match(go(w, ['--status']).stdout, /^running/);
});

test('a maker is one seat\'s: another address on the same machine is refused', async (t) => {
  const w = world({ setup: 0 }); t.after(() => go(w, ['--stop'])); go(w);
  const r = go(w, ['0x' + '9'.repeat(40)]);
  assert.equal(r.status, 1); assert.match(r.stderr, /makes shares for 0x1234567890abcdef1234567890abcdef12345678/);
  assert.equal(go(w, [SEAT.toUpperCase().replace('0X', '0x')]).status, 0, 'the same seat in capitals is the same seat');
});

test('a key of your own is used from where it is, and a missing one stops it', (t) => {
  const w = world({ setup: 0 }); t.after(() => go(w, ['--stop'])); const key = join(w.dir, 'my.key'); writeFileSync(key, 'x', { mode: 0o600 });
  assert.match(go(w, [SEAT], { KEY_FILE: join(w.dir, 'nope') }).stderr, /there is no file at/);
  assert.equal(go(w, [SEAT], { KEY_FILE: key }).status, 0);
  assert.match(readFileSync(join(w.home, 'run.sh'), 'utf8'), new RegExp(`KEY_FILE="${key}"`)); assert.equal(existsSync(join(w.home, 'maker/maker.key')), false);
});

test('a seat that has named this maker already is given no link to sign', (t) => {
  const w = world({ setup: 0 }); t.after(() => go(w, ['--stop'])); writeFileSync(join(w.dir, 'linked'), '');
  const r = go(w); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /nothing to sign/); assert.ok(!r.stdout.includes('&maker='), r.stdout);
});

test('what stops it before anything is fetched: no address, a key in place of one, too little memory, a small container, not root', () => {
  const w = world();
  for (const a of [[], ['0x1234'], ['0x' + 'g'.repeat(40)], ['0x' + 'a'.repeat(64)]]) { const r = go(w, a); assert.equal(r.status, 1, String(a)); assert.match(r.stderr, /give the account that holds your seat/); }
  assert.match(go(world({ mem: 64 })).stderr, /64 GB of memory to give/);
  assert.match(go(world({ mem: 515, limit: 64e9 })).stderr, /64 GB of memory to give/, 'a container is held to its own limit, not to its host');
  const u = world(); writeFileSync(join(u.bin, 'id'), '#!/bin/sh\necho 1000\n', { mode: 0o755 }); assert.match(go(u).stderr, /run it as root/);
  for (const x of [w, u]) assert.deepEqual(calls(x), []);
  assert.match(go(w, ['--status']).stderr, /nothing is set up/);
});

test('the tools are the pinned commit or nothing runs', () => {
  const w = world();
  assert.match(go(w, [SEAT], { TXBTC_COMMIT: 'f'.repeat(40) }).stderr, /did not download/);
  assert.match(go(w, [SEAT], { TXBTC_COMMIT: 'main; rm -rf x' }).stderr, /not a commit/);
  assert.match(go(w, [SEAT], { TXBTC_COMMIT: '0'.repeat(40) }).stderr, /names no tools yet/);
  assert.deepEqual(calls(w), []);
});

test('a download cut short runs nothing', () => {
  const w = world(), r = spawnSync('bash', ['-s', '--', SEAT], { input: SCRIPT.slice(0, SCRIPT.lastIndexOf('main "$@"')), encoding: 'utf8', env: { PATH: `${w.bin}:${process.env.PATH}`, HOME: w.dir, TXBTC_HOME: w.home } });
  assert.equal(r.stdout, ''); assert.equal(existsSync(w.home), false);
});
