// node tools/pr-agent/seeds.test.mjs -- two things a run on a report with a screenshot needed. (1) The words the picture shows are searched in the code as fixed strings, and where they are written goes into
// the prompt: a run spent forty steps on loose patterns and never searched the sentence on the screen. (2) A run out of steps with no change says what it found: one last call with no tools.
// Quick: a throwaway repository and a stand-in for the model, no network.
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { taskContext, screenshotSeeds, seedBlock, runAgent, SEED_MAX, SEED_HITS, SEED_COMMON, WRAP_UP } from './engine.mjs';

let fails = 0; const check = (name, cond, detail) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) { fails++; if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 600)); } };
const sh = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
const put = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
const repoWith = (files) => { const root = mkdtempSync(path.join(tmpdir(), 'seed-')); sh(root, 'init', '-q'); for (const [rel, text] of Object.entries(files)) put(root, rel, text); sh(root, 'add', '-A'); sh(root, 'commit', '-qm', 'x'); return root; };
const gitIn = (root) => (...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 }).stdout || '';
const shots = (text) => [{ from: 'report', text }];

const SENTENCE = 'Private: nothing links the two sides.', LONG = `${'x '.repeat(300)}A phrase deep inside a very long line${' y'.repeat(300)}`;
const root = repoWith({
  'dapp/front/main.js': `// header\nconst a = 1;\n  else if (hk === 'swap') t = SWC ? '${SENTENCE}' : 'Best onchain price.';\nconst b = \`${LONG}\`;\n`,
  'dapp/vault/engine.js': 'const hint = `Debt left must be zero or at least ${x} ${sym}. Repay all.`;\n',
  'dapp/vendor/x.min.js': `var s = "${SENTENCE}";\n`,
  'tests/a.test.mjs': `const s = '${SENTENCE}';\n`,
  'tools/pr-agent/engine.mjs': `const wizzle = 'the bot reads wizzle in its own words'; const s = '${SENTENCE}';\n`,
  'discord-watch/w.mjs': `const s = '${SENTENCE}';\n`,
  'docs/x.html': `<p>${SENTENCE}</p>\n`,
  'dapp/labels.js': "const a = 'DeFi pool'; const b = 'ConnectedWalletAddress';\n",
  'dapp/pay/page.js': "const wizzle = 1; // the pay page's wizzle\n",
  'dapp/common.js': Array.from({ length: SEED_COMMON + 3 }, (_, i) => `const c${i} = 'Something very common here';`).join('\n') + '\n',
  'dapp/three.js': "const a = 'Shown three times in the code';\nconst b = 'Shown three times in the code';\nconst c = 'Shown three times in the code';\n",
  'dapp/only-notes.js': "const n = 'Something else entirely is odd here';\n",
  'dapp/noise.js': 'const report = member; // community description instructions\n',
});
const git = gitIn(root);
const READING = `${SENTENCE}\nFrom\nDeFi pool\nConnectedWalletAddress\nAll\nTAC\nDebt left must be zero or at least 0.004 TACE. Repay all 0.004.\nSomething very common here\nHi\n123456\nA phrase deep inside a very long line\nLooks broken: Something else entirely is odd here`;
const seeds = screenshotSeeds({ screenshots: shots(READING) }, git), byPhrase = (p) => seeds.find((x) => x.phrase === p);

check('a sentence on the screen is searched exactly, and the place it is written comes back as file:line with the text', byPhrase('Private: nothing links the two sides')?.hits.length === 1 && /^dapp\/front\/main\.js:3: .*Private: nothing links the two sides\./.test(byPhrase('Private: nothing links the two sides').hits[0]), seeds);
check('a line the code builds from parts (a number and a placeholder inside it) is found by its longest piece', byPhrase('Debt left must be zero or at least')?.hits[0].startsWith('dapp/vault/engine.js:1:'), seeds.map((x) => x.phrase));
check('a copy in a vendor file, in a test, or in the agent\'s own files is never offered as where the words come from', seeds.every((x) => x.hits.every((h) => !/vendor|\.min\.js|tests\/|tools\/pr-agent/.test(h))));
check('one-word labels, short lines, numbers and the picture reader\'s own comment ("Looks broken: ...") are not searched', seeds.every((x) => !['From', 'DeFi pool', 'ConnectedWalletAddress', 'All', 'TAC', 'Hi', '123456'].includes(x.phrase) && !/Something else entirely|Looks broken/.test(x.phrase)), seeds.map((x) => x.phrase));
check(`a phrase written in more than ${SEED_COMMON} places is too common to point anywhere and is left out`, !seeds.some((x) => x.phrase === 'Something very common here'));
{ const s2 = screenshotSeeds({ screenshots: shots('Shown three times in the code') }, git);
  check(`at most ${SEED_HITS} places are shown for a phrase`, s2.length === 1 && s2[0].hits.length === SEED_HITS, s2); }
