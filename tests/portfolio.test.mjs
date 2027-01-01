// dapp/portfolio.js: the front page's "Your Tacit" rows sorted into the places the Portfolio sheet shows, TAC split into its private and
// public part, a pool's liquidity counted once, and each group's worth; and the same rows by asset, for the Portfolio page.
//   node tests/portfolio.test.mjs
import assert from 'node:assert/strict';
import { portfolio, placeOf, byAsset, at18, marketRows, starfishRows, tideRows, mergeReads } from '../dapp/portfolio.js';

let pass = 0;
const ok = (name, c) => { assert.ok(c, name); pass++; console.log('  ok  ' + name); };
const E18 = 10n ** 18n;
const row = (key, v, more = {}) => ({ key, label: key, v, dec: 18, max: 4, ...more });
const keys = (g) => g.rows.map((r) => r.key);
const by = (gs) => Object.fromEntries(gs.map((g) => [g.id, g]));

// the rows as the page builds them, in its order, for a key that holds some of everything
const items = [
  row('teth', 125000000n, { dec: 8, meta: 'private', core: true, noteVals: [100000000n, 25000000n] }),
  row('dev', 4n * E18 / 10n, { meta: { s: 'private on <i>chains</i>' }, where: 'on Ethereum, Base' }),
  row('devtac', 1500n * E18, { meta: 'private on this device' }),
  row('ctac', 80000000000n, { dec: 8, meta: 'private on the Tacit chain' }),
  row('devtok-usdc', 250000000n, { dec: 6, meta: 'private on this device' }),
  row('tethbtc', 700000n, { dec: 8, meta: 'on Bitcoin · 2 notes · 1 ready to bring back', href: '#private/bitcoin/back' }),
  row('tac', 12000n * E18, { priv: 9000n * E18, core: true, meta: '9,000 private · 3,000 public', noteVals: [9000n * E18] }),
  row('btc', 1500000n, { dec: 8, meta: 'at your Bitcoin address' }),
  row('btc-aaaa', 500n, { dec: 8, meta: 'on Bitcoin', btcAsset: 'aa' }),
  row('sats-tac', 200n, { dec: 8, meta: 'Secret Sats, private on Bitcoin' }),
  row('cbtc', 2000000n, { dec: 8, meta: 'BTC locked · post its bond' }),
  row('cusd', 300n, { dec: 8, meta: '300 borrowed' }),
  row('cusdt', 120n, { dec: 6, meta: 'private' }),
  row('tacbtc', E18 / 100n, { meta: 'public', asset: 'tacbtc' }),
  row('tacd', 200n * E18, { meta: 'public', asset: 'tacd' }),
  row('pts', 4200, { num: true, core: true, meta: '12.5 TAC to claim' }),
  row('lpf-0', 6n * E18 / 10n, { unit: 'ETH', meta: 'private, farming', icons: ['a', 'b'], ring: true, open: 'farm/private-0' }),
  row('lp-0', E18 / 10n, { unit: 'ETH', meta: 'private, LP only', icons: ['a', 'b'], open: 'farm/private-0' }),
  row('lp-1', E18 / 4n, { unit: 'ETH', meta: 'private, LP only', icons: ['a', 'c'], open: 'farm/private-1' }),
  row('pubf', 8n * E18 / 10n, { unit: 'ETH', meta: 'public, in the old farm, earning points', ring: true, open: 'farm/public' }),
  row('rtac', 35n * E18, { unit: 'wTAC', meta: 'private, farm rewards' }),
  row('farm', 42n * E18, { unit: 'TAC', meta: 'about 0.005 ETH to claim' }),
  row('loans', 300n, { dec: 8, unit: 'cUSD', meta: '1 loan · 310%' }),
  row('air', 1000n * E18, { unit: 'TAC', meta: 'claim by 30 Nov' }),
];
const PX = { teth: 3400, dev: 3400, devtac: 0.5, ctac: 0.5, 'devtok-usdc': 1, tethbtc: 3400, tac: 0.5, tacpub: 0.5, btc: 97000, cbtc: 97000, cusd: 1, cusdt: 1, tacbtc: 97000, tacd: 1, 'lp-0': 3400, 'lp-1': 3400, pubf: 3400 };
const usd = (r) => (PX[r.key] != null && r.v != null ? Number(r.v) / 10 ** r.dec * PX[r.key] : null);
const amount = (v, dec) => String(Number(v) / 10 ** dec);

