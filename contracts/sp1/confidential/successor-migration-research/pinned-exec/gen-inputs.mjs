// Milestone 12.6D: build pinned-ELF reflection inputs for a V2 research cycle.
//
//   node gen-inputs.mjs <dir>
//
// Reads <dir>/world.json, written by the research crate's ignored export tests:
// - format 1 (`export_pinned_exec_world`, live-only): the trusted V2 state's height and digest and the complete blocks
//   above it; the assembler genesis at that height must have the V2 digest, and one assembler state is carried;
// - format 2 (`export_pinned_exec_state_change_world`): every block with the exact carried V2 state before it (live
//   entries, spent and consumed-outpoint IMT links, counts, height), which is loaded into the assembler and must have
//   the exported digest, and the independently reconstructed post-state digest the assembler must reach. Between two
//   blocks only A2's consumed-outpoint inserts may differ.
// For each block runs the dapp assembler (`assembleReflectionScanInput`) with the block's real transaction inputs and
// writes <dir>/input-<height>.json, the exact input `reflect-execute-v2` serializes with reflect_stdin::write_stdin.
// Writes <dir>/manifest.json with each input's SHA-256 and the digests and hashes the receipts must carry.
//
// Refuses (non-zero exit) when: the assembler's prior digest differs from the exported Rust digest; heights are not
// consecutive from priorHeight + 1; a header does not extend the previous one (the first must extend parentHash); a
// header misses its own proof-of-work target; the block's txids do not hash to the header's merkle root; tx[0] is
// not a coinbase; the assembler flags any unsupported, non-conserving or unresolved effect; the reflection changes the
// consumed accumulator; or (format 2) a carried state, an A2 delta or a post-state digest does not match the export.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('../../../../../', import.meta.url);
const { keccak_256 } = await import(new URL('node_modules/@noble/hashes/sha3.js', ROOT));
const { hmac } = await import(new URL('node_modules/@noble/hashes/hmac.js', ROOT));
const { sha256: nobleSha256 } = await import(new URL('node_modules/@noble/hashes/sha2.js', ROOT));
const secp = await import(new URL('node_modules/@noble/secp256k1/index.js', ROOT));
const { makeConfidentialPool } = await import(new URL('dapp/confidential-pool.js', ROOT));

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const dsha = (b) => sha256(sha256(b));
const _cat = (arrs) => { let n = 0; for (const a of arrs) n += a.length; const o = new Uint8Array(n); let i = 0; for (const a of arrs) { o.set(a, i); i += a.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, _cat(m));
const hex = (u8) => Buffer.from(u8).toString('hex');
const unhex = (s) => new Uint8Array(Buffer.from(s.replace(/^0x/, ''), 'hex'));
const fail = (m) => { console.error(`GEN_REFUSED ✗ ${m}`); process.exit(1); };

// Stripped (non-witness) serialization → txid, and the coinbase test, from the raw tx bytes. (Each varint is read into
// a local before `o` is advanced: `o += varint()` would read `o` before varint() moves it.)
function parseTx(u8) {
  let o = 0;
  const varint = () => { const f = u8[o++]; if (f < 0xfd) return f; if (f === 0xfd) { const v = u8[o] | (u8[o + 1] << 8); o += 2; return v; } if (f === 0xfe) { const v = (u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0; o += 4; return v; } throw new Error('varint too large'); };
  const version = u8.subarray(0, 4); o = 4;
  let segwit = false;
  if (u8[o] === 0 && u8[o + 1] === 1) { segwit = true; o += 2; }
  const ioStart = o;
  const vin = varint(); const ins = [];
  for (let i = 0; i < vin; i++) { ins.push({ prev: u8.subarray(o, o + 32), vout: (u8[o + 32] | (u8[o + 33] << 8) | (u8[o + 34] << 16) | (u8[o + 35] << 24)) >>> 0 }); o += 36; const sl = varint(); o += sl + 4; }
  const vout = varint();
  for (let i = 0; i < vout; i++) { o += 8; const sl = varint(); o += sl; }
  const ioEnd = o;
  if (segwit) for (let i = 0; i < vin; i++) { const n = varint(); for (let j = 0; j < n; j++) { const il = varint(); o += il; } }
  const lock = u8.subarray(o, o + 4); o += 4;
  if (o !== u8.length) throw new Error('trailing bytes in tx');
  const txid = dsha(_cat([version, u8.subarray(ioStart, ioEnd), lock]));
  const coinbase = vin === 1 && ins[0].prev.every((b) => b === 0) && ins[0].vout === 0xffffffff;
  return { txid, coinbase, vins: ins.map((x) => ({ prevTxid: '0x' + hex(x.prev), vout: x.vout })) };
}
function merkleRoot(ids) {
  let lvl = ids.slice();
  if (lvl.length === 0) throw new Error('empty block');
  while (lvl.length > 1) {
    if (lvl.length % 2) lvl.push(lvl[lvl.length - 1]);
    const nx = []; for (let i = 0; i < lvl.length; i += 2) nx.push(dsha(_cat([lvl[i], lvl[i + 1]]))); lvl = nx;
  }
  return lvl[0];
}
function powOk(hdr) {
  const bits = hdr[72] | (hdr[73] << 8) | (hdr[74] << 16) | (hdr[75] << 24);
  const exp = bits >>> 24, mant = BigInt(bits & 0x007fffff);
  if (bits & 0x00800000) return false;
  const target = exp <= 3 ? mant >> BigInt(8 * (3 - exp)) : mant << BigInt(8 * (exp - 3));
  const h = BigInt('0x' + hex(dsha(hdr).slice().reverse()));
  return target > 0n && h <= target;
}

// The exact carried V2 state before a block (format 2), loaded into a fresh assembler state component by component.
function loadCarried(cp, p) {
  const st = cp.makeScanReflectionState();
  st.live.load(p.live);
  st._acc.spent.setLinks(p.spentLinks);
  st.setConsumedOutpointsLinks(p.consumedOutpointLinks);
  st.setConsumedCount(p.consumedCount);
  st.setFoldedCrossoutCount(p.foldedCrossoutCount);
  st.setHeight(p.height);
  return st;
}
const linkValues = (ls) => ls.map(([v]) => String(v).toLowerCase());

// Linkage, proof of work, coinbase shape and completeness of one exported block; returns its parsed transactions.
function checkBlock(b, height, prev) {
  if (b.height !== height) fail(`block heights not consecutive: expected ${height}, got ${b.height}`);
  const hdr = unhex(b.header);
  if (hdr.length !== 80) fail(`header ${height} is not 80 bytes`);
  if (hex(hdr.subarray(4, 36)) !== hex(prev)) fail(`header ${height} does not extend the previous block`);
  if (!powOk(hdr)) fail(`header ${height} misses its own proof-of-work target`);
  const txs = b.txs.map((t) => parseTx(unhex(t)));
  if (!txs.length || !txs[0].coinbase || txs.slice(1).some((t) => t.coinbase)) fail(`block ${height}: tx[0] must be the only coinbase`);
  if (hex(merkleRoot(txs.map((t) => t.txid))) !== hex(hdr.subarray(36, 68))) fail(`block ${height}: txids do not hash to the header merkle root`);
  return { hdr, txs };
}

export async function generate(dir) {
  const world = JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8'));
  const v2 = world.format === 'tacit-v2-pinned-exec-world-2';
  if (!v2 && world.format !== 'tacit-v2-pinned-exec-world-1') fail(`unknown world format ${world.format}`);
  const cp = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
  // Format 1 (live-only): the carried state is the assembler genesis at priorHeight, which must have the exported V2
  // digest; one assembler state is carried across the blocks. Format 2: every block's prior is loaded from the export.
  let state = null;
  if (!v2) {
    state = cp.makeScanReflectionState();
    state.setHeight(world.priorHeight);
    if (state.digest().toLowerCase() !== world.priorDigest.toLowerCase()) {
      fail(`assembler prior digest ${state.digest()} != exported V2 ScanReflection digest ${world.priorDigest} (the trusted state is not the assembler genesis at priorHeight)`);
    }
  }
  const openings = new Map((world.openings || []).map((o) => [o.key.toLowerCase(), { cx: o.cx, cy: o.cy }]));
  let prev = unhex(world.parentHash);
  let height = v2 ? world.blocks[0].height - 1 : world.priorHeight;
  let prevPost = null;
  const manifest = v2
    ? { format: 'tacit-v2-pinned-exec-manifest-2', chainBinding: world.chainBinding, blocks: [] }
    : { format: 'tacit-v2-pinned-exec-manifest-1', chainBinding: world.chainBinding, priorHeight: world.priorHeight, priorDigest: world.priorDigest, blocks: [] };
  for (const b of world.blocks) {
    height += 1;
    const { hdr, txs } = checkBlock(b, height, prev);
    let a2Inserted = 0;
    if (v2) {
      state = loadCarried(cp, b.prior);
      if (state.digest().toLowerCase() !== b.prior.digest.toLowerCase()) fail(`block ${height}: assembler state loaded from the carried V2 state has digest ${state.digest()}, not ${b.prior.digest}`);
      if (Number(b.prior.height) !== height - 1) fail(`block ${height}: carried state is at height ${b.prior.height}`);
      if (prevPost) {
        // Between blocks only A2 may change the carried state, and only by appending consumed outpoints.
        const before = linkValues(prevPost.consumedOutpointsLinks());
        const after = linkValues(b.prior.consumedOutpointLinks);
        if (after.length < before.length || before.some((v, i) => after[i] !== v)) fail(`block ${height}: consumed outpoints are not an extension of the previous reflection's`);
        prevPost.setConsumedOutpointsLinks(b.prior.consumedOutpointLinks);
        if (prevPost.digest().toLowerCase() !== b.prior.digest.toLowerCase()) fail(`block ${height}: carried state differs from the previous reflection by more than A2's consumed inserts`);
        a2Inserted = after.length - before.length;
      }
    }
    const priorDigest = state.digest().toLowerCase();
    const consumedBefore = JSON.stringify(state.consumedOutpointsLinks());
    const batch = {
      anchorHeight: height,
      chainBinding: world.chainBinding,
      headers: [b.header],
      blocks: [{ txs: b.txs.map((txData, i) => ({ txData, txid: null, vins: txs[i].vins, env: null })) }],
    };
    const fx = await cp.assembleReflectionScanInput(state, batch, new Map(openings));
    for (const k of ['nonConserving', 'unreflectedValueEntry', 'unsupportedEnvelopes', 'unresolvedBurnDeposits']) {
      if (fx[k] && fx[k].length) fail(`block ${height}: assembler reported ${k} (${fx[k].length})`);
    }
    if (Number(fx.prior.height) !== height - 1) fail(`block ${height}: assembler prior height ${fx.prior.height}`);
    if (state.digest().toLowerCase() !== String(fx.newDigest).toLowerCase()) fail(`block ${height}: carried assembler state does not end at the input's newDigest`);
    if (JSON.stringify(state.consumedOutpointsLinks()) !== consumedBefore) fail(`block ${height}: the reflection changed the shared consumed accumulator`);
    if (v2 && String(fx.newDigest).toLowerCase() !== b.postDigest.toLowerCase()) fail(`block ${height}: assembler newDigest ${fx.newDigest} differs from the independently reconstructed post-state ${b.postDigest}`);
    const name = `input-${height}.json`;
    const body = JSON.stringify(fx);
    writeFileSync(join(dir, name), body);
    const tip = dsha(hdr);
    const entry = { height, input: name, inputSha256: hex(sha256(Buffer.from(body))), priorDigest, newDigest: String(fx.newDigest).toLowerCase(), prevHash: '0x' + hex(prev), tipHash: '0x' + hex(tip) };
    if (v2) Object.assign(entry, { a2InsertedBefore: a2Inserted, spentCount: [Number(fx.prior.spentCount), state.counts().spent], liveCount: [Number(fx.prior.liveCount), state.counts().live] });
    manifest.blocks.push(entry);
    console.log(`input ${name} prior=${priorDigest} new=${fx.newDigest}${v2 ? ` a2Inserted=${a2Inserted} spent ${entry.spentCount.join('→')} live ${entry.liveCount.join('→')}` : ''}`);
    prev = tip;
    prevPost = state;
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`GEN_OK ${manifest.blocks.length} inputs in ${dir}`);
  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!process.argv[2]) fail('usage: node gen-inputs.mjs <dir>');
  await generate(process.argv[2]);
}
