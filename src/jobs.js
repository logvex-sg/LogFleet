const kinds = new Set(['walk', 'inspect', 'verify', 'mine', 'place', 'harvest', 'deposit', 'withdraw', 'craft', 'equip', 'eat', 'wait', 'look', 'fish', 'activate', 'mine-match', 'harvest-match', 'stock']);
const atBlock = new Set(['inspect', 'verify', 'mine', 'place', 'harvest', 'deposit', 'withdraw', 'activate', 'mine-match', 'harvest-match', 'stock']);
const itemKinds = new Set(['verify', 'mine', 'place', 'deposit', 'withdraw', 'craft', 'equip', 'eat', 'activate', 'mine-match', 'stock']);
const air = new Set(['air', 'cave_air', 'void_air']);
const containers = /^(chest|trapped_chest|barrel|(?:[a-z_]+_)?shulker_box)$/;
const crops = { wheat: ['wheat_seeds', 7], carrots: ['carrot', 7], potatoes: ['potato', 7], beetroots: ['beetroot_seeds', 3] };
const foods = new Set(['bread', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton', 'cooked_cod', 'cooked_salmon', 'baked_potato', 'carrot', 'apple', 'golden_carrot', 'melon_slice', 'cookie', 'pumpkin_pie', 'beetroot']);

function point(value) {
  const p = Array.isArray(value) ? value : String(value ?? '').trim().split(/\s+/).map(Number);
  if (p.length !== 3 || !p.every(Number.isInteger) || Math.abs(p[0]) > 29999984 || p[1] < -64 || p[1] > 319 || Math.abs(p[2]) > 29999984) throw new Error('Invalid X Y Z');
  return p;
}

export function validatePlan(request) {
  if (request.permission !== true) throw new Error('Confirm permission to automate in your own area');
  const steps = request.steps;
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 128) throw new Error('Enter 1–128 steps');
  return steps.map(raw => {
    if (!raw || !kinds.has(raw.kind)) throw new Error('Unknown job');
    const kind = raw.kind;
    const step = { kind };
    if (atBlock.has(kind) || kind === 'walk' || kind === 'look' || (kind === 'craft' && raw.point != null && raw.point !== '')) step.point = point(raw.point);
    if (itemKinds.has(kind)) {
      if (typeof raw.item !== 'string' || !/^[a-z0-9_]{1,80}$/.test(raw.item)) throw new Error('Enter an item or block ID');
      step.item = raw.item;
    }
    if (['deposit', 'withdraw', 'craft', 'wait'].includes(kind)) {
      step.count = Number(raw.count ?? 1);
      if (!Number.isInteger(step.count) || step.count < 1 || step.count > (kind === 'wait' ? 60 : 64)) throw new Error('Invalid count');
    }
    if (kind === 'stock') {
      step.count = Number(raw.count ?? 0);
      if (!Number.isInteger(step.count) || step.count < 0 || step.count > 1024) throw new Error('Invalid stock count');
    }
    if (kind === 'place' && raw.supply != null) {
      step.supply = point(raw.supply);
      if (step.supply.every((v,i)=>v===step.point[i])) throw new Error('Supply chest overlaps placement');
    }
    if (kind === 'equip') {
      step.slot = raw.slot || 'hand';
      if (!['hand', 'off-hand', 'head', 'torso', 'legs', 'feet'].includes(step.slot)) throw new Error('Invalid equipment slot');
    }
    return step;
  });
}

function vector(bot, p) {
  const v = bot.entity.position;
  return v.offset(p[0] - v.x, p[1] - v.y, p[2] - v.z);
}

export class Jobs {
  constructor(worker, steps, current, report = () => {}, checkpoint = () => {}, lock = async () => () => {}) {
    this.worker = worker;
    this.bot = worker.bot;
    this.steps = steps;
    this.current = current;
    this.report = report;
    this.state = 'queued';
    this.index = 0;
    this.busy = true;
    this.cancelled = false;
    this.results = [];
    this.checkpoint = checkpoint;
    this.lock = lock;
    this.inFlight = false;
  }

  check() {
    if (this.cancelled || !this.current()) throw new Error('Job cancelled');
  }

  stop() {
    if (!this.busy || this.cancelled) return;
    this.cancelled = true;
    this.state = 'stopping';
    this.cancelWait?.();
    try { this.bot.pathfinder?.setGoal(null); } catch {}
    try { this.bot.stopDigging?.(); } catch {}
    try { this.bot.deactivateItem?.(); } catch {}
    try { this.window?.close(); } catch {}
  }

  async call(fn) {
    this.check();
    const result = await fn();
    this.check();
    return result;
  }

  async run() {
    try {
      for (const step of this.steps) {
        this.check();
        this.state = `${this.index + 1}/${this.steps.length} ${step.kind}`;
        this.inFlight = true;
        this.checkpoint(this.progress('running'));
        const detail = await this.execute(step);
        this.check();
        this.results.push({ kind: step.kind, detail: typeof detail === 'string' ? detail : 'done' });
        this.index++;
        this.inFlight = false;
        this.checkpoint(this.progress('running'));
        this.report(`${step.kind}: ${typeof detail === 'string' ? detail : 'done'}`);
      }
      this.state = 'completed';
      this.checkpoint(this.progress(this.state));
    } catch (error) {
      this.state = this.cancelled || !this.current() ? 'cancelled' : 'failed';
      this.error = String(error.message || error).slice(0, 200);
      try { this.checkpoint(this.progress(this.state)); } catch (e) { this.report(`Checkpoint: ${e.message}`); }
      this.report(`${this.state}: ${this.error}`);
    } finally {
      this.busy = false;
      try { this.window?.close(); } catch {}
      this.window = null;
    }
  }

  async near(p, radius = 2) {
    await this.call(() => this.bot.pathfinder.goto(new this.worker.goals.GoalNear(...p, radius)));
  }

  block(p) {
    this.check();
    const block = this.bot.blockAt(vector(this.bot, p));
    if (!block) throw new Error('Block is not loaded');
    return block;
  }

  stack(name) {
    const item = this.bot.inventory.items().find(i => i.name === name);
    if (!item) throw new Error(`Missing ${name}`);
    return item;
  }

  count(name) {
    return this.bot.inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0);
  }

  async openLockedContainer(point, block) {
    const release = await this.lock(point);
    try {
      this.check();
      const window = await this.bot.openContainer(block);
      this.releaseWindowLock = release;
      return window;
    } catch (error) { release(); throw error; }
  }

  closeContainer(window) {
    try { window.close(); }
    finally { this.releaseWindowLock?.(); this.releaseWindowLock = null; this.window = null; }
  }

  async refill(step) {
    if (!step.supply || this.count(step.item)) return;
    await this.near(step.supply);
    const block = this.block(step.supply);
    if (!['chest', 'trapped_chest', 'barrel'].includes(block.name)) throw new Error('Supply chest or barrel expected');
    const item = this.bot.registry.itemsByName[step.item];
    if (!item) throw new Error('Unknown supply item');
    this.check();
    const window = await this.openLockedContainer(step.supply, block);
    this.window = window;
    try {
      this.check();
      const stacks = window.containerItems().filter(i => i.name === step.item);
      if (stacks.some(i => i.nbt || i.components?.length || i.componentMap?.size) || /shulker_box$/.test(step.item)) throw new Error('Metadata-bearing supplies require manual transfer');
      const needed = this.steps.slice(this.index).filter(s => s.kind === 'place' && s.item === step.item && s.supply?.every((v,i)=>v===step.supply[i])).length;
      const count = Math.min(64, item.stackSize || 64, needed, stacks.reduce((n,i)=>n+i.count,0));
      if (!count) throw new Error(`Missing supply: ${step.item}`);
      const before = this.count(step.item);
      const containerBefore = stacks.reduce((n,i)=>n+i.count,0);
      await this.call(() => window.withdraw(item.id, null, count));
      if (this.count(step.item) !== before+count) throw new Error('Supply transfer not verified');
      if (window.containerItems().filter(i=>i.name===step.item).reduce((n,i)=>n+i.count,0) !== containerBefore-count) throw new Error('Supply container count not verified');
    } finally { this.closeContainer(window); }
  }

  async put(p, name) {
    const target = this.block(p);
    if (target.name === name) return 'already placed';
    if (!air.has(target.name)) throw new Error('Target is occupied');
    const offsets = [[0,-1,0], [1,0,0], [-1,0,0], [0,0,1], [0,0,-1], [0,1,0]];
    const ref = offsets.map(([x,y,z]) => this.bot.blockAt(vector(this.bot, [p[0]+x,p[1]+y,p[2]+z]))).find(b => b?.boundingBox === 'block' && !containers.test(b.name));
    if (!ref) throw new Error('No solid placement support');
    const face = target.position.minus(ref.position);
    await this.call(() => this.bot.equip(this.stack(name), 'hand'));
    await this.call(() => this.bot.placeBlock(ref, face));
    if (this.block(p).name !== name) throw new Error('Placement not verified');
  }

  async execute(s) {
    const b = this.bot;
    if (s.kind === 'walk') { await this.near(s.point, 1); return; }
    if (s.kind === 'look') return this.call(() => b.lookAt(vector(b,s.point), true));
    if (s.kind === 'wait') {
      await this.call(() => new Promise(resolve => {
        const timer = setTimeout(resolve, s.count * 1000);
        this.cancelWait = () => { clearTimeout(timer); resolve(); };
      }));
      this.cancelWait = null;
      return;
    }
    if (s.kind === 'equip') return this.call(() => b.equip(this.stack(s.item), s.slot));
    if (s.kind === 'eat') {
      if (!foods.has(s.item)) throw new Error('Select ordinary food');
      await this.call(() => b.equip(this.stack(s.item), 'hand'));
      return this.call(() => b.consume());
    }
    if (s.kind === 'fish') {
      await this.call(() => b.equip(this.stack('fishing_rod'), 'hand'));
      return this.call(() => b.fish());
    }
    if (s.kind === 'place' && s.supply) {
      await this.near(s.point);
      const target = this.block(s.point);
      if (target.name === s.item) return 'already placed';
      if (!air.has(target.name)) throw new Error('Target is occupied');
      if (!this.count(s.item)) { await this.refill(s); await this.near(s.point); }
      return this.put(s.point,s.item);
    }
    if (s.point) await this.near(s.point);
    if (s.kind === 'inspect') return this.block(s.point).name;
    if (s.kind === 'verify') {
      const actual=this.block(s.point).name;
      if (actual !== s.item) throw new Error(`Verification mismatch at ${s.point.join(' ')}: expected ${s.item}, found ${actual}`);
      return actual;
    }
    if (s.kind === 'place') return this.put(s.point, s.item);
    if (s.kind === 'mine-match' || s.kind === 'harvest-match') {
      const block = this.block(s.point);
      if (s.kind === 'mine-match') {
        if (block.name !== s.item || containers.test(block.name)) return 'skipped';
        s = {...s, kind: 'mine'};
      } else {
        const crop = crops[block.name];
        if (!crop || Number(block.getProperties?.().age) !== crop[1]) return 'skipped';
        s = {...s, kind: 'harvest'};
      }
    }
    if (s.kind === 'mine' || s.kind === 'harvest') {
      const block = this.block(s.point);
      const crop = crops[block.name];
      if (s.kind === 'mine' && (block.name !== s.item || containers.test(block.name))) throw new Error('Unexpected block or protected container');
      if (s.kind === 'harvest' && (!crop || Number(block.getProperties?.().age) !== crop[1] || !this.count(crop[0]))) throw new Error('Crop not mature or no replanting seed');
      if (!b.canDigBlock(block)) throw new Error('Cannot reach block');
      if (s.kind === 'mine' && b.pathfinder.bestHarvestTool) {
        const tool = b.pathfinder.bestHarvestTool(block);
        if (tool) await this.call(() => b.equip(tool, 'hand'));
      }
      await this.call(() => b.dig(block, true));
      if (!air.has(this.block(s.point).name)) throw new Error('Dig not verified');
      if (s.kind === 'harvest') {
        await this.call(() => b.equip(this.stack(crop[0]), 'hand'));
        const soil = this.block([s.point[0], s.point[1]-1, s.point[2]]);
        if (soil.name !== 'farmland') throw new Error('Farmland missing');
        await this.call(() => b.placeBlock(soil, soil.position.offset(0,1,0).minus(soil.position)));
        if (this.block(s.point).name !== block.name) throw new Error('Replant not verified');
      }
      return;
    }
    if (s.kind === 'activate') {
      const block = this.block(s.point);
      if (block.name !== s.item || !/(_button|_door|_trapdoor|_fence_gate|^lever)$/.test(block.name)) throw new Error('Expected switch or door');
      return this.call(() => b.activateBlock(block));
    }
    const item = b.registry.itemsByName[s.item];
    if (!item) throw new Error('Unknown item');
    if (s.kind === 'craft') {
      const table = s.point ? this.block(s.point) : null;
      if (table && table.name !== 'crafting_table') throw new Error('Crafting table expected');
      const recipe = b.recipesFor(item.id, null, s.count, table)[0];
      if (!recipe) throw new Error('Recipe or materials unavailable');
      const times = Math.ceil(s.count / (recipe.result?.count || 1));
      const before = this.count(s.item);
      await this.call(() => b.craft(recipe, times, table));
      if (this.count(s.item) - before < s.count) throw new Error('Craft not verified');
      return;
    }
    if (s.kind === 'stock') {
      const block = this.block(s.point);
      if (!containers.test(block.name)) throw new Error('Container expected');
      this.check();
      const window = await this.openLockedContainer(s.point, block);
      this.window = window;
      try {
        this.check();
        const items = window.containerItems().filter(i => i.name === s.item);
        if (s.count && items.some(i => i.nbt || i.components?.length || i.componentMap?.size)) throw new Error('Metadata-bearing items require manual transfer');
        const count = items.reduce((n,i) => n+i.count,0);
        if (count < s.count) throw new Error(`Insufficient stock: ${s.item} (${count}/${s.count})`);
        return `${s.item}: ${count}`;
      } finally { this.closeContainer(window); }
    }
    if (s.kind === 'deposit' || s.kind === 'withdraw') {
      const block = this.block(s.point);
      if (!containers.test(block.name)) throw new Error('Container expected');
      this.check();
      const window = await this.openLockedContainer(s.point, block);
      this.window = window;
      try {
        this.check();
        const before = this.count(s.item);
        const containerBefore = window.containerItems().filter(i=>i.name===s.item).reduce((n,i)=>n+i.count,0);
        const source = s.kind === 'deposit' ? b.inventory.items() : window.containerItems();
        const stacks = source.filter(i => i.name === s.item);
        if (stacks.some(i => i.nbt || i.components?.length || i.componentMap?.size) || /shulker_box$/.test(s.item)) throw new Error('Metadata-bearing items require manual transfer');
        if (stacks.reduce((n,i) => n+i.count,0) < s.count) throw new Error('Insufficient items');
        await this.call(() => window[s.kind](item.id, null, s.count));
        if (this.count(s.item) !== before + (s.kind === 'deposit' ? -s.count : s.count)) throw new Error('Transfer not verified; inspect inventories before retry');
        if (window.containerItems().filter(i=>i.name===s.item).reduce((n,i)=>n+i.count,0) !== containerBefore + (s.kind === 'deposit' ? s.count : -s.count)) throw new Error('Container count not verified; inspect inventories before retry');
      } finally {
        this.closeContainer(window);
      }
    }
  }

  progress(state) {
    return {state, done:this.index, inFlight:this.inFlight, steps:this.steps, error:this.error || ''};
  }

  snapshot() {
    return { state: this.state, done: this.index, total: this.steps.length, busy: this.busy, error: this.error || '', results: this.results.slice() };
  }
}
