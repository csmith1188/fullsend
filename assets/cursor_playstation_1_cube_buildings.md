# PlayStation 1 cube buildings
_Exported on 12/5/2026 at 07:49:40 EST from Grok Build (3.33.23)_

---

**User**

how would you go about adding cube buildings that align with the ground and have specific texturemapped sides and peaked/slanted roofs in a playstation 1 style?

---

**Grok Build**

Because *Full Send* already has a **WebGL 2 renderer with a real hardware depth buffer** (`public/src/mode7-webgl.js`) alongside the 2D Canvas fallback (`public/src/mode7.js`), you don't need to fake buildings with 16-angle sprites—you can render **actual low-poly 3D meshes** that share the exact same camera projection, Z-buffer, weather, headlights, and fog as the terrain.

Here is how to architect it end-to-end.

---

### 1. Match the Exact Mode 7 Camera Projection
Both `mode7.js` and `mode7-webgl.js` project any 3D world point `(wx, wy, wz)` (where `wz` is heightmap elevation) using:

```js
// Camera-space forward (z) and lateral (lat)
const dx = wx - camX;
const dy = wy - camY;
const z   = dx * fx + dy * fy; // fx = cos(camAngle), fy = sin(camAngle)
const lat = dx * rx + dy * ry; // rx = -fy, ry = fx

// Screen-space pixel coordinates
const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
const sy = horizonY  + ((camZ - wz) * focalY) / z;
```

In WebGL 2 (`public/src/mode7-webgl.js`), `TERRAIN_FS` writes depth using:
```glsl
float ndcZ = (Z_FAR + Z_NEAR - (2.0 * Z_NEAR * Z_FAR) / z) / (Z_FAR - Z_NEAR);
gl_FragDepth = ndcZ * 0.5 + 0.5;
```

To make 3D building triangles clip cleanly at the near plane (`z = Z_NEAR = 4.0`) **and** line up pixel-for-pixel with the terrain depth buffer, compute `gl_Position` in clip space by keeping `w = z` instead of dividing by `z` yourself:

```glsl
// Vertex shader (BUILDING_VS)
vec2 d = aWorldPos.xy - uCamPos.xy;
float z   = dot(d, uCamBasis.xy); // forward
float lat = dot(d, uCamBasis.zw); // right

// Convert screen formulas to clip space (multiply NDC by w = z)
float clipX = (2.0 * lat * focalX) / (vpW * fovScale);
float clipY = (1.0 - 2.0 * horizonY / vpH) * z
            - (2.0 * (uCamPos.z - aWorldPos.z) * focalY) / vpH;
float clipZ = ((Z_FAR + Z_NEAR) * z - 2.0 * Z_NEAR * Z_FAR) / (Z_FAR - Z_NEAR);

gl_Position = vec4(clipX, clipY, clipZ, z);
```

Because `gl_Position.w = z`, the GPU automatically performs true 3D frustum/near-plane clipping (so walls never invert when a corner passes behind the camera) and produces the exact same depth values as `TERRAIN_FS` and `depthFromZ()` in `mode7-webgl.js`.

---

### 2. Aligning Buildings to Uneven Ground (The PS1 Foundation Skirt)
On a heightmap track, the 4 corners of a building footprint `(c0..c3)` may sit at slightly different elevations. Real buildings stay vertically plumb rather than tilting like a car, so the classic PS1 trick (*Gran Turismo*, *Ridge Racer*, *Driver*) is a **foundation skirt**:

1. Sample `track.getHeightAt(x, y)` at all 4 base corners `(h0, h1, h2, h3)`.
2. Set the main floor level to `baseZ = Math.max(h0, h1, h2, h3)` (or the center height) so doors, windows, and eaves stay level.
3. Extend the wall geometry downward to `skirtZ = Math.min(h0, h1, h2, h3) - 1.5` (below the lowest corner).
4. Let the terrain Z-buffer slice the bottom of the walls naturally along the exact ground slope—zero floating gaps, zero Z-fighting, and it even looks like a concrete foundation on hillsides.

---

### 3. Building Data Model & Procedural Mesh Generation
Add a `buildings` array to map definitions in `public/src/track-data.js`:

```js
{
  x: 520, y: 410,
  w: 28, d: 20, h: 16,      // footprint width, depth, wall height
  yaw: Math.PI * 0.25,      // rotation in world XY
  roofType: 'gable',        // 'flat' | 'gable' | 'shed' | 'hip'
  roofH: 7,                 // peak/slant height above walls
  overhang: 1.2,            // roof eaves overhang
  faces: {
    front: 'garage_door',   // UV tile IDs in your building texture atlas
    back:  'brick_plain',
    left:  'brick_window',
    right: 'brick_window',
    roof:  'metal_ribbed',
    gable: 'wood_siding',
  }
}
```

