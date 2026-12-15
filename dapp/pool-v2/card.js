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
import { SEL } from './abi.js';
import { WIDE_GAP } from './scan.js';
import { deploymentConfig, POOL_V2_DEPLOYMENTS, POOL_V2_CHAIN } from './deployments.js';
import { pinnedLoader } from './artifacts.js';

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
/**
 * The config the card runs on. A page or a browser setting (`globalThis.__tacitPoolV2`, localStorage `tacit-pool-v2-config`) may replace it
 * only where Tacit has no pinned deployment: for a chain with a pinned, non-dev entry, the override is ignored, because it could name
 * another pool (a shield would then send ETH to it), other relayers and unpinned proving files. Dev previews and local test setups
 * (anvil) keep the override.
 */
export function poolV2Config(deployments = POOL_V2_DEPLOYMENTS) {
  let override = null;
  if (globalThis.__tacitPoolV2?.pool) override = globalThis.__tacitPoolV2;
  else { try { const c = JSON.parse(globalThis.localStorage?.getItem('tacit-pool-v2-config') || 'null'); if (c?.pool) override = c; } catch {} }
  if (override) {
    const pinned = deploymentConfig(Number(override.chainId ?? POOL_V2_CHAIN), deployments);
    return pinned && pinned.verifier !== 'dev' ? pinned : override;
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
/** A chain read that would name the person's own note or transaction (the pool's `spent(nf)`, a receipt): held, never sent in the open. */
export function namesOwn(body) {
  try {
    const j = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body));
    return (Array.isArray(j) ? j : [j]).some((c) => /^eth_getTransaction(Receipt|ByHash)$/.test(c?.method)
      || (c?.method === 'eth_call' && String(c.params?.[0]?.data ?? c.params?.[0]?.input ?? '').toLowerCase().startsWith('0x' + SEL.spent)));
  } catch { return false; }
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `.pv2{border:1px solid var(--line,#ddd);border-radius:12px;padding:16px;display:grid;gap:12px;max-width:560px}
.pv2 h2{margin:0;font-size:1.1rem}.pv2 .pv2-bal{font-size:1.4rem;font-variant-numeric:tabular-nums}
.pv2 form{display:grid;gap:6px}.pv2 label{font-size:.85rem}.pv2 input,.pv2 textarea{font:inherit;padding:6px 8px;width:100%;box-sizing:border-box}
.pv2 textarea{height:3.2em;font-family:ui-monospace,monospace;font-size:.75rem;resize:none}.pv2 .pv2-row{display:flex;gap:8px}
.pv2 .pv2-st{min-height:1.3em;font-size:.85rem}.pv2 .pv2-st.err{color:#b3261e}`;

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
    // a sign-in that can give the v2 root asks for it here (host.resign: the page's v2Resign): one signature of the v2 message, or a passkey touch
    const can = typeof host.resign === 'function' && !!host.canResign?.();
    card.innerHTML = can
      ? '<h2 id="pv2-h">Private pool v2</h2><p>Pool v2 needs your v2 key. An Ethereum wallet signs one message for it, which is not the sign-in message; a passkey asks for one more touch. The key stays in this tab and is not saved.</p><button type="button" data-pv2="unlock">Unlock pool v2</button><div class="pv2-st" data-pv2="unlock-st" aria-live="polite"></div>'
      : '<h2 id="pv2-h">Private pool v2</h2><p>This sign-in gives no v2 key. Sign in with a synced passkey or an Ethereum wallet to use pool v2.</p>';
    if (can) {
      const btn = card.querySelector('[data-pv2="unlock"]'), st = card.querySelector('[data-pv2="unlock-st"]');
      btn.addEventListener('click', async () => {
        btn.disabled = true; st.className = 'pv2-st'; st.textContent = '';
        try { await host.resign({ onStep: (t) => { st.textContent = t; } }); } catch (e) {
          btn.disabled = false; st.className = 'pv2-st err'; st.textContent = e?.code === 4001 ? 'Cancelled.' : String(e?.message || e);
          return;
        }
        if (card.isConnected) mountPoolV2Card(el, host); // a passkey's new sign-in has mounted the card again already
      });
    }
    return { refresh: async () => {}, wallet: () => null };
  }

  let routed = null;
  const fetchRpc = host.fetchRpc ?? (async (u, i) => (routed ||= await import('../private-route.js').then((m) => m.rpcFetch(config.keeper ?? null, { sensitive: namesOwn })))(u, i));
  const rpc = makeRpc(config.rpc, fetchRpc);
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
  const store = { get: (k) => globalThis.localStorage?.getItem(k), set: (k, v) => globalThis.localStorage?.setItem(k, v) };
  // the scan kept between visits (sealed by the wallet: wallet.js), in this browser's IndexedDB
  const scanStore = host.scanStore ?? (globalThis.indexedDB ? idbStore('tacit-pool-v2', 'scan') : null);
  // before anything is proven: the relayer's fee and address, for the person to accept (the wallet has checked them against its own ceiling)
  const confirmFee = ({ fee, relayer, amount }) => new Promise((resolve) => {
    const s = $('status');
    s.classList.remove('err');
    const share = amount > 0n ? ` (${(Number((fee * 10_000n) / amount) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}% of ${esc(formatUnits(amount))} ETH)` : '';
    s.innerHTML = `Relayer fee ${esc(formatUnits(fee))} ETH${share}, paid to relayer <code>${esc(relayer)}</code>. <span class="pv2-row"><button type="button" data-pv2="fee-ok">Prove and send</button><button type="button" data-pv2="fee-no">Cancel</button></span>`;
    const done = (ok) => () => { if (ok) status('Proving on this device…'); resolve(ok); };
    s.querySelector('[data-pv2="fee-ok"]').addEventListener('click', done(true), { once: true });
    s.querySelector('[data-pv2="fee-no"]').addEventListener('click', done(false), { once: true });
    s.querySelector('[data-pv2="fee-ok"]').focus();
  });
  const w = createPoolV2Wallet({ root, chainId: BigInt(config.chainId), pool: config.pool, deployBlock: BigInt(config.deployBlock ?? 0), rpc,
    relay: makeRelay({ api: config.api, chainId: Number(config.chainId) }), prove, store, scanStore, relayers: config.relayers ?? null, confirm: host.confirmFee ?? confirmFee,
    ...(config.logStep ? { logStep: BigInt(config.logStep) } : {}) });

  card.innerHTML = `<h2 id="pv2-h">Private pool v2</h2>${config.verifier === 'dev' ? `<p>A ${esc(chainName(config.chainId))} preview: its proofs use a test key, so hold nothing of value here.</p>` : ''}
<div><div class="pv2-bal" data-pv2="balance" aria-live="polite">…</div><div>${Number(config.chainId) === 1 ? '' : `${esc(chainName(config.chainId))} `}ETH available in pool v2</div></div>
<div class="pv2-st" data-pv2="holds" role="status" hidden></div>
<div><label for="pv2-addr">Your pool v2 address</label><textarea id="pv2-addr" readonly data-pv2="address">${esc(w.address)}</textarea>
<div class="pv2-row"><button type="button" data-pv2="copy">Copy address</button><button type="button" data-pv2="refresh">Refresh</button><button type="button" data-pv2="further" title="A new device finds deposits up to 20 numbers past the last one it found. This looks ${WIDE_GAP} past.">Look further for deposits</button></div></div>
<form data-pv2="shield"><label for="pv2-sa">Shield ETH from your Ethereum wallet</label><div class="pv2-row"><input id="pv2-sa" name="amount" inputmode="decimal" placeholder="0.01" autocomplete="off"><button>Shield</button></div></form>
<form data-pv2="send"><label for="pv2-to">Send privately to a pool v2 address</label><textarea id="pv2-to" name="to" placeholder="tacitp2:…"></textarea><div class="pv2-row"><input name="amount" inputmode="decimal" placeholder="0.01" autocomplete="off" aria-label="Amount to send in ETH"><button>Send</button></div><label class="pv2-self"><input type="checkbox" name="self"> Send it from my own Ethereum wallet (no relayer; you pay the gas, and your account shows as the sender)</label></form>
<form data-pv2="withdraw"><label for="pv2-wd">Withdraw to an Ethereum address</label><input id="pv2-wd" name="to" placeholder="0x…" autocomplete="off"><div class="pv2-row"><input name="amount" inputmode="decimal" placeholder="0.01" autocomplete="off" aria-label="Amount to withdraw in ETH"><button>Withdraw</button></div><label class="pv2-self"><input type="checkbox" name="self"> Send it from my own Ethereum wallet (no relayer; you pay the gas, and your account shows as the sender)</label></form>
<div class="pv2-st" data-pv2="status" role="status"></div>`;
  const $ = (k) => card.querySelector(`[data-pv2="${k}"]`);
  let busy = false;
  const status = (text, err = false) => { const s = $('status'); s.textContent = text; s.classList.toggle('err', err); };
  let loaded = false;
  const paint = () => {
    if (!loaded) return;
    $('balance').textContent = formatUnits(w.balance(ETH));
    const holds = w.holds(ETH), panel = $('holds');
    panel.replaceChildren();
    panel.hidden = holds.length === 0;
    for (const h of holds) {
      const line = document.createElement('div');
      const amount = formatUnits(h.units) + ' ETH';
      const label = h.kind + ' #' + h.number;
      line.textContent = `${amount} is held for ${label}. ` + (h.landed
        ? 'Landed. Waiting for the pool scan.'
        : h.reverted ? 'This payment reverted. The relayer will not send these notes again for a week.'
        : h.direct && !h.release ? 'Waiting for your wallet transaction. Refresh to check its receipt.'
        : h.missing ? 'The relayer cannot find this payment. It may still land.'
        : h.release ? 'No acknowledgement received. It may still land.' : 'Waiting for settlement.');
      if (h.release) {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = busy;
        button.textContent = 'Release hold';
        button.setAttribute('aria-label', 'Release hold for ' + label);
        button.addEventListener('click', run('Checking pool v2…', async () => {
          if (!globalThis.confirm(`Release the ${amount} hold for ${label}? This cannot cancel the payment. It may still land. Check with the recipient before paying again.`)) return 'Hold kept.';
          return await h.release() ? 'Hold released in this session. The payment may still land.' : 'The hold has already cleared.';
        }, false));
        line.append(' ', button);
      }
      panel.append(line);
    }
    if (holds.length) panel.append('Holds last only in this session. Reloading clears them without cancelling payments.');
  };
  const refresh = async () => {
    await w.sync();
    loaded = true;
    const message = await w.checkPending();
    paint();
    return message;
  };
  const run = (label, f, syncAfter = true) => async (ev) => {
    ev?.preventDefault?.();
    if (busy) return;
    busy = true;
    card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      status(label);
      const done = await f(ev?.target);
      if (syncAfter) await w.sync();
      loaded = true;
      status(done);
    } catch (e) { status(e?.message || String(e), true); } finally {
      paint();
      busy = false; card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  };

  async function waitOwnReceipt(read) {
    for (let i = 0; i < 600; i++) {
      const r = await read();
      if (r) { if (r.status !== '0x1') throw new Error('The transaction failed'); return r; }
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    throw new Error('The transaction has not landed yet');
  }

  $('copy').addEventListener('click', () => { navigator.clipboard?.writeText(w.address).then(() => status('Address copied'), () => status('Select the address and copy it', true)); });
  $('refresh').addEventListener('click', run('Reading pool v2…', refresh, false));
  $('further').addEventListener('click', run('Reading pool v2 from its first block…', async () => {
    // Compare deposit identities, including held notes. A release or a change output is not a discovery.
    const known = new Set(w.notes(ETH).map(n => n.index));
    await w.rescan({ gap: WIDE_GAP });
    const more = w.notes(ETH).filter(n => n.how === 'deposit' && !known.has(n.index)).reduce((sum, n) => sum + n.v, 0n);
    return more > 0n ? `Found ${formatUnits(more)} ETH more` : 'Nothing more found';
  }, false));
  $('shield').addEventListener('submit', run('Waiting for your Ethereum wallet…', async (f) => {
    const units = parseUnits(f.amount.value);
    const eth = host.getProvider?.();
    if (!eth) throw new Error('Connect an Ethereum wallet first');
    const [from] = await eth.request({ method: 'eth_requestAccounts' });
    await onPoolChain(eth, config.chainId);
    const c = w.shieldCall(ETH, units, ETH_UNIT);
    // the chain id again in the transaction: a wallet that checks it refuses to send if the chain changed after the check above
    const chainId = '0x' + BigInt(config.chainId).toString(16);
    let hash;
    try { hash = await eth.request({ method: 'eth_sendTransaction', params: [{ from, to: c.to, data: c.data, value: '0x' + c.value.toString(16), chainId }] }); } catch (e) {
      w.releaseDeposit(c.deposit); // refused or failed before it was sent: the deposit number goes back
      throw e;
    }
    status('Shielding…');
    await waitOwnReceipt(() => eth.request({ method: 'eth_getTransactionReceipt', params: [hash] }));
    f.reset();
    return `Shielded ${formatUnits(units)} ETH`;
  }));
  // the relayer keeps a spend and sends it on its next round: follow it until it is mined
  async function landed(r, f) {
    f.reset();
    paint();
    status('Proven. The relayer is sending it…');
    const st = await r.settled();
    if (st.state === 'landed') return st.txHash;
    if (st.state === 'refused') throw new Error(`The relayer did not send it (${st.error || 'refused'}). Nothing was spent; try again.`);
    if (st.state === 'failed' && (st.reverted || /reverted on chain/.test(st.error || ''))) throw new Error('It did not go through on chain. Nothing was spent, but this relayer will not send those notes again for a week.');
    if (st.state === 'failed') throw new Error(`It did not go through (${st.error || 'failed'}). Nothing was spent; try again.`);
    throw new Error('The relayer has it but it has not landed yet. Refresh in a minute.');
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
      if (e?.code === 4001 || e?.code === 'ACTION_REJECTED') r.release();
      else r.unknown(); // A lost acknowledgement does not establish refusal.
      throw e;
    }
    if (!hash) { r.unknown(); throw new Error('No transaction hash received. The payment may still land.'); }
    const read = r.submitted(hash, () => eth.request({ method: 'eth_getTransactionReceipt', params: [hash] }));
    paint();
    status('Sent from your wallet…');
    try { await waitOwnReceipt(read); } catch (e) { throw new Error(e.message + '. Refresh to check the payment.'); }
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
  return { refresh, wallet: () => w };
}
