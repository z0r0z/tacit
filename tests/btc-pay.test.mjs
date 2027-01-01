// A payment from a connected Bitcoin wallet (dapp/btc-login.js payWithBtc): UniSat, Xverse and Leather as their providers answer. What is checked: each is asked
// for the amount in its own form, for the address given and nothing else; the account that pays is the one whose coins were looked at first; and whatever stops the
// look, or the person, stops the payment before the wallet is asked.
//
// Run: node tests/btc-pay.test.mjs
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.window = globalThis;
const { payWithBtc, btcPayer } = await import('../dapp/btc-login.js');

const TO = 'bc1q' + 'w508d6qejxtdg4y5r3zarvary0c5xw7k'.slice(0, 34), TXID = 'AB'.repeat(32);
const ONE = 'bc1qone' + 'q'.repeat(35), TWO = 'bc1qtwo' + 'q'.repeat(35), TEST = 'tb1qone' + 'q'.repeat(35);
let log = [];
const no = () => Object.assign(new Error('User rejected the request.'), { code: 4001 });
const rpc = (result) => ({ jsonrpc: '2.0', id: '1', result }), bad = (code, message) => ({ jsonrpc: '2.0', id: '1', error: { code, message } });

function unisat({ at = ONE, connected = true, pay = () => TXID } = {}) {
  const w = {
    at, connected, signMessage: async () => '', getPublicKey: async () => null,
    getAccounts: async () => (w.connected ? [w.at] : []),
    requestAccounts: async () => { log.push('connect'); w.connected = true; return [w.at]; },
    sendBitcoin: async (to, sats) => { log.push(['pay', w.at, to, sats]); return pay(); },
  };
  return w;
}
function xverse({ at = ONE, connected = true, pay = () => rpc({ txid: TXID }) } = {}) {
  const w = { at, connected };
  const addresses = () => [{ address: 'bc1pordinals', purpose: 'ordinals', addressType: 'p2tr' }, { address: w.at, purpose: 'payment', addressType: 'p2sh' }];
  w.request = async (method, params) => {
    if (method === 'wallet_getAccount') return w.connected ? rpc({ addresses: addresses() }) : bad(-32002, 'Access denied.');
    if (method === 'getAccounts') { log.push('connect'); w.connected = true; return rpc(addresses()); }
    if (method === 'sendTransfer') { log.push(['pay', w.at, params]); return pay(); }
    return bad(-32601, 'Method not found');
  };
  return w;
}
function leather({ at = ONE, pay = () => rpc({ txid: TXID }) } = {}) {
  const w = { at };
  w.request = async (method, params) => {
    if (method === 'getAddresses') { log.push('connect'); return rpc({ addresses: [{ symbol: 'BTC', type: 'p2tr', address: 'bc1ptap' }, { symbol: 'BTC', type: 'p2wpkh', address: w.at }, { symbol: 'STX', address: 'SP1' }] }); }
    if (method === 'sendTransfer') { log.push(['pay', w.at, params]); return pay(); }
    throw bad(-32601, 'not supported');
  };
  return w;
}
function wear({ uni, xv, lea } = {}) {
  log = []; store.clear();
  for (const k of ['unisat', 'unisat_wallet', 'XverseProviders', 'BitcoinProvider', 'LeatherProvider', 'btc_providers']) delete globalThis[k];
  if (uni) globalThis.unisat_wallet = uni;
  if (xv) globalThis.XverseProviders = { BitcoinProvider: xv };
  if (lea) globalThis.LeatherProvider = lea;
}
const looked = [], look = async (a) => { looked.push(a); log.push('look'); };
const paid = () => log.filter((x) => Array.isArray(x));
let n = 0;
async function check(name, run) { looked.length = 0; await run(); n++; console.log('  ok  ' + name); }

