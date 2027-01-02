// dapp/swap/card.js, the parts of a press that can be read without a page: what a stopped press says it sent (an approval, or a USDT allowance reset to zero),
// that a press builds and sends with the slippage that stood when it was pressed, and that a stopped swap's deposit box can be sent back from its card.
// card.js needs a page to run, so these take the functions out of its source (the approval) and read the rest as text.
//   node --test tests/swap-card-press.test.mjs
// CARD_JS=<path> runs the same tests against another copy of card.js (the old one, to see them fail).
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const card = readFileSync(process.env.CARD_JS || new URL('../dapp/swap/card.js', import.meta.url), 'utf8');
// a top-level function's source, from its signature to the closing brace at the start of a line
const fn = (name) => {
  const i = card.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  assert.ok(i >= 0, `${name} is in card.js`);
  const j = card.indexOf('\n}\n', i);
  return card.slice(i, j + 3);
};

const WORDS = card.slice(card.indexOf('const readFail = '), card.indexOf('const errWords = ')), RPC = card.slice(card.indexOf('const notRead = '), card.indexOf('\n', card.indexOf('const rpc = ')) + 1), PICK = /^const pickFrom = .*\n/m.exec(card)?.[0] || '';

// ── the page can read its own files ──
// (the tests below take parts out of the source, so they pass over a file that does not parse: a name declared twice leaves the page with no card at all)
test('every file of the swap page is a module a browser can read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swap-parse-'));
  try {
    for (const f of readdirSync(new URL('../dapp/swap/', import.meta.url)).filter((x) => x.endsWith('.js'))) {
      const src = f === 'card.js' ? card : readFileSync(new URL(`../dapp/swap/${f}`, import.meta.url), 'utf8'), at = join(dir, f.replace(/\.js$/, '.mjs'));
      writeFileSync(at, src);
      const r = spawnSync(process.execPath, ['--check', at], { encoding: 'utf8' });
      assert.strictEqual(r.status, 0, `${f}: ${r.stderr.slice(0, 400)}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── what a stopped press says it sent ──
const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7', ROUTER = '0x' + '77'.repeat(20), FROM = '0x' + '0a'.repeat(20), ONE = 10n ** 6n;
class UserStopped extends Error { constructor() { super('Cancelled'); this.userStopped = true; } }
function approval({ sends }) {
  const src = `let prompts = 0; ${card.slice(card.indexOf('let approved = '), card.indexOf('const LATER = {'))}`;
  const said = [], sent = [];
  const wallet = { sendTx: async (tx) => { sent.push(tx); return sends.shift()(); }, receipt: async () => ({ status: '0x1' }) };
  const make = new Function('wallet', 'R', 'tokenOf', 'lc', 'say', 'esc', 'tidy', 'amtFmt', 'txLink', `${src}; return { approve, unsent, state: () => ({ approved, zeroed }) };`);
  const t = { sym: 'USDT', dec: 6 };
  return { sent, said, ...make(wallet, { encApprove: (sp, a) => `approve(${a})` }, () => t, (x) => String(x).toLowerCase(), (m) => said.push(m), String, (s) => s, (v) => String(Number(v) / 1e6), (h) => h) };
}

test('a USDT allowance reset that went through and a re-approval the person declined says what was sent', async () => {
  const a = approval({ sends: [async () => '0xreset', async () => { throw new UserStopped(); }] });
  await assert.rejects(a.approve(USDT, ROUTER, 5n * ONE, FROM, 3n * ONE), (e) => e.userStopped);
  assert.strictEqual(a.sent.length, 2, 'the reset, then the approval that was declined');
  assert.strictEqual(a.unsent(), 'Your USDT allowance was set to zero; nothing else was sent.');
  assert.strictEqual(a.unsent('The price moved'), 'The price moved. Your USDT allowance was set to zero; nothing else was sent.');
});

test('a reset the person declined, and a token with no allowance to reset, sent nothing', async () => {
  const a = approval({ sends: [async () => { throw new UserStopped(); }] });
  await assert.rejects(a.approve(USDT, ROUTER, 5n * ONE, FROM, 3n * ONE), (e) => e.userStopped);
  assert.strictEqual(a.unsent(), 'Nothing was sent.');
  const b = approval({ sends: [async () => { throw new UserStopped(); }] });
  await assert.rejects(b.approve(USDT, ROUTER, 5n * ONE, FROM, 0n), (e) => e.userStopped);
  assert.strictEqual(b.sent.length, 1, 'no reset when there is nothing to reset');
  assert.strictEqual(b.unsent('This swap would fail'), 'This swap would fail, so nothing was sent.');
});

test('an approval that followed the reset is what is said, not the reset', async () => {
  const a = approval({ sends: [async () => '0xreset', async () => '0xapprove'] });
  await a.approve(USDT, ROUTER, 5n * ONE, FROM, 3n * ONE);
  assert.deepStrictEqual(a.state(), { approved: '5 USDT', zeroed: '' });
  assert.strictEqual(a.unsent(), 'Your approval of 5 USDT went through; the swap was not sent.');
});

test('every press that clears the approval it made clears the reset too', () => {
  const clears = [...card.matchAll(/approved = '';(?! zeroed)/g)];
  assert.strictEqual(clears.length, 0, 'no press clears the approval and leaves a reset from the last press to be reported as its own');
  assert.ok((card.match(/approved = ''; zeroed = '';/g) || []).length >= 3, 'go, the wallet into a private balance, and the swap to ETH from a Pay balance');
});

// ── a read nobody answered ──
test('what a browser says of a read nobody answered never reaches the card; what a node answers stays as it came, and is put into words where it is shown', async () => {
  const make = (e) => new Function('rpcRaw', `${WORDS}${RPC}; return { rpc, readFail, wordsOf };`)(async () => { throw e; });
  const fails = async (e) => { const c = make(e), got = await c.rpc('eth_call').then(() => null, (x) => x); return [got, c.wordsOf(got), c.readFail(got)]; };
  for (const m of ['signal is aborted without reason', 'Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.', 'ethereum-rpc.publicnode.com answered 429', 'no RPC answered', 'rpc: no result']) {
    const [e, said, unread] = await fails(new Error(m));
    assert.strictEqual(said, 'The chain could not be read just now.', m); assert.strictEqual(e.cause.message, m); assert.strictEqual(unread, true, m);
  }
  const node = Object.assign(new Error('out of gas'), { rpc: true }), [kept, said] = await fails(node); assert.strictEqual(kept, node); assert.strictEqual(said, 'The network gave no answer just now.');
  const no = Object.assign(new Error('execution reverted: STF'), { rpc: true, revert: true }), [same, why, unread] = await fails(no); assert.strictEqual(same, no); assert.strictEqual(why, 'execution reverted: STF'); assert.strictEqual(unread, false);
  assert.ok(!/may still have sent|did not answer|already on its way/.test('The chain could not be read just now. The network gave no answer just now.'), 'later.js takes those for a send that may have gone out');
  assert.ok(!/say\([^\n]*e\?\.message \|\| String\(e\)/.test(card), 'no line of the card shows an error as it came');
});
test('a press whose read got no answer makes it once more by itself, but never once the wallet was asked for something', async () => {
  const lost = () => Object.assign(new Error('The chain could not be read just now.'), { unread: true }), tx = { to: 'z' };
  const press = async (steps) => {
    const said = []; let n = 0;
    const src = `let prompts = 0; ${WORDS}${card.slice(card.indexOf('const unread = '), card.indexOf('\n', card.indexOf('const unread = ')) + 1)}const prepare = () => step(() => { prompts++; }); ${fn('preparing')}; return preparing({}, 'me');`;
    const r = await new Function('step', 'say', 'setTimeout', src)(async (ask) => steps[n++](ask), (m) => said.push(m), (f) => f()).then((v) => v, (e) => e.message);
    return [r, n, said.length];
  };
  const broke = () => { throw lost(); }, timed = () => { throw new Error('zQuoter did not answer in time. Nothing was sent; try again.'); }, plain = () => { throw new Error('Could not read your token approvals.'); };
  assert.deepStrictEqual(await press([() => tx]), [tx, 1, 0]); assert.deepStrictEqual(await press([broke, () => tx]), [tx, 2, 1]); assert.deepStrictEqual(await press([timed, () => tx]), [tx, 2, 1]);
  assert.deepStrictEqual(await press([broke, broke]), ['The chain could not be read just now.', 2, 1], 'twice, and then it says so');
  assert.deepStrictEqual(await press([(ask) => { ask(); throw lost(); }]), ['The chain could not be read just now.', 1, 0], 'a signature or an approval is not asked for twice');
  assert.deepStrictEqual(await press([plain]), ['Could not read your token approvals.', 1, 0]);
});

test('a press the network cut short says nothing was sent before the wallet had the swap, and after that only that it cannot tell', async () => {
  const src = card.slice(card.indexOf('let approved = '), card.indexOf('async function approve(')), cut = (out, before = '', lead = undefined) => new Function('esc', 'out', 'lead', `${src}; ${before}; return cutOff(out, lead);`)(String, out, lead);
  assert.strictEqual(cut(false), 'The chain could not be read just now, so nothing was sent. Try again in a moment.');
  assert.strictEqual(cut(false, "approved = '5 USDT'"), 'The chain could not be read just now. Your approval of 5 USDT went through; the swap was not sent. Try again in a moment.');
  assert.match(cut(true), /cannot tell whether it went out\. Check your wallet/); assert.ok(!/nothing was sent/i.test(cut(true)));
  // the two presses, run to where the wallet or the relay has it
  const said = [], press = async (send) => {
    const names = { S: { q: { wei: 1n }, slip: 50, pay: 'p', get: 'g' }, W: { account: 'me' }, PENDING: null, H: {}, LATER: {}, UserStopped, R: {}, moveOf: () => null, exiting: () => false, hopActive: () => false, now: () => 0, lc: String, esc: String, tidy: String, amtFmt: String, txLink: String, tokenOf: () => ({ dec: 18, sym: 'X' }), isEth: () => true, kindOf: () => 'agg',
      picked: () => ({ out: 9n }), recipient: () => null, paint: () => {}, paintQuote: () => {}, say: (m) => said.push(m), live: () => {}, balanceNow: async () => 0n, declinedWords: () => 'declined', laterOn: () => false, usable: () => true, preparing: async () => ({ to: 'z', data: '0x' }), wallet: { sendTx: send } };
    const body = fn('go'), at = body.indexOf('  const from = W.account, P = {');
    await new Function(...Object.keys(names), `${WORDS}${src}; return (async () => { const kind = 'agg', r = picked(); ${body.slice(at, body.lastIndexOf('}'))} })();`)(...Object.values(names)); return said.at(-1);
  };
  assert.match(await press(async () => { throw new Error('Failed to fetch'); }), /cannot tell whether it went out/);
  assert.match(await press(async () => { throw new Error('insufficient funds for gas'); }), /insufficient funds for gas/, 'what the wallet says of itself stays');
  // paid in a token, the page first asks whether the wallet can pay its own gas: the press is answered on screen before that is
  const now_ = [], S = { q: { wei: 1n }, slip: 50, pay: 'p', get: 'g' }, body = fn('go'), names = { S, W: { account: 'me' }, PENDING: null, recipient: () => null, isEth: () => false, paintQuote: () => now_.push(`painted ${S.busy}`), say: (m) => now_.push(m), relayPlan: () => { now_.push('asked'); return new Promise(() => {}); } };
  new Function(...Object.keys(names), `return (async () => { const kind = 'agg', r = { out: 9n }; ${body.slice(body.indexOf('  const from = W.account, P = {'), body.lastIndexOf('}'))} })();`)(...Object.values(names));
  assert.deepStrictEqual(now_, ['painted true', 'Reading the price again…', 'asked']); assert.ok(!/S\.busy = true;\n/.test(card), 'no press goes to work without a word');
  const relay = fn('relayGo'), handed = relay.indexOf('out = true;'); assert.ok(handed > relay.indexOf('GR.orderRefusal(r') && handed < relay.indexOf("say('The relay did not answer."), 'an order the relay refused was not sent');
});

// A quote that comes back empty is an answer of no, unless a read behind it got no answer.
test('an empty quote is said as no route only when every read was answered, while quoting and at the press', async () => {
  const names = (q, unread) => ({ S: { seq: 1, pay: 'p', get: 'g', slip: 50, chainT: 1, ackKey: '' }, W: {}, P0: 0, kindOf: () => 'out', tokenOf: () => ({ dec: 18, sym: 'X' }), laterOn: () => false, isEth: () => false, now: () => 0, paint: () => {}, paintQuote: () => {}, aheadSoon: () => {}, modsSoon: () => {}, within: (p) => p,
    chainDeadline: () => 1, chainTime: async () => {}, ethCall: null, venues: null, GAS: {}, RATES: new Map(), picked: () => null, atMin: (ask) => ask(50), requote: () => { did.requotes++; }, say: (m) => did.said.push(m), RELAY_MODE: null, rpcRaw: async () => { throw new Error('Failed to fetch'); },
    R: { quoteTacitToToken: async () => { if (unread) await did.rpc('eth_call').catch(() => {}); return q; } } }), did = { said: [], requotes: 0 };
  const card_ = async (what, q, unread) => { did.said = []; did.requotes = 0; const n = names(q, unread), made = new Function('did', ...Object.keys(n), `${WORDS}${RPC}${PICK}did.rpc = rpc; ${fn('quote')}${fn('prepare')}; return { quote, prepare };`)(did, ...Object.values(n)); const r = await (what === 'quote' ? made.quote(1, 5n) : made.prepare({ kind: 'out', pay: 'p', get: 'g', wei: 5n, slip: 50, floor: 9n, r: { min: 9n } }, 'me')).then((v) => v, (e) => e.message); return [r, what === 'quote' ? n.S.q?.why : did.said[0]]; };
  assert.match((await card_('quote', null, false))[1], /^No pool trades WETH for X deeply enough/); assert.deepStrictEqual(await card_('quote', null, true), ['The chain could not be read just now.', undefined]);
  const no = await card_('press', null, false); assert.strictEqual(no[0], null); assert.match(no[1], /^The price moved below the least you accept/); assert.strictEqual(did.requotes, 1);
  assert.deepStrictEqual(await card_('press', null, true), ['The chain could not be read just now.', undefined], 'nobody answered: that is no price');
  assert.match((await card_('press', { out: 8n, min: 8n }, true))[1], /^The price moved below/, 'a price that was read is believed');
});

// ── who is told what while a swap is only being looked at ──
const ME = '0x' + '11'.repeat(20), PAID = '0x' + '22'.repeat(20);
function requoting({ hop }) {
  const S = { seq: 0, amt: '1', pay: 'eth', get: 'usdc', q: { rows: [{ k: 'agg', out: 1n }], wei: 1n } }, did = { quotes: 0, paints: 0 }, cut = new AbortController();
  const names = { S, qTimer: 0, quoteCut: cut, clearTimeout: () => {}, setTimeout: (f) => { f(); return 1; }, moveOf: () => null, exiting: () => false, hopActive: () => hop, hopDefault: () => false, syncMove: () => null, hopPrice: () => { did.private = (did.private || 0) + 1; }, tokenOf: () => ({ dec: 18 }), parseUnits: () => 10n ** 18n,
    paint: () => { did.paints++; }, paintQuote: () => {}, quote: async () => { did.quotes++; }, picked: () => null, now: () => 0, errWords: String, H: {}, RATES: new Map() };
  new Function(...Object.keys(names), `${fn('requote')}; requote(true);`)(...Object.values(names));
  return { S, did, cut };
}
test('with "Swap privately" on, no public route is asked, the ones in flight are let go, and the public price is dropped', () => {
  const on = requoting({ hop: true });
  assert.deepStrictEqual([on.did.quotes, on.did.private, on.did.paints, on.S.q, on.cut.signal.aborted], [0, 1, 1, null, true]);
  const off = requoting({ hop: false });
  assert.deepStrictEqual([off.did.quotes, off.cut.signal.aborted], [1, true], 'switched off, the public routes are asked again');
});
test('a public quote is not asked with the address to be paid in it: that goes in at the press', async () => {
  const asked = [], spy = (name) => async (a) => { asked.push([name, a]); return null; };
  for (const kind of ['agg', 'out', 'in']) {
    const names = { lost: 0, notRead: Error, RATES: new Map(), picked: () => null, S: { seq: 1, pay: 'p', get: 'g', slip: 50 }, W: { account: ME }, kindOf: () => kind, tokenOf: () => ({ dec: 18, sym: 'X' }), laterOn: () => false, isEth: () => false, recipient: () => PAID, now: () => 0, paint: () => {}, paintQuote: () => {},
      aheadSoon: () => {}, modsSoon: () => {}, quoteCut: new AbortController(), PREVIEW: '0x' + '0'.repeat(39) + '1', SV: { SOLVERS: [] }, askable: () => true, watched: (v) => v, honest: (r) => r, sure: () => true, inOrder: (r) => r, tryRoutes: () => ({ look() {}, busy: () => 0 }), document: { hidden: false }, gasPrice: () => 1n, netOf: () => 0n, within: (p) => p, chainDeadline: () => 1, ethCall: null, venues: null, GAS: {},
      A: { bestRoute: spy('bestRoute') }, R: { quoteTacitToToken: spy('quoteTacitToToken'), quoteTokenToTacit: spy('quoteTokenToTacit') } };
    await new Function(...Object.keys(names), `${PICK}${fn('quote')}; return quote(1, 10n ** 18n);`)(...Object.values(names));
  }
  assert.deepStrictEqual(asked.map(([name]) => name), ['bestRoute', 'quoteTacitToToken', 'quoteTokenToTacit']);
  for (const [name, a] of asked) { assert.ok(!Object.values(a).includes(PAID), `${name} is not told who is paid`); assert.ok(a.to, name); }
  assert.match(fn('prepareAgg'), /A\.bestRoute\(\{ ethCall, to: dest/, 'the press reads the route again with the address in');
});

// ── the public press: a route that cannot be filled gives way to the next best one, never under the least shown ──
// `firm`: what each aggregator answers at the press (null: no route, a number: what it pays); `sim(id)`: whether that route runs; `chain`: what zQuoter answers; `token`: pays in a token
// `approvedAt`: when an approval was last mined; `to`: an address typed for it
function pressing({ rows, firm = {}, sim = () => true, chain = [], token = false, hold = false, guard = () => '', out: shownOut = null, approvedAt = 0, to = null }) {
  const did = { said: [], firm: [], tried: [], access: 0, quotes: 0, requotes: 0, mins: [], reads: [], waits: [] };
  const S = { pick: rows[0].k, hold, busy: true, q: { rows: rows.map((r) => ({ ...r })) } }, pay = token ? '0xdai' : '0xeth', now = 1000;
  const src = card.slice(card.indexOf('const AVOID = new Map()'), card.indexOf('// A used-up allowance.')) + card.slice(card.indexOf('const unread = '), card.indexOf('async function withAccess(')) + fn('atMin');
  const names = { S, lc: (x) => String(x || '').toLowerCase(), now: () => now, esc: String, tidy: String, amtFmt: (v) => String(v), within: (p) => p, ethCall: null, RELAY_MODE: null, approvedAt, whoH: String, setTimeout: (f, ms) => { did.waits.push(ms); f(); }, paintQuote: () => {}, requote: () => { did.requotes++; },
    say: (m) => did.said.push(m), unsent: (lead = '') => (lead ? `${lead}, so nothing was sent.` : 'Nothing was sent.'), readFail: (e) => /failed to fetch/i.test(String(e?.message || '')), netOf: (r) => Number(r.out),
    isEth: (x) => x === '0xeth', tokenOf: (x) => ({ sym: x === '0xusdc' ? 'USDC' : 'X', dec: 6 }), anyAccess: async () => { did.access++; return { kind: 'approved' }; },
    SV: { solverOf: (id) => ({ id, name: id, fwd: `fwd-${id}` }), firm: async (id) => { did.firm.push(id); const f = firm[id]; if (f === 'down') throw new Error('Failed to fetch'); return f == null ? null : { router: id, data: '0x', out: BigInt(f) }; }, snwapCall: (c) => { did.mins.push([c.router, c.minOut]); return { to: 'z', data: c.router }; } },
    checkSnwapCall: (data) => guard(data), snwapTx: (call) => ({ via: call.data }), aggTx: async (q) => ({ via: `chain:${q.out}` }),
    A: { bestRoute: async (q) => { did.reads.push(q); return chain.length ? chain.shift() : null; } }, venues: { simulate: async ({ tx }) => { did.tried.push(tx.via); const r = sim(tx.via); return r === true ? { ok: true } : { ok: false, error: r || new Error('execution reverted') }; } } };
  const first = S.q.rows[0], P = { r: first, q: S.q, wei: 5n, slip: 50, pay, get: '0xusdc', hold, to, floor: ((shownOut ?? first.out) * 9950n) / 10000n };
  const made = new Function(...Object.keys(names), `${src}; return { prepareAgg, shunned };`)(...Object.values(names)), run = () => made.prepareAgg(P, 'me', 99n, 'me'), out = (id) => made.shunned(id, P.pay, P.get);
  return { did, S, P, run, now, out };
}
const lane = (id, out) => ({ k: `sv:${id}`, name: id, out: BigInt(out), sv: { id, ctx: null } });
const pool = (out, o = {}) => ({ k: 'agg', name: 'Uniswap', out: BigInt(out), min: (BigInt(out) * 9950n) / 10000n, at: 1000, agg: { out: BigInt(out), min: (BigInt(out) * 9950n) / 10000n, to: 'me', refundTo: 'me', amountIn: 5n, tokenIn: '0xeth', tokenOut: '0xusdc', slippageBps: 50, ...o } });
test('the route run for the quote moments ago is the one sent, run again as this wallet\'s; when it does not run it is read again, and after 30 seconds it is read anyway', async () => {
  const kept = (at, f = {}) => ({ ...lane('a', 100000), named: 100200n, firm: { f: { router: 'kept', data: '0x', out: 100200n, ...f }, at, slip: 50 } });
  const t = pressing({ rows: [kept(990)], firm: { a: 100200 } });
  assert.strictEqual((await t.run()).via, 'kept'); assert.deepStrictEqual(t.did.firm, []); assert.strictEqual(t.did.mins[0][1], (100000n * 9950n) / 10000n, 'held to what it pays, not to what it names');
  const moved = pressing({ rows: [kept(990)], firm: { a: 100200 }, sim: (id) => id !== 'kept' });
  assert.strictEqual((await moved.run()).via, 'a'); assert.deepStrictEqual(moved.did.tried, ['kept', 'a']); assert.ok(!moved.out('a'));
  const old = pressing({ rows: [kept(960)], firm: { a: 100200 } });
  assert.strictEqual((await old.run()).via, 'a'); assert.deepStrictEqual(old.did.firm, ['a']);
});
test('a best route that cannot be filled gives way to the next best, in the same press, and the press says so', async () => {
  for (const [name, o] of [['it has no route any more', { firm: { a: null, b: 99900 } }], ['it did not answer', { firm: { a: 'down', b: 99900 } }], ['it now pays less than the least shown', { firm: { a: 99000, b: 99900 } }],
    ['it is refused by the check', { firm: { a: 100000, b: 99900 }, guard: (d) => (d === 'a' ? 'another receiver' : '') }], ['it would fail', { firm: { a: 100000, b: 99900 }, sim: (id) => id !== 'a' }]]) {
    const t = pressing({ rows: [lane('a', 100000), lane('b', 99950), lane('c', 99900)], ...o }), tx = await t.run();
    assert.strictEqual(tx?.via, 'b', name); assert.strictEqual(t.P.r.k, 'sv:b', name); assert.strictEqual(t.S.pick, 'sv:b', name); assert.strictEqual(t.P.r.out, 99900n, name);
    assert.match(t.P.said, /^a .*, so this goes through b: about 99900 USDC\. $/, name); assert.strictEqual(t.did.requotes, 0, name);
    for (const [, min] of t.did.mins) assert.ok(min >= t.P.floor, `${name}: no call is built to take less than the least shown`);
  }
});
test('the route on screen is the one sent when it holds, and nothing else is asked', async () => {
  const t = pressing({ rows: [lane('a', 100000), lane('b', 99950), pool(99900)], firm: { a: 99990, b: 99900 } });
  assert.strictEqual((await t.run()).via, 'a'); assert.deepStrictEqual(t.did.firm, ['a']); assert.strictEqual(t.did.reads.length, 0); assert.strictEqual(t.P.said, undefined);
});
test('a route picked by hand is not exchanged for another', async () => {
  const t = pressing({ rows: [lane('a', 100000), lane('b', 99950)], firm: { a: null, b: 99950 }, hold: true });
  assert.strictEqual(await t.run(), null); assert.deepStrictEqual(t.did.firm, ['a']); assert.strictEqual(t.did.requotes, 1); assert.match(t.did.said.at(-1), /^a has no route for this right now\. Nothing was sent\./);
});
test('a route under the least shown is never tried, and three routes are the most', async () => {
  const under = pressing({ rows: [lane('a', 100000), lane('b', 99499)], firm: { a: null, b: 99499 } });
  assert.strictEqual(await under.run(), null); assert.deepStrictEqual(under.did.firm, ['a']);
  const many = pressing({ rows: ['a', 'b', 'c', 'd', 'e'].map((id, i) => lane(id, 100000 - i)), firm: {} });
  assert.strictEqual(await many.run(), null); assert.deepStrictEqual(many.did.firm, ['a', 'b', 'c']); assert.match(many.did.said.at(-1), /None of the routes .* nothing was sent\./); assert.strictEqual(many.did.requotes, 1);
});
test('every route moved under the least shown: said as a move of the price, and read again', async () => {
  const t = pressing({ rows: [lane('a', 100000), lane('b', 99950)], firm: { a: 99000, b: 99001 } });
  assert.strictEqual(await t.run(), null); assert.match(t.did.said.at(-1), /^The price moved below the least you accept/); assert.deepStrictEqual([t.S.busy, t.S.hold, t.did.requotes], [false, false, 1]);
});
test('a token is approved or signed for once, however many routes are tried', async () => {
  const t = pressing({ rows: [lane('a', 100000), lane('b', 99950), lane('c', 99900)], firm: { a: 100000, b: 99950, c: 99900 }, sim: (id) => id === 'c', token: true });
  assert.strictEqual((await t.run()).via, 'c'); assert.strictEqual(t.did.access, 1); assert.deepStrictEqual(t.did.tried, ['a', 'b', 'c']);
  assert.deepStrictEqual(['a', 'b', 'c'].map(t.out), [true, true, false]);
});
// `answers`: what each read of the token brings, in order, the last one again and again ('down': no node answered)
async function access(answers) {
  const did = { reads: 0, approved: 0, signed: 0 }, token = { sym: 'X', dec: 18 }; let clock = 0;
  const names = { RELAY_MODE: null, lc: (x) => x, tokenOf: () => token, ethCall: null, keccak_256: null, tidy: String, amtFmt: String, esc: String, say: () => {}, setTimeout: (f) => f(), Date: { now: () => (clock += 400) },
    R: { readAccess: async () => ({ balance: 9n, allowed: 0n, permit2: 0n, nonce: 1n }), ZROUTER: 'router', splitSig: () => ({}), permitTyped: (x) => x,
      readToken: async () => { const a = answers[Math.min(did.reads++, answers.length - 1)]; if (a === 'down') throw Object.assign(new Error('The chain could not be read just now.'), { unread: true }); if (a instanceof Error) throw a; return a; } },
    tokenName: async () => 'X', signTyped: async () => { did.signed++; return '0x'; }, signedOr: (sign) => sign(), approve: async () => { did.approved++; } };
  const run = new Function(...Object.keys(names), `${fn('tokenAt')}${fn('anyAccess')}; return anyAccess;`)(...Object.values(names));
  const got = await run({ token: '0xt', maxIn: 5n, deadline: 9n }, 'me', { permit2: false }).catch((e) => e);
  return { did, token, got };
}
test('a token\'s permit that no node would read is asked for again, and is never taken for a token without one, which would cost an approval', async () => {
  const once = await access(['down', { permit: '1' }]);
  assert.deepStrictEqual([once.got.kind, once.did.signed, once.did.approved, once.token.permit], ['permit', 1, 0, '1']); assert.strictEqual(once.did.reads, 2);
  const never = await access(['down']);
  assert.match(never.got.message, /could not be read just now/); assert.deepStrictEqual([never.did.approved, never.did.signed, never.token.permit], [0, 0, undefined], 'nothing is asked of the wallet, and nothing is remembered');
  assert.ok(never.did.reads > 2 && never.did.reads < 12, `asked ${never.did.reads} times over three seconds`);
  for (const [name, a] of [['it has none', { permit: null }], ['it is no token the page can read', null], ['its own code will not answer', new Error('execution reverted')]]) {
    const t = await access([a]); assert.deepStrictEqual([t.got.kind, t.did.approved, t.token.permit], ['approved', 1, null], name);
  }
});
test('a check no node could run is not a route that failed: nothing else is tried', async () => {
  const t = pressing({ rows: [lane('a', 100000), lane('b', 99950)], firm: { a: 100000, b: 99950 }, sim: () => new Error('Failed to fetch') });
  await assert.rejects(t.run(), /could not be checked just now/); assert.deepStrictEqual(t.did.tried, ['a', 'a'], 'but it is asked for once more'); assert.ok(!t.out('a'));
});
test('a check that gets its answer the second time is no reason to stop', async () => {
  let n = 0; const t = pressing({ rows: [lane('a', 100000), lane('b', 99950)], firm: { a: 100000 }, sim: () => (n++ ? true : new Error('Failed to fetch')) });
  assert.strictEqual((await t.run()).via, 'a'); assert.deepStrictEqual(t.did.tried, ['a', 'a']);
});
// what a node says of a run the chain refused, `data` being the error's own selector
const refused = (data, message = 'execution reverted') => Object.assign(new Error(message), { rpc: true, revert: true, data });
test('just after an approval, a node that does not know of it yet is asked again until it does, and the route is not blamed', async () => {
  for (const [name, err] of [['zRouter', refused('0x7939f424')], ['a Solady token', refused('0x13be252b')], ['an OpenZeppelin token', refused('0xfb8f41b2' + '0'.repeat(192))], ['an older token', refused(undefined, 'execution reverted: ERC20: insufficient allowance')],
    ['the wallet, asked as a node', refused({ code: -32000, originalError: { code: 3, data: '0x7939f424' } }, 'Internal JSON-RPC error.')], ['another wallet', refused({ code: 3, data: '0x7939f424' }, 'Internal JSON-RPC error.')]]) {
    let n = 0; const t = pressing({ rows: [lane('a', 100000), lane('b', 99950)], firm: { a: 100000, b: 99950 }, sim: () => (n++ < 2 ? err : true), token: true, approvedAt: Date.now() - 2000 });
    assert.strictEqual((await t.run()).via, 'a', name); assert.deepStrictEqual(t.did.tried, ['a', 'a', 'a'], name); assert.deepStrictEqual(t.did.waits, [1000, 1000], name);
    assert.ok(!t.out('a'), name); assert.ok(!t.did.said.some((m) => /would fail/.test(m)), name); assert.ok(t.did.said.includes('Waiting for the network to see your approval…'), name);
  }
});
test('the wait is a block at most, is for that refusal alone, and only after an approval', async () => {
  for (const [name, o] of [['no approval was given', { approvedAt: 0 }], ['it was mined over a block ago', { approvedAt: Date.now() - 12500 }], ['the run fails for another reason', { approvedAt: Date.now(), sim: (id) => (id === 'a' ? refused('0x20768e08') : true) }]]) {
    const t = pressing({ rows: [lane('a', 100000), lane('b', 99950)], firm: { a: 100000, b: 99950 }, sim: (id) => (id === 'a' ? refused('0x7939f424') : true), token: true, ...o });
    assert.strictEqual((await t.run()).via, 'b', name); assert.deepStrictEqual(t.did.waits, [], name); assert.ok(t.out('a'), name);
  }
  assert.match(fn('approve'), /receipt\(h\)\)\.status[^\n]*\n[^\n]*approvedAt = Date\.now\(\);/, 'counted from when it was mined');
});
test('a token that refuses the receiver on every route is said as that, and no route is set aside for it', async () => {
  const rows = () => [lane('a', 100000), lane('b', 99950), lane('c', 99900)], firm = { a: 100000, b: 99950, c: 99900 };
  const own = pressing({ rows: rows(), firm, sim: () => refused('0x90b8ec18') });
  assert.strictEqual(await own.run(), null); assert.match(own.did.said.at(-1), /^USDC could not be paid to your address by any route, so nothing was sent\. The token itself refuses it/);
  assert.deepStrictEqual(['a', 'b', 'c'].map(own.out), [false, false, false]); assert.deepStrictEqual([own.S.busy, own.did.requotes], [false, 1]);
  const other = pressing({ rows: rows(), firm, sim: () => refused('0x90b8ec18'), to: '0xbob' });
  assert.strictEqual(await other.run(), null); assert.match(other.did.said.at(-1), /^USDC could not be paid to 0xbob by any route/);
});
test('each kind of route has its own words for a receiver the token refuses, and they are all read as that', async () => {
  // (as mainnet answered on 2027-01-02, a swap to USDC paid to an address it refuses)
  const v4 = '0x90bfb865000000000000000000000000a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48a9059cbb' + '0'.repeat(56) + '80'.padStart(64, '0') + '140'.padStart(64, '0') + '84'.padStart(64, '0')
    + '08c379a0' + '20'.padStart(64, '0') + '25'.padStart(64, '0') + Buffer.from('Blacklistable: account is blacklisted').toString('hex').padEnd(184, '0') + '4'.padStart(64, '0') + 'f27f64e4'.padEnd(64, '0');
  const says = { a: refused('0x90b8ec18'), b: refused(v4) }, rows = () => [lane('a', 100000), lane('b', 99950), pool(99900)], firm = { a: 100000, b: 99950 };
  for (const [name, err] of [['a v2 pool', refused('0x08c379a0', 'execution reverted: UniswapV2: TRANSFER_FAILED')], ['a v3 pool', refused('0x08c379a0', 'execution reverted: TF')]]) {
    const t = pressing({ rows: rows(), firm, chain: [{ out: 99900n, min: 99501n }], sim: (id) => says[id] || err });
    assert.strictEqual(await t.run(), null, name); assert.match(t.did.said.at(-1), /^USDC could not be paid to your address by any route/, name); assert.deepStrictEqual(['a', 'b'].map(t.out), [false, false], name);
  }
  // a wrapped error that is not about the transfer, and the word for a token that could not be taken, are not it
  for (const err of [refused(v4.replace('f27f64e4', '486aa307')), refused('0x08c379a0', 'execution reverted: TransferHelper: TRANSFER_FROM_FAILED')]) {
    const t = pressing({ rows: rows(), firm, chain: [{ out: 99900n, min: 99501n }], sim: (id) => says[id] && id !== 'b' ? says[id] : err });
    assert.strictEqual(await t.run(), null); assert.match(t.did.said.at(-1), /^None of the routes/);
  }
});
test('one route stopped at handing it over is that route\'s own failure: another is taken, or it is said as before', async () => {
  const rows = () => [lane('a', 100000), lane('b', 99950)], firm = { a: 100000, b: 99950 };
  const t = pressing({ rows: rows(), firm, sim: (id) => (id === 'a' ? refused('0x90b8ec18') : true) });
  assert.strictEqual((await t.run()).via, 'b'); assert.deepStrictEqual(['a', 'b'].map(t.out), [true, false]);
  const mixed = pressing({ rows: rows(), firm, sim: (id) => refused(id === 'a' ? '0x90b8ec18' : '0x20768e08') });
  assert.strictEqual(await mixed.run(), null); assert.match(mixed.did.said.at(-1), /^None of the routes/); assert.deepStrictEqual(['a', 'b'].map(mixed.out), [true, true]);
  const alone = pressing({ rows: rows(), firm, sim: () => refused('0x90b8ec18'), hold: true });
  assert.strictEqual(await alone.run(), null); assert.match(alone.did.said.at(-1), /^USDC through a would fail, so nothing was sent/); assert.ok(alone.out('a'));
});
test('our own quote is sent as read while fresh, read again when it no longer runs, and only then left for another route', async () => {
  const fresh = pressing({ rows: [pool(100000), lane('b', 99950)] });
  assert.strictEqual((await fresh.run()).via, 'chain:100000'); assert.strictEqual(fresh.did.reads.length, 0);
  const moved = pressing({ rows: [pool(100000), lane('b', 99950)], sim: (id) => id !== 'chain:100000', chain: [{ out: 99980n, min: 99600n }] });
  assert.strictEqual((await moved.run()).via, 'chain:99980'); assert.deepStrictEqual(moved.did.firm, []);
  const gone = pressing({ rows: [pool(100000), lane('b', 99950)], sim: (id) => id !== 'chain:100000', chain: [null], firm: { b: 99940 } });
  assert.strictEqual((await gone.run()).via, 'b');
});
test('our own quote takes an aggregator\'s place only when its own minimum is no lower than the least shown', async () => {
  const rows = () => [lane('a', 100000), pool(99950)];
  const low = pressing({ rows: rows(), chain: [{ out: 99520n, min: 99022n }] });   // 99500 was shown: too little room to hold it to that
  assert.strictEqual(await low.run(), null); assert.deepStrictEqual(low.did.tried, []);
  const held = pressing({ rows: rows(), chain: [{ out: 99950n, min: 99450n }, { out: 99950n, min: 99501n }] });   // asked again at the slippage that leaves the minimum where it was
  assert.strictEqual((await held.run()).via, 'chain:99950'); assert.strictEqual(held.did.reads.length, 2); assert.ok(held.did.reads[1].slippageBps < 50);
});

// ── an address typed for a private swap is not paid in the open ──
function boxed({ able = true, on = true } = {}) {
  const it = { able, cleared: 0, sent: 0 }, S = {}, HOP = { on, to: '' };
  const box = { value: '', dispatchEvent: () => { it.sent++; HOP.to = HOP.on && it.able ? box.value : ''; } };
  const names = { HOP, S, $: () => box, hopAble: () => it.able, clearTo: () => { it.cleared++; box.value = ''; HOP.to = ''; }, Event: class {} };
  return { it, S, HOP, box, hopTo: new Function(...Object.keys(names), `${fn('hopTo')}; return hopTo;`)(...Object.values(names)), type: (v) => { box.value = v; box.dispatchEvent(); } };
}
test('an address typed for a private swap leaves the box with the switch, and with a pair that has to swap in public; it is back when the pair fits again', () => {
  const t = boxed(); t.type('0xfresh');
  t.hopTo(); assert.strictEqual(t.box.value, '0xfresh', 'the pair still fits');
  t.it.able = false; t.hopTo(); assert.strictEqual(t.box.value, '');
  t.it.able = true; t.hopTo(); assert.strictEqual(t.box.value, '0xfresh'); assert.strictEqual(t.S.toOpen, true);
  t.HOP.on = false; t.hopTo(); assert.strictEqual(t.box.value, ''); t.HOP.on = true; t.hopTo(); assert.strictEqual(t.box.value, '', 'switched off, it is forgotten');
});
test('an address typed for a public swap stays where it is', () => {
  const t = boxed({ on: false }); t.type('0xbob');
  t.HOP.on = true; t.hopTo(); t.it.able = false; t.hopTo(); t.HOP.on = false; t.hopTo();
  assert.deepStrictEqual([t.box.value, t.it.cleared], ['0xbob', 0]);
});
test('a private deposit clears the address box, a name typed stays on the private route, and a hop set to go by itself goes in a background tab', () => {
  assert.match(card, /^function clearTo\(\) \{.*HOP\.to = ''; \}$/m, 'whatever else empties the box forgets the address');
  const g = fn('hopGo'); assert.ok(g.indexOf('clearTo()') > g.indexOf('await h.start(') && g.indexOf('clearTo()') < g.indexOf('Deposit sent'));
  assert.match(/^const names = \(\) => [\s\S]*?\n\}\)/m.exec(card)[0], /walletRpcFetch\(1, \{ voice: i \+ 1, sensitive: \(\) => true \}\)/);
  assert.match(card, /setInterval\(\(\) => \{ if \(ROOT\.isConnected && \(!document\.hidden \|\| HOP\.all\?\.goes\(\)\)\) hopTick\(\); \}, 30e3\)/);
});

// ── the private swap's figure: asked once, again when a read fails in passing, and never dropped ──
function pricing(answers, offline = () => false) {
  const clock = { at: 1_000_000, timers: [] }, asked = [], painted = [], readied = [], W = { account: '0xabc' };
  const src = card.slice(card.indexOf('const HOP = {'), card.indexOf('const hopAble')) + card.slice(card.indexOf('const hopKey ='), card.indexOf('// Starfish\'s own mark'));
  const names = { W, wordsOf: (e) => e.message, offline, OFFLINE: 'You are offline.', S: { pay: 'eth', get: 'usdc' }, lc: (x) => x, HOP_COINS: { eth: 1 }, hopOut: () => ({}), hopUnits: () => clock.units ?? 5n, hopActive: () => true, paintQuote: () => painted.push(1),
    hopLoad: async () => ({ quote: (_f, units) => { asked.push(units); return answers.shift()(); } }), Date: { now: () => clock.at }, clearTimeout: (t) => { clock.timers = clock.timers.filter((x) => x !== t); },
    setTimeout: (f, ms) => { const t = { f, at: clock.at + ms, ms }; if (ms < 20_000) clock.timers.push(t); return t; } };
  const it = new Function(...Object.keys(names), `${src}; return { HOP, hopPrice, hopNow, hopReady };`)(...Object.values(names)); it.HOP.all = { ready: () => { readied.push(W.account); } };
  const settle = async () => { for (let i = 0; i < 12; i++) await null; };
  return { ...it, W, asked, painted, readied, clock, settle, run: async (ms) => { clock.at += ms; const due = clock.timers.filter((t) => t.at <= clock.at); clock.timers = clock.timers.filter((t) => t.at > clock.at); for (const t of due) t.f(); await settle(); } };
}
const figure = (about) => async () => ({ about, floor: about - 1n }), broke = async () => { throw Object.assign(new Error('The Starfish fees could not be read just now.'), { again: true }); };
test('a private figure is asked a moment after typing, at once otherwise, and painted again and again costs nothing more', async () => {
  const t = pricing([figure(100n), figure(200n)]);
  t.hopPrice(); t.hopPrice(); assert.strictEqual(t.asked.length, 0, 'still typing');
  await t.run(250); t.hopPrice(); assert.deepStrictEqual([t.asked.length, t.hopNow()?.about], [1, 100n]);
  t.clock.units = 6n; t.hopPrice(); assert.strictEqual(t.hopNow(), null, 'another amount has no figure yet');
  t.hopPrice(true); await t.settle(); assert.deepStrictEqual([t.asked.length, t.hopNow()?.about], [2, 200n], 'a pick does not wait');
  await t.run(250); assert.strictEqual(t.asked.length, 2, 'and the wait it replaced asks nothing');
});
test('a read that fails in passing is made again twice before a word is said of it, and then can be pressed again', async () => {
  const t = pricing([broke, broke, broke, figure(7n)]);
  t.hopPrice(true); await t.settle(); assert.deepStrictEqual([t.asked.length, t.hopNow()], [1, null], 'the card still says it is reading');
  await t.run(1500); await t.run(3000); assert.strictEqual(t.asked.length, 3);
  assert.ok(t.hopNow()?.again && /could not be read/.test(t.hopNow().err));
  Object.assign(t.HOP, { asked: '', tries: 0 }); t.hopPrice(true); await t.settle(); assert.strictEqual(t.hopNow()?.about, 7n);
});
test('with no connection that is said at once: asking twice more would only find the same', async () => {
  let off = true; const t = pricing([broke, figure(7n)], () => off);
  t.hopPrice(true); await t.settle(); assert.deepStrictEqual([t.asked.length, t.hopNow()?.err, t.hopNow()?.again], [1, 'You are offline.', true]);
  await t.run(10_000); assert.strictEqual(t.asked.length, 1);
  off = false; Object.assign(t.HOP, { at: 0, tries: 0 }); t.hopPrice(true); await t.settle(); assert.strictEqual(t.hopNow()?.about, 7n, 'and priced as the connection is back');
});
test('once there is a private figure to press for, what the press waits for is read: not for a refusal, nor for nobody, and again as a wallet connects', async () => {
  const no = async () => { throw new Error('That is too little: the fees come to 0.02 ETH right now.'); }, t = pricing([no, figure(7n)]);
  t.hopPrice(true); await t.settle(); await t.run(800); assert.deepStrictEqual([!!t.hopNow().err, t.readied], [true, []]);
  t.W.account = ''; t.clock.units = 6n; t.hopPrice(true); await t.settle(); await t.run(800); assert.deepStrictEqual([t.hopNow()?.about, t.readied], [7n, []]);
  t.W.account = '0xabc'; t.hopReady(); assert.deepStrictEqual(t.readied, ['0xabc']);
  const s = pricing([figure(7n), figure(8n)]); s.hopPrice(true); await s.settle(); s.clock.units = 7n; s.hopPrice(); await s.run(250); assert.deepStrictEqual([s.hopNow()?.about, s.readied.length], [8n, 0]);
  await s.run(550); assert.strictEqual(s.readied.length, 1, 'a moment after the figure it is for'); s.clock.units = 8n; await s.run(250); assert.strictEqual(s.readied.length, 1, 'another amount was typed since');
  assert.match(card, /^function walletChanged\(\) \{.* hopReady\(\);/m);
});
test('a figure on screen outlives a refresh that fails, and an answer of no replaces it', async () => {
  const no = async () => { throw new Error('The USDC pools are too thin for this much. Try less.'); };
  const t = pricing([figure(9n), broke, broke, broke, no]);
  t.hopPrice(true); await t.settle();
  await t.run(61_000); t.hopPrice(true); await t.settle(); await t.run(1500); await t.run(3000);
  assert.deepStrictEqual([t.asked.length, t.hopNow()?.about], [4, 9n], 'kept, as the press reads it all again');
  await t.run(61_000); t.hopPrice(true); await t.settle(); assert.ok(/too thin/.test(t.hopNow().err) && !t.hopNow().again);
});

// ── what is shown while the quotes come in ──
const orderOf = (netOf) => new Function('netOf', `${card.slice(card.indexOf('const sure = '), card.indexOf('\n}\n', card.indexOf('function inOrder(')) + 3)}; return inOrder;`)(netOf);
async function shown({ solver, scan, market, ran = true }) {
  const S = { seq: 1, pay: 'p', get: 'g', slip: 50, amt: '1', q: { busy: true, est: null } }, seen = [], see = () => seen.push(S.q.busy ? `~${S.q.est}` : S.q.rows.map((r) => Number(r.out)).join());   // (~: what stands in for a price)
  const names = { lost: 0, notRead: Error, RATES: new Map(), picked: (q) => q.rows[0], S, W: {}, kindOf: () => 'agg', tokenOf: () => ({ dec: 18, sym: 'X' }), laterOn: () => false, isEth: () => false, recipient: () => null, now: () => 0, paint: see, paintQuote: see, aheadSoon: () => {}, modsSoon: () => {}, quoteCut: new AbortController(),
    PREVIEW: '0x1', askable: () => true, watched: (v) => v, honest: (r) => Object.assign(r, { ran }), sure: (r) => !r.sv || !!r.ran, inOrder: orderOf((r) => Number(r.out)), tryRoutes: () => ({ look() {}, busy: () => 0 }), document: { hidden: false }, gasPrice: () => 1n, netOf: (r) => Number(r.out), vsMarket: (_q, r) => market(Number(r.out)), GATE: -0.1, within: (p) => p, chainDeadline: () => 1, ethCall: null, GAS: {},
    SV: { SOLVERS: [{ id: 's', name: 'S' }], priceOf: solver }, A: { bestRoute: scan } };
  await new Function(...Object.keys(names), `${PICK}${fn('quote')}; return quote(1, 10n ** 18n);`)(...Object.values(names));
  return seen;
}
test('a first answer far under the market waits for the others; a fair one is shown at once, and a poor one is when it is all there is', async () => {
  const market = (out) => out / 1000 - 1, tick = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms)), route = (out) => ({ out, min: out, name: 'pool', kind: 'single' });
  const scan = (first, last) => async ({ onRoute }) => { onRoute(route(first)); return tick(10, last && route(last)); }, solver = (out) => () => tick(25, out ? { id: 's', name: 'S', out } : null);
  assert.deepStrictEqual(await shown({ market, scan: scan(15n, 990n), solver: solver(995n) }), ['990', '995,990'], 'the 15 never shows');
  assert.deepStrictEqual(await shown({ market, scan: scan(980n, 990n), solver: solver(995n) }), ['980', '990', '995,990']);
  const late = async ({ onRoute }) => { await tick(60); onRoute(route(990n)); return route(990n); };
  assert.deepStrictEqual(await shown({ market, scan: late, solver: solver(995n), ran: false }), ['~995', '990,995', '990,995'], 'a price nobody has run stands in until the one read from the chain is there, and does not go before it');
  assert.deepStrictEqual(await shown({ market, scan: async () => { await tick(60); return null; }, solver: solver(995n), ran: false }), ['~995', '995'], 'and is shown when there is none');
  assert.deepStrictEqual(await shown({ market, scan: scan(15n, 15n), solver: solver(0n) }), ['15'], 'once, when nothing better came: the card asks before it is pressed');
  assert.deepStrictEqual(await shown({ market: () => null, scan: scan(15n, 20n), solver: solver(0n) }), ['15', '20', '20'], 'a token with no price to compare is shown as it comes');
});

// ── a route picked by hand ──
test('a route picked by hand is the one shown once it is in; until then the best so far stands in, and is not kept for having been first', () => {
  const S = { hold: true, want: 'b', pick: 'b' }, pickFrom = new Function('S', `${PICK}return pickFrom;`)(S), row = (k, best = false) => ({ k, best }), after = (...rows) => { pickFrom(rows); return S.pick; };
  // (another amount is typed: the chain's own answer is in first, as ever)
  assert.strictEqual(after(row('chain', true)), 'chain'); assert.strictEqual(after(row('a', true), row('chain')), 'a', 'a better one takes its place'); assert.strictEqual(after(row('a', true), row('b'), row('chain')), 'b', 'the one picked');
  assert.strictEqual(after(row('a', true), row('chain')), 'a', 'it has no route for this amount'); assert.strictEqual(after(row('a', true), row('b')), 'b', 'and is back when it has');
  S.hold = false; assert.strictEqual(after(row('a', true), row('b')), 'a', 'none picked'); assert.strictEqual(after(), null); pickFrom(undefined); assert.strictEqual(S.pick, null);
  assert.match(card, /S\.pick = S\.want = b\.dataset\.route; S\.hold = true;/, 'a press on a row'); assert.match(fn('go'), /hold: S\.hold && r\.k === S\.want/, 'only the one picked is held to at the press');
  assert.strictEqual(card.match(/S\.pick = /g).length - card.match(/S\.pick = null/g).length, 3, 'the pick is set where routes come in, where a row is pressed, and where a press goes on to the next route: nowhere else');
});

// ── a press is for what the card shows ──
// the top of go(): what a press does before it sends anything. `label`: what the button says; `amt`: what is on the card, where the price is for 2
async function top({ label = 'Buy X', amt = '2', get = 'cbtc', account = 'me' } = {}) {
  const did = [], S = { amt, pay: 'eth', get, busy: false, q: { wei: 2n, rows: [{ k: 'a' }] } }, body = fn('go'), to = body.indexOf('  if (PENDING)');
  const names = { S, W: { account }, H: { connect: async () => { did.push('connect'); } }, $: () => ({ dataset: {}, textContent: label }), unconfirmed: () => false, moveOf: () => null, exiting: () => false, picked: () => S.q.rows[0], isEth: () => true, kindOf: () => 'agg', hopActive: () => false, laterOn: () => false,
    mintAlt: () => (S.get === 'cbtc' ? ['Mint cBTC 1:1 instead', '/vault/#btc'] : null), location: { set href(x) { did.push(x); } }, parseUnits: (a) => (a ? BigInt(a) : null), tokenOf: () => ({ dec: 0 }), requote: (now_) => did.push(`read ${now_}`), privateGo: () => did.push('private') };
  await new Function('did', ...Object.keys(names), `${body.slice(0, to)}did.push('goes on'); }; return go();`)(did, ...Object.values(names));
  return did;
}
test('a press does what its button says: cBTC is minted only when the button says so, and a wallet is connected when it says that', async () => {
  assert.deepStrictEqual(await top({ label: 'Mint cBTC 1:1 instead' }), ['/vault/#btc']);
  assert.deepStrictEqual(await top({ label: 'Connect wallet', account: null }), ['connect'], 'also while the price is far off the market');
  assert.deepStrictEqual(await top(), ['goes on']);
  assert.match(fn('go'), /mintAlt\(\)\[0\]/); assert.match(card, /const gateButton = \(\) => \{ const a = mintAlt\(\); return a \? \[a\[0\], true/, 'the two go by the same words');
});
test('a price for another amount than the one on the card is read again, never sent', async () => {
  assert.deepStrictEqual(await top({ amt: '3' }), ['read true']); assert.deepStrictEqual(await top({ amt: '' }), ['read true']); assert.deepStrictEqual(await top({ amt: '2' }), ['goes on']);
});

// ── Max, and the switch ──
test('a Max stays a Max when the switch is turned, and keeps what the private button asks for', () => {
  const src = /const keep = ([^;]+), left = /.exec(card)[1], G = 10n ** 14n, keep = (hop) => new Function('isEth', 'S', 'gasKeep', 'hopActive', 'tipKeep', 'relayKeep', `return ${src};`)(() => true, { at: {} }, () => G, () => hop, () => 0n, 0n);
  assert.match(fn('button'), /need = hopUnits\(\) \* 10n \*\* 10n \+ \(isEth\(S\.pay\) \? 2n \* gasKeep\(\) : 0n\)/); assert.ok(keep(true) > 2n * G); assert.strictEqual(keep(false), (G * 3n) / 2n);
  for (const [name, eth, amt, maxed, clicks] of [['Max in ETH', true, '1.9', '1.9', 1], ['typed over', true, '1.5', '1.9', 0], ['a token', false, '1.9', '1.9', 0], ['nothing typed', true, '', '', 0]]) {
    const S = { amt, maxed, q: null }, did = { max: 0, read: 0 }, names = { S, HOP: {}, LATER: {}, hopAble: () => true, picked: () => null, hopTo: () => {}, isEth: () => eth, changed: () => {}, paint: () => {}, requote: () => { did.read++; }, $: (x) => { assert.strictEqual(x, '#max'); return { click: () => { did.max++; } }; } };
    const turn = new Function(...Object.keys(names), `${fn('hopSetOn')}; return hopSetOn;`)(...Object.values(names)); turn(true); turn(false);
    assert.deepStrictEqual(did, { max: clicks * 2, read: amt ? 2 : 0 }, name);
  }
});

// ── what stands in for a price until it is in ──
test('while a price is read, the last one stands in, taken to the amount typed: also when another is typed before it is in', () => {
  const S = { amt: '', pay: 'p', get: 'g', seq: 0, q: { wei: 100n, rows: [{ out: 1600n }] } }, off = () => false;
  const names = { S, qTimer: 0, clearTimeout: () => {}, setTimeout: () => 1, hopDefault: off, syncMove: () => null, H: {}, quoteCut: new AbortController(), hopActive: off, exiting: off, paint: () => {}, paintQuote: () => {}, tokenOf: () => ({ dec: 0 }), parseUnits: (a) => BigInt(a || 0), picked: (q) => q.rows?.[0], quote: () => {}, now: () => 0, errWords: String, RATES: new Map() };
  const requote = new Function(...Object.keys(names), `${fn('requote')}; return requote;`)(...Object.values(names)), typed = (amt) => { S.amt = amt; requote(); return S.q && [S.q.busy, S.q.est]; };
  assert.deepStrictEqual(typed('1'), [true, 16n]); assert.deepStrictEqual(typed('15'), [true, 240n], 'not what it was for 1'); assert.deepStrictEqual(typed('150'), [true, 2400n]);
  assert.strictEqual(typed(''), null); assert.deepStrictEqual(typed('2'), [true, null], 'nothing to go by');
  names.RATES.set('p>g', [1600n, 100n, Date.now() - 60e3]); typed(''); assert.deepStrictEqual(typed('3'), [true, 48n], 'emptied and typed in again: what the pair paid a minute ago');
  names.RATES.set('p>g', [1600n, 100n, Date.now() - 660e3]); typed(''); assert.deepStrictEqual(typed('3'), [true, null], 'eleven minutes is too old to go by');
});

// ── what stands in for a private price until it is in ──
test('another amount shows at once what the last private price makes of it, after the fees; the switch starts from the public figure', () => {
  const S = { pay: 'eth', get: 'dai', q: null }, HOP = { on: false, last: null, q: null }, src = `${card.slice(card.indexOf('const hopPair = '), card.indexOf('// Starfish\'s own mark'))}${fn('hopSetOn')}; return { hopGuess, hopSetOn };`;
  const worth = { eth: 1500, usdc: 1 }, usdOf = (k, wei) => (worth[k] ? (Number(wei) / 10 ** dec(k)) * worth[k] : null), dec = (k) => (k === 'usdc' ? 6 : 18);
  const names = { S, HOP, usdOf, tokenOf: (k) => ({ dec: dec(k) }), hopAble: () => true, picked: (q) => q.rows[0], hopTo: () => {}, LATER: {}, isEth: () => false, changed: () => {}, paint: () => {}, requote: () => {} }, { hopGuess, hopSetOn } = new Function(...Object.keys(names), src)(...Object.values(names));
  assert.strictEqual(hopGuess(5n), 0n, 'nothing to go by: no figure of this pair, and no price of what is received');
  S.q = { wei: 2n * 10n ** 18n, rows: [{ out: 3200n }] }; hopSetOn(true);
  assert.strictEqual(hopGuess(200_000_000n), 3200n); assert.strictEqual(hopGuess(100_000_000n), 1600n);
  HOP.last = { pair: 'eth:dai', about: 1900n, fees: 5_000_000n, net: 95_000_000n };   // 1 ETH, 0.05 of it in fees
  assert.strictEqual(hopGuess(100_000_000n), 1900n); assert.strictEqual(hopGuess(200_000_000n), 3900n, 'the fees are flat, so twice the amount is more than twice'); assert.strictEqual(hopGuess(4_000_000n), 0n, 'all of it fees');
  hopSetOn(false); hopSetOn(true); assert.strictEqual(hopGuess(100_000_000n), 1900n, 'a private figure is not given up for a public one');
  // another coin received: what the two are worth, after the last fees known of the coin paid
  S.get = 'usdc'; assert.strictEqual(hopGuess(100_000_000n), 1_425_000_000n, '0.95 ETH of it, at 1,500 dollars'); assert.strictEqual(hopGuess(4_000_000n), 0n, 'all of it fees'); assert.strictEqual(hopGuess(0n), 0n);
  S.get = 'link'; assert.strictEqual(hopGuess(100_000_000n), 0n, 'a coin with no price of its own has no stand-in');
  S.get = 'usdc'; HOP.last = null; assert.strictEqual(hopGuess(100_000_000n), 1_500_000_000n, 'a link opened on it: no fees known yet');
  HOP.last = { pair: 'dai:eth', about: 1n, fees: 99n * 10n ** 8n, net: 1n }; assert.strictEqual(hopGuess(100_000_000n), 1_500_000_000n, 'the fees of another coin are not this one\'s');
});

// ── which aggregators a quote asks ──
function aggregators() {
  const clock = { at: 5_000_000 }, S = { pay: 'eth', get: 'dai' }, src = card.slice(card.indexOf('const AVOID = new Map()'), card.indexOf('});\n', card.indexOf('const watched = ')) + 4);
  return { clock, S, ...new Function('Date', 'S', 'lc', `${src}; return { askable, watched, shun };`)({ now: () => clock.at }, S, (x) => String(x).toLowerCase()) };
}
test('KyberSwap is asked three prices a minute, so the press has the fourth; the others are not counted', () => {
  const { askable, clock } = aggregators(), kyber = { id: 'kyber' }, other = { id: '0x' };
  assert.deepStrictEqual([1, 2, 3, 4, 5].map(() => askable(kyber)), [true, true, true, false, false]);
  assert.ok([1, 2, 3, 4, 5].every(() => askable(other)));
  clock.at += 61_000; assert.strictEqual(askable(kyber), true, 'a minute later it is asked again');
});
test('an aggregator whose route failed for one pair is left out of that pair for five minutes, and still asked about the others', () => {
  const { askable, shun, S, clock } = aggregators();
  shun('0x', 'ETH', 'dai');
  assert.deepStrictEqual([askable({ id: '0x' }), askable({ id: '1inch' })], [false, true]);
  S.get = 'usdc'; assert.ok(askable({ id: '0x' }), 'another pair');
  S.get = 'dai'; clock.at += 301_000; assert.ok(askable({ id: '0x' }), 'five minutes later');
});
test('an aggregator that says it is busy, or KyberSwap when it drops a request, rests for a minute and is not asked again at once', async () => {
  for (const [id, error, rests] of [['0x', 'busy 429', true], ['kyber', 'Failed to fetch', true], ['0x', 'busy 503', false], ['0x', 'Failed to fetch', false]]) {
    const { askable, watched, clock } = aggregators(); let calls = 0;
    const v = watched({ id, price: async () => { calls++; throw new Error(error); } });
    await assert.rejects(v.price({}, new AbortController().signal));
    await v.price({}, new AbortController().signal).catch(() => {});
    assert.deepStrictEqual([calls, askable({ id })], [rests ? 1 : 2, !rests], `${id}: ${error}`);
    clock.at += 61_000; assert.ok(askable({ id }));
  }
});
test('a price let go because the amount changed is no reason to rest', async () => {
  const { askable, watched } = aggregators(), cut = new AbortController(); cut.abort();
  await assert.rejects(watched({ id: 'kyber', price: async () => { throw new Error('aborted'); } }).price({}, cut.signal));
  assert.ok(askable({ id: 'kyber' }));
});

// ── a press is built and sent with the slippage that stood when it was pressed ──
test('go() keeps the slippage with the press and the swap is built with that, not the card\'s slippage after the awaits', () => {
  const go = fn('go'), prepare = fn('prepare');
  assert.match(go, /slip: S\.slip/, 'kept at the press');
  assert.ok(!/S\.slip/.test(prepare), 'prepare() builds with the press\'s');
  assert.ok(/P\.slip/.test(prepare));
  assert.ok(!/S\.slip/.test(fn('prepareAgg')) && /P\.slip/.test(fn('prepareAgg')), 'and so does the public swap');
});

test('the wallet into a private balance, the private deposit and its relayed way in, and the swap out send with the slippage pressed', () => {
  for (const [name, captures] of [['walletIntoGo', 1], ['laterGo', 1], ['laterSwap', 1]]) {
    const body = fn(name);
    assert.strictEqual((body.match(/S\.slip/g) || []).length, captures, `${name}: S.slip is read once, at the press`);
    assert.match(body, /const [^;]*\bslip = S\.slip/, `${name}: and kept`);
  }
  for (const name of ['relayStart', 'relayFund', 'relayFundRun']) assert.ok(!/S\.slip/.test(fn(name)), `${name} does not read the card's slippage`);
  assert.match(fn('relayFundRun'), /\{ from, q, v, tin, pt, fees, slip \}/, 'the relayed deposit is given the pressed slippage');
  assert.match(fn('laterGo'), /relayStart\(lt, \{[^}]*\bslip\b[^}]*\}\)/, 'and laterGo gives it');
  assert.match(fn('relayStart'), /relayFund\(lt, box, \{[^}]*\bslip\b[^}]*\}\)/);
});

