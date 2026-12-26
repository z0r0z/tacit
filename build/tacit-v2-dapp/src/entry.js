// Tacit V2 (Starfish) wallet, one file. The wallet, the proofs and every key run in this page; this file talks to Ethereum nodes you choose and, to send a
// spend, to a leader node you choose. Blocks are read from Ethereum's own logs by default, so a leader node cannot hide, add or change a block here.
// first: on a shared origin the wallet's storage is this page's memory (sealed once the wallet is open), before any wallet code runs
import { SHARED_ORIGIN, RECORDS as KEEPERS, openSealed, closeSealed, flushSealed, storageState, exportRecords, deviceStore } from './shared-store.js';
import { steadyRoot, forgetOpened } from './steady.js';
import { forget } from '/starfish/wallet/remember.js';
import { keccak_256, sha256, hmac, secp, bytesToHex, hexToBytes } from '/vendor/tacit-deps.min.js';
import { makeEvmWallet } from '/evm-wallet.js';
import { createV2Ui, formatValue, V2_CONTRACTS, V2_NODE_URL } from '/starfish/wallet/starfish-v2.js';
import { configureV2Wallet } from '/starfish/wallet/starfish-v2-wallet.js';
import { askPhrase } from './phrase.js';
import { makeLineage } from './lineage.js';
import { jsonRpc, crossRead, backedRead, agreedRead, ask, roll } from './rpc.js';
import { readRegistry } from './registry.js';
import { HOUSE, goodLeader, cleanLeaders, makeRouter } from './leaders.js';
import { mountApp } from './app.js';
import { review, reviewSpend } from './review.js';
import { makeHouseFetch } from './house-route.js';
import { apiFetch } from '/private-route.js';
import { withCodeNote } from '/starfish/wallet/code-note.js';
import { makeWcProvider, WC_INFO } from './wc.js';
import { makeVerifiedChain, PUBLISHED_TOPIC, BORN_BLOCK, WINDOW } from './chain-blocks.js';
import { idbBlockStore } from './block-store.js';

// A page that frames this one could draw over it and catch clicks; a meta CSP cannot forbid framing, so the wallet refuses to run in a frame.
if (globalThis.top !== globalThis.self) {
  document.body.textContent = 'This wallet does not open inside another page. Open the file itself.';
  throw new Error('framed');
}
const $ = (id) => document.getElementById(id);
const say = (t) => { $('note').textContent = t || ''; };
// Browsers give a page its crypto (and so the wallet) only over https, or from this computer: an http:// address on a network has neither.
// A page the browser does not treat as secure (a plain http:// address on a network, a data: or blob: page) has no `crypto.subtle`: the wallet could sign and
// open an account there and then not read the chain. Signing in is refused, and the note stays.
const NOT_SECURE = globalThis.isSecureContext === false || !globalThis.crypto?.subtle;
const NOT_SECURE_NOTE = 'This page needs https:// or http://localhost. Browsers keep the cryptography a wallet needs from a plain http:// address on a network, and from a data: or blob: page. Open it from your own computer (a file or localhost), or from an https:// address.';
if (NOT_SECURE) say(NOT_SECURE_NOTE);

// ---- settings: which Ethereum nodes, which leaders, where blocks come from -----------------------------------------------------------------
const STORE = 'tacit-v2-dapp-settings';
// Opened where other pages share this one's storage (a file, a gateway path, a site that serves other pages; see shared-store.js), the endpoints
// and leaders you choose are kept only while the page is open, and nothing that decides whom to trust is read back from storage.
const store = globalThis.localStorage;
// Tacit's own node serves the landing contract's whole history and is enough on its own; the public nodes after it are fallbacks for when it does
// not answer, and a cross-check: one that answers differently stops the badge. Every one can be removed under Settings, or replaced by your own.
const HOUSE_RPC = 'https://tacit-node-gw.onrender.com/eth';
const DEFAULT_RPCS = [HOUSE_RPC, 'https://rpc.mevblocker.io', 'https://mainnet.rpc.buidlguidl.com', 'https://ethereum-rpc.publicnode.com'];
const DEFAULTS = { rpcs: DEFAULT_RPCS, leaders: [{ url: HOUSE.url, name: HOUSE.name, on: true }], source: 'chain', registry: true };
const goodUrl = goodLeader;
function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(store?.getItem(STORE) || '{}') || {}; } catch { saved = {}; }
  const rpcs = Array.isArray(saved.rpcs) ? saved.rpcs.map(String).filter(goodUrl) : [];
  let leaders = cleanLeaders(saved.leaders);
  if (!leaders.length && goodUrl(saved.leader)) leaders = cleanLeaders([{ url: saved.leader, name: saved.leader === HOUSE.url ? HOUSE.name : '', on: true }]);
  // the house leader is the default only for a page that has saved no list: a list the user emptied stays empty
  if (!leaders.length && !Array.isArray(saved.leaders) && !goodUrl(saved.leader)) leaders = DEFAULTS.leaders.map((l) => ({ ...l }));
  return { rpcs: rpcs.length ? rpcs : DEFAULTS.rpcs, own: rpcs.length > 0, leaders, source: saved.source === 'leader' ? 'leader' : 'chain', registry: saved.registry !== false, trustOwn: saved.trustOwn === true };
}
const settings = loadSettings();
const saveSettings = (s = settings) => { try { store?.setItem(STORE, JSON.stringify({ rpcs: s.own ? s.rpcs : [], leaders: s.leaders, source: s.source, registry: s.registry, trustOwn: !!s.trustOwn })); return true; } catch { return false; } };
// The endpoints in use: the user's own first (or the page's three when there are none), then what the on-chain registry lists, read through them.
const registryRpcs = [];
// (with "Trust only my own node" on, the registry's endpoints are not asked)
const endpoints = () => [...new Set([...settings.rpcs, ...(settings.registry && !settings.trustOwn ? registryRpcs : [])])];
const onLeaders = () => settings.leaders.filter((l) => l.on);

