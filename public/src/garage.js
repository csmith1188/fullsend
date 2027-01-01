// Parts-Driven Garage Workshop controller (pure state + canvas sprite/turntable renderer).
// Supports up to 5 owned builds, live 16-angle spinning chassis turntable,
// 8 Required + 7 Optional part slots, inventory install/remove/repair via Skill Checks,
// and Build Breakdown.

import { SPRITE_SHEET } from './config.js';
import { createTintedSpriteSheet } from './assets.js';
import {
  ALL_SLOTS,
  PARTS_CATALOG,
  computeBuildStats,
  getBuildColorIdx,
  getAllInstalledParts,
  getInstalledPartsForSlot,
  checkPartInstall,
  PART_GARAGE_SPACE,
  LIVERY_COLORS,
} from './parts-data.js';
import { SLOT_DISPLAY_ORDER } from './part-order.js';
import { computeBuildStatsWithCargo } from './cargo.js';
import { MINIVAN_COLOR } from './world-drive.js';

// Livery data lives in parts-data.js (shared with the server); re-exported here for existing imports.
export { LIVERY_COLORS };

export class GarageController {
  constructor(playerStore, callbacks = {}) {
    this.store = playerStore;
    this.callbacks = callbacks; // { onBuildChange, onNotice, onRequestSkillCheck }

    this.selectedSlotKey = SLOT_DISPLAY_ORDER[0];
    this.viewOnly = false;
    this.inspectedListing = null;
    this.previewBuildIdx = null;
    /** Non-fleet vehicle shown by pause VIEW CAR (e.g. Mom's Minivan). */
    this.previewBuild = null;
    /** Pit stop between tournament rounds: `{ buildIdx, buildIds, parts }` (see setPitStop). */
    this.pitStop = null;
    this.baseSuvImg = null;
    this.bodyBaseSheets = {};
    this.previewSheets = new Map();
    this.turntableAngle = 0;
  }

  setAssets(assets) {
    this.baseSuvImg = assets.suvSheetImg;
    this.bodyBaseSheets = assets.bodyBaseSheets || { suv: assets.suvSheetImg };
    this.previewSheets.clear();
  }

  setViewOnly(viewOnly, inspectedListing = null, previewBuildIdx = null, previewBuild = null) {
    this.viewOnly = Boolean(viewOnly);
    this.inspectedListing = this.viewOnly ? (inspectedListing || null) : null;
    this.previewBuild = (this.viewOnly && !this.inspectedListing && previewBuild) ? previewBuild : null;
    if (!this.viewOnly || this.inspectedListing || this.previewBuild) {
      this.previewBuildIdx = null;
    } else if (Number.isInteger(previewBuildIdx) && previewBuildIdx >= 0) {
      this.previewBuildIdx = previewBuildIdx;
    } else {
      this.previewBuildIdx = this.store.getActiveIndex();
    }
  }

  /**
   * Work on the race inventory only, without changing which car is the active one.
   * `buildIds` is a Set of the cars at the track (null: every car), `parts()` its loose parts.
   */
  setPitStop(pitStop) {
    this.pitStop = pitStop || null;
  }

  isPitStop() {
    return Boolean(this.pitStop);
  }

  /** Fleet positions this garage shows. */
  getFleetIndices() {
    const ids = this.pitStop && this.pitStop.buildIds;
    return this.store.getBuilds()
      .map((b, idx) => idx)
      .filter((idx) => !ids || ids.has(this.store.getBuilds()[idx].id));
  }

  /** Loose parts this garage can install or repair. */
  getLooseParts() {
    return this.pitStop ? this.pitStop.parts() : this.store.getInventory();
  }

  getLoosePartsForSlot(slotKey) {
    return this.getLooseParts().filter((p) => PARTS_CATALOG[p.partId]?.slot === slotKey);
  }

  /** The car being worked on. */
  _workBuild() {
    return this.pitStop ? this.store.getBuilds()[this.pitStop.buildIdx] : this.store.getActiveBuild();
  }

