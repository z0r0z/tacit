// The Starfish beta card at the top of /starfish/: deposit, send and withdraw with the wallet of /starfish/wallet/. Nothing of the wallet is
// loaded until the reader presses Connect. Chain reads and the node go through the private route, as on the wallet page.
import { walletRpcFetch, apiFetch, namesBox } from '/private-route.js?cb=ed1738d5';
import { VIRTUAL, sharePrice, depositsRead } from '/starfish/tracker-core.js?cb=aae28498';
import { readSfPoints, sfPointsRate, sfWalletPerDay } from '/trade/lp-campaign.js?cb=82465903';
import { moveOpen, tornadoOpen } from '/starfish/wallet/config.js?cb=32e13e24';
import { keep, forget, recall, saw, stillConnected } from '/starfish/wallet/remember.js?cb=e111c505';
import { V2_ALPHA, V2_ASSETS, V2_CONTRACTS, STABLE_PAY, stableZapOf, VALUE_DECIMALS, assetOf, classifyRecipient, directAvailable, directConfirmText, feeShare, feeShown, formatValue, parseUnits, readV2Fee, readV2State } from '/starfish/wallet/starfish-v2.js?cb=edd504be';
import { paintTacit2 } from '/starfish/wallet/tacit2-id.js?cb=b75e7d3b';
import { withCodeNote, CARD_CODE_NOTE } from '/starfish/wallet/code-note.js?cb=411af89f';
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

const S = { owed: [], held: [], owedWatch: [], boxQ: null, move: false, gift: null, tab: 'deposit', asset: V2_ASSETS[0], yield: false, payEth: false, swap: null, payStable: null, stableIn: true, stable: null, outStable: null, outQ: null, anyToken: null, anyQ: null, psTo: null, psQ: null, swaps: [], address: null, provider: null, root: null, busy: false, fee: null, feeAt: 0, balances: null, rate: null, pools: null, boxes: {}, view: null, pub: {}, lock: false, opening: false, flight: null, flights: [] };
const COMBINE_FIRST = 'Combine your notes first', COMBINE_LABEL = 'Combine notes';
const TOKEN_OF = 'bae667bc', BALANCE_OF = '70a08231';
// a name a withdrawal may be typed as: the wallet reads the Ethereum address it points to
const PAYS_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(wei|gwei|eth)$/i;
let lib = null;
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
// The Starfish wallet opens only with an Ethereum wallet here: an opening that evm-wallet.js deriveV2Root refuses (a wallet that signs differently each time, a
// smart-contract account) says what works on this page in place of the PQ ID it offers by default. A wallet this device keeps (remember.js) always opens; when
// the account could not open it again, the card says so and offers to move what it holds out while it is open.
const ONE_WAY = 'Starfish opens with an Ethereum wallet: use one that gives the same signature every time.';
const SIGN_V2 = 'Sign the Starfish wallet message in your wallet.';
const SIGN_V2_AGAIN = 'Sign the same message once more. The first time asks twice, so the same Starfish wallet opens every time. Step 2 of 2.';
const MOVE_OUT = 'Move it out now';
const LET_GO = 'once this device lets it go (a week without a visit, a disconnect or an account switch). Move what it holds out now, while it is open.';
const KEPT_REFUSED = {
  contract: `This device keeps this Starfish wallet open, but this account is a smart-contract wallet, so it could not open it again ${LET_GO}`,
  changed: `This device keeps this Starfish wallet open, but this account has given a different signature before, so it may not open it again ${LET_GO}`,
};
const KEPT_LEAVE = 'This account may not open this Starfish wallet again once it is disconnected here. Move what it holds out first.\n\nDisconnect anyway?';
const say = (text, { bad = false, wallet = false, combine = null, pair = false, out = false } = {}) => {
  const el = $('sfc-say');
  el.textContent = text || '';
  el.toggleAttribute('data-bad', bad);
  if (text && wallet) { const a = document.createElement('a'); a.href = '/starfish/wallet/'; a.textContent = 'Open wallet'; el.append(' ', a); }
  // a kept wallet this account could not open again: Withdraw, while it is open
  if (text && out) { const b = document.createElement('button'); b.type = 'button'; b.className = 'sfc-mini'; b.dataset.moveOut = ''; b.textContent = MOVE_OUT; el.append(' ', b); }
  // the one-click fix for "no two notes cover this": merge the notes first (the asset's id rides on the button)
  if (text && combine != null) { const b = document.createElement('button'); b.type = 'button'; b.className = 'sfc-mini'; b.dataset.combine = String(combine); b.textContent = COMBINE_FIRST; el.append(' ', b); }
  // the browser's wallet was asked straight away and did not connect: a phone's wallet app is one press away
  if (text && pair) { const b = document.createElement('button'); b.type = 'button'; b.className = 'sfc-mini'; b.dataset.pair = ''; b.textContent = 'Use WalletConnect instead'; el.append(' ', b); }
};

// The wallet and its host, made once, on the first Connect.
function load() {
  return (lib ||= Promise.all([
    import('/vendor/tacit-deps.min.js'), import('/evm-wallet.js?cb=ea13b67f'), import('/json-rpc.js?cb=56a2ec58'), import('/starfish/wallet/starfish-v2-wallet.js?cb=03de9bc9'), import('/starfish/wallet/wc.js?cb=f83a9d12'),
  ]).then(([d, ew, jr, wm, wc]) => {
    const routed = walletRpcFetch(1);
    const logsRoute = walletRpcFetch(1);   // the block records are read through the route too, on a route of their own: when a heavy log read fails it, only log reads rest, not the card's other reads
    const rpc = jr.jsonRpc(URLS, routed);
    const each = URLS.map((u, i) => jr.jsonRpc([u], walletRpcFetch(1, { voice: i + 1 })));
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
      readEach: jr.readEach(each, { alone: namesBox }),   // (the price of any token is twenty reads: one request to a node, not twenty)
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
      // a receipt read from every endpoint: "reverted" only when two say so and none says it was mined (one endpoint's wrong answer would drop a real deposit's record)
      txStatus: hash => wm.receiptStatus(each, hash),
      sendTx: async ({ to, data, value = 0n }) => (await onEthereum(provider())).request({ method: 'eth_sendTransaction', params: [{ from: S.address, to, data, value: '0x' + BigInt(value).toString(16) }] }),
      // the wallet takes the permit's signature as its 65 bytes; evm-wallet answers it split
      signErc2612: async (p) => { const { v, r, s } = await evm.signErc2612({ ...p, provider: await onEthereum(provider()) }); return r + s.slice(2) + v.toString(16).padStart(2, '0'); },
      signTypedData: async (typed, who) => (await onEthereum(provider())).request({ method: 'eth_signTypedData_v4', params: [who || S.address, JSON.stringify(typed)] }),
    });
    return { evm, read, rpc, factory: wm.default, outQuote: wm.stableOutQuote, outCheck: wm.stableOutCheck, swapCheck: wm.swapOutCheck, anyCheck: wm.anyOutCheck, usdsRoom: wm.usdsRoom, stableRoom: wm.stableRoom };
  }).catch((e) => { lib = null; throw e; }));
}
// With more than one wallet installed the reader chooses, on the sheet the rest of the site uses.
const pick = (list) => import('/trade/sign-in.js?cb=569081b4').then((m) => m.pickWalletSheet(list));
const wallet = () => (S.root ? globalThis.__tacitV2Wallet.forRoot(S.root) : null);

// The wallet's wasm is 2 MB: fetched while the wallet asks for its signature (or while a kept wallet reopens), not after.
let warmed = false;
function warmWasm() {
  if (warmed) return;
  warmed = true;
  fetch('/starfish/wallet/tacit_wallet_v2_bg.wasm', { credentials: 'same-origin' }).catch(() => { warmed = false; });
}
// The wallet's own code (about 250 kB) is fetched, not run, at the first sign that the card is about to be used, so that a press of Connect finds it here.
const WALLET_CODE = ['/vendor/tacit-deps.min.js', '/evm-wallet.js?cb=ea13b67f', '/starfish/wallet/starfish-v2-wallet.js?cb=03de9bc9', '/starfish/wallet/wc.js?cb=f83a9d12'];
let fetched = false;
function warmCode() {
  if (fetched || lib) return;
  fetched = true;
  for (const href of WALLET_CODE) document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href }));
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
  say(SIGN_V2);
  const who = S.address, mine = flow;
  const root = await evm.deriveV2Root({ pick, expect: S.address, offer: ONE_WAY, onStep: (x, i) => { if (x === 'confirm') say(SIGN_V2_AGAIN); else if (x === 'sign-v2' && i?.of === 2) say(`${SIGN_V2} Step 1 of 2.`); } });
  if (S.address !== who || mine !== flow) return;      // the account left or changed while its wallet was asked
  S.provider = evm.provider();
  S.root = root;
  keep(S.address, root);
  say('');
  paint();
  balances();
}
// What the card holds about a kept wallet the account could not open again: its kind, for the root it was weighed for.
const keptRefused = () => (S.kept && S.kept.root === S.root ? S.kept.kind : null);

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
  S.last = got.seen?.balances || null;   // shown, muted, until this visit's own scan has the figures
  paint();
  balances();
  // weighed after it is open, never before: whatever this says, the kept wallet stays open here
  const weighed = await evm.keptV2Root?.({ address: got.address, root: got.root, provider: S.provider }).catch(() => null);
  if (weighed && !weighed.ok && S.root === got.root && KEPT_REFUSED[weighed.kind]) {
    S.kept = { root: got.root, kind: weighed.kind };
    if (!S.busy) say(KEPT_REFUSED[weighed.kind], { bad: true, out: true });
  }
}

