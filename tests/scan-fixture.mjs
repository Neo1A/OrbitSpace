// Create a fresh deterministic tree. Never reuse an existing directory.
import { mkdirSync,writeFileSync,linkSync } from 'node:fs'
import { join,resolve } from 'node:path'
const [name,scale='10000',layout='mixed']=process.argv.slice(2)
const count=Number(scale)
if(!name || ![10000,100000,500000,1000000].includes(count) || !['mixed','wide'].includes(layout))
  throw new Error('node tests/scan-fixture.mjs NEW_DIR 10000|100000|500000|1000000 mixed|wide')
const root=resolve(name)
mkdirSync(root)
const anchor=join(root,'0000000.bin')
writeFileSync(anchor,Buffer.alloc(4097,42),{flag:'wx'})
let parent=root
if(layout==='mixed'){
  for(let level=0;level<32;level++){
    parent=join(parent,'d')
    mkdirSync(parent)
  }
}
for(let i=1;i<count;i++){
  if(layout==='mixed' && i%1000===0){
    parent=join(root,'组-'+String(i/1000).padStart(4,'0'))
    mkdirSync(parent)
  }
  const file=join(parent,String(i).padStart(7,'0')+(i%2?'.txt':'.bin'))
  if(layout==='mixed' && i%1200===0)linkSync(anchor,file)
  else writeFileSync(file, Buffer.alloc(i%97===0?4097:i%37,i%251),{flag:'wx'})
}
console.log(JSON.stringify({root,count,layout}))
