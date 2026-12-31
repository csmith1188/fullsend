# Full Send — Physics v5 Rollout, Smoke Test and Rollback

This guide covers shipping the physics overhaul (branch `physics-overhaul`, Phases 0–10) to the live server. It also covers checking that it works and going back if it doesn't. `PHYSICS_TUNING.md` covers tuning, and `MECHANICS.md` covers the rules players see.

Nothing here has been deployed. Merging, pushing and deploying are the owner's decisions.

---

> **Leaderboard version 6 (stat progression rebalance).** `SIM_PROTOCOL_VERSION` is now 6. The force model is still "physics v5"; the version moved because LOW / STANDARD / HIGH part stats were rebalanced and laps got slower. Deploying it follows the same steps as below. No new migration is needed: v5 and v4 rows stay in `leaderboard_entries`, archived, and every board starts again with fresh rivals. Races and online rounds open during the update are handled as in section 2. Rolling back to v5 code needs no database change: it shows the v5 board again and ignores v6 rows.

## 1. What changes for players

- One force model drives everything: one gravity; no speed caps; and drag that doesn't depend on the throttle. Power sets sustained speed, Torque sets hills and launches, and real mass matters.
- Engine braking in every gear. Front brakes are cut to 50%, so stopping from speed takes about 2× the old distance, and coasting runs about 2–2.6× farther.
- No turning on the spot. Automatic reverse needs a stop and about 0.27 s of brake held.
- Terrain shape and surface material count separately. Rocks wear hardest. Abrupt slopes and bumps cost low cars more than lifted ones. Dirt Track gives street builds most of their pavement handling.
- Real ballistic jumps. Landings hurt every chassis; Impact Armor reduces the damage, and suspension Lift raises the safe landing speed.
- Soft stat caps, so every upgrade is worth something. Each part has a mechanical role (torque curve, gearing, grip per surface, travel, downforce and so on).

Accounts, money, inventories, part IDs, prices, quality, ownership, ranks and saves are **unchanged**. `player-store.js` and the save format didn't change at all.

## 2. Versions and what each guards

| Item | Value now | Where | Purpose |
|---|---|---|---|
| `SIM_PROTOCOL_VERSION` | 6 (was 5, and 4 before physics v5) | `public/src/race-sim.js` | Race protocol and leaderboard `physics_version` |
| `PHYSICS_REVISION` | `v5.35` | `public/src/sim/constants.js` (re-exported by `sim/compat.js`) | Readable part of the compat hash and of the AI route bake key; bump on any rule change, then `npm run bake-routes` |
| `SIM_COMPAT_HASH` | `v6-v5.35-<hex>` | `sim/compat.js` | Hash of every rule module's source and data, the parts catalog and AI templates |
| `trackDigest` | per race | race descriptor | Heights, surface, mud, scenery, structures, water of the map raced, plus the AI route bake key and route danger values (`routeBakeDigest`) |
| `PROVING_GROUND_VERSION` | 1 | `public/src/dev/proving-ground.js` | Dev map geometry (never in rewards) |
| `physics_version` column | 6 for new rows; 5 and 4 for old rows | `leaderboard_entries` | Boards show only the current version; old rows are kept |

**How mismatches are handled** (all return `VERSION_MISMATCH`: no payout, no damage charged, never re-scored):

| Situation | Result |
|---|---|
| A browser tab still running old code calls the server | `scope: client`. The page reloads itself once (`reloadOnCompatMismatch` in `main.js`) and fetches the new code. JS/CSS are served `no-cache`, so the reload gets the new files |
| A race session started before the update (any version, or v5 without a hash) is finished | `scope: session`, refused. Nothing charged |
| An online tournament round that was issued but not raced when the update went out | Re-issued under the new rules (`reissueRaceDescriptor`) and raced from the start |
| The map files changed after a race started | `scope: track`, refused |
| A replay recorded under other rules | Refused for verification |
| A single-player cup in progress during the update | The page reload ends the cup (it lives in page memory), and the entry fee isn't refunded. Any reload has always done this; see section 3 |
| Proving Ground in any competitive mode | Refused by every reward route (`tools/test-proving-ground.mjs`) |

**No double awards in any direction.** Every payout writes a receipt keyed by user, mode, race and round (`race_settlement_receipts`), checked before paying. Both v4 and v5 code check receipts.

## 3. Before you deploy

