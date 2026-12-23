#!/usr/bin/env bash
# Rebuilds every browser bundle that can be rebuilt from this repository's sources and lockfiles, and fails when a committed bundle is not byte-identical to what the build makes.
# The bundles are minified, so their bytes cannot be reviewed by reading them; this check ties each one to the sources.
#
#   tools/verify-bundles.sh              the dependencies are installed already (npm ci at the root, in build/ and in build/pq)
#   tools/verify-bundles.sh --install    install them first from the lockfiles (what CI does)
#   tools/verify-bundles.sh --keep       on a mismatch leave the rebuilt files in the working tree to look at (the default puts the committed ones back)
#
# Rebuilt and compared:
#   dapp/vendor/tacit-{deps,mixer,satsconnect,poseidon}.min.js and what `node build/build.mjs --vendor` writes after them (cache tokens, preload graph, CSP hashes)
#   dapp/vendor/tacit-poseidon8.min.js            dapp/evm-pool/tacit-evm-pool-wallet.js            dapp/vendor/tacit-mldsa.min.js            dapp/vendor/tacit-pq.min.js
#
# Which esbuild: the bundles do not all come from the same one, and `import 'esbuild'` takes build/node_modules/esbuild (build/package-lock.json) before the root's
# (package-lock.json) whenever build/ is installed. tacit-pq.min.js is the root's (0.28.x); everything else here is build/'s (0.24.x). So pq is built first, with build/node_modules
# out of the way, and the rest after it. Moving a bundle to the other esbuild, or both to one, is a reviewed change to those bytes: do it in a commit of its own and run this.
#
# Not rebuilt here:
#   dapp/vendor/tacit-walletconnect.min.js   the committed file carries a hand patch (d967133a4) that build/build-walletconnect.mjs does not produce
#   dapp/kit/tacit-address-kit.js            modules it bundles changed after the commit that built it (59d9aa594), so a rebuild differs
#   the one-file Starfish app                has its own steps (build/tacit-v2-dapp/README.md): they need the commit it names and the same Node
set -euo pipefail
cd "$(dirname "$0")/.."

INSTALL=0 KEEP=0
for a in "$@"; do
  case "$a" in
    --install) INSTALL=1 ;;
    --keep) KEEP=1 ;;
    *) echo "usage: tools/verify-bundles.sh [--install] [--keep]" >&2; exit 2 ;;
  esac
done

# the script rewrites files under dapp/ and build/: it will not start on top of work that is not committed
if [ -n "$(git status --porcelain -- dapp build)" ]; then
  echo "verify-bundles: dapp/ or build/ has changes that are not committed; commit or stash them first (this rebuilds files there)" >&2
  exit 2
fi

HIDDEN=0
restore_build_modules() { if [ "$HIDDEN" = 1 ]; then mv build/node_modules.verify-hidden build/node_modules; HIDDEN=0; fi; }
trap restore_build_modules EXIT

install() { npm ci --ignore-scripts --no-audit --no-fund; }

[ "$INSTALL" = 1 ] && install
# pq: built with the root's esbuild, so build/node_modules is moved aside for this one step (restored by the trap whatever happens)
if [ -d build/node_modules ]; then mv build/node_modules build/node_modules.verify-hidden; HIDDEN=1; fi
echo "== tacit-pq.min.js (root esbuild $(node -p "require('esbuild').version"))"
( cd build/pq && { [ "$INSTALL" = 1 ] && install || true; } && node build-pq.mjs )
restore_build_modules

# the rest: build/'s esbuild
( cd build && { [ "$INSTALL" = 1 ] && install || true; } )
echo "== the other bundles (build/ esbuild $(cd build && node -p "require('esbuild').version"))"
node build/build.mjs --vendor
node build/build-poseidon8.mjs
node build/build-evm-pool-wallet.mjs
( cd build/pq && node build-mldsa.mjs )

CHANGED="$(git status --porcelain -- dapp build)"
if [ -n "$CHANGED" ]; then
  echo
  echo "verify-bundles: the committed files are NOT what the build makes from the sources and the lockfiles:" >&2
  echo "$CHANGED" >&2
  git diff --stat -- dapp build >&2 || true
  if [ "$KEEP" = 0 ]; then git checkout -- dapp build; git clean -fdq -- dapp build; echo "(the committed files are back; run with --keep to look at the rebuilt ones)" >&2; fi
  exit 1
fi
echo
echo "verify-bundles: every bundle that can be rebuilt matches the committed bytes"
