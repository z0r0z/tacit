// A private buy on the shop's Zombis tab: the price is paid from the buyer's shielded tETH, so nothing on chain ties the buyer's balance to the card. The page
// opens the buyer's Tacit key (as /teth/ does), picks a tETH note, names an order for the card (where it goes, where a refund goes, a deadline), works out the
// order's box itself, posts the order to the API's board and pays the box from the note: an unwrap that pays exactly the price to the box, the relay's fee on
// top, the rest kept as a hidden change note. The settle relay then calls the shop's `fill`, which hands over the card and pays the seller in the same
// transaction; an order that cannot fill by its deadline is paid back by the relay to the refund address. The page waits for the card to arrive.
//
// What keeps it private, beyond the pool itself:
//  - the order and every relay call go through the private route (private-route.js), so the API sees a forwarder, not the buyer; an order that the route cannot
//    carry is not sent at all, and the chain reads of the buy (the arrival check) go through the route's own read gateway;
//  - the unwrap's witness is sealed to Tacit's prover machine (sealed-input.js), so the relay and the API never see the note; with no prover machine taking sealed
//    work the buy stops before anything is sent;
//  - the box is worked out here (cards.js boxAddress), so no node is asked a question that names the order or its recipient;
//  - the recipient is never defaulted: it must not be a wallet connected here, the wallet the key was opened with, or an address already used this session;
//  - the note that pays is the oldest that covers the price and never one worth exactly the spend; the relay's fee is its gas floor alone (a fee in basis points
//    would show the buyer's holder tier); the order's deadline is rounded to ten minutes.
//
// The key, the pool module, the route and the API are loaded or reached through what is passed in, so a test can stand in for them.
import { owedData, nftBalanceData, chainPayLink, CARDS_CHAIN, ownerOfData, boxOfData, decodeAddress, pinFee, privateOrder, boardEntry, TETH_ID, UNIT, amountText, sameAddress, cardName, boxAddress, probeOrder, recipientProblem,
  pickPrivateNote, coarseDeadline } from '/shop/cards.js?cb=e738fbaf';

const API = 'https://api.tacit.finance';
const NODE = 'https://ethereum-rpc.publicnode.com';      // where a chain read goes when the route cannot carry it (public data only: nothing of the order)

