// /tornado/: Tornado Cash notes into Starfish, in four steps. The move itself is /starfish/wallet/tornado.js, the same one the /starfish/ card draws; this page gives each of
// its parts a step, opens the Starfish wallet and shows what it holds. Chain reads go through the private route, and the Starfish node only through it.
import { walletRpcFetch, apiFetch } from '/private-route.js?cb=0dbd891d';
import { keep, forget, recall, saw, stillConnected } from '/starfish/wallet/remember.js?cb=e111c505';
import { V2_CONTRACTS, formatValue } from '/starfish/wallet/starfish-v2.js?cb=edd504be';
import { mountTornado, ETH } from '/starfish/wallet/tornado.js?cb=77630034';
import { askYes } from '/starfish/wallet/move.js?cb=45520346';

const $ = (id) => document.getElementById(id);
const URLS = ['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];
const no = () => Promise.reject(new Error('The private route is not answering, so nothing was sent to the Starfish node. Try again in a minute.'));
(globalThis.__tacitV2 ||= {}).routeFetch ||= apiFetch({ fetchImpl: no, ask: () => false });
const lc = (x) => String(x || '').toLowerCase();
const shortAddr = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const eth = (units) => `${formatValue(BigInt(units), 4)} ETH`;

// at: the open step. held: the private ETH in units, `old` while it is the last visit's. flow: a press belongs to the account it began with.
const S = { at: 0, touched: false, address: null, provider: null, root: null, refused: false, opening: false, held: null, old: false, flow: 0, was: { moving: false, arriving: 0 } };
const wallet = () => (S.root ? globalThis.__tacitV2Wallet.forRoot(S.root) : null);

// ---- the steps
const steps = [...document.querySelectorAll('.step')], heads = steps.map((s) => s.querySelector('.head')), panels = steps.map((s) => s.querySelector('.panel')), meter = [...document.querySelectorAll('.meter i')];
// `jump`: the reader pressed for it, so the focus and the screen follow. One that opens by itself takes the focus along only when it was in the step that closes.
function show(i, jump = false) {
  const inside = panels.some((p, k) => k !== i && p.contains(document.activeElement));
  S.at = i;
  panels.forEach((p, k) => { p.hidden = k !== i; heads[k].setAttribute('aria-expanded', String(k === i)); });
  meter.forEach((b, k) => b.classList.toggle('lit', k <= i));
  $('position').textContent = `Step ${i + 1} of 4`;
  if (!jump && !inside) return;
  heads[i].focus({ preventScroll: true });
  const r = heads[i].getBoundingClientRect();
  if (r.top < 12 || r.bottom > innerHeight * 0.6) heads[i].scrollIntoView({ block: 'start' });
}
const shut = () => { panels[S.at].hidden = true; heads[S.at].setAttribute('aria-expanded', 'false'); };
heads.forEach((h, i) => h.addEventListener('click', () => { S.touched = true; if (S.at === i && !panels[i].hidden) shut(); else show(i, true); }));
for (const b of document.querySelectorAll('[data-next]')) b.addEventListener('click', () => { S.touched = true; show(Number(b.dataset.next), true); });
const openAnswer = (hash) => { const d = /^#[\w-]+$/.test(hash) && document.getElementById(hash.slice(1)); if (d?.tagName === 'DETAILS') { d.open = true; return d; } return null; };
document.addEventListener('click', (e) => { const a = e.target.closest?.('a[href^="#"]'); if (a) openAnswer(a.getAttribute('href')); });
addEventListener('hashchange', () => openAnswer(location.hash));
openAnswer(location.hash)?.scrollIntoView();

// ---- what opening the wallet has to say, in whichever step is open
function say(text, { bad = false, pair = false, out = false } = {}) {
  for (const p of document.querySelectorAll('.panel .note')) {
    p.textContent = text || '';
    p.toggleAttribute('data-bad', bad);
    if (text && pair) { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Use WalletConnect instead'; b.addEventListener('click', () => connect({ wc: true })); p.append(' ', b); }
    if (text && out) { const a = document.createElement('a'); a.href = '/starfish/?tab=withdraw'; a.textContent = 'Move it out now'; p.append(' ', a); }
  }
}

// ---- the wallet and its host, made once (the host is the one /starfish/ gives it)
let lib = null;
function load() {
  return (lib ||= Promise.all([
    import('/vendor/tacit-deps.min.js'), import('/evm-wallet.js?cb=ea13b67f'), import('/json-rpc.js?cb=e832415e'), import('/starfish/wallet/starfish-v2-wallet.js?cb=beaebab6'), import('/starfish/wallet/wc.js?cb=f83a9d12'),
  ]).then(([d, ew, jr, wm, wc]) => {
    const rpc = jr.jsonRpc(URLS, walletRpcFetch(1)), logsRoute = walletRpcFetch(1);   // log reads have a route of their own: a heavy one that fails rests only log reads
    const each = URLS.map((u, i) => jr.jsonRpc([u], walletRpcFetch(1, { voice: i + 1 })));
    const call = (to, data, block = 'latest') => [{ to, data }, block];
    const read = (to, data) => rpc('eth_call', call(to, data));
    try { wc.startWalletConnect(URLS[1]); } catch { /* the browser wallet still works */ }
    const evm = ew.makeEvmWallet({ secp: d.secp, sha256: d.sha256, hmac: d.hmac, keccak256: d.keccak_256, bytesToHex: d.bytesToHex, hexToBytes: d.hexToBytes, prfBytesToScalar: (b) => b, netName: 'mainnet' });
    // signatures and transactions are for Ethereum: a wallet left on another network is asked over first
    const onEthereum = async () => {
      const p = S.provider || evm.provider();
      if (!p || !S.address) throw new Error('Connect an Ethereum wallet first.');
      const there = async () => BigInt(await p.request({ method: 'eth_chainId' })) === 1n;
      if (!(await there())) {
        await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
        if (!(await there())) throw new Error('Switch your wallet to Ethereum, then try again. Nothing was sent.');      // (a wallet can answer the switch without making it)
      }
      return p;
    };
    wm.configureV2Wallet({
      chainId: 1, exitAndCall: true, owner: () => S.address, keccak: d.keccak_256, read,
      readEach: async (to, data) => (await Promise.allSettled(each.map((r) => r('eth_call', call(to, data))))).map((r) => (r.status === 'fulfilled' ? r.value : null)),
      readAt: (to, data, block = 'latest') => rpc('eth_call', call(to, data, block)),
      getBlock: (block = 'latest') => rpc('eth_getBlockByNumber', [block, false]),
      logSpans: true,   // (getLogs reads the range it is given)
      getLogs: async (filter) => {
        const born = lc(filter.address) === lc(V2_CONTRACTS.chain) ? 26645808n : 26599069n;
        const given = BigInt(filter.fromBlock && /^0x/.test(filter.fromBlock) ? filter.fromBlock : 0);
        const node = jr.jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://rpc.mevblocker.io'], logsRoute, { timeoutMs: 8_000 });
        const last = /^0x/.test(filter.toBlock || '') ? BigInt(filter.toBlock) : null, head = last ?? BigInt(await node('eth_blockNumber', [])), asks = [];
        for (let a = given > born ? given : born; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : last == null ? 'latest' : filter.toBlock }]));
        return (await Promise.all(asks)).flat();
      },
      txStatus: (hash) => wm.receiptStatus(each, hash),
      sendTx: async ({ to, data, value = 0n }) => (await onEthereum()).request({ method: 'eth_sendTransaction', params: [{ from: S.address, to, data, value: '0x' + BigInt(value).toString(16) }] }),
      signErc2612: async (p) => { const { v, r, s } = await evm.signErc2612({ ...p, provider: await onEthereum() }); return r + s.slice(2) + v.toString(16).padStart(2, '0'); },
      signTypedData: async (typed, who) => (await onEthereum()).request({ method: 'eth_signTypedData_v4', params: [who || S.address, JSON.stringify(typed)] }),
    });
    return { evm };
  }).catch((e) => { lib = null; throw e; }));
}
// The wallet's wasm is 2 MB: fetched while the wallet asks for its signature (or a kept one reopens), not after.
let warmed = false;
function warmWasm() { if (warmed) return; warmed = true; fetch('/starfish/wallet/tacit_wallet_v2_bg.wasm', { credentials: 'same-origin' }).catch(() => { warmed = false; }); }

