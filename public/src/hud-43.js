// Race HUD for 4:3 mode (400x300, one view or two 400x150 split views). Same information as
// hud.js, laid out for the narrower picture and the pixel font (pixel-text.js): 8 px fonts draw at
// 1x (7 px caps), 16 px at 2x, 24 px at 3x.

import { SCREEN_W, SCREEN_H } from './screen-mode.js';
import { TOTAL_LAPS, SPEED_TO_MPH, isVehicleDead } from './config.js';
import {
  drawCenterAlerts,
  drawCompactRankings,
  drawJudgesReviewModal,
  drawLapBanner,
  drawPanel,
  DARK_PAINT_RIM,
  isDarkPaint,
  drawRadioPortrait,
  drawRadioSubtitle,
  drawRearviewMirror,
  drawSplitCountdown,
  drawSplitViewAlerts,
  formatTime,
  getHudWeatherDisplay,
  getRadioPortraitImage,
  ordinal,
  renderBrokenPartsList,
  renderDnfAnnouncements,
  renderMobileRaceControls,
  renderPartBreakAlerts,
  splitCardParts,
  splitClockLines,
  viewLighting,
} from './hud.js';

const F1 = '700 8px "Courier New", monospace';
const F2 = '700 16px "Courier New", monospace';
const F3 = '700 24px "Courier New", monospace';

/** The held Select / Tab race info in 400x300 (RACE_INFO_WIDE in hud.js explains it). */
export const RACE_INFO_43 = Object.freeze({
  list: Object.freeze({ x: 6, y: 47, w: 140 }),
  map: Object.freeze({ x: 266, y: 166, size: 128 }),
});

function text(ctx, str, x, y, color, font = F1, align = 'left') {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(str, x, y);
  ctx.textAlign = 'left';
}

function boxed(ctx, x, y, w, h, fill, border) {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

/** Integrity bar with its label. */
function drawIntegrity(ctx, r, x, y, w, h) {
  drawPanel(ctx, x, y, w, h);
  text(ctx, r.recharging ? 'INTEGRITY +PIT+' : 'INTEGRITY', x + 5, y + 4, r.recharging ? '#ff77f5' : '#a9c1e2');
  const barW = w - 10;
  const barY = y + 14;
  const barH = h - 18;
  const color = r.recharging
    ? '#ff66f0'
    : (r.manualBoosting || r.boostTimer > 0) ? '#52ffff' : r.integrity < 25 ? '#ff4d4d' : '#38d86b';
  ctx.fillStyle = '#121a2b';
  ctx.fillRect(x + 5, barY, barW, barH);
  ctx.fillStyle = color;
  ctx.fillRect(x + 5, barY, Math.round((Math.max(0, r.integrity) / 100) * barW), barH);
  ctx.strokeStyle = r.recharging ? '#ff99f8' : '#6e8bb5';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 5.5, barY + 0.5, barW - 1, barH - 1);
}

