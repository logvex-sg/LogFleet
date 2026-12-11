import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatBrain, Memory, Inference, clean } from '../src/brain.js';
import { Profiles } from '../src/profiles.js';
import { Fleet } from '../src/fleet.js';
import { EventEmitter } from 'node:events';
import { dispatch } from '../src/desktop.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const url = 'http://127.0.0.1:11434/api/generate';
const response = text => ({ ok: true, json: async () => ({ response: text }) });
function memory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bf-brain-'));
  const db = new Memory(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  return { db, dir };
}

test('AI filter rejects commands, numeric and spelled coordinates, private markers and control characters', () => {
  for (const text of ['/kill', 'try /tpa', 'go to 20 64 -30', 'negative five', 'send your password', 'https://example.com', '#goto', 'hello\nworld', 'abc\u200bdef', '@someone', 'my stash']) assert.equal(clean(text), null, text);
  assert.equal(clean('server running on hopes and prayers'), 'server running on hopes and prayers');
});

test('SQLite persists replies, notes and aggregate slang', t => {
  const { db, dir } = memory(t);
  db.save('why is spawn destroyed', 'average anarchy experience');
  db.save('where are coords', 'invalid');
  db.teach('spawn', 'terrain is chaotic');
  db.observe('bruh spawn is cooked');
  const second = new Memory(dir);
  try {
    assert.deepEqual(second.recall('spawn terrain'), ['average anarchy experience']);
    assert.deepEqual(second.facts('spawn terrain'), ['terrain is chaotic']);
    assert.equal(second.list().replies.length, 1);
    assert.equal(second.style().length, 3);
    assert.equal(statSync(join(dir,'assistant.sqlite')).mode & 0o777, 0o600);
    second.clear();
    assert.deepEqual(second.list(), { replies: [], facts: [], style: [] });
  } finally { second.close(); }
});

test('inference serializes requests including response body and rejects excess work', async () => {
  let finish;
  let calls = 0;
  const broker = new Inference(async () => {
    calls++;
    if (calls === 1) return { ok: true, json: () => new Promise(resolve => { finish = resolve; }) };
    return response('second');
  }, 1);
  const first = broker.generate(url, {});
  await tick();
  const second = broker.generate(url, {});
  await assert.rejects(broker.generate(url, {}), /queue full/);
  await assert.rejects(broker.generate('http://elsewhere', {}), /Local Ollama/);
  assert.equal(calls, 1);
  finish({ response: 'first' });
  assert.equal((await (await first).json()).response, 'first');
  assert.equal((await (await second).json()).response, 'second');
});

test('cancelled queued generation never reaches Ollama', async () => {
  let finish, calls = 0;
  const broker = new Inference(() => { calls++; return new Promise(resolve => { finish = resolve; }); });
  const first = broker.generate(url, {});
  const controller = new AbortController();
  const second = broker.generate(url, { signal: controller.signal });
  controller.abort();
  finish(response('ok'));
  await first;
  await assert.rejects(second, /Cancelled/);
  assert.equal(calls, 1);
});

test('chat uses memory, labels output, applies cooldown and duplicate detection', async t => {
  const { db } = memory(t);
  let time = 0;
  db.teach('spawn', 'terrain is chaotic');
  const broker = new Inference(async (_, request) => {
    const input = JSON.parse(request.body);
    assert.equal(input.model, 'qwen2.5:7b');
    assert.match(input.prompt, /terrain is chaotic/);
    return response('average anarchy experience');
  });
  const brain = new ChatBrain(db, broker, () => {}, () => time);
  assert.equal(await brain.reply('why is spawn destroyed', 'qwen2.5:7b', true), '[AI] average anarchy experience');
  await assert.rejects(brain.reply('spawn question'), /cooling down/);
  time = 5000;
  await assert.rejects(brain.reply('why is spawn destroyed'), /Repeated AI question/);
  await assert.rejects(brain.reply('spawn terrain', 'qwen2.5:7b', true), /Repeated AI reply/);
  assert.equal(db.list().replies.length, 1);
});

