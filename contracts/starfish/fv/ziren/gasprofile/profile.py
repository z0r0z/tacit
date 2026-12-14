import sys,re,json,collections
# usage: curl ... | python3 profile.py callsK.json out.json
calls=json.load(open(sys.argv[1]))   # DFS list [depth,name,type,gas,inlen,sel]
names=[c[1] for c in calls]
pat=re.compile(rb'\{"pc":(\d+),"op":"(\w+)","gas":(\d+),"gasCost":(\d+),"depth":(\d+)[,}]')
CLS={}
for o in 'ADD SUB MUL ADDMOD MULMOD MOD DIV SDIV SMOD LT GT SLT SGT EQ ISZERO AND OR XOR NOT BYTE SHL SHR SAR EXP SIGNEXTEND'.split(): CLS[o]='alu'
for o in ['POP','PC','PUSH0']+[f'PUSH{i}' for i in range(1,33)]+[f'DUP{i}' for i in range(1,17)]+[f'SWAP{i}' for i in range(1,17)]: CLS[o]='stack'
for o in ['JUMP','JUMPI','JUMPDEST']: CLS[o]='jump'
for o in ['MLOAD','MSTORE','MSTORE8']: CLS[o]='mem_rw'
for o in ['MCOPY','CALLDATACOPY','CODECOPY','RETURNDATACOPY','EXTCODECOPY']: CLS[o]='copy'
for o in ['KECCAK256','SHA3']: CLS[o]='keccak'
for o in ['CALLDATALOAD','CALLDATASIZE','CODESIZE','RETURNDATASIZE','CALLER','ADDRESS','GAS','MSIZE','CALLVALUE','ORIGIN','TIMESTAMP','NUMBER','SELFBALANCE','BALANCE','EXTCODESIZE','EXTCODEHASH','CHAINID','BASEFEE','GASPRICE','PREVRANDAO','COINBASE','GASLIMIT','BLOBBASEFEE','BLOBHASH','BLOCKHASH']: CLS[o]='env'
for o in ['SLOAD','SSTORE','TLOAD','TSTORE']: CLS[o]='storage'
for o in ['CALL','STATICCALL','DELEGATECALL','CALLCODE','CREATE','CREATE2']: CLS[o]='call'
for o in ['LOG0','LOG1','LOG2','LOG3','LOG4']: CLS[o]='log'
for o in ['RETURN','REVERT','STOP','INVALID','SELFDESTRUCT']: CLS[o]='halt'
# frame tracking
stack=[0]            # call indexes; frame 0 root
nextcall=1
prevdepth=1
per=collections.defaultdict(lambda: collections.defaultdict(lambda:[0,0]))   # frame -> key -> [count,gas]
opc=collections.defaultdict(lambda:collections.defaultdict(lambda:[0,0]))    # frame -> op -> [count,gas]
exp=collections.defaultdict(int)  # frame -> expansion gas on MLOAD/MSTORE
steps=0
buf=b''
last_op_call=False
def feed(chunk_matches):
    global stack,nextcall,prevdepth,steps,last_op_call
    for m in chunk_matches:
        op=m[2].decode(); gas=int(m[3]); cost=int(m[4]); d=int(m[5])
        if d>prevdepth:      # entered a call
            stack.append(nextcall); nextcall+=1
        elif d<prevdepth:
            for _ in range(prevdepth-d): stack.pop()
        prevdepth=d
        f=stack[-1]
        c=CLS.get(op,'other')
        if c=='call':
            cost=0   # the callee is counted in its own frame; the call's own overhead is not separable here
        per[f][c][0]+=1; per[f][c][1]+=cost
        o=opc[f][op]; o[0]+=1; o[1]+=cost
        if op in('MLOAD','MSTORE','MSTORE8'): exp[f]+=cost-3
        steps+=1
carry=b''
while True:
    chunk=sys.stdin.buffer.read(1<<22)
    if not chunk: break
    data=carry+chunk
    # keep the last 200 bytes for a split entry
    cut=max(0,len(data)-200)
    last=0
    ms=[]
    for m in pat.finditer(data):
        if m.end()>cut and m.end()>=len(data)-0: pass
        ms.append(m); last=m.end()
    # only consume matches fully inside data[:cut+...]; simple: consume all, carry from last match end
    feed(ms)
    carry=data[last:]
out={'steps':steps,'frames':{}}
for f in per:
    out['frames'][f]={'name':names[f] if f<len(names) else '?','sel':calls[f][5] if f<len(calls) else '', 'cls':{k:v for k,v in per[f].items()},'mem_expansion_mload_mstore':exp[f],'ops':{k:v for k,v in opc[f].items()}}
json.dump(out,open(sys.argv[2],'w'))
print('steps',steps,'frames',len(per))
