#!/usr/bin/env python3
"""Streaming plan, Solidity entry and settlement calls for the zk shrink verifier.

The packet (`zkpacket.py`) is cut into stage *segments*: each is a list of packet byte ranges one verification stage consumes in one
go, in verification order. Segments are packed greedily into transactions (`begin`, then `step(k)`), each under the calldata cap and
under the gas cap by the stages' gas estimates (`--gas <json>`: {"<stage>/<segment>": gas}, stubs' defaults otherwise). A step's
chunk is its segments' ranges concatenated; every packet byte lies in exactly one segment (checked here), so the chunks together are a
permutation of the packet fixed by the plan.

    zkstream.py plan  <shape.json> [--gas g.json]                  print the plan with bytes and estimates
    zkstream.py sol   <shape.json> <out.sol> [stubs.sol] [--gas g]   write the generated entry (ZkShrinkStream) [+ test stubs]
    zkstream.py calls <zk_shrink.bin> <committed 0x> <out_dir>     packet.bin + leader calls (begin data, then {step, chunk})
"""
import hashlib, json, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

CALLDATA_CAP = 131_072 - 256          # the leader's mempool margin (ziren-calls.py)
STATE_BOUND = 8_192                   # what the leader allows a carried state
GAS_CAP = 16_777_216
GAS_MARGIN = 1_000_000                # dispatch, record and calldata copies around the stages

# Stage slots, in verification order (the native stage hooks: prologue, gkr, zerocheck, opening + reduction, jagged_eval, whir).
# Each other agent's library implements IZkStage for its slot.
STAGES = ["prologue", "gkr", "zerocheck", "reduction", "jagged_eval", "whir"]

# Which proof sections each stage segment consumes. Which stage reads which bytes is the stages' call: move a name here and
# regenerate. Packet bytes between named sections (pow witnesses, the batch grinding witness) go to the owner of the section before.
OWNERS = [
    ("prologue", 0, ["shard.public_values", "public_values", "main_commitment"]),
    ("gkr", 0, ["logup_gkr"]),
    ("zerocheck", 0, ["zerocheck", "opened_values"]),
    ("reduction", 0, ["bundle.reduction", "bundle.y_per_chip", "bundle.commit", "bundle.preceding_commits",
                      "main_original_commitment", "preprocessed_original_commitment"]),
    ("jagged_eval", 0, ["bundle.jagged_eval"]),
    ("whir", 0, ["bundle.whir.sumcheck[0]", "bundle.whir.sumcheck[1]", "bundle.whir.sumcheck[2]", "bundle.whir.ood",
                 "bundle.whir.commitments", "bundle.batch_evaluations", "bundle.whir.queries[0]"]),
    ("whir", 1, ["bundle.whir.queries[1]"]),
    ("whir", 2, ["bundle.whir.queries[2]"]),
    ("whir", 3, ["bundle.whir.queries[3]", "bundle.whir.final_poly", "bundle.whir.final_sumcheck"]),
]


def segments(shape):
    """Stage segments in verification order: (stage, segment index, [packet ranges])."""
    sec = {s["name"]: s["packet"] for s in shape["sections"] + shape["bundle"]}
    total = shape["packet_bytes"]
    owner = {}
    for i, (_, _, names) in enumerate(OWNERS):
        for n in names:
            assert n in sec, f"no section {n}"
            if sec[n][1] > sec[n][0]:
                owner[tuple(sec[n])] = i
    # leaf sections only (evaluation_proof contains the bundle parts): nonempty, not containing another
    named = sorted(owner)
    ranges = [[] for _ in OWNERS]
    at, last = 0, None
    for a, z in named:
        assert a >= at, f"overlapping sections at {a}"
        if a > at:  # a gap: its owner is the section before
            assert last is not None, "packet starts with an unnamed gap"
            ranges[last].append([at, a])
        ranges[owner[(a, z)]].append([a, z]); last = owner[(a, z)]; at = z
    if at < total:
        ranges[last].append([at, total])
    segs = []
    for (stage, k, _), rs in zip(OWNERS, ranges):
        rs.sort()
        merged = []
        for a, z in rs:
            if merged and merged[-1][1] == a:
                merged[-1][1] = z
            else:
                merged.append([a, z])
        segs.append((stage, k, merged))
    cover = sorted(x for _, _, rs in segs for x in rs)
    at = 0
    for a, z in cover:
        assert a == at and z > a, f"plan gap or overlap at {at}: {a}"
        at = z
    assert at == total, f"plan stops at {at} of {total}"
    return segs


def default_gas(stage, seg, nbytes):
    # stub stages: a Keccak absorb of their data; real stages replace this through --gas
    return 30_000 + 12 * nbytes