export function makePrivateBuy({ conn, rpc, esc, loadKey = () => import('/trade/key.js?cb=51bee002'), loadUx = () => import('/trade/poolux.js?cb=59d125e5'),
  loadRoute = () => import('/private-route.js?cb=417ff54f'), loadSeal = () => Promise.all([import('/sp1-stdin.js'), import('/sealed-input.js?cb=e46f5303'), import('/vendor/tacit-deps.min.js')]),
  loadHash = () => import('/vendor/tacit-deps.min.js'), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Math.floor(Date.now() / 1000) }) {
  let buying = 0;                                          // a buy under way counts as use: its key is not locked for want of a click
  let session = null, keyMod = null, routeP = null;
  const boxChecked = new Set();                          // the shops whose box arithmetic was checked this session
  // Keep listing IDs and generic warnings in this page only, even across account switches.
  const payments = new Map();
  let details = new Map();
  const forgetPaymentDetails = () => { details = new Map(); };
  const paymentWarning = id => (payments.get(id) || '') + (details.get(id)?.suffix || '');
  // Only a known settlement in this session can be acknowledged. A still-pending transfer could land later.
  function acknowledgeRefund({ order, box }) {
    const id = order.listing, paid = details.get(id);
    if (!paid || paid.box !== box || !order.eth) return null;
    return () => {
      if (details.get(id) !== paid) return false;
      details.delete(id);
      return payments.delete(id);
    };
  }
  const checkPayment = 'Do not pay again. Check wallet activity and any saved private order receipt.';
  const used = [];                                          // recipients this session has sent a card to
  const ethText = (wei, dp = 6) => amountText(wei, dp);

  // the private route: a fetch for the API that never falls back to an open POST, and a chain reader through the read gateway
  const route = () => (routeP ||= loadRoute().then((m) => {
    const noOpenPost = (u, i = {}) => (String(i.method || 'GET').toUpperCase() === 'POST'
      ? Promise.reject(Object.assign(new Error('The private route is not answering, so nothing was sent. Try again in a minute.'), { quiet: false }))
      : fetch(u, i));
    const api = m.apiFetch({ fetchImpl: noOpenPost });
    const chainFetch = m.walletRpcFetch(1);
    const read = async (method, params) => {
      const r = await chainFetch(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const j = await r.json();
      if (j?.error) throw new Error(j.error.message || 'the node refused the read');
      return j?.result;
    };
    return { api, read };
  }).catch((e) => { routeP = null; throw e; }));

  // the sealer the relay uses for every op of this buy: the stdin sealed to a prover machine's key, or the buy stops (it is never sent in the open)
  async function sealOp({ type, op, memos }) {
    const [sp, si, deps] = await loadSeal();
    let board = null;
    // which prover machine takes sealed work, asked through the route (the API sees a forwarder at the moment of a buy, not this IP)
    try { board = await (await (await route()).api(`${API}/prover/board`, { cache: 'no-store' })).json(); } catch { /* none */ }
    const w = si.pickWorker(board);
    if (!w) throw Object.assign(new Error('Tacit’s prover machine is not taking sealed work right now, so nothing was paid. Try again in a few minutes.'), { code: 'sealed_unavailable' });
    const memoHashes = (memos || []).map((m) => '0x' + deps.bytesToHex(deps.keccak_256(deps.hexToBytes(String(m).replace(/^0x/, '')))));
    return { worker: w.name, ...await si.sealTo({ secp: deps.secp, pubkey: w.pubkey, stdin: sp.stdinFor(type, { ...op, memoHashes }) }) };
  }

  // the Tacit key: opened once and kept for the tab, by the same sheet the other pages use
  async function openKey(say) {
    keyMod ||= await loadKey();
    session ||= keyMod.makeKeySession({ moved: (why) => { session.lock(); say(esc(why), true); }, busy: () => buying > 0 });
    await session.ready?.();
    if (!session.unlocked) {
      say('Open your Tacit wallet in the sheet: the tETH that pays is in it.', false, 0);
      const pick = (list) => { const mine = conn.wallet.available?.().find((w) => w.provider === conn.W.prov)?.info?.uuid; return mine && list.some((y) => y.uuid === mine) ? mine : keyMod.pickWalletSheet(list); };
      try { await keyMod.signInSheet(session, { pick }); } catch (e) { if (e === keyMod.Cancelled || e?.code === 4001) throw Object.assign(new Error('The Tacit wallet was not opened. Nothing was paid.'), { quiet: true }); throw e; }
    }
    if (!session.unlocked) throw Object.assign(new Error('The Tacit wallet was not opened. Nothing was paid.'), { quiet: true });
    return session;
  }

  // What paying `price` (wei) from tETH takes: the note that pays, the relay's fee (its gas floor, pinned so the box receives exactly the price), and what is held.
  async function plan(ux, priv, price) {
    const r = await ux.balance(priv, { cbtc: false, bridge: false });
    const notes = r.byAsset?.[TETH_ID]?.notes || [];
    const units = BigInt(price) / UNIT, floor = BigInt(await ux.quoteOpFee('cETH', 'sendunwrap'));
    const fee = pinFee(units, (u) => BigInt(ux.quoteUnwrapFee(u, 'cETH', { feeBps: 0n, minFee: floor }).fee));
    const need = units + fee, note = pickPrivateNote(notes, need);
    const total = notes.reduce((s, n) => s + BigInt(n.value), 0n), largest = notes.reduce((m, n) => (BigInt(n.value) > m ? BigInt(n.value) : m), 0n);
    return { units, fee, need, note, total, largest };
  }

  // The box, worked out here; once a session for each shop the page's arithmetic is checked against it with an order that means nothing.
  async function boxFor(shop, order, read) {
    const { keccak_256 } = await loadHash();
    if (!boxChecked.has(shop)) {
      const probe = probeOrder();
      const theirs = decodeAddress(await read('eth_call', [{ to: shop, data: boxOfData(probe) }, 'latest']));
      if (!sameAddress(theirs, boxAddress(shop, probe, keccak_256))) throw new Error('This page and the shop disagree on where an order is paid. Nothing was paid; reload the page.');
      boxChecked.add(shop);
    }
    return boxAddress(shop, order, keccak_256);
  }

  // -> { recipient, box, order, arrived } once the box is paid (`arrived` resolves true when the card is at the recipient, false at the order's deadline, when the
  // relay pays the price back); throws with words for the page otherwise. `say(html, bad, step)` speaks to the buyer: step 0 opens the wallet, 1 posts the order, 2 proves and pays (3, the card on
  // its way, is the page's own word).
  // `check(read)`: the listing still able to sell, read through the route's chain reader (true or false)
  async function buy(o) { buying++; try { return await buyNow(o); } finally { buying--; } }
  async function buyNow({ x, shop, to, say, onOrder, check = null, current = () => true }) {
    if (paymentWarning(x.id)) throw new Error(paymentWarning(x.id));
    const L = x.listing, price = BigInt(L.priceEth);
    if (price === 0n || price % UNIT !== 0n) throw new Error('This card has no ETH price to pay from tETH.');
    const connected = [conn.W.account, ...(conn.W.accounts || [])].filter(Boolean);
    let why = recipientProblem(to, { shop, collection: L.collection, connected, used });
    if (why) throw new Error(why);
    const k = await openKey(say);
    why = recipientProblem(to, { shop, collection: L.collection, connected, keyAddress: k.key?.mode === 'eth' ? k.key.address : null, used });
    if (why) throw new Error(why);
    const R = await route();
    if (check && !(await check(R.read))) throw new Error('That one is gone: sold, taken off sale, or no longer in the seller\'s wallet. Nothing was paid.');
    say('Reading your tETH.', false, 0);
    globalThis.__tacitRelayFetch = R.api;               // the relay's calls for this buy (its quote, the job, its status) go through the route
    const ux = await (await loadUx()).getUx();
    ux.relay?.useSealer?.(sealOp);
    const p = await plan(ux, k.priv(), price);
    if (!p.note) {
      const short = p.total > p.need
        ? `Your tETH is in several notes and none holds enough on its own. A private buy pays from one note: <a href="/#portfolio">combine them on the front page</a>, then give them time in the pool before buying.`
        : `Your tETH does not cover this card and the relay's fee. <a href="/teth/">Make more ETH private</a>: a round amount, left in the pool a while before buying, is harder to tie to this buy.`;
      throw Object.assign(new Error(short), { html: true });
    }
    const order = { ...privateOrder({ id: x.id, recipient: to, price, now: now() }), deadline: coarseDeadline(now()) };
    const box = await boxFor(shop, order, R.read);

    // the order first: the relay hands the card over once the box is paid, and pays the box back if it never can
    if (!current()) throw new Error('Account changed before posting the order.');
    say('Posting the order to the relay, through the private route.', false, 1);
    let res = null;
    try { res = await (await R.api(`${API}/shop/order`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(boardEntry(L, x.sig, order)) })).json(); }
    catch (e) { throw new Error(`${e?.message || 'The relay could not be reached.'} Nothing was paid.`); }
    if (!res?.ok) throw new Error(`The relay's order board did not take it (${res?.error || 'no answer'}). Nothing was paid.`);
    try { onOrder?.(shop, order, box); } catch { /* an optional download must not interrupt payment */ }

    say(`Paying ${esc(ethText(price))} ETH from your tETH, with ${esc(ethText(p.fee * UNIT))} to the relay. The proof is sealed to Tacit’s prover machine and takes a few minutes: keep this page open.`, false, 2);
    if (!current()) throw new Error('Account changed before payment.');
    const sessionDetails = details;
    function rememberSettlement(txHash) {
      if (current() && sessionDetails === details) {
        const suffix = typeof txHash === 'string' && /^0x[0-9a-f]{64}$/i.test(txHash) ? ' Transaction: ' + txHash : '';
        details.set(x.id, { box, suffix });
      }
    }
    try {
      await ux.sendUnwrap({ note: p.note, walletPriv: k.priv(), recipient: box, amount: p.need, feeOpts: { feeBps: 0, minFee: p.fee }, wait: true });
    } catch (e) {
      if (e?.settleResult) {
        const reason = e.memoCheck?.ok === false ? 'the emitted memos differ' : 'the memos could not be verified';
        payments.set(x.id, "The tETH payment settled but " + reason + ". Keep the note's opening, the chain cannot recover it. " + checkPayment);
        rememberSettlement(e.settleResult.txHash);
      } else if (e?.broadcastHashes?.length || e?.unreachable || e?.open || e?.queued ||
          /settle timed out|status polling for job|relay lost the job|settle held|broadcast and possibly still pending/i.test(e?.message || '')) {
        payments.set(x.id, 'The tETH payment may still settle. ' + checkPayment);
      } else throw e;
      used.push(to);
      throw new Error(paymentWarning(x.id));
    }
    payments.set(x.id, 'The tETH payment settled. Confirm card delivery separately. ' + checkPayment);
    rememberSettlement();
    used.push(to);                                       // the address is spent once the box is paid, not before (a failed proof leaves it free to use again)
    const until = Number(order.deadline);
    const arrived = (async () => {
      while (now() < until) {
        const owner = decodeAddress(await R.read('eth_call', [{ to: L.collection, data: ownerOfData(L.tokenId) }, 'latest']).catch(() => null));
        if (sameAddress(owner, to)) return true;
        await sleep(20000);
      }
      return false;
    })();
    return { recipient: to, box, order, arrived };
  }

  // Paying from the Tacit chain: the order is made and posted here (the card to `to`, the price a TAC exit to the order's box), and the buyer pays it from their Tacit
  // wallet on the page the link opens, with the address and amount filled in. Nothing is paid by this call. -> { box, order, recipient, link, watch }
  // `watch(onState, stop)`: reads, through the same private route, whether the box's TAC has landed (state 'landed': owed by the chain or already in the box) and whether
  // the card is at the recipient (state 'arrived'), until the order's deadline; resolves with the last state ('arrived' or 'expired').
  async function prepareChain({ x, shop, to, tac, say, onOrder, check = null, origin = location.origin }) {
    const L = x.listing, price = BigInt(L.priceTac);
    if (price === 0n || price % UNIT !== 0n) throw new Error('This card has no TAC price to pay from the Tacit chain.');
    const connected = [conn.W.account, ...(conn.W.accounts || [])].filter(Boolean);
    const why = recipientProblem(to, { shop, collection: L.collection, connected, used });
    if (why) throw new Error(why);
    const R = await route();
    if (check && !(await check(R.read))) throw new Error('That one is gone: sold, taken off sale, or no longer in the seller\'s wallet. Nothing was paid.');
    const order = { ...privateOrder({ id: x.id, recipient: to, price, eth: false, now: now() }), deadline: coarseDeadline(now()) };
    const box = await boxFor(shop, order, R.read);
    say('Making the order, through the private route.');
    let res = null;
    try { res = await (await R.api(`${API}/shop/order`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(boardEntry(L, x.sig, order)) })).json(); }
    catch (e) { throw new Error(`${e?.message || 'The relay could not be reached.'} Nothing was paid.`); }
    if (!res?.ok) throw new Error(`The relay's order board did not take it (${res?.error || 'no answer'}). Nothing was paid.`);
    try { onOrder?.(shop, order, box); } catch { /* an optional download must not interrupt payment */ }
    used.push(to);
    const until = Number(order.deadline);
    const word = (r) => (typeof r === 'string' && r.length > 2 ? BigInt(r) : 0n);
    // each read: through the private route, bounded to 8 s, and if that does not answer, the page's own node (these are public facts about the card and the box)
    const look = (method, params) => Promise.race([R.read(method, params), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 8000))]).catch(() => rpc(method, params));
    async function watch(onState, stop = () => false) {
      let last = '';
      while (now() < until && !stop()) {
        let state = 'waiting';
        try {
          const owner = decodeAddress(await look('eth_call', [{ to: L.collection, data: ownerOfData(L.tokenId) }, 'latest']));
          if (sameAddress(owner, to)) state = 'arrived';
          else {
            const [owed, held] = await Promise.all([look('eth_call', [{ to: CARDS_CHAIN, data: owedData(box) }, 'latest']), look('eth_call', [{ to: tac, data: nftBalanceData(box) }, 'latest'])]);
            if (word(owed) + word(held) >= price) state = 'landed';
          }
        } catch { state = last || 'waiting'; /* a read that failed is asked again */ }
        // the page's reaction is outside the reads' try: a fault there must not look like a failed read and loop for ever
        if (state !== last) { last = state; try { onState(state); } catch (e) { console.warn('chain order watcher:', e?.message || e); } }
        if (state === 'arrived') return 'arrived';
        await sleep(10000);
      }
      return stop() ? 'stopped' : 'expired';
    }
    return { box, order, recipient: to, link: chainPayLink(origin, box, price), watch };
  }

  return { buy, prepareChain, plan, openKey, used, paymentWarning, forgetPaymentDetails, acknowledgeRefund };
}
