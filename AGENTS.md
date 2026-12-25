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
npm run generate-flag-images           # Create the starter flag images in public/assets/flags/ (american-flag.png; --force overwrites)
npm run generate-light-images          # Create the starter lamp images in public/assets/lights/ (street-lamp.png, globe-lamp.png; --force overwrites)
npm run generate-sounds                # Create the starter sound emitter loops in public/assets/sounds/ (crowd-cheer.wav, pre-race.wav; keeps existing files; --force overwrites)
npm run map-editor                     # Standalone Map Editor (default http://127.0.0.1:3002), incl. Structures mode and Props mode (flag poles, light posts, dummy cars, sound emitters)
npm run garage-studio                  # Launch standalone Advanced Garage Studio (default http://127.0.0.1:3004)
npm run rig-lab                        # Rig Lab prototype (default http://127.0.0.1:3005): side/top rig views, parts catalogue, rig overrides, real-physics scenario playback (read-only, no rule changes)
node tools/rig-lab/smoke.mjs           # Every Rig Lab scenario headless for reference builds; measured damage/flight/wear agree with the shared models
node tools/balance-return.mjs          # Headless Phase 5 Dirt Track balance: 4 chassis x 3 qualities x 3 difficulties x 5 seeds, ghost and contact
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
node tools/test-wall-clip.mjs          # Wall contact never means OOB: hits, wall-top landings and shoves stay on the approach side; clean flights over still OOB; wall seams repaired on load
node tools/test-leaderboard-version.mjs # Leaderboard physics_version: archive legacy rows, seed/record/replay under v5, par-time copies agree
node tools/test-road-grade.mjs         # Map editor road grading (brushes.js gradeSplineHeights + road-grade.js): smoothing/cut/bank/wall rules, no accumulation, excavation tests A-J (flat 100 -> 80 groove, hill table, save/reload, renderer + physics agree, a car drives down into the groove), lanes vs crossings, committed-height diagnostics (verifyGradeCommit), reference builds through graded channels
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
- `public/src/flag-poles.js` — `mapDef.flagPoles`: normalize (15° heading snap, height clamp, image name), ground seating, and one thin collider per pole that `Track.setFlagPoles` appends to `track.collidableScenery` (a rule module, in the compat hash). The waving cloth is render-only in `public/src/flag-render.js` (`computeFlagCloth`, flag image loader for `public/assets/flags/`), drawn by `mode7-webgl.js` and `mode7.js` from `options.flagPoles` + `options.time`; tune the wave there without touching the compat hash.
- `public/src/light-posts.js` — `mapDef.lightPosts`: normalize (15° post heading, image pitch/height/light angle/pitch/area/strength clamps, `nightOnly`, image name), ground seating, lamp-top position, and one thin collider per post that `Track.setLightPosts` appends to `track.collidableScenery` (a rule module, in the compat hash). The lighting is render-only in `public/src/light-post-render.js` (lamp image loader for `public/assets/lights/`, night level, ground pool ellipse from height/pitch/area, `collectLightPostSpots`, `lampPanelGeometry`: the lamp image is a world-fixed panel facing the post heading and tipped by `imagePitch`, never a camera-facing billboard). It feeds the headlight spotlight pipeline in `mode7-webgl.js` / `mode7.js` as `isPool` spots with their own `gain`; every spot carries its own gain, so there is no global headlight gain. Tune lamp brightness (`LAMP_GAIN`) there without touching the compat hash.
- `public/src/sound-emitters.js` — `mapDef.soundEmitters`: normalize (`distance` 20–800, `volume` 0–1, sound file name) and `soundEmitterGain` (full volume inside 15% of `distance`, quadratic fade to silence at `distance`). Audio only and **not** a rule module (no collider, not on `Track`, not in the compat hash or track digest). `audio.js` reads the list from `gameState.track.mapDef` and loops the loudest `MAX_EMITTER_VOICES` (6) on the SFX bus around each local player, panned like nearby engines; files load from `public/assets/sounds/` (`tools/generate-sounds.mjs` makes `crowd-cheer.wav`, the default, and `pre-race.wav`).
- `public/src/parts-data.js` — Chassis catalog, quality tiers, build stat calculator, and `PARTS_CATALOG` auto-discovered via `public/src/parts-registry.js` from `public/src/parts/<category>/*.js`, with deterministic plugin hooks in `public/src/part-hooks.js`. Required slots are Suspension, Axle, Front Brakes, Rear Brakes, Steering, Engine, Tires, Transmission, and Drivetrain. `checkPartInstall()` refuses a part that would put the vehicle over its weight capacity. Quality scales benefits only: Low 50%, Standard 75%, High 100%. Low parts weigh more; High parts weigh less and add one complexity. Chassis quality is stored but has no stat or option-slot effect.
- `public/src/vehicle-templates.js` — Isomorphic shared vehicle template store backed by `public/data/vehicle-templates.json` (used by AI builds, teacher builds, Balance Sim, Garage Studio, and balance tests).
- `public/src/physics.js` — 60 Hz arcade rallycross physics restored from `c89c504` (`createRacer`, `stepRacerPhysics`, `resolveRacerCollisions`, `updateParticles`). Heading rotates first, then velocity is projected. Power sets rated top speed, Torque overcomes resistance. Intentional exceptions: front brakes × `0.5`, ballistic jumps / swept landings in `sim/jump-predictor.js`. See `assets/physics_return_log.md`.
- `public/src/archetype-templates.js` — Leftover Phase 1-3 drive templates. Compat hashing still imports this file; `applyBuildToSpec` no longer overlays it.
- `public/src/sim/jump-predictor.js` — Ballistic flight and swept landing kept from the overhaul, decoupled from the v5 force model. `Track._detectJumps` still calls `minLaunchSpeedToClear`.
- `public/src/sim/world-step.js` — `stepWorld(world, inputFor, opts)`: the one tick orchestrator. Race simulation, Practice/open world, online rooms, extrapolator and tools all call it.
- `public/src/sim/compat.js` — `SIM_COMPAT_HASH` (`v6-<PHYSICS_REVISION>-<hex>`). `SIM_PROTOCOL_VERSION` is 6 on this branch. Bump `PHYSICS_REVISION` in `sim/constants.js` on any intentional rule change.
- `public/src/sim/constants.js` — Revision stamp and a few shared numbers. The v5 force-model table is gone. Leftover `sim/driveline.js`, `materials.js`, `mech-profile.js`, `route-model.js`, `terrain-contact.js`, `damage-model.js`, `tire-model.js` are stubs so old tool imports do not crash.
- `public/src/route-bake.js` — No-op stub. Restored AI scores branches itself; v5 baked costs are unused.
- `public/src/build-readout.js` — Restored-physics readout for Garage Studio, Balance Sim and Rig Lab: top speed, launch, Handling, Traction, weight, brakes and landing speed.
- `public/src/ai.js` — Aggressive spline AI on the restored physics. Cars and some compacts take pavement or Dirt Track; trucks blast dirt and spend Integrity. Heavy bots will hit lighter cars; light bots avoid contact. Pit need scales with missing Integrity.
- Smoke: `node tools/test-physics-return.mjs`.

