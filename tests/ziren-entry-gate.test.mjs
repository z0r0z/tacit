// contracts/starfish/programs/ziren-entry.sh --write on two builds that are not byte-identical: the script exits nonzero, says which
// artifact differs, and pins.json and the verifier fixture are byte-unchanged (a mismatch used to sit on the left of an AND list,
// where `set -e` does not stop it, and the pins of build A were recorded anyway). The generator, exporter and pins.sh are stubs here.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const src = new URL('../contracts/starfish/programs/', import.meta.url).pathname;
const t = mkdtempSync(join(tmpdir(), 'ziren-entry-gate-'));
const [prog, fix, op, venv, rec, out] = ['starfish/programs', 'starfish/test/fixtures', 'op/contracts/ziren-shrink-verifier', 'venv/bin', 'rec', 'out'].map((d) => { mkdirSync(join(t, d), { recursive: true }); return join(t, d); });
mkdirSync(join(t, 'op/scripts'), { recursive: true });
copyFileSync(join(src, 'ziren-entry.sh'), join(prog, 'ziren-entry.sh'));
const pins = '{\n  "ziren": { "entry_codehash": "0x01" },\n  "code": { "ziren_kernels_hash": null }\n}\n';
writeFileSync(join(prog, 'pins.json'), pins);
writeFileSync(join(fix, 'ziren-streaming-entry.hex'), '0xold\n');
writeFileSync(join(venv, 'activate'), '');
writeFileSync(join(rec, 'shrink.bin'), 'x');
const exe = (p, body) => { writeFileSync(p, body); chmodSync(p, 0o755); };
exe(join(t, 'export_fixture'), '#!/bin/sh\nmkdir -p "$3/machine" && echo "{}" > "$3/statement.json"\n');
exe(join(t, 'pins.sh'), '#!/bin/sh\nexit 0\n');
writeFileSync(join(op, 'compile-machine.py'), 'import sys,os\nos.makedirs(sys.argv[2]+"/..", exist_ok=True); os.makedirs(sys.argv[2], exist_ok=True); open(sys.argv[2]+"/program.json","w").write("{}")\n');
// every build writes other bytes, so build A and build B differ
writeFileSync(join(t, 'op/scripts/build-native.py'), 'import sys,os\no=sys.argv[sys.argv.index("--out")+1]; os.makedirs(o, exist_ok=True)\nfor f in "entry-creation.bin whir-creation.bin closing-creation.bin native.json entry-artifact.json whir-artifact.json closing-artifact.json".split(): open(o+"/"+f,"wb").write(os.urandom(16))\n');

// (sha256sum where the platform has none)
mkdirSync(join(t, 'bin'));
exe(join(t, 'bin/sha256sum'), '#!/bin/sh\nexec shasum -a 256 "$@"\n');
const r = spawnSync('bash', [join(prog, 'ziren-entry.sh'), rec, out, '--write'], {
  env: { ...process.env, PATH: `${join(t, 'bin')}:${process.env.PATH}`, OP: join(t, 'op'), VENV: join(t, 'venv'), EXP: join(t, 'export_fixture'), PINS_SH: join(t, 'pins.sh'), FORK_VK_ROOT: join(t, 'rec/shrink.bin') },
  encoding: 'utf8',
});
assert.notEqual(r.status, 0, `the script must stop: ${r.stdout}${r.stderr}`);
assert.match(r.stdout + r.stderr, /build A != build B: entry-creation\.bin/);
assert.doesNotMatch(r.stdout + r.stderr, /recorded the pins/);
assert.equal(readFileSync(join(prog, 'pins.json'), 'utf8'), pins, 'pins.json untouched');
assert.equal(readFileSync(join(fix, 'ziren-streaming-entry.hex'), 'utf8'), '0xold\n', 'the fixture untouched');
console.log('ziren-entry gate: a build mismatch stops the script and writes nothing: ok');
