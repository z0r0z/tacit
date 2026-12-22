// A pool is identified by its two asset IDs and fee, independently of any reward program.
export const poolRoute = id => /^pool-0x[0-9a-f]{64}$/i.test(id) ? id.slice(5).toLowerCase() : null;

export function checkPool(t, id, r) {
  if (!r || !(r.reserveA > 0n && r.reserveB > 0n && r.totalShares > 0n)
      || t.routePoolId(r.assetA, r.assetB, r.feeBps).toLowerCase() !== id)
    throw Error('This pool could not be verified or has no liquidity.');
  return r;
}

// Private balances are denominated in note units, including six-decimal stablecoins.
export function deposit(r, value, side = 0) {
  const up = (n, d) => (n + d - 1n) / d;
  const a = side ? up(value * r.reserveA, r.reserveB) : value;
  const b = side ? value : up(value * r.reserveB, r.reserveA);
  const x = a * r.totalShares / r.reserveA, y = b * r.totalShares / r.reserveB;
  if (x <= 0n || y <= 0n) throw Error('Increase the amount to mint at least one share unit.');
  return { a, b, shares: x < y ? x : y };
}
export function withdrawal(r, shares) {
  const a = shares * r.reserveA / r.totalShares, b = shares * r.reserveB / r.totalShares;
  if (shares >= r.totalShares || a <= 0n || b <= 0n) throw Error('Cannot redeem this share for both tokens.');
  return { a, b, shares };
}
export function covering(notes, asset, amount) {
  return notes.filter(n => n.asset.toLowerCase() === asset && BigInt(n.value) >= amount)
    .sort((x, y) => Number(BigInt(x.value) - BigInt(y.value)))[0];
}

