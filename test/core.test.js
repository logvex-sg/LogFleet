import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Profiles, validateProfile } from '../src/profiles.js';
import { Fleet } from '../src/fleet.js';
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, changes = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bf-core-'));
  const store = new Profiles(dir);
  store.add({ expectedName: 'TestBot', host: 'localhost', ...changes });
  const logs = [], bots = [];
  let resolveAuth;
  const adapter = { authenticate: () => new Promise(resolve => { resolveAuth = resolve; }), connect: (_p, _credentials, identity) => {
    const bot = Object.assign(new EventEmitter(), { username: identity.name, entity: { position: { x: 1, y: 64, z: 2 } }, inventory: { items: () => [{ name: 'stone', count: 2 }] }, clearControlStates() {}, end() { this.ended = true; this.emit('end', 'closed'); }, chat(message) { this.message = message; }, pathfinder: { setGoal() {}, goto: async () => {} } });
    bots.push(bot); return { bot, configure() {}, goals: { GoalNear: class {} } };
  } };
  const fleet = new Fleet(store, adapter, m => logs.push(m));
  t.after(() => { fleet.closeAll(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, store, fleet, adapter, logs, bots, auth: (name = 'TestBot', id = 'a'.repeat(32)) => resolveAuth({ token: 'test-token', profile: { name, id } }) };
}
test('validates host, port and versions', () => {
  const p = { expectedName: 'TestBot', host: 'localhost' };
  for (const change of [{ host: 'https://localhost' }, { port: 0 }, { port: 65536 }, { version: 'x' }, { expectedName: '../x' }]) assert.throws(() => validateProfile({ ...p, ...change }));
  assert.equal(validateProfile(p).port, 25565);
  assert.equal(validateProfile({ ...p, host: 'example.com', auth: 'offline' }).auth, 'offline');
});
test('profiles persist with private permissions; case-insensitive duplicates rejected', t => {
  const { dir, store } = fixture(t);
  assert.throws(() => store.add({ expectedName: 'testbot', host: 'localhost' }));
  assert.equal(new Profiles(dir).get('TESTBOT').host, 'localhost');
  assert.equal(statSync(join(dir, 'profiles.json')).mode & 0o777, 0o600);
  store.remove('testbot'); assert.equal(new Profiles(dir).rows.size, 0);
});
test('legacy profiles migrate once with a private backup', t => {
  const dir=mkdtempSync(join(tmpdir(),'bf-migrate-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const legacy=JSON.stringify([{expectedName:'OldBot',host:'localhost',auth:'offline'}])+'\n';
  writeFileSync(join(dir,'profiles.json'),legacy,{mode:0o644});
  assert.equal(new Profiles(dir).get('OldBot').host,'localhost');
  assert.equal(readFileSync(join(dir,'profiles.json.v0.bak'),'utf8'),legacy);
  assert.equal(statSync(join(dir,'profiles.json.v0.bak')).mode & 0o777,0o600);
  assert.equal(JSON.parse(readFileSync(join(dir,'profiles.json'),'utf8')).version,1);
  new Profiles(dir);
  assert.equal(readFileSync(join(dir,'profiles.json.v0.bak'),'utf8'),legacy);
  writeFileSync(join(dir,'profiles.json'),JSON.stringify({version:99,profiles:[]}));
  assert.throws(()=>new Profiles(dir),/Unsupported profiles version/);
});
test('Microsoft identity verified before joining and explicitly approved', async t => {
  const { fleet, bots, auth, store } = fixture(t);
  fleet.start('TestBot'); await tick(); auth(); await tick();
  assert.equal(fleet.status('TestBot'), 'awaiting approval'); assert.equal(bots.length, 0);
  fleet.approve('TestBot'); assert.equal(bots.length, 1); assert.equal(store.get('TestBot').verifiedUuid, 'a'.repeat(32));
  bots[0].emit('login'); assert.equal(fleet.status('TestBot'), 'waiting for spawn');
  bots[0].emit('spawn'); assert.equal(fleet.status('TestBot'), 'online');
  assert.equal(fleet.position('TestBot'), '1.0 64.0 2.0'); assert.deepEqual(fleet.inventory('TestBot'), ['stone x2']);
});
test('wrong account never reaches connect', async t => {
  const { fleet, auth, bots } = fixture(t); fleet.start('TestBot'); await tick(); auth('WrongBot'); await tick();
  assert.equal(bots.length, 0); assert.equal(fleet.status('TestBot'), 'offline'); assert.match(fleet.lastErrors.get('testbot'), /Wrong Minecraft account/);
});
test('pinned UUID cannot silently change', async t => {
  const { fleet, auth, bots } = fixture(t, { verifiedUuid: 'b'.repeat(32) }); fleet.start('TestBot'); await tick(); auth(); await tick();
  assert.equal(bots.length, 0); assert.match(fleet.lastErrors.get('testbot'), /UUID mismatch/);
});
test('late authentication ignored after disconnect', async t => {
  const { fleet, auth, bots } = fixture(t); fleet.start('TestBot'); await tick(); fleet.disconnect('TestBot'); auth(); await tick();
  assert.equal(bots.length, 0); assert.equal(fleet.status('TestBot'), 'offline');
});
test('kick closes worker and preserves failure reason', t => {
  const { fleet, bots } = fixture(t, { auth: 'offline' }); fleet.start('TestBot'); bots[0].emit('spawn'); bots[0].emit('kicked', 'maintenance');
  assert.equal(fleet.status('TestBot'), 'offline'); assert.equal(bots[0].ended, true); assert.match(fleet.lastErrors.get('testbot'), /maintenance/);
});
test('movement completion not reported after cancellation', async t => {
  const { fleet, bots, logs } = fixture(t, { auth: 'offline' }); fleet.start('TestBot'); bots[0].emit('spawn');
  let finish; bots[0].pathfinder.goto = () => new Promise(resolve => { finish = resolve; });
  fleet.goto('TestBot', 0, 64, 0); await tick(); fleet.stop('TestBot'); finish(); await tick();
  assert.equal(logs.some(m => m.includes('Destination reached')), false);
});
test('cancelled queued movement never starts', async t => {
  const { fleet, bots } = fixture(t, { auth: 'offline' }); fleet.start('TestBot'); bots[0].emit('spawn');
  let calls = 0; bots[0].pathfinder.goto = async () => { calls++; };
  fleet.goto('TestBot', 0, 64, 0); fleet.stop('TestBot'); await tick(); assert.equal(calls, 0);
});
test('invalid coordinates, premature commands and duplicate start rejected', t => {
  const { fleet, bots } = fixture(t, { auth: 'offline' }); fleet.start('TestBot'); assert.throws(() => fleet.start('TestBot')); assert.throws(() => fleet.inventory('TestBot'));
  bots[0].emit('spawn'); assert.throws(() => fleet.goto('TestBot', Infinity, 64, 0)); assert.throws(() => fleet.goto('TestBot', 0, 320, 0));
});
test('bot error leaves worker offline, stale events ignored', t => {
  const { fleet, bots } = fixture(t, { auth: 'offline' }); fleet.start('TestBot'); bots[0].emit('error', Error('connection refused')); bots[0].emit('spawn');
  assert.equal(fleet.status('TestBot'), 'offline'); assert.match(fleet.lastErrors.get('testbot'), /connection refused/);
});
test('chat control characters not printed or sent', t => {
  const { fleet, bots, logs } = fixture(t, { auth: 'offline' }); fleet.start('TestBot'); bots[0].emit('spawn'); fleet.watch('TestBot', true); bots[0].emit('messagestr', '\x1b[2J');
  assert.equal(logs.some(m => m.includes('\x1b')), false); assert.throws(() => fleet.chat('TestBot', 'hello\nworld'));
});
test('spawn timeout cleans up connection', async t => {
  const { fleet, bots } = fixture(t, { auth: 'offline' }); fleet.timers.spawn = 10; fleet.start('TestBot'); await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(fleet.status('TestBot'), 'offline'); assert.equal(bots[0].ended, true);
});

test('disconnect before movement controls exist', t => {
  const { fleet, bots, logs } = fixture(t, { auth: 'offline' });
  fleet.start('TestBot');
  delete bots[0].clearControlStates;
  delete bots[0].pathfinder;
  fleet.disconnect('TestBot');
  assert.equal(fleet.status('TestBot'), 'offline');
  assert.equal(bots[0].ended, true);
  assert.equal(logs.some(message => message.includes('Stop:')), false);
});

test('stop falls back to individual movement controls', t => {
  const { fleet, bots } = fixture(t, { auth: 'offline' });
  fleet.start('TestBot');
  const bot = bots[0];
  bot.emit('spawn');
  delete bot.clearControlStates;
  const controls = [];
  bot.setControlState = (name, state) => controls.push([name, state]);
  fleet.stop('TestBot');
  assert.equal(controls.length, 7);
  assert.ok(controls.every(([, state]) => state === false));
});

test('disconnect before spawn retains the reason', t => {
  const { fleet, bots } = fixture(t, { auth: 'offline' });
  fleet.start('TestBot');
  bots[0].emit('end', 'server closed');
  assert.equal(fleet.lastErrors.get('testbot'), 'server closed');
});


test('previously approved Microsoft UUID joins automatically', async t => {
  const { fleet, bots, auth } = fixture(t, { verifiedUuid: 'a'.repeat(32) });
  fleet.start('TestBot'); await tick(); auth(); await tick();
  assert.equal(bots.length, 1);
  assert.equal(fleet.status('TestBot'), 'connecting');
});

test('offline password is never persisted in profiles; auto login only once on system prompt', t => {
  const { fleet, bots, logs, dir } = fixture(t, { auth: 'offline', host: 'example.com' });
  fleet.setPassword('TestBot', 'test-secret', true, false);
  assert.ok(!readFileSync(join(dir, 'profiles.json'), 'utf8').includes('test-secret'));
  fleet.start('TestBot');
  const bot = bots[0];
  bot.emit('login');
  bot.emit('messagestr', 'Please login with /login <password>', 'chat', {}, 'someone');
  assert.equal(bot.message, undefined);
  bot.emit('messagestr', 'Please login with /login <password>', 'system');
  assert.equal(bot.message, '/login test-secret');
  bot.message = undefined;
  bot.emit('messagestr', 'Please login with /login <password>', 'system');
  assert.equal(bot.message, undefined);
  fleet.watch('TestBot', true);
  bot.emit('messagestr', 'echo test-secret', 'system');
  assert.ok(logs.every(line => !line.includes('test-secret')));
});

test('remembered server password is retrieved only for its configured profile', t => {
  const { fleet, bots, store } = fixture(t, { auth: 'offline', host: 'example.com' });
  let saved;
  fleet.secrets = {
    set(profile, password) { saved = [profile.cache, password]; },
    get(profile) { assert.equal(profile.cache, saved[0]); return saved[1]; },
    clear(profile) { assert.equal(profile.cache, saved[0]); saved = undefined; }
  };
  fleet.setPassword('TestBot', 'test-secret', true, true);
  fleet.passwords.clear();
  fleet.start('TestBot');
  bots[0].emit('login');
  bots[0].emit('messagestr', '/login <password>', 'system');
  assert.equal(bots[0].message, '/login test-secret');
  fleet.disconnect('TestBot');
  fleet.forgetPassword('TestBot');
  assert.equal(saved, undefined);
  assert.equal(store.get('TestBot').rememberPassword, undefined);
});

test('manual server login uses supplied password without logging it', t => {
  const { fleet, bots, logs } = fixture(t, { auth: 'offline' });
  fleet.start('TestBot');
  bots[0].emit('login');
  fleet.login('TestBot', 'manual-secret');
  assert.equal(bots[0].message, '/login manual-secret');
  assert.ok(logs.every(line => !line.includes('manual-secret')));
  assert.throws(() => fleet.login('TestBot', 'bad\npassword'));
});

test('opt-in reconnect after network end, no reconnect after kick', async t => {
  const {fleet,bots}=fixture(t,{auth:'offline'}); fleet.reconnectDelay=5;
  fleet.start('TestBot',true); bots[0].emit('spawn'); bots[0].emit('end','socketClosed');
  assert.equal(fleet.status('TestBot'),'reconnecting');
  await new Promise(r=>setTimeout(r,25)); assert.equal(bots.length,2);
  bots[1].emit('spawn'); bots[1].emit('kicked','not allowed');
  await new Promise(r=>setTimeout(r,25)); assert.equal(bots.length,2);
});
test('manual disconnect cancels scheduled reconnect', async t => {
  const {fleet,bots}=fixture(t,{auth:'offline'}); fleet.reconnectDelay=10;
  fleet.start('TestBot',true); bots[0].emit('spawn'); bots[0].emit('end','socketClosed');
  fleet.disconnect('TestBot'); await new Promise(r=>setTimeout(r,35));
  assert.equal(bots.length,1); assert.equal(fleet.status('TestBot'),'offline');
});

test('reconnect preserves chat display preference and records last disconnect reason', async t => {
  const {fleet,bots}=fixture(t,{auth:'offline'}); fleet.reconnectDelay=5;
  fleet.start('TestBot',true); bots[0].emit('spawn'); fleet.watch('TestBot',true);
  bots[0].emit('end','socketClosed');
  assert.equal(fleet.lastErrors.get('testbot'),'socketClosed');
  await new Promise(r=>setTimeout(r,25));
  assert.equal(bots.length,2); assert.equal(fleet.get('TestBot').chat,true);
});

test('global connection limit rejects another worker', t => {
  const {fleet,store}=fixture(t,{auth:'offline'});
  store.add({expectedName:'OtherBot',host:'localhost',auth:'offline'});
  fleet.connectionLimit=1; fleet.start('TestBot');
  assert.throws(()=>fleet.start('OtherBot'),/connection limit/);
});

test('container lock serializes workers on the same server and coordinates', async t => {
  const {fleet,store}=fixture(t,{auth:'offline'});
  const profile=store.get('TestBot');
  const first=await fleet.lockContainer(profile,[1,64,1]);
  let entered=false;
  const second=fleet.lockContainer(profile,[1,64,1]).then(release=>{entered=true;return release;});
  await tick(); assert.equal(entered,false);
  const other=await fleet.lockContainer(profile,[2,64,1]); other();
  first();
  const release=await second;
  assert.equal(entered,true);
  release();
  assert.equal(fleet.containerLocks.size,0);
});
