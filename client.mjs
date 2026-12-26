// One session shared by the home and player surfaces. Only Music owns Up Next.
const label={'zh-CN':'Mac 音乐',en:'Music on Mac'}
// The host adds its own home page under the source's name. Keep ours distinct.
const pageLabel={'zh-CN':'音乐跟随',en:'Follow Music'}
const pidOf=s=>/^(follow|track)-[a-f0-9]{16}$/i.test(s?.id)?s.id.slice(s.id.indexOf('-')+1):null
const rowSong=(s,mode='track',coverUrl)=>({
    id:mode+'-'+s.pid,title:s.title,artists:[{id:'',name:s.artist||'未知艺人'}],
    album:{id:'',name:s.album||''},durationMs:s.durationMs,...(coverUrl?{coverUrl}:{})
})
const issues={
    closed:'请先打开「音乐」。',permission:'请在系统设置中允许 Folia 访问辅助功能，再点核对。',
    hidden:'待播清单已收起。',manualOpen:'请在「音乐」中展开待播清单，再点核对。',
    changed:'顺序已变化，请重新核对。',busy:'「音乐」正在更新，请稍后核对。',ambiguous:'存在重复曲目，请在「音乐」中操作。',
    timeout:'读取超时，请稍后核对。',skipTimeout:'未执行切歌，请核对当前顺序。',menuTimeout:'未等到菜单，请稍后重试。',
    menu:'无法读取操作菜单。',offscreen:'无法定位这首歌，请在「音乐」中把它滚动到可见位置后重试。',unavailableAction:'「音乐」暂不支持该操作。',
    notSwitched:'「音乐」没有切换，请稍后再试。',
    unconfirmed:'操作结果未知，请核对后再操作。',unresponsive:'「音乐」未响应，请核对后再操作。'
}
export default function activate(folium){
    const rpc=(op,data={})=>folium.rpc.call('music',{op,...data})
    const updates=new Set(),pendingLyrics=new Map()
    const notify=()=>updates.forEach(render=>render())
    const error=e=>folium.ui.toast(e.message||String(e),{type:'error'})
    let disposed=false,following=false,epoch=0,current=null,bound=null,cover='',message=''
    let beat=null,nextAttempt=0,syncing=null,handoff=null,queue=null,queuePid=null,queueTime=0,busy=false,writing=false,issue='',locked=false
    let restore=false,restoring=false,lyrics=false,ax=false,settingsChanges=0,notice='',point=false
    let mirror=false,mirrored=[],offered=null,mirroring=false,mirroredView=null,applied=null,moving=false,refs=new Map(),flight=null
    const settings=Promise.all(['lyrics','queue','restore','mirror'].map(k=>folium.storage.get(k))).then(([l,q,r,m])=>{
        if(!disposed&&!settingsChanges){lyrics=l===true;ax=q===true;restore=r===true;mirror=ax&&m===true;notify()}
    }).catch(()=>{})
    async function getLyrics(song){
        await settings
        if(!lyrics||disposed)return null
        if(pendingLyrics.has(song.id))return pendingLyrics.get(song.id)
        const job=(async()=>{
            const track={title:song.title,artist:song.artists.map(a=>a.name).join('、'),album:song.album?.name,durationMs:song.durationMs}
            const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000)
            const live=()=>lyrics&&!disposed&&!controller.signal.aborted
            async function search(query){
                if(!live())return []
                const page=await folium.omni.searchSongs(query,{providerId:'appleMusic',limit:25,signal:controller.signal})
                return page.items.filter(s=>s.source==='appleMusic'&&s.id&&s.ref).map(s=>({
                    id:s.id,title:s.title,artists:s.artist.split(' / ').map(name=>({name})),album:{name:s.album||''},
                    durationMs:folium.omni.describeSong(s)?.durationMs,data:{resourceType:'songs'},song:s
                }))
            }
            try{
                const first=await search(track.title+' '+track.artist)
                const match=second=>folium.rpc.call('match',track,first,second)
                let id=await match([]),second=[]
                if(!id&&live()){
                    const title=await folium.rpc.call('baseTitle',track.title)
                    if(track.album||title!==track.title)second=await search((title+' '+track.artist+' '+track.album).trim())
                    id=await match(second)
                }
                const target=[...first,...second].find(item=>item.id===id)
                if(!target||!live())return null
                const result=await folium.omni.getLyrics(target.song,{signal:controller.signal})
                if(!live()||!result.lines?.length)return null
                const text=JSON.stringify({format:'folia-lyricdata',version:1,lyrics:{
                    lines:result.lines,isWordByWord:result.isWordByWord,title:track.title,artist:track.artist}})
                return {main:{format:'folia',text}}
            }catch{return null}finally{clearTimeout(timer)}
        })().finally(()=>pendingLyrics.delete(song.id))
        pendingLyrics.set(song.id,job)
        return job
    }
    function stop(){
        nextAttempt=0;restoring=false;following=false;epoch++;bound=null;current=null;cover='';message='';point=false
        queue=queuePid=null;issue='';locked=false;mirrored=[];mirroredView=applied=null;notify()
    }
    function read(...args){
        const job=readNow(...args)
        // Remember only a call that really started, for a click that has to wait for it.
        if(busy&&!flight)flight=job.finally(()=>{flight=null})
        return job
    }
    async function readNow(action='probe',offset,manual=false){
        if(busy||!ax||!following||!current||disposed||locked&&!manual)return
        const pid=current.pid,token=epoch,prior=queue,write=['top','play'].includes(action)
        if(write&&(!prior||queuePid!==pid||issue))return
        busy=true;writing=write||action==='open';notify()
        try{
            const result=await rpc('queue',{pid,action,version:prior?.version,offset})
            if(epoch!==token||!ax||pid!==current?.pid)return
            issue=result.error||''
            locked=['unconfirmed','unresponsive','skipTimeout'].includes(issue)||locked&&!!issue
            if(result.advanced&&prior){
                queue={...result,items:[...prior.items.slice(1),...(result.tail?[result.tail]:[])]}
                queuePid=pid
            }else if(result.items||result.verified){
                const view=result.verified||result
                if(view.version!==prior?.version)queue=view
                queuePid=pid
            }
            if(result.switching){queuePid=null;queueTime=0;void sync()}
            else queueTime=Date.now()
        }catch{
            if(token===epoch){issue=write?'unconfirmed':'unavailable';locked||=write;queueTime=Date.now()}
        }finally{busy=writing=false;notify();void mirrorQueue()}
    }
    // Optional: show Up Next as Folia's own play queue. Music stays in charge,
    // so an edit made to that queue in Folia is replaced at the next check.
    async function mirrorQueue(){
        const view=queue,token=epoch
        const live=()=>mirror&&ax&&following&&!disposed&&token===epoch&&queue===view&&!!current&&queuePid===current.pid
        if(mirroring||moving||handoff||point||issue||!live()||pidOf(bound)!==current.pid)return
        mirroring=true
        try{
            if(mirroredView?.view!==view||mirroredView.pid!==current.pid){
                const pid=current.pid
                const tracks=await rpc('rows',{items:view.items})
                if(!live()||pid!==current.pid)return
                const seen=new Map()
                const entry=(id,item,step,row)=>({id,item:{...item,id},step,row})
                const list=view.items.map((row,i)=>{
                    const t=tracks[i]
                    if(t)return entry('follow-'+t.pid,rowSong(t,'follow'),i,row)
                    // Not in the library: a stable stand-in for this title and its turn.
                    const name=row.title+'\n'+row.by,turn=(seen.get(name)||0)+1
                    seen.set(name,turn)
                    const [artist,...album]=row.by.split(' — ')
                    return entry('next-'+turn+'-'+encodeURIComponent(name).slice(0,400),{title:row.title,
                        artists:[{id:'',name:artist||'未知艺人'}],album:{id:'',name:album.join(' — ')},durationMs:0},i,row)
                })
                const head=[entry('follow-'+pid,rowSong(current,'follow',cover),'current')]
                // Folia's previous button needs a row to step back to. Without one it
                // would wrap around to the last song when the queue repeats.
                const before=view.previous&&view.previous!==current.title?view.previous:'回到上一首'
                head.unshift(entry('previous-'+encodeURIComponent(before).slice(0,400),{title:before,
                    artists:[{id:'',name:'上一首'}],album:{id:'',name:''},durationMs:0},'previous'))
                mirroredView={view,pid};mirrored=[...head,...list]
            }
            const list=mirrored,host=folium.playback.getQueue({offset:0,limit:500})
            const ids=host.items.map(x=>x.song.source===handle.id?x.song.id:'')
            if(ids.length===list.length&&list.every((x,i)=>x.id===ids[i])){applied=list;return}
            // Folia's own "play next" moved one row behind the current song. Ask Music
            // for the same. Any other edit is replaced by the order Music really has.
            const slot=list.findIndex(x=>x.step===0),from=list.findIndex((x,i)=>i>slot&&x.id===ids[slot])
            if(applied===list&&slot>0&&from>0&&ids.length===list.length&&
                list.filter((_,i)=>i!==from).every((x,i)=>x.id===ids[i<slot?i:i+1])){
                applied=null;moving=true
                Promise.resolve(flight).then(async()=>{
                    if(!live())return
                    await read('top',list[from].step)
                    if(following&&issue)error(Error(issues[issue]||'插播没有完成，请稍后再试。'))
                }).finally(()=>{moving=false;void mirrorQueue()})
                return
            }
            const missing=[...new Map(list.filter(x=>!refs.has(x.id)).map(x=>[x.id,x.item])).values()]
            if(missing.length){
                offered=missing
                let cursor
                do{
                    const page=await folium.omni.searchSongs('up-next',{providerId:handle.id,limit:50,...(cursor?{cursor}:{})})
                    if(!live())return
                    for(const song of page.items)if(song.source===handle.id&&song.ref)refs.set(song.id,song)
                    cursor=page.nextCursor
                }while(cursor)
            }
            const songs=list.map(x=>refs.get(x.id))
            if(songs.some(x=>!x)||!live()||handoff||mirrored!==list)return
            const result=await folium.playback.replaceQueue(songs,{expectedVersion:folium.playback.getQueue({offset:0,limit:1}).version})
            // Every other refusal clears up by itself and is retried on a later tick.
            if(result.reason==='stale-ref')refs.clear()
            if(result.status==='replaced')applied=list
        }catch(e){console.warn('[MacMusic] queue mirror',e?.message||e)}
        finally{mirroring=false;offered=null}
    }
    // A song picked from the mirrored queue, or Folia's own previous and next.
    // Music makes the change. Folia then follows it like any other.
    async function pick(entry){
        const token=epoch,view=mirroredView?.view
        const live=()=>token===epoch&&following&&!disposed&&!!current
        const fail=code=>{throw Error(issues[code]||'暂时无法切换，请稍后再试。')}
        // Neighbours need no list. Right after a change it is still being read.
        const now=mirrored.findIndex(x=>x.id==='follow-'+current?.pid),at=mirrored.indexOf(entry)
        if(at===now)return current?.state==='paused'?control('resume'):undefined
        if(entry.step==='previous'||now>=0&&at===now-1)return control('previous')
        if(now>=0&&at===now+1)return control('next')
        if(writing)return
        if(flight)await flight
        if(live()&&queuePid!==current.pid)await read('advance')
        if(!live())return
        if(issue)fail(issue)
        // The list may have moved on since the click. Find the same song in it.
        const offset=queue===view?entry.step:queue?.items.findIndex(x=>x.title===entry.row?.title&&x.by===entry.row.by)
        if(!Number.isInteger(offset)||offset<0)throw Error('这首歌已不在「音乐」的待播清单里。')
        await read('play',offset)
        if(live()&&issue)fail(issue)
    }
    function checkQueue(){
        if(!ax||busy||locked||!current||!following||Date.now()-queueTime<5000)return
        if(queuePid!==current.pid||updates.size)void read(queue&&queuePid!==current.pid?'advance':'probe')
    }
    // The host draws lyrics from the position it is told, taken as that of this very
    // moment. Reading Music takes a while, so run on from the last reading instead:
    // a late one would hold the lyrics still and then make them jump.
    function sample(row){
        const at=Number.isFinite(row.at)?row.at:Date.now(),raw=row.positionMs||0,playing=row.state==='playing'
        const last=beat?.pid===row.pid&&beat.playing&&playing?beat:null,elapsed=last?at-last.at:0
        if(elapsed<0)return
        // Music says it is playing while it still waits for the network.
        const stuck=!!last&&(elapsed>200?Math.abs(raw-last.raw)<elapsed/4:last.stuck)
        let ms=raw
        if(last&&!stuck&&!last.stuck){
            // Even out the few milliseconds by which readings differ. More is a real move.
            const expected=last.ms+elapsed,off=raw-expected
            if(Math.abs(off)<150)ms=expected+off/4
        }
        beat={pid:row.pid,at,raw,ms,playing,stuck}
    }
    function position(){
        const ms=beat.ms+(beat.playing&&!beat.stuck?Math.min(2500,Math.max(0,Date.now()-beat.at)):0)
        return current.durationMs?Math.min(ms,current.durationMs):ms
    }
    // One reading a second keeps the position exact and notices a change made in Music.
    const due=()=>!current||beat?.pid!==current.pid||Date.now()-beat.at>900
    function accept(row){
        sample(row)
        if(row.pid!==current?.pid){queueTime=0;cover='';issue=locked?issue:''}
        current=row;message='';notify();checkQueue()
    }
    async function getSong(id){
        const pid=pidOf({id})
        if(!pid)return null
        const s=current?.pid===pid?current:await rpc('track',{pid})
        if(!s)return null
        const image=await rpc('art',{pid}).catch(()=>null)
        if(current?.pid===pid&&image){cover=image;notify()}
        return rowSong(s,id.startsWith('follow-')?'follow':'track',image)
    }
    async function sync(){
        if(disposed||!following||point)return
        if(syncing)return syncing
        const token=epoch
        const live=()=>following&&token===epoch&&!disposed
        const job=(async()=>{
            try{
                const s=await rpc('status',{force:true})
                if(!live())return
                if(!s.pid){
                    message=s.state==='closed'?'请打开「音乐」，将自动重连。':'等待「音乐」播放歌曲…'
                    if(s.state!=='changing'){current=null;bound=null;cover='';queue=null;queuePid=null}
                    notify();return
                }
                if(restoring){
                    const state=folium.playback.getState()
                    if(state.song&&state.song.source!==handle.id){stop();return}
                    if(s.state!=='playing'){message='等待「音乐」开始播放…';notify();return}
                    restoring=false
                }
                accept(s)
                if(pidOf(bound)===s.pid||Date.now()<nextAttempt)return
                const id='follow-'+s.pid
                // Folium 2.0 resolveSongs requires a URL playback provider. Ask only
                // our own search capability for a host song ref, never a catalogue.
                const page=await folium.omni.searchSongs('now-playing',{providerId:handle.id,limit:1})
                if(!live())return
                const resolved=page.items.find(song=>song.source===handle.id&&song.id===id)
                if(!resolved?.ref)throw Error('请在「设置 → 音源」启用 Mac 音乐。')
                const fresh=await rpc('status',{force:true})
                if(!live()||fresh.pid!==s.pid)return
                handoff=id
                try{
                    if(!await folium.playback.playSong(resolved))throw Error('Folia 无法接入此曲目。')
                    if(live()&&pidOf(bound)!==s.pid)nextAttempt=Date.now()+5000
                }finally{handoff=null}
            }catch(e){if(live()){nextAttempt=Date.now()+3500;message=e.message||'等待「音乐」恢复…';notify()}}
        })()
        syncing=job
        try{await job}finally{if(syncing===job)syncing=null}
        void mirrorQueue()
    }
    folium.events.on('playback.beforePlay',event=>{
        const song=event.song
        if(!mirror||!following||disposed||handoff||point||song?.source!==handle.id)return
        const entry=mirrored.find(x=>x.id===song.id)
        if(!entry)return
        event.cancel()
        pick(entry).catch(error)
    })
    async function start(){
        if(!following){epoch++;following=true;message='正在连接「音乐」…';notify()}
        await sync()
    }
    async function control(op,seconds){
        const pid=pidOf(bound)
        if(!following||!pid||handoff||pid!==current?.pid||point)return
        const token=epoch
        const row=await rpc(op,{pid,seconds})
        if(token!==epoch)return
        if(row.pid===pid)accept(row)
        else await sync()
    }
    const player={
        async play(song,seconds){
            const pid=pidOf(song)
            if(!pid||disposed)throw Error('无效曲目')
            // Left in Folia's queue after following ended: an ordinary library song.
            if(song.id.startsWith('follow-')&&(following||handoff)){
                const s=await rpc('status',{force:true})
                if(disposed||s.pid!==pid||!following||handoff!==song.id)throw Error('请从「音乐跟随」页重新跟随。')
                bound=song;cover=song.coverUrl||cover;accept(s)
            }else{
                stop();point=true
                const token=epoch
                try{
                    const row=await rpc('play',{pid,seconds})
                    if(token!==epoch||disposed)return
                    if(row.pid!==pid)throw Error('「音乐」未能播放此曲目。')
                    bound=song;following=true;accept(row)
                    void rpc('art',{pid}).then(url=>{if(current?.pid===pid&&url){cover=url;notify()}}).catch(()=>{})
                }finally{point=false}
            }
        },
        pause:()=>control('pause'),resume:()=>control('resume'),seek:seconds=>control('seek',seconds),
        async getStatus(song){
            const same=following&&!!current&&pidOf(song)===current.pid
            if(same&&!point&&!handoff&&due())void sync()
            return {mediaId:same?song.id:'',positionMs:same?position():0,durationMs:song.durationMs||0,
                isPlaying:same&&current.state==='playing',ended:false}
        },
        isStatusForSong:(song,status)=>status.mediaId===song.id
    }
    const handle=folium.sources.register({id:'music',displayName:label,mark:{letter:'M',color:'#d54864'},
        capabilities:{
            'songs@1':{getSong},
            'search@1':{async searchSongs(query,limit=30,offset=0){
                if(query==='now-playing'&&following&&current&&!offset){
                    const item=await getSong('follow-'+current.pid)
                    return {items:item?[item]:[],hasMore:false}
                }
                if(query==='up-next'&&offered){
                    const end=offset+limit
                    return {items:offered.slice(offset,end),hasMore:end<offered.length,nextOffset:end}
                }
                const page=await rpc('search',{query,limit,offset})
                return {...page,items:page.items.map(s=>rowSong(s))}
            }},
            'playback.external@1':player,'lyrics@1':{getLyrics}
        }})
    folium.events.on('playback.songChanged',({song})=>{
        if(song&&song.source!==handle.id&&(following||point))stop()
    })
    // Restore only by explicit preference, and never replace another source.
    const restoreTimer=setTimeout(async()=>{
        await settings
        if(disposed||epoch||!restore)return
        const {song}=folium.playback.getState()
        if(song&&song.source!==handle.id)return
        restoring=true
        await start()
    },3000)
    const timer=setInterval(()=>{if(following){if(due()||pidOf(bound)!==current.pid)void sync();void mirrorQueue()}},1500)
    folium.onDispose(()=>{disposed=true;updates.clear();clearTimeout(restoreTimer);clearInterval(timer);stop()})

    function mount(container){
        const root=container.ownerDocument.createElement('section')
        container.append(root)
        const dom=(parent,tag,text='',css='')=>{
            const el=container.ownerDocument.createElement(tag)
            el.style.cssText=css;el.textContent=text;parent.append(el)
            return el
        }
        root.style.cssText='box-sizing:border-box;max-width:820px;max-height:100%;overflow:auto;margin:auto;padding:18px;color:inherit;font-size:14px;line-height:1.5'
        const flex='display:flex;align-items:center;gap:8px;'
        const dim='opacity:.7;font-size:12px;'
        const clip='overflow:hidden;white-space:nowrap;text-overflow:ellipsis;'
        const btn=(parent,title,fn,primary=false)=>{
            const b=dom(parent,'button',title,'border:0;cursor:pointer;border-radius:12px;padding:7px 12px;white-space:nowrap;font:inherit;'+
                (primary?'background:#bd3154;color:white':'background:color-mix(in srgb,currentColor 9%,transparent);color:inherit'))
            b.type='button'
            b.onclick=()=>Promise.resolve().then(fn).catch(error)
            return b
        }
        const header=dom(root,'div','',flex+'justify-content:space-between;flex-wrap:wrap')
        dom(header,'strong','音乐跟随','font-size:19px')
        const link=btn(header,'开始跟随',()=>following?stop():start(),true)
        const info=dom(root,'div','','font-size:12px;opacity:.78;margin:6px 0 14px')
        info.setAttribute('role','status')
        const now=dom(root,'div','',flex+'border-radius:16px;padding:12px;gap:14px;background:linear-gradient(100deg,#e34d7122,#a271ca13)')
        const image=dom(now,'img','','width:68px;height:68px;border-radius:11px;object-fit:cover')
        image.alt=''
        const meta=dom(now,'div','','min-width:0;flex:1')
        const title=dom(meta,'div','',clip+'font-weight:650;font-size:16px')
        const sub=dom(meta,'div','',clip+dim)
        const bar=dom(meta,'progress','','width:100%;height:5px;accent-color:#d3486b')
        bar.setAttribute('aria-label','播放进度')
        const controls=dom(root,'div','',flex+'margin:12px 0;flex-wrap:wrap')
        const prev=btn(controls,'上一首',()=>control('previous'))
        const toggle=btn(controls,'播放',()=>control(current?.state==='playing'?'pause':'resume'),true)
        const next=btn(controls,'下一首',()=>control('next'))
        const hint=dom(root,'div','',dim+clip)
        const playlists=dom(root,'div','',flex+'margin:14px 0;flex-wrap:wrap')
        const select=dom(playlists,'select','','min-width:100px;max-width:100%;flex:1;border:1px solid #8885;padding:7px;border-radius:10px;background:transparent;color:inherit')
        select.setAttribute('aria-label','资料库歌单')
        dom(select,'option','选取歌单').value=''
        btn(playlists,'读取歌单',async()=>{
            const lists=await rpc('lists')
            select.replaceChildren()
            for(const item of lists)dom(select,'option',item.name+' · '+item.count).value=item.id
            if(!lists.length)dom(select,'option','未找到歌单').value=''
        })
        btn(playlists,'播放歌单',async()=>{
            if(!select.value)return
            const token=epoch
            await rpc('playlist',{pid:select.value})
            if(epoch===token&&!disposed)await start()
        })
        function option(text,fn){
            const row=dom(root,'label','',flex+'cursor:pointer;padding:5px 0;font-size:13px')
            const c=dom(row,'input','','accent-color:#c8395d');c.type='checkbox'
            dom(row,'span',text)
            c.onchange=()=>{settingsChanges++;fn(c.checked);notify()}
            return c
        }
        const restoreBox=option('启动 Folia 时跟随正在播放的「音乐」',value=>{
            restore=value
            if(!value&&restoring)stop()
            folium.storage.set('restore',value).catch(error)
        })
        const lyricBox=option('通过内置 Apple Music 联网匹配歌词',value=>{
            lyrics=value;notice=value?'从下次载入歌曲开始，向 Apple Music 搜索歌名、艺人和专辑。':'已关闭联网匹配。'
            folium.storage.set('lyrics',value).catch(error)
        })
        const note=dom(root,'div','',dim)
        const axBox=option('同步待播清单（需要辅助功能权限）',value=>{
            ax=value
            if(!ax){queue=null;queuePid=null;issue='';queueTime=0;if(mirror){mirror=false;folium.storage.set('mirror',false).catch(error)}}
            else void read('read',undefined,true)
            folium.storage.set('queue',value).catch(error)
        })
        const mirrorBox=option('在 Folia 的播放列表里显示待播清单',value=>{
            mirror=value
            if(value&&!ax){ax=true;folium.storage.set('queue',true).catch(error)}
            notice=value?'跟随时会替换 Folia 的播放列表，以「音乐」的顺序为准。':'已停止同步 Folia 的播放列表。'
            folium.storage.set('mirror',value).catch(error)
            if(value){if(queue&&!issue)void mirrorQueue();else void read('read',undefined,true)}
        })
        const section=dom(root,'div','','margin-top:14px')
        const head=dom(section,'div','',flex+'flex-wrap:wrap')
        const count=dom(head,'strong','待播清单','flex:1')
        const verify=btn(head,'核对',()=>read('read',undefined,true))
        const expand=btn(head,'展开待播清单',()=>read('open',undefined,true))
        const status=dom(section,'div','',dim+'margin:8px 0')
        const rows=dom(section,'div')
        let shown=null
        function render(){
            link.textContent=following?'停止跟随':'开始跟随'
            info.textContent=message||(following?'正在跟随 · 播放与过渡由「音乐」处理':'先在 Mac「音乐」播放，再开始跟随。也可以直接播放歌单。')
            now.style.display=current?'flex':'none';controls.style.display=current?'flex':'none'
            image.hidden=!cover
            if(cover&&image.getAttribute('src')!==cover)image.src=cover
            if(!cover)image.removeAttribute('src')
            title.textContent=current?.title||''
            sub.textContent=[current?.artist,current?.album].filter(Boolean).join(' · ')
            bar.max=current?.durationMs||1;bar.value=current?.positionMs||0
            toggle.textContent=current?.state==='playing'?'暂停':'播放'
            const valid=current&&queuePid===current.pid&&!issue
            next.title=valid&&queue?.items.length?'下一首 · '+queue.items[0].title:'下一首'
            prev.title=valid&&queue?.previous?'上一首 · '+queue.previous:'上一首'
            hint.textContent=valid&&queue?.items.length?next.title:''
            for(const b of [prev,toggle,next])b.disabled=writing||!bound||pidOf(bound)!==current?.pid
            restoreBox.checked=restore;lyricBox.checked=lyrics;axBox.checked=ax;mirrorBox.checked=mirror;note.textContent=notice
            section.hidden=!ax
            expand.hidden=issue!=='hidden';verify.disabled=expand.disabled=busy||!current
            count.textContent='待播清单'+(queue?' · '+queue.items.length:'')
            status.textContent=issue?(issues[issue]||'暂时无法读取，请在「音乐」中打开待播清单。'):
                !current?'开始跟随后读取待播顺序。':!queue&&busy?'正在读取…':queue?.source||''
            rows.inert=busy||!valid;rows.style.opacity=valid?'1':'.48'
            if(shown===queue)return
            shown=queue;rows.replaceChildren()
            queue?.items.forEach((item,i)=>{
                const row=dom(rows,'div','',flex+'padding:9px 0;border-top:1px solid #8882')
                const meta=dom(row,'div','','min-width:0;flex:1')
                dom(meta,'div',item.title,clip).title=item.title
                dom(meta,'div',item.by,clip+dim)
                const snap=queue
                const click=op=>{if(queue===snap&&!busy)void read(op,i)}
                if(i)btn(row,'插播',()=>click('top')).title='安排为下一首'
                btn(row,'播放',()=>click('play')).title='立即切换到这首歌'
            })
        }
        updates.add(render);render();checkQueue()
        return ()=>{updates.delete(render);root.remove()}
    }
    folium.registries.homeTabs.register({id:'mac-music',label:pageLabel,mount})
    folium.registries.playerPanelTabs.register({id:'mac-queue',label:pageLabel,mount})
}
