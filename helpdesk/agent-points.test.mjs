// node agent-points.test.mjs -- what running the agent earns: nothing per turn; a pool per ATTEMPT, by its outcome, split by turns served, only for a machine that has passed a synthetic
// check turn; off until a daily budget is set; capped per address and per day; closed to the house node; paid once.
import { makeLeases, makeCredits } from './lease.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
let fails = 0; const check = (name, cond, x = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (x ? '  ' + x : '')); if (!cond) fails++; };
const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), C = '0x' + 'c3'.repeat(20), HOUSE = '0x' + 'd4'.repeat(20);
const BIG = { ram: 96, vram: 6, cores: 16, os: 'windows', arch: 'x64', unified: false }, MODEL = 'qwen3.6-35b-a3b-q4';
const dir = mkdtempSync(path.join(tmpdir(), 'ap-'));
let clock = Date.UTC(2026, 10, 28, 12, 0, 0);
const canary = () => ({ messages: [{ role: 'user', content: 'Read README.md' }], tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }],
  check: (m) => m.tool_calls?.[0]?.function?.name === 'read_file' && JSON.parse(m.tool_calls[0].function.arguments).path === 'README.md' });
const mk = (extra = {}) => { const ledger = path.join(dir, `l-${Math.random().toString(36).slice(2)}.jsonl`); const L = makeLeases({ waitMs: 100, sweepMs: 40, leaseMs: 400, agentLeaseMs: 2000, canaryEvery: 1000, now: () => clock, ledger, agentModels: ['qwen3.6-35b-a3b'],
  agentCanary: canary, agentCanaryEvery: 1000, agentDailyPoints: 1000, clientMaxPerDay: 1000, ...extra }); return { L, ledger }; };
const good = JSON.stringify({ content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] });
const bad = JSON.stringify({ content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"nope.md"}' } }] });
const words = JSON.stringify({ content: 'done' });
const lease = (L, a, ip) => L.lease({ miner: a, ip, kinds: ['agent'], hw: BIG, model: MODEL });
// answer the synthetic turn a new machine is first given
async function prove(L, a, ip, reply = good) { const j = await lease(L, a, ip); const r = await L.submit({ id: j.id, lease: j.lease, miner: a, ip, text: reply }); return { j, r }; }
// serve n turns of an attempt
async function serve(L, a, ip, attempt, n) { for (let i = 0; i < n; i++) { const p = L.enqueue('agent', [{ role: 'user', content: 'x' }], { attempt, timeoutMs: 5000, tools: [] }).catch(() => null); const j = await lease(L, a, ip); await L.submit({ id: j.id, lease: j.lease, miner: a, ip, text: words }); await p; } }
const day = () => Math.floor(clock / 86400000);
const earned = async (ledger, a) => (await makeCredits(ledger)(day(), { maxPerDay: 100000, now: clock })).miners.find((m) => m.miner === a.toLowerCase())?.points || 0;

{ // off by default
  const { L, ledger } = mk({ agentDailyPoints: 0 }); await prove(L, A, '1.1.1.1'); await serve(L, A, '1.1.1.1', 'att-off', 2);
  const r = L.creditAgent({ attempt: 'att-off', status: 'pr' });
  check('with no daily budget set the agent pays nothing, and says it is switched off', r.credited.length === 0 && /switched off/.test(r.note) && await earned(ledger, A) === 0); L.close(); }

{ // a new machine is first given a synthetic turn; a wrong answer earns a strike and no eligibility
  const { L, ledger } = mk(); const ip = '2.2.2.2';
  const j = await lease(L, A, ip);
  check('a machine that has not been proven is first given a synthetic turn, not real work', j && j.messages[0].content === 'Read README.md');
  const f = await L.submit({ id: j.id, lease: j.lease, miner: A, ip, text: bad });
  check('a wrong answer pays nothing and counts against it', f.points === 0 && L.stats().miners.find((m) => m.miner.startsWith('0xa1a1'))?.canaryFail === 1);
  const j2 = await lease(L, A, ip); check('and it is tested again on its next ask (it never gets real work until it passes)', j2 && j2.messages[0].content === 'Read README.md');
  const p = await L.submit({ id: j2.id, lease: j2.lease, miner: A, ip, text: words });
  check('an answer that is not the right tool call fails too', p.points === 0 && L.stats().agentPay.proven === 0);
  const j3 = await lease(L, A, ip); const ok = await L.submit({ id: j3.id, lease: j3.lease, miner: A, ip, text: good });
  check('the right tool call proves it, and nothing is paid for the synthetic turn itself', ok.points === 0 && L.stats().agentPay.proven === 1 && await earned(ledger, A) === 0); L.close(); }

{ // the pool is split by turns served, by outcome
  const { L, ledger } = mk(); await prove(L, A, '3.3.3.1'); await prove(L, B, '3.3.3.2');
  await serve(L, A, '3.3.3.1', 'att-1', 3); await serve(L, B, '3.3.3.2', 'att-1', 1);
  const r = L.creditAgent({ attempt: 'att-1', status: 'pr' });
  const by = Object.fromEntries(r.credited.map((c) => [c.miner, c.points]));
  check('a draft-PR attempt pays its pool of 40 by turns served: 3 of 4 turns is 30, 1 of 4 is 10', by[A.toLowerCase()] === 30 && by[B.toLowerCase()] === 10, JSON.stringify(by));
  check('the points are in the ledger the points service already reads', await earned(ledger, A) === 30 && await earned(ledger, B) === 10);
  check('paying twice does nothing: the attempt is spent', L.creditAgent({ attempt: 'att-1', status: 'pr' }).credited.length === 0 && await earned(ledger, A) === 30);
  await serve(L, A, '3.3.3.1', 'att-2', 2); const s = L.creditAgent({ attempt: 'att-2', status: 'suggestion' });
  check('a suggestion pays a token pool of 4', s.credited.length === 1 && s.credited[0].points === 4, JSON.stringify(s.credited));
  await serve(L, A, '3.3.3.1', 'att-3', 2); check('an outcome of unavailable or error earns nothing', L.creditAgent({ attempt: 'att-3', status: 'error' }).credited.length === 0);
  check('an attempt nobody served, or one never reported, is not an error', L.creditAgent({ attempt: 'never-served', status: 'pr' }).ok === true); L.close(); }

{ // turns that name no attempt are not attributed
  const { L } = mk(); await prove(L, A, '4.4.4.1'); const p = L.enqueue('agent', [{ role: 'user', content: 'x' }], { timeoutMs: 5000 }).catch(() => null); const j = await lease(L, A, '4.4.4.1'); await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '4.4.4.1', text: words }); await p;
  check('a turn with no attempt id earns nothing later', L.creditAgent({ attempt: undefined, status: 'pr' }).credited.length === 0); L.close(); }

