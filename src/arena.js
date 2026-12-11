const food = ['golden_apple', 'cooked_beef', 'cooked_porkchop', 'golden_carrot', 'bread'];
const armor = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather'];
const air = new Set(['air', 'cave_air', 'void_air']);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function arenaSettings(input) {
  const opponents = String(input.opponents ?? '').split(/[\s,]+/).filter(Boolean);
  if (input.permission !== true || !opponents.length || opponents.length > 32 || opponents.some(n => !/^[a-zA-Z0-9_]{1,16}$/.test(n))) {
    throw new Error('Confirm server permission and enter participating opponent names');
  }
  const supply = String(input.supply ?? '').trim();
  const xyz = supply ? supply.split(/[\s,]+/).map(Number) : null;
  if (xyz && (xyz.length !== 3 || xyz.some(n => !Number.isInteger(n) || Math.abs(n) > 29999984) || xyz[1] < -64 || xyz[1] > 319)) throw new Error('Invalid supply coordinates');
  return { opponents: new Set(opponents.map(n => n.toLowerCase())), supply: xyz, ai: input.ai === true, model: String(input.model || 'qwen2.5:3b') };
}

export class Arena {
  constructor(worker, settings, allies, report, ready) {
    this.worker = worker;
    this.bot = worker.bot;
    this.settings = settings;
    this.allies = allies;
    this.report = report;
    this.ready = ready;
    this.running = false;
    this.busy = false;
    this.state = 'Stopped';
    this.crystal = null;
    this.errors = 0;
  }

  start() {
    if (this.running || this.busy) throw new Error('Arena already active');
    this.history?.add('sessions');
    this.running = true;
    this.state = 'Starting';
    this.timer = setInterval(() => void this.tick(), 350);
    this.timer.unref();
    void this.tick();
  }

  stop() {
    this.running = false;
    this.strategy?.stop();
    clearInterval(this.timer);
    this.crystal = null;
    this.state = 'Stopped';
    try { this.halt(); } catch {}
    try { this.bot.deactivateItem?.(); } catch {}
  }

  halt() {
    this.bot.pathfinder?.setGoal?.(null);
    if (typeof this.bot.clearControlStates === 'function') this.bot.clearControlStates();
    else for (const control of ['forward','back','left','right','jump','sprint','sneak']) this.bot.setControlState?.(control,false);
  }

  active() {
    return this.running && this.ready() && this.bot.health > 0;
  }

  setState(state) {
    if (state !== this.state) this.report(state);
    this.state = state;
  }

  item(name) {
    return this.bot.inventory.items().find(i => i.name === name);
  }

  async equip(item, destination) {
    if (!this.active()) return false;
    await this.bot.equip(item, destination);
    return this.active();
  }

  entities() {
    return Object.values(this.bot.entities ?? {}).filter(e => e?.position && e.isValid !== false && e.id !== this.bot.entity.id);
  }

  target() {
    const p = this.bot.entity.position;
    return this.entities().filter(e => e.type === 'player' && this.settings.opponents.has(e.username?.toLowerCase()) && !this.allies(e.username) && distance(e.position, p) <= 24).sort((a,b) => distance(a.position,p) - distance(b.position,p))[0];
  }

