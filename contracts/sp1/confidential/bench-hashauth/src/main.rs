//! stdin (u32 each): mode, hash (0 soft keccak-f like the pinned guest, 1 SP1 keccak syscall, 2 SHA-256 through
//! the SP1 sha2 patch, chains on a cached seed block as SPHINCS+-SHA2 does), n (bytes kept
//! per chain value), log2 w, reps.
//! mode 0: nothing. 1: keygen+sign. 2: keygen+sign+verify. 3: `reps` bare hashes of one block.
//! 4: `reps` Merkle-style 64-byte keccaks (the pinned guest's tree step).
//! verify cost = cycles(mode 2) - cycles(mode 1), the same deterministic work minus the verify.
#![no_main]
sp1_zkvm::entrypoint!(main);

use sha2::{Digest, Sha256};

const RATE: usize = 136;

fn permute(st: &mut [u64; 25], syscall: bool) {
    if syscall {
        unsafe { sp1_lib::syscall_keccak_permute(st as *mut [u64; 25]) };
    } else {
        tiny_keccak::keccakf(st);
    }
}

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

fn keccak(parts: &[&[u8]], syscall: bool) -> [u8; 32] {
    let mut st = [0u64; 25];
    let mut buf = [0u8; RATE];
    let mut fill = 0usize;
    let absorb = |st: &mut [u64; 25], buf: &[u8; RATE]| {
        for i in 0..RATE / 8 {
            st[i] ^= u64::from_le_bytes(buf[i * 8..i * 8 + 8].try_into().unwrap());
        }
        permute(st, syscall);
    };
    for p in parts {
        for &b in p.iter() {
            buf[fill] = b;
            fill += 1;
            if fill == RATE {
                absorb(&mut st, &buf);
                fill = 0;
            }
        }
    }
    for b in buf[fill..].iter_mut() {
        *b = 0;
    }
    buf[fill] ^= 0x01;
    buf[RATE - 1] ^= 0x80;
    absorb(&mut st, &buf);
    let mut out = [0u8; 32];
    for i in 0..4 {
        out[i * 8..i * 8 + 8].copy_from_slice(&st[i].to_le_bytes());
    }
    out
}

struct P {
    kind: u32,
    seed_state: Sha256,
    n: usize,
    lw: u32,
    w: u32,
    len1: usize,
    len: usize,
    sys: bool,
}

fn params(n: usize, lw: u32, kind: u32, seed: &[u8; 32]) -> P {
    let sys = kind == 1;
    let mut block = [0u8; 64];
    block[..32].copy_from_slice(seed);
    let mut seed_state = Sha256::new();
    seed_state.update(block);
    let w = 1u32 << lw;
    let len1 = (8 * n + lw as usize - 1) / lw as usize;
    let max = (len1 as u32) * (w - 1);
    let mut len2 = 1usize;
    while (1u32 << (lw * len2 as u32)) <= max {
        len2 += 1;
    }
    P { kind, seed_state, n, lw, w, len1, len: len1 + len2, sys }
}

fn chain(p: &P, seed: &[u8; 32], idx: usize, from: u32, to: u32, x: &[u8]) -> [u8; 32] {
    let mut cur = [0u8; 32];
    cur[..p.n].copy_from_slice(&x[..p.n]);
    for s in from..to {
        let adrs = [(idx as u16).to_le_bytes(), (s as u16).to_le_bytes()].concat();
        let h: [u8; 32] = if p.kind == 2 {
            let mut st = p.seed_state.clone();
            st.update(&adrs);
            st.update(&cur[..p.n]);
            st.finalize().into()
        } else {
            keccak(&[seed, &adrs, &cur[..p.n]], p.sys)
        };
        cur = [0u8; 32];
        cur[..p.n].copy_from_slice(&h[..p.n]);
    }
    cur
}

fn digits(p: &P, d: &[u8; 32]) -> Vec<u32> {
    let mut v = Vec::with_capacity(p.len);
    let mut bits = 0usize;
    for _ in 0..p.len1 {
        let mut x = 0u32;
        for _ in 0..p.lw {
            let byte = d[(bits / 8).min(31)];
            x = (x << 1) | ((byte >> (7 - (bits % 8))) & 1) as u32;
            bits += 1;
        }
        v.push(x);
    }
    let csum: u32 = v.iter().map(|&x| p.w - 1 - x).sum();
    let len2 = p.len - p.len1;
    for k in (0..len2).rev() {
        v.push((csum >> (p.lw * k as u32)) & (p.w - 1));
    }
    v
}

fn compress(p: &P, seed: &[u8; 32], ends: &[[u8; 32]]) -> [u8; 32] {
    let mut parts: Vec<&[u8]> = vec![seed];
    for e in ends {
        parts.push(&e[..p.n]);
    }
    hash(&parts, p.kind)
}

fn hash(parts: &[&[u8]], kind: u32) -> [u8; 32] {
    if kind == 2 {
        sha(parts)
    } else {
        keccak(parts, kind == 1)
    }
}

pub fn main() {
    let mode = sp1_zkvm::io::read::<u32>();
    let kind = sp1_zkvm::io::read::<u32>();
    let n = sp1_zkvm::io::read::<u32>() as usize;
    let lw = sp1_zkvm::io::read::<u32>();
    let reps = sp1_zkvm::io::read::<u32>();
    let mut sink = 0u8;
    match mode {
        0 => {}
        3 => {
            let mut x = [7u8; 32];
            for _ in 0..reps {
                x = hash(&[&x, &[1u8; 32], &[2u8; 32]], kind);
            }
            sink ^= x[0];
        }
        4 => {
            let mut x = [7u8; 32];
            for _ in 0..reps {
                x = hash(&[&x, &[9u8; 32]], kind);
            }
            sink ^= x[0];
        }
        _ => {
            let seed = [0x5au8; 32];
            let p = params(n, lw, kind, &seed);
            for r in 0..reps {
                let msg = hash(&[&r.to_le_bytes()], kind);
                let mut sig = Vec::new();
                let mut ends = Vec::new();
                let dg = digits(&p, &msg);
                for i in 0..p.len {
                    let sk = hash(&[&seed, &(i as u32).to_le_bytes()], kind);
                    sig.push(chain(&p, &seed, i, 0, dg[i], &sk));
                    ends.push(chain(&p, &seed, i, dg[i], p.w - 1, &sig[i]));
                }
                let pk = compress(&p, &seed, &ends);
                if mode == 2 {
                    let mut e2 = Vec::new();
                    for i in 0..p.len {
                        e2.push(chain(&p, &seed, i, dg[i], p.w - 1, &sig[i]));
                    }
                    let pk2 = compress(&p, &seed, &e2);
                    assert_eq!(pk, pk2);
                }
                sink ^= pk[0];
            }
        }
    }
    sp1_zkvm::io::commit(&sink);
}
