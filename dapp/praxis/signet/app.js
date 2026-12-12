// The Praxis signet page: the rounds from rounds.json, checked live against signet and Sepolia.
import { esplora, encodeCall, parseLock, SELECTOR } from '/praxis/signet/gate.js?cb=2cd6f6f6';
import { mintPanel } from '/praxis/signet/mint-ui.js?cb=c07826c6';
import { injectedWallet } from '/praxis/signet/wallet.js?cb=a84366b5';
import { addrFlat } from '/address-view.js?cb=58dd4914';

const SIGNET = 'https://mempool.space/signet';
const SEPOLIA_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const SEPOLIA_SCAN = 'https://sepolia.etherscan.io';

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== ''));
  return n;
};
const short = (h) => h.slice(0, 8) + '…' + h.slice(-6);
const out = (href, ...label) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...label);
// a hash in a link: short on screen, whole in the page (find, copy)
const hashNode = (h) => { const t = document.createElement('template'); t.innerHTML = addrFlat(h, 6, 8); return t.content; };
const links = {
  'signet-tx': (v) => out(`${SIGNET}/tx/${v}`, 'signet ', hashNode(v)),
  'signet-address': (v) => out(`${SIGNET}/address/${v}`, v),
  'sepolia-tx': (v) => out(`${SEPOLIA_SCAN}/tx/${v}`, 'Sepolia ', hashNode(v)),
};
const STATE = { done: 'Done', now: 'Now', next: 'Next' };
// a note links to files of the repo only
const source = (path) => out(`https://github.com/src-company/tacit/blob/main/${path}`, path.split('/').pop());

const drawStatus = (row) => el('li', { class: row.state }, el('em', {}, row.label), el('b', {}, row.title), el('span', {}, row.text));

const drawNote = (note) => el('li', {},
  el('em', {}, note.when),
  el('b', {}, note.title),
  el('span', {}, note.text),
  note.code ? el('span', { class: 'refs' }, ...note.code.map(source)) : null);

async function ethCall(to, data, tag = 'latest') {
  const res = await fetch(SEPOLIA_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, tag] }), signal: AbortSignal.timeout(20_000) });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

function drawStep(step) {
  const facts = (step.facts || []).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]);
  const refs = (step.links || []).filter(([kind]) => links[kind]).map(([kind, v]) => links[kind](v));
  return el('li', { class: step.state === 'done' ? 'done-step' : step.state, 'data-step': step.id },
    el('em', {}, STATE[step.state] + (step.when ? ', ' + step.when : '')),
    el('b', {}, step.title),
    el('span', {}, step.text),
    facts.length ? el('dl', {}, ...facts) : null,
    refs.length ? el('span', { class: 'refs' }, ...refs) : null,
    el('span', { class: 'live', hidden: '' }));
}

const say = (round, id, text) => {
  const line = document.querySelector(`#round-${round} li[data-step="${id}"] .live`);
  if (!line) return;
  line.textContent = text;
  line.hidden = !text;
};

const chain = esplora(SIGNET + '/api');
const linked = (round, id, kind) => round.steps.find((s) => s.id === id)?.links?.find(([k]) => k === kind)?.[1];

async function checkSignet(round) {
  const paid = linked(round, 'paid', 'signet-tx');
  if (!paid) return;
  const [tx, tip] = await Promise.all([chain.tx(paid), chain.tipHeight()]);
  const vout = tx.vout.findIndex((o) => o.scriptpubkey === '5120' + round.outputKey);
  if (vout < 0) return say(round.n, 'paid', 'This transaction does not pay the lock.');
  const sats = tx.vout[vout].value.toLocaleString('en-US');
  if (!tx.status.confirmed) return say(round.n, 'paid', `${sats} sats, waiting for a block.`);
  say(round.n, 'paid', `${sats} sats in block ${tx.status.block_height}, ${tip - tx.status.block_height + 1} deep.`);
  const spend = await chain.outspend(paid, vout);
  say(round.n, 'spent', spend.spent ? `Spent on signet in ${short(spend.txid)}.` : 'The coins are still in the lock.');
}

