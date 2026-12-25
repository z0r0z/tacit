// The Starfish beta card at the top of /starfish/: deposit, send and withdraw with the wallet of /starfish/wallet/. Nothing of the wallet is
// loaded until the reader presses Connect. Chain reads and the node go through the private route, as on the wallet page.
import { walletRpcFetch, apiFetch } from '/private-route.js?cb=f1dd6e36';
import * as walletPrompts from '/wallet-prompts.js';
import { VIRTUAL, sharePrice, depositsRead } from '/starfish/tracker-core.js?cb=5a513525';
import { readSfPoints, sfPointsRate, sfWalletPerDay } from '/trade/lp-campaign.js?cb=22946704';
import { moveOpen, tornadoOpen } from '/starfish/wallet/config.js?cb=32e13e24';
import { keep, forget, recall, stillConnected } from '/starfish/wallet/remember.js?cb=a3fe7d9a';
import { V2_ALPHA, V2_ASSETS, V2_CONTRACTS, STABLE_PAY, stableZapOf, VALUE_DECIMALS, assetOf, classifyRecipient, directAvailable, directConfirmText, feeShown, formatValue, parseUnits, readV2Fee, readV2State } from '/starfish/wallet/starfish-v2.js?cb=8dbd9ecd';
import { paintTacit2 } from '/starfish/wallet/tacit2-id.js?cb=b75e7d3b';
// A yes or no in the page's own sheet (/ask.js), in place of the browser's "tacit.finance says" box. A `confirm` that is not the browser's own (a test's) or a
// place with no page is asked as before and answers at once; in a page the answer is a promise, so callers await it (`whenYes` for a handler that cannot).
const askYes = (text, opts) => {
  const c = globalThis.confirm, native = () => (typeof c === 'function' ? !!c(text) : false);
  if (!globalThis.document?.body || typeof c !== 'function' || !/\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(c))) return native();
  return import('/ask.js?cb=34b00aa3').then((m) => m.ask(text, opts), native);
};
const whenYes = (answer, fn) => { if (answer === true) fn(); else if (answer && typeof answer.then === 'function') answer.then((yes) => { if (yes) fn(); }, () => {}); };

const $ = (id) => document.getElementById(id);
const card = $('sf-card');
const URLS = ['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];
const WSTETH_COST = '20a67ade';
// How long a deposit waits for the block that takes it in, by the chain's own record (613 deposits to 2026-12-25: half within 17 minutes, nine in ten within 37; 21 and 39 over the last three days).
const WAIT = 'about 20 minutes';
// the last row under the amount; the words behind it say it whole, with whatever else is worth knowing about the wait
const lands = (...more) => ['Lands in', WAIT, ['A block takes it in, usually within 40 minutes', ...more].join('. ') + '.'];
const no = () => Promise.reject(new Error('The private route is not answering, so nothing was sent to the Starfish node. Try again in a minute.'));

const S = { move: false, gift: null, tab: 'deposit', asset: V2_ASSETS[0], yield: false, payEth: false, swap: null, payStable: null, stableIn: true, stable: null, outStable: null, outQ: null, swaps: [], address: null, provider: null, root: null, busy: false, fee: null, feeAt: 0, balances: null, rate: null, pools: null, boxes: {}, view: null, pub: {}, lock: false, opening: false, flight: null, flights: [] };
const COMBINE_FIRST = 'Combine your notes first', COMBINE_LABEL = 'Combine notes';
const TOKEN_OF = 'bae667bc', BALANCE_OF = '70a08231';
// a name a withdrawal may be typed as: the wallet reads the Ethereum address it points to
const PAYS_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(wei|gwei|eth)$/i;
let lib = null;
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const RECOVERY = '/starfish/wallet/#deposit-recovery';
let displayedDeposit = null;
const say = (text, { bad = false, wallet = false, recovery = false, deposit = null, combine = null, pair = false } = {}) => {
  displayedDeposit = deposit;
  const el = $('sfc-say');
  el.textContent = text || '';
  el.toggleAttribute('data-bad', bad);
  if (text && (wallet || recovery)) {
    const a = document.createElement('a');
    a.href = recovery ? RECOVERY : '/starfish/wallet/';
    a.textContent = recovery ? 'Open deposit recovery' : 'Open wallet';
    el.append(' ', a);
  }
  // the one-click fix for "no two notes cover this": merge the notes first (the asset's id rides on the button)
  if (text && combine != null) { const b = document.createElement('button'); b.type = 'button'; b.className = 'sfc-mini'; b.dataset.combine = String(combine); b.textContent = COMBINE_FIRST; el.append(' ', b); }
  // the browser's wallet was asked straight away and did not connect: a phone's wallet app is one press away
  if (text && pair) { const b = document.createElement('button'); b.type = 'button'; b.className = 'sfc-mini'; b.dataset.pair = ''; b.textContent = 'Use WalletConnect instead'; el.append(' ', b); }
};

function showRevert(hash, currentPress = false) {
  if (currentPress || (hash && hash === displayedDeposit)) say('Ethereum transaction reverted. Check your wallet before trying again.', { bad: true, recovery: true });
}

// The unversioned prompt module may still be cached from a previous release.
function requirePromptGuard() {
  if (typeof walletPrompts.checkedPrompt !== 'function') {
    throw Object.assign(new Error('Reload this page to update the wallet connection.'), { code: 4100, reloadWallet: true });
  }
  walletPrompts.assertPromptProvider?.(S.provider);
}

// An account change can end the session during either provider prompt, even
// if the same account reconnects before the request resolves.
function sessionProvider(p) {
  const session = reads, from = S.address;
  if (!p || !from) throw new Error('Connect an Ethereum wallet first.');
  function check() {
    if (session !== reads || from !== S.address || p !== S.provider) {
      throw Object.assign(new Error('Wallet changed. Please try again.'), { code: 4100 });
    }
  }
  requirePromptGuard();
  return {
    from,
    request(args, beforeSend) {
      check();
      return walletPrompts.checkedPrompt(p, args, () => {
        check();
        beforeSend?.();
      });
    },
  };
}

async function sendMainnet(p, tx, beforeSend) {
  const wallet = sessionProvider(p);
  if (BigInt(await wallet.request({ method: 'eth_chainId' })) !== 1n) {
    await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
  }
  return wallet.request({ method: 'eth_sendTransaction', params: [{ ...tx, from: wallet.from }] }, beforeSend);
}

// The wallet and its host, made once, on the first Connect.
function load() {
  return (lib ||= Promise.all([
    import('/vendor/tacit-deps.min.js'), import('/evm-wallet.js?cb=582e49cb'), import('/json-rpc.js?cb=03f17406'), import('/starfish/wallet/starfish-v2-wallet.js?cb=1c681c3f'), import('/starfish/wallet/wc.js?cb=ce260420'),
  ]).then(([d, ew, jr, wm, wc]) => {
    const routed = walletRpcFetch(1);
    const logsRoute = walletRpcFetch(1);   // the block records are read through the route too, on a route of their own: when a heavy log read fails it, only log reads rest, not the card's other reads
    const rpc = jr.jsonRpc(URLS, routed);
    const swapRoute = walletRpcFetch(1, { sensitive: () => true });
    const swapEach = URLS.map((u) => jr.jsonRpc([u], swapRoute));
    const each = URLS.map((u) => jr.jsonRpc([u], routed));
    const callData = (to, data) => [{ to, data }, 'latest'];
    const read = (to, data) => rpc('eth_call', callData(to, data));
    try { wc.startWalletConnect(URLS[1]); } catch { /* the browser wallet still works */ }   // a wallet app paired through WalletConnect, for a phone with no wallet extension
    const evm = ew.makeEvmWallet({ secp: d.secp, sha256: d.sha256, hmac: d.hmac, keccak256: d.keccak_256, bytesToHex: d.bytesToHex, hexToBytes: d.hexToBytes, prfBytesToScalar: (b) => b, netName: 'mainnet' });
    const provider = () => S.provider || evm.provider();
    wm.configureV2Wallet({
      chainId: 1,
      exitAndCall: true,
      owner: () => S.address,
      keccak: d.keccak_256,
      read,
      readEach: async (to, data) => (await Promise.allSettled(each.map((r) => r('eth_call', callData(to, data))))).map((r) => (r.status === 'fulfilled' ? r.value : null)),
      readAt: (to, data, block = 'latest') => rpc('eth_call', [{ to, data }, block]),
      getBlock: (block = 'latest') => rpc('eth_getBlockByNumber', [block, false]),
      logSpans: true,   // (getLogs reads the range it is given)
      getLogs: async (filter) => {
        // public events since the deployment, in windows of 9,500 blocks (our gateway takes 50,000 and mevblocker takes the rest), read through the route like every other read
        const born = String(filter.address).toLowerCase() === '0x000000000000001a8f86d612db457d7c0252a282' ? 26645808n : 26599069n;
        const given = BigInt(filter.fromBlock && /^0x/.test(filter.fromBlock) ? filter.fromBlock : 0);
        const node = jr.jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://rpc.mevblocker.io'], logsRoute, { timeoutMs: 8_000 }), last = /^0x/.test(filter.toBlock || '') ? BigInt(filter.toBlock) : null, head = last ?? BigInt(await node('eth_blockNumber', [])), asks = [];
        for (let a = given > born ? given : born; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : last == null ? 'latest' : filter.toBlock }]));
        return (await Promise.all(asks)).flat();
      },
      intentReads: async (to, data) => (await Promise.allSettled(swapEach.map((r) => r('eth_call', callData(to, data))))).map((r) => r.status === 'fulfilled' ? r.value : null),
      intentReceipt: hash => wm.depositReceiptFrom(swapEach, hash),
      depositReceipt: hash => wm.depositReceiptFrom(each, hash),
      txStatus: async hash => wm.minedTxStatus(hash, await wm.depositReceiptFrom(each, hash)),
      sendTx: async ({ to, data, value = 0n, onWalletPhase }) => {
        onWalletPhase?.('prepare');
        return sendMainnet(provider(), { to, data, value: '0x' + BigInt(value).toString(16) }, () => onWalletPhase?.('submit'));
      },
      // the wallet takes the permit's signature as its 65 bytes; evm-wallet answers it split
      signErc2612: async (p) => { const { v, r, s } = await evm.signErc2612({ ...p, provider: await onEthereum(provider()) }); return r + s.slice(2) + v.toString(16).padStart(2, '0'); },
      signTypedData: async (typed, who) => (await onEthereum(provider())).request({ method: 'eth_signTypedData_v4', params: [who || S.address, JSON.stringify(typed)] }),
    });
    return { evm, read, rpc, factory: wm.default, outQuote: wm.stableOutQuote, outCheck: wm.stableOutCheck, usdsRoom: wm.usdsRoom, stableRoom: wm.stableRoom };
  }).catch((e) => { lib = null; throw e; }));
}
// With more than one wallet installed the reader chooses, on the sheet the rest of the site uses.
const pick = (list) => import('/trade/sign-in.js?cb=0ab4f3fe').then((m) => m.pickWalletSheet(list));
const wallet = () => (S.root ? globalThis.__tacitV2Wallet.forRoot(S.root) : null);

// The wallet's wasm is 2 MB: fetched while the wallet asks for its signature (or while a kept wallet reopens), not after.
let warmed = false;
function warmWasm() {
  if (warmed) return;
  warmed = true;
  fetch('/starfish/wallet/tacit_wallet_v2_bg.wasm', { credentials: 'same-origin' }).catch(() => { warmed = false; });
}
let viaPair = false;   // the next connect is WalletConnect's, by the button above
async function connect() {
  warmWasm();
  const wc = viaPair; viaPair = false;
  const { evm } = await load();
  if (!S.address) {
    // the one wallet this browser has is asked at once, with no list to pick from
    const c = await evm.connect(wc ? { pick, wc } : { pick, direct: true }).catch((e) => {
      if (!wc && evm.canPair()) throw Object.assign(new Error(e?.message || String(e)), { code: e?.code, pair: true });
      throw e;
    });
    S.address = '0x' + String(c.address).replace(/^0x/, '').toLowerCase();
  }
  say('Sign the Starfish wallet message in your wallet.');
  const root = await evm.deriveV2Root({ pick, expect: S.address });
  S.provider = evm.provider();
  S.root = root;
  keep(S.address, root);
  say('');
  paint();
  balances();
  warnOnReopen();
}

// Only the reopening session may show the result of the receipt check.
async function warnOnReopen() {
  const session = reads, mine = flow;
  try {
    const w = wallet();
    if (await w?.hasUncertainDeposit?.() && session === reads && mine === flow && w === wallet() && !$('sfc-say').textContent) {
      say('An earlier deposit may have been sent. Check your wallet activity before depositing again.', { bad: true, wallet: true });
    }
  } catch { /* A failed read must not block opening the wallet. */ }
}

// A wallet opened here before comes back open, with nothing asked.
let lateOn = false;
async function resume() {
  let timer = null;
  const got = await recall(async () => {
    if (lateOn) return (await load()).evm;            // asked again for a wallet that was not ready: nothing on the card changes unless it opens
    S.opening = true; paint();
    timer = setTimeout(() => { S.opening = false; paint(); }, 8000);
    warmWasm();
    return (await load()).evm;
  }).finally(() => { clearTimeout(timer); if (S.opening) { S.opening = false; paint(); } });
  if (!got && lib && !lateOn) { lateOn = true; (await load()).evm.onLate(resume); }
  if (!got || S.root || S.busy) return;
  const { evm } = await load();
  S.address = got.address;
  S.provider = evm.provider();
  S.root = got.root;
  paint();
  balances();
  warnOnReopen();
}

// Asked at a press that ends in coins: the chime's sound opens while the proof and the wallet take their time, so the chime rings with the coins and the page never stands
// still for it (reward-pop.js says why a first sound does that).
function warmCheer() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  import('/reward-pop.js?cb=a0245442').then(({ warmChime }) => warmChime(), () => {});
}
// The front page's TAC coins (reward-pop.js), without its points figure.
function cheer(anchor = $('sfc-go')) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  import('/reward-pop.js?cb=a0245442').then(({ rewardPop, chime }) => {
    // the coins first, their chime once they are on the screen: where the sound could not be opened ahead (warmCheer), a browser takes about 0.2 s to open it, and the coins do not wait
    rewardPop(anchor, { pts: 1, sound: false });
    const label = document.querySelector('body > .rpop:last-child b');
    if (label) label.style.display = 'none';
    requestAnimationFrame(() => requestAnimationFrame(() => chime()));
  }, () => {});
}
let flow = 0;   // a press owns the status line until the next one
// While a press is under way the form keeps its place on the screen: a row or a line that comes or goes above it moves the page, not the button under the finger.
let holding = false;

// A disconnected wallet's outstanding read must not block or update the next session.
const newReads = () => ({ reverted: new Set(), busy: false, again: false, started: 0, finished: 0, updated: 0, failed: false });
let reads = newReads();
function clearSession() {
  flow++; holding = false;
  S.busy = false; S.lock = false; S.opening = false; S.taking = null;
  S.address = null; S.provider = null; S.root = null;
  S.balances = null; S.view = null; S.boxes = {}; S.flight = null; S.flights = [];
  resetSwaps();
  reads = newReads();
  paintRead();
  say('');
  paint();
}
function paintRead() {
  const { busy, started, updated, failed } = reads;
  const now = Date.now(), minutes = Math.floor((now - updated) / 60_000);
  const age = !updated ? '' : minutes < 1 ? 'Updated less than a minute ago' : `Last updated ${minutes} min ago`;
  const state = busy && (failed || now - started >= 2000) ? 'Updating balances…'
    : failed ? (updated ? 'Couldn’t refresh balances.' : 'Couldn’t load balances.') : '';
  $('sfc-read').toggleAttribute('hidden', !S.root || !(state || age));
  if ($('sfc-read-state').textContent !== state) $('sfc-read-state').textContent = state;
  if ($('sfc-age').textContent !== age) $('sfc-age').textContent = age;
  $('sfc-retry').toggleAttribute('hidden', !failed || busy);
}
// A read already in flight can still return the pre-revert journal. Keep the
// correction local to this session and this attempt, including its transaction.
const attempt = (id, hash) => JSON.stringify([String(id), String(hash).toLowerCase()]);
function withoutReverts(view) {
  if (!view || !reads.reverted.size) return view;
  const totals = { ...view.totals };
  const rows = view.rows.map(row => {
    if (row.kind !== 'deposit' || row.state === 'landed' || !reads.reverted.has(attempt(row.id, row.txHash))) return row;
    // Only states counted by activity.totalsOf contribute to arriving.
    const sum = totals[row.asset];
    if (sum && ['open', 'sent', 'waiting', 'restarting', 'resending', 'stalled'].includes(row.state)) {
      const rest = sum.arriving - BigInt(row.units);
      totals[row.asset] = { ...sum, arriving: rest > 0n ? rest : 0n };
    }
    return { ...row, state: 'failed' };
  });
  return { ...view, rows, totals };
}
async function balances() {
  const w = wallet(), r = reads;
  if (!w) return;
  if (r.busy) { r.again = true; return; }
  r.busy = true;
  r.started = Date.now();
  paintRead();
  try {
    const v = await w.view();
    if (r !== reads || w !== wallet()) return;
    settleFlights(v.rows || []);
    S.view = withoutReverts(v);
    S.balances = v.balances;
    r.updated = Date.now();
    r.failed = false;
    for (const row of v.rows) if (row.kind === 'deposit' && row.state === 'failed') showRevert(row.txHash);
  } catch {
    r.failed = true;
  } finally {
    if (r === reads) {
      r.busy = false;
      r.finished = Date.now();
      paintRead();
      paint();
      if (r.again) { r.again = false; balances(); }
    }
  }
}
const waiting = () => !!S.view?.rows.some((r) => r.state === 'sent' || r.state === 'waiting');

