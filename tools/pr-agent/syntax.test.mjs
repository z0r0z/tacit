// node tools/pr-agent/syntax.test.mjs -- the code agent is told AT ONCE when an edit leaves a file that does not parse, not at the end by the gate: a run once put `export { saleRow };` inside a function, never learned
// it, and was stopped by the parse gate after forty steps. Every replace and create_file checks the file it just wrote (JavaScript only; a .js is read as a module, like the gate does), the edit stays so the
// run can fix it, and finish is refused (twice at most) while an edited file still does not parse. Quick: a throwaway folder and a stand-in for the model, no network.
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeHands, runAgent } from './engine.mjs';

let fails = 0; const check = (name, cond, detail) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) { fails++; if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 700)); } };
const root = () => { const r = mkdtempSync(path.join(tmpdir(), 'syn-')); const put = (rel, text) => { mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); writeFileSync(path.join(r, rel), text); };
  put('dapp/shop/cards-app.js', "export function mountCards() {\n  const saleRow = (x) => `<li>${x}</li>`;\n  function salesHtml() { return saleRow(1); }\n  return salesHtml();\n}\n");
  put('worker/src/thing.cjs', "const a = require('fs');\nmodule.exports = { a };\n");
  put('docs/README.md', '# a note\n\nexport { not javascript }\n'); put('dapp/page.html', '<p>one</p>\n');
  return { r, read: (rel) => readFileSync(path.join(r, rel), 'utf8'), ...makeHands({ repo: r, noweb: '' }) }; };

