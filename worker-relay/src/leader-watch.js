// The Starfish leaders' watch: Render cron tacit-leader-watch, every 5 minutes (render.yaml). It exits non-zero only when a Starfish
// leader is stuck or gone, so this job's failure email means that and nothing else (tacit-monitor's carries every other critical).
// It reads only the leaders' public GET /state and GET /mempool and Ethereum: it holds no key. The verdicts: lib/starfish-leader-health.js.
//
//   STARFISH_BETA_LEADER_URL, STARFISH_BETA_BLOCKS   the beta's leader and landing contract (defaults below)
//   TIDE_LEADER_URL, TIDE_BLOCKS                      the Tide Pool's
//   STARFISH_BETA_HOUSE, STARFISH_BETA_SEATS          the house of the beta's turns and the seats known in its draw (defaults below)
//   TIDE_HOUSE, TIDE_SEATS                            the Tide Pool's
//   RPC_URLS                                          Ethereum read endpoints, comma separated, tried in turn
//   ALERT_WEBHOOK_URL                                 optional: each alert is also posted there as {text}
//   LEADER_STALL_WARN_SECS, LEADER_STALL_CRIT_SECS    the stall thresholds (defaults in the verdicts: 35 and 50 minutes)
import { createPublicClient, fallback, http, parseAbi } from 'viem';
import { mainnet } from 'viem/chains';
import { starfishLeaderVerdict, turnsVerdict } from './lib/starfish-leader-health.js';

const env = process.env;
const LEADERS = [
  { name: 'Starfish beta', url: env.STARFISH_BETA_LEADER_URL || 'https://tacit-v2-beta-leader.onrender.com', blocks: env.STARFISH_BETA_BLOCKS || '0x000000000000001a8f86d612db457d7c0252a282',
    house: env.STARFISH_BETA_HOUSE || '0x841d93ae315E3D9AF5Fd98C09299CA62148Ff65d', seats: Number(env.STARFISH_BETA_SEATS || 2) },
  { name: 'Tide Pool', url: env.TIDE_LEADER_URL || 'https://tacit-tide-leader.onrender.com', blocks: env.TIDE_BLOCKS || '0x0000000042f1E6B752c846853c337fA0d767004D',
    house: env.TIDE_HOUSE || '0xE23F398702A3B90138a31e7057869939fB891e5D', seats: Number(env.TIDE_SEATS || 0) },
];
const RPCS = (env.RPC_URLS || 'https://ethereum-rpc.publicnode.com,https://eth.drpc.org,https://rpc.mevblocker.io,https://1rpc.io/eth').split(',').map((s) => s.trim()).filter(Boolean);
const LOOKBACK_BLOCKS = 7200;          // about a day: a deposit older than that with no block since was paged on long before
const MAX_DEPOSITS = 60;               // deposits read per run, oldest first
const ZERO = '0x0000000000000000000000000000000000000000';
const STALL = Object.fromEntries([['warnSecs', env.LEADER_STALL_WARN_SECS], ['critSecs', env.LEADER_STALL_CRIT_SECS]].filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]));

const client = createPublicClient({ chain: mainnet, transport: fallback(RPCS.map((u) => http(u, { timeout: 15_000, retryCount: 1 }))) });
const ABI = parseAbi([
  'function height() view returns (uint64)',
  'function lastLanded() view returns (uint64)',
  'function depositKey(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) pure returns (bytes32)',
  'function pending(bytes32 key) view returns (address refund, uint40 madeAt, uint56 forced)',
  'event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from)',
  'function TURNS() view returns (address)',
]);
const TURNS_ABI = parseAbi([
  'function house() view returns (address)',
  'function proposedHouse() view returns (address)',
  'function houseGoneFrom() view returns (uint64)',
  'function seats() view returns (uint256)',
]);