  /** Pause "VIEW CAR" locks inspection to the current vehicle — no fleet switching. */
  isPauseCarView() {
    return Boolean(this.viewOnly && !this.inspectedListing);
  }

  isViewOnly() {
    return this.viewOnly;
  }

  getInspectedListing() {
    return this.viewOnly ? this.inspectedListing : null;
  }

  isFaceSpaceInspect() {
    return Boolean(this.viewOnly && this.inspectedListing);
  }

  selectSlot(slotKey) {
    if (ALL_SLOTS.some((s) => s.key === slotKey)) {
      this.selectedSlotKey = slotKey;
    }
  }

  /** The non-fleet vehicle pause VIEW CAR is showing, if any. */
  getPreviewBuild() {
    return this.viewOnly ? this.previewBuild : null;
  }

  getDisplayedBuildIndex() {
    // Non-fleet preview (Mom's Minivan) matches no fleet slot.
    if (this.viewOnly && this.previewBuild) return -1;
    if (this.pitStop) return this.pitStop.buildIdx;
    const builds = this.store.getBuilds();
    if (this.viewOnly && this.previewBuildIdx !== null && builds.length > 0) {
      return Math.max(0, Math.min(builds.length - 1, this.previewBuildIdx));
    }
    return this.store.getActiveIndex();
  }

  selectDisplayedBuild(idx) {
    if (this.inspectedListing) return;
    // Pause VIEW CAR is locked to the current vehicle.
    if (this.isPauseCarView()) return;
    const builds = this.store.getBuilds();
    if (builds.length === 0) return;
    const clamped = Math.max(0, Math.min(builds.length - 1, idx));
    if (this.pitStop) {
      if (this.getFleetIndices().includes(clamped)) this.pitStop.buildIdx = clamped;
    } else if (this.viewOnly) {
      this.previewBuildIdx = clamped;
    } else {
      this.store.selectBuild(clamped);
      this.syncUI();
    }
  }

  setActiveBuildName(name) {
    if (this.viewOnly || this.pitStop) return;
    this.store.setActiveBuildName(name);
    this.syncUI();
  }

  _cargoState() {
    return {
      builds: this.store.getBuilds(),
      inventory: this.store.getCargoInventory(),
      activeBuildIdx: this.store.getActiveIndex(),
    };
  }

