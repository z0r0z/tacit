#!/usr/bin/env node
// The /pq/ page's backup, made on a machine that need not be online: the same code (dapp/pq/core.js) and the same ML-DSA-44 bundle
// (dapp/vendor/tacit-mldsa.min.js) as the page, with no packages to install. It prints the 24 words and the values to register; send
// them from any wallet, or on Etherscan (the registry's Write Contract tab). Phrases are read from standard input, never from the
// command line (which shells keep in their history), and nothing is written to disk.
//
//   node tools/pq-offline.mjs new <account>            make a phrase from this machine's random source, and the values for it
//   node tools/pq-offline.mjs words <account>          the values for a phrase typed in (one made before, or by other means)
//   node tools/pq-offline.mjs change <account> <n>     change the key of an entry at rotation count n (entryOf(account).nonce):
//                                                      type its current phrase, then the new one (or add --new to make one)
// Options: --chain <id> (default 1), --typed (also print the EIP-712 message for registerFor, which an account with an EIP-7702
// delegation signs so the entry records that its key made it).
import { createInterface } from 'node:readline';
import { ml_dsa44, keccak_256, sha256 } from '../dapp/vendor/tacit-mldsa.min.js';
import { WORDS } from '../dapp/vendor/bip39-english.js';
import { makePqCore, REGISTRY, DEADLINE_SECONDS, ROTATION_DELAY } from '../dapp/pq/core.js';

const C = makePqCore({ ml_dsa44, keccak_256, sha256, words: WORDS });
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const has = (name) => { const i = argv.indexOf(name); if (i < 0) return false; argv.splice(i, 1); return true; };
const chainId = Number(flag('--chain') || 1);
const typed = has('--typed');
const makeNew = has('--new');
const [cmd, account, nonceArg] = argv;
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
const fail = (msg) => { process.stderr.write(`${msg}\n`); process.exit(1); };

if (!['new', 'words', 'change'].includes(cmd) || !C.isAddress(account) || !Number.isSafeInteger(chainId) || chainId < 1) {
  fail('usage: node tools/pq-offline.mjs new|words <account> | change <account> <n> [--new]   [--chain <id>] [--typed]');
}
const acct = C.checksum(account);

// Reads lines from standard input until they hold 24 words.
let lines = null;
async function readPhrase(prompt) {
  lines ||= createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
  process.stderr.write(`${prompt} (24 words, then Enter):\n`);
  const words = [];
  while (words.length < 24) {
    const { value, done } = await lines.next();
    if (done) break;
    words.push(...value.toLowerCase().split(/[^a-z]+/).filter(Boolean));
  }
  const E = C.phraseToEntropy(words.join(' '));
  if (!E) { const bad = C.unknownWords(words.join(' ')); fail(bad.length ? `not in the word list: ${bad.slice(0, 3).join(', ')}` : 'that is not a valid 24-word phrase'); }
  return E;
}
function printWords(E) {
  const w = C.entropyToPhrase(E);
  out('Write these 24 words down, in order. They are a backup, not a wallet: never type them into a wallet app.');
  for (let i = 0; i < 24; i += 6) out('  ' + w.slice(i, i + 6).map((x, k) => `${String(i + k + 1).padStart(2)}. ${x.padEnd(9)}`).join(' '));
  out('');
}

if (cmd === 'new' || cmd === 'words') {
  const E = cmd === 'new' ? C.freshEntropy() : await readPhrase('The phrase');
  if (cmd === 'new') printWords(E);
  const d = C.derive({ entropy: E, account: acct, chainId });
  E.fill(0);
  out(`account       ${acct}`);
  out(`chain         ${chainId}`);
  out(`registry      ${REGISTRY}`);
  out(`alg           ${d.alg} (0xd1, ML-DSA-44)`);
  out(`commitment    ${d.commitment}`);
  out(`rotationHash  ${d.rotationHash}`);
  out('');
  out('Send from the account itself, to the registry, with this data (register):');
  out(C.encRegister(d));
  if (typed) {
    const deadline = Math.floor(Date.now() / 1000) + DEADLINE_SECONDS;
    out('');
    out(`Or sign this EIP-712 message with the account's key within the hour, and anyone may send registerFor(${acct}, ${d.alg}, ${d.commitment}, ${d.rotationHash}, ${deadline}, signature):`);
    out(JSON.stringify(C.typedData({ account: acct, alg: d.alg, commitment: d.commitment, rotationHash: d.rotationHash, deadline, chainId })));
  }
} else {
  const n = Number(nonceArg);
  if (!Number.isSafeInteger(n) || n < 0) fail('change needs the entry\'s rotation count: entryOf(account).nonce');
  const now = await readPhrase('The backup\'s current phrase');
  const next = makeNew ? C.freshEntropy() : await readPhrase('The new phrase');
  if (makeNew) printWords(next);
  const r = C.rotation({ entropy: now, next, account: acct, nonce: n, chainId });
  now.fill(0); next.fill(0);
  if (r.current.commitment === r.commitment) fail('the new phrase is the one the backup has now');
  out(`account           ${acct}   (rotation count ${n}, chain ${chainId})`);
  out(`current key       ${r.current.commitment}   (entryOf(account).commitment must be this)`);
  out(`current rotation  ${r.current.rotationHash}   (entryOf(account).rotationHash must be this)`);
  out(`new commitment    ${r.commitment}`);
  out(`next rotation     ${r.nextRotationHash}`);
  out('');
  out(`1. Now: from any account, send to the registry seal(${r.seal}):`);
  out(C.encSeal(r.seal));
  out('');
  out(`2. ${ROTATION_DELAY / 86400} days after the seal lands, check this call with eth_call first (a reveal that reverts still makes`);
  out('   the secret public), then send it from any account: rotate(account, alg, commitment, nextRotationHash, secret):');
  out(C.encRotate(r));
}
process.exit(0);
