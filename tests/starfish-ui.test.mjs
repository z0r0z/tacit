import assert from 'node:assert/strict';
import {
  V2_ASSETS, V2_CONTRACTS, V2_NODE_URL, V2_FORCE_DELAY_SECONDS, capRoom, classifyRecipient, createV2Ui, feeValue, formatUnits, formatValue, isWholeV2Address, landingEstimateSeconds, parseUnits,
  shortV2Address, v2Fetch, v2NodeUrl,
} from '../dapp/starfish-v2.js';

assert.deepEqual(V2_ASSETS.map((a) => a.symbol), ['ETH', 'TAC', 'DAI', 'wstETH']);
assert.equal(V2_ASSETS.find((a) => a.id === 2).least, '0.01');
assert.equal(V2_FORCE_DELAY_SECONDS, 3600);
assert.equal(V2_CONTRACTS.chain, '0x0000000000000c9e1d42cbd694a1dd3715e22d83');
assert.equal(formatUnits(parseUnits('1.234567', 18), 18, 6), '1.234567');
assert.equal(formatUnits(parseUnits('0.000010', 18), 18, 6), '0.00001');
assert.throws(() => parseUnits('1.0000000000000000001', 18), /decimal places/);

const short = `tacit2:${'ab'.repeat(32)}`;
const whole = `tacit2:${'cd'.repeat(1254)}`;
assert.equal(shortV2Address(short), short);
assert.equal(isWholeV2Address(whole), true);
assert.equal(classifyRecipient(short).kind, 'v2-short');
assert.equal(classifyRecipient(whole).kind, 'v2-whole');
assert.equal(classifyRecipient('tacit1abc').kind, 'tacit1');
assert.equal(classifyRecipient('st:eth:0xabc').kind, 'stealth');
assert.equal(classifyRecipient('0x0000000000000000000000000000000000000001').kind, 'ethereum');
assert.equal(classifyRecipient('alice.wei').kind, 'name');
assert.equal(classifyRecipient('not a recipient').kind, 'unknown');

// GET /fee as the node serves it (contracts/starfish/node/src/serve.rs `fee_quote`): value in units of 1e-8 of a token, fees in shares
const ethFee = { asset: 1, least: '1000', leastFee: '1000', tip: '11600', fee: '12600', pool: '250000000', shares: '250000000', cap: '1000000000' };
assert.equal(feeValue(ethFee), 12600n, 'least plus tip, in value units');
assert.equal(formatValue(feeValue(ethFee)), '0.000126', '0.00001 ETH least + 0.000116 ETH tip');
assert.equal(feeValue({ least: '200000' }), 200000n, 'no tip quoted: the least alone');
assert.equal(feeValue({}), null);
assert.deepEqual(capRoom(ethFee), { cap: 1_000_000_000n, pool: 250_000_000n, room: 750_000_000n });
assert.equal(formatValue(capRoom(ethFee).room, 6), '7.5', '10 ETH cap, 2.5 ETH in: 7.5 ETH of room');
assert.equal(capRoom({ cap: String((1n << 64n) - 1n), pool: '5' }).room, null, 'u64 max is no cap');
assert.equal(capRoom({ cap: '10', pool: '12' }).room, 0n, 'a lowered cap leaves no room');
assert.equal(capRoom({}, { cap: '100', pool: '40' }).room, 60n, 'from /state when /fee has not answered');
assert.equal(landingEstimateSeconds({ estimateSeconds: 90 }, {}, {}), 90, 'the node estimate drives the landing progress');
assert.equal(landingEstimateSeconds({}, {}, {}), 300, 'the landing progress has a five-minute fallback');

// a node that is not on this machine is reached through the private route or not at all
{
  const realFetch = globalThis.fetch; let direct = 0;
  globalThis.fetch = async () => { direct++; return { ok: true, json: async () => ({}) }; };
  for (const node of ['https://tacit-v2-node.onrender.com', 'http://10.0.0.5:8797', 'not a url']) {
    globalThis.__tacitV2 = { node };
    await assert.rejects(v2Fetch('/fee'), /private route/, node);
  }
  globalThis.__tacitV2 = { node: 'http://127.0.0.1:8797' };
  await v2Fetch('/fee');
  assert.equal(direct, 1, 'only the loopback node was fetched directly');
  let routed = 0;
  globalThis.__tacitV2 = { node: 'https://tacit-v2-node.onrender.com' };
  globalThis.__tacitRelayFetch = async () => { routed++; return { ok: true, json: async () => ({ ok: 1 }) }; };
  assert.deepEqual(await v2Fetch('/fee'), { ok: 1 });
  assert.equal(routed, 1); assert.equal(direct, 1);
  globalThis.fetch = realFetch; delete globalThis.__tacitV2; delete globalThis.__tacitRelayFetch;
}

globalThis.location = { href: 'https://tacit.finance/?v2=1' };
assert.equal(v2NodeUrl(), V2_NODE_URL, 'deployed pages use the reserved production node');
delete globalThis.location;

// the card's main button, with no DOM: a stand-in root that keeps the click handler
async function click({ wallet, binding = null, amount = '1' }) {
  globalThis.__tacitV2 = { enabled: true, node: 'http://127.0.0.1:1' };
  const realFetch = globalThis.fetch; globalThis.fetch = async () => ({ ok: false, status: 503 });
  let handler = null, connected = 0;
  const root = { innerHTML: '', querySelector: () => null, addEventListener: (t, f) => { if (t === 'click') handler = f; } };
  const ui = createV2Ui({ getWallet: () => wallet, getBinding: () => binding, connect: () => { connected++; } });
  ui.render({ root });
  ui.state.amount = amount;
  const failed = [];
  const onRej = (e) => failed.push(e); process.on('unhandledRejection', onRej);
  handler({ target: { closest: (sel) => (sel === '[data-v2-go]' ? {} : null) } });
  await new Promise((r) => setTimeout(r, 20));
  process.off('unhandledRejection', onRej); globalThis.fetch = realFetch; delete globalThis.__tacitV2;
  assert.deepEqual(failed, [], 'the click handler threw');
  return { status: ui.state.status, connected, html: root.innerHTML };
}
assert.equal((await click({ wallet: null })).connected, 1, 'signed out: the button opens the sign-in once');
assert.match((await click({ wallet: { priv: '01' } })).status, /gives no v2 key/, 'a sign-in with no v2 root says so');
assert.match((await click({ wallet: { v2Root: new Uint8Array(32) } })).status, /not loaded yet\. Nothing was sent/);
{
  let asked = null;
  const binding = { deposit: async (asset, amount) => { asked = { asset, amount }; return {}; } };
  const r = await click({ wallet: { v2Root: new Uint8Array(32) }, binding });
  assert.deepEqual(asked, { asset: 1, amount: 10n ** 8n }, 'the binding is asked for the deposit in node value units');
  assert.match(r.status, /Built locally/);
}

console.log('starfish UI: all passed');
