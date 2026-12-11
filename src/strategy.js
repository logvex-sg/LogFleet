import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ollamaEndpoint } from './brain.js';

const empty = () => ({ sessions: 0, deaths: 0, damage: 0, placements: 0, attacks: 0, recoveries: 0 });

export class History {
  constructor(dir, cache) {
    this.file = join(dir, `arena-${cache}.json`);
    this.stats = empty();
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      for (const key of Object.keys(this.stats)) {
        if (Number.isFinite(saved[key]) && saved[key] >= 0) this.stats[key] = saved[key];
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Invalid arena history');
    }
  }

  add(key, amount = 1) {
    if (!Object.hasOwn(this.stats, key) || !Number.isFinite(amount) || amount <= 0) return;
    const next = { ...this.stats, [key]: this.stats[key] + amount };
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(next) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(temp, this.file);
      this.stats = next;
    } finally {
      try { unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }

  healthFloor() {
    return Math.min(16, 12 + Math.ceil(4 * this.stats.deaths / Math.max(1, this.stats.sessions)));
  }
}

export class Strategy {
  constructor(model, request = fetch, report = () => {}) {
    if (!/^[\w.:-]{1,100}$/.test(model)) throw new Error('Invalid Ollama model');
    this.model = model;
    this.request = request;
    this.report = report;
    this.mode = 'normal';
    this.next = 0;
  }

  update(snapshot) {
    if (this.pending || Date.now() < this.next) return;
    this.next = Date.now() + 20000;
    const controller = new AbortController();
    this.controller = controller;
    this.pending = this.query(snapshot, controller.signal).then(mode => {
      if (!controller.signal.aborted) this.mode = mode;
    }).catch(() => {
      if (!controller.signal.aborted) {
        this.mode = 'normal';
        this.report('Ollama unavailable; local decisions active');
      }
    }).finally(() => { this.pending = null; });
  }

  async query(snapshot, signal) {
    const result = await this.request(ollamaEndpoint(), {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model, stream: false, format: 'json', options: { num_predict: 32, temperature: 0 },
        prompt: 'Minecraft practice arena supervisor. Choose normal, recover, or restock. Return only JSON {"mode":"normal"}. Prefer recovery if health is low. Never issue commands. State: ' + JSON.stringify(snapshot) })
    });
    if (!result.ok) throw new Error('Ollama request failed');
    const data = await result.json();
    const mode = JSON.parse(data.response).mode;
    if (!['normal', 'recover', 'restock'].includes(mode)) throw new Error('Invalid strategy');
    return mode;
  }

  stop() {
    this.controller?.abort();
    this.mode = 'normal';
  }
}