// What is on its way, and what became of it. A row is solid ("Landed") only once the wallet has scanned and verified its block.
const KINDS = { deposit: 'Deposit', send: 'Private send', withdraw: 'Withdrawal', combine: 'Combined notes' };
// A spend on its way shows as one bar. It follows the usual time of a block and never claims to be done before the wallet has seen it land.
const USUAL = 5.5 * 60e3;
// The leader's own estimate (GET /fee `estimateSeconds`) when it has given one: the bar then follows that, and the line says it. Without one, a block usually takes a few minutes.
const usual = () => (Number(S.fee?.estimateSeconds) > 0 ? Number(S.fee.estimateSeconds) * 1000 : USUAL);
// What the leader has said lately (GET /state) about the queue a waiting spend is in: its next block and how many spends wait for it.
function queueLine() {
  const s = S.leader, next = s?.height != null && s.height !== '' && Number.isFinite(Number(s.height)) ? Number(s.height) + 1 : null, n = Number(s?.pending);
  return [next ? `block ${next}` : '', s?.pending != null && Number.isFinite(n) && n > 0 ? `${n} waiting` : ''].filter(Boolean).join(' \u00b7 ');
}
const seenAt = new Map();
function since(r) {
  const id = String(r.id);
  if (!seenAt.has(id)) seenAt.set(id, Number(r.at) || Date.now());
  return seenAt.get(id);
}
function progressAt(t0, sent) {
  const U = usual(), t = Math.max(0, Date.now() - t0) / U;
  const p = t < 1 ? 0.04 + 0.88 * t : 0.92 + 0.06 * (1 - Math.exp(1 - t));
  // a row exists once the spend is proven and the leader has taken it, so the only things it can be waiting for are Ethereum (a deposit's transaction) and a block
  const q = queueLine();
  const label = sent ? 'Waiting for Ethereum to confirm' : t >= 2.75 ? 'Taking longer than usual. Still safe' : `In the queue for a block${q ? ` (${q})` : ''}`;
  const left = Math.ceil((1 - t) * U / 60e3);
  return { p, label, left: !(Number(S.fee?.estimateSeconds) > 0) && t < 1 ? 'usually a few minutes' : t >= 1 ? `${Math.floor(t * U / 60e3)} min so far` : left <= 1 ? 'about a minute' : `~${left} min` };
}
function tickBars() {
  for (const el of document.querySelectorAll('#sfc-acts [data-t0]')) {
    const { p, label, left } = progressAt(Number(el.dataset.t0), el.hasAttribute('data-sent'));
    el.querySelector('i').style.transform = `scaleX(${p.toFixed(4)})`;
    el.querySelector('span').textContent = label;
    el.querySelector('em').textContent = left;
  }
}
setInterval(() => { if (!document.hidden) { tickBars(); if (S.root) paintRead(); } }, 1000);
const ENDED = {
  refused: 'The node refused this. Nothing has left your balance.',
  failed: (r) => (r.kind === 'deposit' ? 'Ethereum refused the transaction. Nothing was deposited.' : 'Ethereum refused the transaction, so this was not posted.'),
  superseded: 'This did not go through: its funds moved in another spend.',
  gone: 'Ethereum holds no deposit for this, so nothing is waiting for it. Check your wallet and your private balance before you deposit again.',
};
// A deposit that is on Ethereum but not yet in a block is safe whatever the leader does: these say where it stands, calmly (no red), and what happens next.
const utcDate = (sec) => new Date(sec * 1000).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' UTC';
const rowId = (r) => String(r.id).replace(/[^\w:-]/g, '');
const resendBtn = (r) => ` <button type="button" class="sfc-mini" data-resend="${rowId(r)}">Resend now</button>`;
// not over, so it cannot be dismissed
const KEPT_ROWS = ['unverified', 'open', 'sent', 'waiting', 'paused', 'restarting', 'resending', 'stalled', 'held', 'reclaimable'];
const CALM = {
  unverified: () => 'We could not verify this deposit. Check your Ethereum wallet activity and private balance before depositing again.',
  paused: () => 'Automatic retries paused. Check both withdrawals in the wallet before sending again.',
  restarting: (r) => (r.kind === 'deposit' ? 'The leader is restarting. Your deposit is safe on Ethereum and will be resent automatically.' : 'Waiting for the leader to confirm this spend.'),
  resending: (r) => (r.kind === 'deposit' ? 'Resending your deposit to the leader…' : 'Resending the same spend…'),
  stalled: (r) => 'Your deposit is safe on Ethereum. Keep this page open and it will be resent.' + resendBtn(r),
  held: (r) => 'Your deposit is safe on Ethereum and waiting for a block.' + (r.reclaimAt ? ` If it isn't picked up, you can take it back from ${utcDate(r.reclaimAt)}.` : '') + (r.resendable ? resendBtn(r) : ''),
  reclaimable: (r) => 'Your deposit is safe on Ethereum. No block has taken it in yet.' + (r.resendable ? resendBtn(r) : '') + ` <button type="button" class="sfc-mini" data-reclaim="${rowId(r)}"${S.taking === rowId(r) ? ' disabled' : ''}>Take it back</button>`,
  notmade: () => 'The deposit transaction didn\'t go through, so nothing was taken.',
  returned: () => 'No block took this deposit in, so it was sent back to its refund address.',
};
function calmLine(r) {
  if (r.forced && r.state !== 'reclaimable') {
    const status = r.frozen ? 'The chain is frozen. Check recovery in the wallet.'
      : r.forcedOutcome === 'mined' ? 'Ethereum confirmed the forced entry.'
      : r.direct || r.forcedOutcome === 'unknown' ? 'The post is unconfirmed. Check your Ethereum wallet before sending again.'
      : 'The forced entry is unconfirmed. The wallet can retry the same proof with the leader.';
    return `<p data-calm>${status} <a href="/starfish/wallet/">Open wallet</a></p>`;
  }
  return Object.hasOwn(CALM, r.state) ? `<p data-calm>${CALM[r.state](r)}</p>` : '';
}
// One take-back at a time: it is over only once Ethereum has it, up to three minutes later, and a second press would send a second transaction.
async function take(w, id, session) {
  S.taking = id; paintActs(); say('Taking your deposit back…');
  try {
    const result = await w.reclaim(id, () => session === reads && w === wallet());
    if (session === reads) say(result?.outcome === 'mined' ? 'Taken back. Your deposit is at its refund address.' : 'Sent. Your deposit goes back to its refund address once Ethereum confirms.');
  } finally { S.taking = null; paintActs(); }
}
// A deposit from the press on (S.flight, set in `go`): one row that says where it is by what the wallet reports, never by the clock. Until its Ethereum transaction
// is out it is a moving bar and the step in hand; from then on it is the bar every waiting row has, and its amount counts into the balance as landing. The wallet's
// own row takes its place in the same element (it has the same key, the node's id), so the bar goes on from where it is.
const ACT_STEPS = ['Proof', 'Wallet', 'Ethereum', 'Block'];
const stepAt = (r) => (r.state === 'flight' ? Math.max(0, ACT_STEPS.indexOf(r.step)) : r.state === 'sent' || r.state === 'open' ? 2 : 3);
const flightRow = (f) => ({ id: f.id ?? f.key, key: f.key, kind: 'deposit', asset: f.asset, units: f.units, state: !f.sent ? 'flight' : f.mined ? 'waiting' : 'sent', at: f.sent, txHash: f.txHash, step: f.step, label: f.label });
function shownRows() {
  if (!S.root) return [];
  return [...(S.view?.rows || []), ...(S.flights || []).filter((f) => !f.seen).map(flightRow)];
}
// The wallet has read these rows: a deposit under way that is among them is the wallet's row from now on.
function settleFlights(rows) {
  for (const f of S.flights) if (f.id != null && rows.some((r) => String(r.id) === String(f.id))) f.seen = true;
  S.flights = S.flights.filter((f) => !(f.seen && f.mined));
}
// What one row shows, in the parts `drawAct` keeps apart: the head, a deposit's steps, the bar, and the words under it.
function actParts(r) {
  const a = V2_ASSETS.find((x) => x.id === Number(r.asset));
  if (!a) return null;
  const amount = r.state === 'unverified' ? a.symbol : r.units == null ? '' : `${r.kind === 'deposit' ? '+' : r.kind === 'combine' ? '' : '\u2212'}${fmt(BigInt(r.units))} ${a.symbol}`;
  const x = KEPT_ROWS.includes(r.state) || r.state === 'flight' ? '' : `<button type="button" data-dismiss="${rowId(r)}" aria-label="Dismiss">\u00d7</button>`;
  const prog = ENDED[r.state] || r.state === 'notmade' || r.state === 'returned' || r.state === 'unverified' ? null : r.state === 'landed' ? { done: true } : r.state === 'flight' ? { busy: r.label || '' } : { t0: since(r), sent: r.state === 'sent' };
  const at = stepAt(r);
  const steps = r.kind === 'deposit' && prog && !prog.done ? ACT_STEPS.map((name, i) => `<li${i < at ? ' data-done' : i === at ? ' aria-current="step"' : ''}>${name}</li>`).join('') : '';
  // Box deposits can name the box itself as the refund address.
  const change = r.kind === 'deposit' && r.state === 'landed'
    ? `<p>A small ${a.symbol} payment can be change from this deposit. Starfish returns any amount above the final cost to the refund address, or records a credit there.</p>` : '';
  const tx = /^0x[0-9a-f]{64}$/i.test(r.txHash || '') ? `<p><a href="https://etherscan.io/tx/${r.txHash}" target="_blank" rel="noopener noreferrer">View transaction</a></p>` : '';
  const ended = typeof ENDED[r.state] === 'function' ? ENDED[r.state](r) : ENDED[r.state];
  return { head: `<span>${KINDS[r.kind] || 'Spend'}</span><b>${amount}</b>${x}`, steps, prog, more: (ended ? `<p data-bad>${ended}${r.state === 'failed' && r.kind === 'deposit' ? ` <a href="${RECOVERY}">Open deposit recovery</a>` : ''}</p>` : calmLine(r)) + change + tx };
}
const BAR = '<b><i></i></b><p><span></span><em></em></p>';
// Writes a row into its element, each part only when it changed: a list rewritten whole swallowed clicks on its buttons and started every bar again.
function drawAct(li, r, p) {
  li.dataset.state = r.state;
  let head = li.firstElementChild, more = li.querySelector('.sfc-more'), ol = li.querySelector('ol'), prog = li.querySelector('.sfc-prog');
  if (!head) { head = document.createElement('div'); li.append(head); }
  if (!more) { more = document.createElement('div'); more.className = 'sfc-more'; li.append(more); }
  if (head.dataset.h !== p.head) { head.dataset.h = p.head; head.innerHTML = p.head; }
  if (!p.steps) ol?.remove();
  else {
    if (!ol) { ol = document.createElement('ol'); head.after(ol); }
    if (ol.dataset.h !== p.steps) { ol.dataset.h = p.steps; ol.innerHTML = p.steps; }
  }
  if (!p.prog) prog?.remove();
  else {
    if (!prog) { prog = document.createElement('div'); prog.className = 'sfc-prog'; prog.innerHTML = BAR; more.before(prog); }
    const { done = false, busy = null, t0 = null, sent = false } = p.prog;
    prog.toggleAttribute('data-done', done); prog.toggleAttribute('data-busy', busy != null); prog.toggleAttribute('data-sent', sent);
    if (t0 != null) prog.dataset.t0 = String(t0); else prog.removeAttribute('data-t0');
    // (a bar that is done or still busy is drawn by its style alone: the width a tick left on it goes)
    if (t0 == null) { prog.querySelector('i').style.transform = ''; prog.querySelector('span').textContent = done ? 'Done' : busy; prog.querySelector('em').textContent = ''; }
  }
  if (more.dataset.h !== p.more) { more.dataset.h = p.more; more.innerHTML = p.more; }
}
// Each row keeps its element from the press until it is dismissed.
function paintActs() {
  const ul = $('sfc-acts'), rows = shownRows(), have = new Map([...ul.children].map((li) => [li.dataset.key, li]));
  ul.hidden = !rows.length;
  let last = null;
  for (const r of rows) {
    const p = actParts(r), key = String(r.key ?? r.id);
    if (!p) continue;
    let li = have.get(key);
    if (li) have.delete(key); else { li = document.createElement('li'); li.dataset.key = key; }
    drawAct(li, r, p);
    if ((last ? last.nextElementSibling : ul.firstElementChild) !== li) { if (last) last.after(li); else ul.prepend(li); }
    last = li;
  }
  for (const li of have.values()) li.remove();
  tickBars();
}
/// The activity list's markup for these rows (exported for the page's own screenshots and tests).
function actsHtml(rows) {
  const bar = (g) => (g.done ? `<div class="sfc-prog" data-done>${BAR.replace('<span>', '<span>Done')}</div>` : g.busy != null ? `<div class="sfc-prog" data-busy>${BAR.replace('<span>', `<span>${g.busy}`)}</div>` : `<div class="sfc-prog" data-t0="${g.t0}"${g.sent ? ' data-sent' : ''}>${BAR}</div>`);
  return rows.map((r) => {
    const p = actParts(r);
    return p ? `<li data-state="${r.state}"><div>${p.head}</div>${p.steps ? `<ol>${p.steps}</ol>` : ''}${p.prog ? bar(p.prog) : ''}<div class="sfc-more">${p.more}</div></li>` : '';
  }).join('');
}
function balanceRow(a) {
  const t = S.view?.totals?.[a.id], e = S.view?.earned?.[a.id], small = [], coming = landingOf(a.id);
  const nl = notesSplit(S.view?.noteSplit?.[a.id]);
  if (nl.count) small.push(`<small>${nl.count}</small>`);
  // what is on its way in is in the figure from the moment it is sent, and named beside it until its block is scanned: the figure does not jump when it lands
  if (coming > 0n) small.push(`<small data-arriving>${fmt(coming)} arriving</small>`);
  if (t?.leaving > 0n) small.push(`<small>\u2212${fmt(t.leaving)} leaving</small>`);
  if (e) { const n = formatValue(BigInt(e), 8); small.push(`<small data-earned>+${n} earned</small>`); }
  const have = S.balances?.[a.id] != null ? BigInt(S.balances[a.id]) : S.balances ? 0n : null;
  return `<li data-bal="${a.id}"><svg aria-hidden="true"><use href="#tk-${a.key}"/></svg><span><span>${have != null ? `<b>${have + coming > 0n ? fmt(have + coming) : '0'}</b>` : '<b class="sfc-load" role="img" aria-label="Loading"></b>'} <i>${a.symbol}</i></span>${small.map((x) => ` ${x}`).join('')}</span></li>`;
}
// What is on its way in for an asset, in value units: the wallet's own count, and a deposit whose transaction is out but which the wallet has not read back yet.
function landingOf(id) {
  let n = S.view?.totals?.[id]?.arriving ?? 0n;
  for (const f of S.flights || []) if (f.sent && !f.seen && f.units != null && Number(f.asset) === Number(id)) n += BigInt(f.units);
  return n;
}
// The balances are written only when they changed (a keystroke repaints the card), and a figure that moved is marked for a moment.
const figures = {};
function paintBal(bal) {
  bal.hidden = !S.root;
  $('sfc-word').hidden = $('sfc-sum').hidden = !!S.root;
  if (!S.root) { bal.dataset.html = ''; for (const k of Object.keys(figures)) delete figures[k]; return; }
  bal.dataset.at = String(landing().id);   // (the style shows the chosen coin's row; the tray holds what there is of each)
  // (spaces between the pieces: they are read out, and copied, as words apart)
  const html = '<li class="sfc-yours"><span>Private balance</span></li> ' + V2_ASSETS.map(balanceRow).join('');
  if (bal.dataset.html === html) return;
  bal.dataset.html = html; bal.innerHTML = html;
  for (const li of bal.querySelectorAll('[data-bal]')) {
    const b = li.querySelector('b'), now = b.classList.contains('sfc-load') ? null : b.textContent, was = figures[li.dataset.bal];
    if (now != null && was != null && was !== now) b.setAttribute('data-moved', '');
    if (now != null) figures[li.dataset.bal] = now;
  }
}
async function fee() {
  if (Date.now() - S.feeAt < 30_000) return;
  S.feeAt = Date.now();
  // (a read that brings no pools, the first time, says so: the list's kept room is given up, see paintCaps)
  const noPools = () => { if (!S.pools && !S.poolsFailed) { S.poolsFailed = true; paintCaps(); } };
  readV2State().then((s) => { if (s && typeof s === 'object') S.leader = { height: s.height, pending: s.pending, time: s.time }; if (Array.isArray(s?.pools)) { S.pools = s.pools; S.poolsFailed = false; paintSoon(); } else noPools(); }, noPools);
  try { S.fee = await readV2Fee(); } catch { S.feeAt = Date.now() - 25_000; }
  paintSoon();
}
// How many deposits have landed. The tracker above the card reads every landed block from Ethereum and checks it against the chain's own commitment; once it holds them all it puts
// the count on its element (tracker.js, `data-deposits`) and this line shows that one. The card downloads no block lists from the node to count the same deposits again (about
// 0.9 MB on a first visit, and more with every block).
const tracker = $('sf-tracker');
function depth() {
  const t = depositsRead(tracker?.dataset);
  if (!t || !t.count) return;
  $('sfc-depth-n').textContent = t.count.toLocaleString('en-US');
  $('sfc-depth').hidden = false;
}
try { localStorage.removeItem(`tacit-v2-depth:${V2_CONTRACTS.chain}`); } catch { /* the count an earlier version of this page kept */ }
tracker?.addEventListener('sf-view', depth);
depth();
// wei that one wstETH costs now, from the zap
async function rate() {
  const { jsonRpc } = await import('/json-rpc.js?cb=03f17406');
  const read = (to, data) => jsonRpc(URLS, walletRpcFetch(1))('eth_call', [{ to, data }, 'latest']);
  S.rate = BigInt(await read(V2_CONTRACTS.zap, `0x${WSTETH_COST}${word(10n ** 8n)}`));
  return S.rate;
}

