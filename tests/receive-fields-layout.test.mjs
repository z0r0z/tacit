// The TAC page's Receive tab asks for an amount and, optionally, what the payment is for and the receiver's name. Its two optional fields sat side by side in boxes with long placeholders
// ("your name (.wei), optional") that ran out of room on a narrower card and were cut off mid-word. Each now has a short label over a hairline like the amount's, a short placeholder, and a grid
// that wraps to one column when two do not fit, so no placeholder has to explain itself or fit.
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const tac = read('dapp/front/tac.js'), page = read('dapp/index.html') + read('dapp/front/page.css');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = tac.indexOf('class="tcd-linkin"'), z = tac.indexOf('id="tcd-req-go"', a);
const block = tac.slice(a, z);
ok(a > 0 && z > a, 'the optional fields are found in the Receive form');
for (const id of ['tcd-link-for', 'tcd-link-name']) {
  ok(new RegExp(`<label class="tcd-opt" for="${id}"><span>[^<]+<small>optional</small></span><input id="${id}"`).test(block), `${id}: a visible label with the word optional, tied to its input`);
  const ph = new RegExp(`id="${id}"[^>]*placeholder="([^"]*)"`).exec(block)?.[1];
  ok(ph && ph.length <= 20, `${id}: the placeholder is short enough for a narrow field (${ph ? `"${ph}", ${ph.length} characters` : 'none'})`);
  const al = new RegExp(`id="${id}"[^>]*aria-label="([^"]*)"`).exec(block)?.[1], lab = new RegExp(`for="${id}"><span>([^<]+)<`).exec(block)?.[1];
  ok(al && lab && al.toLowerCase().includes(lab.toLowerCase()), `${id}: the spoken name contains the visible label (${lab} / ${al})`);
}
ok(!/placeholder="What for \(optional\)"|placeholder="your name \(\.wei\), optional"/.test(tac), 'the long placeholders are gone');

const css = (sel) => { const m = new RegExp(`\\n${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(page); return m ? m[1] : ''; };
ok(/repeat\(auto-fit, minmax\(min\(100%, 13rem\), 1fr\)\)/.test(css('.tcd-linkin')), 'the fields share a row only while each has 13rem, else they stack');
const inp = css('.tcd-linkin input');
ok(/border: 0; border-bottom: 1px solid var\(--hair-2\)/.test(inp) && /background: none/.test(inp), 'the inputs are a hairline like the amount, not a boxed field');
ok(/font-size: 16px/.test(inp), 'and keep 16px, so a phone does not zoom the page on focus');
ok(!/\.tcd-linkin \{ grid-template-columns: 1fr; \}/.test(page), 'no viewport rule forces the old two columns or one');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
