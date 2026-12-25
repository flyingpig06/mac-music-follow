const {execFileSync}=require('node:child_process')
const fs=require('node:fs'),crypto=require('node:crypto')
const {id,version}=require('./mod.json')
process.chdir(__dirname)
const files=['README.md','LICENSE','mod.json','preview.png','client.mjs','index.cjs','artwork.cjs','music.js','queue.cjs','match.cjs',
    ...['t2cn.cjs','LICENSE-opencc-js','Apache-2.0.txt','THIRD_PARTY_LICENSES.md'].map(f=>'vendor/'+f)]
const src=['src/macFollow.test.ts','build.cjs','pack.cjs','src/queue.m','src/queue-fixture.m','src/queue.test.cjs','src/bridge.test.cjs']
for(const [suffix,items] of [['',['musicqueue.node']],['-source',src]]){
    const name=id+'-'+version+suffix+'.zip'
    const bytes=execFileSync('/usr/bin/zip',['-q','-X','-',...files,...items],{maxBuffer:10*1024*1024,env:{...process.env,COPYFILE_DISABLE:'1'}})
    fs.writeFileSync('../'+name,bytes)
    console.log(crypto.createHash('sha256').update(bytes).digest('hex')+'  '+name)
}
