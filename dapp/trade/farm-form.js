// The TAC/ETH form as it first stands, before anything is read: trade/farm.js works it, on each page that shows it. It reads nothing and imports nothing, so the build writes the
// same markup into /farm/ (build/build.mjs farmForm), where the whole form is in the first paint and a field can be typed in before the page's script is there.

/** /farm/'s own: the way back from buying TAC leads to it, and it has amounts of ETH a press away. */
export const FARM_PAGE = { buyTac: '/#card=swap:ether:tac&back=tac-eth', quick: ['0.05', '0.1', '0.5'] };
const coin = (k) => `<svg class="tk sm" aria-hidden="true"><use href="#tk-${k}"/></svg>`;

/** What happens to what is put in, for each way in: both coins, or ETH alone. */
export const HOW = {
  pair: 'ETH and TAC go into the pool together, at its price. The pool’s shares come to your wallet: nothing is staked, and you earn TAC in points every day you hold them.',
  eth: 'Only ETH: about half is bought into TAC inside the pool, and both go in at its price. The pool’s shares come to your wallet: nothing is staked, and you earn TAC in points every day you hold them.',
};
/** One figure of the pool: its name, the figure (null: not read yet, and its place says so), and a line under it. */
export const cellHtml = (name, figure, line = '') => `<div><span class="k">${name}</span>${figure == null ? '<b class="num" data-wait>–</b><span class="s">&nbsp;</span>' : `<b class="num">${figure}</b>${line ? `<span class="s">${line}</span>` : ''}`}</div>`;
/** The figures' places, by the names they are drawn under once they are read. */
export const CELLS = ['APR now', 'Points a day', 'Pool size', 'Program ends'];

const field = (id, unit, max) => `<div class="lbl"><span>${unit}</span><button class="linkbtn" type="button" id="${max}" hidden></button></div>
        <div class="amt"><input id="${id}" inputmode="decimal" placeholder="0.00" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" aria-label="${unit} to add"><span class="u">${coin(unit.toLowerCase())}${unit}</span></div>`;
/** The form. `buyTac`: where a wallet with no TAC buys some; `quick`: amounts of ETH a press away, under its field. */
export const farmHtml = ({ buyTac = '/#card=swap:ether:tac', quick = [] } = {}) => `
    <h2 class="eyebrow" id="fm-h"><span class="pairtk">${coin('tac')}${coin('eth')}</span>Earn · TAC / ETH liquidity</h2>
    <div class="fm-stats" id="fm-stats">${CELLS.map((name) => cellHtml(name, null)).join('')}</div>
    <div class="fm-pos" id="fm-pos" hidden></div>
    <div class="status" id="fm-pos-status" role="status"></div>
    <div class="fm-add">
      <h3 id="fm-add-h">Add liquidity</h3>
      <div class="seg" id="fm-mode" role="group" aria-label="What to add" style="margin:2px 0 12px"><button type="button" data-fm="pair" aria-pressed="true">ETH + TAC</button><button type="button" data-fm="eth" aria-pressed="false">ETH only</button></div>
      <div id="fm-eth">${field('fm-amt', 'ETH', 'fm-emax')}${quick.length ? `
        <div class="quick" role="group" aria-label="Amounts of ETH">${quick.map((v) => `<button type="button" data-q="${v}">${v}<small>ETH</small></button>`).join('')}</div>` : ''}</div>
      <div id="fm-tac">${field('fm-tacamt', 'TAC', 'fm-tmax')}</div>
      <p class="note" id="fm-buy" hidden>You hold no TAC in this wallet. <a href="${buyTac.replace(/&/g, '&amp;')}">Buy TAC</a> first: liquidity takes both coins.</p>
      <div class="fm-rcpt" id="fm-rcpt" hidden></div>
      <button class="btn" type="button" id="fm-go">Connect wallet</button>
      <div class="status" id="fm-status" role="status"></div>
      <p class="note fm-how" id="fm-how">${HOW.pair}</p>
    </div>`;
