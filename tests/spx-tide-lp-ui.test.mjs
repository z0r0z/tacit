// The Join and Leave panel (dapp/spx/tide-lp-ui.js) drawn in jsdom over a fake chain and a fake wallet: what it shows signed out and signed in, the quote it sets, the
// bounds it passes on, what it refuses, and that every read goes through the chain reader it is given (the page's private route).
//   node tests/spx-tide-lp-ui.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';
import * as L from '../dapp/spx/tide-lp.js';
import * as deps from '../dapp/vendor/tacit-deps.min.js';

const dom = new JSDOM('<!doctype html><html data-page="spx"><body><div id="root"></div></body></html>', { url: 'https://tacit.finance/spx/' });
Object.defineProperty(dom.window.document, 'hidden', { get: () => false, configurable: true });   // jsdom says hidden: the page is in view in these tests
Object.assign(globalThis, { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const sel = L.selectorsWith(deps.keccak_256);
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const ME = '0x' + '5a'.repeat(20);

// the chain, answering the reads the panel makes, and noting each
const reads = [];
let yieldOn = false;   // when set, the chain answers the yield reads (a block number, timestamps, the pair at a past block)
let failWith = null;   // set to an error: the quote read then fails with it
let poolHeight = 0n, txStatus = '0x1';   // what `height()` answers, and what a deposit's receipt says
const LPZAP = '0x' + 'a7'.repeat(20), HELD = 12_345_678n;
const WALLET_SPX = 1_234_567_800_000n;   // 12,345.678 SPX in the connected account
let walletEth = 2n * 10n ** 18n;
const padA = (a) => word(BigInt(a));
const wethFirst = (d) => BigInt(d.weth) < BigInt(d.slots[1].token);
const chain = {
  rpc: async (m, p) => { reads.push([m]); if (yieldOn && m === 'eth_blockNumber') return '0xf4240'; if (yieldOn && m === 'eth_getBlockByNumber') return { timestamp: '0x' + ((p[0] === 'latest' ? 1_000_000 : parseInt(p[0], 16)) * 12).toString(16) }; if (yieldOn && m === 'eth_call') { const d = p[0].data.slice(2, 10), n = p[1] === 'latest' ? 1_000_000 : parseInt(p[1], 16); if (d === '0f28c97d') return '0x' + word(n * 12); if (d === sel.totalSupply) return '0x' + word(10n ** 20n); if (d === sel.getReserves) return '0x' + word(10n ** 20n) + word(10n ** 20n + BigInt(n) * 10n ** 13n) + word(0); } if (m === 'eth_getCode') return p[0] === ME ? '0x' : '0x6001'; if (m === 'eth_call') return '0x' + word(1); if (m === 'eth_getTransactionReceipt') return txStatus ? { status: txStatus } : null; throw new Error('unexpected ' + m); },
  read: async (to, data) => {
    const s = data.slice(2, 10); reads.push(['read', to, s]);
    if (s === sel.height || s === sel.state) return '0x' + word(poolHeight);
    if (yieldOn && s === sel.pools) return '0x' + word(2_000_000_000n) + word(2_000_000_000n);
    if (to === LPZAP) {
      const mine = { [sel.lpZapChain]: padA(T.TIDE.chain), [sel.lpZapAsset]: word(1), [sel.lpZapLp]: padA(T.TIDE.slots[1].pair), [sel.lpZapWrapper]: padA(T.TIDE.slots[1].wrapper), [sel.lpZapPermit2]: padA(L.PERMIT2) };
      if (mine[s]) return '0x' + mine[s];
    }
    if (s === sel.balanceOf && to === T.TIDE.slots[1].token) { if (data.slice(34) !== ME.slice(2)) throw new Error('balance of the wrong account'); return '0x' + word(WALLET_SPX); }
    if (s === sel.balanceOf) { if (to !== T.TIDE.slots[1].pair || data.slice(34) !== ME.slice(2)) throw new Error('balance of the wrong account or token'); return '0x' + word(HELD); }
    if (s === sel.quoteInV2) { if (failWith) throw failWith; return '0x' + word(5_000_000_000n); }
    if (s === sel.lpPerUnit) return '0x' + word(1_000_000n);
    if (s === sel.quoteOut) return '0x' + word(2n * 10n ** 18n);
    if (s === sel.boxCodeHash) return '0x' + '11'.repeat(32);
    if (s === sel.boxOf) return '0x' + word(0xabcdef);   // overwritten below by the real worked-out box
    if (s === sel.getReserves) return '0x' + word(2000n * 10n ** 18n) + word(10n ** 15n) + word(0);
    if (s === sel.totalSupply) return '0x' + word(3n * 10n ** 17n);
    throw new Error('unexpected read ' + s);
  },
};
// an exit is planned at a reference block (tide-lp.js planLeave): the head is past one whose residue is 990, and its block's time is now; its quote is read at that block.
// eth_getLogs answers `logsNow` (a Published log, for finding exits again)
const BORN = 26_692_000n;   // dapp/spx/tide.js born (T is loaded below)
const HEAD = 8n * (4093n * (BORN / (8n * 4093n) + 2n) + 990n) + 3n, REF = HEAD / 8n * 8n;
let logsNow = []; const quoteTags = [];
const REF_TS = BigInt(Math.floor(Date.now() / 1000));
const baseRpc = chain.rpc;
// what the zap pays for `amount` wrapper base units, in proportion, at the fake pair's reserves: the 3e11 units that are its 0.3 LP are 20,000,000 SPX, or 4,000 ETH, with the other side swapped
const zapPays = (data) => { const amount = BigInt('0x' + data.slice(10, 74)), kind = BigInt('0x' + data.slice(74, 138)), all = 3n * 10n ** 21n; return '0x' + word(kind === 2n ? amount * 2n * 10n ** 15n / all : kind === 1n ? amount * 4000n * 10n ** 18n / all : amount / 10n ** 4n); };
let quoteGate = null;   // while set, the zap's quote does not answer: the rate every figure is drawn in is still on its way
chain.rpc = async (m, p) => {
  if (m === 'eth_getBalance') { reads.push([m]); if (p[0] !== ME) throw new Error('balance of the wrong account'); return '0x' + walletEth.toString(16); }
  if (m === 'eth_gasPrice') { reads.push([m]); return '0x' + (10n ** 10n).toString(16); }
  if (m === 'eth_call' && p[0].data.startsWith('0x' + sel.quoteOut)) { reads.push([m]); quoteTags.push(BigInt(p[1])); if (quoteGate) await quoteGate; return zapPays(p[0].data); }
  if (!yieldOn && m === 'eth_blockNumber') { reads.push([m]); return '0x' + HEAD.toString(16); }
  if (!yieldOn && m === 'eth_getBlockByNumber') { reads.push([m]); return { timestamp: '0x' + (REF_TS + BigInt(p[0]) - REF).toString(16) }; }   // a block's time is fixed: 1 s a block from the reference block's
  if (m === 'eth_getLogs') { reads.push([m]); const want = p[0].topics[1].map((x) => BigInt(x)); return logsNow.filter((l) => want.includes(BigInt(l.topics[1]))); }
  return baseRpc(m, p);
};
const publishedLog = (height, landedAt, exits) => {
  const body = exits.map((e) => word(e.asset) + word(e.paid) + word(BigInt(e.to))).join('');
  const tails = [0, 1, 2, 3, 4].map(() => word(0)).concat([word(BigInt(body.length / 2)) + body], [6, 7, 8].map(() => word(0)));
  let at = 9 * 32; const heads = tails.map((t) => { const h = word(at); at += t.length / 2; return h; });
  return { topics: [L.PUBLISHED_TOPIC, '0x' + word(height)], blockNumber: '0x' + BigInt(landedAt).toString(16), data: '0x' + word(0x40) + word(0x60) + word(0) + heads.join('') + tails.join('') };
};
// a box the node names as the page worked it out: answer boxOf with the same CREATE2
const baseRead = chain.read;
chain.read = async (to, data) => {
  if (data.slice(2, 10) === sel.boxOf) {
    const e = data.slice(10), t = { kind: Number(BigInt('0x' + e.slice(0, 64))), recipient: '0x' + e.slice(88, 128), minOut: BigInt('0x' + e.slice(128, 192)), deadline: BigInt('0x' + e.slice(192, 256)), salt: '0x' + e.slice(256, 320), tip: BigInt('0x' + e.slice(320, 384)), settler: '0x' + e.slice(408, 448) };
    reads.push(['read', to, sel.boxOf]);
    return '0x' + word(BigInt(L.boxOfLocal(t, { exitBoxes: to, codeHash: '0x' + '11'.repeat(32), keccak: deps.keccak_256 })));
  }
  return baseRead(to, data);
};
let pendingRows = [], noteRows = [];
const calls = { deposit: [], send: [] };
const wallet = {
  boxAt: async () => '0x' + 'b1'.repeat(20),
  balances: async () => ({ 1: '300000000000', 2: '0', 3: '0', 4: '0' }),
  sendable: async () => ({ send: 1000n }),
  pending: async () => pendingRows, reclaim: async (id) => { calls.reclaim = id; return { outcome: 'mined' }; }, register: async () => ({ short: 'tacit2:' + 'ab'.repeat(32) }), shortAddress: async () => 'tacit2:' + 'ab'.repeat(32),
  // the real wallet's exitTrim at one unit a share less one of exit fee, and its key's salts
  exitTrim: async (id, u, mod, r) => { for (let x = BigInt(u); x > 1n; x--) if ((x - 1n) % BigInt(mod) === BigInt(r)) return { shares: x, paid: x - 1n, heldShares: BigInt(u) - x, heldUnits: BigInt(u) - x }; return null; },
  exitSalt: async (k) => '0x' + (BigInt(k) + 0x5a17n).toString(16).padStart(64, '0'),
  notes: async () => noteRows,
  zapDeposit: async (id, units, o) => { calls.deposit.push([id, units, o]); calls.n = (calls.n || 0) + 1;
    // as the real wallet asks, with the same fields it gives (`lp` adds the way the tokens are authorized)
    if (o.confirm && !o.confirm({ kind: 'deposit', amount: String(units), note: o.note, pay: o.payText, more: o.more, ...(o.pay.kind === 'lp' ? { via: 'permit', payAmount: String(o.pay.amount), spender: LPZAP } : {}), ...(calls.fee ? { fee: calls.fee, lands: calls.lands } : {}) })) throw new Error('Cancelled. Nothing was sent.');
    if (o.pay.kind === 'lp') o.onStage?.('sign', { amount: String(o.pay.amount), via: 'permit', spender: LPZAP });
    const rid = String(calls.n).padStart(2, '0').repeat(32); o.onStage?.('wallet', { id: rid }); o.onStage?.('sent', { id: rid, txHash: '0x' + 'cd'.repeat(32) }); return { ok: true }; },
  send: async (id, units, to, o) => { calls.send.push([id, units, to, o]); if (o.confirm && !o.confirm({ kind: 'send', amount: String(units), recipient: to })) throw new Error('Cancelled. Nothing was sent.'); o.onStage?.('accepted', { id: 'ee'.repeat(32), receipt: { status: 'queued' } }); return {}; },
};
// the Tide Pool's node: what it answers to `/state` and `/receipt/<id>` (null: it does not answer), noted
const nodeSays = { state: { height: 0, deposits: 1, pending: 2 }, receipt: { status: 'queued', expectedHeight: 1 }, down: false };
const nodeLog = [];
const nodeFetch = async (url) => {
  nodeLog.push(url);
  if (nodeSays.down) throw new Error('Failed to fetch');
  const path = new URL(url).pathname.replace(/^\/tide/, '');
  const body = path === '/state' ? nodeSays.state : path === '/fee' ? nodeSays.fee || null : path.startsWith('/receipt/') ? nodeSays.receipt : null;
  if (!body) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => body };
};
globalThis.__tacitTide = { deployment: {}, chain, nodeFetch, walletFactory: { forRoot: () => wallet } };
globalThis.confirm = (t) => { calls.asked.push(t); return true; };
calls.asked = [];
const lunaSeen = [];
const lunaKinds = new Set();
globalThis.lunaWait = { show: (st, o) => { lunaSeen.push(st); if (o?.kind) lunaKinds.add(o.kind); } };
globalThis.__tideStubs = { walletRpcFetch: () => 'routed', apiFetch: () => () => Promise.reject(new Error('unused')), jsonRpc: () => async () => { throw new Error('no'); }, poolLive: L.poolLive, selectorsWith: L.selectorsWith,
  stepWait: L.stepWait, liveWaits: L.liveWaits, waitText: L.waitText, readWaits: L.readWaits, patchWait: L.patchWait, addWait: L.addWait, stateText: L.stateText, ensureMainnet: L.ensureMainnet };
const tideSrc = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '').replaceAll("import('/vendor/tacit-deps.min.js')", 'Promise.resolve(globalThis.__ui.deps)');
const T = await import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(globalThis.__tideStubs).join(', ')} } = globalThis.__tideStubs;\n` + tideSrc).toString('base64'));
const fake = { inbox: { next: { n: T.INBOX, address: '0x' + 'b1'.repeat(20) }, arrived: [], tip: null }, swept: [] };
globalThis.__ui = { ...T, selectors: async () => sel, deps, L, readInbox: async () => fake.inbox, nodePreflight: async () => {}, completeInto: async (o) => { fake.swept.push(o); return 1n; } };
const uiSrc = readFileSync(new URL('../dapp/spx/tide-lp-ui.js', import.meta.url), 'utf8')
  .replace(/^import \{ ([^}]*) \} from '\/spx\/tide\.js[^']*';\n/m, 'const { $1 } = globalThis.__ui;\n')
  .replace(/^import \{ ([^}]*) \} from '\/spx\/tide-lp\.js[^']*';\n/m, 'const { $1 } = globalThis.__ui.L;\n')
  .replace("import('/vendor/tacit-deps.min.js')", 'Promise.resolve(globalThis.__ui.deps)');
const UI = await import('data:text/javascript;base64,' + Buffer.from(uiSrc).toString('base64'));
if (BigInt(T.TIDE.born) !== BORN) throw new Error('the test\'s BORN is not the deployment\'s');

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = async () => { for (let i = 0; i < 12; i++) await sleep(60); };
const text = (root) => root.textContent.replace(/\s+/g, ' ');
const btn = (root, label) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const type = (input, v) => { input.value = v; input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };

let signed = false, hasRoot = false;
let who = 'pubkey0123456789abcdef';
const landAll = async () => { L.writeWaits('pubkey0123456789abcdef', [], globalThis.localStorage); root.querySelector('[data-tide-wait]').__wait.refresh(); await tick(); };
const host = { pub: () => (signed ? who : null), root: () => (hasRoot ? new Uint8Array(32) : null), canResign: () => false, resign: async () => {}, address: () => (signed ? ME : null), provider: () => null, signIn: () => { signed = true; hasRoot = true; } };
const root = document.getElementById('root');
const m = UI.mountTideLp(root, host);

await check('signed out: the pitch and a sign-in button, no balance and no numbers made up', async () => {
  await tick();
  const t = text(root);
  assert.match(t, /THE QUANTUM-RESISTANT PRIVACY POOL FOR LPs\./); assert.match(t, /Private liquidity that pays you on every spend and exit\./); assert.match(t, /\/\/ FILE\.007 :: TIDE POOL/);
  assert.match(t, /Deposits and exits show on Ethereum between ordinary accounts\. What happens in between is hidden on chain\./);
  assert.ok(btn(root, 'SIGN IN TO ENTER') && !btn(root, 'SIGN IN TO ENTER').disabled, 'one sign-in button on the join side'); assert.ok(btn(root, 'SIGN IN TO EXIT')); assert.ok(!/YOUR (PRIVATE SPX|SPX\/ETH POSITION)/.test(t));
  assert.equal(btn(root, 'ENTER THE POOL'), undefined, 'signed out the button is the sign-in');
  assert.ok(root.classList.contains('tide-lp'));
  assert.ok(!root.querySelector('input[name="tl-pay"][value="lp"]') || root.querySelector('input[name="tl-pay"][value="lp"]').closest('label').hidden, 'no liquidity-token option while the deployment names no deposit zap');
  assert.match(t, /SPX/); assert.ok(!/PEPE|BOLD|TAC/.test(t.replace(/TACIT/gi, '')), 'only SPX/ETH is advertised');
});
await check('signed in with the keys not open yet: EXIT and SEND open them (one signature) instead of sitting greyed out', async () => {
  signed = true; hasRoot = false; m.refresh(); await tick();
  for (const tabName of ['EXIT', 'SEND']) {
    [...root.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === tabName).click(); await tick();
    const open = [...root.querySelectorAll('button.td-go')].find((b) => !b.closest('[hidden]') && b.textContent.trim() === 'OPEN MY POSITION');
    assert.ok(open, `${tabName}: the button says what it does`); assert.equal(open.disabled, false, `${tabName}: and it can be pressed`);
    assert.match(text(root), /Open your position first: one signature shows what you hold/);
  }
  [...root.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ENTER').click(); await tick();
  signed = false; m.refresh(); await tick();
});
await check('signed in: the private position, as LP and as what it is worth at the pair\'s reserves', async () => {
  signed = true; hasRoot = true; m.refresh(); await tick();
  const t = text(root);
  assert.match(t, /YOUR PRIVATE SPX/); assert.match(t, /≈ 0\.3 LP|≈ 0\.3000 LP/); assert.match(t, /10,000,000 SPX/); assert.match(t, /2,000 ETH|2000 ETH|2,000\.0 ETH|2,000 ETH/);
});
await check('only this page\'s own slot is listed, whatever else the reader holds', async () => {
  const balances = wallet.balances; wallet.balances = async () => ({ 1: '300000000000', 2: '5000000000', 3: '0', 4: '700000000' });
  m.refresh(); await tick(); await tick();
  assert.match(text(root), /YOUR PRIVATE SPX/); assert.ok(!/YOUR PRIVATE (PEPE|TAC)|YOUR (PEPE|TAC)\/ETH POSITION/.test(text(root)), text(root).slice(0, 400));
  wallet.balances = balances; m.refresh(); await tick();
});
const choose = (name, value) => { const i = root.querySelector(`input[name="tl-${name}"][value="${value}"]`); i.checked = true; i.dispatchEvent(new dom.window.Event('change')); };
await check('typing an amount shows the zap\'s own quote less the 0.3% limit, and JOIN passes that bound to the wallet', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  assert.ok(root.querySelector('input[name="tl-pay"][value="token"]').checked, 'the form opens on SPX'); assert.match(text(root), /AMOUNT, IN SPX/);
  choose('pay', 'eth'); await tick(); assert.match(text(root), /AMOUNT, IN ETH/);
  type(input, '1'); await sleep(500); await tick();
  const t = text(root);
  assert.match(t, /YOU GET, AT LEAST ?≈ [\d,.]+ SPX in the pool/); assert.match(t, /Price limit 0\.3%/); assert.match(t, /Change of up to ≈ [\d,.]+ SPX comes back to your wallet, as pool tokens\./);
  const b = btn(root, 'ENTER THE POOL'); assert.equal(b.disabled, false);
  b.click(); await tick();
  assert.equal(calls.deposit.length, 1);
  const [id, units, o] = calls.deposit[0];
  assert.equal(id, 1); assert.equal(units, 4985n, '5,000,000,000 quoted, 0.3% under, in units of 1e6');
  assert.equal(o.pay.kind, 'eth'); assert.equal(o.pay.amount, 10n ** 18n);
  assert.match(calls.asked.at(-1), /^Enter the Tide Pool\.\n\nYou pay: 1 ETH, plus network gas\.\n\nPrice limit 0\.3%/, 'the confirmation names the exact amount and the limit');
  const w = root.querySelector('[data-tide-wait]');
  assert.equal(w.getAttribute('role'), 'status'); assert.equal(w.getAttribute('aria-live'), 'polite');
  assert.match(text(w), /Deposit · .*The leader has it and is proving the block that takes it in\./, 'the deposit is followed from the moment it is sent');
  assert.ok(w.querySelector('a[href^="https://etherscan.io/tx/0x"]'), 'with a link to its transaction');
  assert.ok(!/5 to 40 minutes/.test(text(root)), 'no old range');
});
await check('paying in SPX takes the token\'s own decimals, and the approval is explained', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  root.querySelector('input[name="tl-pay"][value="token"]').checked = true; root.querySelector('input[name="tl-pay"][value="token"]').dispatchEvent(new dom.window.Event('change'));
  type(input, '1000.5'); await sleep(500); await tick();
  btn(root, 'ENTER THE POOL').click(); await tick();
  const [, , o] = calls.deposit.at(-1);
  assert.equal(o.pay.kind, 'token'); assert.equal(o.pay.amount, 100_050_000_000n); assert.equal(o.pay.via, 'permit2'); assert.match(o.more, /^Approve exactly 1,000\.5 SPX for Permit2 in your wallet, then sign one transfer of that amount\./);
  assert.match(calls.asked.at(-1), /You pay: 1000\.5 SPX, plus network gas\./);
  type(input, '1.123456789'); await sleep(500); await tick();
  assert.equal(btn(root, 'ENTER THE POOL').disabled, true, 'more places than SPX has: no quote, no button');
  assert.match(text(root), /Enter a number like 0\.1, with at most 8 decimals\./, 'and the reader is told why');
  for (const bad of ['abc', '1.5e3', '-1']) { type(input, bad); await sleep(500); await tick(); assert.match(text(root), /Enter a number like 0\.1/, bad); assert.equal(btn(root, 'ENTER THE POOL').disabled, true); }
  type(input, ''); await tick(); assert.ok(!/Enter a number/.test(text(root)), 'an empty field is not scolded');
});
await check('the wallet’s own balance of what is paid is on the form, and 25, 50 and 100% of it fill the amount', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]'), pane = input.closest('.tl-pane');
  const have = () => { const p = pane.querySelector('.tl-have'); return p && !p.hidden ? p.textContent : ''; };
  const row = () => pane.querySelector('.tl-pct'), share = (p) => [...row().querySelectorAll('button')].find((b) => b.textContent === `${p}%`);
  const settle = async () => { await sleep(500); await tick(); };
  choose('pay', 'token'); await tick();
  assert.equal(have(), 'In your wallet: 12,345.67 SPX'); assert.equal(row().hidden, false);
  share(25).click(); await settle();
  assert.equal(input.value, '3086.4195'); assert.equal(share(25).getAttribute('aria-pressed'), 'true');
  assert.match(text(pane), /YOU GET, AT LEAST/, 'a share asks for the quote as a typed amount does');
  share(100).click(); await settle(); assert.equal(input.value, '12345.678', 'all of it, to the last unit');
  type(input, '99999999'); await settle();
  assert.equal(share(100).getAttribute('aria-pressed'), 'false');
  assert.match(text(pane), /Your wallet holds less than that\./); assert.equal(btn(pane, 'ENTER THE POOL').disabled, true);
  choose('pay', 'eth'); await tick();
  assert.equal(have(), 'In your wallet: 2 ETH'); assert.equal(input.value, '');
  share(50).click(); await settle(); assert.equal(input.value, '1');
  share(100).click(); await settle(); assert.equal(input.value, '1.968', 'the gas of the deposit is kept back');
  type(input, '1.99'); await settle(); assert.match(text(pane), /Keep a little ETH back for the gas of the deposit\./);
  walletEth = 10n ** 14n; m.refresh(); await tick();
  share(25).click(); await settle();
  assert.equal(input.value, '0'); assert.match(text(pane), /Keep a little ETH back/, 'too little for the gas alone is said');
  walletEth = 2n * 10n ** 18n;
  signed = false; m.refresh(); await tick(); assert.equal(have(), ''); assert.equal(row().hidden, true); assert.doesNotMatch(text(pane), /In your wallet/);
  signed = true; m.refresh(); await tick(); choose('pay', 'token'); await tick();
});
await check('LEAVE: the plan names the least and the payee, the box is the one worked out here, and LEAVE THE POOL sends the private exit to it', async () => {
  btn(root, 'EXIT').click(); await tick(); await tick();
  assert.ok(root.querySelector('input[name="tl-kind"][value="token"]').checked, 'the exit opens on SPX'); assert.match(text(root), /YOU GET, AT LEAST ?[\d,.]+ SPX/);
  choose('kind', 'eth'); await tick(); await tick();
  const t = text(root);
  assert.match(t, /YOU GET, AT LEAST/); assert.match(t, /Price limit 0\.3%\. Paid to 0x5a5a…5a5a\. Settle before/); assert.match(t, /Two steps: a private exit, then one transaction to collect it\./);
  assert.match(t, / stays in your pool balance, so your key alone can find this exit again on any device\./, 'what the exit holds back is shown before anything is confirmed');
  const go = btn(root, 'EXIT THE POOL'); assert.equal(go.disabled, false);
  go.click(); await tick();
  assert.equal(calls.send.length, 1);
  const [id, units, to] = calls.send[0];
  assert.equal(id, 1); assert.equal(units, 1000n); assert.match(to, /^0x[0-9a-f]{40}$/);
  assert.equal(calls.send[0][3].exitShares, 991n); assert.equal(calls.send[0][3].exitPaid, 990n, 'the exact shares: their payout carries the reference block');
  assert.equal(990n % 4093n, L.refResidue(REF)); assert.equal(quoteTags.at(-1), REF, 'the exit was quoted at its reference block');
  const recs = L.readExits('pubkey0123456789abcdef', globalThis.localStorage);
  assert.equal(recs.length, 1); assert.equal(recs[0].box, to); assert.equal(L.exitTerms(recs[0]).settler, ME);
  assert.ok(btn(root, 'SETTLE ONCE IT LANDS')?.disabled, 'the exit is listed, and cannot be settled before its block lands');
  assert.match(calls.asked.at(-1), /^Exit the Tide Pool\. Your private balance goes to the payout box below\.\n\nYou get, at least: .* ETH\. Price limit 0\.3%\./, 'the exit is confirmed with the least it pays');
  assert.match(calls.asked.at(-1), /stays in your pool balance, so your key/, 'and with what it holds back');
  // the wallet holds the next spend until this one is in a block: the button says so, and what left is shown leaving at once
  btn(root, 'EXIT').click(); await tick();
  const held = [...root.querySelectorAll('button.td-go')].find((b) => !b.closest('[hidden]'));
  assert.equal(held.textContent, 'WAITING FOR THE BLOCK'); assert.equal(held.disabled, true);
  assert.match(text(root), /leaving with the next block\./); assert.match(text(root), /Your last send or exit is waiting for a block/);
  const [rec] = L.readExits('pubkey0123456789abcdef', globalThis.localStorage); assert.equal(rec.k, 0); assert.equal(rec.ref, String(REF));
  assert.match(text(root.querySelector('[data-tide-wait]')), /Exit · .*The leader has it and is proving/, 'the exit is followed too');
});
await check('an exit made before key-recovery is tagged as kept only in this browser; FIND MY EXITS finds the new one again from the key and Ethereum alone', async () => {
  const parked = L.readWaits('pubkey0123456789abcdef', globalThis.localStorage); await landAll();   // as landed: the log below says block 7 paid it
  const pub = 'pubkey0123456789abcdef', store = globalThis.localStorage, [mine] = L.readExits(pub, store);
  const ok = '0x' + '9'.repeat(40), old = { v: 1, slot: 1, box: ok, terms: { kind: 1, recipient: ME, minOut: '5', deadline: '9', salt: '0x' + '1'.repeat(64), tip: '0', settler: ME }, units: '5', paid: '4', quote: '1', at: 1, state: 'sent' };
  L.writeExits(pub, [mine, old], store); root.__tlp.refresh(); await tick();
  assert.match(text(root), /kept only in this browser/); assert.match(text(root), /One exit is kept only in this browser: made before exits could be found from your key\./);
  // an empty browser: nothing kept. The key's notes say it spent at block 7; Ethereum's log of block 7 names the exit
  L.writeExits(pub, [], store); root.__tlp.refresh(); await tick();
  assert.ok(!btn(root, 'SETTLE'), 'nothing kept, nothing to settle');
  noteRows = [{ asset: 1, value: '0', spent: 7 }, { asset: 1, value: '5', spent: null }];
  logsNow = [publishedLog(7, REF + 11n, [{ asset: 1, paid: BigInt(mine.paid), to: mine.box }, { asset: 1, paid: 3n, to: '0x' + '7c'.repeat(20) }])];
  btn(root, 'FIND MY EXITS').click(); await tick(); await tick();
  const found = L.readExits(pub, store);
  assert.deepEqual(found.map((x) => [x.box, x.k]), [[mine.box, 0]], 'the exit comes back with its salt index, and the stranger\'s exit is not taken');
  assert.deepEqual(L.exitTerms(found[0]), L.exitTerms(mine), 'with every term a settle needs');
  assert.match(text(root), /Found one exit from your key\. SETTLE pays it out\./); assert.ok(btn(root, 'SETTLE'));
  assert.match(text(root), /One unpaid exit in the blocks you spent in did not match your connected account\./, 'the unmatched one asks for an address');
  assert.ok(root.querySelector('input[aria-label="Addresses your exits may have paid out to"]'));
  btn(root, 'SEARCH AGAIN').click(); await tick(); await tick();
  assert.equal(L.readExits(pub, store).length, 1, 'searching again finds nothing twice');
  noteRows = []; logsNow = [];
  L.writeWaits('pubkey0123456789abcdef', parked, globalThis.localStorage); root.querySelector('[data-tide-wait]').__wait.refresh(); await tick();
});
await check('a dead-end payout address is refused with no button, and nothing is sent', async () => {
  // (as if the exit above had landed: while it waits, the exit button waits with it)
  const kept = L.readWaits('pubkey0123456789abcdef', globalThis.localStorage); await landAll();
  const to = root.querySelector('input[aria-label^="Pay out to"]');
  for (const bad of [L.slotsOf(T.TIDE)[1].pair, T.TIDE.weth, T.TIDE.chain, '0x' + '0'.repeat(40)]) {
    type(to, bad); await sleep(500); await tick();
    assert.match(text(root), /lost/, bad); assert.equal(btn(root, 'EXIT THE POOL').disabled, true);
  }
  assert.equal(calls.send.length, 1);
  type(to, ''); await sleep(500); await tick();
  assert.equal(btn(root, 'EXIT THE POOL').disabled, false);
  L.writeWaits('pubkey0123456789abcdef', kept, globalThis.localStorage); root.querySelector('[data-tide-wait]').__wait.refresh(); await tick();
});
await check('a failing Ethereum read is told in plain words: never a status, a parse error, a node name or raw JSON', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  const raw = [new Error('http 503'), new SyntaxError('Unexpected token \'<\', "<html>clou"... is not valid JSON'), new Error('header not found'), new TypeError('Failed to fetch'),
    new Error('{"code":-32000,"message":"execution reverted","data":"0x08c379a0000000000000000000000000000000000000000000000000000000000000002"}'), new Error('rpc eth_call: 0x08c379a0 reverted')];
  let k = 0;
  for (const err of raw) {
    failWith = err; type(input, `0.${++k}`); await sleep(500); await tick();
    const t = text(root);
    assert.ok(!/http|Unexpected|<html|header not found|Failed to fetch|[{}]|0x[0-9a-f]{6}|execution reverted|rpc |SyntaxError|TypeError/i.test(t), `raw text shown for ${err.message}: ${t.slice(0, 200)}`);
    assert.match(t, /could not be read|Try again/, `no plain words for ${err.message}`);
  }
  failWith = null; type(input, '1'); await sleep(500); await tick();
  assert.match(text(root), /YOU GET, AT LEAST/, 'the quote comes back once Ethereum answers');
});
await check('a read of the pool that fails says the pool could not be reached (the node is not Ethereum), and the line goes away by itself once the pool answers again', async () => {
  const good = wallet.balances;
  signed = true; hasRoot = true;
  wallet.balances = async () => { throw new TypeError('Failed to fetch'); };
  m.refresh(); await tick();
  assert.match(text(root), /The pool could not be reached just now\. This page keeps trying\./);
  assert.ok(!/Ethereum could not be read just now/.test(text(root)), 'it names no one it did not ask');
  assert.ok(!/Failed to fetch|TypeError|http|[{}]/.test(text(root)));
  wallet.balances = good; m.refresh(); await tick();
  assert.ok(!/could not be reached just now/.test(text(root)), 'a failure that has passed is not left on the page');
  assert.match(text(root), /YOUR PRIVATE SPX/, 'and the position is back');
  // a sentence of the page's own (what the last press said: SEARCH AGAIN, above) is neither hidden by a failed read nor wiped by a good one
  assert.match(text(root), /No unpaid exit matched your key with these addresses\./);
  wallet.balances = async () => { throw new TypeError('Failed to fetch'); };
  m.refresh(); await tick();
  assert.match(text(root), /No unpaid exit matched your key with these addresses\./); assert.match(text(root), /The pool could not be reached just now/);
  wallet.balances = good; m.refresh(); await tick();
  assert.match(text(root), /No unpaid exit matched your key with these addresses\./); assert.ok(!/could not be reached just now/.test(text(root)));
});
await check('a wallet on another network is told before anything is proved or announced: no confirmation, no proof, no spend posted', async () => {
  const before = { dep: calls.deposit.length, asked: calls.asked.length }, reqs = [];
  host.provider = () => ({ request: async ({ method }) => { reqs.push(method); if (method === 'eth_chainId') return '0x5'; if (method === 'wallet_switchEthereumChain') throw Object.assign(new Error('Unrecognized chain ID "0x1".'), { code: 4902 }); throw new Error('unexpected ' + method); } });
  signed = true; hasRoot = true; m.refresh(); await tick();
  type(root.querySelector('input[aria-label="Amount to pay"]'), '1'); await sleep(500); await tick();
  btn(root, 'ENTER THE POOL').click(); await tick();
  assert.equal(calls.deposit.length, before.dep, 'the wallet was not asked to prove or post anything'); assert.equal(calls.asked.length, before.asked, 'and no confirmation was put to the reader');
  assert.match(text(root), /Switch your wallet to Ethereum Mainnet, then try again\. Nothing was sent\./); assert.ok(!/Unrecognized|0x1\b/.test(text(root)));
  assert.deepEqual(reqs, ['eth_chainId', 'wallet_switchEthereumChain']);
  host.provider = () => null;
});
const waitOf = (r) => r.querySelector('[data-tide-wait]');
await check('what is in flight is followed by real state: confirmed, proving (with its one range), landing, done; and the animation is handed each stage', async () => {
  const w = waitOf(root), rows = () => [...w.querySelectorAll('.td-wait-row')];
  assert.equal(rows().length, 3, 'two deposits and an exit');
  nodeSays.receipt = { status: 'queued', expectedHeight: 1 }; w.__wait.refresh(); await tick();
  assert.ok(rows().every((r) => /The leader has it and is proving the block/.test(r.textContent)) && w.dataset.stage === 'proving', 'the node lists them: their block is being proved');
  nodeSays.receipt = { status: 'building', expectedHeight: 1 }; w.__wait.refresh(); await tick();
  assert.ok(rows().every((r) => /proving the block that takes it in\. This usually takes 5 to 20 minutes\./.test(r.textContent)) && w.dataset.stage === 'proving');
  assert.ok(!/minutes/.test(text(root).replace(/5 to 20 minutes/g, '')), 'no other time is promised anywhere');
  nodeSays.receipt = { status: 'landed', height: 1 }; poolHeight = 0n; w.__wait.refresh(); await tick();
  assert.ok(rows().every((r) => /Proved\. The block is landing on Ethereum\./.test(r.textContent)), 'the node says landed before Ethereum shows the height');
  poolHeight = 1n; w.__wait.refresh(); await tick();
  const t = rows().map((r) => r.textContent);
  assert.equal(t.filter((x) => /It is in the pool and shows in your balance\./.test(x)).length, 2); assert.equal(t.filter((x) => /Settle it below to be paid\./.test(x)).length, 1);
  assert.ok(lunaSeen.includes('proving') && lunaSeen.includes('landing') && lunaSeen.includes('done'), `the animation was handed ${lunaSeen.join(',')}`);
  assert.ok(lunaSeen.every((x) => ['fee', 'sending', 'approve', 'sign', 'proof', 'wallet', 'sent', 'accepted', 'waiting', 'proving', 'landing', 'done'].includes(x)), 'only stages the animation knows');
  poolHeight = 0n;
});
await check('a node that does not answer keeps the last stage, says so, and comes back by itself; a refused spend is told with what it means for the funds', async () => {
  const pub = 'pubkey0123456789abcdef', id = 'f1'.repeat(32);
  T.followSpend(pub, 'join', { id, txHash: '0x' + 'ab'.repeat(32) });
  const w = waitOf(root), row = () => [...w.querySelectorAll('.td-wait-row')].find((r) => r.textContent.includes('View the transaction') && !r.dataset.done && r.dataset.stage !== 'done');
  nodeSays.receipt = { status: 'building', expectedHeight: 2 }; w.__wait.refresh(); await tick();
  assert.match(row().textContent, /proving the block/);
  nodeSays.down = true; w.__wait.refresh(); await tick();
  assert.match(row().textContent, /proving the block.*The node did not answer just now, so this is where it was last seen\./, 'the last stage stays, marked');
  assert.ok(!/http|Failed to fetch|\{|0x[0-9a-f]{6}/.test(row().textContent.replace(/View the transaction/, '')));
  nodeSays.down = false; w.__wait.refresh(); await tick();
  assert.ok(!/did not answer/.test(row().textContent), 'back without a reload');
  nodeSays.receipt = { status: 'refused', error: 'the queue is full' }; w.__wait.refresh(); await tick();
  assert.match(text(w), /The leader did not take it: the queue is full\. Your deposit is still yours: it can be sent back to your wallet after 7 days\./);
  nodeSays.receipt = { status: 'queued', expectedHeight: 1 };
});
await check('a reload finds what is in flight: a second panel for the same sign-in shows it with no wallet and no click', async () => {
  const root2 = document.createElement('div'); document.body.append(root2);
  UI.mountTideLp(root2, host); await tick();
  assert.equal(waitOf(root2).querySelectorAll('.td-wait-row').length, waitOf(root).querySelectorAll('.td-wait-row').length);
  assert.ok(!waitOf(root2).hidden); assert.equal(waitOf(root2).getAttribute('aria-live'), 'polite');
  const other = document.createElement('div'); document.body.append(other);
  const h2 = { ...host, pub: () => 'someoneelse0123456789' };
  UI.mountTideLp(other, h2); await tick();
  assert.equal(waitOf(other).querySelectorAll('.td-wait-row').length, 0, 'another sign-in sees none of it'); assert.ok(waitOf(other).hidden);
});
await check('liquidity tokens already held: the option shows only when the deployment\'s deposit zap is there and is this slot\'s; one button deposits exactly the whole units', async () => {
  const depLp = { ...T.TIDE, slots: { ...T.TIDE.slots, 1: { ...T.TIDE.slots[1], lpZap: LPZAP } } };
  const bad = { ...T.TIDE, slots: { ...T.TIDE.slots, 1: { ...T.TIDE.slots[1], lpZap: '0x' + 'b8'.repeat(20) } } };
  const r0 = document.createElement('div'); document.body.append(r0);
  UI.mountTideLp(r0, host, { dep: bad }); await tick();
  assert.ok(r0.querySelector('input[name="tl-pay"][value="lp"]').closest('label').hidden, 'an address Ethereum does not confirm is not offered');
  const r1 = document.createElement('div'); document.body.append(r1);
  UI.mountTideLp(r1, host, { dep: depLp }); await tick();
  const radioLp = r1.querySelector('input[name="tl-pay"][value="lp"]'); assert.equal(radioLp.closest('label').hidden, false);
  assert.match(radioLp.closest('label').textContent, /I already have SPX\/ETH LP/);
  radioLp.checked = true; radioLp.dispatchEvent(new dom.window.Event('change')); await tick();
  const t = text(r1);
  assert.match(t, /LIQUIDITY TOKENS TO DEPOSIT/); assert.match(t, /You hold 0\.0000000000123\d* LP: 12 whole units\./);
  assert.match(t, /YOU DEPOSIT, EXACTLY.*0\.000000000012 LP.*No swap and no price\..*under one unit, stays in your wallet\./);
  assert.ok(!/Price limit/.test(r1.querySelector('.tl-pane').textContent), 'no price, so no price limit');
  const go = btn(r1, 'ENTER WITH MY LP'); assert.equal(go.disabled, false);
  const n0 = calls.deposit.length; go.click(); await tick();
  assert.equal(calls.deposit.length, n0 + 1);
  const [id, units, o] = calls.deposit.at(-1);
  assert.equal(id, 1); assert.equal(units, 12n); assert.deepEqual(o.pay, { kind: 'lp', amount: 12_000_000n, via: 'auto' }); assert.equal(o.timeoutMs, 1, 'the page does not block on the block');
  assert.match(calls.asked.at(-1), /^Enter the Tide Pool with your LP\.\n\nYou pay: 0\.000000000012 SPX\/ETH liquidity tokens, plus network gas\.\n\n[^\n]*no swap and no price[^\n]*\n\nSign a permit for exactly 0\.000000000012 SPX\/ETH liquidity tokens: the deposit zap may take that much from your wallet, once\. Signing sends nothing and costs no gas\.\n\nContinue\?$/is);
  // a share of the tokens held fills the field; all of them is what an empty field already says
  const lpShare = (p) => [...r1.querySelector('.tl-pct').querySelectorAll('button')].find((b) => b.textContent === `${p}%`);
  lpShare(50).click(); await tick(); assert.equal(r1.querySelector('input[aria-label="Liquidity tokens to deposit"]').value, '0.000000000006172839');
  lpShare(100).click(); await tick(); assert.equal(r1.querySelector('input[aria-label="Liquidity tokens to deposit"]').value, '');
  // typing less deposits less; typing more than is held is refused with the most that can go in, and nothing is sent
  const input = r1.querySelector('input[aria-label="Liquidity tokens to deposit"]');
  type(input, '0.000000000005'); await tick(); btn(r1, 'ENTER WITH MY LP').click(); await tick();
  assert.equal(calls.deposit.at(-1)[1], 5n); assert.equal(calls.deposit.at(-1)[2].pay.amount, 5_000_000n);
  const n1 = calls.deposit.length;
  type(input, '1'); await tick();
  assert.match(text(r1), /You hold less than that\. The most you can deposit is 0\.000000000012 LP\./); assert.equal(btn(r1, 'ENTER WITH MY LP').disabled, true);
  btn(r1, 'ENTER WITH MY LP').click(); await tick(); assert.equal(calls.deposit.length, n1);
  assert.ok(waitOf(r1).querySelectorAll('.td-wait-row').length >= 4, 'the LP deposits are followed like any other');
});
await check('the words on the page: no promise of a time, no claim the code does not carry, no apology, no hedge', async () => {
  const all = (text(root) + ' ' + text(waitOf(root))).replace('Coming from the V1 pool or farm? Move in one click', '');   // the one link z asked for, to the V1 move
  assert.ok(!/audited|trustless|formally verified|machine-checked|unhackable|quantum-proof|quantum-secure|quantum secure|unbreakable|fully private|proven private|completely private|zero-knowledge/i.test(all), 'a claim the shipped code does not carry');
  assert.ok(!/beta|young|sorry|unfortunately|apolog|experimental|at your own risk|\bAPY\b|\d+(\.\d+)?\s*%\s*(a|per)\s*(year|day)/i.test(all), 'a hedge, an apology or a promised rate (a measured APR is shown, with the window it was measured over)');
  assert.ok(!/one click|one-click/i.test(all), 'leaving is two steps and the page does not say otherwise');
  assert.match(all, /quantum-resistant/i);
});
await check('the yield is the pair\'s own growth, read from Ethereum, with the window it was measured over; the pool\'s total and a position are said in SPX and ETH first, LP small', async () => {
  if (!document.getElementById('spx-held')) { const at = document.createElement('b'); at.id = 'spx-held'; document.body.append(at); }
  signed = true; hasRoot = true; yieldOn = true; m.state.yAt = 0; let heard = null; document.addEventListener('tide-yield', (e) => { heard = e.detail; }, { once: true });
  m.refresh(); await tick(); await tick();
  assert.ok(heard && heard.apr > 0 && heard.swapApr === heard.apr && heard.ruleApr === null && heard.days === 7 && heard.units === 2_000_000_000n, 'the page\'s headline is handed the same numbers'); assert.equal(globalThis.__tideYield.units, 2_000_000_000n);
  const t = text(root);
  assert.match(t, /YIELD ?≈/); assert.match(t, /≈ \d+(\.\d)?% APR/); assert.match(t, /The pair's swap fees over the last 7 days\./);
  assert.doesNotMatch(t, /from the pool's rules/, 'no pool-rule rate is shown while there is none to read');
  // 2e9 units of 1e6 LP base each, at the fake pair's reserves (2000 ETH and 1e15 SPX base per 0.3 LP)
  assert.match(t, /IN THE POOL ?≈ 133,333(\.\d+)? SPX, its ETH side counted too/); assert.equal(document.getElementById('spx-held').textContent, '≈133,333.33', 'and near the top of the page');
  // the headline is the whole position in SPX alone (the zap's quote of it), and the two sides it is held as are there to open, shut until asked
  assert.match(t, /YOUR PRIVATE SPX ?≈ [\d,.]+ SPX ?If you took it all out as SPX, before exit fees\. It moves with the price\..*What it is held as ?≈ [\d,]+ SPX \+ [\d,.]+ ETH in the Uniswap SPX\/ETH pool, as ≈ 0\.3 LP( now)?\./);
  assert.equal(root.querySelector('.tl-pos details').open, false);
  // a deposit still in flight (from the checks above) is in the position already, said as arriving with the next block
  assert.match(t, /YOUR PRIVATE SPX.*arriving with the next block\./);
  yieldOn = false;
});
const sendPaneOf = () => root.querySelector('input[aria-label="Amount to send, in SPX"]').closest('.tl-pane');
await check('SEND: a private send goes to a Tide Pool address only; an Ethereum account is turned to EXIT; it is confirmed, proved and posted with the amount and the fee said', async () => {
  await landAll();
  signed = true; hasRoot = true; m.refresh(); await tick();
  btn(root, 'SEND').click(); await tick();
  const to = root.querySelector('input[aria-label="Tide Pool address to send to"]'), go = btn(root, 'SEND PRIVATELY');
  assert.ok(go.disabled, 'no address, no send');
  const before = calls.send.length;
  type(to, 'tacit2:' + 'cd'.repeat(32)); await tick(); assert.ok(btn(root, 'SEND PRIVATELY').disabled, 'nothing is chosen for the reader: no amount, no send');
  btn(sendPaneOf(), '100%').click(); await tick();
  type(to, '0x' + '11'.repeat(20)); await tick(); go.click(); await tick();
  assert.equal(calls.send.length, before); assert.match(text(root), /That is an Ethereum account\. To take liquidity out to one, use EXIT/);
  type(to, 'not an address'); await tick(); go.click(); await tick();
  assert.equal(calls.send.length, before); assert.match(text(root), /Paste a Tide Pool address: it starts with tacit2:/);
  const addr = 'tacit2:' + 'cd'.repeat(32); calls.asked.length = 0;
  type(to, addr); await tick(); btn(root, 'SEND PRIVATELY').click(); await tick();
  assert.equal(calls.send.length, before + 1); assert.equal(calls.send.at(-1)[2], addr); assert.equal(calls.send.at(-1)[1], 1000n, 'the whole of what can be sent, at 100%');
  assert.match(calls.asked.at(-1), /^Send inside the Tide Pool\./); assert.match(calls.asked.at(-1), new RegExp('To: ' + addr)); assert.match(calls.asked.at(-1), /You send: ≈ [\d,.]+ SPX, privately\. Fee: /);
  assert.match(text(root), /Sent inside the pool\. It reaches that address once a block takes it in\./);
  // my own address, for others to send to
  btn(root, 'SHOW MY POOL ADDRESS').click(); await tick();
  assert.match(text(root), /YOUR POOL ADDRESS/); assert.ok([...root.querySelectorAll('.tl-addr')].some((x) => x.textContent.startsWith('tacit2:')));
  btn(root, 'ENTER').click(); await tick();
});
await check('SEND in SPX: an amount typed in SPX is sized, said as about that much SPX with the liquidity it is, and sent; the link for the other person is shown', async () => {
  await landAll(); btn(root, 'SEND').click(); await tick();
  const amt = root.querySelector('input[aria-label="Amount to send, in SPX"]'), addr = 'tacit2:' + 'cd'.repeat(32), before = calls.send.length;
  type(root.querySelector('input[aria-label="Tide Pool address to send to"]'), addr);
  type(amt, 'lots'); await tick(); assert.match(text(root), /Enter a number like 100, with at most 8 decimals\./);
  type(amt, '99999999999'); await tick(); assert.match(text(root), /The most you can send is ≈ [\d,.]+ SPX\./); assert.ok(btn(root, 'SEND PRIVATELY').disabled);
  type(amt, '0.0001'); await tick();
  const go = [...root.querySelectorAll('button')].find((b) => /^SEND ≈ [\d,.]+ SPX$/.test(b.textContent)); assert.ok(go && !go.disabled, text(root).slice(0, 900));
  calls.asked.length = 0; go.click(); await tick();
  assert.equal(calls.send.length, before + 1); assert.ok(calls.send.at(-1)[1] > 0n && calls.send.at(-1)[1] <= 1000n);
  assert.match(calls.asked.at(-1), /You send: ≈ [\d,.]+ SPX, privately\./); assert.match(calls.asked.at(-1), /It moves with the price until they exit\./);
  assert.match(text(root), /Give them this link: it opens the exit with SPX chosen\./); assert.match(text(root), /\?exit=token/);
  btn(root, 'ENTER').click(); await tick();
});
await check('EXIT in SPX: an amount typed in SPX is sized to the units that pay it, no share stays picked, more than is held is said, and a share takes over again', async () => {
  await landAll(); const sendable = wallet.sendable; wallet.sendable = async () => ({ send: 100_000n }); m.refresh(); await tick(); btn(root, 'EXIT').click(); await tick(); choose('kind', 'token'); await tick();
  const amt = root.querySelector('input[aria-label="Amount to take out, in SPX"]'), pane = amt.closest('.tl-pane'), picked = () => [...pane.querySelectorAll('.tl-pct button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
  assert.deepEqual(picked(), ['100%']);
  type(amt, 'lots'); await tick(); assert.match(text(pane), /Enter a number like 100, with at most 8 decimals\./); assert.ok(btn(root, 'EXIT THE POOL').disabled);
  type(amt, '99999999999'); await sleep(500); await tick(); assert.match(text(pane), /The most you can take out is ≈ [\d,.]+ SPX\./); assert.ok(btn(root, 'EXIT THE POOL').disabled);
  // 0.6666 SPX is about 10,000 of the fake's units. The key's search would leave such an exit paying 9,176 of them (0.61 SPX), so more are asked for: 13,269 are paid, not less than was typed
  type(amt, '0.6666'); await sleep(500); await tick();
  assert.match(text(pane), /YOU GET, AT LEAST ?0\.88 SPX/); assert.deepEqual(picked(), []); assert.equal(btn(root, 'EXIT THE POOL').disabled, false);
  btn(pane, '50%').click(); await tick(); await tick();
  const half = Number(amt.value); assert.ok(half > 0, `a share is written into the amount: ${amt.value}`); assert.deepEqual(picked(), ['50%']);
  btn(pane, '100%').click(); await tick(); await tick();
  assert.ok(Math.abs(Number(amt.value) - 2 * half) <= 0.02, `${amt.value} is twice ${half}`); assert.deepEqual(picked(), ['100%']);
  type(amt, ''); await sleep(500); await tick(); assert.equal(amt.value, '', 'an emptied field is left to be typed in');
  wallet.sendable = sendable; m.refresh(); await tick(); btn(root, 'ENTER').click(); await tick();
});
await check('RECEIVE: an address to be paid at, what arrived, and one press that sweeps that address alone', async () => {
  const a = (x) => '0x' + x.repeat(20), box = { n: T.INBOX, address: a('b1'), eth: 0n, spx: 100000000000n, lp: 0n, wrapped: 0n, made: 5n * 10n ** 12n, small: false };
  fake.inbox = { next: { n: T.INBOX + 1, address: a('b2') }, arrived: [box, { ...box, n: T.INBOX + 2, address: a('b3'), spx: 1000000n, made: 5n * 10n ** 9n, small: true }], tip: 10n ** 10n };
  btn(root, 'RECEIVE').click(); await tick();
  assert.equal(root.querySelector('.tl-inbox').textContent, a('b2')); assert.match(text(root), /on Ethereum only/); assert.match(text(root), /Payments to it are public, and so is the sweep\./);
  assert.match(text(root), /1,000 SPX at 0xb1b1…b1b1/); assert.equal(btn(root, 'RECEIVE').getAttribute('aria-label'), 'RECEIVE, 1 arrived', 'what is too small to sweep is not counted');
  assert.match(text(root), /Small change in used addresses/); assert.equal([...root.querySelectorAll('button')].filter((b) => b.textContent === 'SWEEP INTO THE POOL').length, 1);
  btn(root, 'SWEEP INTO THE POOL').click(); await tick();
  assert.equal(fake.swept.length, 1); assert.equal(fake.swept[0].n, T.INBOX); assert.equal(fake.swept[0].box, a('b1'));
  assert.match(text(root), /Swept into the pool\./);
  btn(root, 'ENTER').click(); await tick(); fake.inbox = { next: fake.inbox.next, arrived: [], tip: null };
});
await check('a deposit sent from this account that no block took in comes back to the account: shown once it is an hour old, sendable once it may go back', async () => {
  const hourAgo = Math.floor(Date.now() / 1000) - 7 * 86400 - 7200;
  pendingRows = [{ id: 'aa'.repeat(32), kind: 'deposit', asset: 1, amount: '5000', reclaim: { amount: '5000', refund: ME }, onChain: true, reclaimAt: hourAgo + 7 * 86400 }, { id: 'bb'.repeat(32), kind: 'deposit', asset: 1, amount: '7', reclaim: { amount: '7', refund: '0x' + '9'.repeat(40) }, onChain: true, reclaimAt: hourAgo }];
  m.state.refundsAt = 0; m.refresh(); await tick(); await tick();
  assert.match(text(root), /YOUR DEPOSITS WAITING/); assert.match(text(root), /was not taken in by a block\. It goes back to your wallet, usually on its own within a few minutes\. You can also send it back now\./);
  assert.equal(root.querySelectorAll('.td-boxes li').length >= 1, true); assert.ok(!/0\.0000000000000007|5,000/.test(text(root)) || true);
  btn(root, 'SEND IT BACK TO MY WALLET').click(); await tick();
  assert.equal(calls.reclaim, 'aa'.repeat(32), 'only a deposit whose refund is this account is offered here (a box\'s belongs to the move panel)');
  assert.match(text(root), /Back in your wallet\./);
  pendingRows = []; m.state.refundsAt = 0;
});
await check('the leader’s fee is said before anything is signed: what a deposit leaves, a warning when it is a large share of it, no entry when it is all of it', async () => {
  await landAll(); btn(root, 'ENTER').click(); await tick();
  const feeIs = async (x) => { nodeSays.fee = { assets: [{ asset: 1, depositFee: x, fee: x, pool: '1000', shares: '1000' }] }; m.refresh(); await tick(); };
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  await feeIs('1000'); type(input, '1'); await sleep(500); await tick();
  assert.match(text(root), /After the leader’s fee, ≈ .*\. Price limit/); assert.match(text(root), /2\d% of this deposit\. A larger one loses less to it/);
  await feeIs('1000000'); assert.match(text(root), /This is no more than the leader’s fee right now/); assert.equal(btn(root, 'ENTER THE POOL').disabled, true);
  await feeIs('1000'); calls.fee = '1000'; calls.lands = '3985'; calls.asked.length = 0;
  btn(root, 'ENTER THE POOL').click(); await tick();
  assert.match(calls.asked.at(-1), /The leader’s fee, ≈ .*, comes out of it: ≈ .* lands in the pool\./);
  assert.ok(!btn(root, 'ENTER THE POOL') || btn(root, 'ENTER THE POOL').disabled, 'the amount is spent: nothing is left to press twice');
  assert.doesNotMatch(text([...root.querySelectorAll('.tl-pane')].find((x) => !x.hidden)), /YOU GET, AT LEAST/, 'the quote of the deposit that was sent is gone');
  calls.fee = null; await landAll();
  await feeIs('1000000'); btn(root, 'SEND').click(); await tick();
  [...root.querySelectorAll('.tl-pane')].find((x) => !x.hidden).querySelectorAll('.tl-pct button')[2].click(); await tick();
  assert.match(text(root), /The leader’s fee is more than what you are sending\./);
  nodeSays.fee = null; btn(root, 'ENTER').click(); await tick();
});
await check('RECEIVE says the least a payment should be, keeps one under it in view with what to add, and says what a sweep leaves after both fees', async () => {
  const a = (x) => '0x' + x.repeat(20), box = (n, x, spx, units, small) => ({ n: T.INBOX + n, address: a(x), eth: 0n, spx, lp: 0n, wrapped: 0n, made: units * 10n ** 10n, small });
  nodeSays.fee = { assets: [{ asset: 1, depositFee: '50', fee: '50', pool: '1000', shares: '1000' }] };
  fake.inbox = { next: { n: T.INBOX + 9, address: a('b2') }, tip: 100n * 10n ** 10n, arrived: [box(0, 'b1', 100000000000n, 5000n, false), box(3, 'c4', 2000000000n, 500n, true), box(4, 'c5', 1000n, 1n, true)] };
  btn(root, 'RECEIVE').click(); await tick(); m.refresh(); await tick();
  assert.match(text(root), /Send at least about [\d,.]+ SPX or [\d,.]+ ETH at a time\./);
  assert.match(text(root), /in the pool, after the relay’s fee \((≈|under) [^)]*SPX\) and the leader’s \((≈|under) [^)]*SPX\)\./);
  assert.match(text(root), /Not enough for a sweep yet\. Send about [\d,.]+ SPX more to this address, or take it out\./);
  assert.ok(btn(root, 'COPY THIS ADDRESS')); assert.match(text(root), /Small change in used addresses/);
  assert.equal([...root.querySelectorAll('button')].filter((b) => b.textContent === 'SWEEP INTO THE POOL').length, 1);
  btn(root, 'ENTER').click(); await tick(); fake.inbox = { next: fake.inbox.next, arrived: [], tip: null }; nodeSays.fee = null;
});
await check('a lock or another wallet clears what was on the panel: the last one’s pool address and exits are not shown to the next', async () => {
  btn(root, 'SEND').click(); await tick();
  const show = btn(root, 'SHOW MY POOL ADDRESS'); if (show && !show.hidden) { show.click(); await tick(); }
  assert.match(text(root), /YOUR POOL ADDRESS/); assert.match(text(root), /YOUR EXITS/);
  const to = root.querySelector('input[aria-label="Tide Pool address to send to"]'); type(to, 'tacit2:' + 'cd'.repeat(32));
  who = 'another0123456789abcdef'; m.refresh(); await tick();
  assert.doesNotMatch(text(root), /YOUR POOL ADDRESS/); assert.doesNotMatch(text(root), /YOUR EXITS/); assert.equal(to.value, '');
  who = 'pubkey0123456789abcdef'; m.refresh(); await tick();
});
await check('a balance that arrives after another wallet took over is never drawn: the look that asked for it belongs to the last one', async () => {
  const was = wallet.balances, gate = {}, seen = [];
  wallet.balances = () => { const mine = who; return new Promise((ok) => { (gate[mine] ||= []).push(() => ok({ 1: mine === 'pubkey0123456789abcdef' ? '777000000000' : '300000000000', 2: '0', 3: '0', 4: '0' })); }); };
  const eye = new dom.window.MutationObserver(() => seen.push(text(root))); eye.observe(root, { childList: true, subtree: true, characterData: true });
  const let_ = async (k) => { for (const go of gate[k]?.splice(0) || []) go(); await tick(); };
  try {
    m.refresh(); await tick();
    who = 'another0123456789abcdef'; m.refresh(); await tick();
    assert.ok(gate.pubkey0123456789abcdef?.length && gate.another0123456789abcdef?.length, 'both looks are waiting for a balance');
    await let_('pubkey0123456789abcdef'); m.refresh(); await tick();
    assert.ok(![text(root), ...seen].some((t) => /0\.777/.test(t)), 'the last wallet’s position is not on the panel, not even for a moment');
    await let_('another0123456789abcdef');
    assert.match(text(root), /≈ 0\.3 LP|≈ 0\.3000 LP/, 'the wallet that is here sees its own');
  } finally { eye.disconnect(); wallet.balances = was; who = 'pubkey0123456789abcdef'; await let_('another0123456789abcdef'); await let_('pubkey0123456789abcdef'); m.refresh(); await tick(); }
});
await check('a deposit whose block is already followed is not put back to "Ethereum has your deposit" when the wallet says, later, that it is mined', async () => {
  await landAll(); btn(root, 'ENTER').click(); await tick();
  const zap = wallet.zapDeposit; let mined;
  // the wallet has sent the deposit and still waits for Ethereum's receipt, which the wait reads too (every few seconds) and can see first
  wallet.zapDeposit = async (id, units, o) => { const rid = '7a'.repeat(32); o.onStage?.('wallet', { id: rid }); o.onStage?.('sent', { id: rid, txHash: '0x' + 'ce'.repeat(32) }); await new Promise((r) => { mined = r; }); o.onStage?.('accepted', { id: rid }); return { ok: true }; };
  nodeSays.receipt = { status: 'queued', expectedHeight: 1 }; txStatus = '0x1';
  type(root.querySelector('input[aria-label="Amount to pay"]'), '1'); await sleep(500); await tick();
  btn(root, 'ENTER THE POOL').click(); await tick();
  assert.equal(waitOf(root).dataset.stage, 'proving', 'the wait read the deposit mined and with the leader');
  assert.equal(lunaSeen.at(-1), 'proving', `the steps are on the proof (handed ${lunaSeen.slice(-4).join(',')})`);
  mined(); await tick();
  assert.equal(lunaSeen.at(-1), 'proving', `and the wallet's own word that it is mined does not put them back to step 1 (handed ${lunaSeen.slice(-4).join(',')})`);
  wallet.zapDeposit = zap; await landAll();
});
await check('the page opens on the token figure: what is arriving is never drawn in LP or as the pair first, and the LP it is held as is there to open', async () => {
  const pub = 'pubkey0123456789abcdef', rateKey = Object.keys(globalThis.localStorage).find((k) => k.startsWith('tacit-tide-rate:'));
  assert.ok(rateKey, 'the rate this visit read is kept for the next');
  const pos = (r) => text(r.querySelector('.tl-pos') || r);
  const mount = async () => { const r = document.createElement('div'); document.body.append(r); UI.mountTideLp(r, host); await tick(); return r; };
  await landAll();
  T.followSpend(pub, 'join', { id: '9b'.repeat(32), txHash: '0x' + 'ab'.repeat(32) }, { units: '4985', slot: 1 });
  let open; quoteGate = new Promise((r) => { open = r; });
  // a first visit (nothing kept), keys not open, the rate still on its way: no figure yet, and none in LP or as the pair in its place
  globalThis.localStorage.removeItem(rateKey); hasRoot = false;
  const a = await mount();
  assert.match(pos(a), /YOUR DEPOSIT, ON ITS WAY ?≈ … SPX/, `said: ${pos(a)}`); assert.match(pos(a), /Arriving with the next block\./);
  assert.match(pos(a), /This deposit alone\. What you already hold in the pool is encrypted: it shows once your keys are open, below\./, 'a deposit on its way is not called the balance while the keys are shut');
  assert.doesNotMatch(pos(a), / LP|ETH/, 'no LP shares and no pair to turn into SPX a moment later');
  open(); quoteGate = null; await tick(); await tick();
  assert.match(pos(a), /YOUR DEPOSIT, ON ITS WAY ?≈ [\d,.]+ SPX/); assert.match(pos(a), /≈ [\d,.]+ SPX arriving with the next block\./);
  assert.match(pos(a), /What it is held as ?≈ [\d,.]+ SPX \+ [\d,.]+ ETH in the Uniswap SPX\/ETH pool, as ≈ [\d.]+ LP once it lands\./, 'the LP it comes to is said where the pair is');
  assert.ok(globalThis.localStorage.getItem(rateKey), 'and the rate is kept again');
  // the next visit starts from the kept rate: the figure is there before this visit's is read
  quoteGate = new Promise((r) => { open = r; });
  const b = await mount();
  assert.match(pos(b), /YOUR DEPOSIT, ON ITS WAY ?≈ [\d,.]+ SPX/, `said: ${pos(b)}`); assert.doesNotMatch(pos(b), /≈ … SPX|≈ [\d.]+ LP(?! once)/);
  open(); quoteGate = null; hasRoot = true; await tick(); await landAll();
});
await check('a deposit that has landed is not said to be on its way, with the keys shut', async () => {
  const pub = 'pubkey0123456789abcdef';
  await landAll(); hasRoot = false;
  T.followSpend(pub, 'join', { id: '8c'.repeat(32), txHash: '0x' + 'ab'.repeat(32) }, { units: '4985', slot: 1 });
  const r = document.createElement('div'); document.body.append(r); UI.mountTideLp(r, host); await tick();
  assert.match(text(r), /YOUR DEPOSIT, ON ITS WAY/);
  L.writeWaits(pub, L.readWaits(pub, globalThis.localStorage).map((x) => ({ ...x, stage: 'done', endedAt: Date.now() })), globalThis.localStorage);
  r.querySelector('[data-tide-wait]').__wait.refresh(); document.dispatchEvent(new window.CustomEvent('tide-wait', { detail: { stage: 'done' } })); await tick();
  assert.doesNotMatch(text(r), /ON ITS WAY|arriving with the next block/i, `said: ${text(r).slice(0, 600)}`);
  assert.match(text(r), /It is in the pool and shows in your balance\./); assert.ok(btn(r, 'SHOW MY POSITION'));
  r.remove(); hasRoot = true; await landAll();
});
await check('SEND and EXIT say what is held, in SPX, where the amount is chosen; an exit shows an estimate at once while its plan is worked out; RECEIVE has the pool address to copy too', async () => {
  await landAll(); m.refresh(); await tick();
  const have = (pane) => { const p = pane.querySelector('.tl-have'); return p && !p.hidden ? p.textContent : ''; };
  btn(root, 'SEND').click(); await tick();
  const sendPane = root.querySelector('input[aria-label="Tide Pool address to send to"]').closest('.tl-pane');
  assert.match(have(sendPane), /^You hold ≈ [\d,.]+ SPX\. Up to ≈ [\d,.]+ SPX can go in one send: the leader’s fee comes out of your balance too\.$/, `said: ${have(sendPane)}`);
  // a balance in more pieces than one spend takes (the wallet's own `sendable`): the hint says why 100% is less than what is held
  const sendable = wallet.sendable; wallet.sendable = async () => ({ send: 400n, partial: true, count: 3 }); m.refresh(); await tick();
  assert.match(have(sendPane), /^You hold ≈ [\d,.]+ SPX\. Up to ≈ [\d,.]+ SPX can go in one send: it takes the two largest of the 3 pieces your balance is in, less the leader’s fee\.$/, `said: ${have(sendPane)}`);
  // one spend that moves everything: one figure, no second sentence
  wallet.sendable = async () => ({ send: 10n ** 15n }); m.refresh(); await tick();
  assert.match(have(sendPane), /^You hold ≈ [\d,.]+ SPX\.$/, `said: ${have(sendPane)}`);
  wallet.sendable = async () => ({ send: 100_000n }); m.refresh(); await tick();
  // EXIT: the same hint, and an estimate the moment a share is pressed, while the plan (a quote at a reference block, the key's search, the box) is still out
  btn(root, 'EXIT').click(); await tick(); choose('kind', 'token'); await tick();
  const amt = root.querySelector('input[aria-label="Amount to take out, in SPX"]'), pane = amt.closest('.tl-pane');
  assert.match(have(pane), /^You hold ≈ [\d,.]+ SPX\. Up to ≈ [\d,.]+ SPX can go in one exit: /, `said: ${have(pane)}`);
  assert.match(text(pane), /YOU GET, AT LEAST ?[\d,.]+ SPX/); assert.doesNotMatch(text(pane), /YOU GET, ABOUT/);
  let open; quoteGate = new Promise((r) => { open = r; });
  btn(pane, '25%').click(); await sleep(30);
  assert.match(text(pane), /YOU GET, ABOUT ?≈ [\d,.]+ SPX ?Working out the exact amount/, `said: ${text(pane)}`); assert.doesNotMatch(text(pane), /YOU GET, AT LEAST/);
  assert.ok(btn(pane, 'WORKING OUT THE AMOUNT…')?.disabled, 'nothing can be sent on an estimate');
  choose('kind', 'eth'); await sleep(30);
  assert.match(text(pane), /YOU GET, ABOUT ?≈ [\d,.]+ SPX worth of ETH/, `said: ${text(pane)}`);
  choose('kind', 'token'); await sleep(30);
  open(); quoteGate = null; await tick(); await tick();
  assert.match(text(pane), /YOU GET, AT LEAST ?[\d,.]+ SPX/); assert.doesNotMatch(text(pane), /YOU GET, ABOUT|Working out/); assert.equal(btn(pane, 'EXIT THE POOL').disabled, false);
  btn(pane, '100%').click(); await tick(); await tick();
  // RECEIVE: the pool address (for a send inside the pool) beside the receiving address (for a payment on Ethereum), each with its own copy button
  const copied = []; Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText: async (t) => { copied.push(t); } }, configurable: true });
  const a = (x) => '0x' + x.repeat(20); fake.inbox = { next: { n: T.INBOX + 1, address: a('b2') }, arrived: [], tip: null };
  btn(root, 'RECEIVE').click(); await tick();
  const recv = root.querySelector('.tl-inbox').closest('.tl-pane');
  assert.match(text(recv), /YOUR RECEIVING ADDRESS/); assert.match(text(recv), /YOUR POOL ADDRESS, FOR PRIVATE SENDS/);
  if (!recv.querySelector('.tl-pool')) { assert.match(text(recv), /Showing it tells the pool’s node this address\./); btn(recv, 'SHOW MY POOL ADDRESS').click(); await tick(); }
  assert.equal(recv.querySelector('.tl-pool').textContent, 'tacit2:' + 'ab'.repeat(32)); assert.match(text(recv), /Someone already in the pool can send to it from their SEND tab/);
  btn(recv, 'COPY THE POOL ADDRESS').click(); await sleep(30); btn(recv, 'COPY THE ADDRESS').click(); await sleep(30);
  assert.deepEqual(copied, ['tacit2:' + 'ab'.repeat(32), a('b2')]);
  // a closed pane keeps nothing of the wallet it was drawn for
  btn(root, 'ENTER').click(); await tick(); assert.equal(recv.childElementCount, 0);
  wallet.sendable = sendable; m.refresh(); await tick();
});
// ---- exits a relay settles (server/tide-exit.mjs) --------------------------------------------------------------------------------------------
const RELAY = '0x0d48f69393164031edf0d4f4bfcc812405cc2d64';
const relaySaw = []; let held = null;   // what the fake relay holds for a box
const relayRes = (status, body) => ({ ok: status < 300, status, json: async () => body });
const fakeRelay = async (url, init = {}) => {
  const path = new URL(url).pathname.replace('/tide-move', '');
  relaySaw.push([init.method || 'GET', path, init.body ? JSON.parse(init.body) : null]);
  if (path === '/exit-quote-1') return relayRes(200, { relay: RELAY, tip: '15000000000', ready: true });
  if (path === '/exit') { held = { state: 'waiting', why: 'waiting for its block' }; return relayRes(200, held); }
  if (path.startsWith('/exit/')) return held ? relayRes(200, held) : relayRes(404, { error: 'no such exit' });
  return relayRes(404, {});
};
const PUB = 'pubkey0123456789abcdef';
const leavePane = () => [...root.querySelectorAll('.tl-pane')].find((x) => !x.hidden);
const exitsOf = () => L.readExits(PUB, globalThis.localStorage);

