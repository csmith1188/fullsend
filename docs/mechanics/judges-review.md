# Judges review

## Overview

When a race on the race server ends, the server needs a moment to settle and save the result. A solid modal covers the race until the results screen opens, and an AI driver takes over the player's car.

## Gameplay purpose

The race is over at the flag. Nothing the player does afterwards counts, so they hand over the wheel while the field keeps moving behind the modal.

## Flow

```mermaid
flowchart TD
  A[Every player finished or wrecked] --> B[Official result captured]
  B --> C[Modal opens, player input refused]
  C --> D[AI drives the players' cars, unfinished AI keep racing]
  B --> E[Result settled and saved]
  E --> F[Results screen]
```

## Rules

- The result is captured before the AI takes over. Its driving cannot change the place, time or damage.
- A wrecked car stays where it is.
- A Manual car runs in automatic, because the AI does not shift.
- The modal shows the finishing place or the DNF reason. In split screen, one modal covers both views and lists both players.
- Holding `Tab` / `Select` shows the standings and the big map. The modal shrinks to a strip above them until it is released. Split screen has no hold.
- In split screen, a player who finishes first can still drive until the other player is done. The review starts after that.
- In a tournament round with AI still racing, the race results come first. The review starts when the player presses **NEXT**, or when the last AI finishes.

## Source

- `server/race-room-core.mjs`: `computeReviewDriverInput`
- `server/private-race-room.mjs`: `_freezeTerminal`, `_stepVisualRace`, `handleInput`
- `server/online-server.mjs`: `_finishMatch`, `_stepVisualFinish`
- `public/src/online-client.js`: `_pumpInput`, `reconcileLocalPlayer`, `stepLocalPrediction`
- `public/src/hud.js`: `drawJudgesReviewModal`, `drawJudgesReviewStrip`
- `public/src/main.js`: `liveCareerJudgesReviewPending`, `resumeLiveJudgesReview`, `isRaceInfoExpanded`
- Tests: `tools/test-judges-review.mjs`, `tools/test-live-authority.mjs`, `tools/test-split-screen.mjs`, `tools/test-43-mode.mjs`
