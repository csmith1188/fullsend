# Notoriety and the Gazette

## Overview

Notoriety is a hidden career score. The Cedar Valley Gazette is the town paper that reports the races behind it, without ever printing the number.

## Gameplay purpose

Finishing under bad conditions, and setting records, makes the player known. Higher Notoriety sells more test track tickets.

## Inputs

- The race result at the finish: place, damage, DEAD state, quit, and pit strip repairs (`pitRepairs`).
- Whether the finish time is a new #1 on the map's leaderboard (`isNewMapRecord`).

## Calculation

`notorietyDelta` adds up every line that applies to a contest or tournament round.

| Result | Change |
| --- | --- |
| Quit, undamaged | -5 |
| Quit, damaged but running | -2 |
| Quit, DEAD | 0 |
| Finish | +1 |
| Finish damaged or DEAD | +1 |
| 2nd to 4th | +1 |
| 1st | +2 |
| Finish DEAD | +2 |
| Win DEAD | +2 more |
| Finish after a DEAD car was repaired on a pit strip | +2 |
| New #1 time on the map | +2 |

- A new #1 beats every time on the board, including the seeded rivals. A tie does not count. Beating your own record does.
- One race gives one record bonus, even if both split-screen cars beat the board.
- Time Trials and public online races add only the record bonus.
- In split screen, the better finisher's result is the one scored.

## The paper

```mermaid
flowchart TD
  A[Contest settled] --> C[contestLog]
  B[Tournament round settled] --> D[tournamentLog]
  R[Record in a time trial or online race] --> E[recordLog]
  C --> S[Saturday paper]
  E --> S
  D --> U[Sunday paper]
  E --> U
```

- Each race story opens with the winner and always says what the player did. Other drivers' places come from the real result sheet.
- Contests the player skipped, and town notes, cover the other racers.
- Everyone on the grid is from Cedar Valley, so the player is identified by the garage, not by the town.

To add wording, edit the lists in `public/src/gazette-phrases.js`. The rules are at the top of that file, and `fillPhrase` handles capitals at the start of a sentence.

## Limitations

- Any pit strip repair of a DEAD car counts, even if the car is DEAD again at the finish.
- A paper holds two pages. Town notes and field results are left out first when it is full.

## Sources

- `public/src/notoriety.js`: `snapshotRacerOutcome`, `notorietyDelta`, `pushMapRecord`
- `public/src/gazette.js`: `buildContestGazette`, `buildTournamentGazette`, `fillPhrase`
- `public/src/gazette-phrases.js`: phrase lists and player billings
- `server/leaderboard-service.mjs`: `isNewMapRecord`
- `server/race-settlement.mjs`: `recordContestNotoriety`, `recordTournamentRoundNotoriety`, `recordTimeTrialRecord`
- Tests: `tools/test-notoriety.mjs`, `tools/test-settlement-integration.mjs`
