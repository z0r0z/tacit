// build/first-styles.mjs, which picks the styles the front page carries inline out of its sheet (dapp/front/page.css): what it keeps, what it leaves to the sheet, and that it keeps the order.
// That the page looks the same with them as with the whole sheet is tests/front-first-styles.mjs (a browser).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { couldMatch, firstStyles, LATER, pageHolds, readCss, writeCss } from '../build/first-styles.mjs';

const view = (id, inside) => `<section id="${id}" class="v">${inside}</section>`;
const html = `<!doctype html><html lang="en"><head></head><body class="front"><main id="hero" data-kind="a"><h1 class="big">x</h1><a class="go" href="#">go</a></main>`
  + `${LATER.map((id) => view(id, '<div><div class="only-later">y</div></div>')).join('')}<dialog id="ask"><p class="only-ask">z</p></dialog><!-- <i class="in-a-comment"></i> --></body></html>`;
const pick = (css, scripts = []) => firstStyles(css, html, scripts).replace(/\s+/g, ' ').trim();

// reading and writing a sheet loses nothing but its comments
assert.deepEqual(readCss('/* a { } */ a{b:c} @media (x){ d{e:"}"} } @import "q;r"; p{background:url(data:x;{y)}').map((r) => [r.type, r.head]), [['rule', 'a'], ['group', '@media (x)'], ['stmt', '@import "q;r"'], ['rule', 'p']]);
assert.throws(() => readCss('a { b: c'), /never closes/); assert.throws(() => readCss('a { } b'), /ends inside/);
const sheet = readFileSync(new URL('../dapp/front/page.css', import.meta.url), 'utf8'), all = readCss(sheet);
assert.equal(writeCss(readCss(writeCss(all))), writeCss(all), 'the front page\'s own sheet reads back as it was written');

// kept: what the page as it first stands could match, by its markup or by a word of a script that runs early
assert.equal(pick('.big{a:1} .nope{a:2} #hero .go{a:3} #hero .nope{a:4} h1,.nope{a:5}'), '.big {a:1} #hero .go {a:3} h1,.nope {a:5}');
assert.equal(pick('.drawn{a:1} [data-later-on] i{a:2}'), ''); assert.equal(pick('.drawn{a:1} [data-later-on] i{a:2}', ['el.className = "drawn"; el.dataset.laterOn = 1;']), '.drawn {a:1} [data-later-on] i {a:2}');
// left to the sheet: what only another view, a dialog or a comment holds; the rule that hides the view itself is needed
assert.equal(pick('.only-later{a:1} .only-ask{a:2} .in-a-comment{a:3}'), '');
assert.equal(pick(`#${LATER[0]}{display:none} #ask{b:1}`), `#${LATER[0]} {display:none} #ask {b:1}`);
// :not() asks for nothing, :is() and :has() ask for one of theirs, an attribute is asked for with its value, a state the page sets as it is used always could be
assert.equal(pick('.big:not(.nope){a:1} .big:has(.nope){a:2} main:has(> .nope, .big){a:3} [data-kind="a"]{a:4} [data-kind="b"]{a:5} .go[aria-pressed="true"]{a:6} a.go::before{a:7}'),
  '.big:not(.nope) {a:1} main:has(> .nope, .big) {a:3} [data-kind="a"] {a:4} .go[aria-pressed="true"] {a:6} a.go::before {a:7}');
// a group is kept for the rules in it, keyframes for a rule that names them, and the order never changes
assert.equal(pick('@media (max-width:9px){.nope{a:1}.big{a:2}} @media print{.nope{a:3}} @keyframes up{to{a:4}} @keyframes never{to{a:5}} .go{animation:up 1s} .big{a:6}').replace(/\n/g, ''),
  '@media (max-width:9px) { .big {a:2} } @keyframes up {to{a:4}} .go {animation:up 1s} .big {a:6}');
assert.throws(() => pageHolds(html.replace(`id="${LATER[1]}"`, 'id="moved"'), []), new RegExp(`no #${LATER[1]}`), 'a view that was renamed stops the build');
assert.ok(couldMatch('.a\\:b', { word: (w) => w === 'a:b', attr: () => false }));

// every rule the page carries is the sheet's, in the sheet's order
const carried = /<!-- first-styles:begin -->\n<style>\n([\s\S]*?)<\/style>/.exec(readFileSync(new URL('../dapp/index.html', import.meta.url), 'utf8'))[1];
const flat = (list, at = '') => list.flatMap((r) => (r.type === 'group' ? flat(r.rules, `${at}${r.head}|`) : [`${at}${r.head}{${r.body ?? ''}`])), from = flat(all);
let at = -1;
for (const r of flat(readCss(carried))) { at = from.indexOf(r, at + 1); assert.ok(at >= 0, `the page carries a rule out of place, or one page.css does not have: ${r.slice(0, 90)}`); }
console.log(`first styles: ok (${flat(readCss(carried)).length} of ${from.length} rules are carried)`);
