#!/usr/bin/env bash
# Phase 5: btc-pool-agg statement binding and SP1 guest execution cost. Local execution only: no network proving,
# no transactions, nothing deployed. Uses the committed prebuilt guest ELF (contracts/sp1/confidential/elf/btc-pool-agg).
#
#   tools/phase5/sp1-agg.sh check            fixture statements == `btc-pool-agg statement` (host), vk digest == pin
#   tools/phase5/sp1-agg.sh measure [n ...]  PROVE_MODE=execute for n real proofs (default: 1 2 4 8 16)
#
# Execute needs about 8 GB of free memory: at n=1 the executor reached 6.3 GB RSS before an OOM kill on a 7 GB host.
# Env: PHASE5_SP1_DIR (disposable copy and results, default ~/.cache/tacit-phase5-sp1)
#      AGG_TARGET_DIR (cargo target; defaults to the worktree's btc-pool-agg/host/target so an existing build is reused)
set -euo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd)
CONF=contracts/sp1/confidential
WORK=${PHASE5_SP1_DIR:-$HOME/.cache/tacit-phase5-sp1}
TARGET=${AGG_TARGET_DIR:-$REPO/$CONF/btc-pool-agg/host/target}
FIX=$REPO/$CONF/fixtures/a2_agg_statement.json
OUT=$WORK/results
ELF_SHA_SEEN=5de5d5e04891329cf43531edfee497c3840241196eea411956aa36aff4f4c717  # recorded 2026-12-04; not pinned in-repo

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
die() { echo "sp1-agg: $*" >&2; exit 1; }