export async function mountPosition(host, id, env) {
  const { getUx, wallet, W, connect, openKey, session, run, walletSettle, esc, plain, parseUnits, current, busy, lock } = env;
  const t = await getUx();
  if (Number(t.cfg.chainId) !== 1 || t.cfg.pool.toLowerCase() !== env.contract.toLowerCase()) throw Error('Wrong network or pool contract.');
  const read = async () => checkPool(t, id, await env.read());
  let r = await read();
  async function coin(asset) {
    let row = t.assets.find(a => a.assetId.toLowerCase() === asset);
    if (!row) {
      const meta = await env.asset(asset);
      if (!meta || meta.poolMinted) throw Error('Unrecognized pool asset.');
      return { name: await env.symbol(meta.underlying), dec: Math.min(meta.decimals, 8),
        address: meta.underlying, asset, external: true };
    }
    if (row.assetId.toLowerCase() !== asset) throw Error('Token registration mismatch.');
    const name = row.ticker.startsWith('x:') ? row.symbol || row.underlying.slice(0, 8) : row.ticker.replace(/^cETH$/, 'tETH').replace(/^cTAC$/, 'TAC');
    const dec = Number(row.tacitDecimals ?? Math.min(row.decimals, 8));
    if (!Number.isInteger(dec) || dec < 0 || dec > 8) throw Error('Unknown token precision.');
    return { name, dec, address: row.underlying, asset };
  }
  const coins = await Promise.all([coin(r.assetA), coin(r.assetB)]);
  if (!current()) return;
  const name = coins.map(c => c.name).join(' / '), lp = t.lpShareId(id).toLowerCase();
  env.heading({ name, tokens: coins.map(c => c.address), kind: 'Private', fee: r.feeBps });
  const fmt = (v, i) => plain(v, coins[i].dec);
  const amounts = q => fmt(q.a, 0) + ' ' + coins[0].name + ' + ' + fmt(q.b, 1) + ' ' + coins[1].name;
  host.innerHTML = `<div class="seg big" role="group" aria-label="Manage liquidity">
    <button type="button" aria-pressed="true">Add liquidity</button><button type="button" aria-pressed="false">Remove liquidity</button></div>
    <div class="lp-fields">${coins.map((c, i) => `<label><span class="lbl">${esc(c.name)} · private</span>
      <span class="amt"><input inputmode="decimal" autocomplete="off" placeholder="0.00" aria-label="${esc(c.name)} amount"></span></label>`).join('')}</div>
    <div class="lp-exit" hidden><p class="note">Redeem one private LP note for both tokens. For farmed shares, use the positions panel below to unbond first.</p>
      <select aria-label="LP note" hidden></select></div>
    <p class="note lp-info" role="status"></p><button type="button" class="btn lp-action">Review deposit</button>
    <p class="note">No swap or farm enrollment. Tacit prepares the proof and your Ethereum wallet pays gas. Each side uses one private note and returns any change privately.</p>
    <details><summary>Pool details</summary>${coins.map(c => `<p>${esc(c.name)} · ${esc(c.address || c.asset)}</p>`).join('')}<p>Pool ID · ${id}</p></details>`;
  const el = s => host.querySelector(s), inputs = [...host.querySelectorAll('input')], tabs = [...host.querySelectorAll('.seg button')];
  const info = el('.lp-info'), go = el('.lp-action'), select = el('select');
  let exit = false, side = 0, review = null, working = false, owner = null;
  const tell = text => { info.textContent = text; };
  const change = () => {
    review = null;
    go.textContent = exit ? 'Review withdrawal' : 'Review deposit';
    go.disabled = false;
    if (exit) {
      go.textContent = select.value ? 'Review withdrawal' : 'Check LP balance';
      tell(select.value ? 'Select a note to review both outputs.' : 'Open your Tacit account to find this pool’s LP notes.');
      return;
    }
    inputs[1 - side].value = '';
    try {
      const raw = inputs[side].value.trim(), dec = coins[side].dec;
      if (!raw) { tell('Enter either amount. The other token follows the pool ratio.'); go.disabled = true; return; }
      if (!/^\d*\.?\d+$/.test(raw) || (raw.split('.')[1] || '').length > dec) throw Error('Enter an amount with up to ' + dec + ' decimal places.');
      const q = deposit(r, parseUnits(raw, dec), side);
      inputs[1 - side].value = fmt(side ? q.a : q.b, 1 - side);
      tell('Estimated deposit · ' + amounts(q));
    } catch (e) { go.disabled = true; tell(e.message); }
  };
  const reset = () => { select.replaceChildren(); select.hidden = true; owner = null; change(); };
  inputs.forEach((input, i) => input.oninput = () => { side = i; change(); });
  tabs.forEach((button, i) => button.onclick = () => {
    if (working) return;
    exit = !!i;
    tabs.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    el('.lp-fields').hidden = exit;
    el('.lp-exit').hidden = !exit;
    reset();
  });
  select.onchange = change;
  go.onclick = async () => {
    if (working || busy() || !current()) return;
    const prior = review;
    working = true;
    review = null;
    const controls = [...tabs, ...inputs, select, go];
    controls.forEach(b => b.disabled = true);
    let locked = false;
    try {
      if (!prior) {
        if (!W.account && !(await connect.connect())) throw Error('Connect an Ethereum wallet to pay gas.');
        await openKey();
      }
      const key = await session(), pub = key.key?.pubHex, account = W.account;
      const guard = () => {
        if (!current() || !pub || !account || !key.unlocked || pub !== key.key?.pubHex || account !== W.account ||
            (prior && (prior.pub !== pub || prior.account !== account))) throw Error('Account or pool changed. Review again.');
      };
      guard();
      if (busy()) throw Error('Finish the current operation first.');
      lock(true); locked = true;
      tell('Checking private balances and pool reserves…');
      for (const c of coins.filter(c => c.external)) {
        const token = await t.externalAsset(c.address);
        if (!token.registered || token.row.assetId.toLowerCase() !== c.asset || token.row.tacitDecimals !== c.dec)
          throw Error('Token registration changed. Reload the pool.');
      }
      guard();
      const { notes } = await t.balance(key.priv());
      guard();
      r = await read();
      guard();
      let q, args, leaf;
      if (exit) {
        const shares = notes.filter(n => n.asset.toLowerCase() === lp && n.leaf && BigInt(n.value) > 0n);
        const wanted = owner === pub ? select.value : '';
        owner = pub;
        select.replaceChildren(...shares.map(n => new Option(plain(n.value, 8) + ' LP · ' + String(n.leaf).slice(-8), n.leaf)));
        select.hidden = !shares.length;
        if (!shares.length) throw Error('No unstaked LP notes found for this pool.');
        if (wanted) select.value = wanted;
        const shareNote = shares.find(n => String(n.leaf) === select.value);
        if (!shareNote) throw Error('That note is no longer available. Select another.');
        leaf = select.value;
        q = withdrawal(r, BigInt(shareNote.value));
        args = { shareNote, assetA: r.assetA, assetB: r.assetB };
      } else {
        const a = parseUnits(inputs[side].value, coins[side].dec);
        q = deposit(r, a, side);
        inputs[1 - side].value = fmt(side ? q.a : q.b, 1 - side);
        const aNote = covering(notes, r.assetA, q.a), bNote = covering(notes, r.assetB, q.b);
        if (!aNote || !bNote) throw Error('No single private note covers the required ' + coins[aNote ? 1 : 0].name + '. Reduce the amount or consolidate your notes.');
        args = { aNote, bNote, contributeA: q.a, contributeB: q.b, maxDonationBps: 0n };
      }
      if (!prior) {
        review = { ...q, leaf, pub, account, until: Date.now() + 180000 };
        tell((exit ? 'Receive ' : 'Deposit ') + amounts(q) + (exit ? ' by burning ' : ' for about ') + plain(q.shares, 8) + ' LP. Gas wallet ' + account);
        return;
      }
      const same = x => x.a === prior.a && x.b === prior.b && x.shares === prior.shares;
      if (prior.until < Date.now() || !same(q) || prior.leaf !== leaf) throw Error('Quote changed or expired. Review again.');
      const runner = await run();
      const settle = walletSettle(t, wallet, () => account, { confirm: () => { guard(); tell('Confirm in your Ethereum wallet.'); } });
      if (!settle) throw Error('Connect an Ethereum wallet.');
      guard();
      tell('Preparing proof. Keep this page open.');
      const result = await t[exit ? 'lpRemove' : 'lpAdd']({ ...args, walletPriv: key.priv(), feeBps: r.feeBps, fee: 0n,
        waitOpts: runner.wait((exit ? 'Remove ' : 'Add ') + name + ' liquidity', 20 * 60e3),
        selfSettle: async proof => {
          if (proof.pair) throw Error('Unexpected pool initialization.');
          const live = await read();
          guard();
          if (!same(exit ? withdrawal(live, q.shares) : deposit(live, side ? q.b : q.a, side))) throw Error('Pool changed. Review again.');
          return settle(proof);
        } });
      inputs.forEach(i => i.value = '');
      reset();
      tell(result.txHash ? 'Confirmed · ' + result.txHash : 'Check Activity before retrying.');
    } catch (e) { tell((e.message || 'Could not complete this step.') + (prior ? ' Check wallet activity before retrying.' : '')); }
    finally {
      if (locked) lock(false);
      working = false;
      controls.forEach(b => b.disabled = false);
      go.disabled = !exit && !inputs[side].value;
      go.textContent = review ? 'Prepare proof and confirm in wallet' : exit ? (select.value ? 'Review withdrawal' : 'Check LP balance') : 'Review deposit';
    }
  };
  change();
  return () => { if (!working) reset(); };
}
