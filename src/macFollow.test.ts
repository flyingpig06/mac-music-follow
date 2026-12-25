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
    expect((await provider.externalPlayback.getStatus(song)).positionMs).toBe(10000)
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