  _buildWithStats(b) {
    if (!b) return null;
    // FaceSpace inspect listings are not the player's fleet — skip cargo.
    // Mom's Minivan is not in the fleet either — no cargo, fixed white paint.
    const outsideFleet = b.isMinivan || (this.inspectedListing && this.inspectedListing.build === b);
    const stats = outsideFleet
      ? computeBuildStats(b)
      : computeBuildStatsWithCargo(b, this._cargoState());
    const colIdx = getBuildColorIdx(b);
    const col = LIVERY_COLORS[colIdx] || LIVERY_COLORS[0];
    if (b.isMinivan) {
      const [r, g, bl] = MINIVAN_COLOR;
      const hex = `#${[r, g, bl].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
      return { build: b, stats, colorIdx: colIdx, color: MINIVAN_COLOR, colorHex: hex };
    }
    return { build: b, stats, colorIdx: colIdx, color: col.rgb, colorHex: col.hex };
  }

  getActiveBuildWithStats() {
    return this._buildWithStats(this.store.getActiveBuild());
  }

  getBuildWithStats(buildIdx) {
    const builds = this.store.getBuilds();
    if (!Number.isInteger(buildIdx) || buildIdx < 0 || buildIdx >= builds.length) return null;
    return this._buildWithStats(builds[buildIdx]);
  }

  getDisplayedBuildWithStats() {
    if (this.viewOnly && this.inspectedListing && this.inspectedListing.build) {
      return this._buildWithStats(this.inspectedListing.build);
    }
    if (this.viewOnly && this.previewBuild) {
      return this._buildWithStats(this.previewBuild);
    }
    const builds = this.store.getBuilds();
    const b = builds[this.getDisplayedBuildIndex()] || this.store.getActiveBuild();
    return this._buildWithStats(b);
  }

  syncUI() {
    const info = this.getDisplayedBuildWithStats();
    if (!info) return;
    if (!this.viewOnly && this.callbacks.onBuildChange) {
      this.callbacks.onBuildChange(info);
    }
  }

  breakDownActiveBuild() {
    if (this.viewOnly || this.pitStop) return;
    const build = this.store.getActiveBuild();
    const installedCount = build ? getAllInstalledParts(build).length : 0;
    if (installedCount === 0) {
      if (this.callbacks.onNotice) {
        this.callbacks.onNotice('No installed parts to strip from this chassis.');
      }
      return;
    }
    if (!this.store.hasGarageSpace(installedCount * PART_GARAGE_SPACE)) {
      const sp = this.store.getGarageSpaceInfo();
      if (this.callbacks.onNotice) {
        this.callbacks.onNotice(
          `Need ${installedCount} free garage space (${sp.free} free). Sell parts or buy a Bay in Rainforest > Tools!`
        );
      }
      return;
    }
    if (!this.callbacks.onRequestSkillCheck) return;

    this.callbacks.onRequestSkillCheck({
      action: 'breakdown',
      buildId: build.id,
      slotKey: null,
      partUid: null,
      actionLabel: 'BREAK DOWN BUILD',
      partName: build.name || 'VEHICLE',
      complexity: 4,
      requiredStreak: 5,
      quality: '',
      isRepair: false,
      onResult: (res) => {
        if (res && res.player) this.store.applyServerState(res.player);
        if (this.callbacks.onNotice) {
          if (res && res.passed) {
            const count = res.count ?? installedCount;
            this.callbacks.onNotice(`Broke down build — returned ${count} part(s) to inventory!`);
          } else if (res && res.brokeItem) {
            const brokenLabel = res.brokenPartName || 'A part on the rig';
            this.callbacks.onNotice(`Break down failed! ${brokenLabel} BROKE on the rig.`);
          } else {
            this.callbacks.onNotice('Break down failed — all parts survived intact.');
          }
        }
        this.syncUI();
      },
    });
  }

  requestRemovePart(slotKey, partUid = null) {
    if (this.viewOnly) return;
    if (!this.pitStop && !this.store.canRemovePart()) {
      const sp = this.store.getGarageSpaceInfo();
      if (this.callbacks.onNotice) {
        this.callbacks.onNotice(
          `No garage space (${sp.used}/${sp.capacity}) to remove part! Sell parts or buy a Bay in Rainforest > Tools.`
        );
      }
      return;
    }
    const build = this._workBuild();
    if (!build || !build.parts) return;
    const installed = getInstalledPartsForSlot(build, slotKey);
    const inst = partUid ? installed.find((p) => p.uid === partUid) : installed[0];
    if (!inst) return;
    const def = PARTS_CATALOG[inst.partId];
    if (!def || !this.callbacks.onRequestSkillCheck) return;

    this.callbacks.onRequestSkillCheck({
      action: 'remove',
      buildId: build.id,
      slotKey,
      partUid: inst.uid,
      actionLabel: 'REMOVE PART',
      partName: def.name,
      complexity: def.complexity,
      quality: inst.quality,
      isRepair: false,
      onResult: (res) => {
        if (res && res.player) this.store.applyServerState(res.player);
        this.syncUI();
      },
    });
  }

  requestInstallPart(slotKey, partUid) {
    if (this.viewOnly) return;
    const build = this._workBuild();
    if (!build) return;
    const pInst = this.getLooseParts().find((p) => p.uid === partUid);
    if (!pInst || pInst.broken) return;
    const pDef = PARTS_CATALOG[pInst.partId];
    if (!pDef || !this.callbacks.onRequestSkillCheck) return;
    const rules = checkPartInstall(pDef, build, pInst.quality);
    if (!rules.ok) {
      if (this.callbacks.onNotice) this.callbacks.onNotice(rules.reason);
      return;
    }

    this.callbacks.onRequestSkillCheck({
      action: 'install',
      buildId: build.id,
      slotKey,
      partUid: pInst.uid,
      actionLabel: 'INSTALL PART',
      partName: pDef.name,
      complexity: pDef.complexity,
      quality: pInst.quality,
      isRepair: false,
      onResult: (res) => {
        if (res && res.player) this.store.applyServerState(res.player);
        if (res && res.passed && this.callbacks.onReturnToParts) this.callbacks.onReturnToParts();
        this.syncUI();
      },
    });
  }

  requestRepairInstalledPart(slotKey, partUid = null) {
    if (this.viewOnly) return;
    const build = this._workBuild();
    if (!build || !build.parts) return;
    const installed = getInstalledPartsForSlot(build, slotKey);
    const inst = partUid ? installed.find((p) => p.uid === partUid) : installed[0];
    if (!inst || !inst.broken) return;
    const def = PARTS_CATALOG[inst.partId];
    if (!def || !this.callbacks.onRequestSkillCheck) return;

    this.callbacks.onRequestSkillCheck({
      action: 'repair_installed',
      buildId: build.id,
      slotKey,
      partUid: inst.uid,
      actionLabel: 'REPAIR IN-PLACE',
      partName: def.name,
      complexity: def.complexity,
      quality: inst.quality,
      isRepair: true,
      inPlace: true,
      onResult: (res) => {
        if (res && res.player) this.store.applyServerState(res.player);
        if (res && res.passed && res.brokeItem) {
          if (this.callbacks.onNotice) {
            this.callbacks.onNotice(`In-place repair completed, but ${def.name} broke and stayed installed!`);
          }
        } else if (res && res.passed && this.callbacks.onReturnToParts) {
          this.callbacks.onReturnToParts();
        }
        this.syncUI();
      },
    });
  }

  requestRepairPart(partUid) {
    if (this.viewOnly) return;
    const pInst = this.getLooseParts().find((p) => p.uid === partUid);
    if (!pInst || !pInst.broken) return;
    const pDef = PARTS_CATALOG[pInst.partId];
    if (!pDef || !this.callbacks.onRequestSkillCheck) return;

    this.callbacks.onRequestSkillCheck({
      action: 'repair_inventory',
      buildId: null,
      slotKey: pDef.slot,
      partUid: pInst.uid,
      actionLabel: 'REPAIR BROKEN PART',
      partName: pDef.name,
      complexity: pDef.complexity,
      quality: pInst.quality,
      isRepair: true,
      onResult: (res) => {
        if (res && res.player) this.store.applyServerState(res.player);
        this.syncUI();
      },
    });
  }

  getPreviewSheet(bodyId, colorIdx) {
    if (!this.baseSuvImg) return null;
    const key = `${bodyId || 'suv'}:${colorIdx}`;
    if (!this.previewSheets.has(key)) {
      const baseImg = (this.bodyBaseSheets && this.bodyBaseSheets[bodyId]) || this.baseSuvImg;
      this.previewSheets.set(
        key,
        createTintedSpriteSheet(baseImg, LIVERY_COLORS[colorIdx || 0].rgb)
      );
    }
    return this.previewSheets.get(key);
  }

  getPreviewSheetByRgb(bodyId, rgb) {
    if (!this.baseSuvImg) return null;
    const raw = rgb && !Array.isArray(rgb) && Array.isArray(rgb.rgb) ? rgb.rgb : rgb;
    const c = Array.isArray(raw) && raw.length >= 3 ? raw : LIVERY_COLORS[0].rgb;
    const key = `${bodyId || 'suv'}:rgb:${c[0]},${c[1]},${c[2]}`;
    if (!this.previewSheets.has(key)) {
      const baseImg = (this.bodyBaseSheets && this.bodyBaseSheets[bodyId]) || this.baseSuvImg;
      this.previewSheets.set(key, createTintedSpriteSheet(baseImg, c));
    }
    return this.previewSheets.get(key);
  }

  _drawSheetPreview(ctx, sheet, x, y, w, h, liftNorm = 0) {
    if (!sheet) return;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    // Frame 6 = front-right 3/4 showroom view
    const frame = 6;
    const srcX = frame * SPRITE_SHEET.frameW;
    const padX = w >= 60 ? 8 : 2;
    const padY = h >= 48 ? 10 : 2;
    const scale = Math.min((w - padX) / SPRITE_SHEET.frameW, (h - padY) / SPRITE_SHEET.frameH);
    const dw = Math.max(1, Math.round(SPRITE_SHEET.frameW * scale));
    const dh = Math.max(1, Math.round(SPRITE_SHEET.frameH * scale));
    const visualLiftPx = Math.round((Number(liftNorm) || 0) * (h >= 48 ? 5 : 2));

    ctx.fillStyle = 'rgba(0, 0, 0, 0.50)';
    ctx.beginPath();
    ctx.ellipse(x + w * 0.5, y + h * 0.78, Math.round(dw * 0.36), Math.round(dh * 0.14), 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.drawImage(
      sheet,
      srcX,
      0,
      SPRITE_SHEET.frameW,
      SPRITE_SHEET.frameH,
      Math.round(x + (w - dw) * 0.5),
      Math.round(y + h * 0.80 - dh * 0.80 - visualLiftPx),
      dw,
      dh
    );
    ctx.restore();
  }

  drawChassisPreview(ctx, x, y, w, h, bodyId, colorIdx, liftNorm = 0) {
    const sheet = this.getPreviewSheet(bodyId, colorIdx);
    this._drawSheetPreview(ctx, sheet, x, y, w, h, liftNorm);
  }

  drawVehiclePreviewByRgb(ctx, x, y, w, h, bodyId, rgb, liftNorm = 0) {
    const sheet = this.getPreviewSheetByRgb(bodyId, rgb);
    this._drawSheetPreview(ctx, sheet, x, y, w, h, liftNorm);
  }

  drawTurntable(ctx, cx, cy, scale = 2.6) {
    const info = this.getDisplayedBuildWithStats();
    if (!info) return;
    const sheet = info.build && info.build.isMinivan
      ? this.getPreviewSheetByRgb(info.stats.body, info.color)
      : this.getPreviewSheet(info.stats.body, info.colorIdx);

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // Turntable pedestal disc
    const discRx = Math.round(44 * scale);
    const discRy = Math.round(13 * scale);
    const discY = Math.round(cy + 26 * (scale / 2.6));

    ctx.fillStyle = '#081024';
    ctx.beginPath();
    ctx.ellipse(cx, discY + 6, discRx + 4, discRy + 2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#152852';
    ctx.beginPath();
    ctx.ellipse(cx, discY, discRx, discRy, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#5ca8e8';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Inner turntable ring
    ctx.strokeStyle = '#2d4c94';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(cx, discY, Math.round(discRx * 0.72), Math.round(discRy * 0.72), 0, 0, Math.PI * 2);
    ctx.stroke();

    if (sheet) {
      const frame = Math.floor((this.turntableAngle / (Math.PI * 2)) * SPRITE_SHEET.frames) % SPRITE_SHEET.frames;
      const srcX = frame * SPRITE_SHEET.frameW;
      const dw = Math.round(SPRITE_SHEET.frameW * scale);
      const dh = Math.round(SPRITE_SHEET.frameH * scale);
      const visualLiftPx = Math.round(info.stats.liftNorm * 14);

      // Ground shadow under chassis
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.beginPath();
      ctx.ellipse(cx, discY - 2, Math.round(dw * 0.34), Math.round(dh * 0.11), 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.drawImage(
        sheet,
        srcX,
        0,
        SPRITE_SHEET.frameW,
        SPRITE_SHEET.frameH,
        Math.round(cx - dw * 0.5),
        Math.round(discY - dh * 0.78 - visualLiftPx),
        dw,
        dh
      );
    }

    ctx.restore();
  }

  tick(dt) {
    this.turntableAngle = (this.turntableAngle + dt * 0.9) % (Math.PI * 2);
  }
}
