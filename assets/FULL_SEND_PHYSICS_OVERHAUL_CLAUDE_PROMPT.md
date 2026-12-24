# Claude Code Prompt — Full Send Physics and Vehicle Balance Overhaul

## Role, mode, and objective

You are the senior gameplay physics engineer, systems designer, and technical lead for **Full Send**, an arcade rallycross/off-road racer with a parts-driven garage, multiple drivetrains, manual and automatic transmissions, boost/drift controls, heightmapped tracks, vehicle damage, AI, and online race verification.

Start in **planning mode**. Audit the checked-out repository, produce a concrete implementation plan grounded in the actual files and APIs, then execute the plan in phases when authorized. Do not make production changes during the initial planning pass. Do not assume a proposed filename, API, constant, or part exists simply because it appears in this prompt. Verify the current code and adapt the plan accordingly. If the current branch already has changes addressing a requirement, retain and integrate them rather than duplicating them. Preserve unrelated working-tree changes. Do not deploy, push, run destructive database migrations, or alter live rewards without explicit authorization.

## 1. Product vision and non-negotiable goals

Replace the accumulated arcade physics exceptions with one coherent, lightweight, simulation-inspired model. Full Send must remain an accessible, responsive arcade game, not a full engineering simulator. The intent is to make its existing racing, engineering, and terrain decisions more meaningful:

- Power has an obvious effect on sustained speed and higher-speed acceleration. Torque has an obvious effect on low-speed pulling, hills, heavy vehicles, towing, and rough terrain. These are related physical capabilities, not interchangeable bonuses.
- Cars, compacts, SUVs, and trucks should have different natural routes to victory, with no arbitrary class-specific track permissions or rigid build locks.
- All chassis remain useful and can finish a reasonably balanced race with sensible legal builds. No single build should dominate every terrain and every driving situation.
- A light, low-lift, well-handling car can ride the gap through canyon terrain and Dirt Track grooves faster than a lifted vehicle that brute-forces the mounds. High handling and skilled control make this possible; low clearance punishes mistakes.
- Steep grades demand wheel torque and traction. Uneven ground and abrupt transitions create clearance/suspension challenges and damage. Rocks are more punishing than ordinary dirt. Terrain geometry matters even on pavement or packed dirt.
- Ground contact and flight are physically consistent. Vehicles can leave the ground on all materials; no pavement sticking, automatic dirt launch, arbitrary input-dependent gravity, or airborne wheel thrust. Fall/landing damage responds to impact armor.
- True manual-transmission engine braking, realistic coasting, front service-brake contribution reduced by exactly 50%, and no steering rotation in place from player inputs.
- Hard-clamped upgrade stats should become useful diminishing returns with appropriate safety bounds. Weight, quality and wear must remain meaningful, and a perfect-quality part must not erase inherent tradeoffs.
- Use specialized part effects through the existing part plugin system rather than growing a collection of unrelated conditionals in the core physics engine. Preserve modular parts, recognizable part roles, and build customization.
- Deliver a deterministic **Full Send Proving Ground** (working title) — a complete raceable mixed-terrain map and suite of repeatable benchmark sectors. Design it to expose weaknesses of the physics and balance changes, not merely look good.
- Preserve the familiar game feel, Mode 7 presentation, boosting, drifting, existing control schemes, drivetrain selection, parts/damage loop, multiplayer and verification where compatible. Do not introduce complexity that demands real-world driving knowledge from a casual player.

### Scope boundaries

Do not convert the game to a full rigid-body four-wheel simulation, replace the renderer, rewrite the whole repository, redesign progression/economy, invent new rewards, or force changes to persistent inventory or existing part IDs unless explicitly justified. Use an aggregate tire/contact/suspension model with approximate wheelbase/clearance geometry if appropriate. Separate playfeel tuning from physics correctness. Keep existing gameplay systems functioning or document a specific justified migration.

Existing world coordinates, height units, speeds, timestep, and MPH conversion may not be SI units. Choose a consistent effective unit system and calibrate it against existing gameplay. Do not blindly insert real-world constants such as 9.81 into incompatible game units. The goal is internally consistent behavior, meaningful relative scaling, and predictable results.

## 2. Phase 0 — Reconnaissance and baseline report (before editing)

Read repository instructions, package scripts, tests, relevant documentation, and the actual active branch. Build a source-of-truth dependency map. Starting points from an earlier repository review (verify current paths and names):

- `MECHANICS.md`: documented behavior, intended constraints, vehicle roles, surfaces, gear system, part hook contracts, and balance/development tools.
- `public/src/physics.js`: racer state, `step`/update path, longitudinal and lateral forces, gearing, mass, boost/drift, terrain slope sampling, contact/flying/landing, integrity damage, trailers, collisions and obstacle handling. Locate actual exported simulation entry points.
- `public/src/config.js`: vehicle presets, `applyBuildToSpec`, gear ratios, `SURFACE_PHYSICS`, coordinate conversion, terrain and tuning constants.
- `public/src/parts-data.js`: chassis definitions, quality, `STAT_NORM_CONFIG`, `STAT_BOUNDS`, `computeBuildStats`, armor, broken parts, cargo mass, star ratings, part hook invocation.
- Part registry, part-hook implementation, per-part modules, catalog data/manifest, template definitions, `public/data/vehicle-templates.json` if present, and any editor/garage tooling.
- Track representation, heightmap/material-map generation and loading, interpolation, `getHeightAt`, `getSlopeAlong`, jump detection, surface enums, checkpoints, lap validation, route/track editing and rendering. Locate the actual map assets and procedural generation tooling.
- Race controllers, AI planner, AI drive/shift strategies, jump prediction, track metadata, replay recording/playback, race verification/server authority, player state replication, input cadence and fixed simulation ticks.
- Existing balance simulator/headless testing, garage studio, in-race telemetry, controls (keyboard, gamepad, touch, tilt), UI speed/gear/stat estimates, serialization, networking protocols and tests.

Produce a concise audit referencing exact paths, function names and line ranges or symbols. Identify where multiple mechanisms apply the same force or resistance, where simulation state is duplicated, and what must change together. Confirm these known observations or correct them:

1. Power/torque currently enter speed-blended wheel output, rated top speed, and acceleration separately; acceleration may clamp negative net drive force to zero, with hill debt/rollback and downhill acceleration handled in other branches.
2. Weight is normalized/clamped early (prior review of `applyBuildToSpec` showed a factor roughly 0.65–1.60 based on a 4,600-lb reference). This can compress differences at both ends and potentially double-count overweight penalties.
3. Linear raw-to-normalized stat conversion hard-clamps at cap; armor has separate hard caps. Existing quality scales positive and negative modifiers differently. Broken parts keep weight and negatives while losing positives.
4. Dirt and Dirt Track are distinct surface types; the latter was configured as fast packed dirt with zero nominal wear. Canyon dirt includes groove versus mound logic and different camber scaling; surface-based branches can exempt rough packed dirt or paved terrain from appropriate clearance damage.
5. Steering had a minimum speed multiplier around 0.42 and lean applied additional yaw; hence stationary rotation.
6. Service brake was front-brake driven; rear brake/handbrake primarily induced drift/scrub. Automatic low-speed reverse shares the brake control.
7. Current launch logic used surface-specific speed/drop thresholds, capped upward velocity, ground height snapping, and input-dependent gravity while airborne; airborne brake altered drag and steering altered heading. High-lift vehicles could bypass the landing-damage branch. A jump predictor may duplicate gravity/launch assumptions separately.
8. `MECHANICS.md` references the existing plugin-enabled parts and development tools; preserve those contracts where practical. Confirm actual compiler/hooks executed in both client and authoritative sim.

### Baseline instrumentation and results

Before tuning or replacing anything, run the current automated test suite and build the initial benchmark fixtures described in Phase 1 (or an equivalent subset that runs the existing model). Record the active commit, config, timestep, seed, exact command, build IDs and quality, inputs, map/sector parameters, and results. Baseline examples:

- Four chassis, standard-quality legal reference builds and starter/economy builds; add existing AI variants, representative maximum legal builds, and stock/legacy builds.
- Flat pavement launch and rolling acceleration, sustainable speed, stopping distance/time, coast-down time/distance; hills at several grades; damage on noise/rocks; groove line deviation/sector times; takeoff/landing velocities, flight duration and distance; reverse; gear selection; boost; skid/turn radius.
- Log whether caps are binding and why. Measure CPU/tick costs and deterministic replay hashes.
- Baseline race times on existing circuits; document known AI limitations independently of physics. Keep fixed input and scripted driver results separate from AI results or human skill.

Deliverables: a baseline report (including known failures before changes), module/data-flow sketch, risk register, proposed file list, test architecture, staged plan and rollback plan. Identify any decisions that materially change game rules or data format and ask the owner only where needed. Do not block on arbitrary tuning questions that can be measured.

## 3. Phase 1 — Build the Full Send Proving Ground and benchmark suite

### 3.1 Purpose and structure

Design and implement one reproducible map in the existing track pipeline, usable by both the game renderer and headless simulation. It must include all supported material/surface types plus a comprehensive range of terrain geometries and practical racing challenges. Inspect actual surface enum and add coverage for any not listed below. Do not create a separate fake physics implementation for testing. This map is a development/training/garage test facility (working title), with no extra progression rewards or unintended access to real ranked contests. Keep it selectable in a developer/test context unless the owner explicitly wants it public.

Provide two complementary ways to use it:

