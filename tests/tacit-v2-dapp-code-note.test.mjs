// The one-file dapp's withdrawal sheet: an ETH withdrawal to an address that runs code carries a note that the contract may have to hold the payment,
// and where the page sends it on. Nothing else gets the note, and a read of the code that fails or is slow changes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withCodeNote, CODE_NOTE, CARD_CODE_NOTE, SWAP_CODE_NOTE } from '../dapp/starfish/wallet/code-note.js';

const TO = '0x' + 'Ab'.repeat(20);
const exit = (more = {}) => ({ kind: 'send', exit: true, asset: 'ETH', amount: '100', fee: '1', recipient: TO, ...more });

test('ETH to an address with code: the note is added after what the sheet already says', async () => {
  const asked = [];
  const out = await withCodeNote(exit({ note: 'Lands with the next block.' }), async (a) => { asked.push(a); return '0x6080'; });
  assert.deepEqual(asked, [TO]);
  assert.equal(out.note, `Lands with the next block. ${CODE_NOTE}`);
  assert.equal((await withCodeNote(exit(), async () => '0xef0100' + '11'.repeat(20))).note, CODE_NOTE, 'an account that delegates to code counts');
  assert.match(CODE_NOTE, /A withdrawal that did not arrive/);
});

test('an address with no code, a token, a private send, a name not yet an address: nothing is added and nothing is read where it need not be', async () => {
  const none = async () => '0x';
  assert.equal((await withCodeNote(exit(), none)).note, undefined);
  let reads = 0; const count = async () => { reads++; return '0x6080'; };
  for (const i of [exit({ asset: 'DAI' }), exit({ exit: false }), { kind: 'deposit', asset: 'ETH', recipient: TO }, exit({ recipient: 'pay.wei' }), null]) assert.equal((await withCodeNote(i, count))?.note, undefined);
  assert.equal(reads, 0);
});

test('a read that fails, or does not come back in time, leaves the sheet as it was', async () => {
  const i = exit({ note: 'kept' });
  assert.equal(await withCodeNote(i, async () => { throw new Error('no endpoint'); }), i);
  assert.equal(await withCodeNote(i, () => new Promise(() => {}), { waitMs: 20 }), i);
  assert.equal(await withCodeNote(i, async () => null), i);
});

test('a withdrawal as another coin to an address with code: the sheet is told so, of the address the swap pays', async () => {
  const swap = { kind: 'exit-and-call', asset: 'ETH', amount: '100', to: TO, refund: TO, note: 'Public: …' };
  const asked = [];
  const out = await withCodeNote(swap, async (a) => { asked.push(a); return '0x6080'; });
  assert.deepEqual(asked, [TO]);
  assert.equal(out.codeNote, SWAP_CODE_NOTE);
  assert.equal(out.note, swap.note, 'what the sheet already says is left as it is');
  assert.match(SWAP_CODE_NOTE, /whether or not that code can send it out again/);
  assert.equal((await withCodeNote(swap, async () => '0x')).codeNote, undefined, 'an address with no code gets none');
  assert.equal(await withCodeNote(swap, async () => { throw new Error('no endpoint'); }), swap);
});

test('a page passes its own words for where a held amount is sent on, and is told the address that runs code', async () => {
  const ran = [];
  const out = await withCodeNote(exit(), async () => '0x6080', { note: CARD_CODE_NOTE, ran: (a) => ran.push(a) });
  assert.equal(out.note, CARD_CODE_NOTE);
  assert.deepEqual(ran, [TO]);
  assert.match(CARD_CODE_NOTE, /with that address typed as the recipient, “Find a withdrawal that did not arrive” on the Withdraw tab finds it and sends it on\./);
  assert.notEqual(CARD_CODE_NOTE, CODE_NOTE);
  // a withdrawal as another coin is not a held payout: `ran` is not told, and the note is the swap's own
  const swap = await withCodeNote({ kind: 'exit-and-call', to: TO }, async () => '0x6080', { note: CARD_CODE_NOTE, ran: (a) => ran.push(a) });
  assert.equal(swap.codeNote, SWAP_CODE_NOTE);
  assert.equal(ran.length, 1);
  // a `ran` that throws does not lose the note
  assert.equal((await withCodeNote(exit(), async () => '0x6080', { ran: () => { throw new Error('x'); } })).note, CODE_NOTE);
});