def plan(shape, gas=None):
    gas = gas or {}
    steps, cur = [], None
    for stage, k, ranges in segments(shape):
        n = sum(z - a for a, z in ranges)
        g = gas.get(f"{stage}/{k}", default_gas(stage, k, n))
        seg = {"stage": stage, "slot": STAGES.index(stage), "segment": k, "ranges": ranges, "bytes": n, "gas": g}
        overhead = 4 + 32 * 5 + STATE_BOUND
        if cur and (cur["bytes"] + n + overhead > CALLDATA_CAP or cur["gas"] + g + GAS_MARGIN > GAS_CAP):
            steps.append(cur); cur = None
        if cur is None:
            cur = {"segments": [], "bytes": 0, "gas": 0}
        if n + overhead > CALLDATA_CAP or g + GAS_MARGIN > GAS_CAP:
            raise SystemExit(f"segment {stage}/{k} alone exceeds a transaction ({n} B, {g} gas): split it in the stage")
        cur["segments"].append(seg); cur["bytes"] += n; cur["gas"] += g
    steps.append(cur)
    return steps


def field_runs(layout, shape_ranges):
    """(offset in chunk, count) runs of field units for a step's ranges; hashes are skipped (any 32 bytes is a hash)."""
    offs, p = [], 0
    for kind in layout:
        offs.append((p, kind)); p += 32 if kind == "h" else 4
    runs, base = [], 0
    for a, z in shape_ranges:
        for at, kind in offs:
            if a <= at < z and kind != "h":
                o = base + at - a
                if runs and runs[-1][0] + 4 * runs[-1][1] == o:
                    runs[-1][1] += 1
                else:
                    runs.append([o, 1])
        base += z - a
    return runs


def solidity(shape, steps):
    layout = shape["layout"]
    L = []
    w = L.append
    w("// SPDX-License-Identifier: MIT")
    w("// GENERATED by contracts/starfish/e2e/zk/zkstream.py from the shape of one program; do not edit.")
    w("pragma solidity 0.8.39;")
    w("")
    w('import {IZkStage, ZkStreamBase} from "./ZkStreamBase.sol";')
    w("")
    w(f"/// @notice The zk shrink entry for shape {shape['shape_hash']}: begin + {len(steps) - 1} steps over a {shape['packet_bytes']}-byte packet.")
    w("contract ZkShrinkStream is ZkStreamBase {")
    w(f"    bytes32 public constant SHAPE_HASH = {shape['shape_hash']};")
    w(f"    uint256 public constant STEPS = {len(steps) - 1};")
    w("")
    w("    constructor(IZkStage[6] memory stages) ZkStreamBase(stages) {}")
    w("")
    w("    function _steps() internal pure override returns (uint256) {")
    w(f"        return {len(steps) - 1};")
    w("    }")
    w("")
    w("    function _plan(uint256 k) internal pure override returns (uint256 chunkBytes, bytes memory segs, bytes memory fieldRuns) {")
    for i, st in enumerate(steps):
        segs = b""
        off = 0
        ranges = []
        for s in st["segments"]:
            segs += bytes([s["slot"], s["segment"]]) + off.to_bytes(4, "big") + s["bytes"].to_bytes(4, "big")
            off += s["bytes"]; ranges += s["ranges"]
        runs = b"".join(o.to_bytes(4, "big") + c.to_bytes(4, "big") for o, c in field_runs(layout, ranges))
        w(f"        if (k == {i}) return ({st['bytes']}, hex\"{segs.hex()}\", hex\"{runs.hex()}\");")
    w("        revert BadStep();")
    w("    }")
    w("}")
    return "\n".join(L) + "\n"


def ctx_of(state):
    """Provisional ctx encoding of a transcript state: digest (32) || words_left (u32 BE) || buffer. The transcript agent owns it."""
    return bytes.fromhex(state["digest"]) + int(state["words_left"]).to_bytes(4, "big") + bytes.fromhex(state["buffer"])


def stub_config(steps):
    """Per slot: (expectIn hashes, out bytes) per segment, from the native stage dumps; the final WHIR segment returns ACCEPT."""
    from keccak import keccak256
    dumps = {}
    for f in sorted((HERE / "stages").glob("*.transcript.json")):
        d = json.loads(f.read_text()); dumps[d["stage"]] = d
    nseg = {}
    for st in steps:
        for g in st["segments"]:
            nseg[g["stage"]] = max(nseg.get(g["stage"], 0), g["segment"] + 1)
    accept = keccak256(b"ziren-zk-shrink-accept-v1")
    cfg = []
    for i, stage in enumerate(STAGES):
        n = nseg.get(stage, 0)
        first = dumps["opening" if stage == "reduction" else stage]["start_state"]
        exp = [b"\0" * 32] * n
        out = [b""] * n
        if n:
            exp[0] = keccak256(b"" if stage == "prologue" else ctx_of(first))
            out[n - 1] = accept if i == len(STAGES) - 1 else ctx_of(dumps[stage]["end_state"])
        cfg.append((exp, out))
    return cfg


