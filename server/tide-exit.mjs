// The Tide Pool's exits, settled for their owner (dapp/spx/tide-lp.js). A private exit pays an LpExitBoxes box (contracts/starfish/src/LpExitBoxes.sol) whose
// terms fix who is paid, in what, the least, the deadline, the tip and the settler. A page names this relay as the settler and hands it the terms; the relay
// settles the box once the exit has landed in it, and that call pays it the tip. So the account that planned the exit never sends anything about it on Ethereum,
// where it would be linked to who was paid. The relay can do nothing else with the terms: the box's address is their hash, so changed terms name another box.
//
//   GET  /tide-move/exit-quote-<slot>     -> { relay, tip, ready }   tip: the least of the slot's token (base units) an exit should name now, with room
//   POST /tide-move/exit  { slot, terms } -> { box, state, why?, txHash? }   state: waiting, sending, settled
//   GET  /tide-move/exit/<box>            -> the same
//
// A settle goes through the relay's own send (server/starfish-move.mjs `own.send`): privately, under the day's gas cap, in the one nonce order. It is sent when the
// call runs now and the tip is worth the gas; in the last LAST_SECS before the deadline, when it is worth half of it. A price past the exit's limit waits. After the
// deadline the contract pays the exit as LP, with no minimum, and the relay sends that too. What it holds is kept in `store`, so a restart forgets none.
import { keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { Refusal } from './starfish-move.mjs';
import { clientIpFrom } from './harness.mjs';

export const TIDE_CHAIN = '0x0000000042f1e6b752c846853c337fa0d767004d';
// the slots with an exit box, as dapp/spx/tide.js names them (a test keeps the two equal)
export const EXIT_SLOTS = Object.freeze({
  1: Object.freeze({ exitBoxes: '0x00000021b7aab53dd3f32950aadc6079bf681a53', wrapper: '0x0000004e95b6bd00d318551d91a879d0c0cd06e5', zap: '0x000000cedfcb50ffff83c49061a90233f0f18128' }),
  2: Object.freeze({ exitBoxes: '0x00000061df62aa831bc4371bb4ff63fe21f72f1c', wrapper: '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f', zap: '0x00000021bd2c6a18c53d3eeeaded21cecf08cbc1' }),
  4: Object.freeze({ exitBoxes: '0x00000087de4cc3f44d9a8140965636be8b040123', wrapper: '0x0000000ca78696ca0b994db9def34da83b3a5df0', zap: '0x00000015260cf6bca2af92b72ea04275a2a1502d' }),
});
export const EXIT_CARRIED = [
  ['GET', /^\/tide-move\/(exit-quote-[124]|exit\/0x[0-9a-f]{40})$/],
  ['POST', /^\/tide-move\/exit$/],
];
const UNIT = 10n ** 10n;
const QUOTE_GAS = 600_000n;          // a settle that makes its box and swaps, with room
const MAX_GAS = 900_000n;
const LAST_SECS = 20n * 60n;         // this near the deadline a settle is sent when its tip covers half the gas
const AHEAD_SECS = 6n * 3600n;       // the furthest deadline taken (the page plans two hours ahead)
const KEEP_AFTER_SECS = 7n * 86400n; // held this long past the deadline, then let go (anyone may still settle it)
const MAX_HELD = 500;
const MAX_SENDS = 5;
const PER_PASS = 40;
const PASS_MS = 20_000;
const QUOTE_MS = 12_000;
const BODY_MAX = 4096;
const NEW_PER_CLIENT = { max: 30, ms: 10 * 60e3 };
const NEW_ALL = { max: 200, ms: 10 * 60e3 };

const enc = new TextEncoder();
const sel = (sig) => bytesToHex(keccak_256(enc.encode(sig))).slice(0, 8);
const TERMS = '(uint8,address,uint256,uint64,bytes32,uint256,address)';
export const SEL = Object.freeze({
  settle: sel(`settle(${TERMS})`), boxCodeHash: sel('BOX_CODE_HASH()'), balanceOf: sel('balanceOf(address)'), owed: sel('owed(bytes32,address)'), quoteOut: sel('quoteOut(uint256,uint8)'),
});
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const addrWord = (a) => String(a).slice(2).toLowerCase().padStart(64, '0');
const bytesOf = (h) => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], (x) => parseInt(x, 16));
const asWord = (x) => { const s = String(x || '').replace(/^0x/, ''); if (s.length < 64) throw new Error('unreadable'); return BigInt('0x' + s.slice(0, 64)); };
const ceilDiv = (a, b) => (a + b - 1n) / b;

