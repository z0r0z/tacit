// node tools/pr-agent/netspek.test.mjs -- the pull request text in the team's private pidgin. The translator is not in this repository: the runner asks the API for it (POST /pr-agent/netspek), and
// keeps the plain text whenever that does not work. Quick: a stand-in for the API, no network.
import { encodeViaApi, encodePrText } from './netspek.mjs';
import { deliverPr, prTitle } from './deliver.mjs';

let fails = 0; const check = (name, cond, detail) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) { fails++; if (detail !== undefined) console.log('     ', JSON.stringify(detail)); } };
const calls = [];
const api = (answer) => async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); const a = typeof answer === 'function' ? answer(calls.at(-1)) : answer; if (a instanceof Error) throw a; return { ok: a.status === 200, status: a.status, json: async () => a.body }; };
const good = (c) => ({ status: 200, body: { ok: true, texts: c.body.texts.map((t) => `NK ${t}`) } });
const base = { api: 'https://api.example/', secret: 's3cret' };

{ calls.length = 0; const out = await encodeViaApi({ ...base, texts: ['a title', 'a body'], fetchImpl: api(good) });
  check('it asks the API once, over the secret, with the texts as they are, and gives back what comes back', out?.join('|') === 'NK a title|NK a body' && calls.length === 1 && calls[0].url === 'https://api.example/pr-agent/netspek' && calls[0].init.headers.authorization === 'Bearer s3cret' && calls[0].body.texts.join('|') === 'a title|a body', calls[0]); }
{ const none = async (a) => encodeViaApi({ ...base, texts: ['a', 'b'], fetchImpl: api(a) });
  check('anything but a clean answer keeps the plain text (null): a refusal, no translator (503), an error, no network, a body that is not the right shape', (await none({ status: 401, body: {} })) === null && (await none({ status: 503, body: { ok: false } })) === null
    && (await none(new Error('fetch failed'))) === null && (await none({ status: 200, body: { ok: false, texts: ['x', 'y'] } })) === null && (await none({ status: 200, body: { ok: true, texts: ['x'] } })) === null
    && (await none({ status: 200, body: { ok: true, texts: ['x', ''] } })) === null && (await none({ status: 200, body: { ok: true, texts: ['x', 7] } })) === null && (await none({ status: 200, body: {} })) === null
    && (await none({ status: 500, body: { ok: true, texts: ['x', 'y'] } })) === null); }
{ calls.length = 0;
  check('with no API, no secret or no texts it does not even ask', (await encodeViaApi({ api: '', secret: 's', texts: ['a'], fetchImpl: api(good) })) === null && (await encodeViaApi({ api: 'https://x', secret: '', texts: ['a'], fetchImpl: api(good) })) === null && (await encodeViaApi({ ...base, texts: [], fetchImpl: api(good) })) === null && calls.length === 0); }
{ const enc = await encodePrText({ ...base, title: 'a title', body: 'a body', fetchImpl: api((c) => ({ status: 200, body: { ok: true, texts: ['hola @someone #12 titulo', 'cuerpo @team and #345\nline two'] } })) });
  check('the pull request text that comes back is made safe like the plain one was: nothing is mentioned or linked to an issue, the title is one line of at most 100 characters', enc?.title === 'hola @\u200bsomeone #\u200b12 titulo' && enc.body === 'cuerpo @\u200bteam and #\u200b345\nline two', enc);
  const long = await encodePrText({ ...base, title: 't', body: 'b', fetchImpl: api(() => ({ status: 200, body: { ok: true, texts: ['x'.repeat(300) + '\ny', 'b'] } })) });
  check('a long title with a line break is cut and joined', long.title.length <= 100 && !long.title.includes('\n'));
  check('and null when the API cannot', (await encodePrText({ ...base, title: 't', body: 'b', fetchImpl: api({ status: 503, body: {} }) })) === null); }
{ const task = { id: 'b-test', kind: 'request', text: 'the send button does nothing' }, result = { summary: 'Fix the send button on the pay page', gates: [{ gate: 'parses', ok: true, note: '1 file(s)' }], files: ['dapp/pay/a.js'], lines: 2, turns: 5, tokens: 1000, status: 'pr' };
  const plain = deliverPr({ repo: '.', task, result, dryRun: true }), enc = deliverPr({ repo: '.', task, result, dryRun: true, encoded: { title: 'arregla boton', body: 'cuerpo' } });
  check('a pull request is plain unless the API wrote it: the encoded title and body replace the plain ones (and so the commit line, which is the title)', plain.title === prTitle(result.summary) && plain.body.startsWith('Opened by tacit-bot') && enc.title === 'arregla boton' && enc.body === 'cuerpo' && enc.branch === plain.branch);
  check('an encoded text that is empty is not used', deliverPr({ repo: '.', task, result, dryRun: true, encoded: { title: '', body: '' } }).title === plain.title); }

console.log(fails ? `\n${fails} FAILED` : '\nnetspek: all tests passed'); process.exit(fails ? 1 : 0);
