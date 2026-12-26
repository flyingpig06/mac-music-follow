/* global Application, delay -- Provided by the macOS JavaScript for Automation runtime. */
// Fixed JXA command dispatcher. Arguments are JSON data, never evaluated as code.
// eslint-disable-next-line no-unused-vars -- Invoked by osascript as the JXA entry point.
function run(argv) {
    const m=Application('com.apple.Music'), a=JSON.parse(argv[0])
    // A position is only exact together with the moment it was read.
    function position(){
        const before=Date.now(),seconds=m.playerPosition()
        return {positionMs:Math.max(0,Math.round(seconds*1000)),at:Math.round((before+Date.now())/2)}
    }
    function status(knownPid){
        if(!m.running())return {state:'closed'}
        const state=m.playerState()
        if(state==='stopped')return {state}
        try{
            const t=m.currentTrack,pid=t.persistentID()
            if(pid&&pid===knownPid){
                const now=position()
                return t.persistentID()===pid?{state,pid,...now}:{state:'changing'}
            }
            const data={state,pid,title:t.name(),artist:t.artist()||'',album:t.album()||'',
                durationMs:Math.round((t.duration()||0)*1000),...position()}
            return pid && t.persistentID()===pid ? data : {state:'changing'}
        }catch{return {state:'changing'}}
    }
    function waitForTrack(pid,old){
        for(let i=0;i<44;i++){
            delay(.12)
            const s=status()
            if(s.pid&&(!pid||pid===s.pid)&&(!old||old!==s.pid))return s
        }
        return status()
    }
    function processCommand(){
        if(a.op==='status')return status(a.knownPid)
        if(!m.running())throw Error('请先打开「音乐」。')
        if(a.op==='library'){
            const t=m.libraryPlaylists[0].tracks
            const pid=t.persistentID(), title=t.name(), artist=t.artist(),album=t.album(),duration=t.duration()
            if(pid.join()!==t.persistentID().join())throw Error('Library changed')
            return pid.map((id,i)=>({pid:id,title:title[i],artist:artist[i],album:album[i],durationMs:Math.round(duration[i]*1000)}))
        }
        if(a.op==='lists'){
            const p=m.userPlaylists
            return p.persistentID().map((id,i)=>({id,name:p[i].name(),count:p[i].tracks.length}))
        }
        if(a.op==='playlist'){
            const p=m.userPlaylists, i=p.persistentID().indexOf(a.id)
            if(i===-1||p[i].persistentID()!==a.id)throw Error('Missing playlist')
            m.play(p[i])
            return waitForTrack(null,null)
        }
        if(a.op==='play'){
            const p=m.libraryPlaylists[0].tracks,i=p.persistentID().indexOf(a.pid)
            if(i===-1||p[i].persistentID()!==a.pid)throw Error('Missing song')
            // The Folia queue owns single requests. Only playlist playback owns
            // a continuous Music queue, including native transitions.
            m.play(p[i],{once:true})
            const s=waitForTrack(a.pid)
            if(s.pid!==a.pid)throw Error('Wrong song')
            if(a.seconds>0)m.playerPosition=Math.min(s.durationMs/1000,a.seconds)
            return s
        }
        if(a.op==='wait')return waitForTrack(null,a.pid)
        const s=status()
        if(!s.pid||s.pid!==a.pid)return {stale:true}
        switch(a.op){
            case 'pause': if(s.state==='playing')m.pause();break
            case 'resume': if(s.state==='paused')m.play();break
            case 'seek':m.playerPosition=Math.max(0,Math.min(a.seconds,s.durationMs/1000));break
            case 'next':
                if(a.deadlineMs!=null&&Date.now()>=a.deadlineMs)return {error:'skipTimeout'}
                m.nextTrack();return waitForTrack(null,a.pid)
            case 'previous':
                // A few seconds in, Music only restarts the song. Go back at once.
                if(s.positionMs>1000)m.playerPosition=0
                m.previousTrack();return waitForTrack(null,a.pid)
            default:throw Error('Unknown operation')
        }
        return status()
    }
    return JSON.stringify(processCommand())
}
