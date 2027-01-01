// Visual Catmull-Rom spline, branch, pit-strip, and camera-frustum overlay/editor
// for public/src/track-data.js.

import {
  buildTrackSpline,
  buildBranchSpline,
  sampleSplineAtT,
  getBranchTerrainMix,
} from '/shared/track-data.js';
import { socketLocalPoint } from '/shared/map-chunks.js';

function mainSplineSamples(mapDef, samples) {
  if (mapDef && mapDef.chunked && Array.isArray(mapDef.controlPoints) && mapDef.controlPoints.length >= 2) {
    return buildBranchSpline(mapDef.controlPoints, samples, {
      halfWidth: mapDef.trackHalfWidth || 46,
      wallOffset: mapDef.wallOffset || 76,
      terrainMix: 0,
    });
  }
  return buildTrackSpline(samples, mapDef);
}

function mainSplineReady(mapDef) {
  const n = mapDef && Array.isArray(mapDef.controlPoints) ? mapDef.controlPoints.length : 0;
  return mapDef && mapDef.chunked ? n >= 2 : n >= 3;
}
import { computeControlBanks, normalizeGrade } from './road-grade.js';

function terrainMixColor(mix) {
  const m = Math.max(0, Math.min(1, Number(mix) || 0));
  // 0.0 = Pavement blue (#6ec1ff), 0.5 = Dirt amber (#ff9933), 1.0 = Rocky purple (#b86bff)
  let r, g, b;
  if (m <= 0.5) {
    const t = m * 2;
    r = Math.round(110 + (255 - 110) * t);
    g = Math.round(193 + (153 - 193) * t);
    b = Math.round(255 + (51 - 255) * t);
  } else {
    const t = (m - 0.5) * 2;
    r = Math.round(255 + (184 - 255) * t);
    g = Math.round(153 + (107 - 153) * t);
    b = Math.round(51 + (255 - 51) * t);
  }
  return `rgb(${r}, ${g}, ${b})`;
}

function interpolatePointOverrides(a, b, defHalfW, defWallOff, defMix = 0.0) {
  const out = {};
  const hasHw = Number.isFinite(Number(a?.halfWidth)) || Number.isFinite(Number(b?.halfWidth));
  const hasWo = Number.isFinite(Number(a?.wallOffset)) || Number.isFinite(Number(b?.wallOffset));
  const bkA = Number(a?.bank) > 0 ? Number(a.bank) : 0;
  const bkB = Number(b?.bank) > 0 ? Number(b.bank) : 0;
  if (bkA > 0 || bkB > 0) {
    out.bank = Math.round((bkA + bkB) * 0.5 * 2) / 2;
  }
  const hasMx =
    (a?.terrainMix !== undefined && a?.terrainMix !== null && Number.isFinite(Number(a.terrainMix))) ||
    (b?.terrainMix !== undefined && b?.terrainMix !== null && Number.isFinite(Number(b.terrainMix)));
  if (hasHw) {
    const hwA = Number.isFinite(Number(a?.halfWidth)) ? Number(a.halfWidth) : defHalfW;
    const hwB = Number.isFinite(Number(b?.halfWidth)) ? Number(b.halfWidth) : defHalfW;
    out.halfWidth = Math.round((hwA + hwB) * 0.5);
  }
  if (hasWo) {
    const woA = Number.isFinite(Number(a?.wallOffset)) ? Number(a.wallOffset) : defWallOff;
    const woB = Number.isFinite(Number(b?.wallOffset)) ? Number(b.wallOffset) : defWallOff;
    out.wallOffset = Math.round((woA + woB) * 0.5);
  }
  if (hasMx) {
    const mxA = (a?.terrainMix !== undefined && a?.terrainMix !== null && Number.isFinite(Number(a.terrainMix))) ? Number(a.terrainMix) : defMix;
    const mxB = (b?.terrainMix !== undefined && b?.terrainMix !== null && Number.isFinite(Number(b.terrainMix))) ? Number(b.terrainMix) : defMix;
    out.terrainMix = Math.round(((mxA + mxB) * 0.5) * 100) / 100;
  }
  return out;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 1e-6 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / len2)) : 0;
  const cx = ax + vx * t;
  const cy = ay + vy * t;
  return { dist: Math.hypot(px - cx, py - cy), t, x: cx, y: cy };
}

