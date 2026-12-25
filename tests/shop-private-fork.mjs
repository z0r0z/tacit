// A private purchase at each of the two shops, end to end on a mainnet fork, through the parts that do it: a real listing off the live shelf, the order and the board entry the page makes
// (dapp/shop/cards.js), the API's own board (worker/src/shop-board.js), and the settle relay's own calls (worker-relay/src/lib/shop-solver.js), encoded as the relay encodes them. What it
// stands in for: the shielded pool's payout, by putting the price in the order's box. For each: the listing's id is the shop's, the board takes the order, an unpaid order is refused, a
// paid one hands the card to the fresh address, and a second buyer who paid too late is paid back.
//   PATH=~/.foundry/bin:$PATH FORK=<an Ethereum RPC> node tests/shop-private-fork.mjs        (needs worker-relay's packages: npm ci --prefix worker-relay)
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { keccak_256 } from '@noble/hashes/sha3';
import * as C from '../dapp/shop/cards.js';
import { makeShopBoard, listingId } from '../worker/src/shop-board.js';
import * as R from '../worker-relay/src/lib/shop-solver.js';
const { encodeFunctionData } = createRequire(new URL('../worker-relay/package.json', import.meta.url))('viem');

const PORT = 26000 + Math.floor(Math.random() * 900), A = `http://127.0.0.1:${PORT}`, FORK = process.env.FORK || 'https://ethereum-rpc.publicnode.com';
const API = 'https://api.tacit.finance/shop/listings', TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', V1 = C.CARDS_SHOP, V2 = C.CARDS_SHOP_V2;
let bad = 0;
const ok = (c, s) => { console.log(`${c ? '  ok  ' : 'FAIL  '} ${s}`); if (!c) bad++; }, same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim(), word = (v) => BigInt(v).toString(16).padStart(64, '0'), hex = (v) => '0x' + BigInt(v).toString(16);
const anvil = spawn('anvil', ['--port', String(PORT), '--fork-url', FORK, '--chain-id', '1', '--silent', '--no-storage-caching'], { stdio: 'ignore' });
process.on('exit', () => anvil.kill('SIGKILL'));
const rpc = async (method, params = []) => {
  const j = await (await fetch(A, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
};
for (let i = 0; ; i++) { try { await rpc('eth_chainId'); break; } catch { if (i > 80) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 300)); } }

const read = (to, data) => rpc('eth_call', [{ to, data }, 'latest']), addr = (w) => '0x' + w.slice(-40);
const relay = JSON.parse(cast('wallet', 'new', '--json'))[0].address;           // any address: a shop takes a fill from anyone
await rpc('anvil_impersonateAccount', [relay]); await rpc('anvil_setBalance', [relay, hex(10n ** 19n)]);
const send = async (to, data) => { const h = await rpc('eth_sendTransaction', [{ from: relay, to, data, gas: hex(3_000_000) }]); await rpc('evm_mine'); return rpc('eth_getTransactionReceipt', [h]); };
// the box paid, as the pool or the Tacit chain would pay it (TAC's balances sit under Solady's slot)
const pay = (box, eth, amount) => (eth ? rpc('anvil_setBalance', [box, hex(amount)]) : rpc('anvil_setStorageAt', [TAC, cast('keccak', '0x' + box.slice(2).toLowerCase() + '0000000000000000' + '87a211a2'), '0x' + word(amount)]));
const heldBy = async (box, eth) => BigInt(eth ? await rpc('eth_getBalance', [box, 'latest']) : await read(TAC, '0x70a08231' + word(box)));

const page = async (cursor) => (await (await fetch(`${API}?limit=100&cursor=${cursor}`)).json()).listings || [];
const shelf = [...await page(0), ...await page(100)];
const memKv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }; };
const board = makeShopBoard({ kv: memKv(), shop: V1, shopV2: V2 });

let ran = 0;
const used = new Set();                                    // a listing sells once
for (const [name, v2, eth] of [['the royalty shop, with ETH (shielded tETH)', true, true], ['the royalty shop, with TAC (the Tacit chain)', true, false], ['the first shop, with ETH', false, true], ['the first shop, with TAC', false, false]]) {
  console.log(`\n${name}`);
  const r = shelf.find((x) => !used.has(x.id) && (x.version === '2') === v2 && (eth ? x.priceEth : x.priceTac) !== '0');
  if (!r) { console.log('  (nothing is listed that way now)'); continue; }
  ran++; used.add(r.id);
  const L = { collection: r.collection, tokenId: BigInt(r.tokenId), seller: r.seller, priceTac: BigInt(r.priceTac), priceEth: BigInt(r.priceEth), tacCommit: r.tacCommit, ethCommit: r.ethCommit, payTo: r.payTo, expiry: BigInt(r.expiry), nonce: BigInt(r.nonce),
    ...(v2 ? { feeBps: Number(r.feeBps), royaltyBps: Number(r.royaltyBps) } : {}) };
  const shop = v2 ? V2 : V1, price = eth ? L.priceEth : L.priceTac, to = JSON.parse(cast('wallet', 'new', '--json'))[0].address, now = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
  ok(listingId(L, shop) === r.id, `${C.cardName(L.collection, L.tokenId)} at ${Number(price) / 1e18} ${eth ? 'ETH' : 'TAC'}: the board works out its id as the shop does`);
  const make = () => { const order = C.privateOrder({ id: r.id, recipient: to, price, eth, now }); return { order, entry: JSON.parse(JSON.stringify(C.boardEntry(L, r.sig, order))), box: C.boxAddress(shop, order, keccak_256) }; };
  const one = make(), posted = await board.post(one.entry);
  ok(posted.ok, `the board takes the order (${posted.error || 'ok'})`);
  if (!posted.ok) continue;
  const e = (await board.list(50)).find((x) => x.id === posted.id), at = R.isRoyaltyShop(e) ? V2 : V1;
  ok(same(at, shop), 'the relay reads off the listing which shop it is for');
  ok(same(addr(await read(at, C.boxOfData(one.order))), one.box), 'the page and the shop agree on the box');
  const fill = encodeFunctionData({ abi: R.shopAbi(e), ...R.fillCall(e) });
  ok(await rpc('eth_call', [{ from: relay, to: at, data: fill }, 'latest']).then(() => false, () => true), 'unpaid, the shop refuses the fill');
  await pay(one.box, eth, price);
  const f = await send(at, fill);
  ok(f.status === '0x1' && same(addr(await read(L.collection, C.ownerOfData(L.tokenId))), to), `paid, the relay's fill hands the card to the fresh address (${Number(f.gasUsed)} gas)`);
  const two = make();                                      // (the same order again: its box is empty once the first is filled)
  await pay(two.box, eth, price);
  const b = await send(at, encodeFunctionData({ abi: R.shopAbi(two.entry), ...R.refundCall(two.entry) }));
  ok(b.status === '0x1' && (await heldBy(two.box, eth)) === 0n, 'a second buyer who paid too late is paid back by the relay\'s refund');
}
ok(ran > 0, `${ran} of the 4 ways had a live listing to buy`);
console.log(bad ? `\n${bad} failed` : '\nall passed');
process.exit(bad ? 1 : 0);
