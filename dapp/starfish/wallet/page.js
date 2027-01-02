// /starfish/wallet/: the Starfish beta wallet, and with ?net=alpha the alpha's balances and exits. An Ethereum wallet signs one message for the
// Starfish key, which stays in this tab's memory. Chain reads go through the private route, and the node only through it.
import { keep, saw, forget, recall, stillConnected } from '/starfish/wallet/remember.js?cb=e111c505';
import { keccak_256, sha256, hmac, secp, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { makeEvmWallet } from '/evm-wallet.js?cb=ea13b67f';
import { jsonRpc } from '/json-rpc.js?cb=56a2ec58';
import { walletRpcFetch, apiFetch } from '/private-route.js?cb=53826a94';
import { createV2Ui, V2_ALPHA, V2_CONTRACTS, assetOf } from '/starfish/wallet/starfish-v2.js?cb=edd504be';
import { configureV2Wallet, receiptStatus } from '/starfish/wallet/starfish-v2-wallet.js?cb=03de9bc9';
import { moveOpen } from '/starfish/wallet/config.js?cb=32e13e24';
import { startWalletConnect } from '/starfish/wallet/wc.js?cb=f83a9d12';
import { paintTacit2 } from '/starfish/wallet/tacit2-id.js?cb=b75e7d3b';
// preload-later:begin
for (const u of ["/starfish/wallet/move.js?cb=760cc2a1","/starfish/wallet/move-guard.js?cb=933eedef","/starfish/wallet/points-link.js?cb=ce2e8bf3","/own-reads.js?cb=6798f66a","/sealed-request.js?cb=0d895f8f"]) document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href: u }));
// preload-later:end
// A yes or no in the page's own sheet (/ask.js), in place of the browser's "tacit.finance says" box. A `confirm` that is not the browser's own (a test's) or a
// place with no page is asked as before and answers at once; in a page the answer is a promise, so callers await it (`whenYes` for a handler that cannot).
const askYes = (text, opts) => {
  const c = globalThis.confirm, native = () => (typeof c === 'function' ? !!c(text) : false);
  if (!globalThis.document?.body || typeof c !== 'function' || !/\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(c))) return native();
  return import('/ask.js?cb=34b00aa3').then((m) => m.ask(text, opts), native);
};
const whenYes = (answer, fn) => { if (answer === true) fn(); else if (answer && typeof answer.then === 'function') answer.then((yes) => { if (yes) fn(); }, () => {}); };

