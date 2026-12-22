// A tETH provider's earnings back to its pool ether. Each take lands as a bound note at the provider's Taproot address (dapp/fastbridge-teth.js); once the
// reflection has it, it moves to the provider's private balance by the fast lane, signed by the Bitcoin key, with no fee (the pool takes none out of an
// ether-backed asset leaving Bitcoin this way) and no Bitcoin transaction. A note that is not ready yet is looked at again on the next step.
//
// Pure but for what is handed in: `utxos()` the Taproot address's outputs, `fetchTx`, `witnessFor` (POST /reflection/note-witness), `ux` the pool module.

import { openBoundNote, fastLaneNote, makePoolRoots } from '../../dapp/btc-bind.js';
import { TETH_ASSET } from '../../dapp/fastbridge-teth.js';

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const SPENT_SLOT = 70n;      // ConfidentialPool nullifierSpent

export function makeTethRecycle({ tacit, prims, priv, ux, utxos, fetchTx, witnessFor, keccak256, hexToBytes, log = () => {}, alert = () => {}, retrySecs = 1800, now = () => Math.floor(Date.now() / 1000), asset = TETH_ASSET }) {
  const binding = ux.chainBindingHex();
  const authKey = '0x' + hex(prims.wallet.xonly());
  const getStorageAt = (to, slot) => ux.rpc('eth_getStorageAt', [to, slot, 'latest']);
  const roots = makePoolRoots({ pool: ux.cfg.pool, getStorageAt, keccak256 });
  const spent = async (nu) => BigInt(await getStorageAt(ux.cfg.pool, '0x' + hex(keccak256(hexToBytes(String(nu).replace(/^0x/, '').padStart(64, '0') + SPENT_SLOT.toString(16).padStart(64, '0')))))) !== 0n;
  const asked = new Map();      // outpoint -> when its move was last sent
  const done = new Set();
  let busy = false;

  // One look: every note that is ready is moved. Resolves to what it did.
  async function step() {
    if (busy) return { busy: true };
    busy = true;
    const out = { moved: 0, waiting: 0, failed: 0 };
    try {
      for (const u of await utxos()) {
        const k = `${u.txid}:${u.vout}`;
        if (done.has(k) || !(u.status && u.status.confirmed)) continue;
        try {
          const tx = await fetchTx(u.txid);
          const o = tx && openBoundNote({ tacit, priv: prims.wallet.priv, pub: prims.wallet.pub, tx, vout: u.vout });
          if (!o || o.asset !== asset || '0x' + o.target !== binding.toLowerCase()) continue;
          const note = { txid: u.txid, vout: u.vout, amount: o.amount, blinding: o.blinding, asset: '0x' + o.asset };
          const lane = await fastLaneNote({ pool: ux.pool, roots, witnessFor, note, authKey, chainBinding: binding });
          if (lane.nullifier && await spent(lane.nullifier)) { done.add(k); asked.delete(k); log({ level: 'info', msg: 'a take is back in the pool', note: k, amount: String(o.amount) }); continue; }
          if (!lane.ready || now() - (asked.get(k) ?? -Infinity) < retrySecs) { out.waiting++; continue; }
          asked.set(k, now());
          await ux.fastlaneExit({ walletPriv: priv, notes: [lane.input], authPriv: '0x' + hex(prims.wallet.priv), spendRoot: lane.spendRoot, bitcoinSpentRoot: lane.bitcoinSpentRoot, fee: 0n, selfRelay: false, waitOpts: { viaRelay: true } });
          out.moved++;
          log({ level: 'info', msg: 'a take was sent back to the pool', note: k, amount: String(o.amount) });
        } catch (e) {
          out.failed++;
          alert({ level: 'warn', msg: 'a take could not be sent back to the pool yet', note: k, error: String((e && e.message) || e).slice(0, 160) });
        }
      }
      return out;
    } finally { busy = false; }
  }
  return { step };
}