// The box for an asset: the address the wallet keeps for it, its index (from the wallet's own record) and what it holds now.
const box = () => S.boxes[S.asset.id] || null;
async function readBox() {
  const b = box(), a = S.asset;
  if (!b) return;
  const { read, rpc } = await load();
  let wei;
  if (a.id === 1) wei = BigInt(await rpc('eth_getBalance', [b.address, 'latest']));
  else {
    const token = `0x${(await read(V2_CONTRACTS.chain, `0x${TOKEN_OF}${word(a.id)}`)).slice(-40)}`;
    wei = BigInt(await read(token, `0x${BALANCE_OF}${word(b.address)}`));
  }
  b.units = wei / 10n ** 10n;
  paint();
}
async function showBox() {
  const w = wallet(), id = S.asset.id;
  const address = await w.newBox(id);
  let index = null;
  try {
    const rec = JSON.parse(localStorage.getItem(`tacit-v2-box:${await w.shortAddress()}:${id}`));
    if (rec?.address === address) index = rec.index;
  } catch { /* an address kept by an older page has no index here: the wallet page completes it */ }
  if (w !== wallet()) return;
  S.boxes[id] = { address, index, units: null };
  paint();
  readBox().catch(() => {});
}
// Puts this wallet's Starfish address on a .wei name its Ethereum account owns, so people can pay the name privately.
async function publishName() {
  if (S.busy || !S.root) return;
  const name = $('sfc-name').value.trim().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.wei$/.test(name)) { say('Enter a name like alice.wei.', { bad: true }); return; }
  const session = reads;
  S.busy = true; say(''); paint();
  try {
    const [{ postV2Address }, d] = await Promise.all([import('/starfish/wallet/starfish-v2.js?cb=8dbd9ecd'), import('/vendor/tacit-deps.min.js')]);
    if (session !== reads) return;
    const w = wallet(), short = await w.shortAddress(), address = await w.address();
    if (session !== reads) return;
    await postV2Address(address);
    if (session !== reads) return;
    const enc = new TextEncoder(), hx = (b) => d.bytesToHex(b);
    let node = new Uint8Array(32);
    for (const label of name.split('.').reverse()) node = d.keccak_256(new Uint8Array([...node, ...d.keccak_256(enc.encode(label))]));
    const str = (t) => word(enc.encode(t).length) + hx(enc.encode(t)).padEnd(Math.ceil(enc.encode(t).length / 32) * 64, '0');
    const key = str('tacit2');
    const data = '0x' + hx(d.keccak_256(enc.encode('setText(uint256,string,string)'))).slice(0, 8) + hx(node) + word(96) + word(96 + key.length / 2) + key + str(short);
    await sendMainnet(S.provider, { to: '0x0000000000696760E15f265e828DB644A0c242EB', data }, () => say('Confirm in your wallet.'));
    if (session !== reads) return;
    say(`Sent. Once it confirms, people can pay ${name} privately.`);
  } catch (e) {
    if (session !== reads) return;
    say(e?.code === 4001 ? 'Cancelled. Nothing was sent.' : e?.message || String(e), { bad: true });
  } finally { S.busy = false; paint(); }
}

const QUOTE_PATH = { 1: '/starfish-move/quote-eth', 2: '/starfish-move/quote', 3: '/starfish-move/quote-dai', 4: '/starfish-move/quote-wsteth' };
async function goReceive(stale, free) {
  const b = box(), id = S.asset.id;
  if (!b) return showBox();
  if (!b.units) {
    await readBox();
    if (!stale() && !b.units) say('Nothing has arrived yet.');
    return;
  }
  if (b.index == null) { say('Finish this one in the wallet.', { wallet: true }); return; }
  if (S.self) requirePromptGuard();
  say('Proving on this device…');
  warmCheer();
  await new Promise((ok) => setTimeout(ok, 30));
  if (stale()) return;
  const onStage = (stage, info = {}) => {
    if (stale()) {
      if (stage === 'accepted') free();
      return;
    }
    if (stage === 'warning') say(info.message, { bad: true });
    else if (stage === 'proof') say(info.fits === false ? 'Proving again…' : info.relay ? 'Proved. Sending it through the relay…' : 'Proved. Confirm in your wallet.');
    else if (stage === 'accepted') { say('Sent.'); cheer(); S.busy = false; paint(); balances(); }
  };
  const self = S.self === true;
  // Every asset goes the private way: the relay sends it and the box is the refund address, so this wallet is not named. The wallet sends it only if the relay is down or the owner presses "Complete with my wallet", and asks first.
  const r = await (async () => {
    const [{ relayQuote, relaySubmit }, { completeEthBox }] = await Promise.all([import('/starfish/wallet/move.js?cb=9bac7981'), import('/starfish/wallet/box-complete.js?cb=43ac1de4')]);
    const room = id === 1 ? await import('/starfish/wallet/tornado.js?cb=b13cc6d3').then((t) => t.ethRoom()).catch(() => null) : null;
    if (stale()) return;
    return completeEthBox({
      beforeWallet: requirePromptGuard, room, w: wallet(), index: b.index, address: b.address, held: b.units * 10n ** 10n, asset: id, sym: S.asset.symbol, self, onStage,
      spend: async info => !stale() && (await confirmSpend(info)) === true && !stale(),
      confirm: async text => !stale() && (await askYes(text)) === true && !stale(),
      say: (...args) => { if (!stale()) say(...args); },
      quote: () => relayQuote(QUOTE_PATH[id] || QUOTE_PATH[1]), submit: (data, o) => relaySubmit(data, o),
    });
  })();
  if (stale()) return;
  if (r?.receipt?.status === 'refused') say('The node refused this. Check it before trying again.', { bad: true, wallet: true });
  else if (r?.receipt?.status === 'landed') say('');
  readBox().catch(() => {});
  balances();
}

const pct = (g) => (g < 0.0001 ? '<0.0001%' : `${g < 0.01 ? g.toPrecision(2) : g.toFixed(2)}%`);
// What one coin's pool has gained since launch, by the price of its shares: { gain, from, price }, or null while the pools have not been read.
function gainOf(a) {
  const p = S.pools?.find((x) => Number(x.asset) === a.id), from = a.id === 4 ? 'Lido staking + pool fees' : 'from pool fees';
  if (!S.pools) return null;
  if (!p || !(BigInt(p.shares || 0) > 0n)) return { gain: '', from: 'no deposits yet', price: null };
  const price = sharePrice(p.pool, p.shares, a.id - 1), g = (price - 1) * 100;
  return { gain: g > 0 ? `+${pct(g)}` : '0%', from, price };
}
// A figure for the tray, at a glance: four digits, then thousands and millions.
const brief = (units) => {
  const x = Number(units) / 1e8;
  return x >= 1e6 ? `${+(x / 1e6).toFixed(2)}M` : x >= 1e4 ? `${+(x / 1e3).toFixed(1)}k` : x.toLocaleString('en-US', { maximumSignificantDigits: 4, useGrouping: false });
};
// The four coins: what each has gained, or, with a wallet open, what is held of it in private (what is on its way in counted, as in the balance).
function paintCoins() {
  for (const a of V2_ASSETS) {
    const b = $('sfc-coins').querySelector(`[data-asset="${a.key}"]`), small = b.querySelector('small');
    const have = S.balances?.[a.id] != null ? BigInt(S.balances[a.id]) : S.balances ? 0n : null;
    const text = S.root ? (have == null ? '\u2026' : brief(have + landingOf(a.id))) : gainOf(a)?.gain || '';
    b.setAttribute('aria-checked', String(a.id === landing().id));
    if (small.textContent !== text) small.textContent = text;
  }
}
// The band under the tile. Each coin: the yield since launch, large, and where it comes from. The share price it is worked out from is kept in the row's title, for whoever
// wants to check it.
function paintEarn() {
  if (!S.pools) return;
  const html = V2_ASSETS.map((a) => {
    const { gain, from, price } = gainOf(a);
    return `<li${price ? ` title="${price.toFixed(6)} ${a.symbol} per share"` : ''}><svg aria-hidden="true"><use href="#tk-${a.key}"/></svg><div><strong>${a.symbol}</strong><small>${from}</small></div><b${gain && gain !== '0%' ? ' data-up' : ''}>${gain || '\u2013'}</b></li>`;
  }).join('');
  if ($('sfc-earn-rows').dataset.html !== html) { $('sfc-earn-rows').dataset.html = html; $('sfc-earn-rows').innerHTML = html; }
  paintPoints(); paintBoost(); paintYield();
  readPoints(); readYield();
}

// The early depositor boost, as the points service counts it (worker-relay/src/lib/points-starfish.js). The service publishes the curve in
// force (terms.boost): the extra above 1x is e0 at c0 ETH counted, halves every halfEth counted after that, and stops at floor. It never
// rises, so sooner earns more; shown here is where it stands and how far the next round step down is.
const STEPS = [4, 3, 2.5, 2, 1.75, 1.5, 1.25, 1.1];
// A round's room worth drawing: more than nothing and below 1e8 ETH (about all the ETH there is). Beyond that the caps are effectively off.
const roundHasRoom = (room) => Number.isFinite(room) && room > 0 && room < 1e8;
const ethN = (n) => (n < 100 ? n.toFixed(1) : Math.round(n).toLocaleString('en-US'));
function paintBoost() {
  const el = $('sfc-boost'), t = pts?.terms;
  if (!el || !t) return;
  const per = Number(t.pointsPerEth), b = t.boost, x2 = (v) => `${Number(v).toFixed(2)}\u00d7`;
  const cap = Number(t.capEth) > 0 ? `, up to ${Number(t.capEth)} ETH of value a day` : '';
  const lead = (m, plain) => `<b>Early depositor boost${b?.round && !plain ? ` \u00b7 round ${b.round.number}` : ''}</b><span class="bx"><strong>${x2(m)}</strong><span>points now</span></span>`
    + `<small class="bl">Each 1 ETH of value earns about ${Math.round(per * m).toLocaleString('en-US')} points, in ETH, TAC, DAI or wstETH${cap}.</small>`;
  const fair = '<small>Earlier deposits are topped up to any higher later rate.</small>';
  const kept = '<small>Earlier deposits earned more, and every deposit keeps the rate it earned at.</small>';
  // Cap rounds: each deposit cap raise opens a round; the boost slides down as the room in today's caps fills, then holds until the next raise.
  if (b?.round) {
    const r = b.round, m = Number(b.now), room = Number(r.roomEth), done = Math.min(room, Number(r.filledEth));
    // No room to fill (the caps are gone, or are so high no room is worth a bar): the rate and the plain promise, no bar.
    if (!roundHasRoom(room)) { el.innerHTML = lead(m, true) + kept; paintCapNote(null); return; }
    const fill = room > 0 ? (done / room) * 100 : 100, flat = Math.abs(r.start - r.end) < 1e-6;
    el.innerHTML = lead(m)
      + `<span class="bar" role="img" aria-label="${Math.round(fill)} percent of this round's room filled"><i style="width:${fill.toFixed(1)}%"></i></span>`
      + `<small>${ethN(done)} of ${ethN(room)} ETH of room filled${flat ? '' : ` \u00b7 ${x2(r.end)} when full`}</small>`
      + `<small class="fine">Room counts all four assets at their ETH value. A cap raise opens a new round, and earlier deposits are topped up to any higher later rate.</small>`;
    paintCapNote(null);
    return;
  }
  // The launch curve: the extra above 1x is e0 at c0 counted and halves every halfEth after it.
  const k = b?.curve ? { c0: +b.curve.c0, e0: +b.curve.e0, h: +b.curve.halfEth, f: +b.curve.floor - 1 } : { c0: 0, e0: +t.bonusScale, h: +t.bonusHalfEth, f: 0 };
  const x = Number(b?.counted ?? pts?.counted), start = Number(b?.startedAt ?? 1 + Number(t.bonusScale));
  if (!(per > 0 && k.h > 0 && k.e0 >= 0 && Number.isFinite(x))) return;
  const f = Math.min(k.f, k.e0), at = (c) => 1 + Math.max(f, (k.e0 * k.h) / (k.h + c - k.c0)), m = at(x);
  const inv = (s) => k.c0 + k.h * (k.e0 / (s - 1) - 1);
  const next = STEPS.find((s) => s < m - 1e-9 && s - 1 > f + 1e-9), to = next ? inv(next) : null;
  const prev = [...STEPS].reverse().find((s) => s > m + 1e-9 && s - 1 <= k.e0), from = prev ? inv(prev) : k.c0;
  const fill = to ? Math.max(0, Math.min(100, ((x - from) / (to - from)) * 100)) : 100;
  const soon = b?.rounds && b.rounds.day > Math.floor(Date.now() / 864e5)
    ? `<small>From ${new Date(b.rounds.day * 864e5).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}: each cap raise opens a round at ${x2(b.rounds.ladder[0])}. Earlier deposits are topped up to any higher later rate.</small>` : '';
  el.innerHTML = lead(m)
    + (to ? `<span class="bar" role="img" aria-label="${Math.round(fill)} percent of the way to ${next} times"><i style="width:${fill.toFixed(1)}%"></i></span><small>${ethN(x)} of ${ethN(to)} ETH counted \u00b7 ${next}\u00d7 next, ${ethN(to - x)} ETH to go</small>` : `<small>${ethN(x)} ETH counted for points so far</small>`)
    + (soon || `<small>Started at ${start}\u00d7 and steps down as Starfish fills.</small>`) + (b?.rounds ? (soon ? '' : fair) : '<small>A later change to the boost never lowers points already earned. Sooner earns more.</small>');
  paintCapNote(null);
}
// Under the cap bars, quietly: what a deposit inside today's caps earns, against after they fill.
function paintCapNote(now, end, flat) {
  const el = $('sfc-capnote');
  if (!el) return;
  el.dataset.on = now != null ? '1' : '';
  el.hidden = !el.dataset.on || !!$('sfc-caps')?.hidden;
}

// This wallet's Starfish points. The whole public list is read and the wallet found in it here, as the rewards page does, so no
// address is sent to look it up. Read at most once a minute.
const POINTS_LIST = 'https://tacit-points.onrender.com/starfish';
let pts = null, ptsAt = 0, ptsLoad = null;
function readPoints() {
  if (ptsLoad || Date.now() - ptsAt < 60_000) return;
  ptsLoad = fetch(POINTS_LIST, { signal: AbortSignal.timeout(8e3) }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => {
    ptsLoad = null; ptsAt = Date.now();
    if (j?.enabled && Array.isArray(j.accounts)) pts = { accounts: j.accounts, total: j.accounts.length, unlockDays: Number(j.terms?.unlockDays) || 30, terms: j.terms || {}, counted: Number(j.totals?.eth) };
    paintPoints(); paintBoost();
  });
}
// What a new deposit earns in TAC through points, worked out from season 2's pot and today's deposits (see sfPointsRate in /trade/lp-campaign.js). One figure for all four
// assets: a deposit counts at its ETH value. It is not a promise, and it is shown whole (what comes back over the days the points unlock) with the yearly pace beside it,
// because a pool's gain above is a total so far and this is the other kind of number.
let yld = null, yldV = null, yldAt = 0, yldLoad = null;
function readYield() {
  if (yldLoad || Date.now() - yldAt < 60_000) return;
  yldLoad = (async () => {
    const { jsonRpc } = await import('/json-rpc.js?cb=03f17406');
    // the Precision pool's price of one TAC in ETH, from its square-root price (token1 per token0, ETH the first)
    const [v, sp] = await Promise.all([readSfPoints(), jsonRpc(URLS, walletRpcFetch(1))('eth_call', [{ to: '0x0155358241411dB868BA714aE7c83A27087e3D6E', data: '0x2af1f249' }, 'latest']).then(BigInt).catch(() => 0n)]);
    const sq = Number(sp) / 1e18, tacEth = sq > 0 ? 1 / (sq * sq) : 0;
    yldV = v?.bucket ? v : null;
    yld = v?.bucket && tacEth ? sfPointsRate(v, tacEth) : null;
  })().catch(() => { yld = null; }).then(() => { yldLoad = null; yldAt = Date.now(); paintYield(); paintPoints(); paintLine(); });
}
const yldN = (x) => (x >= 10 ? Math.round(x).toLocaleString('en-US') : x.toFixed(1));
function paintYield() {
  const el = $('sfc-yp');
  if (!el) return;
  el.hidden = !yld || !S.pools;
  if (el.hidden) return;
  const n = yldN;
  el.innerHTML = `<b>Points on top</b><span class="bx"><strong>\u2248${n(yld.total)}%</strong><span>in TAC over ${yld.days} days</span></span>`
    + `<small class="bl">${n(yld.apr)}% a year at that pace. The same for ETH, TAC, DAI and wstETH: a deposit counts at its ETH value.</small>`
    + `<small class="fine">Season 2 shares ${Math.round(yld.dailyTac).toLocaleString('en-US')} TAC a day between everyone\u2019s unlocking points, so this falls as deposits grow. An estimate at today\u2019s deposits and prices, on top of the pool\u2019s own gain. <a href="/rewards/">How points work</a></small>`;
}
const ptsN = (n) => (n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString('en-US'));
function paintPoints() {
  const el = $('sfc-pts');
  if (!el) return;
  const who = S.address?.toLowerCase();
  el.hidden = !who || !pts;
  if (el.hidden) return;
  const i = pts.accounts.findIndex((a) => String(a?.address).toLowerCase() === who), m = pts.accounts[i];
  const perDay = yldV && m?.unlocking > 0 ? sfWalletPerDay(yldV, m.unlocking) : null;
  el.innerHTML = m
    ? `<b>${ptsN(m.points)}</b> Starfish points${m.unlocking > 0 ? ` · <span title="Points unlock a little each day for ${pts.unlockDays} days. Withdrawing cuts what is still unlocking, newest deposit first.">${ptsN(m.unlocking)} more unlock over ${pts.unlockDays} days while you stay in</span>` : ''}${perDay != null ? ` · <span title="What your unlocking points are paid a day in TAC, at today\u2019s pot and deposits. An estimate: it falls as deposits grow. Claim it on the Rewards page after each day settles.">\u2248 ${perDay >= 100 ? Math.round(perDay) : perDay.toFixed(1)} TAC a day</span>` : ''} · #${i + 1} of ${pts.total} · <a href="/rewards/">Rewards →</a>`
    : `Deposits you make from this wallet earn Starfish points, unlocking daily over ${pts.unlockDays} days · <a href="/rewards/">Rewards →</a>`;
}

