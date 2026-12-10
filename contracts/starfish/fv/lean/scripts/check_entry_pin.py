#!/usr/bin/env python3
"""Exercise the entry runtime pin check on the checked-in fixture and rejection cases.

This is a configuration/byte-identity check, not a deployment verification.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT=Path(__file__).resolve().parents[1]
REPO=ROOT.parents[3]
STARFISH=ROOT.parents[1]


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--cast',default=shutil.which('cast'))
    args=ap.parse_args()
    if not args.cast:ap.error('provide --cast /path/to/cast')
    runtime=STARFISH/'test/fixtures/ziren-streaming-entry.hex'
    pins=STARFISH/'programs/pins.json'
    command=['bash',str(STARFISH/'programs/pins.sh'),'ziren-entry-code']
    records=[]
    def run_case(label,file,pin,exit_code):
        result=subprocess.run(command+[str(file),'--pins',str(pin),'--cast',args.cast],
                              capture_output=True,text=True,cwd=REPO)
        if result.returncode != exit_code:
            raise AssertionError((label,result.returncode,result.stdout,result.stderr))
        report=json.loads(result.stdout)
        records.append({'case':label,'exit':result.returncode,'result':report})
        return report
    positive=run_case('current_fixture_matches_observed_pin',runtime,pins,0)
    with tempfile.TemporaryDirectory(prefix='tacit-entry-pin-') as temp:
        temp=Path(temp);base=json.loads(pins.read_text());raw=bytes.fromhex(runtime.read_text().strip().removeprefix('0x'))
        changed=temp/'changed.hex';changed.write_text('0x'+bytes([raw[0]^1]).hex()+raw[1:].hex())
        run_case('changed_runtime_refused',changed,pins,1)
        for label,content in [('empty','0x'),('odd','0x123'),('nonhex','0xzz'),('artifact_json','{"deployedBytecode":"0x00"}')]:
            f=temp/(label+'.hex');f.write_text(content);run_case(label+'_refused',f,pins,2)
        for label,value in [('missing',None),('zero','0x'+'00'*32),('short','0x12')]:
            bad=json.loads(json.dumps(base))
            if value is None:bad['ziren'].pop('entry_codehash',None)
            else:bad['ziren']['entry_codehash']=value
            f=temp/(label+'.json');f.write_text(json.dumps(bad));run_case(label+'_pin_refused',runtime,f,2)
        for label,content in [('list_pins','[]'),('null_ziren','{"ziren":null}'),('invalid_json','{')]:
            f=temp/(label+'.json');f.write_text(content);run_case(label+'_refused',runtime,f,2)
        wrong=json.loads(json.dumps(base));wrong['ziren']['entry_codehash']='0x'+hashlib.sha3_256(raw).hexdigest()
        f=temp/'sha3.json';f.write_text(json.dumps(wrong));run_case('sha3_is_not_ethereum_keccak',runtime,f,1)
    report={'status':'pass','case_count':len(records),'cases':records,
      'source_commit':json.loads((ROOT/'source-lock.json').read_text())['current_tacit'],
      'checker_sha256':hashlib.sha256((STARFISH/'programs/check-entry-code.py').read_bytes()).hexdigest(),
      'pins_sh_sha256':hashlib.sha256((STARFISH/'programs/pins.sh').read_bytes()).hexdigest(),
      'release_finality_checked':False,'deployment_identity_verified':False,
      'scope':'Current supplied fixture-to-observed-pin equality and fail-closed input checks only; final release commit/runtime remain separately identified.'}
    (ROOT/'validation/round5-entry-pin.json').write_text(json.dumps(report,indent=2)+'\n')
    print(f'PASS: {len(records)} entry-codehash checks; {positive["runtime_bytes"]} runtime bytes match observed pin.')
    print('NOT CLAIMED: final release or deployed artifact identity.')


if __name__=='__main__':main()
