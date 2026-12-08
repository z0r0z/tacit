#!/bin/sh
# Stateful fuzzing (not proof) of C1-C8, C12, C13 against a caller who controls every verifier answer, block word and list, the
# exodus state bytes and the exodus hash checks; then the mutants that show each check can fail.
# FV_RUNS x FV_DEPTH: invariant runs and calls per run (default 256 x 100; the recorded run used 20000 x 200).
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
FOUNDRY_TEST=fv/adversarial FOUNDRY_INVARIANT_RUNS=${FV_RUNS:-256} FOUNDRY_INVARIANT_DEPTH=${FV_DEPTH:-100} \
  forge test --skip test/ExodusAudit.t.sol --match-contract TacitBlocksV2AdversarialTest -vv
[ "${FV_MUTANTS:-1}" = 1 ] && python3 fv/adversarial/mutate.py
