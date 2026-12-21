# Full Send — Agent Guide

Full Send is an SNES Mode 7-inspired arcade rallycross racer with a parts-driven vehicle builder, dual marketplaces, local 2P split-screen, authoritative WebSocket online multiplayer, and QuizBank-backed mechanic skill checks (Formbar auxiliary app).

- See `MECHANICS.md` for full gameplay rules, surface tables, part stats, economy, and track specs.
- See `goals.md` for active design goals and tuning notes.

---

## Commands

```bash
npm start                              # Run Express + WebSocket server (default http://localhost:3001)
npm run init-db                        # Initialize SQLite schema (db/init.sql -> db/database.db)
npm run migrate                        # Run init-db + all db/migrate-*.js scripts
npm run generate-assets                # Regenerate all track PNGs & 16-angle vehicle sprites in public/assets/
npm run generate-structure-textures    # Create the starter structure textures in public/assets/structures/ (keeps existing files; --force overwrites)
npm run map-editor                     # Standalone Map Editor (default http://127.0.0.1:3002), incl. Structures mode
npm run garage-studio                  # Launch standalone Advanced Garage Studio (default http://127.0.0.1:3004)
node tools/test-blue-square-balance.mjs # Headless physics/AI/build balance simulation across Blue Square maps
node tools/test-part-plugins.mjs       # Verify part auto-discovery, hook stacking, and template parity
npm run test:physics                   # Sim-state hash + compat refusal + one stepWorld, single damage path + terrain deadband, flight/landing invariants, Proving Ground geometry/codec/reward refusal, power/torque, soft caps, build legality, part specialization, garage readout (top speed within 2% / launch within 5% of measured), leaderboard physics_version, parts
node tools/generate-proving-ground.mjs # Regenerate public/assets/dev-maps/proving-ground-*.png (then test-proving-ground --pin)
node tools/physics-lab/run.mjs --all   # Every Proving Ground sector + scripted/AI lap for the reference builds
node tools/physics-lab/fit.mjs         # Phase 2 force-model targets vs the c89c504 baseline (--search fits the stat mapping)
node tools/physics-lab/fit.mjs --phase 4   # Terrain / clearance / damage / gap checks on the Proving Ground (--phase 3 --legacy <dir> for brakes/gears)
node tools/physics-lab/fit.mjs --phase 5   # J01-J04 flight vs closed form, crest release, drop/landing damage, armour path invariance
node tools/physics-lab/climb-check.mjs --both  # Climb-from-rest traps on every map's main route, dry and rain (report only; Phase 7 target)
node tools/physics-lab/loopholes.mjs  # Exploit probes: armour stacking, overweight, reverse laps, boost in the air, gear-dump braking, broken parts, wall-riding, air shortcuts
node tools/physics-lab/matrix.mjs     # Parallel AI time-trial matrix, 5 builds x 18 maps x 5 seeds vs c89c504: Phase 9 targets, DNFs, damage, dominance (--set premades, --cost-base <c89c504 checkout> for side-by-side tick cost)
node tools/test-garage-readout.mjs     # Garage top speed / launch vs what every reference build really does on flat pavement
node tools/test-flight.mjs             # Flight invariants, incl. crest release with downforce = the predictor the AI plans with
node tools/test-leaderboard-version.mjs # Leaderboard physics_version: archive legacy rows, seed/record/replay under v5, par-time copies agree
```

See `PHYSICS_TUNING.md` for the Proving Ground, the physics-lab tools and how to tune constants or parts. See `PHYSICS_ROLLOUT.md` for deploying physics v5, the smoke checklist and rollback.

