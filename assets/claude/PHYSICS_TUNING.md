# Full Send — Proving Ground & Physics Tuning Guide

How to measure the driving model, change it on purpose, and prove what changed. For the rules themselves (what players experience) see `MECHANICS.md`; for where code lives see `AGENTS.md`.

---

## 1. The model in one paragraph

Every car, human or AI, on client, server, replay verifier and tools, runs the same 60 Hz step through `stepWorld()` (`public/src/sim/world-step.js`). Longitudinal motion is a signed sum of forces: drive (engine force through the build's gear table, capped by driven-axle traction), rolling and terrain resistance by material, aero, brakes, engine braking and gravity along the grade (`m·dv/dt = F_drive − F_roll − F_aero − F_brake − m·g·sin θ`). Mass is the real build weight. There are no speed caps; the only speed bound is an outlier guard that must never trip. Terrain contact comes from a footprint sampler with a one-height-level deadband; cars leave the ground ballistically when the ground falls away faster than suspension droop, fly on gravity alone and take normal-impact landing damage. Every Integrity loss goes through `resolveDamage()` with a cause tag. Parts change the machine through stat effects plus an optional `mech` profile; physics never branches on part ids or chassis class.

---

## 2. The Proving Ground

A versioned, analytic test map (`public/src/dev/proving-ground.js`, version `PROVING_GROUND_VERSION`) with paired fixtures so one variable changes at a time: flat straights, bends, banked/flat/off-camber arcs, graded climbs, abrupt vs filleted slope breaks (paved and dirt twins), dirt grooves and mounds, roughness recipes (washboard, moguls, seeded noise), rocks, cross slopes, bowls, ramps, crests, drops and gaps, surface strips (grass, mud, water, wet) and low-speed pads. Heights are 16-bit (`heightEncoding: 'rg16'`, `public/src/height-codec.js`), stamped without blur.

**Not a race map.** It lives in `DEV_MAPS` (`public/src/dev-maps.js`), never in `MAPS`, cups or `MAP_PAR_TIMES`, so every Time Trial, tournament, contest, online and leaderboard route refuses it. Never add it to those lists.

### Driving it

Teacher/dev console (`DEV-CONSOLE.md`):

| Command | Does |
|---|---|
| `PROVING` | Practice session on the Proving Ground with your active build |
| `PROVING P05.climb5-30` / `PROVING J03` | Start at that scenario or fixture |
| `PROVING LIST` | List scenarios |
| `PGRESET` | Back to the start of the current scenario |
| `PGOVERLAY` | Speed, gear, contact, grade, cross slope, slip, integrity, last damage event |

### Changing it

1. Edit the recipe in `public/src/dev/proving-ground.js` (and the scenario manifest in `public/src/dev/proving-ground-sectors.js` if a test moves).
2. `node tools/generate-proving-ground.mjs` to regenerate `public/assets/dev-maps/proving-ground-*.png`.
3. If geometry changed, bump `PROVING_GROUND_VERSION`.
4. Re-run the physics-lab baselines, then `node tools/test-proving-ground.mjs --pin` to record the new map digest.

Never edit a fixture to make a result pass.

---

## 3. Tools

| Command | Use it for |
|---|---|
| `npm run test:physics` | The gate. Hash coverage and compat refusal, one stepWorld, single damage path, flight invariants, wall contact, Proving Ground geometry and reward refusal, power/torque, soft caps, build legality, part specialization, tires, combined parts, pit repair, garage readout, leaderboard versioning, part plugins, route bakes, branch laps, flood water |
| `node tools/physics-lab/run.mjs --all` | Every Proving Ground scenario × the starter and the 8 templates, plus scripted and AI laps. `--sector P05 --build ai_emerald`, `--builds all`, `--seed 7`, `--no-lap`, `--csv file`, `--out file --label name` |
| `node tools/physics-lab/fit.mjs` | Phase 2 force-model targets against the `c89c504` baseline; `--search` fits the stat mapping |
| `node tools/physics-lab/fit.mjs --phase 3 --legacy <dir>` | Brakes, gears, coasting against a legacy checkout |
| `node tools/physics-lab/fit.mjs --phase 4` | Terrain, clearance, damage, gaps |
| `node tools/physics-lab/fit.mjs --phase 5` | Flight vs closed form, crest release, landing damage, armour path invariance |
| `node tools/physics-lab/climb-check.mjs --both` | Climb-from-rest traps on every map's main route, dry and rain (report only) |
| `node tools/physics-lab/loopholes.mjs` | Exploit probes against the real rules (armour cap, overweight, reverse laps, boost in the air, gear-dump braking, broken parts, wall-riding in gaps, air shortcuts across sector windows); `--only gear,air` runs a subset. Exit 1 on a failed probe; geometry findings print as reports |
| `node tools/physics-lab/matrix.mjs` | AI time trials for the starter + the 8 templates on all 18 maps and 5 seeds, in parallel worker processes, scored against the Phase 9 targets. `--set tiers` runs the templates in every quality (chassis spread per role and tier); `--set baseline` runs the frozen reference builds (`reference-builds.mjs`) against the `c89c504` laps; `--cost-base <c89c504 checkout>` measures tick cost side by side on this machine (the stored baseline figures came from another machine); `--in <json>` re-prints a saved run; `--maps`, `--builds`, `--seeds`, `--jobs`, `--rain` narrow it |
| `node tools/physics-lab/parity.mjs --base <dir>` | Prove a refactor did not change driving: same races, two checkouts, every tick compared |
| `node tools/physics-lab/record-baseline.mjs --src <dir> --label <name>` | Record a versioned baseline (strip tests, AI laps on every map, tick cost) |
| `node tools/test-garage-readout.mjs` | Garage top speed (2%) and launch (5%) against measured runs for the starter and every template in every quality |
| `node tools/test-blue-square-balance.mjs`, `test-black-diamond-balance.mjs` | Headless lap times, DNFs and archetype balance on the cup maps |
| `npm run balance-sim` | Visual balance sim; map view colours each branch by the selected car's real AI route cost. Inspector shows the physics v5 build readout; telemetry and the v2 JSON export give damage by cause from `resolveDamage`, AI crest lift-off time, soft-cap details and the mech profile |

Targets live in `tools/physics-lab/targets.mjs`, fixed before tuning. If a target is wrong, change it with the reason beside it and say so in the report; never move it to make a result pass.

For a baseline of old code, check the commit out into a separate folder (a git worktree or a copy with a `node_modules` junction) and point `--src`, `--base` or `--legacy` at it. Never keep two physics implementations in the working tree.

---

## 4. Where the knobs are

| What | File | Notes |
|---|---|---|
| Gravity, neutral power and first-gear force, rolling and aero, guard bounds, gear ratios | `public/src/sim/constants.js` | One `GRAVITY` for grades, camber and flight |
| Power/torque curve, gear table, traction limit, engine braking, rated speed solver | `public/src/sim/driveline.js` | `applyBuildToSpec` solves rated speed as flat-pavement equilibrium |
| Rolling resistance, grip and abrasion per material; terrain drag | `public/src/sim/materials.js` | Geometry damage is material-independent; materials add only abrasion |
| Footprint sampling, deadband, flank contact, face sweep | `public/src/sim/terrain-contact.js` | |
| Damage causes and the one resolver | `public/src/sim/damage-model.js` | `tools/test-damage-paths.mjs` fails on any other Integrity subtraction |
| Contact release, flight, touchdown, landing damage | `public/src/sim/jump-predictor.js` | Safe landing speed `45 + 20 × Lift`; Impact Armor scales damage only |
| Friction ellipse, yaw ramp, static hold | `public/src/sim/tire-model.js` | |
| Part mechanical profiles (fields, ranges, stacking) | `public/src/sim/mech-profile.js` | Add a field here before any part uses it |
| Stat soft caps, quality, Wear Armor scale, intrinsic drawbacks | `public/src/parts-data.js` | Run `node tools/stat-progression-audit.mjs --compare tools/physics-lab/baselines/stat-progression-c00a445.json` to see every exact maximum, knee and template before / after. |
| AI predictions | `public/src/sim/route-model.js` | Shares the driveline, material and grip functions; never give the AI its own formula |

**Tuning order:** invariants → global constants (`fit.mjs`) → materials, suspension, damage → gaps and route lengths → stats and parts → AI → human playtests. Change one variable at a time. No regression is fixed with a class bonus or a part-id branch.

---

## 5. Changing the rules safely

Any edit to a rule module changes `SIM_COMPAT_HASH` (`public/src/sim/compat.js`) by itself, because the hash covers the modules' source and data, the parts catalog and the AI templates. That is deliberate: a race started under the old rules is refused at finish (`VERSION_MISMATCH`, no payout, no damage) instead of being re-scored.

When you change physics on purpose:

1. Bump `PHYSICS_REVISION` in `sim/constants.js` so the hash's readable part says what changed, then run `npm run bake-routes`: the AI's baked route costs are keyed on it.
2. Run `npm run test:physics` and the physics-lab tools above; report before/after.
3. If lap times moved, re-measure the par times: run `node tools/physics-lab/matrix.mjs --seeds 1,7` and take the median of the 8 templates on each map. Update **all three** copies (`MAP_PAR_TIMES` in `routes/api.js` and `server/leaderboard-service.mjs`, `parTime` in `track-data.js`) and the track table in `MECHANICS.md`. `tools/test-leaderboard-version.mjs` fails if the code copies differ.
4. Ask the owner whether `SIM_PROTOCOL_VERSION` should move. It is also the leaderboard `physics_version`, so moving it archives every current board.
5. Add any new racer field that affects physics or prediction to the hash/snapshot lists (`sim/state-fields.js`) and to online snapshot parity (`serializeRacerSnapshot`, `applySnapshotToRacer`).
6. Update `MECHANICS.md` for anything a player would notice.
7. Ship server and client together.

---

## 6. Reading AI results

AI lap surveys are noisy: boulder hits, pit strips and part breakage depend on timing, so one seed can turn a finish into a DNF. Compare medians and DNF counts over several seeds (`SEEDS` in `targets.mjs`) and look at damage by cause (`setDamageObserver` in `sim/damage-model.js`) before changing AI code. When a bot strands, check in this order: broken parts (a broken drivetrain means no drive at all), Integrity, surface and grade (can the build climb it, `maxClimbGrade`), then the AI's own recovery state.

The AI has a few measured constants (`BOULDER_HIT_RATE`, `WEAR_SEC_PER_POINT` in `ai.js`). They describe this AI, so they move when the AI does: re-measure them across every relevant map after an AI change, and never fit one to make a single map pass. A map that only one rate makes finishable is usually hiding an unpriced hazard (a ditch, a narrow climb, a missing pit strip); find it instead.