prepare() {
  case "$WORK" in "$REPO"|"$REPO"/*) die "PHASE5_SP1_DIR must be outside the worktree";; esac
  mkdir -p "$WORK/$CONF" "$OUT"
  # Disposable copy: `pin` writes derived artifacts next to the sources it is built from.
  for d in btc-pool-agg btc-pool-halo2 btc-pool-zk-core elf; do
    rm -rf "${WORK:?}/$CONF/$d"
    tar -C "$REPO/$CONF" --exclude target -cf - "$d" | tar -C "$WORK/$CONF" -xf -
  done
  local elf_sha; elf_sha=$(sha256 "$WORK/$CONF/elf/btc-pool-agg")
  echo "guest ELF sha256 $elf_sha"
  [ "$elf_sha" = "$ELF_SHA_SEEN" ] || echo "note: ELF differs from the one measured during research ($ELF_SHA_SEEN)"
  BIN=$TARGET/release/btc-pool-agg
  CARGO_TARGET_DIR=$TARGET cargo build --release --locked --manifest-path "$WORK/$CONF/btc-pool-agg/host/Cargo.toml" >&2
  mkdir -p "$WORK/$CONF/btc-pool-agg/artifacts"
  (cd "$WORK/$CONF/btc-pool-agg/host" && "$BIN" pin >/dev/null && "$BIN" pin --check >/dev/null) || die "pin failed"
  local got want
  got=$(python3 -c "import sys;print(open(sys.argv[1],'rb').read().hex())" "$WORK/$CONF/btc-pool-agg/artifacts/vk-digest.bin")
  want=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['vk_digest'])" "$FIX")
  [ "$got" = "$want" ] || die "derived vk digest differs from the fixture's"
  echo "vk digest ${got:0:16}… matches the fixture and pin.json"
}

case_input() {  # n -> stdin JSON for the host, from the fixture case with n spends
  python3 - "$FIX" "$1" <<'EOF'
import json, sys
f = json.load(open(sys.argv[1])); n = int(sys.argv[2])
c = next((c for c in f["cases"] if len(c["spends"]) == n), None)
if c is None: sys.exit(f"no fixture case with {n} spends (have {[len(c['spends']) for c in f['cases']]})")
print(json.dumps({"spends": [f["spends"][i] for i in c["spends"]]}))
EOF
}
case_statement() {
  python3 -c "import json,sys;f=json.load(open(sys.argv[1]));print(next(c['statement'] for c in f['cases'] if len(c['spends'])==int(sys.argv[2])))" "$FIX" "$1"
}

check() {
  prepare
  local fails=0
  for n in $(python3 -c "import json,sys;print(' '.join(str(len(c['spends'])) for c in json.load(open(sys.argv[1]))['cases']))" "$FIX"); do
    got=$(case_input "$n" | (cd "$WORK/$CONF/btc-pool-agg/host" && "$BIN" statement) | python3 -c "import json,sys;print(json.load(sys.stdin)['statement'])")
    want=$(case_statement "$n")
    if [ "$got" = "$want" ]; then echo "n=$n statement ok"; else echo "n=$n MISMATCH host=$got fixture=$want"; fails=1; fi
  done
  [ $fails = 0 ] && echo "check: all statements match" || die "statement mismatch"
}

measure() {
  prepare
  local ns=("$@"); [ ${#ns[@]} -gt 0 ] || ns=(1 2 4 8 16)
  local res=$OUT/execute.jsonl; : > "$res"
  for n in "${ns[@]}"; do
    case_input "$n" > "$OUT/in-$n.json"
    echo "executing n=$n …" >&2
    TIMER=()
    if [ -x /usr/bin/time ]; then
      if [ "$(uname)" = Darwin ]; then TIMER=(/usr/bin/time -l); else TIMER=(/usr/bin/time -v); fi
    fi
    set +e
    (cd "$WORK/$CONF/btc-pool-agg/host" && PROVE_MODE=execute ${TIMER[@]+"${TIMER[@]}"} "$BIN" prove < "$OUT/in-$n.json" > "$OUT/out-$n.json" 2> "$OUT/err-$n.txt")
    rc=$?
    set -e
    python3 - "$n" "$rc" "$OUT" "$(case_statement "$n")" >> "$res" <<'EOF'
import json, re, sys
n, rc, out, want = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4]
err = open(f"{out}/err-{n}.txt").read()
m = re.search(r"(\d+)\s+maximum resident set size", err)            # macOS, bytes
k = re.search(r"Maximum resident set size \(kbytes\): (\d+)", err)  # GNU time, KiB
rss = int(m.group(1)) if m else (int(k.group(1)) * 1024 if k else None)
rec = {"n": n, "exit": rc, "peak_rss_gb": round(rss / 2**30, 2) if rss else None}
try:
    o = json.loads(open(f"{out}/out-{n}.json").read().strip().splitlines()[-1])
    rec.update(cycles=o["cycles"], gas=o.get("gas"), secs=round(o["secs"], 1), statement_ok=o["statement"] == want)
except Exception:
    rec["error"] = err.strip().splitlines()[-3:] if err.strip() else "no output"
print(json.dumps(rec))
EOF
    tail -1 "$res" >&2
  done
  local report_status=0
  python3 - "$res" <<'EOF' || report_status=$?
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
def succeeded(r):
    return (r.get("exit") == 0 and r.get("statement_ok") is True
            and type(r.get("cycles")) is int and r["cycles"] >= 0)
ok = [r for r in rows if succeeded(r)]
print("\n| n | cycles | cycles / proof | gas | secs | peak RSS (GB) | statement |\n| ---: | ---: | ---: | ---: | ---: | ---: | --- |")
for r in rows:
    if succeeded(r):
        print(f"| {r['n']} | {r['cycles']:,} | {r['cycles']//r['n']:,} | {r['gas'] if r['gas'] is not None else '–'} | {r['secs']} | {r['peak_rss_gb']} | {'ok' if r['statement_ok'] else 'MISMATCH'} |")
    else:
        reason = f"exit {r['exit']}" if r.get("exit") != 0 else ("statement mismatch" if r.get("statement_ok") is False else "missing execution result")
        print(f"| {r['n']} | failed ({reason}) | | | | {r['peak_rss_gb']} | {r.get('error', '')} |")
if len({r["n"] for r in ok}) >= 2:
    xs, ys = [r["n"] for r in ok], [r["cycles"] for r in ok]
    mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
    a = my - b * mx
    print(f"\nleast-squares fit: cycles ≈ {a:,.0f} + {b:,.0f} · n")
if len(ok) != len(rows):
    sys.exit(1)
EOF
  echo "raw results: $res"
  [ "$report_status" -eq 0 ] || die "one or more requested measurements failed"
}

cmd=${1:-}; shift || true
case "$cmd" in
  check) check ;;
  measure) measure "$@" ;;
  *) sed -n '2,11p' "$0"; exit 2 ;;
esac
