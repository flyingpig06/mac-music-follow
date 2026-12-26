// @vitest-environment jsdom
import { expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {buildFoliumSourceProvider,readFoliumSourceParts} from '@/mods/folium/registries/sources'
import {createFoliumSourceTextBook} from '@/mods/folium/registries/sourceText'
import {foliumCanResolveSongs} from '@/mods/runtime/omni/omniDto'
const dir=path.resolve(process.env.MAC_MUSIC_MOD_DIR!)
const requireLocal=createRequire(import.meta.url)
const modId='mac-music-follow',hostId='folium.mac-music-follow.music'
const s={pid:'0123456789ABCDEF',title:'Test',artist:'Artist',album:'Demo',durationMs:120000,positionMs:10000,state:'playing'}
it('loads module with original Folium source adapter, converts song, search, external transport and rich lyrics',async()=>{
  const {default:activate}=await import(/* @vite-ignore */ 'data:text/javascript;base64,'+fs.readFileSync(dir+'/client.mjs').toString('base64'))
  let provider:any
  const disposers:any[]=[],handlers:any={},writes:string[]=[]
  requireLocal(dir+'/index.cjs')({onDispose:(fn:any)=>disposers.push(fn),rpc:{handle:(key:string,fn:any)=>handlers[key]=fn}})
  handlers.music=({op}:any)=>{
    if(op==='search')return {items:[s],hasMore:false}
    if(op==='art')return 'data:image/jpeg;base64,AAAA'
    if(!['track','status'].includes(op))writes.push(op)
    return s
  }
  const registry={register:()=>({})}
  const f={storage:{get:async(k:string)=>k==='lyrics'},rpc:{call:async(k:string,...args:any[])=>handlers[k](...args)},
    events:{on:()=>{}},onDispose:(fn:any)=>disposers.push(fn),registries:{homeTabs:registry,playerPanelTabs:registry},
    sources:{register:(def:any)=>{
      const warnings:string[]=[]
      const parts=readFoliumSourceParts(modId,def.capabilities,m=>warnings.push(m))
      expect(warnings).toEqual([])
      provider=buildFoliumSourceProvider({modId,hostId,text:createFoliumSourceTextBook(modId,hostId),tells:new Set()},def,parts)
      return {id:hostId}
    }},omni:{searchSongs:async()=>({items:[{...s,id:'1',source:'appleMusic',ref:'ref'}]}),
      describeSong:()=>s,getLyrics:async()=>({isWordByWord:true,lines:[{fullText:'Test',startTime:1,endTime:2,words:[{text:'Test',startTime:1,endTime:2}]}]})}}
  try{
    activate(f)
    expect(foliumCanResolveSongs(provider.capabilities)).toBe(false)
    expect(provider.capabilities.search).toBe(true)
    const found=await provider.search.searchSongs('Test',1,0)
    expect(found.items).toHaveLength(1)
    const song=await provider.playback.getSongDetail('track-'+s.pid)
    expect(song.name).toBe(s.title)
    expect(song.album.coverUrl).toMatch(/^data:image/)
    await provider.externalPlayback.play(song,0)
    expect(writes).toEqual(['play'])
    const {positionMs}=await provider.externalPlayback.getStatus(song)
    expect(positionMs).toBeGreaterThanOrEqual(10000)
    expect(positionMs).toBeLessThan(10200)
    const result=await provider.lyrics.getLyrics(song)
    expect(result.lyrics?.lines[0].fullText).toBe('Test')
    expect(result.lyrics?.isWordByWord).toBe(true)
  }finally{disposers.reverse().forEach(fn=>fn())}
})

import {toFoliumSong,resolveFoliumSongRef} from '@/mods/folium/dto'
it('adopts and advances via scoped host refs without restarting Music, then releases other sources',async()=>{
 const {default:activate}=await import(/* @vite-ignore */ 'data:text/javascript;base64,'+fs.readFileSync(dir+'/client.mjs').toString('base64'))
 const disposers:any[]=[],writes:string[]=[],adopted:string[]=[],registries:any={}
 let track={...s}, provider:any,listener:any
 const f={storage:{get:async()=>false},onDispose:(fn:any)=>disposers.push(fn),
    rpc:{call:async(k:string,a:any)=>{
       if(a.op==='status')return track
       if(a.op==='art')return null
       writes.push(a.op);return track
    }},
    events:{on:(name:string,fn:any)=>{listener=fn}},
    registries:{homeTabs:{register:(d:any)=>registries.home=d},playerPanelTabs:{register:(d:any)=>registries.panel=d}},
    sources:{register:(d:any)=>{
      const parts=readFoliumSourceParts(modId,d.capabilities,m=>{throw Error(m)})
      provider=buildFoliumSourceProvider({modId,hostId,text:createFoliumSourceTextBook(modId,hostId),tells:new Set()},d,parts)
      return {id:hostId}
    }},
    omni:{searchSongs:async(q:string,{providerId}:any)=>{
        expect(providerId).toBe(hostId)
        const page=await provider.search.searchSongs(q,1,0)
        return {items:page.items.map(toFoliumSong)}
    }},
    playback:{playSong:async(song:any)=>{
        const actual=resolveFoliumSongRef(song.ref)
        expect(actual?.name).toBe(track.title)
        listener({song})
        await provider.externalPlayback.play(actual,0)
        adopted.push(song.id)
        return true
    }},
    ui:{toast:(s:string)=>{throw Error(s)}}}
 try{
    activate(f)
    const div=document.createElement('div')
    const off=registries.home.mount(div)
    div.querySelector('button')!.click()
    await new Promise(r=>setTimeout(r,80))
    expect(adopted).toEqual(['follow-'+track.pid])
    expect(div.textContent).toContain(track.title)
    const last=await provider.playback.getSongDetail(adopted[0])
    track={...track,title:'New',pid:'FEDCBA9876543210'}
    await new Promise(r=>setTimeout(r,950))
    await provider.externalPlayback.getStatus(last)
    await new Promise(r=>setTimeout(r,80))
    expect(adopted).toEqual(['follow-'+s.pid,'follow-'+track.pid])
    expect(div.textContent).toContain('New')
    listener({song:{source:'local'}})
    expect(div.textContent).toContain('开始跟随')
    expect(writes).toEqual([])
    off();expect(div.children.length).toBe(0)
 }finally{disposers.reverse().forEach(fn=>fn())}
})

it('keeps its pages apart from the source page and its transport usable during a passive queue read',async()=>{
 const {default:activate}=await import(/* @vite-ignore */ 'data:text/javascript;base64,'+fs.readFileSync(dir+'/client.mjs').toString('base64'))
 const disposers:any[]=[],registries:any={},ops:string[]=[]
 let def:any,finishRead:any
 const f={storage:{get:async(k:string)=>k==='queue',set:async()=>{}},onDispose:(fn:any)=>disposers.push(fn),
    rpc:{call:async(_:string,a:any)=>{
       if(a.op==='queue')return new Promise(r=>finishRead=r)
       if(a.op==='art')return null
       if(a.op!=='status')ops.push(a.op)
       return a.op==='pause'?{...s,state:'paused'}:s
    }},
    events:{on:()=>{}},
    registries:{homeTabs:{register:(d:any)=>registries.home=d},playerPanelTabs:{register:(d:any)=>registries.panel=d}},
    sources:{register:(d:any)=>{def=d;return {id:hostId}}},
    omni:{searchSongs:async()=>({items:[{id:'follow-'+s.pid,source:hostId,ref:'ref'}]})},
    playback:{playSong:async(song:any)=>{await def.capabilities['playback.external@1'].play(song,0);return true}},
    ui:{toast:(m:string)=>{throw Error(m)}}}
 try{
    activate(f)
    for(const tab of [registries.home,registries.panel])for(const lang of ['zh-CN','en'])
        expect(tab.label[lang]).not.toBe(def.displayName[lang])
    const div=document.createElement('div')
    registries.home.mount(div)
    const button=(name:string)=>[...div.querySelectorAll('button')].find(b=>b.textContent===name)!
    button('开始跟随').click()
    await new Promise(r=>setTimeout(r,80))
    expect(finishRead).toBeTypeOf('function')
    expect(button('核对').disabled).toBe(true)
    expect(button('下一首').disabled).toBe(false)
    button('暂停').click()
    await new Promise(r=>setTimeout(r,20))
    expect(ops).toEqual(['pause'])
    finishRead({items:[],source:'',version:'1'})
 }finally{disposers.reverse().forEach(fn=>fn())}
})

import {usePlaybackStore} from '@/stores/usePlaybackStore'
import {buildFoliumQueueSnapshot} from '@/mods/runtime/hostQueue'
import {replaceFoliumQueue} from '@/mods/runtime/queue/hostQueueReplace'
it('mirrors Up Next into the host queue and hands plays from it back to Music',async()=>{
 const {default:activate}=await import(/* @vite-ignore */ 'data:text/javascript;base64,'+fs.readFileSync(dir+'/client.mjs').toString('base64'))
 const disposers:any[]=[],registries:any={},handlers:any={},calls:any[]=[]
 const tracks=Array.from({length:60},(_,i)=>({...s,pid:(i+16).toString(16).padStart(16,'0'),title:'T'+i}))
 let playing:any=s,provider:any,stored:any={queue:true,mirror:true},rest=tracks.map(t=>({title:t.title,by:'Artist — Demo'}))
 rest.splice(2,0,{title:'Unknown',by:'Someone — Else'})
 const f={storage:{get:async(k:string)=>stored[k],set:async(k:string,v:any)=>{stored[k]=v}},onDispose:(fn:any)=>disposers.push(fn),
    rpc:{call:async(_:string,a:any)=>{
       if(a.op==='status')return playing
       if(a.op==='art')return null
       if(a.op==='rows')return a.items.map((x:any)=>tracks.find(t=>t.title===x.title)||null)
       if(a.op==='queue'){
          if(a.action==='top'){calls.push(['top',rest[a.offset].title]);rest=[rest[a.offset],...rest.filter((_:any,i:number)=>i!==a.offset)]}
          if(a.action!=='play')return {items:rest,source:'List',previous:'Before',version:'v'+rest.length+rest[0].title}
          calls.push(['play',rest[a.offset].title])
          playing=tracks.find(t=>t.title===rest[a.offset].title);rest=rest.slice(a.offset+1)
          return {switching:true}
       }
       calls.push([a.op]);return playing
    }},
    events:{on:(name:string,fn:any)=>{handlers[name]=fn}},
    registries:{homeTabs:{register:(d:any)=>registries.home=d},playerPanelTabs:{register:(d:any)=>registries.panel=d}},
    sources:{register:(d:any)=>{
      const parts=readFoliumSourceParts(modId,d.capabilities,m=>{throw Error(m)})
      provider=buildFoliumSourceProvider({modId,hostId,text:createFoliumSourceTextBook(modId,hostId),tells:new Set()},d,parts)
      return {id:hostId}
    }},
    omni:{searchSongs:async(q:string,{limit,cursor}:any)=>{
        const offset=Number(cursor||0),page=await provider.search.searchSongs(q,limit,offset)
        return {items:page.items.map(toFoliumSong),nextCursor:page.hasMore?String(offset+limit):null}
    }},
    playback:{
        getQueue:({offset,limit}:any)=>buildFoliumQueueSnapshot(usePlaybackStore.getState(),offset,limit),
        replaceQueue:async(songs:any[],{expectedVersion}:any)=>replaceFoliumQueue(modId,songs.map(x=>x.ref),expectedVersion),
        playSong:async(song:any)=>{
            const actual=resolveFoliumSongRef(song.ref)!
            await provider.externalPlayback.play(actual,0)
            usePlaybackStore.setState({currentSong:actual} as any)
            return true
        }},
    ui:{toast:(m:string)=>{throw Error(m)}}}
 const hostQueue=()=>usePlaybackStore.getState().playQueue.map((x:any)=>x.name)
 const press=(index:number)=>{
    let cancelled=false
    handlers['playback.beforePlay']({song:toFoliumSong(usePlaybackStore.getState().playQueue[index]),cancel:()=>{cancelled=true}})
    return cancelled
 }
 try{
    activate(f)
    const div=document.createElement('div')
    registries.home.mount(div)
    ;[...div.querySelectorAll('button')].find(b=>b.textContent==='开始跟随')!.click()
    await new Promise(r=>setTimeout(r,250))
    expect(hostQueue()).toEqual(['Before','Test','T0','T1','Unknown',...tracks.slice(2).map(t=>t.title)])
    expect(buildFoliumQueueSnapshot(usePlaybackStore.getState(),0,5).currentIndex).toBe(1)
    // Folia's previous button and the current row never restart anything.
    expect(press(0)).toBe(true)
    expect(press(1)).toBe(true)
    await new Promise(r=>setTimeout(r,60))
    expect(calls).toEqual([['previous']])
    expect(press(2)).toBe(true)
    await new Promise(r=>setTimeout(r,60))
    expect(calls.at(-1)).toEqual(['next'])
    // Any row is played by Music, then followed, and the queue moves along.
    expect(press(12)).toBe(true)
    await new Promise(r=>setTimeout(r,1500))
    expect(calls.at(-1)).toEqual(['play','T9'])
    expect(hostQueue().slice(0,4)).toEqual(['Before','T9','T10','T11'])
    // A second pick right after a change waits for the new order, then finds its song.
    press(10);await new Promise(r=>setTimeout(r,30));press(20)
    await new Promise(r=>setTimeout(r,1800))
    expect(calls.slice(-2)).toEqual([['play','T18'],['play','T28']])
    // Folia's "play next" becomes Music's, any other edit gives way to Music.
    const edit=(change:(q:any[])=>any[])=>usePlaybackStore.setState({playQueue:change([...usePlaybackStore.getState().playQueue])} as any)
    edit(q=>{const [x]=q.splice(9,1);q.splice(2,0,x);return q})
    await new Promise(r=>setTimeout(r,2000))
    expect(calls.at(-1)).toEqual(['top','T36'])
    expect(hostQueue().slice(0,5)).toEqual(['Before','T28','T36','T29','T30'])
    const count=calls.length
    edit(q=>q.filter((_,i)=>i!==4))
    await new Promise(r=>setTimeout(r,2000))
    expect(calls.length).toBe(count)
    expect(hostQueue().slice(0,5)).toEqual(['Before','T28','T36','T29','T30'])
    // Songs of other sources are left alone.
    let touched=false
    handlers['playback.beforePlay']({song:{id:'1',source:'local'},cancel:()=>{touched=true}})
    expect(touched).toBe(false)
 }finally{disposers.reverse().forEach(fn=>fn())}
},20000)

import {createExternalClock} from '@/services/onlineMusic/externalClock'
it('keeps the host clock, and so the lyrics, running evenly between slow readings of Music',async()=>{
 const {default:activate}=await import(/* @vite-ignore */ 'data:text/javascript;base64,'+fs.readFileSync(dir+'/client.mjs').toString('base64'))
 const {createBridge}=requireLocal(dir+'/index.cjs')
 const disposers:any[]=[],registries:any={},wait=(ms:number)=>new Promise(r=>setTimeout(r,ms))
 // Music plays in real time. It pauses and stalls when told to.
 let base=30000,since=Date.now(),running=true,state='playing',reads=0,def:any
 const real=()=>base+(running?Date.now()-since:0)
 const change=(next:any)=>{base=next.at??real();since=Date.now();running=next.running;state=next.state}
 const bridge=createBridge(async()=>{
    reads++
    await wait(90+reads%4*30)
    const row={...s,state,positionMs:Math.round(real()),at:Date.now()}
    await wait(25)
    return row
 })
 const f={storage:{get:async()=>false},onDispose:(fn:any)=>disposers.push(fn),
    rpc:{call:async(_:string,a:any)=>a.op==='art'?null:bridge.request(a)},events:{on:()=>{}},
    registries:{homeTabs:{register:(d:any)=>registries.home=d},playerPanelTabs:{register:()=>{}}},
    sources:{register:(d:any)=>{def=d;return {id:hostId}}},
    omni:{searchSongs:async()=>({items:[{id:'follow-'+s.pid,source:hostId,ref:'ref'}]})},
    playback:{playSong:async(song:any)=>{await def.capabilities['playback.external@1'].play(song,0);return true}},
    ui:{toast:(m:string)=>{throw Error(m)}}}
 let polling=true
 try{
    activate(f)
    const div=document.createElement('div')
    registries.home.mount(div)
    div.querySelector('button')!.click()
    await wait(600)
    // As the host does it: ask twice a second and run on in between.
    const player=def.capabilities['playback.external@1'],song={id:'follow-'+s.pid,durationMs:s.durationMs}
    const clock=createExternalClock()
    const poll=(async()=>{while(polling){
        const asked=performance.now(),status=await player.getStatus(song),now=performance.now()
        expect(status.mediaId).toBe(song.id)
        const paused=!status.isPlaying,age=paused?0:(now-(asked+now)/2)/1000,samplePositionSec=status.positionMs/1000
        clock.sync({positionSec:samplePositionSec+age,samplePositionSec,paused,nowMs:now,holdBackward:true})
        await wait(500)
    }})()
    const watch=async(ms:number)=>{
        let last=[performance.now(),clock.read()],held=0,longest=0,jump=0,off=0
        for(const end=last[0]+ms;performance.now()<end;){
            await wait(8)
            const now=[performance.now(),clock.read()],time=now[0]-last[0],moved=(now[1]-last[1])*1000
            held=moved<time*.3?held+time:0
            longest=Math.max(longest,held);jump=Math.max(jump,moved-time);off=Math.max(off,Math.abs(now[1]*1000-real()))
            last=now
        }
        return {longest,jump,off}
    }
    await wait(700)
    const before=reads,even=await watch(6000)
    expect(even.longest).toBeLessThan(60)
    expect(even.jump).toBeLessThan(60)
    expect(even.off).toBeLessThan(80)
    expect(reads-before).toBeLessThan(8)
    // Jumps made in Music are followed at once, forwards and back.
    change({at:80000,running:true,state:'playing'});await wait(1700)
    expect((await watch(300)).off).toBeLessThan(80)
    change({at:20000,running:true,state:'playing'});await wait(1700)
    expect((await watch(300)).off).toBeLessThan(80)
    // Waiting for the network: the position must not run away.
    change({running:false,state:'playing'});await wait(3500)
    expect(clock.read()*1000-real()).toBeLessThan(2500)
    change({running:true,state:'playing'});await wait(4500)
    expect((await watch(1500)).off).toBeLessThan(80)
    change({running:false,state:'paused'});await wait(1700)
    expect(await player.getStatus(song)).toMatchObject({isPlaying:false,positionMs:Math.round(real())})
    polling=false
    await poll
 }finally{polling=false;bridge.close();disposers.reverse().forEach(fn=>fn())}
},30000)
