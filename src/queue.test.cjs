const {test}=require('node:test')
const assert=require('node:assert/strict')
const one={pid:'AAAAAAAAAAAAAAAA',title:'One',artist:'A',album:'X',durationMs:100000,positionMs:97000,state:'playing'}
const two={...one,pid:'BBBBBBBBBBBBBBBB',title:'Two',positionMs:3900}
const fs=require('node:fs'),path=require('node:path')
const createQueue=require('../queue.cjs')
function queueFixture(titles=['One','Two','Three'],intercept=()=>{}){
    let active={pid:one.pid,follow:true}
    const events=[]
    const queue=createQueue(()=>active,async pid=>{events.push('next');assert.equal(pid,one.pid);return two},async json=>{
        const req=JSON.parse(json)
        events.push(req.op)
        const injected=intercept(req,titles)
        if(injected)return JSON.stringify(injected)
        // By default the list cannot take focus, which exercises the menu route.
        if(req.op==='jump'){events.pop();return '{"error":"unfocused"}'}
        if(req.op==='read'||req.op==='open')return JSON.stringify({
            count:titles.length+202,boundary:201,source:'Music',
            items:titles.map((title,i)=>({title,by:'artist',index:i+202}))
        })
        const i=req.index-202
        if(req.count!==202+titles.length||req.title!==titles[i])return '{"error":"changed"}'
        if(req.op==='top')titles.unshift(titles[i])
        if(req.op==='dedupe'){
            assert.equal(titles[req.head-202],titles[i]);titles.splice(i,1)
        }
        return '{"ok":true}'
    })
    const call=(op,version,offset)=>queue({op,version,offset,pid:one.pid})
    return {call,titles,events,set:value=>{active=value}}
}
test('Up Next coalesces concurrent reads, preserves duplicates and omits native row IDs',async()=>{
    const {call,events}=queueFixture(['B','B','C'])
    const [a,b]=await Promise.all([call('open'),call('read')])
    assert.deepEqual(a,b)
    assert.deepEqual(events,['open'])
    assert.deepEqual(a.items.map(x=>x.title),['B','B','C'])
    assert(!('index' in a.items[0]))
})
test('only an active native follow session can operate on the displayed queue',async()=>{
    const {call,events,set}=queueFixture()
    const {version}=await call('read')
    for(const op of ['remove','delete','dedupe','check','next'])assert.equal((await call(op,version,0)).error,'changed')
    for(const i of [-1,3,0.2,'1'])assert.equal((await call('top',version,i)).error,'changed')
    set({pid:one.pid,follow:false})
    assert.equal((await call('play',version,0)).error,'changed')
    set({pid:two.pid,follow:true})
    assert.equal((await call('top',version,1)).error,'changed')
    assert.deepEqual(events,['read'])
})
test('a changed Music order rejects the old click before advancing',async()=>{
    const {call,titles,events}=queueFixture()
    const {version}=await call('read')
    titles.reverse()
    assert.equal((await call('play',version,0)).error,'changed')
    const fresh=await call('read')
    assert.notEqual(fresh.version,version)
    assert.equal((await call('top',version,1)).error,'changed')
    assert.deepEqual(events,['read','check','read'])
})
test('Play Next with a priority copy moves one occurrence and preserves the others',async()=>{
    const {call,events,titles}=queueFixture(['A','B','C','B','D'])
    const {version}=await call('read')
    const result=await call('top',version,3)
    assert.deepEqual(titles,['B','A','B','C','D'])
    assert.deepEqual(result.items.map(i=>i.title),titles)
    assert.deepEqual(events,['read','top','read','dedupe','read'])
    assert.deepEqual(await call('play',result.version,0),{switching:true})
    assert.deepEqual(events.slice(-2),['check','next'])
})
test('natural queue changes during insertion prevent cleanup and playback',async()=>{
    const {call,events}=queueFixture(undefined,(req,titles)=>{
        if(req.op==='top'){titles.unshift('Two');titles[2]='Other';return {ok:true}}
    })
    const {version}=await call('read')
    assert.equal((await call('play',version,1)).error,'unconfirmed')
    assert.deepEqual(events,['read','top','read'])
})
test('read retries a transient update but never issues two playback commands',async()=>{
    let busy=true
    const {call,events}=queueFixture(undefined,req=>{
        if(req.op==='read'&&busy){busy=false;return {error:'busy'}}
    })
    const {version}=await call('open')
    assert.deepEqual(await call('play',version,1),{switching:true})
    assert.deepEqual(events,['open','top','read','read','dedupe','read','check','next'])
})
test('no autoplay on permission loss, failure or stale session',async()=>{
    const {call,events}=queueFixture(undefined,req=>req.op==='open'?{error:'permission'}:null)
    assert.equal((await call('open')).error,'permission')
    assert.equal((await call('play',undefined,0)).error,'changed')
    assert.deepEqual(events,['open'])
})
const ordered5={version:'old',source:'Library',previous:'Earlier',items:[
    {title:'Two',by:'A — X'},{title:'Three',by:'Other — Y'},{title:'Four',by:'Artist — Z'}]}
