/* TacitBlocks v2's small browser-side surface.  The wallet binding is deliberately
 * supplied by the page at runtime: v2 proofs and roots must never be made from the
 * earlier Tacit key.  This module owns the feature flag, node reads, validation and
 * the phone-first landing/account presentation around that binding. */

export const V2_ASSETS = Object.freeze([
  { id: 1, key: 'eth', symbol: 'ETH', name: 'Ether', decimals: 18, least: '0.00001' },
  { id: 2, key: 'tac', symbol: 'TAC', name: 'TAC', decimals: 18, least: '0.002' },
  { id: 3, key: 'dai', symbol: 'DAI', name: 'Dai', decimals: 18, least: '0.02' },
  { id: 4, key: 'wsteth', symbol: 'wstETH', name: 'wstETH', decimals: 18, least: '0.00001' },
]);

export const V2_CONTRACTS = Object.freeze({
  chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83',
  zap: '0x0000000000002b78a4b9cdfc4578cd47576b6d16',
  boxes: '0x000000000000405778dce503380cfc52cd3b4116',
  ziren: '0x000000000001a487b4bf52ac31f5f678f6375644',
  sp1: '0x0000000000014948b52365a4bf3456aa6cd4a5a1',
  praxis: '0x0000000000018f42cc24fb231a34e79ab7a88ff4',
  turns: '0x000000000001d9435df37952cec1fa0745303698',
  hasher: '0x000000000001ff6d6228b14c7120565e801fbc0e',
  shrink: '0x00000000000142412d89f92d9bb215f96cf8741d',
  registry: '0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538',
  announcer: '0x55649E01B5Df198D18D95b5cc5051630cfD45564',
});

export const V2_REGISTRY_SCHEME = '0xd595edc167df8217bed6d40e5b5e537217f0289fe7bfb442659d61d6e0658c72';
export const V2_NODE_STORAGE = 'tacit-v2-node';
export const V2_ENABLED_STORAGE = 'tacit-v2-enabled';
export const V2_NODE_URL = 'https://tacit-v2-node.onrender.com';
const LOCAL_NODE = 'http://127.0.0.1:8797';
// The node is named by its reserved public origin, but production requests are translated by private-route.js's __tacitRelayFetch
// to the API's sealed /v2/ proxy. The node never receives the browser's address.
export const ROUTED_NODE = 'https://api.tacit.finance/v2';
const WHOLE_ADDRESS_HEX = 2508;

const localStorageGet = (key) => {
  try { return globalThis.localStorage?.getItem(key) || ''; } catch { return ''; }
};
const localStorageSet = (key, value) => {
  try { globalThis.localStorage?.setItem(key, value); } catch {}
};
const locationNow = () => {
  if (!globalThis.location?.href) return null;
  try { return new URL(globalThis.location.href); } catch { return null; }
};

export function v2Enabled() {
  if (globalThis.__tacitV2?.enabled === true) return true;
  const u = locationNow();
  return u?.searchParams.get('v2') === '1' || localStorageGet(V2_ENABLED_STORAGE) === '1';
}

export function v2NodeUrl() {
  const configured = String(globalThis.__tacitV2?.node || localStorageGet(V2_NODE_STORAGE) || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const u = locationNow();
  const host = u?.hostname || '';
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' ? LOCAL_NODE : V2_NODE_URL;
}

// Only a node on this machine (development) is fetched directly; any other host goes through the private route or not at all.
const isLocalNode = (url) => {
  try { const h = new URL(url).hostname; return h === 'localhost' || h === '127.0.0.1' || h === '[::1]'; } catch { return false; }
};

export async function v2Fetch(path, init = {}) {
  const base = v2NodeUrl();
  if (!base) throw new Error('The v2 node is not configured for this page.');
  const url = `${base}${String(path).startsWith('/') ? path : `/${path}`}`;
  // A production node is supplied together with the deployment's private-route
  // fetcher. Never silently turn a v2 write into a direct browser request.
  const fetcher = isLocalNode(url) ? globalThis.fetch : globalThis.__tacitRelayFetch;
  if (typeof fetcher !== 'function') throw new Error('The private route is not ready for the v2 node.');
  const res = await fetcher(url, { ...init, headers: { accept: 'application/json', ...(init.headers || {}) } });
  if (!res?.ok) throw new Error(`The v2 node returned ${res?.status || 'an error'}.`);
  return res.json();
}

export const readV2Fee = () => v2Fetch('/fee');
export const readV2State = () => v2Fetch('/state');
export const readV2Receipt = (id) => v2Fetch(`/receipt/${encodeURIComponent(id)}`);
export const postV2Address = (address) => v2Fetch('/address', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) });
export const postV2Spend = (payload, announce) => v2Fetch('/spend', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(announce ? { payload, announce } : { payload }) });
export const postV2Forced = (payload) => v2Fetch('/forced', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payload }) });

