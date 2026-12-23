// The Tide Pool's Join and Leave logic (dapp/spx/tide-lp.js) and what turns the SPX page's panels on (tide.js `tideLive`): the deployment's addresses, the selectors,
// that every bound is set and tight, what is refused, the payout box a leave names, and that nothing here reaches the network on its own.
//   node tests/spx-tide-lp.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../dapp/spx/tide-lp.js';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const sel = L.selectorsWith(keccak_256);

// ---- the tide.js deployment, loaded as the existing move test does (imports replaced by stubs) ------------------------------------------------
globalThis.__tideStubs = { walletRpcFetch: () => 'routed', apiFetch: () => () => Promise.reject(new Error('unused')), jsonRpc: () => async () => { throw new Error('no chain here'); }, poolLive: L.poolLive, selectorsWith: L.selectorsWith };
const load = async (dep) => {
  globalThis.__tacitTide = dep ? { deployment: dep } : undefined;
  const src = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
  return import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(globalThis.__tideStubs).join(', ')} } = globalThis.__tideStubs;\n// ${Math.random()}\n` + src).toString('base64'));
};
const Off = await load(null);
const dep = Off.TIDE, slots = L.slotsOf(dep);

// the final mainnet addresses, as z fixed them (lower-cased here; the page compares lower-cased)
const FINAL = {
  chain: '0x0000000042f1E6B752c846853c337fA0d767004D', seats: '0x000000A97b7798ab0a1eE1146b455Ff287B6D08D', tSPXLP: '0x0000004E95B6BD00d318551D91a879d0c0cd06E5', tTACLP: '0x0000000Ca78696Ca0B994dB9DeF34da83b3a5DF0',
  zapSpx: '0x000000CedFCB50Ffff83C49061A90233F0f18128', zapPepe: '0x00000021Bd2c6a18C53D3EEeADEd21ceCF08CbC1', zapTac: '0x00000015260CF6BCA2aF92b72EA04275A2A1502D', boxes: '0x000000Eb141189ceff8FD5269b91c22F9dde075C',
  exitSpx: '0x00000021B7AaB53Dd3f32950aADC6079BF681A53', exitPepe: '0x00000061dF62AA831Bc4371bb4ff63fe21F72f1c', exitTac: '0x00000087De4Cc3f44d9A8140965636BE8B040123',
  spxPair: '0x52c77b0CB827aFbAD022E6d6CAF2C44452eDbc39', spx: '0xE0f63A424a4439cBE457D80E4f4b51aD25b2c56C', pepePair: '0xA43fe16908251ee70EF74718545e4FE6C5cCEc9f', bold: '0x6440f144b7e50D6a8439336510312d2F54beB01D',
  tacPool: '0x0155358241411dB868BA714aE7c83A27087e3D6E', tac: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279',
};
const lc = (x) => x.toLowerCase();

