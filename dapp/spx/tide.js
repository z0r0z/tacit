// The Tide Pool on the SPX page: SPX held in the V1 DeFi pool, as notes, as SPX/ETH or SPX/TAC liquidity, or farming, moves in one press into
// the Tide Pool's SPX/WETH LP slot, where it earns the pair's swap fees and a share of every private spend's fee.
//
// The V1 side is the ordinary V1 operations the page already runs (farm exit, liquidity out, private withdrawal), each paying one deposit box of
// the reader's Tide Pool keys. TideBoxes (contracts/starfish/src/TideBoxes.sol) then turns the box's ETH and SPX into SPX/WETH LP, wraps it into
// the slot's token and makes the deposit, all in one call signed by the box's owner. No new V1 operation, and no V1 key ever signs for the Tide Pool.
//
// What leaves V1 is public: each withdrawal shows the box and the amount, as any V1 withdrawal does. What is private is what follows: the deposit's
// note, and every send and exit after it. Box n of this move is the Tide Pool wallet's box MOVE_BASE + n of asset 1, so the keys alone find it again.
//
// The page (front/main.js) passes `host`: the V1 side, worked with the page's own runs and provers. This module holds the Tide Pool side.
import { walletRpcFetch, apiFetch } from '/private-route.js?cb=10220310';
import { jsonRpc } from '/json-rpc.js?cb=03f17406';
import { poolLive, selectorsWith, stepWait, liveWaits, waitText, readWaits, patchWait, addWait, stateText, ensureMainnet } from '/spx/tide-lp.js?cb=9ec69dce';

// The deployment. `chain` stays null until the Tide Pool is on mainnet: the panel then shows the plan and holds its button. A local stack or a
// fork names its own with globalThis.__tacitTide.deployment, set before this module loads.
const MAINNET = {
  chainId: 1,
  asset: 1,
  // the Tide Pool's final mainnet addresses (vanity, fixed before deploy). Whether they hold code yet is asked of Ethereum when the page opens (tideLive), so the
  // page turns itself on once the contracts are deployed, with no edit and no rebuild.
  chain: '0x0000000042f1e6b752c846853c337fa0d767004d',
  boxes: '0xb71780e9333b7777b4eba3b0f1ae5af29e58057c',
  zap: '0x000000cedfcb50ffff83c49061a90233f0f18128',
  wrapper: '0x0000004e95b6bd00d318551d91a879d0c0cd06e5',
  // the slots' tokens, in slot order: tSPXLP, the PEPE/WETH pair itself, BOLD, tTACLP
  tokens: ['0x0000004e95b6bd00d318551d91a879d0c0cd06e5', '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f', '0x6440f144b7e50d6a8439336510312d2f54beb01d', '0x0000000ca78696ca0b994db9def34da83b3a5df0'],
  registry: null,
  seats: '0x000000a97b7798ab0a1ee1146b455ff287b6d08d',
  // no block before this can hold the Tide Pool (the head when the addresses were fixed): the wallet reads its logs from here
  born: 26_692_000,
  node: 'https://api.tacit.finance/tide',
  // the relay that sends completions and is paid from the box (server/tide-move.mjs, through the private route); null: the reader's wallet sends it
  relay: '/tide-move',
  // the address the relay must answer from (the page refuses any other before anything is signed)
  relayAddress: '0x0D48F69393164031edF0D4f4bfCC812405cC2d64',
  spx: '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c',
  pair: '0x52c77b0cb827afbad022e6d6caf2c44452edbc39',
  weth: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  // the slot's token is the pair's LP held at 10^4 (ScaledToken): one LP base unit is SCALE of it
  scale: 10_000n,
  // the zaps, exit boxes and tokens of each slot. SPX/ETH (1) is the launch; PEPE (2) and TAC (4) are built the same way and not shown; BOLD (3) is supported, never shown.
  // `lpZap`: the slot's LpDepositZap (contracts/starfish/src/LpDepositZap.sol), which deposits LP tokens a holder already has. deployed 12-24 (verified on Etherscan and Sourcify); the page shows that way in
  // only for an address set here that Ethereum then confirms (code, and its chain, asset, LP token and wrapper are this slot's: `lpZapLive` in tide-lp.js).
  slots: {
    1: { key: 'spxlp', name: 'SPX/ETH', advertised: true, tokenSymbol: 'SPX', tokenDecimals: 8, token: '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c', pair: '0x52c77b0cb827afbad022e6d6caf2c44452edbc39',
      zap: '0x000000cedfcb50ffff83c49061a90233f0f18128', wrapper: '0x0000004e95b6bd00d318551d91a879d0c0cd06e5', exitBoxes: '0x00000021b7aab53dd3f32950aadc6079bf681a53', lpZap: '0x3cf1ed7efb6813bac6f95775019405d2216fffa4' },
    2: { key: 'pepelp', name: 'PEPE/ETH', advertised: false, tokenSymbol: 'PEPE', tokenDecimals: 18, token: '0x6982508145454ce325ddbe47a25d4ec3d2311933', pair: '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f',
      zap: '0x00000021bd2c6a18c53d3eeeaded21cecf08cbc1', wrapper: '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f', exitBoxes: '0x00000061df62aa831bc4371bb4ff63fe21f72f1c', lpZap: '0x85d9358307227013db13384490f60463238aad5c' },
    3: { key: 'bold', name: 'BOLD', advertised: false, tokenSymbol: 'BOLD', tokenDecimals: 18, token: '0x6440f144b7e50d6a8439336510312d2f54beb01d', wrapper: '0x6440f144b7e50d6a8439336510312d2f54beb01d',
      lpZap: '0xf6d8865e00949fee287d2d2c5940cbd2363ed1eb' },   // slot 3's LpDepositZap (12-24, verified): BOLD by its own permit; the slot's token is BOLD itself
    4: { key: 'taclp', name: 'TAC/ETH', advertised: false, tokenSymbol: 'TAC', tokenDecimals: 18, tokenPlaces: 2, token: '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', pool: '0x0155358241411db868ba714ae7c83a27087e3d6e',
      zap: '0x00000015260cf6bca2af92b72ea04275a2a1502d', wrapper: '0x0000000ca78696ca0b994db9def34da83b3a5df0', exitBoxes: '0x00000087de4cc3f44d9a8140965636be8b040123', bps: 10, lpPerUnit: 10n ** 11n, lpZap: '0xb24d3fdb731ec918abc1022aff886ac958da24b5' },
  },
};
export const TIDE = Object.freeze({ ...MAINNET, ...(globalThis.__tacitTide?.deployment || {}) });
export const TIDE_ASSETS = Object.freeze([
  { id: 1, key: 'spxlp', symbol: 'SPX/ETH LP', name: 'SPX/WETH liquidity', decimals: 22 },
  { id: 2, key: 'pepelp', symbol: 'PEPE/ETH LP', name: 'PEPE/WETH liquidity', decimals: 18 },
  { id: 3, key: 'bold', symbol: 'BOLD', name: 'BOLD', decimals: 18 },
  { id: 4, key: 'taclp', symbol: 'TAC/ETH LP', name: 'TAC/ETH Precision liquidity', decimals: 17 },
]);
// The wallet caps what it pays a node's fee at, and its own floors are written for the Starfish beta's asset numbers (this pool's slot 2 would get none, and a small
// spend would be refused). The panel prices each slot here as it reads it, and the cap is then 5% of the spend or FEE_CAP_WEI worth of the slot, whichever is more.
export const FEE_CAP_WEI = 10n ** 16n;
// A deposit has to cover its shares at the rate when its block lands, and every spend that lands first leaves its asset's least fee in the pool. In a
// small pool one of those moves the rate by more than the wallet's usual 0.25%, and a deposit the rate has outrun is never taken in: it has to be sent
// back (the relay does that) and made again, which costs its tip a second time. So a
// Tide deposit leaves room for DEPOSIT_SPENDS of them (the block program's MIN_FEE over the pool and its VIRTUAL units, by asset). What is not used is
// paid back to the deposit's refund address as the block lands.
const LEAST_FEE = [1_000n, 1_000_000n, 2_000_000n, 1_000n], VIRTUAL = [100_000n, 100_000_000n, 100_000_000n, 100_000n], DEPOSIT_SPENDS = 5n;
export function depositRoom(asset, chain) {
  const i = Number(asset) - 1;
  if (!(i >= 0 && i < 4)) return 25;
  const all = BigInt(chain?.pool || 0) + VIRTUAL[i];
  return Math.max(25, Math.min(1000, Number((DEPOSIT_SPENDS * LEAST_FEE[i] * 10_000n + all - 1n) / all)));   // the wallet's own floor, and depositRoomMax
}

export const unitWorth = {};   // slot id -> { sample, wei }: what `sample` value units are worth, in wei
export function feeCap(asset, amount) {
  const w = unitWorth[Number(asset)];
  if (!w || !(w.wei > 0n)) return undefined;   // not priced yet: the wallet's own rule
  const share = BigInt(amount) * 500n / 10_000n, floor = FEE_CAP_WEI * w.sample / w.wei;
  return share > floor ? share : floor;
}
export const MOVE_BASE = 0x54500000;
export const UNIT = 10n ** 10n;
// what a completion asks for is this much under what the box makes, so a price that moves between the quote and the block still covers it;
// the rest goes back into the box as LP, and the next move takes it first
export const ROOM_BPS = 10n;   // also the most a sandwich of the completion can take (the box value above the signed deposit)
const FLAG = 'tacit-tide';
const addressesSet = () => !!TIDE.chain && !!TIDE.boxes && !!TIDE.zap && Array.isArray(TIDE.tokens);
// A deployment a local stack or a fork names (globalThis.__tacitTide.deployment) is taken as it is. The mainnet one is only as live as Ethereum says: `tideLive()` asks it,
// and until it has said yes the page shows nothing new.
const INJECTED = !!globalThis.__tacitTide?.deployment;
const injected = () => INJECTED;
let LIVE = null, liveAsked = 0, asking = null;
export const deployed = () => addressesSet() && (injected() || LIVE === true);
/// Whether the Tide Pool is on mainnet and answering: it has code, and `height()` and `state()` read. Asked through the private route (the chain reader below); a yes is kept for the
/// page's life, a no is asked again after a minute. A page leaves this running on a timer, so it opens by itself once the contracts are deployed.
export async function tideLive({ c = chainOf(), sel = null, force = false } = {}) {
  if (!addressesSet()) return false;
  if (injected()) return true;
  if (LIVE === true) return true;
  if (!force && LIVE === false && Date.now() - liveAsked < 60e3) return false;
  // asked by the page's early script (spx/tide-open.js) and by the page itself: one question on its way is everyone's
  asking ||= (async () => {
    liveAsked = Date.now();
    const s = sel || selectorsWith((await import('/vendor/tacit-deps.min.js')).keccak_256);
    LIVE = await poolLive(c, TIDE, s);
    return LIVE;
  })().finally(() => { asking = null; });
  return asking;
}
/// Shown on the SPX page: once the Tide Pool is on chain (`tideLive`); before then only to a browser with localStorage['tacit-tide'] = '1' (the plan, no button).
export function tideOpen(storage = globalThis.localStorage) {
  if (deployed()) return true;
  try { return storage?.getItem(FLAG) === '1'; } catch { return false; }
}
/// The addresses a payout is lost at: everything the zaps and exit boxes refuse, over every slot.
export function deadEnds() {
  const out = new Set([TIDE.weth, TIDE.chain, TIDE.boxes, '0x000000000022d473030f116ddee9f6b43ac78ba3', '0x' + '0'.repeat(40)]);
  for (const s of Object.values(TIDE.slots || {})) for (const a of [s.zap, s.pair, s.pool, s.token, s.wrapper, s.exitBoxes, s.lpZap]) if (a) out.add(a);
  return [...out].filter(Boolean).map((a) => String(a).toLowerCase());
}