// What the amount can be taken from: the connected wallet's own balance when depositing, the private balance when sending or withdrawing.
const GAS_ROOM = 50_000n;   // 0.0005 ETH left for gas by the percent buttons
let pubKey = '', pubAt = 0;
async function readPub() {
  const who = S.address, a = S.asset, sp = stablePay(), key = `${who}:${sp ? sp.key : a.id}`;
  if (!who || (key === pubKey && Date.now() - pubAt < 20_000)) return;
  pubKey = key; pubAt = Date.now();
  try {
    const { rpc, read } = await load();
    let wei;
    if (sp) {
      const raw = BigInt(await read(V2_CONTRACTS[sp.key], `0x${BALANCE_OF}${word(who)}`));
      S.pub[key] = raw * 100_000_000n / 10n ** BigInt(sp.decimals);
      paint();
      return;
    }
    if (a.id === 1) wei = BigInt(await rpc('eth_getBalance', [who, 'latest']));
    else {
      const token = `0x${(await read(V2_CONTRACTS.chain, `0x${TOKEN_OF}${word(a.id)}`)).slice(-40)}`;
      wei = BigInt(await read(token, `0x${BALANCE_OF}${word(who)}`));
    }
    S.pub[key] = wei / 10n ** 10n;
    paint();
  } catch { pubAt = Date.now() - 15_000; }
}
// Room under the cap of the asset a deposit lands in, in value units, from the last public state read. Null while unknown or uncapped.
// A withdrawal lowers the pool, so it shows here as room again at the next read.
function roomFor(asset) {
  const p = (S.pools || []).find((x) => Number(x.asset) === asset.id);
  if (!p || !/^\d+$/.test(String(p.cap)) || !/^\d+$/.test(String(p.pool))) return null;
  const cap = BigInt(p.cap), pool = BigInt(p.pool);
  if (cap === (1n << 64n) - 1n) return null;
  return cap > pool ? cap - pool : 0n;
}
function capStop() {
  if (S.tab !== 'deposit') return null;
  const a = landing(), room = roomFor(a);
  if (room == null) return null;
  if (room < 1000n) return `${a.symbol} is full right now`;
  let u = typed();
  if (u && swapping()) u = withFee(u);
  if (!zapping() && u != null && u > room) return `Room for ${fmt(room)} ${a.symbol} right now`;
  return null;
}
function available() {
  if (!S.root || S.tab === 'receive') return null;
  if (S.tab === 'deposit') return S.pub[`${S.address}:${stablePay()?.key ?? S.asset.id}`] ?? null;
  const b = S.balances?.[S.asset.id];
  return b == null ? null : BigInt(b);
}
function usePct(pct) {
  let max = available();
  if (max == null) return;
  if (S.tab === 'deposit') {
    if (S.asset.id === 1) max -= GAS_ROOM;
    // ETH paid for wstETH buys it, up to about 1.5% over what is typed (the swap's 1% ceiling and the pool rate's room): Max leaves 2% for it
    if (zapping()) max = max * 100n / 102n;
    const room = zapping() ? null : roomFor(S.asset);
    if (room != null && max > room) max = room;
    // the swap cushion and the fee come on top of what is typed
    if (stablePay() && !S.stableIn) max = max * 98n / 100n - (feeShown(S.fee?.assets?.find((x) => Number(x.asset) === S.asset.id), 'deposit') ?? 0n);
  }
  else max -= feeShown(S.fee?.assets?.find((x) => Number(x.asset) === S.asset.id), 'send') ?? 0n;
  if (max < 0n) max = 0n;
  const u = max * BigInt(pct) / 100n, frac = String(u % 100_000_000n).padStart(8, '0').replace(/0+$/, '');
  $('sfc-amt').value = `${u / 100_000_000n}${frac ? `.${frac}` : ''}`;
  $('sfc-amt').dispatchEvent(new Event('input'));
  // a Max send or withdraw is checked against the fee again at the press (`go`)
  S.maxed = pct === 100 && S.tab !== 'deposit' ? { tab: S.tab, asset: S.asset.id, value: $('sfc-amt').value } : null;
}
// What one of a coin is in dollars, by the prices the pool's total uses (a stablecoin counts as a dollar); null while they have not been read.
const dollarsOf = (key) => (!['eth', 'tac', 'wsteth'].includes(key) ? 1 : !tvlPx ? null : tvlPx.daiPerEth * (key === 'eth' ? 1 : key === 'tac' ? tvlPx.tacEth : tvlPx.wstEth));
const dollars = (x) => (x < 0.01 ? 'under $0.01' : `\u2248 $${x < 1000 ? x.toFixed(2) : Math.round(x).toLocaleString('en-US')}`);
function paintPct() {
  const have = available(), open = !!S.root && S.tab !== 'receive' && !swapping(), n = typed(), one = dollarsOf(unit().key);
  // the row keeps its room from the moment the wallet is open: the form does not move when a balance has been read, or when another coin is picked
  $('sfc-pct').hidden = !open;
  $('sfc-pct').toggleAttribute('data-wait', open && have == null);
  // a deposit on its way is in the balance above but cannot be spent before its block: Send and Withdraw say what can
  const coming = S.tab === 'deposit' ? 0n : landingOf(S.asset.id), what = `${S.tab === 'deposit' ? 'Wallet' : 'Private'} balance`;
  $('sfc-avail').textContent = !open ? (S.tab === 'deposit' ? 'from your wallet' : 'from your private balance') : have == null ? what : coming > 0n ? `Spendable now ${fmt(have)} ${S.asset.symbol} \u00b7 ${fmt(coming)} still arriving` : `${what} ${fmt(have)} ${stablePay()?.symbol || S.asset.symbol}`;
  $('sfc-usd').textContent = n && one ? dollars(Number(n) / 1e8 * one) : '';
  if (S.root && S.tab === 'deposit') readPub();
}
const zapping = () => S.tab === 'deposit' && S.asset.id === 1 && S.yield;
const landing = () => (zapping() ? assetOf('wsteth') : S.asset);
// DAI or wstETH paid for in ETH, offered only once the swap zap's address is configured.
const canSwap = () => S.tab === 'deposit' && !S.payStable && (S.asset.id === 2 ? !!V2_CONTRACTS.swapZapTac && S.tacSwitched === false : !!V2_CONTRACTS.swapZap && (S.asset.id === 3 || S.asset.id === 4));
const swapping = () => canSwap() && S.payEth;
const swapKey = () => `${S.asset.id}:${typed()}:${withFee(typed() ?? 0n)}`;
// Which ways of paying a coin has: itself, ETH (swapped, or staked for wstETH), a stablecoin for DAI, TAC from Tacit V1, a Tornado Cash note for ETH.
const ethPays = (id) => id === 4 || (id === 3 && !!V2_CONTRACTS.swapZap) || (id === 2 && !!V2_CONTRACTS.swapZapTac && S.tacSwitched === false);
const PAYS = { usdc: 3, usdt: 3, usds: 3, usde: 3, bold: 3, 'tac-v1': 2, 'eth-tornado': 1 };
const payOpen = (key, id) => (key === 'token' ? true : key === 'eth' ? ethPays(id) : PAYS[key] === id && (key === 'tac-v1' ? moveOpen() : key === 'eth-tornado' ? tornadoOpen() : !!zapOf(key)));
const payKey = () => (S.move === 'tornado' ? 'eth-tornado' : S.move ? 'tac-v1' : stablePay()?.key ?? (zapping() || swapping() ? 'eth' : 'token'));
// Where both can be typed (a stablecoin into DAI, ETH into wstETH): what is paid, or what is had. Elsewhere there is one amount to type.
const twoSides = () => !!stablePay() || (landing().id === 4 && !!V2_CONTRACTS.swapZap && (zapping() || swapping()));
const paySide = () => (stablePay() ? S.stableIn : zapping());
// The coin the typed amount is in.
const unit = () => { const p = stablePay(); return p && S.stableIn ? p : S.asset; };
// Paying with ETH, the typed amount is what lands private, so the fee is bought on top of it.
const withFee = (units) => units + (feeShown(S.fee?.assets?.find((x) => Number(x.asset) === S.asset.id), 'deposit') ?? 0n);
// Paying with USDC, USDT or USDS (TacitV2StableZap): the card still lands DAI. S.payStable names the coin; S.stableIn says the typed
// amount is what is paid (the DAI that lands follows from the swap), not the DAI that lands (the swap and the fee are bought on top).
// The zap a coin goes through (USDe and BOLD have their own, TacitV2StableZap2), '' while its address is not set: such a coin is not offered.
const zapOf = (key) => stableZapOf({ ...V2_CONTRACTS, ...(globalThis.__tacitV2?.contracts || {}) }, key);
const stablePay = () => (S.tab === 'deposit' && S.asset.id === 3 && !S.move && STABLE_PAY.find((p) => p.key === S.payStable && zapOf(p.key))) || null;
const stablePaid = () => { const p = stablePay(), n = typed(); return p && n != null ? n * 10n ** BigInt(p.decimals) / 100_000_000n : null; };
const stableKey = () => { const p = stablePay(); return p ? `${p.key}:${S.stableIn}:${typed()}:${withFee(typed() ?? 0n)}` : ''; };
const STABLE_CUSHION = 50n;   // the wallet's 0.5% on the swap, in basis points
// What a swap costs is an estimate here: the wallet sizes it a little over this (its reserve, its ceiling) and asks about the most it can cost.
const PAY_TIP = 'An estimate. You confirm the most it can cost before anything is signed.';
const payText = (pay, p) => (Number(pay) / 10 ** p.decimals).toLocaleString('en-US', { maximumFractionDigits: 4 });
// The DAI (wei) an amount of the pay coin buys now: the zap's own Curve view for USDC and USDT, USDS at par, as the wallet sizes it.
async function stableOut(p, amountIn) {
  if (p.key === 'usds') return amountIn;
  const { jsonRpc } = await import('/json-rpc.js?cb=03f17406');
  const data = `0x8f79306e${V2_CONTRACTS[p.key].slice(2).toLowerCase().padStart(64, '0')}${word(amountIn)}`;
  return BigInt(await jsonRpc(URLS, walletRpcFetch(1))('eth_call', [{ to: zapOf(p.key), data }, 'latest']));
}
let stableTimer = null;
function priceStable() {
  clearTimeout(stableTimer);
  const p = stablePay(), n = typed();
  if (!p || !n) return;
  const key = stableKey();
  if (S.stable?.key === key && Date.now() - S.stable.at < 30_000) return;
  stableTimer = setTimeout(async () => {
    let q = null, thin = null;
    try {
      if (p.key === 'usds' || p.key === 'usde' || p.key === 'bold') {
        const room = await (await load()).stableRoom(p.key), dai = S.stableIn ? stablePaid() * 10n ** BigInt(18 - p.decimals) : withFee(n) * 10n ** 10n;
        if (dai > room) { thin = room; throw new Error('thin'); }
      }
      if (S.stableIn) { const pay = stablePaid(); q = { pay, out: await stableOut(p, pay) }; }
      else {
        // buying the typed DAI with the fee on top: the least that clears it, with the wallet's cushion
        const dai = withFee(n) * 10n ** 10n, scale = 10n ** BigInt(18 - p.decimals);
        let pay = dai / scale * (10_000n + STABLE_CUSHION) / 10_000n + 1n, out = pay;
        if (p.key !== 'usds') for (let k = 0; k < 6; k++) { out = await stableOut(p, pay); if (out >= dai) break; pay += pay / 40n + 1n; }
        q = { pay, out };
      }
    } catch { /* no price: the line says so */ }
    if (key !== stableKey()) return;
    S.stable = { key, q, at: Date.now(), thin };
    paint();
  }, 400);
}
function stableLine(n, v, f) {
  const p = stablePay(), back = 'Any DAI the swap returns above the deposit comes back to your wallet.';
  if (S.stable?.key !== stableKey()) return [[S.stableIn ? 'You get' : 'You pay', 'Getting the swap price\u2026'], ['Fee', `${feeText(v)} DAI`], lands()];
  const q = S.stable.q;
  if (S.stable.thin != null) return `The ${p.symbol} pool holds little ${p.key === 'bold' ? 'USDC' : 'DAI'} right now: about ${fmt(S.stable.thin / 10n ** 10n)} DAI at most at once.\nUse USDC or USDT for more.`;
  if (!q || !q.pay || !q.out) return `No ${p.symbol} price for this amount right now`;
  const rate = (Number(q.out) / 1e18) / (Number(q.pay) / 10 ** p.decimals), price = ['Price', `1 ${p.symbol} \u2248 ${rate.toLocaleString('en-US', { maximumFractionDigits: 4 })} DAI`, `The swap has a 0.5% cushion. ${back}`];
  if (S.stableIn) {
    const land = depositEstimate(q.out * (10_000n - STABLE_CUSHION) / 10_000n / 10_000_000_000n, f, false);
    return [['You get', land ? `\u2248 ${about(land)} DAI private` : 'too small after the fee', `You pay exactly ${payText(q.pay, p)} ${p.symbol} + gas. What lands is after the node fee and the 0.1% exit fee.`], price, ['Fee', `${feeText(v)} DAI`], lands()];
  }
  return [['You pay', `\u2248 ${payText(q.pay, p)} ${p.symbol} + gas`, PAY_TIP], price, ['Fee', `${feeText(v)} DAI, added on top`], lands(`${fmt(n)} DAI lands private`)];
}
// Withdraw as: a stablecoin for DAI, plain ETH for wstETH (Uniswap's wstETH/WETH pool, unwrapped on the way out).
// The wallet's route keys: 'eth' takes DAI to ETH, 'wsteth-eth' wstETH to ETH; `from` names the coin a thin pool leaves you with.
const ETH_FROM_DAI = Object.freeze({ key: 'eth', symbol: 'ETH', decimals: 18, from: 'DAI' }), ETH_FROM_WSTETH = Object.freeze({ key: 'wsteth-eth', symbol: 'ETH', decimals: 18, from: 'wstETH' });
const stableOutPick = () => (S.tab === 'withdraw' && V2_CONTRACTS.calls && (S.asset.id === 3 ? (S.outStable === 'eth' ? ETH_FROM_DAI : STABLE_PAY.find((p) => p.key === S.outStable)) : S.asset.id === 4 && S.outStable === 'eth' ? ETH_FROM_WSTETH : null)) || null;
const outKey = () => { const p = stableOutPick(); return p ? `${p.key}:${typed()}` : ''; };
let outTimer = null;
// What the typed DAI buys of the chosen coin (the DAI that lands is the typed amount less the 0.1% exit fee), read from the venue the wallet will use.
function priceOut() {
  clearTimeout(outTimer);
  const p = stableOutPick(), n = typed(), key = outKey();
  if (!p || !n || S.outQ?.key === key) return;
  outTimer = setTimeout(async () => {
    let q = null;
    let thin = false;
    try { const { outCheck } = await load(), dai = (n - n / 1000n) * 10n ** 10n, r = await outCheck(p.key, dai); if (r.thin) thin = true; else q = r.quoted; } catch { /* no price: the line says so */ }
    if (key !== outKey()) return;
    S.outQ = { key, q, thin };
    paint();
  }, 400);
}
function outLine(n, v, a) {
  const p = stableOutPick();
  if (S.outQ?.key !== outKey()) return [['You get', 'Getting the swap price\u2026'], ['Fee', `${feeText(v)} ${a.symbol} + 0.1%`], lands()];
  const q = S.outQ.q;
  if (S.outQ.thin) return `The ${p.symbol} pool is too thin for that much right now.\nTry less, or receive ${p.from ? p.from : p.key === 'usds' ? 'USDC or USDT' : p.key === 'usde' || p.key === 'bold' ? 'USDC, USDT or DAI' : 'DAI'}.`;
  if (!q) return `No ${p.symbol} price for this amount right now`;
  const amount = (x) => `${x.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${p.symbol}`, got = Number(q) / 10 ** p.decimals;
  return [['You get', `\u2248 ${amount(got)}`, 'It is paid to the address above.'], ['At least', amount(got * 0.995), 'After a 0.5% price cushion.'], ['Fee', `${feeText(v)} ${a.symbol} + 0.1%`], lands(),
    'The swap is public. When the block lands, press Finish swap below to run it.'];
}

