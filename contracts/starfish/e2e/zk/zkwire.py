#!/usr/bin/env python3
"""Strict reference decoder for the zk compact shrink proof file (bincode 1.3.3, fixed-int).

Mirrors `decode_zk_shrink_strict` (zk fork, crates/prover/src/shrink/zk.rs): the vk, then the ShardProof,
with the proof part re-encoding byte for byte. Every rule that makes a bincode encoding non-canonical
or invalid is refused here: field values >= p, Option tags other than 0/1, an unknown enum variant,
invalid UTF-8, unsorted or duplicate map keys, a short read, trailing bytes.

The Solidity decoder is written against this file; `zkwire.py dump <file>` prints the layout.
"""
import json, struct, sys

P = 0x7F000001  # KoalaBear
R_INV = pow(1 << 32, -1, P)  # Montgomery: stored value = x * 2^32 mod p


class Bad(Exception):
    pass


class R:
    def __init__(s, b, at=0):
        s.b, s.at = b, at

    def take(s, n):
        if n < 0 or s.at + n > len(s.b):
            raise Bad(f"short read at {s.at} (+{n})")
        v = s.b[s.at:s.at + n]
        s.at += n
        return v

    def u8(s): return s.take(1)[0]
    def u32(s): return struct.unpack("<I", s.take(4))[0]
    def u64(s): return struct.unpack("<Q", s.take(8))[0]

    def usize(s):
        v = s.u64()
        if v >= 1 << 64:
            raise Bad("usize")
        return v

    def length(s, unit=1):
        n = s.u64()
        if n * unit > len(s.b) - s.at:
            raise Bad(f"length {n} past the end at {s.at}")
        return n

    def f(s):  # base field element, canonical (Montgomery value < p)
        v = s.u32()
        if v >= P:
            raise Bad(f"field value out of range at {s.at - 4}")
        return v * R_INV % P

    def ef(s): return [s.f() for _ in range(5)]

    def opt(s, inner):
        t = s.u8()
        if t == 0:
            return None
        if t != 1:
            raise Bad(f"option tag {t} at {s.at - 1}")
        return inner()

    def vec(s, inner, unit=1):
        return [inner() for _ in range(s.length(unit))]

    def string(s):
        raw = s.take(s.length())
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            raise Bad("string is not UTF-8")

    def btree(s, key, val):
        out, last = [], None
        for _ in range(s.length()):
            k = key()
            if last is not None and not (last.encode() < k.encode()):
                raise Bad(f"map keys not strictly increasing at {s.at}")  # BTreeMap re-encodes sorted, no duplicates
            last = k
            out.append((k, val()))
        return out


def vk(r):
    return {
        "commit": [x.hex() for x in r.vec(lambda: r.take(32), 32)],  # MerkleCap: Vec<Hash<F, u8, 32>>
        "pc_start": r.f(),
        "chip_information": r.vec(lambda: (r.string(), {"shift": r.f(), "log_size": r.usize()}, (r.usize(), r.usize()))),
        # HashMap: any order decodes; the verifier pins the vk by digest, so order is not a canonical rule here
        "chip_ordering": r.vec(lambda: (r.string(), r.usize())),
    }


def poly(r): return r.vec(r.ef, 20)


def partial(r):
    return {"univariate_polys": r.vec(lambda: poly(r)), "claimed_sum": r.ef(),
            "point": r.vec(r.ef, 20), "eval": r.ef()}


def chip_eval(r):
    return {"log_degree": r.u8(), "main_full": r.opt(lambda: r.vec(r.ef, 20)),
            "prep_full": r.opt(lambda: r.vec(r.ef, 20))}


def air(r): return {"local": r.vec(r.ef, 20), "next": r.vec(r.ef, 20)}


def chip_opened(r):
    return {"preprocessed": air(r), "main": air(r), "permutation": air(r),
            "quotient": r.vec(lambda: r.vec(r.ef, 20)), "local_cumulative_sum": r.ef(), "log_degree": r.usize()}


