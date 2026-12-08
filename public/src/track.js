// Track runtime: surface pixel lookup, spline waypoints, progress/lap math,
// boost pad positions, and starting grid layout.

import {
  MAPS,
  SURFACE_TYPES,
  SCENERY_TYPES,
  buildTrackSpline,
  buildBranchSpline,
  sampleSplineAtT,
  getBranchTerrainMix,
} from './track-data.js';

export class Track {
  constructor(trackSurface, trackHeight, mapDef = MAPS[0], trackMud = null, trackScenery = null) {
    this.mapDef = mapDef;
    this.width = trackSurface.width;
    this.height = trackSurface.height;
    this.surfaceData = trackSurface.data;
    this.mudData = trackMud ? trackMud.data : null;
    this.isRain = Boolean(this.mudData);
    this.heightValues = trackHeight ? trackHeight.values : null;
    this.heightW = trackHeight ? trackHeight.width : this.width;
    this.heightH = trackHeight ? trackHeight.height : this.height;
    this.spline = buildTrackSpline(28, mapDef);
    this.totalLength = 0;
    for (let i = 0; i < this.spline.length; i++) {
      const a = this.spline[i];
      const b = this.spline[(i + 1) % this.spline.length];
      this.totalLength += Math.hypot(b.x - a.x, b.y - a.y);
    }

    this.branches = (mapDef.branches || []).map((bDef, branchIndex) => {
      const defHalfW = bDef.halfWidth ?? 26;
      const defWallOff = bDef.wallOffset ?? 44;
      const terrainMix = getBranchTerrainMix(bDef);
      const pts = buildBranchSpline(bDef.points, 24, { halfWidth: defHalfW, wallOffset: defWallOff, terrainMix });
      let length = 0;
      for (let i = 0; i < pts.length; i++) {
        pts[i].heading = Math.atan2(pts[i].ty, pts[i].tx);
        if (i > 0) {
          length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        }
      }
      const entry = this.findClosestSpline(pts[0].x, pts[0].y);
      const exit = this.findClosestSpline(pts[pts.length - 1].x, pts[pts.length - 1].y);
      let mainSpanT = exit.t - entry.t;
      if (mainSpanT <= 0) mainSpanT += 1;
      const mainSegLength = mainSpanT * this.totalLength;

      const probePt = pts[Math.min(5, pts.length - 1)];
      const probeClosest = this.findClosestSpline(probePt.x, probePt.y, entry.index);
      const entrySide = Math.sign(probeClosest.lateral || entry.lateral) || 1;

      let entryAngleDiff = pts[0].heading - entry.point.heading;
      while (entryAngleDiff > Math.PI) entryAngleDiff -= Math.PI * 2;
      while (entryAngleDiff < -Math.PI) entryAngleDiff += Math.PI * 2;

      return {
        index: branchIndex,
        def: bDef,
        surface: bDef.surface || (terrainMix <= 0.2 ? 'PAVEMENT' : 'DIRT'),
        terrainMix,
        halfWidth: defHalfW,
        wallOffset: defWallOff,
        rocky: terrainMix >= 0.75 || Boolean(bDef.rocky),
        crestHeight: bDef.crestHeight || 0,
        pts,
        length,
        entryT: entry.t,
        entryIdx: entry.index,
        entryPoint: pts[0],
        entryLateral: entry.lateral,
        entrySide,
        entryAngleDiff,
        exitT: exit.t,
        exitIdx: exit.index,
        exitPoint: pts[pts.length - 1],
        mainSpanT,
        mainSegLength,
      };
    });

    const padSpots = mapDef.boostPads || [];
    this.boostPads = padSpots.map((spot) => {
      const pt = sampleSplineAtT(this.spline, spot.t);
      return {
        x: pt.x + pt.nx * spot.lateral,
        y: pt.y + pt.ny * spot.lateral,
        t: spot.t,
        lateral: spot.lateral,
      };
    });
    this.pitStrips = mapDef.pitStrips || [];
    this.scenery = [];
    this.collidableScenery = [];
    this.waterPools = [];
    this.waterLevelMap = null;
    if (trackScenery && trackScenery.data) {
      this._extractScenery(trackScenery);
    }
    this.jumps = this._detectJumps();
  }

