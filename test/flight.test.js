import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Flight, flightSettings } from '../src/flight.js';

function fixture() {
  const calls = [];
  const wings = {name:'elytra'};
  const rocket = {name:'firework_rocket'};
  const bot = {
    entity:{position:{x:0,y:80,z:0,offset(x,y,z){return {x:this.x+x,y:this.y+y,z:this.z+z};}},elytraFlying:true}, health:20,
    blockAt:()=>({name:'air'}),
    inventory:{slots:{6:wings},items:()=>[wings,rocket]},
    async equip(item,dest){calls.push(['equip',item.name,dest]);},
    async look(...args){calls.push(['look',...args]);},
    setControlState(...args){calls.push(['control',...args]);},
    async elytraFly(){calls.push(['launch']);},
    activateItem(){calls.push(['boost']);}
  };
  const flight = new Flight(bot,flightSettings({permission:true,x:100,y:80,z:0,rockets:true}),()=>true,()=>{});
  flight.running = true;
  flight.started = Date.now();
  return {bot,flight,calls};
}

test('validates waypoint and permission',()=>{
  assert.throws(()=>flightSettings({x:1,y:64,z:2}));
  assert.throws(()=>flightSettings({permission:true,x:'',y:64,z:2}));
  assert.throws(()=>flightSettings({permission:true,x:1,y:320,z:2}));
});
test('steers and boosts only once within cooldown',async()=>{
  const {flight,calls}=fixture(); await flight.tick(); await flight.tick();
  assert.equal(calls.filter(c=>c[0]==='boost').length,1);
  assert.equal(calls.filter(c=>c[0]==='look').length,2);
});
test('does not boost when disabled or already boosted',async()=>{
  const {flight,calls,bot}=fixture(); flight.settings.rockets=false; await flight.tick();
  flight.settings.rockets=true; bot.fireworkRocketDuration=10; await flight.tick();
  assert.ok(!calls.some(c=>c[0]==='boost'));
});
test('takes off using ordinary controls',async()=>{
  const {flight,bot,calls}=fixture(); bot.entity.elytraFlying=false; bot.entity.onGround=true;
  await flight.tick(); assert.ok(calls.some(c=>c[0]==='control'&&c[2]===true));
  bot.entity.onGround=false; flight.lastLaunch=0; await flight.tick();
  assert.ok(calls.some(c=>c[0]==='launch'));
});
test('stop during equip prevents rocket activation',async()=>{
  const {flight,bot,calls}=fixture(); let resolve;
  bot.equip=()=>new Promise(r=>{resolve=r;});
  const pending=flight.tick(); await Promise.resolve(); flight.stop(); resolve(); await pending;
  assert.ok(!calls.some(c=>c[0]==='boost'));
});
test('waypoint and low health stop control loop',async()=>{
  const {flight,bot,calls}=fixture(); bot.entity.position.x=100; bot.entity.onGround=true; await flight.tick();
  assert.equal(flight.running,false); assert.match(flight.state,/reached/);
  flight.running=true; bot.entity.position.x=0; bot.health=4; await flight.tick();
  assert.equal(flight.running,false); assert.ok(!calls.some(c=>c[0]==='boost'));
});
test('missing elytra stops before takeoff',async()=>{
  const {flight,bot,calls}=fixture(); bot.entity.elytraFlying=false; bot.inventory.slots={}; bot.inventory.items=()=>[];
  await flight.tick(); assert.equal(flight.running,false); assert.ok(!calls.some(c=>c[0]==='launch'));
});

test('blocked route stops without boosting', async()=>{
  const {flight,bot,calls}=fixture(); bot.blockAt=()=>null;
  await flight.tick(); assert.match(flight.state,/no loaded clear route/);
  assert.ok(!calls.some(c=>c[0]==='boost'));
});
test('land request disables rocket use and finds flat loaded surface',async()=>{
  const {flight,bot,calls}=fixture();
  bot.blockAt=p=>p.y<=71?{name:'stone',boundingBox:'block'}:{name:'air'};
  flight.landHere(); await flight.tick();
  assert.ok(flight.site); assert.ok(!calls.some(c=>c[0]==='boost'));
  Object.assign(bot.entity.position,{x:flight.site[0],y:flight.site[1],z:flight.site[2]});
  bot.entity.onGround=true; await flight.tick(); assert.equal(flight.state,'Landing complete');
});
test('arrival runs handoff once on ground',async()=>{
  const {flight,bot}=fixture(); let n=0; flight.onArrival=()=>n++;
  bot.entity.position.x=100; bot.entity.onGround=true;
  await flight.tick(); await flight.tick(); assert.equal(n,1);
});
test('manual landing cancels arena handoff',async()=>{
  const {flight}=fixture(); flight.onArrival=()=>{}; flight.landHere(); assert.equal(flight.onArrival,null);
});

test('low Elytra durability requests an emergency landing while gliding',async()=>{
  const {flight,bot,calls}=fixture();
  bot.inventory.slots[6]={name:'elytra',maxDurability:432,durabilityUsed:425};
  await flight.tick();
  assert.equal(flight.landing,true);
  assert.match(flight.state,/durability/);
  assert.ok(!calls.some(c=>c[0]==='boost'));
});
