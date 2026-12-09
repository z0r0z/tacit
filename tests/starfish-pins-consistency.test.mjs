// The release inputs of the hash leg agree with each other, read from the files (nothing is built):
//   - `ziren_zk.commit` in contracts/starfish/programs/pins.json is the Ziren rev `zkm-sdk` and `zkm-build` are pinned to in
//     contracts/starfish/ziren-block/host/Cargo.toml (so the host that builds the program key and the fork the zk shrink is made in are one)
//   - the profile (schedule) digest the docs record is the one the fork's `crates/prover/vk_map_profile.txt` holds
//   - `ziren_zk.vk_root` (once pinned) is the fork's baked `crates/verifier/bn254-vk/vk_root.bin`, which is 32 bytes
//   - `relation_id`, printed by both legs' `pin` binaries and recorded in pins.json, is the spend relation's id in spend/src/relation.rs
//   - the fork's own test that vk_root.bin is the Merkle root of vk_map.bin (contracts/starfish/programs/ziren-fork-vk-root-test.patch) applies,
//     and RUN_FORK_VK_ROOT=1 runs it in a scratch worktree of the fork (a long build: CARGO_TARGET_DIR says where)
// Every check runs and is printed; it exits 1 if any fails. The fork is read from ZIREN_FORK (default /Users/z/q6-final/finalfork, read only);
// without it the fork checks are skipped and said so.
//   node tests/starfish-pins-consistency.test.mjs
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SF = join(ROOT, 'contracts/starfish');
const FORK = process.env.ZIREN_FORK || '/Users/z/q6-final/finalfork';
const pins = JSON.parse(readFileSync(join(SF, 'programs/pins.json'), 'utf8'));
const results = [];
const check = (name, fn) => {
  try { const note = fn(); results.push([true, name, note || '']); } catch (e) { results.push([false, name, e.message]); }
};
const skip = (name, why) => results.push([null, name, why]);
const ok = (c, msg) => { if (!c) throw new Error(msg); };
const hex = (s) => String(s).toLowerCase().replace(/^0x/, '');

// the Ziren revs the host pins
const cargo = readFileSync(join(SF, 'ziren-block/host/Cargo.toml'), 'utf8');
const revs = [...cargo.matchAll(/^(zkm-[a-z-]+)\s*=\s*\{[^}]*github\.com\/z0r0z\/Ziren[^}]*rev\s*=\s*"([0-9a-f]{40})"/gm)].map((m) => [m[1], m[2]]);
check('ziren-block/host/Cargo.toml pins zkm-sdk and zkm-build to one Ziren rev', () => {
  ok(revs.some(([n]) => n === 'zkm-sdk') && revs.some(([n]) => n === 'zkm-build'), 'no zkm-sdk / zkm-build rev found');
  ok(new Set(revs.map(([, r]) => r)).size === 1, `zkm crates at different revs: ${JSON.stringify(revs)}`);
  return revs[0][1];
});
check('pins.json ziren_zk.commit is the zkm-sdk rev of ziren-block/host/Cargo.toml', () => {
  const c = pins.ziren_zk?.commit;
  ok(c, 'pins.json has no ziren_zk.commit');
  ok(revs.length && hex(c) === revs[0][1], `pins.json ziren_zk.commit ${c} != Cargo.toml zkm-sdk rev ${revs[0]?.[1]}`);
});
const lock = join(SF, 'ziren-block/host/Cargo.lock');
if (existsSync(lock)) check('ziren-block/host/Cargo.lock resolves the Ziren crates to the Cargo.toml rev', () => {
  const l = readFileSync(lock, 'utf8');
  const srcs = [...l.matchAll(/source = "git\+https:\/\/github\.com\/z0r0z\/Ziren(?:\.git)?\?rev=([0-9a-f]{40})#([0-9a-f]{40})"/g)];
  ok(srcs.length, 'no Ziren git source in Cargo.lock');
  for (const [, rev, got] of srcs) ok(got === rev, `Cargo.lock resolves rev ${rev} to ${got}`);
  ok(srcs.every(([, r]) => r === revs[0][1]), 'Cargo.lock has Ziren sources at another rev than Cargo.toml');
});

// the profile digest the docs record
const docDirs = [join(ROOT, 'docs'), join(SF, 'fv/lean')];
const docs = docDirs.flatMap((d) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.md') && (d.endsWith('docs') ? /^(V2|TACITBLOCKS-V2|TacitV2)/.test(f) : true)).map((f) => join(d, f)) : []));
const digestRe = /(?:profile|schedule)\s+digest[^0-9a-fA-F\n]{0,40}(?:0x)?([0-9a-fA-F]{64})/gi;
const found = docs.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(digestRe)].map((m) => [f.replace(ROOT + '/', ''), m[1].toLowerCase()]));
check('the docs record a profile digest, and every record is the same', () => {
  ok(found.length, 'no "profile digest" / "schedule digest" with a 64-hex value in docs/V2-*.md, TACITBLOCKS-V2.md, TacitV2.md or fv/lean/*.md');
  ok(new Set(found.map(([, d]) => d)).size === 1, `docs disagree: ${JSON.stringify(found)}`);
  return found[0][1];
});

