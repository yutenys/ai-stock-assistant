'use strict';
const fs=require('node:fs');
const crypto=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const repo='CryUshio/ashare-market-base',rev='7943d4c4460117f7e6e933384e286b5e52c88afa';
const dir='cache/multiyear';
async function download(row){
  const dest=dir+'/'+row.path.slice(5).replaceAll('/','-');
  const hash=async f=>{
    const h=crypto.createHash('sha256');
    for await(const buf of fs.createReadStream(f))h.update(buf);
    return h.digest('hex');
  };
  if(!row.lfs?.oid)throw Error('Missing file checksum');
  if(fs.existsSync(dest)&&await hash(dest)===row.lfs.oid)return;
  for(let i=0;i<5;i++){
    const tmp=dest+'.part',offset=fs.existsSync(tmp)?fs.statSync(tmp).size:0;
    try{
      if(offset<row.size){
        const response=await fetch('https://huggingface.co/datasets/'+repo+'/resolve/'+rev+'/'+row.path,
          {headers:offset?{Range:'bytes='+offset+'-'}:{}});
        if(!response.ok||offset&&response.headers.get('content-range')?.startsWith('bytes '+offset+'-')!==true)
          throw Error('HTTP '+response.status);
        await pipeline(response.body,fs.createWriteStream(tmp,{flags:offset?'a':'w'}));
      }
      if(await hash(tmp)!==row.lfs.oid)throw Error('checksum mismatch: '+tmp);
      fs.renameSync(tmp,dest);
      console.log(dest,row.size);
      return;
    }catch(e){console.error(row.path,offset,e.message);if(i===4)throw e;}
  }
}
async function run(){
  fs.mkdirSync(dir,{recursive:true});
  const list=async sub=>(await fetch('https://huggingface.co/api/datasets/'+repo+'/tree/'+rev+'/base'+sub)).json();
  const rows=await list('');
  for(const name of ['stock_basic','index_daily','adj_factor','fundamentals','daily','valuation']){
    await download(rows.find(r=>r.path==='base/'+name+'.parquet'));
  }
  for(const y of [2024,2025,2026])await download((await list('/lhb/'+y)).find(r=>r.path.endsWith('/detail.parquet')));
}
run().catch(err=>{console.error(err.message);process.exitCode=1});