/** Gear, drive mode, speed and tachometer. Full size 148x54, compact 122x40 (split screen). */
function drawDash(ctx, r, x, y, raceTime, { compact = false, driveKey = '' } = {}) {
  const w = compact ? 122 : 148;
  const h = compact ? 40 : 54;
  drawPanel(ctx, x, y, w, h);
  const mph = Math.round(r.speed * SPEED_TO_MPH);
  const rpm = Math.max(0, Math.min(1, r.rpm ?? 0.14));
  const manual = r.transmission === 'MANUAL';
  const maxGears = r.maxGears || (manual ? 5 : 4);
  const shiftUp = manual && !r.inReverse && rpm > (r.gear === 4 ? 0.95 : 0.90) && r.gear < maxGears;
  const engineDead = Boolean(r.spec && r.spec.engineBroken);

  const boxW = 32;
  const gearH = compact ? 18 : 28;
  boxed(ctx, x + 3, y + 3, boxW, gearH,
    shiftUp && (Math.floor(raceTime * 10) & 1) ? '#ff3b3b' : '#101b30', shiftUp ? '#ffe047' : '#4a85c2');
  const gear = r.inReverse ? 'R' : String(r.gear || 1);
  const gearColor = shiftUp ? '#ffe047' : '#52ffff';
  if (compact) {
    text(ctx, gear, x + 6, y + 5, gearColor, F2);
    text(ctx, manual ? 'M' : 'A', x + 25, y + 9, manual ? '#ffbe55' : '#9fbfe4');
  } else {
    text(ctx, gear, x + 3 + boxW / 2, y + 5, gearColor, F2, 'center');
    text(ctx, manual ? 'MAN' : 'AUTO', x + 3 + boxW / 2, y + 21, manual ? '#ffbe55' : '#9fbfe4', F1, 'center');
  }

  const mode = r.drivetrainMode || (r.spec && r.spec.drivetrainMode) || 'AWD';
  const select = mode === 'SELECT_4WD';
  const engaged = Boolean(r.fourWdEngaged);
  const dead = isVehicleDead(r.spec);
  const label = dead ? 'DEAD' : (select ? (engaged ? '4WD' : '2WD') : mode);
  const driveY = y + gearH + (compact ? 4 : 5);
  const driveH = h - (driveY - y) - 3;
  const driveColor = dead ? '#ff4d4d' : label === '4WD' ? '#52ffff' : label === 'AWD' ? '#38e878' : '#c3dbff';
  boxed(ctx, x + 3, driveY, boxW, driveH, dead ? 'rgba(58, 12, 18, 0.9)' : 'rgba(12, 20, 36, 0.85)', driveColor);
  text(ctx, label, x + 3 + boxW / 2, driveY + Math.floor((driveH - 7) / 2), driveColor, F1, 'center');

  const colX = x + boxW + 8;
  const boosting = r.boostTimer > 0 || r.manualBoosting;
  text(ctx, String(mph).padStart(3, '0'), colX, y + 4, boosting ? '#52ffff' : '#ffffff', compact ? F2 : F3);
  const unitX = colX + (compact ? 39 : 57);
  text(ctx, 'MPH', unitX, y + (compact ? 9 : 5), '#a9c1e2');
  if (!compact) {
    text(ctx, `${engineDead ? '0.0' : (1 + rpm * 7).toFixed(1)}K RPM`, unitX, y + 17, engineDead || rpm > 0.86 ? '#ff6b6b' : '#b7d4ff');
  }

  const segs = compact ? 16 : 20;
  const lit = engineDead ? 0 : Math.round(rpm * segs);
  const tachY = compact ? y + 22 : y + 30;
  for (let i = 0; i < segs; i++) {
    const share = (i + 1) / segs;
    ctx.fillStyle = i >= lit ? '#1a2742' : share > 0.85 ? '#ff3b3b' : share > 0.65 ? '#ffe047' : '#38e878';
    ctx.fillRect(colX + i * 5, tachY, 4, compact ? 6 : 10);
  }
  const noteY = y + h - 10;
  if (shiftUp) text(ctx, 'SHIFT UP!', colX, noteY, '#ffe047');
  else if (select && !dead && driveKey) text(ctx, `${driveKey} 2WD/4WD`, colX, noteY, '#ffe047');
  else if (!compact) text(ctx, 'RPM x1000', colX, noteY, '#8fabd3');
}

