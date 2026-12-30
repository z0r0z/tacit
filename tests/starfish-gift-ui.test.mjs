// The Starfish gift link's panels (dapp/starfish/wallet/gift-ui.js), drawn for real in jsdom over the real gift.js and starfish-v2.js. The wallet is a stand-in:
// the proofs and the chain are checked by the local-stack test (tests/starfish-gift-stack.browser.mjs); this one checks what the reader sees and what the panels ask the wallet to do.
// Run: node tests/starfish-gift-ui.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { JSDOM } = await import('./_jsdom.mjs');
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://tacit.finance/starfish/', pretendToBeVisual: true });
const { window } = dom;
const asked = [];
Object.assign(globalThis, { document: window.document, localStorage: window.localStorage, location: window.location, confirm: (m) => { asked.push(m); return false; } });
const setTimeoutOf = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => { const t = setTimeoutOf(f, ms, ...a); t.unref?.(); return t; };

// the real modules, their site paths pointed at this checkout
const wallet = new URL('../dapp/starfish/wallet/', import.meta.url).href;
const src = readFileSync(new URL('../dapp/starfish/wallet/gift-ui.js', import.meta.url), 'utf8')
  .replace(/from '\/starfish\/wallet\/([\w-]+\.js)\?cb=[\w-]+'/g, (m, f) => `from '${wallet}${f}'`);
const UI = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const G = await import('../dapp/starfish/wallet/gift.js');
const { giftAt, giftUrl, parseGiftHash, readGifts } = G;

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const ROOT = new Uint8Array(32).fill(7);
const FEE = 5_000n, E8 = 100_000_000n;
const ETH = { id: 1, symbol: 'ETH' };
const flush = (ms = 15) => new Promise((ok) => setTimeoutOf(ok, ms));
const until = async (cond, what, ms = 6000) => { const stop = Date.now() + ms; while (Date.now() < stop) { const v = cond(); if (v) return v; await flush(10); } throw new Error(`timed out waiting for ${what}`); };

// ───────── a stand-in wallet world: sends move value between the wallets by address, and land when told to ─────────
function world() {
  const wallets = new Map(), queue = [];
  const make = (root) => {
    const key = hex(root);
    if (!wallets.has(key)) {
      const w = {
        key, held: {}, coming: [], sends: [], noteList: [], scanned: 0, refuse: false, failWith: null, onlyTwo: 0, readFails: 0, incomingFails: false,
        address: async () => `tacit2:${key}`,
        shortAddress: async () => `tacit2:${key.slice(0, 16)}`,
        // a balance is what an EXIT would pay: 10 bps under the notes' worth, which is what `held` is here
        balances: async () => {
          // an Ethereum node refusing the read, in the words a public node uses for old records (the claimer's first read of a new wallet)
          if (w.readFails > 0) { w.readFails--; throw Object.assign(new Error('Archive requests require a personal token. Get one at: https://www.allnodes.com/publicnode'), { rpc: { code: -32602, message: 'Archive requests require a personal token. Get one at: https://www.allnodes.com/publicnode' } }); }
          w.scanned++; return Object.fromEntries(Object.entries(w.held).map(([a, v]) => [a, String(v - (v + 999n) / 1000n)])); },
        sendable: async (asset) => {
          const notes = w.noteList.filter((n) => Number(n.asset) === Number(asset) && n.spent == null && BigInt(n.value) > 0n).map((n) => BigInt(n.value)).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
          const gross = BigInt(w.held[asset] ?? 0), two = notes.length ? notes[0] + (notes[1] ?? 0n) : gross;
          return { send: two > FEE ? two - FEE : 0n, gross, partial: notes.length > 2 };
        },
        notes: async () => w.noteList,
        pendingIncoming: async () => {
          if (w.incomingFails) throw new Error('Starfish did not answer.');
          return w.coming.map((x) => ({ asset: x.asset, value: String(x.value) }));
        },
        send: async (asset, amount, to, options = {}) => {
          options.onStage?.('sending', {});
          if (w.failWith) { const e = w.failWith; w.failWith = null; throw e; }
          if (w.onlyTwo > 0) { w.onlyTwo--; throw new Error('not enough in two notes of the asset'); }
          const fee = FEE, exit = /^0x[0-9a-f]{40}$/i.test(to);
          if (options.maxTip != null && fee > BigInt(options.maxTip)) throw new Error('The node asks a higher fee than this allows. Nothing was sent.');
          options.onStage?.('fee', { fee: String(fee) });
          if (options.confirm && !(await options.confirm({ kind: 'send', asset, amount: String(amount), fee: String(fee), recipient: to, exit }))) throw Object.assign(new Error('Cancelled. Nothing was sent.'), { code: 4001 });
          if ((w.held[asset] ?? 0n) < amount + fee) throw new Error('Not enough in this wallet.');
          options.onStage?.('proof', {});
          w.held[asset] -= amount + fee;
          const row = { asset, amount, to, fee, exit, maxTip: options.maxTip };
          w.sends.push(row); queue.push(row);
          options.onStage?.('accepted', { id: `0x${w.sends.length}` });
          return { id: `0x${w.sends.length}`, receipt: { status: w.refuse ? 'refused' : 'landed' } };
        },
      };
      wallets.set(key, w);
    }
    return wallets.get(key);
  };
  const factory = { forRoot: (root) => make(root instanceof Uint8Array ? root : Uint8Array.from(String(root).replace(/^0x/, '').match(/../g).map((h) => parseInt(h, 16)))) };
  // a block lands: what was sent arrives in the wallet whose address it names
  const land = () => { for (const r of queue.splice(0)) { const m = /^tacit2:([0-9a-f]{64})$/.exec(r.to); if (m) { const to = wallets.get(m[1]) || make(Uint8Array.from(m[1].match(/../g).map((h) => parseInt(h, 16)))); to.held[r.asset] = (to.held[r.asset] ?? 0n) + r.amount; to.coming = []; to.noteList = [...to.noteList, { asset: r.asset, value: String(r.amount), spent: null }]; } } };
  return { wallets, factory, land, queue };
}
function setup({ connected = true, balance = 10n * E8, over = {} } = {}) {
  const w = world(), sentTo = { connects: 0, dones: 0, locks: [], leaves: 0, refreshes: 0, cheers: 0 };
  if (connected) { w.sender = w.factory.forRoot(ROOT); w.sender.held = { 1: balance }; }
  const env = {
    wallet: () => w.sender || null, root: () => ROOT, factory: w.factory, ready: async () => {},
    connect: () => { sentTo.connects++; }, fee: (id) => (id === 1 ? FEE : FEE), balances: () => (w.sender ? { 1: String(w.sender.held[1] ?? 0n) } : null),
    refresh: () => { sentTo.refreshes++; }, lock: (on) => { sentTo.locks.push(on); }, cheer: () => { sentTo.cheers++; }, plain: (e) => e.message, origin: 'https://tacit.finance',
    leave: () => { sentTo.leaves++; }, done: () => { sentTo.dones++; }, ...over,
  };
  const root = document.createElement('div');
  document.body.append(root);
  return { w, env, root, got: sentTo };
}
const text = (root) => root.textContent.replace(/\s+/g, ' ');
const btn = (root, label) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label && !b.hidden);
const type = (input, value) => { input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })); };
const click = (b) => b.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

