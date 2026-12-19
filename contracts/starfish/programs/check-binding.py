#!/usr/bin/env python3
"""Gap 6 check, run on the FINAL program.json. usage: check_binding.py program.json pins.json fork_vk_root.bin
Fails unless: baked application key == pins ziren.program_vkey; baked recursion root == fork's bn254-vk/vk_root.bin."""
import json,sys
prog,pins,rootbin=sys.argv[1:4]
b=json.load(open(prog))['metadata']['public_binding']
def bn(words):
    a=0
    for w in words: a=a*2**31+w
    return a
app=bn(b['application']); root=bn(b['recursion_root'])
pk=int(json.load(open(pins))['ziren']['program_vkey'],16); fr=int.from_bytes(open(rootbin,'rb').read(),'big')
print('baked application key  0x%064x\npinned program_vkey    0x%064x  %s'%(app,pk,'OK' if app==pk else 'MISMATCH'))
print('baked recursion root   0x%064x\nfork vk_root.bin       0x%064x  %s'%(root,fr,'OK' if root==fr else 'MISMATCH'))
assert b['complete_offset']!=b['execution_offset']
sys.exit(0 if (app==pk and root==fr) else 1)
