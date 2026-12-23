// "How a lock lives": the six steps and what each says, and how a run's real timings (from demos.json) are laid over them. Pure: no DOM, no network.

export const STAGES = [
  { id: 'statement', title: 'Statement', cap: 'write the terms down', text: 'The terms are fixed as a short byte string S: what to check, where, and who may claim. S is public, and its hash is what the proof will have to commit.' },
  { id: 'lock', title: 'Lock', cap: 'encrypt a key to them', text: 'A fresh Bitcoin key is encrypted so that only an accepting proof for S brings it out: a 31 GB file. A Taproot output pays to the matching public key; one timelocked refund leaf is the only other way out.' },
  { id: 'event', title: 'Event', cap: 'it happens elsewhere', text: 'The thing happens on its own chain: an account reaches a balance, a payment confirms, a coin is spent. No oracle or committee attests to it.' },
  { id: 'proof', title: 'Proof', cap: 'a SNARK that it happened', text: 'A program (a gate) runs in the SP1 zkVM against public data and commits exactly S. A Groth16 proof of that run is made and checked against the ceremony\u2019s key.' },
  { id: 'open', title: 'Open', cap: 'the secret key comes out', text: 'The proof is fed to the lock file. If it is accepting, the secret key comes out, and its public point must equal the lock\u2019s.' },
  { id: 'sweep', title: 'Sweep', cap: 'spend it on Bitcoin', text: 'The key signs an ordinary Taproot key-path spend: one 64-byte signature on chain, and nothing about the lock visible.' },
];

// 689 -> "11 min", 201 -> "3 min 21 s", 14.6 -> "14.6 s"
export function fmtDur(sec) {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return null;
  if (sec < 60) return `${Math.round(sec * 10) / 10} s`;
  if (sec < 600) { const m = Math.floor(sec / 60), s = Math.round(sec - m * 60); return s ? `${m} min ${s} s` : `${m} min`; }
  return `${Math.round(sec / 60)} min`;
}

// a run from the data file -> the six steps with what the run says of each. `timed` holds the stages that have a measured duration, with the width each takes of the bar.
export function runView(run) {
  const spec = run?.stages || {};
  const steps = STAGES.map((st) => {
    const x = spec[st.id] || null;
    return { ...st, sec: x?.sec ?? null, time: fmtDur(x?.sec), src: x?.src || null, note: x?.note || null, says: x?.text || null };
  });
  const total = steps.reduce((a, s) => a + (s.sec || 0), 0);
  const timed = steps.filter((s) => s.sec).map((s) => ({ id: s.id, sec: s.sec, share: total ? s.sec / total : 0 }));
  return { id: run?.id, label: run?.label, pending: !!run?.pending, total: run?.total || '', steps, timed, measured: total };
}