When a map loads (`setMapAssets()`), bake all buildings into a single static vertex buffer (VAO/VBO) with attributes `(aWorldPos, aNormal, aUV, aShade)`:

- **4 Walls**: 4 quads (8 triangles), outward-facing winding so `gl.CULL_FACE` skips backfaces for free. Each wall maps to its own `(u0, v0, u1, v1)` rectangle in a single **building texture atlas** (e.g. `256×256` made of `32×32` or `64×64` pixel-art tiles).
- **Peaked (Gable) Roof**:
  - 2 sloped rectangular quads meeting at a center ridge at `z = baseZ + h + roofH` (extended slightly by `overhang`).
  - 2 triangular gable-end fills closing the front and back peaks between the wall top and the ridge.
- **Slanted (Shed) Roof**:
  - Front wall top at `baseZ + h + roofH`, back wall top at `baseZ + h`, 2 trapezoidal side walls, and 1 sloped roof quad on top.
- **Hip / Pyramid Roof**:
  - 4 triangular (or 2 trapezoid + 2 triangle) faces converging to a central ridge or apex.

---

### 4. Nailing the PlayStation 1 Style
WebGL 2 makes every signature PS1 visual trait trivial to toggle and tune:

1. **Affine Texture Mapping (PS1 texture warp)**:
   In GLSL ES 3.00, just add the `noperspective` qualifier to your UV varying:
   ```glsl
   // Vertex shader
   noperspective out vec2 vUV;
   // Fragment shader
   noperspective in vec2 vUV;
   ```
   That single keyword disables perspective-correct UV interpolation—the exact hardware quirk of the PS1 GTE. If large walls warp *too* aggressively up close, subdivide each wall into a `2×2` grid of quads (just like PS1 games did for nearby geometry).
2. **Vertex Snapping (PS1 integer-screen jitter)** *(optional)*:
   In the vertex shader, snap the projected vertex to the `480×270` pixel grid:
   ```glsl
   vec2 ndc = gl_Position.xy / gl_Position.w;
   vec2 px = floor((ndc * 0.5 + 0.5) * uProj.xy + 0.5);
   gl_Position.xy = ((px / uProj.xy) * 2.0 - 1.0) * gl_Position.w;
   ```
3. **Crisp Low-Res Textures**:
   Upload the building atlas with `gl.NEAREST` for both `TEXTURE_MIN_FILTER` and `TEXTURE_MAG_FILTER`, no mipmaps. Keep textures `32×32` or `64×64` per tile with limited palettes (you can generate them procedurally in `tools/generate-assets.mjs` or author a PNG in `public/assets/`).
4. **PS1 Gouraud / Flat Face Shading + Weather & Headlights**:
   - Bake a directional sun multiplier per face normal into a vertex attribute (e.g. roof `1.0`, south/east `0.94`, west `0.78`, north `0.64`) so adjacent walls read cleanly as 3D forms.
   - In `BUILDING_FS`, apply the exact same `uAmbient`, `uSpotOriginDir` headlight cones, and `uFogStart`/`uFogRange`/`uFogColor` math already in `TERRAIN_FS` (`public/src/mode7-webgl.js:260-305`) so buildings light up in your headlights at night and fade into rain/hell fog identically to the ground.

---

### 5. Render Pass Order & 2D Fallback
- **In `public/src/mode7-webgl.js`**:
  1. Skybox (`depthMask(false)`)
  2. Terrain (`depthMask(true)`, `DEPTH_TEST`)
  3. **Buildings** (`depthMask(true)`, `DEPTH_TEST`, `CULL_FACE` — single draw call for the whole map!)
  4. Billboards (racers, trees, boulders, shadows, particles — `DEPTH_TEST` against both terrain **and** buildings automatically)
  5. Rain overlay
- **In `public/src/mode7.js` (2D Canvas fallback)**:
  - Project each building face's vertices with the same `sx`/`sy` math, clip polygons against `z >= 4.0`, backface-cull in 2D, sort faces back-to-front, and draw textured triangles via the standard 2D Canvas affine transform (`ctx.save(); ctx.beginPath(); ... ctx.clip(); ctx.setTransform(...); ctx.drawImage(...); ctx.restore();`)—which is naturally affine-mapped like a PS1—clipped against `this.depthBuffer` the same way billboards are.
- **Physics / Collisions (`public/src/physics.js`)**:
  - Keep building footprints as simple 2D oriented bounding boxes (OBBs) in `Track` (transform racer `(x, y)` into the building's local `yaw` space and clamp/bounce against `[-w/2, w/2] × [-d/2, d/2]`). That also makes it easy to add "enter building" trigger zones in front of doors for a drivable hub map.

