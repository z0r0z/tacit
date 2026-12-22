// What deploying the snapshot takes, and the transaction data for it. It sends nothing and reads no network.
//   node build/starfish-docs-onchain/plan.mjs                       the chunk list with a gas estimate for each, and the total
//   node build/starfish-docs-onchain/plan.mjs wrapper 0xA,0xB,...   writes out/wrapper.creation.hex: the wrapper's creation code with its constructor
//                                                                    arguments (the chunks' addresses in order, and the page's keccak256)
// Deploy order: each chunk (out/chunkNN.initcode.hex, from `node build/starfish-docs-onchain/build.mjs --chunks`), then the wrapper.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './build.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');
const ARTIFACT = join(HERE, 'forge-out', 'StarfishDocs8244.sol', 'StarfishDocs8244.json');

// gas of a contract-creation transaction: 21,000 + calldata (4 per zero byte, 16 per other byte) + 32,000 for the create + 200 per byte of code kept
// + a little for the constructor's own copy (3 gas per word and memory). tacit.wei's own chunks cost about 5.4M each on mainnet by this count.
export function creationGas(initcode, kept) {
  let cd = 0;
  for (const b of initcode) cd += b === 0 ? 4 : 16;
  return 21000 + cd + 32000 + 200 * kept + 3 * Math.ceil(initcode.length / 32) + 2000;
}

export function wrapperData(chunks, pageHash, bytecode) {
  const word = (hex) => hex.replace(/^0x/, '').padStart(64, '0');
  for (const a of chunks) if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`not an address: ${a}`);
  if (new Set(chunks.map((a) => a.toLowerCase())).size !== chunks.length) throw new Error('the same chunk twice');
  // constructor(address[] chunks, bytes32 pageHash): head = offset of the array (0x40), the hash; tail = length, then the addresses
  const args = word('40') + word(pageHash) + word(chunks.length.toString(16)) + chunks.map(word).join('');
  return '0x' + bytecode.replace(/^0x/, '') + args.toLowerCase();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { manifest, plan } = build();
  if (process.argv[2] === 'wrapper') {
    const chunks = (process.argv[3] || '').split(',').filter(Boolean);
    if (chunks.length !== manifest.chunks.count) throw new Error(`the page has ${manifest.chunks.count} chunks; ${chunks.length} addresses given`);
    if (!existsSync(ARTIFACT)) throw new Error('compile the wrapper first: (cd build/starfish-docs-onchain && forge build --use <solc 0.8.37>)');
    const bytecode = JSON.parse(readFileSync(ARTIFACT, 'utf8')).bytecode.object;
    mkdirSync(OUT, { recursive: true });
    const data = wrapperData(chunks, manifest.keccak256, bytecode);
    writeFileSync(join(OUT, 'wrapper.creation.hex'), data);
    console.log(`${join(OUT, 'wrapper.creation.hex')}: ${(data.length - 2) / 2} bytes, constructor args for ${chunks.length} chunks and page hash ${manifest.keccak256}`);
  } else {
    let total = 0;
    console.log(`page: ${manifest.bytes} bytes, sha256 ${manifest.sha256}, keccak256 ${manifest.keccak256}`);
    for (const c of plan) {
      const g = creationGas(c.initcode, c.runtimeBytes);
      total += g;
      console.log(`chunk ${String(c.n).padStart(2, '0')}: ${c.payloadBytes} payload bytes, ${c.runtimeBytes} runtime, about ${(g / 1e6).toFixed(2)}M gas   out/chunk${String(c.n).padStart(2, '0')}.initcode.hex`);
    }
    // measured by the forge test on a local EVM: the constructor (its create, its code deposit and its read-back of every chunk) cost 647,040 gas for 4 chunks;
    // the transaction adds 21,000 and 16 gas a byte of the creation code and arguments (about 3.3 KB)
    const wrapper = 647040 + 21000 + 16 * 3400;
    console.log(`wrapper: about ${(wrapper / 1e6).toFixed(2)}M gas (its constructor reads every chunk back and hashes the page)`);
    console.log(`total: about ${((total + wrapper) / 1e6).toFixed(1)}M gas in ${manifest.chunks.count + 1} transactions. ETH = gas x the gas price of the day, e.g. at 1 gwei ${((total + wrapper) / 1e9).toFixed(4)} ETH.`);
  }
}
