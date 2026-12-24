# Spline Road Stamping & Terrain Grading Overhaul — Implementation Plan

Status (2026-12-20): Phases 0–5 implemented with the section 10 defaults, plus Cut Taper from Phase 6. Not done: grade anchors, RG16 export, and grading in the `'all'` starter-map stamp (starter terrain is flat, so it makes no difference there). Code: `tools/map-editor/public/road-grade.js` (math), `brushes.js` `gradeSplineHeights`, `editor.js` (controls, preview session, commit, restore records), `spline-editor.js` (bank ticks), `server.mjs` / `track-data-writer.mjs` (`grade`, `stamped`). Test: `node tools/test-road-grade.mjs`. Excavation fix (same day): lanes inside another road now grade (section 3.3), and the readout reports the committed heightmap (`verifyGradeCommit`: requested vs applied Cut, floor px changed, floor vs target error, missed floor px and why). Facts below were read from the working tree before implementation.

---

## 1. What exists today

### 1.1 The stamp path

`Stamp Spline to Track` (`editor.js` `btn-stamp-spline`) → `stampSplineToTrackLayers(state, PAVEMENT, target, opts)` in `tools/map-editor/public/brushes.js`.

- Polyline: `buildTrackSpline(48, mapDef)` (closed) or `buildBranchSpline(points, 48, …)` (open) from `public/src/track-data.js`. Control point *i* is sample `i*48`, and nothing is resampled. Each sample carries `x, y, tx, ty, nx, ny, t/u, heading, halfWidth, wallOffset, terrainMix`. Per-point overrides are eased between points with `smoothstep01`.
- `buildSplineSegments` + `closestOnSegments`: a brute-force scan over every segment for each pixel, with a per-segment AABB reject. It returns `dist` (unsigned), `cx, cy`, `halfWidth`, `wallOffset`, `terrainMix`, `param`, `arcLen`.
- Per pixel, by distance `d` from the centreline:
  - `d ≤ halfWidth`: road surface and visual paint.
  - `halfWidth < d ≤ wallOffset`: shoulder paint.
  - `wallOffset < d ≤ wallOffset + 9`: WALL surface when **Add walls** is on.
- **Heights:** the only height write is the 9 px WALL band, `heightFloat = heightFloat[centreline pixel] + WALL_HEIGHT (7.5)`. The road floor and shoulders are never graded.
- That height read is **order-dependent**: it reads `heightFloat` while writing it.

### 1.2 Controls

- Spline panel (`index.html`):
  - Per active spline: Default Half-Width (12–120) and Default Wall Offset (20–180).
  - Per point: Half-Width, Wall Offset (18–180) and Terrain Mix.
  - Stamp options: Add walls, Center dashes, Edge stripes.
- `bindSplineSizingSlider` writes to `mapDef.trackHalfWidth/wallOffset` (main) or `branch.halfWidth/wallOffset`. That makes it the pattern to reuse for the new spline-wide controls.

### 1.3 Problems the request assumed were not there

| Assumed in the request | Reality |
|---|---|
| Existing **Cut Depth** | **Does not exist** anywhere in the editor, the generator or the map data. It is new work. |
| Smooth Road / Bank Roads checkboxes, possibly ignored by the stamp | `editor.js` (uncommitted) reads `#chk-stamp-smooth` / `#chk-stamp-bank` and passes `smoothRoad`/`bankTurns` to the stamp. **Neither element exists in `index.html`**, and `stampSplineToTrackLayers` **ignores both options**. So they are not respected, and nothing exists to respect. |
| Existing per-point bank slider | `editor.js` (uncommitted) binds `#point-bank` and writes `pt.bank` (0–16, half steps, "outside-edge rise above the centreline, height units"). `server.mjs` and `track-data-writer.mjs` serialize `bank`. `track-data.js` (diablo-bypass) already has `bank: 6` / `bank: 3`. **But `#point-bank` is not in `index.html`.** |
| **Editor loads** | **It currently does not.** `editor.js` imports `getPointBank` and `SPLINE_BANK_MAX` from `brushes.js`, which exports neither. A missing named ES-module import is a link-time SyntaxError, so the whole editor module fails. This looks like a half-applied earlier change: `brushes.js` is unmodified in git. |
| Wall Offset measured from the road edge | It is measured **from the centreline**. `buildTrackSpline` enforces `wallOffset ≥ halfWidth + 4`. The blend width is therefore `wallOffset − halfWidth` (minimum 4 px), and `totalModifiedWidth = 2·wallOffset`. Keep this: every saved map and the game's spline data use it. |
| Existing curvature → banking model | It exists only in `tools/generate-assets.mjs` (procedural built-in maps): `rawBank = clamp(−Δheading(±8 samples) · 2.4, −1, 1)`, box-filtered ±10 samples, edge rise `= bank · 5.8 · bankScale` (plus an `|bank|·1.4` centre lift, which the request forbids). It is index-based, not arc-length-based. The plan reuses its **shape and magnitude**, not its code. |