export const encodeTerms = (t) => word(t.kind) + addrWord(t.recipient) + word(t.minOut) + word(t.deadline) + t.salt.slice(2) + word(t.tip) + addrWord(t.settler);
export function parseTerms(x) {
  const bad = () => new Refusal(400, 'not the terms of an exit');
  const addr = (v) => { const s = String(v || '').toLowerCase(); if (!/^0x[0-9a-f]{40}$/.test(s)) throw bad(); return s; };
  const num = (v, bits) => { const s = String(v ?? ''); if (!/^\d{1,78}$/.test(s) || BigInt(s) >> BigInt(bits)) throw bad(); return BigInt(s); };
  if (!x || typeof x !== 'object') throw bad();
  const salt = String(x.salt || '').toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(salt)) throw bad();
  const t = { kind: num(x.kind, 8), recipient: addr(x.recipient), minOut: num(x.minOut, 256), deadline: num(x.deadline, 64), salt, tip: num(x.tip, 256), settler: addr(x.settler) };
  if (t.kind > 2n || /^0x0{40}$/.test(t.recipient)) throw bad();
  return t;
}
const termsOut = (t) => ({ kind: Number(t.kind), recipient: t.recipient, minOut: String(t.minOut), deadline: String(t.deadline), salt: t.salt, tip: String(t.tip), settler: t.settler });

/// Where the relay keeps the exits it holds: the server's key-value driver, or memory (tests).
export function kvExitStore(driver, ns = 'tide-exit') {
  return {
    async put(job) { await driver.put(ns, job.box, Buffer.from(JSON.stringify(job), 'utf8'), { expiresAt: Number(BigInt(job.terms.deadline) + KEEP_AFTER_SECS) * 1000 }); },
    async delete(box) { await driver.delete(ns, box); },
    async all() {
      const out = [];
      for (let after = null; ;) {
        const r = await driver.list(ns, { limit: 500, after });
        for (const e of r.entries) {
          const row = await driver.get(ns, e.name);
          try { const j = JSON.parse(Buffer.from(row.value).toString('utf8')); if (j?.box === e.name) out.push(j); } catch { /* a row that does not read is left alone */ }
        }
        if (r.complete || !r.entries.length) return out;
        after = r.entries[r.entries.length - 1].name;
      }
    },
  };
}
export function memExitStore(rows = new Map()) {
  return { async put(job) { rows.set(job.box, JSON.stringify(job)); }, async delete(box) { rows.delete(box); }, async all() { return [...rows.values()].map((s) => JSON.parse(s)); } };
}

function bucket({ max, ms }, now) {
  const seen = new Map();
  const live = (k, t) => (seen.get(k) || []).filter((x) => t - x < ms);
  return {
    full: (k) => live(k, now()).length >= max,
    add: (k) => {
      const t = now();
      if (seen.size > 20_000) for (const key of [...seen.keys()]) if (!live(key, t).length) seen.delete(key);
      seen.set(k, [...live(k, t), t]);
    },
  };
}