// Asked at a press that ends in coins: the chime's sound opens while the proof and the wallet take their time, so the chime rings with the coins and the page never stands
// still for it (reward-pop.js says why a first sound does that).
function warmCheer() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  import('/reward-pop.js?cb=6b58b3f5').then(({ warmChime }) => warmChime(), () => {});
}
// The front page's TAC coins (reward-pop.js), without its points figure.
function cheer(anchor = $('sfc-go')) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  import('/reward-pop.js?cb=6b58b3f5').then(({ rewardPop, chime }) => {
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

let reading = false, again = false, readAt = 0;
let readFails = 0;
const clearReadNote = () => { readFails = 0; $('sfc-card-note-read')?.remove(); };      // the note is about the wallet that failed to read: it goes when that wallet does
const READ_TROUBLE = 'Having trouble reading your balance right now. Your funds are safe, and this keeps retrying.';
let seenText = '';
function keepSeen(held) {
  const at = S.address, balances = Object.fromEntries(Object.entries(held || {}).map(([id, n]) => [id, String(n)])), text = `${at}|${JSON.stringify(balances)}`;
  if (!at || text === seenText) return;
  seenText = text;
  saw(at, { balances });
}
// The figure of the last visit for a coin, while this visit's is still being read: for showing only (`available` never takes it).
const lastHeld = (id) => (S.balances || !S.last || !/^\d+$/.test(S.last[id] ?? '') ? null : BigInt(S.last[id]));
async function balances() {
  const w = wallet();
  if (!w) return;
  if (reading) { again = true; return; }   // something changed while a read was out: read once more after it
  reading = true;
  try {
    const v = await w.view();
    if (w === wallet()) { S.view = v; S.balances = v.balances; S.last = null; keepSeen(v.balances); settleFlights(v.rows || []); psWake().then(psKick, () => {}); }
    if (readFails >= 3 && $('sfc-card-note-read')) $('sfc-card-note-read').remove();
    readFails = 0;
  } catch {
    // the next tick reads again; after a few misses in a row the card says so
    if (++readFails === 3 && !$('sfc-card-note-read')) {
      const p = document.createElement('p');
      p.id = 'sfc-card-note-read'; p.setAttribute('role', 'status');
      p.style.cssText = 'margin:10px 0 0;font-size:12px;text-align:center;color:var(--mute)';
      p.textContent = READ_TROUBLE;
      $('sfc-bal').after(p);
    }
  }
  finally {
    reading = false; readAt = Date.now(); paint();
    if (again) { again = false; balances(); }
  }
}
const waiting = () => !!S.view?.rows.some((r) => r.state === 'sent' || r.state === 'waiting' || r.state === 'unanswered');

// What is on its way, and what became of it. A row is solid ("Landed") only once the wallet has scanned and verified its block.
const KINDS = { deposit: 'Deposit', send: 'Private send', withdraw: 'Withdrawal', combine: 'Combined notes', swap: 'Swap' };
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
  // a private swap's one bar, over its legs (`psProgress`)
  for (const el of document.querySelectorAll('#sfc-acts [data-leg]')) {
    const { p, late, left } = psProgress(el.dataset.leg, Number(el.dataset.at)), held = el.hasAttribute('data-held');
    el.querySelector('i').style.transform = `scaleX(${p.toFixed(4)})`;
    el.querySelector('span').textContent = late && !held ? 'Taking longer than usual. Still safe' : el.dataset.say;
    el.querySelector('em').textContent = held ? '' : left;
  }
}
setInterval(() => { if (!document.hidden) tickBars(); }, 1000);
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
const KEPT_ROWS = ['open', 'sent', 'waiting', 'restarting', 'resending', 'stalled', 'held', 'reclaimable', 'unanswered'];
const CALM = {
  // (a send whose answer never came: the wallet asks the leader whether it has it, and its row says so once it knows)
  // (or a post of its own to Ethereum the wallet app never answered for: it is looked for in the contract's queue)
  unanswered: (r) => r.post ? 'Your wallet did not say whether it posted this to Ethereum. If it did, it shows here once Ethereum has it. Check your wallet\u2019s activity before you send it again.' : 'The leader has not answered, so this may already be on its way. It is saved here, and this page keeps asking: it can go out only once.',
  unsent: (r) => r.post ? 'Ethereum has no post of this, and nothing has left your balance. If your wallet app still shows it as pending, cancel it there before you send it again.' : 'This did not go out: the leader does not have it. Nothing has left your balance.' + resendBtn(r),
  restarting: (r) => rowId(r).startsWith('local:') ? 'No receipt yet. Your spend is saved here. You can retry when the leader is available.' + resendBtn(r) : (r.kind === 'deposit' ? 'The leader is restarting. Your deposit is safe on Ethereum and will be resent automatically.' : 'The leader is restarting. This is saved here and will be sent again by itself.'),
  resending: (r) => (r.kind === 'deposit' ? 'Resending your deposit to the leader…' : 'Sending it to the leader again…'),
  stalled: (r) => 'Your deposit is safe on Ethereum. Keep this page open and it will be resent.' + resendBtn(r),
  held: (r) => 'Your deposit is safe on Ethereum and waiting for a block.' + (r.reclaimAt ? ` If it isn't picked up, you can take it back from ${utcDate(r.reclaimAt)}.` : '') + (r.resendable ? resendBtn(r) : ''),
  reclaimable: (r) => 'Your deposit is safe on Ethereum. No block has taken it in yet.' + (r.resendable ? resendBtn(r) : '') + ` <button type="button" class="sfc-mini" data-reclaim="${rowId(r)}"${S.taking === rowId(r) ? ' disabled' : ''}>Take it back</button>`,
  notmade: () => 'The deposit transaction didn\'t go through, so nothing was taken.',
  returned: () => 'No block took this deposit in, so it was sent back to its refund address.',
};
const calmLine = (r) => (CALM[r.state] ? `<p data-calm>${CALM[r.state](r)}</p>` : '');
// One take-back at a time: it is over only once Ethereum has it, up to three minutes later, and a second press would send a second transaction.
async function take(w, id) {
  S.taking = id; paintActs(); say('Taking your deposit back…');
  try { say((await w.reclaim(id))?.outcome === 'mined' ? 'Taken back. Your deposit is at its refund address.' : 'Sent. Your deposit goes back to its refund address once Ethereum confirms.'); }
  finally { S.taking = null; paintActs(); }
}
// A deposit from the press on (S.flight, set in `go`): one row that says where it is by what the wallet reports, never by the clock. Until its Ethereum transaction
// is out it is a moving bar and the step in hand; from then on it is the bar every waiting row has, and its amount counts into the balance as landing. The wallet's
// own row takes its place in the same element (it has the same key, the node's id), so the bar goes on from where it is.
const ACT_STEPS = ['Proof', 'Wallet', 'Ethereum', 'Block'];
const stepAt = (r) => (r.state === 'flight' ? Math.max(0, ACT_STEPS.indexOf(r.step)) : r.state === 'sent' || r.state === 'open' ? 2 : 3);
const flightRow = (f) => ({ id: f.id ?? f.key, key: f.key, kind: 'deposit', asset: f.asset, units: f.units, state: !f.sent ? 'flight' : f.mined ? 'waiting' : 'sent', at: f.sent, txHash: f.txHash, step: f.step, label: f.label });
// Deposits of one coin that stand at the same point (several boxes moved in one go) are one row, in the place and the element of the first: `all` holds them.
function together(rows) {
  const out = [], at = new Map();
  for (const r of rows) {
    const k = r.kind === 'deposit' && (r.state === 'waiting' || r.state === 'landed') && r.units != null ? `${r.asset}:${r.state}` : null, first = k && at.get(k);
    if (!first) { if (k) at.set(k, out.length + 1); out.push(r); continue; }
    const g = out[first - 1], all = [...(g.all || [g]), r];
    out[first - 1] = { ...g, all, units: String(all.reduce((t, x) => t + BigInt(x.units), 0n)) };
  }
  return out;
}
function shownRows() {
  if (!S.root) return [];
  // a private swap is one row (`psParts`): the wallet's own rows for its legs (the spend that takes the coin out, the deposit that brings the other in) are not shown beside it
  const swaps = psRows(), held = psOn()?.covered() || null, fresh = swaps.some((x) => !x.exitId && x.phase === 'leaving');
  return [...together((S.view?.rows || []).filter((r) => !(held?.has(String(r.id)) || (fresh && r.kind === 'swap')))), ...(S.flights || []).filter((f) => !f.seen).map(flightRow),
    ...swaps.map((x) => ({ id: `ps:${x.escrow}`, key: `ps:${x.escrow}`, kind: 'ps', state: x.phase === 'done' || x.phase === 'back' ? 'landed' : 'swap', ps: x }))];
}
// The wallet has read these rows: a deposit under way that is among them is the wallet's row from now on.
function settleFlights(rows) {
  for (const f of S.flights) if (f.id != null && rows.some((r) => String(r.id) === String(f.id))) f.seen = true;
  S.flights = S.flights.filter((f) => !(f.seen && f.mined));
}
// What one row shows, in the parts `drawAct` keeps apart: the head, a deposit's steps, the bar, and the words under it.
function actParts(r) {
  if (r.kind === 'ps') return psParts(r.ps);
  const a = V2_ASSETS.find((x) => x.id === Number(r.asset));
  if (!a) return null;
  const amount = r.units == null ? '' : `${r.kind === 'deposit' ? '+' : r.kind === 'combine' ? '' : '\u2212'}${fmt(BigInt(r.units))} ${a.symbol}`;
  const x = KEPT_ROWS.includes(r.state) || r.state === 'flight' ? '' : `<button type="button" data-dismiss="${(r.all || [r]).map(rowId).join(' ')}" aria-label="Dismiss">\u00d7</button>`;
  const prog = ENDED[r.state] || r.state === 'notmade' || r.state === 'returned' || r.state === 'unsent' ? null : r.state === 'unanswered' ? { busy: r.post ? 'Looking for it on Ethereum' : 'Waiting for the leader\u2019s answer' } : r.state === 'landed' ? { done: true } : r.state === 'flight' ? { busy: r.label || '' } : { t0: Math.min(...(r.all || [r]).map(since)), sent: r.state === 'sent' };
  const at = stepAt(r);
  const steps = r.kind === 'deposit' && prog && !prog.done ? ACT_STEPS.map((name, i) => `<li${i < at ? ' data-done' : i === at ? ' aria-current="step"' : ''}>${name}</li>`).join('') : '';
  // Box deposits can name the box itself as the refund address.
  const change = r.kind === 'deposit' && r.state === 'landed'
    ? '<p>Anything unused goes back to the refund address, or is kept there as a credit.</p>' : '';
  const link = (h, t) => `<a href="https://etherscan.io/tx/${h}" target="_blank" rel="noopener noreferrer">${t}</a>`, txs = (r.all || [r]).map((x) => x.txHash).filter((h) => /^0x[0-9a-f]{64}$/i.test(h || ''));
  const tx = !txs.length ? '' : r.all ? `<p>Transactions: ${txs.map((h, i) => link(h, i + 1)).join(' \u00b7 ')}</p>` : `<p>${link(txs[0], 'View transaction')}</p>`;
  const ended = typeof ENDED[r.state] === 'function' ? ENDED[r.state](r) : ENDED[r.state];
  return { head: `<span>${r.all ? `${r.all.length} deposits` : KINDS[r.kind] || 'Spend'}</span><b>${amount}</b>${x}`, steps, prog, more: (ended ? `<p data-bad>${ended}</p>` : calmLine(r)) + change + tx };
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
    const { done = false, busy = null, t0 = null, sent = false, text = '', leg = null } = p.prog;
    prog.toggleAttribute('data-done', done); prog.toggleAttribute('data-busy', busy != null); prog.toggleAttribute('data-sent', sent);
    if (t0 != null) prog.dataset.t0 = String(t0); else prog.removeAttribute('data-t0');
    // (a swap's bar: the leg it is on, since when, and what to say of it)
    if (leg) { prog.dataset.leg = leg.name; prog.dataset.at = String(leg.at); prog.dataset.say = leg.say; prog.toggleAttribute('data-held', !!leg.held); }
    else { prog.removeAttribute('data-leg'); prog.removeAttribute('data-at'); prog.removeAttribute('data-say'); prog.removeAttribute('data-held'); }
    // (a bar that is done or still busy is drawn by its style alone: the width a tick left on it goes)
    if (t0 == null && !leg) { prog.querySelector('i').style.transform = ''; prog.querySelector('span').textContent = done ? text || 'Done' : busy; prog.querySelector('em').textContent = ''; }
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
  const bar = (g) => (g.leg ? `<div class="sfc-prog" data-leg="${g.leg.name}" data-at="${g.leg.at}" data-say="${esc(g.leg.say)}"${g.leg.held ? ' data-held' : ''}>${BAR}</div>` : g.done ? `<div class="sfc-prog" data-done>${BAR.replace('<span>', `<span>${g.text || 'Done'}`)}</div>` : g.busy != null ? `<div class="sfc-prog" data-busy>${BAR.replace('<span>', `<span>${g.busy}`)}</div>` : `<div class="sfc-prog" data-t0="${g.t0}"${g.sent ? ' data-sent' : ''}>${BAR}</div>`);
  return rows.map((r) => {
    const p = actParts(r);
    return p ? `<li data-state="${r.state}"><div>${p.head}</div>${p.steps ? `<ol>${p.steps}</ol>` : ''}${p.prog ? bar(p.prog) : ''}<div class="sfc-more">${p.more}</div></li>` : '';
  }).join('');
}
function balanceRow(a) {
  const t = S.view?.totals?.[a.id], e = S.view?.earned?.[a.id], small = [], coming = landingOf(a.id);
  const nl = notesSplit(S.view?.noteSplit?.[a.id]);
  if (nl.count) small.push(`<small>${nl.count.replace(' note', ' private note')}</small>`);
  // what is on its way in is in the figure from the moment it is sent, and named beside it until its block is scanned: the figure does not jump when it lands
  if (coming > 0n) small.push(`<small data-arriving>${fmt(coming)} arriving</small>`);
  if (t?.leaving > 0n) small.push(`<small>\u2212${fmt(t.leaving)} leaving</small>`);
  // a swap on its way to this coin: what it is expected to bring, until the deposit that brings it in is out (it then counts as arriving)
  const swap = psComing(a.id);
  if (swap > 0n) small.push(`<small data-arriving>\u2248 ${about(swap)} from a swap</small>`);
  if (e) { const n = formatValue(BigInt(e), 8); small.push(`<small data-earned>+${n} earned</small>`); }
  const have = S.balances?.[a.id] != null ? BigInt(S.balances[a.id]) : S.balances ? 0n : null;
  const last = have == null ? lastHeld(a.id) : null;
  if (last != null) small.push('<small>last seen, updating</small>');
  return `<li data-bal="${a.id}"><svg aria-hidden="true"><use href="#tk-${a.key}"/></svg><span><span>${have != null ? `<b>${have + coming > 0n ? fmt(have + coming) : '0'}</b>` : last != null ? `<b data-last>${last > 0n ? fmt(last) : '0'}</b>` : '<b class="sfc-load" role="img" aria-label="Loading"></b>'} <i>${a.symbol}</i></span>${small.map((x) => ` ${x}`).join('')}</span></li>`;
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
  const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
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
// A deposit address is made from the key and a number, and the number is kept in this browser. A browser that has lost it (cleared storage, another
// device) hands out the account's first address again. This looks at the account's first addresses for the coin and shows the one that holds coins:
// its number is kept again, so Complete works on it.
const BOX_LOOK = 16;
async function findBox() {
  const w = S.root ? wallet() : null, id = S.asset.id, sym = S.asset.symbol, shown = box();
  if (!w?.boxAt || !w.boxHeld || !shown || S.busy) return;
  S.busy = true; say(`Looking at this account\u2019s first ${BOX_LOOK} ${sym} deposit addresses\u2026`); paint();
  try {
    const short = await w.shortAddress();
    let found = null;
    for (let i = 0; i < BOX_LOOK && !found; i++) {
      const address = String(await w.boxAt(i, id)), have = BigInt((await w.boxHeld(id, address)).have);
      if (w !== wallet()) return;   // another account was opened meanwhile
      if (have > 0n) found = { address, index: i, units: have / 10n ** 10n };
    }
    if (!found) { say(`None of this account\u2019s first ${BOX_LOOK} ${sym} deposit addresses holds ${sym} now.`); return; }
    localStorage.setItem(`tacit-v2-box:${short}:${id}`, JSON.stringify({ v: 1, asset: id, index: found.index, address: found.address }));
    S.boxes[id] = found;
    say('Coins were found at an earlier deposit address of this account. It is the one shown now.');
  } catch (e) { say(plain(e), { bad: true }); }
  finally { if (w === wallet()) S.busy = false; paint(); }
}
// Puts this wallet's Starfish address on a .wei or .gwei name its Ethereum account owns, so people can pay the name privately.
// Each kind of name has its own contract (WNS, and GNS, a fork of it with the same calls).
const NAME_AT = { wei: '0x0000000000696760E15f265e828DB644A0c242EB', gwei: '0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6' };
async function publishName() {
  if (S.busy || !S.root) return;
  const name = $('sfc-name').value.trim().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.g?wei$/.test(name)) { say('Enter a name like alice.wei or alice.gwei.', { bad: true }); return; }
  const root = S.root;
  S.busy = true; say(''); paint();
  try {
    const [{ postV2Address }, d] = await Promise.all([import('/starfish/wallet/starfish-v2.js?cb=edd504be'), import('/vendor/tacit-deps.min.js')]);
    const w = wallet(), short = await w.shortAddress();
    await postV2Address(await w.address());
    const enc = new TextEncoder(), hx = (b) => d.bytesToHex(b);
    let node = new Uint8Array(32);
    for (const label of name.split('.').reverse()) node = d.keccak_256(new Uint8Array([...node, ...d.keccak_256(enc.encode(label))]));
    const str = (t) => word(enc.encode(t).length) + hx(enc.encode(t)).padEnd(Math.ceil(enc.encode(t).length / 32) * 64, '0');
    const key = str('tacit2');
    const data = '0x' + hx(d.keccak_256(enc.encode('setText(uint256,string,string)'))).slice(0, 8) + hx(node) + word(96) + word(96 + key.length / 2) + key + str(short);
    const p = S.provider;
    if (BigInt(await p.request({ method: 'eth_chainId' })) !== 1n) await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
    say('Confirm in your wallet.');
    await p.request({ method: 'eth_sendTransaction', params: [{ from: S.address, to: NAME_AT[name.endsWith('.gwei') ? 'gwei' : 'wei'], data }] });
    say(`Sent. Once it confirms, people can pay ${name} privately.`);
  } catch (e) {
    say(e?.code === 4001 ? 'Cancelled. Nothing was sent.' : e?.message || String(e), { bad: true });
  } finally { if (S.root === root) S.busy = false; paint(); }
}

const QUOTE_PATH = { 1: '/starfish-move/quote-eth', 2: '/starfish-move/quote', 3: '/starfish-move/quote-dai', 4: '/starfish-move/quote-wsteth' };
// What the relay takes for completing the box, in the coin's value units: asked once something is in it, so the rows say it before the press. null while it is not known.
const boxTip = () => (S.boxQ?.id === S.asset.id ? S.boxQ.tip : null);
function priceBox() {
  const id = S.asset.id;
  if (S.tab !== 'receive' || !S.root || !box()?.units || (S.boxQ?.id === id && Date.now() - S.boxQ.at < 60_000)) return;
  const q = S.boxQ = { id, at: Date.now(), tip: boxTip() };
  import('/starfish/wallet/move.js?cb=c88994bc').then((m) => m.relayQuote(QUOTE_PATH[id] || QUOTE_PATH[1])).then((r) => { q.tip = (r.tip + PS_UNIT - 1n) / PS_UNIT; if (S.boxQ === q) paint(); }, () => { /* not said, and asked about at the press */ });
}
async function goReceive() {
  const b = box(), id = S.asset.id;
  if (!b) return showBox();
  if (!b.units) {
    await readBox();
    if (!b.units) say('Nothing has arrived yet.');
    return;
  }
  if (b.index == null) { say('Finish this one in the wallet.', { wallet: true }); return; }
  say('Proving on this device…');
  warmCheer();
  await new Promise((ok) => setTimeout(ok, 30));
  const mine = flow;
  const onStage = (stage, info = {}) => {
    if (mine !== flow) return;
    if (stage === 'warning') say(info.message, { bad: true });
    else if (stage === 'proof') say(info.fits === false ? 'Proving again…' : info.relay ? 'Proved. Sending it through the relay…' : 'Proved. Confirm in your wallet.');
    else if (stage === 'accepted') { say('Sent.'); cheer(); S.busy = false; paint(); balances(); }
  };
  const self = S.self === true;
  // Every asset goes the private way: the relay sends it and the box is the refund address, so this wallet is not named. The wallet sends it only if the relay is down or the owner presses "Complete with my wallet", and asks first.
  const r = await (async () => {
    const [{ relayQuote, relaySubmit }, { completeEthBox }] = await Promise.all([import('/starfish/wallet/move.js?cb=c88994bc'), import('/starfish/wallet/box-complete.js?cb=58f2353e')]);
    const room = id === 1 ? await import('/starfish/wallet/tornado.js?cb=90cc7e8b').then((t) => t.ethRoom()).catch(() => null) : null;
    return completeEthBox({
      room, w: wallet(), index: b.index, address: b.address, held: b.units * 10n ** 10n, asset: id, sym: S.asset.symbol, self, onStage, spend: confirmSpend,
      confirm: (text) => askYes(text), say,
      quote: () => relayQuote(QUOTE_PATH[id] || QUOTE_PATH[1]), submit: (data, o) => relaySubmit(data, o),
    });
  })();
  if (mine !== flow) return;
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
    const text = S.root ? (have != null ? brief(have + landingOf(a.id)) : lastHeld(a.id) != null ? brief(lastHeld(a.id)) : '\u2026') : gainOf(a)?.gain || '';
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
  const lead = (m, plain) => `<b>Early depositor boost${b?.round && !plain ? ` \u00b7 round ${Number(b.round.number) || ''}` : ''}</b><span class="bx"><strong>${x2(m)}</strong><span>points now</span></span>`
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
    const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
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
function usePct(pct, again = false) {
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
  // the wallet's balance can have moved since it was read: it is read again, and the figure follows unless it has been changed since
  if (S.tab === 'deposit' && !again) {
    const put = $('sfc-amt').value;
    pubAt = 0;
    readPub().then(() => { if (S.tab === 'deposit' && $('sfc-amt').value === put) usePct(pct, true); }, () => {});
  }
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
  const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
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
// Withdraw as any other token (ETH, TAC, DAI or wstETH out): the relay runs the swap along whichever aggregator quotes best when the block has landed, through the
// helper contract, held to a floor the wallet sets from Uniswap's quoter. Offered only where the helper is deployed (V2_CONTRACTS.liveRoute).
const ANY_OUT = Object.freeze({
  usdc: Object.freeze({ key: 'usdc', symbol: 'USDC', decimals: 6, token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' }),
  usdt: Object.freeze({ key: 'usdt', symbol: 'USDT', decimals: 6, token: '0xdAC17F958D2ee523a2206206994597C13D831ec7' }),
  wbtc: Object.freeze({ key: 'wbtc', symbol: 'WBTC', decimals: 8, token: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599' }),
});
const anyOffered = () => !!V2_CONTRACTS.liveRoute && !!V2_CONTRACTS.calls;
// (DAI's own stablecoins keep their direct route)
const anyKeys = (id) => (!anyOffered() ? [] : id === 3 ? ['wbtc', 'other'] : id === 1 || id === 2 || id === 4 ? ['usdc', 'usdt', 'wbtc', 'other'] : []);
/// The token picked to receive, or null. `token` is missing while "Another token" has no address that reads as one.
const anyPick = () => (S.tab !== 'withdraw' || !anyKeys(S.asset.id).includes(S.outStable) ? null
  : S.outStable === 'other' ? S.anyToken || { key: 'other', symbol: 'token', decimals: 18 } : ANY_OUT[S.outStable]);
const anyKey = () => { const p = anyPick(); return p?.token ? `${S.asset.id}:${p.token}:${typed()}` : ''; };
let anyTimer = null, anySeq = 0;
// symbol() and decimals() of a pasted address; a name a token gives itself proves nothing, so the address is what the confirmation shows
async function anyRead(address) {
  const seq = ++anySeq, say = $('sfc-any-say');
  S.anyToken = null; S.anyQ = null;
  if (!address) { say.textContent = ''; paint(); return; }
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) { say.textContent = 'That is not a token address.'; paint(); return; }
  say.textContent = 'Reading the token\u2026'; paint();
  try {
    const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
    const call = (data) => jsonRpc(URLS, walletRpcFetch(1))('eth_call', [{ to: address, data }, 'latest']);
    const [sym, dec] = await Promise.all([call('0x95d89b41'), call('0x313ce567')]);
    const hex = sym.slice(2), long = hex.length >= 192 ? hex.slice(128, 128 + 2 * Number(BigInt(`0x${hex.slice(64, 128)}`))) : hex;
    const symbol = (long.match(/../g) || []).map((b) => String.fromCharCode(parseInt(b, 16))).join('').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 12);
    const decimals = Number(BigInt(dec));
    if (!symbol || decimals > 36) throw new Error('not a token');
    if (seq !== anySeq) return;
    S.anyToken = Object.freeze({ key: 'other', token: address, symbol, decimals });
    say.textContent = `It calls itself ${symbol}. Check the address is the one you mean.`;
  } catch { if (seq !== anySeq) return; say.textContent = 'No token was read at that address.'; }
  paint();
}
// What was typed in the token field: an address is read from the token itself; anything else is looked for in the swap page's token list.
async function anyType(text) {
  const box = $('sfc-any-hits'), say = $('sfc-any-say');
  if (/^0x/i.test(text)) { box.hidden = true; return anyRead(text); }
  const seq = ++anySeq;
  S.anyToken = null; S.anyQ = null; say.textContent = ''; paint();
  try {
    const m = await import('/starfish/token-pick.js?cb=aa441e21');
    const hits = m.search(await m.tokens(), text, [...(S.asset.id === 3 ? ['0x6b175474e89094c44da98b954eedeac495271d0f'] : []), ...(S.asset.id === 4 ? ['0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0'] : [])]);
    if (seq !== anySeq) return;
    box.innerHTML = m.rowsHtml(hits);
    box.hidden = !hits.length;
    if (!hits.length) say.textContent = 'No listed token by that name. Paste its address instead.';
  } catch { if (seq === anySeq) say.textContent = 'The token list could not be loaded. Paste the address instead.'; }
}
function anyChoose(address) {
  $('sfc-any-in').value = address;
  $('sfc-any-hits').hidden = true;
  anyRead(address);
}
// The relay's terms for a swap of coin `id`, kept half a minute for the figures shown while an amount is typed. The press reads them again.
const anyKept = new Map();
function anyTerms(lib, id) {
  const had = anyKept.get(id);
  if (had && Date.now() - had.at < 30_000) return had.terms;
  const terms = lib.swapQuoteAny(id);
  anyKept.set(id, { at: Date.now(), terms });
  terms.catch(() => anyKept.delete(id));
  return terms;
}
function priceAny() {
  clearTimeout(anyTimer);
  const p = anyPick(), n = typed(), key = anyKey(), id = S.asset.id;
  if (!key || !n || (S.anyQ?.key === key && Date.now() - S.anyQ.at < 30_000)) return;
  anyTimer = setTimeout(async () => {
    const q = { key, at: Date.now() };
    try {
      const [{ anyCheck }, lib] = await Promise.all([load(), psLib()]);
      const terms = await anyTerms(lib, id);
      const spend = (n - n / 1000n) * 10n ** 10n - terms.bounty;
      if (spend <= 0n) q.small = terms.bounty;
      else Object.assign(q, await anyCheck(id, p.token, spend), { bounty: terms.bounty });
    } catch (e) { q.why = plain(e); }
    if (key !== anyKey()) return;
    S.anyQ = q;
    paint();
  }, 400);
}
// The Withdraw button waits for the figures a swap out is held to: what it pays, and what the relay takes to run it.
const anyStop = () => (S.root && typed() && anyPick()?.token && S.anyQ?.key !== anyKey() ? 'Getting the price\u2026' : null);
const tokenAmount = (raw, decimals) => (Number(raw) / 10 ** decimals).toLocaleString('en-US', { maximumSignificantDigits: 6 });
function anyLine(n, v, a) {
  const p = anyPick(), q = S.anyQ?.key === anyKey() ? S.anyQ : null, fee = ['Fee', `${feeText(v)} ${a.symbol} + 0.1%`];
  if (!p.token) return 'Paste the address of the token to receive.';
  if (!q) return [['You get', 'Getting the swap price\u2026'], fee, lands()];
  if (q.why) return q.why;
  if (q.small != null) return `Too little to swap: running it costs ${feeText(q.small / 10n ** 10n)} ${a.symbol} right now.`;
  if (!q.quoted) return `There is no price for ${p.symbol} to hold a swap to.`;
  if (q.thin) return `The ${p.symbol} pools are too thin for that much right now. Try less.`;
  return [['You get', `\u2248 ${tokenAmount(q.quoted, p.decimals)} ${p.symbol} or more`, 'It is paid to the address above. The relay takes the best route it finds when the swap runs.'],
    ['At least', `${tokenAmount(q.floor, p.decimals)} ${p.symbol}`, 'The swap cannot pay less. If the price stays under this for 2 hours, your coin goes to the address instead.'],
    ['Fee', `${feeText(v)} ${a.symbol} + 0.1%, and ${feeText(q.bounty / 10n ** 10n)} ${a.symbol} to run it`], lands()];
}
const stableOutPick = () => (S.tab === 'withdraw' && V2_CONTRACTS.calls && (S.asset.id === 3 ? (S.outStable === 'eth' ? ETH_FROM_DAI : STABLE_PAY.find((p) => p.key === S.outStable)) : S.asset.id === 4 && S.outStable === 'eth' ? ETH_FROM_WSTETH : null)) || null;
const outKey = () => { const p = stableOutPick(); return p ? `${p.key}:${typed()}` : ''; };
let outTimer = null;
// What the typed DAI buys of the chosen coin (the DAI that lands is the typed amount less the 0.1% exit fee), read from the venue the wallet will use.
function priceOut() {
  clearTimeout(outTimer);
  const p = stableOutPick(), n = typed(), key = outKey();
  if (!p || !n || (S.outQ?.key === key && Date.now() - S.outQ.at < 30_000)) return;
  outTimer = setTimeout(async () => {
    let q = null;
    let thin = false;
    try { const { outCheck } = await load(), dai = (n - n / 1000n) * 10n ** 10n, r = await outCheck(p.key, dai); if (r.thin) thin = true; else q = r.quoted; } catch { /* no price: the line says so */ }
    if (key !== outKey()) return;
    S.outQ = { key, q, thin, at: Date.now() };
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

// Swaps to finish: a Withdraw as a stablecoin leaves an intent that anyone can run once its block has landed. They are kept in this browser (the wallet writes them BEFORE the exit is sent),
// and run from the connected wallet, which pays the gas. After the deadline, whatever the escrow still holds can be taken back to the address the withdrawal named.
const DAI_ADDR = '0x6B175474E89094C44Da98b954EedeAC495271d0F', WSTETH_ADDR = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', TAC_ADDR = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
// the coin a kept swap's escrow holds: its name, and its token (ETH has none)
const KEPT_COIN = Object.freeze({ 1: ['ETH', '0x' + '00'.repeat(20)], 2: ['TAC', TAC_ADDR], 3: ['DAI', DAI_ADDR], 4: ['wstETH', WSTETH_ADDR] });
const keptCoin = (asset) => KEPT_COIN[Number(BigInt(asset))] || KEPT_COIN[3];
let swapsAt = 0, swapsBusy = false;
function swapsFetch() {
  const w = S.root ? wallet() : null;
  if (!w || typeof w.intents !== 'function' || swapsBusy || Date.now() - swapsAt < 15_000) return;
  swapsBusy = true; swapsAt = Date.now();
  (async () => {
    // every kept swap is read (a row marked done whose escrow still holds DAI is not done), and the ones that need a press come first: an old swap is the likeliest to need its refund
    const out = [];
    for (const r of await w.intents()) {
      if (r.swap) continue;   // a private swap is carried through by its runner (swap.js) and shown as one row above
      let st = null;
      try { st = await w.intentStatus(r); } catch { /* unread: shown as waiting */ }
      if (st?.state === 'done') continue;
      // a swap the relay runs along a live route: it is asked how it stands, and given the swap again if it no longer holds it (nothing else would)
      const live = !!r.live || String(r.intent.calls?.[0]?.target || '').toLowerCase() === String(V2_CONTRACTS.liveRoute || '-').toLowerCase();
      let why = '';
      if (live && st && st.state !== 'refundable' && !st.unsent) {
        try {
          const lib = await psLib(), got = await lib.swapAsk(r.escrow);
          if (got === null && Date.now() / 1000 < Number(r.intent.deadline)) await lib.swapHand(r.intent);
          else why = got?.why || '';
        } catch { /* the relay is not answering: the row says what Ethereum says */ }
      }
      out.push({ escrow: r.escrow, note: r.note || 'Swap', live, why, unsent: !!st?.unsent, sym: keptCoin(r.intent.asset)[0], dai: BigInt(r.intent.amount) / 10n ** 10n, state: st?.state || 'waiting', at: Number(r.createdAt || 0) });
    }
    if (w !== wallet()) return;
    const rank = (x) => (x.state === 'refundable' ? 0 : x.state === 'ready' ? 1 : 2);
    S.swaps = out.sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  })().catch(() => {}).finally(() => { swapsBusy = false; renderSwaps(); });
}
// A withdrawal the contract could not deliver: ETH to an address whose code did not take it as the block landed (or needed more gas than a payout carries)
// is held by the Starfish contract for that address, and `withdraw` sends it on, from any wallet, to that address only. Looked for on the Withdraw tab: for the
// connected account when the tab opens, for an address with code this visit withdrew ETH to (kept in memory only) a while after, and for any other address only when
// it is typed and asked about. One address at a time and never two in a row: hardly anyone else asks this, and two asked together would be known to go together.
const OWED_GAP_MS = 60_000, OWED_MINE_MS = 10 * 60_000;
const owedRead = new Map();   // address -> when it was last asked about
let owedAt = 0, owedBusy = false;
async function owedLook(w, to) {
  owedBusy = true; owedAt = Date.now(); owedRead.set(to, owedAt);
  try {
    const rows = (await w.owedTo(to)).map((r) => ({ to, asset: r.asset, amount: BigInt(r.amount) }));
    if (w === wallet()) S.owed = [...S.owed.filter((r) => r.to !== to), ...rows];
    return rows;
  } finally { owedBusy = false; renderSwaps(); }
}
function owedFetch() {
  const w = S.root ? wallet() : null, mine = String(S.address || '').toLowerCase(), since = (a) => Date.now() - (owedRead.get(a) || 0);
  if (!w || typeof w.owedTo !== 'function' || S.tab !== 'withdraw' || owedBusy || Date.now() - owedAt < OWED_GAP_MS) return;
  const to = mine && since(mine) > OWED_MINE_MS ? mine : S.owedWatch.filter((a) => a !== mine && since(a) > OWED_GAP_MS).sort((a, b) => since(b) - since(a))[0];
  if (to) owedLook(w, to).catch(() => { owedRead.delete(to); });   // (unread: asked again at a later look)
}
// The address typed as the recipient, asked about by a press.
async function findOwed(w) {
  const typedTo = String($('sfc-to')?.value || '').trim();
  S.busy = true; say('Asking Ethereum what the contract holds\u2026'); paint();
  try {
    const to = String(PAYS_NAME.test(typedTo) ? await w.resolveName(typedTo) : typedTo).toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(to)) throw inField('sfc-to', 'Type the Ethereum address or name the withdrawal was for, then look again.');
    const rows = await owedLook(w, to);
    if (w === wallet()) say(rows.length ? '' : `The contract holds nothing for ${to.slice(0, 6)}\u2026${to.slice(-4)}. A withdrawal to it has been paid, or still waits for its block.`);
  } catch (e) { if (w === wallet()) { say(plain(e), { bad: true }); if (e?.field) $(e.field).focus({ preventScroll: true }); } }
  finally { if (w === wallet()) S.busy = false; paint(); }
}
async function sendOwed(asset, to) {
  const w = S.root ? wallet() : null, r = S.owed.find((x) => x.asset === asset && x.to === to);
  if (!w || !r || S.busy) return;
  const sym = assetOf(asset).symbol, amount = `${fmt(r.amount / 10n ** 10n)} ${sym}`;
  if (!(await askYes([`Send on ${amount}`, `To: ${to}`, '', `The Starfish contract holds it for this address: a withdrawal there was not taken as its block landed. Your wallet pays the Ethereum fee, and the ${sym} goes to that address only.${asset === 1 ? ' This time the ETH is delivered even if the address refuses it: into a contract that has no way to move ETH out, it stays there for good.' : ''}`, '', 'Continue?'].join('\n')))) return;
  if (w !== wallet() || S.busy) return;   // the wallet closed, or changed account, while the question was open
  S.busy = true; paint();
  try {
    say('Confirm in your wallet.');
    const done = await w.collectOwed(asset, to);
    if (w === wallet()) S.owed = S.owed.filter((x) => x.asset !== asset || x.to !== to);
    say(done?.tx ? `Sent on. The ${sym} is at ${to.slice(0, 6)}…${to.slice(-4)}.` : 'Nothing was held any more: it has been sent on already.');
  } catch (e) { say(plain(e), { bad: true }); }
  finally { if (w === wallet()) S.busy = false; paint(); }
}
// A deposit no block took. Its coins stay in the contract, and taking them back needs the deposit's own numbers: a browser that has lost them (cleared
// storage, another device) finds them again from the contract's events, for the connected account.
const dayOf = (sec) => new Date(sec * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
async function findHeld(w) {
  const who = S.address;
  S.busy = true; say('Reading the contract\u2019s deposits on Ethereum. This can take a minute.'); paint();
  try {
    const rows = await w.heldDeposits(who);
    if (w !== wallet() || who !== S.address) return;
    S.held = rows;
    say(rows.length ? '' : `The contract holds no deposit that returns to ${who.slice(0, 6)}\u2026${who.slice(-4)}. A deposit that was made was taken into a block or has been taken back. One paid by another account is found with that account connected.`);
  } catch (e) { say(plain(e), { bad: true }); }
  finally { if (w === wallet()) S.busy = false; paint(); }
}
async function takeHeld(n) {
  const w = S.root ? wallet() : null, r = S.held[n];
  if (!w || !r || S.busy) return;
  const sym = assetOf(Number(BigInt(r.asset))).symbol, amount = `${fmt(BigInt(r.amount))} ${sym}`;
  if (!(await askYes([`Take back ${amount}`, `To: ${r.refund}`, '', `Your wallet pays the Ethereum fee, and the ${sym} goes back to that address. A deposit that is taken back is not in your private balance.`, '', 'Continue?'].join('\n'), { ok: 'Take it back' }))) return;
  if (w !== wallet() || S.busy) return;
  S.busy = true; paint();
  try {
    say('Confirm in your wallet.');
    const done = await w.takeBackDeposit(r);
    say(done?.outcome === 'mined' ? `Taken back: ${amount} went to ${r.refund.slice(0, 6)}\u2026${r.refund.slice(-4)}.` : 'Sent. Ethereum has not confirmed it yet: look again in a minute.');
    S.held = await w.heldDeposits(S.address).catch(() => []);
  } catch (e) { say(e?.code === 4001 ? 'Cancelled. Nothing was sent.' : plain(e), { bad: true }); }
  finally { if (w === wallet()) S.busy = false; paint(); }
}
function renderSwaps() {
  const box = $('sfc-swaps'), rows = S.root ? S.swaps : [], owed = S.root ? S.owed : [], held = S.root ? S.held : [];
  // (the coins that can go out as another one: DAI and wstETH. A deposit no block took is looked for from the Deposit tab, a withdrawal that was not delivered from its own.)
  const swaps = rows.length || S.tab === 'withdraw' && (S.asset.id === 3 || S.asset.id === 4), find = S.tab === 'deposit', lost = S.tab === 'swap', out = S.tab === 'withdraw';
  box.hidden = !S.root || S.tab === 'receive' || !swaps && !find && !lost && !out && !owed.length && !held.length;
  const tools = document.createElement('div');
  tools.className = 'sfc-swaps-tools';
  for (const [act, label] of [...(swaps ? [['recover', 'Recover swaps'], ['backup', 'Back up swaps'], ['restore', 'Restore a backup']] : []), ...(find ? [['held', 'Find a deposit that did not arrive']] : []), ...(out ? [['owed', 'Find a withdrawal that did not arrive']] : []), ...(lost ? [['psfind', 'Find a swap that did not arrive']] : [])]) { const b = document.createElement('button'); b.type = 'button'; b.dataset.swapTool = act; b.textContent = label; tools.append(b); }
  box.replaceChildren(tools, ...held.map((r, n) => {
    const row = document.createElement('div'), what = document.createElement('span'), b = document.createElement('button');
    what.textContent = `${fmt(BigInt(r.amount))} ${assetOf(Number(BigInt(r.asset))).symbol} deposited ${dayOf(r.madeAt)}, held by the contract. ${r.now ? 'It can be taken back now.' : `A block may still take it. If none does, it can be taken back from ${dayOf(r.reclaimAt)}.`}`;
    row.append(what);
    if (r.now) { b.type = 'button'; b.dataset.held = String(n); b.textContent = 'Take it back'; row.append(b); }
    return row;
  }), ...owed.map((r) => {
    const row = document.createElement('div'), what = document.createElement('span'), b = document.createElement('button');
    what.textContent = `${fmt(r.amount / 10n ** 10n)} ${assetOf(r.asset).symbol} is held by the Starfish contract for ${r.to.slice(0, 6)}…${r.to.slice(-4)}: a withdrawal it could not deliver`;
    b.type = 'button'; b.dataset.owed = `${r.asset}:${r.to}`; b.textContent = 'Send it on';
    row.append(what, b);
    return row;
  }), ...rows.map((r) => {
    const row = document.createElement('div'), what = document.createElement('span');
    what.textContent = `${r.note}, ${fmt(r.dai)} ${r.sym}: ${r.state === 'ready' ? 'its block has landed' : r.state === 'refundable' ? `time ran out, take the ${r.sym} back` : r.state === 'short' ? 'the escrow holds less than the swap needs' : r.state === 'unknown' ? 'status unread' : 'waiting for its block to land'}`;
    row.append(what);
    if (r.live && r.state !== 'refundable') what.textContent = `${r.note}, ${fmt(r.dai)} ${r.sym}: ${r.state === 'ready' ? r.why || 'the relay is swapping it' : r.state === 'short' ? 'the relay is returning it' : 'on its way. You can close the page'}`;
    // (the leader refused the spend, or never had it: nothing is on its way)
    if (r.unsent) what.textContent = `${r.note}, ${fmt(r.dai)} ${r.sym}: this did not start. The leader did not take it, and nothing left your balance.`;
    if ((r.state === 'ready' && !r.live) || r.state === 'refundable') {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.swap = r.escrow; b.dataset.act = r.state === 'ready' ? 'run' : 'refund';
      b.textContent = r.state === 'ready' ? 'Finish swap' : 'Refund';
      row.append(b);
    }
    return row;
  }));
}
function paintSwaps() { renderSwaps(); swapsFetch(); owedFetch(); }
// A swap's details (its intent) are the one thing its refund needs. A copy sealed for this wallet is saved on Ethereum when the withdrawal is sent (or kept only
// here, by choice), so "Recover swaps" reads them back with the wallet alone; a backup file restores the ones that were kept here only.
function saveSwapsFile(text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = `tacit-v2-swaps-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function swapTool(act) {
  const w = S.root ? wallet() : null;
  if (!w || S.busy) return;
  if (act === 'held') { if (typeof w.heldDeposits === 'function') await findHeld(w); return; }
  if (act === 'psfind') { await psFind(); return; }
  if (act === 'owed') { if (typeof w.owedTo === 'function') await findOwed(w); return; }
  try {
    if (act === 'backup') { saveSwapsFile(await w.exportIntents()); say('Backup saved. Keep the file: it can refund a swap if this browser forgets it.'); return; }
    if (act === 'restore') {
      const pick = document.createElement('input'); pick.type = 'file'; pick.accept = 'application/json,.json';
      pick.onchange = async () => { try { const n = await w.importIntents(await pick.files[0].text()); say(n ? `Restored ${n} swap${n === 1 ? '' : 's'}.` : 'Those swaps are already here.'); swapsAt = 0; paintSwaps(); } catch (e) { say(plain(e), { bad: true }); } };
      pick.click(); return;
    }
    say('Looking for your swaps on Ethereum…');
    const to = String($('sfc-to')?.value || '').trim(), at = PAYS_NAME.test(to) ? await Promise.resolve(w.resolveName?.(to)).catch(() => null) : to;
    const found = await w.recoverIntents({ addresses: /^0x[0-9a-f]{40}$/i.test(String(at)) ? [at] : [] });
    say(found.length ? `Found ${found.length} swap${found.length === 1 ? '' : 's'}. Finish or refund ${found.length === 1 ? 'it' : 'them'} below.` : 'No saved swaps for this account. To look for an older swap paid to another address, type it as the recipient first.');
    swapsAt = 0; paintSwaps();
  } catch (e) { say(plain(e), { bad: true }); }
}
const publishIntent = async () => askYes('Save this swap\u2019s details on Ethereum?\n\nA sealed copy that only your Starfish wallet opens: with it you can finish or refund the swap from any browser. It shows nothing of the swap, and it is one small transaction from your connected account.\n\nCancel keeps the details only in this browser and saves a backup file.');
async function runSwap(escrow, act) {
  const w = S.root ? wallet() : null;
  if (!w || S.busy) return;
  S.busy = true; paint();
  try {
    const row = (await w.intents()).find((x) => x.escrow === escrow);
    if (!row) throw new Error('This swap is not kept in this browser. Nothing was sent.');
    say(act === 'refund' ? 'Confirm the refund in your wallet.' : 'Confirm the swap in your wallet.');
    const sent = () => say(act === 'refund' ? 'Refund sent. Waiting for Ethereum to confirm it…' : 'Swap sent. Waiting for Ethereum to confirm it…');
    const r = act === 'refund' ? await w.refundIntent(row.intent, keptCoin(row.intent.asset)[1], sent) : await w.executeIntent(row.intent, sent);
    // done only once Ethereum has run it: a swap still out is read again from its escrow's balance
    if (r?.outcome === 'mined') await w.intentMark(escrow, 'done');
    say(r?.outcome === 'mined' ? (act === 'refund' ? `Refunded. The ${keptCoin(row.intent.asset)[0]} went back to the address you named.` : 'Swapped. Your coin is at the address you named.') : (act === 'refund' ? `Refund sent. The ${keptCoin(row.intent.asset)[0]} goes back to the address you named once it confirms.` : 'Swap sent. Your coin arrives once it confirms.'));
    swapsAt = 0;
  } catch (e) { say(plain(e), { bad: true }); }
  finally { if (w === wallet()) S.busy = false; paint(); }
}
let swapTimer = null;
// Once TAC has switched, the TAC zap still buys the old TAC, which the chain no longer takes: paying for TAC in ETH is then not offered.
// Unread (a failed read), it is offered: the wallet reads the switch again itself before anything is sent.
async function tacSwitch() {
  try {
    const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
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
      const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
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
    const tip = units ? boxTip() : null, rest = units && tip != null ? (units > tip ? units - tip : 0n) : units;
    return [...(S.root ? [] : [['From Starfish or Tacit', 'your Tacit2 address'], ['From a wallet or exchange', 'an address made for it']]),
      ...(units && v != null ? [privateValue(rest, f, symbol, tip == null)] : []), ...(v != null ? [['Fee', `${feeText(v)} ${symbol}${tip ? ` + ${feeText(tip)} ${symbol}` : ''}`, tip ? 'To the Starfish node that takes your deposit in, and to the relay that sends it for you. Both come out of your box.' : '']] : []), lands()];
  }
  const a = landing(), f = S.fee?.assets?.find((x) => Number(x.asset) === a.id), v = feeShown(f, S.tab === 'deposit' ? 'deposit' : 'send');
  const unread = v == null ? 'set by gas' : `${feeText(v)} ${a.symbol}`, late = `If never picked up, it is returned in ${a.symbol} after 7 days`;
  let n = typed();
  if (n != null && zapping()) n = S.rate ? n * 10n ** 18n / S.rate : null;
  if (S.tab === 'swap' && (!S.root || !n || v == null)) return psIdle(a);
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
  if (S.tab === 'swap') return psLine(n, v, a);
  if (S.tab === 'send') return [['They get', `${fmt(n)} ${a.symbol}`], ['Fee', `${feeText(v)} ${a.symbol}, on top`], lands()];
  if (anyPick()) return anyLine(n, v, a);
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
  el.dataset.rows = S.tab === 'deposit' || S.tab === 'swap' ? '4' : '3';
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

// More than there is to take it from: the button says so, and there is nothing to press, prove or sign. Said only from a balance that has been read. A Max send or
// withdraw is left to the press, which holds it to the most that goes at that moment (`go`).
const maxedNow = () => S.maxed?.tab === S.tab && S.maxed.asset === S.asset.id && S.maxed.value === $('sfc-amt').value;
function shortStop() {
  const n = typed(), have = available(), p = stablePay();
  if (!n || have == null || swapping()) return null;
  if (S.tab === 'deposit') {
    const q = p && !S.stableIn && S.stable?.key === stableKey() ? S.stable.q : null;
    const pays = p && !S.stableIn ? (q?.pay ? q.pay * 100_000_000n / 10n ** BigInt(p.decimals) : 0n) : n;
    return pays > have ? `Not enough ${p?.symbol || S.asset.symbol} in your wallet` : null;
  }
  const v = feeShown(S.fee?.assets?.find((x) => Number(x.asset) === S.asset.id), 'send');
  return v != null && n + v > have && !maxedNow() ? `Not enough ${S.asset.symbol}` : null;
}

// ───────────── Swap: one of the pool's coins for another, in private ─────────────
// The coin held leaves to a one-time swap address, a relay runs the swap on Uniswap for a fee the swap itself pays, and the bought coin comes back in through a
// one-time deposit address of this wallet's own keys (the wallet: `swapPrivate`; the page's runner: /starfish/wallet/swap.js; the relay: server/starfish-swap.mjs).
// One press starts it and nothing else is pressed: the addresses, the completion and the relay are carried by the runner and never shown. What the card shows is
// what a swap comes to before the press, and one row for each swap after it.
const PS_COINS = [1, 3, 4];   // ETH, DAI, wstETH: the coins that trade against each other
const PS_UNIT = 10n ** 10n;
const psCoin = (id) => V2_ASSETS.find((x) => x.id === Number(id));
// the coin swapped into: the one picked, or ETH (DAI when ETH is the one that leaves)
const psTo = () => (PS_COINS.includes(S.psTo) && S.psTo !== S.asset.id ? S.psTo : S.asset.id === 1 ? 3 : 1);
const psFee = (id) => S.fee?.assets?.find((x) => Number(x.asset) === Number(id));
let psMod = null, ps = null, psFor = null, psSig = '';
const psLib = () => (psMod ||= import('/starfish/wallet/swap.js?cb=30a0ad0c').catch((e) => { psMod = null; throw e; }));
const psOn = () => (ps && psFor === S.root ? ps : null);
const psRows = () => psOn()?.rows() || [];
// The runner that carries each swap through. It is made when this wallet has a swap kept in this browser, or when the Swap tab is used.
async function psWake(need = false) {
  const root = S.root, w = root ? wallet() : null;
  if (!w || typeof w.swapStatus !== 'function') return null;
  if (psOn()) return ps;
  if (!need && !(await Promise.resolve(w.intents?.()).catch(() => null))?.some((r) => r.swap)) return null;
  const m = await psLib();
  if (S.root !== root) return null;
  if (!psOn()) {
    psFor = root; psSig = '';
    ps = m.makeSwapRunner({
      wallet: () => (S.root === root ? wallet() : null),
      rowOf: (id) => S.view?.rows?.find((r) => String(r.id) === String(id)) || null,
      // (a deposit of that coin made since, still on its way, that no swap of this wallet has as its own)
      depositNear: (asset, since) => {
        const held = psOn()?.covered() || new Set();
        return S.view?.rows?.find((r) => r.kind === 'deposit' && Number(r.asset) === Number(asset) && Number(r.at) > since && ['open', 'sent', 'waiting', 'restarting', 'resending', 'stalled', 'held'].includes(r.state) && !held.has(String(r.id)))?.id ?? null;
      },
      feeWei: (asset) => (feeShown(psFee(asset), 'deposit') ?? 0n) * PS_UNIT,
      idle: () => !S.busy && !S.lock,
      onChange: psChanged,
    });
  }
  return ps;
}
function psKick() { psOn()?.tick().catch(() => {}); }
// The rows changed. When a swap moved on a leg (the deposit that brings it in went out, a block took it) the balances are read again: they moved with it.
function psChanged() {
  const rows = psRows(), sig = rows.map((r) => `${r.escrow}:${r.phase}:${r.inId || ''}:${r.backId || ''}`).join();
  // (the line under the button still says what the press said: once a swap is coming back instead, its row says what happened and that line goes)
  if (!S.busy && /^Swap started/.test($('sfc-say').textContent) && rows.some((r) => /^back|^returning|^failed/.test(r.phase))) say('');
  if (sig !== psSig) { psSig = sig; balances(); } else paintSoon();
}
// What swaps on their way are expected to bring of a coin, in value units: counted until the deposit that brings it in is out (from then it is the wallet's own "arriving").
// (a deposit the relay made has no row of the wallet's: its swap goes on counting it until the block lands)
const psComing = (id) => psRows().reduce((n, r) => (r.to !== Number(id) ? n : ['leaving', 'swapping', 'arriving'].includes(r.phase) ? n + (r.est ?? r.quoted / PS_UNIT) : r.byRelay && r.phase === 'landing' ? n + (r.landed ?? r.est ?? r.quoted / PS_UNIT) : n), 0n);
// What `wei` of a coin at its one-time address comes to in private, in value units: less the relay's tip for bringing it in, as a deposit of the rest shows
// (null while the fee is unread, 0 when the fees take all of it).
const psLands = (tip, wei, to) => { const u = (BigInt(wei) - BigInt(tip ?? 0n)) / PS_UNIT; return u > 0n ? depositEstimate(u, psFee(to), false) : 0n; };

// The price of the swap typed: the relay's fee for running it and its tips for bringing a coin in, and what Uniswap's route pays for what is left (the wallet's own
// quote, the one a swap is then held to). Asked once the typing stops, kept for that amount, and read again as it ages.
const psKey = () => `${S.asset.id}>${psTo()}:${typed()}`;
let psTimer = null, psWant = '';
function pricePs() {
  const n = typed(), key = psKey(), q = S.psQ?.key === key ? S.psQ : null;
  if (S.tab !== 'swap' || !S.root || !n) { clearTimeout(psTimer); psWant = ''; return; }
  if (psWant === key || (q && Date.now() - q.at < (q.down ? 15_000 : 45_000))) return;
  clearTimeout(psTimer);
  psWant = key;
  psTimer = setTimeout(async () => {
    const from = S.asset.id, to = psTo(), next = { key, pair: `${from}>${to}`, at: 0, wei: 0n };
    try {
      const [{ swapCheck }, m] = await Promise.all([load(), psLib()]);
      const [keeper, tip, tipBack] = await Promise.all([m.swapQuote(from, to), m.swapTip(to), m.swapTip(from)]);
      // (what reaches the swap: the amount less the pool's 0.1% exit fee, less the relay's fee for running it)
      Object.assign(next, { bounty: keeper.bounty, tip, tipBack, away: keeper.arrive, wei: (n - n / 1000n) * PS_UNIT - keeper.bounty });
      if (next.wei > 0n) Object.assign(next, await swapCheck(from, to, next.wei));
    } catch (e) { next.down = e?.said ? String(e.message).replace(/\s*Nothing was sent\.?$/, '') : 'The swap price could not be read just now. It is asked again in a moment.'; }
    next.at = Date.now();
    if (psWant === key) psWant = '';
    if (key !== psKey()) return;
    S.psQ = next;
    paint();
  }, q ? 0 : 400);
}
// too little for the relay to bring in at this gas price, as the bought coin or (if the swap never runs) as the coin that left: it would wait at its one-time address
const psSmall = (q) => q.quoted <= 5n * q.tip || q.wei <= 5n * q.tipBack;
// (`away`: the relay takes the swap's deposit prepared ahead, so the page may be closed once it holds it)
const psArrives = (a, b, away = false) => ['Arrives in', psWait(), `Nothing more to press. Your ${a.symbol} leaves in the next block, the swap runs on Uniswap, and a block takes your ${b.symbol} in, usually within ${psWithin()}. ${away ? 'Keep Starfish open for about a minute after you start it, while this page gets your deposit ready. After that you can close it.' : 'It goes on by itself while Starfish is open here, and picks up where it was when you come back.'}`];
// the Swap tab's rows with no amount typed, or no wallet open
function psIdle(a) {
  const b = psCoin(psTo()), one = dollarsOf(a.key), other = dollarsOf(b.key);
  return [['You get', `${b.symbol}, in your private balance`, 'It leaves and comes back through one-time addresses: no Ethereum account of yours is in the swap.'],
    // (said in the dearer coin: 1 ETH in DAI whichever way the swap goes)
    ...(one && other ? [['Price now', one >= other ? `1 ${a.symbol} \u2248 ${(one / other).toLocaleString('en-US', { maximumSignificantDigits: 5 })} ${b.symbol}` : `1 ${b.symbol} \u2248 ${(other / one).toLocaleString('en-US', { maximumSignificantDigits: 5 })} ${a.symbol}`]] : []),
    ['Fees', 'set by gas'], psArrives(a, b)];
}
// the Swap tab's rows for the amount typed (`v`: the leader's fee for the spend that takes the coin out, on top of the amount)
function psLine(n, v, a) {
  const b = psCoin(psTo()), q = S.psQ?.key === psKey() ? S.psQ : null;
  if (!q) return [['You get', 'Getting the swap price\u2026'], ['Fees', 'set by gas'], psArrives(a, b)];
  if (q.down) return q.down;
  if (q.wei <= 0n) return 'That is too little to swap at this gas price';
  if (q.thin) return `The ${a.symbol} to ${b.symbol} pools are too thin for that much right now.\nTry less.`;
  if (!q.quoted) return `No ${b.symbol} price for this amount right now`;
  const get = psLands(q.tip, q.quoted, b.id), least = psLands(q.tip, q.floor, b.id);
  if (get === 0n || least === 0n || psSmall(q)) return 'That is too little to swap at this gas price';
  // the fees, each in the coin it is paid in: to leave and be swapped (the leader, the relay), and to come back in (the relay, the leader)
  const out = v + (q.bounty + PS_UNIT - 1n) / PS_UNIT, back = (q.tip + PS_UNIT - 1n) / PS_UNIT + (feeShown(psFee(b.id), 'deposit') ?? 0n);
  const slip = Number((q.quoted - q.floor) * 10_000n / q.quoted) / 100, share = Number((out + back * q.wei / q.quoted) * 1000n / n) / 10;
  return [
    get == null ? ['You get', `\u2248 ${about(q.quoted / PS_UNIT)} ${b.symbol}`, 'An estimate at the price now, before the fee to bring it in.'] : ['You get', `\u2248 ${about(get)} ${b.symbol} private`, 'An estimate at the price now, after the fees below. It lands in your private balance.'],
    // (the swap's own minimum is held on Ethereum; the fee to bring the coin in is taken at the gas price when it arrives, so the figure after it is today's)
    ['At least', least == null ? `${about(q.floor / PS_UNIT)} ${b.symbol}` : `${about(least)} ${b.symbol} at today\u2019s fees`, `The swap itself pays no less than ${about(q.floor / PS_UNIT)} ${b.symbol}, ${slip}% under the price now: room for the price to move while the swap waits for its block. It pays the price at the moment it runs, usually close to the estimate.${least == null ? '' : ` This figure takes off the fee to bring your ${b.symbol} in at today\u2019s gas price: if gas is dearer when it arrives, that fee is larger.`} If the price stays past the minimum for two hours, the swap does not run and your ${a.symbol} comes back to your private balance, less the fees.`],
    ['Fees', `\u2248 ${feeText(out)} ${a.symbol} + ${feeText(back)} ${b.symbol}`, `To send it out and run the swap, in ${a.symbol}; to bring your ${b.symbol} in, in ${b.symbol}. They follow Ethereum\u2019s gas price. The pool\u2019s 0.1% exit fee and Uniswap\u2019s own fee are already in what you get.`],
    psArrives(a, b, q.away),
    ...(share >= 5 ? [`The fees are about ${share < 10 ? share.toFixed(1) : Math.round(share)}% of this amount`] : []),
  ];
}
// What stops the Swap button before it is pressed, in its own words: no price or no relay just now, a route too thin, or too little for the fees at this gas price.
function psStop() {
  if (S.tab !== 'swap' || !typed()) return null;
  const q = S.psQ?.key === psKey() ? S.psQ : null;
  if (!q) return S.root ? 'Getting the price\u2026' : null;
  if (q.down) return 'Try again in a moment';
  if (q.wei <= 0n) return 'Increase the amount';
  if (q.thin) return 'Try a smaller amount';
  if (!q.quoted) return 'No price right now';
  return psSmall(q) || psLands(q.tip, q.quoted, psTo()) === 0n || psLands(q.tip, q.floor, psTo()) === 0n ? 'Increase the amount' : null;
}
// "Swap to": the two coins the one that leaves can become
function paintPs() {
  const to = psCoin(psTo());
  for (const o of $('sfc-ps-menu').children) { const c = assetOf(o.dataset.ps); o.hidden = c.id === S.asset.id; o.setAttribute('aria-selected', String(c.id === to.id)); }
  $('sfc-ps-name').textContent = to.symbol; setCoin('sfc-ps-use', to.key);
  pricePs();
}
// what the wallet's question before a swap says
function psConfirm(info, v) {
  const b = psCoin(info.back.to), tip = S.psQ?.pair === `${info.back.from}>${info.back.to}` ? S.psQ.tip : 0n, c = (wei) => about(BigInt(wei) / PS_UNIT);
  const get = psLands(tip, info.swap.quoted, b.id), least = psLands(tip, info.swap.floor, b.id);
  return [`Swap ${v(info.amount)} to ${b.symbol}`,
    get && least ? `You get about ${about(get)} ${b.symbol} in your private balance, and at least ${about(least)} ${b.symbol} at today\u2019s fees. The swap itself pays no less than ${c(info.swap.floor)} ${b.symbol}; the fee to bring it in follows Ethereum\u2019s gas price.` : `The swap pays about ${c(info.swap.quoted)} ${b.symbol}, and at least ${c(info.swap.floor)} ${b.symbol}, before the fee to bring it into your private balance.`,
    ...(info.fee != null ? [`The fee to take it out is ${v(info.fee)}, on top of the amount.`] : []),
    `It arrives in ${psWait()}, with nothing more to press. ${S.psAway ? 'Keep Starfish open for a minute while it gets ready. After that you can close this page.' : 'Keep Starfish open, or come back to it later: the swap finishes while this page is open.'}`,
    '',
    'Ethereum sees a swap of this amount between one-time addresses. No account of yours is in it.',
    `If the price stays past your minimum for two hours, the swap does not run and your ${info.asset} comes back to your private balance, less the fees.`,
    '', 'Continue?'].join('\n');
}

// One row for a swap, from the press until it is dismissed: three steps and one bar over all of them. The bar follows the usual time of each leg (the block that takes
// the coin out, the swap, the block that takes the other in) and never says a leg is done before the runner has seen it done.
const PS_STEPS = ['Leaving', 'Swapping', 'Arriving'], PS_STEPS_BACK = ['Leaving', 'Not swapped', 'Coming back'];
const PS_STEP = { leaving: 0, swapping: 1, arriving: 2, landing: 2, returning: 1, 'back-arriving': 2, 'back-landing': 2 };
// the block that takes the bought coin in: the leader's own estimate of a block when it has given one, or a deposit's usual wait (see WAIT)
const PS_LAND_MS = 17 * 60e3;
const psLandMs = () => (Number(S.fee?.estimateSeconds) > 0 ? usual() : PS_LAND_MS);
const PS_LEGS = {
  leaving: { lo: 0.03, hi: 0.2, ms: () => usual() + 60e3, next: 'swapping' },
  swapping: { lo: 0.2, hi: 0.28, ms: () => 75e3, next: 'arriving' },
  arriving: { lo: 0.28, hi: 0.34, ms: () => 60e3, next: 'landing' },
  landing: { lo: 0.34, hi: 0.97, ms: psLandMs, next: null },
  returning: { lo: 0.2, hi: 0.28, ms: () => 5 * 60e3, next: 'back-arriving' },
  'back-arriving': { lo: 0.28, hi: 0.34, ms: () => 60e3, next: 'back-landing' },
  'back-landing': { lo: 0.34, hi: 0.97, ms: psLandMs, next: null },
};
// How long the card says a swap takes, before the press and at it: the same legs the row's bar follows, added up and said to five minutes. It is two blocks
// (one takes the coin out, one takes the other in), so it moves with the leader's estimate of a block: 25 minutes with none given, 45 when a block is 20.
const psWaitMs = () => ['leaving', 'swapping', 'arriving', 'landing'].reduce((a, k) => a + PS_LEGS[k].ms(), 0);
const psMinutes = (ms) => Math.max(5, Math.round(ms / 60e3 / 5) * 5);
const psWait = () => `about ${psMinutes(psWaitMs())} minutes`;
const psWithin = () => `${psMinutes(psWaitMs() * 1.75)} minutes`;
function psProgress(name, at) {
  const leg = PS_LEGS[name] || PS_LEGS.leaving, ms = leg.ms(), x = Math.max(0, Date.now() - at) / ms;
  const f = x < 1 ? 0.9 * x : 0.9 + 0.08 * (1 - Math.exp(1 - x));
  let rest = Math.max(0, 1 - x) * ms;
  for (let k = leg.next; k; k = PS_LEGS[k].next) rest += PS_LEGS[k].ms();
  const left = Math.ceil(rest / 60e3);
  return { p: leg.lo + (leg.hi - leg.lo) * f, late: x >= 2.75, left: x >= 1 && !leg.next ? `${Math.floor(x * ms / 60e3)} min so far` : left <= 1 ? 'about a minute' : `~${left} min` };
}
// since when a swap has been on the leg it is on (a page opened in the middle of one counts from then)
const psSeen = new Map();
function psSince(r) {
  const was = psSeen.get(r.escrow);
  if (was?.phase === r.phase) return was.at;
  const at = r.phase === 'leaving' && r.at ? r.at : /landing$/.test(r.phase) && r.inAt ? r.inAt : Date.now();
  psSeen.set(r.escrow, { phase: r.phase, at });
  return at;
}
const psClock = (sec) => new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function psParts(r) {
  const a = psCoin(r.from), b = psCoin(r.to), id = String(r.escrow).replace(/[^\w]/g, '');
  if (!a || !b) return null;
  const over = r.phase === 'done' || r.phase === 'back' || r.phase === 'failed', back = /^back|^returning/.test(r.phase);
  const gets = r.phase === 'done' && r.landed != null ? `${fmt(r.landed)} ${b.symbol}` : r.est != null ? `\u2248 ${about(r.est)} ${b.symbol}` : b.symbol;
  const head = `<span>Swap</span><b>${fmt(r.units)} ${a.symbol}${back || r.phase === 'failed' ? '' : ` \u2192 ${gets}`}</b>${over ? `<button type="button" data-dismiss="ps:${id}" aria-label="Dismiss">\u00d7</button>` : ''}`;
  if (r.phase === 'failed') return { head, steps: '', prog: null, more: '<p data-bad>This swap did not start. Nothing left your balance.</p>' };
  if (r.phase === 'done') return { head, steps: '', prog: { done: true }, more: '' };
  if (r.phase === 'back') return { head, steps: '', prog: { done: true, text: 'Returned' }, more: `<p data-calm>The swap did not run, so your ${a.symbol} came back to your private balance${r.backLanded != null ? `: ${fmt(r.backLanded)} ${a.symbol} after the fees` : ''}.</p>` };
  const at = PS_STEP[r.phase] ?? 0;
  const steps = (back ? PS_STEPS_BACK : PS_STEPS).map((name, i) => `<li${i < at ? ' data-done' : i === at ? ' aria-current="step"' : ''}>${name}</li>`).join('');
  const price = r.phase === 'swapping' && /price is past/.test(r.why), gas = r.phase === 'swapping' && /cheaper gas/.test(r.why);
  const say = r.phase === 'leaving' ? 'Leaving your private balance'
    : r.phase === 'swapping' ? (price ? 'Waiting for the price to come back' : gas ? 'Waiting for gas to come down' : r.ask ? 'Waiting to be run' : 'Swapping on Uniswap')
    : r.phase === 'arriving' ? `Bringing your ${b.symbol} into your private balance`
    : r.phase === 'landing' ? `Waiting for a block to take your ${b.symbol} in`
    : r.phase === 'returning' ? `Sending your ${a.symbol} back`
    : r.phase === 'back-arriving' ? `Bringing your ${a.symbol} back in` : `Waiting for a block to take your ${a.symbol} back in`;
  const notes = [];
  if (r.note) notes.push(esc(r.note));
  else if (price) notes.push(`The price moved past your minimum. The swap runs as soon as it comes back. If it has not by ${psClock(r.deadline)}, your ${a.symbol} returns to your private balance.`);
  else if (gas) notes.push('Gas is high on Ethereum right now. The swap runs by itself when it comes down.');
  else if (back) notes.push(`The swap did not run: the price stayed past your minimum, or Ethereum would not take it. Your ${a.symbol} is on its way back to your private balance.`);
  // The page is what brings the coin in from its one-time address, the one step no one else can make: until it is made the row says to keep the page (a
  // swap whose page was closed waits there, safe, until the page is opened again), and once it is made, that the page can go.
  const coming = back ? a.symbol : b.symbol;
  if (!r.note) notes.push(/landing$/.test(r.phase) ? 'You can close this page now. It shows as done here once its block lands.'
    : r.away === 'ready' && !r.busy ? `You can close this page now: the relay brings your ${coming} in when it arrives. If gas spikes, it waits safely until you come back.`
    : r.away === 'making' ? `Keep Starfish open a moment while this page gets your ${coming} deposit ready${r.of ? ` (${r.made} of ${r.of})` : ''}. Then you can close it.`
    : `Keep Starfish open, or come back to it later: your ${coming} is brought in while this page is open.`);
  // the last resort, when the relay cannot: the person's own wallet, asked first (`psFinish`)
  if (r.ask === 'takeback') notes.push(`Your connected wallet can send it back now: it pays the gas, and its address shows on Ethereum as the sender. <button type="button" class="sfc-mini" data-ps-ask="${id}" data-act="takeback">Send it back with my wallet</button>`);
  else if (r.ask) notes.push(`${r.ask === 'run' ? 'The relay has not run this swap.' : 'The relay has not sent this one back.'} Your connected wallet can: it pays the gas, and its address shows on Ethereum as the sender. <button type="button" class="sfc-mini" data-ps-ask="${id}" data-act="${r.ask}">${r.ask === 'run' ? 'Run it from my wallet' : 'Take it back with my wallet'}</button>`);
  return { head, steps, prog: { leg: { name: r.phase, at: psSince(r), say, held: price || gas || !!r.ask || !!r.note } }, more: notes.map((x) => `<p data-calm>${x}</p>`).join('') };
}
// The last resort: a swap the relay has not run, or has not sent back after its time, finished from the connected wallet. Asked first: that wallet shows on Ethereum.
async function psFinish(escrow, act) {
  const r = psOn(), row = r?.rows().find((x) => String(x.escrow).replace(/[^\w]/g, '') === escrow);
  if (!r || !row || S.busy) return;
  const yes = await askYes(act === 'takeback'
    ? 'Send this deposit back with your connected wallet?\n\nNo block has taken it. Your wallet sends one transaction and pays its gas, so its address shows on Ethereum as the sender. The coin goes to its one-time address, and from there back into your private balance.'
    : act === 'refund'
    ? 'Take this swap back with your connected wallet?\n\nIts time ran out and the relay has not sent it back. Your wallet sends one transaction and pays its gas, so its address shows on Ethereum as the sender. The coin still goes to its one-time address, and from there back into your private balance.'
    : 'Run this swap with your connected wallet?\n\nThe relay has not run it. Your wallet sends one transaction and pays its gas, so its address shows on Ethereum as the one that ran the swap. It goes out in the open, where others can trade around it, so the swap may pay as little as its minimum, never less. What it buys still goes to its one-time address, and from there into your private balance.', { ok: act === 'takeback' ? 'Send it back' : act === 'refund' ? 'Take it back' : 'Run it' });
  if (!yes || S.busy) return;
  S.busy = true; paint();
  try {
    say('Confirm in your wallet.');
    const done = await r.finish(row.escrow, act === 'takeback' || act === 'refund' ? act : 'run', () => say('Sent. Waiting for Ethereum to confirm it\u2026'));
    say(done?.outcome === 'mined' ? 'Done. It is on its way into your private balance.' : 'Sent. It goes on from here once Ethereum confirms it.');
  } catch (e) { say(plain(e), { bad: true }); }
  finally { S.busy = false; paint(); psKick(); }
}
// A swap's row is dismissed once it is over: its record stays with the wallet, and the wallet's own rows for its legs go with it.
async function psDismiss(id) {
  const r = psOn(), row = r?.rows().find((x) => String(x.escrow).replace(/[^\w]/g, '') === id), w = wallet();
  if (!r || !row) throw new Error('That swap is not shown here.');
  await r.dismiss(row.escrow);
  for (const leg of [row.exitId, row.inId, row.backId]) if (leg) await Promise.resolve(w?.dismiss(leg)).catch(() => {});
}
// "Find a swap that did not arrive": a browser that kept nothing of a swap (another device, cleared storage) finds its coin again from the keys alone, at the
// one-time addresses the wallet gives, and brings it in.
let psFinding = false;
async function psFind() {
  if (psFinding) return;
  psFinding = true; say('Looking on Ethereum for this wallet\u2019s swaps and its one-time swap addresses. This can take a minute.');
  try {
    const r = await psWake(true), { found = [], again = 0 } = r ? await r.scan() : {};
    const list = (rows) => rows.map((x) => `${about(x.held / PS_UNIT)} ${psCoin(x.asset).symbol}`).join(' and ');
    const brought = found.filter((x) => x.brought), left = found.filter((x) => !x.brought);
    // (a swap still on its way, found again from Ethereum: it has its row from here on, and goes on by itself)
    const going = again ? `Found ${again === 1 ? 'a swap that is' : `${again} swaps that are`} still on the way: ${again === 1 ? 'it goes' : 'they go'} on from here, in your activity. ` : '';
    say(!found.length ? going || 'Nothing from a swap is waiting on Ethereum for this wallet.'
      : going + (brought.length ? `Found ${list(brought)}. It is on its way into your private balance.${left.length ? ` ${list(left)} is too little to be worth the fee to bring in right now.` : ''}`
        : left.every((x) => x.small) ? `Found ${list(left)}: too little to be worth the fee to bring in at this gas price. It stays where it is.` : `Found ${list(left)}, but it could not be brought in just now. Try again in a minute.`));
  } catch (e) { say(plain(e), { bad: true }); }
  finally { psFinding = false; balances(); }
}

// the page's headline, for someone who followed a link about their Tornado Cash note
function tornadoHead() {
  const tag = document.querySelector('p.tag'), lede = document.querySelector('p.root');
  if (tag) tag.replaceChildren(...['Your Tornado ETH, private.', 'And earning.'].flatMap((t, i) => { const e = document.createElement('span'); e.textContent = t; return i ? [' ', e] : [e]; }));
  if (lede) lede.textContent = 'Move a Tornado Cash note into Starfish with no ETH for gas. Every block is proved with hash-based STARKs, and your private ETH earns from every spend on the chain.';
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
    (tornadoLoad ||= import('/starfish/wallet/tornado.js?cb=90cc7e8b')).then((m) => {
      if (moving() && S.move === 'tornado') m.mountTornado($('sfc-tornado'), { wallet, address: () => S.address, provider: () => S.provider, connect: () => go(), landed: () => balances() });
    }, () => { tornadoLoad = null; say('This could not be loaded. Check your connection and try again.', { bad: true }); });
    return;
  }
  (moveLoad ||= import('/starfish/wallet/move.js?cb=c88994bc')).then((m) => {
    if (!moving()) return;
    m.mountMove(panel, {
      wallet, address: () => S.address, provider: () => S.provider, amount: moveAmount,
      connect: () => go(),
      read: (to, data) => load().then((l) => l.read(to, data)),
      rpc: (method, params) => load().then((l) => l.rpc(method, params)),
      sendTx: async ({ to, data }) => (await onEthereum(S.provider)).request({ method: 'eth_sendTransaction', params: [{ from: S.address, to, data }] }),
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
  (giftLoad ||= import('/starfish/wallet/gift-ui.js?cb=11e58061')).then((m) => {
    if (!gifting()) return;
    if (S.gift === 'claim') m.mountClaimGift(panel, giftEnv(), location.hash); else m.mountMakeGift(panel, giftEnv());
  }, () => { giftLoad = null; say('This could not be loaded. Check your connection and try again.', { bad: true }); });
}
// Receive, with the wallet open: the wallet's own tacit2 address (tacit2-id.js), worked out in this tab from the wallet the card configured (chain 1, the
// beta's landing contract), with nothing sent or stored; and the line for the deposit box, which takes the asset from any wallet or exchange.
const HERE = V2_ALPHA ? null : { name: 'Starfish beta', chainId: 1, chain: V2_CONTRACTS.chain };
const TACIT2_NOTE = 'For people already on Starfish or Tacit. They pay it privately, with no public Ethereum address in the payment.';
const inboxLine = (symbol) => `For ${symbol} from any wallet or exchange: press Show my address.`;
const WORDS = { deposit: 'Private money that earns', send: 'Pay anyone in private', swap: 'One coin for another, in private', withdraw: 'To any Ethereum address', receive: 'Get paid in private' };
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
  card.querySelectorAll('[data-smode]').forEach((x) => x.setAttribute('aria-pressed', String((x.dataset.smode === 'in') === paySide())));
  $('sfc-amt-label').classList.toggle('vh', sides);
  $('sfc-amt-label').textContent = sides ? (paySide() ? 'You pay' : 'You get') : swapping() ? 'You get' : 'You deposit';
  if (sp) priceStable();
}
// An address that belongs on the other tab is said as soon as it is in the field, with the way there: an Ethereum address is paid by a withdrawal, a Starfish address by a
// private send. Pressed, it goes there with the address and the amount as typed.
const flipTo = () => {
  if (S.tab !== 'send' && S.tab !== 'withdraw') return null;
  const { kind } = classifyRecipient($('sfc-to').value);
  return S.tab === 'send' && kind === 'ethereum' ? 'withdraw' : S.tab === 'withdraw' && /^v2-/.test(kind) ? 'send' : null;
};
function paintFlip() {
  const to = flipTo();
  $('sfc-flip').hidden = !to;
  if (!to) return;
  $('sfc-flip-say').textContent = to === 'withdraw' ? 'An 0x address is paid publicly.' : 'A Starfish address is paid privately.';
  $('sfc-flip-go').textContent = to === 'withdraw' ? 'Withdraw to it' : 'Send to it';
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
  else { $('sfc-stable-mode').hidden = true; $('sfc-amt-label').classList.remove('vh'); $('sfc-amt-label').textContent = { send: 'You send', swap: 'You swap', withdraw: 'You withdraw', receive: 'You receive' }[t]; }
  // Swap: the three coins that trade against each other, and the one to swap into
  $('sfc-coins').toggleAttribute('data-swap', t === 'swap');
  $('sfc-ps').hidden = t !== 'swap';
  if (t === 'swap') paintPs();
  $('sfc-unit').textContent = unit().symbol; setCoin('sfc-coin-use', unit().key); $('sfc-tile').dataset.coin = unit().key;
  $('sfc-tile').hidden = t === 'receive';
  const len = $('sfc-amt').value.length;
  $('sfc-amt').dataset.len = len > 11 ? 'longer' : len > 6 ? 'long' : '';
  $('sfc-to-row').hidden = t === 'deposit' || t === 'receive' || t === 'swap';
  const b = box();
  $('sfc-box').hidden = !(t === 'receive' && S.root && b);
  $('sfc-box-self').hidden = !(b && b.units);
  $('sfc-box-find').hidden = !(b && b.units === 0n);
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
  paintFlip();
  const outs = t === 'withdraw' && (S.asset.id === 3 || S.asset.id === 4 || anyKeys(S.asset.id).length > 0) && V2_CONTRACTS.calls;
  $('sfc-out').hidden = !outs;
  if (outs) {
    // DAI goes out as itself, a stablecoin or ETH; wstETH as itself or ETH; with the helper deployed, any of the three goes out as other tokens too
    const id = S.asset.id, more = anyKeys(id), has = (k) => k === '' || more.includes(k) || (id === 3 ? !['wbtc', 'other'].includes(k) : id === 4 && k === 'eth');
    if (!has(S.outStable || '')) S.outStable = null;
    for (const o of $('sfc-out-menu').children) { o.hidden = !has(o.dataset.out); o.setAttribute('aria-selected', String((o.dataset.out || null) === S.outStable)); }
    const pick = anyPick();
    const as = pick ? { key: ANY_OUT[pick.key] ? pick.key : 'any', symbol: pick.key === 'other' && !pick.token ? 'Another token' : pick.symbol }
      : STABLE_PAY.find((p) => p.key === S.outStable) || (S.outStable === 'eth' ? assetOf('eth') : S.asset);
    $('sfc-same').textContent = S.asset.symbol; setCoin('sfc-same-use', S.asset.key);
    $('sfc-out-name').textContent = as.symbol; setCoin('sfc-out-use', as.key);
  }
  $('sfc-any').hidden = !(outs && anyPick() && S.outStable === 'other');
  priceOut();
  priceAny();
  priceBox();
  paintSwaps();
  $('sfc-mine').hidden = !S.address;
  $('sfc-who').textContent = S.address ? short(S.address) : '';
  const go = $('sfc-go');
  go.disabled = S.busy || (S.opening && !S.root);
  $('sfc-direct').hidden = !(S.root && directOn());
  $('sfc-direct').disabled = S.busy || !!(S.root && (capStop() || shortStop() || feeStop()));
  go.textContent = !S.root ? (S.opening || S.busy ? 'Opening…' : S.address ? 'Sign to open' : 'Connect wallet') : S.busy && S.flight?.button ? S.flight.button : t === 'deposit' ? 'Deposit' : t === 'send' ? 'Send privately' : t === 'swap' ? (S.busy ? 'Starting your swap\u2026' : `Swap to ${psCoin(psTo()).symbol}`) : t === 'withdraw' ? 'Withdraw' : !b ? 'Show my address' : b.units ? 'Complete' : 'Check for payment';
  const stop = S.root && !S.busy ? capStop() || shortStop() || feeStop() || psStop() || anyStop() : null;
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
  el.hidden = !(S.root && (S.tab === 'send' || S.tab === 'withdraw' || S.tab === 'swap') && offersCombine(S.view?.noteCounts, id));
  if (el.hidden) return;
  $('sfc-combine-n').textContent = `${n} ${S.asset.symbol} notes: ${notesSplit(S.view?.noteSplit?.[id]).split}. One payment uses up to two.`;
  const b = el.querySelector('button');
  b.dataset.combine = String(id); b.disabled = S.busy; b.textContent = COMBINE_LABEL;
}
// Merges the two largest notes of one asset into one, on a click and nowhere else: with more notes left the control stays and the next click takes the next pair.
async function combineNotes(id) {
  if (S.busy || !S.root) return;
  const w = wallet(), a = V2_ASSETS.find((x) => x.id === Number(id));
  if (!w || !a) return;
  S.busy = true; S.lock = true; say(''); paint();
  const mine = ++flow;
  let flowDone = false;
  const free = () => { if (flowDone || mine !== flow) return; flowDone = true; S.busy = false; S.lock = false; paint(); };
  try {
    const onStage = (stage, info = {}) => {
      if (flowDone || mine !== flow) return;
      if (stage === 'warning') say(info.message, { bad: true });
      else if (stage === 'restarting') say('The leader is restarting. Nothing has been sent yet: this waits for it and tries again.');
      else if (stage === 'proof') say(info.fits === false ? 'Proving again…' : 'Proved. Sending…');
      else if (stage === 'accepted') { say('Sent. Your notes are combined once its block lands.'); free(); balances(); }
      else if (stage === 'landed') balances();
    };
    say('Proving on this device…');
    await new Promise((ok) => setTimeout(ok, 30));
    await w.pending?.().catch(() => {});
    await w.combine(a.id, { onStage, confirm: confirmSpend });
    if (mine !== flow) return;
    balances();
  } catch (e) {
    if (mine !== flow) return;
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
    const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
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
// A withdrawal to an Ethereum address that runs code says what that can mean first (code-note.js): ETH the address does not take is held by the Starfish
// contract for it (the Withdraw tab then lists it, `owedFetch`), and what a swap pays reaches it whatever its code does.
async function confirmSpend(info) {
  const exits = (info?.kind === 'send' && info.exit && info.asset === 'ETH') || info?.kind === 'exit-and-call';
  // (a private swap pays a one-time address of this wallet's own keys: there is no recipient whose code could matter)
  if (!exits || info.back) return confirmText(info);
  const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
  // (the read names who is paid: through the private route or not at all)
  return confirmText(await withCodeNote(info, (a) => jsonRpc(URLS, walletRpcFetch(1, { sensitive: () => true }))('eth_getCode', [a, 'latest']), { note: CARD_CODE_NOTE, ran: (a) => { S.owedWatch = [...new Set([...S.owedWatch, String(a).toLowerCase()])].slice(-8); } }));
}
function confirmText(info) {
  const v = (units) => `${formatValue(BigInt(units))} ${info.asset}`;
  if (info.kind === 'exit-and-call' && info.back && info.swap) return askYes(psConfirm(info, v), { ok: 'Swap' });
  if (info.kind === 'exit-and-call' && info.swap?.key === 'any') {
    const c = (raw) => tokenAmount(raw, info.swap.decimals), s = info.swap.symbol;
    return askYes([`Withdraw ${v(info.amount)} and receive ${s}`, `Token contract: ${info.swap.token}`, `Paid to ${info.name ? `${info.name} (${info.to})` : info.to}.`, ...(info.fee != null ? [`Fee: ${v(info.fee)}, on top of the amount.`] : []), `At least ${c(info.swap.floor)} ${s}; ${info.asset === 'TAC' || String(info.swap.token).toLowerCase() === '0xa1313eb9f3a445606d9583bcac3ebeb56a858279' ? 'the TAC pool and Uniswap quote' : 'Uniswap quotes'} ${c(info.swap.quoted)} now.`, '',
      'The relay runs the swap once the block has landed: you can close the page. If it has not run in 2 hours, your coin goes to that address instead.', 'This swap is public on Ethereum.', ...(info.codeNote ? ['', info.codeNote] : []), '', 'Continue?'].join('\n'), { ok: 'Swap' });
  }
  if (info.kind === 'exit-and-call' && info.swap) {
    const p = [ETH_FROM_DAI, ETH_FROM_WSTETH, ...STABLE_PAY].find((x) => x.key === info.swap.key), c = (raw) => (Number(raw) / 10 ** p.decimals).toLocaleString('en-US', { maximumFractionDigits: 4 });
    return askYes([`Withdraw ${v(info.amount)} and swap it to ${p.symbol}`, `About ${v(info.exitProceeds)} exits to a swap escrow, after the 0.1% exit fee.`, ...(info.fee != null ? [`Fee: ${v(info.fee)}, on top of the amount.`] : []), `The swap pays at least ${c(info.swap.floor)} ${p.symbol} (quoted ${c(info.swap.quoted)}) to ${info.name ? `${info.name} (${info.to})` : info.to}.`, `Any ${info.asset} left over, or all of it if the swap is never run, goes to ${info.refund} as ${info.asset}.`, '', 'This swap is public on Ethereum. The ordinary withdrawal is the one that stays private.', 'After the block lands, press Finish swap to run it from your wallet.', ...(info.codeNote ? ['', info.codeNote] : []), '', 'Continue?'].join('\n'));
  }
  // (what the relay takes out of a deposit box for completing it, in value units)
  const box = info.kind === 'complete-box', relay = box ? (BigInt(info.tip || 0) + PS_UNIT - 1n) / PS_UNIT : 0n;
  if ((info.kind === 'deposit' || box) && !info.note) {
    const shown = feeShown(S.fee?.assets?.find((x) => Number(x.asset) === landing().id), 'deposit'), near = (now, seen) => seen != null && BigInt(now) <= seen + seen / 10n + 1n;
    if (near(info.fee, shown) && (!relay || near(relay, boxTip()))) return true;
  }
  if (info.kind === 'combine') return askYes([`Combine your ${info.notes > 2 ? 'two largest ' : ''}${info.asset} notes into one`, `New note: about ${v(info.amount)}`, `Fee: ${v(info.fee)}`, `Notes: ${info.notes} \u2192 ${info.after}`, '', 'Continue?'].join('\n'));
  const lines = [box ? `Complete your deposit of ${v(info.amount)}` : info.kind === 'deposit' ? `Deposit ${v(info.amount)}` : info.exit ? `Withdraw ${v(info.amount)} to Ethereum` : `Send ${v(info.amount)} privately`];
  if (info.exit && info.exitProceeds != null) lines.push(`About ${v(info.exitProceeds)} lands on Ethereum, after the 0.1% exit fee.`);      // exitProceeds is what the contract pays out, already net of that fee
  // (a fee that is 1% or more of the amount is said as a share of it)
  const part = info.fee != null && info.amount != null ? feeShare(info.fee, info.amount) : '';
  lines.push(`Fee: ${v(info.fee)}${part ? ` (${part} of the amount)` : ''}`);
  if (relay) lines.push(`The relay that sends it takes ${v(relay)} more out of your box.`);
  if (info.kind === 'send') lines.push(`From your private balance: about ${v(BigInt(info.amount) + BigInt(info.fee))}`);
  if (info.recipient) lines.push(info.name ? `To: ${info.name}\n${info.recipient}` : `To: ${info.recipient}`);
  if (info.self) lines.push('', `This is your own private address. The ${info.asset} stays private and you pay the fee. To get it into your wallet, use Withdraw.`);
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
  if (!p || !S.address) throw new Error('Connect an Ethereum wallet first.');
  const there = async () => BigInt(await p.request({ method: 'eth_chainId' })) === 1n;
  if (!(await there())) {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
    if (!(await there())) throw new Error('Switch your wallet to Ethereum, then try again. Nothing was sent.');      // (a wallet can answer the switch without making it)
  }
  return p;
}

// What a failure says on the card. Messages that are already plain pass through.
function plain(e) {
  if (e?.code === 4001 || e?.code === 'ACTION_REJECTED') return 'Cancelled. Nothing was sent.';
  const m = String(e?.message || e);
  if (e?.code === -32002 || /already pending/i.test(m)) return 'Your wallet already has a request open. Finish it there, then press again.';
  if (/not enough in two notes/i.test(m)) return 'One payment draws on up to two notes, and no two cover this amount and its fee. Try a smaller amount.';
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
// A refusal that is about one field carries it, and the cursor goes there once it is said.
const inField = (id, text) => Object.assign(new Error(text), { field: id });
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
function directOn() { return !S.move && directAvailable({ mode: (S.tab === 'send' || S.tab === 'withdraw') && !stableOutPick() && !anyPick() ? 'send' : S.tab, alpha: V2_ALPHA, frozen: S.frozen === true }); }
// The account behind the card left or changed: what was under way belongs to it. That run goes on unheard (`flow`), and the card is free again, so a
// prompt the wallet never answers cannot keep it locked.
function letGo() {
  flow++; holding = false;
  S.busy = false; S.lock = false; S.opening = false; S.taking = null;
  S.address = null; S.provider = null; S.root = null; S.balances = null; S.last = null; S.view = null; S.flight = null; S.flights = []; S.boxes = {}; S.owed = []; S.owedWatch = []; S.held = []; S.swaps = [];
  swapsAt = 0; owedAt = 0; owedRead.clear(); S.boxQ = null; seenText = '';
  clearReadNote(); say('');
  ps = null; psFor = null; S.psQ = null; psSeen.clear();   // (a swap under way is the wallet's own record: it goes on when that wallet opens again)
  paint();
}
async function go(direct = false) {
  if (S.busy || (S.opening && !S.root)) return;
  S.busy = true; say(''); paint();
  const mine = ++flow;
  holding = true;
  let flowDone = false, fl = null, psNote = null;
  const free = () => { if (flowDone || mine !== flow) return; flowDone = true; S.busy = false; S.lock = false; if (S.flight === fl) S.flight = null; paint(); holding = false; };
  try {
    if (!S.root) { await connect(); return; }
    S.lock = true;   // the tab and the token stay as they are until this is sent or has failed: the confirmation reads them
    const t = S.tab;
    if (t === 'receive') { await goReceive(); return; }
    let amount = typed();
    if (!amount) throw inField('sfc-amt', amountError());
    const to = $('sfc-to').value.trim();
    if (t === 'withdraw' && !to) throw inField('sfc-to', 'Enter the Ethereum address or name to withdraw to.');
    // a .wei, .gwei or .eth name stands for the Ethereum address it points to: the wallet reads it, and the confirmation shows both
    if (t === 'withdraw' && classifyRecipient(to).kind !== 'ethereum' && !PAYS_NAME.test(to)) throw inField('sfc-to', 'Enter an Ethereum (0x) address, or a .wei, .gwei or .eth name.');
    if (t === 'send' && !/^v2-/.test(classifyRecipient(to).kind) && !PAYS_NAME.test(to)) throw inField('sfc-to', classifyRecipient(to).kind === 'ethereum' ? 'Use Withdraw to pay an Ethereum address.' : 'Enter a .wei name or a tacit2: address.');
    const w = wallet();
    // a coin a swap bought is being brought in right now (a proof is being made on this device): this one waits its turn
    for (let i = 0; psOn()?.busy() && i < 360 && mine === flow; i++) { if (!i) say('Finishing a step of your swap first\u2026'); await new Promise((ok) => setTimeout(ok, 500)); }
    if (mine !== flow) return;
    // the fee moves with gas: a Max send or withdraw is held to the most that goes now, so a fee that rose since Max was pressed does not refuse it
    if (t !== 'deposit' && maxedNow()) {
      const m = await Promise.resolve(w.sendable?.(S.asset.id)).catch(() => null);
      if (mine !== flow) return;
      if (m && !m.partial && m.send > 0n && m.send < amount) amount = m.send;
    }
    // "Skip leaders": a send or a withdraw to an address (not a swap out), on a chain that takes forced entries
    if (direct === true && !directOn()) throw new Error('A direct post is for a send or a withdraw.');
    if (direct === true && (await w.frozen?.().catch(() => false)) === true) { S.frozen = true; throw new Error('The chain is frozen, so no spend can be posted to it. The emergency exit under Private balances pays out your balance.'); }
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
    if (sp) kind = 'stable-swap';
    // Swap: the relay's terms for running it are read now (they are part of what is proven), and the runner that carries it through is made ready
    const swap = t === 'swap' ? { to: psTo(), lib: await psLib(), escrow: null, quoted: null } : null;
    if (swap) {
      if (!PS_COINS.includes(id) || !PS_COINS.includes(swap.to) || swap.to === id) throw new Error('Pick two different coins to swap. Nothing was sent.');
      say('Getting your swap ready\u2026');
      swap.keeper = await swap.lib.swapQuote(id, swap.to);
      await psWake(true);
      if (mine !== flow) return;
      psNote = (mark) => { if (swap.escrow && !swap.taken) Promise.resolve(w.swapMark(swap.escrow, mark)).then(psKick, psKick); };
    }
    if (sp && S.stable?.key === stableKey() && S.stable.thin != null) throw new Error(`The ${sp.symbol} pool is too thin for this amount. Use USDC or USDT for more. Nothing was sent.`);
    const onStage = (stage, info = {}) => {
      // (the wallet goes on asking about a spend after the form is free again: when it says the block has landed, the card reads at once, not at its next look)
      if (stage === 'landed') { balances(); return; }
      // a swap's row is its own from the moment the leader has the spend that takes the coin out: the wallet's record of it notes that spend and what was said would land
      if (stage === 'accepted' && swap?.escrow && info.id != null) {
        const est = swap.quoted != null ? psLands(swap.tip, swap.quoted, swap.to) : null;
        swap.taken = true;
        Promise.resolve(w.swapMark(swap.escrow, { exitId: String(info.id), unsent: false, ...(est ? { est: String(est) } : {}) })).then(psKick, psKick);
      }
      if (flowDone || mine !== flow) return;
      if (stage === 'warning') say(info.message, { bad: true });
      else if (stage === 'restarting') {
        say(info.before ? 'The leader is restarting. Nothing has been sent yet: this waits for it and tries again.' : 'The leader is restarting. Your deposit is safe on Ethereum and will be resent automatically.');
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
        say(sp ? `Sign for ${S.stableIn ? 'exactly' : 'up to'} ${payText(info.amount, sp)} ${sp.symbol} in your wallet.` : `Sign for exactly ${formatValue(BigInt(info.amount))} DAI in your wallet.`);
        stepTo('Wallet', 'Sign in your wallet', 'Sign in your wallet\u2026');
      }
      else if (stage === 'proof') {
        const permit = t === 'deposit' && id !== 1 && id !== 3 && !kind;
        say(info.fits === false ? 'Proving again…' : direct === true ? 'Proved. Confirm posting it to Ethereum.' : t !== 'deposit' ? 'Proved. Sending…' : id === 3 ? 'Proved. Checking your DAI…' : permit ? `Proved. Sign the ${assetOf(S.asset.key).symbol} permit in your wallet.` : 'Proved. Confirm in your wallet.');
        if (info.fits === false) stepTo('Proof', 'Proving again', 'Proving\u2026');
        else stepTo('Wallet', permit ? `Sign the ${assetOf(S.asset.key).symbol} permit in your wallet` : 'Proved. Getting the transaction ready', permit ? 'Sign in your wallet\u2026' : 'Check your wallet\u2026');
      }
      else if (stage === 'accepted') {
        say(t === 'deposit' ? 'Deposit sent. You can close this page.' : t === 'send' ? 'Sent. It shows as done here once its block lands.' : swap ? `Swap started. Nothing more to press: your ${psCoin(swap.to).symbol} arrives in ${psWait()}. ${S.psAway ? 'Keep Starfish open until the swap below says you can close it.' : 'Keep Starfish open, or come back to it later.'}` : stableOutPick() ? 'Withdrawal sent. When its block lands, press Finish swap below to get your coin.' : 'Withdrawal sent. It shows as done here once its block lands.');
        if (stableOutPick()) setTimeout(paintSwaps, 800);
        // (a deposit's amount went, and its coins flew, when its transaction went out)
        if (!fl?.sent) { $('sfc-amt').value = ''; if (t === 'deposit') cheer(); }
        if (fl) { fl.mined = true; settleFlights(S.view?.rows || []); }
        free();
        balances();
      }
    };
    say('Proving on this device…');
    await new Promise((ok) => setTimeout(ok, 30));
    // A spend that landed after the wallet stopped waiting for it is still on record as pending, and would hold up this one.
    if (t !== 'deposit') await w.pending?.().catch(() => {});
    const options = { kind, onStage, confirm: confirmSpend, ...(direct === true ? { direct: true } : {}) };
    if (t === 'withdraw') options.ethereum = true;   // a name typed here stands for the Ethereum address it points to
    // what the wallet asks before it proves a deposit carries the exact figure that will land (`lands`): its row shows that one from here on. The answer is `confirmSpend`'s, as before.
    if (fl) options.confirm = (info) => { if (/^\d+$/.test(String(info?.lands ?? ''))) { fl.units = BigInt(info.lands); paintActs(); } return confirmSpend(info); };
    if (sp) { options.payToken = sp.key; if (S.stableIn) options.payExact = stablePaid(); }
    const so = stableOutPick(), other = anyPick();
    if (other) {
      if (!other.token) throw new Error('Paste the address of the token to receive. Nothing was sent.');
      const lib = await psLib(), terms = await lib.swapQuoteAny(id);
      if (terms.helper !== String(V2_CONTRACTS.liveRoute).toLowerCase()) throw new Error('The relay names another swap contract than this page does. Reload the page. Nothing was sent.');
      // (the fee to run it, asked again at the press: one that has doubled since it was shown is not signed for unseen)
      if (S.anyQ?.bounty && terms.bounty > 2n * S.anyQ.bounty) { S.anyQ = null; priceAny(); throw new Error('The fee to run this swap went up while you were reading. Nothing was sent: check the new figures and press again.'); }
      options.keeper = { relay: terms.relay, bounty: String(terms.bounty) };
      options.handOver = async ({ intent }) => { await lib.swapHand(intent); };
    }
    if (swap) {
      // (what the wallet asks before it proves carries the quote the swap is held to: the row's estimate is worked out from that one)
      const seen = S.psQ?.pair === `${id}>${swap.to}` && !S.psQ.down ? S.psQ : null;
      swap.tip = seen ? seen.tip : 0n;
      // the relay's fee for running it is asked again at the press: one that has doubled since the figures on the page were read is not signed for unseen
      if (seen?.bounty && swap.keeper.bounty > 2n * BigInt(seen.bounty)) { S.psQ = null; pricePs(); throw new Error('The fee to run this swap went up while you were reading. Nothing was sent: check the new figures and press Swap again.'); }
      // (the relay's tips for bringing a coin in, as shown: what it asks when the coin arrives is held to these)
      if (seen?.tip) options.tip = String(seen.tip);
      if (seen?.tipBack) options.tipBack = String(seen.tipBack);
      options.confirm = (info) => { if (/^\d+$/.test(String(info?.swap?.quoted ?? ''))) swap.quoted = BigInt(info.swap.quoted); return confirmSpend(info); };
      options.keeper = { relay: swap.keeper.relay, bounty: String(swap.keeper.bounty), arrive: swap.keeper.arrive };
      S.psAway = !!swap.keeper.arrive;
      // the relay takes the swap before the spend is sent: if it refuses, nothing leaves
      options.handOver = async ({ intent, escrow, seal }) => { await swap.lib.swapHand(intent, seal); swap.escrow = escrow; };
    }
    const r = t === 'deposit' ? await w.deposit(id, amount, options) : swap ? await w.swapPrivate(id, amount, swap.to, options) : other ? await w.exitToAny(id, amount, other, to, options) : so ? await w.exitToStable(amount, so.key, to, { ...options, publishIntent }) : await w.send(id, amount, to, options);
    if (r?.direct) {
      if (mine !== flow) return;
      // proven and saved on this device, no leader asked: the same `force` call as "Send it yourself", after a confirm that states the cost
      await w.force(r.payload, { direct: true, confirmPost: (info) => askYes(directConfirmText(info)) });
      if (mine !== flow) return;
      say('Posted to Ethereum. A block must now take it. It shows as done here once its block lands.');
      $('sfc-amt').value = '';
      free(); balances();
      return;
    }
    if (so && r && r.published === false) w.exportIntents().then(saveSwapsFile).catch(() => {});   // kept here only: a backup file is the other copy
    if (mine !== flow) return;
    if (r?.receipt?.status === 'refused') say('The node refused this. Check it before trying again.', { bad: true, wallet: true });
    else if (r?.receipt?.status === 'landed') say('');
    balances();
  } catch (e) {
    // a deposit that did not get as far as Ethereum running it has no row: nothing moved (one that went out and was refused gives the typed amount back to the form)
    if (fl && !fl.mined) {
      S.flights = S.flights.filter((f) => f !== fl);
      if (fl.sent && mine === flow && !$('sfc-amt').value) $('sfc-amt').value = fl.typed;
    }
    // no leader answered for it, so it may be on its way: its row says so and follows it from here (a swap's row follows the spend it waits for), and the form is emptied
    // (the same when the wallet app never said whether it posted it)
    if (e?.unanswered || (e?.unsure && direct === true)) {
      if (e.id) psNote?.({ exitId: String(e.id), unsent: false });
      if (mine === flow) { $('sfc-amt').value = ''; say(plain(e), { bad: true }); free(); }
      paint(); balances();
      return;
    }
    // a swap whose spend the leader refused when it was posted: its record is kept, and its row says it did not start unless Ethereum comes to hold its coin
    psNote?.({ unsent: true });
    if (mine !== flow) { paint(); return; }
    // "no two notes cover this" with more than two notes held: the fix is one click away
    const offer = errorOffersCombine(e, S.view?.noteCounts, S.asset.id);
    say(offer ? coverError(noteCount(S.asset.id)) : plain(e), { bad: true, combine: offer ? S.asset.id : null, pair: !!e?.pair });
    if (e?.field) { free(); $(e.field).focus({ preventScroll: true }); }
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
    const tab = e.target.closest('[data-tab]'), chip = e.target.closest('[data-asset]');
    const pay = e.target.closest('[data-pay]'), smode = e.target.closest('[data-smode]'), tip = e.target.closest('[data-tip]'), was = unit().key;
    // an amount typed in one coin is not carried over to another
    const settle = () => { if (unit().key !== was) $('sfc-amt').value = ''; if (!S.busy) say(''); paint(); };
    if (tip) { toldOf = toldOf === tip.dataset.tip ? '' : tip.dataset.tip; paintLine(); }
    const gone = e.target.closest('[data-dismiss]');
    if (e.target.closest('#sfc-who') && S.root) whenYes(askYes(keptRefused() ? KEPT_LEAVE : 'Disconnect this wallet from Starfish on this device?', { ok: 'Disconnect', danger: true }), () => { if (S.root) { forget(); letGo(); } });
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
      if (!w) back(); else if (gone.dataset.dismiss.startsWith('ps:')) psDismiss(gone.dataset.dismiss.slice(3)).then(balances, back); else (async () => { for (const id of gone.dataset.dismiss.split(' ')) await w.dismiss(id); })().then(balances, back);
    }
    if (S.lock && (tab || chip || pay || smode)) return;
    if (pay) { payWith(pay.dataset.pay === 'eth'); settle(); }
    if (smode) { const paid = smode.dataset.smode === 'in'; if (stablePay()) { if (S.stableIn !== paid) S.stable = null; S.stableIn = paid; } else payWith(true, !paid); settle(); }
    if (e.target.closest('#sfc-mine') && S.address && !S.lock) { $('sfc-to').value = S.address; say(''); }
    if (e.target.closest('#sfc-direct') && S.root && !S.busy && !S.lock) go(true);
    if (e.target.closest('#sfc-box-self') && box()?.units && !S.busy) { S.self = true; go().finally(() => { S.self = false; }); }
    if (e.target.closest('#sfc-box-find') && !S.lock) findBox();
    if (e.target.closest('#sfc-box-copy') && box()) navigator.clipboard?.writeText(box().address).then(() => { $('sfc-box-copy').textContent = 'Copied'; setTimeout(() => { $('sfc-box-copy').textContent = 'Copy'; }, 1500); });
    if (tab) {
      // (ETH on its way to being staked is held as wstETH on the other tabs)
      if (S.yield && tab.dataset.tab !== 'deposit') { S.asset = landing(); S.yield = false; }
      S.tab = tab.dataset.tab;
      if (S.tab !== 'deposit') S.payStable = null;
      if (S.tab !== 'withdraw') S.outStable = null;
      // Swap takes the three coins that trade against each other: from TAC it opens on one that is held
      if (S.tab === 'swap') { if (!PS_COINS.includes(S.asset.id)) S.move = false; if (!PS_COINS.includes(S.asset.id)) S.asset = psCoin(PS_COINS.find((id) => BigInt(S.balances?.[id] ?? 0) > 0n) ?? 1); psWake(true).catch(() => {}); }
      if (S.gift === 'make') S.gift = null;
      $('sfc-to').value = '';
      if (moving()) $('sfc-amt').value = '';   // (an amount typed on another tab is not the move's)
      settle();
    }
    if (e.target.closest('#sfc-flip-go') && !S.lock && flipTo()) {
      const to = $('sfc-to').value;
      card.querySelector(`[data-tab="${flipTo()}"]`).click();
      $('sfc-to').value = to; paint();
    }
    if (e.target.closest('#sfc-giftlink') && !S.lock) { S.gift = 'make'; say(''); paint(); }
    // a kept wallet the account could not open again: the Withdraw tab, as its own tab opens it, with the note left in place
    if (e.target.closest('[data-move-out]') && !S.lock) { S.tab = 'withdraw'; S.payStable = null; if (S.gift === 'make') S.gift = null; $('sfc-to').value = ''; paint(); $('sfc-to')?.focus(); }
    const outBtn = e.target.closest('[data-out]');
    if (outBtn && !S.lock) { S.outStable = outBtn.dataset.out || null; S.outQ = null; S.anyQ = null; say(''); paint(); if (S.outStable === 'other') $('sfc-any-in').focus(); }
    const owedBtn = e.target.closest('[data-owed]');
    if (owedBtn && !S.lock) { const [a, to] = owedBtn.dataset.owed.split(':'); sendOwed(Number(a), to); }
    const heldBtn = e.target.closest('[data-held]');
    if (heldBtn && !S.lock) takeHeld(Number(heldBtn.dataset.held));
    const swapBtn = e.target.closest('#sfc-swaps [data-swap]');
    if (swapBtn && !S.lock) runSwap(swapBtn.dataset.swap, swapBtn.dataset.act);
    // Swap: the coin to swap into, and the last resort of a swap the relay could not finish
    const psBtn = e.target.closest('#sfc-ps-menu [data-ps]');
    if (psBtn && !S.lock) { S.psTo = assetOf(psBtn.dataset.ps).id; say(''); paint(); }
    const psAsk = e.target.closest('[data-ps-ask]');
    if (psAsk && !S.lock && !S.busy) psFinish(psAsk.dataset.psAsk, psAsk.dataset.act);
    const againBtn = e.target.closest('[data-resend]'), takeBtn = e.target.closest('[data-reclaim]');
    if ((againBtn || takeBtn) && !S.lock && S.root && !(takeBtn && S.taking)) {
      const w = wallet(), id = (againBtn || takeBtn).dataset[againBtn ? 'resend' : 'reclaim'];
      (againBtn ? w.resend(id).then((r) => {
        if (r?.status !== 'restarting') return say('Resent. Waiting for the next block.');
        if (r.routeDown) return say('The private route is unavailable. Try “Resend now” again later.');
        say(id.startsWith('local:') ? 'The leader is still restarting. You can try “Resend now” again later.' : 'The leader is still restarting. It will be resent automatically.');
      }) : take(w, id))
        .catch((err) => say(plain(err), { bad: true })).finally(() => balances());
    }
    const toolBtn = e.target.closest('[data-swap-tool]');
    if (toolBtn && !S.lock) swapTool(toolBtn.dataset.swapTool);
    // a coin of the tray, or a way of paying that has its own (a stablecoin into DAI, TAC from V1, a Tornado Cash note)
    if (chip && !(chip.closest('#sfc-coins') && chip.dataset.asset === landing().key && !S.move)) {
      const k = chip.dataset.asset, sc = STABLE_PAY.find((p) => p.key === k), move = k === 'eth-tornado' ? 'tornado' : k === 'tac-v1';
      if (S.tab === 'swap' && assetOf(k).id === psTo()) S.psTo = S.asset.id;   // the coin that was being swapped into, picked as the one to swap: the two change places
      Object.assign(S, { move, asset: assetOf(sc ? 'dai' : move === 'tornado' ? 'eth' : move ? 'tac' : k), payStable: sc ? sc.key : null, payEth: false, payPicked: 0, yield: false, swap: null, stable: null, outStable: null, outQ: null });
      $('sfc-amt').value = '';
      settle();
    }
  });
  for (const sign of ['pointerover', 'pointerdown', 'focusin']) card.addEventListener(sign, warmCode, { once: true, passive: true });
  // the tabs and the coins move with the arrow keys, as their roles say
  card.addEventListener('keydown', (e) => {
    const on = e.target.closest('.sfc-tabs > button, .sfc-coins > button'), step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!on || !step || e.ctrlKey || e.metaKey || e.altKey) return;
    // (the Swap tab shows only the coins it swaps)
    const all = [...on.parentElement.children].filter((b) => S.tab !== 'swap' || !b.dataset.asset || PS_COINS.includes(assetOf(b.dataset.asset).id)), to = all[(all.indexOf(on) + step + all.length) % all.length];
    e.preventDefault(); to.focus(); to.click();
  });
  $('sfc-any-in')?.addEventListener('input', (e) => anyType(e.target.value.trim()));
  $('sfc-any-in')?.addEventListener('focus', (e) => { if (!e.target.value.trim()) anyType(''); });
  $('sfc-any-in')?.addEventListener('keydown', (e) => { if (e.key !== 'Enter' || $('sfc-any-hits').hidden) return; e.preventDefault(); const first = $('sfc-any-hits').querySelector('[data-token]'); if (first) anyChoose(first.dataset.token); });
  $('sfc-any-hits')?.addEventListener('click', (e) => { const b = e.target.closest('[data-token]'); if (b) anyChoose(b.dataset.token); });
  $('sfc-to')?.addEventListener('input', () => paintFlip());   // (nothing is asked about an address while it is typed)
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
    if (moving()) return;   // a move has buttons of its own: Enter in its field is not a press of the deposit button behind it
    if (S.root && !S.busy && (shortStop() || feeStop() || psStop() || anyStop())) { paint(); return; }
    go();
  });
  $('sfc-name')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); publishName(); } });
  window.addEventListener('tacit:evm-accounts', (e) => {
    const shown = (e.detail?.accounts || []).map((x) => String(x).toLowerCase()), a = shown[0];
    if (S.address && shown.includes(S.address)) return;                   // the wallet still shows the site this account, whichever it has in front
    // the wallet locked itself: closed here, and what is kept stays sealed until it unlocks. Another account, or a disconnect, lets it go.
    if (a && !S.address) { resume().catch(() => {}); return; }
    if (a || !stillConnected()) forget();
    letGo();
  });
  window.addEventListener('beforeunload', (e) => { if (S.lock) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.root && S.tab === 'deposit') { pubAt = 0; readPub(); }   // back from topping the wallet up: what it holds is read again at once
    if (document.hidden || Date.now() - readAt < 15_000) return; fee(); balances(); });
  rowMenu($('sfc-pick')); rowMenu($('sfc-out-pick')); rowMenu($('sfc-ps-pick'));
  // a link from the Tacit V1 balance opens the move, with its amount
  const asked = new URL(location.href).searchParams;
  // the amount of a link is after its #, the part a browser keeps to itself (an older link has it beside the rest)
  const askedAmt = [/^#amt=([^&]*)/.exec(location.hash)?.[1], asked.get('amt')].find((v) => /^\d{1,12}(\.\d{1,8})?$/.test(v || '')) || '';
  // a link from a name's page (wei.domains) fills in the name to be paid at; nothing is sent until Add is pressed
  const named = String(asked.get('name') || '').toLowerCase();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.g?wei$/.test(named) && named.length <= 80) $('sfc-name').value = named;
  if (moveOpen() && asked.get('move') === 'tac') {
    S.move = true; S.asset = assetOf('tac');
    moveAmount = askedAmt;
  }
  if (tornadoOpen() && asked.get('move') === 'tornado') { S.move = 'tornado'; S.asset = assetOf('eth'); tornadoHead(); }
  // a link that is about one asset (TAC's Shield) opens the card on it; a name that is none of the four leaves the first
  const want = V2_ASSETS.find((a) => a.key === String(asked.get('asset') || '').toLowerCase());
  if (want && !S.move) S.asset = want;
  // the landing's Shield hands over what was picked there: a stablecoin paid in (zapped into DAI) and an amount, to deposit
  const pay = STABLE_PAY.find((p) => p.key === String(asked.get('pay') || '').toLowerCase());
  if (pay && !S.move && zapOf(pay.key)) { S.payStable = pay.key; S.payEth = false; S.swap = null; S.stableIn = true; S.asset = assetOf('dai'); }
  const handed = S.move ? '' : askedAmt;
  if (handed) { S.tab = 'deposit'; $('sfc-amt').value = handed; }
  // and a link can open a tab (the landing's Send)
  if (!S.move && !handed && ['send', 'swap', 'withdraw', 'receive'].includes(asked.get('tab'))) { S.tab = asked.get('tab'); S.payStable = null; }
  // The front page's Send leaves who is paid, and how much, in this tab's storage: neither is for a link, which a server's log keeps. Taken once; nothing is sent until the button here is pressed.
  try {
    const from = JSON.parse(sessionStorage.getItem('tacit-starfish-send-v1') || 'null');
    sessionStorage.removeItem('tacit-starfish-send-v1');
    if (from && Date.now() - from.at < 600_000 && ['send', 'withdraw'].includes(S.tab) && from.asset === S.asset.key) {
      if (/^\d{1,12}(\.\d{1,8})?$/.test(from.amt || '')) $('sfc-amt').value = from.amt;
      if (typeof from.to === 'string' && from.to.length < 3000) $('sfc-to').value = from.to;
    }
  } catch { }
  if (S.tab === 'swap' && !PS_COINS.includes(S.asset.id)) S.asset = assetOf('eth');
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
  if (S.move || S.gift || $('sfc-name').value) requestAnimationFrame(() => card.scrollIntoView({ block: 'start' }));   // a link that is about something here opens on it, not on the page above
  resume().catch(() => {});
  fee();
  rate().then(paintSoon, () => {});
  tacSwitch();
  setInterval(() => { if (document.hidden) return; fee(); balances(); swapsFetch(); if (S.tab === 'receive') readBox().catch(() => {}); }, 60_000);
  setInterval(() => { if (!document.hidden && S.root && S.tab === 'deposit' && shortStop()) readPub(); }, 5_000);   // (readPub keeps its own pace)
  setInterval(() => { if (!document.hidden && waiting() && Date.now() - readAt > 14_000) balances(); }, 15_000);
  // A swap on its way is looked at every few seconds, in a tab left in the background too (its runner asks Ethereum far less often than that, and goes on by itself);
  // with none on its way, once a minute. On the Swap tab the price shown is read again as it ages.
  let psAt = 0;
  setInterval(() => {
    const r = psOn();
    if (r && (r.active() || (!document.hidden && Date.now() - psAt > 60_000))) { psAt = Date.now(); r.tick().catch(() => {}); }
    if (S.tab === 'swap' && !document.hidden) pricePs();
  }, 6000);
} else {
  card.hidden = true;
  $('sfc-earn').hidden = true;
}

export { actsHtml, roundHasRoom, tvlUsd, usdText };
