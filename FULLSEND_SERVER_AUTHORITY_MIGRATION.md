# Full Send: Server-authoritative racing migration

**Engineering handoff / architecture decision and implementation specification**  
**Baseline:** `verification-fix`, commit `99052b5f054e97c07e75140d1830a6b1fff85a84` (`Patched once`)  
**Repository:** https://github.com/csmith1188/fullsend  
**Date:** December 6, 2026

## 1. Executive decision

Legitimate races continue to fail to award players correctly after the previous verification overhaul. Stop making a client-completed career race contingent on the successful reproduction of its entire trajectory by another simulator after the race. Move career-affecting racing to live server authority: the server executes the official race as it happens, the browser predicts and renders movement, and the server settles the result it already observed. Keep Practice local and non-persistent. Retain replay tooling for diagnosis and optional auditing, not as a second judge of a live-authoritative result.

This is not a proposal to trust the browser's finish time, placement, damage, cash, or checkpoint coordinates. Those remain untrusted. The server accepts controls, not outcomes. A client prediction error is a rendering/reconciliation problem, not a reason to deny an official race result.

**Desired end state:** One reusable authoritative race runtime, one explicit mode-policy layer, and one durable settlement path. Reuse the existing multiplayer transport and prediction code, shared physics modules, and `verification-fix` transaction/receipt infrastructure. Avoid two parallel authoritative race engines.

**Scope and evidence:** Static review of the pinned branch. No production logs, actual failed replay payload, runtime reproduction, load test, or code modifications were available/performed in this review. The original trigger of the remaining failures is not proven. Live authority removes the post-race agreement requirement by design, but it does not automatically solve connection loss, prediction bugs, or database failure. The implementation must test those separately.

## 2. What has already been implemented

The branch is not a blank slate. Do not undo working fixes merely because the replay architecture is changing.

| Component | Existing behavior / evidence | Migration decision |
|---|---|---|
| `public/src/race-sim.js` | Canonical descriptors, normalized inputs, 60 Hz stepping, checkpoint and state diagnostics; protocol v2 | Reuse initialization and simulation logic; generalize the human-input interface only as needed |
| `server/replay-verifier.mjs` | Replays submitted inputs, compares checkpoints and supports bounded reconciliation | Keep for legacy/diagnostics; no dependency from new live settlement |
| `server/race-settlement.mjs` | Durable race sessions, transactional settlement, receipts, per-user locking | Separate trusted result settlement from replay admission; reuse the economic rules |
| `db/init.sql`, `db/migrate-009-race-settlement.js` | Race session and settlement receipt persistence | Extend with idempotent migration if needed; never erase existing saves |
| `public/src/main.js` | Offline race setup, finish UI, retryable verification submissions, server player-state updates | Route authenticated career races through live private rooms; preserve UI and retry UX |
| `server/online-server.mjs` | Existing live 60 Hz simulation, snapshots at 30 Hz, matchmaking, AI, tournaments | Extract or extend common authoritative room/runtime, not another standalone network stack |
| `public/src/online-client.js` | WebSocket controls, pending-input sequences, prediction, reconciliation, authoritative finish gate | Reuse and extend for private rooms and local two-player control |
| `tools/test-browser-replay.mjs` | Chromium harness with actual shared simulation modules; synthetic controls | Keep useful diagnostic coverage, add production-client tests across engines and network conditions |
| `tools/test-settlement-integration.mjs` | Settlement integration coverage | Adapt/add trusted-result and recovery tests; preserve existing tests |

### Why the last change did not establish reliability