await check('UniSat: its account is looked at, then it is asked for the sats as a number, once', async () => {
  wear({ uni: unisat() });
  const r = await payWithBtc({ to: TO, sats: 12345, look });
  assert.deepEqual(log, ['look', ['pay', ONE, TO, 12345]]); assert.deepEqual(looked, [ONE]);
  assert.deepEqual(r, { txid: TXID.toLowerCase(), address: ONE, name: 'UniSat' });
});
await check('UniSat, not connected yet: it is connected first', async () => {
  wear({ uni: unisat({ connected: false }) });
  await payWithBtc({ to: TO, sats: 1000, look });
  assert.deepEqual(log, ['connect', 'look', ['pay', ONE, TO, 1000]]);
});
await check('Xverse: the payment address is looked at, and the amount is a number', async () => {
  wear({ xv: xverse() });
  await payWithBtc({ to: TO, sats: '2500', look });
  assert.deepEqual(log, ['look', ['pay', ONE, { recipients: [{ address: TO, amount: 2500 }] }]]); assert.deepEqual(looked, [ONE]);
});
await check('Leather: the native segwit address is looked at, and the amount is text, on mainnet', async () => {
  wear({ lea: leather() });
  await payWithBtc({ to: TO, sats: 2500, look });
  assert.deepEqual(log, ['connect', 'look', ['pay', ONE, { recipients: [{ address: TO, amount: '2500' }], network: 'mainnet' }]]); assert.deepEqual(looked, [ONE]);
});
for (const [name, make, move] of [['UniSat', unisat, 'uni'], ['Xverse', xverse, 'xv']]) await check(`${name} moved to another account while its coins were read: nothing is sent`, async () => {
  const w = make(); wear({ [move]: w });
  await assert.rejects(payWithBtc({ to: TO, sats: 1000, look: async () => { w.at = TWO; } }), (e) => e.said && /another account/.test(e.message) && /Nothing was sent/.test(e.message));
  assert.deepEqual(paid(), []);
});
await check('Leather on another account than the one that opened the key: the one that pays is the one looked at', async () => {
  wear({ lea: leather({ at: TWO }) });
  const r = await payWithBtc({ to: TO, sats: 1000, btc: { provider: 'sats-connect', providerId: 'LeatherProvider', address: ONE }, look });
  assert.deepEqual(looked, [TWO]); assert.equal(r.address, TWO);
});
await check('coins that carry TAC, or could not be read: the wallet is not asked', async () => {
  for (const words of ['holds TAC', 'could not be checked']) {
    wear({ uni: unisat() });
    await assert.rejects(payWithBtc({ to: TO, sats: 1000, look: async () => { throw Object.assign(new Error(words), { said: true }); } }), (e) => e.message === words);
    assert.deepEqual(paid(), []);
  }
});
await check('with nothing to look with, nothing is sent', async () => {
  wear({ uni: unisat() });
  await assert.rejects(payWithBtc({ to: TO, sats: 1000 }), (e) => e.scanFailed && e.said && /nothing was sent/.test(e.message));
  assert.deepEqual(paid(), []);
});
await check('a refusal in the wallet is a cancel', async () => {
  for (const w of [{ uni: unisat({ pay: () => { throw no(); } }) }, { xv: xverse({ pay: () => bad(4001, 'User rejected request') }) }, { lea: leather({ pay: () => { throw bad(4001, 'User rejected request'); } }) }]) {
    wear(w);
    await assert.rejects(payWithBtc({ to: TO, sats: 1000, look }), (e) => e.code === 4001 && e.unlockCancelled);
    assert.equal(paid().length, 1);
  }
});
await check('a wallet that does not say what it sent: the person is told to look before sending again', async () => {
  for (const answer of [undefined, '', 'sent', { txid: TXID }]) {
    wear({ uni: unisat({ pay: () => answer }) });
    await assert.rejects(payWithBtc({ to: TO, sats: 1000, look }), (e) => e.said && /Check its activity before you send again/.test(e.message));
    assert.equal(paid().length, 1);
  }
});
await check('an account on a test network, an address that is not one, or no amount: nothing is asked', async () => {
  wear({ uni: unisat({ at: TEST }) });
  await assert.rejects(payWithBtc({ to: TO, sats: 1000, look }), /test network/);
  for (const o of [{ to: TEST, sats: 1000 }, { to: '', sats: 1000 }, { to: TO, sats: 0 }, { to: TO, sats: -5 }, { to: TO, sats: 1.5 }, { to: TO, sats: NaN }, { to: `${TO}?amount=1`, sats: 1000 }]) {
    wear({ uni: unisat() });
    await assert.rejects(payWithBtc({ ...o, look }), /nothing to send/); assert.deepEqual(log, []);
  }
});
await check('the wallet that opened the key pays while it is here; with two others here, one is picked', async () => {
  const both = () => wear({ uni: unisat(), xv: xverse({ at: TWO }) });
  both(); assert.equal(btcPayer({ provider: 'unisat', address: ONE })?.name, 'UniSat');
  assert.equal(btcPayer(null), null);
  await payWithBtc({ to: TO, sats: 1000, look, btc: { provider: 'sats-connect', providerId: 'XverseProviders.BitcoinProvider', address: TWO } });
  assert.deepEqual(paid().map((x) => x[1]), [TWO]);
  both(); await payWithBtc({ to: TO, sats: 1000, look, pick: async (list) => list.find((w) => w.name === 'UniSat').id });
  assert.deepEqual(paid().map((x) => x[1]), [ONE]);
  both(); await assert.rejects(payWithBtc({ to: TO, sats: 1000, look, pick: async () => null }), (e) => e.code === 4001);
  assert.deepEqual(log, []);
});
await check('with no Bitcoin wallet here it says so', async () => { wear({}); await assert.rejects(payWithBtc({ to: TO, sats: 1000, look }), /No Bitcoin wallet found/); });
console.log(`\n${n} checks, 0 failed`);
