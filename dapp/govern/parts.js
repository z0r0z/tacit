// What the Vote page's list and the holder's card are drawn with: the proposals open now, how the others came out, and each wallet's way in. Strings of markup, no DOM and no
// imports: app.js puts them on the page, and the build writes the first of them into it (build/build.mjs voteCards), so the page has its shape before a script has run.

const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => MAP[c]);
export const big = (x) => { try { return BigInt(x || '0'); } catch { return 0n; } };
export const pctOf = (w, sum) => (sum > 0n ? Number((w * 1000n) / sum) / 10 : 0);
export const totals = (p) => (p.tally?.totals || []).map(big);
const grouped = (n) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
// an amount as the list says it: whole TAC from 100 up, two decimals at most under that
export function tac(base) {
  const n = big(base);
  if (n >= 10000000000n) return grouped((n + 50000000n) / 100000000n);
  const frac = (n % 100000000n).toString().padStart(8, '0').slice(0, 2).replace(/0+$/, '');
  return `${n / 100000000n}${frac ? `.${frac}` : ''}`;
}

// The yes / no / abstain rule of a new proposal (govChoiceSide in worker/src/governance.js): every choice is on a side, "Yes" or "Yes: …",
// "No" or "No: …", and "Abstain" once. The sides decide: it passes when the quorum is met and Yes holds more TAC than No, and Abstain counts
// toward the quorum only. A proposal opened before the rule carries no `choice_rule` and is counted choice by choice, as it always was.
export const CHOICE_RULE = 'yes-no-abstain-1';
export const SIDES = [['yes', 'Yes'], ['no', 'No'], ['abstain', 'Abstain']];
export const sideOf = (c) => (c === 'Abstain' ? 'abstain' : c === 'Yes' || /^Yes: \S/.test(c) ? 'yes' : c === 'No' || /^No: \S/.test(c) ? 'no' : null);
// the TAC on each side of a proposal opened under the rule (t: its totals), or null for one opened before it
export const sidesOf = (p, t) => {
  if (p?.choice_rule !== CHOICE_RULE) return null;
  const sd = { yes: 0n, no: 0n, abstain: 0n };
  (p.choices || []).forEach((c, i) => { const k = sideOf(c); if (k) sd[k] += t[i] ?? 0n; });
  return sd;
};
// a choice of a proposal from before the rule, by how it begins ("Yes, at a 10% fee"); null for one that is neither ("Logo B")
const looksLike = (c) => (/^yes\b/i.test(c) ? 'yes' : /^no\b/i.test(c) ? 'no' : /^abstain\b/i.test(c) ? 'abstain' : null);

// Who leads, or led: the larger side under the rule, the largest choice before it. { word, pct, side }, or null with no TAC voted.
export function leadOf(p) {
  const t = totals(p), sum = t.reduce((a, b) => a + b, 0n), sd = sidesOf(p, t);
  if (sum <= 0n) return null;
  if (sd) {
    const k = sd.yes > sd.no ? 'yes' : sd.no > sd.yes ? 'no' : sd.yes > 0n ? 'level' : 'abstain';
    return k === 'level' ? { word: 'Yes and No level', pct: null, side: null } : k === 'abstain' ? { word: 'Abstain only', pct: null, side: null } : { word: k === 'yes' ? 'Yes' : 'No', pct: pctOf(sd[k], sum), side: k };
  }
  let b = 0; t.forEach((w, i) => { if (w > t[b]) b = i; });
  const c = String(p.choices?.[b] ?? ''), side = looksLike(c);
  return { word: side ? { yes: 'Yes', no: 'No', abstain: 'Abstain' }[side] : c, pct: pctOf(t[b], sum), side };
}
// How a closed proposal came out. Under the rule `passed` means Yes won. Before it, it meant only that the quorum was met, whichever choice had the most TAC:
// a "No" that won is a proposal that did not pass, and is said so.
export const passedOf = (p) => p.status === 'closed' && !!p.result?.passed && (p.result.choice_rule === CHOICE_RULE || looksLike(String(p.result.winner_choice ?? '')) !== 'no');