// Swaps to finish: a withdrawal with a swap leaves an intent that anyone can run once its block has landed. They are kept in this browser (the wallet writes them BEFORE the exit is sent),
// and run from the connected wallet, which pays the gas. After the deadline, whatever the escrow still holds can be taken back to the address the withdrawal named.
// Keep each refresh bounded, but allow access to older intents including legacy done rows.
let swapsAt = 0, swapsBusy = false, swapsPage = 0, swapsOlder = false, swapsOrder = new Map();
// Session-only hints for scheduling reads, never for offering an action.
const swapChecks = new Map();
let swapSequence = 0;
function resetSwaps() {
  swapChecks.clear(); swapSequence = 0;
  swapsAt = 0; swapsBusy = false; swapsOlder = false; swapsPage = 0; swapsOrder.clear(); S.swaps = [];
}
// Publishing details does not submit a finish or refund transaction.
const awaitingSwap = r => r.status === 'saved' || r.status === 'announced';
function swapsFetch() {
  const root = S.root, w = root ? wallet() : null;
  if (!w || typeof w.intents !== 'function' || swapsBusy || Date.now() - swapsAt < 15_000) return;
  const token = {};
  swapsBusy = token; swapsAt = Date.now(); renderSwaps();
  const current = () => root === S.root && token === swapsBusy;
  (async () => {
    const rows = (await w.intents()).reverse(), out = [];
    if (!current()) return;
    // Re-rank on page one. Keep escrow positions stable while paging through
    // history, so a newly confirmed swap cannot pull unseen rows past us.
    if (swapsPage && rows.some(r => awaitingSwap(r) && !swapsOrder.has(r.escrow))) swapsPage = 0;
    if (!swapsPage) {
      // Keep watching the newest withdrawal and attempt even before funding.
      // Reserve one of the six reads for older records, including later funding.
      const saved = rows.find(awaitingSwap), pending = rows.find(r => r.status === 'pending');
      const seen = r => swapChecks.get(r.escrow);
      const priority = new Set([saved, pending].filter(Boolean));
      // A local deadline only schedules a read. Require fresh escrow status for any action.
      const now = Math.floor(Date.now() / 1000);
      const expired = rows.filter(r => !priority.has(r) && Number(r.intent?.deadline) < now)
        .sort((a, b) => (seen(a)?.order ?? 0) - (seen(b)?.order ?? 0) ||
          Number(a.intent.deadline) - Number(b.intent.deadline));
      if (expired.length) priority.add(expired[0]);
      for (const r of rows) {
        if (priority.size === 5) break;
        if (seen(r)?.action) priority.add(r);
      }
      const rank = r => r === saved ? 0 : r === pending ? 1 : priority.has(r) ? 2 : r.status === 'done' ? 4 : 3;
      rows.sort((a, b) => rank(a) - rank(b) || (priority.has(a) ? 0 :
        (seen(a)?.order ?? 0) - (seen(b)?.order ?? 0) || Number(awaitingSwap(b)) - Number(awaitingSwap(a))));
      swapsOrder = new Map(rows.map((r, i) => [r.escrow, i]));
    } else {
      const rank = r => swapsOrder.get(r.escrow) ?? swapsOrder.size;
      rows.sort((a, b) => rank(a) - rank(b));
    }
    const start = swapsPage * 6;
    for (const r of rows.slice(start, start + 6)) {
      let st = null;
      try { st = await w.intentStatus(r, current); } catch { /* unread: no action */ }
      if (!current()) return;
      swapChecks.set(r.escrow, { order: ++swapSequence, action: st ? st.state === 'ready' || st.state === 'refundable' : swapChecks.get(r.escrow)?.action });
      if (st?.state !== 'done') out.push({ row: r, escrow: r.escrow, note: r.note || 'Swap', sym: Number(r.intent.asset) === 4 ? 'wstETH' : 'DAI', amount: BigInt(r.intent.amount) / 10n ** 10n, state: st?.state || 'unknown', review: st?.review, ran: st?.ran });
    }
    swapsOlder = rows.length > start + 6;
    S.swaps = out;
  })().catch(() => {}).finally(() => { if (current()) { swapsBusy = false; renderSwaps(); } });
}
function renderSwaps() {
  const box = $('sfc-swaps'), rows = S.root ? S.swaps : [];
  // (the coins that can go out as another one: DAI and wstETH)
  box.hidden = !S.root || S.tab === 'receive' || !rows.length && !swapsPage && !swapsOlder && !(S.tab === 'withdraw' && (S.asset.id === 3 || S.asset.id === 4));
  if (!S.root) { box.replaceChildren(); return; }
  const tools = document.createElement('div');
  tools.className = 'sfc-swaps-tools';
  for (const [act, label] of [['recover', 'Recover swaps'], ['backup', 'Back up swaps'], ['restore', 'Restore a backup']]) { const b = document.createElement('button'); b.type = 'button'; b.dataset.swapTool = act; b.textContent = label; tools.append(b); }
  box.replaceChildren(tools, ...rows.map((r) => {
    const row = document.createElement('div'), what = document.createElement('span');
    const action = r.state === 'ready' || r.state === 'refundable';
    const label = {
      ready: 'its block has landed',
      refundable: r.ran ? `this swap has already run, take the ${r.sym} that arrived since back` : `time ran out, take the ${r.sym} back`,
      short: 'the escrow holds less than the swap needs',
      changed: 'swap status changed in this browser. Refresh to check it again',
      unsaved: 'local swap record could not be updated. Check browser storage and refresh',
      history: 'escrow empty. Saved withdrawals in this browser could not be read. Check browser storage and refresh',
      waiting: 'escrow empty. The withdrawal may be waiting for its block to land, already finished or never sent',
      empty: 'escrow empty. Check wallet activity for the outcome',
    }[r.state] || 'status unavailable. Check the private route and try again later';
    what.textContent = `${r.note}, ${fmt(r.amount)} ${r.sym}: ${label}${action && r.review ? '. A previous transaction may still confirm. Check wallet activity.' : ''}`;
    row.append(what);
    if (action) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.swap = r.escrow; b.dataset.act = r.state === 'ready' ? 'run' : 'refund';
      b.textContent = r.review ? (r.state === 'ready' ? 'Review swap' : 'Review refund') : r.state === 'ready' ? 'Finish swap' : 'Refund';
      b.disabled = !!S.busy;
      row.append(b);
    }
    return row;
  }));
  if (swapsOlder) {
    const hint = document.createElement('p');
    hint.textContent = 'More swaps are stored here. Check the next page for swaps you may still need to finish or refund.';
    box.append(hint);
  }
  for (const step of [-1, 1]) {
    if (step < 0 ? !swapsPage : !swapsOlder) continue;
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = step < 0 ? 'Previous swaps' : 'More swaps';
    b.disabled = !!S.busy || !!swapsBusy;
    b.onclick = () => {
      if (S.busy || swapsBusy) return;
      swapsPage += step; swapsAt = 0; swapsOlder = false; S.swaps = []; paintSwaps();
    };
    box.append(b);
  }
}
function paintSwaps() { renderSwaps(); swapsFetch(); }
// A swap's details (its intent) are the one thing its refund needs. They are published on Ethereum when the withdrawal is sent (or kept only here, by choice),
// so "Recover swaps" reads them back with the wallet alone; a backup file restores the ones that were kept here only.
function saveSwapsFile(text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = `tacit-v2-swaps-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function swapTool(act) {
  const root = S.root, w = root ? wallet() : null;
  if (!w || S.busy) return;
  const current = () => root === S.root;
  try {
    if (act === 'backup') {
      const text = await w.exportIntents();
      if (!current()) return;
      saveSwapsFile(text);
      say('Backup saved. Keep the file: it can refund a swap if this browser forgets it.');
      return;
    }
    if (act === 'restore') {
      const pick = document.createElement('input'); pick.type = 'file'; pick.accept = 'application/json,.json';
      pick.onchange = async () => {
        if (!current() || !pick.files[0]) return;
        try {
          const text = await pick.files[0].text();
          if (!current()) return;
          const n = await w.importIntents(text);
          if (!current()) return;
          say(n ? `Restored ${n} swap${n === 1 ? '' : 's'}.` : 'Those swaps are already here.');
          resetSwaps(); paintSwaps();
        } catch (e) { if (current()) say(plain(e), { bad: true }); }
      };
      pick.click(); return;
    }
    say('Looking for your swaps on Ethereum…');
    const to = String($('sfc-to')?.value || '').trim(), at = PAYS_NAME.test(to) ? await Promise.resolve(w.resolveName?.(to)).catch(() => null) : to;
    if (!current()) return;
    const found = await w.recoverIntents({ addresses: /^0x[0-9a-f]{40}$/i.test(String(at)) ? [at] : [] });
    if (!current()) return;
    say(found.length ? `Found ${found.length} swap${found.length === 1 ? '' : 's'}. Finish or refund ${found.length === 1 ? 'it' : 'them'} below.` : 'No published swaps for this account. To look for swaps paid to another address, type it as the recipient first.');
    resetSwaps(); paintSwaps();
  } catch (e) { if (current()) say(plain(e), { bad: true }); }
}
const publishIntent = async ({ to }) => askYes(`Publish this swap's details on Ethereum?\n\nThey let you finish or refund the swap from any browser with your wallet alone. Publishing is one small transaction from your connected account, which links that account to ${to} on Ethereum.\n\nCancel keeps the details only in this browser and saves a backup file.`);
async function runSwap(escrow, act) {
  const root = S.root, w = root ? wallet() : null;
  const entry = S.swaps.find((x) => x.escrow === escrow);
  if (!w || !entry || S.busy) return;
  const current = () => root === S.root;
  if (entry.review && !globalThis.confirm('Check wallet activity first. If the earlier transaction is pending, cancel here. Trying again may cost gas twice. Request another transaction?')) return;
  S.busy = true; swapsBusy = false; swapsAt = Date.now(); paint();
  try {
    say(act === 'refund' ? 'Confirm the refund in your wallet.' : 'Confirm the swap in your wallet.');
    await w.settleIntent(entry.row, act, !!entry.review, current);
    if (current()) say(act === 'refund' ? 'Refund sent. Waiting for Ethereum to confirm it…' : 'Swap sent. Waiting for Ethereum to confirm it…');
  } catch (e) { if (current()) say(plain(e), { bad: true }); }
  finally {
    S.busy = false;
    if (current()) { swapsBusy = false; swapsAt = 0; S.swaps = []; }
    paint();
  }
}
let swapTimer = null;
// Once TAC has switched, the TAC zap still buys the old TAC, which the chain no longer takes: paying for TAC in ETH is then not offered.
// Unread (a failed read), it is offered: the wallet reads the switch again itself before anything is sent.
async function tacSwitch() {
  try {
    const { jsonRpc } = await import('/json-rpc.js?cb=03f17406');
    const call = (data) => jsonRpc(URLS, walletRpcFetch(1))('eth_call', [{ to: V2_CONTRACTS.chain, data }, 'latest']);
    const [now, later] = await Promise.all([call('0x60a0d00d'), call('0xe6fa71d8')]);
    S.tacSwitched = BigInt(later) !== 0n && BigInt(now) === BigInt(later);
  } catch { S.tacSwitched = false; }
  paintSoon();
}
const SLIP = 10_030n;   // the most a swap may cost over its quote: 0.3%, as the wallet sends it
// The most the typed amount would cost in ETH now, for the line under the form. The wallet asks again itself before it confirms or sends.
function priceSwap() {
  clearTimeout(swapTimer);
  if (!swapping() || !typed()) return;
  const key = swapKey();
  if (S.swap?.key === key && Date.now() - S.swap.at < 30_000) return;
  swapTimer = setTimeout(async () => {
    let max = null;
    try {
      const { jsonRpc } = await import('/json-rpc.js?cb=03f17406');
      const call = (to, data) => jsonRpc(URLS, walletRpcFetch(1))('eth_call', [{ to, data }, 'latest']);
      if (S.asset.id === 2) {
        // TAC is priced by its zap, for each share of the swap that may go to the Tacit AMM
        const costs = (await Promise.allSettled([0, 5000, 7500].map((bps) => call(V2_CONTRACTS.swapZapTac, `0x9b5be290${word(withFee(typed()) * 10n ** 10n)}${word(bps)}`))))
          .filter((r) => r.status === 'fulfilled' && /^0x[0-9a-f]{64}$/i.test(r.value)).map((r) => BigInt(r.value)).sort((x, y) => (x < y ? -1 : 1));
        if (costs[0]) max = costs[0] * SLIP / 10_000n;
        if (key !== swapKey()) return;
        S.swap = { key, max, at: Date.now() };
        paint();
        return;
      }
      const token = (await call(V2_CONTRACTS.chain, `0x${TOKEN_OF}${word(S.asset.id)}`)).slice(-40);
      const out = await call(V2_CONTRACTS.quoter, `0xe7798987${V2_CONTRACTS.swapZap.slice(2).toLowerCase().padStart(64, '0')}${word(1)}${word(0)}${token.padStart(64, '0')}${word(withFee(typed()) * 10n ** 10n)}${word(SLIP - 10_000n)}${word(Math.floor(Date.now() / 1000) + 1800)}`).catch(() => null);
      // the quoter's word already holds the 0.3%; wstETH can also be minted at Lido's rate, and the wallet takes whichever costs less
      if (out && out.length >= 2 + 7 * 64) max = BigInt(`0x${out.slice(2 + 6 * 64, 2 + 7 * 64)}`);
      if (S.asset.id === 4) {
        const lido = BigInt(await call(V2_CONTRACTS.zap, `0x${WSTETH_COST}${word(withFee(typed()))}`)) * SLIP / 10_000n;
        if (lido > 0n && (max == null || lido < max)) max = lido;
      }
    } catch { /* no price: the line says so */ }
    if (key !== swapKey()) return;
    S.swap = { key, max, at: Date.now() };
    paint();
  }, 400);
}
// What the typed amount costs in ETH: the row's figure.
function swapLine() {
  if (!typed()) return 'the ETH it takes + gas';
  if (S.swap?.key !== swapKey()) return 'Getting the ETH price\u2026';
  if (!S.swap.max) return 'No ETH price for this amount right now';
  const up = (S.swap.max + 99_999_999_999_999n) / 100_000_000_000_000n;
  return `\u2248 ${up / 10_000n}.${String(up % 10_000n).padStart(4, '0')} ETH + gas`;
}
// What was typed, read kindly: a comma as the decimal point, ".5" as 0.5 and "5." as 5.
const amtText = () => $('sfc-amt').value.trim().replace(',', '.').replace(/^\./, '0.').replace(/\.$/, '');
const typed = () => { try { return parseUnits(amtText(), VALUE_DECIMALS); } catch { return null; } };
const fmt = (units) => formatValue(units, 6);
// an estimate, to the digits that mean something: 1,485.68 or 1.1964 or 0.04985
const about = (units) => { const x = Number(units) / 1e8; return x.toLocaleString('en-US', x < 1 ? { maximumSignificantDigits: 4 } : { maximumFractionDigits: x < 1000 ? 4 : 2 }); };
// a fee to three significant digits (0.000396, not 0.00039582): what it costs at a glance, not to the last wei
const feeText = (units) => { const n = Number(formatValue(units, 18)); return n > 0 ? n.toLocaleString('en-US', { maximumSignificantDigits: 3, maximumFractionDigits: 18, useGrouping: false }) : formatValue(units, 8); };
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

// Display only. Use one /fee snapshot, never the pool from a different /state read.
// Mirror AssetTerms.bought, feeForTip and paidOut without loading wallet WASM before Connect.
function depositEstimate(amount, f, stake = false) {
  const virtual = VIRTUAL[Number(f?.asset) - 1];
  const valid = x => (typeof x === 'string' || Number.isSafeInteger(x)) &&
    /^[0-9]{1,20}$/.test(x) && BigInt(x) < (1n << 64n);
  if (!virtual || typeof amount !== 'bigint' || amount <= 0n || amount >= (1n << 64n) ||
      !valid(f.pool) || !valid(f.shares) || !valid(f.tip)) return null;
  const p = BigInt(f.pool) + virtual, s = BigInt(f.shares) + virtual;
  if (p < s || amount * s >= (1n << 128n)) return null;
  // The least shares paying the tip after the 0.1% exit fee, rounded up.
  const fee = (BigInt(f.tip) * s * 1000n + 999n * p - 1n) / (999n * p);
  if (fee >= (1n << 64n) || fee * p >= (1n << 128n)) return null;
  if (f.depositFee != null && (!valid(f.depositFee) || BigInt(f.depositFee) !== fee)) return null;
  const paidOut = shares => shares * p * 999n / (1000n * s);
  const value = units => {
    if (units >= (1n << 64n) || units * s >= (1n << 128n)) return null;
    const most = units * s / p;
    const bought = most - most * 25n / 10_000n; // reserve for a rate change
    return bought > fee ? paidOut(bought - fee) : 0n;
  };
  if (!stake) return value(amount);

  // go() subtracts the tip after converting ETH. The legacy zap takes that
  // amount as input. The swap zap targets it as output (wallet buildDeposit).
  const want = amount - BigInt(f.tip);
  if (want <= 0n) return 0n;
  if (!V2_CONTRACTS.swapZap) return value(want);
  let funded = want + paidOut(fee);
  for (let k = 0; k < 8; k++) {
    const got = value(funded);
    if (got == null || got >= want) return got;
    funded += want - got + 1n;
  }
  return value(funded);
}
// What an amount will show as private, as a row.
function privateValue(amount, f, symbol, receive = false) {
  const value = depositEstimate(amount, f, zapping());
  if (value == null) return ['You get', 'estimate unavailable'];
  if (!value) return ['You get', 'too small to show'];
  return ['You get', `\u2248 ${about(value)} ${symbol} private`, `Value shown after the 0.1% exit fee${receive ? ', before any relay tip' : ''}.`];
}
// What the amount comes to, as rows: [its name, its figure, the words behind the name (shown when it is pressed)], and a string for a plain note under them.
// A refusal is a string alone, in the rows' place.
function line() {
  if (S.tab === 'receive') {
    const f = S.fee?.assets?.find((x) => Number(x.asset) === S.asset.id), v = feeShown(f, 'deposit'), units = box()?.units, symbol = S.asset.symbol;
    return [...(S.root ? [] : [['From Starfish or Tacit', 'your Tacit2 address'], ['From a wallet or exchange', 'an address made for it']]),
      ...(units && v != null ? [privateValue(units, f, symbol, true)] : []), ...(v != null ? [['Fee', `${feeText(v)} ${symbol}`]] : []), lands()];
  }
  const a = landing(), f = S.fee?.assets?.find((x) => Number(x.asset) === a.id), v = feeShown(f, S.tab === 'deposit' ? 'deposit' : 'send');
  const unread = v == null ? 'set by gas' : `${feeText(v)} ${a.symbol}`, late = `If never picked up, it is returned in ${a.symbol} after 7 days`;
  let n = typed();
  if (n != null && zapping()) n = S.rate ? n * 10n ** 18n / S.rate : null;
  if (!n || v == null) {
    if (S.tab === 'send') return [['They get', 'the full amount'], ['Fee', `${unread}, on top`], lands()];
    if (S.tab === 'withdraw') return [['You get', 'the amount less 0.1%', 'The 0.1% exit fee stays in the pool.'], ['Fee', `${unread}, on top`], lands()];
    if (swapping()) return [['You pay', swapLine()], ['Points on top', pointsWords()], ['Fee', `${unread}, added on top`], lands(late)];
    const g = gainOf(a);
    return [['Earned since launch', g?.gain || g?.from || (a.id === 4 ? 'Lido staking + pool fees' : 'from pool fees'), g?.price ? `${g.from[0].toUpperCase()}${g.from.slice(1)}. A share is worth ${g.price.toFixed(6)} ${a.symbol} now.` : ''],
      ['Points on top', pointsWords(), yld ? 'An estimate at today\u2019s deposits and prices, unlocking daily. It falls as deposits grow.' : ''], ['Fee', unread], lands()];
  }
  const feePart = `Fee ${feeText(v)} ${a.symbol}`;
  if (S.tab === 'deposit' && stablePay()) {
    const q = S.stable?.key === stableKey() ? S.stable.q : null, have = available();
    if (q?.pay && have != null && q.pay * 100_000_000n / 10n ** BigInt(stablePay().decimals) > have) return `That is more than the ${fmt(have)} ${stablePay().symbol} in your wallet`;
    return stableLine(n, v, f);
  }
  if (S.tab === 'deposit' && !swapping() && available() != null && typed() > available()) return `That is more than the ${fmt(available())} ${S.asset.symbol} in your wallet`;
  if (S.tab === 'deposit') {
    // The fee quote does not include the room for a change in the share price.
    const change = ['Any change', 'back to your wallet', `A small reserve covers pool rate changes. When your deposit lands, any unused ${a.symbol} goes back to your Ethereum address as a refund or credit.`];
    if (swapping()) return [['You pay', swapLine(), S.swap?.max ? PAY_TIP : ''], change, ['Fee', `${feeText(v)} ${a.symbol}, added on top`], lands(`${fmt(n)} ${a.symbol} lands private`, late)];
    if (n <= v) return `${feePart}, taken from the deposit`;
    return [privateValue(n, f, a.symbol), change, ['Fee', `${feeText(v)} ${a.symbol}`], lands()];
  }
  const have = available();
  if (have != null && n + v > have) {
    const coming = landingOf(a.id);
    return coming > 0n ? `That is more than you can spend yet\n${fmt(have)} ${a.symbol} is spendable now, ${fmt(coming)} is still arriving` : `That is more than your private balance\n${fmt(have)} ${a.symbol}, and the fee is ${feeText(v)}`;
  }
  if (S.tab === 'send') return [['They get', `${fmt(n)} ${a.symbol}`], ['Fee', `${feeText(v)} ${a.symbol}, on top`], lands()];
  if (stableOutPick()) return outLine(n, v, a);
  return [['You get', `\u2248 ${about(n - n / 1000n)} ${a.symbol} on Ethereum`, 'After the 0.1% exit fee, which stays in the pool.'], ['Fee', `${feeText(v)} ${a.symbol}, on top`], lands()];
}
const pointsWords = () => (yld ? `\u2248 ${yldN(yld.total)}% in TAC, over ${yld.days} days` : 'in TAC');
// The rows on the page. They are written only when they changed, and the one whose words are open stays open.
let toldOf = '';
const esc = (x) => String(x).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
function paintLine() {
  const el = $('sfc-line'), got = line(), rows = typeof got === 'string' ? [] : got.filter((r) => typeof r !== 'string');
  const notes = typeof got === 'string' ? [got] : got.filter((r) => typeof r === 'string');
  if (S.root && limitStop()) notes.push('The fee can be at most 5% of an amount');
  const html = (rows.length ? `<dl class="sfc-r">${rows.map(([name, value, more]) => (more
    ? `<div><dt><button type="button" class="sfc-tip" data-tip="${esc(name)}" aria-expanded="${toldOf === name}">${esc(name)}</button></dt> <dd>${esc(value)}</dd> <dd class="more"${toldOf === name ? '' : ' hidden'}>${esc(more)}</dd></div>`
    : `<div><dt>${esc(name)}</dt> <dd>${esc(value)}</dd></div>`)).join('\n')}</dl>` : '') + notes.map((x) => `<p>${esc(x)}</p>`).join('\n');
  el.dataset.rows = S.tab === 'deposit' ? '4' : '3';
  el.toggleAttribute('data-stop', typeof got === 'string');
  if (el.dataset.html === html) return;
  const on = el.contains(document.activeElement) ? document.activeElement.dataset.tip : null;
  el.dataset.html = html; el.innerHTML = html;
  if (on) el.querySelector(`[data-tip="${on}"]`)?.focus({ preventScroll: true });
}

// What the typed deposit will show as private, in value units, as the line above says it (null when that is not known yet). Its row shows this from the press;
// the wallet's own figure replaces it as soon as it has one (`confirmSpend`'s `lands`), before anything is proven.
function landsPrivate() {
  const a = landing(), f = S.fee?.assets?.find((x) => Number(x.asset) === a.id), n = typed();
  if (!n) return null;
  if (swapping()) return n;
  if (stablePay()) {
    if (!S.stableIn) return n;
    const q = S.stable?.key === stableKey() ? S.stable.q : null;
    return (q?.out && depositEstimate(q.out * (10_000n - STABLE_CUSHION) / 10_000n / 10_000_000_000n, f, false)) || null;
  }
  if (zapping()) return (S.rate && depositEstimate(n * 10n ** 18n / S.rate, f, true)) || null;
  return depositEstimate(n, f, false) || null;
}

// A positive amount can buy no spendable value even above the tip. Use the same
// estimate as the preview. Unknown terms leave the original fee check in place.
// The wallet pays a fee of at most 5% of an amount (or the coin's floor) and refuses after the press, so the button asks first and names the least that goes.
function limitStop() {
  const w = typeof wallet === 'function' && S.root && S.tab !== 'receive' ? wallet() : null;
  if (!w?.feeMinimum || !typed() || (S.tab === 'deposit' && stablePay())) return null;
  const a = landing(), v = feeShown(S.fee?.assets?.find((x) => Number(x.asset) === a.id), S.tab === 'deposit' ? 'deposit' : 'send');
  if (v == null || (zapping() && !S.rate)) return null;
  const n = zapping() ? typed() * 10n ** 18n / S.rate : typed();
  // paying with ETH, the fee is bought on top of what is typed; otherwise it comes out of it
  const onTop = S.tab === 'deposit' && swapping() && !zapping();
  if (v <= w.feeLimit(a.id, onTop ? (n + v) * 10036n / 10000n : n)) return null;
  let least = w.feeMinimum(a.id, v);
  if (!least) return null;
  if (onTop) least -= v;
  if (zapping()) least = least * S.rate / 10n ** 18n;
  const step = 10n ** BigInt(Math.max(0, String(least).length - 3));
  return `Minimum ${formatValue((least + step - 1n) / step * step, 8)} ${S.asset.symbol} at this gas price`;
}
function feeStop() {
  if (S.tab !== 'deposit' || swapping()) return limitStop();
  const a = landing(), f = S.fee?.assets?.find((x) => Number(x.asset) === a.id);
  let n = typed();
  if (!n) return null;
  if (zapping()) {
    if (!S.rate) return null;
    n = n * 10n ** 18n / S.rate;
  }
  if (!n || depositEstimate(n, f, zapping()) === 0n) return 'Increase deposit amount';
  const v = feeShown(f, 'deposit');
  if (v == null || n > v) return limitStop();
  const min = zapping() ? v * S.rate / 10n ** 18n : v, step = 10n ** BigInt(Math.max(0, String(min).length - 2));
  return `Minimum ${formatValue((min / step + 1n) * step, 8)} ${S.asset.symbol}`;
}

// TAC from Tacit V1 and a Tornado Cash note, two ways of paying: drawn by /starfish/wallet/move.js and tornado.js in the amount's place.
let moveLoad = null, tornadoLoad = null;
const moving = () => S.move && S.tab === 'deposit';
function paintMoving() {
  const on = moving(), tornado = on && S.move === 'tornado', panel = $('sfc-move');
  panel.hidden = !on || tornado;
  $('sfc-tornado').hidden = !tornado;
  card.toggleAttribute('data-move', on);
  if (!on) return;
  if (tornado) {
    (tornadoLoad ||= import('/starfish/wallet/tornado.js?cb=b13cc6d3')).then((m) => {
      if (moving() && S.move === 'tornado') m.mountTornado($('sfc-tornado'), {
        beforeWallet: requirePromptGuard, reloadAdvice, wallet, address: () => S.address, provider: () => S.provider, connect: () => go(),
        walletSpend: () => {
          const session = reads;
          return info => session === reads && (!info.uncertain || confirmSpend(info));
        },
      });
    }, () => { tornadoLoad = null; say('This could not be loaded. Check your connection and try again.', { bad: true }); });
    return;
  }
  (moveLoad ||= import('/starfish/wallet/move.js?cb=9bac7981')).then((m) => {
    if (!moving()) return;
    m.mountMove(panel, {
      wallet, address: () => S.address, provider: () => S.provider, amount: moveAmount,
      connect: () => go(),
      read: (to, data) => load().then((l) => l.read(to, data)),
      rpc: (method, params) => load().then((l) => l.rpc(method, params)),
      sendTx: ({ to, data, onWalletPhase }) => sendMainnet(S.provider, { to, data }, onWalletPhase),
    });
  }, () => { moveLoad = null; say('This could not be loaded. Check your connection and try again.', { bad: true }); });
}
let moveAmount = '';

// A private gift link (/starfish/wallet/gift-ui.js): the claimer's panel when the address bar holds a link, the sender's from the Send tab. The panel takes the
// card's place (the form is hidden; for a claimer the tabs too), and everything it needs from the card comes through giftEnv.
let giftLoad = null;
// Making a gift link is open to everyone while this is true. Set it false to hold the Send tab's option back: a browser with localStorage['tacit-starfish-gift'] = '1'
// still sees it, for trying a change first. Opening a link is never held back by it: a link works for whoever holds it.
const GIFT_LINKS_OPEN = true;
const giftOpen = () => { if (GIFT_LINKS_OPEN) return true; try { return localStorage.getItem('tacit-starfish-gift') === '1'; } catch { return false; } };
const gifting = () => S.gift === 'claim' || (S.gift === 'make' && S.tab === 'send' && giftOpen());
const giftEnv = () => ({
  wallet, root: () => S.root, factory: { forRoot: (r) => globalThis.__tacitV2Wallet.forRoot(r) },
  ready: async () => { warmWasm(); await load(); },
  connect: () => go(),
  fee: (id) => feeShown(S.fee?.assets?.find((x) => Number(x.asset) === id), 'send'),
  balances: () => S.balances,
  refresh: () => { fee(); balances(); },
  lock: (on) => { S.lock = on; },
  cheer, plain, origin: location.origin,
  asset: S.asset.id, amount: $('sfc-amt').value.trim(),
  leave: () => { S.gift = null; paint(); },
  // a spent link has no business staying in the address bar
  done: () => { try { history.replaceState(null, '', location.pathname + location.search); } catch { /* an address bar that cannot be changed keeps it */ } },
  // the claim was refused after all: the link goes back, or a reload would lose it
  undone: (hash) => { try { history.replaceState(null, '', location.pathname + location.search + hash); } catch { /* the panel still holds it */ } },
});
function paintGift() {
  const on = gifting(), panel = $('sfc-gift');
  panel.hidden = !on;
  if (on) card.dataset.gift = S.gift; else delete card.dataset.gift;
  $('sfc-giftlink').hidden = !(S.tab === 'send' && giftOpen() && !on);
  if (!on) { if (panel.firstChild) giftLoad?.then((m) => m.leaveGift(panel), () => {}); return; }
  (giftLoad ||= import('/starfish/wallet/gift-ui.js?cb=b0104499')).then((m) => {
    if (!gifting()) return;
    if (S.gift === 'claim') m.mountClaimGift(panel, giftEnv(), location.hash); else m.mountMakeGift(panel, giftEnv());
  }, () => { giftLoad = null; say('This could not be loaded. Check your connection and try again.', { bad: true }); });
}
// Receive, with the wallet open: the wallet's own tacit2 address (tacit2-id.js), worked out in this tab from the wallet the card configured (chain 1, the
// beta's landing contract), with nothing sent or stored; and the line for the deposit box, which takes the asset from any wallet or exchange.
const HERE = V2_ALPHA ? null : { name: 'Starfish beta', chainId: 1, chain: V2_CONTRACTS.chain };
const TACIT2_NOTE = 'For people already on Starfish or Tacit. They pay it privately, with no public Ethereum address in the payment.';
const inboxLine = (symbol) => `For ${symbol} from any wallet or exchange: press Show my address.`;
const WORDS = { deposit: 'Private money that earns', send: 'Pay anyone in private', withdraw: 'To any Ethereum address', receive: 'Get paid in private' };
const setCoin = (id, key) => $(id).setAttribute('href', `#tk-${key}`);
// "Pay with": the ways the chosen coin can be paid for, a menu where there is more than one. Then the amount's own words: which side of the deposit it is, and in what coin.
function paintPay() {
  const a = landing(), key = payKey(), sp = stablePay();
  let n = 0, name = a.symbol;
  for (const o of $('sfc-menu').children) {
    const k = o.dataset.pay || o.dataset.asset, open = payOpen(k, a.id);
    o.hidden = !open; o.setAttribute('aria-selected', String(k === key));
    if (open) n++;
    if (k === key && k !== 'token') name = o.querySelector('b').textContent;
  }
  $('sfc-own').textContent = a.symbol; setCoin('sfc-own-use', a.key);
  $('sfc-pay-eth').textContent = a.id === 4 ? 'Turned into wstETH on the way in' : 'Swapped in the same transaction';
  $('sfc-pay-name').textContent = name; setCoin('sfc-pay-use', key === 'token' ? a.key : key === 'tac-v1' ? 'tac' : key === 'eth-tornado' ? 'eth' : key);
  $('sfc-coin').disabled = n < 2;
  const sides = twoSides();
  $('sfc-stable-mode').hidden = !sides;
  card.querySelectorAll('[data-smode]').forEach((x) => {
    x.disabled = S.busy;
    x.setAttribute('aria-pressed', String((x.dataset.smode === 'in') === paySide()));
  });
  $('sfc-amt-label').classList.toggle('vh', sides);
  $('sfc-amt-label').textContent = sides ? (paySide() ? 'You pay' : 'You get') : swapping() ? 'You get' : 'You deposit';
  if (sp) priceStable();
}
// The reads of a visit answer one after the other: those that land close together are painted once, in the next frame.
let painting = 0;
const paintSoon = () => { painting ||= requestAnimationFrame(() => { painting = 0; paint(); }); };
function paint() {
  const t = S.tab, held = holding ? $('sfc-form') : null, heldAt = held ? held.getBoundingClientRect().top : 0;
  card.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
  card.setAttribute('aria-busy', String(!!S.busy));
  $('sfc-tabs').dataset.at = t;
  $('sfc-word').textContent = WORDS[t];
  if (canSwap()) {
    // Until the person picks, pay with ETH when the wallet holds none of the token: the deposit then just works.
    const tok = S.pub[`${S.address}:${S.asset.id}`];
    if (S.payPicked !== S.asset.id && tok != null && S.payEth !== (tok === 0n)) {
      // ETH into wstETH opens on what is paid, as it does from the menu: Max and the wallet's balance go with it. A figure already typed was typed as wstETH, so it keeps that side.
      if (tok === 0n && S.asset.id === 4 && !$('sfc-amt').value) payWith(true);
      else { S.payEth = tok === 0n; S.swap = null; }
    }
    priceSwap();
  }
  $('sfc-pay').hidden = t !== 'deposit';
  if (t === 'deposit') paintPay();
  else { $('sfc-stable-mode').hidden = true; $('sfc-amt-label').classList.remove('vh'); $('sfc-amt-label').textContent = { send: 'You send', withdraw: 'You withdraw', receive: 'You receive' }[t]; }
  $('sfc-unit').textContent = unit().symbol; setCoin('sfc-coin-use', unit().key); $('sfc-tile').dataset.coin = unit().key;
  $('sfc-tile').hidden = t === 'receive';
  const len = $('sfc-amt').value.length;
  $('sfc-amt').dataset.len = len > 11 ? 'longer' : len > 6 ? 'long' : '';
  $('sfc-to-row').hidden = t === 'deposit' || t === 'receive';
  const b = box();
  $('sfc-box').hidden = !(t === 'receive' && S.root && b);
  $('sfc-box-self').hidden = !(b && b.units);
  if (b) {
    $('sfc-box-addr').textContent = b.address;
    $('sfc-box-has').textContent = b.units ? `${fmt(b.units)} ${S.asset.symbol} arrived` : `Send ${S.asset.symbol} here from any wallet or exchange`;
  }
  $('sfc-wei').hidden = !(t === 'receive' && S.root);
  $('sfc-inbox').hidden = !(t === 'receive' && S.root && !b);
  $('sfc-inbox').textContent = inboxLine(S.asset.symbol);
  paintTacit2($('sfc-id'), t === 'receive' && S.root ? wallet() : null, HERE, { note: TACIT2_NOTE });
  paintEarn();
  $('sfc-to-label').textContent = t === 'withdraw' ? 'To Ethereum address or name' : 'To';
  $('sfc-to').placeholder = t === 'withdraw' ? '0x… or name.wei' : 'name.wei or tacit2:…';
  $('sfc-self').hidden = t !== 'withdraw';
  const outs = t === 'withdraw' && (S.asset.id === 3 || S.asset.id === 4) && V2_CONTRACTS.calls;
  $('sfc-out').hidden = !outs;
  if (outs) {
    // DAI goes out as itself, a stablecoin or ETH; wstETH as itself or ETH
    for (const o of $('sfc-out-menu').children) { o.hidden = S.asset.id === 4 && !['', 'eth'].includes(o.dataset.out); o.setAttribute('aria-selected', String((o.dataset.out || null) === S.outStable)); }
    const as = STABLE_PAY.find((p) => p.key === S.outStable) || (S.outStable === 'eth' ? assetOf('eth') : S.asset);
    $('sfc-same').textContent = S.asset.symbol; setCoin('sfc-same-use', S.asset.key);
    $('sfc-out-name').textContent = as.symbol; setCoin('sfc-out-use', as.key);
  }
  priceOut();
  paintSwaps();
  $('sfc-mine').hidden = !S.address;
  $('sfc-who').textContent = S.address ? short(S.address) : '';
  const go = $('sfc-go');
  go.disabled = S.busy || (S.opening && !S.root);
  $('sfc-direct').hidden = !(S.root && directOn());
  $('sfc-direct').disabled = S.busy || !!(S.root && (capStop() || feeStop()));
  go.textContent = !S.root ? (S.opening || S.busy ? 'Opening…' : S.address ? 'Sign to open' : 'Connect wallet') : S.busy && S.flight?.button ? S.flight.button : t === 'deposit' ? 'Deposit' : t === 'send' ? 'Send privately' : t === 'withdraw' ? 'Withdraw' : !b ? 'Show my address' : b.units ? 'Complete' : 'Check for payment';
  const stop = S.root && !S.busy ? capStop() || feeStop() : null;
  if (stop) { go.disabled = true; go.textContent = stop; }
  const bal = $('sfc-bal');
  paintBal(bal);
  paintCombine();
  paintActs();
  paintCaps();
  paintCoins();
  paintLine();
  paintPct();
  paintMoving();
  paintGift();
  if (held) { const moved = held.getBoundingClientRect().top - heldAt; if (Math.abs(moved) >= 1) scrollBy({ top: moved, behavior: 'instant' }); }
}
// A quiet line under the balance where notes are spent (Send and Withdraw), only while the account holds more than two of the chosen asset (one spend draws on two).
const noteCount = (id) => Number(S.view?.noteCounts?.[id] || 0);
// the rule, kept plain for the tests: the control shows only for more than two notes; the error carries the fix only for the wallet's own "no two cover it" refusal
export const offersCombine = (counts, id) => Number(counts?.[id] || 0) > 2;
// What the card says about the notes of one asset: how many, and each one's amount, largest first (the largest three, then "+ N smaller")
export function notesSplit(units, show = 3) {
  const n = units?.length || 0;
  if (!n) return { count: '', split: '' };
  const shown = units.slice(0, show).map((u) => fmt(u)), rest = n - shown.length;
  return { count: n === 1 ? '1 note' : `${n} notes`, split: shown.join(', ') + (rest > 0 ? ` + ${rest} smaller` : '') };
}
export const coverError = (n) => `You hold ${n} notes; one payment uses up to two, and no two cover this amount and its fee. Try a smaller amount.`;
export const errorOffersCombine = (e, counts, id) => /not enough in two notes/i.test(String(e?.message || e)) && offersCombine(counts, id);
function paintCombine() {
  const el = $('sfc-combine'), id = S.asset.id, n = S.root ? noteCount(id) : 0;
  el.hidden = !(S.root && (S.tab === 'send' || S.tab === 'withdraw') && offersCombine(S.view?.noteCounts, id));
  if (el.hidden) return;
  $('sfc-combine-n').textContent = `${n} ${S.asset.symbol} notes: ${notesSplit(S.view?.noteSplit?.[id]).split}. One payment uses up to two.`;
  const b = el.querySelector('button');
  b.dataset.combine = String(id); b.disabled = S.busy; b.textContent = COMBINE_LABEL;
}
const restartText = (info) => info.before
  ? 'The leader has not confirmed receipt. Waiting to retry the same proof.'
  : 'Waiting for the leader to confirm the status of this spend.';
// Merges the two largest notes of one asset into one, on a click and nowhere else: with more notes left the control stays and the next click takes the next pair.
async function combineNotes(id) {
  if (S.busy || !S.root || id !== S.asset.id || !offersCombine(S.view?.noteCounts, id)) return;
  const w = wallet(), a = V2_ASSETS.find((x) => x.id === Number(id));
  if (!w || !a) return;
  S.busy = true; S.lock = true; say(''); paint();
  const mine = ++flow, session = reads;
  const stale = () => mine !== flow || session !== reads;
  let flowDone = false;
  const free = () => { if (flowDone || mine !== flow) return; flowDone = true; S.busy = false; S.lock = false; paint(); };
  try {
    const onStage = (stage, info = {}) => {
      if (flowDone) return;
      if (stale()) { if (stage === 'accepted') free(); return; }
      if (stage === 'warning') say(info.message, { bad: true });
      else if (stage === 'restarting') say(restartText(info));
      else if (stage === 'proof') say(info.fits === false ? 'Proving again…' : 'Proved. Sending…');
      else if (stage === 'accepted') { say('Sent. Your notes are combined once its block lands.'); free(); balances(); }
      else if (stage === 'landed') balances();
    };
    say('Proving on this device…');
    await new Promise((ok) => setTimeout(ok, 30));
    if (stale()) return;
    await w.pending?.().catch(() => {});
    if (stale()) return;
    const r = await w.combine(a.id, { onStage, confirm: async info => !stale() && (await confirmSpend(info)) === true && !stale() });
    if (stale()) return;
    if (r?.receipt?.status === 'refused') say('The node refused this. Check it before trying again.', { bad: true, wallet: true });
    balances();
  } catch (e) {
    if (stale()) return;
    say(plain(e), { bad: true });
  } finally { free(); }
}
// What each pool holds: the total in the core, one row per asset, and the whole of it in dollars. Caps are gone, so there is no limit to show.
// The total is priced from reads the page already trusts: Uniswap's quoter for DAI per ETH (DAI counts as a dollar), the Precision pool for TAC, the zap for wstETH.
const QUOTE_SINGLE = 'c6a5026a', WETH_ADDR = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2n, DAI_TOKEN = 0x6B175474E89094C44Da98b954EedeAC495271d0Fn;
let tvlPx = null, tvlAt = 0, tvlLoad = null;
function readTvlPrices() {
  if (tvlLoad || Date.now() - tvlAt < 120_000) return;
  tvlLoad = (async () => {
    const { jsonRpc } = await import('/json-rpc.js?cb=03f17406');
    const call = (to, data) => jsonRpc(URLS, walletRpcFetch(1))('eth_call', [{ to, data }, 'latest']);
    const [wst, sp, q] = await Promise.all([
      call(V2_CONTRACTS.zap, `0x${WSTETH_COST}${word(10n ** 8n)}`),
      call('0x0155358241411dB868BA714aE7c83A27087e3D6E', '0x2af1f249'),
      call('0x61fFE014bA17989E743c5F6cB21bF9697530B21e', `0x${QUOTE_SINGLE}${word(WETH_ADDR)}${word(DAI_TOKEN)}${word(10n ** 18n)}${word(500n)}${word(0n)}`),
    ]);
    const sq = Number(BigInt(sp)) / 1e18, daiPerEth = Number(BigInt(`0x${String(q).slice(2, 66)}`)) / 1e18, wstEth = Number(BigInt(wst)) / 1e18;
    tvlPx = sq > 0 && daiPerEth > 0 && wstEth > 0 ? { tacEth: 1 / (sq * sq), wstEth, daiPerEth } : null;
  })().catch(() => {}).then(() => { tvlLoad = null; tvlAt = Date.now(); paintCaps(); paintPct(); });
}
// The pools' total in dollars (ETH x DAI per ETH), or null while a price is missing: a half-priced total would mislead.
function tvlUsd(pools, px) {
  if (!px) return null;
  let eth = 0;
  for (const r of pools) {
    const have = r.have;
    eth += r.a.key === 'eth' ? have : r.a.key === 'wsteth' ? have * px.wstEth : r.a.key === 'tac' ? have * px.tacEth : have / px.daiPerEth;
  }
  return Number.isFinite(eth) && eth > 0 ? eth * px.daiPerEth : null;
}
const usdText = (x) => (x >= 1e6 ? `$${+(x / 1e6).toFixed(2)}M` : x >= 1e4 ? `$${Math.round(x / 1e3)}k` : `$${Math.round(x).toLocaleString('en-US')}`);
function paintCaps() {
  const el = $('sfc-caps');
  const n = (x) => (x >= 1e4 ? `${+(x / 1e3).toFixed(1)}k` : x >= 100 ? String(Math.round(x)) : String(+x.toPrecision(x < 1 ? 2 : 3)));
  const rows = (S.pools || []).map((p) => ({ a: V2_ASSETS.find((a) => a.id === Number(p.asset)), have: Number(p.pool) / 1e8 })).filter((r) => r.a && Number.isFinite(r.have));
  if (rows.length) readTvlPrices();
  const total = rows.length === V2_ASSETS.length ? tvlUsd(rows, tvlPx) : null;
  if (total != null) $('sfc-sum').textContent = `${usdText(total)} in the pool`;
  // The list keeps its room (`data-wait`, sized in the page's style) while the node's state is still being read. A read that fails gives it up.
  const wait = !rows.length && !S.poolsFailed;
  el.hidden = !rows.length && !wait;
  el.toggleAttribute('data-wait', wait);
  const html = rows.map((r) => `<li class="a-${r.a.key}"><svg aria-hidden="true"><use href="#tk-${r.a.key}"/></svg><span><b>${n(r.have)}</b> ${r.a.symbol}</span></li>`).join('');
  if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; }
  const note = $('sfc-capnote');
  if (note) note.hidden = true;
}