const gs = portfolio(items, { usd, amount }), g = by(gs);
ok('the groups come in one order: private, the pay pool, liquidity, public, Bitcoin, rewards, loans', gs.map((x) => x.id).join() === 'private,pay,lp,public,bitcoin,earned,owed');
ok('private tokens: tETH and TAC first, then the Tacit chain, then the rest as the page lists them', keys(g.private).join() === 'teth,tac,ctac,cbtc,cusd,cusdt');
ok('the pay pool: what the key holds privately on this device', keys(g.pay).join() === 'dev,devtac,devtok-usdc');
ok('public tokens: what the wallet holds', keys(g.public).join() === 'tacpub,tacbtc,tacd');
ok('on Bitcoin: BTC first, bridged notes last', keys(g.bitcoin).join() === 'btc,btc-aaaa,sats-tac,tethbtc');
ok('rewards and loans stand apart from what is held', keys(g.earned).join() === 'pts,farm,rtac,air' && keys(g.owed).join() === 'loans');

// a token may have any number of decimals, more than ether's 18 too
ok('an amount is brought to 18 places from any other number of them', at18(5n, 6) === 5n * 10n ** 12n && at18(7n) === 7n && at18(3n * 10n ** 24n, 24) === 3n * E18);
{ const many = byAsset(portfolio([row('devtok-xabcabcabca', 3n * 10n ** 24n, { dec: 24, label: 'FOO', meta: 'private on this device' })], { usd, amount })).assets; ok('a token with 24 decimals is an asset like the others', many.length === 1 && many[0].name === 'FOO' && many[0].v === 3n * E18 && many[0].soFar === 3n * E18); }

// TAC is one row on the page and two here
const tp = g.private.rows.find((r) => r.key === 'tac'), tu = g.public.rows.find((r) => r.key === 'tacpub');
ok('TAC is split: its private part with the private tokens, the rest public', tp.v === 9000n * E18 && tu.v === 3000n * E18 && tp.note === '' && tu.note === '');
ok('the notes behind it stay with the private part', tp.noteVals?.length === 1 && tu.noteVals == null);
ok('and both are counted as TAC', usd(tp) === 4500 && tu.kind === 'tac' && tu.usd === 1500);

// TAC's two parts are two reads (the pool's, and the wallet's own balance): each stands on its own, whatever became of the other
const tacParts = (more) => { const g1 = by(portfolio([row('tac', null, { priv: null, core: true, ...more })], { usd, amount })); return [g1.private.rows[0], g1.public.rows[0]]; };
{
  const [p, u] = tacParts({ pub: 3000n * E18 });
  ok('the public part shows while the pool is still being read', u.v === 3000n * E18 && u.usd === 1500 && !u.err && p.v === null && !p.err);
  const [p2, u2] = tacParts({ pub: 3000n * E18, privErr: true, err: true });
  ok('and when the pool could not be read, which is said of the private part alone', u2.v === 3000n * E18 && !u2.err && p2.v === null && p2.err === true);
  const [p3, u3] = tacParts({ priv: 9000n * E18, pub: null, pubErr: true, err: true });
  ok('the private part shows when the wallet could not be read', p3.v === 9000n * E18 && !p3.err && u3.v === null && u3.err === true);
  const g4 = by(portfolio([row('tac', 9000n * E18, { priv: 9000n * E18, pub: 0n, core: true })], { usd, amount }));
  ok('a public part that is none has no row', keys(g4.private).join() === 'tac' && !g4.public);
}

