// node tools/pr-agent/admin.test.mjs -- a request with a step only a maintainer can take (a multisig call, a deploy, a key): the agent still makes the code or UI change that is its to make and says, in finish's
// `admin`, what the maintainer must do after it. The prompt says so, finish carries it, the pull request and the report show it. Quick: no model, no network.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { specsFor, taskPrompt, makeHands } from './engine.mjs';
import { prBody, reportPayload } from './deliver.mjs';

let fails = 0; const check = (name, cond, detail) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) { fails++; if (detail !== undefined) console.log('     ', JSON.stringify(detail)); } };

const prompt = taskPrompt({ kind: 'request', text: 'Can the FACE collection be listed on the store?' });
check('the request prompt tells the agent that a step only a maintainer can take is not a reason to change nothing, and where to put it', /a step only a maintainer can take/.test(prompt) && /multisig/.test(prompt) && /finish's admin/.test(prompt) && /not a reason to change nothing/.test(prompt));
const spec = specsFor(false).find((t) => t.function.name === 'finish').function;
check('finish takes an optional admin, and says what it is for', Object.hasOwn(spec.parameters.properties, 'admin') && !spec.parameters.required.includes('admin') && /admin \(optional\)/.test(spec.description) && /multisig/.test(spec.description), spec.parameters);

const { tools } = makeHands({ repo: mkdtempSync(path.join(tmpdir(), 'adm-')), noweb: '' });
const f = (a) => tools.finish({ summary: 'List FACE on the shop', ...a });
check('finish carries the admin step on one line, cut to 300 characters; no admin, or an empty one, leaves it out', f({ admin: '  allow()   the\ncollection  on the shop from the multisig ' }).admin === 'allow() the collection on the shop from the multisig' && f({ admin: 'x'.repeat(500) }).admin.length === 300
  && !('admin' in f({})) && !('admin' in f({ admin: '   ' })) && !('admin' in f({ admin: '' })) && f({ admin: 'a b' }).summary === 'List FACE on the shop');
check('it is carried when the run only suggests or finds nothing too', f({ summary: 'SUGGEST: add it to the list', admin: 'allow it' }).admin === 'allow it' && f({ summary: 'NOTHING: why', admin: 'allow it' }).admin === 'allow it');

const task = { id: 'b-x', kind: 'request', text: 'list FACE on the store' }, result = { status: 'pr', summary: 'List FACE on the shop', gates: [{ gate: 'parses', ok: true, note: 'ok' }], files: ['dapp/shop/cards.js'], lines: 4, turns: 9, tokens: 1000 };
const withAdmin = { ...result, admin: 'allow the collection on the shop from the multisig @z0r0z #12' };
const body = prBody({ task, result: withAdmin }), plain = prBody({ task, result });
check('the pull request body names the step for the maintainer (nobody is mentioned, no issue is linked), and has no such line when there is none', /\*\*Needs a maintainer\.\*\* allow the collection on the shop from the multisig @\u200bz0r0z #\u200b12/.test(body) && !/Needs a maintainer/.test(plain) && body.indexOf('Needs a maintainer') > body.indexOf('What changed') && body.indexOf('Needs a maintainer') < body.indexOf('**Checks.**'));
const rp = reportPayload({ task, result: withAdmin, prUrl: 'https://github.com/z0r0z/tacit/pull/5' });
check('the report to the review channel carries it (defanged, up to 300 characters) and only when there is one', rp.admin === 'allow the collection on the shop from the multisig @\u200bz0r0z #\u200b12' && !('admin' in reportPayload({ task, result, prUrl: 'https://github.com/z0r0z/tacit/pull/5' })) && reportPayload({ task, result: { ...result, admin: 'y'.repeat(900) }, prUrl: '' }).admin.length === 300);

console.log(fails ? `\n${fails} FAILED` : '\nadmin: all tests passed'); process.exit(fails ? 1 : 0);
