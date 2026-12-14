// A claim queued at the worker is checked there: the leaf (address, amount, index) must sit under the drop's root, and the signature must be the
// leaf address's own over exactly this claim, tacit pubkey included. So the slot of a leaf can be written only by its holder, and a record in
// the queue cannot be replaced by junk or by someone else's pubkey.
//
// What it pins: the worker's message and Merkle check are byte-for-byte the dapp's; a right claim passes (EOA signature, and a contract
// account's ERC-1271 answer); a wrong signer, a changed amount / index / pubkey / ticker / decimals, another leaf's proof, a leaf that is
// not in the drop, and a claim without the leaf fields are each refused; and through the real POST handler the overwrite is gone: a stranger's
// POST for a held slot leaves the stored record as it was, while the holder can still re-sign with a new tacit identity.
//
// Run: node --test tests/airdrop-claim-verify.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';
import * as secp from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { hexToBytes, bytesToHex, concatBytes } from '@noble/hashes/utils';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.location = dom.window.location;
globalThis.navigator = dom.window.navigator;
globalThis.prompt = () => null;
globalThis.alert = () => {};
globalThis.confirm = () => true;
globalThis.__TACIT_NO_INIT__ = true;
const dapp = await import('../dapp/tacit.js');
const worker = await import('../worker/src/index.js');

const NETWORK = 'mainnet';
const ASSET = 'ab'.repeat(32);
const TICKER = 'DROP', DECIMALS = 6;
const acct = (n) => {
  const priv = new Uint8Array(32).fill(n);
  const addr = bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
  return { priv, addr, bytes: hexToBytes(addr) };
};
const personalSign = async (priv, msg) => {
  const m = new TextEncoder().encode(msg);
  const hash = keccak_256(concatBytes(new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), m));
  const s = await secp.signAsync(hash, priv);
  return '0x' + bytesToHex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
};
const tacitPub = (n) => '02' + n.toString(16).padStart(2, '0').repeat(32);

// a drop of five holders (odd count: one leaf is carried up a layer unpaired)
const holders = [11, 12, 13, 14, 15].map(acct);
const amounts = [1_000_000n, 2_500_000n, 7n, 123_456_789n, 1n];
const leaves = holders.map((h, i) => dapp.airdropLeafHash(h.bytes, amounts[i], i));
const { root, layers } = dapp.buildAirdropMerkle(leaves);
const ROOT = bytesToHex(root);
const proofOf = (i) => dapp.airdropMerkleProof(layers, i).map(bytesToHex);
const ANNOUNCEMENT = () => ({ merkle_root: ROOT, asset_id: ASSET, issuer_pubkey: tacitPub(1), expires_at: Math.floor(Date.now() / 1000) + 3600 });

const msgFor = (i, { pub = tacitPub(0x21), ticker = TICKER, decimals = DECIMALS, amount = amounts[i], index = i, addr = holders[i].addr } = {}) =>
  dapp.buildAirdropClaimMsg({ rootHex: ROOT, network: NETWORK, assetIdHex: ASSET, ethAddrHex: addr, leafIndex: index, amount, ticker, decimals, tacitPubHex: pub });
// a claim body as the dapp sends it
const claimFor = async (i, o = {}) => {
  const pub = o.pub ?? tacitPub(0x21);
  const signer = o.signer ?? holders[i];
  return {
    leaf_index: i, tacit_pubkey: pub, eth_sig: await personalSign(signer.priv, msgFor(i, { ...o, pub })),
    eth_address: '0x' + holders[i].addr, amount: amounts[i].toString(), ticker: TICKER, decimals: DECIMALS, proof: proofOf(i),
    ...(o.body || {}),
  };
};
const check = (body, announcement = ANNOUNCEMENT()) => worker._airdropCheckClaim({}, {
  body, rootHex: ROOT, network: NETWORK, announcement, leafIndex: body.leaf_index,
  tacitPubHex: body.tacit_pubkey, ethSigHex: String(body.eth_sig).toLowerCase().replace(/^0x/, ''),
});

// the node the worker asks about a contract account: answers eth_call with whatever `chain.answer` is
const chain = { answer: '0x', calls: 0, down: false };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  chain.calls++;
  if (chain.down) return new Response('no', { status: 500 });
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: chain.answer }), { status: 200, headers: { 'content-type': 'application/json' } });
};
// the dapp module leaves timers running under jsdom, which would keep this process (and `node --test`) open after the last test
test.after(() => { globalThis.fetch = realFetch; setTimeout(() => process.exit(process.exitCode || 0), 200); });

