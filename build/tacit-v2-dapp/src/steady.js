// Opening the account with a wallet signature. The account's root is made from the signature itself, so the same account opens again only for a wallet that
// signs the same message the same way every time. Most do. One that does not (some hardware, card and shared-key wallets) would open a new, empty account
// at every visit, and what was deposited through the first could never be opened again. This page cannot be changed once it is stored, so it checks:
//   - the first time an account is opened in this browser, the wallet is asked to sign twice, and the account opens only when both signatures give the
//     same root. A mark of that root is then kept (an HMAC under the root: it says nothing of the root, and only the root can make it);
//   - later, one signature is enough when its root gives the kept mark;
//   - a root that does not give the kept mark is asked for a second time too. Two that differ are refused. Two that agree are a wallet that signs
//     differently from the last visit: the reader is told this is another account than the one opened before, and chooses.
// The mark sits in the browser's own storage on every origin: another page there can remove it (the wallet is then asked twice again) or spoil it (the
// reader is then asked), and cannot make one that matches. Its name is a hash of the account's address, so the storage does not list addresses.
import { sha256, hmac, bytesToHex } from '/vendor/tacit-deps.min.js';

const enc = (s) => new TextEncoder().encode(s);
const LABEL = 'tacit-v2-dapp opened v1';
export const markOf = (root) => bytesToHex(hmac(sha256, root, enc(LABEL))).slice(0, 32);
export const slotOf = (address) => `tacit-v2-dapp-opened:${bytesToHex(sha256(enc(`${LABEL}:${String(address || '').toLowerCase()}`))).slice(0, 24)}`;
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const get = (store, k) => { try { return store?.getItem(k) || null; } catch { return null; } };

export const UNSTEADY = 'Your wallet signed the same message two different ways. A Starfish account opened by signature is only as steady as that signature: what you deposit could not be opened again. Nothing was opened. Use a wallet that signs the same way every time, or use a recovery phrase instead (24 words, under the sign-in button) and pay from this wallet.';

/// -> the account's root. `sign()` asks the wallet once and gives the root of that signature; `account()` is the address it signed as; `step(n)` is told
/// which signature is being asked (1 or 2); `changed()` asks the reader whether to open an account other than the one opened here before.
export async function steadyRoot({ sign, account, store = null, step = () => {}, changed = async () => false }) {
  step(1);
  const first = await sign();
  const wipe = (...xs) => { for (const x of xs) try { x?.fill?.(0); } catch { /* not bytes */ } };
  let slot = null, kept = null;
  try {
    slot = slotOf(await account());
    kept = get(store, slot);
    const mark = markOf(first);
    if (kept && kept === mark) return first;
    step(2);
    const second = await sign();
    const agree = same(first, second);
    wipe(second);
    if (!agree) throw Object.assign(new Error(UNSTEADY), { code: 'UNSTEADY' });
    if (kept && !(await changed())) throw Object.assign(new Error('Cancelled. Nothing was opened.'), { code: 4001 });
    try { store?.setItem(slot, mark); } catch { /* not kept: the wallet is asked twice again next time */ }
    return first;
  } catch (e) { wipe(first); throw e; }
}
// "Disconnect and clear" removes the mark with the rest of what the page kept for the account
export const forgetOpened = (address, store) => { if (address) try { store?.removeItem(slotOf(address)); } catch { /* none */ } };