1. **Pick a time when no class is playing.** Ask anyone mid-cup to finish or quit first. A single-player cup open during the update is lost on reload, without a refund.
2. **Check for open sessions** (read-only):
   ```bash
   node tools/list-open-race-sessions.mjs
   ```
   Old sessions in the list are harmless. They can't be scored after the update and nothing is charged, but anyone actively racing will lose that race.
3. **Run the automated checks** on the exact commit you will deploy (section 5). All must pass.
4. **Back up both databases** with the server stopped: copy `db/database.db` and `db/sessions.db` to a dated folder outside the repo. Don't commit them.
5. **Rehearse the migration on a copy.** The migration scripts always use `db/database.db` in their own checkout, so make a scratch copy of the release checkout, put the database copy at its `db/database.db`, and run `npm run migrate` there twice. Both runs must exit 0. This was done on the testing DB: 377 legacy board rows became archived `physics_version` 4, 90 rows stayed 5, and nothing was deleted.

## 4. Deploy

Server and client ship together: Express serves the client from the same checkout, so one deploy updates both.

1. Stop the server.
2. Check out the release commit. `package-lock.json` is unchanged since the baseline and no dependency was added, so `npm ci` is only needed for a fresh checkout.
3. `npm run migrate`. It is additive and idempotent. Migration 019 adds `leaderboard_entries.physics_version` (default 4); existing rows become archived v4 rows. `db/init.sql` already has the column for fresh installs.
4. Leave `RACE_AUDIT_ENFORCE` unset. The live race audit then logs `race.audit_would_reject` without changing results (decision D3). Turn enforcement on only after reviewing those logs.
5. Start the server (`npm start`) and watch the log for `[Online] Re-issued …` lines (expected for online rounds that were pending) and any startup error.
6. Run the manual smoke test (section 5) as a teacher account and a student account.
7. Boards start empty for v5 except the seeded rivals. Old records stay in the database, archived.

## 5. Smoke test

### Automated (run on the release commit)

Results from the release candidate on 2026-12-20 (Windows, Node 20.18.0):

| Command | Result |
|---|---|
| `npm run test:physics` | pass (11 suites) |
| `node tools/test-browser-replay.mjs` | pass: browser and Node compute the same compat hash; replays verify |
| `node tools/test-live-authority.mjs` | pass |
| `node tools/test-live-load.mjs` | pass: 100 rooms × 8 cars, p99 room step 1.0 ms |
| `node tools/test-settlement-integration.mjs` | pass (failed at baseline; fixed in Phase 0) |
| `node tools/test-security-audit.mjs` | pass (failed at baseline; fixed in Phase 0) |
| `test-ledger`, `test-digipog-rewards`, `test-gamepad-controls`, `test-practice-laps`, `test-race-extras`, `test-open-world`, `test-markdown`, `test-morning-report`, `test-quiz-retain`, `test-quizbank-mastery-client` | pass |
| `node tools/test-blue-square-balance.mjs`, `test-black-diamond-balance.mjs` | pass |
| `node -e "import('./server/online-server.mjs')"` | loads |
| `node tools/physics-lab/run.mjs --all` twice | identical results (deterministic) |
| `node tools/physics-lab/loopholes.mjs` | 20 ok, 0 failed |
| `node tools/physics-lab/fit.mjs --phase 3 --legacy <c89c504 checkout>` | 41/41 |
| `node tools/physics-lab/fit.mjs --phase 5` | 96/96 |
| `node tools/physics-lab/fit.mjs` | 23/24 (street car top speed, section 7) |
| `node tools/physics-lab/fit.mjs --phase 4` | 49/50 (truck perturbed line, section 7) |

### Manual (pending: needs a person and a browser)

Tick each with keyboard and with a gamepad; touch where a device is available.

- [ ] Practice on a legacy map (Canyon Rally) and on the Proving Ground (teacher dev console: `PROVING`, `PGRESET`, `PGOVERLAY`)
- [ ] Time Trial: finish, record lands on the v5 board, payout once, refresh shows the same balance
- [ ] Tournament (Blue Square): two rounds, a wreck, a backup build, the cup result and payout
- [ ] Contest round
- [ ] Online race with two browsers, plus AI backfill. Positions agree, and the result is settled once
- [ ] Split-screen 2P
- [ ] Manual and automatic gearbox: engine braking on lift-off, shift timing, reverse after a stop
- [ ] One build of each chassis (car, compact, SUV, truck) on dirt, rocks, a jump and Dirt Track
- [ ] A part breaks mid-race and the car drives differently; repair at the pit; boost and drift still charge and wear
- [ ] Trailer/cargo in Practice or the open world (races strip trailers)
- [ ] Garage: top speed, launch, weight and stat bars match driving feel; tooltips show part roles
- [ ] Open a tab, deploy a change (or bump `PHYSICS_REVISION` on a test server), finish a race in the old tab. It reloads, and nothing is charged
- [ ] Rain on one map