const $ = (id) => document.getElementById(id);
const say = (t) => { $('note').textContent = t || ''; };
// The Starfish wallet opens only with an Ethereum wallet here: an opening that evm-wallet.js deriveV2Root refuses (a wallet that signs differently each time, a
// smart-contract account) says what works on this page in place of the PQ ID it offers by default. A wallet this device keeps (remember.js) always opens; when
// the account could not open it again, the page says so and offers to move what it holds out while it is open.
const ONE_WAY = 'Starfish opens with an Ethereum wallet: use one that gives the same signature every time.';
const SIGN_V2 = 'Sign the Starfish wallet message in your wallet.';
const SIGN_V2_AGAIN = 'Sign the same message once more. The first time asks twice, so the same Starfish wallet opens every time. Step 2 of 2.';
const LET_GO = 'once this device lets it go (a week without a visit, a disconnect or an account switch). Move what it holds out now, while it is open: Send it to an Ethereum address.';
const KEPT_REFUSED = {
  contract: `This device keeps this Starfish wallet open, but this account is a smart-contract wallet, so it could not open it again ${LET_GO}`,
  changed: `This device keeps this Starfish wallet open, but this account has given a different signature before, so it may not open it again ${LET_GO}`,
};
const KEPT_LEAVE = 'This account may not open this Starfish wallet again once it is disconnected here. Move what it holds out first.\n\nDisconnect anyway?';
// the note, with a button that opens Send (an Ethereum address there withdraws)
function sayMoveOut(t) {
  say(t);
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'pill'; b.textContent = 'Move it out now';
  b.addEventListener('click', () => { $('card')?.querySelector('[data-v2-mode="send"]')?.click(); $('v2-recipient')?.focus(); });
  $('note').append(' ', b);
}
const URLS = ['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];
const routed = walletRpcFetch(1);
const logsRoute = walletRpcFetch(1);   // the block records are read through the route too, on a route of their own: when a heavy log read fails it, only log reads rest, not the page's other reads
const rpc = jsonRpc(URLS, routed);
const each = URLS.map((u, i) => jsonRpc([u], walletRpcFetch(1, { voice: i + 1 })));
const callData = (to, data) => [{ to, data }, 'latest'];
const read = (to, data) => rpc('eth_call', callData(to, data));
const no = () => Promise.reject(new Error('The private route is not answering, so nothing was sent to the Starfish node. Try again in a minute.'));
(globalThis.__tacitV2 ||= {}).routeFetch = apiFetch({ fetchImpl: no, ask: () => false });

const evm = makeEvmWallet({ secp, sha256, hmac, keccak256: keccak_256, bytesToHex, hexToBytes, prfBytesToScalar: (b) => b, netName: 'mainnet' });
try { startWalletConnect(URLS[1]); } catch { /* the browser wallet still works */ }   // a wallet app paired through WalletConnect, for a phone with no wallet extension
const S = { key: null, address: null, provider: null, last: null, keeping: null };   // last: the balances this device last saw, for showing only
// With more than one wallet installed the reader chooses, on the sheet the rest of the site uses.
const pick = (list) => import('/trade/sign-in.js?cb=569081b4').then((m) => m.pickWalletSheet(list));
const provider = () => S.provider || evm.provider();

// Signatures and transactions are for Ethereum: a wallet left on another network would sign a permit for that one, or send there.
async function onEthereum() {
  const p = provider();
  if (!p || !S.address) throw new Error('Connect an Ethereum wallet first.');
  const there = async () => BigInt(await p.request({ method: 'eth_chainId' })) === 1n;
  if (!(await there())) {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
    if (!(await there())) throw new Error('Switch your wallet to Ethereum, then try again. Nothing was sent.');      // (a wallet can answer the switch without making it)
  }
  return p;
}
async function sendTx({ to, data, value = 0n }) {
  return (await onEthereum()).request({ method: 'eth_sendTransaction', params: [{ from: S.address, to, data, value: '0x' + BigInt(value).toString(16) }] });
}
async function waitTx(hash) {
  for (let i = 0; i < 150; i++) {
    const r = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (r) { if (r.status !== '0x1') throw new Error('Ethereum refused the transaction.'); return r; }
    await new Promise((ok) => setTimeout(ok, 4000));
  }
  throw new Error('The transaction was not seen in a block yet.');
}
configureV2Wallet({
  chainId: 1,
  owner: () => S.address,
  keccak: keccak_256,
  read,
  readEach: async (to, data) => (await Promise.allSettled(each.map((r) => r('eth_call', callData(to, data))))).map((r) => (r.status === 'fulfilled' ? r.value : null)),
  readAt: (to, data, block = 'latest') => rpc('eth_call', [{ to, data }, block]),
  getBlock: (block = 'latest') => rpc('eth_getBlockByNumber', [block, false]),
  logSpans: true,   // (getLogs reads the range it is given)
  getLogs: async (filter) => {
    // public events since the deployment, in windows of 9,500 blocks (our gateway takes 50,000 and mevblocker takes the rest), read through the route like every other read
    const born = String(filter.address).toLowerCase() === '0x000000000000001a8f86d612db457d7c0252a282' ? 26645808n : 26599069n;
    const given = BigInt(filter.fromBlock && /^0x/.test(filter.fromBlock) ? filter.fromBlock : 0);
    const node = jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://rpc.mevblocker.io'], logsRoute, { timeoutMs: 8_000 }), last = /^0x/.test(filter.toBlock || '') ? BigInt(filter.toBlock) : null, head = last ?? BigInt(await node('eth_blockNumber', [])), asks = [];
    for (let a = given > born ? given : born; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : last == null ? 'latest' : filter.toBlock }]));
    return (await Promise.all(asks)).flat();
  },
  // a receipt read from every endpoint: "reverted" only when two say so and none says it was mined (one endpoint's wrong answer would drop a real deposit's record)
  txStatus: hash => receiptStatus(each, hash),
  sendTx,
  waitTx,
  signErc2612: async (p) => { const { v, r, s } = await evm.signErc2612({ ...p, provider: await onEthereum() }); return r + s.slice(2) + v.toString(16).padStart(2, '0'); },
  signTypedData: async (typed, who) => (await onEthereum()).request({ method: 'eth_signTypedData_v4', params: [who || S.address, JSON.stringify(typed)] }),
});

