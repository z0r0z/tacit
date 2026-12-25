// Two things found in a user report (patrick.wei paid pray.wei twice): (1) a .wei name never switched the Send tab to the Tacit chain balance the way a tacit1 address does,
// so a name was paid from DeFi-pool coins first (a payment the receiver must claim, with a relay fee), and (2) the receiver had no record of a payment made on the chain:
// only a short toast and a bigger balance. dapp/chain-received.js keeps the record; the page's own functions are cut out of front/main.js and run against stubs.
import { readFileSync } from 'node:fs';
import { actCsv } from '../dapp/activity.js';
import { recvLoad, recvSave, recvSee, recvRows, recvCsv, RECV_MAX } from '../dapp/chain-received.js';

const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
const tac = readFileSync(new URL('../dapp/front/tac.js', import.meta.url), 'utf8');
const sheets = readFileSync(new URL('../dapp/front/sheets.js', import.meta.url), 'utf8');
const client = readFileSync(new URL('../dapp/tacit-chain-client.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };
const cut = (from, to) => { const a = src.indexOf(from), z = src.indexOf(to, a); if (a < 0 || z < a) throw new Error('not found: ' + from); return src.slice(a, z); };
const U = (n) => BigInt(Math.round(n * 1e8));
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const key = (n) => '0x' + (BigInt(n) << 192n).toString(16).padStart(64, '0');   // (real leaves differ in their first digits too)

// ---------- a name counts as the address it reads as ----------
{
  const code = cut('const chainLaneIn = ', 'const tacitLanes');
  const mk = (o = {}) => {
    const lanes = { tacit1ours: 'L1', tacit1plain: null };
    const env = { HX: { rcpt: o.rcpt, rcRes: o.rcRes ?? null }, decodeTacitAddress: (a) => { if (!(a in lanes)) throw new Error('bad'); return { lanes: { chain: lanes[a] ? { hash: lanes[a] } : null } }; } };
    const names = Object.keys(env);
    return new Function(...names, `${code}; return hxRcptLane;`)(...names.map((n) => env[n]));
  };
  ok(mk({ rcpt: 'tacit1ours' })() === 'L1', 'a tacit1 address with a chain lane: its lane');
  ok(mk({ rcpt: 'pray.wei', rcRes: { raw: 'pray.wei', r: { address: 'tacit1ours' } } })() === 'L1', 'a name the tab has read as that address: the same lane');
  ok(mk({ rcpt: 'pray.wei' })() === null, 'a name not read yet: none');
  ok(mk({ rcpt: 'pray.wei', rcRes: { raw: 'other.wei', r: { address: 'tacit1ours' } } })() === null, 'a reading of another name is not used');
  ok(mk({ rcpt: 'pray.wei', rcRes: { raw: 'pray.wei', r: { address: 'tacit1plain' } } })() === null, 'a name whose address has no chain lane: none');
  ok(mk({ rcpt: '0xabc', rcRes: { raw: '0xabc', r: { address: 'tacit1ours' } } })() === null, 'only a name is read through (not any text)');

  const auto = cut('function hxSendChainAuto() {', 'function hxSendRead()');
  ok(/!hxRcptLane\(\)\) return false;/.test(auto) && !/chainLaneIn\(HX\.rcpt/.test(auto), 'the Send tab’s switch to the chain asks for the recipient’s lane by that');
  const env = { HX: { tab: 'send', sendPick: false, ask: false, send: 'tac', rcpt: 'pray.wei' }, chainOn: () => true, S: { key: { pubHex: 'k' } }, hxRcptLane: () => 'L1', CH: { pub: 'k', bal: U(160) }, hxKeepAmt: (f) => f() };
  const names = Object.keys(env), fn = new Function(...names, `${auto}; return hxSendChainAuto;`)(...names.map((n) => env[n]));
  ok(fn() === true && env.HX.send === 'ctac', 'a name with a chain lane, chain TAC held, source not picked: the Send tab moves to the chain balance');
  env.HX.send = 'tac'; env.HX.sendPick = true; ok(fn() === false && env.HX.send === 'tac', 'a source the person picked stays');
  ok(/HX\.rcRes = \{ raw, r \};\n\s+if \(my === hxRcSeq && hxSendChainAuto\(\)\) \{ paintHx\(\);/.test(src), 'the switch is tried the moment a name has been read');
  ok(/!hxRcptKind\(\) && !!hxRcptLane\(\) && !!S\.address/.test(src), 'a wallet with no ETH paying a name goes through the chain as it does an address');
}

// ---------- the record ----------
{
  const st = recvLoad(mem(), '0xAB');
  ok(!st.base && st.list.length === 0, 'a device with nothing kept starts empty');
  // first look: what it holds is the past, not payments
  let r = recvSee(st, { notes: [{ key: key(1), units: U(5) }, { key: key(2), units: U(7) }], own: () => false, height: 1900, at: 1000 });
  ok(r.added.length === 0 && st.base && st.known.length === 2, 'the first look learns the notes it already holds and lists none');
  // a payment while the page is open: the leader holds it first
  r = recvSee(st, { pending: [{ key: key(3), units: U(150) }], height: 1916, at: 2000 });
  ok(r.added.length === 1 && r.added[0].units === String(U(150)) && r.added[0].h === null, 'a payment the leader holds is listed at once, with no block yet');
  r = recvSee(st, { pending: [{ key: key(3), units: U(150) }], at: 2500 });
  ok(r.added.length === 0 && st.list.length === 1, 'asked again, it is not listed twice');
  r = recvSee(st, { notes: [{ key: key(1), units: U(5) }, { key: key(2), units: U(7) }, { key: key(3), units: U(150.0004) }], height: 1917, at: 3000 });
  ok(r.landed.length === 1 && r.landed[0].h === 1917, 'and says which payments just got their block, for Activity’s row');
  ok(r.added.length === 0 && st.list[0].h === 1917 && st.list[0].at === 2000 && st.list[0].units === String(U(150)), 'once it lands the block is set; the time and amount stay as first seen');
  // a payment made while the page was closed
  r = recvSee(st, { notes: [{ key: key(1), units: U(5) }, { key: key(4), units: U(10) }], height: 1930, at: 4000 });
  ok(r.added.length === 1 && r.added[0].h === 1930 && r.added[0].at === 4000, 'a note first seen in a scan is listed with the time and block of that look');
  // the account's own work
  r = recvSee(st, { notes: [{ key: key(5), units: U(1) }], own: (k) => k === key(5), height: 1931, at: 5000 });
  ok(r.added.length === 0 && st.known.includes(key(5).slice(2, 18)), 'a change note or a shield the account made is never listed');
  r = recvSee(st, { pending: [{ key: key(6), units: U(2) }], own: (k) => k === key(6), at: 5100 });
  ok(r.added.length === 0, 'nor a pending one that is its own');
  r = recvSee(st, { notes: [{ key: key(7), units: 0n }], height: 1932, at: 5200 });
  ok(r.added.length === 0, 'nor a note worth nothing');
  // a look that only asked the leader cannot make a device's first scan the past
  const fresh = recvLoad(mem(), '0xCD');
  recvSee(fresh, { pending: [], at: 1 });
  ok(!fresh.base, 'asking only the leader does not end the first look');
  recvSee(fresh, { notes: [{ key: key(8), units: U(3) }], at: 2 });
  ok(fresh.base && fresh.list.length === 0, 'the first scan does');
  // kept and read back; one account does not see another’s
  const store = mem();
  recvSave(store, '0xAB', st); recvSave(store, '0xCD', fresh);
  const back = recvLoad(store, '0xab');
  ok(JSON.stringify(back.list) === JSON.stringify(st.list) && back.base, 'it is kept and read back, the key read in either case');
  ok(recvLoad(store, '0xCD').list.length === 0, 'each account has its own list');
  ok(recvLoad({ getItem: () => '{not json' }, '0xAB').list.length === 0 && recvLoad(null, '0xAB').list.length === 0 && recvLoad({ getItem: () => JSON.stringify({ v: 2 }) }, 'x').list.length === 0, 'a broken, missing or newer store reads as empty');
  const rows = recvRows(st);
  ok(rows[0].at === 4000 && rows[1].at === 2000 && typeof rows[0].units === 'bigint', 'rows come newest first, amounts as numbers');
  const csv = recvCsv(st).trim().split('\n');
  ok(csv[0] === 'seen_utc,amount_tac,tacit_block' && csv[1] === `${new Date(2000).toISOString()},150,1917` && csv[2] === `${new Date(4000).toISOString()},10,1930`, 'the CSV is oldest first, UTC time, TAC, block');
  const big = recvLoad(mem(), '0xEF');
  for (let i = 0; i < RECV_MAX + 50; i++) recvSee(big, { pending: [{ key: key(1000 + i), units: 1n }], at: i });
  ok(big.list.length === RECV_MAX && big.list.at(-1).at === RECV_MAX + 49, 'the list is kept to a bound, the oldest dropped');
}

// ---------- the page ----------
{
  ok(/function chainRecvState\(\)/.test(src) && /CHR\.pub !== S\.key\.pubHex/.test(src), 'the page keeps a list for the open key and switches it with the key');
  const look = cut('async function chainRecvLook(', 'setInterval(() => { if (!document.hidden && S.key && chainOn()) chainScan(');
  ok(/own: \(k\) => !!c\.ownLeaf\?\.\(k\)/.test(look) && /notes: true|notes \? c\.noteList\(\)/.test(look), 'it asks the client which notes are its own, and reads the held notes only after a scan');
  ok(/for \(const e of r\.landed\) if \(actGet\(/.test(look) && /\{ height: e\.h \}\);/.test(look), 'a payment’s Activity row, if it is still listed, gets its block when it lands');
  ok(/actPut\(`chainrecv:/.test(look) && /status: 'settled'/.test(look) && /CH !== mine \|\| CHR\.st !== st/.test(look), 'each payment shows once in Activity, and a look for another key is dropped');
  ok(/chainRecvLook\(mine, c, \{ notes: true, pending: c\.incomingLast\?\.\(\) \}\)/.test(src), 'a scan that went through feeds it');
  ok(/chainRecvLook\(mine, c, \{ pending: l \}\)/.test(src), 'so does the five-second look for payments on the way');
  // the context lists its names in any order (others were added before them since): what matters is that both are passed to the TAC page
  { const ctx = src.slice(src.indexOf('const tacCtx'), src.indexOf('\n', src.indexOf('const tacCtx'))); ok(/[{,] chainRecvRows,/.test(ctx) && /[{,] chainRecvCsv,/.test(ctx), 'the TAC page gets the list from the page’s context'); }
  ok(/id="tcd-rcv"/.test(tac) && /\$\('#tcd-rcv', el\)\) \{ \$\('#tcd-rcv', el\)\.__h = null; tcardRecvPaint\(\)/.test(tac) && /addEventListener\('tacit-chain-received'/.test(tac), 'the Receive tab lists them and repaints when one arrives');
  ok(/Download all \$\{rows\.length\} as a CSV/.test(tac) && /download: 'tacit-chain-received\.csv'/.test(tac), 'with the whole list as a CSV');
  ok(/if \(it\.recv\) return html/.test(sheets), 'Activity says it is a payment to the account, not a landing');
  ok(/incomingLast: \(\) => incomingList/.test(client) && /height: async \(\) =>/.test(client), 'the client hands over the notes it last read and the chain’s height');
  // the client's incoming total still adds up
  ok(/const listIncoming = async \(\) => \(incomingList = await incomingNotes\(\)\);/.test(client) && /incomingNotes: listIncoming,/.test(client) && /\(await listIncoming\(\)\)\.reduce/.test(client), 'the total and the list both go through the call that keeps what it read');
}

// ---------- Activity as a file ----------
{
  const csv = actCsv([{ at: 1000, end: 61000, label: 'Send 1 TAC, "rent"', status: 'settled', height: 1917, hash: '0xabc' }, { at: 2000, label: 'Received 150 TAC on the Tacit chain', status: 'pending' }], (it) => `https://x/tx/${it.hash}`).trim().split('\n');
  ok(csv[0] === 'started_utc,ended_utc,what,status,tacit_block,link', 'Activity’s file names its columns');
  ok(csv[1] === `${new Date(1000).toISOString()},${new Date(61000).toISOString()},"Send 1 TAC, ""rent""",settled,1917,https://x/tx/0xabc`, 'a label with a comma or quote is quoted, a transaction has its link');
  ok(csv[2] === `${new Date(2000).toISOString()},,Received 150 TAC on the Tacit chain,pending,,`, 'an unfinished row leaves its end, block and link empty');
  ok(/id="act-save">Download<\/button>/.test(sheets) && /download: 'tacit-activity\.csv'/.test(sheets) && /items = activityHistory\(listed\(\)\)/.test(sheets) && /actCsv\(activityHistory\(listed\(\)\), txUrl\)/.test(sheets), 'the sheet offers it, for the rows it shows');
  ok(/const sheetsCtx = \(\) => \(\{ \$, \$\$, OWNNODE, actCsv,/.test(src) && /import \{ actCsv, ACT_KEY/.test(src), 'and gets the function from the page');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
