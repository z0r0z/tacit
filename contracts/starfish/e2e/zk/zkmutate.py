#!/usr/bin/env python3
"""Mutations of the genuine zk shrink proof: one per canonical rule, plus seeded bit flips across every span.

  zkmutate.py <genuine zk_shrink.bin> <out dir> [flips per span]

Writes <out dir>/<name>.bin per case and <out dir>/cases.tsv (name, rule, whether the reference decoder
`zkwire.py` refuses it). The native oracle (`zk_oracle`) and the EVM verifier must both refuse every case.
"""
import os, random, struct, sys

sys.path.insert(0, os.path.dirname(__file__))
import zkwire as z


def main():
    src, out = sys.argv[1], sys.argv[2]
    flips = int(sys.argv[3]) if len(sys.argv) > 3 else 6
    g = open(src, "rb").read()
    d, spans, proof_start = z.decode(g)
    sp = {n: (a, b) for n, a, b in spans}
    kind, (ev_start, ev_len) = d["jagged"]["evaluation_proof"]
    os.makedirs(out, exist_ok=True)
    cases = []

    def add(name, rule, data):
        open(os.path.join(out, name + ".bin"), "wb").write(bytes(data))
        try:
            z.decode_all(bytes(data))
            ok = True
        except z.Bad:
            ok = False
        cases.append((name, rule, "decodes" if ok else "refused-by-decoder"))

    def put(data, at, raw):
        data[at:at + len(raw)] = raw

    def with_bundle(new_bundle):  # replace the msgpack bundle, fixing the outer Vec<u8> length
        a, b = sp["evaluation_proof"]
        head = struct.pack("<I", 1) + struct.pack("<Q", len(new_bundle))
        return bytearray(g[:a] + head + new_bundle + g[b:])

    B = bytearray(g)
    # --- outer bincode canonical rules
    add("trailing_byte", "no trailing bytes", B + b"\x00")
    add("truncated", "no short read", B[:-1])
    for span in ("shard.public_values", "main_commitment", "logup_gkr", "zerocheck", "opened_values"):
        a, b = sp[span]
        at = a + 8 if span.endswith("public_values") else a + (0 if span == "main_commitment" else 8)
        m = bytearray(g)
        put(m, at, struct.pack("<I", z.P))
        add(f"field_eq_p_{span}", "field element < p", m)
        m = bytearray(g)
        put(m, at, struct.pack("<I", 0xFFFFFFFF))
        add(f"field_max_{span}", "field element < p", m)
    a, _ = sp["global_pow_witness"]
    m = bytearray(g); put(m, a, b"\x02"); add("option_tag_2", "option tag 0/1", m)
    m = bytearray(g[:a] + b"\x01" + struct.pack("<I", 0) + g[a + 1:]); add("global_pow_some", "no global PoW", m)
    a, b = sp["preceding_rounds"]
    m = bytearray(g[:a] + struct.pack("<Q", 1) + b"\x00" * 64 + g[b:]); add("preceding_round", "no preceding round", m)
    a, _ = sp["fold_orientation"]
    m = bytearray(g); put(m, a, struct.pack("<I", 1)); add("fold_orientation_1", "enum variant", m)
    a, _ = sp["evaluation_proof"]
    m = bytearray(g); put(m, a, struct.pack("<I", 3)); add("evproof_variant_3", "enum variant", m)
    m = bytearray(g[:a] + struct.pack("<I", 0) + g[sp["evaluation_proof"][1]:]); add("evproof_empty", "opening as bytes", m)
    a, _ = sp["global_chain_lane"]
    m = bytearray(g); put(m, a, b"\x01"); add("lane_1", "lane zero", m)
    # chip_heights: swap the first two entries (unsorted keys) and duplicate one
    a, b = sp["chip_heights"]
    r = z.R(g, a); n = r.u64(); ents = []
    for _ in range(n):
        s0 = r.at; r.string(); r.usize(); ents.append(g[s0:r.at])
    sw = ents[1:2] + ents[0:1] + ents[2:]
    add("heights_unsorted", "map keys sorted", bytearray(g[:a] + struct.pack("<Q", n) + b"".join(sw) + g[b:]))
    dup = ents[:1] + ents[:1] + ents[2:]
    add("heights_duplicate", "map keys unique", bytearray(g[:a] + struct.pack("<Q", n) + b"".join(dup) + g[b:]))
    # each chip height +1 / -1 (geometry and random-row rules)
    r = z.R(g, a); r.u64()
    for i in range(n):
        r.string(); at = r.at; h = r.usize()
        for dlt in (1, -1):
            m = bytearray(g); put(m, at, struct.pack("<Q", h + dlt)); add(f"height_{i}_{'+' if dlt > 0 else '-'}1", "heights", m)
    # public values: each statement slot changed (value 1 in Montgomery form is 2^32 mod p)
    a, _ = sp["shard.public_values"]
    for i in (0, 1, 8, 40, 100, 200, 249):
        m = bytearray(g); v = struct.unpack_from("<I", g, a + 8 + 4 * i)[0]; put(m, a + 8 + 4 * i, struct.pack("<I", (v + 1) % z.P))
        add(f"pv_{i}", "public values = statement", m)
    # --- inner msgpack bundle rules
    bun = g[ev_start:ev_start + ev_len]
    add("bundle_trailing", "bundle: no trailing bytes", with_bundle(bun + b"\x00"))
    add("bundle_truncated", "bundle: no short read", with_bundle(bun[:-1]))
    i = next(k for k in range(len(bun)) if bun[k] < 0x80 and bun[k - 1] == 0x94)  # first byte of a field limb
    add("bundle_nonminimal_uint", "bundle: minimal uint", with_bundle(bun[:i] + bytes([0xCC, bun[i]]) + bun[i + 1:]))
    # --- seeded single-bit flips across each span (and across the bundle in 16 slices)
    rng = random.Random(20261208)
    regions = [(n, a, b) for n, a, b in spans if b > a and n != "evaluation_proof"]
    step = ev_len // 16
    regions += [(f"bundle_{k:02d}", ev_start + k * step, ev_start + (k + 1) * step) for k in range(16)]
    for name, a, b in regions:
        for k in range(flips):
            at = rng.randrange(a, b); bit = rng.randrange(8)
            m = bytearray(g); m[at] ^= 1 << bit
            add(f"flip_{name}_{k}_{at}_{bit}", "bit flip", m)
    with open(os.path.join(out, "cases.tsv"), "w") as f:
        for c in cases:
            f.write("\t".join(c) + "\n")
    print(len(cases), "cases;", sum(c[2] == "refused-by-decoder" for c in cases), "refused by the reference decoder alone")


if __name__ == "__main__":
    main()