/** Minimap with the track name and weather above it. Only the tags while the menus draw the big map. */
function drawMinimap(ctx, state, assets, mx, my, size, weather, dotFor, compact) {
  const expanded = !compact && Boolean(state.raceInfoExpanded);
  if (!expanded) {
    drawPanel(ctx, mx - 3, my - 3, size + 6, size + 6);
    ctx.drawImage(assets.minimapCanvas, mx, my, size, size);
  }
  let top = expanded ? RACE_INFO_43.map.y : my - 3;
  const name = state.track && state.track.mapDef ? state.track.mapDef.name : '';
  const right = mx + size + 3;
  const tag = (str, color) => {
    ctx.font = F1;
    const w = Math.max(size + 6, Math.ceil(ctx.measureText(str).width) + 8);
    top -= 13;
    drawPanel(ctx, right - w, top, w, 12);
    text(ctx, str, right - w / 2, top + 3, color, F1, 'center');
  };
  if (name) tag(name, '#dce8ff');
  if (weather) tag(compact ? weather.compactBadge : weather.badge, weather.color);

  if (expanded) return;

  const trackSize = state.track ? state.track.getSize() : 1024;
  const mini = state.track && state.track.chunked ? state.track.minimapView : null;
  for (const r of state.racers) {
    const color = dotFor(r);
    if (!color) continue;
    const x = Math.round(mini
      ? mx + ((r.x - mini.originX) / mini.size) * size
      : mx + (r.x / trackSize) * size);
    const y = Math.round(mini
      ? my + ((r.y - mini.originY) / mini.size) * size
      : my + (r.y / trackSize) * size);
    if (color.own || color.rim) {
      ctx.fillStyle = color.rim || '#ffffff';
      ctx.fillRect(x - 2, y - 2, 5, 5);
    }
    ctx.fillStyle = color.fill;
    ctx.fillRect(x - 1, y - 1, 3, 3);
  }
}

const racerDot = (r) => ({
  fill: `rgb(${r.color[0]},${r.color[1]},${r.color[2]})`,
  rim: isDarkPaint(r.color) ? DARK_PAINT_RIM : null,
});

function portrait(ctx, state, assets, key, bottomY, w) {
  const progress = state.radioPortrait ? state.radioPortrait[key] : 0;
  if (!assets || !(progress > 0.001)) return;
  const img = getRadioPortraitImage(assets, state.radioPortraitChar ? state.radioPortraitChar[key] : 'pit_girl');
  if (img) drawRadioPortrait(ctx, img, progress, bottomY, w);
}

function eventLabel(state, sessionMode) {
  if (sessionMode === 'ONLINE') {
    const t = state.onlineTournament;
    return `ONLINE${t ? ` RD${t.round + 1}/${t.totalRounds}` : ''} `;
  }
  if (sessionMode === 'CONTEST') return 'CONTEST ';
  return state.tournament ? `RD ${state.tournament.round + 1}/${state.tournament.totalRounds} ` : '';
}

function racingCount(racers) {
  return racers.reduce((n, r) => n + (r.exploded ? 0 : 1), 0);
}

function drawStatusCard(ctx, state, player, sessionMode, totalLaps) {
  const wreckedOr = (label) => text(ctx, player.exploded ? 'WRECKED' : label, 12, 11, player.exploded ? '#ff4d4d' : '#ffe047');
  const lap = `LAP ${Math.min(player.lap, totalLaps)}/${totalLaps}`;
  drawPanel(ctx, 6, 6, 128, 38);
  if (sessionMode === 'WORLD') {
    wreckedOr('CEDAR VALLEY');
    text(ctx, state.worldClock || 'ON THE ROAD', 12, 28, '#52ffff');
  } else if (sessionMode === 'PRACTICE') {
    wreckedOr('PRACTICE');
    text(ctx, `BEST ${formatTime(player.bestLapTime)}`, 12, 28, '#52ffff');
  } else if (sessionMode === 'TIME_TRIAL') {
    text(ctx, 'TIME TRIAL', 12, 10, '#ffe047');
    text(ctx, `L ${Math.min(player.lap, totalLaps)}/${totalLaps}`, 129, 10, '#5ce6ff', F1, 'right');
    text(ctx, `TIME ${formatTime(state.raceTime)}`, 12, 21, '#d4e4ff');
    text(ctx, `BEST ${formatTime(player.bestLapTime)}`, 12, 32, '#52ffff');
  } else {
    const left = racingCount(state.racers);
    const rank = left > 0 ? Math.min(player.rank, left) : player.rank;
    const place = player.exploded ? 'DNF' : ordinal(rank);
    text(ctx, place, 12, 10, player.exploded ? '#ff4d4d' : rank === 1 ? '#ffe047' : '#ffffff', F2);
    if (!player.exploded) {
      const placeW = ctx.measureText(place).width; // still in F2
      text(ctx, `/${left}`, 15 + placeW, 17, '#a9c1e2');
    }
    text(ctx, lap, 129, 11, '#5ce6ff', F1, 'right');
    text(ctx, `${eventLabel(state, sessionMode)}${formatTime(state.raceTime)}`, 12, 32, '#d4e4ff');
    if (sessionMode === 'ONLINE' && state.onlinePingMs != null) text(ctx, `${state.onlinePingMs}ms`, 129, 21, '#a9c1e2', F1, 'right');
  }
}

