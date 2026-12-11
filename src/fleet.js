import { Jobs } from './jobs.js';
import { existsSync } from 'node:fs';
import { Missions } from './missions.js';
import { JobJournal, planSteps } from './plans.js';
import { Inference, Memory, ChatBrain, clean, ollamaEndpoint } from './brain.js';
import { History, Strategy } from './strategy.js';
import { Flight, flightSettings } from './flight.js';
import { Arena, arenaSettings } from './arena.js';
import { verifiedIdentity } from './identity.js';
import { safeDiagnostic } from './diagnostics.js';
import { keyring, loginPrompt, validatePassword } from './secrets.js';

const timeouts = {
  auth: 600_000,
  approval: 300_000,
  spawn: 90_000
};

function stopMovement(bot) {
  try {
    bot.pathfinder?.setGoal?.(null);
  } finally {
    if (typeof bot.clearControlStates === 'function') {
      bot.clearControlStates();
    } else if (typeof bot.setControlState === 'function') {
      for (const control of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) {
        bot.setControlState(control, false);
      }
    }
  }
}

export class Fleet {
  constructor(profiles, adapter, report = console.log, timers = { ...timeouts }, secrets = keyring) {
    this.profiles = profiles;
    this.adapter = adapter;
    this.report = report;
    this.timers = timers;
    this.active = new Map();
    this.lastErrors = new Map();
    this.secrets = secrets;
    this.passwords = new Map();
    this.retries = new Map();
    this.reconnectDelay = 10000;
    this.connectionLimit = 32;
    this.containerLocks = new Map();
    this.inference = new Inference();
    this.chatWorker = null;
    this.chatOptions = null;
  }

  async lockContainer(profile, point) {
    const key = `${profile.host}:${profile.port}:${point.join(',')}`;
    const previous = this.containerLocks.get(key);
    let release;
    const current = new Promise(resolve => { release = resolve; });
    this.containerLocks.set(key, current);
    if (previous) await previous;
    return () => {
      if (this.containerLocks.get(key) === current) this.containerLocks.delete(key);
      release();
    };
  }

  startJobs(name, request) {
    const worker = this.online(name);
    const journal = new JobJournal(this.profiles.dir, worker.profile);
    if (request.permission !== true) throw new Error('Confirm permission first');
    const saved = journal.read();
    if (request.resume !== true && saved === null && existsSync(journal.file)) throw new Error('Archive the saved job from the previous account or server first');
    if (request.resume !== true && saved && saved.state !== 'completed') throw new Error('Review or resume the unfinished worker job before starting another');
    const steps = request.resume === true ? journal.resume(request.skipUncertain) : planSteps(request);
    if (worker.missionTask && request.missionId !== worker.missionId) throw new Error('Worker reserved by mission');
    if (worker.warehouseRequest && request.warehouseId !== worker.warehouseRequest) throw new Error('Worker reserved by warehouse');
    if (worker.jobs?.busy || worker.flight?.running || worker.flight?.busy || worker.arena?.running || worker.arena?.busy || worker.bot.entity.elytraFlying) throw new Error('Stop current task first');
    if (worker.profile.auth === 'offline' && worker.profile.autoLogin && !worker.loginSent) throw new Error('Complete server login first');
    this.stop(name, false);
    const save = row => journal.write({ ...row, workforceId: request.workforceId || null });
    save({state:'queued', done:0, inFlight:false, steps});
    worker.jobs = new Jobs(worker, steps, () => this.current(worker) && worker.state === 'online', message => this.log(worker, message), save, point => this.lockContainer(worker.profile, point));
    return worker.jobs.run();
  }

