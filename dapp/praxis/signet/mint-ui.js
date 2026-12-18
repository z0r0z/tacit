// The mint panel on the Praxis signet page. It draws the four steps in the page's own list style and leaves exactly
// one thing to do at a time. Every dependency is given to it, so tests drive it without a wallet.
import { SEPOLIA, poolView, pickLock, bookCall, mintCalls } from '/praxis/signet/mint.js?cb=3cf66293';
import { addrView } from '/address-view.js?cb=58dd4914';

const SIGNET = 'https://mempool.space/signet';
const STEPS = [
  ['connect', 'Connect', 'A wallet on Sepolia, holding a little of its test ether.'],
  ['book', 'Take a lock', 'One listed lock becomes yours to pay. Nobody else can pay it after that.'],
  ['pay', 'Pay it', 'Send the lock its size in signet coins, from any signet wallet.'],
  ['mint', 'Mint', 'Sepolia checks the payment against signet’s headers and mints txBTC to you.'],
];
// which of the four steps each state of a lock is at, and whether that step is still being worked on
const AT = { open: 1, booking: 2, pay: 2, seen: 2, ready: 3, minted: 4 };

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== ''));
  return n;
};
const out = (href, label) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label);
const num = (n) => Number(n).toLocaleString('en-US');
/** `size` satoshis as the token's own amount, which is 1e10 units to a satoshi over 18 decimals */
const asToken = (sats) => (Number(sats) / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');

export function mintPanel({ doc, world, wallet, every = 20_000, timer = setTimeout }) {
  const $ = (id) => doc.getElementById(id);
  const view = poolView(world.call, world.pool);
  let at = { account: null, chain: null, lock: null, shelf: [], busy: '', trouble: '', size: world.size, locks: null, token: null };
  let pending = null;

  const say = (trouble) => { at.trouble = trouble; draw(); };
  const busy = (what) => { at.busy = what; at.trouble = ''; draw(); };

  /** the step list: everything before the lock's step is done, the lock's step is now, the rest are next */
  function drawSteps() {
    const reached = at.account ? AT[at.lock?.step] ?? 1 : 0;
    return STEPS.map(([id, title, text], i) => {
      const state = i < reached ? 'done-step' : i === reached ? 'now' : 'next';
      const label = state === 'done-step' ? 'Done' : state === 'now' ? 'Now' : 'Next';
      return el('li', { class: state, 'data-mint-step': id }, el('em', {}, label), el('b', {}, title), el('span', {}, text));
    });
  }

  /** the one line that says where this account stands */
  function message() {
    const { lock, size } = at;
    const listed = world.keys.length;
    const some = `${listed} lock${listed === 1 ? ' is' : 's are'} listed for minting`;
    if (at.trouble) return at.trouble;
    if (at.busy) return at.busy;
    if (!wallet.available()) return `${some}. Open this page in a browser with an Ethereum wallet to take one.`;
    if (!at.account) return `${some}. Connect a wallet to take one.`;
    if (at.chain !== SEPOLIA) return 'This mint is on Sepolia. Switch the wallet’s network to go on.';
    if (at.minted && (!lock || lock.step === 'open')) {
      return `Minted ${asToken(at.minted)} txBTC to your wallet. Take another lock whenever you like.`;
    }
    if (!lock) return 'Every listed lock has been taken. More are listed as the test goes on.';
    if (lock.step === 'open') return `${some}. Take this one and it is yours to pay.`;
    if (lock.step === 'booking') return 'The lock is yours. Wait for the booking to be final before paying it — about thirteen minutes. The page watches for it.';
    if (lock.step === 'pay') return `Send exactly ${num(size)} sats to the address below, from any signet wallet. The page watches the address.`;
    if (lock.step === 'seen' && !lock.paid.confirmed) return `A payment of ${num(lock.paid.sats)} sats is in signet’s mempool. Minting needs a block on it.`;
    if (lock.step === 'seen') {
      const n = lock.paid.needs;
      return `The payment is in signet block ${num(lock.paid.height)}. Minting needs ${n} more block${n === 1 ? '' : 's'} on top of it.`;
    }
    if (lock.step === 'ready') return `The payment has its block. Mint ${asToken(size)} txBTC.`;
    if (lock.step === 'minted') return `Minted ${asToken(lock.sats)} txBTC against this lock.`;
    return '';
  }

  /** what the button does here, or null for a step with nothing to press */
  function action() {
    if (at.busy) return null;
    if (!wallet.available()) return null;
    if (!at.account) return { label: 'Connect a wallet', run: connect };
    if (at.chain !== SEPOLIA) return { label: 'Switch to Sepolia', run: switchChain };
    if (!at.lock) return null;
    if (at.lock.step === 'open') return { label: 'Take this lock', run: book };
    if (at.lock.step === 'ready') return { label: `Mint ${asToken(at.size)} txBTC`, run: mint };
    if (at.lock.step === 'minted') return at.shelf.some((s) => s.step === 'open') ? { label: 'Take another lock', run: another } : null;
    return null;
  }

  function facts() {
    const rows = [];
    const { lock, size } = at;
    if (at.account) { const t = doc.createElement('template'); t.innerHTML = addrView(at.account, 4); rows.push(['Wallet', t.content]); }
    if (lock) rows.push(['Lock', out(`${SIGNET}/address/${lock.address}`, lock.address)]);
    if (lock && ['pay', 'seen'].includes(lock.step)) rows.push(['Send', `${num(size)} sats, exactly`]);
    if (lock?.paid) rows.push(['Payment', out(`${SIGNET}/tx/${lock.paid.txid}`, lock.paid.txid)]);
    if (at.balance !== undefined && at.balance !== null) rows.push(['Your txBTC', asToken(at.balance / 10n ** 10n)]);
    return rows;
  }

  /** the three figures at the head of the panel: all of it is read off the pool, none of it is counted here */
  function drawFigures() {
    const size = Number(at.size || 0);
    const supply = at.supply === undefined || at.supply === null ? null : Number(at.supply) / 1e18;
    $('mint-supply').textContent = supply === null ? '…' : supply.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
    // every lock mints the pool's size exactly once, so the supply says how many have been minted
    $('mint-done').textContent = supply === null || !size ? '…' : `${Math.round((supply * 1e8) / size)}/${world.keys.length}`;
    $('mint-size').textContent = size ? num(size) : '…';
  }

  function draw() {
    drawFigures();
    $('mint-steps').replaceChildren(...drawSteps());
    $('mint-say').textContent = message();
    $('mint-say').className = at.trouble ? 'mint-say bad' : 'mint-say';
    const act = action();
    const button = $('mint-do');
    button.hidden = !act;
    button.disabled = !act;
    if (act) { button.textContent = act.label; pending = act.run; }
    const add = $('mint-add');
    add.hidden = !(at.account && at.token && at.chain === SEPOLIA);
    const copy = $('mint-copy');
    const payable = at.lock && ['pay', 'seen'].includes(at.lock.step);
    copy.hidden = !payable;
    $('mint-address').textContent = payable ? at.lock.address : '';
    $('mint-address').hidden = !payable;
    $('mint-faucet').hidden = !payable;
    const rows = facts();
    $('mint-facts').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
    $('mint-facts').hidden = !rows.length;
  }

  async function read() {
    at.locks ??= await view.locks();
    at.token ??= await view.token();
    at.size ??= world.size ?? (await view.size());
    const { state, states } = await pickLock({
      view, locks: at.locks, chain: world.chain, keys: world.keys, account: at.account, size: at.size, hrp: world.hrp,
    });
    at.lock = state;
    at.shelf = states.concat(state && !states.includes(state) ? [state] : []);
    at.balance = at.account ? await view.balanceOf(at.token, at.account) : null;
    at.supply = await view.totalSupply(at.token);
  }

  /** a read that fails leaves the panel as it was and says so, rather than emptying it */
  async function refresh() {
    try { await read(); at.trouble = ''; } catch (e) { at.trouble = 'A chain read failed. It is tried again in a moment.'; }
    draw();
  }

  async function connect() {
    busy('Waiting for the wallet…');
    try {
      at.account = await wallet.connect();
      at.chain = await wallet.chain();
      at.busy = '';
      await refresh();
    } catch (e) { at.busy = ''; say(e.message); }
  }

  async function switchChain() {
    busy('Waiting for the wallet…');
    try { await wallet.switchTo(SEPOLIA); at.chain = await wallet.chain(); at.busy = ''; await refresh(); }
    catch (e) { at.busy = ''; say(e.message); }
  }

  const sent = async (what, calls) => {
    for (const call of calls) {
      busy(`${what}: confirm it in the wallet…`);
      const hash = await wallet.send({ from: at.account, to: call.to, data: call.data });
      busy(`${what}: waiting for Sepolia…`);
      await wallet.mined(hash);
    }
    at.busy = '';
  };

  async function book() {
    at.minted = null;
    try { await sent('Taking the lock', [bookCall(world.pool, at.lock.outputKey)]); await refresh(); }
    catch (e) { at.busy = ''; say(e.message); }
  }

  async function mint() {
    busy('Reading signet’s headers…');
    try {
      const plan = await mintCalls({ call: world.call, chain: world.chain, pool: world.pool, relay: world.relay, outputKey: at.lock.outputKey, txid: at.lock.paid.txid });
      if (plan.wait) { at.busy = ''; return say(`The payment needs ${plan.wait} more signet block${plan.wait === 1 ? '' : 's'}.`); }
      await sent('Minting', plan.calls);
      at.minted = at.size;
      await refresh();
    } catch (e) { at.busy = ''; say(e.message); }
  }

  /** after a mint, move on to a lock that is still open */
  async function another() {
    const open = at.shelf.find((s) => s.step === 'open');
    at.lock = open || at.lock;
    draw();
  }

  async function copyAddress() {
    try { await navigator.clipboard.writeText(at.lock.address); $('mint-copy').textContent = 'Copied'; }
    catch { $('mint-copy').textContent = 'Copy it by hand'; }
    timer(() => { $('mint-copy').textContent = 'Copy'; }, 2000);
  }

  function tick() {
    // only while the tab is being looked at, and never over a wallet prompt
    if (!doc.hidden && !at.busy) refresh();
    timer(tick, every);
  }

  async function start() {
    $('mint-do').addEventListener('click', () => pending?.());
    $('mint-copy').addEventListener('click', copyAddress);
    $('mint-add').addEventListener('click', async () => {
      try { await wallet.watch({ address: at.token, symbol: 'txBTC', decimals: 18 }); }
      catch (e) { say(e.message); }
    });
    $('mint').hidden = false;
    at.chain = wallet.available() ? await wallet.chain().catch(() => null) : null;
    at.account = await wallet.accountIfKnown();
    await refresh();
    timer(tick, every);
  }

  return { start, refresh, draw, state: () => at };
}
