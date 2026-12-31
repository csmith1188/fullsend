# Airborne physics

## Overview

A car leaves the ground when the surface falls away faster than gravity plus downforce. Flight is a ballistic arc. Landing damage uses the normal impact speed.

## Gameplay purpose

Crests and drops punish speed. Lift and suspension travel raise the safe landing speed. Impact Armor scales damage only.

## Inputs

Launch speed, lip grade, drop height, Lift, travel, Impact Armor, mass, CdA.

## Calculation

`launchVz`, `predictFlight`, `landingSafeSpeed` $= 45 + 20 \times \text{Lift} + \text{travel}$, `landingDamage` $= 0.012 \times (\text{impact} - \text{safe})^2$.

## Interactive demonstration

<AirborneDemo />

## Vehicle differences

High Lift and long-travel shocks survive drops that wreck a street car. Downforce keeps a winged car planted on small crests; it does not change a flight already in the air.

## Interactions

The AI and `Track._detectJumps` call the same predictor. There is no steering or boost in the air.

## Sources

`sim/jump-predictor.js`, `sim/constants.js` (`GRAVITY`).

## Balance

Typical crest hops below the safe speed cost nothing. A 40-unit drop is expensive without Lift and Impact Armor.

## Limitations

The demo uses a flat landing plane and a chosen drop. It does not decode a race heightmap. Optional measured playback is available in Rig Lab (`crest`, `drop`).

<details>
<summary>Implementation notes</summary>

`predictFlight` integrates the same ballistic step as the racer. Landing damage uses the normal impact speed, not the vertical component alone.
</details>
