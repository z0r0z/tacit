// node --require ./tools/noweb.cjs --test tests/starfish-stable-journeys.test.mjs
// Fresh VM contexts model a reload. Only localStorage and the synthetic chain survive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from './_jsdom.mjs';
import * as v2 from '../dapp/starfish/wallet/starfish-v2.js';
import * as activity from '../dapp/starfish/wallet/activity.js';

const source = file => readFileSync(new URL('../dapp/starfish/' + file, import.meta.url), 'utf8');
const card = source('card.js');
const wallet = source('wallet/starfish-v2-wallet.js');
const html = source('index.html');
const C = v2.V2_CONTRACTS;
const owner = '0x' + 'ab'.repeat(20), escrow = '0x' + 'cd'.repeat(20);
const dai = '0x6b175474e89094c44da98b954eedeac495271d0f';
const hash = '0x' + '12'.repeat(32);
const word = n => BigInt(n).toString(16).padStart(64, '0');
const arg = (data, i) => BigInt('0x' + data.slice(10 + i * 64, 74 + i * 64));
const noop = () => {};
const terms = { bought: n => n, paidOut: n => n };
class Wallet {
  shortAddress() { return 'offline'; }
  balance(id) { return [3, 4].includes(id) ? 9999999999n : 0n; }
  notes() { return JSON.stringify([3, 4].map(asset => ({asset, value:'9999999999'}))); }
  counters() { return [0, 0]; }
  restoreCounters() {}
  deposit(_, shares, amount) {
    return { depositShares: () => shares, depositAmount: () => amount,
      body: () => new Uint8Array(32), payload: () => new Uint8Array(128) };
  }
}

// Supply the imports and replace the WASM, pool snapshot and leader boundaries.
// Keep the adapter, deposit sizing, permit, encoding and storage code intact.
const walletCode = wallet.slice(wallet.indexOf('const UNIT =')).replace(/^export (?:default )?/gm, '') + `
  initWallet = async () => V2_CONTRACTS;
  chainPool = async () => ({pool: 100000000000n, shares: 100000000000n});
  poolTerms = async () => ({terms});
  scanWallet = async () => {};
  waitReceipt = async () => { throw Error('leader disconnected'); };
  configureV2Wallet(config);
  __test.setSpender(spend);
  ({ w: adapter(new Uint8Array(32)), api: __test });
`;
function part(a, b) {
  const start = card.indexOf(a), end = card.indexOf(b, start);
  assert.ok(start >= 0 && end > start, a);
  return card.slice(start, end);
}
const cardCode = [
  part('const COMBINE_FIRST =', 'const TOKEN_OF ='),
  part('const noteCount =', 'async function combineNotes(').replace(/^export /gm, ''),
  part('const amtText =', 'const fmt ='), part('const zapOf =', 'async function stableOut('),
  part('const ETH_FROM_DAI =', 'const outKey ='), part('let swapsAt =', 'function paintSwaps()'),
  part('const publishIntent =', 'let swapTimer ='), part('function confirmSpend(', 'async function ethToWsteth'),
  part('let displayedDeposit =', 'function sessionProvider(').replace('displayedDeposit = deposit;', 'displayedDeposit = deposit; messages.push(text);'), part('const attempt =', 'async function balances()'), 'let flow = 0;', part('function amountError()', 'if (!V2_ALPHA &&'),
  '({go, confirmSpend, runSwap, swapsFetch, busy: () => swapsBusy})',
].join('\n');

