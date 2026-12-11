import { spawnSync } from 'node:child_process';

export function validatePassword(password) {
  if (typeof password !== 'string' || !password || password.length > 200 || /\s|[\x00-\x1f\x7f]/.test(password)) {
    throw new Error('Invalid server password');
  }
  return password;
}

function attributes(profile) {
  return ['application', 'blockfleet', 'account', profile.cache, 'host', profile.host, 'port', String(profile.port)];
}

export const keyring = {
  get(profile) {
    const result = spawnSync('secret-tool', ['lookup', ...attributes(profile)], {
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore']
    });
    if (result.status !== 0) return undefined;
    return validatePassword(result.stdout.trimEnd());
  },
  set(profile, password) {
    const result = spawnSync('secret-tool', ['store', '--label=BlockFleet server login', ...attributes(profile)], {
      input: password, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'ignore', 'ignore']
    });
    if (result.status !== 0) throw new Error('Linux keyring unavailable. Use session-only storage or install libsecret-tools and unlock your keyring.');
  },
  clear(profile) {
    const result = spawnSync('secret-tool', ['clear', ...attributes(profile)], {
      timeout: 5000, stdio: 'ignore'
    });
    if (result.error || result.status !== 0) throw new Error('Could not clear the Linux keyring entry');
  }
};

export function loginPrompt(message, position, sender) {
  if (position !== 'system' || sender != null) return false;
  const text = String(message).replace(/§[0-9a-fk-or]/gi, '').trim();
  return /^(?:(?:please )?(?:log[ -]?in|authenticate)(?: (?:with|using|by typing))?[: ]+|(?:please )?(?:use|type|enter)[: ]+)?\/login\s+(?:<password>|\[password\]|password)\s*[.!]?$/i.test(text);
}
