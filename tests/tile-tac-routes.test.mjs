// The landing tile takes a TAC holder where TAC goes, without a pick: a wallet with TAC and no ETH opens on TAC -> Tacit chain (the shield that needs no ETH), the Send tab prefers
// TAC held on the Tacit chain and keeps it, and a payment from wallet TAC with no ETH goes through the chain (a shield by one signature, then the payment). Found on the live tile as a
// TAC holder with no ETH: it opened on "Shield ETH, Balance 0", and its Send tab offered a deposit that needs a transaction (ETH) over the 11.67 TAC it held on the chain.
// The page's own functions are cut out of front/main.js and run against stubs.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };
const cut = (from, to) => { const a = src.indexOf(from), z = src.indexOf(to, a); if (a < 0 || z < a) throw new Error('not found: ' + from); return src.slice(a, z); };
const T = (n) => BigInt(Math.round(n * 1e18)), U = (n) => BigInt(Math.round(n * 1e8));

// ---------- hxMoveAuto ----------
{
  const code = cut('function hxMoveAuto() {', 'const xtLinked = ');
  const mk = (o = {}) => {
    const log = { presets: [], flips: 0 };
    const held = { ether: [0n, 18, 'ETH'], eth: [0n, 8, 'tETH'], wtac: [T(26), 18, 'TAC'], ...o.held };
    const env = { SWC: { card: { setFlow: () => { log.flips++; } }, touched: false, autoDone: false, flow: 'shield', ...o.swc }, HX: { flow: 'shield', flowAsked: false, ...o.hx }, S: { key: o.noKey ? null : {} }, P: { scan: o.noScan ? null : {} },
      hxHeldOf: (k) => held[k] ?? null, chainOn: () => o.chainOff ? false : true, hxWays: () => (o.noWay ? [] : ['chain', 'defi']), hxPreset: (...a) => { log.presets.push(a); }, hxHeadSync: () => {},
      hxSetTab: (k) => { log.tab = k; }, plSet: (k) => { env.HX.sfa = k; return true; }, paintHx: () => { log.paints = (log.paints || 0) + 1; } };
    const names = Object.keys(env), fn = new Function(...names, `${code}; return hxMoveAuto;`)(...names.map((n) => env[n]));
    return { fn, log, env };
  };
  let r = mk(); r.fn();
  ok(r.log.presets.length === 1 && r.log.presets[0][0] === 'shield:wtac:chain' && r.log.presets[0][2] === true && r.env.SWC.autoDone, 'a wallet with TAC and no ETH opens on TAC -> Tacit chain');
  r.fn(); ok(r.log.presets.length === 1, 'and only once');
  r = mk({ held: { ether: [T(0.1), 18, 'ETH'] } }); r.fn(); ok(r.log.presets.length === 0, 'a wallet with ETH keeps the ETH shield');
  r = mk({ held: { ether: null } }); r.fn(); ok(r.log.presets.length === 0, 'before the ETH balance is read it waits');
  r = mk({ held: { wtac: [0n, 18, 'TAC'] } }); r.fn(); ok(r.log.presets.length === 0, 'no TAC, nothing to open on');
  r = mk({ held: { eth: [U(0.01), 8, 'tETH'] } }); r.fn(); ok(r.log.presets.length === 0 && r.log.flips === 1, 'private ETH and no ETH still opens the withdraw, as before');
  r = mk({ swc: { touched: true } }); r.fn(); ok(r.log.presets.length === 0, 'a tile the person has touched is left alone');
  r = mk({ hx: { flowAsked: true } }); r.fn(); ok(r.log.presets.length === 0, 'so is one a link or a button already set');
  r = mk({ chainOff: true }); r.fn(); ok(r.log.presets.length === 0, 'and one where the Tacit chain is not open');
  r = mk({ noWay: true }); r.fn(); ok(r.log.presets.length === 0, 'or has no way from wallet TAC to it');
  r = mk({ noKey: true }); r.fn(); ok(r.log.presets.length === 0, 'and a visitor with no Tacit key yet');
  r = mk({ noScan: true }); r.fn(); ok(r.log.presets.length === 0, 'it waits for the private balances to be read before choosing');
  // Shield now opens on Starfish beta: the same reading picks there
  r = mk({ hx: { tab: 'starfish', sfa: 'eth' } }); r.fn(); ok(r.env.HX.sfa === 'tac' && r.log.presets.length === 0 && r.env.SWC.autoDone, 'on Starfish, wallet TAC and no ETH picks TAC in Starfish, not the Tacit chain');
  r = mk({ hx: { tab: 'starfish', sfa: 'eth' }, held: { eth: [U(0.01), 8, 'tETH'] } }); r.fn(); ok(r.log.tab === 'withdraw' && r.log.paints === 1 && r.env.HX.sfa === 'eth', 'on Starfish, private V1 ETH and no ETH still opens the withdraw');
  r = mk({ hx: { tab: 'starfish', sfa: 'eth', sfTouched: true } }); r.fn(); ok(r.env.HX.sfa === 'eth' && !r.log.paints, 'a Starfish panel the person has touched is left alone');
  r = mk({ hx: { tab: 'starfish', sfa: 'dai' } }); r.fn(); ok(r.env.HX.sfa === 'dai', 'and a coin already picked stays');
}