let n = 0;
const check = async (name, fn) => { localStorage.clear(); asked.length = 0; document.body.replaceChildren(); await fn(); n++; console.log(`ok - ${name}`); };

// ───────────────── the sender ─────────────────

await check('sender: not connected, the button connects, and nothing else is offered', async () => {
  const { env, root, got } = setup({ connected: false });
  UI.mountMakeGift(root, env);
  const go = root.querySelector('.sfg-go');
  assert.equal(go.textContent, 'Connect wallet');
  assert.ok(!go.disabled);
  click(go);
  assert.equal(got.connects, 1);
  assert.ok(root.querySelector('.sfg-tile[hidden]'), 'the list of links made waits for a wallet');
  assert.equal(root.querySelector('.sfg-made').hidden, true);
});

await check('sender: the quote says what is paid and what they get, and stops what cannot work', async () => {
  const { env, root } = setup({ balance: 2n * E8 });
  UI.mountMakeGift(root, env);
  const amt = root.querySelector('input.sfg-amt'), go = root.querySelector('.sfg-go');
  assert.ok(go.disabled, 'no amount yet');
  assert.match(text(root), /The smallest gift is 0\.0001 ETH, twice that fee, so it can still be claimed if the fee goes up\./, 'before anything is typed the panel says what the smallest gift is');
  type(amt, '1');
  assert.ok(!go.disabled);
  assert.match(text(root), /You pay 1\.00005 ETH: the gift and a 0\.00005 ETH fee/);
  assert.match(text(root), /They get about 0\.99995 ETH after the fee to claim it/);
  // the smallest gift is twice the fee to claim it (the fee is 0.00005 ETH, so 0.0001): the fee can rise before the link is opened
  for (const small of ['0.00005', '0.00009999']) {   // the fee itself, and a hair under twice it
    type(amt, small);
    assert.ok(go.disabled, `${small} is under the smallest gift`);
    assert.match(text(root), /A gift has to be at least 0\.0001 ETH: twice the 0\.00005 ETH fee to claim it, so it can still be claimed if the fee goes up\./);
  }
  type(amt, '0.0001');   // exactly twice the fee is allowed
  assert.ok(!go.disabled, 'twice the fee is enough');
  assert.match(text(root), /You pay 0\.00015 ETH: the gift and a 0\.00005 ETH fee/);
  assert.match(text(root), /They get about 0\.00005 ETH after the fee to claim it/);
  assert.match(text(root), /That fee is a large part of such a small gift/);
  type(amt, '2');
  assert.ok(go.disabled);
  assert.match(text(root), /more than your private balance: 2 ETH/);
  type(amt, '1,5');
  assert.ok(go.disabled);
  assert.match(text(root), /Use a dot for decimals/);
  // Max takes the fee off the balance
  click(btn(root, 'Max'));
  assert.equal(amt.value, '1.99995');
  assert.ok(!go.disabled);
});

