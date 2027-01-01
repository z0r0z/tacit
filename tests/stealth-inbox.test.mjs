// Private receive (dapp/stealth-inbox.js), the recipient's view, in jsdom with the page's calls stood in: it shows the wallet's meta-address and the
// privacy note, registers it from the paying address, scans and lists what was paid (a row says what its one-time address holds now, never what an
// announcement said), re-shields TAC with no ETH after counting both fees (the permit goes with the shield), sends ETH on only to an address typed and only
// for the chain the page gave, reads the newest blocks again and everything again on request, keeps what it found across a reopen, and never writes a
// private key to storage.
//   node tests/stealth-inbox.test.mjs
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import * as SW from '../dapp/stealth-withdraw.js';
import * as SR from '../dapp/stealth-receive.js';
import { openStealthInbox, makeInbox, PRIVACY_NOTE, quietCheck } from '../dapp/stealth-inbox.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log('ok', name); };
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (ui) => { for (let i = 0; i < 200; i++) { await tick(); if (!ui.state.busy) return; } throw new Error('the inbox stayed busy'); };
const logOf = (to, a, md, block, tx) => {
  const tail = (h) => { const b = h.replace(/^0x/, ''); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); };
  const e = tail(a.ephemeralPublicKey);
  return { topics: [SW.T_ANNOUNCE, SW.SCHEME_TOPIC, '0x' + word(BigInt(to)), '0x' + word(1)], data: '0x' + word(64) + word(64 + e.length / 2) + e + tail(md), transactionHash: tx, blockNumber: '0x' + block.toString(16) };
};
// the chain id inside a signed EIP-1559 transaction (0x02 || rlp([chainId, …])): its first item
const chainOfRaw = (raw) => {
  const b = Buffer.from(raw.slice(2), 'hex');
  let i = 1; i += b[i] >= 0xf8 ? 1 + (b[i] - 0xf7) : 1;
  return b[i] < 0x80 ? BigInt(b[i]) : BigInt('0x' + b.subarray(i + 1, i + 1 + (b[i] - 0x80)).toString('hex'));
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
// the head the scan reads to, and where the next scan starts: the newest SCAN_OVERLAP blocks are read again
const HEAD = 1_000, CURSOR = HEAD + 1 - SR.SCAN_OVERLAP;
// the leader's terms as the chain client quotes them: the sweep fee in TAC wei, the chain's own fee in units, the least a shield can carry
const SWEEP = 12n * 10n ** 16n, CHAIN_FEE = 6_660_000n, MIN_UNITS = 6_700_000n;       // 0.12 TAC; 0.0666 TAC
const fullQuote = async (k, u) => ({ sweepFee: SWEEP, minUnits: MIN_UNITS, fee: CHAIN_FEE, arrives: u > CHAIN_FEE ? u - CHAIN_FEE : 0n });

function world({ head = HEAD, logs = LOGS, bal = null, quote = null, chainId = null, nodeChain = '0x1' } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>');
  const doc = dom.window.document, mem = new Map(), calls = [];
  bal = bal || { [tacPay.to.toLowerCase()]: { tac: 40n * E18, eth: 0n }, [ethPay.to.toLowerCase()]: { tac: 0n, eth: E18 / 100n } };
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') { const lo = Number(BigInt(p[0].fromBlock)), hi = Number(BigInt(p[0].toBlock)); return logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= lo && b <= hi; }); }
    if (m === 'eth_getBalance') return '0x' + (bal[p[0].toLowerCase()]?.eth ?? 0n).toString(16);
    if (m === 'eth_getTransactionCount') return '0x0';
    if (m === 'eth_chainId') return nodeChain;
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
  const quoteOf = quote || (async () => ({ sweepFee: 2n * E18 }));
  const client = {
    quote: quoteOf,
    shield: async (u) => { const sweepFee = (await quoteOf('shield', u)).sweepFee; return { deposit: '0xdd', sweepFee, permitValue: (f) => u * U + BigInt(f), inbox: async () => '0x' + '1b'.repeat(20), submit: (o) => { calls.push(['submit', u, o.permit]); return Promise.resolve({ id: 'x' }); } }; },
  };
  const ctx = {
    doc, walletPriv: () => PRIV, pubHex: '02' + '42'.repeat(32), rpc, chainClient: async () => client,
    shieldBack: async (u) => { calls.push(['back', u]); return { back: '0x' + 'bc'.repeat(32), release: () => calls.push(['release']) }; },
    payingAccount: async () => '0x' + '99'.repeat(20),
    sendTx: async (o) => { calls.push(['sendTx', o.to, o.data]); return '0x' + 'ee'.repeat(32); },
    sendRaw: async (raw) => { calls.push(['sendRaw', raw]); return '0x' + 'ff'.repeat(32); },
    blocks: '0x00000000000a9147ffd8d41d152d730ca5f84e6c', scanFrom: 100,
    storage: { get: (k) => mem.get(k) ?? null, set: (k, v) => mem.set(k, v) }, txUrl: (h) => `https://etherscan.io/tx/${h}`, toast: () => {},
    ...(chainId != null ? { chainId } : {}),
  };
  return { dom, doc, mem, calls, ctx, bal, logs };
}
const mount = (w) => { const root = w.doc.createElement('div'); w.doc.body.appendChild(root); const ui = makeInbox(w.ctx, root); ui.paint(); return { root, ui }; };

await t('opens as a layer with the meta-address, the privacy note and the registration from the paying address', async () => {
  const w = world();
  w.dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const ui = openStealthInbox(w.ctx);
  await tick(); await tick();
  const d = w.doc.getElementById('sheet-stealth');
  assert.ok(d && d.classList.contains('layer') && d.open);
  assert.equal(w.doc.getElementById('st-meta').textContent, keys.st);
  assert.ok(d.textContent.includes(PRIVACY_NOTE));
  assert.ok(!/[–—]/.test(PRIVACY_NOTE));
  assert.equal(ui.state.reg, 'none');
  d.querySelector('[data-register]').click();
  await tick(); await tick();
  const reg = w.calls.find((c) => c[0] === 'sendTx');
  assert.deepEqual(reg, ['sendTx', SW.REGISTRY, SR.registerCalldata(keys.meta)]);
  assert.match(w.doc.getElementById('st-note').textContent, /Registered/);
});

await t('scan lists the two payments to these keys (not the third, and one row for an exit announced twice), with what each holds and the right action', async () => {
  const w = world(), { root, ui } = mount(w);
  await ui.scan();
  assert.equal(ui.state.hits.length, 2);
  assert.equal(ui.state.next, CURSOR, 'the next scan starts a little behind the head, so the newest blocks are read again');
  const text = root.textContent;
  assert.match(text, /40 TAC/); assert.match(text, /0\.01 ETH/);
  assert.ok([...root.querySelectorAll('.st-amt')].map((e) => e.textContent).includes('40 TAC'), 'the amount leads its card');
  assert.ok(root.querySelector(`[data-reshield="${SW.checksum(tacPay.to)}"]`));
  assert.ok(root.querySelector(`[data-sendeth="${SW.checksum(ethPay.to)}"]`));
  assert.match(text, /links this one-time address to the one you type/);
  assert.ok(!text.includes(SW.checksum(noise.to).slice(2, 10)));
});

await t('a row says what its address holds now, never what an announcement said: a made-up amount is no row, and an announcement that came first with other words hides nothing', async () => {
  const liar = SW.stealthExit(keys.st);
  const logs = [
    // another announcement for the paid address got in first, saying it was 1 wei of ETH
    logOf(tacPay.to, tacPay.announce, SW.ethMetadata(tacPay.announce.viewTag, 1n), 110, '0x' + 'b1'.repeat(32)),
    LOGS[0],
    // an announcement to these keys saying 1,000,000 TAC, for an address that holds nothing
    logOf(liar.to, liar.announce, SW.erc20Metadata(liar.announce.viewTag, SW.TAC_TOKEN, 1_000_000n * E18), 130, '0x' + 'b2'.repeat(32)),
  ];
  const w = world({ logs }), { root, ui } = mount(w);
  await ui.scan();
  assert.equal(ui.state.hits.length, 2);
  const text = root.textContent;
  assert.ok(!/1,000,000/.test(text), 'a made-up amount is not shown');
  assert.ok([...root.querySelectorAll('.st-amt')].map((e) => e.textContent).includes('40 TAC'), 'what the first-announced address holds is shown whatever it was announced as');
  assert.ok(root.querySelector(`[data-reshield="${SW.checksum(tacPay.to)}"]`), 'the 40 TAC can be moved');
  assert.ok(!root.querySelector(`[data-reshield="${SW.checksum(liar.to)}"]`) && !root.querySelector(`[data-sendeth="${SW.checksum(liar.to)}"]`), 'an empty address offers nothing');
  const gone = root.querySelector('details.st-gone');
  assert.ok(gone && /1 with nothing left to move/.test(gone.querySelector('summary').textContent), 'the empty one is folded away under one line');
  assert.equal(gone.querySelector('.mono').title, SW.checksum(liar.to));
  assert.equal(root.querySelectorAll('ul.st-list').length, 2, 'one list of live rows, one of folded ones');
});

await t('an address that was paid and has since been emptied folds away on the next read, and a row that cannot be read yet says so', async () => {
  const w = world(), { root, ui } = mount(w);
  await ui.scan();
  assert.ok(root.querySelector(`[data-reshield="${SW.checksum(tacPay.to)}"]`));
  w.bal[tacPay.to.toLowerCase()].tac = 0n;                  // the move landed
  await ui.readHeld();
  assert.ok(!root.querySelector(`[data-reshield="${SW.checksum(tacPay.to)}"]`));
  assert.match(root.querySelector('details.st-gone summary').textContent, /1 with nothing left to move/);
  assert.ok(root.querySelector(`[data-sendeth="${SW.checksum(ethPay.to)}"]`), 'the other one is still there');
  // holdings that cannot be read: the rows say they were not read, and offer nothing
  const w2 = world(), m2 = mount(w2), rpc = w2.ctx.rpc;
  w2.ctx.rpc = async (m, p) => { if (m === 'eth_call' || m === 'eth_getBalance') throw new Error('503'); return rpc(m, p); };
  await m2.ui.scan();
  assert.match(m2.root.textContent, /Not read/);
  assert.ok(!m2.root.querySelector('[data-reshield],[data-sendeth]'));
});

await t('TAC moves into the Tacit chain balance by a permit from the one-time key, with the back commitment for that amount; nothing needs ETH', async () => {
  const w = world(), { root, ui } = mount(w);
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

await t('what a move says arrives is what reaches the balance after the chain\'s own fee, and the note names both fees', async () => {
  const w = world({ quote: fullQuote }), { root, ui } = mount(w);
  await ui.scan();
  await ui.reshield(SW.checksum(tacPay.to));
  const sub = w.calls.find((c) => c[0] === 'submit');
  assert.equal(sub[1], 40n * 10n ** 8n - 14_400_000n, 'the leader’s 0.12 TAC and a fifth of it come off what is moved');
  const note = root.querySelector('#st-note').textContent;
  assert.match(note, /about 39\.7894 TAC reaches your Tacit chain balance/, 'what is moved, less the chain’s fee');
  assert.match(note, /chain takes its own fee \(0\.0666 TAC\)/);
  assert.match(note, /leader.s fee \(0\.12 TAC\) is paid from the one-time address/);
  assert.match(note, /No ETH was needed/);
  // a client that does not say what arrives gets the plain note it had
  const w2 = world(), m2 = mount(w2);
  await m2.ui.scan(); await m2.ui.reshield(SW.checksum(tacPay.to));
  assert.doesNotMatch(m2.root.querySelector('#st-note').textContent, /reaches|chain takes its own fee/);
});

await t('a row holding less than a move costs says so and offers no move; one holding enough offers it', async () => {
  for (const [held, offered] of [[E18 / 5n, false], [3n * E18 / 10n, true]]) {
    const w = world({ logs: [LOGS[0]], bal: { [tacPay.to.toLowerCase()]: { tac: held, eth: 0n } }, quote: fullQuote }), { root, ui } = mount(w);
    await ui.scan();
    const text = root.textContent;
    assert.equal(!!root.querySelector(`[data-reshield="${SW.checksum(tacPay.to)}"]`), offered, `${held} wei`);
    if (offered) assert.doesNotMatch(text, /Moving it takes at least/);
    else assert.match(text, /Moving it takes at least 0\.211 TAC at this address/);
  }
  // the least is the leader's fee, a fifth over it, and the chain's: one unit under it is no move, the amount itself is
  const least = SW.moveMinimumWei(SWEEP, MIN_UNITS);
  for (const [held, offered] of [[least - U, false], [least, true]]) {
    const w = world({ logs: [LOGS[0]], bal: { [tacPay.to.toLowerCase()]: { tac: held, eth: 0n } }, quote: fullQuote }), { root, ui } = mount(w);
    await ui.scan();
    assert.equal(!!root.querySelector(`[data-reshield="${SW.checksum(tacPay.to)}"]`), offered);
  }
  // no quote to be had: the move is offered, and its own check says what is missing
  const w = world({ logs: [LOGS[0]], bal: { [tacPay.to.toLowerCase()]: { tac: E18 / 5n, eth: 0n } }, quote: async () => { throw new Error('no leader'); } }), { root, ui } = mount(w);
  await ui.scan();
  assert.ok(root.querySelector(`[data-reshield="${SW.checksum(tacPay.to)}"]`));
});

await t('while one button of a card works only that button shows it: the other stands still, and Copy says it copied', async () => {
  const w = world();
  let release; const gate = new Promise((r) => { release = r; });
  w.ctx.privateDeposit = async () => { await gate; return '0x' + 'ff'.repeat(32); };
  const { root, ui } = mount(w);
  await ui.scan();
  const a = SW.checksum(ethPay.to), mineBtn = () => root.querySelector(`[data-mineeth="${a}"]`), sendBtn = () => root.querySelector(`[data-sendeth="${a}"]`);
  assert.ok(mineBtn() && sendBtn(), 'a card that can do both offers both');
  const run = ui.depositEth(a);
  await tick();
  assert.equal(mineBtn().getAttribute('aria-busy'), 'true'); assert.equal(mineBtn().textContent, 'Moving…');
  assert.equal(sendBtn().getAttribute('aria-busy'), null, 'Send is not the one working'); assert.equal(sendBtn().textContent, 'Send');
  assert.ok(sendBtn().disabled && mineBtn().disabled, 'nothing else can be started meanwhile');
  release(); await run;
  // and the one that is Send shows Send's work
  const w2 = world(); let release2; const gate2 = new Promise((r) => { release2 = r; });
  w2.ctx.sendRaw = async () => { await gate2; return '0x' + 'ff'.repeat(32); };
  const m2 = mount(w2); await m2.ui.scan();
  const inp = m2.root.querySelector(`[data-dest="${a}"]`); inp.value = '0x' + '5e'.repeat(20); inp.dispatchEvent(new w2.dom.window.Event('input'));
  const run2 = m2.ui.sendEth(a); await tick();
  assert.equal(m2.root.querySelector(`[data-sendeth="${a}"]`).textContent, 'Sending…');
  release2(); await run2;
  // Copy flashes "Copied" and writes the full meta-address
  let copied = null;
  Object.defineProperty(w.dom.window.navigator, 'clipboard', { value: { writeText: (x) => { copied = x; } }, configurable: true });
  globalThis.navigator ??= w.dom.window.navigator;
  const cp = root.querySelector('[data-copy]'); cp.click();
  assert.equal(cp.textContent, 'Copied');
  assert.ok(root.querySelector('.st-addr-v').textContent.length < keys.st.length, 'the address is shown short, the full one sits under it');
  assert.equal(root.querySelector('#st-meta').textContent, keys.st);
});

await t('Move sizes the deposit again once when the fee rose while it was proved, and says so', async () => {
  const w = world(), amounts = [];
  w.ctx.privateDeposit = async ({ amount }) => {
    amounts.push(amount);
    if (amounts.length === 1) throw Object.assign(new Error('stealth: too little ETH at this address to pay its own gas'), { poor: true });
    return '0x' + 'ee'.repeat(32);
  };
  const { root, ui } = mount(w);
  await ui.scan();
  await ui.depositEth(SW.checksum(ethPay.to));
  assert.equal(amounts.length, 2, 'tried again once');
  assert.match(root.querySelector('#st-note').textContent, /^Moved .* ETH into your private balance/);
  // a second refusal for the fee ends it, with nothing sent
  const w2 = world(); let calls = 0;
  w2.ctx.privateDeposit = async () => { calls++; throw Object.assign(new Error('stealth: too little ETH at this address to pay its own gas'), { poor: true }); };
  const m2 = mount(w2); await m2.ui.scan();
  await m2.ui.depositEth(SW.checksum(ethPay.to));
  assert.equal(calls, 2);
  assert.match(m2.root.querySelector('#st-note').textContent, /too little ETH|pay its own gas/i);
});

await t('ETH goes only to an address typed, signed by the one-time key; a bad address is refused before anything is signed', async () => {
  const w = world(), { root, ui } = mount(w);
  await ui.scan();
  const a = SW.checksum(ethPay.to);
  await ui.sendEth(a);
  assert.match(root.querySelector('#st-note').textContent, /Type the 0x address/);
  const input = root.querySelector(`[data-dest="${a}"]`);
  input.value = '0x' + '5e'.repeat(20); input.dispatchEvent(new w.dom.window.Event('input'));
  await ui.sendEth(a);
  const raw = w.calls.find((c) => c[0] === 'sendRaw');
  assert.ok(raw && raw[1].startsWith('0x02'));
  assert.equal(chainOfRaw(raw[1]), 1n, 'signed for Ethereum, the chain the page is on');
  assert.match(root.querySelector('#st-note').textContent, /Sent 0\.0099/);
});

await t('ETH is signed for the chain the page gave and never the one a node names; the zero and burn addresses are refused', async () => {
  const send = async (w, to) => {
    const { root, ui } = mount(w);
    await ui.scan();
    const a = SW.checksum(ethPay.to), input = root.querySelector(`[data-dest="${a}"]`);
    input.value = to; input.dispatchEvent(new w.dom.window.Event('input'));
    await ui.sendEth(a);
    return root.querySelector('#st-note').textContent;
  };
  const dest = '0x' + '5e'.repeat(20);
  // the page is on chain 1 and the node says 137: nothing is signed
  let w = world({ nodeChain: '0x89' });
  assert.match(await send(w, dest), /another chain/);
  assert.ok(!w.calls.some((c) => c[0] === 'sendRaw'));
  // a page on 137 with a node on 137 signs for 137
  w = world({ chainId: 137, nodeChain: '0x89' });
  await send(w, dest);
  assert.equal(chainOfRaw(w.calls.find((c) => c[0] === 'sendRaw')[1]), 137n);
  // the zero address and the burn address take the ETH nowhere: refused, nothing signed
  for (const to of ['0x' + '00'.repeat(20), '0x000000000000000000000000000000000000dEaD']) {
    w = world();
    assert.match(await send(w, to), /burns the ETH/);
    assert.ok(!w.calls.some((c) => c[0] === 'sendRaw'));
  }
});

await t('what was found survives a reopen, and storage never holds a private key', async () => {
  const w = world(), { root, ui } = mount(w);
  await ui.scan();
  const stored = [...w.mem.values()].join('\n');
  for (const h of ui.state.hits) assert.ok(!stored.includes(SR.oneTimeKey(keys, h.ephemeralPublicKey, h.stealthAddress).slice(2)), 'a one-time key was stored');
  assert.ok(!stored.includes(keys.pSpend.slice(2)) && !stored.includes(keys.pView.slice(2)), 'a stealth key was stored');
  const again = makeInbox(w.ctx, root);
  assert.equal(again.state.hits.length, 2);
  assert.equal(again.state.next, CURSOR);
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
  assert.equal(ui.state.next, CURSOR);
});

await t('the newest blocks are read again: a payment the logs node had not served when the head was read is found by the next scan', async () => {
  // the head says 1000; the node that served the logs had not got block 990 yet, so the first scan sees nothing there
  const late = SW.stealthExit(keys.st), logs = [], bal = { [late.to.toLowerCase()]: { tac: 5n * E18, eth: 0n } };
  const w = world({ logs, bal }), { root, ui } = mount(w);
  await ui.scan();
  assert.equal(ui.state.hits.length, 0);
  assert.ok(ui.state.next <= 990, 'the cursor stands behind the newest blocks');
  logs.push(logOf(late.to, late.announce, SW.erc20Metadata(late.announce.viewTag, SW.TAC_TOKEN, 5n * E18), 990, '0x' + 'd1'.repeat(32)));
  await ui.scan();
  assert.equal(ui.state.hits.length, 1, 'found by the next scan');
  assert.match(root.querySelector('#st-note').textContent, /1 new payment found/);
  await ui.scan();
  assert.equal(ui.state.hits.length, 1, 'read a third time, still one row');
  assert.match(root.querySelector('#st-note').textContent, /Nothing new/);
});

await t('"Scan again from the start" reads everything again: a payment in a block the cursor had passed is found, and nothing is listed twice', async () => {
  const logs = [...LOGS], w = world({ logs }), { root, ui } = mount(w);
  await ui.scan();
  assert.equal(ui.state.hits.length, 2);
  const missed = SW.stealthExit(keys.st);
  w.bal[missed.to.toLowerCase()] = { tac: 5n * E18, eth: 0n };
  logs.push(logOf(missed.to, missed.announce, SW.erc20Metadata(missed.announce.viewTag, SW.TAC_TOKEN, 5n * E18), 130, '0x' + 'c1'.repeat(32)));   // in a block the cursor is well past
  await ui.scan();
  assert.equal(ui.state.hits.length, 2, 'a plain scan goes on from the cursor');
  assert.match(root.querySelector('#st-note').textContent, /Nothing new/);
  assert.ok(root.querySelector('[data-rescan]'), 'the button is there');
  root.querySelector('[data-rescan]').click();
  await settle(ui);
  assert.equal(ui.state.hits.length, 3, 'the rescan found it');
  assert.match(root.querySelector('#st-note').textContent, /1 new payment found/);
  assert.equal(ui.state.next, CURSOR);
  assert.ok(root.querySelector(`[data-reshield="${SW.checksum(missed.to)}"]`));
  await ui.rescan();
  assert.equal(ui.state.hits.length, 3, 'read again, nothing is added twice');
  assert.equal(root.querySelectorAll('[data-reshield]').length, 2);
});

await t('the quiet look runs only for a key that has shown its one-time address, and counts what is worth moving', async () => {
  const id = (w) => w.ctx.pubHex.slice(0, 24);
  // never opened here, never copied on the Pay page, not registered (the registry answers nothing): not scanned at all
  const w0 = world(); let scanned = false;
  const rpc0 = w0.ctx.rpc; w0.ctx.rpc = w0.ctx.logRpc = async (m, p) => { if (m === 'eth_getLogs') scanned = true; return rpc0(m, p); };
  assert.equal(await quietCheck(w0.ctx), null);
  assert.equal(scanned, false);
  // copied on the Pay page: read from where announcements can start, both payments new, and the state kept for the sheet
  const w1 = world(); w1.mem.set(`tacit-stealth-shared:${id(w1)}`, '1');
  assert.deepEqual(await quietCheck(w1.ctx), { unseen: 2 });
  const kept = JSON.parse(w1.mem.get(`tacit-stealth-inbox:${id(w1)}`));
  assert.equal(kept.hits.length, 2); assert.equal(kept.next, CURSOR);
  // the next look finds nothing new: the count stays
  assert.deepEqual(await quietCheck(w1.ctx), { unseen: 2 });
  // dust (ETH under what sending it on costs) does not light the badge
  const w2 = world({ bal: { [tacPay.to.toLowerCase()]: { tac: 40n * E18, eth: 0n }, [ethPay.to.toLowerCase()]: { tac: 0n, eth: 1000n } } });
  w2.mem.set(`tacit-stealth-shared:${id(w2)}`, '1');
  assert.deepEqual(await quietCheck(w2.ctx), { unseen: 1 });
  // and never from block 0
  const w3 = world(); w3.mem.set(`tacit-stealth-shared:${id(w3)}`, '1'); w3.ctx.scanFrom = 0;
  assert.equal(await quietCheck(w3.ctx), null);
});

await t('a key whose paying address names its one-time address in the registry is looked at quietly too, though it never opened Private receive here', async () => {
  const w = world(), id = w.ctx.pubHex.slice(0, 24), hex = keys.st.replace(/^st:eth:0x/i, '');
  // the registry answers this key's own meta-address for the paying address (ABI bytes: offset, length 66, the 66 bytes)
  const rpc = w.ctx.rpc;
  w.ctx.rpc = w.ctx.logRpc = async (m, p) => (m === 'eth_call' && p[0].to === SW.REGISTRY ? '0x' + word(32) + word(66) + hex + '0'.repeat(124) : rpc(m, p));
  assert.deepEqual(await quietCheck(w.ctx), { unseen: 2 });
  assert.ok(w.mem.get(`tacit-stealth-inbox:${id}`), 'and keeps what it read for the sheet');
  // another key's registration is not this one's
  const w2 = world(), other = SR.stealthKeys(new Uint8Array(32).fill(7)).st.replace(/^st:eth:0x/i, '');
  const rpc2 = w2.ctx.rpc;
  w2.ctx.rpc = w2.ctx.logRpc = async (m, p) => (m === 'eth_call' && p[0].to === SW.REGISTRY ? '0x' + word(32) + word(66) + other + '0'.repeat(124) : rpc2(m, p));
  assert.equal(await quietCheck(w2.ctx), null);
});

await t('registering says it is registered once the transaction is in a block, and one that failed is not', async () => {
  const w = world(); let land; w.ctx.waitTx = (h) => { w.calls.push(['waitTx', h]); return new Promise((ok, no) => { land = { ok, no }; }); };
  const { root, ui } = mount(w); await ui.registration();
  const note = () => root.querySelector('#st-note').textContent;
  const going = ui.register(); for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(w.calls.at(-1), ['waitTx', '0x' + 'ee'.repeat(32)]); assert.match(note(), /^Sent: transaction .*Waiting for it to be in a block/); assert.equal(ui.state.reg, 'none', 'nobody is told it is registered yet');
  land.ok({}); await going; assert.match(note(), /^Registered\./); assert.equal(ui.state.reg, 'same');
  const w2 = world(); w2.ctx.waitTx = async () => { throw new Error('The transaction reverted.'); };
  const m2 = mount(w2); await m2.ui.registration(); await m2.ui.register();
  assert.equal(m2.ui.state.reg, 'none'); assert.match(m2.root.querySelector('#st-note').textContent, /reverted/);
});

await t('a payment moves only while the wallet it was paid to is the open one: with another opened meanwhile nothing is signed or sent', async () => {
  const w = world(), { root, ui } = mount(w);
  await ui.scan(); w.calls.length = 0;
  w.ctx.walletPriv = () => new Uint8Array(32).fill(0x43);
  ui.state.dest[SW.checksum(ethPay.to)] = '0x' + '77'.repeat(20);
  for (const go of [() => ui.reshield(SW.checksum(tacPay.to)), () => ui.sendEth(SW.checksum(ethPay.to))]) {
    await go(); assert.match(root.querySelector('#st-note').textContent, /Another Tacit wallet is open now\. Nothing was moved/);
    assert.ok(!w.calls.some((c) => ['submit', 'sendRaw', 'sendTx'].includes(c[0])), JSON.stringify(w.calls));
  }
  w.ctx.walletPriv = () => PRIV; await ui.sendEth(SW.checksum(ethPay.to));
  assert.ok(w.calls.some((c) => c[0] === 'sendRaw'), 'and with the first one back it goes');
});

await t('a sheet opened again is its own: a scan still running for the wallet before does not write over it', async () => {
  const w = world(); w.dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  let go; const first = { ...w.ctx, logRpc: (m, p) => (m === 'eth_getLogs' ? new Promise((r) => { go = () => r(w.ctx.rpc(m, p)); }) : w.ctx.rpc(m, p)) };
  const a = openStealthInbox(first), scanning = a.scan(); for (let i = 0; i < 20 && !go; i++) await tick();
  const other = new Uint8Array(32).fill(0x43), b = openStealthInbox({ ...w.ctx, walletPriv: () => other, pubHex: '03' + '43'.repeat(32) });
  await tick(); go(); await scanning; await tick();
  assert.equal(a.state.hits.length, 2);
  assert.equal(w.doc.getElementById('st-meta').textContent, SR.stealthKeys(other).st); assert.equal(b.state.hits.length, 0);
  assert.ok(!w.doc.getElementById('sheet-stealth').querySelector('[data-reshield]'), 'the payments of the wallet before are not on it');
});

console.log(`${n} passed`);
