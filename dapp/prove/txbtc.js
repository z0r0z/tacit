// /prove/#txbtc: making txBTC locks for TAC. What a lock pays, what it takes, who is ready, and the rounds as they go, read from Ethereum
// through the page's private route (txbtc-chain.js does the reading). The rounds' coordinator adds only where the files are; without it the
// section says all the rest. A read that fails keeps what was last read.
// Joining is here too: the seat's wallet stakes, sends the maker account its gas and names it, with the page's own wallet code (ops.js) doing
// the sending. The maker account is the one in the link its machine prints (#txbtc&maker=0x…), or pasted.
import { CFG, SEL, GAS_WEI, word, readSeats, readRounds, readJoin, joinSteps, payEach, makerStep, roundStatus, tac, span, workMinutes } from '/prove/txbtc-chain.js';
import { encodeAggregate3, decodeAggregate3, MULTICALL3 } from '/starfish/tracker-core.js?cb=aae28498';
import { jsonRpc } from '/json-rpc.js?cb=56a2ec58';
import { keccak_256 } from '/vendor/tacit-deps.min.js';

const NODES = ['https://node.tacit.finance/eth', 'https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io/eth'];
const EVERY = 45_000, SCAN = 'https://etherscan.io/address/';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const addr = (a) => `<a href="${SCAN}${esc(a)}" target="_blank" rel="noopener noreferrer" title="${esc(a)}">${esc(short(a))}</a>`;
const kv = (k, v, small = '') => `<div class="kv"><span>${esc(k)}</span><b>${v}${small ? `<small>${esc(small)}</small>` : ''}</b></div>`;
const STATE = { ready: 'Ready for a draw', 'next epoch': 'Ready from the next epoch', 'not armed': 'No commitment registered', busy: 'Busy with other locks', benched: 'Benched', out: 'Out for good', 'no maker': 'Seat only, makes no locks' };
const hours = (min) => { const h = min / 60; return h < 10 ? `${Math.round(h * 2) / 2}` : `${Math.round(h)}`; };