test('unsafe model output is discarded and not saved', async t => {
  const { db } = memory(t);
  const brain = new ChatBrain(db, new Inference(async () => response('/kill')));
  await assert.rejects(brain.reply('hello there', 'qwen2.5:7b', true), /blocked/);
  assert.equal(db.list().replies.length, 0);
});

function fleetFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bf-integrated-'));
  const profiles = new Profiles(dir);
  profiles.add({ expectedName: 'TestBot', host: 'localhost', auth: 'offline' });
  const sent = [], moves = [];
  const bot = Object.assign(new EventEmitter(), { username: 'TestBot', entity: { position: {x: 0,y: 64,z: 0} },
    chat: m => sent.push(m), end() {}, clearControlStates() {}, pathfinder: { setGoal() {}, goto: async g => moves.push(g.args) } });
  const fleet = new Fleet(profiles, { connect: () => ({ bot, configure() {}, goals: { GoalNear: class { constructor(...args) { this.args = args; } } } }) }, () => {});
  t.after(() => { fleet.shutdown(); rmSync(dir, { recursive: true, force: true }); });
  fleet.start('TestBot'); bot.emit('spawn');
  return { fleet, bot, sent, moves, profiles };
}

test('AI chat requires approval, accepts only approved public trigger, and excludes fleet accounts', async t => {
  const { fleet, bot, sent, profiles } = fleetFixture(t);
  fleet.inference.request = async () => response('server is cooked');
  const settings = { prefix: '!ai', participants: 'Alice, TestBot', remember: true };
  assert.throws(() => fleet.enableChat('TestBot', settings), /permits/);
  dispatch(profiles, fleet, { action: 'ai-start', name: 'TestBot', ...settings, permission: true });
  bot.emit('chat', 'Other', '!ai why is spawn destroyed');
  bot.emit('chat', 'TestBot', '!ai why is spawn destroyed');
  bot.emit('chat', 'Alice', 'bruh lag');
  await tick();
  assert.deepEqual(sent, []);
  bot.emit('chat', 'Alice', '!ai why is spawn destroyed');
  await tick(); await tick();
  assert.deepEqual(sent, ['[AI] server is cooked']);
  assert.equal(fleet.memory.list().replies.length, 1);
  assert.equal(fleet.memory.style().length, 2);
  assert.equal(dispatch(profiles, fleet, { action: 'list' })[0].aiChat, true);
});

test('emergency stop cancels in-flight chat and prevents stale sends', async t => {
  const { fleet, bot, sent } = fleetFixture(t);
  let finish;
  fleet.inference.request = () => new Promise(resolve => { finish = resolve; });
  fleet.enableChat('TestBot', { permission: true, participants: 'Alice' });
  bot.emit('chat', 'Alice', '!qbastyAI why is spawn destroyed');
  await tick();
  fleet.stopTasks();
  finish(response('server is cooked'));
  await tick(); await tick();
  assert.deepEqual(sent, []);
});

test('routes require permission and execute ordered waypoints', async t => {
  const { fleet, moves } = fleetFixture(t);
  assert.throws(() => fleet.route('TestBot', { points: '1 64 1' }), /permitted/);
  assert.throws(() => fleet.route('TestBot', { permission: true, points: '1 999 1' }));
  fleet.route('TestBot', { permission: true, points: '1 64 1; 2 65 3' });
  await tick();
  assert.deepEqual(moves, [[1,64,1,1],[2,65,3,1]]);
  assert.equal(fleet.get('TestBot').route, '');
});

test('stopped route cannot start the next leg', async t => {
  const { fleet, bot } = fleetFixture(t);
  let finish, calls = 0;
  bot.pathfinder.goto = () => { calls++; return new Promise(resolve => { finish = resolve; }); };
  fleet.route('TestBot', { permission: true, points: '1 64 1; 2 65 3' });
  await tick(); fleet.stop('TestBot'); finish(); await tick();
  assert.equal(calls, 1);
  assert.equal(fleet.get('TestBot').route, '');
});
