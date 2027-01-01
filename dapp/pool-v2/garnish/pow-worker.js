// One grind thread (grind.mjs): nonces k, k+stride, ... With `chunk` it searches that many at a time and posts { tries } after each.
self.onmessage=async({data:{mod,s,bits,k,stride,chunk}})=>{
 try{
  const e=(await WebAssembly.instantiate(mod)).exports;
  new Uint8Array(e.memory.buffer,e.seed(),32).set(s);
  if(!chunk){postMessage(e.grind(bits,BigInt(k),BigInt(stride),1n<<40n));return}
  const c=BigInt(chunk),st=BigInt(stride),MAX=0xffffffffffffffffn;
  for(let j=0n;j<(1n<<40n);j+=c){
   const n=e.grind(bits,BigInt(k)+j*st,st,c);
   if(n>=0n&&n!==MAX){postMessage(n);return} // no hit: u64 max, which reaches JS as -1n
   postMessage({tries:chunk});
  }
  postMessage(MAX);
 }catch(err){postMessage(String(err))}
}
