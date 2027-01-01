# Trigger gates and doodads

Maps can fire presentation actions when a car enters or leaves a polygon. Gates, cameras, lamp switches, emitter play/stop, and weather changes do not enter the race simulation or the compat hash.

## Gates

A gate is a named polygon on `mapDef.triggerGates`. Point-in-polygon lives in [`public/src/trigger-gates.js`](../../public/src/trigger-gates.js) (`pointInPolygon`, `normalizeTriggerGates`). The Map Editor **Gates** mode drags vertices, inserts a point on an edge click, and deletes a vertex on right-click.

Who, output, and extra conditions are stored on each doodad binding, not on the gate. [`racerMatchesWho`](../../public/src/trigger-gates.js) filters Player 1, Player 2, any player, bots, or anyone. [`conditionsPass`](../../public/src/trigger-gates.js) tests lap, race time, integrity, and airborne height.

## Doodads

[`ensureMapDoodads`](../../public/src/doodads.js) assigns stable ids on structures, dummy cars, flag poles, light posts, sound emitters, cameras, and the built-in weather controller. Action catalogs (`CAMERA_ACTIONS`, `LIGHT_ACTIONS`, `SOUND_ACTIONS`, `WEATHER_ACTIONS`) live in the same file.

[`stepDoodadRuntime`](../../public/src/doodad-runtime.js) runs from `main.js` after the chase cameras update, during countdown, racing, and the finish. It does not run inside `stepWorld`.

## Cameras

A camera pose is the editor 3D fly-through (`x`, `y`, `z`, `angle`, `pitchY`). **Place Camera here** copies that pose onto `mapDef.cameras`. Actions: transition to, transition from, view from, stop viewing, snapshot. [`displayCameraFor`](../../public/src/doodad-runtime.js) overlays the cinematic pose while the chase cam keeps updating underneath. Snapshot downloads `#game-canvas` when the host allows a file write.

## Lights, sounds, weather

[`lightPostGain`](../../public/src/light-post-render.js) returns 0 when `lampOff` is set. Sound emitters keep `startOn` and `looping` in [`normalizeSoundEmitterDef`](../../public/src/sound-emitters.js). The weather controller calls the existing live-weather path in local sessions.

## Authoring

Run `npm run map-editor` and pick **Studio** at the left of the top bar. The left sidebar has the Gates, Cameras, Props and Structures tools. The right sidebar lists every gate (with the number of triggers that use it), every doodad, and the weather controller. Click a row to select that item and edit it on the left. **+ New Gate** starts a polygon: click its corners, then press Enter.

Trigger bindings are shown in Studio only. **Editing** mode has the mapping tools, map info, branches and pit strips. Both modes work on the same open map. The mode list is `UI_MODES` in [`ui-modes.js`](../../tools/map-editor/public/ui-modes.js).

```bash
node tools/test-trigger-gates.mjs
```
