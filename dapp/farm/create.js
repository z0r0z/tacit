// The first LP mint sets the price. Work in note units and never silently change the rate.
export function seed(amount, price, da, db) {
  const units = (s, d) => {
    if (s.length > 80 || !/^\d*\.?\d+$/.test(s)) throw Error('Enter a positive decimal number.');
    const [whole, fraction = ''] = s.split('.');
    if (fraction.length > d) throw Error('Use at most ' + d + ' decimal places.');
    return BigInt(whole + fraction.padEnd(d, '0'));
  };
  const a = units(amount, da), scaled = a * units(price, 18) * 10n ** BigInt(db);
  const divisor = 10n ** BigInt(da + 18);
  if (scaled % divisor) throw Error('This price needs a fraction of a token unit. Increase the deposit or use fewer price decimals.');
  const b = scaled / divisor;
  if (a >= 2n ** 64n || b >= 2n ** 64n) throw Error('Deposit exceeds the pool limit.');
  const product = a * b;
  if (product < 1001n ** 2n) throw Error('Increase the initial liquidity to cover the locked LP minimum.');
  let x = product, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + product / x) / 2n; }
  return { a, b, shares: x - 1000n };
}

export function checkFirstMint(pair, ids, fee) {
  const [assetA, assetB] = [...ids].sort();
  if (!pair || pair.assetA.toLowerCase() !== assetA || pair.assetB.toLowerCase() !== assetB || pair.feeBps !== fee)
    throw Error('The pool or fee changed. Review again.');
}

