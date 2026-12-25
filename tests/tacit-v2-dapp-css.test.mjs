// The one-file dapp leaves out style rules that can match nothing on the page. What it must not leave out: a rule on a data- attribute the script sets
// through `dataset`, and keyframes an animation names.
//   node --test tests/tacit-v2-dapp-css.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pruneCss } from '../build/tacit-v2-dapp/prune-css.mjs';

test('a data- attribute set through dataset and keyframes an animation names are kept', () => {
  const css = 'body[data-out-on="1"] .go{display:none}[data-gone]{color:red}.bar{animation:v2-working 1s infinite}@keyframes v2-working{to{opacity:1}}@keyframes unused{to{opacity:0}}.none{color:red}';
  const { css: out, dropped } = pruneCss(css, '<div class="go bar"></div><body>document.body.dataset.outOn = "1";');
  assert.ok(out.includes('[data-out-on="1"]'), 'the dataset rule');
  assert.ok(out.includes('@keyframes v2-working'), 'the keyframes in use');
  assert.deepEqual(dropped.map((d) => d.trim()), ['[data-gone]', '@keyframes unused', '.none']);
});
