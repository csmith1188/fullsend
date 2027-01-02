// Retro F-Zero arcade HUD & live top-down minimap drawn directly onto canvas.

import { SCREEN_W, SCREEN_H } from './screen-mode.js';
import { TOTAL_LAPS, RACE_GRID_SIZE, SPRITE_SHEET, SPEED_TO_MPH, getDnfBannerText, getDnfShortLabel, getWeatherMode, isVehicleDead, RACE_COUNTDOWN_SEC } from './config.js';
import { getRacerSpriteSheet, getRadioPortraitSprite, getHeadLightSheet, racerTailLightsOn } from './assets.js';
import { fogAt, fogOf } from './fog-look.js';
import { resolveMobileLayout } from './mobile-input.js';
import { sortSlotLabels } from './part-order.js';
import { fitText } from './text-fit.js';

/** @typedef {{ x: number, y: number, w: number, h: number }} HudRect */

/**
 * Layout rects for in-race mobile touch chrome (game space 480×270).
 * @param {object} player
 * @param {object | null} layout optional saved layout overrides
 */
export function getMobileHudHitTargets(player, layout = null) {
  return resolveMobileLayout(layout, player);
}

function drawMobileTouchButton(ctx, rect, label, { active = false, accent = '#52ffff' } = {}) {
  if (!rect) return;
  ctx.fillStyle = active ? 'rgba(20, 60, 90, 0.78)' : 'rgba(8, 14, 26, 0.55)';
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.strokeStyle = active ? accent : 'rgba(82, 180, 255, 0.45)';
  ctx.lineWidth = 1;
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
  ctx.font = 'bold 9px "Courier New", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = active ? accent : 'rgba(220, 232, 255, 0.88)';
  ctx.fillText(label, rect.x + rect.w * 0.5, rect.y + rect.h * 0.5);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
}

/**
 * Draw translucent left-side mobile controls + tilt toggle + optional toast.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} player
 * @param {{ tiltMode?: boolean, toast?: string, held?: { handbrake?: boolean, drive?: boolean } } | null} mobileUi
 */
export function renderMobileRaceControls(ctx, player, mobileUi = null) {
  if (!player || !mobileUi) return;
  const targets = getMobileHudHitTargets(player, mobileUi.layout || null);
  const held = mobileUi.held || {};

  drawMobileTouchButton(ctx, targets.tiltToggle, 'TILT', {
    active: Boolean(mobileUi.tiltMode),
    accent: '#ffe047',
  });

  drawMobileTouchButton(ctx, targets.handbrake, 'HB', {
    active: Boolean(held.handbrake),
    accent: '#ff9a4d',
  });

  if (targets.driveSelect) {
    const engaged = Boolean(player.fourWdEngaged);
    drawMobileTouchButton(ctx, targets.driveSelect, engaged ? '4WD' : '2WD', {
      active: engaged,
      accent: '#52ffff',
    });
  }

  if (targets.gear) {
    const g = targets.gear;
    const cx = g.x + g.w * 0.5;
    ctx.font = 'bold 10px "Courier New", monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255, 224, 71, 0.90)';
    ctx.fillText('▲', cx, g.y + 2);
    ctx.fillText('▼', cx, g.y + g.h - 14);
    ctx.textAlign = 'left';
  }

  const toast = mobileUi.toast || '';
  if (toast) {
    ctx.font = 'bold 10px "Courier New", monospace';
    const tw = Math.ceil(ctx.measureText(toast).width) + 16;
    const tx = Math.round((SCREEN_W - tw) * 0.5);
    const ty = 50;
    ctx.fillStyle = 'rgba(8, 14, 26, 0.82)';
    ctx.fillRect(tx, ty, tw, 18);
    ctx.strokeStyle = 'rgba(255, 224, 71, 0.7)';
    ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, 17);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffe047';
    ctx.fillText(toast, SCREEN_W * 0.5, ty + 4);
    ctx.textAlign = 'left';
  }
}

export function getHudWeatherDisplay(state) {
  const wm = getWeatherMode(state.weather, Boolean(state.isRain));
  if (wm.id === 'hell') {
    return {
      badge: 'HELL',
      compactBadge: 'HELL',
      color: '#ff6666',
      countdown: 'HELL',
    };
  }
  if (wm.id === 'night') {
    return {
      badge: 'NIGHT',
      compactBadge: 'NIGHT',
      color: '#9bb8ff',
      countdown: 'NIGHT RUN — HEADLIGHTS ON',
    };
  }
  if (wm.id === 'storm') {
    return {
      badge: 'STORM',
      compactBadge: 'STORM',
      color: '#c9d7ff',
      countdown: 'STORM! HEAVY RAIN & MUD',
    };
  }
  if (wm.id === 'fog') {
    return {
      badge: 'FOG',
      compactBadge: 'FOG',
      color: '#dfe6ec',
      countdown: 'HEAVY FOG! SHORT VIEW',
    };
  }
  if (wm.id === 'rain') {
    return {
      badge: 'RAIN / MUD',
      compactBadge: 'RAIN/MUD',
      color: '#7cd4ff',
      countdown: 'RAIN! MUD ZONES ACTIVE',
    };
  }
  return null;
}

export function formatTime(sec) {
  if (!Number.isFinite(sec)) return '--:--.--';
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const hundredths = Math.floor((clamped * 100) % 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

export function ordinal(n) {
  if (n === 1) return '1ST';
  if (n === 2) return '2ND';
  if (n === 3) return '3RD';
  return `${n}TH`;
}

export function getRadioPortraitImage(assets, charId) {
  if (!assets) return null;
  if (assets.radioPortraits) {
    return assets.radioPortraits[charId] || assets.radioPortraits.pit_girl || assets.pitGirlRadioImg || null;
  }
  return assets.pitGirlRadioImg || null;
}

export function drawRadioPortrait(ctx, img, progress, bottomY, targetW) {
  if (!img || !Number.isFinite(progress) || progress <= 0.001) return;
  if (!img.naturalWidth || !img.naturalHeight) return;

  const t = Math.max(0, Math.min(1, progress));
  const eased = 1 - Math.pow(1 - t, 3);
  const sprite = getRadioPortraitSprite(img, targetW);
  ctx.drawImage(sprite, Math.round((eased - 1) * targetW), bottomY - sprite.height);
}

export function drawRadioSubtitle(ctx, subtitle, x, bottomY, minW, maxW, compact = false) {
  if (!subtitle || !subtitle.text || subtitle.alpha <= 0.01) return;

  const fontSize = compact ? 7 : 8;
  const lineH = compact ? 9 : 10;
  const padX = compact ? 5 : 6;
  const padY = compact ? 3 : 4;
  const dotSpace = compact ? 8 : 9;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, subtitle.alpha));
  ctx.font = `bold ${fontSize}px "Courier New", monospace`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  const maxTextW = Math.max(40, maxW - padX * 2 - dotSpace);
  const words = String(subtitle.text).split(/\s+/);
  const lines = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (!current || ctx.measureText(candidate).width <= maxTextW) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);

  let widest = 0;
  for (const line of lines) {
    widest = Math.max(widest, ctx.measureText(line).width);
  }

  const panelW = Math.min(maxW, Math.max(minW, Math.ceil(widest + padX * 2 + dotSpace)));
  const panelH = lines.length * lineH + padY * 2 - (compact ? 1 : 2);
  const y = bottomY - panelH;

  drawPanel(ctx, x, y, panelW, panelH);

  // Small radio transmission LED indicator
  const dotSize = compact ? 3 : 4;
  const dotY = y + padY + Math.floor((lineH - dotSize) * 0.5) - 1;
  ctx.fillStyle = '#ffe047';
  ctx.fillRect(x + padX, dotY, dotSize, dotSize);

  ctx.fillStyle = '#fff3b0';
  const textX = x + padX + dotSpace;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], textX, y + padY + i * lineH);
  }

  ctx.restore();
}

