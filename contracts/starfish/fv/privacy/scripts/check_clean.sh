#!/usr/bin/env bash
# Hygiene gate for the TacitPrivacy Lean package.
#
#   scripts/check_clean.sh                 grep the sources, build, print the axioms of every
#                                          declaration, compare with AXIOMS.md
#   scripts/check_clean.sh --write-axioms  the same, then rewrite AXIOMS.md from the Lean output
#   scripts/check_clean.sh --no-build      only the source scan (no lake needed)
#   scripts/check_clean.sh --skip-bind     do not run the constant-binding checks (for a machine that
#                                          has the Lean toolchain but not the Rust sources)
#
# Environment: ZIREN_DIR (optional) a checkout of the public Ziren fork (https://github.com/z0r0z/Ziren)
# that contains the pinned revision; a shallow fetch of that one revision is enough:
#   git init ziren-pin && cd ziren-pin && git remote add origin https://github.com/z0r0z/Ziren.git
#   git fetch --depth 1 origin 9dad0989406fb25943e8ffd2945a7abc8e5b321f   (then ZIREN_DIR=$PWD)
# With it the wrap constants are checked too; without it they are reported as NOT CHECKED.
#
# Exit status 0 only if every step passes.
set -u
export PYTHONDONTWRITEBYTECODE=1
HERE="$(cd "$(dirname "$0")" && pwd)"
PKG="$(dirname "$HERE")"
cd "$PKG" || exit 2
BUILD=1
WRITE=0
BIND=1
for a in "$@"; do
  case "$a" in
    --no-build) BUILD=0 ;;
    --write-axioms) WRITE=1 ;;
    --skip-bind) BIND=0 ;;
    *) echo "unknown option $a" >&2; exit 2 ;;
  esac
done
status=0
fail() { echo "FAIL: $*" >&2; status=1; }

echo "== 1. forbidden constructs in the Lean sources (comments and strings stripped)"
python3 - <<'PY' || status=1
import pathlib, re, sys

def strip(src):
    """Remove Lean comments (nested block comments, line comments) and string literals."""
    out, i, n, depth = [], 0, len(src), 0
    while i < n:
        two = src[i:i + 2]
        if depth == 0 and two == "--":
            while i < n and src[i] != "\n":
                i += 1
        elif two == "/-":
            depth += 1
            i += 2
        elif depth > 0 and two == "-/":
            depth -= 1
            i += 2
        elif depth > 0:
            out.append("\n" if src[i] == "\n" else " ")
            i += 1
        elif src[i] == '"':
            i += 1
            while i < n and src[i] != '"':
                i += 2 if src[i] == "\\" else 1
            i += 1
            out.append('""')
        else:
            out.append(src[i])
            i += 1
    return "".join(out)

bad = [
    (r"\bsorry\b", "sorry"), (r"\bsorryAx\b", "sorryAx"), (r"\baxiom\b", "axiom declaration"),
    (r"\bnative_decide\b", "native_decide"), (r"\bunsafe\b", "unsafe"),
    (r"\bimplemented_by\b", "implemented_by"), (r"\bextern\b", "extern"),
    (r"\bopaque\b", "opaque"), (r"\bcsimp\b", "csimp"), (r"\bUnsafe\b", "Unsafe"),
    (r"\bTrustCompiler\b", "TrustCompiler"), (r"\bofReduceBool\b", "ofReduceBool"),
]
files = sorted(pathlib.Path("TacitPrivacy").glob("*.lean")) + [pathlib.Path("TacitPrivacy.lean")]
files += [pathlib.Path("scripts/Axioms.lean")]
n = 0
ok = True
for f in files:
    code = strip(f.read_text(encoding="utf-8"))
    for ln, line in enumerate(code.splitlines(), 1):
        for rx, name in bad:
            if re.search(rx, line):
                print(f"  {f}:{ln}: forbidden `{name}`: {line.strip()[:100]}")
                ok = False
    n += 1
print(f"  scanned {n} files")
sys.exit(0 if ok else 1)
PY

echo "== 2. bound constants"
if [ "$BIND" = 0 ]; then
  echo "  SKIPPED by --skip-bind (Params.lean and WrapParams.lean are NOT checked against the Rust sources)"
elif command -v python3 >/dev/null; then
  python3 scripts/bind_constants.py --check || fail "bind_constants (spend)"
  if [ -n "${ZIREN_DIR:-}" ]; then
    python3 scripts/bind_wrap_constants.py --ziren "$ZIREN_DIR" --check || fail "bind_wrap_constants (wrap)"
  else
    echo "  NOT CHECKED: wrap constants (set ZIREN_DIR to a checkout of the public Ziren fork at the pinned revision, README section 5)"
  fi
fi

if [ "$BUILD" = 1 ]; then
  echo "== 3. lake build"
  if ! command -v lake >/dev/null; then fail "lake not found (use --no-build for the source scan only)"; exit 1; fi
  LOG="$(mktemp)"
  lake build >"$LOG" 2>&1 || fail "lake build failed (see $LOG)"
  if grep -q "declaration uses 'sorry'\|error:" "$LOG"; then fail "errors or sorry in the build log ($LOG)"; fi
  tail -n 2 "$LOG"
  echo "== 4. axioms of every headline theorem"
  HL="$(lake env lean TacitPrivacy/Headline.lean 2>&1 | sed -E "s/^info: [^ ]*Headline\.lean:[0-9]+:[0-9]+: //")"
  echo "$HL" | head -n 3
  echo "  ... ($(echo "$HL" | grep -c "axioms") headline declarations)"
  if echo "$HL" | grep -q "sorryAx"; then fail "sorryAx in a headline theorem"; fi
  if echo "$HL" | grep "depends on axioms" | grep -v -E "depends on axioms: \[(propext|Classical\.choice|Quot\.sound)(, (propext|Classical\.choice|Quot\.sound))*\]$" | grep -q .; then
    fail "a headline theorem uses an axiom other than propext, Classical.choice, Quot.sound"
  fi
  echo "== 5. axioms of every declaration of the package"
  ALL="$(lake env lean scripts/Axioms.lean 2>&1)"
  echo "$ALL"
  if ! echo "$ALL" | grep -q "declarations using any other axiom: 0"; then fail "a declaration uses another axiom"; fi
  TOOL="$(lake --version 2>&1 | head -n 1)"
  GEN="# Axioms used by the Lean statements

Generated by \`scripts/check_clean.sh --write-axioms\` (Lean 4.19.0, Mathlib v4.19.0). The only axioms
allowed are \`propext\`, \`Classical.choice\` and \`Quot.sound\` (the standard ones of Lean 4 and Mathlib).
No \`sorry\`, no new \`axiom\`, no \`native_decide\`, no \`unsafe\`, no \`implemented_by\`/\`extern\` appears in
any source file (step 1 of the script strips comments and strings first).

## \`#print axioms\` of every headline theorem

\`\`\`
$HL
\`\`\`

## All declarations of the package

\`\`\`
$ALL
\`\`\`
"
  if [ "$WRITE" = 1 ]; then
    printf "%s" "$GEN" > AXIOMS.md
    echo "  wrote AXIOMS.md"
  else
    if [ "$(cat AXIOMS.md 2>/dev/null)" != "$(printf "%s" "$GEN")" ]; then fail "AXIOMS.md differs from the Lean output (run with --write-axioms)"; fi
  fi
fi

if [ "$status" = 0 ]; then echo "check_clean: OK"; else echo "check_clean: FAILED" >&2; fi
exit "$status"