### 1.4 Physics facts the grading must respect

Source: `public/src/sim/terrain-contact.js` and `sim/constants.js`.

- Heights are 8-bit in the editor. One level = `maxHeight/255` (0.173 wu at 44). Terrain contact deadbands every derivative by one level, and `supportH` bridges terrace steps. The game also reads RG16, but the editor only writes 8-bit.
- The footprint is 9.5 × 5 wu.
- `FOLLOW_SLOPE = 0.85`: steeper ground between samples is a ledge or face, not a slope a wheel follows.
- `faceClimbSlope(lift) = 0.85 + (lift − 0.5)·0.44`. That is 0.85 at Lift factor 0.5 and 1.29 at 1.5, measured over `FLANK_PROBE = 3.5` wu. Steeper rises are faces: `sweepFace` stops the car, with flank damage above 32 wu/s.
- Gap surfing (physics overhaul §6.3) means:
  - gravity is projected along cross slope, with no centring force;
  - walls a car can ride must stay **below FOLLOW_SLOPE**;
  - walls meant to trap must exceed `faceClimbSlope` for the builds they should trap.
- A **crease** (abrupt grade change) at the wall toe reads as `kink`/roughness, which means belly and roughness damage. A wall profile with zero slope at the toe avoids that.

### 1.5 Constraints

- Nothing in `public/src/` needs to change. The grading module lives in the editor. `track-data.js` is not in `RULE_MODULES`, so new editor-only map fields do not move `SIM_COMPAT_HASH`. No vehicle physics change.
- Regrading a **built-in** `MAPS` map changes its PNGs, and so its `trackDigest`. That is map content, handled like any map edit: re-measure `MAP_PAR_TIMES` (both copies) and run `physics-lab/matrix.mjs` for that map. Also note that `npm run generate-assets` regenerates built-in maps procedurally and **overwrites editor stamping** on them. That hazard already exists.
- Do not regenerate or reuse the Proving Ground gap lanes (D02–D05). They are versioned and pinned.

---

## 2. Data model

All fields are editor-only. The game reads only the PNGs. A missing field means its default, so every existing map loads unchanged.

| Field | Lives on | Type / range | Default |
|---|---|---|---|
| `grade.smooth` | `mapDef` (main), each `branch` | bool | `false` |
| `grade.smoothStrength` | same | 0–1 (UI 0–100 %) | `0.5` |
| `grade.bank` | same | bool | `false` |
| `grade.cutDepth` | same | 0–20 height units, 0.5 steps | `0` |
| `grade.cutTaper` *(Phase 6)* | same | wu of arc, 0 = off | `0` |
| `bank` | each control point | 0–16 height units, 0.5 steps (existing field and units) | absent = 0 |
| `stamped` | `mapDef` / `branch` | `{ cutDepth, smooth, smoothStrength }` written on commit | absent |

- **`bank` units are kept.** `bank` is the outside-edge rise in height units at **full curvature**. The effective rise is that times a curvature factor in [−1, 1], so a point on a straight gets 0 whatever its value. A value of 6 is about what the built-in maps' generator produces (5.8 × bankScale). The slider label shows the rise and the resulting angle at that point's width (existing `formatBankLabel`).
- Toggling `grade.smooth` or `grade.bank` never touches `smoothStrength` or any point's `bank`.
- `interpolatePointOverrides` already averages `bank` when a point is inserted. Keep it.
- Serialization:
  - `server.mjs` `serializeEditableMapDef`: add `grade` and `stamped` to the main map and to each branch, clamped like the other fields.
  - `track-data-writer.mjs`: same for `formatBranches` and the map-level entries.
  - `serializePoint` / `formatPointObj` already handle `bank`.

