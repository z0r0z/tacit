// The app around the wallet: tabs, the "verified against Ethereum" badge, leaders, the force path, receive, and withdrawing as a stablecoin.
// The wallet and its card (createV2Ui) stay as the site has them; this file adds the screens and reads that make the page work without a server of ours.
import { V2_ASSETS, V2_CONTRACTS, STABLE_PAY, VALUE_DECIMALS, assetOf, describeSpend, feeShown, formatValue, parseUnits, classifyRecipient, TWO_NOTES, twoNotesText } from '/starfish/wallet/starfish-v2.js';
import { stableOutCheck } from '/starfish/wallet/starfish-v2-wallet.js';
import { qrSvg } from '/qr.js';
import { probe, HOUSE, goodLeader, publicLeader, leaderRefusal, cleanLeaders } from './leaders.js';
import { BORN_BLOCK } from './chain-blocks.js';
import { review, reviewSpend } from './review.js';
import { withCodeNote } from '/starfish/wallet/code-note.js';
import { relayQuote, relaySubmit } from '/starfish/wallet/move.js';
import { completeEthBox } from '/starfish/wallet/box-complete.js';
import { restoreRecords } from './shared-store.js';
import { SIG, callData, capsFrom, fmtUnits } from '/starfish/tracker-core.js';
import { money, grouped, worth } from './worth.js';
import { makeQuotes } from './quotes.js';

const SEATS = '0x000000000001c30175a9c8d3f72cd1b756fcd312';
const SEATS_BORN = 26645803;   // the seats contract's deployment block (five blocks before the landing contract)
const FORCE_DELAY = 3600, LAND_WINDOW = 1200, EXODUS_AFTER = 30 * 86400, MIN_FORCED_LEN = 65536;
const TABS = ['deposit', 'send', 'withdraw', 'receive', 'settings'];
const OLD_TABS = { activity: 'deposit', leaders: 'settings', force: 'settings' };   // links made before the settings view
// One table of the coins a deposit can be paid in or a withdrawal taken as (the wallet's own list). Zap-in for USDe and BOLD goes through a second zap that the
// wallet offers only once that zap's address is set; withdrawing as either goes through the swap intent and needs no zap contract, so both are open here.
export const COINS = STABLE_PAY.map((p) => ({ ...p, logo: `tk-${p.key}`, live: true }));
// What a withdrawal can be received as, by the asset withdrawn: the coin as it is first (no swap), then the swaps the wallet's exitToStable takes.
// DAI: the stablecoins, or ETH (key 'eth': DAI → USDC → WETH on Uniswap, unwrapped). wstETH: ETH (key 'wsteth-eth': wstETH → WETH, unwrapped).
const ETH_OUT = { symbol: 'ETH', logo: 'tk-eth', decimals: 18, live: true };
export const OUT_OPTIONS = {
  3: [{ key: 'dai', symbol: 'DAI', logo: 'tk-dai', live: true, asIs: true }, ...COINS, { ...ETH_OUT, key: 'eth' }],
  4: [{ key: 'wsteth', symbol: 'wstETH', logo: 'tk-wsteth', live: true, asIs: true }, { ...ETH_OUT, key: 'wsteth-eth' }],
};
const WSTETH_ADDR = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0';
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const short = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;
const clock = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(x).padStart(2, '0')}s`; };
const ago = (s) => (s < 90 ? `${Math.max(0, Math.round(s))} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
// a name a withdrawal may be typed as: the wallet reads the Ethereum address it points to
const PAYS_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(wei|gwei|eth)$/i;
const fmtEth = (wei) => (Number(wei) / 1e18).toLocaleString('en-US', { maximumFractionDigits: 5 });