function journey(key) {
  const sourceId = key === 'wsteth-eth' ? 4 : 3;
  const { window } = new JSDOM(html, { url: 'https://offline.invalid/' });
  const { document, localStorage } = window;
  const $ = id => document.getElementById(id);
  const chain = { have: 0n, time: 1800000000000, outcome: 'mined', accept: true, posts: 0, exits: 0, checks: 0 };
  const txs = [], prompts = [], permits = [], messages = [];
  const scale = ['usdc', 'usdt'].includes(key) ? 10n ** 12n : 1n;
  const pay = 25n * 10n ** 18n / scale;
  const zap = ['usde', 'bold'].includes(key) ? C.stableZap2 : C.stableZap;
  function read(to, data) {
    switch (data.slice(0, 10)) {
      case '0x8f79306e':
        assert.equal(to, zap);
        assert.equal(arg(data, 0), BigInt(C[key]));
        return arg(data, 1) * scale;
      case '0xdd62ed3e': return 2n ** 255n;
      case '0x70a08231': return arg(data, 0) === BigInt(escrow) ? chain.have : chain.thin ? 1n : 10n ** 24n;
      case '0xa7bd6f1b': case '0xabbdf9af': return 0n;   // owed on the core, ran on the router
      case '0xf4c04d8f': return escrow;
      case '0x5e0d443f':
        if (arg(data, 0) === 0n) return arg(data, 2) / 10n ** 12n;
        return arg(data, 2) * (key === 'bold' ? 10n ** 12n : 1n);
      case '0xcdca1753': return arg(data, 1);
      case '0xc6a5026a': return arg(data, 2);
      case '0x0aea3f4f': return 1n;
      case '0x67561b06': return 4096;
      case '0xbae667bc': case '0x00000000': return dai;
      default: throw Error('unexpected read ' + data);
    }
  }
  function reload(tab) {
    const config = {
      owner, exitAndCall: true, pollMs: 0, keccak: () => new Uint8Array(32),
      read: (to, data) => data.startsWith('0x1808eeb8')
        ? '0x' + word(chain.reclaimed ? 0 : owner) + word(1800000000) + word(0)
        : '0x' + word(read(to, data)),
      readEach: (to, data) => Array(3).fill(config.read(to, data)),
      signTypedData: typed => { permits.push(typed.message); return '0x' + '11'.repeat(65); },
      getLogs: ({ topics }) => txs.filter(tx => tx.data.startsWith('0xaff907e9')).map(tx => ({
        topics: [topics[0], '0x' + word(escrow)], data: '0x' + tx.data.slice(10),
      })),
      sendTx: tx => { txs.push(tx); return hash; },
      depositReceipt: !chain.outcome ? null : async transactionHash => {
        chain.checks++;
        return chain.outcome ? { transactionHash, blockHash: hash, status: chain.outcome === 'mined' ? '0x1' : '0x0' } : null;
      },
      intentReads: (to, data) => {
        if (data.startsWith('0x70a08231')) assert.equal(to.toLowerCase(), sourceId === 4 ? '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0' : dai);
        else assert.match(data, /^0x(a7bd6f1b|abbdf9af)/, 'only the core credit and the router run are read besides');
        return config.readEach(to, data);
      },
      intentReceipt: async transactionHash => chain.outcome ? { transactionHash, blockHash: hash, status: chain.outcome === 'mined' ? '0x1' : '0x0' } : null,
      txStatus: chain.outcome ? () => { chain.checks++; return chain.outcome; } : null,
    };
    const { w, api } = runInNewContext(walletCode, {
      ...v2, ...activity, localStorage: chain.blockWrites ? { getItem: () => null, setItem: noop } : localStorage,
      Uint8Array, TextEncoder, setTimeout, config, Wallet, terms,
      Date: { now: () => chain.time }, crypto: { getRandomValues: b => b.fill(1) },
      seedFromRoot: noop, makeScanCache: async () => null, AssetTerms: class { constructor() { return terms; } },
      readV2Fee: async () => ({ assets: [{ asset: sourceId, depositFee: '1000', fee: '1000' }] }), readV2State: async () => ({}),
      readV2Receipt: async () => ({ status: 'refused', error: 'This deposit may be reclaimed now' }),
      postV2Spend: async () => { chain.posts++; return { id: hash, status: 'queued' }; },
      spend: async (_, asset, amount, dest, options) => {
        assert.equal(asset, sourceId);
        assert.equal(amount, 2500000000n);
        assert.equal(dest, escrow);
        await options.beforePost();
        assert.equal(api.intentsRead('offline')[0].escrow, dest);
        chain.exits++;
        throw Error('exit reply lost');
      },
    });
    const S = { root: {}, flights: [], asset: v2.V2_ASSETS.find(a => a.id === sourceId), tab, stableIn: !chain.target, swaps: [],
      payStable: tab === 'withdraw' ? null : document.querySelector('[data-stable][data-asset="' + key + '"]').dataset.asset,
      outStable: sourceId === 4 ? $('sfc-out-eth').querySelector('[data-out="eth"]').dataset.out :
        $('sfc-out').querySelector('[data-out="' + key + '"]').dataset.out };
    $('sfc-amt').value = '25';
    $('sfc-to').value = owner;
    const view = runInNewContext(cardCode, {
      ...v2, S, $, document, wallet: () => w, reads: { reverted: new Set() },
      landing: () => S.asset, landsPrivate: () => null, warmCheer: noop, paintActs: noop, settleFlights: noop, walletPrompts: {checkedPrompt: noop}, paint: noop, balances: noop, cheer: noop,
      zapping: () => false, swapping: () => false, plain: e => e.message, messages, RECOVERY: "/starfish/wallet/#deposit-recovery",
      fmt: v2.formatValue, setTimeout, askYes: text => { prompts.push(text); return chain.accept && !text.startsWith('Publish'); }, confirm: text => { prompts.push(text); return chain.accept && !text.startsWith('Publish'); },
    });
    async function action() {
      view.swapsFetch();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(view.busy(), false);
      return $('sfc-swaps').querySelector('[data-swap]')?.dataset;
    }
    return { ...view, w, api, action, panel: $('sfc-swaps') };
  }
  return { reload, chain, pay, zap, txs, prompts, permits, messages, localStorage };
}