### Frontend Client (`views/index.ejs`, `public/src/`)
Zero-framework vanilla ES modules with a **dual-canvas** layout:
- `#game-canvas` (`480x270`): `mode7.js` (heightmap voxel/Mode 7 terrain + depth-buffered 16-angle SUV billboards) + `hud.js` (arcade HUD, minimap, 2P split-screen HUD).
- `#ui-canvas` (`1280x720`): `canvas-ui.js` renders **all** menus, Garage radial wheel, FaceSpace, Rainforest.com, Quiz modal, Pause/Finish screens.
- `main.js` — Game state machine, fixed-timestep loop, input handling, mode transitions, and wiring between controllers.
- `scene-fade.js` — Black fade-out/fade-in between menus/loading screens and driving (race or master map). `main.js` reports the mode; while `sceneFade.holding` the loop draws nothing, menu input is blocked and offline sim waits. Mode changes need no fade code of their own.
- `assets.js` — PNG loader, per-map pixel/heightmap buffers, runtime sprite livery tinting.
- `sky-layers.js` — Three-layer parallax sky (sky/mountains/trees). Day uses `public/assets/sky/fullsend-v2-day-*.png`; a dry night uses one of eight moon-phase sky strips `fullsend-night-00` … `07` with the shared night mountains/trees. Rain uses `fullsend-weather-rain.png` as the celestial layer (day mountains/trees stay graded); a rainy night tints that same rain strip by moon phase. Storm uses `fullsend-weather-storm.png` the same way, with thicker rain and lightning from `storm-fx.js`. Snow uses `fullsend-weather-snow.png` and `fullsend-snow-trees.png` for the tree layer; a snow storm uses a darker grade of that strip and denser snowfall. A snowy night tints the snow strip by moon phase. Hell uses `fullsend-hell-sky.png`, `fullsend-hell-mountains.png`, and `fullsend-hell-foreground.png` (foreground draws in the trees slot), and tints ground and water red. On a dry Clear/Night sky in October–February, `fullsend-aurora-overlay.png` draws in front of the celestial layer; opacity comes from `auroraOpacity` in `career-calendar.js`. Aurora stays hidden while it is raining or snowing. Moon phase and illumination come from the 30-day career cycle in `career-calendar.js`. Drawn by both `mode7.js` and `mode7-webgl.js`. The map editor 3D preview loads the same sky strips from `/game-assets/sky/`.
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

- **Physics-return smoke**: Run `node tools/test-physics-return.mjs` (starter build, benchmark car/truck specs, quality curve, overweight refusal, AI roles, Canyon Rally bot drive).
- **Physics / parts / AI / track tuning**: Use `node tools/balance-return.mjs` and `npm run balance-sim` / `npm run rig-lab`. The old v5 physics-lab suites are not the balance path on this branch.
- **Rig Lab smoke**: Run `node tools/rig-lab/smoke.mjs`.
- **Syntax / server startup check**: After backend or shared-module edits, verify `node -e "import('./server/online-server.mjs')"` or start the server cleanly (ensure `db/database.db` exists via `npm run init-db` first).
- **Documentation**: Update `MECHANICS.md` whenever player-facing physics, part stats, surface rules, or economy numbers change.
