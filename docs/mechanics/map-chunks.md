# Map chunks

## Overview

Endless driving uses 1024×1024 map chunks instead of one finite raster. Each chunk carries the same layers as a race map: visual, surface, height, mud, scenery, structures, and props. An open through-road spline crosses the tile. Existing cup maps, Cedar Valley, Practice, and online races still use the finite `Track` in `public/src/track.js`.

Teacher command `ENDLESS [chunkId] [seed]` starts a Practice session on map id `endless-chunks`. That id is not in `MAPS` or the par-time tables, so it pays nothing and writes no leaderboard row. Every drive gets a new random seed, so a new road. The overlay shows the seed, and passing it back repeats that road.

## Gameplay purpose

Phase 1 is a driving test: stream road ahead, reverse, and take corners without a seam hitch. There is no AI field.

## Inputs

- Chunk size `CHUNK_SIZE` (1024) in `public/src/map-chunks.js`
- Starter types: straight (opposite edges), technical (opposite edges, hairpin), corner (adjacent edges)
- Canonical sockets at the centre of each used edge, heading perpendicular to that edge, shared `TRACK_HALF_WIDTH` / `WALL_OFFSET`
- Cardinal rotation `0/90/180/270`. Pixel rotate is `(x, y) -> (size-1-y, x)` for 90° clockwise
- Saved files under `custom-chunks/<id>/` (`chunk.json` plus the layer PNGs). Missing files, and files saved at another size, generate from the type recipe

## Calculation

World coordinates stay absolute: chunk `(cx, cy)` sits at origin `(cx*1024, cy*1024)`. There is no coordinate treadmill.

`ChunkedTrack` in `public/src/chunked-track.js` answers the same physics queries as `Track`: `getSurfaceAt`, `getTerrainHeightAt`, `getHeightAt`, `getDriveHeightAt`, `getWaterLevelAt`, structure and scenery collision, `findClosestSpline` / `findClosestRoadCenter`. `stepRacerPhysics` and `stepWorld` stay unchanged. Unloaded cells are `OUT_OF_BOUNDS`. Painted OOB inside a chunk still wrecks.

`ChunkStreamer` in `public/src/chunk-streamer.js` loads the 3×3 chunks around the player (`STREAM_RADIUS`) and unloads a chunk once the player is more than `STREAM_KEEP_DISTANCE` from its edge, unless the camera still overlaps it. That is at most 16 chunks, which is what the 4×4 atlas holds. Generate, load and rotate run through `realizeChunkLayers` (`public/src/chunk-realize.js`) on a Worker when the runtime has one. Each chunk id and rotation is made once per drive, and every placement of it shares those buffers. A finished chunk integrates only when that cell is off camera, unless the player is already in the neighbouring cell.

### Road layout

The road is laid cell by cell, `STREAM_PATH_AHEAD` cells past the player in both directions. `_allowedExits` keeps it endless with two rules:

- Ahead of the start the road goes south, east or west, never back north. Behind the start it is the mirror image. So the road cannot run into itself.
- After a run east or west, it drops at least one full extra row before it reverses. So any cell next to the player that will become road is already known to be road when its raster loads.

### Race direction

Every road cell stores `inEdge` and `outEdge`, and the race direction is always `inEdge` to `outEdge`. Chunks are authored in one direction but get placed rotated or reversed, so `ChunkedTrack._rebuildSpline` flips a chunk's control points when they start at the exit. Spline tangents then always point along the race direction, and that is what the wrong-way check in `stepRacerPhysics` compares the car against. `findClosestSpline` searches the whole resident road rather than starting from the racer's last index, because indices move whenever a chunk loads or unloads.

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

Weather tint runs per newly loaded chunk (`tintTrackMapForWeather`). The HUD minimap shows the resident window around the car, not a finite overview. `ENDLESSOVERLAY` lists the seed, chunk ids, rotations, sockets, resident count, chunks placed and unloaded, and generate/load times.

Water pools and flood paint should stay at least 32 wu inside a chunk so pool extract does not rewrite a neighbour already on screen.

## Editing chunks

Run `npm run map-editor` and pick **Chunks** at the left of the top bar. The open map is set aside, with its undo history, until you go back to Editing or Studio.

- The 3×3 grid on the right shows which chunk is in each cell. Pick a chunk in the library, then click an empty cell. `bestTurns` turns it so the most roads join.
- Paint, sculpt and place props on the canvas, across seams too. A dot marks each road end: green is joined, yellow is open, red runs into a neighbour with no matching road.
- Cells with the same chunk are linked copies. An edit to one shows in all of them. **Make Copy** gives a cell its own chunk.
- **Rotate 90°** turns the cell on the grid only. The saved chunk keeps its own orientation, because the game rotates chunks itself.
- **Edit Alone** opens one chunk and turns on the Splines tool, to reshape its road.
- **Save Chunks** writes every changed chunk to `custom-chunks/<id>/`. The grid layout is not saved, and changing it clears the undo history.

## Sources

`public/src/map-chunks.js`, `public/src/chunked-track.js`, `public/src/chunk-streamer.js`, `public/src/chunk-realize.js`, `public/src/dev/endless-chunks.js`, `tools/generate-chunks.mjs`, `tools/test-map-chunks.mjs`.

Map editor: `tools/map-editor/public/chunk-grid.js` (`commitLayer`, `commitProps`, `gridSeams`, `bestTurns`), `tools/map-editor/public/chunk-editor.js`, `tools/test-map-editor-modes.mjs`. Chunk save path: `custom-chunks/<id>/`. The editor serves `/custom-chunks` and `/api/chunks`; the game serves `/custom-chunks` from `app.js`.

## Balance

Starter roads use pavement and the shared socket elevation. Field tiles fill the 3×3 neighbourhood off the through-road so the horizon stays ground, not empty OOB, while the path remains the driveable route.

## Limitations

No MIDI sync, park travel, story events, online chunk rooms, or conversion of shipped race maps. Sequencer later tiles still pick straight, technical, or corner. `ENDLESS <chunkId>` only forces the start tile.

## Implementation notes

`ChunkedTrack` is not a rule module and is not in `SIM_COMPAT_HASH`. Mode 7 keeps the one-texture path for every current map. Endless uploads atlas slots with `texSubImage2D`, one new chunk per frame after the first fill (`public/src/chunk-atlas.js`, `mode7-webgl.js`), and samples chunks in software `mode7.js`.