const lc = (x) => String(x).toLowerCase();
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const said = (message, extra = {}) => Object.assign(new Error(message), { said: true }, extra);
/// A yes or no, asked in the page's own sheet (/ask.js) in place of the browser's "tacit.finance says" box. Where `confirm` is not the browser's own (a test's, an
/// embedder's) or there is no page to draw on, that is asked as before and its answer comes back at once; in a page the answer is a promise. Callers await it.
const BROWSERS_OWN = /\{\s*\[native code\]\s*\}\s*$/;
export function askYes(text, opts) {
  const c = globalThis.confirm, native = () => (typeof c === 'function' ? !!c(text) : false);
  if (!globalThis.document?.body || typeof c !== 'function' || !BROWSERS_OWN.test(Function.prototype.toString.call(c))) return native();
  return import('/ask.js?cb=34b00aa3').then((m) => m.ask(text, opts), native);
}

// Bind the question and the eventual wait row to the wallet that started the action.
// Its keys can be opened during preparation, but must still be open when approving.
export function spendSession(host, ask) {
  const pub = host().pub(), address = host().address();
  const check = () => {
    const h = host();
    if (!pub || h.pub() !== pub || h.address() !== address || !h.root()) {
      throw said('Wallet changed or locked. This step stopped. Check the original wallet and any earlier steps before continuing.');
    }
    return true;
  };
  return { pub, checkSession: check, confirm: async info => {
    check();
    const yes = await ask(info);
    if (yes) check();
    return yes;
  } };
}
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

// What a person is told of a failure: the sentence the page or the wallet made for them, or one of ours; never a status line, a parser's complaint, a JSON-RPC body, a
// node's name or hex. `what`: 'read' for something asked of Ethereum or the node (nothing was sent), 'send' for a step that sends (the wallet's own words, "Nothing was sent",
// are used when it has them).
const CANCELLED = /user (rejected|denied|cancell?ed)|rejected the request|request (was )?rejected|denied transaction|cancell?ed|declined/i;
const RAW = /[{}<>[\]]|0x[0-9a-f]{8,}|https?:|\bundefined\b|\bNaN\b|\bat \S+:\d+|Unexpected|is not valid|JSON|Failed to fetch|NetworkError|Load failed|\bECONN|ETIMEDOUT|\brpc\b|header not found|\bhttp \d{3}\b|\bnode returned \d|SyntaxError|TypeError|ReferenceError|execution reverted|\bstatus\b \d/i;
export function plainError(e, what = 'send') {
  const m = String(e?.message ?? e ?? '').replace(/\s+/g, ' ').trim();
  const plain = m.length <= 320 && !RAW.test(m) && /^[A-Z0-9].*[.!?…]$/.test(m);
  if (e?.said && plain) return m;   // made for the reader (it may say a step before it was sent: kept as it is)
  if (e?.code === 4001 || e?.code === 'ACTION_REJECTED' || CANCELLED.test(m)) return 'Cancelled. Nothing was sent.';
  if (plain) return m;
  return what === 'read' ? 'Ethereum could not be read just now. Try again in a moment.' : 'That did not go through, and nothing was sent. Try again in a moment.';
}
const shortAddr = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;
const sum = (xs, f = (x) => x) => xs.reduce((a, x) => a + BigInt(f(x) ?? 0), 0n);

// ---- the plan: what moves, in what order --------------------------------------------------------------------------------------------------
//
// holdings (from the host, values in V1 units: SPX in its unit, ETH in 1e-8 ETH, TAC in 1e-8 TAC):
//   spx:   [{ key, units }]                                       SPX notes not held by another action
//   lps:   [{ key, pid, pair, units, spx, other, otherKind }]     liquidity notes, with what taking them out gives (otherKind 'eth' or 'tac')
//   farms: [{ key, pid, pair, shares, spx, other, otherKind, unlockAt }]   farm positions on those pools
// Liquidity and farms that hold no SPX are not this move's.
export function planMove(h, now = Math.floor(Date.now() / 1000), pick = () => true) {
  const steps = [], kept = [];
  const farms = (h.farms || []).filter((f) => BigInt(f.spx || 0) > 0n && pick(`farm:${f.key}`));
  const lps = (h.lps || []).filter((l) => BigInt(l.spx || 0) > 0n && pick(`lp:${l.key}`));
  const notes = pick('spx') ? (h.spx || []) : [];
  const open = farms.filter((f) => !(Number(f.unlockAt || 0) > now));
  for (const f of farms) if (!open.includes(f)) kept.push({ id: `farm:${f.key}`, why: 'locked', until: Number(f.unlockAt) });
  for (const f of open) steps.push({ id: `farm:${f.key}`, kind: 'farm', key: f.key, pid: f.pid, pair: f.pair });
  for (const l of lps) steps.push({ id: `lp:${l.key}`, kind: 'lp', key: l.key, pid: l.pid, pair: l.pair });
  const out = [...open, ...lps];
  const spx = sum(notes, (n) => n.units) + sum(out, (x) => x.spx);
  const eth = sum(out.filter((x) => x.otherKind === 'eth'), (x) => x.other);
  const tac = sum(out.filter((x) => x.otherKind === 'tac'), (x) => x.other);
  // unclaimed TAC rewards of the farm positions that leave: leaving a farm gives up what is not claimed, so the host claims first when it is worth the relay's fee
  const pending = sum(open, (x) => x.pending);
  if (spx > 0n) steps.push({ id: 'spx', kind: 'spx' });
  if (eth > 0n) steps.push({ id: 'eth', kind: 'eth' });
  if (spx > 0n || eth > 0n) steps.push({ id: 'box', kind: 'box' });
  return { steps, spx, eth, tac, pending, kept };
}
const PAIR_WORD = (pair) => String(pair || '').replace(/cETH/g, 'ETH');
export function stepLabel(s) {
  if (s.kind === 'farm') return `Out of your ${PAIR_WORD(s.pair)} farm`;
  if (s.kind === 'lp') return `Your ${PAIR_WORD(s.pair)} liquidity out`;
  if (s.kind === 'spx') return 'SPX to your Tide Pool box';
  if (s.kind === 'eth') return 'The ETH beside it, to the same box';
  return 'Into the Tide Pool, private';
}

/// The units a completion asks for, from what the box makes of the slot's token (`made`, base units) less the tip, ROOM_BPS under it.
export function unitsFor(made, tip = 0n) {
  const usable = BigInt(made) * (10_000n - ROOM_BPS) / 10_000n;
  return usable > BigInt(tip) ? (usable - BigInt(tip)) / UNIT : 0n;
}

// ---- the move's record, per V1 sign-in: which box, and which steps are done. The keys alone find the box again; this only resumes. --------
const jobKey = (pub) => `tacit-tide-move-v1:${String(pub).slice(0, 16)}`;
export function readJob(pub, storage = globalThis.localStorage) {
  try {
    const j = JSON.parse(storage.getItem(jobKey(pub)) || 'null');
    return j && j.v === 1 && Number.isSafeInteger(j.n) && /^0x[0-9a-f]{40}$/.test(j.box) && Array.isArray(j.steps) ? j : null;
  } catch { return null; }
}
export function writeJob(pub, job, storage = globalThis.localStorage) {
  try { if (job) storage.setItem(jobKey(pub), JSON.stringify(job)); else storage.removeItem(jobKey(pub)); } catch { /* the keys still find the box */ }
}
/// A new move into box `n` (at `box`), with the steps of `plan` and the ETH notes held now: only ETH that arrives after this is the move's.
/// SPX notes held now are kept out too when the reader left "Private SPX" out (`spxKeys`): then only the SPX the liquidity steps free is sent.
// A job names the deployment it began on (its boxes contract and chain): pressed again on another one, it stops before anything is sent.
export const newJob = (n, box, plan, ethKeys, spxKeys = []) => ({ v: 1, n, box: lc(box), dep: [lc(TIDE.boxes || ''), lc(TIDE.chain || '')].join(':'), steps: plan.steps, done: [], sent: [], kinds: [], eth0: [...ethKeys], spx0: [...spxKeys], at: Date.now() });

