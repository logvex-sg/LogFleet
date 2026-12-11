import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Profiles } from '../src/profiles.js';
import { Fleet } from '../src/fleet.js';
import { dispatch } from '../src/desktop.js';

test('desktop profiles are saved and contain no authentication cache fields', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bf-desktop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profiles = new Profiles(dir);
  const fleet = new Fleet(profiles, {}, () => {});
  const run = (action, data = {}) => dispatch(profiles, fleet, { action, ...data });
  run('add', { name: 'TestBot', host: 'localhost', port: '25565', version: 'auto', auth: 'offline' });
  const [row] = run('list');
  assert.equal(row.name, 'TestBot');
  assert.equal(row.state, 'offline');
  assert.equal(row.cache, undefined);
  assert.throws(() => run('connect', { name: 'Unknown' }));
  run('remove', { name: 'TestBot' });
  assert.deepEqual(run('list'), []);
});

test('offline GUI profile supports remote server and session password', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bf-desktop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profiles = new Profiles(dir);
  const fleet = new Fleet(profiles, {}, () => {});
  const run = (action, data = {}) => dispatch(profiles, fleet, { action, ...data });
  run('add', { name: 'TestBot', host: 'example.com', port: '25565', version: 'auto', auth: 'offline', password: 'session-secret', autoLogin: true, remember: false });
  const [row] = run('list');
  assert.equal(row.host, 'example.com');
  assert.equal(row.autoLogin, true);
  assert.ok(!JSON.stringify(row).includes('session-secret'));
  run('forget-password', { name: 'TestBot' });
  assert.equal(run('list')[0].autoLogin, false);
});

test('idle flight history is not counted as an active task', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bf-desktop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profiles = new Profiles(dir);
  const fleet = new Fleet(profiles, {}, () => {});
  profiles.add({ expectedName: 'TestBot', host: 'localhost', auth: 'offline' });
  const worker = { state: 'online', flight: { running: false, state: 'Landed' } };
  fleet.active.set('testbot', worker);
  assert.equal(dispatch(profiles, fleet, { action: 'list' })[0].task, '');
  worker.route = 'Walking';
  assert.equal(dispatch(profiles, fleet, { action: 'list' })[0].task, 'Walking');
});

test('bulk controls apply to selected workers and report individual failures', t => {
  const dir=mkdtempSync(join(tmpdir(),'bf-bulk-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const profiles=new Profiles(dir);
  for (const name of ['One','Two']) profiles.add({expectedName:name,host:'localhost',auth:'offline'});
  const fleet=new Fleet(profiles,{},()=>{});
  const called=[];
  fleet.start=name=>{called.push(name);if(name==='Two')throw new Error('Connection limit reached');};
  const result=dispatch(profiles,fleet,{action:'bulk-connect',names:['One','Two']});
  assert.deepEqual(called,['One','Two']);
  assert.deepEqual(result.map(row=>row.ok),[true,false]);
  assert.equal(result[1].error,'Connection limit reached');
  dispatch(profiles,fleet,{action:'bulk-roles',names:['One','Two'],capabilities:['builder']});
  assert.deepEqual(profiles.get('Two').capabilities,['builder']);
  const destinations=[];
  fleet.goto=(name,x,y,z)=>destinations.push([name,x,y,z]);
  assert.throws(()=>dispatch(profiles,fleet,{action:'bulk-goto',names:['One'],x:0,y:64,z:0}),/permission/);
  dispatch(profiles,fleet,{action:'bulk-goto',names:['One','Two'],x:10,y:64,z:10,spacing:3,permission:true});
  assert.deepEqual(destinations,[['One',7,64,7],['Two',10,64,7]]);
  const stopped=[], disconnected=[];
  fleet.stop=name=>stopped.push(name);
  fleet.disconnect=name=>disconnected.push(name);
  dispatch(profiles,fleet,{action:'bulk-stop',names:['One','Two']});
  dispatch(profiles,fleet,{action:'bulk-disconnect',names:['One','Two']});
  assert.deepEqual(stopped,['One','Two']);
  assert.deepEqual(disconnected,['One','Two']);
});

test('verification IPC exposes only the selected account device code', t => {
  const dir=mkdtempSync(join(tmpdir(),'bf-verify-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const profiles=new Profiles(dir);
  profiles.add({expectedName:'One',host:'localhost'});
  const fleet=new Fleet(profiles,{},()=>{});
  fleet.active.set('one',{state:'awaiting approval',verificationCode:'ABC-123'});
  const row=dispatch(profiles,fleet,{action:'verification-status',name:'One'});
  assert.equal(row.code,'ABC-123');
  assert.equal(row.url,'https://www.microsoft.com/link');
  assert.equal(row.auth,'microsoft');
  assert.ok(!JSON.stringify(dispatch(profiles,fleet,{action:'list'})).includes('ABC-123'));
});