{ // house node and caps
  const { L, ledger } = mk({ agentHouse: [HOUSE.toLowerCase()] }); await prove(L, HOUSE, '5.5.5.1'); await prove(L, B, '5.5.5.2');
  await serve(L, HOUSE, '5.5.5.1', 'att-h', 3); await serve(L, B, '5.5.5.2', 'att-h', 1);
  const r = L.creditAgent({ attempt: 'att-h', status: 'pr' });
  check('the house node answers but is not paid, and the community machine gets only ITS share of the pool (1 of 4 turns = 10), not the whole pool', r.credited.length === 1 && r.credited[0].miner === B.toLowerCase() && r.credited[0].points === 10 && await earned(ledger, HOUSE) === 0, JSON.stringify(r.credited)); L.close(); }
{ const { L, ledger } = mk({ agentDailyPoints: 50 }); await prove(L, A, '6.6.6.1'); await prove(L, B, '6.6.6.2');
  await serve(L, A, '6.6.6.1', 'att-d1', 1); await serve(L, B, '6.6.6.2', 'att-d2', 1);
  L.creditAgent({ attempt: 'att-d1', status: 'pr' }); L.creditAgent({ attempt: 'att-d2', status: 'pr' });
  check('the day\'s budget is a ceiling for the whole job: 40 paid, then only the 10 that are left', await earned(ledger, A) === 40 && await earned(ledger, B) === 10 && L.stats().agentPay.paidToday === 50);
  await serve(L, A, '6.6.6.1', 'att-d3', 1); check('and nothing more is paid that day', L.creditAgent({ attempt: 'att-d3', status: 'pr' }).credited.length === 0 && await earned(ledger, A) === 40);
  clock += 86400000; await serve(L, A, '6.6.6.1', 'att-d4', 1); const n = L.creditAgent({ attempt: 'att-d4', status: 'pr' });
  check('the next UTC day starts a fresh budget', n.credited.length === 1 && n.credited[0].points === 40); L.close(); }
{ const { L, ledger } = mk({ agentMaxPerAddrDay: 50 }); await prove(L, A, '7.7.7.1');
  for (const k of [1, 2]) { await serve(L, A, '7.7.7.1', `att-m${k}`, 1); L.creditAgent({ attempt: `att-m${k}`, status: 'pr' }); }
  check('one address cannot take more than its cap in a day, however many attempts it serves', await earned(ledger, A) === 50, String(await earned(ledger, A))); L.close(); }
{ const { L, ledger } = mk({ clientMaxPerDay: 15 }); await prove(L, A, '8.8.8.1'); await serve(L, A, '8.8.8.1', 'att-c', 1); L.creditAgent({ attempt: 'att-c', status: 'pr' });
  check('the existing per-client daily cap (an IP hash, however many addresses it names) applies to agent points too', await earned(ledger, A) === 15); L.close(); }

{ // a proof that has gone stale stops being paid for
  const { L, ledger } = mk(); await prove(L, A, '9.9.9.1'); await serve(L, A, '9.9.9.1', 'att-s', 1);
  clock += 25 * 3600 * 1000;   // a day and an hour later, with no new synthetic turn in between
  const r = L.creditAgent({ attempt: 'att-s', status: 'pr' });
  check('a machine whose last synthetic turn was more than a day ago is not paid until it passes another', r.credited.length === 0 && /no eligible/.test(r.note) && await earned(ledger, A) === 0); L.close(); }

{ // the synthetic turn comes again after agentCanaryEvery real turns
  const { L } = mk({ agentCanaryEvery: 2 }); await prove(L, A, '10.1.1.1'); await serve(L, A, '10.1.1.1', 'att-e', 2);
  const j = await lease(L, A, '10.1.1.1'); check('after two served turns the machine is tested again', j && j.messages[0].content === 'Read README.md'); L.close(); }

{ // canaries are off unless the operator provides one: a machine is then handed real work at once
  const { L } = mk({ agentCanary: null }); const p = L.enqueue('agent', [{ role: 'user', content: 'x' }], { attempt: 'att-n', timeoutMs: 3000 }).catch(() => null);
  const j = await lease(L, A, '11.1.1.1'); check('with no synthetic turn configured the first thing a machine gets is real work', j && j.messages[0].content === 'x');
  await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '11.1.1.1', text: words }); await p; check('and with nothing proven nothing is paid', L.creditAgent({ attempt: 'att-n', status: 'pr' }).credited.length === 0); L.close(); }

rmSync(dir, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nall passed'); process.exit(fails ? 1 : 0);
