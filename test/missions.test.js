import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Profiles } from '../src/profiles.js';
import { Missions } from '../src/missions.js';
import { Warehouse } from '../src/warehouse.js';

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'bf-mission-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const profiles=new Profiles(dir);
  for (const name of ['Builder','Supplier']) profiles.add({expectedName:name,host:'localhost',auth:'offline',capabilities:name==='Builder'?['builder']:['supply']});
  const workers=new Map([['Builder',{state:'online'}],['Supplier',{state:'online'}]]);
  const pending=[];
  const fleet={get:name=>workers.get(name), startJobs(name) {
    const worker=workers.get(name);
    worker.jobs={busy:true,state:'running'};
    return new Promise(resolve=>pending.push(()=>{worker.jobs={busy:false,state:'completed'};resolve();}));
  }};
  return {profiles,workers,pending,fleet,engine:new Missions(profiles,fleet)};
}
const task=(id, requires=[], dependencies=[])=>({id,requires,dependencies,steps:[{kind:'wait',count:1}]});

test('priority, capabilities, dependencies and parallel assignment', async t=>{
  const {engine,pending}=setup(t);
  const [m]=engine.create({permission:true,workers:['Builder','Supplier'],tasks:[task('build',['builder'],['supply']),task('supply',['supply']),task('survey',['builder'])]});
  engine.start(m.id);
  assert.equal(pending.length,2);
  let rows=engine.snapshot()[0].tasks;
  assert.equal(rows.find(r=>r.id==='build').state,'queued');
  assert.equal(rows.find(r=>r.id==='supply').worker,'Supplier');
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(engine.snapshot()[0].tasks.find(r=>r.id==='build').state,'queued');
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(engine.snapshot()[0].tasks.find(r=>r.id==='build').state,'running');
  for (const finish of pending.splice(0)) finish();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(engine.snapshot()[0].state,'completed');
});

test('cycles rejected and interrupted tasks require review', t=>{
  const {engine,profiles,fleet}=setup(t);
  assert.throws(()=>engine.create({permission:true,workers:['Builder'],tasks:[task('a',[],['b']),task('b',[],['a'])]}),/cycle/);
  const [m]=engine.create({permission:true,workers:['Builder'],tasks:[task('a')]});
  engine.start(m.id);
  const recovered=new Missions(profiles,fleet);
  assert.equal(recovered.snapshot()[0].tasks[0].state,'attention');
  assert.throws(()=>recovered.start(m.id),/Review/);
});

test('pause prevents dependent dispatch and cancel stops active jobs', async t=>{
  const {engine,pending,workers}=setup(t);
  const [m]=engine.create({permission:true,workers:['Builder'],tasks:[task('a'),task('b',[],['a'])]});
  engine.start(m.id);
  workers.get('Builder').jobs.stop=()=>{};
  engine.pause(m.id);
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(engine.snapshot()[0].tasks[1].state,'queued');
  engine.start(m.id);
  assert.equal(engine.snapshot()[0].tasks[1].state,'running');
  engine.cancel(m.id);
  assert.equal(engine.snapshot()[0].state,'cancelled');
});

test('mission delivery waits for verified warehouse transfer before building', async t=>{
  const {engine,profiles,fleet,pending}=setup(t);
  fleet.warehouse=new Warehouse(profiles,fleet);
  fleet.warehouse.location({label:'Reserve',worker:'Supplier',point:[0,64,0]});
  fleet.warehouse.location({label:'Site',worker:'Supplier',point:[10,64,10]});
  const [m]=engine.create({permission:true,workers:['Builder','Supplier'],tasks:[
    {id:'deliver',delivery:{source:'Reserve',destination:'Site',item:'stone',count:16}},
    task('build',['builder'],['deliver'])]});
  engine.start(m.id);
  assert.equal(fleet.warehouse.requests[0].state,'running');
  assert.equal(engine.snapshot()[0].tasks[1].state,'queued');
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(engine.snapshot()[0].tasks[0].state,'completed');
  assert.equal(engine.snapshot()[0].tasks[1].state,'running');
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(engine.snapshot()[0].state,'completed');
});

test('cancelled mission holds in-flight delivery for review', async t=>{
  const {engine,profiles,fleet}=setup(t);
  fleet.warehouse=new Warehouse(profiles,fleet);
  fleet.warehouse.location({label:'Reserve',worker:'Supplier',point:[0,64,0]});
  fleet.warehouse.location({label:'Site',worker:'Supplier',point:[10,64,10]});
  const [m]=engine.create({permission:true,workers:['Builder','Supplier'],tasks:[
    {id:'deliver',delivery:{source:'Reserve',destination:'Site',item:'stone',count:16}}]});
  engine.start(m.id);
  fleet.get('Supplier').jobs.stop=()=>{};
  engine.cancel(m.id);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(fleet.warehouse.requests[0].state,'review');
  assert.equal(engine.snapshot()[0].state,'cancelled');
  assert.equal(engine.snapshot()[0].tasks[0].state,'cancelled');
});

test('restart requires review of in-flight mission delivery without replay', t=>{
  const {engine,profiles,fleet,pending}=setup(t);
  fleet.warehouse=new Warehouse(profiles,fleet);
  fleet.warehouse.location({label:'Reserve',worker:'Supplier',point:[0,64,0]});
  fleet.warehouse.location({label:'Site',worker:'Supplier',point:[10,64,10]});
  const [m]=engine.create({permission:true,workers:['Builder','Supplier'],tasks:[
    {id:'deliver',delivery:{source:'Reserve',destination:'Site',item:'stone',count:16}}]});
  engine.start(m.id);
  fleet.warehouse=new Warehouse(profiles,fleet);
  const recovered=new Missions(profiles,fleet);
  assert.equal(recovered.snapshot()[0].tasks[0].state,'attention');
  assert.equal(fleet.warehouse.requests[0].state,'review');
  assert.equal(pending.length,1);
  assert.throws(()=>recovered.start(m.id),/Review/);
});

test('finished mission can be archived without losing its journal',async t=>{
  const {engine,profiles,pending}=setup(t);
  const [m]=engine.create({permission:true,workers:['Builder'],tasks:[task('build',['builder'])]});
  engine.start(m.id);
  assert.throws(()=>engine.archive(m.id),/Wait for the mission/);
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  engine.archive(m.id);
  assert.equal(engine.snapshot().length,0);
  const file=join(profiles.dir,'mission-archive',readdirSync(join(profiles.dir,'mission-archive'))[0]);
  assert.equal(statSync(file).mode & 0o777,0o600);
});