const log = (...a) => console.log(`[leader-watch ${new Date().toISOString()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const said = (e) => String(e?.shortMessage || e?.message || e).slice(0, 200);
let criticals = 0;

async function alert(level, msg, extra = {}) {
  log(`${level.toUpperCase()}: ${msg}`, extra);
  if (level === 'critical') criticals++;
  if (!env.ALERT_WEBHOOK_URL) return;
  try {
    await fetch(env.ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `[tacit-leader-watch ${level}] ${msg}`, level, ...extra }), signal: AbortSignal.timeout(15_000) });
  } catch (e) { log('webhook post failed:', said(e)); }
}

async function readChain(address) {
  const r = (functionName) => client.readContract({ address, abi: ABI, functionName });
  const [height, lastLanded] = await Promise.all([r('height'), r('lastLanded')]);
  return { height: Number(height), lastLanded: Number(lastLanded) };
}

// who leads the contract's turns: its house, a proposed one, the epoch the house's seats end from, the other seats in the draw
async function readTurns(address) {
  const turns = await client.readContract({ address, abi: ABI, functionName: 'TURNS' });
  const r = (functionName) => client.readContract({ address: turns, abi: TURNS_ABI, functionName });
  const [house, proposed, goneFrom, seats] = await Promise.all([r('house'), r('proposedHouse'), r('houseGoneFrom'), r('seats')]);
  return { house, proposed, goneFrom: Number(goneFrom), seats: Number(seats) };
}

// the deposits made on the contract after its last landing and still pending there, oldest first
async function waitingDeposits(address, lastLanded, now) {
  const latest = await client.getBlockNumber();
  const back = BigInt(Math.min(LOOKBACK_BLOCKS, Math.ceil(Math.max(0, now - lastLanded) / 12) + 50));
  const logs = await client.getLogs({ address, event: ABI.find((x) => x.type === 'event'), fromBlock: latest > back ? latest - back : 0n, toBlock: latest });
  const out = [];
  for (const lg of logs.slice(0, MAX_DEPOSITS)) {
    const { asset, shares, amount, body, refund } = lg.args;
    const key = await client.readContract({ address, abi: ABI, functionName: 'depositKey', args: [asset, shares, amount, body, refund] });
    const [still, madeAt] = await client.readContract({ address, abi: ABI, functionName: 'pending', args: [key] });
    if (still !== ZERO && Number(madeAt) >= lastLanded) out.push({ at: Number(madeAt), tx: lg.transactionHash });
  }
  return out.sort((a, b) => a.at - b.at);
}

async function watch(l) {
  const get = async (path) => {
    const r = await fetch(`${l.url}${path}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  // the turns are the chain's own: read and said whether or not the leader answers
  const turns = await readTurns(l.blocks).catch((e) => { log(`${l.name}: turns unread: ${said(e)}`); return null; });
  for (const v of turnsVerdict({ name: l.name, turns, expect: { house: l.house, seats: l.seats } })) await alert(v.level, v.msg, v.extra);
  // a redeploy takes a leader down for about 4 minutes: it is asked again 2 minutes on before the watch says so
  let state = await get('/state').catch(() => null), why = '';
  if (!state) { await sleep(120_000); state = await get('/state').catch((e) => { why = said(e); return null; }); }
  if (!state) return alert('critical', `${l.name}: its leader (${l.url}) has not answered for 2 minutes (${why}): deposits and spends wait until it is back. Read its Render log`);
  const chain = await readChain(l.blocks).catch((e) => { log(`${l.name}: contract unread: ${said(e)}`); return null; });
  if (chain && Number(state.height) < chain.height) { await sleep(60_000); state = await get('/state').catch(() => state); }   // a block landed a moment ago is read on the leader's next step
  const mem = await get('/mempool').catch(() => null);
  const now = Math.floor(Date.now() / 1000);
  let waiting = [];
  if (chain) waiting = await waitingDeposits(l.blocks, chain.lastLanded, now).catch((e) => { log(`${l.name}: deposits unread: ${said(e)}`); return []; });
  const leader = { height: Number(state.height), starting: Boolean(state.starting), pending: Number(state.pending || 0), ready: mem && Number.isFinite(Number(mem.ready)) ? Number(mem.ready) : null };
  const verdicts = starfishLeaderVerdict({ name: l.name, leader, chain, waiting, now, ...STALL });
  for (const v of verdicts) await alert(v.level, v.msg, v.extra);
  log(`${l.name}: node height ${leader.height}${chain ? `, contract ${chain.height}, last landed ${Math.round((now - chain.lastLanded) / 60)} min ago` : ''}, ${leader.ready ?? `${leader.pending} pending`} ready, ${waiting.length} deposit(s) waiting since the last landing`);
}

async function main() {
  log(`run: ${LEADERS.map((l) => l.name).join(', ')}`);
  const results = await Promise.allSettled(LEADERS.map(watch));
  for (const r of results) if (r.status === 'rejected') log('check threw:', said(r.reason));
  log(`done: ${criticals} critical${criticals === 1 ? '' : 's'}`);
  // a check that threw is an unknown (an RPC blip), not a critical: only criticals fail the run, and the failed run is the page
  if (criticals > 0) process.exit(1);
}

main().catch((e) => { console.error('fatal', e); process.exit(1); });