// ---------- hxSendAuto ----------
{
  const code = cut('const hxChainTacHeld = ', 'function hxSendChainAuto()');
  const mk = (o = {}) => {
    const env = { HX: { tab: 'send', sendPick: false, amt: '', ask: false, send: o.send ?? 'wtac' }, S: { key: { pubHex: 'k' } }, P: { scan: {} }, CH: { pub: 'k', bal: o.chain ?? 0n },
      spendable: (k) => o.spend?.[k] ?? 0n, chainOn: () => true, chainHeld: () => (o.chain ?? 0n), hxHeldOf: (k) => (o.held?.[k] != null ? [o.held[k], 8, ''] : null), hxSendSf: (k = env.HX.send) => /^sf/.test(k), hxSfBest: () => o.sf ?? null, hxWalletTac: () => o.wallet ?? 0n };
    const names = Object.keys(env), fn = new Function(...names, `${code}; return hxSendAuto;`)(...names.map((n) => env[n]));
    return { fn, env };
  };
  let r = mk({ chain: U(11.6) }); ok(r.fn() === true && r.env.HX.send === 'ctac', 'with TAC held on the Tacit chain the Send tab picks it over wallet TAC');
  r = mk({ chain: U(11.6), send: 'ctac', wallet: T(26) }); ok(r.fn() === false && r.env.HX.send === 'ctac', 'and keeps it: chosen for them, it is not flipped back to wallet TAC');
  r = mk({ chain: U(11.6), spend: { eth: U(0.01) } }); r.fn(); ok(r.env.HX.send === 'eth', 'private ETH in the pool still comes first');
  r = mk({ chain: 0n, wallet: T(26) }); r.fn(); ok(r.env.HX.send === 'wtac', 'with nothing on the chain it is wallet TAC, as before');
  r = mk({ chain: U(11.6) }); r.env.HX.sendPick = true; ok(r.fn() === false && r.env.HX.send === 'wtac', 'a source the person picked is not touched');
  // chain TAC is the default over pool TAC (a pool payment is a claim for the receiver, with a relay fee)
  r = mk({ chain: U(500), spend: { tac: U(10) }, send: 'eth' }); ok(r.fn() === true && r.env.HX.send === 'ctac', 'pool TAC and chain TAC both held: the chain is the default, whatever the sizes');
  r = mk({ chain: U(500), spend: { tac: U(10) }, send: 'tac' }); ok(r.fn() === true && r.env.HX.send === 'ctac', 'and an unpicked pool TAC source moves to it');
  r = mk({ chain: U(500), spend: { tac: U(10) }, send: 'tac' }); r.env.HX.sendPick = true; ok(r.fn() === false && r.env.HX.send === 'tac', 'a pool TAC source the person picked (or a link named) stays');
  r = mk({ chain: 0n, spend: { tac: U(10) }, send: 'eth' }); r.fn(); ok(r.env.HX.send === 'tac', 'with nothing on the chain, pool TAC is still the default');
  r = mk({ chain: U(500), spend: { eth: U(0.01), tac: U(10) }, send: 'tac' }); ok(r.fn() === true && r.env.HX.send === 'ctac', 'an unpicked pool TAC source moves to the chain even with private ETH held');
  r = mk({ chain: U(500), spend: { eth: U(0.01), tac: U(10) }, send: 'eth' }); ok(r.fn() === false && r.env.HX.send === 'eth', 'but a current source with funds, ETH, is left alone');
  r = mk({ chain: U(500), spend: { cusd: U(5) }, send: 'eth' }); r.fn(); ok(r.env.HX.send === 'cusd', 'cUSD still comes before chain TAC, as before');
  r = mk({ chain: U(500), spend: { tac: U(10) }, send: 'tac' }); r.env.HX.amt = '150'; ok(r.fn() === false && r.env.HX.send === 'tac', 'once an amount is typed the source is not re-chosen');
  // what is held in Starfish comes before all of them
  r = mk({ sf: 'sftac', held: { sftac: U(5) }, chain: U(500), spend: { eth: U(1), tac: U(10) }, send: 'eth' }); ok(r.fn() === true && r.env.HX.send === 'sftac', 'a coin held in Starfish is the one Send opens on');
  r = mk({ sf: 'sfeth', held: { sfeth: U(2), sftac: U(5) }, send: 'sftac' }); ok(r.fn() === false && r.env.HX.send === 'sftac', 'and one of its coins that is held already is left alone');
  r = mk({ sf: 'sfeth', held: { sfeth: U(2) }, send: 'eth' }); r.env.S.key = null; r.env.P.scan = null; ok(r.fn() === true && r.env.HX.send === 'sfeth', 'a wallet whose Starfish balance reads needs no Tacit key for it');
  r = mk({ sf: 'sfeth', held: { sfeth: U(2), wtac: U(26) }, wallet: T(26), send: 'wtac' }); r.env.HX.rcpt = 'tacit1x'; ok(r.fn() === false && r.env.HX.send === 'wtac', 'with someone to pay typed, a coin that is held stays');
  r = mk({ held: { ether: 1n }, send: 'sfeth' }); ok(r.fn() === true && r.env.HX.send === 'ether', 'with ETH in the wallet and nothing private, it is the ETH');
}

