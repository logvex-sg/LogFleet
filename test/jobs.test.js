import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Jobs, validatePlan } from '../src/jobs.js';

class Vec {
  constructor(x,y,z) { Object.assign(this,{x,y,z}); }
  offset(x,y,z) { return new Vec(this.x+x,this.y+y,this.z+z); }
  minus(v) { return this.offset(-v.x,-v.y,-v.z); }
}
function setup(steps) {
  const blocks = new Map(), items = [{name:'stone',type:1,count:8}];
  let containerCount=0;
  const key = p => [p.x,p.y,p.z].join(',');
  const block = (p,name) => ({position:p,name,boundingBox:name==='air'?'empty':'block'});
  const set = (p,name) => blocks.set(key(p),block(p,name));
  const calls = [];
  const bot = {entity:{position:new Vec(0,64,0)}, inventory:{items:()=>items}, registry:{itemsByName:{stone:{id:1}}},
    pathfinder:{goto:async()=>{},setGoal:()=>calls.push('stop')}, blockAt:p=>blocks.get(key(p))||block(p,'air'),
    equip:async()=>calls.push('equip'), canDigBlock:()=>true, dig:async b=>set(b.position,'air'),
    placeBlock:async (ref,face)=>set(ref.position.offset(face.x,face.y,face.z),'stone'),
    stopDigging:()=>{},deactivateItem:()=>{},lookAt:async()=>{},
    openContainer:async()=>({containerItems:()=>containerCount?[{name:'stone',count:containerCount}]:[],deposit:async(_a,_b,n)=>{items[0].count-=n;containerCount+=n;},close:()=>calls.push('close')})};
  const job = new Jobs({bot,goals:{GoalNear:class{}}},validatePlan({permission:true,steps}),()=>true);
  return {job,bot,set,calls,items};
}

test('requires permission and validates bounded plan',()=>{
  assert.throws(()=>validatePlan({steps:[{kind:'wait'}]}));
  for(const s of [{kind:'unknown'},{kind:'walk',point:'1 400 3'},{kind:'withdraw',item:'stone',point:'1 64 1',count:65},{kind:'equip',item:'stone',slot:'invalid'}]) assert.throws(()=>validatePlan({permission:true,steps:[s]}));
  assert.throws(()=>validatePlan({permission:true,steps:Array(129).fill({kind:'wait'})}));
});
test('places then inspects and mines expected block',async()=>{
  const {job,set}=setup([{kind:'place',item:'stone',point:'1 64 1'},{kind:'inspect',point:'1 64 1'},{kind:'mine',item:'stone',point:'1 64 1'}]);
  set(new Vec(1,63,1),'dirt');
  await job.run(); assert.equal(job.state,'completed'); assert.equal(job.index,3); assert.equal(job.results[1].detail,'stone');
});
test('verification reports missing or incorrect blocks',async()=>{
  const {job,set}=setup([{kind:'verify',item:'stone',point:'1 64 1'}]);
  set(new Vec(1,64,1),'dirt');
  await job.run();
  assert.equal(job.state,'failed'); assert.match(job.error,/expected stone, found dirt/);
});
test('occupied position stops subsequent jobs',async()=>{
  const {job,set}=setup([{kind:'place',item:'stone',point:'1 64 1'},{kind:'inspect',point:'1 64 1'}]);
  set(new Vec(1,64,1),'dirt'); await job.run(); assert.equal(job.state,'failed'); assert.equal(job.index,0);
});
test('cancellation stops wait and does not continue',async()=>{
  const {job,calls}=setup([{kind:'wait',count:60},{kind:'equip',item:'stone'}]);
  const run=job.run(); job.stop(); await run; assert.equal(job.state,'cancelled'); assert.equal(job.index,0); assert.ok(!calls.includes('equip'));
});
test('verified deposit closes container',async()=>{
  const {job,set,items,calls}=setup([{kind:'deposit',item:'stone',count:3,point:'1 64 1'}]);
  set(new Vec(1,64,1),'chest'); await job.run(); assert.equal(job.state,'completed'); assert.equal(items[0].count,5); assert.ok(calls.includes('close'));
});
test('transfer refuses tagged items',async()=>{
  const {job,set,items}=setup([{kind:'deposit',item:'stone',count:3,point:'1 64 1'}]);
  items[0].nbt={}; set(new Vec(1,64,1),'chest'); await job.run(); assert.equal(job.state,'failed'); assert.equal(items[0].count,8);
});
test('deposit fails review when container count does not change',async()=>{
  const {job,bot,set,items}=setup([{kind:'deposit',item:'stone',count:3,point:'1 64 1'}]);
  bot.openContainer=async()=>({containerItems:()=>[],deposit:async()=>{items[0].count-=3;},close:()=>{}});
  set(new Vec(1,64,1),'chest'); await job.run();
  assert.equal(job.state,'failed'); assert.match(job.error,/Container count not verified/);
});
test('mine refuses unexpected block and chest',async()=>{
  for(const name of ['dirt','chest']) {
    const {job,set}=setup([{kind:'mine',item:name==='dirt'?'stone':'chest',point:'1 64 1'}]);
    set(new Vec(1,64,1),name); await job.run(); assert.equal(job.state,'failed');
  }
});
test('no further actions after losing connection mid-action',async()=>{
  const {job,bot,calls}=setup([{kind:'walk',point:'1 64 1'},{kind:'equip',item:'stone'}]);
  bot.pathfinder.goto=async()=>{job.current=()=>false;}; await job.run(); assert.equal(job.state,'cancelled'); assert.ok(!calls.includes('equip'));
});