await check('the deployment names the final addresses, slot by slot, and shows only SPX/ETH', () => {
  assert.equal(dep.chain, lc(FINAL.chain)); assert.equal(dep.boxes, lc(FINAL.boxes)); assert.equal(dep.seats, lc(FINAL.seats));
  assert.equal(dep.zap, lc(FINAL.zapSpx)); assert.equal(dep.wrapper, lc(FINAL.tSPXLP));
  assert.deepEqual(dep.tokens, [lc(FINAL.tSPXLP), lc(FINAL.pepePair), lc(FINAL.bold), lc(FINAL.tTACLP)]);
  assert.deepEqual([slots[1].zap, slots[1].exitBoxes, slots[1].wrapper, slots[1].pair, slots[1].token], [FINAL.zapSpx, FINAL.exitSpx, FINAL.tSPXLP, FINAL.spxPair, FINAL.spx].map(lc));
  assert.deepEqual([slots[2].zap, slots[2].exitBoxes, slots[2].pair], [FINAL.zapPepe, FINAL.exitPepe, FINAL.pepePair].map(lc));
  assert.deepEqual([slots[4].zap, slots[4].exitBoxes, slots[4].pool, slots[4].wrapper, slots[4].token], [FINAL.zapTac, FINAL.exitTac, FINAL.tacPool, FINAL.tTACLP, FINAL.tac].map(lc));
  assert.equal(slots[3].token, lc(FINAL.bold)); assert.equal(slots[3].zap, undefined);
  assert.deepEqual(L.shown(slots).map((s) => s.id), [1], 'only SPX/ETH is advertised; BOLD, PEPE and TAC are not shown');
  for (const a of [dep.chain, dep.boxes, dep.zap, dep.wrapper, ...dep.tokens]) assert.match(a, /^0x[0-9a-f]{40}$/);
  assert.ok(dep.born > 26_000_000, 'the wallet reads logs from a block no earlier than the addresses were fixed');
});
await check('selectors are the real ones (checked against `cast sig`)', () => {
  const want = { height: '0ef26743', state: 'c19d93fb', noteRoot: 'aec543b9', quoteInV2: 'b03c4485', quoteInPrecision: 'bd8c772c', quoteOut: 'c5dbdcf7', lpPerUnit: '33586de9', boxOf: '803122cd', settle: 'd6639c9b',
    boxCodeHash: '34ec6c91', zapInEth: '0566cdd3', zapInToken: '69efe931', zapInTokenPermit2: '1d22d6c3', errNotSettler: '05b94333', reserve0: '443cb4bc', reserve1: '5a76f25e', balanceOf: '70a08231', getReserves: '0902f1ac', totalSupply: '18160ddd' };
  for (const [k, v] of Object.entries(want)) assert.equal(sel[k], v, k);
  // the wallet's own copy of the two chain reads agrees
  const w = readFileSync(new URL('../dapp/starfish/wallet/starfish-v2-wallet.js', import.meta.url), 'utf8');
  assert.ok(w.includes(`height: '${sel.height}'`) && w.includes(`noteRoot: '${sel.noteRoot}'`));
});
await check('CREATE2 matches EIP-1014 example 0, and the exit box of terms matches an independent computation', () => {
  const zero = '0x' + '00'.repeat(20), init = '0x' + Buffer.from(keccak_256(Uint8Array.of(0))).toString('hex');
  assert.equal(L.create2(zero, '0x' + '00'.repeat(32), init, keccak_256), '0x4d1a2e2bb4f88f0250f26ffff098b0b30b26bf38');
  const t = L.makeTerms({ kind: 'eth', recipient: '0x' + '00'.repeat(19) + 'a1', minOut: 995_000_000_000_000_000n, deadline: 1_800_007_200n, salt: '0x' + '22'.repeat(32), settler: '0x' + '00'.repeat(19) + 'b2' });
  assert.equal(L.encodeTerms(t), '0000000000000000000000000000000000000000000000000000000000000001' + '00000000000000000000000000000000000000000000000000000000000000a1' + word(995_000_000_000_000_000n) + word(1_800_007_200n) + '22'.repeat(32) + word(0) + '00000000000000000000000000000000000000000000000000000000000000b2');
  assert.equal(L.boxOfLocal(t, { exitBoxes: lc(FINAL.exitSpx), codeHash: '0x' + '11'.repeat(32), keccak: keccak_256 }), '0x477a39612926abcf53207d340d9c31917f76b594');   // cast keccak, by hand
});
await check('every dead end is refused as a recipient, a refund or a settler, in every slot; an ordinary account is not', () => {
  const ok = '0x1111111111111111111111111111111111111111';
  for (const slot of Object.values(slots)) {
    for (const bad of [slot.zap, slot.pair, slot.pool, slot.token, slot.wrapper, slot.exitBoxes, dep.weth, dep.chain, dep.boxes, L.PERMIT2, '0x' + '0'.repeat(40)].filter(Boolean)) {
      assert.throws(() => L.screenTarget(bad, slot), /lost/, `${slot.key} ${bad}`);
      assert.throws(() => L.screenTarget(bad.toUpperCase().replace('0X', '0x'), slot), /lost/);
    }
    assert.equal(L.screenTarget(ok, slot), ok);
  }
  assert.throws(() => L.screenTarget('vitalik.eth', slots[1]), /not an Ethereum address/);
  assert.ok(Off.deadEnds().includes(dep.weth) && Off.deadEnds().includes(slots[1].pair) && Off.deadEnds().includes(slots[4].pool), 'the wallet is given the same list');
});
await check('the bound is always set and tight: 30 bps, 10 bps on the thin TAC/ETH pool, never looser than 1%', () => {
  assert.equal(L.boundBps(slots[1]), 30n); assert.equal(L.boundBps(slots[2]), 30n); assert.equal(L.boundBps(slots[4]), 10n);
  assert.equal(L.underQuote(1_000_000n, 30n), 997_000n); assert.equal(L.underQuote(1_000_000n, 10n), 999_000n);
  for (const bad of [0n, -1n, 101n, 5000n]) assert.throws(() => L.underQuote(1n, bad), /between 0.01% and 1%/);
  assert.deepEqual(L.joinWarnings(slots[4], 2n * 10n ** 18n).length, 1); assert.deepEqual(L.joinWarnings(slots[4], 10n ** 18n), []); assert.deepEqual(L.joinWarnings(slots[1], 50n * 10n ** 18n), []);
});
await check('a failure is told in plain words: the page\'s and the wallet\'s own sentences pass, a status, a parse error, a node\'s name or JSON never do', () => {
  const P = Off.plainError, said = (m) => Object.assign(new Error(m), { said: true });
  // their own sentences, as they are (a said error may tell a step before it was sent, which a flat "Nothing was sent" would deny)
  assert.equal(P(said('You cancelled the deposit in your wallet. No funds moved.')), 'You cancelled the deposit in your wallet. No funds moved.');
  assert.equal(P(said('Your wallet could not reach Ethereum to set up this deposit. Nothing was sent. Try again in a moment.')), 'Your wallet could not reach Ethereum to set up this deposit. Nothing was sent. Try again in a moment.');
  assert.equal(P(Object.assign(new Error('User rejected the request.'), { code: 4001 })), 'Cancelled. Nothing was sent.');
  assert.equal(P(new Error('Cancelled. Nothing was sent.')), 'Cancelled. Nothing was sent.');
  assert.equal(P(Object.assign(new Error('MetaMask Tx Signature: User denied transaction signature.'), { code: 'ACTION_REJECTED' })), 'Cancelled. Nothing was sent.');
  const raw = [new Error('http 503'), new SyntaxError('Unexpected token \'<\', "<html>clou"... is not valid JSON'), new Error('header not found'), new TypeError('Failed to fetch'), new TypeError('Load failed'),
    new Error('The Starfish node returned 503.'), new Error('{"code":-32000,"message":"insufficient funds for gas * price + value"}'), new Error('execution reverted: 0x08c379a0'), new Error('Internal JSON-RPC error.'),
    new Error('rpc timeout'), Object.assign(new Error('boom'), { status: 502 }), new Error('Cannot read properties of undefined (reading \'then\')'), 'plain string', null, undefined, {}];
  for (const e of raw) for (const what of ['read', 'send']) {
    const t = P(e, what);
    assert.ok(/^[A-Z].*[.!?]$/.test(t) && !/http|Unexpected|<|JSON|header not found|Failed to fetch|Load failed|node returned|[{}]|0x|rpc|undefined|reading|boom|reverted|status/i.test(t), `${what}: ${String(e?.message ?? e)} -> ${t}`);
  }
  assert.match(P(new Error('http 503'), 'read'), /Ethereum could not be read/); assert.match(P(new Error('http 503'), 'send'), /nothing was sent/);
  assert.ok(P(said('x'.repeat(400) + '.'), 'read').length < 120, 'a long message is not shown');
  assert.ok(!/0x[0-9a-f]{8}/i.test(P(said('The relay answered: 0xdeadbeefcafe0000.'), 'send')), 'hex in a message is never shown');
});
await check('typed amounts parse exactly, and refuse more places than the token has', () => {
  assert.equal(L.parseUnits('1.5', 18), 1_500_000_000_000_000_000n); assert.equal(L.parseUnits('0.00000001', 8), 1n); assert.equal(L.parseUnits('.5', 8), 50_000_000n);
  for (const bad of ['', '.', 'abc', '1.123456789', '-1', '1e5', '1,5']) assert.equal(L.parseUnits(bad, 8), null, bad);
  assert.equal(L.shareOf(1000n, 50), 500n); assert.equal(L.shareOf(1000n, 500), 1000n); assert.equal(L.shareOf(1000n, -4), 0n);
});