// ---------- chainPayShieldSize ----------
{
  const code = cut('async function chainPayShieldSize(', 'async function hxSendWalletChainQuote(');
  const mk = (arrivesLoss, cap = null) => {
    const env = { chainQuote: async (kind, x) => ({ arrives: x - arrivesLoss, cap }) };
    return new Function('chainQuote', `${code}; return chainPayShieldSize;`)(env.chainQuote);
  };
  const size = mk(U(0.012));
  let s = await size(U(1), { fee: U(0.0156), first: 0n });
  ok(s.ok && !s.none && s.x % 10_000n === 0n && s.x - U(0.012) >= U(1) + U(0.0156) + 100_000n, 'a wallet with nothing on the chain shields enough to pay the amount and its fee (1 TAC: ' + (Number(s.x) / 1e8).toFixed(4) + ')');
  s = await size(U(1), { fee: U(0.0156), first: U(5) }); ok(s.none && s.x === 0n && s.ok, 'with enough on the chain already it shields nothing');
  s = await size(U(1), { fee: U(0.0156), first: U(0.4) }); ok(s.ok && s.x < (await size(U(1), { fee: U(0.0156), first: 0n })).x, 'with some, it shields only the difference');
  const capped = mk(U(0.012), U(0.5)); s = await capped(U(1), { fee: U(0.0156), first: 0n }); ok(!s.ok, 'over the shield cap it says so');
}