test('the worker builds the dapp\'s claim message and checks a Merkle proof the dapp\'s way, byte for byte', () => {
  for (const [ticker, decimals, amount] of [['DROP', 6, 2_500_000n], ['X', 0, 42n], ['TAC', 8, 1n], ['?', 3, 123_456_789n]]) {
    const a = { rootHex: ROOT, network: NETWORK, assetIdHex: ASSET, ethAddrHex: holders[0].addr, leafIndex: 3, amount, ticker, decimals, tacitPubHex: tacitPub(0x33) };
    assert.equal(worker.airdropClaimMsg(a), dapp.buildAirdropClaimMsg(a), `${ticker}/${decimals}`);
  }
  for (let i = 0; i < holders.length; i++) {
    assert.ok(worker._airdropVerifyProof(leaves[i], dapp.airdropMerkleProof(layers, i), root), 'leaf ' + i);
    assert.ok(!worker._airdropVerifyProof(leaves[i], dapp.airdropMerkleProof(layers, (i + 1) % holders.length), root), 'another leaf\'s proof, leaf ' + i);
  }
  assert.ok(!worker._airdropVerifyProof(leaves[0], [], root));
  const m = msgFor(0), sig = '0x' + 'aa'.repeat(64) + '1b';
  assert.throws(() => worker._airdropRecoverEthAddr(m, '0x1234'), /65 bytes/);
  assert.ok(sig);
});

test('every holder\'s own claim passes, whatever the tacit pubkey', async () => {
  for (let i = 0; i < holders.length; i++) {
    const r = await check(await claimFor(i, { pub: tacitPub(0x40 + i) }));
    assert.equal(r.ok, true, 'leaf ' + i + ': ' + r.error);
  }
});

test('a claim the leaf\'s holder did not sign is refused: wrong signer, wrong pubkey, wrong ticker, wrong decimals', async () => {
  const stranger = acct(99);
  let r = await check(await claimFor(2, { signer: stranger }));
  assert.equal(r.ok, false); assert.equal(r.status, 403); assert.equal(r.code, 'claim_bad_signature');
  // the holder's real signature, replayed under someone else's tacit pubkey: the pubkey is in the signed text
  const real = await claimFor(2, { pub: tacitPub(0x50) });
  r = await check({ ...real, tacit_pubkey: tacitPub(0x66) });
  assert.equal(r.ok, false); assert.equal(r.code, 'claim_bad_signature');
  r = await check({ ...real, ticker: 'FAKE' }); assert.equal(r.ok, false); assert.equal(r.code, 'claim_bad_signature');
  r = await check({ ...real, decimals: 2 }); assert.equal(r.ok, false); assert.equal(r.code, 'claim_bad_signature');
  assert.equal((await check(real)).ok, true, 'and the real one still passes');
});

test('a leaf that is not under the drop\'s root is refused: changed amount or index, another leaf\'s proof, a stranger\'s own address', async () => {
  const real = await claimFor(1);
  let r = await check({ ...real, amount: '2500001' }); assert.equal(r.ok, false); assert.equal(r.code, 'claim_not_in_drop');
  r = await check({ ...real, leaf_index: 2 }); assert.equal(r.ok, false); assert.equal(r.code, 'claim_not_in_drop');
  r = await check({ ...real, proof: proofOf(3) }); assert.equal(r.ok, false); assert.equal(r.code, 'claim_not_in_drop');
  r = await check({ ...real, proof: [] }); assert.equal(r.ok, false); assert.equal(r.code, 'claim_not_in_drop');
  // an attacker signs, with its own key, a message naming its own address in the victim's slot
  const evil = acct(77);
  const msg = msgFor(1, { addr: evil.addr });
  r = await check({ ...real, eth_address: '0x' + evil.addr, eth_sig: await personalSign(evil.priv, msg) });
  assert.equal(r.ok, false); assert.equal(r.code, 'claim_not_in_drop');
});

test('a claim without the leaf fields, or with malformed ones, is refused as such (a page from before this check says to reload)', async () => {
  const real = await claimFor(0);
  for (const drop of ['eth_address', 'amount', 'ticker', 'decimals', 'proof']) {
    const body = { ...real }; delete body[drop];
    const r = await check(body);
    assert.equal(r.ok, false, drop); assert.equal(r.status, 400, drop); assert.match(r.error, /reload the page/);
  }
  for (const patch of [{ eth_address: '0x1234' }, { amount: '-1' }, { amount: '18446744073709551616' }, { amount: '1e6' }, { decimals: 9 }, { decimals: '6' },
    { ticker: 'x'.repeat(33) }, { proof: 'nope' }, { proof: ['zz'] }, { proof: Array(41).fill('00'.repeat(32)) }]) {
    const r = await check({ ...real, ...patch });
    assert.equal(r.ok, false, JSON.stringify(patch).slice(0, 40)); assert.equal(r.status, 400);
  }
});