await check('sender: Max is offered only when the balance reaches the smallest gift, and nothing under it is sent', async () => {
  // the fee is 0.00005 ETH: the smallest gift is 0.0001, and sending it costs one more fee, so 0.00015 is the least balance that can make a gift
  const low = setup({ balance: 14_999n });
  UI.mountMakeGift(low.root, low.env);
  assert.equal(btn(low.root, 'Max'), undefined, 'a balance of 0.00014999 ETH cannot make the smallest gift: Max is not offered');
  const enough = setup({ balance: 15_000n });
  UI.mountMakeGift(enough.root, enough.env);
  click(btn(enough.root, 'Max'));
  const amt = enough.root.querySelector('input.sfg-amt');
  assert.equal(amt.value, '0.0001', 'Max fills in the smallest gift, and it is accepted');
  assert.ok(!enough.root.querySelector('.sfg-go').disabled);
  // under the smallest gift the button is off, and pressing it anyway sends nothing
  type(amt, '0.00009');
  assert.ok(enough.root.querySelector('.sfg-go').disabled);
  click(enough.root.querySelector('.sfg-go'));
  await flush(80);
  assert.equal(enough.w.sender.sends.length, 0, 'nothing was sent');
  assert.match(text(enough.root), /A gift has to be at least 0\.0001 ETH/);
});

await check('sender: the smallest gift follows the token picked: twice its own fee', async () => {
  const { env, root } = setup({ over: { fee: (id) => (id === 2 ? 20_000n : FEE) } });   // TAC costs 0.0002 to move, ETH 0.00005
  UI.mountMakeGift(root, env);
  assert.match(text(root), /The smallest gift is 0\.0001 ETH, twice that fee/);
  click(root.querySelector('[data-gift-asset="tac"]'));
  assert.match(text(root), /Fee 0\.0002 TAC to send it/);
  assert.match(text(root), /The smallest gift is 0\.0004 TAC, twice that fee/);
  type(root.querySelector('input.sfg-amt'), '0.0003');
  assert.match(text(root), /A gift has to be at least 0\.0004 TAC: twice the 0\.0002 TAC fee to claim it/);
});

await check('sender: a gift is paid to the address its link opens, the link and PIN are shown, and the record holds no secret', async () => {
  const { w, env, root, got } = setup();
  UI.mountMakeGift(root, env);
  type(root.querySelector('input.sfg-amt'), '1.5');
  click(root.querySelector('.sfg-go'));
  await until(() => !root.querySelector('.sfg-made').hidden, 'the made box');
  const made = root.querySelector('.sfg-made');
  const url = made.querySelector('input').value;
  assert.match(url, /^https:\/\/tacit\.finance\/starfish\/#gift=g1\.[A-Za-z0-9_-]{43}\.1$/);
  const pin = made.querySelector('.sfg-pinbox b').textContent;
  assert.match(pin, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  // the wallet was asked to pay the gift's own address, the amount typed, and nothing was sent twice
  assert.equal(w.sender.sends.length, 1);
  const link = parseGiftHash(new URL(url).hash);
  const gift = await giftAt({ wallet: () => w.sender, root: () => ROOT, factory: w.factory }, 0, true);
  assert.equal(w.sender.sends[0].to, gift.address, 'the address paid is the address the link opens');
  assert.equal(w.sender.sends[0].amount, 150_000_000n);
  assert.deepEqual(hex(link.secret), hex(gift.secret));
  assert.equal(pin, gift.pin);
  // nothing about the link is kept on the device
  const kept = JSON.stringify(Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])));
  assert.ok(!kept.includes(url.split('#gift=')[1].split('.')[1]), 'the secret is not stored');
  assert.ok(!kept.includes(pin), 'the PIN is not stored');
  assert.equal(readGifts(await w.sender.shortAddress())[0].state, 'sent');
  assert.deepEqual(got.locks.filter(Boolean).length > 0, true);
  assert.equal(got.locks.at(-1), false, 'the page is free to close once it is sent');
  assert.ok(got.cheers >= 1);
  assert.match(text(root), /Your gift links/);
  assert.match(text(root), /1\.5 ETH/);
});

await check('sender: without a PIN the link says so and no PIN is shown', async () => {
  const { w, env, root } = setup();
  UI.mountMakeGift(root, env);
  root.querySelector('input[type="checkbox"]').click();
  type(root.querySelector('input.sfg-amt'), '0.5');
  click(root.querySelector('.sfg-go'));
  await until(() => !root.querySelector('.sfg-made').hidden, 'the made box');
  assert.match(root.querySelector('.sfg-made input').value, /\.0$/);
  assert.equal(root.querySelector('.sfg-pinbox'), null);
  assert.equal(w.sender.sends.length, 1);
});

await check('sender: "Make another" clears the form and sends nothing; the next gift has the next number', async () => {
  const { w, env, root } = setup();
  UI.mountMakeGift(root, env);
  const amt = root.querySelector('input.sfg-amt');
  type(amt, '1');
  click(root.querySelector('.sfg-go'));
  await until(() => !root.querySelector('.sfg-made').hidden, 'the made box');
  const first = root.querySelector('.sfg-made input').value;
  const go = root.querySelector('.sfg-go');
  await until(() => !go.disabled && go.textContent === 'Make another gift link', 'the button free again');
  click(go);
  await flush();
  assert.equal(w.sender.sends.length, 1, 'pressing it sends nothing');
  assert.equal(amt.value, '');
  assert.equal(root.querySelector('.sfg-made').hidden, true);
  // the sender's notes now include the spent and the change: the index moved on
  w.sender.noteList = [{ asset: 1, value: '1', spent: 5 }, { asset: 1, value: '2', spent: null }];
  type(amt, '1');
  click(root.querySelector('.sfg-go'));
  await until(() => !root.querySelector('.sfg-made').hidden, 'the second made box');
  assert.notEqual(root.querySelector('.sfg-made input').value, first);
  assert.equal(w.sender.sends.length, 2);
  assert.equal(readGifts(await w.sender.shortAddress()).length, 2);
});