// ── a stopped swap's deposit box ──
test('a stopped relayed deposit offers to send its box back only while the box holds something and its deadline has passed', () => {
  const steps = fn('paintSteps');
  const m = steps.match(/const bx = BOXES\[p\.id\], back = ([^\n]*)\n\s*\? `([^\n]*)` : '';/);
  assert.ok(m, 'the button is drawn from the box that was read');
  assert.match(m[1], /stopped && p\.boxed && p\.boxIntent/, 'a stopped relayed deposit that kept its intent');
  assert.match(m[1], /!p\.reclaimedAt/, 'not one already sent back');
  assert.match(m[1], /bx\?\.wei > 0n/, 'the box holds something');
  assert.match(m[1], /chainNow\(\) > Number\(p\.boxIntent\.deadline\)/, 'and its deadline has passed by the chain\'s clock');
  assert.match(m[2], /data-later-reclaim="\$\{id\}"/);
  assert.match(m[2], /an address only your key controls/, 'it says where the money goes');
  assert.match(m[2], /Your wallet pays the gas/, 'and who pays');
  assert.match(steps, /\$\{note\}\$\{back\}<\/section>/, 'under the note that says why it stopped');
  assert.match(steps, /p\.state === 'stopped' && p\.boxed && p\.box && p\.boxIntent && !p\.reclaimedAt && !BOXES\[p\.id\]\?\.busy/, 'what the box holds is read for it');
});

