import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { planSteps, JobJournal } from './plans.js';
import { validatePlan } from './jobs.js';

const limit = 64;
const maxSteps = 16384;
const terminal = new Set(['completed', 'skipped']);

function validated(steps) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 4096) throw new Error('Invalid job size');
  const out = [];
  for (let i = 0; i < steps.length; i += 128) {
    out.push(...validatePlan({ permission: true, steps: steps.slice(i, i + 128) }));
  }
  return out;
}

export function kitSteps(input) {
  if (input.permission !== true) throw new Error('Confirm permission first');
  const count = Number(input.quantity ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 16) throw new Error('Quantity must be 1–16');
  const manifest = String(input.items ?? '').trim().split(/[;\n,]+/);
  if (manifest.length < 1 || manifest.length > 32) throw new Error('Enter 1–32 item types');
  const items = new Map();
  for (const line of manifest) {
    const match = /^([a-z0-9_]{1,80})\s+(\d{1,4})$/.exec(line.trim());
    if (!match) throw new Error('Use item count, separated by commas or newlines');
    const n = Number(match[2]) * count;
    if (n < 1 || n > 1024 || items.has(match[1])) throw new Error('Invalid or duplicate item quantity');
    if (input.stockOnly !== true && /shulker_box$/.test(match[1])) throw new Error('Shulker contents require manual transfer');
    items.set(match[1], n);
  }
  const steps = [];
  for (const [item, n] of items) {
    steps.push({ kind: 'stock', item, point: input.source, count: input.stockOnly === true ? 0 : n });
  }
  if (input.stockOnly !== true) {
    // Each batch is delivered before the next withdrawal.
    for (const [item, n] of items) {
      for (let left = n; left > 0; left -= 64) {
        const count = Math.min(left, 64);
        steps.push({ kind: 'withdraw', item, count, point: input.source });
        steps.push({ kind: 'deposit', item, count, point: input.destination });
      }
    }
  }
  const result = validated(steps);
  if (input.stockOnly !== true && result[0].point.join() === result.at(-1).point.join()) throw new Error('Use different source and destination containers');
  return result;
}

