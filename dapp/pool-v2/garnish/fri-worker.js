let e,id;
self.onmessage=({data})=>{
 try{
  if(data.mod){
   id=data.id;
   e=new WebAssembly.Instance(data.mod,{env:{memory:data.mem}}).exports;
   e.__stack_pointer.value-=id*98304;
  }else{
   const [op,args,lo,hi]=data;
   if(op==='stripe')e.stripe(id-1,...args,lo,hi);
   else e[op](...args,lo,hi);
  }
  postMessage(null);
 }catch(err){postMessage(err.toString()+' '+err.stack)}
}