Environment variables (`.env`, gitignored): `PORT`, `SESSION_SECRET`, `FORMBAR_CLIENT_URL`, `FORMBAR_API_URL`, `THIS_URL`, `QUIZBANK_URL`, `API_KEY`, `FORMBAR_CRATE_ITEM_START_ID` (`AUTH_URL` still accepted as a legacy alias for `FORMBAR_CLIENT_URL`). Dock crates need `API_KEY` to belong to a Formbar **Manager** (`global.users.manage`, for POST/DELETE on another user's inventory), and `FORMBAR_CRATE_ITEM_START_ID` = the first id inserted by `db/formbar-crated-chassis.sql` (run against the Formbar DB). Diagnostic endpoint: `GET /debug` (teacher-only). `RACE_AUDIT_ENFORCE=1` (server only, off by default) makes the live race audit withhold gross mismatches; off, it only logs `race.audit_would_reject`.

---

## Architecture Overview

### Backend (Node.js + Express 5 + SQLite3 + `ws`)
- `app.js` — Express entry point, Formbar 3 OAuth (`/login`, `/logout` via `FORMBAR_CLIENT_URL`), session middleware (`db/sessions.db`), teacher detection (`permissions >= 4` from Bearer-verified `/user/me`), mounts `/api` and dynamically imports `server/online-server.mjs`.
- `routes/api.js` — Authenticated REST API:
  - `GET/PUT /api/player` — career save (`money`, `activeBuildIdx`, `builds`, `inventory`).
  - `GET /api/leaderboards`, `POST /api/leaderboards/:mapId` — shared top-6 Time Trial boards (auto-seeded with 5 rivals). Rows carry `physics_version` (`LEADERBOARD_PHYSICS_VERSION` = `SIM_PROTOCOL_VERSION`, 5); boards, records, rival seeds and replays read and write only the current version. Older rows default to 4 and stay archived, never deleted (`db/migrate-019-leaderboard-physics-version.js`).
  - `GET /api/ledger` — itemized cash ledger (per-category all-time sums + newest 500 rows) for the Office Ledger menu.
  - `POST /api/crated/{open,load,unload,settle}` — Dock CRATED container: bare chassis stored as Formbar inventory items (`public/src/crated.js`, `lib/formbar-inventory.js`). Pending changes live in `career.crateSync` until settled on Dock close.
  - `POST /api/quiz/start`, `POST /api/quiz/answer` — server-side Mechanic Skill Check sessions (teachers auto-skip).
- `lib/config.js`, `lib/formbar-http.js`, `lib/formbar-auth.js`, `lib/db.js`, `lib/quizbank-client.js` — Formbar 3 client/API URL split, Bearer login verify + API-key REST, Promise-wrapped `sqlite3`, QuizBank mastery client (`POST /api/mastery/question` + `POST /api/mastery/answer` to advance `task_mastery`; override/DEFAULT_URL_PICK stay local-graded).
- `db/init.sql`, `db/init-db.js`, `db/migrate-all.js` — SQLite schema (`users`, `player_saves`, `leaderboard_entries`, `ledger_entries`). Money changes call `recordLedger()` (`public/src/career-calendar.js`); `savePlayerStateRaw` flushes the queued `career.pendingLedger` rows into `ledger_entries`.
- `server/online-server.mjs` — Authoritative 60 Hz multiplayer server over WebSocket `/ws/online` (60 Hz snapshots, `SNAPSHOT_EVERY_TICKS = 1` in `server/race-room-core.mjs`; matchmaking queue, AI backfill, session-authenticated upgrade). `join_queue`, `join_any_tournament` and `join_private_race` must carry the client's `compatHash`; a mismatch is refused before any side effect (see `sim/compat.js`).
- `server/track-loader.mjs` — Decodes `public/assets/maps/*-{surface,height}.png` via `pngjs` and caches server-side `Track` instances.

### Shared Simulation Modules (`public/src/`, ES Modules)
Imported by **both** the browser client and Node.js (`server/*.mjs`, `tools/*.mjs`):
- `public/src/config.js` — Constants (`SCREEN_W=480`, `SCREEN_H=270`, `SPEED_SCALE=2.34375`, `GEAR_RATIOS`, `SURFACE_PHYSICS`, `VEHICLES`, `applyBuildToSpec`, `applyTuneToSpec`).
- `public/src/track-data.js` — `CUPS`, `MAPS`, `SURFACE_TYPES`, `SURFACE_COLORS`, spline/branch builders.
- `public/src/track.js` — Runtime `Track` (surface/heightmap sampling, spline progress, branches, start grid, structures). `getHeightAt` includes structure roofs; `getTerrainHeightAt` is raw terrain.
- `public/src/structures.js` — `mapDef.structures` geometry: normalize/clamp, 15° angle snap, lowest-ground base seating, roof/peak profile, push-out collision, mesh builder. Rendered by `mode7-webgl.js` (3D textured mesh) and `mode7.js` (software fallback); textures load via browser-only `structure-textures.js` from `public/assets/structures/`.
- `public/src/dummy-cars.js` — `mapDef.dummyCars` parked vehicles: normalize, look (vehicle body + paint), ground seating, and two-circle collision items that `Track.setDummyCars` appends to `track.collidableScenery` (so physics/AI/online server need no extra paths). Renderers draw `options.dummyCars` through the racer sprite path (`getDummyCarSpriteSheet` in `assets.js` tints per body+paint). It reads `VEHICLES` lazily because config.js → physics.js → dummy-cars.js is an import cycle.
- `public/src/parts-data.js` — Chassis catalog, quality tiers, build stat calculator, and `PARTS_CATALOG` auto-discovered via `public/src/parts-registry.js` from `public/src/parts/<category>/*.js`, with deterministic plugin hooks in `public/src/part-hooks.js`. Stats go through soft caps (`softStatNorm`: linear in the middle 60%, smooth approach to 1.15 / 0, `statDetails` reports raw/effective/marginal); parts may declare `intrinsic` drawbacks that quality does not scale; chassis identity is `CHASSIS_PHYSICAL` (CdA, yaw inertia, ride height, axle ratio) applied in `applyBuildToSpec`, not stat bonuses. `tools/test-soft-caps.mjs` and `tools/test-build-legality.mjs` guard them.
- `public/src/vehicle-templates.js` — Isomorphic shared vehicle template store backed by `public/data/vehicle-templates.json` (used by AI builds, teacher builds, Balance Sim, Garage Studio, and balance tests).
- `public/src/physics.js` — 60 Hz arcade rallycross physics (`createRacer`, `stepRacerPhysics`, `resolveRacerCollisions`, `updateParticles`).
- `public/src/sim/constants.js`, `sim/driveline.js`, `sim/materials.js` — Physics v5 force model (signed sum of drive, rolling, terrain, aero, brake and grade forces; real mass; P/T/CdA; no speed caps; one `GRAVITY`). `applyBuildToSpec` solves the rated speed as the flat-pavement equilibrium. The only speed bound is the outlier guard (`physicsGuard.trips` must stay 0). The garage shows `spec.gearedTopSpeed` and a traction-capped `spec.accel`; `tools/test-garage-readout.mjs` holds both to what the car really does.
- `public/src/sim/terrain-contact.js`, `sim/damage-model.js` — Terrain footprint sampler (grade, cross slope, kink, roughness, per-axle compression, flank contact; one-height-level deadband) and the single damage path. **Every integrity loss goes through `resolveDamage()`** (cause tag + `onDamageAndDurability` hook, once per event); `tools/test-damage-paths.mjs` fails on any other subtraction. Geometry damage is material-independent; materials add only abrasion (`MATERIALS` in `sim/materials.js`).
- `public/src/sim/jump-predictor.js` — Contact, flight and landing (`contactGravity(spec, speed)` is the one formula for the downward pull on a grounded or drooping body: gravity plus the build's downforce; `predictFlight({ contactAccel })` starts on the ground with that pull through the droop and returns `released: false` when the car never leaves): ground following on the footprint's `supportH` (bridges 8-bit pixel noise and terrace steps; `axleCompression` measures bottom-out on the same surface via `supportHeightAt`; spawns, resets and touchdowns use `restingHeightAt` from physics.js; `sweepFace` in terrain-contact.js stops grounded cars at walls at any speed), 3 g suspension lift, 1-unit droop, 8-bit ground-speed filter, ballistic release with no thresholds or caps, exact-arc flight with no input authority, swept touchdown, normal-impact landing damage (`45 + 20 × Lift` safe speed; Impact Armor scales damage only). `predictFlight` / `minLaunchSpeedToClear` are the only flight math: `Track._detectJumps` and the AI route planner call them. `tools/test-flight.mjs` covers air-input invariance, surface independence, energy, 400 wu/s tunnelling, 8-bit no-float, and no geometry damage, rumble or drive cut on the flat-looking Canyon Rally start straight.
- `public/src/sim/mech-profile.js` — Part mechanical profiles: an optional `mech` block on a part module (torque curve, final drive / low range / overdrive, grip per material group, rolling resistance, bind, suspension travel, damping, skid, CdA, downforce, steering ramp). `MECH_FIELDS` declares each field's neutral value, range, stacking rule and better direction; the registry rejects anything else. `computeBuildStats` combines them order-independently into `stats.mech`, `applyBuildToSpec` copies them onto the spec as flat `mech*` scalars (so snapshots/hashes carry them) and `gearTable(spec)` (sim/driveline.js) gives the build's own gear ratios. Physics reads them through `mechOf` / `mechGripFor`; never branch on part ids. Sim hook outputs are range-checked in `part-hooks.js` (`SIM_HOOK_FIELD_RANGES`, `hookGuard`). `tools/test-part-specialization.mjs` holds the one-swap and dominance tests.
- `public/src/sim/world-step.js` — `stepWorld(world, inputFor, opts)`: the one tick orchestrator (per-racer input then `stepRacerPhysics`, racer and boulder collisions, tick-boundary quantization). Race simulation, Practice/open world in `main.js`, both online server rooms, the extrapolator, balance-sim and the balance tests all call it; online prediction quantizes after each predicted step. Never add a second multi-racer loop (`tools/test-sim-state.mjs` scans for one).
- `public/src/sim/compat.js` — `SIM_COMPAT_HASH` (`v5-<PHYSICS_REVISION>-<hex>`): hash of the protocol version, the function sources and data of every rule module, the parts catalog and the AI templates. Stored in race descriptors (`descriptor.compat`, plus `trackDigest`) and replay files; checked by `checkSimCompat()` in race-sim.js on every start, finish, replay and online join (`VERSION_MISMATCH`, scope `client` / `session` / `track`; no payout, no damage). An unsettled session made under old rules is re-issued with `reissueRaceDescriptor()`. Bump `PHYSICS_REVISION` with any intentional rule change; the hash also changes by itself when a rule module's source does.
- `public/src/sim/route-model.js` — What the racer step would do on a stretch of ground, from the same driveline, material, grip and gravity functions: `sustainedSpeed`, `maxClimbGrade`, `longitudinalBudget`, `cruisePull`. The AI reads these instead of its own climb or pull formulas.
- `public/src/build-readout.js` — Read-only physics v5 build readout (`buildReadout`, `readoutRows`: geared top speed, mass, P/T, CdA, downforce, grip, climb, braking, crest hold, safe landing, mech profile) and `buildLegalityProblems` (the rules `tools/test-build-legality.mjs` enforces). Used by Garage Studio, the Balance Sim and the legality test; not a rule module, so not in the compat hash.
- `public/src/ai.js` — AI route planning, lane choice, cornering, boost. Uses only shared predictors and gives itself no speed, grip or damage help: branch and lane costs from `route-model.js` (speed, stalls), `effectiveHandlingFor` (corners), the terrain footprint and damage model (geometry, abrasion), `predictFlight` / `landingDamage` (drops) and `boulderImpactDamage` (live boulders, priced as an expectation with the measured hit rate; it also brakes to a budgeted pass speed for a boulder on its line). It lifts off before a crest or drop that would launch it into a damaging landing (`crestLiftOffSpeed`, on the main line or a branch, following the speed the car would really carry; contact is judged with `contactGravity`, so downforce builds lift later, and a landing on a wall or out of bounds is never affordable). Braking points use `estimateBrakingDecel` (brake parts, tyre grip with downforce at that speed, engine braking; `slope` option) plus gravity along the road to the corner, boulder or face. It backs down a climb it stalled on twice for a longer run-up. Faces use the physics' own test (`sweepFace` with `faceClimbSlope(lift)` from terrain-contact.js): the bot pulls its aim in to a clear point, brakes before a face it would hit above `FLANK_SAFE_SPEED`, and escapes walls and obstacles with a three-point turn (`escapeTimer`). Integrity is priced at what boost buys (`WEAR_SEC_PER_POINT`), and an optional route it would stall on is refused when the main road has no stall. Re-measure any measured AI constant (boulder hit rate, wear exchange) with the matrix after an AI change; never fit one to a single map. New per-bot state goes in `AI_STATE_FLOATS` / `AI_STATE_EXACT` (`sim/state-fields.js`).

### Frontend Client (`views/index.ejs`, `public/src/`)
Zero-framework vanilla ES modules with a **dual-canvas** layout:
- `#game-canvas` (`480x270`): `mode7.js` (heightmap voxel/Mode 7 terrain + depth-buffered 16-angle SUV billboards) + `hud.js` (arcade HUD, minimap, 2P split-screen HUD).
- `#ui-canvas` (`1280x720`): `canvas-ui.js` renders **all** menus, Garage radial wheel, FaceSpace, Rainforest.com, Quiz modal, Pause/Finish screens.
- `main.js` — Game state machine, fixed-timestep loop, input handling, mode transitions, and wiring between controllers.
- `assets.js` — PNG loader, per-map pixel/heightmap buffers, runtime sprite livery tinting.
- `sky-layers.js` — Three-layer parallax sky (sky/mountains/trees, `public/assets/sky/fullsend-v2-*.png`); clear/night use the art, rain/hell are graded from day/night with the sun/moon and stars erased. Drawn by both `mode7.js` and `mode7-webgl.js`.
- `player-store.js`, `garage.js`, `marketplace.js`, `quiz.js`, `leaderboards.js`, `online-client.js`, `gamepad.js`, `audio.js` — Domain controllers and Web Audio 16-bit synth.

---

## Critical Invariants & Gotchas

1. **Keep shared `public/src/` modules isomorphic**: `config.js`, `track-data.js`, `track.js`, `parts-data.js`, `physics.js`, and `ai.js` run in both Browser and Node.js. Never reference `window`, `document`, `Image`, or `localStorage` in these files.
2. **Mixed CommonJS / ESM**: `package.json` intentionally omits `"type": "module"`. Backend files (`app.js`, `routes/*.js`, `lib/*.js`, `db/*.js`) use CommonJS (`require`/`module.exports`); `server/*.mjs` and `tools/*.mjs` use ESM (`import`/`export`).
3. **Parts catalog lives in modular ES files**: `public/src/parts/<category>/<id>.js` is the single source of truth for parts. `public/src/parts-registry.js` auto-discovers and validates them at startup (filesystem walk in Node, `/parts-manifest.json` in browser). Edit parts directly in their module files or via `npm run garage-studio`.
4. **Regenerate PNGs after track or sprite edits**: Any change to `MAPS`, branches, heights, surfaces, or walls in `public/src/track-data.js` (or sprite drawing in `tools/generate-assets.mjs`) requires running `npm run generate-assets` so `public/assets/` matches runtime spline/collision math.
5. **Keep map lists in sync**: Adding or renaming a map requires updating both `MAPS` in `public/src/track-data.js` and `MAP_PAR_TIMES` in `routes/api.js` (used for leaderboard validation and rival seeding), then running `npm run generate-assets`. Dev maps (`DEV_MAPS` in `public/src/dev-maps.js`, the Proving Ground) are deliberately **not** in `MAPS`, cups or par times, so every reward route rejects them; never add them there. After changing `public/src/dev/proving-ground.js`, regenerate, bump `PROVING_GROUND_VERSION` if the geometry changed, re-run `tools/physics-lab` baselines, then `node tools/test-proving-ground.mjs --pin`.
6. **Online multiplayer snapshot parity**: If you add or change racer state fields in `public/src/physics.js` that affect physics, collisions, or prediction, update both `serializeRacerSnapshot()` in `server/online-server.mjs` and `applySnapshotToRacer()` in `public/src/online-client.js`.
7. **Canvas-only UI**: Do not add HTML/DOM overlays or CSS forms for menus/modals. All UI lives in `public/src/canvas-ui.js` within the fixed `1280x720` coordinate space using its 5-size `FONT` scale and 16-bit `COL` palette. Every BACK button must be selectable from keyboard/gamepad: pass `focusId` (never `focusId: null`) and register it in `getBackFocusTarget()` / `BACK_BUTTON_BY_MODE` in `main.js`, or put it in the menu's own focus list.
8. **Backward-compatible saves**: `player-store.js` migrates older SQLite JSON saves (`migrateLegacyOptions`, `ensureStockDrivetrain`). Preserve save compatibility when adding new build/part fields.
9. **Database & secrets hygiene**: Never commit `.env`, `db/database.db`, or `db/sessions.db`. If changing SQLite schema, update `db/init.sql` and add an idempotent `db/migrate-*.js` script.
10. **Physics changes are versioned**: a rule change alters `SIM_COMPAT_HASH`, so races started before it are refused at finish instead of re-scored. Ship server and client together. If the change alters lap times, re-measure `MAP_PAR_TIMES` (both copies: `routes/api.js` and `server/leaderboard-service.mjs`) and decide with the owner whether `SIM_PROTOCOL_VERSION` (and so `physics_version` on leaderboards) should move.

---

## Verification & Workflow Tips

- **Physics / parts / AI / track tuning**: Run `node tools/test-blue-square-balance.mjs` to benchmark lap times, DNF/wreck rates, and archetype balance headlessly without needing Formbar login.
- **Syntax / server startup check**: After backend or shared-module edits, verify `node -e "import('./server/online-server.mjs')"` or start the server cleanly (ensure `db/database.db` exists via `npm run init-db` first).
- **Documentation**: Update `MECHANICS.md` whenever player-facing physics, part stats, surface rules, or economy numbers change.