// ---- chain reads: every read that names a box goes through the private route or not at all -----------------------------------------------
const URLS = ['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];
const SEL = { balanceOf: '70a08231', quoteMint: 'f69efc19', getReserves: '0902f1ac', totalSupply: '18160ddd' };
let node = null;
export function chainOf() {
  if (globalThis.__tacitTide?.chain) return globalThis.__tacitTide.chain;
  if (!node) {
    const rpc = jsonRpc(URLS, walletRpcFetch(1, { sensitive: () => true }));
    node = { rpc, read: (to, data) => rpc('eth_call', [{ to, data }, 'latest']) };
  }
  return node;
}
const asWord = (x, i = 0) => { const s = String(x || '').replace(/^0x/, ''); if (s.length < 64 * (i + 1)) throw said('Ethereum could not be read just now. Try again in a moment.'); return BigInt('0x' + s.slice(64 * i, 64 * i + 64)); };
/// What a box of slot `id` can be made of: the pool's other token, its LP, the slot's own token (`wrapper`), the zap that makes LP (none for BOLD, whose slot holds the token
/// itself), and the LP base units in one value unit. TideBoxes was deployed with these zaps (its `zapOf`).
export function boxParts(id = TIDE.asset) {
  if (Number(id) === TIDE.asset) return { id: TIDE.asset, token: TIDE.spx, lp: TIDE.pair, wrapper: TIDE.wrapper, zap: TIDE.zap, per: UNIT / TIDE.scale, sym: 'SPX', dec: 8, lpName: 'SPX/ETH LP' };
  const s = TIDE.slots?.[id];
  if (!s) throw said('The Tide Pool has no such slot.');
  const zap = s.zap || null, lp = s.pool || s.pair || null;
  return { id: Number(id), token: zap ? s.token : null, lp: lp && lc(lp) !== lc(s.wrapper) ? lp : null, wrapper: s.wrapper, zap, per: s.lpPerUnit || UNIT, sym: s.tokenSymbol, dec: s.tokenDecimals, lpName: zap ? `${s.name} LP` : s.tokenSymbol };
}
/// What box `address` of slot `id` holds of what a completion uses: ETH, the pool's other token (`spx`, named for the first slot), its LP and the slot's token (base units), and whether it was ever used.
export async function boxHolds(address, c = chainOf(), id = TIDE.asset) {
  const p = boxParts(id), bal = (t) => (t ? c.read(t, `0x${SEL.balanceOf}${word(address)}`).then(asWord) : 0n);
  const [code, eth, spx, lp, wrapped] = await Promise.all([
    c.rpc('eth_getCode', [address, 'latest']), c.rpc('eth_getBalance', [address, 'latest']).then(BigInt), bal(p.token), bal(p.lp), bal(p.wrapper),
  ]);
  return { address: lc(address), eth, spx, lp, wrapped, created: code !== '0x', used: code !== '0x' || eth > 0n || spx > 0n || lp > 0n || wrapped > 0n };
}
/// The slot's token box `b` makes, by its zap's own quote of the LP its ETH and token mint (base units). A slot with no zap makes nothing of anything but its own token.
export async function boxMakes(b, c = chainOf(), id = TIDE.asset) {
  const p = boxParts(id);
  const minted = p.zap && (b.eth > 0n || b.spx > 0n) ? asWord(await c.read(p.zap, `0x${SEL.quoteMint}${word(b.eth)}${word(b.spx)}`)) : 0n;
  return b.wrapped + (b.lp + minted) * UNIT / p.per;
}
/// What `lp` base units of the pair are worth: { spx (base units), eth (wei) }. A public read of the pair: it names no one.
export async function lpWorth(lp, c = chainOf()) {
  const [r, s] = await Promise.all([c.read(TIDE.pair, `0x${SEL.getReserves}`), c.read(TIDE.pair, `0x${SEL.totalSupply}`)]);
  const r0 = asWord(r, 0), r1 = asWord(r, 1), ts = asWord(s);
  if (!ts) return { spx: 0n, eth: 0n };
  const spxFirst = lc(TIDE.spx) < lc(TIDE.weth);
  return { spx: BigInt(lp) * (spxFirst ? r0 : r1) / ts, eth: BigInt(lp) * (spxFirst ? r1 : r0) / ts };
}
/// About the LP that `spx` (base units) and `eth` (wei) make: the pair's value share, computed here from its reserves, less its
/// fee on the half that is swapped. With what that LP is worth. For the panel's figure only: a completion asks the zap again.
export async function estimate(spx, eth, c = chainOf()) {
  if (spx <= 0n && eth <= 0n) return { lp: 0n, spx: 0n, eth: 0n };
  // always from the pair's public reserves, never by asking the zap with the person's amounts (those would name what they hold to the RPC)
  let lp;
  {
    const [r, s] = await Promise.all([c.read(TIDE.pair, `0x${SEL.getReserves}`), c.read(TIDE.pair, `0x${SEL.totalSupply}`)]);
    const spxFirst = lc(TIDE.spx) < lc(TIDE.weth), rS = asWord(r, spxFirst ? 0 : 1), rE = asWord(r, spxFirst ? 1 : 0), ts = asWord(s);
    if (!rS || !rE || !ts) return null;
    const value = spx * rE / rS + eth;   // in wei
    lp = value * ts / (2n * rE) * 9_985n / 10_000n;
  }
  return { lp, ...await lpWorth(lp, c) };
}
/// Every box of this move these keys have used, oldest first, and the first never used. `from`: where the numbers start (the receiving addresses have a range of their own).
export async function scanBoxes(w, c = chainOf(), { misses = 3, max = 256, from = 0, id = TIDE.asset } = {}) {
  const used = [];
  let next = null;
  for (let n = from, miss = 0; miss < misses && n < from + max; n += 3) {
    const got = await Promise.all([n, n + 1, n + 2].map(async (k) => ({ n: k, ...await boxHolds(lc(await w.boxAt(MOVE_BASE + k, id)), c, id) })));
    for (const b of got) { if (b.used) { used.push(b); miss = 0; } else { if (next == null) next = b; miss++; } }
  }
  if (next == null) throw said('No unused deposit box was found. Try again in a moment.');
  return { used, next };
}

// ---- receiving: addresses anyone can pay, by a plain transfer: ETH, the pool's other token or its LP, in any mix (BOLD's slot takes BOLD) ---------------
//
// Each is a box like the move's (TideBoxes: only the reader's keys sign for what is in it), numbered from inboxFrom(slot) up, so the move never lists one as its own, no two
// slots share an owner key (one key on chain in two slots would tie them), and the keys
// alone find them all again. What arrives is swept into the pool by completeInto, in one transaction: the LP it makes and the deposit happen together or not at all.
export const INBOX = 0x10000;
export const inboxFrom = (id) => INBOX * Number(id);
const inboxKnown = new Set();
// Refund checks must only use addresses discovered for this wallet and slot.
const refundInboxes = new WeakMap();
/// -> { next: the first address never used, arrived: [{ ...box, made, small }] those holding something, tip }. `small`: under ten times the relay's tip, which completeInto will not sign for.
export async function readInbox(w, c = chainOf(), id = TIDE.asset) {
  const { used, next } = await scanBoxes(w, c, { from: inboxFrom(id), id });
  const slots = refundInboxes.get(w) || new Map();
  const known = slots.get(id) || new Set();
  const addresses = new Set(known);
  for (const b of [...used, next]) {
    inboxKnown.add(b.address);
    addresses.add(b.address);
  }
  if (addresses.size !== known.size) slots.set(id, addresses);
  refundInboxes.set(w, slots);
  const full = used.filter((b) => b.eth > 0n || b.spx > 0n || b.lp > 0n || b.wrapped > 0n);
  const tip = TIDE.relay ? (await relayQuote(id).catch(() => null))?.tip ?? null : null;   // read with nothing arrived too: it sets the least a payment should be
  const arrived = await Promise.all(full.map(async (b) => { const made = await boxMakes(b, c, id); return { ...b, made, small: unitsFor(made, tip ?? 0n) <= 0n || (tip != null && tip * 10n > made) }; }));
  return { next, arrived, tip };
}
/// Whether `address` is one of the receiving addresses read so far.
export const isInbox = (address) => inboxKnown.has(lc(address));

// ---- the relay (when there is one): it sends the completion and takes its tip in the slot's token ------------------------------------------
let routed = null;
const relayFetch = (path, init) => {
  const url = `https://api.tacit.finance${TIDE.relay}${path}`;
  if (globalThis.__tacitTide?.relayFetch) return globalThis.__tacitTide.relayFetch(url, init);
  routed ||= apiFetch({ fetchImpl: () => Promise.reject(said('The private route is not answering. Try again in a minute.', { routeDown: true })), ask: () => false });
  return routed(url, init);
};
// Before anything irreversible: the Tide Pool's node must answer through the private route, or the completion could be neither proved nor announced
// once the V1 withdrawals into the box have been made.
let routedNode = null;
export async function nodePreflight() {
  if (!deployed()) return;
  const url = `${TIDE.node}/fee`;
  let r;
  try {
    if (globalThis.__tacitTide?.nodeFetch) r = await globalThis.__tacitTide.nodeFetch(url);
    else { routedNode ||= apiFetch({ fetchImpl: () => Promise.reject(said('The private route is not answering. Try again in a minute.', { routeDown: true })), ask: () => false }); r = await routedNode(url); }
  } catch { throw said('The Tide Pool node is not answering through the private route. Nothing was moved: try again in a minute.'); }
  if (!r?.ok) throw said('The Tide Pool node is not answering. Nothing was moved: try again in a minute.');
}
/// A read-only GET of the Tide Pool's node (a path such as '/state'), through the private route. → { ok, json } | { ok: false, status: 404 } | { ok: false, down: true }: never throws,
/// so a page that polls it keeps the last thing it knew when the node does not answer.
export async function nodeGet(path) {
  const url = `${TIDE.node}${path}`;
  try {
    let r;
    if (globalThis.__tacitTide?.nodeFetch) r = await globalThis.__tacitTide.nodeFetch(url);
    else { routedNode ||= apiFetch({ fetchImpl: () => Promise.reject(said('The private route is not answering. Try again in a minute.', { routeDown: true })), ask: () => false }); r = await routedNode(url); }
    if (r?.status === 404) return { ok: false, status: 404 };
    if (!r?.ok) return { ok: false, down: true, status: r?.status };
    return { ok: true, json: await r.json() };
  } catch { return { ok: false, down: true }; }
}
/// Where a transaction can be looked at (a link the reader may open; the page itself never fetches it).
export const txUrl = (hash) => (/^0x[0-9a-f]{64}$/i.test(String(hash || '')) ? `https://etherscan.io/tx/${hash}` : null);
/// What the stage model reads for one followed spend: the node's receipt of it, Ethereum's height, and its deposit's own transaction. Each read fails on its own: a node that does not
/// answer is `down`, and the others still show.
export async function readWaitState(item, { c = chainOf(), sel = null } = {}) {
  const s = sel || await selectors();
  const out = { receipt: null, chainHeight: null, tx: null, down: false };
  await Promise.all([
    nodeGet(`/receipt/${encodeURIComponent(item.id).replace(/%3A/gi, ':')}`).then((r) => { if (r.ok) out.receipt = r.json; else if (r.status === 404) out.receipt = { status: 'missing' }; else out.down = true; }),
    Promise.resolve().then(() => c.read(TIDE.chain, `0x${s.height}`)).then((w) => { out.chainHeight = Number(asWord(w)); }).catch(() => {}),
    item.tx ? Promise.resolve().then(() => c.rpc('eth_getTransactionReceipt', [item.tx])).then((r) => { out.tx = r?.status === '0x1' ? 'mined' : r?.status === '0x0' ? 'reverted' : null; }).catch(() => {}) : null,
  ]);
  return out;
}
/// The pool's block height (Ethereum's `height()`) and the deposits the node counts as waiting for a block: { height, deposits }, each null when it could not be read.
export async function readPoolState({ c = chainOf(), sel = null } = {}) {
  const s = sel || await selectors();
  const [h, st] = await Promise.all([Promise.resolve().then(() => c.read(TIDE.chain, `0x${s.height}`)).then((w) => Number(asWord(w))).catch(() => null), nodeGet('/state')]);
  const n = st.ok ? Number(st.json?.deposits) : NaN;
  return { height: h, deposits: Number.isInteger(n) && n >= 0 ? n : null };
}
/// Hands a stage to the animation made apart (`window.lunaWait.show(stage)`), when the page has one. A missing or broken animation never reaches the flow.
const LUNA_STAGES = new Set(['fee', 'sending', 'approve', 'sign', 'proof', 'wallet', 'sent', 'accepted', 'waiting', 'proving', 'landing', 'done']);
const LUNA_END = new Set(['refused', 'reverted', 'error']);
/// `since` (ms): when this wait began, so a reload shows the time since the deposit, not since the page opened.
export function lunaShow(stage, { since = null, kind = null } = {}) { try { if (LUNA_STAGES.has(stage)) globalThis.lunaWait?.show?.(stage, { ...(since ? { since: Number(since) } : {}), ...(kind ? { kind } : {}) }); else if (LUNA_END.has(stage)) globalThis.lunaWait?.stop?.(); } catch { /* the animation is not the flow */ } }
/// Ends the animation (a refused wallet, an error): nothing in flight is left showing as if it were.
export function lunaStop() { try { globalThis.lunaWait?.stop?.(); } catch { /* the animation is not the flow */ } }
// a quote in slot `id`'s own token, which the tip is paid in: '/quote' for the first, '/quote-<id>' for the others
async function relayQuote(id = TIDE.asset) {
  let r, j;
  try { r = await relayFetch(Number(id) === TIDE.asset ? '/quote' : `/quote-${Number(id)}`); j = await r.json(); } catch { throw said('The relay is not answering right now. Try again in a minute.'); }
  if (!r.ok || !j?.ready || !/^0x[0-9a-f]{40}$/i.test(String(j.relay)) || !/^\d+$/.test(String(j.tip))) throw said('The relay is not taking moves right now. Try again in a little while.');
  if (TIDE.relayAddress && lc(j.relay) !== lc(TIDE.relayAddress)) throw said('The relay answered with an address that is not the one this deployment names. Nothing was signed.');
  return { relay: lc(j.relay), tip: BigInt(j.tip) };
}
/// Whether the relay sends this box's next completion with no tip: it was tipped to complete the box before and that deposit came back
/// (server/tide-move.mjs). A relay that does not say, or cannot, is taken as no, and the completion names the quoted tip as ever.
async function relayOwed(id, box) {
  try { const r = await relayFetch(`/owed-${Number(id)}/${lc(box)}`); return r.ok && (await r.json())?.owed === true; } catch { return false; }
}
/// Whether a move from V1 can be finished now, asked before its first step (V1 withdrawals into a box cannot be undone): the relay answers with a quote (or this
/// deployment names none, and the reader's own wallet sends the last step), and the Tide Pool's node answers. Both through the private route. -> { relay, node }
export async function moveReady() {
  if (!deployed()) return { relay: false, node: false };
  const [relay, node] = await Promise.all([TIDE.relay ? relayQuote().then(() => true, () => false) : true, nodePreflight().then(() => true, () => false)]);
  return { relay, node };
}
async function relaySubmit(data,{ onSent = () => {}, pollMs = 4000, waitMs = 12 * 60e3 } = {}) {
  let job = null;
  const r = await relayFetch('/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data }) }).catch(() => null);
  const j = await r?.json().catch(() => null);
  if (r?.ok && j?.state) job = j;
  else if (r && [400, 402, 409, 413, 429, 503].includes(r.status) && j?.error) throw said(`The relay answered: ${j.error}. Your funds are in your box; press again in a minute.`);
  const until = Date.now() + waitMs;
  for (let told = false; ; await pause(pollMs)) {
    if (job?.txHash && !told) { told = true; onSent(job.txHash); }
    if (job?.state === 'mined') return job.txHash;
    if (job && ['reverted', 'refused', 'dropped'].includes(job.state)) throw said('Ethereum did not take that completion. Your funds are in your box; press again.');
    if (Date.now() >= until) throw said('The completion has not confirmed yet. Come back in a few minutes: this picks up where it left off.', { ambiguous: true });
    if (job?.id) { try { const s = await relayFetch(`/status/${job.id}`); if (s.ok) job = await s.json(); } catch { /* asked again */ } }
  }
}

// ---- the Tide Pool wallet: the Starfish wallet module, set up for this deployment ----------------------------------------------------------
let lib = null;
export function loadWallet(host) {
  if (globalThis.__tacitTide?.walletFactory) return Promise.resolve(globalThis.__tacitTide.walletFactory);
  return (lib ||= Promise.all([import('/vendor/tacit-deps.min.js'), import('/starfish/wallet/starfish-v2-wallet.js?cb=04629df7')]).then(([d, wm]) => {
    const c = chainOf(), each = URLS.map((u) => jsonRpc([u], walletRpcFetch(1, { sensitive: () => true })));
    const v2 = (globalThis.__tacitV2 ||= {});
    v2.nodeUrl = TIDE.node;
    v2.routeFetch ||= apiFetch({ fetchImpl: () => Promise.reject(said('The private route is not answering. Try again in a minute.')), ask: () => false });
    wm.configureV2Wallet({
      chainId: TIDE.chainId,
      storeTag: 'tide',
      assets: TIDE_ASSETS,
      maxTip: feeCap,
      depositRoomBps: depositRoom,
      depositRoomMax: 1000,
      staleReclaim: true,   // a pending deposit the rate has outrun may go back at once (TidePool.reclaim), and the relay sends it
      contracts: { chain: TIDE.chain, boxes: TIDE.boxes, zap: TIDE.zap, registry: TIDE.registry, tokens: TIDE.tokens, noCaps: true,
        // the LP zaps by slot, the token each takes in, and where a payout or change is lost (the wallet refuses them as a refund or exit address)
        zaps: Object.fromEntries(Object.entries(TIDE.slots || {}).filter(([, x]) => x.zap).map(([k, x]) => [k, x.zap])),
        payTokens: Object.fromEntries(Object.entries(TIDE.slots || {}).filter(([, x]) => x.zap && x.token).map(([k, x]) => [k, x.token])),
        // the LpDepositZap of each slot that has one, and the LP token it takes (the pair, or the Precision pool)
        lpZaps: Object.fromEntries(Object.entries(TIDE.slots || {}).filter(([, x]) => x.lpZap).map(([k, x]) => [k, x.lpZap])),
        lpTokens: Object.fromEntries(Object.entries(TIDE.slots || {}).filter(([, x]) => x.lpZap && (x.pool || x.pair || x.token)).map(([k, x]) => [k, x.pool || x.pair || x.token])), deadEnds: deadEnds() },
      keccak: d.keccak_256,
      owner: () => host.address(),
      read: c.read,
      readEach: async (to, data) => (await Promise.allSettled(each.map((r) => r('eth_call', [{ to, data }, 'latest'])))).map((r) => (r.status === 'fulfilled' ? r.value : null)),
      readAt: (to, data, block = 'latest') => c.rpc('eth_call', [{ to, data }, block]),
      getBlock: (block = 'latest') => c.rpc('eth_getBlockByNumber', [block, false]),
      logSpans: true,   // (getLogs reads the range it is given)
      getLogs: async (filter) => {
        const born = BigInt(TIDE.born || 0), last = /^0x/.test(filter.toBlock || '') ? BigInt(filter.toBlock) : null, head = last ?? BigInt(await c.rpc('eth_blockNumber', [])), asks = [];
        const from = BigInt(filter.fromBlock && /^0x/.test(filter.fromBlock) ? filter.fromBlock : 0);
        for (let a = from > born ? from : born; a <= head; a += 9500n) asks.push(c.rpc('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : last == null ? 'latest' : filter.toBlock }]));
        return (await Promise.all(asks)).flat();
      },
      txStatus: async (hash) => {
        const got = (await Promise.allSettled(each.map((r) => r('eth_getTransactionReceipt', [hash])))).map((x) => (x.status === 'fulfilled' && x.value ? (x.value.status === '0x1' ? 'mined' : 'reverted') : null));
        if (got.includes('mined')) return 'mined';
        return got.filter((x) => x === 'reverted').length >= 2 ? 'reverted' : null;
      },
      sendTx: async ({ to, data, value = 0n, onWalletPhase }) => {
        onWalletPhase?.('prepare');
        const p = host.provider(), from = host.address();
        if (!p || !from) throw said('Connect an Ethereum wallet to send this.');
        await ensureMainnet(p);
        if (p !== host.provider() || from !== host.address()) throw said('The connected wallet changed. Nothing was sent.');
        onWalletPhase?.('submit');
        return p.request({ method: 'eth_sendTransaction', params: [{ from, to, data, value: '0x' + BigInt(value).toString(16) }] });
      },
      // a signature is asked on the network its domain names: a wallet on another one is switched first (or told to), as a transaction is
      signTypedData: async (typed, who) => { const p = host.provider(); if (!p) throw said('Connect an Ethereum wallet to sign this.'); await ensureMainnet(p); return p.request({ method: 'eth_signTypedData_v4', params: [who || host.address(), JSON.stringify(typed)] }); },
    });
    return wm.default;
  }).catch((e) => { lib = null; throw e; }));
}

// ---- the move ------------------------------------------------------------------------------------------------------------------------------
//
// host (front/main.js on /spx/):
//   holdings()                 -> the holdings planMove takes, read fresh
//   ethNotes()                 -> [{ key, units, note }] the free private ETH notes
//   spxNotes()                 -> [{ key, units, note }] the free private SPX notes
//   feeOf(note)                -> the V1 relay fee, in the note's units, to withdraw it whole
//   exitFarm(step, tell)       -> harvest if worth it, unbond, take the liquidity out (the page's farm exit)
//   takeOut(step, tell)        -> take one liquidity note out
//   withdraw(note, to, tell)   -> a private withdrawal of the whole note to `to`
//   rescan()                   -> read the V1 notes again
//   scale(kind)                -> V1 units to token base units: 'spx' or 'eth'
//   provider(), address()      -> the connected Ethereum wallet, for a completion it sends itself
//
// say(text) narrates; mark(id, state) moves the step list ('now' | 'done' | 'skipped'); save(job) keeps the record. Each step is done once:
// pressed again after a reload, the move goes on from the first step not done.
export async function runMove({ host, wallet, job, say = () => {}, mark = () => {}, save = () => {}, confirm = () => true, checkSession = () => {}, c = chainOf(), waitMs = 180e3, pollMs = 5000, onAccepted = () => {} }) {
  if (job.dep && deployed() && job.dep !== [lc(TIDE.boxes || ''), lc(TIDE.chain || '')].join(':')) throw said('This move was started on another Tide Pool deployment. Nothing was sent. Clear it and start again.');
  if (deployed() && wallet?.boxAt && lc(await wallet.boxAt(MOVE_BASE + job.n, TIDE.asset)) !== lc(job.box)) throw said('This move\'s box is not the one this wallet derives now. Nothing was sent.');
  const done = new Set(job.done), sent = new Set(job.sent), kinds = new Set(job.kinds || []);
  const finish = (id) => { done.add(id); job.done = [...done]; save(job); mark(id, 'done'); };
  const sendAll = async (notes, what) => {
    let left = 0;
    for (const n of notes) {
      if (sent.has(n.key)) continue;
      const fee = BigInt(await host.feeOf(n.note));
      if (BigInt(n.units) <= fee) { left++; continue; }
      checkSession();
      await host.withdraw(n.note, job.box, (t) => say(`${what}: ${t}`));
      sent.add(n.key); job.sent = [...sent]; kinds.add(what === 'SPX' ? 'spx' : 'eth'); job.kinds = [...kinds]; save(job);
    }
    return left;
  };
  for (const s of job.steps) {
    if (done.has(s.id)) { mark(s.id, 'done'); continue; }
    checkSession();
    mark(s.id, 'now');
    if (s.kind === 'farm') {
      const out = await host.exitFarm(s, say);
      if (out !== 'out') throw said(out === 'unseen' ? 'Out of the farm. Its liquidity note is still being found: press again in a minute and this goes on.' : 'This step waits on you above. Press again once it is done.');
      finish(s.id);
    } else if (s.kind === 'lp') {
      if (!(await host.takeOut(s, say))) throw said('This step waits on you above. Press again once it is done.');
      finish(s.id);
    } else if (s.kind === 'spx' || s.kind === 'eth') {
      await host.rescan();
      const notes = s.kind === 'spx' ? (await host.spxNotes()).filter((n) => !(job.spx0 || []).includes(n.key)) : (await host.ethNotes()).filter((n) => !job.eth0.includes(n.key));
      const left = await sendAll(notes, s.kind === 'spx' ? 'SPX' : 'ETH');
      if (left) say(`${left} ${s.kind === 'spx' ? 'SPX' : 'ETH'} note${left === 1 ? ' is' : 's are'} under the V1 relay fee to withdraw, so ${left === 1 ? 'it stays' : 'they stay'} in V1.`);
      finish(s.id);
    } else if (s.kind === 'box') {
      if (!deployed()) throw said('The Tide Pool is not on mainnet yet. Everything is in your box; this finishes once it is.');
      say('Waiting for your withdrawals to land in your box…');
      // every withdrawal sent must have landed (a completion made while one is still on its way would leave it out of the deposit)
      const landed = (x) => (!kinds.has('spx') || x.spx > 0n) && (!kinds.has('eth') || x.eth > 0n) && (x.eth > 0n || x.spx > 0n || x.lp > 0n || x.wrapped > 0n);
      let b = await boxHolds(job.box, c);
      for (const until = Date.now() + waitMs; !landed(b) && Date.now() < until;) { await pause(pollMs); b = await boxHolds(job.box, c); }
      if (!landed(b)) throw said(!(b.eth > 0n || b.spx > 0n || b.lp > 0n || b.wrapped > 0n) ? 'Your box holds nothing yet. The withdrawals may still be landing: press again in a minute.' : 'One of your withdrawals has not landed in the box yet. Press again in a minute.');
      try {
        // `submitted` is kept once the proof is made, i.e. once a completion may have gone out
        job.units = String(await completeInto({ host, wallet, n: job.n, box: job.box, b, say, confirm, checkSession, c, onAccepted, onProof: () => { job.submitted = true; save(job); } }));
      } catch (e) {
        // an answer that never came back (the relay's wait ran out) may still have been mined: the box then holds only the sliver a completion leaves, and
        // asking again can only fail. Rather than wedge the job, finish it: what is left shows under "Left in your boxes"
        if (job.submitted && /less than the completion costs/.test(String(e?.message || e))) { say('This box looks completed already. What is left in it shows under "Left in your boxes".'); job.units = '0'; finish(s.id); return job; }
        throw e;
      }
      finish(s.id);
    }
  }
  return job;
}

/// Completes box MOVE_BASE + n (address `box`, holding `b`) into a deposit of what it makes, less ROOM_BPS and the relay's tip; its refund is the box
/// itself. The relay sends it and is paid from the box; with no relay answering, the reader's own wallet can, once told what that shows. -> units
const PRICE_MARK = '1fa8f8cf';   // priceMark(bytes32)
export async function completeInto({ host, wallet, n, box, b, say = () => {}, confirm = () => true, checkSession = () => {}, c = chainOf(), onProof = () => {}, onAccepted = () => {}, slot = TIDE.asset }) {
  const made = await boxMakes(b, c, slot);
  if (!made) throw said('This box holds nothing to move.');
  const q = TIDE.relay ? await relayQuote(slot).catch(() => null) : null;
  const owed = q && q.tip > 0n ? await relayOwed(slot, box) : false;
  const tip = owed ? 0n : q?.tip ?? 0n, units = unitsFor(made, tip);
  if (units <= 0n) throw said('What is in this box comes to less than the completion costs. Add a little more, or take it out.');
  if (!q && (!host.address() || /^0x0{40}$/i.test(host.address()))) throw said('Connect an Ethereum wallet first: with no relay answering, your own wallet sends this step.');
  if (!q && !(await confirm({ kind: 'self', box, from: host.address(), relayDown: !!TIDE.relay }))) throw said('Your funds wait in your box. Press again whenever you like.');
  // a tip over a tenth of the move is never signed; over a twentieth, only once the reader has seen it
  if (q && tip * 10n > made) throw said('The relay asked for more than a tenth of this move as its tip. Nothing was signed; try again later.');
  if (q && tip * 20n > made && !(await confirm({ kind: 'tip', tip, made }))) throw said('Your funds wait in your box. Press again whenever you like.');
  say(owed ? 'No relay fee this time: your last deposit came back. Proving the deposit on this device…' : 'Proving the deposit on this device…');
  const priceMark = BigInt(await c.read(TIDE.boxes, '0x' + PRICE_MARK + BigInt(slot).toString(16).padStart(64, '0')));
  // The price read can outlive the approval, including on the no-prompt relay path.
  checkSession();
  await wallet.completeBox(MOVE_BASE + n, slot, units, {
    // tipTo names the fee recipient. For self-submission also bind the public sender through proving.
    ...(q ? {} : { checkSession }),
    refund: box, tip, tipTo: q?.relay ?? host.address(), read: c.read, timeoutMs: 1, priceMark,
    onStage: (stage, info = {}) => { lunaShow(stage, { kind: 'move' }); if (stage === 'warning') say(info.message); else if (stage === 'proof') { onProof(); say(q ? 'Proved. Handing it to the relay…' : 'Proved. Confirm the transaction in your wallet…'); } else if (stage === 'accepted') { try { onAccepted(info); } catch { /* following it is not the move */ } } },
    ...(q ? { submit: (data) => relaySubmit(data, { onSent: () => say('Sent. Waiting for Ethereum to confirm…') }) } : {}),
  });
  return units;
}

// ---- what is left in old boxes ---------------------------------------------------------------------------------------------------------------
//
// A completion leaves ROOM_BPS of what the box made in the box, as LP, and a deposit no block takes in comes back to its refund address, which is
// the box. Both wait there, still the reader's alone (only the box's owner key signs anything for it), until they are moved in again or taken out.

/// Every used box of this move that still holds something, but those in `skip` (the move in progress): what it holds, what it makes as the slot's
/// token, and what that is worth.
export async function boxesHeld(w, c = chainOf(), skip = []) {
  const { used } = await scanBoxes(w, c), out = [];
  for (const b of used) {
    if (skip.includes(b.address) || !(b.eth > 0n || b.spx > 0n || b.lp > 0n || b.wrapped > 0n)) continue;
    const made = await boxMakes(b, c).catch(() => b.wrapped + b.lp * TIDE.scale);
    out.push({ ...b, made, worth: await lpWorth(made / TIDE.scale, c) });
  }
  return out;
}
/// The reader's deposits into the slot that no block has taken in yet, from the wallet's own records: how much (value units), the box they go back
/// to, and from when they may be sent back (`now`: now). `asset`: the slot (the move's, SPX/ETH, unless a page names another).
const RECLAIM_AFTER = 7 * 24 * 3600;   // the chain's wait before a deposit no block took in may be sent back (the wallet's RECLAIM_AFTER_SECONDS)
export async function refundsOf(w, nowSecs = Math.floor(Date.now() / 1000), asset = TIDE.asset) {
  const rows = await w.pending().catch(() => []);
  return depositRows(rows, asset, nowSecs);
}
export function depositRows(rows, asset, nowSecs = Math.floor(Date.now() / 1000)) {
  return (rows || []).filter((r) => r?.kind === 'deposit' && Number(r.asset) === Number(asset) && r.reclaim && r.onChain !== false).map((r) => {
    const at = Number(r.reclaimAt || 0);
    return { id: String(r.id), units: BigInt(r.reclaim.amount || r.amount || 0), refund: lc(r.reclaim.refund), at, madeAt: at ? at - RECLAIM_AFTER : 0, now: !!r.reclaimNow || (r.onChain === true && at > 0 && nowSecs >= at) };
  });
}
// Bind each review to the wallet and deposit shown, even across asynchronous
// provider reads. A negative read alone never dismisses a warning.
export async function refreshDeposits(state, host, wallet, asset, repaint) {
  const account = lc(host().address() || ''), pub = host().pub();
  const inbox = refundInboxes.get(wallet)?.get(asset);
  const ours = address => (account && address === account) || inbox?.has(address);
  const current = () => refundInboxes.get(wallet)?.get(asset) === inbox &&
    state.refundCurrent === current && state.refundWallet === wallet && host().pub() === pub &&
    lc(host().address() || '') === account && !!host().root();
  if (!state.refundCurrent?.() || state.refundWallet !== wallet) {
    state.refunds = []; state.reviews = []; state.refundsAt = 0;
  }
  if (Date.now() - state.refundsAt <= 60e3) return;
  state.refundWallet = wallet;
  state.refundCurrent = current;
  state.refundsAt = Date.now();
  // The previous controls are stale until this read supplies current rows.
  if (state.reviews?.length) repaint?.();
  state.shelfNotice = '';
  const onStage = (stage, row) => {
    if (stage !== 'dropped' || !row.shelved || !current() || row.asset !== asset || !ours(lc(row.reclaim?.refund))) return false;
    state.shelfNotice = row.message;
    repaint?.();
    return true;
  };
  const rows = await wallet.pending({ refundAsset: asset, refundAddress: account, refundAddresses: inbox, onStage });
  if (!current()) return;
  state.refunds = depositRows(rows, asset).filter(r => ours(r.refund));
  state.reviews = rows.filter(r => r.kind === 'deposit' && r.asset === asset && r.uncertain &&
    !r.reviewed && !r.onChain && ours(lc(r.reclaim?.refund))).map(r => ({
      id: r.id, units: BigInt(r.reclaim.amount), asset, account: lc(r.reclaim.refund), acceptedAt: r.acceptedAt,
      body: r.reclaim.body, current, wallet,
    }));
}
export function reviewControls(state, act, format, buttonClass) {
  if (!state.refundCurrent?.()) return [];
  const notices = state.shelfNotice ? [el('p', {}, state.shelfNotice)] : [];
  return notices.concat((state.reviews || []).map(r => {
    const stale = !r.current();
    const action = stale ? (state.readFail ? 'Review unavailable' : 'Checking deposit…') : 'Review deposit';
    const when = Number.isFinite(r.acceptedAt) ? new Date(r.acceptedAt).toLocaleString() : '';
    const label = [format(r.units), when, String(r.id).slice(0, 10)].filter(Boolean).join(' · ');
    return el('div', {}, el('p', {}, 'Deposit unconfirmed. Check your Ethereum wallet. ' + label),
      el('button', { type: 'button', class: buttonClass, disabled: state.busy || stale, onclick: () => act(async () => {
        if (!r.current() || !state.reviews.includes(r)) return;
        if (!globalThis.confirm('Have you verified in your Ethereum wallet that this deposit was never sent, failed, or was refunded? ' +
            label + '\n\nThis stops repeat warnings for this deposit. Recovery details stay saved.')) return;
        await r.wallet.reviewDeposit(r.id, r);
        if (r.current()) {
          state.reviews = state.reviews.filter(x => x !== r);
          state.refundsAt = 0;
        }
      }) }, action));
  }));
}
/// Takes everything box MOVE_BASE + n holds out to `to`: the slot's token, the LP, SPX, then ETH, one signed reclaim each, sent from the reader's
/// wallet. Each is public and shows `to` with the box. Every reclaim moves the box's epoch, which the next one signs for, so each is waited for
/// before the next is signed. -> the transaction hashes
export async function takeOutBox({ wallet, b, to, checkSession, say = () => {}, c = chainOf(), pollMs = 4000, waitMs = 10 * 60e3, slot = TIDE.asset }) {
  if (!/^0x[0-9a-f]{40}$/i.test(String(to || ''))) throw said('Connect an Ethereum wallet to take it out.');
  const out = [];
  const p = boxParts(slot);
  for (const [amount, token, name] of [[b.wrapped, p.wrapper, p.lp ? 'Tide Pool LP token' : p.lpName], [b.lp, p.lp, p.lpName], [b.spx, p.token, p.sym], [b.eth, null, 'ETH']]) {
    if (!(amount > 0n)) continue;
    say(`Taking out the ${name}: confirm it in your wallet…`);
    checkSession?.();
    const hash = (await wallet.reclaimBox(MOVE_BASE + b.n, slot, to, { token, checkSession })).txHash;
    out.push(hash);
    say(`Waiting for Ethereum to confirm the ${name}…`);
    for (const until = Date.now() + waitMs; ; await pause(pollMs)) {
      const r = await c.rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
      if (r?.status === '0x1') break;
      if (r?.status === '0x0') throw said(`Ethereum refused taking out the ${name}; it is still in the box. Only the gas was spent.`);
      if (Date.now() >= until) throw said(`Taking out the ${name} has not confirmed yet. Press again in a few minutes: what is already out stays out.`);
    }
  }
  return out;
}

// ---- the panel -----------------------------------------------------------------------------------------------------------------------------
const STYLE = `
html[data-page="spx"] .tide { position: relative; margin: 34px 0 0; padding: 0; background: var(--card); border: 2px solid var(--black); box-shadow: 8px 8px 0 var(--black); overflow: hidden; font: 400 13px/1.55 var(--mono); color: var(--ink); }
html[data-page="spx"] .tide[hidden] { display: none; }
html[data-page="spx"] #tide { display: flex; flex-direction: column; }
html[data-page="spx"] #tide > .tide-lp { order: -1; }
.tide .td-sea { position: relative; min-height: 92px; overflow: hidden; background: linear-gradient(180deg, var(--cyan), #7ff3ff 70%, #c9fbff); border-bottom: 2px solid var(--black); }
.tide .td-sea .td-wave { position: absolute; left: 0; bottom: -2px; width: 200%; height: 46px; animation: td-roll 9s linear infinite; }
.tide .td-sea .td-wave + .td-wave { bottom: -8px; height: 40px; opacity: .55; animation-duration: 14s; animation-direction: reverse; }
.tide .td-sea h2 { position: relative; z-index: 1; margin: 0; padding: 14px 18px 38px; font: 900 clamp(20px, 3.6vw, 30px)/1.08 var(--disp); letter-spacing: .04em; color: var(--black); text-wrap: balance; }
.tide .td-sea:has(.td-star) h2 { padding-right: 76px; }
.tide .td-sea h2 .td-nb { font-weight: inherit; white-space: nowrap; }
.tide .td-sea h2 span { display: block; margin-bottom: 7px; font: 700 11px/1.2 var(--mono); letter-spacing: .16em; }
.tide .td-star { position: absolute; right: 18px; top: 12px; width: 46px; height: 46px; animation: td-bob 4.5s ease-in-out infinite; }
@keyframes td-roll { to { transform: translateX(-50%); } }
@keyframes td-bob { 50% { transform: translateY(5px) rotate(8deg); } }
@media (prefers-reduced-motion: reduce) { .tide .td-sea .td-wave, .tide .td-star { animation: none; } }
.tide .td-in { display: grid; gap: 14px; padding: 18px; }
.tide p { margin: 0; color: var(--mute); text-wrap: pretty; }
.tide b { font-weight: 700; color: var(--ink); }
.tide .td-flow { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 10px; align-items: stretch; }
.tide .td-side { display: grid; align-content: start; gap: 4px; padding: 12px; background: var(--soft); border: 2px solid var(--black); min-width: 0; }
.tide .td-side.to { background: var(--lime); }
.tide .td-side small { font: 700 10px/1.2 var(--mono); letter-spacing: .14em; color: var(--mute); }
.tide .td-side.to small { color: var(--black); }
.tide .td-side strong { font: 900 18px/1.2 var(--disp); letter-spacing: .02em; overflow-wrap: anywhere; }
.tide .td-side em { font-style: normal; color: var(--mute); font-size: 12px; }
.tide .td-arrow { align-self: center; font: 900 22px/1 var(--disp); color: var(--magenta); }
.tide ul.td-what { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.tide ul.td-what label { display: flex; gap: 10px; align-items: baseline; cursor: pointer; }
.tide ul.td-what input { accent-color: var(--magenta); margin: 0; }
.tide ol.td-steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; counter-reset: td; }
.tide ol.td-steps li { display: flex; gap: 10px; align-items: baseline; color: var(--mute); counter-increment: td; }
.tide ol.td-steps li::before { content: counter(td); flex: none; display: inline-grid; place-items: center; width: 22px; height: 22px; border: 2px solid var(--black); font: 700 11px/1 var(--mono); background: var(--card); }
.tide ol.td-steps li[data-s="now"] { color: var(--ink); font-weight: 700; }
.tide ol.td-steps li[data-s="now"]::before { background: var(--magenta); color: #fff; animation: td-pulse 1.4s ease-in-out infinite; }
.tide ol.td-steps li[data-s="done"]::before { content: '✓'; background: var(--black); color: var(--lime); }
@keyframes td-pulse { 50% { transform: scale(1.12); } }
@media (prefers-reduced-motion: reduce) { .tide ol.td-steps li[data-s="now"]::before { animation: none; } }
.tide .td-go { width: 100%; min-height: 54px; padding: 12px 16px; font: 900 15px/1.2 var(--disp); letter-spacing: .08em; color: #fff; background: var(--black); border: 2px solid var(--black); box-shadow: 4px 4px 0 var(--magenta); cursor: pointer; transition: transform .12s, box-shadow .12s, background .12s; }
@media (hover: hover) { .tide .td-go:hover:not(:disabled) { background: var(--magenta); transform: translate(-2px, -2px); box-shadow: 6px 6px 0 var(--black); } }
.tide .td-go:active:not(:disabled) { transform: translate(3px, 3px); box-shadow: 1px 1px 0 var(--black); }
.tide .td-go:disabled { opacity: .55; cursor: default; }
.tide .td-say { padding: 10px 12px; color: var(--ink); background: var(--soft); border-left: 4px solid var(--magenta); overflow-wrap: anywhere; }
.tide .td-say:empty { display: none; }
.tide .td-small { font-size: 11.5px; }
.tide .td-done { padding: 14px; background: var(--lime); border: 2px solid var(--black); font-weight: 700; }
.tide .td-wait { display: grid; gap: 10px; padding: 12px; background: var(--soft); border: 2px solid var(--black); }
.tide .td-wait[hidden] { display: none; }
.tide .td-wait-row { display: grid; gap: 3px; padding-left: 10px; border-left: 5px solid var(--magenta); overflow-wrap: anywhere; color: var(--ink); }
.tide .td-wait-row[data-stage="done"] { border-left-color: var(--black); }
.tide .td-wait-row[data-stage="refused"], .tide .td-wait-row[data-stage="reverted"] { border-left-color: #c0392b; }
.tide .td-wait-row a { justify-self: start; color: var(--ink); font-size: 11.5px; text-decoration: underline; }
.tide .td-chip { margin: 0; font: 700 11px/1.3 var(--mono); letter-spacing: .12em; color: var(--ink); overflow-wrap: anywhere; }
.tide .td-chip:empty { display: none; }
.tide .td-boxes { display: grid; gap: 10px; padding: 12px; background: var(--soft); border: 2px dashed var(--black); }
.tide .td-boxes > small { font: 700 10px/1.2 var(--mono); letter-spacing: .14em; color: var(--mute); }
.tide .td-boxes ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.tide .td-boxes li { display: grid; gap: 8px; padding: 10px 12px; background: var(--card); border: 2px solid var(--black); }
.tide .td-boxes li em { display: block; font-style: normal; font-size: 11px; color: var(--mute); }
.tide .td-acts { display: flex; flex-wrap: wrap; gap: 8px; }
.tide .td-btn { padding: 9px 12px; font: 700 12px/1 var(--disp); letter-spacing: .08em; color: #fff; background: var(--black); border: 2px solid var(--black); box-shadow: 3px 3px 0 var(--magenta); cursor: pointer; }
.tide .td-btn.alt { color: var(--ink); background: var(--card); box-shadow: 3px 3px 0 var(--black); }
.tide .td-btn:active:not(:disabled) { transform: translate(2px, 2px); box-shadow: 1px 1px 0 var(--black); }
.tide .td-btn:disabled { opacity: .5; cursor: default; }
.tide .td-bar { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; justify-content: space-between; padding: 12px 14px; }
.tide .td-bar > div { display: grid; gap: 2px; min-width: 0; flex: 1 1 240px; }
.tide .td-bar small { font: 700 10px/1.2 var(--mono); letter-spacing: .14em; color: var(--mute); }
.tide .td-bar b { font: 900 16px/1.2 var(--disp); letter-spacing: .04em; }
.tide .td-bar span { color: var(--mute); font-size: 12px; overflow-wrap: anywhere; }
.tide:has(.td-bar) { margin-top: 18px; box-shadow: 4px 4px 0 var(--black); }
.tide .td-src { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; justify-content: space-between; }
.tide .td-src em { font-style: normal; color: var(--mute); font-size: 12px; }
.tide .td-close { justify-self: end; }
@media (max-width: 520px) { .tide .td-flow { grid-template-columns: minmax(0, 1fr); } .tide .td-arrow { justify-self: center; transform: rotate(90deg); } }
`;
const WAVE = '<svg class="td-wave" viewBox="0 0 1200 46" preserveAspectRatio="none" aria-hidden="true"><path d="M0 22 C100 6 200 38 300 22 S500 6 600 22 S800 38 900 22 S1100 6 1200 22 V46 H0 Z" fill="#fff" stroke="#0a0a0a" stroke-width="2"/></svg>';
const STAR = '<svg class="td-star" viewBox="0 0 48 48" aria-hidden="true"><path d="M24 3l5.6 13.1 14.2 1.3-10.8 9.4 3.2 13.9L24 33.4 11.8 40.7 15 26.8 4.2 17.4l14.2-1.3z" fill="#ff1a66" stroke="#0a0a0a" stroke-width="2.5" stroke-linejoin="round"/><circle cx="20" cy="20" r="1.6" fill="#0a0a0a"/><circle cx="28" cy="20" r="1.6" fill="#0a0a0a"/></svg>';
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.filter((x) => x != null && x !== false));
  return e;
};
/// A base-unit amount as text with up to `places` decimals, grouped.
export function amountText(base, decimals, places = 4) {
  const b = BigInt(base), d = 10n ** BigInt(decimals), whole = b / d;
  const frac = places ? String((b % d) * 10n ** BigInt(places) / d).padStart(places, '0').replace(/0+$/, '') : '';
  return `${whole.toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}

/// A base-unit amount shown to `digits` significant digits: one SPX/WETH LP is worth thousands of ETH, so a holder's share is a small fraction of one.
export function sigText(base, decimals, digits = 4) {
  const b = BigInt(base);
  if (b <= 0n) return '0';
  const lead = decimals - String(b).length;   // zeros after the point before the first digit, when below one
  return amountText(b, decimals, Math.min(decimals, Math.max(2, lead + digits)));
}

/// The panel's styles, put in the page once (the Join and Leave panel shares them).
export function ensureStyle() { if (!document.getElementById('tide-css')) document.head.append(el('style', { id: 'tide-css' }, STYLE)); }
let selCache = null;
/// The selectors the page calls with, from its own hash.
export async function selectors() { return (selCache ||= import('/vendor/tacit-deps.min.js').then((d) => selectorsWith(d.keccak_256))); }
/// The element helper the panels build with.
export { el };

const KIND_LABEL = { join: 'Deposit', move: 'Move', exit: 'Exit', send: 'Send' };
const clock = (ms) => { try { return new Date(Number(ms)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
/// The stage of what is in flight (a deposit, a move, an exit), drawn into `box` as a status region (role="status", aria-live="polite") and kept up to date from real state: the node's
/// receipt of the spend, Ethereum's `height()` and the deposit's transaction (`readWaitState`, the model in tide-lp.js). It reads every 4 s while a deposit is mined or a block lands and every 8 s while
/// a block is proved (then only Ethereum's height, the node every third time or when it moves) while the page is in view, slower after a failure (up to 2 minutes), not at all while hidden, and not once everything followed has ended. What it follows is kept in this browser, so a reload finds it again. A change of
/// stage is handed to `globalThis.lunaWait?.show?.(stage)` (the animation, made apart). `kinds`: which spends this view follows ('join', 'move', 'exit', 'send'; null: all).
/// `slot`: only the spends of that slot (a spend kept before slots were named is slot 1's); null: every slot.
export function mountWait(box, { kinds = null, slot = null, sel = null, c = null, now = () => Date.now(), every = 8e3, fast = null, maxEvery = 120e3, storage = globalThis.localStorage } = {}) {
  if (box.__wait) return box.__wait;
  box.classList.add('td-wait');
  box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); box.setAttribute('data-tide-wait', '');
  let pub = null, items = [], timer = null, fails = 0, running = false, dead = false, shown = false, had = false;
  const mine = (x) => (!kinds || kinds.includes(x.kind)) && (slot == null || Number(x.slot ?? 1) === Number(slot));
  const load = () => { items = pub ? liveWaits(readWaits(pub, storage), now()).filter(mine) : []; };
  function paint() {
    box.hidden = !items.length;
    // a wait found again after a reload is shown from where it is; when no box of the page has anything left, the animation ends
    const live = items.find((x) => !x.endedAt);
    if (live && !shown) { shown = true; lunaShow(live.stage || (live.tx ? 'sent' : 'waiting'), { since: live.at, kind: live.kind }); }
    if (had && !items.length && ![...(globalThis.document?.querySelectorAll?.('[data-tide-wait]') || [])].some((b) => !b.hidden && b !== box)) lunaStop();
    had = items.length > 0;
    box.dataset.stage = (items.find((x) => !x.endedAt) || items.at(-1) || {}).stage || (items.length ? 'sent' : '');
    box.replaceChildren(...items.map((x) => {
      const stage = x.stage || (x.tx ? 'sent' : 'waiting');
      return el('div', { class: 'td-wait-row', 'data-stage': stage, 'data-kind': x.kind },
        el('b', {}, `${KIND_LABEL[x.kind]} · ${clock(x.at)}`), el('span', {}, waitText(stage, { kind: x.kind, error: x.error, stale: !!x.stale, missing: !!x.missing, ...(x.back ? { back: x.back } : {}) })),
        txUrl(x.tx) ? el('a', { href: txUrl(x.tx), target: '_blank', rel: 'noopener noreferrer' }, 'View the transaction') : null);
    }));
  }
  const schedule = (ms) => { clearTimeout(timer); if (dead || ms == null) return; timer = setTimeout(tick, ms); timer.unref?.(); };
  // the pace follows the stage: a deposit being mined or a block landing is read every `fast` ms (each ends within a block or two of Ethereum; half of `every`
  // when not given), a block being proved every `every` ms
  const pace = () => (items.some((x) => !x.endedAt && (!x.stage || x.stage === 'sent' || x.stage === 'landing')) ? (fast ?? every / 2) : every);
  let lastH = null, n = 0, force = false;   // `force`: the next read asks the node whatever the height (a refresh, a new sign-in)
  async function tick() {
    if (dead || running) return;
    if (globalThis.document?.hidden) return schedule(every);
    running = true;
    try {
      load();
      let down = false;
      // while a block is being proved only Ethereum's height is read each time (one public read): the node is asked when that moves, and every third time
      const live = items.filter((x) => !x.endedAt);
      const hNow = live.some((x) => x.stage === 'proving' || x.stage === 'waiting') ? await Promise.resolve().then(async () => Number(asWord(await (c || chainOf()).read(TIDE.chain, `0x${(sel || await selectors()).height}`)))).catch(() => null) : null;
      const quiet = !force && hNow != null && hNow === lastH && n % 3 !== 0;
      force = false;
      if (hNow != null) lastH = hNow;
      n += 1;
      for (const it of live) {
        if (quiet && (it.stage === 'proving' || it.stage === 'waiting')) continue;
        const read = await readWaitState(it, { sel, ...(c ? { c } : {}) }).catch(() => ({ down: true }));
        if (read.down) down = true;
        const next = stepWait(it, read, now());
        if (next.stage !== it.stage || !!next.stale !== !!it.stale || !!next.missing !== !!it.missing || (next.endedAt ?? null) !== (it.endedAt ?? null)) {
          patchWait(pub, it.id, { stage: next.stage, stale: next.stale, missing: next.missing, endedAt: next.endedAt ?? null, height: next.height, error: next.error }, storage);
          if (next.stage !== it.stage) {
            lunaShow(next.stage, { since: it.at, kind: it.kind });
            // the page's panels redraw on it (a deposit that lands is in the balance at once)
            try { globalThis.document?.dispatchEvent(new (globalThis.document.defaultView?.CustomEvent || globalThis.CustomEvent)('tide-wait', { detail: { id: it.id, kind: it.kind, slot: it.slot ?? 1, stage: next.stage } })); } catch { /* nothing listens */ }
          }
        }
      }
      fails = down ? Math.min(fails + 1, 4) : 0;
      load(); paint();
    } finally { running = false; }
    schedule(items.some((x) => !x.endedAt) ? Math.min(maxEvery, pace() * 2 ** fails) : items.length ? 60e3 : null);
  }
  const onVisible = () => { if (!globalThis.document?.hidden && items.some((x) => !x.endedAt)) tick(); };
  globalThis.document?.addEventListener('visibilitychange', onVisible);
  const m = {
    /// follows what this sign-in (`next`, its public key) has in flight; null: nothing
    setPub(next) { if (next === pub) return; pub = next || null; force = true; load(); paint(); if (items.some((x) => !x.endedAt)) tick(); },
    /// reads the kept list again and the state of what is open (a spend was just added)
    refresh() { force = true; load(); paint(); if (items.some((x) => !x.endedAt)) tick(); },
    stop() { dead = true; clearTimeout(timer); globalThis.document?.removeEventListener('visibilitychange', onVisible); },
    items: () => items,
  };
  box.__wait = m; box.hidden = true;
  return m;
}
/// A spend `info` the wallet reports accepted (its `id` is the node's receipt id) followed from now on: kept for the sign-in `pub`, and shown by every `mountWait` of the page.
export function followSpend(pub, kind, info = {}, extra = {}, storage = globalThis.localStorage) {
  const id = String(info?.id || '').replace(/^0x/, '');
  if (!pub || !/^[0-9a-f]{8,128}$/i.test(id)) return false;
  addWait(pub, { id, kind, slot: 1, tx: info.txHash ? String(info.txHash) : null, at: Date.now(), ...extra }, storage);
  for (const e of globalThis.document?.querySelectorAll?.('[data-tide-wait]') || []) e.__wait?.refresh();
  return true;
}

const mounted = new WeakMap();
let lastPanel = null;
/// Opens the move from V1 (the panel mountTide drew: a one-line bar until opened) and scrolls it into view: what the page's own panel links to.
/// -> false when there is no panel on the page, or nothing in it to show (signed in with no SPX in V1 and nothing left in a box).
export function openMove() {
  const m = lastPanel;
  if (!m) return false;
  m.open();
  return !m.root.hidden;
}
/// What the move from V1 has for the reader, for a link to it: null before it is read (or when signed out); else { spx (base units), eth (wei), sources
/// (how many V1 holdings can move), left (boxes and deposits with something left in them), started (a move is under way) }. The panel also sends it as a
/// `tide-move` event (bubbling, `detail`) each time it changes.
export function moveState() { return lastPanel ? lastPanel.summary() : null; }
// what the slot's token (base units, 22 decimals) is worth, spoken in SPX and ETH: the panel never shows LP units
const worthText = (w, base) => (!w ? `≈ ${sigText(base, 22)} SPX/ETH liquidity` : w.eth < 10n ** 14n ? 'worth under 0.0001 ETH' : `≈ ${amountText(w.spx, 8, 0)} SPX + ${sigText(w.eth, 18, 3)} ETH`);
/// Draws the Tide Pool panel into `root`. Called again it repaints with the page's current holdings.
export function mountTide(root, host) {
  let m = mounted.get(root);
  if (m) { m.host = host; m.look(); return m; }
  ensureStyle();
  const S = { plan: null, holdings: null, worth: null, busy: false, msg: '', marks: {}, job: null, off: new Set(), done: null, doneWorth: null, painted: null, boxes: null, refunds: [], boxesAt: 0, tip: null, open: false, ready: null, readyAt: 0 };
  root.classList.add('tide');
  const waitBox = el('div'), waits = mountWait(waitBox, { kinds: ['move'] });
  const say = (t) => { S.msg = t || ''; const p = root.querySelector('.td-say'); if (p) p.textContent = S.msg; };
  const pick = (id) => !S.off.has(id);
  async function look() {
    if (S.busy) return paint();
    try {
      const h = m.host;
      S.job = h.pub() ? readJob(h.pub()) : null;
      S.holdings = h.pub() ? await h.holdings() : null;
      S.plan = S.holdings ? planMove(S.holdings, undefined, pick) : null;
      S.worth = S.plan ? await estimate(S.plan.spx * h.scale('spx'), S.plan.eth * h.scale('eth')).catch(() => null) : null;
      // a move starts only once the relay and the node answer: asked again each minute, so the button opens by itself when they do
      if (h.pub() && deployed() && S.plan?.steps.length && Date.now() - S.readyAt > 60e3) {
        S.readyAt = Date.now();
        S.ready = await moveReady().catch(() => ({ relay: false, node: false }));
      }
      if (!h.pub()) { S.boxes = null; S.refunds = []; }
      else if (deployed() && h.root() && Date.now() - S.boxesAt > 60e3) {
        // the old boxes of these keys, read through the private route: what is left in them and what came back to them
        S.boxesAt = Date.now();
        try {
          const w = (await loadWallet(h)).forRoot(h.root());
          S.boxes = await boxesHeld(w, chainOf(), [S.job?.box].filter(Boolean));
          S.refunds = await Promise.all((await refundsOf(w)).filter((r) => !isInbox(r.refund) && !(h.address?.() && r.refund === String(h.address()).toLowerCase())).map(async (r) => ({ ...r, worth: await lpWorth(r.units * UNIT / TIDE.scale).catch(() => null) })));
          S.tip = S.boxes.length && TIDE.relay ? (await relayQuote().catch(() => null))?.tip ?? null : null;
        } catch { S.boxesAt = 0; }
      }
    } catch { if (!S.msg) S.msg = 'Having trouble reading your V1 balance right now. Nothing has moved; this keeps trying.'; }
    paint();
  }
  const go = async () => {
    if (S.busy) return;
    S.busy = true; say(''); paint();
    const h = m.host;
    try {
      const { pub, confirm, checkSession } = spendSession(() => m.host, askMove);
      let root2 = h.root();
      if (!root2 && h.canResign()) { say('Sign once to open your Tide Pool keys.'); await h.resign({ onStep: say }); root2 = h.root(); }
      if (!root2) throw said('This sign-in gives no Tide Pool keys. Sign in with an Ethereum wallet or a passkey.');
      const factory = await loadWallet(h), w = factory.forRoot(root2);
      checkSession();
      let job = readJob(pub);
      if (!job) {
        const plan = planMove(await h.holdings(), undefined, pick);
        if (!plan.steps.length) throw said('There is no SPX in your V1 pool to move.');
        // nothing leaves V1 unless the step that finishes the move can be made now
        if (TIDE.relay) await relayQuote();
        await nodePreflight();
        const { next } = await scanBoxes(w);
        job = newJob(next.n, next.address, plan, (await h.ethNotes()).map((n) => n.key), pick('spx') ? [] : (await h.spxNotes()).map((n) => n.key));
        checkSession();
        writeJob(pub, job);
      }
      S.job = job; paint();
      await nodePreflight();
      await runMove({
        host: h, wallet: w, job, say,
        mark: (id, st) => { S.marks[id] = st; const li = [...root.querySelectorAll('li[data-id]')].find((x) => x.dataset.id === id); if (li) li.dataset.s = st; },
        save: (j) => writeJob(pub, j),
        confirm, checkSession,
        onAccepted: (info) => followSpend(pub, 'move', info),
      });
      S.done = job; writeJob(pub, null); S.job = null;
      S.doneWorth = await lpWorth(BigInt(job.units || 0) * UNIT / TIDE.scale).catch(() => null);
      say('');
    } catch (e) { say(plainError(e)); }
    S.busy = false; look();
  };
  // one V1 holding alone (the others stay where they are), then the choice is back to everything
  const moveOnly = async (id, all) => {
    if (S.busy) return;
    S.off = new Set(all.filter((x) => x !== id));
    try { await go(); } finally { S.off = new Set(); look(); }
  };
  const askMove = (x) => askYes(x.kind === 'tip'
    ? `The relay's fee for the last step is ${(Number(x.tip * 10_000n / (x.made || 1n)) / 100).toFixed(2)}% of what is in your box, more than a twentieth of it. Continue?`
    : `${x.relayDown ? 'The relay is not answering right now. ' : ''}Your connected wallet can send the last step and pay its gas.\n\nThat transaction is public: it shows ${x.from || 'your account'} with this box (${x.box}). For a move nobody can tie to you, wait for the relay${x.relayDown ? ' (press again later)' : ''}, or send it from an account of its own. Continue?`);
  // a box action: one at a time, with the panel's own status line, and the boxes read again after it
  const act = async (fn) => {
    if (S.busy) return;
    S.busy = true; say(''); paint();
    try { await fn(); } catch (e) { say(plainError(e)); }
    S.busy = false; S.boxesAt = 0; look();
  };
  const walletNow = async () => {
    const h = m.host;
    let r = h.root();
    if (!r && h.canResign()) { say('Sign once to open your Tide Pool keys.'); await h.resign({ onStep: say }); r = h.root(); }
    if (!r) throw said('This sign-in gives no Tide Pool keys. Sign in with an Ethereum wallet or a passkey.');
    return (await loadWallet(h)).forRoot(r);
  };
  const moveIn = (b) => act(async () => {
    const { pub, confirm, checkSession } = spendSession(() => m.host, askMove);
    const units = await completeInto({ host: m.host, wallet: await walletNow(), n: b.n, box: b.address, b, say, confirm, checkSession, onAccepted: (info) => followSpend(pub, 'move', info) });
    say(`Moved in: ${worthText(await lpWorth(units * UNIT / TIDE.scale).catch(() => null), units * UNIT)}. Its progress shows below.`);
  });
  const takeOut = (b) => act(async () => {
    const { confirm, checkSession } = spendSession(() => m.host, askYes);
    const to = m.host.address(), count = [b.wrapped, b.lp, b.spx, b.eth].filter((x) => x > 0n).length;
    if (!to) throw said('Connect an Ethereum wallet to take it out.');
    if (!(await confirm(`This sends what box ${b.address} holds to your connected account ${to}: ${count} transaction${count === 1 ? '' : 's'} from your wallet, each paying its own gas.\n\nThey are public: they show your account with this box. Continue?`))) throw said('Nothing was sent.');
    await takeOutBox({ checkSession, wallet: await walletNow(), b, to, say });
    say(`Taken out to ${shortAddr(to)}.${b.wrapped > 0n ? ' The Tide Pool LP token unwraps to SPX/ETH LP on its own contract.' : ''}`);
  });
  const sendBack = (r) => act(async () => {
    const { confirm, checkSession } = spendSession(() => m.host, askYes);
    if (!m.host.address()) throw said('Connect an Ethereum wallet to send it back.');
    if (!(await confirm(`Your connected wallet sends the deposit back to its box (${r.refund}) and pays the gas.\n\nThat transaction is public: it shows your account with this deposit and its box. Continue?`))) throw said('Nothing was sent.');
    const w = await walletNow();
    checkSession();
    const out = await w.reclaim(r.id, checkSession);
    say(out?.outcome === 'mined' ? 'Back in its box: move it in again below.' : 'Sent. It shows in its box once Ethereum confirms it.');
  });
  function boxesPart() {
    const nowSecs = Math.floor(Date.now() / 1000), rows = [];
    for (const b of S.boxes || []) {
      const small = S.tip != null && unitsFor(b.made, S.tip) <= 0n;
      rows.push(el('li', {},
        el('div', {}, el('b', {}, worthText(b.worth, b.made)), el('em', {}, `box ${shortAddr(b.address)}`)),
        small ? el('p', { class: 'td-small' }, 'Less than the relay\'s fee to move it in: take it out, or leave it for later.') : null,
        el('div', { class: 'td-acts' },
          el('button', { type: 'button', class: 'td-btn', disabled: S.busy || small, onclick: () => moveIn(b) }, 'MOVE IT IN'),
          el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => takeOut(b) }, 'TAKE IT OUT'))));
    }
    // a deposit is shown once it is an hour old: before then it is simply on its way into a block
    for (const r of S.refunds) {
      if (!r.now && !(r.madeAt && nowSecs - r.madeAt > 3600)) continue;
      rows.push(el('li', {},
        el('div', {}, el('b', {}, worthText(r.worth, r.units * UNIT)), r.now ? ' was not taken in by a block. It goes back to its box, usually on its own within a few minutes. Then move it in again.'
          : ` is waiting for a block. If none takes it, it can go back to its box from ${new Date(r.at * 1000).toLocaleDateString()}.`, el('em', {}, `box ${shortAddr(r.refund)}`)),
        r.now ? el('div', { class: 'td-acts' }, el('button', { type: 'button', class: 'td-btn', disabled: S.busy, onclick: () => sendBack(r) }, 'SEND IT BACK TO ITS BOX')) : null));
    }
    if (!rows.length) return [];
    return [el('div', { class: 'td-boxes' }, el('small', {}, 'LEFT IN YOUR BOXES'), el('ul', {}, ...rows),
      el('p', { class: 'td-small' }, 'A move leaves a sliver in its box so a price move cannot break it, and a deposit no block takes in comes back to its box. Only your Tide Pool keys sign for a box. Moving it in goes through the relay; taking it out is public and shows your account.'))];
  }
  // the V1 holdings that can move, each with what it holds in SPX and ETH (V1 units): the farm positions, the liquidity notes, then the private SPX notes together
  function sources() {
    const hd = S.holdings || {}, f = (x) => BigInt(x || 0);
    return [...(hd.farms || []).filter((x) => f(x.spx) > 0n).map((x) => ({ id: `farm:${x.key}`, name: `${PAIR_WORD(x.pair)} farm position`, spx: f(x.spx), eth: x.otherKind === 'eth' ? f(x.other) : 0n, locked: Number(x.unlockAt || 0) > Date.now() / 1000 })),
      ...(hd.lps || []).filter((x) => f(x.spx) > 0n).map((x) => ({ id: `lp:${x.key}`, name: `${PAIR_WORD(x.pair)} liquidity`, spx: f(x.spx), eth: x.otherKind === 'eth' ? f(x.other) : 0n })),
      ...((hd.spx || []).length ? [{ id: 'spx', name: 'Private SPX', spx: sum(hd.spx, (n) => n.units), eth: 0n }] : [])];
  }
  const summary = () => {
    const h = m.host, p = S.plan;
    if (!h.pub() || !p) return null;
    return { spx: p.spx * h.scale('spx'), eth: p.eth * h.scale('eth'), sources: sources().filter((x) => !x.locked).length, left: (S.boxes || []).length + S.refunds.length, started: !!S.job };
  };
  const open = () => { S.open = true; S.painted = null; paint(); try { root.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); } catch { /* still open */ } };
  const close = () => { S.open = false; S.painted = null; paint(); };
  function paint() {
    const h = m.host, p = S.plan, job = S.job;
    waits.setPub(h.pub());
    // nothing here to move, no move under way and nothing left in a box: the panel makes way for Join and Leave
    root.hidden = !!(h.pub() && p && !p.steps.length && !p.kept.length && !job && !S.done && !(S.boxes || []).length && !S.refunds.length && !waits.items().length);
    // a one-line bar until it is opened (openMove, or its own button); a move under way, or just done, stays open
    const opened = S.open || S.busy || !!job || !!S.done;
    const key = JSON.stringify([opened, !!h.pub(), S.busy, S.done && 1, S.doneWorth && String(S.doneWorth.spx), job && job.done, p && [String(p.spx), String(p.eth), String(p.tac), p.steps.length, p.kept.length], S.worth && [String(S.worth.lp), String(S.worth.spx), String(S.worth.eth)], [...S.off], S.marks, !!h.root?.(), S.boxes && S.boxes.map((b) => [b.address, String(b.made)]), S.refunds.map((r) => [r.id, r.now, r.madeAt]), S.tip != null && String(S.tip), S.ready, waits.items().length]);
    if (key === S.painted && root.childElementCount) { say(S.msg); return; }
    S.painted = key;
    try { const E = root.ownerDocument?.defaultView?.CustomEvent || CustomEvent; root.dispatchEvent(new E('tide-move', { bubbles: true, detail: summary() })); } catch { /* a page with no listener */ }
    if (!opened) {
      const sm = summary();
      const line = !h.pub() ? 'Held SPX in the V1 pool? Sign in to see what can move here.'
        : !p ? 'Reading your V1 balance…'
        : p.steps.length ? `${amountText(sm.spx, 8, 2)} SPX${sm.eth > 0n ? ` + ${amountText(sm.eth, 18, 4)} ETH` : ''} in your V1 pool can move here, one press each.`
        : sm.left ? 'Something is left in your boxes from an earlier move.'
        : p.kept.length ? 'A V1 farm position is bonded; it can move here once it is free.' : 'Nothing in your V1 pool to move.';
      root.replaceChildren(el('div', { class: 'td-bar' }, el('div', {}, el('small', {}, '// FROM THE V1 POOL'), el('b', {}, 'Move from V1'), el('span', {}, line)),
        el('button', { type: 'button', class: 'td-btn alt', 'aria-expanded': 'false', onclick: open }, 'OPEN')), el('div', { class: 'td-in' }, waitBox, el('p', { class: 'td-say', role: 'status' }, S.msg)));
      return;
    }
    const sea = el('div', { class: 'td-sea' });
    sea.innerHTML = `${WAVE}${WAVE}${STAR}`;
    sea.prepend(el('h2', {}, el('span', {}, '// FROM THE V1 POOL'), 'MOVE YOUR V1 SPX IN'));
    const body = [];
    if (!S.busy && !job) body.push(el('button', { type: 'button', class: 'td-btn alt td-close', 'aria-expanded': 'true', onclick: close }, 'CLOSE'));
    body.push(el('p', {}, 'One press moves your V1 SPX, liquidity and farm positions into the Tide Pool.'));
    body.push(el('ul', { class: 'td-what' },
      el('li', {}, el('b', {}, 'SPX notes'), ' move whole and become SPX/ETH liquidity.'),
      el('li', {}, el('b', {}, 'V1 SPX/ETH liquidity'), ' comes out and moves in as it is.'),
      el('li', {}, el('b', {}, 'Farm positions'), ' leave the farm first.')));
    const ready = deployed(), canStart = ready && !!S.ready?.relay && !!S.ready?.node;
    if (!h.pub()) {
      body.push(el('button', { type: 'button', class: 'td-go', onclick: () => h.signIn() }, 'SIGN IN TO SEE YOUR SPX'));
    } else if (S.done) {
      body.push(el('div', { class: 'td-done' }, `In the Tide Pool: ${worthText(S.doneWorth, BigInt(S.done.units || 0) * UNIT)}, earning.`));
    } else if (!p) {
      body.push(el('p', {}, 'Reading your V1 balance…'));
    } else {
      const spxBase = p.spx * h.scale('spx'), ethBase = p.eth * h.scale('eth');
      const from = el('div', { class: 'td-side' }, el('small', {}, 'IN YOUR V1 POOL'), el('strong', {}, `${amountText(spxBase, 8, 2)} SPX`),
        p.eth > 0n ? el('em', {}, `+ ${amountText(ethBase, 18, 4)} ETH beside it`) : null, p.tac > 0n ? el('em', {}, `${amountText(p.tac, 8, 2)} TAC from SPX/TAC liquidity stays in V1, private: only SPX and ETH move`) : null);
      const to = el('div', { class: 'td-side to' }, el('small', {}, 'IN THE TIDE POOL'),
        el('strong', {}, S.worth?.lp ? `≈ ${amountText(S.worth.spx, 8, 0)} SPX + ${amountText(S.worth.eth, 18, 4)} ETH` : 'SPX + ETH'),
        el('em', {}, 'as SPX/ETH liquidity, earning its swap fees, private'));
      body.push(el('div', { class: 'td-flow' }, from, el('span', { class: 'td-arrow', 'aria-hidden': 'true' }, '→'), to));
      // what is held, one row each; with more than one, each can be left out, or moved alone in one press
      const src = sources();
      if (src.length && !job) {
        const ids = src.map((x) => x.id);
        body.push(el('ul', { class: 'td-what' }, ...src.map((x) => el('li', { class: 'td-src' },
          el('label', {}, src.length > 1 ? el('input', { type: 'checkbox', checked: !S.off.has(x.id), disabled: S.busy, onchange: (e) => { if (e.target.checked) S.off.delete(x.id); else S.off.add(x.id); look(); } }) : null,
            el('span', {}, el('b', {}, x.name), el('em', {}, ` ${amountText(x.spx * h.scale('spx'), 8, 2)} SPX${x.eth > 0n ? ` + ${amountText(x.eth * h.scale('eth'), 18, 4)} ETH` : ''}${x.locked ? ', bonded' : ''}`))),
          src.length > 1 && !x.locked ? el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy || !canStart, onclick: () => moveOnly(x.id, ids) }, 'MOVE ONLY THIS') : null))));
      }
      const steps = job ? job.steps : p.steps;
      if (steps.length) body.push(el('ol', { class: 'td-steps' }, ...steps.map((s) => el('li', { 'data-id': s.id, 'data-s': job?.done.includes(s.id) ? 'done' : S.marks[s.id] || null }, stepLabel(s)))));
      if (p.pending > 0n) body.push(el('p', { class: 'td-small' }, `Unclaimed TAC rewards on the farms that move: ${amountText(p.pending, 8, 4)} TAC. They are claimed first when they are worth more than the relay\'s fee; anything under that is given up when a farm is left.`));
      for (const k of p.kept) body.push(el('p', { class: 'td-small' }, `A farm position is bonded until ${new Date(k.until * 1000).toLocaleString()}; it moves once it is free.`));
      // a move already under way goes on (with no relay answering, the reader's wallet may send its last step, once told what that shows); a new one starts only
      // once the relay and the node answer, as nothing taken out of V1 into a box can be put back by this page
      const label = !ready ? 'OPENS WHEN THE TIDE POOL IS LIVE' : S.busy ? 'MOVING…' : job ? 'GO ON WITH THE MOVE' : S.ready == null ? 'CHECKING THE RELAY…' : !canStart ? 'OPENS WHEN THE RELAY IS UP' : 'MOVE IT ALL TO THE TIDE POOL';
      body.push(el('button', { type: 'button', class: 'td-go', disabled: S.busy || !ready || (!steps.length && !job) || (!job && !canStart) }, label));
      body.at(-1).addEventListener('click', go);
      if (ready && !job && S.ready && !canStart) body.push(el('p', { class: 'td-small' }, `The ${S.ready.relay ? 'Tide Pool node' : 'relay that finishes a move'} is not answering, so a move does not start: nothing has left V1. This opens by itself once it answers.`));
      body.push(el('p', { class: 'td-small' }, `Each V1 step pays V1's relay fee, shown as it goes. The withdrawals into your box show on Ethereum, as every V1 withdrawal does. What you hold in the Tide Pool, and every spend after, is hidden on chain.${ready ? '' : ' The Tide Pool is not on mainnet yet; this is what the move would be.'}`));
    }
    if (h.pub() && deployed()) {
      body.push(...boxesPart());
      if (S.boxes == null && !h.root() && h.canResign()) body.push(el('button', { type: 'button', class: 'td-btn alt', disabled: S.busy, onclick: () => act(walletNow) }, 'CHECK MY OLD BOXES'));
    }
    body.push(waitBox);
    body.push(el('p', { class: 'td-say', role: 'status' }, S.msg));
    root.replaceChildren(sea, el('div', { class: 'td-in' }, ...body));
  }
  m = { host, look, paint, state: S, root, open, summary };
  mounted.set(root, m);
  lastPanel = m;
  paint();
  look();
  return m;
}
