// Whether TacitBlocks would take a landing call now: what the leader asks of each candidate proof for a block. → true (it lands), false (refused:
// it counts against the machine that made it), 'stale' (the chain or the turn has moved: no mark) or 'unchecked' (no node answered for a state
// new enough to say: no mark).
//
// An endpoint can be several nodes behind one name, and one of them a block or two behind reverts a sound proof of a block whose parent has just
// landed (NotOnTop). So a success at `latest` is taken at once, and a revert is believed only from a call pinned to a block number at or after
// `floor()`, the newest Ethereum block this leader knows the block's state depends on: a node that does not have that block cannot answer for it.
import { selector, hexOf } from './abi.mjs';

const selOf = (sig) => hexOf(selector(sig)).toLowerCase();
const MOVED = ['NotOnTop', 'BadTime', 'BadQueue', 'NotYourTurn'];
const MOVED_SEL = new Set(MOVED.map((n) => selOf(`${n}()`)));
const NEVER = selOf('ProofInvalid()');                     // the same at every state
const BEHIND = /header not found|unknown block|block not found|could not find block|beyond (the )?(current )?head|missing trie node|state (is )?(not available|unavailable)|after last accepted block/i;

const dataOf = (e) => {
  for (let d = e?.rpc?.data, i = 0; d != null && i < 3; d = d.data, i++) if (typeof d === 'string' && /^0x[0-9a-f]{8}/i.test(d)) return d.slice(0, 10).toLowerCase();
  const m = /custom error:? (0x[0-9a-f]{8})/i.exec(String(e?.message || ''));
  return m ? m[1].toLowerCase() : null;
};
// no answer about the call itself: the request failed, or the node has not the block asked about
const noAnswer = (e) => !e?.rpc || [-32005, 429].includes(e.rpc.code) || BEHIND.test(String(e.message || ''));
const wordFor = (e) => (MOVED_SEL.has(dataOf(e)) || new RegExp(MOVED.join('|'), 'i').test(String(e.message || '')) ? 'stale' : false);

export function makeLandCheck({ rpc, floor, tries = 6, waitMs = 2000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  return async (call) => {
    try { await rpc.call('eth_call', [call, 'latest']); return true; } catch (e) {
      if (dataOf(e) === NEVER) return false;
    }
    for (let i = 0; i < tries; i++) {
      if (i) await sleep(waitMs);
      let at;
      try { at = Math.max(Number(BigInt(await rpc.call('eth_blockNumber'))), floor()); } catch { continue; }
      try { await rpc.call('eth_call', [call, '0x' + at.toString(16)]); return true; } catch (e) {
        if (!noAnswer(e)) return wordFor(e);
      }
    }
    return 'unchecked';
  };
}
