// Govern tab — off-chain TAC governance (Snapshot-style, advisory → multisig).
//
// TAC holders create proposals and vote until a deadline; results are advisory
// inputs the admin/multisig acts on (Collateral Engine admin/ownership, spec
// amendments, parameters, treasury). HYBRID weight:
//
//   • Private (Bitcoin/confidential holders) — a Bulletproofs+ THRESHOLD proof:
//     prove your TAC sum clears a tier (≥1 / ≥10 / ≥100 … TAC) WITHOUT
//     revealing the exact balance. The proven tier floor is what's counted.
//   • Public (Ethereum holders) — a transparent canonical-TAC-ERC20 balanceOf
//     authorised by a wallet signature; the exact balance is counted.
//
// All proposal/vote state is pinned to IPFS + indexed in the worker KV. This
// module is pure UI + orchestration; every signed/hashed input is produced by
// governanceApi() in tacit.js so the worker can verify it. Styling uses the
// scoped #tab-govern classes (index.html) so it matches tacit's ink-on-paper
// design tokens and theme.
//
// One exception to "everything goes through governanceApi()": the proposer-name lookup below. It reads
// mainnet directly (secp + confidential-names.js) rather than adding to tacit.js, because it is read-only,
// cosmetic (a label, never a vote or a fund movement) and self-contained — keeping it here means this one
// file deploys standalone (a plain fetched ES module, no bundle/cache-bust step), same as every other fix
// this module has shipped on its own.

import { secp, keccak_256, bytesToHex } from './vendor/tacit-deps.min.js';
import { makeConfidentialNames, makeMainnetCall } from './confidential-names.js';

const el = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// A proposal's Ethereum address, derived from its (compressed, secp256k1) proposer_pubkey — the same key as
// the Bitcoin/Tacit wallet, address-derived the standard Ethereum way. Pure and offline.
function ethAddressFromCompressedPubHex(pubHex) {
  // a proposal opened from an Ethereum wallet (the /govern/ page) records the address itself
  if (/^0x[0-9a-fA-F]{40}$/.test(String(pubHex || ''))) return String(pubHex).toLowerCase();
  try {
    const pt = secp.ProjectivePoint.fromHex(String(pubHex || '').replace(/^0x/, ''));
    return '0x' + bytesToHex(keccak_256(pt.toRawBytes(false).slice(1)).slice(12));
  } catch { return null; }
}
// Cached per address for the page's lifetime: a wallet's WNS/GNS/ENS primary name doesn't change mid-session,
// and the alternative — re-querying mainnet on every list re-render, e.g. this tab's 30s countdown tick —
// is wasted traffic.
let _namesApi = null;
const _primaryNameCache = new Map(); // address -> Promise<{name, source} | null>
function primaryNameFor(address) {
  const a = String(address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) return Promise.resolve(null);
  if (_primaryNameCache.has(a)) return _primaryNameCache.get(a);
  _namesApi = _namesApi || makeConfidentialNames({ call: makeMainnetCall(), secp, keccak256: keccak_256 });
  const p = _namesApi.primaryName(a).catch(() => null);
  _primaryNameCache.set(a, p);
  return p;
}

const CAT_LABEL = {
  'collateral-engine': 'Collateral Engine',
  'spec-amendment': 'Spec Amendment',
  'parameter': 'Parameter',
  'treasury': 'Treasury',
  'general': 'General',
};

function fmtTac(baseStr) {
  let v = 0n; try { v = BigInt(baseStr || '0'); } catch {}
  const whole = v / 100000000n;
  const frac = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${w}.${frac}` : w;
}
function fmtCountdown(endsAt) {
  const s = endsAt - Math.floor(Date.now() / 1000);
  if (s <= 0) return 'ended';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h left`;
  if (h > 0) return `${h}h ${m}m left`;
  return `${m}m left`;
}
function tierLabel(gov, tierBig) { return `${(tierBig / gov.tacBase).toString()} TAC`; }
function catBadge(cat) { return `<span class="gov-badge">${esc(CAT_LABEL[cat] || cat)}</span>`; }
function leadingChoice(p) {
  const totals = (p.tally?.totals || []).map((x) => { try { return BigInt(x); } catch { return 0n; } });
  const total = totals.reduce((a, b) => a + b, 0n);
  if (total === 0n) return null;
  let bi = 0, bw = -1n;
  totals.forEach((w, i) => { if (w > bw) { bw = w; bi = i; } });
  return { label: p.choices[bi], pct: Number((bw * 1000n) / total) / 10 };
}

