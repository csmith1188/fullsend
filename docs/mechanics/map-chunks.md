# Map chunks

## Overview

Endless driving uses 512×512 map chunks instead of one finite raster. Each chunk carries the same layers as a race map: visual, surface, height, mud, scenery, structures, and props. An open through-road spline crosses the tile. Existing cup maps, Cedar Valley, Practice, and online races still use the finite `Track` in `public/src/track.js`.

Teacher command `ENDLESS [chunkId]` starts a Practice session on map id `endless-chunks`. That id is not in `MAPS` or the par-time tables, so it pays nothing and writes no leaderboard row.

## Gameplay purpose

Phase 1 is a driving test: stream road ahead, reverse, and take corners without a seam hitch. There is no AI field.

## Inputs

- Chunk size `CHUNK_SIZE` (512) in `public/src/map-chunks.js`
- Starter types: straight (opposite edges), technical (opposite edges, hairpin), corner (adjacent edges)
- Canonical sockets at the centre of each used edge, heading perpendicular to that edge, shared `TRACK_HALF_WIDTH` / `WALL_OFFSET`
- Cardinal rotation `0/90/180/270`. Pixel rotate is `(x, y) -> (size-1-y, x)` for 90° clockwise
- Saved files under `custom-chunks/<id>/` (`chunk.json` plus the layer PNGs). Missing files generate from the type recipe

## Calculation

World coordinates stay absolute: chunk `(cx, cy)` sits at origin `(cx*512, cy*512)`. There is no coordinate treadmill.

`ChunkedTrack` in `public/src/chunked-track.js` answers the same physics queries as `Track`: `getSurfaceAt`, `getTerrainHeightAt`, `getHeightAt`, `getDriveHeightAt`, `getWaterLevelAt`, structure and scenery collision, `findClosestSpline` / `findClosestRoadCenter`. `stepRacerPhysics` and `stepWorld` stay unchanged. Unloaded cells are `OUT_OF_BOUNDS`. Painted OOB inside a chunk still wrecks.

`ChunkStreamer` in `public/src/chunk-streamer.js` keeps every chunk within Chebyshev distance 2 of the player, keeps a chunk the camera still overlaps, and unloads beyond distance 3. Generate and load run through `realizeChunkLayers` (`public/src/chunk-realize.js`) on a Worker when the runtime has one. A finished chunk integrates only when that cell is off camera, unless the player is already in the neighbouring cell.

Bilinear height and wall sweeps sample resident neighbours, so an interior seam is never treated as a raster edge.

```mermaid
flowchart LR
  player[Player chunk]
  streamer[ChunkStreamer]
  worker[Worker generate or load]
  atlas[Texture atlas]
  track[ChunkedTrack]
  physics[stepWorld]
  render[Mode 7]
  player --> streamer
  streamer --> worker
  worker --> track
  worker --> atlas
  track --> physics
  atlas --> render
  track --> render
```

## Interactive demonstration

<MapChunkDemo />

The widget rotates starter sockets with `rotateChunkDef` and checks a join with `socketsCompatible`. Chrome is **Live game logic**.

## Vehicle differences

Vehicle physics is the same as on a finite map. Only the ground query path changes.

## Interactions

Weather tint runs per newly loaded chunk (`tintTrackMapForWeather`). The HUD minimap shows the resident window around the car, not a finite overview. `ENDLESSOVERLAY` lists chunk ids, rotations, sockets, resident count, and generate/load times.

Water pools and flood paint should stay at least 32 wu inside a chunk so pool extract does not rewrite a neighbour already on screen.

## Sources

`public/src/map-chunks.js`, `public/src/chunked-track.js`, `public/src/chunk-streamer.js`, `public/src/chunk-realize.js`, `public/src/dev/endless-chunks.js`, `tools/generate-chunks.mjs`, `tools/test-map-chunks.mjs`.

Map editor chunk save path: `custom-chunks/<id>/`. The editor serves `/custom-chunks` and `/api/chunks`; the game serves `/custom-chunks` from `app.js`.

## Balance

Starter roads use pavement and the shared socket elevation. Field tiles fill the Chebyshev neighbourhood off the through-road so the horizon stays ground, not empty OOB, while the path remains the driveable route.

## Limitations

No MIDI sync, park travel, story events, online chunk rooms, or conversion of shipped race maps. Sequencer later tiles still pick straight, technical, or corner. `ENDLESS <chunkId>` only forces the start tile.

## Implementation notes

`ChunkedTrack` is not a rule module and is not in `SIM_COMPAT_HASH`. Mode 7 keeps the one-texture path for every current map. Endless uploads atlas slots with `texSubImage2D` (`public/src/chunk-atlas.js`, `mode7-webgl.js`) and samples chunks in software `mode7.js`.