test('area mining ignores other blocks',async()=>{
  const {job,set}=setup([{kind:'mine-match',item:'stone',point:'1 64 1'},{kind:'mine-match',item:'stone',point:'2 64 1'}]);
  set(new Vec(1,64,1),'dirt'); set(new Vec(2,64,1),'stone');
  await job.run(); assert.equal(job.state,'completed'); assert.equal(job.results[0].detail,'skipped');
});
test('checkpoint identifies in-flight steps before action',async()=>{
  const {job}=setup([{kind:'inspect',point:'1 64 1'}]);
  const checkpoints=[]; job.checkpoint=row=>checkpoints.push(row);
  await job.run(); assert.equal(checkpoints[0].inFlight,true); assert.equal(checkpoints[0].done,0);
  assert.equal(checkpoints.at(-1).state,'completed'); assert.equal(checkpoints.at(-1).done,1);
});

test('stock check reads container counts without mutations', async()=>{
  const {job,bot,set,calls}=setup([{kind:'stock',item:'stone',count:0,point:'1 64 1'}]);
  set(new Vec(1,64,1),'chest');
  bot.openContainer=async()=>({containerItems:()=>[{name:'stone',count:42},{name:'bread',count:8}],close:()=>calls.push('close')});
  await job.run();assert.equal(job.state,'completed');assert.equal(job.results[0].detail,'stone: 42');assert.deepEqual(calls,['close']);
});

test('kit stock shortage stops before any withdrawal', async()=>{
  const {job,bot,set,calls}=setup([{kind:'stock',item:'stone',count:64,point:'1 64 1'},{kind:'withdraw',item:'stone',count:64,point:'1 64 1'}]);
  set(new Vec(1,64,1),'chest');
  bot.openContainer=async()=>({containerItems:()=>[{name:'stone',count:16}],withdraw:async()=>calls.push('withdraw'),close:()=>calls.push('close')});
  await job.run();assert.equal(job.state,'failed');assert.match(job.error,/Insufficient stock/);assert.deepEqual(calls,['close']);
});

test('construction refills only needed plain blocks and verifies withdrawal', async()=>{
  const {job,bot,set,items,calls}=setup([{kind:'place',item:'stone',point:[1,64,1],supply:[5,64,5]}]);
  items[0].count=0;
  set(new Vec(1,63,1),'dirt'); set(new Vec(5,64,5),'chest');
  let chestCount=64;
  bot.openContainer=async()=>({containerItems:()=>[{name:'stone',count:chestCount}],withdraw:async(_id,_meta,n)=>{items[0].count+=n; chestCount-=n; calls.push(`withdraw ${n}`);},close:()=>calls.push('close')});
  await job.run(); assert.equal(job.state,'completed'); assert.ok(calls.includes('withdraw 1')); assert.ok(calls.includes('close'));
});
test('construction does not refill an already completed block',async()=>{
  const {job,set,items,bot}=setup([{kind:'place',item:'stone',point:[1,64,1],supply:[5,64,5]}]);
  items[0].count=0; set(new Vec(1,64,1),'stone'); bot.openContainer=async()=>{throw new Error('unexpected chest');};
  await job.run(); assert.equal(job.state,'completed'); assert.equal(job.results[0].detail,'already placed');
});
test('construction refuses occupied targets before restocking',async()=>{
  const {job,set,items,bot}=setup([{kind:'place',item:'stone',point:[1,64,1],supply:[5,64,5]}]);
  items[0].count=0; set(new Vec(1,64,1),'dirt'); bot.openContainer=async()=>{throw new Error('unexpected chest');};
  await job.run(); assert.equal(job.state,'failed'); assert.equal(job.error,'Target is occupied');
});