// a pool's liquidity is one row
const lp0 = g.lp.rows.find((r) => r.key === 'lp-0'), lp1 = g.lp.rows.find((r) => r.key === 'lp-1'), pf = g.lp.rows.find((r) => r.key === 'pubf');
ok('a share of a token\'s own pool is liquidity, not a token held', placeOf(row('lpx0x' + 'ab'.repeat(20), E18, { meta: 'pool share, private' })) === 'lp' && placeOf(row('xp0x' + 'ab'.repeat(20), E18, { meta: 'private' })) === 'private');
ok('a pool farmed in part is one row worth both parts, saying how much of each', g.lp.rows.length === 3 && lp0.v === 7n * E18 / 10n && lp0.note === '0.6 farming · 0.1 not farmed' && lp0.ring === true && lp0.open === 'farm/private-0');
ok('a pool with nothing farming says so, without the ring', lp1.v === E18 / 4n && lp1.note === 'not farmed' && lp1.ring === false);
ok('the public farm is named as that', pf.note === 'public farm' && pf.place === 'lp');

// what a row says under its name: the group already says where it is held
const note = (id, key) => g[id].rows.find((r) => r.key === key).note;
ok('"private" and "public" are not repeated on each row', note('private', 'teth') === '' && note('private', 'cusdt') === '' && note('public', 'tacbtc') === '' && note('pay', 'devtac') === '');
ok('what a row adds is kept', note('private', 'ctac') === 'on the Tacit chain' && note('private', 'cbtc') === 'BTC locked · post its bond' && note('private', 'cusd') === '300 borrowed' && note('pay', 'dev') === 'on Ethereum, Base');
ok('on Bitcoin the same', note('bitcoin', 'btc') === 'at your Bitcoin address' && note('bitcoin', 'btc-aaaa') === '' && note('bitcoin', 'sats-tac') === 'Secret Sats' && note('bitcoin', 'tethbtc') === '2 notes · 1 ready to bring back');
ok('a row keeps what opens it', g.bitcoin.rows.find((r) => r.key === 'tethbtc').href === '#private/bitcoin/back' && g.public.rows.find((r) => r.key === 'tacbtc').asset === 'tacbtc');

// worth
const sum = (id) => g[id].rows.reduce((a, r) => a + (r.usd ?? 0), 0);
ok('a group is worth its rows', Math.abs(g.private.usd - sum('private')) < 1e-9 && g.private.usd > 0 && Math.abs(g.lp.usd - (0.7 + 0.25 + 0.8) * 3400) < 1e-6);
ok('rewards and loans are not counted as held, so they carry no worth', g.earned.usd === null && g.owed.usd === null);
const all = ['private', 'pay', 'lp', 'public', 'bitcoin'].reduce((a, id) => a + g[id].usd, 0), flat = items.filter((r) => PX[r.key] != null || /^lpf?-/.test(r.key)).reduce((a, r) => a + Number(r.v) / 10 ** r.dec * (PX[r.key] ?? 3400), 0);
ok('and the groups add up to what the rows were worth before they were grouped', Math.abs(all - flat) < 1e-6);

