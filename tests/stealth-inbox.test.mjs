// Private receive (dapp/stealth-inbox.js), the recipient's view, in jsdom with the page's calls stood in: it shows the wallet's meta-address and the
// privacy note, registers it from the paying address, scans and lists what was paid, re-shields TAC with no ETH (the permit goes with the shield),
// sends ETH on only to an address typed, keeps what it found across a reopen, and never writes a private key to storage.
//   node tests/stealth-inbox.test.mjs
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import * as SW from '../dapp/stealth-withdraw.js';
import * as SR from '../dapp/stealth-receive.js';
import { openStealthInbox, makeInbox, PRIVACY_NOTE } from '../dapp/stealth-inbox.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log('ok', name); };
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const tick = () => new Promise((r) => setTimeout(r, 0));
const logOf = (to, a, md, block, tx) => {
  const tail = (h) => { const b = h.replace(/^0x/, ''); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
  const e = tail(a.ephemeralPublicKey);
  return { topics: [SW.T_ANNOUNCE, SW.SCHEME_TOPIC, '0x' + word(BigInt(to)), '0x' + word(1)], data: '0x' + word(64) + word(64 + e.length / 2) + e + tail(md), transactionHash: tx, blockNumber: '0x' + block.toString(16) };
};
const PRIV = new Uint8Array(32).fill(0x42), keys = SR.stealthKeys(PRIV), U = SW.TAC_UNIT, E18 = 10n ** 18n;
const tacPay = SW.stealthExit(keys.st), ethPay = SW.stealthExit(keys.st), noise = SW.stealthExit(SR.stealthKeys(new Uint8Array(32).fill(7)).st);
const LOGS = [
  logOf(tacPay.to, tacPay.announce, SW.erc20Metadata(tacPay.announce.viewTag, SW.TAC_TOKEN, 40n * E18), 120, '0x' + 'a1'.repeat(32)),
  logOf(ethPay.to, ethPay.announce, SW.ethMetadata(ethPay.announce.viewTag, E18 / 100n), 150, '0x' + 'a2'.repeat(32)),
  logOf(noise.to, noise.announce, SW.erc20Metadata(noise.announce.viewTag, SW.TAC_TOKEN, 9n * E18), 160, '0x' + 'a3'.repeat(32)),
  // a second leader announces the TAC exit again: still one row
  logOf(tacPay.to, tacPay.announce, SW.erc20Metadata(tacPay.announce.viewTag, SW.TAC_TOKEN, 40n * E18), 170, '0x' + 'a4'.repeat(32)),
];

function world() {
  const dom = new JSDOM('<!doctype html><body></body>');
  const doc = dom.window.document, mem = new Map(), calls = [];
  const bal = { [tacPay.to.toLowerCase()]: { tac: 40n * E18, eth: 0n }, [ethPay.to.toLowerCase()]: { tac: 0n, eth: E18 / 100n } };
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + (200).toString(16);
    if (m === 'eth_getLogs') { const lo = Number(BigInt(p[0].fromBlock)), hi = Number(BigInt(p[0].toBlock)); return LOGS.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= lo && b <= hi; }); }
    if (m === 'eth_getBalance') return '0x' + (bal[p[0].toLowerCase()]?.eth ?? 0n).toString(16);
    if (m === 'eth_getTransactionCount') return '0x0';
    if (m === 'eth_chainId') return '0x1';
    if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (m === 'eth_estimateGas') return '0x5208';
    if (m === 'eth_call') {
      const { to, data } = p[0];
      if (to === SW.REGISTRY) return '0x' + word(32) + word(0);
      if (data.startsWith('0x70a08231')) return '0x' + word(bal['0x' + data.slice(-40)]?.tac ?? 0n);
      if (data === '0x3644e515') return '0x' + 'd5'.repeat(32);
      if (data.startsWith('0x7ecebe00')) return '0x' + word(0);
      return '0x' + word(0);                    // TacitBlocks.owed: nothing waiting
    }
    throw new Error('unexpected ' + m);
  };
  const client = {
    quote: async () => ({ sweepFee: 2n * E18 }),
    shield: async (u) => ({ deposit: '0xdd', sweepFee: 2n * E18, permitValue: (f) => u * U + BigInt(f), inbox: async () => '0x' + '1b'.repeat(20), submit: (o) => { calls.push(['submit', u, o.permit]); return Promise.resolve({ id: 'x' }); } }),
  };
  const ctx = {
    doc, walletPriv: () => PRIV, pubHex: '02' + '42'.repeat(32), rpc, chainClient: async () => client,
    shieldBack: async (u) => { calls.push(['back', u]); return { back: '0x' + 'bc'.repeat(32), release: () => calls.push(['release']) }; },
    payingAccount: async () => '0x' + '99'.repeat(20),
    sendTx: async (o) => { calls.push(['sendTx', o.to, o.data]); return '0x' + 'ee'.repeat(32); },
    sendRaw: async (raw) => { calls.push(['sendRaw', raw]); return '0x' + 'ff'.repeat(32); },
    blocks: '0x00000000000a9147ffd8d41d152d730ca5f84e6c', scanFrom: 100,
    storage: { get: (k) => mem.get(k) ?? null, set: (k, v) => mem.set(k, v) }, txUrl: (h) => `https://etherscan.io/tx/${h}`, toast: () => {},
  };
  return { dom, doc, mem, calls, ctx };
}

