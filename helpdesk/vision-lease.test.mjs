// node vision-lease.test.mjs -- the `vision` job: a screenshot or three leased to a node that said it takes pictures and runs an allowed model, answered with the words that describe them
import { makeLeases } from './lease.mjs';
let fails = 0; const check = (name, cond) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fails++; };
const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), C = '0x' + 'c3'.repeat(20);
const BIG = { ram: 96, vram: 6, cores: 16, os: 'windows', arch: 'x64', unified: false };
const SMALL = { ram: 16, vram: 0, cores: 8, os: 'darwin', arch: 'arm64', unified: true };
const BIGMODEL = 'qwen3.6-35b-a3b-q4', SMALLMODEL = 'qwen3.5-4b-q4_k_m';
const mk = (extra = {}) => makeLeases({ waitMs: 200, sweepMs: 40, leaseMs: 150, visionLeaseMs: 700, visionModels: ['qwen3.6-35b-a3b', 'qwen3.5-4b'], canaryEvery: 1000, ...extra });
const msgs = [{ role: 'system', content: 'read it' }, { role: 'user', content: [{ type: 'text', text: 'Describe this screenshot.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }] }];
const lease = (L, miner, ip, kinds, hw, model) => L.lease({ miner, ip, kinds, hw, model });

{ // who is handed a picture
  const L = mk(); const p = L.enqueue('vision', msgs, { max_tokens: 700, temperature: 0.1, timeoutMs: 3000 }).catch((e) => e);
  check('a node that did not say it takes pictures gets none, whatever it runs', (await lease(L, A, '1.1.1.1', ['answer', 'agent', 'scan'], BIG, BIGMODEL)) === null);
  check('a node that says it does but runs a model that is not on the list gets none', (await lease(L, A, '1.1.1.2', ['vision'], BIG, 'llama-3-8b')) === null);
  check('a node that never said what it runs gets none', (await lease(L, A, '1.1.1.3', ['vision'], BIG)) === null);
  const job = await lease(L, B, '2.2.2.2', ['vision'], BIG, BIGMODEL);
  check('a node that says it takes pictures and runs an allowed model gets the job, with its chat as it was queued, and no tools', job && job.kind === 'vision' && job.messages === msgs && job.tools === undefined && job.max_tokens === 700 && job.temperature === 0.1);
  const r = await L.submit({ id: job.id, lease: job.lease, miner: B, ip: '2.2.2.2', text: 'A row "Make 100 TAC private" with "Failed" in red.' });
  const got = await p;
  check('the caller gets the words back with who answered and on what', got.text === 'A row "Make 100 TAC private" with "Failed" in red.' && got.miner === B && got.node.model === BIGMODEL && got.node.tier === 'big');
  check('and a picture earns nothing by default (nothing to farm)', r.ok === true && r.points === 0); L.close();
}

{ // a small node on a small allowed model reads pictures too (no size of node is asked)
  const L = mk(); const p = L.enqueue('vision', msgs, { timeoutMs: 3000 }).catch((e) => e);
  const job = await lease(L, C, '3.3.3.3', ['vision'], SMALL, SMALLMODEL);
  check('a small node on an allowed small model takes it', job && job.kind === 'vision');
  await L.submit({ id: job.id, lease: job.lease, miner: C, ip: '3.3.3.3', text: 'The Activity page.' });
  check('and its words are what the caller receives, as from a small node', (await p).node.tier === 'small'); L.close();
}

{ // what a node says is read at every request
  const L = mk(); const ip = '4.4.4.4';
  await lease(L, A, ip, ['vision'], BIG, BIGMODEL);
  check('a node that says it takes pictures is counted', L.stats().visionNodes === 1);
  await lease(L, A, ip, ['answer'], BIG, BIGMODEL);
  check('one that comes back without them (restarted without its vision file) is not', L.stats().visionNodes === 0);
  const p = L.enqueue('vision', msgs, { timeoutMs: 400 }).catch(() => 'timed out');
  check('and is not handed one', (await lease(L, A, ip, ['answer', 'scan'], BIG, BIGMODEL)) === null && (await p) === 'timed out'); L.close();
}

{ // off unless the operator names models
  const L = mk({ visionModels: [] }); const p = L.enqueue('vision', msgs, { timeoutMs: 300 }).catch(() => 'timed out');
  check('with no allowed models no node is handed a picture, and the caller times out', (await lease(L, A, '5.5.5.5', ['vision'], BIG, BIGMODEL)) === null && (await p) === 'timed out' && L.stats().visionNodes === 0); L.close();
}

{ // the words (three tries: two readings are refused before the third is taken)
  const L = mk({ maxTries: 3 }); const p = L.enqueue('vision', msgs, { timeoutMs: 3000 }).catch((e) => e);
  const ip = '6.6.6.6'; const j1 = await lease(L, A, ip, ['vision'], BIG, BIGMODEL);
  const empty = await L.submit({ id: j1.id, lease: j1.lease, miner: A, ip, text: '   ' });
  check('an empty reading earns nothing and the job is offered again', empty.points === 0 && L.stats().queued === 1);
  const j2 = await lease(L, B, '6.6.6.7', ['vision'], BIG, BIGMODEL);
  check('another node gets the same job', j2 && j2.id === j1.id);
  const ctl = await L.submit({ id: j2.id, lease: j2.lease, miner: B, ip: '6.6.6.7', text: '\u0000\u0007\u0001' });
  check('a reading that is nothing once the control characters are out is no reading either: nothing is earned and the job is offered again', ctl.points === 0 && L.stats().queued === 1);
  const j2b = await lease(L, B, '6.6.6.7', ['vision'], BIG, BIGMODEL);
  const long = `see https://example.org/x and 0x${'ab'.repeat(20)}\u0000\u0007 ${'z'.repeat(5000)}`;
  await L.submit({ id: j2b.id, lease: j2b.lease, miner: B, ip: '6.6.6.7', text: long });
  const got = await p;
  check('control characters are taken out and the words are cut at 4000 characters, and a link or an address in them is kept (what a screenshot shows is what is wanted)', got.text.length === 4000 && !/[\u0000\u0007]/.test(got.text) && got.text.startsWith(`see https://example.org/x and 0x${'ab'.repeat(20)}`)); L.close();
}

{ // not vetted like an answer to a visitor
  const L = mk({ vet: () => 'a link that is not in the docs' }); const p = L.enqueue('vision', msgs, { timeoutMs: 3000 }).catch((e) => e);
  const j = await lease(L, A, '7.7.7.7', ['vision'], BIG, BIGMODEL); const r = await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '7.7.7.7', text: 'The page tacit.finance/tac shows an error.' });
  const got = await p;
  check('the visitor-facing checks are not applied to a reading (no strike, no rejection)', r.ok === true && got.text === 'The page tacit.finance/tac shows an error.' && L.stats().banned === 0); L.close();
}

{ // pay, when the operator sets it
  const L = mk({ points: { answer: 1, canary: 1, scan: 1, check: 1, agent: 0, vision: 2 } }); const p = L.enqueue('vision', msgs, { timeoutMs: 3000 }).catch((e) => e);
  const j = await lease(L, A, '8.8.8.8', ['vision'], BIG, BIGMODEL); const r = await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '8.8.8.8', text: 'words' }); await p;
  check('a reading pays what the operator set for it', r.points === 2); L.close();
}

