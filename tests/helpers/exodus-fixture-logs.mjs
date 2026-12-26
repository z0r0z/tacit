// The exodus fixture's blocks (contracts/starfish/test/fixtures/tacit-blocks-v2-exodus.json) as the `Published` logs the landing contract
// emits, for the tests of the leader-free rebuild (dapp/starfish/wallet/exodus-local.js and its use in the wallet).
import { readFileSync } from 'node:fs';
import { PUBLISHED_TOPIC } from '../../dapp/starfish/wallet/exodus-local.js';

export const unhex = (s) => Uint8Array.from(Buffer.from(String(s).replace(/^0x/, ''), 'hex'));
export const hex = (u) => '0x' + Buffer.from(u).toString('hex');
export const cat = (...xs) => { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let a = 0; for (const x of xs) { o.set(x, a); a += x.length; } return o; };
export const readFixture = (name) => JSON.parse(readFileSync(new URL(`../../contracts/starfish/test/fixtures/${name}`, import.meta.url), 'utf8'));

// `Published(uint256 indexed height, bytes publicValues, Lists lists)` as the contract emits it: abi.encode(bytes, Lists) with nine dynamic members
const pad = (u) => cat(u, new Uint8Array((32 - (u.length % 32)) % 32));
const w32 = (n) => { const u = new Uint8Array(32); let x = BigInt(n); for (let i = 31; i >= 0; i--) { u[i] = Number(x & 0xffn); x >>= 8n; } return u; };
const bytesEnc = (u) => cat(w32(u.length), pad(u));
const wordsEnc = (u) => cat(w32(u.length / 32), u);
/// One fixture block (`fx.blocks[i]`) as its log at `height`, from the fixture's landing contract.
export function publishedLog(fx, b, height) {
  const lists = [unhex(b.leaves), unhex(b.memos), unhex(b.nullifiers), unhex(b.anchors), unhex(b.deposits), unhex(b.exits), new Uint8Array(0), new Uint8Array(0), new Uint8Array(0)];
  const enc = [bytesEnc(lists[0]), bytesEnc(lists[1]), wordsEnc(lists[2]), wordsEnc(lists[3]), bytesEnc(lists[4]), bytesEnc(lists[5]), wordsEnc(lists[6]), bytesEnc(lists[7]), bytesEnc(lists[8])];
  let at = 32 * 9; const heads = enc.map((e) => { const h = w32(at); at += e.length; return h; });
  const tuple = cat(...heads, ...enc), pvEnc = bytesEnc(unhex(b.publicValues));
  return { address: fx.lander, topics: [PUBLISHED_TOPIC, hex(w32(height))], data: hex(cat(w32(64), w32(64 + pvEnc.length), pvEnc, tuple)), blockNumber: '0x1' };
}
