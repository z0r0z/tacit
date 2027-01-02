// The Starfish gift link's logic (dapp/starfish/wallet/gift.js): the keys, the link, the index, the record, and the three flows (make, open, sweep) against
// a stand-in wallet adapter. The invariant that matters most: the address the sender pays is the address the claimer's link opens.
// Run: node tests/starfish-gift.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import {
  b64u, findGifts, giftAt, giftContents, giftFragment, giftHash, giftIndexOf, giftPinAt, giftRoot, giftSecretAt, giftUrl, makeGift, normalizePin, openGift,
  parseGiftHash, putGift, readGifts, sweepGift, PIN_SYMBOLS,
} from '../dapp/starfish/wallet/gift.js';

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const ROOT_A = new Uint8Array(32).fill(7), ROOT_B = new Uint8Array(32).fill(9);
const FAST = { iterations: 1000 };
const WALLET_FEE = 50_000n;   // what the stand-in wallet takes for a spend   // the real cost (600,000) is checked once below

// ───────── a stand-in for the wallet adapter and its factory ─────────
// One adapter per root, as `forRoot` gives them: its whole address is made from the root, so two sides that derive the same root meet at one wallet.
function world() {
  const wallets = new Map();
  const make = (root) => {
    const key = hex(root);
    if (!wallets.has(key)) {
      const w = {
        key, notes: [], sent: [], held: {}, coming: [], failSends: [],
        address: async () => `tacit2:${key}`,
        shortAddress: async () => `tacit2:${key.slice(0, 16)}`,
        // as the real wallet: a balance is what an EXIT would pay, 10 bps under the notes' worth; `held` here is the worth
        balances: async () => Object.fromEntries(Object.entries(w.held).map(([a, v]) => [a, String(v - (v + 999n) / 1000n)])),
        // what one spend can send: the two largest notes' worth less the wallet's fee (no note list: one note of all it holds)
        sendable: async (asset) => {
          const notes = (w.noteList || []).filter((n) => Number(n.asset) === Number(asset) && n.spent == null && BigInt(n.value) > 0n).map((n) => BigInt(n.value)).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
          const gross = BigInt(w.held[asset] ?? 0), two = notes.length ? notes[0] + (notes[1] ?? 0n) : gross;
          return { send: two > WALLET_FEE ? two - WALLET_FEE : 0n, gross, partial: notes.length > 2 };
        },
        pendingIncoming: async () => w.coming,
        // a note of `value` shares; units count the same as shares here (rate 1)
        send: async (asset, amount, to, options = {}) => {
          options.onStage?.('sending', {});
          if (w.failSends.length) { const e = w.failSends.shift(); throw e; }
          w.sent.push({ asset, amount, to, options });
          options.onStage?.('accepted', { id: `0x${w.sent.length}` });
          return { id: `0x${w.sent.length}`, status: 'queued' };
        },
      };
      w.notes = async () => w.noteList || [];
      wallets.set(key, w);
    }
    return wallets.get(key);
  };
  return { wallets, factory: { forRoot: (root) => make(root instanceof Uint8Array ? root : Uint8Array.from(String(root).replace(/^0x/, '').match(/../g).map((h) => parseInt(h, 16)))) } };
}
const envFor = (w, root = ROOT_A) => ({ wallet: () => w.sender, root: () => root, factory: w.factory });
function sender(w, noteList = []) {
  const s = w.factory.forRoot(ROOT_A);
  s.noteList = noteList; s.held = { 1: 5_000_000n };
  w.sender = s;
  return s;
}
// iterations are low in the tests that go through makeGift/openGift, so they take no PBKDF2 time: the real count is a constant of the module
const realFactory = (w) => ({ forRoot: (root) => w.factory.forRoot(root) });