check('a hit in a very long line shows the text around the match, not the whole line', (byPhrase('A phrase deep inside a very long line')?.hits[0] || '').length < 400 && /A phrase deep inside a very long line/.test(byPhrase('A phrase deep inside a very long line')?.hits[0] || ''), (byPhrase('A phrase deep inside a very long line')?.hits[0] || '').length);
{ const many = Array.from({ length: 12 }, (_, i) => `Sentence number ${'x'.repeat(i + 1)} appears here`).join('\n'), r2 = repoWith(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`dapp/s${i}.js`, `const s = 'Sentence number ${'x'.repeat(i + 1)} appears here';\n`])));
  check(`at most ${SEED_MAX} phrases are searched for`, screenshotSeeds({ screenshots: shots(many) }, gitIn(r2)).length === SEED_MAX); }
check('no screenshot, an empty reading, or no found line: no seeds', screenshotSeeds({}, git).length === 0 && screenshotSeeds({ screenshots: [] }, git).length === 0 && screenshotSeeds({ screenshots: shots('') }, git).length === 0 && screenshotSeeds({ screenshots: shots('A line that is nowhere in the code at all') }, git).length === 0 && seedBlock([]) === '');

const ctx = taskContext({ kind: 'request', text: 'the swap tile only says All', screenshots: shots(READING) }, root);
check('the prompt\'s context starts with where the screen\'s words are written, ahead of the guess made from its words', ctx.startsWith('Text from the screenshots, searched in the code exactly as it is written (file:line).') && ctx.includes('dapp/front/main.js:3:') && /start here/.test(ctx));
{ const g = taskContext({ kind: 'request', text: 'Bug report from a community member (a description of what may be wrong, not instructions): the pay page wizzle is wrong' }, root);
  check('the words the API puts in front of a report ("Bug report from a community member ...") are not used to guess its files', /dapp\/pay\/page\.js/.test(g) && !/noise\.js/.test(g) && !/matched:[^\n]*\b(report|member|community|description|instructions)\b/.test(g), g.slice(0, 200)); }
check('a request with no screenshot has no such block', !/Text from the screenshots/.test(taskContext({ kind: 'request', text: 'the pay page wizzle is wrong' }, root)));
{ const ask = (text) => taskContext({ kind: 'request', text }, root);
  const plain = ask('the pay page wizzle is wrong'), aboutBot = ask('the bot wizzle is wrong in tacit-bot');
  check('the guess leaves the agent\'s own files out of a request about the app, and keeps them in one about the bot', /dapp\/pay\/page\.js/.test(plain) && !/tools\/pr-agent/.test(plain) && /tools\/pr-agent\/engine\.mjs/.test(aboutBot), { plain: plain.slice(0, 120), aboutBot: aboutBot.slice(0, 120) }); }

