// STARFISH leaders page: the reads. Every value comes from Ethereum (eth_call, eth_getLogs, eth_getBlockByNumber, eth_getTransactionReceipt), read-only.
// Through the private route's wallet-read road like the Starfish tracker (private-route.js walletRpcFetch), over Tacit's node first and then the public nodes the
// tracker names; or, when the reader sets one, straight to their own node (an address on this computer: the page's CSP lists no other).
// What was read is kept in this browser (localStorage), so a reload draws the last picture at once and reads only what is new.
import { BETA } from '/starfish/tracker-config.js?cb=bdc6b28d';
import { encodeAggregate3, decodeAggregate3, MULTICALL3 } from '/starfish/tracker-core.js?cb=aae28498';
import {
  TOPIC, SEL, call, wordsOf, asAddress, parseLanded, parseJoined, parseLeft, parseEndpoint, ZERO, EPOCH_SLOTS, isAddress,
} from '/starfish/leaders/stats.js?cb=ef8e27ad';

export const CFG = {
  core: BETA.chain,                                                   // TacitBlocksV2
  seats: BETA.contracts.find((c) => c.name === 'Turns').addr,         // TacitSeatsV2 (the page's own name for it is Turns)
  coreFrom: BETA.startBlock,                                          // the block TacitBlocksV2 was created in (the creation transaction 0xaff8e474…, block 26,645,808)
  seatsFrom: 26645803,                                                // the block TacitSeatsV2 was created in (found by asking for its code block by block)
  explorer: BETA.explorer,
  nodes: ['https://node.tacit.finance/eth', ...BETA.rpc],
  chainId: 1,
};
const KEY = 'tacit.leaders.v1', NODE_KEY = 'tacit.leaders.node', SAFE = 64, SPAN = 20000;

export const ownNode = () => { try { return localStorage.getItem(NODE_KEY) || ''; } catch { return ''; } };
export const setOwnNode = (u) => { try { u ? localStorage.setItem(NODE_KEY, u) : localStorage.removeItem(NODE_KEY); } catch { /* not kept */ } };
// the only addresses the page's CSP lets it reach besides Tacit's nodes: one on this computer
export const localNode = (u) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?(\/[\w./-]*)?$/.test(String(u || '').trim());

let reader = null;
export async function getReader(force = false) {
  if (reader && !force) return reader;
  const { jsonRpc } = await import('/json-rpc.js?cb=56a2ec58');
  const own = ownNode();
  if (own && localNode(own)) return (reader = jsonRpc([own], globalThis.fetch.bind(globalThis)));
  const { walletRpcFetch } = await import('/private-route.js?cb=5190c3fe');
  return (reader = jsonRpc(CFG.nodes, walletRpcFetch(CFG.chainId)));
}

const clip = (e) => ({ ...e, url: String(e.url).slice(0, 200) });   // an announcement is any text its sender chose: kept short
const hex = (n) => '0x' + n.toString(16);
const num = (h) => Number(BigInt(h));