## 6. Rollback

Rolling back means deploying the commit that was live before: `main` at `c89c504`, where `physics-overhaul` branched off, unless something newer was deployed since. Never delete data to roll back.

1. **Quiet time again.** Run `node tools/list-open-race-sessions.mjs` and have anyone with an open race finish or quit it. The old code checks the page's version but **not** the version stored with a session, so a v5 session left open could be finished under the old rules after the rollback. Don't cancel sessions by editing the database: the game's own cancel path also handles the entry-fee refund.
2. Stop the server and back up both databases.
3. Check out the previous commit and start it. **Leave the `physics_version` column in place;** old code ignores it.
4. Open v5 tabs get the old "Simulation protocol mismatch … reload" message and need a manual reload (the old code has no automatic reload).
5. **What players will see:** the old code ignores `physics_version`, so boards show archived v4 and v5 records mixed together. New records set during the rollback get the column default, 4. v5 replay files stay on disk, and an old-code ghost of one may drift; that affects display only, never rewards.
6. **Rolling forward again:** deploy v5 as in section 4. The migration is idempotent. Records set during the rollback count as v4 and are archived. Sessions made by the old code are refused, with nothing charged.

Receipts prevent paying any race twice in either direction. Saves, inventories and money were never changed by v5, so nothing needs converting back.

## 7. Known limitations and deferred work

**Balance targets still failing** (from `node tools/physics-lab/matrix.mjs`, 450 races):

| Target | Result | Note |
|---|---|---|
| Map median lap within ±12% of legacy | 0.850–1.343 | Fang 0.850 and Canyon Rally 0.877 are faster; Diablo 1.220 and Cinder 1.343 are slower |
| No map/build loses more than 1 finish | Street car: Razor 3→1, Diablo 5→3 | Present before the Phase 9 Dirt Track work |
| Matched-budget chassis spread ≤ 8% | 12.9% | |
| Tick cost ≤ 1.5× legacy | about 1.7× on the server (load test), 2–3× in the AI matrix sample | Predates Phase 9. One core still runs about 55 rooms of 8 cars in real time |

**Known gaps:**
- Street car top speed is 0.89× legacy (103 against 115.7 mph) since Phase 7 part roles; the target was ±10%.
- The truck still doesn't win: 0 Blue Square wins (it had 0 at baseline too). The Fang Switchbacks shortcut, a truck route by design, is used by nobody: the ridge is too narrow for any build at race speed. Owner decision pending (map edit, side-slope grip, or leave).
- On Fang the street car stays on the main road although the Dirt Track would save it about 12 s and half its damage. The route planner rates the mounded main road about 8 s too fast for it.
- Serpent Gorge, T≈0.478: at a pavement-to-dirt crest the AI under-predicts its launch and lands off the road, then recovers.
- Razor Shortcuts branch 1: the AI meets the exit face at about 106 wu/s.
- 138 climbing spots trap starter or LOW-quality builds from a standing start (`climb-check.mjs`, report only). Momentum gets them through in races.
- Stopping distance is 2.0–2.2× legacy, above the predicted 1.5–1.9×. Needs a playtest verdict.
- The Phase 4 check "a perturbed line costs the lifted truck time in the gap" flips by about 0.2% between phases (noise level).
- Par times were re-measured on 2026-12-29 as the median AI Time Trial of the 8 vehicle templates (two seeds per map). They only seed rival ghost times, and boards that already have rivals keep them.
- Browser determinism is measured in Chrome only. Firefox and Safari aren't measured yet.
- Human playtests (keyboard, gamepad, touch) are pending.

**Deferred on purpose:**
- New part types (LSD, flywheel, spoiler, close-ratio gearbox, boost parts). Adding products is an economy change.
- Live audit enforcement (D3): stays log-only until the logs are reviewed.
- Track geometry edits (D4): none made beyond the owner's own map changes.
- The legacy `offroadGrip` lift penalty: owner decision.