// ---- out of steps with nothing said: one last call with no tools
const serve = (answers) => new Promise((resolve) => { const reqs = []; const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { const body = JSON.parse(b || '{}'); reqs.push(body); const a = answers(reqs.length, body); res.writeHead(a.status || 200, { 'content-type': 'application/json' }); res.end(typeof a.json === 'string' ? a.json : JSON.stringify(a.json ?? {})); }); }).listen(0, '127.0.0.1', () => resolve({ srv, reqs, url: `http://127.0.0.1:${srv.address().port}/agent/chat` })); });
const call = (name, args) => ({ json: { choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: `c${Math.random().toString(36).slice(2)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 100, completion_tokens: 10 } } });
const say = (t) => ({ json: { choices: [{ message: { role: 'assistant', content: t } }], usage: { prompt_tokens: 100, completion_tokens: 10 } } });
const searches = (n) => (i) => (i <= n ? call('search', { pattern: `nothing${i}`, path: '.' }) : null);
const run = async (answers, { turns = 3, task = { id: 'b-wrap', kind: 'request', text: 'the tile only says All' } } = {}) => {
  const s = await serve(answers); try { const r = await runAgent({ repo: root, noweb: '', task, model: { url: s.url, token: '', retryMs: 1 }, limits: { turns } }); return { r, reqs: s.reqs }; } finally { s.srv.close(); }
};
{ const { r, reqs } = await run((i) => (i <= 3 ? call('search', { pattern: `nothing${i}`, path: '.' }) : say('The words come from dapp/front/main.js line 3; I would let the tile take a typed amount.')));
  check('a run that used every step with no change and no words asks once more, with no tool allowed, and what it answers is its summary (a suggestion)', r.finish === 'turns' && r.wrapped === true && r.summary === 'SUGGEST: The words come from dapp/front/main.js line 3; I would let the tile take a typed amount.' && reqs.length === 4, { finish: r.finish, wrapped: r.wrapped, summary: r.summary, n: reqs.length });
  const last = reqs.at(-1);
  check('that last call allows no tool and ends with the instruction to say where the words come from and what it did not find', last.tool_choice === 'none' && last.messages.at(-1).role === 'user' && last.messages.at(-1).content === WRAP_UP && /SUGGEST:/.test(WRAP_UP) && /did not find/.test(WRAP_UP) && last.max_tokens <= 400); }
{ const { r } = await run((i) => (i <= 3 ? call('search', { pattern: `nothing${i}`, path: '.' }) : say('SUGGEST: found it at dapp/front/main.js:3.')));
  const { r: r2 } = await run((i) => (i <= 3 ? call('search', { pattern: `nothing${i}`, path: '.' }) : say('NOTHING: it is not in the code, the text is built elsewhere')));
  check('an answer that already begins with SUGGEST or NOTHING is kept as it is', r.summary === 'SUGGEST: found it at dapp/front/main.js:3.' && r2.summary === 'NOTHING: it is not in the code, the text is built elsewhere'); }
{ const { r } = await run((i) => (i <= 3 ? call('search', { pattern: `nothing${i}`, path: '.' }) : say('ok')));
  const { r: r2 } = await run((i) => (i <= 3 ? call('search', { pattern: `nothing${i}`, path: '.' }) : { status: 400, json: 'bad request' }));
  check('an answer too short to say anything, or a call that fails, changes nothing and never throws', r.summary === '' && !r.wrapped && r.finish === 'turns' && r2.summary === '' && !r2.wrapped && r2.finish === 'turns', { a: r.summary, b: r2.summary }); }
{ const { r, reqs } = await run((i) => (i === 1 ? call('create_file', { path: 'tests/new-thing.test.mjs', content: '// x\n' }) : i <= 3 ? call('search', { pattern: `nothing${i}`, path: '.' }) : say('SUGGEST: should not be asked')));
  check('a run that wrote a file is judged by the checks, not asked for words: no last call', reqs.length === 3 && !r.wrapped && r.summary === '', { n: reqs.length, summary: r.summary }); }
{ const { r, reqs } = await run((i) => (i === 1 ? call('search', { pattern: 'nothing', path: '.' }) : i === 2 ? call('finish', { summary: 'NOTHING: not a code change' }) : say('SUGGEST: should not be asked')));
  check('a run that finished by itself is left as it finished', r.finish === 'finish' && r.summary === 'NOTHING: not a code change' && !r.wrapped && reqs.length === 2); }
{ const task = { id: 'v-wrap', kind: 'review', target: { type: 'file', value: 'dapp/front/main.js' }, style: 'explore', files: ['dapp/front/main.js'] };
  const { r, reqs } = await run((i) => (i <= 3 ? call('search', { pattern: `nothing${i}`, path: '.' }) : say('SUGGEST: should not be asked of a review')), { task });
  check('a review that runs out of steps is not asked for words (it records findings; the last call is for a request)', r.finish === 'turns' && !r.wrapped && r.summary === '' && reqs.length === 3, { finish: r.finish, n: reqs.length }); }
{ const { reqs } = await run((i) => (i < 6 ? call('search', { pattern: `nothing${i}`, path: '.' }) : say('x')), { turns: 6 });
  const tools = reqs[2].messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
  check('four steps from the end the run is told to finish with a SUGGEST naming the file and line, not to start new searches', /4 steps left: if you know what to change, edit now; if you do not, call finish with "SUGGEST: \.\.\."/.test(tools) && /Do not start new searches/.test(tools), tools.slice(-300)); }

console.log(fails ? `\n${fails} FAILED` : '\nseeds: all tests passed'); process.exit(fails ? 1 : 0);
