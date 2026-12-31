// The Starfish side of paying for a card from TAC held privately in Starfish beta (/starfish/, the v2 pool). The card's TAC price leaves the pool as an exit to the
// order's box, the same box a buy from tETH or from the Tacit chain pays, so the shop's `fill` and the relay need nothing new. Here: the wallet's host (the reads and
// the node go through the private route, as on /starfish/), the buyer's Starfish wallet (the one this device keeps, else signed for here), the exit whose payout is
// the price (a plain send pays 10 bps under it), and the send. The order, its box and what becomes of it are cards-private.js's.
//
// What is loaded or reached is passed in, so a test can stand in for it.
import { keep, forget, recall } from '/starfish/wallet/remember.js?cb=e111c505';

export const TAC_ASSET = 2;
const URLS = ['https://tacit-node-gw.onrender.com/eth', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'];
const BORN = 26645808n;                              // the block the Starfish beta chain was made in: its records are read from there
const ONE_WAY = 'Starfish opens with an Ethereum wallet: use one that gives the same signature every time.';
// how long the wallet waits, in the background, for the block that takes the send, sending it again if the node restarts and drops it; the page watches the chain itself
const RECEIPT_MS = 30 * 60_000;

// The wallet and its host, made once, as the Starfish page makes them (dapp/starfish/card.js). `who()` is the Ethereum account the Starfish wallet was opened with.
let lib = null;
function loadHost(who) {
  return (lib ||= Promise.all([
    import('/vendor/tacit-deps.min.js'), import('/evm-wallet.js?cb=6cf496d9'), import('/json-rpc.js?cb=e832415e'), import('/starfish/wallet/starfish-v2-wallet.js?cb=7ec72a21'),
    import('/starfish/wallet/starfish-v2.js?cb=4a94ffc5'), import('/private-route.js?cb=7506dcc8'), import('/starfish/wallet/wc.js?cb=ce260420'),
  ]).then(([d, ew, jr, wm, v2, pr, wc]) => {
    // the Starfish node is asked through the private route or not at all
    (globalThis.__tacitV2 ||= {}).routeFetch ||= pr.apiFetch({ fetchImpl: () => Promise.reject(new Error('The private route is not answering, so nothing was sent to the Starfish node. Try again in a minute.')), ask: () => false });
    const routed = pr.walletRpcFetch(1), logsRoute = pr.walletRpcFetch(1);
    const rpc = jr.jsonRpc(URLS, routed);
    const each = URLS.map((u, i) => jr.jsonRpc([u], pr.walletRpcFetch(1, { voice: i + 1 })));
    const callData = (to, data) => [{ to, data }, 'latest'];
    try { wc.startWalletConnect(URLS[1]); } catch { /* the browser wallet still works */ }
    const evm = ew.makeEvmWallet({ secp: d.secp, sha256: d.sha256, hmac: d.hmac, keccak256: d.keccak_256, bytesToHex: d.bytesToHex, hexToBytes: d.hexToBytes, prfBytesToScalar: (b) => b, netName: 'mainnet' });
    const mine = {
      chainId: 1,
      owner: who,
      keccak: d.keccak_256,
      read: (to, data) => rpc('eth_call', callData(to, data)),
      readEach: async (to, data) => (await Promise.allSettled(each.map((r) => r('eth_call', callData(to, data))))).map((r) => (r.status === 'fulfilled' ? r.value : null)),
      readAt: (to, data, block = 'latest') => rpc('eth_call', [{ to, data }, block]),
      getBlock: (block = 'latest') => rpc('eth_getBlockByNumber', [block, false]),
      logSpans: true,
      getLogs: async (filter) => {
        const born = String(filter.address).toLowerCase() === v2.V2_CONTRACTS.chain ? BORN : 26599069n;
        const given = BigInt(filter.fromBlock && /^0x/.test(filter.fromBlock) ? filter.fromBlock : 0);
        const node = jr.jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://rpc.mevblocker.io'], logsRoute, { timeoutMs: 8_000 }), last = /^0x/.test(filter.toBlock || '') ? BigInt(filter.toBlock) : null, head = last ?? BigInt(await node('eth_blockNumber', [])), asks = [];
        for (let a = given > born ? given : born; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : last == null ? 'latest' : filter.toBlock }]));
        return (await Promise.all(asks)).flat();
      },
      txStatus: async (hash) => {
        const got = (await Promise.allSettled(each.map((r) => r('eth_getTransactionReceipt', [hash])))).map((x) => (x.status === 'fulfilled' && x.value ? (x.value.status === '0x1' ? 'mined' : 'reverted') : null));
        if (got.includes('mined')) return 'mined';
        return got.filter((x) => x === 'reverted').length >= 2 ? 'reverted' : null;
      },
    };
    // (a vault's private buy, swap/hop.js, opens the same wallet with its own: each names its own when it opens it)
    const use = () => wm.configureV2Wallet(mine);
    use();
    return { use, evm, factory: wm.default, core: v2.V2_CONTRACTS.chain, quote: v2.readV2Fee };
  }).catch((e) => { lib = null; throw e; }));
}
const pickSheet = (list) => import('/trade/sign-in.js?cb=0ab4f3fe').then((m) => m.pickWalletSheet(list));

