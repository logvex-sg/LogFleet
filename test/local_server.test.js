import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import net from 'node:net';
import { Profiles } from '../src/profiles.js';
import { Fleet } from '../src/fleet.js';
import * as minecraft from '../src/minecraft.js';

const require=createRequire(import.meta.url);
const protocol=require('minecraft-protocol');
const data=require('minecraft-data')('1.16.5');
const Chunk=require('prismarine-chunk')('1.16.5');
const Vec3=require('vec3');

for (const mode of ['direct','socks5']) test(`Mineflayer joins a local offline protocol server through ${mode} transport`,async t=>{
  const logs=[];
  const server=protocol.createServer({host:'127.0.0.1',port:0,version:'1.16.5','online-mode':false,encryption:false});
  server.on('error',error=>logs.push(`server: ${error.message}`));
  t.after(()=>server.close());
  await once(server,'listening');
  const chunk=new Chunk();
  for (let x=0;x<16;x++) for (let z=0;z<16;z++) {
    chunk.setBlockType(new Vec3(x,63,z),data.blocksByName.stone.id);
    for (let y=0;y<256;y++) chunk.setSkyLight(new Vec3(x,y,z),15);
  }
  server.on('playerJoin',client=>{
    logs.push('player joined');
    client.on('error',error=>logs.push(`client: ${error.message}`));
    client.write('login',{...data.loginPacket,entityId:client.id,isHardcore:false,gameMode:0,
      previousGameMode:1,worldName:'minecraft:overworld',hashedSeed:[0,0],maxPlayers:8,
      viewDistance:2,reducedDebugInfo:false,enableRespawnScreen:true,isDebug:false,isFlat:true});
    client.write('map_chunk',{x:0,z:0,groundUp:true,biomes:chunk.dumpBiomes(),
      heightmaps:{type:'compound',name:'',value:{}},bitMap:chunk.getMask(),
      chunkData:chunk.dump(),blockEntities:[]});
    client.write('position',{x:8,y:65.62,z:8,yaw:0,pitch:0,flags:0});
    client.write('update_health',{health:20,food:20,foodSaturation:5});
  });
  let proxy;
  if (mode==='socks5') {
    proxy=net.createServer(client=>{
      let stage=0, buffer=Buffer.alloc(0);
      const receive=chunk=>{
        buffer=Buffer.concat([buffer,chunk]);
        if (stage===0 && buffer.length>=3) {
          client.write(Buffer.from([5,0])); buffer=buffer.subarray(3); stage=1;
        }
        if (stage===1 && buffer.length>=5) {
          const length=buffer[4];
          if (buffer.length<7+length) return;
          const host=buffer.subarray(5,5+length).toString();
          const port=buffer.readUInt16BE(5+length);
          const rest=buffer.subarray(7+length);
          client.removeListener('data',receive);
          const upstream=net.connect({host,port});
          upstream.once('connect',()=>{
            client.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));
            if (rest.length) upstream.write(rest);
            client.pipe(upstream); upstream.pipe(client);
          });
          upstream.on('error',()=>client.destroy());
          client.on('error',()=>upstream.destroy());
        }
      };
      client.on('data',receive);
    });
    t.after(()=>proxy.close());
    proxy.listen(0,'127.0.0.1');
    await once(proxy,'listening');
  }
  const dir=mkdtempSync(join(tmpdir(),'bf-local-server-'));
  const profiles=new Profiles(dir);
  profiles.add({expectedName:'LocalBot',host:'127.0.0.1',port:server.socketServer.address().port,
    version:'1.16.5',auth:'offline',...(proxy ? {network:{mode:'socks5',host:'127.0.0.1',port:proxy.address().port}} : {})});
  const fleet=new Fleet(profiles,minecraft,message=>logs.push(message));
  t.after(()=>{fleet.shutdown();rmSync(dir,{recursive:true,force:true});});
  fleet.start('LocalBot');
  const bot=fleet.get('LocalBot').bot;
  let timer;
  try {
    await Promise.race([once(bot,'spawn'),new Promise((_,reject)=>{ timer=setTimeout(()=>reject(new Error(`Local spawn timed out: ${fleet.status('LocalBot')} ${logs.join('; ')}`)),10000); })]);
  } finally { clearTimeout(timer); }
  assert.equal(fleet.status('LocalBot'),'online');
  assert.equal(fleet.get('LocalBot').bot.username,'LocalBot');
  assert.equal(fleet.get('LocalBot').bot._client.transport.mode,mode);
  fleet.disconnect('LocalBot');
  assert.equal(fleet.status('LocalBot'),'offline');
});