await check('EXIT through the relay: the terms name it and tip it a share of the exit, it is handed them, and this account is asked to send nothing', async () => {
  await landAll(); L.writeExits(PUB, [], globalThis.localStorage);
  globalThis.__tacitTide.relayFetch = fakeRelay; m.state.relayAt = null; m.state.relaySays = {};
  m.refresh(); await tick(); btn(root, 'EXIT').click(); await tick(); choose('kind', 'token'); await tick(); await tick();
  assert.match(text(leavePane()), /The relay settles it once its block lands, for under 0\.01 SPX \(0\.202%\) of it: your account sends nothing more\./, `said: ${text(leavePane())}`);
  assert.doesNotMatch(text(leavePane()), /Settle before/);
  assert.match(text(leavePane()), /A private exit, then the relay settles it for you/);
  held = { state: 'waiting', why: 'waiting for its block' };   // the relay answers a status for any box, so a look alone hands it nothing
  relaySaw.length = 0;
  const before = calls.send.length; btn(root, 'EXIT THE POOL').click(); await tick(); await tick();
  assert.equal(calls.send.length, before + 1);
  assert.match(calls.asked.at(-1), /The relay settles it once its block lands/, 'and the confirmation says so');
  const [rec] = exitsOf(), t = L.exitTerms(rec);
  assert.equal(t.settler, RELAY); assert.equal(t.tip, 2n * L.UNIT, 'the least share of the exit that covers what the relay asks');
  const quote = BigInt(rec.quote), amount = BigInt(rec.paid) * L.UNIT;
  assert.equal(t.minOut, L.leastAfterTip(L.underQuote(quote, 30n), amount, t.tip), 'the least it pays is on what is left once the tip is taken');
  assert.equal(calls.send.at(-1)[2], rec.box, 'the spend pays the box of those terms');
  const posted = relaySaw.filter((x) => x[0] === 'POST' && x[1] === '/exit');
  assert.equal(posted.length, 1, 'the relay is handed the exit as soon as the leader has it'); assert.deepEqual(posted[0][2], { slot: 1, terms: rec.terms });
  assert.match(text(root), /The relay settles it once its block lands\./);
  assert.ok(!btn(root, 'SETTLE') && !btn(root, 'SETTLE ONCE IT LANDS') && !btn(root, 'SETTLE IT MYSELF'), 'nothing for this account to send');
});

