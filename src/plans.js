import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validatePlan } from './jobs.js';

export const MAX_STEPS = 4096;

function coords(value) {
  const p = Array.isArray(value) ? value : String(value ?? '').trim().split(/\s+/).map(Number);
  if (p.length !== 3 || !p.every(Number.isInteger) || Math.abs(p[0]) > 29999984 || p[1] < -64 || p[1] > 319 || Math.abs(p[2]) > 29999984) {
    throw new Error('Invalid X Y Z');
  }
  return p;
}

export function planSteps(request) {
  if (request.permission !== true) throw new Error('Confirm permission first');
  if (request.workforceSteps) return checked(request.workforceSteps);
  if (request.area) {
    const { kind, item } = request.area;
    if (!['inspect', 'mine-match', 'harvest-match'].includes(kind)) throw new Error('Invalid area action');
    const a = coords(request.area.from), b = coords(request.area.to);
    const low = a.map((v, i) => Math.min(v, b[i]));
    const high = a.map((v, i) => Math.max(v, b[i]));
    const volume = high.reduce((n, v, i) => n * (v - low[i] + 1), 1);
    if (volume > MAX_STEPS) throw new Error('Area exceeds 4096 blocks');
    const steps = [];
    for (let y = low[1]; y <= high[1]; y++) {
      for (let z = low[2]; z <= high[2]; z++) {
        for (let x = low[0]; x <= high[0]; x++) steps.push({ kind, item, point: [x,y,z] });
      }
    }
    return checked(steps);
  }
  if (request.blueprint) {
    const origin = coords(request.blueprint.origin);
    const blocks = request.blueprint.blocks;
    if (!Array.isArray(blocks) || !blocks.length || blocks.length > MAX_STEPS) throw new Error('Blueprint requires 1–4096 blocks');
    const supply = request.blueprint.supply == null ? null : coords(request.blueprint.supply);
    const used = new Set();
    const steps = blocks.map(b => {
      if (!b || !Array.isArray(b.point) || b.point.length !== 3 || !b.point.every(n => Number.isInteger(n) && Math.abs(n) <= 4096)) throw new Error('Invalid relative point');
      const p = coords(b.point.map((v,i) => v+origin[i]));
      if (used.has(p.join(','))) throw new Error('Duplicate blueprint position');
      used.add(p.join(','));
      if (supply && p.every((v,i)=>v===supply[i])) throw new Error('Supply chest overlaps build');
      return { kind:'place', point:p, item:b.item, ...(supply ? {supply} : {}) };
    });
    steps.sort((a,b) => a.point[1]-b.point[1] || a.point[0]-b.point[0] || (a.point[0]%2===0 ? a.point[2]-b.point[2] : b.point[2]-a.point[2]));
    return checked(steps);
  }
  return validatePlan(request);
}

function checked(steps) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS) throw new Error('Invalid plan size');
  const result = [];
  for (let i=0; i<steps.length; i+=128) result.push(...validatePlan({permission:true,steps:steps.slice(i,i+128)}));
  return result;
}

export class JobJournal {
  constructor(dir, profile) {
    this.dir = join(dir, 'jobs');
    mkdirSync(this.dir, { recursive:true, mode:0o700 });
    this.file = join(this.dir, `${profile.expectedName.toLowerCase()}.json`);
    this.server = `${profile.host}:${profile.port}`;
    this.account = profile.cache;
  }

  read() {
    let row;
    try { row=JSON.parse(readFileSync(this.file,'utf8')); }
    catch (e) { if(e.code==='ENOENT') return null; throw e; }
    if (row.server !== this.server || row.account !== this.account) return null;
    row.steps = checked(row.steps);
    if (!Number.isInteger(row.done) || row.done<0 || row.done>row.steps.length || !['queued','running','completed','failed','cancelled'].includes(row.state)) throw new Error('Invalid saved job');
    return row;
  }

  write(row) {
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({...row,server:this.server,account:this.account})+'\n', {mode:0o600,flag:'wx'});
      renameSync(tmp,this.file);
    } finally { try { unlinkSync(tmp); } catch(e) { if(e.code!=='ENOENT') throw e; } }
  }

  archive() {
    if (!existsSync(this.file)) throw new Error('No saved job to archive');
    const destination = `${this.file}.${randomUUID()}.reviewed`;
    renameSync(this.file, destination);
    return destination;
  }

  resume(skipUncertain) {
    const row = this.read();
    if (!row || row.state==='completed' || row.done===row.steps.length) throw new Error('No interrupted job');
    const uncertain = row.inFlight === true;
    if (uncertain && skipUncertain !== true) throw new Error('Review the interrupted action first; explicitly skip it if already handled');
    const offset = row.done + (uncertain ? 1 : 0);
    if (offset >= row.steps.length) throw new Error('No steps remain');
    return row.steps.slice(offset);
  }
}