// ---- module state ----------------------------------------------------------
let _gov = null, _wallet = null, _view = { mode: 'list', filter: 'active', id: null };
let _tacBalance = null;            // cached BigInt | null
let _timer = null;

export async function renderGovernTab(wallet, gov) {
  _wallet = wallet; _gov = gov;
  const body = el('govern-body');
  if (!body) return;
  if (_timer) { clearInterval(_timer); _timer = null; }
  if (_view.mode === 'detail' && _view.id) return renderDetail(body);
  if (_view.mode === 'create') return renderCreate(body);
  if (_view.mode === 'protocol') return renderProtocol(body);
  return renderList(body);
}

// ============================ LIST ==========================================
async function renderList(body) {
  body.innerHTML = `
    <div class="note-concept" style="margin-bottom:14px;"><b>TAC governance.</b> Holders oversee what the ops
      multisig controls: CollateralEngine and FarmManager parameters, the treasury and reserve, and pool succession.
      Vote with TAC held on <b>Bitcoin</b> by proving a balance tier, which keeps your exact balance hidden, or
      with public TAC in a connected <b>Ethereum</b> wallet, where the exact balance counts.
      Weight is taken at a snapshot when a proposal opens, so TAC moved afterwards cannot vote twice. Results are
      advisory; the multisig carries them out. See <b>Protocol</b> for everything under its control.</div>
    <div class="gov-toolbar">
      <div id="gov-filters" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
      <span style="flex:1;"></span>
      <button id="gov-protocol-btn" class="btn">Protocol</button>
      <button id="gov-new-btn" class="btn">+ New proposal</button>
    </div>
    <div id="gov-list" class="muted" style="font-size:12px;">Loading proposals…</div>`;

  const filters = el('gov-filters');
  [['active', 'Active'], ['ended', 'Awaiting tally'], ['closed', 'Closed'], ['', 'All']].forEach(([k, lbl]) => {
    const b = document.createElement('button');
    b.className = 'gov-chip' + (_view.filter === k ? ' is-active' : '');
    b.textContent = lbl;
    b.onclick = () => { _view.filter = k; renderGovernTab(_wallet, _gov); };
    filters.appendChild(b);
  });
  el('gov-new-btn').onclick = () => { _view.mode = 'create'; _view.prefill = null; renderGovernTab(_wallet, _gov); };
  el('gov-protocol-btn').onclick = () => { _view.mode = 'protocol'; renderGovernTab(_wallet, _gov); };

  let proposals;
  try { proposals = await _gov.listProposals(_view.filter || undefined); }
  catch (e) { el('gov-list').innerHTML = `<div class="gov-err">Could not load proposals: ${esc(e.message)}</div>`; return; }

  const wrap = el('gov-list');
  if (!wrap) return;
  if (!proposals.length) {
    wrap.innerHTML = `<div style="line-height:1.7;">No ${esc(_view.filter || '')} proposals yet.
      ${_gov.walletReady() ? 'Be the first — <b>+ New proposal</b> (≥100 TAC to open one).' : 'Unlock a wallet to participate.'}</div>`;
    return;
  }
  wrap.innerHTML = proposals.map((p) => proposalCard(p)).join('');
  proposals.forEach((p) => {
    const card = el('gov-card-' + p.id);
    if (card) card.onclick = () => { _view.mode = 'detail'; _view.id = p.id; renderGovernTab(_wallet, _gov); };
  });
  _timer = setInterval(() => {
    proposals.forEach((p) => { const c = el('gov-cd-' + p.id); if (c) c.textContent = fmtCountdown(p.voting_ends_at); });
  }, 30000);
}

function proposalCard(p) {
  const totalW = p.tally?.total_weight || '0';
  const lead = leadingChoice(p);
  const statusTxt = p.status === 'active' ? fmtCountdown(p.voting_ends_at) : (p.status === 'closed' ? 'finalized' : 'awaiting tally');
  return `<div id="gov-card-${p.id}" class="gov-card">
    <div class="gov-card-top">
      ${catBadge(p.category)}
      <span class="gov-status ${p.status}">${esc(p.status)}</span>
      <span style="flex:1;"></span>
      <span id="gov-cd-${p.id}" style="font-size:11px;color:var(--ink-mid);">${esc(statusTxt)}</span>
    </div>
    <div class="gov-ctitle">${esc(p.title)}</div>
    <div class="gov-meta">
      <span>${p.tally?.voters || 0} voter${(p.tally?.voters || 0) === 1 ? '' : 's'}</span>
      <span>${fmtTac(totalW)} TAC</span>
      ${lead ? `<span>leading: <b>${esc(lead.label)}</b> · ${lead.pct}%</span>` : ''}
      ${p.result?.passed ? `<span class="gov-ok" style="font-weight:600;">✓ passed${p.execution ? ' · executed' : ''}</span>` : (p.status === 'closed' ? '<span style="color:var(--red-warn);">did not pass</span>' : '')}
    </div>
  </div>`;
}

