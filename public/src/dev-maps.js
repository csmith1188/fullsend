// Developer-only maps (teacher dev console, physics lab). Deliberately separate from MAPS:
// cups, settlement, leaderboards, par times and online rooms all resolve maps through MAPS,
// so a dev map can never earn money, records or trophies.

import { PROVING_GROUND_MAP } from './dev/proving-ground.js';

export const DEV_MAPS = [PROVING_GROUND_MAP];

export function getDevMapById(id) {
  return DEV_MAPS.find((m) => m.id === id) || null;
}