export function makeStarfishPay({ conn, host = loadHost, kept = recall, keepRoot = keep, drop = forget, pick: sheet = pickSheet }) {
  let owner = null;                                   // the Ethereum account of the Starfish wallet in use
  let other = false;                                  // the reader asked for another account: the kept wallet is not reopened, and the list of wallets is shown
  const made = () => host(() => owner);
  // the wallet connected on this page is asked first; with another account asked for, the reader picks
  const pick = (list) => {
    const mine = other ? null : conn.wallet.available?.().find((w) => w.provider === conn.W.prov)?.info?.uuid;
    return mine && list.some((y) => y.uuid === mine) ? mine : sheet(list);
  };
  const stopped = () => Object.assign(new Error('The Starfish wallet was not opened. Nothing was paid.'), { quiet: true });

  // The buyer's Starfish wallet -> { wallet, address, from, ends, core }: the one this device keeps (opened on /starfish/ or here before), else the Ethereum wallet signs for
  // it, as on the Starfish page.
  async function open(say) {
    say('Opening your Starfish wallet.', false, 0);
    const h = await made();
    h.use?.();
    let got = other ? null : await kept(async () => h.evm).catch(() => null);
    if (!got) {
      try {
        say('Connect the Ethereum wallet your Starfish wallet was made with.', false, 0);
        const c = await h.evm.connect({ pick, direct: !other });
        const address = '0x' + String(c.address).replace(/^0x/, '').toLowerCase();
        say('Sign the Starfish wallet message in your wallet.', false, 0);
        const root = await h.evm.deriveV2Root({ pick, expect: address, offer: ONE_WAY, onStep: (x, i) => {
          if (x === 'confirm') say('Sign the same message once more. The first time asks twice, so the same Starfish wallet opens every time.', false, 0);
          else if (x === 'sign-v2' && i?.of === 2) say('Sign the Starfish wallet message in your wallet. Step 1 of 2.', false, 0);
        } });
        keepRoot(address, root);
        got = { address, root };
      } catch (e) { if (e?.code === 4001 || /cancel|reject|denied/i.test(e?.message || '')) throw stopped(); throw e; }
    }
    other = false;
    owner = got.address;
    const wallet = h.factory.forRoot(got.root);
    await wallet.ready;
    // what the reader can tell it by: the Ethereum account it is made from, and the last 8 characters of its own address (the Starfish page shows them as "Check")
    const end = (await wallet.address()).slice(-8).toLowerCase();
    return { wallet, address: got.address, from: `${got.address.slice(0, 6)}…${got.address.slice(-4)}`, ends: `${end.slice(0, 4)} ${end.slice(4)}`, core: h.core };
  }
  // let the kept wallet go, so the next buy asks which account (the Starfish page asks again too)
  async function another() { other = true; owner = null; await drop(); }

  // The exit that pays out exactly `units` (1e-8 TAC), else the least over it: { shares, paid, value }. `value` is what a send of as much would be asked for, which is
  // what `sendable` measures. At most a few units over, when the pool's rate skips the exact figure.
  async function plan(s, units) {
    let value = units + units / 999n + 2n;
    for (let i = 0; i < 6; i++, value += units / 1_000_000n + 3n) {
      const exact = await s.wallet.exitTrim(TAC_ASSET, value, 1n << 62n, units);
      if (exact) return { shares: exact.shares, paid: exact.paid, value };
      const near = await s.wallet.exitTrim(TAC_ASSET, value, 1n, 0n);
      if (near && near.paid >= units) return { shares: near.shares, paid: near.paid, value };
    }
    throw new Error('The pool’s rate could not be matched to this price just now. Nothing was paid; try again.');
  }
  // null when one spend of this wallet can pay `p`, else { have, combine }: what it holds (units), and whether it holds enough in notes too small to pay together
  async function short(s, p) {
    const [one, all] = await Promise.all([s.wallet.sendable(TAC_ASSET), s.wallet.balances()]);
    if (p.value <= one.send) return null;
    const have = BigInt(all[TAC_ASSET] || 0);
    return { have, combine: !!one.canCombine && have > p.paid };
  }
  // Sends `p` to `box`. -> { done } once the Starfish node holds the spend; throws if nothing was sent. `confirm(info)` asks the buyer before anything is proven, and
  // `beforePost()` runs when the proof is made, before the node sees it (the order is posted there). `done` is the wallet's own result, once its block is in.
  function send(s, p, box, { confirm, beforePost, onStage }) {
    return new Promise((resolve, reject) => {
      let held = false, done = null;
      const take = () => { if (!held) { held = true; resolve({ done }); } };
      done = s.wallet.send(TAC_ASSET, String(p.paid), box, {
        exitShares: p.shares, exitPaid: p.paid, confirm, beforePost, timeoutMs: RECEIPT_MS,
        onStage: (stage, info) => { try { onStage?.(stage, info); } catch { /* the page's words */ } if (stage === 'accepted') queueMicrotask(take); },
      });
      done.then(take, (e) => { if (!held) reject(e); });
    });
  }
  // how long the node says a block takes, in minutes (null when it does not say)
  const minutes = async () => { try { const q = await (await made()).quote(); const s = Number(q?.estimateSeconds); return s > 0 ? Math.max(1, Math.round(s / 60)) : null; } catch { return null; } };

  return { open, another, plan, short, send, minutes };
}
