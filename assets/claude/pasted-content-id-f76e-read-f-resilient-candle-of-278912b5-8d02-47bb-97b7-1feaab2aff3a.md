# Full Send — Physics & Vehicle Balance Overhaul: Implementation Plan

## Context

Full Send's driving model has grown by accretion. It now has five different "gravities", at least five stacked speed caps, drag that depends on throttle, landing damage that high-lift builds never take, and grade behaviour where high-torque builds do *worse* on the maximum-grade test. The result is that build choices mostly resolve to "more power, less weight", and terrain choices resolve to surface multipliers.

[FULL_SEND_PHYSICS_OVERHAUL_CLAUDE_PROMPT.md](FULL_SEND_PHYSICS_OVERHAUL_CLAUDE_PROMPT.md) asks for one coherent, lightweight, signed force model that still feels like an arcade game; a versioned Proving Ground to measure it; vehicle roles that emerge from mechanics rather than class bonuses; and race verification that stays deterministic.

**Intended outcome:** one shared 60 Hz simulation used by client, server, verifier and tools; distinct, finishable routes to victory for cars, compacts, SUVs and trucks; numbers that can be reproduced from a command line.

**Status of this document:** planning only. No repo file has been changed. Labels used below: **[Fact]** measured or read in code at the baseline commit; **[Seed]** my provisional starting value, to be fitted and then frozen in Phase 0/2; **[Hypothesis]** expected, not yet shown.

---

## Decisions I need from you (approving the plan approves the defaults)

| # | Decision | Default in this plan | Why it needs you |
|---|---|---|---|
| D1 | Existing Time Trial records were set under old physics | Additive `physics_version` column. Old rows are **kept and archived**; boards show the current version, rivals are re-seeded for it. Nothing deleted | Touches live player data and what players see |
| D2 | Proving Ground access | Teacher/dev only, through the existing dev console. Not listed in Practice | You may want students to have it |
| D3 | Live anti-cheat audit is currently inert (see 1.3). Fixing it can start *withholding* results | Fix the decoding, run in **log-only** mode, enable enforcement only after you review the logs | Changes live result handling |
| D4 | Editing existing track geometry | Not planned. If real ballistics break a specific jump or hill, I bring you that map with evidence before editing | Out-of-scope edits to your maps |
| D5 | Part stat changes on parts players already own | Stats/tooltips change; IDs, prices, inventory, quality and ownership do not | Owned builds will drive differently |

Deployment, push, merge and production settings are **not** part of this approval. Commits are made on `physics-overhaul` only if you authorize them.

---

# 1. Repository audit

**Baseline:** commit `c89c504665441598907ac86d190b7183688863c2`, branch `physics-overhaul`, clean except the untracked spec file (yours; preserved).

**Governing instructions ([AGENTS.md](AGENTS.md)):** shared `public/src` modules stay isomorphic; parts live in `public/src/parts/<category>/`; regenerate PNGs after track edits; `MAPS` ↔ `MAP_PAR_TIMES` in sync; racer state changes go to both `serializeRacerSnapshot` and `applySnapshotToRacer`; canvas-only UI; saves stay backward compatible; schema change = `db/init.sql` + idempotent `db/migrate-*.js`; never commit `.env` or databases; update `MECHANICS.md`. There is no `CLAUDE.md`.

### 1.1 Physics: current behaviour vs requirement

All in [physics.js](public/src/physics.js), `stepRacerPhysics` lines 801–2333 unless noted.

