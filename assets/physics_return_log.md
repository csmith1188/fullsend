# Physics Return Log

Running memory for the `physics-return` branch. Feel source: `c89c504`. Design notes: `assets/physics_return_plan.md`.

## Locked decisions

- Restore `c89c504` handling feel. Handling turns on pavement and Dirt Track. Traction is the same turning function on off-road surfaces and does not change launch, climb, or top speed.
- Dirt Track blends both stats, mostly Handling.
- Keep overhaul weaker brakes and ballistic jumps / swept landings.
- Keep every change not immediately related to physics: maps, splines, props, structures, open world, weather/skies, UI, career, trailers, snorkel, horn, light bar, crate, tools.
- Ice / snow-storm driving use Mud/Grass slip rules.
- Work stays on `physics-return` until a later merge to `main`.

## Phase 1

### Deleted / gutted (overhaul-only)

- v5 force model, mech profiles, soft caps, route-model, tire-model, terrain-contact, damage-model as currently written
- v5 pieces inside `physics.js`, `config.js`, `parts-data.js`, `ai.js`
- Route bakes used by v5 AI (`route-bake.js` becomes a no-op stub so map editor / race-sim still import)
- `CHASSIS_PHYSICAL` driving effects, option-slot caps, overweight driving penalties, part `mech` blocks as sim inputs

### Restored from `c89c504`

- `public/src/physics.js` arcade heading-then-project loop, old drive/resistance/damage/boost/drift
- `public/src/ai.js` conservative spline AI (temporary until Phase 3)
- `applyBuildToSpec` old Power/Torque/Handling/Lift mapping
- Old `SURFACE_PHYSICS` numbers, with ICE kept from HEAD

### Intentional exceptions to the restore

- Front service brakes scaled by `0.5` (overhaul weaker brakes)
- Ballistic jumps / swept landings from the overhaul jump predictor, decoupled from the v5 force model
- Traction exists as a spec field in Phase 1; Phase 2 retunes the surface blend

### Kept world hooks reattached

- `driveSurfaceFor` ice / snow-storm overlay
- Structure push-out, dummy cars, flag poles, light posts (already present at `c89c504` or later world work)
- Trailers, snorkel water DNF, horn, light bar
- `stepWorld` tick helper, online snapshots, `restingHeightAt`, `syncRacerBrokenParts`
- Weather, open world, career calendar, Mode 7 / WebGL renderers

### Drive stand-ins

- Four hardcoded archetype templates (Car, Compact, SUV, Truck) feed every drive mode
- Installed part IDs do not change physics until Phase 4
- Career reset on first load of this branch (`career.physicsReturnEpoch`)

## Phase 2

- Surface turning split: Handling vs Traction
- Dirt Track blend: 75% Handling, 25% Traction
- Full template stat sheet: Power, Torque, Handling, Traction, Lift, Durability, Defense, Attack, directional armor
- Ice / snow-mud use Traction slip rules; Grass gets neither Handling nor Traction
- Weight raises boost drain; Attack scales car-to-car damage; side Defense mitigates it
- Smoke: `node tools/test-physics-return.mjs`
- Real map: Canyon Rally SUV template stepped 2 s without exploding
- Browser: title, guest hub, and vehicle picker loaded; leaving the garage as guest asks for Formbar login
- **Checkpoint:** stop for drive testing before Phase 3 AI

## Feel fixes after first drive

- Restored no-turning-in-place (yaw ramp from standstill). This overhaul handling rule stays.
- Dirt Track uses the same pace loss as Dirt.
- Dirt slowdown eases in over ~0.4s; throttle does not increase it. Low-lift dirt pace is stronger.
- Spoilers and side skirts add downforce that holds small crests. No terrain deadband was added.

## Phase 3

- Rebuilt AI on the restored spline planner. Integrity floors for boost and drift dropped so bots spend the budget.
- Brake only when a turn is truly dangerous. Drift and drift-boost more often.
- Cars / some compacts prefer pavement or Dirt Track. Trucks ignore dirt damage and cut through dirt.
- Heavy bots seek contact with lighter cars. Light bots avoid being hit.
- Pit need rises with missing Integrity; final-lap sprint still skips pits unless Integrity is low.
- Corner speed now uses Handling on pavement, Traction off-road, and the Dirt Track blend.
- `PHYSICS_REVISION` is `return.3`.
- Baja Bypass fix: trucks and SUVs stay on dirt when the other fork is pavement, including at low Integrity. Street cars brake earlier and drive forward after a wall bounce instead of reversing.
- Smoke: `node tools/test-physics-return.mjs`

## Phase 4

- Replaced the hardcoded drive templates with a new parts catalog. Driving numbers come from installed parts again.
- Required slots: Suspension, Axle, Front Brakes, Rear Brakes, Steering, Engine, Tires, Transmission, Drivetrain.
- Catalog: 12 engines, 9 transmissions, 5 drivetrains, 16 tire compounds, 9 suspensions, 3 axles, 6 brakes, 3 steering boxes, plus the planned options. Horn, light bar, crate, snorkel, tools, and trailers kept their existing behavior.
- Quality scales benefits only: Low 50%, Standard 75%, High 100%. Drawbacks stay at catalog value. Low weighs more; High weighs less and adds complexity.
- Chassis quality has no stat or option-slot effect. A part that would exceed weight capacity cannot be installed.
- Old saves migrate: front/rear suspension and axles collapse to one slot, retired part ids remap, leftover parts go to inventory. Careers are not reset.
- Starter remains the Ford Explorer with the cheapest Low parts.
- AI, premade, and benchmark templates were rewritten for the new slots.
- `PHYSICS_REVISION` is `return.4`.
- Smoke: `node tools/test-physics-return.mjs`

## Later phases

- Phase 5: balance-sim / Rig Lab
