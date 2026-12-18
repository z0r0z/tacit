// Milestone 12.6D: local self-check of gen-inputs.mjs (no Rust, no SP1). Builds a synthetic linked chain of complete
// coinbase-only blocks, runs the generator, checks the inputs have the shape reflect_stdin::write_stdin reads and that
// their digests chain, then checks every refusal on a tampered copy. Then runs the checked-in state-changing world
// (format 2) and checks its refusals.
//
//   node selfcheck.mjs
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = new URL('../../../../../', import.meta.url);
const { keccak_256 } = await import(new URL('node_modules/@noble/hashes/sha3.js', ROOT));
const secp = await import(new URL('node_modules/@noble/secp256k1/index.js', ROOT));
const { makeConfidentialPool } = await import(new URL('dapp/confidential-pool.js', ROOT));

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const dsha = (b) => sha256(sha256(b));
const hex = (u8) => Buffer.from(u8).toString('hex');
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
let failures = 0;
const check = (ok, m) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${m}`); if (!ok) failures++; };

function coinbase(height) {
  const hb = Buffer.alloc(3); hb.writeUIntLE(height, 0, 3);
  const script = Buffer.concat([Buffer.from([0x03]), hb, Buffer.from('m126d')]);
  return Buffer.concat([
    le32(1), Buffer.from([1]), Buffer.alloc(32), Buffer.from('ffffffff', 'hex'), Buffer.from([script.length]), script, Buffer.from('ffffffff', 'hex'),
    Buffer.from([1]), Buffer.alloc(8), Buffer.from([1, 0x6a]), le32(0),
  ]);
}
function mine(prev, merkle, t) {
  for (let nonce = 0; ; nonce++) {
    const h = Buffer.concat([le32(0x20000000), prev, merkle, le32(1_700_000_000 + t), le32(0x207fffff), le32(nonce)]);
    if (dsha(h)[31] < 0x80) return h; // target 0x7fffff·2^(8·29): the top byte of the LE hash must be below 0x80
  }
}

const PRIOR = 900_264;
const cp = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const st = cp.makeScanReflectionState();
st.setHeight(PRIOR);
let prev = Buffer.from(sha256(Buffer.from('synthetic parent')));
const parentHash = hex(prev);
const blocks = [];
for (let h = PRIOR + 1; h <= PRIOR + 3; h++) {
  const cb = coinbase(h);
  const hdr = mine(prev, Buffer.from(dsha(cb)), h);
  blocks.push({ height: h, header: hex(hdr), txs: [hex(cb)] });
  prev = Buffer.from(dsha(hdr));
}
const world = { format: 'tacit-v2-pinned-exec-world-1', chainBinding: '0x' + '07'.repeat(32), priorHeight: PRIOR, priorDigest: st.digest(), parentHash, blocks };

const base = mkdtempSync(join(tmpdir(), 'm126d-'));
const run = (name, w) => {
  const d = join(base, name); mkdirSync(d);
  writeFileSync(join(d, 'world.json'), JSON.stringify(w));
  const r = spawnSync(process.execPath, [join(HERE, 'gen-inputs.mjs'), d], { encoding: 'utf8' });
  return { d, code: r.status, out: r.stdout + r.stderr };
};

const good = run('good', world);
check(good.code === 0, `generator accepts a linked, complete chain (${good.out.trim().split('\n').pop()})`);
if (good.code === 0) {
  const m = JSON.parse(readFileSync(join(good.d, 'manifest.json'), 'utf8'));
  check(m.blocks.length === 3, 'one input per block');
  check(m.blocks[0].priorDigest === world.priorDigest.toLowerCase(), 'first prior is the exported digest');
  check(m.blocks.every((b, i) => i === 0 || b.priorDigest === m.blocks[i - 1].newDigest), 'each prior is the previous newDigest');
  check(m.blocks[0].prevHash === '0x' + parentHash, 'first prevHash is the trusted tip');
  check(m.blocks.every((b, i) => i === 0 || b.prevHash === m.blocks[i - 1].tipHash), 'prevHash/tipHash chain');
  for (const b of m.blocks) {
    const body = readFileSync(join(good.d, b.input));
    const fx = JSON.parse(body);
    const okShape = fx.anchorHeight === b.height && fx.headers.length === 1 && fx.blocks.length === 1 && fx.prior && typeof fx.prior.poolRoot === 'string'
      && Number(fx.prior.height) === b.height - 1 && fx.blocks[0].txs.every((t) => Array.isArray(t.openings) && Array.isArray(t.spentInserts) && Array.isArray(t.outputs))
      && String(fx.chainBinding).toLowerCase() === world.chainBinding && !fx.modeB && !fx.rebaseMode;
    check(okShape, `input-${b.height}.json has the write_stdin shape (forward, no rebase, one header)`);
    check(hex(sha256(body)) === b.inputSha256, `input-${b.height}.json SHA-256 recorded`);
  }
  // The assembler's newDigest for a coinbase-only block is the prior state at the new height.
  const s2 = cp.makeScanReflectionState(); s2.setHeight(PRIOR + 3);
  check(m.blocks[2].newDigest === s2.digest().toLowerCase(), 'coinbase-only blocks fold nothing but the height');
}

const tamper = (f) => { const w = JSON.parse(JSON.stringify(world)); f(w); return w; };
const refusals = [
  ['wrong exported prior digest', (w) => { w.priorDigest = '0x' + '11'.repeat(32); }, 'prior digest'],
  ['first header not extending the trusted tip', (w) => { w.parentHash = '22'.repeat(32); }, 'does not extend'],
  ['skipped height', (w) => { w.blocks.splice(1, 1); }, 'not consecutive'],
  ['reordered blocks', (w) => { [w.blocks[0], w.blocks[1]] = [w.blocks[1], w.blocks[0]]; }, 'not consecutive'],
  ['incomplete block (txids ≠ header root)', (w) => { w.blocks[1].txs[0] = w.blocks[1].txs[0].replace('6d31323664', '6d31323665'); }, 'merkle root'],
  ['missing proof of work', (w) => { const h = Buffer.from(w.blocks[0].header, 'hex'); h.writeUInt32LE(0x1d00ffff, 72); w.blocks[0].header = h.toString('hex'); }, 'proof-of-work'],
];
for (const [name, f, want] of refusals) {
  const r = run(name.replace(/\W+/g, '-'), tamper(f));
  check(r.code !== 0 && r.out.includes('GEN_REFUSED') && r.out.includes(want), `refuses: ${name}`);
}
// Format 2 (the exported state-changing world): the carried states, the A2 delta and the reconstructed post-states.
const carriedDigest = (p) => {
  const st = cp.makeScanReflectionState();
  st.live.load(p.live); st._acc.spent.setLinks(p.spentLinks); st.setConsumedOutpointsLinks(p.consumedOutpointLinks);
  st.setConsumedCount(p.consumedCount); st.setFoldedCrossoutCount(p.foldedCrossoutCount); st.setHeight(p.height);
  return st.digest();
};
const sc = JSON.parse(readFileSync(join(HERE, 'fixtures', 'state-change', 'world.json'), 'utf8'));
const scGood = run('sc-good', sc);
check(scGood.code === 0, `format 2: generator accepts the exported state-changing world (${scGood.out.trim().split('\n').pop()})`);
const scRefusals = [
  ['a carried state that is not the exported digest', (w) => { w.blocks[1].prior.spentLinks.pop(); }, 'loaded from the carried V2 state'],
  ['a live note missing from the carried state', (w) => { w.blocks[3].prior.live = []; }, 'loaded from the carried V2 state'],
  // Internally consistent (its digest recomputed), but N2 vanished between S3's reflection and B1 without a spend.
  ['a carried state differing by more than A2 inserts', (w) => { const p = w.blocks[3].prior; p.live = []; p.digest = carriedDigest(p); }, 'more than A2'],
  ['consumed outpoints rolled back between blocks', (w) => { w.blocks[3].prior.consumedOutpointLinks = w.blocks[3].prior.consumedOutpointLinks.slice(0, 2); }, 'carried'],
  ['a post-state the assembler does not reach', (w) => { w.blocks[3].postDigest = w.blocks[3].prior.digest; }, 'independently reconstructed'],
  ['a missing opening for the spent note', (w) => { w.openings = []; }, ''],
];
for (const [name, f, want] of scRefusals) {
  const w = JSON.parse(JSON.stringify(sc)); f(w);
  const r = run(name.replace(/\W+/g, '-'), w);
  check(r.code !== 0 && r.out.includes(want), `format 2 refuses: ${name}`);
}
console.log(failures ? `SELFCHECK_FAILED (${failures})` : 'SELFCHECK_OK');
process.exit(failures ? 1 : 0);