// ---- Ethereum reads -----------------------------------------------------------------------------------------------------------------------
// (a read answered by one endpoint alone is asked of the page's own endpoints or the reader's, never of the registry's: those only ever stand beside them)
const rpc = jsonRpc(() => [...settings.rpcs]);
const callData = (to, data) => [{ to, data }, 'latest'];
const read = (to, data) => rpc('eth_call', callData(to, data));
const landing = V2_CONTRACTS.chain.toLowerCase();
// Which tacit.wei version serves this page (when one does), a newer one tacit.wei now names, and whether this host is one to sign in on
// (read from the page's own endpoints or the reader's, never the registry's, and by two of them that agree: one is enough only where the reader turned on
// "Trust only my own node" and typed exactly one. On the page's own list one endpoint is enough for the badge, and is not for this.)
const lineage = makeLineage({ crossRead, endpoints: () => [...settings.rpcs], quorum: () => (settings.trustOwn && settings.rpcs.length === 1 ? 1 : 2), keccak: keccak_256 });
lineage.done.then((st) => {
  const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
  if (st.here) { const el = $('served'); if (el) { el.replaceChildren('Stored on Ethereum in ', Object.assign(document.createElement('a'), { href: `https://etherscan.io/address/${st.here}#code`, rel: 'noopener noreferrer', target: '_blank', textContent: short(st.here) }), st.here === st.home ? ' (tacit.wei)' : ''); el.hidden = false; } }
  if (st.newer) { const el = $('newer'); if (el) { el.replaceChildren('A newer version of this page is at ', Object.assign(document.createElement('a'), { href: st.newer, rel: 'noopener', textContent: st.tip }), ' (the version tacit.wei names now).'); el.hidden = false; } }
});
// Before the account is opened here (a signature or the 24 words are the key): on a host that is not known, the reader is asked first
async function hostOk() {
  const st = await Promise.race([lineage.done, new Promise((ok) => setTimeout(() => ok(lineage.state), 8000))]);
  if (st.ok === true) return true;
  const where = location.hostname || 'this page';
  const here = location.hostname ? `This page is on ${where}` : 'This page was opened from an address with no name';
  // (asked in the page's own sheet, not the browser's box: a wallet's built-in browser that shows no such box would answer no for good; Cancel has the focus)
  return review({
    title: st.ok === false ? `${where} does not serve tacit.wei\u2019s page` : 'This address has not been checked',
    ok: 'Sign in here anyway', danger: true,
    note: st.ok === false
      ? 'Whoever serves this page could take your key. Open tacit.wei.limo, tacit.gwei.limo or tacit.finance, or your own copy of this file, instead.'
      : `${here}, which has not been checked against tacit.wei. Whoever serves it could take your key. Sign in only on tacit.wei.limo, tacit.gwei.limo, tacit.finance or your own copy of this file.`,
  });
}
const NOT_HERE = () => Object.assign(new Error('Cancelled. Nothing was signed.'), { code: 4001 });
// A page that opened this one keeps a handle on it. Served from the same origin, it can reach into this page: read the key once the account is open, and
// press its buttons. Nothing here can take that handle away, so on an origin this page shares with other pages no account is opened in such a window.
// (A page of another origin cannot be read here, which is how the two are told apart, and cannot reach in either.)
const reached = () => { try { return SHARED_ORIGIN && !!globalThis.opener && !globalThis.opener.closed && (void globalThis.opener.location.href, true); } catch { return false; } };
const REACHED = 'Another page on this site opened this one and can reach into it, so no account is opened in this window. Open this page in a new tab yourself (copy its address into the address bar) and sign in there.';

