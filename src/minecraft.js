import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { connectTransport } from './transport.js';

const require = createRequire(import.meta.url);

export function dependencies() {
  for (const name of ['mineflayer', 'mineflayer-pathfinder', 'prismarine-auth']) {
    require(name);
  }
}

export function authenticate(dir, profile, onCode) {
  const { Authflow, Titles } = require('prismarine-auth');
  const cache = join(dir, 'auth', profile.cache);
  mkdirSync(cache, { recursive: true, mode: 0o700 });

  const options = {
    flow: 'live',
    authTitle: Titles.MinecraftNintendoSwitch,
    deviceType: 'Nintendo'
  };
  const flow = new Authflow(profile.expectedName, cache, options, response => {
    const code = String(response.user_code ?? response.userCode ?? '');
    if (!/^[A-Za-z0-9-]{4,24}$/.test(code)) throw new Error('Invalid device code');
    onCode(code);
  });
  return flow.getMinecraftJavaToken({ fetchProfile: true, fetchCertificates: true });
}

export function connect(profile, credentials, identity) {
  const { createBot } = require('mineflayer');
  const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');

  const options = {
    username: identity.name,
    host: profile.host,
    port: profile.port,
    version: profile.version === 'auto' ? false : profile.version,
    viewDistance: 'tiny',
    hideErrors: true,
    logErrors: false,
    connect: client => connectTransport(client, profile)
  };

  if (profile.auth === 'offline') {
    options.auth = 'offline';
  } else {
    options.auth = (client, opts) => {
      queueMicrotask(() => {
        try {
          const session = {
            accessToken: credentials.token,
            selectedProfile: credentials.profile,
            availableProfile: [credentials.profile]
          };
          client.session = session;
          client.username = identity.name;
          if (credentials.certificates) Object.assign(client, credentials.certificates);
          opts.haveCredentials = true;
          opts.accessToken = credentials.token;
          client.emit('session', session);
          opts.connect(client);
        } catch (error) {
          client.emit('error', error);
        }
      });
    };
  }

  const bot = createBot(options);
  bot.loadPlugin(pathfinder);

  function configure() {
    const moves = new Movements(bot);
    moves.canDig = false;
    moves.allow1by1towers = false;
    moves.scafoldingBlocks = [];
    moves.allowParkour = false;
    bot.pathfinder.setMovements(moves);
  }

  return { bot, goals, configure };
}
