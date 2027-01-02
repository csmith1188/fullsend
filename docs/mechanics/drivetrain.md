# Power, torque, gearing, and drivetrain

## Overview

Power sets wheel power and sustained speed. Torque sets low-rpm pull. Gearing scales both through `gearTable`. Mass divides every force.

## Gameplay purpose

A diesel truck and a street car can share a Power stat and still launch, climb, and top out differently.

## Inputs

Build spec: `P`, `T`, mass, CdA, `mechFinalDrive`, low range, top gear, drivetrain mode.

## Calculation

- `enginePowerFromDelta`, `torqueFlatFromDelta`, `powerFromDelta`
- `gearTable`, `gearedTopSpeed`
- `longitudinalBudget` on flat pavement
- Chassis `axleRatio` multiplies wheel torque without changing rated speed
- Automatic reverse (`stepRacerPhysics` in `physics.js`): Brake held, Throttle held, and no forward speed. Losing any one returns the box to a forward gear; Brake alone never reverses. A Manual shifts from 1 into R instead

## Interactive demonstration

<DrivetrainDemo />

## Vehicle differences

Cars are slippery and short-geared. Trucks are bluff and tall-geared. See `CHASSIS_PHYSICAL`.

## Interactions

Short gearing can rev out before rated speed. Overdrive reaches the same power-limited top speed at lower rpm.

## Sources

`config.js` (`applyBuildToSpec`), `sim/driveline.js`, `sim/route-model.js`, `build-readout.js`.

## Balance

Garage launch is first-gear pull capped by driven-tyre grip on dry pavement. When that grip gives way, the driven wheels throw surface-coloured dust (`forwardTractionLoss` in `vehicle-fx.js`).

## Limitations

The force chart uses the route model's best-gear budget, not a live gearbox shift log.

<details>
<summary>Implementation notes</summary>

`gearTable(spec)` scales the base ratios by `mechFinalDrive`, low range, and top gear. `gearedTopSpeed` is the garage top-speed figure.
</details>