await check('sender: a failure before the node takes it shows the reason and no link', async () => {
  const { w, env, root, got } = setup();
  w.sender.failWith = new Error('The network did not answer.');
  UI.mountMakeGift(root, env);
  type(root.querySelector('input.sfg-amt'), '1');
  click(root.querySelector('.sfg-go'));
  await until(() => /did not answer/.test(text(root)), 'the error');
  assert.equal(root.querySelector('.sfg-made').hidden, true);
  assert.equal(w.sender.sends.length, 0);
  assert.equal(readGifts(await w.sender.shortAddress())[0].state, 'failed');
  assert.equal(got.locks.at(-1), false);
  assert.ok(root.querySelector('.sfg-say[data-bad]'));
  assert.ok(!root.querySelector('.sfg-go').disabled, 'it can be tried again');
});

await check('sender: a node that refuses the spend takes the link back down', async () => {
  const { w, env, root } = setup();
  w.sender.refuse = true;
  UI.mountMakeGift(root, env);
  type(root.querySelector('input.sfg-amt'), '1');
  click(root.querySelector('.sfg-go'));
  await until(() => /refused this gift/.test(text(root)), 'the refusal');
  assert.equal(root.querySelector('.sfg-made').hidden, true, 'no link stands for a gift that was not made');
  assert.equal(readGifts(await w.sender.shortAddress())[0].state, 'failed');
});

await check('sender: a fee that moved past the margin is asked about, in words, and No sends nothing', async () => {
  const { w, env, root } = setup({ over: { fee: () => 1_000n } });   // the panel quoted a fee of 1,000; the node asks 5,000
  UI.mountMakeGift(root, env);
  type(root.querySelector('input.sfg-amt'), '1');
  click(root.querySelector('.sfg-go'));
  await until(() => /Cancelled/.test(text(root)), 'the cancel');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /fee for this gift is now 0\.00005 ETH, more than the 0\.00001 ETH shown/);
  assert.equal(w.sender.sends.length, 0);
});

await check('sender: Check does not say a gift was claimed when what is on its way could not be read', async () => {
  const { w, env, root } = setup();
  UI.mountMakeGift(root, env);
  type(root.querySelector('input.sfg-amt'), '1');
  click(root.querySelector('.sfg-go'));
  await until(() => !root.querySelector('.sfg-made').hidden, 'the made box');
  const { adapter } = await giftAt({ wallet: () => w.sender, root: () => ROOT, factory: w.factory }, 0, true);
  adapter.coming = [{ asset: 1, value: E8 }];
  adapter.incomingFails = true;
  click(btn(root, 'Check'));
  await until(() => /could not be read/.test(text(root)), 'unread');
  assert.doesNotMatch(text(root), /Nothing is left here/);
  adapter.incomingFails = false;
  click(btn(root, 'Check'));
  await until(() => /On its way\. It lands in a block/.test(text(root)), 'on its way');
});

await check('sender: the list shows the link again from the keys, checks the gift, and takes it back to the sender', async () => {
  const { w, env, root } = setup();
  UI.mountMakeGift(root, env);
  type(root.querySelector('input.sfg-amt'), '1');
  click(root.querySelector('.sfg-go'));
  await until(() => !root.querySelector('.sfg-made').hidden, 'the made box');
  const made = root.querySelector('.sfg-made input').value;
  const gift = await giftAt({ wallet: () => w.sender, root: () => ROOT, factory: w.factory }, 0, true);
  // before its block lands: on its way
  const gw = gift.adapter;
  gw.coming = [{ asset: 1, value: 100_000_000n }];
  click(btn(root, 'Check'));
  await until(() => /On its way\. It lands in a block/.test(text(root)), 'on its way');
  // it lands: waiting to be claimed, and Take back appears
  w.land();
  gw.coming = [];
  click(btn(root, 'Check'));
  await until(() => /Waiting to be claimed: 1 ETH/.test(text(root)), 'waiting to be claimed');
  click(btn(root, 'Show link'));
  await until(() => [...root.querySelectorAll('li input')].some((i) => i.value === made), 'the link again');
  assert.match(text(root), /PIN [0-9A-Z]{4}-[0-9A-Z]{4}/);
  click(btn(root, 'Take back'));
  await until(() => /Taken back/.test(text(root)), 'the take back');
  const swept = gw.sends.at(-1);
  assert.equal(swept.to, `tacit2:${hex(ROOT)}`, 'it goes to the sender\'s own address');
  assert.equal(swept.amount, 100_000_000n - FEE);
  w.land();
  // and what is left is nothing
  click(btn(root, 'Check'));
  await until(() => /Nothing is left here/.test(text(root)), 'empty');
});