{ // a node that takes the job and goes away: the job goes to another after the picture lease (longer than an ordinary one), and one nobody can read fails
  const L = mk({ leaseMs: 100, visionLeaseMs: 700, maxTries: 2 }); const p = L.enqueue('vision', msgs, { timeoutMs: 5000 }).catch((e) => e);
  const j1 = await lease(L, A, '9.9.9.1', ['vision'], BIG, BIGMODEL);
  await new Promise((r) => setTimeout(r, 350));
  check('a node has the picture lease, not the short ordinary one: after 350 ms (an ordinary lease is 100) the job is still its own', j1 && (await lease(L, B, '9.9.9.2', ['vision'], BIG, BIGMODEL)) === null);
  await new Promise((r) => setTimeout(r, 650));
  const j2 = await lease(L, B, '9.9.9.2', ['vision'], BIG, BIGMODEL);
  check('a lease that is not answered in time is taken back and the job is given to another node', j2 && j2.id === j1.id);
  await L.submit({ id: j2.id, lease: j2.lease, miner: B, ip: '9.9.9.2', error: 'the model answered HTTP 400' });
  const j3 = await lease(L, C, '9.9.9.3', ['vision'], BIG, BIGMODEL); void j3;
  check('after maxTries the caller is told no node could answer', /no node could answer/.test(String((await p).message || await p))); L.close();
}

{ // an answer-only waiter is passed over for a job it cannot take, and takes the next one it can
  const L = mk(); const p = L.enqueue('vision', msgs, { timeoutMs: 3000 }).catch((e) => e);
  const waiting = lease(L, A, '10.0.0.1', ['answer'], BIG, BIGMODEL); const job = await lease(L, B, '10.0.0.2', ['vision', 'answer'], BIG, BIGMODEL);
  check('a node that takes pictures and answers is given the picture while the answer-only node keeps waiting', job && job.kind === 'vision' && (await waiting) === null);
  await L.submit({ id: job.id, lease: job.lease, miner: B, ip: '10.0.0.2', text: 'ok' }); await p; L.close();
}

console.log(fails ? `${fails} FAILED` : 'vision lease: all tests passed'); process.exit(fails ? 1 : 0);