const ONE_WAY = 'Starfish opens with an Ethereum wallet: use one that gives the same signature every time.';
const SIGN = 'Sign the Starfish wallet message in your wallet.', AGAIN = 'Sign the same message once more. The first time asks twice, so the same Starfish wallet opens every time. Step 2 of 2.';
const LET_GO = 'once this device lets it go (a week without a visit, a disconnect or an account switch). Move what it holds out while it is open, and do not add to it.';
const REFUSED = {
  contract: `This device keeps this Starfish wallet open, but this account is a smart-contract wallet, so it could not open it again ${LET_GO}`,
  changed: `This device keeps this Starfish wallet open, but this account has given a different signature before, so it may not open it again ${LET_GO}`,
};
const pick = (list) => import('/trade/sign-in.js?cb=532e1610').then((m) => m.pickWalletSheet(list));

async function connect({ wc = false } = {}) {
  if (S.root || S.opening) return;
  const mine = ++S.flow;
  S.opening = true; S.touched = true; say(''); paint();
  try {
    warmWasm();
    const { evm } = await load();
    if (!S.address) {
      const c = await evm.connect(wc ? { pick, wc } : { pick, direct: true }).catch((e) => { throw Object.assign(new Error(e?.message || String(e)), { code: e?.code, pair: !wc && evm.canPair() }); });
      if (mine !== S.flow) return;
      S.address = '0x' + lc(c.address).replace(/^0x/, '');
      paint();
    }
    say(SIGN);
    const root = await evm.deriveV2Root({ pick, expect: S.address, offer: ONE_WAY, onStep: (x, i) => { if (mine !== S.flow) return; if (x === 'confirm') say(AGAIN); else if (x === 'sign-v2' && i?.of === 2) say(`${SIGN} Step 1 of 2.`); } });
    if (mine !== S.flow) return;
    Object.assign(S, { provider: evm.provider(), root });
    keep(S.address, root);
    say('');
    opened();
  } catch (e) {
    if (mine === S.flow) say(e?.code === 4001 ? 'Cancelled in your wallet. Nothing was sent.' : e?.message || String(e), { bad: true, pair: !!e?.pair });
  } finally { if (mine === S.flow) { S.opening = false; paint(); } }
}
// A wallet this device keeps open comes back with nothing asked.
let late = false;
async function resume() {
  const mine = S.flow;
  const got = await recall(async () => { warmWasm(); return (await load()).evm; });
  if (!got && lib && !late) { late = true; (await load()).evm.onLate(() => resume().catch(() => {})); }
  if (!got || S.root || S.opening || mine !== S.flow) return;
  const { evm } = await load();
  Object.assign(S, { address: got.address, provider: evm.provider(), root: got.root });
  const last = got.seen?.balances?.[ETH];
  if (/^\d+$/.test(last ?? '')) Object.assign(S, { held: BigInt(last), old: true });
  const weighed = await evm.keptV2Root?.({ address: got.address, root: got.root, provider: S.provider }).catch(() => null);
  if (S.root !== got.root) return;
  // one the account could not open again: said before anything is added to it, and no step opens over the words
  if (weighed && !weighed.ok && REFUSED[weighed.kind]) { S.refused = true; show(0); say(REFUSED[weighed.kind], { bad: true, out: true }); }
  opened();
}
function opened() {
  if (S.at === 0 && !S.refused) show(move.facts().notes ? 2 : 1);
  move.look(true); move.paint();
  paint(); balances();
}
function letGo() {
  S.flow++;
  Object.assign(S, { address: null, provider: null, root: null, refused: false, opening: false, held: null, old: false, was: { moving: false, arriving: 0 } });
  say(''); move.look(true); show(0); paint();
}

