// Daemon wiring for the stuck-TAC rebalance loop (lib/stuck-rebalance.mjs) in fastbridge-lp/server.mjs.
// Runs only for TAC providers (!PAIR && !TETH) when FB_LP_STUCK_REBALANCE=dry|on or config.stuckRebalance.mode is set.
// Moves stuck Bitcoin TAC only to the provider's own derived reverse address (never typed) or through atomic
// btcswap-desk swaps verified by dapp/btcswap-holder.js under the configured maxDiscountBps floor.

import { resolve } from 'node:path';
import { makeFileStore, makeMemoryStore } from './store.mjs';
import { agreedFeeRate } from './recycle.mjs';
import { stuckRebalanceConfig, makeStuckRebalancer } from './stuck-rebalance.mjs';
import { makeOwnNotes, makeReflectionTracking } from '../../dapp/btcswap-notes.js';
import { deskClient } from '../../dapp/btcswap-desk.js';
import { makeBtcSwapHolder } from '../../dapp/btcswap-holder.js';
import { hmac, sha256, hexToBytes, concatBytes } from '../../dapp/vendor/tacit-deps.min.js';

const FWD_TERMINAL = new Set(['done', 'refunded', 'rejected', 'aborted', 'lost']);
const te = new TextEncoder();
const u32le = (n) => Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
const anchorOf = (txid, vout) => concatBytes(Uint8Array.from(hexToBytes(txid)).reverse(), u32le(Number(vout)));