---

## 3. Grading math

The new pure module `tools/map-editor/public/road-grade.js` has no DOM and no `/shared/` import: callers pass in the polyline and a height sampler. Node tests import it directly.

**Rule 1: read only the snapshot.** Every height read comes from a snapshot `S` (Float32, taken once per preview session). Every write goes to an output buffer `O`. `O` is never read. Cut Depth is applied once, in one place.

**Rule 2: inverse mapping.** Iterate output pixels, find each pixel's nearest centreline point, and evaluate the cross-section function there. Do not sweep cross-sections forward. Every pixel gets exactly one value. That gives no holes, no double-writes and no seams at polyline vertices or on the outside of curves.

### 3.1 Centreline profile (once per preview)

- Polyline `P` = the same 48-samples-per-segment spline the stamp already uses, with cumulative chord arc `A`, total length `L`, and step `Δs = 1 wu`.
- Original profile: `h0[k] = bilinear(S, P(k·Δs))`.

**Step 1. Baseline** (`τ = s/L`):

- open spline: `base(s) = lerp(h0(0), h0(L), τ)`
- closed loop: both ends are the start point, so `base(s) = h0(0)`. See Decision 1.

**Step 2. Smoothing.**

- `kS = grade.smooth ? grade.smoothStrength : 0`
- `g(s) = lerp(h0(s), base(s), kS)`

Smoothing is the whole-spline endpoint grade, not a moving average and not per segment, so a control point on a hilltop cannot pin the hill. Results do not depend on point density because everything is indexed by arc length.

**Step 3. Cut.**

- `road(s) = g(s) − cutDepth · taper(s)`, where `taper ≡ 1` until Phase 6.

**Step 4. Bank.** Signed cross-slope `σ`, where `σ ≈ tan(angle)`.

- Heading `θ(s)` is unwrapped. Per control point *i* at arc `sᵢ`: `κᵢ = (θ(sᵢ+W) − θ(sᵢ−W)) / 2W`, with `W = 24 wu`, clamped to the spline's ends when open. The window lets a point slightly off the apex still read its curve.
- `cᵢ = clamp(κᵢ · R_FULL, −1, 1)`, `R_FULL = 240 wu`. This is the radius that reaches full bank, calibrated to the generator's `2.4 × Δheading(±8 samples)` at typical point spacing. Phase 1 checks it against a built-in map.
- `σᵢ = grade.bank ? clamp(cᵢ · bankᵢ / hwᵢ, −σMAX, σMAX) : 0`, with `σMAX = 0.5` (≈ 27°). That keeps a banked floor well under `FOLLOW_SLOPE`. Without it, `bank 16` on a 17 px dirt branch (slope 0.94) would make the floor itself a ledge. Clamped points are flagged in the UI.
- Between points: `σ(s) = σᵢ + (σᵢ₊₁ − σᵢ) · smoothstep((s − sᵢ)/(sᵢ₊₁ − sᵢ))`. This is the same easing `buildTrackSpline` uses for width. It is arc-length based, never overshoots, and goes linearly through 0 between opposite banks. Open-spline ends hold their value.
- Sign: the outside edge rises. A unit test on a left and a right curve pins it.
- Bank off means `σ ≡ 0`, whatever the curvature, `bank` values, smoothing, cut or terrain.

### 3.2 Per pixel

The nearest polyline point (existing `closestOnSegments`) gives `s, d, hw(s), wo(s)`. Add `side = sign(cross(segDir, p − a))`, and set `lat = side · d`.

