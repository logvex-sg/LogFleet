import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { planSteps } from './plans.js';
import { Warehouse } from './warehouse.js';

const roles = new Set(['builder', 'logistics', 'supply', 'transportation', 'stasis', 'maintenance', 'survey']);

export class Missions {
  constructor(profiles, fleet) {
    this.profiles = profiles;
    this.fleet = fleet;
    this.file = join(profiles.dir, 'missions.json');
    this.missions = [];
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!Array.isArray(saved) || saved.length > 32) throw new Error('Invalid missions file');
      this.missions = saved.map(mission => ({...mission, state: mission.state === 'running' ? 'paused' : mission.state,
        tasks: mission.tasks.map(task => task.state === 'running' ? {...task, state: 'attention', error: 'Interrupted action: inspect job journal and inventory'} : task)}));
      this.save();
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  save() {
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try { writeFileSync(tmp, JSON.stringify(this.missions) + '\n', {mode:0o600, flag:'wx'}); renameSync(tmp, this.file); }
    finally { try { unlinkSync(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }

  create(request) {
    if (request.permission !== true) throw new Error('Confirm server permits automation');
    if (this.missions.length >= 32) throw new Error('Mission limit reached');
    const names = request.workers;
    if (!Array.isArray(names) || !names.length || names.length > 32) throw new Error('Select 1–32 workers');
    const workers = [...new Set(names.map(name => this.profiles.get(name).expectedName))];
    const input = request.tasks;
    if (!Array.isArray(input) || !input.length || input.length > 128) throw new Error('Mission requires 1–128 tasks');
    const ids = new Set();
    const tasks = input.map((task, index) => {
      const id = String(task.id || `task-${index + 1}`);
      if (!/^[\w-]{1,40}$/.test(id) || ids.has(id)) throw new Error('Invalid or duplicate task ID');
      ids.add(id);
      const requires = task.requires || [];
      if (!Array.isArray(requires) || requires.some(role => !roles.has(role))) throw new Error('Invalid worker capability');
      const dependencies = task.dependencies || [];
      if (!Array.isArray(dependencies) || dependencies.some(dep => typeof dep !== 'string')) throw new Error('Invalid dependencies');
      const priority = Number(task.priority ?? 0);
      if (!Number.isInteger(priority) || priority < -100 || priority > 100) throw new Error('Invalid priority');
      const timeoutMs = Number(task.timeoutMs ?? 300000);
      if (!Number.isInteger(timeoutMs) || timeoutMs < 5000 || timeoutMs > 3600000) throw new Error('Invalid task timeout');
      let delivery=null;
      if (task.delivery) {
        if (task.steps || task.blueprint || task.area) throw new Error('Delivery cannot include job steps');
        const warehouse=this.fleet.warehouse ??= new Warehouse(this.profiles,this.fleet);
        const {source,destination,item,count}=warehouse.validateRequest({...task.delivery,permission:true,workers});
        if (workers.some(name=>{
          const profile=this.profiles.get(name);
          return `${profile.host}:${profile.port}`!==source.server;
        })) throw new Error('Delivery mission workers must use the storage server');
        delivery={source:source.label,destination:destination.label,item,count};
      }
      const steps = delivery ? [] : planSteps({permission:true, steps:task.steps, blueprint:task.blueprint, area:task.area});
      return {id, label:String(task.label || id).slice(0,60), requires, dependencies, priority, timeoutMs, steps, delivery, state:'queued', worker:null, error:''};
    });
    for (const task of tasks) for (const dep of task.dependencies) if (!ids.has(dep) || dep === task.id) throw new Error('Unknown or self dependency');
    const visited = new Set(), visiting = new Set();
    const byId = new Map(tasks.map(task => [task.id, task]));
    const visit = id => { if (visiting.has(id)) throw new Error('Dependency cycle'); if (visited.has(id)) return;
      visiting.add(id); for (const dep of byId.get(id).dependencies) visit(dep); visiting.delete(id); visited.add(id); };
    for (const task of tasks) visit(task.id);
    for (const task of tasks) if (!workers.some(name => task.requires.every(role => (this.profiles.get(name).capabilities || []).includes(role)))) throw new Error(`No selected worker has capabilities for ${task.id}`);
    const mission = {id:randomUUID(), label:String(request.label || 'Mission').slice(0,60), workers, state:'paused', tasks, created:Date.now()};
    if (request.dryRun === true) return mission;
    this.missions.push(mission); this.save(); return this.snapshot();
  }

  snapshot() {
    return this.missions.map(m => ({...m, tasks:m.tasks.map(({steps, ...task}) => ({...task,
      worker:task.requestId ? this.fleet.warehouse?.requests.find(row=>row.id===task.requestId)?.worker || task.worker : task.worker,
      total:task.delivery ? 1 : steps.length}))}));
  }

  find(id) { const mission = this.missions.find(m => m.id === id); if (!mission) throw new Error('Unknown mission'); return mission; }

  start(id) {
    const mission = this.find(id);
    if (!['paused', 'attention'].includes(mission.state)) throw new Error('Mission cannot start');
    if (mission.tasks.some(t => t.state === 'attention')) throw new Error('Review interrupted tasks first');
    mission.state = 'running'; mission.started ??= Date.now(); this.save();
    for (const name of mission.workers) if (this.fleet.status?.(name) === 'offline') this.fleet.start(name, false);
    this.pump(mission); return this.snapshot();
  }

  pause(id) { const m=this.find(id); if (m.state !== 'running') throw new Error('Mission is not running'); m.state='paused'; this.save(); return this.snapshot(); }

  cancel(id) {
    const m=this.find(id); m.state='cancelled'; m.finished ??= Date.now();
    for (const task of m.tasks) {
      if (task.state === 'running' && task.delivery) this.fleet.warehouse?.cancel(task.requestId);
      else if (task.state === 'running') this.fleet.get(task.worker)?.jobs?.stop?.();
      if (task.state === 'queued') task.state='cancelled';
    }
    this.save(); return this.snapshot();
  }

  review(id, taskId) {
    const m=this.find(id), task=m.tasks.find(t=>t.id===taskId);
    if (!task || task.state !== 'attention') throw new Error('No task requiring review');
    task.state='cancelled'; task.error='Skipped after operator review';
    return this.cancel(id);
  }

  archive(id) {
    const mission=this.find(id);
    if (!['completed','cancelled'].includes(mission.state) || mission.tasks.some(task=>task.state==='running')) throw new Error('Wait for the mission to finish or cancel');
    const directory=join(this.profiles.dir,'mission-archive');
    mkdirSync(directory,{recursive:true,mode:0o700});
    const file=join(directory,`${randomUUID()}.json`);
    writeFileSync(file,JSON.stringify(mission)+'\n',{mode:0o600,flag:'wx'});
    this.missions=this.missions.filter(row=>row!==mission);
    this.save();
    return this.snapshot();
  }

  pump(m) {
    if (m.state !== 'running') return;
    const done = new Set(m.tasks.filter(t => t.state === 'completed').map(t => t.id));
    const ready = m.tasks.filter(t => t.state === 'queued' && t.dependencies.every(dep => done.has(dep)))
      .sort((a,b) => b.priority-a.priority);
    for (const task of ready) {
      if (task.delivery) {
        task.state='running'; task.error=''; this.save();
        try {
          const warehouse=this.fleet.warehouse ??= new Warehouse(this.profiles,this.fleet);
          warehouse.start();
          warehouse.request({permission:true,...task.delivery,workers:m.workers});
          task.requestId=warehouse.requests.at(-1).id; this.save();
          const watchdog=setTimeout(() => {
            if (task.state==='running') { task.error='Delivery timed out; inspect containers and inventory'; warehouse.cancel(task.requestId); }
          },task.timeoutMs);
          watchdog.unref?.();
          warehouse.wait(task.requestId).then(row=>{
            clearTimeout(watchdog); task.worker=row.worker;
            task.state=m.state==='cancelled' ? 'cancelled' : 'completed';
            this.save(); this.pump(m);
          },error=>{
            clearTimeout(watchdog);
            task.state=m.state==='cancelled' ? 'cancelled' : 'attention';
            task.error=task.error || String(error.message || error);
            if (m.state!=='cancelled') m.state='attention';
            this.save();
          });
        } catch (error) {
          task.state='attention'; task.error=error.message; m.state='attention'; this.save();
        }
        continue;
      }
      const name = m.workers.find(name => {
        const worker=this.fleet.get(name);
        const caps=this.profiles.get(name).capabilities || [];
        return worker?.state === 'online' && !worker.jobs?.busy && !worker.flight?.running && !worker.arena?.running &&
          !worker.route && !worker.missionTask && !worker.warehouseRequest && task.requires.every(role => caps.includes(role));
      });
      if (!name) continue;
      const worker=this.fleet.get(name);
      worker.missionTask=task.id; worker.missionId=m.id;
      task.worker=name; task.state='running'; task.error=''; this.save();
      try {
        const run=this.fleet.startJobs(name, {permission:true, workforceSteps:task.steps, missionId:m.id});
        const watchdog=setTimeout(() => {
          if (task.state === 'running') { task.error='Task timed out; inspect saved job and inventory'; worker.jobs?.stop?.(); }
        }, task.timeoutMs);
        watchdog.unref?.();
        Promise.resolve(run).then(() => {
          clearTimeout(watchdog);
          worker.missionTask=null; worker.missionId=null;
          task.state=worker.jobs?.state === 'completed' ? 'completed' : 'attention';
          task.error=task.state === 'attention' ? task.error || worker.jobs?.error || 'Review interrupted job' : '';
          if (m.state === 'cancelled') task.state='cancelled';
          this.save(); this.pump(m);
        }, error => {
          clearTimeout(watchdog);
          worker.missionTask=null; worker.missionId=null; task.state='attention'; task.error=String(error.message || error);
          m.state='attention'; this.save();
        });
      } catch (error) {
        worker.missionTask=null; worker.missionId=null; task.state='attention'; task.error=error.message; m.state='attention'; this.save();
      }
    }
    if (m.tasks.every(t=>t.state==='completed')) { m.state='completed'; m.finished ??= Date.now(); this.save(); }
    else if (m.tasks.some(t=>t.state==='attention')) { m.state='attention'; this.save(); }
  }
}