1. **Instrumented test sectors:** isolated repeatable lanes or sectors, start/finish gates, standardized spawn positions/headings, controlled entry speeds, optional reset to sector start, standardized weather, seed, and timing. Trials can be run independently without damage or speed carryover from previous tests. Run through the same simulation as the game.
2. **Integrated balanced lap:** a continuous route that naturally includes fast pavement, a technical corner complex, Dirt Track/grooves, hills, rough terrain, transitions and jumps. Provide route choices with comparable intended costs but different mechanical demands. Use normal checkpoints/lap validation; no free shortcuts, impossible mandatory jumps, or class-specific gates. Provide accessible alternative routes and ensure standard-quality legal builds of all four chassis can finish.

Define explicit sector boundaries and identifiers shared by the generator, renderer, test runner, timing/telemetry, and map preview. A benchmark can be a spur off the loop, a parallel lane, or a test-only spawn in an isolated portion of the same map; not every hazard has to be a compulsory race segment. Provide sufficient safe run-off, visible course markers, merge distances, and space for multi-vehicle racing.

### 3.2 Conceptual map design (adapt to actual world scale)

Suggested clockwise lap flow, not a requirement to use a specific map image size or shape:

```text
                           [A: LONG PAVED STRAIGHT / BRAKE ZONE]
                   +--------------------------------------------------+
                   |                                                  |
        [PITS / START]                                      [B: HAIRPIN + S-CURVES]
                   ^                                                  |
                   |                                                  v
          [I: FINAL FAST BEND]                           [C: DIRT TRACK APPROACH]
                   ^                                                  |
                   |                                 +-- SOFT GAP -- DEEP GAP --+
                   |                                 |  precise, winding groove |
                   |                                 |                           |
           [H: TRANSITIONS] <--- [G: JUMPS / DROPS] <--+--- HILLS / ROUGH MOUNDS --+
             gravel / mud          safe bypasses          direct off-road route
                   ^                         ^                   |
                   |                         +---- [F: ROCKS / MOGULS / NOISE]
                   +---------------------------------------------+

 Side test lanes: flat timed/coast runs, parallel incline ladder, camber and
 steering pad, calibrated noisy bands, controlled drops and ramp landings,
 grass/mud/water, wall/obstacle, boost/pit and recovery validation.
```

Create a concrete top-down layout, dimensions in verified game units, sector manifest, route lengths/elevation gains, clearance widths, grade profiles, material legend and a diagram/preview. If the race lap uses parallel route sections, choose gates/checkpoints so valid alternate routes rejoin without invalidating lap counts; don't allow sector resets or alternate gates to create race exploits.

### 3.3 Required sector/fixture inventory

All material transitions should be clear in the actual renderer. For each fixture, specify surface, height function or heightmap recipe, entry/exit geometry, length/width, target range, markers, start/finish state, metrics, expected build differences, and whether it is a mandatory lap feature, optional route, or benchmark pad.

| ID | Sector or fixture | Construction and purpose | Key metrics / intended distinction |
|---|---|---|---|
| P01 | Long flat pavement straight | Flat section long enough for the fastest tuned legal build to approach sustained speed; marked launch, rolling-acceleration, terminal-speed, brake and coast runs. Parallel/wide for passing. | Power, power-to-weight, gear/redline behavior; acceleration, terminal speed, stopping and coast-down. Car advantage at speed, not guaranteed launch domination. |
| P02 | Gentle bends and high-speed sweeper | Smooth, consistent-radius bends, both directions if possible. | Sustainable corner speed, steering response, slip and grip; handling matters without invisible steering assistance. |
| P03 | Sharp turns / hairpins | Tight low-speed 90° corners, 180° hairpins, hairpin exit, chicane and S-curves. Well-defined widths; comparable left/right turns. | Time, turning radius, overshoot, lateral slip, recovery, braking, torque out of corners; compact agility. |
| P04 | Banked vs unbanked corner | Matched radii and materials; gradual bank, reverse camber and optional adverse cross-slope calibration lane. | Lateral gravity/traction effects; no double-counted camber; graded steering skill. |
| P05 | Paved grade ladder | Mild, moderate, steep steady ascent/descent with constant grade, smooth transitions, enough length for sustained climb and engine-braking runs. Include repeatable hill starts from rest and in-motion entries. | Torque-to-weight, appropriate gear, traction, rollback, downhill coasting and engine braking. |
| P06 | Sharp grade transitions | Flat-to-steep ramps, convex crests, abrupt but traversable breakovers, directional drops, with paired smooth-grade controls. Include pavement and dirt versions of same geometry. | Low-lift clearance damage, speed sensitivity, ground contact, crest launch, high-lift advantage independent of material. |
| D01 | Flat packed Dirt Track | Smooth flat packed-dirt timing lane and winding section; represent `DIRT_TRACK` explicitly. | Lower grip than dry pavement, modest rolling resistance, low damage on clean smooth surface; high-handling precision. |
| D02 | Soft/shallow gap (“soft gap”) | Wide shallow smooth trough between low gently sloped mounds; grippy packed Dirt Track floor; benign recovery shoulder. Width and depth tied to actual vehicle footprints and terrain resolution. | Corridor time, lateral error, correction frequency, sustained speed, damage. Accessible to all classes; entry-level surfing. |
| D03 | Deep gap / tight groove | Narrower but viable curved packed-dirt floor between taller/steeper canyon dirt flanks. Several gradual and sharper bends, alternating wall/grade profiles, safe entry/exit; separate optional deep variant for expert tests. | Handling and skilled momentum retention; high handling versus low handling, clearance penalty for mound excursions, clean line rewards. |
| D04 | Linked gaps / gap transitions | Shallow-to-deep, widening/narrowing or side-to-side winding grooves; occasional changes in grade; smoother center route with rough shoulders. | Recovery and line choice; no magnetic snapping; evidence handling helps a skilled driver stay in gap. |
| D05 | Parallel mound traversal | Alternate rough dirt line adjacent to surfable groove; shorter/more direct by measured geometry if necessary, high lift and torque beneficial, with crossovers where safe. | SUV/truck direct-route opportunity; compare time + damage with groove route; torque, clearance, traction. |
| D06 | Loose dirt flat & corners | Smooth but loose dirt with matched geometry to P01/P03/D01; distinguish material effects from roughness. | Accel, traction, rolling resistance, turning, no arbitrary rough damage when geometry is smooth beyond appropriate material baseline. |
| R01 | Regular moguls / washboard | Repeatable rounded longitudinal and staggered two-dimensional bumps, several spacings/amplitudes; include case where different wheelbase/velocity affects clearance/contact response. | Suspension compliance, lift, speed-dependent wear, traction loss, contact time, damage, recovered speed. |
| R02 | Uneven “noisy” terrain | Seeded multi-scale noise heightfield (e.g., band-limited coherent noise) on dirt; mild/medium/severe bands with matched nominal material. Also make a paired small paved/noise fixture. | Roughness independent of raw slope, material and frame rate; lift/suspension benefit; no pixel-scale physics chatter. |
| R03 | Rocky trail | Rocky material, first a relatively flat rock baseline, then irregular rocks, ledges and rough rocky climb. Distinguish physics material from collidable boulders. Offer slower finishable path. | Greater baseline wear than dirt, additional geometry-driven damage, lift/armor/suspension, tow/torque load. |
| R04 | Cross-slope / offroad shoulder | Sustained side slopes, mild and steep berm faces, sidehill paths, off-track surface. | Camber gravity and lateral traction, clearance impacts, vehicle stability; don't hardcode chassis-based magnetic pulls. |
| R05 | Rolling depressions and abrupt dips | Matched smooth concave bowls, successive dips and short abrupt compression transitions on packed dirt and rough dirt; contrast with long narrow surfable grooves. Include manageable entries and exits. | Suspension compression, breakover/bottom-out, contact recovery and clearance at different speeds; separate geometry from material and grade. |
| J01 | Calibrated ramps | Smooth takeoff ramp with known grade/speed, planar launch, flat landing; repeated paved and dirt variants with identical geometry. | Ballistic trajectory, time in air, horizontal distance, height, takeoff tangent; same gravity and contact logic across materials. |
| J02 | Convex crests | Rounded hill crests at different curvatures and speeds, on identical paved/Dirt Track/dirt variants. | Slow grounded traversal, faster natural launch when contact cannot be maintained; no speed/surface-specific magic threshold. |
| J03 | Controlled drops / true gaps | Several height drops, a platform/edge test, and true airborne gap/jump requiring optional route or bypass. Distinguish airborne chasms from D02/D03 troughs. | Fall damage by vertical-relative impact speed, armor effect, speed/recovery, no soft-lock or unavoidable fatal fall on required route. |
| J04 | Landing-angle comparison | Identical takeoff and entry speed, flat, matched downhill and upward landing slopes; overshoot/run-off area. | Ground-normal relative impact, downhill matching reduces impact severity, uphill collision increases; armor changes damage not trajectory. |
| S01 | Grass and recovery shoulder | Grass runoff and controlled crossing. | Low traction, steering and braking limits, surface recovery, not excessive unexplained drag. |
| S02 | Mud | Straight and turn/bog exit; controlled grade optional. | Rolling resistance, traction, drivetrain/tire specializations, low-speed torque, slip. |
| S03 | Water | Graduated shallow/deeper water crossings, clear no-go or deep-water boundaries, exit slopes. | Depth-dependent resistance/submersion and existing water/damage rules, clearance, drivetrain, recovery. |
| S04 | Surface transitions | Pave→packed dirt→loose dirt→rocks→pave plus a low-grip section; test aligned and turning at boundaries. | Continuous velocity and predictable grip/resistance changes; no instant speed snap; no material-based contact reset. |
| S05 | Wet/variable grip | Same pavement fixtures under deterministic dry and wet conditions if supported; rain controls or explicit fixture seed. | Wet grip, service-brake distance, tire and handling tradeoffs. |
| X01 | Boost, start/finish, pit | Actual boost pads, start/finish, pit strip and any other supported materials/special surfaces; test grounded vs airborne crossing, repair/boost behavior as intended. | Preserve existing special triggers and eligibility; no airborne boost-pad/pit farming. |
| X02 | Walls, obstacles, collisions | Controlled wall strikes, barrier edge, boulder clearance, safe opposing-vehicle/contact test lanes, off-track/OOB edge. | Mass and impact armor, collision/vertical separation, obstacle clearance, bounds handling, networking/replay consistency. |
| X03 | Trailer/load pad | Straight, turn, reverse area, incline, optional uneven ground, stable cargo/attached trailer fixture using existing feature. | Mass/traction, tow grade, hitch behavior, reverse, trailer collision and recovery. |
| X04 | Stationary and low-speed control pad | Flat and hill hold start/reverse, straight roll, tight circle, inputs for steer/lean while stopped, handbrake and boost. | No input-induced rotation at rest, reverse signs, brake hold, engine braking, control deadzones. |