// ============================ DETAIL ========================================
async function renderDetail(body) {
  body.innerHTML = `<div style="margin-bottom:12px;"><a id="gov-back" class="gov-link">← All proposals</a></div>
    <div id="gov-detail" class="muted" style="font-size:12px;">Loading…</div>`;
  el('gov-back').onclick = () => { _view.mode = 'list'; _view.id = null; renderGovernTab(_wallet, _gov); };

  let p;
  try { p = await _gov.getProposal(_view.id, true); }
  catch (e) { el('gov-detail').innerHTML = `<div class="gov-err">Could not load: ${esc(e.message)}</div>`; return; }
  const d = el('gov-detail'); if (!d) return;

  const totals = (p.tally?.totals || []).map((x) => { try { return BigInt(x); } catch { return 0n; } });
  const total = totals.reduce((a, b) => a + b, 0n);
  const quorum = (() => { try { return BigInt(p.quorum || '0'); } catch { return 0n; } })();
  const quorumPct = quorum > 0n ? Math.min(100, Number((total * 100n) / quorum)) : null;

  d.innerHTML = `
    <div class="gov-card-top" style="margin-bottom:10px;">
      ${catBadge(p.category)}
      <span class="gov-status ${p.status}">${esc(p.status)}</span>
      <span style="flex:1;"></span>
      <span style="font-size:11px;color:var(--ink-mid);">${p.status === 'active' ? fmtCountdown(p.voting_ends_at) : new Date(p.voting_ends_at * 1000).toLocaleString()}</span>
    </div>
    <h3 style="margin:0 0 10px;font-size:18px;line-height:1.25;">${esc(p.title)}</h3>
    <div style="font-size:13px;line-height:1.65;white-space:pre-wrap;margin-bottom:16px;">${esc(p.body)}</div>
    ${p.exec_target || p.exec_note ? `<div class="gov-soft" style="margin-bottom:16px;">
      <b>${p.exec_target ? 'Execution target:' : 'Execution:'}</b> ${esc(p.exec_target || 'no on-chain action')}${p.exec_note ? `<br>${esc(p.exec_note)}` : ''}</div>` : ''}

    <div style="margin-bottom:18px;">${resultsHtml(p, totals, total)}</div>

    ${quorum > 0n ? `<div style="margin-bottom:18px;">
      <div style="font-size:11px;color:var(--ink-mid);margin-bottom:5px;">Quorum: ${fmtTac(total.toString())} / ${fmtTac(quorum.toString())} TAC ${quorumPct >= 100 ? '· met ✓' : `· ${quorumPct}%`}</div>
      <div class="gov-track"><div class="gov-fill ${quorumPct >= 100 ? 'win' : ''}" style="width:${quorumPct}%;"></div></div>
    </div>` : ''}

    <div class="gov-meta" style="margin-bottom:16px;">
      ${p.proposer_pubkey ? `<span id="gov-proposer"></span>` : ''}
      <span>${p.tally?.voters || 0} voters</span>
      <span>${p.tally?.private_voters || 0} private 🔒</span>
      <span>${p.tally?.public_voters || 0} public</span>
      ${p.snapshot_height ? `<span>snapshot: Bitcoin block ${esc(p.snapshot_height)}${p.eth_snapshot_block ? ` · Ethereum block ${esc(p.eth_snapshot_block)}` : ''}</span>` : ''}
      ${p.cid ? `<a href="https://ipfs.filebase.io/ipfs/${esc(p.cid)}" target="_blank" rel="noopener" class="gov-link">proposal on IPFS ↗</a>` : ''}
      ${p.result_cid ? `<a href="https://ipfs.filebase.io/ipfs/${esc(p.result_cid)}" target="_blank" rel="noopener" class="gov-link">result snapshot ↗</a>` : ''}
    </div>

    <div id="gov-vote-zone"></div>`;

  renderProposer(p);
  renderVoteZone(p);
}