// Blocks already checked are kept in this browser (IndexedDB) for the next visit, except on a shared origin, where another page could write them.
// publicnode answers calls but not archive log ranges, so the page's default list does not ask it for logs (any endpoint you add is asked).
// Logs are served by three of the four: Tacit's gateway and two that are not Tacit's (mevblocker, BuidlGuidl), so the blocks can still be read
// and checked with Tacit's own node gone.
// the page's own endpoints and the ones the user typed are trusted: the registry's can add a witness, never make up a quorum alone.
// With every endpoint one the user typed, one is enough (the badge says so).
const trustedRpcs = () => new Set(settings.rpcs);
// Each endpoint's answer to one call, for the wallet's own count (an escrow or a rate only the registry's endpoints name is never taken).
// Every endpoint of the page's own list, or the reader's, is waited for; the registry's only while their answer could still count (rpc.js `backedRead`).
const readEach = (to, data) => backedRead(endpoints(), trustedRpcs(), 'eth_call', callData(to, data));
// One endpoint is enough with the page's own list (Tacit's node, or a public fallback when it is down; another answer from any of them still stops
// the badge), or when the user asks for it (Settings: "Trust only my own node") and typed exactly one, with no other endpoint asked
const ownSolo = () => !!settings.trustOwn && settings.rpcs.length === 1 && endpoints().length === 1;
const solo = () => !settings.own || ownSolo();
// (a first visit reads the chain's whole history in ranges of blocks: eight ranges are asked for at a time, since Tacit's node answers seven at once in the
// time it takes for one, and a second endpoint is asked for a range only when the first is clearly late, so the same blocks are not fetched twice)
const chain = makeVerifiedChain({ urls: endpoints, trusted: trustedRpcs, solo, landing, born: BORN_BLOCK, window: WINDOW, callsOnly: ['https://ethereum-rpc.publicnode.com'], store: SHARED_ORIGIN ? null : (() => { try { return idbBlockStore(landing); } catch { return null; } })(), onPin: (p) => globalThis.__tacitApp?.pinned?.(p), onReorg: (h) => globalThis.__tacitApp?.reorg?.(h), minGapMs: 4000, concurrency: 8, hedgeMs: 3500 });
// the chain is read from the first moment (the badge, the wallet's scan and the card each wait for this one read): nothing else has to ask for it first
chain.refresh().catch(() => {});

// Logs for the wallet's own check of each block against the chain's record. Only Published logs two endpoints served alike are handed out; a
// height not held yet is refused, never read from one endpoint alone.
async function getLogs(filter) {
  const wanted = filter.topics?.[0] === PUBLISHED_TOPIC && Array.isArray(filter.topics?.[1]) ? filter.topics[1].map((t) => Number(BigInt(t))) : null;
  if (wanted && String(filter.address).toLowerCase() === landing) {
    if (wanted.some((h) => !chain.has(h))) await chain.refresh();
    const missing = wanted.filter((h) => !chain.has(h));
    if (missing.length) throw new Error(`Block ${missing[0]} is not checked against two Ethereum endpoints yet (${chain.status().error || 'still syncing'}).`);
    return chain.logsFor(wanted);
  }
  const from = Number(BigInt(filter.fromBlock && /^0x/.test(filter.fromBlock) ? filter.fromBlock : BORN_BLOCK));
  return chain.logs(filter, Math.max(from, String(filter.address).toLowerCase() === landing ? BORN_BLOCK : 26599069));
}

// ---- the leader node, and the chain-only block source ---------------------------------------------------------------------------------------
globalThis.__tacitV2 ||= {};
// The house leader over the private route (house-route.js); every other leader straight.
const leaderFetch = makeHouseFetch({
  base: HOUSE.url,
  routed: apiFetch({ fetchImpl: () => Promise.reject(Object.assign(new Error('the private route did not carry it'), { routeDown: true })), ask: () => false }),
  straight: (u, i) => fetch(u, i),
  ask: () => review({ title: 'The private route is not answering', ok: 'Reach it straight', cancel: 'Not now', note: 'This page reaches the house leader through a forwarder, so the leader does not see your internet address. No forwarder is answering now. Reach the house leader straight from this browser for the rest of this visit? It will then see your internet address together with what you send it. "Not now" sends nothing: try again in a minute, or use another leader (Settings → Leaders).' }),
});
const route = makeRouter({ onLeaders, fetcher: leaderFetch });
let readOnce = false;   // the chain was read whole, without a fault, at least once on this visit
// The chain's height as this page read it, for the wallet's scan: { height }, with `syncing` while it is not read yet.
async function chainState() {
  const synced = chain.refresh();
  let read = false; synced.then(() => { read = true; if (!chain.status().error) readOnce = true; });
  await Promise.race([synced, new Promise((ok) => setTimeout(ok, 2500))]);
  const height = chain.height();
  // the wallet scans to `height`: while the chain is still being read (or has not been read at all), it is told so and waits, rather than scanning the
  // blocks it has been given so far and showing a balance of 0 for the ones it has not (a cold page takes several seconds to read them all)
  // (once the chain has been read whole on this visit, a later read that is only slow, one endpoint hanging, does not send the wallet back to waiting: it scans to
  // the height already checked, and further at its next read)
  const unread = !(read || readOnce) || (height === 0 && !!chain.status().error);
  return { height, ...(unread ? { syncing: true, ...(read ? { retryMs: 3000 } : {}) } : {}) };
}
// The leader's own state (its fees' room, its queue, when it builds next), over the route. Asks made at the same moment share one request: the card and a deposit
// being built each ask, and each one is a round trip through a forwarder.
let leaderAsk = null;
function leaderState(rel) {
  if (!onLeaders().length) return Promise.resolve(null);
  if (leaderAsk?.rel === rel) return leaderAsk.run;
  const run = route(rel, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(6000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const mine = leaderAsk = { rel, run };
  const done = () => { if (leaderAsk === mine) leaderAsk = null; };
  run.then(done, done);
  return run;
}
globalThis.__tacitV2.routeFetch = async (url, init) => {
  const full = String(url);
  if (!full.startsWith(V2_NODE_URL)) throw new Error('This page only talks to the Starfish nodes you set.');
  const rel = full.slice(V2_NODE_URL.length), path = rel.split('?')[0];
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (settings.source === 'chain' && path === '/blocks') {
    const q = new URL(full).searchParams, from = Number(q.get('from') || 1), limit = Math.min(100, Number(q.get('limit') || 100));
    if (!chain.has(from)) await chain.refresh();
    return json({ blocks: chain.page(from, limit) });
  }
  if (path === '/state') {
    // the wallet scans to the height two endpoints agree on at a pinned Ethereum block, and no higher (a leader's own count is not taken).
    // The read of the chain goes on in the background: the leader's fees and room show at once, and the wallet scans further at its next read.
    const [mine, held] = await Promise.all([chainState(), leaderState(rel)]);
    // (whether the chain has been read is this page's to say, of its own reading: a leader's `syncing` or `retryMs` is not passed on, so a leader cannot hold the scan)
    const { syncing: _s, retryMs: _r, ...shown } = held && typeof held === 'object' && !Array.isArray(held) ? held : {};
    return json({ ...shown, ...mine });
  }
  return route(rel, init);
};

// ---- the wallet ---------------------------------------------------------------------------------------------------------------------------
// Enter in the card's amount or recipient presses the button under it (it opens the review sheet, as a press does)
$('card').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing || !e.target.matches?.('#v2-amount, #v2-recipient')) return;
  e.preventDefault();
  const b = document.querySelector(document.body.dataset.outOn ? '#card [data-out-go]' : '#card [data-v2-go]');
  if (b && !b.disabled) b.click();
});
// WalletConnect sits in the wallet list next to the browser's own wallets; it reaches its relay only once picked
const wc = makeWcProvider({ read: (m, p) => rpc(m, p), status: (t) => say(t) });
// the relay's client rejects, with no one waiting, when its connection drops: the wallet row's own message says it, so the browser's console is not told it twice
globalThis.addEventListener?.('unhandledrejection', (e) => { if (/relay connection dropped/i.test(String(e?.reason?.message || e?.reason || ''))) e.preventDefault(); });
const announceWc = () => globalThis.dispatchEvent?.(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: WC_INFO, provider: wc }) }));
// a browser wallet that does not announce itself (EIP-6963) is listed by its window.ethereum, as "Browser wallet"
let announced = 0;
globalThis.addEventListener?.('eip6963:announceProvider', (e) => { if (e.detail?.provider && !e.detail.provider.isWalletConnect) announced++; });
const announceInjected = () => { const p = globalThis.ethereum; if (!announced && p?.request) globalThis.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: 'tacit-v2-injected', name: 'Browser wallet', icon: '', rdns: 'injected' }, provider: p }) })); };
globalThis.addEventListener?.('eip6963:requestProvider', announceWc);
const evm = makeEvmWallet({ secp, sha256, hmac, keccak256: keccak_256, bytesToHex, hexToBytes, prfBytesToScalar: (b) => b, netName: 'mainnet' });
const S = { key: null, address: null, provider: null };
const provider = () => S.provider || evm.provider();

