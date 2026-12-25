function macBaseTitle(value){
    const title=String(value||'').normalize('NFKC').trim()
    const credit=title.match(/^(.+?)\s*[([【]([^()[\]【】]{1,100})[)\]】]$/u)
    if(!credit||!/(?:主[题題]曲|片[头頭尾]曲|插曲|片尾[歌曲]|片[头頭]歌|宣[传傳]曲)$/u.test(credit[2].trim())||
        /(?:live|remix|acoustic|instrumental|karaoke|demo|现场|現場|翻唱|伴奏|演唱[会會]|重[制製]|混音|版)/iu.test(credit[2]))return title
    return credit[1].trim()||title
}
function chooseMacSong(track,items){
    const clean=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
    const names=s=>String(s||'').split(/\s*(?:、|，|,|&|＆|;|；|\s+feat\.?\s+)\s*/i).map(clean).filter(Boolean).sort().join('|')
    if(!clean(track.title)||!names(track.artist)||!(track.durationMs>0))return null
    const candidates=items.filter(s=>s.durationMs>0&&Math.abs(s.durationMs-track.durationMs)<2500)
    if(!candidates.length)return null
    const metadata=[track,...candidates.map(s=>({title:s.title,artist:s.artists?.map(a=>a.name).join('、'),album:s.album?.name}))]
    const raw=metadata.flatMap(s=>[s.title||'',s.artist||'',s.album||''])
    const select=(values,base)=>{
        const title=s=>clean(base?macBaseTitle(s):s)
        const name=title(values[0]),artist=names(values[1]),album=clean(values[2])
        if(!name||!artist)return null
        const hits=[],exact=[]
        candidates.forEach((song,i)=>{
            const j=3*(i+1)
            if(title(values[j])!==name||names(values[j+1])!==artist)return
            hits.push(song)
            if(album&&clean(values[j+2])===album)exact.push(song)
        })
        const choices=exact.length?exact:hits
        if(!choices.length)return null
        const isrc=choices[0].data?.isrc
        if(choices.length>1&&(!isrc||!choices.every(s=>s.data?.isrc===isrc)))return false
        return choices.reduce((a,b)=>Math.abs(a.durationMs-track.durationMs)<=Math.abs(b.durationMs-track.durationMs)?a:b)
    }
    const direct=select(raw,false)
    if(direct!==null)return direct||null
    const folded=macFold(raw)
    const song=select(folded,false)??select(folded,true)
    // Preserve the library's display text while using the verified catalogue ID for TTML.
    return song?{...song,title:track.title,artists:[{id:'',name:track.artist}],album:{...song.album,name:track.album}}:null
}
// A storefront can return a translated title, artist and album. Require two
// independent searches to agree on one recording at near-identical duration.
function localizedMacSong(track,first,second){
    if(!track.album||!track.artist||!track.title||!track.durationMs)return null
    const unique=list=>{
        const hits=list.filter(s=>s.data?.resourceType==='songs'&&s.id&&Math.abs(s.durationMs-track.durationMs)<900)
        if(hits.length!==1||hits[0]!==list[0])return null
        return hits[0]
    }
    const a=unique(first),b=unique(second)
    if(!a||a.id!==b?.id)return null
    const han=s=>/\p{Script=Han}/u.test(s)
    if(han(track.title)===han(a.title)&&han(track.artist)===han(a.artists?.[0]?.name))return null
    return {...a,title:track.title,artists:[{id:'',name:track.artist}],album:{...a.album,name:track.album}}
}
let converter
function macFold(values){
    converter??=require('./vendor/t2cn.cjs').Converter({from:'t',to:'cn'})
    return values.map(s=>converter(s))
}
module.exports={macBaseTitle,chooseMacSong,localizedMacSong}