await check('sender: Find my gift links rebuilds the list from the keys when this device remembers nothing', async () => {
  const { w, env, root } = setup();
  // two gifts were made from these keys (numbers 0 and 2), one claimed since; the record on this device is gone
  w.sender.noteList = [{ spent: 1 }, { spent: 2 }, { spent: null }, { spent: null }];   // 4 notes, 2 spent: numbers 0..6 are candidates
  for (const [i, pinned, amount] of [[0, true, 3n * E8], [2, false, 1n * E8]]) {
    const g = await giftAt({ wallet: () => w.sender, root: () => ROOT, factory: w.factory }, i, pinned);
    g.adapter.held = { 1: amount };
  }
  UI.mountMakeGift(root, env);
  await until(() => !root.querySelector('.sfg-tile[hidden]') && root.textContent.includes('Find my gift links'), 'the list');
  assert.equal(readGifts(await w.sender.shortAddress()).length, 0);
  click(btn(root, 'Find my gift links'));
  await until(() => /Found 2 gifts still unclaimed/.test(text(root)), 'the find', 20000);
  const rows = readGifts(await w.sender.shortAddress()).sort((a, b) => a.i - b.i);
  assert.deepEqual(rows.map((r) => [r.i, r.pinned, r.amount]), [[0, true, String(3n * E8)], [2, false, String(E8)]]);
  assert.match(text(root), /3 ETH/);
});

await check('sender: a second mount keeps what was typed and the element the reader is in', async () => {
  const { env, root } = setup();
  const a = UI.mountMakeGift(root, env);
  const amt = root.querySelector('input.sfg-amt');
  type(amt, '0.25');
  amt.focus();
  const b = UI.mountMakeGift(root, { ...env, fee: () => 7_000n });
  assert.equal(a, b);
  assert.equal(root.querySelector('input.sfg-amt'), amt);
  assert.equal(amt.value, '0.25');
  assert.equal(document.activeElement, amt);
  assert.match(text(root), /fee 0\.00007 ETH|0\.00007 ETH fee/);
  // leaving clears it, and the next mount starts from the card's choices
  UI.leaveGift(root);
  assert.equal(root.childElementCount, 0);
  const c = UI.mountMakeGift(root, { ...env, amount: '3' });
  assert.notEqual(c, a);
  assert.equal(root.querySelector('input.sfg-amt').value, '3');
});

// ───────────────── the claimer ─────────────────

// a gift of `units` made by the stand-in world and landed, as the link a claimer opens
async function giftLink(w, { units = 2n * E8, pinned = false, land = true, index = 0 } = {}) {
  const sender = w.sender || w.factory.forRoot(ROOT);
  const g = await giftAt({ wallet: () => sender, root: () => ROOT, factory: w.factory }, index, pinned);
  if (land) g.adapter.held = { 1: units }; else g.adapter.coming = [{ asset: 1, value: units }];
  g.adapter.noteList = land ? [{ asset: 1, value: String(units), spent: null }] : [];
  return { gift: g, hash: `#${G.giftFragment(g.link)}` };
}

await check('claimer: an incomplete link says so and offers the card', async () => {
  const { env, root, got } = setup({ connected: false });
  UI.mountClaimGift(root, env, '#gift=g1.short.0');
  assert.match(text(root), /link is not complete/);
  assert.ok([...root.querySelectorAll('.sfg-tile')].every((t) => t.hidden), 'no PIN box and no gift box for a link that is not whole');
  click(btn(root, 'Use the card instead'));
  assert.equal(got.leaves, 1);
});

await check('claimer: a link without a PIN opens by itself and shows the gift, the fee and what lands', async () => {
  const w0 = setup({ connected: false });
  const { hash } = await giftLink(w0.w);
  UI.mountClaimGift(w0.root, w0.env, hash);
  await until(() => w0.root.querySelector('.sfg-big')?.textContent === '2 ETH' && !w0.root.querySelector('.sfg-tile:not([hidden]) .sfg-big')?.closest('[hidden]'), 'the gift shown');
  assert.match(text(w0.root), /Fee 0\.00005 ETH, taken from the gift/);
  assert.match(text(w0.root), /About 1\.99995 ETH lands in the wallet you name/);
  assert.match(text(w0.root), /Whoever holds this link can take the gift/);
  assert.equal(btn(w0.root, 'Connect wallet to claim').disabled, false);
});

await check('claimer: to an Ethereum address, exits are named as public, the 0.1% is shown, and the claim sweeps the whole gift', async () => {
  const { w, env, root, got } = setup({ connected: false });
  const { gift, hash } = await giftLink(w);
  UI.mountClaimGift(root, env, hash);
  await until(() => root.querySelector('.sfg-big')?.textContent === '2 ETH', 'the gift');
  click(btn(root, 'Another address'));
  const to = root.querySelector('input[aria-label="Where to send it"]');
  const claim = btn(root, 'Claim');
  assert.ok(claim.disabled, 'no address yet');
  type(to, 'not an address');
  assert.ok(claim.disabled);
  assert.match(text(root), /not recognised|not an address this page can pay|can’t be paid|Only \.wei/);
  type(to, '0x' + 'ab'.repeat(20));
  assert.ok(!claim.disabled);
  assert.match(text(root), /pays an Ethereum address in public/);
  assert.match(text(root), /About 1\.99795005 ETH lands on Ethereum, after the 0\.1% exit fee/);
  click(claim);
  await until(() => /Claimed\. It reaches that Ethereum address/.test(text(root)), 'claimed');
  const s = gift.adapter.sends[0];
  assert.equal(s.to, '0x' + 'ab'.repeat(20));
  assert.equal(s.amount, 2n * E8 - FEE, 'everything but the fee');
  assert.equal(s.exit, true);
  assert.equal(got.dones, 1, 'the spent link leaves the address bar');
  assert.equal(got.locks.at(-1), false);
  assert.ok(got.cheers >= 1);
});