// A row's menu ("Pay with", "Receive as"): a listbox under its button, with the keys a menu has. An option's choice goes through the card's click handler like any other.
function rowMenu(pick) {
  const btn = pick.querySelector('.sfc-coin'), menu = pick.querySelector('.sfc-menu');
  const opts = () => [...menu.querySelectorAll('[role="option"]:not([hidden])')];
  const show = (on) => {
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) (opts().find((o) => o.getAttribute('aria-selected') === 'true') || opts()[0])?.focus({ preventScroll: true });
  };
  btn.addEventListener('click', () => show(menu.hidden));
  btn.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); show(true);
  });
  menu.addEventListener('click', (e) => {
    if (!e.target.closest('[role="option"]')) return;
    show(false);
    if (e.detail) document.activeElement?.blur(); else btn.focus({ preventScroll: true });
  });
  menu.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Tab') { show(false); return; }
    if (e.key === 'Escape') { e.preventDefault(); show(false); btn.focus(); return; }
    const all = opts(), i = all.indexOf(document.activeElement), n = all.length;
    let to = { ArrowDown: (i + 1) % n, ArrowUp: (i + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    if (to == null && e.key.length === 1 && e.key !== ' ') to = all.findIndex((o) => o.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
    if (to == null || to < 0) return;
    e.preventDefault(); all[to].focus();
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !pick.contains(e.target)) show(false); });
}

