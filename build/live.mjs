// live.mjs: writes what dapp/lander/contracts.js says is live into the front page: each part's label and way in, its tile, and the two V2 buttons.
import { MOVES, PARTS } from '../dapp/lander/contracts.js';

const ADDRESS = /^0x(?!0{40}$)[0-9a-fA-F]{40}$/;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const link = (href) => `href="${esc(href)}"${/^https:/.test(href) ? ' target="_blank" rel="noopener noreferrer"' : ''}`;
const ARROW = '<span aria-hidden="true">→</span>';

/** What a part's label shows: { live, text, href }. No address is "Soon"; one that is not an address is a slip, and throws. */
export function labelOf(part) {
  if (part.address != null && !ADDRESS.test(part.address)) throw new Error(`dapp/lander/contracts.js: ${part.name}'s address is not one: ${JSON.stringify(part.address)}`);
  const live = part.open === true || part.address != null;
  return { live, text: live ? part.word : 'Soon', href: live ? part.page || `https://etherscan.io/address/${part.address}` : null };
}

/** The page with every part as `parts` has it. Running it on its own result changes nothing. */
export function livePage(html, parts = PARTS, moves = MOVES) {
  const once = (re, to) => { if ((html.match(new RegExp(re.source, 'g')) || []).length !== 1) throw new Error(`index.html: ${re} should be there once`); html = html.replace(re, to); };
  for (const [key, part] of Object.entries(parts)) {
    const { live, text, href } = labelOf(part), word = `<i>${esc(text)}</i>`;
    once(new RegExp(`<(a|span) class="ld-chip(?: live)?" data-part="${key}"[^>]*><i>[^<]*</i></\\1>`),
      () => (live ? `<a class="ld-chip live" data-part="${key}" ${link(href)} aria-label="${esc(`${part.name}: ${text}`)}">${word}</a>` : `<span class="ld-chip" data-part="${key}">${word}</span>`));
    // the way in, last in the part's own step
    once(new RegExp(`(<div class="ld-step">(?:(?!<div class="ld-step">)[^\\n])*data-part="${key}"[^\\n]*?</dl>)(?:<a class="ld-to"[^>]*>[^\\n]*?</a>)?</div>`),
      (_, step) => `${step}${live ? `<a class="ld-to" ${link(href)}>Open ${esc(part.name)} ${ARROW}</a>` : ''}</div>`);
    if (part.tile) {
      const [say, to] = live ? [`Open ${part.name}`, href] : part.tile.until;
      once(new RegExp(`(<li data-tile="${key}">[^\\n]*?</h3>)<p>[^<]*</p><a [^\\n]*?</a></li>`), (_, head) => `${head}<p>${esc(part.tile.text)}${live ? '' : ' Soon, with V2.'}</p><a ${link(to)}>${esc(say)} ${ARROW}</a></li>`);
    }
  }
  for (const k of ['deposit', 'from']) once(new RegExp(`data-move="${k}" href="[^"]*"`), () => `data-move="${k}" href="${esc(moves[k])}"`);
  once(/<p class="ld-note" id="ld-note"[^>]*>[^<]*<\/p>/, () => `<p class="ld-note" id="ld-note"${moves.note ? '' : ' hidden'}>${esc(moves.note || '')}</p>`);
  return html;
}
