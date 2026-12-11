import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Profiles } from '../src/profiles.js';
import { Warehouse } from '../src/warehouse.js';

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'bf-warehouse-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const profiles=new Profiles(dir);
  profiles.add({expectedName:'SupplyBot',host:'localhost',auth:'offline',capabilities:['supply']});
  const worker={state:'online',jobs:null};
  const pending=[];
  const fleet={get:()=>worker,startJobs(name,request) {
    assert.equal(name,'SupplyBot');
    assert.deepEqual(request.workforceSteps.map(step=>step.kind),['stock','withdraw','deposit']);
    worker.jobs={busy:true,state:'running'};
    return new Promise(resolve=>pending.push(()=>{worker.jobs={busy:false,state:'completed'};resolve();}));
  }};
  const warehouse=new Warehouse(profiles,fleet);
  warehouse.location({label:'Stock',worker:'SupplyBot',point:[0,64,0]});
  warehouse.location({label:'Build',worker:'SupplyBot',point:[10,64,10]});
  return {profiles,fleet,warehouse,pending};
}

test('warehouse serializes access to the same container and completes verified job', async t=>{
  const {warehouse,pending}=setup(t);
  warehouse.start();
  warehouse.request({permission:true,source:'Stock',destination:'Build',item:'stone',count:32});
  warehouse.request({permission:true,source:'Stock',destination:'Build',item:'dirt',count:16});
  assert.deepEqual(warehouse.snapshot().requests.map(row=>row.state),['running','queued']);
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(warehouse.snapshot().requests.map(row=>row.state),['completed','running']);
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(warehouse.snapshot().requests.map(row=>row.state),['completed','completed']);
});

test('restart holds uncertain transfer for review and never replays it', t=>{
  const {warehouse,profiles,fleet}=setup(t);
  warehouse.start();
  const row=warehouse.request({permission:true,source:'Stock',destination:'Build',item:'stone',count:5}).requests[0];
  assert.equal(row.state,'running');
  const recovered=new Warehouse(profiles,fleet);
  assert.equal(recovered.snapshot().requests[0].state,'review');
  recovered.start();
  assert.equal(recovered.snapshot().requests[0].state,'review');
  fleet.get().jobs=null;
  recovered.review(row.id);
  assert.equal(recovered.snapshot().requests[0].state,'skipped');
});

test('warehouse validates locations and ordinary item limits',t=>{
  const {warehouse}=setup(t);
  assert.throws(()=>warehouse.location({label:'Other',worker:'SupplyBot',point:[0,64,0]}),/already indexed/);
  assert.throws(()=>warehouse.request({permission:true,source:'Stock',destination:'Build',item:'stone',count:65}),/1–64/);
  assert.throws(()=>warehouse.request({permission:true,source:'Stock',destination:'Build',item:'red_shulker_box',count:1}),/ordinary/);
  warehouse.request({permission:true,source:'Stock',destination:'Build',item:'stone',count:4});
  assert.throws(()=>warehouse.request({permission:true,source:'Stock',destination:'Build',item:'stone',count:4}),/Duplicate/);
});

test('review cannot skip a delivery while its inventory action is running',async t=>{
  const {warehouse,pending}=setup(t);
  const row=warehouse.request({permission:true,source:'Stock',destination:'Build',item:'stone',count:5}).requests[0];
  warehouse.cancel(row.id);
  assert.throws(()=>warehouse.review(row.id),/Wait for the delivery action/);
  pending.shift()(); await new Promise(resolve=>setImmediate(resolve));
  warehouse.review(row.id);
  assert.equal(warehouse.requests[0].state,'skipped');
});