if (!existsSync(join(FORK, 'crates/prover'))) skip('Ziren fork checks', `${FORK} is not here (ZIREN_FORK)`);
else {
  const git = (...a) => execFileSync('git', ['-C', FORK, ...a], { encoding: 'utf8' }).trim();
  check('the docs profile digest is the fork\'s crates/prover/vk_map_profile.txt', () => {
    const p = readFileSync(join(FORK, 'crates/prover/vk_map_profile.txt'), 'utf8').match(/[0-9a-f]{64}/i);
    ok(p, 'vk_map_profile.txt holds no 64-hex digest');
    ok(found.length && found.every(([, d]) => d === p[0].toLowerCase()), `docs ${JSON.stringify(found.map(([, d]) => d))} != fork ${p[0]}`);
  });
  check('the fork checkout is at pins.json ziren_zk.commit', () => {
    const head = git('rev-parse', 'HEAD');
    ok(hex(pins.ziren_zk?.commit || '') === head, `fork HEAD ${head} != pins.json ziren_zk.commit ${pins.ziren_zk?.commit}`);
  });
  check('the fork\'s vk_root.bin is 32 bytes and is the pinned ziren_zk.vk_root (once pinned)', () => {
    const root = readFileSync(join(FORK, 'crates/verifier/bn254-vk/vk_root.bin'));
    ok(root.length === 32, `vk_root.bin is ${root.length} bytes`);
    if (pins.ziren_zk?.vk_root) ok(hex(pins.ziren_zk.vk_root) === root.toString('hex'), `pins ziren_zk.vk_root ${pins.ziren_zk.vk_root} != vk_root.bin 0x${root.toString('hex')}`);
    return pins.ziren_zk?.vk_root ? 'matches the pin' : 'not pinned yet (the first pin needs an independent derivation: programs/pins.sh)';
  });
  const patch = join(SF, 'programs/ziren-fork-vk-root-test.patch');
  check('the fork test "vk_root.bin is the Merkle root of vk_map.bin" applies to the fork (or is already there)', () => {
    if (existsSync(join(FORK, 'crates/prover/tests/vk_root_pin.rs'))) return 'already in the fork';
    execFileSync('git', ['-C', FORK, 'apply', '--check', patch]);
  });
  if (process.env.RUN_FORK_VK_ROOT === '1') check('cargo test: vk_root.bin is the Merkle root of vk_map.bin (scratch worktree of the fork)', () => {
    const w = mkdtempSync(join(tmpdir(), 'ziren-vk-root-'));
    try {
      git('worktree', 'add', '--detach', join(w, 'fork'), 'HEAD');
      if (!existsSync(join(w, 'fork/crates/prover/tests/vk_root_pin.rs'))) execFileSync('git', ['-C', join(w, 'fork'), 'apply', patch]);
      execFileSync('cargo', ['test', '-p', 'zkm-prover', '--release', '--test', 'vk_root_pin'], { cwd: join(w, 'fork'), stdio: 'inherit' });
    } finally {
      try { git('worktree', 'remove', '--force', join(w, 'fork')); } catch {}
      rmSync(w, { recursive: true, force: true });
    }
  });
  else skip('cargo test of the vk_root Merkle check', 'RUN_FORK_VK_ROOT=1 runs it (a long build)');
}

// the relation id the pin binaries print
check('pins.json records relation_id for both legs, equal, and it is the spend relation\'s id', () => {
  const src = readFileSync(join(SF, 'spend/src/relation.rs'), 'utf8');
  const m = /impl Relation for SpendRelation[\s\S]*?const ID: \[u8; 32\] = \[([^\]]+)\]/.exec(src);
  ok(m, 'spend/src/relation.rs: no SpendRelation ID');
  const id = m[1].split(',').map((x) => x.trim()).filter(Boolean).map((x) => Number(x)).map((n) => n.toString(16).padStart(2, '0')).join('');
  ok(id.length === 64, 'the relation id is not 32 bytes');
  const a = pins.sp1?.relation_id, b = pins.ziren?.relation_id;
  ok(a && b, 'pins.json has no relation_id for sp1 and ziren: run `programs/pins.sh sp1 --write` and `ziren --write` (their pin binaries print it)');
  ok(hex(a) === hex(b), `sp1 ${a} != ziren ${b}`);
  ok(hex(a) === id, `pins.json relation_id ${a} != spend/src/relation.rs ID 0x${id}`);
  return `0x${id}`;
});

let bad = 0;
for (const [pass, name, note] of results) {
  if (pass === false) bad++;
  console.log(`${pass === true ? 'ok  ' : pass === false ? 'FAIL' : 'skip'}  ${name}${note ? `: ${note}` : ''}`);
}
console.log(bad ? `starfish pins consistency: ${bad} FAILED` : 'starfish pins consistency: all passed');
process.exit(bad ? 1 : 0);