async function open({ signal, onStep } = {}) {
  const root = await evm.deriveV2Root({ pick, expect: S.address, signal, offer: ONE_WAY, onStep: (x, i) => onStep?.(x === 'confirm' ? SIGN_V2_AGAIN : i?.of === 2 ? `${SIGN_V2} Step 1 of 2.` : SIGN_V2) });
  S.provider = evm.provider();
  if (!S.address) { const a = await S.provider.request({ method: 'eth_accounts' }); S.address = String(a[0]).toLowerCase(); }
  S.key = { mode: 'eth', v2Root: root };
  S.keeping = keep(S.address, root);
}
// What the wallet holds, sealed beside the kept wallet for the next visit. The alpha is another chain, so its balances are neither kept nor shown from there.
let seenText = '';
function keepSeen(held) {
  const at = S.address;
  if (V2_ALPHA || !at || !S.key?.v2Root) return;
  const balances = Object.fromEntries(Object.entries(held || {}).map(([id, n]) => [id, String(n)])), text = `${at}|${JSON.stringify(balances)}`;
  if (text === seenText) return;
  seenText = text;
  Promise.resolve(S.keeping).then(() => saw(at, { balances }));
}
async function connect(wc = false) {
  say('');
  let asked = false;
  try {
    // the one wallet this browser has is asked at once, with no list to pick from
    S.address = String(await evm.connect(wc === true ? { pick, wc } : { pick, direct: true }).then((x) => x?.address || x)).toLowerCase();
    asked = true;
    if (!/^0x/.test(S.address)) S.address = '0x' + S.address;
    S.provider = evm.provider();
    S.key = { mode: 'eth' };
    paint();
    await open({ onStep: say });
    say('');
  } catch (e) {
    say(e?.code === 4001 ? 'Cancelled. Nothing was changed.' : e?.message || String(e));
    if (!asked && wc !== true && evm.canPair()) offerPair();
  }
  paint();
}
// the browser's wallet did not connect: a phone's wallet app is one press away
function offerPair() {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = 'Use WalletConnect instead';
  b.onclick = () => connect(true);
  $('note').append(' ', b);
}
const ui = createV2Ui({
  getWallet: () => S.key,
  getAddress: () => S.address,
  connect,
  notify: say,
  resign: async (o) => { await open(o); paint(); },
  canResign: () => !!S.address,
  lastSeen: () => S.last,
  onBalances: keepSeen,
});
// A tip link from the chat (/starfish/wallet/#tip=name&amount=10) fills in Send, and nothing else: the reader checks it and presses the button.
(() => {
  const q = new URLSearchParams((globalThis.location?.hash || '').slice(1)), to = (q.get('tip') || '').trim().toLowerCase(), asked = q.get('amount') || '';
  if (V2_ALPHA || !/^(0x[0-9a-f]{40}|[a-z0-9-]+(\.[a-z0-9-]+)*\.g?wei)$/.test(to)) return;
  const amount = /^\d{1,9}(\.\d{1,18})?$/.test(asked) && Number(asked) > 0 ? asked : '';
  Object.assign(ui.state, { mode: 'send', recipient: to, amount, amountText: amount, asset: assetOf('TAC'), status: 'info:Filled in from a tip link. Check who it goes to before you send.', keepStatus: Date.now() + 120_000 });
  history.replaceState(null, '', location.pathname + location.search);
})();
let moveMod = null;
// This page has no Receive view: the wallet's own tacit2 address (tacit2-id.js) shows under the balances once the wallet is open, worked out in this tab from
// the wallet configured above (chain 1, the beta's landing contract), with nothing sent or stored. Not on the alpha, which takes no new payments.
const HERE = V2_ALPHA ? null : { name: 'Starfish beta', chainId: 1, chain: V2_CONTRACTS.chain };
const TACIT2_NOTE = 'For people already on Starfish or Tacit. They pay it privately, with no public Ethereum address in the payment. From any wallet or exchange:';
function paint() {
  $('who').textContent = S.address ? `${S.address.slice(0, 6)}…${S.address.slice(-4)}` : '';
  $('connect').textContent = S.key?.v2Root ? 'Disconnect' : S.address ? 'Sign to open' : 'Connect';
  ui.render({ root: $('card'), accountRoot: $('acct') });
  paintTacit2($('tacit2'), HERE && S.key?.v2Root ? globalThis.__tacitV2Wallet.forRoot(S.key.v2Root) : null, HERE, { note: TACIT2_NOTE, link: { href: '/starfish/', text: 'use Receive on the Starfish page.' } });
  $('move').hidden = V2_ALPHA || !moveOpen();
  if (!$('move').hidden) {
    (moveMod ||= import('/starfish/wallet/move.js?cb=760cc2a1')).then((m) => m.mountMove($('move-flow'), {
      wallet: () => (S.key?.v2Root ? globalThis.__tacitV2Wallet.forRoot(S.key.v2Root) : null),
      address: () => S.address, provider: () => provider(), read, rpc, sendTx, connect: () => (S.address ? open().then(paint, (e) => say(e?.message || String(e))) : connect()),
    }), () => { moveMod = null; });   // (not loaded: asked for again at the next paint)
  }
}
if (V2_ALPHA) {
  $('netname').textContent = 'alpha';
  $('other').textContent = 'Starfish beta'; $('other').href = '/starfish/wallet/';
}
$('connect').addEventListener('click', () => {
  if (!S.key?.v2Root) return connect();
  whenYes(askYes(S.kept && S.kept.root === S.key.v2Root ? KEPT_LEAVE : 'Disconnect this wallet from Starfish on this device?', { ok: 'Disconnect', danger: true }), () => { forget(); location.reload(); });
});
window.addEventListener('tacit:evm-accounts', (e) => {
  const shown = (e.detail?.accounts || []).map((x) => String(x).toLowerCase()), a = shown[0];
  if (S.address && shown.includes(S.address)) return;                     // the wallet still shows the site this account, whichever it has in front
  if (S.key) { if (a || !stillConnected()) forget(); location.reload(); }
});
// (an amount typed into the card before this script ran is kept)
const early = $('v2-amount')?.value || '';
paint();
if (early && $('v2-amount')) { $('v2-amount').value = early; $('v2-amount').dispatchEvent(new Event('input', { bubbles: true })); }
const resume = () => recall(async () => evm).then(async (got) => {
  if (!got || S.key) return;
  S.address = got.address;
  S.provider = evm.provider();
  S.key = { mode: 'eth', v2Root: got.root };
  if (!V2_ALPHA) S.last = got.seen?.balances || null;
  paint();
  // weighed after it is open, never before: whatever this says, the kept wallet stays open here
  const weighed = await evm.keptV2Root?.({ address: got.address, root: got.root, provider: S.provider }).catch(() => null);
  if (weighed && !weighed.ok && S.key?.v2Root === got.root && KEPT_REFUSED[weighed.kind]) {
    S.kept = { root: got.root, kind: weighed.kind };
    sayMoveOut(KEPT_REFUSED[weighed.kind]);
  }
}, () => {});
resume();
evm.onLate(resume);
