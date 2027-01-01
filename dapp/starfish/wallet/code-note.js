// A withdrawal of ETH is paid as its block lands, with a little gas (the contract's PUSH_GAS, 10,000): an address that runs code may refuse it or need
// more, and the contract then holds the amount for that address until `withdraw` sends it on. What confirms a withdrawal says so when the address runs
// code, and where the page sends a held amount on (`sendsOn`: the one-file app's Settings panel, the Starfish page's Withdraw tab).
// `getCode(address)` reads the code; a read that fails or is slow adds nothing.
export const codeNote = (sendsOn) => `This address runs code (a contract, or an account that delegates to one). If it does not take ETH as the payment arrives, the Starfish contract holds the amount for it: ${sendsOn} Check that the code can send ETH out again: a payment cannot be taken back.`;
export const CODE_NOTE = codeNote('Settings, "A withdrawal that did not arrive", sends it on.');
export const CARD_CODE_NOTE = codeNote('with that address typed as the recipient, “Find a withdrawal that did not arrive” on the Withdraw tab finds it and sends it on.');
// A withdrawal as another coin pays from its escrow by force (the coin, and any ETH the swap does not use, reach the address whatever its code does), so
// there the note is that code which cannot send them out again keeps them: `codeNote` on the details.
export const SWAP_CODE_NOTE = 'This address runs code (a contract, or an account that delegates to one). What the swap pays, and what it does not use, is sent there whether or not that code can send it out again. Check that it can: a payment cannot be taken back.';
export const runsCode = async (address, getCode, waitMs = 6000) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(address || ''))) return false;
  const code = await Promise.race([getCode(address), new Promise((ok) => setTimeout(() => ok(null), waitMs))]);
  return typeof code === 'string' && /^0x[0-9a-f]{2,}$/i.test(code);
};
/// The details a spend is confirmed with, with the note added when its Ethereum address runs code: `note` on a plain ETH withdrawal (after what it already
/// says), `codeNote` on a withdrawal as another coin. `ran(address)` is told the address of a plain ETH withdrawal that runs code.
export async function withCodeNote(i, getCode, { waitMs = 6000, note = CODE_NOTE, ran = null } = {}) {
  try {
    const plain = i?.kind === 'send' && i.exit && i.asset === 'ETH', swap = i?.kind === 'exit-and-call';
    if (!plain && !swap) return i;
    if (!(await runsCode(plain ? i.recipient : i.to, getCode, waitMs))) return i;
    if (plain) try { ran?.(i.recipient); } catch { /* the caller's own */ }
    return plain ? { ...i, note: [i.note, note].filter(Boolean).join(' ') } : { ...i, codeNote: SWAP_CODE_NOTE };
  } catch { return i; }
}