// ---------- the route, the way and the dispatch ----------
{
  const route = cut('const hxChainWalletRoute = ', '\nconst hxSendHeld');
  const mk = (o = {}) => {
    const env = { chainOn: () => true, S: { key: { tacit: 'tacit1mine' }, address: '0xa' }, HX: { send: o.send ?? 'wtac', rcpt: o.rcpt ?? 'tacit1theirs' }, hxSendMe: () => !!o.me, hxRcptKind: () => o.kind ?? '', hxRcptLane: () => (o.lane === false ? null : 'lane'), HXWB: { who: '0xa', at: o.read === false ? 0 : 1 }, hxChainEth: () => !!o.eth };
    const names = Object.keys(env);
    return new Function(...names, `${route}; return hxChainWalletRoute;`)(...names.map((n) => env[n]));
  };
  ok(mk()() === true, 'wallet TAC, no ETH, a Tacit address with a chain lane: through the chain');
  ok(mk({ eth: true })() === false, 'a wallet with ETH keeps the deposit');
  ok(mk({ lane: false })() === false && mk({ kind: 'eth' })() === false && mk({ me: true })() === false, 'an address with no chain lane, a 0x address, or your own: not through the chain');
  ok(mk({ read: false })() === false, 'until the wallet’s ETH is read it does not choose');
  ok(mk({ send: 'wusdc' })() === false, 'and only for TAC');
  ok(/if \(!out && hxChainWalletRoute\(k\)\) return \{ k: 'chainpay'/.test(src), 'the Send tab names the way: chainpay');
  ok(/hxSendWay\(\)\?\.k === 'chainpay' \? hxSendWalletChainQuote\(units\) : hxSendWalletQuote\(units\)/.test(src), 'its quote is the chain’s');
  ok(/if \(w === 'chainpay'\) return S\.key && u \? hxChainWalletPayGo\(u, HX\.rcpt\) : undefined;/.test(src), 'its press runs the shield then the payment');
  const go = cut('async function hxChainWalletPayGo(', 'async function hxChainPayGo(');
  ok(/const landing = await chainShieldRun\(run, st, size\.x, \{ held, way: 'permit', after: null \}\)[\s\S]*?Promise\.race\(\[landing[\s\S]*?settling\?\.\(\)[\s\S]*?chainPayRun\(run, st, units, raw/.test(go), 'the press shields by permit (no ETH), waits for that shield to LAND and its note to be read (not for a balance that settling raises early), then pays');
  ok(/return landing;\s*\} catch \(e\) \{\s*if \(moved\)/.test(cut('async function chainShieldInbox(', 'async function hxChainOutGo(')) && /return await chainShieldInbox\(run, c, s, units, held, st, way, after, phase\)/.test(src) && /chainShieldTail\(st, 'Sent\.', units, kept\.tx \|\| '', landing, was, after\);\s*return landing;/.test(src), 'the shield run hands back its landing (callers that ignore it are unaffected)');
  ok(/await chainScan\(true\)[\s\S]*?chainQuote\('pay', units\)/.test(go) && /CH\.bal == null\) \{\s*chainScan\(\)[\s\S]*?reading what you hold on the Tacit chain/.test(cut('async function hxSendWalletChainQuote(', 'async function hxChainWalletPayGo(')), 'the press reads the chain’s notes before sizing the shield, and the quote says it is reading them rather than sizing from none (that would shield all of it)');
  ok(/if \(failed \|\| !landing\) return;/.test(go) && /cost\?\.block\) return err\(chainCostBlockLine\(cost, 'payment'\)\)/.test(go), 'a failed shield stops it, and a payment whose fees are half of it is refused');
  ok(/const chainCostBlockLine = \(c, what = 'shield'\)/.test(src), 'the too-small line names a payment as a payment');
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