await check('claimer: to a Starfish address or a .wei name it pays privately; a name that is not .wei is refused', async () => {
  const { w, env, root } = setup({ connected: false });
  const { gift, hash } = await giftLink(w);
  UI.mountClaimGift(root, env, hash);
  await until(() => root.querySelector('.sfg-big')?.textContent === '2 ETH', 'the gift');
  click(btn(root, 'Another address'));
  const to = root.querySelector('input[aria-label="Where to send it"]'), claim = btn(root, 'Claim');
  type(to, 'someone.com');
  assert.ok(claim.disabled);
  type(to, 'alice.wei');
  assert.ok(!claim.disabled);
  assert.match(text(root), /pays a Starfish wallet privately/);
  assert.match(text(root), /About 1\.99995 ETH lands in the wallet you name/);
  click(claim);
  await until(() => /Claimed\. It reaches that Starfish wallet/.test(text(root)), 'claimed');
  assert.equal(gift.adapter.sends[0].to, 'alice.wei');
  assert.equal(gift.adapter.sends[0].exit, false);
});

await check('claimer: "My Starfish wallet" asks to connect when there is none, then pays the reader\'s own address', async () => {
  const { w, env, root, got } = setup({ connected: false });
  const { gift, hash } = await giftLink(w);
  UI.mountClaimGift(root, env, hash);
  await until(() => root.querySelector('.sfg-big')?.textContent === '2 ETH', 'the gift');
  click(btn(root, 'Connect wallet to claim'));
  assert.equal(got.connects, 1);
  assert.equal(gift.adapter.sends.length, 0, 'nothing is paid before a wallet is connected');
  // the reader connects; the card paints again with the wallet
  w.sender = w.factory.forRoot(new Uint8Array(32).fill(3));
  UI.mountClaimGift(root, env, hash);
  const claim = await until(() => btn(root, 'Claim'), 'the Claim button');
  click(claim);
  await until(() => /Claimed\. It reaches your private balance/.test(text(root)), 'claimed');
  assert.equal(gift.adapter.sends[0].to, `tacit2:${hex(new Uint8Array(32).fill(3))}`);
});

await check('claimer: a PIN link asks for the PIN, a wrong one shows nothing, the right one shows the gift', async () => {
  const { w, env, root } = setup({ connected: false });
  const { gift, hash } = await giftLink(w, { pinned: true });
  UI.mountClaimGift(root, env, hash);
  const pin = root.querySelector('input[aria-label="Gift PIN"]');
  assert.ok(!root.querySelector('.sfg-tile').hidden);
  assert.ok(btn(root, 'Open the gift').disabled, 'a PIN of eight is needed first');
  type(pin, '2222-2222');
  click(btn(root, 'Open the gift'));
  await until(() => /Nothing is here/.test(text(root)), 'nothing for a wrong PIN');
  assert.match(text(root), /wrong PIN also shows nothing/);
  assert.equal(root.querySelector('.sfg-big').textContent, '');
  // a mistyped PIN opens an empty wallet and says nothing is wrong: the box has to stay on the screen, or the page would have to be loaded again to try another
  assert.equal(pin.closest('.sfg-tile').hidden, false, 'the PIN box stays after a PIN that opened nothing');
  assert.equal(btn(root, 'Open the gift').closest('.sfg-tile').hidden, false);
  // the right PIN, typed the way people type it
  type(pin, gift.pin.toLowerCase().replace('-', ' '));
  await until(() => !btn(root, 'Open the gift')?.disabled || btn(root, 'Open the gift') == null, 'the PIN accepted');
  const open = btn(root, 'Open the gift') || await until(() => btn(root, 'Open the gift'), 'the open button');
  click(open);
  await until(() => root.querySelector('.sfg-big')?.textContent === '2 ETH', 'the gift with the right PIN');
});

await check('claimer: when what is on its way could not be read, the gift is not called claimed or unsent, and the next read answers', async () => {
  for (const pinned of [false, true]) {
    const { w, env, root } = setup({ connected: false });
    const { gift, hash } = await giftLink(w, { land: false, pinned });
    gift.adapter.incomingFails = true;
    const m = UI.mountClaimGift(root, env, hash);
    if (pinned) { type(root.querySelector('input.sfg-pin'), gift.pin); click(btn(root, 'Open the gift')); }
    await until(() => /This page tries again by itself/.test(text(root)), 'the neutral line');
    assert.doesNotMatch(text(root), /already claimed|has not been sent/);
    gift.adapter.incomingFails = false;
    await m.look(true);
    await until(() => /A gift is on its way to this link/.test(text(root)), 'on its way');
  }
});

await check('claimer: a gift still on its way says so, and shows the gift once its block lands', async () => {
  const { w, env, root } = setup({ connected: false });
  const { gift, hash } = await giftLink(w, { land: false });
  const m = UI.mountClaimGift(root, env, hash);
  await until(() => /A gift is on its way to this link/.test(text(root)), 'on its way');
  assert.equal(root.querySelector('.sfg-tile:not([hidden]) .sfg-big'), null);
  gift.adapter.coming = [];
  gift.adapter.held = { 1: 2n * E8 };
  await m.look(true);
  await until(() => root.querySelector('.sfg-big')?.textContent === '2 ETH', 'the gift once landed');
});