def digest8(r): return [r.f() for _ in range(8)]


def jagged(r, spans):
    def mark(name, fn):
        a = r.at
        v = fn()
        spans.append((name, a, r.at))
        return v
    o = {}
    o["public_values"] = mark("public_values", lambda: r.vec(r.f, 4))
    o["main_commitment"] = mark("main_commitment", lambda: digest8(r))
    a = r.at
    o["logup_gkr"] = {
        "circuit_output": {"numerator": r.vec(r.ef, 20), "denominator": r.vec(r.ef, 20)},
        "round_proofs": r.vec(lambda: {"n0": r.ef(), "n1": r.ef(), "d0": r.ef(), "d1": r.ef(), "sumcheck": partial(r)}),
        "evaluations": {"point": r.vec(r.ef, 20), "chip_openings": r.btree(r.string, lambda: chip_eval(r))},
        "witness": r.f(),
    }
    spans.append(("logup_gkr", a, r.at))
    o["zerocheck"] = mark("zerocheck", lambda: partial(r))
    o["opened_values"] = mark("opened_values", lambda: r.vec(lambda: chip_opened(r)))
    o["chip_heights"] = mark("chip_heights", lambda: r.btree(r.string, r.usize))

    def evproof():
        v = r.u32()
        if v == 0:
            return ("Empty", None)
        if v == 1:
            n = r.length()
            start = r.at
            r.take(n)
            return ("Bytes", (start, n))
        if v == 2:
            raise Bad("Bundle variant: not a compact zk proof")
        raise Bad(f"evaluation proof variant {v}")
    o["evaluation_proof"] = mark("evaluation_proof", evproof)
    o["fold_orientation"] = mark("fold_orientation", lambda: (lambda v: v if v == 0 else (_ for _ in ()).throw(Bad("fold orientation")))(r.u32()))
    o["row_counts"] = mark("row_counts", lambda: r.vec(lambda: r.vec(r.usize, 8)))
    o["padding_column_counts"] = mark("padding_column_counts", lambda: r.vec(r.usize, 8))
    o["main_original_commitment"] = mark("main_original_commitment", lambda: digest8(r))
    o["preprocessed_original_commitment"] = mark("preprocessed_original_commitment", lambda: digest8(r))
    o["preprocessed_row_counts"] = mark("preprocessed_row_counts", lambda: r.vec(r.f, 4))
    o["padding_row_heights"] = mark("padding_row_heights", lambda: r.vec(lambda: r.vec(r.f, 4)))
    o["preceding_rounds"] = mark("preceding_rounds", lambda: r.vec(lambda: (digest8(r), digest8(r))))
    o["global_pow_witness"] = mark("global_pow_witness", lambda: r.opt(r.f))
    return o


def decode(b):
    r = R(b)
    spans = []
    k = vk(r)
    spans.append(("vk", 0, r.at))
    proof_start = r.at
    pv = r.vec(r.f, 4)
    spans.append(("shard.public_values", proof_start, r.at))
    j = jagged(r, spans)
    a = r.at
    lane = r.u8()
    spans.append(("global_chain_lane", a, r.at))
    if r.at != len(b):
        raise Bad(f"{len(b) - r.at} trailing bytes")
    return {"vk": k, "public_values": pv, "jagged": j, "global_chain_lane": lane}, spans, proof_start


if __name__ == "__main__":
    cmd, path = sys.argv[1], sys.argv[2]
    data = open(path, "rb").read()
    try:
        d, spans, ps = decode(data)
    except Bad as e:
        print("REFUSED:", e)
        sys.exit(1)
    if cmd == "dump":
        for name, a, z in spans:
            print(f"{name:34s} {a:8d} {z:8d} {z - a:8d}")
        j = d["jagged"]
        print("chips:", [c[0] for c in j["chip_heights"]])
        print("heights:", [c[1] for c in j["chip_heights"]])
        print("gkr rounds:", len(j["logup_gkr"]["round_proofs"]), "zerocheck rounds:", len(j["zerocheck"]["univariate_polys"]))
        print("lane:", d["global_chain_lane"], "pow:", j["global_pow_witness"], "preceding:", len(j["preceding_rounds"]))
    elif cmd == "json":
        json.dump(d, sys.stdout)
    print("OK", len(data))