/** `badge` ({ x, h, font, textY }) draws it as a small left-aligned tag instead of a centered banner. */
export function drawLapBanner(ctx, racer, totalLaps, raceTime, mode, y, compact = false, badge = null) {
  if (
    !racer ||
    mode !== 'RACING' ||
    racer.exploded ||
    racer.finished ||
    racer.wrongWayAlert ||
    !Number.isFinite(totalLaps) ||
    racer.lap <= 1
  ) {
    return;
  }

  const elapsed = raceTime - (racer.lapStartTime || 0);
  const duration = 2.8;
  if (elapsed < 0 || elapsed >= duration) return;

  const lapsRemaining = totalLaps - racer.lap + 1;
  if (lapsRemaining < 1) return;

  const isFinal = lapsRemaining === 1;
  const label = isFinal ? 'FINAL LAP' : `${lapsRemaining} LAPS ${badge ? 'LEFT' : 'REMAINING'}`;

  const fadeIn = Math.min(1, elapsed / 0.15);
  const fadeOut = elapsed > duration - 0.45 ? Math.max(0, (duration - elapsed) / 0.45) : 1;
  const alpha = fadeIn * fadeOut;
  if (alpha <= 0.01) return;

  const fontSize = compact ? 11 : 15;
  const padX = compact ? 8 : 12;
  const padY = compact ? 3 : 4;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = badge ? badge.font : `bold ${fontSize}px "Courier New", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  const textW = ctx.measureText(label).width;
  const boxW = Math.ceil(textW + (badge ? 5 : padX) * 2);
  const boxH = badge ? badge.h : fontSize + padY * 2;
  const bx = badge ? badge.x : Math.round(SCREEN_W * 0.5 - boxW * 0.5);
  const textX = bx + boxW * 0.5;
  const textY = y + (badge ? badge.textY : padY);

  ctx.fillStyle = isFinal ? 'rgba(32, 18, 6, 0.82)' : 'rgba(8, 16, 30, 0.80)';
  ctx.fillRect(bx, y, boxW, boxH);
  ctx.strokeStyle = isFinal ? 'rgba(255, 224, 71, 0.90)' : 'rgba(82, 255, 255, 0.78)';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx + 0.5, y + 0.5, boxW - 1, boxH - 1);

  const flashFinal = isFinal && elapsed < 1.2 && (Math.floor(elapsed * 8) & 1) === 1;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
  if (!badge) ctx.fillText(label, textX + 1, textY + 1);
  ctx.fillStyle = isFinal ? (flashFinal ? '#ffffff' : '#ffe047') : '#52ffff';
  ctx.fillText(label, textX, textY);

  ctx.restore();
}

/** Cars in race order: running cars by place, wrecked cars last. */
export function rankedRacers(racers) {
  return [...racers].sort((a, b) => {
    if (Boolean(a.exploded) !== Boolean(b.exploded)) return a.exploded ? 1 : -1;
    return (a.rank || 99) - (b.rank || 99) || (b.totalProgress || 0) - (a.totalProgress || 0);
  });
}

/** Sessions where places mean something: not Practice, Time Trial or the open world. */
export function hasRankings(sessionMode, racers) {
  return !['WORLD', 'PRACTICE', 'TIME_TRIAL'].includes(sessionMode) && Array.isArray(racers) && racers.length > 1;
}

/**
 * Where the race info grows to while Select / Tab is held, in 480x270 HUD units: the standings
 * under the status card and the map from the minimap's corner. The menus draw both (canvas-ui.js);
 * the HUD leaves out its small versions and moves the map tags above the bigger map.
 */
export const RACE_INFO_WIDE = Object.freeze({
  list: Object.freeze({ x: 8, y: 51, w: 134 }),
  map: Object.freeze({ x: 328, y: 118, size: 147 }),
});

const RANKING_NAME_CHARS = 8;

/** Small always-on race order: place, paint colour (as on the minimap) and a short name. */
export function drawCompactRankings(ctx, state, x, y, { w, rowH, font, textY = 1 }) {
  const { player, racers, sessionMode = 'TOURNAMENT' } = state;
  if (state.raceInfoExpanded || !hasRankings(sessionMode, racers)) return;
  const rows = rankedRacers(racers).slice(0, RACE_GRID_SIZE);
  drawPanel(ctx, x, y, w, rows.length * rowH + 3);
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  rows.forEach((r, i) => {
    const ry = y + 2 + i * rowH;
    const own = r === player;
    const gone = Boolean(r.disconnected || r.dnfReason === 'quit');
    if (own) {
      ctx.fillStyle = 'rgba(53, 208, 255, 0.28)';
      ctx.fillRect(x + 1, ry, w - 2, rowH);
    }
    const out = gone || r.exploded;
    ctx.fillStyle = gone ? '#7a8ba3' : r.exploded ? '#ff6b6b' : i === 0 ? '#ffe047' : '#ffffff';
    ctx.fillText(gone ? '-' : r.exploded ? 'X' : String(i + 1), x + 3, ry + textY);
    if (!own && isDarkPaint(r.color)) {
      ctx.fillStyle = DARK_PAINT_RIM;
      ctx.fillRect(x + 10, ry + Math.floor((rowH - 5) / 2) - 1, 6, 7);
    }
    ctx.fillStyle = own ? '#35e8ff' : racerHudColor(r);
    ctx.fillRect(x + 11, ry + Math.floor((rowH - 5) / 2), 4, 5);
    const name = own ? 'YOU' : String(r.displayName || r.name || r.buildName || 'RACER').toUpperCase();
    ctx.fillStyle = out ? '#7a8ba3' : r.finished ? '#4dff91' : own ? '#52ffff' : '#dce8ff';
    ctx.fillText(name.slice(0, RANKING_NAME_CHARS).trim(), x + 18, ry + textY);
  });
  ctx.restore();
}

export function renderHUD(ctx, state, assets) {
  const { player, racers, raceTime, mode } = state;
  if (!player) return;

  ctx.save();
  ctx.textBaseline = 'top';

  // --- Radio Character Portrait (slides in from bottom-left behind HUD elements) ---
  if (assets && state.radioPortrait && state.radioPortrait.p1 > 0.001) {
    const portraitChar = state.radioPortraitChar ? state.radioPortraitChar.p1 : 'pit_girl';
    const portraitImg = getRadioPortraitImage(assets, portraitChar);
    if (portraitImg) {
      drawRadioPortrait(ctx, portraitImg, state.radioPortrait.p1, SCREEN_H, 161);
    }
  }

  // --- Top-left: Mode / Rank & Lap ---
  const sessionMode = state.sessionMode || 'TOURNAMENT';
  const totalLaps = state.totalLaps ?? TOTAL_LAPS;
  drawPanel(ctx, 8, 6, sessionMode === 'WORLD' ? 168 : 134, 42);

  if (sessionMode === 'WORLD') {
    ctx.font = 'bold 11px "Courier New", monospace';
    ctx.fillStyle = player.exploded ? '#ff4d4d' : '#ffe047';
    ctx.fillText(player.exploded ? 'WRECKED' : 'CEDAR VALLEY', 14, 10);
    ctx.font = '10px "Courier New", monospace';
    ctx.fillStyle = '#52ffff';
    ctx.fillText(state.worldClock || 'ON THE ROAD', 14, 28);
  } else if (sessionMode === 'PRACTICE') {
    ctx.font = 'bold 11px "Courier New", monospace';
    ctx.fillStyle = player.exploded ? '#ff4d4d' : '#ffe047';
    ctx.fillText(player.exploded ? 'WRECKED' : 'PRACTICE', 14, 10);
    ctx.font = '10px "Courier New", monospace';
    ctx.fillStyle = '#52ffff';
    ctx.fillText(`BEST ${formatTime(player.bestLapTime)}`, 14, 28);
  } else if (sessionMode === 'TIME_TRIAL') {
    ctx.font = 'bold 11px "Courier New", monospace';
    ctx.fillStyle = '#ffe047';
    ctx.fillText('TIME TRIAL', 14, 10);
    ctx.fillStyle = '#5ce6ff';
    ctx.fillText(`L ${Math.min(player.lap, totalLaps)}/${totalLaps}`, 94, 10);
    ctx.font = '10px "Courier New", monospace';
    ctx.fillStyle = '#d4e4ff';
    ctx.fillText(`TIME ${formatTime(raceTime)}`, 14, 24);
    ctx.fillStyle = '#52ffff';
    ctx.fillText(`BEST ${formatTime(player.bestLapTime)}`, 14, 35);
  } else {
    const remainingCount = racers.reduce((acc, r) => acc + (r.exploded ? 0 : 1), 0);
    if (player.exploded) {
      ctx.font = 'bold 20px "Courier New", monospace';
      ctx.fillStyle = '#ff4d4d';
      ctx.fillText('DNF', 14, 11);
    } else {
      const displayRank = remainingCount > 0 ? Math.min(player.rank, remainingCount) : player.rank;
      ctx.font = 'bold 20px "Courier New", monospace';
      ctx.fillStyle = displayRank === 1 ? '#ffe047' : '#ffffff';
      ctx.fillText(ordinal(displayRank), 14, 11);

      ctx.font = 'bold 11px "Courier New", monospace';
      ctx.fillStyle = '#8fa9cc';
      ctx.fillText(`/${remainingCount}`, 54, 18);
    }

    ctx.fillStyle = '#5ce6ff';
    ctx.fillText(`LAP ${Math.min(player.lap, totalLaps)}/${totalLaps}`, 82, 11);

    ctx.font = '10px "Courier New", monospace';
    ctx.fillStyle = '#d4e4ff';
    const rdLabel = sessionMode === 'ONLINE'
      ? `ONLINE${state.onlineTournament ? ` RD ${state.onlineTournament.round + 1}/${state.onlineTournament.totalRounds}` : ''}${state.onlinePingMs != null ? ` ${state.onlinePingMs}ms` : ''} `
      : sessionMode === 'CONTEST'
        ? 'CONTEST '
        : (state.tournament ? `RD ${state.tournament.round + 1}/${state.tournament.totalRounds} ` : '');
    ctx.fillText(`${rdLabel}${formatTime(raceTime)}`, 14, 34);
  }

  // --- Left side under the card: race order (touch: between the tilt and handbrake buttons) ---
  drawCompactRankings(ctx, state, 8, state.mobileControls ? 76 : 51, {
    w: 60, rowH: state.mobileControls ? 8 : 9, font: 'bold 8px "Courier New", monospace',
  });

  // --- Rearview mirror, centered between the lap/time card and integrity bar ---
  drawRearviewMirror(ctx, player, racers, assets, rearviewMirrorRect(sessionMode), false, state.track, viewLighting(state));

  // --- DNF announcements directly below rearview ---
  const activeDnfs = Array.isArray(state.dnfAnnouncements) ? Math.min(2, state.dnfAnnouncements.length) : 0;
  renderDnfAnnouncements(ctx, state.dnfAnnouncements, {
    startY: 45,
    boxH: 15,
    gap: 2,
    minW: 120,
    maxW: 196,
    maxVisible: 2,
    font: 'bold 9px "Courier New", monospace',
    textOffsetY: 3,
  });

  // --- Lap completion banner ("X LAPS REMAINING" / "FINAL LAP") ---
  drawLapBanner(ctx, player, totalLaps, raceTime, mode, 48 + activeDnfs * 17, false);

  // --- Part Break Alerts (single-part breakage notification) ---
  renderPartBreakAlerts(ctx, state.partBreakAlerts, {
    startY: 70 + activeDnfs * 17,
    boxH: 24,
    gap: 3,
    maxW: 256,
    maxVisible: 2,
    compact: false,
  });

  // --- Top-right: Integrity Bar (restored ONLY on F-Zero Pit Strips) ---
  drawPanel(ctx, SCREEN_W - 134, 6, 126, 36);
  ctx.font = 'bold 9px "Courier New", monospace';
  ctx.fillStyle = player.recharging ? '#ff77f5' : '#8fa9cc';
  ctx.fillText(player.recharging ? 'INTEGRITY +PIT+' : 'INTEGRITY', SCREEN_W - 128, 10);

  const barX = SCREEN_W - 128;
  const barY = 23;
  const barW = 114;
  const barH = 11;
  ctx.fillStyle = '#121a2b';
  ctx.fillRect(barX, barY, barW, barH);

  const fillW = Math.round((player.integrity / 100) * barW);
  const barColor = player.recharging
    ? '#ff66f0'
    : (player.manualBoosting || player.boostTimer > 0)
      ? '#52ffff'
      : player.integrity < 25
        ? '#ff4d4d'
        : '#38d86b';
  ctx.fillStyle = barColor;
  ctx.fillRect(barX, barY, fillW, barH);
  ctx.strokeStyle = player.recharging ? '#ff99f8' : '#6e8bb5';
  ctx.lineWidth = 1;
  ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

  // --- Right side under Integrity: Persistent vertical list of broken parts ---
  renderBrokenPartsList(ctx, player, {
    x: SCREEN_W - 134,
    y: 45,
    w: 126,
    maxRows: 8,
    compact: false,
  });

  // --- Bottom-left: Speedometer + Gear + Drivetrain + Live Tachometer (RPM) ---
  drawPanel(ctx, 8, SCREEN_H - 64, 170, 56);
  const mph = Math.round(player.speed * SPEED_TO_MPH);
  const rpm = Math.max(0, Math.min(1, player.rpm ?? 0.14));
  const isManual = player.transmission === 'MANUAL';
  const maxGears = player.maxGears || (isManual ? 5 : 4);
  const shiftAlert = isManual && !player.inReverse && rpm > (player.gear === 4 ? 0.95 : 0.90) && player.gear < maxGears;

  // Gear indicator box
  ctx.fillStyle = shiftAlert && (Math.floor(raceTime * 10) & 1) ? '#ff3b3b' : '#101b30';
  ctx.fillRect(13, SCREEN_H - 59, 42, 25);
  ctx.strokeStyle = shiftAlert ? '#ffe047' : '#4a85c2';
  ctx.lineWidth = 1;
  ctx.strokeRect(13.5, SCREEN_H - 58.5, 41, 24);

  const gearChar = player.inReverse
    ? 'R'
    : String(player.gear || 1);
  ctx.font = 'bold 17px "Courier New", monospace';
  ctx.fillStyle = shiftAlert ? '#ffe047' : '#52ffff';
  ctx.textAlign = 'center';
  ctx.fillText(gearChar, 34, SCREEN_H - 58);
  ctx.font = 'bold 8px "Courier New", monospace';
  ctx.fillStyle = isManual ? '#ffbe55' : '#7fa3cc';
  ctx.fillText(isManual ? 'MAN' : 'AUTO', 34, SCREEN_H - 43);

  // Combined Drive Type / Selectable 4WD box directly below transmission gear
  const driveMode = player.drivetrainMode || (player.spec && player.spec.drivetrainMode) || 'AWD';
  const isSelect4wd = driveMode === 'SELECT_4WD';
  const engaged = Boolean(player.fourWdEngaged);
  const vehicleDead = isVehicleDead(player.spec);
  const activeDriveLabel = vehicleDead ? 'DEAD' : (isSelect4wd ? (engaged ? '4WD' : '2WD') : driveMode);
  const driveBoxX = 13;
  const driveBoxY = SCREEN_H - 32;
  const driveBoxW = 42;
  const driveBoxH = 21;

  if (isSelect4wd && !vehicleDead) {
    ctx.fillStyle = engaged ? 'rgba(12, 52, 78, 0.92)' : 'rgba(12, 20, 36, 0.85)';
    ctx.fillRect(driveBoxX, driveBoxY, driveBoxW, driveBoxH);
    ctx.strokeStyle = engaged ? '#52ffff' : 'rgba(92, 165, 224, 0.72)';
    ctx.lineWidth = 1;
    ctx.strokeRect(driveBoxX + 0.5, driveBoxY + 0.5, driveBoxW - 1, driveBoxH - 1);

    ctx.font = 'bold 11px "Courier New", monospace';
    ctx.fillStyle = engaged ? '#52ffff' : '#a8c2e0';
    ctx.fillText(activeDriveLabel, driveBoxX + driveBoxW * 0.5, driveBoxY + 1);
    ctx.font = 'bold 8px "Courier New", monospace';
    ctx.fillStyle = '#ffe047';
    ctx.fillText('[F/Y]', driveBoxX + driveBoxW * 0.5, driveBoxY + 12);
  } else {
    ctx.fillStyle = vehicleDead ? 'rgba(58, 12, 18, 0.90)' : 'rgba(12, 20, 36, 0.78)';
    ctx.fillRect(driveBoxX, driveBoxY, driveBoxW, driveBoxH);
    ctx.strokeStyle = vehicleDead
      ? 'rgba(255, 77, 77, 0.90)'
      : activeDriveLabel === '4WD'
        ? 'rgba(82, 255, 255, 0.65)'
        : (activeDriveLabel === 'AWD' ? 'rgba(56, 232, 120, 0.55)' : 'rgba(110, 145, 190, 0.50)');
    ctx.lineWidth = 1;
    ctx.strokeRect(driveBoxX + 0.5, driveBoxY + 0.5, driveBoxW - 1, driveBoxH - 1);

    ctx.font = 'bold 12px "Courier New", monospace';
    ctx.fillStyle = vehicleDead
      ? '#ff4d4d'
      : (activeDriveLabel === '4WD' ? '#52ffff' : (activeDriveLabel === 'AWD' ? '#38e878' : '#b7d4ff'));
    ctx.fillText(activeDriveLabel, driveBoxX + driveBoxW * 0.5, driveBoxY + 5);
  }
  ctx.textAlign = 'left';

  // Digital MPH readout
  ctx.font = 'bold 20px "Courier New", monospace';
  ctx.fillStyle = (player.boostTimer > 0 || player.manualBoosting) ? '#52ffff' : '#ffffff';
  ctx.fillText(String(mph).padStart(3, '0'), 61, SCREEN_H - 57);
  ctx.font = 'bold 9px "Courier New", monospace';
  ctx.fillStyle = '#8fa9cc';
  ctx.fillText('MPH', 102, SCREEN_H - 50);

  // RPM numeric readout (x1000; 0.0K when engine is broken)
  const engineDead = Boolean(player.spec && player.spec.engineBroken);
  const rpmVal = engineDead ? '0.0' : (1 + rpm * 7).toFixed(1);
  ctx.font = 'bold 8px "Courier New", monospace';
  ctx.fillStyle = engineDead ? '#ff4d4d' : (rpm > 0.86 ? '#ff4d4d' : '#b7d4ff');
  ctx.fillText(`${rpmVal}K RPM`, 128, SCREEN_H - 50);

  // Segmented Arcade Tachometer Bar (20 LED segments)
  const segCount = 20;
  const litSegs = engineDead ? 0 : Math.round(rpm * segCount);
  const barX0 = 61;
  const barY0 = SCREEN_H - 34;
  const segW = 4;
  const segGap = 1.5;
  for (let s = 0; s < segCount; s++) {
    const frac = (s + 1) / segCount;
    let col = '#1a2742';
    if (s < litSegs) {
      if (frac > 0.85) col = '#ff3b3b';
      else if (frac > 0.65) col = '#ffe047';
      else col = '#38e878';
    }
    ctx.fillStyle = col;
    ctx.fillRect(Math.round(barX0 + s * (segW + segGap)), barY0, segW, 11);
  }

  // Subtle tachometer scale ticks (1..8) / Shift prompt
  if (shiftAlert) {
    ctx.font = 'bold 9px "Courier New", monospace';
    ctx.fillStyle = '#ffe047';
    ctx.fillText('SHIFT UP!', 61, SCREEN_H - 20);
  } else {
    ctx.font = '7px "Courier New", monospace';
    ctx.fillStyle = '#6f8bb3';
    ctx.fillText('1   3   5   7 RED', 61, SCREEN_H - 19);
  }

  // --- Radio Voiceline Subtitle (above speed/transmission dash) ---
  if (state.radioSubtitles && state.radioSubtitles.p1) {
    drawRadioSubtitle(ctx, state.radioSubtitles.p1, 8, SCREEN_H - 68, 170, 232, false);
  }

  // --- Bottom-right: Live Top-Down Minimap ---
  const mapSize = 76;
  const mx = SCREEN_W - mapSize - 8;
  const my = SCREEN_H - mapSize - 8;
  const expanded = Boolean(state.raceInfoExpanded);
  if (!expanded) {
    drawPanel(ctx, mx - 3, my - 3, mapSize + 6, mapSize + 6);
    ctx.drawImage(assets.minimapCanvas, mx, my, mapSize, mapSize);
  }

  const mapName = state.track && state.track.mapDef ? state.track.mapDef.name : '';
  let badgeTop = expanded ? RACE_INFO_WIDE.map.y : my - 3;
  if (mapName) {
    ctx.font = 'bold 7px "Courier New", monospace';
    const labelW = Math.max(mapSize + 6, Math.ceil(ctx.measureText(mapName).width + 8));
    const labelH = 12;
    const labelX = (mx + mapSize + 3) - labelW;
    const labelY = badgeTop - labelH - 2;
    drawPanel(ctx, labelX, labelY, labelW, labelH);
    ctx.fillStyle = '#dce8ff';
    ctx.textAlign = 'center';
    ctx.fillText(mapName, labelX + labelW * 0.5, labelY + 3);
    ctx.textAlign = 'left';
    badgeTop = labelY;
  }

  const hudWeather = getHudWeatherDisplay(state);
  if (hudWeather) {
    const rainH = 13;
    const rainY = badgeTop - rainH - 2;
    drawPanel(ctx, mx - 3, rainY, mapSize + 6, rainH);
    ctx.font = 'bold 8px "Courier New", monospace';
    ctx.fillStyle = hudWeather.color;
    ctx.textAlign = 'center';
    ctx.fillText(hudWeather.badge, mx + mapSize * 0.5, rainY + 3);
    ctx.textAlign = 'left';
  }

  // Draw racer dots on minimap (open world: local humans only)
  const trackSize = state.track ? state.track.getSize() : 1024;
  const mini = state.track && state.track.chunked ? state.track.minimapView : null;
  for (const r of racers) {
    if (expanded || r.disconnected || r.dnfReason === 'quit') continue;
    if (sessionMode === 'WORLD' && !r.isHuman && !r.isPlayer) continue;
    const rx = mini
      ? mx + ((r.x - mini.originX) / mini.size) * mapSize
      : mx + (r.x / trackSize) * mapSize;
    const ry = mini
      ? my + ((r.y - mini.originY) / mini.size) * mapSize
      : my + (r.y / trackSize) * mapSize;
    if (r.isPlayer) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(rx - 2.5, ry - 2.5, 5, 5);
      ctx.fillStyle = '#35e8ff';
      ctx.fillRect(rx - 1.5, ry - 1.5, 3, 3);
    } else {
      if (isDarkPaint(r.color)) {
        ctx.fillStyle = DARK_PAINT_RIM;
        ctx.fillRect(rx - 2.5, ry - 2.5, 5, 5);
      }
      ctx.fillStyle = `rgb(${r.color[0]},${r.color[1]},${r.color[2]})`;
      ctx.fillRect(rx - 1.5, ry - 1.5, 3, 3);
    }
  }

  drawCenterAlerts(ctx, state, hudWeather);

  // --- Mobile touch / tilt chrome (single-player / online only) ---
  if (state.mobileControls) {
    renderMobileRaceControls(ctx, player, state.mobileControls);
  }
  drawJudgesReviewModal(ctx, state);

  ctx.restore();
}

export const JUDGES_REVIEW_MSG = 'Footage being reviewed by the judges...';

function reviewResultText(racer) {
  return racer.exploded ? getDnfBannerText(racer.dnfReason) : `FINISHED! ${ordinal(racer.rank)}`;
}

/** The modal out of the way of the held standings, which start at y 47 (4:3) or 51. */
function drawJudgesReviewStrip(ctx, racer) {
  const x = 6;
  const y = 4;
  const w = SCREEN_W - 12;
  const h = 41;
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  ctx.fillStyle = '#0a1224';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#ffe047';
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  ctx.font = 'bold 16px "Courier New", monospace';
  ctx.fillStyle = racer.exploded ? '#ff6b6b' : '#ffffff';
  ctx.fillText(reviewResultText(racer), SCREEN_W * 0.5, y + 6);
  ctx.font = 'bold 10px "Courier New", monospace';
  ctx.fillStyle = '#dce8ff';
  ctx.fillText(JUDGES_REVIEW_MSG, SCREEN_W * 0.5, y + 26);
  ctx.restore();
}

/**
 * Solid modal over the whole screen (one for both split views) while the server saves the result.
 * The AI drives the player's car behind it. Draw it last, above every other HUD element.
 * While Select / Tab is held it shrinks to a strip above the standings and map (RACE_INFO_WIDE).
 */
export function drawJudgesReviewModal(ctx, state) {
  if (state.mode !== 'RACING' || !state.raceJudgesReview || !state.player) return;
  const players = state.player2Active && state.player2 ? [state.player, state.player2] : [state.player];
  if (state.raceInfoExpanded) {
    drawJudgesReviewStrip(ctx, state.player);
    return;
  }
  const lineH = 24;
  const w = Math.min(340, SCREEN_W - 32);
  const h = 62 + players.length * lineH;
  const x = Math.round((SCREEN_W - w) * 0.5);
  const y = Math.round((SCREEN_H - h) * 0.5);
  const cx = SCREEN_W * 0.5;

  ctx.save();
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  ctx.fillStyle = '#0a1224';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#ffe047';
  ctx.fillRect(x, y, w, 20);
  ctx.strokeStyle = '#ffe047';
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);

  ctx.font = 'bold 10px "Courier New", monospace';
  ctx.fillStyle = '#0a1224';
  ctx.fillText('JUDGES REVIEW', cx, y + 6);
  players.forEach((racer, i) => {
    ctx.font = `bold ${players.length > 1 ? 16 : 22}px "Courier New", monospace`;
    ctx.fillStyle = racer.exploded ? '#ff6b6b' : '#ffffff';
    const tag = players.length > 1 ? `P${i + 1} ` : '';
    ctx.fillText(fitHudText(ctx, tag + reviewResultText(racer), w - 16), cx, y + 30 + i * lineH);
  });
  ctx.font = 'bold 10px "Courier New", monospace';
  ctx.fillStyle = '#dce8ff';
  ctx.fillText(JUDGES_REVIEW_MSG, cx, y + h - 22);
  ctx.restore();
}

/** Countdown, DNF, finished, wrong way and finish-countdown messages in the middle of the view. */
export function drawCenterAlerts(ctx, state, hudWeather) {
  if (state.raceJudgesReview && state.mode === 'RACING') return; // drawJudgesReviewModal covers it
  const { player, raceTime, mode, countdownTimer } = state;
  const sessionMode = state.sessionMode || 'TOURNAMENT';
  if (mode === 'COUNTDOWN') {
    const sec = Math.ceil(countdownTimer);
    // Blank during the pre-race banter hold, before the 3-2-1
    const label = sec > RACE_COUNTDOWN_SEC ? '' : (sec > 0 ? String(sec) : 'GO!');
    ctx.textAlign = 'center';
    ctx.font = 'bold 42px "Courier New", monospace';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.fillText(label, SCREEN_W * 0.5 + 2, 74);
    ctx.fillStyle = sec > 0 ? '#ffe047' : '#4dff91';
    ctx.fillText(label, SCREEN_W * 0.5, 72);
    if (hudWeather) {
      ctx.font = 'bold 10px "Courier New", monospace';
      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fillText(hudWeather.countdown, SCREEN_W * 0.5 + 1, 121);
      ctx.fillStyle = hudWeather.color;
      ctx.fillText(hudWeather.countdown, SCREEN_W * 0.5, 120);
    }
    ctx.textAlign = 'left';
  } else if (mode === 'RACING' && player.exploded) {
    ctx.textAlign = 'center';
    ctx.font = 'bold 22px "Courier New", monospace';
    const dnfBanner = fitHudText(ctx, getDnfBannerText(player.dnfReason), SCREEN_W - 16);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.fillText(dnfBanner, SCREEN_W * 0.5 + 1, 78);
    ctx.fillStyle = '#ff3b3b';
    ctx.fillText(dnfBanner, SCREEN_W * 0.5, 77);
    ctx.font = 'bold 12px "Courier New", monospace';
    ctx.fillStyle = '#ffd24d';
    ctx.fillText('DNF', SCREEN_W * 0.5, 102);
    if (sessionMode === 'ONLINE' && state.onlineFinishGraceTimer != null) {
      const graceSec = Math.max(0, Math.ceil(state.onlineFinishGraceTimer));
      ctx.font = 'bold 10px "Courier New", monospace';
      ctx.fillStyle = '#dce8ff';
      ctx.fillText(`RACE ENDING IN ${graceSec}S`, SCREEN_W * 0.5, 120);
    }
    ctx.textAlign = 'left';
  } else if (mode === 'RACING' && sessionMode === 'ONLINE' && state.onlineAuthFinished) {
    ctx.textAlign = 'center';
    ctx.font = 'bold 22px "Courier New", monospace';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.fillText(`FINISHED! ${ordinal(player.rank)}`, SCREEN_W * 0.5 + 1, 71);
    ctx.fillStyle = '#ffe047';
    ctx.fillText(`FINISHED! ${ordinal(player.rank)}`, SCREEN_W * 0.5, 70);
    ctx.font = 'bold 10px "Courier New", monospace';
    ctx.fillStyle = '#dce8ff';
    const subTxt = state.onlineFinishGraceTimer != null
      ? `RACE ENDING IN ${Math.max(0, Math.ceil(state.onlineFinishGraceTimer))}S`
      : 'WAITING FOR RACERS...';
    ctx.fillText(subTxt, SCREEN_W * 0.5, 96);
    ctx.textAlign = 'left';
  } else if (mode === 'RACING' && player.wrongWayAlert && sessionMode !== 'WORLD') {
    if (Math.floor(raceTime * 6) % 2 === 0) {
      ctx.textAlign = 'center';
      ctx.font = 'bold 18px "Courier New", monospace';
      ctx.fillStyle = '#ff3b3b';
      ctx.fillText('WRONG WAY!', SCREEN_W * 0.5, 68);
      ctx.textAlign = 'left';
    }
  }

  // Online finish grace countdown for still-racing players
  if (
    mode === 'RACING' &&
    sessionMode === 'ONLINE' &&
    !state.onlineAuthFinished &&
    !player.exploded &&
    state.onlineFinishGraceTimer != null
  ) {
    const graceSec = Math.max(0, Math.ceil(state.onlineFinishGraceTimer));
    const urgent = graceSec <= 5;
    const label = `FINISH IN ${graceSec}S`;
    ctx.font = 'bold 10px "Courier New", monospace';
    const boxW = Math.ceil(ctx.measureText(label).width) + 16;
    const bx = Math.round(SCREEN_W * 0.5 - boxW * 0.5);
    const by = player.wrongWayAlert ? 82 : 62;
    ctx.fillStyle = urgent ? 'rgba(80, 12, 16, 0.85)' : 'rgba(8, 14, 26, 0.82)';
    ctx.fillRect(bx, by, boxW, 15);
    ctx.strokeStyle = urgent ? '#ff4d4d' : '#ffe047';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, 14);
    ctx.textAlign = 'center';
    ctx.fillStyle = urgent ? '#ff6b6b' : '#ffe047';
    ctx.fillText(label, SCREEN_W * 0.5, by + 3);
    ctx.textAlign = 'left';
  }
}

export function drawPanel(ctx, x, y, w, h) {
  ctx.fillStyle = 'rgba(8, 14, 26, 0.72)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(72, 180, 255, 0.55)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

const REARVIEW_MIN_DIST = 12;
const REARVIEW_MAX_DIST = 260;
/** Extra sideways reach (about half a car) so a car slides out of the mirror's edge instead of popping. */
const REARVIEW_SIDE_MARGIN = 6;
/** Past this distance cars shrink below the readable minimum size and climb toward the horizon. */
const REARVIEW_NEAR_DIST = 110;
const REARVIEW_HALF_FOV = (40 * Math.PI) / 180;
const REARVIEW_CONE = Math.tan(REARVIEW_HALF_FOV);
const REARVIEW_TAU = Math.PI * 2;
/** Glass dims what it reflects a little. */
const REARVIEW_GLASS = 0.84;
/** Darkest the mirror gets, so unlit cars stay just readable on a moonless night. */
const REARVIEW_MIN_AMBIENT = 0.12;
/** @type {{ racer: object, rearDist: number, lat: number, frame: number }[]} */
const rearviewHits = [];
let rearviewGroundCanvas = null;
let rearviewGroundCtx = null;
let rearviewGroundImage = null;
let rearviewGroundW = 0;
let rearviewGroundH = 0;

let rearviewSpriteCanvas = null;
let rearviewSpriteCtx = null;

/** Weather, time of day and lightning as the main view draws them (set by main.js each frame). */
export function viewLighting(state) {
  return state.viewLighting || getWeatherMode(state.weather, Boolean(state.isRain));
}

function rearviewAmbient(wm) {
  return Math.max(REARVIEW_MIN_AMBIENT, wm.ambient);
}

function rearviewWaterRgb(wm) {
  if (wm.isSnow) return [222, 234, 240];
  if (wm.id === 'hell') return [160, 26, 21];
  if (wm.isRain) return [44, 76, 104];
  return [28, 92, 148];
}

/** One sprite frame darkened to the ambient light and hazed, on a reused scratch canvas. */
function shadeRearviewSprite(sheet, frame, ambient, fog, fogColor) {
  const fw = SPRITE_SHEET.frameW;
  const fh = SPRITE_SHEET.frameH;
  if (!rearviewSpriteCanvas) {
    rearviewSpriteCanvas = document.createElement('canvas');
    rearviewSpriteCanvas.width = fw;
    rearviewSpriteCanvas.height = fh;
    rearviewSpriteCtx = rearviewSpriteCanvas.getContext('2d');
  }
  const c = rearviewSpriteCtx;
  c.globalCompositeOperation = 'source-over';
  c.clearRect(0, 0, fw, fh);
  c.drawImage(sheet, frame * fw, 0, fw, fh, 0, 0, fw, fh);
  c.globalCompositeOperation = 'source-atop';
  if (ambient < 1) {
    c.fillStyle = `rgba(0, 0, 0, ${(1 - ambient).toFixed(3)})`;
    c.fillRect(0, 0, fw, fh);
  }
  if (fog > 0.01) {
    c.fillStyle = `rgba(${fogColor[0]}, ${fogColor[1]}, ${fogColor[2]}, ${fog.toFixed(3)})`;
    c.fillRect(0, 0, fw, fh);
  }
  return rearviewSpriteCanvas;
}

function ensureRearviewGroundBuf(w, h) {
  if (!rearviewGroundCanvas) {
    rearviewGroundCanvas = document.createElement('canvas');
    rearviewGroundCtx = rearviewGroundCanvas.getContext('2d');
  }
  if (rearviewGroundW !== w || rearviewGroundH !== h) {
    rearviewGroundCanvas.width = w;
    rearviewGroundCanvas.height = h;
    rearviewGroundImage = rearviewGroundCtx.createImageData(w, h);
    rearviewGroundW = w;
    rearviewGroundH = h;
  }
  return rearviewGroundImage;
}

function sampleRearviewGroundRgb(map, track, wx, wy, waterRgb, out) {
  const mapW = map.width;
  const mapH = map.height;
  let ix = wx | 0;
  let iy = wy | 0;
  if (ix < 0 || iy < 0 || ix >= mapW || iy >= mapH) {
    out[0] = 42;
    out[1] = 24;
    out[2] = 24;
    return;
  }
  const waterVals = track && track.waterLevelMap;
  if (waterVals && waterVals.length === mapW * mapH && waterVals[iy * mapW + ix] >= 0) {
    out[0] = waterRgb[0];
    out[1] = waterRgb[1];
    out[2] = waterRgb[2];
    return;
  }
  const src = (iy * mapW + ix) * 4;
  out[0] = map.data[src];
  out[1] = map.data[src + 1];
  out[2] = map.data[src + 2];
}

function drawRearviewGround(ctx, viewer, track, assets, innerX, horizonY, innerW, groundH, backX, backY, rightX, rightY, wm) {
  const map = assets && assets.trackMap;
  if (!map || !map.data || innerW < 1 || groundH < 1) return false;

  const img = ensureRearviewGroundBuf(innerW, groundH);
  const px = img.data;
  const rgb = [0, 0, 0];
  const zNear = REARVIEW_MIN_DIST;
  const zFar = REARVIEW_MAX_DIST;
  const zSpan = zFar - zNear;
  const ambient = rearviewAmbient(wm);
  const waterRgb = rearviewWaterRgb(wm);
  const fogColor = wm.fogColor;
  const viewFog = fogOf(wm);

  for (let py = 0; py < groundH; py++) {
    const t = (py + 0.5) / groundH;
    const z = (zFar * zNear) / (zNear + zSpan * t);
    const fog = fogAt(viewFog, z);
    const lit = ambient * (1 - fog) * REARVIEW_GLASS;
    const haze = fog * REARVIEW_GLASS;
    for (let pxCol = 0; pxCol < innerW; pxCol++) {
      const nx = ((pxCol + 0.5) / innerW) * 2 - 1;
      const lat = nx * z * REARVIEW_CONE;
      sampleRearviewGroundRgb(
        map,
        track,
        viewer.x + backX * z + rightX * lat,
        viewer.y + backY * z + rightY * lat,
        waterRgb,
        rgb
      );
      const di = (py * innerW + pxCol) * 4;
      px[di] = rgb[0] * lit + fogColor[0] * haze;
      px[di + 1] = rgb[1] * lit + fogColor[1] * haze;
      px[di + 2] = rgb[2] * lit + fogColor[2] * haze;
      px[di + 3] = 255;
    }
  }

  rearviewGroundCtx.putImageData(img, 0, 0);
  ctx.drawImage(rearviewGroundCanvas, innerX, horizonY);
  return true;
}

function normalizeAngle(a) {
  return ((a % REARVIEW_TAU) + REARVIEW_TAU) % REARVIEW_TAU;
}

/** Outline for map dots of near-black cars, which vanish on dark ground without one. */
export const DARK_PAINT_RIM = '#c8d2e0';

export function isDarkPaint(color) {
  return Array.isArray(color) && Math.max(color[0], color[1], color[2]) < 70;
}

function racerHudColor(racer) {
  const c = racer && racer.color;
  if (Array.isArray(c) && c.length >= 3) return `rgb(${c[0]},${c[1]},${c[2]})`;
  if (typeof c === 'string' && c) return c;
  return '#dce8ff';
}

/** Center the mirror in the gap between the left status card and the integrity bar. */
function rearviewMirrorRect(sessionMode) {
  const w = 140;
  const leftRight = sessionMode === 'WORLD' ? 176 : 142;
  const integrityLeft = SCREEN_W - 134;
  return { x: Math.round((leftRight + integrityLeft - w) * 0.5), y: 6, w, h: 36 };
}

/**
 * Cheap top-center rearview: coarse map-color ground plus sprite blits, no world pass.
 * Driver-left maps to screen-left so left/right stay readable while driving.
 */
export function drawRearviewMirror(ctx, viewer, racers, assets, rect, compact = false, track = null, wm = getWeatherMode('clear')) {
  if (!viewer || !rect) return;

  const x = rect.x;
  const y = rect.y;
  const w = rect.w;
  const h = rect.h;
  const inset = 1;
  const innerX = x + inset;
  const innerY = y + inset;
  const innerW = w - inset * 2;
  const innerH = h - inset * 2;
  const horizonY = innerY + Math.round(innerH * 0.38);

  ctx.fillStyle = 'rgba(6, 10, 18, 0.88)';
  ctx.fillRect(x, y, w, h);
  const skyH = Math.max(1, horizonY - innerY);
  ctx.fillStyle = wm.skyFill;
  ctx.fillRect(innerX, innerY, innerW, skyH);
  ctx.fillStyle = `rgba(0, 0, 0, ${1 - REARVIEW_GLASS})`;
  ctx.fillRect(innerX, innerY, innerW, skyH);
  if (wm.lightningFlash > 0.001) {
    ctx.fillStyle = `rgba(236, 244, 255, ${(wm.lightningFlash * 0.6).toFixed(3)})`;
    ctx.fillRect(innerX, innerY, innerW, skyH);
  }
  const heading = viewer.heading || 0;
  const fx = Math.cos(heading);
  const fy = Math.sin(heading);
  const backX = -fx;
  const backY = -fy;
  const rightX = -fy;
  const rightY = fx;
  const viewerZ = viewer.z || 0;
  const groundH = innerY + innerH - horizonY;

  ctx.save();
  ctx.beginPath();
  ctx.rect(innerX, innerY, innerW, innerH);
  ctx.clip();
  const paintedGround = drawRearviewGround(
    ctx,
    viewer,
    track,
    assets,
    innerX,
    horizonY,
    innerW,
    groundH,
    backX,
    backY,
    rightX,
    rightY,
    wm
  );
  if (!paintedGround) {
    ctx.fillStyle = 'rgba(10, 14, 22, 0.96)';
    ctx.fillRect(innerX, horizonY, innerW, groundH);
  }
  ctx.restore();

  ctx.fillStyle = `rgba(${wm.fogColor[0]}, ${wm.fogColor[1]}, ${wm.fogColor[2]}, 0.55)`;
  ctx.fillRect(innerX, horizonY, innerW, 1);

  rearviewHits.length = 0;
  if (Array.isArray(racers)) {
    for (let i = 0; i < racers.length; i++) {
      const other = racers[i];
      if (!other || other === viewer || other.exploded) continue;
      const dx = other.x - viewer.x;
      const dy = other.y - viewer.y;
      const behind = dx * backX + dy * backY;
      if (behind <= 0 || behind > REARVIEW_MAX_DIST) continue;
      // A car on the bumper stays in the mirror, drawn as if at the nearest distance.
      const rearDist = Math.max(REARVIEW_MIN_DIST, behind);
      const lat = dx * rightX + dy * rightY;
      if (Math.abs(lat) > rearDist * REARVIEW_CONE + REARVIEW_SIDE_MARGIN) continue;

      // Bearing to where the car is drawn (its distance may be clamped above).
      const camToRacer = Math.atan2(backY * rearDist + rightY * lat, backX * rearDist + rightX * lat);
      const displayHeading = (other.heading || 0) + (other.visualYaw || 0);
      // The mirror flips left and right, so the car's yaw is negated: the opposite frame is its mirror image.
      const rel = normalizeAngle(displayHeading - camToRacer);
      const frame = Math.round((rel / REARVIEW_TAU) * SPRITE_SHEET.frames) % SPRITE_SHEET.frames;
      rearviewHits.push({ racer: other, rearDist, lat, frame });
    }
  }

  rearviewHits.sort((a, b) => b.rearDist - a.rearDist);

  ctx.save();
  ctx.beginPath();
  ctx.rect(innerX, innerY, innerW, innerH);
  ctx.clip();
  ctx.imageSmoothingEnabled = false;

  const minSpriteH = compact ? 8 : 10;
  const farSpriteH = compact ? 5 : 6;
  const maxSpriteH = Math.max(minSpriteH, innerH - 2);
  const focal = innerH * (compact ? 17 : 19);
  const latScale = (innerW * 0.5) / REARVIEW_CONE;

  for (let i = 0; i < rearviewHits.length; i++) {
    const hit = rearviewHits[i];
    const near = Math.min(1, (hit.rearDist - REARVIEW_MIN_DIST) / (REARVIEW_NEAR_DIST - REARVIEW_MIN_DIST));
    const far = Math.max(0, (hit.rearDist - REARVIEW_NEAR_DIST) / (REARVIEW_MAX_DIST - REARVIEW_NEAR_DIST));
    const minH = minSpriteH + (farSpriteH - minSpriteH) * far;
    const spriteH = Math.max(minH, Math.min(maxSpriteH, focal / hit.rearDist));
    const spriteW = spriteH * (SPRITE_SHEET.frameW / SPRITE_SHEET.frameH);
    const sx = innerX + innerW * 0.5 + (hit.lat / hit.rearDist) * latScale;
    const zOff = ((hit.racer.z || 0) - viewerZ) * (10 / hit.rearDist);
    const feetY = innerY + innerH - 1 - (near * 0.42 + far * 0.16) * innerH - zOff;
    const drawX = sx - spriteW * 0.5;
    const drawY = feetY - spriteH;
    const sheet = getRacerSpriteSheet(assets, hit.racer);
    if (sheet && sheet.width) {
      const fw = SPRITE_SHEET.frameW;
      const fh = SPRITE_SHEET.frameH;
      const fog = fogAt(fogOf(wm), hit.rearDist);
      const shaded = shadeRearviewSprite(sheet, hit.frame, rearviewAmbient(wm), fog, wm.fogColor);
      ctx.drawImage(shaded, 0, 0, fw, fh, drawX, drawY, spriteW, spriteH);
      // Headlights follow the same on/off rule as tail lights; unshaded, so they glow in the dark
      const lamps = racerTailLightsOn(hit.racer, wm) ? getHeadLightSheet(sheet) : null;
      if (lamps) {
        ctx.globalAlpha = 1 - fog * 0.5;
        ctx.drawImage(lamps, hit.frame * fw, 0, fw, fh, drawX, drawY, spriteW, spriteH);
        ctx.globalAlpha = 1;
      }
    } else {
      const bw = Math.max(3, Math.round(spriteW * 0.55));
      const bh = Math.max(2, Math.round(spriteH * 0.45));
      ctx.fillStyle = racerHudColor(hit.racer);
      ctx.fillRect(Math.round(sx - bw * 0.5), Math.round(feetY - bh), bw, bh);
    }
  }

  ctx.restore();

  ctx.strokeStyle = 'rgba(72, 180, 255, 0.7)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  // Tiny mirror tick so the panel reads as a rearview, not a second map.
  ctx.fillStyle = 'rgba(180, 210, 240, 0.55)';
  ctx.fillRect(x + Math.round(w * 0.5) - 3, y + h - 2, 6, 1);
}

function fitHudText(ctx, text, maxWidth) {
  return fitText(ctx, text, maxWidth, '...');
}

export function renderDnfAnnouncements(ctx, announcements, opts) {
  if (!announcements || announcements.length === 0) return;
  const {
    startY,
    boxH,
    gap,
    minW,
    maxW,
    maxVisible,
    font,
    textOffsetY,
    x = null, // left edge; centered when not given
  } = opts;

  const visible = announcements.slice(0, maxVisible);
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  for (let i = 0; i < visible.length; i++) {
    const ann = visible[i];
    const fade = ann.timer < 0.6 ? Math.max(0, ann.timer / 0.6) : 1;
    const label = fitHudText(ctx, ann.text, maxW - 12);
    const textW = ctx.measureText(label).width;
    const boxW = Math.max(minW, Math.min(maxW, Math.ceil(textW) + 14));
    const bx = x != null ? x : Math.round(SCREEN_W * 0.5 - boxW * 0.5);
    const by = startY + i * (boxH + gap);

    ctx.globalAlpha = fade;
    ctx.fillStyle = 'rgba(38, 8, 14, 0.84)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = 'rgba(255, 77, 77, 0.85)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);

    ctx.fillStyle = '#ffd24d';
    ctx.fillText(label, bx + boxW * 0.5, by + textOffsetY);
  }

  ctx.restore();
}

export function renderPartBreakAlerts(ctx, alerts, opts) {
  if (!alerts || alerts.length === 0) return;
  // `x` (left edge) draws the boxes there, always `maxW` wide; centered when not given.
  const { startY, boxH, gap, maxW, maxVisible, compact, x = null } = opts;
  const visible = alerts.slice(0, maxVisible);

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  for (let i = 0; i < visible.length; i++) {
    const al = visible[i];
    const fade = al.timer < 0.7 ? Math.max(0, al.timer / 0.7) : 1;
    const flash = al.timer > (al.maxTimer - 0.55) && (Math.floor(al.timer * 14) & 1);
    const titleFont = compact ? 'bold 8px "Courier New", monospace' : 'bold 9px "Courier New", monospace';
    const subFont = compact ? 'bold 7px "Courier New", monospace' : 'bold 8px "Courier New", monospace';

    ctx.font = titleFont;
    const titleTxt = fitHudText(ctx, al.title, maxW - 14);
    const titleW = ctx.measureText(titleTxt).width;
    ctx.font = subFont;
    const subTxt = al.detail ? fitHudText(ctx, al.detail, maxW - 14) : '';
    const subW = subTxt ? ctx.measureText(subTxt).width : 0;

    const boxW = x != null ? maxW : Math.max(compact ? 136 : 164, Math.min(maxW, Math.ceil(Math.max(titleW, subW)) + 16));
    const bx = x != null ? x : Math.round(SCREEN_W * 0.5 - boxW * 0.5);
    const cx = bx + boxW * 0.5;
    const by = startY + i * (boxH + gap);

    ctx.globalAlpha = fade;
    ctx.fillStyle = al.good
      ? (flash ? 'rgba(14, 78, 36, 0.92)' : 'rgba(8, 32, 18, 0.88)')
      : (flash ? 'rgba(92, 18, 12, 0.92)' : 'rgba(34, 10, 14, 0.88)');
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = flash ? '#ffe047' : al.good ? '#38e878' : '#ff5544';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);

    ctx.font = titleFont;
    ctx.fillStyle = al.good ? '#38e878' : '#ff6b57';
    ctx.fillText(titleTxt, cx, by + (compact ? 2 : 3));

    if (subTxt) {
      ctx.font = subFont;
      ctx.fillStyle = '#ffe047';
      ctx.fillText(subTxt, cx, by + (compact ? 11 : 13));
    }
  }

  ctx.restore();
}

export function renderBrokenPartsList(ctx, racer, opts) {
  if (!racer) return;
  const labels = Array.isArray(racer.brokenPartLabels) ? sortSlotLabels(racer.brokenPartLabels) : [];
  if (labels.length === 0) return;

  const { x, y, w, maxRows = 8, compact = false } = opts;
  const cardH = compact ? 11 : 12;
  const gap = 2;
  const padX = 5;
  const textOffsetY = compact ? 2 : 2;
  const overflow = labels.length > maxRows;
  const shown = overflow ? labels.slice(0, maxRows - 1) : labels;
  const items = overflow ? [...shown, `+${labels.length - shown.length} MORE`] : shown;
  const rightEdge = x + w;

  ctx.save();
  ctx.textBaseline = 'top';
  ctx.textAlign = 'right';
  ctx.font = compact ? 'bold 7px "Courier New", monospace' : 'bold 8px "Courier New", monospace';

  const maxTextW = w - padX * 2;
  let ry = y;

  for (let i = 0; i < items.length; i++) {
    const isExtra = overflow && i === items.length - 1;
    const txt = fitHudText(ctx, items[i], maxTextW);
    const textW = Math.ceil(ctx.measureText(txt).width);
    const cardW = Math.min(w, textW + padX * 2);
    const cx = rightEdge - cardW;

    ctx.fillStyle = 'rgba(42, 10, 14, 0.84)';
    ctx.fillRect(cx, ry, cardW, cardH);
    ctx.strokeStyle = 'rgba(255, 85, 68, 0.82)';
    ctx.lineWidth = 1;
    ctx.strokeRect(cx + 0.5, ry + 0.5, cardW - 1, cardH - 1);

    ctx.fillStyle = isExtra ? '#ff9a8b' : '#ffe047';
    ctx.fillText(txt, rightEdge - padX, ry + textOffsetY);

    ry += cardH + gap;
  }

  ctx.restore();
}

/** Live scoreboard once this player is done while the other still races, or the wrong-way warning. */
export function drawSplitViewAlerts(ctx, racer, playerNum, state, vpH) {
  const { racers, raceTime, mode } = state;
  const sessionMode = state.sessionMode || 'TOURNAMENT';
  if (sessionMode === 'WORLD') {
    if (mode !== 'RACING' || !racer.exploded) return;
    const other = playerNum === 1 ? 'P2' : 'P1';
    const lines = [getDnfBannerText(racer.dnfReason), `${other} CAN DRIVE HOME TO THE GARAGE`, 'OR PAUSE TO TOW HOME'];
    const w = 210;
    const x = Math.round((SCREEN_W - w) * 0.5);
    const y = Math.round(vpH * 0.5) - 21;
    drawPanel(ctx, x, y, w, 42);
    ctx.textAlign = 'center';
    ctx.font = 'bold 8px "Courier New", monospace';
    lines.forEach((line, i) => {
      ctx.fillStyle = i === 0 ? '#ff6b6b' : '#dce8ff';
      ctx.fillText(line, x + w * 0.5, y + 6 + i * 12);
    });
    ctx.textAlign = 'left';
    return;
  }
  if (mode === 'RACING' && state.raceJudgesReview) return; // drawJudgesReviewModal covers both views
  if (mode === 'RACING' && (racer.exploded || racer.finished)) {
    const otherTag = playerNum === 1 ? 'P2' : 'P1';
    const isDnf = Boolean(racer.exploded);
    const panelW = 304;
    const panelX = Math.round((SCREEN_W - panelW) * 0.5) - 24;
    const panelY = 6;
    const panelH = vpH - 12;

    ctx.fillStyle = 'rgba(6, 12, 28, 0.92)';
    ctx.fillRect(panelX, panelY, panelW, panelH);
    ctx.strokeStyle = isDnf ? '#ff4d4d' : '#35d0ff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(panelX + 0.5, panelY + 0.5, panelW - 1, panelH - 1);

    const bannerTxt = isDnf
      ? `${getDnfBannerText(racer.dnfReason)} (DNF) • WAITING FOR ${otherTag}`
      : `FINISHED ${ordinal(racer.rank)} (${formatTime(racer.finishTime)}) • WAITING FOR ${otherTag}`;
    ctx.textAlign = 'center';
    ctx.font = 'bold 9px "Courier New", monospace';
    ctx.fillStyle = isDnf ? '#ff6b6b' : '#ffe047';
    ctx.fillText(fitHudText(ctx, bannerTxt, panelW - 12), panelX + panelW * 0.5, panelY + 5);

    const sortedLive = [...racers].sort((a, b) => {
      if (a.exploded && !b.exploded) return 1;
      if (!a.exploded && b.exploded) return -1;
      const ra = a.rank || 99;
      const rb = b.rank || 99;
      if (ra !== rb) return ra - rb;
      return (b.totalProgress || 0) - (a.totalProgress || 0);
    });

    const headerH = 18;
    const listY = panelY + headerH;
    const rowH = Math.min(16, Math.floor((panelH - headerH - 4) / Math.max(1, Math.min(RACE_GRID_SIZE, sortedLive.length))));
    const totalLaps = state.totalLaps || TOTAL_LAPS;
    sortedLive.slice(0, RACE_GRID_SIZE).forEach((rc, idx) => {
      const ry = listY + idx * rowH;
      const isP1Row = rc.playerNum === 1;
      const isP2Row = rc.playerNum === 2;
      if (isP1Row) {
        ctx.fillStyle = 'rgba(53, 208, 255, 0.20)';
        ctx.fillRect(panelX + 3, ry, panelW - 6, rowH - 1);
      } else if (isP2Row) {
        ctx.fillStyle = 'rgba(255, 136, 48, 0.22)';
        ctx.fillRect(panelX + 3, ry, panelW - 6, rowH - 1);
      }
      ctx.font = 'bold 8px "Courier New", monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = rc.exploded ? '#ff6b6b' : (rc.rank === 1 ? '#ffe047' : '#dce8ff');
      const placeStr = rc.exploded ? 'DNF' : ordinal(rc.rank || (idx + 1));
      ctx.fillText(placeStr, panelX + 7, ry + 3);

      const label = String(rc.name || 'RACER').slice(0, 18);
      ctx.fillStyle = isP1Row ? '#7de3ff' : (isP2Row ? '#ffb866' : (rc.exploded ? '#7a8ba3' : '#ffffff'));
      ctx.fillText(label, panelX + 36, ry + 3);
      const statusMaxW = panelW - 7 - 36 - ctx.measureText(label).width - 8;

      ctx.textAlign = 'right';
      if (rc.exploded) {
        ctx.fillStyle = '#ff6b6b';
        ctx.fillText(fitHudText(ctx, getDnfShortLabel(rc.dnfReason), statusMaxW), panelX + panelW - 7, ry + 3);
      } else if (rc.finished) {
        ctx.fillStyle = '#52ff9b';
        ctx.fillText(`FIN ${formatTime(rc.finishTime || 0)}`, panelX + panelW - 7, ry + 3);
      } else {
        const lapStr = Number.isFinite(totalLaps) ? `L${Math.min(rc.lap || 1, totalLaps)}/${totalLaps}` : `L${rc.lap || 1}`;
        const hpPct = Math.max(0, Math.min(100, Math.round(rc.integrity || 0)));
        ctx.fillStyle = '#dce8ff';
        ctx.fillText(`${lapStr} ${hpPct}%`, panelX + panelW - 7, ry + 3);
      }
    });
    ctx.textAlign = 'left';
  } else if (mode === 'RACING' && racer.wrongWayAlert) {
    if (Math.floor(raceTime * 6) % 2 === 0) {
      ctx.textAlign = 'center';
      ctx.font = 'bold 14px "Courier New", monospace';
      ctx.fillStyle = '#ff3b3b';
      ctx.fillText('WRONG WAY!', SCREEN_W * 0.5, 48);
      ctx.textAlign = 'left';
    }
  }
}

/**
 * The one-line card of a split view: place and lap (Practice: best lap). The race clock is the
 * same for both players, so it is drawn once, under the shared minimap (splitClockLines).
 */
export function splitCardParts(racer, state) {
  const totalLaps = state.totalLaps ?? TOTAL_LAPS;
  if (state.sessionMode === 'PRACTICE') {
    return racer.exploded
      ? { text: 'WRECKED', color: '#ff4d4d', lap: '' }
      : { text: `BEST ${formatTime(racer.bestLapTime)}`, color: '#52ffff', lap: '' };
  }
  const lap = `L${Math.min(racer.lap, totalLaps)}/${totalLaps}`;
  if (racer.exploded) return { text: 'DNF', color: '#ff4d4d', lap };
  const left = state.racers.reduce((n, r) => n + (r.exploded ? 0 : 1), 0);
  const rank = left > 0 ? Math.min(racer.rank, left) : racer.rank;
  return { text: `${ordinal(rank)}/${left}`, color: rank === 1 ? '#ffe047' : '#ffffff', lap };
}

/** Shared split-screen clock: the race time and round, or how long the player still racing has left. */
export function splitClockLines(state) {
  const sessionMode = state.sessionMode || 'TOURNAMENT';
  if (sessionMode === 'WORLD') return state.worldTime ? [{ text: state.worldTime, color: '#ffe047' }] : [];
  if (sessionMode === 'PRACTICE') return [];
  const lines = [{ text: formatTime(state.raceTime), color: '#ffffff' }];
  const grace = state.onlineFinishGraceTimer;
  if (state.mode === 'RACING' && Number.isFinite(grace)) lines.push({ text: `${Math.ceil(grace)}s LEFT`, color: '#ff6b6b' });
  else if (state.tournament) lines.push({ text: `RD ${state.tournament.round + 1}/${state.tournament.totalRounds}`, color: '#a9c1e2' });
  return lines;
}

function renderSplitViewportHUD(ctx, racer, playerNum, state, vpY, vpH, assets) {
  if (!racer) return;
  const { racers, raceTime, mode } = state;
  const sessionMode = state.sessionMode || 'TOURNAMENT';
  const totalLaps = state.totalLaps ?? TOTAL_LAPS;
  const accent = playerNum === 1 ? '#52e5ff' : '#ff9838';

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, vpY, SCREEN_W, vpH);
  ctx.clip();
  ctx.translate(0, vpY);
  ctx.textBaseline = 'top';

  // --- Radio Character Portrait (slides in from bottom-left behind HUD elements) ---
  const splitPortrait = state.radioPortrait
    ? (playerNum === 2 ? state.radioPortrait.p2 : state.radioPortrait.p1)
    : 0;
  if (assets && splitPortrait > 0.001) {
    const splitPortraitChar = state.radioPortraitChar
      ? (playerNum === 2 ? state.radioPortraitChar.p2 : state.radioPortraitChar.p1)
      : 'pit_girl';
    const portraitImg = getRadioPortraitImage(assets, splitPortraitChar);
    if (portraitImg) {
      drawRadioPortrait(ctx, portraitImg, splitPortrait, vpH, 95);
    }
  }

  // The middle of the view stays clear for driving: status on the left, damage on the right.
  // --- Top-left: one line with P1/P2 tag, place and lap (open world: none) ---
  const smallFont = 'bold 8px "Courier New", monospace';
  let leftY = 4;
  if (sessionMode !== 'WORLD') {
    const card = splitCardParts(racer, state);
    drawPanel(ctx, 6, leftY, 100, 13);
    ctx.fillStyle = accent;
    ctx.fillRect(7, leftY + 1, 16, 11);
    ctx.font = 'bold 9px "Courier New", monospace';
    ctx.fillStyle = '#08101c';
    ctx.fillText(`P${playerNum}`, 10, leftY + 2);
    ctx.fillStyle = card.color;
    ctx.fillText(card.text, 27, leftY + 2);
    ctx.fillStyle = '#5ce6ff';
    ctx.textAlign = 'right';
    ctx.fillText(card.lap, 103, leftY + 2);
    ctx.textAlign = 'left';
    // --- Laps left, as a tag on the end of the card ---
    drawLapBanner(ctx, racer, totalLaps, raceTime, mode, leftY, true, { x: 108, h: 13, font: smallFont, textY: 3 });
    leftY += 15;
  }

  // --- Rearview mirror under the card ---
  drawRearviewMirror(ctx, racer, racers, assets, { x: 6, y: leftY, w: 100, h: 28 }, true, state.track, viewLighting(state));
  leftY += 30;

  // --- DNF announcement under the mirror ---
  renderDnfAnnouncements(ctx, state.dnfAnnouncements, {
    x: 6,
    startY: leftY,
    boxH: 13,
    gap: 2,
    minW: 100,
    maxW: 160,
    maxVisible: 1,
    font: smallFont,
    textOffsetY: 3,
  });

  // --- Top-right: Compact Integrity Bar (clear of the right-edge shared minimap) ---
  const intPanelX = SCREEN_W - 176;
  drawPanel(ctx, intPanelX, 4, 108, 25);
  ctx.font = 'bold 8px "Courier New", monospace';
  ctx.fillStyle = racer.recharging ? '#ff77f5' : '#8fa9cc';
  ctx.fillText(racer.recharging ? 'INTEGRITY +PIT+' : 'INTEGRITY', intPanelX + 5, 7);

  const barX = intPanelX + 5;
  const barY = 17;
  const barW = 98;
  const barH = 8;
  ctx.fillStyle = '#121a2b';
  ctx.fillRect(barX, barY, barW, barH);
  const fillW = Math.round((Math.max(0, racer.integrity) / 100) * barW);
  const barColor = racer.recharging
    ? '#ff66f0'
    : (racer.manualBoosting || racer.boostTimer > 0)
      ? '#52ffff'
      : racer.integrity < 25
        ? '#ff4d4d'
        : '#38d86b';
  ctx.fillStyle = barColor;
  ctx.fillRect(barX, barY, fillW, barH);
  ctx.strokeStyle = racer.recharging ? '#ff99f8' : '#6e8bb5';
  ctx.lineWidth = 1;
  ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

  // --- Under Integrity (right-aligned): Persistent vertical list of broken parts ---
  // A part that just broke is announced on top of that list.
  const splitBreakAlerts = playerNum === 1 ? state.partBreakAlerts : state.p2PartBreakAlerts;
  const breakAlertH = Array.isArray(splitBreakAlerts) && splitBreakAlerts.length > 0 ? 22 : 0;
  renderPartBreakAlerts(ctx, splitBreakAlerts, {
    x: intPanelX, startY: 32, boxH: 20, gap: 2, maxW: 108, maxVisible: 1, compact: true,
  });
  renderBrokenPartsList(ctx, racer, {
    x: intPanelX,
    y: 32 + breakAlertH,
    w: 108,
    maxRows: breakAlertH ? 5 : 6,
    compact: true,
  });

  // --- Bottom-left: Compact Speedometer + Gear + Drivetrain + Tachometer ---
  drawPanel(ctx, 6, vpH - 46, 138, 42);
  const mph = Math.round(racer.speed * SPEED_TO_MPH);
  const rpm = Math.max(0, Math.min(1, racer.rpm ?? 0.14));
  const isManual = racer.transmission === 'MANUAL';
  const maxGears = racer.maxGears || (isManual ? 5 : 4);
  const shiftAlert = isManual && !racer.inReverse && rpm > (racer.gear === 4 ? 0.95 : 0.90) && racer.gear < maxGears;

  ctx.fillStyle = shiftAlert && (Math.floor(raceTime * 10) & 1) ? '#ff3b3b' : '#101b30';
  ctx.fillRect(10, vpH - 42, 32, 19);
  ctx.strokeStyle = shiftAlert ? '#ffe047' : '#4a85c2';
  ctx.lineWidth = 1;
  ctx.strokeRect(10.5, vpH - 41.5, 31, 18);

  const gearChar = racer.inReverse
    ? 'R'
    : String(racer.gear || 1);
  ctx.font = 'bold 12px "Courier New", monospace';
  ctx.fillStyle = shiftAlert ? '#ffe047' : '#52ffff';
  ctx.textAlign = 'center';
  ctx.fillText(gearChar, 26, vpH - 41);
  ctx.font = 'bold 7px "Courier New", monospace';
  ctx.fillStyle = isManual ? '#ffbe55' : '#7fa3cc';
  ctx.fillText(isManual ? 'MAN' : 'AUT', 26, vpH - 30);

  // Combined Drive Type / Selectable 4WD box directly below transmission gear
  const splitDriveMode = racer.drivetrainMode || (racer.spec && racer.spec.drivetrainMode) || 'AWD';
  const splitSelect = splitDriveMode === 'SELECT_4WD';
  const splitEngaged = Boolean(racer.fourWdEngaged);
  const splitDriveLabel = splitSelect ? (splitEngaged ? '4WD' : '2WD') : splitDriveMode;
  const sDriveX = 10;
  const sDriveY = vpH - 22;
  const sDriveW = 32;
  const sDriveH = 16;

  if (splitSelect) {
    ctx.fillStyle = splitEngaged ? 'rgba(12, 52, 78, 0.92)' : 'rgba(12, 20, 36, 0.85)';
    ctx.fillRect(sDriveX, sDriveY, sDriveW, sDriveH);
    ctx.strokeStyle = splitEngaged ? '#52ffff' : 'rgba(92, 165, 224, 0.72)';
    ctx.lineWidth = 1;
    ctx.strokeRect(sDriveX + 0.5, sDriveY + 0.5, sDriveW - 1, sDriveH - 1);

    ctx.font = 'bold 9px "Courier New", monospace';
    ctx.fillStyle = splitEngaged ? '#52ffff' : '#a8c2e0';
    ctx.fillText(splitDriveLabel, sDriveX + sDriveW * 0.5, sDriveY + 1);
    ctx.font = 'bold 7px "Courier New", monospace';
    ctx.fillStyle = '#ffe047';
    ctx.fillText(playerNum === 1 ? '[F/Y]' : '[Y]', sDriveX + sDriveW * 0.5, sDriveY + 9);
  } else {
    ctx.fillStyle = 'rgba(12, 20, 36, 0.78)';
    ctx.fillRect(sDriveX, sDriveY, sDriveW, sDriveH);
    ctx.strokeStyle = splitDriveLabel === '4WD'
      ? 'rgba(82, 255, 255, 0.65)'
      : (splitDriveLabel === 'AWD' ? 'rgba(56, 232, 120, 0.55)' : 'rgba(110, 145, 190, 0.50)');
    ctx.lineWidth = 1;
    ctx.strokeRect(sDriveX + 0.5, sDriveY + 0.5, sDriveW - 1, sDriveH - 1);

    ctx.font = 'bold 10px "Courier New", monospace';
    ctx.fillStyle = splitDriveLabel === '4WD' ? '#52ffff' : (splitDriveLabel === 'AWD' ? '#38e878' : '#b7d4ff');
    ctx.fillText(splitDriveLabel, sDriveX + sDriveW * 0.5, sDriveY + 3);
  }
  ctx.textAlign = 'left';

  ctx.font = 'bold 16px "Courier New", monospace';
  ctx.fillStyle = (racer.boostTimer > 0 || racer.manualBoosting) ? '#52ffff' : '#ffffff';
  ctx.fillText(String(mph).padStart(3, '0'), 47, vpH - 40);
  ctx.font = 'bold 8px "Courier New", monospace';
  ctx.fillStyle = '#8fa9cc';
  ctx.fillText('MPH', 82, vpH - 34);

  // Compact 16-LED Tachometer Bar
  const splitEngineDead = Boolean(racer.spec && racer.spec.engineBroken);
  const segCount = 16;
  const litSegs = splitEngineDead ? 0 : Math.round(rpm * segCount);
  const barX0 = 47;
  const barY0 = vpH - 20;
  const segW = 4;
  const segGap = 1.5;
  for (let s = 0; s < segCount; s++) {
    const frac = (s + 1) / segCount;
    let col = '#1a2742';
    if (s < litSegs) {
      if (frac > 0.85) col = '#ff3b3b';
      else if (frac > 0.65) col = '#ffe047';
      else col = '#38e878';
    }
    ctx.fillStyle = col;
    ctx.fillRect(Math.round(barX0 + s * (segW + segGap)), barY0, segW, 8);
  }

  // --- Radio Voiceline Subtitle (above compact speed/transmission dash) ---
  const splitSub = state.radioSubtitles
    ? (playerNum === 2 ? state.radioSubtitles.p2 : state.radioSubtitles.p1)
    : null;
  if (splitSub) {
    drawRadioSubtitle(ctx, splitSub, 6, vpH - 50, 138, 210, true);
  }

  drawSplitViewAlerts(ctx, racer, playerNum, state, vpH);

  ctx.restore();
}

/**
 * Proving Ground physics readout (teacher dev console PGOVERLAY; off by default). `pg` keeps
 * the previous integrity so the last damage event and where it happened can be shown.
 * Grade and cross slope are measured over +-5 wu along and across the heading.
 */
export function renderProvingOverlay(ctx, r, track, pg) {
  if (!r || !track) return;
  const c = Math.cos(r.heading);
  const s = Math.sin(r.heading);
  const fwd = r.vx * c + r.vy * s;
  const lat = -r.vx * s + r.vy * c;
  const slip = Math.atan2(lat, Math.max(1, Math.abs(fwd)));
  const grade = track.getSlopeAlong(r.x, r.y, c, s, 5);
  const cross = track.getSlopeAlong(r.x, r.y, -s, c, 5);
  if (pg.prevIntegrity != null && r.integrity < pg.prevIntegrity - 1e-6) {
    pg.lastDamage = {
      amount: pg.prevIntegrity - r.integrity,
      surface: r.surface,
      airborne: Boolean(r.airborne),
      speed: Math.abs(r.speed) * SPEED_TO_MPH,
    };
  }
  pg.prevIntegrity = r.integrity;
  const d = pg.lastDamage;
  const lines = [
    `PG ${pg.sectorId || 'free'}`,
    `${(Math.abs(r.speed) * SPEED_TO_MPH).toFixed(1)} mph  ${r.inReverse ? 'R' : `G${r.gear}`}  rpm ${(r.rpm ?? 0).toFixed(2)}`,
    `${r.airborne ? `AIR ${(r.airTime || 0).toFixed(2)}s vz ${(r.vz || 0).toFixed(0)}` : 'GROUND'}  ${r.surface}`,
    `grade ${(grade * 100).toFixed(1)}%  cross ${(cross * 100).toFixed(1)}%`,
    `slip ${((slip * 180) / Math.PI).toFixed(1)} deg  lat ${lat.toFixed(1)}`,
    `z ${(r.z || 0).toFixed(2)}  ground ${(r.groundZ || 0).toFixed(2)}`,
    `int ${r.integrity.toFixed(1)}  broken ${(r.brokenPartUids || []).length}`,
    d ? `last -${d.amount.toFixed(1)} ${d.airborne ? 'AIR ' : ''}${d.surface} @${d.speed.toFixed(0)}mph` : 'last damage: none',
    `x ${r.x.toFixed(0)} y ${r.y.toFixed(0)} hd ${((r.heading * 180) / Math.PI).toFixed(0)}`,
  ];
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.font = '8px "Courier New", monospace';
  const w = 168;
  const h = lines.length * 9 + 6;
  const x = 8;
  const y = Math.max(54, SCREEN_H - h - 70);
  drawPanel(ctx, x, y, w, h);
  ctx.fillStyle = '#d8f3ff';
  lines.forEach((line, i) => ctx.fillText(fitHudText(ctx, line, w - 8), x + 4, y + 4 + i * 9));
  ctx.restore();
}

/** Endless chunk debug overlay (teacher ENDLESS). */
export function renderEndlessOverlay(ctx, info) {
  if (!info) return;
  const s = info.stats || {};
  const lines = [
    `ENDLESS ${info.here ? `${info.here.cx},${info.here.cy}` : '?'}  res ${info.residentCount || 0}  path ${info.pathLength || 0}`,
    `seed ${info.seed || '?'}`,
    `load ${Number(s.lastLoadMs || 0).toFixed(1)}ms  gen ${Number(s.lastGenMs || 0).toFixed(1)}ms  atlas ${s.atlasUploads || 0}`,
    `new ${s.placed || 0}  out ${s.unloads || 0}  load ${s.loads || 0}  gen ${s.generates || 0}  wait ${info.pending || 0}`,
  ];
  const cells = (info.resident || []).slice(0, 8);
  for (const c of cells) {
    lines.push(`${c.cx},${c.cy} ${c.id} r${c.turns * 90} ${c.sockets || '-'} #${c.slot}`);
  }
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.font = '8px "Courier New", monospace';
  const w = 220;
  const h = lines.length * 9 + 6;
  const x = 8;
  const y = 54;
  ctx.fillStyle = 'rgba(6, 12, 22, 0.78)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(82, 180, 255, 0.55)';
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.fillStyle = '#d8f3ff';
  lines.forEach((line, i) => ctx.fillText(String(line).slice(0, 42), x + 4, y + 4 + i * 9));
  ctx.restore();
}

