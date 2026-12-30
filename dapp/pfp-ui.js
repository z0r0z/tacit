// Choosing a profile picture (pfp.js keeps and shows them): the small face by the wallet chip, and the sheet the wallet menu opens to pick one of the Zombis, Zorgified
// Zombis and zOrgz the connected account holds (from our holdings index, which the server checks again before it accepts a choice). Loaded only when an account is
// connected or the sheet is opened, so a page without a wallet pays nothing for it.
import { overlay, esc } from '/trade/sheet.js?cb=dc9667e1';
import { ensurePfps, pfpSrc, pfpChoice, onPfp, setPfp } from '/pfp.js?cb=6b83a852';
import { zorgzSvg } from '/prove/invader.js?cb=e8a5ec59';

const API = 'https://api.tacit.finance';
const ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1', ZORGZ = '0x00000000008835cef3e0d2333695f288ee6b63a6', MILADY = '0x5af0d9827e0c53e4799bb226655a1de152a425a5';
const AEON = '0xc374a204334d4edd4c6a62f0867c752d65e9579c', FACE = '0x000000effdc3c95de4385781007bb89467182050', HABIT = '0xcbd7eee922ae52f536ac0589e0f8d768975e5649', NORMIES = '0x9eb6e2025b64f340691e424b7fe7022ffde12438';
const NAMES = { [MILADY]: 'Milady', [ZORGZ]: 'zOrg', [AEON]: 'AEON', [FACE]: 'FACE', [HABIT]: 'Bad Habit', [NORMIES]: 'Normie' };
const lc = (s) => String(s || '').toLowerCase();
export function cardLabel(c, id) {
  const n = BigInt(id);
  return NAMES[lc(c)] ? `${NAMES[lc(c)]} #${n}` : n >= 1000000n ? `Zorgified #${n - 1000000n}` : `Zombi #${n}`;
}

// the face by the wallet chip: the chosen picture, or nothing (the chip is as it was)
let current = null, wired = false;
function drawChip() {
  const chip = document.getElementById('wallet-chip'), label = document.getElementById('wallet-label');
  if (!chip || !label) return;
  let img = document.getElementById('wallet-pfp');
  const src = current ? pfpSrc(current) : null;
  if (!src) { img?.remove(); return; }
  if (!img) { img = new Image(); img.id = 'wallet-pfp'; img.alt = ''; img.width = img.height = 18; chip.insertBefore(img, label); }
  if (img.getAttribute('src') !== src) img.src = src;
}
export function paintChip(account) {
  current = account || null;
  if (!wired) { wired = true; onPfp(drawChip); }
  drawChip();
  if (current) ensurePfps([current]).then(drawChip);
}

// A card's picture for the sheet: a zOrg drawn here, the others from the server (read once from the contract, cached)
async function artOf(c, id) {
  if (lc(c) === ZORGZ) { try { return `data:image/svg+xml;base64,${btoa(zorgzSvg(Number(id), 128))}`; } catch { return null; } }
  try {
    const j = await (await fetch(`${API}/nft/art?c=${lc(c)}&id=${id}`, { signal: AbortSignal.timeout(10000) })).json();
    return j?.ok && /^data:image\/(svg\+xml|png|gif|webp)[;,]/.test(j.image || '') ? j.image : null;
  } catch { return null; }
}

