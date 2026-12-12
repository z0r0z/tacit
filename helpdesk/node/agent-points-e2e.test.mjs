// node node/agent-points-e2e.test.mjs -- what running the agent earns, through the REAL gateway and the REAL worker: the machine proves itself with a synthetic turn, serves the turns of an attempt,
// the runner reports the outcome, and the points appear in the credits feed the points service reads. Also: the report endpoint is closed without the secret, takes only what it understands,
// pays once, and with no daily budget pays nothing (and sends no synthetic turns).
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from './worker.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname), ROOT = path.dirname(HERE);
let fails = 0; const check = (n, c, x = '') => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = 'points-test-secret-' + 'x'.repeat(24), MODEL = 'qwen3.6-35b-a3b-q4';
const COMMUNITY = '0x' + 'ab'.repeat(20), HOUSE = '0x' + 'cd'.repeat(20);
const BIG = { ram: 96, vram: 6, cores: 16, os: 'windows', arch: 'x64', unified: false };
const tools = [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } }];

// a model that does what it is asked: "Read the file X" gets the read_file call for X; anything else gets words
let modelCalls = 0;
const model = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
  modelCalls++; const body = JSON.parse(b || '{}'); const last = body.messages.at(-1)?.content || ''; const m = /Read the file (\S+?),/.exec(last);
  const message = m ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: m[1] }) } }] } : { role: 'assistant', content: 'noted' };
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message }] })); }); }).listen(0, '127.0.0.1');
await new Promise((r) => model.on('listening', r));
const LLM = `http://127.0.0.1:${model.address().port}`;

const gateway = async (port, extra) => { const data = mkdtempSync(path.join(tmpdir(), 'ap-'));
  const gw = spawn(process.execPath, ['server.mjs', 'serve'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, EMB: 'off', LLM_URLS: '', DATA_DIR: data, PORT: String(port), TRUST_PROXY: '1', RATE_PER_MIN: '1000', SCAN_REPO: '', LEASE_HOLD_MS: '1500',
    AGENT_SECRET: SECRET, AGENT_MODELS: 'qwen3.6-35b-a3b', AGENT_WAIT_MS: '20000', ...extra } });
  let log = ''; gw.stderr.on('data', (d) => (log += d)); gw.stdout.on('data', (d) => (log += d));
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {} await sleep(250); }
  return { gw, data, api: `http://127.0.0.1:${port}`, log: () => log }; };
const on = await gateway(8801, { POINTS_AGENT_DAILY: '200', POINTS_AGENT_MAX_ADDR_DAY: '100', AGENT_HOUSE: HOUSE });
const off = await gateway(8802, {});
const ac = new AbortController();
const auth = { authorization: `Bearer ${SECRET}` };
const chat = (g, attempt, text = 'go') => fetch(`${g.api}/agent/chat`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify({ attempt, messages: [{ role: 'user', content: text }], tools, max_tokens: 100 }) });
const outcome = (g, body, headers = auth) => fetch(`${g.api}/agent/outcome`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const stats = async (g) => (await fetch(`${g.api}/helpdesk/stats`)).json();
const credits = async (g) => (await fetch(`${g.api}/helpdesk/credits?day=${Math.floor(Date.now() / 86400000)}`)).json();
try {
  // ---- points on
  const worker = run({ api: on.api, llm: LLM, miner: COMMUNITY, model: MODEL, kinds: ['agent'], say: () => {}, signal: ac.signal, idleMs: 100, hw: BIG });
  let proven = 0; for (let i = 0; i < 60 && !proven; i++) { await sleep(250); proven = (await stats(on)).agentPay?.proven || 0; }
  check('a machine that takes agent work is first given a synthetic turn, answers it, and is counted as proven', proven === 1 && modelCalls >= 1, `proven ${proven}, model calls ${modelCalls}`);
  check('the synthetic turn paid nothing', (await stats(on)).miners.every((m) => m.points === 0));   // (read from stats: the credits feed caches a day\'s answer for 30 s, so it is read once, after the payout)
  for (let i = 0; i < 3; i++) { const r = await chat(on, 'att-e2e-1'); check(`turn ${i + 1} of the attempt is answered`, r.status === 200 && (await r.json()).choices[0].message.content === 'noted'); }
  check('the outcome endpoint is closed without the secret', (await outcome(on, { attempt: 'att-e2e-1', status: 'pr' }, {})).status === 401 && (await outcome(on, { attempt: 'att-e2e-1', status: 'pr' }, { authorization: 'Bearer nope' })).status === 401);
  check('and takes only an attempt id and a known status', (await outcome(on, { attempt: 'x', status: 'pr' })).status === 400 && (await outcome(on, { attempt: 'att-e2e-1', status: 'merged' })).status === 400 && (await outcome(on, 'not json')).status === 400);
  const o1 = await (await outcome(on, { attempt: 'att-e2e-1', status: 'pr' })).json();
  check('reporting a draft PR pays the machine that served the turns the whole pool of 40', o1.ok && o1.credited === 1 && o1.points === 40, JSON.stringify(o1));
  const cr = await credits(on);
  check('the points are in the credits feed the points service reads', cr.miners.length === 1 && cr.miners[0].miner === COMMUNITY.toLowerCase() && cr.miners[0].points === 40, JSON.stringify(cr.miners));
  const o2 = await (await outcome(on, { attempt: 'att-e2e-1', status: 'pr' })).json();
  check('reporting the same attempt again pays nothing', o2.credited === 0 && (await stats(on)).miners.find((m) => m.miner.startsWith('0xabab'))?.points === 40, JSON.stringify(o2));
  await chat(on, 'att-e2e-2'); const o3 = await (await outcome(on, { attempt: 'att-e2e-2', status: 'error' })).json();
  check('an attempt that ended in an error pays nothing', o3.credited === 0 && /earns nothing/.test(o3.note || ''), JSON.stringify(o3));
  const st = await stats(on); check('stats show the day\'s agent budget and what has been paid', st.agentPay.dailyBudget === 200 && st.agentPay.paidToday === 40, JSON.stringify(st.agentPay));

  // ---- points off (no daily budget): no synthetic turns, nothing paid
  const calls0 = modelCalls;
  const worker2 = run({ api: off.api, llm: LLM, miner: COMMUNITY, model: MODEL, kinds: ['agent'], say: () => {}, signal: ac.signal, idleMs: 100, hw: BIG });
  await sleep(1500); check('with no daily budget no synthetic turn is sent to a machine', modelCalls === calls0, `${modelCalls - calls0} model calls while idle`);
  await chat(off, 'att-off-1'); const f = await (await outcome(off, { attempt: 'att-off-1', status: 'pr' })).json();
  check('and an outcome pays nothing, saying that agent points are switched off', f.credited === 0 && /switched off/.test(f.note || ''), JSON.stringify(f));
  ac.abort(); await Promise.all([worker, worker2]);
} finally {
  ac.abort(); for (const g of [on, off]) g.gw.kill('SIGTERM'); model.close(); await sleep(150); for (const g of [on, off]) rmSync(g.data, { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED` : 'agent points e2e: all tests passed'); if (fails) console.log(on.log().slice(-500));
process.exit(fails ? 1 : 0);