// the TAC voted as one bar: Yes, then No, then Abstain, each as long as its share; one length for a proposal whose choices are not of that kind
function bar(p) {
  const t = totals(p), sum = t.reduce((a, b) => a + b, 0n), ks = (p.choices || []).map(p.choice_rule === CHOICE_RULE ? sideOf : looksLike);
  const sd = { yes: 0n, no: 0n, abstain: 0n };
  if (sum <= 0n) return '<span class="mini"></span>';
  if (ks.some((k) => !k)) return `<span class="mini"><i style="width:${leadOf(p).pct ?? 0}%"></i></span>`;
  ks.forEach((k, i) => { sd[k] += t[i] ?? 0n; });
  return `<span class="mini">${SIDES.filter(([k]) => sd[k] > 0n).map(([k]) => `<i class="${k}" style="width:${pctOf(sd[k], sum)}%"></i>`).join('')}</span>`;
}
const leadLine = (p) => { const l = leadOf(p); return !l ? '<span class="lead mute">No votes yet</span>' : `<span class="lead">${esc(l.word)}${l.pct == null ? '' : ` · ${l.pct}%`}</span>`; };
const votesOf = (p) => { const t = p.tally || {}; return t.voters ?? (t.private_voters || 0) + (t.public_voters || 0) + (t.chain_voters || 0); };
const count = (n, one) => `${grouped(BigInt(Math.max(0, Math.trunc(Number(n) || 0))))} ${one}${Number(n) === 1 ? '' : 's'}`;
// "Dec 15", and the year as well once the day is most of a year away
export const day = (ts, now = Date.now() / 1000) => new Date(ts * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(now - ts > 300 * 86400 ? { year: 'numeric' } : {}) });
export function left(endsAt, now = Date.now() / 1000) {
  const s = Math.floor(endsAt - now);
  if (s <= 0) return 'ended';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${h}h left` : h > 0 ? `${h}h ${m}m left` : `${m}m left`;
}

const MARKS = { yes: 'M6 12.6l4 4L18.2 8', no: 'M7.5 7.5l9 9m0-9l-9 9', wait: 'M12 6.8V12l3.4 2.2' };
export const mark = (k) => `<span class="mk ${k}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${MARKS[k]}"/></svg></span>`;
export const outcomeWord = (p) => (p.status === 'ended' ? 'Result to be recorded' : passedOf(p) ? 'Passed' : 'Did not pass');

// a proposal open now
function liveCard(p, face) {
  const tl = p.tally || {}, q = big(p.quorum), sum = big(tl.total_weight);
  return `<a class="prop live" href="#${esc(p.id)}">
    <span class="prop-top"><span class="pill live">Open</span><span class="mute">${esc(left(p.voting_ends_at))}</span></span>
    <span class="prop-t">${face(p.proposer_pubkey, 36)}<b>${esc(p.title)}</b></span>
    ${bar(p)}
    <span class="prop-meta"><span>${leadLine(p)}<span class="mute">${esc(tac(tl.total_weight))} TAC · ${tl.private_voters || 0} Bitcoin · ${tl.public_voters || 0} Ethereum${tl.chain_voters ? ` · ${tl.chain_voters} Tacit chain` : ''}</span></span><span class="go">Vote</span></span>${
    q > 0n ? `<span class="prop-q mute">${sum >= q ? `Quorum of ${esc(tac(q))} TAC met` : `${esc(tac(q - sum))} TAC more to reach its quorum of ${esc(tac(q))}`}</span>` : ''}</a>`;
}
// one that has ended: how it came out, and by how much
const doneRow = (p) => `<a class="prop done" href="#${esc(p.id)}">${mark(p.status === 'ended' ? 'wait' : passedOf(p) ? 'yes' : 'no')}
    <span class="prop-t"><b>${esc(p.title)}</b><small>${outcomeWord(p)} · ${esc(day(p.voting_ends_at))} · ${count(votesOf(p), 'vote')}</small></span>
    <span class="prop-r"><span class="prop-meta">${leadLine(p)}<span class="mute">${esc(tac(p.tally?.total_weight))} TAC</span></span>${bar(p)}</span></a>`;

export const SHOWN = 8;      // results on the page before "Show all"
// list: every proposal, or null while it is read; err: why it could not be; all: every result is shown; delegate: whether the API has delegation; floor: the TAC that opens a proposal
export function listHtml({ list = null, err = '', all = false, delegate = true, floor = 100, face = () => '' } = {}) {
  const top = `<div class="bar"><h2 class="sec-h">Open now</h2><span class="bar-r">${delegate ? '<a class="btn sm ghost" href="#delegate" id="to-delegate">Delegate</a>' : ''}<a class="btn sm" href="#new">New proposal</a></span></div>`;
  if (err) return `${top}<p class="status err">${esc(err)} <button class="linkbtn" type="button" id="retry">Retry</button></p>`;
  if (!list) return `${top}<div class="props"><div class="skel one"></div></div><div class="bar lower"><h2 class="sec-h">Results</h2></div><div class="props rows">${'<div class="skel row"></div>'.repeat(SHOWN)}</div>`;
  const live = list.filter((p) => p.status === 'active').sort((a, b) => a.voting_ends_at - b.voting_ends_at);
  const done = list.filter((p) => p.status !== 'active').sort((a, b) => (a.status === 'ended' ? 0 : 1) - (b.status === 'ended' ? 0 : 1) || b.voting_ends_at - a.voting_ends_at);
  const open = live.length ? live.map((p) => liveCard(p, face)).join('') : `<div class="blank"><p>No open proposals right now.</p><a class="linkbtn" href="#new">Start one with ${floor} TAC</a></div>`;
  if (!done.length) return `${top}<div class="props">${open}</div>`;
  const cast = done.reduce((a, p) => a + votesOf(p), 0), most = done.reduce((a, p) => { const w = big(p.tally?.total_weight); return w > a ? w : a; }, 0n);
  return `${top}<div class="props">${open}</div>
    <div class="bar lower"><h2 class="sec-h">Results <i>${done.length}</i></h2>${most > 0n ? `<span class="tot mute">${count(cast, 'vote')} cast, up to ${esc(tac(most))} TAC on one proposal</span>` : ''}</div>
    <div class="props rows">${(all ? done : done.slice(0, SHOWN)).map(doneRow).join('')}</div>${!all && done.length > SHOWN ? `<button class="btn ghost" type="button" id="all">Show all ${done.length}</button>` : ''}`;
}

// The holder's card. eth and btc: null while that wallet is closed, or { pic, sub, value, err } once it is open; chain: { pic, value, note } for the Tacit chain's TAC, there only
// when it has been read. sub, err, note and dg are markup the page has made safe; dg is null where the API has no delegation. The two ways in are links, so one pressed before the
// page's script has come is not lost: the address keeps it, and the script answers it when it starts (app.js route).
const tk = (id) => `<svg class="tk" aria-hidden="true"><use href="#${id}"></use></svg>`;
const shut = (icon, name, what, id, href, word) => `<div class="acct"><div class="acct-h">${tk(icon)}<div><b>${name}</b><small>${what}</small></div><a class="btn sm ghost" role="button" id="${id}" href="${href}">${word}</a></div></div>`;
const held = (name, w) => `<div class="acct"><div class="acct-h">${w.pic}<div><small>${name}${w.sub ? ` · ${w.sub}` : ''}</small><span class="acct-v">${w.value}</span>${w.note ? `<small>${w.note}</small>` : ''}</div></div>${w.err || ''}</div>`;
export function sideHtml({ eth = null, btc = null, chain = null, floor = 100, dg = '<a href="#delegate" data-dg="form">Delegate your vote</a>', notes = true } = {}) {
  return `<p class="eyebrow">Your TAC</p>
    ${eth ? held('Ethereum', eth) : shut('c-eth', 'Ethereum wallet', 'The TAC in your wallet', 'side-connect', '#connect', 'Connect')}
    ${btc ? held('Bitcoin', btc) : shut('tk-tac', 'Tacit wallet', 'TAC on Bitcoin and the Tacit chain', 'side-tacit', '#tacit', 'Open')}
    ${chain ? held('Tacit chain', chain) : ''}
    <div class="side-rule"></div>
    <div class="kv"><span>To open a proposal</span><b>${floor} TAC</b></div>
    ${dg == null ? '' : `<div class="kv" id="dg-side"><span>Delegation</span><b>${dg}</b></div>`}${notes ? `
    <p class="note">A vote counts the TAC you held when the proposal opened. Each wallet votes on its own.</p>
    <p class="note">From Bitcoin or the Tacit chain you prove you hold at least an amount you pick. That amount is public; what you hold stays private.</p>` : ''}`;
}
