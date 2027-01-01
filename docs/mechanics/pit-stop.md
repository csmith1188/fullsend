# Tournament pit stop

## Overview

Between the rounds of an offline tournament the player visits a temporary garage. It holds only what was brought to the track, and it closes after a fixed number of questions.

## Gameplay purpose

Packing spares and tools pays off, and the player decides what to fix. Pit Girl still repairs one part per car afterwards.

## Flow

```mermaid
flowchart TD
  A[Race results] -->|NEXT| B[Standings, cars not checked]
  B -->|QUIT TOURNAMENT| Q[Tournament ends]
  B -->|NEXT| C[Temporary garage, race inventory only]
  C -->|Answer a question| D{Questions left?}
  D -->|Yes| C
  D -->|No| E[Pit Girl fixes 1 part per car]
  C -->|BACK| E
  E --> F[Cars checked, standings again]
  F -->|CHOOSE VEHICLE| F
  F -->|NEXT RACE| G[Next round]
```

## Inputs

- The race pool: the driven car, its bed and trailer, and the Pit Girl Tow (`getRacePool`).
- The question limit: `PIT_STOP_QUESTIONS` in `public/src/cargo.js`.
- Part complexity and tools, as in the normal garage (`getRequiredQuestions`).

## Calculation

1. Settling a non-final round stores an open pit stop on the next round's race session.
2. Each answer, right or wrong, spends one question on the server. The career clock does not move.
3. Installs and removals that need more questions than are left are refused. Repairs can start and keep their progress.
4. Closing the garage repairs one part per car, required parts first, and rebuilds the next round's cars.
5. Until then the server refuses to pick a backup car or start the next round.

Removed parts go to race inventory cargo with room, otherwise onto the Pit Girl Tow.

## Interactions

- Split screen shares one visit and one question limit between both cars.
- Online tournaments keep their timed break and have no garage.
- Repairs during a race are a different feature: see Pit Strips in the [full rules](/reference/mechanics).

## Sources

- `public/src/cargo.js`: `PIT_STOP_QUESTIONS`, `pitStopParts`, `stowInRacePool`
- `server/race-settlement.mjs`: `openPitStop`, `spendPitStopQuestion`, `finishTournamentPitStop`
- `server/player-service.mjs`: `validateGarageActionOnState`, `executeGarageAction`
- `routes/api.js`: `POST /races/tournament/pit-stop/finish`
- `public/src/main.js`: `openTournamentPitStop`, `finishTournamentPitStop`
- Tests: `tools/test-pit-stop.mjs`, `tools/test-settlement-integration.mjs`