// What the wallet asks before it proves anything. A deposit at the fee the line showed needs no second question; DAI's permit, a send and a withdrawal do.
function confirmSpend(info) {
  const v = (units) => `${formatValue(BigInt(units))} ${info.asset}`;
  if (info.kind === 'exit-and-call' && info.swap) {
    const p = [ETH_FROM_DAI, ETH_FROM_WSTETH, ...STABLE_PAY].find((x) => x.key === info.swap.key);
    // Consent names the exact minimum enforced by the swap, down to the last base unit.
    const c = (raw) => {
      const digits = BigInt(raw).toString().padStart(p.decimals + 1, '0');
      const fraction = digits.slice(-p.decimals).replace(/0+$/, '');
      return BigInt(digits.slice(0, -p.decimals)).toLocaleString('en-US') + (fraction ? '.' + fraction : '');
    };
    return askYes([`Withdraw ${v(info.amount)} and swap it to ${p.symbol}`, `About ${v(info.exitProceeds)} exits to a swap escrow, after the 0.1% exit fee.`, `The swap pays at least ${c(info.swap.floor)} ${p.symbol} (quoted ${c(info.swap.quoted)}) to ${info.name ? info.name + " (" + info.to + ")" : info.to}.`, `Any ${info.asset} left over, or all of it if the swap is never run, goes to ${info.refund} as ${info.asset}.`, '', 'This swap is public on Ethereum. The ordinary withdrawal is the one that stays private.', 'After the block lands, press Finish swap to run it from your wallet.', '', 'Continue?'].join('\n'));
  }
  if ((info.kind === 'deposit' || info.kind === 'complete-box') && !info.note && !info.uncertain) {
    const shown = feeShown(S.fee?.assets?.find((x) => Number(x.asset) === landing().id), 'deposit');
    if (shown != null && BigInt(info.fee) <= shown + shown / 10n + 1n) return true;
  }
  if (info.kind === 'combine') return askYes([`Combine your ${info.notes > 2 ? 'two largest ' : ''}${info.asset} notes into one`, `New note: about ${v(info.amount)}`, `Fee: ${v(info.fee)}`, `Notes: ${info.notes} \u2192 ${info.after}`, '', 'Continue?'].join('\n'));
  const lines = [info.kind === 'complete-box' ? `Complete deposit box for ${v(info.amount)}` : info.kind === 'deposit' ? `Deposit ${v(info.amount)}` : info.exit ? `Withdraw ${v(info.amount)} to Ethereum` : `Send ${v(info.amount)} privately`];
  if (info.exit && info.exitProceeds != null) lines.push(`About ${v(info.exitProceeds)} lands on Ethereum, after the 0.1% exit fee.`);      // exitProceeds is what the contract pays out, already net of that fee
  lines.push(`Fee: ${v(info.fee)}`);
  if (info.kind === 'send') lines.push(`From your private balance: about ${v(BigInt(info.amount) + BigInt(info.fee))}`);
  if (info.recipient) lines.push(info.name ? `To: ${info.name}\n${info.recipient}` : `To: ${info.recipient}`);
  if (info.uncertain) {
    if (typeof globalThis.confirm !== 'function') return false;
    lines.push('', `Your earlier ${v(info.uncertain.amount)} deposit may have been sent. Check your wallet activity before continuing. This creates a separate deposit.`);
  }
  if (info.note) lines.push('', info.note);
  return askYes([...lines, '', 'Continue?'].join('\n'));
}

async function ethToWsteth(units) {
  const { read } = await load();
  const wei = units * 10n ** 10n;
  let n = wei * 10n ** 8n / await rate();
  for (let i = 0; i < 4 && n > 0n; i++) {
    if (BigInt(await read(V2_CONTRACTS.zap, `0x${WSTETH_COST}${word(n)}`)) <= wei) return n;
    n -= 1n;
  }
  throw new Error('That amount is too small to stake.');
}

// Signatures and transactions are for Ethereum: a wallet left on another network would sign a permit for that one, or send there.
async function onEthereum(p) {
  p = sessionProvider(p);
  if (BigInt(await p.request({ method: 'eth_chainId' })) !== 1n) await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
  return p;
}

// DAI approval can fail before a pending row exists. A lost reply still
// needs its recovery message, even if the provider has since changed.
function reloadAdvice(e) {
  if (!e?.uncertain && e?.cause?.reloadWallet) return 'Reload this page to update the wallet connection.';
}

function plain(e) {
  const advice = reloadAdvice(e);
  if (advice) return advice;
  if (e?.code === 4001 || e?.code === 'ACTION_REJECTED') return 'Cancelled. Nothing was sent.';
  const m = String(e?.message || e);
  if (e?.code === -32002 || /already pending/i.test(m)) return 'Your wallet already has a request open. Finish it there, then press again.';
  if (!e?.said && /not enough in two notes/i.test(m)) return 'One payment draws on up to two notes, and no two cover this amount and its fee. Try a smaller amount.';
  if (/^(failed to fetch|load failed|networkerror)/i.test(m)) return 'The network did not answer. Check your connection and your activity here, then try again.';
  return m;
}
// A figure that arrived whole, with its thousands taken out ("1,000", "1,000.5", "1.000,5"); null when it cannot be read without guessing (1.5e3, two
// marks that group nothing). A lone comma stays a decimal mark.
function pastedAmount(v) {
  const s = v.trim();
  if (/\d\s*e\s*[+-]?\d/i.test(s)) return null;
  if (/^\D*[1-9]\d{0,2}(,\d{3})+(\.\d*)?[^\d,.]*$/.test(s)) return s.replace(/,/g, '');
  if (/^\D*[1-9]\d{0,2}(\.\d{3})+,\d*[^\d,.]*$/.test(s)) return s.replace(/\./g, '').replace(',', '.');
  return /\d[.,]\d*[.,]\d/.test(s) ? null : v;
}
function amountError() {
  const s = $('sfc-amt').value.trim();
  if (!s || typed() != null) return 'Enter an amount.';
  if (/^\d*,\d*$/.test(s)) return 'Use a dot for decimals, like 0.5.';
  if (/^\.\d+$/.test(s)) return `Write it as 0${s}`;
  if (/^\d+\.$/.test(s)) return `Write it as ${s.slice(0, -1)}`;
  if (/^\d+\.\d{9,}$/.test(s)) return 'Use at most 8 decimal places.';
  return 'Enter the amount in digits, like 0.5.';
}
// the quiet "Skip leaders" link: under Send and Withdraw to an address only, never under Deposit, Receive, a swap out or the alpha, and gone once the chain reads as frozen
function directOn() { return !S.move && directAvailable({ mode: (S.tab === 'send' || S.tab === 'withdraw') && !stableOutPick() ? 'send' : S.tab, alpha: V2_ALPHA, frozen: S.frozen === true }); }
async function go(direct = false) {
  if (S.busy || (S.opening && !S.root)) return;
  S.busy = true; say(''); paint();
  const mine = ++flow;
  // An account change replaces reads even when the same wallet reconnects.
  const session = S.root ? reads : null;
  const stale = () => mine !== flow || (session !== null && session !== reads);
  holding = true;
  let flowDone = false, fl = null;
  const free = () => { if (flowDone || mine !== flow) return; flowDone = true; S.busy = false; S.lock = false; if (S.flight === fl) S.flight = null; paint(); holding = false; };
  try {
    if (!S.root) { await connect(); return; }
    if (S.tab === 'deposit') requirePromptGuard();
    S.lock = true;   // the tab and the token stay as they are until this is sent or has failed: the confirmation reads them
    const t = S.tab;
    if (t === 'receive') { await goReceive(stale, free); return; }
    let amount = typed();
    if (!amount) throw new Error(amountError());
    const to = $('sfc-to').value.trim();
    if (t === 'withdraw' && !to) throw new Error('Enter the Ethereum address or name to withdraw to.');
    // a .wei, .gwei or .eth name stands for the Ethereum address it points to: the wallet reads it, and the confirmation shows both
    if (t === 'withdraw' && classifyRecipient(to).kind !== 'ethereum' && !PAYS_NAME.test(to)) throw new Error('Enter an Ethereum (0x) address, or a .wei, .gwei or .eth name.');
    if (t === 'send' && !/^v2-/.test(classifyRecipient(to).kind) && !/^[^\s.]+\.(g?wei|eth)$/i.test(to)) throw new Error(classifyRecipient(to).kind === 'ethereum' ? 'Use Withdraw to pay an Ethereum address.' : 'Enter a .wei name or a tacit2: address.');
    const w = wallet(), swapRoot = S.root, sender = S.address;
    // the fee moves with gas: a Max send or withdraw is held to the most that goes now, so a fee that rose since Max was pressed does not refuse it
    if (t !== 'deposit' && S.maxed?.tab === t && S.maxed.asset === S.asset.id && S.maxed.value === $('sfc-amt').value) {
      const m = await Promise.resolve(w.sendable?.(S.asset.id)).catch(() => null);
      if (mine !== flow) return;
      if (m && !m.partial && m.send > 0n && m.send < amount) amount = m.send;
    }
    // "Skip leaders": a send or a withdraw to an address (not a swap out), on a chain that takes forced entries
    if (direct === true && !directOn()) throw new Error('A direct post is for a send or a withdraw.');
    if (direct === true) {
      requirePromptGuard();
      const frozen = await w.frozen?.().catch(() => false);
      if (stale()) return;
      if (frozen) { S.frozen = true; throw new Error('The chain is frozen, so no spend can be posted to it. The emergency exit under Private balances pays out your balance.'); }
    }
    // a deposit has its row from here on (`shownRows`): the steps below move it, and it counts as arriving once its transaction is out
    if (t === 'deposit') {
      fl = S.flight = { key: `flight-${mine}`, id: null, asset: landing().id, units: landsPrivate(), typed: $('sfc-amt').value, step: 'Proof', label: 'Proving on this device', button: 'Proving\u2026', sent: 0, mined: false, seen: false, txHash: null };
      S.flights.push(fl);
      warmCheer();
      paint();
    }
    const stepTo = (step, label, button) => { if (!fl || fl.sent || !S.flights.includes(fl)) return; Object.assign(fl, { step, label, button }); paint(); };
    // the node's id for the spend is the key of the wallet's own row: the row under way takes it, element and all
    const adopt = (nodeId) => {
      if (!fl || fl.id != null || nodeId == null) return;
      const li = [...$('sfc-acts').children].find((x) => x.dataset.key === fl.key);
      fl.id = nodeId; fl.key = String(nodeId);
      if (li) li.dataset.key = fl.key;
    };
    let id = S.asset.id, kind = null;
    if (zapping()) {
      // the typed ETH buys wstETH by the cheaper of Lido's mint and a swap; the wstETH fee is bought on top, so it comes out of what lands
      const fee = feeShown(S.fee?.assets?.find((x) => Number(x.asset) === 4), 'deposit') ?? 0n;
      amount = await ethToWsteth(amount) - fee; id = 4; kind = V2_CONTRACTS.swapZap ? 'eth-swap' : 'eth-wsteth';
      if (amount <= 0n) throw new Error('That amount is too small to stake.');
    }
    else if (swapping()) kind = 'eth-swap';
    const sp = stablePay();
    // Keep the signing notice and wallet request on the same terms across the submit delay.
    const so = t === 'withdraw' ? stableOutPick() : null;
    const payExact = sp && S.stableIn ? stablePaid() : null;
    if (sp) kind = 'stable-swap';
    if (sp && S.stable?.thin != null) throw new Error(`The ${sp.symbol} pool is too thin for this amount. Use USDC or USDT for more. Nothing was sent.`);
    const onStage = (stage, info = {}) => {
      if (stage === 'landed' && session === reads) { balances(); return; }
      if (flowDone) return;
      if (stale()) {
        // Release the original prompt lock on acceptance, without touching the new session's notice or inputs.
        if (stage === 'accepted') free();
        return;
      }
      if (stage === 'warning') say(info.message, { bad: true });
      else if (stage === 'restarting') {
        say(restartText(info));
        if (info.before) stepTo('Proof', 'The leader is restarting. Waiting for it', 'Waiting for the leader\u2026');
      }
      else if (stage === 'retrying') say(t === 'deposit' ? 'Resending your deposit to the leader…' : 'Resending to the leader…');
      else if (stage === 'wallet') { say('Confirm the deposit in your wallet.'); adopt(info.id); stepTo('Wallet', 'Confirm in your wallet', 'Confirm in your wallet\u2026'); }
      else if (stage === 'sent') {
        if (!fl) { say('Sent. Waiting for Ethereum to run it, then for the leader.'); return; }
        // the wallet has sent it and the leader holds its proof: it is in the list and in the balance from here
        say('Deposit sent. Waiting for Ethereum to confirm it.');
        adopt(info.id);
        Object.assign(fl, { sent: Date.now(), txHash: info.txHash || null, step: 'Ethereum', button: 'Confirming on Ethereum\u2026' });
        $('sfc-amt').value = '';
        cheer();
        paint();
      }
      else if (stage === 'approve') {
        say(info.step === 'mining' ? 'Waiting for the approval to confirm. The deposit comes next.' : sp ? `Step 1 of 2: let Permit2 move your ${sp.symbol}, once, in your wallet.` : `Step 1 of 2: approve exactly ${formatValue(BigInt(info.amount))} DAI in your wallet.`);
        stepTo('Wallet', info.step === 'mining' ? 'Waiting for the approval to confirm' : 'Approve in your wallet, once', info.step === 'mining' ? 'Confirming the approval\u2026' : 'Approve in your wallet\u2026');
      }
      else if (stage === 'sign') {
        say(sp ? `Sign for ${payExact != null ? 'exactly' : 'up to'} ${payText(info.amount, sp)} ${sp.symbol} in your wallet.` : `Sign for exactly ${formatValue(BigInt(info.amount))} DAI in your wallet.`);
        stepTo('Wallet', 'Sign in your wallet', 'Sign in your wallet\u2026');
      }
      else if (stage === 'proof') {
        const permit = t === 'deposit' && id !== 1 && id !== 3 && !kind;
        say(info.fits === false ? 'Proving again…' : direct === true ? 'Proved. Confirm posting it to Ethereum.' : t !== 'deposit' ? 'Proved. Sending…' : id === 3 ? 'Proved. Checking your DAI…' : permit ? `Proved. Sign the ${assetOf(S.asset.key).symbol} permit in your wallet.` : 'Proved. Confirm in your wallet.');
        if (info.fits === false) stepTo('Proof', 'Proving again', 'Proving\u2026');
        else stepTo('Wallet', permit ? `Sign the ${assetOf(S.asset.key).symbol} permit in your wallet` : 'Proved. Getting the transaction ready', permit ? 'Sign in your wallet\u2026' : 'Check your wallet\u2026');
      }
      else if (stage === 'accepted') {
        say(t === 'deposit' ? 'Deposit sent. You can close this page.' : t === 'send' ? 'Sent. It shows as done here once its block lands.' : so ? 'Withdrawal sent. When its block lands, press Finish swap below to get your coin.' : 'Withdrawal sent. It shows as done here once its block lands.', { deposit: t === 'deposit' ? info.txHash : null });
        if (so && swapRoot === S.root) resetSwaps();
        // (a deposit's amount went, and its coins flew, when its transaction went out)
        if (!fl?.sent) { $('sfc-amt').value = ''; if (t === 'deposit') cheer(); }
        if (fl) { fl.mined = true; settleFlights(S.view?.rows || []); }
        free();
        balances();
      }
    };
    if (stale()) return;
    say('Proving on this device…');
    await new Promise((ok) => setTimeout(ok, 30));
    if (stale()) return;
    // A spend that landed after the wallet stopped waiting for it is still on record as pending, and would hold up this one.
    if (t !== 'deposit') await w.pending?.().catch(() => {});
    if (stale()) return;
    const current = () => swapRoot === S.root && !stale();
    const approve = async info => current() && (await confirmSpend(info)) === true && current();
    const options = { kind, onStage, confirm: approve, ...(direct === true ? { direct: true } : {}) };
    if (t === 'withdraw') options.ethereum = true;
    if (fl) options.confirm = (info) => { if (stale()) return false; if (/^\d+$/.test(String(info?.lands ?? ''))) { fl.units = BigInt(info.lands); paintActs(); } return approve(info); };
    if (sp) { options.payToken = sp.key; if (payExact != null) options.payExact = payExact; }
    if (so && !current()) return;
    const r = t === 'deposit' ? await w.deposit(id, amount, options) : so ? await w.exitToStable(amount, so.key, to, {
      ...options, current,
      confirmNewSwap: () => current() && askYes('An earlier withdrawal for this amount and address may still settle. Cancel to review it in the Starfish wallet. Starting a new swap can cost another publication fee. Start a new swap anyway?'),
      publishIntent(info) {
        if (!current()) throw new Error('Wallet changed before swap publication.');
        return publishIntent(info);
      },
      backupIntent(text) {
        if (!current()) throw new Error('Wallet changed before saving the backup.');
        saveSwapsFile(text);
      },
    }) : await w.send(id, amount, to, options);
    // A reopened account may already have read this attempt as sent. Only
    // correct the same wallet (cached by chain and root), never its new form.
    if (fl && r?.receipt?.status === 'reverted' &&
        (session === reads || (sender && sender === S.address && w === wallet()))) {
      if (!stale() && !flowDone && fl.sent && !$('sfc-amt').value) $('sfc-amt').value = fl.typed;
      S.flights = S.flights.filter(f => f !== fl);
      // Switching accounts during the wallet prompt skips the old session's
      // sent stage. The returned hash still identifies that exact attempt.
      const hash = fl.txHash ?? (session !== reads ? r.txHash : null);
      if (fl.id != null && hash && r.txHash === hash && String(r.receipt.id) === String(fl.id)) {
        reads.reverted.add(attempt(fl.id, hash));
        S.view = withoutReverts(S.view);
      }
      paint();
    }
    if (stale()) return;
    if (r?.direct) {
      if (mine !== flow) return;
      // proven and saved on this device, no leader asked: the same `force` call as "Send it yourself", after a confirm that states the cost
      await w.force(r.payload, { direct: true, confirmPost: async info => current() && (await askYes(directConfirmText(info))) === true && current() });
      if (stale()) return;
      say('Posted to Ethereum. A block must now take it. It shows as done here once its block lands.');
      $('sfc-amt').value = '';
      free(); balances();
      return;
    }
    if (t === 'deposit' && r?.receipt?.status === 'reverted') showRevert(r.txHash, !flowDone);
    else if (r?.receipt?.retryPaused) say('Automatic retries stopped. Review pending withdrawals in the wallet before sending again.', { bad: true, wallet: true });
    else if (r?.receipt?.status === 'refused' && (t !== 'deposit' || displayedDeposit)) say('The node refused this. Check it before trying again.', { bad: true, wallet: true });
    else if (r?.receipt?.status === 'landed') say('');
    balances();
  } catch (e) {
    // a deposit that did not get as far as Ethereum running it has no row: nothing moved (one that went out and was refused gives the typed amount back to the form)
    if (fl && !fl.mined) {
      S.flights = S.flights.filter((f) => f !== fl);
      if (fl.sent && !stale() && !$('sfc-amt').value) $('sfc-amt').value = fl.typed;
    }
    if (stale()) return;
    // Only a two-note refusal on the current spend offers another action.
    const offer = !e?.uncertain && (S.tab === 'send' || S.tab === 'withdraw') && errorOffersCombine(e, S.view?.noteCounts, S.asset.id);
    const limit = e?.limitNote ? e.limitNote + ' ' : '';
    say(offer ? limit + coverError(noteCount(S.asset.id)) : plain(e), { bad: true, wallet: Boolean(e?.uncertain), pair: !!e?.pair, combine: offer ? S.asset.id : null });
  } finally { free(); }
}