for (const key of ['usdc', 'usdt', 'usds', 'usde', 'bold']) {
  test(key + ' exact payment survives a lost leader receipt', async () => {
    const { reload, chain, pay, zap, txs, prompts, permits, messages } = journey(key);
    chain.accept = false;
    await reload('deposit').go();
    assert.equal(prompts.length, 1);
    assert.equal(permits.length + txs.length + chain.posts, 0);
    chain.accept = true;
    await reload('deposit').go();
    assert.equal(messages.at(-1), 'leader disconnected');
    assert.match(prompts.at(-1), /pay exactly 25 .*DAI.*back to your wallet/i);
    assert.equal(permits[0].spender, zap);
    assert.equal(permits[0].permitted.token, C[key]);
    assert.equal(BigInt(permits[0].permitted.amount), pay);
    assert.equal(chain.posts, 1);
    assert.equal(txs.length, 1);
    const [{ to, data }] = txs;
    assert.equal(to, zap);
    assert.ok(data.startsWith('0x4738fbd1'));
    assert.equal(arg(data, 0), 3n);
    assert.equal(arg(data, 4), BigInt(owner));
    assert.equal(arg(data, 5), BigInt(C[key]));
    assert.equal(arg(data, 6), pay);
    assert.equal(arg(data, 7), 24875n * 10n ** 15n);
    chain.time += 31 * 86400 * 1000;
    const { w } = reload('deposit');
    const [row] = await w.pending();
    assert.equal(row.txHash, hash);
    assert.equal(row.reclaimNow, true);
    await w.reclaim(row.id);
    assert.equal(txs[1].to, C.chain);
    assert.equal(txs[1].data, '0x1daa57fb' + data.slice(10, 10 + 5 * 64));
    chain.reclaimed = true;
    assert.equal((await reload('deposit').w.pending()).length, 0);
    assert.equal(row.reclaim.refund, owner);
    assert.equal(BigInt(row.reclaim.amount) * 10n ** 10n, arg(data, 7));
  });

  test(key + ' target DAI deposit keeps recovery after confirmed revert', async () => {
    const { reload, chain, pay, txs, permits, messages } = journey(key);
    chain.target = true;
    chain.outcome = 'reverted';
    await reload('deposit').go();
    assert.match(messages.at(-1), /Ethereum transaction reverted/);
    assert.equal(chain.checks, 2);
    assert.ok(arg(txs[0].data, 6) > pay);
    assert.equal(arg(txs[0].data, 6), BigInt(permits[0].permitted.amount));
    const kept = await reload('deposit').w.pending();
    assert.equal(kept.length, 1);
    assert.equal(kept[0].revertedTx, hash);
    assert.ok(kept[0].reclaim);
  });

}
for (const key of ['eth', 'wsteth-eth']) {
  test(key + ' consent shows exact ETH amounts including one wei', () => {
    const { reload, prompts } = journey(key);
    const { confirmSpend } = reload('withdraw');
    const info = { kind: 'exit-and-call', asset: key === 'eth' ? 'DAI' : 'wstETH', amount: 100000000n, exitProceeds: 99900000n };
    confirmSpend({ ...info, swap: { key, floor: 49000000000000n, quoted: 49000000000001n } });
    assert.match(prompts[0], /at least 0\.000049 ETH \(quoted 0\.000049000000000001\)/);
    confirmSpend({ ...info, swap: { key, floor: 1995050000000000000n, quoted: 2000000000000000000n } });
    assert.match(prompts[1], /at least 1\.99505 ETH \(quoted 2\)/);
  });
}

