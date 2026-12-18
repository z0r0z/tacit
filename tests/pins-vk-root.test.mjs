// contracts/starfish/programs/pins.sh ziren-entry: the first pin of the recursion root needs an independent derivation of it (the one file the
// operator names must not be both the value and its only witness); a pinned root still refuses a different one.
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const src = new URL('../contracts/starfish/programs/', import.meta.url).pathname;
const words = (n) => { const out = []; for (let i = 0; i < 9; i++) { out.unshift(Number(n & 0x7fffffffn)); n >>= 31n; } return out; };
const APP = 0x1234n, ROOT = 0xabcdef0123456789n;
const hex32 = (n) => n.toString(16).padStart(64, '0');
const setup = (zk) => {
  const t = mkdtempSync(join(tmpdir(), 'pins-vk-root-')); const prog = join(t, 'starfish/programs'); mkdirSync(prog, { recursive: true });
  for (const f of ['pins.sh', 'check-binding.py']) copyFileSync(join(src, f), join(prog, f));
  writeFileSync(join(prog, 'pins.json'), JSON.stringify({ ziren: { program_vkey: '0x' + hex32(APP) }, ziren_zk: zk }, null, 1) + '\n');
  writeFileSync(join(t, 'program.json'), JSON.stringify({ metadata: { public_binding: { application: words(APP), recursion_root: words(ROOT), complete_offset: 1, execution_offset: 0 } } }));
  writeFileSync(join(t, 'vk_root.bin'), Buffer.from(hex32(ROOT), 'hex'));
  writeFileSync(join(t, 'independent-good'), hex32(ROOT) + '\n');
  writeFileSync(join(t, 'independent-bad'), hex32(ROOT + 1n) + '\n');
  return { t, pins: join(prog, 'pins.json'), run: (indep, ...extra) => spawnSync('bash', [join(prog, 'pins.sh'), 'ziren-entry', join(t, 'program.json'), join(t, 'vk_root.bin'), ...extra], { env: { ...process.env, ...(indep ? { INDEPENDENT_VK_ROOT: join(t, indep) } : {}) }, encoding: 'utf8' }) };
};
// the first pin
let a = setup({});
let r = a.run(null);
assert.notEqual(r.status, 0, 'no independent derivation: fails closed'); assert.match(r.stderr, /independent derivation/);
r = a.run('independent-bad');
assert.notEqual(r.status, 0, 'a different independent derivation: refused'); assert.match(r.stderr, /not the baked one/);
r = a.run('independent-good', '--write');
assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(readFileSync(a.pins, 'utf8')).ziren_zk.vk_root, '0x' + hex32(ROOT), 'recorded once both agree');
// pinned: a different root is refused as before, with no independent file needed
let b = setup({ vk_root: '0x' + hex32(ROOT + 1n) });
r = b.run(null);
assert.notEqual(r.status, 0); assert.match(r.stderr, /not the pinned ziren_zk\.vk_root/);
b = setup({ vk_root: '0x' + hex32(ROOT) });
assert.equal(b.run(null).status, 0, 'the pinned root matches');
console.log('pins.sh ziren-entry: the first recursion-root pin needs an independent derivation: ok');