  /**
   * Automatically detect ramp/jump zones along the main spline from surface & heightmap geometry.
   * Works generally for overpass ramps, wall jumps, chasm gaps, and cliff drop-offs without
   * hardcoding map IDs. Also identifies intersecting underpass spline passes for go-around recovery.
   */
  _detectJumps() {
    const pts = this.spline;
    const n = pts.length;
    if (!n || !this.heightValues) return [];

    const h = new Float32Array(n);
    const surf = new Array(n);
    const cumDist = new Float32Array(n + 1);
    for (let i = 0; i < n; i++) {
      h[i] = this.getHeightAt(pts[i].x, pts[i].y);
      surf[i] = this.getSurfaceAt(pts[i].x, pts[i].y);
      const next = pts[(i + 1) % n];
      cumDist[i + 1] = cumDist[i] + Math.hypot(next.x - pts[i].x, next.y - pts[i].y);
    }
    const totalLen = cumDist[n] || this.totalLength || 1;
    const isBlocked = (s) => s === SURFACE_TYPES.WALL || s === SURFACE_TYPES.OUT_OF_BOUNDS;
    const stepDist = (a, b) => {
      let d = cumDist[b] - cumDist[a];
      if (d < 0) d += totalLen;
      return d;
    };

    const jumps = [];
    let i = 0;
    while (i < n) {
      if (isBlocked(surf[i])) {
        i++;
        continue;
      }

      const nextIdx = (i + 1) % n;
      const dNext = Math.max(0.1, stepDist(i, nextIdx));
      const dhNext = h[i] - h[nextIdx];
      const nextBlocked = isBlocked(surf[nextIdx]);
      const isSharpCliff = dhNext >= 6.0 && (dhNext / dNext) >= 1.1;

      if (!nextBlocked && !isSharpCliff) {
        i++;
        continue;
      }

      const lipIdx = i;
      const preIdx = (lipIdx - 2 + n) % n;
      const preDist = Math.max(1, stepDist(preIdx, lipIdx));
      const lipSlope = (h[lipIdx] - h[preIdx]) / preDist;

      // Ignore continuous downhill dirt steps with no wall/OOB gap and no ramp approach
      if (!nextBlocked && lipSlope < -0.02) {
        i++;
        continue;
      }

      // Scan forward from lipIdx to map out the gap, any walls/OOB to clear, and the landing point
      let hasWallInGap = false;
      let maxWallZ = -Infinity;
      let minGapZ = h[lipIdx];
      let lastHazardStep = 0;
      let lastCliffStep = 1;
      for (let step = 1; step <= 64; step++) {
        const j = (lipIdx + step) % n;
        const dist = stepDist(lipIdx, j);
        if (dist > 175) break;
        if (h[j] < minGapZ) minGapZ = h[j];
        if (isBlocked(surf[j])) {
          hasWallInGap = true;
          if (h[j] > maxWallZ) maxWallZ = h[j];
          lastHazardStep = step;
        } else if (!hasWallInGap && h[j] < h[lipIdx] - 4.0) {
          lastCliffStep = step;
        }
      }

      const farHazardStep = hasWallInGap ? lastHazardStep : Math.max(2, Math.min(16, lastCliffStep));
      const farHazardIdx = (lipIdx + farHazardStep) % n;
      const landStep = farHazardStep + 1;
      const landIdx = (lipIdx + landStep) % n;

      const lipPt = pts[lipIdx];
      const farHazardPt = pts[farHazardIdx];
      const landPt = pts[landIdx];
      const clearDist = Math.hypot(farHazardPt.x - lipPt.x, farHazardPt.y - lipPt.y);
      const clearZ = hasWallInGap ? maxWallZ : h[landIdx];
      const clampedLipSlope = Math.max(0, lipSlope);

      // Solve minimum horizontal launch speed to clear farHazardPt above clearZ (physics GRAVITY = 135)
      let lo = 60;
      let hi = 320;
      for (let iter = 0; iter < 14; iter++) {
        const v = (lo + hi) * 0.5;
        const climbVz = Math.min(20, Math.max(0, v * clampedLipSlope * 0.52 * 0.95));
        const dz = h[lipIdx] - (clearZ + 1.0);
        const disc = climbVz * climbVz + 2 * 135 * dz;
        const tFlight = disc > 0 ? (climbVz + Math.sqrt(disc)) / 135 : 0;
        const reach = v * tFlight * 0.96;
        if (reach >= clearDist) hi = v;
        else lo = v;
      }
      const minLaunchSpeed = hi;
      const targetLaunchSpeed = minLaunchSpeed + 22;

      // Detect if an alternate open spline pass crosses through the gap (e.g. underpass road)
      const midIdx = (lipIdx + Math.max(1, Math.floor(farHazardStep / 2))) % n;
      const midPt = pts[midIdx];
      let underpassIdx = -1;
      let bestUnderDist = 44;
      for (let k = 0; k < n; k++) {
        let dt = Math.abs(pts[k].t - lipPt.t);
        if (dt > 0.5) dt = 1 - dt;
        if (dt < 0.08) continue;
        const d = Math.hypot(pts[k].x - midPt.x, pts[k].y - midPt.y);
        if (d < bestUnderDist) {
          const ahead = pts[(k + 3) % n];
          if (!isBlocked(this.getSurfaceAt(ahead.x, ahead.y))) {
            bestUnderDist = d;
            underpassIdx = k;
          }
        }
      }

      const approachDist = Math.max(360, clearDist * 4.5);
      const approachSpanT = Math.min(0.18, approachDist / totalLen);

      jumps.push({
        index: jumps.length,
        lipIdx,
        lipT: lipPt.t,
        lipZ: h[lipIdx],
        lipSlope: clampedLipSlope,
        farHazardIdx,
        landIdx,
        landT: landPt.t,
        clearDist,
        clearZ,
        hasWallInGap,
        minGapZ,
        minLaunchSpeed,
        targetLaunchSpeed,
        approachSpanT,
        underpassIdx,
        underpassT: underpassIdx >= 0 ? pts[underpassIdx].t : -1,
      });

      const skip = Math.max(landStep + 3, 6);
      if (lipIdx + skip >= n) break;
      i = lipIdx + skip;
    }

    return jumps;
  }