await check('claimer: a node that will not answer is not shown as an error: a neutral line, then the answer on the next read', async () => {
  const { w, env, root } = setup({ connected: false });
  const { gift, hash } = await giftLink(w, { land: false });
  gift.adapter.readFails = 2;
  const m = UI.mountClaimGift(root, env, hash);
  await until(() => /taking longer than usual/.test(text(root)), 'the neutral line');
  assert.doesNotMatch(text(root), /Archive requests|personal token|allnodes/, "the node's own notice is not shown");
  assert.equal(root.querySelector('.sfg-say').textContent, '', 'nothing in the message box');
  assert.equal(root.querySelector('.sfg-say').hasAttribute('data-bad'), false, 'and nothing in red');
  await m.look(true);   // the page reads again by itself (here at once): the node still refuses once more
  assert.match(text(root), /taking longer than usual/);
  assert.doesNotMatch(text(root), /Archive requests|personal token/);
  await m.look(true);   // and then it answers
  await until(() => /A gift is on its way to this link/.test(text(root)), 'on its way once the node answers');
  assert.doesNotMatch(text(root), /taking longer than usual|Archive requests/, 'no stale line left');
  assert.equal(root.querySelector('.sfg-say').textContent, '');
  assert.equal(root.querySelector('.sfg-say').hasAttribute('data-bad'), false);
});

await check('claimer: a read trouble of a PIN link keeps the PIN box and says the same', async () => {
  const { w, env, root } = setup({ connected: false });
  const { gift, hash } = await giftLink(w, { pinned: true, land: false });
  gift.adapter.readFails = 1;
  const m = UI.mountClaimGift(root, env, hash);
  type(root.querySelector('input[aria-label="Gift PIN"]'), gift.pin);
  click(btn(root, 'Open the gift'));
  await until(() => /taking longer than usual/.test(text(root)), 'the neutral line for a PIN link');
  assert.doesNotMatch(text(root), /Archive requests|personal token|allnodes/);
  await m.look(true);
  await until(() => /A gift is on its way to this link/.test(text(root)), 'on its way with the right PIN');
  assert.doesNotMatch(text(root), /taking longer than usual|Archive requests/);
});

await check('sender: Find my gift links says a node did not answer in one plain sentence, and can be pressed again', async () => {
  const { w, env, root } = setup();
  w.sender.noteList = [{ spent: null }];
  UI.mountMakeGift(root, env);
  await until(() => !root.querySelector('.sfg-tile[hidden]') && root.textContent.includes('Find my gift links'), 'the list');
  w.sender.readFails = 1;
  click(btn(root, 'Find my gift links'));
  await until(() => /Ethereum did not answer just now/.test(text(root)), 'the plain sentence');
  assert.doesNotMatch(text(root), /Archive requests|personal token|allnodes/);
  assert.equal(root.querySelector('.sfg-say').hasAttribute('data-bad'), false);
  await until(() => !btn(root, 'Find my gift links').disabled, 'the button free again');
  click(btn(root, 'Find my gift links'));
  await until(() => /No unclaimed gifts found/.test(text(root)), 'the second press finds nothing, with no error', 20000);
});

await check('sender: the token is chosen from the card\'s dropdown (icon, symbol, menu, keys), and the panel carries none of the card\'s own click hooks', async () => {
  const { w, env, root } = setup();
  UI.mountMakeGift(root, env);
  const coin = root.querySelector('.sfc-coin'), menu = root.querySelector('.sfc-menu');
  assert.ok(coin && menu, 'the card\'s pill and menu');
  assert.equal(root.querySelector('select'), null, 'no browser select');
  assert.equal(menu.hidden, true);
  assert.match(coin.textContent, /ETH/);
  assert.equal(coin.querySelector('use').getAttribute('href'), '#tk-eth');
  assert.ok(root.querySelector('.sfc-tile input.amt.sfg-amt'), 'the amount sits in the card\'s tile, in its input style');
  click(coin);
  assert.equal(menu.hidden, false);
  assert.equal(coin.getAttribute('aria-expanded'), 'true');
  const opts = [...menu.querySelectorAll('[role="option"]')];
  assert.deepEqual(opts.map((o) => o.dataset.giftAsset), ['eth', 'tac', 'dai', 'wsteth']);
  for (const o of opts) assert.equal(o.querySelector('svg use').getAttribute('href'), '#tk-' + o.dataset.giftAsset, 'each option shows its token icon');
  assert.equal(menu.querySelector('[aria-selected="true"]').dataset.giftAsset, 'eth');
  assert.equal(document.activeElement, opts[0], 'the chosen one has the focus when it opens');
  // keys: an arrow moves, a letter jumps, Escape closes and gives the focus back to the pill
  const key = (el, k) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  key(opts[0], 'ArrowDown'); assert.equal(document.activeElement, opts[1]);
  key(opts[1], 'End'); assert.equal(document.activeElement, opts[3]);
  key(opts[3], 'd'); assert.equal(document.activeElement, opts[2]);
  key(opts[2], 'Escape'); assert.equal(menu.hidden, true); assert.equal(coin.getAttribute('aria-expanded'), 'false'); assert.equal(document.activeElement, coin);
  // a choice: the pill, the icon, the figures and the selected mark follow
  click(coin);
  click(menu.querySelector('[data-gift-asset="tac"]'));
  assert.equal(menu.hidden, true);
  assert.match(coin.textContent, /TAC/);
  assert.equal(coin.querySelector('use').getAttribute('href'), '#tk-tac');
  assert.equal(menu.querySelector('[aria-selected="true"]').dataset.giftAsset, 'tac');
  assert.match(text(root), /Private balance 0 TAC/, 'a token the wallet holds none of reads 0, not "Reading…" for ever');
  assert.equal(btn(root, 'Max'), undefined, 'and Max is not offered for nothing');
  click(coin); click(menu.querySelector('[data-gift-asset="eth"]'));
  assert.ok(btn(root, 'Max'), 'Max is back for a token that is held');
  click(coin); click(menu.querySelector('[data-gift-asset="tac"]'));
  // a tap elsewhere closes an open menu
  click(coin); assert.equal(menu.hidden, false);
  document.body.append(root);
  document.body.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
  assert.equal(menu.hidden, true);
  // the card listens to every click inside it for these: none may be in this panel, or choosing a token here would press the card's own
  assert.equal(root.querySelectorAll('[data-asset], [data-pct], [data-tab], [data-how], [data-pay], [data-dismiss], #sfc-giftlink').length, 0);
});

