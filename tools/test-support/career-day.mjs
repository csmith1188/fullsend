// Contests and tournaments only run on certain career days and before 6 PM. Tests that start
// one have to put the career clock there first.

import { addDays, isContestDay, isSaturday } from '../../public/src/career-calendar.js';
import { loadPlayerStateUnlocked, savePlayerStateUnlocked, withUserLock } from '../../server/player-service.mjs';

/** Move the career clock to 8 AM on the next day (today included) that allows `kind`. */
export async function setCareerDay(db, userId, kind) {
  await withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    const from = { ...state.career };
    for (let i = 0; i < 7; i++) {
      const date = addDays(from, i);
      if (kind === 'tournament' ? isSaturday(date) : isContestDay(date)) {
        Object.assign(state.career, date, { hour: 8, minute: 0 });
        break;
      }
    }
    await savePlayerStateUnlocked(db, userId, state);
  });
}