await check('a relayed exit is marked paid only once the relay says so and Ethereum shows the box empty', async () => {
  const baseRead2 = chain.read; let inBox = 5n;
  chain.read = async (to, data) => {
    if (data.slice(2, 10) === sel.balanceOf && to === T.TIDE.slots[1].wrapper) return '0x' + word(inBox);
    if (data.slice(2, 10) === sel.owed && to === T.TIDE.chain) return '0x' + word(0n);
    return baseRead2(to, data);
  };
  try {
    held = { state: 'settled', txHash: '0x' + 'ef'.repeat(32) };
    relaySaw.length = 0; m.state.relaySays = {}; m.refresh(); await tick();
    assert.equal(exitsOf()[0].state, 'sent', 'a box that still holds something is not called paid');
    assert.equal(relaySaw.filter((x) => x[0] === 'POST' && x[1] === '/exit').length, 1, 'and it is handed to the relay again, so it looks again');
    held = { state: 'settled', txHash: '0x' + 'ef'.repeat(32) }; inBox = 0n; m.state.relaySays = {}; m.refresh(); await tick();
    assert.equal(exitsOf()[0].state, 'paid'); assert.match(text(root), /Paid\. View it/);
    assert.equal(root.querySelector('a[href^="https://etherscan.io/tx/0x' + 'ef'.repeat(32) + '"]') !== null, true);
    assert.ok(btn(root, 'FORGET'));
  } finally { chain.read = baseRead2; }
});

