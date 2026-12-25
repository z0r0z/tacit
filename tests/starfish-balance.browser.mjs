// PLAYWRIGHT=/path/to/playwright-core node tests/starfish-balance.browser.mjs
// Serve the actual card from disk. No wallet, RPC or network access.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome' });
const mocks = {
  '/starfish/tracker.js': '',
  '/json-rpc.js': `
    export const jsonRpc = () => async (method, params) => {
      if (method === 'eth_getBalance') return '1000000000000000000';
      const rate = method === 'eth_call' && params[0].data === '0x20a67ade' + (10n ** 8n).toString(16).padStart(64, '0');
      if (rate) window.rateSeen = true;
      if (rate && window.deferRate) {
        window.deferRate = false;
        return new Promise(resolve => { window.finishRate = () => resolve('1000000000000000000'); });
      }
      return '1';
    };`,
  '/starfish/wallet/move.js': 'export const relayQuote = async () => null, relaySubmit = null; export function injectCss() {} export function mountMove(_, options) { window.move = options; }',
  '/starfish/wallet/tornado.js': 'export const ethRoom = () => null;',
  '/starfish/wallet/box-complete.js': `
    export const completeEthBox = options => new Promise(resolve => {
      window.completion = { ...options, finish: status => resolve({ receipt: { status } }) };
    });`,
  '/starfish/glyphs.js': '',
  '/starfish/wallet/remember.js': `
    export function forget() {}
    export function stillConnected() { return false; }
    export function keep() {}
    export async function recall(load) { await load(); return { address: '0x' + 'ab'.repeat(20), root: {} }; }`,
  '/evm-wallet.js': `
    import { makeEvmWallet as realWallet } from '/evm-wallet.js?real';
    export const makeEvmWallet = () => ({
    signErc2612: realWallet().signErc2612,
    provider: () => window.injected, connect: async () => ({ address: 'cd'.repeat(20) }), deriveV2Root: async () => ({})
  });`,
  '/starfish/wallet/starfish-v2-wallet.js': `
    import { guardProvider } from '/wallet-prompts.js?second';
    let now = 10000;
    window.injected = guardProvider({
      calls: [],
      async request({ method, params }) {
        this.calls.push({ method, params });
        if (method === this.pause) await new Promise(resolve => { this.resume = resolve; });
        if (method === 'eth_chainId') return this.chain;
        if (method === 'wallet_switchEthereumChain' && this.slowSwitch) now += 500;
        if (method === 'eth_sendTransaction' && this.refuse) throw Object.assign(Error('denied'), { code: 4001 });
        if (method === 'eth_sendTransaction') return '0x' + '11'.repeat(32);
      },
    }, {
      now: () => now,
      sleep: ms => new Promise(resolve => {
        window.waiting = ms;
        window.release = () => { now += ms; window.waiting = 0; resolve(); };
      }),
    });
    export function configureV2Wallet({ sendTx, signErc2612, signTypedData }) { Object.assign(window, { sendTx, signErc2612, signTypedData }); }
    window.reads = [];
    window.deposits = [];
    const w = {
      view: () => new Promise((resolve, reject) => reads.push((n, rows = [], notes = {}) =>
        n == null ? reject(Error('offline')) : resolve({ ...notes, rows, balances: { 1: String(BigInt(n) * 100000000n) } }))),
      boxAt: async i => '0x' + i.toString(16).padStart(40, '0'),
      hasUncertainDeposit: () => window.checkUncertain?.() ?? (sessionStorage.reopen === 'wait'
        ? new Promise(resolve => { window.resolveNotice = resolve; }) : sessionStorage.reopen === 'yes'),
      completeBox: async (_, asset, amount, options) => {
        if (window.pauseBox) await new Promise(resolve => { window.resumeBox = resolve; });
        if (window.uncertainBox && options.confirm && !await options.confirm({
          kind: 'complete-box', asset: 'ETH', amount, fee: '100', uncertain: { amount: '10000000' },
        })) throw Error('Cancelled. Nothing was sent.');
        window.proofs++;
        throw Object.assign(Error('Try again'), { dropped: true, cause: { reloadWallet: true } });
      },
      address: async () => 'test',
      shortAddress: async () => 'test',
      newBox: async id => {
        const address = '0x' + 'ab'.repeat(20);
        localStorage.setItem('tacit-v2-box:test:' + id, JSON.stringify({ address, index: 1 }));
        return address;
      },
      deposit: (asset, amount, { onStage, confirm, kind, payToken, payExact }) => new Promise((resolve, reject) => {
        onStage('wallet');
        deposits.push({ asset, amount, kind, payToken, payExact, onStage, confirm, accept: () => onStage('accepted', { txHash: '0x' + '11'.repeat(32) }),
          finish: status => resolve({ receipt: { status }, txHash: '0x' + '11'.repeat(32) }), reject });
      }),
    };
    window.mockWallet = w;
    window.__tacitV2Wallet = { forRoot: () => w };`,
};
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: 'block' });
    // Allow for slow hosted runners without retrying failed assertions.
    page.setDefaultTimeout(20_000);
    const errors = [];
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
    let realBoxes = false;
    await page.context().routeWebSocket('**/*', socket => socket.close());
    await page.route('**/*', route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== 'https://test.invalid') return route.abort();
      const realBoxModule = realBoxes && ['/starfish/wallet/tornado.js', '/starfish/wallet/box-complete.js'].includes(pathname);
      if (!realBoxModule && !route.request().url().endsWith('?real') && Object.hasOwn(mocks, pathname)) return route.fulfill({ contentType: 'text/javascript', body: mocks[pathname] });
      const path = fileURLToPath(new URL('../dapp' + pathname, import.meta.url));
      return existsSync(path) && !pathname.endsWith('/') ? route.fulfill({ path }) : route.abort();
    });
    await page.clock.install();
    await page.goto('https://test.invalid/starfish/index.html');
    await page.waitForFunction(() => window.reads?.length === 1);
    const finish = (i, value) => page.evaluate(([i, value]) => reads[i](value), [i, value]);
    const tick = ms => page.clock.fastForward(ms);
    const balance = () => page.locator('#sfc-bal b').first().textContent();
    const state = () => page.locator('#sfc-read-state').textContent();
    const age = () => page.locator('#sfc-age').textContent();
    const retry = page.locator('#sfc-retry');
    await tick(3100);
    assert.match(await state(), /Updating/);
    await finish(0, null);
    assert.match(await state(), /load balances/);
    assert.equal(await age(), '');
    assert.equal(await balance(), '');
    await retry.click();
    assert.equal(await retry.isVisible(), false);
    await finish(1, 4);
    assert.equal(await balance(), '4');
    assert.equal(await state(), '');
    await tick(61000);
    await tick(3100);
    assert.match(await state(), /Updating/);
    assert.equal(await balance(), '4');
    await finish(2, null);
    assert.match(await state(), /refresh balances/);
    assert.match(await age(), /1 min ago/);
    assert.equal(await balance(), '4');
    assert.equal(await page.locator('#sfc-read').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await retry.click();
    await finish(3, 5);
    assert.equal(await balance(), '5');
    assert.match(await age(), /less than a minute/);
    assert.equal(await state(), '');
    await tick(61000);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('tacit:evm-accounts', { detail: { accounts: [] } })));
    assert.equal(await page.locator('#sfc-read').isVisible(), false);
    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 6);
    assert.equal(await age(), '');
    await finish(5, 7);
    await finish(4, null);
    assert.equal(await balance(), '7');
    assert.equal(await state(), '');
    assert.equal(await retry.isVisible(), false);
    await tick(61000);
    await finish(6, null);
    await tick(61000);
    assert.match(await age(), /2 min ago/);
    await finish(7, 8);
    assert.equal(await balance(), '8');
    assert.equal(await state(), '');
    // The same wallet object backs both sessions. A late success must not
    // replace the new view, even on a later repaint that reads cached state.
    await tick(61000);
    const disconnect = () => page.evaluate(() => window.dispatchEvent(
      new CustomEvent('tacit:evm-accounts', { detail: { accounts: [] } })));
    await disconnect();
    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 10);
    await finish(9, 9);
    await page.evaluate(() => reads[8](42, [
      { id: 'old', kind: 'deposit', asset: 1, units: '500', state: 'failed', txHash: '0x' + '11'.repeat(32) },
    ]));
    const amount = page.locator('#sfc-amt');
    await amount.fill('0.1');
    assert.equal(await balance(), '9');
    assert.equal(await page.locator('#sfc-acts li').count(), 0);

    const notice = () => page.locator('#sfc-say').textContent();
    const submit = async () => {
      await page.click('#sfc-go');
      await tick(50);
      assert.match(await notice(), /Confirm the deposit/);
    };
    await submit();
    await page.click('#sfc-who');
    await page.click('.tacit-ask .ask-yes');
    assert.equal(await notice(), '');
    await page.evaluate(() => deposits[0].accept());
    assert.equal(await notice(), '');
    assert.equal(await amount.inputValue(), '0.1');
    assert.equal(await page.locator('#sfc-go').isEnabled(), true);

    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 11);
    await finish(10, 10);
    await submit();
    // The old receipt cannot overwrite the new prompt or unlock its controls.
    await page.evaluate(() => deposits[0].finish('refused'));
    assert.match(await notice(), /Confirm the deposit/);
    assert.equal(await page.locator('#sfc-go').isDisabled(), true);
    await disconnect();
    await page.evaluate(() => deposits[1].reject(Error('old session')));
    assert.equal(await notice(), '');
    assert.equal(await page.locator('#sfc-go').isEnabled(), true);

    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 12);
    await finish(11, 11);
    await submit();
    await page.evaluate(() => deposits[2].accept());
    assert.match(await notice(), /Deposit sent/);
    assert.equal(await amount.inputValue(), '');
    await disconnect();
    await page.evaluate(() => deposits[2].finish('refused'));
    assert.equal(await notice(), '');

    // Disconnect before the short pre-submit delay expires.
    await page.click('#sfc-go');
    await page.waitForFunction(() => reads.length === 14);
    await finish(13, 12);
    await amount.fill('0.2');
    await page.evaluate(() => {
      document.querySelector('#sfc-form').requestSubmit();
      window.dispatchEvent(new CustomEvent('tacit:evm-accounts', { detail: { accounts: [] } }));
    });
    await tick(50);
    assert.equal(await page.evaluate(() => deposits.length), 3);
    assert.equal(await notice(), '');
    assert.equal(await page.locator('#sfc-go').isEnabled(), true);
    // An old fee check must decline without asking the next user.
    await page.evaluate(() => {
      window.questions = [];
      window.confirm = text => { questions.push(text); return true; };
      window.spend = { kind: 'deposit', note: 'test', amount: '10000000', asset: 'ETH', fee: '1' };
    });
    assert.equal(await page.evaluate(() => deposits[2].confirm(spend)), false);

    // A quote can finish after disconnect, before the pre-submit delay starts.
    await page.click('#sfc-go');
    await page.waitForFunction(() => window.rateSeen);
    await page.click('#sfc-coins [data-asset="wsteth"]');
    await page.click('#sfc-coin');
    await page.click('#sfc-menu [data-pay="eth"]');
    assert.equal(await page.locator('[data-smode="in"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#sfc-unit').textContent(), 'ETH');
    await amount.fill('0.2');
    await page.evaluate(() => { window.deferRate = true; });
    await page.click('#sfc-go');
    await page.waitForFunction(() => window.finishRate);
    await disconnect();
    await page.evaluate(() => {
      window.quoteNotices = [];
      const line = document.querySelector('#sfc-say');
      new MutationObserver(() => quoteNotices.push(line.textContent)).observe(line, { childList: true });
      finishRate();
    });
    await page.waitForFunction(() => !document.querySelector('#sfc-go').disabled);
    assert.equal(await notice(), '');
    assert.deepEqual(await page.evaluate(() => quoteNotices), []);
    assert.equal(await page.evaluate(() => deposits.length), 3);

    await page.click('#sfc-coins [data-asset="eth"]');
    // Receive uses a separate completion path with relay and wallet callbacks.
    await page.click('#sfc-go');
    await page.click('[data-tab="receive"]');
    await page.click('#sfc-go');
    await page.waitForFunction(() => document.querySelector('#sfc-go').textContent === 'Complete');
    await page.click('#sfc-go');
    await tick(50);
    await page.waitForFunction(() => !!window.completion);
    await page.evaluate(() => completion.onStage('warning', { message: 'current warning' }));
    assert.equal(await notice(), 'current warning');
    assert.equal(await page.evaluate(() => completion.confirm('current gas?')), true);
    assert.deepEqual(await page.evaluate(() => questions.splice(0)), ['current gas?']);
    await disconnect();
    await page.evaluate(() => completion.onStage('warning', { message: 'old warning' }));
    assert.equal(await notice(), '');
    await page.evaluate(() => completion.say('old relay update'));
    assert.equal(await notice(), '');
    assert.equal(await page.evaluate(() => completion.confirm('pay gas?')), false);
    assert.equal(await page.evaluate(() => completion.spend(spend)), false);
    assert.deepEqual(await page.evaluate(() => questions), []);
    await page.evaluate(() => completion.onStage('accepted'));
    assert.equal(await notice(), '');
    assert.equal(await page.locator('#sfc-go').isEnabled(), true);
    await page.evaluate(() => completion.finish('refused'));
    assert.equal(await notice(), '');
    // Exercise the card's actual transaction adapter across provider prompts.
    const chain = 'eth_chainId', change = 'wallet_switchEthereumChain', send = 'eth_sendTransaction';
    const start = (pause, network = '0x2') => page.evaluate(([pause, network]) => {
      Object.assign(injected, { pause, chain: network, calls: [], resume: null });
      window.phases = [];
      window.result = sendTx({ onWalletPhase: phase => phases.push(phase), to: '0x' + '11'.repeat(20), data: '0xab', value: 5n })
        .then(() => 'sent', e => e.message);
    }, [pause, network]);
    const methods = () => page.evaluate(() => injected.calls.map(c => c.method));
    const resume = () => page.evaluate(() => { injected.resume(); return window.result; });
    await page.click('#sfc-go');
    await start(change);
    await page.waitForFunction(() => !!injected.resume);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('tacit:evm-accounts',
      { detail: { accounts: ['0x' + 'ef'.repeat(20)] } })));
    const changed = await resume();
    assert.deepEqual(await methods(), [chain, change]);
    assert.match(changed, /wallet changed/i);

    await page.click('#sfc-go');
    await start(chain);
    await page.waitForFunction(() => !!injected.resume);
    await disconnect();
    await page.click('#sfc-go'); // same account and provider, new session
    assert.match(await resume(), /wallet changed/i);
    assert.deepEqual(await methods(), [chain]);

    for (const network of ['0x1', '0x2']) {
      await start(null, network);
      assert.equal(await page.evaluate(() => window.result), 'sent');
      assert.deepEqual(await methods(), network === '0x1' ? [chain, send] : [chain, change, send]);
      assert.deepEqual(await page.evaluate(() => injected.calls.at(-1).params[0]),
        { from: '0x' + 'cd'.repeat(20), to: '0x' + '11'.repeat(20), data: '0xab', value: '0x5' });
    }
    // Name publication uses the same provider but has its own UI and notices.
    await page.click('[data-tab="receive"]');
    await page.fill('#sfc-name', 'test.wei');
    await page.evaluate(() => {
      window.__tacitV2 = { routeFetch: async () => Response.json({}) };
      Object.assign(injected, { calls: [], pause: 'wallet_switchEthereumChain', resume: null });
    });
    await page.click('#sfc-name-go');
    await page.waitForFunction(() => !!injected.resume);
    await disconnect();
    await page.evaluate(() => injected.resume());
    await page.waitForFunction(() => !document.querySelector('#sfc-go').disabled);
    assert.deepEqual(await methods(), [chain, change]);
    assert.equal(await notice(), '');
    await page.click('#sfc-go');
    await page.evaluate(() => { injected.pause = null; });
    await page.click('#sfc-name-go');
    await page.waitForFunction(() => document.querySelector('#sfc-say').textContent.startsWith('Sent.'));
    assert.deepEqual(await methods(), [chain, change, chain, change, send]);
    // Use the real wrapper. A switch queues the send, a quick refusal queues a retry.
    for (const retry of [false, true]) {
      await page.evaluate(retry => Object.assign(injected, { slowSwitch: !retry, refuse: retry }), retry);
      await start(null, retry ? '0x1' : '0x2');
      await page.waitForFunction(() => window.waiting);
      assert.equal(await page.evaluate(() => waiting), retry ? 1200 : 600);
      await disconnect();
      await page.evaluate(() => release());
      assert.match(await page.evaluate(() => window.result), /wallet changed/i);
      assert.deepEqual(await methods(), retry ? [chain, send] : [chain, change]);
      const phases = await page.evaluate(() => window.phases);
      assert.deepEqual(phases, retry ? ['prepare', 'submit'] : ['prepare']);
      await page.click('#sfc-go');
    }

    await page.evaluate(() => {
      Object.assign(injected, { calls: [], pause: 'eth_chainId', resume: null });
      window.result = signErc2612({ owner: '0x' + 'cd'.repeat(20) }).catch(e => e.message);
    });
    await page.waitForFunction(() => !!injected.resume);
    await disconnect();
    assert.match(await resume(), /wallet changed/i);
    assert.deepEqual(await methods(), [chain]);
    // Permit2 must recheck the session after a queued signature wakes up.
    await page.click('#sfc-go');
    await page.evaluate(async () => {
      Object.assign(injected, { calls: [], pause: null, slowSwitch: true, refuse: false });
      await injected.request({ method: 'wallet_switchEthereumChain' });
      window.result = signTypedData({}).catch(e => e.message);
    });
    await page.waitForFunction(() => window.waiting === 600);
    await disconnect();
    await page.evaluate(() => release());
    assert.match(await page.evaluate(() => window.result), /wallet changed/i);
    assert.deepEqual(await methods(), [change, chain]);

    await page.evaluate(() => localStorage.setItem('tacit-starfish-move', '1'));
    await page.goto('https://test.invalid/starfish/index.html?move=tac');
    await page.waitForFunction(() => window.move?.address() && window.injected);
    await page.evaluate(() => {
      Object.assign(injected, { chain: '0x2', pause: 'wallet_switchEthereumChain' });
      window.result = move.sendTx({ to: '0x' + '11'.repeat(20), data: '0xab' }).catch(e => e.message);
    });
    await page.waitForFunction(() => !!injected.resume);
    await disconnect();
    assert.match(await resume(), /wallet changed/i);
    assert.deepEqual(await methods(), [chain, change]);

    await page.goto('https://test.invalid/starfish/index.html');
    await page.waitForFunction(() => window.reads?.length === 1);
    await finish(0, 4);
    await amount.fill('0.1');
    await page.click('#sfc-go');
    await tick(50);
    await page.waitForFunction(() => deposits.length === 1);
    await page.evaluate(async () => {
      injected.request = async () => { injected.calls.push({ method: 'replacement' }); };
      const cause = await sendTx({}).catch(e => e);
      deposits[0].reject(Object.assign(Error('Try again'), { dropped: true, cause }));
    });
    assert.match(await notice(), /Reload this page/);
    await page.click('#sfc-go');
    assert.match(await notice(), /Reload this page/);
    assert.equal(await page.evaluate(() => deposits.length), 1);
    assert.deepEqual(await methods(), []);

    // Approval can fail before there is a pending row. A lost reply must
    // retain its own recovery notice even if the provider also changed.
    for (const uncertain of [false, true]) {
      await page.reload();
      await page.waitForFunction(() => window.reads?.length === 1);
      await finish(0, 4);
      await amount.fill('0.1');
      await page.click('#sfc-go');
      await tick(50);
      await page.waitForFunction(() => deposits.length === 1);
      await page.evaluate(uncertain => {
        const cause = { reloadWallet: true };
        deposits[0].reject(Object.assign(Error(uncertain ? 'Check activity' : 'Reconnect'), { cause, uncertain }));
      }, uncertain);
      assert.match(await notice(), uncertain ? /Check activity/ : /Reload this page/);
    }

    // A two-note refusal keeps the payment limit. Only a separate click can request a merge.
    const openSplit = async () => {
      await page.reload();
      await page.waitForFunction(() => window.reads?.length === 1);
      await page.evaluate(() => {
        reads[0](4, [], { noteCounts: { 1: 4 }, noteSplit: { 1: ['100000000', '100000000', '100000000', '100000000'] } });
        window.merges = 0;
        window.prompts = [];
        window.confirm = text => { prompts.push(text); return false; };
        mockWallet.send = async () => {
          const limitNote = 'Maximum amount for one spend after the node fee: 1.99 ETH.';
          throw Object.assign(Error('Not enough in two notes to cover this amount and the fee. ' + limitNote), { said: true, limitNote });
        };
        mockWallet.combine = async (id, { confirm, onStage }) => {
          merges++;
          if (window.holdMerge) await new Promise(resolve => { window.continueMerge = resolve; });
          onStage('restarting', { before: true });
          if (await confirm({ kind: 'combine', asset: 'ETH', amount: '199000000', fee: '1000000', notes: 4, after: 3 })) throw Error('unexpected consent');
          throw Error('Cancelled. Nothing was sent.');
        };
      });
      await page.click('[data-tab="withdraw"]');
    };
    await openSplit();
    assert.match(await page.locator('#sfc-combine').textContent(), /4 ETH notes/);
    await page.fill('#sfc-to', '0x' + '22'.repeat(20));
    await amount.fill('3');
    await page.click('#sfc-go');
    await tick(50);
    assert.match(await notice(), /1\.99 ETH.*You hold 4 notes.*Combine your notes first/);
    assert.equal(await page.evaluate(() => merges), 0);
    await page.click('#sfc-say [data-combine]');
    await tick(50);
    assert.match(await notice(), /Cancelled/);
    assert.match(await page.evaluate(() => prompts[0]), /Combine your two largest ETH notes.*Fee: 0\.01 ETH.*Notes: 4 → 3/s);
    assert.deepEqual(await methods(), []);
    // Disconnect while waiting for earlier spends, or once already inside the adapter.
    for (const where of ['pending', 'confirm']) {
      await openSplit();
      await page.evaluate(where => {
        if (where === 'pending') mockWallet.pending = () => new Promise(resolve => { window.continueMerge = resolve; });
        else window.holdMerge = true;
      }, where);
      await page.click('#sfc-combine [data-combine]');
      await tick(50);
      await page.waitForFunction(() => !!window.continueMerge);
      await disconnect();
      await page.evaluate(() => continueMerge());
      await page.waitForFunction(() => !document.querySelector('#sfc-go').disabled);
      assert.deepEqual(await page.evaluate(() => [merges, prompts.length]), [where === 'pending' ? 0 : 1, 0]);
      assert.equal(await notice(), '');
      assert.deepEqual(await methods(), []);
    }

    // Skipping leaders never skips either decision. Disconnecting between
    // the proof and the escrow quote invalidates the second prompt.
    for (const phase of ['cancel', 'disconnect']) {
      await page.reload();
      await page.waitForFunction(() => window.reads?.length === 1);
      await finish(0, 4);
      assert.equal(await page.isVisible('#sfc-direct'), false);
      await page.evaluate(() => {
        window.prompts = []; window.posts = 0;
        window.confirm = text => { prompts.push(text); return prompts.length === 1; };
        mockWallet.frozen = async () => false;
        mockWallet.send = async (id, units, recipient, opts) => {
          if (!opts.direct || !await opts.confirm({ kind: 'send', asset: 'ETH', amount: String(units), fee: '100', recipient, exit: true, exitProceeds: '99900000' })) throw Error('Expected a direct withdrawal');
          return { direct: true, payload: 'test proof' };
        };
        mockWallet.force = async (payload, opts) => {
          if (!opts.direct || payload !== 'test proof') throw Error('Wrong route or proof');
          await new Promise(resolve => { window.finishQuote = resolve; });
          if (!await opts.confirmPost({ fee: 1300000000000000n, bytes: 70000 })) throw Error('Cancelled. Nothing was posted.');
          posts++;
        };
      });
      await page.click('[data-tab="withdraw"]');
      await page.fill('#sfc-to', '0x' + '22'.repeat(20));
      await amount.fill('1');
      await page.click('#sfc-direct');
      await tick(50);
      await page.waitForFunction(() => !!window.finishQuote, undefined, { timeout: 3500 });
      if (phase === 'disconnect') await disconnect();
      await page.evaluate(() => finishQuote());
      await page.waitForFunction(() => !document.querySelector('#sfc-go').disabled);
      assert.equal(await page.evaluate(() => posts), 0);
      const prompts = await page.evaluate(() => window.prompts);
      assert.equal(prompts.length, phase === 'cancel' ? 2 : 1);
      assert.match(prompts[0], /Withdraw.*1 ETH/s);
      if (phase === 'cancel') {
        assert.match(prompts[1], /skipping leaders.*0\.0013 ETH.*public and linked/s);
        assert.match(await notice(), /Cancelled/);
      } else assert.equal(await notice(), '');
      assert.deepEqual(await methods(), []);
    }

    // Automatic resume checks the wallet too, without overwriting another notice.
    await page.evaluate(() => { sessionStorage.reopen = 'yes'; });
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#sfc-say')?.textContent.includes('may have been sent'));
    assert.equal(await page.locator('#sfc-say a').getAttribute('href'), '/starfish/wallet/');
    await page.evaluate(() => { sessionStorage.reopen = 'wait'; });
    await page.reload();
    await page.waitForFunction(() => !!window.resolveNotice);
    await page.evaluate(() => {
      sessionStorage.removeItem('reopen');
      document.querySelector('#sfc-say').textContent = 'Newer status';
      resolveNotice(true);
    });
    assert.equal(await notice(), 'Newer status');

    // The old rejection stays silent. Only the reopened wallet can supply a warning.
    await page.reload();
    await page.waitForFunction(() => window.reads?.length === 1);
    await finish(0, 4);
    await amount.fill('0.1');
    await page.click('#sfc-go');
    await tick(50);
    await page.waitForFunction(() => deposits.length === 1);
    await disconnect();
    await page.evaluate(() => {
      deposits[0].reject(Object.assign(Error('old notice'), { uncertain: true }));
      window.checkUncertain = () => new Promise(resolve => { window.answer = resolve; });
    });
    assert.equal(await notice(), '');
    await page.click('#sfc-go');
    await page.waitForFunction(() => window.answer);
    await disconnect();
    await page.evaluate(() => { window.checkUncertain = () => false; });
    await page.click('#sfc-go');
    await page.evaluate(() => answer(true));
    assert.equal(await notice(), '');
    await disconnect();
    await page.evaluate(() => { window.checkUncertain = () => true; });
    await page.click('#sfc-go');
    assert.match(await notice(), /may have been sent.*Check your wallet activity/);
    assert.equal(await page.locator('#sfc-say a').getAttribute('href'), '/starfish/wallet/');
    assert.equal(await page.evaluate(() => deposits.length), 1);

    // A mode change during the pre-submit delay must not reinterpret the amount.
    for (const token of ['usdc', 'usdt', 'usds', 'usde', 'bold']) {
      await page.goto('https://test.invalid/starfish/index.html');
      await page.waitForFunction(() => window.reads?.length === 1);
      await finish(0, 4);
      if (token === 'usde' || token === 'bold') {
        await page.evaluate(() => { window.__tacitV2.contracts = { stableZap2: '0x' + '66'.repeat(20) }; });
      }
      await page.evaluate(key => document.querySelector(`[data-asset="${key}"]`).click(), token);
      const units = ['usds', 'usde', 'bold'].includes(token) ? 1250000000000000000n : 1250000n;
      for (const [i, mode] of ['in', 'out'].entries()) {
        const other = mode === 'in' ? 'out' : 'in';
        await page.click(`[data-smode="${mode}"]`);
        await amount.fill('1.25');
        const preserved = await page.evaluate(next => {
          document.querySelector('#sfc-go').click();
          document.querySelector(`[data-smode="${next}"]`).click();
          const input = document.querySelector('#sfc-amt');
          const preserved = input.value;
          // Simulate a later edit before the wallet call. Only the submitted amount should be used.
          input.value = '2';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return preserved;
        }, other);
        assert.equal(preserved, '1.25');
        assert.equal(await page.locator('[data-smode]:disabled').count(), 2);
        await tick(50);
        await page.waitForFunction(n => deposits.length === n, i + 1);
        const sent = await page.evaluate(([index, next, pay]) => {
          const { asset, amount, kind, payToken, payExact, onStage } = deposits[index];
          document.querySelector(`[data-smode="${next}"]`).click();
          // A native click stops at the disabled button. Exercise the delegated lock guard too.
          document.querySelector(`[data-smode="${next}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true }));
          onStage('sign', { amount: pay });
          return { asset, amount, kind, payToken, payExact };
        }, [i, other, units]);
        assert.deepEqual(sent, { asset: 3, amount: 125000000n, kind: 'stable-swap',
          payToken: token, payExact: mode === 'in' ? units : undefined });
        assert.equal(await notice(), `Sign for ${mode === 'in' ? 'exactly' : 'up to'} 1.25 ${token === 'usde' ? 'USDe' : token.toUpperCase()} in your wallet.`);
        assert.equal(await amount.inputValue(), '2');
        assert.equal(await page.locator('[data-smode]:disabled').count(), 2);
        await page.evaluate(index => index ? deposits[index].accept() : deposits[index].finish('refused'), i);
        assert.equal(await page.locator('[data-smode]:enabled').count(), 2);
      }
    }

    // Stable withdrawals keep the original output and recipient while the pending scan runs.
    await page.goto('https://test.invalid/starfish/index.html');
    await page.waitForFunction(() => window.reads?.length === 1);
    await finish(0, 4);
    const recipient = '0x' + '12'.repeat(20);
    await page.evaluate(to => {
      mockWallet.pending = () => new Promise(resolve => { window.finishPending = resolve; });
      mockWallet.exitToStable = async (units, key, dest, opts) => {
        window.exit = { units, key, dest };
        opts.onStage('accepted');
      };
      document.querySelector('[data-tab="withdraw"]').click();
      document.querySelector('[data-asset="dai"]').click();
      document.querySelector('[data-out="bold"]').click();
      document.querySelector('#sfc-to').value = to;
    }, recipient);
    await amount.fill('1.25');
    await page.click('#sfc-go');
    await tick(50);
    await page.waitForFunction(() => window.finishPending);
    await page.evaluate(() => {
      document.querySelector('[data-out="usde"]').click();
      document.querySelector('#sfc-to').value = '0x' + '22'.repeat(20);
      finishPending();
    });
    assert.deepEqual(await page.evaluate(() => window.exit), { units: 125000000n, key: 'bold', dest: recipient });
    assert.match(await notice(), /Finish swap/);

    // A previous wallet's pending swap read must not be shown on reconnect.
    await page.evaluate(() => {
      mockWallet.intents = async () => [{ escrow: 'old', note: 'old swap', intent: { amount: '10000000000' } }];
      mockWallet.intentStatus = () => new Promise(resolve => { window.finishStatus = resolve; });
      document.querySelector('[data-tab="deposit"]').click();
    });
    await page.waitForFunction(() => window.finishStatus);
    await disconnect();
    await page.evaluate(() => {
      mockWallet.intents = async () => [{ escrow: 'new', note: 'new swap', intent: { amount: '10000000000' } }];
      mockWallet.intentStatus = async () => ({ state: 'ready' });
    });
    await page.click('#sfc-go');
    const swaps = page.locator('#sfc-swaps');
    await swaps.locator('[data-swap]').waitFor();
    await page.evaluate(() => finishStatus({ state: 'ready' }));
    assert.match(await swaps.locator('[data-swap]').locator('..').textContent(), /^new swap/);
    assert.doesNotMatch(await swaps.textContent(), /old swap/);

    // Recover immediately despite the recent status read. A second lookup
    // that completes after disconnect must not report into the next session.
    await page.evaluate(() => {
      mockWallet.recoverIntents = async () => {
        mockWallet.intents = async () => [{ escrow: 'restored', note: 'restored swap', intent: { amount: '10000000000' } }];
        return ['restored'];
      };
    });
    await swaps.locator('[data-swap-tool="recover"]').click();
    await swaps.locator('[data-swap="restored"]').waitFor();
    assert.match(await notice(), /Found 1 swap/);
    await page.evaluate(() => { mockWallet.recoverIntents = () => new Promise(resolve => { window.finishRecovery = resolve; }); });
    await swaps.locator('[data-swap-tool="recover"]').click();
    await page.waitForFunction(() => window.finishRecovery);

    // Disconnect while the action is still looking up its intent. The old row
    // must disappear, and the completed lookup cannot prompt the next wallet.
    await page.evaluate(() => {
      window.executions = 0;
      mockWallet.settleIntent = async (row, act, review, current) => {
        if (row.escrow !== 'restored' || act !== 'run' || review || !current()) throw Error('Unexpected swap');
        await new Promise(resolve => { window.finishLookup = resolve; });
        if (current()) executions++;
      };
    });
    await swaps.locator('[data-swap]').click();
    await page.waitForFunction(() => window.finishLookup);
    await disconnect();
    assert.equal(await swaps.textContent(), '');
    await page.evaluate(() => {
      mockWallet.intents = async () => [];
      finishLookup();
    });
    await page.click('#sfc-go');
    await page.waitForFunction(() => document.querySelector('#sfc-who').textContent.includes('cd'));
    await page.evaluate(() => finishRecovery(['restored']));
    assert.doesNotMatch(await notice(), /Found 1 swap/);
    assert.equal(await page.evaluate(() => executions), 0);
    assert.equal(await swaps.locator('[data-swap]').count(), 0);
    assert.doesNotMatch(await swaps.textContent(), /new swap|old swap|restored swap/);

    // Publication is optional. Opting out saves the original wallet's backup
    // before the spend can lose its reply, even if the user then disconnects.
    await page.goto('https://test.invalid/starfish/index.html');
    await page.waitForFunction(() => window.reads?.length === 1);
    await finish(0, 4);
    await page.evaluate(to => {
      window.questions = [];
      window.confirm = text => { questions.push(text); return false; };
      window.saves = [];
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download) saves.push(this.download);
        return click.call(this);
      };
      mockWallet.pending = async () => [];
      mockWallet.exitToStable = async (_, key, dest, opts) => {
        window.swapOptions = opts;
        if (!opts.current() || await opts.publishIntent({ to: dest })) throw Error('Expected private backup');
        opts.backupIntent('{"kind":"original-wallet"}');
        window.savedBeforeSpend = saves.length;
        opts.onStage('accepted');
        return new Promise((_, reject) => { window.loseReply = () => reject(Error('Lost reply')); });
      };
      document.querySelector('[data-tab="withdraw"]').click();
      document.querySelector('[data-asset="dai"]').click();
      document.querySelector('[data-out="bold"]').click();
      document.querySelector('#sfc-to').value = to;
    }, recipient);
    await amount.fill('1.25');
    const downloading = page.waitForEvent('download');
    await page.click('#sfc-go');
    await tick(50);
    const backup = await downloading;
    assert.equal(readFileSync(await backup.path(), 'utf8'), '{"kind":"original-wallet"}');
    assert.equal(await page.evaluate(() => savedBeforeSpend), 1);
    assert.match(await page.evaluate(() => questions[0]), /Publish this swap/);
    await disconnect();
    await page.evaluate(() => loseReply());
    await page.click('#sfc-go');
    await page.waitForFunction(() => document.querySelector('#sfc-who').textContent.includes('cd'));
    assert.deepEqual(await page.evaluate(async to => {
      try { await swapOptions.publishIntent({ to }); } catch { /* stale session can abort */ }
      return [swapOptions.current(), questions.length, saves.length];
    }, recipient), [false, 1, 1]);

    // Pause a manual backup and a restore while reading the chosen file.
    // Neither the download nor the import may cross a session boundary.
    await page.evaluate(() => {
      document.querySelector('[data-tab="withdraw"]').click();
      mockWallet.exportIntents = () => new Promise(resolve => { window.finishExport = resolve; });
      File.prototype.text = () => new Promise(resolve => { window.finishFile = resolve; });
      window.imports = 0;
      mockWallet.importIntents = async () => ++imports;
    });
    await swaps.locator('[data-swap-tool="backup"]').click();
    await page.waitForFunction(() => window.finishExport);
    const choosing = page.waitForEvent('filechooser');
    await swaps.locator('[data-swap-tool="restore"]').click();
    await (await choosing).setFiles({ name: 'swaps.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
    await page.waitForFunction(() => window.finishFile);
    await disconnect();
    await page.evaluate(() => { finishExport('old wallet'); finishFile('{}'); });
    assert.deepEqual(await page.evaluate(() => [saves.length, imports]), [1, 0]);

    // Exercise the real Tornado panel and shared completion helper with a
    // simulated funded box and an unavailable relay.
    realBoxes = true;
    await page.addInitScript(() => {
      window.proofs = 0;
      window.confirmations = [];
      window.confirm = text => { confirmations.push(text); return true; };
      window.__tacitV2 = { routeFetch: async () => Response.json({}), tornadoRpc: async (method, [arg]) => {
        if (method === 'eth_getCode') return '0x';
        if (method === 'eth_getBalance') return BigInt(arg) === 0x54430000n ? '0xde0b6b3a7640000' : '0x0';
        if (method === 'eth_call') return arg.data.startsWith('0x6cc6a48c') ? '0x10000000' : '0x0';
        throw Error(method);
      } };
    });
    const tornado = 'https://test.invalid/starfish/index.html?move=tornado';
    const self = page.getByRole('button', { name: 'complete it with your wallet' });
    const reloadNotice = () => page.waitForFunction(() => document.querySelector('#sfc-tornado .sfm-say')?.textContent.includes('Reload this page'));
    await page.goto(tornado);
    await self.click();
    await reloadNotice();
    assert.equal(await page.evaluate(() => proofs), 1);

    for (const button of [self, page.getByRole('button', { name: 'Move into Starfish', exact: true })]) {
      await page.reload();
      await page.evaluate(() => {
        window.uncertainBox = true;
        window.confirm = text => { confirmations.push(text); return !text.includes('may have been sent'); };
      });
      await button.click();
      await page.waitForFunction(() => document.querySelector('#sfc-tornado .sfm-say')?.textContent.includes('Nothing was sent'));
      const prompts = await page.evaluate(() => confirmations);
      assert.equal(prompts.length, 2);
      assert.match(prompts[0], /Continue with your wallet/);
      assert.match(prompts[1], /earlier 0.1 ETH deposit may have been sent.*separate deposit/);
      assert.equal(await page.evaluate(() => proofs), 0);
      await page.evaluate(() => { window.confirm = () => true; });
      await button.click();
      await reloadNotice();
      assert.equal(await page.evaluate(() => proofs), 1);
    }

    // The wallet was approved, but its session ended before the proof question.
    await page.reload();
    await page.evaluate(() => { window.pauseBox = window.uncertainBox = true; });
    await self.click();
    await page.waitForFunction(() => !!window.resumeBox);
    await disconnect();
    await page.evaluate(() => resumeBox());
    assert.equal(await page.evaluate(() => confirmations.length), 1);
    assert.equal(await page.evaluate(() => proofs), 0);

    // Keep the upstream take-back lock even when a balance refresh repaints the row.
    for (const outcome of ['mined', 'unknown']) {
      await page.reload();
      await page.waitForFunction(() => window.reads?.length === 1);
      await page.evaluate(() => {
        window.takes = 0;
        mockWallet.reclaim = (id, current) => new Promise(resolve => {
          if (id === 'abcd' && current()) takes++;
          window.finishTake = outcome => resolve({ outcome });
        });
        reads[0](4, [{ id: 'abcd', kind: 'deposit', asset: 1, units: '10', state: 'reclaimable', at: Date.now() }]);
      });
      const take = page.locator('#sfc-acts [data-reclaim="abcd"]');
      await take.click();
      assert.equal(await take.isDisabled(), true);
      await take.dispatchEvent('click');
      assert.equal(await page.evaluate(() => takes), 1);
      await page.evaluate(outcome => finishTake(outcome), outcome);
      assert.match(await notice(), outcome === 'mined' ? /Taken back/ : /once Ethereum confirms/);
      assert.equal(await take.isDisabled(), false);
    }

    await page.reload();
    await page.waitForFunction(() => window.reads?.length === 1);
    await page.evaluate(() => reads[0](4, ['paused', 'restarting'].map(state =>
      ({ id: state, state, kind: 'withdraw', asset: 1, units: '10', at: Date.now() }))));
    const paused = page.locator('#sfc-acts [data-state="paused"]');
    assert.match(await paused.textContent(), /Automatic retries paused/);
    assert.equal(await paused.locator('[data-dismiss]').count(), 0);
    const restarting = await page.locator('#sfc-acts [data-state="restarting"]').textContent();
    assert.match(restarting, /confirm this spend/);
    assert.doesNotMatch(restarting, /deposit/i);

    // A late resend or reclaim must not write to a different session.
    for (const [action, fail] of [['resend', false], ['reclaim', true], ['reclaim', false]]) {
      await page.reload();
      await page.waitForFunction(() => window.reads?.length === 1);
      await finish(0, 4);
      await page.evaluate(([action, fail]) => {
        mockWallet[action] = (id, current) => new Promise((resolve, reject) => {
          if (action === 'reclaim') window.currentTake = current;
          window.finishAction = () => fail ? reject(Error('old session')) : resolve({ outcome: 'mined' });
        });
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset[action] = 'abcd';
        document.querySelector('#sfc-acts').append(button);
        button.click();
      }, [action, fail]);
      await disconnect();
      if (action === 'reclaim') assert.equal(await page.evaluate(() => currentTake()), false);
      const before = await notice();
      await page.evaluate(() => finishAction());
      assert.equal(await notice(), before);
    }

    // A mined revert can be returned before the card ever hears 'accepted'.
    await page.goto('https://test.invalid/starfish/index.html');
    await page.waitForFunction(() => window.reads?.length === 1);
    await finish(0, 4);
    await amount.fill('0.1');
    await submit();
    await page.evaluate(() => deposits[0].finish('reverted'));
    assert.match(await notice(), /Ethereum transaction reverted/);
    assert.equal(await page.locator('#sfc-say a').getAttribute('href'), '/starfish/wallet/#deposit-recovery');

    // A cached module has the original exports, without checkedPrompt.
    await page.route('https://test.invalid/wallet-prompts.js', route => route.fulfill({
      contentType: 'text/javascript',
      body: "export { guardProvider, declinedWords, stillWaiting, promptOpen, QUIET_MS, RETRY_QUIET_MS, QUICK_MS, SLOW_MS } from '/wallet-prompts.js?second';",
    }));
    await page.goto(tornado);
    await self.click();
    await reloadNotice();
    assert.equal(await page.evaluate(() => confirmations.length), 0);
    assert.equal(await page.evaluate(() => proofs), 0);
    await page.reload();
    await page.getByRole('button', { name: 'Move into Starfish', exact: true }).click();
    await reloadNotice();
    assert.match(await page.evaluate(() => confirmations.at(-1)), /Continue with your wallet/);
    assert.equal(await page.evaluate(() => proofs), 0);
    assert.deepEqual(await methods(), []);
    await page.goto('https://test.invalid/starfish/index.html');
    await page.waitForFunction(() => window.reads?.length === 1);
    await finish(0, 4);
    assert.equal(await balance(), '4');
    await amount.fill('0.1');
    await page.click('#sfc-go');
    assert.match(await notice(), /Reload this page/);
    assert.equal(await page.evaluate(() => deposits.length), 0);
    await start(null, '0x1');
    assert.match(await page.evaluate(() => window.result), /Reload this page/);
    assert.deepEqual(await methods(), []);
    await page.click('[data-tab="receive"]');
    await page.click('#sfc-go');
    await page.waitForFunction(() => document.querySelector('#sfc-go').textContent === 'Complete');
    await page.click('#sfc-box-self');
    await tick(50);
    assert.match(await notice(), /Reload this page/);
    assert.equal(await page.evaluate(() => confirmations.length), 0);
    assert.equal(await page.evaluate(() => proofs), 0);
    assert.deepEqual(await methods(), []);
    await page.click('#sfc-go');
    await tick(50);
    await page.waitForFunction(() => !document.querySelector('#sfc-go').disabled);
    assert.match(await notice(), /Reload this page/);
    assert.match(await page.evaluate(() => confirmations.at(-1)), /Continue with your wallet/);
    assert.equal(await page.evaluate(() => proofs), 0);
    assert.deepEqual(await methods(), []);
    assert.deepEqual(errors, []);
    await page.close();
    console.log('Balance refresh passed at width', width);
  }
} finally { await browser.close(); }
