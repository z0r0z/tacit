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
        # No result artifacts have been supplied for this reviewed snapshot.
        assert spec['halmos_evidence_status'] == 'not_provided'
        assert spec['kontrol_evidence_status'] == 'not_provided'
        assert spec['reviewed_contract_discharge'] is False
    assert mapping['result_artifacts_received'] is False
    compile_reports = []
    source_commit = json.loads((ROOT / 'source-lock.json').read_text())['current_tacit']
    assert mapping['source_commit'] == source_commit
    for file in ['round5-settlement-specs.json', 'round5-solvency-solc.json']:
        report_path = ROOT / 'validation' / file
        report = json.loads(report_path.read_text())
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
        user_reported_runs=mapping['user_reported_runs'], result_artifacts_received=False,
        halmos_verified_results=0, kontrol_verified_results=0,
        contract_refinement_obligations_discharged_from_runner_evidence=0,
        scope=f'{len(specs)} exact spec-to-Lean mappings and compiler provenance only. '
              'External symbolic results, solver completeness and runtime refinement have not been verified.'
    )
    (ROOT / 'validation/round5-symbolic-evidence.json').write_text(json.dumps(report, indent=2) + '\n')
    print(f'PASS: all {len(specs)} symbolic specification names map to existing Lean statements and matching compiler inputs.')
    print('PENDING: actual Halmos/Kontrol result artifacts; zero runner discharges claimed.')


if __name__ == '__main__':
    main()
