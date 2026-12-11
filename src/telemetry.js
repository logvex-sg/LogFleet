import { ollamaEndpoint } from './brain.js';
const number = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null;

export function snapshot(worker) {
  const bot = worker?.bot;
  if (worker?.state !== 'online' || !bot?.entity?.position) return null;
  const p = bot.entity.position;
  const items = (bot.inventory?.items?.() || []).slice(0, 100).map(item => ({
    name: String(item.name), count: item.count
  }));
  return {
    position: [p.x, p.y, p.z].map(number), health: number(bot.health), food: number(bot.food),
    ping: number(bot.player?.ping), dimension: String(bot.game?.dimension || 'unknown'),
    flying: Boolean(bot.entity.elytraFlying), flight: worker.flight?.running ? {state:worker.flight.state, distance:worker.flight.distance ?? null, etaSeconds:worker.flight.etaSeconds ?? null} : null, items, terrain: terrain(bot), job: worker.jobs ? {done:worker.jobs.index,total:worker.jobs.steps.length} : null
  };
}

export function terrain(bot) {
  const position = bot.entity?.position;
  if (typeof position?.offset !== 'function' || typeof bot.blockAt !== 'function') return [];
  const size = 13;
  const cells = [];
  for (let z = -6; z <= 6; z++) {
    for (let x = -6; x <= 6; x++) {
      let name = '';
      for (let y = 2; y >= -4; y--) {
        const block = bot.blockAt(position.offset(x, y, z));
        if (!block) break;
        if (!['air', 'cave_air', 'void_air'].includes(block.name)) {
          name = String(block.name);
          break;
        }
      }
      cells.push(name);
    }
  }
  return { size, cells };
}

export async function ollamaStatus(request = fetch) {
  try {
    const response = await request(ollamaEndpoint('/api/tags'), {
      signal: AbortSignal.timeout(2500), redirect: 'error'
    });
    if (!response.ok) throw new Error('HTTP error');
    const data = await response.json();
    return { online: true, models: (data.models || []).map(model => String(model.name)).slice(0, 50) };
  } catch {
    return { online: false, models: [] };
  }
}