test('the secret and the PIN of a sender\'s gift are fixed by the sender\'s root and the number, and differ by both', async () => {
  const a0 = await giftSecretAt(ROOT_A, 0), a0again = await giftSecretAt(ROOT_A, 0);
  assert.equal(a0.length, 32);
  assert.deepEqual(a0, a0again);
  assert.notDeepEqual(a0, await giftSecretAt(ROOT_A, 1));
  assert.notDeepEqual(a0, await giftSecretAt(ROOT_B, 0));
  // a hex root is the same root
  assert.deepEqual(a0, await giftSecretAt('0x' + hex(ROOT_A), 0));
  const p = await giftPinAt(ROOT_A, 3);
  assert.match(p, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(p, await giftPinAt(ROOT_A, 3));
  assert.notEqual(p, await giftPinAt(ROOT_A, 4));
  assert.notEqual(p, await giftPinAt(ROOT_B, 3));
  // the secret and the PIN of one gift are not one value
  assert.notEqual(hex(await giftSecretAt(ROOT_A, 3)).slice(0, 10), p.replace('-', '').toLowerCase());
});

test('a typed PIN means what was meant: case, spaces, dashes, and the letters Crockford folds', () => {
  assert.equal(normalizePin('7h2k-9qxm'), '7H2K9QXM');
  assert.equal(normalizePin(' 7H2K 9QXM '), '7H2K9QXM');
  assert.equal(normalizePin('0o0o-1il1'), '00001111');   // O is 0, I and L are 1
  assert.equal(normalizePin('7H2K9QX'), null);             // seven symbols
  assert.equal(normalizePin('7H2K9QXMM'), null);           // nine
  assert.equal(normalizePin('7H2K9QX!'), null);
  assert.equal(normalizePin('7H2K9QXU'), null);            // U is not in the alphabet
  assert.equal(PIN_SYMBOLS, 8);
});

test('the one-time wallet\'s root depends on the secret, and on the PIN when there is one', async () => {
  const s1 = await giftSecretAt(ROOT_A, 0), s2 = await giftSecretAt(ROOT_A, 1);
  const none = await giftRoot(s1, '', FAST);
  assert.equal(none.length, 32);
  assert.deepEqual(none, await giftRoot(s1, '', FAST));
  assert.notDeepEqual(none, await giftRoot(s2, '', FAST));
  const withPin = await giftRoot(s1, '7H2K-9QXM', FAST);
  assert.notDeepEqual(withPin, none, 'a PIN changes the wallet: the link alone opens an empty one');
  assert.deepEqual(withPin, await giftRoot(s1, '7h2k 9qxm', FAST), 'the PIN is read the way it was meant');
  assert.notDeepEqual(withPin, await giftRoot(s1, '7H2K-9QXN', FAST));
  assert.notDeepEqual(withPin, await giftRoot(s2, '7H2K-9QXM', FAST));
  await assert.rejects(() => giftRoot(s1, 'abc', FAST), /not a gift PIN/);
  await assert.rejects(() => giftRoot(new Uint8Array(31), '', FAST), /32 bytes/);
  // the module's own cost per PIN tried: V1's 600,000 rounds, run once
  const t = Date.now();
  const real = await giftRoot(s1, '7H2K-9QXM');
  assert.equal(real.length, 32);
  assert.notDeepEqual(real, withPin, 'the iteration count is part of the key');
  assert.ok(Date.now() - t > 20, 'PBKDF2 at 600,000 rounds is not instant');
});

test('a link round-trips, and anything that is not a link is refused', async () => {
  const secret = await giftSecretAt(ROOT_A, 5);
  for (const pinned of [false, true]) {
    const h = giftHash({ secret, pinned });
    assert.match(h, /^#gift=g1\.[A-Za-z0-9_-]{43}\.[01]$/);
    const got = parseGiftHash(h);
    assert.deepEqual(got.secret, secret);
    assert.equal(got.pinned, pinned);
    assert.deepEqual(parseGiftHash(h.slice(1)).secret, secret, 'a fragment without the # is read too');
    assert.deepEqual(parseGiftHash(`#tab=send&${h.slice(1)}`).secret, secret, 'and beside other parameters');
  }
  assert.equal(giftFragment({ secret, pinned: false }).split('.').length, 3);
  assert.equal(giftUrl('https://tacit.finance/', { secret, pinned: true }), `https://tacit.finance/starfish/${giftHash({ secret, pinned: true })}`);
  const good = giftHash({ secret, pinned: false });
  for (const bad of ['', '#', '#gift=', '#gift=g1', '#gift=g2.' + b64u.enc(secret) + '.0', '#gift=g1.' + b64u.enc(secret).slice(1) + '.0', '#gift=g1.' + b64u.enc(secret) + '.2',
    '#gift=g1.' + b64u.enc(secret) + '.0.x', '#gift=g1.' + b64u.enc(secret) + 'A.0', '#gift=g1.' + b64u.enc(secret).replace(/.$/, '+') + '.0', null, undefined, '#move=tac', good.replace('gift', 'gifts')]) {
    assert.equal(parseGiftHash(bad), null, `refused: ${String(bad).slice(0, 40)}`);
  }
  // base64url: no padding, no + or /
  assert.deepEqual(b64u.dec(b64u.enc(new Uint8Array([251, 255, 254]))), new Uint8Array([251, 255, 254]));
  assert.equal(b64u.dec('a'), null);
});

test('the gift number comes from the notes the wallet has held and spent, and a spend always raises it', () => {
  assert.equal(giftIndexOf([]), 0);
  assert.equal(giftIndexOf(undefined), 0);
  const n = (spent) => ({ asset: 1, value: '10', spent });
  const a = giftIndexOf([n(null)]);                                   // one unspent note
  const afterSpend = giftIndexOf([n(12), n(null)]);                    // it was spent, a change note came back
  const afterAll = giftIndexOf([n(12), n(null), n(40), n(null)]);       // and again
  assert.equal(a, 1); assert.equal(afterSpend, 3); assert.equal(afterAll, 6);
  assert.ok(a < afterSpend && afterSpend < afterAll);
  // a spend that leaves no change note still raises it (the spent note counts)
  assert.ok(giftIndexOf([n(12)]) > giftIndexOf([n(null)]));
});

test('the local record keeps what a gift was for, one row per number, and a broken store reads as empty', () => {
  const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.deepEqual(readGifts('tacit2:aa', storage), []);
  assert.equal(putGift('tacit2:aa', { i: 2, asset: 1, amount: '5', state: 'sending' }, storage), true);
  assert.equal(putGift('tacit2:aa', { i: 5, asset: 2, amount: '9', state: 'sending' }, storage), true);
  putGift('tacit2:aa', { i: 2, asset: 1, amount: '5', state: 'sent' }, storage);
  const rows = readGifts('tacit2:aa', storage);
  assert.deepEqual(rows.map((r) => [r.i, r.state]), [[2, 'sent'], [5, 'sending']]);
  assert.deepEqual(readGifts('tacit2:bb', storage), [], 'another wallet has its own rows');
  mem.set('tacit-starfish-gifts-v1:tacit2:cc', '{not json');
  assert.deepEqual(readGifts('tacit2:cc', storage), []);
  mem.set('tacit-starfish-gifts-v1:tacit2:dd', JSON.stringify([{ i: -1 }, { i: 1.5 }, null, { i: 3 }]));
  assert.deepEqual(readGifts('tacit2:dd', storage).map((r) => r.i), [3]);
  assert.equal(putGift('tacit2:aa', { i: 9 }, { getItem: () => '[]', setItem: () => { throw new Error('full'); } }), false, 'a full store says so');
});

function memoryStorage() { const mem = new Map(); globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) }; return mem; }