// Pays for the chosen coin with itself, or with ETH. ETH into wstETH can be typed from either side: what is paid (`yield`: that much ETH is staked on the way in), or what is had
// (`payEth`: that much wstETH is bought with ETH).
function payWith(eth, get = false) {
  const a = landing(), stake = eth && a.id === 4 && !get;
  Object.assign(S, { move: false, payStable: null, stable: null, swap: null, asset: stake ? assetOf('eth') : a, yield: stake, payEth: eth && a.id !== 1 && !stake });
  S.payPicked = S.asset.id;
  if (stake && !S.rate) rate().then(paint, () => {});
}

if (!V2_ALPHA && !new URL(location.href).searchParams.has('alpha')) {
  (globalThis.__tacitV2 ||= {}).routeFetch ||= apiFetch({ fetchImpl: no, ask: () => false });
  card.addEventListener('click', (e) => {
    if (e.target.closest('#sfc-retry') && reads.failed && !reads.busy) balances();
    const tab = e.target.closest('[data-tab]'), chip = e.target.closest('[data-asset]');
    const pay = e.target.closest('[data-pay]'), smode = e.target.closest('[data-smode]'), tip = e.target.closest('[data-tip]'), was = unit().key;
    // an amount typed in one coin is not carried over to another
    const settle = () => { if (unit().key !== was) $('sfc-amt').value = ''; if (!S.busy) say(''); paint(); };
    if (tip) { toldOf = toldOf === tip.dataset.tip ? '' : tip.dataset.tip; paintLine(); }
    const gone = e.target.closest('[data-dismiss]');
    if (e.target.closest('#sfc-who') && S.root) whenYes(askYes('Disconnect this wallet from Starfish on this device?', { ok: 'Disconnect', danger: true }), () => { if (S.root) { forget(); clearSession(); } });
    const pct = e.target.closest('[data-pct]');
    if (pct) usePct(Number(pct.dataset.pct));
    const comb = e.target.closest('[data-combine]');
    if (comb && !S.lock) combineNotes(Number(comb.dataset.combine));
    if (e.target.closest('[data-pair]') && !S.busy) { viaPair = true; go(); }
    if (e.target.closest('#sfc-name-go')) publishName();
    if (gone) {
      // The row goes at once; it comes back if the wallet refuses.
      const li = gone.closest('li');
      li?.setAttribute('data-gone', '');
      const back = () => { li?.removeAttribute('data-gone'); };
      const w = wallet();
      if (!w) back(); else w.dismiss(gone.dataset.dismiss).then(balances, back);
    }
    if ((S.lock && (tab || chip || pay || smode)) || (smode && S.busy)) return;
    if (pay) { payWith(pay.dataset.pay === 'eth'); settle(); }
    if (smode) { const paid = smode.dataset.smode === 'in'; if (stablePay()) { if (S.stableIn !== paid) S.stable = null; S.stableIn = paid; } else payWith(true, !paid); settle(); }
    if (e.target.closest('#sfc-mine') && S.address && !S.lock) { $('sfc-to').value = S.address; say(''); }
    if (e.target.closest('#sfc-direct') && S.root && !S.busy && !S.lock) go(true);
    if (e.target.closest('#sfc-box-self') && box()?.units && !S.busy) { S.self = true; go().finally(() => { S.self = false; }); }
    if (e.target.closest('#sfc-box-copy') && box()) navigator.clipboard?.writeText(box().address).then(() => { $('sfc-box-copy').textContent = 'Copied'; setTimeout(() => { $('sfc-box-copy').textContent = 'Copy'; }, 1500); });
    if (tab) {
      // (ETH on its way to being staked is held as wstETH on the other tabs)
      if (S.yield && tab.dataset.tab !== 'deposit') { S.asset = landing(); S.yield = false; }
      S.tab = tab.dataset.tab;
      if (S.tab !== 'deposit') S.payStable = null;
      if (S.tab !== 'withdraw') S.outStable = null;
      if (S.gift === 'make') S.gift = null;
      $('sfc-to').value = '';
      settle();
    }
    if (e.target.closest('#sfc-giftlink') && !S.lock) { S.gift = 'make'; say(''); paint(); }
    const outBtn = e.target.closest('[data-out]');
    if (outBtn && !S.lock) { S.outStable = outBtn.dataset.out || null; S.outQ = null; say(''); paint(); }
    const swapBtn = e.target.closest('[data-swap]');
    if (swapBtn && !S.lock) runSwap(swapBtn.dataset.swap, swapBtn.dataset.act);
    const againBtn = e.target.closest('[data-resend]'), takeBtn = e.target.closest('[data-reclaim]');
    if ((againBtn || takeBtn) && !S.lock && S.root && !(takeBtn && S.taking)) {
      const session = reads, w = wallet(), id = (againBtn || takeBtn).dataset[againBtn ? 'resend' : 'reclaim'];
      (againBtn ? w.resend(id).then((r) => session === reads && say(r?.status === 'restarting' ? 'The leader is still restarting. It will be resent automatically.' : 'Resent. Waiting for the next block.')) : take(w, id, session))
        .catch((err) => { if (session === reads) say(plain(err), { bad: true }); })
        .finally(() => { if (session === reads) balances(); });
    }
    const toolBtn = e.target.closest('[data-swap-tool]');
    if (toolBtn && !S.lock) swapTool(toolBtn.dataset.swapTool);
    // a coin of the tray, or a way of paying that has its own (a stablecoin into DAI, TAC from V1, a Tornado Cash note)
    if (chip && !(chip.closest('#sfc-coins') && chip.dataset.asset === landing().key && !S.move)) {
      const k = chip.dataset.asset, sc = STABLE_PAY.find((p) => p.key === k), move = k === 'eth-tornado' ? 'tornado' : k === 'tac-v1';
      Object.assign(S, { move, asset: assetOf(sc ? 'dai' : move === 'tornado' ? 'eth' : move ? 'tac' : k), payStable: sc ? sc.key : null, payEth: false, payPicked: 0, yield: false, swap: null, stable: null, outStable: null, outQ: null });
      $('sfc-amt').value = '';
      settle();
    }
  });
  // the tabs and the coins move with the arrow keys, as their roles say
  card.addEventListener('keydown', (e) => {
    const on = e.target.closest('.sfc-tabs > button, .sfc-coins > button'), step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!on || !step || e.ctrlKey || e.metaKey || e.altKey) return;
    const all = [...on.parentElement.children], to = all[(all.indexOf(on) + step + all.length) % all.length];
    e.preventDefault(); to.focus(); to.click();
  });
  let t = null;
  $('sfc-amt').addEventListener('input', (e) => {
    // Digits and one decimal point: a comma becomes the point, anything else is dropped as it is typed. A figure that arrives whole (a paste) is read
    // first (`pastedAmount`): "1,000" is a thousand, not one.
    const el = e.target, v = el.value, at = el.selectionStart ?? v.length;
    let dot = false;
    const clean = (s) => [...s.replace(/,/g, '.')].filter((c) => (c === '.' ? !dot && (dot = true) : /\d/.test(c))).join('');
    const whole = !e.inputType || /^insert(FromPaste|FromDrop|ReplacementText|FromYank)/.test(e.inputType) || (e.data?.length ?? 0) > 1;
    const read = whole ? pastedAmount(v) : v;
    const next = read == null ? v : clean(read);   // (unreadable: left as it is, and said to be)
    if (next !== v) { dot = false; const head = clean(v.slice(0, at)); el.value = next; const to = read === v ? head.length : next.length; el.setSelectionRange(to, to); }
    paint();
    clearTimeout(t);
    if (zapping() && !S.rate) t = setTimeout(() => rate().then(paint, () => {}), 300);
  });
  $('sfc-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (S.root && feeStop()) { paint(); return; }
    go();
  });
  $('sfc-name')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); publishName(); } });
  window.addEventListener('tacit:evm-accounts', (e) => {
    const shown = (e.detail?.accounts || []).map((x) => String(x).toLowerCase()), a = shown[0];
    if (S.address && shown.includes(S.address)) return;                   // the wallet still shows the site this account, whichever it has in front
    // the wallet locked itself: closed here, and what is kept stays sealed until it unlocks. Another account, or a disconnect, lets it go.
    if (a && !S.address) { resume().catch(() => {}); return; }
    if (a || !stillConnected()) forget();
    clearSession();
  });
  window.addEventListener('beforeunload', (e) => { if (S.lock) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (document.hidden || Date.now() - reads.finished < 15_000) return; fee(); balances(); });
  rowMenu($('sfc-pick')); rowMenu($('sfc-out-pick'));
  // a link from the Tacit V1 balance opens the move, with its amount
  const asked = new URL(location.href).searchParams;
  if (moveOpen() && asked.get('move') === 'tac') {
    S.move = true; S.asset = assetOf('tac');
    moveAmount = /^\d{1,12}(\.\d{1,8})?$/.test(asked.get('amt') || '') ? asked.get('amt') : '';
  }
  if (tornadoOpen() && asked.get('move') === 'tornado') { S.move = 'tornado'; S.asset = assetOf('eth'); }
  // a link that is about one asset (TAC's Shield) opens the card on it; a name that is none of the four leaves the first
  const want = V2_ASSETS.find((a) => a.key === String(asked.get('asset') || '').toLowerCase());
  if (want && !S.move) S.asset = want;
  // the landing's Shield hands over what was picked there: a stablecoin paid in (zapped into DAI) and an amount, to deposit
  const pay = STABLE_PAY.find((p) => p.key === String(asked.get('pay') || '').toLowerCase());
  if (pay && !S.move && zapOf(pay.key)) { S.payStable = pay.key; S.payEth = false; S.swap = null; S.stableIn = true; S.asset = assetOf('dai'); }
  const handed = !S.move && /^\d{1,12}(\.\d{1,8})?$/.test(asked.get('amt') || '') ? asked.get('amt') : '';
  if (handed) { S.tab = 'deposit'; $('sfc-amt').value = handed; }
  // and a link can open a tab (the landing's Send)
  if (!S.move && !handed && ['send', 'withdraw', 'receive'].includes(asked.get('tab'))) { S.tab = asked.get('tab'); S.payStable = null; }
  // a gift link: its secret is in the fragment, which a browser keeps to itself
  const opened = () => /^#gift=/.test(location.hash);
  if (opened()) S.gift = 'claim';
  window.addEventListener('hashchange', () => {
    if (!opened()) return;
    S.gift = 'claim';
    giftLoad?.then((m) => m.leaveGift($('sfc-gift')), () => {});   // a second link pasted into this tab opens afresh
    paint();
  });
  card.hidden = false;
  paint();
  readPoints();   // the boost and the points list need nothing from the wallet or the pools: read beside them, not after them
  if (S.move || S.gift) requestAnimationFrame(() => card.scrollIntoView({ block: 'start' }));   // a link that is about something here opens on it, not on the page above
  resume().catch(() => {});
  fee();
  rate().then(paintSoon, () => {});
  tacSwitch();
  setInterval(() => { if (document.hidden) return; fee(); balances(); swapsFetch(); if (S.tab === 'receive') readBox().catch(() => {}); }, 60_000);
  setInterval(() => { if (!document.hidden && waiting() && Date.now() - reads.finished > 14_000) balances(); }, 15_000);
} else {
  card.hidden = true;
  $('sfc-earn').hidden = true;
}

export { actsHtml, roundHasRoom, tvlUsd, usdText };