export function mountApp(ctx) {
  const { $, ui, S, settings, saveSettings, DEFAULTS, shared, endpoints, solo = () => false, registryRpcs, rpc, read, chain, landing, binding, say, keccak, bytesToHex, crossRead, readRegistry } = ctx;
  const st = ui.state;
  const sel = (sig) => '0x' + bytesToHex(keccak(new TextEncoder().encode(sig))).slice(0, 8);
  const SEL = { height: sel('height()'), noteRoot: sel('noteRoot()'), state: sel('state()'), lastLanded: sel('lastLanded()'), queued: sel('queued()'), queueDone: sel('queueDone()'), frozen: sel('frozen()'), backlogged: sel('backlogged()'), forceFeeNow: sel('forceFeeNow()'), leader: sel('leader()'), house: sel('house()'), seatsOf: sel('seatsOf(address)'), endpoint: bytesToHex(keccak(new TextEncoder().encode('Endpoint(address,string)'))) };
  const num = (hex) => BigInt(hex || '0x0');
  const tabs = $('tabs');
  let tab = 'deposit';
  const L = { stat: {}, seats: null, reg: null, busy: {} };
  // A panel redraw keeps what the user is doing in it: an unchanged panel is not touched, and open <details>, typed text and focus are carried over.
  function paint(el, html) {
    if (el.__html === html) return;
    const open = [...el.querySelectorAll('details')].map((d) => d.open);
    const fields = [...el.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]),textarea')].map((i) => [i.id || i.name || i.getAttribute('placeholder') || '', i.value]);
    const a = document.activeElement, focusAt = a && el.contains(a) ? [...el.querySelectorAll('input,textarea,button,select')].indexOf(a) : -1;
    const sel = a && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
    el.innerHTML = html; el.__html = html;
    el.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; });
    [...el.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]),textarea')].forEach((i, k) => { const f = fields[k]; if (f && f[0] === (i.id || i.name || i.getAttribute('placeholder') || '') && f[1] && !i.value) i.value = f[1]; });
    if (focusAt >= 0) { const n = el.querySelectorAll('input,textarea,button,select')[focusAt]; if (n) { n.focus(); try { if (sel && 'setSelectionRange' in n) n.setSelectionRange(sel[0], sel[1]); } catch { /* not a text field */ } } }
  }

  const OUT = $('p-out');   // held by reference: it is moved into the card, above the fee line, each time the card draws
  const W = { out: 'dai', quote: null, swaps: [], toolNote: '' };
  const R = { whole: null, short: null, qr: '', seen: new Set(), publishing: false };
  // payments already shown on Receive (read again when an account opens: where storage is shared, they are sealed with that account's records)
  const readSeen = () => { try { for (const key of ['tacit-v2-dapp-seen', 'tacit-v2-seen']) for (const k of JSON.parse(globalThis.localStorage?.getItem(key) || '[]')) R.seen.add(k); } catch { /* none */ } };
  readSeen();

  // ---- the badge: what this page checked against Ethereum -------------------------------------------------------------------------------------
  const badge = (state, text, title = '') => { const b = $('vbadge'); b.dataset.state = state; $('vtext').textContent = text; b.title = title; if (!$('vpanel').hidden) drawPanel(); };
  // The badge's panel: one plain sentence first, the details muted underneath, endpoint hosts as chips. It closes with ×, a second press on the
  // badge, Escape, or a press anywhere outside it.
  // how the blocks' logs were confirmed: the page's own list needs one endpoint (another that disagrees stops it), a list of the user's needs two, "my own node" one
  const howLogs = (one) => (one ? (settings.own ? 'came from your own node' : "came from the page's own endpoints (one is enough there, unless another disagrees)") : 'came back identical from at least two endpoints');
  const chips = (xs) => xs.length ? `<span class="vchips">${xs.map((x) => `<span class="vchip">${esc(String(x).replace(/^www\./, ''))}</span>`).join('')}</span>` : '';
  function drawPanel() {
    const b = $('vbadge'), c = chain.status(), ok = b.dataset.state === 'ok', one = c.quorum === 1, mine = one && settings.own, open = !!S.key?.v2Root;
    const lead = ok ? (mine ? `Verified against Ethereum through your own node: block ${c.height} matches the contract.` : `Verified against Ethereum: block ${c.height} matches the contract (${c.agree} of ${c.asked} endpoints agree).`)
      : esc((b.title || $('vtext').textContent).split(/(?<=\.) /)[0]);
    const rows = [];
    if (c.pinned) rows.push(['Checked at', `Ethereum block ${c.pinned.toLocaleString('en-US')}`]);
    if (c.hosts.length) rows.push([mine ? 'Endpoint' : 'Agree', chips(c.hosts)]);
    if (c.top > 0) rows.push(['Logs from', c.logHosts.length ? chips(c.logHosts) : 'this browser\'s verified copy, checked against the contract at the tip']);
    if (c.behind.length) rows.push(['Behind', chips(c.behind)]);
    if (c.ahead?.length) rows.push(['Set aside', chips(c.ahead)]);
    if (c.dissent?.length) rows.push(['Other answer', chips(c.dissent)]);
    if (open && scan) rows.push(['Your wallet', `scanned ${scan.height.toLocaleString('en-US')} of ${c.height.toLocaleString('en-US')} blocks, its note tree checked against each`]);
    if (ok && c.state) rows.push(['State digest', `<span class="mono">${esc(String(c.state).slice(0, 18))}…</span>`]);
    const how = !ok && b.dataset.state === 'checking' ? '<p class="vhow">The page reads every Starfish block from Ethereum and compares the newest with the contract. The dot turns green when they match.</p>' : ok ? `<p class="vhow">Every block's Published log ${howLogs(one)}, and the newest block's note root equals the one the contract holds.</p>` : '';
    $('vpanel').innerHTML = `<div class="vtop"><p class="vlead">${lead}</p><button type="button" class="vx" data-vclose aria-label="Close">×</button></div>${how}${rows.length ? `<dl class="vrows">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}`;
  }
  const panelOpen = (on) => { const p = $('vpanel'); p.hidden = !on; $('vbadge').setAttribute('aria-expanded', String(on)); if (on) drawPanel(); };
  let verifying = false, scan = null, step = null, reorged = 0, retry = null;
  globalThis.addEventListener('tacit:v2-scan', (e) => { scan = { ...e.detail, at: Date.now() }; step = null; drawAcct(); verify(); });
  // The wallet at work on a long run of blocks (a first visit, a return to a longer chain) says how far it is between stretches: the badge counts with it
  // when that is what the badge is saying, and a line fills over the balances once the run has lasted long enough to be worth showing.
  const syncing = (c) => `Syncing wallet · ${step?.height ?? scan?.height ?? 0} of ${c.height}`;
  globalThis.addEventListener('tacit:v2-scan-step', (e) => {
    const height = Number(e.detail?.height) || 0, of = Number(e.detail?.of) || 0;
    if (!(of > 0) || height >= of) return;
    step = { height, of, from: step?.from || Date.now() };
    if ($('vbadge').dataset.state === 'checking' && /^Syncing wallet/.test($('vtext').textContent)) $('vtext').textContent = syncing(chain.status());
    drawAcct();
  });
  const hostList = (xs) => xs.map((x) => String(x).replace(/^www\./, '')).join(', ') || 'none';
  async function verify() {
    if (verifying) return; verifying = true;
    try {
      if (endpoints().length < (solo() ? 1 : 2)) return badge('bad', 'Not verified · needs two endpoints', 'The badge needs two Ethereum endpoints that agree. Add one under Settings.');
      if ($('vbadge').dataset.state !== 'ok') badge('checking', 'Checking the chain…');
      const slow = setTimeout(() => { if ($('vbadge').dataset.state === 'checking') badge('checking', 'Still reading the chain…', 'The Ethereum endpoints are slow to serve old logs. The page keeps reading.'); }, 20000);
      await chain.refresh().finally(() => clearTimeout(slow));
      const c = chain.status();
      const addNode = ' If this keeps happening, add a node of your own under Settings → Ethereum endpoints: the public ones can refuse to serve old logs.';
      const why = `Endpoints that agree: ${hostList(c.hosts)}. Logs served by: ${hostList(c.logHosts)}.${c.behind.length ? ` Behind: ${hostList(c.behind)}.` : ''}${c.ahead?.length ? ` Set aside, far ahead of the others: ${hostList(c.ahead)}.` : ''}${c.dissent?.length ? ` Gave another answer: ${hostList(c.dissent)}.` : ''}`;
      // a reorg two endpoints confirmed: shown until the chain has been read past it again
      if (reorged && (c.error || c.top < reorged)) return badge('bad', 'Ethereum changed · reload', `Ethereum changed at Starfish block ${reorged}. Reload to read it again.`);
      reorged = 0;
      if (!c.pinned || c.agree < (c.quorum || 2)) return /fewer than two Ethereum endpoints answered/.test(c.error || '') ? badge('bad', 'No endpoints answered · retrying', `${c.error}. ${why}${addNode}`) : badge('bad', 'Not verified · retrying', `${c.error || 'fewer than two endpoints agree'}. ${why}${addNode}`);
      if (c.top < c.height) return /^held up to/.test(c.error || '') ? badge('checking', `Checking · block ${c.top} of ${c.height}`, why) : badge('bad', 'Not verified · retrying', `${c.error}. ${why}${addNode}`);
      if (c.error) return badge('bad', 'Not verified · retrying', `${c.error}. ${why}${addNode}`);
      const open = !!S.key?.v2Root;
      // the chain is read and the wallet has not scanned it (its reads at sign-in ran out while the endpoints were refusing, or its last scan stopped): it is
      // asked again here, at every pass until it has, so a slow start never leaves the balances unread until the reader presses Refresh
      if (open && (scan?.error || !scan || scan.height < c.height)) rescan();
      if (open && scan?.error) return badge('bad', 'Wallet scan stopped · retrying', `Your wallet's last scan stopped (${scan.error.slice(0, 160)}). ${why}`);
      if (open && (!scan || scan.height < c.height)) return badge('checking', syncing(c), why);
      const one = c.quorum === 1;
      loadTvl();
      badge('ok', one && settings.own ? `Verified by your node · block ${c.height}` : `Verified · block ${c.height}`, `Verified against Ethereum${one && settings.own ? ' through your own node alone (add a second endpoint for a cross-check)' : ''}. Every block's Published log ${howLogs(one)}, and block ${c.height}'s note root equals the contract's at Ethereum block ${c.pinned} (${c.agree} of ${c.asked} endpoints agree).${open ? ` Your wallet scanned all ${c.height} blocks, checking its note tree against each.` : ''} ${why} State digest ${String(c.state).slice(0, 18)}…`);
      $('vbadge').dataset.detail = `${c.agree}/${c.asked}`;
    } catch (e) { badge('bad', 'Not verified · retrying', String(e?.message || e).slice(0, 200)); } finally {
      verifying = false;
      // anything short of verified is read again soon, not at the five-minute check
      clearTimeout(retry); retry = null;
      if ($('vbadge').dataset.state !== 'ok' && endpoints().length >= (solo() ? 1 : 2)) retry = setTimeout(verify, 15000);
    }
  }
  function reorg(h) { reorged = h; say(`Ethereum changed at Starfish block ${h}. Reload the page to read the chain again.`); verify(); }
  // (the card's own read: one at a time, and it does nothing while one is under way)
  function rescan() { try { st.readAt = 0; Promise.resolve(ui.refresh()).then(() => ctx.paint(), () => {}); } catch { /* the next pass asks again */ } }

  // ---- registry (endpoints) and the settings drawer -------------------------------------------------------------------------------------------
  async function loadRegistry() {
    try {
      const reg = await readRegistry(settings.rpcs);
      L.reg = reg;
      if (settings.registry) for (const u of reg.rpc) if (!registryRpcs.includes(u) && !settings.rpcs.includes(u)) registryRpcs.push(u);
      $('s-registry-now').textContent = reg.from ? `Registry ${reg.from === 'chain' ? `read through ${reg.hosts.length} endpoints that agreed` : 'kept from the last read'}: ${reg.rpc.length} endpoint${reg.rpc.length === 1 ? '' : 's'}, ${reg.leaders.length} leader${reg.leaders.length === 1 ? '' : 's'}.` : 'The registry could not be read just now; your list stands.';
      settingsShown();
    } catch { /* the list stands */ }
  }
  function settingsShown() {
    $('s-rpc-now').textContent = endpoints().map((u) => new URL(u).host).join(', ');
    const on = settings.leaders.filter((l) => l.on);
    $('s-leader-now').textContent = on.length ? on.map((l) => new URL(l.url).host).join(', ') : 'none';
  }
  $('s-rpcs').value = settings.rpcs.join('\n');
  $('s-registry').checked = settings.registry; $('s-trust').checked = !!settings.trustOwn;
  document.querySelector(`input[name="s-source"][value="${settings.source}"]`).checked = true;
  $('s-save').addEventListener('click', () => {
    const rpcs = $('s-rpcs').value.split(/\s+/).filter(Boolean);
    if (!rpcs.length || !rpcs.every(goodLeader)) return say('Each Ethereum endpoint must be an https:// address (or http://localhost).');
    // checked before anything is changed: a refused save must not be written by a later one (a leader switched, say)
    const own = JSON.stringify(rpcs) !== JSON.stringify(DEFAULTS.rpcs), trustOwn = $('s-trust').checked;
    if (trustOwn && (rpcs.length !== 1 || !own)) return say('Trust only my own node needs exactly one endpoint of your own in the list.');
    Object.assign(settings, { own, rpcs, trustOwn, registry: $('s-registry').checked, source: document.querySelector('input[name="s-source"]:checked')?.value === 'leader' ? 'leader' : 'chain' });
    if (!saveSettings(settings)) return say('This browser did not save the settings. Allow site storage, or use Save to file.');
    if (!shared) return location.reload();
    applySettings(); say('Saved for as long as this page stays open.');
  });
  // settings in a file: a researcher's own node list survives a new copy (a new CID) of this page
  $('s-export').addEventListener('click', () => {
    const body = JSON.stringify({ kind: 'tacit-v2-settings', v: 1, rpcs: settings.own ? settings.rpcs : [], leaders: settings.leaders, source: settings.source, registry: settings.registry, trustOwn: !!settings.trustOwn }, null, 1);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' })); a.download = 'tacit-v2-settings.json';
    document.body.append(a); a.click(); a.remove();
  });
  $('s-import').addEventListener('click', () => $('s-import-file').click());
  $('s-import-file').addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    let o; try { o = JSON.parse(await f.text()); } catch { return say('That is not a Tacit V2 settings file.'); }
    if (o?.kind !== 'tacit-v2-settings') return say('That is not a Tacit V2 settings file.');
    const rpcs = Array.isArray(o.rpcs) ? o.rpcs.map(String).filter(goodLeader) : [];
    const leaders = cleanLeaders(o.leaders);
    // a file decides whom this page believes (every balance, name and price is read through its endpoints) and whom it sends spends to: nothing in it is taken
    // before the reader has seen each host it names
    const hostOf = (u) => { try { return new URL(u).host; } catch { return String(u); } }, alone = o.trustOwn === true && rpcs.length === 1;
    if (!(await review({ title: 'Load these settings?', ok: 'Load', rows: [['Ethereum endpoints', rpcs.length ? rpcs.map(hostOf).join(', ') : 'the page\u2019s own'], ['Leaders', leaders.length ? leaders.map((l) => `${hostOf(l.url)}${l.on ? ' (on)' : ' (off)'}`).join(', ') : 'none'], ...(alone ? [['Trusted alone', `${hostOf(rpcs[0])}: nothing else checks what it says`]] : [])], note: 'Every balance, name and price this page shows is read through these endpoints, and your spends go to the leaders that are on. Load a settings file only if you made it yourself.' }))) return say('Not loaded. Nothing was changed.');
    Object.assign(settings, { rpcs: rpcs.length ? rpcs : [...DEFAULTS.rpcs], own: rpcs.length > 0, leaders, source: o.source === 'leader' ? 'leader' : 'chain', registry: o.registry !== false, trustOwn: alone });
    if (!saveSettings(settings)) return say('This browser did not save the settings. Allow site storage, or use Save to file.');
    if (!shared) return location.reload();
    $('s-rpcs').value = settings.rpcs.join('\n'); $('s-registry').checked = settings.registry; $('s-trust').checked = !!settings.trustOwn;
    document.querySelector(`input[name="s-source"][value="${settings.source}"]`).checked = true;
    applySettings(); say(`Loaded: ${settings.rpcs.length} endpoint${settings.rpcs.length === 1 ? '' : 's'}, ${leaders.length} leader${leaders.length === 1 ? '' : 's'}.`);
  });
  $('s-forget').hidden = shared;
  $('s-forget').addEventListener('click', async () => {
    await chain.forget?.();
    say('Reading every block from Ethereum again.'); verify();
  });
  $('s-reset').addEventListener('click', async () => {
    if (!(await review({ title: 'Reset settings?', ok: 'Reset', danger: true, note: 'Go back to the page\'s own Ethereum endpoints and the house leader. Endpoints and leaders you added are removed.' }))) return;
    if (!shared) { try { globalThis.localStorage?.removeItem('tacit-v2-dapp-settings'); globalThis.localStorage?.removeItem('tacit-v2-dapp-registry-v1'); } catch { /* none */ } return location.reload(); }
    Object.assign(settings, { rpcs: [...DEFAULTS.rpcs], own: false, trustOwn: false, registry: DEFAULTS.registry, source: DEFAULTS.source, leaders: DEFAULTS.leaders.map((l) => ({ ...l })) });
    saveSettings(settings); $('s-rpcs').value = settings.rpcs.join('\n'); $('s-registry').checked = settings.registry; applySettings(); say('Back to the page\'s own endpoints and the house leader.');
  });
  // in a page that cannot keep settings between visits, they take effect at once
  function applySettings() { registryRpcs.length = 0; loadRegistry(); settingsShown(); st.readAt = 0; ui.refresh(); renderLline(); if (tab === 'settings') renderLeaders(); verify(); }
  if (shared) { $('s-save').textContent = 'Save'; const n = $('s-shared'); if (n) n.hidden = false; }

  // ---- tabs ----------------------------------------------------------------------------------------------------------------------------------
  // Four tabs up front, like the main Starfish card; leaders, force, endpoints and swap backups sit behind the gear.
  const MAIN = ['p-card', 'p-activity'];
  const panelOf = { deposit: MAIN, send: MAIN, withdraw: MAIN, receive: ['p-receive'], settings: ['p-settings'] };
  let lastMain = 'deposit', lastView = 'deposit';
  function setTab(t, { push = true, open = null } = {}) {
    t = OLD_TABS[t] || t;
    if (!TABS.includes(t)) t = 'deposit';
    const tab0 = tab;
    tab = t;
    if (MAIN === panelOf[t]) lastMain = t;
    if (t !== 'settings') lastView = t;
    for (const b of tabs.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === t));
    tabs.hidden = t === 'settings';
    for (const id of ['p-card', 'p-activity', 'p-receive', 'p-settings']) $(id).hidden = !panelOf[t].includes(id);
    $('gear').setAttribute('aria-pressed', String(t === 'settings'));
    document.body.dataset.view = t;
    // a tab change starts clean: no message, error or open fee details from the last one
    if (t !== tab0 && !st.busy) { say(''); st.feeOpen = false; }
    if (t === 'deposit' || t === 'send' || t === 'withdraw') { st.mode = t === 'deposit' ? 'deposit' : 'send'; st.withdrawOnly = t === 'withdraw'; st.status = ''; }
    if (open) { const d = $(open); if (d) { d.open = true; setTimeout(() => d.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0); } }
    if (push) try { history.replaceState(null, '', `#${t}`); } catch { /* a file page may refuse */ }
    ctx.paint(); renderAll();
    if (t === 'settings') { loadLeaders(); loadForce(); loadSwaps(); renderWalkaway(); readFrozen(); }
    if (t === 'receive') loadReceive();
    if (t !== 'settings' && t !== 'receive') globalThis.scrollTo?.({ top: 0 });
  }
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
  $('gear').addEventListener('click', () => setTab(tab === 'settings' ? lastView : 'settings'));
  $('p-settings').addEventListener('click', (e) => { if (e.target.closest('[data-back]')) setTab(lastView); });
  { const bar = $('notebar'), line = $('note'); let gone = null;
    const show = () => { clearTimeout(gone); const s = line.textContent; bar.hidden = !s; if (s && s.length <= 40 && !s.includes('…')) gone = setTimeout(() => { bar.hidden = true; }, 8000); };
    new MutationObserver(show).observe(line, { childList: true, characterData: true, subtree: true }); show();
    $('note-x').addEventListener('click', () => { bar.hidden = true; }); }
  $('vbadge').addEventListener('click', () => panelOpen($('vpanel').hidden));
  $('vpanel').addEventListener('click', (e) => { if (e.target.closest('[data-vclose]')) panelOpen(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (!$('vpanel').hidden) { panelOpen(false); $('vbadge').focus(); }
    else if (tab === 'settings') { const a = document.activeElement; if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) a.blur(); else setTab(lastView); }
  });
  document.addEventListener('pointerdown', (e) => { if (!$('vpanel').hidden && !e.target.closest('#vpanel, #vbadge')) panelOpen(false); });

  // ---- withdraw as a stablecoin (zap out) ----------------------------------------------------------------------------------------------------
  const outOpts = () => OUT_OPTIONS[st.asset?.id] || [];
  const outCoin = () => outOpts().find((c) => c.key === W.out && c.live && !c.asIs) || null;
  const dai = () => outOpts().length > 0;   // the withdrawn asset has a Receive as (DAI or wstETH)
  const wsym = () => st.asset?.symbol || 'DAI';
  const typed = () => { try { const t = String(st.amount || '').trim().replace(/^\./, '0.').replace(/\.$/, ''); return t ? parseUnits(t, VALUE_DECIMALS) : 0n; } catch { return 0n; } };
  // The price line under "Receive as" (quotes.js: a coin picked is priced at once, typing waits for a pause, a price of the last twenty seconds is not asked for again)
  const quotes = makeQuotes();
  let typedAt = 0;
  function priceOut() {
    const c = outCoin(), n = typed(), key = c ? `${c.key}:${n}` : '';
    if (!c || !n || W.quote?.key === key) { quotes.drop(); return; }
    const kept = quotes.fresh(key);
    if (kept) { quotes.drop(); W.quote = kept; renderOut(); return; }
    quotes.ask(key, Date.now() - typedAt < 500, async () => {
      let q = null, thin = false;
      // as the wallet sizes it: the exit pays about the amount less its 0.1% fee; the swap takes that less 0.5% and two units of room, and the
      // rest comes back in the withdrawn coin to the same address when the swap runs
      const proceeds = n - n / 1000n, asked = proceeds - (2n + proceeds * 50n / 10000n);
      if (asked > 0n) { const r = await stableOutCheck(c.key, asked * 10n ** 10n); if (r.thin) thin = true; else q = r.quoted; }
      return { q, thin, asked, change: proceeds - asked };
    }, (price) => {
      // (a price that could not be read still names what was asked, so the line can say there is none)
      const proceeds = n - n / 1000n, asked = proceeds - (2n + proceeds * 50n / 10000n);
      W.quote = { asked, change: proceeds - asked, ...price }; renderOut();
    });
  }
  function feeLine() {
    const f = st.fee?.assets?.find((x) => Number(x.asset) === (st.asset?.id || 3)), v = f && feeShown(f, 'send');
    return v == null ? '' : `${formatValue(v)} ${wsym()}`;
  }
  function renderOut() {
    const box = OUT;
    const show = tab === 'withdraw';
    box.hidden = !show; document.body.dataset.outOn = show && dai() && outCoin() ? '1' : '';
    if (!show) return;
    const open = W.swaps.filter((x) => x.state !== 'done').length;
    const waiting = open ? `<p class="fine">${open} swap${open === 1 ? '' : 's'} to finish. <button type="button" class="link" data-open-swaps>Open</button></p>` : '';
    if (!dai()) { box.dataset.frame = ''; box.innerHTML = waiting; box.hidden = !waiting; loadSwaps(); return; }
    if (!outOpts().some((x) => x.key === W.out)) { W.out = outOpts()[0].key; W.quote = null; }
    const c = outCoin(), n = typed(), ws = wsym();
    let line = '';
    if (c) {
      const key = `${c.key}:${n}`;
      if (!n) line = 'Enter an amount.';
      else if (W.quote?.key !== key) line = 'Getting a price…';
      else if (W.quote.thin) line = `There is not enough ${c.symbol} in the swap pool for that much right now. Try less, or receive ${ws}.`;
      else if (!W.quote.q) line = `No ${c.symbol} price for this amount right now. Try another amount.`;
      else { const got = Number(W.quote.q) / 10 ** c.decimals, f = (x) => x.toLocaleString('en-US', { maximumFractionDigits: c.symbol === 'ETH' ? 6 : 4 }); line = `Swaps ${formatValue(W.quote.asked)} ${ws} for about ${f(got)} ${c.symbol} (at least ${f(got * 0.995)}). About ${formatValue(W.quote.change, ws === 'wstETH' ? 6 : 4)} ${ws} left over goes to the same address${c.key === 'bold' ? ', plus any USDC left from the first swap' : ''}. Fee ${feeLine() || '…'}, plus 0.1% left in the pool.`; }
    }
    // the chips and the button are drawn once per choice; the price line and the swaps line change in place, so a press on a chip is never lost to a redraw
    // (laid out by the card's own grid: the choice and its price sit above the fee line and the button under it, as on Deposit)
    const frame = `<div class="v2-field out-pick"><span>Receive as</span><div class="out-chips" role="group" aria-label="Receive as">${outOpts().map((x) => `<button type="button" data-out="${x.key}" aria-pressed="${x.key === W.out}"${x.live ? '' : ' disabled title="Coming with its zap"'}>${x.logo ? `<svg aria-hidden="true"><use href="#${x.logo}"/></svg>` : ''}${esc(x.symbol)}</button>`).join('')}</div></div>${c ? `<p class="hint" data-out-line></p><button type="button" class="v2-go out-go" data-out-go>Withdraw as ${esc(c.symbol)}</button>` : ''}<div data-out-wait></div>`;
    if (box.dataset.frame !== frame) { box.dataset.frame = frame; box.innerHTML = frame; }
    loadSwaps();
    const goOutBtn = box.querySelector('[data-out-go]'); if (goOutBtn) goOutBtn.disabled = !!st.busy;
    const lineEl = box.querySelector('[data-out-line]'); if (lineEl && lineEl.textContent !== line) lineEl.textContent = line;
    const waitEl = box.querySelector('[data-out-wait]'); if (waitEl && waitEl.innerHTML !== waiting) waitEl.innerHTML = waiting;
    priceOut();
  }
  async function goOut() {
    if (st.busy) return;   // a second press while the first is being made would be a second withdrawal
    const c = outCoin(), b = binding();
    if (!c || !b) return say('Connect and open your Tacit V2 account first.');
    const n = typed(), to = String(st.recipient || '').trim();
    if (!n) return say('Enter an amount.');
    if (classifyRecipient(to).kind !== 'ethereum' && !PAYS_NAME.test(to)) return say('Enter the Ethereum address (0x…), or the .wei, .gwei or .eth name, that should receive the coin.');
    st.busy = true; ctx.paint();
    let onlyHere = null;   // the escrow of a swap whose details are kept in this browser only
    try {
      const confirm = async (info) => {
        if (info.kind === 'exit-and-call' && info.swap) {
          const f = (raw) => (Number(raw) / 10 ** c.decimals).toLocaleString('en-US', { maximumFractionDigits: c.decimals > 6 ? 6 : 4 }), ws = wsym();
          const coded = (await withCodeNote(info, (a) => rpc('eth_getCode', [a, 'latest']))).codeNote;   // the address runs code: said first (code-note.js)
          return review({ title: `Review withdrawal as ${c.symbol}`, ok: 'Withdraw', rows: [
            ['Withdraw', `${formatValue(BigInt(info.amount))} ${ws}`],
            ['Fee', `${feeLine() || '…'}, from your private balance on top`],
            ['Swapped', `about ${formatValue(BigInt(info.exitProceeds))} ${ws}, after the 0.1% withdrawal fee`],
            ['You get', `at least ${f(info.swap.floor)} ${c.symbol} (quote ${f(info.swap.quoted)})`],
            ['To', info.name ? `${info.name} → ${info.to}` : String(info.to)],
          ], note: `${coded ? `${coded} ` : ''}Once the block lands, press Finish swap in Settings → Swaps. That is a public Ethereum transaction from your connected wallet, and it links your wallet to this withdrawal: to keep them apart, finish it from another wallet. ${ws} the swap does not use goes to the same address${c.key === 'bold' ? ', with any USDC left from the first swap' : ''}. If the swap is not finished within 6 hours, you can refund the ${ws} to that address instead.` });
        }
        return review({ title: 'Review withdrawal', ok: 'Withdraw', rows: [['Withdraw', `${formatValue(BigInt(info.amount))} ${wsym()}`], ['Fee', `${formatValue(BigInt(info.fee))} ${wsym()}`]] });
      };
      const asked = async (x) => { const yes = await publishIntent(x); if (!yes) onlyHere = x.escrow; return yes; };
      const r = await b.exitToStable(n, c.key, to, { kind: 'exit-and-call', confirm, publishIntent: asked, onStage: (s) => { if (s === 'sending') say('Making the proof on this device…'); else if (s === 'accepted') say('Sent to the leader. Waiting for it to take the withdrawal into a block…'); } });
      say(r?.id ? 'Accepted. When its block lands, finish the swap in Settings → Swaps.' : 'Done.');
      W.swapsAt = 0;
    } catch (e) {
      let said = String(e?.message || e);
      // an amount no two of the wallet's notes cover: said in plain words, with what one withdrawal does move
      if (TWO_NOTES.test(said)) { const m = await Promise.resolve(b.sendable?.(st.asset?.id || 3)).catch(() => null); said = twoNotesText(m && BigInt(m.send) > 0n ? formatValue(BigInt(m.send)) : '', wsym()); }
      say(said);
    } finally {
      st.busy = false; ctx.paint(); W.swapsAt = 0; W.swaps = []; loadSwaps(); renderOut();
      // still kept, so the spend may be on its way (even where it ended in an error): the backup file is the other copy
      if (onlyHere) b.intents().then((rows) => rows.some((x) => x.escrow === onlyHere) && b.exportIntents().then(saveSwapsFile)).catch(() => {});
    }
  }
  const DAI_ADDR = '0x6B175474E89094C44Da98b954EedeAC495271d0F';
  async function loadSwaps() {
    const b = binding(); if (!b || typeof b.intents !== 'function' || Date.now() - (W.swapsAt || 0) < 15000) return;
    W.swapsAt = Date.now();
    if (!W.swaps?.length) { W.swapsReading = true; renderSwaps(); }
    try {
      const out = [];
      // every kept swap is read, all at once (one marked done whose escrow still holds funds shows again); the ones that need a press come first, oldest first
      const rows = await b.intents();
      const states = await Promise.all(rows.map((r) => b.intentStatus(r).catch(() => null)));
      rows.forEach((r, i) => {
        const s = states[i];
        if (s?.state === 'done') return;
        out.push({ escrow: r.escrow, note: r.note || 'Swap', dai: BigInt(r.intent.amount) / 10n ** 10n, sym: BigInt(r.intent.asset) === 4n ? 'wstETH' : 'DAI', state: s?.state || 'waiting', at: Number(r.createdAt || 0) });
      });
      const rank = (x) => (x.state === 'refundable' ? 0 : x.state === 'ready' ? 1 : 2);
      W.swaps = out.sort((a, b2) => rank(a) - rank(b2) || a.at - b2.at);
    } catch { /* none */ }
    W.swapsReading = false;
    renderSwaps();
    if (tab === 'withdraw') renderOut();
  }
  function renderSwaps() {
    const el = $('p-swaps'); if (!el) return;
    el.innerHTML = `<div class="swap-tools"><button type="button" class="link" data-swap-tool="recover">Recover swaps</button><button type="button" class="link" data-swap-tool="backup">Back up swaps</button><button type="button" class="link" data-swap-tool="restore">Restore a backup</button></div>` + (W.toolNote ? `<p class="hint swap-note" role="status">${esc(W.toolNote)}</p>` : '') + (W.swaps.length ? `<p class="k">Swaps to finish</p>${W.swaps.map((r) => `<div class="swap-row"><span>${esc(r.note)}, ${esc(formatValue(r.dai))} ${r.sym}: ${r.state === 'ready' ? 'its block has landed' : r.state === 'refundable' ? `time ran out, take the ${r.sym} back` : r.state === 'short' ? 'the escrow holds less than the swap needs' : 'waiting for its block'}</span>${r.state === 'ready' || r.state === 'refundable' ? `<button type="button" class="pill" data-swap="${esc(r.escrow)}" data-act="${r.state === 'ready' ? 'run' : 'refund'}"${st.busy ? ' disabled' : ''}>${r.state === 'ready' ? 'Finish swap' : 'Refund'}</button>` : ''}</div>`).join('')}` : W.swapsReading ? '<p class="hint" role="status">Reading your swaps…</p>' : `<p class="hint">${binding() ? 'No swaps to finish.' : 'Sign in to see your swaps.'} A withdrawal received as another coin waits here for its last step.</p>`);
  }
  function saveSwapsFile(text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = `tacit-v2-swaps-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  // what a swap tool found stays in the swaps panel: the page's status line is shared and the next status would hide it
  const tell = (t) => { W.toolNote = String(t || ''); say(t); renderSwaps(); };
  async function swapTool(act) {
    const b = binding(); if (!b) return tell('Connect and open your Tacit V2 account first.');
    if (st.busy) return tell('Another step is still running. Try again when it is done.');
    try {
      if (act === 'backup') { saveSwapsFile(await b.exportIntents()); return tell('Backup saved. Keep the file: it lets you finish or refund a swap if this browser loses it.'); }
      if (act === 'restore') {
        const pick = document.createElement('input'); pick.type = 'file'; pick.accept = 'application/json,.json';
        pick.onchange = async () => {
          try {
            const text = await pick.files[0].text();
            let o = null; try { o = JSON.parse(text); } catch { /* importIntents says what is wrong with it */ }
            // the file a disconnect saved holds every unfinished record; the swaps panel's own holds swaps
            if (o?.kind === 'tacit-v2-records') { tell(restoreRecords(o.rows) ? 'Restored. The unfinished spends and swaps in the file are back.' : 'Everything in that file is already here.'); st.readAt = 0; ui.refresh(); }
            else { const n = await b.importIntents(text); tell(n ? `Restored ${n} swap${n === 1 ? '' : 's'}.` : 'Those swaps are already here.'); }
            W.swapsAt = 0; loadSwaps();
          } catch (e) { tell(String(e?.message || e)); }
        };
        return pick.click();
      }
      tell('Looking for your swaps on Ethereum…');
      const to = String(st.recipient || '').trim();
      const at = PAYS_NAME.test(to) ? await Promise.resolve(b.resolveName?.(to)).catch(() => null) : to;
      const found = await b.recoverIntents({ addresses: /^0x[0-9a-f]{40}$/i.test(String(at)) ? [at] : [] });
      tell(found.length ? `Found ${found.length} swap${found.length === 1 ? '' : 's'}. Finish or refund ${found.length === 1 ? 'it' : 'them'} below.` : 'No published swaps for this account. To look for swaps paid to another address, type it as the recipient first.');
      W.swapsAt = 0; loadSwaps();
    } catch (e) { tell(String(e?.message || e)); }
  }
  // the swap's details on Ethereum let it be finished or refunded from any browser; publishing is a transaction from the connected account, so it is asked
  const publishIntent = async ({ to }) => review({ title: 'Keep a copy of this swap on Ethereum?', ok: 'Publish', cancel: 'Keep in this browser',
    note: `With its details on Ethereum you can finish or refund this swap from any browser with your wallet alone. It costs one small transaction from your connected account, and that links your account to ${to} in public. Keep in this browser instead saves the details here and in a backup file.` });
  async function runSwap(escrow, act) {
    const b = binding(); if (!b || st.busy) return;
    st.busy = true; renderSwaps();
    try {
      const row = (await b.intents()).find((x) => x.escrow === escrow);
      if (!row) throw new Error('This swap is not kept in this browser. Nothing was sent.');
      say(act === 'refund' ? 'Confirm the refund in your wallet.' : 'Confirm the swap in your wallet.');
      const sent = () => say(act === 'refund' ? 'Refund sent. Waiting for Ethereum to confirm it…' : 'Swap sent. Waiting for Ethereum to confirm it…');
      const r = act === 'refund' ? await b.refundIntent(row.intent, BigInt(row.intent.asset) === 4n ? WSTETH_ADDR : DAI_ADDR, sent) : await b.executeIntent(row.intent, sent);
      // done only once Ethereum has run it; a swap still out is read again from its escrow's balance
      if (r?.outcome === 'mined') await b.intentMark(escrow, 'done');
      say(r?.outcome === 'mined' ? (act === 'refund' ? 'Refunded.' : 'Swapped. Your coin is at the address you named.') : (act === 'refund' ? 'Refund sent. It completes once it confirms.' : 'Swap sent. Your coin arrives once it confirms.'));
      W.swapsAt = 0;
    } catch (e) { say(String(e?.message || e)); } finally { st.busy = false; renderSwaps(); loadSwaps(); }
  }
  OUT.addEventListener('click', (e) => {
    const o = e.target.closest('[data-out]'); if (o && !o.disabled) { W.out = o.dataset.out; W.quote = null; renderOut(); return; }
    if (e.target.closest('[data-out-go]')) return goOut();
    if (e.target.closest('[data-open-swaps]')) return setTab('settings', { open: 'd-swaps' });
    const s = e.target.closest('[data-swap]'); if (s) runSwap(s.dataset.swap, s.dataset.act);
    const t = e.target.closest('[data-swap-tool]'); if (t) swapTool(t.dataset.swapTool);
  });
  $('p-swaps').addEventListener('click', (e) => {
    const s = e.target.closest('[data-swap]'); if (s) runSwap(s.dataset.swap, s.dataset.act);
    const t = e.target.closest('[data-swap-tool]'); if (t) swapTool(t.dataset.swapTool);
  });
  // the wallet's own input handler stores the amount after this one runs: read it on the next tick, so the price line follows the last keystroke
  $('card').addEventListener('input', () => { typedAt = Date.now(); if (tab === 'withdraw') setTimeout(renderOut, 0); });
  $('card').addEventListener('click', (e) => { if (tab === 'withdraw' && e.target.closest('[data-v2-asset]')) setTimeout(renderOut, 0); });

  // ---- leaders -------------------------------------------------------------------------------------------------------------------------------
  const feeText = (f) => {
    if (!f?.assets) return '';
    // as the card says a fee: the coin it costs (`fee` itself is in pool shares)
    return ['ETH', 'DAI'].map((n) => { const a = f.assets.find((x) => x.name === n), send = feeShown(a, 'send'), dep = feeShown(a, 'deposit'); return send == null || dep == null ? '' : `${n} ${formatValue(send, 5)} send · ${formatValue(dep, 5)} deposit`; }).filter(Boolean).join(' · ');
  };
  let seatsRead = null;
  const loadSeats = () => (seatsRead ||= readSeats());
  // Every leader this page knows, on or off (yours, the seats' announced ones, the registry's, the house): an emergency exit may take the
  // frozen state and the witnesses from any of them, since each answer is checked against Ethereum before it is used.
  (globalThis.__tacitV2 ||= {}).exodusSources = async () => {
    await Promise.race([loadSeats(), new Promise((ok) => setTimeout(ok, 8000))]);
    return [...settings.leaders.map((l) => l.url), ...(L.seats?.list || []).map((x) => x.url), ...(L.reg?.leaders || []).filter(publicLeader), HOUSE.url].filter(goodLeader);
  };
  async function readSeats() {
    if (L.seats) return;
    L.seats = { list: [], leader: null, house: null, err: '' };
    try {
      const [ld, hs] = await Promise.all([read(SEATS, SEL.leader), read(SEATS, SEL.house)]);
      L.seats.leader = '0x' + ld.slice(-40); L.seats.house = '0x' + hs.slice(-40);
      const logs = await chain.logs({ address: SEATS, topics: [SEL.endpoint] }, SEATS_BORN);
      const latest = new Map();
      for (const l of logs || []) {
        const d = String(l.data).replace(/^0x/, ''), len = Number(BigInt('0x' + d.slice(64, 128)));
        const url = new TextDecoder().decode(Uint8Array.from(d.slice(128, 128 + len * 2).match(/../g) || [], (x) => parseInt(x, 16)));
        latest.set('0x' + l.topics[1].slice(-40), url);
      }
      for (const [who, url] of latest) { if (!goodLeader(url)) continue; let n = 0n; try { n = num(await read(SEATS, SEL.seatsOf + word(BigInt(who)))); } catch { /* unread */ } if (n > 0n || who === L.seats.house) L.seats.list.push({ who, url: url.replace(/\/+$/, ''), seats: n }); }
    } catch (e) { L.seats.err = String(e?.message || e).slice(0, 80); }
    L.seats.done = true;
    renderLeaders();
  }
  async function check(url) { L.busy[url] = true; renderLeaders(); L.stat[url] = { ...(await probe(url, ctx.leaderFetch)), at: Date.now() }; L.busy[url] = false; renderLeaders(); renderLline(); }
  // ---- Walkaway: the ways out if Tacit goes away, each with where it is and how it stands now
  const WK = { frozen: null };
  async function readFrozen() { try { WK.frozen = num(await read(landing, SEL.frozen)) !== 0n; } catch { WK.frozen = null; } try { renderWalkaway(); } catch { /* drawn when the panel is */ } }
  function renderWalkaway() {
    const el = $('p-walkaway'); if (!el) return;
    const on = settings.leaders.filter((l) => l.on), house = on.some((l) => l.url === HOUSE.url), others = on.length - (house ? 1 : 0);
    const own = settings.own && settings.rpcs.length > 0;
    const row = (title, stat, ok, text, act, label) => `<li class="lrow wk"><div class="wk-h"><div><b>${esc(title)}</b><p class="lstat"${ok ? ' data-ok="1"' : ''}>${esc(stat)}</p></div><button type="button" class="pill" data-wk="${act}">${esc(label)}</button></div><details class="wk-more"><summary>How it works</summary><p class="hint wk-t">${esc(text)}</p></details></li>`;
    paint(el, `<p class="hint">Tacit's servers are never needed to keep your money, or to get it out. Four ways, lightest first.</p><ul class="llist">`
      + row('Send to a different node', `${on.length ? `${on.length} leader${on.length === 1 ? '' : 's'} on` : 'No leader on'} · the house leader is ${house ? 'on' : 'off'}${others > 0 ? ' · you can send without it' : ''}`, others > 0, "Add any leader's address, one on this computer included. A spend goes to every leader you switch on.", 'leaders', 'Leaders')
      + row('Post a spend yourself if leaders are down or won\'t take it', 'Straight from this page to Ethereum', true, 'Press Send or Withdraw as usual. The page proves the spend on your device. If a leader refuses it, it offers to post the spend to Ethereum yourself at once. If no leader answers for about five minutes, it offers the same; so it does an hour after a leader took it and no block did. Block builders must then take it, in order.', 'force', 'Open')
      + row('Emergency exit', WK.frozen == null ? 'Reading the chain…' : WK.frozen ? 'The chain is frozen: the exit is open' : 'The chain is running', WK.frozen === true, 'If a posted spend stays untaken for 30 days, anyone can freeze the chain. Then you commit a payout address, bind it after an hour and take your balance out after a day. The page asks the leaders for the frozen state and checks every answer against Ethereum. If none answers, it rebuilds that state on your device from the chain\'s own block records on Ethereum: slower, and it needs no leader at all.', 'exit', 'Open')
      + row('Your own Ethereum node', own ? 'Yours is first in the list' : "The page's own list is used", own, 'Put your node first and tick "Trust only my own node": the page then reads the chain from nothing else.', 'endpoints', 'Endpoints')
      + '</ul><p class="fine">With no leader, the exit reads every block of the chain from Ethereum (the first read takes a while) and needs your Ethereum endpoints to serve its logs. Anyone can run a leader: <a href="https://github.com/z0r0z/tacit/blob/main/docs/STARFISH-SELF-HOST.md" target="_blank" rel="noopener noreferrer">the guide</a>.</p>');
  }
  $('p-walkaway').addEventListener('click', (e) => {
    const b = e.target.closest('[data-wk]'); if (!b) return;
    const act = b.dataset.wk, soon = (f) => setTimeout(f, 60);
    if (act === 'leaders') { $('d-leaders').open = true; renderLeaders(); soon(() => { const i = $('l-url'); i?.scrollIntoView({ block: 'center', behavior: 'smooth' }); i?.focus({ preventScroll: true }); }); }
    else if (act === 'endpoints') { $('d-endpoints').open = true; soon(() => { const i = $('s-rpcs'); i?.scrollIntoView({ block: 'center', behavior: 'smooth' }); i?.focus({ preventScroll: true }); }); }
    else if (act === 'force') { $('d-force').open = true; loadForce(); soon(() => $('d-force').scrollIntoView({ block: 'start', behavior: 'smooth' })); }
    else if (act === 'exit') {
      // the account, with its emergency exit, is shown with the main tabs: sign in first, go there and open it
      if (!S.key?.v2Root) return void say('Sign in first: the emergency exit is opened from your account.');
      setTab(lastMain); st.recoverOpen = true; ctx.paint();
      soon(() => $('acct').querySelector('details.v2-recover')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    }
  });
  function loadLeaders() { loadSeats(); for (const l of settings.leaders) if (l.on && !L.stat[l.url] && !L.busy[l.url]) check(l.url); renderLeaders(); }
  function renderLeaders() {
    const el = $('p-leaders'); if (tab !== 'settings' && el.dataset.drawn) return;
    el.dataset.drawn = '1';
    const known = new Set(settings.leaders.map((l) => l.url));
    const sugg = [{ url: HOUSE.url, name: HOUSE.name, from: 'Tacit' }, ...(L.reg?.leaders || []).filter(publicLeader).map((url) => ({ url, name: new URL(url).host, from: 'registry' })), ...(L.seats?.list || []).filter((x) => publicLeader(x.url)).map((x) => ({ url: x.url, name: `Seat ${short(x.who)}`, from: x.who === L.seats.house ? 'house seat' : 'seat holder' }))].filter((x, i, a) => !known.has(x.url) && a.findIndex((y) => y.url === x.url) === i);
    const row = (l) => {
      const s = L.stat[l.url];
      const n = (x) => (Number.isSafeInteger(x) ? String(x) : '?');
      const status = L.busy[l.url] ? 'Checking…' : !s ? (l.on ? 'Not checked yet' : 'Off. Not contacted.') : s.online ? `Online · block ${n(s.height)} · ${n(s.pending)} waiting · ${n(s.ms)} ms` : s.error.startsWith('not a Starfish') ? 'Not a Tacit V2 leader' : `No answer (${esc(s.error)})`;
      return `<li class="lrow"><div class="lmain"><label class="sw"><input type="checkbox" data-l-toggle="${esc(l.url)}"${l.on ? ' checked' : ''}><span></span></label><div><b>${esc(l.name)}</b><small class="mono">${esc(l.url)}</small></div></div><p class="lstat" data-ok="${s?.online ? '1' : ''}">${status}</p>${s?.fee ? `<p class="lfee">${esc(feeText(s.fee))}</p>` : ''}<div class="lact"><button type="button" class="link" data-l-check="${esc(l.url)}">Check</button><button type="button" class="link" data-l-del="${esc(l.url)}">Remove</button></div></li>`;
    };
    const lead = !L.seats?.done ? 'Reading who leads…' : L.seats.leader ? `Leading now: ${esc(short(L.seats.leader))}${L.seats.leader.toLowerCase() === L.seats.house?.toLowerCase() ? ' (the house)' : ''}.` : '';
    paint(el, `<h2 class="ph">Leaders</h2><p class="hint">${settings.leaders.some((l) => l.on && l.url === HOUSE.url) ? 'The house leader is on, so you can send right away. ' : 'The house leader is off. '}A spend goes to every leader you switch on, and any of them can put it in a block.</p><ul class="llist">${settings.leaders.map(row).join('') || '<li class="lrow"><p class="hint">No leader is set.</p></li>'}</ul><form id="l-add" class="ladd"><input id="l-url" type="text" aria-label="Address of a leader to add" placeholder="https://leader.example/v2-beta" spellcheck="false" autocomplete="off"><button class="pill" type="submit">Add leader</button></form>${L.addErr ? `<p class="err" role="alert" id="l-err">${esc(L.addErr)}</p>` : ''}${sugg.length ? `<p class="k">Suggestions</p><ul class="llist">${sugg.map((x) => `<li class="lrow"><div class="lmain"><div><b>${esc(x.name)}</b><small class="mono">${esc(x.url)}</small></div></div><p class="lstat">${esc(x.from)}</p><div class="lact"><button type="button" class="pill" data-l-add="${esc(x.url)}" data-l-name="${esc(x.name)}">Add</button></div></li>`).join('')}</ul>` : ''}<p class="fine">${lead} ${L.seats?.err ? `The seats' announcements could not be read (${esc(L.seats.err)}).` : ''}</p><details class="inner"><summary>How leaders and seats work</summary><p>The seats contract (<span class="mono">${SEATS}</span>) says whose turn it is to land the next block. A seat is 1,000 TAC locked there; the house holds standing seats, and a seat holder can announce the address its node takes spends at, which appears under Suggestions. A spend is posted to a leader's node, and this page posts the same signed spend to each leader you have switched on. Between themselves, leaders can be set up to pass spends on to each other. If no leader takes a spend, Settings (Force a spend) posts it to Ethereum.</p></details>`);
  }
  const saveLeaders = () => { saveSettings(settings); settingsShown(); st.readAt = 0; ui.refresh(); try { renderLline(); } catch { /* drawn once the app is up */ } try { renderWalkaway(); } catch { /* drawn with the panel */ } };
  $('p-leaders').addEventListener('click', (e) => {
    const t = e.target.closest('[data-l-toggle]');
    if (t) { const l = settings.leaders.find((x) => x.url === t.dataset.lToggle); if (l) { l.on = t.checked; saveLeaders(); if (l.on) check(l.url); else renderLeaders(); } return; }
    const c = e.target.closest('[data-l-check]'); if (c) return void check(c.dataset.lCheck);
    const d = e.target.closest('[data-l-del]'); if (d) { settings.leaders = settings.leaders.filter((x) => x.url !== d.dataset.lDel); saveLeaders(); return renderLeaders(); }
    const a = e.target.closest('[data-l-add]'); if (a) { settings.leaders = cleanLeaders([...settings.leaders, { url: a.dataset.lAdd, name: a.dataset.lName, on: true }]); saveLeaders(); renderLeaders(); check(a.dataset.lAdd); say(`Added and switched on: ${new URL(a.dataset.lAdd).host}.`); }
  });
  $('p-leaders').addEventListener('submit', (e) => {
    e.preventDefault();
    const u = $('l-url').value.trim().replace(/\/+$/, '');
    const why = leaderRefusal(u, settings.leaders.map((l) => l.url));
    L.addErr = why;
    if (why) { renderLeaders(); $('l-url').value = u; $('l-url').focus(); return; }
    settings.leaders = cleanLeaders([...settings.leaders, { url: u, name: '', on: true }]); saveLeaders(); renderLeaders();
    const host = new URL(u).host;
    say(`Added and switched on: ${host}. Checking that it answers…`);
    check(u).then(() => say(L.stat[u]?.online ? `${host} answers. Your spends now go to it as well.` : `${host} did not answer as a Starfish leader. Switch it off unless you know it is one.`));
  });

  // ---- force ---------------------------------------------------------------------------------------------------------------------------------
  const F = { r: null, at: 0 };
  async function loadForce() {
    if (Date.now() - F.at < 8000) return renderForce();
    F.at = Date.now();
    try {
      const rd = async (sig) => num(await read(landing, SEL[sig]));
      const [height, lastLanded, queued, queueDone, frozen, back, fee] = await Promise.all([rd('height'), rd('lastLanded'), rd('queued'), rd('queueDone'), rd('frozen'), rd('backlogged').catch(() => 0n), rd('forceFeeNow').catch(() => null)]);
      let lead = null; try { lead = '0x' + (await read(SEATS, SEL.leader)).slice(-40); } catch { /* unread */ }
      F.r = { height: Number(height), lastLanded: Number(lastLanded), queued: Number(queued), queueDone: Number(queueDone), frozen: frozen !== 0n, back: back !== 0n, fee, lead, at: Date.now() };
    } catch (e) { F.r = { err: String(e?.message || e).slice(0, 80) }; }
    renderForce();
  }
  function renderForce() {
    const el = $('p-force'); if (tab !== 'settings') return;
    const r = F.r, now = Math.floor(Date.now() / 1000);
    const pend = (st.pending || []).filter((p) => p.status !== 'landed');
    let status = 'Reading the chain…';
    if (r?.err) status = `Ethereum did not answer (${esc(r.err)}). Check your endpoints.`;
    else if (r) {
      const idle = now - r.lastLanded;
      status = r.frozen ? 'The chain is frozen. Use the emergency exit under your private balances.' : idle > LAND_WINDOW ? `No block for ${ago(idle)}. The leader's 20 minutes are up, so anyone may land a block now.` : `Last block ${ago(idle)} ago (block ${r.height}). The leader has ${ago(LAND_WINDOW - idle)} left before anyone may land.`;
    }
    const rows = pend.length ? pend.map((p) => {
      const at = Number(p.acceptedAt || p.createdAt || 0) / (Number(p.acceptedAt || p.createdAt || 0) > 1e12 ? 1000 : 1);
      const a = assetOf(p.asset);
      // a spend no leader took (one refused it, or the page asked for about five minutes and none answered) can be posted now: the card offers it at once.
      // One the page is still asking its leaders about (kept as "unsent", with no error yet) is not ready, and not waiting for a block either.
      const untaken = p.status === 'refused' || (p.status === 'unsent' && !!p.error), trying = p.status === 'unsent' && !p.error;
      const left = untaken ? 0 : at ? at + FORCE_DELAY - now : null;
      const posted = p.forced && p.forcedOutcome !== 'reverted';   // already posted to Ethereum: nothing more to post
      const where = posted ? 'posted to Ethereum' : untaken ? 'no leader took it' : trying ? 'asking your leaders' : 'waiting for a block';
      const stat = posted ? 'A block must now take it.' : trying ? 'The page is asking your leaders. If none answers in about five minutes, you can post it yourself.' : left == null ? 'Waiting' : left > 0 ? `You can post it yourself in ${clock(left)}` : 'Ready to post yourself';
      return `<li class="lrow"><div class="lmain"><div><b>${esc(a.symbol)} ${esc(formatValue(BigInt(p.amount || 0)))}</b><small>${esc(describeSpend(p))} · ${where}</small></div></div><p class="lstat">${stat}</p><div class="lact"><button type="button" class="pill" data-go-send="${esc(p.id)}">Open</button></div></li>`;
    }).join('') : '<li class="lrow"><p class="hint">No spend of yours is waiting for a block.</p></li>';
    paint($('p-force'), `<p class="hint">You can post a spend to Ethereum yourself when leaders are down, or when they are up but refuse or ignore it: at once after a refusal, or after one hour if a leader took it and no block did. Blocks must then take it, in order.</p><div class="fstat"><p>${status}</p>${r && !r.err ? `<p class="fine">Spends posted to Ethereum and waiting: ${r.queued - r.queueDone}${r.back ? ' · one has waited over 1 h 20 min, so anyone may land' : ''}${r.lead ? ` · leading now: ${esc(short(r.lead))}` : ''}</p>` : ''}</div><p class="k">Your spends</p><ul class="llist">${rows}</ul><div class="fgrid"><div><b>1 hour</b><small>then you can post a spend yourself</small></div><div><b>${r?.fee ? fmtEth(r.fee) : '0.001'} ETH</b><small>to post one now (plus gas)</small></div><div><b>20 min</b><small>with no block, then anyone may land</small></div><div><b>30 days</b><small>a posted spend overdue this long can freeze the chain, at the earliest</small></div></div><p class="fine">The emergency exit is the last way out. Once the chain is frozen, each holder's balance is paid out by the contract itself. It starts from "Emergency exit" under your private balances.</p><details class="inner"><summary>How posting a spend works</summary><p>Your wallet makes the proof on this device and posts the spend to Ethereum in one transaction (at least ${MIN_FORCED_LEN.toLocaleString('en-US')} bytes, which a real spend always is). The ETH you pay with it goes to whoever lands the block that takes it; if the chain is ever frozen, it comes back to you. Once a posted spend has waited one hour, blocks must take it. If it has waited 1 hour 20 minutes, anyone may land a block that does. It is public and linked to the Ethereum address that posted it.</p></details>`);
  }
  $('p-force').addEventListener('click', (e) => { const b = e.target.closest('[data-go-send]'); if (b) { setTab('send'); ui.show?.(b.dataset.goSend); document.querySelector('#card .v2-progress-card')?.scrollIntoView({ block: 'nearest' }); } });

  // ---- receive and inbox ---------------------------------------------------------------------------------------------------------------------
  // The deposit address: an Ethereum address of this wallet's own, for coins sent from any wallet or exchange. What arrives there is moved into the
  // private balance through the relay (over the private route, or not at all), or from the connected wallet if asked.
  const BOX_QUOTE = { 1: '/starfish-move/quote-eth', 2: '/starfish-move/quote', 3: '/starfish-move/quote-dai', 4: '/starfish-move/quote-wsteth' };
  const BX = { asset: 1, at: {}, busy: false, note: '' };
  const boxRecord = (id) => { try { const r = JSON.parse(globalThis.localStorage?.getItem(`tacit-v2-box:${R.short}:${id}`)); return r?.v === 1 && r.asset === id ? r : null; } catch { return null; } };
  const boxNote = (t) => { BX.note = String(t || ''); renderReceive(); };
  async function readBox(id) {
    const b = binding(), x = BX.at[id];
    if (!b?.boxHeld || !x) return;
    const h = await b.boxHeld(id, x.address);
    if (BX.at[id] === x) { x.wei = BigInt(h.have); renderReceive(); }
  }
  // addresses made before are shown again, with what waits in them
  // A deposit address is shown only when this account's key makes it: the record kept in this browser (or put back from a file) says which index, and the
  // address is made again from the key and compared. A record that names another address is never shown: what is sent there would not be this account's.
  const NOT_OURS = 'The deposit address kept in this browser is not one this account\u2019s key makes, so it is not shown. Do not send to an address you were given for it.';
  const ownBox = async (r, id) => { try { return !!r && Number.isSafeInteger(r.index) && String(await binding().boxAt(r.index, id)).toLowerCase() === String(r.address).toLowerCase(); } catch { return false; } };
  async function loadBoxes() {
    if (!R.short) return;
    const short = R.short;
    for (const a of V2_ASSETS) {
      const r = boxRecord(a.id);
      if (r && !BX.at[a.id]) {
        const ours = await ownBox(r, a.id);
        if (R.short !== short) return;   // another account was opened meanwhile
        if (ours) { if (!BX.at[a.id]) { BX.at[a.id] = { address: r.address, index: r.index, wei: null }; renderReceive(); } }
        else if (a.id === BX.asset && !BX.note) boxNote(NOT_OURS);
      }
      if (BX.at[a.id]) readBox(a.id).catch(() => {});
    }
  }
  async function showBox() {
    const b = binding(), id = BX.asset;
    if (!b?.newBox || BX.busy) return;
    BX.busy = true; boxNote('');
    try {
      const address = await b.newBox(id), r = boxRecord(id);
      if (!(r?.address === address && await ownBox(r, id))) throw new Error(NOT_OURS);
      BX.at[id] = { address, index: r.index, wei: null };
      readBox(id).catch(() => {});
    } catch (e) { BX.note = String(e?.message || e); } finally { BX.busy = false; renderReceive(); }
  }
  async function completeBox(self) {
    const b = binding(), id = BX.asset, x = BX.at[id];
    if (!b || !x || BX.busy) return;
    BX.busy = true; boxNote('Reading what arrived…');
    try {
      await readBox(id);
      if (!x.wei) return boxNote('Nothing has arrived yet.');
      if (x.index == null) return boxNote('This browser has no record of that address, so it cannot be completed from this page.');
      const r = await completeEthBox({
        w: b, index: x.index, address: x.address, held: x.wei, asset: id, sym: assetOf(id).symbol, self,
        quote: () => relayQuote(BOX_QUOTE[id]), submit: (data, o) => relaySubmit(data, o),
        spend: (info) => reviewSpend(info), confirm: (text) => review({ title: 'Continue?', note: text, ok: 'Continue' }),
        say: boxNote, onStage: (stage, info = {}) => { if (stage === 'warning') boxNote(info.message); },
      });
      boxNote(r?.receipt?.status === 'refused' ? 'The node refused this. Check your balance before trying again.' : 'Sent. It shows under Deposit until its block lands.');
    } catch (e) { boxNote(e?.code === 4001 ? 'Cancelled. Nothing was sent.' : String(e?.message || e)); } finally { BX.busy = false; renderReceive(); readBox(id).catch(() => {}); ui.refresh(); }
  }
  // A deposit address is made from the key and a number, and the number is kept in this browser. A browser that has lost it (cleared storage, another
  // device) hands out the account's first address again, which may not be the one given out before. This looks at the account's first addresses for the
  // coin and, where one holds coins, shows that one: its number is kept again, so Complete works on it.
  const BOX_LOOK = 16;
  async function findBox() {
    const b = binding(), id = BX.asset, short = R.short, sym = assetOf(id).symbol;
    if (!b?.boxAt || !b.boxHeld || !short || BX.busy) return;
    BX.busy = true; boxNote(`Looking at this account\u2019s first ${BOX_LOOK} ${sym} deposit addresses\u2026`);
    try {
      let found = null;
      for (let i = 0; i < BOX_LOOK && !found; i++) {
        const address = String(await b.boxAt(i, id)), have = BigInt((await b.boxHeld(id, address)).have);
        if (R.short !== short || BX.asset !== id) return;   // another account or coin was opened meanwhile
        if (have > 0n) found = { address, index: i, wei: have };
      }
      if (!found) return boxNote(`None of this account\u2019s first ${BOX_LOOK} ${sym} deposit addresses holds ${sym} now.`);
      if (String(BX.at[id]?.address || '').toLowerCase() === found.address.toLowerCase()) { BX.at[id] = found; return boxNote('The address shown is the one that holds coins.'); }
      globalThis.localStorage.setItem(`tacit-v2-box:${short}:${id}`, JSON.stringify({ v: 1, asset: id, index: found.index, address: found.address }));
      BX.at[id] = found;
      boxNote('Coins were found at an earlier deposit address of this account. It is the one shown now.');
    } catch (e) { boxNote(String(e?.message || e)); } finally { BX.busy = false; renderReceive(); }
  }
  function boxSection() {
    if (!R.short) return '';
    const id = BX.asset, a = assetOf(id), x = BX.at[id], b = binding();
    const chips = `<div class="out-chips" role="group" aria-label="Coin to receive">${V2_ASSETS.map((c) => `<button type="button" data-box-asset="${c.id}" aria-pressed="${c.id === id}"><svg aria-hidden="true"><use href="#tk-${c.key}"/></svg>${esc(c.symbol)}</button>`).join('')}</div>`;
    const units = x?.wei ? x.wei / 10_000_000_000n : 0n;
    const f = st.fee?.assets?.find((y) => Number(y.asset) === id), fv = f ? feeShown(f, 'deposit') : null;
    const least = units && fv != null && b?.feeLimit && fv > b.feeLimit(id, units) ? b.feeMinimum(id, fv) : null;
    const body = !x
      ? `<div class="btns"><button type="button" class="pill" data-box-show ${BX.busy ? 'disabled' : ''}>Show my ${esc(a.symbol)} deposit address</button></div>`
      : `<div class="abox"><code id="r-box">${esc(x.address)}</code></div><div class="btns"><button type="button" class="pill" data-box-copy>Copy address</button></div><div class="qr">${qrSvg(x.address, 220, `QR code of your ${a.symbol} deposit address`)}</div>`
        + `<p class="hint">${units ? `<b>${esc(formatValue(units, 6))} ${esc(a.symbol)} arrived.</b>` : `Send ${esc(a.symbol)} on Ethereum to this address. It shows here once it arrives.`}</p>`
        + (least ? `<p class="hint">At this gas price the fee is ${esc(formatValue(fv, 6))} ${esc(a.symbol)} and can be at most 5% of an amount, so completing needs at least ${esc(formatValue(least, 6))} ${esc(a.symbol)} there.</p>` : '')
        + (units ? `<div class="btns"><button type="button" class="pill primary" data-box-go ${BX.busy || least ? 'disabled' : ''}>Complete</button><button type="button" class="link" data-box-self ${BX.busy || least ? 'disabled' : ''}>Complete with my wallet</button></div>` : '');
    return `<p class="k">From any wallet or exchange</p>${chips}${body}${BX.note ? `<p class="fine" role="status">${esc(BX.note)}</p>` : ''}<p class="fine">This is an ordinary Ethereum address, so what arrives there is public. Complete sends it in through a relay, which takes a small tip from it and does not name your Ethereum wallet.</p><p class="fine">The address is made from your key, and this browser keeps which one it gave you. If you were given another one in another browser, or before clearing this one: <button type="button" class="link" data-box-find ${BX.busy ? 'disabled' : ''}>look for ${esc(a.symbol)} at my earlier addresses</button>.</p>`;
  }
  async function loadReceive() {
    const b = binding();
    if (!b || R.whole) { loadBoxes(); return renderReceive(); }
    try {
      R.whole = await b.address(); R.short = await b.shortAddress();
      R.qr = qrSvg(R.short, 220, 'QR code of your short Tacit V2 address');
    } catch (e) { R.err = String(e?.message || e).slice(0, 100); }
    renderReceive();
    loadBoxes();
  }
  const inbox = () => (st.incoming || []).map((x) => ({ id: `${x.id || x.asset}:${x.value}`, a: assetOf(x.asset), v: BigInt(x.value || 0), when: x.acceptedAt || x.createdAt })).filter((x) => x.v > 0n);
  // published from this browser: the short address (and its QR code) can be looked up by a payer only then. Named so that a page whose storage is
  // shared with other local pages keeps it too, sealed with the records (a `tacit-v2-dapp-` key is kept only while the page is open there).
  const publishedKey = () => `tacit-v2-published:${R.short}`;
  const published = () => {
    if (R.publishedNow === R.short) return true;
    try {
      const ls = globalThis.localStorage, open = `tacit-v2-dapp-published:${R.short}`;   // an earlier build's mark: moved over
      if (ls?.getItem(open) === '1') { ls.setItem(publishedKey(), '1'); ls.removeItem(open); }
      return ls?.getItem(publishedKey()) === '1';
    } catch { return false; }
  };
  globalThis.addEventListener?.('tacit:v2-published', (e) => {
    const { taken, of } = e.detail || {};
    if (taken > 0 && taken < of) say(`Published to ${taken} of ${of} leaders. A wallet that asks another one cannot pay your short address yet.`);
  });
  function renderReceive() {
    const el = $('p-receive'); if (tab !== 'receive') return;
    const rows = inbox();
    R.fresh ||= new Set(); for (const x of rows) if (!R.seen.has(x.id)) R.fresh.add(x.id);
    const mine = R.whole ? `<p class="k">Your Tacit V2 address</p><div class="abox"><code id="r-whole">${esc(R.whole)}</code></div><div class="btns"><button type="button" class="pill primary" data-copy="whole">Copy address</button>${R.short && published() ? '<button type="button" class="link" data-copy="short">Copy short address</button>' : ''}</div>${R.short && published() ? `<div class="qr">${R.qr}</div><p class="fine">The QR code holds the short address; the full one is too long for a QR code.</p><p class="fine mono">${esc(R.short)}</p>` : '<p class="fine">A short address and its QR code work once your address is published, under How people pay you.</p>'}` : `<p class="hint">${S.key?.v2Root ? (R.err ? esc(R.err) : 'Reading your address…') : 'Connect and open your Tacit V2 account to see your address.'}</p>`;
    paint(el, `<p class="hint">Share your address. People pay it from Tacit V2, and the payment goes into your private balance.</p>${mine}<details class="inner"><summary>How people pay you</summary><p>Your full address (about 1,254 bytes; it holds your post-quantum ML-KEM key) can be pasted straight into Send. The short address is a 32-byte fingerprint of it. A sender's wallet looks up the full address and checks it matches before paying. Publishing sends your address to the leaders you have switched on, which keep it in their address books: the short address can be paid by a wallet that asks one of them.</p><div class="btns"><button type="button" class="pill" data-publish${R.publishing ? ' disabled' : ''}>Publish my address</button></div></details>${S.key?.v2Root ? boxSection() : ''}${S.key?.v2Root ? `<h3 class="ph2">Incoming</h3>${rows.length ? `<ul class="llist">${rows.map((x) => `<li class="lrow"><div class="lmain"><div><b>${esc(x.a.symbol)} ${esc(formatValue(x.v, 6))}</b><small>Lands with the next block</small></div></div>${!R.fresh?.has(x.id) ? '' : '<span class="new">New</span>'}</li>`).join('')}</ul>` : '<p class="hint">Nothing incoming. Payments a leader has accepted show here until their block lands. Then they are in your private balance.</p>'}` : ''}`);
    for (const x of rows) R.seen.add(x.id);   // "New" stays on what arrived since the last visit for as long as this page is open (R.fresh)
    try { globalThis.localStorage?.setItem('tacit-v2-seen', JSON.stringify([...R.seen].slice(-100))); globalThis.localStorage?.removeItem('tacit-v2-dapp-seen'); } catch { /* not kept */ }
  }
  $('p-receive').addEventListener('click', async (e) => {
    const ba = e.target.closest('[data-box-asset]');
    if (ba) { BX.asset = Number(ba.dataset.boxAsset); BX.note = ''; renderReceive(); if (BX.at[BX.asset]) readBox(BX.asset).catch(() => {}); return; }
    if (e.target.closest('[data-box-show]')) return showBox();
    if (e.target.closest('[data-box-find]')) return findBox();
    if (e.target.closest('[data-box-go]')) return completeBox(false);
    if (e.target.closest('[data-box-self]')) return completeBox(true);
    if (e.target.closest('[data-box-copy]')) { const x = BX.at[BX.asset]; if (x) { try { await navigator.clipboard.writeText(x.address); say('Copied.'); } catch { say('Select the address and copy it.'); } } return; }
    const c = e.target.closest('[data-copy]');
    if (c) { try { await navigator.clipboard.writeText(c.dataset.copy === 'whole' ? R.whole : R.short); say('Copied.'); } catch { say('Select the address and copy it.'); } return; }
    if (e.target.closest('[data-publish]')) {
      const b = binding(); if (!b?.register) return say('Open your Tacit V2 account first.');
      if (!(await review({ title: 'Publish your address?', ok: 'Publish', note: 'Your whole address goes to the leaders you have switched on, which keep a public address book. Then a wallet that asks one of them can pay your short address. It holds your public keys only: no balance and no Ethereum account.' }))) return;
      R.publishing = true; renderReceive();
      try {
        await b.register();
        R.publishedNow = R.short; try { globalThis.localStorage?.setItem(publishedKey(), '1'); } catch { /* said for this visit */ }
        say('Your address is published. Your short address can be paid now.');
      } catch (x) { say(String(x?.message || x)); } finally { R.publishing = false; renderReceive(); }
    }
  });

  // ---- keep the screens in step with the wallet ----------------------------------------------------------------------------------------------
  // ---- a payout the contract could not deliver ----------------------------------------------------------------------------------------------------
  // A withdrawal is paid as its block lands, with a little gas. A receiver that refuses ETH, or needs more gas than that, is not paid then: the contract
  // holds the amount for that address, and its `withdraw` sends it on (anyone may send it; it pays that address). The page says "Landed" either way, so
  // this is where what was held is found and sent on.
  const OW = { addr: '', rows: null, note: '', busy: false };
  function renderOwed() {
    const el = $('p-owed'); if (!el) return;
    const held = OW.rows == null ? '' : OW.rows.length
      ? OW.rows.map((r) => `<div class="swap-row"><span>${esc(formatValue(r.amount / 10_000_000_000n, 8))} ${esc(assetOf(r.asset).symbol)} is held for <span class="mono">${esc(OW.addr)}</span></span><button type="button" class="pill" data-owed="${r.asset}" ${OW.busy ? 'disabled' : ''}>Send it on</button></div>`).join('')
      : `<p class="hint">Nothing is held for <span class="mono">${esc(OW.addr)}</span>. A withdrawal to it that landed was paid.</p>`;
    paint(el, `<p class="hint">A withdrawal is paid the moment its block lands. If the address is a contract that refused ETH, or needed more gas than a payout carries, the Starfish contract holds the amount for that address instead. Check an address here, and send on what is held: it goes to that address only, whoever sends it.</p><form id="o-form" class="ladd"><input id="o-addr" type="text" aria-label="The Ethereum address the withdrawal was sent to" placeholder="0x… the address you withdrew to" spellcheck="false" autocomplete="off" value="${esc(OW.addr || S.address || '')}"><button class="pill" type="submit" ${OW.busy ? 'disabled' : ''}>Check</button></form>${held}${OW.note ? `<p class="fine" role="status">${esc(OW.note)}</p>` : ''}`);
  }
  async function checkOwed() {
    const b = binding(), addr = String($('o-addr')?.value || '').trim();
    if (OW.busy) return;
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) { OW.rows = null; OW.note = 'Enter the Ethereum (0x) address the withdrawal was sent to.'; return renderOwed(); }
    if (!b?.owedTo) { OW.note = 'Connect and open your Tacit V2 account first.'; return renderOwed(); }
    OW.busy = true; OW.addr = addr; OW.note = 'Reading…'; renderOwed();
    try { OW.rows = await b.owedTo(addr); OW.note = ''; } catch (e) { OW.rows = null; OW.note = String(e?.message || e); } finally { OW.busy = false; renderOwed(); }
  }
  async function sendOwed(asset) {
    const b = binding(), r = OW.rows?.find((x) => x.asset === asset);
    if (!b?.collectOwed || !r || OW.busy) return;
    const eth = asset === 1, sym = assetOf(asset).symbol;
    if (!(await review({ title: 'Send it on?', ok: 'Send it on', rows: [['Amount', `${formatValue(r.amount / 10_000_000_000n, 8)} ${sym}`], ['To', OW.addr]], note: `Your wallet pays the Ethereum fee, and the ${sym} goes to that address.${eth ? ' This time the ETH is delivered even if the address refuses it: into a contract that has no way to move ETH out, it stays there for good. Send it on only if that contract can use it.' : ''}` }))) return;
    OW.busy = true; OW.note = 'Confirm in your wallet.'; renderOwed();
    try {
      const done = await b.collectOwed(asset, OW.addr);
      OW.note = done.tx ? `Sent on to ${OW.addr}.` : 'Nothing was held any more: someone sent it on already.';
      // (a look that fails now leaves the list as it was read, less the amount that is no longer held)
      const left = OW.rows.filter((x) => x.asset !== asset);
      OW.rows = await b.owedTo(OW.addr).catch(() => left);
    } catch (e) { OW.note = e?.code === 4001 ? 'Cancelled. Nothing was sent.' : String(e?.message || e); } finally { OW.busy = false; renderOwed(); }
  }
  // ---- a deposit no block took ---------------------------------------------------------------------------------------------------------------------
  // A deposit is two things: the coins, paid to the contract on Ethereum, and the spend a block takes them in with. When no block takes it (no leader had
  // the spend, or the pool's price moved past it), the contract holds the coins until they are taken back, and the take-back needs the deposit's own
  // numbers. This browser keeps them; one that has lost them (cleared storage, another device) finds them again here, from the contract's events.
  const HD = { addr: '', rows: null, note: '', busy: false };
  const day = (sec) => new Date(sec * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  function renderHeld() {
    const el = $('p-held'); if (!el) return;
    const held = HD.rows == null ? '' : HD.rows.length
      ? HD.rows.map((r, n) => `<div class="swap-row"><span>${esc(formatValue(BigInt(r.amount)))} ${esc(assetOf(Number(BigInt(r.asset))).symbol)} deposited ${esc(day(r.madeAt))}, held by the contract. ${r.now ? 'It can be taken back now.' : `A block may still take it. If none does, it can be taken back from ${esc(day(r.reclaimAt))}.`}</span><button type="button" class="pill" data-held="${n}" ${HD.busy || !r.now ? 'disabled' : ''}>Take it back</button></div>`).join('')
      : `<p class="hint">The contract holds no deposit that returns to <span class="mono">${esc(HD.addr)}</span>. One that was made was taken into a block (it is in your private balance) or has been taken back.</p>`;
    paint(el, `<p class="hint">A deposit pays the contract on Ethereum first, and a block then takes it into your private balance. If no block takes it, the contract holds the coins for the wallet that paid, and they can be taken back: at once when the pool's price has moved past the deposit, otherwise from seven days after it was made. This browser shows such a deposit on its own; if its record is gone (cleared storage, another device), look for it here. The coins go back to the wallet that paid, whoever sends the transaction.</p><form id="h-form" class="ladd"><input id="h-addr" type="text" aria-label="The Ethereum address that paid the deposit" placeholder="0x… the wallet that paid the deposit" spellcheck="false" autocomplete="off" value="${esc(HD.addr || S.address || '')}"><button class="pill" type="submit" ${HD.busy ? 'disabled' : ''}>Look</button></form>${held}${HD.note ? `<p class="fine" role="status">${esc(HD.note)}</p>` : ''}`);
  }
  async function checkHeld() {
    const b = binding(), addr = String($('h-addr')?.value || '').trim();
    if (HD.busy) return;
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) { HD.rows = null; HD.note = 'Enter the Ethereum (0x) address of the wallet that paid the deposit.'; return renderHeld(); }
    if (!b?.heldDeposits) { HD.note = 'Connect and open your Tacit V2 account first.'; return renderHeld(); }
    HD.busy = true; HD.addr = addr; HD.note = 'Reading the contract\u2019s deposits on Ethereum. This can take a minute.'; renderHeld();
    try { HD.rows = await b.heldDeposits(addr); HD.note = ''; } catch (e) { HD.rows = null; HD.note = String(e?.message || e); } finally { HD.busy = false; renderHeld(); }
  }
  async function takeHeld(n) {
    const b = binding(), r = HD.rows?.[n];
    if (!b?.takeBackDeposit || !r || HD.busy) return;
    const sym = assetOf(Number(BigInt(r.asset))).symbol;
    if (!(await review({ title: 'Take the deposit back?', ok: 'Take it back', rows: [['Amount', `${formatValue(BigInt(r.amount))} ${sym}`], ['Back to', r.refund]], note: `Your wallet pays the Ethereum fee, and the ${sym} goes back to that address. A deposit that is taken back is not in your private balance.` }))) return;
    HD.busy = true; HD.note = 'Confirm in your wallet.'; renderHeld();
    try {
      const done = await b.takeBackDeposit(r);
      HD.note = done.outcome === 'mined' ? `Taken back: ${formatValue(BigInt(r.amount))} ${sym} went to ${r.refund}.` : 'Sent. Ethereum has not confirmed it yet: look again in a minute.';
      // (a look that fails now leaves the list as it was read, less the deposit Ethereum has just given back)
      const left = done.outcome === 'mined' ? HD.rows.filter((x) => x !== r) : HD.rows;
      HD.rows = await b.heldDeposits(HD.addr).catch(() => left);
    } catch (e) { HD.note = e?.code === 4001 ? 'Cancelled. Nothing was sent.' : String(e?.message || e); } finally { HD.busy = false; renderHeld(); }
  }
  $('p-held')?.addEventListener('submit', (e) => { if (e.target.id === 'h-form') { e.preventDefault(); checkHeld(); } });
  $('p-held')?.addEventListener('click', (e) => { const b = e.target.closest('[data-held]'); if (b) takeHeld(Number(b.dataset.held)); });
  $('d-held')?.addEventListener('toggle', () => { if ($('d-held').open) renderHeld(); });
  $('p-owed')?.addEventListener('submit', (e) => { if (e.target.id === 'o-form') { e.preventDefault(); checkOwed(); } });
  $('p-owed')?.addEventListener('click', (e) => { const b = e.target.closest('[data-owed]'); if (b) sendOwed(Number(b.dataset.owed)); });
  $('d-owed')?.addEventListener('toggle', () => { if ($('d-owed').open) renderOwed(); });

  function renderAll() { renderOut(); if (tab === 'settings') for (const f of [renderSwaps, renderLeaders, renderForce, renderOwed, renderHeld]) { try { f(); } catch (e) { console.warn('settings panel', e); } } if (tab === 'receive') renderReceive(); }
  setInterval(() => { if (document.hidden) return; renderLline(); if (tab === 'settings') { F.at = 0; loadForce(); } if (tab === 'withdraw' || tab === 'settings') loadSwaps(); if (tab === 'receive') loadBoxes(); if (tab === 'settings') for (const l of settings.leaders) if (l.on) check(l.url); }, 30000);
  setInterval(() => { if (!document.hidden && tab === 'settings' && $('d-force').open) renderForce(); }, 1000);
  setInterval(() => { if (!document.hidden) verify(); }, 300000);
  let lastKey = null;
  // (keyed on the account itself: what was read for one account is never shown under another)
  const sync = () => { const k = S.key?.v2Root || null; $('p-activity')?.classList.toggle('closed', !k); document.body.dataset.open = k ? '1' : ''; if (k !== lastKey) { lastKey = k; R.whole = R.short = R.fresh = R.publishedNow = R.err = null; R.qr = ''; R.seen = new Set(); readSeen(); BX.at = {}; BX.note = ''; BX.asset = 1; W.swapsAt = 0; W.swaps = []; if (tab === 'receive') loadReceive(); } if (tab === 'withdraw') { renderOut(); loadSwaps(); } if (tab === 'receive') renderReceive(); };
  // Fees and spends come from a leader. With none switched on the card would blame "the node": say what is true, and give a one-click way to switch the house leader on.
  const NEUTRAL = 'Fees come from a leader. Turn one on.';
  const leaderOn = () => settings.leaders.find((l) => l.on);
  function renderLline() {
    const el = $('lline'); if (!el) return;
    // green only when the leader answered in the last two minutes; grey while it is being asked; red when it did not answer
    const ons = settings.leaders.filter((l) => l.on), on = ons[0], s = on && L.stat[on.url];
    if (on && !L.busy[on.url] && (!s || Date.now() - (s.at || 0) > 120000)) check(on.url);
    const ok = !s ? 2 : s.online ? 1 : 0;
    const name = on ? (on.url === HOUSE.url ? 'House' : on.name || new URL(on.url).host) : '';
    const html = on
      ? `<button type="button" class="lbtn" data-lline="tab" title="${esc(new URL(on.url).host)}: ${ok === 1 ? 'answering' : ok === 2 ? 'checking' : 'not answering'}. Open the leader settings."><i class="dot" data-ok="${ok}"></i><span>${name === 'House' ? 'House leader' : `Leader: ${esc(name)}`}${ons.length > 1 ? ` +${ons.length - 1}` : ''}${ok === 0 ? ' · not answering' : ''}</span></button>`
      : `<i class="dot" data-ok="off" title="No leader switched on"></i><span>No leader on</span><span class="sep" aria-hidden="true">·</span><button type="button" class="link" data-lline="house">Use the house leader</button><span class="sep" aria-hidden="true">·</span><button type="button" class="link" data-lline="tab">Change</button>`;
    if (el.dataset.k !== html) { el.dataset.k = html; el.innerHTML = html; }
  }

  $('lline').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lline]'); if (!b) return;
    if (b.dataset.lline === 'house') {
      let h = settings.leaders.find((l) => l.url === HOUSE.url);
      if (!h) { settings.leaders = cleanLeaders([...settings.leaders, { url: HOUSE.url, name: HOUSE.name, on: true }]); h = settings.leaders.find((l) => l.url === HOUSE.url); }
      h.on = true; saveLeaders(); check(h.url);
    } else if (b.dataset.lline === 'tab') { setTab('settings', { open: 'd-leaders' }); return; }
    else { for (const l of settings.leaders) l.on = false; saveLeaders(); }
    renderLline();
  });
  // ---- what the pool holds of each asset (the same reads as the main Starfish page's tracker: inChain(asset) and caps()) and what that is worth, asked of the
  // endpoints at the block the badge pinned and used only when they agree. Each coin tile shows the amount and its dollar value, no cap and no bar.
  // Prices, all on chain: ETH from Chainlink ETH/USD, wstETH as ETH times stEthPerToken(), DAI at $1, TAC from the Precision pool's spot as the main site reads it.
  const TVL = { at: 0, rows: null, busy: false, usd: null };
  const U64_MAX = (1n << 64n) - 1n;
  const PRICE = { chainlink: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', wsteth: '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', precision: '0x0155358241411dB868BA714aE7c83A27087e3D6E' };
  // 9,999 then 10k .. 999.9k, then 1M (never "1,000k") .. 999.9M, then 1B: a unit is taken as soon as the number would round up into it
  const shortNum = (t, dollar = false) => {
    const f = (x, d) => x.toLocaleString('en-US', { maximumFractionDigits: d });
    const s = t >= 999.95e6 ? `${f(t / 1e9, 1)}B` : t >= 999.95e3 ? `${f(t / 1e6, 1)}M` : t >= 9999.5 ? `${f(t / 1e3, 1)}k` : f(t, dollar ? 0 : t >= 100 ? 1 : t >= 1 ? 2 : 4);
    return dollar ? `$${s}` : s;
  };
  const units = (u) => Number(u) / 1e8;
  const wordAt = (hex, i) => BigInt('0x' + (String(hex).slice(2 + 64 * i, 2 + 64 * (i + 1)) || '0'));
  async function loadPrices(tag, q) {
    const ask = (to, data) => crossRead(endpoints(), 'eth_call', [{ to, data }, tag]);
    const [cl, st, pp] = await Promise.all([ask(PRICE.chainlink, '0xfeaf968c'), ask(PRICE.wsteth, '0x035faf82'), ask(PRICE.precision, '0x2af1f249')]);
    const ok = (g) => g?.result && g.result.length > 2 && g.agree >= q;
    // a Chainlink answer older than six hours is not used
    const eth = ok(cl) && wordAt(cl.result, 1) > 0n && Number(wordAt(cl.result, 3)) > Date.now() / 1000 - 6 * 3600 ? Number(wordAt(cl.result, 1)) / 1e8 : null;
    const perWst = ok(st) ? Number(wordAt(st.result, 0)) / 1e18 : null;
    const root = ok(pp) ? Number(wordAt(pp.result, 0)) / 1e18 : 0;
    return [eth, eth && root > 0 ? eth / (root * root) : null, 1, eth && perWst ? eth * perWst : null];
  }
  // (asked as soon as the chain reader has agreed on an Ethereum block to read at, which is seconds before the blocks' logs are in: these figures stand on
  // their own agreement, not on the badge)
  async function loadTvl(pin = chain.pin?.()) {
    if (TVL.busy || !pin?.pinned || Date.now() - TVL.at < 120000) return;
    TVL.busy = true;
    try {
      const q = pin.quorum || 2, tag = '0x' + pin.pinned.toString(16), core = V2_CONTRACTS.chain, ask = (data) => crossRead(endpoints(), 'eth_call', [{ to: core, data }, tag]);
      const [got, usd] = await Promise.all([Promise.all([ask(callData(SIG.caps)), ...[1, 2, 3, 4].map((a) => ask(callData(SIG.inChain, a)))]), loadPrices(tag, q).catch(() => [null, null, 1, null])]);
      if (got.some((g) => !g.result || g.agree < q)) return;
      const caps = capsFrom(got[0].result);
      TVL.rows = [0, 1, 2, 3].map((i) => ({ held: BigInt(got[i + 1].result), cap: caps[i], usd: usd[i] == null ? null : units(BigInt(got[i + 1].result)) * usd[i] }));
      TVL.px = usd; TVL.at = Date.now(); TVL.pinned = pin.pinned; drawTvl(); drawAcct();
    } catch { /* shown again at the next read */ } finally { TVL.busy = false; }
  }
  const child = (b, tag, cls) => { let el = b.querySelector(`${tag}.${cls}`); if (!el) { el = document.createElement(tag); el.className = cls; b.append(el); } return el; };
  const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
  const setAttr = (el, k, v) => { if (v == null) { if (el.hasAttribute(k)) el.removeAttribute(k); } else if (el.getAttribute(k) !== v) el.setAttribute(k, v); };
  function drawTvl() {
    if (!TVL.rows) return;
    for (const b of $('card').querySelectorAll('[data-v2-asset]')) {
      const i = ['eth', 'tac', 'dai', 'wsteth'].indexOf(b.dataset.v2Asset); if (i < 0) continue;
      const { held, cap, usd } = TVL.rows[i], sym = V2_ASSETS[i]?.symbol || '', capped = cap !== U64_MAX && cap > 0n;
      b.classList.add('has-tvl');
      setText(child(b, 'small', 'tvl'), shortNum(units(held)));
      const u = child(b, 'small', 'tvl-usd'); setText(u, usd == null ? '' : shortNum(usd, true)); u.hidden = usd == null;
      const title = `In the pool: ${fmtUnits(held, 4)} ${sym}${usd == null ? '' : ` (about ${shortNum(usd, true)})`}${capped ? `, cap ${fmtUnits(cap, 4)} ${sym}` : ''}, read from Ethereum at block ${TVL.pinned.toLocaleString('en-US')}.`;
      if (b.title !== title) b.title = title;
    }
    // beside the badge: the whole pool in dollars, only when every asset has a price
    const all = TVL.rows.every((x) => x.usd != null), sum = TVL.rows.reduce((a, x) => a + (x.usd || 0), 0), pool = $('pool');
    if (pool) {
      const html = all ? `<b>${shortNum(sum, true)}</b> in the pool` : '';
      if (pool.dataset.k !== html) { pool.dataset.k = html; pool.innerHTML = html; }
      pool.hidden = !all;
      setAttr(pool, 'title', all ? `About ${shortNum(sum, true)} of ETH, TAC, DAI and wstETH is held in Tacit V2, at prices read from Ethereum at block ${TVL.pinned.toLocaleString('en-US')}.` : null);
    }
  }
  // ---- the account: what each private balance is worth, and the sum, at the same on-chain prices as the pool figures (a zero balance is set back) ----
  function drawAcct() {
    const host = $('acct').querySelector('#v2-account'); if (!host || host.hidden) return;
    const head = host.querySelector('.v2-account-head'), rows = host.querySelectorAll('.v2-account-list > li'); if (!head || rows.length !== V2_ASSETS.length) return;
    // (a scan a stretch at a time: how far it is, once it has lasted an eighth of a second; a shorter one would only flash)
    { let bar = head.querySelector('.acct-scan');
      if (!step || Date.now() - step.from < 120) bar?.remove();
      else {
        if (!bar) { bar = document.createElement('div'); bar.className = 'acct-scan'; bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Reading your notes'); bar.setAttribute('aria-valuemin', '0'); bar.append(document.createElement('i')); head.append(bar); }
        setAttr(bar, 'aria-valuemax', String(step.of)); setAttr(bar, 'aria-valuenow', String(step.height));
        setAttr(bar, 'title', `Reading your notes: block ${step.height.toLocaleString('en-US')} of ${step.of.toLocaleString('en-US')}`);
        const at = `${Math.max(2, Math.min(100, Math.round(1000 * step.height / step.of) / 10))}%`; if (bar.firstChild.style.width !== at) bar.firstChild.style.width = at;
      } }
    const w = worth(st.balances, TVL.px, V2_ASSETS.map((a) => a.id));
    rows.forEach((li, i) => {
      const value = li.querySelector('.v2-account-value'), r = w.rows[i]; if (!value) return;
      setAttr(li, 'data-zero', r.zero ? '' : null);
      { const tn = value.firstChild; if (tn?.nodeType === 3) { const g = grouped(tn.nodeValue); if (g !== tn.nodeValue) tn.nodeValue = g; } }
      let u = value.querySelector('small.usd');
      if (r.usd == null || r.usd < 0.005) { u?.remove(); return; }
      if (!u) { u = document.createElement('small'); u.className = 'usd'; value.append(u); }
      setText(u, money(r.usd));
    });
    let t = head.querySelector('.acct-total');
    if (w.total == null || w.total < 0.005) { t?.remove(); return; }
    if (!t) { t = document.createElement('p'); t.className = 'acct-total'; (head.querySelector('[data-v2-refresh]') || head.lastElementChild).before(t); }
    setText(t, `≈ ${money(w.total)}`);
    setAttr(t, 'title', `About ${money(w.total)} in all, at prices read from Ethereum at block ${TVL.pinned.toLocaleString('en-US')}: ETH from Chainlink, wstETH at Lido's rate, DAI at $1, TAC from its exchange pool.`);
  }
  { let busy = false; new MutationObserver(() => { if (busy) return; busy = true; try { drawAcct(); } finally { busy = false; } }).observe($('acct'), { childList: true, subtree: true, characterData: true }); }
  // signed out, a second way in under the sign-in button: a 24-word recovery phrase instead of a wallet signature
  const phraseLink = () => {
    const card = $('card'), go = card.querySelector('[data-v2-go]'), open = globalThis.__tacitV2?.isOpen?.();
    let a = card.querySelector('.phrase-alt');
    if (open || !go || !globalThis.__tacitV2?.openPhrase) { a?.remove(); return; }
    if (a && a.previousElementSibling === go) return;
    if (!a) {
      a = document.createElement('button'); a.type = 'button'; a.className = 'link phrase-alt'; a.textContent = 'Use a recovery phrase instead';
      a.addEventListener('click', () => globalThis.__tacitV2.openPhrase());
    }
    go.after(a);
  };
  const after = () => {
    phraseLink();
    { const fee = $('card').querySelector('.v2-fee'); if (fee && OUT.nextElementSibling !== fee) fee.before(OUT); }
    drawTvl();
    renderLline();
    if (leaderOn()) return;
    const w = document.createTreeWalker($('card'), NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (/The (node|leader) did not answer|No leader is on/.test(n.nodeValue)) n.nodeValue = '';   // the line above the card says it once
  };
  // the card draws itself again on its own timers: keep the line true whenever it does
  { const card = $('card'); let busy = false; const mo = new MutationObserver(() => { if (busy) return; busy = true; try { after(); } finally { busy = false; } }); mo.observe(card, { childList: true, subtree: true, characterData: true }); }
  settingsShown();
  setTab(location.hash.slice(1) || 'deposit', { push: false });
  setTimeout(verify, 800);
  loadRegistry();
  loadTvl();
  return { sync, after, setScriptHash: (h) => { $("s-hash").textContent = h; }, verify, setTab, reorg, pinned: loadTvl, busy: () => !!st.busy };
}
