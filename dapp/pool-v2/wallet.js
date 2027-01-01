// A pool v2 wallet for one pool: keys from the sign-in's root, notes found by scanning (recovery from keys alone), shields sent from the
// person's Ethereum account, and spends proven here and sent through a relayer on the private route.
//
//   const w = createPoolV2Wallet({ root, chainId, pool, deployBlock, rpc, relay, prove, store })
//   await w.sync(); w.balance(ASSET.ETH)
//   w.shieldCall(ASSET.ETH, units, unitWei) -> { to, data, value }   for the connected account to send (a deposit is public)
//   await w.send({ to: 'tacitp2:…', asset, units })          a private transfer; the relayer's fee comes out of the same notes
//   await w.withdraw({ recipient: '0x…', asset, units })      a public payout to an Ethereum address
//
// `rpc` reads the chain (makeRpc over the page's private-route fetch); `relay` is makeRelay(...); `prove` is makeProver(...). `store`
// ({ get, set, remove? }) keeps one number across visits, the next deposit number, so two deposits never share an inner; nothing secret or
// note-specific is stored, its name is made from the wallet's cache key and says nothing of the wallet, and a lost store costs nothing
// but a scan (the scan finds every used number).
//
// A quote is checked before anything is proven: the relayer it names (one of `relayers`, when the page pins them), its chain and time, and its
// fee, which may not pass a ceiling the wallet works out from its own read of the chain (feeCeilingWei; for another asset, `maxFee` must be
// given). The fee is the quote's for the spend's shape (`fees`, by notes out: a spend that makes no change note pays less), and that the
// notes cover it is checked first. Then `confirm({ fee, relayer, asset, amount, fn, recipient, payee, inFlight })`, when given, shows them
// to the person, and a "no" sends nothing (`recipient`: the Ethereum address a withdrawal or exit pays, else null; `payee`: the pool
// address a transfer pays, else null; `inFlight`: an earlier payment to the same one is still on its way, so this is a second). A spend
// from the person's own account is confirmed too (`self: true`, fee 0, `relayer` their account), since their Ethereum wallet shows only
// the call's bytes.
//
// A spend that was proven and handed on stays valid until one of its notes is spent: the pool takes it from anyone and it has no deadline,
// whatever the relayer said of it. So the next spend of that asset takes one of the same notes (`tied`, spend.js pickInputs), and the two
// cannot both land; the list is kept sealed beside the scan, so a reload does not forget a spend on its way. A payment tried again to
// the same payee has to take one (`must`): after the chain reverted it, through the person's own account while the relayer holds those
// notes (a relayed second payment is refused), and after a submission of unknown fate, by either way.
//
// Every sync is checked: logs that do not follow the tree (scan.js `diverged`: a chain reorganised under the scan, a node that skipped blocks),
// or a rebuilt root that is not the pool's own `root()` at the block the scan reached (the same with as many insertions, or a node that left
// logs out), start the scan over from the deploy block, once; a second miss is an error and nothing is spent. The root read is one eth_call
// that names nothing of the wallet's. A node that cannot answer it for that block (one a block behind) leaves the check to the next sync.
//
// `scanStore` ({ get(name), set(name, bytes) }, async: the card's is IndexedDB) keeps the scan between visits: a scan whose root the pool
// confirmed is sealed (AES-GCM under keys.cache, which comes from the root and names the chain and pool) under a name made from the same key,
// so the store holds nothing it can read or link to the wallet. A visit opens it and goes on from the first block it had not settled
// (scan.js); it stands only once the pool's root at the block it reached is the scan's (a copy that does not open, does not match, or that
// no node can check yet is dropped for a scan from the deploy block). A node that leaves the scan far behind the head is an error, and
// nothing is spent from it.
// With scanStore, payments also require a readable, writable journal and, in browsers, Web Locks.
// A stale writer stops until reload. Hosts omitting scanStore have only in-memory protection.
//
// Three exits name a value that their contract cannot check and that nothing undoes once it is bound: a cross-out's Bitcoin destination, the
// key a txBTC lock is redeemed for, and the note an escrow lock refunds to. `crossOut` and `redeemToBitcoin` build the first two here, from the
// chain and the wallet's own keys, and `exitTo` takes neither by hand; a lock's refund note has to be one of this wallet's numbered deposits.
// A cross-out goes to this wallet's own Bitcoin key (keys.js bitcoinNotePriv), or to another key only beside that key's own signature
// (btc-envelopes.js crossoutKeyHeld): what Bitcoin mints there is spent by signatures of exactly that key and by nothing else.
// Their reads name a contract and a public id (an asset, a lock); those that name the lock being redeemed are held to the private route
// (card.js namesOwn).
//
// `txbtc` ({ asset, stopAt? }) is the pool's txBTC (deployments.js): its asset id, and the unix time after which no txBTC is brought into
// the pool or redeemed by this wallet. Without it there is no txBTC exit.
// `memoRho` is the pool's rule for the rho of a note that comes with a memo (memo.js): 'bound' (the default: the rho names the chain and
// pool, so a note copied into another pool is no note there) or 'unbound' (the first Sepolia preview's notes alone; deployments.js).
//
// The proof's layout is the pool's (`layout`, spend.js): 'dual' (DualMode, the default) proves fast spends, the BLS proof and a garnish
// packet from `garnish` (garnish.js), and reads DualMode's fastOff() (at the pool's verifier()) before it asks for a quote and around the
// proof. Once fast mode is off, which is for good, every spend this wallet builds (a transfer, a withdrawal, each exit) carries the packet
// alone (spend.js mode 'alone'): no BLS proof, no batch, nothing but this device. A fast spend caught by the switch while it was being
// proven is proven again that way, with the fee and relayer the person agreed to; one caught after it was handed to the relayer comes
// back from `settled()` with `fastOff: true`, and the next try goes alone. A relayer that sends no such spend is answered with an error
// that says to send from the person's own account (`ownAccount: true`), which needs no relayer. 'bls' is a pool whose verifier is the
// BLS verifier itself (the DEV previews). `onProgress` gets the garnish's progress.
import { poolKeys, decodeAddress } from './keys.js';
import { recoverEscrows } from './escrow-recovery.js';
import { swapSecrets, readLocks, stateOf as escrowState, lockIdOf, claimCall, refundCall, settleCall, sendFromKey, STATE } from './escrow.js';
import { Scanner, REORG_DEPTH } from './scan.js';
import { buildSpend, shapeOf, inputsFor } from './spend.js';
import { readVerifier, readFastOff, maxTokens, txGasLimit, forkOf } from './dualmode.js';
import { txCall, shieldCall, selector, SEL, VIEW, word, exitData as exitDataOf, decodeSwapShield, decodeV2Deposit } from './abi.js';
import { ASSET, ETH_UNIT, R, toBytes, innerOf, leafOf, MAX_UNITS } from './model.js';
import { secp, keccak_256, bytesToHex, hexToBytes } from '../vendor/tacit-deps.min.js';
import { prf, open, MEMO_LEN } from './memo.js';

// All cooperating tabs serialize just the journal compare/write. Use a constant
// lock name so querying Web Locks cannot reveal wallet-specific identifiers.
// Non-browser hosts without Web Locks can coordinate only within this module.
let localWrites = Promise.resolve();
function journalWrite(write) {
  if (globalThis.navigator?.locks) return navigator.locks.request('tacit-pool-v2-journal', write);
  if (typeof window !== 'undefined' || typeof self !== 'undefined') throw new Error('Web Locks unavailable');
  const result = localWrites.then(write);
  localWrites = result.catch(() => {});
  return result;
}
const sameRecord = (a, b) => a == null ? b == null :
  b instanceof Uint8Array && a.length === b.length && a.every((v, i) => b[i] === v);
const journalError = () => Object.assign(new Error(
  'Payment history changed or could not be saved. This attempt was not sent. Check storage, reload and review earlier payments before retrying.'
), { journalBlocked: true });

const GWEI = 10n ** 9n;
const ZERO_ADDR = '0x' + '0'.repeat(40);
const LANE_STALE = '0x' + selector('LaneStale()'); // BridgeGate's refusal of a cross-out while its lane has not opened yet, is stale or is off
// the hash of no memo: what a note the escrow shields to a numbered deposit is bound to
const NO_MEMO = BigInt('0x' + bytesToHex(keccak_256(new Uint8Array())));
const hexAddr = (w) => '0x' + w.toString(16).padStart(40, '0');
/** The tip a relayer's quote may price gas with, at most (fulfiller/pool-v2-relay.mjs caps its own at this). */
export const MAX_TIP_WEI = 2n * GWEI;
/**
 * The gas limit a quote may price each spend at, at most: above the relayer's own for its largest shape (worker/src/pool-v2-relay.js gasOf x
 * 1.2: a pool spend 1.38M, a swap through the router 2.4M).
 */
