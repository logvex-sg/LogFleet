import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Profiles } from '../src/profiles.js';
import { Workforce, kitSteps } from '../src/workforce.js';
import { JobJournal } from '../src/plans.js';
import { dispatch } from '../src/desktop.js';

const kit = { permission: true, source: '0 64 0', destination: '5 64 0', items: 'stone 64, bread 2', quantity: 2 };

test('kit preflights every item and transports bounded batches', () => {
  const steps = kitSteps(kit);
  assert.deepEqual(steps.map(s => [s.kind,s.item,s.count]), [
    ['stock','stone',128], ['stock','bread',4], ['withdraw','stone',64], ['deposit','stone',64],
    ['withdraw','stone',64], ['deposit','stone',64], ['withdraw','bread',4], ['deposit','bread',4]
  ]);
  assert.deepEqual(steps[0].point,[0,64,0]);
  assert.deepEqual(steps[3].point,[5,64,0]);
});

test('kit rejects same container, invalid items, excessive quantities and shulker transfers', () => {
  for (const bad of [{destination:kit.source},{items:'stone 0'},{items:'stone 1, stone 2'}, {items:'stone 1025'}, {quantity:17},{items:'red_shulker_box 1'}, {permission:false}]) {
    assert.throws(() => kitSteps({...kit,...bad}));
  }
  assert.deepEqual(kitSteps({...kit,stockOnly:true,items:'red_shulker_box 1'}), [{kind:'stock',item:'red_shulker_box',point:[0,64,0],count:0}]);
});

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'bf-queue-'));
  const profiles = new Profiles(dir);
  const workers = new Map();
  const starts = [];
  for (const name of ['WorkerA','WorkerB']) {
    const profile = profiles.add({expectedName:name,host:'localhost',port:25565,auth:'offline',version:'auto'});
    workers.set(name,{profile,state:'online',bot:{entity:{}}});
  }
  const fleet = {
    get: name => workers.get(name),
    startJobs(name, request) {
      starts.push(name);
      const worker = workers.get(name);
      const journal = new JobJournal(dir,worker.profile);
      journal.write({state:'running',done:0,inFlight:true,steps:request.workforceSteps,workforceId:request.workforceId});
      worker.jobs = {busy:true,index:0,state:'running',results:[],stop(){this.busy=false;this.state='cancelled';}};
    }
  };
  const queue = new Workforce(profiles,fleet);
  const add = name => queue.add({name,permission:true,steps:[{kind:'wait',count:1}]});
  const complete = name => {
    const worker = workers.get(name);
    worker.jobs.busy=false;worker.jobs.state='completed';worker.jobs.index=1;
    const journal = new JobJournal(dir,worker.profile);
    journal.write({...journal.read(),state:'completed',done:1,inFlight:false});
  };
  t.after(() => {queue.stop();queue.clearTimer();rmSync(dir,{recursive:true,force:true});});
  return {queue,profiles,fleet,workers,starts,add,complete,dir};
}

test('one start runs each worker sequentially and persists completion', t => {
  const {queue,profiles,fleet,starts,add,complete} = setup(t);
  add('WorkerA');add('WorkerB');queue.start(true);
  assert.deepEqual(starts,['WorkerA']);queue.tick();assert.deepEqual(starts,['WorkerA']);
  complete('WorkerA');queue.tick();assert.deepEqual(starts,['WorkerA','WorkerB']);
  complete('WorkerB');queue.tick();assert.equal(queue.running,false);
  assert.deepEqual(new Workforce(profiles,fleet).snapshot().rows.map(r=>r.state),['completed','completed']);
});

test('stop interrupts queue without starting next job and review archives the matching checkpoint', t => {
  const {queue,starts,add,dir} = setup(t);
  add('WorkerA');add('WorkerA');queue.start(true);queue.stop();queue.tick();
  assert.deepEqual(starts,['WorkerA']);assert.equal(queue.snapshot().rows[0].state,'review');
  assert.throws(()=>queue.start(true));
  queue.edit('skip',queue.rows[0].id);assert.equal(queue.rows[0].state,'skipped');
  assert.ok(readdirSync(join(dir,'jobs')).some(s=>s.endsWith('.reviewed')));
  queue.start(true);assert.deepEqual(starts,['WorkerA','WorkerA']);
});

test('reopened in-flight entry requires review and never restarts automatically', t => {
  const {queue,profiles,fleet,starts,add} = setup(t);
  add('WorkerA');queue.start(true);queue.clearTimer();
  const reopened = new Workforce(profiles,fleet);
  assert.equal(reopened.rows[0].state,'review');assert.throws(()=>reopened.start(true));
  assert.deepEqual(starts,['WorkerA']);
});

test('offline and active workers wait; emergency stop prevents later start', t => {
  const {queue,workers,starts,add} = setup(t);
  add('WorkerA');workers.get('WorkerA').state='connecting';queue.start(true);
  assert.match(queue.message,/Waiting/);assert.deepEqual(starts,[]);
  workers.get('WorkerA').state='online';workers.get('WorkerA').route='moving';queue.tick();assert.deepEqual(starts,[]);
  queue.stop();workers.get('WorkerA').route='';queue.tick();assert.deepEqual(starts,[]);
});

test('account reset prevents running old queued job', t => {
  const {queue,profiles,starts,add} = setup(t);
  add('WorkerA');profiles.replace('WorkerA',{cache:'00000000-0000-4000-8000-000000000001'});
  queue.start(true);assert.equal(queue.running,false);assert.match(queue.message,/changed/);assert.deepEqual(starts,[]);
});

test('desktop accepts queue requests and does not expose coordinates in listing', t => {
  const {profiles,fleet} = setup(t);
  const result = dispatch(profiles,fleet,{action:'workforce-add',name:'WorkerA',permission:true,kit});
  assert.equal(result.rows[0].total,8);assert.equal(result.rows[0].steps,undefined);
  assert.equal(dispatch(profiles,fleet,{action:'workforce-list'}).rows.length,1);
});
