// The pool v2 card (preview, behind a flag): the wallet's address and ETH balance in pool v2, and shield, send and withdraw.
//
// Off unless `?poolv2=1` is in the URL or localStorage "tacit-pool-v2" is "1". The pool it talks to comes from `globalThis.__tacitPoolV2`,
// localStorage "tacit-pool-v2-config" ({ chainId, pool, deployBlock, rpc, keeper, api, wasm, wasmSha256?, zkey, zkeySha256?, logStep? }), or
// else deployments.js's entry for its chain; with none the card says pool v2 is not deployed. Keys come from the sign-in's v2 root (`getRoot`),
// never from the earlier Tacit key.
// Chain reads go through `fetchRpc` (the host passes its private-route reader); spends go to the relayer through `__tacitRelayFetch` only
// (relay.js); a shield is the person's own public transaction, sent by their Ethereum wallet (`getProvider`, EIP-1193).
import { createPoolV2Wallet } from './wallet.js';
import { makeRpc } from './scan.js';
import { makeRelay } from './relay.js';
import { makeProver } from './spend.js';
import { ASSET, ETH_UNIT } from './model.js';
import { SEL, VIEW, decodeLog } from './abi.js';
import { WIDE_GAP } from './scan.js';
import { deploymentConfig, memoRhoOf, POOL_V2_DEPLOYMENTS, POOL_V2_CHAIN } from './deployments.js';
import { pinnedLoader } from './artifacts.js';
import { lazyGarnish } from './garnish-loader.js';

/** The alpha's limits on mainnet. This page holds to them; the pool contract has no cap, and nothing here limits a send or a withdrawal. */
export const ALPHA_CAPS = Object.freeze({ shieldWei: 250_000_000_000_000_000n, poolWei: 5_000_000_000_000_000_000n });

/** Why a shield of `wei` is not offered while the pool holds `poolWei`, or null when it is. */
export function shieldCapReason(wei, poolWei, caps = ALPHA_CAPS) {
  if (wei > caps.shieldWei) return 'Alpha limit: shield at most 0.25 ETH at a time. Nothing was sent.';
  if (poolWei + wei > caps.poolWei) return 'Alpha limit: new shields pause while the pool holds 5 ETH. Your balance, sends and withdrawals work as before. Nothing was sent.';
  return null;
}

/** A key-value store in IndexedDB (one object store), for bytes. */
export function idbStore(dbName, storeName) {
  const open = () => new Promise((ok, no) => {
    const r = indexedDB.open(dbName, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(storeName);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const run = async (mode, f) => {
    const db = await open();
    try {
      return await new Promise((ok, no) => {
        const tx = db.transaction(storeName, mode), req = f(tx.objectStore(storeName));
        tx.oncomplete = () => ok(req.result);
        tx.onerror = tx.onabort = () => no(tx.error);
      });
    } finally { db.close(); }
  };
  return { get: (k) => run('readonly', (s) => s.get(k)).then((v) => (v instanceof Uint8Array ? v : v ? new Uint8Array(v) : null)), set: (k, v) => run('readwrite', (s) => s.put(v, k)) };
}

export const FLAG = 'tacit-pool-v2';
const ETH = ASSET.ETH;
const DECIMALS = 8; // one unit is 1e10 wei: 8 decimals of ETH

export function poolV2Enabled() {
  try {
    if (new URL(globalThis.location?.href).searchParams.get('poolv2') === '1') return true;
    return globalThis.localStorage?.getItem(FLAG) === '1';
  } catch { return false; }
}
/** Chains that hold nothing of value: the test networks and a local node's defaults. */
const TEST_CHAINS = new Set([11155111, 17000, 560048, 31337, 1337]);
const onThisMachine = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(String(url ?? ''));
/**
 * The config the card runs on. A page or a browser setting (`globalThis.__tacitPoolV2`, localStorage `tacit-pool-v2-config`) may replace it
 * only where Tacit has no pinned deployment: for a chain with a pinned, non-dev entry, the override is ignored, because it could name
 * another pool (a shield would then send ETH to it), other relayers and unpinned proving files. Dev previews and local test setups
 * (anvil) keep the override.
 *
 * A config kept in localStorage outlives whatever wrote it, so it stands only for a test network or a node on this machine: one that
 * names any other chain is ignored. An override that stands comes back marked `custom`, and the card says which pool it is.
 */
export function poolV2Config(deployments = POOL_V2_DEPLOYMENTS) {
  let override = null, kept = false;
  if (globalThis.__tacitPoolV2?.pool) override = globalThis.__tacitPoolV2;
  else { try { const c = JSON.parse(globalThis.localStorage?.getItem('tacit-pool-v2-config') || 'null'); if (c?.pool) { override = c; kept = true; } } catch {} }
  if (override) {
    const chain = Number(override.chainId ?? POOL_V2_CHAIN);
    const pinned = deploymentConfig(chain, deployments);
    if (pinned && pinned.verifier !== 'dev') return pinned;
    if (!kept || TEST_CHAINS.has(chain) || onThisMachine(override.rpc)) return { ...override, custom: true };
  }
  return deploymentConfig(POOL_V2_CHAIN, deployments);
}

export const formatUnits = (u) => {
  const s = BigInt(u).toString().padStart(DECIMALS + 1, '0');
  const whole = s.slice(0, -DECIMALS), frac = s.slice(-DECIMALS).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
};
export function parseUnits(text) {
  const m = /^\s*(\d+)(?:\.(\d{0,8}))?\s*$/.exec(String(text ?? ''));
  if (!m) throw new Error('Enter an amount in ETH, at most 8 decimals');
  const u = BigInt(m[1]) * 10n ** BigInt(DECIMALS) + BigInt((m[2] || '').padEnd(DECIMALS, '0') || '0');
  if (u <= 0n) throw new Error('Enter an amount above zero');
  return u;
}
const CHAIN_NAMES = { 1: 'Ethereum', 11155111: 'Sepolia' };
export const chainName = (id) => CHAIN_NAMES[Number(id)] ?? `chain ${id}`;
/** Puts the wallet on pool v2's chain before it sends: asks it to switch when it is on another, and refuses when it stays there. The pool's
 *  address on another chain is an empty address (CREATE3 gives the same address on every chain, landed or not), so ETH sent there would be
 *  taken and never shielded. */
export async function onPoolChain(eth, chainId) {
  const want = BigInt(chainId);
  const on = async () => BigInt(await eth.request({ method: 'eth_chainId' }));
  if ((await on()) === want) return;
  try { await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + want.toString(16) }] }); } catch {}
  if ((await on()) !== want) throw new Error(`Switch your wallet to ${chainName(want)}: pool v2 is on ${chainName(want)}`);
}
/** A chain read that would name the person's own note or transaction (the pool's `spent(nf)`, a receipt), the txBTC lock they are about
 * to redeem (the lock's `record(id)`, the vault's `escrowed(id)`, and the gate's `gateValues(seed)` and `redeemKeyOf(seed)`, which
 * wallet.js redeemToBitcoin reads: the redemption names that lock on chain, so a node that answered them would know whose it is), or that
 * a cross-out is about to follow (crossOut's reads of the gate's last reflected block and of the relay that holds it, and its empty
 * `crossOut` call that asks whether the gate takes one), or the V2 deposit of theirs (V2's `pending(key)`): held, never sent in the open. */
