# Boost

## Overview

Manual boost multiplies engine power while grounded, off pit strips, and above 8 Integrity. It never adds speed in the air.

## Gameplay purpose

Boost spends Integrity for time. Wear Armor and cup assist change the price. Surface gain decides whether the spend is worth it.

## Inputs

Build spec, Wear Armor, surface, Lift, roughness, whether the car is drifting.

## Calculation

- `BOOST_POWER_MULT` (3.0, or 1.65 while drifting)
- `MANUAL_BOOST_WEAR_RATE` 17.85 /s before Wear Armor
- `boostDrainRate`, `boostGainOn`, `boostExchange`

## Interactive demonstration

<BoostDemo />

## Vehicle differences

A light car with no Wear Armor burns Integrity faster and needs a larger speed gain. Armored trucks can boost on more surfaces.

## Interactions

Boost pads grant a free 0.85 s grounded boost. AI boost policy uses the same drain and gain functions.

## Sources

`physics.js`, `ai/boost-policy.js`, Rig Lab `boost` scenario.

## Balance

Boost adds power, never grip. Drift-boost uses the lower 1.65× multiplier.

## Limitations

The gain readout is the held-speed ratio from `sustainedSpeed`. Launch feel is the live Rig Lab run.

<details>
<summary>Implementation notes</summary>

`boostGainOn` compares boosted and unboosted `sustainedSpeed`. `boostDrainRate` reads Wear Armor from the spec. Rig Lab's boost scenario records the unboosted ghost.
</details>
