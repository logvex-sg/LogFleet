const usernamePattern = /^[A-Za-z0-9_]{3,16}$/;
const uuidPattern = /^[a-f0-9]{32}$/i;

export function normalizeUuid(value) {
  return String(value ?? '').replaceAll('-', '').toLowerCase();
}

export function validateUsername(value) {
  const name = String(value ?? '').trim();
  if (!usernamePattern.test(name)) throw new Error('Invalid Java username');
  return name;
}

export function verifiedIdentity(profile, result) {
  const name = validateUsername(result?.profile?.name);
  const id = normalizeUuid(result?.profile?.id);
  if (!uuidPattern.test(id) || typeof result?.token !== 'string' || !result.token) {
    throw new Error('Invalid Minecraft session');
  }
  if (name.toLowerCase() !== profile.expectedName.toLowerCase()) {
    throw new Error(`Wrong Minecraft account: expected ${profile.expectedName}, got ${name}`);
  }
  if (profile.verifiedUuid && normalizeUuid(profile.verifiedUuid) !== id) {
    throw new Error('UUID mismatch');
  }
  return { name, id };
}