{ const h = root();
  const bad = h.tools.replace({ path: 'dapp/shop/cards-app.js', old: '  return salesHtml();', new: '  export { saleRow };\n  return salesHtml();' });
  check('an edit that leaves a file that does not parse says so in the same answer: which file, what node says (with the real file name, not a temporary one), and the hint for an export inside a function', /^edited dapp\/shop\/cards-app\.js\n\[This edit left dapp\/shop\/cards-app\.js with a syntax error: /.test(bad) && /syntax error: dapp\/shop\/cards-app\.js:\d+/.test(bad) && !/x\.mjs|private|\/tmp|\/var\//.test(bad) && /export and import can only stand at the top level of a file/.test(bad)
    && /fix it with another replace now/.test(bad), bad);
  check('the edit stays in the file, so the run can fix it', h.read('dapp/shop/cards-app.js').includes('  export { saleRow };'));
  const fixed = h.tools.replace({ path: 'dapp/shop/cards-app.js', old: '  export { saleRow };\n', new: '' });
  check('and the answer to the fixing edit is the plain one again', fixed === 'edited dapp/shop/cards-app.js' && h.read('dapp/shop/cards-app.js').endsWith('return salesHtml();\n}\n'), fixed); }
{ const h = root();
  check('an edit that keeps the file parsing gets the plain answer, nothing added', h.tools.replace({ path: 'dapp/shop/cards-app.js', old: '<li>${x}</li>', new: '<li>${x}!</li>' }) === 'edited dapp/shop/cards-app.js');
  const cjs = h.tools.replace({ path: 'worker/src/thing.cjs', old: 'module.exports = { a };', new: 'module.exports = { a, b: 1 ' });
  check('a .cjs file is read as CommonJS, and a broken one is caught', /syntax error/.test(cjs) && !/export and import/.test(cjs), cjs);
  const h6 = root(), top = h6.tools.replace({ path: 'worker/src/thing.cjs', old: "const a = require('fs');", new: "const a = require('fs');\nwith (a) { }" });
  check('a .cjs file is read as CommonJS: a with statement is fine there (it would not parse as a module, which is strict)', top === 'edited worker/src/thing.cjs', top);
  const md = h.tools.replace({ path: 'docs/README.md', old: 'export { not javascript }', new: 'export { still not javascript' }), html = h.tools.replace({ path: 'dapp/page.html', old: '<p>one</p>', new: '<p>two' });
  check('only JavaScript is checked: a note and a page are left alone', md === 'edited docs/README.md' && html === 'edited dapp/page.html'); }
{ const h = root();
  const bad = h.tools.create_file({ path: 'tests/new-thing.test.mjs', content: "import assert from 'node:assert';\nassert.ok(1;\n" }), good = h.tools.create_file({ path: 'tests/other.test.mjs', content: "import assert from 'node:assert';\nassert.ok(1);\n" });
  check('a new test file is checked the same way: a broken one is created and the run is told, a good one gets the plain answer', /^created tests\/new-thing\.test\.mjs\n\[This edit left tests\/new-thing\.test\.mjs with a syntax error/.test(bad) && good === 'created tests/other.test.mjs', { bad, good }); }
{ const h = root();
  check('finish with nothing edited is not asked about syntax', h.tools.finish({ summary: 'NOTHING: not a code change' }).done === true);
  const h2 = root(); h2.tools.replace({ path: 'dapp/shop/cards-app.js', old: '  return salesHtml();', new: '  export { saleRow };\n  return salesHtml();' });
  const errs = []; for (let i = 0; i < 3; i++) { try { const r = h2.tools.finish({ summary: 'Show the sale price in the recent sales' }); errs.push(r.done ? 'done' : 'other'); } catch (e) { errs.push(e.message); } }
  check('finish is refused while an edited file does not parse, twice at most: then the run is let through and the gates decide', /^not finished: dapp\/shop\/cards-app\.js does not parse \(.*\)\. Fix it with a replace, then call finish\.$/.test(errs[0]) && errs[1] === errs[0] && errs[2] === 'done', errs);
  const h5 = root(); h5.tools.create_file({ path: 'tests/new-thing.test.mjs', content: "import assert from 'node:assert';\nassert.ok(1;\n" });
  let refused5 = ''; try { h5.tools.finish({ summary: 'Add a test' }); } catch (e) { refused5 = e.message; }
  check('a new test file that does not parse holds finish back too', /^not finished: tests\/new-thing\.test\.mjs does not parse/.test(refused5), refused5);
  const h3 = root(); h3.tools.replace({ path: 'dapp/shop/cards-app.js', old: '  return salesHtml();', new: '  export { saleRow };\n  return salesHtml();' }); h3.tools.replace({ path: 'dapp/shop/cards-app.js', old: '  export { saleRow };\n', new: '' });
  check('once the file parses again, finish goes through at once, and the refusal is not counted for a file that was fixed', h3.tools.finish({ summary: 'Show the sale price' }).done === true);
  const h4 = root(); h4.tools.replace({ path: 'dapp/shop/cards-app.js', old: '  return salesHtml();', new: '  export { saleRow };\n  return salesHtml();' });
  let refused = false; try { h4.tools.finish({ summary: 'SUGGEST: I could not finish this' }); } catch { refused = true; }
  check('a SUGGEST or NOTHING with a broken edit in the tree is sent back to fix it too (what is left in the folder is judged by the gates)', refused); }

// ---- inside a run: the model's next turn carries the warning
const serve = (answers) => new Promise((resolve) => { const reqs = []; const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { const body = JSON.parse(b || '{}'); reqs.push(body); const a = answers(reqs.length); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(a)); }); }).listen(0, '127.0.0.1', () => resolve({ srv, reqs, url: `http://127.0.0.1:${srv.address().port}/agent/chat` })); });
const call = (name, args) => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: `c${Math.random().toString(36).slice(2)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
{ const h = root(); const s = await serve((i) => (i === 1 ? call('replace', { path: 'dapp/shop/cards-app.js', old: '  return salesHtml();', new: '  export { saleRow };\n  return salesHtml();' }) : i === 2 ? call('replace', { path: 'dapp/shop/cards-app.js', old: '  export { saleRow };\n', new: '' }) : call('finish', { summary: 'Show the sale price in the recent sales' })));
  try { const r = await runAgent({ repo: h.r, noweb: '', task: { id: 'b-syn', kind: 'request', text: 'show the price' }, model: { url: s.url, token: '', retryMs: 1 }, limits: { turns: 6 } });
    const toolsSeen = (n) => s.reqs[n].messages.filter((m) => m.role === 'tool').map((m) => m.content);
    check('inside a run the model\'s very next turn is told its edit broke the file, and it can fix it and finish (3 steps, no gate failure at the end)', /syntax error/.test(toolsSeen(1)[0]) && r.finish === 'finish' && r.turns === 3 && !/export \{ saleRow \}/.test(h.read('dapp/shop/cards-app.js')), { seen: toolsSeen(1), finish: r.finish, turns: r.turns }); } finally { s.srv.close(); } }

console.log(fails ? `\n${fails} FAILED` : '\nsyntax: all tests passed'); process.exit(fails ? 1 : 0);