  /**
   * Parse color-coded scenery layer PNG into discrete sprite objects with position & collision radius,
   * plus self-levelling flat water pools (no collision).
   * Only collidable sprites (STATIC_BOULDER, TREE) located inside the track zone are added to
   * `this.collidableScenery`; scenery outside the track zone, grass tufts, and water pools never trigger collision.
   */
  _extractScenery(trackScenery) {
    const w = trackScenery.width;
    const h = trackScenery.height;
    const data = trackScenery.data;
    const total = w * h;
    const visited = new Uint8Array(total);
    const queue = [];
    const directHeightMatch = Boolean(this.heightValues && this.heightW === w && this.heightH === h);
    let waterLevelMap = null;

    const getPxHeight = (pxIdx, px, py) => (
      directHeightMatch ? this.heightValues[pxIdx] : this.getHeightAt(px, py)
    );

    const classifyPx = (pxIdx) => {
      const i = pxIdx * 4;
      if (data[i + 3] < 128) return 0;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      // STATIC_BOULDER: orange [255, 140, 0]
      if (r > 180 && g > 70 && g < 200 && b < 90) return 1;
      // TREE: forest green [20, 160, 40]
      if (r < 100 && g > 100 && b < 100) return 2;
      // GRASS_TUFT: bright lime [180, 255, 60]
      if (r > 120 && g > 200 && b < 130) return 3;
      // WATER_POOL: dodger blue [30, 144, 255]
      if (r < 90 && g > 90 && g < 210 && b > 185) return 4;
      return 0;
    };

    const CODE_TO_TYPE = [
      null,
      SCENERY_TYPES.STATIC_BOULDER,
      SCENERY_TYPES.TREE,
      SCENERY_TYPES.GRASS_TUFT,
      SCENERY_TYPES.WATER_POOL,
    ];

    let nextId = 0;
    let nextPoolId = 0;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const startIdx = row + x;
        if (visited[startIdx]) continue;
        const code = classifyPx(startIdx);
        if (code === 0) continue;

        // BFS connected component for this sprite circle or water pool region
        visited[startIdx] = 1;
        queue.length = 0;
        queue.push(startIdx);
        let qHead = 0;
        let sumX = 0;
        let sumY = 0;
        let count = 0;
        const isWater = code === 4;
        let minEdgeH = Infinity;
        let minInteriorH = Infinity;

        while (qHead < queue.length) {
          const cur = queue[qHead++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          sumX += cx + 0.5;
          sumY += cy + 0.5;
          count++;

          let isEdge = false;
          let curH = 0;
          if (isWater) {
            curH = getPxHeight(cur, cx, cy);
            if (curH < minInteriorH) minInteriorH = curH;
          }

          if (cx > 0) {
            const n = cur - 1;
            const nc = classifyPx(n);
            if (nc === code) {
              if (!visited[n]) {
                visited[n] = 1;
                queue.push(n);
              }
            } else if (isWater) {
              isEdge = true;
              const nh = getPxHeight(n, cx - 1, cy);
              if (nh < minEdgeH) minEdgeH = nh;
            }
          } else if (isWater) {
            isEdge = true;
          }

          if (cx + 1 < w) {
            const n = cur + 1;
            const nc = classifyPx(n);
            if (nc === code) {
              if (!visited[n]) {
                visited[n] = 1;
                queue.push(n);
              }
            } else if (isWater) {
              isEdge = true;
              const nh = getPxHeight(n, cx + 1, cy);
              if (nh < minEdgeH) minEdgeH = nh;
            }
          } else if (isWater) {
            isEdge = true;
          }

          if (cy > 0) {
            const n = cur - w;
            const nc = classifyPx(n);
            if (nc === code) {
              if (!visited[n]) {
                visited[n] = 1;
                queue.push(n);
              }
            } else if (isWater) {
              isEdge = true;
              const nh = getPxHeight(n, cx, cy - 1);
              if (nh < minEdgeH) minEdgeH = nh;
            }
          } else if (isWater) {
            isEdge = true;
          }

          if (cy + 1 < h) {
            const n = cur + w;
            const nc = classifyPx(n);
            if (nc === code) {
              if (!visited[n]) {
                visited[n] = 1;
                queue.push(n);
              }
            } else if (isWater) {
              isEdge = true;
              const nh = getPxHeight(n, cx, cy + 1);
              if (nh < minEdgeH) minEdgeH = nh;
            }
          } else if (isWater) {
            isEdge = true;
          }

          if (isWater && isEdge && curH < minEdgeH) {
            minEdgeH = curH;
          }
        }

        if (count < 4) continue;

        const worldX = sumX / count;
        const worldY = sumY / count;

        if (isWater) {
          // Self-levelling flat plane: drop waterLevel down until every edge is at/under the terrain
          const waterLevel = Number.isFinite(minEdgeH) ? minEdgeH : minInteriorH;
          if (!waterLevelMap) {
            waterLevelMap = new Float32Array(total);
            waterLevelMap.fill(-1);
          }
          let visiblePixels = 0;
          for (let i = 0; i < queue.length; i++) {
            const pIdx = queue[i];
            waterLevelMap[pIdx] = waterLevel;
            const ph = directHeightMatch
              ? this.heightValues[pIdx]
              : this.getHeightAt(pIdx % w, (pIdx / w) | 0);
            if (waterLevel > ph) visiblePixels++;
          }
          this.waterPools.push({
            id: nextPoolId++,
            type: SCENERY_TYPES.WATER_POOL,
            x: worldX,
            y: worldY,
            waterLevel,
            minTerrainH: minInteriorH,
            maxDepth: Math.max(0, waterLevel - minInteriorH),
            pixelCount: count,
            visiblePixels,
            collidable: false,
          });
          continue;
        }

        const type = CODE_TO_TYPE[code];
        const radius = Math.max(1.5, Math.sqrt(count / Math.PI));
        const groundZ = this.getHeightAt(worldX, worldY);
        const surface = this.getSurfaceAt(worldX, worldY);
        const inTrackZone = surface !== SURFACE_TYPES.OUT_OF_BOUNDS && surface !== SURFACE_TYPES.WALL;
        const collidable = inTrackZone && (
          type === SCENERY_TYPES.STATIC_BOULDER ||
          type === SCENERY_TYPES.TREE
        );

        let size;
        let height;
        if (type === SCENERY_TYPES.STATIC_BOULDER) {
          size = radius / 2.6;
          height = 5.5 * size;
        } else if (type === SCENERY_TYPES.TREE) {
          size = radius / 4.0;
          height = 18.0 * size;
        } else {
          size = radius / 3.0;
          height = 0;
        }

        const variant = ((Math.floor(worldX) * 73 + Math.floor(worldY) * 137) >>> 0) % 4;
        const item = {
          id: nextId++,
          type,
          x: worldX,
          y: worldY,
          groundZ,
          radius,
          size,
          height,
          variant,
          inTrackZone,
          collidable,
        };
        this.scenery.push(item);
        if (collidable) {
          this.collidableScenery.push(item);
        }
      }
    }