The revised server still calls `replaySinglePlayerRace()` inside each career finish settlement function before it permits rewards. See [Time Trial](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/race-settlement.mjs#L837-L910), [Tournament](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/race-settlement.mjs#L1141-L1199), and [Contest](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/race-settlement.mjs#L1429-L1477). A replay rejection therefore still prevents legitimate-looking gameplay from producing a settled result.

The tests added in `tools/test-browser-replay.mjs` exercise Chromium, which shares V8 with Node, through a dedicated harness rather than the full production UI. The tournament test finishes round 0 but forfeits rounds 1–5 (lines 649–690). The coverage is useful, not sufficient to establish reliability on actual user devices or across engines. Do not assert these tests passed in production or blame a particular browser without evidence.

The client has improved error and stale-response handling (`main.js` lines 3699–3817). Reuse those concepts: pending settlement, identity validation, visible failure/retry, and applying the canonical server state only when appropriate.

## 3. Architecture choice and tradeoffs

Competitive real-time games commonly distinguish the authoritative simulation from the predicted visual state. Input sequences plus acknowledged authoritative snapshots let a browser immediately respond to controls and then correct errors as updates arrive. Interpolation smooths remote entities. This pattern is described in Gabriel Gambetta's [Client-side Prediction and Server Reconciliation](https://www.gabrielgambetta.com/client-side-prediction-server-reconciliation.html), [Entity Interpolation](https://www.gabrielgambetta.com/entity-interpolation.html), and Microsoft's [Multiplayer Networked Physics for Web Game Development](https://learn.microsoft.com/en-us/archive/msdn-magazine/2017/october/game-development-multiplayer-networked-physics-for-web-game-development). The Microsoft article is an illustrative implementation inspired by Rocket League, not evidence of every detail of Rocket League's proprietary backend.

| Approach | Benefits | Drawbacks | Decision |
|---|---|---|---|
| Client reports results | Cheap, works offline | Easy to falsify economically relevant outcomes | Reject for career |
| Telemetry plausibility checks | Lower compute and bandwidth | Cannot independently establish complex collisions, damage or rankings | Diagnostic only |
| End-of-race deterministic replay | Offline-friendly, input-only submission, potentially strong verification | Full-race equivalence becomes a correctness dependency; expensive burst on finish | Retain only for legacy/diagnostics |
| Live authoritative server + prediction | Outcome known at finish; drift corrected continuously; one source of truth | Requires connection and active room resources; corrections may be visible | Adopt for career |

Live authority does not prevent automation/bots or all input-related abuse. It does prevent a browser from directly choosing the official physics state, result, prize, or inventory changes. Do not add arbitrary client telemetry reconciliation that changes the official world.

## 4. Target topology

```text
Browser (canvas UI + input + renderer)
    | authenticated controls, room join/resume, pause/forfeit commands
    v
Existing WebSocket transport + session authentication
    |
Authoritative room manager ---- durable race descriptor / owner / policy
    |
Shared 60 Hz simulation ------ track cache / seeded AI / parts catalog
    |                         
    +--> snapshots + input acknowledgements --> browser prediction/interpolation
    |
    +--> immutable authoritative terminal result
             |
             v
       Durable settlement job / receipt (SQLite transaction)
             |
             +--> payouts / cup clears / leaderboard / damage / marketplace
             +--> committed result notification + authenticated receipt lookup
```

Practice uses the same shared physics locally, without a room or privileged settlement API. The public multiplayer matchmaking behavior remains intact. A career private room is not a public matchmaking lobby and must never wait for AI backfill or other accounts before starting.

### Authority matrix

| Field / event | Authoritative owner |
|---|---|
| Physical controls | Client proposes; server validates and applies |
| Race ID, user, selected build, parts, AI, seed, map, weather, laps, class | Server, frozen per round |
| Time, tick, vehicle position/velocity, collision, damage, breakage, sector/lap, finish, DNF, rank | Server simulation |
| Camera, particles, audio, local visual prediction, UI | Browser only |
| Points, money, leaderboard rows, cup clears, marketplace sale outcomes | Server settlement transaction |
| Pause, resume, forfeit, next-round, reconnect | Client requests; server validates and acknowledges |

## 5. Preserve game rules (do not change economy or gameplay)

Consult `MECHANICS.md`, `track-data.js`, `config.js`, and the current settlement functions. Some documentation is internally inconsistent (e.g. older six-racer wording, Time Trial weather descriptions). Resolve against current code and write tests for actual existing behavior rather than inventing changes. Ask for a product decision only where code and docs genuinely conflict in a way that affects the game.

| Mode | Race participants | Economy and persistence |
|---|---|---|
| Practice | Local 1P/2P | No cash, records, cup clears, or permanent damage; guest/local play remains possible |
| Career Time Trial | 1P or local 2P; no AI racers | No direct cash prize; existing weather-specific leaderboard rules; existing marketplace consequences; solo damage persists |
| Career Contest | 8 total, 1–2 local humans and AI | Upfront entry fee, first place wins configured prize; non-winning placement pays zero; existing marketplace/damage rules |
| Career Tournament | 8 total, 1–2 local humans and AI; server-selected rounds | One entry fee, points per round, final-only payout/refund according to helpers, cup clear on first overall, existing backup-build/Pit Girl rules |
| Public Online Contest | Multiple users + AI, existing matchmaking | No entry fee or cash prize; preserve existing damage/marketplace behavior |
| Public Online Tournament | Multiple users + AI, existing cup/class matchmaking | No entry fee or cash prize; preserve existing class eligibility, trophies, and consequences |

Do not accidentally reuse public online eligibility caps for private career tournaments; the current documented offline and online class rules differ. Preserve solo part-break persistence including forfeits, and the existing local split-screen exception (no permanent damage for either local player). If both local players use the same account/build, do not double-charge or award the same contest/tournament prize twice. Time Trial may produce two separate leaderboard entries if both qualify. Use current code as the oracle for exact 2P result rules.

Keep the existing lap counts, weather distribution, AI balance, boost behavior, handling, mechanical breakage and ranking/tie-break rules. In private 2P, wait until both humans complete or legitimately forfeit per current rules; do not blindly inherit the public 25-second finish grace. Time limits, disconnection, and abandonment should be explicit policies, not hidden alterations to race rules.

## 6. Reuse the existing online infrastructure carefully

Key pinned code references:

- [OnlineRaceRoom construction](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/online-server.mjs#L175-L218): live room and interval scheduler.
- [Input handler](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/online-server.mjs#L513-L530): accepts sequence-numbered controls and latches edge actions.
- [Disconnect policy](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/online-server.mjs#L577-L625): immediately marks leaving racers DNF and closes an empty room. Must not be copied unchanged for resumable private races.
- [Fixed-step loop](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/online-server.mjs#L627-L748): server advances time, physics, AI, collisions, damage and detects completion.
- [Snapshots](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/online-server.mjs#L750-L802): race clock, per-racer acknowledgements, car and boulder state.
- [Post-race consequences / match finalization](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/server/online-server.mjs#L836-L915): existing online consequences are not equivalent to private career settlement. The public path intentionally pays zero (see lines 1042–1126).
- [Client input pump](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/public/src/online-client.js#L197-L235), [reconciliation](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/public/src/online-client.js#L505-L575), [local prediction](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/public/src/online-client.js#L676-L720): reusable client mechanics.
- [Shared simulation step](https://github.com/csmith1188/fullsend/blob/99052b5f054e97c07e75140d1830a6b1fff85a84/public/src/race-sim.js#L595-L661): currently expects P1/P2; generalize to explicit racer-ID inputs if useful rather than assuming every public user is P1 or P2.

### Proposed boundaries (names illustrative, not mandatory)

- Shared simulation kernel: pure/isomorphic initialization, one fixed simulation step, terminal detection helpers, deterministic gameplay RNG, and canonical final standings. No DOM, sockets, DB, or presentation code.
- Authoritative room runtime: holds mutable race state; accepts validated controls; controls phase/tick; produces snapshots and a frozen terminal result. A mode policy selects private/public, humans, pause, grace, timing, finalization and rules. Keep network handlers outside the pure simulation.
- Room registry/manager: create/join/resume with authorization, participant mapping, quotas, scheduling, cleanup, and exactly one owner process. Map socket to one or more authorized local racer IDs; a public socket cannot control another user.
- Shared settlement service: verifies trusted server-internal result provenance and session identity, performs transactional game rules, writes receipt, returns canonical response. No need to call `replaySinglePlayerRace` from a live path.
- Client transport/controller: input pump, local prediction, remote interpolation, authoritative event handling, reconnect. `main.js` retains mode/menu orchestration; `canvas-ui.js` retains all visual UI.

A staged adapter may initially use existing OnlineRaceRoom internals for private Time Trial. Do not maintain a permanent fork of its physics loop. Generalize the shared kernel only after regression tests demonstrate public and private rule parity. Preserve the existing numeric timestep and physics formulas; quantization changes in `race-sim.js` must be evaluated for behavior changes before adopting them in public play.

## 7. Room lifecycle and protocol

```text
CREATED / WAITING_READY -> COUNTDOWN -> RACING <-> PAUSED (private only)
                                          |        |
                                          +--------+ -> FINISHING
                                                         |
                                              durable TERMINAL_RESULT
                                                         |
                                                   SETTLING -> SETTLED
                                                         |
                                            next round / close / receipt

Private disconnect: freeze during bounded reconnect grace; resume from official state
Expired/abandoned active room: server-authorized forfeit/cancellation policy
Public disconnect: preserve public behavior; terminal result must still settle
```

### Start and admission

Use existing authenticated HTTP start routes where possible. Server validates saved build(s), account eligibility, fee, mode, map/class, capacity; persists a frozen descriptor and idempotent client request ID. Do not charge for an unavailable room. Atomic admission or explicit compensation must cover failure between payment and room creation. Return race ID, round, protocol/build version, and authorized join context. The WebSocket upgrade must use the existing session auth; opaque identifiers/tokens are not standalone authorization. Validate owner and round on each join/rejoin. A start retry returns the same session/receipt, never a second fee.

Client preloads required assets and sends `ready`; countdown starts only when the server accepts ready. Add a bounded ready timeout. Detect asset/protocol mismatches before countdown, present reload/repair UI, and resolve any entry fee according to a documented cancellation rule. Use a versioned server descriptor and cache immutable track data, not live mutable racers or boulders.

### Illustrative wire contract

Adapt to the current protocol naming instead of needlessly renaming stable public messages. Every race message must be scoped to race/room ID, round, and a generation/connection epoch or equivalent. Authenticate from server session, not a user ID provided in JSON.

```json
{"type":"join_private_race","raceId":"opaque-id","round":0,"protocolVersion":3}
{"type":"ready","raceId":"opaque-id","round":0}
{"type":"input","raceId":"opaque-id","round":0,"racerId":"P1","seq":42,"input":{"throttle":1,"brake":0,"steer":-0.2,"reverse":false,"drift":false,"boost":false,"shiftUp":false,"shiftDown":false,"toggle4wd":false}}
{"type":"pause_request","raceId":"opaque-id","round":0,"commandId":"uuid"}
{"type":"state_snapshot","raceId":"opaque-id","round":0,"tick":180,"phase":"RACING","acks":{"P1":42},"raceTime":3,"racers":[],"boulders":[]}
{"type":"race_finished","raceId":"opaque-id","round":0,"terminalTick":12345,"settlementStatus":"PENDING"}
{"type":"race_settled","raceId":"opaque-id","round":0,"receiptId":"opaque-receipt-id"}
```

These are schemas-in-spirit, not a mandate to expose an arbitrary finish command. No inbound client message may create a finish result, payout, trophy, rank, damage or authoritative position. A receipt endpoint (e.g. `GET /api/races/:raceId/rounds/:round/result`) returns authenticated server status and committed result, never invokes a second race or accepts player claims. Prefer the existing response shapes for finish UI compatibility. Return explicit structured error codes, not generic success/failure strings.

### Inputs, clock and acknowledgements

- Simulate at fixed 60 Hz using a monotonic server clock. Official elapsed time derives from server racing ticks, not browser FPS, timestamps or render duration. Paused and countdown ticks do not count toward racing time.
- Initial transport target: controls at 30–60 Hz, state snapshots at 15–30 Hz. Measure input-to-authority latency and correction frequency before reducing snapshot rate; do not lower physics frequency to save CPU without separate balance review.
- Strictly validate finite numeric ranges, known flags, message size and rate, sequence monotonicity and racer ownership. Rate-limit by socket/account and bound queues. Use latest continuous controls and separately consume discrete edge actions once. Do not drop valid rapid consecutive gear/toggle events by merging them into one boolean without defining acceptable behavior.
- Acknowledge the sequence actually applied by the simulation, not simply received. If sampling latest state rather than applying every input sequentially, clearly define acknowledgements of superseded controls. Guard against duplicate/out-of-order packets and stale round/connection data.
- If inputs stop, after a bounded timeout neutralize throttle/steer and handle connection loss; do not hold acceleration indefinitely. Do not allow a client-supplied tick or input sequence to fast-forward the official simulation.
- P1 and P2 on one socket require independent sequences, controls, acknowledgements, prediction buffers and finish/DNF status. Bind both racer IDs on the server to the same authorized local session; another socket cannot impersonate either.

### Client prediction and presentation

Use existing local prediction and interpolation. Local vehicle responds immediately; remote humans and bots are interpolated from snapshots. Snapshots include all simulation-relevant state needed for prediction: gear, drivetrain state, airborne and collision timers, integrity and current broken part effects, authoritative progress, and dynamic obstacles. Audit the existing snapshot serializer/apply pair against current physics; do not assume the entire race state is represented.

On snapshot, discard superseded/acknowledged inputs, correct to server state, reapply bounded pending inputs, smooth small presentation errors, snap on large corrections or terminal events. Never blend official lap, damage or finish flags. Cosmetic prediction may be inaccurate; it may not award rewards or mark a race officially complete. Do not send predicted world state to correct the official simulation. Keep input sampling independent of render FPS; test tab suspension and focus loss. Deduplicate audio, radio, breakage effects and events across reconciliations/reconnects.

### Pause, forfeit, reconnect

Private single-player and local 2P must retain their pause experience. Pause is a server command, acknowledged by snapshot/event; freeze the room clock, AI, physics, boulders, countdown when appropriate, and clear latched inputs. Resume from official state and require fresh inputs. Public multiplayer remains unpausable. Existing code immediately marks disconnected users DNF and closes empty rooms; private rooms need a different policy.

Proposed default: authenticated private disconnect freezes the room for a configurable short grace (e.g. 60 seconds, tune with the owner). Reconnect to the same room and full snapshot, no new fee or new race. Clear input and stale queued commands; use a new epoch. On timeout, apply a documented abandonment policy, persist damage already incurred, and close; do not turn disconnect into a free reset or farmable refund. Private pause also needs bounded idle lifetime and room quotas. If a server crashes before official finish and no durable simulation checkpoint is available, do not claim seamless recovery: use explicit interrupted-race cancellation/refund policy (owner to confirm) and never fabricate a result. A crash after terminal persistence must not lose the payout. Handle public disconnect after a finish without discarding an earned result.

## 8. Settlement: the key reliability invariant

**Official finish and durable economic settlement are distinct milestones.** A server-observed finish must not be rejected later due to browser/server disagreement. It may still be a legitimate zero-payout result (Time Trial, public online, Contest loss, non-paying DNF etc.). The UI must distinguish this from a failed save.

Refactor the existing `settleTimeTrialFinish`, `settleTournamentRoundFinish`, `settleContestFinish` into two layers: (1) legacy replay adapter if retained; (2) trusted server-internal terminal-result settlement. The live path calls only layer 2. Do not expose an HTTP method accepting `verified: true`, arbitrary standings, or an externally supplied `AuthoritativeRaceResult` as proof. Trust the execution context and persisted server-generated result; a type/interface alone is not a security boundary.

### Suggested terminal-result record

```
identity: user/participant IDs, raceId, round, mode, server owner/epoch
context: descriptor/version/hash, track/weather/class, server start/terminal tick
result: official finish/DNF status and times, rank, final standings, per-human part UIDs
policy: fee/prize rules from server session, next-round metadata, result digest
status: pending / settled / interrupted; timestamps and correlation ID
```

Derive the record only from server simulation. Freeze it immediately and guard the phase synchronously before awaiting I/O. Existing `_finishMatch()` is async; merely checking `FINISHED` or `INTERMISSION` is not a sufficient reentrancy strategy if work can yield before the phase changes. Verify exact ordering and introduce a `FINISHING` latch or equivalent. Stop physics/AI/input mutation once terminal. Use the existing extrapolator for unfinished AI according to current mode rules; do not extrapolate unfinished private humans into legitimate prize-winning finishers. Review shallow clone behavior if extrapolation mutates nested simulation data.

### Durable commit and recovery

1. Persist a server-produced immutable terminal result or settlement job before notifying that the finish is durable. Retry transient persistence failures without rerunning physics; until stored, a crash remains a possible lost finish. State this boundary explicitly.
2. Settlement locks the session/account and uses a transaction on a connection with correct transaction isolation; existing `withDbTransaction` and per-user locks must be reviewed for concurrent unrelated writes and multi-process safety. Ensure no nested lock deadlock. Reuse existing helper rules and unlocked helpers within the appropriate transaction.
3. Check stable idempotency identity `(user_id, mode, race_id, round)` (for public multi-account rooms, separate receipt per participant as needed). On duplicate, return the original immutable committed receipt. A live result digest, not an uploaded input digest, binds the record. An inconsistent second result for the same identity raises an internal integrity alert rather than granting again.
4. In the transaction apply verified damage, eligible repair, marketplace changes, leaderboard insertion, points, trophy, configured money changes, next-round state, and receipt as applicable. A database failure rolls back the corresponding atomic unit; retry the same frozen result. Random sale outcomes are committed exactly once. Keep public zero-payout policy separate from private prizes.
5. After commit, notify the client. Lost notification, duplicate requests, refresh, disconnect, or repeated receipt lookup must not reapply any economic effect. Historical receipt balances may be stale; use a fresh player read or monotonic state revision so a late receipt cannot roll back subsequent player state.
6. On startup, scan pending terminal jobs and complete them safely; mark abandoned active sessions according to chosen recovery policy. For multi-process deployments, use DB-enforced ownership/lease/fencing and uniqueness or a single explicit room owner. In-memory mutexes alone are not cross-process locks.

Server-generated part-break events should be durable during play if existing rules require damage to persist even when leaving early. Use idempotent server-side break records and coordinate with final settlement; do not trust old `/wreck` endpoints with client-supplied damage as live authority. Preserve the local 2P exception. Existing legacy `/finish` routes must not accept live sessions; disable or explicitly version/gate them after cutover so old browser code cannot bypass live settlement. Prevent starting multiple fee-paying sessions or changing a locked build while racing where the current rules require a frozen build.

### Player-facing UI states

`CONNECTING`, `COUNTDOWN`, `RACING`, `PAUSED`, `RECONNECTING`, `RESULT_PENDING`, `RESULT_SAVED`, `SAVE_RETRYABLE_ERROR`, `INTERRUPTED` (names illustrative). Use canvas-only UI per `AGENTS.md`. Display the authoritative result and pending status, no cash/trophy success sound until committed. If zero payout is legitimate, show the actual reason. Never advance a private tournament until the committed round receipt supplies the next-round identity/descriptor. While pending, offer result recovery/retry; do not ask the player to drive the race again. A stale result must not update another race screen or overwrite a newer account revision. Guests may keep a noncompetitive local trial if desired; never silently downgrade a paid/competitive race to local.

## 9. Performance and deployment

Live authority changes workload timing: the existing replay system performs simulation in bursts at finish; live rooms distribute the work during racing, introduce ongoing network and room memory costs, and process races that never finish. Do not assume the present VPS can handle any particular room count. Count rooms and simulated vehicles, not just sockets. Cache immutable track data by map, weather and content version; ensure per-room boulders and mutable state are independent. Avoid per-tick SQLite writes and synchronous disk reads. Persist critical events/terminal results outside the tight tick loop; monitor queue lag and ensure durability semantics are explicit.

### Illustrative workload at 60 Hz, eight vehicles per room, 20 snapshots/sec, 2 KiB snapshot and one receiving socket/room

| Concurrent rooms | Vehicles | Vehicle steps/sec | Snapshots/sec | Approx. payload-only outbound Mbps |
|---:|---:|---:|---:|---:|
| 1 | 8 | 480 | 20 | 0.33 |
| 10 | 80 | 4,800 | 200 | 3.28 |
| 25 | 200 | 12,000 | 500 | 8.19 |
| 50 | 400 | 24,000 | 1,000 | 16.38 |
| 100 | 800 | 48,000 | 2,000 | 32.77 |

These are illustrative arithmetic estimates, not measured capacity. Actual JSON snapshots may exceed 2 KiB; public rooms may have several receiving sockets; track complexity, AI, collision pair tests, allocation/GC, transport and DB I/O add cost. A one-car Time Trial costs much less than an eight-racer Contest. Benchmark actual snapshot size and workloads before choosing admission limits.

Start with the current Node/Express/ws/SQLite stack. Use the existing 60 Hz step and snapshot format. Optimize only measured bottlenecks: avoid sending old snapshots when WebSocket `bufferedAmount` is high, coalesce snapshots while preserving reliable terminal/control events, bound input queues, avoid expensive repeated track decoding and serialization, move CPU-heavy work off the event loop if measured. Prefer a shared room scheduler or explicit worker ownership if the existing one-interval-per-room approach becomes expensive; use a bounded catch-up budget and report simulation lag rather than silently dropping large elapsed intervals in competitive timed modes. Reject new admission before degrading existing rooms. Do not allow server overload to become a way to slow official time and gain advantage.

If deployed behind a proxy, verify WebSocket upgrade forwarding, timeout/heartbeat and payload limits, session cookies and sticky routing or owner-aware routing if more than one process is used. Do not put OAuth or session secrets into URLs or logs. Deploy backend + client protocol together. Support a controlled drain of old rooms on restart; pin asset and simulation versions per room. Do not run schema migrations automatically against production without backups and an explicit deployment plan.

### Benchmarks and telemetry

Run 1, 10, 25, 50 and 100 simultaneous private rooms, using a repeatable mix of one-car trials and eight-car AI grids (also worst-case all eight-car rooms). Test concurrently with public matches and settlement bursts. Record CPU/core utilization, memory RSS/heap, GC/event-loop delay, p50/p95/p99 room-step time, tick backlog and missed deadlines, actual tick rate, snapshot bytes, bufferedAmount, disconnect/reconnect counts, prediction correction size, DB commit latency, and room cleanup. Target sustained real-time simulation at 60 Hz with headroom; publish measured safe capacity and enforce a conservative cap. Do not present the illustrative table as measured results.

## 10. Implementation sequence and release gates

### Phase 0 — Preserve the baseline

- Work from `verification-fix` on a new branch (suggested `live-race-authority`). Inspect the actual HEAD and working tree; do not overwrite uncommitted user changes. Read `AGENTS.md`, `MECHANICS.md`, and the old audit. Inventory existing routes, race modes, UI callbacks, server events and data mutations. Record baseline tests, actual failure logs if accessible, and gaps. Do not spend the entire task chasing replay parity.
- Add tests around mode rules and existing public multiplayer finish behavior before extracting the runtime. Establish production-client smoke test capability with isolated auth fixture and temporary DB, not production data or secrets.

### Phase 1 — Private Time Trial vertical slice

- Create an authorized private room from the existing start route/descriptor; implement ready handshake, one human, authoritative race clock, input transport, snapshots, reconciliation and final result. Reuse existing online networking and shared simulation modules. Keep guest/local Practice untouched.
- Extract trusted-result settlement for Time Trial, preserving weather leaderboard and marketplace/damage rules. Add persistent terminal result, receipt lookup, idempotent start and settlement, finish UI, pause and reconnect. Disable client replay as a reward gate for live sessions. Test through real production client from menu to durable leaderboard insertion, not just direct calls to simulation.
- Gate with a development feature flag and do not charge or expose insecure fallback on failure. Demonstrate one full Time Trial, one DNF, one pause/resume and one reconnect, plus lost result event and duplicate receipt reads. Confirm public matchmaking and practice regressions are absent.

### Phase 2 — Private Contest and local two-player

- Expand private room policy to eight racers, server-selected AI, weather and class. Use server terminal standings and configured prize/fee. Implement one-account two-player ownership, independent input/acks, both-human completion, and damage exception. Use existing extrapolation rules for remaining AI.
- Test first-place win exactly once, loss zero, DNF, forfeit, same-car P1/P2, different-car P1/P2, and account reconnect. Test fees and sale/damage side effects against existing game rules. Do not enable paid mode until this works end-to-end.

### Phase 3 — Private Championship Tournament

- Retain one durable tournament ID, a new authoritative round instance and descriptor per round, points accumulated only by committed round results, server-controlled next seed/weather and build selection. Implement Pit Girl eligibility and backup switching without mutating an in-flight build. Final prize/trophy only at end, and only once. Reconnect during round and between rounds without recharging.
- Play a complete six-round tournament through the real client; do not substitute five forfeits for full races. Add separate forfeit, backup and repair cases. Test refresh between rounds and dropped final settlement response.

### Phase 4 — Convergence and deployment

- Consolidate remaining public/private simulation duplication where tests demonstrate parity; public modes keep their class limits and zero entry fees/cash prizes. Reuse durable result/settlement where appropriate; do not change public matchmaking, pause, disconnect or finish-grace policy without explicit reason.
- Remove/disable privileged legacy replay submission for live-only career modes. Keep diagnostics and intentional legacy tests. Define migration of already-paid, unfinished replay sessions (finish under a supported legacy version or cancel/compensate under documented policy; never strand them silently).
- Run performance/network/fault matrix, publish measured capacity and limitations, document migration, flag rollout and rollback. Rollback must not make an already-settled session payable a second time; preserve receipts and migrations. Do not commit, deploy or merge without the user's requested authorization/workflow.

## 11. Required verification matrix

Use `node:test` or the existing test style; add a repeatable command for each suite. Run existing `tools/test-security-audit.mjs`, `tools/test-settlement-integration.mjs`, `tools/test-browser-replay.mjs` and relevant balance tests where available, updating their expectations only when the architecture intentionally changes. Test actual app + browser `main.js` lifecycle with a test auth path limited to test environments. Use Chromium and Firefox; WebKit/Safari if available. Explicitly report missing browsers/environment blockers and commands that fail; never report an unrun test as passed. Automated driving may supply real input events/test controllers but must go through the production transport and official server physics, not inject final state through an exposed API.

| Area | Required cases and assertions |
|---|---|
| Time Trial | Legal completion writes correct board entry; wrong weather board not touched; no direct race prize; valid non-top-six finish is saved but may not display on board; DNF does not create a finish record; 2P qualifying results follow existing policy |
| Contest | Win grants configured prize exactly once; loss/DNF pays zero; entry fee exactly once; restart/start retry never double-charges |
| Tournament | All rounds actually raced; correct points and ordered progression; no early cash; final payout/refund and cup clear match current helpers; repeat finalization returns same receipt; repair and backup selection correctly applied |
| Controls & physics | Keyboard, analog gamepad, reverse, drift, boost, manual shifts, 4WD toggles, collisions, boulders, scenery, water, progressive breakage, seeded AI; one input cannot control another racer; server terminal state matches displayed official outcome |
| Local 2P | Two independent controls/ack streams, different finishes, same/different builds, one wreck/one finish, correct no-permanent-damage exception, one account not two payouts |
| Pause and timing | Countdown/race pause and resume, focus loss, 15/30/60/144 FPS, slow client, tab suspension, no client time influence; public match cannot pause |
| Network | Baseline LAN, 50/100/200 ms RTT, jitter, congestion/loss via network shaping (WebSocket is reliable ordered; loss produces retransmission/delay), duplicate app events, stale snapshots, bounded queue, neutral controls on silence, reconnect/timeout, missing final notification, page reload |
| Persistence | Fault before transaction, fault after each major mutation, fault before receipt, commit then lost response, concurrent duplicate settlement, process restart after durable terminal job, duplicate join/start, stale account receipt; verify DB rows and balance deltas directly |
| Security | Invalid/unauthenticated room join, another user's ID, wrong round/epoch, forged finish/damage/position/prize, malformed/oversized messages, stale/duplicate seq, edge-event spam, concurrent session manipulation, obsolete replay endpoint attempting live settlement |
| Public regression | Existing queue and match admission, AI backfill, public contest/tournament, public zero cash, class caps, finish grace, leave/forfeit, no private room leakage |
| Resource lifecycle | No orphan intervals, sockets, timers or rooms after DNF/finish/timeout; bounded paused/disconnected rooms; pending settlement recovers independently of room disposal; measured capacity under load |

### Acceptance criteria

1. For each migrated career mode, official terminal results are produced solely from live server state and no required call to `replaySinglePlayerRace()` exists in the live settlement path. Client-side drift cannot reject a server-observed finish.
2. Every durable eligible terminal result eventually has exactly one committed receipt and exactly one intended set of game consequences after transient errors; duplicates/refresh/reconnect do not grant again. Record zero-payout outcomes explicitly. No financial state is applied before the durable transaction confirms it.
3. No tournament advances based on client prediction or an unsuccessful settlement. A client that missed a receipt can recover current authoritative round and outcome without driving again or paying again.
4. Full production-client tests cover at least one complete six-round championship, paid contest win/loss, Time Trial, 2P and Practice. Demonstrate cross-browser and latency testing where available, plus public regression and fault-injection tests. Capture concrete evidence (receipt ID, terminal tick, DB deltas, test outputs).
5. Race controls feel responsive under tested conditions; report RTT, prediction errors, and correction frequency rather than promising zero corrections. Authority remains correct at low FPS or packet delays. No physics-rate or game-balance changes are hidden in the migration.
6. Establish measured server capacity and enforce resource limits. Include reproducible commands, baseline commit, changed files, remaining blockers, and rollback/migration steps in final agent handoff.

## 12. Diagnostic and operational checklist

Log structured, correlated events: `race.admitted`, `room.created`, `room.ready`, `race.started`, `race.paused`, `room.reconnected`, `race.terminal`, `terminal.persisted`, `settlement.attempt`, `settlement.committed`, `settlement.failed`, `receipt.served`, `room.closed`. Include race/round/mode, non-sensitive account ID, epoch, map, physics version, terminal tick/time, finish/DNF/rank, expected payout, before/after balance or delta, receipt ID, processing time and error code. Do not log session cookies, auth tokens or full personal data. Sample routine snapshots/input diagnostics rather than flooding logs. Useful alerts: pending terminal jobs older than threshold, duplicate result mismatch, tick lag, DB transaction errors, unexpectedly high correction or disconnect rate, live session without room owner.

For a reported missed reward, inspect by race ID in this order: admitted? official terminal event? durable terminal result? pending job? receipt? expected policy payout? actual save delta? notification/client revision? This separates incomplete racing from failed settlement, correct zero payout, and display errors. Replay remains available to investigate simulation incidents but cannot reverse an already committed live result unless a separately authorized administrative policy is implemented.

## 13. Decisions requiring explicit confirmation or measurement

The main design direction is recommended based on the existing infrastructure and the reported reliability problem. The following are proposed defaults, not established owner requirements: career requires a live connection; 60-second private reconnect grace; bounded idle-pause time; snapshot frequency initially 15–30 Hz; server-interruption fee compensation/recovery policy; staged rollout feature flag; safe concurrency cap based on benchmarks. Preserve documented game rules where possible and clearly identify policy changes rather than silently choosing a punitive or exploitable behavior. Exact current production failure cause is unknown. No proprietary racing game's full backend is assumed to be known. No code changes or tests have been executed in producing this report.

**End state:** The game no longer asks whether the server can reconstruct the client's completed race. It asks whether the server's already-observed race outcome has been durably and correctly settled.
