import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshot, terrain, ollamaStatus } from '../src/telemetry.js';

test('offline and incomplete workers have no telemetry', () => {
  assert.equal(snapshot(null), null);
  assert.equal(snapshot({state:'offline'}), null);
  assert.equal(snapshot({state:'online', bot:{}}), null);
});

test('worker status returns bounded inventory and numeric telemetry', () => {
  const data = snapshot({state:'online', bot:{entity:{position:{x:1.123,y:64,z:-2.44}},health:18,food:19,player:{ping:31},inventory:{items:()=>Array.from({length:120},()=>({name:'stone',count:64}))}}});
  assert.deepEqual(data.position,[1.1,64,-2.4]);
  assert.equal(data.health,18);
  assert.equal(data.ping,31);
  assert.equal(data.items.length,100);
  assert.deepEqual(data.terrain,[]);
});

test('terrain reads only a bounded area and treats unloaded columns as unknown', () => {
  let calls = 0;
  const bot = {entity:{position:{offset:(x,y,z)=>({x,y,z})}},blockAt(p){calls++;return p.x===0 ? null : {name:p.y===-1?'stone':'air'};}};
  const data = terrain(bot);
  assert.equal(data.size,13);
  assert.equal(data.cells.length,169);
  assert.equal(data.cells[6],'');
  assert.equal(data.cells[0],'stone');
  assert.ok(calls<=169*7);
});

test('Ollama probe uses only localhost and returns installed models', async () => {
  const result = await ollamaStatus(async (url,options)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/tags');
    assert.equal(options.redirect,'error');
    return {ok:true,json:async()=>({models:[{name:'qwen2.5:7b'}]})};
  });
  assert.deepEqual(result,{online:true,models:['qwen2.5:7b']});
  assert.deepEqual(await ollamaStatus(async()=>{throw Error('offline');}),{online:false,models:[]});
});