test('the press reads the plan afresh, sends from the connected wallet, tells the result, and is routed from the steps', () => {
  const go = fn('laterReclaim');
  assert.match(go, /p\.state !== 'stopped'/);
  assert.match(go, /\.reclaimBox\(p,/);
  assert.match(go, /pageSigner\.pin = W\.account/, 'the account pressed for is the account that sends');
  assert.match(go, /Sent back\./, 'the result is told');
  assert.match(go, /UserStopped/, 'and a no is not an error');
  assert.match(fn('stepsClick'), /data-later-reclaim[\s\S]*laterReclaim\(rb\.dataset\.laterReclaim\)/);
});

test('removing a stopped swap whose deposit box may still hold ETH asks first, and says what is lost', () => {
  assert.match(card, /held \|\| \(stopped && p\.boxed && p\.boxIntent && !p\.reclaimedAt\) \? ' data-ask="1"' : ''\} aria-label="Remove"/, 'the x asks, as it does of a swap whose last step is still to be made');
  assert.match(card, /pl\?\.boxed && pl\.boxIntent && !pl\.reclaimedAt && pl\.state === 'stopped' \? 'Remove this swap\? Its deposit box may still hold ETH/, 'and the question names the box');
  assert.match(card, /pl\?\.state === 'held' \? \(pl\.shieldTx \? 'Remove this swap\? What it bought is in your private balance and has not been sent on yet[^']*' : 'Remove this swap\? What it bought is at your key’s own address and is not private yet/, 'or the step');
});

test('a deposit declined after USDT\'s allowance was reset to zero says so, not "nothing was sent"', () => {
  const go = fn('laterGo');
  assert.match(go, /stopped \? \(e\?\.zeroed \? `Your \$\{esc\(e\.zeroed\)\} allowance was set to zero; nothing else was sent\.` : 'Nothing was sent\.'\)/);
});

// ── Keep ready is offered only while one note can be cut ──
// Each size is cut from ONE free tETH note that holds more than it and the stage's fee (private.js stageSizes), so a balance of small notes, whatever it totals, has nothing to keep ready,
// and a note only just over the size cannot pay the fee. `need` is what the stage module says a note must hold (undefined: not read yet).
test('Keep ready is offered when one note holds more than a size not kept ready and its fee, not when the balance is in small notes', () => {
  const make = (notes, { held = true, need = () => undefined } = {}) => new Function('IDS', 'PK', 'PV', 'paint', `${fn('keepable')}; return keepable;`)({ ceth: '0xid' }, { teth: 'ceth' },
    { held: held ? {} : null, of: () => ({ notes: notes.map((value) => ({ value })) }), stageNeed: need }, () => {});
  const sizes = [1000000n, 10000000n];                                          // 0.01 and 0.1 tETH, in the pool's 8 decimals
  assert.strictEqual(make([500000n, 510000n])(sizes), false, '0.0101 tETH as two notes: none holds 0.01');
  assert.strictEqual(make([1010000n])(sizes), true, 'one 0.0101 note holds 0.01 and a little over (the fee not read yet)');
  assert.strictEqual(make([1000000n])(sizes), false, 'a note of exactly the size leaves nothing for the fee');
  assert.strictEqual(make([1010000n])([10000000n]), false, 'only 0.1 is missing and the note is smaller');
  assert.strictEqual(make([25000000n])([10000000n]), true);
  assert.strictEqual(make([25000000n])([]), false, 'every size is kept ready already');
  assert.strictEqual(make([25000000n], { held: false })(sizes), false, 'nothing is offered before the notes are read');
  assert.strictEqual(make([])(sizes), false, 'or with no note');
  // the fee read: a note must hold more than the size and the fee
  const fee = (u) => (u === 1000000n ? 1030000n : 10030000n);
  assert.strictEqual(make([1010000n], { need: fee })(sizes), false, 'a 0.0101 note is over 0.01 but not over it and the fee');
  assert.strictEqual(make([1100000n], { need: fee })(sizes), true, 'a note over the size and the fee');
  assert.strictEqual(make([1010000n, 25000000n], { need: fee })([1000000n]), true, 'a larger note elsewhere pays it');
  assert.strictEqual(make([25000000n], { need: () => null })(sizes), false, 'a size the stage cannot price is not offered');
});

test('a Keep ready that staged nothing says which of the two it was', () => {
  const go = fn('stageGo');
  assert.match(go, /no single tETH note holds a size and its fee/, 'a balance of small notes is said');
  assert.match(go, /Each size is cut from one note, and notes are not joined/);
  assert.match(go, /if \(n \|\| !left\.length\) say\('Kept ready\./, 'every size already staged is not an error');
});

test('the stage module prices a size and private.js cuts from a note over it and its fee', async () => {
  const stage = readFileSync(new URL('../dapp/confidential-stage.js', import.meta.url), 'utf8'), priv = readFileSync(new URL('../dapp/swap/private.js', import.meta.url), 'utf8');
  assert.match(stage, /async function stageNeed\(units\) \{\s*const part = sizeFor\(BigInt\(units\), await stageFee\('sendunwrap'\)\);\s*return part \? part\.amount : null;/, 'the size and the partial unwrap\'s fee, as buildStage sizes it');
  assert.match(stage, /return \{ stageFee, stageNeed,/, 'and the stage hands it out');
  assert.match(priv, /filter\(\(x\) => BigInt\(x\.value\) > \(need \?\? units\)\)/, 'stageSizes cuts from a note over the size and its fee, so it never picks one only just over');
  assert.match(priv, /stagedSizes, stageNeed, stageSizes,/, 'and the card can read it');
});

// ── a swap to an address is two jobs: each is named for what it is, and a payout that did not start is kept ──
// (22 Nov 2026: the swap's Activity row, "Swap 100 TAC for ETH to 0x…", read Done once its job settled; the payout it named had not run and the tETH waited in the sender's own private balance.)
function payouts({ store = {}, clock = { t: 1800000000 } } = {}) {
  const src = card.slice(card.indexOf('const PAYOUTS_KEY'), card.indexOf('function payoutRun('));
  assert.ok(src.includes('function payoutLine('), 'the payout store and its line are one block of card.js');
  const ls = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const make = new Function('localStorage', 'now', 'lc', 'tidy', 'plain', 'esc', 'shortAddr', 'R', `${src}; return { readPayouts, savePayout, putPayout, dropPayout, paidPayout, payoutLine, payoutAmt, payoutAuto, payoutHeld };`);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return { store, clock, ...make(ls, () => clock.t, (x) => String(x).toLowerCase(), (s) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''), (v, d) => (Number(v) / 10 ** d).toFixed(d), esc, (a) => `${a.slice(0, 6)}…${a.slice(-4)}`, { ZERO: ETH_ }) };
}
const ADDR1 = '0x' + 'a1'.repeat(20), ADDR2 = '0x' + 'b2'.repeat(20), USDC_ = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ETH_ = '0x0000000000000000000000000000000000000000';
const rec = (o = {}) => ({ id: '0xleaf1', to: ADDR1, get: ETH_, sym: 'ETH', value: '6220000', leaf: '0xaa01', at: 1800000000, ...o });

test('a payout that did not start is kept, newest first, one to a note, and read back', () => {
  const p = payouts();
  assert.deepStrictEqual(p.readPayouts(), []);
  p.savePayout(rec({ id: 'a' })); p.savePayout(rec({ id: 'b', to: ADDR2 })); p.savePayout(rec({ id: 'a', value: '7' }));
  assert.deepStrictEqual(p.readPayouts().map((x) => [x.id, x.value]), [['a', '7'], ['b', '6220000']], 'the same note is one record, the latest');
  for (const id of ['c', 'd', 'e']) p.savePayout(rec({ id }));
  assert.strictEqual(p.readPayouts().length, 4, 'at most four are kept');
});

test('a kept payout is dropped after a week, and an entry that is not one is ignored', () => {
  const p = payouts();
  p.store['tacit-swap-payouts-v1'] = JSON.stringify([rec({ id: 'ok' }), rec({ id: 'x', to: '0xnope' }), rec({ id: 'y', at: 'now' }), rec({ id: 'z', value: '1e5' }), { id: 'w' }, null, rec({ id: 'old', at: 1800000000 - 8 * 86400 })]);
  assert.deepStrictEqual(p.readPayouts().map((x) => x.id), ['ok']);
  p.clock.t += 7 * 86400 + 1;
  assert.deepStrictEqual(p.readPayouts(), [], 'a note kept past a week is not asked about for ever');
  p.store['tacit-swap-payouts-v1'] = '{not json';
  assert.deepStrictEqual(p.readPayouts(), []);
});

// (A payment that worked used to drop every one kept for the same address and coin: 100 TAC's payout, promised "by itself in a minute", was forgotten when 50 TAC was paid to the same person.)
test('a payment that went through drops its own record, and what another swap left for the same address stays', () => {
  const TO = ADDR1.toUpperCase().replace('0X', '0x'), ids = (p) => p.readPayouts().map((x) => x.id).sort(), P = { pub: '02' + 'ab'.repeat(32) };
  const p = payouts();
  p.savePayout(rec({ id: 'hundred', was: '0xtac:100', ...P })); p.savePayout(rec({ id: 'fifty', value: '3110000', was: '0xtac:50', ...P })); p.savePayout(rec({ id: 'usdc', get: USDC_ })); p.savePayout(rec({ id: 'other', to: ADDR2 }));
  p.paidPayout({ to: TO, get: ETH_, leaf: 'fifty', units: null, was: '0xtac:50' });
  assert.deepStrictEqual(ids(p), ['hundred', 'other', 'usdc'], 'its own coin’s record goes, and no other');
  assert.strictEqual(p.payoutAuto(p.readPayouts().find((x) => x.id === 'hundred')), true, 'the other payment still goes on by itself');
  // paid by hand with the tETH that was waiting: the one of that amount, one only
  p.savePayout(rec({ id: 'twin', was: '0xtac:99', ...P }));
  p.paidPayout({ to: TO, get: ETH_, units: 6220000n, was: 'teth:6220000' });
  assert.deepStrictEqual(ids(p), ['hundred', 'other', 'usdc'], 'the first of that amount');
  p.paidPayout({ to: TO, get: ETH_, units: 999n, was: 'teth:999' });
  assert.deepStrictEqual(ids(p), ['hundred', 'other', 'usdc'], 'another amount pays none of them');
  p.dropPayout('usdc');
  assert.deepStrictEqual(ids(p), ['hundred', 'other']);
});

test('the same payment asked for twice, the first still under way: once the second went through, the first is asked about and never made by itself', () => {
  const p = payouts(), pub = '02' + 'ab'.repeat(32);
  p.savePayout(rec({ id: 'first', value: null, seen: false, pub, was: '0xtac:100' }));
  p.paidPayout({ to: ADDR1, get: ETH_, leaf: 'second', units: null, was: '0xtac:100' });
  const [x] = p.readPayouts();
  assert.deepStrictEqual({ id: x.id, hold: x.hold, auto: p.payoutAuto(x), held: p.payoutHeld(x) }, { id: 'first', hold: true, auto: false, held: true });
  p.putPayout('first', { seen: true, value: '6220000' });
  assert.strictEqual(p.payoutHeld(p.readPayouts()[0]), false, 'once its coin has shown there is nothing left to look for');
  assert.match(p.payoutLine(p.readPayouts()[0]), /0\.0622 tETH from your swap is in your private balance, not lost, but it was not sent to 0xa1a1…a1a1 yet\. <button/, 'and the line leaves it to the person');
});

test('the line says what is kept and where it was going, with the two buttons', () => {
  const p = payouts();
  const line = p.payoutLine(rec({ id: '0xleaf1' }));
  assert.match(line, /0\.0622 tETH from your swap is in your private balance, not lost, but it was not sent to 0xa1a1…a1a1 yet/);
  assert.match(line, /data-payout-run="0xleaf1"/); assert.match(line, /data-payout-drop="0xleaf1"/);
  assert.match(p.payoutLine(rec({ value: null })), /^The tETH from your swap is in your private balance/, 'a note not known yet is still said');
  assert.ok(!p.payoutLine(rec({ id: '"><img src=x>' })).includes('<img'), 'an id is escaped');
  assert.strictEqual(p.payoutAmt(rec({ value: '6220000' })), '0.0622'); assert.strictEqual(p.payoutAmt(rec({ value: null })), '');
});

test('the swap to an address names each job: the swap for tETH with no address, the payout by what it pays', () => {
  const go = fn('privateGo');
  assert.match(go, /routeLabel: `Swap \$\{what\} for tETH privately`/, 'step one is a swap to tETH, not "to 0x…"');
  assert.match(go, /exitLabel: \(wei\) => \(eth \? `Send \$\{tidy\(amtFmt\(wei, 18\)\)\} ETH to \$\{whoTo\}`/, 'step two is the payout, named for its amount and its address');
});

test('a payout that did not start is kept when the swap says its tETH is waiting, and dropped when one goes through', () => {
  const go = fn('privateGo');
  assert.match(go, /const rec = \(leaf, x\) => \(\{ id: leaf, to: lc\(to\), get: tokenOut,/);
  assert.match(go, /plan\.onLeaf = \(leaf\) => \{[^\n]*savePayout\(rec\(leaf, \{ value: null, seen: false \}\)\); \};\s*let res;\s*try \{ res = await pv\.swapOut\(plan/, 'noted before anything is sent');
  assert.match(go, /if \(e\?\.left\?\.leaf\) \{\s*savePayout\(rec\(e\.left\.leaf, \{ value: e\.left\.value, seen: e\.left\.seen, min: e\.left\.min \}\)\);/);
  assert.match(go, /else if \(noted && e\?\.pending\) \{[^\n]*\n\s*if \(e\.paying\) putPayout\(noted, \{ seen: true, run: now\(\) \}\);\s*payoutSoon\(PAYOUT_WAIT\[0\]\);\s*\} else if \(noted\) dropPayout\(noted\);/, 'a job that may still go through keeps what was noted, and it is looked at again');
  assert.match(go, /paidPayout\(\{ to, get: tokenOut, leaf: noted, units: k0 === 'eth' \? units : null, was \}\);/);
  assert.match(card, /function payoutSay\(\) \{\s*const p = readPayouts\(\)\.find\(\(x\) => x\.seen !== false\);[^\n]*\n\s*if \(p && !S\.busy && !S\.note\) say\(payoutLine\(p\), 'err', true\);/, 'said when the card is idle and holds no other note');
  assert.ok(!/async function checkExits[\s\S]*?\n\}\n/.exec(card)[0].includes('payoutLine'), 'and not from checkExits, which runs while the card is still being mounted: its first paints would clear the line');
  assert.match(card, /const pr = e\.target\.closest\('\[data-payout-run\]'\);\s*if \(pr\) payoutRun\(pr\.dataset\.payoutRun\);/, 'and its button sets the card up');
});

test('a swap that stopped after the swap pays again with what it made, not with what was paid in', () => {
  const go = fn('privateGo');
  assert.match(go, /S\.amt = e\.left\?\.value \? tidy\(plain\(BigInt\(e\.left\.value\), 8\)\) : kind === 'pout' \? '' : fitAmt\(S\.amt, true\)/, '100 TAC in is about 0.06 tETH out: the card is not left with 100 tETH');
});

test('a send on that stopped after the swap, and one that may still go through, clear the amount, in both flows: another press would pay again', () => {
  assert.match(fn('privateGo'), /else if \(e\?\.stuck \|\| e\?\.stayed \|\| e\?\.pending\) \{ if \(S\.pay === payKey\) \{ S\.amt = ''; S\.q = null; \} say\(e\.stuck && !e\.pending \? exitLine\(e\.stuck\) : esc\(e\.message\), 'err', true\); \}/, 'the private swap');
  const pin = fn('pinGo');
  assert.match(pin, /else if \(e\?\.stayed \|\| e\?\.pending\) \{ if \(S\.pay === payKey\) \{ S\.amt = ''; S\.q = null; \} say\(esc\(e\.message\), 'err', true\); \}/, 'the swap that begins with a public token (whose swapped flag is true by then)');
  assert.ok(pin.indexOf('e?.pending') < pin.indexOf('else if (swapped)'), 'before the branch that offers to swap the ETH again');
  assert.ok(!/e\?\.stayed && !swapped/.test(card), 'no branch waits for a state that cannot happen');
});

// ── the store keeps what finishing the payout needs, and checks every field on the way in ──
const PUB = '02' + 'ab'.repeat(32);
test('a kept payout holds the key that made it and how it has gone on; a field that is not what it should be drops the record', () => {
  const p = payouts();
  p.savePayout(rec({ id: 'a', pub: '0x' + PUB.toUpperCase(), leaf: '0xAB12', tries: 2, run: 1799999000, why: 'x'.repeat(400), minFee: '9', min: '400', slip: 50 }));
  const [x] = p.readPayouts();
  assert.strictEqual(x.pub, PUB, 'the key, in lower case and without 0x'); assert.strictEqual(x.leaf, '0xAB12');
  assert.strictEqual(x.tries, 2); assert.strictEqual(x.run, 1799999000); assert.strictEqual(x.why.length, 160, 'a reason is kept short');
  const d = p.readPayouts.call(null);
  p.store['tacit-swap-payouts-v1'] = JSON.stringify([rec({ id: 'n1', minFee: '1e9' }), rec({ id: 'n2', outMin: '-5' }), rec({ id: 'n3', slip: 0.5 }), rec({ id: 'n4', pub: 'zz' }), rec({ id: 'n5', tries: 99 }), rec({ id: 'n6', tries: -1 })]);
  const got = Object.fromEntries(p.readPayouts().map((y) => [y.id, y]));
  assert.ok(!got.n1 && !got.n2 && !got.n3, 'a number, or a slippage, that is not one drops the record');
  assert.strictEqual(got.n4.pub, null, 'a key that is not one is none (the record stays, and is not run by itself)');
  assert.strictEqual(got.n5.tries, 9, 'tries are bounded'); assert.strictEqual(got.n6.tries, 0);
  assert.ok(d);
});

test('a payout goes on by itself when it can: an ETH one with its key, a token one with the price it was accepted at, and not once its tries are used', () => {
  const p = payouts();
  const auto = (o) => p.payoutAuto(JSON.parse(JSON.stringify(Object.assign(rec(), o))));
  const read = (o) => { p.store['tacit-swap-payouts-v1'] = JSON.stringify([Object.assign(rec({ id: 'k' }), o)]); return p.readPayouts()[0]; };
  assert.strictEqual(p.payoutAuto(read({ pub: PUB })), true, 'ETH needs only the key');
  assert.strictEqual(p.payoutAuto(read({ pub: PUB, leaf: null })), false, 'a payout that cannot name its coin is never sent unasked');
  assert.strictEqual(p.payoutAuto(read({})), false, 'a record with no key is the holder’s to set up');
  assert.strictEqual(p.payoutAuto(read({ pub: PUB, tries: 3 })), false, 'three tries are all it gets');
  assert.strictEqual(p.payoutAuto(read({ pub: PUB, get: USDC_ })), false, 'a token without its accepted price is not run unasked');
  assert.strictEqual(p.payoutAuto(read({ pub: PUB, get: USDC_, outMin: '690', outWei: '495', slip: 50 })), true, 'a token with it is');
  assert.ok(auto);
});

test('the line says it goes on by itself while it can, and why it stopped when it cannot', () => {
  const p = payouts();
  const read = (o) => { p.store['tacit-swap-payouts-v1'] = JSON.stringify([Object.assign(rec({ id: 'k' }), o)]); return p.readPayouts()[0]; };
  assert.match(p.payoutLine(read({ pub: PUB })), /not sent to 0xa1a1…a1a1 yet\. It goes on by itself once your key is open on this page\. <button/);
  const done = p.payoutLine(read({ pub: PUB, tries: 3, why: 'relay: the fee is below the cost' }));
  assert.match(done, /not sent to 0xa1a1…a1a1 yet \(relay: the fee is below the cost\)\. <button/); assert.ok(!/by itself/.test(done), 'and says nothing of going on by itself');
  assert.ok(!p.payoutLine(read({ pub: PUB, tries: 3, why: '<img src=x>' })).includes('<img'), 'a reason is escaped');
});

// ── the payout that goes on by itself: the card's own function, run against stand-ins ──
export const tickOf = (o = {}) => {
  const storeSrc = card.slice(card.indexOf('const PAYOUTS_KEY'), card.indexOf('function payoutRun('));
  const tickSrc = card.slice(card.indexOf('const PAYOUT_WAIT = '), card.indexOf('function exitLine('));
  assert.ok(tickSrc.includes('async function payoutTick('), 'the tick is one block of card.js');
  const store = {}, clock = { t: 1800000000 }, said = [], remembered = [], timers = [], exits = [], swaps = [];
  const ls = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const S = { busy: false, pay: ETH_, amt: '', q: null, to: null, toBad: '' }, input = { value: '' };
  const H = { key: { session: { unlocked: true, key: { pubHex: PUB } } } };
  const env = { standOf: () => 'free', noteAt: () => null, readOk: true, swapOut: async () => ({ out: 6190000n * 10n ** 10n, txHash: '0xactivated' }), tokens: true, ...o };
  const pv = {
    mod: { relayWords: (e) => 'relay: ' + (e?.message || e) }, pub: PUB,
    read: async () => (env.readOk ? { ok: true } : null),
    noteStand: (a, leaf) => env.standOf(a, leaf), noteAt: (a, leaf) => env.noteAt(a, leaf),
    swapOut: async (plan, ctx) => { swaps.push({ plan, busy: S.busy, stored: JSON.parse(store['tacit-swap-payouts-v1'] || '[]')[0] }); ctx.say('exit'); return env.swapOut(plan, ctx); },
  };
  const names = ['localStorage', 'now', 'lc', 'tidy', 'plain', 'esc', 'shortAddr', 'R', 'H', 'S', 'ROOT', 'pvLoad', 'getUx', 'idsOf', 'IDS', 'tokenOf', 'isEth', 'chainTime', 'opFee', 'buyQuote', 'chainDeadline',
    'say', 'remember', 'paint', 'paintQuote', 'changed', 'txLink', 'whoH', 'saveExit', 'exitLine', 'readExits', 'amtFmt', 'PV', '$', 'setTimeout', 'clearTimeout', 'keepExit', 'dropExit'];
  const vals = [ls, () => clock.t, (x) => String(x).toLowerCase(), (v) => v.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''), (v, d) => (Number(v) / 10 ** d).toFixed(d), (v) => String(v), (a) => `${a.slice(0, 6)}…${a.slice(-4)}`, { ZERO: ETH_ },
    H, S, { isConnected: true }, async () => pv, async () => ({}), () => {}, { eth: '0xeth' }, (k) => (env.tokens ? { sym: k === ETH_ ? 'ETH' : 'USDC', dec: k === ETH_ ? 18 : 6 } : null), (k) => k === ETH_, async () => {}, async () => 7n,
    async (q) => ({ quoted: q }), () => 99n, (h, c, st) => said.push([h, c, st]), (h, t) => remembered.push([h, t]), () => {}, () => {}, () => {}, (h) => h, (a) => `${a.slice(0, 6)}…${a.slice(-4)}`, (x) => exits.unshift(x), (x) => `exit ${x.escrow}`, () => exits,
    (v, d) => String(Number(v) / 10 ** d), { read: () => Promise.resolve() }, () => input, (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, () => {}, () => () => true, () => {}];
  const make = new Function(...names, `${storeSrc}\n${tickSrc}\nreturn { payoutTick, payoutSoon, savePayout, readPayouts };`);
  const api = make(...vals);
  const mk = (x = {}) => ({ id: 'p1', to: ADDR1, get: ETH_, sym: 'ETH', name: 'alice.eth', value: '6220000', leaf: '0xaa01', min: '400', minFee: '9', slip: 50, pub: PUB, tries: 0, run: 0, at: clock.t, ...x });
  return { ...api, store, clock, said, remembered, timers, exits, swaps, S, input, env, H, mk, put: (...xs) => { api.savePayout(xs[0]); for (const y of xs.slice(1)) api.savePayout(y); } };
};

test('a kept ETH payout is sent on once the key is open: the tETH note, whole, to the address, counted as a try first, with the card in use meanwhile', async () => {
  const t = tickOf(); t.put(t.mk());
  await t.payoutTick();
  assert.strictEqual(t.swaps.length, 1);
  const { plan, busy, stored } = t.swaps[0];
  assert.strictEqual(busy, true, 'the card is in use while it is sent');
  assert.deepStrictEqual({ tries: stored.tries, flying: stored.run === t.clock.t }, { tries: 1, flying: true }, 'the try is counted, and the record marked in flight, before it is sent');
  assert.deepStrictEqual({ path: plan.path, asset: plan.asset, eth: plan.eth, units: plan.units, token: plan.out.token, to: plan.out.to, minFee: plan.out.minFee }, { path: [], asset: '0xeth', eth: '0xeth', units: 6220000n, token: null, to: ADDR1, minFee: 9n });
  assert.strictEqual(plan.exitLabel(6190000n * 10n ** 10n), 'Send 0.0619 ETH to alice.eth', 'the payout is its own row in Activity, named for what it pays');
  assert.deepStrictEqual(t.readPayouts(), [], 'a payout that went through is not kept');
  assert.strictEqual(t.S.busy, false); assert.match(t.said.at(-1)[0], /Done\..*went on by itself: about 0\.0619 ETH to 0xa1a1…a1a1/); assert.match(t.remembered[0][1], /Swapped 0\.0622 tETH for 0\.0619 ETH to alice\.eth/);
});

test('it waits for the key: locked, or another key open, nothing is sent and nothing is counted', async () => {
  const a = tickOf(); a.put(a.mk()); a.H.key.session.unlocked = false;
  await a.payoutTick(); assert.strictEqual(a.swaps.length, 0); assert.strictEqual(a.readPayouts()[0].tries, 0); assert.strictEqual(a.timers.at(-1).ms, 15e3, 'it looks again');
  const b = tickOf(); b.put(b.mk()); b.H.key.session.key.pubHex = '02' + 'cd'.repeat(32);
  await b.payoutTick(); assert.strictEqual(b.swaps.length, 0, 'a record is the key’s that made it');
  const c = tickOf(); c.put(c.mk({ pub: null }));
  await c.payoutTick(); assert.strictEqual(c.swaps.length, 0, 'and one with no key is only set up by hand'); assert.strictEqual(c.timers.length, 0, 'with nothing to wait for, no timer is left');
});

test('it leaves the card alone while it is in use, and never runs twice at once', async () => {
  const t = tickOf(); t.put(t.mk()); t.S.busy = true;
  await t.payoutTick(); assert.strictEqual(t.swaps.length, 0); assert.strictEqual(t.S.busy, true, 'the holder’s own press is not touched'); assert.strictEqual(t.timers.at(-1).ms, 15e3);
  t.S.busy = false;
  const one = t.payoutTick(), two = t.payoutTick();
  await Promise.all([one, two]); assert.strictEqual(t.swaps.length, 1, 'two ticks at once are one send');
});

test('a payout marked in flight, here or in another tab, is not sent again for twenty minutes', async () => {
  const t = tickOf(); t.put(t.mk({ run: t.clock.t - 60, tries: 1 }));
  await t.payoutTick(); assert.strictEqual(t.swaps.length, 0, 'a job from a minute ago may still go through');
  t.clock.t += 20 * 60;
  await t.payoutTick(); assert.strictEqual(t.swaps.length, 1, 'after twenty minutes it is tried again');
});

test('a note that is no longer in the balance is a payout that went through; one held back by a job is waited for', async () => {
  const gone = tickOf({ standOf: () => 'gone' }); gone.put(gone.mk());
  await gone.payoutTick(); assert.strictEqual(gone.swaps.length, 0); assert.deepStrictEqual(gone.readPayouts(), [], 'its record goes');
  const busy = tickOf({ standOf: () => 'busy' }); busy.put(busy.mk());
  await busy.payoutTick(); assert.strictEqual(busy.swaps.length, 0); assert.strictEqual(busy.readPayouts()[0].tries, 0, 'a wait for a job is not a try'); assert.strictEqual(busy.timers.at(-1).ms, 60e3, 'and does not read the balance every few seconds');
  const unread = tickOf({ readOk: false }); unread.put(unread.mk());
  await unread.payoutTick(); assert.strictEqual(unread.swaps.length, 0); assert.strictEqual(unread.readPayouts().length, 1, 'a balance that could not be read decides nothing');
});

test('a try that fails is counted, kept with its reason, and made again later: 2 minutes, then 5; the third leaves the line with the reason', async () => {
  const t = tickOf({ swapOut: async () => { throw new Error('relay 400: no'); } }); t.put(t.mk());
  await t.payoutTick();
  let x = t.readPayouts()[0];
  assert.deepStrictEqual({ tries: x.tries, run: x.run, why: x.why }, { tries: 1, run: 0, why: 'relay: relay 400: no' }, 'its note was free, so nothing is in flight');
  assert.strictEqual(t.timers.at(-1).ms, 120e3); assert.strictEqual(t.S.busy, false); assert.ok(!t.said.some((s) => /by itself once/.test(s[0])), 'no noise on the way');
  await t.payoutTick(); x = t.readPayouts()[0]; assert.strictEqual(x.tries, 2); assert.strictEqual(t.timers.at(-1).ms, 300e3);
  await t.payoutTick(); x = t.readPayouts()[0]; assert.strictEqual(x.tries, 3);
  assert.match(t.said.at(-1)[0], /not sent to 0xa1a1…a1a1 yet \(relay: relay 400: no\)\. <button/, 'the third says why, and offers it by hand'); assert.strictEqual(t.said.at(-1)[1], 'err');
  const n = t.swaps.length; await t.payoutTick(); assert.strictEqual(t.swaps.length, n, 'no fourth try');
});

test('a try that fails with its note held back (a job may be in flight) keeps the record marked in flight', async () => {
  let held = false;
  const t = tickOf({ standOf: () => (held ? 'busy' : 'free'), swapOut: async () => { held = true; throw new Error('settle timed out'); } }); t.put(t.mk());
  await t.payoutTick();
  assert.strictEqual(t.readPayouts()[0].run, t.clock.t, 'no tab sends it again until the job has had its time');
});

test('a try whose job may still go through says so, and not that the payment was not sent', async () => {
  const may = Object.assign(new Error('The relay has it and has not said how it ended. This payment may still go through: do not send it again.'), { pending: true, paying: true, cause: new Error('settle timed out') });
  const t = tickOf({ swapOut: async () => { throw may; } }); t.put(t.mk({ tries: 2 }));
  await t.payoutTick();
  assert.match(t.said.at(-1)[0], /may still go through: do not send it again/);
  assert.ok(!t.said.some((s) => /was not sent to/.test(s[0])));
  const x = t.readPayouts()[0];
  assert.deepStrictEqual({ run: x.run, why: x.why }, { run: t.clock.t, why: 'relay: settle timed out' });
  // a token payout: the way back to its escrow is kept as well, and the coin is still this payment’s until it is gone
  const s = tickOf({ swapOut: async () => { throw Object.assign(may, { stuck: { recipe: { deadline: '1' }, escrow: '0x' + 'e5'.repeat(20), jobId: 'j' } }); } });
  s.put(s.mk({ get: USDC_, sym: 'USDC', outMin: '690', outWei: '495', slip: 50 }));
  await s.payoutTick();
  assert.strictEqual(s.exits.length, 1); assert.strictEqual(s.readPayouts().length, 1);
  assert.match(s.said.at(-1)[0], /may still go through/, 'not that its ETH is out of the pool, which is not known');
});

test('a payment that was asked for twice is never made the second time by itself: its coin is waited for, and then the person is asked', async () => {
  let there = false;
  const t = tickOf({ standOf: () => (there ? 'free' : 'gone'), noteAt: () => ({ leaf: '0xaa01', value: 6500000n }) }); t.put(t.mk({ value: null, seen: false, hold: true }));
  await t.payoutTick();
  assert.strictEqual(t.said.length, 0); assert.strictEqual(t.timers.at(-1).ms, 300e3);
  there = true;
  await t.payoutTick();
  assert.strictEqual(t.swaps.length, 0, 'nothing is sent');
  assert.match(t.said.at(-1)[0], /0\.065 tETH from your swap is in your private balance, not lost, but it was not sent to 0xa1a1…a1a1 yet\. <button/);
  const n = t.timers.length; await t.payoutTick(); assert.strictEqual(t.swaps.length, 0); assert.strictEqual(t.timers.length, n, 'and it is not looked at again');
});

test('a token payout is sent at the price and slippage the holder accepted, and one without them is not run', async () => {
  const t = tickOf(); t.put(t.mk({ get: USDC_, sym: 'USDC', outMin: '690', outWei: '495', slip: 100, minFee: null }));
  await t.payoutTick();
  const { plan } = t.swaps[0];
  assert.deepStrictEqual({ token: plan.out.token, min: plan.out.min, wei: plan.out.wei, minFee: plan.out.minFee }, { token: USDC_, min: 690n, wei: 495n, minFee: 7n }, 'the accepted floor, and the relay’s fee read now when none was kept');
  assert.deepStrictEqual(await plan.out.quote(5n), { quoted: { to: ADDR1, tokenOut: USDC_, amount: 5n, slippageBps: 100, deadline: 99n } });
  assert.strictEqual(plan.exitLabel(1n * 10n ** 15n), 'Swap 0.001 ETH for USDC to alice.eth');
  const n = tickOf(); n.put(n.mk({ get: USDC_, sym: 'USDC' }));
  await n.payoutTick(); assert.strictEqual(n.swaps.length, 0, 'a record with no accepted price is not sent unasked'); assert.strictEqual(n.timers.length, 0);
  const l = tickOf({ tokens: false }); l.put(l.mk({ get: USDC_, sym: 'USDC', outMin: '690', outWei: '495', slip: 100 }));
  await l.payoutTick(); assert.strictEqual(l.swaps.length, 0, 'a token the page has not listed yet is waited for'); assert.strictEqual(l.readPayouts()[0].tries, 0);
});

test('a coin not yet seen is waited for by name: never dropped, never swapped for another, and sent once it shows', async () => {
  let there = false;
  const t = tickOf({ standOf: () => (there ? 'free' : 'gone'), noteAt: () => ({ leaf: '0xaa01', value: 6500000n }) }); t.put(t.mk({ value: null, seen: false }));
  await t.payoutTick();
  assert.strictEqual(t.swaps.length, 0); assert.strictEqual(t.readPayouts().length, 1, 'not yet in the pool is not spent');
  assert.strictEqual(t.readPayouts()[0].tries, 0); assert.strictEqual(t.timers.at(-1).ms, 300e3);
  there = true;
  await t.payoutTick();
  assert.strictEqual(t.swaps[0].plan.units, 6500000n, 'the coin of that name, whole'); assert.deepStrictEqual(t.readPayouts(), []);
  const old = tickOf(); old.put(old.mk({ leaf: null, value: null }));
  await old.payoutTick(); assert.strictEqual(old.swaps.length, 0, 'a record from before, naming no coin, is left to the holder'); assert.strictEqual(old.readPayouts().length, 1);
});

test('a token exit the relay could not run is a stuck exit, with its own line and buttons, and no longer a payout', async () => {
  const t = tickOf({ swapOut: async () => { throw Object.assign(new Error('The relay did not run the swap.'), { stuck: { recipe: { deadline: '1' }, escrow: '0x' + 'e5'.repeat(20), jobId: 'j' } }); } });
  t.put(t.mk({ get: USDC_, sym: 'USDC', outMin: '690', outWei: '495', slip: 50 }));
  await t.payoutTick();
  assert.deepStrictEqual(t.readPayouts(), []); assert.strictEqual(t.exits.length, 1); assert.strictEqual(t.exits[0].sym, 'USDC'); assert.match(t.said.at(-1)[0], /^exit 0xe5e5/);
});

test('a card still showing the payout is cleared once it is sent, and one showing something else is not touched', async () => {
  const a = tickOf(); a.put(a.mk()); Object.assign(a.S, { pay: 'teth', amt: '0.0622', to: ADDR1, q: { x: 1 } });
  await a.payoutTick(); assert.deepStrictEqual({ amt: a.S.amt, to: a.S.to, q: a.S.q }, { amt: '', to: null, q: null });
  const b = tickOf(); b.put(b.mk()); Object.assign(b.S, { pay: 'teth', amt: '5', to: ADDR1 });
  await b.payoutTick(); assert.strictEqual(b.S.amt, '5', 'another amount is the holder’s own');
});

test('the card starts it when it holds a payout, and a swap that stops starts it too', () => {
  assert.match(card, /checkExits\(\)\.catch\(\(\) => \{\}\);\s*(?:if \(H\.atomicFirst[^\n]*\n\s*)?if \(readPayouts\(\)\.length\) \{ setTimeout\(payoutSay, 1500\); payoutSoon\(PAYOUT_POLL\); \}/, 'on load, the line a moment after the card is drawn');
  assert.match(card, /seen: e\.left\.seen, min: e\.left\.min \}\)\);\s*payoutSoon\(PAYOUT_WAIT\[0\]\);/, 'after the swap, once the new note has had a little time');
  assert.match(card, /It goes on to the address by itself in a minute while this page stays open and your key is open; or press Swap privately to send it now\./, 'and the card says so');
});