// while it is still being read, and with no key
{
  const reading = by(portfolio([row('teth', null, { dec: 8, meta: 'private', core: true }), row('tac', null, { priv: null, core: true }), row('lpf-0', null, { unit: 'ETH', meta: 'private, farming' }), row('lp-0', E18, { unit: 'ETH', meta: 'private, LP only' })], { usd, amount }));
  ok('a balance not read yet stays unread in both TAC rows', reading.private.rows.find((r) => r.key === 'tac').v === null && reading.public.rows[0].v === null);
  ok('a pool with one part unread is not given a total, and says it is partly farming', reading.lp.rows[0].v === null && reading.lp.rows[0].note === 'partly farming');
  ok('and nothing unread is given a worth', reading.private.usd === null && reading.lp.usd === null);
}
{
  const none = by(portfolio([row('tac', 5n * E18, { priv: 0n, core: true, meta: 'on Ethereum' }), row('pts', 10, { num: true, core: true })], { usd, amount, hasKey: false }));
  ok('with only a wallet connected there is no private side: TAC is its public balance', !none.private && none.public.rows.length === 1 && none.public.rows[0].v === 5n * E18);
  const zero = by(portfolio([row('tac', 0n, { priv: 0n, core: true }), row('teth', 0n, { dec: 8, core: true, meta: 'private' })], { usd, amount }));
  ok('a key that holds no public TAC shows no public row for it', !zero.public && keys(zero.private).join() === 'teth,tac');
}
ok('a row the page adds later lands with the private or the public tokens by what it says of itself', placeOf({ key: 'new', meta: 'public' }) === 'public' && placeOf({ key: 'new', meta: 'private' }) === 'private' && placeOf({ key: 'devtok-dai', meta: 'x' }) === 'pay');
ok('nothing held is no groups', portfolio([], {}).length === 0 && portfolio(null).length === 0);

// by asset: the same rows turned the other way
{
  const KIND = { teth: 'eth', dev: 'eth', tethbtc: 'eth', devtac: 'tac', ctac: 'tac', tac: 'tac', btc: 'btc', cbtc: 'btc', tacbtc: 'btc', cusd: 'usd', cusdt: 'usd', 'devtok-usdc': 'usd', tacd: 'usd' };
  const kind = (r) => r.kind || (r.key.startsWith('sats-') ? (r.label === 'TAC' ? 'tac' : 'btc') : KIND[r.key]);
  const label = { teth: 'tETH', dev: 'ETH', tethbtc: 'tETH', devtac: 'TAC', ctac: 'TAC', tac: 'TAC', btc: 'BTC', cbtc: 'cBTC', tacbtc: 'tacBTC', cusd: 'cUSD', cusdt: 'USDT', 'devtok-usdc': 'USDC', tacd: 'TACD', 'sats-tac': 'TAC', 'btc-aaaa': 'RUNE' };
  const named = portfolio(items.map((r) => ({ ...r, label: label[r.key] || r.label })), { usd, amount });
  const pf = byAsset(named, { kind }), a = Object.fromEntries(pf.assets.map((x) => [x.name, x])), places = (x) => x.rows.map((r) => `${r.place}:${r.key}`).join();
  ok('TAC is one asset wherever it is: private, on the Tacit chain, in the pay pool, public, on Bitcoin', places(a.TAC) === 'private:tac,private:ctac,pay:devtac,public:tacpub,bitcoin:sats-tac');
  ok('ether is one asset however it is wrapped, and so is bitcoin', places(a.ETH) === 'private:teth,pay:dev,bitcoin:tethbtc' && places(a.BTC) === 'private:cbtc,public:tacbtc,bitcoin:btc');
  ok('each dollar token is its own asset: two different dollars are never added together', a.cUSD.rows.length === 1 && a.USDT.rows.length === 1 && a.USDC.rows.length === 1 && a.TACD.rows.length === 1);
  ok('a token the page does not price is its own asset too', a.RUNE.rows.length === 1 && a.RUNE.usd === null);
  ok('every row says which place it is in, by name, and the Tacit chain by its own', a.TAC.rows.map((r) => r.placeName).join() === 'V1 pool,Tacit chain,Pay pool,Public,On Bitcoin');
  ok("an asset's amount is its rows' added up, whatever places each is kept to", a.ETH.v === 125n * E18 / 100n + 4n * E18 / 10n + 7n * E18 / 1000n && a.ETH.dec === 18 && a.ETH.max === 4);
  ok('and it is worth its rows', Math.abs(a.ETH.usd - (1.25 + 0.4 + 0.007) * 3400) < 1e-6 && Math.abs(a.TAC.usd - (12000 + 1500 + 800) * 0.5) < 1e-6);
  ok('the most valuable asset comes first, and what has no worth comes last', pf.assets[0].name === 'TAC' && pf.assets.at(-1).usd === null && pf.assets.findIndex((x) => x.usd === null) > pf.assets.findIndex((x) => x.name === 'cUSD'));
  ok('liquidity, rewards and loans are not assets: they stand beside them', pf.positions.length === 3 && pf.earned.map((r) => r.key).join() === 'pts,farm,rtac,air' && pf.owed.length === 1 && !pf.assets.some((x) => x.rows.some((r) => /^(lp|pts|farm|air|loans)/.test(r.key))));
  const all = pf.assets.reduce((n, x) => n + (x.usd ?? 0), 0), held = ['private', 'pay', 'public', 'bitcoin'].reduce((n, id) => n + g[id].usd, 0);
  ok('the assets add up to what the places held', Math.abs(all - held) < 1e-6);
  const reading = byAsset(portfolio([row('teth', null, { dec: 8, meta: 'private', core: true, label: 'tETH' }), row('dev', E18, { meta: 'private on this device', label: 'ETH' })], { usd, amount }), { kind });
  ok('an asset with a place still being read has no amount yet', reading.assets.length === 1 && reading.assets[0].v === null && reading.assets[0].rows.length === 2);
  ok('nothing held is no assets', byAsset([], {}).assets.length === 0 && byAsset(null).assets.length === 0);
}

