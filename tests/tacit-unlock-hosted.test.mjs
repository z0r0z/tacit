// A page with its own sign-in uses dapp/tacit.js as a library: it puts the key in and drops it at each sign-in. Work still running then asks for a key that
// is not there. With no welcome dialog on the page (only the classic app has it), that must give up quietly: it used to open "set passphrase" for a second,
// unrelated wallet, and open it again after every Cancel.
//
// Run: `node tests/tacit-unlock-hosted.test.mjs`
import './_domshim.mjs';
import assert from 'node:assert/strict';

// count every look for the passphrase box: it is only touched when a passphrase is about to be asked
let boxes = 0;
const byId = document.getElementById;
// the old first-load path took a refusal as "ask again" and never let go: stop it, so that reads as a failure and not as a hang
document.getElementById = (id) => { if (id === 'pass-modal' && ++boxes > 20) { console.log('FAIL - a passphrase was asked for over and over'); process.exit(1); } return byId.call(document, id); };

const T = await import('../dapp/tacit.js');
const { wallet } = T;
const PUB = Uint8Array.from([2, ...new Uint8Array(32).fill(7)]), hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const walletRows = () => [localStorage.getItem('tacit-wallet-v1:mainnet')].filter(Boolean);
// the shim has no timers, and code that asks a person waits for ever: give it some turns of the loop, then call it
const soon = () => new Promise((done) => { let turns = 0; const next = () => (++turns > 5000 ? done('still asking') : setImmediate(next)); setImmediate(next); });
const quiet = async (why) => {
  const seen = boxes;
  const got = await Promise.race([T.ensurePrivkey().then(() => 'returned', (e) => e), soon()]);
  assert.equal(got?.unlockCancelled, true, `${why}: gave up quietly, not ${got?.message || got}`);
  assert.equal(boxes, seen, `${why}: no passphrase was asked`);
  assert.equal(wallet.priv, null, `${why}: no key appeared`);
};
let n = 0;
const check = async (name, fn) => { wallet.priv = null; wallet.pub = null; wallet.mode = null; localStorage.removeItem('tacit-wallet-v1:mainnet'); await fn(); n++; console.log(`ok - ${name}`); };

await check('with no key and no wallet chosen, nothing is asked and nothing is made', async () => {
  await quiet('nothing chosen');
  assert.deepEqual(walletRows(), []);
});
await check('a key dropped with its public half still set makes no new wallet', async () => {
  wallet.pub = PUB;
  await quiet('public half only');
  assert.deepEqual(walletRows(), []);
});
await check('a wallet stored here is not asked for when another one is in hand', async () => {
  localStorage.setItem('tacit-wallet-v1:mainnet', JSON.stringify({ v: 2, kdf: 'pbkdf2', pub: '03' + '11'.repeat(32) }));
  wallet.pub = PUB;
  await quiet('another wallet stored');
});
await check('the stored wallet that is the one in hand is still asked for its passphrase', async () => {
  localStorage.setItem('tacit-wallet-v1:mainnet', JSON.stringify({ v: 2, kdf: 'pbkdf2', pub: hex(PUB) }));
  wallet.pub = PUB;
  const seen = boxes;
  await T.ensurePrivkey().catch(() => {});   // the stand-in page has no box to type in: reaching for it is what is checked
  assert.ok(boxes > seen, 'the unlock was asked');
});
console.log(`${n} checks passed`);
process.exit(0);
