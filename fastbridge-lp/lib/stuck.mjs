// Stuck-TAC classification and intake policy for the fast-bridge daemon. Pure: no I/O, no chain, no imports from dapp/.
//
// A fast-bridge provider receives TAC on Bitcoin and must bring it home over the regular bridge to lend it again. Two note
// kinds cannot go home: a note whose history the burn proof cannot follow (a shielded-pool exit, a pool/farm trade, TAC that
// arrived from Ethereum — all `unprovable`), and a note with too long a history (over the proof's bound). The proof's walk is
// bounded at 255 hops to the etch (MAX_HOPS_SOURCE in dapp/burndep-ux.js).
//
// The subtlety this module exists for: the provider's OWN lock and take are each a Tacit transfer, and bringing the note home
// adds a pre-burn move — three provenance steps (dapp/adaptor-btc-tx.js: "Each is a Tacit transfer"; docs/BRIDGE.md: "the move
// among them"). So a `traced` note the user can bridge at hops = 254 is STUCK once the provider takes it. A screen that calls
// every `traced` note clean is wrong at the margin. `classify` accounts for `swapHops` before it calls a note clean.
//
//   stuckConfig(C, env) -> { enabled, swapHops, cap, refuse:Set<class>, nearLimitAction:'account'|'refuse' }
//   classify(verdict, cfg) -> { class, hops|null, reason }
//   classifyInputs(verdicts, cfg) -> { class, hops, reason }   // the combined verdict of a lock's several inputs
//   makeStuckScreen({ vet, cfg }) -> async (inputs, { lineage }) => ({ why, retry? } | null)   // the EL's policy.screen
//
// A `verdict` is the shape dapp/burndep-ux.js `lineage()` gives, re-derived here (not imported):
//   { state:'tracked' } | { state:'traced', hops } | { state:'long', hops? } | { state:'unprovable', through } | { state:'unread' }

export const CLASSES = Object.freeze(['tracked', 'clean-traced', 'near-limit', 'long', 'pool-exit', 'unknown']);
export const DEFAULT_SWAP_HOPS = 3;   // lock + take + pre-burn move, from the user's input note (spec §8)
export const DEFAULT_CAP = 255;       // MAX_HOPS_SOURCE

const REASON = {
  'pool-exit': 'a note this lock spends has a history the bridge proof cannot follow, which this provider does not take',
  'long': 'a note this lock spends has too long a history for the bridge proof to carry home',
  'near-limit': 'a note this lock spends is too close to the history limit to bring home after the take',
  'unknown': 'the history of a note this lock spends could not be read just now',
};

export function stuckConfig(C = {}, env = process.env) {
  const s = (C && typeof C.stuck === 'object' && C.stuck) || {};
  const enabledFromEnv = env && env.FB_LP_STUCK != null ? String(env.FB_LP_STUCK).trim().toLowerCase() : '';
  if (enabledFromEnv && enabledFromEnv !== 'on' && enabledFromEnv !== 'off') throw new Error(`FB_LP_STUCK must be on or off (got "${env.FB_LP_STUCK}")`);
  const enabled = enabledFromEnv ? enabledFromEnv === 'on' : !!s.enabled;
  const swapHops = s.swapHops ?? DEFAULT_SWAP_HOPS;
  if (!Number.isInteger(swapHops) || swapHops < 0 || swapHops > 255) throw new Error(`stuck.swapHops must be a whole number from 0 to 255 (got "${s.swapHops}")`);
  const cap = s.cap ?? DEFAULT_CAP;
  if (!Number.isInteger(cap) || cap < 1 || cap > 256) throw new Error(`stuck.cap must be a whole number from 1 to 256 (got "${s.cap}")`);
  const refuse = new Set(Array.isArray(s.refuse) ? s.refuse : []);
  for (const r of refuse) if (!CLASSES.includes(r)) throw new Error(`stuck.refuse has an unknown class "${r}" (one of ${CLASSES.join(', ')})`);
  const nearLimitAction = s.nearLimitAction ?? 'account';
  if (nearLimitAction !== 'account' && nearLimitAction !== 'refuse') throw new Error(`stuck.nearLimitAction must be "account" or "refuse" (got "${s.nearLimitAction}")`);
  return { enabled, swapHops, cap, refuse, nearLimitAction };
}