// several eth_calls as one Multicall3 call; a node that will not run it gets them one by one
export async function many(r, calls, block = 'latest') {
  try {
    const out = decodeAggregate3(await r('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(calls) }, block]), calls.length);
    return out.map((x) => (x.ok ? x.data : null));
  } catch {
    return Promise.all(calls.map((c) => r('eth_call', [{ to: c.to, data: c.data }, block]).catch(() => null)));
  }
}
const W = (h, i = 0) => (h ? wordsOf(h)[i] : null);

// The live state of the seats and the clock, at the latest block.
export async function readState(r) {
  const S = CFG.seats;
  const blk = await r('eth_getBlockByNumber', ['latest', false]);
  const head = num(blk.number), headTime = num(blk.timestamp);
  const base = [
    ['seats', SEL.seats], ['draw', SEL.draw], ['epoch', SEL.epoch], ['leader', SEL.leader], ['house', SEL.house], ['SEAT', SEL.SEAT], ['SLOT_BLOCKS', SEL.SLOT_BLOCKS],
    ['HOUSE_SEATS', SEL.HOUSE_SEATS], ['stakeToken', SEL.stakeToken], ['houseGoneFrom', SEL.houseGoneFrom], ['proposedHouse', SEL.proposedHouse],
  ];
  const res = await many(r, base.map(([, s]) => ({ to: S, data: s })), hex(head));
  const v = {}; base.forEach(([k], i) => { v[k] = res[i]; });
  if (res.some((x) => x == null)) throw new Error('seats: a read failed');
  const st = {
    head, headTime, seats: Number(W(v.seats)), draw: Number(W(v.draw)), epoch: Number(W(v.epoch)), leader: asAddress(v.leader), house: asAddress(v.house),
    SEAT: W(v.SEAT), slotBlocks: Number(W(v.SLOT_BLOCKS)), houseSeats: Number(W(v.HOUSE_SEATS)), stakeToken: asAddress(v.stakeToken),
    houseGoneFrom: Number(W(v.houseGoneFrom)), proposedHouse: asAddress(v.proposedHouse),
  };
  if (!isAddress(st.stakeToken)) throw new Error('seats: the stake token did not read as an address');      // (it goes into the commands the page offers to copy)
  // second round, which needs the first: this epoch's seed, who holds each seat, the slots still to come in this epoch, the token's symbol and decimals
  const epochLen = st.slotBlocks * EPOCH_SLOTS, firstSlot = st.epoch * EPOCH_SLOTS, lastSlot = firstSlot + EPOCH_SLOTS - 1;
  const later = [];                      // the first block of each slot of this epoch: leaderAt is read as the seats stand, so past slots answer too
  for (let s = firstSlot; s <= lastSlot; s++) later.push(s * st.slotBlocks);
  const cap = Math.min(st.seats, 400);
  const seatCalls = Array.from({ length: cap }, (_, i) => ({ to: S, data: call(SEL.seatAt, i, false) }));
  const calls = [
    { to: S, data: call(SEL.seedOf, st.epoch) }, { to: st.stakeToken, data: SEL.symbol }, { to: st.stakeToken, data: '0x313ce567' },
    ...later.map((b) => ({ to: S, data: call(SEL.leaderAt, b) })), ...seatCalls,
  ];
  const r2 = await many(r, calls, hex(head));
  st.seedKept = r2[0] != null && W(r2[0]) !== 0n;
  st.symbol = (() => { try { const h = r2[1].slice(2), len = Number(BigInt('0x' + h.slice(64, 128))); return new TextDecoder().decode(Uint8Array.from(h.slice(128, 128 + len * 2).match(/../g) || [], (x) => parseInt(x, 16))) || 'TAC'; } catch { return 'TAC'; } })();
  st.decimals = r2[2] ? Number(W(r2[2])) : 18;
  st.slots = later.map((b, i) => ({ block: b, slot: Math.floor(b / st.slotBlocks), leader: r2[3 + i] ? asAddress(r2[3 + i]) : null }));
  st.holders = r2.slice(3 + later.length).map((h) => (h ? asAddress(h) : null));
  st.holdersComplete = st.holders.length === st.seats && st.holders.every(Boolean);
  st.epochStart = st.epoch * epochLen;
  return st;
}

// ---- logs, kept in this browser
function load() {
  try { const c = JSON.parse(localStorage.getItem(KEY) || 'null'); if (c && c.v === 1 && c.core === CFG.core && c.seatsAt === CFG.seats) return c; } catch { /* a bad copy is read again */ }
  return { v: 1, core: CFG.core, seatsAt: CFG.seats, coreScanned: CFG.coreFrom - 1, seatsScanned: CFG.seatsFrom - 1, leaders: [], landed: [], times: {}, seatEvents: [], endpoints: [] };
}
function save(c) { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* full or private window: the next visit reads again */ } }
export const cached = () => view(load());

// landed rows in the cache are [height, block, time|null, leaderIndex, tx|0]; the page works on objects
function view(c) {
  return {
    landings: c.landed.map(([height, block, time, li, tx]) => ({ height, block, time: time ?? (c.times[block] ?? null), by: c.leaders[li], tx: tx || null })),
    seatEvents: c.seatEvents, endpoints: c.endpoints, scanned: c.coreScanned, seatsScanned: c.seatsScanned,
  };
}

// eth_getLogs over [from, to], in ranges of SPAN side by side, and a range a node refuses is halved
async function logs(r, filter, from, to) {
  const one = async (a, b) => {
    try { return await r('eth_getLogs', [{ ...filter, fromBlock: hex(a), toBlock: hex(b) }]); }
    catch (e) { if (b - a < 600) throw e; const m = Math.floor((a + b) / 2); return (await one(a, m)).concat(await one(m + 1, b)); }
  };
  const parts = [];
  for (let a = from; a <= to; a += SPAN) parts.push([a, Math.min(to, a + SPAN - 1)]);
  return (await Promise.all(parts.map(([a, b]) => one(a, b)))).flat();
}

// The block to read again from when a height is missing between two that are kept (a node that was behind answered "none" for a range it did not have yet): the landing before it.
const gapFrom = (c) => { for (let i = 1; i < c.landed.length; i++) if (c.landed[i][0] !== c.landed[i - 1][0] + 1) return c.landed[i - 1][1]; return Infinity; };
// Reads what is new since the cached scan and returns the picture. `onPart` is told when the landings are in (the seat events come in beside them).
export async function readLogs(r, head, onPart) {
  const c = load();
  const to = Math.max(0, head - SAFE);
  const tasks = [];
  if (to > c.coreScanned) tasks.push((async () => {
    const ls = await logs(r, { address: CFG.core, topics: [TOPIC.Landed] }, Math.min(c.coreScanned + 1, gapFrom(c)), to);
    const known = new Set(c.landed.map((x) => x[0]));
    for (const l of ls) {
      const p = parseLanded(l); if (!p || known.has(p.height)) continue;
      let li = c.leaders.indexOf(p.by); if (li < 0) li = c.leaders.push(p.by) - 1;
      c.landed.push([p.height, p.block, p.time, li, p.tx]); known.add(p.height);
    }
    c.landed.sort((a, b) => a[0] - b[0]);
    await fillTimes(r, c);
    // only the newest rows keep their transaction hash, the page lists only those
    c.landed.forEach((x, i) => { if (i < c.landed.length - 60) x[4] = 0; });
    c.coreScanned = to;
  })());
  if (to > c.seatsScanned) tasks.push((async () => {
    const [j, l, e] = await Promise.all([TOPIC.Joined, TOPIC.Left, TOPIC.Endpoint].map((t) => logs(r, { address: CFG.seats, topics: [t] }, c.seatsScanned + 1, to)));
    c.seatEvents.push(...j.map(parseJoined), ...l.map(parseLeft));
    c.endpoints.push(...e.map(parseEndpoint).map(clip));
    c.seatsScanned = to;
  })());
  await Promise.all(tasks);
  if (tasks.length) save(c);
  const v = view(c); onPart?.(v);
  // the newest SAFE blocks are not kept (they can still move); they are read each time and added to the picture
  // (from where the kept ones end: a head lower than an earlier one's would read some of them twice)
  const fresh = await readTail(r, c, Math.max(to, c.coreScanned, c.seatsScanned) + 1, head), kept = new Set(c.landed.map((x) => x[0]));
  return { ...v, landings: v.landings.concat(fresh.landings.filter((x) => !kept.has(x.height))), seatEvents: v.seatEvents.concat(fresh.seatEvents), endpoints: v.endpoints.concat(fresh.endpoints) };
}
async function readTail(r, c, from, head) {
  if (from > head) return { landings: [], seatEvents: [], endpoints: [] };
  const [ls, j, l, e] = await Promise.all([
    logs(r, { address: CFG.core, topics: [TOPIC.Landed] }, from, head),
    logs(r, { address: CFG.seats, topics: [TOPIC.Joined] }, from, head),
    logs(r, { address: CFG.seats, topics: [TOPIC.Left] }, from, head),
    logs(r, { address: CFG.seats, topics: [TOPIC.Endpoint] }, from, head),
  ]);
  const landings = ls.map(parseLanded).filter(Boolean);
  const need = landings.filter((x) => x.time == null);
  if (need.length) { const t = await blockTimes(r, [...new Set(need.map((x) => x.block))]); for (const x of landings) if (x.time == null) x.time = t.get(x.block) ?? null; }
  return {
    landings, seatEvents: [...j.map(parseJoined), ...l.map(parseLeft)],
    endpoints: e.map(parseEndpoint).map(clip),
  };
}
// the times of blocks a node's logs did not carry
async function blockTimes(r, blocks) {
  const out = new Map();
  for (let i = 0; i < blocks.length; i += 40) {
    const part = blocks.slice(i, i + 40);
    let res;
    try { res = await r.batch(part.map((b) => ({ method: 'eth_getBlockByNumber', params: [hex(b), false] }))); }
    catch { res = await Promise.all(part.map((b) => r('eth_getBlockByNumber', [hex(b), false]).catch((e) => e))); }
    res.forEach((x, k) => { if (x && !(x instanceof Error) && x.timestamp) out.set(part[k], num(x.timestamp)); });
  }
  return out;
}
async function fillTimes(r, c) {
  const need = c.landed.filter((x) => x[2] == null && c.times[x[1]] == null).map((x) => x[1]);
  if (!need.length) return;
  const t = await blockTimes(r, [...new Set(need)]);
  for (const [b, s] of t) c.times[b] = s;
  for (const x of c.landed) if (x[2] == null && c.times[x[1]] != null) { x[2] = c.times[x[1]]; delete c.times[x[1]]; }
}

// gas used by landing transactions (one receipt per transaction), kept by hash
const GAS_KEY = 'tacit.leaders.gas.v1';
export async function landingGas(r, txs) {
  let kept = {};
  try { kept = JSON.parse(localStorage.getItem(GAS_KEY) || '{}'); } catch { /* read again */ }
  const want = txs.filter((t) => t && kept[t] == null);
  if (want.length) {
    let res;
    try { res = await r.batch(want.map((t) => ({ method: 'eth_getTransactionReceipt', params: [t] }))); }
    catch { res = await Promise.all(want.map((t) => r('eth_getTransactionReceipt', [t]).catch((e) => e))); }
    res.forEach((x, i) => { if (x && !(x instanceof Error) && x.gasUsed) kept[want[i]] = num(x.gasUsed); });
    const keys = Object.keys(kept); if (keys.length > 120) for (const k of keys.slice(0, keys.length - 120)) delete kept[k];
    try { localStorage.setItem(GAS_KEY, JSON.stringify(kept)); } catch { /* not kept */ }
  }
  return txs.map((t) => (t ? kept[t] ?? null : null));
}

// one address: seats counted now and from the next epoch, what is leaving, and the seat numbers (for leave(i))
export async function readAddress(r, addr, st, nextCount) {
  const S = CFG.seats;
  const res = await many(r, [
    { to: S, data: call(SEL.seatsOf, addr) }, { to: S, data: call(SEL.tacSeatsOf, addr) },
    { to: S, data: call(SEL.leaving, addr) }, { to: S, data: call(SEL.leavingSwitched, addr) },
    { to: st.stakeToken, data: call(SEL.balanceOf, addr) }, { to: st.stakeToken, data: call(SEL.allowance, addr, S) },
  ]);
  const nextHolders = [];
  const n = Math.min(nextCount, 400);
  for (let i = 0; i < n; i += 100) {
    const part = await many(r, Array.from({ length: Math.min(100, n - i) }, (_, k) => ({ to: S, data: call(SEL.seatAt, i + k, true) })));
    nextHolders.push(...part.map((h) => (h ? asAddress(h) : null)));
  }
  const L = (h) => (h ? { amount: W(h, 0), until: Number(W(h, 1)) } : null);
  return {
    seatsNext: res[0] ? Number(W(res[0])) : null, tacSeats: res[1] ? Number(W(res[1])) : null, leaving: L(res[2]), leavingSwitched: L(res[3]),
    balance: res[4] ? W(res[4]) : null, allowance: res[5] ? W(res[5]) : null,
    seatNumbers: nextHolders.map((h, i) => (h === addr.toLowerCase() ? i : -1)).filter((i) => i >= 0),
    seatsNow: st.holders.filter((h) => h === addr.toLowerCase()).length,
  };
}
export { isAddress, ZERO };
