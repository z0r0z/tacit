import json,sys
p=json.load(open(sys.argv[1]))
print('steps',p['steps'])
tot={}
for f,v in sorted(p['frames'].items(),key=lambda x:int(x[0])):
    g=sum(c[1] for c in v['cls'].values())
    print(f"frame {f} {v['name']} {v['sel']} total step gas {g}  mem(MLOAD/MSTORE expansion) {v['mem_expansion_mload_mstore']}")
    for k,c in sorted(v['cls'].items(),key=lambda x:-x[1][1]):
        print(f"   {k:8s} n={c[0]:9d} gas={c[1]:10d}")
        tot.setdefault(k,[0,0]); tot[k][0]+=c[0]; tot[k][1]+=c[1]
print('TOTAL'); 
for k,c in sorted(tot.items(),key=lambda x:-x[1][1]): print(f"   {k:8s} n={c[0]:9d} gas={c[1]:10d}")
