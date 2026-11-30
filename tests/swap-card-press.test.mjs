// dapp/swap/card.js, the parts of a press that can be read without a page: what a stopped press says it sent (an approval, or a USDT allowance reset to zero),
// that a press builds and sends with the slippage that stood when it was pressed, and that a stopped swap's deposit box can be sent back from its card.
// card.js needs a page to run, so these take the functions out of its source (the approval) and read the rest as text.
//   node --test tests/swap-card-press.test.mjs
// CARD_JS=<path> runs the same tests against another copy of card.js (the old one, to see them fail).
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const card = readFileSync(process.env.CARD_JS || new URL('../dapp/swap/card.js', import.meta.url), 'utf8');
// a top-level function's source, from its signature to the closing brace at the start of a line
const fn = (name) => {
  const i = card.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  assert.ok(i >= 0, `${name} is in card.js`);
  const j = card.indexOf('\n}\n', i);
  return card.slice(i, j + 3);
};

// ── what a stopped press says it sent ──
const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7', ROUTER = '0x' + '77'.repeat(20), FROM = '0x' + '0a'.repeat(20), ONE = 10n ** 6n;
class UserStopped extends Error { constructor() { super('Cancelled'); this.userStopped = true; } }
function approval({ sends }) {
  const src = card.slice(card.indexOf('let approved = '), card.indexOf('const LATER = {'));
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

// ── a press is built and sent with the slippage that stood when it was pressed ──
test('go() keeps the slippage with the press and the swap is built with that, not the card\'s slippage after the awaits', () => {
  const go = fn('go'), prepare = fn('prepare');
  assert.match(go, /slip: S\.slip/, 'kept at the press');
  assert.ok(!/S\.slip/.test(prepare), 'prepare() builds with the press\'s');
  assert.ok(/P\.slip/.test(prepare));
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
  assert.match(card, /stopped && p\.boxed && p\.boxIntent && !p\.reclaimedAt \? ' data-ask="1"' : ''\} aria-label="Remove"/, 'the x asks');
  assert.match(card, /pl\?\.boxed && pl\.boxIntent && !pl\.reclaimedAt && pl\.state === 'stopped' \? 'Remove this swap\? Its deposit box may still hold ETH/, 'and the question names the box');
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
  const src = card.slice(card.indexOf('const PAYOUTS_KEY'), card.indexOf('// The card as it stood for the payout'));
  assert.ok(src.includes('function payoutLine('), 'the payout store and its line are one block of card.js');
  const ls = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const make = new Function('localStorage', 'now', 'lc', 'tidy', 'plain', 'esc', 'shortAddr', `${src}; return { readPayouts, savePayout, dropPayout, dropPayoutsTo, payoutLine, payoutAmt };`);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return { store, clock, ...make(ls, () => clock.t, (x) => String(x).toLowerCase(), (s) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''), (v, d) => (Number(v) / 10 ** d).toFixed(d), esc, (a) => `${a.slice(0, 6)}…${a.slice(-4)}`) };
}
const ADDR1 = '0x' + 'a1'.repeat(20), ADDR2 = '0x' + 'b2'.repeat(20), USDC_ = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', ETH_ = '0x0000000000000000000000000000000000000000';
const rec = (o = {}) => ({ id: '0xleaf1', to: ADDR1, get: ETH_, sym: 'ETH', value: '6220000', at: 1800000000, ...o });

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

test('a payout that went through drops the kept one to that address and coin, and no other', () => {
  const p = payouts();
  p.savePayout(rec({ id: 'a' })); p.savePayout(rec({ id: 'b', get: USDC_ })); p.savePayout(rec({ id: 'c', to: ADDR2 }));
  p.dropPayoutsTo(ADDR1.toUpperCase().replace('0X', '0x'), ETH_);
  assert.deepStrictEqual(p.readPayouts().map((x) => x.id).sort(), ['b', 'c'], 'the other coin and the other address stay');
  p.dropPayout('b');
  assert.deepStrictEqual(p.readPayouts().map((x) => x.id), ['c']);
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
  assert.match(go, /if \(e\?\.left\) savePayout\(\{ id: e\.left\.leaf \|\| e\.left\.routeTx \|\| String\(now\(\)\), to: lc\(to\), get: tokenOut,/);
  assert.match(go, /dropPayoutsTo\(to, tokenOut\);/);
  assert.match(card, /const p = readPayouts\(\)\[0\];\s*if \(p && !S\.busy && !S\.note\) say\(payoutLine\(p\), 'err', true\);/, 'said on load, after a stuck exit');
  assert.match(card, /const pr = e\.target\.closest\('\[data-payout-run\]'\);\s*if \(pr\) payoutRun\(pr\.dataset\.payoutRun\);/, 'and its button sets the card up');
});

test('a swap that stopped after the swap pays again with what it made, not with what was paid in', () => {
  const go = fn('privateGo');
  assert.match(go, /S\.amt = e\.left\?\.value \? tidy\(plain\(BigInt\(e\.left\.value\), 8\)\) : kind === 'pout' \? '' : fitAmt\(S\.amt, true\)/, '100 TAC in is about 0.06 tETH out: the card is not left with 100 tETH');
});

test('a send on that stopped after the swap clears the amount, in both flows: another press would swap again', () => {
  const clears = card.match(/else if \(e\?\.stayed\) \{ if \(S\.pay === payKey\) \{ S\.amt = ''; S\.q = null; \} say\(esc\(e\.message\), 'err', true\); \}/g) || [];
  assert.strictEqual(clears.length, 2, 'the private swap, and the swap that begins with a public token (whose swapped flag is true by then)');
  assert.ok(!/e\?\.stayed && !swapped/.test(card), 'no branch waits for a state that cannot happen');
});
