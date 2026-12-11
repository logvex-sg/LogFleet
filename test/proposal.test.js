import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Profiles } from '../src/profiles.js';
import { Fleet } from '../src/fleet.js';

function setup(t, proposal) {
  const dir=mkdtempSync(join(tmpdir(),'bf-proposal-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const profiles=new Profiles(dir);
  profiles.add({expectedName:'SurveyBot',host:'localhost',auth:'offline',capabilities:['survey']});
  const fleet=new Fleet(profiles,{},()=>{});
  fleet.inference.generate=async()=>({json:async()=>({response:JSON.stringify(proposal)})});
  return fleet;
}

test('AI proposal is validated and never starts or persists a mission', async t=>{
  const fleet=setup(t,{tasks:[{id:'survey',requires:['survey'],steps:[{kind:'inspect',point:[1,64,1]}]}]});
  const result=await fleet.proposeMission({objective:'Inspect the marked block',workers:['SurveyBot']});
  assert.equal(result.tasks[0].steps[0].kind,'inspect');
  assert.equal(fleet.missions.snapshot().length,0);
});

test('AI proposal rejects unsupported actions and secret input', async t=>{
  const fleet=setup(t,{tasks:[{steps:[{kind:'activate',item:'lever',point:[1,64,1]}]}]});
  await assert.rejects(fleet.proposeMission({objective:'Check the lever',workers:['SurveyBot']}),/unsupported/);
  fleet.passwords.set('cache','private-password');
  await assert.rejects(fleet.proposeMission({objective:'private-password',workers:['SurveyBot']}),/Sensitive/);
});

test('Ollama endpoint accepts a custom local port and rejects remote hosts', async () => {
  const { ollamaEndpoint }=await import('../src/brain.js');
  const previous=process.env.BLOCKFLEET_OLLAMA_URL;
  try {
    process.env.BLOCKFLEET_OLLAMA_URL='http://127.0.0.1:11500';
    assert.equal(ollamaEndpoint(), 'http://127.0.0.1:11500/api/generate');
    process.env.BLOCKFLEET_OLLAMA_URL='http://example.com:11434';
    assert.throws(()=>ollamaEndpoint(),/local HTTP origin/);
  } finally {
    if (previous === undefined) delete process.env.BLOCKFLEET_OLLAMA_URL;
    else process.env.BLOCKFLEET_OLLAMA_URL=previous;
  }
});
