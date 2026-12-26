const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createBridge}=require('../index.cjs')
const {chooseMacSong,localizedMacSong}=require('../match.cjs')
const one={pid:'AAAAAAAAAAAAAAAA',state:'playing',title:'示例',artist:'歌手',album:'音乐',durationMs:200000,positionMs:3000}
const two={...one,pid:'BBBBBBBBBBBBBBBB',title:'示例二'}
test('one status flight, compact response retains track data',async()=>{
    let calls=0
    const b=createBridge(async a=>{calls++;return a.knownPid?{pid:one.pid,state:'paused',positionMs:3100}:one})
    const read=()=>b.request({op:'status',force:true})
    await Promise.all([read(),read(),read()])
    assert.equal(calls,1)
    assert.deepEqual(await read(),{...one,state:'paused',positionMs:3100})
    b.close()
    await assert.rejects(read())
})
test('stalls invalidate pending writes and only a fresh status can restore the connection',async()=>{
    let now=1
    const events=[]
    const b=createBridge(async a=>{
        events.push(a.op)
        if(events.length===1)throw Object.assign(Error('timeout'),{code:'MUSIC_TIMEOUT'})
        return two
    },()=>now)
    const requests=await Promise.allSettled([b.request({op:'status'}),b.request({op:'next',pid:one.pid})])
    assert.deepEqual(requests.map(r=>r.status),['rejected','rejected'])
    await assert.rejects(b.request({op:'status'}))
    now+=3000
    await assert.rejects(b.request({op:'next',pid:one.pid}))
    assert.equal((await b.request({op:'status'})).pid,two.pid)
    assert.deepEqual(events,['status','status'])
})
test('local search paginates from one library read, rejects invalid RPC data',async()=>{
    let n=0
    const b=createBridge(async a=>{n++;assert.equal(a.op,'library');return [one,two]})
    const page=await b.request({op:'search',query:'歌手 示',offset:1,limit:1})
    assert.equal(page.items[0].pid,two.pid)
    assert.equal((await b.request({op:'track',pid:one.pid})).title,one.title)
    for(const a of [{op:'play',pid:'bad'},{op:'seek',pid:one.pid,seconds:Infinity},{op:'exec',pid:one.pid},{op:'queue',pid:one.pid,action:'dedupe'}])await assert.rejects(b.request(a))
    assert.equal(n,1)
})
test('queue write rechecks current identity before touching AX',async()=>{
    const b=createBridge(async()=>two,Date.now,()=>assert.fail('unexpected AX'))
    const result=await b.request({op:'queue',action:'open',pid:one.pid})
    assert.equal(result.error,'changed')
})
const hit={id:'a',title:'示例',artists:[{name:'歌手'}],album:{name:'音樂'},durationMs:201000}
test('subtitle credits and Chinese variants match, distinct versions and ambiguous results do not',()=>{
    assert.equal(chooseMacSong({...one,title:'示例（电视剧主题曲）'},[hit]).id,'a')
    assert.equal(chooseMacSong(one,[{...hit,title:'示例 (Live)'}]),null)
    assert.equal(chooseMacSong(one,[{...hit,durationMs:203000}]),null)
    assert.equal(chooseMacSong(one,[hit,{...hit,id:'b'}]),null)
})
test('translated titles require two consistent first results and a close duration',()=>{
    const a={...hit,title:'Sample',durationMs:200010,data:{resourceType:'songs'}}
    assert.equal(localizedMacSong(one,[a],[a]).id,'a')
    assert.equal(localizedMacSong(one,[a],[{...a,id:'b'}]),null)
    assert.equal(localizedMacSong(one,[a,a],[a]),null)
})
test('queue rows find their library track, and unknown ones do not reread the library every time',async()=>{
    let n=0,now=1
    const b=createBridge(async()=>{n++;return [one,two,{...one,pid:'CCCCCCCCCCCCCCCC'}]},()=>now)
    const by='歌手 — 音乐',items=[{title:'示例二',by},{title:'示例',by},{title:'示例',by:'别人 — 音乐'}]
    const ids=async()=>(await b.request({op:'rows',items})).map(t=>t?.pid||null)
    assert.deepEqual(await ids(),[two.pid,one.pid,null])
    assert.deepEqual(await ids(),[two.pid,one.pid,null])
    assert.equal(n,1)
    now+=61000
    await ids()
    assert.equal(n,2)
    assert.deepEqual(await b.request({op:'rows'}),[])
})