// liquidity the wallet holds itself: the TAC / ETH pool's shares kept out of its farm, and the vault tokens' markets (dapp/vault/pools.js)
{
  const U6 = 10n ** 6n;
  const mk = marketRows([
    { pool: '0xAAA', vault: 'eth', synthIs0: false, r0: 6n * E18, r1: E18 / 20n, supply: 60n * E18, mine: 30n * E18 },   // half of 6 ETH and 0.05 TACE
    { pool: '0xBBB', vault: 'usd', synthIs0: false, r0: 100n * U6, r1: 300n * E18, supply: 10n * E18, mine: E18 },      // a tenth of 100 USDC and 300 TACD
    { pool: '0xCCC', vault: 'usd', synthIs0: true, r0: 10n * E18, r1: 5n * U6, supply: E18, mine: E18 },                // all of 10 TACD and 5 USDC, TACD the first token
    { pool: '0xDDD', vault: 'eth', synthIs0: false, r0: E18, r1: E18, supply: E18, mine: 0n },                          // none held
    { pool: '0xEEE', vault: 'eth', synthIs0: false, r0: 0n, r1: 0n, supply: 0n, mine: 0n },                             // never opened
    { pool: '0xFFF', vault: 'btc', synthIs0: false, r0: E18, r1: E18, supply: E18, mine: E18 },                         // no peg to count it at
    { pool: '0x111', vault: 'tac', r0: 10n * E18, r1: 40000n * E18, supply: 100n * E18, mine: E18 },                    // a hundredth of the TAC / ETH pool: twice 0.1 ETH
  ]);
  ok('a market row for each pool the wallet has shares in, and none for the rest', mk.map((r) => r.key).join() === 'publ-0xaaa,publ-0xbbb,publ-0xccc,publ-tac');
  ok('the TAC / ETH pool is worth twice its ether, says it earns points, and opens the farm page', mk[3].v === E18 / 5n && mk[3].kind === 'eth' && mk[3].label === 'TAC / ETH'
    && mk[3].where === 'public, earning points' && mk[3].open === 'farm/public' && !mk[3].href && placeOf(mk[3]) === 'lp');
  ok('worth its part of both sides in the quote, the vault token at its peg', mk[0].v === 3025n * E18 / 1000n && mk[0].dec === 18 && mk[0].kind === 'eth'
    && mk[1].v === 40n * U6 && mk[1].dec === 6 && mk[1].kind === 'usd' && mk[2].v === 15n * U6);
  ok('named by its pair, and it opens the vault page at its markets', mk[0].label === 'TACE / ETH' && mk[1].label === 'TACD / USDC' && mk[0].href === '/vault/#v=eth&pools' && mk[1].href === '/vault/#v=usd&pools');
  ok('nothing read is no rows', marketRows([]).length === 0 && marketRows(null).length === 0);

  const loose = mk.pop();   // the TAC / ETH pool's row, as the page makes it
  const farmed = row('pubf', 8n * E18 / 10n, { unit: 'ETH', meta: 'public, in the old farm, earning points', ring: true, open: 'farm/public' });
  const worth = (r) => (r.kind === 'usd' ? Number(r.v) / 10 ** r.dec : Number(r.v) / 10 ** r.dec * 3400);
  const pub = by(portfolio([farmed, loose, ...mk], { usd: worth, amount }));
  ok('liquidity held in the wallet is a position, not a public token', keys(pub.lp).join() === 'pubf,publ-tac,publ-0xaaa,publ-0xbbb,publ-0xccc' && !pub.public && placeOf({ key: 'publ-x', meta: 'public' }) === 'lp');
  const said = (key) => pub.lp.rows.find((r) => r.key === key).note;
  ok('each says it is public, and whether a farm holds it', said('pubf') === 'public farm' && said('publ-tac') === 'public, earning points' && said('publ-0xaaa') === 'public');
  ok('and is counted in what liquidity is worth', Math.abs(pub.lp.usd - ((0.8 + 0.2 + 3.025) * 3400 + 40 + 15)) < 1e-6);
  const pf = byAsset(Object.values(pub));
  ok('on the Portfolio page they stand with the other positions', pf.positions.length === 5 && pf.assets.length === 0);
}

