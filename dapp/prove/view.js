// What /prove/ shows, from the computer's own tacit-prover (GET /health and GET /mine on 127.0.0.1) and nothing else: no wallet,
// no network. app.js reads and paints; this only turns the answers into words, so a jsdom-free test can check every state.

// The local prover's state: 'none' (nothing answers), 'old' (a tacit-prover from before GET /mine, which the setup line updates),
// 'paused', 'waiting' (on, nothing leased yet) or 'proving' (a pool job under way).
export function localState(health, mine) {
  if (!health?.ok) return 'none';
  if (!mine || typeof mine.on !== 'boolean') return 'old';
  if (!mine.on) return mine.job ? 'proving' : 'paused';
  return mine.job ? 'proving' : 'waiting';
}

// Whether this computer's tacit-prover is older than what the setup line installs. A prover never updates itself and reports no version, so this reads the
// shape of its GET /mine: no `salt` at all is from before salt mining; a `salt` with no `background` is v0.6.0 to v0.6.2 (which grind on every core at normal
// priority, on battery too, and v0.6.0 sends faster than the pool takes). null when it is current. A field the next release adds is one more line here.
export function proverUpdate(mine) {
  if (!mine || typeof mine !== 'object') return null;
  if (!('salt' in mine)) return 'salt';
  if (mine.salt && typeof mine.salt === 'object' && !('background' in mine.salt)) return 'gentle';
  return null;
}
// The line that tells that computer to run the setup line again, and what the update brings.
export function updateText(kind) {
  const a = 'Run the setup line again to update tacit-prover: it then';
  return kind === 'salt' ? `${a} mines salts between proofs.` : kind === 'gentle' ? `${a} mines salts more gently, on a quarter of your cores at the lowest priority and not on battery.` : '';
}

const STAGE = { core: 'Proving', shrink: 'Compressing', wrap: 'Wrapping', groth16: 'Sealing' };

const mins = (s) => (s < 90 ? 'about a minute' : `about ${Math.round(s / 60)} min`);

// A pool job as a bar: how far along (0 to 1, null before this computer has timed a whole proof), the stage's name and the time left.
export function jobView(job) {
  if (!job) return null;
  const secs = Number(job.secs) || 0, eta = job.eta == null ? null : Number(job.eta);
  const pct = eta == null ? null : Math.min(0.99, secs / Math.max(1, secs + eta));
  return {
    pct,
    step: Math.max(0, Object.keys(STAGE).indexOf(job.stage)),
    stage: STAGE[job.stage] || 'Proving',
    left: eta == null ? `${Math.floor(secs / 60)} min in` : `${mins(eta)} left`,
  };
}

// The headline and the button for a state; `paused` with a job still running finishes that one proof first.
export function headline(state, mine) {
  switch (state) {
    case 'none': return { title: 'Set up this computer', button: null };
    case 'old': return { title: 'Update tacit-prover to start from here', button: null };
    case 'paused': return { title: 'Paused', button: 'Start proving' };
    case 'waiting': return { title: mine?.salt?.on ? 'Mining salts until the next proof' : 'Waiting for the next proof', button: 'Pause' };
    case 'proving': return { title: mine?.on ? 'Proving' : 'Pausing after this proof', button: mine?.on ? 'Pause' : 'Start proving' };
    default: return { title: '', button: null };
  }
}

// Proving needs a computer: a phone or tablet is told so instead of being shown a Terminal line.
export const isPhone = (ua = '') => /\b(iPhone|iPad|iPod|Android|Mobile)\b/.test(ua);

// A Windows PC proves in Ubuntu on WSL 2: the same setup line, pasted in Ubuntu once `wsl --install` has put it there.
export const isWindows = (ua = '') => /\bWindows NT\b/.test(ua);

// What the setup line's button and the words around it say on each kind of computer.
export function setupText(os) {
  if (os === 'win') {
    return {
      button: 'Copy, then paste in Ubuntu',
      hint: 'Leave the Ubuntu window open while it proves. The first proof downloads 6.2 GB.',
      need: 'Enter your address first',
      copied: 'Copied. Paste it in Ubuntu: it takes about a minute, and this page sees it start.',
    };
  }
  return {
    button: 'Copy, then paste in Terminal',
    hint: 'Once per computer, on a Mac with Apple silicon or Linux. The first proof downloads 6.2 GB.',
    need: 'Enter your address first',
    copied: 'Copied. Paste it in Terminal: it takes about a minute, and this page sees it start.',
  };
}

// An address typed or pasted as mixed capitals carries a checksum (EIP-55: each letter's case is the next hex digit of the keccak of the lowercase address): when it does
// not match, a letter was mistyped, and TAC sent there would be lost. All lowercase or all capitals claim no checksum and pass. `keccak` is keccak_256, handed in so this stays
// free of imports: bytes in, bytes out.
export function checksumBad(address, keccak) {
  const h = String(address || '').replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{40}$/.test(h) || h === h.toLowerCase() || h === h.toUpperCase()) return false;
  const hash = Array.from(keccak(new TextEncoder().encode(h.toLowerCase())), (b) => b.toString(16).padStart(2, '0')).join('');
  return Array.from(h).some((c, i) => /[a-f]/i.test(c) && (parseInt(hash[i], 16) >= 8) !== (c === c.toUpperCase()));
}
