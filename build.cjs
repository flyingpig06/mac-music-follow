const path=require('node:path')
const {execFileSync}=require('node:child_process')
if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Apple Silicon macOS required')
process.chdir(__dirname)
execFileSync('/usr/bin/clang',['-O2','-fobjc-arc','-fobjc-arc-exceptions','-framework','Cocoa',
    '-framework','ApplicationServices','-bundle','-undefined','dynamic_lookup',
    '-I'+(process.env.NODE_INCLUDE||path.resolve(process.execPath,'../../include/node')),
    'src/queue.m','-o','musicqueue.node'],{stdio:'inherit'})