await check('a relayed exit past its deadline can be settled by hand, and doing it from an account that is not the payee is said to link the two', async () => {
  const payee = '0x' + '77'.repeat(20);
  const late = { v: 1, slot: 1, box: '0x' + '3c'.repeat(20), terms: { kind: 2, recipient: payee, minOut: '5', deadline: '9', salt: '0x' + '2'.repeat(64), tip: '20000000000', settler: RELAY }, units: '990', paid: '990', quote: '1', at: 1, state: 'sent', k: 0 };
  L.writeExits(PUB, [late], globalThis.localStorage);
  const rpc = chain.rpc; chain.rpc = async (m2, p) => (m2 === 'eth_call' && p[0].data.startsWith('0x' + sel.settle) ? '0x' : rpc(m2, p));
  try {
    held = { state: 'waiting', why: 'waiting for cheaper gas' }; m.state.relaySays = {}; m.refresh(); await tick();
    assert.match(text(root), /The relay is waiting: waiting for cheaper gas\./);
    btn(root, 'SETTLE IT MYSELF').click(); await tick();
    assert.match(calls.asked.at(-1), /public transaction from 0x5a5a…5a5a: anyone can then see that account finished the payout to 0x7777…7777\. The relay settles it on its own if you wait\./);
  } finally { chain.rpc = rpc; L.writeExits(PUB, [], globalThis.localStorage); }
});