// A small sheet to choose among the wallets this browser has (each announces itself, EIP-6963, with its name and icon). The wallet module remembers
// the one picked and goes straight to it next time.
function pick(list) {
  return new Promise((done) => {
    const d = document.createElement('dialog'); d.className = 'review wpick';
    const box = document.createElement('div'); box.className = 'rbox';
    const h = document.createElement('h2'); h.className = 'rtitle'; h.textContent = 'Connect a wallet'; d.setAttribute('aria-label', h.textContent); box.append(h);
    const ul = document.createElement('div'); ul.className = 'wlist';
    let answer = null;
    for (const w of list) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'wrow';
      // an icon is shown only as a data: image (the page loads nothing from elsewhere)
      if (/^data:image\/(svg\+xml|png|webp|jpeg|gif)[;,]/i.test(String(w.icon || ''))) { const i = document.createElement('img'); i.src = w.icon; i.alt = ''; i.width = i.height = 28; b.append(i); }
      else { const i = document.createElement('span'); i.className = 'wicon'; i.setAttribute('aria-hidden', 'true'); b.append(i); }
      const t = document.createElement('span'); t.textContent = w.name || 'Browser wallet'; b.append(t);
      if (w.walletConnect) { const n = document.createElement('small'); n.textContent = 'A phone wallet, through the WalletConnect relay'; t.append(document.createElement('br'), n); }
      b.addEventListener('click', () => { answer = w.uuid || null; d.close(); });
      ul.append(b);
    }
    box.append(ul);
    const c = document.createElement('button'); c.type = 'button'; c.className = 'pill'; c.textContent = 'Cancel';
    c.addEventListener('click', () => d.close());
    const row = document.createElement('div'); row.className = 'rbtns'; row.append(c); box.append(row);
    d.append(box);
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => { d.remove(); done(answer); });
    document.body.append(d); d.showModal(); ul.querySelector('button')?.focus();
  });
}