export function renderHUD43(ctx, state, assets) {
  const { player, racers, raceTime, mode } = state;
  if (!player) return;
  const sessionMode = state.sessionMode || 'TOURNAMENT';
  const totalLaps = state.totalLaps ?? TOTAL_LAPS;

  ctx.save();
  ctx.textBaseline = 'top';
  portrait(ctx, state, assets, 'p1', SCREEN_H, 150);
  drawStatusCard(ctx, state, player, sessionMode, totalLaps);
  // On touch it sits between the tilt and handbrake buttons.
  drawCompactRankings(ctx, state, 6, state.mobileControls ? 78 : 47, { w: 68, rowH: 10, font: F1, textY: 2 });
  drawRearviewMirror(ctx, player, racers, assets, { x: 138, y: 6, w: 138, h: 38 }, false, state.track, viewLighting(state));

  const dnfs = Array.isArray(state.dnfAnnouncements) ? Math.min(2, state.dnfAnnouncements.length) : 0;
  renderDnfAnnouncements(ctx, state.dnfAnnouncements, {
    startY: 47, boxH: 14, gap: 2, minW: 120, maxW: 220, maxVisible: 2, font: F1, textOffsetY: 4,
  });
  drawLapBanner(ctx, player, totalLaps, raceTime, mode, 48 + dnfs * 16, false);
  renderPartBreakAlerts(ctx, state.partBreakAlerts, {
    startY: 76 + dnfs * 16, boxH: 24, gap: 3, maxW: 250, maxVisible: 2, compact: false,
  });

  drawIntegrity(ctx, player, SCREEN_W - 120, 6, 114, 28);
  renderBrokenPartsList(ctx, player, { x: SCREEN_W - 120, y: 47, w: 114, maxRows: 8, compact: false });

  drawDash(ctx, player, 6, SCREEN_H - 60, raceTime, { driveKey: '[F/Y]' });
  if (state.radioSubtitles && state.radioSubtitles.p1) {
    drawRadioSubtitle(ctx, state.radioSubtitles.p1, 6, SCREEN_H - 64, 148, 220, false);
  }

  const weather = getHudWeatherDisplay(state);
  const size = 78;
  drawMinimap(ctx, state, assets, SCREEN_W - size - 9, SCREEN_H - size - 9, size, weather, (r) => {
    if (r.disconnected || r.dnfReason === 'quit') return null;
    if (sessionMode === 'WORLD' && !r.isHuman && !r.isPlayer) return null;
    return r.isPlayer ? { own: true, fill: '#35e8ff' } : racerDot(r);
  }, false);

  drawCenterAlerts(ctx, state, weather);
  if (state.mobileControls) renderMobileRaceControls(ctx, player, state.mobileControls);
  drawJudgesReviewModal(ctx, state);
  ctx.restore();
}

