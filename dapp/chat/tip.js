// Tipping TAC from the chat. Two ways, and the sheet says what each shows: a plain token transfer from the reader's wallet,
// which anyone can see, or the Starfish wallet's Send with the recipient and amount filled in.
export const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const UNIT = 10n ** 18n;
const word = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
// a typed amount -> base units, or null
export function parseTac(text) {
  const m = /^(\d{1,9})(?:\.(\d{1,18}))?$/.exec(String(text).trim());
  const units = m ? BigInt(m[1]) * UNIT + BigInt((m[2] || '').padEnd(18, '0')) : 0n;
  return units > 0n ? units : null;
}
export const transferData = (to, units) => '0xa9059cbb' + word(to) + word(units.toString(16));
const whole = (units) => { const s = (units * 100n / UNIT).toString().padStart(3, '0'); return (s.slice(0, -2) + '.' + s.slice(-2)).replace(/\.?0+$/, ''); };

// d: an open dialog to fill. to: { account, name }. deps: { el, button, zh, wallet, W, connect, tell(words) }
export function fillTip(d, to, { el, button, zh, wallet, W, connect, tell }) {
  const say = (en, cn) => (zh ? cn : en);
  const who = to.name || to.account;
  const input = el('input', 'tipamount');
  input.inputMode = 'decimal'; input.value = '10'; input.setAttribute('aria-label', say('Amount of TAC', 'TAC 数量'));
  const presets = el('div', 'tippresets'), have = el('p', 'tally'), note = el('p', 'tally'), go = button('btn', '', () => send());
  const link = el('a', 'btn ghost', say('Send privately with Starfish ↗', '用 Starfish 私密发送 ↗'));
  link.target = '_blank'; link.rel = 'noopener';
  let balance = null, sent = false;
  const paint = () => {
    const units = parseTac(input.value);
    go.textContent = units == null ? say('Enter an amount', '请输入数量') : say(`Send ${whole(units)} TAC`, `发送 ${whole(units)} TAC`);
    go.disabled = sent || units == null || (balance != null && units > balance);
    have.textContent = balance == null ? '' : units != null && units > balance ? say(`You have ${whole(balance)} TAC in this wallet.`, `钱包里只有 ${whole(balance)} TAC。`) : say(`In your wallet: ${whole(balance)} TAC`, `钱包余额：${whole(balance)} TAC`);
    link.href = '/starfish/wallet/#tip=' + encodeURIComponent(who) + (units == null ? '' : '&amount=' + encodeURIComponent(input.value.trim()));
  };
  for (const n of ['10', '50', '100', '500']) presets.append(button('pill', n, () => { input.value = n; paint(); }));
  input.oninput = paint;
  const readBalance = async () => {
    if (!W.account) return;
    try { const { rpc } = await import('/trade/util.js?cb=d4b2bf29'); balance = BigInt(await rpc('eth_call', [{ to: TAC, data: '0x70a08231' + word(W.account) }, 'latest'])); } catch { balance = null; }
    paint();
  };
  async function send() {
    const units = parseTac(input.value);
    if (units == null || sent) return;
    if (!W.account) { if (await connect()) readBalance(); return; }
    const from = W.account;
    sent = true; input.disabled = true; paint();
    note.textContent = say('Confirm in your wallet.', '请在钱包中确认。');
    let hash;
    try { hash = await wallet.sendTx({ to: TAC, data: transferData(to.account, units), from }); }
    catch (e) { sent = false; input.disabled = false; note.textContent = e?.message || say('Nothing was sent.', '未发送。'); paint(); return; }
    const seen = el('a', 'tl', say('View on Etherscan ↗', '在 Etherscan 查看 ↗'));
    seen.href = 'https://etherscan.io/tx/' + hash; seen.target = '_blank'; seen.rel = 'noopener noreferrer';
    note.replaceChildren(el('span', '', say('Sent. Waiting for it to land… ', '已发送，等待上链… ')), seen);
    try {
      const receipt = await wallet.receipt(hash);
      if (receipt.status !== '0x1') { note.replaceChildren(el('span', '', say('The transfer failed. No TAC moved. ', '转账失败，TAC 未转出。')), seen); return; }
      const landed = receipt.transactionHash || hash;
      seen.href = 'https://etherscan.io/tx/' + landed;
      note.replaceChildren(el('span', '', say(`${whole(units)} TAC sent. `, `已发送 ${whole(units)} TAC。`)), seen);
      go.replaceWith(button('btn', say('Tell the room', '告诉大家'), () => { d.close(); tell(`tipped @${who} ${whole(units)} $TAC ${seen.href}`); }));
      readBalance();
    } catch (e) { note.replaceChildren(el('span', '', (e?.message || '') + ' '), seen); }
  }
  d.append(el('h2', '', say('Tip TAC', '打赏 TAC')), el('p', 'full', to.name ? `${to.name} · ${to.account}` : to.account), presets, input, have, go,
    el('p', 'tally', say('From your wallet: anyone can see who tipped whom and how much. The network fee is paid in ETH.', '从钱包直接转账：任何人都能看到谁打赏了谁、多少。网络费用以 ETH 支付。')),
    note, link,
    el('p', 'tally', to.name ? say('Starfish keeps it private. You need TAC in Starfish, and they need a Starfish address.', 'Starfish 私密发送：你需要在 Starfish 中有 TAC，对方需要有 Starfish 地址。')
      : say('With no .wei or .gwei name, Starfish pays their wallet address: you stay private, the amount and their address do not.', '对方没有 .wei/.gwei 域名时，Starfish 会付到其钱包地址：你保持私密，金额和对方地址公开。')));
  paint(); readBalance();
}
