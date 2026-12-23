// Asking for another NFT collection to be sold in the shop (contracts/src/CollectionRequests.sol, CREATE3 through CreateX from the Tacit deployer, Sourcify-verified,
// tx 0xb2edff52058b90daca9cc05e0b96aed49dbb9e77a858c456f2ee00a581d48a79). The request costs a TAC fee, held in the contract until the shop's owner accepts it (fee to
// the reserve, the collection then allowed in the shop itself), declines it (fee back, or to the reserve for one that was never a real collection), or 90 days pass
// with nothing decided (the requester takes it back). Nothing here touches the page or the wallet: the calldata and the arithmetic, so a test can check each against
// the contract.
export const COLLECTION_REQUESTS = '0x549Bf3E2Ab56827FC0F3162cf414B796C09B3Ea8';
export const REVIEW_WINDOW = 90 * 86400;      // seconds; contracts/src/CollectionRequests.sol REVIEW_WINDOW
export const MAX_MEMO = 512;                  // bytes; contracts/src/CollectionRequests.sol MAX_MEMO
export const MAX_FEE = 100_000n * 10n ** 18n; // contracts/src/CollectionRequests.sol MAX_FEE
export const REQUEST_STATES = ['none', 'pending', 'accepted', 'declined', 'reclaimed'];

const SEL = {
  request: '0x0b2d29fb', requestWithPermit: '0x936631b7', requests: '0x74adad1d', fee: '0xddca3f43', reclaim: '0xfc772c8b',
  allowed: '0xd63a8e11', open: '0xfcfff16f', supportsInterface: '0x01ffc9a7', code: null,
};
const ERC721_INTERFACE_ID = '0x80ac58cd';

const strip = (h) => String(h ?? '').replace(/^0x/i, '').toLowerCase();
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addrWord = (a) => strip(a).padStart(64, '0');
const b32 = (h) => strip(h || '0x').padStart(64, '0');
const tail = (hex) => { const d = strip(hex); return word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64 || 64, '0'); };
export const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a));
export const sameAddress = (a, b) => isAddress(a) && isAddress(b) && a.toLowerCase() === b.toLowerCase();

// a memo (a link, a contact) as the bytes the contract keeps, from plain text typed into a field
export const memoBytes = (text) => Array.from(new TextEncoder().encode(String(text || '')), (b) => b.toString(16).padStart(2, '0')).join('');
export const memoTooLong = (text) => memoBytes(text).length / 2 > MAX_MEMO;

export const requestData = (collection, memoHex) => SEL.request + addrWord(collection) + word(2 * 32) + tail(memoHex);
export const requestWithPermitData = (collection, memoHex, { deadline, v, r, s }) =>
  SEL.requestWithPermit + addrWord(collection) + word(6 * 32) + word(deadline) + word(v) + b32(r) + b32(s) + tail(memoHex);
export const reclaimData = (collection) => SEL.reclaim + addrWord(collection);
export const feeData = () => SEL.fee;
export const requestsData = (collection) => SEL.requests + addrWord(collection);
export const shopAllowedData = (collection) => SEL.allowed + addrWord(collection);
export const shopOpenData = () => SEL.open;
export const supportsErc721Data = () => SEL.supportsInterface + ERC721_INTERFACE_ID.slice(2).padEnd(64, '0');

// requests(address) -> (address requester, uint64 at, uint8 state, uint128 paid): four plain words, nothing dynamic
export function decodeRequest(hex) {
  const h = strip(hex);
  if (h.length < 64 * 4) return null;
  const w = (i) => h.slice(64 * i, 64 * (i + 1));
  const requester = '0x' + w(0).slice(24), at = Number(BigInt('0x' + w(1))), state = Number(BigInt('0x' + w(2))), paid = BigInt('0x' + w(3));
  return { requester, at, state: REQUEST_STATES[state] || 'none', paid };
}
export function decodeBool(hex) { const h = strip(hex); return h.length >= 64 ? BigInt('0x' + h.slice(0, 64)) !== 0n : null; }
export function decodeWord(hex) { const h = strip(hex); return h.length >= 64 ? BigInt('0x' + h.slice(0, 64)) : null; }

// how long until a pending request can be reclaimed, or 0 once it can
export const reclaimableIn = (at, now = Math.floor(Date.now() / 1000)) => Math.max(0, at + REVIEW_WINDOW - now);

// ── what the contract says when it refuses ──
const REFUSALS = {
  '0x972231f0': 'That is not a usable collection address.',
  '0xc7ab83ae': 'That contract does not say it is an ERC-721.',
  '0x6a4648d7': 'The shop already sells that collection.',
  '0x965f8d94': 'A request for that collection is already open.',
  '0x7dc6505a': 'That request is not open any more.',
  '0xe39da59e': 'Only the one who asked can reclaim that request.',
  '0x6fed7d85': 'The review window has not passed yet.',
  '0x3fd3f150': 'That note is too long.',
  '0x917f1a53': 'That is not a usable fee.',
  '0x83b79332': 'This does not take ETH.',
};
export const requestRefusal = (data) => REFUSALS[String(data || '').slice(0, 10).toLowerCase()] || null;