| Region | Height `O(p)` |
|---|---|
| Floor, `d ≤ hw` | `road(s) + lat · σ(s)` |
| Blend, `hw < d < wo` | `e = road(s) + side · hw · σ(s)` (that side's edge, bank included); `f = smoothstep((d − hw)/(wo − hw))`; `O = e + (S(p) − e) · f` |
| Wall band, `wo ≤ d ≤ wo+9` (Add walls only) | `max(e, S(rim)) + WALL_HEIGHT`, where `rim = c + side·n·wo` (blend end, never raised by this stamp) |
| Beyond | untouched |

Then `O` is clamped to `[0, maxHeight]`, and clipped pixels are counted and reported.

Why these choices:

- **The blend target is `S(p)` per pixel, not one rim sample.** It equals the original terrain at the outer boundary, as the request requires. It stays continuous with untouched terrain even on the inside of tight bends, where normals converge and one rim sample per pixel would seam.
  - Wall height comes out as whatever the edge-to-terrain difference really is: cut plus excavation from smoothing, tall on one side of a hillside and short on the other, or an embankment where the road sits above the ground.
- **The falloff is smoothstep.** Its slope is zero at the toe, so there is no crease, so no kink or roughness damage where floor meets wall, and riding up the wall is gradual: a surfing groove. The rim is rounded too.
  - Peak wall slope = `1.5 · Δh / (wo − hw)`.
  - Linear falloff would crease the toe.
  - Both the wall shape and the floor-to-wall transition are now designed, not accidental.
- **The wall band is anchored to the rim, not to `S(p)`.** Re-stamping over an existing wall therefore does not stack 7.5 again. The current code's read of the centreline pixel would read the freshly cut floor.

### 3.3 Overlaps between splines

Protection is decided by geometry, using the other splines' segment lists (already built for walls):

- **A stamp's blend and wall regions never write onto another spline's road floor** (`d_other ≤ hw_other`).
- **A branch's road floor never writes onto the main spline's floor where it crosses it.** The main floor always writes.
- **Lanes are the exception** (added after the excavation diagnosis): where a road's floor overlaps another road's floor while running along it, that road is a lane of the other (a rut inside a wide road), and its floor, blend and cut write over the other road's floor. Each continuous stretch of overlap is judged by its length-weighted mean angle (`LANE_MAX_ANGLE_DEG` = 45 in brushes.js), so a rut that wanders across the road is still a lane, and a crossing is steep throughout. Without this, a branch drawn inside the main road had its whole cut cancelled (velocity-flats-custom's rut: 98% of its pixels were protected) and the stamp looked like paint on the old ground.
- Junctions work out by themselves:
  - Branch endpoints are sampled from current terrain, so a branch stamped after the main road starts at the main road's graded height.
  - Where the floors overlap, the main road keeps its grade.
- The preview flags any protected boundary with a step of more than one height level. Banked main road at a junction is the usual cause.
- Within one spline, the nearest point is unique per pixel, so tight bends and loops cannot double-cut.
  - Where the corridor overlaps itself (bend radius < `wo`) and the two candidate profile heights differ by more than one level, the pixel is flagged ("self-overlap").
- Documented order: stamp main, then branches. Re-stamping main later leaves branch floors intact.

### 3.4 Wall readout for gap design

The readout is computed by sampling `O` with the physics' own probe length (3.5 wu) on both walls. Each side is classified with constants imported from `/shared/sim/terrain-contact.js`:

| Peak slope | Meaning in physics v5 |
|---|---|
| < 0.6 | Surfable groove wall: cars ride up and cross-slope gravity returns them |
| 0.6 – 0.85 | Steep but followable |
| 0.85 – 1.29 | Face for low-lift builds, climbable as Lift rises (`faceClimbSlope`) |
| > 1.29 | Face for every build (stop, plus flank damage above 32 wu/s) |

Example with Δh = 5:

| blend width | peak slope | class |
|---|---|---|
| 4 | 1.88 | face for all |
| 8 | 0.94 | face for low lift |
| 12 | 0.63 | steep but followable |
| 24 | 0.31 | gentle groove |

These are the "narrow/deep vs. wide/gradual" knobs in the request, made measurable.

Section 8 of the request is reproduced exactly. For example, hill 20, 50 %, cut 5 gives B = 20 + (0 − 20)·0.5 − 5 = 5. Wall Offset and bank enter only after `road(s)`, so they cannot change those centreline values.

---

## 4. Editor UI (`index.html`, `editor.js`, `editor.css`)

### 4.1 Road Grading group

It goes in the Spline panel, under Default Wall Offset, and is bound to the active spline through a `bindSplineGradeControl` written like `bindSplineSizingSlider`:

- `[x] Smooth Road`, then `Smooth Strength 0–100 %`. The slider is `disabled` and dimmed when unchecked, but keeps its value.
- `[x] Bank Roads`
- `Cut Depth 0–20` (label shows units and ≈ car heights). Always enabled.
- Readout lines:
  - left/right wall class (§3.4)
  - max cut / max fill
  - clipped pixels
  - flagged junction or self-overlap steps
  - clamped bank points

