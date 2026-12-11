const passable = new Set(['air', 'cave_air', 'void_air']);
const hazardous = /lava|water|fire|cactus|magma|campfire|powder_snow|berry|portal|dripstone/;

function block(bot, x, y, z) {
  const p = bot.entity.position;
  return bot.blockAt(p.offset(Math.floor(x)-p.x, Math.floor(y)-p.y, Math.floor(z)-p.z));
}

export function clearPath(bot, yaw, pitch, length) {
  const p = bot.entity.position;
  const dx = -Math.sin(yaw) * Math.cos(pitch);
  const dz = -Math.cos(yaw) * Math.cos(pitch);
  for (let d = 1; d <= length; d++) {
    for (const side of [-.6, 0, .6]) for (const h of [0, .8]) {
      const x = p.x + dx*d + Math.cos(yaw)*side;
      const y = p.y + Math.sin(pitch)*d + h;
      const z = p.z + dz*d - Math.sin(yaw)*side;
      if (!passable.has(block(bot,x,y,z)?.name)) return false;
    }
  }
  return true;
}

export function landingSite(bot, target) {
  const [x,y,z] = target.map(Math.floor);
  for (const r of [0,2,4,6,8]) for (let dx=-r; dx<=r; dx+=2) for (let dz=-r; dz<=r; dz+=2) {
    if (Math.max(Math.abs(dx),Math.abs(dz)) !== r) continue;
    for (let height=Math.min(318,y+5); height>=Math.max(-63,y-12); height--) {
      let safe = true;
      for (let a=-1;a<=1;a++) for (let b=-1;b<=1;b++) {
        const floor=block(bot,x+dx+a,height-1,z+dz+b);
        if (floor?.boundingBox !== 'block' || hazardous.test(floor.name) || ![0,1,2].every(h=>passable.has(block(bot,x+dx+a,height+h,z+dz+b)?.name))) safe=false;
      }
      if (safe) return [x+dx+.5,height,z+dz+.5];
    }
  }
  return null;
}

export function flightSettings(input) {
  const target = ['x', 'y', 'z'].map(k => {
    if (!/^-?\d+$/.test(String(input[k] ?? ''))) throw new Error('Enter integer flight coordinates');
    return Number(input[k]);
  });
  if (input.permission !== true) throw new Error('Confirm server permits flight automation');
  if (Math.abs(target[0]) > 29999984 || Math.abs(target[2]) > 29999984 || target[1] < -64 || target[1] > 319) throw new Error('Invalid flight coordinates');
  const minimumDurability = Number(input.minimumDurability ?? 12);
  if (!Number.isInteger(minimumDurability) || minimumDurability < 1 || minimumDurability > 100) throw new Error('Invalid Elytra durability reserve');
  return { target, rockets: input.rockets === true, minimumDurability };
}

export class Flight {
  constructor(bot, settings, ready, report) {
    this.bot = bot;
    this.settings = settings;
    this.ready = ready;
    this.report = report;
    this.running = false;
    this.busy = false;
    this.state = 'Stopped';
    this.lastBoost = 0;
    this.lastLaunch = 0;
    this.launches = 0;
    this.landing = false;
    this.site = null;
  }

  active() {
    return this.running && this.ready() && this.bot.health > 0;
  }

  status(state) {
    if (this.state !== state) this.report(state);
    this.state = state;
  }

  start() {
    if (typeof this.bot.elytraFly !== 'function') throw new Error('Elytra flight unavailable');
    this.running = true;
    this.started = Date.now();
    this.status('Flight preparing');
    this.timer = setInterval(() => void this.tick(), 200);
    this.timer.unref();
    void this.tick();
  }

  stop(reason = 'Flight stopped') {
    this.running = false;
    clearInterval(this.timer);
    try { this.bot.setControlState?.('jump', false); } catch {}
    this.status(reason);
  }

  landHere() {
    if (!this.running) throw new Error('No active flight');
    const p = this.bot.entity.position;
    this.onArrival = null;
    this.settings.target = [p.x,p.y-8,p.z];
    this.landing = true;
    this.site = null;
  }

  async tick() {
    if (this.busy || !this.running) return;
    if (!this.active()) { this.stop('Flight interrupted'); return; }
    this.busy = true;
    try { await this.step(); }
    catch (error) { if (this.running) this.stop(`Flight: ${error.message}`); }
    finally {
      this.busy = false;
      if (!this.running && this.arrived) {
        this.arrived = false;
        this.onArrival?.();
      }
    }
  }

