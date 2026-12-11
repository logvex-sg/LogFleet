import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Profiles } from './profiles.js';
import { Fleet } from './fleet.js';
import * as minecraft from './minecraft.js';
import { safeDiagnostic } from './diagnostics.js';
import { snapshot, ollamaStatus } from './telemetry.js';
import { JobJournal } from './plans.js';
import { Workforce } from './workforce.js';
import { Missions } from './missions.js';
import { Warehouse } from './warehouse.js';
import { diagnoseTransport } from './transport.js';

export function dispatch(profiles, fleet, request) {
  const { action, name } = request;
  if (action.startsWith('warehouse-')) {
    const warehouse=fleet.warehouse ??= new Warehouse(profiles,fleet);
    switch (action) {
      case 'warehouse-list': return warehouse.snapshot();
      case 'warehouse-location': return warehouse.location(request);
      case 'warehouse-request': return warehouse.request(request);
      case 'warehouse-start': return warehouse.start();
      case 'warehouse-stop': return warehouse.stop();
      case 'warehouse-review': return warehouse.review(request.requestId);
      default: throw new Error('Unknown warehouse action');
    }
  }
  if (action.startsWith('mission-engine-')) {
    const missions = fleet.missions ??= new Missions(profiles, fleet);
    switch (action) {
      case 'mission-engine-list': return missions.snapshot();
      case 'mission-engine-propose': return fleet.proposeMission(request);
      case 'mission-engine-create': return missions.create(request);
      case 'mission-engine-start': return missions.start(request.missionId);
      case 'mission-engine-pause': return missions.pause(request.missionId);
      case 'mission-engine-cancel': return missions.cancel(request.missionId);
      case 'mission-engine-review': return missions.review(request.missionId, request.taskId);
      case 'mission-engine-archive': return missions.archive(request.missionId);
      default: throw new Error('Unknown mission action');
    }
  }
  if (action.startsWith('workforce-')) {
    const queue = fleet.workforce ??= new Workforce(profiles, fleet);
    switch (action) {
      case 'workforce-list': return queue.snapshot();
      case 'workforce-add': return queue.add(request);
      case 'workforce-start': queue.start(request.permission); return queue.snapshot();
      case 'workforce-stop': queue.stop(); return queue.snapshot();
      case 'workforce-edit': return queue.edit(request.edit, request.jobId);
      default: throw new Error('Unknown workforce action');
    }
  }
  switch (action) {
    case 'bulk-connect':
    case 'bulk-disconnect':
    case 'bulk-stop':
    case 'bulk-roles':
    case 'bulk-goto': {
      if (!Array.isArray(request.names) || request.names.length<1 || request.names.length>32) throw new Error('Select 1–32 workers');
      const names=[...new Set(request.names.map(value=>profiles.get(value).expectedName))];
      if (action==='bulk-goto' && request.permission !== true) throw new Error('Confirm group travel permission');
      const spacing=Number(request.spacing ?? 3);
      if (action==='bulk-goto' && (!Number.isInteger(spacing) || spacing<2 || spacing>16)) throw new Error('Invalid formation spacing');
      return names.map((workerName,index)=>{
        try {
          if (action==='bulk-connect') fleet.start(workerName,request.reconnect===true);
          if (action==='bulk-disconnect') fleet.disconnect(workerName);
          if (action==='bulk-stop') fleet.stop(workerName);
          if (action==='bulk-roles') profiles.replace(workerName,{capabilities:request.capabilities});
          if (action==='bulk-goto') {
            const width=Math.ceil(Math.sqrt(names.length));
            const x=Number(request.x)+((index%width)-Math.floor(width/2))*spacing;
            const z=Number(request.z)+(Math.floor(index/width)-Math.floor(width/2))*spacing;
            fleet.goto(workerName,x,Number(request.y),z);
          }
          return {name:workerName,ok:true};
        } catch (error) { return {name:workerName,ok:false,error:safeDiagnostic(error)}; }
      });
    }
    case 'verification-status': return fleet.verification(name);
    case 'transport-diagnose': return diagnoseTransport(profiles.get(name));
    case 'network-set':
      if (fleet.status(name) !== 'offline') throw new Error('Disconnect before changing transport');
      profiles.replace(name, {network:request.network}); break;
    case 'roles-set': profiles.replace(name, {capabilities:request.capabilities}); break;
    case 'jobs-saved': return new JobJournal(profiles.dir, profiles.get(name)).read();
    case 'jobs-archive':
      if (request.permission !== true) throw new Error('Confirm saved job review first');
      if (fleet.get(name)?.jobs?.busy) throw new Error('Wait for the current job to stop');
      return new JobJournal(profiles.dir, profiles.get(name)).archive();
    case 'jobs-start': fleet.startJobs(name, request); break;
    case 'jobs-status': return fleet.get(name)?.jobs?.snapshot() || null;
    case 'jobs-stop': fleet.get(name)?.jobs?.stop(); break;
    case 'ai-start': fleet.enableChat(name, request); break;
    case 'ai-stop': fleet.disableChat(); break;
    case 'ai-draft': return fleet.draft(request);
    case 'ai-memory': return fleet.brain().memory.list();
    case 'ai-clear': fleet.disableChat(); fleet.brain().memory.clear(); break;
    case 'ai-teach':
      if ([...fleet.passwords.values()].some(p => p && [request.topic, request.note].some(text => String(text).includes(p)))) throw new Error('Sensitive note');
      fleet.brain().memory.teach(request.topic, request.note); break;
    case 'telemetry': return snapshot(fleet.get(name));
    case 'ollama-status': return ollamaStatus();
    case 'watch': fleet.watch(name, request.enabled === true); break;
    case 'route': fleet.route(name, request); break;
    case 'list':
      return [...profiles.rows.values()].map(profile => {
        const name = profile.expectedName;
        const worker = fleet.get(name);
        return {
          name,
          host: profile.host,
          port: profile.port,
          version: profile.version,
          auth: profile.auth,
          capabilities: profile.capabilities || [],
          network: profile.network || {mode: "direct"},
          autoLogin: Boolean(profile.autoLogin),
          rememberPassword: Boolean(profile.rememberPassword),
          state: fleet.status(name),
          phase: fleet.phase(name),
          health: Number.isFinite(worker?.bot?.health) && worker.state === 'online' ? Math.round(worker.bot.health) : null,
          aiChat: fleet.chatWorker === fleet.get(name) && Boolean(fleet.chatWorker),
          jobs: Boolean(fleet.get(name)?.jobs?.busy),
          task: (worker?.jobs?.busy ? worker.jobs.state : '') || worker?.route || (worker?.flight?.running ? worker.flight.state : '') || (worker?.arena?.running ? worker.arena.state : '') || '',
          flight: Boolean(fleet.get(name)?.flight?.running),
          arena: Boolean(fleet.get(name)?.arena?.running),
          error: fleet.lastErrors.get(name.toLowerCase()) ?? ''
        };
      });
    case 'add': {
      const profile = profiles.add({
        expectedName: name,
        host: request.host,
        port: request.port,
        version: request.version,
        auth: request.auth
      });
      try {
        if (request.password || request.autoLogin || request.remember) {
          fleet.setPassword(name, request.password, request.autoLogin, request.remember);
        }
      } catch (error) {
        profiles.remove(profile.expectedName);
        throw error;
      }
      break;
    }
    case 'remove':
      if (fleet.status(name) !== 'offline') throw new Error('Disconnect first');
      fleet.forgetPassword(name);
      profiles.remove(name);
      break;
    case 'reset':
      if (fleet.status(name) !== 'offline') throw new Error('Disconnect first');
      profiles.replace(name, { cache: randomUUID() });
      break;
    case 'password': fleet.setPassword(name, request.password, request.autoLogin, request.remember); break;
    case 'forget-password': fleet.forgetPassword(name); break;
    case 'login': fleet.login(name, request.password); break;
    case 'connect':
      fleet.start(name, request.reconnect === true);
      if (fleet.get(name)) fleet.watch(name, request.watch !== false);
      break;
    case 'approve': fleet.approve(name); break;
    case 'disconnect': fleet.disconnect(name); break;
    case 'disconnect-all': fleet.closeAll(); break;
    case 'stop': fleet.stop(name); break;
    case 'mission-start': fleet.startMission(name, request); break;
    case 'arena-start': fleet.startArena(name, request); break;
    case 'arena-stop': fleet.stopArena(name); break;
    case 'arena-stop-all': for (const worker of fleet.active.values()) worker.arena?.stop(); break;
    case 'flight-start': fleet.startFlight(name, request); break;
    case 'flight-land': fleet.landFlight(name); break;
    case 'arena-stats': return fleet.arenaStats(name);
    case 'flight-stop': fleet.stopFlight(name); break;
    case 'stop-tasks': fleet.stopTasks(); break;
    case 'goto':
      if (![request.x, request.y, request.z].every(value => typeof value === 'string' && /^-?\d+$/.test(value))) {
        throw new Error('Integer coordinates required');
      }
      fleet.goto(name, Number(request.x), Number(request.y), Number(request.z));
      break;
    case 'position': return fleet.position(name);
    case 'inventory': return fleet.inventory(name);
    case 'chat': fleet.chat(name, request.message); break;
    default: throw new Error('Unknown action');
  }
  return null;
}

function main() {
  process.umask(0o077);
  const send = message => process.stdout.write(JSON.stringify(message) + '\n');
  const dir = process.env.BLOCKFLEET_HOME || join(homedir(), '.local', 'share', 'blockfleet-core');
  const profiles = new Profiles(dir);
  const fleet = new Fleet(profiles, minecraft, message => send({ event: 'log', message }));
  const rl = createInterface({ input: process.stdin, terminal: false });
  let closing = false;

  function close() {
    if (closing) return;
    closing = true;
    fleet.shutdown();
    rl.close();
    setTimeout(() => process.exit(0), 250);
  }

  rl.on('line', async line => {
    let request;
    try {
      request = JSON.parse(line);
      if (request.action === 'exit') {
        close();
        return;
      }
      const data = await dispatch(profiles, fleet, request);
      send({ id: request.id, action: request.action, ok: true, data });
    } catch (error) {
      send({ id: request?.id, action: request?.action, ok: false, error: safeDiagnostic(error) });
    }
  });
  rl.on('close', close);
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
  send({ event: 'ready' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(safeDiagnostic(error));
    process.exitCode = 1;
  }
}
