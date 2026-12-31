# Integrity and damage

## Overview

Every racer starts with 100 Integrity. Continuous wear and impacts go through `resolveDamage` with a cause tag.

## Gameplay purpose

Integrity is the spendable resource for boost, drift, and rough ground. Pit strips restore it.

## Inputs

Surface, speed, distance, Lift / Lift Armor, Wear Armor, Impact Armor, boost, drift, roughness.

## Calculation

Causes in `DAMAGE_CAUSES`: boost, drift, overweight, engine, rough, scrape, bottom-out, abrasion, flank, landing, wall, vehicle, boulder, scenery.

- Abrasion rate uses `abrasionOn` and `ABRASION_DAMAGE`
- Boost: `boostDrainRate` (`MANUAL_BOOST_WEAR_RATE` less Wear Armor)
- Drift: `computeDriftWearRate`

## Interactive demonstration

<IntegrityDemo />

The constant-condition remaining Integrity is an **estimate**. The live run is Rig Lab `rough` or `boost` through `stepWorld`, with damage counted by cause.

## Vehicle differences

Heavy unarmored cars pay more drift wear. Lift Armor cuts abrasion. Wear Armor cuts boost and drift drain.

## Interactions

Integrity at or below 8 disables boost and drift. Geometry damage is material-independent; abrasion is not.

## Sources

`sim/damage-model.js`, `sim/terrain-contact.js`, `sim/materials.js`, `ai/boost-policy.js`, `physics.js`.

## Balance

Pit strips restore Integrity at +42/s. Garage POI restores 100.

## Limitations

The estimate ignores geometry hits, landings, and collisions. Those appear in the live run only when the chosen Rig Lab scenario produces them.

<details>
<summary>Implementation notes</summary>

`DAMAGE_CAUSES` lives in `sim/damage-model.js`. Live causes come from Rig Lab's damage observer on `stepWorld`. The remaining-Integrity chart assumes constant speed and drain.
</details>
