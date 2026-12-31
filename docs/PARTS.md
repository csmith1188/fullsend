# Parts

Parts are auto-discovered modules under `public/src/parts/`. Stats go through quality scaling, intrinsic drawbacks, and soft caps. Mechanical profiles (`mech`) change the machine without branching on part ids.

## Overview

A legal race build fills nine required slots plus chassis option slots. `computeBuildStats` produces raw totals, soft-capped norms, armor, and `stats.mech`. `applyBuildToSpec` turns that into the physics spec.

## Gameplay purpose

Part choice is the progression system. Quality scales benefits; intrinsic costs stay fixed.

## Inputs

Chassis id and quality, installed part ids and qualities, broken ends for combined suspension and axles.

## Calculation

- Quality: `QUALITIES` in `public/src/parts-data.js`
- Soft cap: `softStatNorm`, `STAT_NORM_CONFIG`
- Install rules: `checkPartInstall`
- Templates: `public/data/vehicle-templates.json`, `instantiateTemplateBuild`

## Interactive demonstrations

- [Stats and diminishing returns](/mechanics/stats)
- [Part progression](/mechanics/parts)
- [Power, torque, and gearing](/mechanics/drivetrain)

## Vehicle differences

Cars, compact, SUV, and truck differ in weight budget, option slots, and `CHASSIS_PHYSICAL`.

## Interactions

Tires fix diameter effects at every quality. Combined suspension and axles `halfBreak`. See the full rules for breakage.

## Sources

`public/src/parts-data.js`, `public/src/parts-registry.js`, `public/src/sim/mech-profile.js`, `public/src/build-readout.js`.

## Balance

All-LOW and all-STANDARD builds stay below the upper soft-cap knees. `tools/stat-progression-audit.mjs` measures the live maxima.

## Limitations

This site does not edit the catalog. Use Garage Studio (`npm run garage-studio`) to author parts.