export function classify(verdict, cfg) {
  const v = verdict || { state: 'unread' };
  switch (v.state) {
    case 'tracked': return { class: 'tracked', hops: null, reason: 'tracked by the reflection: bridges home in one transaction' };
    case 'unprovable': return { class: 'pool-exit', hops: null, reason: `${REASON['pool-exit']} (${v.through || 'unprovable'})` };
    case 'unread': return { class: 'unknown', hops: null, reason: REASON.unknown };
    case 'long': return { class: 'long', hops: Number.isInteger(v.hops) ? v.hops : null, reason: REASON.long };
    case 'traced': {
      const hops = Number(v.hops) || 0;
      const clean = hops + cfg.swapHops <= cfg.cap;
      return { class: clean ? 'clean-traced' : 'near-limit', hops, reason: clean ? `${hops} hop(s), ${cfg.cap - hops} of margin after a swap` : `${hops} hop(s): the swap's ${cfg.swapHops} steps would pass ${cfg.cap}` };
    }
    default: return { class: 'unknown', hops: null, reason: REASON.unknown };
  }
}

// The combined verdict of a lock's inputs. A lock can co-spend several notes (dapp/adaptor-btc-tx.js lockTransfer takes many),
// and the proof's provenance unions their histories, so the worst class wins and traced hops are summed (conservative).
export function classifyInputs(verdicts, cfg) {
  const vs = Array.from(verdicts || []);
  if (vs.some((v) => !v || v.state === 'unread')) return { class: 'unknown', hops: null, reason: REASON.unknown };
  if (vs.some((v) => v.state === 'unprovable')) return { class: 'pool-exit', hops: null, reason: REASON['pool-exit'] };
  if (vs.some((v) => v.state === 'long')) return { class: 'long', hops: null, reason: REASON.long };
  const traced = vs.filter((v) => v.state === 'traced');
  if (traced.length === 0) return { class: 'tracked', hops: 0, reason: 'every input is tracked by the reflection' };
  const hops = traced.reduce((s, v) => s + (Number(v.hops) || 0), 0);
  const clean = hops + cfg.swapHops <= cfg.cap;
  return { class: clean ? 'clean-traced' : 'near-limit', hops, reason: clean ? `${hops} combined hop(s)` : `${hops} combined hop(s): the swap's ${cfg.swapHops} steps would pass ${cfg.cap}` };
}

// Map the burndep trace's answer (POST /reflection/burndep/trace) to a lineage-style verdict, mirroring the classes
// dapp/burndep-ux.js `lineage()`/`unprovableThrough` and tools/fastbridge-lp-inventory.mjs produce. `res` is the parsed
// answer: { ok, hops } on success, else { ok:false, error }. A note still being read, or any unrecognised answer, is
// `unread` so the screen fails closed. (A `tracked` note traces as ok with few hops, which classifies clean-traced.)
export function verdictFromTrace(res = {}) {
  if (res.ok) return { state: 'traced', hops: Number(res.hops) || 0 };
  const m = String(res.error || res.status || '');
  const kind = /classified as '([a-z_]+)'/.exec(m), op = /resolvable leaf \(opcode 0x([0-9a-f]{2})\)/i.exec(m);
  let through = null;
  if (kind) through = kind[1] === 'crossout_mint' ? 'arrived' : /^(swap|lp_|harvest|protocol_fee|farm)/.test(kind[1]) ? 'pool' : 'other';
  else if (/does not recogni/i.test(m) || (op && /^6[cd]$/i.test(op[1]))) through = 'shielded';
  else if (op) through = 'other';
  else if (/not produced by a known cxfer and not a supply leaf|non-confidential input at index|atomic settlement whose asset input/i.test(m)) through = 'other';
  if (through) return { state: 'unprovable', through };
  if (/exceed|too long|more than \d+ transfers|max.?depth|provenance exceeded/i.test(m)) return { state: 'long' };
  return { state: 'unread' };
}