### 4.2 Selected point

- Add `Point Bank 0–16` to `#selected-point-controls`. The existing uncommitted handler already writes `pt.bank`, handles undo and shows the label.
- Disabled and dimmed while the active spline's Bank Roads is off.
- The label shows `rise (≈ angle) · curve L/R/straight`, so a designer can see why a high value on a straight gives nothing.
- `Reset Point to Spline Default` already clears `bank`.

### 4.3 Stamp options

- Add `[x] Grade terrain` (default on). Off keeps today's paint-only stamp for repaint-only passes over a sculpted corridor. See Decision 3.
- Add `[x] Preview grading`.

### 4.4 Overlay (`spline-editor.js`)

- Draw a short tick at each point with an effective bank, pointing to the low side.
- Tint the corridor by cut (red) and fill (blue) while previewing.

---

## 5. Preview, undo and re-stamping

### 5.1 Preview session (`editor.js`)

- **Open** a session on the first grading-control change, point drag or point-bank change in spline mode, while Preview is on.
  - Take `S = heightFloat.slice()`. That is 4 MB at 1024² and 16 MB at 2048².
- **Recompute** (rAF, debounced about 80 ms):
  - restore the previous rect from `S`;
  - grade the new rect from `S` into `heightFloat`;
  - refresh the heatmap rect and call `sync3DThrottled`.
  - The 3D viewport and heatmap read `heightFloat` directly, so there is no extra terrain representation.
- **Commit** (Stamp button):
  - paint the surface and map;
  - `pushUndo({ height: S, map, surface })` using the existing snapshot format;
  - write `stamped`;
  - close the session.
- **Cancel**: restore the rect from `S`. These all cancel the session:
  - Esc
  - switching spline target or mode
  - toggling Preview off
  - Undo/Redo
  - loading another map
- **Save:** never with an open session. Save first commits or cancels, with a prompt, so preview heights cannot reach a PNG.

### 5.2 No accumulation across commits

- **In one editor session**, keep per-spline restore records in memory: `{ rect, before: Float32Array, heightGen }`.
  - `heightGen` is a counter bumped by every height edit: sculpt, gradient, stamp, undo/redo, max-height rescale.
  - When a spline is re-previewed and `heightGen` has not moved since its commit, `S` takes the record's `before` heights in its rect. Re-stamping is then exactly idempotent: cut, smoothing and wall blends do not compound.
  - If other height edits happened since, grade from current terrain and say so.
- **Across sessions**, see Decision 2. The default is a confirm on re-stamp when `stamped` exists:
  - "This road was already graded (cut 5, smooth 50 %). Grading again starts from the current ground: cut and smoothing will add up."
  - Buttons: **Re-level only** (cut 0, smoothing off for this stamp) / **Grade again** / **Cancel**.

---

## 6. Performance

- **Segment lookup** is the cost. A main loop of about 500 segments against about 1 M corridor pixels takes roughly a second with AABB rejects alone, which is too slow for a live preview.
  - Add a uniform grid (16 px cells) of segment indices, padded by `max(wo) + 9`. Each pixel then tests a handful of segments.
  - Target ≤ 50 ms per recompute on 1024² for the main loop, and ≤ 10 ms for a branch. Phase 4 measures this.
- **Profiles** are O(L) at 1 wu.
- **Bilinear sampling** happens only for the centreline and rim; pixels read `S(p)` directly.
- **During point drag**, keep the full recompute but debounced. If the measured cost misses the target, recompute only the rect of the arc range whose profile changed:
  - geometry change: the segments around the point;
  - smoothing toggle: the whole spline.
- **3D**: use the existing `sync3DThrottled`. Do not rebuild scenery during preview.

---

## 7. Edge cases

