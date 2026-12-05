import { makeConnect } from '/trade/connect.js?cb=644623fa';
import { declinedWords } from '/wallet-prompts.js';
import { addrView } from '/address-view.js?cb=58dd4914';
import { esc } from '/trade/sheet.js?cb=dc9667e1';
import { API, $, short, fmtUnits, rpc } from '/trade/util.js?cb=9c8b4133';
import { discordGateMessage, discordGateAccountMessage, DISCORD_MIN_TAC_BASE_UNITS, DISCORD_MIN_TAC_ERC20 } from '/discord/message.js?cb=301854f2';
import { TAC as TAC_ERC20, FARM, POOL } from '/trade/farm-read.js?cb=fb6ec72f';
import { readPrecisionTacStake } from '/discord/holdings.js?cb=48f774e8';

// The Discord verification panel sends a holder here: the link carries a one-time nonce (#gate=<32 hex>, made for one Discord account, good for ten minutes).
// The holder connects the Ethereum account that holds the public TAC ERC-20 and signs a plain message that names the nonce; the API recovers the signer,
// reads the account's TAC balance, and gives the Discord account the holder role. Nothing is sent on chain.
// A smart account (a Safe, over WalletConnect) has no key to recover: it signs a message that names the Discord account by a tag, and the API asks
// the account itself whether the signature is good (ERC-1271).
const NEED = `${DISCORD_MIN_TAC_BASE_UNITS / 10n ** 8n} TAC`;
const NONCE_KEY = 'tacit.discord.gate';

// The nonce is taken out of the address bar (it is the link's secret) and kept for this tab, so a reload or a wallet app's return finds it again.
function takeNonce() {
  const m = /^#gate=([0-9a-fA-F]{32})$/.exec(location.hash);
  if (m) {
    const n = m[1].toLowerCase();
    try { sessionStorage.setItem(NONCE_KEY, n); } catch { /* the link works for this load without it */ }
    history.replaceState(null, '', location.pathname + location.search);
    return n;
  }
  try { return sessionStorage.getItem(NONCE_KEY); } catch { return null; }
}
const forgetNonce = () => { try { sessionStorage.removeItem(NONCE_KEY); } catch { /* nothing kept */ } };

const S = { nonce: takeNonce(), bal: null, farmBal: null, contract: null, reading: false, readSeq: 0, busy: false, done: false, note: '', bad: false, who: undefined, tag: null };
const say = (text, bad = false) => { S.note = text; S.bad = bad; paintNote(); };
const conn = makeConnect({
  describe: 'Discord holder role: show you hold TAC', name: 'tacit discord', rewards: false,
  say: (t, b) => say(t, b), busy: () => S.busy, onChange: () => { S.bal = null; S.farmBal = null; S.contract = null; render(); readBalance(); },
});
const W = conn.W;
$('#wallet-chip').hidden = false;

// ── reading ──
// An account with code of its own answers for its signatures. One with a key does not, even when it has delegated code (EIP-7702, 0xef0100…).
async function readContract(who, block = 'latest') {
  const code = await rpc('eth_getCode', [who, block]);
  if (!/^0x[0-9a-fA-F]*$/.test(code || '')) throw new Error('Could not read your account. Try again in a moment.');
  return code !== '0x' && !/^0xef0100[0-9a-fA-F]{40}$/i.test(code);
}
async function readBalance() {
  const who = W.account;
  const seq = ++S.readSeq;
  if (!who) return;
  S.reading = true; render();
  try {
    const block = await rpc('eth_blockNumber', []);
    if (!/^0x[0-9a-fA-F]+$/.test(block || '')) throw new Error('Block unavailable');
    const call = (c) => rpc('eth_call', [c, block]);
    const data = `0x70a08231${'0'.repeat(24)}${who.slice(2).toLowerCase()}`;
    // beside the balances, never in their way: an account with a key is verified whether or not this read comes back
    readContract(who, block).then((c) => { if (seq === S.readSeq && who === W.account) { S.contract = c; render(); } }, () => {});
    const [wallet, farm] = await Promise.allSettled([
      call({ to: TAC_ERC20, data }).then((raw) => {
        if (!/^0x[0-9a-fA-F]{64}$/.test(raw || '')) throw new Error('Balance unavailable');
        return BigInt(raw);
      }),
      readPrecisionTacStake(call, who, { farm: FARM, pool: POOL }),
    ]);
    if (seq !== S.readSeq || who !== W.account) return;
    S.bal = wallet.status === 'fulfilled' ? wallet.value : null;
    S.farmBal = farm.status === 'fulfilled' ? farm.value : null;
    if (S.bal === null || S.farmBal === null) say('Some holdings could not be read. You can retry, or verify if either balance qualifies.', true);
  } catch {
    if (seq === S.readSeq && who === W.account) { S.bal = null; S.farmBal = null; say('Could not read your TAC holdings. Try again in a moment.', true); }
  } finally {
    if (seq === S.readSeq && who === W.account) { S.reading = false; render(); }
  }
}