    this.waterLevelMap = waterLevelMap;
  }

  /**
   * Bilinearly interpolated terrain elevation in world units from assets/track-height.png.
   */
  getHeightAt(x, y) {
    if (!this.heightValues) return 0;
    const w = this.heightW;
    const h = this.heightH;
    const cx = x < 0 ? 0 : x >= w - 1 ? w - 1.001 : x;
    const cy = y < 0 ? 0 : y >= h - 1 ? h - 1.001 : y;
    const x0 = cx | 0;
    const y0 = cy | 0;
    const fx = cx - x0;
    const fy = cy - y0;

    const row0 = y0 * w;
    const row1 = (y0 + 1) * w;
    const h00 = this.heightValues[row0 + x0];
    const h10 = this.heightValues[row0 + x0 + 1];
    const h01 = this.heightValues[row1 + x0];
    const h11 = this.heightValues[row1 + x0 + 1];

    const top = h00 + (h10 - h00) * fx;
    const bot = h01 + (h11 - h01) * fx;
    return top + (bot - top) * fy;
  }

  /**
   * Directional terrain slope dh/ds along unit vector (fx, fy).
   */
  getSlopeAlong(x, y, fx, fy, step = 3.0) {
    const hAhead = this.getHeightAt(x + fx * step, y + fy * step);
    const hBehind = this.getHeightAt(x - fx * step, y - fy * step);
    return (hAhead - hBehind) / (2 * step);
  }

  /**
   * Look up the self-levelling water surface elevation at world coordinates (x, y),
   * or -1 if no water pool covers that point.
   */
  getWaterLevelAt(x, y) {
    if (!this.waterLevelMap) return -1;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height) {
      return -1;
    }
    return this.waterLevelMap[iy * this.width + ix];
  }

  /**
   * Water depth above the terrain floor at world coordinates (x, y), in world units (0 if dry).
   */
  getWaterDepthAt(x, y) {
    const wl = this.getWaterLevelAt(x, y);
    if (wl < 0) return 0;
    const terrainH = this.getHeightAt(x, y);
    return wl > terrainH ? wl - terrainH : 0;
  }

  /**
   * Look up the surface type at world coordinates (x, y) from assets/track-surface.png.
   */
  getSurfaceAt(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height) {
      return SURFACE_TYPES.OUT_OF_BOUNDS;
    }
    const idx = (iy * this.width + ix) * 4;
    const r = this.surfaceData[idx];
    const g = this.surfaceData[idx + 1];
    const b = this.surfaceData[idx + 2];

    if (r > 200 && g < 60 && b < 60) return SURFACE_TYPES.WALL;
    if (r > 90 && r <= 180 && g < 50 && b < 50) return SURFACE_TYPES.OUT_OF_BOUNDS;
    if (r > 200 && g < 60 && b > 200) return SURFACE_TYPES.PIT_STRIP;
    if (r < 60 && g > 200 && b > 200) return SURFACE_TYPES.BOOST;
    if (r < 60 && g > 200 && b < 60) return SURFACE_TYPES.START_FINISH;
    if (this.waterLevelMap) {
      const wl = this.waterLevelMap[iy * this.width + ix];
      if (wl >= 0 && wl > this.getHeightAt(x, y)) return SURFACE_TYPES.WATER;
    }
    if (this.mudData && this.mudData[idx + 3] > 128) return SURFACE_TYPES.MUD;
    if (r > 200 && g > 120 && b < 60) return SURFACE_TYPES.DIRT;
    if (r > 155 && r <= 200 && g > 70 && g <= 130 && b < 50) return SURFACE_TYPES.DIRT_TRACK;
    if (r > 90 && r < 180 && g > 150 && b < 80) return SURFACE_TYPES.GRASS;
    if (r > 80 && r < 145 && g > 50 && g < 110 && b < 70) return SURFACE_TYPES.MUD;
    if (r < 110 && g < 110 && b > 200) return SURFACE_TYPES.PAVEMENT;
    if (r > 130 && g > 50 && b > 200) return SURFACE_TYPES.ROCKS;
    return SURFACE_TYPES.OFFROAD;
  }

  /**
   * Find closest spline sample index & normalized progress t in [0, 1).
   * Uses local search around lastIdx when provided for O(1) per-frame lookup.
   */
  findClosestSpline(x, y, hintIdx = -1) {
    const pts = this.spline;
    const n = pts.length;
    let bestIdx = 0;
    let bestDist2 = Infinity;

    if (hintIdx >= 0 && hintIdx < n) {
      const window = 18;
      for (let offset = -window; offset <= window; offset++) {
        const idx = (hintIdx + offset + n) % n;
        const p = pts[idx];
        const dx = x - p.x;
        const dy = y - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestIdx = idx;
        }
      }
      // If very far from hint, fall back to full scan
      if (bestDist2 > 140 * 140) {
        bestDist2 = Infinity;
        for (let i = 0; i < n; i++) {
          const p = pts[i];
          const dx = x - p.x;
          const dy = y - p.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestDist2) {
            bestDist2 = d2;
            bestIdx = i;
          }
        }
      }
    } else {
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const dx = x - p.x;
        const dy = y - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestIdx = i;
        }
      }
    }

    const pt = pts[bestIdx];
    const lateral = (x - pt.x) * pt.nx + (y - pt.y) * pt.ny;
    return {
      index: bestIdx,
      point: pt,
      t: pt.t,
      dist: Math.sqrt(bestDist2),
      lateral,
    };
  }

  sampleAtT(t) {
    return sampleSplineAtT(this.spline, t);
  }

  sampleBranchAtU(branch, u) {
    const pts = branch && branch.pts;
    if (!pts || !pts.length) return null;
    const clamped = u < 0 ? 0 : u > 1 ? 1 : u;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].u < clamped) lo = mid + 1;
      else hi = mid;
    }
    return pts[lo];
  }

  findClosestBranchPoint(branch, x, y, hintIdx = -1) {
    const pts = branch.pts;
    const n = pts.length;
    let bestIdx = 0;
    let bestDist2 = Infinity;

    if (hintIdx >= 0 && hintIdx < n) {
      const lo = Math.max(0, hintIdx - 18);
      const hi = Math.min(n - 1, hintIdx + 18);
      for (let i = lo; i <= hi; i++) {
        const p = pts[i];
        const dx = x - p.x;
        const dy = y - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestIdx = i;
        }
      }
      if (bestDist2 > 110 * 110) {
        bestDist2 = Infinity;
        for (let i = 0; i < n; i++) {
          const p = pts[i];
          const dx = x - p.x;
          const dy = y - p.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestDist2) {
            bestDist2 = d2;
            bestIdx = i;
          }
        }
      }
    } else {
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const dx = x - p.x;
        const dy = y - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestIdx = i;
        }
      }
    }

    const pt = pts[bestIdx];
    const lateral = (x - pt.x) * pt.nx + (y - pt.y) * pt.ny;
    return {
      index: bestIdx,
      point: pt,
      u: pt.u,
      dist: Math.sqrt(bestDist2),
      lateral,
    };
  }

  findClosestRoadCenter(x, y, hintIdx = -1) {
    let best = this.findClosestSpline(x, y, hintIdx);
    for (let i = 0; i < this.branches.length; i++) {
      const bc = this.findClosestBranchPoint(this.branches[i], x, y);
      if (bc.dist < best.dist) {
        best = bc;
      }
    }
    return best;
  }

  /**
   * Generate a staggered 4-lane starting grid on the asphalt straight just behind t = 0.
   * Splits the road into 4 equal lanes (1..4 left-to-right): Row 1 uses lanes 1 & 3,
   * Row 2 uses lanes 2 & 4, Row 3 uses lanes 1 & 3, alternating for any number of cars.
   */
  getStartGrid(count) {
    const pts = this.spline;
    const n = pts.length;
    const halfWidth = (pts[0] && pts[0].halfWidth) || this.mapDef.trackHalfWidth || 46;
    const lanes = [
      -0.75 * halfWidth, // Lane 1 (far left)
      -0.25 * halfWidth, // Lane 2 (center-left)
      0.25 * halfWidth,  // Lane 3 (center-right)
      0.75 * halfWidth,  // Lane 4 (far right)
    ];

    const sampleBackDist = (dist) => {
      let rem = dist;
      let idx = n - 1;
      let guard = 0;
      while (guard < n) {
        const a = pts[idx];
        const b = pts[(idx + 1) % n];
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        if (rem <= segLen || segLen < 1e-6) {
          const frac = segLen > 1e-6 ? 1 - rem / segLen : 0;
          const tA = a.t;
          const tB = idx === n - 1 ? 1 : b.t;
          const t = tA + (tB - tA) * frac;
          return this.sampleAtT(t);
        }
        rem -= segLen;
        idx = (idx - 1 + n) % n;
        guard++;
      }
      return this.sampleAtT(0.99);
    };

    const slots = [];
    for (let i = 0; i < count; i++) {
      const row = Math.floor(i / 2);
      const col = i % 2;
      const dist = 18 + row * 22 + col * 8;
      const pt = sampleBackDist(dist);
      let lane;
      if (count === 1) {
        lane = 0;
      } else if (count === 2) {
        lane = col === 0 ? -14 : 14;
      } else {
        lane = lanes[col * 2 + (row % 2)];
      }
      slots.push({
        x: pt.x + pt.nx * lane,
        y: pt.y + pt.ny * lane,
        heading: pt.heading,
        t: pt.t,
        lane,
      });
    }
    return slots;
  }

  getSize() {
    return this.width;
  }
}