export async function mountCreate(host, env) {
  const { esc, plain, current, W, wallet, walletSettle } = env;
  const t = await env.getUx();
  if (!current()) return;
  if (Number(t.cfg.chainId) !== 1 || t.cfg.pool.toLowerCase() !== env.contract.toLowerCase()) throw Error('Wrong deployment.');
  const name = r => ({ cETH: 'tETH', cTAC: 'TAC' })[r.ticker] || r.symbol || r.ticker;
  const known = new Map(t.assets.filter(r => r.assetId && r.underlying && r.since !== 'none').map(r => [r.underlying.toLowerCase(), r]));
  const choices = new Map([...known].map(([address, row]) => [address, name(row)]));
  for (const r of t.knownRegistrations()) if (r.underlying && !choices.has(r.underlying.toLowerCase()))
    choices.set(r.underlying.toLowerCase(), r.symbol || env.ticker(r.underlying) || r.underlying.slice(0, 10));
  for (const [address, symbol] of env.extraTokens) if (!choices.has(address)) choices.set(address, symbol);
  const options = [...choices].map(([a, n]) => '<option value="' + esc(a) + '">' + esc(n) + ' · ' + a.slice(0, 6) + '…' + a.slice(-4) + '</option>').join('');
  host.innerHTML = `<div class="lp-fields new-lp">
    <p class="note">Choose two Ethereum assets. Your first deposit sets the price. Both tokens must already be in your private Tacit balance.</p>
    ${['Base token', 'Quote token'].map(label => `<label><span class="lbl">${label}</span>
      <select class="pick" aria-label="${label}"><option value="">Select token</option><option value="custom">Paste contract address…</option>${options}</select>
      <input hidden class="address" aria-label="${label} address" placeholder="0x… Ethereum contract" autocomplete="off" spellcheck="false">
      <small></small></label>`).join('')}
    <label><span class="lbl">Swap fee</span><select class="tier">${[1,5,30,100].map(f => `<option value="${f}" ${f === 30 ? 'selected' : ''}>${f / 100}%</option>`).join('')}</select></label>
    <div class="terms" hidden>
      <label><span class="lbl price-label">Starting price</span><span class="amt"><input class="price" inputmode="decimal" placeholder="0.00"></span></label>
      <label><span class="lbl amount-label">Initial deposit</span><span class="amt"><input class="amount" inputmode="decimal" placeholder="0.00"></span></label>
      <div class="seed-summary"></div>
    </div>
    <p class="note info" role="status"></p><a class="existing" hidden>Open pool →</a>
    <button class="btn next" type="button" disabled>Review new pool</button>
    <p class="note">Check the price carefully. Traders can immediately trade against it. The first mint locks 1,000 LP units permanently. Your Ethereum wallet pays gas.</p></div>`;
  const el = q => host.querySelector(q), all = q => [...host.querySelectorAll(q)];
  const picks = all('.pick'), addresses = all('.address'), labels = all('small'), fee = el('.tier');
  const terms = el('.terms'), price = el('.price'), amount = el('.amount'), summary = el('.seed-summary');
  const go = el('.next'), info = el('.info'), link = el('.existing');
  let seq = 0, market, quote, review, working = false, timer;
  const tell = s => { info.textContent = s; };
  function existing(id) {
    terms.hidden = go.hidden = true;
    link.href = '#pool-' + id;
    link.hidden = false;
    tell('This pair already has liquidity at this fee. Add to the existing pool.');
  }
  async function resolve(address) {
    if (!/^0x[0-9a-f]{40}$/.test(address)) throw Error('Enter a full Ethereum token address.');
    const row = known.get(address), id = row?.assetId.toLowerCase() || env.assetId(address);
    const meta = await env.asset(id);
    if (!meta) throw Error('Token not registered. Shield it in Tacit before creating a pool.');
    if (meta.underlying.toLowerCase() !== address || (!row && meta.poolMinted)) throw Error('Token registration mismatch.');
    const dec = Number(row?.tacitDecimals ?? Math.min(meta.decimals, 8));
    if (!Number.isInteger(dec) || dec < 0 || dec > 8 || meta.decimals < dec || meta.decimals > 77 ||
        BigInt(meta.unitScale) !== 10n ** BigInt(meta.decimals - dec)) throw Error('Unsupported token precision.');
    return { address, id, dec, name: row ? name(row) : await env.symbol(address), external: !row };
  }
  function calculate() {
    review = quote = null;
    go.textContent = 'Review new pool';
    go.disabled = true;
    summary.textContent = '';
    if (!market) return;
    const { a, b } = market;
    if (!amount.value || !price.value) return tell('Enter the starting price and base deposit.');
    try {
      quote = seed(amount.value.trim(), price.value.trim(), a.dec, b.dec);
      summary.textContent = 'Deposit ' + plain(quote.a, a.dec) + ' ' + a.name + ' + ' + plain(quote.b, b.dec) + ' ' + b.name +
        ' · Receive ' + plain(quote.shares, 8) + ' LP';
      tell('One private note per token must cover the deposit. Any change returns privately.');
      go.disabled = false;
    } catch (e) { tell(e.message); }
  }
  function select() {
    const n = ++seq;
    clearTimeout(timer);
    market = null;
    price.value = amount.value = '';
    calculate();
    terms.hidden = link.hidden = true;
    go.hidden = false;
    const tokens = picks.map((p, i) => {
      addresses[i].hidden = p.value !== 'custom';
      const address = (addresses[i].hidden ? p.value : addresses[i].value.trim()).toLowerCase();
      labels[i].textContent = /^0x0{40}$/.test(address) ? 'Native ETH held privately as tETH' : address;
      return address;
    });
    link.removeAttribute('href');
    env.icons(null);
    if (!tokens.every(Boolean)) return tell('Choose both tokens to check availability.');
    if (tokens[0] === tokens[1]) return tell('Choose two different tokens.');
    tell('Checking token registrations and pool availability…');
    timer = setTimeout(async () => {
      try {
        const [a, b] = await Promise.all(tokens.map(resolve));
        if (n !== seq || !current()) return;
        if (a.id === b.id) throw Error('Choose two different assets.');
        const tier = Number(fee.value), id = t.routePoolId(a.id, b.id, tier).toLowerCase();
        const pool = await env.read(id);
        if (n !== seq || !current()) return;
        env.icons({ name: a.name + ' / ' + b.name, tokens, kind: 'Private' });
        if (pool?.totalShares) return existing(id);
        market = { a, b, tier, id };
        el('.price-label').textContent = 'Starting price · ' + b.name + ' per 1 ' + a.name;
        el('.amount-label').textContent = 'Initial deposit · ' + a.name;
        terms.hidden = false;
        calculate();
      } catch (e) { if (n === seq && current()) { tell(e.message); go.hidden = false; go.disabled = false; go.textContent = 'Check again'; } }
    }, 250);
  }
  [...picks, fee].forEach(p => p.onchange = select);
  addresses.forEach(i => i.oninput = select);
  price.oninput = amount.oninput = calculate;
  go.onclick = async () => {
    if (working || env.busy() || !current()) return;
    if (!market) return select();
    if (!quote) return;
    const { a, b, id, tier } = market, q = quote;
    if (!review) {
      review = { account: W.account, until: Date.now() + 180000 };
      tell('Create ' + a.name + ' / ' + b.name + ' at ' + price.value + ' ' + b.name + ' per ' + a.name + ' with a ' + tier / 100 + '% swap fee. Verify both addresses above.');
      go.textContent = 'Create pool and deposit';
      return;
    }
    const prior = review;
    review = null;
    working = true;
    const controls = all('input, select, button');
    controls.forEach(c => c.disabled = true);
    let locked = false, done = false;
    try {
      if (!W.account && !(await env.connect.connect())) throw Error('Connect a wallet to pay gas.');
      await env.openKey();
      const key = await env.session(), pub = key.key?.pubHex, account = W.account;
      const guard = () => {
        if (!current() || !account || !pub || !key.unlocked || key.key?.pubHex !== pub || W.account !== account ||
            (prior.account && prior.account !== account) || quote !== q || market?.id !== id) throw Error('Account or pair changed. Review again.');
      };
      guard();
      if (env.busy() || prior.until < Date.now()) throw Error('Review the deposit again.');
      env.lock(true); locked = true;
      tell('Checking private balances…');
      for (const c of [a,b].filter(c => c.external)) {
        const reg = await t.externalAsset(c.address);
        if (!reg.registered || reg.row.assetId.toLowerCase() !== c.id || reg.row.tacitDecimals !== c.dec) throw Error('Token registration changed.');
      }
      guard();
      const { notes } = await t.balance(key.priv());
      guard();
      const aNote = env.covering(notes, a.id, q.a), bNote = env.covering(notes, b.id, q.b);
      if (!aNote || !bNote) throw Error('No single private note covers ' + (!aNote ? a.name : b.name) + '. Shield funds or consolidate notes first.');
      const empty = async () => {
        const pool = await env.read(id);
        guard();
        if (pool?.totalShares) { existing(id); throw Error('This pool is now funded. Open it to add liquidity.'); }
      };
      const runner = await env.run();
      await empty();
      const settle = walletSettle(t, wallet, () => account, { confirm: () => { guard(); tell('Confirm creation in your wallet.'); }, create: true });
      if (!settle) throw Error('Connect an Ethereum wallet.');
      tell('Preparing the first deposit proof…');
      const result = await t.lpAdd({ walletPriv: key.priv(), aNote, bNote, contributeA: q.a, contributeB: q.b, feeBps: tier, fee: 0n,
        waitOpts: runner.wait('Create ' + a.name + ' / ' + b.name, 20 * 60e3),
        selfSettle: async proof => {
          checkFirstMint(proof.pair, [a.id,b.id], tier);
          await empty();
          return settle(proof);
        } });
      done = true;
      go.hidden = true;
      link.href = '#pool-' + id;
      link.hidden = false;
      tell(result.txHash ? 'Pool created · ' + result.txHash : 'Check Activity for settlement before retrying.');
    } catch (e) { tell(e.message || 'Could not create pool. Check Activity before retrying.'); }
    finally {
      if (locked) env.lock(false);
      working = false;
      controls.forEach(c => c.disabled = done);
      go.textContent = 'Review new pool';
    }
  };
  select();
  return () => { if (!working && review) calculate(); };
}