async function checkClaim(contracts, round) {
  if (!contracts.locks || !round.outputKey) return;
  const lock = parseLock(await ethCall(contracts.locks, encodeCall(SELECTOR.locks, [['bytes32', round.outputKey]])));
  if (BigInt(lock.reserver) !== 0n) say(round.n, 'reserved', `Reserved by ${lock.reserver.slice(0, 6)}…${lock.reserver.slice(-4)}.`);
  if (!lock.claimed) return say(round.n, 'claimed', 'No claim yet.');
  say(round.n, 'claimed', lock.burned
    ? `Claim of ${lock.sats.toLocaleString('en-US')} sats burned.`
    : `${lock.sats.toLocaleString('en-US')} sats claimed by ${lock.holder.slice(0, 6)}…${lock.holder.slice(-4)}.`);
}

async function main() {
  const data = await (await fetch('/praxis/signet/rounds.json', { cache: 'no-cache' })).json();
  const steps = data.rounds.flatMap((round) => round.steps || []);
  const doneSteps = steps.filter((step) => step.state === 'done').length;
  const completeRounds = data.rounds.filter((round) => (round.steps || []).length > 0 && round.steps.every((step) => step.state === 'done')).length;
  const openMilestones = (data.status || []).filter((row) => row.state !== 'done-step').length;
  const percent = steps.length ? Math.round(doneSteps * 100 / steps.length) : 0;
  $('metric-rounds').textContent = `${completeRounds}/${data.rounds.length}`;
  $('metric-steps').textContent = `${doneSteps}/${steps.length}`;
  $('metric-next').textContent = String(openMilestones);
  $('overview-copy').textContent = completeRounds === data.rounds.length
    ? `Every recorded step in ${data.rounds.length === 1 ? 'the current round is' : 'the current rounds are'} complete. Work continues through the roadmap below.`
    : `${completeRounds} of ${data.rounds.length} recorded rounds complete.`;
  $('meter-fill').style.width = `${percent}%`;
  const meter = document.querySelector('.meter');
  meter.setAttribute('aria-valuenow', String(percent));
  $('meter-label').textContent = `${percent}% of recorded round steps complete`;
  $('rounds').replaceChildren(...data.rounds.map((round) => el('section', { class: 'sec', id: `round-${round.n}`, 'aria-label': `Round ${round.n}` },
    el('h2', {}, `Round ${round.n}`),
    el('ol', { class: 'prog' }, ...round.steps.map(drawStep)))));

  if (data.status?.length) {
    $('status-list').replaceChildren(...data.status.map(drawStatus));
    $('status').hidden = false;
  }

  if (data.notes?.length) {
    $('note-list').replaceChildren(...data.notes.map(drawNote));
    $('notes').hidden = false;
  }

  const { locks, relay, pool, token } = data.contracts;
  const rows = [['Claims', locks], ['Signet headers', relay], ['Pool', pool], ['txBTC', token]].filter(([, a]) => a);
  if (rows.length) {
    $('contracts').replaceChildren(...rows.flatMap(([k, a]) => [el('dt', {}, k), el('dd', {}, out(`${SEPOLIA_SCAN}/address/${a}`, a))]));
    $('onchain').hidden = false;
  }
  // the mint is shown only where the record lists locks to mint from
  if (data.mint?.keys?.length && data.contracts.pool) {
    const panel = mintPanel({
      doc: document,
      wallet: injectedWallet(),
      world: {
        call: ethCall, chain, pool: data.contracts.pool, relay: data.contracts.relay,
        keys: data.mint.keys, size: data.mint.size ?? null, hrp: 'tb',
      },
    });
    panel.start().catch(() => { document.getElementById('mint-say').textContent = 'The mint could not be read. Reload to try again.'; });
  }

  for (const round of data.rounds) {
    // a live read that fails leaves the recorded line as it is
    checkSignet(round).catch(() => {});
    checkClaim(data.contracts, round).catch(() => {});
  }
}

main().catch(() => {
  $('rounds').replaceChildren(el('p', { class: 'fine' }, 'The record could not be read. Reload to try again.'));
});