| Area | Current [Fact] | Required |
|---|---|---|
| Gravity | ~76 wu/s² per unit slope driving uphill, 148 coasting uphill (1599), 116 downhill (1607), 108 × class-like 0.35–1.40 factor sideways (1697), 135 ×0.86/×1.08 in air by brake/throttle (1998, 2047) | One constant, one projection |
| Engine | `torqueAccel` floors net force at 0 (189); separate shortfall rollback (1600); 1st-gear "crawl" creates force (1557–1573) | Signed sum of forces |
| Top speed | Capped by `surfaceTopSpd`/`gearCapSpd` (1442–1475), `maxFwdForTotalSpeed` (1493), rev bleed (1576), `hardFwdCeiling` (1708), `gearTopCap` (1799) | Equilibrium of drive and resistance |
| Drag | `surfDrag × 0.08` on throttle, full × weight off throttle (1704) | Independent of throttle |
| Engine braking | None off throttle. Coasting 40→15 wu/s takes 1.47 s and 37.1 wu **in every gear** | Depends on RPM and ratio |
| Front brake | `brakePower × 0.62 × taper` above 12.5 wu/s (1531), 0.55 below (1539) | Exactly ×0.5, applied once |
| Auto reverse | Reverse torque begins while still rolling forward at ≤12.5 wu/s (1548) | Intentional stop, then hold |
| Turning in place | Steering floor 0.42 at zero speed (1093); lean yaw with no speed term (1153). Full steer reaches 0.45–0.86 rad in the first second from rest | None from steer, lean or handbrake |
| Mass | `weightFactor` clamped 0.65–1.60 in `applyBuildToSpec` ([config.js:415](public/src/config.js#L415)); heaviest legal truck is 1.717, so the cap binds. Overweight then multiplies mass again | Real mass; overweight separate |
| Terrain damage | Only on DIRT/ROCKS/OFFROAD (1372–1413); pavement and Dirt Track immune | Geometry and material separate |
| Launch | Surface speed thresholds (155/140), caps of 15/18/20 (2000–2043) | Loss of contact, tangent velocity |
| Landing | Damage only if `liftFactor < 0.62` (2087), capped at 12 | Every chassis; impact armor matters |
| Touchdown | Checked at end of tick, not swept | Swept |
| Damage path | Drift, boost and all collision damage bypass `applyIntegrityDamage` and the `onDamageAndDurability` hook (974, 995, 2550, 2559, 2625, 2812, 2912) | One path, once per event |

**Duplicated physics that will drift:** [ai.js](public/src/ai.js) re-derives climb slope with different constants (192–199, 1492), roughness damage (279–302), drops with `sqrt(2*135*h)` (325–350) and handling (228, 1584); [track.js](public/src/track.js) `_detectJumps` (429–589) hard-codes gravity 135 and vz cap 20.

**AI has controls humans don't:** `computeAIInput` outputs `lean: ±0.35` ([ai.js:1841](public/src/ai.js#L1841)); every human path forces `lean: 0`.

### 1.2 Stats and parts

- `STAT_BOUNDS` hard-clamps: benchmark Street Car has raw handling 21 against a cap of 17.19; benchmark Lifted Truck has raw torque 22 against 15.5. Further upgrades there are worth nothing.
- HIGH quality multiplies **all** drawbacks by 0.65, eroding intrinsic tradeoffs.
- Diesel (+8 P, +6 T) beats the V8 (+5 P, +3 T) on power *and* torque. Tires, lockers and transfer cases add engine Torque instead of traction or gearing.
- Only the brake modules and the snorkel use simulation hooks; the other ~60 parts are generic stat bags. Hook outputs are not range-checked centrally.
- No LSD, flywheel, spoiler, close-ratio box or boost parts exist.

### 1.3 Determinism and verification

- `hashSimulationState` / `snapshotSimulationState` ([race-sim.js](public/src/race-sim.js)) read fields that **do not exist** (`sector`, `splineIndex`, `breakRngState`, `activeDrivetrain`); real names are `sectorPassed`, `splineIdx`, `rngState`, `drivetrainMode`/`fourWdEngaged`. Divergence there is invisible. The track digest omits structures and water.
- **Live audit never runs.** `ServerInputRecorder` writes 10-element run entries; `decodeInputsRLEStrict` accepts 5. Confirmed by execution: `Malformed RLE entry at index 0`. `auditLiveServerRace` then returns `ok: true, AUDIT_ERROR_PASSED`.
- Snapshots omit power, torque, mass, top speed, handling and brake factors, so after a part breaks on the server the client predicts with a stale vehicle.
- `buildRaceDescriptor` silently substitutes `MAPS[0]` for an unknown map. `computeBuildStats` silently substitutes an SUV for an unknown chassis; `tools/test-power-torque-rebalance.mjs` passes `'car'` (should be `'cars'`) and so benchmarks the wrong vehicle.
- `DNF_REASONS.TIME_LIMIT` is used by the server but not defined.
- The step is called from several places: `stepRaceSimulation`, a separate inline loop in [main.js](public/src/main.js) (~11133) for Practice/World, online prediction, the extrapolator, both server rooms, and balance-sim's engine.

### 1.4 Terrain data

- Heightmaps are 8-bit: 0.17 wu/level (max height 44) to 0.43 (110). At the current ±3 wu slope probe that is 0.03–0.07 of slope noise. The generator also box-blurs heights twice, which would destroy calibrated fixtures.
- Measured centreline grades (±10 wu probe): p99 ranges 0.10–0.61; worst are cinder-bypass 0.86 and hourglass-pass 0.84. Cross slope p90 reaches 0.73 (fang-switchbacks).

### 1.5 Tests as they stand today

| Command | Result at baseline |
|---|---|
| `test-part-plugins`, `test-gamepad-controls`, `test-practice-laps`, `test-race-extras`, `test-open-world`, `test-blue-square-balance`, `test-black-diamond-balance`, `test-power-torque-rebalance` | exit 0 |
| `test-security-audit` | **Fails before any change**: its schema has no `player_saves.job_correct_streak` |
| `test-settlement-integration` | **Fails before any change**: assertion at line 500, `startTournamentSession` returns not-ok. Cause not diagnosed |
| `test-browser-replay`, `test-live-authority`, `test-live-load`, `test-ledger`, `test-digipog-rewards` | Not run |

There is no `npm test`.

### 1.6 Baseline numbers [Fact]

| Benchmark build | lb (limit) | mass clamp in / out | Top mph | 0–60 s | Stop from 160 wu/s | Coast 160→40 |
|---|---|---|---|---|---|---|
| Street Car | 3225 (3600) | 0.70 / 0.70 | 115.7 | 1.90 | 54 wu | 178 wu |
| Rally Compact | 4527 (4550) | 0.98 / 0.98 | 87.7 | 2.80 | 79 wu | 213 wu |
| Trail SUV | 5767 (5900) | 1.25 / 1.25 | 88.6 | 4.20 | 103 wu | 243 wu |
| Lifted Truck | 7775 (7900) | **1.69 / 1.60** | 83.6 | 4.38 | 140 wu | 259 wu |

Blue Square standings: Compact 40, SUV 38, Car 36, Truck 18 (no wins), 6/6 finishes. The max-grade test hits its own 110% ceiling for weak builds but reads 88.6–92% for diesels: more torque currently climbs *less*. In the 3-lap AI run, starter and most SUV builds DNF on diablo-bypass.

---

# 2. Architecture

### 2.1 Shared tick

```
input (normalized, lean dropped)
  └─ stepWorld()  ← the ONE orchestrator: race, practice, world, server, replay, tools
       └─ stepRacerPhysics(racer)                              [physics.js stays the public entry]
            1 input intent + gear/clutch state          driveline.js
            2 sample terrain footprint                  terrain-contact.js   grade, cross, normal, roughness, clearance
            3 normal load from contact state            terrain-contact.js
            4 longitudinal forces (signed sum)          driveline.js
            5 lateral demand, friction ellipse, yaw     tire-model.js
            6 integrate v → swept position              physics.js
            7 contact release / touchdown               terrain-contact.js
            8 damage events → one resolver → hooks      damage-model.js
            9 surface specials, progress, laps          physics.js (existing code kept)
       └─ racer↔racer, boulder, scenery collisions → same damage resolver
       └─ quantizeSimBoundaries → hash
```

New isomorphic modules in `public/src/sim/`: `constants.js`, `materials.js`, `driveline.js`, `tire-model.js`, `terrain-contact.js`, `damage-model.js`, `mech-profile.js`, `jump-predictor.js`. `physics.js` keeps its exports, so call sites don't move. They are extracted in behaviour-preserving steps first, then changed.

**Units:** 1 wu = 1 px; speed wu/s; 2.34375 wu/s = 1 mph displayed; mass 1.0 = 4,600 lb; force = mass × wu/s². Game units, not SI.

### 2.2 Longitudinal model

```
m·dv/dt = F_drive − F_roll − F_aero − F_engineBrake − F_service − F_rear − m·g·sin(grade)

F_drive       = min( T·ratio[gear]·curve(rpm),  P·curveP(rpm)/max(v, v0),  traction limit of driven axle )
F_roll        = c_material · N · sign(v)          (plus water/mud depth term)
F_aero        = k_aero · CdA · v²·sign(v)
F_engineBrake = E · ratio[gear] · rpm · (1 − throttle)     0 when airborne, shifting, or driveline broken
F_service     = FRONT_SERVICE_BRAKE_SCALE(0.5) · legacy reference · frontBrakeFactor     capped by grip
```

Resistive forces can stop a vehicle but never push it backwards. A static-hold test at zero speed replaces today's special cases. Where the maths allows, the existing `GEAR_RATIOS` (torque 1.85/1.48/1.15/0.90/0.65, range 0.28/0.50/0.75/1.02/1.38) is kept so manual shift timing stays familiar.

| Constant [Seed] | Value | Fitted against |
|---|---|---|
| Gravity `g` (grade, camber, flight alike) | 135 wu/s² | J01 flight, P05 hills, existing jumps. Allowed 110–150, one value everywhere |
| Neutral 1st-gear force | 76 | 0–30 mph |
| Neutral power `P` | 4,900 | 0–60 and 82 mph equilibrium |
| Rolling, pavement | 8 per unit mass | coast-down |
| Aero at 192 wu/s | 17.5 | equilibrium (4,900/192 ≈ 8 + 17.5) |
| Engine brake, 1st gear at redline | 30 | P01 coast by gear |
| Peak grip × g: pavement / Dirt Track / dirt / rocks / grass / mud | 1.15 / 0.95 / 0.80 / 0.70 / 0.55 / 0.45 | braking, sweepers, D06, S01–S03 |

Checks by hand: neutral 1st gear clears about a 58% grade; 5th gear only just sustains top speed and bogs on hills; downhill may exceed the rated speed. One honest consequence: a strict power curve cannot reproduce every legacy interval, so I hold 0–60 and top speed and let 60–80 get slower [Hypothesis: 3.7 → ~5 s for a V6 SUV].

**Removed, not left active:** every speed cap in 1.1, the crawl hack, shortfall rollback, throttle-dependent drag, class/lift-scaled camber pull, 0.86/1.08 air gravity, launch thresholds and caps, `maxClimbSlope` as a force rule. One documented outlier guard remains (absolute speed/vz sanity bound) and tests assert that it never triggers in fixtures.

### 2.3 Lateral, steering, traction

- Keep the current exponential slip recovery (it *is* the arcade feel), then limit it by a friction ellipse shared with drive and braking. Handling raises recovery rate and steering response; tires set peak grip per material.
- Yaw rate is multiplied by a ramp from 0 at standstill to 1 at ~25 wu/s [Seed], signed for reverse. Lean is removed from AI input and from physics. Handbrake and drift keep their current kick once moving.
- Cross slope applies `g·sin` equally to every vehicle. No per-class term.

### 2.4 Terrain contact and flight

- A footprint sampler (nine samples over ~9.5 × 5 wu) returns filtered height, grade, cross slope and normal, plus residual roughness and breakover. It has a deadband of at least one height level, so 8-bit quantization is not felt as bumps.
- Each grounded tick integrates ballistically. If the ground falls away by more than suspension droop, contact is lost with the velocity the vehicle already has; otherwise it follows the ground. Pavement and dirt behave identically.
- Airborne: constant `g` and light aero only. No drive, brake, boost, steering thrust or yaw-driven path change.
- Touchdown is swept. `impactSpeed = max(0, −dot(v, n))`.
- `jump-predictor.js` runs the same integrator and replaces the copies in `ai.js` and `_detectJumps`.

### 2.5 Damage taxonomy

| Category | Driven by | Mitigated by |
|---|---|---|
| Scrape / bottom-out | Breakover beyond clearance × speed | Clearance, skid plates |
| Rough traversal | Residual amplitude × speed | Suspension, clearance |
| Abrasion | Distance × material (rocks ≫ dirt; smooth pavement and groove ~0) | Wear armor, tires |
| Landing | Excess of `impactSpeed` over a suspension-set safe speed, squared | Suspension raises the threshold; **impact armor** reduces damage |
| Wall / vehicle / obstacle | Normal impulse | Impact armor |
| Mechanical (drift, boost, lug, redline) | Existing rates, unchanged to start | Wear armor |

Landing [Seed]: safe speed 30 wu/s stock to 50 long-travel, coefficient 0.012. A 10 wu drop costs ~6, a 20 wu drop ~22, a 40 wu drop ~66 unarmored or ~20 at the 70% armor cap. Events carry a cause and an ID, so each is applied once and through the `onDamageAndDurability` hook. Mitigation cap stays at 70%.

### 2.6 "Riding the gap", without rails

Gap behaviour comes from four ordinary rules: (1) the packed floor rolls easily while the mounds are rough; (2) gravity pulls everything equally toward the low line; (3) when the flank is steeper than a vehicle's clearance allows, contact removes the velocity going *into* it and charges damage by that velocity squared; (4) handling gives faster slip recovery, so a skilled driver meets the flank gently. High-clearance trucks climb out; low cars must steer harder and pay for it. This follows the gap-wall notes in your [goals.md](goals.md). Nothing steers the car toward the centre.

### 2.7 Stats and part contracts

- **Soft cap:** linear and identical to today through the middle 60% of each range, then a smooth exponential approach to 1.15 (ceiling never reached) [Seed]. Every upgrade is always worth something. `computeBuildStats` returns raw total, effective value and marginal gain.
- **Meaning:** Power = `P` (sustained speed); Torque = `T` (launch, hills, load); Handling = response and recovery; Lift = clearance. Stars 1–5 remain.
- **Quality:** drawbacks marked `intrinsic` on a part are not softened by HIGH quality. Broken parts keep weight and drawbacks (already true) and lose mechanical benefits.
- **`mech` block (new, optional, plain data) in part modules**, merged by `computeMechProfile(build)`: torque curve low/mid/high, parasitic loss, engine-brake scale, shift time, ratio scale, material grip, driveline bind, suspension travel/damping, clearance, skid, CdA. Each field has a declared range, stacking rule and validator. Data rather than code, so it can be hashed, shown in tooltips and edited in Garage Studio.
- Existing hooks keep working, run after `mech` in the current priority → slot → part ID order, and have their outputs clamped and checked for finite values.
- Chassis identity comes only from physical properties: weight range, CdA, clearance, wheelbase, yaw inertia. No `if (truck)` in physics or AI.

### 2.8 Versions and authority

- `SIM_PROTOCOL_VERSION` 4 → 5, plus `SIM_COMPAT_HASH` = physics revision + constants + parts catalog/`mech`/hook sources + track digest (heights, surface, mud, scenery, structures, water). It is stored in descriptors, sessions and replays.
- Mismatch means reject with the existing `VERSION_MISMATCH`: no payout, no damage charged, never re-scored under new rules. Stored v4 replays are marked unplayable on v5. The existing settlement receipts keep preventing double awards.
- The server keeps computing results from inputs. Checkpoint reconciliation (position ≤2.5, velocity ≤6, integrity ≤2.5) is narrowed to position/velocity once v5 cross-browser drift has been measured; gates, laps, integrity and build are never taken from the client.

### 2.9 How each request is handled

| Request | Where |
|---|---|
| Power → sustained speed; Torque → hills and load | 2.2, Phase 2 |
| Front brakes cut 50%, engine braking, longer coasting | 2.2, Phase 3 |
| No turning in place; deliberate reverse | 2.3, Phase 3 |
| Geometry separate from material; rocks harsher | 2.4–2.5, Phase 4 |
| Surfing gaps | 2.6, Phase 4 |
| Real falls; big drops hurt unless armored | 2.4–2.5, Phase 5 |
| Soft caps, specialized parts, chassis roles | 2.7, Phases 6–7 |
| Test map, verification | Section 3, 2.8, Phases 1 and 8 |

---

# 3. Proving Ground design

**Map:** `proving-ground`, version 1, 3072 × 3072 wu (same size as abyss-marathon, so renderer and memory are already proven), max height 96, one lap ≈ 10,600 wu.

**Registry:** new `public/src/dev-maps.js` exporting `DEV_MAPS`, deliberately **separate from `MAPS`**. Settlement, matchmaking, leaderboards, trophies and par times all resolve through `MAPS`, so the map is unknown to every reward path by construction.

### 3.1 Layout

```
        x=64      320                                              2560 2624      3008
 y=64   ┌──────────────────────────────────────────────────────────────────────────┐
        │ NW  ►► A: P01 long straight, start/finish, boost (X01) ► y=160, 2340 wu ►►│
 y=230  │ ▲   ═══ pit strip ═══                                                  ▼ │
 y=352  │ I   ┌──────────── interior test cells (walled) ──────────────┐   B: P03  │
        │ P04 │ L01 P05a paved grades 5/15/30   L02 P05b 45/60 + P06   │  hairpins │
        │ fast│ L03 P06 dirt twin               L04 D01 │ R03          │  90s, S   │
        │ bend│ L05 D02 soft gap                L06 D03 deep gap        │  chicane  │
 y=1300 │ ▲   │ L07-08 D04 linked gaps          L09 D05 mounds          │     ▼     │
        │ H   │ L10 R01 moguls (paved│dirt)     L11 R02 noise dirt      │ y=1500    │
        │ S01 │ L12 R02 noise paved twin        L13 R04 cross slope     │  C: Dirt  │
        │ S02 │ L14 R05 bowls/dips              L15 J01 ramps paved     │  Track    │
        │ S03 │ L16 J01 ramps dirt twin         L17 J02 crests │ J04     │  groove ∥ │
        │ S04 │ L18 J03 drops, true gap         L19-20 P02 bends        │  mounds   │
 y=2464 │ ▲   │ L21-22 D06 loose dirt + corners                         │  (D05)    │
        │     │ pads: P04 banked/flat/reverse arcs │ X02 │ X03 │ X04     │     ▼     │
 y=2720 │     └─────────────────────────────────────────────────────────┘           │
        │ ◄◄ G: jumps/drops, flat bypass (J01 J03) ◄◄ F: rocks, moguls, noise ◄◄    │
 y=3008 └──────────────────────────────────────────────────────────────────────────┘
```

Interior lanes are 2240 wu long, 96 wu pitch, 60 wu wide; lane `Ln` is centred on `y = 400 + 96(n−1)`. Cells are walled off from the lap and reached only by the dev teleport.

### 3.2 Fixtures

| ID | Geometry and surface |
|---|---|
| P01 | 2340 wu dead flat pavement, 80 wide |
| P02 | Sine bends, amplitude 50 / wavelength 700, then R=600 sweeper |
| P03 | 90° R40, two hairpins R40, chicane, S; rises gently |
| P04 | Three 90° arcs R=180: +12° bank, flat, −6° reverse camber; also lap sector I |
| P05 | Up / 60 wu plateau / down at 5, 15, 30, 45, 60%; rises 15, 36, 54, 63, 60 wu |
| P06 | Abrupt 0→15, 0→30, 30→0%, each beside a 40 wu filleted twin; paved and dirt |
| D01 | Flat packed Dirt Track, 1080 wu |
| D02 / D03 | Same sine centreline; groove 22 wu wide, walls 4 wu / 12 wu high |
| D04 | Three linked gaps with alternating radii 120/90/70 |
| D05 | Straight mounds beside C's groove, 8 wu high, 60–140 wu spacing; ~12% shorter than the groove [Seed] |
| D06 | Loose dirt, flat 900 wu, then corners R=60/100 |
| R01 | Washboard 1.5 wu / 18 wu and moguls 4 wu / 45 wu; paved and dirt halves |
| R02 | Seeded band-limited noise 0.8 / 2 / 4 wu, seed `0x5EED01`; dirt and paved twins |
| R03 | Rocks: 400 wu flat baseline, then the R02 medium recipe |
| R04 | Cross slope 5, 10, 20, 30% |
| R05 | Bowls radius 60–120, dips 6–14 wu |
| J01 | Straight ramps 10/20/30% with clean edge, flat landing; paved and dirt |
| J02 | Convex crests R=200/400/800 on pavement, Dirt Track, dirt |
| J03 | Drops of 5/10/20/40 wu and a 60 wu true gap, each with a flat bypass |
| J04 | One ramp, landings at −20%, 0, +20% |
| S01–S05 | Grass; mud; water 0→6 wu deep; hard transitions; wet = P01/P04/D01 with rain on |
| X01–X04 | Boost pad, start/finish, pit; walls/obstacles/out-of-bounds; load and trailer pad; flat and 10/25% low-speed pads |

Lap flow: straight → hairpins → **groove or mounds** → rocks → **jumps or bypass** → mixed surfaces → fast bend. Both choices reuse the existing `branches[]` entry/exit format, so AI, minimap and progress work unchanged. The mandatory line contains no unavoidable jump, grade above 30% or deep water.

### 3.3 Assets, generator, APIs

- `tools/generate-proving-ground.mjs` writes `public/assets/dev-maps/proving-ground-{map,surface,height,mud,scenery,preview}.png`. Analytic recipes are stamped **without blur**. It shares surface colours and helpers with `generate-assets.mjs`.
- **16-bit heights:** `heightEncoding: 'rg16'` stores the high byte in R and the low byte in G (0.0015 wu steps). One shared `public/src/height-codec.js` replaces the copied `data[i*4] * maxHeight/255` in [assets.js](public/src/assets.js), [track-loader.mjs](server/track-loader.mjs), balance-sim, map-editor and the two balance tests. Existing maps have no flag and decode byte-identically.
- Runtime uses the ordinary `Track` class, `getHeightAt`, `getSurfaceAt`, start grid, pit and branch code.
- `public/src/dev/proving-ground-sectors.js` holds the manifest with every field the spec lists (pose, speed, gear, gates, surfaces, recipe/seed, inputs, weather, metrics, expected trend, timeout, recovery).

### 3.4 Access, timing, reset

- Dev-console commands `PROVING [sector]`, `PGRESET`, `PGOVERLAY`. The console is already teacher-gated. It starts a Practice session, which has no race session, settlement or payout.
- `startTimeTrialSession`, tournaments, contests and online rooms reject the map ID. Removing the `MAPS[0]` fallback makes that an explicit error. A negative test covers each route.
- Debug overlay on the canvas, off by default: speed, gear, contact, grade, roughness, slip, force components, clearance, last damage cause.

### 3.5 Old vs new comparison

The baseline is recorded from commit `c89c504` in a temporary git worktree, with the same map files, manifest and inputs, into `tools/physics-lab/baselines/c89c504.json`. This avoids keeping a second live physics implementation. Results record map version and digest; changing a fixture requires a new version and a re-run baseline. Paired lanes share one recipe function, and a test asserts their heights are identical.

---

# 4. Phases

**Sequence change from the spec:** verification repairs move up into Phase 0, because hash evidence is worthless while the hash skips fields. The rest follows the spec's order. Every phase ends with tests green, a before/after table, and a stop for your review at the checkpoints in section 7.

### Phase 0 — Baseline and verification repairs
1. `race-sim.js`: hash and snapshot real field names; add contact, gear, timers and RNG state; add structures and water to the digest. Test: mutate each field, hash must change.
2. One shared RLE codec for `ServerInputRecorder` and the decoder; audit in log-only mode (D3). Define `DNF_REASONS.TIME_LIMIT`.
3. Snapshot carries vehicle spec after a break (a spec revision number plus values only when changed).
4. Unknown chassis/map becomes an error in race and tool paths; player save loading keeps its safe default. Fix `'car'` → `'cars'`.
5. Repair the stale test schema; diagnose the settlement failure and report it if it is a real bug.
6. Add `npm run test:physics`. Record baseline: tick cost, replay hashes, the 1.6 table, all 18 maps.

**Accept:** no driving change (per-tick positions identical to `c89c504` on fixed inputs); baseline JSON stored; numeric targets in section 5 frozen.

### Phase 1 — Proving Ground and runner
1. `height-codec.js` with byte-identity test on all 18 maps.
2. Generator, `dev-maps.js`, sector manifest, geometry assertions (grades ±0.5%, twins identical).
3. `tools/physics-lab/run.mjs` and scenario drivers, reusing the synthetic-track and dyno helpers in `tools/test-power-torque-rebalance.mjs`.
4. Dev-console access, reset, overlay; balance-sim map list.
5. Run legacy physics on every fixture.

**Accept:** all 29 fixtures load and run; full lap completes under legacy physics or failures are documented; every reward route rejects the map.

### Phase 2 — Force model, mass, power, torque
1. Extract `sim/constants.js`, `materials.js`, `driveline.js` with unchanged output (hash-equal), then switch to the signed sum.
2. `applyBuildToSpec` ([config.js](public/src/config.js)): real mass (sanity bounds 0.2–5 only), `P`, `T`, CdA; rated speed becomes the solved equilibrium. Overweight reduces clearance and handling, and no longer multiplies mass.
3. Delete the speed caps, crawl and rollback code.
4. `tools/physics-lab/fit.mjs` solves the seeds against frozen targets.

**Accept:** P01, P05, mass and power/torque sweeps in section 5; protocol version set to 5.

### Phase 3 — Gears, brakes, coasting, steering, traction
1. Engine braking; clutch state from `shiftCooldown`; auto holds gear on descents. Over-rev is drag plus existing wear, never a speed clamp.
2. `FRONT_SERVICE_BRAKE_SCALE = 0.5` in one place; catalog brake factors untouched. Rear, handbrake, boost and engine braking are not scaled.
3. Auto reverse: speed under 3 wu/s and brake held 0.25 s [Seed], or a fresh press at rest. Manual R unchanged.
4. `tire-model.js`: friction ellipse, yaw ramp, static hold. Remove lean.
5. Minimum AI update so races remain runnable: brake distance from the shared force model.

**Accept:** P01–P04, X04, D06.

### Phase 4 — Terrain, clearance, damage, gaps
1. `terrain-contact.js` sampler used by forces, AI and damage. Retire the surface-gated wear block, incline-ledge and berm blocks.
2. `damage-model.js`; route **all** integrity writes through it, including racer, boulder, scenery and trailer collisions.
3. Flank contact and gap behaviour; tune D02–D05.

**Accept:** paired-surface tests, rocks vs dirt, gap skill; a source check finds no integrity writes outside the resolver, pit repair and sync.

### Phase 5 — Contact, flight, landing
1. Ballistic release, droop, swept touchdown, landing damage. `jump-predictor.js` replaces both copies.
2. Survey airtime and landing spots on all 18 maps before and after; any map that newly throws cars out of bounds is reported under D4.
3. Check camera, shadow, audio and rumble, which read `airborne`, `z`, `groundZ`, `vz`.

**Accept:** J01–J04; energy check; no tunnelling at 400 wu/s.

### Phase 6 — Soft caps, quality, weight, chassis
Soft-cap curve, `intrinsic` drawbacks, chassis physical properties, raw/effective/marginal reporting, template legality check. **Accept:** monotone and smooth curves; positive marginal value at the extremes of all legal builds; midrange unchanged.

### Phase 7 — Part specialization
`mech-profile.js` with validators, hook range checks, Garage Studio round-trip, then parts one category at a time:

| Part | Becomes |
|---|---|
| Diesel / V8 / light & medium engines | Huge low-RPM pull, low ceiling, strong engine braking / broad upper power / lighter, balanced |
| Turbo / supercharger / intake | Upper RPM with lag / low-mid with parasitic loss / small top-end gain |
| Transmission low / med / high / OD | Ratio spread and shift time, not raw Torque/Power; OD = long coast, weak pull |
| Transfer case / lockers / AWD / FWD / RWD | Low range / traction with pavement bind / loose grip with loss / stability / rotation |
| Tires 28–40 | Grip per material, rolling resistance, effective gearing, clearance; no free Torque |
| Suspension types, long arms, sway bars | Travel, damping, landing threshold; sway bars trade travel for response |
| Skid plate, sliders / cage, armor, stinger | Scrape protection / impact armor plus weight |
| Brakes, steering | Existing factors, independent front/rear / response and slow-speed angle |
| Trailers, cargo | Mass, rolling, aero; X03 runs through Practice because races strip them |

LSD, flywheel, spoiler, close-ratio and boost parts don't exist: deferred, since adding products is an economy change. **Accept:** each part's one-swap test moves its intended metric and shows its drawback; no part is better on everything at equal cost.

### Phase 8 — AI, verification, UI, tools, docs
1. One `stepWorld()` replaces the inline loop in `main.js` and balance-sim's copy.
2. `ai.js`: replace duplicated physics and fixed terrain-affinity bonuses with shared predictors; gear choice, descents, recovery. No speed, grip or damage help.
3. Compatibility hash across descriptor, session, replay, online hello; mismatch handling including in-flight tournament rounds.
4. Additive `physics_version` migration (D1): `db/init.sql`, `db/migrate-*.js`, both `MAP_PAR_TIMES` copies regenerated from measured laps.
5. `canvas-ui.js` garage stats and tooltips from the real profile; `hud.js`, `audio.js`, Garage Studio, balance-sim; `MECHANICS.md`, AGENTS.md (its 20 Hz snapshot note is stale; code sends 60 Hz), new proving-ground and tuning guide.

**Accept:** client/server/headless hash agreement; garage top speed within 2% of the P01 measurement.

### Phase 9 — Balance and playtest
Full matrix, outlier and dominance analysis, AI retune, human sessions (keyboard, gamepad, touch). Human results come from you or your students; I will report them as pending until then.

### Phase 10 — Rollout readiness
Smoke checklist, server+client released together, rollback notes, final report, removal of abandoned paths. No deployment by me.

---

# 5. Testing and tuning

### Commands (new unless noted)
```
npm run test:physics                                  # invariants + geometry + hash coverage
node tools/physics-lab/run.mjs --all --format json,csv
node tools/physics-lab/run.mjs --sector P05 --build trail_suv --quality HIGH --seed 7 --driver scripted
node tools/physics-lab/compare.mjs baselines/c89c504.json <run>
node tools/physics-lab/matrix.mjs                      # builds × sectors × seeds, dominance report
node tools/test-blue-square-balance.mjs                # existing; also black-diamond
```

**Builds:** starter; four chassis × LOW/STANDARD/HIGH (existing premade templates); all 8 AI templates; 4 benchmark templates; 5 reference racers (pavement Car, gap Car, technical Compact, hill SUV, momentum Truck); 4 cross-role builds (lifted Car, street SUV, nimble Truck, torque Compact); deliberately poor builds; broken parts; synthetic one-variable sweeps (test only). **Seeds:** 1, 7, 42, 1337, 90210. **Drivers:** `scripted`, `centerline`, `perturbed` (offset/heading error), `raceAI`; benchmark drivers are separate from race AI.

**Metrics:** sector and lap time, stop/coast/accel distance and time, hill speed, rollback, gear/RPM, slip, forces, contact, flight, normal impact, damage by category, DNF reason, weights, raw and effective stats. Medians and spread.

### Assertions (targets frozen at the end of Phase 0)

| Spec scenario | Provisional target |
|---|---|
| Power, P01 | +20% `P`: equilibrium +5–9%; no cap active (guard counter 0) |
| Torque, P05 | +20% `T`: higher crawl grade and launch, flat top speed within 1%; underpowered builds stall or roll back |
| Mass, P01/P05/X03 | +20% mass: 0–30 time +12–25%; 2945 lb and 7900 lb never collapse to the same value |
| Pace kept | Neutral 0–60 and top speed within ±10% of baseline; existing-map laps within ±12% median |
| Coast by gear | Deceleration strictly 1 > 2 > 3 > 4 > 5; top-gear coast 1.8–3× legacy distance; zero when airborne or decoupled |
| Front brake | Component is 0.500 ± 0.001 of legacy; rear 1.000. Stopping distance [Hypothesis] 1.5–1.9×, reported not forced |
| X04 | 10 s of steer/lean/handbrake at rest: heading change < 1e-6 rad; reverse arcs correctly signed |
| P05/P06 | Abrupt break damage ≥ 3× the filleted twin for low clearance; smooth 30% grade ~0; lift and slowing both reduce it |
| R03 vs D06 | Same recipe: rock wear ≥ 2.5× dirt |
| D02–D04 | +1 handling star: less slip, faster, less damage; perturbed line costs time; zero centering force with steer 0 on flat floor |
| D05, R01–R04 | Gap car and hill SUV each prefer their own route; difference ≤ 5% of sector time; both finish |
| J01, J02 | Flight within 2% of closed form; paved = dirt within 1e-6; inputs in air change nothing |
| J03, J04 | Damage rises with drop; downslope < flat < uphill; armor lowers it at maximum lift; path unchanged by armor; one event per landing |
| S01–S05 | No per-tick speed jump above the force budget at a boundary |
| X01–X03 | No airborne boost/pit; existing hazards, trailers and DNFs pass |
| Soft caps, parts | Monotone, positive marginal, deterministic for any install order |
| Full lap | All legal reference builds finish; spread between matched-budget chassis ≤ 8%; no build wins more than half the sectors |
| Verification | Same seed and inputs: Node hash identical on repeat; browser vs Node within measured tolerance; payouts exactly once |
| Cost | Median tick ≤ 1.5× baseline; snapshot size ≤ +10% |

**Tuning order:** lock invariants → fit globals (`fit.mjs`) → materials, suspension, damage → gaps and route lengths → stats and parts → AI → humans. One variable at a time; fixtures are never edited to make a result pass. No regression is fixed with a class bonus.

**Loophole probes:** armor stacking past the cap, overweight builds, reverse racing, boost over crests, gear-dump braking, broken-part exploits, wall-riding in gaps, shortcutting checkpoints in the air.

---

# 6. Risks

| Risk | Mitigation | Rollback |
|---|---|---|
| Uncapped launches overshoot existing maps | Footprint filtering, 18-map survey in Phase 5, tune the single `g`, then D4 | Revert Phase 5; contact is isolated in one module |
| Weak builds can't climb steep mandatory sections (cinder-bypass 0.86 peak) | Per-map climb check including momentum; tune torque floor | Adjust constants; D4 if geometry is at fault |
| 8-bit noise causes chatter or damage | Deadband, droop, hysteresis; noise-only fixture must give zero damage | Sampler parameters |
| Halved brakes feel unsafe | Engine braking and longer, smoother AI brake zones; playtest checkpoint | One constant, but the 50% is your requirement |
| Cross-browser floating-point drift | Per-tick quantization (exists), avoid `Math.exp/sin` in contact decisions, measure Chrome/Firefox/Safari | Keep v4-era tolerances |
| Audit repair rejects honest players | Log-only first (D3) | Disable enforcement |
| Rollout with races in flight | Reject cleanly, no damage or payout; ship server and client together | Redeploy previous commit; v5 sessions then reject as mismatched |
| Leaderboard migration | Additive column, archived rows; old code ignores it | Leave the column in place |
| Owned builds change character | Midrange preserved; IDs, saves and prices untouched; release note | Part data reverts independently |
| Performance (9 height samples × racers × 60 Hz) | Budget test, reuse samples within a tick | Reduce to 5 samples |
| Two physics versions in parallel | Baseline lives in a worktree only | — |

**Unresolved / unknown:** cause of the settlement test failure; results of tests not yet run; tick cost; actual browser drift; whether `g = 135` suits both hills and jumps. Each phase is its own commit series (if authorized), so reverting means reverting that range and restoring the matching protocol version.

---

# 7. Implementation checklist

| Phase | Depends on | Relative effort | Stop for you |
|---|---|---|---|
| 0 Baseline, verification repairs | — | M | **Checkpoint 1:** baseline and frozen targets |
| 1 Proving Ground, runner | 0 | L | |
| 2 Forces, mass, power, torque | 1 | L | |
| 3 Gears, brakes, steering | 2 | L | **Checkpoint 2:** drive it; is it still Full Send? |
| 4 Terrain, damage, gaps | 3 | L | |
| 5 Flight, landing | 4 | M | **Checkpoint 3:** map survey, D4 decisions |
| 6 Soft caps, chassis | 5 | M | |
| 7 Parts | 6 | L | |
| 8 AI, versions, UI, docs | 2–7 | XL | **Checkpoint 4:** migration and audit enforcement |
| 9 Balance, playtest | 8 | L | Human playtests |
| 10 Readiness | 9 | S | Deployment is your call |

### Definition-of-done traceability (spec §14)

| Item | Delivered by |
|---|---|
| Audit and baseline | Section 1, Phase 0 |
| Versioned Proving Ground | Section 3, Phase 1 |
| Signed force model | 2.2, Phase 2 |
| Engine braking, 50% front, reverse, no pivot | 2.2–2.3, Phase 3 |
| Geometry vs material, gaps | 2.4–2.6, Phase 4 |
| Ballistics and landing | 2.4–2.5, Phase 5 |
| Soft caps and parts | 2.7, Phases 6–7 |
| Chassis strengths | Phases 6–9 |
| AI, UI, tools, docs, versioning | 2.8, Phase 8 |
| Final measured report | Phases 9–10 |

---

## Verification (end to end)

1. `npm run test:physics`, then every existing `tools/test-*.mjs`; the two pre-existing failures must be fixed or explained.
2. `run.mjs --all` twice: identical hashes. `compare.mjs` against `c89c504`: every assertion in section 5 reported pass/fail.
3. Copy the database first, then run `npm run init-db && npm run migrate` twice on the **copy** to prove the migration is repeatable.
4. `npm start`: drive the Proving Ground from the dev console with the overlay on; then Practice, Time Trial, a tournament round, a contest, the open world, split-screen and an online race, with manual and automatic, on keyboard and gamepad.
5. Compare browser, live server and replay for the same race; confirm one payout, that an old-version result is rejected, and that the Proving Ground is refused by every reward route.
6. Compare the garage's displayed top speed, weight and armor with fixture measurements.
