// Prerenders dapp/crowd/ from public records, so the page asks nobody for them:
//   code            the repository's contributors on GitHub (through `gh`), their avatars saved beside the page
//   swarm           every address ever in the prover feeds' daily credits (pool, board, salt, help desk)
//   ceremonies      Tacit Praxis from its transcript; the finalized Groth16 ceremonies from the records in each final key's chain
//   task masters    addresses with a credited task step
//   TAC holders     how many wallets hold TAC on each chain
//   card.png        the image a posted link shows, with the tally
//   NFTs            the owner of every zOrg and Zombi, read from Ethereum
// The short lists go into index.html between its markers; the long ones are pages of their own under lists/, which app.js draws into the
// page when opened. Run it, then `npm run build`, and commit dapp/crowd/.
//
//   node tools/crowd-snapshot.mjs                 everything but the finalized ceremonies (they no longer change)
//   node tools/crowd-snapshot.mjs --closed        those too (many pages of records: a few minutes)
//   ATT_DIR=<dir> …--closed                              keeps the records there and reads them again from it
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { helpdeskCredits } from './crowd-helpdesk.mjs';
import { makeNftHoldings } from '../worker/src/nft-holdings.js';

const REPO = 'z0r0z/tacit';
const AUTOMATED = new Set(['codex', 'claude']);      // accounts GitHub calls users that are tools; its own bots are left out by their type
const API = 'https://api.tacit.finance', POINTS = 'https://tacit-points.onrender.com';
const PRAXIS = 'https://tacit-praxis-ceremony.onrender.com/api/transcript';
const ROUTESCAN = 'https://api.routescan.io/v2/network/mainnet/evm/1/etherscan/api';
const GATEWAY = 'https://ipfs.filebase.io/ipfs';
const MIXER_BUNDLE = 'bafybeidq2ahzte4sfiqjsmhqta62ufenpppzpch5ppry55tzxzlvltxy2u';
const CIRCUITS = {
  amm: ['5a67cdcc9e432d8474147a212dabf35e65425522bac111f8a1805d9386afb701', '005a38bfe8acc4d644e600aa91d08e08dba87170f87279bfb5b087230a4399b1', '2d9db81d741e59d65e1b52ac3d37c5da521ef8c3728e9cd715c9a8a45bd495f4'],
  evm: ['b0a246d1790151c722e42ccfa89450cb96c7f5a9f4b70a2162b7d9fc79b6ddb3'],
};
const RPCS = ['https://eth-mainnet.public.blastapi.io', 'https://ethereum-json-rpc.stakely.io', 'https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'];

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'dapp', 'crowd');
const PAGE = join(DIR, 'index.html');
const CLOSED = process.argv.includes('--closed');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n) => Math.round(n).toLocaleString('en-US');
const count = (n, word, many = `${word}s`) => `${num(n)} ${n === 1 ? word : many}`;
const sha8 = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 8);
const isAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(String(s ?? ''));
const short = (s) => `${s.slice(0, 6)}…${s.slice(-4)}`;
const scan = (a, text = short(a)) => `<a href="https://etherscan.io/address/${a}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const day = new Date().toISOString().slice(0, 10);
// the whole crowd: each Ethereum address once across every list, and each other name a list knows someone by
const addresses = new Set(), others = new Set();
const NOBODY = new Set(['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead']);
const joins = (a) => { const k = String(a).toLowerCase(); if (!NOBODY.has(k)) addresses.add(k); };

async function getJson(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await sleep(2000 * i);
    }
  }
}

// a name someone gave themselves, fit to print: one line, no direction or control marks, no links, no slurs, not too long; '' when it is no name
const UNFIT = /https?:|www\.|t\.me\/|nigg|fagg|kike|retard|cunt|rapist|hitler|porn/i;
function cleanName(s) {
  const n = String(s ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
  if (!n || /^(anon|anonymous|a browser)$/i.test(n) || /^<[^>]*>$/.test(n) || UNFIT.test(n)) return '';
  if (/^(bc1|tb1)[0-9a-z]{20,}$/i.test(n) || /^(0x)?[0-9a-fA-F]{40,}$/.test(n)) return short(n);
  return [...n].length > 28 ? `${[...n].slice(0, 27).join('')}…` : n;
}

// ── the page's marked blocks ──
let page = readFileSync(PAGE, 'utf8');
const blockRe = (name) => new RegExp(`^([ \\t]*)(<!-- ${name}:begin -->)[\\s\\S]*?<!-- ${name}:end -->`, 'm');
function put(name, body) {
  if (!blockRe(name).test(page)) throw new Error(`index.html has no ${name} markers`);
  page = page.replace(blockRe(name), (m, ind, begin) => `${ind}${begin}\n${body.replace(/^/gm, ind)}\n${ind}<!-- ${name}:end -->`);
}

// ── a long list: a page of its own, and the fold in index.html that draws it ──
const LIST_STYLE = `body{margin:0;padding:24px 16px;background:#e6e6e4;color:#17181b;font:13px/1.9 ui-monospace,Menlo,monospace}main{max-width:1080px;margin:0 auto}a{color:inherit}
.rows{list-style:none;margin:0;padding:0}.rows li{display:flex;gap:10px;align-items:baseline;border-top:1px solid rgba(128,128,128,.25)}.rows span{overflow-wrap:anywhere;min-width:0;opacity:.7}
.cells{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr))}.names{overflow-wrap:anywhere}
@media (prefers-color-scheme:dark){body{background:#131417;color:#e4e4e1}}`;
mkdirSync(join(DIR, 'lists'), { recursive: true });
function list(file, title, body) {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>tacit ${title}</title>
<style>${LIST_STYLE}</style>
</head>
<body>
<main>
<p><a href="/crowd/">← tacit crowd</a> · ${esc(title)}</p>
<div class="list">
${body}
</div>
</main>
</body>
</html>
`;
  writeFileSync(join(DIR, 'lists', `${file}.html`), html);
  return `/crowd/lists/${file}.html?v=${sha8(html)}`;
}
const fold = (href, label) => `<details class="fold" data-list="${href}"><summary>${label}</summary><div class="fold-body"><a href="${href}">Open the list</a></div></details>`;
// many names as running text, in pieces the browser can leave unlaid until they are scrolled to
const chunked = (items, size, open, close, sep) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(`${open}${items.slice(i, i + size).join(sep)}${close}`);
  return out.join('\n');
};

// ── code ──
async function code() {
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  const people = gh('api', `repos/${REPO}/contributors?per_page=100`, '--paginate', '--jq', '.[] | {login, id, type, contributions} | @json')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((c) => c.type === 'User' && !AUTOMATED.has(c.login) && /^[A-Za-z0-9-]+$/.test(c.login) && Number.isInteger(c.id))
    .sort((a, b) => b.contributions - a.contributions || a.login.localeCompare(b.login));
  if (!people.length) throw new Error('GitHub returned no contributors');
  const merged = {};
  for (const p of JSON.parse(gh('pr', 'list', '-R', REPO, '--state', 'merged', '--limit', '5000', '--json', 'author'))) if (p.author?.login) merged[p.author.login] = (merged[p.author.login] || 0) + 1;
  mkdirSync(join(DIR, 'avatars'), { recursive: true });
  const kept = new Set(), cards = [];
  for (const [i, c] of people.entries()) {
    others.add(`github:${c.login}`);
    const user = JSON.parse(gh('api', `users/${c.login}`));
    const res = await fetch(`https://avatars.githubusercontent.com/u/${c.id}?s=192&v=4`);
    if (!res.ok) throw new Error(`avatar of ${c.login}: ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const ext = bytes.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : bytes.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpg' : null;
    if (!ext) throw new Error(`avatar of ${c.login} is neither PNG nor JPEG`);
    const file = `${c.login}.${ext}`;
    writeFileSync(join(DIR, 'avatars', file), bytes);
    kept.add(file);
    const name = (user.name || '').trim(), bio = (user.bio || '').replace(/\S+@\S+\.\S+/g, '').replace(/\s+/g, ' ').trim();      // a profile's own line, without any mail address in it
    cards.push(`<li><a href="https://github.com/${c.login}" target="_blank" rel="noopener noreferrer">
  <img src="/crowd/avatars/${file}?v=${sha8(bytes)}" alt="" width="72" height="72"${i > 3 ? ' loading="lazy"' : ''} decoding="async">
  <span class="who"><b>@${c.login}</b>${name && name.toLowerCase() !== c.login.toLowerCase() ? `<span class="name">${esc(name)}</span>` : ''}</span>${bio ? `\n  <span class="bio">${esc(bio)}</span>` : ''}
  <span class="did"><span>${count(c.contributions, 'commit')}</span>${merged[c.login] ? `<span>${count(merged[c.login], 'merged PR')}</span>` : ''}</span>
</a></li>`);
  }
  for (const f of readdirSync(join(DIR, 'avatars'))) if (!kept.has(f)) unlinkSync(join(DIR, 'avatars', f));
  put('people', `<ul class="people" data-n="${people.length}">\n${cards.join('\n').replace(/^/gm, '  ')}\n</ul>`);
  console.log(`code: ${people.length} contributors`);
}

// ── swarm ──
async function swarm() {
  const feeds = [`${API}/prover/pool/credits`, `${API}/prover/board/credits`, `${API}/prover/salt/credits`];
  const today = Math.floor(Date.now() / 86400000), points = new Map();
  // the feeds keep a day for 40 days: points are those days', and whoever is on the list already stays on it
  for (const a of readFileSync(join(DIR, 'lists', 'swarm.html'), 'utf8').match(/0x[0-9a-f]{40}/g) ?? []) points.set(a, 0);
  for (const url of feeds) {
    for (let d = today; d > today - 40; d--) {
      // a feed may answer 400 past its last day: that is the end of its records (any other failure still stops the run)
      let j;
      try { j = await getJson(`${url}?day=${d}`); } catch (e) { if (/HTTP 400\b/.test(e.message)) break; throw e; }
      for (const m of j.miners ?? []) { const a = String(m.miner).toLowerCase(); if (isAddress(a)) points.set(a, (points.get(a) || 0) + (Number(m.points) || 0)); }
      await sleep(200);
    }
  }
  for (const [a, n] of await helpdeskCredits(today)) points.set(a, (points.get(a) || 0) + n);
  const all = [...points].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!all[0]?.[1]) throw new Error('no provers in any feed');
  for (const [a] of all) joins(a);
  const href = list('swarm', 'prover swarm', chunked(all.map(([a]) => `<li>${scan(a)}</li>`), 400, '<ul class="cells">', '</ul>', ''));
  put('swarm', `<p class="line" data-n="${all.length}">${count(all.length, 'address', 'addresses')} proving, grinding vanity-address salts and running the <a href="/help/" title="Machines the community runs answer questions from the docs and review code">help desk</a>. Points are from the last 40 days. <a href="https://github.com/src-company/tacit/blob/main/helpdesk/README.md" target="_blank" rel="noopener noreferrer">How it works →</a></p>
<ol class="top-list swarm">
${all.slice(0, 24).map(([a, p]) => `  <li>${scan(a)}<span>${num(p)} pts</span></li>`).join('\n')}
</ol>
${fold(href, `All ${num(all.length)}`)}`);
  console.log(`swarm: ${all.length} addresses`);
}

// ── Tacit Praxis ──
async function praxis() {
  let t = await getJson(PRAXIS).catch(() => null);
  if (!t?.receipts?.length) t = JSON.parse(readFileSync(join(ROOT, 'dapp', 'praxis', 'transcript.json'), 'utf8'));
  const who = new Map();
  for (const r of t.receipts) {
    const handle = String(r.handle ?? '').trim(), addr = isAddress(handle) ? handle : isAddress(r.name) ? r.name : null;
    const name = r.name === 'tacit-prover' || isAddress(r.name) ? '' : cleanName(r.name);
    const x = /^@[A-Za-z0-9_]{1,15}$/.test(handle) ? handle.slice(1) : null;
    const key = (addr || x || name).toLowerCase();
    if (!key || name === 'Tacit browser check') continue;
    const e = who.get(key) || { addr, x, name: '', n: 0 };
    e.n++;
    if (name) e.name = name;
    who.set(key, e);
    if (addr) joins(addr); else others.add(`praxis:${key}`);
  }
  const chips = [...who.values()].map((e) => {
    const text = `${esc(e.name || (e.addr ? short(e.addr) : `@${e.x}`))}${e.n > 1 ? ` <i>×${e.n}</i>` : ''}`;
    return `<li>${e.addr ? scan(e.addr, text) : e.x ? `<a href="https://x.com/${e.x}" target="_blank" rel="noopener noreferrer">${text}</a>` : `<span>${text}</span>`}</li>`;
  });
  put('praxis', `<p class="line" data-n="${t.receipts.length}">${count(t.receipts.length, 'contribution')}.</p>
<ul class="chips">
${chips.map((c) => `  ${c}`).join('\n')}
</ul>`);
  console.log(`praxis: ${t.receipts.length} contributions, ${who.size} listed`);
}

// ── the finalized ceremonies ──
async function cached(file, make) {
  const path = process.env.ATT_DIR ? join(process.env.ATT_DIR, file) : null;
  if (path && existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  const v = await make();
  if (path) writeFileSync(path, JSON.stringify(v));
  return v;
}
async function records(hash) {
  const rows = [];
  for (let cursor = ''; ;) {
    const j = await getJson(`${API}/ceremony/${hash}/attestations?limit=800&cursor=${encodeURIComponent(cursor)}`);
    rows.push(...j.attestations);
    if (j.list_complete || !j.cursor) return rows;
    cursor = j.cursor;
  }
}
// The records behind a final key: from `head` back through each one's previous key. The store also holds records no chain includes; where a link
// of the chain itself is missing from it, the walk goes on from the longest chain that starts one place earlier.
function chainOf(rows, head) {
  const by = new Map(rows.filter((r) => r.cid).map((r) => [r.cid, r]));
  const walk = (from) => { const out = [], seen = new Set(); for (let c = from; by.has(c) && !seen.has(c); c = by.get(c).prev_cid) { seen.add(c); out.push(by.get(c)); } return out; };
  const chain = walk(head);
  while (chain.length && chain.at(-1).index > 0) {
    let best = [];
    for (let at = chain.at(-1).index - 1; at >= 0 && !best.length; at--) for (const r of rows) if (r.index === at) { const w = walk(r.cid); if (w.length > best.length) best = w; }
    if (!best.length) break;
    chain.push(...best);
  }
  return chain.reverse().filter((r) => r.index > 0 && !r.is_beacon);
}
// one entry a key, in the order first seen, under the last name it gave
function byKey(chains) {
  const who = new Map();
  for (const r of chains.flat().sort((a, b) => a.contributed_at - b.contributed_at)) {
    const key = r.contributor_pubkey || '';
    if (!key) continue;
    const e = who.get(key) || '';
    who.set(key, cleanName(r.contributor_name) || e);
  }
  return [...who].map(([key, name]) => name || short(key));
}
const names = (items) => chunked(items.map(esc), 300, '<p class="names">', '</p>', ' · ');

async function closed() {
  const chains = {};
  for (const [set, hashes] of Object.entries(CIRCUITS)) {
    chains[set] = [];
    for (const hash of hashes) {
      const st = await getJson(`${API}/ceremony/${hash}`);
      const rows = await cached(`att-${hash.slice(0, 8)}.json`, () => records(hash));
      chains[set].push(chainOf(rows, (st.state || st).head_cid));
    }
  }
  const mixer = (await cached('att-mixer.json', () => getJson(`${GATEWAY}/${MIXER_BUNDLE}/attestations.json`))).attestations;
  // (the mixer has no coordinator head: its final chain ends at the beacon the bundle records)
  const beacon = mixer.find((r) => r.is_beacon);
  if (!beacon) throw new Error('the mixer records hold no beacon');
  const mixerChain = chainOf(mixer, beacon.cid);
  const mixerNames = [...new Set(mixerChain.map((r) => cleanName(r.contributor_name)).filter(Boolean))];
  const sum = (set) => chains[set].reduce((n, c) => n + c.length, 0);
  const amm = byKey(chains.amm), evm = byKey(chains.evm.map((c) => c.map((r) => ({ ...r, contributor_pubkey: r.contributor_pubkey || r.contribution_hash }))));
  // (a record without a key is listed by its contribution)
  const total = sum('amm') + sum('evm') + mixerChain.length;
  if (!sum('amm') || !sum('evm') || !mixerChain.length) throw new Error('a ceremony came back empty');
  const row = (title, line, file, items, label) => `<div class="cer">
  <h3>${title}</h3>
  <p class="line">${line}</p>
  ${fold(list(file, title.toLowerCase(), names(items)), label)}
</div>`;
  const keys = byKey([...chains.amm, ...chains.evm]).length;
  put('closed', `<div class="closed" data-n="${total}" data-ids="${keys + mixerNames.length}">
${[
    row('EVM pool ceremony', `${count(sum('evm'), 'contribution')} · ${count(evm.length, 'key')}`, 'evm-pool', evm, `All ${num(evm.length)}`),
    row('AMM ceremony', `${count(sum('amm'), 'contribution')} · ${count(amm.length, 'key')}`, 'amm', amm, `All ${num(amm.length)}`),
    row('Mixer ceremony', `${count(mixerChain.length, 'contribution')} · ${count(mixerNames.length, 'name')}`, 'mixer', mixerNames, `All ${num(mixerNames.length)}`),
  ].join('\n').replace(/^/gm, '  ')}
</div>`);
  console.log(`closed ceremonies: amm ${sum('amm')} (${amm.length} keys), evm ${sum('evm')}, mixer ${mixerChain.length} (${mixerNames.length} names)`);
}

// ── task masters ──
async function masters() {
  const j = await getJson(`${POINTS}/tasks`);
  const who = new Map();
  for (const c of j.claims || []) {
    const a = String(c.address).toLowerCase();
    if (c.state !== 'credited' || !isAddress(a)) continue;
    const e = who.get(a) || { steps: 0, jobs: new Set(), wei: 0n };
    e.steps++; e.jobs.add(c.job); e.wei += BigInt(c.wei);
    who.set(a, e);
  }
  const all = [...who].sort((a, b) => (b[1].wei > a[1].wei ? 1 : b[1].wei < a[1].wei ? -1 : a[0].localeCompare(b[0])));
  for (const [a] of all) joins(a);
  put('masters', `<ol class="top-list masters" data-n="${all.length}">
${all.map(([a, e]) => `  <li>${scan(a)}<span>${count(e.steps, 'step')} · ${num(Number(e.wei / 10n ** 15n) / 1000)} TAC</span></li>`).join('\n')}
</ol>`);
  console.log(`task masters: ${all.length}`);
}

// ── TAC holders ──
// Ethereum: the token's holders as Blockscout lists them (each joins the crowd once). Bitcoin: tacit-api's count for the asset, which is every
// wallet that has ever received TAC, so it is worded as that. Private balances cannot be seen on either chain.
async function routescanEthHolders(token) {
  const all = [];
  for (let page = 1; ; page++) {
    const q = new URLSearchParams({ module: 'token', action: 'tokenholderlist', contractaddress: token, page: String(page), offset: '1000' });
    const j = await getJson(`${ROUTESCAN}?${q}`, 5);
    if (String(j.status) !== '1' || !Array.isArray(j.result)) throw new Error(`Routescan tokenholderlist: ${j.message || 'invalid response'}`);
    all.push(...j.result);
    if (j.result.length < 1000) break;
    await sleep(250);
  }
  const holders = [...new Set(all.map((h) => String(h.TokenHolderAddress || '').toLowerCase()).filter(isAddress))];
  const contracts = new Set();
  for (let start = 0; start < holders.length; start += 250) {
    const batch = holders.slice(start, start + 250);
    let last;
    for (const rpc of RPCS) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const r = await fetch(rpc, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(batch.map((address, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'eth_getCode', params: [address, 'latest'] }))),
            signal: AbortSignal.timeout(120000),
          });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const answers = await r.json();
          // a busy node refuses single answers inside a good reply: those are asked again, never taken for contracts
          if (!Array.isArray(answers) || answers.length !== batch.length || answers.some((a) => typeof a.result !== 'string')) throw new Error('incomplete eth_getCode batch');
          for (const answer of answers) {
            const code = String(answer.result || '').toLowerCase();
            // EIP-7702 delegated accounts have code but remain wallets, as Blockscout's proxy_type=eip7702 does.
            if (code !== '0x' && !code.startsWith('0xef0100')) contracts.add(batch[answer.id - 1]);
          }
          last = null;
          break;
        } catch (e) {
          last = e;
          if (attempt < 3) await sleep(1000 * attempt);
        }
      }
      if (!last) break;
    }
    if (last) throw new Error(`Routescan holder code lookup: ${last.message}`);
    await sleep(250);
  }
  for (const address of holders) if (!contracts.has(address)) joins(address);
  return holders.length;
}

async function holders() {
  const token = /export const TAC = '(0x[0-9a-fA-F]{40})'/.exec(readFileSync(join(ROOT, 'dapp', 'gas-relay.js'), 'utf8'))?.[1];
  const asset = /CANONICAL_TAC_ASSET_ID_HEX = '([0-9a-f]{64})'/.exec(readFileSync(join(ROOT, 'worker', 'src', 'index.js'), 'utf8'))?.[1];
  if (!token || !asset) throw new Error('the TAC token or asset id was not found in the source');
  const base = `https://eth.blockscout.com/api/v2/tokens/${token}`;
  let eth;
  try {
    eth = Number((await getJson(base)).holders_count);
    for (let next = {}; next; ) {
      const j = await getJson(`${base}/holders?${new URLSearchParams(next)}`, 5);
      for (const h of j.items) if (!h.address.is_contract || h.address.proxy_type === 'eip7702') joins(h.address.hash);
      next = j.next_page_params;
      await sleep(400);
    }
  } catch (e) {
    console.warn(`Blockscout TAC holders unavailable (${e.message}); using Routescan`);
    eth = await routescanEthHolders(token);
  }
  const btc = Number((await getJson(`${API}/assets/${asset}?network=mainnet`)).holder_count);
  if (!eth || !btc) throw new Error('a TAC holder count came back empty');
  const icon = `/tac-logo-200.png?v=${sha8(readFileSync(join(ROOT, 'dapp', 'tac-logo-200.png')))}`;
  const out = (href, text) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${text} ↗</a>`;
  put('holders', `<div class="dao" data-n="${eth + btc}" data-btc="${btc}">
  <div class="chain"><img src="${icon}" alt="" width="52" height="52" loading="lazy" decoding="async">
    <p><b>${num(eth)}</b><span>TAC wallets on Ethereum</span></p>
    <p class="links">${out(`https://etherscan.io/token/${token}`, 'Etherscan')}</p></div>
  <div class="chain"><img src="${icon}" alt="" width="52" height="52" loading="lazy" decoding="async">
    <p><b>${num(btc)}</b><span>TAC wallets on Bitcoin</span></p>
    <p class="links">${out(`https://tacitscan.io/assets/${asset}`, 'tacitscan')}${out(`https://uniscan.cc/tacit/${asset}`, 'Uniscan')}</p></div>
</div>`);
  console.log(`TAC: ${eth} Ethereum holders, ${btc} Bitcoin wallets ever`);
}

// ── NFTs ──
async function nfts() {
  const rpc = async (method, params) => {
    let err;
    for (const url of RPCS) {
      try {
        const j = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(60000) })).json();
        if (j.error) throw new Error(j.error.message);
        return j.result;
      } catch (e) { err = e; }
    }
    throw err;
  };
  const ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1';
  const sets = [
    { key: 'zorgz', address: '0x00000000008835cef3e0d2333695f288ee6b63a6', ids: [0, 9999], noRarity: true },
    { key: 'zombi', address: ZOMBI, ids: [1, 10000], noRarity: true },
    { key: 'zorgified', address: ZOMBI, ids: [1000000, 1009999], noRarity: true },
  ];
  // the owner index tacit-api keeps, run once from nothing: every id's owner at one block
  const kv = new Map();
  await makeNftHoldings({ kv: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v) }, rpc, sets, log: () => {} }).tick();
  const held = (key) => { const st = JSON.parse(kv.get(`nft:${key}`) || 'null'); if (!st || !Object.keys(st.owners).length) throw new Error(`no ${key} owners read`); return st; };
  // a few cards' pictures for each collection's box: zOrgz as their contract draws them (tokenURI), Zombis as Project Zombi's page has them
  const picture = (src, alt) => `<img src="${src}" alt="${alt}" title="${alt}" width="72" height="72" loading="lazy" decoding="async">`;
  mkdirSync(join(DIR, 'art'), { recursive: true });
  const zorgArt = [];
  for (const id of [42, 7, 1337, 2500, 100]) {
    const out = await rpc('eth_call', [{ to: sets[0].address, data: `0xc87b56dd${id.toString(16).padStart(64, '0')}` }, 'latest']);
    const bytes = Buffer.from(out.slice(2), 'hex');
    const uri = bytes.subarray(64, 64 + Number(BigInt(`0x${bytes.subarray(32, 64).toString('hex')}`))).toString('utf8');
    const meta = JSON.parse(uri.startsWith('data:application/json;base64,') ? Buffer.from(uri.slice(29), 'base64').toString('utf8') : decodeURIComponent(uri.slice(uri.indexOf(',') + 1)));
    const m = /^data:image\/svg\+xml(;base64)?,(.*)$/s.exec(meta.image || '');
    if (!m) throw new Error(`zOrg #${id} has no SVG picture`);
    const svg = m[1] ? Buffer.from(m[2], 'base64').toString('utf8') : decodeURIComponent(m[2]);
    // kept as a file of this site, so nothing in it may run or reach out
    if (/<script|<foreignObject|\son\w+\s*=|javascript:|@import|(?:href|src)\s*=\s*["'](?!#|data:image\/)/i.test(svg)) throw new Error(`zOrg #${id}: not a plain picture`);
    writeFileSync(join(DIR, 'art', `zorg-${id}.svg`), svg);
    zorgArt.push(picture(`/crowd/art/zorg-${id}.svg?v=${sha8(svg)}`, `zOrg #${id}`));
  }
  const zombiArt = [['era-1', 'Zombi #1'], ['era-500', 'Zombi #500'], ['era-2500', 'Zombi #2500'], ['era-7777', 'Zombi #7777'], ['zorg-14', 'Zorgified #14']]
    .map(([f, alt]) => picture(`/zombi/assets/nft/${f}.png?v=${sha8(readFileSync(join(ROOT, 'dapp', 'zombi', 'assets', 'nft', `${f}.png`)))}`, alt));
  const collection = (file, title, groups, art, note = '') => {
    const who = new Map();
    let cards = 0;
    for (const [key, tag] of groups) for (const [id, owner] of Object.entries(held(key).owners)) {
      const n = Number(id);
      if (!who.has(owner)) who.set(owner, []);
      who.get(owner).push({ tag, n: key === 'zorgified' ? n - 1000000 : n });
      cards++;
    }
    const all = [...who].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    const rows = all.map(([a, ids]) => `<li>${scan(a)}<b>${ids.length}</b><span>${ids.sort((x, y) => x.tag.localeCompare(y.tag) || x.n - y.n).map((i) => `${i.tag}#${i.n}`).join(' ')}</span></li>`);
    const href = list(file, title, chunked(rows, 200, '<ul class="rows">', '</ul>', '\n'));
    return { html: `<div class="cer">\n  <h3>${title}</h3>\n  <div class="art">${art.join('')}</div>\n  <p class="line">${count(cards, 'card')} held by ${count(all.length, 'address', 'addresses')}.${groups.length > 1 ? ' Z marks a Zorgified Zombi.' : ''}</p>${note ? `\n  <p class="note">${note}</p>` : ''}\n  ${fold(href, `All ${num(cards)}, by owner`)}\n</div>`, owners: all.map(([a]) => a) };
  };
  const zorgz = collection('zorgz', 'zOrgz', [['zorgz', '']], zorgArt);
  const zombi = collection('zombi', 'Zombi', [['zombi', ''], ['zorgified', 'Z']], zombiArt,
    'Minted with a signed statement of support for our recovery fork research and plan. <a href="/zombi/">Project Zombi →</a>');
  const owners = new Set([...zorgz.owners, ...zombi.owners].filter((a) => !NOBODY.has(a)));
  for (const a of owners) joins(a);
  put('nfts', `<div class="closed" data-n="${owners.size}">\n${[zorgz.html, zombi.html].join('\n').replace(/^/gm, '  ')}\n</div>`);
  console.log(`nfts: ${zorgz.owners.length} of zOrgz, ${zombi.owners.length} of Zombi, ${owners.size} in all`);
}

await code();
await swarm();
await praxis();
if (CLOSED || !/data-ids=/.test(blockRe('closed').exec(page)?.[0] || '')) await closed();
await masters();
await holders();
await nfts();

const attr = (name, key = 'n') => Number(new RegExp(`data-${key}="(\\d+)"`).exec(blockRe(name).exec(page)[0])[1]);
const crowd = addresses.size + others.size + attr('closed', 'ids') + attr('holders', 'btc');
const tile = (href, n, words) => `<a href="#${href}"><b>${num(n)}</b><span>${words}</span></a>`;
put('totals', `<p class="tally"><b>${num(crowd)}</b><span>in the crowd</span></p>
<div class="tiles">
  ${tile('code', attr('people'), 'code contributors')}
  ${tile('swarm', attr('swarm'), 'in the swarm')}
  ${tile('ceremonies', attr('praxis') + attr('closed'), 'ceremony contributions')}
  ${tile('holders', attr('holders'), 'TAC wallets')}
  ${tile('nfts', attr('nfts'), 'NFT wearers')}
  ${tile('build', attr('masters'), 'task masters')}
</div>`);
put('updated', `<p class="updated">Updated <time datetime="${day}">${day}</time></p>`);
console.log(`crowd: ${crowd} (${addresses.size} addresses, ${others.size} other, ${attr('closed', 'ids')} ceremony keys and names)`);
// ── the share image ──
// card.png is what a link to the page shows when it is posted: the same tally, with some of the faces. Drawn in a browser (playwright-core,
// or the one PLAYWRIGHT names); without one the image there is kept, and the run says so.
async function card(crowd) {
  let chromium;
  try { ({ chromium } = await import(process.env.PLAYWRIGHT ? join(process.env.PLAYWRIGHT, 'index.mjs') : 'playwright-core')); }
  catch { console.log('card: no playwright-core here; the share image is unchanged (set PLAYWRIGHT to redraw it)'); return; }
  const data = (path, type) => `data:${type};base64,${readFileSync(path).toString('base64')}`;
  const font = (family, style, weight, file) => `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};src:url('${data(join(ROOT, 'dapp', 'fonts', file), 'font/woff2')}')}`;
  const files = (dir, re) => readdirSync(dir).filter((f) => re.test(f)).sort().map((f) => join(dir, f));
  const type = (f) => (f.endsWith('.svg') ? 'image/svg+xml' : f.endsWith('.jpg') ? 'image/jpeg' : 'image/png');
  const faces = [
    ...files(join(DIR, 'avatars'), /\.(png|jpg)$/).map((f) => ({ f, round: true })),
    ...[42, 7, 1337].map((id) => ({ f: join(DIR, 'art', `zorg-${id}.svg`) })),
    ...['era-1', 'era-500', 'zorg-14'].map((n) => ({ f: join(ROOT, 'dapp', 'zombi', 'assets', 'nft', `${n}.png`) })),
  ].map(({ f, round }) => `<img src="${data(f, type(f))}" class="${round ? 'round' : ''}">`).join('');
  const stat = (n, words) => `<div><b>${num(n)}</b><span>${words}</span></div>`;
  const html = `<!doctype html><meta charset="utf-8"><style>
${font('Serif', 'normal', 400, 'instrument-serif-400-latin.woff2')}${font('Serif', 'italic', 400, 'instrument-serif-400i-latin.woff2')}${font('Mono', 'normal', 400, 'ibm-plex-mono-400-latin.woff2')}
*{margin:0;box-sizing:border-box}
body{width:1200px;height:630px;overflow:hidden;padding:52px 64px;display:flex;flex-direction:column;justify-content:space-between;background:#131417 radial-gradient(rgba(228,228,225,.1) 1px,transparent 1px) 0 0/24px 24px;color:#E4E4E1;font:20px/1.4 Mono}
header{display:flex;align-items:center;justify-content:space-between}
.brand{display:flex;align-items:center;gap:16px}.brand img{width:52px;height:52px;border-radius:50%}.brand b{font:italic 400 46px/1 Serif}
.url{color:#9A9BA1}
.tally{display:flex;align-items:baseline;gap:28px;white-space:nowrap}.tally b{font:400 230px/.9 Serif;letter-spacing:-.025em;font-variant-numeric:lining-nums tabular-nums}.tally span{font:italic 400 60px/1 Serif}
.faces{display:flex;gap:12px}.faces img{width:64px;height:64px;border-radius:12px;image-rendering:pixelated}.faces img.round{border-radius:50%;image-rendering:auto}
.stats{display:flex;justify-content:space-between;border-top:1px solid rgba(228,228,225,.18);padding-top:22px}.stats b{display:block;font:400 48px/1 Serif;font-variant-numeric:lining-nums}.stats span{color:#9A9BA1;font-size:17px}
</style>
<header><div class="brand"><img src="${data(join(ROOT, 'dapp', 'tac-logo-200.png'), 'image/png')}"><b>tacit</b></div><span class="url">tacit.finance/crowd</span></header>
<div class="tally"><b>${num(crowd)}</b><span>in the crowd</span></div>
<div class="faces">${faces}</div>
<div class="stats">${stat(attr('swarm'), 'in the swarm')}${stat(attr('praxis') + attr('closed'), 'ceremony contributions')}${stat(attr('holders'), 'TAC wallets')}${stat(attr('nfts'), 'NFT wearers')}${stat(attr('people'), 'code contributors')}</div>`;
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await tab.setContent(html, { waitUntil: 'load' });
    await tab.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode())); });
    const bytes = await tab.screenshot({ type: 'png' });
    writeFileSync(join(DIR, 'card.png'), bytes);
    const url = `https://tacit.finance/crowd/card.png?v=${sha8(bytes)}`;
    page = page.replace(/((?:property="og:image"|name="twitter:image") content=")[^"]*(")/g, `$1${url}$2`);
    console.log(`card: ${Math.round(bytes.length / 1024)} KB`);
  } finally { await browser.close(); }
}
await card(crowd);

// ── the faces: under the number here, and the preview and the count on the front page ──
const asset = (url) => `${url}?v=${sha8(readFileSync(join(ROOT, 'dapp', ...url.slice(1).split('/'))))}`;
const avatars = readdirSync(join(DIR, 'avatars')).filter((f) => /\.(png|jpg)$/.test(f)).sort().map((f) => ({ src: asset(`/crowd/avatars/${f}`), round: true }));
const zorgs = [42, 7, 1337, 2500, 100].map((id) => ({ src: asset(`/crowd/art/zorg-${id}.svg`) }));
const zombis = ['era-1', 'era-500', 'era-2500', 'era-7777', 'zorg-14'].map((n) => ({ src: asset(`/zombi/assets/nft/${n}.png`) }));
const pics = (list, size) => list.map((f) => `<img src="${f.src}" alt="" width="${size}" height="${size}" loading="lazy" decoding="async"${f.round ? ' class="round"' : ''}>`).join('');
put('faces', `<div class="faces" aria-hidden="true">${pics([...avatars, ...zorgs, ...zombis], 52)}</div>`);

const FRONT = join(ROOT, 'dapp', 'index.html');
// the front page's Community strip, over its foot: who builds and runs Tacit, each kind with its faces and its count. It is one of the page's .sx.pi sections, so the
// pages made from the front page and its app views leave it out as they do the rest
const cwTile = (key, art, n, words) => `    <li><a href="/crowd/#${key}"><span class="cw-art" aria-hidden="true">${art}</span><b>${n}</b><span class="cw-w">${words}</span></a></li>`;
const logos = ['src-co.svg', 'dnzn-labs.png'].map((f) => ({ src: asset(`/crowd/logos/${f}`) }));
const keys = [282, 281, 280, 279, 278].map((i) => ({ src: asset(`/crowd/art/key-${i}.svg`) }));      // a mark each for five contributions to the Praxis ceremony, drawn once from the contribution's hash
const front = `<section class="sx pi cw" aria-labelledby="cw-h">
  <div class="cw-h"><h2 id="cw-h">Community</h2><a href="/crowd/">${num(crowd)} in the crowd →</a></div>
  <ul class="cw-l">
${[
    cwTile('code', pics(avatars.slice(0, 5), 36), num(attr('people')), 'GitHub contributors'),
    cwTile('nodes', pics(logos, 36), num(logos.length), 'nodes: SRC CO and DNZN LABS'),
    cwTile('swarm', pics(zorgs, 36), num(attr('swarm')), 'in the prover swarm'),
    cwTile('ceremonies', pics(keys, 36), num(attr('praxis') + attr('closed')), 'ceremony contributions'),
    cwTile('nfts', pics(zombis, 36), num(attr('nfts')), 'NFT wearers'),
  ].join('\n')}
  </ul>
</section>`;
const foot = `<a href="/crowd/">Crowd <small>${num(crowd)}</small></a>`;      // a line in the front page's foot
let home = readFileSync(FRONT, 'utf8');
for (const [name, text] of [['crowd-preview', front], ['crowd-count', foot]]) {
  const mark = blockRe(name);
  if (!mark.test(home)) throw new Error(`the front page has no ${name} markers`);
  home = home.replace(mark, (m, ind, begin) => `${ind}${begin}\n${text.replace(/^/gm, ind)}\n${ind}<!-- ${name}:end -->`);
}
writeFileSync(FRONT, home);

writeFileSync(PAGE, page);
console.log('→ dapp/crowd/');
