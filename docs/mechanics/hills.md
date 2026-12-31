# Hill climbing

## Overview

Grade enters the same force sum as the engine: $m g \sin\theta$. A car that cannot hold a climb slows, stops, and can roll back under gravity.

## Gameplay purpose

Torque, gearing, driven axles, and loose-climb traction decide which shortcuts a build can take.

## Inputs

Grade, surface, entry speed, power, torque, mass, gearing, drivetrain, weather.

## Calculation

`longitudinalBudget(spec, surface, slope, v)` returns drive, engine, traction, and resistance. `maxClimbGrade` is the steepest grade the car holds from a crawl. `climbTraction` reduces drive grip on loose climbs from a 20% grade.

The racer step never uses resistance to push the car backwards. Rollback is gravity after the car can no longer hold the slope.

## Interactive demonstration

<HillClimbDemo />

Force readouts call the route model. The side view replays Rig Lab's `climb` scenario through `stepWorld`.

## Vehicle differences

Trucks and low-range 4WD builds hold steeper loose climbs. Light RWD cars may be traction-limited rather than torque-limited.

## Interactions

Boost adds power, not grip. Mud grip, lockers, and tyre tread change the climb limit.

## Sources

`sim/route-model.js`, `sim/materials.js` (`climbTraction`), `sim/driveline.js`, Rig Lab `tools/rig-lab/public/scenarios.mjs` (`climb`).

## Balance

A short pitch can be carried on momentum (`carriesOverPitch`). A long pitch cannot.

## Limitations

The Rig Lab climb course supports pavement, Dirt Track, dirt, rocks, and mud. Ice and weather on the animated strip are not separate Rig Lab choices; the force readout still applies `isRain` for wet pavement.

<details>
<summary>Implementation notes</summary>

Rig Lab `runScenario` steps `stepWorld` on an analytic strip. Rollback in the animation is the racer losing forward speed and sliding under gravity; the route model never applies a reverse drive force from resistance.
</details>