// ---- a chain that answers what the zaps and boxes are asked ----------------------------------------------------------------------------------
function fakeChain({ code = '0x6001', quoteIn = 5_000_000_000n, per = 1_000_000n, quoteOut = 10n ** 18n, boxCodeHash = '0x' + '11'.repeat(32), boxLie = false, height = 7n } = {}) {
  const calls = [];
  const c = {
    calls,
    rpc: async (m, p) => { calls.push([m, p]); if (m === 'eth_getCode') return code; if (m === 'eth_call') return '0x' + word(1); throw new Error('unexpected ' + m); },
    read: async (to, data) => {
      calls.push(['read', to, data]);
      const s = data.slice(2, 10);
      if (s === sel.height || s === sel.state) return '0x' + word(height);
      if (s === sel.quoteInV2 || s === sel.quoteInPrecision) return '0x' + word(quoteIn);
      if (s === sel.lpPerUnit) return '0x' + word(per);
      if (s === sel.quoteOut) { c.lastOutAsk = [BigInt('0x' + data.slice(10, 74)), BigInt('0x' + data.slice(74, 138))]; return '0x' + word(quoteOut); }
      if (s === sel.boxCodeHash) return boxCodeHash;
      if (s === sel.boxOf) {
        const t = { kind: Number(BigInt('0x' + data.slice(10, 74))), recipient: '0x' + data.slice(10 + 64 + 24, 10 + 128), minOut: BigInt('0x' + data.slice(10 + 128, 10 + 192)), deadline: BigInt('0x' + data.slice(10 + 192, 10 + 256)), salt: '0x' + data.slice(10 + 256, 10 + 320), tip: BigInt('0x' + data.slice(10 + 320, 10 + 384)), settler: '0x' + data.slice(10 + 384 + 24, 10 + 448) };
        return '0x' + (boxLie ? word(1) : word(BigInt(L.boxOfLocal(t, { exitBoxes: to, codeHash: boxCodeHash, keccak: keccak_256 }))));
      }
      throw new Error('unexpected read ' + s);
    },
  };
  return c;
}
const slot = slots[1], ME = '0x' + '5a'.repeat(20);

