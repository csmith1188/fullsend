# Netcode and race authorization
_Exported on 12/7/2026 at 15:20:08 EST from Cursor (3.22.12)_

---

**User**

The anti-cheat, netcode, timetrials board submission, tournament advancement and contest payouts have all been editted by many different authors ineffectively.

-	Primary source of truth is live server sim, with client interpolation and prediction. must account for randomness (breaking parts, boulder spawns, and bot decisions). Must be incredibly tight and accurate since it is a fast game with player collisions. A secondary post-race simulation verification is used to verify for anti-cheat, but must be fast and forgiving (only catching serious cheaters).
-	There has been major problems in the past with legit players failing to verify because of lag, missing inputs, collisions not in the player’s game
-	Practice is always offline and client authoritative, as no changes are permanent in practice.
-	Must not have any player/bot position “jitter” or false collisions (players move through each other on clients).
-	Time trials must be online server authorized. Save top five recordings/replays to local disk for each track.
-	Contests must also be authorized
-	Tournaments must be authorized. Make sure the score is properly added across races.
-	Online games are server authed
-	Times in server authed races go to scoreboards (save replays like time trials
-	All post-race results menus should make sense
o	Timetrials: show rankings of current weather. Change Track; Change Car, Retry (if eligible car); and Menu;
o	Contest: show immediate ranking, and live scoreboard at race end. Next button to finish race through instant headless server simulation or after that last player has finished to move to next scoreboard. Next scoreboard shows current tournament rankings. One required part repair happens now on current car. Choose Vehicle (if current car is still missing required parts and other cars exist), Next Race, Quit.


Your job is to rewrite the netcode, race authorization, and post-race menus in a coherent and consistent way. Defer to your own judgement for code changes, as previous code is inconsistent and needs fixed. Stop and ask if anything conflicts or needs clarification.

The anti-cheat, netcode, timetrials board submission, tournament advancement and contest payouts have all been editted by many different authors ineffectively.

-	Primary source of truth is live server sim, with client interpolation and prediction. must account for randomness (breaking parts, boulder spawns, and bot decisions). Must be incredibly tight and accurate since it is a fast game with player collisions. A secondary post-race simulation verification is used to verify for anti-cheat, but must be fast and forgiving (only catching serious cheaters).
-	There has been major problems in the past with legit players failing to verify because of lag, missing inputs, collisions not in the player’s game
-	Practice is always offline and client authoritative, as no changes are permanent in practice.
-	Must not have any player/bot position “jitter” or false collisions (players move through each other on clients).
-	Time trials must be online server authorized. Save top five recordings/replays to local disk for each track.
-	Contests must also be authorized
-	Tournaments must be authorized. Make sure the score is properly added across races.
-	Online games are server authed
-	Times in server authed races go to scoreboards (save replays like time trials
-	All post-race results menus should make sense
o	Timetrials: show rankings of current weather. Change Track; Change Car, Retry (if eligible car); and Menu;
o	Contest: show immediate ranking, and live scoreboard at race end. Next button to finish race through instant headless server simulation or after that last player has finished to move to next scoreboard. Next scoreboard shows current tournament rankings. One required part repair happens now on current car. Choose Vehicle (if current car is still missing required parts and other cars exist), Next Race, Quit.


Your job is to rewrite the netcode, race authorization, and post-race menus in a coherent and consistent way. Defer to your own judgement for code changes, as previous code is inconsistent and needs fixed. Stop and ask if anything conflicts or needs clarification.

---

**Cursor**

This is a large rewrite of netcode, race authorization, and post-race flow. I’ll map how those systems work now and flag anything that conflicts before proposing a plan.

The race stack is split across three systems that do not agree: a live server room, a post-race replay that can reject a finish the player already saw, and finish menus that still advance from local results. Two product choices change the rewrite, so I need those before locking the plan.

**Race authority and results flow**

> **Today a Contest is one cash race, and a Tournament is six scored rounds. Pit Girl repairs a required part only when exactly one is broken after a clean finish. Your contest note also describes a second screen with tournament points, a one-part repair, Choose Vehicle, Next Race, and Quit. Which results flow should I build?**
> - Split them. Contest ends on one screen: place, payout, and the live field, then Menu. Tournament uses two screens: race order first, then points, the existing Pit Girl repair (only if exactly one required part is broken), Choose Vehicle if the car is still illegal, Next Race, and Quit.
> - Same split, but between tournament rounds always repair one broken required part even if several are broken. If the car is still illegal and another eligible car exists, show Choose Vehicle.
> - That two-screen description is tournaments only. Contest gets a simple place, payout, and Menu screen. Keep the existing Pit Girl rule. ✔
> - Both modes use two screens. Contest’s second screen is the payout (no Next Race). Tournament’s second screen is points, repair, Choose Vehicle, Next Race, and Quit.

> **On the race-end board, Next can finish the field with a headless server sim, or wait until the last driver is done. If other people are still driving, what should Next do?**
> - Fast-forward only AI and already-disconnected cars. Other humans keep racing; the points or payout screen waits until they finish or leave.
> - End the race for everyone still on track immediately. The headless sim is their official result.
> - Career races (you, local player 2, and AI) can fast-forward AI. Public online races never cut off other humans; you wait on the live board or quit.
>
> Answer: Humans have 1 minute after the first player finished to finish are get a no-part-break DNF. If all humans players are done/DNF, any player may hit next to get a fast-forwarded result, but the AI continue to play out their race in the clients (the fast forward is the official score).

The tournament screen stays two steps, and contests stay a single place-and-payout screen. Humans get one minute after the first finish, then a no-break DNF; AI can be fast-forwarded for the official score while clients still show them racing. I’ll check how points, replays, and collisions work now so the plan matches that.

---

**User**

Implement the plan as specified, it is attached for your reference. Do NOT edit the plan file itself.

To-do's from the plan have already been created. Do not create them again. Mark them as in_progress as you work, starting with the first one. Don't stop until you have completed all the to-dos.

---

**Cursor**

Implemented the live server-authoritative race rewrite across the room runtime, netcode, forgiving audit, top-5 disk replays, and post-race results screens.

### Key Changes

1. **Shared 60 Hz Server Room Core (`server/race-room-core.mjs`, `server/private-race-room.mjs`, `server/online-server.mjs`, `routes/api.js`)**
   - Live server authority is now enabled by default for Time Trial, Contest, Tournament, and Public Online (`routes/api.js`); Practice remains local and non-persistent.
   - Extracted shared 60 Hz snapshot serialization (`SNAPSHOT_EVERY_TICKS = 1`), per-tick server input recording (`ServerInputRecorder`), the 60-second human finish window (`stepHumanFinishWindow`), and headless AI fast-forward (`computeOfficialStandingsSnapshot`) into `server/race-room-core.mjs`.
   - Fixed private tournament rooms being keyed by `raceId` alone in `server/online-server.mjs` (now keyed by `${raceId}:${round}` and closing prior round rooms so Round 2+ no longer reuses a finished Round 1 room).
   - Broadcasts `part_broken` events mid-race from `PrivateRaceRoom` so client HUD alerts and garage state stay in sync during live career races.

2. **Netcode Without Jitter or Phasing (`public/src/online-client.js`)**
   - Switched input pump and snapshots to 60 Hz with adaptive interpolation delay (`34–110 ms` based on measured snapshot jitter).
   - Remote racers and bots are strictly interpolated from buffered snapshots; late snapshots hold the last authoritative pose with no forward extrapolation.
   - Removed client-side racer collision prediction (`_predictLocalCollisions`) and client-side boulder collision prediction from `stepLocalPrediction`. Local prediction runs throttle/brake/steering only, and `reconcileLocalPlayer` snaps immediately to the server pose whenever server contact/impulse is detected so cars never blend through each other.

3. **60s Human Finish Window & Official AI Fast-Forward (`server/race-room-core.mjs`, `server/private-race-room.mjs`, `server/online-server.mjs`)**
   - Replaced the 25-second grace timer with a 60-second window after the first clean human finish; humans still racing at 0 receive a **no-part-break DNF** (`graceTimeoutDnf: true`).
   - Once all humans are done or DNF in a tournament round, the room enters `ROUND_WAIT_NEXT`, sends `round_humans_done`, and lets any human click **Next** (`fast_forward_round`) to run an instant headless simulation for the official AI standings/points while the live room keeps ticking AI visually in `POST_FINISH_AI`. Contests lock official AI standings immediately when humans finish while still broadcasting AI visuals.

4. **Fast Forgiving Anti-Cheat Audit (`server/replay-verifier.mjs`, `server/race-settlement.mjs`)**
   - Added `auditLiveServerRace()` to replay the server's applied input log in a tight loop and compare only human outcomes against the live terminal result. Small drift (up to `max(2.5s, 3%)`) and internal audit errors pass; only grossly impossible human outcomes are withheld.
   - Live settlement (`settleLiveTimeTrialFinish`, `settleLiveContestFinish`, `settleLiveTournamentRoundFinish`) settles directly from the live room result + audit rather than gating on strict client replay verification.
   - Fixed the tournament cumulative-points bug where `standingsMap` used `player_suv`/`player2_suv` while live racers used `P1`/`P2` (preventing points from accumulating across rounds).

5. **Shared Weather Leaderboards & Top-5 Disk Replays (`server/leaderboard-service.mjs`, `db/migrate-013-leaderboard-replays.js`, `db/init.sql`, `.gitignore`)**
   - Clean finishes from all server-authorized modes (Time Trial, Contest, Tournament rounds, Public Online) post to `leaderboard_entries` for their track and weather (top 5 board).
   - The top 5 real (non-rival) runs per track and weather are persisted as replay JSON files under `data/replays/` (gitignored) with `replay_path` tracked in SQLite and displaced files pruned from disk.

6. **Post-Race Results Screens (`public/src/canvas-ui.js`, `public/src/main.js`, `MECHANICS.md`)**
   - Extended `_renderFinish` in `public/src/canvas-ui.js` to support dynamic multi-button arrays (`f.buttons`).
   - **Time Trial**: displays the current weather's top 5 with **Change Track**, **Change Car**, **Retry** (disabled if current car is missing/broken required parts), and **Menu**.
   - **Contest**: single screen showing immediate place, payout, and official field with **Menu**.
   - **Tournament**: two screens built strictly from the server receipt — Screen 1 shows race order, round points, and **Next** (fast-forwarding AI if still running); Screen 2 shows cumulative server cup points, Pit Girl repair status, **Choose Vehicle** (when current car is still illegal and a backup exists), **Next Race** (enabled once a legal car is active and the next round descriptor is ready), and **Quit**.

### Verification
- `npm run migrate` — passed (`migrate-013` added `leaderboard_entries.replay_path`).
- `node tools/test-settlement-integration.mjs` — all 5 suites passed, including live contest payout idempotency, 60s no-break grace DNF, cumulative tournament points across rounds, forgiving audit pass/reject cases, and top-5 disk replay pruning.
- `node tools/test-security-audit.mjs` — passed.
- `node tools/test-live-authority.mjs` — passed.
- `node --check` on all modified client and server modules + `import('./server/online-server.mjs')` — passed.

*(Note: interactive browser playthrough of the three results menus requires Formbar OAuth login and was not run headlessly here; start the server with `npm start` to visually verify the Time Trial, Contest, and multi-round Tournament screens in the browser.)*

---

**User**

Live scorebaord after human finishes does not update live
second place finished 19 seconds later but stayed "racing" until the race officially finished.

---

**Cursor**

Fixed in `public/src/main.js`:

- Added `refreshLiveWaitFinishRows()` and hooked it into the frame loop right after `onlineClient.applyRemoteInterpolation(gameState.racers)` whenever `gameState.mode === 'FINISHED' && finishData?._liveRaceWait`.
- As each AI (or other racer) crosses the line, wrecks, or advances laps in the live server snapshots, the scoreboard now updates immediately in place—showing live lap progress (`LAP X/Y • RACING`) while on track, switching to `MM:SS.cc | +X PTS` the moment they finish, or `DNF (...)` if they wreck, without waiting for the entire field to finish.

---

**User**

In production the slightly increased lag time causes collisions to be slightly inaccurate and the player's car to "jitter" or "rumble"

---

**Cursor**

Fixed four root causes in `public/src/online-client.js` that caused car jitter/rumble and collision offset under production RTT:

1. **False collision snaps on every packet**: `reconcileLocalPlayer` was comparing the local car's predicted velocity (at client time `T`) against the raw snapshot velocity (at server time `T - RTT`). Under real latency, normal acceleration, braking, or turning easily exceeded the velocity threshold, triggering a hard snap (`visualErr = 0`) at 60 Hz. It now compares velocities **after** replaying pending inputs (both at time `T`), so only genuine server-side collisions snap.
2. **1-tick oscillation from `setInterval` timestamp jitter**: Replaying pending inputs using `Math.round((nextTimeMs - sentAt) / FIXED_DT)` alternated between 1 and 2 ticks per input when `setInterval(16)` drifted by a few milliseconds. Each 60 Hz pending input now replays as exactly 1 fixed tick, with `maxReplayTicks` raised from `8` (133ms) to `15` (250ms) to cover production RTT without rubberbanding.
3. **Cosmetic suspension/rumble reset**: Older snapshots were overwriting `bouncePhase`, `bounceOffset`, and `rumble` every 16ms, causing chassis micro-rumble. `bouncePhase` now stays continuous locally, `bounceOffset` blends smoothly, and `rumble` only bumps upward on stronger server impacts.
4. **Tighter collision visual alignment**: Lowered the 60 Hz remote interpolation delay floor/ceiling from `34–110ms` to `24–75ms` (`28ms` initial) to reduce the visual lead gap between your predicted car and interpolated opponents/bots during contacts.

