import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { JobJournal } from './plans.js';

const itemName = /^[a-z0-9_]{1,80}$/;
const labelName = /^[a-zA-Z0-9 _-]{1,40}$/;
function position(value) {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isInteger) ||
      Math.abs(value[0]) > 29999984 || Math.abs(value[2]) > 29999984 || value[1] < -64 || value[1] > 319) throw new Error('Invalid storage coordinates');
  return value;
}

export class Warehouse {
  constructor(profiles, fleet) {
    this.profiles=profiles; this.fleet=fleet;
    this.file=join(profiles.dir,'warehouse.json');
    this.locations=[]; this.requests=[]; this.running=true; this.waiters=new Map();
    try {
      const saved=JSON.parse(readFileSync(this.file,'utf8'));
      if (!Array.isArray(saved.locations) || !Array.isArray(saved.requests) || saved.locations.length > 64 || saved.requests.length > 256) throw new Error('Invalid warehouse file');
      this.locations=saved.locations;
      this.requests=saved.requests.map(row => row.state === 'running' ? {...row,state:'review',error:'Interrupted transfer: inspect both containers and inventory'} : row);
      this.save();
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  save() {
    const tmp=`${this.file}.${randomUUID()}.tmp`;
    try { writeFileSync(tmp,JSON.stringify({locations:this.locations,requests:this.requests})+'\n',{mode:0o600,flag:'wx'}); renameSync(tmp,this.file); }
    finally { try { unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    for (const row of this.requests) {
      if (!['completed','review','skipped','cancelled'].includes(row.state)) continue;
      const waiters=this.waiters.get(row.id) || [];
      this.waiters.delete(row.id);
      for (const waiter of waiters) row.state==='completed' ? waiter.resolve(row) : waiter.reject(new Error(row.error || `Delivery ${row.state}`));
    }
  }
  snapshot() { return {locations:this.locations,requests:this.requests}; }
  location(input) {
    const name=String(input.label || '').trim();
    if (!labelName.test(name) || this.locations.some(row=>row.label.toLowerCase()===name.toLowerCase()) || this.locations.length>=64) throw new Error('Invalid or duplicate storage name');
    const profile=this.profiles.get(input.worker);
    const point=position(input.point);
    if (this.locations.some(row=>row.server===`${profile.host}:${profile.port}` && row.point.join()===point.join())) throw new Error('Storage coordinates already indexed');
    this.locations.push({label:name,server:`${profile.host}:${profile.port}`,point});
    this.save(); return this.snapshot();
  }
  validateRequest(input) {
    if (input.permission !== true) throw new Error('Confirm container and transport permission');
    const source=this.locations.find(row=>row.label===input.source), destination=this.locations.find(row=>row.label===input.destination);
    if (!source || !destination || source===destination || source.server!==destination.server || source.point.join()===destination.point.join()) throw new Error('Select distinct storage locations on one server');
    const item=String(input.item || ''), count=Number(input.count);
    if (!itemName.test(item) || !Number.isInteger(count) || count<1 || count>64 || /shulker_box$/.test(item)) throw new Error('Request 1–64 ordinary items');
    if (input.workers != null && !Array.isArray(input.workers)) throw new Error('Invalid delivery workers');
    const workers=input.workers == null ? null : [...new Set(input.workers.map(name=>this.profiles.get(name).expectedName))];
    if (workers && (!workers.length || workers.length>32 || !workers.some(name=>{
      const profile=this.profiles.get(name);
      return `${profile.host}:${profile.port}`===source.server && profile.capabilities?.some(role=>role==='supply' || role==='logistics');
    }))) throw new Error('Select a supply or logistics worker on the storage server');
    return {source,destination,item,count,workers};
  }
  request(input) {
    if (this.requests.length>=256) throw new Error('Material request limit reached');
    const {source,destination,item,count,workers}=this.validateRequest(input);
    if (this.requests.some(row=>['queued','running'].includes(row.state) && row.source===source.label && row.destination===destination.label && row.item===item && row.count===count)) throw new Error('Duplicate active material request');
    const request={id:randomUUID(),source:source.label,destination:destination.label,server:source.server,item,count,workers,state:'queued',worker:null,error:''};
    this.requests.push(request); this.save(); this.pump(); return this.snapshot();
  }
  wait(id) {
    const row=this.requests.find(row=>row.id===id);
    if (!row) return Promise.reject(new Error('Unknown material request'));
    if (row.state==='completed') return Promise.resolve(row);
    if (['review','skipped','cancelled'].includes(row.state)) return Promise.reject(new Error(row.error || `Delivery ${row.state}`));
    return new Promise((resolve,reject)=>this.waiters.set(id,[...(this.waiters.get(id) || []),{resolve,reject}]));
  }
  cancel(id) {
    const row=this.requests.find(row=>row.id===id);
    if (!row || !['queued','running'].includes(row.state)) return;
    const running=row.state==='running';
    row.state=running ? 'review' : 'cancelled';
    row.error=running ? 'Interrupted transfer: inspect both containers and inventory' : 'Delivery cancelled before starting';
    if (running) this.fleet.get(row.worker)?.jobs?.stop?.();
    this.save();
  }
  start() { this.running=true; this.pump(); return this.snapshot(); }
  stop() { this.running=false; for (const row of this.requests.filter(row=>row.state==='running')) this.fleet.get(row.worker)?.jobs?.stop?.(); return this.snapshot(); }
  review(id) {
    const row=this.requests.find(row=>row.id===id);
    if (!row || row.state!=='review') throw new Error('No interrupted transfer to review');
    if (row.worker && this.fleet.get(row.worker)?.jobs?.busy) throw new Error('Wait for the delivery action to stop');
    row.state='skipped'; row.error='Skipped after operator review'; this.save(); return this.snapshot();
  }
  pump() {
    if (!this.running) return;
    for (const row of this.requests.filter(row=>row.state==='queued')) {
      const source=this.locations.find(location=>location.label===row.source);
      const destination=this.locations.find(location=>location.label===row.destination);
      if (!source || !destination) { row.state='review'; row.error='Storage location missing'; this.save(); continue; }
      if (this.requests.some(other=>other!==row && other.state==='running' && [other.source,other.destination].some(label=>label===row.source || label===row.destination))) continue;
      const profile=[...this.profiles.rows.values()].find(profile=>`${profile.host}:${profile.port}`===row.server && profile.capabilities?.some(role=>role==='supply' || role==='logistics') &&
        (!row.workers || row.workers.includes(profile.expectedName)) &&
        this.fleet.get(profile.expectedName)?.state==='online' && !this.fleet.get(profile.expectedName)?.jobs?.busy && !this.fleet.get(profile.expectedName)?.missionTask && !this.fleet.get(profile.expectedName)?.warehouseRequest &&
        !this.fleet.get(profile.expectedName)?.route && !this.fleet.get(profile.expectedName)?.flight?.running && !this.fleet.get(profile.expectedName)?.arena?.running &&
        !(profile.auth==='offline' && profile.autoLogin && !this.fleet.get(profile.expectedName)?.loginSent));
      if (!profile) continue;
      const worker=this.fleet.get(profile.expectedName);
      const journal=new JobJournal(this.profiles.dir, profile);
      let saved;
      try { saved=journal.read(); } catch (error) { row.state='review'; row.error=`Job journal: ${error.message}`; this.save(); continue; }
      if (saved && saved.state !== 'completed') { row.state='review'; row.error='Review saved worker job before transfer'; this.save(); continue; }
      worker.warehouseRequest=row.id; row.worker=profile.expectedName; row.state='running'; this.save();
      const steps=[{kind:'stock',item:row.item,count:row.count,point:source.point},
        {kind:'withdraw',item:row.item,count:row.count,point:source.point},
        {kind:'deposit',item:row.item,count:row.count,point:destination.point}];
      try {
        Promise.resolve(this.fleet.startJobs(row.worker,{permission:true,workforceSteps:steps,warehouseId:row.id})).then(()=>{
          worker.warehouseRequest=null;
          if (row.state==='running') {
            row.state=worker.jobs?.state==='completed' ? 'completed' : 'review';
            row.error=row.state==='review' ? worker.jobs?.error || 'Review uncertain transfer' : '';
          }
          this.save(); this.pump();
        },error=>{ worker.warehouseRequest=null; if (row.state==='running') { row.state='review'; row.error=String(error.message || error); } this.save(); });
      } catch (error) { worker.warehouseRequest=null; row.state='review'; row.error=error.message; this.save(); }
    }
  }
}