// ── the page ──
const paintNote = () => { const el = $('#note'); if (el) { el.className = `status${S.bad ? ' err' : ''}`; el.textContent = S.note; } };
function render() {
  const root = $('#gate');
  if (S.done) {
    root.innerHTML = `<div class="done"><p class="eyebrow">Verified</p>
      <h2>You have the holder role.</h2>
      <p class="note">It is on your Discord account. Go back to the server.</p></div>`;
    return;
  }
  if (!S.nonce) {
    root.innerHTML = `<p class="eyebrow">Holder role</p>
      <h2>Start from Discord.</h2>
      <p class="note">Click <b>Verify</b> on the panel in the server’s <b>#verify</b> channel. It sends you a private link for your account, good for ten minutes.</p>
      <p class="status" id="note" aria-live="polite"></p>`;
    paintNote();
    return;
  }
  const on = !!W.account, enough = (S.bal ?? 0n) >= DISCORD_MIN_TAC_ERC20 || (S.farmBal ?? 0n) >= DISCORD_MIN_TAC_ERC20;
  const balance = (v) => v == null ? (on ? S.reading ? 'Reading…' : 'Unavailable' : '—') : `${fmtUnits(v, 18, 4)} TAC`;
  const label = S.busy ? 'Waiting for your wallet…' : !on ? 'Connect wallet' : S.reading ? 'Reading your TAC…' : enough ? 'Verify' : `Needs at least ${NEED}`;
  root.innerHTML = `<p class="eyebrow">Holder role</p>
    <h2>Show you hold TAC.</h2>
    <p class="note" id="who">The role goes to the Discord account ${S.who === undefined ? '…' : S.who ? `<b>${esc(S.who)}</b>` : 'this link was made for'}. If that is not your account, close this page: it goes to that account whoever signs.</p>
    <div class="rows flat">
      <div class="kv"><span>Account</span><b>${on ? `<svg class="tk xs" role="img" aria-label="Ethereum"><title>Ethereum</title><use href="#c-eth"/></svg>${addrView(W.account, 6)}` : 'Not connected'}${on ? ' <button class="linkbtn" type="button" id="swap-acct">change</button>' : ''}</b></div>
      <div class="kv"><span>TAC in wallet</span><b class="num"><svg class="tk xs" aria-hidden="true"><use href="#tk-tac"/></svg>${esc(balance(S.bal))}</b></div>
      <div class="kv"><span>Needed</span><b><svg class="tk xs" aria-hidden="true"><use href="#tk-tac"/></svg>${esc(NEED)}</b></div>
      <div class="kv"><span>TAC in Precision farm</span><b class="num">${esc(balance(S.farmBal))}</b></div>
    </div>
    <button class="btn" type="button" id="go" ${S.busy || (on && !enough) ? 'disabled' : ''}>${esc(label)}</button>
    <p class="status" id="note" aria-live="polite"></p>
    ${on && !S.reading && (S.bal == null || S.farmBal == null) ? '<p class="note"><button class="linkbtn" type="button" id="retry">Retry balance check</button></p>' : ''}
    ${on && S.contract ? '<p class="note" id="safe-note">This is a smart account, such as a Safe. Sign the message there. If other owners need longer than this link lasts, let them finish, then click <b>Verify</b> in Discord for a new link and press Verify here again: the Safe hands over the signature it already has.</p>' : ''}
    <p class="note">Hold at least ${esc(NEED)} in your wallet or backing your staked TAC/ETH Precision LP shares. Each balance qualifies separately; unclaimed rewards and unstaked LP shares do not count. Your wallet signs a message ${on && S.contract ? 'that names your Discord account by a tag' : 'that names this link'}. It costs nothing and your TAC stays where it is.</p>
    <p class="note">Hold TAC on Bitcoin instead? <a href="/classic.html#gate=${esc(S.nonce)}">Prove it privately in the Classic app</a>.</p>`;
  paintNote();
  $('#go').onclick = go;
  $('#swap-acct')?.addEventListener('click', () => conn.changeAccount());
  $('#retry')?.addEventListener('click', () => { say(''); readBalance(); });
}