test('a contract account\'s signature passes only when the account itself says yes (ERC-1271); a node that is down is a retry, not a pass', async () => {
  // a signature that does not recover to the leaf's address: a smart account's own bytes
  const body = await claimFor(0, { signer: acct(88) });
  chain.answer = '0x'; chain.down = false;
  let r = await check(body); assert.equal(r.ok, false); assert.equal(r.code, 'claim_bad_signature', 'an address that is not a contract and answers nothing');
  chain.answer = '0x1626ba7e' + '00'.repeat(28);
  r = await check(body); assert.equal(r.ok, true, 'the account says yes');
  chain.answer = '0x1626ba7f' + '00'.repeat(28);
  r = await check(body); assert.equal(r.ok, false, 'the account says something else');
  chain.down = true;
  r = await check(body); assert.equal(r.ok, false); assert.equal(r.status, 503); assert.equal(r.code, 'claim_unchecked');
  chain.down = false; chain.answer = '0x';
  // and an EOA's good signature never needs the node
  chain.calls = 0;
  assert.equal((await check(await claimFor(4))).ok, true); assert.equal(chain.calls, 0);
});

// ---- through the real POST handler ----
const src = readFileSync(new URL('../worker/src/index.js', import.meta.url), 'utf8');
const fn = (name) => { const m = src.match(new RegExp('^(?:async )?function ' + name + '\\([^]*?^}', 'm')); assert.ok(m, name); return m[0]; };
const konst = (name) => { const m = src.match(new RegExp('^const ' + name + ' = [^;]+;', 'm')); assert.ok(m, name); return m[0]; };
function queue() {
  const values = new Map();
  const context = vm.createContext({ Response, _airdropRateLimit: async () => ({ ok: true }), _airdropCheckClaim: (env, a) => worker._airdropCheckClaim(env, a) });
  vm.runInContext(['AIRDROP_LEAF_INDEX_MAX', 'AIRDROP_CLAIM_TTL_SECONDS'].map(konst).join('\n') + '\n'
    + ['handleAirdropClaimPost', 'airdropClaimKey', 'airdropFundingKey', 'dropAnnounceKey', 'jsonResponse'].map(fn).join('\n'), context);
  const kv = {
    async get(key, type) { const v = values.get(key); return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(key, value) { values.set(key, value); },
  };
  values.set(context.dropAnnounceKey(NETWORK, ROOT), JSON.stringify(ANNOUNCEMENT()));
  const slot = (i) => values.get(context.airdropClaimKey(NETWORK, ROOT, i));
  const post = (body) => context.handleAirdropClaimPost(ROOT, new Request('https://w.invalid/airdrops/' + ROOT + '/claims?network=' + NETWORK, { method: 'POST', body: JSON.stringify(body) }),
    { REGISTRY_KV: kv }, NETWORK, {});
  return { post, slot, values };
}

test('the overwrite is gone: a stranger\'s POST cannot replace a held slot; the holder can re-sign with a new tacit identity', async () => {
  const q = queue();
  const first = await q.post(await claimFor(2, { pub: tacitPub(0x71) }));
  assert.equal(first.status, 200);
  const held = q.slot(2);
  assert.equal(JSON.parse(held).tacit_pubkey, tacitPub(0x71));
  const attempts = [
    // the old attack: only the three fields, junk pubkey and signature
    { leaf_index: 2, tacit_pubkey: tacitPub(0xee), eth_sig: '0x' + '22'.repeat(65) },
    // the same with the leaf fields, signed by the attacker's own key
    await claimFor(2, { pub: tacitPub(0xee), signer: acct(66) }),
    // the holder's published signature moved under the attacker's pubkey
    { ...(await claimFor(2, { pub: tacitPub(0x71) })), tacit_pubkey: tacitPub(0xee) },
    // the attacker's own valid leaf, aimed at the victim's slot
    { ...(await claimFor(4)), leaf_index: 2 },
  ];
  for (const [n, body] of attempts.entries()) {
    const r = await q.post(body);
    assert.ok(r.status === 400 || r.status === 403, `attempt ${n}: ${r.status}`);
    assert.equal(q.slot(2), held, `attempt ${n} left the record as it was`);
  }
  const again = await q.post(await claimFor(2, { pub: tacitPub(0x72) }));
  assert.equal(again.status, 200);
  assert.equal(JSON.parse(q.slot(2)).tacit_pubkey, tacitPub(0x72), 'the holder\'s later claim replaces it');
});

test('an attacker cannot burn a tip by citing it from a claim it cannot sign', async () => {
  const q = queue();
  const TIP = 'cd'.repeat(32);
  const evil = await q.post({ ...(await claimFor(3, { signer: acct(66) })), funding_txids: [TIP] });
  assert.equal(evil.status, 403);
  const ok = await q.post({ ...(await claimFor(2)), funding_txids: [TIP] });
  assert.equal(ok.status, 200, 'the holder\'s own tip is still free to bind');
});