Add coverage for any remaining map material enums and features found in the audit (including boundary/void/deep water, if supported). Hazard/out-of-bounds fixtures need not be normally traversable. Don't turn the test map into an unreasonably dangerous mandatory course. The purpose is controlled measurements and legitimate race choices.

### 3.4 Geometry and calibration rules

- Match the map generator's coordinate scale, height ranges, interpolation, texture resolution and physical sampling. Define widths relative to actual racer collision footprint/track width; allow passing on race sections and a deliberate challenge on deep grooves. Validate the minimum navigable width and actual available clearance; a deep groove must be difficult but physically navigable.
- Distinguish **grade** (steady forward slope), **cross slope** (side slope), **curvature/breakover** (change of terrain angle), **roughness** (local variation at vehicle/wheelbase scale), **surface material** (grip/resistance/abrasion) and **height discontinuity** (edge/drop). Avoid baking every effect directly into one material ID.
- Use a seeded noise recipe with documented seed, spatial amplitude and wavelength/octaves. Avoid single-texel random height discontinuities unless deliberately testing a sharp edge. Smooth entrance/exit transitions if intended; preserve calibrated sharp transitions only where labelled. Confirm grade/curvature using the actual runtime sampling, not merely generator formulas.
- As a starting design experiment, test steady grades around 5%, 15%, 30%, 45% and a challenging ramp beyond those only if current units/terrain support them; percentages are rise/run, not degrees. Calibrate to baseline and world scaling. Choose shallow/deep groove slopes, widths and noise bands from measured build capabilities; do not impose arbitrary real-world heights on a stylized map.
- Include paired fixtures with same geometry/different surface and same surface/different geometry. Match start conditions, route distance, elevation and curvature where a causal comparison requires it.
- Provide clearly visible surface boundaries, timing/gate markers, crest warnings, run-off areas, and route merges. Supply a top-down diagram and sector legend. Inspect the generated map in the actual renderer and headless parser (not just a thumbnail). Use existing art/assets and visual language; no new expensive rendering system.
- Include explicit safe baseline paths and harder optional alternates. All intended competitive routes must cross the appropriate lap gates and cannot skip checkpoints. Balance route travel time by actual sector performance, distance, turn difficulty, and risk — not by artificially boosting a class or hiding a slow-down zone.

### 3.5 Integrated lap fairness and route strategy

Balance **opportunities**, not identical results on every surface. The integrated course must make every major playstyle matter:

- Long pavement straight/sweeper: high Power and aerodynamic/handling choices matter; cars are rewarded.
- Sharp technical turns and transitions: nimble compacts can make up time through precision/acceleration.
- Fast packed groove with soft and deep gaps: low-lift, well-handling cars/compacts can maintain speed when driven cleanly; taller, less precise builds may traverse it safely but should not inherently be the fastest surfers.
- Direct rough alternate with hills/moguls/noise/rock: lift/torque/suspension builds can save distance/time and integrity; SUV advantage. A truck can choose a momentum-oriented line through the same general route.
- Momentum/collision/heavy-load tests and selected sustained acceleration/boost zones: trucks showcase durability, torque capacity, stable momentum and longer boost where supported. Do not make truck victory depend exclusively on ramming or loading cargo in a normal unloaded race.
- Keep compulsory hazards moderate; severe rock/true gap tests are optional or bypassed. A low-lift build that follows the legal smooth route at a sensible speed can finish without unavoidable fatal terrain damage. A driver who mistakes it for a lifted brute-force build should pay a clear price in damage/time.
- Measure alternate route time and integrity loss with calibrated drivers. Adjust map geometry/path length only after testing the physics, to create meaningful tradeoffs without rigging outcomes. A fast risky route can save time but cost integrity. Do not require each class to win the same number of sectors or hardcode win rates. Aim for a close, credible overall contest between appropriate legal, similarly funded builds and distinct advantages in individual tests.

### 3.6 Test manifest, instrumentation and deliverables

Implement a version-controlled reproducible map definition/generator and assets using repository conventions, with design notes, metadata, exact build/run instructions, and stable IDs. Example logical fields (adapt to existing formats):

```text
sectorId, displayName, mapVersion, surfaceIds, geometryRecipe/seed,
startPose, startSpeed, heading, initialGear/driveMode, boostState,
entryGate, exitGate, optionalRouteId, checkpoints, dimensions,
terrainProfile, allowedReset, scenarioInputs, controlledWeather,
expectedTrends, metrics, timeout, recoveryPolicy
```

Provide automated tests or scripts to check map dimensions, surface coverage, heights, spawn positions, connected valid routes, no impossible mandatory geometry, and successful completion/checkpoint flow. Offer headless `run all sectors` and filtered `run sector + build + quality + seed + driver` commands using existing scripts or clear CLI equivalents. Test-only teleport/reset must be isolated from normal verified/ranked racing and multiplayer authority. Baseline data should run against legacy physics where possible before switching models.

## 4. Phase 2 — Core physics architecture, mass, power and torque

Establish a clearly ordered deterministic simulation tick. Refactor incrementally into testable functions/modules (names illustrative, align with conventions): input intent → contact/terrain sample → build/part-derived parameters → engine/transmission → traction/longitudinal/lateral forces → integration → ground contact/flight transition → collision/damage → event/report/render state. Avoid introducing a conflicting secondary simulation. Inventory all old force paths and define what gets removed, repurposed, or retained. Use fixed timestep/substeps where already applicable and appropriate; cap excessively large frame-derived `dt` outside the authoritative step. Keep gameplay events deterministic and separate cosmetic randomness from sim-critical state.

### 4.1 One longitudinal force model

Design a signed force/acceleration sum with consistent units. Conceptually:

```text
F_long = F_wheel + F_grade + F_rolling + F_rough + F_aero
         + F_engine_brake + F_service_brake + F_handbrake
accel_long = F_long / mass
```

All terms signed in the relevant world/tangent direction. Gravity projected along terrain acts downhill regardless of throttle, gear or direction of travel. Rolling/rough resistance and aero oppose motion; at near-zero speed handle static traction/holding without creating artificial oscillation or reverse velocity. Use resistance based on material, roughness and actual mass as appropriate; drag should naturally grow with speed. Avoid simultaneously subtracting resistance inside wheel torque and then applying duplicated coast, hill-shortfall or surface drag penalties later. Replace conflicting branches with a single integration path for drive, braking, coast, forward/reverse and hill starts. Document every intentionally retained arcade term.

- Engine outputs available wheel force based on power/torque curve, RPM, effective ratio, final drive and efficiency; wheel force is capped by available traction, not a magical surface speed cap. A representative aggregate model is `wheelTorque = engineTorqueAtRPM * gearRatio * finalDrive * efficiency` and `driveForce = wheelTorque / effectiveWheelRadius`, or an equivalent dimensionless game-calibrated relationship.
- Preserve power and torque as separate useful player stats: use a low-RPM torque dimension and an upper-RPM/output dimension that converge into a plausible curve. Do not simply add independent arbitrary speed and acceleration boosts repeatedly. Use power-limited high-speed force (`P / speed` or equivalent stable blend), a torque-limited low-speed region, and gearing/RPM limits so high power increases sustainable top speed and late acceleration. Avoid division by near-zero speed and avoid a claim of literal mechanical units if using normalized values.
- Treat high torque as meaningful force at lower speed, hill starts, steep grades, climbing while loaded, rough surfaces, towing and low gears. Ensure low torque can still climb gentle hills while appropriately geared. A driver can overcome a deficit by downshifting if traction allows; impossible clearance or insufficient traction/torque should prevent progress, not trigger arbitrary extra force. Do not allow crawl hacks to generate energy when unable to climb.
- Distinguish engine torque from wheel torque and grip. Differential, transmission, transfer case, tire type and four-wheel-drive effects change gearing/traction/efficiency rather than manufacturing engine power. Keep FWD/RWD/AWD/selectable 4WD differences coherent on pavement versus loose surfaces and reverse. Retain meaningful pavement bind/steering drawbacks of locked 4WD where currently intended.
- Treat sustainable rated top speed as equilibrium between available drive force, gearing limits and resistance. Change surfaces smoothly; conserve momentum. Allow downhill coasting beyond flat rated top speed when mechanically sensible, with RPM/redline and safe sim constraints. Preserve tangible effects of Power. Display rated performance in garage using the same model or a trustworthy reproducible estimator. Do not enforce an invisible per-surface velocity snap or abrupt hard cap unless needed for a clearly documented technical safety bound.
- Preserve boost as a grounded drive-output increase, not free teleportation or airborne thrust. Keep existing charge/integrity rules and manual/drift boost identities; tune old normal/drift boost multipliers against baseline so the recognizable burst remains. A truck's sustained boost role should remain meaningful via capacity/endurance/thermal/wear choices if supported. Avoid double application of boost in output and speed clamp.

