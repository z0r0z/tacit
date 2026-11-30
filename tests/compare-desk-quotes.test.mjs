import test from 'node:test';
import assert from 'node:assert/strict';
import { compareQuotes, makeDeskSelection, minimumOutput } from '../dapp/btcswap-quotes.js';

const asset = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const amount = '10000000000'; // 100 TAC
const desk = i => ({ url: 'https://desk' + i + '.example', deskPub: '02' + String(i).padStart(64, '0') });
const config = { amount, minOut: '9000000000', minValiditySecs: 60, maxHolderBlocks: 288, desks: [desk(1), desk(2)] };

function feeds({ info = () => ({}), quote = () => ({}), fail, cfg = config } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const d = cfg.desks.find(d => url.startsWith(d.url + '/'));
    const path = new URL(url).pathname;
    calls.push([d.url, path, opts.method ?? 'GET']);
    assert.equal(opts.redirect, 'error');
    assert.ok(opts.signal);
    if (fail?.(d, path)) throw Error('offline');
    const terms = { v: 1, deskPub: d.deskPub, asset, minAmount: '1', maxAmount: '999999999999999999999999999999',
      feeBps: d === cfg.desks[0] ? 700 : 500, flatFee: '0', available: cfg.amount, csvHolder: 288, csvDesk: 144, ...info(d) };
    if (path === '/info') return Response.json(terms);
    assert.equal(path, '/quote');
    assert.deepEqual(JSON.parse(opts.body), { amount: cfg.amount });
    const n = BigInt(cfg.amount);
    return Response.json({ id: 'a'.repeat(32), deskPub: d.deskPub, asset, value: cfg.amount,
      out: String(n - n * BigInt(terms.feeBps) / 10000n - BigInt(terms.flatFee)), csvHolder: terms.csvHolder,
      validUntil: 2000, ...quote(d) });
  };
  return { run: (now = () => 1000) => compareQuotes(cfg, { fetchImpl, now }), calls, fetchImpl };
}

test('ranks actual quotes by net units, and only sends the amount', async () => {
  const {run,calls} = feeds();
  const r = await run();
  assert.deepEqual(r.quotes.map(x => [x.url, x.out]), [[desk(2).url, '9500000000'], [desk(1).url, '9300000000']]);
  assert.equal(calls.length, 4);
});

test('page confirmation uses the displayed quote and rechecks time after fetching coins', async () => {
  const { fetchImpl } = feeds();
  let at = 1000;
  const book = makeDeskSelection({ ...config, maxDiscountBps: 500, maxLockFeeSats: 100 }, { now: () => at, fetchImpl });
  const q = await book.quote(amount);
  assert.equal(q.out, '9500000000');
  assert.equal(minimumOutput(11n, 500), 11n);
  assert.throws(() => book.check('99', q), /new quote/);
  assert.throws(() => book.check(amount, { ...q, out: '1' }), /new quote/);
  assert.doesNotThrow(() => book.check(amount, q));
  at = 1941;
  assert.throws(() => book.consume(amount, q), /expires/);
  at = 1940;
  const pair = { commitTx: { inputs: [], outputs: [{ value: 500 }] }, revealTx: { outputs: [{ value: 546 }] } };
  assert.throws(() => book.consume(amount, q, pair, [], [{ value: 647 }]), /fee limit/);
  book.consume(amount, q, pair, [], [{ value: 646 }]);
  assert.throws(() => book.consume(amount, q), /new quote/);
});

test('accepts an exact floor and skips an inferior desk before requesting its quote', async () => {
  const { run, calls } = feeds({ cfg: { ...config, minOut: '9500000000' } });
  const r = await run();
  assert.equal(r.quotes.length, 1);
  assert.equal(r.excluded[0].reason, 'below minimum output');
  assert.equal(calls.filter(c => c[1] === '/quote').length, 1);
});