// Pick one of this account's cards (or take the picture down). `wallet` signs the first time only: after that the token kept in this browser is enough.
export function openPicker({ W, wallet, onDone = () => {} }) {
  const account = W.account;
  if (!account) return;
  const o = overlay({ title: 'Profile picture', top: true });
  o.body.innerHTML = '<p class="hint">Finding the NFTs in this wallet…</p>';
  const say = (t, bad = false) => { const n = o.body.querySelector('.pfp-note'); if (n) { n.textContent = t; n.classList.toggle('bad', bad); } };
  let busy = false;
  const choose = async (pic) => {
    if (busy) return;
    busy = true; o.body.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    say(pfpChoice(account) || !localStorage.getItem(`tacit-pfp-token:${lc(account)}`) ? 'Confirm in your wallet. It is a free signature: no transaction, no cost.' : 'Saving…');
    try {
      const r = await setPfp({ account, pic, signMessage: (m, from) => wallet.signMessage(m, from) });
      if (r?.ok) { onDone(); o.close(); return; }
      say(r?.error ? r.error[0].toUpperCase() + r.error.slice(1) + '.' : 'It did not go through.', true);
    } catch (e) { say(e?.code === 4001 || /reject|denied|cancel/i.test(e?.message || '') ? 'Not changed: the signature was not given.' : (e?.message || 'It did not go through.'), true); }
    busy = false; o.body.querySelectorAll('button').forEach((b) => { b.disabled = false; });
  };
  (async () => {
    let cards = null, stale = false;
    const shown = [ZOMBI, ZORGZ, MILADY, AEON, FACE, HABIT];
    const read = async (path) => { try { return await (await fetch(`${API}${path}`, { signal: AbortSignal.timeout(15000) })).json(); } catch { return null; } };
    const [held, normies] = await Promise.all([read(`/nft/holdings?owner=${lc(account)}`), read(`/profile/normies?owner=${lc(account)}`)]);
    stale = held?.stale === true || !normies?.ok;
    if (held?.ok && Array.isArray(held.cards)) {
      cards = held.cards.filter((c) => shown.includes(lc(c.collection)) && /^\d{1,9}$/.test(String(c.tokenId)));
      cards = [...cards, ...(normies?.ids || []).map((tokenId) => ({ collection: NORMIES, tokenId }))].slice(0, 120);
    }
    if (o.closed) return;
    if (!cards) { o.body.innerHTML = '<p class="hint">The cards in this wallet could not be read just now. Try again in a moment.</p>'; return; }
    if (!cards.length && stale) { o.body.innerHTML = '<p class="hint">Still catching up on this wallet\'s cards, so it is too soon to say what it holds. Try again in a minute.</p>'; return; }
    if (!cards.length) { o.body.innerHTML = '<p class="hint">This wallet holds no NFT from the shop\'s collections. Hold one, and it can be your picture here and across tacit.finance.</p><p class="hint"><a href="/shop/">Browse the shop</a></p>'; return; }
    const chosen = pfpChoice(account);
    o.body.innerHTML = `<p class="hint">Your picture shows by your address across tacit.finance: next to your wallet, on proposals and votes, on the prover board. It is only ever a card this wallet holds. The first time, your wallet signs a free message to prove it is yours.</p>
      <div class="pfp-grid">${cards.map((c) => `<button type="button" class="pfp-opt${chosen && lc(chosen.c) === lc(c.collection) && String(chosen.id) === String(c.tokenId) ? ' on' : ''}" data-c="${esc(c.collection)}" data-id="${esc(c.tokenId)}" aria-label="${esc(cardLabel(c.collection, c.tokenId))}"><span class="pfp-art wait"></span><small>${esc(cardLabel(c.collection, c.tokenId))}</small></button>`).join('')}</div>
      <p class="hint pfp-note" role="status"></p>
      ${chosen ? '<button class="linkbtn" type="button" data-none>Remove my picture</button>' : ''}`;
    o.body.querySelectorAll('.pfp-opt').forEach((b) => { b.onclick = () => choose({ c: b.dataset.c, id: b.dataset.id }); });
    o.body.querySelector('[data-none]')?.addEventListener('click', () => choose(null));
    for (const b of o.body.querySelectorAll('.pfp-opt')) {
      const src = await artOf(b.dataset.c, b.dataset.id);
      if (o.closed) return;
      const slot = b.querySelector('.pfp-art');
      if (src && slot) { const img = new Image(); img.className = 'pfp-art'; img.alt = ''; img.src = src; slot.replaceWith(img); } else slot?.classList.remove('wait');
    }
  })();
}

// Use one card as the picture (from the shop's card page): -> { ok } | { ok: false, error }
export const useCard = ({ account, collection, tokenId, wallet }) => setPfp({ account, pic: { c: collection, id: String(tokenId) }, signMessage: (m, from) => wallet.signMessage(m, from) });