export async function wireStuckRebalance({
  C,
  key,
  btc,
  tacit,
  ux,
  service,
  swapStore,
  rside = null,
  data,
  network = 'mainnet',
  dry = false,
  log = () => {},
  alert = () => {},
  env = process.env,
}) {
  const cfg = stuckRebalanceConfig(C, env);
  if (cfg.mode === 'off') return null;
  // --dry-run on the CLI always forces dry mode so nothing is ever broadcast
  if (dry && cfg.mode === 'on') cfg.mode = 'dry';

  const kv = dry ? makeMemoryStore() : makeFileStore(resolve(data, 'stuck-rebalance'));
  const holderStore = dry ? makeMemoryStore() : makeFileStore(resolve(data, 'stuck-rebalance/swaps'));
  const apiBase = String(process.env.TACIT_WORKER_BASE || C.apiBase || 'https://api.tacit.finance').replace(/\/$/, '');
  const ownNotes = makeOwnNotes({ btc, tacit, asset: C.btcAsset });
  const tracking = makeReflectionTracking({ base: apiBase, pool: ux.pool, network });
  const holderSeed = hmac(sha256, key, te.encode('tacit-fastbridge-stuck-rebalance-seed-v1'));

  const desks = cfg.desks.map((url) => ({ url, ...deskClient({ base: url }) }));
  const deskByUrl = new Map(desks.map((d) => [d.url, d]));
  const holders = new Map();
  const holderFor = (url) => {
    if (!holders.has(url)) {
      const desk = deskByUrl.get(url);
      if (!desk) throw new Error(`unknown desk url "${url}"`);
      holders.set(url, makeBtcSwapHolder({
        seed: holderSeed,
        now: () => Math.floor(Date.now() / 1000),
        store: holderStore,
        btc,
        desk,
        policy: { csvBlocks: cfg.maxCsvBlocks },
        tracking,
      }));
    }
    return holders.get(url);
  };

  const quiet = async () => {
    for (const r of await swapStore.list()) if (!FWD_TERMINAL.has(r.phase)) return false;
    if (service.reservations && [...service.reservations.values()].some((r) => r.until > Math.floor(Date.now() / 1000))) return false;
    return (await service.held()) === 0n;
  };

  const reverseEnabled = !!rside;
  const reverseNotes = rside ? makeOwnNotes({ btc: rside.btc, tacit, asset: C.btcAsset }) : null;
  const reverseBalance = async () => {
    if (!reverseNotes) return 0n;
    const ns = await reverseNotes.notes();
    return ns.reduce((s, n) => s + BigInt(n.amount), 0n);
  };

  // Move stuck TAC notes from MAIN address to the provider's own derived REVERSE address (never a typed address).
  // Uses btc.tx.transfer with ECDH blinding + amount keystream to rside.prims.wallet.pub so rside opens the note natively.
  const sendToReverse = rside ? async ({ notes, amount, feeRate }) => {
    if (rside.btc.address === btc.address) throw new Error('stuck-rebalance: reverse address must differ from main address');
    const ownSpk = btc.prims.p2wpkhScript(btc.wallet.pub);
    const revPub = rside.prims.wallet.pub;
    const revSpk = rside.prims.p2wpkhScript(revPub);
    const inputs = notes.map((n) => ({
      txid: n.txid,
      vout: Number(n.vout),
      value: Number(n.value ?? btc.prims.DUST),
      amount: BigInt(n.amount),
      blinding: BigInt(n.blinding),
      spk: ownSpk,
      witnessSizes: [72, 33],
      sign: (tx, idx, prevouts) => btc.prims.signP2wpkhInput(tx, idx, prevouts[idx].value),
    }));
    const inSum = inputs.reduce((s, i) => s + i.amount, 0n);
    const sendAmt = BigInt(amount);
    if (sendAmt <= 0n || sendAmt > inSum) throw new Error('stuck-rebalance: reverse send amount outside input sum');
    const anchor = anchorOf(inputs[0].txid, inputs[0].vout);
    const outputs = [{
      amount: sendAmt,
      blinding: tacit.deriveBlinding(btc.wallet.priv, revPub, anchor, 0),
      script: revSpk,
      keystream: tacit.deriveAmountKeystreamECDH(btc.wallet.priv, revPub, anchor, 0),
    }];
    if (inSum > sendAmt) {
      outputs.push({
        amount: inSum - sendAmt,
        blinding: tacit.deriveChangeBlinding(btc.wallet.priv, anchor, 1),
        script: ownSpk,
        keystream: tacit.deriveAmountKeystreamSelf(btc.wallet.priv, anchor, 1),
      });
    }
    const rate = feeRate ?? await btc.feeRate();
    const pair = btc.tx.transfer({
      asset: hexToBytes(String(C.btcAsset).replace(/^0x/, '')),
      inputs,
      outputs,
      satsUtxos: await btc.satsUtxos(),
      feeRate: rate,
    });
    await btc.broadcast({ ...pair, revealTxid: pair.revealTxid });
    ownNotes.forget();
    reverseNotes.forget();
    return { txid: pair.revealTxid, feeSats: (pair.commitFee || 0) + (pair.revealFee || 0) };
  } : null;

  const checkReverseTx = async (txid) => {
    const s = await btc.status(txid);
    return { confirmations: s ? s.confirmations : 0 };
  };

  const startDeskSwap = async ({ url, notes, amount, quote }) => {
    const h = holderFor(url);
    const rec = await h.start({
      asset: hexToBytes(String(C.btcAsset).replace(/^0x/, '')),
      amount: BigInt(amount),
      notes: notes.map((n) => ({ ...n, amount: BigInt(n.amount), blinding: BigInt(n.blinding) })),
      quote,
    });
    await h.step(rec);
    ownNotes.forget();
    return { swapId: rec.id };
  };

  const stepDeskSwap = async (swapId) => {
    const rec = await holderStore.get(swapId);
    if (!rec) return { phase: 'refunded', why: 'swap record missing' };
    const deskUrl = (await kv.get('stuck-rebalance'))?.pending?.url;
    const h = holderFor(deskUrl || cfg.desks[0]);
    const next = await h.step(rec);
    if (next.phase === 'done') ownNotes.forget();
    return { phase: next.phase, out: next.out, why: next.why || null };
  };

  const rebalancer = makeStuckRebalancer({
    cfg,
    asset: C.btcAsset,
    readNotes: () => ownNotes.notes(),
    tracking,
    fwd: swapStore,
    rev: rside ? rside.swaps : null,
    ethFree: () => service.free(),
    reverseEnabled,
    reverseBalance,
    desks,
    quiet,
    sendToReverse,
    checkReverseTx,
    startDeskSwap,
    stepDeskSwap,
    feeRate: (cap) => agreedFeeRate({ bases: C.btcBases, cap, minAnswers: 2 }),
    load: async () => { const r = await kv.get('stuck-rebalance'); if (r) delete r.id; return r; },
    save: async (s) => kv.put({ ...s, id: 'stuck-rebalance' }),
    log,
    alert,
  });

  log({
    level: 'info',
    msg: 'stuck-TAC rebalance loop wired',
    mode: cfg.mode,
    maxDiscountBps: cfg.maxDiscountBps,
    reverseEnabled,
    desks: cfg.desks,
    everySecs: cfg.everySecs,
  });

  const timer = setInterval(() => {
    rebalancer.step().catch((e) => log({ level: 'warn', msg: 'stuck-rebalance tick error', error: String((e && e.message) || e).slice(0, 160) }));
  }, cfg.everySecs * 1000);
  timer.unref();

  const wrap = (inner) => async (req) => {
    const r = await inner(req);
    if (!(req && req.method === 'GET' && req.path === '/info' && r && r.status === 200 && r.body && typeof r.body === 'object')) return r;
    return { ...r, body: { ...r.body, stuckRebalance: rebalancer.info() } };
  };

  return { rebalancer, wrap, stop: () => clearInterval(timer) };
}