const OWN_CALLS = [SEL.spent, SEL.crossOut, VIEW.record, VIEW.escrowed, VIEW.gateValues, VIEW.redeemKeyOf, VIEW.pending, VIEW.headerRelay, VIEW.lastReflectionBlockHash, VIEW.canonicalSince].map((x) => '0x' + x);
export function namesOwn(body) {
  try {
    const j = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body));
    return (Array.isArray(j) ? j : [j]).some((c) => {
      if (/^eth_getTransaction(Receipt|ByHash)$/.test(c?.method)) return true;
      if (c?.method !== 'eth_call') return false;
      const data = String(c.params?.[0]?.data ?? c.params?.[0]?.input ?? '').toLowerCase();
      return OWN_CALLS.some((sel) => data.startsWith(sel));
    });
  } catch { return false; }
}
/**
 * What the card says of a relayed spend that did not land, or null when it did. `st` is what wallet.js `settled()` gives: the relayer's
 * state, and `fastOff: true` when the pool changed the proof it takes (DualMode's switch) while a fast spend was on its way. Such a
 * spend can never land, and the next one is made the new way.
 */
export function notLanded(st) {
  if (st.state === 'landed') return null;
  const reverted = st.state === 'failed' && /reverted on chain/.test(st.error || '');
  if (st.fastOff && reverted) return 'It did not go through: this pool changed how it checks spends while yours was on its way. Nothing was spent. This relayer will not send those funds again for a week. To pay now, tick “Send it from my own Ethereum wallet” and send again.';
  if (st.fastOff) return 'It was not sent: this pool changed how it checks spends while yours was on its way. Nothing was spent. Send it again.';
  if (st.state === 'refused') return `The relayer did not send it (${st.error || 'refused'}). Nothing was spent; try again.`;
  if (reverted) return 'It did not go through on chain, so nothing was spent. Anyone who has it can still send it, and this relayer will not send those notes again for a week. To pay now, tick “Send it from my own Ethereum wallet”: that uses the same funds, so only one of the two can land.';
  if (st.state === 'failed') return `It did not go through (${st.error || 'failed'}). Nothing was spent; try again.`;
  return 'The relayer has it but it has not landed yet. Refresh in a minute.';
}
/** Added to an error that says to send from the person's own account (wallet.js `ownAccount`): the box under Send and Withdraw that does it. */
export const OWN_HINT = ' Tick “Send it from my own Ethereum wallet” and send again.';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `.pv2{border:1px solid var(--line,#ddd);border-radius:12px;padding:16px;display:grid;grid-template-columns:minmax(0,1fr);gap:12px;max-width:560px;margin:24px auto;overflow-wrap:anywhere}
.pv2 h2{margin:0;font-size:1.1rem}.pv2 .pv2-bal{font-size:1.4rem;font-variant-numeric:tabular-nums}
.pv2 form{display:grid;gap:6px}.pv2 label{font-size:.85rem}.pv2 input,.pv2 textarea{font:inherit;padding:6px 8px;width:100%;box-sizing:border-box}
.pv2 input[type=checkbox]{width:auto;margin:0 6px 0 0;padding:0}.pv2 .pv2-self{display:flex;align-items:baseline}
.pv2 textarea{height:3.2em;font-family:ui-monospace,monospace;font-size:.75rem;resize:none}.pv2 .pv2-row{display:flex;flex-wrap:wrap;gap:8px}
.pv2 .pv2-row input{flex:1 1 0;min-width:6em}.pv2 .pv2-row button{flex:none;max-width:100%;overflow-wrap:normal}
.pv2 .pv2-st{min-height:1.3em;font-size:.85rem}.pv2 .pv2-st.err{color:#b3261e}`;