### 4.2 Mass, load and inertia

Use actual positive finite build mass (chassis + parts + cargo + relevant trailer loading per existing semantics) and consistent normalized units across acceleration, braking, collisions, grade/rough forces and towing. Preserving valid large trucks or light cars should not be defeated by an early universal mass clamp. Safety clamp pathological input, not the normal legal build range. Separate mass/inertia from overweight ratio and its mechanical wear/handling penalties. Avoid applying extra effective mass multiple times for overweight. Heavier builds generally accelerate/brake/change direction more slowly under equal force; they carry greater momentum, and can have different coast behavior depending on drag, rolling resistance and gearing. Do not guarantee a simple mass bonus everywhere or make heavy builds intrinsically immune to gravity.

### 4.3 Acceptance gates

- On controlled identical builds with one effective power change: higher power materially increases sustainable speed and high-speed acceleration; on a flat terminal-speed test it is not hidden by unrelated caps.
- On power/mass/grip-matched builds, higher low-RPM torque or shorter gearing improves low-speed pulling and uphill performance. On a sufficiently steep grade, a low-torque heavy build stalls/rolls back while an appropriately geared high-torque build progresses; both climb gentler grades if within traction.
- Higher mass at equal delivered drive force has lower initial acceleration and longer stopping distance at equal braking force. All positive finite legal weights remain meaningfully represented.
- No simultaneous duplicated gravity or drag; no discontinuous acceleration/sign changes except real input/contact/impact events. At fixed throttle flat speed tends toward a stable equilibrium; uphill slows relative to flat, downhill gravity can accelerate. Boost still feels powerful but cannot apply wheel thrust in flight. Verify changes on P01/P05/D06/X03 and legacy tracks, forward and reverse.

## 5. Phase 3 — Transmission, braking, coasting, steering and traction

### 5.1 Manual/automatic transmission and engine braking

Implement real engine braking in manual mode when throttle is released and engine is coupled to wheels: negative engine output dependent on RPM, gear ratio and engine characteristics. At comparable road speed within valid gear operating ranges, a lower gear should provide stronger braking; downshifting before a corner/descent becomes a skill. Taller gears should coast longer. Coupled engine RPM should respond consistently to wheel speed, gear and slip; preserve manual shift/coasting feel. No engine braking when genuinely decoupled (neutral/clutch if present), broken/no effective connection, or airborne wheel traction absent. Do not require new clutch or neutral controls if existing manual mode lacks them; respect existing reverse gear semantics and document whether optional neutral/clutch is future work. Prevent artificial momentum gain or violent numerical RPM behavior when shifting; implement reasonable rev-limiter/over-rev behavior and validate existing gearbox/broken-gear features. Automatic should retain familiar shifting and may model mild coupling/engine drag appropriately; do not silently force manual-only controls on auto players. Keep AI and player shift logic consistent with new torque curve and hills.

### 5.2 Service brakes and rear brake

**Explicit user requirement: reduce the existing front service-brake contribution by 50%.** Identify the current front-brake force/deceleration and apply a 0.5 scale to that contribution in the unified model using an equivalent controlled reference trial. Do not halve the rear/handbrake, boost, engine braking or total combined braking. Avoid accidentally double-halving via both catalog factors and core formula. Keep front/rear part quality and broken-brake behavior independently meaningful. Bound braking by available traction, weight and actual speed; preserve appropriate steering/traction consequences of braking. Reserve intended rear brake/handbrake behavior for drift and momentum scrub. Service brake should bring the car to a stop without numerical overshoot. Automatic shared brake/reverse input may still intentionally engage reverse after reaching the existing intentional low-speed/hold condition; avoid accidental instant reversal or unpowered reverse thrust, preserve manual explicit reverse range. On a hill the service or handbrake can hold within traction/braking capacity; engine braking alone must not hold an unsupported stationary vehicle as if a parking brake.

### 5.3 Coasting

With no throttle, evaluate actual signed rolling resistance, aerodynamic drag, terrain/grade and coupled engine braking. On flat, no-input speed decays smoothly toward rest (unless active contact force warrants movement); avoid fixed drag dependent solely on throttle release, duplicated surface multipliers, constant artificial linear slowdown and speed floors. Downhill motion may accelerate if gravitational force exceeds resistance; uphill motion may stop and roll back. Validate free coast, manual low/high-gear coasting, auto, downhill, reverse, cargo/trailers, boost release and surface transitions. Ensure no brake force or resistance reverses sign past zero simply due to timestep integration.

### 5.4 Steering, handling and traction

- Remove minimum yaw-at-zero speed behavior. Steering/lean/handbrake-related input yaw must approach zero with longitudinal vehicle movement; a car standing still cannot rotate in place. Heading may change from external collision or valid skid/contact dynamics; do not convert a lateral-only collision into player-controlled pirouettes. Reverse yaw sign must behave intuitively for backing up (including existing trailer-specific controls). Support tight but nonzero radius at crawl and larger turning radius at high speed.
- Use handling as improved turn response, high-speed turn retention, lateral grip/slip recovery and precision, especially while following a narrow groove; avoid changing heading instantly or applying grip independently from braking/drive force. A simple aggregate shared traction budget (friction circle/ellipse or calibrated equivalent) can limit simultaneous turning, wheel force and braking while keeping arcade drift responsive.
- Preserve meaningful lean/drift controls, handbrake, traction transitions, best-line skill, and drivetrain handling differences (e.g., FWD throttle understeer, RWD drift behavior, AWD grip, locked 4WD pavement penalty). A driven wheel's traction is not available when contact is lost. Higher Handling should reduce correction losses, improve control and recovery, not magically nullify gravity or guarantee no slip. Lift/geometry and high center of mass can influence high-speed handling/instability with reasonable tuning, without arbitrary class locks or adding full rollovers unless separately authorized.
- Revisit frontend input curves only where needed for the new physics. Validate gamepad, keyboard, touch and tilt; no hidden stationary lean exploit; preserve existing reverse, gear selection, brake/boost/handbrake, pause, and drive-mode controls.

Acceptance: tests against P02/P03/P04/P05/X04/S04/S05; no-input/stopped steer+lean inputs yield unchanged heading within tolerance, forward and reverse arcs turn in expected direction, manual coast distance differs by gear, engine braking responds to RPM, brake component A/B test shows 50% front contribution under reference conditions, rear handbrake unchanged by that scale, no overshoot into unintended reverse, and combined traction stays finite/stable.

## 6. Phase 4 — Terrain geometry, clearance, roughness, damage and gap surfing

### 6.1 Separate material from geometry

Define the material layer in one documented configuration for all surface types: longitudinal/lateral traction, rolling/deformation resistance, dust/rumble/cosmetics, base abrasiveness/wear, weather and water depth behavior, and existing special event semantics. Surface-specific values should represent material properties; eliminate hard-coded material speed ceilings where they conflict with the force model. Retain per-material grip differences and useful special triggers.

Define terrain sampling separately: local height, derivatives/normals, forward grade, cross slope, local curvature / change in grade over vehicle-scale distance, local noise/roughness, clearance under vehicle and approximate wheelbase/approach/breakover/departure constraints. Prefer spatially stable sampling and clear hysteresis/tolerances over dependence on frame-to-frame pixel noise. Reuse contact/grade results consistently across gravity, traction, terrain damage and launch detection. A smooth steady uphill should chiefly challenge torque and traction; abrupt transitions/ledges/unevenness chiefly challenge lift, suspension and geometry. Do not count all steady grade as harsh roughness. A slope as steep as a wall may require a sensible geometry/collision constraint independent of material and engine stat; do not let arbitrary torque pass through geometry.

- Pavement, packed Dirt Track, loose Dirt, rocks, grass, mud, water and off-road shoulder can all have uneven geometry. No unconditional immunity to non-flat terrain based on surface color.
- Dirt Track should remain packed, fast relative to unprepared off-road terrain, sufficiently predictable for precision driving. It can still become damaging if geometry is rough or a driver crosses a sharp lip.
- Rocks must cause appreciably higher baseline wear and rolling resistance than ordinary dirt even on comparable nearly flat geometry, with additional damage on actual uneven terrain. Distinguish abrasiveness from sharp collision/impact events.
- Mud/water emphasize low traction, deformation/depth resistance and established water consequences. Weather/grip separate from geometry. Special strips use existing triggers, not a unique gravity model.

### 6.2 Ground clearance and damage taxonomy

Implement coherent, diagnosable damage categories and sources. Each has a clearly documented armor/mitigation relationship; apply a given event once, with no multiple overlapping pathways charging the same hit. Separate progressive distance/time-related wear from discrete impact events. Suggested model:

| Source | Trigger | Primary mitigation |
|---|---|---|
| Ground scrape / bottom-out | Predicted underbody clearance shortfall at roughness, ledge, sharp approach/breakover/departure | Lift/clearance, appropriate suspension travel, skid protection/part hooks |
| Rough traversal | Terrain variation at vehicle scale, speed/distance and contact severity | Lift, suspension compliance, chassis/appropriate equipment |
| Surface abrasiveness / rock wear | Ground-contact exposure/distance, material severity, speed, reasonable lift/suspension influence | Suitable lift/suspension and part effects; not blanket impact immunity |
| Landing impact | Relative terrain-normal closing speed exceeding suspension absorption | Impact armor + suspension; lift mitigates bottoming portion only |
| Wall/car/obstacle impact | Physical collision severity/relative velocity | Impact armor, geometry and mass in collision response |
| Mechanical strain | Overweight, drivetrain loading/lugging, drift, boost integrity drain per existing gameplay | Wear armor and appropriate axles/drivetrain/parts |