test('the address the sender pays is the address the claimer\'s link opens, with and without a PIN', async () => {
  memoryStorage();
  for (const pinned of [false, true]) {
    const w = world(); sender(w);
    // the PIN's PBKDF2 runs at the module's real cost, so one pinned round trip also checks it works through the whole path
    const made = await makeGift(envFor(w), { asset: 1, amount: 1_000_000n, pinned });
    const paid = w.sender.sent[0];
    assert.equal(paid.to, made.address, 'the send went to the one-time wallet\'s whole address');
    // the claimer, on another device, has only the link text (and the PIN when there is one)
    const hash = giftHash(made.link), link = parseGiftHash(hash);
    const opened = await openGift({ factory: w.factory }, link, pinned ? made.pin : '');
    assert.equal(await opened.address(), paid.to, 'the link opens the wallet that was paid');
    if (pinned) {
      assert.match(made.pin, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
      assert.notEqual(await (await openGift({ factory: w.factory }, link, '')).address(), paid.to, 'no PIN: another wallet');
      assert.notEqual(await (await openGift({ factory: w.factory }, link, '2222-2222')).address(), paid.to, 'a wrong PIN: another wallet');
      assert.equal(await (await openGift({ factory: w.factory }, link, made.pin.toLowerCase().replace('-', ' '))).address(), paid.to, 'a PIN typed loosely');
    } else {
      assert.equal(made.pin, '');
      assert.equal(await (await openGift({ factory: w.factory }, link, 'ignored')).address(), paid.to, 'a link with no PIN ignores one');
    }
    // the sender can make the same link again from the keys alone
    const again = await giftAt(envFor(w), made.index, pinned);
    assert.equal(again.address, made.address);
    assert.equal(giftHash(again.link), hash);
  }
});

test('making a gift writes its record before it sends, marks it sent once the node accepts it, and marks a refusal failed', async () => {
  const mem = memoryStorage();
  const w = world(); const s = sender(w);
  let atSend = null;
  const realSend = s.send;
  s.send = async (...a) => { atSend = readGifts(await s.shortAddress()).map((r) => r.state); return realSend(...a); };
  const stages = [];
  const made = await makeGift(envFor(w), { asset: 1, amount: 777n }, { onStage: (st) => stages.push(st) });
  assert.deepEqual(atSend, ['sending'], 'the record exists, as "sending", when the send starts');
  assert.deepEqual(readGifts(await s.shortAddress()).map((r) => [r.i, r.asset, r.amount, r.pinned, r.state]), [[0, 1, '777', false, 'sent']]);
  assert.ok(stages.includes('accepted'));
  assert.equal(made.record.state, 'sent');
  assert.equal(s.sent[0].amount, 777n);
  assert.equal(s.sent[0].asset, 1);
  // a refusal before the node accepted: nothing was sent, the record says so, and the same number is used again
  s.noteList = []; s.sent.length = 0; s.send = realSend;
  s.failSends.push(Object.assign(new Error('The node refused this.'), { said: true }));
  await assert.rejects(() => makeGift(envFor(w), { asset: 1, amount: 5n }), /refused/);
  assert.equal(readGifts(await s.shortAddress())[0].state, 'failed');
  const retry = await makeGift(envFor(w), { asset: 1, amount: 5n });
  assert.equal(retry.index, 0, 'the number was not used: it is made again');
  assert.equal(readGifts(await s.shortAddress())[0].state, 'sent');
  // the next gift, after a spend landed, is another number: the notes it held and spent moved the index
  s.noteList = [{ asset: 1, value: '3', spent: 20 }, { asset: 1, value: '2', spent: null }];
  const next = await makeGift(envFor(w), { asset: 1, amount: 4n });
  assert.equal(next.index, 3);
  assert.notEqual(next.address, made.address, 'a new gift is a new wallet: a link cannot claim another gift');
  assert.notDeepEqual(next.link.secret, made.link.secret);
  assert.equal(mem.size >= 1, true);
  // refused before any of it: no wallet, no amount
  await assert.rejects(() => makeGift({ ...envFor(w), wallet: () => null }, { asset: 1, amount: 5n }), /Connect your wallet/);
  await assert.rejects(() => makeGift(envFor(w), { asset: 1, amount: 0n }), /Enter an amount/);
});

test('a number whose link may already pay someone is not used again: what is on its way to either of its wallets is looked at, and a look that failed is not an empty one', async () => {
  memoryStorage();
  const w = world(); const s = sender(w), env = envFor(w);
  const at = async (pinned) => (await giftAt(env, 0, pinned)).adapter;
  // another device made this number with a PIN, and it waits for its block: the gift without one has the same secret in its link
  const other = await at(true), none = other.pendingIncoming;
  other.pendingIncoming = async () => [{ asset: 1, value: '5' }];
  await assert.rejects(() => makeGift(env, { asset: 1, amount: 9n }), /still landing[\s\S]*Nothing was sent/);
  // the leader did not say what is waiting: that is asked about for certain, and nothing is sent on a guess
  const asked = [];
  other.pendingIncoming = async (o) => { asked.push(o); throw new Error('node down'); };
  await assert.rejects(() => makeGift(env, { asset: 1, amount: 9n }), /nothing was sent\. Try again in a minute/);
  assert.deepEqual(asked, [{ sure: true }]);
  assert.equal(s.sent.length, 0);
  assert.deepEqual(readGifts(await s.shortAddress()), [], 'and no record of a gift is left');
  other.pendingIncoming = none;
  assert.equal((await makeGift(env, { asset: 1, amount: 9n })).index, 0);
  assert.equal(s.sent.length, 1);
});

test('a wallet that stops after the node took the spend still has its record as sent', async () => {
  memoryStorage();
  const w = world(); const s = sender(w);
  s.send = async (asset, amount, to, options) => { options.onStage('accepted', {}); throw new Error('timed out waiting for the block'); };
  await assert.rejects(() => makeGift(envFor(w), { asset: 1, amount: 9n }), /timed out/);
  assert.equal(readGifts(await s.shortAddress())[0].state, 'sent', 'accepted is accepted, whatever came after');
});

test('what the one-time wallet holds and what is on its way, by asset', async () => {
  const w = world();
  const g = w.factory.forRoot(ROOT_B);
  assert.deepEqual(await giftContents(g), { have: {}, send: {}, partial: {}, coming: {} });
  g.held = { 1: 5_000_000n, 2: 0n, 3: 7n };
  g.coming = [{ asset: 4, value: '12' }, { asset: 4, value: '8' }, { asset: 2, value: '0' }];
  // what the notes are worth (not the balance, which is 10 bps less), and what one spend can move of it
  assert.deepEqual(await giftContents(g), { have: { 1: 5_000_000n, 3: 7n }, send: { 1: 4_950_000n, 3: 0n }, partial: { 1: false, 3: false }, coming: { 4: 20n } });
  g.pendingIncoming = async () => { throw new Error('node down'); };
  assert.deepEqual((await giftContents(g)).coming, {}, 'a failed read of what is coming is not a failed read of what is held');
});

test('a sweep moves what the gift\'s notes are worth less the fee (not its balance less the fee), and comes down in growing steps when the rate moved', async () => {
  const w = world();
  const g = w.factory.forRoot(ROOT_B); g.held = { 1: 5_000_000n }; g.noteList = [{ asset: 1, value: '5000000', spent: null }];
  const stages = [];
  const r = await sweepGift(g, { asset: 1, to: 'tacit2:dest', feeUnits: 50_000n, hooks: { onStage: (s) => stages.push(s), confirm: () => true } });
  assert.equal(r.status, 'queued');
  assert.equal(g.sent[0].amount, 4_950_000n, 'the worth less the fee: the balance (10 bps under the worth) less the fee would leave 5,000 behind');
  assert.equal(g.sent[0].to, 'tacit2:dest');
  assert.equal(g.sent[0].options.maxTip, 75_010n, 'the node\'s fee is held to one and a half times what was shown');
  assert.equal(typeof g.sent[0].options.confirm, 'function');
  // a rate that moved between the reading and the send: the wallet says the notes do not cover it, and the amount comes down by a millionth, twice that, four times that
  g.sent.length = 0;
  const notEnough = () => Object.assign(new Error('not enough in two notes of the asset'), {});
  g.failSends.push(notEnough(), notEnough(), notEnough());
  await sweepGift(g, { asset: 1, to: '0x' + 'ab'.repeat(20), feeUnits: 50_000n });
  assert.equal(g.sent.length, 1);
  assert.equal(g.sent[0].amount, 4_950_000n - 5n - 10n - 20n);
  assert.equal(g.sent[0].to, '0x' + 'ab'.repeat(20), 'an Ethereum address is an exit: the wallet\'s own send handles it');
  // any other failure is the caller's, at once, with nothing tried again
  g.sent.length = 0; let attempts = 0;
  g.send = async () => { attempts++; throw Object.assign(new Error('The node refused this.'), { said: true }); };
  await assert.rejects(() => sweepGift(g, { asset: 1, to: 'tacit2:dest', feeUnits: 50_000n }), /refused/);
  assert.equal(attempts, 1);
  // always short: it stops, and says nothing was sent
  g.send = async () => { attempts++; throw notEnough(); };
  attempts = 0;
  await assert.rejects(() => sweepGift(g, { asset: 1, to: 'tacit2:dest', feeUnits: 50_000n }), /Nothing was sent/);
  assert.equal(attempts, 12, 'a dozen tries, then it stops');
});

test('a sweep refuses a gift no larger than its fee, an unknown fee, and an empty wallet, before asking the wallet to prove anything', async () => {
  const w = world();
  const g = w.factory.forRoot(ROOT_B); g.noteList = [];
  let asked = 0; g.send = async () => { asked++; };
  g.held = { 1: 50_000n };
  await assert.rejects(() => sweepGift(g, { asset: 1, to: 'tacit2:d', feeUnits: 50_000n }), /nothing to claim/);
  g.held = { 1: 10_000n };
  await assert.rejects(() => sweepGift(g, { asset: 1, to: 'tacit2:d', feeUnits: 50_000n }), /nothing to claim/);
  g.held = {};
  await assert.rejects(() => sweepGift(g, { asset: 1, to: 'tacit2:d', feeUnits: 1n }), /nothing to claim/);
  g.held = { 1: 5_000_000n };
  await assert.rejects(() => sweepGift(g, { asset: 1, to: 'tacit2:d', feeUnits: null }), /fee has not loaded/);
  assert.equal(asked, 0);
});

test('held in more than two notes, one sweep moves what the wallet says one spend can (the two largest), and the contents say it is partial', async () => {
  const w = world();
  const g = w.factory.forRoot(ROOT_B), note = (value, spent = null) => ({ asset: 1, value: String(value), spent });
  g.held = { 1: 1_000_000n }; g.noteList = [note(500_000), note(300_000), note(100_000), note(100_000)];
  const c = await giftContents(g);
  assert.equal(c.have[1], 1_000_000n);
  assert.equal(c.send[1], 750_000n, 'the two largest (800,000) less the 50,000 fee');
  assert.equal(c.partial[1], true);
  await sweepGift(g, { asset: 1, to: 'tacit2:dest', feeUnits: 50_000n });
  assert.equal(g.sent[0].amount, 750_000n);
  // spent notes and other assets are not held: two notes make one spend
  g.sent.length = 0; g.held = { 1: 1_000_000n }; g.noteList = [note(500_000), note(500_000), note(900_000, 7), { asset: 2, value: '900000', spent: null }, note(0)];
  const d = await giftContents(g);
  assert.equal(d.send[1], 950_000n);
  assert.equal(d.partial[1], false);
});

test('rediscovery from the keys finds each gift that still holds something, with or without a PIN', async () => {
  memoryStorage();
  const w = world(); const s = sender(w, [{ asset: 1, value: '1', spent: 9 }, { asset: 1, value: '1', spent: null }]);   // index 3 now
  // gifts 1 (no PIN) and 2 (PIN) were made and are unclaimed; gift 0 was claimed (empty)
  const env = envFor(w);
  const g1 = await giftAt(env, 1, false), g2 = await giftAt(env, 2, true);
  g1.adapter.held = { 1: 4_000n };
  g2.adapter.held = { 3: 9_000n };
  const steps = [];
  const found = await findGifts(env, { onStep: (i, of) => steps.push([i, of]) });
  assert.deepEqual(steps.map((x) => x[0]), [0, 1, 2, 3]);
  assert.deepEqual(found.map((f) => [f.index, f.pinned, Object.keys(f.have)]), [[1, false, ['1']], [2, true, ['3']]]);
  // the link and PIN it gives open the same wallets again
  assert.equal(await (await openGift({ factory: w.factory }, found[1].link, found[1].pin)).address(), await g2.adapter.address());
  assert.equal(giftHash(found[0].link), giftHash(g1.link));
  await assert.rejects(() => findGifts({ ...env, wallet: () => null }), /Connect your wallet/);
});

test('a second try while the first gift is still landing leaves the first record alone and sends nothing', async () => {
  const mem = memoryStorage();
  const w = world(), s = sender(w);
  const first = await makeGift(envFor(w), { asset: 1, amount: 100n });
  const short = await s.shortAddress(), kept = readGifts(short)[0];
  // the number has not moved (no block has taken the first spend), and the gift's own wallet already has its payment on the way
  w.factory.forRoot(await giftRoot(first.link.secret, ''));
  [...w.wallets.values()].find((x) => x !== s && x.coming).coming.push({ asset: 1, value: '100' });
  s.sent.length = 0;
  await assert.rejects(() => makeGift(envFor(w), { asset: 1, amount: 999n }), /still landing/);
  assert.equal(s.sent.length, 0, 'nothing was sent');
  assert.deepEqual(readGifts(short)[0], kept, 'the first gift keeps its amount and state');
  assert.ok(mem.size);
});

test('a try the wallet\'s own lock turns away leaves the earlier record alone', async () => {
  memoryStorage();
  const w = world(), s = sender(w);
  await makeGift(envFor(w), { asset: 1, amount: 100n });
  const short = await s.shortAddress(), kept = readGifts(short)[0];
  s.send = async () => { throw new Error('An earlier spend is still landing.'); };   // the lock: thrown before any stage is reported
  await assert.rejects(() => makeGift(envFor(w), { asset: 1, amount: 999n }), /still landing/);
  assert.deepEqual(readGifts(short)[0], kept);
});
