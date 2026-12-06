# Full Send — race verification and payout repair brief

**Target:** `csmith1188/fullsend`, `main`, commit `ee72da7dd6897dde45974ffc2ba311481631847e` (Payout Fix).
**Audience:** Cursor coding agent. **Scope:** static source review, not a reproduced production incident. No repository changes made. Priorities below are recommendations, not measured frequencies.

## Objective and constraints

Fix legitimate Time Trial, Contest and offline Tournament finishes that fail to persist or award rewards. Preserve server authority: no client-reported rank, finish time, cash or part damage may become authoritative merely because replay failed. Keep the existing 60 Hz simulation and gameplay/economy rules. Read `AGENTS.md` and `MECHANICS.md` first; keep shared modules isomorphic, UI canvas-only, and SQLite migrations idempotent. Online multiplayer uses a different authoritative WebSocket path; don't conflate its prediction with offline replay. Online currently explicitly has no cash payouts (online-server.mjs:1042–1160); preserve that rule unless asked otherwise. Time Trials save leaderboard records rather than directly awarding race cash; Contests pay first place only; offline Tournaments settle at the final round.

## Diagnosis: failure chain

1. Browser records fixed-step inputs and checkpoints, simulates the finish and immediately presents predicted standings.
2. Server replays using its own session snapshot and track loader, which can produce an unfinished race, wreck, or different placement.
3. A Time Trial/Contest session is consumed even when verification or database work fails. Tournament rejection leaves the server at the old round.
4. Client clears its only replay log and often substitutes local standings for missing authoritative results, unlocking progression.
5. Client advances to round N+1 while server remains on N; subsequent submissions fail round mismatch. The player's UI can show a victory/payout even though the balance never changed.

The initial replay divergence is not yet proven to have a single root cause. Fix the confirmed lifecycle bugs regardless and capture the first divergent tick before changing physics.

## P0 — Correct finish lifecycle and error handling

### F1. Session consumed before verification or settlement (confirmed)