test('matches integer truncation and flat fee above the JavaScript safe-integer limit', async () => {
  const amount = '10000000000000000123';
  const f = feeds({ cfg: { ...config, amount }, info: () => ({ feeBps: 1, flatFee: '17' }) });
  const r = await f.run();
  assert.equal(r.quotes[0].out, '9999000000000000106');
});

test('checks remaining lifetime after all replies, including the exact cutoff', async () => {
  const f = feeds({ quote: d => ({ validUntil: d.url === desk(1).url ? 1059 : 1060 }) });
  const r = await f.run();
  assert.equal(r.quotes[0].url, desk(2).url);
  assert.equal(r.excluded[0].reason, 'quote expires too soon');
});

for (const [label, info, quote] of [
  ['foreign asset', { asset: '00'.repeat(32) }, {}], ['changed public key', {}, { deskPub: desk(3).deskPub }],
  ['mismatched amount', {}, { value: '1' }], ['missing inventory', { available: null }, {}],
  ['insufficient inventory', { available: '1' }, {}], ['fee discrepancy', {}, { out: '9900000000' }],
  ['changed lock time', {}, { csvHolder: 289 }], ['long wait', { csvHolder: 289 }, {}],
  ['invalid quote ID', {}, { id: 'bad' }], ['desk refusal', {}, { ok: false }],
]) {
  test('excludes ' + label + ' while keeping the other desk', async () => {
    const first = d => d.url === desk(1).url;
    const r = await feeds({ info: d => first(d) ? info : {}, quote: d => first(d) ? quote : {} }).run();
    assert.deepEqual(r.quotes.map(q => q.url), [desk(2).url]);
    assert.equal(r.excluded.length, 1);
  });
}

test('one offline desk does not mask a second quote', async () => {
  const r = await feeds({ fail: d => d.url === desk(2).url }).run();
  assert.equal(r.quotes[0].url, desk(1).url);
  assert.match(r.excluded[0].reason, /offline/);
});

test('invalid local limits, duplicate desks and insecure URLs make zero requests', async () => {
  for (const change of [{ minOut: '0' }, { amount: 1e10 }, { desks: [desk(1), desk(1)] },
    { desks: [{ ...desk(1), url: 'http://example.com' }] }, { maxHolderBlocks: null }]) {
    const f = feeds({ cfg: { ...config, ...change } });
    await assert.rejects(f.run);
    assert.deepEqual(f.calls, []);
  }
});

test('20-bridge illustration conserves TAC across the provider and a funded desk', async () => {
  const unit = 100000000n;
  async function replay(mode) {
    let evm = 1000n * unit, providerStuck = 0n, deskTracked = 200n * unit, deskStuck = 0n;
    const pledged = [100n * unit, 100n * unit];
    for (let i = 1; i <= 20; ++i) {
      evm -= BigInt(amount);
      if (i % 10 !== 0) { evm += BigInt(amount); continue; }
      providerStuck += BigInt(amount);
      if (mode === 'hold') continue;
      const available = pledged.reduce((a, b) => a + b, 0n);
      const r = await feeds({ info: () => ({ available: String(available) }) }).run();
      const selected = mode === 'rank' ? r.quotes[0] : r.quotes.find(q => q.url === config.desks[0].url);
      const paid = BigInt(selected.out);
      assert.ok(pledged.shift() >= paid); // change stays owned and is not repledged
      // Assume the quote fills and the resulting tracked note returns at par.
      providerStuck -= BigInt(amount);
      deskStuck += BigInt(amount);
      deskTracked -= paid;
      evm += paid;
    }
    assert.equal(evm + providerStuck + deskTracked + deskStuck, 1200n * unit);
    return [evm, providerStuck, deskTracked, deskStuck].map(n => n / unit);
  }
  assert.deepEqual(await replay('hold'), [800n, 200n, 200n, 0n]);
  assert.deepEqual(await replay('first'), [986n, 0n, 14n, 200n]);
  assert.deepEqual(await replay('rank'), [990n, 0n, 10n, 200n]);
});