Scale rough/severe damage with traversal speed so slowing is effective. Impact armor mitigates damage from falls/hard landings on all chassis, even lifted builds; it does not change gravity, magically preserve energy, or negate ground contact. High lift is not immunity to large fall impacts. Use bounded, finite damage curves suitable for the integrity/broken-part economy; keep defined DNF reasons and UI feedback accurate. If armor currently clamps at a 70% mitigation cap, preserve a safe less-than-100% bound unless a measured balance decision justifies adjustment; use diminishing returns before the cap. Keep a distinction between natural suspension absorption, skid plate clearance-related mitigation and armor damage mitigation.

### 6.3 “Riding the gap” / Dirt Track surfing

Make this a first-class vehicle strategy, not an exploit or scripted magnet. Use D02–D05 proving-ground lanes to iterate.

- Create a smooth, packed Dirt Track groove floor between rough dirt mounds/flanks. Let the underlying slope and contact/traction guide the physical path; no invisible attraction to groove center keyed to vehicle class/lift. Project gravity along cross slope consistently, independent of material, with grip/normal/contact modifying response. Do not apply the same camber force a second time via a dirt-specific centering rule.
- High Handling improves steering accuracy, slip correction, corner stability and ability to retain forward speed when making necessary corrections. It should let experienced players target the narrow fast groove reliably. Low vehicle height/clearance offers appropriate stability/handling opportunities, but bumping rough flanks or climbing out harshly causes damage and speed loss. Do not hardwire a car-only bonus or make higher lift intrinsically immune to the same lateral gravity.
- Soft gaps are forgiving and accessible; deep gaps are narrow/curved but drivable with a clear line, more punishing with flank contact. Avoid arbitrary attraction, automatic lane following, invisible wall collisions, and “stay in a rut” regardless of steering. A car can escape a gap if it has clearance/traction/momentum and geometry allows it; lifted vehicles can choose rough direct lines through/over mounds.
- Tune so following the clean gap produces very little clearance damage, higher momentum and a competitive sector time. Mound crossings from a low-lift build at racing speed cost time/integrity. SUVs/trucks with lift and torque can choose direct routes with lower relative damage/time; a low-handling vehicle can traverse the groove safely at slower speeds. Driver skill should matter at least as much as a hidden bonus.
- Keep tests both with a standardized centerline driver (isolates physics) and deliberately perturbed inputs/line error (tests recoverability), plus human driving. Use lateral error/RMS, correction count, severity/time outside groove, slips, speed retention, damage, time, successful complete runs and DNF. Do not conclude handling is better merely because AI takes a different line.

Acceptance: identical paved/dirt geometry shows comparable clearance events but differentiated grip/material wear; same material roughness gradients cause increased damage/drag as geometry worsens; slow deliberate approach reduces damage; high lift meaningfully reduces underbody damage; rocks wear more than dirt on matched geometry; high handling improves recoverability/sector times over matched lower handling; no magnetic attraction or surface immunity.

## 7. Phase 5 — Ground contact, airborne physics and fall damage

### 7.1 Continuous contact model

Integrate with terrain sampling from Phase 4. Replace pavement-versus-dirt sticking and magic launch thresholds with one deterministic contact model. Continue to use the existing lightweight heightfield; model the effective chassis contact envelope/suspension using world height `z`, vertical velocity `vz`, ground height and normal, and continuous horizontal velocity `vx`, `vy`. Preserve the meaning of `racer.z` used by renderer, collisions and networking or explicitly migrate every consumer if it currently represents ground-relative height rather than a world-space chassis reference. Do not redefine it in a single module without auditing call sites.

- While grounded, use terrain slope and horizontal velocity to derive the ground-tangent vertical component and test whether the suspension/contact can follow the next sampled surface. A convex crest can lose contact when a downward normal force would be required or the ballistic/contact prediction separates beyond available suspension travel/tolerance. A ledge/drop can naturally lose contact even at low speed if there is no ground beneath the vehicle. A smooth descent at modest speed remains grounded. Sample at sensible vehicle-scale distances; permit minor smooth numerical correction and contact hysteresis to prevent jump flicker, not a large invisible tether or per-material speed threshold.
- Takeoff retains momentum, with vertical velocity derived from the actual world-space motion/tangent at separation. Remove arbitrary upward-speed clamps and surface-dependent launch magic, except defensible technical outlier guards documented and tested. Do not require a minimum speed on a genuine edge. Use the same gravity on pavement, Dirt Track, canyon dirt, rocks, etc.; material influences traction before takeoff rather than gravity.
- In air, integrate a single calibrated gravity constant and horizontal drag, preserving world `vx`/`vy`; heading changes must not rotate the velocity vector or change trajectory. Remove input-dependent gravity, artificial brake drag, lateral ground grip/damping and drive/brake/boost thrust while no tires contact the ground. Existing optional air-control can adjust cosmetic vehicle pitch/orientation or bounded attitude if required for arcade readability, but cannot change gravity or produce translational acceleration. Preserve visual/steering intent when regaining contact without granting airborne momentum.
- Use swept collision/contact checks, fixed-step substeps or equivalent robust intersection detection where necessary, preventing tunneling through ground, walls, structures, boulders or track boundaries at high speed. Account for height/racer bounds consistently, and preserve valid jumps over obstacles/other vehicles without false contact. Ensure surface/boost/pit/water triggers respect actual contact and existing game rules. Handle edge falls, map boundaries, OOB/DNF, track validity, pit/finish/explosion state and trailer attachment behavior according to documented rules. No jumps can bypass normal checkpoints or reward verification.
- Preserve or improve rendering, shadow and pitch based on actual airborne/landing state. Do not create an independent client-only physical trajectory. Ensure UI speed reflects appropriately defined world/ground speed; keep cosmetic effects and particles out of deterministic verification if not gameplay-affecting.

### 7.2 Ground contact and damage on landing

Determine touchdown using the first valid ground collision time/point within the step. Calculate closing speed relative to the contacted surface normal (e.g., `impactSpeed = max(0, -dot(worldVelocity - terrainVelocity, normal))` in consistently scaled units). For static terrain, surface velocity is zero. Use a tuned threshold/energy-like impact curve that accounts for suspension travel/absorption, speed, clearance and meaningful damage. For a rigid approximation, remove/dampen the closing component only as appropriate; don't arbitrarily zero useful tangential momentum. Ground-normal impact is not `abs(vz)` alone; matching downhill slope should absorb less than an uphill face or flat hard impact at the same aerial motion. High lift mitigates bottom-out separately, not all impact. All chassis suffer substantial unarmored hard-land damage; impact armor meaningfully reduces damage and suspension may improve absorption. Keep mitigation from becoming total immunity. Impact armor does not change flight time, acceleration or gravity. Apply discrete landing damage only once, even on a bounced/settled contact, with clear event classification and contact-state hysteresis. Permit small benign bumps and landings without excessive damage. Use correct scenario resets to compare exactly the same launch/impact between armored and unarmored builds.

### 7.3 Physics units and predictor consistency

The previous implementation used a game gravity value around 135 and AI/track jump estimates may have their own constants; verify current values. Calibrate gravity and height scale together against ramp flights, map geometry, world speed and gameplay feel. Centralize the calibrated gravity, contact logic and predictor contract. Update AI/track jump predictions to use shared functions or consistent state evolution, not old threshold/capped-launch formulas. Keep replay/authority tick ordering stable and deterministic across machines. Do not tune input or surface-specific gravity to correct a map that needs better geometry.

Acceptance: J01–J04 show plausible continuous trajectories, comparable results on equal geometry across surfaces given equal entry state, gravity independent of throttle/brake, no movement boost or lateral steering thrust in flight, a controlled drop works even from a low-speed edge, slow rounded crest stays grounded and high-speed crest launches when warranted, impact severity increases with relative closing speed, armor reduces hard-landing damage on even max-lift builds, downhill matching landing is softer, no ground/wall tunneling, no checkpoint or pit exploit, and all numerical/contact states remain stable at the game's supported timestep. Validate pure flight analytically against the chosen constant gravity ignoring allowed substep/drag error and check collision events with repeatable fixtures.

## 8. Phase 6 — Stat progression, caps, weights and chassis differentiation

### 8.1 Soft caps, display and quality

Audit existing raw stat totals, normalization, bounds, star calculation, catalog, build spec and any UI assuming a fixed linear 1–5 star conversion. Retain familiar **Power, Torque, Handling and Lift** stats and distinct weight/armor/part status displays. Replace hard clipping of ordinary legal build stat totals with smooth, monotonic diminishing returns near extremes; maintain bounded effective factors for numerical stability. Use a transparent parameterization (e.g., calibrated piecewise curve with smooth knees or saturation function) where common/stock builds retain useful sensitivity, specialized builds remain rewarding, and stacking continues with smaller but meaningful increments. Avoid an abrupt knee or function that silently makes all top-tier legal parts numerically identical. Keep raw totals available for debugging/garage comparison, plus effective value and marginal gain/weight cost in dev tooling. Document semantics of the 1–5 star display so rounded 5 stars do not imply every additional relevant point is mathematically wasted. True physical safety limits, armor cap and broken-part rules remain explicit; do not replace all clamps blindly.