/** `fetchRpc` with an end: a read that fails or says nothing for `waitMs` is asked once more, then said in words. Without this a node that
 *  never answers leaves the card at "Reading pool v2…" with every button off. A refusal the route words itself passes through as it is. */
export function boundedFetch(fetchRpc, waitMs = 30_000) {
  return async (url, init) => {
    for (let n = 0; ; n++) {
      let timer;
      try {
        const r = await Promise.race([fetchRpc(url, init), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('no answer'), { name: 'TimeoutError' })), waitMs); })]);
        if (r.status === 429 || r.status >= 500) throw Object.assign(new Error(`answered ${r.status}`), { name: 'TimeoutError' });
        const j = await r.json(); // the body too is inside the wait's retry: a gateway's error page is not JSON
        return { status: r.status, json: async () => j };
      } catch (e) {
        if (!(e instanceof TypeError || e instanceof SyntaxError || e?.name === 'TimeoutError' || e?.name === 'AbortError')) throw e;
        if (n) throw new Error('Ethereum could not be read just now. Check your connection, then press Refresh.', { cause: e });
      } finally { clearTimeout(timer); }
    }
  };
}

/**
 * Mounts the card in `el`. host: { getRoot() -> Uint8Array(32) | null, getProvider() -> EIP-1193 | null, resign?({ onStep }) and canResign?()
 * (the page's v2Resign: a sign-in that can give the v2 root asks for it), config?, fetchRpc?, snarkjs? }.
 * Returns { refresh, wallet() }.
 */
