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
globalThis.__tideStubs = { walletRpcFetch: () => 'routed', apiFetch: () => () => Promise.reject(new Error('unused')), jsonRpc: () => async () => { throw new Error('no chain here'); }, poolLive: L.poolLive, selectorsWith: L.selectorsWith,
  stepWait: L.stepWait, liveWaits: L.liveWaits, waitText: L.waitText, readWaits: L.readWaits, patchWait: L.patchWait, addWait: L.addWait, stateText: L.stateText, ensureMainnet: L.ensureMainnet };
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
  zapSpx: '0x000000CedFCB50Ffff83C49061A90233F0f18128', zapPepe: '0x00000021Bd2c6a18C53D3EEeADEd21ceCF08CbC1', zapTac: '0x00000015260CF6BCA2aF92b72EA04275A2A1502D', boxes: '0xb71780e9333b7777B4eBA3b0f1Ae5AF29e58057c',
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
    boxCodeHash: '34ec6c91', zapInEth: '0566cdd3', zapInToken: '69efe931', zapInTokenPermit2: '1d22d6c3', errNotSettler: '05b94333', reserve0: '443cb4bc', reserve1: '5a76f25e', balanceOf: '70a08231', getReserves: '0902f1ac', totalSupply: '18160ddd',
    lpZapChain: '43ee8213', lpZapAsset: '4800d97f', lpZapLp: 'b6fccf8a', lpZapWrapper: 'e1eb13c1', lpZapPermit2: '6afdd850' };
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
await check('the list of accounts a refund must never go to has every address LpDepositZap refuses (WETH, the SPX and PEPE tokens, the pairs, the zaps, the chain, Permit2, the wrappers, zero), and the LP zap itself once it is named', async () => {
  const ends = Off.deadEnds(), WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
  for (const a of [WETH, FINAL.spx, '0x6982508145454ce325ddbe47a25d4ec3d2311933', FINAL.spxPair, FINAL.pepePair, FINAL.zapSpx, FINAL.zapPepe, FINAL.zapTac, FINAL.chain, '0x000000000022D473030F116dDEE9F6B43aC78BA3', FINAL.tSPXLP, FINAL.tTACLP, FINAL.tacPool, FINAL.tac, '0x' + '0'.repeat(40)]) assert.ok(ends.includes(lc(a)), a);
  const LPZAP = '0x' + '5e'.repeat(20);
  const On = await load({ ...Off.TIDE, slots: { ...Off.TIDE.slots, 1: { ...Off.TIDE.slots[1], lpZap: LPZAP } } });
  assert.ok(On.deadEnds().includes(LPZAP), 'a deposit zap is a dead end for every payout');
  assert.ok(!Off.deadEnds().includes(LPZAP));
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
// the head is past reference block 8 * (3 * REF_MOD + 5), whose residue is 5; its block time is `ts`
const HEAD = 8n * (3n * L.REF_MOD + 5n) + 3n, REF = HEAD / 8n * 8n;
function fakeChain({ code = '0x6001', quoteIn = 5_000_000_000n, per = 1_000_000n, quoteOut = 10n ** 18n, boxCodeHash = '0x' + '11'.repeat(32), boxLie = false, height = 7n, head = HEAD, ts = BigInt(Math.floor(Date.now() / 1000)), quoteErr = null, credit = null } = {}) {
  const calls = [];
  const c = {
    calls,
    rpc: async (m, p) => {
      calls.push([m, p]);
      if (m === 'eth_getCode') return code;
      if (m === 'eth_blockNumber') return '0x' + head.toString(16);
      if (m === 'eth_getBlockByNumber') { c.timeAsk = BigInt(p[0]); return { number: p[0], timestamp: '0x' + ts.toString(16) }; }
      if (m === 'eth_call' && p[0].data.startsWith('0x' + sel.quoteOut)) {
        if (quoteErr) throw new Error(quoteErr);
        c.lastOutAsk = [BigInt('0x' + p[0].data.slice(10, 74)), BigInt('0x' + p[0].data.slice(74, 138))]; c.lastOutTag = BigInt(p[1]); return '0x' + word(quoteOut);
      }
      if (m === 'eth_call') return '0x' + word(1);
      throw new Error('unexpected ' + m);
    },
    read: async (to, data) => {
      if (code === '0x') { calls.push(['read', to, data]); return '0x'; }      // a call to an address with no code is answered with nothing
      calls.push(['read', to, data]);
      const s = data.slice(2, 10);
      if (s === sel.height || s === sel.state) return '0x' + word(height);
      if (s === sel.quoteInV2 || s === sel.quoteInPrecision) return '0x' + word(quoteIn);
      if (s === sel.lpPerUnit) return '0x' + word(per);
      if (s === sel.quoteOut) { c.lastOutAsk = [BigInt('0x' + data.slice(10, 74)), BigInt('0x' + data.slice(74, 138))]; return '0x' + word(quoteOut); }
      if (s === sel.boxCodeHash) return boxCodeHash;
      if (credit && s === sel.balanceOf) return '0x' + word(credit('0x' + data.slice(34)));
      if (credit && s === sel.owed) return '0x' + word(0);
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
// the wallet's `exitTrim`, at a rate of one unit a share less one unit of exit fee: the most shares, down from all of `u`, whose payout has the residue
const trim = (u, mod, r) => { for (let s = u; s > 1n; s--) if ((s - 1n) % mod === r) return { shares: s, paid: s - 1n, heldShares: u - s, heldUnits: u - s }; return null; };
const saltOf = (k) => '0x' + (BigInt(k) + 1n).toString(16).padStart(64, '0');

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
  assert.match(sent[0][2].note, /Price limit 0\.3%/); assert.match(sent[0][2].note, /up to 15000000 LP/); assert.equal(r.quote.units, 4985n);
  await L.join({ wallet, c, dep, slot, pay: 'token', amount: 10n ** 8n, sel, address: ME });
  assert.equal(sent[1][2].pay.via, 'permit2'); assert.match(sent[1][2].more, /Approve exactly 100000000 SPX for Permit2/);
  await L.join({ wallet, c, dep, slot, pay: 'token', amount: 10n ** 8n, via: 'allowance', sel, address: ME });
  assert.equal(sent[2][2].pay.via, 'allowance'); assert.match(sent[2][2].more, /Approve exactly 100000000 SPX for the deposit zap/);
  // the page's formatters show the amounts the way the reader reads them
  await L.join({ wallet, c, dep, slot, pay: 'token', amount: 10n ** 8n, via: 'allowance', sel, address: ME, fmt: { lp: (x) => `${x} lp`, token: (x) => `${Number(x) / 1e8}` } });
  assert.match(sent[3][2].more, /Approve exactly 1 SPX/); assert.match(sent[3][2].note, /up to 15000000 lp/);
  sent.pop();
  for (const bad of [slot.zap, slot.pair, dep.weth, slot.token, slot.wrapper, '0x' + '0'.repeat(40)]) await assert.rejects(L.join({ wallet, c, dep, slot, pay: 'eth', amount: 1n, sel, address: bad }), /lost|pool's own/);
  await assert.rejects(L.join({ wallet, c, dep, slot, pay: 'gas', amount: 1n, sel, address: ME }), /Pick ETH/);
  await assert.rejects(L.join({ wallet, c, dep, slot: slots[3], pay: 'eth', amount: 1n, sel, address: ME }), /not open/);
  assert.equal(sent.length, 3, 'no refused join reached the wallet');
});
// ---- joining with LP tokens the holder already has --------------------------------------------------------------------------------------------
const LPZAP = '0x' + 'a7'.repeat(20), padA = (a) => word(BigInt(a));
// a chain whose LpDepositZap answers its immutables as given (`over` swaps any one of them), with `held` LP in the reader's wallet
function lpChain({ held = 12_345_678n, per = 1_000_000n, quotePer = per, code = '0x6001', over = {}, slotId = 1, staked = 0n, account = '0x', receipt = null } = {}) {
  const calls = [], me = lc(ME);
  const ans = { lpZapChain: padA(dep.chain), lpZapAsset: word(slotId), lpZapLp: padA(slot.lp), lpZapWrapper: padA(slot.wrapper), lpZapPermit2: padA(L.PERMIT2), ...over };
  return {
    calls,
    rpc: async (m, p) => { calls.push([m, p]); if (m === 'eth_getCode') return p[0] === LPZAP ? code : lc(p[0]) === me ? account : '0x6001'; if (m === 'eth_getTransactionReceipt') return receipt; throw new Error('unexpected ' + m); },
    read: async (to, data) => {
      calls.push(['read', to, data]);
      const s = data.slice(2, 10);
      for (const [k, v] of Object.entries(ans)) if (s === sel[k]) { if (to !== LPZAP) throw new Error('asked the wrong contract ' + to); return '0x' + v; }
      if (s === sel.lpPerUnit) return '0x' + word(to === LPZAP ? per : quotePer);
      if (s === sel.balanceOf) { if (to !== slot.lp || data.slice(34) !== me.slice(2)) throw new Error('balance of the wrong account or token'); return '0x' + word(typeof held === 'function' ? held() : held); }
      if (s === sel.staked) { if (to !== FARM || data.slice(34) !== me.slice(2)) throw new Error('stake of the wrong account or farm'); return '0x' + word(staked); }
      throw new Error('unexpected read ' + s);
    },
  };
}
const FARM = '0x' + 'fa'.repeat(20);
const slotLp = L.slotsOf({ ...dep, slots: { ...dep.slots, 1: { ...dep.slots[1], lpZap: LPZAP } } })[1];   // as the page builds it: the zap joins the dead ends
await check('the LP-token option is on only when the slot names a zap that has code and is this slot\'s: every immutable is checked, and a bad answer is "off", never a throw', async () => {
  const none = lpChain();
  const slotNoZap = L.slotsOf({ ...dep, slots: { ...dep.slots, 1: { ...dep.slots[1], lpZap: null } } })[1];
  assert.equal(await L.lpZapLive(none, dep, slotNoZap, sel), null, 'no address in the deployment: off');
  assert.equal(none.calls.length, 0, '... and nothing was asked');
  assert.deepEqual(await L.lpZapLive(lpChain(), dep, slotLp, sel), { per: 1_000_000n });
  assert.equal(await L.lpZapLive(lpChain({ code: '0x' }), dep, slotLp, sel), null, 'no code at the address');
  for (const [k, bad] of [['lpZapChain', padA('0x' + '11'.repeat(20))], ['lpZapAsset', word(2)], ['lpZapLp', padA(slots[2].pair)], ['lpZapWrapper', padA(slots[4].wrapper)], ['lpZapPermit2', padA('0x' + '22'.repeat(20))]]) {
    assert.equal(await L.lpZapLive(lpChain({ over: { [k]: bad } }), dep, slotLp, sel), null, k);
  }
  assert.equal(await L.lpZapLive(lpChain({ per: 1_000_001n, quotePer: 1_000_000n }), dep, slotLp, sel), null, 'the deposit zap and the quote zap must name one unit');
  assert.equal(await L.lpZapLive(lpChain({ per: 0n, quotePer: 0n }), dep, slotLp, sel), null, 'a unit of zero');
  const broken = lpChain(); broken.read = async () => { throw new Error('http 503'); };
  assert.equal(await L.lpZapLive(broken, dep, slotLp, sel), null, 'an unreadable chain: off');
  assert.equal(await L.lpZapLive(lpChain(), dep, { ...slotLp, lpZap: 'not an address' }, sel), null);
});
await check('what a holder can deposit of their LP: whole units (floor), the LP those cost, and the dust under one unit that stays in the wallet', async () => {
  const h = await L.lpHolding(lpChain({ held: 12_345_678n }), slotLp, ME, 1_000_000n, sel);
  assert.deepEqual([h.balance, h.units, h.take, h.dust], [12_345_678n, 12n, 12_000_000n, 345_678n]);
  const z = await L.lpHolding(lpChain({ held: 999_999n }), slotLp, ME, 1_000_000n, sel);
  assert.deepEqual([z.units, z.take, z.dust], [0n, 0n, 999_999n]);
  assert.equal((await L.lpHolding(lpChain({ held: 5_000_000n }), slotLp, ME, 1_000_000n, sel)).dust, 0n);
});
await check('depositing LP tokens: the wallet is handed exactly units x LP_PER_UNIT and nothing else; refusals never reach it', async () => {
  const sent = [];
  const wallet = { zapDeposit: async (id, units, o) => { sent.push([id, units, o]); return { ok: true }; } };
  const r = await L.joinLp({ wallet, c: lpChain(), dep, slot: slotLp, units: 12n, sel, address: ME, confirm: () => true });
  assert.equal(sent[0][0], 1); assert.equal(sent[0][1], 12n); assert.deepEqual(sent[0][2].pay, { kind: 'lp', amount: 12_000_000n, via: 'auto' });
  assert.match(sent[0][2].note, /no swap and no price/); assert.match(sent[0][2].note, /under one unit stays in your wallet/);
  assert.equal(r.units, 12n); assert.equal(r.lp, 12_000_000n);
  const before = sent.length, go = (o) => L.joinLp({ wallet, c: lpChain(), dep, slot: slotLp, units: 1n, sel, address: ME, ...o });
  await assert.rejects(go({ units: 13n }), /You hold less than that/);
  await assert.rejects(go({ units: 0n }), /less than one unit/);
  await assert.rejects(go({ units: -3n }), /less than one unit/);
  await assert.rejects(go({ slot: L.slotsOf({ ...dep, slots: { ...dep.slots, 1: { ...dep.slots[1], lpZap: null } } })[1] }), /takes no liquidity tokens here/);
  await assert.rejects(go({ c: lpChain({ code: '0x' }) }), /not taking liquidity tokens just now/);
  await assert.rejects(go({ c: lpChain({ over: { lpZapWrapper: padA(slots[4].wrapper) } }) }), /not taking liquidity tokens just now/);
  await assert.rejects(go({ address: '' }), /Connect an Ethereum wallet/);
  for (const bad of [slot.zap, slot.pair, dep.weth, slot.token, slot.wrapper, LPZAP, '0x' + '0'.repeat(40)]) await assert.rejects(go({ address: bad }), /lost|pool's own/, 'account ' + bad);
  assert.equal(sent.length, before, 'no refused deposit reached the wallet');
});
const slotFarm = L.slotsOf({ ...dep, slots: { ...dep.slots, 1: { ...dep.slots[1], lpZap: LPZAP, farm: FARM } } })[1];
await check('LP still staked in the slot\'s farm counts as held; a slot with no farm asks no farm', async () => {
  const h = await L.lpHolding(lpChain({ held: 1_500_000n, staked: 12_000_001n }), slotFarm, ME, 1_000_000n, sel);
  assert.deepEqual([h.balance, h.wallet, h.staked, h.units, h.take, h.dust], [13_500_001n, 1_500_000n, 12_000_001n, 13n, 13_000_000n, 500_001n]);
  const none = lpChain({ held: 5n, staked: 9n }), n = await L.lpHolding(none, slotLp, ME, 1_000_000n, sel);
  assert.deepEqual([n.balance, n.staked], [5n, 0n]); assert.ok(!none.calls.some((x) => x[2]?.slice(2, 10) === sel.staked));
});
await check('entering with staked LP: exactly what the wallet is short of leaves the farm, from the staker\'s own account, and the deposit follows only once Ethereum shows it in the wallet', async () => {
  const steps = [], sent = [];
  let inWallet = 1_500_000n;
  const wallet = { zapDeposit: async (id, units, o) => { steps.push('deposit'); sent.push([id, units, o]); return { ok: true }; } };
  const host = { address: () => ME, provider: () => ({ request: async ({ method, params }) => {
    if (method === 'eth_chainId') return '0x1';
    steps.push('farm'); const [t] = params;
    assert.equal(method, 'eth_sendTransaction'); assert.equal(t.from, ME); assert.equal(t.to, FARM); assert.equal(t.value, '0x0'); assert.equal(t.data, '0x2e1a7d4d' + word(1_500_000n), 'withdraw(the 1.5 units the wallet is short of)');
    setTimeout(() => { inWallet += 1_500_000n; steps.push('mined'); }, 40);
    return '0x' + 'ab'.repeat(32);
  } }) };
  const asked = [], stages = [], go = (o) => L.joinLp({ wallet, c: lpChain({ held: () => inWallet, staked: 12_000_001n }), dep, slot: slotFarm, units: 3n, sel, address: ME, host, pollMs: 10, confirm: (x) => { asked.push(x); return true; }, onStage: (s, i) => stages.push([s, i?.step]), ...o });
  await go();
  assert.deepEqual(steps, ['farm', 'mined', 'deposit']); assert.deepEqual(asked, [{ kind: 'unstake', amount: '1500000' }]); assert.deepEqual(stages, [['unstake', 'wallet'], ['unstake', 'mining'], ['unstake', 'done']]);
  assert.deepEqual(sent[0][2].pay, { kind: 'lp', amount: 3_000_000n, via: 'auto' });
  // enough in the wallet: the farm is left alone
  steps.length = 0; await go({ units: 3n }); assert.deepEqual(steps, ['deposit']);
  // refusals: nothing is deposited, and what is said is where the LP is
  inWallet = 0n; steps.length = 0;
  await assert.rejects(go({ confirm: () => false }), /^Error: Cancelled\. Nothing was sent\.$/); assert.deepEqual(steps, []);
  await assert.rejects(go({ host: { address: () => ME, provider: () => null } }), /Connect the Ethereum wallet that staked this LP/);
  await assert.rejects(go({ units: 14n }), /You hold less than that/); assert.deepEqual(steps, []);
  const still = { address: () => ME, provider: () => ({ request: async ({ method }) => (method === 'eth_chainId' ? '0x1' : '0x' + 'cd'.repeat(32)) }) };
  await assert.rejects(go({ host: still, c: lpChain({ held: 0n, staked: 12_000_001n, receipt: { status: '0x0' } }) }), /still staked there/);
  await assert.rejects(go({ host: still, waitMs: 30, c: lpChain({ held: 0n, staked: 12_000_001n }) }), /still on its way out of the farm/);
  assert.ok(!steps.includes('deposit'));
});
await check('how an account pays in LP: a plain key by signature; an account with code only where its signature is known to be taken, else by one exact approval', async () => {
  const slot4 = { ...slotFarm, kindOfPair: 'precision' }, way = (account, s = slot4) => L.lpWay(lpChain({ account }), s, ME);
  assert.equal(await way('0x'), 'auto'); assert.equal(await way('0x6080'), 'allowance', 'a contract account');
  for (const a of L.SIGNS_PLAIN) assert.equal(await way('0xef0100' + a.slice(2)), 'auto', a);
  assert.equal(await way('0xef010069007702764179f14f51cdce752f4f775d74e139'), 'allowance', 'refuses a plain signature');
  assert.equal(await way('0xef010069007702764179f14f51cdce752f4f775d74e139', slotFarm), 'auto', 'a V2 pair reads the key\'s own permit');
  assert.equal(await L.lpWay({ rpc: async () => { throw new Error('http 503'); } }, slot4, ME), 'auto', 'unreadable: as before');
});
await check('before each signature the reader is told the exact amount, in plain words: permit, Permit2, allowance, nothing to sign', () => {
  assert.equal(L.askText('permit', '0.12', 'SPX/ETH liquidity tokens'), 'Sign a permit for exactly 0.12 SPX/ETH liquidity tokens: the deposit zap may take that much from your wallet, once. Signing sends nothing and costs no gas.');
  assert.match(L.askText('permit2', '0.12', 'SPX/ETH liquidity tokens'), /^Sign a Permit2 transfer of exactly 0\.12 SPX\/ETH liquidity tokens to the deposit zap, once\./);
  assert.match(L.askText('allowance', '0.12', 'SPX/ETH liquidity tokens'), /^Approve exactly 0\.12 SPX\/ETH liquidity tokens for the deposit zap in your wallet\. It takes no more than that\. The approval is a transaction and costs gas\.$/);
  assert.match(L.askText('approve-permit2', '5', 'SPX'), /^Approve exactly 5 SPX for Permit2 in your wallet, then sign one transfer of that amount\./);
  assert.match(L.askText('held', '0.12', 'SPX/ETH liquidity tokens'), /already take 0\.12 SPX\/ETH liquidity tokens .* nothing to sign/);
  for (const v of ['permit', 'permit2', 'allowance', 'approve-permit2', 'held']) assert.ok(!/unlimited|infinite|all of your|any amount/i.test(L.askText(v, '1', 'X')), v + ': never asks for more than the amount');
});

// ---- the stage of a deposit or an exit, from real state ---------------------------------------------------------------------------------------
await check('the stage model: each real state is one stage, in order, and the wait promises a range only for proving', () => {
  const dep1 = { id: 'r1', kind: 'join', tx: '0x' + 'ab'.repeat(32) }, exit = { id: 'r2', kind: 'exit' };
  const at = (item, read, last) => L.waitStage(item, read, last);
  // a deposit: its own transaction first
  assert.equal(at(dep1, { receipt: null, chainHeight: 0, tx: null }).stage, 'sent');
  assert.equal(at(dep1, { receipt: { status: 'queued', expectedHeight: 1 }, chainHeight: 0, tx: null }).stage, 'sent', 'the node has the spend, Ethereum has not yet mined the deposit');
  assert.equal(at(dep1, { receipt: { status: 'queued', expectedHeight: 1 }, chainHeight: 0, tx: 'mined' }).stage, 'proving', 'the node lists it and Ethereum has the deposit: its block is being proved');
  assert.equal(at(dep1, { receipt: { status: 'building', expectedHeight: 1 }, chainHeight: 0, tx: 'mined' }).stage, 'proving');
  assert.equal(at(dep1, { receipt: { status: 'building', expectedHeight: 1 }, chainHeight: 1, tx: 'mined' }).stage, 'landing', 'Ethereum is at the expected height but the node still says building');
  assert.equal(at(dep1, { receipt: { status: 'landed', height: 1 }, chainHeight: 0, tx: 'mined' }).stage, 'landing', 'the node says landed before this reader\'s Ethereum read does');
  assert.deepEqual(at(dep1, { receipt: { status: 'landed', height: 1 }, chainHeight: 1, tx: 'mined' }), { stage: 'done', height: 1 });
  assert.equal(at(dep1, { receipt: { status: 'landed', height: 4 }, chainHeight: 9, tx: 'mined' }).stage, 'done');
  // an exit has no transaction of its own: the spend goes to the node
  assert.equal(at(exit, { receipt: { status: 'queued', expectedHeight: 3 }, chainHeight: 2 }).stage, 'proving');
  assert.equal(at(exit, { receipt: null, chainHeight: 2 }).stage, 'waiting');
  assert.equal(at(exit, { receipt: { status: 'building', expectedHeight: 3 }, chainHeight: 2 }).stage, 'proving');
  assert.equal(at(exit, { receipt: { status: 'landed', height: 3 }, chainHeight: 3 }).stage, 'done');
  // endings that are not "done"
  assert.deepEqual(at(dep1, { receipt: { status: 'refused', error: 'queue is full' }, chainHeight: 0, tx: 'mined' }), { stage: 'refused', error: 'queue is full' });
  assert.equal(at(dep1, { receipt: null, chainHeight: 0, tx: 'reverted' }).stage, 'reverted');
  // a node that does not answer: the last stage stays, marked stale; it never moves a deposit forward on no information
  assert.deepEqual(at(dep1, { receipt: null, chainHeight: null, tx: 'mined', down: true }, 'proving'), { stage: 'proving', stale: true });
  assert.deepEqual(at(dep1, { receipt: null, down: true }, null), { stage: 'sent', stale: true });
  assert.deepEqual(at(exit, { receipt: null, down: true }, null), { stage: 'waiting', stale: true });
  assert.equal(at(dep1, { receipt: null, down: true }, 'done').stage, 'sent', 'an ended stage is not carried over a gap');
  // the last known chain height may be missing: a landed receipt is then "landing", never "done"
  assert.equal(at(exit, { receipt: { status: 'landed', height: 3 }, chainHeight: null }).stage, 'landing');
  assert.deepEqual(L.STAGES, ['sent', 'waiting', 'proving', 'landing', 'done']);
});
await check('a stage item is stepped without being changed, kept 10 minutes after it ended, then forgotten; every stage has words, and a time only for proving', () => {
  const item = { id: 'r1', kind: 'exit', at: 1000 }, frozen = Object.freeze({ ...item });
  const a = L.stepWait(frozen, { receipt: { status: 'building', expectedHeight: 2 }, chainHeight: 1 }, 5000);
  assert.equal(a.stage, 'proving'); assert.equal(a.endedAt, undefined); assert.equal(frozen.stage, undefined);
  const b = L.stepWait(a, { receipt: { status: 'landed', height: 2 }, chainHeight: 2 }, 6000);
  assert.equal(b.stage, 'done'); assert.equal(b.endedAt, 6000);
  assert.equal(L.stepWait(b, { receipt: { status: 'landed', height: 2 }, chainHeight: 2 }, 9000).endedAt, 6000, 'the end is stamped once');
  const stale = L.stepWait(a, { receipt: null, down: true }, 7000); assert.deepEqual([stale.stage, stale.stale], ['proving', true]);
  assert.equal(L.liveWaits([a, b], 6000 + 599_999).length, 2); assert.equal(L.liveWaits([a, b], 6000 + 600_000).length, 1);
  for (const st of ['sent', 'waiting', 'proving', 'landing', 'done', 'reverted', 'refused']) {
    for (const kind of ['join', 'move', 'exit']) {
      const t = L.waitText(st, { kind, error: 'queue is full' });
      assert.ok(/^[A-Z].*[.]$/.test(t) && !/0x|http|{|}|undefined/.test(t), `${st}/${kind}: ${t}`);
      assert.ok(/5 to 20 minutes/.test(t) === (st === 'proving'), `${st}: a range is said for proving only`);
      assert.ok(!/minute|hour|second/i.test(t.replace('5 to 20 minutes', '')), `${st}: no other time is promised`);
    }
  }
  assert.match(L.waitText('done', { kind: 'exit' }), /Settle it below/); assert.match(L.waitText('done', { kind: 'join' }), /in the pool/);
  assert.match(L.waitText('refused', { kind: 'join', error: 'queue is full' }), /queue is full.*after 7 days/);
  assert.ok(!/0x/.test(L.waitText('refused', { error: 'bad 0xdeadbeefcafebabe thing' })) && !/\{|http/.test(L.waitText('refused', { error: '{"a":1}' })), 'a raw reason is never shown');
  assert.match(L.waitText('proving', { stale: true }), /did not answer just now, so this is where it was last seen/);
  assert.equal(L.waitText('waiting', { kind: 'exit', missing: true }), 'The leader does not list it just now. Your private balance is unchanged until a block takes it in.');
  assert.equal(L.waitText('waiting', { kind: 'join', missing: true }), 'The leader does not list it just now. If no block takes your deposit in, it goes back to your wallet: at once if the pool’s price has moved past it, otherwise from 7 days on.');
  assert.deepEqual(L.stepWait({ id: 'r', kind: 'exit' }, { receipt: { status: 'missing' }, chainHeight: 0 }, 1), { id: 'r', kind: 'exit', stage: 'waiting', stale: false, height: null, error: '', missing: true });
  assert.ok(!/did not answer/.test(L.waitText('done', { stale: true })), 'a finished stage is not marked stale');
});

await check('a private send is followed like an exit: its own words, and never a deposit that can be sent back', () => {
  const store = (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; })();
  L.addWait('pubS', { id: 'ab'.repeat(32), kind: 'send', units: 5n }, store);
  assert.deepEqual(L.readWaits('pubS', store).map((x) => [x.kind, x.units]), [['send', '5']]);
  assert.equal(L.waitText('done', { kind: 'send' }), 'Landed on Ethereum. It has reached that address inside the pool.');
  assert.equal(L.waitText('waiting', { kind: 'send', missing: true }), 'The leader does not list it just now. Your private balance is unchanged until a block takes it in.');
  assert.match(L.waitText('refused', { kind: 'send', error: 'queue is full' }), /queue is full\. Your balance is unchanged\./);
  for (const st of ['sent', 'waiting', 'proving', 'landing', 'done', 'refused']) assert.ok(!/7 days/.test(L.waitText(st, { kind: 'send' })), `no deposit refund talk for a send at ${st}`);
});
await check('what is in flight is kept per sign-in: once per receipt, only real ids and kinds, patched in place, and the pool line says what Ethereum and the node say', () => {
  const store = (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; })();
  const id = 'ab'.repeat(32), tx = '0x' + 'cd'.repeat(32);
  L.addWait('pubA', { id, kind: 'join', tx, units: 12n }, store);
  L.addWait('pubA', { id: '0x' + id, kind: 'join' }, store);   // the same spend with a 0x: still once
  L.addWait('pubA', { id: 'ee'.repeat(32), kind: 'exit', box: '0x' + '9'.repeat(40) }, store);
  assert.equal(L.readWaits('pubA', store).length, 2); assert.deepEqual(L.readWaits('pubB', store), [], 'another sign-in sees none');
  const [a, b] = L.readWaits('pubA', store);
  assert.deepEqual([a.id, a.kind, a.tx, a.units, a.v], [id, 'join', tx, '12', 1]); assert.deepEqual([b.kind, b.tx, b.box], ['exit', null, '0x' + '9'.repeat(40)]);
  L.addWait('pubA', { id: 'ee'.repeat(32), kind: 'exit', tx }, store);
  assert.equal(L.readWaits('pubA', store)[1].tx, tx, 'a transaction the record did not have is added to it');
  L.addWait('pubA', { id: 'ab'.repeat(32), kind: 'join', tx: '0x' + '11'.repeat(32) }, store);
  assert.equal(L.readWaits('pubA', store)[0].tx, tx, 'one it had is kept');
  for (const bad of [{ id: '', kind: 'join' }, { id: 'zz', kind: 'join' }, { id: 'ab', kind: 'join' }, { id: 'cd'.repeat(32), kind: 'rob' }, { id: null, kind: 'exit' }]) L.addWait('pubA', bad, store);
  assert.equal(L.readWaits('pubA', store).length, 2, 'no bad id or kind is kept'); L.addWait(null, { id, kind: 'join' }, store); assert.equal(L.readWaits(null, store).length, 0);
  L.patchWait('pubA', id, { stage: 'proving', stale: true }, store);
  assert.deepEqual(L.readWaits('pubA', store).map((x) => x.stage), ['proving', undefined]);
  store.setItem('tacit-tide-wait-v1:pubB', '{not json'); assert.deepEqual(L.readWaits('pubB', store), [], 'a damaged record is no record');
  store.setItem('tacit-tide-wait-v1:pubC', JSON.stringify([{ v: 2, id, kind: 'join' }, { v: 1, id: 'x', kind: 'join' }, null])); assert.deepEqual(L.readWaits('pubC', store), []);
  assert.equal(L.stateText({ height: 0, deposits: 1 }), '// BLOCK 0 :: NOTHING LANDED YET :: 1 DEPOSIT WAITING FOR A BLOCK');
  assert.equal(L.stateText({ height: 0, deposits: 0 }), '// BLOCK 0 :: NOTHING LANDED YET'); assert.equal(L.stateText({ height: 0, deposits: null }), '// BLOCK 0 :: NOTHING LANDED YET');
  assert.equal(L.stateText({ height: 12, deposits: 3 }), '// BLOCK 12 :: LANDED :: 3 DEPOSITS WAITING FOR A BLOCK');
  for (const bad of [{}, { height: null }, { height: -1 }, { height: 1.5 }, { height: 'x' }]) assert.equal(L.stateText(bad), '', JSON.stringify(bad));
});

await check('a leave: a reference block, the payout kept to its residue, the exit\'s own quote at that block, 30 bps under it, the key\'s salt, the reader settling, LP open to anyone', async () => {
  const c = fakeChain({ quoteOut: 10n ** 18n, ts: 1_800_000_000n });
  const plan = await L.planLeave({ c, dep, slot, units: 1_000_000n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, k: 3, keccak: keccak_256, sel });
  assert.equal(plan.ref, REF); assert.equal(c.timeAsk, REF, 'the deadline counts from the reference block\'s own time');
  // 999 999 is 1307 past residue 5 (mod 4093): 1302 fewer shares pay 998 697, which has it
  assert.equal(L.REF_MOD, 4093n); assert.equal(L.refResidue(REF), 5n);
  assert.equal(plan.paid, 998_697n); assert.equal(plan.paid % L.REF_MOD, 5n); assert.equal(plan.shares, 998_698n);
  assert.deepEqual(plan.held, { shares: 1302n, units: 1302n }, 'what is held back is said'); assert.ok(plan.held.units < L.REF_MOD);
  assert.deepEqual(c.lastOutAsk, [998_697n * L.UNIT, 1n], 'asked what the kept payout pays in ETH'); assert.equal(c.lastOutTag, REF, 'at the reference block');
  assert.equal(L.refOf(plan.paid, REF + 7n), REF, 'the payout and the block it lands in name the reference block again');
  assert.equal(plan.minOut, 997_000_000_000_000_000n); assert.equal(plan.terms.minOut, plan.minOut);
  assert.equal(plan.terms.settler, ME); assert.equal(plan.terms.recipient, ME); assert.equal(plan.terms.tip, 0n); assert.equal(plan.terms.deadline, 1_800_000_000n + 7200n);
  assert.equal(plan.terms.kind, L.KIND.eth); assert.equal(plan.bps, 30n); assert.equal(plan.k, 3); assert.equal(plan.terms.salt, saltOf(3));
  assert.equal(plan.box, L.boxOfLocal(plan.terms, { exitBoxes: slot.exitBoxes, codeHash: '0x' + '11'.repeat(32), keccak: keccak_256 }));
  const rec = L.exitRecord(slot, plan); assert.equal(rec.k, 3); assert.equal(rec.ref, String(REF)); assert.ok(L.fromKey(rec));
  assert.ok(!L.fromKey({ ...rec, k: undefined }), 'a record with a random salt is only in this browser');
  const lp = await L.planLeave({ c, dep, slot, units: 100_000n, kind: 'lp', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel });
  assert.equal(lp.terms.settler, '0x' + '0'.repeat(40), 'an LP payout swaps nothing: anyone may settle it'); assert.ok(lp.minOut > 0n && lp.minOut < 10n ** 18n);
  const tac = await L.planLeave({ c, dep, slot: slots[4], units: 100_000n, kind: 'token', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel });
  assert.equal(tac.minOut, 999_000_000_000_000_000n, 'the thin pool keeps 10 bps');
});
// a Published log as TidePool emits it: abi.encode(bytes publicValues, Lists), with only the exits list (member 5: asset, paid, to) filled
const publishedLog = (height, landedAt, exits) => {
  const body = exits.map((e) => word(e.asset) + word(e.paid) + word(BigInt(e.to))).join('');
  const tails = [0, 1, 2, 3, 4].map(() => word(0)).concat([word(BigInt(body.length / 2)) + body], [6, 7, 8].map(() => word(0)));
  let at = 9 * 32; const heads = tails.map((t) => { const h = word(at); at += t.length / 2; return h; });
  return { topics: [L.PUBLISHED_TOPIC, '0x' + word(height)], blockNumber: '0x' + BigInt(landedAt).toString(16), data: '0x' + word(0x40) + word(0x60) + word(0) + heads.join('') + tails.join('') };
};
await check('a leave through a relay: it is named the settler with a share of the exit as its tip, and the least is on what is left; too small a share falls back', async () => {
  const c = fakeChain({ quoteOut: 10n ** 18n, ts: 1_800_000_000n }), RELAY = L.EXIT_RELAYS[0];
  const base = { c, dep, slot, units: 1_000_000n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel };
  const amount = 998_697n * L.UNIT, need = amount / 1_000n;   // a tenth of a percent
  const plan = await L.planLeave({ ...base, relay: { address: RELAY, need } });
  assert.ok(plan.relayed && !plan.small); assert.equal(plan.terms.settler, RELAY);
  assert.equal(plan.tip, L.tipOf(998_697n, 1_000n)); assert.ok(plan.tip >= need); assert.equal(plan.terms.tip, plan.tip);
  assert.equal(plan.minOut, L.leastAfterTip(L.underQuote(10n ** 18n, 30n), amount, plan.tip)); assert.ok(plan.minOut < 997_000_000_000_000_000n);
  assert.equal(plan.box, L.boxOfLocal(plan.terms, { exitBoxes: slot.exitBoxes, codeHash: '0x' + '11'.repeat(32), keccak: keccak_256 }));
  assert.equal((await L.planLeave({ ...base, kind: 'lp', relay: { address: RELAY, need } })).terms.settler, RELAY, 'an LP exit names it too: it is sent for the reader');
  const small = await L.planLeave({ ...base, relay: { address: RELAY, need: amount / 5n } });
  assert.ok(!small.relayed && small.small); assert.equal(small.terms.settler, ME); assert.equal(small.terms.tip, 0n); assert.equal(small.minOut, 997_000_000_000_000_000n);
  const unknown = await L.planLeave({ ...base, relay: { address: '0x' + '6b'.repeat(20), need } });
  assert.ok(!unknown.relayed && !unknown.small); assert.equal(unknown.terms.settler, ME, 'a relay the page does not list is not named: a recovery would not find the exit');
  assert.equal(L.tipOf(5n, 10n), L.UNIT, 'never under one value unit'); assert.equal(L.tipOf(5n, 0n), 0n); assert.equal(L.tipPpmFor(1_000n, 101n * L.UNIT), null);
  // found again from the key alone, with its tip and settler
  const lpPlan = await L.planLeave({ ...base, kind: 'lp', units: 3_000_000n, k: 1, relay: { address: RELAY, need } });
  const log = publishedLog(7, REF + 13n, [{ asset: 1, paid: plan.paid, to: plan.box }, { asset: 1, paid: lpPlan.paid, to: lpPlan.box }]);
  const r = await L.recoverExits({ c: fakeChain({ credit: () => 5n, quoteOut: 10n ** 18n, ts: 1_800_000_000n }), dep, slots, saltOf, heights: [7], accounts: [ME], getLogs: async () => [log], keccak: keccak_256, sel });
  assert.deepEqual(r.found.map((x) => x.box).sort(), [plan.box, lpPlan.box].sort());
  assert.deepEqual(L.exitTerms(r.found.find((x) => x.box === plan.box)), plan.terms); assert.deepEqual(L.exitTerms(r.found.find((x) => x.box === lpPlan.box)), lpPlan.terms);
});

await check('reference blocks: a payout names the latest reference block at or before its landing with its residue, for every residue and landing in a window', () => {
  for (const ref of [0n, 8n, 8n * (L.REF_MOD - 1n), 8n * L.REF_MOD, 8n * 123_457n, 8n * 3_000_017n]) {
    const r = L.refResidue(ref);
    for (const paid of [r, r + L.REF_MOD, r + 77n * L.REF_MOD]) for (const late of [0n, 1n, 7n, 8n, 8n * (L.REF_MOD - 1n) + 7n]) assert.equal(L.refOf(paid, ref + late), ref, `ref ${ref} paid ${paid} +${late}`);
  }
  assert.deepEqual(L.bpsTried({ ...slot, bpsPast: [50, 30] }), [30n, 50n], 'the bounds an exit may have been planned with: today\'s first, a past one too, none twice');
});
await check('a leave refuses a dead-end recipient or settler, a box the node names differently, nothing to take, and an exit that pays nothing', async () => {
  const base = { dep, slot, units: 10n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel };
  for (const bad of [slot.zap, slot.pair, slot.token, slot.wrapper, slot.exitBoxes, dep.weth, dep.chain, '0x' + '0'.repeat(40)]) {
    await assert.rejects(L.planLeave({ ...base, c: fakeChain(), recipient: bad }), /lost/, 'recipient ' + bad);
    await assert.rejects(L.planLeave({ ...base, c: fakeChain(), settler: bad }), /lost/, 'settler ' + bad);
  }
  await assert.rejects(L.planLeave({ ...base, c: fakeChain({ boxLie: true }) }), /another box address/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain(), units: 0n }), /nothing to take/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain(), units: 5n }), /too small for your key to find again/, 'no payout under 5 units has residue 5');
  await assert.rejects(L.planLeave({ ...base, c: fakeChain(), trim: undefined }), /cannot make an exit your key can find again/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain({ quoteOut: 0n }) }), /pay nothing/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain(), kind: 'gold' }), /what to be paid in/);
  await assert.rejects(L.planLeave({ ...base, c: fakeChain(), slot: slots[3] }), /not set up/);
});
await check('an exit is recorded before it is sent, kept once sent, and forgotten when nothing was sent', async () => {
  const store = (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; })();
  const plan = await L.planLeave({ c: fakeChain(), dep, slot, units: 10n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel });
  const seen = [];
  const wallet = { send: async (id, units, to) => { seen.push([id, units, to, L.readExits('pub', store).length]); return {}; } };
  await L.leave({ wallet, slot, plan, pub: 'pub', storage: store });
  assert.deepEqual(seen[0], [1, 10n, plan.box, 1], 'the record was there when the spend went out, and the exit went to the box');
  const [rec] = L.readExits('pub', store); assert.equal(rec.state, 'sent'); assert.equal(rec.terms.minOut, String(plan.minOut));
  assert.deepEqual(L.exitTerms(rec), plan.terms, 'the terms round-trip, so the box can always be found again');
  const refuse = { send: async () => { throw Object.assign(new Error('Cancelled. Nothing was sent.'), { said: true }); } };
  await assert.rejects(L.leave({ wallet: refuse, slot, plan: { ...plan, box: '0x' + '9'.repeat(40) }, pub: 'pub', storage: store }), /Cancelled/);
  assert.deepEqual(L.readExits('pub', store).map((x) => x.box), [plan.box], 'a refused exit leaves no record');
  // the wallet refuses before any proof (an earlier spend still landing, in its own words, which do not say "Nothing was sent"): no record either
  const locked = { send: async () => { throw new Error('An earlier spend is still landing. It is locked in this wallet until the block arrives.'); } };
  await assert.rejects(L.leave({ wallet: locked, slot, plan: { ...plan, box: '0x' + '8'.repeat(40) }, pub: 'pub', storage: store }), /still landing/);
  assert.deepEqual(L.readExits('pub', store).map((x) => x.box), [plan.box], 'a wallet locked before any proof leaves no record');
  // once a proof is made the wallet keeps its bytes (a leader may still take it, or it may be forced): the box stays findable whatever is thrown after
  const afterProof = { send: async (id, units, to, o) => { o.onStage?.('proof', { attempt: 1 }); throw Object.assign(new Error('The leader did not take the spend.'), { said: true }); } };
  const box7 = '0x' + '7'.repeat(40);
  await assert.rejects(L.leave({ wallet: afterProof, slot, plan: { ...plan, box: box7 }, pub: 'pub', storage: store }), /did not take/);
  assert.deepEqual(L.readExits('pub', store).map((x) => x.box), [plan.box, box7], 'a proved exit keeps its record');
});
await check('exits are found again from the key and Ethereum alone: the salt index, the reference block in the payout, the bound, who was paid; others\' exits are not taken', async () => {
  const OTHER = '0x' + '6b'.repeat(20), STRANGER = '0x' + '7c'.repeat(20);
  const paidOut = new Set(); const credit = (box) => (paidOut.has(box) ? 0n : 5n);
  const c = fakeChain({ credit }), landed = REF + 13n;
  const mine = await L.planLeave({ c, dep, slot, units: 1_000_000n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, k: 2, keccak: keccak_256, sel });
  const typed = await L.planLeave({ c, dep, slot, units: 2_000_000n, kind: 'token', recipient: OTHER, settler: ME, trim, saltOf, k: 3, keccak: keccak_256, sel });
  const asLp = await L.planLeave({ c, dep, slot: slots[2], units: 3_000_000n, kind: 'lp', recipient: ME, settler: ME, trim, saltOf, k: 4, keccak: keccak_256, sel });
  const logs = [publishedLog(5, landed, [{ asset: 1, paid: mine.paid, to: mine.box }, { asset: 1, paid: 777n, to: STRANGER }]), publishedLog(6, landed + 2n, [{ asset: 1, paid: typed.paid, to: typed.box }, { asset: 2, paid: asLp.paid, to: asLp.box }]), publishedLog(9, landed, [{ asset: 1, paid: 4n, to: OTHER }])];
  const asked = [];
  const getLogs = async (f) => { asked.push(f); const want = f.topics[1].map((x) => Number(BigInt(x))); return logs.filter((l) => want.includes(Number(BigInt(l.topics[1])))); };
  const base = { c, dep, slots, saltOf, heights: [6, 5, 5], getLogs, keccak: keccak_256, sel };
  const r = await L.recoverExits({ ...base, accounts: [ME] });
  assert.equal(asked[0].address, dep.chain); assert.equal(asked[0].topics[0], L.PUBLISHED_TOPIC); assert.deepEqual(asked[0].topics[1].map((x) => Number(BigInt(x))), [5, 6], 'only the blocks the key spent in');
  assert.deepEqual(r.found.map((x) => [x.box, x.k]).sort(), [[mine.box, 2], [asLp.box, 4]].sort(), 'the exits to the connected account are found, with their salt index');
  const got = r.found.find((x) => x.box === mine.box);
  assert.deepEqual(L.exitTerms(got), mine.terms, 'the whole terms come back: a settle can be sent from them'); assert.equal(got.ref, String(REF)); assert.ok(L.fromKey(got) && got.recovered);
  assert.deepEqual(r.unmatched.map((x) => x.box).sort(), [typed.box, STRANGER].sort(), 'an exit paid to a typed address waits for that address; a stranger\'s exit is never taken as ours');
  const r2 = await L.recoverExits({ ...base, accounts: [ME, OTHER] });
  assert.deepEqual(r2.found.map((x) => x.box).sort(), [mine.box, typed.box, asLp.box].sort(), 'typing the address it paid finds it');
  assert.deepEqual(L.exitTerms(r2.found.find((x) => x.box === typed.box)), typed.terms);
  assert.deepEqual((await L.recoverExits({ ...base, accounts: [ME, OTHER], known: [mine.box, { box: typed.box, k: 3 }] })).found.map((x) => x.box), [asLp.box], 'what this browser keeps is not found twice');
  // another key, or another deployment's boxes, finds nothing
  const otherKey = (k) => '0x' + (BigInt(k) + 9000n).toString(16).padStart(64, '0');
  assert.equal((await L.recoverExits({ ...base, accounts: [ME, OTHER], saltOf: otherKey })).found.length, 0, 'another key\'s salts match none');
  const moved = { ...slots, 1: { ...slot, exitBoxes: '0x' + '3d'.repeat(20) } };
  assert.ok(!(await L.recoverExits({ ...base, slots: moved, accounts: [ME] })).found.some((x) => x.slot === 1), 'another deployment\'s exit boxes match none');
  // a box already settled is counted, not listed
  paidOut.add(mine.box);
  const r3 = await L.recoverExits({ ...base, accounts: [ME] }); assert.equal(r3.paid, 1); assert.ok(!r3.found.some((x) => x.box === mine.box)); paidOut.clear();
  // the bound the exit was planned under: a slot whose bound changed still finds an exit made under the old one, when the page lists it
  const was50 = await L.planLeave({ c, dep, slot: { ...slot, bps: 50n }, units: 5_000_000n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, k: 5, keccak: keccak_256, sel });
  logs.push(publishedLog(11, landed, [{ asset: 1, paid: was50.paid, to: was50.box }]));
  assert.equal((await L.recoverExits({ ...base, heights: [11], accounts: [ME] })).found.length, 0, 'unlisted, an old bound is not guessed');
  assert.deepEqual((await L.recoverExits({ ...base, slots: { ...slots, 1: { ...slot, bpsPast: [50] } }, heights: [11], accounts: [ME] })).found.map((x) => x.box), [was50.box]);
  // a salt index past the search: found once a kept record widens it
  const far = await L.planLeave({ c, dep, slot, units: 6_000_000n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, k: 40, keccak: keccak_256, sel });
  logs.push(publishedLog(12, landed, [{ asset: 1, paid: far.paid, to: far.box }]));
  assert.equal((await L.recoverExits({ ...base, heights: [12], accounts: [ME] })).found.length, 0);
  assert.deepEqual((await L.recoverExits({ ...base, heights: [12], accounts: [ME], known: [{ box: '0x' + '44'.repeat(20), k: 30 }] })).found.map((x) => x.k), [40]);
  // a node that cannot read the price at the reference block is said, never taken as "not yours"
  const blind = await L.recoverExits({ ...base, c: fakeChain({ credit, quoteErr: 'missing trie node' }), accounts: [ME] });
  assert.equal(blind.found.length, 0); assert.ok(blind.unread.length >= 3 && /missing trie node/.test(blind.unread[0].error), JSON.stringify(blind.unread[0])); assert.equal(blind.unread[0].ref, String(REF));
  await assert.rejects(L.recoverExits({ ...base, accounts: [] }), /Connect the Ethereum account/);
});
await check('nextSaltIndex: past every index this browser used, 0 on a fresh one', () => {
  const store = (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; })();
  assert.equal(L.nextSaltIndex('pubK', store), 0);
  const ok = '0x' + '9'.repeat(40), t = { kind: 1, recipient: ok, minOut: '5', deadline: '9', salt: '0x' + '1'.repeat(64), tip: '0', settler: ok };
  L.writeExits('pubK', [{ v: 1, slot: 1, box: ok, terms: t, units: '5', paid: '4', quote: '1', at: 1, state: 'sent', k: 4 }, { v: 1, slot: 1, box: '0x' + '8'.repeat(40), terms: t, units: '5', paid: '4', quote: '1', at: 1, state: 'sent' }], store);
  assert.equal(L.nextSaltIndex('pubK', store), 5, 'a random-salt record does not count');
});
await check('a stale or damaged exit record never reaches the panel: only a record whose terms still read is kept', () => {
  const store = (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; })();
  const ok = '0x' + '9'.repeat(40), good = { v: 1, slot: 1, box: ok, terms: { kind: 1, recipient: ok, minOut: '5', deadline: '9', salt: '0x' + '1'.repeat(64), tip: '0', settler: ok }, units: '5', paid: '4', quote: '1', at: 1, state: 'sent' };
  store.setItem('tacit-tide-exits-v1:pubD', JSON.stringify([good, { ...good, terms: { kind: 1 } }, { ...good, terms: { ...good.terms, minOut: 'lots' } }, { ...good, terms: { ...good.terms, salt: 'nope' } }, { ...good, slot: 'x' }, { ...good, paid: '4.5' }, { ...good, box: 'not an address' }, { ...good, terms: [] }, null, 42, 'junk']));
  const got = L.readExits('pubD', store);
  assert.equal(got.length, 1, 'one record is whole'); assert.deepEqual(L.exitTerms(got[0]).minOut, 5n);
  for (const rec of got) assert.doesNotThrow(() => { L.exitTerms(rec); BigInt(rec.paid); });
});
await check('a settle Ethereum refuses says why from what waits for the box: nothing yet, a never-confirmed exit, or a price past its limit', async () => {
  const now = Math.floor(Date.now() / 1000);
  const plan = await L.planLeave({ c: fakeChain(), dep, slot, units: 10n, kind: 'token', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel });
  const rec = { ...L.exitRecord(slot, plan), state: 'sent' };
  // Ethereum refuses the settle; the box holds `held`, the chain owes it `owed`, and the zap quotes `quote` for what is there
  const box = ({ held = 0n, owed = 0n, quote = 0n } = {}) => {
    const asked = [];
    return { asked, rpc: async () => { throw new Error('execution reverted'); }, read: async (to, data) => {
      asked.push([to, data.slice(2, 10)]);
      const k = data.slice(2, 10);
      if (k === sel.balanceOf) { assert.equal(to, slot.wrapper); assert.equal(data.slice(34), lc(rec.box).slice(2)); return '0x' + word(held); }
      if (k === sel.owed) { assert.equal(to, dep.chain); return '0x' + word(owed); }
      if (k === sel.quoteOut) { assert.equal(to, slot.zap); assert.equal(BigInt('0x' + data.slice(10, 74)), held + owed); return '0x' + word(quote); }
      throw new Error('unexpected read ' + k);
    } };
  };
  assert.match((await L.canSettle({ c: box(), dep, slot, rec, from: ME, now, sel })).why, /not reached its box yet/);
  assert.match((await L.canSettle({ c: box(), dep, slot, rec: { ...rec, state: 'making' }, from: ME, now, sel })).why, /never confirmed as sent.*FORGET/);
  assert.match((await L.canSettle({ c: box(), dep, slot, rec, from: ME, now: now + 9000, sel })).why, /box is empty.*FORGET/);
  const priced = await L.canSettle({ c: box({ held: 9n * L.UNIT, quote: plan.minOut - 1n }), dep, slot, rec, from: ME, now, sel });
  assert.equal(priced.priced, true); assert.match(priced.why, /price has moved past this exit's limit.*pays as LP/);
  const owedOnly = box({ owed: 9n * L.UNIT, quote: plan.minOut - 1n });
  assert.equal((await L.canSettle({ c: owedOnly, dep, slot, rec, from: ME, now, sel })).priced, true, 'what the chain owes the box counts');
  assert.match((await L.canSettle({ c: box({ held: 9n * L.UNIT, quote: plan.minOut }), dep, slot, rec, from: ME, now, sel })).why, /would not run this settle just now/);
});
await check('settling asks Ethereum first, from the reader\'s account, and only the settler or recipient is let send a swapping payout early', async () => {
  const plan = await L.planLeave({ c: fakeChain(), dep, slot, units: 10n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel });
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
  const lpRec = L.exitRecord(slot, await L.planLeave({ c: fakeChain(), dep, slot, units: 10n, kind: 'lp', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel }));
  assert.equal(await L.settle({ c: ok, slot, rec: lpRec, host: host('0x' + '77'.repeat(20)), sel }), '0xhash', 'anyone may settle an LP payout');
});
await check('a wallet on another network is switched before anything is signed or sent, and a refusal is told in plain words', async () => {
  const wallet = (start, { switchTo = '0x1', fail = null, chainErr = false } = {}) => { const log = []; let id = start; return { log, request: async ({ method, params }) => {
    log.push(method);
    if (method === 'eth_chainId') { if (chainErr) throw new Error('boom'); return id; }
    if (method === 'wallet_switchEthereumChain') { if (fail) throw fail; id = switchTo; return null; }
    throw new Error('unexpected ' + method); } }; };
  const on = wallet('0x1'); await L.ensureMainnet(on); assert.deepEqual(on.log, ['eth_chainId'], 'already on mainnet: nothing asked');
  const other = wallet('0x5'); await L.ensureMainnet(other); assert.deepEqual(other.log, ['eth_chainId', 'wallet_switchEthereumChain', 'eth_chainId']);
  const asks = [[wallet('0x89', { fail: Object.assign(new Error('User rejected the request.'), { code: 4001 }) }), /^Cancelled\. Nothing was sent\.$/],
    [wallet('0x89', { fail: Object.assign(new Error('Unrecognized chain ID "0x1". Try adding the chain using wallet_addEthereumChain first.'), { code: 4902 }) }), /^Switch your wallet to Ethereum Mainnet, then try again\. Nothing was sent\.$/],
    [wallet('0x89', { fail: new Error('{"code":-32601,"message":"the method wallet_switchEthereumChain does not exist"}') }), /^Switch your wallet to Ethereum Mainnet/],
    [wallet('0x89', { switchTo: '0x89' }), /^Switch your wallet to Ethereum Mainnet/],
    [wallet('0x1', { chainErr: true }), /^Your wallet did not say which network it is on\. Nothing was sent\.$/]];
  for (const [w, want] of asks) { const e = await L.ensureMainnet(w).catch((x) => x); assert.ok(e?.said && want.test(e.message), `${w.log}: ${e?.message}`); assert.ok(!w.log.includes('eth_sendTransaction')); }
  // settle goes through it: a wrong-chain wallet sends nothing
  const plan = await L.planLeave({ c: fakeChain(), dep, slot, units: 10n, kind: 'eth', recipient: ME, settler: ME, trim, saltOf, keccak: keccak_256, sel });
  const bad = wallet('0x5', { fail: Object.assign(new Error('nope'), { code: 4902 }) });
  const e = await L.settle({ c: fakeChain(), slot, rec: L.exitRecord(slot, plan), host: { address: () => ME, provider: () => bad }, sel }).catch((x) => x);
  assert.match(e.message, /^Switch your wallet to Ethereum Mainnet/); assert.ok(!bad.log.includes('eth_sendTransaction'));
  // the Tide wallet's own sends and signatures use the same check
  const t = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8');
  assert.equal((t.match(/await ensureMainnet\(p\)/g) || []).length, 2, 'sendTx and signTypedData both switch the wallet first');
  assert.ok(!/wallet_switchEthereumChain/.test(t), 'no unchecked switch is left in tide.js');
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
  assert.deepEqual(c.calls.map((x) => x[0]), ['read', 'read']);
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

await check('yield is read from Ethereum: the pair\'s value per LP token over a week (a day, then two hours, when the node cannot answer that far back), worked a second way here', async () => {
  const isq = (n) => { let x = BigInt(Math.floor(Math.sqrt(Number(n)))); while (x * x > n) x--; while ((x + 1n) * (x + 1n) <= n) x++; return x; };
  // an independent value: floor(sqrt(r0*r1) * 1e18 / supply) with exact integers
  assert.equal(L.lpValue(4n * 10n ** 18n, 10n ** 18n, 2n * 10n ** 18n), 10n ** 18n, 'sqrt(4e36) = 2e18, over a supply of 2e18, is 1');
  assert.equal(L.lpValue(0n, 5n, 7n), 0n); assert.equal(L.lpValue(5n, 5n, 0n), 0n);
  assert.equal(L.aprOf(10n ** 18n, 101n * 10n ** 16n, 7 * 86400), 0.01 * 365 / 7); assert.equal(L.aprOf(10n ** 18n, 10n ** 18n, 100), 0); assert.equal(L.aprOf(10n ** 18n, 9n * 10n ** 17n, 100), 0, 'never below zero');
  assert.equal(L.aprOf(0n, 5n, 100), null); assert.equal(L.aprOf(5n, 5n, 0), null);
  // a fake archive node: block n is at time n*12; the pair's reserves grow 1% in k per week of blocks
  const HEAD = 1_000_000, PAIR = slots[1].pair, calls = [];
  const kAt = (blk) => 10n ** 40n + BigInt(blk) * 10n ** 40n / 100n / 50400n;   // r0 * r1 at the block
  const asks = { old: 0 };
  const mk = ({ depth = Infinity } = {}) => ({
    rpc: async (m, p) => {
      calls.push([m, p[1]]);
      if (m === 'eth_blockNumber') return '0x' + HEAD.toString(16);
      if (m === 'eth_getBlockByNumber') { const n = p[0] === 'latest' ? HEAD : parseInt(p[0], 16); return { timestamp: '0x' + (n * 12).toString(16) }; }
      if (m === 'eth_call') {
        const n = p[1] === 'latest' ? HEAD : parseInt(p[1], 16);
        if (HEAD - n > depth) throw new Error('missing trie node');
        const data = p[0].data.slice(2, 10);
        if (data === sel.totalSupply) return '0x' + word(10n ** 20n);
        if (data === sel.getReserves) { const k = kAt(n); return '0x' + word(10n ** 20n) + word(k / 10n ** 20n) + word(0); }
        if (data === sel.pools) { const sh = n <= HEAD - 50400 ? 0n : 10n ** 9n; return '0x' + word(sh ? sh * (1_000_000n + BigInt(n - (HEAD - 50400))) / 1_000_000n : 0n) + word(sh); }
      }
      throw new Error('unexpected ' + m);
    },
    read: async (to, data) => { if (data.slice(2, 10) === sel.pools) return '0x' + word(6_000_000_000n) + word(5_000_000_000n); if (data.slice(2, 10) === sel.lpPerUnit) return '0x' + word(1_000_000n); if (data.slice(2, 10) === sel.getReserves) return '0x' + word(2000n * 10n ** 18n) + word(10n ** 15n) + word(0); if (data.slice(2, 10) === sel.totalSupply) return '0x' + word(3n * 10n ** 17n); throw new Error('unexpected read'); },
  });
  const got = await L.swapFeeApr({ c: mk(), slot: slots[1], sel });
  const want = Number(await (async () => { const a = L.lpValue(10n ** 20n, kAt(HEAD - 50400) / 10n ** 20n, 10n ** 20n), b = L.lpValue(10n ** 20n, kAt(HEAD) / 10n ** 20n, 10n ** 20n); return (b - a) * 10n ** 9n / a; })()) / 1e9 * 365 * 86400 / (50400 * 12);
  assert.ok(Math.abs(got.apr - want) < 1e-9, `${got.apr} vs ${want}`); assert.equal(got.days, 7);
  assert.ok(calls.some((x) => x[0] === 'eth_call' && x[1] === 'latest') && calls.some((x) => x[0] === 'eth_call' && /^0x/.test(x[1])), 'a reading now and one at a past block');
  // not an archive node: a day, then two hours
  const day = await L.swapFeeApr({ c: mk({ depth: 7200 }), slot: slots[1], sel }); assert.equal(day.days, 1);
  const two = await L.swapFeeApr({ c: mk({ depth: 600 }), slot: slots[1], sel }); assert.ok(Math.abs(two.days - 2 / 24) < 1e-9);
  assert.equal(await L.swapFeeApr({ c: mk({ depth: 10 }), slot: slots[1], sel }), null, 'no history at all: nothing is shown');
  assert.equal(await L.swapFeeApr({ c: mk(), slot: slots[4], sel }), null, 'a Precision pool this node cannot read (its band and reserves, not a pair\'s getReserves) gets no rate made up for it (tests/tac-tide-apr.test.mjs reads one)');
  calls.length = 0;
  assert.equal(await L.swapFeeApr({ c: mk(), slot: { ...slots[1], pair: undefined, pool: undefined, lp: undefined }, sel }), null, 'a slot with no pair has no swap fees');
  assert.equal(calls.length, 0, 'and nothing is asked for them');
  // the pool\'s own rule yield: only once the pool had shares at the start of the window
  // the pool had no shares a week ago, so the week is no window; a day back it had them: the rate is the growth of value per share over that day
  const rate = (n) => (10n ** 9n * (1_000_000n + BigInt(n - (HEAD - 50400))) / 1_000_000n) * 10n ** 18n / 10n ** 9n;
  const wantRule = Number((rate(HEAD) - rate(HEAD - 7200)) * 10n ** 9n / rate(HEAD - 7200)) / 1e9 * 365 * 86400 / (7200 * 12);
  const rule = await L.ruleApr({ c: mk(), dep, slot: slots[1], sel }); assert.equal(rule.days, 1); assert.ok(Math.abs(rule.apr - wantRule) < 1e-9, `${rule.apr} vs ${wantRule}`);
  assert.equal(await L.ruleApr({ c: mk({ depth: 600 }), dep, slot: slots[1], sel }), null, 'an endpoint that cannot look a day back gives no pool-rule rate');
  const emptyChain = mk(); const was = emptyChain.rpc; emptyChain.rpc = async (m, p) => (m === 'eth_call' && p[0].data.slice(2, 10) === sel.pools ? '0x' + word(0) + word(0) : was(m, p));
  assert.equal(await L.ruleApr({ c: emptyChain, dep, slot: slots[1], sel }), null, 'an empty pool has earned nothing to show');
  const total = await L.poolTotal({ c: mk(), dep, slot: slots[1], sel });
  assert.equal(total.units, 6_000_000_000n); assert.equal(total.lp, 6_000_000_000n * 1_000_000n);
  assert.equal(total.worth.eth, total.lp * 2000n * 10n ** 18n / (3n * 10n ** 17n)); assert.equal(total.worth.token, total.lp * 10n ** 15n / (3n * 10n ** 17n));
  // the time of each end of the window is asked of Multicall3 as of that block, 32 bytes, and then no whole block is read; it is the same rate
  const timed = mk(), rpc0 = timed.rpc; calls.length = 0;
  timed.rpc = async (m, p) => { if (m === 'eth_call' && /^0xca11bde0/i.test(p[0].to || '') && p[0].data === '0x0f28c97d') { calls.push(['time', p[1]]); return '0x' + word((p[1] === 'latest' ? HEAD : parseInt(p[1], 16)) * 12); } return rpc0(m, p); };
  const same = await L.swapFeeApr({ c: timed, slot: slots[1], sel }); assert.equal(same.apr, got.apr); assert.equal(same.days, 7);
  assert.equal(calls.filter((x) => x[0] === 'time').length, 2); assert.ok(!calls.some((x) => x[0] === 'eth_getBlockByNumber'), 'no whole block is read for its time');
  const empty = mk(); empty.read = async () => '0x' + word(0) + word(0);
  assert.deepEqual(await L.poolTotal({ c: empty, dep, slot: slots[1], sel }), { units: 0n, lp: 0n, worth: { token: 0n, eth: 0n } });
  void isq; void asks;
});
console.log(`${n} passed`);