# ---- inner bundle: MessagePack (rmp_serde 1.x, structs as arrays). Strict = only the encoding rmp_serde itself
# writes: the smallest form for every unsigned integer and every array length, no other types.

def mp(b, at=0):
    def go(i):
        if i >= len(b):
            raise Bad("msgpack short read")
        t = b[i]
        if t <= 0x7F:
            return t, i + 1
        if 0x90 <= t <= 0x9F:
            return arr(t & 0x0F, i + 1)
        if t == 0xDC:
            n = int.from_bytes(b[i + 1:i + 3], "big")
            if n < 16:
                raise Bad("non-minimal array16")
            return arr(n, i + 3)
        if t == 0xDD:
            n = int.from_bytes(b[i + 1:i + 5], "big")
            if n < 1 << 16:
                raise Bad("non-minimal array32")
            return arr(n, i + 5)
        if 0x80 <= t <= 0x8F:  # enum: {variant: value}
            n = t & 0x0F
            out = []
            i += 1
            for _ in range(n):
                k, i = go(i)
                v, i = go(i)
                out.append(("map", k, v))
            return ("map", out), i
        if 0xA0 <= t <= 0xBF:
            n = t & 0x1F
            return ("str", bytes(b[i + 1:i + 1 + n]).decode()), i + 1 + n
        if t == 0xC0:
            return None, i + 1
        if t in (0xC4, 0xC5):
            w = 1 if t == 0xC4 else 2
            n = int.from_bytes(b[i + 1:i + 1 + w], "big")
            if t == 0xC5 and n < 256:
                raise Bad("non-minimal bin16")
            return ("bin", bytes(b[i + 1 + w:i + 1 + w + n])), i + 1 + w + n
        if t in (0xCC, 0xCD, 0xCE, 0xCF):
            w = {0xCC: 1, 0xCD: 2, 0xCE: 4, 0xCF: 8}[t]
            if i + 1 + w > len(b):
                raise Bad("msgpack short read")
            v = int.from_bytes(b[i + 1:i + 1 + w], "big")
            floor = {1: 0x80, 2: 1 << 8, 4: 1 << 16, 8: 1 << 32}[w]
            if v < floor:
                raise Bad(f"non-minimal uint at {i}")
            return v, i + 1 + w
        raise Bad(f"msgpack type 0x{t:02x} at {i} is not written by the bundle encoder")

    def arr(n, i):
        out = []
        for _ in range(n):
            v, i = go(i)
            out.append(v)
        return out, i
    v, end = go(at)
    if end != len(b):
        raise Bad(f"{len(b) - end} bytes after the bundle")
    return v


def shape(v, depth=0, maxd=7):
    if isinstance(v, int):
        return "u"
    if v is None:
        return "nil"
    if isinstance(v, tuple):
        if v[0] == "map":
            return "{" + ", ".join(f"{shape(k)}:{shape(x, depth + 1, maxd)}" for _, k, x in v[1]) + "}"
        if v[0] == "str":
            return repr(v[1])
        return f"bin[{len(v[1])}]"
    if depth >= maxd:
        return f"[{len(v)}]"
    if v and all(isinstance(x, int) for x in v):
        return f"u[{len(v)}]"
    if len(v) > 3 and all(shape(x, depth + 1, maxd) == shape(v[0], depth + 1, maxd) for x in v):
        return f"{len(v)}x" + shape(v[0], depth + 1, maxd)
    return "(" + ", ".join(shape(x, depth + 1, maxd) for x in v) + ")"


def bundle(data, d):
    kind, (start, n) = d["jagged"]["evaluation_proof"]
    return mp(data[start:start + n])