export class SplineEditor {
  constructor() {
    this.selected = null; // { kind: 'main', index } | { kind: 'branch', branchIdx, index }
    this.dragging = false;
    this.hover = null;
  }

  /**
   * Hit test control points first, then spline segments for point insertion.
   */
  hitTest(mapDef, wx, wy, zoom) {
    const hitRadius = Math.max(8, 12 / Math.max(0.25, zoom));

    // 1. Main control points
    const pts = mapDef.controlPoints || [];
    for (let i = 0; i < pts.length; i++) {
      const d = Math.hypot(wx - pts[i].x, wy - pts[i].y);
      if (d <= hitRadius) {
        return { kind: 'main', index: i };
      }
    }

    // 2. Branch control points
    const branches = mapDef.branches || [];
    for (let b = 0; b < branches.length; b++) {
      const bPts = branches[b].points || [];
      for (let i = 0; i < bPts.length; i++) {
        const d = Math.hypot(wx - bPts[i].x, wy - bPts[i].y);
        if (d <= hitRadius) {
          return { kind: 'branch', branchIdx: b, index: i };
        }
      }
    }

    return null;
  }

  /**
   * Find closest segment on main spline or branch to insert a new control point.
   */
  hitTestSegment(mapDef, wx, wy, zoom) {
    const segHit = Math.max(8, 11 / Math.max(0.25, zoom));
    let best = null;
    let bestDist = segHit;

    // Main loop segments (polyline between controlPoints)
    const pts = mapDef.controlPoints || [];
    if (pts.length >= 2) {
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const res = distToSegment(wx, wy, a.x, a.y, b.x, b.y);
        if (res.dist < bestDist) {
          bestDist = res.dist;
          best = { kind: 'main-seg', insertAfter: i, x: res.x, y: res.y };
        }
      }
    }

    // Branch segments
    const branches = mapDef.branches || [];
    for (let bIdx = 0; bIdx < branches.length; bIdx++) {
      const bPts = branches[bIdx].points || [];
      for (let i = 0; i < bPts.length - 1; i++) {
        const a = bPts[i];
        const b = bPts[i + 1];
        const res = distToSegment(wx, wy, a.x, a.y, b.x, b.y);
        if (res.dist < bestDist) {
          bestDist = res.dist;
          best = { kind: 'branch-seg', branchIdx: bIdx, insertAfter: i, x: res.x, y: res.y };
        }
      }
    }

