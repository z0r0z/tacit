// Enable only after deploying the independent chain, its boxes, zap and leader.
// Required fields: chain, boxes, zap, tokens[4], born, node. Never read these from a URL.
const deployment = null;
export const pair = '0x213bc9633cb834926ae1728bf427b1c69ca9bc4c';
const tac = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
const spx = '0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c';
const pid = '0x5d7a58efb396f266f8bd36364e86448ceab4f3d69c8aa54133a1a0cf38b5a842';
const unit = 10n ** 10n;
const word = n => BigInt(n).toString(16).padStart(64, '0');
export function parse(value, places) {
  const [whole, fraction = ''] = value.trim().split('.');
  if (!/^\d+(\.\d+)?$/.test(value.trim()) || fraction.length > places) throw Error('Check the amount and decimal places.');
  const n = BigInt(whole + fraction.padEnd(places, '0'));
  if (!n || n >= 1n << 256n) throw Error('Enter a positive amount within range.');
  return n;
}
const fmt = (n, p = 8) => {
  const s = String(n).padStart(p + 1, '0');
  return (s.slice(0, -p) + '.' + s.slice(-p)).replace(/\.?0+$/, '');
};
export function migrationUnits(lp) {
  const units = lp * 995n / (1000n * unit);
  if (!units) throw Error('Too little liquidity for one pool unit.');
  return units;
}
export const eligible = rows => rows.filter(row => String(row.poolId).toLowerCase() === pid);

