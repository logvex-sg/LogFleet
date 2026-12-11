import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Profiles } from './profiles.js';
import { Fleet } from './fleet.js';
import * as minecraft from './minecraft.js';
import { safeDiagnostic } from './diagnostics.js';

const help = `add NAME HOST [PORT] [VERSION]
add-offline NAME HOST [PORT] [VERSION]
add-local NAME [PORT] [VERSION]
list
connect NAME
approve NAME
disconnect NAME
disconnect-all
pos NAME
inv NAME
goto NAME X Y Z
stop NAME
say NAME MESSAGE
watch NAME on|off
reset-auth NAME
remove NAME
help
exit`;

function checkArgs(args, min, max = min) {
  if (args.length < min || args.length > max) {
    throw new Error('Invalid arguments');
  }
}

function runCommand(line, profiles, fleet, quit) {
  const [command, ...args] = line.trim().split(/\s+/);
  const [name, a, b, c] = args;

  switch (command) {
    case '':
      break;
    case 'help':
      checkArgs(args, 0);
      console.log(help);
      break;
    case 'add':
      checkArgs(args, 2, 4);
      profiles.add({ expectedName: name, host: a, port: b, version: c });
      console.log(`Saved ${name}`);
      break;
    case 'add-offline':
      checkArgs(args, 2, 4);
      profiles.add({ expectedName: name, host: a, port: b, version: c, auth: 'offline' });
      break;
    case 'add-local':
      checkArgs(args, 1, 3);
      profiles.add({
        expectedName: name,
        host: '127.0.0.1',
        port: a,
        version: b,
        auth: 'offline'
      });
      console.log(`Saved ${name}`);
      break;
    case 'list':
      checkArgs(args, 0);
      console.table([...profiles.rows.values()].map(profile => ({
        name: profile.expectedName,
        server: `${profile.host}:${profile.port}`,
        auth: profile.auth,
        state: fleet.status(profile.expectedName),
        error: fleet.lastErrors.get(profile.expectedName.toLowerCase()) || ''
      })));
      break;
    case 'connect':
      checkArgs(args, 1);
      fleet.start(name);
      break;
    case 'approve':
      checkArgs(args, 1);
      fleet.approve(name);
      break;
    case 'disconnect':
      checkArgs(args, 1);
      fleet.disconnect(name);
      break;
    case 'disconnect-all':
      checkArgs(args, 0);
      fleet.closeAll();
      break;
    case 'pos':
      checkArgs(args, 1);
      console.log(fleet.position(name));
      break;
    case 'inv':
      checkArgs(args, 1);
      console.log(fleet.inventory(name).join('\n') || '(empty)');
      break;
    case 'goto':
      checkArgs(args, 4);
      if (![a, b, c].every(value => /^-?\d+$/.test(value))) {
        throw new Error('Integer coordinates required');
      }
      fleet.goto(name, Number(a), Number(b), Number(c));
      break;
    case 'stop':
      checkArgs(args, 1);
      fleet.stop(name);
      break;
    case 'say':
      checkArgs(args, 2, Infinity);
      fleet.chat(name, args.slice(1).join(' '));
      break;
    case 'watch':
      checkArgs(args, 2);
      if (a !== 'on' && a !== 'off') throw new Error('Use on or off');
      fleet.watch(name, a === 'on');
      break;
    case 'reset-auth':
      checkArgs(args, 1);
      if (fleet.get(name)) throw new Error('Disconnect first');
      profiles.replace(name, { cache: randomUUID() });
      console.log('Sign-in reset');
      break;
    case 'remove':
      checkArgs(args, 1);
      if (fleet.get(name)) throw new Error('Disconnect first');
      fleet.forgetPassword(name);
      profiles.remove(name);
      console.log(`Removed ${name}`);
      break;
    case 'quit':
    case 'exit':
      checkArgs(args, 0);
      quit();
      break;
    default:
      throw new Error('Unknown command');
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length) {
    if (args.length === 1 && args[0] === '--doctor') {
      minecraft.dependencies();
      console.log(`Node ${process.version}; dependencies OK`);
      return;
    }
    if (args.length === 1 && args[0] === '--help') {
      console.log(help);
      return;
    }
    throw new Error('Unknown option');
  }

  const dir = process.env.BLOCKFLEET_HOME || join(homedir(), '.local', 'share', 'blockfleet-core');
  const profiles = new Profiles(dir);
  const fleet = new Fleet(profiles, minecraft);
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
    prompt: 'bf> '
  });
  let closed = false;

  function quit() {
    if (closed) return;
    fleet.closeAll();
    rl.close();
  }

  rl.on('line', line => {
    if (closed) return;
    try {
      runCommand(line, profiles, fleet, quit);
    } catch (error) {
      console.error(safeDiagnostic(error));
    }
    if (!closed) rl.prompt();
  });

  rl.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  rl.on('close', () => {
    closed = true;
    fleet.closeAll();
    setTimeout(() => process.exit(process.exitCode ?? 0), 750).unref();
  });
  rl.prompt();
}

process.umask(0o077);
try {
  main();
} catch (error) {
  console.error(safeDiagnostic(error));
  process.exitCode = 1;
}