export function assetOf(value) {
  return V2_ASSETS.find((a) => a.key === value || a.symbol.toLowerCase() === String(value || '').toLowerCase() || String(a.id) === String(value)) || V2_ASSETS[0];
}

export function parseUnits(value, decimals = 18) {
  const s = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) throw new Error('Enter an amount.');
  const [whole, fraction = ''] = s.split('.');
  if (fraction.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

export function formatUnits(value, decimals = 18, max = 6) {
  try {
    const n = BigInt(value);
    const neg = n < 0n, x = neg ? -n : n, base = 10n ** BigInt(decimals);
    let s = (x / base).toString();
    if (max > 0 && x % base) {
      const f = (x % base).toString().padStart(decimals, '0').slice(0, max).replace(/0+$/, '');
      if (f) s += `.${f}`;
    }
    return `${neg ? '-' : ''}${s}`;
  } catch { return '—'; }
}

export function shortV2Address(value) {
  const s = String(value || '').trim();
  return /^tacit2:[0-9a-f]{64}$/i.test(s) ? s : '';
}

export function isWholeV2Address(value) {
  const s = String(value || '').trim();
  return new RegExp(`^tacit2:[0-9a-f]{${WHOLE_ADDRESS_HEX}}$`, 'i').test(s);
}

export function classifyRecipient(value) {
  const s = String(value || '').trim();
  if (!s) return { kind: 'empty', label: 'A v2 address, tacit1 address, name, Ethereum address or stealth address.' };
  if (shortV2Address(s)) return { kind: 'v2-short', label: 'Fetch and check the whole v2 address, then send privately.' };
  if (isWholeV2Address(s)) return { kind: 'v2-whole', label: 'Check this whole v2 address, then send privately.' };
  if (/^tacit1[:_]/i.test(s) || /^tacit1[0-9a-z]/i.test(s)) return { kind: 'tacit1', label: 'Look up their v2 address; if none is registered, send through the previous pool.' };
  if (/^st:eth:/i.test(s)) return { kind: 'stealth', label: 'Use their stealth meta-address for a one-time private exit.' };
  if (/^0x[0-9a-f]{40}$/i.test(s)) return { kind: 'ethereum', label: 'Exit to this Ethereum address. The amount and time are public.' };
  if (/^[^\s.]+\.(?:wei|eth|xyz|com|org)$/i.test(s)) return { kind: 'name', label: 'Look up this name, then send privately when it resolves to v2.' };
  return { kind: 'unknown', label: 'That recipient format is not recognised.' };
}

// The node counts value in units of 1e-8 of a token (`least`, `tip`, `pool` and `cap` in GET /fee and /state) and fees in shares (`fee`,
// `leastFee`, `depositFee`): neither is wei. An asset with no cap has the u64 maximum.
export const VALUE_DECIMALS = 8;
const NO_CAP = (1n << 64n) - 1n;
export const formatValue = (units, max = 8) => formatUnits(units, VALUE_DECIMALS, max);
/// What a spend of notes pays, in value units: the asset's least (which stays with holders) plus the leader's tip (the least alone when the
/// node quotes no tip); null when the node said nothing.
export function feeValue(f) {
  const least = readNum(f?.least);
  return least == null ? null : least + (readNum(f?.tip) ?? 0n);
}
/// The room under an asset's cap in value units ({ cap, pool, room }, room null for no cap), from its GET /fee entry or /state pool.
export function capRoom(f, p) {
  const cap = readNum(f?.cap ?? p?.cap), pool = readNum(f?.pool ?? p?.pool);
  if (cap == null || pool == null) return null;
  return { cap, pool, room: cap === NO_CAP ? null : cap > pool ? cap - pool : 0n };
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function readNum(x) { if (x == null || x === '') return null; try { return BigInt(x); } catch { return null; } }
const feeAsset = (fee, asset) => (fee?.assets || []).find((x) => Number(x.asset) === asset.id) || null;
const feeText = (f, asset) => { const v = feeValue(f); return v == null ? asset.least : formatValue(v); };
const roomFor = (fee, state, asset) => capRoom(feeAsset(fee, asset), (state?.pools || []).find((x) => Number(x.asset) === asset.id));

function defaultProgress(label, stage = 0) {
  const stages = ['Build on this device', 'Send to the v2 node', 'Wait for a block'];
  return `<ol class="v2-progress" aria-label="${esc(label)} progress">${stages.map((s, i) => `<li class="${i < stage ? 'done' : i === stage ? 'current' : ''}"><i aria-hidden="true"></i><span>${esc(s)}</span></li>`).join('')}</ol>`;
}

export function createV2Ui({ getWallet = () => null, getAddress = () => null, getEarlierBalances = () => [], connect = () => {}, notify = () => {}, getBinding = () => globalThis.__tacitV2Wallet } = {}) {
  const ui = { root: null, accountRoot: null, mode: 'deposit', asset: V2_ASSETS[0], amount: '', recipient: '', wstEthFromEth: false, status: '', busy: false, fee: null, state: null, balances: null, readAt: 0, old: [], accountOpen: false };
  let readPromise = null;
  const enabled = () => v2Enabled();
  const signedIn = () => !!getWallet?.();
  // a passkey that is not synced, a key sign-in or a Bitcoin sign-in gives no v2 root, and v2 is never made from the earlier Tacit key
  const hasRoot = () => !!getWallet?.()?.v2Root;
  const NO_ROOT = 'This sign-in gives no v2 key. Sign in with a synced passkey or an Ethereum wallet to use v2.';
  const binding = () => {
    const root = getWallet?.()?.v2Root;
    if (!root) return null;
    const factory = getBinding?.();
    return factory?.forRoot ? factory.forRoot(root) : factory;
  };
  const syncOld = () => { try { ui.old = getEarlierBalances?.() || []; } catch { ui.old = []; } };
  const refresh = () => {
    if (!enabled() || readPromise || Date.now() - ui.readAt < 10_000) return readPromise;
    // a balance is the wallet's own (its scan of the chain), never the node's: { [asset id]: value units }
    readPromise = Promise.allSettled([readV2Fee(), readV2State(), Promise.resolve(binding()?.balances?.())]).then(([fee, state, balances]) => {
      if (fee.status === 'fulfilled') ui.fee = fee.value;
      if (state.status === 'fulfilled') ui.state = state.value;
      if (balances.status === 'fulfilled' && balances.value) ui.balances = balances.value;
      ui.readAt = Date.now();
      render();
    }).finally(() => { readPromise = null; });
    return readPromise;
  };
  const setStatus = (text, bad = false) => { ui.status = `${bad ? 'error' : 'info'}:${text}`; render(); };
  const statusText = () => ui.status.replace(/^(?:error|info):/, '');
  const statusBad = () => ui.status.startsWith('error:');
  const accountHost = () => {
    if (!ui.accountRoot) return null;
    let host = ui.accountRoot.querySelector('#v2-account');
    if (!host) { host = document.createElement('div'); host.id = 'v2-account'; ui.accountRoot.append(host); }
    return host;
  };
  const renderAccount = () => {
    const host = accountHost();
    if (!host) return;
    syncOld();
    const rows = V2_ASSETS.map((a) => {
      const old = ui.old.find((x) => String(x.asset || x.key).toLowerCase() === a.key);
      const bal = readNum(ui.balances?.[a.id]);
      return `<li><span class="v2-token"><b>${esc(a.symbol)}</b><small>v2 balance</small></span><span class="v2-account-value">${esc(bal == null ? '—' : formatValue(bal, 6))}</span><span class="v2-account-actions">${old ? `<span class="v2-earlier">${esc(old.value || 'Earlier balance')}</span><button type="button" data-v2-move="${a.key}">Move to v2</button><button type="button" class="v2-link" data-v2-withdraw="${a.key}">Withdraw</button>` : '<small class="v2-muted">No earlier balance found</small>'}</span></li>`;
    }).join('');
    const recover = hasRoot() && binding()?.exodus;
    host.innerHTML = `<div class="v2-account-head"><div><span class="v2-kicker">Account</span><h2>One balance per asset</h2></div><button type="button" class="v2-link" data-v2-refresh>Refresh</button></div><p class="v2-account-copy">New money and private sends use v2. Your earlier balance stays withdrawable, and a move is public on chain.</p><ul class="v2-account-list">${rows}</ul><details class="v2-recover"><summary>Recover my funds</summary><p>If the v2 chain stops, recovery commits each deployment, waits for a settled hour-old commitment, then binds your notes to your Ethereum address.</p>${recover ? '<button type="button" class="v2-link" data-v2-exodus>Start recovery</button>' : '<small>Sign in with a v2 key to prepare recovery.</small>'}</details>`;
    host.hidden = !enabled() || !signedIn();
  };
  const renderMain = () => {
    if (!ui.root) return;
    if (!enabled()) { ui.root.innerHTML = ''; return; }
    syncOld();
    const a = ui.asset, f = feeAsset(ui.fee, a), room = roomFor(ui.fee, ui.state, a), rec = classifyRecipient(ui.recipient);
    const capLine = !room ? 'Reading this asset’s live cap…' : room.room == null ? 'No cap' : `${formatValue(room.room, 6)} ${a.symbol} room left`;
    const oldLine = ui.old.find((x) => String(x.asset || x.key).toLowerCase() === a.key);
    const signed = signedIn();
    const action = ui.mode === 'deposit' ? 'Shield into v2' : ui.mode === 'send' ? 'Send privately' : 'Move to v2';
    const recipient = ui.mode === 'send' ? `<label class="v2-field"><span>Recipient</span><input id="v2-recipient" autocomplete="off" spellcheck="false" value="${esc(ui.recipient)}" placeholder="tacit2:… or tacit1… or 0x…"><small id="v2-recipient-note" class="${rec.kind === 'unknown' ? 'v2-error' : ''}">${esc(rec.label)}</small></label>` : '';
    const wstEthChoice = ui.mode === 'deposit' && a.id === 4 ? `<label class="v2-check"><input id="v2-eth-wsteth" type="checkbox"${ui.wstEthFromEth ? ' checked' : ''}> Stake ETH and deposit the resulting wstETH</label>` : '';
    const oldNudge = oldLine ? `<div class="v2-nudge"><span>You have ${esc(oldLine.value || 'an')} ${esc(a.symbol)} in your earlier balance.</span><button type="button" data-v2-mode="move">Move to v2</button></div>` : '';
    const bindLine = !signed ? '<p class="v2-note">Sign in once to open your earlier wallet and your private v2 account.</p>'
      : !hasRoot() ? `<p class="v2-note">${esc(NO_ROOT)}</p>`
      : binding() ? '' : '<p class="v2-note">Your v2 wallet will build and prove this on your device once it is loaded.</p>';
    const progress = ui.status ? defaultProgress(ui.mode === 'move' ? 'Move to v2' : action, ui.busy ? 0 : 0) : '';
    ui.root.innerHTML = `<div class="v2-shell"><div class="v2-head"><div><span class="v2-kicker">Private money</span><h2>New ETH goes here.</h2></div><span class="v2-mark" aria-hidden="true">✦</span></div><div class="v2-mode" role="tablist" aria-label="v2 action"><button type="button" role="tab" aria-selected="${ui.mode === 'deposit'}" data-v2-mode="deposit">Shield</button><button type="button" role="tab" aria-selected="${ui.mode === 'send'}" data-v2-mode="send">Send</button><button type="button" role="tab" aria-selected="${ui.mode === 'move'}" data-v2-mode="move">Move in</button></div><div class="v2-form"><label class="v2-field"><span>Asset</span><select id="v2-asset">${V2_ASSETS.map((x) => `<option value="${x.key}"${x.key === a.key ? ' selected' : ''}>${esc(x.symbol)} · ${esc(x.name)}</option>`).join('')}</select></label><label class="v2-field v2-amount-field"><span>Amount</span><span class="v2-amount"><input id="v2-amount" inputmode="decimal" autocomplete="off" value="${esc(ui.amount)}" placeholder="0"><b>${esc(a.symbol)}</b></span></label>${wstEthChoice}${recipient}<div class="v2-fee"><span>Fee <button type="button" class="v2-info" data-v2-fee aria-label="Show fee details">i</button></span><b>${esc(feeText(f, a))} ${esc(a.symbol)}</b><small>${esc(capLine)}</small></div>${oldNudge}${bindLine}<button type="button" class="v2-go" data-v2-go ${ui.busy ? 'disabled' : ''}>${esc(action)}</button>${ui.status ? `<p class="v2-status ${statusBad() ? 'v2-error' : ''}" role="status">${esc(statusText())}</p>${progress}` : ''}</div><p class="v2-public">A move to v2 is public on chain. Exits remain available.</p><div class="v2-btc-note"><b>Bitcoin is coming to v2.</b><span>Silent payments stay here for now; the TAC bridges and small ETH↔BTC swap remain available.</span></div></div>`;
    refresh();
  };
  const move = async (assetKey) => {
    ui.mode = 'move'; ui.asset = assetOf(assetKey); ui.status = 'info:Preparing a deposit box…'; render();
    if (!hasRoot()) return setStatus(NO_ROOT, true);
    const w = binding();
    if (!w?.newBox) return setStatus('The v2 wallet is not loaded yet. Your earlier balance remains withdrawable.', true);
    try { const box = await w.newBox(ui.asset.id); ui.status = `info:Box ready: ${String(box).slice(0, 24)}…`; render(); } catch (e) { setStatus(e?.message || 'Could not prepare the box.', true); }
  };
  const startExodus = async () => {
    if (!hasRoot()) return setStatus(NO_ROOT, true);
    const w = binding(), payout = await getAddress?.();
    if (!w?.exodus) return setStatus('The v2 wallet is not ready for recovery.', true);
    if (!/^0x[0-9a-f]{40}$/i.test(String(payout || ''))) return setStatus('Connect the Ethereum address that should receive recovery.', true);
    ui.busy = true; ui.status = 'info:Committing the v2 recovery path…'; render();
    try {
      const result = await w.exodus(payout, { onStage: (stage) => { ui.status = `info:${stage === 'waiting' ? 'Waiting for the one-hour reveal delay…' : stage === 'binding' ? 'Binding your v2 notes…' : stage === 'reading' || stage === 'settling' ? 'Reading settled commitments…' : 'Committing recovery on every deployment…'}`; render(); } });
      ui.status = `info:Recovery bound. Your notes can now be exited to ${String(result.payout).slice(0, 12)}…`;
    } catch (e) { ui.status = `error:${e?.message || 'Recovery stopped before anything was sent.'}`; }
    finally { ui.busy = false; render(); }
  };
  // (the card's click handler sends a signed-out click here too, which opens the sign-in)
  const go = async () => {
    if (!signedIn()) return connect?.();
    if (!ui.amount && ui.mode !== 'move') return setStatus('Enter an amount.', true);
    if (ui.mode === 'send' && classifyRecipient(ui.recipient).kind === 'unknown') return setStatus('Enter a v2, tacit1, Ethereum, name or stealth recipient.', true);
    if (!hasRoot()) return setStatus(NO_ROOT, true);
    const w = binding();
    if (!w) return setStatus('The v2 wallet is not loaded yet. Nothing was sent.', true);
    ui.busy = true; ui.status = 'info:Building the private spend on this device…'; render();
    try {
      const amount = ui.mode === 'move' ? null : parseUnits(ui.amount, VALUE_DECIMALS);
      const result = ui.mode === 'deposit' ? await w.deposit?.(ui.asset.id, amount, { kind: ui.wstEthFromEth ? 'eth-wsteth' : null }) : ui.mode === 'send' ? await w.send?.(ui.asset.id, amount, ui.recipient) : await w.newBox?.(ui.asset.id);
      if (result == null) throw new Error('This wallet binding does not expose the v2 action yet.');
      if (result.payload) {
        const posted = await postV2Spend(result.payload, result.announce);
        ui.status = `info:Sent, waiting for a block · ${posted?.id || 'receipt available soon'}`;
      } else ui.status = 'info:Built locally. The next wallet step will send it to the v2 node.';
      notify?.('Your v2 action is ready.');
    } catch (e) { ui.status = `error:${e?.message || 'The v2 action stopped before anything was sent.'}`; } finally { ui.busy = false; render(); }
  };
  const onClick = (e) => {
    const mode = e.target.closest?.('[data-v2-mode]')?.dataset.v2Mode;
    if (mode) { ui.mode = mode; ui.status = ''; render(); return; }
    if (e.target.closest?.('[data-v2-go]')) { go(); return; }
    const moveButton = e.target.closest?.('[data-v2-move]');
    if (moveButton) { move(moveButton.dataset.v2Move); return; }
    if (e.target.closest?.('[data-v2-exodus]')) { startExodus(); return; }
    if (e.target.closest?.('[data-v2-refresh]')) { ui.readAt = 0; refresh(); return; }
    if (e.target.closest?.('[data-v2-withdraw]')) { setStatus('Withdrawals stay in the earlier flow for now.', false); return; }
    if (e.target.closest?.('[data-v2-fee]')) { const a = ui.asset, f = feeAsset(ui.fee, a); notify?.(`Fee: ${feeText(f, a)} ${a.symbol}: ${readNum(f?.least) == null ? a.least : formatValue(readNum(f.least))} ${a.symbol} stays with holders, the rest is the leader's tip, quoted live by the node.`); }
  };
  const onInput = (e) => {
    if (e.target.id === 'v2-amount') ui.amount = e.target.value;
    if (e.target.id === 'v2-recipient') { ui.recipient = e.target.value; const n = ui.root?.querySelector('#v2-recipient-note'), r = classifyRecipient(ui.recipient); if (n) { n.textContent = r.label; n.classList.toggle('v2-error', r.kind === 'unknown'); } }
    if (e.target.id === 'v2-eth-wsteth') ui.wstEthFromEth = e.target.checked;
    if (e.target.id === 'v2-asset') { ui.asset = assetOf(e.target.value); ui.amount = ''; render(); }
  };
  const render = ({ root = ui.root, accountRoot = ui.accountRoot } = {}) => {
    ui.root = root || ui.root; ui.accountRoot = accountRoot || ui.accountRoot;
    if (!enabled()) { ui.root && (ui.root.innerHTML = ''); const host = accountHost(); if (host) host.hidden = true; return; }
    renderMain(); renderAccount();
    if (ui.root && !ui.root.__v2Listeners) { ui.root.__v2Listeners = true; ui.root.addEventListener('click', onClick); ui.root.addEventListener('input', onInput); ui.root.addEventListener('change', onInput); }
    if (ui.accountRoot && !ui.accountRoot.__v2Listeners) { ui.accountRoot.__v2Listeners = true; ui.accountRoot.addEventListener('click', onClick); }
  };
  return { enabled, render, sync: () => render(), refresh, move, get state() { return ui; }, enableForPreview: () => localStorageSet(V2_ENABLED_STORAGE, '1') };
}
