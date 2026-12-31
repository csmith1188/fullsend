# Grooves and faces

## Overview

Dirt grooves are heightmap shape, not a separate surface. A rise steeper than `faceClimbSlope(Lift)` is a face: the car loses the velocity going into it.

## Gameplay purpose

Low cars can be stopped by groove walls that a lifted rig follows. Nothing magnetically pulls a car to the groove centre; cross slope pulls every vehicle the same way.

## Inputs

Lift, wall rise/run, groove depth, vehicle lateral position, chassis.

## Calculation

`faceClimbSlope(lift) = 0.85 + (Lift − 0.5) × 0.44`. Belly clearance is `0.15 + 0.65 × Lift`.

## Interactive demonstration

<GrooveDemo />

Clearance and face slope are live game logic. The drawn cross-section is **illustrative** groove geometry, not a decoded map.

## Vehicle differences

Chassis ride height offsets Lift. A truck starts taller than a car before suspension parts.

## Interactions

Flank damage is geometry-only and scales with low-Lift vulnerability and Impact Armor. Abrasion on dirt depends on groove vs mound footprint.

## Sources

`sim/terrain-contact.js` (`faceClimbSlope`, clearance constants), `parts-data.js` (`CHASSIS_PHYSICAL`).

## Balance

Map editor wall labels use the same rise thresholds (surfable, followable, face).

## Limitations

Gap surfing on a real channel needs that map's heightmap. This page does not load race PNGs.

<details>
<summary>Implementation notes</summary>

`faceClimbSlope(lift)` and the clearance constants are imported from `sim/terrain-contact.js`. The SVG profile is an illustrative cross-section so the page can run without a map PNG.
</details>
