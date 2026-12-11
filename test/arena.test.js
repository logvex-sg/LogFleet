import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Arena, arenaSettings } from '../src/arena.js';

class Vec {
  constructor(x,y,z) { Object.assign(this,{x,y,z}); }
  offset(x,y,z) { return new Vec(this.x+x,this.y+y,this.z+z); }
  floored() { return new Vec(Math.floor(this.x),Math.floor(this.y),Math.floor(this.z)); }
  equals(v) { return this.x===v.x && this.y===v.y && this.z===v.z; }
  minus(v) { return this.offset(-v.x,-v.y,-v.z); }
}

function fixture() {
  const calls = [];
  const slots = [];
  slots[45] = {name:'totem_of_undying'};
  const inventory = [{name:'end_crystal',count:8},{name:'totem_of_undying',count:2},{name:'golden_apple',count:4}];
  const target = {id:2,type:'player',username:'Opponent',position:new Vec(4,64,0)};
  const crystal = {id:4,name:'end_crystal',type:'object',position:new Vec(3.5,64,-1.5)};
  const bot = {
    entity:{id:1,position:new Vec(0,64,0)}, health:20, food:20,
    inventory:{slots,items:()=>inventory}, entities:{2:target},
    pathfinder:{setGoal(goal){ calls.push(['goal',goal]); }},clearControlStates(){},
    blockAt(pos){ return {name:pos.y===63 && pos.x===3 && pos.z===-2 ? 'obsidian':'air',position:pos}; },
    async equip(item,dest){ calls.push(['equip',item.name,dest]); },
    async consume(){ calls.push(['eat']); },
    async placeEntity(){ calls.push(['place']); bot.entities[4]=crystal; return crystal; },
    attack(entity){ calls.push(['attack',entity.id]); }
  };
  let ready = true;
  const arena = new Arena({bot,goals:{GoalNear:class{}}},arenaSettings({permission:true,opponents:'Opponent,Ally'}),n=>n==='Ally',()=>{},()=>ready);
  arena.running = true;
  return {arena,bot,calls,inventory,target,setReady:value=>{ready=value;}};
}

test('requires permission and explicit participants',()=>{
  assert.throws(()=>arenaSettings({opponents:'Opponent'}));
  assert.throws(()=>arenaSettings({permission:true,opponents:''}));
  assert.throws(()=>arenaSettings({permission:true,opponents:'Opponent',supply:'1 999 2'}));
});
test('equips offhand totem before other actions',async()=>{
  const {arena,bot,calls}=fixture(); delete bot.inventory.slots[45];
  await arena.tick(); assert.deepEqual(calls.find(c=>c[0]==='equip'),['equip','totem_of_undying','off-hand']);
  assert.ok(!calls.some(c=>c[0]==='place'));
});
test('heals before combat',async()=>{
  const {arena,bot,calls}=fixture(); bot.health=8;
  await arena.tick(); assert.ok(calls.some(c=>c[0]==='eat')); assert.ok(!calls.some(c=>c[0]==='place'));
});
test('places and only attacks its tracked crystal',async()=>{
  const {arena,calls,bot}=fixture();
  bot.entities[6]={id:6,name:'end_crystal',type:'object',position:new Vec(0,64,2)};
  await arena.tick(); await arena.tick();
  assert.equal(calls.filter(c=>c[0]==='place').length,1);
  assert.deepEqual(calls.filter(c=>c[0]==='attack'),[['attack',4]]);
});
test('does not select nonparticipants or allied bots',async()=>{
  const {arena,bot,calls,target}=fixture(); target.username='Ally';
  bot.entities[7]={id:7,type:'player',username:'Stranger',position:new Vec(1,64,0)};
  await arena.tick(); assert.equal(arena.state,'Waiting for opponent'); assert.ok(!calls.some(c=>c[0]==='place'));
});
test('bystander prevents crystal placement',async()=>{
  const {arena,bot,calls}=fixture();
  bot.entities[7]={id:7,type:'player',username:'Stranger',position:new Vec(1,64,1)};
  await arena.tick(); assert.ok(!calls.some(c=>c[0]==='place'));
});
test('bystander entering after placement prevents attack',async()=>{
  const {arena,bot,calls}=fixture(); await arena.tick();
  bot.entities[7]={id:7,type:'player',username:'Stranger',position:new Vec(1,64,1)};
  await arena.tick(); assert.ok(!calls.some(c=>c[0]==='attack'));
});
test('stop while equip is pending prevents placement',async()=>{
  const {arena,bot,calls}=fixture(); let done; bot.equip=()=>new Promise(resolve=>{done=resolve;});
  const tick=arena.tick(); arena.stop(); done(); await tick;
  assert.ok(!calls.some(c=>c[0]==='place')); assert.equal(arena.state,'Stopped');
});
test('respawn suspends and resumes decisions',async()=>{
  const {arena,calls,setReady}=fixture(); setReady(false); await arena.tick(); assert.equal(arena.state,'Waiting for spawn');
  assert.equal(calls.length,0); setReady(true); await arena.tick(); assert.ok(calls.some(c=>c[0]==='place'));
});
test('empty supply waits rather than spamming actions',async()=>{
  const {arena,inventory,calls}=fixture(); inventory.splice(0,1); await arena.tick(); assert.equal(arena.state,'Needs supplies'); assert.ok(!calls.some(c=>c[0]==='place'));
});

test('withdraws only the configured supply items and closes container',async()=>{
  const {arena,bot,inventory,calls}=fixture(); inventory.splice(0,1);
  arena.settings.supply=[1,64,0];
  bot.blockAt=pos=>({name:'chest',position:pos});
  bot.openContainer=async()=>({containerItems:()=>[{name:'end_crystal',type:1,metadata:0,count:32},{name:'diamond',type:2,metadata:0,count:32}],withdraw:async(...args)=>calls.push(['withdraw',...args]),close:()=>calls.push(['close'])});
  await arena.tick();
  assert.deepEqual(calls.filter(c=>c[0]==='withdraw'),[['withdraw',1,0,16]]);
  assert.ok(calls.some(c=>c[0]==='close'));
});
