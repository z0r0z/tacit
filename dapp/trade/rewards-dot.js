import { rpc } from '/trade/util.js?cb=9c8b4133';

const KEY = 'tacit-rewards-owed-v1', TTL = 10 * 60e3, API = 'https://api.tacit.finance', DUST = 10n ** 16n;
// The points program's seasons, each paid by its own distributor (fixed here) and read from its own service: season 1's at the root of the API, season 2's behind /s2/.
const SEASON1 = { distributor: '0x000000C918e44A3a443937fA7594eA4f7C95D6b9', api: API }, SEASON2 = { distributor: '0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0', api: `${API}/s2`, named: true };   // (named: its service must name that distributor, or its numbers are not used)
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };

export const rememberOwed = (address, on) => store.set(KEY, JSON.stringify({ a: String(address).toLowerCase(), at: Date.now(), on: !!on }));
const cached = (address) => { try { const c = JSON.parse(store.get(KEY) || 'null'); return c && c.a === address && Date.now() - c.at < TTL ? !!c.on : null; } catch { return null; } };

const call = ({ to, data }) => rpc('eth_call', [{ to, data }, 'latest']);

// What one season still owes the address: its service's total (a plain GET) less what its own distributor says is paid.
async function pointsOwed(address, season = SEASON1) {
  const [c, paid] = await Promise.all([
    fetch(`${season.api}/claim/${address}`, { credentials: 'omit', signal: AbortSignal.timeout(10e3) }).then((r) => (r.ok ? r.json() : null)),
    call({ to: season.distributor, data: `0xc884ef83${address.slice(2).padStart(64, '0')}` }).then(BigInt),
  ]);
  if (!c) throw new Error('the points reward could not be read');
  if (season.named && String(c.distributor || '').toLowerCase() !== season.distributor.toLowerCase()) return 0n;
  const earned = BigInt(c.cumulativeAmount || 0);
  return c.proof && earned > paid ? earned - paid : 0n;
}
async function airdropClaimable(address) {
  const [{ makeTacAirdrop }, { keccak_256 }] = await Promise.all([import('/tac-airdrop.js'), import('/vendor/tacit-deps.min.js')]);
  const s = await makeTacAirdrop({ call, keccak256: keccak_256 }).status(address);
  if (s.reason === 'error') throw new Error('the airdrop could not be read');
  return !!s.claimable;
}

// What is owed is the sum over the seasons. Season 1 and the airdrop are read first and decide at once when either is enough: season 2 is only asked when they are not,
// and a season 2 that is down, slow or empty counts as nothing owed, so the dot is what it was before it existed.
export async function owedDot(address, set) {
  const hit = cached(address);
  if (hit != null) { set(hit); return; }
  const [p, a] = await Promise.allSettled([pointsOwed(address, SEASON1), airdropClaimable(address)]);
  let on = (p.status === 'fulfilled' && p.value >= DUST) || (a.status === 'fulfilled' && a.value);
  if (!on && (p.status === 'fulfilled' || a.status === 'fulfilled')) {
    const s2 = await pointsOwed(address, SEASON2).catch(() => 0n);
    on = (p.status === 'fulfilled' ? p.value : 0n) + s2 >= DUST;
  }
  if (on || (p.status === 'fulfilled' && a.status === 'fulfilled')) { rememberOwed(address, on); set(on); }
}