  navigate(pos, range) {
    if (!this.active()) return;
    this.bot.pathfinder.setGoal(new this.worker.goals.GoalNear(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z), range));
  }

  async restock() {
    if (!this.settings.supply) { this.setState('Needs supplies'); this.halt(); return; }
    const here = this.bot.entity.position;
    const [x,y,z] = this.settings.supply;
    const pos = here.offset(x-here.x,y-here.y,z-here.z);
    if (distance(pos, this.bot.entity.position) > 3) { this.setState('Restocking'); this.navigate(pos, 2); return; }
    this.halt();
    const block = this.bot.blockAt(pos);
    if (!block || !['chest', 'trapped_chest', 'barrel'].includes(block.name)) { this.setState('Supply container missing'); return; }
    if (Date.now() - (this.lastSupply ?? 0) < 5000) return;
    this.lastSupply = Date.now();
    const chest = await this.bot.openContainer(block);
    try {
      for (const [name, desired] of [['end_crystal', 16], ['totem_of_undying', 2], ['cooked_beef', 16], ['golden_apple', 4]]) {
        if (!this.active()) return;
        const have = this.bot.inventory.items().filter(i => i.name === name).reduce((n,i) => n+i.count, 0);
        const stack = chest.containerItems().find(i => i.name === name);
        if (stack && have < desired) await chest.withdraw(stack.type, stack.metadata, Math.min(stack.count, desired-have));
      }
    } finally { chest.close(); }
    this.setState('Supply check complete');
  }

  site(target) {
    const p = this.bot.entity.position;
    const base = target.position.floored();
    const choices = [];
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) {
      const pos = base.offset(x, -1, z);
      const block = this.bot.blockAt(pos);
      if (!block || !['obsidian', 'bedrock'].includes(block.name)) continue;
      if (![1,2].every(y => air.has(this.bot.blockAt(pos.offset(0,y,0))?.name))) continue;
      const center = pos.offset(.5, 1, .5);
      if (distance(center,p) > 4 || distance(center,p) < 3 || distance(center,target.position) > 3) continue;
      if (this.entities().some(e => distance(e.position,center) < 1.5)) continue;
      if (this.bystander(center)) continue;
      choices.push({block, score: distance(center,target.position)});
    }
    return choices.sort((a,b) => a.score-b.score)[0]?.block;
  }

  bystander(pos) {
    return this.entities().some(e => e.type === 'player' && distance(e.position,pos) < 12 && (!this.settings.opponents.has(e.username?.toLowerCase()) || this.allies(e.username)));
  }

  async tick() {
    if (this.busy || !this.running) return;
    if (!this.active()) { this.crystal = null; this.setState('Waiting for spawn'); return; }
    this.busy = true;
    try {
      await this.step();
      this.errors = 0;
    } catch (error) {
      if (this.running) {
        this.report(`Arena: ${error.message}`);
        this.halt();
        if (++this.errors >= 3) this.stop();
      }
    } finally { this.busy = false; }
  }

  async step() {
    const b = this.bot;
    if (this.lastHealth != null && b.health < this.lastHealth) this.history?.add('damage', this.lastHealth - b.health);
    this.lastHealth = b.health;
    this.strategy?.update({ health: b.health, food: b.food, crystals: this.item('end_crystal')?.count ?? 0, statistics: this.history?.stats ?? {} });
    const offhand = b.inventory.slots?.[45];
    if (offhand?.name !== 'totem_of_undying') {
      this.halt();
      const totem = this.item('totem_of_undying');
      if (totem) { this.setState('Equipping totem'); await this.equip(totem,'off-hand'); return; }
      await this.restock(); return;
    }
    const floor = this.history?.healthFloor() ?? 12;
    if (b.health <= floor || b.food <= 15 || (this.strategy?.mode === 'recover' && b.health < 18)) {
      this.halt();
      const meal = (b.health <= floor || this.strategy?.mode === 'recover' ? food : food.slice(1)).map(n => this.item(n)).find(item => item && (b.food < 20 || item.name === 'golden_apple'));
      if (meal && (b.food < 20 || meal.name === 'golden_apple')) {
        this.setState('Eating');
        if (await this.equip(meal,'hand')) { await b.consume(); this.history?.add('recoveries'); }
      } else this.setState('Recovering');
      return;
    }
    for (const [suffix, slot, dest] of [['helmet',5,'head'],['chestplate',6,'torso'],['leggings',7,'legs'],['boots',8,'feet']]) {
      const best = armor.map(n => this.item(`${n}_${suffix}`)).find(Boolean);
      const equipped = b.inventory.slots?.[slot];
      if (best && (!equipped || (dest === 'torso' && equipped.name === 'elytra'))) { this.halt(); this.setState('Equipping armor'); await this.equip(best,dest); return; }
    }
    if (this.strategy?.mode === 'restock' && this.settings.supply && (this.item('end_crystal')?.count ?? 0) < 8) { await this.restock(); return; }
    const target = this.target();
    if (this.crystal) {
      const crystal = b.entities?.[this.crystal.id];
      this.crystal = null;
      if (crystal && target && distance(crystal.position,b.entity.position) <= 4 && distance(crystal.position,target.position) <= 4 && !this.bystander(crystal.position)) {
        this.halt();
        this.setState('Crystal combat');
        if (this.active()) { b.attack(crystal); this.history?.add('attacks'); }
      }
      return;
    }
    const item = this.item('end_crystal');
    if (!item) { await this.restock(); return; }
    if (!target) { this.halt(); this.setState('Waiting for opponent'); return; }
    if (distance(target.position,b.entity.position) > 4) {
      this.setState('Approaching'); this.navigate(target.position,3); return;
    }
    this.halt();
    const block = this.site(target);
    if (!block) { this.setState('Waiting for placement'); return; }
    this.setState('Placing crystal');
    if (!await this.equip(item,'hand')) return;
    const current = this.target();
    if (!current || current.id !== target.id || !this.site(current)?.position.equals(block.position) || this.bystander(block.position)) return;
    const face = block.position.offset(0,1,0).minus(block.position);
    const entity = await b.placeEntity(block,face);
    if (this.active() && entity && ['end_crystal','ender_crystal'].includes(entity.name)) { this.crystal = entity; this.history?.add('placements'); }
  }
}