def stub_solidity(cfg):
    L = ["// SPDX-License-Identifier: MIT", "// GENERATED by contracts/starfish/e2e/zk/zkstream.py: stub stages replaying the native dumps.",
         "pragma solidity 0.8.39;", "", 'import {IZkStage} from "../src/zk/IZkStage.sol";',
         'import {ZkStubStage} from "../src/zk/ZkStubStage.sol";', "", "library ZkStubConfig {",
         "    function deploy() internal returns (IZkStage[6] memory s) {"]
    for i, (exp, out) in enumerate(cfg):
        L.append(f"        {{ bytes32[] memory e = new bytes32[]({len(exp)}); bytes[] memory o = new bytes[]({len(out)});")
        for j, (x, y) in enumerate(zip(exp, out)):
            if x != b"\0" * 32:
                L.append(f"          e[{j}] = 0x{x.hex()};")
            if y:
                L.append(f'          o[{j}] = hex"{y.hex()}";')
        L.append(f"          s[{i}] = new ZkStubStage(e, o); }} // {STAGES[i]}")
    L += ["    }", "}"]
    return "\n".join(L) + "\n"


def chunks(packet, steps):
    return [b"".join(packet[a:z] for s in st["segments"] for a, z in s["ranges"]) for st in steps]


def calls(proof_path, committed_hex, out_dir, gas=None):
    import zkpacket
    data = Path(proof_path).read_bytes()
    packet, template, layout, units, spans = zkpacket.encode(data)
    assert zkpacket.rebuild(template, layout, packet, zkpacket.gaps_of(data, units)) == data
    shape = shape_of(data, packet, template, layout, units, spans)
    steps = plan(shape, gas)
    committed = bytes.fromhex(committed_hex.removeprefix("0x"))
    digest = hashlib.sha256(committed).digest()
    from keccak import keccak256
    word = lambda n: n.to_bytes(32, "big")
    pad = lambda b: b + bytes((-len(b)) % 32)
    cs = chunks(packet, steps)
    begin = keccak256(b"begin(bytes,bytes32)")[:4] + word(64) + digest + word(len(cs[0])) + pad(cs[0])
    assert len(begin) <= CALLDATA_CAP
    out = Path(out_dir); out.mkdir(parents=True, exist_ok=True)
    (out / "packet.bin").write_bytes(packet)
    (out / "shape.json").write_text(json.dumps(shape, indent=1))
    lines = [{"data": "0x" + begin.hex()}] + [{"step": k, "chunk": "0x" + c.hex()} for k, c in enumerate(cs[1:])]
    (out / "calls").write_text("".join(json.dumps(x) + "\n" for x in lines))
    return shape, steps


def shape_of(data, packet, template, layout, units, spans):
    import zkpacket, zkwire
    from keccak import keccak256
    secs, _ = zkpacket.sections(units, spans, len(data))
    d = zkwire.decode_all(data)[0]
    lay = "".join({"bF": "b", "mF": "m", "mH": "h"}[k] for k in layout)
    return {"proof_bytes": len(data), "packet_bytes": len(packet), "layout": lay,
            "shape_hash": "0x" + keccak256(template + lay.encode()).hex(),
            "sections": secs, "bundle": zkpacket.bundle_sections(data, d, units)}


def _gas_arg(argv):
    if "--gas" in argv:
        i = argv.index("--gas"); g = json.loads(Path(argv[i + 1]).read_text()); del argv[i:i + 2]; return g
    return None


def main():
    argv = sys.argv[1:]
    gas = _gas_arg(argv)
    cmd = argv[0]
    if cmd == "calls":
        shape, steps = calls(argv[1], argv[2], argv[3], gas)
        print(f"{len(steps)} transactions, chunk bytes {[s['bytes'] for s in steps]}")
        return
    shape = json.loads(Path(argv[1]).read_text())
    steps = plan(shape, gas)
    if cmd == "plan":
        for i, st in enumerate(steps):
            print(f"{'begin' if i == 0 else f'step {i - 1}'}: {st['bytes']} B, est {st['gas']} gas: "
                  + ", ".join(f"{s['stage']}/{s['segment']} {s['bytes']}" for s in st["segments"]))
    elif cmd == "sol":
        Path(argv[2]).write_text(solidity(shape, steps))
        if len(argv) > 3:
            Path(argv[3]).write_text(stub_solidity(stub_config(steps)))


if __name__ == "__main__":
    main()
