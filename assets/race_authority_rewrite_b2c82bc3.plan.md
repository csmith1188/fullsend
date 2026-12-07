---
name: Race authority rewrite
overview: Unify career and online racing on one live server simulation, with client prediction that cannot invent collisions, a forgiving server-side audit, shared top-5 replays, and separate time-trial, contest, and tournament results screens.
todos:
  - id: shared-room
    content: Unify live 60 Hz room loop for time trial, contest, tournament, and public online; practice stays local
    status: completed
  - id: netcode
    content: 60 Hz snapshots, interpolate remotes, predict local car only, snap on server contact, no client collision or extrapolation
    status: completed
  - id: grace-fastforward
    content: 60s human finish window, no-break grace DNF, headless official AI result while clients keep showing live AI
    status: completed
  - id: audit
    content: Fast forgiving replay of the server input log; settle the live result unless the human outcome is grossly impossible
    status: completed
  - id: replays
    content: Post clean server-race times to the weather board and keep the top five replay files per track and weather on server disk
    status: completed
  - id: results-ui
    content: Rebuild time trial, contest, and two-step tournament results from the server receipt, including cumulative points and Pit Girl
    status: completed
  - id: verify
    content: Update settlement tests and check the three results flows in the browser
    status: completed
isProject: false
---

# Race authority, netcode, and results rewrite

Practice stays on the player’s machine and saves nothing. Every other race (time trial, contest, tournament, public online) is one live 60 Hz server room. The server alone owns positions, collisions, part breaks, boulder spawns, bot controls, laps, times, ranks, points, payouts, and damage. The client sends controls, predicts only its own car, and draws everyone else from server snapshots.

The old post-race check failed real players because it re-simulated the client’s view: late or missing inputs, and collisions that player never had. That path stops being a gate. Settlement uses the race the server already ran.

## One room, two jobs

Extract the live loop shared by [server/online-server.mjs](server/online-server.mjs) and [server/private-race-room.mjs](server/private-race-room.mjs) so time trial, contest, tournament, and public online do not keep two physics clocks. [public/src/race-sim.js](public/src/race-sim.js) remains the only step function. Mode policy stays different: time trial has no AI; contest and tournament use the 8-car grid; public online still has no entry fee and no cash prize; local split-screen still does not persist part damage.

```mermaid
flowchart TD
  inputs[Client controls] --> room[Live 60 Hz room]
  room --> snaps[Snapshots and input acks]
  snaps --> view[Predict local car and interpolate everyone else]
  room --> result[Official terminal result]
  result --> settle[Points money damage leaderboard]
  result --> audit[Fast replay of the server input log]
  audit -->|small drift or audit error| keep[Keep the live result]
  audit -->|gross mismatch| hold[Withhold that result]
```

Random events stay on the server seed. Snapshots include boulder poses and which parts are broken, so the client displays those events and does not roll them again.

## Tight motion without jitter or phasing

Remote humans and all bots are drawn only by interpolating server snapshots in [public/src/online-client.js](public/src/online-client.js). If a snapshot is late, hold the last pose. Do not extrapolate them forward, and do not run client collision against them.

That is what currently lets cars jitter and pass through each other: `_predictLocalCollisions` shoves the local car using guessed remote positions, and public rooms still do this while private rooms skip it. Remove that, and stop predicting boulder hits on the client. The local car still predicts throttle, brake, and steering so it feels immediate. When a server snapshot shows a contact the prediction missed, snap to the server pose instead of blending through the other car. Small errors keep the existing smooth correction.

Send racer poses every tick (60 Hz). Keep the render delay short and adaptive, about two or three frames plus measured jitter, instead of a fixed long buffer.

## Human finish window and official AI result

Replace the 25-second grace in `online-server.mjs` (`FINISH_GRACE_SEC`) with this rule for every server race that has a field:

- The clock starts when the first human cleanly finishes.
- Other humans have 60 seconds to finish.
- A human still racing at 0 gets a DNF that does not break parts. A wreck that already happened still breaks parts under the current rules.
- When every human has finished or DNF’d, a player may continue.
- Continuing runs an instant headless sim from that moment for the official AI order, times, points, and payout. The live room keeps ticking AI and broadcasting snapshots, so clients still see them race. That visual race does not change the official table.
- If nobody continues and the live AI finish on their own, that live result is official. It is the same sim, just not skipped.

Contests do this as soon as the humans are done, then open the single results screen. Tournaments wait for Next on the race-order screen before showing points.

## Anti-cheat audit

Keep a per-tick log of the inputs the server actually applied, plus the race seed and descriptor. After the live result is frozen, replay that log with the shared step function in a tight loop (no network wait).

Compare only that replay to the live result. Do not compare it to the client’s positions, checkpoints, or collisions. Pass small drift. Withhold a result only when the human’s live outcome is grossly better than the replay (finished far too fast, or a clean finish against a replay wreck). If the audit itself errors, keep the live result and log it. Lag, dropped inputs, and contacts the player did not see cannot fail a finish, because those inputs were already neutral on the server and the replay contains the full field.

[server/race-settlement.mjs](server/race-settlement.mjs) stops calling `replaySinglePlayerRace()` as the thing that decides pay, points, or a time-trial save. [server/replay-verifier.mjs](server/replay-verifier.mjs) becomes this fast audit of the server log. Client finish claims stay ignored.

## Scoreboards and replays

Every clean finish from a server race can enter the board for that track and weather: time trial, contest, tournament round, and public online. The board shows the current weather on the time-trial results screen.

Store the top five real runs per track per weather on the game server disk (not in the browser), with the descriptor and server input log so they can be replayed. Add a replay path on `leaderboard_entries`, prune files that fall out of the five, and ignore that directory in git. Seeded rival times can still fill an empty board, but only real server runs get a file. This replaces the current top-six time-trial-only board.

## Results screens

Extend the finish overlay in [public/src/canvas-ui.js](public/src/canvas-ui.js). It currently allows one primary button, one optional secondary, and Menu. Time trial needs four actions. Build each screen in [public/src/main.js](public/src/main.js) from the server receipt only. Do not add local points, and do not treat a lost response as a local win.

- **Time trial:** that weather’s top five. Buttons: Change Track, Change Car, Retry if the current car still has every required part intact, Menu.
- **Contest:** place, payout, and the official field. Button: Menu. First place still takes the existing prize; other places pay nothing. Public online still pays nothing.
- **Tournament, screen 1:** official race order, including each driver’s points for this round. Button: Next, which applies the fast-forward rule above and opens screen 2.
- **Tournament, screen 2:** cumulative points for the cup, taken from the server table. Pit Girl still repairs exactly one required part, and only when that is the only broken required part after a clean finish. If the car is still illegal and another eligible car exists, show Choose Vehicle. Buttons: Next Race and Quit. Next Race stays off until a legal car is selected. The next round does not start until the receipt includes the new point totals and the next map descriptor.

The bug where round 1 shows points and the championship board then shows 0 is the client rebuilding standings from a local or empty table (the fallback in `main.js` around the provisional tournament block, and in-memory `tournamentStandings` in `online-server.mjs` that is not what the second screen reads). Screen 2 renders the saved server totals only. Points are added once per round inside the settlement transaction.

## What stays

Economy, class rules, lap counts, weather, Pit Girl, backup cars, local 2P no-permanent-damage, and public online no-cash stay as they are in [MECHANICS.md](MECHANICS.md). Update that doc for the 60-second human window, top-five replays, and which races post times.

## Checks

Update [tools/test-settlement-integration.mjs](tools/test-settlement-integration.mjs) so a live finish pays once without a strict client replay, grace DNF breaks no parts, and two tournament rounds add points instead of resetting them. Add a fast-audit case that passes a small drift and rejects a large impossible time. Run the existing security and settlement scripts. In the browser, finish a time trial, a contest, and at least two tournament rounds and confirm the buttons, the weather board, the payout, and the running point total.