// The wallet panel of a Pay pool balance while that pool takes no deposits, with the real sheets (dapp/front/sheets.js) in a page:
//   - it has Send and Withdraw and opens on Withdraw; there is no form that puts money in, and no move to another chain's pool
//   - ETH that reached the key's deposit address is shown with the balance, and one press takes it in
//   - a withdrawal is pressed on the fee it shows
//   - a payment whose answer was lost stays in the form, and pressed again it is that payment, whatever is left in the balance
//   - the Tacit pool's own Withdraw does not offer the Pay pool as a place to withdraw to
//
//   node tests/front-pay-closed.test.mjs
import { boot, type, tick } from './lib/front-sheets-dom.mjs';

let bad = 0;
const ok = (c, what, got) => { console.log(`${c === true ? 'ok  ' : 'FAIL'} ${what}${c === true || got === undefined ? '' : ` (${JSON.stringify(got)})`}`); if (c !== true) bad++; };
const until = async (f, ms = 4000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (f()) return true; await tick(10); } return false; };
const PUB = '02' + 'ab'.repeat(32), KEY = '0x2222222222222222222222222222222222222222', OUT = '0x1111111111111111111111111111111111111111', HASH = '0x' + 'cd'.repeat(32), ETH = 10n ** 18n;
const text = (el) => (el?.textContent || '').trim().replace(/\s+/g, ' ');
const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', CHAIN = { chainId: 1, name: 'Ethereum', explorer: 'https://etherscan.io', rpc: [], deployBlock: 1 }, BASE = { chainId: 8453, name: 'Base', explorer: 'https://basescan.org', rpc: [] };
const USDC = { slug: 'usdc', sym: 'USDC', name: 'USDC', dec: 6, icon: 'tk-usdc', explorer: 'https://etherscan.io' };

const LOST = () => Object.assign(new Error('No answer came back. Press again to finish it.'), { said: true, maybeSent: true, again: true }), OPEN = 'You pressed this same payment before.', LAST = ' It is the one from your last press.';
function panel({ pays, mode = 'out', waiting = 0n, tok = null, sweep = async () => HASH, open = () => '', out = async () => HASH, covers = () => 0 } = {}) {
  const did = [];
  const pay = (kind) => async (o) => { did.push([kind, String(o.amount), o.to, o.once]); return out(); };
  const W = { unanswered: (kind, to, v) => open(kind, to, v), withdraw: pay('withdraw'), send: pay('send'), waiting: async () => waiting, connect: (x) => did.push(['wallet', x]), sweep: async (o) => { did.push(['sweep']); return sweep(o); }, notes: () => [{ v: ETH / 2n, block: 100, kind: 'deposit' }], summary: () => ({ leaves: 10 }), quote: async () => ({ fee: '1000000000000000' }), address: 'bp1me', receiveBox: KEY };
  const p = boot({
    pays, body: '<dialog class="sheet" id="sheet-eth" open><div class="sheet-head"><h2 id="eth-h"></h2></div><div id="eth-v1" hidden></div><div id="eth-dev"></div></dialog>',
    over: {
      S: { key: { pubHex: PUB, priv: '11'.repeat(32), mode: 'eth', tacit: 'tacit1x' }, acct: { address: KEY }, address: KEY, wallet: null, provider: null }, TAB: { eth: 'dev' }, HX: {}, V1: { mode: 'out' }, EVM_POOL: POOL, ETH_LOG_NODES: [], BASE_NODES: [],
      DEV: { chain: CHAIN, tok, mode, dest: 'addr', W, key: PUB + 1, bal: ETH / 2n, quote: { fee: '1000000000000000', receiveMin: '1' }, gq: {}, err: null, self: false, plan: () => covers() }, TK: { W, key: PUB + 'usdc', bal: 5_000_000n, quote: null },
      DEVICE_CHAINS: [CHAIN, BASE], TOKEN_POOLS: [USDC], devBal: () => null, needKey: () => true, running: () => false, keeperRead: async () => {}, keeperDown: () => false, deviceSync: async () => {}, tokenSync: async () => {}, hxLive: () => null, takeDraft: () => {}, mine: () => 'My wallet',
      tokenWallet: async () => W, payFromTok: () => '', tokRecipient: async (raw) => ({ bp: raw, id: raw }), sealedTo: (r, send) => send(), getDeviceMods: async () => ({ mergePlan: () => covers(), lastPress: () => (open() ? LAST : ''), jsonRpc: () => async () => { throw new Error('down'); }, logFailure: () => null }), txLink: (h, base) => p.H.html`<a href="${base}/tx/${h}">${h}</a>`,
      payingAccount: async () => KEY, payFrom: (chain, why) => why, waitTx: async (h) => did.push(['landed', h]), prover: async () => {}, recipientOf: (x) => x, devOutSend: async (o) => { did.push(['out', String(o.amount), o.to, String(o.maxFee)]); return { h: await out(), done: 'Withdrawn.' }; },
    },
  });
  // the pool's deposits as this browser last read them: this key's own, then one by somebody else
  p.window.localStorage.setItem(`tacit-pay-pool-v1:1:${POOL.toLowerCase()}`, JSON.stringify({ through: 200, ins: [[100, String(ETH / 2n)], [120, String(ETH)]], outs: [] }));
  p.render.eth();
  return { ...p, did, $: p.H.$, tabs: () => p.H.$$('[data-dev]').map((b) => text(b) + (b.getAttribute('aria-selected') === 'true' ? '*' : '')), dests: () => p.H.$$('[data-dest]').map(text) };
}