// Shows the proposer's Ethereum address immediately (pure, offline), then upgrades in place to their
// WNS/GNS/ENS primary name if mainnet says they've set one pointing back at that address. Best-effort: a
// mainnet RPC hiccup or an unset name just leaves the address showing, never blocks or errors the page.
function renderProposer(p) {
  const slot = el('gov-proposer');
  if (!slot) return;
  const addr = ethAddressFromCompressedPubHex(p.proposer_pubkey);
  if (!addr) { slot.remove(); return; }
  slot.innerHTML = `proposed by ${addrLink(addr)}`;
  primaryNameFor(addr).then((r) => {
    const s = el('gov-proposer'); // re-query: the detail view may have navigated away by the time this resolves
    if (s && r && r.name) s.innerHTML = `proposed by <b>${esc(r.name)}</b> (${addrLink(addr)})`;
  }).catch(() => {});
}

function resultsHtml(p, totals, total) {
  return p.choices.map((c, i) => {
    const w = totals[i] || 0n;
    const pct = total > 0n ? Number((w * 1000n) / total) / 10 : 0;
    const win = p.result && p.result.winner === i;
    return `<div style="margin-bottom:10px;">
      <div class="gov-row">
        <span style="font-weight:${win ? 600 : 400};">${esc(c)}${win ? ' ✓' : ''}</span>
        <span style="color:var(--ink-mid);">${fmtTac(w.toString())} TAC · ${pct}%</span>
      </div>
      <div class="gov-track"><div class="gov-fill ${win ? 'win' : ''}" style="width:${pct}%;"></div></div>
    </div>`;
  }).join('');
}

async function renderVoteZone(p) {
  const zone = el('gov-vote-zone');
  if (!zone) return;

  if (p.status === 'closed') {
    const exec = p.execution
      ? `<b class="gov-ok">Executed</b> by the ops multisig in
         <a href="https://etherscan.io/tx/${esc(p.execution.tx_hash)}" target="_blank" rel="noopener" class="gov-link">${esc(p.execution.tx_hash.slice(0, 10))}… ↗</a>
         (${new Date(p.execution.timestamp * 1000).toLocaleDateString()}).`
      : (p.result?.passed
        ? (p.exec_target ? 'Awaiting execution by the ops multisig.' : 'No on-chain action is needed; the decision applies from finalization.')
        : '');
    zone.innerHTML = `<div class="gov-soft">
      ${p.result?.passed ? `<b class="gov-ok">Passed</b> — “${esc(p.result.winner_choice)}” with ${fmtTac(p.result.winner_weight)} TAC.` : '<b>Did not pass.</b>'}
      Advisory result recorded${p.result_cid ? ' and pinned to IPFS' : ''}. ${exec}</div>`;
    return;
  }
  if (p.status === 'ended') {
    zone.innerHTML = `<div class="gov-soft">
      Voting closed — tally not yet finalized. <button id="gov-finalize" class="btn" style="margin-left:8px;">Finalize result</button>
      <div id="gov-finalize-status" style="margin-top:6px;color:var(--ink-mid);"></div></div>`;
    el('gov-finalize').onclick = async () => {
      const st = el('gov-finalize-status'); st.textContent = 'Finalizing…';
      try { await _gov.finalize(p.id); _view.mode = 'detail'; renderGovernTab(_wallet, _gov); }
      catch (e) { st.innerHTML = `<span class="gov-err">✗ ${esc(e.message)}</span>`; }
    };
    return;
  }

  // active — render the ballot. Choice selection lives here; the weight
  // source(s) are chosen in the batch-vote popup so a holder with TAC across
  // Bitcoin + Ethereum can cast from each in one sitting.
  const choiceRadios = p.choices.map((c, i) =>
    `<label style="display:flex;align-items:center;gap:8px;font-size:13px;padding:6px 0;cursor:pointer;">
      <input type="radio" name="gov-choice" value="${i}"> ${esc(c)}</label>`).join('');

  if (_tacBalance === null && _gov.walletReady()) {
    try { _tacBalance = await _gov.readTacBalance(); } catch { _tacBalance = 0n; }
  }

  zone.innerHTML = `
    <div class="gov-votebox">
      <div style="font-size:13px;font-weight:600;margin-bottom:10px;">Cast your vote</div>
      <div style="margin-bottom:14px;">${choiceRadios}</div>
      <button id="gov-cast" class="btn" style="width:100%;">Choose weight & cast →</button>
      <div style="font-size:11px;color:var(--ink-mid);margin-top:8px;line-height:1.5;">Vote with TAC held on <b>Bitcoin</b> (private — balance hidden) and/or <b>Ethereum</b> (public). You can batch both in one go.</div>
      <div id="gov-vote-status" style="font-size:12px;margin-top:10px;color:var(--ink-mid);"></div>
    </div>`;

  const selectedChoice = () => {
    const r = document.querySelector('input[name="gov-choice"]:checked');
    return r ? parseInt(r.value, 10) : -1;
  };
  el('gov-cast').onclick = () => {
    const ci = selectedChoice();
    if (ci < 0) { el('gov-vote-status').textContent = 'Pick a choice first.'; return; }
    openBatchPopup(p, ci);
  };
}

