# Physics

Full Send physics v5 is a 60 Hz force model shared by the client, the online server, Rig Lab, Balance Sim, and this documentation.

## Overview

Every grounded tick sums signed forces:

$$
m \frac{dv}{dt} = F_{\text{drive}} - F_{\text{roll}} - F_{\text{terrain}} - F_{\text{aero}} - F_{\text{brake}} - m g \sin\theta
$$

Gravity is one constant, `GRAVITY` in `public/src/sim/constants.js`. There are no speed caps. Rated top speed is the flat-pavement equilibrium solved by `applyBuildToSpec`.

## Gameplay purpose

The same rules decide player feel, AI predictions, garage readouts, and replay hashes. Changing a formula changes `SIM_COMPAT_HASH`.

## Inputs

Build spec (`P`, `T`, mass, CdA, Lift, mech profile), surface material, grade, weather-driven surface, and driver inputs.

## Calculation

| Quantity | Function | File |
| --- | --- | --- |
| Force budget | `longitudinalBudget` | `public/src/sim/route-model.js` |
| Held speed | `sustainedSpeed` | `public/src/sim/route-model.js` |
| Climb limit | `maxClimbGrade` | `public/src/sim/route-model.js` |
| Gear table | `gearTable` | `public/src/sim/driveline.js` |
| Flight | `predictFlight` | `public/src/sim/jump-predictor.js` |
| Damage path | `resolveDamage` | `public/src/sim/damage-model.js` |
| World tick | `stepWorld` | `public/src/sim/world-step.js` |

## Interactive demonstrations

- [Hill climbing](/mechanics/hills)
- [Airborne physics](/mechanics/flight)
- [Terrain resistance](/mechanics/terrain)
- [Power, torque, and gearing](/mechanics/drivetrain)

## Vehicle differences

Chassis identity is physical (`CHASSIS_PHYSICAL`): CdA, yaw inertia, ride height, axle ratio. See [Parts](/PARTS).

## Interactions

AI route scoring and jump detection call the same predictors. Garage `TOP SPEED` is `spec.gearedTopSpeed`.

## Sources

`public/src/physics.js`, `public/src/sim/*`, `public/src/config.js` (`applyBuildToSpec`). Tuning workflow: [Physics tuning](/reference/physics-tuning).

## Balance

Mass is real weight (`mass = totalWeight / 4600`). Loose climbs lose drive traction through `climbTraction`.

## Limitations

This page is a map of the force model. Career weather rolls, online snapshots, and rendering are outside the physics step. Details that are still being tuned belong in the Proving Ground notes, not in copied constants on this site.
