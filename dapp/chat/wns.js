// The Wei Name Service calls behind "your .wei name": what a name costs, the two steps that register one (commit, then
// reveal at least a minute later) and the call that makes it the name an address goes by. No DOM here, so that the same
// bytes can be run against the contract on a fork (tests/chat-wns-fork.mjs).
import { keccak_256, bytesToHex } from '../vendor/tacit-deps.min.js';

export const WNS = '0x0000000000696760e15f265e828db644a0c242eb';
export const MIN_AGE = 60, MAX_AGE = 86400;   // seconds a commitment must wait, and stays good
export const YEAR_NOTE = 'A name lasts a year and can be renewed at wei.domains.';

const utf8 = (s) => new TextEncoder().encode(s);
const hash = (bytes) => '0x' + bytesToHex(keccak_256(bytes));
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const bytesOf = (hex) => Uint8Array.from(hex.replace(/^0x/, '').match(/../g) || [], (h) => parseInt(h, 16));
const selector = (signature) => hash(utf8(signature)).slice(0, 10);
const tail = (s) => { const b = utf8(s); return word(b.length) + bytesToHex(b).padEnd(Math.ceil(b.length / 32) * 64, '0'); };

// What is offered here: plain lowercase names. The contract allows more, which is claimed at wei.domains.
export const cleanLabel = (typed) => String(typed || '').trim().toLowerCase().replace(/\.wei$/, '');
export const validLabel = (label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);

const WEI_NODE = hash(new Uint8Array([...new Uint8Array(32), ...keccak_256(utf8('wei'))]));
export const tokenId = (label) => BigInt(hash(new Uint8Array([...bytesOf(WEI_NODE), ...keccak_256(utf8(label))])));
export const commitmentOf = (label, owner, secret) => hash(bytesOf(word(0x60) + word(owner) + word(secret) + tail(label)));

export const commitData = (commitment) => selector('commit(bytes32)') + word(commitment);
export const revealData = (label, secret) => selector('reveal(string,bytes32)') + word(0x40) + word(secret) + tail(label);
export const primaryData = (id) => selector('setPrimaryName(uint256)') + word(id);

// read(data) -> the hex the contract returns
export async function available(read, label) {
  return BigInt(await read(selector('isAvailable(string,uint256)') + word(0x40) + word(0) + tail(label))) === 1n;
}
// the fee by length, plus what a lapsed name still carries (which only falls)
export async function price(read, label) {
  const [fee, premium] = await Promise.all([
    read(selector('getFee(uint256)') + word(utf8(label).length)),
    read(selector('getPremium(uint256)') + word(tokenId(label))),
  ]);
  return BigInt(fee) + BigInt(premium);
}
export async function committedAt(read, commitment) {
  return Number(BigInt(await read(selector('commitments(bytes32)') + word(commitment))));
}
const address = (hex) => '0x' + String(hex).slice(-40).toLowerCase();
// whether `account` may take this name as its own: it holds it, or the name points at it
export async function canUse(read, label, account) {
  const id = word(tokenId(label)), me = account.toLowerCase();
  const points = await read(selector('resolve(uint256)') + id);
  if (address(points) === me) return true;
  if (BigInt(points) === 0n) return false;   // not registered, or lapsed
  return address(await read(selector('ownerOf(uint256)') + id)) === me;
}
export const ether = (wei) => {
  const s = wei.toString().padStart(19, '0'), whole = s.slice(0, -18), frac = s.slice(-18).replace(/0+$/, '').slice(0, 6);
  return (frac ? whole + '.' + frac : whole) + ' ETH';
};
