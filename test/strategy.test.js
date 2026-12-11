import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { History, Strategy } from '../src/strategy.js';

test('history persists and adjusts recovery threshold',t=>{
  const dir=mkdtempSync(join(tmpdir(),'bf-history-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const h=new History(dir,'test'); h.add('sessions'); h.add('deaths'); h.add('damage',4.5);
  const loaded=new History(dir,'test'); assert.equal(loaded.stats.deaths,1); assert.equal(loaded.stats.damage,4.5); assert.equal(loaded.healthFloor(),16);
});
test('strategy accepts only known modes and uses localhost',async()=>{
  const strategy=new Strategy('qwen2.5:3b',async(url,request)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/generate');
    assert.equal(JSON.parse(request.body).model,'qwen2.5:3b');
    return {ok:true,json:async()=>({response:'{"mode":"recover"}'})};
  });
  strategy.update({health:13}); await strategy.pending; assert.equal(strategy.mode,'recover');
});
test('malformed output falls back without running commands',async()=>{
  const strategy=new Strategy('qwen2.5:3b',async()=>({ok:true,json:async()=>({response:'{"mode":"/kill"}'})}));
  strategy.update({health:20}); await strategy.pending; assert.equal(strategy.mode,'normal');
});
test('stop cancels stale strategy result',async()=>{
  let done; const strategy=new Strategy('qwen2.5:3b',()=>new Promise(r=>done=r));
  strategy.update({}); const pending=strategy.pending; strategy.stop(); done({ok:true,json:async()=>({response:'{"mode":"recover"}'})}); await pending; assert.equal(strategy.mode,'normal');
});
