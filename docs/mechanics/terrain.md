# Terrain resistance

## Overview

Loose and paved ground change held speed, traction, handling, and Integrity wear. Physics v5 treats **Speed Mult** as the pace a car settles at, not a hard cap.

## Gameplay purpose

Surface choice and Lift decide whether a street car or a lifted truck is the right tool for a map.

## Inputs

Build spec, painted surface, weather (`driveSurfaceFor` rules: snow turns water into ice; a snow storm drives most ground as mud), Lift, tyre tread, footprint roughness and cross slope.

## Calculation

- Material table: `MATERIALS` / `materialFor` in `public/src/sim/materials.js`
- Held speed: `sustainedSpeed` in `public/src/sim/route-model.js`
- Grip: `mechGripFor` in `public/src/sim/mech-profile.js`
- Climb traction: `climbTraction`
- Abrasion: `abrasionOn`, then $\text{ABRASION\_DAMAGE} \times \text{abrasion} \times (v/100)^{1.5}$ Integrity/s, reduced by Lift Armor
- Handling: `handlingSurfaceKind` and `effectiveHandlingFor` in `public/src/physics.js`

## Heightmaps must be smooth

The footprint reads the map's heights, and its deadbands (`cvars.terrain` in `sim/cvars.js`) are fixed world-unit sizes. A map flagged `heightEncoding: 'rg16'` is taken as exact, so its slopes have to be real slopes.

An 8-bit map that is only re-flagged still climbs in steps of `maxHeight / 255`. On Titan Serpent that is 0.94 units, larger than every deadband, so flat-looking road thumps: bottom-out damage, false faces on dirt hills, and a body that hops up and down.

`npm run smooth-heights` (`tools/height-terraces.mjs`) rebuilds the slope between steps. No point moves more than half a step, so lips, ramps and walls stay put. `tools/test-road-smoothness.mjs` fails if a terraced map ships.

## Interactive demonstration

<TerrainResistanceDemo />

The SVG uses belly clearance from `CLEARANCE_BASE + CLEARANCE_LIFT × Lift`. Charts sample `sustainedSpeed` and `abrasionOn`.

## Vehicle differences

Low-Lift cars keep pavement pace and pay more on rough dirt. High Lift raises off-road pace and soaks roughness.

## Interactions

Weather rewrites the driven surface. Boost raises power, not grip. Abrasion is separate from geometry damage.

When driven tyres start to lose forward traction, `vehicle-fx.js` throws dust or spray from those wheels. Colour follows the ground under the tyre: white on pavement, tan on dirt, gray-tan off-road, black on rocks, brown in mud, blue under water, green on grass, lighter brown / dark tan on Dirt Track. A car at rest throws nothing. The cue is render-only (`forwardTractionLoss`); it does not change grip.

## Sources

`sim/materials.js`, `sim/route-model.js`, `sim/mech-profile.js`, `physics.js`, `track.js` (`driveSurfaceFor`), `height-codec.js` (`decodeHeightValues`), `tools/height-terraces.mjs` (`smoothTerraces`).

## Balance

Dirt abrasion blends from a smooth groove to mound flanks. Rocks stay the harshest material.

## Limitations

The demo does not sample a live race heightmap. Roughness and cross slope are explicit footprint inputs. Career weather rolls are not simulated; weather is a selector.

<details>
<summary>Implementation notes</summary>

`driveSurfaceFor` in `public/src/track.js` is the driven surface. Abrasion uses `ABRASION_DAMAGE` from `sim/terrain-contact.js`. The demo copies Lift onto a spec only for the sampled chart; the live readout uses the build's own Lift.
</details>