await t('opens as a layer with the meta-address, the privacy note and the registration from the paying address', async () => {
  const w = world();
  w.dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const ui = openStealthInbox(w.ctx);
  await tick(); await tick();
  const d = w.doc.getElementById('sheet-stealth');
  assert.ok(d && d.classList.contains('layer') && d.open);
  assert.equal(w.doc.getElementById('st-meta').textContent, keys.st);
  assert.ok(d.textContent.includes(PRIVACY_NOTE));
  assert.ok(!/[\u2013\u2014]/.test(PRIVACY_NOTE));
  assert.equal(ui.state.reg, 'none');
  d.querySelector('[data-register]').click();
  await tick(); await tick();
  const reg = w.calls.find((c) => c[0] === 'sendTx');
  assert.deepEqual(reg, ['sendTx', SW.REGISTRY, SR.registerCalldata(keys.meta)]);
  assert.match(w.doc.getElementById('st-note').textContent, /Registered/);
});

await t('scan lists the two payments to these keys (not the third, and one row for an exit announced twice), with what each holds and the right action', async () => {
  const w = world(), root = w.doc.createElement('div'); w.doc.body.appendChild(root);
  const ui = makeInbox(w.ctx, root); ui.paint();
  await ui.scan();
  assert.equal(ui.state.hits.length, 2);
  assert.equal(ui.state.next, 201);
  const text = root.textContent;
  assert.match(text, /40 TAC/); assert.match(text, /Holds 40 TAC/); assert.match(text, /0\.01 ETH/);
  assert.ok(root.querySelector(`[data-reshield="${SW.checksum(tacPay.to)}"]`));
  assert.ok(root.querySelector(`[data-sendeth="${SW.checksum(ethPay.to)}"]`));
  assert.match(text, /links this one-time address to the one you type/);
  assert.ok(!text.includes(SW.checksum(noise.to).slice(2, 10)));
});

await t('TAC moves into the Tacit chain balance by a permit from the one-time key, with the back commitment for that amount; nothing needs ETH', async () => {
  const w = world(), root = w.doc.createElement('div'); w.doc.body.appendChild(root);
  const ui = makeInbox(w.ctx, root); ui.paint();
  await ui.scan();
  await ui.reshield(SW.checksum(tacPay.to));
  const back = w.calls.find((c) => c[0] === 'back'), sub = w.calls.find((c) => c[0] === 'submit');
  assert.equal(back[1], 40n * 10n ** 8n - 2n * 10n ** 8n - 40_000_000n);     // whole units after the 2 TAC fee and a fifth of it
  assert.equal(sub[1], back[1]);
  assert.equal(sub[2].owner, tacPay.to.toLowerCase());
  assert.equal(sub[2].back, '0x' + 'bc'.repeat(32));
  assert.ok(!w.calls.some((c) => c[0] === 'sendTx' || c[0] === 'sendRaw'));
  assert.match(root.querySelector('#st-note').textContent, /No ETH was needed/);
});

await t('ETH goes only to an address typed, signed by the one-time key; a bad address is refused before anything is signed', async () => {
  const w = world(), root = w.doc.createElement('div'); w.doc.body.appendChild(root);
  const ui = makeInbox(w.ctx, root); ui.paint();
  await ui.scan();
  const a = SW.checksum(ethPay.to);
  await ui.sendEth(a);
  assert.match(root.querySelector('#st-note').textContent, /Type the 0x address/);
  const input = root.querySelector(`[data-dest="${a}"]`);
  input.value = '0x' + '5e'.repeat(20); input.dispatchEvent(new w.dom.window.Event('input'));
  await ui.sendEth(a);
  const raw = w.calls.find((c) => c[0] === 'sendRaw');
  assert.ok(raw && raw[1].startsWith('0x02'));
  assert.match(root.querySelector('#st-note').textContent, /Sent 0\.0099/);
});

await t('what was found survives a reopen, and storage never holds a private key', async () => {
  const w = world(), root = w.doc.createElement('div'); w.doc.body.appendChild(root);
  const ui = makeInbox(w.ctx, root); ui.paint();
  await ui.scan();
  const stored = [...w.mem.values()].join('\n');
  for (const h of ui.state.hits) assert.ok(!stored.includes(SR.oneTimeKey(keys, h.ephemeralPublicKey, h.stealthAddress).slice(2)), 'a one-time key was stored');
  assert.ok(!stored.includes(keys.pSpend.slice(2)) && !stored.includes(keys.pView.slice(2)), 'a stealth key was stored');
  const again = makeInbox(w.ctx, root);
  assert.equal(again.state.hits.length, 2);
  assert.equal(again.state.next, 201);
});

await t('a scan that fails part way keeps what it read and where to go on', async () => {
  const w = world(), root = w.doc.createElement('div'); w.doc.body.appendChild(root);
  const rpc = w.ctx.rpc;
  let down = true;
  w.ctx.rpc = async (m, p) => { if (m === 'eth_getLogs' && down) throw new Error('503 upstream'); return rpc(m, p); };
  const ui = makeInbox({ ...w.ctx, scanFrom: 100 }, root); ui.paint();
  await ui.scan();
  assert.equal(ui.state.next, 100, 'the cursor does not move past what was not read');
  assert.match(root.querySelector('#st-note').textContent, /What was read is kept/);
  down = false;
  await ui.scan();
  assert.equal(ui.state.hits.length, 2);
  assert.equal(ui.state.next, 201);
});

console.log(`${n} passed`);