function drawSplitView(ctx, racer, playerNum, state, vpY, vpH, assets) {
  if (!racer) return;
  const { racers, raceTime, mode } = state;
  const sessionMode = state.sessionMode || 'TOURNAMENT';
  const totalLaps = state.totalLaps ?? TOTAL_LAPS;
  const key = playerNum === 2 ? 'p2' : 'p1';

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, vpY, SCREEN_W, vpH);
  ctx.clip();
  ctx.translate(0, vpY);
  ctx.textBaseline = 'top';
  portrait(ctx, state, assets, key, vpH, 95);

  // The middle of the view stays clear for driving: status on the left, damage on the right.
  let leftY = 5;
  if (sessionMode !== 'WORLD') {
    const card = splitCardParts(racer, state);
    drawPanel(ctx, 5, leftY, 100, 13);
    ctx.fillStyle = playerNum === 1 ? '#52e5ff' : '#ff9838';
    ctx.fillRect(6, leftY + 1, 16, 11);
    text(ctx, `P${playerNum}`, 14, leftY + 3, '#08101c', F1, 'center');
    text(ctx, card.text, 26, leftY + 3, card.color);
    text(ctx, card.lap, 102, leftY + 3, '#5ce6ff', F1, 'right');
    drawLapBanner(ctx, racer, totalLaps, raceTime, mode, leftY, true, { x: 107, h: 13, font: F1, textY: 3 });
    leftY += 15;
  }
  drawRearviewMirror(ctx, racer, racers, assets, { x: 5, y: leftY, w: 100, h: 28 }, true, state.track, viewLighting(state));
  renderDnfAnnouncements(ctx, state.dnfAnnouncements, {
    x: 5, startY: leftY + 30, boxH: 13, gap: 2, minW: 100, maxW: 178, maxVisible: 1, font: F1, textOffsetY: 3,
  });

  // Everything on the right stays left of the shared minimap column.
  const right = SCREEN_W - 68;
  drawIntegrity(ctx, racer, right - 98, 5, 98, 26);
  // A part that just broke is announced on top of the broken-parts list.
  const breaks = playerNum === 1 ? state.partBreakAlerts : state.p2PartBreakAlerts;
  const breakH = Array.isArray(breaks) && breaks.length > 0 ? 23 : 0;
  renderPartBreakAlerts(ctx, breaks, {
    x: right - 118, startY: 34, boxH: 21, gap: 2, maxW: 118, maxVisible: 1, compact: true,
  });
  renderBrokenPartsList(ctx, racer, { x: right - 98, y: 34 + breakH, w: 98, maxRows: breakH ? 5 : 6, compact: true });

  drawDash(ctx, racer, 5, vpH - 45, raceTime, { compact: true, driveKey: playerNum === 1 ? '[F/Y]' : '[Y]' });
  const subtitle = state.radioSubtitles ? state.radioSubtitles[key] : null;
  if (subtitle) drawRadioSubtitle(ctx, subtitle, 5, vpH - 48, 122, 220, true);
  drawSplitViewAlerts(ctx, racer, playerNum, state, vpH);
  ctx.restore();
}

export function renderSplitScreenHUD43(ctx, state, assets) {
  const halfH = Math.floor(SCREEN_H / 2);
  const sessionMode = state.sessionMode || 'TOURNAMENT';
  drawSplitView(ctx, state.player, 1, state, 0, halfH, assets);
  drawSplitView(ctx, state.player2, 2, state, halfH, SCREEN_H - halfH, assets);

  ctx.save();
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, halfH - 2, SCREEN_W, 4);
  ctx.fillStyle = '#dce8ff';
  ctx.fillRect(0, halfH - 1, SCREEN_W, 2);

  const size = 56;
  const mx = SCREEN_W - size - 8;
  const my = halfH - size / 2;
  const weather = getHudWeatherDisplay(state);
  drawMinimap(ctx, state, assets, mx, my, size, weather, (r) => {
    if (r.playerNum === 1) return { own: true, fill: '#35e8ff' };
    if (r.playerNum === 2) return { own: true, fill: '#ff7b24' };
    return sessionMode === 'WORLD' ? null : racerDot(r);
  }, true);
  // One clock for both players (open world: time of day).
  const clock = splitClockLines(state);
  if (clock.length > 0) {
    drawPanel(ctx, mx - 3, my + size + 4, size + 6, 2 + clock.length * 10);
    clock.forEach((line, i) => text(ctx, line.text, mx + size / 2, my + size + 7 + i * 10, line.color, F1, 'center'));
  }
  drawSplitCountdown(ctx, state, weather, halfH);
  ctx.restore();
  drawJudgesReviewModal(ctx, state);
}
