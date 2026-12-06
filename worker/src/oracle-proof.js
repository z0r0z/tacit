// The newest TacProvenOracle proof, passed from the prover box to whoever records it (the vault keeper) and whoever reads it (the vault page).
//
//   POST /oracle/proof { publicValues, proof }   kept when the oracle's own `record` takes it (an eth_call that answers the proof's interval)
//                                                 and its interval is newer than the one held; nothing else is kept
//   GET  /oracle/proof                           { publicValues, proof, oracle, vkey, x, at } as tac-oracle-host writes it, 404 while there is none
//
// Anyone may post. What reads it records it through the oracle after its own eth_call, so this holds a copy and is trusted with nothing.
// One post per client per RATE_MS bounds the calls.
//
// Storage (KV): op:latest ({ publicValues, proof, oracle, vkey, x, at }, for the oracle in use), op:rate:<client> (when it last posted, kept a minute).
export const ORACLE_PROOF = Object.freeze({
  oracle: '0x0000000000008FCD92818FD5f9930A7FeCed0b2A',         // the TacProvenOracle both vaults price from
  // contracts/sp1/tac-oracle/elf-vkey-pin.json: the program every TacProvenOracle is deployed with
  vkey: '0x00a80a91f18c8fe571603e39957eb27194c2bfac027b1c894d399f513204e0fb',
  record: '0x3113428b',                                       // record(bytes,bytes,bytes[],bytes[],bytes[])
  proofHex: 576,                                              // 288 bytes, what the page and the keeper expect
  maxPublicValuesHex: 2048,
  rateMs: 15_000,
});

const HEX = /^[0-9a-f]*$/;
const WORD = /^0x[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function oracleProofConfig(env = {}) {
  const vkey = String(env.ORACLE_PROOF_VKEY || '').toLowerCase();
  const oracle = String(env.ORACLE_PROOF_ADDRESS || '');
  return { ...ORACLE_PROOF, ...(WORD.test(vkey) ? { vkey } : {}), ...(ADDRESS.test(oracle) ? { oracle } : {}) };
}

// The interval a proof is for: the low 32 bits of the public values' second word.
export const proofInterval = (publicValues) => Number(BigInt('0x' + publicValues.slice(64, 128)) & 0xffffffffn);

// record(publicValues, proof, [], [], []), as the keeper and the page send it. Both arguments bare hex.
export function recordCalldata(publicValues, proof, selector = ORACLE_PROOF.record) {
  const word = (n) => n.toString(16).padStart(64, '0');
  const bytes = (h) => word(h.length / 2) + h.padEnd(Math.ceil(h.length / 64) * 64, '0');
  const parts = [bytes(publicValues), bytes(proof), word(0), word(0), word(0)];
  let head = '', off = parts.length * 32;
  for (const t of parts) { head += word(off); off += t.length / 2; }
  return selector + head + parts.join('');
}

// kv: { get, put(key, value, { expirationTtl }?) }. verify({ to, data }) is an eth_call of that at the latest block → { ok, result } | { ok: false, definite? } as ethCallVerdict
// answers: `definite` only when the chain said the proof is bad (a node that could not answer is not a verdict). Every call answers { status, body }.
export function makeOracleProof({ kv, cfg = ORACLE_PROOF, verify, now = () => Date.now(), lock = (fn) => fn() }) {
  async function latest() {
    const raw = await kv.get('op:latest');
    try {
      const p = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      return p?.oracle === cfg.oracle ? p : null;
    } catch { return null; }
  }
  return {
    async get() {
      const p = await latest();
      return p ? { status: 200, body: p } : { status: 404, body: { ok: false, error: 'no proof posted yet' } };
    },
    async submit({ publicValues, proof, client = 'anon' }) {
      const norm = (x) => String(x ?? '').toLowerCase().replace(/^0x/, '');
      const pv = norm(publicValues), pf = norm(proof);
      if (!HEX.test(pv) || !HEX.test(pf) || pv.length < 128 || pv.length % 64 || pv.length > cfg.maxPublicValuesHex || pf.length !== cfg.proofHex) {
        return { status: 400, body: { ok: false, error: 'not a proof' } };
      }
      const x = proofInterval(pv);
      const held = await latest();
      if (held && x <= held.x) return { status: 409, body: { ok: false, error: `interval ${x} is not newer than ${held.x}`, x: held.x } };
      const last = Number(await kv.get(`op:rate:${client}`)) || 0;
      if (now() - last < cfg.rateMs) return { status: 429, body: { ok: false, error: 'too soon' } };
      await kv.put(`op:rate:${client}`, String(now()), { expirationTtl: 60 });
      const v = await verify({ to: cfg.oracle, data: recordCalldata(pv, pf, cfg.record) });
      // `record` answers (x, count).
      const taken = v?.ok && /^0x[0-9a-fA-F]{128}$/.test(v.result || '') && BigInt(v.result.slice(0, 66)) === BigInt(x);
      if (!taken) {
        return v?.definite
          ? { status: 400, body: { ok: false, error: 'the oracle does not take this proof' } }
          : { status: 503, body: { ok: false, error: 'could not check the proof, try again' } };
      }
      return lock(async () => {
        const again = await latest();
        if (again && x <= again.x) return { status: 409, body: { ok: false, error: `interval ${x} is not newer than ${again.x}`, x: again.x } };
        const rec = { publicValues: '0x' + pv, proof: '0x' + pf, oracle: cfg.oracle, vkey: cfg.vkey, x, at: Math.floor(now() / 1000) };
        await kv.put('op:latest', JSON.stringify(rec));
        return { status: 200, body: { ok: true, x } };
      });
    },
  };
}

const kvLocks = new WeakMap();
export function buildOracleProof(env, { verify } = {}) {
  const kv = env.CONFIDENTIAL_KV || env.REGISTRY_KV;
  if (!kv || !verify) return null;
  if (!kvLocks.has(kv)) {
    let tail = Promise.resolve();
    kvLocks.set(kv, (fn) => { const p = tail.then(fn, fn); tail = p.then(() => {}, () => {}); return p; });
  }
  return makeOracleProof({ kv, cfg: oracleProofConfig(env), verify, lock: kvLocks.get(kv) });
}
