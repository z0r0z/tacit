//! Typed witness streams for the pool S guests, and the single reader/writer pair the guest, the host and the tests share.
//!
//! An SP1 guest reads its witness with `io::read::<T>()`, one item at a time, in a fixed order; a host that writes one
//! item too many, too few or of the wrong type silently shifts everything after it. So the assemblers here emit a
//! `Vec<Item>` (the type of every item is part of the stream), and the guest logic is written ONCE, generically over a
//! [`GuestIo`], then run by (a) the real guest with an SP1-backed reader and (b) native tests with a [`StreamReader`]
//! that panics at the exact item whose type or position is wrong. A stream that replays natively to the committed bytes
//! the assembler predicted is, by construction, a stream the guest reads the same way.
//!
//! The only SP1-specific code left in a guest is its `GuestIo` impl and `io::commit_slice`; the host converts `Item`s to
//! `SP1Stdin::write` calls one for one (`Item::Bytes(b)` -> `write(&b)` of a `Vec<u8>`, `U64`/`U32`/`U8` -> `write` of that integer).

/// One witness item, tagged with the type the guest reads it as.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Item {
    /// `io::read::<Vec<u8>>()`: every fixed-width field (r32, the 20-byte gate address, headers, txs) is a `Vec<u8>`.
    Bytes(Vec<u8>),
    U64(u64),
    U32(u32),
    U8(u8),
}

/// What a guest needs from its environment. Implemented by the SP1 reader (guest) and by [`StreamReader`] (native).
pub trait GuestIo {
    fn bytes(&mut self) -> Vec<u8>;
    fn u64(&mut self) -> u64;
    fn u32(&mut self) -> u32;
    fn u8(&mut self) -> u8;

    /// The recursion hook: the relay guest calls this with the eth-reflection public values it just read. The SP1 impl
    /// asserts the pinned vkey is set and calls `verify_sp1_proof(vkey, sha256(eth_pv))`; the native impl records the bytes
    /// so a test can assert the guest asked for exactly the proof it should. Deliberately NOT defaulted: an impl that forgot
    /// it would silently skip the recursion check.
    fn verify_eth_proof(&mut self, eth_pv: &[u8]);

    /// A fixed-width byte field. Panics (in the guest: aborts the proof) on a wrong width.
    fn fixed<const N: usize>(&mut self) -> [u8; N] {
        let v = self.bytes();
        v.try_into().unwrap_or_else(|v: Vec<u8>| panic!("witness field is {} bytes, expected {N}", v.len()))
    }
    fn r32(&mut self) -> [u8; 32] {
        self.fixed::<32>()
    }
    /// A 32-sibling Merkle path (the pool-tree / IMT / burn-set depth).
    fn path(&mut self) -> Vec<[u8; 32]> {
        (0..32).map(|_| self.r32()).collect()
    }
}

/// Reads `n` items with `read`, where `n` is a COUNT THE PROVER WROTE into the stream. The vector grows as items arrive and
/// its first allocation is capped, so a count of billions with no data behind it dies at the first missing item (a stream
/// underrun) instead of asking the allocator for `n` slots up front.
pub fn read_each<T>(n: u32, mut read: impl FnMut() -> T) -> Vec<T> {
    let mut out = Vec::with_capacity(first_reservation(n));
    for _ in 0..n {
        out.push(read());
    }
    out
}

/// How many slots `read_each` reserves before it has read anything for a declared count `n`.
pub fn first_reservation(n: u32) -> usize {
    (n as usize).min(READ_EACH_PREALLOC)
}

/// The most slots `read_each` reserves before any item has been read.
pub const READ_EACH_PREALLOC: usize = 4096;

/// Builds a stream. Every method appends exactly one item (a path appends 32).
#[derive(Default, Clone, Debug)]
pub struct StreamWriter {
    pub items: Vec<Item>,
}

impl StreamWriter {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn bytes(&mut self, b: &[u8]) -> &mut Self {
        self.items.push(Item::Bytes(b.to_vec()));
        self
    }
    pub fn u64(&mut self, v: u64) -> &mut Self {
        self.items.push(Item::U64(v));
        self
    }
    pub fn u32(&mut self, v: u32) -> &mut Self {
        self.items.push(Item::U32(v));
        self
    }
    pub fn u8(&mut self, v: u8) -> &mut Self {
        self.items.push(Item::U8(v));
        self
    }
    pub fn r32(&mut self, v: &[u8; 32]) -> &mut Self {
        self.bytes(v)
    }
    pub fn path(&mut self, p: &[[u8; 32]]) -> &mut Self {
        assert_eq!(p.len(), 32, "a path is exactly 32 siblings");
        for s in p {
            self.r32(s);
        }
        self
    }
}

