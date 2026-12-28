// Run the classic Holdings renderer with a saved bridge and stubbed MARA replies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from './_jsdom.mjs';
import { IN_PREFIX, MINER_WAIT, TAC_ID, readBridges, liveLine } from '../dapp/bridge/track.js';

const classic = readFileSync(new URL('../dapp/tacit.js', import.meta.url), 'utf8');
const renderer = classic.slice(classic.indexOf('const _BURNDEP_STAGE_LABEL'), classic.indexOf('const BURNDEP_POLL_INTERVAL_MS'));
const rec = { id: 'aa:0', stage: 'burn-submitted', source: { assetId: TAC_ID, amount: '100000000' }, burn: { txid: 'ab'.repeat(32) } };

async function holdings(response, stage = rec.stage, name = 'mainnet') {
  const { window } = new JSDOM('<body></body>');
  const { document } = window;
  const calls = [];
  const ux = {
    list: () => [{ ...rec, stage }],
    slipstreamStatus: async id => {
      calls.push(id);
      if (response instanceof Error) throw response;
      return response;
    },
  };
  try {
    runInNewContext(renderer + '\n_renderHoldingsBurndepBridges(document.body);', {
      document, NET: { name }, WORKER_BASE: 'test', wallet: { pub: 'test' },
      CANONICAL_TAC_ASSET_ID_HEX: TAC_ID, _burndepUxSingleton: () => ux, _startBurndepAutoRefresh() {},
      bytesToHex: String, getAssetMeta: () => ({}), fmtAssetAmount: String, escapeHtml: String, shorten: String,
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [rec.burn.txid]);
    const row = document.querySelector('[data-burndep-row]');
    return {
      status: row.querySelector('[data-burndep-mara]').textContent,
      link: row.querySelector('a')?.getAttribute('href'), text: row.textContent,
      action: row.querySelector('button').dataset.burndepAct,
    };
  } finally { window.close(); }
}

test('classic distinguishes missing queue evidence from a failed lookup', async () => {
  for (const reply of [null, {}, { transaction: null }, { transaction: { position: {} } },
    { is_next_block: 'false', transaction: { position: -1 } }, { functional_rate: null, last_7d_odds: '<b>queued</b>' }]) {
    assert.equal((await holdings(reply)).status, 'MARA: queue status unknown');
  }
  assert.equal((await holdings({ functional_rate: '2' })).status, 'MARA: queue status unknown · 2.00 sat/vB');
  assert.equal((await holdings(new Error('offline'))).status, 'MARA status unavailable.');
});

test('classic preserves queue position zero and treats the next block as a target', async () => {
  assert.equal((await holdings({ transaction: { position: 0 } })).status, 'MARA: queue position 0');
  assert.match((await holdings({ transaction: { position: { block: 1 } } })).status, /queue position: block 1/);
  assert.match((await holdings({ is_next_block: true })).status, /targeting the next MARA block .*not guaranteed/);
});

test('classic shows recovery guidance even offline without replacing Refresh or adding a signing action', async () => {
  const row = await holdings(new Error('timeout'));
  assert.equal(row.link, '/bridge/');
  assert.match(row.text, /12 hours.*Move it back.*burn confirms first/);
  assert.equal(row.action, 'poll');
  assert.equal((await holdings({}, 'burn-signed')).link, undefined);
  assert.equal((await holdings({}, rec.stage, 'signet')).link, undefined);
});

test('the tracker explains the race only when the saved burn qualifies for Move it back', () => {
  const at = 1760000000000;
  const key = IN_PREFIX + '02' + 'ab'.repeat(32);
  const saved = JSON.stringify([{ ...rec, submittedAt: at, updatedAt: at + MINER_WAIT }]);
  const storage = { length: 1, key: () => key, getItem: k => k === key ? saved : null };
  for (const ms of [MINER_WAIT, MINER_WAIT + 1]) {
    const [row] = readBridges(storage, at + ms);
    assert.match(liveLine(row, null), /Waiting for Bitcoin confirmation/);
    assert.deepEqual(row.acts.map(a => a.kind), ms > MINER_WAIT ? ['reclaim'] : []);
    assert.equal(row.note.includes('burn confirms first'), ms > MINER_WAIT);
  }
});

test('the homepage distinguishes an unconfirmed submission from an unconfirmed burn', () => {
  const front = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
  const miner = front.slice(front.indexOf('const brMinerStuck ='), front.indexOf('const brMoveGone ='));
  const notes = front.slice(front.indexOf('function brNoteText('), front.indexOf('function brBtcTx('));
  const empty = () => '';
  const now = 1760000000000;
  const note = runInNewContext(miner + notes + '\nbrNoteText', {
    Date: { now: () => now }, BR_MINER_WAIT: MINER_WAIT,
    brArmedText: empty, brMoveText: empty, brTracedText: empty, brProofText: empty, brMinting: empty,
    brMintedText: empty, brMoveGone: empty, brMoveStuck: empty, brRecoverable: empty,
  });
  assert.match(note({ ...rec, stage: 'burn-signed', lastError: {}, errorCount: 3 }), /submission is unconfirmed/);
  assert.match(note({ ...rec, submittedAt: now - MINER_WAIT }), /Waiting for Bitcoin confirmation/);
  assert.match(note({ ...rec, submittedAt: now - MINER_WAIT - 1 }), /burn confirms first/);
});