// Starfish and the Tide Pool, as /spx/read-worker.js reads them
{
  const E8 = 10n ** 8n, kind = (r) => r.kind || null, worth = (r) => (r.usdPer != null ? Number(r.v) / 10 ** r.dec * r.usdPer : r.kind === 'eth' ? Number(r.v) / 10 ** r.dec * 3400 : null);
  const read = mergeReads([
    [{ asset: 1, units: String(2n * E8), coming: '0' }, { asset: 2, units: '0', coming: String(E8) }],
    [{ asset: 1, units: String(E8), coming: '0' }],
  ]);
  const eth = read.find((r) => r.asset === 1);
  ok('what two sign-ins hold on one chain is added up, asset by asset', read.length === 2 && BigInt(eth.units) === 3n * E8);
  const sf = starfishRows(read, { wstUsd: 4000 });
  ok('a Starfish row is in the Starfish place, and its amount is never kept in plain storage', sf.length > 0 && sf.every((r) => placeOf(r) === 'starfish' && r.sealed === true && r.noDelta === true));
  const g2 = by(portfolio([row('teth', E18, { dec: 18, meta: 'private', core: true }), ...sf], { usd: worth, amount }));
  ok('and it stands apart from the V1 pool', g2.starfish.rows.length > 0 && g2.private.rows.length === 1 && g2.starfish.name === 'Starfish' && g2.private.name === 'V1 pool');
  ok('nothing read is no rows', starfishRows(null, {}).length === 0 && tideRows(null).length === 0 && mergeReads([]).length === 0);
  const part = byAsset(portfolio([row('teth', null, { dec: 18, meta: 'private', core: true, kind: 'eth', label: 'ETH' }), row('dev', E18, { meta: 'private on this device', kind: 'eth', label: 'ETH' })], { usd: worth, amount }), { kind });
  ok('an asset with a place unread has no total, and says what is known so far', part.assets[0].v === null && part.assets[0].soFar === E18);
  ok('a vault is listed with loans, not with what is held', placeOf({ key: 'vault-usd' }) === 'owed');
}

console.log(`\n${pass} passed, 0 failed`);
