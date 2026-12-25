// Where the TAC of a move is paid from (dapp/starfish/wallet/move.js): the Tacit wallet as before, or the V1 DeFi pool. The real panel runs in jsdom with a
// wallet, a node and a relay that are doubles. Both sources end in a box of the same keys; only the first step, its link and its words differ.
//   node tests/starfish-move-source.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSendLink } from '../dapp/confidential-send-link.js';

const { JSDOM } = await import('./_jsdom.mjs');
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://tacit.finance/starfish/wallet/', pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, { document: window.document, localStorage: window.localStorage, confirm: () => true });
// the panel polls every few seconds for as long as it is on a page: here that must not hold the process open
const setIntervalOf = globalThis.setInterval;
globalThis.setInterval = (f, ms) => { const t = setIntervalOf(f, ms); t.unref?.(); return t; };

const E18 = 10n ** 18n;
const parseUnits = (text, dec) => { const [i, f = ''] = String(text).split('.'); if (!/^\d+$/.test(i) || (f && !/^\d+$/.test(f))) throw new Error('bad amount'); return BigInt(i + f.padEnd(dec, '0').slice(0, dec)); };
globalThis.__moveStubs = {
  keccak_256: () => new Uint8Array(32), bytesToHex: () => '', hexToBytes: () => new Uint8Array(),
  apiFetch: () => () => Promise.reject(new Error('unused')), walletRpcFetch: () => 'held', jsonRpc: () => async () => '0x',
  V2_CONTRACTS: { chain: '0x' + '1a'.repeat(20), boxes: '0x' + '4a'.repeat(20) }, feeShown: () => 0n, formatValue: String, parseUnits, readV2Fee: async () => null,
  rememberBox: () => {}, tacRoom: async () => ({ room: 10n ** 30n }),
  earnControl: () => document.createElement('div'),
};
const names = Object.keys(globalThis.__moveStubs).join(', ');
const src = readFileSync(new URL('../dapp/starfish/wallet/move.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '');
const M = await import('data:text/javascript;base64,' + Buffer.from(`const { ${names} } = globalThis.__moveStubs;\n` + src).toString('base64'));

globalThis.__tacitV2 = { movePollMs: 3_600_000, moveFetch: async () => ({ ok: true, json: async () => ({ ready: true, relay: '0x' + '66'.repeat(20), tip: String(E18) }) }) };
const word = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0');
const box = (i) => '0x' + (0x20 + (i % 0x40)).toString(16).repeat(20);
const wallet = { shortAddress: async () => 'acct1', boxAt: async (index) => box(index - M.MOVE_BASE) };
const env = { wallet: () => wallet, connect: () => {}, address: () => '0x' + '99'.repeat(20), read: async () => word(0), rpc: async (m) => (m === 'eth_getCode' ? '0x' : '0x'), getLogs: async () => [] };

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const until = async (cond, what, ms = 4000) => { const stop = Date.now() + ms; while (Date.now() < stop) { const v = cond(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } throw new Error(`never: ${what}`); };
const mount = async () => { const root = document.createElement('div'); document.body.append(root); M.mountMove(root, env); await until(() => root.querySelector('.sfm-amt') || root.querySelector('.sfm-tile a'), 'the panel to read the chain'); return root; };
const radios = (root) => [...root.querySelectorAll('.sfm-src button')];
const say = (root) => root.textContent.replace(/\s+/g, ' ');
const typeAmount = (root, v) => { const i = root.querySelector('input[name="amount"]'); i.value = v; i.dispatchEvent(new window.Event('input', { bubbles: true })); };
const go = async (root) => { root.querySelector('button.sfm-go').click(); return until(() => root.querySelector('.sfm-tile a.sfm-btn') && root.querySelector('.sfm-tile code')?.textContent.startsWith('0x'), 'the box and the link'); };
const REC = 'tacit-starfish-move-v1:acct1';

await check('the move offers two places the TAC can be paid from, the Tacit wallet first', async () => {
  localStorage.clear();
  const root = await mount();
  const [chain, pool] = radios(root);
  assert.equal(radios(root).length, 2);
  assert.equal(chain.textContent, 'Tacit wallet');
  assert.equal(pool.textContent, 'V1 DeFi pool');
  assert.equal(chain.getAttribute('aria-checked'), 'true');
  assert.equal(pool.getAttribute('aria-checked'), 'false');
  assert.match(say(root), /TAC to move from V1/);
  assert.doesNotMatch(say(root), /on top/);
  root.remove();
});

await check('choosing the pool says so in the field and under it (its own relay fee is on top), and is remembered for next time', async () => {
  localStorage.clear();
  const root = await mount();
  radios(root)[1].click();
  assert.equal(radios(root)[1].getAttribute('aria-checked'), 'true');
  assert.equal(radios(root)[0].getAttribute('aria-checked'), 'false');
  assert.match(say(root), /TAC to move from the V1 DeFi pool/);
  assert.match(say(root), /own relay fee on top, from your pool balance\. You see it before you pay/);
  assert.equal(localStorage.getItem('tacit-starfish-move-src'), 'pool');
  root.remove();
  const again = await mount();
  assert.equal(radios(again)[1].getAttribute('aria-checked'), 'true', 'the next visit starts where this one left off');
  radios(again)[0].click();
  assert.equal(localStorage.getItem('tacit-starfish-move-src'), 'chain');
  again.remove();
});

await check('a move from the pool opens the V1 DeFi pool\'s Send tab on the box and the amount, which the V1 side reads back', async () => {
  localStorage.clear();
  const root = await mount();
  radios(root)[1].click();
  typeAmount(root, '12.5');
  await go(root);
  const link = root.querySelector('.sfm-tile a.sfm-btn');
  const boxAddress = root.querySelector('.sfm-tile code').textContent;
  await until(() => link.getAttribute('href'), 'the link to be set');
  assert.equal(link.textContent, 'Pay from the V1 DeFi pool');
  assert.equal(link.getAttribute('target'), '_blank');
  assert.equal(link.getAttribute('rel'), 'noopener');
  assert.equal(link.getAttribute('href'), `/#tab=csend&to=${boxAddress}&asset=cTAC&amt=12.5`);
  // what the Send tab does with it: the same box, TAC, and the same amount
  assert.deepEqual(parseSendLink(new URL(link.getAttribute('href'), 'https://tacit.finance').hash), { to: boxAddress, asset: 'cTAC', amt: '12.5' });
  assert.match(say(root), /The V1 DeFi pool opens on its Send tab with the payment filled in/);
  assert.match(say(root), /not who paid/);
  assert.equal(root.querySelector('ol li span').textContent, 'Pay from the V1 DeFi pool');
  assert.equal(JSON.parse(localStorage.getItem(REC)).src, 'pool', 'the record keeps where it is paid from, so a reload shows the same link');
  assert.equal(JSON.parse(localStorage.getItem(REC)).units, '1250000000');
  root.remove();
});

await check('a reload in the middle of a pool move shows the pool link again, not the Tacit wallet\'s', async () => {
  const root = await mount();
  const link = root.querySelector('.sfm-tile a.sfm-btn');
  await until(() => link.getAttribute('href'), 'the link to be set');
  assert.match(link.getAttribute('href'), /^\/#tab=csend&to=0x[0-9a-f]{40}&asset=cTAC&amt=12\.5$/);
  assert.equal(link.textContent, 'Pay from the V1 DeFi pool');
  root.remove();
});

await check('a move from the Tacit wallet is as it was: the V1 wallet\'s link, and its words', async () => {
  localStorage.clear();
  const root = await mount();
  typeAmount(root, '3');
  await go(root);
  const link = root.querySelector('.sfm-tile a.sfm-btn');
  await until(() => link.getAttribute('href'), 'the link to be set');
  assert.equal(link.textContent, 'Send from my Tacit wallet');
  assert.match(link.getAttribute('href'), /^\/tac\/#to=0x[0-9a-f]{40}&amt=3$/);
  assert.match(say(root), /Your V1 wallet opens with the payment filled in/);
  assert.equal(JSON.parse(localStorage.getItem(REC)).src, 'chain');
  root.remove();
});

await check('a record from before the pool existed has no source and means the Tacit wallet', async () => {
  localStorage.clear();
  localStorage.setItem(REC, JSON.stringify({ n: 0, units: '300000000', tip: String(E18), fee: '0', auto: true, at: 1 }));
  assert.equal(M.srcOf(M.readRec('acct1')), 'chain');
  const root = await mount();
  const link = root.querySelector('.sfm-tile a.sfm-btn');
  await until(() => link.getAttribute('href'), 'the link to be set');
  assert.match(link.getAttribute('href'), /^\/tac\/#to=0x[0-9a-f]{40}&amt=3$/);
  assert.equal(link.textContent, 'Send from my Tacit wallet');
  assert.equal(radios(root).length, 0, 'no source to pick while a move is waiting');
  for (const junk of ['', 'tornado', 'POOL', null, 7, {}]) assert.equal(M.srcOf({ src: junk }), 'chain', String(junk));
  assert.equal(M.srcOf({ src: 'pool' }), 'pool');
  root.remove();
});
await check('box return and take-out reject a changed wallet in the sheet or before submission', async () => {
  const original = globalThis.confirm;
  try {
    for (const label of ['Send it there', 'Bring it back to my box']) {
      for (const stage of ['account', 'sign-in', 'network', 'control']) {
        localStorage.clear();
        const root = document.createElement('div');
        document.body.append(root);
        let from = env.address(), sends = 0, asks = 0;
        const send = guard => {
          if (stage === 'network') from = box(5);
          guard();
          sends++;
        };
        let active = { ...wallet, reclaimBox: async (_, id, to, opts) => send(opts.checkSession) };
        const m = M.mountMove(root, { ...env, wallet: () => active, address: () => from,
          sendTx: async tx => send(tx.onWalletPhase) });
        await until(() => !m.state.looking, 'initial scan');
        m.state.used = [{ n: 1, held: 4n * E18, address: box(1) }];
        m.state.deposits = [{ ready: true, units: 100n, data: '0x12' }];
        m.paint();
        root.querySelector('input[name="to1"]').value = box(4);
        globalThis.confirm = () => {
          asks++;
          if (stage === 'account') from = box(5);
          if (stage === 'sign-in') active = { ...active };
          return true;
        };
        [...root.querySelectorAll('button')].find(b => b.textContent === label).click();
        await until(() => !m.state.busy, label);
        assert.equal(asks, 1);
        assert.equal(sends, stage === 'control' ? 1 : 0, label + stage);
        if (!sends) assert.match(m.state.msg, /Wallet changed/);
        root.remove();
      }
    }
  } finally { globalThis.confirm = original; }
});
console.log(`${n} checks passed`);
process.exit(0);
