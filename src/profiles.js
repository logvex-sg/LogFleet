import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, copyFileSync, chmodSync, constants } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateUsername } from './identity.js';
import { validateNetwork } from './transport.js';

export function validateProfile(profile) {
  const expectedName = validateUsername(profile.expectedName);
  const host = String(profile.host ?? '');
  const port = Number(profile.port ?? 25565);
  const version = String(profile.version ?? 'auto');
  const auth = profile.auth ?? 'microsoft';
  const verifiedUuid = profile.verifiedUuid;
  const cache = profile.cache ?? randomUUID();

  if (!/^[a-zA-Z0-9.-]{1,253}$/.test(host)) throw new Error('Invalid hostname');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  if (version !== 'auto' && !/^\d+\.\d+(?:\.\d+)?$/.test(version)) throw new Error('Invalid version');
  if (!['microsoft', 'offline'].includes(auth)) throw new Error('Invalid authentication mode');
  if (verifiedUuid !== undefined && !/^[a-f0-9]{32}$/i.test(verifiedUuid)) {
    throw new Error('Invalid UUID');
  }
  if (!/^[a-f0-9-]{36}$/i.test(cache)) throw new Error('Invalid cache identifier');

  const result = { expectedName, host, port, version, auth, cache };
  if (verifiedUuid) result.verifiedUuid = verifiedUuid;
  if (profile.network !== undefined) result.network = validateNetwork(profile.network);
  if (profile.capabilities !== undefined) {
    if (!Array.isArray(profile.capabilities) || profile.capabilities.length > 7 || profile.capabilities.some(role => !['builder','logistics','supply','transportation','stasis','maintenance','survey'].includes(role))) throw new Error('Invalid capabilities');
    result.capabilities = [...new Set(profile.capabilities)];
  }
  if (auth === 'offline' && profile.autoLogin === true) result.autoLogin = true;
  if (auth === 'offline' && profile.rememberPassword === true) result.rememberPassword = true;
  return result;
}

export class Profiles {
  constructor(dir) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, 'profiles.json');
    this.rows = new Map();

    let rows = [];
    let legacy = false;
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      if (Array.isArray(saved)) { rows = saved; legacy = true; }
      else if (saved?.version === 1 && Array.isArray(saved.profiles)) rows = saved.profiles;
      else throw new Error('Unsupported profiles version');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    for (const raw of rows) {
      const profile = validateProfile(raw);
      const key = profile.expectedName.toLowerCase();
      if (this.rows.has(key)) throw new Error('Duplicate profile');
      this.rows.set(key, profile);
    }
    if (legacy) {
      try { copyFileSync(this.file, `${this.file}.v0.bak`, constants.COPYFILE_EXCL); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      chmodSync(`${this.file}.v0.bak`, 0o600);
      this.save();
    }
  }

  save() {
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    const json = JSON.stringify({version:1, profiles:[...this.rows.values()]}, null, 2) + '\n';
    try {
      writeFileSync(tmp, json, { mode: 0o600, flag: 'wx' });
      renameSync(tmp, this.file);
    } finally {
      try {
        unlinkSync(tmp);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }

  get(name) {
    const profile = this.rows.get(String(name ?? '').toLowerCase());
    if (!profile) throw new Error('Unknown profile');
    return profile;
  }

  add(input) {
    const profile = validateProfile(input);
    const key = profile.expectedName.toLowerCase();
    if (this.rows.has(key)) throw new Error('Profile already exists');
    this.rows.set(key, profile);
    try {
      this.save();
    } catch (error) {
      this.rows.delete(key);
      throw error;
    }
    return profile;
  }

  replace(name, changes) {
    const old = this.get(name);
    const key = old.expectedName.toLowerCase();
    const next = validateProfile({ ...old, ...changes });
    this.rows.set(key, next);
    try {
      this.save();
    } catch (error) {
      this.rows.set(key, old);
      throw error;
    }
    return next;
  }

  remove(name) {
    const profile = this.get(name);
    const key = profile.expectedName.toLowerCase();
    this.rows.delete(key);
    try {
      this.save();
    } catch (error) {
      this.rows.set(key, profile);
      throw error;
    }
  }
}
