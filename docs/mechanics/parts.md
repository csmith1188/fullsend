# Part progression

## Overview

Shipped templates cover stock, minimized, and maximized builds for each chassis. Quality scales benefits; mixed quality is legal on a player build.

## Gameplay purpose

Show the actual tradeoffs of a catalog choice, not a generic "upgrade everything" ladder.

## Inputs

Chassis, template role, quality, mixed-quality toggle.

## Calculation

`instantiateTemplateBuild`, `getAdjustedEffects`, `computeBuildStats`, `buildReadout`.

## Interactive demonstration

<PartProgressionDemo />

## Vehicle differences

Stock cars are front-wheel drive; stock trucks are selectable 4WD. Option slot counts follow chassis quality.

## Interactions

Tires fix diameter effects at every quality. Intrinsic drawbacks do not scale.

## Sources

`vehicle-templates.js`, `public/data/vehicle-templates.json`, `parts-data.js`, `build-readout.js`.

## Balance

A lower tournament class drops the last options on a template, keeping the most important first.

## Limitations

The mixed-quality mode is a documentation comparison, not a shipped template. Best-in-slot search is not run live; use `tools/stat-progression-audit.mjs` for exact maxima.

<details>
<summary>Implementation notes</summary>

`getTemplatesByRole` returns one template per chassis. `getAdjustedEffects` applies quality scaling and leaves intrinsic drawbacks unscaled.
</details>