/// Replays a stream into a guest. Every read is checked against the item's recorded type, and the position of a mismatch
/// is in the panic message. `finish` asserts the guest consumed the whole stream (a leftover item is a desync too).
pub struct StreamReader {
    items: Vec<Item>,
    pos: usize,
    /// Every `eth_pv` the guest asked to have verified by recursion, in order.
    pub verified_eth_pvs: Vec<Vec<u8>>,
}

impl StreamReader {
    pub fn new(items: Vec<Item>) -> Self {
        Self { items, pos: 0, verified_eth_pvs: Vec::new() }
    }
    fn next(&mut self, want: &str) -> Item {
        let it = self.items.get(self.pos).unwrap_or_else(|| panic!("stream underrun at item {}: guest wanted {want}", self.pos)).clone();
        self.pos += 1;
        it
    }
    pub fn position(&self) -> usize {
        self.pos
    }
    pub fn finish(self) {
        assert_eq!(self.pos, self.items.len(), "stream has {} unread items (guest stopped at {})", self.items.len() - self.pos, self.pos);
    }
}

impl GuestIo for StreamReader {
    fn verify_eth_proof(&mut self, eth_pv: &[u8]) {
        self.verified_eth_pvs.push(eth_pv.to_vec());
    }
    fn bytes(&mut self) -> Vec<u8> {
        let p = self.pos;
        match self.next("bytes") {
            Item::Bytes(b) => b,
            other => panic!("stream item {p} is {other:?}, guest wanted bytes"),
        }
    }
    fn u64(&mut self) -> u64 {
        let p = self.pos;
        match self.next("u64") {
            Item::U64(v) => v,
            other => panic!("stream item {p} is {other:?}, guest wanted u64"),
        }
    }
    fn u32(&mut self) -> u32 {
        let p = self.pos;
        match self.next("u32") {
            Item::U32(v) => v,
            other => panic!("stream item {p} is {other:?}, guest wanted u32"),
        }
    }
    fn u8(&mut self) -> u8 {
        let p = self.pos;
        match self.next("u8") {
            Item::U8(v) => v,
            other => panic!("stream item {p} is {other:?}, guest wanted u8"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stream_replays_in_order_with_types() {
        let mut w = StreamWriter::new();
        w.u64(7).r32(&[1; 32]).u32(2).u8(3).bytes(&[9, 9]);
        let mut r = StreamReader::new(w.items);
        assert_eq!(r.u64(), 7);
        assert_eq!(r.r32(), [1; 32]);
        assert_eq!(r.u32(), 2);
        assert_eq!(r.u8(), 3);
        assert_eq!(r.bytes(), vec![9, 9]);
        r.finish();
    }

    #[test]
    #[should_panic(expected = "guest wanted u64")]
    fn a_type_mismatch_names_the_item() {
        let mut w = StreamWriter::new();
        w.u32(1);
        StreamReader::new(w.items).u64();
    }

    #[test]
    #[should_panic(expected = "expected 32")]
    fn a_wrong_width_fixed_field_is_refused() {
        let mut w = StreamWriter::new();
        w.bytes(&[0; 31]);
        StreamReader::new(w.items).r32();
    }

    #[test]
    #[should_panic(expected = "underrun")]
    fn a_huge_declared_count_with_no_data_underruns_instead_of_allocating() {
        // a count of 4 billion records, one record's worth of data: the reader must fail at the missing record, not
        // reserve four billion slots first
        let mut w = StreamWriter::new();
        w.u32(u32::MAX).u8(1);
        let mut r = StreamReader::new(w.items);
        let n = r.u32();
        let _ = read_each(n, || r.u8());
    }

    #[test]
    fn a_declared_count_never_sets_the_first_reservation() {
        assert_eq!(first_reservation(0), 0);
        assert_eq!(first_reservation(10), 10);
        assert_eq!(first_reservation(u32::MAX), READ_EACH_PREALLOC);
    }

    #[test]
    fn read_each_reads_in_order_and_caps_only_the_first_reservation() {
        let mut w = StreamWriter::new();
        let total = READ_EACH_PREALLOC as u32 + 10;
        for i in 0..total {
            w.u32(i);
        }
        let mut r = StreamReader::new(w.items);
        let v = read_each(total, || r.u32());
        assert_eq!(v.len() as u32, total);
        assert_eq!(v[total as usize - 1], total - 1);
        r.finish();
    }

    #[test]
    #[should_panic(expected = "underrun")]
    fn running_off_the_end_is_refused() {
        StreamReader::new(vec![]).u8();
    }

    #[test]
    #[should_panic(expected = "unread")]
    fn a_leftover_item_is_refused() {
        let mut w = StreamWriter::new();
        w.u8(1).u8(2);
        let mut r = StreamReader::new(w.items);
        r.u8();
        r.finish();
    }

    #[test]
    #[should_panic(expected = "exactly 32")]
    fn a_short_path_cannot_be_written() {
        StreamWriter::new().path(&[[0; 32]; 31]);
    }
}