const WRONG_NETWORK = 'Switch your wallet to Ethereum mainnet. Nothing was sent.';
// The wallet's network, read at sign-in and whenever it changes: nothing is proven or sent while it is another network.
async function readChain() { try { S.chainId = Number(BigInt(await provider().request({ method: 'eth_chainId' }))); } catch { S.chainId = null; } return S.chainId; }
async function ensureMainnet() {
  if (await readChain() === 1) return true;
  try { await provider().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] }); } catch { /* the wallet said no, or cannot switch */ }
  return (await readChain()) === 1;
}
// a press that starts a proof or a transaction waits for mainnet first. It is let through again once the wallet is on it, and only if it still means
// the same thing: the tab, the card's form and the button's words as they were.
const meant = (b) => JSON.stringify([document.querySelector('[data-tab][aria-selected="true"]')?.dataset.tab, ui.state.mode, ui.state.asset?.id, ui.state.amount, ui.state.recipient, b?.textContent?.trim(), b?.dataset.swap, b?.dataset.act]);
let switching = false;
document.addEventListener('click', (e) => {
  const go = e.target.closest?.('[data-v2-go],[data-out-go],[data-swap]');
  if (!go || !S.address || S.chainId == null || S.chainId === 1 || go.__onMainnet) return;
  e.preventDefault(); e.stopPropagation();
  if (switching) return;   // the wallet is being asked already
  switching = true;
  // the card can draw itself again while the wallet asks: the press goes on through the button that is on the page then
  const again = go.hasAttribute('data-swap') ? `[data-swap="${go.getAttribute('data-swap')}"]` : go.hasAttribute('data-out-go') ? '[data-out-go]' : '#card [data-v2-go]', was = meant(go);
  say('Confirm the switch to Ethereum in your wallet.');
  ensureMainnet().then((ok) => {
    if (!ok) return say(WRONG_NETWORK);
    const b = go.isConnected ? go : document.querySelector(again);
    if (!b || meant(b) !== was) return say('Switched to Ethereum. Press again when you are ready.');
    say(''); b.__onMainnet = true; b.click(); b.__onMainnet = false;
  }).finally(() => { switching = false; });
}, true);
// A recovery-phrase account has no wallet until something is paid from one: the wallet is asked for then (it pays, the account stays the words').
async function fundingWallet() {
  if (S.address) return;
  if (S.key?.mode !== 'phrase') return;
  announceWc(); await new Promise((ok) => setTimeout(ok, 150)); announceInjected();
  S.address = String(await evm.connect({ pick }).then((x) => x?.address || x)).toLowerCase();
  if (!/^0x/.test(S.address)) S.address = '0x' + S.address;
  S.provider = evm.provider();
  paint();
}
// Signatures and transactions are for Ethereum: a wallet left on another network would sign a permit for that one, or send there.
async function onEthereum() {
  await fundingWallet();
  const p = provider();
  if (!p || !S.address) throw new Error('Connect an Ethereum wallet first.');
  if (!(await ensureMainnet())) throw new Error(WRONG_NETWORK);
  return p;
}
async function sendTx({ to, data, value = 0n }) {
  return (await onEthereum()).request({ method: 'eth_sendTransaction', params: [{ from: S.address, to, data, value: '0x' + BigInt(value).toString(16) }] });
}
// A receipt asked of every trusted endpoint (not the registry's): mined if any shows it mined; refused only when two show it refused and none mined
// (one endpoint alone is not believed).
// (the first endpoint that shows it mined answers at once: the others are not waited for)
function receiptVote(hash) {
  const urls = [...trustedRpcs()], heard = roll(urls.length);
  return new Promise((done) => {
    const refused = [];
    let left = urls.length;
    if (!left) return done({ state: null });
    // (an endpoint that is slow is given up on early once two others have answered, so one that is silent does not hold each look for its whole time)
    for (const [i, u] of urls.entries()) ask(u, 'eth_getTransactionReceipt', [hash], { enough: heard.enough(i) }).then((r) => { heard.said(i); return r; }, () => null).then((r) => {
      if (r?.status === '0x1') return done({ state: 'mined', receipt: r });
      if (r) refused.push(r);
      if (!--left) done(refused.length >= Math.min(2, urls.length) ? { state: 'reverted', receipt: refused[0] } : { state: null });
    });
  });
}
async function waitTx(hash) {
  for (let i = 0; i < 150; i++) {
    const v = await receiptVote(hash).catch(() => ({ state: null }));
    if (v.state === 'reverted') throw new Error('Ethereum refused the transaction.');
    if (v.state === 'mined') return v.receipt;
    await new Promise((ok) => setTimeout(ok, 4000));
  }
  throw new Error('The transaction was not seen in a block yet.');
}
configureV2Wallet({
  chainId: 1,
  exitAndCall: true,
  exodusSources: () => globalThis.__tacitV2.exodusSources?.() ?? [],
  owner: () => S.address,
  // a deposit the pool's price has moved past can be taken by no block, and the contract gives it back at once: the wallet asks the chain (`stale`) and
  // offers the take-back then, where it would otherwise wait the seven days
  staleReclaim: true,
  txStatus: async (hash) => (await receiptVote(hash)).state,
  keccak: keccak_256,
  read,
  readEach,
  // the scan's height is this page's own reading of the chain: the leader is not asked for it (its state is asked for by the card, for what it shows)
  scanState: chainState,
  // two endpoints must agree on a read, except where the person turned on "Trust only my own node" and typed exactly one: that one is then enough
  quorum: () => (ownSolo() ? 1 : 2),
  // What the emergency exit stands on (whether the chain is frozen, when a commitment was made, a settled block's time, whether an exit already paid): each asked
  // of every endpoint the page trusts and taken only when two agree (one, for a reader who trusts one node of their own). The step that follows a commitment
  // publishes two of the account's keys, so one endpoint's word that the commitment is in a block is never enough to send it.
  readAt: (to, data, block = 'latest') => agreedRead([...trustedRpcs()], ownSolo() ? 1 : 2, 'eth_call', [{ to, data }, block]),
  getBlock: (block = 'latest') => (block === 'latest' ? rpc('eth_getBlockByNumber', [block, false]) : agreedRead([...trustedRpcs()], ownSolo() ? 1 : 2, 'eth_getBlockByNumber', [block, false], { pick: (b) => [b?.number, b?.hash, b?.timestamp] })),
  getLogs,
  sendTx,
  waitTx,
  signErc2612: async (p) => { const w = await onEthereum(); const { v, r, s } = await evm.signErc2612({ ...p, owner: p.owner || S.address, provider: w }); return r + s.slice(2) + v.toString(16).padStart(2, '0'); },
  signTypedData: async (typed, who) => (await onEthereum()).request({ method: 'eth_signTypedData_v4', params: [who || S.address, JSON.stringify(typed)] }),
});