export class Workforce {
  constructor(profiles, fleet) {
    this.profiles = profiles;
    this.fleet = fleet;
    this.file = join(profiles.dir, 'workforce.json');
    this.rows = [];
    this.running = false;
    this.active = null;
    this.timer = null;
    this.message = '';
    try {
      const rows = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!Array.isArray(rows) || rows.length > limit) throw new Error('Invalid workforce file');
      this.rows = rows.map(row => {
        if (!/^[\w-]{1,16}$/.test(row.name) || typeof row.id !== 'string' || typeof row.label !== 'string' || !['queued','running','completed','review','skipped'].includes(row.state)) throw new Error('Invalid workforce entry');
        return { ...row, steps: validated(row.steps), state: row.state === 'running' ? 'review' : row.state,
          error: row.state === 'running' ? 'Interrupted; inspect saved job and inventory' : row.error || '' };
      });
      if (this.rows.reduce((n,r) => n + r.steps.length, 0) > maxSteps) throw new Error('Workforce file exceeds job limit');
      this.save();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  save() {
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(this.rows) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(tmp, this.file);
    } finally { try { unlinkSync(tmp); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
  }

  add(request) {
    if (this.running || this.active) throw new Error('Stop fleet before editing');
    if (request.permission !== true) throw new Error('Confirm permission first');
    const profile = this.profiles.get(request.name);
    const steps = request.kit ? kitSteps({ ...request.kit, permission: true }) : planSteps(request);
    if (this.rows.length >= limit || this.rows.reduce((n,r) => n + r.steps.length, 0) + steps.length > maxSteps) throw new Error('Workforce queue is full');
    const label = String(request.label || (request.kit ? 'Kit transfer' : 'Job')).trim().slice(0, 60);
    if (!label || /[\r\n\x00-\x1f]/.test(label)) throw new Error('Invalid job name');
    const row = { id: randomUUID(), name: profile.expectedName, account: profile.cache, server: `${profile.host}:${profile.port}`, label, steps, state: 'queued', error: '', done: 0 };
    this.rows.push(row);
    try { this.save(); } catch (error) { this.rows.pop(); throw error; }
    return this.snapshot();
  }

  snapshot() {
    return { running: this.running, message: this.message, rows: this.rows.map(({id,name,label,state,error,done,steps,stock}) => ({id,name,label,state,error,done,total:steps.length,stock:stock || []})) };
  }

  start(permission) {
    if (permission !== true) throw new Error('Confirm server and container permission first');
    if (this.running || this.active) throw new Error('Fleet already running or stopping');
    if (!this.rows.some(row => !terminal.has(row.state))) throw new Error('Queue is empty');
    if (this.rows.some(row => row.state === 'review')) throw new Error('Review interrupted jobs first');
    this.running = true;
    this.message = 'Starting';
    this.tick();
    if (this.running || this.active) {
      this.timer = setInterval(() => this.tick(), 500);
      this.timer.unref();
    }
  }

  stop() {
    this.running = false;
    this.message = 'Stopped';
    if (this.active) {
      this.active.job.stop();
      this.message = 'Stopping; review the interrupted job';
    } else this.clearTimer();
  }

  clearTimer() {
    clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    try { this.advance(); }
    catch (error) {
      this.running = false;
      this.message = String(error.message || error).slice(0, 200);
      if (this.active) this.active.job.stop();
      else this.clearTimer();
    }
  }

  advance() {
    if (this.active) {
      const { row, job, worker } = this.active;
      row.done = job.index;
      if (job.busy) {
        if (this.fleet.get(row.name) !== worker || worker.jobs !== job) job.stop();
        return;
      }
      row.state = job.state === 'completed' ? 'completed' : 'review';
      row.error = job.state === 'completed' ? '' : job.error || job.state;
      row.stock = job.results.filter(r => r.kind === 'stock').slice(-32).map(r => r.detail);
      this.save();
      this.active = null;
      if (row.state === 'review') {
        this.running = false;
        this.message = 'Review interrupted job before continuing';
      }
    }
    if (!this.running) { this.clearTimer(); return; }
    const row = this.rows.find(r => !terminal.has(r.state));
    if (!row) {
      this.running = false;
      this.message = 'All jobs finished';
      this.clearTimer();
      return;
    }
    if (row.state !== 'queued') throw new Error('Review interrupted job');
    const profile = this.profiles.get(row.name);
    if (profile.cache !== row.account || `${profile.host}:${profile.port}` !== row.server) throw new Error(`Account or server changed: ${row.name}`);
    const worker = this.fleet.get(row.name);
    if (!worker || worker.state !== 'online') {
      this.message = `Waiting for ${row.name} to connect and finish login`;
      return;
    }
    if (worker.profile.auth === 'offline' && worker.profile.autoLogin && !worker.loginSent) {
      this.message = `Waiting for ${row.name} to finish login`;
      return;
    }
    if (worker.jobs?.busy || worker.flight?.running || worker.flight?.busy || worker.arena?.running || worker.arena?.busy || worker.route || worker.bot.entity.elytraFlying) {
      this.message = `Waiting for ${row.name} to finish its current task`;
      return;
    }
    const previous = new JobJournal(this.profiles.dir, profile).read();
    if (previous && previous.state !== 'completed') throw new Error(`Review saved job for ${row.name} first`);
    row.state = 'running';
    this.save();
    try {
      this.fleet.startJobs(row.name, { permission: true, workforceSteps: row.steps, workforceId: row.id });
      this.active = { row, worker, job: worker.jobs };
      this.message = `${row.name}: ${row.label}`;
    } catch (error) {
      row.state = 'review';
      row.error = String(error.message || error).slice(0, 200);
      this.save();
      throw error;
    }
  }

  edit(action, id) {
    if (this.running || this.active) throw new Error('Stop fleet before editing');
    if (action === 'clear') this.rows = this.rows.filter(row => !terminal.has(row.state));
    else {
      const row = this.rows.find(r => r.id === id);
      if (!row) throw new Error('Select a job');
      if (action === 'remove' && row.state === 'queued') this.rows = this.rows.filter(r => r !== row);
      else if (action === 'skip' && row.state === 'review') {
        const profile = this.profiles.get(row.name);
        const journal = new JobJournal(this.profiles.dir, profile);
        const saved = journal.read();
        if (saved?.workforceId === row.id && saved.state !== 'completed') {
          if (this.fleet.get(row.name)?.jobs?.busy) throw new Error('Wait for the current job to stop');
          renameSync(journal.file, `${journal.file}.${randomUUID()}.reviewed`);
        }
        row.state = 'skipped';
      }
      else throw new Error('Action not available for this job');
    }
    this.save();
    return this.snapshot();
  }
}