export function mountTacSpx(panel, host, tide) {
  document.querySelector('.tt-tag span:last-child').textContent = 'TAC/SPX';
  document.querySelector('#hero-h').textContent = 'TAC/SPX Tide Pool';
  document.querySelector('.tt-mast .sub').textContent = 'Hold Uniswap V2 TAC/SPX liquidity privately on a separate Tide chain.';
  document.querySelector('.spx-side').style.display = 'none';
  panel.innerHTML = `
    <style>
      #tide .ts {display:grid;gap:1rem;margin-top:1rem}
      #tide .ts fieldset {display:grid;gap:.75rem;min-width:0;border:1px solid currentColor;border-radius:14px;padding:1rem}
      #tide .ts input,#tide .ts select {display:block;box-sizing:border-box;width:100%;padding:.65rem;margin-top:.25rem}
      #tide .ts button {padding:.7rem;border:1px solid currentColor;border-radius:8px;cursor:pointer}
      #tide .ts button:disabled {opacity:.55;cursor:default}
      #tide .ts output {overflow-wrap:anywhere}
    </style>
    <div class="ts">
      <a href="https://etherscan.io/token/${pair}">View the Uniswap V2 pair ↗</a>
      <output role="status"></output>
      <fieldset disabled><legend>Deposit existing LP</legend>
        <label>TAC/SPX LP<input name="lp" inputmode="decimal" placeholder="0.00000000"></label>
        <button data-do="direct">Review LP deposit</button>
      </fieldset>
      <fieldset disabled><legend>Move from confidential V1</legend>
        <p>Remove a free LP note first. Withdraw each resulting note to your connected Ethereum account. The amounts and address become public and can be linked. These steps cannot be undone.</p>
        <button data-do="scan">Refresh V1 positions and notes</button>
        <label>SPX/TAC liquidity note<select name="position"></select></label>
        <button data-do="remove">Remove V1 liquidity</button>
        <label>TAC note<select name="tacNote"></select></label><button data-do="tac">Withdraw TAC</button>
        <label>SPX note<select name="spxNote"></select></label><button data-do="spx">Withdraw SPX</button>
        <p>After both withdrawals settle, enter the amounts received. You can resume here with tokens already in your wallet. Unused tokens and excess LP stay in your wallet.</p>
        <label>Maximum TAC<input name="tac" inputmode="decimal"></label>
        <label>Maximum SPX<input name="spx" inputmode="decimal"></label>
        <button data-do="mint">Review mint and deposit</button>
      </fieldset>
      <fieldset disabled><legend>Private LP</legend>
        <button data-do="balance">Check balance</button>
        <button data-do="address">Show my private receive address</button>
        <label>Recipient on this TAC/SPX chain<input name="recipient" placeholder="tacit2:…" autocomplete="off"></label>
        <label>TAC/SPX LP to send<input name="send" inputmode="decimal"></label>
        <button data-do="send">Send LP privately</button>
        <p>The recipient gets LP shares. The leader pays Ethereum gas. Your fee comes from your LP balance.</p>
        <label>Pending deposit<select name="pending"></select></label>
        <button data-do="reclaim">Reclaim eligible deposit</button>
        <label>LP to exit<input name="exit" inputmode="decimal"></label>
        <button data-do="exit">Exit to connected account</button>
        <button data-do="claim">Retry unpaid exit with my ETH</button>
      </fieldset>
    </div>`;
  const status = s => { panel.querySelector('output').textContent = s; };
  if (!deployment) return status('Preview only. This pool has not launched. Deposits and V1 withdrawals are disabled.');
  const d = deployment, c = tide.chainOf();
  const config = { ...d, chainId: 1, storeTag: 'tac-spx-' + d.chain, registry: null,
    tacSpx: { tac, spx }, slots: { 2: { lpZap: d.zap, pair } },
    assets: [{ id: 2, key: 'tacspx', symbol: 'TAC/SPX LP', name: 'TAC/SPX LP', decimals: 18 }],
    deadEnds: [d.chain, d.boxes, d.zap, tac, spx, pair], maxTip: (_, amount) => BigInt(amount) / 20n };
  const input = name => panel.querySelector('[name="' + name + '"]');
  const lock = flag => panel.querySelectorAll('fieldset').forEach(f => { f.disabled = flag; });
  let rows = {}, scannedFor;
  const show = (key, values, label) => {
    rows[key] = values;
    input(key).replaceChildren(new Option('Select a note', ''), ...values.map((n, i) => new Option(label(n) + ' · ' + n.key.slice(-8), String(i))));
  };
  async function scan() {
    const pub = host.pub();
    await host.rescan();
    const h = await host.holdings();
    const [a, b] = await Promise.all([host.tacNotes(), host.spxNotes()]);
    if (host.pub() !== pub) throw Error('Sign-in changed. Refresh again.');
    show('position', eligible(h.lps), n => '≈ ' + fmt(n.other) + ' TAC + ' + fmt(n.spx) + ' SPX');
    show('tacNote', a, n => fmt(n.units) + ' TAC');
    show('spxNote', b, n => fmt(n.units) + ' SPX');
    scannedFor = pub;
    status('Showing all free notes, including earlier balances. Select only notes you intend to spend. Unbond farm positions in V1 first.');
  }
  async function verify(entering = false) {
    const { keccak_256 } = await import('/vendor/tacit-deps.min.js');
    const selector = sig => Array.from(keccak_256(new TextEncoder().encode(sig)).slice(0, 4), b => b.toString(16).padStart(2, '0')).join('');
    const read = async (to, sig) => BigInt(await c.read(to, '0x' + selector(sig)));
    if (!d.node || !d.born || d.tokens[1] !== pair || await read(d.chain, 'TOKEN2()') !== BigInt(pair)
      || await read(d.zap, 'LP()') !== BigInt(pair) || await read(d.zap, 'CHAIN()') !== BigInt(d.chain)
      || await read(d.zap, 'ASSET()') !== 2n || await read(d.zap, 'LP_PER_UNIT()') !== unit
      || (entering && (await read(d.chain, 'frozen()') || await read(d.chain, 'successor()')))) throw Error('Pool unavailable. No funds moved.');
    return selector;
  }
  async function run(action) {
    if (!host.pub() || !host.address()) return host.signIn();
    const who = host.address(), pub = host.pub(), sel = await verify(['direct', 'remove', 'tac', 'spx', 'mint'].includes(action));
    const check = () => { if (who !== host.address() || pub !== host.pub()) throw Error('Account changed. Refresh.'); };
    if (action === 'scan') return scan();
    if (['remove', 'tac', 'spx'].includes(action)) {
      const key = action === 'remove' ? 'position' : action + 'Note';
      const n = rows[key]?.[input(key).value];
      if (!n || scannedFor !== pub) throw Error('Refresh and select a note.');
      check();
      if (action === 'remove') {
        if (!confirm('Remove this V1 LP note for separate private TAC and SPX notes?')) return;
        await host.takeOut(n);
      } else {
        const fee = await host.feeOf(n.note);
        if (fee >= n.units) throw Error('This note cannot cover the withdrawal fee.');
        if (!confirm('Public withdrawal of ' + fmt(n.units) + ' ' + action.toUpperCase() + ' less ' + fmt(fee) + ' fee to ' + who + '?')) return;
        check();
        await host.withdraw(n.note, who);
        check();
        input(action).value = fmt(n.units - fee);
      }
      return scan();
    }
    if (!host.root() && host.canResign()) await host.resign({});
    if (!host.root()) throw Error('Sign in to open your private wallet.');
    const w = (await tide.loadWallet(host, config)).forRoot(host.root());
    check();
    if (action === 'address') return status(await w.address());
    if (action === 'balance') {
      const view = await w.view(), pending = (await w.pending()).filter(r => r.reclaim && Number(r.asset) === 2);
      input('pending').replaceChildren(new Option('Select a deposit', ''), ...pending.map(r => new Option(fmt(r.amount) + ' LP · ' + r.id.slice(-8), r.id)));
      return status(fmt(view.balances[2]) + ' private TAC/SPX LP');
    }
    if (action === 'reclaim') {
      const id = input('pending').value;
      if (!id) throw Error('Check your balance and select a pending deposit.');
      await w.reclaim(id);
      return status('Reclaim submitted. Check the refund account after confirmation.');
    }
    if (action === 'claim') {
      const owed = await c.read(d.chain, '0x' + sel('owed(bytes32,address)') + word(2) + word(who));
      if (!BigInt(owed)) return status('No unpaid LP. Check whether your exit has settled.');
      const provider = host.provider();
      if (BigInt(await provider.request({ method: 'eth_chainId' })) !== 1n) throw Error('Select Ethereum mainnet.');
      check();
      const hash = await provider.request({ method: 'eth_sendTransaction', params: [{ from: who, to: d.chain, data: '0x' + sel('withdraw(bytes32,address)') + word(2) + word(who) }] });
      return status('Collection submitted ' + hash);
    }
    const opts = { onStage: stage => status(stage), confirm: x => {
      check();
      return confirm([x.pay, x.note, 'Fee in LP: ' + fmt(x.fee || 0), 'Account: ' + who, 'Continue?'].filter(Boolean).join('\n'));
    } };
    if (action === 'send') {
      const { sendPrivate } = await import('/spx/tide-lp.js');
      const units = parse(input('send').value, 8), to = input('recipient').value.trim();
      check();
      if (!confirm('Send ' + fmt(units) + ' TAC/SPX LP privately to ' + to + '?')) return;
      await sendPrivate({ wallet: w, slot: { id: 2 }, units, to, ...opts });
      return status('Private LP send submitted. Check your balance after settlement.');
    }
    if (action === 'exit') {
      const units = parse(input('exit').value, 8);
      if (!confirm('Exit ' + fmt(units) + ' LP to ' + who + '?')) return;
      await w.send(2, units, who, opts);
      return status('Exit submitted. LP is paid at settlement. The leader retries unpaid exits.');
    }
    let units, pay, payText;
    if (action === 'direct') {
      units = parse(input('lp').value, 8);
      pay = { kind: 'lp', amount: units * unit, via: 'allowance' };
      payText = 'Deposit ' + fmt(units) + ' TAC/SPX LP.';
    } else if (action === 'mint') {
      const a = parse(input('tac').value, 18), b = parse(input('spx').value, 8);
      const result = await c.read(d.zap, '0x' + sel('quote(uint256,uint256)') + word(a) + word(b));
      if (!/^0x[0-9a-f]{192}$/i.test(result)) throw Error('Quote unavailable.');
      const quotedTac = BigInt(result.slice(0, 66)), quotedSpx = BigInt('0x' + result.slice(66, 130));
      if (!quotedTac || !quotedSpx || quotedTac > a || quotedSpx > b) throw Error('Invalid token quote.');
      units = migrationUnits(BigInt('0x' + result.slice(-64)));
      pay = { kind: 'tac-spx', tac: quotedTac, spx: quotedSpx, amount: units * unit, deadline: Math.floor(Date.now() / 1000) + 1200 };
      payText = 'Approve up to ' + fmt(quotedTac, 18) + ' TAC and ' + fmt(quotedSpx) + ' SPX. Mint at least ' + fmt(units) + ' LP (0.5% tolerance, rounded down). Deposit that minimum. Quote expires in 20 minutes.';
    } else throw Error('Unknown action.');
    check();
    await w.zapDeposit(2, units, { ...opts, pay, payText });
    status('Deposit submitted. Check your private balance after settlement.');
  }
  panel.addEventListener('click', async event => {
    const action = event.target.dataset.do;
    if (!action) return;
    lock(true);
    try { await run(action); } catch (e) { status(e.message); } finally { lock(false); }
  });
  verify().then(() => { lock(false); status('Ethereum mainnet · TAC/SPX'); }).catch(e => status(e.message));
}