export function mountPoolV2Card(el, host = {}) {
  const config = host.config ?? poolV2Config();
  if (!document.querySelector('style[data-pv2]')) { const s = document.createElement('style'); s.dataset.pv2 = ''; s.textContent = CSS; document.head.append(s); }
  el.innerHTML = '';
  const card = document.createElement('section');
  card.className = 'pv2';
  card.setAttribute('aria-labelledby', 'pv2-h');
  el.append(card);
  if (!config) { card.innerHTML = '<h2 id="pv2-h">Private pool v2</h2><p>Pool v2 is not deployed on this network yet.</p>'; return { refresh: async () => {}, wallet: () => null }; }
  const root = host.getRoot?.();
  if (!root) {
    // a sign-in that can give the v2 root asks for it here (host.resign: the page's v2Resign): one signature of the v2 message (two the first time on a device), or a passkey touch
    const can = typeof host.resign === 'function' && !!host.canResign?.();
    if (host.signedIn && !host.signedIn()) {
      card.innerHTML = '<h2 id="pv2-h">Private pool v2</h2><p>Sign in to use pool v2, with a synced passkey or an Ethereum wallet.</p><button type="button" data-pv2="signin">Sign in</button>';
      card.querySelector('[data-pv2="signin"]').addEventListener('click', () => host.signIn?.());
      return { refresh: async () => {}, wallet: () => null };
    }
    card.innerHTML = can
      ? '<h2 id="pv2-h">Private pool v2</h2><p>Pool v2 needs your v2 key. An Ethereum wallet signs one message for it, which is not the sign-in message, and signs it twice the first time on this device; a passkey asks for one more touch. The key stays in this tab and is not saved.</p><button type="button" data-pv2="unlock">Unlock pool v2</button><div class="pv2-st" data-pv2="unlock-st" aria-live="polite"></div>'
      : '<h2 id="pv2-h">Private pool v2</h2><p>This sign-in gives no v2 key. Sign in with a synced passkey or an Ethereum wallet to use pool v2.</p>';
    if (can) {
      const btn = card.querySelector('[data-pv2="unlock"]'), st = card.querySelector('[data-pv2="unlock-st"]');
      btn.addEventListener('click', async () => {
        btn.disabled = true; st.className = 'pv2-st'; st.textContent = '';
        try { await host.resign({ onStep: (t) => { st.textContent = t; } }); } catch (e) {
          btn.disabled = false; st.className = 'pv2-st err'; st.textContent = e?.code === 4001 ? 'Cancelled.' : String(e?.message || e);
          return;
        }
        if (!card.isConnected) return; // a passkey's new sign-in has mounted the card again already
        if (host.getRoot?.()) { mountPoolV2Card(el, host); return; }
        // signed, and still no key: a passkey that is not backed up gives none (losing the device would lose the funds)
        btn.disabled = false; st.className = 'pv2-st err';
        st.textContent = 'That gave no v2 key. A passkey gives one only when it is synced (backed up) and supports it: use one that is, or sign in with an Ethereum wallet.';
      });
    }
    return { refresh: async () => {}, wallet: () => null };
  }

  let routed = null;
  const fetchRpc = host.fetchRpc ?? (async (u, i) => (routed ||= await import('../private-route.js').then((m) => m.rpcFetch(config.keeper ?? null, { sensitive: namesOwn })))(u, i));
  const rpc = makeRpc(config.rpc, boundedFetch(fetchRpc));
  const snark = host.snarkjs ? Promise.resolve(host.snarkjs) : import('../vendor/tacit-mixer.min.js').then((m) => m.snarkjs);
  // the circuit and proving key: with a sha256 in the config (wasmSha256, zkeySha256: what dapp/pool-v2/deployments.js pins) the bytes come
  // from this device's cache or the first gateway that sends them whole (artifacts.js), checked before any proof is made with them, and are
  // asked for now, so a first spend does not wait for them; without one, snarkjs reads the URL itself (the local test setups)
  const pinned = (url, sha) => (sha ? pinnedLoader(url, sha) : url);
  const wasm = pinned(config.wasm, config.wasmSha256), zkey = pinned(config.zkey, config.zkeySha256);
  for (const f of [wasm, zkey]) if (typeof f === 'function') setTimeout(() => f().catch(() => {}), 1500); // again at the spend, on a failure
  const prove = async (input) => makeProver({
    snarkjs: await snark, wasm: typeof wasm === 'function' ? await wasm() : wasm, zkey: typeof zkey === 'function' ? await zkey() : zkey, singleThread: !!config.singleThread,
  })(input);
  // a browser may refuse its storage (a private window, a full quota, a blocked site): a read then finds nothing and a write keeps nothing,
  // and the wallet counts its deposits in memory beside it (wallet.js)
  const ls = (f) => { try { return f(globalThis.localStorage); } catch { return undefined; } };
  const store = { get: (k) => ls((s) => s?.getItem(k)), set: (k, v) => ls((s) => s?.setItem(k, v)), remove: (k) => ls((s) => s?.removeItem(k)) };
  // the scan kept between visits (sealed by the wallet: wallet.js), in this browser's IndexedDB
  // Open lazily. Missing IndexedDB must not silently select a memory-only payment journal.
  const scanStore = host.scanStore ?? idbStore('tacit-pool-v2', 'scan');
  // before anything is proven: where it goes, and the relayer's fee and address, for the person to accept (the wallet has checked the fee
  // against its own ceiling). The destination is the one the wallet is about to prove for, not what a form field holds by then
  const confirmFee = ({ self, fee, relayer, asset, amount, recipient, payee, bitcoinKey, inFlight, refundFallback, assetOut, minOut, refund }) => new Promise((resolve) => {
    const s = $('status');
    s.classList.remove('err');
    // ETH's own unit; another asset's amounts are its pool units, named as such
    const inEth = asset == null || BigInt(asset) === ETH;
    const amt = (x) => esc(inEth ? `${formatUnits(x)} ETH` : `${x} units of asset ${asset}`);
    const share = amount > 0n ? ` (${(Number((fee * 10_000n) / amount) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}% of ${amt(amount)})` : '';
    const brief = (a) => (a.length > 40 ? `${a.slice(0, 20)}…${a.slice(-12)}` : a);
    const where = (recipient ? ` It pays out to <code>${esc(recipient)}</code>.` : payee ? ` It goes to <code title="${esc(payee)}">${esc(brief(payee))}</code>.` : '')
      + (bitcoinKey ? ` On Bitcoin it goes to the key <code>${esc(bitcoinKey)}</code>.` : '')
      + (refundFallback ? ` <code>${esc(refundFallback)}</code> can take a refund as a public balance, so it should be an address of yours.` : '')
      + (assetOut != null ? ` It swaps for at least ${esc(String(minOut))} base units of pool asset <code>${esc(String(assetOut))}</code>, shielded to this wallet.` : '')
      + (refund ? ` If V2 refunds the deposit, <code>${esc(refund)}</code> gets it.` : '');
    const cost = self ? `${amt(amount)}, sent from your Ethereum account <code>${esc(relayer)}</code>: you pay the gas and no relayer fee.`
      : `Relayer fee ${amt(fee)}${share}, paid to relayer <code>${esc(relayer)}</code>.`;
    const again = inFlight ? ' <strong>An earlier payment to this address is still on its way: this is a second one.</strong>' : '';
    s.innerHTML = `${cost}${where}${again} <span class="pv2-row"><button type="button" data-pv2="fee-ok">Prove and send</button><button type="button" data-pv2="fee-no">Cancel</button></span>`;
    const done = (ok) => () => { if (ok) status('Proving on this device…'); resolve(ok); };
    s.querySelector('[data-pv2="fee-ok"]').addEventListener('click', done(true), { once: true });
    s.querySelector('[data-pv2="fee-no"]').addEventListener('click', done(false), { once: true });
    s.querySelector('[data-pv2="fee-ok"]').focus();
  });
  const relay = makeRelay({ api: config.api, chainId: Number(config.chainId) });
  const w = createPoolV2Wallet({ root, chainId: BigInt(config.chainId), pool: config.pool, deployBlock: BigInt(config.deployBlock ?? 0), rpc,
    relay, prove, store, scanStore, relayers: config.relayers ?? null, confirm: host.confirmFee ?? confirmFee,
    // a DualMode pool's fast spends carry a garnish packet beside the BLS proof: the host page may bring its own prover, else the one
    // the dapp serves (garnish-loader.js), loaded at the first fast spend
    layout: config.layout ?? 'dual', garnish: host.garnish ?? ((config.layout ?? 'dual') === 'dual' ? lazyGarnish() : null),
    memoRho: memoRhoOf(config), // the pool's own rule, whatever config named the pool (deployments.js)
    txbtc: config.txbtcAsset != null ? { asset: BigInt(config.txbtcAsset), stopAt: config.txbtcStopAt ?? null } : null,
    onProgress: (p) => {
      if (p?.stage === 'setup') status('Proving on this device… (preparing the garnish prover, once per visit)');
      else if (p?.stage === 'prove') status('Proving on this device… (garnish proof)');
      else if (p?.stage === 'grind') status(`Proving on this device… (proof of work: ${Math.round(p.tries / 1e6)}M of ~${Math.round(p.expected / 1e6)}M tries expected)`);
    },
    ...(config.logStep ? { logStep: BigInt(config.logStep) } : {}) });

  // a config that is not Tacit's own entry says so, with the pool a deposit would go to
  const custom = config.custom ? `<p data-pv2="custom">These pool settings were set on this page or in this browser, not by Tacit: pool <code>${esc(config.pool)}</code> on ${esc(chainName(config.chainId))}. A deposit goes to that contract.</p>` : '';
  const alpha = Number(config.chainId) === 1 && !config.custom;
  const limits = alpha ? '<p data-pv2="alpha">Alpha: new code holding real ETH. This page shields up to 0.25 ETH at a time, and pauses new shields while the pool holds 5 ETH.</p>' : '';
  card.innerHTML = `<h2 id="pv2-h">Private pool v2${alpha ? ' · alpha' : ''}</h2>${limits}${config.verifier === 'dev' ? `<p>A ${esc(chainName(config.chainId))} preview: its proofs use a test key, so hold nothing of value here.</p>` : ''}${custom}
<p data-pv2="norelay" hidden>No relayer is sending for this pool right now. To send or withdraw, tick “Send it from my own Ethereum wallet”.</p>
<div><div class="pv2-bal" data-pv2="balance" aria-live="polite">…</div><div>${Number(config.chainId) === 1 ? '' : `${esc(chainName(config.chainId))} `}ETH in pool v2</div></div>
<div><label for="pv2-addr">Your pool v2 address</label><textarea id="pv2-addr" readonly data-pv2="address">${esc(w.address)}</textarea>
<div class="pv2-row"><button type="button" data-pv2="copy">Copy address</button><button type="button" data-pv2="refresh">Refresh</button><button type="button" data-pv2="further" title="A new device finds deposits up to 20 numbers past the last one it found. This looks ${WIDE_GAP} past.">Look further for deposits</button></div></div>
<div data-pv2="previous" hidden><p data-pv2="detail"></p><button type="button" data-pv2="check">Check receipt</button> <button type="button" data-pv2="ack">I checked my wallet</button>
<div data-pv2="decision" hidden><p>Clear only this shield warning? This cannot cancel a transaction. If it is pending, another deposit could land too.</p>
<button type="button" data-pv2="keep">Keep warning</button> <button type="button" data-pv2="clear">Clear warning only</button></div></div>
<form data-pv2="shield"><label for="pv2-sa">Shield ETH from your Ethereum wallet</label><div class="pv2-row"><input id="pv2-sa" name="amount" inputmode="decimal" placeholder="0.01" autocomplete="off"><button>Shield</button></div></form>
<form data-pv2="send"><label for="pv2-to">Send privately to a pool v2 address</label><textarea id="pv2-to" name="to" placeholder="tacitp2:…"></textarea><div class="pv2-row"><input name="amount" inputmode="decimal" placeholder="0.01" autocomplete="off" aria-label="Amount to send in ETH"><button>Send</button></div><label class="pv2-self"><input type="checkbox" name="self"> Send it from my own Ethereum wallet (no relayer; you pay the gas, and your account shows as the sender)</label></form>
<form data-pv2="withdraw"><label for="pv2-wd">Withdraw to an Ethereum address</label><input id="pv2-wd" name="to" placeholder="0x…" autocomplete="off"><div class="pv2-row"><input name="amount" inputmode="decimal" placeholder="0.01" autocomplete="off" aria-label="Amount to withdraw in ETH"><button>Withdraw</button></div><label class="pv2-self"><input type="checkbox" name="self"> Send it from my own Ethereum wallet (no relayer; you pay the gas, and your account shows as the sender)</label></form>
<div class="pv2-st" data-pv2="status" role="status"></div>
<div data-pv2="damaged" hidden><p>This browser's record of your payments cannot be read. Before starting a new one, check that earlier payments arrived: a payment still on its way is no longer tracked here, so sending it again could pay twice.</p><button type="button" data-pv2="restart">Start a new payment record</button></div>`;
  const $ = (k) => card.querySelector(`[data-pv2="${k}"]`);
  let busy = false;
  const status = (text, err = false) => { const s = $('status'); s.textContent = text; s.classList.toggle('err', err); };
  const paint = () => { $('balance').textContent = formatUnits(w.balance(ETH)); };
  const refresh = async () => { await readShield(); await w.sync(); paint(); };
  const run = (label, f) => async (ev) => {
    ev?.preventDefault?.();
    if (busy) return;
    busy = true;
    card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      status(label);
      const done = await f(ev?.target);
      try { await refresh(); } catch (e) {
        if (!done) throw e;
        status(done + ' Balance refresh failed. Refresh before making another payment.', true);
        return;
      }
      status(done);
    } catch (e) { status((e?.message || String(e)) + (e?.ownAccount ? OWN_HINT : ''), true); if (e?.journalBlocked && w.paymentHistoryDamaged()) $('damaged').hidden = false; } finally {
      busy = false; card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  };

  async function waitOwnReceipt(eth, hash) {
    for (let i = 0; i < 600; i++) {
      const r = await eth.request({ method: 'eth_getTransactionReceipt', params: [hash] });
      if (r) { if (r.status !== '0x1') throw new Error('The transaction failed'); return r; }
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    throw new Error('The transaction has not landed yet');
  }

  $('copy').addEventListener('click', () => { navigator.clipboard?.writeText(w.address).then(() => status('Address copied'), () => status('Select the address and copy it', true)); });
  $('refresh').addEventListener('click', run('Reading pool v2…', async () => ''));
  $('further').addEventListener('click', run('Reading pool v2 from its first block…', async () => {
    const had = w.balance(ETH);
    await w.rescan({ gap: WIDE_GAP });
    const more = w.balance(ETH) - had;
    return more > 0n ? `Found ${formatUnits(more)} ETH more` : 'Nothing more found';
  }));
  const history = w.shieldHistory;
  let volatileRecord = null, decision = null;
  function cancelDecision() {
    decision = null;
    $('decision').hidden = true;
  }
  const showShield = (r) => {
    if (decision !== store.get(history.name)) cancelDecision();
    $('previous').hidden = !r;
    $('ack').textContent = r?.corrupt ? 'Review unreadable warning' : 'I checked my wallet';
    if (r?.corrupt) {
      $('check').hidden = true;
      $('detail').textContent = 'Shield history is unreadable. Check your Ethereum wallet for pending deposits before clearing this warning. The deposit counter will be kept.';
      return;
    }
    $('check').hidden = !r?.hash;
    $('detail').textContent = r ? `Previous shield of ${formatUnits(BigInt(r.units))} ETH. ${r.hash ? 'Transaction ' + r.hash : 'No transaction hash returned.'} Check your Ethereum wallet before shielding again. A second deposit could also land.` : '';
  };
  const uncertain = 'Shield outcome unknown. Check your Ethereum wallet before trying again.';
  async function readShield() {
    let prior;
    try { prior = await history.read(); }
    catch {
      prior = { corrupt: true };
    }
    if (prior && volatileRecord && volatileRecord.deposit === prior.deposit && volatileRecord.from === prior.from && !prior.hash) prior = volatileRecord;
    else volatileRecord = null;
    showShield(prior);
    return prior;
  }
  // Serialize read / reserve / handoff across cards and tabs for this wallet and pool.
  const exclusive = (action, allowReset = false) => async (f) => {
    if (!globalThis.navigator?.locks) throw new Error('Shielding requires a browser with Web Locks to protect pending deposits.');
    return navigator.locks.request(history.name, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error('Another tab is checking or submitting a shield. Check that tab first.');
      const prior = await readShield();
      if (prior?.corrupt && !allowReset) throw new Error('Shield history is unreadable. Check your Ethereum wallet.');
      return action(f, prior);
    });
  };
  async function finishShield(eth, record, form, poll = false) {
    const { hash, from, units } = record;
    const wrongChain = new Error('Switch your Ethereum wallet to ' + chainName(config.chainId) + ' to check this shield. Its outcome is unknown.');
    const checkChain = async () => {
      if (BigInt(await eth.request({ method: 'eth_chainId' })) !== BigInt(config.chainId)) throw wrongChain;
    };
    let receipt;
    try {
      for (let i = 0; i < (poll ? 600 : 1); i++) {
        await checkChain();
        receipt = await eth.request({ method: 'eth_getTransactionReceipt', params: [hash] });
        if (receipt != null) { await checkChain(); break; }
        if (poll) await new Promise((ok) => setTimeout(ok, 1000));
      }
    } catch (e) { throw e === wrongChain ? e : new Error(uncertain); }
    if (receipt == null) return 'Shield pending or not yet visible. Check the receipt again before shielding.';
    if (receipt.transactionHash?.toLowerCase() !== hash || !['0x0', '0x1'].includes(receipt.status) ||
        !/^0x[0-9a-f]{64}$/i.test(receipt.blockHash ?? '')) throw new Error(uncertain);
    const ok = receipt.status === '0x1';
    const direct = receipt.from?.toLowerCase() === from && receipt.to?.toLowerCase() === config.pool.toLowerCase();
    // A successful outer bundle alone says nothing about the account's individual call.
    if (!direct) {
      const matched = ok && Array.isArray(receipt.logs) && receipt.logs.some((log) => {
        try {
          // Five head words, then the empty memo length. The dynamic offset is 160.
          return !log.removed && log.topics.length === 3 && log.topics.every((t) => /^0x[0-9a-f]{64}$/i.test(t)) &&
            /^0x0{24}/i.test(log.topics[2]) && /^0x[0-9a-f]{256}0{62}a00{64}$/i.test(log.data) &&
            log.address.toLowerCase() === config.pool.toLowerCase() &&
            log.transactionHash.toLowerCase() === hash && log.blockHash.toLowerCase() === receipt.blockHash.toLowerCase() &&
            history.matchesDeposit(record, decodeLog(log));
        } catch { return false; }
      });
      if (!matched) throw new Error(uncertain);
    }
    const result = (ok ? `Shielded ${formatUnits(BigInt(units))} ETH.` : 'Shield reverted.') + ' Transaction ' + hash;
    if (ok) form.reset();
    try { await history.write(null); showShield(null); }
    catch { return result + ' Could not clear local history.'; }
    return result;
  }
  $('check').addEventListener('click', run('Checking receipt…', exclusive(async (_, prior) => {
    if (!prior?.hash) return prior ? uncertain : 'No pending shield.';
    const eth = host.getProvider?.();
    const accounts = await eth?.request({ method: 'eth_accounts' });
    if (!accounts?.some((a) => a.toLowerCase() === prior.from)) throw new Error('Reconnect the original Ethereum account to check this shield.');
    return finishShield(eth, prior, $('shield'));
  })));
  $('restart').addEventListener('click', run('Starting a new payment record…', async () => {
    if (!globalThis.confirm?.('Have you checked that your earlier payments arrived?')) return '';
    await w.resetPaymentHistory();
    $('damaged').hidden = true;
    return 'A new payment record was started.';
  }));
  $('keep').addEventListener('click', cancelDecision);
  $('ack').addEventListener('click', run('Checking shield history…', exclusive(async (_, prior) => {
    if (!prior) return 'No pending shield.';
    const raw = store.get(history.name);
    if (typeof raw !== 'string') throw new Error('Shield history unavailable. Check your browser storage.');
    decision = raw;
    $('decision').hidden = false;
    return 'Check your Ethereum wallet before clearing this warning.';
  }, true)));
  $('clear').addEventListener('click', run('Checking shield history…', exclusive(async (_, prior) => {
    if (!prior || decision === null || decision !== store.get(history.name)) throw new Error('Review the current warning first.');
    cancelDecision();
    await history.write(null);
    showShield(null);
    return 'Warning cleared. No transaction sent.';
  }, true)));
  $('shield').addEventListener('submit', run('Waiting for your Ethereum wallet…', exclusive(async (f, prior) => {
    if (prior) throw new Error(uncertain);
    const units = parseUnits(f.amount.value);
    const eth = host.getProvider?.();
    if (!eth) throw new Error('Connect an Ethereum wallet first');
    const [from] = await eth.request({ method: 'eth_requestAccounts' });
    if (!/^0x[0-9a-f]{40}$/i.test(from)) throw new Error('Connect an Ethereum account first');
    await onPoolChain(eth, config.chainId);
    if (alpha) {
      const why = shieldCapReason(units * ETH_UNIT, BigInt(await eth.request({ method: 'eth_getBalance', params: [config.pool, 'latest'] })));
      if (why) throw new Error(why);
    }
    // Require a current scan even if this tab synced earlier. Never retry from a stale deposit window.
    await w.sync();
    await w.checkShield(ETH, ETH_UNIT);
    const c = w.shieldCall(ETH, units, ETH_UNIT);
    const record = { deposit: c.deposit, from: from.toLowerCase(), units: String(units), hash: null };
    try { await history.write(record); } catch (e) { w.releaseDeposit(c.deposit); throw e; }
    showShield(record);
    const chainId = '0x' + BigInt(config.chainId).toString(16);
    let hash;
    try { hash = await eth.request({ method: 'eth_sendTransaction', params: [{ from, to: c.to, data: c.data, value: '0x' + c.value.toString(16), chainId }] }); }
    catch (e) {
      if (e?.code !== 4001) throw new Error(uncertain);
      await history.write(null);
      showShield(null);
      w.releaseDeposit(c.deposit);
      return 'Shield cancelled. Nothing sent.';
    }
    if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash) || BigInt(hash) === 0n) throw new Error(uncertain);
    record.hash = hash.toLowerCase();
    showShield(record);
    try { await history.write(record); } catch {
      volatileRecord = record;
      throw new Error(uncertain + ' Save the transaction hash before leaving.');
    }
    status('Shield pending. Waiting for your Ethereum wallet…');
    return finishShield(eth, record, f, true);
  })));
  // the relayer keeps a spend and sends it on its next round: follow it until it is mined
  async function landed(r, f) {
    f.reset();
    status('Proven. The relayer is sending it…');
    const st = await r.settled();
    const why = notLanded(st);
    if (why) throw new Error(why);
    return st.txHash;
  }
  // a spend proven for the person's own wallet: it sends the transaction, the page follows the receipt (no relayer, so no relayer fee)
  async function ownSpend(f, make) {
    const eth = host.getProvider?.();
    if (!eth) throw new Error('Connect an Ethereum wallet first');
    const [from] = await eth.request({ method: 'eth_requestAccounts' });
    await onPoolChain(eth, config.chainId);
    status('Proving on this device…');
    const r = await make({ from });
    const chainId = '0x' + BigInt(config.chainId).toString(16);
    let hash;
    try { hash = await eth.request({ method: 'eth_sendTransaction', params: [{ from, to: r.call.to, data: r.call.data, chainId }] }); } catch (e) {
      r.release({ unsent: e?.code === 4001 }); // the person refused it: nothing left, so it is forgotten. Any other error may have sent it
      throw e;
    }
    status('Sent from your wallet…');
    try { await waitOwnReceipt(eth, hash); } catch (e) { r.release(); throw new Error(`${e.message}. Refresh to see whether it landed.`); } // if it did land, the scan shows the notes spent
    f.reset();
    return hash;
  }
  $('send').addEventListener('submit', run('Asking the relayer for its fee…', async (f) => {
    const to = f.to.value.trim(), units = parseUnits(f.amount.value);
    if (f.self?.checked) return `Sent from your own wallet. Transaction ${await ownSpend(f, (self) => w.send({ to, asset: ETH, units, self }))}`;
    const r = await w.send({ to, asset: ETH, units });
    return `Sent. Relayer fee ${formatUnits(r.fee)} ETH. Transaction ${await landed(r, f)}`;
  }));
  $('withdraw').addEventListener('submit', run('Asking the relayer for its fee…', async (f) => {
    const recipient = f.to.value.trim(), units = parseUnits(f.amount.value);
    if (f.self?.checked) return `Withdrawn from your own wallet. Transaction ${await ownSpend(f, (self) => w.withdraw({ recipient, asset: ETH, units, self }))}`;
    const r = await w.withdraw({ recipient, asset: ETH, units });
    return `Withdrawn. Relayer fee ${formatUnits(r.fee)} ETH. Transaction ${await landed(r, f)}`;
  }));
  run('Reading pool v2…', async () => '')();
  // said before anything is filled in, only when the relay itself answers that it is not ready: a route that does not answer says nothing
  Promise.resolve().then(() => relay.info()).then((i) => { if (i?.ready === false) $('norelay').hidden = false; }).catch(() => {});
  return { refresh, wallet: () => w };
}
