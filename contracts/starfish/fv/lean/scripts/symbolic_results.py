#!/usr/bin/env python3
"""Check the current symbolic-specification Lean map and available evidence.

This is not a symbolic runner. Compiler output cannot be promoted to a solver
pass. Imported solver reports require a separate source/runner/domain review.
"""
from __future__ import annotations
import hashlib
import json
from pathlib import Path
import re
from audit_axioms import declarations
import halmos_evidence

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    mapping = json.loads((ROOT / 'round5-symbolic-map.json').read_text())
    specs = mapping['specifications']
    assert len(specs) == mapping['specification_count'] and specs
    theorem_names = {x['name'] for x in declarations()}
    found = {}
    for file in sorted({s['harness'] for s in specs}):
        found[file] = set(re.findall(r'function\s+(check_\w+)\s*\(', (ROOT / file).read_text()))
    assert len({s['spec'] for s in specs}) == len(specs)
    for file, names in found.items():
        assert names == {s['spec'] for s in specs if s['harness'] == file}
    for spec in specs:
        assert set(spec['lean_statements']) <= theorem_names, spec['spec']
        # Every specification either maps to Lean statements or says, with a reason, that none states it.
        # Statements that only partly relate must be listed apart, never as the mapping itself.
        none_reason = spec.get('no_lean_counterpart')
        assert bool(spec['lean_statements']) != (none_reason is not None), \
            f"{spec['spec']}: needs Lean statements XOR an explicit no_lean_counterpart reason"
        if none_reason is not None:
            assert isinstance(none_reason, str) and len(none_reason) >= 80, spec['spec']
        assert set(spec.get('related_lean_statements', [])) <= theorem_names, spec['spec']
        if 'related_lean_statements' in spec:
            assert none_reason is not None, f"{spec['spec']}: related statements only belong with a no-counterpart entry"
        # Entries added after the frozen review record the commit they were reviewed at.
        assert re.fullmatch(r'[0-9a-f]{40}', spec.get('reviewed_commit', '0' * 40)), spec['spec']
        # Halmos evidence is checked against the bundled logs below; no Kontrol result exists.
        assert spec['kontrol_evidence_status'] == 'not_provided'
        assert spec['reviewed_contract_discharge'] is False
    # A vacuity guard is no property: it must name the spec whose body it runs, the harness must really
    # call that body before asserting false, and every check_guard_* function must be declared as one.
    by_name = {s['spec']: s for s in specs}
    for spec in specs:
        is_guard_name = spec['spec'].startswith('check_guard_')
        target = spec.get('vacuity_guard_for')
        assert is_guard_name == (target is not None), f"{spec['spec']}: check_guard_* names and vacuity_guard_for go together"
        if target is None:
            continue
        assert target in by_name and not target.startswith('check_guard_'), spec['spec']
        text = (ROOT / spec['harness']).read_text()
        body = re.search(r'function\s+' + re.escape(spec['spec']) + r'\s*\([^)]*\)\s*public\s*\{(.*?)\n    \}', text, re.S)
        assert body, f"guard body not found: {spec['spec']}"
        assert re.fullmatch(r'\s*' + re.escape(target) + r'\([^)]*\);\s*assert\(false\);\s*', body.group(1)), \
            f"{spec['spec']} must be exactly: run {target}, then assert(false)"
    # Fold in the real Halmos runs: every run is recomputed from its bundled logs, and each spec must cite
    # exactly the runs of its own check, with the status and carry label those runs justify.
    assert mapping['result_artifacts_received'] is True
    assert mapping['halmos_evidence'] == 'validation/round5-halmos-evidence.json'
    ev = halmos_evidence.verify()
    runs = ev['runs']
    cited = set()
    for spec in specs:
        ids = spec['halmos_runs']
        assert ids and len(set(ids)) == len(ids), f"{spec['spec']}: needs unique Halmos runs"
        for rid in ids:
            r = runs[rid]
            assert r['contract'] == spec['contract'] and r['check'] == spec['spec'], f"{rid} is not a run of {spec['spec']}"
            assert r['body_unchanged_in_bound_harness'] is True, f"{rid} ran a body the bound harness rewrote"
        guard = spec['spec'].startswith('check_guard_')
        want_status = 'fail_as_required_reachability_only_not_a_property' if guard else 'pass_bounded_symbolic_patched_tool_sha256_uninterpreted'
        assert spec['halmos_evidence_status'] == want_status, spec['spec']
        assert all(runs[rid]['result'] == ('FAIL' if guard else 'PASS') for rid in ids), spec['spec']
        fams = {runs[rid]['family'] for rid in ids}
        if fams == {'original-225f01baf'}:
            want_exec = 'halmos_run_at_225f01baf_carried_not_rerun_at_e0a938f00'
        else:
            assert fams == {'harness-225f01baf', 'harness-e0a938f00'}, spec['spec']
            want_exec = 'halmos_run_at_225f01baf_and_e0a938f00'
        assert spec['current_source_execution'] == want_exec, spec['spec']
        cited.update(ids)
    uncited = {rid for rid, r in runs.items() if r['body_unchanged_in_bound_harness']} - cited
    assert not uncited, f'recorded runs no spec cites: {sorted(uncited)}'
    passing = sum(1 for s_ in specs if not s_['spec'].startswith('check_guard_'))
    guards = len(specs) - passing
    compile_reports = []
    source_commit = json.loads((ROOT / 'source-lock.json').read_text())['current_tacit']
    assert mapping['source_commit'] == source_commit
    for file in ['round5-settlement-specs.json', 'round5-solvency-solc.json']:
        report_path = ROOT / 'validation' / file
        report = json.loads(report_path.read_text())
        if file == 'round5-solvency-solc.json':
            # compiled from the contract at its own recorded commit, not the frozen round-five label
            lock = json.loads((ROOT / 'source-lock.json').read_text())['sources']
            entries = [e for e in lock if e['path'] == 'contracts/starfish/src/TacitBlocksV2.sol']
            assert len(entries) == 1
            assert report['source_commit'] == entries[0]['commit'], 'solvency compile is not at the locked contract commit'
            assert report['source_sha256'] == entries[0]['sha256'], 'solvency compile is not of the locked contract bytes'
        else:
            assert report['source_commit'] == source_commit
        if file == 'round5-settlement-specs.json':
            assert report['compile_status'] == 'pass'
            assert set(report['checks']) == found['symbolic/SettlementHalmos.t.sol']
            for path, digest in report['source_sha256'].items():
                assert sha(REPO / path) == digest, path
        else:
            assert report['status'] == 'compiled'
            assert set(report['specifications']) == found['symbolic/TacitRound3Solvency.t.sol']
            assert sha(ROOT / 'symbolic/TacitRound3Solvency.t.sol') == report['harness_sha256']
            assert sha(REPO / 'contracts/starfish/src/TacitBlocksV2.sol') == report['source_sha256']
        compile_reports.append(dict(file='validation/' + file, sha256=sha(report_path),
                                    source_commit=report['source_commit']))
    report = dict(
        map_validation='pass', specification_count=len(specs),
        source_commit=source_commit,
        map_sha256=sha(ROOT / 'round5-symbolic-map.json'),
        harness_sha256={file: sha(ROOT / file) for file in found},
        compiler_evidence=compile_reports,
        user_reported_runs=mapping['user_reported_runs'], result_artifacts_received=True,
        halmos_runs_recomputed=len(runs), halmos_passing_checks=passing,
        halmos_vacuity_guards_failed_as_required=guards,
        halmos_evidence_sha256=sha(ROOT / 'validation/round5-halmos-evidence.json'),
        kontrol_verified_results=0,
        contract_refinement_obligations_discharged_from_runner_evidence=0,
        scope=f'{len(specs)} exact spec-to-Lean mappings, compiler provenance and {len(runs)} recomputed Halmos runs. '
              'Halmos evidence is symbolic and bounded (loop bound recorded per run), from a patched tool with sha256 modelled as an '
              'uninterpreted function: not a proof of the deployed bytecode beyond what Halmos covers. The vacuity guards are no properties; '
              'their required failure only shows the guarded path is reachable. The original 23 runs were made at 225f01baf and are carried, '
              'not re-run at e0a938f00. No Kontrol result exists; solver completeness and runtime refinement have not been verified.'
    )
    (ROOT / 'validation/round5-symbolic-evidence.json').write_text(json.dumps(report, indent=2) + '\n')
    unmapped = sorted(s['spec'] for s in specs if not s['lean_statements'])
    print(f'PASS: all {len(specs)} symbolic specification names are accounted for: {len(specs) - len(unmapped)} map to existing Lean '
          f'statements, {len(unmapped)} carry an explicit no-Lean-counterpart reason ({", ".join(unmapped) or "none"}); compiler inputs match.')
    print(f'HALMOS: {len(runs)} runs recomputed from bundled logs ({passing} checks PASS, {guards} vacuity guards FAIL as required); '
          'symbolic, bounded, patched tool, sha256 uninterpreted; originals carried from 225f01baf, not re-run at e0a938f00.')
    print('PENDING: Kontrol results; no runner discharge of the contract refinement is claimed.')


if __name__ == '__main__':
    main()
