# Server connection

## Overview

The server keeps the career, including where the player is. The game checks the connection on every move between places and freezes when the server stops answering.

## Gameplay purpose

What happens on the road counts. Refreshing the page does not undo damage, a tow or lost time, and the player never drives on for minutes that will not be saved.

## Flow

```mermaid
flowchart TD
  A[Move between places, a part breaks, or 10 s pass] --> B[Report to the server]
  B -->|answered| C[Play on]
  B -->|no answer| D[Game frozen, 30 s countdown]
  D -->|ping answered| E[Send the report again]
  E --> C
  D -->|time is up| F[Start screen]
  B -->|login ended| F
  F -->|START| G[Server finishes the outing, career loads]
```

## What the server stores

| Field | Meaning |
|---|---|
| `career.awayFromGarage` | Driven out and not back in career home yet |
| `career.location.place` | `garage`, `inn`, `road`, or the stop the player is parked at |
| `career.location.inTown` | Inside the town fence |
| `career.location.dead` | No car can be driven any more |
| `career.location.townBroken` | Parts broken in town this outing, which the free tow repairs |

Broken parts go straight onto the saved car. A report lists everything broken on the cars being driven, so sending it twice changes nothing.

## Arriving and leaving

Arriving at a stop holds the world still until the server has answered, then opens the menu. Leaving opens the road at once and reports it; if that gets no answer, the game freezes there.

A tow saves the damage, the clock and the new place in one step. Each tow carries its own id, so a tow sent again after a lost reply is not charged twice.

## Coming back after a refresh or a lost connection

| When the page left | What the server does |
|---|---|
| In the garage or the Inn's morning scene | Nothing. The same place opens |
| On the road, car drivable | Back to the garage with the damage. 2 hours if the page returns within 60 seconds |
| Undrivable, outside town | The red tow, however long it took |
| Undrivable, in town | The free town tow, then the 2 hours if they apply |
| Contest or tournament mid-race | The event runs out: 9:00 PM |

## Limits

- Guests have no saved career, so they are not checked.
- A race on the race server cannot be rejoined. When its connection drops, the game returns to the start screen.
- Time Trial, contest and tournament damage is saved by the race itself, not by these reports.

## Source

- `public/src/server-link.js`: `ServerLink`, `RECONNECT_GRACE_MS`, `RECONNECT_RETRY_MS`
- `public/src/reconnect-overlay.js`: `ReconnectOverlay`
- `public/src/main.js`: `checkInCareer`, `careerLocationReport`, `openWorldStop`, `executeWorldTowHome`, `dropToStartScreen`
- `public/src/career-calendar.js`: `sanitizeCareerLocation`, `RECONNECT_PENALTY_HOURS`, `RECONNECT_PENALTY_WINDOW_SEC`
- `server/player-service.mjs`: `reportCareerLocation`, `towHome`, `applyReconnectPenaltyOnState`, `resumeCareerSession`
- `routes/api.js`: `GET /api/ping`, `POST /api/career/location`, `POST /api/career/tow`, `POST /api/career/resume`
- Test: `tools/test-server-link.mjs`, `tools/test-reconnect-penalty.mjs`