test('native sequential read returns only the new tail and rebuilds native indices for commands',async()=>{
    let active={...one,follow:true}
    const calls=[]
    const handle=createQueue(()=>active,async()=>({pid:'next'}),async json=>{
        const req=JSON.parse(json);calls.push(req)
        if(req.op==='advance')return JSON.stringify({advanced:true,count:7,boundary:3,source:'Library',previous:'One',
            samples:[{...ordered5.items[1],index:4},{...ordered5.items[2],index:5},{title:'Five',by:'Other — Y',index:6}]})
        if(req.op==='check')return '{"ok":true}'
        return JSON.stringify({...ordered5,count:6,boundary:2,items:ordered5.items.map((s,i)=>({...s,index:i+3}))})
    })
    const old=await handle({pid:one.pid,op:'open'})
    active={...two,follow:true}
    const shift=await handle({pid:two.pid,op:'advance',version:old.version})
    assert.equal(shift.tail.title,'Five')
    assert.equal(shift.items,undefined)
    assert.equal((await handle({pid:two.pid,op:'play',version:old.version,offset:0})).error,'changed')
    await handle({pid:two.pid,op:'play',version:shift.version,offset:0})
    assert.equal(calls[2].index,4)
    assert.equal(calls[2].title,'Three')
    assert.deepEqual(calls.map(c=>c.op),['open','advance','check'])
})
test('unexpected native head during advance falls back to actual queue without any playback command',async()=>{
    let active={...one,follow:true}
    const calls=[]
    const handle=createQueue(()=>active,()=>assert.fail(),async json=>{
        const req=JSON.parse(json);calls.push(req.op)
        if(req.op==='advance')return JSON.stringify({advanced:true,count:6,boundary:2,source:'Library',samples:[{title:'Other',index:3}]})
        const items=active.pid===one.pid?ordered5.items:[{title:'Other',by:'Artist'}]
        return JSON.stringify({...ordered5,count:items.length+3,boundary:2,items:items.map((s,i)=>({...s,index:i+3}))})
    })
    const old=await handle({pid:one.pid,op:'open'})
    active={...two,follow:true}
    const updated=await handle({pid:two.pid,op:'advance',version:old.version})
    assert.equal(updated.items[0].title,'Other')
    assert.deepEqual(calls,['open','advance','read'])
})

test('macOS native queue guards with simulated AX objects',{skip:process.platform!=='darwin'},()=>{
    const {execFileSync}=require('node:child_process')
    const temp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'folia-queue-test-'))
    try{
        const exe=path.join(temp,'fixture')
        execFileSync('/usr/bin/clang',['-Wall','-O1','-fobjc-arc','-fobjc-arc-exceptions','-framework','Cocoa','-framework','ApplicationServices',path.join(__dirname,'queue-fixture.m'),'-o',exe])
        assert.match(execFileSync(exe,{encoding:'utf8'}),/PASS: native switch/)
    }finally{fs.rmSync(temp,{recursive:true,force:true})}
})

test('a lost passive queue read can be retried and its late result cannot replace the new snapshot',async()=>{
    let release,calls=0
    const data=title=>JSON.stringify({items:[{title,by:'artist',index:2}],count:3})
    const q=createQueue(()=>({...one,follow:true}),()=>assert.fail(),async request=>{
        assert.equal(JSON.parse(request).op,'read')
        if(!calls++)return new Promise(resolve=>{release=resolve})
        return data('fresh')
    },70)
    const read=()=>q({pid:one.pid,op:'read'})
    assert.equal((await read()).error,'timeout')
    const result=await read()
    assert.equal(result.items[0].title,'fresh')
    release(data('late'))
    await new Promise(resolve=>setImmediate(resolve))
    const top=await q({pid:one.pid,op:'top',version:result.version,offset:0})
    assert.equal(top.items[0].title,'fresh')
})
test('a queue row is played in place without the menu, and the key is never sent twice',async()=>{
    const run=async(jump,outcome)=>{
        const events=[]
        const queue=createQueue(()=>({pid:one.pid,follow:true}),async(pid,deadline,wait)=>{
            events.push(wait?'wait':'next')
            if(outcome instanceof Error)throw outcome
            return outcome
        },async json=>{
            const {op}=JSON.parse(json)
            events.push(op)
            return JSON.stringify(op==='jump'?jump:{count:3,boundary:0,source:'',items:['A','B'].map((title,i)=>({title,by:'x',index:i+1}))})
        })
        const {version}=await queue({op:'read',pid:one.pid})
        return {result:await queue({op:'play',pid:one.pid,version,offset:1}),events:events.slice(1)}
    }
    assert.deepEqual(await run({ok:true},two),{result:{switching:true},events:['jump','wait']})
    // Music may block while it loads a cloud track.
    assert.deepEqual(await run({ok:true},Error('timeout')),{result:{switching:true},events:['jump','wait']})
    assert.deepEqual(await run({ok:true},one),{result:{error:'notSwitched'},events:['jump','wait']})
    assert.deepEqual(await run({error:'changed'},two),{result:{error:'changed'},events:['jump']})
})