for (const key of ['usdc', 'usdt', 'usds', 'usde', 'bold', 'eth', 'wsteth-eth']) {
  const symbol = key === 'wsteth-eth' ? 'wstETH' : 'DAI';
  const token = symbol === 'DAI' ? dai : '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0';
  test(key + ' interrupted exit, restore and ' + symbol + ' refund', async () => {
    const { reload, chain, txs, prompts, messages, localStorage } = journey(key);
    await reload('withdraw').go();
    assert.equal(messages.at(-1), 'exit reply lost');
    assert.equal(chain.exits, 1);
    assert.match(prompts[0], /at least .*public on Ethereum/s);
    const saved = reload('withdraw');
    const [{ intent }] = await saved.w.intents();
    assert.equal(intent.to, owner);
    assert.equal(intent.refund, owner);
    assert.equal(intent.calls.length, key === 'bold' ? 2 : 1);
    assert.equal(intent.calls[0].amount, intent.amount);
    assert.equal(intent.calls[0].token.toLowerCase(), token);
    if (key === 'eth' || key === 'wsteth-eth') {
      assert.match(prompts[0], /swap it to ETH/);
      assert.ok(prompts[0].includes('as ' + symbol + '.'));
      assert.ok(intent.calls[0].data.startsWith('0xac9650d8'));
    } else if (key === 'usds') {
      assert.ok(intent.calls[0].data.startsWith('0x04e45aaf'));
      assert.equal(arg(intent.calls[0].data, 1), BigInt(C.usds));
      assert.equal(arg(intent.calls[0].data, 3), BigInt(owner));
      assert.equal(arg(intent.calls[0].data, 5), intent.amount * 995n / 1000n);
    } else {
      assert.equal(intent.outTokens[0], C[key]);
      const last = intent.calls.at(-1);
      assert.equal(arg(last.data, 3), intent.minOuts[0]);
      assert.equal(arg(last.data, 1), key === 'usdt' ? 2n : key === 'usdc' ? 1n : 0n);
      if (key === 'bold') {
        assert.equal(intent.outTokens[1].toLowerCase(), C.usdc.toLowerCase());
        assert.equal(intent.minOuts[1], 1n);
        assert.equal(last.amount, arg(intent.calls[0].data, 3));
        assert.equal(intent.minOuts[0], last.amount * 10n ** 12n * 996n / 1000n);
      } else {
        const scale = key === 'usde' ? 1n : 10n ** 12n;
        assert.equal(intent.minOuts[0], intent.amount / scale * 995n / 1000n);
      }
    }
    assert.equal(await saved.action(), undefined);
    assert.ok(txs[0].data.startsWith('0xaff907e9'));
    const backup = await saved.w.exportIntents();
    localStorage.clear();
    const restored = reload('withdraw');
    assert.equal(await restored.w.importIntents(backup), 1);
    assert.equal(await restored.w.importIntents(backup), 0);
    chain.have = 1n;
    assert.equal(await restored.action(), undefined);
    assert.equal((await restored.w.intents())[0].status, 'saved');
    chain.have = intent.amount;
    const ready = reload('withdraw');
    const run = await ready.action();
    assert.equal(run.act, 'run');
    chain.outcome = 'reverted';
    await ready.runSwap(run.swap, run.act);
    assert.match(messages.at(-1), /Waiting for Ethereum to confirm it/);
    assert.equal(txs[1].data, restored.api.intentCall('execute', intent));
    chain.time = Number(intent.deadline + 1n) * 1000;
    chain.outcome = 'mined';
    const late = reload('withdraw');
    const refund = await late.action();
    assert.equal(refund.act, 'refund');
    assert.ok(late.panel.textContent.includes('take the ' + symbol + ' back'));
    await late.runSwap(refund.swap, refund.act);
    assert.equal(txs[2].data, late.api.refundCall(intent, token));
    assert.equal((await late.w.intents())[0].status, 'pending');
    assert.equal((await reload('withdraw').action()).act, 'refund');
    chain.have = 0n;
    assert.equal(await reload('withdraw').action(), undefined);
  });

  test(key + ' recover announced exit after storage loss and finish', async () => {
    const { reload, chain, txs, localStorage, messages } = journey(key);
    await reload('withdraw').go();
    localStorage.clear();
    const recovered = reload('withdraw');
    assert.equal((await recovered.w.intents()).length, 0);
    const [found] = await recovered.w.recoverIntents();
    assert.equal(found.escrow, escrow);
    chain.have = found.intent.amount;
    chain.outcome = null;
    const waiting = reload('withdraw');
    const run = await waiting.action();
    assert.equal(run.act, 'run');
    await waiting.runSwap(run.swap, run.act);
    assert.match(messages.at(-1), /Waiting for Ethereum to confirm it/);
    assert.equal((await waiting.w.intents())[0].status, 'pending');
    // The first submission was dropped. A new session still offers the funded swap.
    chain.outcome = 'mined';
    const retry = reload('withdraw');
    const next = await retry.action();
    assert.equal(next.act, 'run');
    await retry.runSwap(next.swap, next.act);
    assert.match(messages.at(-1), /Waiting for Ethereum to confirm it/);
    assert.equal(txs[2].data, txs[1].data);
    assert.equal(txs[2].to, C.calls);
    chain.have = 0n;
    assert.equal(await reload('withdraw').action(), undefined);
  });
}

for (const key of ['usds', 'usde', 'bold']) {
  test(key + ' insufficient pool liquidity stops before signing', async () => {
    const { reload, chain, txs, permits, messages } = journey(key);
    chain.thin = true;
    await reload('deposit').go();
    assert.match(messages.at(-1), /pool holds little/);
    assert.equal(permits.length + txs.length + chain.posts, 0);
  });
}

test('failed intent readback blocks publication and exit', async () => {
  const { reload, chain, txs, messages } = journey('bold');
  chain.blockWrites = true;
  await reload('withdraw').go();
  assert.match(messages.at(-1), /could not save the intent/);
  assert.equal(chain.exits + txs.length, 0);
});
