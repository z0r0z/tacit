// The shop's offer calls and reads (dapp/shop/offers.js) against the REAL zSwap Floorboard, TAC and Project Zombi on a mainnet fork: a floor offer in TAC is made, shown to a
// holder as an offer for his card, accepted, and the card is the bidder's; a one-card offer in ETH is made and cancelled. Every call is built by the page's own code.
//   FORK=<rpc that serves state> node tests/shop-offers-fork.mjs        (needs foundry's `anvil`; Node 22)
import { spawn } from 'node:child_process';
import { FLOOR, bidData, hitNftData, cancelBidData, getBidsData, nextIdData, decodeBids, offersFor, floorBest, offerTerms, mineOpen } from '../dapp/shop/offers.js';

const FORK = process.env.FORK || 'https://ethereum-rpc.publicnode.com', PORT = 8561, RPC = `http://127.0.0.1:${PORT}`;
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', ZOMBI = '0x000000000000765241E6295cd414DEaBd647A1a1', RESERVE = '0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2';
const SELLER = '0x5E11E4000000000000000000000000000000A001', BUYER = '0xB0B0000000000000000000000000000000000B01', E18 = 10n ** 18n;
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'ok' : 'FAIL'} - ${m}`); if (!c) fails++; };
const rpc = async (method, params = []) => { const j = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data }); return j.result; };
const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const send = async (from, to, data, value = 0n) => { const h = await rpc('eth_sendTransaction', [{ from, to, data, value: '0x' + value.toString(16), gas: '0x7a1200' }]); let r = null; for (let i = 0; i < 100 && !r; i++) { r = await rpc('eth_getTransactionReceipt', [h]); if (!r) await new Promise((x) => setTimeout(x, 100)); } if (!r || r.status !== '0x1') throw new Error('reverted or not mined ' + h); return r; };
const w = (v) => BigInt(v).toString(16).padStart(64, '0'), a = (x) => x.slice(2).toLowerCase().padStart(64, '0');
const ownerOf = async (id) => '0x' + (await call(ZOMBI, '0x6352211e' + w(id))).slice(26);
const bal = async (t, who) => BigInt(await call(t, '0x70a08231' + a(who)));

const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(PORT), '--silent', '--auto-impersonate', '--no-rate-limit'], { stdio: 'ignore' });
try {
  for (let i = 0; i < 60; i++) { try { await rpc('eth_blockNumber'); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  const sells = (c) => c.toLowerCase() === ZOMBI.toLowerCase();
  // a real Zombi to the seller; TAC to the buyer from the reserve; ETH to both
  let card = 0n;
  for (let i = 1n; i < 600n && !card; i++) { try { const o = await ownerOf(i); if (BigInt(o) !== 0n && (await rpc('eth_getCode', [o, 'latest'])) === '0x') { await rpc('anvil_setBalance', [o, '0x56bc75e2d63100000']); await send(o, ZOMBI, '0x23b872dd' + a(o) + a(SELLER) + w(i)); card = i; } } catch { /* not minted */ } }
  ok(card !== 0n && (await ownerOf(card)).toLowerCase() === SELLER.toLowerCase(), `the seller holds Zombi ${card}`);
  for (const x of [SELLER, BUYER]) await rpc('anvil_setBalance', [x, '0x56bc75e2d63100000']);
  await rpc('anvil_setBalance', [RESERVE, '0x56bc75e2d63100000']);
  await send(RESERVE, TAC, '0xa9059cbb' + a(BUYER) + w(100n * E18));
  await send(SELLER, ZOMBI, '0xa22cb465' + a(FLOOR) + w(1));        // setApprovalForAll(board, true)
  await send(BUYER, TAC, '0x095ea7b3' + a(FLOOR) + 'f'.repeat(64));  // approve(board, max)

  // 1. a floor offer in TAC, made with the page's own call
  const first = BigInt(await call(FLOOR, nextIdData()));
  const t = offerTerms({ collection: ZOMBI, tac: TAC, startPrice: 8n * E18, endPrice: 12n * E18, seconds: 86400 });
  const before = await bal(TAC, BUYER);
  await send(BUYER, FLOOR, bidData(t.terms));
  ok(before - (await bal(TAC, BUYER)) === t.escrow, 'the ceiling (12 TAC) is locked by the board');
  let bids = decodeBids(await call(FLOOR, getBidsData(first, first + 1n)));
  ok(bids.length === 1 && bids[0].bidder === BUYER.toLowerCase() && bids[0].ids.length === 0 && bids[0].takeable === true && bids[0].endPrice === 12n * E18, 'the board answers with the bid, decoded');
  const now = Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
  let o = offersFor(bids, { collection: ZOMBI, tokenId: card, now, tac: TAC, sells });
  ok(o.length === 1 && o[0].anyId && !o[0].eth && o[0].climbs && o[0].pays >= 8n * E18 && o[0].pays < 8n * E18 + E18 / 100n, `the holder's card shows it as an offer of about ${Number(o[0]?.pays) / 1e18} TAC`);
  ok(floorBest(bids, { now, tac: TAC, sells })[ZOMBI.toLowerCase()].tac.id === first, 'and as the best floor offer');
  ok(mineOpen(bids, BUYER, now).length === 1, 'and the buyer has it open');

  // 2. accepted: the holder sells his card into it
  const sellerBefore = await bal(TAC, SELLER);
  await send(SELLER, FLOOR, hitNftData(first, [card], o[0].pays, false));
  ok((await ownerOf(card)).toLowerCase() === BUYER.toLowerCase(), 'the card is the bidder\'s');
  const got = (await bal(TAC, SELLER)) - sellerBefore;
  ok(got >= o[0].pays && got < 12n * E18, `the holder was paid ${Number(got) / 1e18} TAC (the offer, at the moment of the sale)`);
  ok(before - (await bal(TAC, BUYER)) === got, 'and the bidder paid exactly that: the unspent escrow came back');
  bids = decodeBids(await call(FLOOR, getBidsData(first, first + 1n)));
  ok(offersFor(bids, { collection: ZOMBI, tokenId: card, now: now + 5, tac: TAC, sells }).length === 0, 'a filled offer is no longer shown');

  // 3. a one-card offer in ETH, made and cancelled
  const id2 = BigInt(await call(FLOOR, nextIdData()));
  const e = offerTerms({ collection: ZOMBI, tokenId: card, eth: true, tac: TAC, startPrice: 4n * 10n ** 15n, endPrice: 6n * 10n ** 15n, seconds: 3 * 86400 });
  const ethBefore = BigInt(await rpc('eth_getBalance', [BUYER, 'latest']));
  await send(BUYER, FLOOR, bidData(e.terms), e.escrow);
  bids = decodeBids(await call(FLOOR, getBidsData(id2, id2 + 1n)));
  o = offersFor(bids, { collection: ZOMBI, tokenId: card, now: now + 10, tac: TAC, sells });
  ok(o.length === 1 && o[0].eth && !o[0].anyId && o[0].ids[0] === card, 'an offer in ETH on one card is shown for that card');
  ok(offersFor(bids, { collection: ZOMBI, tokenId: card + 1n, now: now + 10, tac: TAC, sells }).length === 0, 'and for no other');
  await send(BUYER, FLOOR, cancelBidData(id2, true));
  const ethAfter = BigInt(await rpc('eth_getBalance', [BUYER, 'latest']));
  ok(ethBefore - ethAfter < e.escrow, 'cancelled with cancelUnwrap: the escrow comes back as ETH (what is lost is less than the escrow: gas only)');
  bids = decodeBids(await call(FLOOR, getBidsData(id2, id2 + 1n)));
  ok(offersFor(bids, { collection: ZOMBI, tokenId: card, now: now + 20, tac: TAC, sells }).length === 0, 'and it is no longer shown');
  // 4. a plain `cancel` of an ETH bid pays the escrow back as WETH (why the page calls cancelUnwrap for ETH offers)
  const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', id3 = BigInt(await call(FLOOR, nextIdData()));
  await send(BUYER, FLOOR, bidData(e.terms), e.escrow);
  const wBefore = await bal(WETH, BUYER);
  await send(BUYER, FLOOR, cancelBidData(id3, false));
  ok((await bal(WETH, BUYER)) - wBefore === e.escrow, 'a plain cancel of an ETH bid returns the escrow as WETH');
} catch (e) { console.log('FAIL - ', e.message, e.data || ''); fails++; }
finally { anvil.kill(); }
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
