#!/usr/bin/env python3
"""Compact packet for the zk shrink proof: the chain's input, a one-to-one encoding of the strictly decoded proof.

A proof file (`zk_shrink.bin`) decodes strictly (`zkwire.decode_all`). Every field element and every 32-byte hash of the proof part
(after the vk) is a *unit*; every other byte (the vk, lengths, tags, chip names, heights, MessagePack headers, ...) is *shape*.
For one program the shape is fixed: the `template` is the file with each unit cut out, and its Keccak (`shape_hash`) is baked into
the verifier. The packet is the units alone, in file order:

    packet = F_0 .. F_{nf-1} as uint32 big-endian canonical values (< p, standard form, not Montgomery)
             H_0 .. H_{nh-1} as 32 raw bytes                         -- no, see below: units stay interleaved in file order

Units stay in file order (a field is 4 bytes, a hash 32; which is which is shape), so a stage reads its section as one contiguous
byte range. `rebuild(template, units)` renders each unit back the way its context writes it (bincode: 4 bytes LE Montgomery;
MessagePack: an array of 4 minimal uints of the Montgomery bytes, or an array16 of 32 minimal uints) and must give the proof
file byte for byte. Since that rendering is canonical and the strict decoder accepts only canonical renderings, packet <-> proof
is a bijection for a fixed shape: every packet of the right length with all fields < p maps to exactly one accepted proof file
of this shape, and back.

    zkpacket.py encode <zk_shrink.bin> <out_dir>   writes packet.bin, shape.json (units, sections, template hash) and template.bin
    zkpacket.py check <zk_shrink.bin>              round trip + stats
"""
import hashlib, json, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zkwire  # noqa: E402
from zkwire import Bad, P  # noqa: E402

R_MONT = (1 << 32) % P

from keccak import keccak256 as keccak  # noqa: E402


class PL(list):
    """A MessagePack array with its byte span."""
    s = e = 0


def mp_pos(b):
    """zkwire.mp (same strict rules), returning arrays as PL with spans."""
    inner = zkwire.mp  # rules are checked by the real decoder first; this only adds spans
    inner(b)

    def go(i):
        t = b[i]
        if t <= 0x7F:
            return t, i + 1
        if 0x90 <= t <= 0x9F:
            return arr(t & 0x0F, i, i + 1)
        if t == 0xDC:
            return arr(int.from_bytes(b[i + 1:i + 3], "big"), i, i + 3)
        if t == 0xDD:
            return arr(int.from_bytes(b[i + 1:i + 5], "big"), i, i + 5)
        if 0x80 <= t <= 0x8F:
            out, j = [], i + 1
            for _ in range(t & 0x0F):
                k, j = go(j); v, j = go(j); out.append(("map", k, v))
            return ("map", out), j
        if 0xA0 <= t <= 0xBF:
            n = t & 0x1F
            return ("str", bytes(b[i + 1:i + 1 + n]).decode()), i + 1 + n
        if t == 0xC0:
            return None, i + 1
        if t in (0xC4, 0xC5):
            w = 1 if t == 0xC4 else 2
            n = int.from_bytes(b[i + 1:i + 1 + w], "big")
            return ("bin", bytes(b[i + 1 + w:i + 1 + w + n])), i + 1 + w + n
        w = {0xCC: 1, 0xCD: 2, 0xCE: 4, 0xCF: 8}[t]
        return int.from_bytes(b[i + 1:i + 1 + w], "big"), i + 1 + w

    def arr(n, start, i):
        out = PL()
        for _ in range(n):
            v, i = go(i); out.append(v)
        out.s, out.e = start, i
        return out, i
    return go(0)[0]


def mp_uint(v):
    if v < 0x80: return bytes([v])
    if v < 1 << 8: return bytes([0xCC, v])
    if v < 1 << 16: return b"\xcd" + v.to_bytes(2, "big")
    if v < 1 << 32: return b"\xce" + v.to_bytes(4, "big")
    return b"\xcf" + v.to_bytes(8, "big")


def render(kind, value):
    """How the proof file writes a unit (value: standard field value, or 32 hash bytes)."""
    if kind == "bF":
        return (value * R_MONT % P).to_bytes(4, "little")
    if kind == "mF":
        return b"\x94" + b"".join(mp_uint(x) for x in (value * R_MONT % P).to_bytes(4, "little"))
    if kind == "mH":
        return b"\xdc\x00\x20" + b"".join(mp_uint(x) for x in value)
    raise ValueError(kind)


def units_of(data):
    """Strict decode, then every unit as (start, end, kind, value) in file order, and the section spans."""
    d, spans, proof_start = zkwire.decode_all(data)
    out = []
    # bincode fields of the proof part: re-read with a recording reader
    orig_f = zkwire.R.f

    def rec_f(s):
        at = s.at
        v = orig_f(s)
        if at >= proof_start:
            out.append((at, at + 4, "bF", v))
        return v
    _, loc = d["jagged"]["evaluation_proof"]
    base = loc[0]
    tree = mp_pos(data[base:base + loc[1]])
    orig_F, orig_hash = zkwire._F, zkwire._hash

    def rec_F(v):
        x = orig_F(v)
        out.append((base + v.s, base + v.e, "mF", x)); return x

    def rec_hash(v):
        x = orig_hash(v)
        out.append((base + v.s, base + v.e, "mH", x)); return x
    zkwire.R.f, zkwire._F, zkwire._hash = rec_f, rec_F, rec_hash
    try:
        zkwire.decode(data)
        zkwire.bundle_typed(tree)
    finally:
        zkwire.R.f, zkwire._F, zkwire._hash = orig_f, orig_F, orig_hash
    out.sort()
    for a, b in zip(out, out[1:]):
        assert a[1] <= b[0], "overlapping units"
    return d, out, spans