let rpc = null;
async function reader() {
  if (!rpc) { const { walletRpcFetch } = await import('/private-route.js?cb=5190c3fe'); rpc = jsonRpc(NODES, walletRpcFetch(CFG.chainId)); }
  return rpc;
}
async function readChain() {
  const r = await reader(), block = Number(BigInt(await r('eth_blockNumber', []))), tag = `0x${block.toString(16)}`;
  const many = async (calls) => {
    const out = [];
    for (let i = 0; i < calls.length; i += 120) { const c = calls.slice(i, i + 120); out.push(...decodeAggregate3(await r('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(c) }, tag]), c.length).map((x) => (x.ok ? x.data : null))); }
    return out;
  };
  const terms = await readSeats({ many, block });
  let rounds = await readRounds({ many, keccak: keccak_256, terms });
  if (!rounds.length) rounds = await readRounds({ many, keccak: keccak_256, terms, epochs: 120 });   // a quiet fortnight: the last round is further back
  return { terms, rounds, claims: await readClaims(many, rounds) };
}
const json = (url, ms) => fetch(url, { cache: 'no-cache', credentials: 'omit', signal: AbortSignal.timeout(ms) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

// the address a share's files are at, as a link: a manifest for the parts form, else the web address its maker named
function filesLink(m, kit) {
  const u = String(m?.uri || ''), cid = /^ipfs:\/\/([A-Za-z0-9]{40,120})$/.exec(u)?.[1];
  const href = cid ? `${kit.share.gateway}/${cid}` : /^https:\/\/[A-Za-z0-9._~:/%-]+$/.test(u) ? `${u.replace(/\/$/, '')}/checked.bin` : null;
  return href ? ` · <a href="${esc(href)}" target="_blank" rel="noopener noreferrer">files</a>` : '';
}

// paidEach is the shared reader's name for eachOf (cumulative credit). Only takenOf records claims.
const creditedRound = (rounds) => rounds.find((r) => r.paidEach > 0n);
export async function readClaims(many, rounds) {
  const r = creditedRound(rounds);
  if (!r) return null;
  try {
    // takenOf(bytes32,uint256), at the same block as the credit. At most one lock.
    const values = await many(r.members.map(({ slot }) => ({ to: CFG.draw, data: '0x814fb3fe' + r.seed.slice(2) + word(slot) })));
    if (values.length !== r.members.length || values.some((x) => !/^0x[0-9a-f]{64}$/i.test(x) || BigInt(x) > r.paidEach)) return null;
    return values.map(BigInt);
  } catch { return null; } // Optional read. Never turn an unavailable payment history into zero.
}

export function drawPay({ terms: t, rounds, claims }, minutes) {
  const ready = t.holders.filter((h) => h.state === 'ready'), most = t.drawn + 1;
  const house = ready.some((h) => h.house), outside = ready.filter((h) => !h.house).length;
  const n = Math.min(most, outside + 1), credit = creditedRound(rounds);
  // Mainnet needs the house plus at least one other holder. The reader samples at most 300 seats.
  const gap = t.seatCount > 300 ? 'Partial seat list' : !house ? 'House not ready' : !outside ? 'No other maker ready' : null;
  const estimate = gap ? '' : kv('Estimated work', `about ${hours(workMinutes(n, minutes))} hours on a 128 GB machine`,
    `Make ${minutes.make} min, prove ${minutes.prove} min and check each of ${n} shares for ${minutes.check} min.`);
  return { each: gap ? '—' : `${tac(payEach(t.deposit, t.fee, n))} TAC`,
    sub: gap || `estimated gross per maker if ${n} ready makers are drawn and the lock is reserved`,
    rows: kv('Reserved lock', `${tac(t.deposit)} TAC deposit + ${tac(t.fee / 2n)} TAC, half the fee`,
      'Split evenly before costs. The deposit can be credited separately. Readiness can change and selection is random.')
    + kv('Possible split', `${tac(payEach(t.deposit, t.fee, 2))} TAC each with 2, ${tac(payEach(t.deposit, t.fee, most))} TAC each with ${most}`)
    + estimate
    + (credit ? kv('Newest credited draw', `${esc(short(credit.seed))} · ${tac(credit.paidEach)} TAC credited per slot`,
      claims ? claims.map((v, i) => `Slot ${credit.members[i].slot} claimed ${tac(v)} TAC`).join(' · ') : 'Claims unavailable') : '') };
}
export function drawNext(t, kit) {
  const at = span(t.nextDraw - t.block), n = t.asked.now || t.asked.next, booked = kit?.next?.time && Date.parse(kit.next.time) > Date.now() ? new Date(kit.next.time) : null;
  if (n) return t.nextDraw > t.block ? `${n} ${n === 1 ? 'lock is' : 'locks are'} asked for. The draw opens in about ${at}.` : `${n} ${n === 1 ? 'lock is' : 'locks are'} asked for. The draw is open now.`;
  if (booked) return `The next round is asked for on ${booked.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC.`;
  return 'No lock is asked for right now. A round starts when someone asks for one; ready makers can be selected automatically.';
}
export const drawReady = (t) => t.holders.map((h) => `<div class="kv"><span>${addr(h.holder)}${h.house ? ' · house' : ''}</span><b><i class="dot${h.state === 'ready' ? ' on' : ''}" aria-hidden="true"></i>${esc(STATE[h.state])}</b></div>`).join('');
export function drawRound(r, t, kit, live) {
  const s = roundStatus(r, t.block), where = live?.rounds?.find((x) => x.seed === r.seed);
  const rows = r.members.map((m) => { const st = makerStep(r, m); return `<li data-state="${st.state}"><i aria-hidden="true"></i><span>${addr(m.maker)}${m.slot === 0 ? ' · house' : ''}</span><b>${esc(st.text)}${filesLink(where?.members?.[m.slot], kit)}</b></li>`; }).join('');
  return `<div class="tx-h"><b>Lock ${esc(short(r.seed))}</b><span class="tx-chip${s.live ? ' live' : ''}">${esc(s.text)}</span></div><p class="plan">${esc(s.note)} Drawn ${esc(span(t.block - r.drawnAt))} ago.</p><ul class="tx-m">${rows}</ul>`;
}

let shown = null, kit = null, timer = null, busy = false, wallet = null, mine = null, acting = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
const makerIn = () => $('#tx-maker').value.trim();
const makerNow = () => (isAddr(makerIn()) ? makerIn().toLowerCase() : null);

// the join steps: read through the private route like everything else here, drawn from what the chain says
async function readMine() {
  const r = await reader(), seat = wallet?.S.address || null, maker = makerNow();
  const many = async (calls) => decodeAggregate3(await r('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(calls) }, 'latest']), calls.length).map((x) => (x.ok ? x.data : null));
  mine = await readJoin({ many, seat, maker, multicall: MULTICALL3 });
  return mine;
}
function drawStep(id, s, first) {
  const btn = $(`#tx-${id}-b`), li = btn.closest('li');
  li.classList.toggle('done', !!s.done);
  btn.hidden = !s.button; btn.textContent = s.button || ''; btn.dataset.act = s.act || ''; btn.disabled = !s.act;
  btn.classList.toggle('ghost', !(s.act && first));
  if (btn.getAttribute('aria-busy') !== 'true') $(`#tx-${id}-s`).innerHTML = `${esc(s.text)}${s.short ? ' <a href="/?from=ETH&amp;to=TAC">Get TAC</a>' : ''}`;
}
function drawJoin() {
  if (!shown) return;
  const seat = wallet?.S.address || null, maker = makerNow(), known = mine && mine.seat === seat && mine.maker === maker;
  if ((seat || maker) && !known) return;                    // about another wallet or maker: the next read draws it
  const v = joinSteps({ j: mine || {}, terms: shown.terms, seat, maker });
  if ($('#tx-cmd').textContent !== v.command) $('#tx-cmd').textContent = v.command;
  drawStep('seat', v.seated, true);
  drawStep('link', v.linked, !!v.seated.done || !v.seated.act);
  const bad = makerIn() && !maker; $('#tx-maker').setAttribute('aria-invalid', String(!!bad)); $('#tx-maker-bad').textContent = bad ? 'That is not an address: 0x and 40 characters.' : '';
  clearTimeout(drawJoin.t);
  if (v.linked.waits) drawJoin.t = setTimeout(joinRefresh, 12_000);
}
async function joinRefresh() { if (acting) return; try { await readMine(); } catch { return; } drawJoin(); }

// gas for a call as the chain prices it now, with a quarter more; one that would fail says so before the wallet opens
async function gasFor(tx) {
  const r = await reader();
  try { const g = BigInt(await r('eth_estimateGas', [tx])); return g + g / 4n + 5000n; }
  catch (e) { throw /insufficient funds/i.test(e?.message) ? e : new Error(/revert/i.test(e?.message) ? 'Ethereum would refuse that just now. Nothing was sent.' : 'Ethereum could not be read just now. Nothing was sent; try again in a moment.'); }
}
async function act(id) {
  const btn = $(`#tx-${id}-b`), say = (html) => { $(`#tx-${id}-s`).innerHTML = html; }, what = btn.dataset.act, w = wallet;
  if (what === 'connect') { await w.connect(); return; }
  const seat = w.S.address, maker = makerNow();
  const go = async ({ to, data = '0x', value = 0n }, asking, going) => {
    say(esc(asking));
    const gas = await gasFor({ from: seat, to, data, ...(value ? { value: `0x${value.toString(16)}` } : {}) });
    if (w.S.address !== seat) throw new Error('The wallet changed accounts. Nothing was sent; press it again.');
    const hash = await w.send({ to, data, gas, value });
    say(w.txLink(hash, going));
    if (!w.landed(await w.waitReceipt(hash))) throw new Error('Ethereum refused that transaction. Nothing moved but its fee.');
  };
  // a public node can answer from the block before: wait until it shows what was just done
  const until = async (done) => { for (let i = 0; i < 20; i++) { const j = await readMine().catch(() => null); if (j && done(j)) return j; await sleep(2000); } throw new Error('It went through, and the page does not show it yet. Give it a minute.'); };
  let j = await readMine();
  if (what === 'stake') {
    if (j.seats > 0n) return;
    const stake = shown.terms.stake, two = j.allowance < stake;
    if (two) { await go({ to: j.token, data: SEL.approve + word(CFG.seats) + word(stake) }, `Allow the ${tac(stake)} TAC in your wallet (1 of 2)`, 'Allowing it'); await until((x) => x.allowance >= stake); }
    await go({ to: CFG.seats, data: SEL.join }, `Stake it in your wallet${two ? ' (2 of 2)' : ''}`, 'Staking');
    await until((x) => x.seats > 0n);
  } else if (what === 'gas') {
    await go({ to: maker, value: GAS_WEI }, 'Confirm in your wallet', 'Sending the gas');
    await until((x) => x.gas >= GAS_WEI / 10n || x.actsFor);
  } else if (what === 'name') {
    await go({ to: CFG.draw, data: SEL.enlist + word(maker) }, 'Confirm in your wallet', 'Naming it');
    await until((x) => x.holder);
  }
}
function wireJoin() {
  for (const id of ['seat', 'link']) $(`#tx-${id}-b`).addEventListener('click', (e) => {
    const b = e.currentTarget;
    if (acting || !wallet) return;
    acting = true;
    wallet.busy(b, () => act(id)).finally(() => { acting = false; joinRefresh(); refresh(); });
  });
  const link = () => { const m = new URLSearchParams(location.hash.slice(1)).get('maker'); if (isAddr(m) && m.toLowerCase() !== makerNow()) { $('#tx-maker').value = m; joinRefresh(); } };
  $('#tx-maker').addEventListener('input', () => { drawJoin(); if (makerNow()) joinRefresh(); });
  addEventListener('hashchange', link); addEventListener('tacit:prove-account', joinRefresh);
  link();
}
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    kit ||= await json('/prove/txbtc.json', 15_000);
    if (!kit) throw new Error('no kit');
    const [chain, live] = await Promise.all([readChain(), json(`${kit.coordinator}/round.json`, 12_000)]);
    shown = { ...chain, live: live || shown?.live };
    const { terms: t, rounds } = shown, pay = drawPay(shown, kit.minutes);
    $('#tx-each').textContent = pay.each; $('#tx-sub').textContent = pay.sub; $('#tx-pay').innerHTML = pay.rows;
    $('#tx-next').textContent = drawNext(t, kit);
    $('#tx-ready').innerHTML = drawReady(t);
    $('#tx-rounds').innerHTML = rounds.length ? rounds.slice(0, 3).map((r) => drawRound(r, t, kit, shown.live)).join('') : '<p class="plan">No round in the last two weeks.</p>';
    $('#tx-asof').textContent = `Ethereum block ${t.block.toLocaleString('en-US')}`;
    if (!acting) { await readMine(); drawJoin(); }
  } catch {
    if (!shown) { $('#tx-next').textContent = 'Ethereum could not be read just now. This tries again by itself.'; $('#tx-sub').textContent = ''; }
  } finally { busy = false; }
}
// `getWallet`: the page's wallet (ops.js), which loads on its own time; the rest does not wait for it
export function startTxbtc(getWallet) {
  if (timer) return;
  wireJoin();
  getWallet?.().then((w) => { wallet = w; joinRefresh(); }).catch(() => {});
  const copy = $('#tx-copy');
  copy.addEventListener('click', async () => {
    let said = 'Copied';
    try { await navigator.clipboard.writeText($('#tx-cmd').textContent); } catch { said = 'Select it'; }
    copy.textContent = said; setTimeout(() => { copy.textContent = 'Copy'; }, 1600);
  });
  timer = setInterval(() => { if (!document.hidden && !$('#t-bitcoin').hidden) refresh(); }, EVERY);
  refresh();
}
