# Drifting and handling

## Overview

Heading rotates first; velocity is then projected onto the new basis, so slip is a consequence of inertia. The handbrake drops lateral grip and kicks the tail.

## Gameplay purpose

Drift is a cornering tool with an Integrity cost, strongest on rear-wheel drive.

## Inputs

Speed, steer, handbrake, rear brakes, drivetrain, surface, weight, Wear Armor.

## Calculation

`effectiveHandlingFor` sets surface handling. Drift wear is `computeDriftWearRate`, ×0.45 on FWD. Drift is disabled at Integrity ≤ 8.

## Interactive demonstration

<DriftDemo />

The top-down view plays Rig Lab's `drift` scenario (`stepWorld`). Heading, travel direction, steer, and handbrake come from recorded frames.

## Vehicle differences

RWD gets the full tail kick. FWD has a lighter kick and lower drift wear. 4WD binds on pavement.

## Interactions

Drift-boost uses 1.65× power while drifting, when the code applies it. Front brakes recover oversteer.

## Sources

`physics.js` (`effectiveHandlingFor`, `computeDriftWearRate`, `stepRacerPhysics`), Rig Lab `drift` scenario.

## Balance

Heavy cars pay steeply unless they invest in Wear Armor.

## Limitations

The AI transient model is a planner approximation. This demo uses real racer frames, not that reduced model.

<details>
<summary>Implementation notes</summary>

Recorded frames store heading, velocity direction, steer, and the handbrake flag from `stepRacerPhysics`. Drift-boost power is applied only where `physics.js` uses the 1.65× multiplier.
</details>
