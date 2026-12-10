// Operator-only bounded boot log receiver. No command or application endpoint.
import net from 'node:net';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const [output,mode='physical',kind='kernel',...extra]=process.argv.slice(2);
assert(output&&['physical','fixture'].includes(mode)&&['kernel','installer'].includes(kind)&&!extra.length);
const host=mode==='physical'?'10.77.0.1':'127.0.0.1',peer=mode==='physical'?'10.77.0.2':'127.0.0.1';
const maxBytes=kind==='installer'?1048576:8388608;
const maxSeconds=kind==='installer'?3600:600;
const idleSeconds=kind==='installer'?600:120;
const fd=fs.openSync(output,'wx',0o600);let bytes=0,client,done=false;
const server=net.createServer(socket=>{
 if(socket.remoteAddress!==peer||client){socket.destroy();return;}
 client=socket;socket.setTimeout(idleSeconds*1000,()=>socket.destroy());
 socket.on('data',chunk=>{if(done)return;if(bytes+chunk.length>maxBytes){finish('capture-limit');return;}fs.writeSync(fd,chunk);bytes+=chunk.length;});
 socket.on('error',()=>{});socket.on('close',()=>finish('connection-closed'));
});
function finish(reason){if(done)return;done=true;clearTimeout(timer);client?.destroy();server.close();fs.fsyncSync(fd);fs.closeSync(fd);console.log(JSON.stringify({reason,bytes,output}));}
const timer=setTimeout(()=>finish('bounded-capture-expired'),maxSeconds*1000);
process.once('SIGINT',()=>finish('interrupted'));
process.once('SIGTERM',()=>finish('terminated'));
server.on('error',error=>{finish('listen-failed');process.exitCode=1;});
server.listen(18095,host,()=>console.log(JSON.stringify({listening:18095,host,acceptedPeer:peer,maxBytes,maxSeconds})));