- Measure current distribution of raw totals across legal/common/high-quality builds and random adversarial legal combinations before setting knees or bounds. Keep midrange progression familiar. Prevent a “max all four stats” meta via weight, slot, quality and real tradeoffs; do not add arbitrary class restrictions.
- Calibrate quality: better quality gives genuine positives, durability, reliability and possibly efficiency, but inherent tradeoffs (e.g., tall suspension raises center of mass; aggressive tire increases rolling resistance; large engine mass; locked diff pavement bind) stay meaningful at high quality. Split quality-adjustable generic stat deltas from intrinsic mechanical properties if needed. Do not simply scale every penalty toward zero. Clarify how high/low quality interacts with hook mechanisms; ensure broken parts lose positive capability and keep weight/appropriate penalties per existing rules. Recompute stats/capabilities correctly after part breakage, repairs, cargo changes and substitutions without losing existing persistent inventory/IDs.
- Armor has meaningful diminishing returns and a justified mitigation ceiling below invulnerability. Lift Armor should mean clearance/roughness benefit rather than redundant generic hit absorption. Keep weight, maximum allowable load and overweight wear semantics consistent across spec, UI and actual physics. Use physics-relevant mass across the full ordinary legal range; no cap that turns several large upgrades into free weight. Test both underweight/light and heavily loaded builds.
- Audit `STAT_BOUNDS` consumers, quality preview, garage rating/price/performance display, AI templates, build editor, CLI balance tools, damage HUD, databases and any serialization assumptions. Provide compatibility and explain unavoidable changed interpretation; do not rewrite existing item ownership or pricing as a stealth balance change.

### 8.2 Target playstyles (tendencies, never forced class abilities)

| Chassis | Core identity | Strengths | Meaningful downsides and build choices |
|---|---|---|---|
| Car | Precision racer / gap surfer | High-speed pavement and clean fast Dirt Track, low mass, strong handling, momentum on a smooth line, skilled groove surfing | Fragile, poor clearance/rough terrain damage, less capacity. Can invest in lift/armor/torque at a genuine power, handling, mass or slot tradeoff. |
| Compact | Agile technical racer | Tight corners, short acceleration, mixed-surface technical courses, quick correction and flexible parts choices; slightly heavier/more versatile options than Car | May lose long-straight speed to a focused car and terrain brute force to SUVs/trucks; useful compromise, not simply a worse car or SUV. |
| SUV | Terrain conqueror | Lift and suspension, rough hills, off-road shortcuts, rocks, tough landings, traction, durable mixed terrain | Higher inertia, slower steering/correction and speed on narrow grooves, less efficient high-speed pavement. Can make a street build with real tradeoffs. |
| Truck | Momentum fighter | Heavy-duty parts/load capacity, mass/momentum, durability/impact resistance, high pulling capacity, sustained boost where systems support this, heavy/aggressive racing | Slower acceleration/response/turning/stopping under comparable force; mass/traction/bulk make narrow groove precision difficult. Do not grant unconditional ramming wins, immunity or free momentum. |

Chassis identities emerge from parameters like weight, allowable weight, footprint/wheelbase/geometry, base stat balance, ability to accommodate parts, clearance/suspension tradeoffs and actual capabilities. Allow creative exceptions. Do not add arbitrary “car speed on pavement”, “truck power on rocks” or “SUV launches differently” bonuses unrelated to physical characteristics. Maintain/fix the existing eight or other AI opponent templates, starter vehicle, both viable budget/quality builds and advanced specialized builds. Consider standard-quality, equal approximate budget and best legal custom builds separately to distinguish class from price/upgrade advantage.

### 8.3 Balance procedure

Isolate one stat change at a time (hold other effective factors fixed in a test fixture), then one actual part at a time (all real tradeoffs included), then compare optimized complete builds. Use the proving-ground sector matrix to verify monotonic expected trends and tradeoffs. A high-power engine gaining 100 lb can be penalized for that mass, but the high-power benefit must still be obvious in the intended context. Some upgrades should be situational better/worse; no part must automatically be globally superior merely because it is more expensive or high quality.

Analyze legal build Pareto frontiers across speed, grade, handling/groove, rough damage, landing severity, integrity, stopping, price and weight. Detect dominated parts/builds and broken overpowered synergies; understand whether they're intentional budget tiers or poor design. Avoid relying exclusively on a single aggregate score from one AI driving line. Use multiple control policies and drivers, compare timed sectors and penalties separately, and assess both the test map and existing tracks. Aim for comparable overall competitiveness for well-designed legal cost-equivalent builds on the integrated lap while preserving clear sector winners/tradeoffs. Do not guarantee exactly equal time or equal win rates; communicate measured results, uncertainty, and the tuning decision.

Acceptance: soft-cap curves are monotone and diminishing near extremes; representative legal upgrades retain meaningful marginal effects; raw/effective stats and UI are consistent; quality never removes fundamental physics drawbacks; mass and overweight behave monotonically/intelligibly; balanced role profiles are observed across benchmark sectors and legal full builds; no one class statistically dominates all terrain tests; starter and reasonable legal builds remain usable and compatible.

## 9. Phase 7 — Mechanically specialized part plugins and catalog rebalancing

Audit all installed/optional part modules and existing part-hook contracts. Keep modular per-part definitions, manifest/registry, deterministic compilation/ordering, quality adjustments, breakage/capabilities and rendering separation. Extend documented hook contexts only where required (e.g., engine/RPM output, gearing/coupling, wheel traction, contact/suspension compliance, surface resistance, clearance, impact/wear damage, capacity) rather than stuffing arbitrary ID checks into `physics.js`. Prefer additive or multiplicative parameter modifiers with explicit order, ranges and validation. Define who owns each result and how modifiers compose when several parts act. Centralize final force integration, contact/gravity, main damage, safety bounds and verification. No part should override global gravity, invent arbitrary thrust or execute a conflicting entire step. Avoid side effects during stat calculation, nondeterministic network/time/random/state in authoritative simulation, or writing to unrelated racer fields. Use shared deterministic hook code on both server/headless and client prediction; retain cosmetic hooks separately. Validate plugin definitions and support representative third-party/new modules within existing trust model; fail gracefully and report invalid outputs.

### 9.1 Review all parts, specialize logically

These are design directions; implement actual existing catalog analogues, not a mandate to add every hypothetical part or new slot. If a candidate feature is absent (e.g., stalls, live differential control, engine thermal simulation), document a scoped equivalent or defer expansion rather than silently inventing unrelated systems. Provide a catalog audit of every existing part category, old effects, proposed effects, retained mechanical tradeoff, quality behavior, and tests. Avoid stacking general `power`, `torque`, or `handling` stats from parts that do not mechanically supply them.

| Component / analogue | Specialized benefit | Drawback or appropriate limit |
|---|---|---|
| Turbocharger | Stronger output in upper usable RPM/boost region | Mass, response/low-RPM behavior or existing wear/efficiency tradeoff; not a flat free torque multiplier |
| Supercharger | Broader low/mid-RPM response | Parasitic loss, weight or other inherent tradeoff |
| Diesel / high-torque engine | Strong lower-RPM wheel pulling and load/hill suitability | Lower effective RPM ceiling, mass/high-speed compromise where appropriate |
| High-rev performance engine | More sustained high-RPM/high-speed output | Weaker low-end pull, mass/cost/gear dependence as appropriate |
| Close-ratio gearbox | RPM/power-band retention across up/downshifts | Overall ratio/top-speed/shift frequency tradeoff |
| Overdrive transmission | Longer high-gear coast and efficient sustained speed | Weak pulling/engine braking in tall gear; lower gear needed on grade |
| Low-range transfer case | Multiplies wheel torque in low-speed range | Shorter speed range and additional weight/bind as appropriate; no new engine power |
| Locking differential | Better usable traction on uneven/loose ground | Pavement bind/cornering compromise; apply drive mode/contact conditions |
| Limited-slip differential | Improves driven-wheel traction and exits under slip | Appropriate partial engagement/turning/weight tradeoff; not a blanket handling boost |
| Road/race tires | Better dry paved traction and braking, response | Weak mud/rocks/rough wear or wet tradeoffs by type |
| All-terrain tires | Balanced traction across prepared and loose surfaces | Less ideal in pavement specialization or extreme mud |
| Mud/rock tires | Loose/mud traction, low-speed crawling, appropriate ruggedness | Rolling resistance, mass, less precise/suitable paved behavior |
| Racing/low suspension | Precision, reduced body movement, high-speed agility | Less travel/clearance, rough impacts and hard landings |
| Long-travel suspension | Better contact across moguls/noise, increased absorption | Road response/weight/handling compromise |
| Lift kit | Improved geometric clearance/approach/breakover and scraping resistance | Higher center of mass, handling/drag tradeoff, not unconditional rough-terrain speed magic |
| Skid plate | Mitigates underbody/clearance-related impact damage | Added mass; not general gravity or full impact immunity |
| Roll cage / impact armor parts | Reduces severe impact and fall/landing damage via proper armor computation | Weight and capacity costs; does not change trajectory |
| Heavy-duty axles | Better durability/load and drivetrain strain handling | Mass, rotating inertia/efficiency or appropriate weight compromise |
| Front service brakes | Service-brake force/durability via validated factor | Global base front contribution remains 50% of prior reference; cannot bypass traction or broken behavior |
| Rear brake / handbrake | Drift/scrub behavior and stability per existing systems | Does not silently become a front brake or duplicate service force |
| Lightweight flywheel | More responsive engine RPM/shift behavior (if modeled) | Less rotational momentum/forgiveness, tendency to lose revs quickly |
| Spoiler/aero | High-speed grip/downforce | Added aerodynamic resistance/mass or reduced top speed |
| Boost/endurance components | Burst strength, duration/efficiency or wear resistance via existing boost systems | Load, heat/wear or weight/slot costs; no wheel thrust while airborne |
| Chassis protection / bumpers | Wall/car collision mitigation and appropriate impact durability | Weight/bulk/capacity, actual collision response remains shared |
| Cargo/trailer/utility parts | Load capacity, utility and existing towing capabilities | Measured inertia/load, braking, hill and turning costs; no free mass or duplicate tow penalty |