{ // no deposits
  const t = panel({ pays: false });
  ok(t.tabs().join() === 'Send,Withdraw*', 'the panel has Send and Withdraw, and opens on Withdraw', t.tabs());
  const said = t.$('#eth-dev a[href="/starfish/"]')?.closest('p');
  ok(text(said) === 'The Pay pool takes no new deposits. New private money goes into Starfish.', 'it says where new private money goes', text(said));
  ok(t.dests().join() === 'Address,Tacit pool', 'a withdrawal goes to an address or the Tacit pool, and not into another chain’s pool', t.dests());
  await tick(30);
  ok(!t.$('#d-sweep'), 'with nothing waiting there is nothing to sweep in');
  ok(t.$('#d-go').disabled, 'Withdraw waits for an amount and an address');
  type(t.window, t.$('#d-to'), OUT); type(t.window, t.$('#d-amt'), '0.25');
  await until(() => !t.$('#d-go').disabled && t.$('#d-rcpt .pv-h'));
  const advice = text(t.$('#d-rcpt .pv'));
  ok(/Only 1 deposit by others since yours\. Withdrawing in parts, to fresh addresses, makes it harder to link\./.test(advice) && /had 2 deposits in all\./.test(advice), 'how well it blends in counts the deposits there were', advice);
  ok(!/Waiting a day|new deposit|still young/.test(advice), 'and does not ask to wait for more', advice);
  t.$('#d-go').click();
  await until(() => t.did.some(([k]) => k === 'landed')); await tick(30);
  ok(JSON.stringify(t.did.find(([k]) => k === 'out')) === JSON.stringify(['out', String(ETH / 4n), OUT, '1250000000000000']), 'and sends what was typed, held to the fee it showed', t.did);
  ok(/Withdrawn\./.test(text(t.$('#d-status'))) && !t.$('#d-status .err'), 'and says so', text(t.$('#d-status')));
}
{ // ETH at the deposit address
  const t = panel({ pays: false, waiting: ETH / 4n });
  await until(() => t.$('#d-sweep'));
  ok(/^0\.25 ETH is waiting at your deposit address\./.test(text(t.$('#d-wait .callout'))), 'ETH at the deposit address shows with the balance', text(t.$('#d-wait')));
  t.$('#d-sweep').click(); await until(() => t.did.some(([k]) => k === 'landed')); await tick(30);
  ok(t.did.filter(([k]) => k === 'sweep').length === 1, 'one press takes it in', t.did);
  const s = t.$('#d-status');
  ok(/^Swept in\./.test(text(s)) && !t.$('#d-status .err') && !!t.$(`#d-status a[href="https://etherscan.io/tx/${HASH}"]`), 'and says so, with its transaction', s.innerHTML.slice(0, 200));
}
{ // the sweep did not go
  const t = panel({ pays: false, waiting: ETH / 4n, sweep: async () => { throw new Error('The network fee could not be read.'); } });
  const said = []; t.ctx.txFail = (run, el, e) => said.push(e.message);
  await until(() => t.$('#d-sweep')); t.$('#d-sweep').click(); await until(() => t.did.some(([k]) => k === 'sweep')); await tick(30);
  ok(!/Swept in/.test(text(t.$('#d-status'))) && !!t.$('#d-sweep'), 'one that did not go is not said to have, and can be pressed again', text(t.$('#d-status')));
}
{ // a token's pool
  const t = panel({ pays: false, tok: USDC });
  ok(t.tabs().join() === 'Send,Withdraw*' && !!t.$('#eth-dev a[href="/starfish/"]'), 'a token’s balance has the same two', t.tabs());
}
{ // a payment whose answer was lost, then the same press again: ETH, and a token's two forms
  const forms = [['ETH', {}, 'out', OUT, '0.25', String(ETH / 4n)], ['a token’s withdrawal', { tok: USDC }, 'withdraw', OUT, '2', '2000000'], ['a token’s payment', { tok: USDC, mode: 'send' }, 'send', 'bp1' + 'q'.repeat(60), '2', '2000000']];
  for (const [name, o, kind, to, typed, units] of forms) {
    let gone = false; const sent = (t) => t.did.filter(([k]) => k === kind);
    const t = panel({ pays: false, ...o, open: (k, a, v) => (gone && (k === undefined || (k === (kind === 'send' ? 'send' : 'withdraw') && a === to && String(v) === units)) ? OPEN : ''), covers: () => (gone ? null : 0), out: async () => { if (gone) return HASH; gone = true; throw LOST(); } });
    type(t.window, t.$('#d-to'), to); type(t.window, t.$('#d-amt'), typed); await until(() => t.$('#d-go') && !t.$('#d-go').disabled);
    ok(!text(t.$('#d-rcpt')).includes(OPEN), `${name}: nothing is said of a payment never pressed`, text(t.$('#d-rcpt')));
    t.$('#d-go').click(); await until(() => /Press again to finish it/.test(text(t.$('#d-status')))); await tick(30);
    ok(sent(t).length === 1 && t.$('#d-amt').value === typed, `${name}: with its answer lost the amount stays in the form`, [t.did, t.$('#d-amt').value]);
    type(t.window, t.$('#d-amt'), typed); await until(() => text(t.$('#d-rcpt')).includes(OPEN));
    ok(!t.$('#d-go').disabled && text(t.$('#d-rcpt')).includes(OPEN), `${name}: a balance that no longer covers it does not hold it, and the form says what pressing does`, text(t.$('#d-rcpt')));
    type(t.window, t.$('#d-amt'), '0.1'); await tick(20);
    ok(t.$('#d-go').disabled && !text(t.$('#d-rcpt')).includes(OPEN), `${name}: another amount is another payment, and is refused`, text(t.$('#d-rcpt')));
    type(t.window, t.$('#d-amt'), typed); await until(() => !t.$('#d-go').disabled); t.$('#d-go').click(); await until(() => t.did.some(([k]) => k === 'landed')); await tick(30);
    ok(sent(t).length === 2 && JSON.stringify(sent(t)[0]) === JSON.stringify(sent(t)[1]) && sent(t)[0][1] === units, `${name}: pressed again, the same payment is asked for`, t.did);
    if (kind !== 'out') ok(sent(t).every((x) => x[3] === true) && text(t.$('#d-status')).includes(LAST.trim()), `${name}: the wallet keeps it, and the result says it is the one from before`, text(t.$('#d-status')));
  }
}
{ // the Tacit pool's Withdraw
  for (const pays of [false, true]) {
    const t = boot({ pays, deposits: false, body: '<dialog class="sheet" id="sheet-eth" open><div id="eth-v1"></div><div id="eth-dev" hidden></div></dialog>',
      over: { S: { key: { pubHex: PUB, priv: '11'.repeat(32), mode: 'eth', tacit: 'tacit1x' }, acct: { address: KEY }, address: KEY, wallet: null, provider: null }, V1: { mode: 'out' }, TAB: { eth: 'v1' }, SW: {}, P: { scan: { eth: { id: '0x1', value: 1n, notes: [] } }, coming: 0n }, HX: {}, OBOX: {}, DEV: { chain: CHAIN }, XA: { teth: {} }, EXIT_AHEAD: {}, XSEG: {}, PGM: { early: {}, tiers: [] },
        needKey: () => true, spendable: () => 1n, freeNotes: () => [], ownNow: () => false, sealOn: () => true, ownAccount: () => false, hxLive: () => null, takeDraft: () => {}, maxAria: () => '', heldLabel: () => '', mine: () => 'My wallet', exitKind: () => 'unwrap', recipientOf: (x) => x, xbOf: () => ({ pub: PUB, notes: [] }), xbHeld: () => null, xoShown: () => false,
        noteKeep: async () => 0n, LK: { pub: PUB }, lockList: () => [], BR_DONE: [], brJournal: () => [], xoJournal: () => [], loadLocks: async () => {}, loadBridged: async () => {}, scanPrivate: async () => {}, vouchers: async () => ({}), lastSeen: () => null } });
    t.render.eth();
    ok(!!t.H.$('#o-dev') === pays && !!t.H.$('#o-me'), pays ? 'the Tacit pool’s Withdraw offers it while it takes deposits' : 'and not while it takes none: your own wallet is', text(t.H.$('#eth-v1')).slice(0, 120));
  }
}
{ // while it takes deposits, all four are there
  const t = panel({ pays: true, mode: 'send' });
  ok(t.tabs().join() === 'Deposit,Send*,Withdraw,Receive' && !t.$('#d-wait') && !t.$('#eth-dev a[href="/starfish/"]'), 'a pool that takes deposits keeps its four', t.tabs());
  const o = panel({ pays: true });
  ok(o.dests().join() === 'Address,Tacit pool,Base', 'and its move to another chain', o.dests());
}
console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