  async step() {
    const b = this.bot;
    const e = b.entity;
    const [x,y,z] = this.settings.target;
    const p = e.position;
    const dx = x-p.x, dy = y-p.y, dz = z-p.z;
    const range = Math.hypot(dx, dz);
    if (Date.now() - this.started > 120000) return this.stop('Flight time limit');
    if (b.health <= 8) return this.stop('Flight: low health');
    if (this.landing && e.onGround) {
      const site = this.site;
      this.arrived = Boolean(site && Math.hypot(p.x-site[0],p.z-site[2]) <= 5 && Math.abs(p.y-site[1]) <= 2);
      return this.stop(this.arrived ? 'Landing complete' : 'Landed away from destination');
    }
    if (!this.landing && range < 8 && Math.abs(dy) < 10) {
      if (e.onGround) { this.arrived = true; return this.stop('Flight waypoint reached'); }
      this.landing = true;
    }
    if (this.landing && !e.elytraFlying) return this.stop('Landing: no longer gliding');
    const slot = b.getEquipmentDestSlot?.('torso') ?? 6;
    const equipped = b.inventory.slots[slot];
    if (equipped?.name === 'elytra' && Number.isFinite(equipped.maxDurability) && Number.isFinite(equipped.durabilityUsed) &&
        equipped.maxDurability - equipped.durabilityUsed <= this.settings.minimumDurability) {
      if (e.elytraFlying) { if (!this.landing) this.landHere(); this.status('Emergency landing: Elytra durability'); return; }
      const spare = b.inventory.items().find(item => item.name === 'elytra' && Number.isFinite(item.maxDurability) &&
        item.maxDurability - item.durabilityUsed > this.settings.minimumDurability);
      if (!spare) return this.stop('Flight: Elytra durability low');
      await b.equip(spare, 'torso');
      return;
    }
    if (b.inventory.slots[slot]?.name !== 'elytra') {
      if (e.elytraFlying) return this.stop('Flight: elytra missing');
      const wings = b.inventory.items().find(item => item.name === 'elytra');
      if (!wings) return this.stop('Flight: no elytra');
      await b.equip(wings, 'torso');
      return;
    }
    if (e.isInWater || e.isInLava) return this.stop('Flight: liquid');
    if (!e.elytraFlying) {
      if (Date.now()-this.lastLaunch < 1000) return;
      if (++this.launches > 5) return this.stop('Flight launch failed');
      this.lastLaunch = Date.now();
      if (e.onGround) {
        b.setControlState('jump', true);
        this.status('Flight takeoff');
        this.lastLaunch = Date.now()-900;
      } else {
        b.setControlState('jump', false);
        await b.elytraFly();
      }
      return;
    }
    b.setControlState('jump', false);
    let yaw = Math.atan2(-dx,-dz);
    let pitch = Math.max(-0.3, Math.min(0.35, Math.atan2(dy, Math.max(range,1))));
    if (this.landing) {
      if (!this.site && Date.now() >= (this.nextSite ?? 0)) {
        this.nextSite = Date.now()+1000;
        this.site = landingSite(b, this.settings.target);
      }
      if (!this.site) {
        this.status('Landing: no clear site');
        pitch = 0.2;
      } else {
        const [sx,sy,sz] = this.site;
        const horizontal = Math.hypot(sx-p.x,sz-p.z);
        yaw = Math.atan2(p.x-sx,p.z-sz);
        pitch = Math.max(-0.35,Math.min(0.1,Math.atan2(sy-p.y,Math.max(horizontal,1))));
        if (p.y-sy < 3) pitch = 0.12;
        this.status('Landing approach');
      }
    } else this.status('Gliding');
    const speed = Math.hypot(e.velocity?.x ?? 0,e.velocity?.y ?? 0,e.velocity?.z ?? 0);
    this.distance = Math.round(range);
    this.etaSeconds = speed > 0.1 ? Math.round(range / (speed * 20)) : null;
    const lookahead = Math.max(4,Math.min(18,Math.ceil(speed*8+4)));
    const clear = clearPath(b,yaw,pitch,lookahead);
    if (!clear) {
      const alternatives = [[yaw,.35],[yaw+.65,.2],[yaw-.65,.2],[yaw+1.3,.25],[yaw-1.3,.25]];
      const route = alternatives.find(([a,c])=>clearPath(b,a,c,lookahead));
      if (!route) return this.stop('Flight: no loaded clear route');
      [yaw,pitch] = route;
      this.status('Avoiding obstacle');
    }
    await b.look(yaw,pitch,true);
    if (!this.active()) return;
    if (clear && !this.landing && this.settings.rockets && range > 20 && !(b.fireworkRocketDuration > 0) && Date.now()-this.lastBoost >= 3500) {
      const rocket = b.inventory.items().find(item => item.name === 'firework_rocket');
      if (!rocket) { this.status('Gliding: no rockets'); return; }
      await b.equip(rocket,'hand');
      if (!this.active() || !b.entity.elytraFlying) return;
      this.lastBoost = Date.now();
      b.activateItem();
    }
  }
}