/// The relay's exit desk. `own` is the relay's (server/starfish-move.mjs `handler.own`), `relay` its address, `weiPerOf(slot)` the wei 1e18 base units of the slot's
/// token are worth. `passMs` 0: no timer (tests call `pass`).
export function makeTideExits({ own, relay, weiPerOf, store = memExitStore(), env = {}, now = () => Date.now(), passMs = PASS_MS, log = (m) => console.log(`[tide-exit] ${m}`) }) {
  relay = String(relay).toLowerCase();
  const secs = () => BigInt(Math.floor(now() / 1000));
  const clients = bucket(NEW_PER_CLIENT, now), all = bucket(NEW_ALL, now);
  const jobs = new Map();
  let loading = null;
  const load = () => (loading ||= store.all().then((rows) => { for (const j of rows) if (!jobs.has(j.box)) jobs.set(j.box, j); }).catch((e) => { loading = null; throw e; }));
  const save = (job) => store.put(job);
  const slotOf = (id) => {
    if (!Object.hasOwn(EXIT_SLOTS, id)) throw new Refusal(400, 'this relay does not settle exits of that pool');
    return EXIT_SLOTS[id];
  };
  const codeHashes = {};
  const boxFor = async (id, t) => {
    const slot = slotOf(id);
    codeHashes[id] ||= asWord(await own.call(slot.exitBoxes, `0x${SEL.boxCodeHash}`)).toString(16).padStart(64, '0');
    const terms = bytesToHex(keccak_256(bytesOf(encodeTerms(t))));
    return '0x' + bytesToHex(keccak_256(bytesOf('ff' + slot.exitBoxes.slice(2) + terms + codeHashes[id]))).slice(24);
  };
  // what the box holds and what the chain has credited it: a settle collects both
  const funds = async (id, box) => {
    const slot = slotOf(id);
    const [held, owed] = await Promise.all([own.call(slot.wrapper, `0x${SEL.balanceOf}${addrWord(box)}`), own.call(TIDE_CHAIN, `0x${SEL.owed}${word(id)}${addrWord(box)}`)]);
    return asWord(held) + asWord(owed);
  };

  const quotes = new Map();
  async function quote(id) {
    slotOf(id);
    let q = quotes.get(id);
    if (!q || now() - q.at > QUOTE_MS) {
      const at = now();
      q = { at, p: (async () => {
        const [g, v, bal] = await Promise.all([own.gas(), weiPerOf(BigInt(id)), own.rpc('eth_getBalance', [relay, 'latest'])]);
        const wei = QUOTE_GAS * (g.base * 3n / 2n + g.prio);
        return { tip: ceilDiv(ceilDiv(wei * 10n ** 18n, v), UNIT) * UNIT, funded: BigInt(bal) >= 2n * wei };
      })() };
      quotes.set(id, q);
      q.p.catch(() => quotes.delete(id));
    }
    const { tip, funded } = await q.p;
    return { relay, tip: String(tip), ready: funded && own.ready() };
  }

  const shown = (j) => ({ box: j.box, state: j.state, ...(j.why ? { why: j.why } : {}), ...(j.txHash ? { txHash: j.txHash } : {}) });

  async function submit(body, client) {
    const id = Number(body?.slot);
    slotOf(id);
    const t = parseTerms(body?.terms);
    if (t.settler !== relay) throw new Refusal(400, 'the exit does not name this relay as its settler');
    if (t.tip === 0n) throw new Refusal(400, 'the exit pays this relay no tip');
    if (t.deadline + KEEP_AFTER_SECS < secs() || t.deadline > secs() + AHEAD_SECS) throw new Refusal(400, 'the exit’s deadline is not one this relay takes');
    await load();
    const box = await boxFor(id, t);
    const had = jobs.get(box);
    if (had) {
      // the same terms paid again (a box is its terms): looked at again
      if (had.state === 'settled' && (await funds(id, box)) > 0n) { Object.assign(had, { state: 'waiting', why: '', sends: 0, funded: true }); delete had.txHash; await save(had); }
      return had;
    }
    if (clients.full(client) || all.full('all')) throw new Refusal(429, 'too many requests: try again in a few minutes');
    // a tip under a quarter of what is asked now (a cached read) would only sit here: it could not pay for its settle
    if (t.tip * 4n < BigInt((await quote(id)).tip)) throw new Refusal(402, 'the tip does not cover the gas');
    if (jobs.size >= MAX_HELD) {
      // room is made by letting go the oldest exit that never landed (or one already settled): its page hands it over again
      const [old] = [...jobs.values()].filter((j) => j.state === 'settled' || (j.state === 'waiting' && !j.funded)).sort((a, b) => (a.state === 'settled' ? 0 : 1) - (b.state === 'settled' ? 0 : 1) || a.at - b.at);
      if (!old) throw new Refusal(429, 'the relay is busy: try again in a few minutes');
      jobs.delete(old.box); await store.delete(old.box);
    }
    clients.add(client); all.add('all');
    const job = { box, slot: id, terms: termsOut(t), at: now(), state: 'waiting', why: 'waiting for its block', sends: 0, funded: false };
    jobs.set(box, job);
    try { await save(job); } catch (e) { jobs.delete(box); throw e; }
    return job;
  }

  // why a settle would not run now, for the page to say
  async function whyNot(slot, t, total) {
    if (secs() <= t.deadline && t.kind !== 0n && total > t.tip) {
      try {
        const q = asWord(await own.call(slot.zap, `0x${SEL.quoteOut}${word(total - t.tip)}${word(t.kind)}`));
        if (q < t.minOut) return 'the price is past its limit: it is paid when the price comes back, or as LP after its deadline';
      } catch { /* said plainly below */ }
    }
    return 'Ethereum would not run it just now';
  }
  const done = (job, txHash) => { job.state = 'settled'; job.why = ''; if (txHash) job.txHash = txHash; return save(job); };
  const stays = (job, why) => { const was = job.why; job.why = why; return was === why ? undefined : save(job); };

  async function look(job) {
    const slot = slotOf(job.slot), t = parseTerms(job.terms);
    if (job.state === 'sending') {
      const s = own.job(job.sendId);
      if (s && (s.state === 'queued' || s.state === 'sent')) return;
      if (s?.state === 'mined') return done(job, s.txHash);
      // not landed, or sent before a restart: what the box holds says which
      job.state = 'waiting'; delete job.txHash;
      await save(job);
    }
    const total = await funds(job.slot, job.box);
    if (total === 0n) return job.funded ? done(job) : stays(job, 'waiting for its block');   // once funded and now empty: the recipient settled it, or anyone after the deadline
    if (!job.funded) { job.funded = true; await save(job); }
    if (job.sends >= MAX_SENDS) return stays(job, 'the relay could not settle this one');
    const data = `0x${SEL.settle}${encodeTerms(t)}`;
    let est;
    try { est = BigInt(await own.rpc('eth_estimateGas', [{ from: relay, to: slot.exitBoxes, data }])); }
    catch { return stays(job, await whyNot(slot, t, total)); }
    if (est * 5n / 4n > MAX_GAS) return stays(job, 'it takes more gas than this relay sends');
    const [g, v] = await Promise.all([own.gas(), weiPerOf(BigInt(job.slot))]);
    const worth = t.tip * v / 10n ** 18n, cost = est * (g.base + g.prio), nowS = secs();
    const near = nowS <= t.deadline && t.deadline - nowS < LAST_SECS;
    if (worth < (near ? cost / 2n : cost)) return stays(job, 'waiting for cheaper gas');
    try {
      const sent = await own.send({ to: slot.exitBoxes, data, until: nowS + 600n, label: 'exit' });
      Object.assign(job, { state: 'sending', sendId: sent.id, txHash: sent.txHash, sends: job.sends + 1, why: '' });
      log(`slot ${job.slot}: settling ${job.box}: ${sent.txHash}`);
      return save(job);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      if (e.status !== 409) log(`slot ${job.slot}: ${job.box}: ${e.message}`);
      return undefined;   // the relay is busy or not sending: asked again at the next pass
    }
  }

  let running = false;
  async function pass() {
    if (running) return;
    running = true;
    try {
      await load();
      for (const [box, j] of jobs) if (secs() > BigInt(j.terms.deadline) + KEEP_AFTER_SECS) { jobs.delete(box); await store.delete(box); }
      const todo = [...jobs.values()].filter((j) => j.state !== 'settled').sort((a, b) => (a.seen || 0) - (b.seen || 0)).slice(0, PER_PASS);
      for (const job of todo) {
        job.seen = now();
        try { await look(job); } catch (e) { log(`${job.box}: ${String(e?.message || e).slice(0, 160)}`); }
      }
    } catch (e) { log(String(e?.message || e).slice(0, 160)); }
    finally { running = false; }
  }
  let timer = null;
  if (passMs > 0) { timer = setInterval(() => { pass(); }, passMs); timer.unref?.(); }

  const json = (res, code, body) => { res.writeHead(code, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const owns = (req) => /^\/tide-move\/exit([-/?]|$)/.test(String(req.url));
  async function handle(nodeReq, nodeRes) {
    const method = String(nodeReq.method || 'GET').toUpperCase(), path = String(nodeReq.url).split('?')[0];
    if (method === 'OPTIONS') { nodeReq.resume(); nodeRes.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); nodeRes.end(); return; }
    if (!EXIT_CARRIED.some(([m, re]) => m === method && re.test(path))) { nodeReq.resume(); return json(nodeRes, 404, { error: 'not a relay call' }); }
    try {
      if (method === 'GET') {
        const q = /^\/tide-move\/exit-quote-([124])$/.exec(path);
        if (q) return json(nodeRes, 200, await quote(Number(q[1])));
        await load();
        const j = jobs.get(path.slice('/tide-move/exit/'.length));
        return j ? json(nodeRes, 200, shown(j)) : json(nodeRes, 404, { error: 'no such exit' });
      }
      const chunks = []; let n = 0;
      for await (const ch of nodeReq) { n += ch.length; if (n > BODY_MAX) return json(nodeRes, 413, { error: 'too large' }); chunks.push(ch); }
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(nodeRes, 400, { error: 'the body is not JSON' }); }
      return json(nodeRes, 200, shown(await submit(body, clientIpFrom(nodeReq, env))));
    } catch (e) {
      if (e instanceof Refusal) return json(nodeRes, e.status, { error: e.message });
      log(String(e?.message || e).slice(0, 160));
      return json(nodeRes, 502, { error: 'the relay could not finish this request' });
    }
  }
  return { owns, handle, pass, submit, quote, jobs, stop: () => { if (timer) clearInterval(timer); } };
}