// The classes that cannot be brought home once the provider holds them (near-limit strands because the take consumes margin).
export const STUCK_CLASSES = new Set(['near-limit', 'long', 'pool-exit']);

// Model the provider's free pool-TAC capacity over a stream of incoming bridges. `bridges` is [{ amount:bigint|string,
// trueClass }]. WITHOUT policy the daemon takes everything (anyTac), so every stuck-class note it receives is capital it
// can never lend again. WITH policy it refuses the classes it cannot bring home (cfg.refuse, plus near-limit when
// nearLimitAction is 'refuse'), so that capital is never taken out of circulation. `wronglyRecoverable` is the near-limit
// TAC a model that calls every `traced` note clean (the other entries) counts as recoverable, but which strands once taken.
export function simulateCapacity({ bridges, cfg, startCapacity = 0n }) {
  const refused = (cls) => cfg.refuse.has(cls) || (cls === 'near-limit' && cfg.nearLimitAction === 'refuse');
  let withoutStuck = 0n, withStuck = 0n, wrong = 0n;
  for (const br of bridges || []) {
    const a = BigInt(br.amount || 0), cls = br.trueClass;
    if (!STUCK_CLASSES.has(cls)) continue;         // tracked / clean-traced come home, no capacity lost either way
    withoutStuck += a;                             // anyTac takes it and it strands
    if (!refused(cls)) withStuck += a;             // the policy still took it (accounted) and it strands
    if (cls === 'near-limit') wrong += a;          // a "traced = clean" model counts this recoverable
  }
  const start = BigInt(startCapacity);
  return {
    without: { endCapacity: start - withoutStuck, stuck: withoutStuck },
    withPolicy: { endCapacity: start - withStuck, stuck: withStuck },
    wronglyRecoverable: wrong,
  };
}

// Split a read-only inventory (tools/fastbridge-lp-inventory.mjs results: { amount, cls, hops? }) by class, folding the
// margin rule into `bridgeable` so a note one swap from the limit shows as near-limit rather than clean. Returns five
// buckets, each { n, amount:bigint }. `clean` is capital the provider can bring home; `nearLimit` strands once taken.
export function splitInventory(results, cfg) {
  const b = { clean: { n: 0, amount: 0n }, nearLimit: { n: 0, amount: 0n }, long: { n: 0, amount: 0n }, poolExit: { n: 0, amount: 0n }, unknown: { n: 0, amount: 0n } };
  for (const r of results || []) {
    const amount = BigInt(r.amount || 0);
    let key;
    if (r.cls === 'bridgeable') key = classify({ state: 'traced', hops: Number(r.hops) || 0 }, cfg).class === 'near-limit' ? 'nearLimit' : 'clean';
    else if (r.cls === 'too long' || r.cls === 'long') key = 'long';
    else if (r.cls === 'unknown' || r.cls == null) key = 'unknown';
    else key = 'poolExit';   // shielded-pool exit, pool/farm trade, arrived from Ethereum, other — none bridges home
    b[key].n++; b[key].amount += amount;
  }
  return b;
}

// The policy.screen the Ethereum locker calls (dapp/fastbridge-el.js:154) at lock-accept. `vet(inputs)` returns a
// Map<`${txid}:${vout}`, verdict>. Returns { why } to refuse the lock, { why, retry:true } to ask again, or null to go on.
export function makeStuckScreen({ vet, cfg }) {
  return async (inputs, { lineage = false } = {}) => {
    const verdicts = await vet(inputs);
    const r = classifyInputs(verdicts instanceof Map ? verdicts.values() : verdicts, cfg);
    if (r.class === 'unknown') return { why: REASON.unknown, retry: true };
    if (cfg.refuse.has(r.class)) return { why: r.reason || REASON[r.class] || 'this provider does not take a note like this' };
    if (r.class === 'near-limit' && cfg.nearLimitAction === 'refuse') return { why: r.reason || REASON['near-limit'] };
    return null;
  };
}
