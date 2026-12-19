// A link into the V1 DeFi pool's Send tab with one public payout filled in:  /#tab=csend&to=0x…&asset=cTAC&amt=12.5
// The Starfish move builds it (the box to pay, and how much) and the Send tab reads it. It only fills fields: the payer still
// reviews the payout and presses Pay, and the tab says the fields came from a link, so an address nobody chose is never paid unseen.

const ADDR = /^0x[0-9a-fA-F]{40}$/, AMT = /^\d{1,12}(\.\d{1,8})?$/, TICKER = /^c[A-Za-z0-9]{1,11}$/;

/// The hash of a link that pays plain address `to` (`amt` is what they receive, in whole units, or empty), or null for anything else.
export function sendLinkHash({ to, asset = 'cTAC', amt = '' } = {}) {
  if (!ADDR.test(String(to)) || !TICKER.test(String(asset))) return null;
  if (amt !== '' && !(AMT.test(String(amt)) && Number(amt) > 0)) return null;
  return `#tab=csend&to=${to}&asset=${asset}${amt === '' ? '' : `&amt=${amt}`}`;
}

/// What a hash asks for: { to, asset, amt } (amt is '' when none was given), or null when it is no such link.
export function parseSendLink(hash) {
  let p;
  try { p = new URLSearchParams(String(hash || '').replace(/^#/, '')); } catch { return null; }
  if (p.get('tab') !== 'csend') return null;
  const to = (p.get('to') || '').trim(), asset = (p.get('asset') || 'cTAC').trim(), amt = (p.get('amt') || '').trim();
  if (!ADDR.test(to) || !TICKER.test(asset)) return null;
  return { to, asset, amt: AMT.test(amt) && Number(amt) > 0 ? amt : '' };
}

// Read once, as the page loads: the tab router rewrites the address to /csend when it opens the tab, and the form is drawn later
// (after the wallet is unlocked, and again after a rescan), so the link is kept here until the payer changes something.
let opened = null;
try { opened = parseSendLink(globalThis.location?.hash); } catch { /* no link */ }
export const openedSendLink = () => opened;
export const dropOpenedSendLink = () => { opened = null; };

// True while a fill is firing its own input/change events. The Send tab can wire the same form twice (its scan-failed path runs again
// on the fields of a scan that threw late), and the second fill's events must not read as the payer touching what the first one put in.
let filling = false;

/// Fills the Send tab's public payout from `link`: the address (which opens the payout panel), then the asset, then the amount.
/// `onTouched` runs once, when the payer edits any of it or presses Review. Returns whether the address was put in.
export function applySendLink(doc, link, { onTouched = () => {} } = {}) {
  const at = (id) => doc.getElementById(id);
  const fire = (node, type) => node.dispatchEvent(new Event(type, { bubbles: true }));
  const recipient = at('csend-recipient');
  if (!recipient || !link) return false;
  const top = at('csend-asset'), panel = at('cpay-asset'), amount = at('cpay-amount');
  filling = true;
  try {
    recipient.value = link.to;
    fire(recipient, 'input');
    const want = top && Array.from(top.options || []).find((o) => (o.dataset?.ticker ?? o.getAttribute?.('data-ticker')) === link.asset);
    if (want) { top.value = want.value; fire(top, 'change'); }
    // an amount is put in only under the asset it was meant for: if the panel does not offer that asset, the payer picks both
    if (want && amount && link.amt && (!panel || String(panel.value).toLowerCase() === String(want.value).toLowerCase())) { amount.value = link.amt; fire(amount, 'input'); }
  } finally { filling = false; }
  const note = at('cpay-link-note');
  if (note) note.style.display = '';
  let touched = false;
  const touch = () => { if (filling || touched) return; touched = true; if (note) note.style.display = 'none'; onTouched(); };
  for (const [node, type] of [[recipient, 'input'], [top, 'change'], [amount, 'input'], [panel, 'change'], [at('cpay-review-btn'), 'click']]) node?.addEventListener(type, touch);
  return true;
}