export const CEILING_GAS = Object.freeze({ transact: 1_500_000n, other: 2_600_000n });
/**
 * The same for a fast spend (DualMode): execution at most CEILING_FAST_EXEC, above the relayer's own x 1.2 for its largest shape (a pool
 * spend 3.10M, a swap through the router 4.12M: worker/src/pool-v2-relay.js execOf), and the calldata of the largest packet with this spend's
 * exitData, every byte non-zero, under the calldata floor (a pool spend about 5.16M in all, about 8.2M after Glamsterdam: dualmode.js forkOf).
 */
export const CEILING_FAST_EXEC = Object.freeze({ transact: 3_300_000n, other: 4_400_000n });
export const ceilingGas = (fn, { layout = 'bls', exitBytes = 0, fork = 'prague' } = {}) => {
  const k = fn === 'transact' ? 'transact' : 'other';
  return layout === 'dual' ? txGasLimit(maxTokens('fast', exitBytes), CEILING_FAST_EXEC[k], 10_000, { fork }) : CEILING_GAS[k];
};
/**
 * The most a quote for an ETH spend may ask, in wei, from the wallet's own read of the base fee: `gas` at four times the base fee (the
 * relayer prices at twice it, and it may rise between the two reads) plus MAX_TIP_WEI, with the relayer's quote margin (a quarter).
 */
export const feeCeilingWei = (baseFee, gas) => (BigInt(gas) * (4n * BigInt(baseFee) + MAX_TIP_WEI) * 5n) / 4n;
/** How long the notes of a spend the chain reverted stay out of new spends: the relayer sends no spend of them for that long (worker/src/pool-v2-relay.js HELD_S). */
export const HELD_MS = 7 * 86_400_000;