    return best;
  }

  onPointerDown(mapDef, wx, wy, zoom, button, shiftKey) {
    const hit = this.hitTest(mapDef, wx, wy, zoom);

    // Right-click deletes a point
    if (button === 2 && hit) {
      if (hit.kind === 'main' && (mapDef.controlPoints || []).length > 4) {
        mapDef.controlPoints.splice(hit.index, 1);
        this.selected = null;
        return { changed: true, action: 'delete-main-point' };
      }
      if (hit.kind === 'branch') {
        const br = mapDef.branches[hit.branchIdx];
        if (br && br.points.length > 2) {
          br.points.splice(hit.index, 1);
          this.selected = null;
          return { changed: true, action: 'delete-branch-point' };
        }
      }
      return { changed: false };
    }

    if (button !== 0) return { changed: false };

    if (hit) {
      this.selected = hit;
      this.dragging = true;
      return { changed: false, selected: hit };
    }

    // Shift+click or click near a segment inserts a point
    const seg = this.hitTestSegment(mapDef, wx, wy, zoom);
    if (seg) {
      const rx = Math.round(wx * 10) / 10;
      const ry = Math.round(wy * 10) / 10;
      if (seg.kind === 'main-seg') {
        const pts = mapDef.controlPoints;
        const a = pts[seg.insertAfter];
        const b = pts[(seg.insertAfter + 1) % pts.length];
        const overrides = interpolatePointOverrides(a, b, mapDef.trackHalfWidth ?? 46, mapDef.wallOffset ?? 76, 0.0);
        const idx = seg.insertAfter + 1;
        pts.splice(idx, 0, { x: rx, y: ry, ...overrides });
        this.selected = { kind: 'main', index: idx };
        this.dragging = true;
        return { changed: true, action: 'insert-main-point', selected: this.selected };
      }
      if (seg.kind === 'branch-seg') {
        const br = mapDef.branches[seg.branchIdx];
        const a = br.points[seg.insertAfter];
        const b = br.points[seg.insertAfter + 1];
        const overrides = interpolatePointOverrides(a, b, br.halfWidth ?? 26, br.wallOffset ?? 44, getBranchTerrainMix(br));
        const idx = seg.insertAfter + 1;
        br.points.splice(idx, 0, { x: rx, y: ry, ...overrides });
        this.selected = { kind: 'branch', branchIdx: seg.branchIdx, index: idx };
        this.dragging = true;
        return { changed: true, action: 'insert-branch-point', selected: this.selected };
      }
    }

    if (shiftKey) {
      const rx = Math.round(wx * 10) / 10;
      const ry = Math.round(wy * 10) / 10;
      mapDef.controlPoints.push({ x: rx, y: ry });
      this.selected = { kind: 'main', index: mapDef.controlPoints.length - 1 };
      return { changed: true, action: 'append-main-point', selected: this.selected };
    }

    this.selected = null;
    return { changed: false };
  }

  onPointerMove(mapDef, wx, wy, zoom) {
    if (this.dragging && this.selected) {
      const size = mapDef.size || 1024;
      const lo = mapDef.chunked ? 0 : 8;
      const hi = mapDef.chunked ? size - 1 : size - 8;
      let cx = Math.max(lo, Math.min(hi, Math.round(wx * 10) / 10));
      let cy = Math.max(lo, Math.min(hi, Math.round(wy * 10) / 10));
      if (this.selected.kind === 'main') {
        const pt = mapDef.controlPoints[this.selected.index];
        if (pt) {
          const last = mapDef.controlPoints.length - 1;
          if (mapDef.chunked && !mapDef.workspace && (this.selected.index === 0 || this.selected.index === last)) {
            let best = null;
            let bestD = 28;
            for (const sock of mapDef.sockets || []) {
              const p = socketLocalPoint(sock.edge);
              const d = Math.hypot(cx - p.x, cy - p.y);
              if (d < bestD) {
                bestD = d;
                best = p;
              }
            }
            if (best) {
              cx = best.x;
              cy = best.y;
            }
          }
          pt.x = cx;
          pt.y = cy;
          return { changed: true };
        }
      } else if (this.selected.kind === 'branch') {
        const br = mapDef.branches[this.selected.branchIdx];
        const pt = br && br.points[this.selected.index];
        if (pt) {
          pt.x = cx;
          pt.y = cy;
          return { changed: true };
        }
      }
    }
    this.hover = this.hitTest(mapDef, wx, wy, zoom);
    return { changed: false };
  }

  onPointerUp() {
    const wasDragging = this.dragging;
    this.dragging = false;
    return wasDragging;
  }

  /**
   * Draw main spline, road edges, walls, start/finish arrow, branches, pit strips,
   * and draggable control point handles in world coordinates.
   */
  drawOverlay(ctx, mapDef, zoom, interactive = false, activeTarget = 'main') {
    const invZ = 1 / Math.max(0.25, zoom);
    if (mapDef && mapDef.chunked) {
      ctx.save();
      const socks = mapDef.chunkSockets || (mapDef.sockets || []).map((s) => ({ ...s, ...socketLocalPoint(s.edge) }));
      for (const sock of socks) {
        const p = Number.isFinite(sock.x) ? sock : { ...sock, ...socketLocalPoint(sock.edge) };
        ctx.beginPath();
        ctx.arc(p.x, p.y, 10 * invZ, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 210, 70, 0.9)';
        ctx.fill();
        ctx.strokeStyle = '#1a1204';
        ctx.lineWidth = 1.6 * invZ;
        ctx.stroke();
        const hx = Math.cos(sock.heading || 0);
        const hy = Math.sin(sock.heading || 0);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + hx * 22, p.y + hy * 22);
        ctx.strokeStyle = '#ffe047';
        ctx.lineWidth = 2 * invZ;
        ctx.stroke();
      }
      ctx.restore();
    }
    if (mapDef && mapDef.workspace && Array.isArray(mapDef.chunkSplines)) {
      ctx.save();
      for (const road of mapDef.chunkSplines) {
        if (!road.controlPoints || road.controlPoints.length < 2) continue;
        const pts = buildBranchSpline(road.controlPoints, 16, {
          halfWidth: road.trackHalfWidth || 46,
          wallOffset: road.wallOffset || 76,
          terrainMix: 0,
        });
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
          else ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.strokeStyle = '#ffe047';
        ctx.lineWidth = 2 * invZ;
        ctx.stroke();
      }
      ctx.restore();
      return;
    }
    if (!mainSplineReady(mapDef)) return;
    const spline = mainSplineSamples(mapDef, 20);
    const halfW = mapDef.trackHalfWidth || 46;
    const wallOff = mapDef.wallOffset || 76;

    ctx.save();

    // 1. Road edges & wall offset lines helper (supports closed loops, open branches, and per-point offsets)
    const traceOffsetCurve = (pts, offsetOrFn, stroke, dash, lineW, closed = true) => {
      if (!pts || pts.length < 2) return;
      const isFn = typeof offsetOrFn === 'function';
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const off = isFn ? offsetOrFn(p) : offsetOrFn;
        const x = p.x + p.nx * off;
        const y = p.y + p.ny * off;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      if (closed) ctx.closePath();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineW * invZ;
      ctx.setLineDash(dash.map((d) => d * invZ));
      ctx.stroke();
    };

    const mainActive = activeTarget === 'main';
    const loopClosed = !mapDef.chunked;
    traceOffsetCurve(spline, (p) => p.halfWidth ?? halfW, mainActive ? 'rgba(90, 210, 255, 0.72)' : 'rgba(90, 210, 255, 0.45)', [6, 4], mainActive ? 1.4 : 1.1, loopClosed);
    traceOffsetCurve(spline, (p) => -(p.halfWidth ?? halfW), mainActive ? 'rgba(90, 210, 255, 0.72)' : 'rgba(90, 210, 255, 0.45)', [6, 4], mainActive ? 1.4 : 1.1, loopClosed);
    traceOffsetCurve(spline, (p) => p.wallOffset ?? wallOff, mainActive ? 'rgba(255, 85, 85, 0.55)' : 'rgba(255, 85, 85, 0.35)', [4, 6], mainActive ? 1.2 : 1.0, loopClosed);
    traceOffsetCurve(spline, (p) => -(p.wallOffset ?? wallOff), mainActive ? 'rgba(255, 85, 85, 0.55)' : 'rgba(255, 85, 85, 0.35)', [4, 6], mainActive ? 1.2 : 1.0, loopClosed);

    // 2. Main centerline
    ctx.setLineDash([]);
    ctx.beginPath();
    for (let i = 0; i < spline.length; i++) {
      const p = spline[i];
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    if (!mapDef.chunked) ctx.closePath();
    ctx.strokeStyle = interactive ? '#ffe047' : 'rgba(255, 224, 71, 0.8)';
    ctx.lineWidth = (interactive ? 2.4 : 1.6) * invZ;
    ctx.stroke();

    // 3. Start / Finish line & direction arrow at t = 0
    const startPt = spline[0];
    if (startPt) {
      ctx.beginPath();
      ctx.moveTo(startPt.x - startPt.nx * halfW, startPt.y - startPt.ny * halfW);
      ctx.lineTo(startPt.x + startPt.nx * halfW, startPt.y + startPt.ny * halfW);
      ctx.strokeStyle = '#00ff66';
      ctx.lineWidth = 3.2 * invZ;
      ctx.stroke();

      // Forward arrow
      const ax = startPt.x + startPt.tx * 28;
      const ay = startPt.y + startPt.ty * 28;
      ctx.beginPath();
      ctx.moveTo(startPt.x, startPt.y);
      ctx.lineTo(ax, ay);
      ctx.lineTo(ax - startPt.tx * 10 + startPt.nx * 7, ay - startPt.ty * 10 + startPt.ny * 7);
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax - startPt.tx * 10 - startPt.nx * 7, ay - startPt.ty * 10 - startPt.ny * 7);
      ctx.strokeStyle = '#00ff66';
      ctx.lineWidth = 2.4 * invZ;
      ctx.stroke();
    }

    // 4. Pit strips (main spline or associated branch)
    const sampleBranchAtU = (bPts, uTarget) => {
      const u = Math.max(0, Math.min(1, uTarget));
      let lo = 0;
      let hi = bPts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (bPts[mid].u < u) lo = mid + 1;
        else hi = mid;
      }
      return bPts[lo];
    };
    const branchesForPits = mapDef.branches || [];
    for (const pit of mapDef.pitStrips || []) {
      const steps = 16;
      const isBranchPit =
        Number.isInteger(pit.branchIdx) &&
        pit.branchIdx >= 0 &&
        pit.branchIdx < branchesForPits.length;
      if (isBranchPit) {
        const br = branchesForPits[pit.branchIdx];
        const bPts = buildBranchSpline(br.points || [], 20, {
          halfWidth: br.halfWidth ?? 26,
          wallOffset: br.wallOffset ?? 44,
          terrainMix: getBranchTerrainMix(br),
        });
        if (bPts.length < 2) continue;
        const u0 = Math.max(0, Math.min(1, Number(pit.tStart) || 0));
        const u1 = Math.max(0, Math.min(1, Number(pit.tEnd) || 0));
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const pt = sampleBranchAtU(bPts, u0 + ((u1 - u0) * i) / steps);
          const x = pt.x + pt.nx * (pit.lateral || 0);
          const y = pt.y + pt.ny * (pit.lateral || 0);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      } else {
        const span = pit.tEnd >= pit.tStart ? (pit.tEnd - pit.tStart) : (1 - pit.tStart + pit.tEnd);
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const pt = sampleSplineAtT(spline, pit.tStart + (span * i) / steps);
          const x = pt.x + pt.nx * (pit.lateral || 0);
          const y = pt.y + pt.ny * (pit.lateral || 0);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = '#ff4dff';
      ctx.lineWidth = Math.max(3 * invZ, (pit.halfWid || 9) * 1.4);
      ctx.globalAlpha = 0.45;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // 5. Branches (with per-point road half-width & wall-offset sizing lines matching main spline)
    const branches = mapDef.branches || [];
    for (let bIdx = 0; bIdx < branches.length; bIdx++) {
      const br = branches[bIdx];
      const brHalfW = br.halfWidth ?? 26;
      const brWallOff = br.wallOffset ?? 44;
      const brMix = getBranchTerrainMix(br);
      const bPts = buildBranchSpline(br.points || [], 16, { halfWidth: brHalfW, wallOffset: brWallOff, terrainMix: brMix });
      if (bPts.length < 2) continue;

      const brActive =
        activeTarget === `branch:${bIdx}` ||
        (this.selected && this.selected.kind === 'branch' && this.selected.branchIdx === bIdx);

      // Branch road edges & wall offset lines
      traceOffsetCurve(
        bPts,
        (p) => p.halfWidth ?? brHalfW,
        brActive ? 'rgba(90, 210, 255, 0.85)' : 'rgba(90, 210, 255, 0.5)',
        [6, 4],
        brActive ? 1.5 : 1.1,
        false
      );
      traceOffsetCurve(
        bPts,
        (p) => -(p.halfWidth ?? brHalfW),
        brActive ? 'rgba(90, 210, 255, 0.85)' : 'rgba(90, 210, 255, 0.5)',
        [6, 4],
        brActive ? 1.5 : 1.1,
        false
      );
      traceOffsetCurve(
        bPts,
        (p) => p.wallOffset ?? brWallOff,
        brActive ? 'rgba(255, 85, 85, 0.7)' : 'rgba(255, 85, 85, 0.38)',
        [4, 6],
        brActive ? 1.3 : 1.0,
        false
      );
      traceOffsetCurve(
        bPts,
        (p) => -(p.wallOffset ?? brWallOff),
        brActive ? 'rgba(255, 85, 85, 0.7)' : 'rgba(255, 85, 85, 0.38)',
        [4, 6],
        brActive ? 1.3 : 1.0,
        false
      );

      const brColor = terrainMixColor(brMix);
      ctx.lineWidth = (brActive ? 2.8 : 2.1) * invZ;
      ctx.setLineDash([8 * invZ, 4 * invZ]);
      for (let i = 0; i < bPts.length - 1; i++) {
        ctx.beginPath();
        ctx.moveTo(bPts[i].x, bPts[i].y);
        ctx.lineTo(bPts[i + 1].x, bPts[i + 1].y);
        ctx.strokeStyle = terrainMixColor(bPts[i].terrainMix ?? brMix);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Branch label at midpoint
      const midPt = bPts[Math.floor(bPts.length * 0.5)];
      if (midPt && (interactive || brActive)) {
        ctx.fillStyle = brActive ? '#ffffff' : brColor;
        ctx.font = `bold ${Math.round(11 * invZ)}px monospace`;
        ctx.fillText(`B${bIdx + 1}`, midPt.x + 6 * invZ, midPt.y - 6 * invZ);
      }

      // Branch control handles
      if (interactive) {
        const rawPts = br.points || [];
        for (let i = 0; i < rawPts.length; i++) {
          const p = rawPts[i];
          const isSel =
            this.selected && this.selected.kind === 'branch' &&
            this.selected.branchIdx === bIdx && this.selected.index === i;
          const isHov =
            this.hover && this.hover.kind === 'branch' &&
            this.hover.branchIdx === bIdx && this.hover.index === i;
          const hasOverride =
            Number.isFinite(Number(p.halfWidth)) ||
            Number.isFinite(Number(p.wallOffset)) ||
            Number(p.bank) > 0 ||
            (p.terrainMix !== undefined && p.terrainMix !== null && Number.isFinite(Number(p.terrainMix)));
          const r = (isSel ? 7 : isHov ? 6.5 : 5) * invZ;
          if (hasOverride) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, (r + 3.2 * invZ), 0, Math.PI * 2);
            ctx.strokeStyle = '#5ad2ff';
            ctx.lineWidth = 1.6 * invZ;
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fillStyle = isSel ? '#ffffff' : brColor;
          ctx.fill();
          ctx.strokeStyle = '#0b1020';
          ctx.lineWidth = 1.6 * invZ;
          ctx.stroke();
        }
      }
    }

    // 5b. Bank ticks on the active spline: an arrow from each banked point toward its low side.
    if (interactive) this.drawBankTicks(ctx, mapDef, activeTarget, invZ);

    // 6. Main control point handles
    if (interactive) {
      const pts = mapDef.controlPoints;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const isSel = this.selected && this.selected.kind === 'main' && this.selected.index === i;
        const isHov = this.hover && this.hover.kind === 'main' && this.hover.index === i;
        const hasOverride =
          Number.isFinite(Number(p.halfWidth)) ||
          Number.isFinite(Number(p.wallOffset)) ||
          Number(p.bank) > 0 ||
          (p.terrainMix !== undefined && p.terrainMix !== null && Number.isFinite(Number(p.terrainMix)));
        const r = (isSel ? 8 : isHov ? 7 : 5.5) * invZ;

        if (hasOverride) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, (r + 3.4 * invZ), 0, Math.PI * 2);
          ctx.strokeStyle = '#5ad2ff';
          ctx.lineWidth = 1.6 * invZ;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? '#00ff66' : (isSel ? '#ffffff' : '#ffe047');
        ctx.fill();
        ctx.strokeStyle = '#0b1020';
        ctx.lineWidth = 1.8 * invZ;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.round(11 * invZ)}px monospace`;
        ctx.fillText(String(i), p.x + 8 * invZ, p.y - 6 * invZ);
      }
    }

    ctx.restore();
  }

  drawBankTicks(ctx, mapDef, activeTarget, invZ) {
    let pts;
    let closed;
    let cps;
    let host;
    if (typeof activeTarget === 'string' && activeTarget.startsWith('branch:')) {
      host = (mapDef.branches || [])[Number(activeTarget.slice(7))];
      if (!host || !Array.isArray(host.points) || host.points.length < 2) return;
      pts = buildBranchSpline(host.points, 48, {
        halfWidth: host.halfWidth ?? 26,
        wallOffset: host.wallOffset ?? 44,
        terrainMix: getBranchTerrainMix(host),
      });
      closed = false;
      cps = host.points;
    } else {
      host = mapDef;
      cps = mapDef.controlPoints || [];
      if (mapDef.chunked ? cps.length < 2 : cps.length < 3) return;
      pts = mainSplineSamples(mapDef, 48);
      closed = !mapDef.chunked;
    }
    if (!normalizeGrade(host.grade).bank || pts.length < 2) return;
    const { sigma, ctrlIndex } = computeControlBanks({ pts, closed, samplesPerSegment: 48, controlPoints: cps, bankOn: true });
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = '#ffb347';
    ctx.lineWidth = 2 * invZ;
    for (let i = 0; i < sigma.length; i++) {
      const s = sigma[i];
      if (Math.abs(s) < 0.01) continue;
      const p = pts[ctrlIndex[i]];
      const dir = s > 0 ? -1 : 1; // height = road + lateral * sigma along +normal: low side is -sign(sigma)
      const len = (12 + 60 * Math.abs(s)) * invZ;
      const ex = p.x + p.nx * dir * len;
      const ey = p.y + p.ny * dir * len;
      const head = 5 * invZ;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(ex, ey);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - p.nx * dir * head + p.tx * head, ey - p.ny * dir * head + p.ty * head);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - p.nx * dir * head - p.tx * head, ey - p.ny * dir * head - p.ty * head);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Draw the 3D fly-through camera position and view cone on the 2D canvas.
   */
  drawCameraIndicator(ctx, cam, zoom) {
    if (!cam) return;
    const invZ = 1 / Math.max(0.25, zoom);
    const coneLen = 75;
    const halfFov = 0.56;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cam.x, cam.y);
    ctx.lineTo(cam.x + Math.cos(cam.angle - halfFov) * coneLen, cam.y + Math.sin(cam.angle - halfFov) * coneLen);
    ctx.lineTo(cam.x + Math.cos(cam.angle + halfFov) * coneLen, cam.y + Math.sin(cam.angle + halfFov) * coneLen);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 240, 255, 0.18)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.85)';
    ctx.lineWidth = 1.5 * invZ;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cam.x, cam.y, 5.5 * invZ, 0, Math.PI * 2);
    ctx.fillStyle = '#00f0ff';
    ctx.fill();
    ctx.strokeStyle = '#07111f';
    ctx.lineWidth = 1.6 * invZ;
    ctx.stroke();
    ctx.restore();
  }
}