async function submit(proof) {
  const r = await fetch(`${API}/discord/verify`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nonce: S.nonce, ...proof }), signal: AbortSignal.timeout(30e3),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw Object.assign(new Error(j.error || `The server answered ${r.status}.`), { status: r.status, code: j.code });
}
// A smart account's answer to personal_sign: its owners' signatures put together, of any length, or none yet ('0x', when it signs on chain). The
// shared signMessage takes only a key's 65 bytes, so the wallet is asked here.
async function signAsContract(message, who) {
  await conn.wallet.ensureMainnet();
  const hex = '0x' + [...new TextEncoder().encode(message)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const sig = String(await W.prov.request({ method: 'personal_sign', params: [hex, who] }));
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(sig)) throw new Error('The wallet returned a signature that cannot be used.');
  return sig;
}
async function verifyContract(who) {
  if (!S.tag) await readGate();
  if (!S.tag) throw new Error('Could not read this link. Try again in a moment.');
  // a Safe that has already signed it on chain is asked for nothing more
  try { return await submit({ eth_contract: who, eth_sig: '0x' }); } catch (e) { if (e.code !== 'unsigned') throw e; }
  say('Sign the message in your Safe, and keep this page open while it does.');
  let sig;
  // refused, timed out, or the Safe's window closed while signatures were still coming in: all end the same way
  try { sig = await signAsContract(discordGateAccountMessage(S.tag), who); }
  catch (e) { throw e?.code === 4001 || /reject|denied|expired|time(d)? ?out/i.test(e?.message || '') ? Object.assign(new Error('not signed'), { code: 'unsigned' }) : e; }
  say('Checking your TAC…');
  await submit({ eth_contract: who, eth_sig: sig });
}

async function go() {
  if (!W.account) { await conn.connect(); return; }
  if (S.busy) return;
  const who = W.account;
  S.busy = true; say(''); render();
  try {
    // still unread: asked once more, and if that fails too the account is taken for one with a key, as before smart accounts
    if (S.contract ?? await readContract(who).catch(() => false)) await verifyContract(who);
    else {
      const sig = await conn.wallet.signMessage(discordGateMessage(S.nonce), who);
      say('Checking your TAC…');
      await submit({ eth_sig: sig });
    }
    forgetNonce(); S.nonce = null; S.done = true;
  } catch (e) {
    if (e.status === 404) { forgetNonce(); S.nonce = null; }
    say(e.userStopped ? declinedWords(e, 'Nothing was sent.') : failure(e), !e.userStopped);
  } finally { S.busy = false; render(); }
}
// The API's words for what went wrong, said plainly. 404: the link has lapsed; 409: it has been used.
function failure(e) {
  if (e.code === 'unsigned') return 'The Safe’s signature has not arrived. Once the Safe shows the message as signed, press Verify again. A new link from Discord works too.';
  if (e.status === 404) return 'This link has expired. Click Verify in Discord’s #verify channel for a new one.';
  if (e.status === 409) return 'This link was already used. If you did not get the role, click Verify in Discord’s #verify channel again.';
  return String(e.message || 'Something went wrong.').replace(/^discord_gate:\s*/, '');
}

// whose account the link is for, read from the API with the link's own token, shown before anything is signed; with it, the tag a smart account signs
function readGate() {
  return fetch(`${API}/discord/gate/${S.nonce}`, { signal: AbortSignal.timeout(15e3) })
    .then((r) => (r.ok ? r.json() : null)).then((j) => {
      S.who = j && typeof j.username === 'string' ? j.username : '';
      S.tag = j && /^[0-9a-f]{32}$/.test(j.account_tag || '') ? j.account_tag : null;
      render();
    })
    .catch(() => { S.who = ''; render(); });
}
if (S.nonce) readGate();
render();