// ---- the private balance
let reading = false, again = false, readAt = 0, misses = 0;
async function balances() {
  const w = wallet();
  if (!w) return;
  if (reading) { again = true; return; }
  reading = true;
  try {
    const v = await w.view();
    misses = 0;
    if (w === wallet()) { Object.assign(S, { held: BigInt(v.balances?.[ETH] ?? 0), old: false }); saw(S.address, { balances: Object.fromEntries(Object.entries(v.balances || {}).map(([id, n]) => [id, String(n)])) }); }
  } catch { misses++; }   // the next tick reads again, and the last figure stays; after a few misses the step says so
  finally { reading = false; readAt = Date.now(); paint(); if (again) { again = false; balances(); } }
}

// ---- the move, each part in its step
const move = mountTornado($('steps'), {
  places: { notes: $('place-notes'), move: $('place-move'), state: $('place-state') },
  wallet, address: () => S.address, provider: () => S.provider, connect: () => connect(), landed: () => balances(), painted: (m) => follow(m.facts()),
});
function follow(f) {
  const over = S.was.moving && !f.moving, landed = S.was.arriving > f.arriving;
  S.was = { moving: f.moving, arriving: f.arriving };
  if (over && !f.stuck && !f.notes && S.at === 2) show(3);   // all of it is handed over
  // someone who comes back to a move that is under way, or just over, is shown where it stands
  else if (S.root && !S.touched && !S.refused && !f.notes && !f.moving && S.at !== 3 && (f.holding || f.arriving || f.recent)) show(3);
  if (landed) balances();
  paint(f);
}
function paint(f = move?.facts()) {
  if (!f) return;
  const open = !!S.root, out = f.holding + f.arriving;
  const sub = (i, text) => { const e = heads[i].querySelector('small'); if (e.textContent !== text) e.textContent = text; };
  sub(0, S.address ? shortAddr(S.address) : '');
  sub(1, f.notes ? `${f.notes} note${f.notes > 1 ? 's' : ''}` : '');
  sub(2, f.moving ? 'Moving…' : f.notes ? eth(f.total / 10n ** 10n) : '');
  sub(3, !open ? '' : f.holding ? 'In your box' : f.arriving ? 'On its way in' : S.held > 0n && !S.old ? eth(S.held) : '');
  const over = open && !f.notes && !f.moving && !f.stuck && (f.done || f.recent || out > 0);
  [open, f.notes > 0 || over, over, over && !out].forEach((v, i) => steps[i].toggleAttribute('data-done', !!v));
  $('shut').hidden = open; $('opened').hidden = !open; $('unopened').hidden = open; $('balance').hidden = !open;
  if (open) $('who').textContent = shortAddr(S.address);
  $('leave').hidden = f.busy;
  const c = $('connect'); c.disabled = S.opening; c.textContent = S.opening ? 'Opening…' : S.address ? 'Sign to open Starfish' : 'Connect wallet';
  $('review').disabled = !f.notes;
  $('unread').hidden = misses < 3;
  const h = $('held'); h.textContent = S.held == null ? '…' : eth(S.held); h.toggleAttribute('data-old', S.old);
}

$('connect').addEventListener('click', () => connect());
$('leave').addEventListener('click', async () => {
  const text = S.refused ? 'This account may not open this Starfish wallet again once it is disconnected here. Move what it holds out first.\n\nDisconnect anyway?' : 'Disconnect this wallet from Starfish on this device?';
  if (await askYes(text, { ok: 'Disconnect', danger: true }) && S.root && !move.facts().busy) { forget(); letGo(); }
});
addEventListener('tacit:evm-accounts', (e) => {
  const shown = (e.detail?.accounts || []).map(lc);
  if (S.address && shown.includes(S.address)) return;
  if (shown[0] && !S.address) { if (!S.opening) resume().catch(() => {}); return; }
  // the wallet locked itself: closed here, and what is kept stays sealed until it unlocks. Another account, or a disconnect, lets it go
  if (shown[0] || !stillConnected()) forget();
  letGo();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - readAt > 15_000) balances(); });
setInterval(() => { if (!document.hidden && Date.now() - readAt > (S.was.arriving || misses ? 14_000 : 59_000)) balances(); }, 15_000);
paint();
resume().catch(() => {});
