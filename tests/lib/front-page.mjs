// The front page (and its /tac/ and /spx/ copies) as one text: the HTML with /front/main.js put back where its <script> tag stands, the way the
// page's code read when it was inline, and /front/page.css where the part of it the page carries stands (build/first-styles.mjs). Tests that cut
// functions out of the page, or match its code or its styles, read it through this.
import { readFileSync } from 'node:fs';

const MAIN = new URL('../../dapp/front/main.js', import.meta.url), SHEET = new URL('../../dapp/front/page.css', import.meta.url);
const TAG = /<script type="module" src="\/front\/main\.js(?:\?cb=[0-9a-f]+)?"><\/script>/;
const FIRST = /<!-- first-styles:begin -->[\s\S]*?<!-- first-styles:end -->/;

export function frontPage(path) {
  const html = readFileSync(path, 'utf8').replace(FIRST, () => `<style>\n${readFileSync(SHEET, 'utf8').trimEnd()}\n</style>`);
  if (!TAG.test(html)) return html;
  const main = readFileSync(MAIN, 'utf8');
  return html.replace(TAG, () => `<script type="module">\n${main}</script>`);
}
