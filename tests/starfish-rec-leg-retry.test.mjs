// contracts/starfish/e2e/prove-ziren-rec-leg.sh proves the zk wrap again when steps 4-5 find no grinding nonce (a search of the field's own
// elements finds none about once in 120 proofs at the plain shrink's 28 bits), and stops at once on any other failure. Stub provers stand
// in for the fork's examples; the script is stopped at its export step, which is not under test. Needs GNU time (`/usr/bin/time -f`), so it
// runs on Linux only.
//   node tests/starfish-rec-leg-retry.test.mjs
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'linux') { console.log('starfish-rec-leg-retry: skipped (GNU time is Linux)'); process.exit(0); }

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'contracts/starfish/e2e/prove-ziren-rec-leg.sh');
const stub = (path, body) => { writeFileSync(path, `#!/bin/bash\n${body}\n`); chmodSync(path, 0o755); };

function run(mode, fails) {
  const d = mkdtempSync(join(tmpdir(), 'rec-leg-retry-'));
  const count = (name) => join(d, name);
  writeFileSync(count('wraps'), ''); writeFileSync(count('recs'), '');
  const pvBytes = Buffer.from([1, 2, 3, 4]);
  const comp = join(d, 'compressed'); mkdirSync(comp);
  writeFileSync(join(comp, 'public_values.bin'), pvBytes); writeFileSync(join(comp, 'proof.bin'), 'p'); writeFileSync(join(comp, 'program.elf'), 'e');
  stub(join(d, 'wrap'), `[ "$1" = --build-info ] && { echo "zk-test-hooks off"; exit 0; }\necho x >> ${count('wraps')}\nmkdir -p "$4"; echo w > "$4/zk_p2_wrap.bin"`);
  stub(join(d, 'rec'), `[ "$1" = --build-info ] && { echo "zk-test-hooks off"; exit 0; }
echo x >> ${count('recs')}
n=$(wc -l < ${count('recs')})
if [ "$n" -le ${fails} ]; then
  case ${mode} in
    grind) echo "thread 'main' panicked: windowed_host_grind: failed to find a PoW witness" >&2 ;;
    other) echo "step 4: the wrap did not verify" >&2 ;;
  esac
  exit 101
fi
mkdir -p "$2"; echo s > "$2/step4.bin"; echo s > "$2/shrink.bin"`);
  stub(join(d, 'export'), 'echo "export reached" >&2; exit 7');
  mkdirSync(join(d, 'ops')); mkdirSync(join(d, 'build'));
  writeFileSync(join(d, 'in.bin'), 'in');
  const r = spawnSync('bash', [SCRIPT, join(d, 'in.bin'), join(d, 'out'), '0x01020304'], {
    encoding: 'utf8',
    env: { ...process.env, ZK_P2_WRAP: join(d, 'wrap'), ZK_REC_LEG: join(d, 'rec'), EXPORT_FIXTURE: join(d, 'export'), OPSUCCINCT: join(d, 'ops'),
      ZIREN_BUILD: join(d, 'build'), ZIREN_VKEY: '0x00', ZIREN_COMPRESSED: comp, ZIREN_LEG_WORK: d, ZK_REC_ATTEMPTS: '4', ZK_REC_SERVE: '' },
  });
  const lines = (f) => readFileSync(count(f), 'utf8').split('\n').filter(Boolean).length;
  return { ...r, wraps: lines('wraps'), recs: lines('recs'), exported: r.stderr.includes('export reached') };
}

// no grinding nonce twice: the wrap is proven a third time and the leg goes on
let r = run('grind', 2);
assert.equal(r.wraps, 3, r.stderr); assert.equal(r.recs, 3); assert.ok(r.exported, 'it went on to the export step');
assert.match(r.stderr, /proving the wrap again/);

// no nonce ever: it stops after its attempts and says why
r = run('grind', 99);
assert.equal(r.wraps, 4); assert.equal(r.recs, 4); assert.ok(!r.exported); assert.notEqual(r.status, 0);
assert.match(r.stderr, /PoW witness/);

// any other failure stops the leg at the first
r = run('other', 99);
assert.equal(r.wraps, 1); assert.equal(r.recs, 1); assert.ok(!r.exported); assert.notEqual(r.status, 0);
assert.match(r.stderr, /the wrap did not verify/);

// nothing fails: one wrap, one shrink, on to the export
r = run('grind', 0);
assert.equal(r.wraps, 1); assert.equal(r.recs, 1); assert.ok(r.exported);

console.log('starfish-rec-leg-retry: ok');
