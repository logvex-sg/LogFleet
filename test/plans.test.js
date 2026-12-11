import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobJournal, planSteps } from '../src/plans.js';
import { Profiles } from '../src/profiles.js';
import { Fleet } from '../src/fleet.js';

test('area is bounded and uses exact positions', () => {
  const steps = planSteps({permission:true, area:{kind:'mine-match', item:'stone', from:'2 64 1', to:'1 64 2'}});
  assert.equal(steps.length,4);
  assert.deepEqual(steps[0].point,[1,64,1]);
  assert.throws(() => planSteps({permission:true, area:{kind:'inspect', from:[0,0,0],to:[100,100,100]}}));
});
test('blueprint origin and order', () => {
  const steps=planSteps({permission:true,blueprint:{origin:'10 64 20',blocks:[{point:[0,1,0],item:'stone'},{point:[0,0,0],item:'stone'}]}});
  assert.deepEqual(steps.map(s=>s.point), [[10,64,20],[10,65,20]]);
  assert.throws(()=>planSteps({permission:true,blueprint:{origin:'0 64 0',blocks:[{point:[0,0,0],item:'stone'},{point:[0,0,0],item:'stone'}]}}));
});
test('journal binds to account and server and requires interrupted step review', () => {
  const dir=mkdtempSync(join(tmpdir(),'bf-journal-'));
  try {
    const profile={expectedName:'Tester',host:'localhost',port:25565,cache:'a'};
    const journal=new JobJournal(dir,profile);
    const steps=planSteps({permission:true,steps:[{kind:'wait',count:1},{kind:'wait',count:2},{kind:'wait',count:3}]});
    journal.write({state:'running',done:1,inFlight:true,steps});
    assert.throws(()=>journal.resume(false));
    assert.deepEqual(journal.resume(true),steps.slice(2));
    assert.equal(new JobJournal(dir,{...profile,host:'elsewhere'}).read(),null);
    journal.write({state:'cancelled',done:1,inFlight:false,steps});
    assert.deepEqual(journal.resume(false),steps.slice(1));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('blueprint preserves supply coordinates and rejects overlap',()=>{
 const blueprint={origin:[0,64,0],blocks:[{point:[0,0,0],item:'stone'}],supply:[4,64,4]};
 assert.deepEqual(planSteps({permission:true,blueprint})[0].supply,[4,64,4]);
 assert.throws(()=>planSteps({permission:true,blueprint:{...blueprint,supply:[0,64,0]}}));
});

test('new job cannot overwrite an unfinished worker journal', t => {
  const dir=mkdtempSync(join(tmpdir(),'bf-journal-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const profiles=new Profiles(dir);
  const profile=profiles.add({expectedName:'Builder',host:'localhost',auth:'offline'});
  const journal=new JobJournal(dir,profile);
  const steps=[{kind:'inspect',point:[1,64,1]}];
  journal.write({state:'failed',done:0,inFlight:true,steps});
  const fleet=new Fleet(profiles,{},()=>{});
  fleet.active.set('builder',{profile,key:'builder',state:'online',bot:{entity:{elytraFlying:false}}});
  assert.throws(()=>fleet.startJobs('Builder',{permission:true,steps}),/Review or resume/);
  assert.equal(journal.read().state,'failed');
  assert.equal(journal.read().inFlight,true);
});

test('reviewed checkpoint is archived rather than deleted', t => {
  const dir=mkdtempSync(join(tmpdir(),'bf-journal-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const profiles=new Profiles(dir);
  const profile=profiles.add({expectedName:'Builder',host:'localhost',auth:'offline'});
  const journal=new JobJournal(dir,profile);
  journal.write({state:'failed',done:0,inFlight:true,steps:[{kind:'inspect',point:[1,64,1]}]});
  const archived=journal.archive();
  assert.equal(journal.read(),null);
  assert.match(archived,/\.reviewed$/);
  assert.throws(()=>journal.archive(),/No saved job/);
});