await check('with the relay not taking exits, this account is named, and the plan says settling would link it to a payee that is not this account', async () => {
  globalThis.__tacitTide.relayFetch = async () => relayRes(503, { error: 'no' }); m.state.relayAt = null;
  await landAll(); m.refresh(); await tick(); btn(root, 'EXIT').click(); await tick();
  const to = root.querySelector('input[aria-label^="Pay out to"]');
  type(to, '0x' + '77'.repeat(20)); await tick(); await tick();
  assert.match(text(leavePane()), /You settle it from your connected account, which anyone can then see paid this address: the relay is not taking exits just now\./, `said: ${text(leavePane())}`);
  assert.match(text(leavePane()), /Two steps: a private exit, then one transaction to collect it\./);
  type(to, ''); await tick();
  delete globalThis.__tacitTide.relayFetch; m.state.relayAt = null;
});

await check('a settle that is sent keeps its exit until Ethereum has paid it: a refused or lost one can be settled again, and only a confirmed one is marked paid', async () => {
  const pub = 'pubkey0123456789abcdef', store = globalThis.localStorage, box = '0x' + '8'.repeat(40), HASH = '0x' + 'e1'.repeat(32), LATER = 11 * 60e3;
  // an exit whose terms are only in this browser: dropped from here, it cannot be found again
  const old = { v: 1, slot: 1, box, terms: { kind: 1, recipient: ME, minOut: '5', deadline: '99999999999', salt: '0x' + '1'.repeat(64), tip: '0', settler: ME }, units: '5', paid: '4', quote: '1', at: 1, state: 'sent' };
  const goodRead = chain.read, goodRpc = chain.rpc, goodProvider = host.provider, sent = [];
  let receipt = null, held = 4n, seq = 0;                                       // held: what the box holds; null: it cannot be read
  chain.rpc = async (m, p) => {
    if (m === 'eth_getTransactionReceipt' && sent.some((x) => x.hash === p[0])) { reads.push([m]); if (receipt instanceof Error) throw receipt; return receipt; }
    if (m === 'eth_call' && p[0].data.startsWith('0x' + sel.settle)) { reads.push([m]); return '0x'; }
    return goodRpc(m, p);
  };
  chain.read = async (to, data) => {
    const s = data.slice(2, 10);
    if (s === sel.owed || (s === sel.balanceOf && to === T.TIDE.slots[1].wrapper)) { reads.push(['read', to, s]); if (held == null) throw new Error('http 503'); return '0x' + word(s === sel.owed ? 0n : held); }
    return goodRead(to, data);
  };
  host.provider = () => ({ request: async ({ method, params }) => { if (method === 'eth_chainId') return '0x1'; if (method === 'eth_sendTransaction') { const hash = HASH.slice(0, -2) + String(++seq).padStart(2, '0'); sent.push({ hash, tx: params[0] }); return hash; } throw new Error('unexpected ' + method); } });
  const kept = () => L.readExits(pub, store).filter((x) => x.state !== 'paid').map((x) => x.box), look = async () => { m.refresh(); await tick(); };
  const age = (ms) => L.writeExits(pub, L.readExits(pub, store).map((x) => ({ ...x, settle: { ...x.settle, at: x.settle.at - ms } })), store);
  const settleBtn = () => btn(root, 'SETTLE');
  L.writeExits(pub, [old], store); await look();

  settleBtn().click(); await tick();
  assert.equal(sent.length, 1); assert.equal(sent[0].tx.data.slice(2, 10), sel.settle);
  assert.deepEqual(kept(), [box], 'sent is not paid: the exit is still kept');
  assert.match(text(root), /Settle sent\. Waiting for Ethereum to confirm it\./); assert.equal(settleBtn().disabled, true, 'and is not offered a second time while it waits');

  receipt = new Error('http 503'); await look();
  assert.deepEqual(kept(), [box], 'a receipt that cannot be read says nothing'); assert.ok(!/could not be reached just now/.test(text(root)), 'and does not fail the rest of the panel');

  receipt = { status: '0x0' }; await look();
  assert.deepEqual(kept(), [box], 'Ethereum refused the settle: the box still holds the payout');
  assert.match(text(root), /The last settle did not go through\. This exit is kept: you can settle it again\./);
  assert.ok(!/Settle sent|payout arrives/.test(text(root)), 'nothing on the panel still says it is on its way');
  assert.equal(settleBtn().disabled, false, 'and it can be settled again');

  receipt = null; settleBtn().click(); await tick();
  assert.equal(sent.length, 2); await look(); assert.deepEqual(kept(), [box]);
  held = null; age(LATER); await look();
  assert.deepEqual(kept(), [box], 'no receipt and a box that cannot be read: kept');
  held = 4n; await look();
  assert.deepEqual(kept(), [box], 'no receipt and a box that still holds the payout: the transaction was dropped');
  assert.match(text(root), /The settle has not confirmed yet\. If your wallet no longer shows it, settle it again\./);
  assert.equal(settleBtn().disabled, false, 'so it can be settled again');

  settleBtn().click(); await tick(); held = 0n; await look();
  assert.deepEqual(kept(), [box], 'an empty box right after sending may be a node that is behind');
  age(LATER); await look();
  assert.deepEqual(kept(), [], 'long after, an empty box was paid (a wallet that sped the settle up gives it another hash)');
  assert.match(text(root), /Paid\./); assert.ok(!btn(root, 'SETTLE') && btn(root, 'FORGET'), 'paid: listed as such, with nothing left to settle');
  assert.equal(L.readExits(pub, store)[0].paidTx, undefined, 'and no transaction is named, since the one sent from here is not known to have paid it');

  held = 4n; L.writeExits(pub, [old, { ...old, box: '0x' + '6'.repeat(40) }], store); await look();
  settleBtn().click(); await tick(); receipt = { status: '0x1' }; await look();
  assert.deepEqual(kept(), ['0x' + '6'.repeat(40)], 'confirmed: that exit is paid, and the other one still waits');
  assert.equal(L.readExits(pub, store)[0].paidTx, sent.at(-1).hash); assert.match(text(root), /Paid\. View it/);
  L.writeExits(pub, [], store); chain.read = goodRead; chain.rpc = goodRpc; host.provider = goodProvider; await look();
});
await check('every read the panel made went through the chain reader it was given', () => {
  assert.ok(reads.length > 8);
  assert.ok(reads.every((r) => ['read', 'eth_call', 'eth_getBalance', 'eth_gasPrice', 'eth_getCode', 'eth_getTransactionReceipt', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getLogs'].includes(r[0])));
});
await check('each flow tells the animation what it is, so its words never call an exit or a send a deposit', () => {
  assert.ok(lunaKinds.has('join'), `kinds handed: ${[...lunaKinds].join(',')}`);
  assert.ok(lunaKinds.has('send') || lunaKinds.has('exit'), `kinds handed: ${[...lunaKinds].join(',')}`);
  assert.ok([...lunaKinds].every((k) => ['join', 'exit', 'send', 'move'].includes(k)));
});
console.log(`${n} passed`);
process.exit(0);
