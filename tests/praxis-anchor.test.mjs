// The receipt list must start from Succinct's pinned phase2-17, not from whatever base a transcript names.
//
//   node tests/praxis-anchor.test.mjs
import assert from 'node:assert/strict';
import { brokenLink, BASE_INDEX, BASE_SHA256 } from '../dapp/praxis/receipt.js';

const h = (n) => n.toString(16).padStart(64, '0');
const chain = (base_index, base_sha256, n = 3) => {
  const receipts = []; let prev = base_sha256;
  for (let i = 1; i <= n; i++) { receipts.push({ index: base_index + i, prev_file_sha256: prev, file_sha256: h(i) }); prev = h(i); }
  return { base_index, base_sha256, receipts, head_index: base_index + n, head_sha256: prev };
};

assert.equal(brokenLink(chain(BASE_INDEX, BASE_SHA256)), -1, 'a chain from the pinned base links');
assert.equal(brokenLink(chain(BASE_INDEX, h(999))), 0, 'a chain on a base of its own does not');
assert.equal(brokenLink(chain(BASE_INDEX + 1, BASE_SHA256)), 0, 'nor one that names another base index');
const cut = chain(BASE_INDEX, BASE_SHA256); cut.receipts[1].prev_file_sha256 = h(7);
assert.equal(brokenLink(cut), 1, 'a broken link is still found');
console.log('praxis-anchor: ok');