// ---- batch-vote popup: detect every available TAC weight source and let the
// user cast a vote from each (separate submissions, deduped independently — no
// privacy-killing balance merge). Forward-compatible: Ethereum shielded TAC
// (cTAC) and the public ERC20 appear automatically once they go live. ----
function closePopup() { const o = document.getElementById('gov-popup'); if (o) o.remove(); }

async function openBatchPopup(p, choice) {
  closePopup();
  const highest = _gov.walletReady() ? _gov.highestTier(_tacBalance ?? 0n) : null;

  const sources = [];
  // 1) Private — Bitcoin shielded TAC (live today)
  sources.push({
    key: 'btc', live: highest !== null, kind: 'private',
    title: '🔒 Bitcoin shielded TAC',
    note: highest !== null
      ? 'Prove a tier without revealing your balance.'
      : (_gov.walletReady() ? `Holds ${fmtTac((_tacBalance ?? 0n).toString())} TAC — below the 1 TAC minimum.` : 'Unlock a Tacit wallet to use this source.'),
    tierOptions: _gov.tiers.filter((t) => highest !== null && t <= highest),
  });
  // 2) Ethereum shielded TAC (cTAC) — forward; surfaced disabled until live
  if (_gov.shieldedEthEnabled && _gov.shieldedEthEnabled()) {
    sources.push({ key: 'ceth', live: true, kind: 'private-eth', title: '🔒 Ethereum shielded TAC (cTAC)', note: 'Threshold proof over your cTAC notes.', tierOptions: _gov.tiers.filter((t) => highest !== null && t <= highest) });
  } else {
    sources.push({ key: 'ceth', live: false, kind: 'private-eth', title: '🔒 Ethereum shielded TAC (cTAC)', note: 'Available once cTAC is live on Ethereum.', tierOptions: [] });
  }
  // 3) Public — Ethereum ERC20 via the linked/connected external wallet
  sources.push({
    key: 'erc20', live: _gov.ethConnected(), kind: 'public',
    title: 'Public — Ethereum TAC (external wallet)',
    note: _gov.ethConnected()
      ? `Sign with ${esc((_gov.ethAddress() || '').slice(0, 10))}…; the wallet's exact TAC balance at the proposal's snapshot is counted.`
      : 'Connect an Ethereum wallet to use this source.',
  });

  const srcHtml = sources.map((s) => {
    const tierSel = (s.kind === 'private' || s.kind === 'private-eth') && s.live && s.tierOptions.length
      ? `<select class="gov-field gov-src-tier" data-key="${s.key}">${s.tierOptions.map((t) => `<option value="${t.toString()}">${tierLabel(_gov, t)}</option>`).join('')}</select>` : '';
    return `<div class="gov-src ${s.live ? '' : 'off'}">
      <label class="gov-src-head"><input type="checkbox" class="gov-src-pick" data-key="${s.key}" ${s.live ? '' : 'disabled'} ${s.live && s.key === 'btc' ? 'checked' : ''}> ${esc(s.title)}</label>
      <div style="font-size:11px;color:var(--ink-mid);margin-top:4px;">${s.note}</div>
      ${tierSel}
      <div class="gov-src-status" data-key="${s.key}"></div>
    </div>`;
  }).join('');

  const overlay = document.createElement('div');
  overlay.id = 'gov-popup';
  overlay.className = 'gov-overlay';
  overlay.innerHTML = `<div class="gov-modal">
    <h3>Cast vote</h3>
    <div style="font-size:12px;color:var(--ink-mid);margin-bottom:14px;">“${esc(p.choices[choice])}” on <b>${esc(p.title)}</b>. Pick the TAC source(s) to vote with — each is a separate, independently-counted vote.</div>
    ${srcHtml}
    <div class="gov-modal-actions">
      <button id="gov-popup-cancel" class="btn" style="background:transparent;color:var(--ink);border:1px solid var(--ink-faint);">Cancel</button>
      <button id="gov-popup-cast" class="btn">Cast selected</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closePopup(); });
  el('gov-popup-cancel').onclick = closePopup;

  el('gov-popup-cast').onclick = async () => {
    const picks = [...overlay.querySelectorAll('.gov-src-pick:checked')].map((c) => c.dataset.key);
    if (!picks.length) return;
    const castBtn = el('gov-popup-cast'); castBtn.disabled = true;
    const setStatus = (key, html) => { const e = overlay.querySelector(`.gov-src-status[data-key="${key}"]`); if (e) e.innerHTML = html; };
    let anyOk = false;
    for (const key of picks) {
      try {
        if (key === 'btc') {
          const sel = overlay.querySelector('.gov-src-tier[data-key="btc"]');
          const tier = BigInt(sel.value);
          setStatus('btc', 'Building threshold proof (balance hidden)…');
          // a long history takes the API more than one request (the wallet asks again by itself): say so, or this sits on "Building…" for minutes
          const res = await _gov.votePrivate(p.id, choice, tier, { onWait: (n) => setStatus('btc', `Reading the history of your notes${n > 1 ? `, asked ${n} times` : ''}. A long one can take many minutes the first time, and is quick ever after…`) });
          setStatus('btc', `<span class="gov-ok">✓ Voted at ${tierLabel(_gov, tier)}${res.revote ? ' (updated)' : ''}.</span>`); anyOk = true;
        } else if (key === 'ceth') {
          const sel = overlay.querySelector('.gov-src-tier[data-key="ceth"]');
          setStatus('ceth', 'Building threshold proof…');
          const res = await _gov.votePrivateEth(p.id, choice, BigInt(sel.value));
          setStatus('ceth', `<span class="gov-ok">✓ Voted (cTAC).</span>`); anyOk = true;
        } else if (key === 'erc20') {
          setStatus('erc20', 'Requesting wallet signature…');
          const res = await _gov.votePublic(p.id, choice, p.choices[choice], { onWait: (n) => setStatus('erc20', `Counting the TAC delegated to you… ${n} holders checked so far.`) });
          setStatus('erc20', `<span class="gov-ok">✓ Voted with ${fmtTac(res.weight)} TAC${res.revote ? ' (updated)' : ''}.</span>`); anyOk = true;
        }
      } catch (e) { setStatus(key, `<span class="gov-err">✗ ${esc(e.message)}</span>`); }
    }
    castBtn.disabled = false;
    if (anyOk) { castBtn.textContent = 'Done'; setTimeout(() => { closePopup(); renderGovernTab(_wallet, _gov); }, 1100); }
  };
}

// ============================ PROTOCOL =======================================
// Read-only view of everything the ops multisig controls, from the worker's /governance/oversight.
const ETHERSCAN = 'https://etherscan.io/address/';
const isAddr = (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);
const shortAddr = (a) => `${a.slice(0, 8)}…${a.slice(-4)}`;
const addrLink = (a) => `<a href="${ETHERSCAN}${esc(a)}" target="_blank" rel="noopener" class="gov-link">${esc(shortAddr(a))} ↗</a>`;

async function renderProtocol(body) {
  body.innerHTML = `<div style="margin-bottom:12px;"><a id="gov-back" class="gov-link">← All proposals</a></div>
    <div class="note-concept" style="margin-bottom:14px;">What the ops multisig controls today, read live from chain.
      Anyone holding 100 TAC can propose a change to any of it.</div>
    <div id="gov-protocol" class="muted" style="font-size:12px;">Loading…</div>`;
  el('gov-back').onclick = () => { _view.mode = 'list'; renderGovernTab(_wallet, _gov); };

  let o;
  try { o = await _gov.oversight(); }
  catch (e) { el('gov-protocol').innerHTML = `<div class="gov-err">Could not load: ${esc(e.message)}</div>`; return; }
  const wrap = el('gov-protocol'); if (!wrap) return;

  wrap.innerHTML = `<div class="gov-soft" style="margin-bottom:14px;">Ops multisig: ${addrLink(o.ops_multisig)}.
      Queued multisig actions are visible on its Etherscan page.</div>`
    + o.sections.map((sec) => `
    <div class="gov-card" style="cursor:default;">
      <div class="gov-card-top">
        ${catBadge(sec.category)}
        <span style="flex:1;"></span>
        ${sec.informational ? '' : `<span style="font-size:11px;color:${sec.controllerIsOps ? 'var(--ink-mid)' : 'var(--red-warn)'};">
          ${sec.controllerIsOps ? 'held by the ops multisig' : `held by ${isAddr(sec.controller) ? esc(shortAddr(sec.controller)) : 'unknown'}`}</span>`}
      </div>
      <div class="gov-ctitle">${esc(sec.title)} ${isAddr(sec.target) ? addrLink(sec.target) : ''}</div>
      <div style="font-size:12px;line-height:1.55;color:var(--ink-mid);margin-bottom:8px;">${esc(sec.summary)}</div>
      ${sec.items.map((it) => `<div class="gov-row" style="font-size:12px;padding:2px 0;">
        <span>${esc(it.label)}</span>
        <span style="color:var(--ink-mid);text-align:right;">${it.value == null ? '—' : (isAddr(it.value) ? addrLink(it.value) : esc(it.value))}${isAddr(it.address) && !isAddr(it.value) ? ' ' + addrLink(it.address) : ''}</span>
      </div>`).join('')}
      ${Array.isArray(sec.pending) && sec.pending.length ? `<div style="margin-top:8px;font-size:12px;"><b>Pending:</b>
        ${sec.pending.map((q) => `<div class="gov-row" style="padding:2px 0;"><span>${esc(q.label)}</span><span style="color:var(--ink-mid);">${esc(q.value)}</span></div>`).join('')}</div>` : ''}
      <div style="margin-top:10px;"><button class="btn gov-propose" data-sec="${esc(sec.id)}" style="font-size:11px;padding:4px 10px;">Propose a change</button></div>
    </div>`).join('')
    + `<div style="font-size:11px;color:var(--ink-mid);margin-top:8px;">${esc(o.note)} Updated ${new Date(o.generated_at * 1000).toLocaleString()}.</div>`;

  wrap.querySelectorAll('.gov-propose').forEach((b) => {
    b.onclick = () => {
      const sec = o.sections.find((x) => x.id === b.dataset.sec);
      _view.mode = 'create';
      _view.prefill = { category: sec.category, execTarget: `${sec.title.split(' (')[0]} ${sec.target}`.slice(0, 80) };
      renderGovernTab(_wallet, _gov);
    };
  });
}

// ============================ CREATE ========================================
async function renderCreate(body) {
  body.innerHTML = `<div style="margin-bottom:12px;"><a id="gov-cancel" class="gov-link">← Cancel</a></div>
    <h3 style="margin:0 0 4px;font-size:16px;">New proposal</h3>
    <div style="font-size:11px;color:var(--ink-mid);margin-bottom:16px;line-height:1.5;">Opening a proposal requires proving you hold ≥100 TAC (threshold proof — your balance stays hidden). The proposal is pinned to IPFS.</div>
    ${_gov.walletReady() ? '' : '<div style="color:var(--red-warn);font-size:12px;margin-bottom:14px;">Unlock a Tacit wallet first — the proposal is bound to your TAC stake.</div>'}
    <div class="gov-form">
      <label class="gov-label">Title
        <input id="gp-title" class="gov-field" maxlength="140" style="margin-top:4px;" placeholder="e.g. Reweight the TAC farm pools"></label>
      <label class="gov-label">Category
        <select id="gp-category" class="gov-field" style="margin-top:4px;">
          ${_gov.categories.map((c) => `<option value="${c}">${esc(CAT_LABEL[c] || c)}</option>`).join('')}
        </select></label>
      <label class="gov-label">Details
        <textarea id="gp-body" class="gov-field" rows="6" maxlength="12000" style="margin-top:4px;" placeholder="Rationale, links, exact change requested…"></textarea></label>
      <div>
        <div class="gov-label" style="margin-bottom:6px;">Choices</div>
        <div id="gp-choices"></div>
        <button id="gp-add-choice" class="btn" style="font-size:11px;margin-top:4px;padding:4px 10px;">+ Add choice</button>
      </div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;">
        <label class="gov-label" style="flex:1;min-width:150px;">Voting period
          <select id="gp-duration" class="gov-field" style="margin-top:4px;">
            <option value="86400">1 day</option>
            <option value="259200">3 days</option>
            <option value="604800" selected>7 days</option>
            <option value="1209600">14 days</option>
            <option value="2592000">30 days</option>
          </select></label>
        <label class="gov-label" style="flex:1;min-width:150px;">Quorum (TAC, optional)
          <input id="gp-quorum" class="gov-field" type="number" min="0" step="1" style="margin-top:4px;" placeholder="0 = none"></label>
      </div>
      <label class="gov-label">Execution target (optional)
        <input id="gp-exec-target" class="gov-field" maxlength="80" style="margin-top:4px;" placeholder="e.g. CollateralEngine.setAdmin(0x…)"></label>
      <label class="gov-label">Execution note (optional)
        <input id="gp-exec-note" class="gov-field" maxlength="400" style="margin-top:4px;" placeholder="What the multisig should do if this passes"></label>
      <button id="gp-submit" class="btn" ${_gov.walletReady() ? '' : 'disabled'}>Publish proposal</button>
      <div id="gp-status" style="font-size:12px;color:var(--ink-mid);"></div>
    </div>`;

  el('gov-cancel').onclick = () => { _view.mode = _view.prefill ? 'protocol' : 'list'; _view.prefill = null; renderGovernTab(_wallet, _gov); };
  if (_view.prefill) {
    if (_gov.categories.includes(_view.prefill.category)) el('gp-category').value = _view.prefill.category;
    el('gp-exec-target').value = _view.prefill.execTarget || '';
  }

  const choicesWrap = el('gp-choices');
  const choices = ['Yes', 'No', 'Abstain'];
  const renderChoices = () => {
    choicesWrap.innerHTML = choices.map((c, i) =>
      `<div style="display:flex;gap:6px;margin-bottom:6px;">
        <input class="gp-choice gov-field" data-i="${i}" value="${esc(c)}" maxlength="80">
        ${choices.length > 2 ? `<button class="gp-del btn" data-i="${i}" style="padding:0 12px;">✕</button>` : ''}
      </div>`).join('');
    choicesWrap.querySelectorAll('.gp-choice').forEach((inp) => {
      inp.oninput = () => { choices[parseInt(inp.dataset.i, 10)] = inp.value; };
    });
    choicesWrap.querySelectorAll('.gp-del').forEach((b) => {
      b.onclick = () => { choices.splice(parseInt(b.dataset.i, 10), 1); renderChoices(); };
    });
  };
  renderChoices();
  el('gp-add-choice').onclick = () => { if (choices.length < 8) { choices.push(''); renderChoices(); } };

  el('gp-submit').onclick = async () => {
    const status = el('gp-status');
    const title = el('gp-title').value.trim();
    const text = el('gp-body').value.trim();
    const cleanChoices = choices.map((c) => c.trim()).filter(Boolean);
    const category = el('gp-category').value;
    const duration = parseInt(el('gp-duration').value, 10);
    const quorumTac = el('gp-quorum').value.trim();
    if (!title) { status.textContent = 'Title is required.'; return; }
    if (cleanChoices.length < 2) { status.textContent = 'At least 2 distinct choices.'; return; }
    if (new Set(cleanChoices).size !== cleanChoices.length) { status.textContent = 'Choices must be distinct.'; return; }
    let quorum = '0';
    if (quorumTac) {
      if (!/^\d+$/.test(quorumTac)) { status.textContent = 'Quorum is a whole number of TAC.'; return; }
      quorum = (BigInt(quorumTac) * _gov.tacBase).toString();
    }

    el('gp-submit').disabled = true;
    status.textContent = 'Proving ≥100 TAC + pinning proposal to IPFS…';
    try {
      const res = await _gov.createProposal({
        title, body: text, choices: cleanChoices, category,
        voting_ends_at: Math.floor(Date.now() / 1000) + duration,
        snapshot_height: 0, quorum,
        exec_target: el('gp-exec-target').value.trim(),
        exec_note: el('gp-exec-note').value.trim(),
      }, { onWait: (n) => { status.textContent = `Reading the history of your notes${n > 1 ? `, asked ${n} times` : ''}. A long one can take many minutes the first time, and is quick ever after…`; } });
      _tacBalance = null; // force re-read on next ballot
      _view.mode = 'detail'; _view.id = res.id;
      renderGovernTab(_wallet, _gov);
    } catch (e) {
      status.innerHTML = `<span class="gov-err">✗ ${esc(e.message)}</span>`;
      el('gp-submit').disabled = false;
    }
  };
}