Retain meaningful distinctions between generic displayed rating modifiers and specialized conditional effects. Add concise player-visible part descriptions when specialization does not show up in a generic star rating. A locking diff is a traction part, not an engine torque producer. A lighter flywheel changes response rather than adding unrelated top speed. Item quality changes appropriate effectiveness/durability without erasing inherent drawbacks. Broken parts and misconfigured hooks must not leak positive effects into race specs. Preserve legitimate old build IDs and data formats or explicitly document compatible migrations.

Acceptance: every actual part category audited and intentionally tuned; player can distinguish similar stat builds by behavior; specialized hooks execute identically in shared sim, have deterministic aggregation/composition and bounded validated values; core physics tests remain valid despite part combinations; tests confirm specialized effect only in intended context plus real tradeoff where applicable. No catalog change should compensate for a broken underlying physics relationship—fix the underlying model first.

## 10. Phase 8 — AI, multiplayer, verification, UI, tools and documentation

Audit integrations continuously rather than waiting until the end. This phase finishes cross-system migration and ensures the new shared rules are actually used in all contexts.

- **AI:** Retune drivers for torque/power curves, downshifts/engine braking, reduced front service braking, brake zones, hills, surface traction, actual jumps, deep grooves and route choices. Avoid giving AI physically unavailable steering or damage immunity. Allow differing strategy per chassis/build, and keep controlled benchmark drivers separate from race AI. Update track/jump heuristics to central contact model. Check low-speed stall/recovery, overtaking, route merges and pit behavior. Improve gaps only where necessary to measure and race; don't hide physics issues with AI speed hacks.
- **Authoritative race verification:** Identify exact current architecture (server-authoritative stepping, post-race replay, input verification, prediction or hybrid). Keep simulation functions, constants, track height/material data, part definitions/hook effects, version and input order consistent between all authoritative and client/headless paths. Use actual current server protocol; don't trust browser-reported speed, integrity, gate/finish state, build or payouts. Include physics/map/build/registry version or compatible hashes in snapshots/replays/verifier config, and document how pending/old races and replays are handled. Preserve old playback where feasible via explicit versioning or clearly reject incompatible versions; do not validate an old run under the new rules or award results twice. Preserve anti-cheat logic and checkpoint checks. Gate developer fixtures and commands so they cannot be invoked during verified/competitive races or trigger real payouts. Keep reward changes out of scope.
- **Determinism and performance:** Compare same seed + inputs + version across browser/server/headless simulations; record state/event hashes or tolerance-appropriate comparisons using supported environments. Cosmetic particle randomness need not be deterministic but must not feed gameplay state. Bound finite values, validate hook outputs, avoid stale spec after part break. Benchmark tick time, memory/network footprint, and headless throughput against baseline. Add regression tests for multiple racers/obstacles/trailers, reverse movement, pause/input transitions, lag and simulation catch-up using established architecture. Don't broadcast debug events or excessive telemetry in production.
- **UI and controls:** Existing garage star ratings, estimated top speed/launch, weight/capacity, armor effects and part tooltips must reflect the new model; clearly communicate specialized conditional effects and diminishing returns without overload. Verify actual speedometer/gear/RPM, boost, integrity/part breakage, rumble, airborne shadow/rendering, contact particles, hits, drivetrain indicators, and existing touch/tilt/gamepad/keyboard input. Consider a small debug overlay for test sectors showing current gear, speed, ground contact, terrain normal/grade, roughness, slip, drive/grade/resistance/brake forces, clearance state and damage cause, disabled by default. No UI-only fake effect solves a physics issue.
- **Tools:** Integrate the proving ground into existing `tools/balance-sim`, garage studio, test build/template workflows and any benchmark tooling. Verify chassis IDs and actual inventory/quality legality; don't accidentally compare a fallback car because of a mismatched label/ID. Support reproducible fixture runner and export structured measurements (CSV or JSON) with version, seed, build and sector. Support real driving session in the new map with reset and timing for dev only. Add schemas/README/commands.
- **Docs:** Update `MECHANICS.md`, code comments, part plug-in reference, physics config/units, gameplay controls, tuning guide and proving-ground guide. Clearly distinguish established rules from tuning knobs, experimental values, known limitations. Delete or correct obsolete formulas/documentation instead of retaining conflicting descriptions. Document damage categories, stats/soft caps, surfaces/geometry, drivetrain/parts, torque and power meaning, engine braking, flight and verification version.

Acceptance: all clients, verifier and headless runner agree; no invalid test/race rewards; checkpoint and race integrity verified on new and old tracks; AI completes representative routes without hidden mechanics; UI measurements and actual sim agree in controlled fixtures; existing regression suites pass except explicitly justified changes accompanied by updated expected behavior and tests. Performance stays within a documented budget relative to baseline.

## 11. Phase 9 — Quantitative balance, regression and human playtesting

### 11.1 Required test matrix

Use a single physics implementation; vary controlled input, builds, surfaces, and geometry. Implement deterministic headless scenarios plus tests with the real renderer/controls. Report medians, spread/failures and meaningful differences. Keep benchmark results versioned and do not silently change test geometry or driver scripts after seeing undesirable results. If a fixture changes, version the fixture and re-run baseline or explain why not comparable.

**Build sets:**

1. Existing default/starter vehicle and all four chassis at standard quality with comparable legal budget and realistic gear/drive/tire/suspension choices.
2. Existing all AI templates and legacy player builds/options; include default low-quality starter, sensible standard build, high-quality legal specialized build and deliberately poor/misconfigured builds. Confirm no invalid build enters race or infinite/broken weight effects.
3. Reference stat perturbations: fixed mass/traction/power, sweep torque; fixed mass/traction/torque, sweep power; fixed drivetrain, change mass; fixed mass/power etc., change handling; paired clearance/suspension/impact armor; compare brake factors before/after global 0.5 scale. Synthetic reference builds are developer/test-only and used to isolate physics, not valid progression shortcuts.
4. Real one-part comparisons with actual quality, weight, slot and drawback; compare actual complete build stats from the same `computeBuildStats` pipeline used in game.
5. Purpose-built competitive reference vehicles: pavement Car, gap Car, technical Compact, off-road/hill SUV, durable momentum/boost Truck; include cross-role builds (e.g., lifted Car, street SUV, nimble Truck, high-torque Compact) to demonstrate freedom and tradeoffs.
6. Drive type FWD/RWD/AWD/4WD/selectable ranges available, manual vs automatic, tires, broken critical components, cargo/trailer relevant cases, no input, reverse. Ensure test coverage across material/geometry combinations and compatible weather/seed variation.

**Input profiles:** fixed scripted throttle/brake/shift/steer/lean/boost for causal comparisons; fixed speed/entry initialization for isolated tests; same centerline and control policy for comparisons; perturbed line recovery in gaps; AI route strategies for races; manual driver for high-skill evaluation. Headless tests should use deterministic inputs and same physics tick. Document any experimental tuning, AI policy bias or incomplete human data.

### 11.2 Measurements and acceptance assertions

Capture sector and full-lap times; completion/DNF and reason; initial/terminal speed, acceleration time, stopping distance/time, coast-down time/distance, sustained hill speed, restart/rollback, gear/RPM and throttle, boost duration/use, lateral slip and deviation, turn radius, energy/force components, clearance/contact/airborne events, damage by category and integrity/part failures, launch/vertical velocity, apex/flight time/distance, landing relative normal impact, recovery time, route distance/elevation and performance cost. Keep game units and display MPH distinct; report units and exact build weights, raw/effective stats and quality. Record per-tick info only where useful; summarize min/max/mean and representative traces in CSV/JSON/graphs.

Mandatory test/acceptance examples (tolerances and target magnitudes should be proposed during Phase 0 from baseline, then fixed before final tuning):

