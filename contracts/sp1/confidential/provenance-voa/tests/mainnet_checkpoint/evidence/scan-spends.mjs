import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { parseBlock, parseHeader, makeEsplora } =
  await import(pathToFileURL(path.join(
    process.env.REPO,
    'worker-relay/src/lib/btc-pool-chain.js'
  )).href);

const root = process.env.INPUT;
const txid = 'c80e3645d7630e2ef3e51a6ca60d31b83d59d3eb4e33c38464fb0763c1dc74ab';
const vout = 1;
const first = 977581;
const last = 977609;
const anchor = '00000000000000000001b73a5a2490567c8470294263e2f64838e477e803f1c9';

const headers = fs.readFileSync(
  path.join(root,'headers.bin')
);

const dir = path.join(root,'spend-scan');
fs.mkdirSync(dir,{recursive:true});

const api = makeEsplora([
  'https://blockstream.info/api',
  'https://mempool.space/api'
], {
  timeoutMs:90000,
  gapMs:500,
  maxInflight:1,
  log:console.log
});

const spends = [];
const scanned = [];
let checked = 0;

async function download(hash) {
  for(let i=0;i<8;i++) {
    try {
      return Buffer.from(await api.rawBlock(hash));
    } catch(e) {
      console.log(`RETRY ${i+1}/8 ${e.message}`);

      if(i===7) throw e;

      await new Promise(r=>setTimeout(r,Math.max(
        e.restMs || 0,
        Math.min(300000,20000*2**i)
      )));
    }
  }
}

console.log('BLOCK_PARSER_LOADED');

for(let h=first;h<=last;h++) {
  const offset=(h-948242)*80;
  const header=headers.subarray(offset,offset+80);
  const hash=parseHeader(header).hash;

  const cached=path.join(root,'blocks',`${h}.raw`);
  const dest=path.join(dir,`${h}.raw`);

  const raw=fs.existsSync(cached)
    ? fs.readFileSync(cached)
    : fs.existsSync(dest)
      ? fs.readFileSync(dest)
      : await download(hash);

  if(!raw.subarray(0,80).equals(header))
    throw new Error(`Header mismatch ${h}`);

  const block=parseBlock(raw,hash);

  if(h===first && !block.txs.some(t=>
    t.txid===txid && t.vout.length>vout))
    throw new Error('Candidate missing');

  for(const tx of block.txs) {
    for(const [vin,input] of tx.vin.entries()) {
      if(input.txid===txid && input.vout===vout)
        spends.push({height:h,txid:tx.txid,vin});
    }

    checked++;
  }

  if(!fs.existsSync(dest)) {
    fs.writeFileSync(`${dest}.part`,raw);
    fs.renameSync(`${dest}.part`,dest);
  }

  scanned.push({
    height:h,
    hash,
    transactions:block.txs.length
  });

  console.log(`HEIGHT=${h} SCANNED=${scanned.length}/29`);
}

if(scanned.length!==29)
  throw new Error('Incomplete spend scan');

if(scanned.at(-1).hash!==anchor)
  throw new Error('Terminal anchor mismatch');

const report={
  candidate:`${txid}:${vout}`,
  first_height:first,
  terminal_height:last,
  terminal_hash:anchor,
  blocks:scanned,
  transactions_checked:checked,
  spends
};

const reportPath=path.join(dir,'report.json');

fs.writeFileSync(
  `${reportPath}.part`,
  JSON.stringify(report,null,2)+'\n'
);

fs.renameSync(`${reportPath}.part`,reportPath);

console.log(`BLOCKS_SCANNED=${scanned.length}`);
console.log(`TRANSACTIONS_CHECKED=${checked}`);
console.log(`SPENDS_FOUND=${spends.length}`);
console.log(JSON.stringify(spends));
console.log('TERMINAL_ANCHOR_OK');
console.log('SPEND_SCAN_COMPLETE');