1. **Closed loop at 100 %** goes flat at start-line height. On a hilly map that means huge cuts and fills, plus clipping at 0 or `maxHeight`. The readout shows it. Decision 1.
2. **Clipping:** the floor below 0 (deep cut on low ground) or the wall band above `maxHeight`. Counted and shown, never silent. Fix with the existing max-height rescale or a shallower cut.
3. **Branch mouth with Cut Depth > 0:** without a taper, the branch floor sits `cutDepth` below the main road at the mouth. That is a step, and at more than about 3 units, a face. The preview flags it. Phase 6 taper fixes it (Decision 4).
4. **Bank at a junction:** the level branch floor meets a banked main floor. Flagged step. Advice: bank 0 on points next to junctions.
5. **Tight bend, radius < wo:** the inside corridor overlaps itself. The nearest point stays unique, and steps above one level are flagged.
6. **Bank clamp:** `σMAX = 0.5`. Narrow dirt branches hit it first. Flagged per point.
7. **8-bit quantization:** a level floor is exactly one grey level per cross-section. Bank and grade make terraces of 0.17 wu, which the contact deadband and `supportH` absorb. No dithering, because it would add lateral noise.
8. **Wall Offset at its minimum:** blend width is `wo − hw ≥ 4` (existing clamp). This is the sharpest wall the editor allows, a face for every build at Δh ≥ 2. It is not literally 0. The `wo − hw ≤ 0.5` case is still guarded against divide-by-zero.
9. **Pit strips laterally outside the floor:** they sit in the blend region and get a sloped surface. Warn when a pit strip's lateral + halfWid exceeds `hw`.
10. **Structures and dummy cars in the corridor:** they re-seat at runtime (lowest-ground seating). The scenery layer is untouched.
11. **`target = 'all'`** (new starter map): grade main, then each branch in index order, through the same function.
12. **Built-in maps:** `generate-assets` would overwrite the grading (§1.5).

---

## 8. Phases