| Scenario | Assertion / acceptance intent |
|---|---|
| Power isolation on flat P01 | Higher Power produces quantifiable higher sustainable speed/high-speed acceleration with same mass/gearing/traction. Verify not hidden by hard speed caps. |
| Torque and grade P05 | More torque / appropriate lower gear improves hill start/sustained uphill speed at matched Power & mass; severe grade produces realistic stall/rollback if insufficient. Downhill gravity works with or without throttle. |
| Mass comparison P01/P05/X03 | Added real weight changes acceleration, braking, towing and loading coherently; legal light/heavy extremes do not silently collapse to equal mass. |
| Manual gear coast and downhill P01/P05 | Within valid RPM ranges lower gear produces stronger engine braking; high gear longer coast; no engine braking when wheels truly disconnected. No artificial boost/instant reverse. |
| Service braking P01/X04 | Controlled front-brake component is 0.5 of the old reference contribution under matching conditions; rear/handbrake not halved. Measured total stopping distance need not double due to grip/other forces; explain actual result. |
| Stationary steering and reverse X04 | Steer/lean/handbrake input alone cannot change stationary heading; moving slow arcs and reverse are correctly signed, collision-induced yaw separate. |
| Curvature vs grade P05/P06 | Abrupt breaks or noise with low clearance produce more damage than smooth steady grades; increasing lift/suspension reduces damage; slowing helps. Compare paired pavement/dirt with material differences. |
| Rocks vs dirt R03/D06 | At equivalent geometry/speed/load, rocky material causes appreciably more baseline wear than dirt; rough rocks cause additional damage. |
| Gap skill D02/D03/D04 | Higher handling improves line recovery/slip and time at comparable lift and speed; clean low-lift car/compact surfing viable and competitive, wrong line costly; no invisible center attraction or class-specific script. |
| Parallel alternatives D05/R01–R04 | High clearance/torque SUV or truck can take a direct rough route with acceptable time/damage. Sensitive low-lift vehicle prefers cleaner groove. Both routes legal and finishable. |
| Ground/flight J01/J02/J03/J04 | Constant gravity and momentum; identical terrain geometry and equal entry state produce equivalent contact/flight across surfaces; no throttle/brake/steer air acceleration; natural launch/edge fall; swept touchdown; trajectory matches calibrated ballistic model within tolerance. |
| Landing mitigation J03/J04 | More severe normal impact causes greater damage, matched downslope gentler than uphill; lift handles bottom-out, impact armor reduces severe fall damage even for lifted vehicles; no immunity/duplicate impact. |
| Materials/weather/transitions S01–S05 | Appropriate grip, rolling resistance, water depth and continuity; no instantaneous velocity snap or material-only launch reset. |
| Specials X01–X03 | Boost, pit, start/finish, wall/obstacle and other racer collision, OOB, DNF, towing/trailer and breakage remain correct. No new shortcuts/exploits or airborne special trigger advantage. |
| Soft caps, quality, part hooks | Smooth monotonic curves with diminishing marginal return, nonzero benefits for representative extreme legal upgrades; meaningful quality and inherent drawbacks, deterministic part hooks, no stat/armor bypass. |
| Full lap | Legal starter/reference builds can finish safely via intended routes at sensible speeds; matched-budget optimized chassis have distinct sector strengths and credible overall competitiveness; no dominant universal build. |
| Regression/verification | Existing tracks still drive/race normally; server/headless/client deterministic agreement where intended, replay version compatibility policy works, no payouts or checkpoint bypass via test tools. |

### 11.3 Tuning workflow

1. Lock core physical invariants and tests; do not tune away a regression with a surface multiplier or per-chassis bonus.
2. Tune global unit/force/contact constants against stock and reference builds, preserving general pace, cornering/boost/drift feel and meaningful manual timing relative to baseline. Adjust gravity/height calibration consistently; revisit existing track geometry only where necessary and document changes.
3. Tune material properties, suspension response/clearance wear, impact damage and traction. Calibrate front factor and gear braking explicitly. Retest same geometry/different surface and same surface/different geometry.
4. Tune gap geometry and handling/traction coupling using D02–D05; then tune the integrated race route lengths, merges and alternate difficulty. Preserve test fixtures as stable calibration references; if changing them, version them and re-run comparisons.
5. Rebalance normalized stat curves, intrinsic weight/quality effects, specialized plugins and templates against test matrix. Test one variable vs whole build; identify outliers/Pareto-dominant combinations and budget tiers. Make small documented changes, compare before/after results, repeat.
6. Tune AI driving/shift strategies to new physics and playtest actual humans using keyboard/gamepad and available touch/tilt input. Observe ordinary novice and skilled line selection. Assess that race remains fun, readable, responsive, and that surfable gaps feel learnable rather than random or assisted. Avoid treating optional test-only AI scripts as evidence of real race balance.
7. Present quantitative before/after tables by chassis and sector, current compromise/uncertainty, representative footage/screenshot or map preview if tooling allows, remaining outliers, and recommended constants. If unable to run a human test or authority regression, explicitly report as pending; do not claim measured results without execution.

## 12. Phase 10 — Final rollout readiness and rollback plan

- Small, reviewable commits or logical diffs per phase if authorized. Each phase has a concrete deliverable, migration plan, tests and explicit acceptance gate. Keep tests green and old behaviors clearly marked where superseded; maintain a temporary isolated legacy/new physics selection only if useful for baseline and rollback, with no production client-selectable verification bypass. Remove abandoned experimental paths once migration is validated or clearly document controlled deprecation. Avoid keeping two uncontrolled active physics implementations.
- Plan map/physics/part-registry version compatibility across client, server, replays and persisted builds. Existing accounts, inventories, ranks and reward handling must not be changed. Schedule server/client rollout together under a compatible physics/track version; if current architecture cannot safely mix versions, reject mismatches cleanly. Provide instructions for rollback to known compatible versions without corrupting or double-awarding completed races.
- Provide feature flags/config only where they improve safe testing and deployment; ensure authoritative server owns applicable choice and client cannot select one to gain rewards. Do not automatically deploy or change production settings.
- Final smoke test: new and legacy tracks, online race, manual/auto, all chassis, AI, parts break/repair, pit/boost, trailer/load if supported, race verification, result/reward integrity, garage stats, controls, deterministic fixture run and performance. Document any intentionally deferred work, known game approximation, pinning of dependencies/assets and required manual verification.

## 13. Instructions for Claude's initial planning response

Before writing code, return a detailed actionable plan using the following structure:

1. **Repository audit:** exact symbols/paths, current behavior vs requirement, version/branch assumptions, known conflicts or duplication, existing uncommitted changes to preserve. Identify any instructions in `CLAUDE.md`/`AGENTS.md` and existing scripts/tests.
2. **Architecture:** diagram or text data flow for shared physics tick, state/schema changes, force and contact model, calibration units, stat/part hook contracts, deterministic integration and order. Clearly mark old code paths to replace rather than leave active. Explain how each user request is handled.
3. **Concrete proving-ground design:** actual track dimensions/layout asset formats and generator, sector IDs and geometry/surface details, height profiles, timing/reset/test-only access, checkpoint routing and safe alternate lines. Include a top-down schematic or actual proposed layout and an explicit mapping to existing track APIs. Show how map versions and paired fixtures enable baseline/new cross-comparison.
4. **Phase-by-phase engineering tasks:** for each phase above, list exact files/functions likely to change, new files if needed, dependencies, migration strategy, tests to write/run, outputs and acceptance criteria. State whether any sequence needs adjustment and why. Break large rewrites into small steps rather than one monolithic patch.
5. **Detailed testing and tuning plan:** commands, metric definitions, scenario IDs, build list, seeds/driver profiles, baseline capture, analytical/regression assertions, tolerance choices, expected qualitative trends and provisional numeric targets derived from baseline. Separate measured facts from design hypotheses. Design test matrix to expose failed role balance, stat saturation and damage loopholes.
6. **Risk and compatibility register:** server verification/replays, network/version/track dependencies, AI/prediction, save/build compatibility, timing/contact stability, performance and user controls. Outline rollback per phase. Note code/data uncertainty and unresolved design choices.
7. **Implementation checklist:** prioritized dependencies, checkpoints and likely effort by phase (relative complexity, not false precision). Explicitly ask for approval of materially different scope or irreversible actions before proceeding; otherwise move only into approved phases. Do not claim the work is complete merely because the plan is written.

## 14. Definition of done — requirements traceability checklist

- [ ] Baseline and repository audit complete; existing mechanics documented with actual code references.
- [ ] Versioned Full Send Proving Ground, raceable balanced circuit and isolated benchmark fixtures; every material type covered, plus pavement straights, high-speed bends, sharp turns/hairpins/chicanes, graded steep hills, sharp transitions, moguls, seeded uneven/noisy terrain, Dirt Track, soft gaps, deep gaps, adjacent rough mounds, rocks, grass, mud, water, ramps, controlled falls/true gaps, banked/cross-slope terrain, special strips and obstacles. Safe mandatory route and legitimate alternate paths; map geometry and sector manifest verified.
- [ ] Signed consistent force model for gravity, resistance, braking, engine output, traction and mass; no duplicated force or arbitrary per-surface velocity snap. Power and Torque both distinctly useful; mass/load matters. Existing boost/drift feel and charge/wear preserved.
- [ ] Manual engine braking and coherent coasting in all direction/gear/grade states; front brake contribution cut to 50%, independent rear/handbrake; automatic reverse intention and manual gear controls retained. No turning in place.
- [ ] Material vs terrain geometry separated; more torque needed for hills, more damage on abrupt slopes/noise unless clearance/suspension appropriate, rocks substantially harsher; gap surfing skill and handling meaningful. Packed dirt is a viable fast groove, not damage-immune when uneven.
- [ ] Accurate ballistic airborne behavior across materials, contact/release and collision robust; no artificial pavement/dirt sticking, capped launches as normal rule, input-dependent gravity, midair wheel drive/brake/boost or steering thrust. Fall/landing damage uses relative impact and impact armor, no high-lift immunity.
- [ ] Soft caps and useful marginal progression; weight/quality/armor/cap semantics and breakage meaningful; part specialization via existing plugin architecture with deterministic composition. All quoted example specializations reviewed against actual catalog.
- [ ] Cars, compacts, SUVs and trucks show distinct documented strengths and corresponding downsides on benchmarks and route choices; no hard class permissions or universal dominance; human-playtest caveats disclosed.
- [ ] AI, jump predictors, garage/ratings/parts UI, controls, data compatibility, balancing tools and `MECHANICS.md` updated. Server/client/headless authoritative consistency, replay/physics/map versioning, performance and reward/checkpoint regression checked; dev map tools cannot exploit real races.
- [ ] Final measured report and reproducible commands, before/after benchmark tables and proposed tuning rationale; honest known limitations; no unapproved deployment or destructive changes.

**Primary design principle:** improve the physics underneath the arcade presentation so engineering choices, route strategy, and skilled driving create distinct playstyles. Do not substitute arbitrary buffs, hidden rails, or a generic speed rating for these relationships.