await check('claimer: a gift no larger than the fee has nothing to claim', async () => {
  const { w, env, root } = setup({ connected: false });
  const { hash } = await giftLink(w, { units: FEE });
  UI.mountClaimGift(root, env, hash);
  await until(() => /no more than the 0\.00005 ETH fee/.test(text(root)), 'the dust message');
  const connect = btn(root, 'Connect wallet to claim');
  assert.ok(connect.disabled);
});

await check('claimer: a gift held in several notes says one move takes part of it', async () => {
  const { w, env, root } = setup({ connected: false });
  const { gift, hash } = await giftLink(w, { units: 10n * E8 });
  gift.adapter.noteList = [4n, 3n, 2n, 1n].map((x) => ({ asset: 1, value: String(x * E8), spent: null }));   // four notes: one move takes the two largest
  UI.mountClaimGift(root, env, hash);
  await until(() => root.querySelector('.sfg-big')?.textContent === '10 ETH', 'the gift');
  assert.match(text(root), /one move takes up to 6\.99995 ETH.* Claim again for the rest/);
});

await check('claimer: a claim the leader takes and then refuses is not called claimed, and the link goes back', async () => {
  const back = [];
  const { w, env, root, got } = setup({ connected: false, over: { undone: (hash) => back.push(hash) } });
  const { gift, hash } = await giftLink(w);
  gift.adapter.refuse = true;
  UI.mountClaimGift(root, env, hash);
  await until(() => root.querySelector('.sfg-big')?.textContent === '2 ETH', 'the gift');
  click(btn(root, 'Another address'));
  type(root.querySelector('input[aria-label="Where to send it"]'), '0x' + 'cd'.repeat(20));
  click(btn(root, 'Claim'));
  await until(() => /refused this claim/.test(text(root)), 'the refusal is said');
  assert.doesNotMatch(text(root), /Claimed\. It reaches/);
  assert.equal(got.dones, 1, 'the link had left the address bar');
  assert.deepEqual(back, [hash], 'and it is put back');
  assert.ok(btn(root, 'Claim'), 'the claim is offered again');
});

await check('claimer: a claim that fails shows the reason, keeps the gift, and reads what is there again', async () => {
  const { w, env, root, got } = setup({ connected: false });
  const { gift, hash } = await giftLink(w);
  gift.adapter.failWith = new Error('The node did not answer.');
  UI.mountClaimGift(root, env, hash);
  await until(() => root.querySelector('.sfg-big')?.textContent === '2 ETH', 'the gift');
  click(btn(root, 'Another address'));
  type(root.querySelector('input[aria-label="Where to send it"]'), '0x' + 'cd'.repeat(20));
  const scans = gift.adapter.scanned;
  click(btn(root, 'Claim'));
  await until(() => /node did not answer/.test(text(root)), 'the error');
  assert.equal(got.dones, 0, 'the link stays while the gift is still in it');
  await until(() => gift.adapter.scanned > scans, 'the re-read');
  await until(() => !btn(root, 'Claim')?.disabled, 'the button free again');
  click(btn(root, 'Claim'));
  await until(() => /Claimed\./.test(text(root)), 'the second try');
  assert.equal(gift.adapter.sends.length, 1);
});

await check('claimer: a gift that was taken back or already claimed reads as empty', async () => {
  const { w, env, root } = setup({ connected: false });
  const { gift, hash } = await giftLink(w);
  gift.adapter.held = {};   // swept before this page looked
  UI.mountClaimGift(root, env, hash);
  await until(() => /Nothing is here yet: the gift was already claimed/.test(text(root)), 'the empty message');
  assert.ok(btn(root, 'Check again'));
});

await check('claimer: a fee the node asks above the shown one by more than half is refused, nothing is sent', async () => {
  const { w, env, root } = setup({ connected: false, over: { fee: () => 1_000n } });   // shown 1,000; the node asks 5,000
  const { gift, hash } = await giftLink(w);
  UI.mountClaimGift(root, env, hash);
  await until(() => root.querySelector('.sfg-big')?.textContent === '2 ETH', 'the gift');
  click(btn(root, 'Another address'));
  type(root.querySelector('input[aria-label="Where to send it"]'), '0x' + 'ef'.repeat(20));
  click(btn(root, 'Claim'));
  await until(() => /higher fee than this allows/.test(text(root)), 'the refusal');
  assert.equal(gift.adapter.sends.length, 0);
});

console.log(`\n${n} passed`);