/** Countdown across the split line. */
export function drawSplitCountdown(ctx, state, splitWeather, halfH) {
  if (state.mode === 'COUNTDOWN') {
    const sec = Math.ceil(state.countdownTimer);
    // Blank during the pre-race banter hold, before the 3-2-1
    const label = sec > RACE_COUNTDOWN_SEC ? '' : (sec > 0 ? String(sec) : 'GO!');
    ctx.textAlign = 'center';
    ctx.font = 'bold 42px "Courier New", monospace';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillText(label, SCREEN_W * 0.5 + 2, halfH - 20);
    ctx.fillStyle = sec > 0 ? '#ffe047' : '#4dff91';
    ctx.fillText(label, SCREEN_W * 0.5, halfH - 22);
    if (splitWeather) {
      ctx.font = 'bold 9px "Courier New", monospace';
      ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
      ctx.fillText(splitWeather.countdown, SCREEN_W * 0.5 + 1, halfH + 25);
      ctx.fillStyle = splitWeather.color;
      ctx.fillText(splitWeather.countdown, SCREEN_W * 0.5, halfH + 24);
    }
    ctx.textAlign = 'left';
  }
}

export function renderSplitScreenHUD(ctx, state, assets) {
  const halfH = Math.floor(SCREEN_H / 2);
  const sessionMode = state.sessionMode || 'TOURNAMENT';

  // Per-player HUDs
  renderSplitViewportHUD(ctx, state.player, 1, state, 0, halfH, assets);
  renderSplitViewportHUD(ctx, state.player2, 2, state, halfH, SCREEN_H - halfH, assets);

  ctx.save();
  ctx.textBaseline = 'top';

  // Crisp horizontal SNES split divider line
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, halfH - 2, SCREEN_W, 4);
  ctx.fillStyle = '#dce8ff';
  ctx.fillRect(0, halfH - 1, SCREEN_W, 2);

  // Shared compact minimap centered vertically on the right edge
  const mapSize = 56;
  const mx = SCREEN_W - mapSize - 6;
  const my = Math.round(halfH - mapSize * 0.5);
  drawPanel(ctx, mx - 3, my - 3, mapSize + 6, mapSize + 6);
  ctx.drawImage(assets.minimapCanvas, mx, my, mapSize, mapSize);

  // One clock for both players directly below the shared minimap (open world: time of day)
  const clockLines = splitClockLines(state);
  if (clockLines.length > 0) {
    const timeY = my + mapSize + 5;
    drawPanel(ctx, mx - 3, timeY, mapSize + 6, 2 + clockLines.length * 10);
    ctx.font = 'bold 8px "Courier New", monospace';
    ctx.textAlign = 'center';
    clockLines.forEach((line, i) => {
      ctx.fillStyle = line.color;
      ctx.fillText(line.text, mx + mapSize * 0.5, timeY + 2 + i * 10);
    });
    ctx.textAlign = 'left';
  }

  const mapName = state.track && state.track.mapDef ? state.track.mapDef.name : '';
  let badgeTop = my - 3;
  if (mapName) {
    ctx.font = 'bold 6px "Courier New", monospace';
    const labelW = Math.max(mapSize + 6, Math.ceil(ctx.measureText(mapName).width + 6));
    const labelH = 11;
    const labelX = (mx + mapSize + 3) - labelW;
    const labelY = badgeTop - labelH - 2;
    drawPanel(ctx, labelX, labelY, labelW, labelH);
    ctx.fillStyle = '#dce8ff';
    ctx.textAlign = 'center';
    ctx.fillText(mapName, labelX + labelW * 0.5, labelY + 3);
    ctx.textAlign = 'left';
    badgeTop = labelY;
  }

  const splitWeather = getHudWeatherDisplay(state);
  if (splitWeather) {
    const rainH = 11;
    const rainY = badgeTop - rainH - 2;
    drawPanel(ctx, mx - 3, rainY, mapSize + 6, rainH);
    ctx.font = 'bold 7px "Courier New", monospace';
    ctx.fillStyle = splitWeather.color;
    ctx.textAlign = 'center';
    ctx.fillText(splitWeather.compactBadge, mx + mapSize * 0.5, rainY + 2);
    ctx.textAlign = 'left';
  }

  const trackSize = state.track ? state.track.getSize() : 1024;
  for (const r of state.racers) {
    if (sessionMode === 'WORLD' && r.playerNum !== 1 && r.playerNum !== 2) continue;
    const rx = mx + (r.x / trackSize) * mapSize;
    const ry = my + (r.y / trackSize) * mapSize;
    if (r.playerNum === 1) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(rx - 2.5, ry - 2.5, 5, 5);
      ctx.fillStyle = '#35e8ff';
      ctx.fillRect(rx - 1.5, ry - 1.5, 3, 3);
    } else if (r.playerNum === 2) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(rx - 2.5, ry - 2.5, 5, 5);
      ctx.fillStyle = '#ff7b24';
      ctx.fillRect(rx - 1.5, ry - 1.5, 3, 3);
    } else {
      if (isDarkPaint(r.color)) {
        ctx.fillStyle = DARK_PAINT_RIM;
        ctx.fillRect(rx - 2.5, ry - 2.5, 5, 5);
      }
      ctx.fillStyle = `rgb(${r.color[0]},${r.color[1]},${r.color[2]})`;
      ctx.fillRect(rx - 1.5, ry - 1.5, 3, 3);
    }
  }

  drawSplitCountdown(ctx, state, splitWeather, halfH);

  ctx.restore();
  drawJudgesReviewModal(ctx, state);
}