// Accounts opened so far this visit: an answer for a signature asked before one opened (24 words, or an earlier signature) is dropped, so the account on
// screen is never swapped under the reader
let opened = 0;
async function open({ signal, onStep } = {}) {
  const before = opened;
  if (reached()) throw new Error(REACHED);
  if (!(await hostOk())) throw NOT_HERE();
  // (steady.js: the first opening in this browser asks for the signature twice, and an account opens only for a wallet whose two signatures agree)
  const tell = onStep || say;
  const root = await steadyRoot({
    store: deviceStore,
    // (`guard: false`: one signature each time it is asked; the asking twice and the kept mark are steady.js's, above)
    sign: () => evm.deriveV2Root({ pick, expect: S.address, signal, guard: false }),
    account: async () => {
      S.provider = evm.provider();
      if (!S.address) { const a = await S.provider.request({ method: 'eth_accounts' }); S.address = String(a[0]).toLowerCase(); }
      return S.address;
    },
    step: (n) => tell(n === 1 ? 'Sign the Starfish wallet message in your wallet.' : 'Sign it once more. The page checks that your wallet signs the same way every time, so that this account can always be opened again.'),
    changed: () => review({ title: 'This is not the account opened here before', ok: 'Open this account', danger: true, note: 'Your wallet signed differently from the last time this address opened a Starfish account in this browser. The signature is the key, so this opens another account, and what the earlier one holds cannot be opened with it. If you did not expect this, cancel and use the wallet as it was set up before: the same device, app and account.' }),
  });
  if (!onStep) say('');
  if (before !== opened) return;
  opened++;
  S.key = { mode: 'eth', v2Root: root };
  const kept = await openSealed(root).catch(() => 'memory');
  if (kept === 'opener') say('Another page opened this one and can reach it, so your wallet\'s records are kept only while this page is open. Open the file in a tab of its own to keep them.');
}
// The account from 24 words: no wallet signature, and the Ethereum wallet (asked for at the first deposit) only pays. The root stays in this tab.
async function openPhrase({ start } = {}) {
  if (NOT_SECURE) { say(NOT_SECURE_NOTE); return false; }
  if (reached()) { say(REACHED); return false; }
  if (!(await hostOk())) { say('Cancelled. Nothing was opened.'); return false; }
  const got = await askPhrase({ start });
  if (!got) return false;
  opened++;
  S.key = { mode: 'phrase', v2Root: got.root };
  const kept = await openSealed(got.root).catch(() => 'memory');
  if (kept === 'opener') say('Another page opened this one and can reach it, so your records are kept only while this page is open. Open the file in a tab of its own to keep them.');
  await readChain().catch(() => {});
  paint(); readNow();
  const short = await (async () => { try { return (await binding()?.shortAddress?.()) || ''; } catch { return ''; } })();
  say(got.created ? 'Your new account is open. Keep your 24 words safe: they are the only way back into it.' : `Opened${short ? ` tacit2:${String(short).replace(/^tacit2:/, '').slice(0, 8)}…` : ''}. Check that this is the account you expect: a mistyped word can open a different, empty one.`);
  return true;
}
// the records are kept in this tab only if the browser would not take the sealed copy: said once, with the way to keep them
globalThis.addEventListener?.('tacit:seal-failed', () => say('This browser would not keep your records for the next visit. Back up your swaps (Settings → Swaps) and note any pending spend before you close this page.'));
globalThis.__tacitV2.openPhrase = openPhrase;
globalThis.__tacitV2.isOpen = () => !!S.key?.v2Root;
// a deposit from a phrase account needs a wallet to pay from: asked for before the card goes on (a withdrawal or a private send needs none)
globalThis.document?.addEventListener('click', async (e) => {
  if (S.key?.mode !== 'phrase' || S.address) return;
  const go = e.target.closest?.('#card [data-v2-go]');
  if (!go || ui.state.mode !== 'deposit') return;
  e.preventDefault(); e.stopImmediatePropagation();
  // the wallet's connecting draws the card again, so the button pressed is no longer on the page: the press goes on through the one that is
  try { await fundingWallet(); (document.querySelector('#card [data-v2-go]') || go).click(); } catch (er) { say(er?.code === 4001 ? 'Cancelled. Nothing was changed.' : er?.message || String(er)); }
}, true);
async function connect() {
  if (NOT_SECURE) { say(NOT_SECURE_NOTE); return; }
  if (reached()) { say(REACHED); return; }
  say('');
  try {
    announceWc(); await new Promise((ok) => setTimeout(ok, 150)); announceInjected();
    S.address = String(await evm.connect({ pick }).then((x) => x?.address || x)).toLowerCase();
    if (!/^0x/.test(S.address)) S.address = '0x' + S.address;
    S.provider = evm.provider();
    // (`signing`: this press is asking for the signature, so the card does not offer to ask a second time)
    S.key = { mode: 'eth', signing: true };
    paint();
    await readChain();
    try { S.provider?.on?.('chainChanged', (c) => { S.chainId = Number(BigInt(c)); }); } catch { /* the wallet has no events */ }
    if (S.chainId != null && S.chainId !== 1) say('Your wallet is on another network. Switch it to Ethereum mainnet before you deposit, send or withdraw.');
    await open();
    paint(); readNow();
  } catch (e) { if (e?.code !== 4001) console.error('starfish connect:', e); say(e?.code === 4001 ? 'Cancelled. Nothing was changed.' : e?.message || String(e)); }   // (a reader's own Cancel is not an error)
  if (S.key?.signing) S.key = { mode: 'eth' };
  paint();
}
const ui = createV2Ui({
  // (a withdrawal of ETH to an address that runs code is said to be one the contract may have to hold: code-note.js)
  confirmSpend: async (i) => reviewSpend(await withCodeNote(i, (a) => rpc('eth_getCode', [a, 'latest']))),
  confirmPost: ({ fee, bytes, what }) => review({ title: 'Post your spend to Ethereum?', ok: 'Post to Ethereum', rows: [...(what ? [['Spend', what]] : []), ['What', `Your spend, ${Math.round(Number(bytes) / 1000)} KB of data, posted straight to the Starfish contract`], ['Escrow', fee ? `${formatValue(BigInt(fee) / 10n ** 10n, 8)} ETH, held for the leader that lands the block taking it` : 'None'], ['Also', 'Network gas, paid from your connected wallet']], note: 'A block must then take your spend, in order. This does not move your funds by itself.' }),
  confirmAnyway: (reason) => review({ title: 'Post it to Ethereum anyway?', ok: 'Post anyway', danger: true, rows: [['The node said', String(reason || '')]], note: 'This page could not check that the spend\'s notes are unspent. Posting costs Ethereum gas even if the spend cannot land.' }),
  getWallet: () => S.key,
  getAddress: async () => { await fundingWallet().catch(() => {}); return S.address; },
  connect,
  notify: say,
  resign: async (o) => { if (S.key?.mode === 'phrase') await openPhrase(); else await open(o); paint(); },
  canResign: () => !!S.address || S.key?.mode === 'phrase',
});
// Leaving while a proof is being made or sent loses it: the browser asks first
globalThis.addEventListener?.('beforeunload', (e) => {
  if (ui.state.busy || globalThis.__tacitApp?.busy?.()) { e.preventDefault(); e.returnValue = ''; }
});
// A read that began before the key was open knows nothing of it: wait for that one, then read again with the key.
const readNow = async () => {
  for (let i = 0; i < 4; i++) {
    try { await ui.refresh(); ui.state.readAt = 0; await ui.refresh(); paint(); if (ui.state.balances) return; } catch { /* read again below */ }
    ui.state.readAt = 0;
    await new Promise((ok) => setTimeout(ok, 4000 * (i + 1)));
  }
};
function paint() {
  globalThis.__tacitApp?.sync?.();
  $('who').textContent = S.address ? `${S.address.slice(0, 6)}…${S.address.slice(-4)}` : '';
  // the header button: Connect wallet, then Sign to open, then the connected address with a dot (pressing it offers to disconnect)
  const cb = $('connect'), open = !!S.key?.v2Root;
  cb.classList.toggle('is-on', open);
  // (a phrase account is not its paying wallet, whose address is not shown as the account's)
  if (open) { const d = document.createElement('i'), t = document.createElement('span'), phrase = S.key.mode === 'phrase'; d.className = 'cdot'; d.setAttribute('aria-hidden', 'true'); t.textContent = !phrase && S.address ? `${S.address.slice(0, 6)}…${S.address.slice(-4)}` : 'Phrase account'; cb.replaceChildren(d, t); cb.title = 'Open. Press to close it.'; cb.setAttribute('aria-label', !phrase && S.address ? `Connected as ${S.address}. Press to disconnect.` : 'Opened with a recovery phrase. Press to close it.'); }
  else {
    if (S.address) cb.textContent = 'Sign to open';
    else { const w = document.createElement('span'); w.className = 'wide'; w.textContent = ' wallet'; cb.replaceChildren('Connect', w); }
    cb.removeAttribute('title'); cb.removeAttribute('aria-label');
  }
  ui.render({ root: $('card'), accountRoot: $('acct') });
  globalThis.__tacitApp?.after?.();
}
// What this device holds for an account: plain activity, which can go at any time, and records that may still be needed (shared-store.js).
function deviceData() {
  const ls = globalThis.localStorage, keys = [];
  for (let i = 0; ls && i < ls.length; i++) { const k = ls.key(i); if (/^tacit-v2-/.test(k)) keys.push(k); }
  // how many unfinished spends and swaps a key holds (one key holds all of an account's)
  const unfinished = (k) => { try { const v = JSON.parse(ls.getItem(k)); return Array.isArray(v) ? v.filter((r) => !/landed|done|refunded|finished/i.test(String(r?.status || ''))).length : v ? 1 : 0; } catch { return 1; } };
  const open = keys.filter((k) => /^tacit-v2-(pending|intents|exodus-payout):/.test(k) && unfinished(k) > 0);
  return { keys, open, count: open.reduce((n, k) => n + unfinished(k), 0) };
}
function clearDevice(all) {
  // (the wallet writes the blocks it scanned a moment after its scan answers: one still waiting is not written after this)
  configureV2Wallet({ keepNothing: true });
  const ls = globalThis.localStorage, { keys } = deviceData();
  // (your endpoints and leaders are this page's settings, not the account's: clearing an account leaves them, as Settings → Reset removes them)
  for (const k of keys) if (k !== STORE && (all || !KEEPERS.test(k))) ls.removeItem(k);
  for (const db of ['tacit-starfish-scan', 'tacit-starfish-wallet']) try { indexedDB.deleteDatabase(db); } catch { /* none here */ }
}
function backupFile() {
  const rows = Object.fromEntries(Object.entries(exportRecords()).filter(([k]) => KEEPERS.test(k)));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ kind: 'tacit-v2-records', at: new Date().toISOString(), rows }, null, 1)], { type: 'application/json' }));
  a.download = `tacit-v2-records-${Date.now()}.json`; document.body.append(a); a.click(); a.remove();
}
function disconnectSheet() {
  const { open, count } = deviceData();
  // the same sheet as every other question the page asks: a dialog, closed by Cancel, Escape or a press outside it
  const sheet = document.createElement('dialog'); sheet.className = 'review';
  const box = document.createElement('div'); box.className = 'rbox';
  const p = document.createElement('h2'); p.className = 'rtitle'; p.textContent = 'Disconnect and clear this device?'; sheet.setAttribute('aria-label', p.textContent);
  const fine = document.createElement('p'); fine.className = 'rnote';
  // (this clears the browser, not one account: what is said covers every account that was opened here)
  fine.textContent = open.length ? `The activity list of every account used in this browser is cleared. ${count} record${count === 1 ? '' : 's'} of spends or swaps not finished yet ${count === 1 ? 'is' : 'are'} kept, so you can still force or refund them; tick below to clear them too. Your notes are on Ethereum and come back when you sign in again.` : 'The activity list, and everything else this page kept in this browser for every account used here, is cleared. Your notes are on Ethereum and come back when you sign in again.';
  const lab = document.createElement('label'); lab.className = 'rnote';
  const all = document.createElement('input'); all.type = 'checkbox';
  lab.append(all, ' Also clear unfinished spends, swaps and refund boxes (saved to a file first; Settings → Swaps → Restore a backup reads it back)');
  const go = document.createElement('button'); go.type = 'button'; go.className = 'pill go danger'; go.textContent = 'Disconnect and clear';
  const keepBtn = document.createElement('button'); keepBtn.type = 'button'; keepBtn.className = 'pill'; keepBtn.textContent = 'Disconnect, keep activity';
  const no = document.createElement('button'); no.type = 'button'; no.className = 'pill'; no.textContent = 'Cancel';
  go.addEventListener('click', async () => {
    // records that may still be needed to get money back are saved to a file first
    if (all.checked && open.length) backupFile();
    clearDevice(all.checked);
    if (all.checked) closeSealed(true); else await flushSealed();
    forgetOpened(S.key?.mode === 'eth' ? S.address : null, deviceStore);
    await wc.endSession(); await forget(); location.reload();
  });
  keepBtn.addEventListener('click', async () => { await flushSealed(); await wc.endSession(); await forget(); location.reload(); });
  no.addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  sheet.addEventListener('close', () => sheet.remove());
  const btns = document.createElement('div'); btns.className = 'rbtns'; btns.append(no, keepBtn, go);
  box.append(p, fine, ...(open.length ? [lab] : []), btns); sheet.append(box); document.body.append(sheet); sheet.showModal(); no.focus();
}
$('connect').addEventListener('click', () => {
  if (!S.key?.v2Root) return connect();
  disconnectSheet();
});
globalThis.addEventListener('tacit:evm-accounts', (e) => {
  const a = e.detail?.accounts?.[0];
  if (a && String(a).toLowerCase() === S.address) return;
  // a phrase account does not hang on the wallet: another account there only changes who pays next
  if (S.key?.mode === 'phrase') { S.address = a ? String(a).toLowerCase() : null; paint(); return; }
  if (S.key) location.reload();
});

// ---- the app around the wallet: tabs, leaders, force, receive, checks -----------------------------------------------------------------------
const binding = () => (S.key?.v2Root ? globalThis.__tacitV2Wallet?.forRoot?.(S.key.v2Root) || globalThis.__tacitV2Wallet : null);
const app = globalThis.__tacitApp = mountApp({ $, ui, S, settings, saveSettings, DEFAULTS, shared: SHARED_ORIGIN, endpoints, solo, registryRpcs, rpc, read, chain, leaderFetch, landing, binding, say, keccak: keccak_256, bytesToHex, hexToBytes, crossRead, readRegistry: (urls) => readRegistry(urls, { store }), paint: () => paint(), connect: () => connect() });
(async () => {
  const code = document.getElementById('app-code')?.textContent ?? '';
  // a data: or blob: page is not a secure context: there is no crypto.subtle, and the line that shows the script's hash is left out
  if (!globalThis.crypto?.subtle) return;
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  app.setScriptHash(Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join(''));
})();

// The wallet is opened by a signature on each visit and is never kept on this device: drop anything an older copy of this page kept.
forget();
paint();