def encode(data):
    d, units, spans = units_of(data)
    template, packet, layout, at = bytearray(), bytearray(), [], 0
    for s, e, kind, v in units:
        assert render(kind, v) == data[s:e], f"non-canonical unit at {s}"
        template += data[at:s]
        layout.append(kind)
        packet += v.to_bytes(4, "big") if kind != "mH" else v
        at = e
    template += data[at:]
    return bytes(packet), bytes(template), layout, units, spans


def rebuild(template, layout, packet, gaps):
    """Inverse of encode: gaps[i] = template bytes before unit i (and gaps[-1] after the last)."""
    out, at = bytearray(), 0
    for i, kind in enumerate(layout):
        out += gaps[i]
        if kind == "mH":
            v = packet[at:at + 32]; at += 32
        else:
            v = int.from_bytes(packet[at:at + 4], "big"); at += 4
            if v >= P:
                raise Bad(f"packet field {i} not below p")
        out += render(kind, v)
    if at != len(packet):
        raise Bad("packet length")
    return bytes(out + gaps[-1])


def gaps_of(data, units):
    g, at = [], 0
    for s, e, _, _ in units:
        g.append(data[at:s]); at = e
    g.append(data[at:])
    return g


def sections(units, spans, data_len):
    """Packet byte ranges per proof section (file order), for the stage map and the transaction split."""
    named = [(n, a, z) for n, a, z in spans if n != "vk"]
    out, p = [], 0
    marks = []
    for s, e, kind, _ in units:
        marks.append((s, p)); p += 32 if kind == "mH" else 4
    total = p
    import bisect
    starts = [m[0] for m in marks]
    for n, a, z in named:
        i, j = bisect.bisect_left(starts, a), bisect.bisect_left(starts, z)
        pa = marks[i][1] if i < len(marks) else total
        pz = marks[j][1] if j < len(marks) else total
        out.append({"name": n, "file": [a, z], "packet": [pa, pz]})
    return out, total


def bundle_sections(data, d, units):
    """Packet ranges of the opening bundle's top-level parts (reduction, whir rounds, ...)."""
    _, loc = d["jagged"]["evaluation_proof"]
    base = loc[0]
    tree = mp_pos(data[base:base + loc[1]])
    parts = []
    red, st, y, com, pk, je, prec = tree
    w = st[0]
    parts.append(("bundle.reduction", red))
    for r in range(len(w[0])):
        parts.append((f"bundle.whir.sumcheck[{r}]", w[0][r]))
    parts.append(("bundle.whir.ood", w[1]))
    parts.append(("bundle.whir.commitments", w[2]))
    for r in range(len(w[3])):
        parts.append((f"bundle.whir.queries[{r}]", w[3][r]))
    parts.append(("bundle.whir.final_poly", w[4]))
    parts.append(("bundle.whir.final_sumcheck", w[5]))
    parts.append(("bundle.whir.pow", PL()))
    parts.append(("bundle.batch_evaluations", st[1]))
    parts.append(("bundle.y_per_chip", y))
    parts.append(("bundle.commit", com))
    parts.append(("bundle.jagged_eval", je))
    parts.append(("bundle.preceding_commits", prec))
    import bisect
    starts = [u[0] for u in units]
    offs, p = [], 0
    for u in units:
        offs.append(p); p += 32 if u[2] == "mH" else 4
    res = []
    for n, node in parts:
        if not isinstance(node, PL) or node.e == 0:
            continue
        a, z = base + node.s, base + node.e
        i, j = bisect.bisect_left(starts, a), bisect.bisect_left(starts, z)
        pa = offs[i] if i < len(offs) else p
        pz = offs[j] if j < len(offs) else p
        nf = sum(1 for u in units[i:j] if u[2] != "mH")
        res.append({"name": n, "packet": [pa, pz], "fields": nf, "hashes": j - i - nf})
    return res


def main():
    cmd, path = sys.argv[1], Path(sys.argv[2])
    data = path.read_bytes()
    packet, template, layout, units, spans = encode(data)
    assert rebuild(template, layout, packet, gaps_of(data, units)) == data
    nf = sum(1 for k in layout if k != "mH"); nh = len(layout) - nf
    secs, total = sections(units, spans, len(data))
    d = zkwire.decode_all(data)[0]
    shape = {
        "proof_bytes": len(data), "packet_bytes": len(packet), "fields": nf, "hashes": nh,
        "distinct_hashes": len({u[3] for u in units if u[2] == "mH"}),
        "template_bytes": len(template), "shape_hash": "0x" + keccak(template + bytes("".join(
            {"bF": "b", "mF": "m", "mH": "h"}[k] for k in layout), "ascii")).hex(),
        "packet_keccak": "0x" + keccak(packet).hex(),
        "sections": secs, "bundle": bundle_sections(data, d, units),
    }
    if cmd == "check":
        print(json.dumps({k: v for k, v in shape.items() if k not in ("sections", "bundle")}, indent=1))
        for s in secs + shape["bundle"]:
            print(f"  {s['name']:36s} {s['packet'][0]:7d} {s['packet'][1]:7d} {s['packet'][1] - s['packet'][0]:7d}")
    elif cmd == "encode":
        out = Path(sys.argv[3]); out.mkdir(parents=True, exist_ok=True)
        (out / "packet.bin").write_bytes(packet)
        (out / "template.bin").write_bytes(template)
        shape["layout"] = "".join({"bF": "b", "mF": "m", "mH": "h"}[k] for k in layout)
        (out / "shape.json").write_text(json.dumps(shape, indent=1))
        print("packet", len(packet), "fields", nf, "hashes", nh)


if __name__ == "__main__":
    main()