**Game approximations, by design:** game units (1 wu = 1 px, mass 1.0 = 4,600 lb), not SI. 8-bit heightmaps are read through a one-level deadband and a footprint filter. Brake strength keeps per-surface multipliers, capped by tyre grip. Flight has gravity and light drag only. The landing safe speed is linear in Lift.

**Removed in Phase 10:** unused leftovers from earlier phases. These are the lift- and weight-scaled camber pull (`offroadCamberScale`), `shouldTakeBranch`, `dropImpactSpeed`, `gearEntry`, `NEUTRAL_MAX_CLIMB` (a climb solve at every module load), `RATED_GEAR_RATIO`, the fixed terrain-affinity constant, and a handling value the AI computed every tick and discarded. Proving Ground runs and 50 AI races are identical before and after. `applyTuneToSpec` and `DEFAULT_TUNE` (old garage sliders, unused) were removed with the unused surface `wearRate` and the `onFuelConsumption` hook. There is one physics implementation: no legacy mode, and no client-selectable option.

**Feature flags:** only `RACE_AUDIT_ENFORCE` (server environment, off by default). No client-side physics or verification switch exists.

## 8. Measured results

These results are from the release candidate. Its four benchmark builds and 12 premades are no longer game templates; the benchmark builds are kept as lab fixtures in `tools/physics-lab/reference-builds.mjs`.

**Benchmark builds, flat pavement** (`fit.mjs`, `fit.mjs --phase 3`; baseline = commit `c89c504`):

| Build | Weight | Top mph (legacy → v5) | 0–60 s (legacy → v5) | Stop from 160 wu/s, wu | Coast 160→40, wu |
|---|---|---|---|---|---|
| Street Car | 3225 lb | 115.7 → 103.0 | 1.90 → 1.87 | 54 → 118 | 178 → 465 |
| Rally Compact | 4527 lb | 87.7 → 83.5 | 2.80 → 3.38 | 79 → 173 | 213 → 556 |
| Trail SUV | 5767 lb | 88.6 → 88.3 | 4.20 → 3.27 | 103 → 219 | 243 → 592 |
| Lifted Truck | 7775 lb | 83.6 → 77.3 | 4.38 → 4.87 | 140 → 283 | 259 → 517 |

- +20% Power: +7–9% top speed.
- +20% Torque: top speed unchanged (0%).
- +20% mass: 0–30 is 17–19% slower, except the grip-limited street car.
- The 2945 lb and 7900 lb builds stay distinct (mass 0.64 against 1.72; before, the cap collapsed heavy builds).
- The outlier guard never trips.
- The garage readout matches measured top speed within 0.4% and launch within 0.1% for all 25 reference and premade builds.

**Blue Square cup** (`test-blue-square-balance.mjs`):

| Build | Baseline pts / wins / finishes | v5 pts / wins / finishes |
|---|---|---|
| Trail SUV | 38 / – / 6 of 6 | 46 / 3 / 6 of 6 |
| Rally Compact | 40 / – / 6 of 6 | 44 / 2 / 6 of 6 |
| Street Car | 36 / – / 6 of 6 | 26 / 1 / 4 of 6 (2 wrecks) |
| Lifted Truck | 18 / 0 / 6 of 6 | 16 / 0 / 6 of 6 |

**AI time-trial matrix** (5 builds × 18 maps × 5 seeds): finishes are starter 73, street car 71, compact 87, SUV 90, truck 88 of 90 each. No build dominates on every map, and sector wins are spread (largest share 45%). To run the same builds again: `node tools/physics-lab/matrix.mjs --set baseline`.

**Server cost** (`test-live-load.mjs`, 100 rooms × 8 cars): legacy 0.18 ms per room tick, v5 0.30 ms.

## 9. Reproduce

```bash
npm run test:physics
node tools/physics-lab/run.mjs --all
node tools/physics-lab/fit.mjs                 # Phase 2: power, torque, mass, top speed, 0-60
node tools/physics-lab/fit.mjs --phase 3 --legacy <checkout of c89c504>   # brakes, coasting, reverse
node tools/physics-lab/fit.mjs --phase 4       # terrain, clearance, damage, gaps
node tools/physics-lab/fit.mjs --phase 5       # flight and landing
node tools/physics-lab/loopholes.mjs
node tools/physics-lab/climb-check.mjs --both
node tools/physics-lab/matrix.mjs              # about 7 minutes on 7 workers
node tools/test-blue-square-balance.mjs
node tools/test-live-load.mjs
node tools/list-open-race-sessions.mjs         # read-only, before deploy or rollback
```