await check('a join is quoted by the zap, bounded 30 bps under it, and buys whole units; too small, or nothing, is refused', async () => {
  const c = fakeChain({ quoteIn: 5_000_000_000n, per: 1_000_000n });
  const q = await L.quoteJoin({ c, dep, slot, pay: 'eth', amount: 10n ** 18n, sel });
  assert.equal(q.lp, 5_000_000_000n); assert.equal(q.minLp, 4_985_000_000n); assert.equal(q.units, 4985n); assert.equal(q.receive, 4_985_000_000n); assert.equal(q.change, 15_000_000n);
  assert.equal(q.bps, 30n);
  const ask = c.calls.find((x) => x[0] === 'read' && x[2].startsWith('0x' + sel.quoteInV2));
  assert.equal(ask[1], slot.zap); assert.ok(ask[2].includes(dep.weth.slice(2)), 'ETH is quoted as WETH');
  const t = await L.quoteJoin({ c: fakeChain({ quoteIn: 7n }), dep, slot, pay: 'token', amount: 1n, sel }).catch((e) => e);
  assert.match(t.message, /too small/);
  await assert.rejects(L.quoteJoin({ c: fakeChain({ quoteIn: 0n }), dep, slot, pay: 'eth', amount: 1n, sel }), /give nothing/);
  const tac = await L.quoteJoin({ c: fakeChain({ quoteIn: 10_000_000_000_000n, per: 100_000_000_000n }), dep, slot: slots[4], pay: 'eth', amount: 10n ** 17n, sel });
  assert.equal(tac.bps, 10n); assert.equal(tac.minLp, 9_990_000_000_000n); assert.equal(tac.units, 99n);
  const precisionAsk = (c2) => c2.calls.find((x) => x[0] === 'read' && x[2].startsWith('0x' + sel.quoteInPrecision));
  const c3 = fakeChain({ quoteIn: 10n ** 12n, per: 10n ** 11n }); await L.quoteJoin({ c: c3, dep, slot: slots[4], pay: 'token', amount: 5n, sel });
  assert.ok(precisionAsk(c3)[2].endsWith(word(0) + word(5)), 'the Precision zap is asked with a bool');
});
await check('join hands the wallet the bounded amount, refuses a dead-end account, and names who pays', async () => {
  const sent = [];
  const wallet = { zapDeposit: async (id, units, o) => { sent.push([id, units, o]); return { ok: true }; } };
  const c = fakeChain();
  const r = await L.join({ wallet, c, dep, slot, pay: 'eth', amount: 10n ** 18n, sel, address: ME, confirm: () => true });
  assert.equal(sent[0][0], 1); assert.equal(sent[0][1], 4985n); assert.equal(sent[0][2].pay.kind, 'eth'); assert.equal(sent[0][2].pay.amount, 10n ** 18n);
  assert.match(sent[0][2].note, /0\.3%/); assert.equal(r.quote.units, 4985n);
  await L.join({ wallet, c, dep, slot, pay: 'token', amount: 10n ** 8n, sel, address: ME });
  assert.equal(sent[1][2].pay.via, 'permit2'); assert.match(sent[1][2].more, /Permit2/);
  await L.join({ wallet, c, dep, slot, pay: 'token', amount: 10n ** 8n, via: 'allowance', sel, address: ME });
  assert.equal(sent[2][2].pay.via, 'allowance'); assert.match(sent[2][2].more, /exactly this amount for the zap/);
  for (const bad of [slot.zap, slot.pair, dep.weth, slot.token, slot.wrapper, '0x' + '0'.repeat(40)]) await assert.rejects(L.join({ wallet, c, dep, slot, pay: 'eth', amount: 1n, sel, address: bad }), /lost|pool's own/);
  await assert.rejects(L.join({ wallet, c, dep, slot, pay: 'gas', amount: 1n, sel, address: ME }), /Pick ETH/);
  await assert.rejects(L.join({ wallet, c, dep, slot: slots[3], pay: 'eth', amount: 1n, sel, address: ME }), /not open/);
  assert.equal(sent.length, 3, 'no refused join reached the wallet');
});
await check('a leave: the exit\'s own quote, 30 bps under it as the least, the reader\'s own account settling, an LP payout open to anyone', async () => {
  const c = fakeChain({ quoteOut: 10n ** 18n });
  const rand = (k) => Uint8Array.from({ length: k }, (_, i) => i + 1);
  const plan = await L.planLeave({ c, dep, slot, units: 100n, paid: 99n, kind: 'eth', recipient: ME, settler: ME, now: 1_800_000_000, keccak: keccak_256, sel, rand });
  assert.deepEqual(c.lastOutAsk, [99n * L.UNIT, 1n], 'asked what 99 paid units pay in ETH');
  assert.equal(plan.minOut, 997_000_000_000_000_000n); assert.equal(plan.terms.minOut, plan.minOut);
  assert.equal(plan.terms.settler, ME); assert.equal(plan.terms.recipient, ME); assert.equal(plan.terms.tip, 0n); assert.equal(plan.terms.deadline, 1_800_000_000n + 7200n);
  assert.equal(plan.terms.kind, L.KIND.eth); assert.equal(plan.bps, 30n);
  assert.equal(plan.box, L.boxOfLocal(plan.terms, { exitBoxes: slot.exitBoxes, codeHash: '0x' + '11'.repeat(32), keccak: keccak_256 }));
  const lp = await L.planLeave({ c, dep, slot, units: 100n, paid: 99n, kind: 'lp', recipient: ME, settler: ME, now: 1_800_000_000, keccak: keccak_256, sel, rand });
  assert.equal(lp.terms.settler, '0x' + '0'.repeat(40), 'an LP payout swaps nothing: anyone may settle it'); assert.ok(lp.minOut > 0n && lp.minOut < 10n ** 18n);
  const tac = await L.planLeave({ c, dep, slot: slots[4], units: 100n, paid: 99n, kind: 'token', recipient: ME, settler: ME, now: 1_800_000_000, keccak: keccak_256, sel, rand });
  assert.equal(tac.minOut, 999_000_000_000_000_000n, 'the thin pool keeps 10 bps');
});
await check('a leave refuses a dead-end recipient or settler, a box the node names differently, nothing to take, and an exit that pays nothing', async () => {
  const rand = (k) => new Uint8Array(k);
  const base = { dep, slot, units: 10n, paid: 9n, kind: 'eth', recipient: ME, settler: ME, now: 1, keccak: keccak_256, sel, rand };
  for (const bad of [slot.zap, slot.pair, slot.token, slot.wrapper, slot.exitBoxes, dep.weth, dep.chain, '0x' + '0'.repeat(40)]) {
    await assert.rejects(L.planLeave({ ...base, c: fakeChain(), recipient: bad }), /lost/, 'recipient ' + bad);
    await assert.rejects(L.planLeave({ ...base, c: fakeChain(), settler: bad }), /lost/, 'settler ' + bad);
  }
  await assert.rejects(L.planLeave({ ...base, c: fakeChain({ boxLie: true }) }), /another box address/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain(), paid: 0n }), /nothing to take/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain({ quoteOut: 0n }) }), /pay nothing/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain(), kind: 'gold' }), /what to be paid in/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain(), slot: slots[3] }), /not set up/);
});
await check('an exit is recorded before it is sent, kept once sent, and forgotten when nothing was sent', async () => {
  const store = (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; })();
  const plan = await L.planLeave({ c: fakeChain(), dep, slot, units: 10n, paid: 9n, kind: 'eth', recipient: ME, settler: ME, now: 1, keccak: keccak_256, sel, rand: (k) => new Uint8Array(k) });
  const seen = [];
  const wallet = { send: async (id, units, to) => { seen.push([id, units, to, L.readExits('pub', store).length]); return {}; } };
  await L.leave({ wallet, slot, plan, pub: 'pub', storage: store });
  assert.deepEqual(seen[0], [1, 10n, plan.box, 1], 'the record was there when the spend went out, and the exit went to the box');
  const [rec] = L.readExits('pub', store); assert.equal(rec.state, 'sent'); assert.equal(rec.terms.minOut, String(plan.minOut));
  assert.deepEqual(L.exitTerms(rec), plan.terms, 'the terms round-trip, so the box can always be found again');
  const refuse = { send: async () => { throw Object.assign(new Error('Cancelled. Nothing was sent.'), { said: true }); } };
  await assert.rejects(L.leave({ wallet: refuse, slot, plan: { ...plan, box: '0x' + '9'.repeat(40) }, pub: 'pub', storage: store }), /Cancelled/);
  assert.deepEqual(L.readExits('pub', store).map((x) => x.box), [plan.box], 'a refused exit leaves no record');
});
await check('settling asks Ethereum first, from the reader\'s account, and only the settler or recipient is let send a swapping payout early', async () => {
  const plan = await L.planLeave({ c: fakeChain(), dep, slot, units: 10n, paid: 9n, kind: 'eth', recipient: ME, settler: ME, now: Math.floor(Date.now() / 1000), keccak: keccak_256, sel, rand: (k) => new Uint8Array(k) });
  const rec = L.exitRecord(slot, plan);
  const ok = fakeChain();
  const r = await L.canSettle({ c: ok, slot, rec, from: ME, now: Math.floor(Date.now() / 1000), sel });
  assert.equal(r.ok, true);
  const dry = { rpc: async () => { throw new Error('execution reverted'); } };
  assert.match((await L.canSettle({ c: dry, slot, rec, from: ME, now: Math.floor(Date.now() / 1000), sel })).why, /not reached its box/);
  const late = await L.canSettle({ c: dry, slot, rec, from: ME, now: Math.floor(Date.now() / 1000) + 9000, sel }); assert.equal(late.late, true);
  const ask = ok.calls.find((x) => x[0] === 'eth_call')[1][0];
  assert.equal(ask.from, ME); assert.equal(ask.to, slot.exitBoxes); assert.equal(ask.data, L.settleData(plan.terms, sel));
  const sent = [];
  const host = (from) => ({ address: () => from, provider: () => ({ request: async (r) => { sent.push(r); return r.method === 'eth_chainId' ? '0x1' : '0xhash'; } }) });
  assert.equal(await L.settle({ c: ok, slot, rec, host: host(ME), sel }), '0xhash');
  assert.equal(sent.at(-1).params[0].to, slot.exitBoxes);
  await assert.rejects(L.settle({ c: ok, slot, rec, host: host('0x' + '77'.repeat(20)), sel }), /only by its settler or recipient/);
  const lpRec = L.exitRecord(slot, await L.planLeave({ c: fakeChain(), dep, slot, units: 10n, paid: 9n, kind: 'lp', recipient: ME, settler: ME, now: Math.floor(Date.now() / 1000), keccak: keccak_256, sel, rand: (k) => new Uint8Array(k) }));
  assert.equal(await L.settle({ c: ok, slot, rec: lpRec, host: host('0x' + '77'.repeat(20)), sel }), '0xhash', 'anyone may settle an LP payout');
});
await check('positions: the LP a private balance is, and what it is worth at the pair\'s reserves now (real reads, nothing for an empty slot)', async () => {
  // reserves: WETH 2000e18, SPX 10e14 (8 decimals: 10 million SPX); supply 3e17; the SPX is token0 or token1 by address order
  const wethFirst = BigInt(dep.weth) < BigInt(slot.token);
  const c = { read: async (to, data) => {
    const s = data.slice(2, 10);
    if (s === sel.getReserves) { const w = 2000n * 10n ** 18n, t = 10n ** 15n; return '0x' + word(wethFirst ? w : t) + word(wethFirst ? t : w) + word(0); }
    if (s === sel.totalSupply) return '0x' + word(3n * 10n ** 17n);
    if (s === sel.lpPerUnit) return '0x' + word(10n ** 6n);
    throw new Error('unexpected ' + s);
  } };
  const out = await L.positions({ c, dep, slots, balances: { 1: '300000000000', 2: '0' }, sel });
  assert.equal(out.length, 1); assert.equal(out[0].slot.id, 1); assert.equal(out[0].lp, 3n * 10n ** 17n);
  assert.equal(out[0].worth.eth, 2000n * 10n ** 18n); assert.equal(out[0].worth.token, 10n ** 15n);
  assert.deepEqual(await L.positions({ c, dep, slots, balances: {}, sel }), []);
});