- [`routes/api.js:1261–1291`](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/routes/api.js#L1261-L1291): `activeTimeTrials.delete` at 1271 happens before importing verifier, validating replay or saving leaderboard.
- [`routes/api.js:1885–1925`](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/routes/api.js#L1885-L1925): `activeContests.delete` at 1894 has the same defect. Contest fee was already deducted at 1792.
- Tournament final round deletes its session before crediting money/recording cup win (1700–1719).

Do not merely move deletion to the end: concurrent requests would race. Introduce a per-race/round settlement lock and explicit states STARTED, VERIFYING, SETTLED, REJECTED (terminal invalid evidence), RETRYABLE_ERROR. Store a durable settlement receipt keyed by authenticated user + mode + server race/session ID + round. Same submission retry returns original result; different payload for an already committed ID cannot change it. Keep immutable validated replay evidence available through retry/recovery. For rejected evidence permit only a controlled retry of the same evidence or explicit cancel/restart policy, not arbitrary resubmission until lucky. Never credit unverified finishes.

### F2. Tournament falls back to local points after server rejection (confirmed)

- [`public/src/main.js:3503–3547`](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/public/src/main.js#L3503-L3547): failed tournament request leaves `serverTournRes = null` and reloads player state.
- At 3590–3612 it calls `buildFinishPayloads({ verifying: false, ... })` despite failure. At 3062–3105 missing server response triggers extrapolation and mutates the real `t.standings`; 3137–3162 can show a locally calculated final payout and mark completed; 3274–3275 enables next round.
- Server checks `reqRound !== t.round` at `routes/api.js:1624–1627`; only successful processing increments round and supplies next seed/weather (1722–1727).

Make `buildFinishPayloads` pure; rendering must never mutate tournament points or completion. For authenticated play, advance only when HTTP success AND `verified === true` AND receipt matches expected race and round. Replace standings from server rather than add local points. Keep provisional standings marked UNVERIFIED, disable next-round/backup/award controls until receipt, provide retry-save or return safely. If rejected, do not start a new round using old seed. Derive next round, seed, weather and build from authoritative response. Prevent any alternate keyboard/gamepad/menu path from bypassing the gate.

### F3. Replay log discarded; missing or stale results look successful (confirmed)

- `main.js:3419–3458`: session captured, provisional screen rendered, `resetRaceInputLog(null)` before asynchronous submission. No persistent pending submission or retry.
- `main.js:3463–3500`: Time Trial non-OK other than 401 has no handling. Tournament failure uses fallback above. Contest non-OK creates `rejected` object (3575–3579), but transport exceptions leave response null (3582–3584) and fallback can calculate local winnings (3314–3315).
- `main.js:2987–3007` Time Trial titles/times still derive from local `p`/`p2` even after a verified server DNF or different time. `verified: true` means simulation reached a terminal state, NOT that local finish was confirmed.
- `main.js:3587–3588` screen sequence guard occurs after applying player data, listings, and tournament seed/weather (3483–3538, 3568–3574). Old responses can mutate newer sessions; `player-store.js:89–115` accepts snapshots without monotonic revision.

Separate `LOCAL_FINISHED`, `VERIFYING`, `VERIFIED_FINISH`, `VERIFIED_DNF`, `REJECTED`, `RETRYABLE_ERROR`. Retain immutable submitted log and context (race ID, round, map, mode, local outcome) in pending finish object; optionally IndexedDB for recovery with account-bound key and expiry, not as trusted evidence. Use one finish submission helper across modes; parse all HTTP errors including non-JSON 413/502, handle timeout/network/401; resume same request after reauth where valid. Never display predicted cash as awarded. Show server-derived final rank/time/DNF and payout; explain discrepancies. Guard session-specific effects before applying them; use player save revision or refetch authoritative current state for global balance rather than overwrite with late old snapshots. Keep provisional finish UI responsive, but never unlock advancement on failure.

## P1 — Locate and eliminate deterministic divergence

### F4. Duplicate race initialization and tick orchestration (confirmed design risk)

- `main.js:1634–1725` setupRacers reads garage current active build and P2 build, picks bots; `1850–1874` awaits map loading then builds racers. Time Trial start response only includes ID, seed, map/weather (`api.js:1205–1219`), not the actual frozen build. Tournament/Contest apply returned player state but still initialize from mutable local selection. Server uses frozen snapshots in `replay-verifier.mjs:119–203`.
- Tournament starts with server AI IDs; Contest independently chooses balanced IDs on both sides. Selection is deterministic today (`config.js:553–599`), so not itself proof of random mismatch. However different build IDs, chassis, stale data or catalog revisions could produce different lineups. Tournament backup changes and repairs must preserve exact P1/P2 snapshots.
- Browser and replay both use 1/60, matching human input/AI and collision order in `main.js:5768–5847` vs `replay-verifier.mjs:232–305`. Do not assume FPS or ping is the cause: offline input is already logged per fixed simulation tick. Current inputs use lean=0 on both sides.

Create shared isomorphic module e.g. `public/src/race-sim.js` exposing `createRaceSimulation(descriptor, track)` and `stepRaceSimulation(state, normalizedInputs)`. Move existing setup/step logic verbatim first; keep UI, audio, camera and networking outside. Shared order: increment tick/time, choose lead reference, iterate stable racer order, step physics, racer collisions, boulder collisions, step boulders, update rankings, check terminal. Return events for UI. Preserve current done predicate (`finished || exploded`); latest commit already fixed its mismatch. Shared descriptor issued by server: raceId/round, seed, mapId, full weather + wet flag, totalLaps, class, ordered P1/P2 build snapshots, AI IDs/order, simulation/content version. Both sides construct only from descriptor, not garage globals. Await pending build-selection writes before start; lock against double-click/start races. Next tournament round descriptor must be issued after authoritative settlement and repair/switch.

Use a single normalized input object for both physics and RLE encoding. Enforce finite throttle/brake/steer, defined booleans, bounded count, exact protocol version, all currently supported controls, no silent truncation or malformed entry skipping. Tick-index both human inputs and record exact terminal tick and forfeit event; validate full duration, require contiguous input through each human's terminal state. Existing `decodeInputsRLE` at 61–92 clamps and silently truncates; existing replay at 205–210 extends last input by 150 neutral ticks, and finishes if either a verified wreck or finish occurs. Use explicit race-end semantics rather than arbitrary padding; don't mistake missing evidence for a DNF or legitimate finish. Forfeit is an intentional event and must have zero reward for forfeited driver, respecting existing mode rules.

### F5. Partial checkpoint reconciliation masks rather than diagnoses divergence (confirmed)

- `main.js:1818–1826` stores 9 fields every 120 ticks, including every racer. `replay-verifier.mjs:259–293` silently skips out-of-tolerance/malformed checkpoints and overwrites some fields when within bounds. No lap/sector/start state, spline/branch state, gear/RPM, RNG states, cooldowns, broken part set/live spec, AI memory or boulder state. Derived state can disagree with patched pose. `vz` and `speed` are finite checked but not bounded against corresponding server fields; do not expand this into authoritative client snapshots.
- A replay can return `ok:true` for a server-side wreck even if client won, or `ok:false` if no finish after inputs. API uses server rank/finish for reward, correctly, but UI obscures mismatch.

First use checkpoints as diagnostics, not authority: collect per-tick state hashes for simulation-relevant fields and structured first-difference trace in test/debug mode; compare initial state before tick 1, then pre/post each simulation stage. Include lap/sector/spline/branch, pose/velocity, drivetrain, damage/parts, RNG state, AI state and boulders. Diagnostic client data is untrusted and never used to grant rewards. Add final client outcome for comparison only. Disable checkpoint corrections in differential tests to isolate first divergence; do not blindly remove production reconciliation before measuring. Long-term prefer deterministic math/quantization applied identically to both sides at tick boundaries, no client state patching. If retaining bounded reconciliation temporarily, audit all fields and cumulative impact; never loosen tolerances to force payouts. Validate version, checkpoint tick ordering and finite values, and cap debug overhead.

### F6. Browser and Node decode physics assets differently (testable hypothesis)

- `public/src/assets.js:128–139,178–248` uses HTML image + canvas drawImage/getImageData for surface, height, mud, scenery; optional mud/scenery errors become null; caches bundle by map ID.
- `server/track-loader.mjs:23–86` uses PNG.sync.read, caches Track by map ID/rain flag. Browser canvas alpha/color conversion or optional file load failure can alter physics pixels; both use same nominal height scale. This is a candidate, NOT a demonstrated byte mismatch.
- `public/src/track.js` derives surfaces, spline, collidable scenery and height from those buffers; `parts-data.js:442` loads browser CSV separately. Deploys can leave old JS/assets in browser tab versus new server code/catalog/track cache.

Capture SHA-256 of actual decoded collision buffers and canonical dimensions/derived state on both runtimes. Compare all maps, dry/wet, particularly PNGs with alpha. Prefer canonical raw physics buffers or same deterministic PNG decoder for collision data, and version all simulation modules/CSV/maps together (build hash). Fail early on version/hash mismatch before entry fee/race start. Use versioned track cache and restart/invalidate as needed. Do not touch renderer visual asset pipeline unless evidence warrants. Investigate cross-engine floating-point drift only after matching inputs, build and decoded track bytes; most Math.random uses inspected in physics are cosmetic particles; mechanical damage and seeded AI use their own PRNG. Audit any remaining random/clock dependency instead of globally seeding Math.random.

### F7. Extrapolator shallow clone violates stated isolation (confirmed design defect)

`public/src/race-extrapolator.js:17–36,59–121` uses `{...r}` and shallow AI copy, leaving mutable `liveBuild`, brokenPart arrays, event arrays and potentially spec internals shared. `physics.js:491–535,599–608` mutates these nested fields during damage. Provisional finish extrapolation in `main.js:3077–3104,3287–3294` can therefore contaminate live state; repeated extrapolation after verification failure can differ. This does not establish the initial replay divergence, but can corrupt local display or subsequent decisions.

Deep clone simulation-owned mutable state (explicit clone schema or structuredClone where compatible), preserving immutable spec constants as appropriate. Freeze/snapshot finish state once; cache one provisional extrapolation, use server standings once verified. Test original state deep equality before/after extrapolation including forced part break. Use same final result comparator, deterministic tie policy, and exact DNF classification. Unfinished AI after extrapolation cap should have explicit rank policy, not silently count as normal finish if unintended.

## P1 — Reliable reward persistence and part damage

### F8. Settlement spans independent awaited side effects (confirmed)

- `routes/api.js:1654–1659` mutates tournament points before awaits. Concurrent submissions or retry after exception can re-add points; final deletes before money and trophy (1700–1719). `player-service.mjs:1314–1346` locks individual save mutations but not entire race settlement. TT inserts leaderboard before subsequent sales; Contest processes sales then credits. A failure after one write leaves partial settlement.
- `routes/api.js:103–105` active sessions are in-process Maps keyed by user; another start of same mode replaces session, process restart loses all, multiple workers disagree. Not proof deployment currently uses multiple workers.

Persist active descriptor/session and settlement receipts in SQLite with unique key `(user_id, mode, race_id, round)` and input digest; update race status/round, standings, leaderboard, payout, trophy and verified breakage in one transaction or explicit recoverable idempotent ledger. Use existing per-user lock without nested lock deadlocks; transaction must own connection and avoid unrelated async interleaving. Keep marketplace side effects idempotent or separate from core award if transaction scope warrants. Retain receipt after completion and support lookup on reconnect. Start/entry fee debit must also be idempotent and atomic. Choose TTL/abandon/refund policy explicitly, don't automatically refund every invalid race. Guard all mutations server-side regardless of UI. Log committed receipt, before/after balance and exact deltas; never overwrite player save with stale client state. Add migration + index and tests using isolated temporary DB.

### F9. Immediate breakage is separate unverified write (confirmed)

`main.js:1752–1815` launches one request per newly detected UID, overwrites `wreckBreakPromise`, awaits only latest, applies each response independently; `routes/api.js:1226–1254,1572–1607,1850–1877` trusts reported UID lists for immediate break commits; finish unions them with replay-verified UIDs. This can persist damage even on a rejected race and cause stale save snapshots, including a late response after a repair or reward. Not a proven cause of missing money.

Use one serialized operation queue and revision gating, or settle verified damage in finish transaction. Preserve intended anti-quit mechanic: if immediate damage must persist, verify a bounded input prefix on server or record provisional events to validate, rather than trust UID alone. Keep starting snapshot immutable. Reconcile next-round builds only after all settlement side effects. Preserve 2P no-persistent-breakage behavior. Confirm intentional abandonment policy with project owner if changes are needed.

## P2 — Request size and CPU limits (conditional risk)

`app.js:243` JSON body max 1 MB. 15-minute cap (54,000 ticks), potentially one RLE tuple per tick for continuously varying analog inputs, plus 450 checkpoints × 8 racers × 9 numbers. Some legal long logs can exceed 1 MB. Browser never records a comparable hard cap in `recordRaceInputFrame` and checkpoints are capped at 600 (20 min). Validate actual encoded bytes and deployment proxy limits; report HTTP 413 explicitly. Use bounded compact format (e.g. quantized inputs before simulation on both sides, versioned binary/RLE, optional compressed transfer with decompressed size caps) or scoped reasonable body limit informed by actual worst case. Do not increase global body limit without bounds. Replay is synchronous CPU-heavy including AI extrapolation; record CPU ms and queue limits, consider bounded worker pool if profiling indicates stalls. Rate limit start/finish, cap ticks/checkpoints and concurrency; no unbounded work or payload logging.

## Instrumentation: first change to make

Add structured event chain keyed by server-generated race ID + round + correlation ID. At start, log mode, version, map/weather, lap count, seed, sanitized build hash(es), ordered racer IDs, track buffer hashes. At submission, log compressed entry count, decoded ticks per player, expected terminal tick, request bytes, checkpoint count, claimed local outcome for diagnosis (not trusted). At replay, log verified result, replay ticks, CPU time, first checkpoint discrepancy and max deltas, lap/sector/rng/build/boulder diagnostics when available; indicate true finish vs DNF vs exhausted log. At settlement, log expected payout, actual credit delta, leaderboard ID, cup clear, receipt ID, DB stage/exception. Return stable error codes (e.g. SESSION_MISSING, ROUND_MISMATCH, VERSION_MISMATCH, INVALID_REPLAY, REPLAY_INCOMPLETE, PAYLOAD_TOO_LARGE, SETTLEMENT_FAILED). No full traces, auth credentials, session cookies or tokens in production logs. Capture one successful and one failing authentic replay locally using debug tooling; save anonymized fixture with descriptor and exact inputs.

## Reproduction and regression tests

Existing `tools/test-security-audit.mjs:167–246` only synthesizes a Node-driven Time Trial on server track loader; `createRacer` at 188 omits build/baseSpec/seed options used in production, loop at 199–219 omits boulders, doesn't use browser initialization or actual HTTP settlement, no browser checkpoint capture. It can pass while real gameplay fails. Do not just extend this test with another artificial loop.

1. Extract production shared initializer and step function; record a real browser run through debug hook; replay in Node from same descriptor. Compare tick zero, per-stage hashes, terminal tick, rank/time, broken UID set. Capture actual first divergence. Use Chromium and Firefox, WebKit where feasible; actual Safari/device if available. Test at 30/60/144 FPS and pause/resume; renderer FPS should not matter for identical input sequence.
2. Build golden fixtures: clean keyboard Time Trial; analog/shift/4WD/boost; dry/wet/night/hell; collisions, boulders and scenery; part break and wreck; local 2P with P1 then P2 finishing and vice versa; forfeit; each cup/class; Contest win/loss; Tournament full sequence including Pit Girl repair and backup build.
3. Endpoint integration: authenticated test session + temporary SQLite, assert result + reload balance/leaderboard/cup trophy. Force replay rejection and ensure no advancement, points or payout; next legal finish remains recoverable. Simulate HTTP 401, 413, 500, connection drop after DB commit, retry, double concurrent POST, stale response, process restart and duplicate start. Assert no duplicate fees, points, awards or entries. Force DB exceptions between side effects, ensure all-or-nothing/recoverable. Test malformed/oversize replay, forged claims and version mismatch; no payout based on claims.
4. Verify pure extrapolation and finish UI rendering twice; no mutations to source race state, points or completion. Confirm local predicted win / server DNF uses correct verified label; failed save offers retry, no cash sound. Verify successful Time Trial outside displayed top six still saved. Online regression: authoritative finish/forfeit and trophy, no cash payout per current rules.

## Recommended implementation order

- PR 1: instrumentation, failing fixtures, error statuses and UI gating; preserve log for retry, stop fake tournament advancement. Fix stale response protection.
- PR 2: atomic/idempotent start and settlement, receipt lookup and recovery; session locking/persistence, verified damage semantics. Include injected failure tests.
- PR 3: shared descriptor, shared setup/tick and exact normalized input protocol; differential browser/Node tests, fix first actual divergence (asset/version/math as indicated by trace), isolate extrapolator. Keep physics behavior unchanged except demonstrated bugs.
- PR 4: measure and harden payload/CPU limits, remove obsolete padding/reconciliation only after golden fixtures pass; update docs and test commands.

Small changes may be combined if needed; avoid a wholesale physics rewrite or weakening anti-cheat. If a confirmed replay parity bug is found during PR 1, fix it early with regression test.

## Definition of done

- Every legitimate test replay terminates identically in client/server (same tick, outcome, ranks, finish times within defined deterministic precision, broken-part set), without trusting client claims.
- Verified win produces exactly expected reward once; verified loss/DNF follows existing rules; reload agrees with committed receipt. All tournament rounds advance only once after server acknowledgment and correct next descriptor. Time Trial entry persists even if not top six.
- Retrying the same finish after network or database fault cannot duplicate or lose rewards; no UI reports payment unless confirmed.
- No client-only evidence can bypass replay or alter cash/standings. No accepted replay silently mismatches version or truncates inputs. Invalid submissions get explicit reasons.
- Run `node tools/test-security-audit.mjs`, existing balance tests, add dedicated replay parity and settlement integration suites and a reproducible browser test command. Report actual pass/fail output and any remaining limitations.

## Cursor execution prompt

Read this report, AGENTS.md and MECHANICS.md. Verify line references against current HEAD. Do not change payouts or disable anti-cheat. Start by writing regression tests for lost sessions and failed tournament progression, and instrument an actual failing browser race so you can locate the first divergent simulation tick. Implement the minimal lifecycle/UI fixes and idempotent server settlement; then unify race descriptors, setup and tick loop and fix measured parity discrepancies. Preserve existing behavior for all other modes. Use temporary SQLite tests and avoid modifying production data. Report changed files, actual test results, remaining unverified hypotheses, and a sample end-to-end verification log proving that a legitimate race settles exactly once. Do not stop after merely adding checkpoint tolerance or console logs.

## Source index

All paths are relative to the pinned commit above; GitHub links:
- [Client main](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/public/src/main.js)
- [Replay verifier](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/server/replay-verifier.mjs)
- [API](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/routes/api.js)
- [Player service](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/server/player-service.mjs)
- [Browser assets](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/public/src/assets.js), [server track loader](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/server/track-loader.mjs)
- [Physics](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/public/src/physics.js), [extrapolator](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/public/src/race-extrapolator.js)
- [Security audit tests](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/tools/test-security-audit.mjs), [online server](https://github.com/csmith1188/fullsend/blob/ee72da7dd6897dde45974ffc2ba311481631847e/server/online-server.mjs)
