const {execFile}=require('node:child_process')
const path=require('node:path')
// Bound both the child lifetime and the caller's wait. A lost exit callback
// must never keep the command chain pending. Only terminate our own osascript.
function budget(op){
    if(op==='status')return 1600
    if(['play','playlist','next','previous','wait'].includes(op))return 7500
    if(['library','lists'].includes(op))return 6000
    return 2400
}
const unavailable=()=>Object.assign(Error('「音乐」暂时无响应，正在等待恢复。请稍后重试。'),{code:'MUSIC_TIMEOUT'})
function music(args){
    return new Promise((resolve,reject)=>{
        const ms=budget(args.op)
        const timer=setTimeout(()=>reject(unavailable()),ms+100)
        try{
            execFile('/usr/bin/osascript',['-l','JavaScript',path.join(__dirname,'music.js'),JSON.stringify(args)],
                {timeout:ms,killSignal:'SIGKILL',maxBuffer:32*1024*1024},(err,data)=>{
                    clearTimeout(timer)
                    if(err)return reject(err.killed?unavailable():err)
                    try{resolve(JSON.parse(data))}catch(e){reject(e)}
                })
        }catch(e){clearTimeout(timer);reject(e)}
    })
}

const {macBaseTitle,chooseMacSong,localizedMacSong}=require('./match.cjs')
const createQueue=require('./queue.cjs')
const validId=value=>typeof value==='string'&&/^[a-f0-9]{16}$/i.test(value)
const key=s=>String(s||'').normalize('NFKC').toLowerCase().trim()
function createBridge(transport=music,now=Date.now,native){
    let current=null,serial=Promise.resolve(),epoch=0,closed=false
    let retryAt=0,failures=0,poll,stamp=-Infinity,lib,libraryAt=0
    const run=async args=>{
        if(closed||retryAt&&(args.op!=='status'||now()<retryAt))throw unavailable()
        try{
            const row=await transport(args)
            if(args.op==='status'&&(row.pid||['stopped','closed'].includes(row.state)))failures=retryAt=0
            if(row.stale)throw Error('曲目已变化，请重试。')
            if(!['library','lists'].includes(args.op)&&!row.error){
                stamp=now()
                current=validId(row.pid)?{...(current?.pid===row.pid?current:{}),...row}:null
                if(current)return current
            }
            return row
        }catch(e){
            if(e.code==='MUSIC_TIMEOUT'){
                retryAt=now()+Math.min(8000,2000*2**Math.min(2,failures++))
                epoch++
            }
            if(/-1743|not authorized|不允许发送/i.test(e.message))throw Error('请在系统设置 → 隐私与安全性 → 自动化中允许 Folia 控制「音乐」。')
            throw e
        }
    }
    function schedule(cb,write=false){
        const ticket=epoch,start=now()
        const result=serial.then(()=>{
            if(closed||write&&(epoch!==ticket||now()-start>3000))throw unavailable()
            return cb()
        })
        serial=result.catch(()=>{})
        return result
    }
    function status(force=false){
        if(poll)return poll
        const task=schedule(()=>!force&&current&&!retryAt&&now()-stamp<600?current:run({op:'status',knownPid:current?.pid}))
        poll=task
        const finish=()=>{if(poll===task)poll=null}
        task.then(finish,finish)
        return task
    }
    const queue=createQueue(()=>current&&!closed&&!retryAt?{pid:current.pid,follow:true}:null,
        (pid,deadlineMs,wait)=>run(wait?{op:'wait',pid}:{op:'next',pid,deadlineMs}),native)
    async function library(){
        if(!lib||now()-libraryAt>60000){
            lib=(await run({op:'library'})).filter(s=>validId(s.pid))
            libraryAt=now()
        }
        return lib
    }
    // Up Next only shows text. Find the library track behind each row, so a row
    // and the song it becomes are the same song to Folia.
    async function identify(items){
        const rows=(Array.isArray(items)?items:[]).slice(0,300)
        const label=(title,by)=>title+'\n'+by
        const index=tracks=>{
            const found=new Map()
            for(const t of tracks){
                const id=label(t.title,[t.artist,t.album].filter(Boolean).join(' — '))
                if(!found.has(id))found.set(id,t)
            }
            return found
        }
        const lookup=found=>rows.map(x=>found.get(label(x?.title,x?.by))||null)
        const cached=lib&&lookup(index(lib))
        // Reading the whole library takes a moment. Songs missing from it are rare.
        return cached&&(cached.every(Boolean)||now()-libraryAt<60000)?cached:lookup(index(await library()))
    }
    async function request(a){
        if(closed||!a||typeof a.op!=='string')throw Error('请求不可用')
        const {op,pid}=a
        if(op==='status')return status(a.force===true)
        if(op==='lists')return schedule(()=>run({op}))
        if(op==='search'){
            const terms=key(a.query).split(/\s+/).filter(Boolean)
            if(!terms.length)return {items:[],hasMore:false}
            return schedule(async()=>{
                const all=(await library()).filter(t=>{
                    const text=key([t.title,t.artist,t.album].join(' '))
                    return terms.every(k=>text.includes(k))
                })
                const start=Math.max(0,a.offset|0),end=start+Math.min(100,Math.max(1,a.limit|0))
                return {items:all.slice(start,end),total:all.length,hasMore:end<all.length,nextOffset:end}
            })
        }
        if(op==='rows')return schedule(()=>identify(a.items))
        if(!validId(pid))throw Error('无效曲目或列表')
        if(op==='track')return schedule(async()=>current?.pid===pid?current:(await library()).find(t=>t.pid===pid)||null)
        if(op==='art')return current?.pid===pid?require('./artwork.cjs')(pid):null
        poll=null
        if(op==='queue'){
            if(!['open','read','probe','advance','top','play'].includes(a.action))throw Error('无效操作')
            const write=['open','play','top'].includes(a.action)
            const task=async()=>{
                if(write&&(await run({op:'status'})).pid!==pid)return {error:'changed'}
                if(closed||retryAt)return {error:'unresponsive'}
                return queue({pid,op:a.action,version:a.version,offset:a.offset})
            }
            // Passive AX reads must not block transport polling.
            return write?schedule(task,true):task()
        }
        if(!['playlist','play','pause','resume','seek','previous','next'].includes(op))throw Error('无效操作')
        if(op==='seek'&&!Number.isFinite(a.seconds))throw Error('无效进度')
        return schedule(()=>run(op==='playlist'?{op,id:pid}:{op,pid,seconds:Number.isFinite(a.seconds)?Math.max(0,a.seconds):0}),true)
    }
    return {request,close(){closed=true;epoch++;current=lib=null}}
}
module.exports=function activate(api){
    const bridge=createBridge()
    api.onDispose(bridge.close)
    api.rpc.handle('music',a=>{
        if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('此版本仅支持 Apple 芯片 Mac。')
        return bridge.request(a)
    })
    api.rpc.handle('baseTitle',title=>macBaseTitle(title))
    api.rpc.handle('match',(track,first,second=[])=>{
        const pick=chooseMacSong(track,first)||chooseMacSong(track,second)||localizedMacSong(track,first,second)
        return pick?.id||null
    })
}
module.exports.createBridge=createBridge
