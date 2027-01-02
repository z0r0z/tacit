//! The slow steps of finding one's own notes, for a browser with 128-bit vectors: shared points of secp256k1, whole memos of the Tacit chain and of the pool, and every note a bridge
//! mint or a deposit could have left, many at a time. All of it takes the same time whatever the key is. One buffer carries what goes in and what comes out (`buf`); keys live here
//! until `clear`. build/scan-wasm does the same work one at a time, for browsers without vectors.
#![cfg_attr(target_arch = "wasm32", no_std)]
pub mod bridge;
pub mod curve;
pub mod field;
pub mod keccak;
pub mod kem;
pub mod lanes;
pub mod memo;
pub mod ntt;
pub mod sha256;
pub mod simd;

#[cfg(target_arch = "wasm32")]
mod exports {
    use crate::{bridge::Grid, curve, field, kem, lanes::wasm::Wasm, memo};
    use core::{hint::black_box, ptr::addr_of_mut};

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! { core::arch::wasm32::unreachable() }

    const BUF: usize = memo::MAX * memo::CHAIN;
    #[repr(align(16))]
    struct Io([u8; BUF]);
    static mut IO: Io = Io([0; BUF]);
    static mut KEY: curve::Key = curve::Key::NONE;
    static mut KEM: kem::Kem = kem::Kem::NONE;
    static mut GRID: Grid<Wasm> = Grid::empty(core::arch::wasm32::u64x2(0, 0));
    // which keys are here: 1, the scalar; 2, the ML-KEM key
    static mut HAS: u32 = 0;

    fn io() -> &'static mut [u8; BUF] { unsafe { &mut (*addr_of_mut!(IO)).0 } }
    fn has(k: u32) -> bool { unsafe { *addr_of_mut!(HAS) & k == k } }
    fn grid_() -> &'static mut Grid<Wasm> { unsafe { &mut *addr_of_mut!(GRID) } }
    fn key() -> &'static curve::Key { unsafe { &*addr_of_mut!(KEY) } }

    #[no_mangle]
    pub extern "C" fn buf() -> *mut u8 { addr_of_mut!(IO) as *mut u8 }

    /// The scan key: 32 bytes, big-endian, in 1..n. 1 when taken, 0 when not a key.
    #[no_mangle]
    pub extern "C" fn set_scalar() -> u32 {
        let b = io();
        let k = curve::Key::new(&field::from_be(&b[..32]));
        b[..32].fill(0);
        let Some(k) = k else { return 0 };
        unsafe { *addr_of_mut!(KEY) = k; *addr_of_mut!(HAS) |= 1; }
        1
    }
    /// The ML-KEM-768 decapsulation key (2,400 bytes, as FIPS 203 writes it).
    #[no_mangle]
    pub extern "C" fn set_kem() -> u32 {
        let b = io();
        let ok = unsafe { (*addr_of_mut!(KEM)).set(&b[..kem::DK]) };
        b[..kem::DK].fill(0);
        if ok { unsafe { *addr_of_mut!(HAS) |= 2; } }
        ok as u32
    }

    /// n compressed points (33 bytes each) in, n compressed shared points out, in place. A point that is not on the curve gives zeros.
    #[no_mangle]
    pub extern "C" fn ecdh(n: u32) -> u32 { (has(1) && curve::shared::<Wasm>(key(), io(), n as usize)) as u32 }
    /// n memos of the Tacit chain (1,152 bytes each) in, n answers of 49 bytes out: memo.rs.
    #[no_mangle]
    pub extern "C" fn chain(n: u32) -> u32 { (has(3) && memo::chain::<Wasm>(key(), unsafe { &*addr_of_mut!(KEM) }, io(), n as usize)) as u32 }
    /// n memos of the pool (169 bytes each) in, n answers as long out, in place: memo.rs.
    #[no_mangle]
    pub extern "C" fn pool(n: u32) -> u32 { (has(1) && memo::pool::<Wasm>(key(), io(), n as usize)) as u32 }

    /// The points `walk` and `deposits` add to each blinding, kept until others are given: n of them (x then y, 32 bytes each) after those already given, or in their place with `first`.
    /// How many there are now; 0 when there are none.
    #[no_mangle]
    pub extern "C" fn grid(first: u32, n: u32) -> u32 { if n as usize > BUF / 64 { return 0; } grid_().put(first != 0, &io()[..n as usize * 64]) as u32 }
    /// What each point of the grid is worth, for `deposits`: n of them, 8 bytes each, big-endian.
    #[no_mangle]
    pub extern "C" fn worth(n: u32) -> u32 { if n as usize > BUF / 8 { return 0; } grid_().worth(&io()[..n as usize * 8]) as u32 }

    /// Which of the notes a blinding could have made are among w leaves. In: the blinding (32 bytes), o of (asset id, owner) and the leaves. Out: (pair, point) of each match, two u32
    /// little-endian, in that order. How many; u32::MAX when this cannot be worked out here.
    #[no_mangle]
    pub extern "C" fn walk(o: u32, w: u32) -> u32 {
        let (o, w, b) = (o as usize, w as usize, io());
        if o == 0 || w == 0 || 32 + o * 64 + w * 32 > BUF / 2 { return u32::MAX; }
        let (given, out) = b.split_at_mut(BUF / 2);
        let (blinding, rest) = given.split_at(32);
        let (pairs, rest) = rest.split_at(o * 64);
        let mut n = 0;
        let ok = grid_().walk(blinding, pairs, &rest[..w * 32], |pair, point| {
            if (n + 1) * 8 > BUF / 2 { return false; }
            out[n * 8..n * 8 + 4].copy_from_slice(&(pair as u32).to_le_bytes());
            out[n * 8 + 4..n * 8 + 8].copy_from_slice(&(point as u32).to_le_bytes());
            n += 1;
            true
        });
        if !ok { return u32::MAX; }
        b.copy_within(BUF / 2..BUF / 2 + n * 8, 0);
        n as u32
    }
    /// The deposits a blinding could have made, one for each point of the grid. In: the blinding, the owner and the asset id, 32 bytes each. Out: the first 8 bytes of each deposit's id.
    /// How many; u32::MAX when this cannot be worked out here.
    #[no_mangle]
    pub extern "C" fn deposits() -> u32 {
        let b = io();
        let mut given = [0; 96];
        given.copy_from_slice(&b[..96]);
        let n = grid_().deposits(&given[..32], &given[32..64], &given[64..], b);
        black_box(&mut given).fill(0);
        n.map_or(u32::MAX, |n| n as u32)
    }

    /// Forgets the keys, whatever the buffer holds and what the last call left on the stack.
    #[no_mangle]
    pub extern "C" fn clear() {
        unsafe { *addr_of_mut!(KEY) = curve::Key::NONE; *addr_of_mut!(KEM) = kem::Kem::NONE; *addr_of_mut!(HAS) = 0; }
        grid_().wipe();
        io().fill(0);
        black_box(&mut [0u8; 1 << 18]);
    }
}