  async proposeMission(request) {
    const objective=String(request.objective || '').trim();
    const model=String(request.model || 'qwen2.5:7b');
    if (!objective || objective.length>240 || /[\x00-\x1f]/.test(objective)) throw new Error('Enter a short mission objective');
    if (/\b(password|token|secret|credential|login)\b/i.test(objective)) throw new Error('Sensitive objective');
    if (!/^[\w.:-]{1,100}$/.test(model)) throw new Error('Invalid Ollama model');
    if ([...this.passwords.values()].some(password=>password && objective.includes(password))) throw new Error('Sensitive objective');
    const names=request.workers;
    if (!Array.isArray(names) || !names.length || names.length>32) throw new Error('Select workers first');
    const capabilities=names.map(name=>({name:this.profiles.get(name).expectedName, capabilities:this.profiles.get(name).capabilities || []}));
    const response=await this.inference.generate(ollamaEndpoint(), {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,stream:false,format:'json',options:{num_predict:1200,temperature:0},
        prompt:'Propose a Minecraft mission as JSON {"tasks":[{"id":"stage-1","requires":["survey"],"dependencies":[],"steps":[{"kind":"inspect","point":[0,64,0]}]}]}. Use only walk, inspect, stock, wait, equip or eat actions. Never include chat commands. Coordinates and items must come from the operator objective. At most 8 tasks. Worker capabilities: '+JSON.stringify(capabilities)+' Objective: '+objective})
    });
    const body=await response.json();
    if (typeof body.response!=='string' || body.response.length>50000) throw new Error('Invalid AI proposal');
    const parsed=JSON.parse(body.response);
    if (!Array.isArray(parsed.tasks) || parsed.tasks.length<1 || parsed.tasks.length>8) throw new Error('AI proposal requires 1–8 tasks');
    if (parsed.tasks.some(task=>!Array.isArray(task.steps) || task.steps.some(step=>!['walk','inspect','stock','wait','equip','eat'].includes(step.kind)))) throw new Error('AI proposed an unsupported action');
    const preview=(this.missions ??= new Missions(this.profiles,this)).create({permission:true, workers:names, tasks:parsed.tasks, dryRun:true});
    return {tasks:preview.tasks.map(({id,label,requires,dependencies,priority,timeoutMs,steps})=>({id,label,requires,dependencies,priority,timeoutMs,steps}))};
  }

  brain() {
    if (!this.assistant) {
      this.memory = new Memory(this.profiles.dir);
      this.assistant = new ChatBrain(this.memory, this.inference);
    }
    return this.assistant;
  }

  enableChat(name, request) {
    const worker = this.online(name);
    if (request.permission !== true) throw new Error('Confirm server permits AI chat');
    if (worker.profile.auth === 'offline' && worker.profile.autoLogin && !worker.loginSent) throw new Error('Complete server login first');
    const prefix = String(request.prefix || '!qbastyAI');
    const model = String(request.model || 'qwen2.5:7b');
    const participants = String(request.participants || '').split(',').map(n => n.trim().toLowerCase()).filter(Boolean);
    if (!/^[!?][a-zA-Z0-9_-]{1,24}$/.test(prefix) || !/^[\w.:-]{1,100}$/.test(model)) throw new Error('Invalid prefix or model');
    if (!participants.length || participants.length > 30 || participants.some(n => !/^[a-z0-9_]{1,16}$/.test(n))) throw new Error('Enter approved participants');
    this.disableChat();
    this.brain();
    this.chatWorker = worker;
    this.chatOptions = { prefix, model, participants: new Set(participants), remember: request.remember === true };
    this.log(worker, `AI chat enabled: ${prefix}`);
  }

  disableChat() {
    this.chatWorker = null;
    this.chatOptions = null;
    this.assistant?.stop();
  }

  async onChat(worker, sender, message) {
    const settings = this.chatOptions;
    if (this.chatWorker !== worker || !settings || worker.state !== 'online' || typeof message !== 'string') return;
    if (!settings.participants.has(String(sender).toLowerCase()) || this.profiles.rows.has(String(sender).toLowerCase())) return;
    if (!message.startsWith(settings.prefix + ' ')) {
      if (settings.remember && ![...this.passwords.values()].some(p => p && message.includes(p))) {
        try { this.memory.observe(message); } catch { this.log(worker, 'Learning unavailable'); }
      }
      return;
    }
    const question = clean(message.slice(settings.prefix.length + 1));
    if (!question || [...this.passwords.values()].some(p => p && question.includes(p))) return;
    try {
      const answer = await this.brain().reply(question, settings.model, settings.remember, false);
      if (this.chatWorker !== worker || this.chatOptions !== settings || !this.current(worker) || worker.state !== 'online') return;
      if ([...this.passwords.values()].some(p => p && answer.includes(p))) return;
      worker.bot.chat(answer);
      if (settings.remember) this.memory.save(question, answer.slice(5));
      this.log(worker, answer);
    } catch (error) {
      if (this.chatOptions === settings && !/busy|cooling down|Repeated|blocked|Cancelled/i.test(error.message)) this.log(worker, 'AI: ' + safeDiagnostic(error));
    }
  }

  async draft(request) {
    const question = String(request.question || '');
    if ([...this.passwords.values()].some(p => p && question.includes(p))) throw new Error('Sensitive question');
    const answer = await this.brain().reply(question, String(request.model || 'qwen2.5:7b'), request.remember === true, false);
    if ([...this.passwords.values()].some(p => p && answer.includes(p))) throw new Error('Sensitive reply');
    if (request.remember === true) this.memory.save(question, answer.slice(5));
    return answer;
  }

  shutdown() {
    this.closeAll();
    this.disableChat();
    this.memory?.close();
  }

  route(name, request) {
    const worker = this.online(name);
    if (worker.missionTask) throw new Error('Worker reserved by mission');
    if (request.permission !== true) throw new Error('Confirm automated travel is permitted');
    if (worker.profile.auth === 'offline' && worker.profile.autoLogin && !worker.loginSent) throw new Error('Complete server login first');
    if (worker.missionTask) throw new Error('Worker reserved by mission');
    if (worker.jobs?.busy || worker.arena?.busy || worker.flight?.busy || worker.bot.entity.elytraFlying) throw new Error('Wait for current action or landing');
    const lines = String(request.points || '').trim().split(/\n|;/).map(line => line.trim());
    if (lines.some(line => !/^-?\d+\s+-?\d+\s+-?\d+$/.test(line))) throw new Error('Enter X Y Z on each line');
    const points = lines.map(line => line.split(/\s+/).map(Number));
    if (!points.length || points.length > 20 || points.some(p => p.length !== 3 || !p.every(Number.isInteger) || Math.abs(p[0]) > 29999984 || p[1] < -64 || p[1] > 319 || Math.abs(p[2]) > 29999984)) throw new Error('Enter up to 20 X Y Z waypoints');
    this.stop(name, false);
    const move = worker.moveCounter;
    const current = () => this.current(worker) && worker.state === 'online' && worker.moveCounter === move;
    worker.route = 'Route queued';
    queueMicrotask(async () => {
      try {
        for (const [i, point] of points.entries()) {
          if (!current()) return;
          worker.route = `Route ${i + 1}/${points.length}`;
          await worker.bot.pathfinder.goto(new worker.goals.GoalNear(...point, 1));
        }
        if (current()) this.log(worker, 'Route completed');
      } catch (error) {
        if (current()) this.log(worker, `Route ended: ${safeDiagnostic(error)}`);
      } finally {
        if (current()) worker.route = '';
      }
    });
  }

  get(name) {
    const profile = this.profiles.get(name);
    return this.active.get(profile.expectedName.toLowerCase());
  }

  phase(name) {
    const worker = this.get(name);
    if (!worker) return 'Offline';
    const state = worker.state;
    if (state === 'authenticating') return 'Authenticating';
    if (state === 'awaiting approval') return 'Awaiting verification';
    if (state === 'starting' || state === 'connecting' || state === 'waiting for spawn') return 'Connecting';
    if (state === 'waiting for respawn') return 'Recovering';
    if (state !== 'online') return 'Offline';
    if (worker.flight?.running || worker.route) return 'Travelling';
    if (worker.jobs?.busy) {
      const kind = worker.jobs.steps[worker.jobs.index]?.kind;
      if (['stock','withdraw','mine','harvest','mine-match','harvest-match'].includes(kind)) return 'Collecting materials';
      if (kind === 'deposit') return 'Delivering';
      if (['equip','eat'].includes(kind)) return 'Regearing';
      if (kind === 'walk') return 'Travelling';
      return 'Working';
    }
    if (worker.arena?.running) return 'Working';
    if (worker.missionTask) return 'Preparing';
    return 'Idle';
  }

  verification(name) {
    const profile=this.profiles.get(name);
    const worker=this.get(name);
    return {state:worker?.state || 'offline', auth:profile.auth,
      reason:this.lastErrors.get(profile.expectedName.toLowerCase()) || '',
      code:worker?.verificationCode || null,
      url:worker?.verificationCode ? 'https://www.microsoft.com/link' : null};
  }

  status(name) {
    return this.get(name)?.state ?? (this.retries.has(name.toLowerCase()) ? 'reconnecting' : 'offline');
  }

  log(worker, message) {
    let text = String(message);
    for (const password of this.passwords.values()) if (password) text = text.split(password).join('[redacted]');
    this.report(`[${worker.profile.expectedName}] ${safeDiagnostic(text, '', 500)}`);
  }

  current(worker) {
    return this.active.get(worker.key) === worker;
  }

  state(worker, state) {
    worker.state = state;
    this.log(worker, state);
    if (state === 'online') {
      for (const mission of this.missions?.missions || []) this.missions.pump(mission);
      this.warehouse?.pump();
    }
  }

  arm(worker, timeout, message) {
    clearTimeout(worker.timer);
    worker.timer = setTimeout(() => this.fail(worker, new Error(message)), timeout);
    worker.timer.unref();
  }

  fail(worker, error) {
    if (!this.current(worker)) return;
    const password = this.passwords.get(worker.profile.cache);
    const raw = safeDiagnostic(error);
    const message = password ? raw.split(password).join('[redacted]') : raw;
    this.lastErrors.set(worker.key, message);
    this.log(worker, `Error: ${message}`);
    this.close(worker);
  }

  close(worker, ended = false) {
    if (!this.current(worker)) return;
    worker.jobs?.stop();
    worker.arena?.stop();
    worker.flight?.stop();
    if (this.chatWorker === worker) this.disableChat();
    this.active.delete(worker.key);
    clearTimeout(worker.timer);
    worker.credentials = null;

    if (worker.bot && !ended) {
      try {
        if (worker.spawned) stopMovement(worker.bot);
      } catch (error) {
        this.log(worker, `Stop: ${safeDiagnostic(error)}`);
      }
      try {
        worker.bot.end('Disconnected');
      } catch (error) {
        this.log(worker, `Disconnect: ${safeDiagnostic(error)}`);
      }
    }
    this.state(worker, 'offline');
  }

  start(name, reconnect = false, attempts = 0) {
    const profile = this.profiles.get(name);
    const key = profile.expectedName.toLowerCase();
    if (this.active.has(key) || this.retries.has(key)) throw new Error('Already active');
    if (this.active.size >= this.connectionLimit) throw new Error('Global connection limit reached');

    const worker = { profile, key, state: 'starting', moveCounter: 0, reconnect, attempts };
    this.active.set(key, worker);
    this.lastErrors.delete(key);

    if (profile.auth === 'offline') {
      try {
        if (profile.rememberPassword && !this.passwords.has(profile.cache)) {
          const password = this.secrets.get(profile);
          if (password) this.passwords.set(profile.cache, password);
        }
      } catch (error) {
        this.fail(worker, error);
        return;
      }
      this.join(worker, null, { name: profile.expectedName });
      return;
    }
    this.state(worker, 'authenticating');
    this.arm(worker, this.timers.auth, 'Authentication timed out');
    void this.authenticate(worker);
  }

  async authenticate(worker) {
    const { profile } = worker;
    try {
      if (!this.current(worker)) return;
      const credentials = await this.adapter.authenticate(this.profiles.dir, profile, code => {
        if (this.current(worker)) {
          worker.verificationCode = code;
          this.report(`[${profile.expectedName}] https://www.microsoft.com/link | ${code} (private)`);
        }
      });
      if (!this.current(worker)) return;
      worker.identity = verifiedIdentity(profile, credentials);
      worker.credentials = credentials;
      if (profile.verifiedUuid) {
        worker.credentials = null;
        this.join(worker, credentials, worker.identity);
        return;
      }
      this.state(worker, 'awaiting approval');
      this.log(worker, `Verified ${worker.identity.name}; approve ${profile.expectedName}`);
      this.arm(worker, this.timers.approval, 'Approval timed out');
    } catch (error) {
      this.fail(worker, error);
    }
  }

  approve(name) {
    const worker = this.get(name);
    if (!worker || worker.state !== 'awaiting approval') {
      throw new Error('No account awaiting approval');
    }
    this.profiles.replace(name, { verifiedUuid: worker.identity.id });
    const credentials = worker.credentials;
    worker.credentials = null;
    worker.verificationCode = null;
    this.join(worker, credentials, worker.identity);
  }

  join(worker, credentials, identity) {
    try {
      this.state(worker, 'connecting');
      this.arm(worker, this.timers.spawn, 'Connection/spawn timed out');
      const { bot, goals, configure } = this.adapter.connect(worker.profile, credentials, identity);
      worker.bot = bot;
      worker.goals = goals;

      bot.on('error', error => this.fail(worker, error));
      bot.on('kicked', reason => this.fail(worker, `Kicked: ${safeDiagnostic(reason)}`));
      bot.on('end', reason => {
        if (!this.current(worker)) return;
        {
          const password = this.passwords.get(worker.profile.cache);
          const message = safeDiagnostic(reason);
          this.lastErrors.set(worker.key, password ? message.split(password).join('[redacted]') : message);
        }
        this.log(worker, `Disconnected: ${safeDiagnostic(reason)}`);
        const retry = worker.reconnect && worker.state === 'online' && worker.attempts < 3 && /^(socketClosed|end|ECONNRESET|ETIMEDOUT)$/i.test(String(reason));
        this.close(worker, true);
        if (retry) this.scheduleReconnect(worker);
      });
      bot.on('login', () => {
        if (this.current(worker) && worker.state === 'connecting') {
          worker.loginTime = Date.now();
          this.state(worker, 'waiting for spawn');
        }
      });
      bot.on('spawn', () => {
        if (!this.current(worker)) return;
        try {
          if (String(bot.username).toLowerCase() !== identity.name.toLowerCase()) {
            throw new Error('Server username mismatch');
          }
          configure();
          worker.spawned = true;
          worker.loginTime ??= Date.now();
          clearTimeout(worker.timer);
          this.state(worker, 'online');
        } catch (error) {
          this.fail(worker, error);
        }
      });
      bot.on('death', () => {
        if (!this.current(worker)) return;
        worker.jobs?.stop();
        worker.moveCounter++;
        worker.route = '';
        if (this.chatWorker === worker) this.disableChat();
        worker.flight?.stop('Flight interrupted by death');
        if (worker.arena) {
          worker.arena.crystal = null;
          worker.arena.lastHealth = null;
          try { if (worker.arena.running) worker.arena.history?.add('deaths'); } catch (error) { this.log(worker, error.message); worker.arena.stop(); }
        }
        try {
          stopMovement(bot);
          this.state(worker, 'waiting for respawn');
          this.arm(worker, this.timers.spawn, 'Respawn timed out');
        } catch (error) {
          this.fail(worker, error);
        }
      });
      bot.on('chat', (sender, message) => { void this.onChat(worker, sender, message); });
      bot.on('messagestr', (message, position, json, sender) => {
        if (!this.current(worker)) return;
        if (worker.profile.autoLogin && !worker.loginSent && worker.loginTime &&
            Date.now() - worker.loginTime < 60_000 && loginPrompt(message, position, sender)) {
          const password = this.passwords.get(worker.profile.cache);
          if (password) {
            try {
              this.sendLogin(worker, password);
            } catch {
              this.log(worker, 'Server login could not be sent');
            }
          }
        }
        if (worker.chat) this.log(worker, message);
      });
    } catch (error) {
      this.fail(worker, error);
    }
  }

  setPassword(name, password, autoLogin, remember) {
    const profile = this.profiles.get(name);
    if (profile.auth !== 'offline') throw new Error('Server password is for offline accounts');
    if (this.get(name)) throw new Error('Disconnect first');
    if (password) validatePassword(password);
    if (remember) {
      if (password) this.secrets.set(profile, password);
      else if (!profile.rememberPassword) throw new Error('Enter a password first');
    } else if (profile.rememberPassword) {
      this.secrets.clear(profile);
    }
    if (password) this.passwords.set(profile.cache, password);
    this.profiles.replace(name, { autoLogin: autoLogin === true, rememberPassword: remember === true });
  }

  forgetPassword(name) {
    const profile = this.profiles.get(name);
    if (this.get(name)) throw new Error('Disconnect first');
    if (profile.rememberPassword) this.secrets.clear(profile);
    this.passwords.delete(profile.cache);
    this.profiles.replace(name, { autoLogin: false, rememberPassword: false });
  }

  sendLogin(worker, password) {
    if (worker.profile.auth !== 'offline' || !worker.bot || !worker.loginTime) {
      throw new Error('Bot is not connected for server login');
    }
    validatePassword(password);
    this.passwords.set(worker.profile.cache, password);
    worker.loginSent = true;
    worker.bot.chat(`/login ${password}`);
    this.log(worker, 'Login command sent');
  }

  login(name, password) {
    const worker = this.get(name);
    if (!worker) throw new Error('Bot is offline');
    password ||= this.passwords.get(worker.profile.cache);
    if (!password) throw new Error('Enter a server password');
    this.sendLogin(worker, password);
  }

  scheduleReconnect(worker) {
    const { key, profile, attempts } = worker;
    const timer = setTimeout(() => {
      this.retries.delete(key);
      try {
        this.start(profile.expectedName, true, attempts + 1);
        if (this.get(profile.expectedName)) this.watch(profile.expectedName, Boolean(worker.chat));
      }
      catch (error) { this.log(worker, error.message); }
    }, Math.min(120000, this.reconnectDelay * 2 ** attempts));
    timer.unref();
    this.retries.set(key, timer);
    this.log(worker, 'Reconnect scheduled; tasks remain stopped');
  }

  disconnect(name) {
    const key = this.profiles.get(name).expectedName.toLowerCase();
    if (this.retries.has(key)) {
      clearTimeout(this.retries.get(key));
      this.retries.delete(key);
      return;
    }
    const worker = this.get(name);
    if (!worker) throw new Error('Bot is offline');
    this.close(worker);
  }

  closeAll() {
    for (const mission of this.missions?.missions || []) if (mission.state === 'running') this.missions.pause(mission.id);
    this.warehouse?.stop();
    this.workforce?.stop();
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    for (const worker of [...this.active.values()]) this.close(worker);
  }

  online(name) {
    const worker = this.get(name);
    if (!worker || worker.state !== 'online') throw new Error('Bot is not online');
    return worker;
  }

  position(name) {
    const { x, y, z } = this.online(name).bot.entity.position;
    return [x, y, z].map(value => value.toFixed(1)).join(' ');
  }

  inventory(name) {
    return this.online(name).bot.inventory.items().map(item => `${item.name} x${item.count}`);
  }

  startArena(name, request) {
    const worker = this.online(name);
    if (worker.missionTask) throw new Error('Worker reserved by mission');
    if (worker.jobs?.busy || worker.flight?.running || worker.flight?.busy || worker.bot.entity.elytraFlying) throw new Error('Land and stop flight first');
    if (worker.arena?.running || worker.arena?.busy) throw new Error('Arena already running or stopping');
    const settings = arenaSettings(request);
    if (worker.profile.auth === 'offline' && worker.profile.autoLogin && !worker.loginSent) throw new Error('Complete server login first');
    this.stop(name, false);
    worker.arena = new Arena(worker, settings, n => this.profiles.rows.has(String(n).toLowerCase()), message => this.log(worker, message), () => this.current(worker) && worker.state === 'online');
    worker.arena.history = new History(this.profiles.dir, worker.profile.cache);
    if (settings.ai) worker.arena.strategy = new Strategy(settings.model, this.inference.generate.bind(this.inference), message => this.log(worker, message));
    worker.arena.start();
  }

  stopArena(name) {
    this.get(name)?.arena?.stop();
  }

  startFlight(name, request) {
    const worker = this.online(name);
    if (worker.missionTask) throw new Error('Worker reserved by mission');
    if (worker.jobs?.busy || worker.arena?.running || worker.arena?.busy || worker.flight?.running || worker.flight?.busy) throw new Error('Stop current task first');
    if (worker.profile.auth === 'offline' && worker.profile.autoLogin && !worker.loginSent) throw new Error('Complete server login first');
    const settings = flightSettings(request);
    this.stop(name, false);
    worker.flight = new Flight(worker.bot, settings, () => this.current(worker) && worker.state === 'online', message => this.log(worker, message));
    worker.flight.start();
  }

  startMission(name, request) {
    arenaSettings(request);
    if (request.ai === true) new Strategy(String(request.model || 'qwen2.5:3b'));
    this.startFlight(name, request);
    const worker = this.online(name);
    worker.flight.onArrival = () => {
      if (!this.current(worker) || worker.state !== 'online' || !worker.bot.entity.onGround) return;
      try { this.startArena(name, request); }
      catch (error) { this.log(worker, `Arena handoff: ${error.message}`); }
    };
  }

  arenaStats(name) {
    const profile = this.profiles.get(name);
    return new History(this.profiles.dir, profile.cache).stats;
  }

  landFlight(name) {
    const worker = this.online(name);
    if (!worker.flight?.running) throw new Error('No active flight');
    worker.flight.landHere();
  }

  stopFlight(name) {
    this.get(name)?.flight?.stop();
  }

  stopTasks() {
    for (const mission of this.missions?.missions || []) if (['running','paused','attention'].includes(mission.state)) this.missions.cancel(mission.id);
    this.warehouse?.stop();
    this.workforce?.stop();
    this.disableChat();
    for (const worker of this.active.values()) {
      worker.jobs?.stop();
      worker.arena?.stop();
      worker.flight?.stop();
      worker.moveCounter++;
      worker.route = '';
      if (worker.spawned) { try { stopMovement(worker.bot); } catch {} }
    }
  }

  stop(name, stopChat = true) {
    const worker = this.online(name);
    worker.jobs?.stop();
    if (worker.arena?.running) worker.arena.stop();
    worker.flight?.stop();
    worker.moveCounter++;
    worker.route = '';
    if (stopChat && this.chatWorker === worker) this.disableChat();
    stopMovement(worker.bot);
  }

  goto(name, x, y, z) {
    const worker = this.online(name);
    if (![x, y, z].every(Number.isInteger) ||
        Math.abs(x) > 29999984 || Math.abs(z) > 29999984 || y < -64 || y > 319) {
      throw new Error('Invalid coordinates');
    }
    if (worker.missionTask) throw new Error('Worker reserved by mission');
    if (worker.jobs?.busy || worker.arena?.busy || worker.flight?.busy || worker.bot.entity.elytraFlying) throw new Error('Wait for current action or landing');
    this.stop(name, false);
    const move = worker.moveCounter;
    const moving = () => this.current(worker) && worker.moveCounter === move;
    const { bot, goals } = worker;
    worker.route = 'Walking';

    queueMicrotask(async () => {
      if (!moving()) return;
      try {
        await bot.pathfinder.goto(new goals.GoalNear(x, y, z, 1));
        if (moving()) this.log(worker, 'Destination reached');
      } catch (error) {
        if (moving()) this.log(worker, `Navigation ended: ${safeDiagnostic(error)}`);
      } finally {
        if (moving()) worker.route = '';
      }
    });
  }

  chat(name, message) {
    if (!message || message.length > 256 || /[\x00-\x1f\x7f]/.test(message)) {
      throw new Error('Invalid chat message');
    }
    if (/^\/login(?:\s|$)/i.test(message)) {
      throw new Error('Use the Login button for server passwords');
    }
    this.online(name).bot.chat(message);
  }

  watch(name, enabled) {
    const worker = this.get(name);
    if (!worker) throw new Error('Bot is offline');
    worker.chat = enabled;
  }
}
