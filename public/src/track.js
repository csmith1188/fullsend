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
import {
  buildStructure,
  structureTopAt,
  STRUCTURE_STEP_TOLERANCE,
} from './structures.js';
import { buildDummyCars } from './dummy-cars.js';
import { buildFlagPoles } from './flag-poles.js';
import { buildLightPosts } from './light-posts.js';
import { buildFloodLevelMap, isMudPixel, weatherHasFlood } from './flood-water.js';
import { minLaunchSpeedToClear } from './sim/jump-predictor.js';

const STRUCTURE_GRID_CELL = 32;

function clampDanger(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

export class Track {
  constructor(trackSurface, trackHeight, mapDef = MAPS[0], trackMud = null, trackScenery = null) {
    this.mapDef = mapDef;
    this.width = trackSurface.width;
    this.height = trackSurface.height;
    this.surfaceData = trackSurface.data;
    this.wallSeamsRepaired = this._repairWallSeams();
    this.mudData = trackMud ? trackMud.data : null;
    this.isRain = Boolean(this.mudData);
    // Flood water painted in the mud layer: on only in storms and snow storms (setWeather).
    // While it is on, waterLevelMap holds pools + flood and baseWaterLevelMap the pools alone.
    this.floodActive = false;
    this.baseWaterLevelMap = null;
    this._floodCache = null;
    this.setWeather('clear');
    this.heightValues = trackHeight ? trackHeight.values : null;
    this.heightW = trackHeight ? trackHeight.width : this.width;
    this.heightH = trackHeight ? trackHeight.height : this.height;
    // Dense hand-built paths (dev maps) set splineSamples; every race map uses the default 28.
    this.spline = buildTrackSpline(mapDef.splineSamples || 28, mapDef);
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
        // Manual risk (map editor slider, 0..1); the baked route costs are read from def.bake
        // through route-bake.js getRouteBake, which checks them against this track.
        danger: clampDanger(bDef.danger),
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

    this.mainDanger = clampDanger(mapDef.mainDanger);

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
    this.pitStrips = (mapDef.pitStrips || [])
      .filter((p) => !Number.isInteger(p.branchIdx))
      .map((p) => ({ ...p }));
    this.scenery = [];
    this.collidableScenery = [];
    this.waterPools = [];
    this.waterLevelMap = null;
    if (trackScenery && trackScenery.data) {
      this._extractScenery(trackScenery);
    }
    this._scanRouteStrips();
    // Jumps per ground: open water (a pool is a gap) and frozen (setWeather swaps to the ice list).
    this._jumpsByGround = { open: this._detectJumps(false) };
    this.jumps = this._jumpsByGround.open;

    // Structures are seated on the raw terrain after jumps/scenery/water are derived from it.
    this.structures = [];
    this._structGrid = null;
    this.setStructures(mapDef.structures || []);

    // Parked dummy cars sit on ground incl. roofs, so they are seated after structures.
    this.dummyCars = [];
    this.setDummyCars(mapDef.dummyCars || []);

    // Flag poles: thin colliders on the ground incl. roofs; the flag is cosmetic.
    this.flagPoles = [];
    this.setFlagPoles(mapDef.flagPoles || []);

    // Light posts: thin colliders like flag poles; the lamp and its light are cosmetic.
    this.lightPosts = [];
    this.setLightPosts(mapDef.lightPosts || []);
  }

  /**
   * (Re)build flag poles. Each pole's collision circle lives in collidableScenery
   * (type FLAG_POLE), so physics and AI treat it like other static obstacles.
   */
  setFlagPoles(defs) {
    this.collidableScenery = this.collidableScenery.filter((s) => !s.flagPole);
    this.flagPoles = buildFlagPoles(defs, (x, y) => this.getHeightAt(x, y));
    for (const pole of this.flagPoles) {
      for (const c of pole.collision) this.collidableScenery.push(c);
    }
    return this.flagPoles;
  }

  /**
   * (Re)build light posts. Each post's collision circle lives in collidableScenery
   * (type LIGHT_POST), so physics and AI treat it like other static obstacles.
   */
  setLightPosts(defs) {
    this.collidableScenery = this.collidableScenery.filter((s) => !s.lightPost);
    this.lightPosts = buildLightPosts(defs, (x, y) => this.getHeightAt(x, y));
    for (const post of this.lightPosts) {
      for (const c of post.collision) this.collidableScenery.push(c);
    }
    return this.lightPosts;
  }

  /**
   * (Re)build parked dummy cars. Their collision circles live in collidableScenery
   * (type DUMMY_CAR), so physics and AI treat them like other static obstacles.
   */
  setDummyCars(defs) {
    this.collidableScenery = this.collidableScenery.filter((s) => !s.dummyCar);
    this.dummyCars = buildDummyCars(defs, (x, y) => this.getHeightAt(x, y));
    for (const car of this.dummyCars) {
      for (const c of car.collision) this.collidableScenery.push(c);
    }
    return this.dummyCars;
  }

  /**
   * Wall seams: an out-of-bounds sliver at most two pixels thick that touches a wall and
   * drivable ground takes the colour of the nearest drivable pixel. Anti-aliased or resampled
   * wall edges (wall red fading into dark ground) decode as OUT_OF_BOUNDS along the road side of
   * the wall, an invisible kill line a car meets when it scrapes or bounces off the wall. Real
   * out-of-bounds areas are wide bands and are left alone. Runs once, in place, before anything
   * else reads the surface, so every consumer (physics, AI, online server, track digest) agrees.
   * Repairs go into the Track's own copy, never the caller's buffer: the browser shares one
   * decoded bundle across every Track of a map (dry and rain, raced again), and the repair is
   * not idempotent, so writing into the shared pixels made the next Track differ from the server's.
   * Returns the number of pixels repaired.
   */
  _repairWallSeams() {
    const w = this.width;
    const h = this.height;
    const d = this.surfaceData;
    if (!d || !(w > 0) || !(h > 0) || d.length < w * h * 4) return 0;
    const FREE = 0;
    const WALL = 1;
    const OOB = 2;
    const cls = new Uint8Array(w * h);
    let anyOob = false;
    for (let p = 0, i = 0; p < w * h; p++, i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      if (r > 200 && g < 60 && b < 60) cls[p] = WALL;
      else if (r > 90 && r <= 180 && g < 50 && b < 50) { cls[p] = OOB; anyOob = true; }
    }
    if (!anyOob) return 0;
    const SEAM_MAX_OOB = 10; // of the 25 pixels in a 5x5 window: a band at most ~2 px thick
    const fixes = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (cls[y * w + x] !== OOB) continue;
        let oob = 0;
        let wall = 0;
        let free = -1;
        let freeD2 = Infinity;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = y + dy;
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx;
            // Off the map is out of bounds.
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) { oob++; continue; }
            const c = cls[yy * w + xx];
            if (c === OOB) oob++;
            else if (c === WALL) wall++;
            else {
              const d2 = dx * dx + dy * dy;
              if (d2 < freeD2) { freeD2 = d2; free = yy * w + xx; }
            }
          }
        }
        if (oob <= SEAM_MAX_OOB && wall > 0 && free >= 0) fixes.push(y * w + x, free);
      }
    }
    if (fixes.length === 0) return 0;
    const own = new Uint8Array(d.length);
    own.set(d);
    for (let k = 0; k < fixes.length; k += 2) {
      const to = fixes[k] * 4;
      const from = fixes[k + 1] * 4;
      own[to] = d[from];
      own[to + 1] = d[from + 1];
      own[to + 2] = d[from + 2];
      own[to + 3] = d[from + 3];
    }
    this.surfaceData = own;
    return fixes.length / 2;
  }

  /**
   * (Re)build runtime structures from map definitions. Each structure's base is the lowest
   * terrain point under its footprint, so walls always reach into the ground.
   */
  setStructures(defs) {
    const list = Array.isArray(defs) ? defs : [];
    const sample = (x, y) => this.getTerrainHeightAt(x, y);
    this.structures = list.map((def, i) => buildStructure(def, sample, i));
    if (this.structures.length === 0) {
      this._structGrid = null;
      return this.structures;
    }
    const cols = Math.max(1, Math.ceil(this.width / STRUCTURE_GRID_CELL));
    const rows = Math.max(1, Math.ceil(this.height / STRUCTURE_GRID_CELL));
    const cells = new Array(cols * rows);
    const pad = 8; // covers the racer collision margin
    for (const s of this.structures) {
      const c0 = Math.max(0, Math.floor((s.minX - pad) / STRUCTURE_GRID_CELL));
      const c1 = Math.min(cols - 1, Math.floor((s.maxX + pad) / STRUCTURE_GRID_CELL));
      const r0 = Math.max(0, Math.floor((s.minY - pad) / STRUCTURE_GRID_CELL));
      const r1 = Math.min(rows - 1, Math.floor((s.maxY + pad) / STRUCTURE_GRID_CELL));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const k = r * cols + c;
          (cells[k] || (cells[k] = [])).push(s);
        }
      }
    }
    this._structGrid = { cols, rows, cells };
    return this.structures;
  }

  _structuresNear(x, y) {
    const g = this._structGrid;
    if (!g) return null;
    const c = Math.floor(x / STRUCTURE_GRID_CELL);
    const r = Math.floor(y / STRUCTURE_GRID_CELL);
    if (c < 0 || r < 0 || c >= g.cols || r >= g.rows) return null;
    return g.cells[r * g.cols + c] || null;
  }

  /**
   * Highest structure roof covering (x, y) (footprint grown by `margin`), or -Infinity.
   */
  getStructureTopAt(x, y, margin = 0) {
    const near = this._structuresNear(x, y);
    if (!near) return -Infinity;
    let top = -Infinity;
    for (let i = 0; i < near.length; i++) {
      const t = structureTopAt(near[i], x, y, margin);
      if (t > top) top = t;
    }
    return top;
  }

  /**
   * Structure that blocks a body at (x, y, z) — i.e. (x, y) is inside the footprint grown by
   * `margin` and z is below that roof. Returns the runtime structure or null.
   */
  getStructureCollision(x, y, z, margin = 0) {
    const near = this._structuresNear(x, y);
    if (!near) return null;
    for (let i = 0; i < near.length; i++) {
      const s = near[i];
      const top = structureTopAt(s, x, y, margin);
      if (top > -Infinity && z < top - STRUCTURE_STEP_TOLERANCE) return s;
    }
    return null;
  }

  /**
   * One-time scan of painted PIT_STRIP and BOOST pixels along the main spline and every branch
   * so route planning & pit targeting work for both mapDef-declared strips and painted-only strips.
   */
  _scanRouteStrips() {
    const scanCorridor = (pts, isClosed, defaultHalfW) => {
      const n = pts.length;
      if (n < 2) return { pitStrips: [], boostPads: [] };

      const pitSpans = [];
      const boostSpans = [];
      let curPit = null;
      let curBoost = null;

      const flushSpan = (span, target) => {
        if (!span || span.samples < 2) return;
        const avgLat = span.latSum / span.samples;
        const halfWid = Math.max(6, (span.maxLat - span.minLat) * 0.5 + 3);
        target.push({
          startIdx: span.startIdx,
          endIdx: span.endIdx,
          startParam: span.startParam,
          endParam: span.endParam,
          lateral: avgLat,
          halfWid,
          length: span.length,
        });
      };

      for (let i = 0; i < n; i++) {
        const pt = pts[i];
        const nextPt = pts[isClosed ? (i + 1) % n : Math.min(n - 1, i + 1)];
        const segLen = Math.hypot(nextPt.x - pt.x, nextPt.y - pt.y);
        const hw = Number.isFinite(pt.halfWidth) ? pt.halfWidth : defaultHalfW;
        const param = isClosed ? pt.t : pt.u;

        let pitCount = 0;
        let pitLatSum = 0;
        let pitMinLat = Infinity;
        let pitMaxLat = -Infinity;
        let boostCount = 0;
        let boostLatSum = 0;
        let boostMinLat = Infinity;
        let boostMaxLat = -Infinity;

        const steps = 9;
        for (let s = 0; s < steps; s++) {
          const frac = (s / (steps - 1)) * 2 - 1; // -1..+1
          const lat = frac * hw * 0.88;
          const wx = pt.x + pt.nx * lat;
          const wy = pt.y + pt.ny * lat;
          const surf = this.getSurfaceAt(wx, wy);
          if (surf === SURFACE_TYPES.PIT_STRIP) {
            pitCount++;
            pitLatSum += lat;
            if (lat < pitMinLat) pitMinLat = lat;
            if (lat > pitMaxLat) pitMaxLat = lat;
          } else if (surf === SURFACE_TYPES.BOOST) {
            boostCount++;
            boostLatSum += lat;
            if (lat < boostMinLat) boostMinLat = lat;
            if (lat > boostMaxLat) boostMaxLat = lat;
          }
        }

        if (pitCount > 0) {
          const avgL = pitLatSum / pitCount;
          if (!curPit) {
            curPit = {
              startIdx: i,
              endIdx: i,
              startParam: param,
              endParam: param,
              latSum: avgL,
              minLat: pitMinLat,
              maxLat: pitMaxLat,
              samples: 1,
              length: segLen,
            };
          } else {
            curPit.endIdx = i;
            curPit.endParam = param;
            curPit.latSum += avgL;
            if (pitMinLat < curPit.minLat) curPit.minLat = pitMinLat;
            if (pitMaxLat > curPit.maxLat) curPit.maxLat = pitMaxLat;
            curPit.samples++;
            curPit.length += segLen;
          }
        } else if (curPit) {
          flushSpan(curPit, pitSpans);
          curPit = null;
        }

        if (boostCount > 0) {
          const avgL = boostLatSum / boostCount;
          if (!curBoost) {
            curBoost = {
              startIdx: i,
              endIdx: i,
              startParam: param,
              endParam: param,
              latSum: avgL,
              minLat: boostMinLat,
              maxLat: boostMaxLat,
              samples: 1,
              length: segLen,
            };
          } else {
            curBoost.endIdx = i;
            curBoost.endParam = param;
            curBoost.latSum += avgL;
            if (boostMinLat < curBoost.minLat) curBoost.minLat = boostMinLat;
            if (boostMaxLat > curBoost.maxLat) curBoost.maxLat = boostMaxLat;
            curBoost.samples++;
            curBoost.length += segLen;
          }
        } else if (curBoost) {
          flushSpan(curBoost, boostSpans);
          curBoost = null;
        }
      }

      if (curPit) flushSpan(curPit, pitSpans);
      if (curBoost) flushSpan(curBoost, boostSpans);
      return { pitStrips: pitSpans, boostPads: boostSpans };
    };

    const mainHalfW = this.mapDef.trackHalfWidth || 46;
    const mainScanned = scanCorridor(this.spline, true, mainHalfW);

    // Merge painted main-spline pit strips that are not already covered by mapDef.pitStrips
    for (const sp of mainScanned.pitStrips) {
      const midT = (sp.startParam + sp.endParam) * 0.5;
      const alreadyCovered = this.pitStrips.some((existing) => {
        const s = existing.tStart;
        const e = existing.tEnd;
        const inRange = e >= s ? (midT >= s - 0.015 && midT <= e + 0.015) : (midT >= s - 0.015 || midT <= e + 0.015);
        return inRange && Math.abs((existing.lateral || 0) - sp.lateral) < 20;
      });
      if (!alreadyCovered) {
        this.pitStrips.push({
          tStart: sp.startParam,
          tEnd: sp.endParam,
          lateral: sp.lateral,
          halfWid: sp.halfWid,
          length: sp.length,
        });
      }
    }

    // Ensure every main pit strip has an approximate world length
    for (const pit of this.pitStrips) {
      if (!Number.isFinite(pit.length) || pit.length <= 0) {
        let spanT = pit.tEnd - pit.tStart;
        if (spanT <= 0) spanT += 1;
        pit.length = spanT * (this.totalLength || 3000);
      }
    }

    // Merge painted main-spline boost pads not already listed
    for (const sp of mainScanned.boostPads) {
      const midT = (sp.startParam + sp.endParam) * 0.5;
      const alreadyCovered = this.boostPads.some((existing) => {
        let dt = Math.abs(existing.t - midT);
        if (dt > 0.5) dt = 1 - dt;
        return dt < 0.02;
      });
      if (!alreadyCovered) {
        const pt = sampleSplineAtT(this.spline, midT);
        this.boostPads.push({
          x: pt.x + pt.nx * sp.lateral,
          y: pt.y + pt.ny * sp.lateral,
          t: midT,
          lateral: sp.lateral,
        });
      }
    }

    // Scan each branch for painted pit strips and boost pads, and merge explicit branch-associated pitStrips
    for (let bIdx = 0; bIdx < this.branches.length; bIdx++) {
      const br = this.branches[bIdx];
      const scanned = scanCorridor(br.pts, false, br.halfWidth || 26);
      br.pitStrips = scanned.pitStrips.map((sp) => ({
        uStart: sp.startParam,
        uEnd: sp.endParam,
        lateral: sp.lateral,
        halfWid: sp.halfWid,
        length: sp.length,
      }));
      const declaredBranchPits = (this.mapDef.pitStrips || []).filter((p) => p.branchIdx === bIdx);
      for (const dp of declaredBranchPits) {
        const uStart = Math.min(dp.tStart, dp.tEnd);
        const uEnd = Math.max(dp.tStart, dp.tEnd);
        const midU = (uStart + uEnd) * 0.5;
        const alreadyCovered = br.pitStrips.some((existing) =>
          midU >= existing.uStart - 0.03 && midU <= existing.uEnd + 0.03 &&
          Math.abs((existing.lateral || 0) - (dp.lateral || 0)) < 20
        );
        if (!alreadyCovered) {
          br.pitStrips.push({
            uStart,
            uEnd,
            lateral: dp.lateral || 0,
            halfWid: dp.halfWid ?? 9,
            length: Math.max(10, (uEnd - uStart) * (br.length || 600)),
          });
        }
      }
      br.hasPitStrip = br.pitStrips.length > 0;
      br.boostPads = scanned.boostPads.map((sp) => ({
        u: (sp.startParam + sp.endParam) * 0.5,
        lateral: sp.lateral,
      }));
    }
  }

  /**
   * Automatically detect ramp/jump zones along the main spline from surface & heightmap geometry.
   * Works generally for overpass ramps, wall jumps, chasm gaps, and cliff drop-offs without
   * hardcoding map IDs. Also identifies intersecting underpass spline passes for go-around recovery.
   */
  _detectJumps(frozen = false) {
    const pts = this.spline;
    const n = pts.length;
    if (!n || !this.heightValues) return [];

    const h = new Float32Array(n);
    const surf = new Array(n);
    const cumDist = new Float32Array(n + 1);
    for (let i = 0; i < n; i++) {
      // Raw terrain (structures are seated after this), at a frozen pool's surface when frozen.
      const ground = this.getTerrainHeightAt(pts[i].x, pts[i].y);
      const wl = frozen ? this.getWaterLevelAt(pts[i].x, pts[i].y) : -1;
      h[i] = wl > ground ? wl : ground;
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

      // Lowest launch speed that clears farHazardPt 1 wu above clearZ, by the racer step's own
      // flight rules (sim/jump-predictor.js): the car leaves the lip along its grade.
      const minLaunchSpeed = minLaunchSpeedToClear({
        lipZ: h[lipIdx], lipGrade: clampedLipSlope, clearDist: clearDist / 0.96, clearZ, margin: 1, lo: 60, hi: 320,
      });
      const targetLaunchSpeed = minLaunchSpeed + 22;

      // Detect if an alternate open spline pass crosses through the gap (e.g. underpass road)
      // Scan across the entire gap from lip to landing with an expanded search radius.
      const localHalfW = Number.isFinite(lipPt.halfWidth)
        ? lipPt.halfWidth
        : (this.mapDef.trackHalfWidth || 46);
      let underpassIdx = -1;
      let bestUnderDist = Math.max(56, localHalfW * 1.4);
      const gapSamples = [];
      const sampleCount = Math.min(8, Math.max(2, farHazardStep));
      for (let s = 1; s <= sampleCount; s++) {
        const gIdx = (lipIdx + Math.round((farHazardStep * s) / (sampleCount + 1))) % n;
        gapSamples.push(pts[gIdx]);
      }
      for (let k = 0; k < n; k++) {
        let dt = Math.abs(pts[k].t - lipPt.t);
        if (dt > 0.5) dt = 1 - dt;
        if (dt < 0.065) continue;
        let minD = Infinity;
        for (let g = 0; g < gapSamples.length; g++) {
          const d = Math.hypot(pts[k].x - gapSamples[g].x, pts[k].y - gapSamples[g].y);
          if (d < minD) minD = d;
        }
        if (minD < bestUnderDist) {
          const ahead = pts[(k + 3) % n];
          if (!isBlocked(this.getSurfaceAt(pts[k].x, pts[k].y)) && !isBlocked(this.getSurfaceAt(ahead.x, ahead.y))) {
            bestUnderDist = minD;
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
   * Ground elevation including structure roofs (cars that clear a wall land on the roof).
   */
  getHeightAt(x, y) {
    const terrain = this.getTerrainHeightAt(x, y);
    if (this._structGrid) {
      const top = this.getStructureTopAt(x, y, 0);
      if (top > terrain) return top;
    }
    return terrain;
  }

  /**
   * Bilinearly interpolated terrain elevation in world units from assets/track-height.png.
   */
  getTerrainHeightAt(x, y) {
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

  /** Race weather for ice, snow-storm driving, and wet pavement. Snow keeps the mud overlay but is not rain. */
  setWeather(weatherId) {
    const id = String(weatherId || 'clear');
    this.weather = id;
    this.iceActive = id === 'snow' || id === 'snowstorm';
    this.snowStorm = id === 'snowstorm';
    if (this.iceActive || !this.mudData) this.isRain = false;
    else if (id === 'rain' || id === 'storm') this.isRain = true;
    this._applyFlood(weatherHasFlood(id));
    // Frozen pools are road, not gaps: the AI's jump list follows the ground (built on first use).
    if (this._jumpsByGround) {
      const g = this.iceActive ? (this.floodActive ? 'iceFlood' : 'ice') : 'open';
      if (!this._jumpsByGround[g]) this._jumpsByGround[g] = this._detectJumps(this.iceActive);
      this.jumps = this._jumpsByGround[g];
    }
  }

  /** Swap waterLevelMap between the scenery pools alone and pools + painted flood water. */
  _applyFlood(wanted) {
    if (this.floodActive) {
      this.waterLevelMap = this.baseWaterLevelMap;
      this.baseWaterLevelMap = null;
      this.floodActive = false;
    }
    if (!wanted || !this.mudData || !this.heightValues) return;
    const base = this.waterLevelMap;
    let cache = this._floodCache;
    if (!cache || cache.mudData !== this.mudData || cache.base !== base) {
      const direct = this.heightW === this.width && this.heightH === this.height;
      const heightAt = direct
        ? (idx) => this.heightValues[idx]
        : (idx, x, y) => this.getTerrainHeightAt(x, y);
      cache = {
        mudData: this.mudData,
        base,
        levels: buildFloodLevelMap(this.mudData, this.width, this.height, heightAt, base),
      };
      this._floodCache = cache;
    }
    if (!cache.levels) return;
    this.baseWaterLevelMap = base;
    this.waterLevelMap = cache.levels;
    this.floodActive = true;
  }

  /**
   * Height the car rides on. Ice raises a water pool to its plane; everything else is getHeightAt.
   */
  getDriveHeightAt(x, y) {
    const ground = this.getHeightAt(x, y);
    if (!this.iceActive) return ground;
    const wl = this.getWaterLevelAt ? this.getWaterLevelAt(x, y) : -1;
    return wl > ground ? wl : ground;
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
    if (this.mudData && isMudPixel(this.mudData, idx)) return SURFACE_TYPES.MUD;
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

  /**
   * Find the closest non-adjacent drivable spline pass whose terrain height matches `z`.
   * Used when a racer misses an overpass jump and drops onto another part of the track.
   */
  findClosestSplineAtElevation(x, y, z, excludeIdx = -1, minDeltaT = 0.06, maxHorizDist = 72, maxVertDiff = 5.5) {
    const pts = this.spline;
    const n = pts.length;
    if (!n) return null;

    const excludeT = excludeIdx >= 0 && excludeIdx < n ? pts[excludeIdx].t : -1;
    let bestIdx = -1;
    let bestScore = Infinity;
    let bestDist = Infinity;
    let bestGroundZ = 0;
    const maxDist2 = maxHorizDist * maxHorizDist;

    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (excludeT >= 0) {
        let dt = Math.abs(p.t - excludeT);
        if (dt > 0.5) dt = 1 - dt;
        if (dt < minDeltaT) continue;
      }
      const dx = x - p.x;
      const dy = y - p.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > maxDist2) continue;

      const gz = this.getHeightAt(p.x, p.y);
      const dz = Math.abs(gz - z);
      if (dz > maxVertDiff) continue;

      const surf = this.getSurfaceAt(p.x, p.y);
      if (surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS) continue;

      const d = Math.sqrt(d2);
      const score = d + dz * 4.0;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
        bestDist = d;
        bestGroundZ = gz;
      }
    }

    if (bestIdx < 0) return null;
    const pt = pts[bestIdx];
    const lateral = (x - pt.x) * pt.nx + (y - pt.y) * pt.ny;
    return {
      index: bestIdx,
      point: pt,
      t: pt.t,
      dist: bestDist,
      lateral,
      groundZ: bestGroundZ,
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

/**
 * Surface the car actually drives on. getSurfaceAt stays the original surface:
 * snow and snow storms turn water into ice, and a snow storm turns every other
 * drivable surface into mud. Walls and out-of-bounds stay themselves.
 */
export function driveSurfaceFor(track, surface) {
  if (!track || !surface) return surface;
  if (track.iceActive && surface === SURFACE_TYPES.WATER) return SURFACE_TYPES.ICE;
  if (!track.snowStorm) return surface;
  if (
    surface === SURFACE_TYPES.WALL
    || surface === SURFACE_TYPES.OUT_OF_BOUNDS
    || surface === SURFACE_TYPES.WATER
    || surface === SURFACE_TYPES.ICE
  ) {
    return surface;
  }
  return SURFACE_TYPES.MUD;
}

export function driveSurfaceAt(track, x, y) {
  if (!track || typeof track.getSurfaceAt !== 'function') return SURFACE_TYPES.OFFROAD;
  return driveSurfaceFor(track, track.getSurfaceAt(x, y));
}