/** An Ethereum address as typed: 0x and 40 hex digits, and when it mixes cases, its EIP-55 checksum must hold (a mistyped one is refused). */
export function checkAddress(a) {
  const s = String(a ?? '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(s) || /^0x0{40}$/.test(s)) return false;
  const h = s.slice(2);
  if (h === h.toLowerCase() || h === h.toUpperCase()) return true;
  const k = bytesToHex(keccak_256(new TextEncoder().encode(h.toLowerCase())));
  return [...h].every((c, i) => (parseInt(k[i], 16) >= 8 ? c === c.toUpperCase() : c === c.toLowerCase()));
}

/** A quote's fees by notes out (0, 1, 2) as bigints; a quote without them asks its one fee for every shape. */
export function quoteFees(q) {
  const ok = (x) => /^\d{1,20}$/.test(String(x));
  if (Array.isArray(q?.fees) && q.fees.length === 3 && q.fees.every(ok)) return q.fees.map(BigInt);
  if (!ok(q?.fee)) throw new Error('The relayer\'s quote has no fee');
  return [0, 1, 2].map(() => BigInt(q.fee));
}

/** A quote's fee, once the quote is checked (throws when it names another chain or relayer, has run out, or asks more than `maxFee`). */
export function checkQuote(q, { chainId, relayers = null, maxFee = null, now = Date.now() }) {
  if (!q || !checkAddress(q.relayer)) throw new Error('The relayer\'s quote names no relayer');
  if (relayers?.length && !relayers.some((r) => r.toLowerCase() === String(q.relayer).toLowerCase())) throw new Error(`The relayer's quote names ${q.relayer}, not a relayer this page knows`);
  if (q.chainId != null && String(q.chainId) !== String(chainId)) throw new Error('The relayer\'s quote is for another chain');
  if (q.until != null && !(Number(q.until) > now)) throw new Error('The relayer\'s quote has run out: try again');
  if (!/^\d{1,20}$/.test(String(q.fee))) throw new Error('The relayer\'s quote has no fee');
  const fee = BigInt(q.fee);
  if (maxFee != null && fee > BigInt(maxFee)) throw Object.assign(new Error('The relayer asks more than this wallet will pay for the gas now. Nothing was sent.'), { fee, maxFee: BigInt(maxFee) });
  return fee;
}

// A relayer that sends no spend whose packet goes alone refuses the mode by name, at the quote or at the submission (a 400 "mode is bls,
// fast or slow": what worker/src/pool-v2-relay.js modeOf and limitFor answered before they priced 'alone', and what a relayer still on that
// code answers): the person's own account sends such a spend with no relayer. Tacit's relayer takes the mode now (its MODES).
const noAloneRelay = (e) => !!e?.rejected && /^mode is\b/.test(String(e?.message ?? ''));
const ownAccountOnly = () => Object.assign(new Error("The relayer does not send this pool's spends for now. Nothing was spent. You can send this one from your own Ethereum wallet."), { fastOff: true, rejected: true, ownAccount: true });

export function createPoolV2Wallet({ root, chainId, pool, deployBlock = 0n, rpc, relay, prove, store = null, logStep = undefined, relayers = null, confirm = null, scanStore = null,
  layout = 'dual', garnish = null, onProgress = null, memoRho = 'bound', txbtc = null }) {
  if (layout !== 'dual' && layout !== 'bls') throw new Error(`pool-v2: no proof layout ${layout}`);
  if (memoRho !== 'bound' && memoRho !== 'unbound') throw new Error(`pool-v2: no memo rho rule ${memoRho}`);
  const keys = poolKeys(root, { chainId, pool }, { unboundRho: memoRho === 'unbound' });
  const secrets = swapSecrets(root, { chainId, pool });
  // txBTC on this pool (deployments.js): the pool's asset id of it, and the time after which this wallet brings none into the pool and
  // redeems none (set ahead of a Bitcoin fork the gate program cannot read: a lock redeemed after one could not be opened)
  const btc = txbtc?.asset == null ? null : { asset: BigInt(txbtc.asset), stopAt: txbtc.stopAt == null ? null : Number(txbtc.stopAt) };
  if (btc?.stopAt != null && !Number.isSafeInteger(btc.stopAt)) throw new Error('pool-v2: the txBTC stop time is in unix seconds');
  const btcStopped = (nowMs) => btc?.stopAt != null && Math.floor(nowMs / 1000) >= btc.stopAt;
  const stopDay = () => new Date(btc.stopAt * 1000).toISOString().slice(0, 10);
  const noBtcIn = (asset) => {
    if (btc && BigInt(asset) === btc.asset && btcStopped(Date.now())) {
      throw new Error(`txBTC here stopped on ${stopDay()}, ahead of a Bitcoin change its gate cannot read: bring no more of it in, and move what you hold to the txBTC that replaces it. Nothing was sent.`);
    }
  };
  const fresh = (gap) => new Scanner(keys, { fromBlock: BigInt(deployBlock), gap, logStep });
  let scanner = fresh();
  const pending = new Set(); // nullifiers of notes in a spend that was sent and is not yet seen on chain
  // each spend proven and handed on that is not yet settled: { nfs: its notes' nullifiers, until: when a hold on them ends, or 0,
  // paid: marks of whom those spends pay (paidMark) }
  const tied = [];
  const first = () => tied.map((g) => g.nfs);
  const key = 'pool-v2-deposit:' + bytesToHex(prf(keys.cache, 'tacit-pool-v2-deposit-name')).slice(0, 32);
  // the number of deposits this wallet has handed out: kept in the host's store, and in memory beside it, so a host with no store (or
  // one whose store fails: a private window, a full quota) still never hands one number out twice in a session
  let handed = 0;
  const read = (k) => { try { return store?.get(k); } catch { return null; } };
  const stored = () => Math.max(Number(read(key) ?? 0) || 0, handed);
  let everSynced = false; // a sync has finished: the deposit numbers already used are known
  const hand = (n) => { handed = n; try { store?.set(key, String(n)); } catch { /* kept in memory */ } scanner.widen(n); };
  {
    // the name this number had before named the wallet (its short address): read once, kept under the new name, and removed
    const was = `pool-v2:${chainId}:${String(pool).toLowerCase()}:${keys.short}:deposit`, n = Number(read(was) ?? 0) || 0;
    if (n > stored()) hand(n);
    try { if (read(was) != null) store.remove?.(was); } catch { /* left: it is read again next time */ }
  }

  // The card writes this before handing a public shield to the provider. Unlike the
  // optional scan cache, a failed journal write must stop the handoff.
  const shieldName = 'pool-v2-shield:' + bytesToHex(prf(keys.cache, 'tacit-pool-v2-shield-name')).slice(0, 32);
  const shieldKey = () => crypto.subtle.importKey('raw', prf(keys.cache, 'tacit-pool-v2-shield-seal'), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const storageError = () => new Error('Cannot read or save shield history. Check your Ethereum wallet before trying again.');
  const shieldHistory = {
    name: shieldName,
    matchesDeposit(record, event) {
      const inner = keys.depositInner(record.deposit);
      return event?.kind === 'Shielded' && event.asset === ASSET.ETH && event.from === record.from &&
        event.units === BigInt(record.units) && event.inner === inner && event.memo.length === 0 &&
        event.leaf === leafOf(ASSET.ETH, event.units, inner);
    },
    async read() {
      const raw = store?.get(shieldName);
      if (raw === null) return null;
      try {
        const b = hexToBytes(raw);
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, await shieldKey(), b.slice(12));
        return JSON.parse(new TextDecoder().decode(plain));
      } catch { throw storageError(); }
    },
    async write(record) {
      if (record === null) {
        store.remove(shieldName);
        if (store.get(shieldName) !== null) throw storageError();
        return;
      }
      // A later reservation can advance the counter while the provider has the prompt.
      const counter = Number(store?.get(key));
      if (!Number.isSafeInteger(counter) || counter < record.deposit + 1 ||
          (!record.hash && counter !== record.deposit + 1)) throw storageError();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await shieldKey(), new TextEncoder().encode(JSON.stringify(record)));
      const raw = bytesToHex(iv) + bytesToHex(new Uint8Array(ct));
      store.set(shieldName, raw);
      if (store.get(shieldName) !== raw) throw storageError();
    },
  };

  // the most this wallet pays a relayer for a spend in `asset`, in its units
  async function ceiling(asset, fn, maxFee, exitBytes) {
    if (BigInt(asset) !== ASSET.ETH) {
      if (maxFee == null) throw new Error('Say the most you will pay the relayer in this asset (maxFee)');
      return BigInt(maxFee);
    }
    const block = await rpc('eth_getBlockByNumber', ['latest', false]);
    const own = feeCeilingWei(BigInt(block?.baseFeePerGas ?? 0), ceilingGas(fn, { layout, exitBytes, fork: forkOf(block) })) / ETH_UNIT;
    return maxFee == null || BigInt(maxFee) > own ? own : BigInt(maxFee);
  }
  // DualMode's switch: the pool's verifier is immutable, so it is read once
  let verifier = null;
  const fastOff = async () => readFastOff(rpc, verifier ??= await readVerifier(rpc, pool));
  const proving = layout === 'dual' ? { layout, garnish, fastOff, onProgress } : { layout };
  // The form a spend's proof takes now (spend.js): fast while DualMode's switch is not thrown, the packet alone once it is (it is thrown
  // for good); null for a BLS-only pool, which has one form
  const proofMode = async () => (layout !== 'dual' ? null : (await fastOff()) ? 'alone' : 'fast');
  // Proves a spend in `mode`. buildSpend reads the switch again before and after a fast proof and hands none on once it is thrown (the
  // pool would refuse it): the same spend, to the same payee with the same fee and relayer, is then proven once more with its packet alone
  async function proveSpend(fields, mode) {
    if (mode == null) return buildSpend({ ...fields, prove, ...proving });
    try { return await buildSpend({ ...fields, prove, ...proving, mode }); } catch (e) {
      if (mode !== 'fast' || !e?.fastOff) throw e;
      return buildSpend({ ...fields, prove, ...proving, mode: 'alone' });
    }
  }

  // the pool's root at the block the scan reached is the scan's: true, false, or null when the node cannot say
  async function rootMatches() {
    if (scanner.block < BigInt(deployBlock)) return true;
    let r;
    try { r = await rpc('eth_call', [{ to: pool, data: '0x' + SEL.root }, '0x' + scanner.block.toString(16)]); } catch { return null; }
    if (typeof r !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(r)) return null;
    return BigInt(r) === scanner.tree.root();
  }
  // the scan kept between visits
  const kept = scanStore && keys.cache ? {
    name: 'pool-v2-scan:' + bytesToHex(prf(keys.cache, 'tacit-pool-v2-scan-name')).slice(0, 32),
    key: crypto.subtle.importKey('raw', prf(keys.cache, 'tacit-pool-v2-scan-seal'), 'AES-GCM', false, ['encrypt', 'decrypt']),
    opened: false, at: null, // the block and tree size last kept
  } : null;
  async function openKept() {
    kept.opened = true;
    try {
      const b = await scanStore.get(kept.name);
      if (!(b instanceof Uint8Array) || b.length < 29) return;
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, await kept.key, b.subarray(12));
      const s = Scanner.restore(keys, JSON.parse(new TextDecoder().decode(plain)), { fromBlock: BigInt(deployBlock), logStep });
      if (s.block >= scanner.block) { scanner = s; kept.at = `${s.block}:${s.tree.next}`; kept.unconfirmed = true; }
    } catch { /* a copy that does not open is dropped: the next kept scan replaces it */ }
  }
  async function keep() {
    const at = `${scanner.block}:${scanner.tree.next}`;
    if (at === kept.at) return;
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await kept.key, new TextEncoder().encode(JSON.stringify(scanner.snapshot()))));
      const b = new Uint8Array(12 + ct.length); b.set(iv); b.set(ct, 12);
      await scanStore.set(kept.name, b);
      kept.at = at;
    } catch { /* not kept: the next visit scans further */ }
  }
  // the spends on their way, kept the same way (another name and key from the same cache key)
  const keptTied = scanStore && keys.cache ? {
    name: 'pool-v2-tied:' + bytesToHex(prf(keys.cache, 'tacit-pool-v2-tied-name')).slice(0, 32),
    key: crypto.subtle.importKey('raw', prf(keys.cache, 'tacit-pool-v2-tied-seal'), 'AES-GCM', false, ['encrypt', 'decrypt']),
    opening: null, previous: null, blocked: false, damaged: false,
  } : null;
  async function openTied() {
    let held = false; // a record is there: if it then cannot be read, it is damaged and the person may start it again
    try {
      const b = await scanStore.get(keptTied.name);
      if (b == null) return;
      held = true;
      if (!(b instanceof Uint8Array) || b.length < 29) throw journalError();
      keptTied.previous = b.slice();
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, await keptTied.key, b.subarray(12));
      const j = JSON.parse(new TextDecoder().decode(plain));
      if (j?.v !== 1 || !Array.isArray(j.tied)) throw journalError();
      for (const g of j.tied) {
        if (!Array.isArray(g?.nfs) || (g.nfs.length !== 1 && g.nfs.length !== 2)
          || !Number.isFinite(g.until) || !Array.isArray(g.paid) || !g.paid.every(x => typeof x === 'string')) throw journalError();
        const t = { nfs: new Set(g.nfs.map(BigInt)), until: g.until, paid: g.paid };
        tied.push(t);
        if (t.until > Date.now()) for (const nf of t.nfs) pending.add(nf); // still held: `synced` frees them when the hold ends
      }
    } catch { keptTied.blocked = true; keptTied.damaged = held; } // reads remain available, spending needs a clean reload
  }
  const historyDamaged = () => !!keptTied?.damaged;
  // Replace a payment history that cannot be read with an empty one. What it held is lost: a payment made before may still be on its way,
  // so this is only for a person who has checked their earlier payments (the card asks).
  async function resetPaymentHistory() {
    if (keptTied) await (keptTied.opening ??= openTied());
    if (!keptTied?.damaged) throw new Error('pool-v2: the payment history is not damaged');
    keptTied.blocked = false;
    await keepTied(true);
    if (keptTied.blocked) throw journalError();
    keptTied.damaged = false;
  }
  async function keepTied(replace = false) { // replace: over a damaged record, which cannot be compared
    if (!keptTied) return;
    if (keptTied.blocked && !replace) return;
    try {
      await journalWrite(async () => {
        const old = keptTied.previous, current = await scanStore.get(keptTied.name);
        if (!replace && (keptTied.blocked || !sameRecord(old, current))) throw journalError();
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const text = JSON.stringify({ v: 1, tied: tied.map((g) => ({ nfs: [...g.nfs].map(String), until: g.until, paid: g.paid })) });
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keptTied.key, new TextEncoder().encode(text)));
        const b = new Uint8Array(12 + ct.length); b.set(iv); b.set(ct, 12);
        await scanStore.set(keptTied.name, b);
        if (!sameRecord(b, await scanStore.get(keptTied.name))) throw journalError();
        keptTied.previous = b;
      });
    } catch { keptTied.blocked = true; }
  }
  // the notes held now because the chain reverted their relayed spend (the relayer sends no spend of them until the hold ends)
  const heldNow = () => { const s = new Set(); for (const g of tied) if (g.until > Date.now()) for (const nf of g.nfs) s.add(nf); return s; };
  // Whom a spend pays, where a second payment to the same one would reach them twice: a send's address, a withdrawal's recipient, a
  // cross-out's Bitcoin key, an escrow lock's point or hash. A mark only this wallet can compute, or null (a payment to itself, a swap)
  const paidMark = ({ asset, fn, exit, recipient, payee, exitData, show }) => {
    let whom = null;
    if (payee != null) whom = String(payee).toLowerCase() === String(keys.address).toLowerCase() ? null : payee;
    else if (show?.bitcoinKey != null) whom = show.bitcoinKey;
    else if (fn === 'transact' && BigInt(exit) > 0n) whom = recipient;
    else if (fn === 'lock' && exitData != null) { const x = toBytes(exitData); whom = x.length === 416 ? bytesToHex(x.slice(96, 128)) + bytesToHex(x.slice(160, 192)) : null; }
    return whom == null ? null : bytesToHex(prf(keys.cache, 'tacit-pool-v2-tied-paid', new TextEncoder().encode(`${BigInt(asset)}:${String(whom).trim().toLowerCase()}`))).slice(0, 32);
  };
  // a spend's notes, once it is proven and about to leave this wallet. `undo` takes back what this call added, for a spend that surely never
  // left this device, unless a later spend has tied the same notes since
  let ties = 0;
  async function tie(inputs, paid = null) {
    const nfs = new Set(inputs.map((n) => n.nf));
    let g = tied.find((h) => h.nfs.size === nfs.size && [...nfs].every((nf) => h.nfs.has(nf)));
    const made = !g, added = paid != null && !g?.paid.includes(paid);
    if (made) tied.push(g = { nfs, until: 0, paid: [] });
    if (added) g.paid.push(paid);
    g.out ??= new Set(); // the payees this set is on its way to now (this visit's sends, not kept)
    const seq = g.seq = ++ties;
    // Even a repeat using identical notes must check the latest stored version.
    await keepTied();
    if (keptTied?.blocked) throw journalError();
    if (paid != null) g.out.add(paid);
    const undo = async () => {
      if (g.seq !== seq || !(made || added)) return;
      if (made) { const i = tied.indexOf(g); if (i >= 0) tied.splice(i, 1); } else g.paid.splice(g.paid.indexOf(paid), 1);
      await keepTied();
    };
    return { group: g, undo };
  }
  // the notes of a proven spend are held out of the next one: those this spend newly held are returned, to free if it never leaves
  const holdNotes = (inputs) => { const added = inputs.map((n) => n.nf).filter((nf) => !pending.has(nf)); for (const n of inputs) pending.add(n.nf); return added; };
  async function synced() {
    if (kept && !kept.opened) await openKept();
    if (keptTied) await (keptTied.opening ??= openTied());
    let confirmed = false;
    for (let attempt = 0; ; attempt++) {
      let ok;
      try {
        scanner.widen(stored()); // every number handed out is looked for, however far past the last one found
        await scanner.sync(rpc, pool);
        const m = await rootMatches();
        // a kept scan stands only once the pool confirms its root (a node that cannot say, or a chain begun again, gets a fresh scan)
        ok = kept?.unconfirmed ? m === true : m !== false; confirmed = m === true;
        if (kept) kept.unconfirmed = false;
      } catch (e) {
        if (!e?.diverged) throw e;
        ok = false;
      }
      if (ok) break;
      if (attempt) throw new Error('This node\'s logs do not match the pool: nothing was spent. Try again in a minute.');
      scanner = fresh(scanner.gap);
    }
    for (const nf of pending) if (scanner.byNf.get(nf)?.spent) pending.delete(nf);
    // A tip spend can disappear. Free the remaining notes for other payments
    // as before, but retain the recipient constraint until a spend settles.
    for (const g of tied) {
      const observed = [...g.nfs].some(nf => scanner.byNf.get(nf)?.spent);
      if (observed && !g.observed) for (const nf of g.nfs) pending.delete(nf);
      g.observed = observed;
    }
    const live = tied.filter(g => ![...g.nfs].some(nf => scanner.settledSpend(nf)));
    let changed = live.length !== tied.length;
    tied.splice(0, tied.length, ...live);
    // a hold that has ended: its notes are offered again, and the next spend takes one of them
    for (const g of tied) if (g.until && g.until <= Date.now()) { g.until = 0; for (const nf of g.nfs) pending.delete(nf); changed = true; }
    if (changed) await keepTied();
    if (kept && confirmed) await keep();
    everSynced = true;
  }
  // a new number before the pool is read can be one already used (a new browser starts from none), and two deposits with one number show
  // the same inner on chain
  const readFirst = () => { if (!everSynced) throw new Error('The wallet has not read the pool yet, so a new deposit number could repeat one already used. Try again once it has.'); };

  /**
   * `self: { from }` proves for a spend the person sends from their own Ethereum wallet: no relayer, fee 0, `relayer` = their own account.
   * It returns `{ self: true, call: { to, data }, release }` and sends nothing: the caller hands `call` to the wallet and calls `release()`
   * if it fails, or `release({ unsent: true })` if the wallet surely did not send it (the person refused it), which also forgets the spend
   * (the notes stay held until then). Costs the person gas, and the chain sees their account send the spend, which a relayer would
   * otherwise hide. The pool lets anyone submit (`caller` 0), so this needs no contract change.
   * It may take the notes of a spend the chain reverted, which a relayed spend may not for HELD_MS: that hold is the relayer's rule (it
   * will not send them), nothing on chain keeps them, and the person's own account is the way to move them before the hold ends.
   */
  let spending = false;
  async function spend(options) {
    if (spending) throw new Error('Another payment is in progress. Review it before continuing.');
    spending = true;
    try { return await prepareSpend(options); } finally { spending = false; }
  }
  async function prepareSpend({ asset, pay = [], exit = 0n, recipient, to = pool, fn = 'transact', caller, exitData, maxFee = null, self = null, payee = null, show = null }) {
    await synced();
    if (keptTied?.blocked) throw journalError();
    const amount = pay.reduce((a, p) => a + BigInt(p.v), 0n) + BigInt(exit);
    // a relayed spend that reverted on chain stays good (no deadline, its root stays known, anyone may send it) and its notes are held
    // out of relayed spends, so a second payment to the same one through the relayer would not exclude the first
    const paid = paidMark({ asset, fn, exit, recipient, payee, exitData, show });
    const same = paid == null ? [] : tied.filter((g) => g.paid.includes(paid));
    if (same.some(g => g.observed)) {
      throw Object.assign(new Error(
        'Nothing was sent this time. The wallet is still checking an earlier payment to this recipient. ' +
        `This check takes at least ${REORG_DEPTH} blocks from the recorded spend (about ${Math.round(Number(REORG_DEPTH) * 12 / 60)} minutes on Ethereum). ` +
        'Check the earlier payment before trying again.'
      ), { paymentSettling: true });
    }
    // Do not substitute unrelated funds when no input of a prior payment is
    // visible. Keep other recipients usable while the scan catches up.
    if (same.some(g => ![...g.nfs].some(nf => scanner.byNf.has(nf)))) {
      throw Object.assign(new Error('This scan is missing the notes of an earlier payment to this recipient. Check that payment and scan again with an up-to-date node. Nothing was sent this time.'), { missingPaymentInputs: true });
    }
    const reverted = same.find((g) => g.until > Date.now());
    // the earlier ones this spend must take a note of, so that both cannot land: all of them but those on their way (refused, reverted, of
    // unknown fate, or from an earlier visit). A note held is not enough to say one is on its way: another spend may be what holds it. A
    // spend takes two notes, so where no two touch every one, nothing is proven. One on its way is left to land, and the person is told of
    // it (`inFlight`)
    const redo = same.filter((g) => g.unsure || !g.out?.has(paid) || [...g.nfs].some((nf) => !pending.has(nf)));
    const must = redo.map((g) => g.nfs), inFlight = same.some((g) => !redo.includes(g));
    const open = new Set(); // notes of a spend of unknown fate: held out of every spend but one to the same payee
    for (const g of redo) if (g.unsure) for (const nf of g.nfs) open.add(nf);
    const ask = async (shown) => {
      if (confirm && !(await confirm(shown))) throw Object.assign(new Error('Cancelled. Nothing was sent.'), { cancelled: true });
    };
    if (self) {
      if (!checkAddress(self.from)) throw new Error('Sending it yourself needs your Ethereum account');
      const held = heldNow();
      const exclude = held.size || open.size ? new Set([...pending].filter((nf) => !held.has(nf) && !open.has(nf))) : pending;
      const pick = { exclude, first: first(), must };
      inputsFor({ scanner, asset: BigInt(asset), need: amount, ...pick });
      const mode = await proofMode();
      await ask({ self: true, fee: 0n, relayer: self.from, asset: BigInt(asset), amount, fn, recipient: BigInt(exit) > 0n ? String(recipient) : null, payee, ...(inFlight ? { inFlight } : {}), ...(show ?? {}) });
      const { tx, inputs } = await proveSpend({ keys, scanner, chainId, pool, asset, pay, exit, recipient, fee: 0n, relayer: self.from, caller, exitData, ...pick }, mode);
      const { group, undo } = await tie(inputs, paid);
      const added = holdNotes(inputs);
      // a note that was held stays held if this spend is given up: only a relayed spend's hold ending, or the chain showing it spent, frees
      // it. A spend that surely never left is forgotten, so the next one need not use its notes
      const release = ({ unsent = false } = {}) => {
        const h = heldNow();
        for (const nf of unsent ? added : inputs.map((n) => n.nf)) if (!h.has(nf)) pending.delete(nf);
        group.out.delete(paid);
        return unsent ? undo() : undefined;
      };
      return { self: true, fee: 0n, tx, call: { to, data: txCall(fn, tx) }, release };
    }
    // a reverted spend stays good (no deadline, its root stays known, anyone may send it) and its notes are held out of relayed spends, so
    // a second payment to the same one through the relayer would not exclude the first
    if (reverted) {
      throw Object.assign(new Error('An earlier payment to this address did not go through on chain, and whoever has it can still send it: a second one through the relayer could pay twice. Send this one from your own wallet (it uses the same funds, so only one of the two can land), or try again when the hold ends. Nothing was sent.'), { heldUntil: reverted.until });
    }
    // a DualMode spend is priced for the largest packet with this exitData: beside its BLS proof, or alone once fast mode is off (the
    // wallet's own ceiling stays the fast spend's, which is above the alone one's: the same packet and 512 bytes more)
    const exitBytes = exitData == null ? 0 : toBytes(exitData).length;
    const mode = await proofMode();
    let q;
    try { q = await relay.quote({ to, asset, ...(mode ? { mode, exitBytes } : {}) }); } catch (e) {
      if (mode === 'alone' && noAloneRelay(e)) throw ownAccountOnly();
      // a quote sends nothing: a relay that is down or not ready is said so, never as the browser's own "Failed to fetch"
      if (!e?.unsent && !e?.offRoute && (!e?.status || e.status === 503)) {
        throw Object.assign(new Error(`The relayer ${e?.status ? 'is not sending for this pool right now' : 'could not be reached'}. Nothing was sent.`), { ownAccount: true, status: e?.status, cause: e });
      }
      throw e;
    }
    const exclude = open.size ? new Set([...pending].filter((nf) => !open.has(nf))) : pending;
    const pick = { exclude, first: first(), must };
    const { fee: shaped } = shapeOf({ scanner, asset: BigInt(asset), pay, exit, fees: quoteFees(q), ...pick });
    const fee = checkQuote({ ...q, fee: String(shaped) }, { chainId, relayers, maxFee: await ceiling(asset, fn, maxFee, exitBytes) });
    // that the funds cover it is known before the person is asked
    try { inputsFor({ scanner, asset: BigInt(asset), need: amount + fee, ...pick }); } catch (e) {
      // the txBTC exit is one lock's sats exactly, and the fee is paid in txBTC beside it
      if (fn === 'redeemToBitcoin' && scanner.balance(BigInt(asset)) >= amount && scanner.balance(BigInt(asset)) < amount + fee) {
        throw new Error("A relayer's fee is paid in txBTC, and this wallet holds none beyond the lock's own: send this exit from your own account. Nothing was sent.");
      }
      throw e;
    }
    await ask({ fee, relayer: q.relayer, asset: BigInt(asset), amount, fn, recipient: BigInt(exit) > 0n ? String(recipient) : null, payee, ...(inFlight ? { inFlight } : {}), ...(show ?? {}) });
    // should the switch be thrown here, the fast spend's fee goes with the same spend sent alone (fewer bytes, no BLS check); a relayer
    // that finds it short refuses the spend, which frees its notes, and the next try is quoted alone
    const built = await proveSpend({ keys, scanner, chainId, pool, asset, pay, exit, recipient, fee, relayer: q.relayer, caller, exitData, ...pick }, mode);
    const { tx, inputs } = built;
    const { group, undo } = await tie(inputs, paid);
    const added = holdNotes(inputs);
    try {
      const sent = await relay.submit({ to, data: txCall(fn, tx) });
      // the relayer keeps it and sends it on its next round: `settled()` follows it until it is mined, fails or is refused (those free its
      // notes, a refusal meaning prove again with a new quote; a spend the chain reverted keeps them out: the relayer will not send them
      // again). Freed notes stay tied: the spend that was refused is still a valid one, and the next takes one of them
      const settled = async (opts) => {
        let st;
        try { st = await relay.wait(sent.id, opts); } catch (e) { group.unsure = true; throw e; }
        const reverted = st.state === 'failed' && /reverted on chain/.test(st.error || '');
        if (st.state === 'failed' || st.state === 'refused') group.out.delete(paid);
        if ((st.state === 'failed' && !reverted) || st.state === 'refused') for (const n of inputs) pending.delete(n.nf);
        else if (reverted && !group.until) { group.until = Date.now() + HELD_MS; await keepTied(); } // held here as long as the relayer holds them
        // a V2 deposit's run that reverted because V2 already holds the deposit is funded, not failed: the note was not spent
        if (reverted && show?.v2Deposit && (await v2Holds(show.v2Deposit).catch(() => false))) return { ...st, state: 'funded' };
        // a fast spend that did not go through, read against the switch: once it is thrown the pool takes no fast spend again, and the
        // next try carries its packet alone (`fastOff: true` lets the host say so). A read that fails says nothing; the notes stay as above
        if (layout === 'dual' && built.mode === 'fast' && (st.state === 'refused' || st.state === 'failed') && (await fastOff().catch(() => false))) return { ...st, fastOff: true };
        return st;
      };
      return { ...sent, fee, tx, settled };
    } catch (e) {
      // a submission that surely failed frees its notes; one whose fate is unknown keeps them held until a scan shows them, save for a
      // payment to the same payee tried again, which takes one of them (a relayer that has this one refuses that: "already being sent")
      if (e?.offRoute || e?.unsent) { for (const nf of added) pending.delete(nf); await undo(); } // it never left this device
      else if (e?.rejected) { group.out.delete(paid); for (const n of inputs) pending.delete(n.nf); }
      else group.unsure = true;
      throw built.mode === 'alone' && noAloneRelay(e) ? ownAccountOnly() : e;
    }
  }

  // a read of a contract's public state, as the hex of its words
  async function view(to, data) {
    let r;
    try { r = await rpc('eth_call', [{ to, data: '0x' + data }, 'latest']); } catch (e) {
      if (!e?.rpc) throw e; // no answer from a node is not the contract's "no"
      throw new Error('A contract this exit goes through did not answer as it should. Nothing was sent.');
    }
    if (typeof r !== 'string' || !/^0x([0-9a-fA-F]{64})+$/.test(r)) throw new Error('The node did not answer a read of a contract this exit goes through. Nothing was sent.');
    return r.slice(2).toLowerCase();
  }
  const addressOf = (w) => '0x' + w.slice(24, 64);
  // Whether the gate refuses a cross-out now (no attestation yet or none for too long, or `noteAnchor` last saw its relay without the lane's last
  // block), asked without making one: an empty spend that names only the gate reverts LaneStale when it does and ZeroUnits when it does
  // not. It carries no proof and nothing of the person's. Any other answer is left to the gate, which refuses a stale lane when the spend
  // arrives whatever was said here.
  async function laneStale(gate) {
    const none = new Uint8Array();
    const empty = { root: 0n, asset: 0n, nf: [0n, 0n], out: [0n, 0n], recipient: gate, exit: 0n, relayer: ZERO_ADDR, fee: 0n, caller: gate, proof: none, memo0: none, memo1: none, exitData: none };
    try { await rpc('eth_call', [{ to: gate, data: txCall('crossOut', empty) }, 'latest']); } catch (e) {
      if (!e?.rpc) throw e; // no answer from a node is not the gate's "no"
      const why = typeof e.rpc.data === 'string' ? e.rpc.data : e.rpc.data?.data;
      return typeof why === 'string' && why.toLowerCase().startsWith(LANE_STALE);
    }
    return false;
  }
  // An escrow lock's terms (SwapEscrow.Terms, after the kind word), and what of them is shown. The escrow reverts most bad terms; what it
  // cannot tell is whose the refund is: its note (a number of this wallet's, with no memo, or the refund could never be made) and its
  // fallback. A refund sent with too little gas is left owed, and the fallback address may then withdraw it (SwapEscrow's notes), so
  // whoever holds that address can take a refund: the person is shown it.
  async function lockTerms({ router, asset, units, exitData, now }) {
    const b = toBytes(exitData ?? '');
    const at = (i) => BigInt('0x' + bytesToHex(b.subarray(32 * i, 32 * i + 32)));
    if (b.length !== 13 * 32 || at(0) !== 4n) throw new Error("Not an escrow lock: its exit data is the lock's terms");
    const [tAsset, tUnits, adaptorX, , hashlock, deadline, claimInner, claimMemoHash, claimFallback, refundInner, refundMemoHash, refundFallback] = Array.from({ length: 12 }, (_, i) => at(i + 1));
    await synced();
    if (!mine(refundInner)) throw new Error("This lock would refund to a note that is not this wallet's, so a refund would be lost. Nothing was sent.");
    if (refundMemoHash !== NO_MEMO) throw new Error("This lock's refund note could never be made, so a refund would go only to its fallback address. Nothing was sent.");
    const unpayable = (a) => a === 0n || a >= 1n << 160n || a === BigInt(router) || a === BigInt(pool);
    if (tAsset !== BigInt(asset) || tUnits !== BigInt(units) || tUnits === 0n || (adaptorX === 0n) === (hashlock === 0n) || deadline <= BigInt(Math.floor(now / 1000))
      || claimInner >= R || refundInner >= R || claimMemoHash === 0n || unpayable(claimFallback) || unpayable(refundFallback)) {
      throw new Error("The escrow would refuse these terms, or could not pay a side of them (asset, amount, deadline, secret or an address). Nothing was sent.");
    }
    return { refundFallback: hexAddr(refundFallback), deadline: Number(deadline) };
  }
  // A router run's exit data: a swap whose output is shielded, or a deposit into V2. The router shields a swap's output to whatever note
  // the data names, so that note has to be one of this wallet's: a numbered deposit with no memo, or one its memo opens to.
  async function routed({ router, asset, units, exitData, now }) {
    const b = toBytes(exitData ?? ''), swap = decodeSwapShield(b);
    if (swap) {
      await synced();
      const o = swap.memoOut.length === MEMO_LEN ? open(keys, swap.memoOut) : null;
      const ours = swap.memoOut.length ? !!o && innerOf(keys.npk, keys.memoRho(o.s)) === swap.innerOut : mine(swap.innerOut);
      if (!ours) throw new Error("This swap would shield its output to a note that is not this wallet's. Nothing was sent.");
      if (swap.assetOut === BigInt(asset) || swap.deadline < BigInt(Math.floor(now / 1000))) throw new Error("The router would refuse this swap (its output asset or its deadline). Nothing was sent.");
      // a note holds at most 2^64 - 1 units, and the router refuses a larger output (BelowMinOut, a name that says the opposite)
      const unit = BigInt('0x' + (await view(pool, SEL.unitOf + word(swap.assetOut))));
      if (unit === 0n || swap.minOut / unit > MAX_UNITS) throw new Error("This swap's output is more than one note holds (2^64 - 1 units): swap it in smaller parts. Nothing was sent.");
      return { assetOut: swap.assetOut, minOut: swap.minOut };
    }
    const dep = decodeV2Deposit(b);
    if (!dep) throw new Error('This exit data is neither a swap nor a V2 deposit, so what it does cannot be shown. Nothing was sent.');
    if (dep.amount !== BigInt(units) || dep.refund === 0n || dep.refund >= 1n << 160n || dep.refund === BigInt(router) || dep.refund === BigInt(pool)) {
      throw new Error('The router would refuse this deposit, or its refund could not be paid. Nothing was sent.');
    }
    // V2 keeps a pending deposit by its record and refund address: the same five terms made first by someone else already do what this
    // run would, at their cost, and the router would revert (DepositPending)
    const v2Deposit = { v2: addressOf(await view(router, VIEW.v2)), key: bytesToHex(keccak_256(hexToBytes([dep.v2Asset, dep.shareCount, dep.body, dep.amount, dep.refund].map(word).join('')))) };
    if (await v2Holds(v2Deposit)) throw new Error('V2 already holds this deposit (the same asset, shares, amount, body and refund address): your V2 spend takes it in, or a reclaim pays that address. Nothing was sent.');
    return { refund: hexAddr(dep.refund), v2Deposit };
  }
  const v2Holds = async ({ v2, key }) => BigInt('0x' + (await view(v2, VIEW.pending + key)).slice(0, 64)) !== 0n;
  // whether `inner` is one of this wallet's numbered deposits: one a scan finds, or one this browser handed out past them
  const mine = (inner) => { scanner.widen(stored()); return scanner.window.has(inner); };

  // An escrow call from a swap's own gas key (`priv`), or, with none, as the bytes for the person's own account to send.
  const escrowSend = ({ escrow, data, priv = null, rpcs = [rpc], prior = null, beforeSend = null, gasLimit }) => (priv
    ? sendFromKey({ rpcs, priv, to: escrow, data, chainId, prior, beforeSend, ...(gasLimit ? { gasLimit } : {}) })
    : Promise.resolve({ call: { to: escrow, data } }));
  // the lock a call is for, checked: its id is its own terms', and the side the call pays is a numbered deposit of this wallet with no memo
  async function paysMe(lock, side) {
    if (!lock?.terms || lockIdOf(lock.nf0, lock.terms) !== String(lock.lockId).toLowerCase()) throw new Error('These terms are not this lock\'s. Nothing was sent.');
    await synced();
    const inner = side === 'claim' ? lock.terms.claimInner : lock.terms.refundInner;
    const memo = side === 'claim' ? lock.terms.claimMemoHash : lock.terms.refundMemoHash;
    if (!mine(inner) || BigInt(memo) !== NO_MEMO) throw new Error('This lock does not pay a note of this wallet on that side. Nothing was sent.');
  }

  return {
    paymentHistoryDamaged: historyDamaged, resetPaymentHistory,
    shieldHistory,
    address: keys.address,
    short: keys.short,
    get block() { return scanner.block; },
    // Offline only. Replay independently, never replace a live scan or release a pending spend.
    escrowRecovery(checkpoint, history, { wide = false } = {}) {
      return recoverEscrows(keys, { chainId: BigInt(chainId), pool: pool.toLowerCase(), from: BigInt(deployBlock) },
        checkpoint, history, { wide, handed: stored() });
    },
    async sync() { await synced(); return this; },
    /**
     * Starts over from the pool's deploy block: what a recovery from keys alone does. `gap` tries that many deposit numbers past the highest
     * one found (scan.js GAP; WIDE_GAP for "Look further for deposits"); a wider scan stays wide until the next rescan.
     */
    async rescan({ gap } = {}) {
      scanner = fresh(gap); pending.clear();
      // the spends handed on stay tied, and the notes a relayer still holds stay out
      for (const g of tied) if (g.until > Date.now()) for (const nf of g.nfs) pending.add(nf);
      if (kept) kept.opened = true;
      return this.sync();
    },
    balance: (asset) => scanner.unspent(asset).filter((n) => !pending.has(n.nf)).reduce((a, n) => a + n.v, 0n),
    notes: (asset) => scanner.unspent(asset).map(({ asset: a, v, index, how, nf }) => ({ asset: a, v, index, how, pending: pending.has(nf) })),
    /** The deposit number the next shield takes: past every one a scan found and every one this browser handed out. */
    nextDeposit: () => Math.max(scanner.nextDeposit, stored()),
    /** The call that shields `units` of `asset` into a note of this wallet; reserves its deposit number. */
    shieldCall(asset, units, unitWei) {
      noBtcIn(asset);
      readFirst();
      const k = this.nextDeposit();
      hand(k + 1);
      const call = { to: pool, data: shieldCall(asset, units, keys.depositInner(k)), value: BigInt(asset) === ASSET.ETH ? BigInt(units) * BigInt(unitWei) : 0n };
      return { ...call, deposit: k };
    },
    /**
     * Gives back deposit number `k` when its transaction was never sent (the wallet's prompt was refused or failed): only the newest number
     * can be returned, and only if nothing was handed out after it. Numbers burned by prompts that were refused would otherwise widen the
     * gap a keys-only recovery has to cross (scan.js GAP).
     */
    releaseDeposit(k) { if (stored() === k + 1 && scanner.nextDeposit <= k) hand(k); },
    /** The inner for a deposit made by someone else for this wallet (a box intent, the adapter, an escrow side); reserves its number. */
    reserveInner() {
      readFirst();
      const k = this.nextDeposit();
      hand(k + 1);
      return { inner: keys.depositInner(k), deposit: k };
    },
    send: ({ to, asset, units, maxFee, self }) => spend({ asset, pay: [{ to: decodeAddress(to), v: BigInt(units) }], maxFee, self, payee: String(to).trim() }),
    /**
     * Whether the pool takes `asset` at `unitWei` wei a unit: true, or an error that says why not (a pool that does not list the asset, or
     * lists it at another unit, reverts the shield, and the person's wallet may send it all the same). One eth_call that names nothing of
     * the wallet's.
     */
    async checkShield(asset, unitWei) {
      noBtcIn(asset);
      let r;
      try { r = await rpc('eth_call', [{ to: pool, data: '0x' + SEL.unitOf + BigInt(asset).toString(16).padStart(64, '0') }, 'latest']); } catch (e) {
        if (!e?.rpc) throw e; // no answer from a node is not the pool's "no"
        throw new Error('This pool does not list this asset, so a deposit would fail. Nothing was sent.');
      }
      if (typeof r !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(r)) throw new Error('The node did not say what this pool takes. Nothing was sent.');
      if (BigInt(r) !== BigInt(unitWei)) throw new Error('This pool counts this asset in another unit than this page, so a deposit would fail. Nothing was sent.');
      if (BigInt(asset) !== ASSET.ETH) await this.assetUnit(asset); // a token whose decimals changed since it was listed
      return true;
    },
    /**
     * The pool's unit of `asset` (base units in one unit) with its token and decimals, for showing or reading an amount. The pool fixes the
     * unit when it lists a token, so a token whose decimals changed since is refused: its amounts would be off by a power of ten.
     */
    async assetUnit(asset) {
      const token = addressOf(await view(pool, SEL.tokenOf + word(asset)));
      const unit = BigInt('0x' + (await view(pool, SEL.unitOf + word(asset))));
      if (token === ZERO_ADDR) return { token, decimals: 18, unit };
      const decimals = BigInt('0x' + (await view(token, VIEW.decimals)));
      // the pool lists a token at 10^(decimals - min(decimals, 8)), decimals at most 27 (ShieldedPoolV2.register)
      if (decimals > 27n || unit !== 10n ** (decimals > 8n ? decimals - 8n : 0n)) throw new Error("This token's decimals changed since the pool listed it, so its amounts cannot be shown or read correctly. Nothing was sent.");
      return { token, decimals: Number(decimals), unit };
    },
    withdraw: ({ recipient, asset, units, maxFee, self }) => {
      if (!checkAddress(recipient)) throw new Error('Withdraw to an Ethereum address (check it: its capitals do not match its checksum)');
      return spend({ asset, exit: BigInt(units), recipient: String(recipient).trim(), maxFee, self });
    },
    /**
     * Crosses `units` of `asset` out to Bitcoin through the bridge gate `gate`: Bitcoin mints a note of that many units to an x-only key.
     * With no `destKey` that is this wallet's own Bitcoin key at the gate (keys.js bitcoinNotePriv, key `keyIndex`, 0 by default): it comes
     * from the sign-in's root, the chain id and the gate, so a wallet rebuilt from its key signs for the note. Any other `destKey` (32
     * bytes, a point of the curve) is taken only with `destProof`: that key's BIP-340 signature over btc-envelopes.js crossoutKeyMessage
     * for this chain, pool, gate and key (crossoutKeyProof makes it). The note is homed to the 32 bytes named exactly, as the P2TR
     * output key, with no Taproot tweak, and only signatures of that exact key move it afterwards; nothing on either chain tells a key
     * somebody signs for from one nobody does. So a BIP-86 wallet's internal key, a key from an address of another kind, or a mistyped
     * one that is still a point is refused here, before any read, quote or proof, unless its holder signs for it as it is. A BIP-86
     * address's own key (the 32 bytes in a bc1p address) passes when its tweaked secret signs. The escrow has no way back and the gate
     * cannot tell a destination the mint can open from one it cannot, so the destination is worked out here (btc-envelopes.js
     * crossoutDest) for the gate's bridge id of the asset. That id is computed from the chain, the gate and the asset's `token` (the zero address for ETH,
     * the default). The gate takes every asset the pool lists, with no listing step and no cap, and makes the id from the pool's own
     * token for the asset: so the token named here has to be the pool's token for the asset, and the gate's id for it the id worked
     * out here, or nothing is sent. The confirmation shows the key (`bitcoinKey`) and whether it is this wallet's own (`ownBitcoinKey`).
     */
    async crossOut({ gate, asset = ASSET.ETH, token = null, units, destKey = null, destProof = null, keyIndex = 0, maxFee, self }) {
      if (!checkAddress(gate)) throw new Error('The bridge gate is not an Ethereum address');
      const tok = token ?? (BigInt(asset) === ASSET.ETH ? ZERO_ADDR : null);
      if (!/^0x[0-9a-fA-F]{40}$/.test(String(tok))) throw new Error("Name this asset's token: the gate's id for the asset is made from it");
      const E = await import('./btc-envelopes.js');
      const id = bytesToHex(E.gateBridgeId(chainId, gate, tok));
      const own = E.xonlyOf(keys.bitcoinNotePriv({ chainId, gate }, keyIndex));
      if (destKey == null && destProof != null) throw new Error("A signature was given with no Bitcoin key: name the key it is by, or give neither to cross out to this wallet's own key. Nothing was sent.");
      const key = destKey == null ? own : E.bytes(destKey, 32, 'destination key');
      const ownKey = bytesToHex(key) === bytesToHex(own);
      const dest = E.crossoutDest({ bridgeId: id, units, destKey: key }); // refuses a key that is no point of the curve, and units that are not 64-bit
      if (!ownKey) {
        // asked before any read, quote or proof: nothing after this can tell a key somebody signs for from one nobody does
        const held = E.crossoutKeyHeld({ chainId, pool, gate, destKey: key, proof: destProof });
        if (!held.ok) {
          throw new Error(held.why === 'none' ? "A cross-out to a Bitcoin key that is not this wallet's own needs that key's signature (destProof: BIP-340, by the key itself, over the message for this chain, pool, gate and key). What is minted to a key can only be moved by signatures of exactly that key, and nothing brings back a cross-out to a key nobody signs for. Give no key to cross out to this wallet's own. Nothing was sent."
            : held.why === 'bip86' ? `That signature is by the BIP-86 address key of the key named (${bytesToHex(held.outputKey)}), not by the key named. The note would be minted to the key named as it is, with no tweak, and the wallet that signed does not sign for that one. Name the address's key and sign for it. Nothing was sent.`
            : held.why === 'malformed' ? "The Bitcoin key's signature is 64 bytes (BIP-340). Nothing was sent."
            : "That signature is not this Bitcoin key's for this chain, pool and gate, so nothing shows its holder can move what would be minted to it. Nothing was sent.");
        }
      }
      // an asset the pool does not list has no token (the read reverts, as the gate's cross-out would)
      const listed = await view(pool, SEL.tokenOf + word(asset));
      if (listed.length !== 64 || addressOf(listed) !== String(tok).toLowerCase()) throw new Error('This pool lists this asset for another token than the one named, so the cross-out could never be minted. Nothing was sent.');
      if ((await view(gate, VIEW.bridgeIdFor + word(tok))) !== id) throw new Error('This gate gives this asset another id than this chain, gate and token give, so the cross-out could never be minted. Nothing was sent.');
      // once the gate's last reflected Bitcoin block has left the relay's chain no batch attests again, so this cross-out would stay in escrow
      // for good; the gate takes it all the same (it refuses only a lane that has not attested yet, one stale past MAX_LANE_STALE, or one `noteAnchor` recorded as off)
      const relayAt = addressOf(await view(gate, VIEW.headerRelay));
      if (BigInt('0x' + (await view(relayAt, VIEW.canonicalSince + (await view(gate, VIEW.lastReflectionBlockHash))))) === 0n) {
        throw new Error("The bridge's last reflected Bitcoin block is no longer on its header relay's chain, so no batch can follow it and a cross-out would stay in escrow for good. Nothing was sent.");
      }
      // asked before anything is proven; the gate takes a cross-out again after its next batch, or after one `noteAnchor` call that finds
      // the block back on the relay's chain
      if (await laneStale(gate)) {
        throw new Error('The bridge gate is taking no cross-outs for now: its Bitcoin lane has had no attestation for about two days, or the gate is waiting for one noteAnchor call, which anyone can make. Nothing was sent. Try again later.');
      }
      return spend({ asset, exit: BigInt(units), recipient: gate, to: gate, fn: 'crossOut', caller: gate, exitData: exitDataOf.crossOut('0x' + bytesToHex(dest)), maxFee, self,
        show: { bitcoinKey: bytesToHex(key), ownBitcoinKey: ownKey } });
    },
    /**
     * The txBTC exit through `adapter` (TaxisV2Adapter): spends a note for exactly the sats of the escrowed lock `nftId` and burns the lock
     * at `gate`, which records a key for it, once and for good. The key is made here: the hash of the lock's statement and a secret of
     * this wallet's (exits.js taxisRedeemExit, keys.js redeemSecret), which opens the lock afterwards and which a wallet rebuilt from its
     * key has again. The lock's sats and seed and its statement are read from the chain, and the statement has to be one for this chain,
     * this gate and this lock. The exit names no Bitcoin key and no fee: whoever holds the secret opens the lock afterwards. A gate that
     * takes a signed Bitcoin key (kind 1) is not served. `expiry` is the unix time after which the call reverts. Returns the spend with
     * `redeemKey` and `statement`.
     * Before anything is proven it reads what the adapter and the gate would refuse: the adapter's asset is the one the pool's settings
     * name for txBTC (`txbtc`, or `asset` here), the lock is of the adapter's class, escrowed in its vault and not yet redeemed.
     * Past the settings' stop time nothing is redeemed, and an exit's `expiry` may not pass it.
     * Four of the reads name the lock (its record and statement, whether the vault holds it, whether it is redeemed), and the redemption
     * names it on chain: a host's reader holds them to the private route, as the card's does (card.js namesOwn), and when the route
     * cannot carry them this fails and nothing is sent.
     */
    async redeemToBitcoin({ adapter, gate, nftId, expiry, asset = null, payTo = null, exitFee = null, maxFee, self, now = Date.now() }) {
      if (!checkAddress(adapter) || !checkAddress(gate)) throw new Error('The txBTC adapter and its gate are Ethereum addresses');
      const btcAsset = asset ?? btc?.asset;
      if (btcAsset == null) throw new Error("This pool's settings name no txBTC asset, so this exit is not built. Nothing was sent.");
      if (btcStopped(now)) throw new Error(`txBTC here stopped on ${stopDay()}, ahead of a Bitcoin change its gate cannot read: a lock redeemed now could not be opened. Move what you hold to the txBTC that replaces it. Nothing was sent.`);
      if (btc?.stopAt != null && !(Number(expiry) <= btc.stopAt)) throw new Error(`This exit would stay open past ${stopDay()}, when txBTC here stops: give an expiry before then. Nothing was sent.`);
      // no gate of this exit takes them, and one given here would be shown to nobody and bound by nothing
      if (payTo != null || exitFee != null) throw new Error('This exit takes no key to pay and no fee: the lock is opened afterwards with the secret of this wallet. Nothing was sent.');
      const X = await import('./exits.js');
      const named = String(gate).trim().toLowerCase();
      if (addressOf(await view(adapter, VIEW.gate)) !== named) throw new Error('This adapter redeems through another gate than the one named. Nothing was sent.');
      if (BigInt('0x' + (await view(adapter, VIEW.commits))) !== 1n) throw new Error('This gate takes a signed Bitcoin key, an exit this wallet does not build. Nothing was sent.');
      if (BigInt('0x' + (await view(adapter, VIEW.asset))) !== BigInt(btcAsset)) throw new Error("This adapter redeems another asset than this pool's txBTC. Nothing was sent.");
      const rec = await view(addressOf(await view(adapter, VIEW.lockNft)), VIEW.record + word(nftId));
      if (rec.length !== 8 * 64) throw new Error("The node did not give this lock's record. Nothing was sent.");
      const sats = BigInt('0x' + rec.slice(2 * 64, 3 * 64)), seed = rec.slice(4 * 64, 5 * 64);
      if (sats === 0n || BigInt('0x' + seed) === 0n) throw new Error('There is no such lock. Nothing was sent.');
      if (BigInt('0x' + rec.slice(7 * 64)) !== BigInt('0x' + (await view(adapter, VIEW.classId)))) throw new Error("This lock is of another class than this adapter's, so it cannot be redeemed here. Nothing was sent.");
      // the vault takes only a mature lock, so one it holds can be redeemed now
      if (BigInt('0x' + (await view(addressOf(await view(adapter, VIEW.vault)), VIEW.escrowed + word(nftId)))) !== 1n) throw new Error('This lock is not in the vault, so this adapter cannot redeem it. Nothing was sent.');
      if (BigInt('0x' + (await view(gate, VIEW.redeemKeyOf + seed))) !== 0n) throw new Error('This lock is already redeemed. Nothing was sent.');
      const sv = await view(gate, VIEW.gateValues + seed); // abi bytes: the offset, the length, the bytes
      const len = sv.length >= 128 && BigInt('0x' + sv.slice(0, 64)) === 32n ? BigInt('0x' + sv.slice(64, 128)) : -1n;
      const statement = len > 0n && len <= 1024n && sv.length >= 128 + 2 * Number(len) ? hexToBytes(sv.slice(128, 128 + 2 * Number(len))) : null;
      const st = statement && X.readTaxisStatementV2(statement);
      if (!st || st.chainId !== BigInt(chainId) || st.gate !== named || st.seed !== '0x' + seed) {
        throw new Error("This gate's statement for the lock is not one for this chain, gate and lock, so a key made for it would open nothing. Nothing was sent.");
      }
      const { K, exitData } = X.taxisRedeemExit({ statement, secret: keys.redeemSecret(statement), nftId, expiry, nowSecs: Math.floor(now / 1000) });
      const sent = await spend({ asset: BigInt(btcAsset), exit: sats, recipient: adapter, to: adapter, fn: 'redeemToBitcoin', caller: adapter, exitData, maxFee, self,
        show: { lock: BigInt(nftId), redeemKey: bytesToHex(K) } });
      return { ...sent, redeemKey: K, statement };
    },
    /** The per-swap secrets (escrow.js swapSecrets): t, the Bitcoin keys and the gas key, each from the sign-in's root. */
    swapSecrets: () => secrets,
    /** Whether `inner` is one of this wallet's numbered deposits (after a sync). */
    async ownsInner(inner) { await synced(); return mine(BigInt(inner)); },
    /** A note of `units` of `asset` into SwapEscrow: `exitData` from exits.js (`escrowLockExit`, `ethFirstLockExit`), refunding this wallet. */
    escrowLock({ escrow, asset, units, exitData, maxFee, self }) { return this.exitTo({ router: escrow, fn: 'lock', asset, units, exitData, maxFee, self }); },
    /**
     * The locks of `escrow` that pay this wallet on the claim side or the refund side, each { lockId, nf0, terms, block, side, state }.
     * Read from the escrow's own events and the wallet's deposit numbers, so a wallet rebuilt from its key finds them all again. A lock
     * whose refund note is not this wallet's never appears as a refund, and one that pays neither side does not appear.
     */
    async escrowLocks({ escrow, fromBlock = deployBlock }) {
      await synced();
      const out = [];
      for (const l of await readLocks(rpc, escrow, fromBlock)) {
        const side = mine(l.terms.claimInner) ? 'claim' : mine(l.terms.refundInner) ? 'refund' : null;
        if (side) out.push({ ...l, side, state: await escrowState(rpc, escrow, l.lockId) });
      }
      return out;
    },
    /**
     * Claims `lock` with `t`, which the transaction publishes. It is signed here with `priv` (a swap's gas key) and broadcast to `rpcs`;
     * it is never given to a relayer or a provider to send, since whoever holds t before the chain does can take the Bitcoin leg. With no
     * `priv` it returns `call` for the person's own account, which then shows on chain as the claimer. The caller checks the deadline
     * (exits.js claimAllowed) and that the lock is final (escrow.js finalLockReasons) before the first send.
     */
    async escrowClaim({ escrow, lock, t, priv = null, rpcs, prior, beforeSend, gasLimit }) {
      await paysMe(lock, 'claim');
      const T = secp.ProjectivePoint.BASE.multiply(BigInt(t)).toAffine();
      if (T.x !== lock.terms.adaptorX || Number(T.y & 1n) !== lock.terms.adaptorOdd) throw new Error('This secret does not open this lock. Nothing was sent.');
      const s = await escrowState(rpc, escrow, lock.lockId);
      if (s !== STATE.Locked) throw new Error('This lock is not open. Nothing was sent.');
      return escrowSend({ escrow, data: claimCall(lock.nf0, lock.terms, t), priv, rpcs, prior, beforeSend, gasLimit });
    },
    /** Refunds `lock` to this wallet's note, after its deadline (the contract refuses before). Publishes nothing secret. */
    async escrowRefund({ escrow, lock, priv = null, rpcs, prior, gasLimit }) {
      await paysMe(lock, 'refund');
      if ((await escrowState(rpc, escrow, lock.lockId)) !== STATE.Locked) throw new Error('This lock is not open. Nothing was sent.');
      return escrowSend({ escrow, data: refundCall(lock.nf0, lock.terms), priv, rpcs, prior, gasLimit });
    },
    /** Shields funds the escrow still owes this wallet (a claim or refund whose shield failed): `settle` with the empty memo. */
    async escrowSettle({ escrow, lock, priv = null, rpcs, prior, gasLimit }) {
      const s = await escrowState(rpc, escrow, lock.lockId);
      if (s !== STATE.ClaimOwed && s !== STATE.RefundOwed) throw new Error('Nothing is owed on this lock.');
      await paysMe(lock, s === STATE.ClaimOwed ? 'claim' : 'refund');
      return escrowSend({ escrow, data: settleCall(lock.nf0, lock.terms), priv, rpcs, prior, gasLimit });
    },
    /**
     * A spend whose payout goes to a router or the escrow (named as recipient and caller) with that kind's exitData. A cross-out and a
     * txBTC exit are not taken here: `crossOut` and `redeemToBitcoin` build what those bind. An escrow lock (`fn: 'lock'`) has to refund
     * to one of this wallet's numbered deposits (`reserveInner`): the escrow shields a refund to whatever inner the terms name.
     */
    async exitTo({ router, fn, asset, units, exitData, maxFee, self, now = Date.now() }) {
      if (fn === 'crossOut') throw new Error('A cross-out goes through crossOut(), which works its Bitcoin destination out: no contract can check one');
      if (fn === 'redeemToBitcoin') throw new Error("A txBTC exit goes through redeemToBitcoin(), which makes the lock's redeem key: no contract can check one");
      let show = null;
      if (fn === 'lock') show = await lockTerms({ router, asset, units, exitData, now });
      else if (fn === 'run') show = await routed({ router, asset, units, exitData, now });
      return spend({ asset, exit: BigInt(units), recipient: router, to: router, fn, caller: router, exitData, maxFee, self, show });
    },
  };
}