| Phase | Scope | Files |
|---|---|---|
| **0. Repair** | Make the editor load: export `SPLINE_BANK_MAX` (16) and `getPointBank` (from `road-grade.js`, re-exported by `brushes.js`) and add the `#point-bank` row to `index.html`. Remove the dead `chk-stamp-smooth`/`chk-stamp-bank` reads, which Phase 3 replaces with per-spline fields. | `brushes.js`, `index.html`, `editor.js` |
| **1. Grading core** | `road-grade.js`: profile, smoothing, cut, curvature, per-point bank interpolation, cross-section function, wall readout, constants. Tests in §9.1. No UI. | `road-grade.js` (new), `tools/test-road-grade.mjs` (new) |
| **2. Stamp integration** | Split the stamp into `paintSplineLayers` (today's paint, unchanged) and `gradeSplineHeights(state, target, opts, S, O)`. Add `side` to `closestOnSegments`, the segment grid, overlap protection, the wall band anchored to the rim, the Grade terrain option, the `grade`/`stamped` data model and serializers. | `brushes.js`, `editor.js`, `server.mjs`, `track-data-writer.mjs` |
| **3. UI** | Road Grading group, point bank row, dimming, readouts, overlay ticks and tint. | `index.html`, `editor.css`, `editor.js`, `spline-editor.js` |
| **4. Preview & undo** | Snapshot sessions, cancel paths, save guard, restore records, `heightGen`, re-stamp confirm. Measure performance; add arc-range recompute if needed. | `editor.js` |
| **5. Physics verification** | §9.2. No physics edits. If a built-in map gets regraded: par times, matrix. | `tools/test-road-grade.mjs` |
| **6. Optional** | Cut entrance/exit taper (`grade.cutTaper`, smoothstep over arc, default on for branches if approved). Grade anchors (a per-point flag; baseline piecewise-linear between anchors; fixes edge case 1). RG16 height export from the editor (smooth banks and grades; the game already reads it). | `road-grade.js`, UI, serializers, `server.mjs` |

Docs: add the new test to `AGENTS.md` (Commands). Add a short "Road grading / gap channels" note to `MECHANICS.md` track specs giving the §3.4 slope classes.

---

## 9. Acceptance tests

### 9.1 `tools/test-road-grade.mjs`

Node, on synthetic 512² heightmaps, through the same `road-grade.js` and grading entry point the editor uses.

1. **Request §8 tables:** all 12 rows, exact in float, and within ±1 level after 8-bit encoding.
2. **Toggle matrix** (Smooth off/on × Bank off/on), with cut 0/5 and blend width 4/12/40 in every combination:
   - Smooth off at strength 1.0 gives **byte-identical** output to strength 0.
   - Bank off with every `bank = 16` gives byte-identical output to all `bank = 0`.
   - Toggles leave stored values untouched.
3. **Level floor:** every floor pixel of an unbanked stamp equals `road(s)` to 1e-6. Left edge, centre and right edge are equal per cross-section on the hillside, the valley and the winding cases.
4. **Smoothing:**
   - 100 % makes intermediate terrain irrelevant (hill and valley give the same result).
   - 50 % halves deviations.
   - Unequal endpoints give a constant grade.
   - The same path with 4 vs. 16 control points (collinear inserts) gives profiles within 1e-3 (density independence).
5. **Cut:**
   - It lowers `road(s)` uniformly without changing the grade.
   - 10 preview recomputes with changing parameters, then a commit, equals a single commit.
   - An in-session re-stamp is idempotent.
6. **Wall Offset:**
   - Floor and centreline are unchanged as `wo` varies.
   - The blend region is exactly `(hw, wo)`.
   - Pixels beyond `wo` (and beyond the wall band) are bit-identical to `S`.
   - Wall height equals the edge-to-terrain difference, including smoothing excavation (cut 5 + 10 excavated ≈ 15).
   - Asymmetric hillside walls and embankments behave as described.
7. **Bank:**
   - A spline with straights, a left curve, a right curve and an S-curve: the sign follows the curve; straights give 0 at any `bank`; the S-curve passes through 0 between points with no overshoot.
   - Changing one point changes `σ` only on its two neighbouring segments, and no other point's `bank`.
   - The centreline is unchanged by bank.
   - Edges equal `road ± hw·σ`, and walls blend from each banked edge.
   - The clamp works.
8. **Overlaps:**
   - A branch blend never alters main floor pixels.
   - A main re-stamp keeps branch floors.
   - A hairpin gives no NaN and no spike: max floor gradient ≤ profile grade + bank + one level.
9. **Clipping** counts are correct at 0 and `maxHeight`.
10. `SIM_COMPAT_HASH` is unchanged by the whole overhaul (assert against the value recorded in Phase 0).

### 9.2 Physics (same test file, `--physics`)

Build `Track`s from graded synthetic maps (the same PNG path `test-proving-ground.mjs` uses), then:

- **Footprint along unbanked floors:** `cross` = 0 after the deadband, `roughness` = 0, `ledge` false, and no `kink` at the wall toe for blend ≥ 8. On banked floors, `cross ≈ σ`.
- **Scripted centreline driver** through a channel set (shallow/deep × narrow/wide × gradual/steep walls × banked curve, dry), with the physics-lab reference builds:
  - no unintended airborne frames;
  - no flank events and no geometry damage on the floor at race speed.
- **Perturbed-line driver:**
  - flank and cross-slope events only in the wall zone;
  - on surfable walls (< 0.6) the car returns to the floor without steering help;
  - on faces, low-lift builds stop and high-lift builds climb exactly where `faceClimbSlope` predicts.
- The AI completes a lap on a graded test loop (the climb-check style trap report is informational).

### 9.3 Manual editor checklist

- Disabled and dimmed states.
- Preview follows every control (both checkboxes, strength, cut, width, wall offset, point bank, point drag).
- Esc / target switch / undo cancel the preview.
- Save while previewing prompts.
- Undo/redo of a commit.
- Reload keeps all `grade` fields and per-point `bank`.
- The re-stamp confirm appears after reload.
- The 3D view matches the heatmap.
- Drive the stamped map in Practice.

---

## 10. Decisions for you (the defaults are what the plan assumes)

1. **Closed main loop at 100 % smoothing.** Default: follow the request literally (flat at start-line height), with clipping shown, and add **grade anchors** in Phase 6. Alternative: use the profile's mean height as the loop baseline.
2. **Re-stamping in a later session.** Default: exact idempotence within a session, and a confirm dialog with "Re-level only" across sessions. Alternative: an editor-only pre-grade height sidecar per map (fully idempotent, more files, and conflicts with sculpting done after a stamp).
3. **`Grade terrain` stamp option** (default on) to keep paint-only re-stamps possible. The request makes leveling mandatory whenever a road is stamped. This only lets a stamp be paint-only.
4. **Cut taper for branches.** Default: Phase 6, flagged in the preview until then. Alternative: pull it into Phase 2, because any branch with Cut Depth > 0 otherwise meets the main road at a step.
5. **Keep `bank` in height units** (0–16, already in saved maps) rather than a 0–100 % slider. The label shows both the rise and the angle.
