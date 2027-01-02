// Points for a deposit a box makes. A box has no signer, so its deposit earns for the wallet that linked the box before it was funded, or that sent it
// the funds (claimed by transaction, or found by the points service for a plain ETH send). Linking is the person's own choice: it ties the move to
// that wallet address on the points board, so it is off until they ask and says so.
// What is sent names the box and the wallet, so it goes to our API by the private route alone (own-reads.js), which hands it to the points service.
const POINTS_BASE = 'https://api.tacit.finance/s1';
import { ownFetch } from '/own-reads.js?cb=6798f66a';

const lc = (x) => String(x).toLowerCase();
export const bindMessage = (box, address) => `Tacit Starfish points\nDeposits from box ${lc(box)} count for ${lc(address)}`;
const keyOf = (box) => `tacit-starfish-points-link:${lc(box)}`;
export const isLinked = (box) => { try { return !!localStorage.getItem(keyOf(box)); } catch { return false; } };

async function post(path, body) {
  const r = await ownFetch(`${POINTS_BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'The points service did not answer. Try again in a moment.');
  return j;
}

/// Signs that `box` belongs to `address` (the connected wallet) and tells the points service. Nothing is sent on Ethereum. The box's own
/// key signs too (`wallet.boxProof`, for the box of `asset` at `index`), since only its holder can link it.
export async function linkBox({ provider, address, box, wallet, index, asset }) {
  if (!provider || !address) throw new Error('Connect an Ethereum wallet to earn points.');
  if (!wallet) throw new Error('Open your Starfish wallet to earn points.');
  const proof = await wallet.boxProof(index, asset, address);
  let signature;
  try { signature = await provider.request({ method: 'personal_sign', params: ['0x' + [...new TextEncoder().encode(bindMessage(box, address))].map((b) => b.toString(16).padStart(2, '0')).join(''), address] }); } catch (e) { throw new Error(e?.code === 4001 ? 'Cancelled. Nothing was linked.' : (e?.message || 'The wallet could not sign.')); }
  await post('/starfish/box-bind', { box, address, signature, ...proof });
  try { localStorage.setItem(keyOf(box), lc(address)); } catch { /* the service has it */ }
}

/// Claims the points for a transaction that sent funds to a box (a plain send of ETH from a wallet, or a token transfer it signed).
export const claimTx = (tx) => post('/starfish/box-claim', { tx });

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
/// The "earn points" choice for a box: a checkbox that links it to the connected wallet. `env`: { wallet(), address(), provider() }. `box` (with its `index` and `asset`) may be filled later.
export function earnControl(env, el, { box = null, index = null, asset = null, checked = false, onChange = () => {}, say = () => {} } = {}) {
  const wrap = el('label', { class: 'sfm-earn' });
  const input = el('input', { type: 'checkbox' });
  const label = el('span', {});
  const draw = () => {
    const a = env.address?.();
    input.disabled = !a;
    label.textContent = a
      ? `Earn Starfish points for this move. This links it to ${short(a)} on the points board; it stays off otherwise.`
      : 'Connect an Ethereum wallet to earn points for this move. This links it to that address on the points board.';
  };
  draw();
  input.checked = !!checked && !!env.address?.();
  wrap.append(input, ' ', label);
  input.addEventListener('change', async () => {
    onChange(input.checked);
    if (!input.checked || !box) return;
    input.disabled = true;
    try { await linkBox({ provider: env.provider?.(), address: env.address?.(), box, wallet: env.wallet?.(), index, asset }); label.textContent = `Linked to ${short(env.address())}. This move earns points.`; }
    catch (e) { input.checked = false; onChange(false); say(e.message); draw(); }
    input.disabled = false;
  });
  if (box && isLinked(box)) { input.checked = true; input.disabled = true; label.textContent = 'Linked. This move earns points.'; }
  return wrap;
}

/// "I sent ETH to a box myself": paste the transaction to have its deposit earn for the wallet that sent it.
export function claimControl(el, say = () => {}) {
  const input = el('input', { name: 'claimtx', placeholder: '0x… transaction hash', autocomplete: 'off', spellcheck: 'false' });
  const go = el('button', { type: 'button' }, 'Claim points');
  go.addEventListener('click', async () => {
    const tx = input.value.trim();
    go.disabled = true;
    try { await claimTx(tx); say('Done. Points follow once the deposit has landed in a Starfish block.'); input.value = ''; } catch (e) { say(e.message); }
    go.disabled = false;
  });
  return el('details', { 'data-k': 'claim' }, el('summary', {}, 'Sent funds to a box yourself? Claim its points'),
    el('p', {}, 'Paste the transaction you sent. The points go to the wallet that sent it, so anyone can do this for you.'), input, go);
}