// ---- the page turns itself on ---------------------------------------------------------------------------------------------------------------
await check('before the contracts exist the page shows nothing new; once they have code and answer, it opens, with no edit', async () => {
  const M = await load(null);
  assert.equal(M.deployed(), false); assert.equal(M.tideOpen({ getItem: () => null }), false);
  assert.equal(await M.tideLive({ c: fakeChain({ code: '0x' }), sel }), false);
  assert.equal(M.deployed(), false, 'no code: still nothing new');
  assert.equal(await M.tideLive({ c: fakeChain({ code: '0x6001' }), sel }), false, 'asked again only after a minute');
  assert.equal(M.deployed(), false);
  assert.equal(await M.tideLive({ c: fakeChain({ code: '0x6001' }), sel, force: true }), true);
  assert.equal(M.deployed(), true); assert.equal(M.tideOpen({ getItem: () => null }), true);
  const N = await load(null);
  const noRead = fakeChain(); noRead.read = async () => { throw new Error('execution reverted'); };
  assert.equal(await N.tideLive({ c: noRead, sel, force: true }), false, 'code but no height() or state(): not live');
  assert.equal(await L.poolLive(fakeChain({ code: '0x' }), dep, sel), false); assert.equal(await L.poolLive(fakeChain(), dep, sel), true);
  const ro = fakeChain(); await N.tideLive({ c: ro, sel, force: true });
});
await check('the liveness probe asks only the pool, never an account: its calls name no one', async () => {
  const c = fakeChain();
  await L.poolLive(c, dep, sel);
  assert.deepEqual(c.calls.map((x) => x[0]), ['eth_getCode', 'read', 'read']);
  assert.ok(c.calls.every((x) => !JSON.stringify(x).includes(ME.slice(2))));
});
await check('nothing in the logic or the panel fetches on its own: every read is the page\'s private-route reader', () => {
  for (const f of ['tide-lp.js', 'tide-lp-ui.js']) {
    const src = readFileSync(new URL(`../dapp/spx/${f}`, import.meta.url), 'utf8');
    assert.ok(!/\bfetch\s*\(/.test(src) && !/XMLHttpRequest|WebSocket|sendBeacon|https?:\/\//.test(src), `${f} reaches the network by itself`);
    assert.ok(!/eth_sendRawTransaction|rpc\.flashbots|publicnode/.test(src));
  }
  const tide = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8');
  assert.match(tide, /walletRpcFetch\(1, \{ sensitive: \(\) => true \}\)/, 'the chain reader is the private route\'s, marked sensitive');
  const ui = readFileSync(new URL('../dapp/spx/tide-lp-ui.js', import.meta.url), 'utf8');
  assert.equal((ui.match(/chainOf\(\)/g) || []).length >= 3, true); assert.ok(!/provider\(\)\.request\(\{ method: 'eth_call'/.test(ui));
  const main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
  assert.match(main, /tideLive\(\)/); assert.match(main, /tide-lp-ui\.js/);
});
await check('the wallet\'s zap deposit and exit use the Tide config: exit payout list, zaps by slot, balances over the deployment\'s assets', () => {
  const w = readFileSync(new URL('../dapp/starfish/wallet/starfish-v2-wallet.js', import.meta.url), 'utf8');
  assert.match(w, /const assetList = \(\) => cfg\.assets \|\| V2_ASSETS/);
  assert.equal((w.match(/V2_ASSETS\.map\(/g) || []).length, 0, 'no balance or scan reads a fixed asset list any more');
  assert.match(w, /async function zapDeposit/); assert.match(w, /exitPays:/); assert.match(w, /c\.noCaps && Array\.isArray\(c\.tokens\)/);
  const t = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8');
  assert.match(t, /zaps: Object\.fromEntries/); assert.match(t, /deadEnds: deadEnds\(\)/);
});

console.log(`${n} passed`);
