// Main game loop, multi-mode navigation, 6-map loader, Parts/Builds Garage,
// FaceSpace & Rainforest.com Marketplaces, Mechanic Skill Check Quiz modal,
// Time Trial leaderboards, and 6-round Championship Tournament.
// All menus & modals are rendered completely in Canvas via CanvasMenuUI.

import { SCREEN_W, SCREEN_H, is43, setScreenMode43 } from './screen-mode.js';
import { MODE7, VEHICLES, TOTAL_LAPS, RACE_GRID_SIZE, TOURNAMENT_POINTS, WEATHER_MODES, WEATHER_LIST, getWeatherMode, weatherUsesMudLayer, blendDaylight, applyLightningFlash, SPEED_TO_MPH, DNF_REASONS, applyBuildToSpec, buildAiRacerSpec, selectBalancedAiVehicles, getAiVehiclesByIds, getDnfBannerText, getDnfShortLabel, getRaceStartTimer, isVehicleDead, WRONG_WAY_DELAY_SEC } from './config.js';
import { MAPS, CUPS, CUP_CLASS_LIST, getCupById, getCupClassById, getCupEntryFee, getContestEntryFee, getContestPrize, getMapsByCup, getTournamentLaps, getTournamentPayout } from './track-data.js';
import { loadAllAssets, loadMapBundle, applyPlayerLivery, applyPlayer2Livery, applyCustomLivery, getPlayer2Color, PLAYER2_VEHICLE_ID, MOM_MINIVAN_VEHICLE_ID, setAssetManifest, markManifestFailed, countUpdatedAssets, persistAssetManifest } from './assets.js';
import { Track } from './track.js';
import { tintTrackMapForWeather } from './weather-look.js';
import { morningFogStrength, withFog } from './fog-look.js';
import { innTvWeatherId, isInnEvening } from './inn-tv.js';
import { innGuestsLeftToRight, innGuestsTonight, pickInnGuestLine } from './inn-guests.js';
import { createMode7Renderer } from './mode7-webgl.js';
import {
  createRacer,
  clearRepairedEnds,
  computeBrokenPartLabels,
  restingHeightAt,
  spawnTrackBoulders,
  updateParticles,
  trailerCameraExtra,
} from './physics.js';
import { initAIProfile, computeAIInput } from './ai.js';
import { runCosmeticHook, getRacerCapability } from './part-hooks.js';
import { extrapolateUnfinishedRacers } from './race-extrapolator.js';
import {
  SIM_PROTOCOL_VERSION,
  MAX_REPLAY_TICKS,
  MAX_CHECKPOINTS,
  REPLAY_CHECKPOINT_INTERVAL,
  normalizeRaceInput,
  encodeRaceInputFrame,
  buildRaceDescriptor,
  createRaceSimulation,
  stepRaceSimulation,
  stepWorld,
  applyForfeitToSim,
  buildCheckpointEntry,
  computeTrackBufferDigest,
  hashSimulationState,
  snapshotSimulationState,
  isRacerDone as simIsRacerDone,
  buildRaceExtrasStash,
  simCompatHash,
} from './race-sim.js';
import { renderHUD, rankedRacers, renderSplitScreenHUD, renderProvingOverlay, renderEndlessOverlay, formatTime, ordinal, getMobileHudHitTargets } from './hud.js';
import { ChunkStreamer, listEndlessChunkIds } from './chunk-streamer.js';
import { ENDLESS_MAP } from './dev/endless-chunks.js';
import { ENDLESS_MAP_ID, SOCKET_CENTER, getStarterChunkDef } from './map-chunks.js';
import {
  mobileInput,
  loadMobileSettingsFromStorage,
  saveMobileSettingsToStorage,
  sanitizeMobileSettings,
  MOBILE_DEFAULTS,
} from './mobile-input.js';
import {
  CHASSIS_CATALOG,
  CHASSIS_LIST,
  PARTS_LIST,
  PARTS_CATALOG,
  QUALITIES,
  computeBuildStats,
  checkBuildClassEligibility,
  formatEffectsSummary,
  getBuildColorIdx,
  getRainforestPrice,
  getRainforestToolPrice,
  getAllInstalledParts,
  getInstalledPartsForSlot,
  GARAGE_BAY_CAPACITY,
  CHASSIS_GARAGE_SPACE,
  PART_GARAGE_SPACE,
  MAX_GARAGE_BAYS,
  listOwnedMechanicTools,
} from './parts-data.js';
import { SHOP_CATEGORIES, listShopItems, sortInstalledParts, sortSlotLabels } from './part-order.js';
import { PlayerStore, setNoAnswerHandler } from './player-store.js';
import { ServerLink, ServerLinkLostError } from './server-link.js';
import { ReconnectOverlay } from './reconnect-overlay.js';
import { MechanicQuizSession, JobQuizSession } from './quiz.js';
import { MarketplaceManager } from './marketplace.js';
import { LedgerController } from './ledger.js';
import { TrophyRoomController } from './trophy-room.js';
import { GarageController, LIVERY_COLORS } from './garage.js';
import { LeaderboardStore, normalizeLeaderboardWeather } from './leaderboards.js';
import { GamepadManager, GamepadControlsMapper, makeEmptyPadState } from './gamepad.js';
import { RetroAudioEngine } from './audio.js';
import { createStormFx, stepStormFx } from './storm-fx.js';
import { VehicleFx } from './vehicle-fx.js';
import { PoiMarkers } from './poi-markers.js';
import { CanvasMenuUI, GARAGE_RADIAL_SLOTS } from './canvas-ui.js';
import { DevConsole } from './dev-console.js';
import { DEV_EVENT_KINDS, parseDevEvent } from './dev-events.js';
import { resetCvars, runCvarCommand } from './sim/cvars.js';
import {
  DialogueSession,
  SPEAKERS,
  dialogueFileUrl,
  dialogueFromParts,
  parseDialogueText,
  typedLetterOffsets,
} from './dialogue.js';
import {
  debugBotLivery,
  listDebugBotTemplates,
  pickRandomStandardTemplate,
  resolveDebugBotTemplate,
  spawnDebugBot,
} from './dev-bots.js';
import { ViewportManager } from './viewport.js';
import { OnlineClient, isLiveVisualPhase } from './online-client.js';
import { authClient, openFormbarLogin } from './auth-client.js';
import {
  formatCareerClock,
  formatCareerDate,
  formatHour,
  isSaturday,
  isContestDay,
  isAtOrBeforeEveningGate,
  canStartContest,
  canStartTournament,
  contestMapIndex,
  daylightFactor,
  moonPhaseIndex,
  moonIllumination,
  auroraOpacity,
  forecastWeatherId,
  CONTEST_START_HOUR,
  TOURNAMENT_FIRST_RACE_HOUR,
  BUSINESS_OPEN_HOUR,
  isBusinessOpen,
  GAME_MINUTES_PER_REAL_SECOND,
  SPONSOR_MODAL_TEXT,
  MONTH_NAMES,
  weekdayIndex,
  daysInMonth,
  compareDates,
  CAREER_START,
  CAREER_DEADLINE,
  calendarWeatherId,
  calendarHasDelivery,
  CAREER_AWAY_HEARTBEAT_MS,
  towEndsDay,
} from './career-calendar.js';
import { createWorldSimulation, makeMinivanBuild, listDriveableLeaveBuilds, listUnloadableLeaveBuilds, MINIVAN_COLOR, findInnSpawn, INN_LEAVE_HEADING } from './world-drive.js';
import { makeTicketVisitContext, takeTicketLivePending } from './track-tickets.js';
import { getShopProfile, findPoiAt, isBusinessPoi, findPoiForPlace, isInTimeStop, resolveWorldPois, WORLD_POI_ENTER_MPH, WORLD_POIS } from './world-pois.js';
import { markPartRepaired } from './part-condition.js';
import {
  tradeUpPreview,
  listContainers,
  cargoContents,
  cargoUsed,
  looseCargoItems,
  canLoad,
  cargoWeightForBuild,
  computeBuildStatsWithCargo,
  getRacePool,
  pitStopParts,
} from './cargo.js';
import {
  CRATED_KEY,
  CRATED_UNLOAD_QUALITY,
  CRATE_ITEMS,
  canCrateBuild,
  crateTotal,
} from './crated.js';
import { SceneFade } from './scene-fade.js';
import { CanvasMenuUI43 } from './canvas-ui-43.js';
import { MenuUIRouter } from './menu-ui-router.js';
import { renderHUD43, renderSplitScreenHUD43 } from './hud-43.js';
import { installPixelText, uninstallPixelText } from './pixel-text.js';
import { ensureMapDoodads } from './doodads.js';
import {
  applyLampRuntime,
  createDoodadRuntime,
  displayCameraFor,
  resetDoodadRuntime,
  stepCinematicCameras,
  stepDoodadRuntime,
  takePendingSnapshots,
  takePendingWeather,
} from './doodad-runtime.js';

// Shared TOURNAMENT_POINTS imported from ./config.js

const canvas = document.getElementById('game-canvas');
const hudCanvas = document.getElementById('hud-canvas');
const uiCanvas = document.getElementById('ui-canvas');
const uiCanvas43 = document.getElementById('ui-canvas-43');
const viewportEl = document.getElementById('viewport');
const sceneFade = new SceneFade(document.getElementById('fade-canvas'));

function generateGuestName() {
  const adjs = [
    'TURBO', 'DUST', 'CANYON', 'DRIFT', 'RALLY', 'NITRO', 'TRAIL', 'MUD',
    'APEX', 'BAJA', 'GRAVEL', 'ROCKET', 'STORM', 'BLAZE', 'SHADOW', 'CHROME',
  ];
  const nouns = [
    'FOX', 'WOLF', 'HAWK', 'VIPER', 'BEAR', 'FALCON', 'COBRA', 'LYNX',
    'BISON', 'COYOTE', 'EAGLE', 'STAG', 'PUMA', 'BADGER', 'SHARK', 'TIGER',
  ];
  const adj = adjs[Math.floor(Math.random() * adjs.length)];
  const noun = nouns[Math.floor(Math.random() * nouns.length)];
  const num = String(Math.floor(10 + Math.random() * 90));
  return `${adj} ${noun} ${num}`;
}

const rawUser = window.FULL_SEND_USER || { isLoggedIn: false, username: null, isTeacher: false };
let isLoggedIn = Boolean(rawUser.isLoggedIn);
const currentUser = {
  ...rawUser,
  isLoggedIn,
  username: isLoggedIn ? (rawUser.username || 'PLAYER') : (rawUser.username || generateGuestName()),
  jobReward: Number.isFinite(Number(rawUser.jobReward)) ? Number(rawUser.jobReward) : 25,
  jobRaiseBonus: Number.isFinite(Number(rawUser.jobRaiseBonus)) ? Number(rawUser.jobRaiseBonus) : 5,
  activeClass: rawUser.activeClass != null && String(rawUser.activeClass).trim()
    ? String(rawUser.activeClass).trim()
    : null,
  activeClassName: typeof rawUser.activeClassName === 'string' && rawUser.activeClassName.trim()
    ? rawUser.activeClassName.trim()
    : null,
};

function getEffectiveJobReward({ raiseLevel = null, rewardOverride = null } = {}) {
  // Number(null) is 0, so test for a real override before treating it as one.
  if (rewardOverride != null && Number.isFinite(Number(rewardOverride))) {
    return Math.max(0, Math.floor(Number(rewardOverride)));
  }
  const base = Number.isFinite(Number(currentUser.jobReward)) ? Number(currentUser.jobReward) : 25;
  const bonus = Number.isFinite(Number(currentUser.jobRaiseBonus)) ? Number(currentUser.jobRaiseBonus) : 5;
  const level = raiseLevel != null && Number.isFinite(Number(raiseLevel))
    ? Number(raiseLevel)
    : (Number.isFinite(Number(playerStore.jobRaiseLevel)) ? Number(playerStore.jobRaiseLevel) : 0);
  return Math.max(0, Math.floor(base) + Math.max(0, Math.floor(level)) * Math.max(0, Math.floor(bonus)));
}

// Core Controllers
const playerStore = new PlayerStore();
const marketplace = new MarketplaceManager();
const ledger = new LedgerController();
const trophyRoom = new TrophyRoomController();
const leaderboards = new LeaderboardStore();
const gamepad = new GamepadManager();
const gamepadMapper = new GamepadControlsMapper();
const audio = new RetroAudioEngine();
function setAudioSettingsPersistence(enabled) {
  audio.setSettingsPersistence(enabled ? async (settings) => {
    const response = await fetch('/api/player/settings', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: settings }),
    });
    if (!response.ok) {
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      throw new Error((data && data.error) || `HTTP ${response.status}`);
    }
  } : null);
}

async function loadUserSettings() {
  if (!isLoggedIn) return { appliedMobile: false };
  const userId = currentUser.userId;
  const response = await fetch('/api/player/settings', { credentials: 'same-origin' });
  if (!response.ok) {
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    throw new Error((data && data.error) || `HTTP ${response.status}`);
  }
  const data = await response.json();
  if (!isLoggedIn || currentUser.userId !== userId) return { appliedMobile: false };
  const settings = data && data.settings && typeof data.settings === 'object' ? data.settings : {};
  audio.applySettings(settings.audio || {}, { resetMissing: true });
  const display = settings.display;
  if (display && typeof display === 'object' && typeof display.cameraEffects === 'boolean') {
    cameraEffectsEnabled = display.cameraEffects;
    try {
      localStorage.setItem(CAMERA_EFFECTS_STORAGE_KEY, cameraEffectsEnabled ? '1' : '0');
    } catch {
      // ignore quota / private mode
    }
  }
  const controls = settings.controls;
  let appliedMobile = false;
  if (controls && typeof controls === 'object') {
    if (typeof controls.swapABXY === 'boolean') swapABXY = controls.swapABXY;
    if (typeof controls.oneHandedControls === 'boolean') oneHandedControls = controls.oneHandedControls;
    if (typeof controls.rumbleEnabled === 'boolean') rumbleEnabled = controls.rumbleEnabled;
    if (controls.mobile && typeof controls.mobile === 'object') {
      mobileControlSettings = sanitizeMobileSettings(controls.mobile);
      mobileInput.setSettings(mobileControlSettings);
      mobileInput.applyTiltEnabledPreference(mobileControlSettings.tiltEnabled);
      saveMobileSettingsToStorage(mobileControlSettings);
      appliedMobile = true;
    }
  }
  return { appliedMobile };
}
setAudioSettingsPersistence(isLoggedIn);
let latestPads = gamepad.pollAll();
let latestPad = latestPads.p1;
let latestPad2 = latestPads.p2;

const gameState = {
  // The player is confirmed at the gate first; boot() loads assets after that.
  mode: 'GATE',
  raceLoading: {
    progress: 0,
    label: 'PREPARING RACE',
  },
  boot: {
    phase: 'ready',
    loaded: 0,
    total: 1,
    label: 'PRESS START / ENTER',
    updatedCount: 0,
    error: '',
  },
  sessionMode: 'TOURNAMENT',
  player2Active: false,
  player2BuildIdx: null,
  // Raw controller slot Player 2 drives with (0 when P1 is on keyboard and joined P2 on the only pad).
  p2PadSlot: 1,
  // Which player opened the pause menu (only they can drive it).
  pausedBy: 1,
  // P2's world car id when it was inside the POI circle as P1 arrived (adds to the race pool).
  worldStopP2HomeId: null,
  currentMap: MAPS[0],
  practiceMapDef: null,
  isRain: false,
  weather: 'clear',
  totalLaps: TOTAL_LAPS,
  selectedTTCupId: CUPS[0].id,
  selectedTTMapIdx: 0,
  selectedTournCupId: CUPS[0].id,
  selectedTournClassId: 'STANDARD',
  selectedContestCupId: CUPS[0].id,
  selectedContestClassId: 'STANDARD',
  selectedOnlineCupId: 'blue-square',
  selectedOnlineClassId: 'STANDARD',
  onlineScope: currentUser.onlineClassOnly ? 'local' : 'global',
  onlineTournTab: 'JOIN_ANY', // 'JOIN_ANY' | 'CREATE_CUSTOM'
  tournament: null,
  contest: null,
  onlineTournament: null,
  /** Parked trailer + cargo for the active race/tournament (`{ p1, p2 }`). */
  raceExtras: null,
  assets: null,
  track: null,
  renderer: null,
  racers: [],
  player: null,
  player2: null,
  boulders: [],
  particles: [],
  dnfAnnouncements: [],
  partBreakAlerts: [],
  p2PartBreakAlerts: [],
  worldFenceBrokenUids: new Set(),
  worldClock: '',
  worldTime: '',
  worldStopPoi: null,
  // Cedar Valley's stops, fixed for one drive (openWorldStop compares them by identity).
  worldPois: WORLD_POIS,
  // Track stop class picker: 'tournament' | 'contest', or null for the event list.
  worldStopEvent: null,
  raceTime: 0,
  countdownTimer: 3.0,
  doodadRuntime: createDoodadRuntime(),
  onlinePingMs: null,
  onlineFinishGraceTimer: null,
  onlineAuthFinished: false,
  raceJudgesReview: false,
  camera: {
    x: 0,
    y: 0,
    z: MODE7.camHeight,
    angle: 0,
    height: MODE7.camHeight,
    focalLength: MODE7.focalLength,
    rumbleY: 0,
    pitchY: 0,
    speedLineTilt: 0,
    surgeOffset: 0,
    surgeAccel: 0,
    surgePrevSpeed: undefined,
    roll: 0,
    playerNum: 1,
  },
  camera2: {
    x: 0,
    y: 0,
    z: MODE7.camHeight,
    angle: 0,
    height: MODE7.camHeight,
    focalLength: MODE7.focalLength,
    rumbleY: 0,
    pitchY: 0,
    speedLineTilt: 0,
    surgeOffset: 0,
    surgeAccel: 0,
    surgePrevSpeed: undefined,
    roll: 0,
    playerNum: 2,
  },
};

// Notices & UI State
const notices = {
  garage: '',
  fp: '',
  rf: '',
};

let returnModeFromGarage = 'TITLE';
let returnModeFromShop = 'TITLE';
let pausedFromMode = 'RACING';
let fpActiveTab = 'BUY'; // 'BUY' | 'SELL'
let rfQuality = 'STANDARD';
let shopProfileId = 'rainforest';
let worldClockAcc = 0;
// Teacher dev console: open-world minutes per real second (session-only override).
let devWorldTimeScale = GAME_MINUTES_PER_REAL_SECOND;
const devConsole = new DevConsole({
  onPlayer: (player) => {
    // Drop unflushed world minutes so they don't land on top of the new clock.
    worldClockAcc = 0;
    playerStore.applyServerState(player, { force: true });
    garage.syncUI();
  },
  onLocal: (cmd, args) => {
    if (cmd === 'proving' || cmd === 'pgreset' || cmd === 'pgoverlay') return runProvingCommand(cmd, args);
    if (cmd === 'endless' || cmd === 'endlessoverlay') return runEndlessCommand(cmd, args);
    if (Object.hasOwn(DEV_EVENT_KINDS, cmd)) return runEventCommand(cmd, args);
    if (cmd === 'bot' || cmd === 'addbot') return runBotCommand(args);
    if (cmd === 'dialogue' || cmd === 'dailogue' || cmd === 'dialog') return runDialogueCommand(args);
    if (cmd === 'cvar') {
      const head = String(args[0] || '').toLowerCase();
      const grouped = args.length >= 2 && !args[0].includes('.') && Number.isNaN(Number(args[1]));
      const writing = head === 'reset' || (grouped ? args.length >= 3 : args.length >= 2);
      if (gameState.sessionMode === 'ONLINE' && writing) {
        return 'Cvars stay at the shipped values in online rooms.';
      }
      return runCvarCommand(args);
    }
    if (cmd !== 'timescale') return null;
    if (!args.length) return `Timescale: ${devWorldTimeScale} min/sec (default ${GAME_MINUTES_PER_REAL_SECOND})`;
    const n = Number(args[0]);
    if (!Number.isFinite(n) || n < 0 || n > 600) return 'Usage: TIMESCALE 0-600';
    devWorldTimeScale = n;
    return `Timescale set to ${n} min/sec${n === 0 ? ' (clock paused)' : ''}`;
  },
  onApplied: async (cmd) => {
    if (cmd !== 'weather' && cmd !== 'date' && cmd !== 'day') return;
    await syncLiveCareerWeather({ overridePractice: cmd === 'weather' });
  },
});

function canUseDevConsole() {
  return Boolean(isLoggedIn && currentUser.isTeacher);
}

let dialogueSession = null;

function dialogueOpen() {
  return Boolean(dialogueSession && dialogueSession.active);
}

function playDialogueScript(script) {
  const session = new DialogueSession(script);
  if (!session.active) return false;
  dialogueSession = session;
  keys.clear();
  return true;
}

async function playDialogueFile(id) {
  const url = dialogueFileUrl(id);
  if (!url) throw new Error(`Unknown dialogue file ${id}`);
  const resp = await fetch(`/${url}`, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`Could not load ${url} (${resp.status})`);
  const script = parseDialogueText(await resp.text());
  if (!playDialogueScript(script)) throw new Error(`${id} has no pages`);
}

function advanceDialogue() {
  if (!dialogueOpen()) return;
  if (isMenuInputBlocked()) return;
  audio.playMenuSelect();
  dialogueSession.advance();
  if (!dialogueOpen()) dialogueSession = null;
}

function runDialogueCommand(args) {
  if (!canUseDevConsole()) return 'Teacher only.';
  const head = String(args[0] || '').trim();
  if (!head) {
    return 'Usage: DIALOGUE "Pit Girl","line 1","line 2"   or   DIALOGUE FILE pit-girl-hello   or   DIALOGUE LIST';
  }
  if (head.toUpperCase() === 'LIST' || head === '?') {
    fetch('/data/dialogue/index.json', { cache: 'no-store' })
      .then((resp) => (resp.ok ? resp.json() : { files: [] }))
      .then((data) => {
        const files = Array.isArray(data.files) ? data.files : [];
        devConsole.log(files.length ? files.join('\n') : 'No dialogue files.', 'info');
      })
      .catch((err) => devConsole.log(`Dialogue list failed: ${err && err.message ? err.message : err}`, 'err'));
    return 'Dialogue files:';
  }
  if (head.toUpperCase() === 'FILE') {
    const id = String(args[1] || '').trim();
    if (!id) return 'Usage: DIALOGUE FILE pit-girl-hello';
    playDialogueFile(id)
      .then(() => {
        devConsole.close();
        devConsole.log(`Playing ${id}`, 'ok');
      })
      .catch((err) => devConsole.log(err && err.message ? err.message : String(err), 'err'));
    return `Loading ${id}...`;
  }
  const pages = args.slice(1);
  if (!pages.length) return 'Usage: DIALOGUE "Pit Girl","line 1","line 2"';
  if (!playDialogueScript(dialogueFromParts(head, pages))) return 'No message text.';
  devConsole.close();
  return `Dialogue: ${head || 'narration'} (${pages.length} part${pages.length === 1 ? '' : 's'})`;
}

// --- Proving Ground (teacher dev console only) ---------------------------------------------
// Runs as an ordinary Practice session: no race session, settlement, payout or leaderboard, and
// every reward route rejects the map id. The map and sector modules load on first use only.
const PROVING_GROUND_ID = 'proving-ground';
const provingGround = { overlay: false, sectorId: null, pose: null, mods: null, prevIntegrity: null, lastDamage: null };

async function loadProvingGroundModules() {
  if (!provingGround.mods) {
    const [maps, sectors] = await Promise.all([import('./dev-maps.js'), import('./dev/proving-ground-sectors.js')]);
    provingGround.mods = { mapDef: maps.getDevMapById(PROVING_GROUND_ID), sectors };
  }
  return provingGround.mods;
}

function isProvingGroundSession() {
  return gameState.sessionMode === 'PRACTICE' && Boolean(gameState.currentMap) && gameState.currentMap.id === PROVING_GROUND_ID;
}

/** Same placement as the physics lab's placeRacer, plus the camera. */
function placeOnProvingGround(pose) {
  const r = gameState.player;
  const track = gameState.track;
  if (!r || !track || !pose) return false;
  r.x = pose.x;
  r.y = pose.y;
  r.heading = pose.heading;
  r.visualYaw = 0;
  r.vx = Math.cos(pose.heading) * (pose.speed || 0);
  r.vy = Math.sin(pose.heading) * (pose.speed || 0);
  r.vz = 0;
  r.speed = pose.speed || 0;
  r.groundZ = restingHeightAt(track, pose.x, pose.y, pose.heading);
  r.z = r.groundZ;
  r.airborne = false;
  r.airTime = 0;
  r.prevFwdSlope = 0;
  r.splineIdx = track.findClosestSpline(pose.x, pose.y).index;
  r.trackT = track.spline[r.splineIdx].t;
  initCameraBehindRacer(gameState.camera, r);
  provingGround.prevIntegrity = r.integrity;
  return true;
}

function provingGroundBusy() {
  const inRace = ['COUNTDOWN', 'RACING', 'PAUSED', 'FINISHED'].includes(gameState.mode);
  return inRace && gameState.sessionMode !== 'PRACTICE';
}

/** Console commands PROVING [sector|fixture], PGRESET, PGOVERLAY. Returns the line to log. */
function runProvingCommand(cmd, args) {
  if (!canUseDevConsole()) return 'Teacher only.';
  if (cmd === 'pgoverlay') {
    provingGround.overlay = !provingGround.overlay;
    return `Proving Ground overlay ${provingGround.overlay ? 'ON' : 'OFF'}`;
  }
  if (cmd === 'pgreset') {
    if (!isProvingGroundSession()) return 'Not on the Proving Ground. Use PROVING [sector].';
    if (!provingGround.pose) return 'No sector selected: PROVING <sector> first (or PROVING to list).';
    return placeOnProvingGround(provingGround.pose) ? `Reset to ${provingGround.sectorId}` : 'Reset failed: no car on track.';
  }
  // PROVING [query]
  if (provingGroundBusy()) return 'Leave the current race first (the Proving Ground runs as Practice only).';
  const query = (args[0] || '').toUpperCase();
  loadProvingGroundModules().then(async ({ mapDef, sectors }) => {
    if (query === 'LIST' || query === '?') {
      devConsole.log(`Fixtures: ${sectors.FIXTURES.join(' ')}`, 'info');
      devConsole.log(`Sectors: ${sectors.SECTORS.map((s) => s.id).join(' ')}`, 'info');
      return;
    }
    let sector = null;
    if (query) {
      sector = sectors.SECTORS.find((s) => s.id.toUpperCase() === query)
        || sectors.SECTORS.find((s) => s.fixture === query)
        || sectors.SECTORS.find((s) => s.id.toUpperCase().startsWith(query));
      if (!sector) {
        devConsole.log(`Unknown sector ${query}. PROVING LIST shows them all.`, 'err');
        return;
      }
    }
    if (!isProvingGroundSession()) {
      devConsole.close();
      await startPractice(gameState.weather || 'clear', mapDef);
    }
    if (!isProvingGroundSession()) {
      devConsole.log('Could not start the Proving Ground (no active build?).', 'err');
      return;
    }
    if (sector) {
      provingGround.sectorId = sector.id;
      provingGround.pose = sectors.resolveStartPose(sector);
      placeOnProvingGround(provingGround.pose);
      devConsole.log(`${sector.id}: ${sector.expect || sector.fixture}`, 'ok');
    } else {
      devConsole.log(`Proving Ground v${mapDef.version} (Practice). PROVING LIST for sectors.`, 'ok');
    }
  }).catch((err) => devConsole.log(`Proving Ground failed: ${err && err.message ? err.message : err}`, 'err'));
  return query ? `Loading Proving Ground: ${query}...` : 'Loading Proving Ground...';
}

/** Why a console event cannot start right now, or '' when it can. */
function devEventBlocker() {
  if (isStartingRace || gameState.mode === 'RACE_LOADING') return 'A race is already loading.';
  if (['LOADING', 'GATE', 'GAZETTE', 'ONLINE_LOBBY'].includes(gameState.mode) || activeQuiz) return 'Finish the current screen first.';
  if (provingGroundBusy() || (gameState.tournament && !gameState.tournament.completed)) return 'Leave the current race first.';
  // The cars out in Cedar Valley would be left behind.
  if (gameState.sessionMode === 'WORLD' || worldTimeTrialReturn) return 'Return to Cedar Valley Garage first.';
  return '';
}

/** Console commands PRACTICE, TIMETRIAL, CONTEST, TOURNAMENT. Returns the line to log. */
function runEventCommand(cmd, args) {
  if (!canUseDevConsole()) return 'Teacher only.';
  const event = parseDevEvent(cmd, args);
  if (event.message) return event.message;
  const blocker = devEventBlocker();
  if (blocker) return blocker;
  const { kind, mapDef, cup, classId } = event;
  const weatherId = event.weatherId || gameState.weather || 'clear';
  const cupClass = getCupClassById(classId);
  const build = playerStore.getActiveBuild();
  if (!build || build.listedForSale) return 'Pick an active vehicle in the garage first.';

  // Leave Practice and close open menus the normal way, so the event starts from the garage.
  openMainMenu();
  if (kind !== 'PRACTICE') {
    if (!checkActiveBuildReady()) return `${build.name} is not race-ready.`;
    if (gameState.player2Active && !getPlayer2BuildInfo()) return 'Player 2 needs a race-ready vehicle.';
    const fee = kind === 'CONTEST' ? getContestEntryFee(cup, classId) : (kind === 'TOURNAMENT' ? getCupEntryFee(cup, classId) : 0);
    if (playerStore.getMoney() < fee) return `Not enough cash: the entry fee is $${fee}. MONEY +${fee} adds it.`;
  }

  const onFail = (reason) => {
    devConsole.log(reason, 'err');
    devConsole.open();
  };
  let start;
  let label;
  if (kind === 'PRACTICE') {
    label = `Practice: ${mapDef.name} (${getWeatherMode(weatherId).label})`;
    start = startPractice(weatherId, mapDef);
  } else if (kind === 'TIME_TRIAL') {
    label = `Time Trial: ${mapDef.name}`;
    gameState.selectedTTCupId = cup.id;
    start = startTimeTrial(getMapsByCup(cup.id).indexOf(mapDef), 'clear', { onFail });
  } else if (kind === 'CONTEST') {
    label = `Contest: ${mapDef ? mapDef.name : `${cup.shortName}, map of the day`}, ${cupClass.fullLabel}`;
    start = startContest(cup.id, classId, { devStart: { mapId: mapDef ? mapDef.id : null }, onFail });
  } else {
    label = `Tournament: ${cup.name}, ${cupClass.fullLabel}`;
    start = startTournament(cup.id, classId, { devStart: {}, onFail });
  }
  devConsole.close();
  start.catch((err) => onFail(String((err && err.message) || err)));
  return label;
}

function formatBotTemplateList() {
  const groups = { ai: [], custom: [] };
  for (const tpl of listDebugBotTemplates()) {
    const g = groups[tpl.group] || (groups[tpl.group] = []);
    g.push(`${tpl.id}  ${tpl.name}${tpl.role ? `, ${tpl.role === 'max' ? 'maximized' : (tpl.role === 'min' ? 'minimized' : 'stock')}` : ''} (${tpl.quality || 'STANDARD'})`);
  }
  return Object.entries(groups)
    .filter(([, ids]) => ids.length)
    .map(([g, ids]) => `${g}:\n  ${ids.join('\n  ')}`)
    .join('\n');
}

/** Console command BOT [LIST|template]. Returns the line to log. */
function runBotCommand(args) {
  if (!canUseDevConsole()) return 'Teacher only.';
  const query = args.join(' ').trim();
  if (!query || query.toUpperCase() === 'LIST' || query === '?') {
    if (query) return formatBotTemplateList();
  }
  if (gameState.sessionMode === 'ONLINE') return 'Bots cannot be added to an online race.';
  const driving = gameState.mode === 'RACING' || gameState.mode === 'COUNTDOWN' || gameState.mode === 'PAUSED';
  if (!driving || !gameState.track || !Array.isArray(gameState.racers) || !gameState.player) {
    return 'Drive first (Practice, Cedar Valley, or a local race), then BOT.';
  }

  let template = null;
  try {
    template = query ? resolveDebugBotTemplate(query) : pickRandomStandardTemplate();
  } catch (err) {
    return err && err.message ? err.message : String(err);
  }
  if (!template) return `Unknown template ${query}. BOT LIST shows them all.`;

  const startedRace = gameState.sessionMode === 'WORLD'
    || gameState.mode === 'RACING'
    || gameState.mode === 'PAUSED'
    || Boolean(gameState.player.startedRace);
  let slot = null;
  if (gameState.mode === 'COUNTDOWN' && typeof gameState.track.getStartGrid === 'function') {
    const grid = gameState.track.getStartGrid(gameState.racers.length + 1);
    slot = grid[grid.length - 1] || null;
  }
  const cup = gameState.currentMap && gameState.currentMap.cup ? getCupById(gameState.currentMap.cup) : null;
  try {
    const racer = spawnDebugBot({
      track: gameState.track,
      racers: gameState.racers,
      player: gameState.player,
      template,
      seed: (gameState.simState && gameState.simState.seed) || 1,
      startedRace,
      difficulty: (cup && cup.aiDifficulty) || 1,
      slot,
    });
    gameState.racers.push(racer);
    if (gameState.simState && Array.isArray(gameState.simState.racers) && gameState.simState.racers !== gameState.racers) {
      gameState.simState.racers.push(racer);
    }
    if (gameState.simState) {
      gameState.simState.includeAI = true;
      gameState.simState.sorted = [...gameState.racers];
    }
    const livery = debugBotLivery(racer);
    if (livery) applyCustomLivery(gameState.assets, livery.vehicleId, livery.color, livery.body);
    return `Added ${racer.id} ${template.name || template.id} [${template.id}]`;
  } catch (err) {
    return err && err.message ? err.message : String(err);
  }
}
let worldPoiLatch = null;
let masterMapDef = null;
let worldDriveBuild = null;
// Whose car the open world follows (see worldLeadRacer).
let worldLeadNum = 1;
// Player 2's open-world car (null until P2 picks one while leaving the garage).
let worldDriveP2Build = null;
// Integrity recorded on arrival at a track POI: { poiId, p1, p2, byBuild: { [buildId]: integrity } }.
// Contest/tournament races start at it; leaving the POI restores it. Cleared at Cedar Valley Garage.
let worldPoiIntegrity = null;
// Where the world cars were parked when a Time Trial started from a track POI (see captureWorldReturn).
let worldTimeTrialReturn = null;
let rfCategory = 'ALL';
let finishData = null;
let finishScreenSeq = 0;

// Modals state
let activeQuiz = null;
let activeQuizCallback = null;
let quizState = null; // View model for CanvasMenuUI
let quizReturnHomeAfterClose = false;
let quizChoiceIdx = 0;

let activeConfirm = null;
let gateAuthOpen = false;
let gateAuthIdx = 0;
let gateAuthError = '';
let gateAuthStatus = '';
let gateAuthBusy = false;
let confirmBtnIdx = 0;
let onlineModeModal = null;
let onlineModeIdx = 0;
let lastOnlineModalKind = 'tournament';
let practiceWeatherModal = null;
let practiceWeatherIdx = 0;
let practiceWeatherLtPendingBack = false;
let practiceCustomMapModal = null;
let practiceCustomMapIdx = 0;
let practiceCustomMapReqSeq = 0;
let lastOnlineMenuMode = 'ONLINE_SINGLE_MENU';
let onlineOpenLobbies = [];
let onlineLobbiesTimer = null;
let vehicleSelectModal = null;
let vehicleSelectIdx = 0;
const AUDIO_MODAL_CHANNELS = ['bgm', 'sfx', 'radio', 'engine'];
const SETTINGS_TAB_ORDER = ['audio', 'controls', 'general'];
let settingsModal = false;
let settingsTab = 'audio'; // 'audio' | 'controls' | 'general'
let settingsZone = 'tabs'; // 'tabs' | 'content'
let settingsContentIdx = 0;
let menuCursorLatched = false;
let sponsorModal = false;
let controlsTestMode = false;
const keys = new Set();

/** Ignore menu presses that were already held, or that arrive within this grace window. */
const MENU_INPUT_GRACE_MS = 500;
const menuInputGate = {
  surface: null,
  openedAt: 0,
  heldKeys: new Set(),
  heldPad1: null,
  heldPad2: null,
  heldNav1: null,
  heldNav2: null,
};

function isDrivingMode(mode = gameState.mode) {
  return mode === 'RACING' || mode === 'COUNTDOWN' || mode === 'RACE_LOADING';
}

function getActiveMenuSurface() {
  if (activeConfirm) return 'confirm';
  if (sponsorModal) return 'sponsor';
  if (dialogueOpen()) return 'dialogue';
  if (getPendingMorningReport()) return 'morning';
  if (settingsModal) return controlsTestMode ? 'settings:test' : `settings:${settingsTab}`;
  if (vehicleSelectModal) return 'vehicle-select';
  if (onlineModeModal) return 'online-mode';
  if (practiceCustomMapModal) return 'practice-custom-map';
  if (practiceWeatherModal) return 'practice-weather';
  if (quizState) return 'quiz';
  if (gateAuthOpen) return 'gate-auth';
  const m = gameState.mode;
  if (isDrivingMode(m)) return null;
  if (m === 'GARAGE_HUB') return `hub:${gameState.hubRoom || 'main'}`;
  if (m === 'INN_HUB') return 'inn';
  if (m === 'WORLD_STOP') {
    const poiId = gameState.worldStopPoi && gameState.worldStopPoi.id;
    return `world-stop:${poiId || 'unknown'}:${gameState.worldStopEvent || 'main'}`;
  }
  return m || null;
}

function snapshotPadButtons(pad) {
  if (!pad || !pad.connected) return null;
  const h = pad.held || {};
  return {
    a: Boolean(h.a),
    b: Boolean(h.b),
    x: Boolean(h.x),
    y: Boolean(h.y),
    lb: Boolean(h.lb),
    rb: Boolean(h.rb),
    lt: Boolean(h.lt),
    rt: Boolean(h.rt),
    start: Boolean(h.start),
    select: Boolean(h.select),
  };
}

function snapshotPadNav(pad) {
  if (!pad || !pad.connected) return null;
  const h = pad.held || {};
  const nav = pad.nav || {};
  return {
    up: Boolean(nav.up || h.dpadUp),
    down: Boolean(nav.down || h.dpadDown),
    left: Boolean(nav.left || h.dpadLeft),
    right: Boolean(nav.right || h.dpadRight),
  };
}

function blankMenuPadEdges(pad) {
  if (!pad) return pad;
  const zeroJp = {
    a: false, b: false, x: false, y: false,
    lb: false, rb: false, lt: false, rt: false,
    shiftUp: false, shiftDown: false,
    start: false, select: false,
    selectDrive: false, selectLight: false, selectHorn: false,
  };
  return {
    ...pad,
    justPressed: { ...zeroJp },
    faceJustPressed: pad.faceJustPressed ? { ...zeroJp } : null,
    nav: { up: false, down: false, left: false, right: false, axisX: 0 },
  };
}

function releaseClearedHoldMap(holdMap, pad) {
  if (!holdMap || !pad) return null;
  const h = pad.held || {};
  let any = false;
  const next = { ...holdMap };
  for (const key of Object.keys(next)) {
    if (!next[key]) continue;
    if (h[key]) {
      any = true;
    } else {
      next[key] = false;
    }
  }
  return any ? next : null;
}

function releaseClearedNavHold(navHold, pad) {
  if (!navHold || !pad) return null;
  const h = pad.held || {};
  const nav = pad.nav || {};
  const active = {
    up: Boolean(nav.up || h.dpadUp),
    down: Boolean(nav.down || h.dpadDown),
    left: Boolean(nav.left || h.dpadLeft),
    right: Boolean(nav.right || h.dpadRight),
  };
  const next = {
    up: Boolean(navHold.up && active.up),
    down: Boolean(navHold.down && active.down),
    left: Boolean(navHold.left && active.left),
    right: Boolean(navHold.right && active.right),
  };
  return (next.up || next.down || next.left || next.right) ? next : null;
}

function applyMenuInputGateToPad(pad, buttonHold, navHold) {
  if (!pad) return pad;
  if (isMenuInputInGrace()) return blankMenuPadEdges(pad);
  if (!buttonHold && !navHold) return pad;
  const jp = { ...(pad.justPressed || {}) };
  if (buttonHold) {
    for (const key of Object.keys(buttonHold)) {
      if (buttonHold[key] && jp[key]) jp[key] = false;
    }
  }
  const nav = { ...(pad.nav || {}), axisX: pad.nav ? pad.nav.axisX : 0 };
  if (navHold) {
    if (navHold.up) nav.up = false;
    if (navHold.down) nav.down = false;
    if (navHold.left) nav.left = false;
    if (navHold.right) nav.right = false;
  }
  const face = pad.faceJustPressed ? { ...pad.faceJustPressed } : null;
  if (face && buttonHold) {
    for (const key of Object.keys(buttonHold)) {
      if (buttonHold[key] && face[key]) face[key] = false;
    }
  }
  return { ...pad, justPressed: jp, faceJustPressed: face, nav };
}

function armMenuInputGate(surface) {
  menuInputGate.surface = surface;
  menuInputGate.openedAt = performance.now();
  menuInputGate.heldKeys = new Set(keys);
  menuInputGate.heldPad1 = snapshotPadButtons(latestPad);
  menuInputGate.heldPad2 = snapshotPadButtons(latestPad2);
  menuInputGate.heldNav1 = snapshotPadNav(latestPad);
  menuInputGate.heldNav2 = snapshotPadNav(latestPad2);
  if (typeof gamepadMapper !== 'undefined' && gamepadMapper && gamepadMapper.resetMenuNav) {
    gamepadMapper.resetMenuNav();
  }
}

function clearMenuInputGate() {
  menuInputGate.surface = null;
  menuInputGate.openedAt = 0;
  menuInputGate.heldKeys = new Set();
  menuInputGate.heldPad1 = null;
  menuInputGate.heldPad2 = null;
  menuInputGate.heldNav1 = null;
  menuInputGate.heldNav2 = null;
}

function mergePadButtonLatch(existing, pad) {
  const snap = snapshotPadButtons(pad);
  if (!snap) return existing;
  if (!existing) return snap;
  const merged = { ...existing };
  for (const key of Object.keys(snap)) {
    if (snap[key]) merged[key] = true;
  }
  return merged;
}

function mergePadNavLatch(existing, pad) {
  const snap = snapshotPadNav(pad);
  if (!snap) return existing;
  if (!existing) return snap;
  return {
    up: Boolean(existing.up || snap.up),
    down: Boolean(existing.down || snap.down),
    left: Boolean(existing.left || snap.left),
    right: Boolean(existing.right || snap.right),
  };
}

function syncMenuInputGate() {
  const surface = getActiveMenuSurface();
  if (!surface) {
    if (menuInputGate.surface) clearMenuInputGate();
    return;
  }
  if (surface !== menuInputGate.surface) {
    armMenuInputGate(surface);
    return;
  }
  // Anything pressed during the grace window must also be released before it can act.
  if (isMenuInputInGrace()) {
    for (const code of keys) menuInputGate.heldKeys.add(code);
    menuInputGate.heldPad1 = mergePadButtonLatch(menuInputGate.heldPad1, latestPad);
    menuInputGate.heldPad2 = mergePadButtonLatch(menuInputGate.heldPad2, latestPad2);
    menuInputGate.heldNav1 = mergePadNavLatch(menuInputGate.heldNav1, latestPad);
    menuInputGate.heldNav2 = mergePadNavLatch(menuInputGate.heldNav2, latestPad2);
  }
  // Drop latch entries once the player releases them.
  for (const code of [...menuInputGate.heldKeys]) {
    if (!keys.has(code)) menuInputGate.heldKeys.delete(code);
  }
  menuInputGate.heldPad1 = releaseClearedHoldMap(menuInputGate.heldPad1, latestPad);
  menuInputGate.heldPad2 = releaseClearedHoldMap(menuInputGate.heldPad2, latestPad2);
  menuInputGate.heldNav1 = releaseClearedNavHold(menuInputGate.heldNav1, latestPad);
  menuInputGate.heldNav2 = releaseClearedNavHold(menuInputGate.heldNav2, latestPad2);
}

function isMenuInputInGrace() {
  if (!menuInputGate.surface) return false;
  // The new menu is not on screen yet while the scene fade still shows the old picture.
  if (sceneFade.holding) return true;
  return (performance.now() - menuInputGate.openedAt) < MENU_INPUT_GRACE_MS;
}

function isMenuInputBlocked() {
  return sceneFade.holding || isMenuInputInGrace() || isP2Turn();
}

// ---------------------------------------------------------------------------
// Split-screen Player 2: join, pad ownership, turns, removal
// ---------------------------------------------------------------------------

/** True while a menu belongs to Player 2 (their pause, or their vehicle pick). */
function isP2Turn() {
  if (!gameState.player2Active) return false;
  // Settings are Player 1's even when opened from P2's pause.
  if (settingsModal) return false;
  // P2's pick with nothing to pick is Player 1's call (another car for P1, or remove P2).
  if (vehicleSelectModal) {
    return vehicleSelectModal.playerNum === 2 && vehicleSelectModal.entries.length > 0;
  }
  return gameState.mode === 'PAUSED' && gameState.pausedBy === 2;
}

const RACE_SESSION_MODES = new Set(['PRACTICE', 'TIME_TRIAL', 'TOURNAMENT', 'CONTEST', 'ONLINE']);

function canPlayer2JoinNow() {
  const m = gameState.mode;
  if (m === 'LOADING' || m === 'GATE' || m === 'RACE_LOADING') return false;
  if (String(m).startsWith('ONLINE')) return false;
  if (vehicleSelectModal || activeConfirm) return false;
  if (lastInputDevice === 'touch' || mobileInput.enabled) return false;
  if (gameState.tournament || gameState.contest || gameState.onlineTournament) return false;
  const inSession = m === 'RACING' || m === 'COUNTDOWN' || m === 'PAUSED' || m === 'FINISHED';
  if (inSession && RACE_SESSION_MODES.has(gameState.sessionMode)) return false;
  return true;
}

/**
 * Start on a controller that is not P1's joins Player 2:
 * P1 on a controller -> the second controller; P1 on keyboard holding Escape -> any controller.
 * Returns true when P2 joined this frame.
 */
function tryJoinPlayer2(rawPads) {
  if (gameState.player2Active || !rawPads) return false;
  let slot = null;
  if (lastInputDevice === 'gamepad') {
    if (rawPads.p2 && rawPads.p2.connected && rawPads.p2.justPressed.start) slot = 1;
  } else if (lastInputDevice === 'keyboard' && keys.has('Escape')) {
    if (rawPads.p1 && rawPads.p1.connected && rawPads.p1.justPressed.start) slot = 0;
    else if (rawPads.p2 && rawPads.p2.connected && rawPads.p2.justPressed.start) slot = 1;
  }
  if (slot == null) return false;
  if (!canPlayer2JoinNow()) {
    audio.playMenuError();
    return false;
  }
  audio.unlock();
  gameState.player2Active = true;
  gameState.player2BuildIdx = null;
  gameState.p2PadSlot = slot;
  audio.playMenuSuccess();
  if (gameState.sessionMode === 'WORLD' && !gameState.player2) {
    showWorldNotice('PLAYER 2 JOINED', 'P2 GETS A CAR AT THE GARAGE');
  }
  return true;
}

/** Short HUD banner (reuses the part-alert strip; no sound). */
function showWorldNotice(title, detail = '') {
  if (!Array.isArray(gameState.partBreakAlerts)) return;
  gameState.partBreakAlerts.unshift({ title, detail, timer: 4.5, maxTimer: 4.5 });
  if (gameState.partBreakAlerts.length > 3) gameState.partBreakAlerts.length = 3;
}

/** Route raw controller slots to players. P1 loses the pad P2 joined on. */
function remapPlayerPads(rawPads) {
  if (gameState.player2Active && gameState.p2PadSlot === 0) {
    return { ...rawPads, p1: makeEmptyPadState(), p2: rawPads.p1 };
  }
  return rawPads;
}

function p2RawPad(rawPads) {
  return gameState.p2PadSlot === 0 ? rawPads.p1 : rawPads.p2;
}

let p2PadWasConnected = false;
/** P2's controller unplugged: pause a race for P1, otherwise drop P2 (never mid tournament/contest). */
function handlePlayer2PadLoss(rawPads) {
  if (!gameState.player2Active) {
    p2PadWasConnected = false;
    return;
  }
  const connected = Boolean(p2RawPad(rawPads) && p2RawPad(rawPads).connected);
  if (connected) {
    p2PadWasConnected = true;
    return;
  }
  if (!p2PadWasConnected) return;
  p2PadWasConnected = false;
  const m = gameState.mode;
  if (m === 'RACING' || m === 'COUNTDOWN') {
    pauseRace(1);
    return;
  }
  if (gameState.tournament || gameState.contest) return;
  if (m === 'PAUSED' || m === 'FINISHED') return;
  clearPlayer2State();
}

function clearPlayer2State() {
  gameState.player2Active = false;
  gameState.player2BuildIdx = null;
  gameState.p2PadSlot = 1;
  gameState.worldStopP2HomeId = null;
  if (gameState.pausedBy === 2) gameState.pausedBy = 1;
  if (vehicleSelectModal && vehicleSelectModal.playerNum === 2) vehicleSelectModal = null;
  gamepad.stopRumble(0);
  gamepad.stopRumble(1);
}

/** Drop P2's car from the open world without restarting the drive. */
function removeWorldPlayer2Car() {
  const p2 = gameState.player2;
  if (p2 && Array.isArray(gameState.racers)) {
    const idx = gameState.racers.indexOf(p2);
    if (idx >= 0) gameState.racers.splice(idx, 1);
  }
  if (gameState.simState) {
    if (gameState.simState.racers && gameState.simState.racers !== gameState.racers) {
      const j = gameState.simState.racers.indexOf(p2);
      if (j >= 0) gameState.simState.racers.splice(j, 1);
    }
    gameState.simState.p2 = null;
    gameState.simState.player2Active = false;
  }
  gameState.player2 = null;
  worldDriveP2Build = null;
}

/**
 * Pause menu -> REMOVE PLAYER 2.
 * Tournament / Contest: ends it for both players (confirm first). TT / Practice: restart solo.
 * World: P2's car leaves in place.
 */
function requestRemovePlayer2() {
  if (!gameState.player2Active) return;
  const sm = gameState.sessionMode;
  if ((sm === 'TOURNAMENT' && gameState.tournament) || (sm === 'CONTEST' && gameState.contest)) {
    const what = sm === 'TOURNAMENT' ? 'TOURNAMENT' : 'CONTEST';
    openConfirmModal({
      badge: 'REMOVE PLAYER 2?',
      title: `END THIS ${what} FOR BOTH PLAYERS?`,
      desc: `Removing Player 2 fails both players and ends the ${what.toLowerCase()}. The entry fee is not refunded.`,
      confirmLabel: `END ${what}`,
      confirmVariant: 'danger',
      onConfirm: () => {
        clearPlayer2State();
        openMainMenu();
      },
    });
    return;
  }
  audio.playMenuBack();
  if (sm === 'WORLD') {
    removeWorldPlayer2Car();
    clearPlayer2State();
    resumeRace();
    return;
  }
  clearPlayer2State();
  if (sm === 'TIME_TRIAL' || sm === 'PRACTICE') {
    restartCurrentSession();
    return;
  }
  resumeRace();
}

function isMenuKeyBlocked(code) {
  if (!menuInputGate.surface) return false;
  if (isMenuInputInGrace()) return true;
  return menuInputGate.heldKeys.has(code);
}

function gateMenuPads(pads) {
  if (!menuInputGate.surface) return pads;
  return {
    ...pads,
    p1: applyMenuInputGateToPad(pads.p1, menuInputGate.heldPad1, menuInputGate.heldNav1),
    p2: applyMenuInputGateToPad(pads.p2, menuInputGate.heldPad2, menuInputGate.heldNav2),
  };
}
let lastInputDevice = 'keyboard'; // 'keyboard' | 'gamepad' | 'touch'
let swapABXY = false;
let oneHandedControls = false;
let rumbleEnabled = true;
// Chase-camera roll / look-into-turn / speed surge (General settings). Off = classic camera:
// fixed follow distance, only the boost pull-back + zoom.
const CAMERA_EFFECTS_STORAGE_KEY = 'fullsend.cameraEffects';
let cameraEffectsEnabled = loadCameraEffectsFromStorage();
// 4:3 mode (General settings): everything is drawn at 400x300. Kept on this device only, because it
// follows the screen, not the account.
const ASPECT_43_STORAGE_KEY = 'fullsend.aspect43';
let aspect43Enabled = loadAspect43FromStorage();
// Render-only body roll, suspension squash and tyre marks for every car.
const vehicleFx = new VehicleFx();
const poiMarkers = new PoiMarkers();
let mobileControlSettings = loadMobileSettingsFromStorage();
mobileInput.setSettings(mobileControlSettings);
mobileInput.applyTiltEnabledPreference(mobileControlSettings.tiltEnabled);
mobileInput.setSettingsChangedHandler(() => {
  mobileControlSettings = buildMobileSettingsPayload();
  persistControlSettings();
});
let controlsSettingsSaveError = '';
let garageInspectorLocked = false;
let controlsSettingsSaveQueue = Promise.resolve();
let displaySettingsSaveQueue = Promise.resolve();

function loadCameraEffectsFromStorage() {
  try {
    const raw = localStorage.getItem(CAMERA_EFFECTS_STORAGE_KEY);
    return raw === null ? true : raw !== '0';
  } catch {
    return true;
  }
}

function loadAspect43FromStorage() {
  try {
    return localStorage.getItem(ASPECT_43_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Size the canvases, HUD text and menus for the current aspect setting. */
function applyAspectMode() {
  setScreenMode43(aspect43Enabled);
  for (const c of [canvas, hudCanvas]) {
    if (c.width !== SCREEN_W) c.width = SCREEN_W;
    if (c.height !== SCREEN_H) c.height = SCREEN_H;
  }
  const hudCtx = hudCanvas.getContext('2d');
  hudCtx.imageSmoothingEnabled = false; // resizing a canvas resets it
  if (is43) installPixelText(hudCtx);
  else uninstallPixelText(hudCtx);
  menuUI.setMode43(is43);
  if (gameState.renderer && gameState.renderer.resize) gameState.renderer.resize();
}

function persistDisplaySettings() {
  try {
    localStorage.setItem(CAMERA_EFFECTS_STORAGE_KEY, cameraEffectsEnabled ? '1' : '0');
  } catch {
    // ignore quota / private mode
  }
  if (!isLoggedIn) return;
  const userId = currentUser.userId;
  displaySettingsSaveQueue = displaySettingsSaveQueue
    .catch((err) => {
      console.error('Failed to save display settings:', err);
    })
    .then(async () => {
      if (!isLoggedIn || currentUser.userId !== userId) return;
      const response = await fetch('/api/player/settings', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display: { cameraEffects: cameraEffectsEnabled } }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    });
}
let latestMobileSample = {
  throttle: 0,
  brake: 0,
  steer: 0,
  drift: false,
  boost: false,
  horn: false,
  pauseTap: false,
  tiltToggle: false,
  shiftUp: false,
  shiftDown: false,
  toggle4wd: false,
};
function moveLinear(idx, count, nav, wrap = true) {
  if (!nav || count <= 0) return 0;
  idx = Math.max(0, Math.min(count - 1, idx));
  const prev = Boolean(nav.left || nav.up);
  const next = Boolean(nav.down || nav.right);
  if (!prev && !next) return idx;
  const dir = next && !prev ? 1 : -1;
  if (wrap) return (idx + dir + count) % count;
  return Math.max(0, Math.min(count - 1, idx + dir));
}

function moveGrid(idx, count, cols, nav) {
  if (!nav || count <= 0 || cols <= 0) return 0;
  idx = Math.max(0, Math.min(count - 1, idx));
  const col = idx % cols;
  if (nav.left) return col > 0 ? idx - 1 : idx;
  if (nav.right) return (col < cols - 1 && idx + 1 < count) ? idx + 1 : idx;
  if (nav.up) return idx - cols >= 0 ? idx - cols : idx;
  if (nav.down) return idx + cols < count ? idx + cols : idx;
  return idx;
}

function handleLedgerNav(nav, jp) {
  const chipCount = getLedgerChipCount();
  const rowCount = getLedgerRowCount();
  if (menuNav.ledgerZone === 'LIST' && rowCount > 0) {
    const idx = Math.max(0, Math.min(rowCount - 1, menuNav.ledgerRowIdx || 0));
    if (nav.left || (nav.up && idx === 0)) {
      menuNav.ledgerZone = 'FILTERS';
      audio.playMenuMove();
    } else if (nav.up || nav.down) {
      const next = moveLinear(idx, rowCount, nav, false);
      if (next !== idx) {
        menuNav.ledgerRowIdx = next;
        audio.playMenuMove();
      }
    }
    if (jp.b) handleMenuBack();
    return;
  }
  menuNav.ledgerZone = 'FILTERS';
  const idx = Math.max(0, Math.min(chipCount - 1, menuNav.ledgerChipIdx || 0));
  // Right off the last chip (or down) moves into the line-item list.
  const enterList = (nav.right && idx === chipCount - 1) || nav.down;
  if (enterList) {
    if (rowCount > 0) {
      menuNav.ledgerZone = 'LIST';
      menuNav.ledgerRowIdx = Math.max(0, Math.min(rowCount - 1, menuNav.ledgerRowIdx || 0));
      audio.playMenuMove();
    }
  } else if (nav.left || nav.right) {
    const next = moveLinear(idx, chipCount, nav, false);
    if (next !== idx) {
      menuNav.ledgerChipIdx = next;
      audio.playMenuMove();
    }
  }
  if (jp.a) {
    audio.playMenuSelect();
    toggleLedgerChip(menuNav.ledgerChipIdx);
  } else if (jp.b) {
    handleMenuBack();
  }
}

function handleTrophyRoomNav(nav, jp) {
  const rowCount = getTrophyRoomRowCount();
  if (rowCount > 0 && (nav.up || nav.down)) {
    const idx = Math.max(0, Math.min(rowCount - 1, menuNav.trophyRowIdx || 0));
    const next = moveLinear(idx, rowCount, nav, false);
    if (next !== idx) {
      menuNav.trophyRowIdx = next;
      audio.playMenuMove();
    }
  }
  if (jp.b) handleMenuBack();
}

function stepRow(idx, count, nav, wrap = true) {
  if (!nav) return { idx, leave: null };
  if (nav.up) return { idx, leave: 'prev' };
  if (nav.down) return { idx, leave: 'next' };
  if (nav.left || nav.right) return { idx: moveLinear(idx, count, nav, wrap), leave: null };
  return { idx, leave: null };
}

function stepColumn(idx, count, nav) {
  if (!nav || count <= 0) return { idx: 0, leave: null };
  idx = Math.max(0, Math.min(count - 1, idx));
  if (nav.up && idx <= 0) return { idx: 0, leave: 'prev' };
  if (nav.down && idx >= count - 1) return { idx, leave: 'next' };
  if (nav.left || nav.right || nav.up || nav.down) {
    return { idx: moveLinear(idx, count, nav, false), leave: null };
  }
  return { idx, leave: null };
}

function moveBuildIdx(idx, nav) {
  const top = idx <= 1;
  const col = top ? idx : idx - 2;
  if (nav.left) {
    if (top) return 0;
    return Math.max(2, idx - 1);
  }
  if (nav.right) {
    if (top) return 1;
    return Math.min(4, idx + 1);
  }
  if (nav.up) {
    if (top) return idx;
    return col === 0 ? 0 : 1;
  }
  if (nav.down) {
    if (!top) return idx;
    return idx === 0 ? 2 : 3;
  }
  return idx;
}

function arrowNav(e) {
  const left = e.code === 'ArrowLeft' || e.code === 'KeyA';
  const right = e.code === 'ArrowRight' || e.code === 'KeyD';
  const up = e.code === 'ArrowUp' || e.code === 'KeyW';
  const down = e.code === 'ArrowDown' || e.code === 'KeyS';
  if (!left && !right && !up && !down) return null;
  return { left, right, up, down };
}

function settingsTabIndex() {
  const i = SETTINGS_TAB_ORDER.indexOf(settingsTab);
  return i < 0 ? 0 : i;
}

function controlsOptionIds() {
  const ids = lastInputDevice === 'touch' ? [] : ['controls-test-btn'];
  if (lastInputDevice === 'gamepad') {
    ids.push('controls-swap-btn', 'controls-onehanded-btn', 'controls-rumble-btn');
  } else if (lastInputDevice === 'touch') {
    ids.push(
      'mobile-calibrate-btn',
      'mobile-tilt-toggle-btn',
      'mobile-invert-steer-btn',
      'mobile-invert-pitch-btn',
      'mobile-reset-btn',
    );
  }
  return ids;
}

const GENERAL_SETTINGS_IDS = ['settings-camera-effects-btn', 'settings-aspect43-btn', 'career-reset-btn'];

function settingsContentCount() {
  if (settingsTab === 'controls') return controlsOptionIds().length;
  if (settingsTab === 'general') return GENERAL_SETTINGS_IDS.length;
  return 7;
}

function focusSettingsTabs() {
  settingsZone = 'tabs';
}

function enterSettingsContent() {
  if (settingsContentCount() <= 0) return;
  settingsZone = 'content';
  settingsContentIdx = 0;
}

function settingsFocusId() {
  if (settingsZone !== 'content') {
    return `settings-tab-${SETTINGS_TAB_ORDER[settingsTabIndex()]}`;
  }
  const n = settingsContentCount();
  settingsContentIdx = Math.max(0, Math.min(n - 1, settingsContentIdx));
  if (settingsTab === 'controls') return controlsOptionIds()[settingsContentIdx];
  if (settingsTab === 'general') {
    return GENERAL_SETTINGS_IDS[settingsContentIdx];
  }
  if (settingsContentIdx < 4) return `audio-row-${settingsContentIdx}`;
  if (settingsContentIdx === 4) return 'audio-mute-btn';
  if (settingsContentIdx === 5) return 'audio-restart-btn';
  return 'audio-reset-btn';
}

function moveAudioContent(nav) {
  const idx = settingsContentIdx;
  const onVol = idx < 4;
  const onMute = idx === 4;
  const onAct = idx >= 5;
  if (onVol && (nav.left || nav.right)) {
    uiActions.adjustAudioVolume(AUDIO_MODAL_CHANNELS[idx], nav.left ? -0.05 : 0.05);
    return true;
  }
  if (onAct && (nav.left || nav.right)) {
    settingsContentIdx = idx === 5 ? 6 : 5;
    return true;
  }
  if (nav.up) {
    if (onVol && idx === 0) focusSettingsTabs();
    else if (onAct) settingsContentIdx = 4;
    else settingsContentIdx = idx - 1;
    return true;
  }
  if (nav.down) {
    if (onAct) return false;
    settingsContentIdx = idx + 1;
    return true;
  }
  if (onMute && nav.left) {
    settingsContentIdx = 3;
    return true;
  }
  if (onMute && nav.right) {
    settingsContentIdx = 5;
    return true;
  }
  return false;
}

function moveGeneralContent(nav) {
  const prev = Boolean(nav.up || nav.left);
  const next = Boolean(nav.down || nav.right);
  if (prev) {
    if (settingsContentIdx <= 0) focusSettingsTabs();
    else settingsContentIdx -= 1;
    return true;
  }
  if (next) {
    if (settingsContentIdx < settingsContentCount() - 1) settingsContentIdx += 1;
    return true;
  }
  return false;
}

function moveControlsContent(nav) {
  const n = controlsOptionIds().length;
  if (nav.up) {
    focusSettingsTabs();
    return true;
  }
  if (nav.left) {
    if (settingsContentIdx > 0) settingsContentIdx -= 1;
    return true;
  }
  if (nav.right || nav.down) {
    if (settingsContentIdx < n - 1) settingsContentIdx += 1;
    return true;
  }
  return false;
}

function moveSettingsNav(nav) {
  if (!nav) return false;
  if (settingsZone !== 'content') {
    const tabIdx = settingsTabIndex();
    if (nav.left) {
      setSettingsTab(SETTINGS_TAB_ORDER[(tabIdx + SETTINGS_TAB_ORDER.length - 1) % SETTINGS_TAB_ORDER.length]);
      settingsZone = 'tabs';
      return true;
    }
    if (nav.right) {
      setSettingsTab(SETTINGS_TAB_ORDER[(tabIdx + 1) % SETTINGS_TAB_ORDER.length]);
      settingsZone = 'tabs';
      return true;
    }
    if (nav.down) {
      enterSettingsContent();
      return true;
    }
    return false;
  }
  if (settingsTab === 'general') return moveGeneralContent(nav);
  if (settingsTab === 'controls') return moveControlsContent(nav);
  return moveAudioContent(nav);
}

function activateSettingsFocus() {
  if (settingsZone !== 'content') {
    enterSettingsContent();
    audio.playMenuSelect();
    return;
  }
  if (settingsTab === 'controls') {
    const id = controlsOptionIds()[settingsContentIdx];
    if (id === 'controls-test-btn') uiActions.toggleControlsTest();
    else if (id === 'controls-swap-btn') uiActions.toggleABXYSwap();
    else if (id === 'controls-onehanded-btn') uiActions.toggleOneHandedControls();
    else if (id === 'controls-rumble-btn') uiActions.toggleRumble();
    else if (id === 'mobile-calibrate-btn') uiActions.calibrateMobileTilt();
    else if (id === 'mobile-tilt-toggle-btn') uiActions.toggleMobileTiltPreview();
    else if (id === 'mobile-invert-steer-btn') uiActions.toggleMobileTiltInvert('steer');
    else if (id === 'mobile-invert-pitch-btn') uiActions.toggleMobileTiltInvert('pitch');
    else if (id === 'mobile-reset-btn') uiActions.resetMobileControls();
    return;
  }
  if (settingsTab === 'general') {
    if (settingsContentIdx === 0) uiActions.toggleCameraEffects();
    else if (settingsContentIdx === 1) uiActions.toggleAspect43();
    else uiActions.resetCareer();
    return;
  }
  if (settingsContentIdx === 4) uiActions.toggleMute();
  else if (settingsContentIdx === 5) uiActions.restartAudio();
  else if (settingsContentIdx === 6) uiActions.resetAudioVolumes();
}

function applySettingsNav(nav) {
  const prev = settingsFocusId();
  if (!moveSettingsNav(nav)) return;
  if (settingsFocusId() !== prev) audio.playMenuMove();
}

function syncControlsTiltListening() {
  const wantTiltPreview = settingsModal && settingsTab === 'controls' && lastInputDevice === 'touch';
  if (wantTiltPreview) {
    if (typeof DeviceOrientationEvent === 'undefined' ||
        typeof DeviceOrientationEvent.requestPermission !== 'function') {
      mobileInput.startOrientationListening();
    } else if (mobileInput.tiltPermission === 'granted') {
      mobileInput.startOrientationListening();
    }
    return;
  }
  if (!mobileInput.isTiltEnabled()) mobileInput.stopOrientationListening();
}

function openSettingsModal(tab = 'audio') {
  const nextTab = (tab === 'controls' || tab === 'general') ? tab : 'audio';
  settingsModal = true;
  settingsTab = nextTab;
  settingsZone = 'tabs';
  settingsContentIdx = 0;
  controlsTestMode = false;
  audio.setAudioPreviewActive(nextTab === 'audio');
  if (nextTab === 'controls') syncControlsTiltListening();
  else if (!mobileInput.isTiltEnabled()) mobileInput.stopOrientationListening();
}

function closeSettingsModal() {
  settingsModal = false;
  controlsTestMode = false;
  audio.setAudioPreviewActive(false);
  if (!mobileInput.isTiltEnabled()) mobileInput.stopOrientationListening();
}

function setSettingsTab(tab) {
  const nextTab = (tab === 'controls' || tab === 'general') ? tab : 'audio';
  if (!settingsModal) {
    openSettingsModal(nextTab);
    return;
  }
  if (settingsTab === 'controls' && nextTab !== 'controls') {
    controlsTestMode = false;
    mobileControlSettings = buildMobileSettingsPayload();
    if (!mobileInput.isTiltEnabled()) mobileInput.stopOrientationListening();
  }
  settingsTab = nextTab;
  settingsZone = 'tabs';
  settingsContentIdx = 0;
  audio.setAudioPreviewActive(nextTab === 'audio');
  if (nextTab === 'controls') syncControlsTiltListening();
}

/** @deprecated Use openSettingsModal('audio') */
function openAudioSettingsModal() {
  openSettingsModal('audio');
}

/** @deprecated Use closeSettingsModal() */
function closeAudioSettingsModal() {
  closeSettingsModal();
}

function maybeShowSponsorModal() {
  const career = playerStore.getCareer();
  if (!career.sponsorSeen && currentUser && currentUser.isLoggedIn) {
    sponsorModal = true;
  }
}

// Morning Report: one modal per event when a new day starts at the career home (Inn after the first day).
let morningIdx = 0;

function isCareerHomeMode(mode = gameState.mode) {
  return mode === 'GARAGE_HUB' || mode === 'INN_HUB';
}

function getPendingMorningReport() {
  if (!isLoggedIn || !isCareerHomeMode()) return null;
  if (sponsorModal || activeConfirm || settingsModal) return null;
  const report = playerStore.getCareer().morningReport;
  if (!report || !Array.isArray(report.events) || report.events.length === 0) return null;
  if (morningIdx >= report.events.length) morningIdx = 0;
  return report;
}

function getPendingGazette() {
  if (!isLoggedIn) return null;
  if (sponsorModal || activeConfirm || settingsModal || getPendingMorningReport()) return null;
  const paper = playerStore.getCareer().gazette;
  if (!paper || !paper.body) return null;
  return paper;
}

let gazetteReturnMode = 'GARAGE_HUB';

function maybeOpenGazette() {
  if (dialogueOpen()) return;
  if (!getPendingGazette()) return;
  if (!isCareerHomeMode() && gameState.mode !== 'GAZETTE') return;
  if (gameState.mode === 'GAZETTE') return;
  gazetteReturnMode = isCareerHomeMode() ? gameState.mode : gazetteReturnMode;
  gameState.mode = 'GAZETTE';
  gameState.gazetteView = { page: 0, slide: null, pageCount: 1, flow: null };
  syncUICanvasVisibility();
}

const GAZETTE_SLIDE_MS = 300;

function closeGazette() {
  gameState.gazetteView = null;
  gameState.mode = gazetteReturnMode === 'INN_HUB' ? 'INN_HUB' : 'GARAGE_HUB';
  playerStore.ackGazette().then(() => {
    maybeOpenGazette();
  }).catch((err) => {
    console.error('Failed to ack gazette:', err);
  });
  syncUICanvasVisibility();
}

function gazetteShiftPage(dir) {
  const view = gameState.gazetteView;
  if (!view || gameState.mode !== 'GAZETTE') return false;
  const pageCount = Math.max(1, Number(view.pageCount) || 1);
  const next = view.page + (dir < 0 ? -1 : 1);
  if (next < 0 || next >= pageCount) return false;
  if (next === view.page) return false;
  view.slide = { page: view.page, dir: dir < 0 ? -1 : 1, startAt: performance.now() };
  view.page = next;
  audio.playMenuMove();
  return true;
}

function gazetteSwipe(dir) {
  if (dir === 'left') gazetteShiftPage(1);
  else if (dir === 'right') gazetteShiftPage(-1);
}

function handleGazetteNav(nav, jp) {
  if (jp.b) {
    audio.playMenuBack();
    closeGazette();
    return;
  }
  if (nav.left) gazetteShiftPage(-1);
  else if (nav.right) gazetteShiftPage(1);
}

function buildGazetteView() {
  const paper = getPendingGazette();
  const view = gameState.gazetteView;
  if (!paper || !view || gameState.mode !== 'GAZETTE') return null;
  if (view.slide) {
    const t = (performance.now() - view.slide.startAt) / GAZETTE_SLIDE_MS;
    if (t >= 1) view.slide = null;
    else view.slide = { page: view.slide.page, dir: view.slide.dir, startAt: view.slide.startAt, t: Math.max(0, t) };
  }
  const pageCount = Math.max(1, Number(view.pageCount) || 1);
  view.paper = paper;
  view.page = view.page || 0;
  view.canPrev = view.page > 0;
  view.canNext = view.page < pageCount - 1;
  view.pageCount = pageCount;
  return view;
}

function advanceMorningModal() {
  const report = getPendingMorningReport();
  if (!report) return;
  audio.playMenuSelect();
  if (morningIdx < report.events.length - 1) {
    morningIdx += 1;
    return;
  }
  morningIdx = 0;
  playerStore.ackMorningReport().then(() => {
    maybeOpenGazette();
  }).catch((err) => {
    console.error('Failed to ack morning report:', err);
  });
}

function buildMorningModalView() {
  const report = getPendingMorningReport();
  if (!report) return null;
  return {
    event: report.events[morningIdx],
    index: morningIdx,
    total: report.events.length,
    dateLabel: formatCareerDate(report),
  };
}

async function ackSponsorModal() {
  sponsorModal = false;
  try {
    await playerStore.ackSponsor();
  } catch (err) {
    console.error('Failed to ack sponsor modal:', err);
  }
}

function formatShipmentArriveLabel(shipment) {
  if (!shipment) return '';
  const mon = MONTH_NAMES[shipment.arriveMonth] || '???';
  return `${mon} ${shipment.arriveDay} · 12PM`;
}

async function advanceCareerDayFromUi() {
  try {
    const res = await playerStore.advanceDay();
    garage.syncUI();
    // Sales, deliveries, and today's schedule show in the Morning Report modals.
    notices.garage = (res?.softLocked || res?.career?.softLocked)
      ? 'Your sponsor sold the garage. Career locked — reset in Settings.'
      : 'A new day begins.';
    morningIdx = 0;
    // The damage was saved when the car pulled up at the Inn.
    if (gameState.sessionMode === 'WORLD') teardownWorldToHub();
    openCareerHome();
  } catch (err) {
    notices.garage = err.message || 'Could not advance day.';
  }
}

function openControlsModal() {
  openSettingsModal('controls');
}

function closeControlsModal() {
  if (settingsModal && settingsTab === 'controls' && controlsTestMode) {
    controlsTestMode = false;
    return;
  }
  closeSettingsModal();
}

function resetControlSettings({ resetMobile = true } = {}) {
  swapABXY = false;
  oneHandedControls = false;
  rumbleEnabled = true;
  if (resetMobile) {
    mobileControlSettings = sanitizeMobileSettings(MOBILE_DEFAULTS);
    mobileInput.setSettings(mobileControlSettings);
    mobileInput.applyTiltEnabledPreference(false);
    saveMobileSettingsToStorage(mobileControlSettings);
  }
  controlsSettingsSaveError = '';
}

function buildMobileSettingsPayload() {
  const mobile = sanitizeMobileSettings(mobileInput.getSettings());
  mobile.tiltEnabled = Boolean(mobileInput.tiltMode || mobile.tiltEnabled);
  mobileControlSettings = mobile;
  return mobile;
}

function persistControlSettings() {
  const mobile = buildMobileSettingsPayload();
  saveMobileSettingsToStorage(mobile);
  if (!isLoggedIn) return;
  const userId = currentUser.userId;
  controlsSettingsSaveError = '';
  controlsSettingsSaveQueue = controlsSettingsSaveQueue
    .catch((err) => {
      console.error('Failed to save control settings:', err);
    })
    .then(async () => {
      if (!isLoggedIn || currentUser.userId !== userId) return;
      // Snapshot at send time so queued slider updates always write the latest values.
      const controls = {
        swapABXY,
        oneHandedControls,
        rumbleEnabled,
        mobile: buildMobileSettingsPayload(),
      };
      const response = await fetch('/api/player/settings', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ controls }),
      });
      if (!response.ok) {
        let data = null;
        try {
          data = await response.json();
        } catch {
          data = null;
        }
        throw new Error((data && data.error) || `HTTP ${response.status}`);
      }
    })
    .catch((err) => {
      console.error('Failed to save control settings:', err);
      if (isLoggedIn && currentUser.userId === userId) {
        controlsSettingsSaveError = 'CONTROL SETTINGS NOT SAVED';
      }
    });
}

const garage = new GarageController(playerStore, {
  onBuildChange: (info) => {
    if (gameState.assets && info) {
      applyPlayerLivery(gameState.assets, info.color, info.stats.body);
      applyPlayer2Livery(gameState.assets, getPlayer2Color(info.color), info.stats.body);
    }
  },
  onNotice: (msg) => {
    notices.garage = msg || '';
  },
  onRequestSkillCheck: (opts) => openSkillCheckQuiz(opts),
  onReturnToParts: () => {
    garageInspectorLocked = false;
    menuNav.garageZone = 'RADIAL';
    menuUI.resetScroll('garageInspector');
  },
});

const menuUICallbacks = {
  onAnyPointer: (e) => {
    audio.unlock();
    // Finger / pen on the menu canvas counts as the touch control scheme.
    if (e && (e.pointerType === 'touch' || e.pointerType === 'pen')) {
      const switched = lastInputDevice !== 'touch';
      lastInputDevice = 'touch';
      if (switched && settingsModal && settingsTab === 'controls') syncControlsTiltListening();
    }
  },
  isMenuInputBlocked: () => isMenuInputBlocked(),
  onAnyClick: (hitId) => {
    if (!hitId || (!hitId.startsWith('garage-node-') && !hitId.startsWith('garage-insp-'))) {
      garageInspectorLocked = false;
    }
  },
  onRightClick: () => handleMenuBack(),
  onHoverSound: () => audio.playMenuMove(),
  onErrorSound: () => audio.playMenuError(),
  onBuildNameCommit: (newName) => {
    garage.setActiveBuildName(newName);
  },
};
const menuUI = new MenuUIRouter({
  standard: new CanvasMenuUI(uiCanvas, menuUICallbacks),
  small: new CanvasMenuUI43(uiCanvas43, menuUICallbacks),
  viewport: viewportEl,
});
applyAspectMode();

const viewportManager = new ViewportManager({
  app: document.getElementById('app'),
  viewport: viewportEl,
  gameCanvas: canvas,
  hudCanvas,
  getUICanvas: () => menuUI.filledCanvas,
  getMenuUI: () => menuUI,
  getRenderer: () => gameState.renderer,
});

mobileInput.bind(viewportEl);
mobileInput.setContextProvider(() => ({
  player: gameState.player,
  camera: gameState.camera,
}));

const onlineClient = new OnlineClient({
  onPartBroken: (events, racerId) => {
    const playerNum = gameState.player2Active && racerId === 'P2' ? 2 : 1;
    for (const ev of events) {
      pushPartBreakAlert(playerNum, ev);
    }
  },
  onPlayerStateSync: (player, brokenParts) => {
    if (player) {
      playerStore.applyServerState(player);
      garage.syncUI();
    }
    if (activeRaceSession && Array.isArray(brokenParts) && brokenParts.length > 0) {
      activeRaceSession.brokenParts = brokenParts;
    }
  },
  onMatchStart: (msg) => {
    if (msg.authorityMode === 'private') {
      if (activeRaceSession) activeRaceSession.liveAuthority = true;
      gameState.countdownTimer = msg.countdownTimer ?? 3;
      onlineClient.startInputPump(
        readOnlineInput,
        gameState.player2Active ? readOnlinePlayer2Input : null
      );
      finishRaceLoading();
    } else {
      beginRaceLoading('LOADING ONLINE RACE', 0.18);
      startOnlineMatch(msg).catch((err) => {
        console.error('Failed to load online race:', err);
        cancelRaceLoading();
        audio.playMenuError();
      });
    }
  },
  onPlayerDisconnected: (racerId) => {
    handleOnlinePlayerDisconnected(racerId);
  },
  onRoundHumansDone: (msg) => {
    // All humans have finished/DNF'd a tournament round while AI are still racing live.
    // Open Tournament Screen 1 immediately with NEXT wired to fast-forward the official AI result.
    if (activeRaceSession && typeof activeRaceSession.onLiveSettled === 'function') return;
    if (gameState.sessionMode === 'TOURNAMENT' && gameState.tournament) {
      const t = gameState.tournament;
      const cup = t.cup || getCupById(t.cupId);
      const racerById = racerLookup(gameState.racers);
      const liveRows = (msg.liveStandings || []).map((r) => {
        const isP1Row = r.playerNum === 1 || r.id === 'P1';
        const isP2Row = r.playerNum === 2 || r.id === 'P2';
        const tag = !gameState.player2Active && isP1Row ? ' (YOU)' : '';
        const rightTxt = r.exploded
          ? `DNF (${getDnfShortLabel(r.dnfReason)})`
          : (r.finished && r.finishTime != null ? `${formatTime(r.finishTime)} | +${r.roundPoints || 0} PTS` : 'RACING...');
        return {
          left: `${ordinal(r.rank)}  ${r.name || r.id}${tag}`,
          right: rightTxt,
          rowClass: isP2Row ? 'player2-row' : (isP1Row ? 'player-row' : ''),
          ...standingsRowLook(r, racerById.get(r.id)),
        };
      });
      const p1Row = (msg.liveStandings || []).find((r) => r.playerNum === 1 || r.id === 'P1');
      const rankTitle = p1Row && p1Row.exploded
        ? `${getDnfBannerText(p1Row.dnfReason)} (0 PTS)`
        : (p1Row ? `${ordinal(p1Row.rank)} PLACE! (+${p1Row.roundPoints || 0} PTS)` : 'FINISH');
      if (activeRaceSession) activeRaceSession.awaitingFastForward = true;
      finishData = {
        _step: 'race',
        _liveRaceWait: true,
        badge: `${cup ? cup.shortName : 'TOURNAMENT'} • RD ${t.round + 1}/${t.totalRounds} • RACE RESULTS`,
        rankTitle,
        subtitle: `${gameState.currentMap ? gameState.currentMap.name : ''}  •  Press NEXT to finish remaining AI & view Tournament Standings`,
        rows: liveRows,
        buttons: [
          {
            label: 'NEXT',
            variant: 'active',
            onClick: () => {
              if (activeRaceSession) activeRaceSession.autoOpenStandings = true;
              if (finishData) {
                finishData.subtitle = 'Footage being reviewed by the judges...';
                finishData.buttons = [{ label: 'FINISHING...', variant: 'secondary', disabled: true, onClick: null }];
              }
              resumeLiveJudgesReview();
              onlineClient.sendFastForwardRound();
            },
          },
        ],
      };
      gameState.mode = 'FINISHED';
      menuNav.finishIdx = 0;
      menuNav.finishRow = 0;
      audio.silenceEngines(0.08);
      syncUICanvasVisibility();
    } else if (gameState.sessionMode === 'ONLINE' && msg.mode === 'tournament') {
      const liveRows = (msg.liveStandings || []).map((r) => {
        const isMe = r.id === onlineClient.yourRacerId;
        const tag = isMe ? ' (YOU)' : (r.isHuman ? '' : ' [BOT]');
        const rightTxt = r.exploded
          ? `DNF (${getDnfShortLabel(r.dnfReason)})`
          : (r.finished && r.finishTime != null ? `${formatTime(r.finishTime)} | +${r.roundPoints || 0} PTS` : 'RACING...');
        return {
          left: `${ordinal(r.rank)}  ${r.displayName || r.id}${tag}`,
          right: rightTxt,
          rowClass: isMe ? 'player-row' : (r.isHuman ? 'player2-row' : ''),
          body: r.body || 'suv',
          color: r.color || [180, 200, 230],
        };
      });
      finishData = {
        _step: 'race',
        _liveRaceWait: true,
        badge: `ONLINE TOURNAMENT • RD ${(msg.round || 0) + 1} • RACE RESULTS`,
        rankTitle: 'ALL HUMANS FINISHED',
        subtitle: 'Press NEXT to fast-forward remaining AI for official standings',
        rows: liveRows,
        buttons: [
          {
            label: 'NEXT',
            variant: 'active',
            onClick: () => {
              if (finishData) {
                finishData.subtitle = 'Footage being reviewed by the judges...';
                finishData.buttons = [{ label: 'FINISHING...', variant: 'secondary', disabled: true, onClick: null }];
              }
              resumeLiveJudgesReview();
              onlineClient.sendFastForwardRound();
            },
          },
        ],
      };
      gameState.mode = 'FINISHED';
      menuNav.finishIdx = 0;
      menuNav.finishRow = 0;
      audio.silenceEngines(0.08);
      syncUICanvasVisibility();
    }
  },
  onRoundFinished: (msg) => {
    showOnlineRoundFinished(msg);
  },
  onMatchFinished: (msg) => {
    showOnlineFinishScreen(msg);
  },
  onRaceFinished: async (msg) => {
    if (!activeRaceSession || !activeRaceSession.liveAuthority) return;
    const liveRaceId = activeRaceSession.raceId
      || activeRaceSession.contestId
      || activeRaceSession.tournamentId;
    if (!liveRaceId) return;
    let receipt = null;
    if (msg.settlementStatus === 'SETTLED' && msg.receiptId) {
      if (msg.result && msg.result.verified) {
        receipt = msg.result;
      }
      try {
        const resp = await fetch(`/api/races/${encodeURIComponent(liveRaceId)}/rounds/${encodeURIComponent(activeRaceSession.round || msg.round || 0)}/result`, {
          credentials: 'same-origin',
        });
        if (resp.ok) {
          receipt = await resp.json();
        }
      } catch (err) {
        if (!receipt) {
          console.error('Failed to retrieve live race receipt:', err);
          activeRaceSession.liveError = 'SAVE_RETRYABLE_ERROR';
        }
      }
      if (receipt) {
        if (receipt.player) {
          playerStore.applyServerState(receipt.player);
          garage.syncUI();
        }
        activeRaceSession.settled = true;
        activeRaceSession.liveReceipt = receipt;
        activeRaceSession.liveTerminal = msg.terminal || null;
        activeRaceSession.liveError = null;
        if (gameState.sessionMode === 'TOURNAMENT' && gameState.tournament) {
          const t = gameState.tournament;
          if (Array.isArray(receipt.champTable)) {
            t.standings = new Map(receipt.champTable.map((e) => [e.id, { ...e }]));
          }
          if (receipt.nextDescriptor) t.nextDescriptor = receipt.nextDescriptor;
          if (receipt.nextSeed != null) t.seed = receipt.nextSeed;
          if (receipt.nextIsRain != null) t.isRain = Boolean(receipt.nextIsRain);
          noteTournamentPitStop(t, receipt);
        }
        if (gameState.sessionMode === 'TIME_TRIAL' && Array.isArray(receipt.board) && gameState.currentMap) {
          leaderboards.setBoardFromServer(
            gameState.currentMap.id,
            receipt.board,
            receipt.weather || gameState.weather
          );
        }
      }
    } else if (msg.settlementStatus === 'REJECTED') {
      activeRaceSession.liveRejected = true;
      activeRaceSession.liveError = msg.result?.error || 'Race result withheld by anti-cheat audit.';
    } else if (msg.settlementStatus === 'SAVE_RETRYABLE_ERROR') {
      activeRaceSession.liveError = msg.result?.error || 'Live terminal result could not be persisted.';
    }
    if (typeof activeRaceSession.onLiveSettled === 'function') {
      // LEAVE (Time Trial) or QUIT TOURNAMENT is waiting on this result and moves on itself.
      activeRaceSession.onLiveSettled(receipt);
      return;
    }
    gameState.mode = 'FINISHED';
    syncUICanvasVisibility();
    await showFinishScreen(gameState.racers);
  },
  onPrivateJoinError: async (err) => {
    cancelRaceLoading(true);
    const sess = activeRaceSession;
    if (sess && sess.mode === 'CONTEST') {
      await cancelFailedPaidRace('CONTEST', sess.contestId);
    } else if (sess && sess.mode === 'TOURNAMENT') {
      await cancelFailedPaidRace('TOURNAMENT', sess.tournamentId, sess.round || 0);
    }
    // Stale page after an update: the entry fee was refunded above; fetch the new code.
    if (reloadOnCompatMismatch(err)) return;
    audio.playMenuError();
  },
  onDisconnect: () => {
    if (gameState.mode === 'RACE_LOADING' && raceLoadingAwaitingServerSync) {
      const sess = activeRaceSession;
      if (sess?.mode === 'CONTEST') {
        cancelFailedPaidRace('CONTEST', sess.contestId, 0);
      } else if (sess?.mode === 'TOURNAMENT') {
        cancelFailedPaidRace('TOURNAMENT', sess.tournamentId, sess.round || 0);
      }
      cancelRaceLoading(true);
      audio.playMenuError();
      return;
    }
    if (gameState.sessionMode === 'ONLINE' && (gameState.mode === 'COUNTDOWN' || gameState.mode === 'RACING' || gameState.mode === 'PAUSED')) {
      openMainMenu();
    } else if (activeRaceSession && activeRaceSession.liveAuthority && !activeRaceSession.settled
      && onlineClient.latestPhase !== 'FINISHED') {
      // The race ran on the server and can't be rejoined: wait for the server, then leave the race.
      const sess = activeRaceSession;
      serverLink.request(() => playerStore.ping()).then(() => {
        if (activeRaceSession === sess && !sess.settled && !onlineClient.connected) serverLink.lose('race');
      }, () => {});
    }
    serverLink.check();
  },
});

function refreshLiveWaitFinishRows() {
  if (!finishData || !finishData._liveRaceWait || !Array.isArray(gameState.racers) || gameState.racers.length === 0) return;
  const isPublicOnline = gameState.sessionMode === 'ONLINE';
  const sorted = [...gameState.racers].sort((a, b) => {
    const aFin = Boolean(a.finished && !a.exploded);
    const bFin = Boolean(b.finished && !b.exploded);
    if (aFin && bFin) return (a.finishTime || Infinity) - (b.finishTime || Infinity);
    if (aFin) return -1;
    if (bFin) return 1;
    if (Boolean(a.exploded) !== Boolean(b.exploded)) return a.exploded ? 1 : -1;
    return (b.totalProgress || 0) - (a.totalProgress || 0);
  });

  const totalLaps = Math.max(1, Number(gameState.totalLaps) || 3);
  finishData.rows = sorted.map((r, idx) => {
    const rank = idx + 1;
    const pts = r.exploded ? 0 : (TOURNAMENT_POINTS[idx] || 0);
    const isP1Row = isPublicOnline ? (r.id === onlineClient.yourRacerId) : (r.playerNum === 1 || r.id === 'P1');
    const isP2Row = isPublicOnline ? Boolean(r.isHuman && !isP1Row) : (r.playerNum === 2 || r.id === 'P2');
    const tag = isPublicOnline
      ? (isP1Row ? ' (YOU)' : (r.isHuman ? '' : ' [BOT]'))
      : (!gameState.player2Active && isP1Row ? ' (YOU)' : '');
    const displayName = r.displayName || r.name || r.id;
    let rightTxt;
    if (r.exploded) {
      rightTxt = `DNF (${getDnfShortLabel(r.dnfReason)})`;
    } else if (r.finished && r.finishTime != null && r.finishTime > 0) {
      rightTxt = `${formatTime(r.finishTime)} | +${pts} PTS`;
    } else {
      const lapNum = Math.min(totalLaps, Math.max(1, (r.lap || 0) + 1));
      rightTxt = `LAP ${lapNum}/${totalLaps} • RACING`;
    }
    return {
      left: `${ordinal(rank)}  ${displayName}${tag}`,
      right: rightTxt,
      rowClass: isP2Row ? 'player2-row' : (isP1Row ? 'player-row' : ''),
      body: r.body || 'suv',
      color: r.color || [180, 200, 230],
    };
  });
}

function isOnlinePostFinishLocked() {
  return (
    gameState.sessionMode === 'ONLINE' &&
    gameState.mode === 'RACING' &&
    isRacerDone(gameState.player) &&
    !liveCareerJudgesReviewPending()
  );
}

/** Tournament NEXT starts the official sim; show the live field behind the judges modal while it runs. */
function resumeLiveJudgesReview() {
  gameState.mode = 'RACING';
  syncUICanvasVisibility();
}

/** Career live races wait on settlement after every local human is done. */
function liveCareerJudgesReviewPending() {
  if (gameState.mode !== 'RACING' || !isRacerDone(gameState.player)) return false;
  if (gameState.sessionMode === 'ONLINE') {
    return onlineClient.latestPhase === 'FINISHING' || onlineClient.latestPhase === 'POST_FINISH_AI';
  }
  if (!activeRaceSession || !activeRaceSession.liveAuthority || activeRaceSession.settled) return false;
  if (gameState.sessionMode !== 'TIME_TRIAL' && gameState.sessionMode !== 'CONTEST' && gameState.sessionMode !== 'TOURNAMENT') {
    return false;
  }
  if (gameState.player2Active && gameState.player2 && !isRacerDone(gameState.player2)) return false;
  return true;
}

function isRaceStatusOverlayActive() {
  if (gameState.mode !== 'RACING' && gameState.mode !== 'COUNTDOWN') return false;
  if (gameState.player2Active) return false;
  if (isOnlinePostFinishLocked()) return true;
  const padSelectHeld = Boolean(latestPad && latestPad.select);
  return padSelectHeld || keys.has('Tab');
}

/** Held Select / Tab while racing or during the judges review: the info grows from the HUD's corners, the track stays clear. */
function isRaceInfoExpanded() {
  return isRaceStatusOverlayActive() && !isOnlinePostFinishLocked() && gameState.sessionMode !== 'WORLD';
}

function syncUICanvasVisibility() {
  sceneFade.observe(gameState.mode);
  // Keep the outgoing picture as it is until the screen is black; the frame loop re-syncs then.
  if (sceneFade.holding) return;
  const inRace = gameState.mode === 'RACING' || gameState.mode === 'COUNTDOWN';
  const showRaceOverlay = inRace && isRaceStatusOverlayActive();
  const hideUI = inRace && !showRaceOverlay;
  menuUI.setHidden(hideUI);
  menuUI.setPointerEvents(showRaceOverlay ? 'none' : '');
}

// ---------------------------------------------------------------------------
// Build Summary & Warning Helpers
// ---------------------------------------------------------------------------
function statsForPlayerBuild(build) {
  if (!build) return computeBuildStats(build);
  return computeBuildStatsWithCargo(build, playerCargoState());
}

function formatBuildSummary(build) {
  if (!build) return '';
  const st = statsForPlayerBuild(build);
  const eff = applyBuildToSpec(VEHICLES[0], st);
  const mph = Math.round((eff.gearedTopSpeed ?? eff.topSpeed) * SPEED_TO_MPH);
  const wt = `${st.totalWeight.toLocaleString()}/${st.maxWeight.toLocaleString()} LBS${st.isOverweight ? ' [OVERWEIGHT]' : ''}`;
  return `${build.name} (${st.chassisDef.name}) | ${mph} MPH | LIFT ${st.stars.lift.toFixed(1)}★ | HND ${st.stars.handling.toFixed(1)}★ | TRQ ${st.stars.torque.toFixed(1)}★ | PWR ${st.stars.power.toFixed(1)}★ | WT ${wt} | ${st.transmissionMode}`;
}

function getActiveBuildWarning(stats) {
  if (!stats || !stats.isRaceReady) {
    return `Cannot race! Missing or broken required part(s): ${stats ? sortSlotLabels(stats.missingRequired).join(', ') : 'No build'}. Visit Garage or Rainforest.com!`;
  }
  if (stats.isOverweight) {
    return `Overweight (${stats.totalWeight.toLocaleString()} / ${stats.maxWeight.toLocaleString()} LBS): reduced speed, accel & handling, plus faster integrity loss!`;
  }
  return '';
}

// ---------------------------------------------------------------------------
// Mechanic Skill Check Quiz Modal Controller
// ---------------------------------------------------------------------------
function formatQuizScope(scope, question) {
  const parts = [];
  const courseName = (question && question.hierarchy && question.hierarchy.course && question.hierarchy.course.name) ||
    (scope && scope.courseName);
  const unitName = (question && question.hierarchy && question.hierarchy.unit && question.hierarchy.unit.name) ||
    (scope && scope.unitName);
  const taskName = question && question.hierarchy && question.hierarchy.task && question.hierarchy.task.name;
  if (courseName) parts.push(courseName);
  if (unitName) parts.push(unitName);
  if (taskName) parts.push(taskName);
  return parts.join(' • ');
}

async function openSkillCheckQuiz({ action, buildId, slotKey, partUid, actionLabel, partName, complexity, requiredStreak = null, quality, isRepair, inPlace = false, onResult }) {
  const pit = activePitStop();
  if (pit && pit.finishing) return;
  quizReturnHomeAfterClose = false;
  const session = new MechanicQuizSession({
    action,
    buildId,
    slotKey,
    partUid,
    actionLabel,
    partName,
    complexity,
    requiredStreak,
    quality,
    isRepair,
    inPlace,
    inventory: pit ? garage.getLooseParts() : playerStore.inventory,
    tournamentId: pit ? gameState.tournament.tournamentId : null,
  });
  activeQuiz = session;
  activeQuizCallback = onResult;
  quizChoiceIdx = 0;

  quizState = {
    isJob: false,
    actionLabel: session.actionLabel,
    partName: session.partName,
    quality: session.quality,
    requiredStreak: session.requiredStreak,
    correctStreak: 0,
    earnedCash: 0,
    correctCount: 0,
    scopeText: '',
    promptText: 'Loading mastery question from QuizBank...',
    choices: [],
    resultNotice: '',
    cancelLabel: 'BACK',
    busy: true,
    done: false,
  };

  try {
    const startRes = await session.start();
    if (activeQuiz !== session) return;

    quizState.busy = false;
    if (startRes.player) {
      playerStore.applyServerState(startRes.player);
    }
    if (startRes.skipped) {
      // closeSkillCheckQuiz shows the tool-broken confirmation modal when needed
      closeSkillCheckQuiz();
      if (onResult) {
        onResult({
          passed: true,
          brokeItem: Boolean(startRes.brokeItem),
          brokeTool: Boolean(startRes.brokeTool),
          brokeToolName: startRes.brokeToolName || null,
          skipped: true,
          count: startRes.count ?? null,
          player: startRes.player || null,
        });
      }
      notices.garage = startRes.brokeItem
        ? (startRes.fubar
          ? `Repair in-place completed, but ${partName} went FUBAR and stayed installed!`
          : `Repair in-place completed, but ${partName} broke and stayed installed!`)
        : '';
      return;
    }

    syncQuizQuestionState();
  } catch (err) {
    if (activeQuiz !== session) return;
    quizState.busy = false;
    session.done = true;
    session.passed = false;
    quizState.done = true;
    quizState.promptText = err && err.code === 'GARAGE_ACTION_INVALID'
      ? `Cannot ${session.actionLabel}`
      : 'QuizBank Skill Check Unavailable';
    quizState.choices = [];
    quizState.resultNotice = (err && err.message) || 'Unable to load QuizBank mastery questions. Check your Formbar class enrollment.';
    quizState.cancelLabel = 'BACK';
  }
}

function syncQuizQuestionState() {
  if (!activeQuiz || !quizState) return;
  const q = activeQuiz.getCurrentQuestion();
  if (!q) return;

  if (activeQuiz.isJob) {
    const isJobHunt = activeQuiz.mode === 'JOB_HUNT';
    quizState.jobMode = activeQuiz.mode || (activeQuiz.hasJob ? 'WORK' : 'JOB_HUNT');
    quizState.hasJob = activeQuiz.hasJob !== false;
    quizState.missStreak = activeQuiz.missStreak || 0;
    quizState.maxMisses = activeQuiz.maxMisses || 3;
    quizState.hireStreak = activeQuiz.hireStreak || 0;
    quizState.requiredHireStreak = activeQuiz.requiredHireStreak || 5;
    if (isJobHunt) {
      quizState.actionLabel = 'FIND NEW JOB • 5 IN A ROW';
      quizState.correctStreak = quizState.hireStreak;
      quizState.requiredStreak = quizState.requiredHireStreak;
      quizState.partName = `INTERVIEW STREAK: ${quizState.hireStreak} / ${quizState.requiredHireStreak}`;
      quizState.cancelLabel = 'LEAVE INTERVIEW';
    } else {
      const jobPay = getEffectiveJobReward({
        raiseLevel: activeQuiz.jobRaiseLevel,
        rewardOverride: activeQuiz.rewardPerCorrect,
      });
      quizState.actionLabel = `MECHANIC JOB • $${jobPay.toLocaleString()} / CORRECT`;
      quizState.correctCount = activeQuiz.correctCount || 0;
      quizState.earnedCash = activeQuiz.earnedCash || 0;
      quizState.partName = `QUESTIONS CORRECT: ${quizState.correctCount}  •  STRIKES: ${quizState.missStreak}/${quizState.maxMisses}`;
      quizState.cancelLabel = 'LEAVE JOB';
    }
    quizState.quality = '';
  } else {
    const pit = activePitStop();
    quizState.actionLabel = pit ? `${activeQuiz.actionLabel} • ${pit.questionsLeft} LEFT` : activeQuiz.actionLabel;
    quizState.correctStreak = activeQuiz.correctStreak;
    quizState.requiredStreak = activeQuiz.requiredStreak;
    quizState.partName = activeQuiz.partName;
    quizState.quality = activeQuiz.quality;
  }
  quizState.scopeText = formatQuizScope(activeQuiz.scope, q);
  quizState.promptText = q.prompt;
  quizState.choices = q.choices || [];
  quizChoiceIdx = 0;
}

async function openJobQuiz() {
  const session = new JobQuizSession();
  activeQuiz = session;
  activeQuizCallback = null;
  quizChoiceIdx = 0;

  const hasJobInitial = playerStore.hasJob !== false;
  const initialJobPay = getEffectiveJobReward();
  quizState = {
    isJob: true,
    hasJob: hasJobInitial,
    jobMode: hasJobInitial ? 'WORK' : 'JOB_HUNT',
    actionLabel: hasJobInitial
      ? `MECHANIC JOB • $${initialJobPay.toLocaleString()} / CORRECT`
      : 'FIND NEW JOB • 5 IN A ROW',
    partName: hasJobInitial ? 'QUESTIONS CORRECT: 0  •  STRIKES: 0/3' : 'INTERVIEW STREAK: 0 / 5',
    quality: '',
    requiredStreak: hasJobInitial ? 1 : 5,
    correctStreak: 0,
    missStreak: 0,
    maxMisses: 3,
    hireStreak: 0,
    requiredHireStreak: 5,
    correctCount: 0,
    earnedCash: 0,
    scopeText: '',
    promptText: 'Loading mastery question from QuizBank...',
    choices: [],
    resultNotice: '',
    cancelLabel: hasJobInitial ? 'LEAVE JOB' : 'LEAVE INTERVIEW',
    busy: true,
    done: false,
  };

  try {
    await session.start();
    if (activeQuiz !== session) return;
    playerStore.setHasJobFromServer(session.hasJob);
    if (Number.isFinite(Number(session.jobRaiseLevel))) {
      playerStore.setJobRaiseLevelFromServer(session.jobRaiseLevel);
    }
    if (Number.isFinite(Number(session.jobRaiseBonus))) {
      currentUser.jobRaiseBonus = Number(session.jobRaiseBonus);
      if (window.FULL_SEND_USER) window.FULL_SEND_USER.jobRaiseBonus = currentUser.jobRaiseBonus;
    }
    if (Number.isFinite(Number(session.rewardPerCorrect)) && window.FULL_SEND_USER) {
      window.FULL_SEND_USER.effectiveJobReward = Number(session.rewardPerCorrect);
    }
    quizState.busy = false;
    syncQuizQuestionState();
  } catch (err) {
    if (activeQuiz !== session) return;
    quizState.busy = false;
    session.done = true;
    quizState.done = true;
    quizState.promptText = 'QuizBank Job Unavailable';
    quizState.choices = [];
    quizState.resultNotice = (err && err.message) || 'Unable to load QuizBank mastery questions. Check your Formbar class enrollment.';
    quizState.cancelLabel = 'BACK';
  }
}

function openToolBrokenModal(toolName) {
  const name = String(toolName || 'Tool').trim() || 'Tool';
  openConfirmModal({
    badge: 'TOOL BROKEN',
    title: `${name.toUpperCase()} BROKE`,
    desc: `Your ${name} broke while reducing the skill-check questions and was discarded from inventory. Tools cannot be repaired.`,
    rightPill: 'GONE',
    confirmLabel: 'OK',
    confirmVariant: 'danger',
    onConfirm: () => {},
  });
}

function closeSkillCheckQuiz() {
  const wasJob = Boolean(activeQuiz && activeQuiz.isJob);
  const pendingToolBreak = Boolean(activeQuiz && !activeQuiz.isJob && activeQuiz.brokeTool);
  const brokenToolName = activeQuiz && activeQuiz.brokeToolName;
  const shouldGoHome = quizReturnHomeAfterClose;
  quizReturnHomeAfterClose = false;
  activeQuiz = null;
  activeQuizCallback = null;
  quizState = null;
  if (wasJob && gameState.sessionMode === 'WORLD' && gameState.worldStopPoi) {
    leaveWorldStop();
  }
  if (shouldGoHome) {
    sendHomeAtMidnight({ fromQuiz: true });
  }
  finishPitStopIfSpent();
  if (pendingToolBreak) {
    openToolBrokenModal(brokenToolName);
  }
}

/** Job/interview quiz hit 6PM closing: freeze the modal on a SHIFT OVER screen. */
function endJobShiftAtClosing(notice) {
  if (!quizState) return;
  if (activeQuiz) activeQuiz.done = true;
  quizState.done = true;
  quizState.choices = [];
  quizState.promptText = quizState.jobMode === 'JOB_HUNT'
    ? 'INTERVIEWS CLOSED — 6PM'
    : 'SHIFT OVER — JOBS CLOSE AT 6PM';
  if (notice) quizState.resultNotice = notice;
  quizState.cancelLabel = 'BACK';
}

async function handleQuizAnswer(choiceIdx) {
  if (!activeQuiz || !quizState || activeQuiz.done || quizState.busy) return;
  const session = activeQuiz;
  quizState.busy = true;

  try {
    const res = await session.submitAnswer(choiceIdx);
    // Counted even when the player backed out while it was being graded.
    if (session.pitQuestionsLeft !== null) notePitQuestionsLeft(session);
    if (activeQuiz !== session) {
      finishPitStopIfSpent();
      return;
    }
    quizState.busy = false;

    if (res && res.player) {
      playerStore.applyServerState(res.player, { force: true });
      garage.syncUI();
      if (gameState.sessionMode === 'WORLD') {
        gameState.worldClock = formatCareerClock(playerStore.getCareer());
        gameState.worldTime = formatCareerTime(playerStore.getCareer());
      }
    }
    if (res && res.advancedDay) {
      if (session.isJob || !res.done) {
        await sendHomeAtMidnight({ fromQuiz: true });
        return;
      }
      quizReturnHomeAfterClose = true;
    }

    if (session.isJob) {
      quizState.correctCount = res.correctCount ?? session.correctCount;
      quizState.earnedCash = res.earnedCash ?? session.earnedCash;
      quizState.hasJob = res.hasJob !== false;
      quizState.jobMode = res.mode || session.mode;
      quizState.missStreak = res.missStreak ?? session.missStreak;
      quizState.maxMisses = res.maxMisses ?? session.maxMisses;
      quizState.hireStreak = res.hireStreak ?? session.hireStreak;
      quizState.requiredHireStreak = res.requiredHireStreak ?? session.requiredHireStreak;
      playerStore.setHasJobFromServer(quizState.hasJob);
      if (Number.isFinite(Number(res.jobRaiseLevel))) {
        playerStore.setJobRaiseLevelFromServer(res.jobRaiseLevel);
      }
      if (Number.isFinite(Number(res.jobRaiseBonus))) {
        currentUser.jobRaiseBonus = Number(res.jobRaiseBonus);
        if (window.FULL_SEND_USER) window.FULL_SEND_USER.jobRaiseBonus = currentUser.jobRaiseBonus;
      }
      if (Number.isFinite(Number(res.rewardPerCorrect))) {
        if (window.FULL_SEND_USER) window.FULL_SEND_USER.effectiveJobReward = Number(res.rewardPerCorrect);
      }

      if (res.hired) {
        audio.playMenuSuccess();
        quizState.correctStreak = quizState.requiredHireStreak;
        quizState.requiredStreak = quizState.requiredHireStreak;
        quizState.partName = `INTERVIEW STREAK: ${quizState.requiredHireStreak} / ${quizState.requiredHireStreak}`;
        quizState.done = true;
        quizState.choices = [];
        quizState.promptText = 'YOU GOT A NEW JOB!';
        quizState.resultNotice = '5 IN A ROW! You are hired — open Job to start earning cash again!';
        quizState.cancelLabel = 'CONTINUE';
        return;
      }

      if (res.fired) {
        audio.playMenuError();
        quizState.partName = `QUESTIONS CORRECT: ${quizState.correctCount}  •  STRIKES: ${quizState.missStreak}/${quizState.maxMisses}`;
        quizState.done = true;
        quizState.choices = [];
        const ansTxt = res.correctAnswerText ? ` (Answer: ${res.correctAnswerText})` : '';
        quizState.promptText = `YOU WERE FIRED!${ansTxt}`;
        quizState.resultNotice = '3 MISSED IN A ROW! Answer 5 in a row in Find New Job to get hired again.';
        quizState.cancelLabel = 'BACK';
        return;
      }

      // Already past 6PM when the answer was sent: nothing was graded or paid.
      if (res.shiftOver && !res.answered) {
        audio.playMenuError();
        endJobShiftAtClosing(res.shiftOverReason || 'Jobs close after 6PM.');
        return;
      }

      if (quizState.jobMode === 'JOB_HUNT') {
        if (res.correct) {
          audio.playMenuSelect();
          quizState.resultNotice = `CORRECT! Interview streak: ${quizState.hireStreak}/${quizState.requiredHireStreak}`;
        } else {
          audio.playMenuError();
          const ansTxt = res.correctAnswerText ? ` — Answer: ${res.correctAnswerText}` : '';
          quizState.resultNotice = `INCORRECT — Streak reset to 0/${quizState.requiredHireStreak}${ansTxt}`;
        }
      } else if (res.correct) {
        if (res.playerMoney != null) {
          playerStore.setMoneyFromServer(res.playerMoney);
        }
        audio.playMenuCash();
        if (res.raised) {
          const nextPay = getEffectiveJobReward({
            raiseLevel: res.jobRaiseLevel,
            rewardOverride: res.rewardPerCorrect,
          });
          quizState.resultNotice =
            `RAISE! +$${Number(res.reward || 0).toLocaleString()} — now $${nextPay.toLocaleString()} / correct (TOTAL: $${quizState.earnedCash.toLocaleString()})`;
        } else {
          quizState.resultNotice = `CORRECT! +$${res.reward || 0} EARNED (TOTAL: $${quizState.earnedCash.toLocaleString()})`;
        }
      } else {
        audio.playMenuError();
        const ansTxt = res.correctAnswerText ? ` — Answer: ${res.correctAnswerText}` : '';
        quizState.resultNotice = `INCORRECT ($0) — Strike ${quizState.missStreak}/${quizState.maxMisses}${ansTxt}`;
      }
      // This answer pushed the clock past 6PM: it counted, but the shift is over.
      if (res.done) {
        endJobShiftAtClosing(null);
        return;
      }
      syncQuizQuestionState();
      return;
    }

    quizState.correctStreak = session.correctStreak;
    quizState.requiredStreak = session.requiredStreak;

    if (!res.done) {
      audio.playMenuSelect();
      quizState.resultNotice = '';
      syncQuizQuestionState();
      return;
    }

    quizState.done = true;
    quizState.choices = [];
    quizState.cancelLabel = 'CONTINUE';

    if (res.interrupted) {
      audio.playMenuError();
      quizState.resultNotice = session.tournamentId
        ? 'OUT OF QUESTIONS. REPAIR STOPPED. PROGRESS SAVED.'
        : 'PAST MIDNIGHT. REPAIR STOPPED. PROGRESS SAVED.';
    } else if (res.passed && res.brokeItem) {
      audio.playMenuError();
      quizState.resultNotice = res.fubar
        ? `PASSED, BUT ${session.partName} WENT FUBAR during in-place repair and stayed installed!`
        : `PASSED, BUT ${session.partName} BROKE during in-place repair and stayed broken!`;
    } else if (res.passed) {
      audio.playMenuSuccess();
      quizState.resultNotice = `SKILL CHECK PASSED! ${session.actionLabel} succeeded!`;
    } else if (res.brokeItem) {
      audio.playMenuError();
      const dmg = res.fubar ? 'WENT FUBAR' : 'BROKE';
      quizState.resultNotice = session.action === 'breakdown'
        ? `FAILED! ${res.brokenPartName || 'A part on the rig'} ${dmg} on the rig (needs repair)!`
        : `FAILED! ${session.partName} ${dmg} and was sent to inventory (needs repair)!`;
    } else {
      audio.playMenuError();
      quizState.resultNotice = session.action === 'breakdown'
        ? 'FAILED! Break down aborted (all parts survived intact).'
        : session.isRepair
          ? `FAILED! ${session.actionLabel} failed. Repair progress reset.`
          : `FAILED! ${session.actionLabel} failed (part survived intact).`;
    }

    if (activeQuizCallback) activeQuizCallback(res);
  } catch (err) {
    if (activeQuiz !== session) return;
    quizState.busy = false;
    session.done = true;
    quizState.done = true;
    quizState.choices = [];
    quizState.resultNotice = (err && err.message) || 'Failed to verify quiz answer.';
    quizState.cancelLabel = 'BACK';
  }
}

// ---------------------------------------------------------------------------
// Confirmation Modal Controller (Purchases & Break Down)
// ---------------------------------------------------------------------------
function openConfirmModal({
  badge,
  title,
  desc,
  price,
  rightPill,
  balanceText,
  confirmLabel,
  confirmVariant,
  onConfirm,
  altLabel,
  altVariant,
  onAlt,
  focusBack = false, // Start on BACK instead of the confirm button.
}) {
  const isPurchase = price !== undefined && price !== null;
  let computedBalance = balanceText || '';
  if (isPurchase && !balanceText) {
    const curCash = playerStore.getMoney();
    const afterCash = Math.max(0, curCash - Number(price || 0));
    computedBalance = `CASH: $${curCash.toLocaleString()} -> $${afterCash.toLocaleString()}`;
  }
  activeConfirm = {
    badge: badge || 'CONFIRM PURCHASE',
    title: title || 'BUY ITEM',
    desc: desc || '',
    price: isPurchase ? Number(price || 0) : null,
    rightPill: rightPill || null,
    balanceText: computedBalance,
    confirmLabel: confirmLabel || 'CONFIRM',
    confirmVariant: confirmVariant || 'primary',
    onConfirm,
    // Optional middle button (three-way choice: confirm / alt / back).
    altLabel: altLabel || null,
    altVariant: altVariant || 'secondary',
    onAlt: onAlt || null,
  };
  confirmBtnIdx = focusBack ? confirmModalFocusIds().indexOf('confirm-cancel-btn') : 0;
  audio.playMenuSelect();
}

function closeConfirmModal() {
  activeConfirm = null;
}

function acceptConfirmModal() {
  if (!activeConfirm) return;
  const cb = activeConfirm.onConfirm;
  activeConfirm = null;
  if (cb) cb();
}

function acceptConfirmAlt() {
  if (!activeConfirm) return;
  const cb = activeConfirm.onAlt;
  activeConfirm = null;
  if (cb) cb();
}

/** Focus order of the confirm modal's buttons (left to right). */
function confirmModalFocusIds() {
  return activeConfirm && activeConfirm.altLabel
    ? ['confirm-ok-btn', 'confirm-alt-btn', 'confirm-cancel-btn']
    : ['confirm-ok-btn', 'confirm-cancel-btn'];
}

/** Move focus across the confirm modal's buttons, BACK included. */
function moveConfirmFocus(dir) {
  if (!activeConfirm) return;
  const n = confirmModalFocusIds().length;
  const next = Math.max(0, Math.min(n - 1, confirmBtnIdx + dir));
  if (next !== confirmBtnIdx) {
    confirmBtnIdx = next;
    audio.playMenuMove();
  }
}

/** Activate the focused confirm-modal button (Enter / gamepad A). */
function activateFocusedConfirm() {
  if (!activeConfirm) return;
  const id = confirmModalFocusIds()[confirmBtnIdx] || 'confirm-ok-btn';
  if (id === 'confirm-alt-btn') acceptConfirmAlt();
  else if (id === 'confirm-cancel-btn') { audio.playMenuBack(); closeConfirmModal(); }
  else acceptConfirmModal();
}

function openLoginRequiredModal() {
  openConfirmModal({
    badge: 'LOGIN REQUIRED',
    title: 'FORMBAR LOGIN',
    desc: 'You need to log in with Formbar to unlock all features. Formbar opens in a new tab when allowed, otherwise this page continues to sign-in.',
    confirmLabel: 'LOG IN',
    confirmVariant: 'gold',
    onConfirm: () => {
      openFormbarLogin({ fallbackToRedirect: true });
    },
  });
}

function openExitConfirmModal() {
  openConfirmModal({
    badge: 'EXIT',
    title: 'LOG OUT?',
    desc: 'This will log you out',
    confirmLabel: 'OK',
    confirmVariant: 'danger',
    onConfirm: async () => {
      if (isLoggedIn) {
        try {
          const resp = await fetch('/session/end', { method: 'POST', credentials: 'same-origin' });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          if (isLoggedIn) applyGuestSession();
        } catch (err) {
          console.error('Failed to log out via /session/end, falling back to /logout:', err);
          window.location.href = '/logout';
          return;
        }
      }
      if (gameState.mode !== 'GATE') {
        exitToGate();
      }
    },
  });
}

function requireLoggedIn() {
  if (isLoggedIn) return true;
  openLoginRequiredModal();
  return false;
}

// ---------------------------------------------------------------------------
// Screen Transitions
// ---------------------------------------------------------------------------
function isTournamentInProgress() {
  if (gameState.sessionMode === 'TOURNAMENT' && gameState.tournament) {
    return !gameState.tournament.completed && gameState.tournament.round < gameState.tournament.totalRounds - 1;
  }
  if (gameState.sessionMode === 'ONLINE' && gameState.onlineTournament) {
    return true;
  }
  return false;
}

function requestQuitSession(onConfirm, targetLabel = 'MAIN MENU') {
  const m = gameState.mode;
  const inActiveMap = m === 'PAUSED' || m === 'RACING' || m === 'COUNTDOWN';
  const inOfflineTourn = gameState.sessionMode === 'TOURNAMENT' && Boolean(gameState.tournament);
  const inOnlineTourn = gameState.sessionMode === 'ONLINE' && Boolean(gameState.onlineTournament);

  // Mid-tournament (either paused during a round, or on a non-final round finish screen):
  // the full QUIT TOURNAMENT flow (DNF for the rest, final standings, payout if earned).
  if (inOfflineTourn && (inActiveMap || isTournamentInProgress())) {
    requestQuitTournament({ onLeave: onConfirm });
    return;
  }

  if (inOnlineTourn && (inActiveMap || m === 'FINISHED')) {
    const ot = gameState.onlineTournament;
    openConfirmModal({
      badge: 'LEAVE ONLINE TOURNAMENT?',
      title: `FORFEIT ${ot.cupName || 'TOURNAMENT'}?`,
      desc: `Disconnecting now forfeits the online tournament and returns to ${targetLabel}.`,
      confirmLabel: 'LEAVE TOURNAMENT',
      confirmVariant: 'danger',
      onConfirm,
    });
    return;
  }

  // Active contest race (paused during a paid single race)
  if (inActiveMap && gameState.sessionMode === 'CONTEST' && gameState.contest) {
    const c = gameState.contest;
    const cup = c.cup || getCupById(c.cupId);
    const fee = c.entryFee || 0;
    openConfirmModal({
      badge: 'QUIT CONTEST?',
      rightPill: fee > 0 ? `$${fee} ENTRY` : '',
      title: `ABANDON ${cup.shortName} CONTEST?`,
      desc: fee > 0
        ? `Leaving now quits the contest and goes to ${targetLabel}. Your $${fee} entry fee will NOT be refunded and you will receive $0 prize.`
        : `Leaving now quits the contest and returns to ${targetLabel}.`,
      confirmLabel: 'QUIT CONTEST',
      confirmVariant: 'danger',
      onConfirm,
    });
    return;
  }

  // Active single map (Paused during Practice, Time Trial, or Online Single Race)
  if (inActiveMap) {
    const isOnline = gameState.sessionMode === 'ONLINE';
    const mapName = (gameState.currentMap && gameState.currentMap.name) || 'CURRENT TRACK';
    openConfirmModal({
      badge: isOnline ? 'LEAVE ONLINE MATCH?' : 'QUIT RACE?',
      title: isOnline ? 'LEAVE CURRENT MATCH?' : `EXIT ${mapName}?`,
      desc: isOnline
        ? `Disconnect from this online match and return to ${targetLabel}?`
        : `Quit the current race and return to ${targetLabel}? Your current run progress will be lost.`,
      confirmLabel: isOnline ? 'LEAVE MATCH' : 'QUIT RACE',
      confirmVariant: 'danger',
      onConfirm,
    });
    return;
  }

  // Already finished race / completed tournament -> proceed directly
  onConfirm();
}

function stopOnlineLobbiesPolling() {
  if (onlineLobbiesTimer) {
    clearInterval(onlineLobbiesTimer);
    onlineLobbiesTimer = null;
  }
}

async function refreshOnlineOpenLobbies() {
  try {
    const scope = currentUser.onlineClassOnly ? 'local' : (gameState.onlineScope || 'global');
    const resp = await fetch(`/api/online/lobbies?scope=${encodeURIComponent(scope)}`, {
      credentials: 'same-origin',
    });
    if (!resp.ok) return;
    const data = await resp.json();
    if (data && Array.isArray(data.lobbies)) {
      onlineOpenLobbies = data.lobbies;
    }
  } catch {
    // Ignore transient network errors while browsing lobbies
  }
}

function startOnlineLobbiesPolling() {
  stopOnlineLobbiesPolling();
  refreshOnlineOpenLobbies();
  onlineLobbiesTimer = setInterval(() => {
    if (gameState.mode === 'ONLINE_TOURNAMENT_MENU') {
      refreshOnlineOpenLobbies();
    } else {
      stopOnlineLobbiesPolling();
    }
  }, 3000);
}

function getOnlineModeOptions() {
  const classOnly = Boolean(currentUser.onlineClassOnly);
  return [
    { id: 'global-tournament', label: 'GLOBAL TOURNAMENT', scope: 'global', kind: 'tournament', disabled: classOnly },
    { id: 'global-contest', label: 'GLOBAL CONTEST', scope: 'global', kind: 'single', disabled: classOnly },
    { id: 'local-tournament', label: 'LOCAL TOURNAMENT', scope: 'local', kind: 'tournament', disabled: false },
    { id: 'local-contest', label: 'LOCAL CONTEST', scope: 'local', kind: 'single', disabled: false },
  ];
}

function openOnlineModeModal({ preserveIdx = false } = {}) {
  if (!requireLoggedIn()) return;
  const options = getOnlineModeOptions();
  onlineModeModal = {
    title: 'PLAY ONLINE',
    options,
  };
  if (!preserveIdx || onlineModeIdx >= options.length || (options[onlineModeIdx] && options[onlineModeIdx].disabled)) {
    const preferred = options.findIndex((opt) => (
      opt.kind === lastOnlineModalKind && !opt.disabled && opt.scope === (gameState.onlineScope || 'global')
    ));
    const firstEnabled = options.findIndex((opt) => !opt.disabled);
    onlineModeIdx = preferred >= 0 ? preferred : Math.max(0, firstEnabled);
  }
}

function closeOnlineModeModal() {
  onlineModeModal = null;
}

function isPracticeCustomMapModifierHeld() {
  const held = latestPad && (latestPad.held || latestPad.physicalHeld);
  if (!held) return false;
  return oneHandedControls ? Boolean(held.lt) : Boolean(held.lb);
}

function openPracticeWeatherModal({ preserveIdx = false } = {}) {
  if (!requireLoggedIn()) return;
  const options = WEATHER_LIST.map((w) => ({
    id: w.id,
    label: w.label,
    desc: w.desc,
  }));
  practiceWeatherLtPendingBack = false;
  practiceCustomMapModal = null;
  practiceWeatherModal = { options };
  if (!preserveIdx || practiceWeatherIdx >= options.length) {
    practiceWeatherIdx = 0;
  }
}

function closePracticeWeatherModal() {
  practiceWeatherLtPendingBack = false;
  practiceWeatherModal = null;
}

function openPracticeCustomMapModal(weatherId = 'clear') {
  if (!requireLoggedIn()) return;
  const w = getWeatherMode(weatherId);
  const reqId = ++practiceCustomMapReqSeq;
  practiceWeatherLtPendingBack = false;
  practiceWeatherModal = null;
  practiceCustomMapIdx = 0;
  menuUI.resetScroll('practiceCustomMaps');
  practiceCustomMapModal = {
    weatherId: w.id,
    weatherLabel: w.label,
    loading: true,
    selecting: false,
    error: '',
    maps: [],
  };
  fetch('/api/custom-maps')
    .then(async (resp) => {
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || 'Failed to load custom maps');
      return Array.isArray(data.maps) ? data.maps : [];
    })
    .then((maps) => {
      if (reqId !== practiceCustomMapReqSeq || !practiceCustomMapModal) return;
      practiceCustomMapModal.loading = false;
      practiceCustomMapModal.maps = maps;
      practiceCustomMapIdx = 0;
    })
    .catch((err) => {
      if (reqId !== practiceCustomMapReqSeq || !practiceCustomMapModal) return;
      practiceCustomMapModal.loading = false;
      practiceCustomMapModal.error = err && err.message ? err.message : 'Failed to load custom maps';
    });
}

function closePracticeCustomMapModal({ reopenWeather = false } = {}) {
  practiceCustomMapReqSeq += 1;
  practiceCustomMapModal = null;
  if (reopenWeather) {
    openPracticeWeatherModal({ preserveIdx: true });
  }
}

async function confirmPracticeCustomMapSelect(idx) {
  if (!practiceCustomMapModal || practiceCustomMapModal.loading || practiceCustomMapModal.selecting) return;
  const entry = practiceCustomMapModal.maps[idx];
  if (!entry) return;
  const weatherId = practiceCustomMapModal.weatherId;
  const reqId = ++practiceCustomMapReqSeq;
  practiceCustomMapIdx = idx;
  practiceCustomMapModal.selecting = true;
  practiceCustomMapModal.error = '';
  audio.playMenuSelect();
  try {
    const resp = await fetch(`/api/custom-maps/${encodeURIComponent(entry.id)}`);
    const data = await resp.json().catch(() => ({}));
    if (reqId !== practiceCustomMapReqSeq || !practiceCustomMapModal) return;
    if (!resp.ok || !data.mapDef) {
      throw new Error(data.error || 'Failed to load custom map');
    }
    practiceCustomMapModal = null;
    promptPracticeVehicle(weatherId, data.mapDef);
  } catch (err) {
    if (reqId !== practiceCustomMapReqSeq || !practiceCustomMapModal) return;
    practiceCustomMapModal.selecting = false;
    practiceCustomMapModal.error = err && err.message ? err.message : 'Failed to load custom map';
    audio.playMenuError();
  }
}

function confirmPracticeWeatherSelect(idx) {
  if (!practiceWeatherModal) return;
  const opt = practiceWeatherModal.options[idx];
  if (!opt) return;
  audio.playMenuSelect();
  practiceWeatherIdx = idx;
  practiceWeatherLtPendingBack = false;
  const openCustomMaps = isPracticeCustomMapModifierHeld();
  practiceWeatherModal = null;
  if (openCustomMaps) {
    openPracticeCustomMapModal(opt.id);
  } else {
    promptPracticeVehicle(opt.id);
  }
}

function confirmOnlineModeSelect(idx) {
  if (!onlineModeModal) return;
  const opt = onlineModeModal.options[idx];
  if (!opt || opt.disabled) return;
  audio.playMenuSelect();
  onlineModeIdx = idx;
  lastOnlineModalKind = opt.kind === 'tournament' ? 'tournament' : 'single';
  onlineModeModal = null;
  gameState.onlineScope = currentUser.onlineClassOnly ? 'local' : opt.scope;
  if (opt.kind === 'tournament') {
    openOnlineTournamentMenu(gameState.onlineScope);
  } else {
    openOnlineSingleMenu(gameState.onlineScope);
  }
}

function restoreRaceExtrasAfterSession() {
  // Race clones drop trailer + cargo; garage builds keep them installed/stowed.
  // Clearing the session stash "reattaches" for play after the race/tournament.
  // `reattachRaceExtras` / `EXTRA_PARTS` remain for a future pit-swap update.
  gameState.raceExtras = null;
  if (gameState.tournament) gameState.tournament.raceExtras = null;
  if (gameState.contest) gameState.contest.raceExtras = null;
}

function openMainMenu({ reopenOnlineModal = false } = {}) {
  garage.setPitStop(null);
  gateAuthOpen = false;
  gateAuthError = '';
  const wasLiveOrOnline = gameState.sessionMode === 'ONLINE' || Boolean(activeRaceSession && activeRaceSession.liveAuthority);
  maybeTriggerImmediateWreckBreakage();
  menuUI.commitBuildNameEdit();
  stopOnlineLobbiesPolling();
  onlineClient.disconnect();
  gameState.onlinePingMs = null;
  gameState.onlineTournament = null;
  vehicleSelectModal = null;
  closeSettingsModal();
  if (!reopenOnlineModal) onlineModeModal = null;
  practiceWeatherModal = null;
  practiceWeatherLtPendingBack = false;
  practiceCustomMapModal = null;
  finishData = null;
  finishScreenSeq += 1;
  restoreRaceExtrasAfterSession();
  worldPoiIntegrity = null;
  worldTimeTrialReturn = null;
  // Back at the garage: no longer at a track POI, so its race inventory no longer applies.
  gameState.worldStopPoi = null;
  gameState.worldStopEvent = null;
  gameState.mode = 'GARAGE_HUB';
  gameState.hubRoom = 'main';
  menuNav.hubSpot = 'garage';
  gameState.tournament = null;
  gameState.contest = null;
  menuNav.titleZone = 'MODES';
  menuNav.titleIdx = reopenOnlineModal ? 2 : 0;
  if (reopenOnlineModal) {
    openOnlineModeModal({ preserveIdx: true });
  }
  syncUICanvasVisibility();
  maybeShowSponsorModal();
  if (wasLiveOrOnline) {
    playerStore.loadFromServer().then(() => {
      garage.syncUI();
      maybeShowSponsorModal();
    });
  }
  const pendingWreck = activeRaceSession && activeRaceSession.wreckBreakChain;
  resetRaceInputLog(null);
  if (pendingWreck) {
    pendingWreck.then(() => garage.syncUI());
  }
}

function careerHasInnHome() {
  if (!isLoggedIn) return false;
  const career = playerStore.getCareer();
  return Boolean(career && career.innHome);
}

/**
 * Career home after login / a new morning: wherever the server last had the player. A new career,
 * a tow or a reconnect that was out in Cedar Valley is at the garage; a new morning is at the Inn.
 */
function openCareerHome({ reopenOnlineModal = false } = {}) {
  const atInn = isLoggedIn && playerStore.getCareer().location?.place === 'inn';
  if (atInn) openInnHome({ reopenOnlineModal });
  else openMainMenu({ reopenOnlineModal });
}

function openInnHome({ reopenOnlineModal = false } = {}) {
  garage.setPitStop(null);
  gateAuthOpen = false;
  gateAuthError = '';
  maybeTriggerImmediateWreckBreakage();
  menuUI.commitBuildNameEdit();
  stopOnlineLobbiesPolling();
  onlineClient.disconnect();
  gameState.onlinePingMs = null;
  gameState.onlineTournament = null;
  vehicleSelectModal = null;
  closeSettingsModal();
  if (!reopenOnlineModal) onlineModeModal = null;
  practiceWeatherModal = null;
  practiceWeatherLtPendingBack = false;
  practiceCustomMapModal = null;
  finishData = null;
  finishScreenSeq += 1;
  restoreRaceExtrasAfterSession();
  worldPoiIntegrity = null;
  worldTimeTrialReturn = null;
  gameState.worldStopPoi = null;
  gameState.worldStopEvent = null;
  gameState.mode = 'INN_HUB';
  gameState.hubRoom = 'main';
  menuNav.innSpot = 'leave';
  gameState.tournament = null;
  gameState.contest = null;
  menuNav.titleZone = 'MODES';
  menuNav.titleIdx = reopenOnlineModal ? 2 : 0;
  if (reopenOnlineModal) {
    openOnlineModeModal({ preserveIdx: true });
  }
  syncUICanvasVisibility();
  maybeShowSponsorModal();
}

function openInnVisit() {
  menuNav.innSpot = 'leave';
  gameState.mode = 'INN_HUB';
  syncUICanvasVisibility();
}

function setHubRoom(room, focusSpot = null) {
  gameState.mode = 'GARAGE_HUB';
  gameState.hubRoom = room;
  menuNav.hubIdx = 0;
  if (room === 'main') menuNav.hubSpot = focusSpot || menuNav.hubSpot || 'garage';
  syncUICanvasVisibility();
}

/**
 * Office Hub image hotspots: directional neighbours for gamepad/keyboard.
 * 'teacher' / 'settings' are the title bar buttons. Arrays list fallbacks in order
 * (e.g. 'teacher' is skipped for non-teachers).
 */
const HUB_SPOT_NAV = {
  trophy: { right: ['calendar'], down: ['leave'], up: ['teacher', 'settings'] },
  calendar: { left: ['trophy'], right: ['laptop'], down: ['laptop'], up: ['teacher', 'settings'] },
  laptop: { left: ['calendar'], right: ['ledger'], up: ['calendar'], down: ['leave'] },
  ledger: { left: ['laptop'], right: ['garage'], up: ['settings'], down: ['leave'] },
  garage: { left: ['ledger'], down: ['leave'], up: ['settings'] },
  leave: { left: ['trophy'], right: ['garage'], up: ['laptop'] },
  teacher: { right: ['settings'], down: ['trophy'] },
  settings: { left: ['teacher'], down: ['garage'] },
};

function hubSpotAvailable(key) {
  if (key === 'teacher') return Boolean(isLoggedIn && currentUser.isTeacher);
  return Object.prototype.hasOwnProperty.call(HUB_SPOT_NAV, key);
}

function currentHubSpot() {
  const key = menuNav.hubSpot;
  return hubSpotAvailable(key) ? key : 'garage';
}

function moveHubSpot(nav) {
  const dir = nav.up ? 'up' : nav.down ? 'down' : nav.left ? 'left' : nav.right ? 'right' : null;
  if (!dir) return false;
  const from = currentHubSpot();
  const options = (HUB_SPOT_NAV[from] && HUB_SPOT_NAV[from][dir]) || [];
  const next = options.find(hubSpotAvailable);
  if (!next || next === from) return false;
  menuNav.hubSpot = next;
  return true;
}

function hubFocusIdForSpot(key) {
  if (key === 'teacher') return 'hub-teacher';
  if (key === 'settings') return 'hub-settings';
  return `hub-spot-${key}`;
}

/** Main Office Hub picture items (renderer maps `key` to the outline rects). */
function hubMainSpots() {
  const leave = hubLeaveAction();
  return [
    { key: 'trophy', label: 'TROPHY ROOM', onClick: () => openTrophyRoom() },
    { key: 'calendar', label: 'CALENDAR', onClick: () => openCalendar() },
    { key: 'laptop', label: 'LAPTOP', onClick: () => setHubRoom('laptop') },
    { key: 'ledger', label: 'LEDGER', onClick: () => openLedger() },
    { key: 'garage', label: 'GARAGE', onClick: () => openGarage('GARAGE_HUB') },
    { key: 'leave', label: leave.label, variant: leave.variant, onClick: leave.onClick },
  ];
}

// ---------------------------------------------------------------------------
// Ledger (Office): category chips -> filtered totals + line items
// ---------------------------------------------------------------------------
function openLedger() {
  if (!requireLoggedIn()) return;
  gameState.mode = 'LEDGER';
  gameState.hubRoom = 'main';
  menuNav.ledgerZone = 'FILTERS';
  menuNav.ledgerChipIdx = 0;
  menuNav.ledgerRowIdx = 0;
  menuUI.resetScroll('ledger');
  syncUICanvasVisibility();
  ledger.load();
}

function closeLedger() {
  // Land focus back on the receipts (LEDGER) outline.
  setHubRoom('main', 'ledger');
}

function getLedgerChipCount() {
  return ledger.getChips().length;
}

function getLedgerRowCount() {
  return ledger.getView().rows.length;
}

function toggleLedgerChip(idx) {
  ledger.toggleChip(idx);
  menuNav.ledgerRowIdx = 0;
  menuUI.resetScroll('ledger');
}

// ---------------------------------------------------------------------------
// Trophy Room (Office): cup trophies, career stats, contest win history
// ---------------------------------------------------------------------------
function openTrophyRoom() {
  if (!requireLoggedIn()) return;
  gameState.mode = 'TROPHY_ROOM';
  gameState.hubRoom = 'main';
  menuNav.trophyRowIdx = 0;
  menuUI.resetScroll('trophyRoom');
  syncUICanvasVisibility();
  trophyRoom.load();
}

function closeTrophyRoom() {
  setHubRoom('main', 'trophy');
}

function getTrophyRoomRowCount() {
  return trophyRoom.getView().rows.length;
}

function hubActionsForRoom(room) {
  if (room === 'laptop') {
    return [
      { label: 'FACESPACE', onClick: () => openFaceSpace('GARAGE_HUB') },
      { label: 'RAINFOREST', onClick: () => { gameState.hubRoom = 'laptop'; openRainforest('GARAGE_HUB', 'rainforest'); } },
      { label: 'PLAY ONLINE', onClick: () => openOnlineModeModal() },
    ];
  }
  return hubMainSpots();
}

// ---------------------------------------------------------------------------
// Calendar (Office): pinup photo scrolls down to a month grid of contests/tournaments
// ---------------------------------------------------------------------------
const CALENDAR_HOLD_MS = 1000;
const CALENDAR_SCROLL_MS = 1500;
const CALENDAR_SLIDE_MS = 500; // photo <-> dates on request
const CALENDAR_MONTH_SLIDE_MS = 300;
const CALENDAR_MONTH_FULL = Object.freeze([
  '', 'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
]);

/** Month index (yearOffset * 12 + month) so the viewable range is a simple clamp. */
function calendarMonthKey(month, yearOffset) {
  return (Number(yearOffset) || 0) * 12 + (Number(month) || 1);
}

function calendarMonthRange() {
  return {
    min: calendarMonthKey(CAREER_START.month, CAREER_START.yearOffset),
    max: calendarMonthKey(CAREER_DEADLINE.month, CAREER_DEADLINE.yearOffset),
  };
}

function openCalendar() {
  const career = playerStore.getCareer();
  const { min, max } = calendarMonthRange();
  const key = Math.max(min, Math.min(max, calendarMonthKey(career.month, career.yearOffset)));
  gameState.mode = 'CALENDAR';
  gameState.hubRoom = 'main';
  gameState.calendarView = {
    month: ((key - 1) % 12) + 1,
    yearOffset: Math.floor((key - 1) / 12),
    // 0 = photo, 1 = dates. Opens on the photo, then scrolls to the dates by itself.
    scroll: { from: 0, to: 1, startAt: performance.now() + CALENDAR_HOLD_MS, ms: CALENDAR_SCROLL_MS },
    slide: null,
  };
  syncUICanvasVisibility();
}

function closeCalendar() {
  gameState.calendarView = null;
  setHubRoom('main', 'calendar');
}

/** 0 = photo at the top, 1 = scrolled to the date grid. */
function calendarScrollT(view = gameState.calendarView) {
  if (!view) return 1;
  const { from, to, startAt, ms } = view.scroll;
  const p = ms > 0 ? Math.max(0, Math.min(1, (performance.now() - startAt) / ms)) : 1;
  return from + (to - from) * p;
}

/** Scroll to the photo (0) or the dates (1) from wherever the page is now. */
function calendarScrollTo(to) {
  const view = gameState.calendarView;
  if (!view) return false;
  const from = calendarScrollT(view);
  const holding = view.scroll.to !== from && performance.now() < view.scroll.startAt;
  if (view.scroll.to === to && !holding) return false;
  view.scroll = { from, to, startAt: performance.now(), ms: CALENDAR_SLIDE_MS * Math.abs(to - from) };
  audio.playMenuMove();
  return true;
}

function calendarShowPhoto() {
  return calendarScrollTo(0);
}

function calendarShowDates() {
  return calendarScrollTo(1);
}

function calendarShiftMonth(dir) {
  const view = gameState.calendarView;
  if (!view) return false;
  // Browsing photos during the opening hold keeps the calendar on the photo.
  if (calendarScrollT(view) === 0) view.scroll = { from: 0, to: 0, startAt: 0, ms: 0 };
  const { min, max } = calendarMonthRange();
  const cur = calendarMonthKey(view.month, view.yearOffset);
  const next = Math.max(min, Math.min(max, cur + (dir < 0 ? -1 : 1)));
  if (next === cur) return false;
  view.slide = { month: view.month, yearOffset: view.yearOffset, dir: dir < 0 ? -1 : 1, startAt: performance.now() };
  view.month = ((next - 1) % 12) + 1;
  view.yearOffset = Math.floor((next - 1) / 12);
  audio.playMenuMove();
  return true;
}

/** Touch swipes move the page with the finger: down pulls the photo into view, left brings the next month. */
function calendarSwipe(dir) {
  if (dir === 'left') calendarShiftMonth(1);
  else if (dir === 'right') calendarShiftMonth(-1);
  else if (dir === 'down') calendarShowPhoto();
  else if (dir === 'up') calendarShowDates();
}

function handleCalendarNav(nav, jp) {
  if (jp.b) {
    audio.playMenuBack();
    closeCalendar();
    return;
  }
  if (nav.left) calendarShiftMonth(-1);
  else if (nav.right) calendarShiftMonth(1);
  else if (nav.down || jp.a || jp.start) calendarShowDates();
}

/** One month's page: label, day cells and events. */
function buildCalendarPage(month, yearOffset) {
  const career = playerStore.getCareer();
  const days = daysInMonth(month, yearOffset);
  const firstWeekday = weekdayIndex({ month, day: 1, yearOffset });
  const daysOfMonth = (rows, pick) => new Set((Array.isArray(rows) ? rows : [])
    .map(pick)
    .filter((d) => d.month === month && d.yearOffset === yearOffset)
    .map((d) => d.day));
  const contestWinDays = daysOfMonth(career.contestWins, (w) => w);
  const tournamentWinDays = daysOfMonth(career.tournamentWins, (w) => w);
  const cells = [];
  for (let day = 1; day <= days; day++) {
    const date = { month, day, yearOffset };
    const weekday = (firstWeekday + day - 1) % 7;
    const cmp = compareDates(date, career);
    const events = [];
    if (weekday === 6) {
      events.push({ kind: 'tournament', text: 'TOURNAMENT' });
    } else {
      const mapIdx = contestMapIndex(date);
      for (const cup of CUPS) {
        const maps = getMapsByCup(cup.id);
        const map = maps[mapIdx % maps.length] || maps[0];
        if (map) events.push({ kind: 'contest', text: map.name, color: cup.color, cupId: cup.id });
      }
    }
    cells.push({
      day,
      weekday,
      isToday: cmp === 0,
      isPast: cmp < 0,
      events,
      // Past days keep the weather they had; ahead, only days already rolled (7 days out) show an icon.
      weather: calendarWeatherId(career, date),
      moonPhase: moonPhaseIndex(date),
      delivery: calendarHasDelivery(career, date),
      wonContest: cmp < 0 && contestWinDays.has(day),
      wonTournament: cmp < 0 && tournamentWinDays.has(day),
    });
  }
  return {
    month,
    yearOffset,
    monthLabel: CALENDAR_MONTH_FULL[month] || MONTH_NAMES[month] || '',
    yearLabel: `YEAR ${yearOffset + 1}`,
    firstWeekday,
    days,
    cells,
  };
}

function buildCalendarView() {
  const view = gameState.calendarView;
  if (!view || gameState.mode !== 'CALENDAR') return null;
  const { min, max } = calendarMonthRange();
  const key = calendarMonthKey(view.month, view.yearOffset);
  let slide = null;
  if (view.slide) {
    const t = (performance.now() - view.slide.startAt) / CALENDAR_MONTH_SLIDE_MS;
    if (t >= 1) view.slide = null;
    else slide = { page: buildCalendarPage(view.slide.month, view.slide.yearOffset), dir: view.slide.dir, t: Math.max(0, t) };
  }
  return {
    page: buildCalendarPage(view.month, view.yearOffset),
    slide,
    canPrev: key > min,
    canNext: key < max,
    scrollT: calendarScrollT(view),
  };
}

let hubEndDayInFlight = false;

function hubLeaveAction() {
  return { label: 'LEAVE', onClick: () => openLeaveVehicleSelect() };
}

/** Title bar buttons of the Inn. The spots in the picture are a list instead (innSpotList). */
const INN_BAR_NAV = {
  teacher: { right: ['settings'], down: ['exit'] },
  settings: { left: ['teacher'], down: ['leave'] },
};

function innGuestsNow() {
  return innGuestsTonight(playerStore.getCareer(), currentUser.userId ?? currentUser.username);
}

/** Left / right order in the picture, wrapping around: END DAY, tonight's guests by seat, LEAVE. */
function innSpotList() {
  return ['exit', ...innGuestsLeftToRight(innGuestsNow()).map((g) => `guest-${g.id}`), 'leave'];
}

function innSpotAvailable(key) {
  if (key === 'teacher') return Boolean(isLoggedIn && currentUser.isTeacher);
  return key === 'settings' || innSpotList().includes(key);
}

const innLastLines = {}; // guest id -> the line they said last

function talkToInnGuest(id) {
  menuNav.innSpot = `guest-${id}`;
  innLastLines[id] = pickInnGuestLine(id, innLastLines[id]);
  playDialogueScript(dialogueFromParts(SPEAKERS[id].name, [innLastLines[id]]));
}

function currentInnSpot() {
  const key = menuNav.innSpot;
  return innSpotAvailable(key) ? key : 'leave';
}

function moveInnSpot(nav) {
  const dir = nav.up ? 'up' : nav.down ? 'down' : nav.left ? 'left' : nav.right ? 'right' : null;
  if (!dir) return false;
  const from = currentInnSpot();
  const list = innSpotList();
  const at = list.indexOf(from);
  let next;
  if (at < 0) next = (INN_BAR_NAV[from][dir] || []).find(innSpotAvailable);
  else if (dir === 'left' || dir === 'right') next = list[(at + (dir === 'right' ? 1 : -1) + list.length) % list.length];
  else if (dir === 'up') next = from !== 'leave' && innSpotAvailable('teacher') ? 'teacher' : 'settings';
  if (!next || next === from) return false;
  menuNav.innSpot = next;
  return true;
}

function innFocusIdForSpot(key) {
  if (key === 'teacher') return 'inn-teacher';
  if (key === 'settings') return 'inn-settings';
  return `inn-spot-${key}`;
}

function innIsVisit() {
  return gameState.sessionMode === 'WORLD' && gameState.worldStopPoi && gameState.worldStopPoi.kind === 'inn';
}

function innLeaveAction() {
  if (innIsVisit() && worldStopNeedsTow()) {
    const tow = worldStopLeaveButton();
    return { key: 'leave', label: tow.label, variant: tow.variant, onClick: () => leaveInn() };
  }
  return { key: 'leave', label: 'LEAVE', onClick: () => leaveInn() };
}

function innMainSpots() {
  const leave = innLeaveAction();
  return [
    { key: 'exit', label: 'END DAY', variant: 'danger', onClick: () => openInnEndDayModal() },
    leave,
  ];
}

function openInnEndDayModal() {
  const career = playerStore.getCareer();
  const early = !isInnEvening(career);
  openConfirmModal({
    badge: 'END DAY',
    title: 'END THE DAY?',
    desc: early
      ? `It is only ${formatCareerTime(career)}. There is a lot of time left in the day. End it anyway and start the next morning at the Inn?`
      : 'End the day and start the next morning at the Inn.',
    confirmLabel: 'END DAY',
    confirmVariant: 'danger',
    onConfirm: () => endDayFromHub(),
    focusBack: early,
  });
}

/**
 * LEAVE: pick the car to drive out with the standard vehicle-select modal.
 * Mom's minivan loaner only when no owned vehicle is race-ready, loaded cargo included.
 */
function openLeaveVehicleSelect() {
  const ready = listDriveableLeaveBuilds(
    playerStore.getBuilds(),
    (build) => statsForPlayerBuild(build).isRaceReady
  );
  if (ready.length === 0) {
    const loaded = listUnloadableLeaveBuilds(
      playerCargoState(),
      (build) => statsForPlayerBuild(build).isRaceReady
    );
    if (loaded.length > 0) {
      openUnloadBeforeLeaveModal(loaded);
      return;
    }
    leaveGarageWithPlayers(makeMinivanBuild(), null);
    return;
  }
  setHubRoom('main');
  openVehicleSelectModal({
    badge: gameState.player2Active ? 'PLAYER 1 • SELECT VEHICLE' : 'SELECT VEHICLE',
    title: 'LEAVE THE GARAGE',
    subtitle: gameState.player2Active
      ? 'PLAYER 1: CHOOSE A CAR TO DRIVE CEDAR VALLEY'
      : 'CHOOSE A RACE-READY CAR TO DRIVE CEDAR VALLEY',
    rightPill: `${ready.length} READY`,
    playerNum: 1,
    ignorePool: true,
    syncBuildOnSelect: false,
    onGarage: () => openGarage('GARAGE_HUB'),
    onSelect: (idx) => {
      const build = playerStore.getBuilds()[idx];
      if (build) leaveGarageWithPlayers(build, idx);
    },
  });
}

/** Every driveable car is loaded as cargo: unload one at the Dock before leaving. */
function openUnloadBeforeLeaveModal(loaded) {
  openConfirmModal({
    badge: 'CANNOT LEAVE',
    title: 'UNLOAD A VEHICLE FIRST',
    desc: "All your driveable vehicles are loaded as cargo. Unload one at the Dock. Mom's minivan is only for when you have nothing to drive.",
    confirmLabel: 'GO TO DOCK',
    confirmVariant: 'gold',
    onConfirm: () => {
      openDock(false);
      // Open on the container that holds the first loaded car.
      gameState.dockKey = loaded[0].stowedIn;
    },
  });
}

async function endDayFromHub() {
  if (hubEndDayInFlight) return;
  hubEndDayInFlight = true;
  try {
    await advanceCareerDayFromUi();
  } finally {
    hubEndDayInFlight = false;
  }
}

async function ensureMasterMap() {
  if (masterMapDef) return masterMapDef;
  const resp = await fetch('/api/custom-maps/master');
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.mapDef) throw new Error(data.error || 'Cedar Valley map is missing');
  masterMapDef = data.mapDef;
  return masterMapDef;
}

/**
 * Leave the garage hub. With Player 2 joined, P2 then picks a different race-ready car
 * (Mom's minivan when none is left).
 */
function leaveGarageWithPlayers(build, buildIdx) {
  if (!gameState.player2Active) {
    startWorldDrive(build, buildIdx);
    return;
  }
  const p1Id = build && !build.isMinivan ? build.id : null;
  const others = listDriveableLeaveBuilds(
    playerStore.getBuilds(),
    (b) => statsForPlayerBuild(b).isRaceReady
  ).filter(({ build: b }) => b && b.id !== p1Id);
  if (others.length === 0) {
    startWorldDrive(build, buildIdx, makeMinivanBuild());
    return;
  }
  openVehicleSelectModal({
    badge: 'PLAYER 2 • SELECT VEHICLE',
    title: 'LEAVE THE GARAGE',
    subtitle: 'PLAYER 2: CHOOSE A DIFFERENT CAR TO DRIVE',
    rightPill: '2P SPLIT SCREEN',
    playerNum: 2,
    ignorePool: true,
    excludeBuildIdx: Number.isInteger(buildIdx) ? buildIdx : null,
    canGoToGarage: false,
    syncBuildOnSelect: false,
    onSelect: (p2Idx) => startWorldDrive(build, buildIdx, playerStore.getBuilds()[p2Idx] || makeMinivanBuild()),
  });
}

function morningInnPlayer1Build() {
  const idx = playerStore.getActiveIndex();
  const build = playerStore.getBuilds()[idx];
  const ready = Boolean(
    build
    && !build.listedForSale
    && !build.stowedIn
    && !build.isMinivan
    && statsForPlayerBuild(build).isRaceReady
  );
  if (ready) return { build, idx };
  return { build: makeMinivanBuild(), idx: null };
}

function morningInnPlayer2Build(p1Build) {
  const p1Id = p1Build && !p1Build.isMinivan ? p1Build.id : null;
  const others = listDriveableLeaveBuilds(
    playerStore.getBuilds(),
    (b) => statsForPlayerBuild(b).isRaceReady
  ).filter(({ build: b }) => b && b.id !== p1Id);
  if (others.length === 0) return makeMinivanBuild();
  return others[0].build;
}

function leaveInnMorning() {
  const { build, idx } = morningInnPlayer1Build();
  const p2Pick = gameState.player2Active ? morningInnPlayer2Build(build) : undefined;
  startWorldDrive(build, idx, p2Pick, { spawn: 'inn' });
}

function faceInnLeaveHeading() {
  const heading = INN_LEAVE_HEADING;
  const cars = [gameState.player, gameState.player2Active ? gameState.player2 : null];
  for (const car of cars) {
    if (!car) continue;
    car.heading = heading;
    car.vx = 0;
    car.vy = 0;
  }
  if (gameState.player) initCameraBehindRacer(gameState.camera, gameState.player);
  if (gameState.player2) initCameraBehindRacer(gameState.camera2, gameState.player2);
}

function leaveInn() {
  if (innIsVisit()) {
    if (worldStopNeedsTow()) {
      leaveWorldStopOrTow();
      return;
    }
    leaveWorldStop();
    faceInnLeaveHeading();
    return;
  }
  leaveInnMorning();
}

/**
 * Enter Cedar Valley. `resume` (from captureWorldReturn) puts the cars back where they were
 * parked before a Time Trial instead of at the garage; `spawn: 'inn'` starts at the Inn.
 * Resolves true once the world is live.
 */
async function startWorldDrive(build, buildIdx = null, p2Pick = undefined, { resume = null, spawn = null } = {}) {
  if (!build) return false;
  // P2's car: an explicit pick from the garage, else the car P2 already had (null = none yet).
  if (p2Pick !== undefined) worldDriveP2Build = p2Pick && p2Pick.isMinivan ? makeMinivanBuild() : (p2Pick || null);
  if (!gameState.player2Active) worldDriveP2Build = null;
  // The loaner is a fresh prebuilt. Never keep the garage's last active car.
  if (build.isMinivan) {
    build = makeMinivanBuild();
    buildIdx = null;
  }
  worldDriveBuild = build;
  if (worldDriveP2Build && !worldDriveP2Build.isMinivan) {
    // The saved copy: a race since then may have broken parts on it.
    worldDriveP2Build = playerStore.getBuilds().find((b) => b && b.id === worldDriveP2Build.id) || worldDriveP2Build;
  }
  worldPoiIntegrity = null;
  worldTimeTrialReturn = null;
  if (Number.isInteger(buildIdx) && buildIdx >= 0 && !build.isMinivan) {
    playerStore.selectBuild(buildIdx);
  }
  beginRaceLoading('ENTERING CEDAR VALLEY', 0.2);
  try {
    const mapDef = await ensureMasterMap();
    gameState.worldPois = resolveWorldPois(mapDef);
    const worldWeather = getWeatherMode(forecastWeatherId(playerStore.getCareer() || {}));
    await ensureMapLoaded(mapDef, worldWeather.isRain, worldWeather.id);
    careerOuting = true;
    const startPoi = resume ? gameState.worldPois.find((w) => w.id === resume.poiId) : null;
    const checkedIn = await checkInCareer({
      place: startPoi ? startPoi.placeId : 'road',
      inTown: !resume || isInTimeStop(resume.p1.x, resume.p1.y),
      dead: false,
    });
    // The connection dropped while loading and the player is at the start screen.
    if (!checkedIn || gameState.mode !== 'RACE_LOADING') return false;
    const cargoState = playerCargoState();
    const infoStats = computeBuildStatsWithCargo(build, cargoState);
    const colorIdx = getBuildColorIdx(build);
    const color = build.isMinivan
      ? MINIVAN_COLOR
      : (LIVERY_COLORS[colorIdx] || LIVERY_COLORS[0]).rgb;
    if (build.isMinivan) {
      applyCustomLivery(gameState.assets, MOM_MINIVAN_VEHICLE_ID, MINIVAN_COLOR, 'minivan');
    } else {
      applyPlayerLivery(gameState.assets, color, infoStats.body);
    }
    let p2Build = null;
    let p2Color = null;
    if (gameState.player2Active && worldDriveP2Build) {
      p2Build = worldDriveP2Build;
      const p2Idx = getBuildColorIdx(p2Build);
      p2Color = p2Build.isMinivan
        ? MINIVAN_COLOR
        : (LIVERY_COLORS[p2Idx] || LIVERY_COLORS[0]).rgb;
      if (!p2Build.isMinivan && p2Idx === colorIdx) p2Color = getPlayer2Color(color);
      applyPlayer2Livery(gameState.assets, p2Color, computeBuildStatsWithCargo(p2Build, cargoState).body);
    }
    const sim = createWorldSimulation({
      track: gameState.track,
      p1Build: build,
      p1Color: color,
      p2Build,
      p2Color,
      player2Active: Boolean(gameState.player2Active && p2Build),
      seed: Math.floor(Math.random() * 0x7fffffff),
      cargoState,
      spawn: resume ? resume.p1 : (spawn === 'inn' ? findInnSpawn(gameState.worldPois) : null),
      p2Spawn: resume ? resume.p2 : null,
      career: playerStore.getCareer(),
    });
    if (!sim.ok) throw new Error(sim.error || 'Could not start Cedar Valley');
    gameState.simState = sim;
    gameState.racers = sim.racers;
    gameState.player = sim.p1;
    gameState.player2 = sim.p2;
    gameState.boulders = sim.boulders;
    gameState.particles = [];
    gameState.sessionMode = 'WORLD';
    worldLeadNum = 1;
    gameState.totalLaps = Infinity;
    gameState.weather = worldWeather.id;
    gameState.isRain = Boolean(worldWeather.isRain);
    gameState.raceTime = 0;
    if (resume) {
      // Back from a Time Trial: parked on that track's POI. createWorldSimulation restores the
      // integrity it had there from resume.p1 / resume.p2.
      worldPoiLatch = resume.poiId || null;
      if (sim.p2 && resume.p2 && resume.p2.wrecked) {
        sim.p2.exploded = true;
        sim.p2.dnfReason = resume.p2.dnfReason;
        nullifyWorldPlayerSpeed(sim.p2);
      }
      gameState.worldStopPoi = null;
      gameState.worldStopEvent = null;
      gameState.worldStopP2HomeId = null;
      gameState.shopRepair = false;
      if (!gameState.worldFenceBrokenUids) gameState.worldFenceBrokenUids = new Set();
    } else {
      worldClockAcc = 0;
      // Spawn sits on the garage or Inn POI — latch so we don't immediately re-enter.
      worldPoiLatch = findPoiForPlace(spawn === 'inn' ? 'inn' : 'garage', gameState.worldPois).id;
      if (gameState.worldFenceBrokenUids) gameState.worldFenceBrokenUids.clear();
      else gameState.worldFenceBrokenUids = new Set();
    }
    initCameraBehindRacer(gameState.camera, gameState.player);
    if (gameState.player2) initCameraBehindRacer(gameState.camera2, gameState.player2);
    resetDoodadRuntime(gameState.doodadRuntime, gameState.currentMap);
    gameState.mode = 'RACING';
    raceLoadingReturnMode = null;
    syncUICanvasVisibility();
    return true;
  } catch (err) {
    console.error(err);
    careerOuting = false;
    cancelRaceLoading(true);
    audio.playMenuError();
    return false;
  }
}

function teardownWorldToHub() {
  worldClockAcc = 0;
  worldPoiLatch = null;
  worldPoiIntegrity = null;
  gameState.worldStopPoi = null;
  gameState.shopRepair = false;
  if (gameState.worldFenceBrokenUids) gameState.worldFenceBrokenUids.clear();
  gameState.sessionMode = 'TOURNAMENT';
  gameState.racers = [];
  gameState.player = null;
  gameState.player2 = null;
  gameState.simState = null;
}

function returnToGarageHub() {
  teardownWorldToHub();
  setHubRoom('main');
}

/** Midnight and quiz overnight: later days wake at the Inn. */
function returnToCareerHome() {
  teardownWorldToHub();
  if (careerHasInnHome()) openInnHome();
  else setHubRoom('main');
}

/** Out of bounds or wrecked players' cars on the master map. */
function worldWreckedRacers() {
  return [gameState.player, gameState.player2Active ? gameState.player2 : null].filter((r) => r && r.exploded);
}

/** The car the open world follows (clock, stops): Player 1's, or Player 2's once Player 1 is out. */
function worldLeadRacer() {
  const p = gameState.player;
  const p2 = gameState.player2Active ? gameState.player2 : null;
  return p && p.exploded && p2 && !p2.exploded ? p2 : p;
}

function getWorldDriveLiveBuild() {
  return (gameState.player && gameState.player.liveBuild) || worldDriveBuild || null;
}

/** True when the car can't be driven (wrecked, no power output or broken steering; see isVehicleDead). */
function worldDriveNeedsTow() {
  const p = gameState.player;
  const p2 = gameState.player2Active ? gameState.player2 : null;
  // Total wreck / OOB leaves the car undrivable — pause must offer TOW HOME.
  if ((p && p.exploded) || (p2 && p2.exploded)) return true;
  return buildIsDead(getWorldDriveLiveBuild(), p);
}

/**
 * LEAVE at a stop becomes TOW HOME only when Player 1's own car can't drive on; a wrecked
 * Player 2 is left out on the map (the pause menu still offers the tow).
 */
function worldStopNeedsTow() {
  const p = gameState.player;
  return Boolean(p && p.exploded) || buildIsDead(getWorldDriveLiveBuild(), p);
}

/**
 * Pause offers TOW HOME anywhere on the map for a DEAD car or any broken part. World stops use
 * worldStopNeedsTow, so LEAVE stays LEAVE while the car still drives.
 */
function worldPauseOffersTow() {
  if (worldDriveNeedsTow()) return true;
  const p2 = gameState.player2Active ? gameState.player2 : null;
  return collectBrokenPartUidsFromBuild(getWorldDriveLiveBuild()).length > 0
    || collectBrokenPartUidsFromBuild(p2 && p2.liveBuild).length > 0;
}

/** True when a build is DEAD. `racer` (when it is on track) knows which end of broken axles failed. */
function buildIsDead(build, racer = null) {
  if (!build) return false;
  return isVehicleDead(computeBuildStats(build, { axleBrokenEnd: racer ? racer.axleBrokenEnd : 0 }));
}

/**
 * True once a car that was driven to this track stop has gone out of bounds in a Time Trial.
 * Remembered on worldTimeTrialReturn until the visit ends, so RETRY or CHANGE CAR can't bring
 * LEAVE back.
 */
function timeTrialWentOob() {
  const ret = worldTimeTrialReturn;
  if (!ret) return false;
  if (!ret.oob && gameState.sessionMode === 'TIME_TRIAL') {
    const p2On = gameState.player2Active;
    const parkedIds = [worldDriveBuild, p2On ? worldDriveP2Build : null]
      .filter((b) => b && !b.isMinivan)
      .map((b) => b.id);
    ret.oob = [gameState.player, p2On ? gameState.player2 : null].some((r) => Boolean(
      r && r.exploded && r.dnfReason === DNF_REASONS.OOB && r.liveBuild && parkedIds.includes(r.liveBuild.id)
    ));
  }
  return Boolean(ret.oob);
}

/**
 * True when leaving the current Time Trial has to be TOW HOME instead of LEAVE: a car driven to
 * the track stop went out of bounds, or it would be parked there DEAD.
 */
function timeTrialReturnNeedsTow() {
  if (!worldTimeTrialReturn || !worldTimeTrialReturn.p1 || !worldDriveBuild) return false;
  if (timeTrialWentOob()) return true;
  if (worldDriveBuild.isMinivan) return false;
  if (activeRaceSession && !activeRaceSession.settled) {
    // Soft-locked players get this run's damage back when it settles.
    if (playerStore.getCareer()?.softLocked) return false;
    // Breaks from this run may not have reached the save yet.
    const live = gameState.player && gameState.player.liveBuild;
    if (live && live.id === worldDriveBuild.id && buildIsDead(live, gameState.player)) return true;
  }
  return buildIsDead(getWorldDriveStoreBuild());
}

/** Red tow (outside the town fence): say where it goes and what it costs first. */
function confirmRedTow(onConfirm, lead = '') {
  let why = 'Your car has broken parts.';
  if (timeTrialWentOob()) why = 'Your car went out of bounds.';
  else if (worldTimeTrialReturn || worldDriveNeedsTow()) why = "Your car can't be driven.";
  const career = playerStore.getCareer();
  const toInn = towEndsDay(career);
  let cost = 'The tow gets you there at 9:00 PM. ';
  if (toInn) cost = 'It is past 9:00 PM, so the tow ends the day and you wake up at the Inn. ';
  else if (career.softLocked) cost = '';
  openConfirmModal({
    badge: 'TOW HOME?',
    title: toInn ? 'TOW TO THE INN?' : 'TOW TO CEDAR VALLEY GARAGE?',
    desc: `${lead}${why} ${cost}All damage stays.`,
    confirmLabel: 'TOW HOME',
    confirmVariant: 'danger',
    onConfirm,
  });
}

/** Pause TOW HOME on the master map (see worldPauseOffersTow): always confirmed. */
function confirmWorldPauseTowHome() {
  if (!worldPlayerInTownFence()) {
    confirmRedTow(() => executeWorldTowHome());
    return;
  }
  confirmTownTow(() => executeWorldTowHome());
}

/** TOW HOME out of a Time Trial: the kind of tow depends on where the car was parked. */
function confirmTimeTrialTow(onConfirm, lead = '') {
  const { p1 } = worldTimeTrialReturn;
  if (isInTimeStop(p1.x, p1.y)) confirmTownTow(onConfirm, lead);
  else confirmRedTow(onConfirm, lead);
}

/** Blue tow (inside the town fence): free and instant. */
function confirmTownTow(onConfirm, lead = '') {
  openConfirmModal({
    badge: 'TOW HOME?',
    title: 'TOW TO CEDAR VALLEY GARAGE?',
    desc: `${lead}This tow is free and no time passes. Parts broken in town are repaired. Parts broken outside town stay broken.`,
    confirmLabel: 'TOW HOME',
    confirmVariant: 'primary',
    onConfirm,
  });
}

/** Leave a Cedar Valley stop for the open road, or by tow when the car is DEAD. */
function leaveWorldStopOrTow() {
  if (!worldStopNeedsTow()) leaveWorldStop();
  else if (worldPlayerInTownFence()) executeWorldTowHome();
  else confirmRedTow(() => executeWorldTowHome());
}

function worldStopLeaveButton() {
  const tow = worldStopNeedsTow();
  return {
    label: tow ? 'TOW HOME' : 'LEAVE',
    variant: tow && worldPlayerInTownFence() ? 'info' : 'danger',
    onClick: () => leaveWorldStopOrTow(),
  };
}

/** True when the open shop / Dock / garage screen's BACK button leads straight to the master map. */
function menuBackLeavesToWorld() {
  if (gameState.sessionMode !== 'WORLD' || !gameState.worldStopPoi) return false;
  const toWorld = (mode) => mode === 'WORLD' || mode === 'WORLD_STOP';
  const m = gameState.mode;
  if (m === 'DOCK') return toWorld(gameState.dockReturnMode);
  if (m === 'FACEPLACE' || m === 'RAINFOREST') return toWorld(returnModeFromShop);
  if (m === 'GARAGE') return toWorld(returnModeFromGarage) || Boolean(gameState.shopRepair);
  return false;
}

/** No car on the road can go on: only a tow gets the players home. */
function worldNobodyCanDrive() {
  if (!worldStopNeedsTow()) return false;
  const p2 = gameState.player2Active ? gameState.player2 : null;
  return !p2 || Boolean(p2.exploded) || buildIsDead(p2.liveBuild, p2);
}

/** Whether a tow would be the free one: judged on the wrecked cars, or Player 1's when none is. */
function worldPlayerInTownFence() {
  const wrecked = worldWreckedRacers();
  const cars = wrecked.length > 0 ? wrecked : [gameState.player];
  return cars.every((r) => Boolean(r && isInTimeStop(r.x, r.y)));
}

/** The store's current copy of the world car (worldDriveBuild goes stale after a server refresh). */
function getWorldDriveStoreBuild() {
  if (!worldDriveBuild || worldDriveBuild.isMinivan) return worldDriveBuild;
  const fresh = playerStore.getBuilds().find((b) => b && b.id === worldDriveBuild.id);
  if (fresh) worldDriveBuild = fresh;
  return worldDriveBuild;
}

function findStorePartByUid(uid, worldBuild = worldDriveBuild) {
  const build = worldBuild === worldDriveBuild
    ? getWorldDriveStoreBuild()
    : playerStore.getBuilds().find((b) => b && worldBuild && b.id === worldBuild.id);
  if (!uid || !build || !build.parts) return null;
  const parts = build.parts;
  for (const key of Object.keys(parts)) {
    const slot = parts[key];
    if (Array.isArray(slot)) {
      for (const inst of slot) {
        if (inst && inst.uid === uid) return inst;
      }
    } else if (slot && slot.uid === uid) {
      return slot;
    }
  }
  return null;
}

function syncWorldBrokenUidToStore(uid, worldBuild = worldDriveBuild) {
  if (!uid || !worldBuild || worldBuild.isMinivan) return;
  const storeInst = findStorePartByUid(uid, worldBuild);
  if (storeInst) storeInst.broken = true;
}

function collectBrokenPartUidsFromBuild(build) {
  const uids = [];
  if (!build || !build.parts) return uids;
  const parts = build.parts;
  for (const key of Object.keys(parts)) {
    const slot = parts[key];
    if (Array.isArray(slot)) {
      for (const inst of slot) {
        if (inst && inst.uid && inst.broken) uids.push(inst.uid);
      }
    } else if (slot && slot.uid && slot.broken) {
      uids.push(slot.uid);
    }
  }
  return uids;
}

function copyBrokenConditionFromStore(liveBuild, storeBuild) {
  if (!liveBuild || !storeBuild) return;
  const storeParts = getAllInstalledParts(storeBuild);
  for (const inst of getAllInstalledParts(liveBuild)) {
    const src = storeParts.find((p) => p && p.uid === inst.uid);
    if (!src || !src.broken) continue;
    inst.broken = true;
    if (src.fubar) inst.fubar = true;
    else delete inst.fubar;
    if (src.repairProgress) inst.repairProgress = src.repairProgress;
  }
}

/**
 * Everything broken on the cars on the road, for the server. `townUids` broke inside the town
 * fence. Null while no open-world car is being driven, which leaves the saved damage alone.
 */
function worldDamageReport() {
  if (gameState.sessionMode !== 'WORLD') return null;
  const fence = gameState.worldFenceBrokenUids;
  const cars = [[gameState.player, worldDriveBuild]];
  if (gameState.player2Active) cars.push([gameState.player2, worldDriveP2Build]);
  return cars
    .filter(([racer, build]) => racer && racer.liveBuild && build && !build.isMinivan)
    .map(([racer, build]) => {
      const uids = collectBrokenPartUidsFromBuild(racer.liveBuild);
      return { buildId: build.id, uids, townUids: uids.filter((uid) => fence && fence.has(uid)) };
    });
}

/** The server decides how badly a part broke: copy that onto the cars being driven. */
function refreshWorldBuildsFromStore() {
  if (gameState.sessionMode !== 'WORLD') return;
  copyBrokenConditionFromStore(gameState.player && gameState.player.liveBuild, getWorldDriveStoreBuild());
  if (!worldDriveP2Build || worldDriveP2Build.isMinivan) return;
  const fresh = playerStore.getBuilds().find((b) => b && b.id === worldDriveP2Build.id);
  if (fresh) worldDriveP2Build = fresh;
  copyBrokenConditionFromStore(gameState.player2 && gameState.player2.liveBuild, worldDriveP2Build);
}

function refreshWorldDriveCargoWeight(racer = gameState.player) {
  if (!racer || gameState.sessionMode !== 'WORLD') return;
  const build = racer.liveBuild || worldDriveBuild;
  if (!build) return;
  const cargoWeightLbs = cargoWeightForBuild(playerCargoState(), build);
  racer.cargoWeightLbs = cargoWeightLbs;
  const newStats = computeBuildStats(build, { cargoWeightLbs, axleBrokenEnd: racer.axleBrokenEnd });
  racer.spec = applyBuildToSpec(racer.baseSpec || racer.spec, newStats);
}

function recomputeWorldPlayerFromLiveBuild(racer) {
  if (!racer || !racer.liveBuild) return;
  clearRepairedEnds(racer);
  const newStats = computeBuildStats(racer.liveBuild, {
    cargoWeightLbs: racer.cargoWeightLbs || cargoWeightForBuild(playerCargoState(), racer.liveBuild),
    axleBrokenEnd: racer.axleBrokenEnd,
  });
  const newSpec = applyBuildToSpec(racer.baseSpec || racer.spec, newStats);
  racer.spec = newSpec;
  racer._partHooks = newStats._compiledHooks || null;
  racer.capabilities = { ...(newStats.capabilities || {}) };
  racer.drivetrainMode = newSpec.drivetrainMode;
  racer.hasLightBar = Boolean(newSpec.hasLightBar);
  racer.hasCucarachaHorn = Boolean(newSpec.hasCucarachaHorn);
  racer.hasSnorkel = Boolean(newSpec.hasSnorkel);
  racer.brokenPartLabels = computeBrokenPartLabels(racer.liveBuild, racer);
  if (Array.isArray(racer.brokenPartUids)) {
    racer.brokenPartUids = racer.brokenPartUids.filter((uid) => {
      const parts = racer.liveBuild.parts || {};
      for (const key of Object.keys(parts)) {
        const slot = parts[key];
        if (Array.isArray(slot)) {
          if (slot.some((p) => p && p.uid === uid && p.broken)) return true;
        } else if (slot && slot.uid === uid && slot.broken) {
          return true;
        }
      }
      return false;
    });
  }
}

/** A shop repaired an installed part: fix it on the car being driven too, not only in the save. */
function syncWorldRepairToLiveCars(uid) {
  if (!uid || gameState.sessionMode !== 'WORLD') return;
  for (const racer of [gameState.player, gameState.player2]) {
    const parts = racer && racer.liveBuild && racer.liveBuild.parts;
    if (!parts) continue;
    const inst = Object.values(parts).flat().find((p) => p && p.uid === uid && p.broken);
    if (!inst) continue;
    markPartRepaired(inst);
    recomputeWorldPlayerFromLiveBuild(racer);
  }
  if (gameState.worldFenceBrokenUids) gameState.worldFenceBrokenUids.delete(uid);
}

let worldTowInFlight = false;
let worldClockFlushInFlight = false;
let midnightReturnInFlight = false;

/**
 * Connection to the game server, for signed-in players. The server is told where the player is:
 * on every move between places, on every break, and as a heartbeat. When it stops answering, the
 * game freezes under a countdown; if that runs out, back to the start screen.
 */
const serverLink = new ServerLink({
  ping: () => playerStore.ping(),
  isActive: () => isLoggedIn && gameState.mode !== 'GATE' && gameState.mode !== 'LOADING',
  onChange: (waiting) => {
    keys.clear();
    mobileInput.neutralize();
    if (waiting) {
      audio.pauseRaceSounds(0.03);
      reconnectOverlay.show(serverLink.secondsLeft());
    } else {
      reconnectOverlay.hide();
    }
  },
  onLost: dropToStartScreen,
});
const reconnectOverlay = new ReconnectOverlay(viewportEl);
setNoAnswerHandler(() => serverLink.check());

/** How often the position is compared with what the server last heard (ms). */
const CAREER_REPORT_POLL_MS = 250;
/** True from driving out of career home until landing back in it. */
let careerOuting = false;
let careerReportChain = Promise.resolve();
let careerReportsPending = 0;
let careerReportSentKey = null;
let careerReportCheckedAt = 0;
let careerReportDirty = false;
/** The outing was cut off: load the career again before playing on. */
let careerResyncNeeded = false;

setInterval(() => {
  // A timer, not the frame loop, so a hidden tab keeps reporting in.
  if (!serverLink.isActive() || serverLink.waiting || careerReportsPending > 0) return;
  if (careerOuting) checkInCareer();
  else serverLink.check();
}, CAREER_AWAY_HEARTBEAT_MS);

/** Where the player is now, or null in screens that don't say (the last report stands). */
function careerLocationReport() {
  if (!careerOuting) {
    if (!isCareerHomeMode()) return null;
    return { away: false, place: gameState.mode === 'INN_HUB' ? 'inn' : 'garage', inTown: true, dead: false };
  }
  const poi = gameState.worldStopPoi;
  const report = { away: true, place: poi ? poi.placeId : 'road', inTown: false, dead: false };
  if (gameState.sessionMode === 'WORLD' && gameState.player) {
    report.inTown = worldPlayerInTownFence();
    report.dead = worldNobodyCanDrive();
    // Parked at a stop the cars can't break, and a shop may be repairing them right now.
    if (!poi) report.damage = worldDamageReport();
  } else if (gameState.sessionMode === 'TIME_TRIAL' && worldTimeTrialReturn && worldTimeTrialReturn.p1) {
    report.inTown = isInTimeStop(worldTimeTrialReturn.p1.x, worldTimeTrialReturn.p1.y);
    report.dead = timeTrialReturnNeedsTow();
  }
  return report;
}

/**
 * Report the position and wait for the answer, in order with every other report. Resolves false
 * when the connection is gone: the player is at the start screen and the caller must stop.
 */
function checkInCareer(extra = null) {
  if (!isLoggedIn) return Promise.resolve(true);
  const epoch = serverLink.epoch;
  careerReportsPending += 1;
  const run = careerReportChain.then(async () => {
    if (epoch !== serverLink.epoch) return false;
    const base = careerLocationReport();
    if (!base && !extra) return true;
    const report = { ...(base || { away: careerOuting }), ...extra };
    try {
      await serverLink.request(() => playerStore.reportLocation(report));
    } catch (err) {
      if (err instanceof ServerLinkLostError) return false;
      // Answered, but refused: play on, the next report carries the same facts.
      console.error('Career position report refused', err);
      return true;
    }
    if (!extra) careerReportSentKey = JSON.stringify(report);
    if (report.damage) refreshWorldBuildsFromStore();
    return true;
  }).finally(() => { careerReportsPending -= 1; });
  careerReportChain = run.catch(() => {});
  return run;
}

/** Per frame: report a changed position, and explain a reconnect penalty once back at the hub. */
function syncCareerLocation(now) {
  if (!isLoggedIn || gameState.mode === 'GATE' || gameState.mode === 'LOADING') return;
  if (careerOuting && isCareerHomeMode() && !innIsVisit()) careerOuting = false;
  if (careerReportsPending === 0 && (careerReportDirty || now - careerReportCheckedAt >= CAREER_REPORT_POLL_MS)) {
    careerReportCheckedAt = now;
    careerReportDirty = false;
    const report = careerLocationReport();
    if (report && JSON.stringify(report) !== careerReportSentKey) checkInCareer();
  }
  showReconnectPenalty();
}

function showReconnectPenalty() {
  const penalty = playerStore.pendingReconnectPenalty;
  if (!penalty || !isCareerHomeMode()) return;
  if (sponsorModal || activeConfirm || settingsModal) return;
  playerStore.pendingReconnectPenalty = null;
  // A penalty that ran past midnight is reported by the Morning Report instead.
  if (penalty.advancedDay) return;
  const clock = formatCareerClock(playerStore.getCareer());
  let title = `+${penalty.hours} HOURS`;
  let desc = `You left Cedar Valley mid-outing (page refresh or disconnect). Getting back to Cedar Valley Garage cost ${penalty.hours} hours. It is now ${clock}.`;
  if (penalty.kind === 'race') {
    const eventName = penalty.raceMode === 'TOURNAMENT' ? 'tournament' : 'contest';
    title = 'RACE OVER';
    desc = `You lost connection during the ${eventName}. It ran on without you, and the day's racing is done. It is now ${clock}.`;
  } else if (penalty.kind === 'tow') {
    title = 'TOWED HOME';
    desc = `Your car could not be driven when you left, so it was towed to Cedar Valley Garage. All damage stays. It is now ${clock}.`;
  }
  openConfirmModal({ badge: 'LOST CONNECTION', title, desc, confirmLabel: 'OK', onConfirm: () => {} });
}

/** The server stayed away, the session ended, or a live race was cut off: back to the start screen. */
function dropToStartScreen(reason) {
  reconnectOverlay.hide();
  garage.setPitStop(null);
  restoreRaceExtrasAfterSession();
  resetRaceInputLog(null);
  teardownWorldToHub();
  careerOuting = false;
  careerReportSentKey = null;
  careerResyncNeeded = true;
  worldTimeTrialReturn = null;
  worldDriveBuild = null;
  worldDriveP2Build = null;
  activeQuiz = null;
  activeQuizCallback = null;
  quizState = null;
  quizReturnHomeAfterClose = false;
  dialogueSession = null;
  sponsorModal = false;
  finishData = null;
  finishScreenSeq += 1;
  pendingFinishSubmission = null;
  gameState.tournament = null;
  gameState.contest = null;
  gameState.gazetteView = null;
  raceLoadingReturnMode = null;
  raceLoadingAwaitingServerSync = false;
  if (reason === 'session') applyGuestSession();
  exitToGate();
  let desc = 'The server did not answer in time. Your career is saved up to the moment the connection dropped. Press START to reconnect.';
  if (reason === 'session') desc = 'Your login has ended. Your career is saved up to that moment. Log in again to continue.';
  else if (reason === 'race') desc = 'The connection dropped during the race, so the race could not go on. Press START to return to your career.';
  openConfirmModal({ badge: 'DISCONNECTED', title: 'LOST CONNECTION', desc, confirmLabel: 'OK', onConfirm: () => {} });
}

/** Force the player out of Cedar Valley into career home when the calendar rolls at midnight. */
async function sendHomeAtMidnight({ fromQuiz = false } = {}) {
  if (midnightReturnInFlight) return;
  const inWorld = gameState.sessionMode === 'WORLD'
    || gameState.mode === 'WORLD_STOP'
    || gameState.mode === 'DOCK'
    || (gameState.mode === 'PAUSED' && gameState.sessionMode === 'WORLD')
    || (gameState.mode === 'RACING' && gameState.sessionMode === 'WORLD');
  notices.garage = 'Midnight — a new day begins.';
  if (!inWorld && !fromQuiz) {
    garage.syncUI();
    return;
  }
  midnightReturnInFlight = true;
  try {
    if (activeQuiz) {
      activeQuiz = null;
      activeQuizCallback = null;
      quizState = null;
    }
    if (gameState.sessionMode === 'WORLD') {
      const home = careerHasInnHome() ? 'inn' : 'garage';
      if (!await checkInCareer({ away: false, place: home, damage: worldDamageReport() })) return;
      careerOuting = false;
    }
    returnToCareerHome();
    garage.syncUI();
  } finally {
    midnightReturnInFlight = false;
  }
}

async function executeWorldTowHome({ inTown = worldPlayerInTownFence() } = {}) {
  if (worldTowInFlight) return;
  worldTowInFlight = true;
  const epoch = serverLink.epoch;
  try {
    // Blue tow: the server repairs the fence breaks; parts broken outside the fence stay broken. It
    // is free and silent: no time passes and nothing goes in tomorrow's Morning Report.
    // Red tow: all damage kept. To the garage at 9:00 PM, or after that the Inn the next morning.
    const damage = worldDamageReport();
    const repaired = inTown && gameState.worldFenceBrokenUids ? gameState.worldFenceBrokenUids.size : 0;
    const tick = inTown ? null : await flushWorldClock();
    // Midnight on the last clock tick already started the next day: the tow passes no more time.
    let nextDay = Boolean(tick && tick.advancedDay);
    if (isLoggedIn) {
      const tow = {
        inTown,
        passTime: !inTown && !nextDay,
        opId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        damage,
      };
      // Reports already on their way must not land after the tow.
      await careerReportChain;
      if (epoch !== serverLink.epoch) return;
      const res = await serverLink.request(() => playerStore.towHome(tow));
      if (res && res.advancedDay) nextDay = true;
    }
    careerOuting = false;
    if (nextDay) returnToCareerHome();
    else returnToGarageHub();
    if (repaired > 0) {
      notices.garage = `Towed to Cedar Valley Garage. ${repaired} part${repaired === 1 ? '' : 's'} broken in town repaired.`;
    }
    garage.syncUI();
  } catch (err) {
    // Lost connection: already at the start screen. Refused: still on the road, the tow can be tried again.
    if (err instanceof ServerLinkLostError) return;
    console.error('World tow failed', err);
    audio.playMenuError();
  } finally {
    worldTowInFlight = false;
  }
}

async function flushWorldClock(forceMinutes = null) {
  const minutes = forceMinutes != null ? forceMinutes : Math.floor(worldClockAcc);
  if (!(minutes > 0) || !isLoggedIn) {
    worldClockAcc = Math.max(0, worldClockAcc - minutes);
    return { advancedDay: false };
  }
  if (worldClockFlushInFlight || midnightReturnInFlight) {
    return { advancedDay: false };
  }
  worldClockFlushInFlight = true;
  worldClockAcc -= minutes;
  try {
    const resp = await fetch('/api/career/tick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ minutes }),
    });
    const data = await resp.json().catch(() => null);
    if (resp.ok && data && data.player) playerStore.applyServerState(data.player);
    const advancedDay = Boolean(resp.ok && data && data.advancedDay);
    if (advancedDay) await sendHomeAtMidnight();
    if (resp.status === 401) serverLink.check();
    return { advancedDay, notices: (data && data.notices) || [] };
  } catch (err) {
    console.error('Career clock tick failed', err);
    // The time still counts once the server is back.
    worldClockAcc += minutes;
    serverLink.check();
    return { advancedDay: false };
  } finally {
    worldClockFlushInFlight = false;
  }
}

let ticketVisitFlushInFlight = false;
let ticketVisitAccSec = 0;

async function flushTicketVisits(dt) {
  const sim = gameState.simState;
  if (!sim || !sim.worldRules) return;
  const career = playerStore.getCareer();
  sim.ticketCtx = makeTicketVisitContext(career, { raceHold: Boolean(activeRaceSession) });
  ticketVisitAccSec += Math.max(0, Number(dt) || 0);
  const visits = takeTicketLivePending(sim);
  const raiseFlag = Boolean(sim.ticketRaiseLive);
  if (raiseFlag) sim.ticketRaiseLive = false;
  if (!isLoggedIn || ticketVisitFlushInFlight) {
    if (visits) sim.ticketLivePending = (sim.ticketLivePending || 0) + visits;
    if (raiseFlag) sim.ticketRaiseLive = true;
    return;
  }
  if (visits <= 0 && !raiseFlag && ticketVisitAccSec < 2) return;
  const seconds = ticketVisitAccSec;
  ticketVisitAccSec = 0;
  ticketVisitFlushInFlight = true;
  try {
    const resp = await fetch('/api/career/ticket-visit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ visits, seconds, raiseFlag }),
    });
    const data = await resp.json().catch(() => null);
    if (!(resp.ok && data && data.ok) && visits) sim.ticketLivePending = (sim.ticketLivePending || 0) + visits;
  } catch (err) {
    console.error('Track ticket report failed', err);
    if (visits) sim.ticketLivePending = (sim.ticketLivePending || 0) + visits;
  } finally {
    ticketVisitFlushInFlight = false;
  }
}

function nullifyWorldPlayerSpeed(racer) {
  if (!racer) return;
  racer.speed = 0;
  racer.vx = 0;
  racer.vy = 0;
  racer.vz = 0;
}

function restoreGarageIntegrity(racer) {
  if (!racer) return;
  racer.integrity = 100;
}

function clampIntegrity(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.min(100, n)) : 100;
}

/** Snapshot each world car's integrity on arrival at a track POI. */
function recordTrackPoiIntegrity(poi) {
  const p1 = gameState.player;
  const p2 = gameState.player2Active ? gameState.player2 : null;
  const rec = { poiId: poi.id, p1: null, p2: null, byBuild: {} };
  if (p1) {
    rec.p1 = clampIntegrity(p1.integrity);
    if (worldDriveBuild && !worldDriveBuild.isMinivan) rec.byBuild[worldDriveBuild.id] = rec.p1;
  }
  if (p2) {
    rec.p2 = clampIntegrity(p2.integrity);
    if (worldDriveP2Build && !worldDriveP2Build.isMinivan) rec.byBuild[worldDriveP2Build.id] = rec.p2;
  }
  worldPoiIntegrity = rec;
}

/** Leaving a track POI puts each world car back at its arrival integrity. */
function restoreTrackPoiIntegrity(poi) {
  const rec = worldPoiIntegrity;
  worldPoiIntegrity = null;
  if (!rec || !poi || rec.poiId !== poi.id || gameState.sessionMode !== 'WORLD') return;
  if (gameState.player && rec.p1 != null) gameState.player.integrity = rec.p1;
  if (gameState.player2Active && gameState.player2 && rec.p2 != null) gameState.player2.integrity = rec.p2;
}

/** Integrity map sent with a contest/tournament start from the current track POI (null elsewhere). */
function trackPoiStartIntegrity() {
  const poi = gameState.worldStopPoi;
  if (!worldPoiIntegrity || !poi || poi.kind !== 'track' || worldPoiIntegrity.poiId !== poi.id) return null;
  return Object.keys(worldPoiIntegrity.byBuild).length > 0 ? { ...worldPoiIntegrity.byBuild } : null;
}

function leaveWorldStop() {
  const poi = gameState.worldStopPoi;
  if (poi && poi.kind === 'track') restoreTrackPoiIntegrity(poi);
  worldPoiLatch = poi ? poi.id : null;
  gameState.worldStopPoi = null;
  gameState.worldStopEvent = null;
  gameState.worldStopP2HomeId = null;
  gameState.shopRepair = false;
  gameState.mode = 'RACING';
  careerReportDirty = true; // back on the road: check in now
  syncUICanvasVisibility();
}

/** The world holds still while the server confirms the arrival. */
let worldStopOpening = false;

/** Enter a Cedar Valley POI by opening its destination menu directly (no enter/leave gate). */
async function openWorldStop(poi) {
  if (!poi || worldStopOpening) return;
  worldStopOpening = true;
  try {
    const tick = await flushWorldClock();
    if (tick && tick.advancedDay) return;
    const home = poi.kind === 'garage';
    const arrived = await checkInCareer({
      away: !home,
      place: poi.placeId,
      // One player drove home while the other was out: only the damage from outside town stays.
      mendTown: home && worldWreckedRacers().length > 0,
    });
    if (!arrived || gameState.sessionMode !== 'WORLD') return;
  } finally {
    worldStopOpening = false;
  }
  nullifyWorldPlayerSpeed(gameState.player);
  if (gameState.player2Active) nullifyWorldPlayerSpeed(gameState.player2);
  gameState.worldStopPoi = poi;
  gameState.worldStopEvent = null;
  // P2 can't open a stop, but their car (and its cargo/trailer) counts if it is parked here too.
  const p2Car = gameState.player2Active ? gameState.player2 : null;
  gameState.worldStopP2HomeId = (p2Car && worldDriveP2Build && !worldDriveP2Build.isMinivan
    && findPoiAt(p2Car.x, p2Car.y, gameState.worldPois) === poi)
    ? worldDriveP2Build.id
    : null;
  menuNav.hubIdx = 0;

  if (poi.kind === 'garage') {
    garage.syncUI();
    worldPoiIntegrity = null;
    restoreGarageIntegrity(gameState.player);
    if (gameState.player2Active) restoreGarageIntegrity(gameState.player2);
    setHubRoom('main');
    return;
  }
  if (poi.kind === 'inn') {
    openInnVisit();
    return;
  }
  if (poi.kind === 'job') {
    // Freeze under WORLD_STOP while the job quiz overlays; closing the quiz resumes the world.
    gameState.mode = 'WORLD_STOP';
    syncUICanvasVisibility();
    openJobQuiz();
    return;
  }
  if (isBusinessPoi(poi) && !isBusinessOpen(playerStore.getCareer())) {
    // After hours: show the CLOSED sign instead of the shop, focused on LEAVE.
    menuNav.hubIdx = 1;
    gameState.mode = 'WORLD_STOP';
    syncUICanvasVisibility();
    return;
  }
  if (poi.kind === 'gravel') {
    openDock(false, 'WORLD', 'repair');
    return;
  }
  if (poi.kind === 'dusty') {
    openDock(true, 'WORLD');
    return;
  }
  if (poi.kind === 'mark') {
    openRainforest('WORLD', 'mark');
    return;
  }
  if (poi.kind === 'ace') {
    openRainforest('WORLD', 'ace');
    return;
  }
  // Track stops keep a destination picker (tournament / contest / time trial).
  if (poi.kind === 'track') recordTrackPoiIntegrity(poi);
  gameState.mode = 'WORLD_STOP';
  syncUICanvasVisibility();
}

/**
 * Heavy Metal prices come from the server (live class job pay x repair questions), keyed by part uid.
 * Reloaded when the shop opens, after each repair, and right before the confirmation modal.
 */
let repairQuotes = {};
let repairQuotesLoading = null;

function loadRepairQuotes() {
  if (repairQuotesLoading) return repairQuotesLoading;
  repairQuotesLoading = fetch('/api/shop/repair-quotes', { credentials: 'same-origin' })
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((data) => {
      repairQuotes = (data && data.quotes) || {};
      return repairQuotes;
    })
    .catch(() => repairQuotes)
    .finally(() => { repairQuotesLoading = null; });
  return repairQuotesLoading;
}

/** Sprite body + livery for chassis tiles in the Dock grid. */
function dockChassisIcon(chassisId, colorIdx) {
  const ch = CHASSIS_CATALOG[chassisId];
  return ch ? { body: ch.body, colorIdx } : {};
}

function cargoGridItem(state, item, loaded) {
  let partId = null;
  let icon = {};
  if (item.kind === 'part') {
    const inst = (state.inventory || []).find((p) => p && p.uid === item.uid);
    partId = inst ? inst.partId : item.partId || null;
  } else if (item.kind === 'chassis') {
    const build = (state.builds || []).find((b) => b && b.id === item.buildId);
    if (build) icon = dockChassisIcon(build.chassisId, getBuildColorIdx(build));
  }
  return {
    ...item,
    ...icon,
    partId,
    loaded: Boolean(loaded),
    highlight: Boolean(loaded),
    id: item.uid || item.buildId,
    inspect: [
      item.name,
      item.quality ? String(item.quality) : '',
      item.fubar ? 'FUBAR' : (item.broken ? 'BROKEN' : ''),
      loaded ? 'IN THIS CONTAINER' : 'LOOSE',
      `${item.cargo || 1} CARGO`,
      loaded ? 'SELECT TO UNLOAD' : 'SELECT TO LOAD',
    ].filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// Dock > CRATED: bare chassis kept as Formbar inventory items.
// Opening the Dock reads Formbar; load/unload only touch the save;
// leaving the Dock settles the difference with Formbar.
// ---------------------------------------------------------------------------

function cratedContainerView() {
  const c = gameState.crated;
  let detail = 'LOADING';
  const inspect = ['CRATED', 'BARE CHASSIS IN YOUR FORMBAR INVENTORY', 'NO LIMIT • USES NO GARAGE SPACE'];
  if (c && c.status === 'ready') detail = `${crateTotal(c.counts)} CRATES`;
  else if (c && c.status === 'error') {
    detail = 'OFFLINE';
    inspect.push(String(c.error || 'FORMBAR UNAVAILABLE').toUpperCase());
  }
  if (!c || c.status !== 'error') {
    inspect.push(`UNLOADS AS ${CRATED_UNLOAD_QUALITY}`, 'SYNCS WITH FORMBAR WHEN YOU LEAVE');
  }
  return { key: CRATED_KEY, kind: 'crated', name: 'CRATED', holds: 'crated', detail, inspect };
}

function cratedInventoryRows(state) {
  const c = gameState.crated;
  if (!c || c.status === 'loading') return { items: [], emptyText: 'READING FORMBAR...' };
  if (c.status === 'error') return { items: [], emptyText: 'FORMBAR OFFLINE' };
  const items = [];
  for (const crate of CRATE_ITEMS) {
    const qty = (c.counts && c.counts[crate.key]) || 0;
    const livery = LIVERY_COLORS[crate.colorIdx] || LIVERY_COLORS[0];
    for (let i = 0; i < qty; i++) {
      items.push({
        kind: 'crate',
        crateKey: crate.key,
        chassisId: crate.chassisId,
        colorIdx: crate.colorIdx,
        id: `${crate.key}#${i}`,
        ...dockChassisIcon(crate.chassisId, crate.colorIdx),
        name: crate.chassisName,
        quality: CRATED_UNLOAD_QUALITY,
        liveryHex: livery.hex,
        loaded: true,
        highlight: true,
        inspect: [
          `${crate.chassisName} (${crate.colorName})`,
          'IN FORMBAR INVENTORY',
          `UNLOADS AS ${CRATED_UNLOAD_QUALITY}`,
          `NEEDS ${CHASSIS_GARAGE_SPACE} GARAGE SPACE`,
          'SELECT TO UNLOAD',
        ],
      });
    }
  }
  for (const build of state.builds || []) {
    if (!build || build.listedForSale || build.stowedIn) continue;
    if (worldDriveBuild && worldDriveBuild.id === build.id) continue;
    if (!canCrateBuild(state, build).ok) continue;
    const ch = CHASSIS_CATALOG[build.chassisId];
    const livery = LIVERY_COLORS[getBuildColorIdx(build)] || LIVERY_COLORS[0];
    items.push({
      kind: 'chassis',
      buildId: build.id,
      id: build.id,
      ...dockChassisIcon(build.chassisId, getBuildColorIdx(build)),
      name: build.name || (ch ? ch.name : 'CHASSIS'),
      quality: build.chassisQuality,
      liveryHex: livery.hex,
      loaded: false,
      highlight: false,
      inspect: [
        build.name || 'CHASSIS',
        `${ch ? ch.name : build.chassisId} (${livery.name})`,
        `${build.chassisQuality || 'STANDARD'} • BARE`,
        build.chassisQuality && build.chassisQuality !== CRATED_UNLOAD_QUALITY
          ? `COMES BACK AS ${CRATED_UNLOAD_QUALITY}`
          : 'FREES GARAGE SPACE',
        'SELECT TO CRATE',
      ],
    });
  }
  return { items, emptyText: 'NO CRATES • ONLY BARE CHASSIS CAN BE CRATED' };
}

async function postCrated(action, body = {}) {
  let resp;
  let data = {};
  try {
    resp = await fetch(`/api/crated/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
    data = await resp.json().catch(() => ({}));
  } catch (err) {
    return { ok: false, error: 'Could not reach the server.' };
  }
  if (!resp.ok) return { ok: false, status: resp.status, error: data.error || 'Crate sync failed' };
  if (data.player) {
    playerStore.applyServerState(data.player);
    garage.syncUI();
  }
  return { ok: true, ...data };
}

async function openCratedSession() {
  gameState.crated = { status: 'loading', counts: {} };
  const result = await postCrated('open');
  if (gameState.mode !== 'DOCK') {
    // Left before Formbar answered: settle right away so nothing waits.
    if (result.ok) settleCratedSession();
    return;
  }
  gameState.crated = result.ok
    ? { status: 'ready', counts: result.counts || {} }
    : { status: 'error', counts: {}, error: result.error };
}

async function settleCratedSession() {
  const c = gameState.crated;
  gameState.crated = null;
  if (!c || c.status !== 'ready') return;
  const result = await postCrated('settle');
  if (!result.ok) {
    notices.garage = `Crates not synced yet: ${result.error}. They sync next time you open the Dock.`;
    return;
  }
  const parts = [];
  if (result.sent) parts.push(`sent ${result.sent} crate${result.sent === 1 ? '' : 's'} to Formbar`);
  if (result.received) parts.push(`took ${result.received} crate${result.received === 1 ? '' : 's'} from Formbar`);
  if (result.reclaimed) parts.push(`${result.reclaimed} unloaded chassis returned (crate no longer in Formbar)`);
  if (parts.length) notices.garage = `Crates: ${parts.join(', ')}.`;
}

async function handleCratedRow(row) {
  const c = gameState.crated;
  if (!c || c.status !== 'ready') {
    audio.playMenuError();
    return;
  }
  const result = row.kind === 'crate'
    ? await postCrated('unload', { chassisId: row.chassisId, colorIdx: row.colorIdx })
    : await postCrated('load', { buildId: row.buildId });
  if (!result.ok) {
    audio.playMenuError();
    notices.garage = result.error;
    return;
  }
  if (gameState.crated && gameState.crated.status === 'ready') gameState.crated.counts = result.counts || {};
  refreshWorldDriveCargoWeight(gameState.player);
  if (gameState.player2) refreshWorldDriveCargoWeight(gameState.player2);
  audio.playMenuSelect();
}

function buildCargoInventory(state) {
  const containers = listContainers(state).map((c) => {
    const used = cargoUsed(state, c.key);
    return {
      ...c,
      used,
      detail: c.locked ? `${used}/${c.capacity} LOCKED` : `${used}/${c.capacity}`,
      inspect: [
        c.name,
        `${used}/${c.capacity} CARGO`,
        c.holds === 'crate' ? 'HOLDS ONE BARE CHASSIS' : (c.holds === 'haul' ? 'HOLDS HAUL' : 'HOLDS LOOSE PARTS'),
        c.kind === 'tow' ? 'GOES TO EVERY TOURNAMENT' : '',
        c.locked ? 'LOCKED 4PM-8PM (PIT GIRL IS OUT)' : '',
      ].filter(Boolean),
    };
  });
  containers.push(cratedContainerView());
  if (!containers.some((c) => c.key === gameState.dockKey)) {
    gameState.dockKey = containers[0] ? containers[0].key : null;
  }
  const selected = containers.find((c) => c.key === gameState.dockKey) || null;
  const items = [];
  if (selected && selected.key === CRATED_KEY) {
    const crated = cratedInventoryRows(state);
    return {
      kind: 'cargo',
      title: 'DOCK',
      containers,
      items: crated.items,
      emptyText: crated.emptyText,
      cols: 6,
      action: null,
      selectedKey: CRATED_KEY,
    };
  }
  if (selected && selected.locked) {
    for (const item of cargoContents(state, selected.key)) {
      const row = cargoGridItem(state, item, true);
      row.locked = true;
      row.inspect = [...row.inspect.filter((line) => line !== 'SELECT TO UNLOAD'), 'LOCKED 4PM-8PM'];
      items.push(row);
    }
  } else if (selected) {
    for (const item of cargoContents(state, selected.key)) items.push(cargoGridItem(state, item, true));
    for (const item of looseCargoItems(state)) {
      const payload = item.kind === 'chassis'
        ? { kind: 'chassis', buildId: item.buildId }
        : { kind: 'part', uid: item.uid };
      if (canLoad(state, selected.key, payload).ok) items.push(cargoGridItem(state, item, false));
    }
  }
  return {
    kind: 'cargo',
    title: 'DOCK',
    containers,
    items,
    cols: 6,
    action: null,
    selectedKey: selected && selected.key,
  };
}

function buildTradeInventory(state) {
  const slots = gameState.tradeSlots || [null, null, null];
  const picked = new Set(slots.filter(Boolean).map((s) => s.uid));
  const containers = [0, 1, 2].map((i) => {
    const slot = slots[i];
    return {
      key: `slot-${i}`,
      name: slot ? slot.name : `SLOT ${i + 1}`,
      detail: slot ? String(slot.quality || 'PART') : 'EMPTY',
      inspect: slot
        ? [slot.name, String(slot.quality || ''), 'SELECT TO SWAP']
        : [`SLOT ${i + 1}`, 'EMPTY', 'SELECT TO PICK A PART'],
    };
  });
  const items = looseCargoItems(state)
    .filter((item) => item.kind === 'part' && !item.trailer && !picked.has(item.uid))
    .map((item) => cargoGridItem(state, item, false));
  const filled = slots.filter(Boolean);
  const preview = filled.length === 3 ? tradeUpPreview(filled) : null;
  return {
    kind: 'trade',
    title: "DUSTY'S DIRTPILE",
    containers,
    items,
    cols: 6,
    action: {
      label: preview && preview.ok ? 'TRADE UP' : 'LOAD 3 PARTS',
      enabled: Boolean(preview && preview.ok),
      inspect: preview && preview.ok
        ? [`REWARD: ${preview.label}`, 'BROKEN AND FUBAR PARTS COUNT', 'THE THREE PARTS ARE SPENT']
        : ['LOAD THREE LOOSE PARTS, INCLUDING BROKEN OR FUBAR'],
    },
    selectedKey: gameState.tradeTarget != null ? `slot-${gameState.tradeTarget}` : null,
  };
}

function buildRepairInventory(state) {
  const containers = [{
    key: 'inv',
    name: 'INVENTORY',
    detail: 'LOOSE',
    inspect: ['BROKEN PARTS IN INVENTORY', 'REPAIR KEEPS THEM THERE'],
  }];
  for (const build of state.builds || []) {
    if (!build || build.listedForSale) continue;
    const broken = getAllInstalledParts(build).filter((p) => p && p.broken);
    if (!broken.length) continue;
    containers.push({
      key: `b:${build.id}`,
      name: build.name || 'VEHICLE',
      detail: `${broken.length} BROKEN`,
      buildId: build.id,
      inspect: [build.name || 'VEHICLE', `${broken.length} BROKEN INSTALLED`, 'REPAIR IN PLACE — STAYS ON THE CAR'],
    });
  }
  if (!containers.some((c) => c.key === gameState.dockKey)) gameState.dockKey = 'inv';
  const selected = containers.find((c) => c.key === gameState.dockKey) || containers[0];
  const items = [];
  const pushRepair = (inst, build) => {
    const def = PARTS_CATALOG[inst.partId];
    if (!def) return;
    const quote = repairQuotes[inst.uid] || null;
    const price = quote ? quote.price : null;
    items.push({
      kind: 'part',
      uid: inst.uid,
      partId: inst.partId,
      name: def.name,
      quality: inst.quality,
      broken: true,
      fubar: Boolean(inst.fubar),
      buildId: build ? build.id : null,
      inPlace: Boolean(build),
      price,
      highlight: false,
      inspect: [
        def.name,
        String(inst.quality || 'STANDARD'),
        inst.fubar ? 'FUBAR' : 'BROKEN',
        build ? `ON ${build.name}` : 'IN INVENTORY',
        `${build ? 'REPAIR IN PLACE' : 'REPAIR'} ${price != null ? `$${price.toLocaleString()}` : '...'}`,
        inst.fubar ? 'SHOP PRICE IS THE NORMAL BROKEN RATE' : '',
        build ? 'STAYS INSTALLED' : 'STAYS IN INVENTORY',
      ].filter(Boolean),
    });
  };
  if (!selected || selected.key === 'inv') {
    for (const inst of state.inventory || []) {
      if (inst && inst.broken && !inst.listedForSale) pushRepair(inst, null);
    }
  } else {
    const build = (state.builds || []).find((b) => b && `b:${b.id}` === selected.key);
    if (build) {
      for (const inst of sortInstalledParts(getAllInstalledParts(build))) {
        if (inst && inst.broken) pushRepair(inst, build);
      }
    }
  }
  if (selected) selected.detail = selected.key === 'inv' ? `${items.length} BROKEN` : selected.detail;
  return {
    kind: 'repair',
    title: 'HEAVY METAL',
    containers,
    items,
    cols: 6,
    action: null,
    selectedKey: selected && selected.key,
  };
}

function openDock(trade = false, returnMode = null, kind = null) {
  gameState.dockReturnMode = returnMode != null ? returnMode : gameState.mode;
  gameState.invKind = kind || (trade ? 'trade' : 'cargo');
  gameState.dockTrade = gameState.invKind === 'trade';
  gameState.dockKey = gameState.invKind === 'repair' ? 'inv' : null;
  if (gameState.invKind === 'repair') {
    repairQuotes = {};
    loadRepairQuotes();
  }
  gameState.tradeSlots = [null, null, null];
  gameState.tradeTarget = null;
  gameState.mode = 'DOCK';
  gameState.crated = null;
  if (gameState.invKind === 'cargo') openCratedSession();
  // Dusty's: pick a slot first (A), then its part.
  menuNav.invZone = gameState.invKind === 'trade' ? 'list' : 'grid';
  menuNav.invListIdx = 0;
  menuNav.invGridIdx = 0;
  menuUI.resetScroll('inventory');
  syncUICanvasVisibility();
}

function playerCargoState() {
  return {
    builds: playerStore.getBuilds(),
    inventory: playerStore.getCargoInventory(),
    activeBuildIdx: playerStore.getActiveIndex(),
    career: playerStore.getCareer(),
  };
}

/** The cars the player drove to the current stop (P1, plus P2 when parked there too). */
function worldHomeBuildIds() {
  const ids = [];
  if (worldDriveBuild && !worldDriveBuild.isMinivan) ids.push(worldDriveBuild.id);
  if (gameState.player2Active && gameState.worldStopP2HomeId) ids.push(gameState.worldStopP2HomeId);
  return ids;
}

/** Start-request fields that tell the server which cars were driven to this track POI. */
function racePoolStartFields() {
  const fromWorld = Boolean(worldDriveBuild && currentRacePool());
  return { fromWorld, homeBuildIds: fromWorld ? worldHomeBuildIds() : null };
}

/**
 * Race inventory: the driven car(s), everything in their beds and trailers, and the
 * Pit Girl Tow. Applies in Cedar Valley, through a Time Trial / Contest started at a
 * track POI, and for a POI tournament's whole run. Null elsewhere (whole garage).
 */
function currentRacePool() {
  const t = gameState.tournament;
  if (t && t.racePool) return getRacePool(playerCargoState(), t.racePool);
  if (!worldDriveBuild) return null;
  const sm = gameState.sessionMode;
  const poi = gameState.worldStopPoi;
  const atTrackPoi = Boolean(poi && poi.kind === 'track') && (sm === 'TIME_TRIAL' || sm === 'CONTEST');
  if (sm !== 'WORLD' && !atTrackPoi) return null;
  return getRacePool(playerCargoState(), { homeBuildIds: worldHomeBuildIds(), includeTow: true });
}

/** Track stop: show the Low / Std / High picker for 'tournament' or 'contest', focused on the last class used. */
function openWorldStopClassPicker(event) {
  audio.playMenuSelect();
  const lastClassId = event === 'tournament' ? gameState.selectedTournClassId : gameState.selectedContestClassId;
  gameState.worldStopEvent = event;
  menuNav.hubIdx = Math.max(0, CUP_CLASS_LIST.findIndex((c) => c.id === lastClassId));
}

function closeWorldStopClassPicker() {
  audio.playMenuBack();
  gameState.worldStopEvent = null;
  menuNav.hubIdx = 0;
}

function enterWorldStopEvent(event, cup, cupClass, map) {
  const isTournament = event === 'tournament';
  if (isTournament) gameState.selectedTournClassId = cupClass.id;
  else gameState.selectedContestClassId = cupClass.id;
  const start = () => (isTournament ? startTournament(cup.id, cupClass.id) : startContest(cup.id, cupClass.id));
  // Pick a race-ready rig from the race inventory: driven car, its bed/trailer, Pit Girl Tow.
  const fee = isTournament ? getCupEntryFee(cup, cupClass.id) : getContestEntryFee(cup, cupClass.id);
  promptRaceVehicles({
    title: `${isTournament ? cup.name : `CONTEST • ${map.name}`} • ${cupClass.fullLabel}`,
    subtitle: 'CARS AT THIS TRACK  •  SELECT A RACE-READY VEHICLE',
    rightPill: fee > 0 ? `$${fee} ENTRY` : 'FREE ENTRY',
    entryFee: fee,
    onStart: start,
  });
}

function buildWorldStopView() {
  const poi = gameState.worldStopPoi;
  if (!poi || gameState.mode !== 'WORLD_STOP') return null;
  if (isBusinessPoi(poi)) {
    // Businesses only use this menu after hours; open shops go straight to their own screen.
    return {
      name: poi.name,
      buttons: [
        { label: `CLOSED • OPENS AT ${formatHour(BUSINESS_OPEN_HOUR)}`, disabled: true },
        worldStopLeaveButton(),
      ],
    };
  }
  if (poi.kind !== 'track') return null;
  const career = playerStore.getCareer();
  const buttons = [];
  const cup = getCupById(poi.cupId);
  const maps = getMapsByCup(poi.cupId);
  const map = maps[contestMapIndex(career) % maps.length] || maps[0];
  const tournamentOpen = canStartTournament(career);
  const contestOpen = canStartContest(career);

  // Second step: pick the Low / Std / High class for the chosen event.
  const event = gameState.worldStopEvent;
  if ((event === 'tournament' && tournamentOpen) || (event === 'contest' && contestOpen)) {
    const isTournament = event === 'tournament';
    for (const cupClass of CUP_CLASS_LIST) {
      const fee = isTournament ? getCupEntryFee(cup, cupClass.id) : getContestEntryFee(cup, cupClass.id);
      const prize = isTournament ? getTournamentPayout(cup, 1, cupClass.id) : getContestPrize(cup, cupClass.id);
      buttons.push({
        label: `${cupClass.fullLabel} • $${fee.toLocaleString()} ENTRY • 1ST WINS $${prize.toLocaleString()}`,
        onClick: () => enterWorldStopEvent(event, cup, cupClass, map),
      });
    }
    buttons.push({ label: 'BACK', variant: 'danger', onClick: () => closeWorldStopClassPicker() });
    return {
      name: isTournament ? `${cup.shortName} TOURNAMENT • SELECT CLASS` : 'CONTEST • SELECT CLASS',
      buttons,
    };
  }

  if (tournamentOpen) {
    buttons.push({
      label: `${cup.shortName} TOURNAMENT • 1:00 PM`,
      onClick: () => openWorldStopClassPicker('tournament'),
    });
  }
  if (contestOpen) {
    buttons.push({
      label: `CONTEST • ${map.name} • 7:00 PM`,
      onClick: () => openWorldStopClassPicker('contest'),
    });
  }
  buttons.push({
    label: 'TIME TRIAL',
    onClick: () => {
      gameState.selectedTTCupId = poi.cupId;
      openTimeTrialMenu();
    },
  });
  buttons.push(worldStopLeaveButton());
  return { name: poi.name, buttons };
}

function buildDockView() {
  if (gameState.mode !== 'DOCK') return null;
  const state = playerCargoState();
  const kind = gameState.invKind || (gameState.dockTrade ? 'trade' : 'cargo');
  if (kind === 'trade') return buildTradeInventory(state);
  if (kind === 'repair') return buildRepairInventory(state);
  return buildCargoInventory(state);
}

function handleDockRow(row) {
  if (!row) return;
  if (gameState.dockTrade) {
    placeTradePart(row);
    return;
  }
  const key = gameState.dockKey || (buildDockView().selectedKey);
  if (!key) return;
  if (key === CRATED_KEY) {
    handleCratedRow(row);
    return;
  }
  if (row.locked) {
    audio.playMenuError();
    return;
  }
  const item = row.kind === 'chassis' ? { kind: 'chassis', buildId: row.buildId } : { kind: 'part', uid: row.uid };
  postCargo({ key, item, unload: Boolean(row.loaded) });
}

/** Put a part in the targeted Dusty's slot (else the first empty one), then return focus to the slots. */
function placeTradePart(item) {
  const slots = gameState.tradeSlots || [null, null, null];
  const target = gameState.tradeTarget;
  const idx = target != null && target >= 0 && target < slots.length ? target : slots.findIndex((slot) => !slot);
  gameState.tradeTarget = null;
  if (idx < 0) {
    audio.playMenuError();
    return;
  }
  slots[idx] = item;
  gameState.tradeSlots = slots;
  audio.playMenuSelect();
  const nextEmpty = slots.findIndex((slot) => !slot);
  const view = buildDockView();
  if (nextEmpty < 0 && view && view.action && view.action.enabled) {
    menuNav.invZone = 'action';
  } else {
    menuNav.invZone = 'list';
    menuNav.invListIdx = nextEmpty >= 0 ? nextEmpty : idx;
  }
}

function toggleTradeSlot(idx) {
  const slots = gameState.tradeSlots || [null, null, null];
  slots[idx] = null;
  gameState.tradeSlots = slots;
}

function selectInventoryContainer(idx) {
  const view = buildDockView();
  if (!view || !view.containers[idx]) return;
  menuNav.invListIdx = idx;
  menuNav.invZone = 'list';
  if (view.kind === 'trade') {
    // Clear the slot (its part returns to the pool) and pick its part from the grid.
    if ((gameState.tradeSlots || [])[idx]) toggleTradeSlot(idx);
    gameState.tradeTarget = idx;
    if (buildDockView().items.length > 0) {
      menuNav.invZone = 'grid';
      menuNav.invGridIdx = 0;
      menuUI.resetScroll('inventory');
      audio.playMenuSelect();
    } else {
      gameState.tradeTarget = null;
      audio.playMenuError();
    }
    return;
  }
  gameState.dockKey = view.containers[idx].key;
  menuNav.invGridIdx = 0;
  menuUI.resetScroll('inventory');
}

function activateInventoryItem(idx) {
  const view = buildDockView();
  const item = view && view.items ? view.items[idx] : null;
  if (!item) return;
  menuNav.invGridIdx = idx;
  menuNav.invZone = 'grid';
  if (view.kind === 'repair') {
    confirmGravelRepair(item.uid, item.buildId || null);
    return;
  }
  if (view.kind === 'trade') {
    placeTradePart(item);
    return;
  }
  handleDockRow(item);
}

function handleInventoryNav(nav, jp) {
  const view = buildDockView();
  if (!view) return;
  const listCount = view.containers.length;
  const gridCount = view.items.length;
  const cols = view.cols || 6;
  if (menuNav.invZone === 'action') {
    if (nav.up || nav.left) {
      menuNav.invZone = 'list';
      menuNav.invListIdx = Math.max(0, listCount - 1);
      audio.playMenuMove();
    } else if (jp.a && view.action && view.action.enabled) {
      confirmTradeUp();
    }
    return;
  }
  if (menuNav.invZone !== 'grid' || gridCount === 0) {
    menuNav.invZone = 'list';
    // Heavy Metal / Dusty's confirm the container or slot with A; only the Dock allows Right.
    if (nav.right && gridCount > 0 && view.kind === 'cargo') {
      menuNav.invZone = 'grid';
      audio.playMenuMove();
      return;
    }
    if (nav.down && view.action && menuNav.invListIdx >= listCount - 1) {
      menuNav.invZone = 'action';
      audio.playMenuMove();
      return;
    }
    const next = moveLinear(menuNav.invListIdx || 0, Math.max(1, listCount), {
      left: Boolean(nav.left),
      up: Boolean(nav.up),
      down: Boolean(nav.down),
      right: false,
    }, false);
    if (listCount > 0 && next !== menuNav.invListIdx) {
      menuNav.invListIdx = next;
      const container = view.containers[next];
      if (container && view.kind !== 'trade') {
        gameState.dockKey = container.key;
        menuNav.invGridIdx = 0;
        menuUI.resetScroll('inventory');
      }
      audio.playMenuMove();
    } else if (jp.a && view.kind === 'trade') {
      selectInventoryContainer(menuNav.invListIdx || 0);
    } else if (jp.a && gridCount > 0) {
      // A on INVENTORY / a vehicle drops into its part grid.
      menuNav.invZone = 'grid';
      menuNav.invGridIdx = Math.min(menuNav.invGridIdx || 0, gridCount - 1);
      audio.playMenuSelect();
    } else if (jp.a) {
      audio.playMenuError();
    }
    return;
  }
  // Heavy Metal / Dusty's leave the part grid only with B / ESC; the Dock also allows Left.
  if (nav.left && (menuNav.invGridIdx % cols) === 0 && view.kind === 'cargo') {
    leaveInventoryGrid();
    audio.playMenuMove();
    return;
  }
  const nextGrid = moveGrid(menuNav.invGridIdx || 0, gridCount, cols, nav);
  if (nextGrid !== menuNav.invGridIdx) {
    menuNav.invGridIdx = nextGrid;
    audio.playMenuMove();
  } else if (jp.a) {
    activateInventoryItem(menuNav.invGridIdx);
  }
}

/** Step from the part grid back to the slot/container list (Dusty's forgets the targeted slot). */
function leaveInventoryGrid() {
  menuNav.invZone = 'list';
  if (gameState.tradeTarget != null) {
    menuNav.invListIdx = gameState.tradeTarget;
    gameState.tradeTarget = null;
  }
}

async function confirmTradeUp() {
  const slots = gameState.tradeSlots || [];
  const uids = slots.map((slot) => slot && slot.uid).filter(Boolean);
  if (uids.length !== 3) return;
  const resp = await fetch('/api/shop/trade', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ uids, confirm: true }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    audio.playMenuError();
    notices.garage = data.error || 'Trade failed';
    return;
  }
  if (data.player) playerStore.applyServerState(data.player);
  gameState.tradeSlots = [null, null, null];
  audio.playMenuCash();
  const reward = data.reward;
  notices.garage = reward && reward.kind === 'chassis' ? 'Received a bare chassis.' : 'Received a new part.';
}

/** Heavy Metal: fetch the live price, show the total, and ask before charging. */
async function confirmGravelRepair(partUid, buildId) {
  const build = buildId ? (playerStore.builds || []).find((b) => b && b.id === buildId) : null;
  const inst = build
    ? getAllInstalledParts(build).find((p) => p && p.uid === partUid)
    : (playerStore.inventory || []).find((p) => p && p.uid === partUid);
  const def = inst ? PARTS_CATALOG[inst.partId] : null;
  if (!inst || !def) {
    audio.playMenuError();
    notices.garage = 'Part not found.';
    return;
  }
  const quote = (await loadRepairQuotes())[partUid];
  if (!quote) {
    audio.playMenuError();
    notices.garage = 'Could not get a repair price. Try again.';
    return;
  }
  const price = quote.price;
  if (playerStore.getMoney() < price) {
    audio.playMenuError();
    notices.garage = `Need $${price.toLocaleString()} to repair ${def.name}.`;
    return;
  }
  openConfirmModal({
    badge: 'HEAVY METAL REPAIR',
    title: `${build ? 'REPAIR IN PLACE' : 'REPAIR'} ${def.name}?`,
    price,
    balanceText: `TOTAL COST: $${price.toLocaleString()}`,
    confirmLabel: 'REPAIR',
    confirmVariant: 'gold',
    onConfirm: () => gravelRepair(partUid, buildId, price),
  });
}

async function gravelRepair(partUid, buildId, expectedPrice) {
  const resp = await fetch('/api/shop/repair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ partUid, buildId, expectedPrice }),
  });
  const data = await resp.json().catch(() => ({}));
  loadRepairQuotes();
  if (!resp.ok) {
    audio.playMenuError();
    notices.garage = data.error || 'Repair failed';
    return;
  }
  if (data.player) {
    playerStore.applyServerState(data.player);
    garage.syncUI();
  }
  syncWorldRepairToLiveCars(partUid);
  audio.playMenuCash();
  notices.garage = `Repaired for $${data.price}.`;
}

async function postCargo(body) {
  const resp = await fetch('/api/cargo/load', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    audio.playMenuError();
    notices.garage = data.error || 'Cargo failed';
    return;
  }
  if (data.player) playerStore.applyServerState(data.player);
  refreshWorldDriveCargoWeight(gameState.player);
  if (gameState.player2) refreshWorldDriveCargoWeight(gameState.player2);
  garage.syncUI();
  audio.playMenuSelect();
}

function openOnlineSingleMenu(scope = gameState.onlineScope) {
  menuUI.commitBuildNameEdit();
  stopOnlineLobbiesPolling();
  onlineClient.disconnect();
  gameState.onlinePingMs = null;
  gameState.onlineTournament = null;
  vehicleSelectModal = null;
  onlineModeModal = null;
  gameState.onlineScope = currentUser.onlineClassOnly ? 'local' : (scope === 'local' ? 'local' : 'global');
  lastOnlineMenuMode = 'ONLINE_SINGLE_MENU';
  gameState.mode = 'ONLINE_SINGLE_MENU';
  syncUICanvasVisibility();
}

function openOnlineTournamentMenu(scope = gameState.onlineScope) {
  menuUI.commitBuildNameEdit();
  onlineClient.disconnect();
  gameState.onlinePingMs = null;
  gameState.onlineTournament = null;
  vehicleSelectModal = null;
  onlineModeModal = null;
  gameState.onlineScope = currentUser.onlineClassOnly ? 'local' : (scope === 'local' ? 'local' : 'global');
  lastOnlineMenuMode = 'ONLINE_TOURNAMENT_MENU';
  gameState.mode = 'ONLINE_TOURNAMENT_MENU';
  menuNav.onlineTournRow = 0;
  startOnlineLobbiesPolling();
  syncUICanvasVisibility();
}

function openLastOnlineMenu() {
  if (lastOnlineMenuMode === 'ONLINE_TOURNAMENT_MENU') {
    openOnlineTournamentMenu(gameState.onlineScope);
  } else {
    openOnlineSingleMenu(gameState.onlineScope);
  }
}

function getLegalVehicleEntries({ maxClassId = null, allowIncomplete = false, ignorePool = false } = {}) {
  const builds = playerStore.getBuilds();
  const entries = [];
  const pool = ignorePool ? null : currentRacePool();
  builds.forEach((build, buildIdx) => {
    if (!build || build.listedForSale) return;
    if (pool) {
      if (!pool.buildIds.has(build.id)) return;
    } else if (build.stowedIn) return;
    const stats = statsForPlayerBuild(build);
    if (!allowIncomplete && !stats.isRaceReady) return;
    const classCheck = maxClassId ? checkBuildClassEligibility(build, maxClassId) : null;
    if (classCheck && !classCheck.eligible) return;
    const eff = applyBuildToSpec(VEHICLES[0], stats);
    const colorIdx = getBuildColorIdx(build);
    const color = LIVERY_COLORS[colorIdx] || LIVERY_COLORS[0];
    entries.push({
      buildIdx,
      build,
      stats,
      mph: Math.round((eff.gearedTopSpeed ?? eff.topSpeed) * SPEED_TO_MPH),
      colorIdx,
      color,
      classCheck,
    });
  });
  return entries;
}

function openVehicleSelectModal({
  badge = 'SELECT VEHICLE',
  title = 'CHOOSE YOUR RIDE',
  subtitle = 'SELECT A RACE-READY VEHICLE TO START',
  rightPill = '',
  maxClassId = null,
  allowIncomplete = false,
  entryFee = 0,
  emptyMessage = '',
  canGoToGarage = true,
  syncBuildOnSelect = true,
  loadingOnSelect = false,
  playerNum = 1,
  p1PickedBuildIdx = null,
  excludeBuildIdx = null,
  ignorePool = false,
  onSelect = null,
  onCancel = null,
  onGarage = null,
  onRemovePlayer2 = null,
} = {}) {
  const entries = getLegalVehicleEntries({ maxClassId, allowIncomplete, ignorePool })
    .filter((e) => !(Number.isInteger(excludeBuildIdx) && e.buildIdx === excludeBuildIdx));
  const fee = Math.max(0, Number(entryFee) || 0);
  const errorText = (fee > 0 && playerStore.getMoney() < fee)
    ? `Insufficient cash for $${fee.toLocaleString()} entry fee (you have $${playerStore.getMoney().toLocaleString()}).`
    : '';

  let resolvedEmpty = emptyMessage;
  if (!resolvedEmpty && playerNum === 2 && Number.isInteger(excludeBuildIdx)) {
    resolvedEmpty = 'Player 2 needs a different eligible vehicle. Choose another car for Player 1, or remove Player 2.';
  }
  if (!resolvedEmpty) {
    if (allowIncomplete) {
      resolvedEmpty = 'No vehicles in your Garage. Buy a chassis from Rainforest.com or FaceSpace.';
    } else if (!ignorePool && currentRacePool()) {
      resolvedEmpty = 'No race-ready vehicles at this track. Race the car you drove here, one in its bed or trailer, or one in the Pit Girl Tow.';
    } else if (maxClassId && getLegalVehicleEntries().length > 0) {
      const cupClass = getCupClassById(maxClassId);
      resolvedEmpty = `None of your race-ready vehicles meet the ${cupClass.fullLabel} limit (max ${cupClass.label} quality parts online).`;
    } else {
      resolvedEmpty = 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts in Garage.';
    }
  }

  vehicleSelectModal = {
    badge,
    title,
    subtitle,
    rightPill: rightPill || (allowIncomplete ? `${entries.length} OWNED` : `${entries.length} LEGAL`),
    maxClassId,
    entryFee: fee,
    entries,
    emptyMessage: resolvedEmpty,
    errorText,
    canGoToGarage: Boolean(canGoToGarage),
    syncBuildOnSelect: syncBuildOnSelect !== false,
    loadingOnSelect: Boolean(loadingOnSelect),
    playerNum: playerNum === 2 ? 2 : 1,
    p1PickedBuildIdx: Number.isInteger(p1PickedBuildIdx) ? p1PickedBuildIdx : null,
    canRemovePlayer2: playerNum === 2 && typeof onRemovePlayer2 === 'function',
    busy: false,
    onSelect,
    onCancel,
    onGarage,
    onRemovePlayer2,
  };

  vehicleSelectIdx = 0;
}

function closeVehicleSelectModal() {
  const onCancel = vehicleSelectModal && vehicleSelectModal.onCancel;
  vehicleSelectModal = null;
  if (onCancel) onCancel();
}

async function confirmVehicleSelect(entryIdx) {
  if (!vehicleSelectModal || vehicleSelectModal.busy) return;
  if (vehicleSelectModal.errorText) {
    audio.playMenuError();
    return;
  }
  const entry = vehicleSelectModal.entries[entryIdx];
  if (!entry) return;
  const modal = vehicleSelectModal;
  modal.busy = true;
  audio.playMenuSelect();
  vehicleSelectModal = null;
  if (modal.loadingOnSelect) {
    beginRaceLoading('SYNCING VEHICLE', 0.08);
  }
  try {
    if (modal.syncBuildOnSelect) {
      await playerStore.selectBuild(entry.buildIdx);
      garage.syncUI();
    }
    if (modal.onSelect) {
      await modal.onSelect(entry.buildIdx);
    }
  } catch (err) {
    console.error('Failed to start race from vehicle selection:', err);
    cancelRaceLoading();
    audio.playMenuError();
  }
}

/**
 * P2's empty vehicle pick -> REMOVE PLAYER 2: drop P2 and continue solo with P1's pick.
 * Clearing P2 also clears their home car, so it and its bed/trailer cargo never join
 * the race inventory (worldHomeBuildIds / currentRacePool).
 */
async function removePlayer2FromVehicleSelect() {
  const modal = vehicleSelectModal;
  if (!modal || modal.busy || !modal.canRemovePlayer2) return;
  modal.busy = true;
  audio.playMenuBack();
  vehicleSelectModal = null;
  if (gameState.sessionMode === 'WORLD') removeWorldPlayer2Car();
  clearPlayer2State();
  try {
    await modal.onRemovePlayer2();
  } catch (err) {
    console.error('Failed to start race after removing Player 2:', err);
    cancelRaceLoading();
    audio.playMenuError();
  }
}

function goToGarageFromVehicleSelect() {
  if (!vehicleSelectModal || !vehicleSelectModal.canGoToGarage) return;
  const onGarage = vehicleSelectModal.onGarage;
  const returnMode = (gameState.mode === 'ONLINE_SINGLE_MENU' || gameState.mode === 'ONLINE_TOURNAMENT_MENU')
    ? gameState.mode
    : 'BUILD_MENU';
  vehicleSelectModal = null;
  audio.playMenuSelect();
  if (onGarage) onGarage();
  else openGarage(returnMode);
}

function promptRaceVehicles({
  title,
  subtitle,
  rightPill = '',
  entryFee = 0,
  allowIncomplete = false,
  maxClassId = null,
  onStart,
}) {
  if (!gameState.player2Active) {
    openVehicleSelectModal({
      title,
      subtitle,
      rightPill,
      entryFee,
      allowIncomplete,
      maxClassId,
      loadingOnSelect: true,
      onSelect: () => onStart(),
    });
    return;
  }

  const openP1 = () => {
    openVehicleSelectModal({
      badge: 'PLAYER 1 • SELECT VEHICLE',
      title,
      subtitle: `PLAYER 1: ${subtitle}`,
      rightPill,
      entryFee,
      allowIncomplete,
      maxClassId,
      playerNum: 1,
      syncBuildOnSelect: true,
      onSelect: (p1BuildIdx) => {
        openVehicleSelectModal({
          badge: 'PLAYER 2 • SELECT VEHICLE',
          title,
          subtitle: 'PLAYER 2: CHOOSE A DIFFERENT ELIGIBLE VEHICLE',
          rightPill: rightPill || '2P SPLIT SCREEN',
          entryFee,
          allowIncomplete,
          maxClassId,
          playerNum: 2,
          p1PickedBuildIdx: p1BuildIdx,
          excludeBuildIdx: p1BuildIdx,
          canGoToGarage: false,
          syncBuildOnSelect: false,
          loadingOnSelect: true,
          onSelect: (p2BuildIdx) => {
            gameState.player2BuildIdx = p2BuildIdx;
            return onStart();
          },
          // P1's pick is already the active build; start the same event solo.
          onRemovePlayer2: () => {
            beginRaceLoading('SYNCING VEHICLE', 0.08);
            return onStart();
          },
          onCancel: () => openP1(),
        });
      },
    });
  };
  openP1();
}

function promptPracticeVehicle(weatherId = 'clear', mapDef = null) {
  if (!requireLoggedIn()) return;
  const w = getWeatherMode(weatherId);
  const targetMap = mapDef || MAPS[0];
  const mapTitle = String(targetMap.name || 'CANYON RALLYCROSS').toUpperCase();
  promptRaceVehicles({
    title: `PRACTICE • ${mapTitle} (${w.label})`,
    subtitle: `FREE RUN  •  ${w.desc}  •  MISSING/BROKEN PARTS ALLOWED (RESTORED ON EXIT)`,
    allowIncomplete: true,
    onStart: () => startPractice(w.id, targetMap),
  });
}

function promptTimeTrialVehicle(mapIdx = gameState.selectedTTMapIdx) {
  const cupMaps = getMapsByCup(gameState.selectedTTCupId);
  const clampedIdx = Math.max(0, Math.min(cupMaps.length - 1, mapIdx));
  if (!isLoggedIn) {
    startTimeTrial(clampedIdx);
    return;
  }
  const mapDef = cupMaps[clampedIdx] || cupMaps[0];
  promptRaceVehicles({
    title: `TIME TRIAL • ${mapDef.name}`,
    subtitle: 'SOLO TIME ATTACK  •  SELECT A RACE-READY VEHICLE',
    onStart: () => startTimeTrial(clampedIdx),
  });
}

function promptTournamentVehicle(
  cupId = gameState.selectedTournCupId,
  classId = gameState.selectedTournClassId
) {
  const cup = getCupById(cupId);
  const cupClass = getCupClassById(classId);
  const entryFee = getCupEntryFee(cup, cupClass.id);
  promptRaceVehicles({
    title: `${cup.name} • ${cupClass.fullLabel}`,
    subtitle: `${cupClass.botDesc}  •  SELECT A RACE-READY VEHICLE`,
    rightPill: entryFee > 0 ? `$${entryFee} ENTRY` : 'FREE ENTRY',
    entryFee,
    onStart: () => startTournament(cup.id, cupClass.id),
  });
}

function promptContestVehicle(
  cupId = gameState.selectedContestCupId,
  classId = gameState.selectedContestClassId
) {
  const cup = getCupById(cupId);
  const cupClass = getCupClassById(classId);
  const entryFee = getContestEntryFee(cup, cupClass.id);
  const prize = getContestPrize(cup, cupClass.id);
  promptRaceVehicles({
    title: `CONTEST • ${cup.shortName} • ${cupClass.fullLabel}`,
    subtitle: `RANDOM TRACK  •  1ST PLACE WINS $${prize.toLocaleString()}  •  ${cupClass.botDesc.toUpperCase()}`,
    rightPill: entryFee > 0 ? `$${entryFee} ENTRY` : 'FREE ENTRY',
    entryFee,
    onStart: () => startContest(cup.id, cupClass.id),
  });
}

function promptOnlineSingleVehicle() {
  const scope = currentUser.onlineClassOnly ? 'local' : (gameState.onlineScope || 'global');
  const scopeLabel = scope === 'local' ? 'LOCAL CLASS' : 'GLOBAL';
  openVehicleSelectModal({
    title: `${scopeLabel} ONLINE CONTEST`,
    subtitle: 'RANDOM BLUE SQUARE TRACK  •  NO ENTRY FEE / NO PAYOUT  •  SELECT A VEHICLE',
    onSelect: () => openOnlineLobby({ mode: 'single', scope }),
  });
}

function promptOnlineTournamentVehicle(cupId = 'blue-square', classId = 'STANDARD') {
  const scope = currentUser.onlineClassOnly ? 'local' : (gameState.onlineScope || 'global');
  const scopeLabel = scope === 'local' ? 'LOCAL' : 'GLOBAL';
  const cup = getCupById(cupId || 'blue-square');
  const cupClass = getCupClassById(classId || 'STANDARD');
  const capNote = cupClass.id === 'HIGH'
    ? 'ANY PART QUALITY ALLOWED'
    : `MAX ${cupClass.label} QUALITY PARTS ONLINE`;
  openVehicleSelectModal({
    title: `${scopeLabel} ${cup.shortName} • ${cupClass.fullLabel}`,
    subtitle: `${capNote}  •  NO ENTRY FEE / NO PAYOUT  •  SHOWING LEGAL VEHICLES ONLY`,
    rightPill: 'FREE ENTRY',
    maxClassId: cupClass.id,
    entryFee: 0,
    onSelect: () => openOnlineLobby({ mode: 'tournament', cupId: cup.id, classId: cupClass.id, scope }),
  });
}

function joinOnlineAnyTournament() {
  const scope = currentUser.onlineClassOnly ? 'local' : (gameState.onlineScope || 'global');
  openOnlineLobby({ mode: 'tournament', anyEligible: true, scope });
}

/** True when every player's own car can start the next tournament round. */
function tournamentCarsReady() {
  return checkActiveBuildReady() && (!gameState.player2Active || Boolean(getPlayer2BuildInfo()));
}

/** True when there are enough race-ready cars at the track to replace every broken one. */
function canCoverTournamentCars() {
  return getTournamentBackupIndices().length >= (gameState.player2Active ? 2 : 1);
}

/** Pick a backup for each player whose car broke (Player 1 first), then start the round. */
function promptTournamentBackupVehicle(t, nextRoundIdx) {
  const cup = (t && t.cup) || getCupById((t && t.cupId) || 'blue-square');
  const p2On = Boolean(gameState.player2Active);
  const p2Info = p2On ? getPlayer2BuildInfo() : null;
  const forP2 = p2On && checkActiveBuildReady() && !p2Info;
  openVehicleSelectModal({
    ...(p2On ? { badge: `PLAYER ${forP2 ? 2 : 1} • SELECT VEHICLE` } : {}),
    playerNum: forP2 ? 2 : 1,
    excludeBuildIdx: forP2 ? playerStore.getActiveIndex() : (p2Info ? p2Info.buildIdx : null),
    title: `BACKUP VEHICLE • ${cup.shortName} RD ${nextRoundIdx + 1}`,
    subtitle: 'YOUR CAR BROKE! SELECT A BACKUP VEHICLE TO CONTINUE THE TOURNAMENT',
    canGoToGarage: false,
    syncBuildOnSelect: false,
    // Player 2 still has to pick after Player 1 when both cars broke.
    loadingOnSelect: !p2On || forP2 || Boolean(p2Info),
    onSelect: async (nextIdx) => {
      if (t && t.tournamentId) {
        try {
          const resp = await fetch('/api/races/tournament/select-build', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ tournamentId: t.tournamentId, buildIdx: nextIdx, playerNum: forP2 ? 2 : 1 }),
          });
          if (resp.ok) {
            const data = await resp.json();
            if (data.player) playerStore.applyServerState(data.player);
            if (data.descriptor && t) {
              t.nextDescriptor = data.descriptor;
            }
          } else {
            cancelRaceLoading();
            audio.playMenuError();
            return;
          }
        } catch (err) {
          console.error('Failed to switch tournament build:', err);
          cancelRaceLoading();
          audio.playMenuError();
          return;
        }
      } else if (!forP2) {
        await playerStore.selectBuild(nextIdx);
      }
      if (forP2) gameState.player2BuildIdx = nextIdx;
      garage.syncUI();
      updateTournamentPlayerNames();
      if (!tournamentCarsReady()) {
        promptTournamentBackupVehicle(t, nextRoundIdx);
        return;
      }
      await startTournamentRound(nextRoundIdx);
    },
  });
}

function openOnlineLobby({ mode = 'single', cupId = 'blue-square', classId = 'STANDARD', scope = 'global', anyEligible = false } = {}) {
  if (!requireLoggedIn()) return;
  audio.unlock();
  stopOnlineLobbiesPolling();
  gameState.player2Active = false;
  gameState.tournament = null;
  gameState.contest = null;
  gameState.onlineTournament = null;
  gameState.mode = 'ONLINE_LOBBY';
  syncUICanvasVisibility();

  const normMode = mode === 'tournament' ? 'tournament' : 'single';
  const normScope = currentUser.onlineClassOnly ? 'local' : (scope === 'local' ? 'local' : 'global');
  const normAny = Boolean(anyEligible && normMode === 'tournament');
  lastOnlineMenuMode = normMode === 'tournament' ? 'ONLINE_TOURNAMENT_MENU' : 'ONLINE_SINGLE_MENU';

  if (normAny) {
    const anyLegal = getLegalVehicleEntries();
    if (anyLegal.length === 0) {
      onlineClient.disconnect();
      onlineClient.lobbyState = {
        status: 'ERROR',
        message: 'NO RACE-READY VEHICLES',
        mode: 'tournament',
        anyEligible: true,
        scope: normScope,
        onlineClassOnly: normScope === 'local',
        cupId: null,
        cupName: 'ANY ELIGIBLE CUP',
        classId: null,
        classLabel: 'ANY ELIGIBLE CLASS',
        entryFee: 0,
        playerCount: 0,
        maxPlayers: RACE_GRID_SIZE,
        waitDeadline: null,
        remainingMs: null,
        serverTime: Date.now(),
        players: [],
        error: 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts first.',
      };
      return;
    }
    onlineClient.connectAndQueue({
      mode: 'tournament',
      anyEligible: true,
      scope: normScope,
    });
    return;
  }

  const cup = normMode === 'tournament' ? getCupById(cupId || 'blue-square') : null;
  const cupClass = getCupClassById(classId || 'STANDARD');
  const entryFee = 0;

  if (!checkActiveBuildReady()) {
    const activeBuild = playerStore.getActiveBuild();
    const activeStats = activeBuild ? statsForPlayerBuild(activeBuild) : null;
    onlineClient.disconnect();
    onlineClient.lobbyState = {
      status: 'ERROR',
      message: 'BUILD NOT RACE-READY',
      mode: normMode,
      anyEligible: false,
      scope: normScope,
      onlineClassOnly: normScope === 'local',
      cupId: cup ? cup.id : null,
      cupName: cup ? cup.name : '',
      classId: cupClass.id,
      classLabel: cupClass.fullLabel,
      entryFee,
      playerCount: 0,
      maxPlayers: RACE_GRID_SIZE,
      waitDeadline: null,
      remainingMs: null,
      serverTime: Date.now(),
      players: [],
      error: getActiveBuildWarning(activeStats) || 'Your active build is missing required parts. Visit Garage first.',
    };
    return;
  }

  if (normMode === 'tournament' && cup) {
    const activeBuild = playerStore.getActiveBuild();
    const classCheck = checkBuildClassEligibility(activeBuild, cupClass.id);
    if (!classCheck.eligible) {
      onlineClient.disconnect();
      onlineClient.lobbyState = {
        status: 'ERROR',
        message: 'BUILD EXCEEDS CLASS LIMIT',
        mode: normMode,
        anyEligible: false,
        scope: normScope,
        onlineClassOnly: normScope === 'local',
        cupId: cup.id,
        cupName: cup.name,
        classId: cupClass.id,
        classLabel: cupClass.fullLabel,
        entryFee,
        playerCount: 0,
        maxPlayers: RACE_GRID_SIZE,
        waitDeadline: null,
        remainingMs: null,
        serverTime: Date.now(),
        players: [],
        error: `Online ${cupClass.fullLabel} allows max ${cupClass.label} quality parts (your build has ${classCheck.maxFoundQuality} parts).`,
      };
      return;
    }
  }

  onlineClient.connectAndQueue({
    mode: normMode,
    cupId: cup ? cup.id : 'blue-square',
    classId: cupClass.id,
    scope: normScope,
    anyEligible: false,
  });
}

function openBuildMenu() {
  if (!requireLoggedIn()) return;
  menuUI.commitBuildNameEdit();
  practiceWeatherModal = null;
  practiceWeatherLtPendingBack = false;
  practiceCustomMapModal = null;
  gameState.tournament = null;
  gameState.mode = 'BUILD_MENU';
  menuNav.buildIdx = 0;
  syncUICanvasVisibility();
}

function openGarage(fromMode) {
  if (!requireLoggedIn()) return;
  returnModeFromGarage = fromMode;
  const viewOnly = fromMode === 'PAUSED' || Boolean(gameState.tournament);
  garage.setPitStop(null);
  gameState.mode = 'GARAGE';
  garageInspectorLocked = false;
  menuNav.garageZone = viewOnly ? 'RADIAL' : 'FLEET';
  menuNav.garageFleetDock = false;
  menuNav.garageRadialIdx = Math.max(0, GARAGE_RADIAL_SLOTS.findIndex((s) => s.key === garage.selectedSlotKey));
  menuNav.garageInspIdx = 0;
  // Pause view locks to the car currently in use (world drive or active race build).
  let previewIdx = null;
  let previewBuild = null;
  if (viewOnly && fromMode === 'PAUSED' && gameState.sessionMode === 'WORLD' && worldDriveBuild) {
    if (worldDriveBuild.isMinivan) {
      // Mom's Minivan is not in the fleet: show its own loadout, not the last garage car.
      previewBuild = worldDriveBuild;
    } else {
      const idx = playerStore.getBuilds().findIndex((b) => b && b.id === worldDriveBuild.id);
      if (idx >= 0) previewIdx = idx;
    }
  }
  garage.setViewOnly(viewOnly, null, previewIdx, previewBuild);
  notices.garage = viewOnly
    ? (fromMode === 'PAUSED'
      ? 'VIEW CAR — Inspect only. Return to driving to edit builds or visit shops.'
      : 'VIEW ONLY — Finish or exit the current race to edit builds or visit shops.')
    : '';
  menuUI.resetScroll('garageInspector');
  syncUICanvasVisibility();
}

/** Remember the pit stop a settled tournament round opened (never reopening a finished one). */
function noteTournamentPitStop(t, receipt) {
  if (!t || !receipt || !receipt.pitStop) return;
  const round = receipt.round + 1;
  if (t.pitStop && t.pitStop.round === round) return;
  t.pitStop = { ...receipt.pitStop, round };
}

function notePitQuestionsLeft(session) {
  const t = gameState.tournament;
  if (t && t.pitStop && t.tournamentId === session.tournamentId) t.pitStop.questionsLeft = session.pitQuestionsLeft;
}

/** The pit stop whose garage is open right now, or null. */
function activePitStop() {
  return garage.isPitStop() ? (gameState.tournament && gameState.tournament.pitStop) || null : null;
}

function finishPitStopIfSpent() {
  const pit = activePitStop();
  if (pit && pit.questionsLeft <= 0) finishTournamentPitStop();
}

/**
 * Temporary garage between two tournament rounds: only the race inventory, and a set number of
 * questions. BACK or the last question ends it (finishTournamentPitStop).
 */
function openTournamentPitStop() {
  const t = gameState.tournament;
  if (!t || !t.pitStop || !t.pitStop.open) return;
  const pool = currentRacePool();
  t.pitStop.standings = finishData;
  garage.setViewOnly(false);
  garage.setPitStop({
    buildIdx: playerStore.getActiveIndex(),
    buildIds: pool ? pool.buildIds : null,
    parts: () => pitStopParts(playerCargoState(), currentRacePool()),
  });
  returnModeFromGarage = 'FINISHED';
  gameState.mode = 'GARAGE';
  garageInspectorLocked = false;
  menuNav.garageZone = 'FLEET';
  menuNav.garageFleetDock = false;
  menuNav.garageRadialIdx = Math.max(0, GARAGE_RADIAL_SLOTS.findIndex((s) => s.key === garage.selectedSlotKey));
  menuNav.garageInspIdx = 0;
  notices.garage = 'PIT STOP: FIX OR CHANGE PARTS, THEN PIT GIRL FIXES 1';
  menuUI.resetScroll('garageInspector');
  garage.syncUI();
  syncUICanvasVisibility();
  audio.playMenuSelect();
}

/** Pit Girl fixes her part, then the standings come back with the cars checked for the next round. */
async function finishTournamentPitStop() {
  const t = gameState.tournament;
  const pit = t && t.pitStop;
  if (!pit || !pit.open || pit.finishing) return;
  pit.finishing = true;
  notices.garage = 'PIT GIRL IS FINISHING UP...';
  let res = null;
  try {
    res = await postJsonWithTimeout('/api/races/tournament/pit-stop/finish', { tournamentId: t.tournamentId });
  } catch (err) {
    console.error('[PitStop] network error:', err);
  }
  pit.finishing = false;
  if (gameState.tournament !== t) return;
  if (!res || !res.ok || !res.data || !res.data.nextDescriptor) {
    if (res && res.status === 401) openFormbarLogin({ fallbackToRedirect: false });
    notices.garage = `${(res && res.data && res.data.error) || 'Could not reach the server.'} Press BACK to try again.`;
    audio.playMenuError();
    return;
  }
  pit.open = false;
  t.nextDescriptor = res.data.nextDescriptor;
  garage.setPitStop(null);
  if (res.data.player) playerStore.applyServerState(res.data.player);
  garage.syncUI();
  notices.garage = '';

  const fixed = pitGirlNameFrom(res.data);
  const broken = tournamentBrokenPartNames();
  const nextMap = (t.maps || MAPS)[pit.round];
  finishData = {
    ...pit.standings,
    subtitle: [
      fixed ? `Pit Girl fixed your ${fixed}!` : '',
      broken.length > 0 ? `Still broken: ${broken.join(', ')}` : `Next: ${nextMap ? nextMap.name : 'Next Race'}`,
    ].filter(Boolean).join('  •  '),
    buttons: tournamentStandingsButtons(t, pit.round),
  };
  pit.standings = null;
  gameState.mode = 'FINISHED';
  menuNav.finishIdx = 0;
  menuNav.finishRow = 0;
  syncUICanvasVisibility();
  if (fixed) audio.playMenuSuccess();
}

/** Parts still broken on the cars about to race. */
function tournamentBrokenPartNames() {
  const p2 = gameState.player2Active ? playerStore.getBuilds()[gameState.player2BuildIdx] : null;
  return [playerStore.getActiveBuild(), p2].flatMap((build, i) => (build
    ? getAllInstalledParts(build).filter((p) => p && p.broken).map((p) => resultPartName(p, p2 ? i + 1 : undefined))
    : []));
}

/** Standings buttons between rounds. Cars are only checked once the pit stop is over. */
function tournamentStandingsButtons(t, nextRoundIdx) {
  const quit = { label: 'QUIT TOURNAMENT', variant: 'danger', onClick: () => requestQuitTournament() };
  if (t.pitStop && t.pitStop.open && t.pitStop.round === nextRoundIdx) {
    return [{ label: 'NEXT', variant: 'active', onClick: () => openTournamentPitStop() }, quit];
  }
  const carsReady = tournamentCarsReady();
  const canStart = carsReady && Boolean(t.nextDescriptor && t.nextDescriptor.round === nextRoundIdx);
  const buttons = [];
  if (!carsReady && canCoverTournamentCars()) {
    buttons.push({
      label: 'CHOOSE VEHICLE',
      variant: 'secondary',
      onClick: () => promptTournamentBackupVehicle(t, nextRoundIdx),
    });
  }
  buttons.push({
    label: 'NEXT RACE',
    variant: 'active',
    disabled: !canStart,
    onClick: canStart ? () => startTournamentRound(nextRoundIdx) : null,
  }, quit);
  return buttons;
}

function openFaceSpaceInspectGarage(listing) {
  if (!listing || !listing.build) return;
  returnModeFromGarage = 'FACEPLACE';
  gameState.mode = 'GARAGE';
  garageInspectorLocked = false;
  menuNav.garageZone = 'RADIAL';
  menuNav.garageRadialIdx = 0;
  menuNav.garageInspIdx = 0;
  garage.selectSlot(GARAGE_RADIAL_SLOTS[0].key);
  garage.setViewOnly(true, listing);
  notices.garage = 'FACEPLACE INSPECT — View only. Inspect parts or click BUY RIG.';
  menuUI.resetScroll('garageInspector');
  syncUICanvasVisibility();
}

function closeGarage() {
  if (garage.isPitStop()) {
    finishTournamentPitStop();
    return;
  }
  menuUI.commitBuildNameEdit();
  const wasRepair = Boolean(gameState.shopRepair);
  gameState.shopRepair = false;
  garage.setViewOnly(false);
  if (
    (returnModeFromGarage === 'WORLD' || returnModeFromGarage === 'WORLD_STOP' || wasRepair)
    && gameState.sessionMode === 'WORLD'
    && gameState.worldStopPoi
  ) {
    leaveWorldStopOrTow();
    return;
  }
  if (returnModeFromGarage === 'GARAGE_HUB') {
    setHubRoom('main', 'garage');
    return;
  }
  gameState.mode = returnModeFromGarage;
  syncUICanvasVisibility();
}

function openFaceSpace(fromMode) {
  if (!requireLoggedIn()) return;
  if (fromMode === 'GARAGE' && garage.isViewOnly()) return;
  menuUI.commitBuildNameEdit();
  returnModeFromShop = fromMode;
  gameState.mode = 'FACEPLACE';
  menuNav.shopZone = 'TABS';
  menuNav.shopGridIdx = 0;
  notices.fp = '';
  menuUI.resetScroll('facespace');
  syncUICanvasVisibility();
}

function openRainforest(fromMode, shopId = 'rainforest') {
  if (!requireLoggedIn()) return;
  if (fromMode === 'GARAGE' && garage.isViewOnly()) return;
  menuUI.commitBuildNameEdit();
  shopProfileId = shopId || 'rainforest';
  const shopCats = SHOP_CATEGORIES;
  if (!shopCats.some((c) => c.id === rfCategory)) rfCategory = shopCats[0].id;
  returnModeFromShop = fromMode;
  gameState.mode = 'RAINFOREST';
  menuNav.shopZone = 'CATS';
  menuNav.shopGridIdx = 0;
  notices.rf = '';
  menuUI.resetScroll('rainforest');
  syncUICanvasVisibility();
}

function closeShop() {
  if (returnModeFromShop === 'GARAGE') openGarage(returnModeFromGarage);
  else if (returnModeFromShop === 'BUILD_MENU') openBuildMenu();
  else if (returnModeFromShop === 'GARAGE_HUB') setHubRoom(gameState.hubRoom || 'laptop');
  else if (
    (returnModeFromShop === 'WORLD' || returnModeFromShop === 'WORLD_STOP')
    && gameState.sessionMode === 'WORLD'
    && gameState.worldStopPoi
  ) {
    leaveWorldStopOrTow();
  }
  else openMainMenu();
}

/** Cup id locked by the track POI the player entered, or null (title/guest free pick). */
function getLockedTTCupId() {
  const poi = gameState.worldStopPoi;
  if (poi && poi.kind === 'track' && poi.cupId) return poi.cupId;
  return null;
}

function openTimeTrialMenu() {
  const lockedCupId = getLockedTTCupId();
  if (lockedCupId) {
    gameState.selectedTTCupId = lockedCupId;
    const cupMaps = getMapsByCup(lockedCupId);
    gameState.selectedTTMapIdx = Math.max(0, Math.min(cupMaps.length - 1, gameState.selectedTTMapIdx || 0));
  }
  gameState.mode = 'TIMETRIAL_MENU';
  // Locked: row 0 = maps, 1 = start. Unlocked: 0 = cups, 1 = maps, 2 = start.
  menuNav.ttRow = 0;
  syncUICanvasVisibility();
}

function leaveTimeTrialMenu() {
  if (gameState.sessionMode === 'WORLD' && gameState.worldStopPoi) {
    gameState.mode = 'WORLD_STOP';
    syncUICanvasVisibility();
    return;
  }
  if (gameState.sessionMode === 'TIME_TRIAL') {
    // CHANGE COURSE after a DNF: BACK returns to the results. The world sim is gone, so never
    // reopen the track stop over the ended race.
    if (finishData) {
      gameState.mode = 'FINISHED';
      syncUICanvasVisibility();
    } else {
      leaveFinishedTimeTrial();
    }
    return;
  }
  openMainMenu();
}

function openTournamentMenu() {
  if (!requireLoggedIn()) return;
  gameState.mode = 'TOURNAMENT_MENU';
  menuNav.tournRow = 0;
  syncUICanvasVisibility();
}

function openContestMenu() {
  if (!requireLoggedIn()) return;
  gameState.mode = 'CONTEST_MENU';
  menuNav.contestRow = 0;
  syncUICanvasVisibility();
}

function pauseRace(by = 1) {
  if (gameState.mode !== 'RACING' && gameState.mode !== 'COUNTDOWN') return;
  pausedFromMode = gameState.mode;
  gameState.mode = 'PAUSED';
  gameState.pausedBy = (by === 2 && gameState.player2Active) ? 2 : 1;
  mobileInput.neutralize();
  mobileInput.setActive(false);
  if (gameState.sessionMode === 'ONLINE') {
    onlineClient.flushInputNow();
  }
  if (activeRaceSession && activeRaceSession.liveAuthority) {
    onlineClient.sendPrivatePause();
  }
  menuNav.pauseIdx = 0;
  audio.pauseRaceSounds(0.03);
  audio.playPause(true);
  syncUICanvasVisibility();
  syncMenuInputGate();
}

/** Pause menu rows for the current session (shared by canvas render and pad/keyboard). */
function getPauseItems() {
  const sm = gameState.sessionMode;
  const items = [{ label: 'RESUME', run: () => resumeRace() }];
  if (sm === 'ONLINE') {
    if (!isRacerDone(gameState.player)) {
      items.push({ label: 'FORFEIT', variant: 'danger', run: () => uiActions.forfeitRound() });
    }
    items.push({ label: 'SETTINGS', run: () => uiActions.openSettings() });
    items.push({
      label: 'LEAVE MATCH',
      variant: 'danger',
      run: () => { audio.playMenuBack(); requestQuitSession(() => openMainMenu(), 'MAIN MENU'); },
    });
  } else if (sm === 'WORLD') {
    items.push({ label: 'SETTINGS', run: () => uiActions.openSettings() });
    items.push({ label: 'VIEW CAR', run: () => uiActions.openGarageFromPause() });
    if (worldPauseOffersTow()) {
      items.push({
        label: 'TOW HOME',
        variant: worldPlayerInTownFence() ? 'info' : 'danger',
        run: () => uiActions.towHome(),
      });
    }
  } else {
    // Only paid races (Contest / Tournament) can be forfeited; Practice restarts.
    if (sm === 'TOURNAMENT' || sm === 'CONTEST') {
      items.push({ label: 'FORFEIT', variant: 'danger', run: () => uiActions.forfeitRound() });
    } else if (sm === 'PRACTICE') {
      items.push({ label: 'RESTART', run: () => uiActions.restartRace() });
    }
    items.push({ label: 'VIEW CAR', run: () => uiActions.openGarageFromPause() });
    items.push({ label: 'SETTINGS', run: () => uiActions.openSettings() });
    if (sm === 'TOURNAMENT') {
      items.push({
        label: 'QUIT TOURNAMENT',
        variant: 'danger',
        run: () => { audio.playMenuBack(); requestQuitTournament(); },
      });
    } else if (sm === 'TIME_TRIAL' || sm === 'PRACTICE') {
      items.push({
        label: sm === 'TIME_TRIAL' && timeTrialReturnNeedsTow() ? 'TOW HOME' : 'LEAVE',
        variant: 'danger',
        run: () => { audio.playMenuBack(); requestLeaveRace(); },
      });
    }
  }
  if (gameState.player2Active && sm !== 'ONLINE') {
    items.push({ label: 'REMOVE PLAYER 2', variant: 'danger', run: () => requestRemovePlayer2() });
  }
  return items.map((it, i) => ({ id: `pause-${i}`, variant: 'secondary', ...it }));
}

function resumeRace() {
  if (gameState.mode !== 'PAUSED') return;
  if (settingsModal) {
    uiActions.closeSettings();
    return;
  }
  gameState.mode = pausedFromMode;
  // Holding the phone while paused shifts neutral — re-zero tilt to current pose.
  if (mobileInput.isTiltEnabled()) {
    mobileInput.recenterTilt();
  }
  if (activeRaceSession && activeRaceSession.liveAuthority) {
    onlineClient.sendPrivateResume();
  }
  audio.playPause(false);
  syncUICanvasVisibility();
}

// ---------------------------------------------------------------------------
// Leaving a race: waiting screens, LEAVE (Time Trial / Practice), QUIT TOURNAMENT
// ---------------------------------------------------------------------------

/**
 * Finish-screen placeholder while the game waits on the server, so the player is never left
 * staring at a frozen pause menu. `onResend` adds a button if the wait drags on.
 */
function showRaceWaitScreen({ badge, title, subtitle, slowSubtitle = '', onResend = null }) {
  const data = {
    _waiting: true,
    badge,
    rankTitle: title,
    subtitle,
    rows: [],
    buttons: [{ label: 'PLEASE WAIT', variant: 'secondary', disabled: true, onClick: null }],
  };
  closeSettingsModal();
  finishData = data;
  gameState.mode = 'FINISHED';
  menuNav.finishIdx = 0;
  menuNav.finishRow = 0;
  audio.silenceEngines(0.08);
  syncUICanvasVisibility();
  if (slowSubtitle) {
    setTimeout(() => { if (finishData === data) data.subtitle = slowSubtitle; }, 8000);
  }
  if (onResend) {
    setTimeout(() => {
      if (finishData !== data) return;
      data.buttons = [{
        label: 'RESEND',
        variant: 'secondary',
        onClick: () => { audio.playMenuSelect(); onResend(); },
      }];
    }, 25000);
  }
  return data;
}

function raceWaitBadge() {
  const sm = gameState.sessionMode;
  const mapName = (gameState.currentMap && gameState.currentMap.name) || '';
  if (sm === 'TOURNAMENT' && gameState.tournament) {
    const t = gameState.tournament;
    const cup = t.cup || getCupById(t.cupId);
    return `${cup ? cup.shortName : 'TOURNAMENT'} • RD ${(t.round || 0) + 1}/${t.totalRounds} • ${mapName}`;
  }
  return `${sm.replace(/_/g, ' ')} • ${mapName}`;
}

/** Resolves after the browser has painted the current frame (lets a wait message show first). */
function nextPaint() {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      setTimeout(resolve, 0);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
    setTimeout(go, 100); // hidden tabs never fire rAF
  });
}

/** Live (server-run) forfeit: the room settles the DNF, then onRaceFinished shows the result. */
function showLiveForfeitWait() {
  showRaceWaitScreen({
    badge: raceWaitBadge(),
    title: 'RETIRING...',
    subtitle: 'Waiting for the race server to record your DNF...',
    slowSubtitle: 'The race server is taking longer than usual. Still waiting...',
    onResend: () => onlineClient.sendForfeit(),
  });
}

/** Resolves with the live receipt (or null on timeout) instead of opening the finish screen. */
function waitForLiveSettle(sess, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (receipt) => {
      if (done) return;
      done = true;
      if (sess.onLiveSettled === finish) sess.onLiveSettled = null;
      resolve(receipt || null);
    };
    sess.onLiveSettled = finish;
    setTimeout(() => finish(null), timeoutMs);
  });
}

async function postJsonWithTimeout(url, body, timeoutMs = 20000) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const data = await resp.json().catch(() => null);
    return { ok: resp.ok, status: resp.status, data };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Where the world cars stand right now (taken when a Time Trial starts from a track POI). */
function captureWorldReturn() {
  const pose = (r) => (r ? {
    x: r.x, y: r.y, heading: r.heading, integrity: r.integrity, wrecked: Boolean(r.exploded), dnfReason: r.dnfReason || null,
  } : null);
  return {
    poiId: gameState.worldStopPoi ? gameState.worldStopPoi.id : null,
    p1: pose(gameState.player),
    p2: gameState.player2Active ? pose(gameState.player2) : null,
  };
}

/**
 * Leave a Time Trial (finished, DNF or abandoned) back to the Time Trial menu. Started from a
 * track stop, the Cedar Valley cars are put back where they were parked first, so BACK from the
 * menu reaches that stop. Never back to the Cedar Valley Garage, never back into the ended race.
 * `tow`: the parked car is DEAD or went out of bounds, so tow it home instead (re-checked once the run settled).
 */
async function leaveTimeTrialToMenu({ tow = false } = {}) {
  const ret = worldTimeTrialReturn;
  if (!ret || !ret.p1 || !worldDriveBuild) {
    openMainMenu();
    // The run is over: BACK from the menu must not look for its results.
    gameState.sessionMode = 'TOURNAMENT';
    openTimeTrialMenu();
    return;
  }
  const sess = activeRaceSession;
  const wasLive = Boolean(sess && sess.liveAuthority);
  const pendingWreck = sess && sess.wreckBreakChain;
  beginRaceLoading('LEAVING THE TRACK', 0.2);
  maybeTriggerImmediateWreckBreakage();
  onlineClient.disconnect();
  closeSettingsModal();
  vehicleSelectModal = null;
  finishData = null;
  finishScreenSeq += 1;
  pendingFinishSubmission = null;
  restoreRaceExtrasAfterSession();
  resetRaceInputLog(null);
  gameState.tournament = null;
  gameState.contest = null;
  try {
    if (pendingWreck) await pendingWreck.catch(() => {});
    if (wasLive) {
      updateRaceLoading('SYNCING YOUR GARAGE', 0.4);
      await playerStore.loadFromServer().catch(() => {});
    }
  } finally {
    garage.syncUI();
  }
  if (tow && timeTrialReturnNeedsTow()) {
    updateRaceLoading('TOWING HOME', 0.6);
    worldTimeTrialReturn = null;
    // The raced car is not necessarily the parked one: tow from the saved build.
    gameState.simState = null;
    gameState.racers = [];
    gameState.player = null;
    gameState.player2 = null;
    await executeWorldTowHome({ inTown: isInTimeStop(ret.p1.x, ret.p1.y) });
    raceLoadingReturnMode = null;
    if (gameState.mode === 'RACE_LOADING') returnToGarageHub();
    return;
  }
  const ok = await startWorldDrive(getWorldDriveStoreBuild(), null, undefined, { resume: ret });
  if (!ok) {
    openMainMenu();
    return;
  }
  const poi = gameState.worldPois.find((w) => w.id === ret.poiId);
  if (!poi) return;
  // Parked at the track stop again: same state as driving in, with the Time Trial menu open.
  await openWorldStop(poi);
  if (gameState.mode === 'WORLD_STOP' && gameState.worldStopPoi === poi) openTimeTrialMenu();
}

/** LEAVE / TOW HOME / BACK on the Time Trial results screen. */
function leaveFinishedTimeTrial() {
  if (timeTrialReturnNeedsTow()) confirmTimeTrialTow(() => leaveTimeTrialToMenu({ tow: true }));
  else leaveTimeTrialToMenu();
}

/** RETRY after a DNF: same car if it still runs, else pick another from the race inventory. */
function retryTimeTrial() {
  const ready = checkActiveBuildReady() && (!gameState.player2Active || Boolean(getPlayer2BuildInfo()));
  if (ready) startTimeTrial(gameState.selectedTTMapIdx);
  else promptTimeTrialVehicle(gameState.selectedTTMapIdx);
}

/** Abandon a Time Trial mid-run: settle it as a DNF (so soft-lock repairs still apply), then leave. */
async function leaveTimeTrialRun({ tow = false } = {}) {
  const sess = activeRaceSession;
  if (sess && !sess.settled) {
    if (sess.liveAuthority) {
      beginRaceLoading('RECORDING YOUR DNF', 0.15);
      const settled = waitForLiveSettle(sess, 10000);
      onlineClient.sendForfeit();
      await settled;
    } else if (sess.raceId && isLoggedIn) {
      beginRaceLoading('RECORDING YOUR DNF', 0.15);
      if (gameState.simState) applyForfeitToSim(gameState.simState);
      sess.forfeited = true;
      try {
        await awaitPendingWreckBreakage(sess);
        const p = gameState.player;
        const res = await postJsonWithTimeout('/api/races/time-trial/finish', {
          raceId: sess.raceId,
          p1Inputs: sess.p1InputsRLE.map((e) => [...e]),
          p2Inputs: sess.p2InputsRLE.map((e) => [...e]),
          checkpoints: sess.checkpoints.map((cp) => [cp[0], cp[1].map((s) => [...s])]),
          forfeit: true,
          protocolVersion: SIM_PROTOCOL_VERSION,
          compatHash: clientCompatHash(),
          clientClaim: {
            p1Finished: Boolean(p && p.finished),
            p1Exploded: true,
            p1FinishTime: null,
            p1Rank: p ? p.rank : null,
            tickCount: sess.tickCount || 0,
          },
        }, 15000);
        if (res.ok && res.data && res.data.player) playerStore.applyServerState(res.data.player);
        if (!res.ok) console.warn('[LeaveTT] DNF not recorded:', res.status, res.data && res.data.code);
        sess.settled = true;
      } catch (err) {
        // Never trap the player on the track; committed wreck damage already stands.
        console.error('[LeaveTT] Failed to record DNF:', err);
      }
    }
  }
  await leaveTimeTrialToMenu({ tow });
}

/** Pause → LEAVE for Time Trial and Practice. */
function requestLeaveRace() {
  const sm = gameState.sessionMode;
  const mapName = (gameState.currentMap && gameState.currentMap.name) || 'THE TRACK';
  if (sm === 'TIME_TRIAL') {
    if (timeTrialReturnNeedsTow()) {
      confirmTimeTrialTow(() => leaveTimeTrialRun({ tow: true }), 'This run ends as a DNF. ');
      return;
    }
    openConfirmModal({
      badge: 'LEAVE TIME TRIAL?',
      title: `LEAVE ${mapName}?`,
      desc: `This run ends as a DNF with no time. Parts broken during it stay broken. You go back to the Time Trial menu.`,
      confirmLabel: 'LEAVE',
      confirmVariant: 'danger',
      onConfirm: () => { leaveTimeTrialRun(); },
    });
    return;
  }
  openConfirmModal({
    badge: 'LEAVE PRACTICE?',
    title: `LEAVE ${mapName}?`,
    desc: 'Practice ends and you go back to the garage. Nothing from this run is saved, and no parts were broken.',
    confirmLabel: 'LEAVE',
    confirmVariant: 'danger',
    onConfirm: () => openMainMenu(),
  });
}

/** Races the player would forfeit by quitting now (this one too if it is not settled yet). */
function tournamentRacesLeft() {
  const t = gameState.tournament;
  if (!t || t.completed) return 0;
  const currentSettled = !activeRaceSession || Boolean(activeRaceSession.settled);
  const firstRound = (t.round || 0) + (currentSettled ? 1 : 0);
  return Math.max(0, (t.totalRounds || 0) - firstRound);
}

/** QUIT TOURNAMENT (pause menu, finish screen, BACK): spell out the consequences, then quit. */
function requestQuitTournament({ onLeave = null } = {}) {
  const t = gameState.tournament;
  if (!t) return;
  const left = tournamentRacesLeft();
  if (left <= 0) {
    gameState.tournament = null;
    (onLeave || openMainMenu)();
    return;
  }
  const cup = t.cup || getCupById(t.cupId);
  const fee = t.entryFee || (cup && cup.entryFee) || 0;
  const thisRace = Boolean(activeRaceSession && !activeRaceSession.settled);
  let dnfText;
  if (thisRace) {
    dnfText = left === 1 ? 'DNF (0 PTS) in this final race.' : `DNF (0 PTS) in this race and the ${left - 1} after it.`;
  } else {
    dnfText = left === 1 ? 'DNF (0 PTS) in the last race.' : `DNF (0 PTS) in all ${left} remaining races.`;
  }
  openConfirmModal({
    badge: 'QUIT TOURNAMENT?',
    rightPill: fee > 0 ? `$${fee} ENTRY` : '',
    title: `QUIT ${cup ? cup.name : 'TOURNAMENT'}?`,
    desc: `${dnfText} Rivals' races still count, and you are paid only for the final place you still hold.`,
    balanceText: fee > 0 ? `YOUR $${fee} ENTRY FEE IS NOT REFUNDED` : 'THE TOURNAMENT ENDS NOW',
    confirmLabel: 'QUIT TOURNAMENT',
    confirmVariant: 'danger',
    onConfirm: () => { quitTournamentFlow({ onLeave }); },
  });
}

async function quitTournamentFlow({ onLeave = null } = {}) {
  const t = gameState.tournament;
  if (!t || !t.tournamentId) return;
  const cup = t.cup || getCupById(t.cupId);
  const sess = activeRaceSession;
  const badge = `${cup ? cup.name : 'TOURNAMENT'} • QUITTING`;
  // Drop any round result still being saved: the quit settles that round itself.
  finishScreenSeq += 1;
  pendingFinishSubmission = null;
  showRaceWaitScreen({ badge, title: 'QUITTING TOURNAMENT...', subtitle: 'Retiring from the race...' });

  if (sess && sess.liveAuthority && !sess.settled) {
    // The live room owns this round: it drops an unfinished one, or settles a finished one first.
    showRaceWaitScreen({
      badge,
      title: 'QUITTING TOURNAMENT...',
      subtitle: 'Waiting for the race server to close this race...',
      slowSubtitle: 'The race server is taking longer than usual. Still waiting...',
    });
    const settled = waitForLiveSettle(sess, 60000);
    onlineClient.sendForfeit({ quitTournament: true });
    const receipt = await settled;
    if (receipt && receipt.isFinalRound) {
      // That was the last race: the tournament ended normally.
      gameState.mode = 'FINISHED';
      syncUICanvasVisibility();
      await showFinishScreen(gameState.racers);
      return;
    }
  } else if (sess && !sess.settled) {
    await awaitPendingWreckBreakage(sess).catch(() => {});
  }
  onlineClient.disconnect();

  showRaceWaitScreen({
    badge,
    title: 'QUITTING TOURNAMENT...',
    subtitle: 'Scoring the remaining races and final standings...',
    slowSubtitle: 'The race office is taking longer than usual. Still waiting...',
  });
  let res = null;
  try {
    res = await postJsonWithTimeout('/api/races/tournament/quit', { tournamentId: t.tournamentId }, 20000);
  } catch (err) {
    console.error('[QuitTournament] network error:', err);
  }
  if (gameState.tournament !== t) return;
  if (res && res.status === 401) openFormbarLogin({ fallbackToRedirect: false });
  if (!res || !res.ok || !res.data || !res.data.quit) {
    audio.playMenuError();
    const errText = (res && res.data && res.data.error) || 'Could not reach the server.';
    finishData = {
      badge: `${cup ? cup.name : 'TOURNAMENT'} • QUIT FAILED`,
      verificationStatus: 'RETRYABLE_ERROR',
      rankTitle: 'QUIT NOT SAVED',
      subtitle: `${errText} Press RETRY to try again.`,
      rows: [],
      buttons: [
        { label: 'RETRY', variant: 'active', onClick: () => { audio.playMenuSelect(); quitTournamentFlow({ onLeave }); } },
        {
          // Escape hatch if the server stays unreachable: the tournament is left unsettled.
          label: 'LEAVE',
          variant: 'danger',
          onClick: () => { gameState.tournament = null; (onLeave || openMainMenu)(); },
        },
      ],
    };
    menuNav.finishIdx = 0;
    syncUICanvasVisibility();
    return;
  }
  resetRaceInputLog(null);
  if (res.data.player) playerStore.applyServerState(res.data.player);
  garage.syncUI();
  showTournamentQuitResult(res.data, { onLeave });
}

function showTournamentQuitResult(data, { onLeave = null } = {}) {
  const t = gameState.tournament;
  if (!t) return;
  const cup = t.cup || getCupById(t.cupId);
  const cls = t.cupClass || getCupClassById(t.classId || 'STANDARD');
  const champ = Array.isArray(data.champTable) ? data.champTable : [];
  t.completed = true;
  t.nextDescriptor = null;
  t.standings = new Map(champ.map((e) => [e.id, { ...e }]));

  const p2On = Boolean(gameState.player2Active);
  const p1Rank = champ.findIndex((e) => e.playerNum === 1 || (e.isPlayer && !e.playerNum)) + 1;
  const p2Rank = p2On ? champ.findIndex((e) => e.playerNum === 2) + 1 : 0;
  const ranks = [p1Rank, p2Rank].filter((r) => r > 0);
  const best = ranks.length > 0 ? Math.min(...ranks) : champ.length;
  const payout = Number(data.finalPayout) || 0;
  const racesLeft = Array.isArray(data.quitRounds) ? data.quitRounds.length : 0;
  const payTag = payout > 0 ? ` (+$${payout.toLocaleString()})` : ' — NO PAYOUT';
  const brokenNames = Array.isArray(data.brokenParts)
    ? data.brokenParts.map((bp) => resultPartName(bp))
    : [];

  const racerById = racerLookup(gameState.racers);
  const rows = champ.map((entry, idx) => {
    const rObj = racerById.get(entry.id);
    return {
      left: `${ordinal(idx + 1)}  ${entry.name}${!p2On && entry.isPlayer ? ' (YOU)' : ''}`,
      right: `${entry.isPlayer ? 'QUIT | ' : ''}${entry.points} PTS`,
      rowClass: entry.playerNum === 2 ? 'player2-row' : (entry.isPlayer ? 'player-row' : ''),
      ...standingsRowLook(entry, rObj),
    };
  });

  const digipog = data.digipogReward && Number(data.digipogReward.amount) > 0
    ? { amount: Number(data.digipogReward.amount), status: data.digipogReward.status === 'AWARDED' ? 'AWARDED' : 'PENDING' }
    : null;
  finishData = {
    _step: 'standings',
    verificationStatus: 'VERIFIED_DNF',
    badge: `${cup ? cup.name : 'TOURNAMENT'} • ${cls ? cls.fullLabel : ''} • QUIT`,
    rankTitle: `${best === 1 ? 'CHAMPION!' : `${ordinal(best)} OVERALL`}${payTag}`,
    subtitle: brokenNames.length > 0
      ? `Quit with ${racesLeft} race${racesLeft === 1 ? '' : 's'} left (DNF each)  •  Broken: ${brokenNames.join(', ')}`
      : `You quit with ${racesLeft} race${racesLeft === 1 ? '' : 's'} left: a DNF (0 PTS) in each. Final standings:`,
    digipogReward: digipog,
    rows,
    buttons: [{
      label: 'LEAVE',
      variant: 'active',
      onClick: () => {
        gameState.tournament = null;
        (onLeave || openMainMenu)();
      },
    }],
  };
  gameState.mode = 'FINISHED';
  menuNav.finishIdx = 0;
  menuNav.finishRow = 0;
  syncUICanvasVisibility();
  if (payout > 0) audio.playMenuCash();
  else audio.playMenuError();
}

// ---------------------------------------------------------------------------
// Map Loading & Session Launchers
// ---------------------------------------------------------------------------
/**
 * The picked car is race-ready and here: inside a race pool it must be in the race
 * inventory (a loaded car counts); elsewhere it must not be loaded as cargo.
 */
function checkActiveBuildReady() {
  const b = playerStore.getActiveBuild();
  if (!b || b.listedForSale || !computeBuildStats(b).isRaceReady) return false;
  const pool = currentRacePool();
  return pool ? pool.buildIds.has(b.id) : !b.stowedIn;
}

/** Race-ready builds. Loaded (stowed) cars only count when a race pool brought them along. */
function getValidBuildIndices({ allowStowed = false } = {}) {
  return playerStore.getBuilds()
    .map((b, idx) => ({ b, idx }))
    .filter(({ b }) => b && !b.listedForSale && (allowStowed || !b.stowedIn) && computeBuildStats(b).isRaceReady)
    .map(({ idx }) => idx);
}

/** Part name for the results screen, led by its player in split screen ("P2 V8 ENGINE"). */
function resultPartName(part, playerNum = part && part.playerNum) {
  if (!part) return '';
  const name = part.name || PARTS_CATALOG[part.partId]?.name || part.partId;
  return name && playerNum ? `P${playerNum} ${name}` : (name || '');
}

/** What Pit Girl fixed at the pit stop: one part per car. */
function pitGirlNameFrom(result) {
  return ((result && result.pitGirlRepairedParts) || []).map((part) => resultPartName(part)).filter(Boolean).join(' and ');
}

/** Race-ready backups for the current tournament: limited to the race pool for POI tournaments. */
function getTournamentBackupIndices() {
  const pool = currentRacePool();
  const builds = playerStore.getBuilds();
  const all = getValidBuildIndices({ allowStowed: Boolean(pool) });
  return pool ? all.filter((idx) => builds[idx] && pool.buildIds.has(builds[idx].id)) : all;
}

function getPlayer2BuildInfo(allowIncomplete = false) {
  const p2Idx = gameState.player2BuildIdx;
  const permitIncomplete = Boolean(allowIncomplete || gameState.sessionMode === 'PRACTICE');
  if (Number.isInteger(p2Idx) && p2Idx >= 0) {
    const candidate = garage.getBuildWithStats(p2Idx);
    if (
      candidate &&
      candidate.build &&
      !candidate.build.listedForSale &&
      candidate.stats &&
      (permitIncomplete || candidate.stats.isRaceReady) &&
      p2Idx !== playerStore.getActiveIndex()
    ) {
      return { ...candidate, buildIdx: p2Idx };
    }
  }
  // No fallback to P1's car: split-screen players always race different vehicles.
  return null;
}

function updateTournamentPlayerNames() {
  const t = gameState.tournament;
  const build = playerStore.getActiveBuild();
  if (!t || !t.standings || !build) return;
  const p2Active = Boolean(gameState.player2Active);
  const p1Entry = t.standings.get(VEHICLES[0].id);
  if (p1Entry) {
    p1Entry.name = p2Active ? `${build.name} (P1)` : build.name;
  }
  if (p2Active) {
    const p2Info = getPlayer2BuildInfo();
    const p2Name = (p2Info && p2Info.build && p2Info.build.name) || build.name;
    const p2Entry = t.standings.get(PLAYER2_VEHICLE_ID);
    if (p2Entry) {
      p2Entry.name = `${p2Name} (P2)`;
    }
  }
}

/** A racer still on the course this race (not wrecked, gone or quit). */
function isRivalCandidate(live) {
  return Boolean(live) && !live.exploded && !live.disconnected && live.dnfReason !== DNF_REASONS.QUIT;
}

/** Live race leader, when it is someone other than localPlayer and still racing. */
function resolveRaceLeaderRivalId(localPlayerId) {
  let leader = null;
  for (const r of gameState.racers) {
    if (!isRivalCandidate(r)) continue;
    if (!leader || (r.rank || 99) < (leader.rank || 99)) leader = r;
  }
  if (!leader || leader.id === localPlayerId || leader.finished) return null;
  return leader.id;
}

/**
 * The "RIVAL" racer for localPlayer: whoever holds the place it must take to be first.
 * Tournaments: the overall points leader (or the next one still on the course whose
 * points are at least localPlayer's); before any points exist, the live race leader.
 * Contests and other races: the live race leader. None when localPlayer leads.
 */
function resolveTournamentRivalId(localPlayerId) {
  if (!localPlayerId || !Array.isArray(gameState.racers) || gameState.racers.length === 0) return null;
  const sm = gameState.sessionMode;
  if (sm === 'WORLD' || sm === 'PRACTICE' || sm === 'TIME_TRIAL') return null;

  let round = 0;
  let ranked = null;
  if (sm === 'TOURNAMENT' && gameState.tournament && gameState.tournament.standings) {
    round = gameState.tournament.round || 0;
    ranked = Array.from(gameState.tournament.standings.values());
  } else if (sm === 'ONLINE' && gameState.onlineTournament && Array.isArray(gameState.onlineTournament.standings)) {
    round = gameState.onlineTournament.round || 0;
    ranked = [...gameState.onlineTournament.standings];
  }
  ranked = ranked ? ranked.filter((e) => e && e.id) : [];
  ranked.sort((a, b) => (b.points || 0) - (a.points || 0));

  const noPointsYet = round <= 0 || ranked.length === 0 || (ranked[0].points || 0) <= 0;
  if (noPointsYet) return resolveRaceLeaderRivalId(localPlayerId);

  const me = ranked.find((e) => e.id === localPlayerId);
  const myPoints = me ? (me.points || 0) : 0;
  const liveById = racerLookup(gameState.racers);
  for (const entry of ranked) {
    if ((entry.points || 0) < myPoints) break;
    if (entry.id === localPlayerId) continue;
    if (isRivalCandidate(liveById.get(entry.id))) return entry.id;
  }
  return null;
}

function careerDriveWeatherId() {
  return forecastWeatherId(playerStore.getCareer() || {});
}

function liveWeatherCanChange() {
  if (!gameState.currentMap || !gameState.track || !gameState.assets) return false;
  if (gameState.sessionMode === 'ONLINE') return false;
  const mode = gameState.mode;
  return mode === 'RACING' || mode === 'COUNTDOWN' || mode === 'PAUSED' || mode === 'FINISHED';
}

/** Recolor and re-drive the map already loaded, without rebuilding the session. */
async function applyLiveWeather(weatherId) {
  if (!gameState.currentMap || !gameState.assets || !gameState.track) return;
  const weatherMode = getWeatherMode(weatherId);
  const id = weatherMode.id;
  const rainFlag = id === 'rain' || id === 'storm';
  const mudFlag = weatherUsesMudLayer(id);
  if (isEndlessSession() && endlessDrive.streamer) {
    endlessDrive.streamer.setWeather(id);
    gameState.isRain = rainFlag;
    gameState.weather = id;
    if (gameState.renderer && typeof gameState.renderer.setChunkedTrack === 'function') {
      gameState.renderer.setChunkedTrack(gameState.track);
    }
    return;
  }
  if (
    (gameState.weather || 'clear') === id
    && Boolean(gameState.isRain) === rainFlag
    && (gameState.track.weather || 'clear') === id
  ) {
    return;
  }
  const bundle = await loadMapBundle(gameState.currentMap);
  const baseMap = rainFlag && bundle.trackMapRain ? bundle.trackMapRain : bundle.trackMap;
  gameState.assets.trackMap = tintTrackMapForWeather(baseMap, bundle.trackSurface, id, mudFlag ? bundle.trackMud : null);
  gameState.assets.trackMud = mudFlag ? bundle.trackMud : null;
  gameState.track.mudData = mudFlag && bundle.trackMud ? bundle.trackMud.data : null;
  gameState.track.setWeather(id);
  gameState.isRain = rainFlag;
  gameState.weather = id;
  if (gameState.renderer) {
    gameState.renderer.setMapAssets(gameState.assets, gameState.track.waterLevelMap);
  }
}

async function syncLiveCareerWeather({ overridePractice = false } = {}) {
  if (!liveWeatherCanChange()) return;
  if (gameState.sessionMode === 'PRACTICE' && !overridePractice) return;
  await applyLiveWeather(careerDriveWeatherId());
}

const endlessDrive = {
  overlay: true,
  streamer: null,
  startId: 'straight',
  seed: null, // null = a new road every drive
  syncing: false,
};

function isEndlessSession() {
  return Boolean(gameState.currentMap && gameState.currentMap.id === ENDLESS_MAP_ID);
}

function dummyChunkAssets() {
  const data = new Uint8ClampedArray(4);
  data[3] = 255;
  const minimapCanvas = document.createElement('canvas');
  minimapCanvas.width = 76;
  minimapCanvas.height = 76;
  return {
    trackMap: { width: 1, height: 1, data, canvas: null },
    trackSurface: { width: 1, height: 1, data },
    trackHeight: { width: 1, height: 1, values: new Float32Array([16]), maxHeight: 88 },
    trackMud: null,
    trackScenery: null,
    minimapCanvas,
    previewCanvas: minimapCanvas,
    chunkTrack: null,
  };
}

function paintEndlessMinimap() {
  const track = gameState.track;
  const canvas = gameState.assets && gameState.assets.minimapCanvas;
  const player = gameState.player;
  if (!track || !track.chunked || !canvas || !player || typeof track.paintMinimap !== 'function') return;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(canvas.width, canvas.height);
  track.paintMinimap(img.data, canvas.width, player.x, player.y);
  ctx.putImageData(img, 0, 0);
}

async function loadEndlessWorld(startId, weatherId) {
  const id = getStarterChunkDef(startId) ? startId : 'straight';
  endlessDrive.startId = id;
  endlessDrive.streamer = new ChunkStreamer({
    seed: endlessDrive.seed ?? 1 + Math.floor(Math.random() * 0xfffffffe),
    startId: id,
    tryLoad: true,
    weatherId: weatherId || 'clear',
  });
  await endlessDrive.streamer.start(SOCKET_CENTER, 96);
  const track = endlessDrive.streamer.track;
  endlessDrive.streamer.setWeather(weatherId || 'clear');
  gameState.currentMap = { ...ENDLESS_MAP };
  gameState.track = track;
  gameState.isRain = weatherId === 'rain' || weatherId === 'storm';
  gameState.weather = weatherId || 'clear';
  const assets = dummyChunkAssets();
  assets.chunkTrack = track;
  gameState.assets.trackMap = assets.trackMap;
  gameState.assets.trackSurface = assets.trackSurface;
  gameState.assets.trackHeight = assets.trackHeight;
  gameState.assets.trackMud = null;
  gameState.assets.trackScenery = null;
  gameState.assets.chunkTrack = track;
  if (!gameState.renderer) {
    gameState.renderer = createMode7Renderer(canvas, hudCanvas, gameState.assets);
  }
  if (gameState.renderer.setMapAssets) gameState.renderer.setMapAssets(gameState.assets, null);
  if (typeof gameState.renderer.setChunkedTrack === 'function') {
    gameState.renderer.setChunkedTrack(track);
  }
  paintEndlessMinimap();
}

function tickEndlessStreaming() {
  if (!isEndlessSession() || !endlessDrive.streamer || !gameState.player || endlessDrive.syncing) return;
  endlessDrive.syncing = true;
  endlessDrive.streamer.syncAround(gameState.player.x, gameState.player.y, { camera: gameState.camera })
    .then(() => paintEndlessMinimap())
    .catch((err) => console.error('Endless stream failed', err))
    .finally(() => { endlessDrive.syncing = false; });
}

function placeOnEndlessStart() {
  const r = gameState.player;
  const track = gameState.track;
  if (!r || !track) return false;
  r.x = SOCKET_CENTER;
  r.y = 96;
  r.heading = Math.PI / 2;
  r.visualYaw = 0;
  r.vx = 0;
  r.vy = 0;
  r.vz = 0;
  r.speed = 0;
  r.groundZ = restingHeightAt(track, r.x, r.y, r.heading);
  r.z = r.groundZ;
  r.airborne = false;
  r.airTime = 0;
  r.splineIdx = track.findClosestSpline(r.x, r.y).index;
  initCameraBehindRacer(gameState.camera, r);
  return true;
}

function runEndlessCommand(cmd, args) {
  if (!canUseDevConsole()) return 'Teacher only.';
  if (cmd === 'endlessoverlay') {
    endlessDrive.overlay = !endlessDrive.overlay;
    return `Endless overlay ${endlessDrive.overlay ? 'ON' : 'OFF'}`;
  }
  const query = String(args[0] || '').trim();
  if (!query || query.toUpperCase() === 'LIST' || query === '?') {
    return `Endless chunks: ${listEndlessChunkIds().join(' ')}`;
  }
  if (provingGroundBusy()) return 'Leave the current race first (endless driving runs as Practice only).';
  const startId = query.toLowerCase();
  if (!getStarterChunkDef(startId)) return `Unknown chunk ${startId}. ENDLESS LIST shows them.`;
  const seed = args[1] == null ? null : Number(args[1]);
  if (seed !== null && !(Number.isInteger(seed) && seed > 0 && seed <= 0xffffffff)) return 'The seed is a whole number above 0.';
  endlessDrive.startId = startId;
  endlessDrive.seed = seed;
  startPractice(gameState.weather || 'clear', { ...ENDLESS_MAP, startChunkId: startId }).then(() => {
    placeOnEndlessStart();
    devConsole.log(`Endless driving in ${startId}, seed ${endlessDrive.streamer.seed}`, 'ok');
  }).catch((err) => devConsole.log(err && err.message ? err.message : String(err), 'err'));
  return `Loading endless ${startId}...`;
}

async function ensureMapLoaded(mapDef, isRain = false, weather = null) {
  ensureMapDoodads(mapDef);
  const weatherId = weather || (isRain ? 'rain' : 'clear');
  const rainFlag = weatherId === 'rain' || weatherId === 'storm' || (!weather && Boolean(isRain));
  const mudFlag = weatherUsesMudLayer(weatherId) || (!weather && Boolean(isRain));
  if (mapDef && (mapDef.endless || mapDef.id === ENDLESS_MAP_ID)) {
    await loadEndlessWorld(mapDef.startChunkId || endlessDrive.startId || 'straight', weatherId);
    return;
  }
  if (
    gameState.currentMap &&
    gameState.currentMap.id === mapDef.id &&
    Boolean(gameState.currentMap.isCustom) === Boolean(mapDef.isCustom) &&
    gameState.track &&
    Boolean(gameState.isRain) === rainFlag &&
    (gameState.track.weather || 'clear') === weatherId
  ) {
    gameState.track.setWeather(weatherId);
    gameState.weather = weatherId;
    return;
  }
  const bundle = await loadMapBundle(mapDef);
  gameState.currentMap = mapDef;
  gameState.isRain = rainFlag;
  gameState.weather = weatherId;
  const baseMap = rainFlag && bundle.trackMapRain ? bundle.trackMapRain : bundle.trackMap;
  gameState.assets.trackMap = tintTrackMapForWeather(baseMap, bundle.trackSurface, weatherId, mudFlag ? bundle.trackMud : null);
  gameState.assets.trackSurface = bundle.trackSurface;
  gameState.assets.trackMud = mudFlag ? bundle.trackMud : null;
  gameState.assets.trackScenery = bundle.trackScenery;
  gameState.assets.trackHeight = bundle.trackHeight;
  gameState.assets.minimapCanvas = bundle.previewCanvas || bundle.minimapCanvas;
  gameState.assets.previewCanvas = bundle.previewCanvas || bundle.minimapCanvas;
  gameState.track = new Track(
    bundle.trackSurface,
    bundle.trackHeight,
    mapDef,
    mudFlag ? bundle.trackMud : null,
    bundle.trackScenery
  );
  gameState.track.setWeather(weatherId);
  if (gameState.renderer) {
    gameState.renderer.setMapAssets(gameState.assets, gameState.track.waterLevelMap);
  } else {
    gameState.renderer = createMode7Renderer(canvas, hudCanvas, gameState.assets);
    gameState.renderer.setMapAssets(gameState.assets, gameState.track.waterLevelMap);
  }
}

function initCameraBehindRacer(cam, r) {
  if (!r) return;
  cam.angle = r.heading;
  cam.followAngle = r.heading;
  cam.turnPrevHeading = undefined; // re-seeded from the racer's heading on the next update
  cam.turnRate = 0;
  cam.turnYaw = 0;
  cam.roll = 0;
  const backDist = MODE7.camBackDist + trailerCameraExtra(r);
  cam.x = r.x - Math.cos(r.heading) * backDist;
  cam.y = r.y - Math.sin(r.heading) * backDist;
  cam.z = r.z + MODE7.camHeight;
  cam.focalLength = MODE7.focalLength;
  cam.rumbleY = 0;
  cam.pitchY = 0;
  cam.speedLineTilt = 0;
  cam.surgeOffset = 0;
  cam.surgeAccel = 0;
  cam.surgePrevSpeed = undefined; // re-seeded from the racer's speed on the next update
  cam.playerNum = r.playerNum || 1;
}

// The browser's simulation compatibility hash (sim/compat.js). Rules never change
// inside one page load, so it is computed once.
let cachedClientCompat = null;
function clientCompatHash() {
  if (!cachedClientCompat) cachedClientCompat = simCompatHash();
  return cachedClientCompat;
}

/**
 * The server runs different rules than this page (an update went out while it was open).
 * Reload once to fetch the new code; if the hashes still differ, report it and stay put.
 */
function reloadOnCompatMismatch(data) {
  if (!data || data.code !== 'VERSION_MISMATCH' || data.scope !== 'client') return false;
  const key = 'fullsend.compatReload';
  const target = String(data.serverCompat || 'unknown');
  try {
    if (sessionStorage.getItem(key) === target) {
      console.error('[Compat] Still mismatched after reload', { client: clientCompatHash(), server: target });
      audio.playMenuError();
      return true;
    }
    sessionStorage.setItem(key, target);
  } catch { /* storage blocked: reload anyway */ }
  window.location.reload();
  return true;
}

function makeClientRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

let isStartingRace = false;
let pendingFinishSubmission = null;
let raceLoadingReturnMode = null;
let raceLoadingAwaitingServerSync = false;

function beginRaceLoading(label = 'PREPARING RACE', progress = 0.08) {
  if (gameState.mode !== 'RACE_LOADING') {
    raceLoadingReturnMode = gameState.mode;
    raceLoadingAwaitingServerSync = false;
  }
  gameState.raceLoading = { progress, label };
  gameState.mode = 'RACE_LOADING';
  syncUICanvasVisibility();
}

function updateRaceLoading(label, progress) {
  if (gameState.mode !== 'RACE_LOADING') return;
  gameState.raceLoading = { progress: Math.max(0, Math.min(1, progress)), label };
}

function cancelRaceLoading(force = false) {
  if (gameState.mode !== 'RACE_LOADING') return;
  if (raceLoadingAwaitingServerSync && !force) return;
  gameState.mode = raceLoadingReturnMode || 'GARAGE_HUB';
  raceLoadingReturnMode = null;
  raceLoadingAwaitingServerSync = false;
  syncUICanvasVisibility();
}

async function cancelFailedPaidRace(mode, raceId, round = 0) {
  if (!raceId) return null;
  try {
    const resp = await fetch(`/api/races/${encodeURIComponent(raceId)}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ mode, round }),
    });
    const data = await resp.json().catch(() => null);
    if (resp.ok && data?.player) {
      playerStore.applyServerState(data.player);
      garage.syncUI();
    }
    return resp.ok ? data : null;
  } catch (err) {
    console.error('Failed to refund failed paid race:', err);
    return null;
  }
}

function finishRaceLoading() {
  updateRaceLoading('RACE GRID READY', 1);
  gameState.mode = 'COUNTDOWN';
  raceLoadingReturnMode = null;
  raceLoadingAwaitingServerSync = false;
  resetDoodadRuntime(gameState.doodadRuntime, gameState.currentMap);
  syncUICanvasVisibility();
}

function setupRacers(includeAI, seed = null, { descriptor = null, allowIncomplete = false } = {}) {
  const info = garage.getActiveBuildWithStats();
  const p2Active = descriptor ? Boolean(descriptor.player2Active) : Boolean(gameState.player2Active);
  const p2Info = p2Active ? getPlayer2BuildInfo() : null;

  const cargoState = playerCargoState();
  // Race grid uses stripped builds from the descriptor (no trailer / cargo mass).
  const p1Build = (descriptor && descriptor.p1Build) || info.build;
  const p1CargoWeightLbs = 0;
  const p1Stats = computeBuildStats(p1Build, { cargoWeightLbs: p1CargoWeightLbs });
  const p1ColorIdx = getBuildColorIdx(p1Build);
  const p1Color = (LIVERY_COLORS[p1ColorIdx] || LIVERY_COLORS[0]).rgb;

  const p2Build = p2Active ? ((descriptor && descriptor.p2Build) || (p2Info && p2Info.build) || p1Build) : null;
  const p2CargoWeightLbs = 0;
  const p2Stats = p2Active ? computeBuildStats(p2Build, { cargoWeightLbs: p2CargoWeightLbs }) : null;
  const p2ColorIdx = p2Active ? getBuildColorIdx(p2Build) : p1ColorIdx;
  const p2Color = p2Active
    ? (p2ColorIdx !== p1ColorIdx
        ? (LIVERY_COLORS[p2ColorIdx] || LIVERY_COLORS[0]).rgb
        : getPlayer2Color(p1Color))
    : null;

  applyPlayerLivery(gameState.assets, p1Color, p1Stats.body);
  if (p2Active && p2Stats) {
    applyPlayer2Livery(gameState.assets, p2Color, p2Stats.body);
  }

  const activeClassId = (descriptor && descriptor.classId)
    || (gameState.tournament && gameState.tournament.classId)
    || (gameState.contest && gameState.contest.classId)
    || 'STANDARD';
  const aiVehicleIds = (descriptor && Array.isArray(descriptor.aiVehicleIds) && descriptor.aiVehicleIds.length > 0)
    ? descriptor.aiVehicleIds
    : (gameState.tournament && Array.isArray(gameState.tournament.aiVehicleIds) && gameState.tournament.aiVehicleIds.length > 0
        ? gameState.tournament.aiVehicleIds
        : null);

  const effectiveDescriptor = descriptor
    ? {
        ...descriptor,
        p1Color,
        p2Color,
        p1CargoWeightLbs: 0,
        p2CargoWeightLbs: 0,
      }
    : buildRaceDescriptor({
        mode: gameState.sessionMode || 'TIME_TRIAL',
        mapId: gameState.currentMap ? gameState.currentMap.id : MAPS[0].id,
        weather: gameState.weather || 'clear',
        isRain: Boolean(gameState.isRain),
        totalLaps: gameState.totalLaps || TOTAL_LAPS,
        includeAI: Boolean(includeAI),
        classId: activeClassId,
        seed: Number.isFinite(seed) ? seed : 1337,
        player2Active: p2Active,
        p1Build,
        p2Build,
        aiVehicleIds,
        p1Color,
        p2Color,
        cargoState,
        racePool: (gameState.tournament && gameState.tournament.racePool)
          || (gameState.contest && gameState.contest.racePool)
          || (racePoolStartFields().fromWorld
            ? { homeBuildIds: worldHomeBuildIds(), includeTow: true }
            : null),
      });

  // Keep parked extras for the race/tournament duration (future pit-swap update).
  const extrasStash = (effectiveDescriptor && effectiveDescriptor.extras)
    || buildRaceExtrasStash(effectiveDescriptor.p1Extras, effectiveDescriptor.p2Extras);
  gameState.raceExtras = extrasStash;
  if (gameState.tournament) gameState.tournament.raceExtras = extrasStash;
  if (gameState.contest) gameState.contest.raceExtras = extrasStash;

  const sim = createRaceSimulation(effectiveDescriptor, gameState.track, { allowIncomplete });
  if (!sim.ok) {
    console.error('Failed to initialize shared race simulation:', sim.error);
    return false;
  }

  gameState.simState = sim;
  gameState.racers = sim.racers;
  gameState.boulders = sim.boulders;
  gameState.particles = [];
  gameState.dnfAnnouncements = [];
  gameState.partBreakAlerts = [];
  gameState.p2PartBreakAlerts = [];
  gameState.player = sim.p1;
  gameState.player2 = sim.p2;
  gameState.totalLaps = sim.totalLaps;

  if (typeof window !== 'undefined' && window.__FULLSEND_DEBUG__) {
    const dbg = window.__FULLSEND_DEBUG__;
    dbg.lastDescriptor = effectiveDescriptor;
    dbg.lastTrackDigest = computeTrackBufferDigest(gameState.track);
    if (dbg.captureTrace) {
      dbg.trace = {
        descriptor: effectiveDescriptor,
        trackDigest: dbg.lastTrackDigest,
        initialSnapshot: snapshotSimulationState(sim),
        tickHashes: [],
        finalSnapshot: null,
      };
    }
  }

  initCameraBehindRacer(gameState.camera, gameState.player);
  if (gameState.player2) {
    initCameraBehindRacer(gameState.camera2, gameState.player2);
  }
  return true;
}

let activeRaceSession = null; // { mode: 'TIME_TRIAL'|'TOURNAMENT'|'CONTEST', raceId, seed, descriptor, p1InputsRLE, p2InputsRLE, tickCount, checkpoints }

function resetRaceInputLog(meta = null) {
  activeRaceSession = meta
    ? {
        ...meta,
        p1InputsRLE: [],
        p2InputsRLE: [],
        tickCount: 0,
        checkpoints: [],
        wreckBreakTriggered: false,
        wreckBreakChain: Promise.resolve(),
        committedBreakUids: [],
        brokenParts: [],
        settled: false,
      }
    : null;
}

function maybeCommitSinglePartBreak(uid) {
  if (!uid || !isLoggedIn) return;
  if (gameState.sessionMode !== 'TIME_TRIAL' && gameState.sessionMode !== 'TOURNAMENT' && gameState.sessionMode !== 'CONTEST') return;
  const sess = activeRaceSession;
  if (!sess || sess.settled || sess.liveAuthority) return;
  if (!Array.isArray(sess.committedBreakUids)) sess.committedBreakUids = [];
  if (sess.committedBreakUids.includes(uid)) return;
  sess.committedBreakUids.push(uid);

  let url = null;
  let payload = null;
  if (gameState.sessionMode === 'TIME_TRIAL' && sess.raceId) {
    url = '/api/races/time-trial/wreck';
    payload = { raceId: sess.raceId, brokenPartUids: [...sess.committedBreakUids] };
  } else if (gameState.sessionMode === 'TOURNAMENT' && sess.tournamentId) {
    url = '/api/races/tournament/wreck';
    payload = { tournamentId: sess.tournamentId, round: sess.round, brokenPartUids: [...sess.committedBreakUids] };
  } else if (gameState.sessionMode === 'CONTEST' && sess.contestId) {
    url = '/api/races/contest/wreck';
    payload = { contestId: sess.contestId, brokenPartUids: [...sess.committedBreakUids] };
  }
  if (!url || !payload) return;

  // Serialize wreck-break writes in strict order so earlier responses never race or get dropped
  sess.wreckBreakChain = (sess.wreckBreakChain || Promise.resolve()).then(async () => {
    if (sess.settled) return null;
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        keepalive: true,
        body: JSON.stringify(payload),
      });
      if (resp.status === 401) {
        openFormbarLogin({ fallbackToRedirect: false });
        return null;
      }
      if (!resp.ok) {
        const idx = sess.committedBreakUids.indexOf(uid);
        if (idx >= 0) sess.committedBreakUids.splice(idx, 1);
        return null;
      }
      const data = await resp.json().catch(() => null);
      if (data && data.player && !sess.settled) {
        playerStore.applyServerState(data.player);
        garage.syncUI();
      }
      if (data && Array.isArray(data.brokenParts) && data.brokenParts.length > 0) {
        sess.brokenParts = data.brokenParts;
      }
      return data;
    } catch (err) {
      const idx = sess.committedBreakUids.indexOf(uid);
      if (idx >= 0) sess.committedBreakUids.splice(idx, 1);
      console.error('Failed to commit immediate part breakage:', err);
      return null;
    }
  });
}

function flushBrokenPartsOnUnload() {
  if (!isLoggedIn) return;
  if (gameState.sessionMode !== 'TIME_TRIAL' && gameState.sessionMode !== 'TOURNAMENT' && gameState.sessionMode !== 'CONTEST') return;
  const sess = activeRaceSession;
  if (!sess || sess.settled || sess.liveAuthority) return;
  const brokenPartUids = humanBrokenPartUids();
  if (brokenPartUids.length === 0) return;

  let url = null;
  let payload = null;
  if (gameState.sessionMode === 'TIME_TRIAL' && sess.raceId) {
    url = '/api/races/time-trial/wreck';
    payload = { raceId: sess.raceId, brokenPartUids };
  } else if (gameState.sessionMode === 'TOURNAMENT' && sess.tournamentId) {
    url = '/api/races/tournament/wreck';
    payload = { tournamentId: sess.tournamentId, round: sess.round, brokenPartUids };
  } else if (gameState.sessionMode === 'CONTEST' && sess.contestId) {
    url = '/api/races/contest/wreck';
    payload = { contestId: sess.contestId, brokenPartUids };
  }
  if (!url || !payload) return;

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      if (navigator.sendBeacon(url, blob)) return;
    }
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      keepalive: true,
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushBrokenPartsOnUnload);
}

/** Uids broken this race on the players' own cars (both of them in split screen). */
function humanBrokenPartUids() {
  return [gameState.player, gameState.player2Active ? gameState.player2 : null]
    .flatMap((r) => (r && Array.isArray(r.brokenPartUids) ? r.brokenPartUids : []));
}

function maybeTriggerImmediateWreckBreakage() {
  for (const uid of humanBrokenPartUids()) maybeCommitSinglePartBreak(uid);
}

async function awaitPendingWreckBreakage(sess = activeRaceSession) {
  if (sess && sess.wreckBreakChain) {
    await sess.wreckBreakChain;
  }
}

function recordRaceCheckpoint(sess, racers) {
  if (!sess || !Array.isArray(sess.checkpoints) || !Array.isArray(racers)) return;
  sess.tickCount = (sess.tickCount || 0) + 1;
  if (sess.tickCount % REPLAY_CHECKPOINT_INTERVAL !== 0) return;
  if (sess.checkpoints.length >= MAX_CHECKPOINTS) return;
  sess.checkpoints.push(buildCheckpointEntry(sess.tickCount, racers));
}

function recordRaceInputFrame(rleArr, input) {
  encodeRaceInputFrame(rleArr, input, MAX_REPLAY_TICKS);
}

async function launchSession({ sessionMode, mapDef, includeAI, totalLaps, seed = null, isRain = null, weather = null, descriptor = null, waitForServerSync = false }) {
  const allowIncomplete = sessionMode === 'PRACTICE';
  if (!gameState.assets) {
    cancelRaceLoading();
    return;
  }
  if (allowIncomplete) {
    const activeBuild = playerStore.getActiveBuild();
    if (!activeBuild || activeBuild.listedForSale) {
      cancelRaceLoading();
      return;
    }
  } else if (!descriptor && !checkActiveBuildReady()) {
    cancelRaceLoading();
    return;
  }
  if (gameState.mode === 'RACE_LOADING') {
    updateRaceLoading('LOADING TRACK', Math.max(gameState.raceLoading.progress, 0.58));
  } else {
    beginRaceLoading('LOADING TRACK', 0.48);
  }
  audio.unlock();
  audio.resetRaceTracking();
  const effectiveWeather = (descriptor && descriptor.weather) || weather;
  const effectiveIsRain = descriptor ? Boolean(descriptor.isRain) : isRain;
  // Career races follow the server descriptor (daily forecast); online is clear; practice passes its pick.
  // Lighting for career modes comes from daylightFactor (time of day), not weather presets.
  const weatherMode = effectiveWeather
    ? getWeatherMode(effectiveWeather, effectiveIsRain != null ? Boolean(effectiveIsRain) : undefined)
    : getWeatherMode(null, effectiveIsRain != null ? Boolean(effectiveIsRain) : false);
  gameState.weather = weatherMode.id;
  try {
    await ensureMapLoaded(mapDef, weatherMode.isRain, weatherMode.id);
  } catch (err) {
    cancelRaceLoading();
    throw err;
  }
  // The connection dropped while loading and the player is at the start screen.
  if (gameState.mode === 'GATE') return;
  updateRaceLoading('BUILDING RACE GRID', 0.76);
  gameState.sessionMode = sessionMode;
  gameState.totalLaps = (descriptor && descriptor.totalLaps) || totalLaps;
  finishData = null;
  pendingFinishSubmission = null;
  finishScreenSeq += 1;
  let ok;
  try {
    ok = setupRacers(includeAI, descriptor ? descriptor.seed : seed, { descriptor, allowIncomplete });
  } catch (err) {
    cancelRaceLoading();
    throw err;
  }
  if (!ok) {
    cancelRaceLoading();
    return;
  }
  updateRaceLoading('SYNCING RACERS', 0.94);
  gameState.raceTime = 0;
  gameState.countdownTimer = getRaceStartTimer(sessionMode === 'CONTEST' || sessionMode === 'TOURNAMENT');
  if (waitForServerSync) {
    raceLoadingAwaitingServerSync = true;
    updateRaceLoading('WAITING FOR SERVER SYNC', 0.98);
  } else {
    finishRaceLoading();
  }
  if (mapDef && (mapDef.endless || mapDef.id === ENDLESS_MAP_ID)) placeOnEndlessStart();
}

async function startOnlineMatch(msg) {
  if (!gameState.assets || !msg) {
    cancelRaceLoading();
    return;
  }
  beginRaceLoading('LOADING ONLINE RACE', 0.18);
  const mapDef = MAPS.find((m) => m.id === msg.mapId) || MAPS[0];
  audio.unlock();
  audio.resetRaceTracking();
  const rainActive = Boolean(msg.isRain);
  gameState.weather = rainActive ? 'rain' : 'clear';
  updateRaceLoading('LOADING TRACK', 0.48);
  await ensureMapLoaded(mapDef, rainActive);
  updateRaceLoading('BUILDING PLAYER GRID', 0.76);

  if (msg.playerMoney != null) {
    playerStore.setMoneyFromServer(msg.playerMoney);
  }

  gameState.player2Active = false;
  gameState.tournament = null;
  gameState.contest = null;
  gameState.onlineTournament = msg.mode === 'tournament'
    ? {
        cupId: msg.cupId || 'blue-square',
        cupName: msg.cupName || getCupById(msg.cupId || 'blue-square').name,
        classId: msg.classId || 'STANDARD',
        classLabel: msg.classLabel || getCupClassById(msg.classId || 'STANDARD').fullLabel,
        round: Number(msg.round) || 0,
        totalRounds: Number(msg.totalRounds) || 5,
        entryFee: Number(msg.entryFee) || 0,
        standings: Array.isArray(msg.tournamentStandings) ? msg.tournamentStandings : [],
      }
    : null;
  resetCvars();
  gameState.sessionMode = 'ONLINE';
  gameState.totalLaps = msg.totalLaps || mapDef.laps || TOTAL_LAPS;
  finishData = null;
  finishScreenSeq += 1;
  gameState.boulders = Array.isArray(msg.boulders)
    ? msg.boulders.map((b) => ({
        id: b.id,
        x: b.x,
        y: b.y,
        z: b.z,
        groundZ: b.groundZ,
        vx: 0,
        vy: 0,
        vz: 0,
        size: b.size,
        radius: b.radius,
        height: b.height,
        weightFactor: b.weightFactor,
        variant: b.variant || 0,
        hit: false,
        stoppedTimer: 0,
        despawned: false,
      }))
    : [];
  gameState.particles = [];
  gameState.dnfAnnouncements = [];
  gameState.racers = [];
  gameState.player = null;
  gameState.player2 = null;

  for (const rDef of msg.roster || []) {
    if (rDef.isHuman) {
      applyCustomLivery(gameState.assets, rDef.vehicleId, rDef.color, rDef.body || 'suv');
    }
    const isLocal = rDef.id === msg.yourRacerId;
    const racer = createRacer(
      rDef.spec,
      rDef.slot,
      isLocal,
      rDef.index,
      rDef.initialZ,
      rDef.transmission || 'AUTO'
    );
    racer.id = rDef.id;
    racer.vehicleId = rDef.vehicleId;
    racer.body = rDef.body || racer.body || 'suv';
    racer.isHuman = Boolean(rDef.isHuman);
    racer.isLocalPlayer = isLocal;
    racer.disconnected = Boolean(rDef.disconnected);
    racer.displayName = rDef.displayName || rDef.buildName || 'RACER';
    racer.buildName = rDef.buildName || 'CUSTOM RIG';
    racer.playerNum = isLocal ? 1 : 0;
    if (racer.disconnected) {
      racer.exploded = true;
      racer.dnfReason = DNF_REASONS.QUIT;
      racer.explodeTimer = 1.2;
      racer.finished = true;
      racer.totalProgress = -100;
      racer._dnfAnnounced = true;
    }
    gameState.racers.push(racer);
    if (isLocal) gameState.player = racer;
  }

  if (!gameState.player && gameState.racers.length > 0) {
    gameState.player = gameState.racers[0];
  }

  initCameraBehindRacer(gameState.camera, gameState.player);
  gameState.raceTime = 0;
  gameState.countdownTimer = msg.countdownTimer ?? 3.0;
  gameState.onlineFinishGraceTimer = null;
  gameState.onlineAuthFinished = false;
  updateRaceLoading('SYNCING PLAYERS', 0.94);
  onlineClient.startInputPump(readOnlineInput);
  finishRaceLoading();
}

function handleOnlinePlayerDisconnected(racerId) {
  if (!racerId || racerId === onlineClient.yourRacerId) return;

  for (const r of gameState.racers) {
    if (r.id === racerId) {
      r.disconnected = true;
      if (!r.finished && !r.exploded) {
        r.exploded = true;
        r.dnfReason = DNF_REASONS.QUIT;
        r.explodeTimer = 1.2;
        r.finished = true;
        r.totalProgress = -100;
      }
    }
  }

  if (gameState.onlineTournament && Array.isArray(gameState.onlineTournament.standings)) {
    for (const entry of gameState.onlineTournament.standings) {
      if (entry.id === racerId) {
        entry.disconnected = true;
      }
    }
  }

  const markRowsDisconnected = (rows) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (row && row.id === racerId && row.rowClass !== 'player-row') {
        row.disconnected = true;
        row.rowClass = 'disconnected-row';
        if (typeof row.right === 'string' && !row.right.includes('LEFT')) {
          row.right = `${row.right} (LEFT)`;
        }
      }
    }
  };

  if (finishData) {
    markRowsDisconnected(finishData.rows);
    if (finishData._nextStepData) {
      markRowsDisconnected(finishData._nextStepData.rows);
    }
  }
}

/**
 * Racer lookup for scoreboards. Standings rows name the local player by vehicle id
 * ('player_suv' / PLAYER2_VEHICLE_ID: tournament tables, server round results) while the race
 * racer is 'P1' / 'P2', so a plain id map misses the player and the row falls back to the
 * default silver SUV. Index by id first, then vehicle id and the player slots.
 */
function racerLookup(racers) {
  const map = new Map();
  const list = (racers || []).filter(Boolean);
  for (const r of list) if (r.id != null) map.set(r.id, r);
  const alias = (key, r) => { if (key != null && !map.has(key)) map.set(key, r); };
  for (const r of list) {
    alias(r.vehicleId, r);
    if (r.playerNum === 1) { alias(VEHICLES[0].id, r); alias('P1', r); }
    if (r.playerNum === 2) { alias(PLAYER2_VEHICLE_ID, r); alias('P2', r); }
  }
  return map;
}

/**
 * Body and paint for an offline scoreboard row. The server's race descriptor carries no livery,
 * so its rows give a human the default blue: the local racer's own look wins for P1 / P2.
 */
function standingsRowLook(entry, racer) {
  const isHuman = Boolean(entry.isPlayer || entry.playerNum || entry.id === 'P1' || entry.id === 'P2');
  const [first, second] = isHuman ? [racer, entry] : [entry, racer];
  return {
    body: (first && first.body) || (second && second.body) || 'suv',
    color: (first && first.color) || (second && second.color) || [180, 200, 230],
  };
}

function formatRaceResultRight(r) {
  const pts = Number(r.roundPoints) || 0;
  const isDisconnected = Boolean(r.disconnected || r.dnfReason === DNF_REASONS.QUIT);
  if (isDisconnected) {
    if (!r.exploded && r.finishTime != null && r.finishTime > 0) {
      return `${formatTime(r.finishTime)} (LEFT) | +${pts} PTS`;
    }
    return `LEFT | 0 PTS`;
  }
  if (r.exploded) {
    return `DNF (${getDnfShortLabel(r.dnfReason)}) | 0 PTS`;
  }
  // Provisional table after a forfeit: the rest of the field is still out there.
  if (r.finished === false && !r.extrapolated && !(r.finishTime > 0)) return 'RACING...';
  const timeStr = r.finishTime != null && r.finishTime > 0
    ? `${r.extrapolated ? '~' : ''}${formatTime(r.finishTime)}`
    : 'DNF';
  return `${timeStr} | +${pts} PTS`;
}

function showTournamentStandingsStep(standingsFinishData, { playCashSound = false } = {}) {
  finishData = standingsFinishData;
  menuNav.finishIdx = 0;
  menuNav.finishRow = (Array.isArray(standingsFinishData.backupBuildIndices) && standingsFinishData.backupBuildIndices.length > 1) ? 1 : 0;
  if (playCashSound) audio.playMenuCash();
  else audio.playMenuSelect();
}

function showOnlineRoundFinished(msg) {
  if (msg && msg.player) {
    playerStore.applyServerState(msg.player);
    garage.syncUI();
  } else if (msg && msg.playerMoney != null) {
    playerStore.setMoneyFromServer(msg.playerMoney);
  }
  const standings = (msg && Array.isArray(msg.standings)) ? msg.standings : [];
  const raceStandings = (msg && Array.isArray(msg.raceStandings) && msg.raceStandings.length > 0)
    ? msg.raceStandings
    : standings;
  const localId = onlineClient.yourRacerId;
  const me = standings.find((s) => s.id === localId) || null;
  const meRace = raceStandings.find((s) => s.id === localId) || me;
  const roundNum = (Number(msg.round) || 0) + 1;
  const totalRounds = Number(msg.totalRounds) || 5;
  const brokenNames = Array.isArray(msg && msg.brokenParts)
    ? msg.brokenParts.map((bp) => bp.name || PARTS_CATALOG[bp.partId]?.name || bp.partId)
    : [];
  const brokenSummary = brokenNames.length > 0
    ? `Broken parts (remove in Garage to repair): ${brokenNames.join(', ')}`
    : '';
  const pitGirlRepairedName = msg && msg.pitGirlRepairedPart
    ? (msg.pitGirlRepairedPart.name || PARTS_CATALOG[msg.pitGirlRepairedPart.partId]?.name || msg.pitGirlRepairedPart.partId)
    : '';
  const pitGirlSummary = pitGirlRepairedName
    ? `Pit Girl fixed your ${pitGirlRepairedName}!`
    : '';
  const eliminatedNoVehicle = Boolean(msg && msg.eliminatedNoVehicle);
  const backupBuildIndices = (msg && msg.carBroken && !eliminatedNoVehicle && Array.isArray(msg.backupBuildIndices) && msg.backupBuildIndices.length > 0)
    ? msg.backupBuildIndices
    : null;
  const selectedBackupIdx = backupBuildIndices
    ? (backupBuildIndices.includes(msg.selectedBackupIdx) ? msg.selectedBackupIdx : backupBuildIndices[0])
    : null;

  const badge = `ONLINE ${msg.cupName || 'TOURNAMENT'}  •  RD ${roundNum}/${totalRounds}  •  ${msg.mapName || gameState.currentMap.name}`;
  const rankTitle = me
    ? (me.exploded
      ? `${getDnfBannerText(me.dnfReason)} (${ordinal(me.rank)} OVERALL)`
      : `${ordinal(me.rank)} OVERALL (+${me.roundPoints || 0} PTS)`)
    : `ROUND ${roundNum} COMPLETE`;
  let subtitle;
  if (eliminatedNoVehicle) {
    subtitle = brokenSummary
      ? `${brokenSummary}  •  No eligible backup car for ${msg.classLabel || 'this class'}!`
      : `Car broken! No eligible backup car for ${msg.classLabel || 'this class'}. Repair in Garage.`;
  } else if (backupBuildIndices) {
    subtitle = brokenSummary
      ? `${brokenSummary}  •  Next: ${msg.nextMapName || 'Next Round'} in ${msg.intermissionSec || 10}s`
      : `Car broken! Backup car ready for ${msg.nextMapName || 'Next Round'} in ${msg.intermissionSec || 10}s`;
  } else if (pitGirlSummary && brokenSummary) {
    subtitle = `${pitGirlSummary}  •  ${brokenSummary}`;
  } else if (pitGirlSummary) {
    subtitle = `${pitGirlSummary}  •  Next: ${msg.nextMapName || 'Next Round'} in ${msg.intermissionSec || 10}s`;
  } else if (brokenSummary) {
    subtitle = `${brokenSummary}  •  Next: ${msg.nextMapName || 'Next Round'} in ${msg.intermissionSec || 10}s`;
  } else {
    subtitle = `Next: ${msg.nextMapName || 'Next Round'} starting in ${msg.intermissionSec || 10}s  •  Payouts at Tournament End`;
  }

  const racerById = racerLookup(gameState.racers);
  const rows = standings.map((s) => {
    const isMe = s.id === localId;
    const isDisconnected = !isMe && Boolean(s.disconnected || s.dnfReason === DNF_REASONS.QUIT);
    const tag = isMe ? ' (YOU)' : (s.isHuman ? '' : ' [BOT]');
    const roundTag = isDisconnected
      ? 'LEFT'
      : (s.exploded ? `DNF (${getDnfShortLabel(s.dnfReason)})` : `+${s.roundPoints || 0}`);
    const rObj = racerById.get(s.id);
    return {
      id: s.id,
      left: `${ordinal(s.rank)}  ${s.displayName}${tag}`,
      right: `${roundTag} | ${s.points || 0} PTS`,
      rowClass: isMe ? 'player-row' : (isDisconnected ? 'disconnected-row' : (s.isHuman ? 'player2-row' : '')),
      disconnected: isDisconnected,
      body: s.body || (rObj && rObj.body) || 'suv',
      color: s.color || (rObj && rObj.color) || [180, 200, 230],
    };
  });

  const tournamentStandingsData = {
    badge,
    rankTitle,
    subtitle,
    rows,
    primaryLabel: eliminatedNoVehicle ? 'REPAIR IN GARAGE' : `NEXT ROUND SOON...`,
    onPrimary: eliminatedNoVehicle
      ? () => {
        onlineClient.disconnect();
        gameState.onlineTournament = null;
        openGarage('BUILD_MENU');
      }
      : null,
    showSecondary: false,
    secondaryLabel: '',
    onSecondary: null,
    backupBuildIndices,
    selectedBackupIdx,
    nextRoundNum: backupBuildIndices ? (roundNum + 1) : null,
    onSelectBackup: backupBuildIndices
      ? (idx) => {
        if (!finishData || !finishData.backupBuildIndices || !finishData.backupBuildIndices.includes(idx)) return;
        audio.playMenuSelect();
        finishData.selectedBackupIdx = idx;
        onlineClient.selectTournamentBuild(idx);
      }
      : null,
  };

  const hasExtrapolated = raceStandings.some((s) => s.extrapolated);
  const raceRows = raceStandings.map((s) => {
    const isMe = s.id === localId;
    const isDisconnected = !isMe && Boolean(s.disconnected || s.dnfReason === DNF_REASONS.QUIT);
    const tag = isMe ? ' (YOU)' : (s.isHuman ? '' : ' [BOT]');
    const rObj = racerById.get(s.id);
    return {
      id: s.id,
      left: `${ordinal(s.rank)}  ${s.displayName}${tag}`,
      right: formatRaceResultRight(s),
      rowClass: isMe ? 'player-row' : (isDisconnected ? 'disconnected-row' : (s.isHuman ? 'player2-row' : '')),
      disconnected: isDisconnected,
      body: s.body || (rObj && rObj.body) || 'suv',
      color: s.color || (rObj && rObj.color) || [180, 200, 230],
    };
  });

  const raceSubtitleSuffix = eliminatedNoVehicle
    ? 'Car broken (no eligible backup)  •  Press NEXT'
    : (backupBuildIndices
      ? `Car broken! Press NEXT to pick backup car (${msg.intermissionSec || 10}s)`
      : (pitGirlSummary
        ? `${pitGirlSummary}  •  Next: ${msg.nextMapName || 'Next Round'} in ${msg.intermissionSec || 10}s`
        : `Next: ${msg.nextMapName || 'Next Round'} in ${msg.intermissionSec || 10}s`));

  finishData = {
    badge: `ONLINE ${msg.cupName || 'TOURNAMENT'}  •  RD ${roundNum}/${totalRounds}  •  RACE RESULTS`,
    rankTitle: meRace
      ? (meRace.exploded
        ? `${getDnfBannerText(meRace.dnfReason)} (0 PTS)`
        : `${ordinal(meRace.rank)} PLACE! (+${meRace.roundPoints || 0} PTS)`)
      : `ROUND ${roundNum} RESULTS`,
    subtitle: `${msg.mapName || gameState.currentMap.name}${hasExtrapolated ? '  •  ~ SIMULATED' : ''}  •  ${raceSubtitleSuffix}`,
    rows: raceRows,
    primaryLabel: 'NEXT',
    onPrimary: () => showTournamentStandingsStep(tournamentStandingsData),
    _nextStepData: tournamentStandingsData,
    showSecondary: false,
    secondaryLabel: '',
    onSecondary: null,
  };

  gameState.mode = 'FINISHED';
  menuNav.finishIdx = 0;
  menuNav.finishRow = 0;
  audio.silenceEngines(0.08);
  if (eliminatedNoVehicle || (meRace && meRace.exploded)) audio.playMenuError();
  else audio.playMenuSuccess();
  syncUICanvasVisibility();
}

function showOnlineFinishScreen(msg) {
  const standings = (msg && Array.isArray(msg.standings)) ? msg.standings : [];
  const localId = onlineClient.yourRacerId;
  const me = standings.find((s) => s.id === localId) || null;
  const isTournament = msg && msg.mode === 'tournament';

  if (msg && msg.player) {
    playerStore.applyServerState(msg.player);
    garage.syncUI();
  } else if (msg && msg.playerMoney != null) {
    playerStore.setMoneyFromServer(msg.playerMoney);
  }
  if (msg && Array.isArray(msg.listings)) {
    marketplace.applyServerListings(msg.listings);
  }

  let badge;
  let rankTitle;
  let subtitle;
  let rows;
  let onPrimary;

  const racerById = racerLookup(gameState.racers);

  if (isTournament) {
    const classTag = msg.classLabel || getCupClassById(msg.classId || 'STANDARD').fullLabel;
    badge = `ONLINE ${msg.cupName || 'TOURNAMENT'} • ${classTag} COMPLETE`;
    rankTitle = me
      ? (me.rank === 1 ? 'CHAMPION!' : `${ordinal(me.rank)} OVERALL`)
      : 'TOURNAMENT COMPLETE';
    subtitle = 'ONLINE TOURNAMENT  •  NO ENTRY FEE / NO PAYOUT';

    rows = standings.map((s) => {
      const isMe = s.id === localId;
      const isDisconnected = !isMe && Boolean(s.disconnected || s.dnfReason === DNF_REASONS.QUIT);
      const tag = isMe ? ' (YOU)' : (s.isHuman ? '' : ' [BOT]');
      const dnfTag = isDisconnected
        ? 'LEFT • '
        : (s.exploded ? `DNF (${getDnfShortLabel(s.dnfReason)}) • ` : '');
      const rObj = racerById.get(s.id);
      return {
        id: s.id,
        left: `${ordinal(s.rank)}  ${s.displayName}${tag}`,
        right: `${dnfTag}${s.points || 0} PTS`,
        rowClass: isMe ? 'player-row' : (isDisconnected ? 'disconnected-row' : (s.isHuman ? 'player2-row' : '')),
        disconnected: isDisconnected,
        body: s.body || (rObj && rObj.body) || 'suv',
        color: s.color || (rObj && rObj.color) || [180, 200, 230],
      };
    });

    const replayCupId = msg.cupId || 'blue-square';
    const replayClassId = msg.classId || 'STANDARD';
    onPrimary = () => promptOnlineTournamentVehicle(replayCupId, replayClassId);

    const tournamentStandingsData = {
      badge,
      rankTitle,
      subtitle,
      rows,
      primaryLabel: 'PLAY AGAIN',
      onPrimary,
      showSecondary: false,
      secondaryLabel: '',
      onSecondary: null,
    };

    const raceStandings = (msg && Array.isArray(msg.raceStandings) && msg.raceStandings.length > 0)
      ? msg.raceStandings
      : standings;
    const meRace = raceStandings.find((s) => s.id === localId) || me;
    const hasExtrapolated = raceStandings.some((s) => s.extrapolated);
    const raceRows = raceStandings.map((s) => {
      const isMe = s.id === localId;
      const isDisconnected = !isMe && Boolean(s.disconnected || s.dnfReason === DNF_REASONS.QUIT);
      const tag = isMe ? ' (YOU)' : (s.isHuman ? '' : ' [BOT]');
      const rObj = racerById.get(s.id);
      return {
        id: s.id,
        left: `${ordinal(s.rank)}  ${s.displayName}${tag}`,
        right: formatRaceResultRight(s),
        rowClass: isMe ? 'player-row' : (isDisconnected ? 'disconnected-row' : (s.isHuman ? 'player2-row' : '')),
        disconnected: isDisconnected,
        body: s.body || (rObj && rObj.body) || 'suv',
        color: s.color || (rObj && rObj.color) || [180, 200, 230],
      };
    });

    gameState.onlineTournament = null;
    finishData = {
      badge: `ONLINE ${msg.cupName || 'TOURNAMENT'}  •  FINAL RACE RESULTS`,
      rankTitle: meRace
        ? (meRace.exploded
          ? `${getDnfBannerText(meRace.dnfReason)} (0 PTS)`
          : `${ordinal(meRace.rank)} PLACE! (+${meRace.roundPoints || 0} PTS)`)
        : 'FINAL RACE COMPLETE',
      subtitle: `${(msg && msg.mapName) || gameState.currentMap.name}${hasExtrapolated ? '  •  ~ SIMULATED' : ''}  •  Press NEXT for Final Tournament Standings`,
      rows: raceRows,
      primaryLabel: 'NEXT',
      onPrimary: () => showTournamentStandingsStep(tournamentStandingsData, { playCashSound: false }),
      _nextStepData: tournamentStandingsData,
      showSecondary: false,
      secondaryLabel: '',
      onSecondary: null,
    };
  } else {
    const hasExtrapolated = standings.some((s) => s.extrapolated);
    badge = `ONLINE CONTEST  •  ${(msg && msg.mapName) || gameState.currentMap.name}`;
    rankTitle = me
      ? (me.exploded ? getDnfBannerText(me.dnfReason) : `${ordinal(me.rank)} PLACE!`)
      : 'MATCH COMPLETE';
    subtitle = `SERVER-AUTHORITATIVE ONLINE CONTEST${hasExtrapolated ? '  •  ~ SIMULATED' : ''}  •  NO ENTRY FEE / NO PAYOUT`;

    rows = standings.map((s) => {
      const isMe = s.id === localId;
      const isDisconnected = !isMe && Boolean(s.disconnected || s.dnfReason === DNF_REASONS.QUIT);
      const tag = isMe ? ' (YOU)' : (s.isHuman ? '' : ' [BOT]');
      let timeTxt;
      if (isDisconnected) {
        timeTxt = !s.exploded && s.finishTime != null
          ? `${formatTime(s.finishTime)} (LEFT)`
          : 'LEFT';
      } else {
        timeTxt = s.exploded
          ? `DNF (${getDnfShortLabel(s.dnfReason)})`
          : (s.finishTime != null ? `${s.extrapolated ? '~' : ''}${formatTime(s.finishTime)}` : 'DNF');
      }
      const rObj = racerById.get(s.id);
      return {
        id: s.id,
        left: `${ordinal(s.rank)}  ${s.displayName}${tag}`,
        right: timeTxt,
        rowClass: isMe ? 'player-row' : (isDisconnected ? 'disconnected-row' : (s.isHuman ? 'player2-row' : '')),
        disconnected: isDisconnected,
        body: s.body || (rObj && rObj.body) || 'suv',
        color: s.color || (rObj && rObj.color) || [180, 200, 230],
      };
    });

    gameState.onlineTournament = null;
    finishData = {
      badge,
      rankTitle,
      subtitle,
      rows,
      buttons: [
        { label: 'MENU', variant: 'danger', onClick: () => openMainMenu() },
      ],
    };
  }

  gameState.mode = 'FINISHED';
  menuNav.finishIdx = 0;
  menuNav.finishRow = 0;
  audio.silenceEngines(0.08);
  if (me && me.exploded && !isTournament) audio.playMenuError();
  else audio.playMenuSuccess();
  syncUICanvasVisibility();
}

async function startPractice(weatherId = gameState.weather || 'clear', mapDef = null) {
  if (!playerStore.getActiveBuild()) {
    cancelRaceLoading();
    return;
  }
  beginRaceLoading('PREPARING PRACTICE RACE', 0.16);
  gameState.tournament = null;
  gameState.contest = null;
  resetRaceInputLog(null);
  const targetMap = mapDef || MAPS[0]; // Default map (Canyon Rallycross) unless a custom map was selected
  gameState.practiceMapDef = targetMap;
  const seed = Math.floor(Math.random() * 0x7fffffff);
  try {
    await launchSession({
      sessionMode: 'PRACTICE',
      mapDef: targetMap,
      includeAI: false,
      totalLaps: Infinity,
      seed,
      weather: weatherId,
    });
  } catch (err) {
    console.error('Failed to start Practice session:', err);
    cancelRaceLoading();
    audio.playMenuError();
  }
}

async function startTimeTrial(mapIdx = gameState.selectedTTMapIdx, _weatherId = 'clear', { onFail = () => {} } = {}) {
  if (isStartingRace || !checkActiveBuildReady()) {
    cancelRaceLoading();
    return;
  }
  // From a track POI: remember where the world cars are parked so LEAVE comes back here.
  if (gameState.sessionMode === 'WORLD' && gameState.player) {
    worldTimeTrialReturn = captureWorldReturn();
  }
  beginRaceLoading('CONTACTING RACE SERVER', 0.16);
  isStartingRace = true;
  try {
    gameState.tournament = null;
    gameState.contest = null;
    const lockedCupId = getLockedTTCupId();
    if (lockedCupId) gameState.selectedTTCupId = lockedCupId;
    const cupMaps = getMapsByCup(gameState.selectedTTCupId);
    const clampedIdx = Math.max(0, Math.min(cupMaps.length - 1, mapIdx));
    const mapDef = cupMaps[clampedIdx] || cupMaps[0];
    gameState.selectedTTMapIdx = clampedIdx;
    // Offline fallback is clear; logged-in runs use the server descriptor (career day weather).
    const weatherMode = getWeatherMode('clear');
    if (!isLoggedIn) {
      const seed = Math.floor(Math.random() * 0x7fffffff);
      resetRaceInputLog(null);
      updateRaceLoading('PREPARING TIME TRIAL', 0.34);
      await launchSession({
        sessionMode: 'TIME_TRIAL',
        mapDef,
        includeAI: false,
        totalLaps: mapDef.laps || TOTAL_LAPS,
        seed,
        weather: weatherMode.id,
        isRain: Boolean(weatherMode.isRain),
      });
      return;
    }
    updateRaceLoading('CONTACTING RACE SERVER', 0.28);
    const p2Active = Boolean(gameState.player2Active);
    const p2Info = p2Active ? getPlayer2BuildInfo() : null;
    const resp = await fetch('/api/races/time-trial/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        mapId: mapDef.id,
        weather: weatherMode.id,
        player2Active: p2Active,
        player2BuildIdx: p2Active && p2Info ? p2Info.buildIdx : null,
        clientRequestId: makeClientRequestId(),
        compatHash: clientCompatHash(),
        ...racePoolStartFields(),
      }),
    });
    if (resp.status === 401) {
      openFormbarLogin({ fallbackToRedirect: false });
      return;
    }
    const data = await resp.json().catch(() => null);
    if (reloadOnCompatMismatch(data)) return;
    if (!resp.ok || !data || !data.raceId) {
      audio.playMenuError();
      onFail((data && data.error) || `The server refused (${resp.status}).`);
      return;
    }
    updateRaceLoading('RACE DATA RECEIVED', 0.52);
    const descriptor = data.descriptor || null;
    const serverWeather = normalizeLeaderboardWeather((descriptor && descriptor.weather) ?? data.weather ?? weatherMode.id, Boolean((descriptor && descriptor.isRain) ?? data.isRain));
    const serverWeatherMode = getWeatherMode(serverWeather, Boolean((descriptor && descriptor.isRain) ?? data.isRain));
    resetRaceInputLog({
      mode: 'TIME_TRIAL',
      raceId: data.raceId,
      seed: (descriptor && descriptor.seed) || data.seed,
      descriptor,
      liveAuthority: data.authorityMode === 'live',
    });
    await launchSession({
      sessionMode: 'TIME_TRIAL',
      mapDef,
      includeAI: false,
      totalLaps: (descriptor && descriptor.totalLaps) || mapDef.laps || TOTAL_LAPS,
      seed: (descriptor && descriptor.seed) || data.seed,
      weather: serverWeatherMode.id,
      isRain: Boolean(serverWeatherMode.isRain),
      descriptor,
      waitForServerSync: data.authorityMode === 'live',
    });
    if (data.authorityMode === 'live') {
      onlineClient.connectPrivateRace(data.raceId, 0);
    }
  } catch (err) {
    console.error('Failed to start Time Trial session:', err);
    cancelRaceLoading(true);
    audio.playMenuError();
    onFail(String((err && err.message) || err));
  } finally {
    isStartingRace = false;
    cancelRaceLoading();
  }
}

async function startTournament(
  cupId = gameState.selectedTournCupId,
  classId = gameState.selectedTournClassId,
  { devStart = null, onFail = () => {} } = {} // devStart: teacher console start, checked by the server
) {
  if (isStartingRace || !checkActiveBuildReady()) {
    cancelRaceLoading();
    return;
  }
  const { fromWorld, homeBuildIds } = racePoolStartFields();
  const racePool = fromWorld ? { homeBuildIds, includeTow: true } : null;
  const cup = getCupById(cupId);
  const cupClass = getCupClassById(classId);
  const entryFee = getCupEntryFee(cup, cupClass.id);
  if (entryFee > 0 && playerStore.getMoney() < entryFee) {
    cancelRaceLoading();
    audio.playMenuError();
    return;
  }

  beginRaceLoading('CONTACTING RACE SERVER', 0.16);
  isStartingRace = true;
  let tournamentStartData = null;
  try {
    const p2Active = Boolean(gameState.player2Active);
    const p2Info = p2Active ? getPlayer2BuildInfo() : null;
    let startData = null;
    updateRaceLoading('CONTACTING RACE SERVER', 0.28);
    const resp = await fetch('/api/races/tournament/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        cupId: cup.id,
        classId: cupClass.id,
        player2Active: p2Active,
        player2BuildIdx: p2Active && p2Info ? p2Info.buildIdx : null,
        clientRequestId: makeClientRequestId(),
        compatHash: clientCompatHash(),
        devStart,
        fromWorld: Boolean(racePool),
        homeBuildIds: racePool ? racePool.homeBuildIds : null,
        startIntegrityByBuild: fromWorld ? trackPoiStartIntegrity() : null,
      }),
    });
    if (resp.status === 401) {
      openFormbarLogin({ fallbackToRedirect: false });
      return;
    }
    startData = await resp.json().catch(() => null);
    tournamentStartData = startData;
    if (reloadOnCompatMismatch(startData)) return;
    if (!resp.ok || !startData || !startData.tournamentId) {
      audio.playMenuError();
      onFail((startData && startData.error) || `The server refused (${resp.status}).`);
      return;
    }
    updateRaceLoading('RACE DATA RECEIVED', 0.52);

    if (startData.player) {
      playerStore.applyServerState(startData.player);
      garage.syncUI();
    }
    if (entryFee > 0) {
      audio.playMenuCash();
    }

    const cupMaps = getMapsByCup(cup.id);
    const descriptor = startData.descriptor || null;
    const build = (descriptor && descriptor.p1Build) || playerStore.getActiveBuild();
    const p2BuildName = (descriptor && descriptor.p2Build && descriptor.p2Build.name)
      || (p2Info && p2Info.build && p2Info.build.name)
      || build.name;
    const standings = new Map();
    standings.set(VEHICLES[0].id, {
      id: VEHICLES[0].id,
      name: p2Active ? `${build.name} (P1)` : build.name,
      isPlayer: true,
      playerNum: 1,
      points: 0,
    });
    if (p2Active) {
      standings.set(PLAYER2_VEHICLE_ID, {
        id: PLAYER2_VEHICLE_ID,
        name: `${p2BuildName} (P2)`,
        isPlayer: true,
        playerNum: 2,
        points: 0,
      });
    }
    const humanChassisIds = p2Active
      ? [build.chassisId, (descriptor && descriptor.p2Build && descriptor.p2Build.chassisId) || (p2Info && p2Info.build && p2Info.build.chassisId) || build.chassisId]
      : [build.chassisId];
    const aiVehicleIdsFromServer = (descriptor && Array.isArray(descriptor.aiVehicleIds) && descriptor.aiVehicleIds.length > 0)
      ? descriptor.aiVehicleIds
      : startData.aiVehicleIds;
    const aiVehicles = (Array.isArray(aiVehicleIdsFromServer) && aiVehicleIdsFromServer.length > 0)
      ? getAiVehiclesByIds(aiVehicleIdsFromServer)
      : selectBalancedAiVehicles(humanChassisIds, RACE_GRID_SIZE);
    for (const aiVeh of aiVehicles) {
      standings.set(aiVeh.id, {
        id: aiVeh.id,
        name: aiVeh.name,
        isPlayer: false,
        playerNum: 0,
        points: 0,
      });
    }
    gameState.tournament = {
      tournamentId: startData.tournamentId,
      cupId: cup.id,
      cup,
      classId: cupClass.id,
      cupClass,
      entryFee,
      maps: cupMaps,
      round: 0,
      totalRounds: cupMaps.length,
      seed: (descriptor && descriptor.seed) || startData.seed,
      isRain: Boolean((descriptor && descriptor.isRain) ?? startData.isRain),
      aiVehicleIds: aiVehicles.map((v) => v.id),
      nextDescriptor: descriptor,
      standings,
      completed: false,
      liveAuthority: startData.authorityMode === 'live',
      racePool,
    };
    gameState.contest = null;
    isStartingRace = false;
    await startTournamentRound(0);
  } catch (err) {
    console.error('Failed to start Tournament session:', err);
    if (tournamentStartData?.tournamentId) {
      await cancelFailedPaidRace('TOURNAMENT', tournamentStartData.tournamentId, 0);
    }
    cancelRaceLoading(true);
    audio.playMenuError();
    onFail(String((err && err.message) || err));
  } finally {
    isStartingRace = false;
    cancelRaceLoading();
  }
}

async function startContest(
  cupId = gameState.selectedContestCupId,
  classId = gameState.selectedContestClassId,
  { devStart = null, onFail = () => {} } = {} // devStart: teacher console start, checked by the server
) {
  if (isStartingRace || !checkActiveBuildReady()) {
    cancelRaceLoading();
    return;
  }
  const cup = getCupById(cupId);
  const cupClass = getCupClassById(classId);
  const entryFee = getContestEntryFee(cup, cupClass.id);
  const prize = getContestPrize(cup, cupClass.id);
  if (entryFee > 0 && playerStore.getMoney() < entryFee) {
    cancelRaceLoading();
    audio.playMenuError();
    return;
  }

  beginRaceLoading('CONTACTING RACE SERVER', 0.16);
  isStartingRace = true;
  let contestStartData = null;
  try {
    const p2Active = Boolean(gameState.player2Active);
    const p2Info = p2Active ? getPlayer2BuildInfo() : null;
    updateRaceLoading('CONTACTING RACE SERVER', 0.28);
    const resp = await fetch('/api/races/contest/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        cupId: cup.id,
        classId: cupClass.id,
        player2Active: p2Active,
        player2BuildIdx: p2Active && p2Info ? p2Info.buildIdx : null,
        clientRequestId: makeClientRequestId(),
        compatHash: clientCompatHash(),
        devStart,
        ...racePoolStartFields(),
        startIntegrityByBuild: gameState.sessionMode === 'WORLD' ? trackPoiStartIntegrity() : null,
      }),
    });
    if (resp.status === 401) {
      openFormbarLogin({ fallbackToRedirect: false });
      return;
    }
    const startData = await resp.json().catch(() => null);
    contestStartData = startData;
    if (reloadOnCompatMismatch(startData)) return;
    if (!resp.ok || !startData || !startData.contestId) {
      audio.playMenuError();
      onFail((startData && startData.error) || `The server refused (${resp.status}).`);
      return;
    }
    updateRaceLoading('RACE DATA RECEIVED', 0.52);

    if (startData.player) {
      playerStore.applyServerState(startData.player);
      garage.syncUI();
    }
    if (entryFee > 0) {
      audio.playMenuCash();
    }

    const descriptor = startData.descriptor || null;
    const cupMaps = getMapsByCup(cup.id);
    const mapId = (descriptor && descriptor.mapId) || startData.mapId;
    const mapDef = MAPS.find((m) => m.id === mapId) || cupMaps[0] || MAPS[0];
    const weatherMode = getWeatherMode((descriptor && descriptor.weather) || startData.weather, Boolean((descriptor && descriptor.isRain) ?? startData.isRain));
    gameState.tournament = null;
    gameState.contest = {
      contestId: startData.contestId,
      cupId: cup.id,
      cup,
      classId: cupClass.id,
      cupClass,
      entryFee: Number(startData.entryFee ?? entryFee) || 0,
      prize: Number(startData.prize ?? prize) || 0,
      mapDef,
      seed: (descriptor && descriptor.seed) || startData.seed || 1,
      weather: weatherMode.id,
      isRain: Boolean(weatherMode.isRain),
      descriptor,
      liveAuthority: startData.authorityMode === 'live',
      racePool: racePoolStartFields().fromWorld
        ? { homeBuildIds: worldHomeBuildIds(), includeTow: true }
        : null,
    };

    resetRaceInputLog({
      mode: 'CONTEST',
      contestId: startData.contestId,
      seed: gameState.contest.seed,
      descriptor,
      liveAuthority: Boolean(gameState.contest.liveAuthority),
    });
    await launchSession({
      sessionMode: 'CONTEST',
      mapDef,
      includeAI: true,
      totalLaps: (descriptor && descriptor.totalLaps) || getTournamentLaps(cup, mapDef),
      seed: gameState.contest.seed,
      weather: gameState.contest.weather,
      isRain: gameState.contest.isRain,
      descriptor,
      waitForServerSync: Boolean(gameState.contest.liveAuthority),
    });
    if (gameState.contest.liveAuthority) {
      onlineClient.connectPrivateRace(startData.contestId, 0);
    }
  } catch (err) {
    console.error('Failed to start Contest session:', err);
    if (contestStartData?.contestId) {
      await cancelFailedPaidRace('CONTEST', contestStartData.contestId, 0);
    }
    cancelRaceLoading(true);
    audio.playMenuError();
    onFail(String((err && err.message) || err));
  } finally {
    isStartingRace = false;
    cancelRaceLoading();
  }
}

async function startTournamentRound(roundIdx) {
  if (!gameState.tournament) {
    cancelRaceLoading();
    return;
  }
  if (!tournamentCarsReady()) {
    if (canCoverTournamentCars()) {
      promptTournamentBackupVehicle(gameState.tournament, roundIdx);
    } else {
      audio.playMenuError();
      requestQuitSession(() => {
        gameState.tournament = null;
        openGarage('BUILD_MENU');
      }, 'GARAGE');
    }
    return;
  }
  const t = gameState.tournament;
  if (gameState.mode === 'RACE_LOADING') {
    updateRaceLoading('PREPARING TOURNAMENT ROUND', Math.max(gameState.raceLoading.progress, 0.56));
  } else {
    beginRaceLoading('PREPARING TOURNAMENT ROUND', 0.22);
  }
  const cupMaps = t.maps || MAPS;
  const descriptor = (t.nextDescriptor && t.nextDescriptor.round === roundIdx) ? t.nextDescriptor : null;
  const mapDef = (descriptor && MAPS.find((m) => m.id === descriptor.mapId)) || cupMaps[roundIdx] || cupMaps[0];
  t.round = roundIdx;
  const roundSeed = (descriptor && descriptor.seed) || t.seed || 1;
  const roundIsRain = descriptor ? Boolean(descriptor.isRain) : Boolean(t.isRain);
  resetRaceInputLog({
    mode: 'TOURNAMENT',
    tournamentId: t.tournamentId,
    round: roundIdx,
    seed: roundSeed,
    descriptor,
    liveAuthority: Boolean(t.liveAuthority),
  });
  await launchSession({
    sessionMode: 'TOURNAMENT',
    mapDef,
    includeAI: true,
    totalLaps: (descriptor && descriptor.totalLaps) || getTournamentLaps(t.cupId || mapDef.cup, mapDef),
    seed: roundSeed,
    isRain: roundIsRain,
    descriptor,
    waitForServerSync: Boolean(t.liveAuthority),
  });
  if (t.liveAuthority) {
    onlineClient.connectPrivateRace(t.tournamentId, roundIdx);
  }
}

async function forfeitTournamentRound() {
  if (gameState.sessionMode !== 'TOURNAMENT' || !gameState.tournament) return;
  if (activeRaceSession && activeRaceSession.liveAuthority) {
    onlineClient.sendForfeit();
    showLiveForfeitWait();
    return;
  }
  let sorted;
  if (gameState.simState) {
    sorted = applyForfeitToSim(gameState.simState);
  } else {
    const p = gameState.player;
    const p2 = gameState.player2Active ? gameState.player2 : null;
    if (p && !p.finished && !p.exploded) {
      p.finished = true;
      p.exploded = true;
      p.dnfReason = DNF_REASONS.FORFEIT;
      p.speed = 0;
      p.vx = 0;
      p.vy = 0;
    }
    if (p2 && !p2.finished && !p2.exploded) {
      p2.finished = true;
      p2.exploded = true;
      p2.dnfReason = DNF_REASONS.FORFEIT;
      p2.speed = 0;
      p2.vx = 0;
      p2.vy = 0;
    }
    sorted = updateRankings();
  }
  if (activeRaceSession) {
    activeRaceSession.forfeited = true;
  }

  showRaceWaitScreen({ badge: raceWaitBadge(), title: 'RETIRING...', subtitle: 'Recording your DNF...' });
  await nextPaint();
  gameState.mode = 'FINISHED';
  syncUICanvasVisibility();
  await showFinishScreen(sorted);
}

function requestForfeitTournamentRound() {
  if (gameState.sessionMode !== 'TOURNAMENT' || !gameState.tournament) return;
  const t = gameState.tournament;
  const mapName = (gameState.currentMap && gameState.currentMap.name) || `ROUND ${(t.round || 0) + 1}`;
  openConfirmModal({
    badge: 'FORFEIT ROUND?',
    rightPill: `RD ${(t.round || 0) + 1}/${t.totalRounds}`,
    title: `FORFEIT ${mapName}?`,
    desc: 'Retire from this round with a DNF (0 PTS). You still get the garage before the next race, then Pit Girl fixes 1 broken part.',
    confirmLabel: 'FORFEIT',
    confirmVariant: 'danger',
    onConfirm: () => { forfeitTournamentRound(); },
  });
}

async function forfeitTimeTrial() {
  if (gameState.sessionMode !== 'TIME_TRIAL') return;
  if (activeRaceSession && activeRaceSession.liveAuthority) {
    onlineClient.sendForfeit();
    showLiveForfeitWait();
    return;
  }
  let sorted;
  if (gameState.simState) {
    sorted = applyForfeitToSim(gameState.simState);
  } else {
    const p = gameState.player;
    const p2 = gameState.player2Active ? gameState.player2 : null;
    if (p && !p.finished && !p.exploded) {
      p.finished = true;
      p.exploded = true;
      p.dnfReason = DNF_REASONS.FORFEIT;
      p.speed = 0;
      p.vx = 0;
      p.vy = 0;
    }
    if (p2 && !p2.finished && !p2.exploded) {
      p2.finished = true;
      p2.exploded = true;
      p2.dnfReason = DNF_REASONS.FORFEIT;
      p2.speed = 0;
      p2.vx = 0;
      p2.vy = 0;
    }
    sorted = updateRankings();
  }
  if (activeRaceSession) {
    activeRaceSession.forfeited = true;
  }

  showRaceWaitScreen({ badge: raceWaitBadge(), title: 'RETIRING...', subtitle: 'Recording your DNF...' });
  await nextPaint();
  gameState.mode = 'FINISHED';
  syncUICanvasVisibility();
  await showFinishScreen(sorted);
}

function requestForfeitTimeTrial() {
  if (gameState.sessionMode !== 'TIME_TRIAL') return;
  const mapName = (gameState.currentMap && gameState.currentMap.name) || 'TIME TRIAL';
  openConfirmModal({
    badge: 'FORFEIT TIME TRIAL?',
    title: `FORFEIT ${mapName}?`,
    desc: 'Retire from this Time Trial with a DNF. Any parts broken during the run will NOT be restored.',
    confirmLabel: 'FORFEIT',
    confirmVariant: 'danger',
    onConfirm: () => { forfeitTimeTrial(); },
  });
}

async function forfeitContest() {
  if (gameState.sessionMode !== 'CONTEST' || !gameState.contest) return;
  if (activeRaceSession && activeRaceSession.liveAuthority) {
    onlineClient.sendForfeit();
    showLiveForfeitWait();
    return;
  }
  let sorted;
  if (gameState.simState) {
    sorted = applyForfeitToSim(gameState.simState);
  } else {
    const p = gameState.player;
    const p2 = gameState.player2Active ? gameState.player2 : null;
    if (p && !p.finished && !p.exploded) {
      p.finished = true;
      p.exploded = true;
      p.dnfReason = DNF_REASONS.FORFEIT;
      p.speed = 0;
      p.vx = 0;
      p.vy = 0;
    }
    if (p2 && !p2.finished && !p2.exploded) {
      p2.finished = true;
      p2.exploded = true;
      p2.dnfReason = DNF_REASONS.FORFEIT;
      p2.speed = 0;
      p2.vx = 0;
      p2.vy = 0;
    }
    sorted = updateRankings();
  }
  if (activeRaceSession) {
    activeRaceSession.forfeited = true;
  }

  showRaceWaitScreen({ badge: raceWaitBadge(), title: 'RETIRING...', subtitle: 'Recording your DNF...' });
  await nextPaint();
  gameState.mode = 'FINISHED';
  syncUICanvasVisibility();
  await showFinishScreen(sorted);
}

function requestForfeitContest() {
  if (gameState.sessionMode !== 'CONTEST' || !gameState.contest) return;
  const c = gameState.contest;
  const mapName = (gameState.currentMap && gameState.currentMap.name) || 'CONTEST';
  const fee = c.entryFee || 0;
  openConfirmModal({
    badge: 'FORFEIT CONTEST?',
    rightPill: fee > 0 ? `$${fee} ENTRY` : '',
    title: `FORFEIT ${mapName}?`,
    desc: fee > 0
      ? `Retire from this contest with a DNF ($0 prize). Your $${fee} entry fee will NOT be refunded and any parts broken during the race will NOT be restored.`
      : 'Retire from this contest with a DNF ($0 prize). Any parts broken during the race will NOT be restored.',
    confirmLabel: 'FORFEIT',
    confirmVariant: 'danger',
    onConfirm: () => { forfeitContest(); },
  });
}

function forfeitOnlineRace() {
  if (gameState.sessionMode !== 'ONLINE') return;
  const p = gameState.player;
  if (p && !p.finished && !p.exploded) {
    p.finished = true;
    p.exploded = true;
    p.dnfReason = DNF_REASONS.FORFEIT;
    p.explodeTimer = 1.2;
    p.speed = 0;
    p.vx = 0;
    p.vy = 0;
  }
  onlineClient.sendForfeit();
  if (gameState.mode === 'PAUSED') {
    gameState.mode = pausedFromMode || 'RACING';
  }
  syncUICanvasVisibility();
}

function requestForfeitOnlineRace() {
  if (gameState.sessionMode !== 'ONLINE') return;
  if (isRacerDone(gameState.player)) return;
  const isTourn = Boolean(gameState.onlineTournament);
  const mapName = (gameState.currentMap && gameState.currentMap.name) || 'ONLINE RACE';
  openConfirmModal({
    badge: isTourn ? 'FORFEIT ROUND?' : 'FORFEIT RACE?',
    title: `FORFEIT ${mapName}?`,
    desc: isTourn
      ? 'Retire from this round with a DNF (0 PTS) and watch the live scoreboard until the remaining players finish.'
      : 'Retire from this race with a DNF and watch the live scoreboard until the remaining players finish.',
    confirmLabel: 'FORFEIT',
    confirmVariant: 'danger',
    onConfirm: () => { forfeitOnlineRace(); },
  });
}

async function restartCurrentSession() {
  if (gameState.sessionMode === 'ONLINE') return;
  await awaitPendingWreckBreakage();
  if (gameState.sessionMode === 'PRACTICE') await startPractice(gameState.weather || 'clear', gameState.practiceMapDef || gameState.currentMap || MAPS[0]);
  else if (gameState.sessionMode === 'TIME_TRIAL') {
    if (!checkActiveBuildReady()) {
      if (getLegalVehicleEntries().length > 0) {
        promptTimeTrialVehicle(gameState.selectedTTMapIdx);
      } else {
        audio.playMenuError();
        openGarage('TITLE');
      }
      return;
    }
    await startTimeTrial(gameState.selectedTTMapIdx);
  }
  else if (gameState.sessionMode === 'TOURNAMENT' && gameState.tournament) {
    await startTournamentRound(gameState.tournament.round);
  }
}

// ---------------------------------------------------------------------------
// Finish / Leaderboard / Tournament Standings + Cash Payouts
// ---------------------------------------------------------------------------
async function showFinishScreen(sortedRacers) {
  const seq = ++finishScreenSeq;
  const p = gameState.player;
  const p2 = gameState.player2Active ? gameState.player2 : null;
  const sess = activeRaceSession;

  const needsTTVerify = Boolean(
    gameState.sessionMode === 'TIME_TRIAL' &&
    sess &&
    sess.raceId &&
    !sess.liveAuthority
  );
  const needsTournVerify = Boolean(
    gameState.sessionMode === 'TOURNAMENT' &&
    gameState.tournament &&
    sess &&
    sess.tournamentId &&
    !sess.liveAuthority
  );
  const needsContestVerify = Boolean(
    gameState.sessionMode === 'CONTEST' &&
    gameState.contest &&
    sess &&
    sess.contestId &&
    !sess.liveAuthority
  );
  const needsServerVerify = needsTTVerify || needsTournVerify || needsContestVerify;
  // After a forfeit the field may have most of the race left: extrapolating it here would
  // freeze the page for seconds. The server computes the official order anyway.
  const skipExtrapolation = Boolean(sess && sess.forfeited && needsServerVerify);

  // Freeze/cache provisional extrapolation ONCE using deep-cloning extrapolator so live state is never mutated.
  let cachedProvisionalTourn = null;
  if (gameState.sessionMode === 'TOURNAMENT' && gameState.tournament && !skipExtrapolation) {
    const t = gameState.tournament;
    const extrapolated = extrapolateUnfinishedRacers({
      racers: gameState.racers,
      track: gameState.track,
      boulders: gameState.boulders,
      raceTime: gameState.raceTime,
      totalLaps: gameState.totalLaps,
      seed: t.seed || 1,
    });
    const roundPointsObj = {};
    const roundStandings = extrapolated.map((r, idx) => {
      const pts = r.exploded ? 0 : (TOURNAMENT_POINTS[idx] || 0);
      roundPointsObj[r.id] = pts;
      return {
        id: r.id,
        name: r.name,
        playerNum: r.playerNum || 0,
        isHuman: Boolean(r.playerNum),
        finished: Boolean(r.finished),
        exploded: Boolean(r.exploded),
        dnfReason: r.dnfReason || null,
        finishTime: r.finished && !r.exploded ? r.finishTime : null,
        bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
        rank: idx + 1,
        roundPoints: pts,
        extrapolated: Boolean(r.extrapolated),
      };
    });
    cachedProvisionalTourn = { roundStandings, roundPointsObj };
  }

  let cachedProvisionalContest = null;
  if (gameState.sessionMode === 'CONTEST' && gameState.contest) {
    const c = gameState.contest;
    const extrapolated = skipExtrapolation
      ? [...(sortedRacers || gameState.racers)]
      : extrapolateUnfinishedRacers({
          racers: gameState.racers,
          track: gameState.track,
          boulders: gameState.boulders,
          raceTime: gameState.raceTime,
          totalLaps: gameState.totalLaps,
          seed: c.seed || 1,
        });
    cachedProvisionalContest = extrapolated.map((r, idx) => ({
      id: r.id,
      name: r.name,
      playerNum: r.playerNum || 0,
      isHuman: Boolean(r.playerNum),
      finished: Boolean(r.finished),
      exploded: Boolean(r.exploded),
      dnfReason: r.dnfReason || null,
      finishTime: r.finished && !r.exploded ? r.finishTime : null,
      rank: r.rank || (idx + 1),
      extrapolated: Boolean(r.extrapolated),
    }));
  }

  const formatSaleSummary = (saleRes) => {
    if (!saleRes) return '';
    const partsSold = Array.isArray(saleRes.sold) ? saleRes.sold : [];
    const buildsSold = Array.isArray(saleRes.soldBuilds) ? saleRes.soldBuilds : [];
    if (partsSold.length === 0 && buildsSold.length === 0) return '';
    const soldNames = [
      ...partsSold.map((s) => (PARTS_CATALOG[s.part.partId]?.name || s.part.partId)),
      ...buildsSold.map((s) => s.build.name),
    ].join(', ');
    return `FaceSpace Sold: ${soldNames} (+$${Number(saleRes.totalEarned || 0).toLocaleString()})`;
  };

  // Pure builder: NEVER mutates gameState.tournament, gameState.contest, or gameState.racers.
  const buildFinishPayloads = ({
    verificationStatus = null, // null | 'VERIFYING' | 'VERIFIED_FINISH' | 'VERIFIED_DNF' | 'REJECTED' | 'RETRYABLE_ERROR'
    errorText = '',
    errorCode = '',
    onRetry = null,
    brokenNames = [],
    facePlaceSaleSummary = '',
    serverTTRes = null,
    serverTournRes = null,
    serverContestRes = null,
  } = {}) => {
    const isVerifying = verificationStatus === 'VERIFYING';
    const isRejected = verificationStatus === 'REJECTED';
    const isRetryableError = verificationStatus === 'RETRYABLE_ERROR';
    const isVerified = verificationStatus === 'VERIFIED_FINISH' || verificationStatus === 'VERIFIED_DNF';
    const isFailed = isRejected || isRetryableError;

    const brokenSummary = brokenNames.length > 0
      ? `Broken parts (remove in Garage to repair): ${brokenNames.join(', ')}`
      : '';
    let badge = 'FINISH';
    let rankTitle = 'FINISH';
    let subtitle = '';
    const rows = [];
    let primaryLabel = 'RACE AGAIN';
    let onPrimary = () => restartCurrentSession();
    let showSecondary = false;
    let secondaryLabel = 'TRACKS';
    let onSecondary = () => openMainMenu();
    let buttons = null;
    let backupBuildIndices = null;
    let selectedBackupIdx = null;
    let nextRoundNum = null;

    let tournamentRaceResults = null;
    let tournamentFinalPayout = 0;
    let tournamentIsFinalRound = false;
    let contestPayout = 0;
    let digipogReward = null;

    if (gameState.sessionMode === 'PRACTICE') {
      const mapDef = gameState.currentMap;
      badge = p2 ? `2P PRACTICE • ${mapDef.name}` : `PRACTICE • ${mapDef.name}`;
      if (p2) {
        rankTitle = 'PRACTICE WRECKED!';
        subtitle = `P1: ${getDnfShortLabel(p.dnfReason)}  |  P2: ${getDnfShortLabel(p2.dnfReason)}  •  No parts broken`;
        rows.push({
          left: `P1  ${p.name}`,
          right: `BEST LAP ${formatTime(p.bestLapTime)}`,
          rowClass: 'player-row',
          body: p.body || 'suv',
          color: p.color || [45, 165, 255],
        });
        rows.push({
          left: `P2  ${p2.name}`,
          right: `BEST LAP ${formatTime(p2.bestLapTime)}`,
          rowClass: 'player2-row',
          body: p2.body || 'suv',
          color: p2.color || [255, 128, 36],
        });
      } else {
        rankTitle = `${getDnfBannerText(p.dnfReason)} — WRECKED!`;
        subtitle = `Best Lap: ${formatTime(p.bestLapTime)}  •  No parts broken in Practice`;
        rows.push({
          left: `P1  ${p.name}`,
          right: `BEST LAP ${formatTime(p.bestLapTime)}`,
          rowClass: 'player-row',
          body: p.body || 'suv',
          color: p.color || [45, 165, 255],
        });
      }

      primaryLabel = 'RESTART';
      onPrimary = () => restartCurrentSession();
      showSecondary = false;
    } else if (gameState.sessionMode === 'TIME_TRIAL') {
      const mapDef = gameState.currentMap;
      const verifiedTT = Boolean(isVerified && serverTTRes && serverTTRes.verified);
      const authP1 = (verifiedTT && serverTTRes.p1) ? serverTTRes.p1 : p;
      const authP2 = p2 ? ((verifiedTT && serverTTRes.p2) ? serverTTRes.p2 : p2) : null;
      const boardWeather = 'clear';
      badge = p2 ? `2P TIME TRIAL • ${mapDef.name}` : `TIME TRIAL • ${mapDef.name}`;

      if (isRejected) {
        rankTitle = 'VERIFICATION REJECTED';
        subtitle = `${errorText || 'Server rejected Time Trial replay.'}${errorCode ? ` (${errorCode})` : ''}`;
      } else if (isRetryableError) {
        rankTitle = 'SAVE FAILED — RETRY';
        subtitle = `${errorText || 'Could not reach server. Your replay is saved — press RETRY SAVE.'}`;
      } else if (p2 && authP2) {
        const bestRank = verifiedTT ? serverTTRes.bestRank : null;
        if (authP1.exploded && authP2.exploded) {
          rankTitle = 'BOTH DNF!';
          subtitle = brokenSummary || `P1: ${getDnfShortLabel(authP1.dnfReason)}  |  P2: ${getDnfShortLabel(authP2.dnfReason)}`;
        } else {
          const winner = authP1.exploded ? 'P2' : (authP2.exploded ? 'P1' : ((authP1.finishTime || 0) <= (authP2.finishTime || 0) ? 'P1' : 'P2'));
          rankTitle = bestRank ? `${winner} WINS! (#${bestRank} RECORD)` : `${winner} WINS!`;
          const p1Txt = authP1.exploded ? `DNF (${getDnfShortLabel(authP1.dnfReason)})` : formatTime(authP1.finishTime);
          const p2Txt = authP2.exploded ? `DNF (${getDnfShortLabel(authP2.dnfReason)})` : formatTime(authP2.finishTime);
          subtitle = `P1: ${p1Txt}  |  P2: ${p2Txt}`;
        }
      } else if (authP1.exploded) {
        rankTitle = `${getDnfBannerText(authP1.dnfReason)} — DNF!`;
        const localDiscrepancy = verifiedTT && !p.exploded ? ' (Server verified DNF)' : '';
        subtitle = (brokenSummary || `${getDnfShortLabel(authP1.dnfReason)} at ${formatTime(gameState.raceTime)}`) + localDiscrepancy;
      } else {
        const rank = verifiedTT ? serverTTRes.rank : null;
        rankTitle = isVerifying
          ? 'PROVISIONAL FINISH'
          : (rank ? `NEW #${rank} RECORD!` : 'RUN COMPLETE!');
        subtitle = isVerifying
          ? 'Footage being reviewed by the judges...'
          : (isLoggedIn
            ? `Total: ${formatTime(authP1.finishTime)}  |  Best Lap: ${formatTime(authP1.bestLapTime)}`
            : `Total: ${formatTime(authP1.finishTime)}  |  Best Lap: ${formatTime(authP1.bestLapTime)}  •  GUEST (NOT SAVED)`);
      }

      const board = ((verifiedTT && Array.isArray(serverTTRes.board))
        ? serverTTRes.board
        : leaderboards.getBoard(mapDef.id, boardWeather)).slice(0, 5);
      const playerBuilds = playerStore.getBuilds();
      board.forEach((entry, idx) => {
        let vBody = null;
        let vColor = null;
        if (entry.isPlayer && Array.isArray(playerBuilds)) {
          const entryBuildNorm = String(entry.build || '').replace(/\s*\(P[12]\)\s*$/i, '').trim().toUpperCase();
          const matchedBuild = playerBuilds.find((b) => b && b.name && b.name.trim().toUpperCase() === entryBuildNorm);
          if (matchedBuild) {
            vBody = computeBuildStats(matchedBuild).body;
            vColor = (LIVERY_COLORS[getBuildColorIdx(matchedBuild)] || LIVERY_COLORS[0]).rgb;
          }
        }
        if (!vBody) {
          const matchedVehicle = VEHICLES.find((v) => v.name.toUpperCase() === String(entry.name || '').toUpperCase());
          vBody = entry.isPlayer ? (p.body || 'suv') : (matchedVehicle ? matchedVehicle.body : VEHICLES[(idx + 1) % VEHICLES.length].body);
          vColor = entry.isPlayer ? (p.color || [45, 165, 255]) : (matchedVehicle ? matchedVehicle.color : VEHICLES[(idx + 1) % VEHICLES.length].color);
        }
        rows.push({
          left: `${ordinal(idx + 1)}  ${entry.name} (${entry.build})`,
          right: formatTime(entry.time),
          weather: 'clear',
          isWet: false,
          rowClass: entry.isPlayer ? 'player-row' : '',
          body: vBody,
          color: vColor,
        });
      });

      // The run is over: leave the course for the Time Trial menu, or by tow if the parked car is
      // DEAD or went out of bounds. A DNF can also go again while a race-ready car is left in the race inventory.
      const leaveButton = {
        label: timeTrialReturnNeedsTow() ? 'TOW HOME' : 'LEAVE',
        variant: 'danger',
        onClick: () => leaveFinishedTimeTrial(),
      };
      const allDnf = Boolean(authP1.exploded && (!authP2 || authP2.exploded));
      if (isFailed) {
        buttons = [
          { label: isRejected ? 'RETRY VERIFY' : 'RETRY SAVE', variant: 'secondary', onClick: onRetry },
          leaveButton,
        ];
      } else if (allDnf && getTournamentBackupIndices().length > 0) {
        buttons = [
          { label: 'CHANGE COURSE', variant: 'secondary', onClick: () => openTimeTrialMenu() },
          { label: 'CHANGE CAR', variant: 'secondary', onClick: () => promptTimeTrialVehicle(gameState.selectedTTMapIdx) },
          { label: 'RETRY', variant: 'active', onClick: () => retryTimeTrial() },
          leaveButton,
        ];
      } else {
        buttons = [leaveButton];
      }
    } else if (gameState.sessionMode === 'TOURNAMENT' && gameState.tournament) {
      const t = gameState.tournament;
      const cup = t.cup || getCupById(t.cupId);
      const cupMaps = t.maps || MAPS;
      const verifiedTourn = Boolean(isVerified && serverTournRes && serverTournRes.verified);
      const isFinalRound = verifiedTourn ? Boolean(serverTournRes.isFinalRound) : (t.round >= t.totalRounds - 1);
      tournamentIsFinalRound = isFinalRound;

      // Always clone standingsMap so buildFinishPayloads NEVER mutates t.standings!
      const standingsMap = new Map(Array.from(t.standings.entries()).map(([id, e]) => [id, { ...e }]));
      const roundPoints = new Map();
      let roundStandings = null;

      if (verifiedTourn && serverTournRes.roundPoints) {
        for (const [id, pts] of Object.entries(serverTournRes.roundPoints)) {
          roundPoints.set(id, pts);
        }
        if (Array.isArray(serverTournRes.roundStandings) && serverTournRes.roundStandings.length > 0) {
          roundStandings = serverTournRes.roundStandings;
        }
        if (Array.isArray(serverTournRes.champTable)) {
          standingsMap.clear();
          for (const e of serverTournRes.champTable) {
            standingsMap.set(e.id, { ...e });
          }
        }
      } else if (cachedProvisionalTourn) {
        roundStandings = cachedProvisionalTourn.roundStandings;
        for (const [id, pts] of Object.entries(cachedProvisionalTourn.roundPointsObj)) {
          roundPoints.set(id, pts);
          if (!isFailed) {
            const entry = standingsMap.get(id);
            if (entry) entry.points += pts;
          }
        }
      }

      if (!roundStandings) {
        roundStandings = sortedRacers.map((r, idx) => ({
          id: r.id,
          name: r.name,
          playerNum: r.playerNum || 0,
          isHuman: Boolean(r.playerNum),
          finished: Boolean(r.finished),
          exploded: Boolean(r.exploded),
          dnfReason: r.dnfReason || null,
          finishTime: r.finished && !r.exploded ? r.finishTime : null,
          bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
          rank: idx + 1,
          roundPoints: roundPoints.get(r.id) || 0,
          extrapolated: false,
        }));
      }

      const roundStandingsById = new Map(roundStandings.map((r) => [r.id, r]));
      for (const r of roundStandings) {
        const aliases = [r.racerId, r.playerNum === 1 ? VEHICLES[0].id : null, r.playerNum === 2 ? PLAYER2_VEHICLE_ID : null,
          r.playerNum === 1 ? 'P1' : null, r.playerNum === 2 ? 'P2' : null];
        for (const key of aliases) if (key != null && !roundStandingsById.has(key)) roundStandingsById.set(key, r);
      }
      const p1Race = roundStandingsById.get(p.id) || { rank: p.rank, exploded: p.exploded, dnfReason: p.dnfReason, roundPoints: roundPoints.get(p.id) || 0 };
      const p2Race = p2 ? (roundStandingsById.get(p2.id) || { rank: p2.rank, exploded: p2.exploded, dnfReason: p2.dnfReason, roundPoints: roundPoints.get(p2.id) || 0 }) : null;

      const champTable = Array.from(standingsMap.values()).sort((a, b) => b.points - a.points);
      const p1ChampRank = champTable.findIndex((e) => e.playerNum === 1 || (e.isPlayer && !e.playerNum)) + 1;
      const p2ChampRank = p2 ? champTable.findIndex((e) => e.playerNum === 2) + 1 : Infinity;
      const bestChampRank = Math.min(p1ChampRank, p2ChampRank);

      const p1RoundPts = roundPoints.get(p.id) || 0;
      const p2RoundPts = p2 ? (roundPoints.get(p2.id) || 0) : 0;

      if (isRejected) {
        badge = `${cup.shortName} • RD ${t.round + 1}/${t.totalRounds} • REJECTED`;
        rankTitle = 'ROUND NOT VERIFIED';
        subtitle = `${errorText || 'Server rejected round replay. Round did not advance.'}${errorCode ? ` (${errorCode})` : ''}`;
      } else if (isRetryableError) {
        badge = `${cup.shortName} • RD ${t.round + 1}/${t.totalRounds} • SAVE FAILED`;
        rankTitle = 'SAVE FAILED — RETRY';
        subtitle = `${errorText || 'Network/server error. Replay retained — press RETRY SAVE to continue.'}`;
      } else if (isFinalRound) {
        const clsLabel = (t.cupClass || getCupClassById(t.classId)).fullLabel;
        badge = p2 ? `2P ${cup.name} • ${clsLabel} COMPLETE` : `${cup.name} • ${clsLabel} COMPLETE`;
        if (verifiedTourn) {
          const finalPayout = Number(serverTournRes.finalPayout || 0);
          tournamentFinalPayout = finalPayout;
          if (serverTournRes.digipogReward && Number(serverTournRes.digipogReward.amount) > 0) {
            digipogReward = {
              amount: Number(serverTournRes.digipogReward.amount),
              status: serverTournRes.digipogReward.status === 'AWARDED' ? 'AWARDED' : 'PENDING',
            };
          }
          const isPodium = bestChampRank <= 3;
          const payoutTag = isPodium
            ? `+$${finalPayout.toLocaleString()}`
            : `+$${finalPayout.toLocaleString()} ENTRY REFUND`;
          if (p2) {
            const champWinner = p1ChampRank === 1 ? 'P1 CHAMPION!' : p2ChampRank === 1 ? 'P2 CHAMPION!' : `${ordinal(bestChampRank)} OVERALL`;
            rankTitle = `${champWinner} (${payoutTag})`;
            subtitle = brokenSummary || `P1: ${ordinal(p1ChampRank)}  |  P2: ${ordinal(p2ChampRank)}`;
          } else {
            rankTitle = p1ChampRank === 1
              ? `CHAMPION! (${payoutTag})`
              : `${ordinal(p1ChampRank)} OVERALL (${payoutTag})`;
            subtitle = brokenSummary
              || `Final Round: ${p1Race.exploded ? `DNF (${getDnfShortLabel(p1Race.dnfReason)})` : ordinal(p1Race.rank)} (+${p1RoundPts} PTS)`;
          }
        } else {
          // Provisional only — NEVER display predicted cash as awarded!
          rankTitle = `${ordinal(bestChampRank)} OVERALL (UNVERIFIED)`;
          subtitle = 'Footage being reviewed by the judges...';
        }
      } else {
        badge = `${cup.shortName} • RD ${t.round + 1}/${t.totalRounds} • ${gameState.currentMap.name}`;
        if (p2) {
          const p1Res = p1Race.exploded ? `DNF (${getDnfShortLabel(p1Race.dnfReason)})` : `${ordinal(p1Race.rank)} (+${p1RoundPts})`;
          const p2Res = p2Race.exploded ? `DNF (${getDnfShortLabel(p2Race.dnfReason)})` : `${ordinal(p2Race.rank)} (+${p2RoundPts})`;
          rankTitle = `P1 ${p1Res} | P2 ${p2Res}`;
        } else {
          rankTitle = p1Race.exploded
            ? `${getDnfBannerText(p1Race.dnfReason)} (0 PTS)`
            : `${ordinal(p1Race.rank)} PLACE! (+${p1RoundPts} PTS)`;
        }
        if (isVerifying) {
          subtitle = skipExtrapolation
            ? 'Simulating the rest of the field and saving your DNF...'
            : 'Footage being reviewed by the judges...';
        } else if (brokenNames.length > 0) {
          subtitle = `NEXT: garage  •  Broken: ${brokenNames.join(', ')}`;
        } else {
          subtitle = `Next: ${cupMaps[t.round + 1].name}  •  Payouts at Tournament End`;
        }
      }

      const roundRacerById = racerLookup(gameState.racers);
      champTable.forEach((entry, idx) => {
        const gain = isFailed ? 0 : (roundPoints.get(entry.id) || 0);
        const rObj = roundRacerById.get(entry.id);
        const rRes = roundStandingsById.get(entry.id);
        const exploded = Boolean((rRes && rRes.exploded) || (rObj && rObj.exploded));
        const dnfReason = (rRes && rRes.dnfReason) || (rObj && rObj.dnfReason) || null;
        const tag = !p2 && entry.isPlayer ? ' (YOU)' : '';
        const roundTag = isFailed ? 'UNSAVED' : (exploded ? `DNF (${getDnfShortLabel(dnfReason)})` : `+${gain}`);
        rows.push({
          left: `${ordinal(idx + 1)}  ${entry.name}${tag}`,
          right: `${roundTag} | ${entry.points} PTS`,
          rowClass: entry.playerNum === 2 ? 'player2-row' : (entry.isPlayer ? 'player-row' : ''),
          ...standingsRowLook(entry, rObj),
        });
      });

      const hasExtrapolated = roundStandings.some((r) => r.extrapolated);
      const raceRows = roundStandings.map((r) => {
        const rObj = roundRacerById.get(r.id);
        const entry = standingsMap.get(r.id);
        const displayName = (entry && entry.name) || r.name || (rObj && rObj.name) || 'RACER';
        const isP1Row = r.playerNum === 1 || (entry && entry.isPlayer && entry.playerNum !== 2);
        const isP2Row = r.playerNum === 2 || (entry && entry.playerNum === 2);
        const tag = !p2 && isP1Row ? ' (YOU)' : '';
        return {
          left: `${ordinal(r.rank)}  ${displayName}${tag}`,
          right: formatRaceResultRight(r),
          rowClass: isP2Row ? 'player2-row' : (isP1Row ? 'player-row' : ''),
          body: (rObj && rObj.body) || 'suv',
          color: (rObj && rObj.color) || [180, 200, 230],
        };
      });

      let raceRankTitle;
      if (isRejected) {
        raceRankTitle = 'ROUND NOT VERIFIED';
      } else if (isRetryableError) {
        raceRankTitle = 'SAVE FAILED — RETRY';
      } else if (p2) {
        const p1Res = p1Race.exploded ? `DNF (${getDnfShortLabel(p1Race.dnfReason)})` : `${ordinal(p1Race.rank)} (+${p1RoundPts})`;
        const p2Res = p2Race.exploded ? `DNF (${getDnfShortLabel(p2Race.dnfReason)})` : `${ordinal(p2Race.rank)} (+${p2RoundPts})`;
        raceRankTitle = `P1 ${p1Res} | P2 ${p2Res}`;
      } else {
        raceRankTitle = p1Race.exploded
          ? `${getDnfBannerText(p1Race.dnfReason)} (0 PTS)`
          : `${ordinal(p1Race.rank)} PLACE! (+${p1RoundPts} PTS)`;
      }

      if (!isFailed) {
        tournamentRaceResults = {
          badge: `${cup.shortName} • RD ${t.round + 1}/${t.totalRounds} • RACE RESULTS`,
          rankTitle: raceRankTitle,
          subtitle: `${gameState.currentMap.name}${hasExtrapolated ? '  •  ~ SIMULATED' : ''}${isVerifying ? (skipExtrapolation ? '  •  SIMULATING THE REST OF THE FIELD...' : '  •  UNVERIFIED') : '  •  Press NEXT for Tournament Standings'}`,
          rows: raceRows,
          buttons: [
            {
              label: isVerifying ? 'SAVING...' : 'NEXT',
              variant: 'active',
              disabled: isVerifying,
              onClick: null,
            },
          ],
          verificationStatus,
        };
      }

      if (isFailed) {
        // NEVER unlock next round, backup vehicle, or awards on failure!
        buttons = [
          { label: isRejected ? 'RETRY VERIFY' : 'RETRY SAVE', variant: 'secondary', onClick: onRetry },
          { label: 'QUIT TOURNAMENT', variant: 'danger', onClick: () => requestQuitTournament() },
        ];
      } else if (isVerifying) {
        buttons = [
          { label: 'SAVING...', variant: 'secondary', disabled: true, onClick: null },
        ];
      } else {
        if (isFinalRound) {
          buttons = [
            {
              label: 'LEAVE',
              variant: 'active',
              onClick: () => {
                gameState.tournament = null;
                openMainMenu();
              },
            },
          ];
        } else {
          buttons = tournamentStandingsButtons(t, t.round + 1);
        }
      }
    } else if (gameState.sessionMode === 'CONTEST' && gameState.contest) {
      const c = gameState.contest;
      const cup = c.cup || getCupById(c.cupId);
      const cls = c.cupClass || getCupClassById(c.classId || 'STANDARD');
      const mapDef = gameState.currentMap;
      const verifiedContest = Boolean(isVerified && serverContestRes && serverContestRes.verified);

      const contestStandings = (verifiedContest && Array.isArray(serverContestRes.standings) && serverContestRes.standings.length > 0)
        ? serverContestRes.standings
        : (cachedProvisionalContest || []);

      const racerById = racerLookup(gameState.racers);
      const p1Res = contestStandings.find((r) => r.playerNum === 1 || r.id === p.id) || p;
      const p2Res = p2 ? (contestStandings.find((r) => r.playerNum === 2 || r.id === p2.id) || p2) : null;
      const p1Won = Boolean(!p1Res.exploded && p1Res.rank === 1);
      const p2Won = Boolean(p2Res && !p2Res.exploded && p2Res.rank === 1);

      // NEVER display predicted cash as awarded until server verifies!
      const won = verifiedContest ? Boolean(serverContestRes.won) : false;
      contestPayout = verifiedContest ? (Number(serverContestRes.payout) || 0) : 0;
      if (verifiedContest && serverContestRes.digipogReward && Number(serverContestRes.digipogReward.amount) > 0) {
        digipogReward = {
          amount: Number(serverContestRes.digipogReward.amount),
          status: serverContestRes.digipogReward.status === 'AWARDED' ? 'AWARDED' : 'PENDING',
        };
      }

      const hasExtrapolated = contestStandings.some((r) => r.extrapolated);
      badge = `CONTEST • ${cup.shortName} • ${cls.fullLabel} • ${mapDef ? mapDef.name : ''}`;

      if (isRejected) {
        rankTitle = 'VERIFICATION REJECTED';
        subtitle = `${errorText || 'Server rejected Contest replay. No prize awarded.'}${errorCode ? ` (${errorCode})` : ''}`;
      } else if (isRetryableError) {
        rankTitle = 'SAVE FAILED — RETRY';
        subtitle = `${errorText || 'Network/server error. Replay retained — press RETRY SAVE.'}`;
      } else if (isVerifying) {
        rankTitle = p1Won || p2Won ? '1ST PLACE (VERIFYING...)' : `${p1Res.exploded ? 'DNF' : ordinal(p1Res.rank)} (VERIFYING...)`;
        subtitle = skipExtrapolation
          ? 'Simulating the rest of the field and saving your DNF...'
          : 'Footage being reviewed by the judges...';
      } else if (won && contestPayout > 0) {
        const winnerPrefix = p2 ? (p1Won ? 'P1 WINS CONTEST!' : 'P2 WINS CONTEST!') : '1ST PLACE!';
        rankTitle = `${winnerPrefix} (+$${contestPayout.toLocaleString()})`;
        const baseSub = `Entry: $${(c.entryFee || 0).toLocaleString()}  •  1st Place Prize: $${(c.prize || 0).toLocaleString()}${hasExtrapolated ? '  •  ~ SIMULATED' : ''}`;
        subtitle = brokenSummary ? `${brokenSummary}  •  ${baseSub}` : baseSub;
      } else if (p2) {
        const p1Txt = p1Res.exploded ? `DNF (${getDnfShortLabel(p1Res.dnfReason)})` : ordinal(p1Res.rank);
        const p2Txt = p2Res.exploded ? `DNF (${getDnfShortLabel(p2Res.dnfReason)})` : ordinal(p2Res.rank);
        rankTitle = `P1 ${p1Txt} | P2 ${p2Txt} ($0)`;
        const baseSub = `Entry: $${(c.entryFee || 0).toLocaleString()}  •  1st Place Prize: $${(c.prize || 0).toLocaleString()}${hasExtrapolated ? '  •  ~ SIMULATED' : ''}`;
        subtitle = brokenSummary ? `${brokenSummary}  •  ${baseSub}` : baseSub;
      } else if (p1Res.exploded) {
        rankTitle = `${getDnfBannerText(p1Res.dnfReason)} — NO PRIZE ($0)`;
        const baseSub = `Entry: $${(c.entryFee || 0).toLocaleString()}  •  1st Place Prize: $${(c.prize || 0).toLocaleString()}${hasExtrapolated ? '  •  ~ SIMULATED' : ''}`;
        subtitle = brokenSummary ? `${brokenSummary}  •  ${baseSub}` : baseSub;
      } else {
        rankTitle = `${ordinal(p1Res.rank)} PLACE — NO PRIZE ($0)`;
        const baseSub = `Entry: $${(c.entryFee || 0).toLocaleString()}  •  1st Place Prize: $${(c.prize || 0).toLocaleString()}${hasExtrapolated ? '  •  ~ SIMULATED' : ''}`;
        subtitle = brokenSummary ? `${brokenSummary}  •  ${baseSub}` : baseSub;
      }

      contestStandings.forEach((r) => {
        const rObj = racerById.get(r.id);
        const isP1Row = r.playerNum === 1 || r.id === p.id;
        const isP2Row = Boolean(p2 && (r.playerNum === 2 || r.id === p2.id));
        const baseName = r.name || (rObj && rObj.name) || 'RACER';
        const tag = !p2 && isP1Row ? ' (YOU)' : '';
        const rightTxt = r.exploded
          ? `DNF (${getDnfShortLabel(r.dnfReason)})`
          : (r.finishTime != null ? `${r.extrapolated ? '~' : ''}${formatTime(r.finishTime)}` : 'DNF');
        const prizeSuffix = (verifiedContest && r.rank === 1 && !r.exploded && (isP1Row || isP2Row) && contestPayout > 0)
          ? `  +$${contestPayout.toLocaleString()}`
          : '';
        rows.push({
          left: `${ordinal(r.rank)}  ${baseName}${tag}`,
          right: `${rightTxt}${prizeSuffix}`,
          rowClass: isP2Row ? 'player2-row' : (isP1Row ? 'player-row' : ''),
          body: (rObj && rObj.body) || 'suv',
          color: (rObj && rObj.color) || [180, 200, 230],
        });
      });

      if (isFailed) {
        buttons = [
          { label: isRejected ? 'RETRY VERIFY' : 'RETRY SAVE', variant: 'secondary', onClick: onRetry },
          {
            label: 'MENU',
            variant: 'danger',
            onClick: () => {
              pendingFinishSubmission = null;
              resetRaceInputLog(null);
              openMainMenu();
            },
          },
        ];
      } else {
        buttons = [
          { label: 'MENU', variant: 'danger', onClick: () => openMainMenu() },
        ];
      }
    }

    if (facePlaceSaleSummary && !isFailed) {
      subtitle = subtitle ? `${subtitle}  |  ${facePlaceSaleSummary}` : facePlaceSaleSummary;
    }

    const standingsFinishData = {
      _step: 'standings',
      verificationStatus,
      badge: isVerifying
        ? `${gameState.sessionMode.replace(/_/g, ' ')} • VERIFYING`
        : badge,
      rankTitle,
      subtitle,
      digipogReward: (isVerifying || isFailed) ? null : digipogReward,
      rows,
      buttons: isVerifying ? [{ label: 'SAVING...', variant: 'secondary', disabled: true, onClick: null }] : buttons,
      primaryLabel: isVerifying ? 'SAVING...' : primaryLabel,
      onPrimary: isVerifying ? null : onPrimary,
      showSecondary: isVerifying ? false : showSecondary,
      secondaryLabel,
      onSecondary: isVerifying ? null : onSecondary,
      backupBuildIndices,
      selectedBackupIdx,
      nextRoundNum,
      onSelectBackup: (idx) => {
        if (isVerifying || isFailed) return;
        if (!finishData || !finishData.backupBuildIndices || !finishData.backupBuildIndices.includes(idx)) return;
        audio.playMenuSelect();
        finishData.selectedBackupIdx = idx;
      },
    };

    if (tournamentRaceResults) {
      tournamentRaceResults._step = 'race';
      const openStandings = isVerifying
        ? null
        : () => showTournamentStandingsStep(standingsFinishData, {
            playCashSound: isVerified && tournamentIsFinalRound && tournamentFinalPayout > 0,
          });
      tournamentRaceResults.onPrimary = openStandings;
      if (Array.isArray(tournamentRaceResults.buttons) && tournamentRaceResults.buttons[0]) {
        tournamentRaceResults.buttons[0].onClick = openStandings;
        tournamentRaceResults.buttons[0].disabled = isVerifying;
      }
    }

    return {
      tournamentRaceResults,
      standingsFinishData,
      backupBuildIndices,
      contestPayout,
      tournamentFinalPayout,
    };
  };

  let brokenNames = (sess && Array.isArray(sess.brokenParts) && sess.brokenParts.length > 0)
    ? sess.brokenParts.map((bp) => resultPartName(bp))
    : [];

  // Immediately render the provisional finish screen with ZERO delay (unverified until server responds)
  const liveStatus = sess && sess.liveAuthority && sess.liveReceipt
    ? 'VERIFIED_FINISH'
    : (sess && sess.liveAuthority && sess.liveRejected
      ? 'REJECTED'
      : (sess && sess.liveAuthority && sess.liveError
        ? 'RETRYABLE_ERROR'
        : (needsServerVerify ? 'VERIFYING' : null)));
  const liveBrokenNames = Array.isArray(sess?.liveReceipt?.brokenParts) && sess.liveReceipt.brokenParts.length > 0
    ? sess.liveReceipt.brokenParts.map((bp) => resultPartName(bp))
    : brokenNames;
  const initialPayloads = buildFinishPayloads({
    verificationStatus: liveStatus,
    errorText: sess && sess.liveError ? sess.liveError : '',
    onRetry: sess && sess.liveAuthority ? async () => {
      const resp = await fetch(`/api/races/${encodeURIComponent(sess.raceId || sess.contestId || sess.tournamentId)}/rounds/${encodeURIComponent(sess.round || 0)}/result`, { credentials: 'same-origin' });
      if (resp.ok) {
        const receipt = await resp.json();
        sess.liveReceipt = receipt;
        sess.liveError = null;
        if (receipt.player) playerStore.applyServerState(receipt.player);
        garage.syncUI();
        gameState.mode = 'FINISHED';
        syncUICanvasVisibility();
        await showFinishScreen(gameState.racers);
      }
    } : null,
    serverTTRes: sess && sess.liveReceipt && gameState.sessionMode === 'TIME_TRIAL' ? sess.liveReceipt : null,
    serverContestRes: sess && sess.liveReceipt && gameState.sessionMode === 'CONTEST' ? sess.liveReceipt : null,
    serverTournRes: sess && sess.liveReceipt && gameState.sessionMode === 'TOURNAMENT' ? sess.liveReceipt : null,
    brokenNames: liveBrokenNames,
  });
  if (initialPayloads.tournamentRaceResults && !(sess && sess.autoOpenStandings)) {
    finishData = initialPayloads.tournamentRaceResults;
    menuNav.finishIdx = 0;
    menuNav.finishRow = 0;
  } else {
    if (sess) sess.autoOpenStandings = false;
    finishData = initialPayloads.standingsFinishData;
    menuNav.finishIdx = 0;
    menuNav.finishRow = (Array.isArray(initialPayloads.backupBuildIndices) && initialPayloads.backupBuildIndices.length > 1) ? 1 : 0;
  }
  audio.silenceEngines(0.08);
  const allWrecked = p2 ? (p.exploded && p2.exploded) : p.exploded;
  if (!needsServerVerify) {
    if (allWrecked) audio.playMenuError();
    else audio.playMenuSuccess();
  }
  syncUICanvasVisibility();

  if (!needsServerVerify) return;

  // Build an immutable pending finish submission retaining the full replay log for safe retries.
  const endpoint = needsTTVerify
    ? '/api/races/time-trial/finish'
    : needsTournVerify
      ? '/api/races/tournament/round-finish'
      : '/api/races/contest/finish';

  const requestBody = {
    ...(needsTTVerify ? { raceId: sess.raceId } : {}),
    ...(needsTournVerify ? { tournamentId: sess.tournamentId, round: sess.round } : {}),
    ...(needsContestVerify ? { contestId: sess.contestId } : {}),
    p1Inputs: sess.p1InputsRLE.map((e) => [...e]),
    p2Inputs: sess.p2InputsRLE.map((e) => [...e]),
    checkpoints: sess.checkpoints.map((cp) => [cp[0], cp[1].map((s) => [...s])]),
    forfeit: Boolean(sess.forfeited),
    protocolVersion: SIM_PROTOCOL_VERSION,
    compatHash: clientCompatHash(),
    clientClaim: {
      p1Finished: Boolean(p && p.finished),
      p1Exploded: Boolean(p && p.exploded),
      p1FinishTime: p && p.finished && !p.exploded ? p.finishTime : null,
      p1Rank: p ? p.rank : null,
      tickCount: sess.tickCount || 0,
    },
  };

  const pending = {
    seq,
    mode: gameState.sessionMode,
    endpoint,
    raceId: sess.raceId || sess.tournamentId || sess.contestId,
    round: needsTournVerify ? sess.round : 0,
    bodyJson: JSON.stringify(requestBody),
    attempts: 0,
    inFlight: false,
    sess,
  };
  pendingFinishSubmission = pending;

  if (typeof window !== 'undefined' && window.__FULLSEND_DEBUG__) {
    window.__FULLSEND_DEBUG__.lastPendingFinish = pending;
  }

  const applyPayloadsToScreen = (payloads) => {
    if (payloads.tournamentRaceResults) {
      if (finishData && finishData._step === 'standings') {
        finishData = payloads.standingsFinishData;
        menuNav.finishRow = (Array.isArray(payloads.backupBuildIndices) && payloads.backupBuildIndices.length > 1) ? 1 : 0;
      } else {
        finishData = payloads.tournamentRaceResults;
      }
    } else {
      finishData = payloads.standingsFinishData;
      menuNav.finishRow = (Array.isArray(payloads.backupBuildIndices) && payloads.backupBuildIndices.length > 1) ? 1 : 0;
    }
    syncUICanvasVisibility();
  };

  const submitPending = async () => {
    if (pending.inFlight) return;
    if (seq !== finishScreenSeq || gameState.mode !== 'FINISHED') return;
    pending.inFlight = true;
    pending.attempts += 1;

    applyPayloadsToScreen(buildFinishPayloads({
      verificationStatus: 'VERIFYING',
      brokenNames,
    }));

    try {
      await awaitPendingWreckBreakage(sess);
      if (Array.isArray(sess.brokenParts) && sess.brokenParts.length > 0) {
        brokenNames = sess.brokenParts.map((bp) => resultPartName(bp));
      }

      const resp = await fetch(pending.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: pending.bodyJson,
      });

      // Stale response guard BEFORE any state mutation!
      if (seq !== finishScreenSeq || gameState.mode !== 'FINISHED') {
        pending.inFlight = false;
        return;
      }

      if (resp.status === 401) {
        pending.inFlight = false;
        openFormbarLogin({ fallbackToRedirect: false });
        applyPayloadsToScreen(buildFinishPayloads({
          verificationStatus: 'RETRYABLE_ERROR',
          errorCode: 'AUTH_REQUIRED',
          errorText: 'Session expired. Log back in, then press RETRY SAVE.',
          onRetry: () => submitPending(),
          brokenNames,
        }));
        return;
      }

      const contentType = resp.headers.get('content-type') || '';
      const rawBody = contentType.includes('application/json')
        ? await resp.json().catch(() => null)
        : null;

      if (!resp.ok) {
        pending.inFlight = false;
        const errCode = (rawBody && rawBody.code) || (resp.status === 413 ? 'PAYLOAD_TOO_LARGE' : `HTTP_${resp.status}`);
        const errMsg = (rawBody && rawBody.error) || resp.statusText || `HTTP ${resp.status}`;
        const isRetryable = resp.status >= 500 || resp.status === 429 || resp.status === 408;

        console.error(`[FinishVerify] ${pending.mode} failed (${resp.status} ${errCode}):`, errMsg);
        audio.playMenuError();
        if (!isRetryable) {
          await playerStore.loadFromServer().catch(() => {});
          garage.syncUI();
        }
        applyPayloadsToScreen(buildFinishPayloads({
          verificationStatus: isRetryable ? 'RETRYABLE_ERROR' : 'REJECTED',
          errorCode: errCode,
          errorText: errMsg,
          onRetry: () => submitPending(),
          brokenNames,
        }));
        return;
      }

      if (!rawBody || rawBody.verified !== true) {
        pending.inFlight = false;
        audio.playMenuError();
        applyPayloadsToScreen(buildFinishPayloads({
          verificationStatus: 'REJECTED',
          errorCode: 'UNVERIFIED_RESPONSE',
          errorText: 'Server returned an unverified finish response.',
          onRetry: () => submitPending(),
          brokenNames,
        }));
        return;
      }

      // Guard tournament round/ID match before mutating tournament state
      if (needsTournVerify) {
        const t = gameState.tournament;
        if (!t || rawBody.tournamentId !== t.tournamentId || rawBody.round !== pending.round) {
          pending.inFlight = false;
          audio.playMenuError();
          applyPayloadsToScreen(buildFinishPayloads({
            verificationStatus: 'REJECTED',
            errorCode: 'RECEIPT_MISMATCH',
            errorText: 'Server receipt did not match active tournament round.',
            onRetry: () => submitPending(),
            brokenNames,
          }));
          return;
        }
      }

      // Authoritative settlement succeeded! Now mark session settled and apply server state.
      sess.settled = true;
      pending.inFlight = false;
      pendingFinishSubmission = null;
      resetRaceInputLog(null);

      if (typeof window !== 'undefined' && window.__FULLSEND_DEBUG__) {
        window.__FULLSEND_DEBUG__.lastServerResult = rawBody;
      }

      if (rawBody.player) playerStore.applyServerState(rawBody.player);
      if (Array.isArray(rawBody.listings)) marketplace.applyServerListings(rawBody.listings);
      if (Array.isArray(rawBody.brokenParts)) {
        brokenNames = rawBody.brokenParts.map((bp) => resultPartName(bp));
      }
      const facePlaceSaleSummary = formatSaleSummary(rawBody.facePlaceSales);

      if (needsTTVerify && Array.isArray(rawBody.board)) {
        const boardWeather = normalizeLeaderboardWeather(
          rawBody.weather ?? gameState.weather,
          rawBody.isWet != null ? Boolean(rawBody.isWet) : Boolean(gameState.isRain)
        );
        leaderboards.setBoardFromServer(gameState.currentMap.id, rawBody.board, boardWeather);
      }

      if (needsTournVerify && gameState.tournament) {
        const t = gameState.tournament;
        if (Array.isArray(rawBody.champTable)) {
          t.standings = new Map(rawBody.champTable.map((e) => [e.id, { ...e }]));
        }
        if (rawBody.isFinalRound) {
          t.completed = true;
          t.nextDescriptor = null;
        } else {
          if (rawBody.nextSeed != null) t.seed = rawBody.nextSeed;
          if (rawBody.nextIsRain != null) t.isRain = Boolean(rawBody.nextIsRain);
          if (rawBody.nextDescriptor) t.nextDescriptor = rawBody.nextDescriptor;
          noteTournamentPitStop(t, rawBody);
        }
      }

      garage.syncUI();

      const authP1Exploded = Boolean(rawBody.p1 && rawBody.p1.exploded);
      const authP2Exploded = Boolean(p2 && rawBody.p2 && rawBody.p2.exploded);
      const authAllWrecked = p2 ? (authP1Exploded && authP2Exploded) : authP1Exploded;
      const verifiedStatus = authAllWrecked ? 'VERIFIED_DNF' : 'VERIFIED_FINISH';

      const verifiedPayloads = buildFinishPayloads({
        verificationStatus: verifiedStatus,
        brokenNames,
        facePlaceSaleSummary,
        serverTTRes: needsTTVerify ? rawBody : null,
        serverTournRes: needsTournVerify ? rawBody : null,
        serverContestRes: needsContestVerify ? rawBody : null,
      });

      applyPayloadsToScreen(verifiedPayloads);

      if (verifiedPayloads.contestPayout > 0) {
        audio.playMenuCash();
      } else if (authAllWrecked) {
        audio.playMenuError();
      } else {
        audio.playMenuSuccess();
      }
    } catch (err) {
      pending.inFlight = false;
      if (seq !== finishScreenSeq || gameState.mode !== 'FINISHED') return;
      console.error(`[FinishVerify] ${pending.mode} network error:`, err);
      audio.playMenuError();
      applyPayloadsToScreen(buildFinishPayloads({
        verificationStatus: 'RETRYABLE_ERROR',
        errorCode: 'NETWORK_ERROR',
        errorText: 'Network error while saving race. Press RETRY SAVE to try again.',
        onRetry: () => submitPending(),
        brokenNames,
      }));
    }
  };

  await submitPending();
}

// ---------------------------------------------------------------------------
// Shop Purchase Helpers
// ---------------------------------------------------------------------------
function handleBuyFaceSpaceListing(l, { fromGarageInspect = false } = {}) {
  const colorIdx = getBuildColorIdx(l.build);
  const col = LIVERY_COLORS[colorIdx] || LIVERY_COLORS[0];
  const setNotice = (msg) => {
    notices.fp = msg;
    if (fromGarageInspect) notices.garage = msg;
  };
  if (playerStore.getBuilds().length >= 5) {
    audio.playMenuError();
    setNotice('Garage full (max 5 vehicles, regardless of garage space).');
    return;
  }
  if (!playerStore.hasGarageSpace(CHASSIS_GARAGE_SPACE)) {
    const sp = playerStore.getGarageSpaceInfo();
    audio.playMenuError();
    setNotice(`Need ${CHASSIS_GARAGE_SPACE} garage space (${sp.free} free in ${sp.bays} bay${sp.bays === 1 ? '' : 's'}). Buy a Bay in Rainforest > Tools!`);
    return;
  }
  if (playerStore.getMoney() < l.price) {
    audio.playMenuError();
    setNotice(`Need $${l.price} (you have $${playerStore.getMoney()}).`);
    return;
  }
  openConfirmModal({
    badge: 'FACEPLACE PURCHASE',
    title: l.build.name,
    price: l.price,
    desc: `${l.chassisName} (${col.name}) • Uses ${CHASSIS_GARAGE_SPACE} garage space • ${l.stats.isRaceReady ? 'Complete rig' : `Missing ${l.stats.missingRequired.length} required part(s)`}`,
    onConfirm: async () => {
      const res = await marketplace.buyFaceSpaceListing(l.listingId, playerStore);
      if (res.ok) {
        audio.playMenuCash();
        notices.fp = `Bought ${l.build.name} for $${l.price.toLocaleString()}! Check your Garage Workshop.`;
        garage.syncUI();
        if (fromGarageInspect && gameState.mode === 'GARAGE' && garage.isFaceSpaceInspect()) {
          closeGarage();
        }
      } else {
        audio.playMenuError();
        setNotice(res.reason);
      }
    },
  });
}

function handleBuyRfPart(part, qualityId = null) {
  const qId = qualityId || rfQuality;
  const profile = getShopProfile(shopProfileId);
  const qObj = QUALITIES[qId] || QUALITIES.STANDARD;
  const price = Math.max(10, Math.round(getRainforestPrice(part.baseCost, qId) * profile.priceMult / 10) * 10);
  if (!playerStore.hasGarageSpace(PART_GARAGE_SPACE)) {
    const sp = playerStore.getGarageSpaceInfo();
    audio.playMenuError();
    notices.rf = `Garage full (${sp.used}/${sp.capacity} parts in ${sp.bays} bay${sp.bays === 1 ? '' : 's'}). Sell parts or buy a Bay in Tools!`;
    return;
  }
  if (playerStore.getMoney() < price) {
    audio.playMenuError();
    notices.rf = `Need $${price} (you have $${playerStore.getMoney()}).`;
    return;
  }
  openConfirmModal({
    badge: 'RAINFOREST.COM',
    title: `${qObj.label} ${part.name}`,
    price,
    desc: `${part.required ? 'Required Part' : 'Optional Part'} • Uses ${PART_GARAGE_SPACE} garage space • ${formatEffectsSummary(part.effects, qId, part.weight, part.id)}`,
    onConfirm: async () => {
      const res = await marketplace.buyRainforestPart(part.id, qId, playerStore, shopProfileId);
      if (res.ok) audio.playMenuCash();
      else audio.playMenuError();
      notices.rf = res.ok
        ? (res.pending
          ? `Ordered ${qObj.label} ${part.name} — arrives ${formatShipmentArriveLabel(res.shipment)}.`
          : `Added ${qObj.label} ${part.name} to inventory!`)
        : res.reason;
      garage.syncUI();
    },
  });
}

function handleBuyRfTool(tool) {
  if (tool.id === 'garage_bay' && playerStore.getGarageBays() >= MAX_GARAGE_BAYS) {
    audio.playMenuError();
    notices.rf = `Garage is already at maximum capacity (${MAX_GARAGE_BAYS} bays).`;
    return;
  }
  const price = getRainforestToolPrice(tool, playerStore.getGarageBays());
  if (playerStore.getMoney() < price) {
    audio.playMenuError();
    notices.rf = `Need $${price.toLocaleString()} (you have $${playerStore.getMoney().toLocaleString()}).`;
    return;
  }
  const sp = playerStore.getGarageSpaceInfo();
  openConfirmModal({
    badge: 'RAINFOREST TOOLS',
    title: `${tool.name} UPGRADE`,
    price,
    desc: `${tool.description} Expands capacity from ${sp.capacity} to ${sp.capacity + GARAGE_BAY_CAPACITY} parts (${sp.bays + 1} bays).`,
    onConfirm: async () => {
      const res = await marketplace.buyRainforestTool(tool.id, playerStore);
      if (res.ok) {
        audio.playMenuCash();
        const nextSp = playerStore.getGarageSpaceInfo();
        notices.rf = `Purchased ${tool.name}! Garage now has ${nextSp.bays} bays (${nextSp.capacity} part spaces).`;
      } else {
        audio.playMenuError();
        notices.rf = res.reason;
      }
      garage.syncUI();
    },
  });
}

// ---------------------------------------------------------------------------
// Canvas UI Actions & ViewModel Builder
// ---------------------------------------------------------------------------
const uiActions = {
  advanceDialogue: () => advanceDialogue(),
  exitToGate: () => {
    openExitConfirmModal();
  },
  openGateAuth: () => {
    openGateAuthModal();
  },
  chooseGateAuth: (idx) => {
    chooseGateAuth(idx);
  },
  closeGateAuth: () => {
    audio.playMenuBack();
    gateAuthOpen = false;
    gateAuthError = '';
    gateAuthStatus = '';
  },
  startLoadedGame: () => {
    startLoadedGame();
  },
  retryBoot: () => {
    retryBoot();
  },
  openTeacherPanel: () => {
    audio.playMenuSelect();
    // Omit noopener so the teacher tab can window.close() itself after a successful save.
    window.open('/teacher', '_blank');
  },
  toggleMute: () => {
    audio.toggleMute();
  },
  openSettings: () => {
    audio.playMenuSelect();
    openSettingsModal('audio');
  },
  openAudioSettings: () => {
    audio.playMenuSelect();
    openSettingsModal('audio');
  },
  closeAudioSettings: () => {
    audio.playMenuBack();
    closeSettingsModal();
  },
  closeSettings: () => {
    audio.playMenuBack();
    if (settingsTab === 'controls' && controlsTestMode) {
      controlsTestMode = false;
      return;
    }
    if (settingsTab === 'controls') {
      mobileControlSettings = buildMobileSettingsPayload();
    }
    closeSettingsModal();
  },
  setSettingsTab: (tab) => {
    audio.playMenuSelect();
    setSettingsTab(tab);
  },
  setAudioVolume: (channel, value) => {
    audio.setVolume(channel, value);
  },
  adjustAudioVolume: (channel, delta) => {
    audio.adjustVolume(channel, delta);
    if (channel === 'sfx') audio.playMenuMove();
  },
  resetAudioVolumes: () => {
    audio.resetVolumes();
    audio.playMenuSelect();
  },
  restartAudio: () => {
    audio.restartAudio().then((recovered) => {
      if (recovered) audio.playMenuSelect();
    });
  },
  toggleCameraEffects: () => {
    cameraEffectsEnabled = !cameraEffectsEnabled;
    audio.playMenuSelect();
    persistDisplaySettings();
  },
  toggleAspect43: () => {
    aspect43Enabled = !aspect43Enabled;
    audio.playMenuSelect();
    try {
      localStorage.setItem(ASPECT_43_STORAGE_KEY, aspect43Enabled ? '1' : '0');
    } catch {
      // ignore quota / private mode
    }
    applyAspectMode();
    viewportManager.scheduleRecovery('aspect mode');
    // A paused race is not redrawn by the loop, and resizing the canvases cleared it.
    if (gameState.mode === 'PAUSED') drawRaceView(performance.now(), 0);
  },
  openControls: () => {
    audio.playMenuSelect();
    openSettingsModal('controls');
  },
  closeControls: () => {
    audio.playMenuBack();
    if (controlsTestMode) controlsTestMode = false;
    else {
      mobileControlSettings = buildMobileSettingsPayload();
      closeSettingsModal();
    }
  },
  toggleControlsTest: () => {
    controlsTestMode = !controlsTestMode;
    audio.playMenuSelect();
  },
  toggleABXYSwap: () => {
    swapABXY = !swapABXY;
    audio.playMenuSelect();
    persistControlSettings();
  },
  toggleOneHandedControls: () => {
    oneHandedControls = !oneHandedControls;
    audio.playMenuSelect();
    persistControlSettings();
  },
  toggleRumble: () => {
    rumbleEnabled = !rumbleEnabled;
    if (!rumbleEnabled) {
      gamepad.stopRumble(0);
      gamepad.stopRumble(1);
    }
    audio.playMenuSelect();
    persistControlSettings();
  },
  setMobileTouchValue: (key, value) => {
    const next = mobileInput.applySettingsPatch({
      touch: { [key]: value },
    });
    mobileControlSettings = next;
    persistControlSettings();
  },
  setMobileTiltValue: (key, value) => {
    const next = mobileInput.applySettingsPatch({
      tilt: { [key]: value },
    });
    mobileControlSettings = next;
    persistControlSettings();
  },
  setMobileLayoutRect: (key, rect) => {
    const next = mobileInput.applySettingsPatch({
      layout: { [key]: rect },
    });
    mobileControlSettings = next;
    persistControlSettings();
  },
  toggleMobileTiltInvert: (axis) => {
    const key = axis === 'pitch' ? 'invertPitch' : 'invertSteer';
    const next = mobileInput.applySettingsPatch({
      tilt: { [key]: !mobileControlSettings.tilt[key] },
    });
    mobileControlSettings = next;
    audio.playMenuSelect();
    persistControlSettings();
  },
  calibrateMobileTilt: () => {
    // requestTiltPermission() must start inside this click handler for iOS.
    mobileInput.requestTiltPermission().then((ok) => {
      if (!ok) {
        mobileInput.showToast(mobileInput.getTiltFailToast());
        audio.playMenuError();
        return;
      }
      mobileInput.startOrientationListening();
      setTimeout(() => {
        mobileInput.calibrateNeutral();
        mobileControlSettings = mobileInput.getSettings();
        persistControlSettings();
        mobileInput.showToast('TILT CENTERED');
        audio.playMenuSelect();
      }, 120);
    });
  },
  toggleMobileTiltPreview: () => {
    void mobileInput.setTiltMode(!mobileInput.isTiltEnabled()).then((ok) => {
      if (ok || !mobileInput.isTiltEnabled()) {
        audio.playMenuSelect();
        mobileControlSettings = buildMobileSettingsPayload();
        persistControlSettings();
      } else {
        audio.playMenuError();
      }
    });
  },
  resetMobileControls: () => {
    mobileControlSettings = sanitizeMobileSettings(MOBILE_DEFAULTS);
    mobileInput.setSettings(mobileControlSettings);
    mobileInput.applyTiltEnabledPreference(false);
    audio.playMenuSelect();
    persistControlSettings();
  },
  openOnline: () => {
    if (!isAtOrBeforeEveningGate(playerStore.getCareer())) return;
    audio.playMenuSelect();
    openOnlineModeModal();
  },
  openOnlineTournament: () => {
    if (!isAtOrBeforeEveningGate(playerStore.getCareer())) return;
    audio.playMenuSelect();
    openOnlineModeModal();
  },
  openOnlineContest: () => {
    if (!isAtOrBeforeEveningGate(playerStore.getCareer())) return;
    audio.playMenuSelect();
    openOnlineModeModal();
  },
  selectOnlineMode: (idx) => {
    confirmOnlineModeSelect(idx);
  },
  closeOnlineMode: () => {
    audio.playMenuBack();
    closeOnlineModeModal();
  },
  backFromOnlineMenu: () => {
    audio.playMenuBack();
    openMainMenu({ reopenOnlineModal: true });
  },
  setOnlineTournTab: (tab) => {
    audio.playMenuSelect();
    gameState.onlineTournTab = tab === 'CREATE_CUSTOM' ? 'CREATE_CUSTOM' : 'JOIN_ANY';
    menuNav.onlineTournRow = 1;
    if (gameState.onlineTournTab === 'JOIN_ANY') {
      refreshOnlineOpenLobbies();
    }
  },
  selectOnlineCup: (cupId) => {
    audio.playMenuSelect();
    gameState.selectedOnlineCupId = cupId;
    menuNav.onlineTournRow = 2;
  },
  selectOnlineClass: (classId) => {
    audio.playMenuSelect();
    gameState.selectedOnlineClassId = getCupClassById(classId).id;
    menuNav.onlineTournRow = 3;
  },
  joinOnlineSingle: () => {
    audio.playMenuSelect();
    promptOnlineSingleVehicle();
  },
  joinOnlineTournament: () => {
    audio.playMenuSelect();
    promptOnlineTournamentVehicle(gameState.selectedOnlineCupId, gameState.selectedOnlineClassId);
  },
  joinOnlineAnyTournament: () => {
    audio.playMenuSelect();
    joinOnlineAnyTournament();
  },
  joinSpecificOnlineLobby: (cupId, classId) => {
    audio.playMenuSelect();
    promptOnlineTournamentVehicle(cupId, classId);
  },
  selectVehicleEntry: (entryIdx) => {
    confirmVehicleSelect(entryIdx);
  },
  closeVehicleSelect: () => {
    audio.playMenuBack();
    closeVehicleSelectModal();
  },
  goToGarageFromVehicleSelect: () => {
    goToGarageFromVehicleSelect();
  },
  removePlayer2FromVehicleSelect: () => {
    removePlayer2FromVehicleSelect();
  },
  cancelOnline: () => {
    audio.playMenuBack();
    openLastOnlineMenu();
  },
  openBuildMenu: () => {
    audio.playMenuSelect();
    openBuildMenu();
  },
  openGarageFromBuild: () => {
    audio.playMenuSelect();
    openGarage('BUILD_MENU');
  },
  openFaceSpaceFromBuild: () => {
    audio.playMenuSelect();
    openFaceSpace('BUILD_MENU');
  },
  openRainforestFromBuild: () => {
    audio.playMenuSelect();
    openRainforest('BUILD_MENU');
  },
  startPractice: () => {
    audio.playMenuSelect();
    openPracticeWeatherModal();
  },
  selectPracticeWeather: (idx) => {
    confirmPracticeWeatherSelect(idx);
  },
  closePracticeWeather: () => {
    audio.playMenuBack();
    closePracticeWeatherModal();
  },
  selectPracticeCustomMap: (idx) => {
    confirmPracticeCustomMapSelect(idx);
  },
  closePracticeCustomMap: () => {
    audio.playMenuBack();
    closePracticeCustomMapModal({ reopenWeather: true });
  },
  openJob: () => {
    audio.playMenuSelect();
    openJobQuiz();
  },
  openGarage: () => {
    audio.playMenuSelect();
    openGarage('BUILD_MENU');
  },
  openGarageFromPause: () => {
    audio.playMenuSelect();
    openGarage('PAUSED');
  },
  openTimeTrial: () => {
    audio.playMenuSelect();
    openTimeTrialMenu();
  },
  openTournament: () => {
    audio.playMenuSelect();
    openTournamentMenu();
  },
  openContest: () => {
    audio.playMenuSelect();
    openContestMenu();
  },
  openCareerRace: () => {
    const career = playerStore.getCareer();
    if (career.softLocked) return;
    audio.playMenuSelect();
    if (!isAtOrBeforeEveningGate(career)) {
      advanceCareerDayFromUi();
      return;
    }
    if (isSaturday(career)) openTournamentMenu();
    else openContestMenu();
  },
  advanceCareerDay: () => {
    audio.playMenuSelect();
    advanceCareerDayFromUi();
  },
  ackSponsor: () => {
    audio.playMenuSelect();
    ackSponsorModal();
  },
  nextMorning: () => {
    advanceMorningModal();
  },
  resetCareer: () => {
    openConfirmModal({
      badge: 'RESET CAREER',
      title: 'START OVER?',
      desc: 'Wipe money, garage, inventory, cup clears, and calendar. Settings/audio are kept. This cannot be undone.',
      confirmLabel: 'RESET CAREER',
      confirmVariant: 'danger',
      onConfirm: async () => {
        try {
          await playerStore.resetCareer();
          garage.syncUI();
          sponsorModal = true;
          notices.garage = 'Career reset. Good luck.';
          openMainMenu();
        } catch (err) {
          notices.garage = err.message || 'Reset failed.';
        }
      },
    });
  },
  openMainMenu: () => {
    audio.playMenuBack();
    openMainMenu();
  },
  quitToMenu: () => {
    audio.playMenuBack();
    if (gameState.sessionMode === 'WORLD') {
      returnToGarageHub();
      return;
    }
    if (gameState.sessionMode === 'TIME_TRIAL' && gameState.mode === 'FINISHED') {
      leaveFinishedTimeTrial();
      return;
    }
    requestQuitSession(() => openMainMenu(), 'CEDAR VALLEY GARAGE');
  },
  towHome: () => {
    confirmWorldPauseTowHome();
  },
  closeLedger: () => {
    audio.playMenuBack();
    closeLedger();
  },
  toggleLedgerChip: (idx) => {
    audio.playMenuSelect();
    menuNav.ledgerZone = 'FILTERS';
    menuNav.ledgerChipIdx = idx;
    toggleLedgerChip(idx);
  },
  focusLedgerRow: (idx) => {
    menuNav.ledgerZone = 'LIST';
    menuNav.ledgerRowIdx = idx;
  },
  closeTrophyRoom: () => {
    audio.playMenuBack();
    closeTrophyRoom();
  },
  focusTrophyRow: (idx) => {
    menuNav.trophyRowIdx = idx;
  },
  calendarPrev: () => calendarShiftMonth(-1),
  calendarNext: () => calendarShiftMonth(1),
  closeCalendar: () => {
    audio.playMenuBack();
    closeCalendar();
  },
  calendarSwipe: (dir) => calendarSwipe(dir),
  calendarShowDates: () => calendarShowDates(),
  closeGazette: () => {
    audio.playMenuBack();
    closeGazette();
  },
  gazettePrev: () => gazetteShiftPage(-1),
  gazetteNext: () => gazetteShiftPage(1),
  gazetteSwipe: (dir) => gazetteSwipe(dir),
  innBack: () => {
    leaveInn();
  },
  hubBack: () => {
    const room = gameState.hubRoom;
    // Back on the main hub menu always picks LEAVE.
    if (!room || room === 'main') hubLeaveAction().onClick();
    // Sub-rooms return to the hub with the cursor on the outline that opened them.
    else setHubRoom('main', hubSpotAvailable(room) ? room : null);
  },
  openDock: () => openDock(false),
  closeDock: () => {
    settleCratedSession();
    const back = gameState.dockReturnMode;
    if (
      (back === 'WORLD' || back === 'WORLD_STOP')
      && gameState.sessionMode === 'WORLD'
      && gameState.worldStopPoi
    ) {
      leaveWorldStopOrTow();
    } else if (back === 'GARAGE') {
      openGarage(returnModeFromGarage || 'GARAGE_HUB');
    } else {
      setHubRoom('main');
    }
  },
  selectContainer: (key) => { gameState.dockKey = key; },
  invList: (idx) => selectInventoryContainer(idx),
  invGrid: (idx) => activateInventoryItem(idx),
  dockRow: (row) => handleDockRow(row),
  tradeSlot: (idx) => toggleTradeSlot(idx),
  confirmTrade: () => confirmTradeUp(),
  selectBuild: (idx) => {
    audio.playMenuSelect();
    playerStore.selectBuild(idx);
    garage.syncUI();
  },
  selectTTCup: (cupId) => {
    if (getLockedTTCupId()) return;
    audio.playMenuSelect();
    if (gameState.selectedTTCupId !== cupId) {
      gameState.selectedTTCupId = cupId;
      gameState.selectedTTMapIdx = 0;
    }
    menuNav.ttRow = 1;
  },
  selectTTMap: (idx) => {
    audio.playMenuSelect();
    gameState.selectedTTMapIdx = idx;
    menuNav.ttRow = getLockedTTCupId() ? 1 : 2;
  },
  leaveTimeTrialMenu: () => {
    audio.playMenuBack();
    leaveTimeTrialMenu();
  },
  selectTournCup: (cupId) => {
    audio.playMenuSelect();
    gameState.selectedTournCupId = cupId;
    menuNav.tournRow = 1;
  },
  selectTournClass: (classId) => {
    audio.playMenuSelect();
    gameState.selectedTournClassId = getCupClassById(classId).id;
    menuNav.tournRow = 2;
  },
  selectContestCup: (cupId) => {
    audio.playMenuSelect();
    gameState.selectedContestCupId = cupId;
    menuNav.contestRow = 1;
  },
  selectContestClass: (classId) => {
    audio.playMenuSelect();
    gameState.selectedContestClassId = getCupClassById(classId).id;
    menuNav.contestRow = 2;
  },
  startTimeTrial: () => {
    audio.playMenuSelect();
    promptTimeTrialVehicle();
  },
  startTournament: () => {
    audio.playMenuSelect();
    promptTournamentVehicle();
  },
  startContest: () => {
    audio.playMenuSelect();
    promptContestVehicle();
  },
  closeGarage: () => {
    audio.playMenuBack();
    closeGarage();
  },
  breakDownBuild: () => {
    if (garage.isViewOnly()) return;
    const info = garage.getDisplayedBuildWithStats();
    if (!info || !info.build) return;
    const installedCount = getAllInstalledParts(info.build).length;
    if (installedCount === 0) {
      notices.garage = 'No installed parts to strip from this chassis.';
      audio.playMenuSelect();
      return;
    }
    if (!playerStore.hasGarageSpace(installedCount * PART_GARAGE_SPACE)) {
      const sp = playerStore.getGarageSpaceInfo();
      notices.garage = `Need ${installedCount} free garage space (${sp.free} free). Sell parts or buy a Bay in Rainforest > Tools!`;
      audio.playMenuError();
      return;
    }
    const mult = (currentUser && Number(currentUser.complexityMultiplier)) || 1;
    const reqQ = Math.max(1, Math.ceil(5 * mult));
    openConfirmModal({
      badge: 'CONFIRM BREAK DOWN',
      rightPill: `${installedCount} PART${installedCount === 1 ? '' : 'S'} • ${reqQ}Q`,
      title: `BREAK DOWN ${info.build.name}?`,
      desc: `Strips all ${installedCount} installed part(s) and returns them to your inventory, leaving a bare chassis.`,
      balanceText: `Requires ${reqQ} question${reqQ === 1 ? '' : 's'}. Failure checks 1 random part on the rig for breakage.`,
      confirmLabel: 'BREAK DOWN',
      confirmVariant: 'danger',
      onConfirm: () => {
        audio.playMenuSelect();
        garage.breakDownActiveBuild();
      },
    });
  },
  selectGarageBuild: (idx) => {
    audio.playMenuSelect();
    garage.selectDisplayedBuild(idx);
    menuUI.resetScroll('garageInspector');
    garageInspectorLocked = false;
    menuNav.garageZone = 'RADIAL';
  },
  hoverGarageSlot: (slotKey) => {
    if (garageInspectorLocked) return;
    if (garage.selectedSlotKey !== slotKey) {
      garage.selectSlot(slotKey);
      menuUI.resetScroll('garageInspector');
      const idx = GARAGE_RADIAL_SLOTS.findIndex((s) => s.key === slotKey);
      if (idx >= 0) menuNav.garageRadialIdx = idx;
    }
  },
  selectGarageSlot: (slotKey) => {
    audio.playMenuSelect();
    if (garage.selectedSlotKey !== slotKey) {
      garage.selectSlot(slotKey);
      menuUI.resetScroll('garageInspector');
    }
    garageInspectorLocked = true;
    const idx = GARAGE_RADIAL_SLOTS.findIndex((s) => s.key === slotKey);
    if (idx >= 0) menuNav.garageRadialIdx = idx;
    const inspIds = getGarageInspectorIds();
    if (inspIds.length > 0) {
      menuNav.garageInspIdx = 0;
      menuNav.garageZone = 'INSPECTOR';
    } else {
      menuNav.garageZone = 'RADIAL';
    }
  },
  removePart: (slotKey, partUid = null) => {
    audio.playMenuSelect();
    garage.requestRemovePart(slotKey, partUid);
  },
  installPart: (slotKey, partUid) => {
    audio.playMenuSelect();
    garage.requestInstallPart(slotKey, partUid);
  },
  repairPart: (partUid) => {
    audio.playMenuSelect();
    if (gameState.shopRepair) {
      confirmGravelRepair(partUid, null);
      return;
    }
    garage.requestRepairPart(partUid);
  },
  repairInstalledPart: (slotKey, partUid = null) => {
    audio.playMenuSelect();
    if (gameState.shopRepair) {
      const info = garage.getActiveBuildWithStats();
      confirmGravelRepair(partUid, info && info.build ? info.build.id : null);
      return;
    }
    garage.requestRepairInstalledPart(slotKey, partUid);
  },
  closeShop: () => {
    audio.playMenuBack();
    closeShop();
  },
  setFpTab: (tab) => {
    audio.playMenuSelect();
    fpActiveTab = tab;
    notices.fp = '';
    menuNav.shopGridIdx = 0;
    menuUI.resetScroll('facespace');
    menuNav.shopZone = getShopGridCount('FACEPLACE') > 0 ? 'GRID' : 'TABS';
  },
  buyFaceSpaceListing: (l) => handleBuyFaceSpaceListing(l),
  inspectFaceSpaceListing: (l) => {
    audio.playMenuSelect();
    openFaceSpaceInspectGarage(l);
  },
  buyInspectedFaceSpaceListing: () => {
    const l = garage.getInspectedListing();
    if (!l) return;
    handleBuyFaceSpaceListing(l, { fromGarageInspect: true });
  },
  listPartForSale: async (p, def) => {
    const res = await playerStore.queuePartForSale(p.uid);
    if (res.ok) {
      audio.playMenuSelect();
      notices.fp = `Listed ${def.name} on FaceSpace (+$${res.price}, 50% chance to sell when the day changes).`;
    } else {
      audio.playMenuError();
      notices.fp = res.reason || 'Failed to list part.';
    }
    garage.syncUI();
  },
  cancelPartSale: async (p, def) => {
    const res = await playerStore.cancelPartSale(p.uid);
    if (res.ok) {
      audio.playMenuBack();
      notices.fp = `Removed ${def.name} from FaceSpace sale queue.`;
    } else {
      audio.playMenuError();
      notices.fp = res.reason || 'Failed to cancel listing.';
    }
    garage.syncUI();
  },
  listBuildForSale: async (build) => {
    const check = playerStore.canQueueBuildForSale(build.id);
    if (!check.ok) {
      audio.playMenuError();
      notices.fp = check.reason;
      return;
    }
    const res = await playerStore.queueBuildForSale(build.id);
    if (res.ok) {
      audio.playMenuSelect();
      notices.fp = `Listed bare chassis ${build.name} on FaceSpace (+$${res.price}, 50% chance to sell when the day changes).`;
    } else {
      audio.playMenuError();
      notices.fp = res.reason || 'Failed to list chassis.';
    }
    garage.syncUI();
  },
  cancelBuildSale: async (build) => {
    const res = await playerStore.cancelBuildSale(build.id);
    if (res.ok) {
      audio.playMenuBack();
      notices.fp = `Removed ${build.name} from FaceSpace sale queue.`;
    } else {
      audio.playMenuError();
      notices.fp = res.reason || 'Failed to cancel chassis listing.';
    }
    garage.syncUI();
  },
  setRfQuality: (q) => {
    audio.playMenuSelect();
    rfQuality = q;
    menuNav.shopZone = 'CATS';
  },
  setRfCategory: (cat) => {
    audio.playMenuSelect();
    rfCategory = cat;
    menuNav.shopGridIdx = 0;
    menuUI.resetScroll('rainforest');
    menuNav.shopZone = getShopGridCount('RAINFOREST') > 0 ? 'GRID' : 'CATS';
  },
  buyRfPart: (part, qualityId) => handleBuyRfPart(part, qualityId),
  buyRfTool: (tool) => handleBuyRfTool(tool),
  resumeRace: () => resumeRace(),
  restartRace: () => {
    audio.playMenuSelect();
    restartCurrentSession();
  },
  forfeitRound: () => {
    if (gameState.sessionMode === 'ONLINE') requestForfeitOnlineRace();
    else if (gameState.sessionMode === 'CONTEST') requestForfeitContest();
    else if (gameState.sessionMode === 'TIME_TRIAL') requestForfeitTimeTrial();
    else requestForfeitTournamentRound();
  },
  answerQuiz: (idx) => handleQuizAnswer(idx),
  closeQuiz: () => {
    audio.playMenuBack();
    closeSkillCheckQuiz();
  },
  acceptConfirm: () => acceptConfirmModal(),
  acceptConfirmAlt: () => acceptConfirmAlt(),
  closeConfirm: () => {
    audio.playMenuBack();
    closeConfirmModal();
  },
};

// ---------------------------------------------------------------------------
// Category-Based Drill-Down Menu Navigation (A = Drill Down, B / R-Click = Back)
// ---------------------------------------------------------------------------
const RF_QUALITY_ORDER = ['LOW', 'STANDARD', 'HIGH'];

const menuNav = {
  hubSpot: 'garage', // Office Hub picture focus (see HUB_SPOT_NAV)
  innSpot: 'leave', // Inn bar picture focus (see innSpotList)
  titleZone: 'MODES', // 'MODES' | 'TOPBAR'
  titleIdx: 0,
  titleTopIdx: 0, // 0: SETTINGS, 1: EXIT
  buildIdx: 0, // 0..4 cards
  onlineTournRow: 0, // 0: Top Tabs, 1: Join Any CTA / Cup, 2: Class, 3: Create Lobby CTA
  ttRow: 0, // 0: Cup, 1: Track, 2: Build, 3: Start
  tournRow: 0, // 0: Cup, 1: Build, 2: Start
  contestRow: 0, // 0: Cup, 1: Class, 2: Start
  // Garage drill-down: FLEET -> RADIAL (Chassis & Parts) -> INSPECTOR
  garageZone: 'FLEET', // 'FLEET' | 'RADIAL' | 'INSPECTOR'
  garageFleetDock: false, // FLEET zone: true when the DOCK button (after the last build) is focused
  garageRadialIdx: 0,
  garageInspIdx: 0,
  // Shop drill-down:
  //   FACEPLACE: TABS -> GRID
  //   RAINFOREST: QUALITY -> CATS -> GRID
  shopZone: 'TABS', // 'TABS' | 'QUALITY' | 'CATS' | 'GRID'
  shopGridIdx: 0,
  // Ledger: FILTERS (category chips) -> LIST (line items)
  ledgerZone: 'FILTERS', // 'FILTERS' | 'LIST'
  ledgerChipIdx: 0,
  ledgerRowIdx: 0,
  trophyRowIdx: 0,
  pauseIdx: 0,
  invZone: 'grid', // 'list' | 'grid' | 'action'
  invListIdx: 0,
  invGridIdx: 0,
  finishIdx: 0,
  finishRow: 0, // 0: bottom action buttons, 1: backup car picker row
  lastFocusId: null,
};

/** DOCK button is drawn in the garage fleet row (mirrors canvas-ui `!viewOnly && !fpListing`). */
function isGarageDockAvailable() {
  return !garage.isViewOnly() && !garage.getInspectedListing() && !garage.isPitStop();
}

function getGarageRadialCount() {
  if (garage.isPitStop()) return GARAGE_RADIAL_SLOTS.length;
  return (!garage.isViewOnly() || garage.isFaceSpaceInspect())
    ? GARAGE_RADIAL_SLOTS.length + 1
    : GARAGE_RADIAL_SLOTS.length;
}

function getGarageInspectorIds() {
  if (garage.isViewOnly()) return [];
  const info = garage.getDisplayedBuildWithStats();
  if (!info) return [];
  const ids = [];
  const slotKey = garage.selectedSlotKey;
  const installed = getInstalledPartsForSlot(info.build, slotKey);
  installed.forEach((inst, i) => {
    ids.push(`garage-insp-remove-${i}`);
    if (inst && inst.broken) ids.push(`garage-insp-repair-${i}`);
  });
  const inv = garage.getLoosePartsForSlot(slotKey);
  inv.forEach((_, i) => ids.push(`garage-insp-inv-${i}`));
  return ids;
}

function getShopGridCount(mode) {
  if (mode === 'FACEPLACE') {
    if (fpActiveTab === 'BUY') return marketplace.getFaceSpaceListings().length;
    return (
      playerStore.getListedBuilds().length +
      playerStore.getBareUnlistedBuilds().length +
      playerStore.getListedParts().length +
      playerStore.getInventory().length
    );
  }
  return listShopItems(rfCategory, getShopProfile(shopProfileId)).length;
}

function getFinishBtnCount() {
  if (!finishData) return 1;
  if (Array.isArray(finishData.buttons) && finishData.buttons.length > 0) {
    return finishData.buttons.length;
  }
  return finishData.showSecondary ? 3 : 2;
}

function getVehicleSelectFocusIds() {
  if (!vehicleSelectModal) return [];
  const ids = [];
  if (!vehicleSelectModal.errorText) {
    vehicleSelectModal.entries.forEach((_, i) => ids.push(`veh-select-${i}`));
  }
  if (vehicleSelectModal.entries.length === 0 && vehicleSelectModal.canGoToGarage) {
    ids.push('veh-select-garage');
  }
  if (vehicleSelectModal.entries.length === 0 && vehicleSelectModal.canRemovePlayer2) {
    ids.push('veh-select-remove-p2');
  }
  ids.push('veh-select-cancel');
  return ids;
}

/**
 * Unified "B button" / Right-Click / Escape back navigation across all menus & modals.
 */
function handleMenuBack() {
  if (menuUI.editingBuildName) {
    menuUI.commitBuildNameEdit();
    return;
  }
  if (activeConfirm) {
    audio.playMenuBack();
    closeConfirmModal();
    return;
  }
  if (settingsModal) {
    uiActions.closeSettings();
    return;
  }
  if (vehicleSelectModal) {
    uiActions.closeVehicleSelect();
    return;
  }
  if (onlineModeModal) {
    audio.playMenuBack();
    closeOnlineModeModal();
    return;
  }
  if (practiceCustomMapModal) {
    audio.playMenuBack();
    closePracticeCustomMapModal({ reopenWeather: true });
    return;
  }
  if (practiceWeatherModal) {
    audio.playMenuBack();
    closePracticeWeatherModal();
    return;
  }
  if (quizState) {
    audio.playMenuBack();
    closeSkillCheckQuiz();
    return;
  }

  const m = gameState.mode;
  if (m === 'TITLE') {
    if (menuNav.titleZone === 'TOPBAR') {
      menuNav.titleZone = 'MODES';
      audio.playMenuBack();
    }
  } else if (m === 'BUILD_MENU') {
    audio.playMenuBack();
    openMainMenu();
  } else if (m === 'ONLINE_SINGLE_MENU') {
    audio.playMenuBack();
    openMainMenu({ reopenOnlineModal: true });
  } else if (m === 'ONLINE_TOURNAMENT_MENU') {
    if (menuNav.onlineTournRow > 0) {
      audio.playMenuBack();
      menuNav.onlineTournRow -= 1;
    } else {
      audio.playMenuBack();
      openMainMenu({ reopenOnlineModal: true });
    }
  } else if (m === 'ONLINE_LOBBY') {
    audio.playMenuBack();
    openLastOnlineMenu();
  } else if (m === 'GARAGE') {
    if (menuNav.garageZone === 'INSPECTOR') {
      audio.playMenuBack();
      garageInspectorLocked = false;
      menuNav.garageZone = 'RADIAL';
    } else if (menuNav.garageZone === 'RADIAL') {
      audio.playMenuBack();
      garageInspectorLocked = false;
      if (garage.isFaceSpaceInspect()) {
        closeGarage();
      } else {
        menuNav.garageZone = 'FLEET';
      }
    } else {
      audio.playMenuBack();
      closeGarage();
    }
  } else if (m === 'FACEPLACE') {
    if (menuNav.shopZone === 'GRID') {
      audio.playMenuBack();
      menuNav.shopZone = 'TABS';
    } else {
      audio.playMenuBack();
      closeShop();
    }
  } else if (m === 'RAINFOREST') {
    if (menuNav.shopZone === 'GRID') {
      audio.playMenuBack();
      menuNav.shopZone = 'CATS';
    } else {
      audio.playMenuBack();
      closeShop();
    }
  } else if (m === 'LEDGER') {
    audio.playMenuBack();
    if (menuNav.ledgerZone === 'LIST') menuNav.ledgerZone = 'FILTERS';
    else closeLedger();
  } else if (m === 'TROPHY_ROOM') {
    audio.playMenuBack();
    closeTrophyRoom();
  } else if (m === 'CALENDAR') {
    audio.playMenuBack();
    closeCalendar();
  } else if (m === 'GAZETTE') {
    audio.playMenuBack();
    closeGazette();
  } else if (m === 'TIMETRIAL_MENU') {
    if (menuNav.ttRow > 0) {
      audio.playMenuBack();
      menuNav.ttRow -= 1;
    } else {
      audio.playMenuBack();
      leaveTimeTrialMenu();
    }
  } else if (m === 'TOURNAMENT_MENU') {
    if (menuNav.tournRow > 0) {
      audio.playMenuBack();
      menuNav.tournRow -= 1;
    } else {
      audio.playMenuBack();
      openMainMenu();
    }
  } else if (m === 'CONTEST_MENU') {
    if (menuNav.contestRow > 0) {
      audio.playMenuBack();
      menuNav.contestRow -= 1;
    } else {
      audio.playMenuBack();
      openMainMenu();
    }
  } else if (m === 'GARAGE_HUB') {
    audio.playMenuBack();
    uiActions.hubBack();
  } else if (m === 'INN_HUB') {
    audio.playMenuBack();
    uiActions.innBack();
  } else if (m === 'DOCK') {
    audio.playMenuBack();
    // B / ESC in the part grid steps back to the list; from the list it closes.
    if (menuNav.invZone === 'grid') leaveInventoryGrid();
    else uiActions.closeDock();
  } else if (m === 'WORLD_STOP') {
    if (gameState.worldStopEvent) {
      closeWorldStopClassPicker();
    } else {
      audio.playMenuBack();
      leaveWorldStopOrTow();
    }
  } else if (m === 'PAUSED') {
    resumeRace();
  } else if (m === 'FINISHED') {
    // Waiting on the server: BACK must not abandon what is being saved.
    if (finishData && finishData._waiting) return;
    const backups = (finishData && Array.isArray(finishData.backupBuildIndices))
      ? finishData.backupBuildIndices
      : [];
    if (menuNav.finishRow === 0 && backups.length > 1) {
      audio.playMenuBack();
      menuNav.finishRow = 1;
    } else if (gameState.sessionMode === 'TIME_TRIAL') {
      audio.playMenuBack();
      leaveFinishedTimeTrial();
    } else {
      audio.playMenuBack();
      requestQuitSession(() => openMainMenu(), 'MAIN MENU');
    }
  }
}

function computeCurrentFocusId(showFocus) {
  const backTarget = syncBackFocus();
  if (!showFocus) return null;
  if (backTarget) return backTarget.id;
  if (activeConfirm) {
    const ids = confirmModalFocusIds();
    confirmBtnIdx = Math.max(0, Math.min(ids.length - 1, confirmBtnIdx));
    return ids[confirmBtnIdx];
  }
  if (sponsorModal) return 'sponsor-ack-btn';
  if (dialogueOpen()) return 'dialogue-continue';
  if (getPendingMorningReport()) return 'morning-next-btn';
  if (vehicleSelectModal) {
    const ids = getVehicleSelectFocusIds();
    if (ids.length === 0) return null;
    vehicleSelectIdx = Math.max(0, Math.min(ids.length - 1, vehicleSelectIdx));
    return ids[vehicleSelectIdx];
  }
  if (onlineModeModal) {
    const opts = onlineModeModal.options || [];
    if (opts.length === 0) return null;
    onlineModeIdx = Math.max(0, Math.min(opts.length - 1, onlineModeIdx));
    return `online-mode-${onlineModeIdx}`;
  }
  if (practiceCustomMapModal) {
    const maps = practiceCustomMapModal.maps || [];
    if (maps.length === 0) return null;
    practiceCustomMapIdx = Math.max(0, Math.min(maps.length - 1, practiceCustomMapIdx));
    return `practice-custom-map-${practiceCustomMapIdx}`;
  }
  if (practiceWeatherModal) {
    const opts = practiceWeatherModal.options || [];
    if (opts.length === 0) return null;
    practiceWeatherIdx = Math.max(0, Math.min(opts.length - 1, practiceWeatherIdx));
    return `practice-weather-${practiceWeatherIdx}`;
  }
  if (settingsModal) return settingsFocusId();
  if (quizState) {
    if (quizState.choices && quizState.choices.length > 0) {
      const idx = Math.max(0, Math.min(quizState.choices.length - 1, quizChoiceIdx));
      return `quiz-choice-${idx}`;
    }
    if (quizState.done) return 'quiz-cancel-btn';
    return null;
  }

  const m = gameState.mode;
  if (m === 'LOADING') {
    if (bootLoaded()) return 'boot-start-btn';
    return gameState.boot && gameState.boot.phase === 'error' ? 'boot-retry-btn' : null;
  }
  if (m === 'GATE') {
    if (gateAuthOpen) return gateAuthFocusIds()[gateAuthIdx] || 'gate-auth-0';
    return null;
  }
  if (m === 'GARAGE_HUB') {
    if ((gameState.hubRoom || 'main') === 'main') return hubFocusIdForSpot(currentHubSpot());
    const count = Math.max(1, hubActionsForRoom(gameState.hubRoom || 'main').length);
    menuNav.hubIdx = Math.max(0, Math.min(count - 1, menuNav.hubIdx || 0));
    return `hub-btn-${menuNav.hubIdx}`;
  }
  if (m === 'INN_HUB') return innFocusIdForSpot(currentInnSpot());
  if (m === 'WORLD_STOP') {
    const view = buildWorldStopView();
    const count = Math.max(1, view && view.buttons ? view.buttons.length : 1);
    menuNav.hubIdx = Math.max(0, Math.min(count - 1, menuNav.hubIdx || 0));
    return `stop-btn-${menuNav.hubIdx}`;
  }
  if (m === 'DOCK') {
    const view = buildDockView();
    if (!view) return null;
    if (menuNav.invZone === 'action' && view.action) return 'inv-act';
    if (menuNav.invZone !== 'grid' || !view.items.length) {
      if (!view.containers.length) return null;
      menuNav.invListIdx = Math.max(0, Math.min(view.containers.length - 1, menuNav.invListIdx || 0));
      return `inv-list-${menuNav.invListIdx}`;
    }
    menuNav.invGridIdx = Math.max(0, Math.min(view.items.length - 1, menuNav.invGridIdx || 0));
    return `inv-grid-${menuNav.invGridIdx}`;
  }
  if (m === 'TITLE') {
    if (menuNav.titleZone === 'TOPBAR') {
      if (menuNav.titleTopIdx === 0) return 'title-settings-btn';
      return 'title-exit-btn';
    }
    menuNav.titleIdx = Math.max(0, Math.min(3, menuNav.titleIdx));
    return `title-mode-${menuNav.titleIdx}`;
  }
  if (m === 'BUILD_MENU') {
    menuNav.buildIdx = Math.max(0, Math.min(4, menuNav.buildIdx));
    return `build-mode-${menuNav.buildIdx}`;
  }
  if (m === 'ONLINE_SINGLE_MENU') {
    return 'online-single-start-btn';
  }
  if (m === 'ONLINE_TOURNAMENT_MENU') {
    if (menuNav.onlineTournRow === 0) {
      return gameState.onlineTournTab === 'CREATE_CUSTOM' ? 'online-tourn-tab-1' : 'online-tourn-tab-0';
    }
    if (gameState.onlineTournTab === 'JOIN_ANY') {
      return 'online-tourn-join-any-btn';
    }
    if (menuNav.onlineTournRow === 1) {
      const ci = Math.max(0, CUPS.findIndex((c) => c.id === gameState.selectedOnlineCupId));
      return `online-tourn-cup-${ci}`;
    }
    if (menuNav.onlineTournRow === 2) {
      const cli = Math.max(0, CUP_CLASS_LIST.findIndex((c) => c.id === gameState.selectedOnlineClassId));
      return `online-tourn-class-${cli}`;
    }
    return 'online-tourn-start-btn';
  }
  if (m === 'ONLINE_LOBBY') return 'online-lobby-back-btn';
  if (m === 'TIMETRIAL_MENU') {
    const locked = Boolean(getLockedTTCupId());
    if (locked) {
      if (menuNav.ttRow === 0) return `tt-map-${gameState.selectedTTMapIdx}`;
      return 'tt-start-btn';
    }
    if (menuNav.ttRow === 0) {
      const ci = Math.max(0, CUPS.findIndex((c) => c.id === gameState.selectedTTCupId));
      return `tt-cup-${ci}`;
    }
    if (menuNav.ttRow === 1) return `tt-map-${gameState.selectedTTMapIdx}`;
    return 'tt-start-btn';
  }
  if (m === 'TOURNAMENT_MENU') {
    if (menuNav.tournRow === 0) {
      const ci = Math.max(0, CUPS.findIndex((c) => c.id === gameState.selectedTournCupId));
      return `tourn-cup-${ci}`;
    }
    if (menuNav.tournRow === 1) {
      const cli = Math.max(0, CUP_CLASS_LIST.findIndex((c) => c.id === gameState.selectedTournClassId));
      return `tourn-class-${cli}`;
    }
    return 'tourn-start-btn';
  }
  if (m === 'CONTEST_MENU') {
    if (menuNav.contestRow === 0) {
      const ci = Math.max(0, CUPS.findIndex((c) => c.id === gameState.selectedContestCupId));
      return `contest-cup-${ci}`;
    }
    if (menuNav.contestRow === 1) {
      const cli = Math.max(0, CUP_CLASS_LIST.findIndex((c) => c.id === gameState.selectedContestClassId));
      return `contest-class-${cli}`;
    }
    return 'contest-start-btn';
  }
  if (m === 'GARAGE') {
    if (garage.isFaceSpaceInspect() && menuNav.garageZone === 'FLEET') {
      menuNav.garageZone = 'RADIAL';
    }
    if (menuNav.garageZone === 'FLEET') {
      if (menuNav.garageFleetDock && isGarageDockAvailable()) return 'garage-dock-btn';
      menuNav.garageFleetDock = false;
      return `garage-fleet-${garage.getDisplayedBuildIndex()}`;
    }
    if (menuNav.garageZone === 'INSPECTOR') {
      const ids = getGarageInspectorIds();
      if (ids.length === 0) {
        menuNav.garageZone = 'RADIAL';
        garageInspectorLocked = false;
      } else {
        menuNav.garageInspIdx = Math.max(0, Math.min(ids.length - 1, menuNav.garageInspIdx));
        return ids[menuNav.garageInspIdx];
      }
    }
    const radialCount = getGarageRadialCount();
    menuNav.garageRadialIdx = Math.max(0, Math.min(radialCount - 1, menuNav.garageRadialIdx));
    if (menuNav.garageRadialIdx === GARAGE_RADIAL_SLOTS.length) {
      if (!garage.isViewOnly()) return 'garage-breakdown-btn';
      if (garage.isFaceSpaceInspect()) return 'garage-buyrig-btn';
    }
    const slot = GARAGE_RADIAL_SLOTS[menuNav.garageRadialIdx] || GARAGE_RADIAL_SLOTS[0];
    return `garage-node-${slot.key}`;
  }
  if (m === 'FACEPLACE') {
    if (menuNav.shopZone === 'GRID') {
      const count = getShopGridCount('FACEPLACE');
      if (count > 0) {
        menuNav.shopGridIdx = Math.max(0, Math.min(count - 1, menuNav.shopGridIdx));
        return `fp-grid-${menuNav.shopGridIdx}`;
      }
      menuNav.shopZone = 'TABS';
    }
    return fpActiveTab === 'BUY' ? 'fp-head-0' : 'fp-head-1';
  }
  if (m === 'TROPHY_ROOM') {
    const count = getTrophyRoomRowCount();
    if (count <= 0) return null;
    menuNav.trophyRowIdx = Math.max(0, Math.min(count - 1, menuNav.trophyRowIdx || 0));
    return `trophy-row-${menuNav.trophyRowIdx}`;
  }
  if (m === 'LEDGER') {
    if (menuNav.ledgerZone === 'LIST') {
      const count = getLedgerRowCount();
      if (count > 0) {
        menuNav.ledgerRowIdx = Math.max(0, Math.min(count - 1, menuNav.ledgerRowIdx || 0));
        return `ledger-row-${menuNav.ledgerRowIdx}`;
      }
      menuNav.ledgerZone = 'FILTERS';
    }
    menuNav.ledgerChipIdx = Math.max(0, Math.min(getLedgerChipCount() - 1, menuNav.ledgerChipIdx || 0));
    return `ledger-chip-${menuNav.ledgerChipIdx}`;
  }
  if (m === 'RAINFOREST') {
    if (menuNav.shopZone === 'GRID') {
      const count = getShopGridCount('RAINFOREST');
      if (count > 0) {
        menuNav.shopGridIdx = Math.max(0, Math.min(count - 1, menuNav.shopGridIdx));
        return `rf-grid-${menuNav.shopGridIdx}`;
      }
      menuNav.shopZone = 'CATS';
    }
    if (menuNav.shopZone === 'CATS') {
      const catIdx = Math.max(0, SHOP_CATEGORIES.findIndex((c) => c.id === rfCategory));
      return `rf-cat-${catIdx}`;
    }
    const qIdx = Math.max(0, RF_QUALITY_ORDER.indexOf(rfQuality));
    return `rf-head-${qIdx}`;
  }
  if (m === 'GAZETTE') return 'gazette-back';
  if (m === 'PAUSED') return `pause-${menuNav.pauseIdx}`;
  if (m === 'FINISHED') {
    if (
      menuNav.finishRow === 1 &&
      finishData &&
      Array.isArray(finishData.backupBuildIndices) &&
      finishData.backupBuildIndices.length > 0
    ) {
      return `finish-backup-${finishData.selectedBackupIdx}`;
    }
    return `finish-${menuNav.finishIdx % getFinishBtnCount()}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// BACK buttons are part of every menu's selection list.
// Each menu/modal names its BACK button and the edge it sits on: 'up' for the
// top-left BACK on full screens, 'down' for the BACK under a modal's list.
// Pushing past that edge of the content selects BACK; A activates it; pushing
// back toward the content (down/right from a top BACK, up from a bottom BACK)
// returns to where focus was. Menus whose BACK lives inside their own focus list
// (gate login, confirm, vehicle select, online lobby) handle it directly.
// ---------------------------------------------------------------------------
const BACK_BUTTON_BY_MODE = {
  BUILD_MENU: 'build-back-btn',
  ONLINE_SINGLE_MENU: 'online-single-back-btn',
  ONLINE_TOURNAMENT_MENU: 'online-tourn-back-btn',
  TIMETRIAL_MENU: 'tt-back-btn',
  TOURNAMENT_MENU: 'tourn-back-btn',
  CONTEST_MENU: 'contest-back-btn',
  CALENDAR: 'calendar-back',
  GAZETTE: 'gazette-back',
  DOCK: 'dock-back',
  GARAGE: 'garage-back-btn',
  FACEPLACE: 'fp-back-btn',
  RAINFOREST: 'rf-back-btn',
  LEDGER: 'ledger-back-btn',
  TROPHY_ROOM: 'trophy-back-btn',
};
let backFocusKey = null; // key of the surface whose BACK button is focused

function getBackFocusTarget() {
  if (activeConfirm || sponsorModal || dialogueOpen() || getPendingMorningReport() || vehicleSelectModal) return null;
  if (onlineModeModal) {
    return {
      key: 'modal:online-mode',
      id: 'online-mode-back-btn',
      dir: 'down',
      // Only from the bottom row (a disabled option below also leaves focus in place).
      canEnter: () => onlineModeIdx + 2 >= (onlineModeModal.options || []).length,
    };
  }
  if (practiceCustomMapModal) return { key: 'modal:practice-custom-map', id: 'practice-custom-map-back-btn', dir: 'down' };
  if (practiceWeatherModal) return { key: 'modal:practice-weather', id: 'practice-weather-back-btn', dir: 'down' };
  if (settingsModal) return controlsTestMode ? null : { key: 'modal:settings', id: 'settings-close-btn', dir: 'up' };
  if (quizState) return quizState.done ? null : { key: 'modal:quiz', id: 'quiz-cancel-btn', dir: 'down' };
  const m = gameState.mode;
  if (m === 'GARAGE_HUB') {
    const room = gameState.hubRoom || 'main';
    return room === 'main' ? null : { key: `hub:${room}`, id: 'hub-back', dir: 'up' };
  }
  const id = BACK_BUTTON_BY_MODE[m];
  if (!id) return null;
  const target = { key: `mode:${m}`, id, dir: 'up' };
  if (m === 'CALENDAR') {
    // UP again from BACK slides up to the photo; DOWN from BACK on the photo goes to the dates.
    target.onPushPast = calendarShowPhoto;
    target.onReturn = calendarShowDates;
  }
  return target;
}

/** Drop a stale BACK focus once its surface is gone; returns the focused target, if any. */
function syncBackFocus() {
  if (!backFocusKey) return null;
  const target = getBackFocusTarget();
  if (!target || target.key !== backFocusKey) {
    backFocusKey = null;
    return null;
  }
  return target;
}

/** On Player 2's turn (their pause / vehicle pick) only P2's pad drives menus. */
function menuPadFor(pads) {
  const p2Turn = isP2Turn() && pads.p2 && pads.p2.connected;
  return p2Turn ? pads.p2 : pads.p1;
}

const NO_MENU_NAV = Object.freeze({ left: false, right: false, up: false, down: false });

function handleGamepadMenuActions(pads) {
  syncMenuInputGate();
  pads = gateMenuPads(pads);
  const pad = menuPadFor(pads);
  const target = getBackFocusTarget();
  if (!target || !pad || !pad.connected) {
    runMenuPadActions(pads);
    return;
  }
  const jp = pad.justPressed || {};
  const nav = pad.nav || NO_MENU_NAV;

  if (syncBackFocus()) {
    const toContent = target.dir === 'up' ? (nav.down || nav.right) : nav.up;
    if (jp.a) {
      audio.unlock();
      backFocusKey = null;
      menuUI.activateItemById(target.id);
      return;
    }
    if (toContent) {
      backFocusKey = null;
      if (!(nav.down && target.onReturn && target.onReturn())) audio.playMenuMove();
      return;
    }
    if (nav[target.dir] && target.onPushPast && target.onPushPast()) {
      backFocusKey = null;
      return;
    }
    if (nav.up || nav.down || nav.left || nav.right) return;
    // B / START / triggers keep their usual meaning; the content underneath must not move or activate.
    if (jp.b) backFocusKey = null;
    const cleared = { ...pad, justPressed: { ...jp, a: false }, nav: NO_MENU_NAV };
    runMenuPadActions({
      ...pads,
      p1: pad === pads.p1 ? cleared : pads.p1,
      p2: pad === pads.p2 ? cleared : pads.p2,
    });
    return;
  }

  const wantsBack = Boolean(nav[target.dir]);
  const before = wantsBack ? computeCurrentFocusId(true) : null;
  runMenuPadActions(pads);
  if (!wantsBack) return;
  // Only when the press hit the content's edge: same surface, focus did not move.
  const after = getBackFocusTarget();
  if (!after || after.key !== target.key) return;
  if (computeCurrentFocusId(true) !== before) return;
  if (target.canEnter && !target.canEnter()) return;
  backFocusKey = target.key;
  audio.playMenuMove();
}

function runMenuPadActions(pads) {
  const pad = menuPadFor(pads);
  const pad2 = pads.p2;
  const connectedCount = pads.connectedCount;

  if (gameState.mode === 'LOADING' || (gameState.mode === 'GATE' && !activeConfirm)) {
    if (!pad.connected) return;
    const jp = pad.justPressed;
    const nav = pad.nav;
    if (jp.a || jp.b || jp.start) audio.unlock();
    if (gameState.mode === 'LOADING') {
      if (jp.a || jp.start) activateBootButton();
      return;
    }
    if (gateAuthOpen) {
      if (nav.left || nav.up) moveGateAuthFocus(-1);
      else if (nav.right || nav.down) moveGateAuthFocus(1);
      if (jp.a || jp.start) activateGateAuthFocus();
      else if (jp.b) {
        audio.playMenuBack();
        gateAuthOpen = false;
      }
      return;
    }
    if (jp.start || jp.a) openGateAuthModal();
    return;
  }

  // Player 2 joins via tryJoinPlayer2 (frame loop) and leaves via pause -> REMOVE PLAYER 2.

  if (!pad.connected) {
    if (!menuCursorLatched) menuNav.lastFocusId = null;
    return;
  }

  const jp = pad.justPressed;
  const nav = pad.nav;
  if (jp.a || jp.b || jp.x || jp.y || jp.start || jp.select || nav.up || nav.down || nav.left || nav.right) {
    audio.unlock();
  }

  if (activeConfirm) {
    if (nav.left) moveConfirmFocus(-1);
    else if (nav.right) moveConfirmFocus(1);
    if (jp.a || jp.start) activateFocusedConfirm();
    else if (jp.b) handleMenuBack();
    return;
  }

  if (sponsorModal) {
    if (jp.a || jp.b || jp.start) {
      audio.playMenuSelect();
      ackSponsorModal();
    }
    return;
  }

  if (dialogueOpen()) {
    if (jp.a || jp.b || jp.start) advanceDialogue();
    return;
  }

  if (getPendingMorningReport()) {
    if (jp.a || jp.b || jp.start) advanceMorningModal();
    return;
  }

  if (settingsModal) {
    if (settingsTab === 'controls' && controlsTestMode) {
      if ((pad.faceJustPressed && pad.faceJustPressed.b) || jp.b) {
        controlsTestMode = false;
        audio.playMenuBack();
      }
      return;
    }
    if (nav.up || nav.down || nav.left || nav.right) applySettingsNav(nav);
    if (jp.a || jp.start) activateSettingsFocus();
    else if (jp.b) handleMenuBack();
    return;
  }

  if (vehicleSelectModal) {
    // `pad` is already P2's pad on P2's pick (isP2Turn); P1's when P2 has nothing to pick.
    const vsmPad = pad;
    const vsmJp = vsmPad.justPressed;
    const vsmNav = vsmPad.nav;
    const ids = getVehicleSelectFocusIds();
    if (ids.length > 0) {
      const nextIdx = moveLinear(vehicleSelectIdx, ids.length, vsmNav, true);
      if (nextIdx !== vehicleSelectIdx) {
        vehicleSelectIdx = nextIdx;
        audio.playMenuMove();
      }
      if (vsmJp.a || vsmJp.start) {
        const targetId = ids[Math.max(0, Math.min(ids.length - 1, vehicleSelectIdx))];
        if (targetId === 'veh-select-cancel') handleMenuBack();
        else if (targetId === 'veh-select-garage') goToGarageFromVehicleSelect();
        else if (targetId === 'veh-select-remove-p2') removePlayer2FromVehicleSelect();
        else if (targetId && targetId.startsWith('veh-select-')) {
          confirmVehicleSelect(Number(targetId.slice('veh-select-'.length)));
        }
      }
    }
    if (vsmJp.b) {
      handleMenuBack();
    }
    return;
  }

  if (onlineModeModal) {
    const opts = onlineModeModal.options || [];
    const len = opts.length;
    const cols = 2;
    if (len > 0) {
      const nextOnline = moveGrid(onlineModeIdx, len, cols, nav);
      if (nextOnline !== onlineModeIdx && !opts[nextOnline]?.disabled) {
        onlineModeIdx = nextOnline;
        audio.playMenuMove();
      }
      if (jp.a || jp.start) {
        confirmOnlineModeSelect(onlineModeIdx);
      }
    }
    if (jp.b) {
      handleMenuBack();
    }
    return;
  }

  if (practiceCustomMapModal) {
    const maps = practiceCustomMapModal.maps || [];
    const len = maps.length;
    if (len > 0 && !practiceCustomMapModal.loading && !practiceCustomMapModal.selecting) {
      const nextMap = moveLinear(practiceCustomMapIdx, len, nav, false);
      if (nextMap !== practiceCustomMapIdx) {
        practiceCustomMapIdx = nextMap;
        audio.playMenuMove();
      }
      if (jp.a || jp.start) {
        confirmPracticeCustomMapSelect(practiceCustomMapIdx);
      }
    }
    if (jp.b) {
      handleMenuBack();
    }
    return;
  }

  if (practiceWeatherModal) {
    const opts = practiceWeatherModal.options || [];
    const len = opts.length;
    if (len > 0) {
      const nextWeather = moveLinear(practiceWeatherIdx, len, nav, false);
      if (nextWeather !== practiceWeatherIdx) {
        practiceWeatherIdx = nextWeather;
        audio.playMenuMove();
      }
      if (jp.a || jp.start) {
        practiceWeatherLtPendingBack = false;
        confirmPracticeWeatherSelect(practiceWeatherIdx);
        return;
      }
    }
    if (oneHandedControls) {
      if (jp.rt) {
        practiceWeatherLtPendingBack = false;
        handleMenuBack();
      } else if (jp.lt) {
        practiceWeatherLtPendingBack = true;
      } else if (practiceWeatherLtPendingBack && !(pad.held && pad.held.lt)) {
        practiceWeatherLtPendingBack = false;
        handleMenuBack();
      }
    } else if (jp.b) {
      handleMenuBack();
    }
    return;
  }

  if (quizState) {
    const choiceLen = (quizState.choices || []).length;
    if (choiceLen > 0) {
      const nextChoice = moveLinear(quizChoiceIdx, choiceLen, nav, false);
      if (nextChoice !== quizChoiceIdx) {
        quizChoiceIdx = nextChoice;
        audio.playMenuMove();
      }
      if (jp.a) handleQuizAnswer(quizChoiceIdx);
    } else if (jp.a && quizState.done) {
      handleMenuBack();
    }
    if (jp.b) {
      handleMenuBack();
    }
    return;
  }

  const m = gameState.mode;
  if (m === 'GARAGE_HUB' || m === 'INN_HUB' || m === 'WORLD_STOP' || m === 'DOCK') {
    if (m === 'INN_HUB') {
      if (moveInnSpot(nav)) audio.playMenuMove();
    } else if (m === 'GARAGE_HUB' && (gameState.hubRoom || 'main') === 'main') {
      if (moveHubSpot(nav)) audio.playMenuMove();
    } else if (m === 'GARAGE_HUB') {
      const count = Math.max(1, hubActionsForRoom(gameState.hubRoom || 'main').length);
      const nextHub = moveGrid(menuNav.hubIdx || 0, count, 1, nav); // the laptop's banners are one column
      if (nextHub !== menuNav.hubIdx) {
        menuNav.hubIdx = nextHub;
        audio.playMenuMove();
      }
    } else if (m === 'WORLD_STOP') {
      const view = buildWorldStopView();
      const count = Math.max(1, view && view.buttons ? view.buttons.length : 1);
      const nextStop = moveLinear(menuNav.hubIdx || 0, count, nav, true);
      if (nextStop !== menuNav.hubIdx) {
        menuNav.hubIdx = nextStop;
        audio.playMenuMove();
      }
    } else if (nav.up || nav.down || nav.left || nav.right || jp.a) {
      handleInventoryNav(nav, jp);
    }
    if (jp.a || jp.start) {
      if (m !== 'DOCK') menuUI.activateItemById(computeCurrentFocusId(true));
    } else if (jp.b) {
      if (m === 'WORLD_STOP') handleMenuBack();
      else if (m === 'DOCK') {
        // B in the part grid steps back to the list; B in the list closes.
        if (menuNav.invZone === 'grid') {
          leaveInventoryGrid();
          audio.playMenuBack();
        } else uiActions.closeDock();
      }
      else if (m === 'INN_HUB') uiActions.innBack();
      else uiActions.hubBack();
    }
    return;
  }
  if (m === 'TITLE') {
    if (menuNav.titleZone === 'TOPBAR') {
      if (nav.down) {
        menuNav.titleZone = 'MODES';
        menuNav.titleIdx = menuNav.titleTopIdx === 0 ? 0 : 1;
        audio.playMenuMove();
      } else if (nav.left || nav.right || nav.up) {
        menuNav.titleTopIdx ^= 1;
        audio.playMenuMove();
      } else if (jp.a || jp.start) {
        if (menuNav.titleTopIdx === 0) uiActions.openSettings();
        else uiActions.exitToGate();
      } else if (jp.b) {
        handleMenuBack();
      }
    } else {
      if (nav.up && menuNav.titleIdx < 2) {
        menuNav.titleZone = 'TOPBAR';
        menuNav.titleTopIdx = menuNav.titleIdx === 0 ? 0 : 1;
        audio.playMenuMove();
      } else {
        const nextTitle = moveGrid(menuNav.titleIdx, 4, 2, nav);
        if (nextTitle !== menuNav.titleIdx) {
          menuNav.titleIdx = nextTitle;
          audio.playMenuMove();
        }
      }
      if (jp.a || jp.start) {
        audio.playMenuSelect();
        if (menuNav.titleIdx === 0) uiActions.openCareerRace();
        else if (menuNav.titleIdx === 1) openTimeTrialMenu();
        else if (menuNav.titleIdx === 2) uiActions.openOnline();
        else openBuildMenu();
      }
    }
  } else if (m === 'BUILD_MENU') {
    const nextBuild = moveBuildIdx(menuNav.buildIdx, nav);
    if (nextBuild !== menuNav.buildIdx) {
      menuNav.buildIdx = nextBuild;
      audio.playMenuMove();
    }
    if (jp.a || jp.start) {
      menuUI.activateItemById(`build-mode-${menuNav.buildIdx}`);
    } else if (jp.b) {
      handleMenuBack();
    }
  } else if (m === 'GARAGE') {
    const fleet = garage.getFleetIndices();
    const buildCount = fleet.length;
    const inspIds = getGarageInspectorIds();

    if (menuNav.garageZone === 'FLEET') {
      // Fleet row positions: builds 0..n-1, then DOCK (index n) when available.
      const dockAvail = isGarageDockAvailable();
      if (!dockAvail) menuNav.garageFleetDock = false;
      const posCount = buildCount + (dockAvail ? 1 : 0);
      const curPos = menuNav.garageFleetDock ? buildCount : fleet.indexOf(garage.getDisplayedBuildIndex());
      let step = 0;
      if (nav.left) step = -1;
      else if (nav.right || nav.down) step = 1;
      if (step !== 0 && posCount > 1) {
        const nextPos = (curPos + step + posCount) % posCount;
        if (nextPos >= buildCount) {
          menuNav.garageFleetDock = true;
        } else {
          menuNav.garageFleetDock = false;
          if (fleet[nextPos] !== garage.getDisplayedBuildIndex()) {
            garage.selectDisplayedBuild(fleet[nextPos]);
            menuUI.resetScroll('garageInspector');
          }
        }
        audio.playMenuMove();
      } else if (jp.a && menuNav.garageFleetDock) {
        audio.playMenuSelect();
        menuNav.garageFleetDock = false;
        openDock(false);
      } else if (jp.a) {
        audio.playMenuSelect();
        garageInspectorLocked = false;
        menuNav.garageZone = 'RADIAL';
      } else if (jp.b) {
        handleMenuBack();
      }
    } else if (menuNav.garageZone === 'RADIAL') {
      const radialCount = getGarageRadialCount();
      let step = 0;
      if (nav.right || nav.down) step = 1;
      else if (nav.left || nav.up) step = -1;

      if (step !== 0) {
        garageInspectorLocked = false;
        menuNav.garageRadialIdx = (menuNav.garageRadialIdx + step + radialCount) % radialCount;
        audio.playMenuMove();
        if (menuNav.garageRadialIdx < GARAGE_RADIAL_SLOTS.length) {
          const slot = GARAGE_RADIAL_SLOTS[menuNav.garageRadialIdx];
          if (slot) {
            garage.selectSlot(slot.key);
            menuUI.resetScroll('garageInspector');
          }
        }
      }

      if (jp.a) {
        if (menuNav.garageRadialIdx === GARAGE_RADIAL_SLOTS.length) {
          if (!garage.isViewOnly()) menuUI.activateItemById('garage-breakdown-btn');
          else if (garage.isFaceSpaceInspect()) menuUI.activateItemById('garage-buyrig-btn');
        } else if (inspIds.length > 0) {
          audio.playMenuSelect();
          garageInspectorLocked = true;
          menuNav.garageInspIdx = 0;
          menuNav.garageZone = 'INSPECTOR';
        }
      } else if (jp.b) {
        handleMenuBack();
      }
    } else if (menuNav.garageZone === 'INSPECTOR') {
      if (inspIds.length === 0) {
        garageInspectorLocked = false;
        menuNav.garageZone = 'RADIAL';
      } else {
        const nextInsp = moveLinear(menuNav.garageInspIdx, inspIds.length, nav, true);
        if (nextInsp !== menuNav.garageInspIdx) {
          menuNav.garageInspIdx = nextInsp;
          audio.playMenuMove();
        } else if (jp.a) menuUI.activateItemById(inspIds[menuNav.garageInspIdx]);
        else if (jp.b) handleMenuBack();
      }
    }
  } else if (m === 'FACEPLACE') {
    const count = getShopGridCount('FACEPLACE');
    if (menuNav.shopZone === 'TABS') {
      if (nav.left || nav.right) {
        fpActiveTab = fpActiveTab === 'BUY' ? 'SELL' : 'BUY';
        notices.fp = '';
        menuNav.shopGridIdx = 0;
        menuUI.resetScroll('facespace');
        audio.playMenuMove();
      } else if (nav.down || jp.a) {
        if (count > 0) {
          audio.playMenuSelect();
          menuNav.shopGridIdx = 0;
          menuNav.shopZone = 'GRID';
        }
      } else if (jp.b) {
        handleMenuBack();
      }
    } else {
      if (count === 0) {
        menuNav.shopZone = 'TABS';
      } else if (nav.up && menuNav.shopGridIdx < 2) {
        menuNav.shopZone = 'TABS';
        audio.playMenuMove();
      } else {
        const nextFp = moveGrid(menuNav.shopGridIdx, count, 2, nav);
        if (nextFp !== menuNav.shopGridIdx) {
          menuNav.shopGridIdx = nextFp;
          audio.playMenuMove();
        }
        if (jp.a) menuUI.activateItemById(`fp-grid-${menuNav.shopGridIdx}`);
      }
      if (jp.b) handleMenuBack();
    }
  } else if (m === 'RAINFOREST') {
    const count = getShopGridCount('RAINFOREST');
    if (menuNav.shopZone === 'QUALITY') {
      const qIdx = Math.max(0, RF_QUALITY_ORDER.indexOf(rfQuality));
      const moved = stepRow(qIdx, RF_QUALITY_ORDER.length, nav, true);
      if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.shopZone = 'CATS';
      } else if (moved.idx !== qIdx) {
        rfQuality = RF_QUALITY_ORDER[moved.idx];
        audio.playMenuMove();
      } else if (jp.b) {
        handleMenuBack();
      }
    } else if (menuNav.shopZone === 'CATS') {
      const cats = SHOP_CATEGORIES;
      const curIdx = Math.max(0, cats.findIndex((c) => c.id === rfCategory));
      const moved = stepRow(curIdx, cats.length, nav, true);
      if (moved.leave === 'next' || jp.a) {
        if (getShopGridCount('RAINFOREST') > 0) {
          audio.playMenuSelect();
          menuNav.shopGridIdx = 0;
          menuNav.shopZone = 'GRID';
        }
      } else if (moved.idx !== curIdx) {
        rfCategory = cats[moved.idx].id;
        menuNav.shopGridIdx = 0;
        menuUI.resetScroll('rainforest');
        audio.playMenuMove();
      } else if (jp.b) {
        handleMenuBack();
      }
    } else {
      if (count === 0) {
        menuNav.shopZone = 'CATS';
      } else if (nav.up && menuNav.shopGridIdx < 2) {
        menuNav.shopZone = 'CATS';
        audio.playMenuMove();
      } else {
        const nextRf = moveGrid(menuNav.shopGridIdx, count, 2, nav);
        if (nextRf !== menuNav.shopGridIdx) {
          menuNav.shopGridIdx = nextRf;
          audio.playMenuMove();
        }
        if (jp.a) menuUI.activateItemById(`rf-grid-${menuNav.shopGridIdx}`);
      }
      if (jp.b) handleMenuBack();
    }
  } else if (m === 'LEDGER') {
    handleLedgerNav(nav, jp);
  } else if (m === 'TROPHY_ROOM') {
    handleTrophyRoomNav(nav, jp);
  } else if (m === 'CALENDAR') {
    handleCalendarNav(nav, jp);
  } else if (m === 'GAZETTE') {
    handleGazetteNav(nav, jp);
  } else if (m === 'ONLINE_SINGLE_MENU') {
    if (jp.a || jp.start) {
      audio.playMenuSelect();
      promptOnlineSingleVehicle();
    } else if (jp.b) {
      handleMenuBack();
    }
  } else if (m === 'ONLINE_TOURNAMENT_MENU') {
    if (menuNav.onlineTournRow === 0) {
      if (nav.left || nav.right) {
        gameState.onlineTournTab = gameState.onlineTournTab === 'JOIN_ANY' ? 'CREATE_CUSTOM' : 'JOIN_ANY';
        audio.playMenuMove();
        if (gameState.onlineTournTab === 'JOIN_ANY') refreshOnlineOpenLobbies();
      } else if (nav.down || jp.a) {
        audio.playMenuSelect();
        menuNav.onlineTournRow = 1;
      }
    } else if (gameState.onlineTournTab === 'JOIN_ANY') {
      if (nav.up || nav.left) {
        menuNav.onlineTournRow = 0;
        audio.playMenuMove();
      } else if (jp.a) {
        audio.playMenuSelect();
        joinOnlineAnyTournament();
      }
    } else if (menuNav.onlineTournRow === 1) {
      const ci = Math.max(0, CUPS.findIndex((c) => c.id === gameState.selectedOnlineCupId));
      const moved = stepRow(ci, CUPS.length, nav, true);
      if (moved.leave === 'prev') {
        menuNav.onlineTournRow = 0;
        audio.playMenuMove();
      } else if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.onlineTournRow = 2;
      } else if (moved.idx !== ci) {
        gameState.selectedOnlineCupId = CUPS[moved.idx].id;
        audio.playMenuMove();
      }
    } else if (menuNav.onlineTournRow === 2) {
      const cli = Math.max(0, CUP_CLASS_LIST.findIndex((c) => c.id === gameState.selectedOnlineClassId));
      const moved = stepRow(cli, CUP_CLASS_LIST.length, nav, true);
      if (moved.leave === 'prev') {
        menuNav.onlineTournRow = 1;
        audio.playMenuMove();
      } else if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.onlineTournRow = 3;
      } else if (moved.idx !== cli) {
        gameState.selectedOnlineClassId = CUP_CLASS_LIST[moved.idx].id;
        audio.playMenuMove();
      }
    } else {
      if (nav.up || nav.left) {
        menuNav.onlineTournRow = 2;
        audio.playMenuMove();
      } else if (jp.a) {
        audio.playMenuSelect();
        promptOnlineTournamentVehicle(gameState.selectedOnlineCupId, gameState.selectedOnlineClassId);
      }
    }
    if (jp.start) {
      audio.playMenuSelect();
      if (gameState.onlineTournTab === 'JOIN_ANY') joinOnlineAnyTournament();
      else promptOnlineTournamentVehicle(gameState.selectedOnlineCupId, gameState.selectedOnlineClassId);
    } else if (jp.b) {
      handleMenuBack();
    }
  } else if (m === 'ONLINE_LOBBY') {
    if (jp.a) menuUI.activateItemById('online-lobby-back-btn');
    else if (jp.b) handleMenuBack();
  } else if (m === 'TIMETRIAL_MENU') {
    const lockedCupId = getLockedTTCupId();
    if (lockedCupId) {
      gameState.selectedTTCupId = lockedCupId;
      const cupMaps = getMapsByCup(lockedCupId);
      if (menuNav.ttRow === 0) {
        const moved = stepColumn(gameState.selectedTTMapIdx, cupMaps.length, nav);
        if (moved.leave === 'next' || jp.a) {
          audio.playMenuSelect();
          menuNav.ttRow = 1;
        } else if (moved.idx !== gameState.selectedTTMapIdx) {
          gameState.selectedTTMapIdx = moved.idx;
          audio.playMenuMove();
        }
      } else if (nav.up || nav.left) {
        menuNav.ttRow = 0;
        audio.playMenuMove();
      } else if (jp.a) {
        audio.playMenuSelect();
        promptTimeTrialVehicle();
      }
    } else if (menuNav.ttRow === 0) {
      const ci = Math.max(0, CUPS.findIndex((c) => c.id === gameState.selectedTTCupId));
      const moved = stepRow(ci, CUPS.length, nav, true);
      if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.ttRow = 1;
      } else if (moved.idx !== ci) {
        gameState.selectedTTCupId = CUPS[moved.idx].id;
        gameState.selectedTTMapIdx = 0;
        audio.playMenuMove();
      }
    } else if (menuNav.ttRow === 1) {
      const cupMaps = getMapsByCup(gameState.selectedTTCupId);
      const moved = stepColumn(gameState.selectedTTMapIdx, cupMaps.length, nav);
      if (moved.leave === 'prev') {
        menuNav.ttRow = 0;
        audio.playMenuMove();
      } else if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.ttRow = 2;
      } else if (moved.idx !== gameState.selectedTTMapIdx) {
        gameState.selectedTTMapIdx = moved.idx;
        audio.playMenuMove();
      }
    } else if (nav.up || nav.left) {
      menuNav.ttRow = 1;
      audio.playMenuMove();
    } else if (jp.a) {
      audio.playMenuSelect();
      promptTimeTrialVehicle();
    }
    if (jp.start) { audio.playMenuSelect(); promptTimeTrialVehicle(); }
    else if (jp.b) handleMenuBack();
  } else if (m === 'TOURNAMENT_MENU') {
    if (menuNav.tournRow === 0) {
      const ci = Math.max(0, CUPS.findIndex((c) => c.id === gameState.selectedTournCupId));
      const moved = stepRow(ci, CUPS.length, nav, true);
      if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.tournRow = 1;
      } else if (moved.idx !== ci) {
        gameState.selectedTournCupId = CUPS[moved.idx].id;
        audio.playMenuMove();
      }
    } else if (menuNav.tournRow === 1) {
      const cli = Math.max(0, CUP_CLASS_LIST.findIndex((c) => c.id === gameState.selectedTournClassId));
      const moved = stepRow(cli, CUP_CLASS_LIST.length, nav, true);
      if (moved.leave === 'prev') {
        menuNav.tournRow = 0;
        audio.playMenuMove();
      } else if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.tournRow = 2;
      } else if (moved.idx !== cli) {
        gameState.selectedTournClassId = CUP_CLASS_LIST[moved.idx].id;
        audio.playMenuMove();
      }
    } else if (nav.up || nav.left) {
      menuNav.tournRow = 1;
      audio.playMenuMove();
    } else if (jp.a) {
      audio.playMenuSelect();
      promptTournamentVehicle();
    }
    if (jp.start) { audio.playMenuSelect(); promptTournamentVehicle(); }
    else if (jp.b) handleMenuBack();
  } else if (m === 'CONTEST_MENU') {
    if (menuNav.contestRow === 0) {
      const ci = Math.max(0, CUPS.findIndex((c) => c.id === gameState.selectedContestCupId));
      const moved = stepRow(ci, CUPS.length, nav, true);
      if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.contestRow = 1;
      } else if (moved.idx !== ci) {
        gameState.selectedContestCupId = CUPS[moved.idx].id;
        audio.playMenuMove();
      }
    } else if (menuNav.contestRow === 1) {
      const cli = Math.max(0, CUP_CLASS_LIST.findIndex((c) => c.id === gameState.selectedContestClassId));
      const moved = stepRow(cli, CUP_CLASS_LIST.length, nav, true);
      if (moved.leave === 'prev') {
        menuNav.contestRow = 0;
        audio.playMenuMove();
      } else if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.contestRow = 2;
      } else if (moved.idx !== cli) {
        gameState.selectedContestClassId = CUP_CLASS_LIST[moved.idx].id;
        audio.playMenuMove();
      }
    } else if (nav.up || nav.left) {
      menuNav.contestRow = 1;
      audio.playMenuMove();
    } else if (jp.a) {
      audio.playMenuSelect();
      promptContestVehicle();
    }
    if (jp.start) { audio.playMenuSelect(); promptContestVehicle(); }
    else if (jp.b) handleMenuBack();
  } else if (m === 'RACING' || m === 'COUNTDOWN') {
    // Either player may pause; whoever pauses owns the pause menu.
    const p2Start = Boolean(gameState.player2Active && pad2 && pad2.connected && pad2.justPressed.start);
    if (jp.start) pauseRace(1);
    else if (p2Start) pauseRace(2);
  } else if (m === 'PAUSED') {
    // `pad` is the pause owner's pad (P2's when P2 paused).
    const items = getPauseItems();
    if (menuNav.pauseIdx >= items.length) menuNav.pauseIdx = 0;
    const nextPause = moveLinear(menuNav.pauseIdx, items.length, nav, true);
    if (nextPause !== menuNav.pauseIdx) {
      menuNav.pauseIdx = nextPause;
      audio.playMenuMove();
    }
    if (jp.start || jp.b) resumeRace();
    else if (jp.a) {
      const item = items[menuNav.pauseIdx];
      if (item && item.run) item.run();
    }
  } else if (m === 'FINISHED') {
    const count = getFinishBtnCount();
    const backups = (finishData && Array.isArray(finishData.backupBuildIndices))
      ? finishData.backupBuildIndices
      : [];
    const hasBackupChoice = backups.length > 1;
    if (!hasBackupChoice) menuNav.finishRow = 0;

    if (jp.start && finishData && finishData.onPrimary) {
      audio.playMenuSelect();
      finishData.onPrimary();
    } else if (jp.b) {
      handleMenuBack();
    } else if (menuNav.finishRow === 1 && hasBackupChoice) {
      const curPos = Math.max(0, backups.indexOf(finishData.selectedBackupIdx));
      const moved = stepRow(curPos, backups.length, nav, false);
      if (moved.leave === 'next' || jp.a) {
        audio.playMenuSelect();
        menuNav.finishRow = 0;
      } else if (moved.idx !== curPos) {
        finishData.selectedBackupIdx = backups[moved.idx];
        audio.playMenuMove();
      }
    } else if (hasBackupChoice && nav.up) {
      menuNav.finishRow = 1;
      audio.playMenuMove();
    } else {
      const axis = hasBackupChoice
        ? { left: nav.left, right: nav.right, up: false, down: false }
        : nav;
      const nextFinish = moveLinear(menuNav.finishIdx, count, axis, true);
      if (nextFinish !== menuNav.finishIdx) {
        menuNav.finishIdx = nextFinish;
        audio.playMenuMove();
      }
      if (jp.a) {
        menuUI.activateItemById(`finish-${menuNav.finishIdx % count}`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Keyboard Input Handling
// ---------------------------------------------------------------------------
let pendingShiftUp = false;
let pendingShiftDown = false;
let pendingToggle4wd = false;
let pendingOnlineShiftUp = false;
let pendingOnlineShiftDown = false;
let pendingOnlineToggle4wd = false;
let pendingP2ShiftUp = false;
let pendingP2ShiftDown = false;
let pendingP2Toggle4wd = false;
// The input pump and local prediction each consume their own copy of a tap (as for Player 1).
let pendingOnlineP2ShiftUp = false;
let pendingOnlineP2ShiftDown = false;
let pendingOnlineP2Toggle4wd = false;

window.addEventListener('keydown', (e) => {
  audio.unlock();
  const switchedDevice = lastInputDevice !== 'keyboard';
  lastInputDevice = 'keyboard';
  if (switchedDevice && settingsModal && settingsTab === 'controls') syncControlsTiltListening();
  syncMenuInputGate();

  if (gameState.mode === 'LOADING' || (gameState.mode === 'GATE' && !activeConfirm)) {
    if ((e.code === 'Enter' || e.code === 'Space') && e.repeat) return;
    if (gameState.mode === 'LOADING') {
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        activateBootButton();
      }
      return;
    }
    if (gateAuthOpen) {
      if (isMenuKeyBlocked(e.code)) {
        keys.add(e.code);
        menuInputGate.heldKeys.add(e.code);
        e.preventDefault();
        return;
      }
      if (e.code === 'Escape') {
        e.preventDefault();
        audio.playMenuBack();
        gateAuthOpen = false;
        return;
      }
      const gateNav = arrowNav(e);
      if (gateNav) {
        e.preventDefault();
        menuCursorLatched = true;
        moveGateAuthFocus(gateNav.left || gateNav.up ? -1 : 1);
        return;
      }
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        activateGateAuthFocus();
      }
      return;
    }
    if (e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      menuCursorLatched = true;
      openGateAuthModal();
    }
    return;
  }

  if (devConsole.isOpen) {
    if (!canUseDevConsole()) devConsole.close();
    else {
      e.preventDefault();
      devConsole.handleKeyDown(e);
      return;
    }
  }
  if (e.code === 'Backquote' && !e.repeat && canUseDevConsole() && !menuUI.editingBuildName) {
    e.preventDefault();
    keys.clear(); // release throttle/steer so the car coasts while typing
    devConsole.open();
    return;
  }

  if (menuUI.editingBuildName) {
    if (menuUI.handleTextKeyDown(e)) {
      e.preventDefault();
      return;
    }
  }

  if (settingsModal && settingsTab === 'controls' && controlsTestMode) {
    keys.add(e.code);
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab'].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === 'Escape') {
      audio.playMenuBack();
      controlsTestMode = false;
    }
    return;
  }

  // Player 2's turn (their pause / vehicle pick): the keyboard is Player 1's, so it waits.
  if (isP2Turn()) {
    keys.add(e.code);
    e.preventDefault();
    return;
  }

  // Menus ignore already-held keys and anything pressed during the open grace window.
  if (getActiveMenuSurface() && isMenuKeyBlocked(e.code)) {
    keys.add(e.code);
    menuInputGate.heldKeys.add(e.code);
    e.preventDefault();
    return;
  }

  const menuNavEvent = arrowNav(e);
  const menuActivate = (e.code === 'Enter' || e.code === 'Space') && !e.repeat;
  const menuDriving = gameState.mode === 'RACING' || gameState.mode === 'COUNTDOWN' || gameState.mode === 'LOADING' || (gameState.mode === 'GATE' && !activeConfirm);
  if (dialogueOpen()) {
    if (e.code === 'Enter' || e.code === 'Space' || e.code === 'Escape') {
      e.preventDefault();
      if (!e.repeat) advanceDialogue();
    } else {
      e.preventDefault();
    }
    return;
  }

  if (getPendingMorningReport()) {
    if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) advanceMorningModal();
    }
    return;
  }

  if (!menuDriving && !sponsorModal && (menuNavEvent || menuActivate)) {
    e.preventDefault();
    menuCursorLatched = true;
    if (settingsModal && settingsTab === 'controls') keys.add(e.code);
    handleGamepadMenuActions({
      p1: {
        connected: true,
        justPressed: {
          a: Boolean(menuActivate),
          b: false,
          x: false,
          y: false,
          lb: false,
          rb: false,
          lt: false,
          rt: false,
          shiftUp: false,
          shiftDown: false,
          start: false,
          select: false,
        },
        nav: menuNavEvent || { left: false, right: false, up: false, down: false },
        held: {},
        faceJustPressed: null,
      },
      p2: latestPads.p2,
      connectedCount: latestPads.connectedCount,
    });
    return;
  }

  if (settingsModal && e.code === 'Escape') {
    e.preventDefault();
    audio.playMenuBack();
    if (settingsTab === 'controls') mobileControlSettings = buildMobileSettingsPayload();
    closeSettingsModal();
    return;
  }

  if (activeConfirm) {
    if (e.code === 'Escape') { audio.playMenuBack(); closeConfirmModal(); return; }
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') { e.preventDefault(); moveConfirmFocus(-1); return; }
    if (e.code === 'ArrowRight' || e.code === 'KeyD') { e.preventDefault(); moveConfirmFocus(1); return; }
    if (e.code === 'Enter') {
      activateFocusedConfirm();
      return;
    }
    return;
  }

  if (sponsorModal) {
    if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      audio.playMenuSelect();
      ackSponsorModal();
      return;
    }
  }

  if (vehicleSelectModal) {
    if (e.code === 'Escape') { audio.playMenuBack(); closeVehicleSelectModal(); return; }
    const ids = getVehicleSelectFocusIds();
    if (e.code === 'ArrowUp' || e.code === 'KeyW') {
      e.preventDefault();
      if (ids.length > 0) {
        vehicleSelectIdx = (vehicleSelectIdx + ids.length - 1) % ids.length;
        audio.playMenuMove();
      }
      return;
    }
    if (e.code === 'ArrowDown' || e.code === 'KeyS') {
      e.preventDefault();
      if (ids.length > 0) {
        vehicleSelectIdx = (vehicleSelectIdx + 1) % ids.length;
        audio.playMenuMove();
      }
      return;
    }
    if (['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].includes(e.code)) {
      const numIdx = Number(e.code.slice(-1)) - 1;
      if (!vehicleSelectModal.errorText && numIdx < vehicleSelectModal.entries.length) {
        confirmVehicleSelect(numIdx);
      }
      return;
    }
    if (e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      const targetId = ids[Math.max(0, Math.min(ids.length - 1, vehicleSelectIdx))];
      if (targetId === 'veh-select-cancel') { audio.playMenuBack(); closeVehicleSelectModal(); }
      else if (targetId === 'veh-select-garage') goToGarageFromVehicleSelect();
      else if (targetId === 'veh-select-remove-p2') removePlayer2FromVehicleSelect();
      else if (targetId && targetId.startsWith('veh-select-')) {
        confirmVehicleSelect(Number(targetId.slice('veh-select-'.length)));
      }
      return;
    }
    return;
  }

  if (onlineModeModal) {
    if (e.code === 'Escape') { audio.playMenuBack(); closeOnlineModeModal(); return; }
    const opts = onlineModeModal.options || [];
    const len = opts.length;
    const cols = 2;
    if (len > 0) {
      const moveOnlineFocus = (nextIdx) => {
        let idx = ((nextIdx % len) + len) % len;
        for (let i = 0; i < len; i++) {
          if (!opts[idx]?.disabled) {
            if (idx !== onlineModeIdx) {
              onlineModeIdx = idx;
              audio.playMenuMove();
            }
            return;
          }
          idx = (idx + (nextIdx >= onlineModeIdx ? 1 : len - 1)) % len;
        }
      };
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
        e.preventDefault();
        moveOnlineFocus(onlineModeIdx - 1);
        return;
      }
      if (e.code === 'ArrowRight' || e.code === 'KeyD') {
        e.preventDefault();
        moveOnlineFocus(onlineModeIdx + 1);
        return;
      }
      if (e.code === 'ArrowUp' || e.code === 'KeyW') {
        e.preventDefault();
        moveOnlineFocus(onlineModeIdx - cols);
        return;
      }
      if (e.code === 'ArrowDown' || e.code === 'KeyS') {
        e.preventDefault();
        moveOnlineFocus(onlineModeIdx + cols);
        return;
      }
      if (['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(e.code)) {
        const numIdx = Number(e.code.slice(-1)) - 1;
        if (numIdx < len) confirmOnlineModeSelect(numIdx);
        return;
      }
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        confirmOnlineModeSelect(onlineModeIdx);
        return;
      }
    }
    return;
  }

  if (practiceCustomMapModal) {
    if (e.code === 'Escape') {
      audio.playMenuBack();
      closePracticeCustomMapModal({ reopenWeather: true });
      return;
    }
    const maps = practiceCustomMapModal.maps || [];
    const len = maps.length;
    if (len > 0 && !practiceCustomMapModal.loading && !practiceCustomMapModal.selecting) {
      if (e.code === 'ArrowUp' || e.code === 'KeyW') {
        e.preventDefault();
        practiceCustomMapIdx = (practiceCustomMapIdx + len - 1) % len;
        menuUI.ensureItemVisible(`practice-custom-map-${practiceCustomMapIdx}`);
        audio.playMenuMove();
        return;
      }
      if (e.code === 'ArrowDown' || e.code === 'KeyS') {
        e.preventDefault();
        practiceCustomMapIdx = (practiceCustomMapIdx + 1) % len;
        menuUI.ensureItemVisible(`practice-custom-map-${practiceCustomMapIdx}`);
        audio.playMenuMove();
        return;
      }
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        confirmPracticeCustomMapSelect(practiceCustomMapIdx);
        return;
      }
    }
    return;
  }

  if (practiceWeatherModal) {
    if (e.code === 'Escape') { audio.playMenuBack(); closePracticeWeatherModal(); return; }
    const opts = practiceWeatherModal.options || [];
    const len = opts.length;
    if (len > 0) {
      if (e.code === 'ArrowUp' || e.code === 'KeyW' || e.code === 'ArrowLeft' || e.code === 'KeyA') {
        e.preventDefault();
        practiceWeatherIdx = (practiceWeatherIdx + len - 1) % len;
        audio.playMenuMove();
        return;
      }
      if (e.code === 'ArrowDown' || e.code === 'KeyS' || e.code === 'ArrowRight' || e.code === 'KeyD') {
        e.preventDefault();
        practiceWeatherIdx = (practiceWeatherIdx + 1) % len;
        audio.playMenuMove();
        return;
      }
      if (['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(e.code)) {
        const numIdx = Number(e.code.slice(-1)) - 1;
        if (numIdx < len) confirmPracticeWeatherSelect(numIdx);
        return;
      }
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        confirmPracticeWeatherSelect(practiceWeatherIdx);
        return;
      }
    }
    return;
  }

  if (quizState) {
    if (e.code === 'Escape') { audio.playMenuBack(); closeSkillCheckQuiz(); return; }
    if (!quizState.done && ['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(e.code)) {
      handleQuizAnswer(Number(e.code.slice(-1)) - 1);
      return;
    }
    if (quizState.done && e.code === 'Enter') { audio.playMenuSelect(); closeSkillCheckQuiz(); return; }
    return;
  }

  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab'].includes(e.code)) {
    e.preventDefault();
  }
  const isNewPress = !keys.has(e.code);
  keys.add(e.code);

  const m = gameState.mode;
  if (m === 'RACING' || m === 'COUNTDOWN') {
    if (isNewPress && (e.code === 'KeyE' || e.code === 'BracketRight')) {
      pendingShiftUp = true;
      pendingOnlineShiftUp = true;
    } else if (isNewPress && (e.code === 'KeyQ' || e.code === 'BracketLeft')) {
      pendingShiftDown = true;
      pendingOnlineShiftDown = true;
    } else if (isNewPress && e.code === 'KeyF') {
      pendingToggle4wd = true;
      pendingOnlineToggle4wd = true;
    } else if (isNewPress && e.code === 'KeyH') {
      triggerLightOrHorn(gameState.player);
    }

    if (e.code === 'Escape' || e.code === 'KeyP') pauseRace();
    else if (isNewPress && gameState.sessionMode === 'ONLINE' && m === 'RACING') {
      onlineClient.flushInputNow();
    }
  } else if (m === 'PAUSED') {
    if (e.code === 'Escape' || e.code === 'KeyP') resumeRace();
    else if (e.code === 'KeyG' && gameState.sessionMode !== 'ONLINE') { audio.playMenuSelect(); openGarage('PAUSED'); }
  } else if (m === 'GARAGE' || m === 'FACEPLACE' || m === 'RAINFOREST' || m === 'LEDGER' || m === 'TROPHY_ROOM' || m === 'CALENDAR' || m === 'GAZETTE' || m === 'BUILD_MENU' || m === 'ONLINE_SINGLE_MENU' || m === 'ONLINE_TOURNAMENT_MENU' || m === 'ONLINE_LOBBY' || m === 'TIMETRIAL_MENU' || m === 'TOURNAMENT_MENU' || m === 'CONTEST_MENU' || m === 'DOCK' || m === 'GARAGE_HUB' || m === 'INN_HUB' || m === 'WORLD_STOP') {
    if (e.code === 'Escape') handleMenuBack();
  } else if (m === 'FINISHED') {
    const backups = (finishData && Array.isArray(finishData.backupBuildIndices))
      ? finishData.backupBuildIndices
      : [];
    if (backups.length > 1 && (e.code === 'ArrowLeft' || e.code === 'KeyA' || e.code === 'ArrowRight' || e.code === 'KeyD')) {
      const curPos = Math.max(0, backups.indexOf(finishData.selectedBackupIdx));
      const dir = (e.code === 'ArrowLeft' || e.code === 'KeyA') ? -1 : 1;
      const nextIdx = backups[(curPos + dir + backups.length) % backups.length];
      if (finishData.onSelectBackup) {
        finishData.onSelectBackup(nextIdx);
      } else {
        finishData.selectedBackupIdx = nextIdx;
        audio.playMenuMove();
      }
    } else if (e.code === 'Enter' && finishData && finishData.onPrimary) {
      audio.playMenuSelect();
      finishData.onPrimary();
    } else if (e.code === 'Escape') {
      handleMenuBack();
    }
  }
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (gameState.sessionMode === 'ONLINE' && gameState.mode === 'RACING') {
    onlineClient.flushInputNow();
  }
});

window.addEventListener('blur', () => {
  keys.clear();
  if (gameState.sessionMode === 'ONLINE' && gameState.mode === 'RACING') {
    onlineClient.flushInputNow();
  }
});

function careerUsesClockLighting() {
  const mode = gameState.sessionMode;
  return mode === 'WORLD' || mode === 'TIME_TRIAL' || mode === 'CONTEST' || mode === 'TOURNAMENT';
}

function currentMoonLighting() {
  const career = playerStore.getCareer();
  return {
    moonPhase: moonPhaseIndex(career),
    moonIllumination: moonIllumination(career),
    auroraOpacity: auroraOpacity(career),
  };
}

const stormFx = createStormFx();

function currentLightningFlash(nowSec) {
  const storming = gameState.weather === 'storm'
    && (gameState.mode === 'COUNTDOWN' || gameState.mode === 'RACING' || gameState.mode === 'FINISHED');
  return stepStormFx(stormFx, nowSec, storming, (peak) => audio.playThunder(peak));
}

function triggerLightOrHorn(racer) {
  if (!racer || racer.exploded) return;
  const career = playerStore.getCareer();
  const daylight = careerUsesClockLighting() ? daylightFactor(career) : null;
  const wm = blendDaylight(
    getWeatherMode(gameState.weather, gameState.isRain),
    daylight,
    moonIllumination(career)
  );
  if (!wm.headlights) {
    triggerHorn(racer);
  } else {
    toggleHeadlights(racer);
  }
}

function toggleHeadlights(racer) {
  if (!racer || racer.exploded) return;
  racer.headlightsOn = racer.headlightsOn === false ? true : false;
  audio.playHeadlightClick(racer.headlightsOn);
}

function triggerHorn(racer) {
  if (!racer || racer.exploded) return;
  const res = runCosmeticHook(racer, 'onAudioEffect', { racer, audio }, { kind: 'horn', handled: false });
  if (res && res.handled) return;
  if (getRacerCapability(racer, 'customHorn') === 'la_cucaracha' || racer.hasCucarachaHorn || (racer.spec && racer.spec.hasCucarachaHorn)) {
    audio.playLaCucarachaHorn();
  } else {
    audio.playHorn();
  }
}

function mergeMobileContinuous(base) {
  const m = mobileInput.getContinuous();
  const throttle = Math.max(base.throttle, m.throttle || 0);
  const brake = Math.max(base.brake, m.brake || 0);
  const steer = Math.abs(m.steer || 0) > Math.abs(base.steer) ? m.steer : base.steer;
  const drift = Boolean(base.drift || m.drift);
  const boost = Boolean(base.boost || m.boost);
  return { ...base, throttle, brake, steer, drift, boost };
}

function readOnlineInput() {
  if (gameState.mode !== 'RACING' || !isLiveVisualPhase(onlineClient.latestPhase)) {
    pendingOnlineShiftUp = false;
    pendingOnlineShiftDown = false;
    pendingOnlineToggle4wd = false;
    return { throttle: 0, brake: 0, reverse: false, steer: 0, lean: 0, drift: false, boost: false, shiftUp: false, shiftDown: false, toggle4wd: false };
  }
  const kbThrottle = (keys.has('KeyW') || keys.has('ArrowUp')) ? 1 : 0;
  const kbBrake = (keys.has('KeyS') || keys.has('ArrowDown')) ? 1 : 0;
  const kbReverse = keys.has('KeyQ') || keys.has('BracketLeft') || (keys.has('KeyS') && keys.has('ArrowDown'));
  let kbSteer = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) kbSteer -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) kbSteer += 1;

  const kbDrift = keys.has('ShiftLeft') || keys.has('ShiftRight');
  const kbBoost = keys.has('Space');

  const pad = latestPad;
  let throttle = Math.max(kbThrottle, pad.throttle);
  let brake = Math.max(kbBrake, pad.brake);
  const reverse = Boolean(kbReverse || pad.reverseHeld);
  let steer = Math.abs(pad.steer) > Math.abs(kbSteer) ? pad.steer : kbSteer;
  let drift = kbDrift || pad.drift;
  let boost = kbBoost || pad.boost;

  ({ throttle, brake, steer, drift, boost } = mergeMobileContinuous({
    throttle, brake, steer, drift, boost,
  }));

  const shiftUp = pendingOnlineShiftUp;
  const shiftDown = pendingOnlineShiftDown;
  const toggle4wd = pendingOnlineToggle4wd;
  pendingOnlineShiftUp = false;
  pendingOnlineShiftDown = false;
  pendingOnlineToggle4wd = false;

  return { throttle, brake, reverse, steer, lean: 0, drift, boost, shiftUp, shiftDown, toggle4wd };
}

function readPlayerInput() {
  const kbThrottle = (keys.has('KeyW') || keys.has('ArrowUp')) ? 1 : 0;
  const kbBrake = (keys.has('KeyS') || keys.has('ArrowDown')) ? 1 : 0;
  const kbReverse = keys.has('KeyQ') || keys.has('BracketLeft') || (keys.has('KeyS') && keys.has('ArrowDown'));
  let kbSteer = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) kbSteer -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) kbSteer += 1;

  const kbDrift = keys.has('ShiftLeft') || keys.has('ShiftRight');
  const kbBoost = keys.has('Space');

  const pad = latestPad;
  let throttle = Math.max(kbThrottle, pad.throttle);
  let brake = Math.max(kbBrake, pad.brake);
  const reverse = Boolean(kbReverse || pad.reverseHeld);
  let steer = Math.abs(pad.steer) > Math.abs(kbSteer) ? pad.steer : kbSteer;
  let drift = kbDrift || pad.drift;
  let boost = kbBoost || pad.boost;

  ({ throttle, brake, steer, drift, boost } = mergeMobileContinuous({
    throttle, brake, steer, drift, boost,
  }));

  const shiftUp = pendingShiftUp;
  const shiftDown = pendingShiftDown;
  const toggle4wd = pendingToggle4wd;
  pendingShiftUp = false;
  pendingShiftDown = false;
  pendingToggle4wd = false;

  return { throttle, brake, reverse, steer, lean: 0, drift, boost, shiftUp, shiftDown, toggle4wd };
}

/** Player 2's input for the live race server. */
function readOnlinePlayer2Input() {
  const pad = latestPad2;
  const input = {
    throttle: pad.throttle,
    brake: pad.brake,
    reverse: Boolean(pad.reverseHeld),
    steer: pad.steer,
    lean: 0,
    drift: pad.drift,
    boost: pad.boost,
    shiftUp: pendingOnlineP2ShiftUp,
    shiftDown: pendingOnlineP2ShiftDown,
    toggle4wd: pendingOnlineP2Toggle4wd,
  };
  pendingOnlineP2ShiftUp = false;
  pendingOnlineP2ShiftDown = false;
  pendingOnlineP2Toggle4wd = false;
  return input;
}

function readPlayer2Input() {
  const pad = latestPad2;
  const shiftUp = pendingP2ShiftUp;
  const shiftDown = pendingP2ShiftDown;
  const toggle4wd = pendingP2Toggle4wd;
  pendingP2ShiftUp = false;
  pendingP2ShiftDown = false;
  pendingP2Toggle4wd = false;

  return {
    throttle: pad.throttle,
    brake: pad.brake,
    reverse: Boolean(pad.reverseHeld),
    steer: pad.steer,
    lean: 0,
    drift: pad.drift,
    boost: pad.boost,
    shiftUp,
    shiftDown,
    toggle4wd,
  };
}

// ---------------------------------------------------------------------------
// Simulation, Camera & Main Loop
// ---------------------------------------------------------------------------
function formatCareerTime(career) {
  return formatHour(career?.hour, career?.minute);
}

/** Sets racer.wrongWayAlert (HUD warning + voiceline) once wrongWay has held for the full delay. */
function updateWrongWayAlert(racer, dt) {
  if (!racer || gameState.mode === 'PAUSED') return;
  const active = racer.wrongWay && gameState.mode === 'RACING';
  racer.wrongWayTimer = active ? (racer.wrongWayTimer || 0) + dt : 0;
  racer.wrongWayAlert = racer.wrongWayTimer >= WRONG_WAY_DELAY_SEC;
}

function updateRankings() {
  const sorted = [...gameState.racers].sort((a, b) => b.totalProgress - a.totalProgress);
  sorted.forEach((r, idx) => { r.rank = idx + 1; });
  return sorted;
}

// Speed surge: sudden acceleration pushes the camera back (car pulls away), hard braking pulls it
// in (camera nearly rear-ends the car); the offset eases back to zero once speed levels out.
function updateCameraSurge(cam, p, dt) {
  const fwd = (p.vx || 0) * Math.cos(p.heading) + (p.vy || 0) * Math.sin(p.heading);
  const signedSpeed = (p.speed || 0) * (fwd < 0 ? -1 : 1);
  if (cam.surgePrevSpeed === undefined || !(dt > 0)) {
    cam.surgePrevSpeed = signedSpeed;
    cam.surgeAccel = cam.surgeAccel || 0;
    cam.surgeOffset = cam.surgeOffset || 0;
    return;
  }
  const clampA = MODE7.camSurgeAccelClamp;
  const rawAccel = Math.max(-clampA, Math.min(clampA, (signedSpeed - cam.surgePrevSpeed) / dt));
  cam.surgePrevSpeed = signedSpeed;
  cam.surgeAccel += (rawAccel - cam.surgeAccel) * Math.min(1, MODE7.camSurgeAccelSmooth * dt);

  let target = 0;
  if (!p.exploded) {
    target = cam.surgeAccel > 0
      ? Math.min(MODE7.camSurgeMaxBack, cam.surgeAccel * MODE7.camSurgeAccelGain)
      : Math.max(-MODE7.camSurgeMaxForward, cam.surgeAccel * MODE7.camSurgeBrakeGain);
  }
  cam.surgeOffset += (target - cam.surgeOffset) * Math.min(1, MODE7.camSurgeEase * dt);
}

// Turn yaw/roll: on sharp turns the view swings into the corner (car slides toward the outside of
// the frame) and the camera banks toward the inside. Driven by the racer's smoothed yaw rate.
// Positive yaw rate = clockwise on the map = right turn; positive roll = banked right.
function updateCameraTurn(cam, p, dt) {
  const heading = p.heading;
  if (!Number.isFinite(cam.turnPrevHeading) || !(dt > 0)) {
    cam.turnPrevHeading = heading;
    cam.turnRate = cam.turnRate || 0;
    cam.turnYaw = cam.turnYaw || 0;
    cam.roll = cam.roll || 0;
    return;
  }
  let d = heading - cam.turnPrevHeading;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  cam.turnPrevHeading = heading;

  const rateClamp = MODE7.camTurnRateClamp;
  const rawRate = Math.max(-rateClamp, Math.min(rateClamp, d / dt));
  cam.turnRate += (rawRate - cam.turnRate) * Math.min(1, MODE7.camTurnRateSmooth * dt);

  let yawTarget = 0;
  let rollTarget = 0;
  if (!p.exploded) {
    const speedFactor = Math.min(1, Math.abs(p.speed || 0) / MODE7.camTurnFullSpeed);
    const turn = Math.sign(cam.turnRate) * Math.max(0, Math.abs(cam.turnRate) - MODE7.camTurnDeadzone) * speedFactor;
    yawTarget = Math.max(-MODE7.camTurnYawMax, Math.min(MODE7.camTurnYawMax, turn * MODE7.camTurnYawGain));
    rollTarget = Math.max(-MODE7.camTurnRollMax, Math.min(MODE7.camTurnRollMax, turn * MODE7.camTurnRollGain));
  }
  const ease = Math.min(1, MODE7.camTurnEase * dt);
  cam.turnYaw += (yawTarget - cam.turnYaw) * ease;
  cam.roll += (rollTarget - cam.roll) * ease;
}

function updateCameraForRacer(cam, p, dt) {
  if (!p) return;

  // followAngle = chase orbit direction (lags heading); cam.angle = view direction (orbit + turn yaw).
  if (!Number.isFinite(cam.followAngle)) cam.followAngle = cam.angle;
  let diff = p.heading - cam.followAngle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  cam.followAngle += diff * Math.min(1, 9.5 * dt);
  if (cameraEffectsEnabled) {
    updateCameraTurn(cam, p, dt);
    updateCameraSurge(cam, p, dt);
  } else {
    // Classic camera: no roll / turn yaw / surge. Clearing the "prev" samples makes a later
    // re-enable start fresh instead of reacting to the speed/heading change while it was off.
    cam.turnYaw = 0;
    cam.roll = 0;
    cam.turnRate = 0;
    cam.turnPrevHeading = undefined;
    cam.surgeOffset = 0;
    cam.surgeAccel = 0;
    cam.surgePrevSpeed = undefined;
  }
  cam.angle = cam.followAngle + (cam.turnYaw || 0);

  cam.playerNum = p.playerNum || 1;
  const targetTilt = Math.max(-0.55, Math.min(0.55, (p.visualYaw || 0) * 0.65 + diff * 0.85));
  cam.speedLineTilt = (cam.speedLineTilt || 0) + (targetTilt - (cam.speedLineTilt || 0)) * Math.min(1, 10 * dt);

  const isBoosting = p.boostTimer > 0 || p.manualBoosting;
  const targetFocal = isBoosting ? MODE7.focalLength * 0.90 : MODE7.focalLength;
  cam.focalLength += (targetFocal - cam.focalLength) * Math.min(1, 7 * dt);

  const backDist = MODE7.camBackDist + trailerCameraExtra(p) + (isBoosting ? 2.5 : 0) + (cam.surgeOffset || 0);
  cam.x = p.x - Math.cos(cam.followAngle) * backDist;
  cam.y = p.y - Math.sin(cam.followAngle) * backDist;

  const camGroundZ = gameState.track.getHeightAt(cam.x, cam.y);
  const targetCamZ = Math.max(camGroundZ + 8, p.z + MODE7.camHeight + (p.airborne ? 3 : 0));
  cam.z += (targetCamZ - cam.z) * Math.min(1, 10 * dt);

  const targetPitchY = p.airborne ? Math.max(-14, Math.min(16, -p.vz * 0.25)) : 0;
  cam.pitchY += (targetPitchY - cam.pitchY) * Math.min(1, 6 * dt);

  if (p.rumble <= 0.05) {
    cam.rumbleY = 0;
  } else {
    const isHeavyHit = p.rumble >= 2.5;
    const shakeAmplitude = isHeavyHit ? 2.4 : 1.05;
    cam.rumbleY = (Math.random() - 0.5) * p.rumble * shakeAmplitude;
  }
}

function updateCamera(dt) {
  updateCameraForRacer(gameState.camera, gameState.player, dt);
  if (gameState.player2Active && gameState.player2) {
    updateCameraForRacer(gameState.camera2, gameState.player2, dt);
  }
}

function doodadDriveActive() {
  const mode = gameState.mode;
  return mode === 'COUNTDOWN' || mode === 'RACING' || mode === 'FINISHED';
}

function stepMapDoodads(dt) {
  if (!doodadDriveActive() || !gameState.track || !gameState.currentMap) return;
  const rt = gameState.doodadRuntime || (gameState.doodadRuntime = createDoodadRuntime());
  const countedRace = gameState.sessionMode !== 'WORLD';
  stepDoodadRuntime(rt, {
    mapDef: gameState.currentMap,
    racers: gameState.racers,
    players: { p1: gameState.player, p2: gameState.player2Active ? gameState.player2 : null },
    raceTime: gameState.raceTime,
    countedRace,
    terrainHeightAt: (x, y) => gameState.track.getTerrainHeightAt(x, y),
    camera: gameState.camera,
    camera2: gameState.camera2,
  });
  stepCinematicCameras(rt, dt);
  applyLampRuntime(gameState.track.lightPosts, gameState.currentMap, rt);
  const weather = takePendingWeather(rt);
  if (weather && liveWeatherCanChange()) {
    applyLiveWeather(weather);
  }
}

function downloadGameSnapshot(cameraId) {
  if (!canvas || typeof canvas.toBlob !== 'function') return;
  const mapId = (gameState.currentMap && gameState.currentMap.id) || 'map';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${mapId}-${cameraId || 'camera'}-${stamp}.png`;
  try {
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }, 'image/png');
  } catch {
    // Disk write is not available in this host.
  }
}

function flushDoodadSnapshots() {
  const shots = takePendingSnapshots(gameState.doodadRuntime);
  for (const shot of shots) downloadGameSnapshot(shot.cameraId);
}

function isRacerDone(r) {
  return Boolean(r && (r.finished || r.exploded));
}

function updateDnfAnnouncements(dt) {
  const list = gameState.dnfAnnouncements;
  for (let i = list.length - 1; i >= 0; i--) {
    list[i].timer -= dt;
    if (list[i].timer <= 0) {
      list.splice(i, 1);
    }
  }
  for (const r of gameState.racers) {
    const isDisconnected = Boolean(r.disconnected || r.dnfReason === DNF_REASONS.QUIT);
    if (!r.exploded && !isDisconnected) {
      r._dnfAnnounced = false;
      continue;
    }
    if (!r._dnfAnnounced) {
      r._dnfAnnounced = true;
      const label = String(r.displayName || r.name || 'RACER').trim().toUpperCase();
      const text = isDisconnected
        ? `${label} LEFT THE RACE`
        : `${label} DNF (${getDnfShortLabel(r.dnfReason)})`;
      list.unshift({
        name: label,
        text,
        timer: 3.5,
        maxTimer: 3.5,
      });
      if (list.length > 4) list.length = 4;
    }
  }
}

function pushPartBreakAlert(playerNum, ev) {
  if (!ev) return;
  const list = playerNum === 2 ? gameState.p2PartBreakAlerts : gameState.partBreakAlerts;
  const partLabel = String(ev.partName || ev.partId || ev.slotKey || 'PART').toUpperCase();
  const detail = String(ev.detail || 'PART BROKEN').toUpperCase();
  list.unshift({
    title: `${ev.repaired ? 'REPAIRED' : 'BROKEN'}: ${partLabel}`,
    detail,
    good: Boolean(ev.repaired),
    timer: 4.2,
    maxTimer: 4.2,
  });
  if (list.length > 3) list.length = 3;
  if (ev.repaired) {
    audio.playMenuSuccess();
    // The results screen starts from this list until the server's verdict arrives.
    if (activeRaceSession && Array.isArray(activeRaceSession.brokenParts)) {
      activeRaceSession.brokenParts = activeRaceSession.brokenParts.filter((bp) => bp.uid !== ev.uid);
    }
    return;
  }
  const pan = gameState.player2Active ? (playerNum === 2 ? 0.35 : -0.35) : 0;
  audio.playPartBreak(pan, playerNum === 2 ? 'p2' : 'p1', Boolean(ev.causedDead));
}

function updatePartBreakAlerts(dt) {
  for (const list of [gameState.partBreakAlerts, gameState.p2PartBreakAlerts]) {
    for (let i = list.length - 1; i >= 0; i--) {
      list[i].timer -= dt;
      if (list[i].timer <= 0) list.splice(i, 1);
    }
  }
  const p1 = gameState.player;
  if (p1 && Array.isArray(p1.brokenEvents) && p1.brokenEvents.length > 0) {
    const events = p1.brokenEvents.splice(0, p1.brokenEvents.length);
    for (const ev of events) {
      pushPartBreakAlert(1, ev);
      if (ev.uid && !ev.repaired) {
        maybeCommitSinglePartBreak(ev.uid);
        if (gameState.sessionMode === 'WORLD') {
          syncWorldBrokenUidToStore(ev.uid);
          careerReportDirty = true;
          // Every part broken inside the 1024px fence is free-repaired by the blue tow.
          if (isInTimeStop(p1.x, p1.y)) {
            if (!gameState.worldFenceBrokenUids) gameState.worldFenceBrokenUids = new Set();
            gameState.worldFenceBrokenUids.add(ev.uid);
          }
        }
      }
    }
  }
  const p2 = gameState.player2Active ? gameState.player2 : null;
  if (p2 && Array.isArray(p2.brokenEvents) && p2.brokenEvents.length > 0) {
    const events = p2.brokenEvents.splice(0, p2.brokenEvents.length);
    for (const ev of events) {
      pushPartBreakAlert(2, ev);
      if (ev.repaired) continue;
      if (ev.uid) maybeCommitSinglePartBreak(ev.uid);
      if (ev.uid && gameState.sessionMode === 'WORLD') {
        syncWorldBrokenUidToStore(ev.uid, worldDriveP2Build);
        careerReportDirty = true;
        if (isInTimeStop(p2.x, p2.y)) {
          if (!gameState.worldFenceBrokenUids) gameState.worldFenceBrokenUids = new Set();
          gameState.worldFenceBrokenUids.add(ev.uid);
        }
      }
    }
  }
  // Clear AI brokenEvents so queues don't grow unbounded
  for (const r of gameState.racers) {
    if (r !== p1 && r !== p2 && Array.isArray(r.brokenEvents) && r.brokenEvents.length > 0) {
      r.brokenEvents.length = 0;
    }
  }
}

function stepSimulation(dt) {
  if (gameState.mode === 'GARAGE') {
    garage.tick(dt);
    updateCamera(dt);
    return;
  }

  if (
    gameState.mode === 'LOADING' ||
    gameState.mode === 'GATE' ||
    gameState.mode === 'TITLE' ||
    gameState.mode === 'GARAGE_HUB' ||
    gameState.mode === 'INN_HUB' ||
    gameState.mode === 'DOCK' ||
    gameState.mode === 'WORLD_STOP' ||
    gameState.mode === 'BUILD_MENU' ||
    gameState.mode === 'ONLINE_SINGLE_MENU' ||
    gameState.mode === 'ONLINE_TOURNAMENT_MENU' ||
    gameState.mode === 'ONLINE_LOBBY' ||
    gameState.mode === 'FACEPLACE' ||
    gameState.mode === 'RAINFOREST' ||
    gameState.mode === 'LEDGER' ||
    gameState.mode === 'TROPHY_ROOM' ||
    gameState.mode === 'CALENDAR' ||
    gameState.mode === 'GAZETTE' ||
    gameState.mode === 'TIMETRIAL_MENU' ||
    gameState.mode === 'TOURNAMENT_MENU' ||
    gameState.mode === 'CONTEST_MENU'
  ) {
    updateCamera(dt);
    return;
  }

  // Server-authoritative Online simulation (fixed-step local prediction + boulder/particle/camera)
  // Snapshot reconciliation, visual error decay, and remote interpolation run once per render frame in loop().
  if (
    (gameState.sessionMode === 'ONLINE' || (activeRaceSession && activeRaceSession.liveAuthority)) &&
    (gameState.mode === 'COUNTDOWN' ||
      gameState.mode === 'RACING' ||
      gameState.mode === 'PAUSED' ||
      gameState.mode === 'FINISHED')
  ) {
    gameState.onlinePingMs = onlineClient.rttMs;
    gameState.onlineFinishGraceTimer = onlineClient.latestFinishGraceTimer;
    gameState.onlineAuthFinished = onlineClient.authFinished;
    gameState.raceJudgesReview = liveCareerJudgesReviewPending();
    gameState.countdownTimer = onlineClient.latestCountdownTimer;
    if (isLiveVisualPhase(onlineClient.latestPhase)) {
      gameState.raceTime = Math.max(onlineClient.latestRaceTime, gameState.raceTime + dt);
      if (Math.abs(gameState.raceTime - onlineClient.latestRaceTime) > 0.25) {
        gameState.raceTime = onlineClient.latestRaceTime;
      }
    } else {
      gameState.raceTime = onlineClient.latestRaceTime;
    }

    if (onlineClient.latestPhase === 'RACING' || onlineClient.latestPhase === 'FINISHING') {
      if (gameState.mode === 'COUNTDOWN') {
        gameState.mode = 'RACING';
      } else if (gameState.mode === 'PAUSED') {
        pausedFromMode = 'RACING';
      }
    }

    if (activeRaceSession && activeRaceSession.liveAuthority) {
      const neutralInput = { throttle: 0, brake: 0, steer: 0, lean: 0, drift: false, boost: false, shiftUp: false, shiftDown: false, toggle4wd: false };
      const latestSnapshot = onlineClient.snapshots[onlineClient.snapshots.length - 1];
      const p1Auth = latestSnapshot && latestSnapshot.byId.get('P1');
      const p1AuthDone = Boolean(p1Auth && (p1Auth.finished || p1Auth.exploded));
      const p1Input = gameState.mode === 'RACING' && isLiveVisualPhase(onlineClient.latestPhase)
        ? readPlayerInput()
        : neutralInput;
      onlineClient.stepLocalPrediction(
        gameState.player,
        p1Input,
        gameState.track,
        dt,
        gameState.raceTime,
        gameState.particles,
        gameState.totalLaps,
        gameState.racers,
        gameState.boulders,
        p1AuthDone,
        'P1'
      );
      if (gameState.player2Active && gameState.player2) {
        const p2Input = gameState.mode === 'RACING' && isLiveVisualPhase(onlineClient.latestPhase)
          ? readPlayer2Input()
          : neutralInput;
        let p2AuthDone = false;
        if (latestSnapshot) {
          const p2Auth = latestSnapshot.byId.get('P2');
          p2AuthDone = Boolean(p2Auth && (p2Auth.finished || p2Auth.exploded));
        }
        onlineClient.stepLocalPrediction(
          gameState.player2,
          p2Input,
          gameState.track,
          dt,
          gameState.raceTime,
          gameState.particles,
          gameState.totalLaps,
          gameState.racers,
          gameState.boulders,
          p2AuthDone,
          'P2'
        );
      }
    } else if (gameState.player) {
      if (gameState.player.exploded || gameState.player.finished) {
        gameState.player.controllerRumble = 0;
      }
      if (gameState.player.rumble > 0) {
        gameState.player.rumble *= Math.exp(-(gameState.player.exploded ? 3.5 : 4.5) * dt);
        if (gameState.player.rumble < 0.01) gameState.player.rumble = 0;
      }
    }

    onlineClient.applyBoulderSync(gameState.boulders, dt, gameState.track, gameState.particles);
    updateParticles(gameState.particles, dt);
    updateDnfAnnouncements(dt);
    updatePartBreakAlerts(dt);
    updateCamera(dt);
    return;
  }

  if (gameState.mode === 'PAUSED') return;

  if (gameState.mode === 'COUNTDOWN') {
    gameState.countdownTimer -= dt;
    if (gameState.countdownTimer <= -0.45) gameState.mode = 'RACING';
    updateCamera(dt);
    return;
  }

  if (gameState.mode === 'RACING' || gameState.mode === 'FINISHED') {
    const isRacing = gameState.mode === 'RACING';
    let p1NormInput = null;
    let p2NormInput = null;

    if (isRacing && gameState.player && !gameState.player.finished) {
      p1NormInput = normalizeRaceInput(readPlayerInput());
      if (activeRaceSession) recordRaceInputFrame(activeRaceSession.p1InputsRLE, p1NormInput);
    }
    if (isRacing && gameState.player2Active && gameState.player2 && !gameState.player2.finished) {
      p2NormInput = normalizeRaceInput(readPlayer2Input());
      if (activeRaceSession) recordRaceInputFrame(activeRaceSession.p2InputsRLE, p2NormInput);
    }

    let sorted;
    let allHumansDone;
    if (gameState.simState) {
      const stepRes = stepRaceSimulation(gameState.simState, {
        p1Input: p1NormInput,
        p2Input: p2NormInput,
        isRacing,
        particles: gameState.particles,
        collectCollisionEvents: isRacing,
      });
      gameState.raceTime = gameState.simState.raceTime;
      sorted = stepRes.sorted;
      allHumansDone = stepRes.allHumansDone;

      if (stepRes.collisionEvents && stepRes.collisionEvents.length > 0) {
        const p1 = gameState.player;
        const p2 = gameState.player2Active ? gameState.player2 : null;
        for (let i = 0; i < stepRes.collisionEvents.length; i++) {
          const { a, b, dmgA, dmgB } = stepRes.collisionEvents[i];
          const aIsP1 = a === p1;
          const bIsP1 = b === p1;
          const aIsP2 = Boolean(p2 && a === p2);
          const bIsP2 = Boolean(p2 && b === p2);
          const aIsHuman = aIsP1 || aIsP2;
          const bIsHuman = bIsP1 || bIsP2;
          if (aIsHuman === bIsHuman) continue;

          const rival = aIsHuman ? b : a;
          const playerDmg = aIsHuman ? dmgA : dmgB;
          const rivalDmg = aIsHuman ? dmgB : dmgA;
          const target = (aIsP2 || bIsP2) ? 'p2' : 'p1';
          const pan = p2 ? (target === 'p2' ? 0.35 : -0.35) : 0;

          if (gameState.sessionMode !== 'WORLD') {
            if (rivalDmg > playerDmg) {
              audio.triggerRivalRadio('you_hit_them', rival, pan, target);
            } else if (playerDmg > rivalDmg) {
              audio.triggerRivalRadio('they_hit_you', rival, pan, target);
            }
          }
        }
      }

      if (isRacing && typeof window !== 'undefined' && window.__FULLSEND_DEBUG__ && window.__FULLSEND_DEBUG__.captureTrace && window.__FULLSEND_DEBUG__.trace) {
        window.__FULLSEND_DEBUG__.trace.tickHashes.push(hashSimulationState(gameState.simState));
      }
    } else {
      if (isRacing) gameState.raceTime += dt;
      let leadHuman = gameState.player;
      if (
        gameState.player2Active &&
        gameState.player2 &&
        !gameState.player2.finished &&
        (gameState.player.finished || gameState.player2.totalProgress > gameState.player.totalProgress)
      ) {
        leadHuman = gameState.player2;
      }
      stepWorld(gameState, (r) => {
        if (r.playerNum === 1 && isRacing && !r.finished) return p1NormInput;
        if (r.playerNum === 2 && isRacing && !r.finished) return p2NormInput;
        return computeAIInput(r, gameState.track, gameState.racers, leadHuman, dt, gameState.totalLaps, gameState.boulders);
      }, {
        dt,
        particles: gameState.particles,
        countLaps: gameState.sessionMode !== 'PRACTICE',
      });
      sorted = updateRankings();
      allHumansDone = gameState.player2Active && gameState.player2
        ? (simIsRacerDone(gameState.player) && simIsRacerDone(gameState.player2))
        : simIsRacerDone(gameState.player);
    }

    if (isRacing) {
      maybeTriggerImmediateWreckBreakage();
    }
    if (isRacing && activeRaceSession) {
      recordRaceCheckpoint(activeRaceSession, gameState.racers);
    }
    updateParticles(gameState.particles, dt);
    updateDnfAnnouncements(dt);
    updatePartBreakAlerts(dt);
    updateCamera(dt);
    tickEndlessStreaming();

    if (isRacing && gameState.sessionMode === 'WORLD') {
      const p = worldLeadRacer();
      if (p && p.exploded) {
        // Nobody can drive on. Tow home is always manual (pause → TOW HOME). Never auto-return to garage.
        pauseRace();
        return;
      }
      if (p) {
        if (worldLeadNum !== p.playerNum) {
          // The other player took over: a stop they are already parked in must be left first.
          worldLeadNum = p.playerNum;
          const here = findPoiAt(p.x, p.y, gameState.worldPois);
          worldPoiLatch = here ? here.id : null;
        }
        const inTown = isInTimeStop(p.x, p.y);
        // Fence breaks stay on the list for the whole drive; leaving the fence does not forget them.
        const poi = findPoiAt(p.x, p.y, gameState.worldPois);
        const frozen = inTown || Boolean(poi);
        if (!poi) {
          // Re-entry allowed only after leaving the POI circle entirely.
          worldPoiLatch = null;
        }
        if (!frozen && !dialogueOpen()) {
          // 1 real second = GAME_MINUTES_PER_REAL_SECOND in-game minutes.
          worldClockAcc += dt * devWorldTimeScale;
        } else if (poi && worldPoiLatch !== poi.id) {
          const mph = Math.abs(Number(p.speed) || 0) * SPEED_TO_MPH;
          // Shops, jobs and tracks are Player 1's; Player 2 alone can only bring the drive home.
          if (mph < WORLD_POI_ENTER_MPH && (p.playerNum === 1 || poi.kind === 'garage')) {
            openWorldStop(poi);
          }
        }
      }
      gameState.worldClock = formatCareerClock(playerStore.getCareer());
      gameState.worldTime = formatCareerTime(playerStore.getCareer());
      // Persist/display every completed in-game minute.
      if (worldClockAcc >= 1) flushWorldClock();
      flushTicketVisits(dt);
    } else if (isRacing && allHumansDone && !(activeRaceSession && activeRaceSession.liveAuthority)) {
      if (typeof window !== 'undefined' && window.__FULLSEND_DEBUG__ && window.__FULLSEND_DEBUG__.captureTrace && window.__FULLSEND_DEBUG__.trace && gameState.simState) {
        window.__FULLSEND_DEBUG__.trace.finalSnapshot = snapshotSimulationState(gameState.simState);
      }
      gameState.mode = 'FINISHED';
      syncUICanvasVisibility();
      showFinishScreen(sorted);
    }
  }
}

function buildRaceStatusData() {
  const isOnline = gameState.sessionMode === 'ONLINE';
  const locked = isOnlinePostFinishLocked();
  const localId = isOnline ? onlineClient.yourRacerId : (gameState.player ? gameState.player.id : null);
  const activeBuild = playerStore.getActiveBuild();
  const buildName = activeBuild ? activeBuild.name : 'CUSTOM RIG';

  const colorById = new Map();
  const bodyById = new Map();
  for (const [key, r] of racerLookup(gameState.racers)) {
    colorById.set(key, r.color || [180, 200, 230]);
    bodyById.set(key, r.body || 'suv');
  }

  const sortedRacers = rankedRacers(gameState.racers);

  const racers = sortedRacers.map((r, idx) => {
    let displayName;
    let mapTag = '';
    let rowClass = '';
    const isMeOnline = isOnline && (r.id === localId || Boolean(r.isLocalPlayer));
    const isDisconnected = isOnline && !isMeOnline && Boolean(r.disconnected || r.dnfReason === DNF_REASONS.QUIT);
    if (isOnline) {
      const baseName = r.displayName || r.buildName || r.name || 'RACER';
      displayName = isMeOnline ? `${baseName} (YOU)` : (r.isHuman ? baseName : `${baseName} [BOT]`);
      mapTag = isMeOnline ? 'YOU' : (r.isHuman ? baseName.slice(0, 8).toUpperCase() : '');
      rowClass = isMeOnline ? 'player-row' : (isDisconnected ? 'disconnected-row' : (r.isHuman ? 'player2-row' : ''));
    } else if (r.playerNum === 1) {
      displayName = gameState.player2Active ? `${buildName} (P1)` : `${buildName} (YOU)`;
      mapTag = gameState.player2Active ? 'P1' : 'YOU';
      rowClass = 'player-row';
    } else if (r.playerNum === 2) {
      displayName = r.name || `${buildName} (P2)`;
      mapTag = 'P2';
      rowClass = 'player2-row';
    } else {
      displayName = r.name || 'AI RACER';
    }

    return {
      id: r.id,
      rank: r.rank || (idx + 1),
      name: displayName,
      mapTag,
      rowClass,
      isLocal: isOnline ? isMeOnline : (r.playerNum === 1),
      isP2: !isOnline && r.playerNum === 2,
      isHuman: isOnline ? Boolean(r.isHuman) : (r.playerNum === 1 || r.playerNum === 2),
      disconnected: isDisconnected,
      dnfReason: r.dnfReason || null,
      body: r.body || 'suv',
      color: r.color || [180, 200, 230],
      liftNorm: r.liftNorm || 0,
      x: r.x,
      y: r.y,
      heading: r.heading || 0,
      lap: r.lap || 1,
      finished: Boolean(r.finished),
      finishTime: r.finishTime,
      exploded: Boolean(r.exploded),
      integrity: Math.max(0, Math.min(100, Number(r.integrity) || 0)),
    };
  });

  const racerByIdLive = racerLookup(gameState.racers);

  let tournamentInfo = null;
  if (isOnline && gameState.onlineTournament) {
    const ot = gameState.onlineTournament;
    const rawStandings = Array.isArray(ot.standings) && ot.standings.length > 0
      ? ot.standings
      : racers.map((r, i) => ({
          rank: i + 1,
          id: r.id,
          displayName: r.name,
          isHuman: r.isHuman,
          disconnected: r.disconnected,
          points: 0,
        }));
    const sortedT = [...rawStandings].sort((a, b) => (b.points || 0) - (a.points || 0));
    tournamentInfo = {
      cupName: ot.cupName || 'TOURNAMENT',
      classLabel: ot.classLabel || '',
      round: ot.round || 0,
      totalRounds: ot.totalRounds || 5,
      standings: sortedT.map((entry, idx) => {
        const isMe = entry.id === localId;
        const liveR = racerByIdLive.get(entry.id);
        const isDisconnected = !isMe && Boolean(
          entry.disconnected ||
          (liveR && (liveR.disconnected || liveR.dnfReason === DNF_REASONS.QUIT))
        );
        const baseName = entry.displayName || entry.name || 'RACER';
        const tag = isMe ? ' (YOU)' : (entry.isHuman ? '' : ' [BOT]');
        const nameAlreadyTagged = baseName.endsWith('(YOU)') || baseName.endsWith('[BOT]');
        return {
          rank: idx + 1,
          id: entry.id,
          name: nameAlreadyTagged ? baseName : `${baseName}${tag}`,
          points: Number(entry.points) || 0,
          disconnected: isDisconnected,
          body: entry.body || bodyById.get(entry.id) || 'suv',
          color: entry.color || colorById.get(entry.id) || [180, 200, 230],
          rowClass: isMe ? 'player-row' : (isDisconnected ? 'disconnected-row' : (entry.isHuman ? 'player2-row' : '')),
        };
      }),
    };
  } else if (!isOnline && gameState.tournament) {
    const t = gameState.tournament;
    const champTable = t.standings
      ? Array.from(t.standings.values()).sort((a, b) => (b.points || 0) - (a.points || 0))
      : [];
    tournamentInfo = {
      cupName: (t.cup && t.cup.name) || 'TOURNAMENT',
      classLabel: (t.cupClass && t.cupClass.fullLabel) || '',
      round: t.round || 0,
      totalRounds: t.totalRounds || 5,
      standings: champTable.map((entry, idx) => {
        const isP2 = entry.playerNum === 2;
        const isP1 = entry.playerNum === 1 || (entry.isPlayer && !isP2);
        return {
          rank: idx + 1,
          id: entry.id,
          name: entry.name || 'RACER',
          points: Number(entry.points) || 0,
          body: bodyById.get(entry.id) || 'suv',
          color: colorById.get(entry.id) || [180, 200, 230],
          rowClass: isP2 ? 'player2-row' : (isP1 ? 'player-row' : ''),
        };
      }),
    };
  }

  const p = gameState.player;
  const contestTitle = gameState.sessionMode === 'CONTEST' && gameState.contest
    ? `CONTEST • ${(gameState.contest.cup && gameState.contest.cup.shortName) || ''} • ${(gameState.contest.cupClass && gameState.contest.cupClass.fullLabel) || ''}`
    : '';
  const isWorld = gameState.sessionMode === 'WORLD';
  return {
    locked,
    expanded: isRaceInfoExpanded(),
    isOnline,
    sessionMode: gameState.sessionMode,
    contestTitle,
    mapName: gameState.currentMap ? gameState.currentMap.name : '',
    raceTime: gameState.raceTime,
    totalLaps: gameState.totalLaps,
    trackSize: gameState.track ? gameState.track.getSize() : 1024,
    isTournament: Boolean(tournamentInfo) && !isWorld,
    tournamentInfo: isWorld ? null : tournamentInfo,
    finishGraceTimer: isOnline ? gameState.onlineFinishGraceTimer : null,
    localStatus: p
      ? {
          rank: p.rank || 1,
          finished: Boolean(p.finished),
          exploded: Boolean(p.exploded),
          dnfReason: p.dnfReason || null,
          finishTime: p.finishTime,
        }
      : null,
    // Open world Select overlay only shows local humans — no bot/player list.
    racers: isWorld ? racers.filter((r) => r.isLocal || r.isP2 || r.isHuman) : racers,
  };
}

function buildMenuViewModel(focusId, includeRaceStatus = false) {
  const activeBuild = playerStore.getActiveBuild();
  const activeStats = activeBuild ? statsForPlayerBuild(activeBuild) : null;
  const lockedTTCupId = getLockedTTCupId();
  if (lockedTTCupId) gameState.selectedTTCupId = lockedTTCupId;
  const ttCupMaps = getMapsByCup(gameState.selectedTTCupId);
  const clampedTTIdx = Math.max(0, Math.min(ttCupMaps.length - 1, gameState.selectedTTMapIdx));
  const ttMap = ttCupMaps[clampedTTIdx] || ttCupMaps[0];
  const tournCupMaps = getMapsByCup(gameState.selectedTournCupId);
  const contestCupMaps = getMapsByCup(gameState.selectedContestCupId);

  return {
    mode: gameState.mode,
    devConsole: devConsole.isOpen ? devConsole.viewModel() : null,
    boot: gameState.boot,
    raceLoading: gameState.raceLoading,
    gateAuthOpen,
    gateAuthIdx,
    gateAuthError,
    gateAuthStatus,
    sessionMode: gameState.sessionMode,
    pauseItems: gameState.mode === 'PAUSED' ? getPauseItems() : null,
    pauseOwner: gameState.pausedBy === 2 && gameState.player2Active ? 2 : 1,
    backIsTow: menuBackLeavesToWorld() && worldStopNeedsTow(),
    worldNeedsTow: gameState.sessionMode === 'WORLD' && worldDriveNeedsTow(),
    worldTowInTown: gameState.sessionMode === 'WORLD' && worldPlayerInTownFence(),
    onlinePlayerDone: gameState.sessionMode === 'ONLINE' && isRacerDone(gameState.player),
    raceStatus: includeRaceStatus ? buildRaceStatusData() : null,
    onlineLobby: onlineClient.lobbyState,
    onlineRemainingSec: onlineClient.getLobbyRemainingSec(),
    user: {
      ...currentUser,
      effectiveJobReward: getEffectiveJobReward(),
    },
    money: playerStore.getMoney(),
    career: playerStore.getCareer(),
    careerClock: formatCareerClock(playerStore.getCareer()),
    careerTime: formatCareerTime(playerStore.getCareer()),
    hubRoom: gameState.hubRoom || 'main',
    hubSpot: currentHubSpot(),
    hubActions: gameState.mode === 'GARAGE_HUB' ? hubActionsForRoom(gameState.hubRoom || 'main') : [],
    innActions: gameState.mode === 'INN_HUB' ? innMainSpots() : [],
    innTvWeather: gameState.mode === 'INN_HUB' ? innTvWeatherId(playerStore.getCareer()) : null,
    innGuests: gameState.mode === 'INN_HUB' ? innGuestsNow().map((g) => ({ ...g, onClick: () => talkToInnGuest(g.id) })) : [],
    shopProfile: getShopProfile(shopProfileId),
    worldStop: buildWorldStopView(),
    dock: buildDockView(),
    careerDate: formatCareerDate(playerStore.getCareer()),
    careerIsSaturday: isSaturday(playerStore.getCareer()),
    careerIsContestDay: isContestDay(playerStore.getCareer()),
    careerBeforeEvening: isAtOrBeforeEveningGate(playerStore.getCareer()),
    pendingShipments: playerStore.getCareer().pendingShipments || [],
    sponsorModal,
    sponsorModalText: SPONSOR_MODAL_TEXT,
    morningModal: buildMorningModalView(),
    dialogue: dialogueOpen() ? dialogueSession.view() : null,
    gazetteView: buildGazetteView(),
    muted: audio.isMuted(),
    connectedPads: latestPads.connectedCount,
    padName: latestPad.name,
    player2Active: gameState.player2Active,
    builds: playerStore.getBuilds(),
    activeBuildIdx: playerStore.getActiveIndex(),
    activeBuildSummary: formatBuildSummary(activeBuild),
    activeBuildWarn: getActiveBuildWarning(activeStats),
    activeBuildReady: Boolean(activeStats && activeStats.isRaceReady),
    legalRaceBuilds: getLegalVehicleEntries(),
    legalRaceBuildCount: getLegalVehicleEntries().length,
    hasJob: playerStore.hasJob !== false,
    getLegalBuildCountForClass: (classId) => getLegalVehicleEntries({ maxClassId: classId }).length,
    getLegalBuildsForClass: (classId) => getLegalVehicleEntries({ maxClassId: classId }),
    selectedOnlineCupId: gameState.selectedOnlineCupId,
    selectedOnlineClassId: gameState.selectedOnlineClassId,
    onlineScope: currentUser.onlineClassOnly ? 'local' : (gameState.onlineScope || 'global'),
    onlineClassOnly: Boolean(currentUser.onlineClassOnly),
    onlineTournTab: gameState.onlineTournTab || 'JOIN_ANY',
    onlineOpenLobbies,
    onlineCupMaps: getMapsByCup(gameState.selectedOnlineCupId),
    onlineSingleMaps: getMapsByCup('blue-square'),
    selectedTTCupId: gameState.selectedTTCupId,
    ttCupLocked: Boolean(lockedTTCupId),
    ttCupMaps,
    selectedTTMapIdx: clampedTTIdx,
    ttBoard: leaderboards.getBoard(ttMap.id),
    selectedTournCupId: gameState.selectedTournCupId,
    selectedTournClassId: gameState.selectedTournClassId,
    selectedContestCupId: gameState.selectedContestCupId,
    selectedContestClassId: gameState.selectedContestClassId,
    cupClears: playerStore.getCupClears(),
    tournCupMaps,
    contestCupMaps,
    garage,
    garageInfo: garage.getDisplayedBuildWithStats(),
    garageViewOnly: garage.isViewOnly(),
    garageFaceSpaceListing: garage.getInspectedListing(),
    displayedBuildIdx: garage.getDisplayedBuildIndex(),
    selectedSlotKey: garage.selectedSlotKey,
    garageInspectorLocked,
    garageFleetIdxs: garage.getFleetIndices(),
    pitQuestionsLeft: activePitStop() ? activePitStop().questionsLeft : null,
    garageSpace: garage.isPitStop() ? null : playerStore.getGarageSpaceInfo(),
    inventoryCount: garage.getLooseParts().length,
    mechanicTools: listOwnedMechanicTools(garage.isPitStop() ? garage.getLooseParts() : playerStore.inventory),
    getSlotInvCount: (slotKey) => garage.getLoosePartsForSlot(slotKey).length,
    getSlotInventory: (slotKey) => garage.getLoosePartsForSlot(slotKey),
    garageNotice: notices.garage,
    fpActiveTab,
    fpListings: marketplace.getFaceSpaceListings(),
    listedBuilds: playerStore.getListedBuilds(),
    bareBuilds: playerStore.getBareUnlistedBuilds(),
    unlistedBuildCount: playerStore.getBuilds().filter((b) => !b.listedForSale).length,
    listedParts: garage.isPitStop() ? [] : playerStore.getListedParts(),
    inventory: garage.getLooseParts(),
    fpNotice: notices.fp,
    rfQuality,
    rfCategory,
    rfNotice: notices.rf,
    ledgerView: gameState.mode === 'LEDGER' ? ledger.getView() : null,
    trophyRoomView: gameState.mode === 'TROPHY_ROOM' ? trophyRoom.getView() : null,
    calendarView: buildCalendarView(),
    finishData,
    activeQuiz: quizState,
    activeConfirm,
    settingsModal,
    settingsTab,
    audioVolumes: audio.getVolumes(),
    controlsTestMode,
    swapABXY,
    oneHandedControls,
    rumbleEnabled,
    cameraEffectsEnabled,
    aspect43Enabled,
    mobileControls: mobileControlSettings,
    mobileTiltPreview: (settingsModal && settingsTab === 'controls' && lastInputDevice === 'touch')
      ? mobileInput.getTiltPreview(1 / 60)
      : null,
    mobileTiltEnabled: Boolean(mobileInput.isTiltEnabled()),
    controlsSettingsSaveError,
    lastInputDevice,
    heldKeys: controlsTestMode ? keys : new Set(),
    heldPad: controlsTestMode ? latestPad.physicalHeld : {},
    onlineModeModal,
    onlineModeIdx,
    practiceWeatherModal,
    practiceWeatherIdx,
    practiceCustomMapModal,
    practiceCustomMapIdx,
    vehicleSelectModal,
    vehicleSelectIdx,
    assets: gameState.assets,
    focusId,
    actions: uiActions,
  };
}

let lastTime = 0;
let accumulator = 0;
let wasAsleep = false;
const FIXED_DT = 1 / 60;
// Focused hitches only advance a few ticks so a stall cannot spiral.
// Covered and background windows stop requestAnimationFrame. Live races
// still have to consume real time or the car locks until the window is focused.
const MAX_FOCUSED_FRAME_DT = 0.05;
const MAX_UNFOCUSED_FRAME_DT = 1;
let loopRaf = 0;
let loopTimer = 0;

function isPresentationAsleep() {
  if (typeof document === 'undefined') return false;
  return document.hidden || !document.hasFocus();
}

function scheduleLoop() {
  const asleep = isPresentationAsleep();
  if (asleep) {
    if (loopRaf) {
      cancelAnimationFrame(loopRaf);
      loopRaf = 0;
    }
    if (loopTimer) return;
    loopTimer = setTimeout(() => {
      loopTimer = 0;
      loop(performance.now());
    }, 16);
    return;
  }
  if (loopTimer) {
    clearTimeout(loopTimer);
    loopTimer = 0;
  }
  if (loopRaf) return;
  loopRaf = requestAnimationFrame((timestamp) => {
    loopRaf = 0;
    loop(timestamp);
  });
}

window.addEventListener('blur', scheduleLoop);
window.addEventListener('focus', scheduleLoop);
document.addEventListener('visibilitychange', scheduleLoop);

/** Draw the race (one or two views) and its HUD. */
function drawRaceView(now, frameDt) {
  const p1RivalId = resolveTournamentRivalId(gameState.player ? gameState.player.id : null);
  const p2RivalId = (gameState.player2Active && gameState.player2)
    ? resolveTournamentRivalId(gameState.player2.id)
    : null;
  vehicleFx.update(gameState.racers, gameState.track, frameDt);
  applyLampRuntime(
    gameState.track ? gameState.track.lightPosts : null,
    gameState.currentMap,
    gameState.doodadRuntime,
  );
  const cam1 = displayCameraFor(gameState.doodadRuntime, 1, gameState.camera);
  const cam2 = displayCameraFor(gameState.doodadRuntime, 2, gameState.camera2);
  const renderOpts = {
    vehicleFx,
    poiMarkers: gameState.sessionMode === 'WORLD'
      ? poiMarkers.update(gameState.worldPois, gameState.track, now * 0.001)
      : null,
    boulders: gameState.boulders,
    scenery: gameState.track ? gameState.track.scenery : null,
    structures: gameState.track ? gameState.track.structures : null,
    dummyCars: gameState.track ? gameState.track.dummyCars : null,
    flagPoles: gameState.track ? gameState.track.flagPoles : null,
    lightPosts: gameState.track ? gameState.track.lightPosts : null,
    waterLevelMap: gameState.track ? gameState.track.waterLevelMap : null,
    chunkTrack: gameState.track && gameState.track.chunked ? gameState.track : null,
    isRain: gameState.isRain,
    weather: gameState.weather,
    daylight: careerUsesClockLighting()
      ? daylightFactor(playerStore.getCareer())
      : null,
    morningFog: careerUsesClockLighting()
      ? morningFogStrength(playerStore.getCareer(), gameState.weather)
      : 0,
    ...currentMoonLighting(),
    lightningFlash: currentLightningFlash(now * 0.001),
    time: now * 0.001,
    rivalRacerId: p1RivalId,
  };
  // Same lighting as the main view, for the HUD's rearview mirror
  gameState.viewLighting = applyLightningFlash(
    withFog(blendDaylight(
      getWeatherMode(renderOpts.weather, Boolean(renderOpts.isRain)),
      renderOpts.daylight,
      renderOpts.moonIllumination
    ), renderOpts.morningFog),
    renderOpts.lightningFlash
  );
  gameState.raceInfoExpanded = isRaceInfoExpanded();
  gameState.renderer.clearHud();
  if (gameState.player2Active && gameState.player2) {
    const halfH = Math.floor(SCREEN_H / 2);
    gameState.renderer.render(cam1, gameState.racers, gameState.particles, {
      x: 0,
      y: 0,
      w: SCREEN_W,
      h: halfH,
    }, renderOpts);
    gameState.renderer.render(cam2, gameState.racers, gameState.particles, {
      x: 0,
      y: halfH,
      w: SCREEN_W,
      h: SCREEN_H - halfH,
    }, { ...renderOpts, rivalRacerId: p2RivalId });
    (is43 ? renderSplitScreenHUD43 : renderSplitScreenHUD)(gameState.renderer.hudCtx, gameState, gameState.assets);
  } else {
    gameState.renderer.render(cam1, gameState.racers, gameState.particles, null, renderOpts);
    (is43 ? renderHUD43 : renderHUD)(gameState.renderer.hudCtx, gameState, gameState.assets);
    if (provingGround.overlay && isProvingGroundSession()) {
      renderProvingOverlay(gameState.renderer.hudCtx, gameState.player, gameState.track, provingGround);
    }
    if (endlessDrive.overlay && isEndlessSession() && endlessDrive.streamer && gameState.player) {
      const info = endlessDrive.streamer.overlayInfo(gameState.player.x, gameState.player.y);
      if (gameState.renderer && gameState.renderer._lastChunkUploads != null) {
        info.stats.atlasUploads = gameState.renderer._lastChunkUploads;
      }
      renderEndlessOverlay(gameState.renderer.hudCtx, info);
    }
  }
}

function loop(now) {
  if (!lastTime) lastTime = now;
  const elapsed = Math.max(0, (now - lastTime) / 1000);
  const asleep = isPresentationAsleep();
  const catchingUp = asleep || wasAsleep;
  wasAsleep = asleep;
  lastTime = now;
  if (serverLink.waiting) {
    // Frozen until the server answers. Pads are still read, so a press now does nothing later.
    gamepad.pollAll();
    gamepad.stopRumble(0);
    gamepad.stopRumble(1);
    reconnectOverlay.show(serverLink.secondsLeft());
    scheduleLoop();
    return;
  }
  syncCareerLocation(now);

  const simDt = Math.min(catchingUp ? MAX_UNFOCUSED_FRAME_DT : MAX_FOCUSED_FRAME_DT, elapsed);
  const frameDt = Math.min(MAX_FOCUSED_FRAME_DT, elapsed);
  // A focus gap is not a low frame rate. Reporting it locked prediction
  // to the last server pose for as long as the window stayed unfocused.
  const metricsDt = catchingUp ? FIXED_DT : Math.min(0.25, elapsed);
  const visualDt = catchingUp ? Math.min(MAX_UNFOCUSED_FRAME_DT, elapsed) : metricsDt;

  const rawPads = gamepad.pollAll(frameDt);
  const joinedP2 = tryJoinPlayer2(rawPads);
  latestPads = remapPlayerPads(rawPads);
  if (joinedP2) {
    // The join press is consumed; it must not also pause or select.
    latestPads = { ...latestPads, p2: { ...latestPads.p2, justPressed: { ...latestPads.p2.justPressed, start: false } } };
  }
  handlePlayer2PadLoss(rawPads);
  latestPad2 = latestPads.p2;
  const inRaceMode = gameState.mode === 'RACING' || gameState.mode === 'COUNTDOWN';
  latestPad = gamepadMapper.map(latestPads.p1, {
    swapABXY,
    oneHanded: oneHandedControls,
    inRace: inRaceMode,
    dt: frameDt,
  });
  if (oneHandedControls && !inRaceMode) latestPad = gamepadMapper.mapMenu(latestPad, frameDt);
  else gamepadMapper.resetMenuNav();
  latestPads = { ...latestPads, p1: latestPad };
  if (rumbleEnabled && inRaceMode) {
    // P2 may hold raw slot 0 (P1 on keyboard); P1's rumble never goes to P2's pad.
    const p2Slot = gameState.p2PadSlot === 0 ? 0 : 1;
    const p1HasPad = !(gameState.player2Active && p2Slot === 0);
    if (p1HasPad && gameState.player) {
      const intensity = gameState.player.rumble || 0;
      if (intensity >= 2.5) {
        gamepad.rumble(0, 0.82, 0.70, 180);
      } else if (!gameState.player.exploded && (gameState.player.controllerRumble || 0) > 0.05 && gameState.player.integrity < 30) {
        gamepad.rumble(0, 0.12, 0.28, 110);
      } else {
        gamepad.stopRumble(0);
      }
    } else if (p1HasPad) {
      gamepad.stopRumble(0);
    }
    if (gameState.player2Active && gameState.player2) {
      const intensity = gameState.player2.rumble || 0;
      if (intensity >= 2.5) {
        gamepad.rumble(p2Slot, 0.82, 0.70, 180);
      } else if (!gameState.player2.exploded && (gameState.player2.controllerRumble || 0) > 0.05 && gameState.player2.integrity < 30) {
        gamepad.rumble(p2Slot, 0.12, 0.28, 110);
      } else {
        gamepad.stopRumble(p2Slot);
      }
    } else {
      gamepad.stopRumble(p2Slot);
    }
  } else {
    gamepad.stopRumble(0);
    gamepad.stopRumble(1);
  }
  // Only Player 1's devices decide P1's input scheme (P2's pad never does).
  if (latestPad.anyInput) {
    const switched = lastInputDevice !== 'gamepad';
    lastInputDevice = 'gamepad';
    if (switched && settingsModal && settingsTab === 'controls') syncControlsTiltListening();
  }
  // Touch / tilt last-input is applied after mobile sample below.
  if (inRaceMode) {
    if (!oneHandedControls && latestPad.justPressed.y) triggerLightOrHorn(gameState.player);
    if (oneHandedControls && latestPad.justPressed.selectLight) toggleHeadlights(gameState.player);
    if (oneHandedControls && latestPad.justPressed.selectHorn) triggerHorn(gameState.player);
    if (gameState.player2Active && latestPad2.justPressed.y) triggerLightOrHorn(gameState.player2);
  }
  if (gameState.mode === 'RACING') {
    if (oneHandedControls) {
      if (latestPad.justPressed.selectDrive) {
        pendingToggle4wd = true;
        pendingOnlineToggle4wd = true;
      }
    }
    if (latestPad.justPressed.shiftUp) {
      pendingShiftUp = true;
      pendingOnlineShiftUp = true;
    }
    if (latestPad.justPressed.shiftDown) {
      pendingShiftDown = true;
      pendingOnlineShiftDown = true;
    }
    if (!oneHandedControls && latestPad.justPressed.lb) {
      pendingToggle4wd = true;
      pendingOnlineToggle4wd = true;
    }
    if (latestPad2.justPressed.shiftUp) {
      pendingP2ShiftUp = true;
      pendingOnlineP2ShiftUp = true;
    }
    if (latestPad2.justPressed.shiftDown) {
      pendingP2ShiftDown = true;
      pendingOnlineP2ShiftDown = true;
    }
    if (latestPad2.justPressed.lb) {
      pendingP2Toggle4wd = true;
      pendingOnlineP2Toggle4wd = true;
    }
  } else if (gameState.mode !== 'COUNTDOWN') {
    pendingShiftUp = false;
    pendingShiftDown = false;
    pendingToggle4wd = false;
    pendingOnlineShiftUp = false;
    pendingOnlineShiftDown = false;
    pendingOnlineToggle4wd = false;
    pendingP2ShiftUp = false;
    pendingP2ShiftDown = false;
    pendingP2Toggle4wd = false;
    pendingOnlineP2ShiftUp = false;
    pendingOnlineP2ShiftDown = false;
    pendingOnlineP2Toggle4wd = false;
  }

  // Mobile touch / tilt: activate only in single-player-style races
  const wantMobile = mobileInput.shouldEnableForSession({
    player2Active: Boolean(gameState.player2Active),
  });
  const mobileActive = wantMobile && inRaceMode;
  mobileInput.setActive(mobileActive);
  if (mobileActive && gameState.player) {
    // Full HUD hit zones only while touch is the active scheme; right-half drive
    // still works without them so a first touch can switch schemes.
    mobileInput.setHitTargets(
      lastInputDevice === 'touch'
        ? getMobileHudHitTargets(gameState.player, mobileControlSettings.layout)
        : {}
    );
  }
  latestMobileSample = mobileInput.sample(frameDt);
  const mobileHadInput = Boolean(
    latestMobileSample.throttle ||
    latestMobileSample.brake ||
    Math.abs(latestMobileSample.steer || 0) > 0.04 ||
    latestMobileSample.drift ||
    latestMobileSample.boost ||
    latestMobileSample.horn ||
    latestMobileSample.pauseTap ||
    latestMobileSample.tiltToggle ||
    latestMobileSample.shiftUp ||
    latestMobileSample.shiftDown ||
    latestMobileSample.toggle4wd ||
    mobileInput.isDriveHeld() ||
    mobileInput.isHandbrakeHeld()
  );
  if (mobileHadInput) {
    const switched = lastInputDevice !== 'touch';
    lastInputDevice = 'touch';
    if (switched && settingsModal && settingsTab === 'controls') syncControlsTiltListening();
  }
  if (latestMobileSample.shiftUp) {
    pendingShiftUp = true;
    pendingOnlineShiftUp = true;
  }
  if (latestMobileSample.shiftDown) {
    pendingShiftDown = true;
    pendingOnlineShiftDown = true;
  }
  if (latestMobileSample.toggle4wd) {
    pendingToggle4wd = true;
    pendingOnlineToggle4wd = true;
  }
  if (latestMobileSample.horn && inRaceMode) {
    triggerLightOrHorn(gameState.player);
  }
  if (latestMobileSample.pauseTap && inRaceMode) {
    pauseRace();
  }
  // Tilt toggle is handled inside mobile-input pointerup (must keep iOS user-gesture).
  if (!mobileActive && gameState.mode !== 'COUNTDOWN' && gameState.mode !== 'RACING') {
    mobileInput.neutralize();
  }

  syncMenuInputGate();
  handleGamepadMenuActions(latestPads);

  const isOnlineActive =
    (gameState.sessionMode === 'ONLINE' || (activeRaceSession && activeRaceSession.liveAuthority)) &&
    (gameState.mode === 'COUNTDOWN' ||
      gameState.mode === 'RACING' ||
      gameState.mode === 'PAUSED' ||
      gameState.mode === 'FINISHED');

  if (isOnlineActive) {
    onlineClient.updateFrameMetrics(metricsDt);
    onlineClient.reconcileLocalPlayer(gameState.player, gameState.track, gameState.totalLaps);
    if (gameState.player2Active && gameState.player2) {
      onlineClient.reconcileLocalPlayer(gameState.player2, gameState.track, gameState.totalLaps, 'P2');
    }
  }

  // Offline races catch up the real gap. A long online wake already reconciled
  // to the live snapshot, so don't predict a full second past the server.
  const stepDt = (catchingUp && isOnlineActive && simDt > 0.1)
    ? Math.min(simDt, FIXED_DT)
    : simDt;
  // An offline race or drive waits for its first visible frame; online ones follow the server clock.
  sceneFade.observe(gameState.mode);
  const holdSim = (sceneFade.holding || dialogueOpen() || worldStopOpening) && !isOnlineActive;
  if (!holdSim) accumulator += stepDt;
  if (dialogueOpen()) {
    const typed = dialogueSession.update(frameDt);
    for (const offset of typedLetterOffsets(typed, dialogueSession.charsPerSec)) audio.playDialogueLetter(offset);
  }
  while (accumulator >= FIXED_DT) {
    stepSimulation(FIXED_DT);
    accumulator -= FIXED_DT;
  }

  if (isOnlineActive) {
    onlineClient.decayVisualError(gameState.player, visualDt);
    if (gameState.player2Active && gameState.player2) {
      onlineClient.decayVisualError(gameState.player2, visualDt, 'P2');
    }
    onlineClient.applyRemoteInterpolation(gameState.racers);
    gameState.onlineFinishGraceTimer = onlineClient.latestFinishGraceTimer;
    gameState.onlineAuthFinished = onlineClient.authFinished;
    if (gameState.mode === 'FINISHED' && finishData && finishData._liveRaceWait) {
      refreshLiveWaitFinishRows();
    }
  }
  // Every frame, in every mode, so a dropped race cannot leave the modal up in the next one.
  gameState.raceJudgesReview = liveCareerJudgesReviewPending();

  const mobileCont = mobileInput.getContinuous();
  const p1LiveThrottle = Math.max(
    (keys.has('KeyW') || keys.has('ArrowUp')) ? 1 : 0,
    latestPad.throttle || 0,
    mobileCont.throttle || 0
  );
  const p2LiveThrottle = latestPad2 ? (latestPad2.throttle || 0) : 0;
  updateWrongWayAlert(gameState.player, frameDt);
  if (gameState.player2Active) updateWrongWayAlert(gameState.player2, frameDt);
  gameState.clockDaylight = careerUsesClockLighting()
    ? daylightFactor(playerStore.getCareer())
    : null;
  audio.updateRaceAudio(gameState, p1LiveThrottle, p2LiveThrottle, frameDt);

  // Touch chrome only when touch/tilt is the active last-input scheme.
  // Pointer sampling still runs so a first touch can switch the scheme.
  const wantMobileHud = mobileInput.shouldEnableForSession({
    player2Active: Boolean(gameState.player2Active),
  }) && (gameState.mode === 'COUNTDOWN' || gameState.mode === 'RACING')
    && lastInputDevice === 'touch'
    && !gameState.raceJudgesReview;
  gameState.mobileControls = wantMobileHud
    ? {
      tiltMode: mobileInput.isTiltEnabled(),
      toast: mobileInput.getToast(now),
      layout: mobileControlSettings.layout,
      held: {
        handbrake: mobileInput.isHandbrakeHeld(),
        drive: mobileInput.isDriveHeld(),
      },
    }
    : null;

  sceneFade.observe(gameState.mode);
  if (sceneFade.update(catchingUp ? visualDt : frameDt)) syncUICanvasVisibility();
  if (sceneFade.holding) {
    // Draw nothing: the canvases keep showing the old scene under the closing veil.
    scheduleLoop();
    return;
  }

  if (
    gameState.renderer &&
    (gameState.mode === 'COUNTDOWN' ||
      gameState.mode === 'RACING' ||
      gameState.mode === 'FINISHED')
  ) {
    stepMapDoodads(frameDt);
    drawRaceView(now, frameDt);
    flushDoodadSnapshots();
  } else if (gameState.renderer && gameState.mode !== 'PAUSED') {
    gameState.renderer.clearHud();
  }

  // Render full Canvas Menu UI whenever not actively driving, OR when Race Status overlay is active
  const inRace = gameState.mode === 'RACING' || gameState.mode === 'COUNTDOWN';
  const showRaceOverlay = inRace && isRaceStatusOverlayActive();
  const dialogueOverRace = inRace && dialogueOpen();
  const devConsoleOverRace = inRace && devConsole.isOpen && !showRaceOverlay && !dialogueOverRace;
  if (inRace) {
    menuUI.setHidden(!showRaceOverlay && !devConsoleOverRace && !dialogueOverRace);
    menuUI.setPointerEvents(dialogueOverRace ? '' : ((showRaceOverlay || devConsoleOverRace) ? 'none' : ''));
  } else {
    menuUI.setPointerEvents('');
  }

  if (!inRace) {
    maybeOpenGazette();
    const focusId = computeCurrentFocusId(latestPad.connected || settingsModal || menuCursorLatched);
    if (focusId && focusId !== menuNav.lastFocusId) {
      menuNav.lastFocusId = focusId;
    } else if (!focusId) {
      menuNav.lastFocusId = null;
    }

    const vm = buildMenuViewModel(focusId, false);
    menuUI.render(vm, frameDt);
    if (focusId) menuUI.ensureItemVisible(focusId);
  } else if (dialogueOverRace) {
    const vm = buildMenuViewModel('dialogue-continue', false);
    menuUI.render(vm, frameDt);
  } else if (showRaceOverlay) {
    const vm = buildMenuViewModel(null, true);
    menuUI.render(vm, frameDt);
  } else if (devConsoleOverRace) {
    menuUI.render({ mode: gameState.mode, devConsoleOnly: true, devConsole: devConsole.viewModel() }, frameDt);
  }

  scheduleLoop();
}

function applyGuestSession() {
  isLoggedIn = false;
  currentUser.isLoggedIn = false;
  currentUser.userId = null;
  currentUser.formbarId = null;
  currentUser.isTeacher = false;
  currentUser.onlineClassOnly = false;
  currentUser.complexityMultiplier = 1;
  currentUser.jobReward = 25;
  currentUser.jobRaiseBonus = 5;
  currentUser.allPlayersQuizBypass = false;
  currentUser.quizBypassEnabled = false;
  currentUser.activeClass = null;
  currentUser.activeClassName = null;
  currentUser.username = generateGuestName();
  resetControlSettings();
  if (window.FULL_SEND_USER) {
    window.FULL_SEND_USER.isLoggedIn = false;
    window.FULL_SEND_USER.userId = null;
    window.FULL_SEND_USER.formbarId = null;
    window.FULL_SEND_USER.isTeacher = false;
    window.FULL_SEND_USER.onlineClassOnly = false;
    window.FULL_SEND_USER.complexityMultiplier = 1;
    window.FULL_SEND_USER.jobReward = 25;
    window.FULL_SEND_USER.jobRaiseBonus = 5;
    window.FULL_SEND_USER.effectiveJobReward = 25;
    window.FULL_SEND_USER.allPlayersQuizBypass = false;
    window.FULL_SEND_USER.quizBypassEnabled = false;
    window.FULL_SEND_USER.activeClass = null;
    window.FULL_SEND_USER.activeClassName = null;
    window.FULL_SEND_USER.username = currentUser.username;
  }
  playerStore.resetToGuest();
  setAudioSettingsPersistence(false);
  marketplace.facePlaceListings = [];
  if (gameState.assets) garage.syncUI();
}

async function applyAuthenticatedSession(user) {
  const prevLoggedIn = isLoggedIn;
  const prevUserId = currentUser.userId;

  isLoggedIn = true;
  setAudioSettingsPersistence(true);
  currentUser.isLoggedIn = true;
  currentUser.userId = user.userId ?? null;
  currentUser.formbarId = user.formbarId ?? null;
  currentUser.username = user.username || 'PLAYER';
  currentUser.isTeacher = Boolean(user.isTeacher);
  currentUser.onlineClassOnly = Boolean(user.onlineClassOnly);
  currentUser.complexityMultiplier = Number(user.complexityMultiplier) || 1;
  currentUser.jobReward = Number.isFinite(Number(user.jobReward)) ? Number(user.jobReward) : 25;
  currentUser.jobRaiseBonus = Number.isFinite(Number(user.jobRaiseBonus)) ? Number(user.jobRaiseBonus) : 5;
  currentUser.allPlayersQuizBypass = Boolean(user.allPlayersQuizBypass);
  currentUser.quizBypassEnabled = Boolean(user.quizBypassEnabled);
  currentUser.activeClass = user.activeClass != null && String(user.activeClass).trim()
    ? String(user.activeClass).trim()
    : null;
  currentUser.activeClassName = typeof user.activeClassName === 'string' && user.activeClassName.trim()
    ? user.activeClassName.trim()
    : null;

  if (window.FULL_SEND_USER) {
    window.FULL_SEND_USER.isLoggedIn = true;
    window.FULL_SEND_USER.userId = currentUser.userId;
    window.FULL_SEND_USER.formbarId = currentUser.formbarId;
    window.FULL_SEND_USER.username = currentUser.username;
    window.FULL_SEND_USER.isTeacher = currentUser.isTeacher;
    window.FULL_SEND_USER.onlineClassOnly = currentUser.onlineClassOnly;
    window.FULL_SEND_USER.complexityMultiplier = currentUser.complexityMultiplier;
    window.FULL_SEND_USER.jobReward = currentUser.jobReward;
    window.FULL_SEND_USER.jobRaiseBonus = currentUser.jobRaiseBonus;
    window.FULL_SEND_USER.allPlayersQuizBypass = currentUser.allPlayersQuizBypass;
    window.FULL_SEND_USER.quizBypassEnabled = currentUser.quizBypassEnabled;
    window.FULL_SEND_USER.activeClass = currentUser.activeClass;
    window.FULL_SEND_USER.activeClassName = currentUser.activeClassName;
  }

  gameState.onlineScope = currentUser.onlineClassOnly ? 'local' : (gameState.onlineScope || 'global');
  gateAuthBusy = false;
  gateAuthError = '';
  gateAuthStatus = '';

  if (activeConfirm && activeConfirm.badge === 'LOGIN REQUIRED') {
    activeConfirm = null;
  }

  const needsHydrate = !prevLoggedIn || prevUserId !== currentUser.userId;
  if (needsHydrate) {
    // Keep local mobile prefs until server settings arrive so we can migrate them into DB.
    resetControlSettings({ resetMobile: false });
  }
  // Before the first load there is nothing to refresh: boot() fetches the career and settings.
  if (needsHydrate && gameState.assets && (gameState.mode !== 'LOADING' || bootLoaded())) {
    const localMobile = sanitizeMobileSettings(mobileControlSettings);
    let settingsResult = { appliedMobile: false };
    await Promise.all([
      playerStore.loadFromServer().catch((err) => console.error('Failed to load career after login:', err)),
      loadUserSettings()
        .then((result) => { settingsResult = result || settingsResult; })
        .catch((err) => console.error('Failed to load user settings after login:', err)),
      leaderboards.loadFromServer().catch((err) => console.error('Failed to load leaderboards after login:', err)),
      marketplace.loadFaceSpaceFromServer().catch((err) => console.error('Failed to load FaceSpace after login:', err)),
    ]);
    if (!settingsResult.appliedMobile) {
      mobileControlSettings = localMobile;
      mobileInput.setSettings(mobileControlSettings);
      mobileInput.applyTiltEnabledPreference(mobileControlSettings.tiltEnabled);
      persistControlSettings();
    }
    if (gameState.assets) {
      garage.syncUI();
      if (gameState.mode === 'GATE' || gameState.mode === 'TITLE') {
        setupRacers(true);
      }
    }
  }

  // Fresh login from the gate/title flow goes straight into the game without
  // reloading the game tab.
  if (!prevLoggedIn && gameState.mode === 'GATE') {
    audio.playMenuSelect();
    enterGame();
  } else if (!prevLoggedIn && gameState.mode !== 'LOADING') {
    audio.playMenuSelect();
  }
}

function handleRemoteAuthUpdate(user, { source = 'push' } = {}) {
  if (!user || typeof user !== 'object') return;
  if (user.isLoggedIn) {
    if (source === 'sync' && isLoggedIn && currentUser.userId === user.userId) {
      return;
    }
    applyAuthenticatedSession(user);
    return;
  }
  if (!isLoggedIn) return;
  applyGuestSession();
  if (gameState.mode !== 'GATE' && (gameState.mode !== 'LOADING' || bootLoaded())) {
    exitToGate();
  }
}

function openGateAuthModal() {
  if (gameState.mode !== 'GATE' || gateAuthOpen) return;
  audio.playMenuSelect();
  gateAuthError = '';
  gateAuthStatus = '';
  gateAuthIdx = 0;
  gateAuthOpen = true;
}

function exitToGate() {
  audio.playMenuBack();
  menuUI.commitBuildNameEdit();
  stopOnlineLobbiesPolling();
  onlineClient.disconnect();
  gameState.onlinePingMs = null;
  gameState.onlineTournament = null;
  vehicleSelectModal = null;
  closeSettingsModal();
  onlineModeModal = null;
  practiceWeatherModal = null;
  practiceWeatherLtPendingBack = false;
  practiceCustomMapModal = null;
  activeConfirm = null;
  gateAuthError = '';
  gateAuthStatus = '';
  gateAuthIdx = 0;
  gateAuthOpen = false;
  gameState.mode = 'GATE';
  if (gameState.boot) {
    gameState.boot.phase = 'ready';
    gameState.boot.label = 'PRESS START / ENTER';
    if (gameState.boot.total > 0) gameState.boot.loaded = gameState.boot.total;
  }
  syncUICanvasVisibility();
}

/** Gate login modal focus order: continue/log in, guest, log out (signed in only), then BACK. */
function gateAuthFocusIds() {
  return isLoggedIn
    ? ['gate-auth-0', 'gate-auth-1', 'gate-auth-2', 'gate-auth-back-btn']
    : ['gate-auth-0', 'gate-auth-1', 'gate-auth-back-btn'];
}

function moveGateAuthFocus(dir) {
  const n = gateAuthFocusIds().length;
  gateAuthIdx = (((gateAuthIdx || 0) + dir) % n + n) % n;
  audio.playMenuMove();
}

function activateGateAuthFocus() {
  const ids = gateAuthFocusIds();
  // The list shrinks if the session ends while the modal is open.
  const idx = ids[gateAuthIdx] ? gateAuthIdx : 0;
  if (ids[idx] === 'gate-auth-back-btn') {
    uiActions.closeGateAuth();
    return;
  }
  chooseGateAuth(idx);
}

/** Gate modal choice: 0 = continue / log in, 1 = play as guest, 2 = log out and stay on the modal. */
async function chooseGateAuth(idx) {
  if (gateAuthBusy) return;
  if (idx === 0 && isLoggedIn) {
    audio.playMenuSelect();
    enterGame();
    return;
  }
  if (idx === 0) {
    audio.playMenuSelect();
    gateAuthError = '';
    gateAuthBusy = true;
    try {
      // Prefer a new tab so this game keeps assets loaded; if the tab is blocked
      // (common on iPhone), fall back to same-tab Formbar and return to `/`.
      const res = await openFormbarLogin({ fallbackToRedirect: true });
      if (res && res.openedInNewTab) {
        gateAuthStatus = 'FORMBAR LOGIN OPENED IN NEW TAB — COMPLETE SIGN-IN TO CONTINUE';
      } else if (res && res.suppressed) {
        gateAuthStatus = '';
      } else if (res && res.openedInNewTab === false) {
        gateAuthStatus = 'CONTINUING SIGN-IN IN THIS TAB…';
      }
    } finally {
      gateAuthBusy = false;
    }
    return;
  }
  const logOutOnly = idx === 2;
  if (logOutOnly && !isLoggedIn) return;
  audio.playMenuSelect();
  if (!isLoggedIn) {
    enterGame();
    return;
  }
  gateAuthBusy = true;
  gateAuthError = '';
  gateAuthStatus = '';
  try {
    const resp = await fetch('/session/end', { method: 'POST', credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    if (isLoggedIn) applyGuestSession();
    if (logOutOnly) {
      gateAuthIdx = 0;
      gateAuthStatus = 'LOGGED OUT';
      return;
    }
    enterGame();
  } catch (err) {
    console.error('Failed to end session:', err);
    gateAuthError = 'COULD NOT END SESSION';
  } finally {
    gateAuthBusy = false;
  }
}

/** Leave the gate once the player is confirmed. The first time, this loads the assets. */
function enterGame() {
  gateAuthOpen = false;
  gateAuthError = '';
  gateAuthStatus = '';
  if (!gameState.assets) {
    boot();
    return;
  }
  if (isLoggedIn && careerResyncNeeded) {
    resyncCareerThenEnter();
    return;
  }
  if (isLoggedIn) openCareerHome();
  else openMainMenu();
}

/** After a lost connection: get the career as the server has it, or stay at the start screen. */
async function resyncCareerThenEnter() {
  gateAuthOpen = true;
  gateAuthBusy = true;
  gateAuthStatus = 'RECONNECTING...';
  try {
    await playerStore.resyncSession();
    careerResyncNeeded = false;
    garage.syncUI();
  } catch (err) {
    console.error('Reconnect failed', err);
    gateAuthError = err.status === 401 ? 'LOGIN ENDED. LOG IN AGAIN.' : 'SERVER NOT REACHABLE. TRY AGAIN.';
    if (err.status === 401) applyGuestSession();
  } finally {
    gateAuthStatus = '';
    gateAuthBusy = false;
  }
  if (!careerResyncNeeded && gameState.mode === 'GATE') enterGame();
}

/** Loading is done and the loading screen waits on its START button. */
function bootLoaded() {
  return gameState.mode === 'LOADING' && gameState.boot.phase === 'loaded';
}

function startLoadedGame() {
  if (!bootLoaded()) return;
  audio.playMenuSelect();
  gameState.boot.phase = 'ready';
  enterGame();
}

/** Enter / gamepad A on the loading screen: START once loaded, RETRY after a failure. */
function activateBootButton() {
  if (bootLoaded()) startLoadedGame();
  else retryBoot();
}

function retryBoot() {
  if (!gameState.boot || gameState.boot.phase !== 'error') return;
  boot();
}

/** Who the loaded career and settings belong to. */
function sessionKey() {
  return isLoggedIn ? `user:${currentUser.userId}` : 'guest';
}

let booting = false;
let bootFocusBound = false;

async function boot() {
  if (booting) return;
  booting = true;
  let bootFailed = false;
  try {
    gameState.mode = 'LOADING';
    gameState.boot.phase = 'manifest';
    gameState.boot.loaded = 0;
    gameState.boot.total = 1;
    gameState.boot.label = 'CHECKING CACHE';
    gameState.boot.error = '';
    gameState.boot.updatedCount = 0;
    let manifestOk = false;
    try {
      const resp = await fetch('/asset-manifest.json', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`Asset manifest HTTP ${resp.status}`);
      const data = await resp.json();
      const files = Array.isArray(data.files) ? data.files : [];
      const updated = countUpdatedAssets(files);
      setAssetManifest(files);
      gameState.boot.updatedCount = updated;
      gameState.boot.label = updated > 0 ? `UPDATING ${updated} FILES` : 'CACHE UP TO DATE';
      manifestOk = true;
    } catch (err) {
      console.warn('Asset manifest unavailable, reloading images:', err);
      markManifestFailed();
      gameState.boot.label = 'CACHE CHECK FAILED';
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));

    let imageLoaded = 0;
    let imageTotal = 0;
    let serverDone = 0;
    const serverSteps = 4;
    const publishBoot = (label) => {
      if (bootFailed || gameState.boot.phase === 'error' || gameState.boot.phase === 'ready') return;
      gameState.boot.phase = 'assets';
      gameState.boot.label = label;
      gameState.boot.loaded = imageLoaded + serverDone;
      gameState.boot.total = Math.max(1, imageTotal + serverSteps);
    };
    const trackServer = (label, promise) => promise.then(
      () => {
        serverDone += 1;
        publishBoot(label);
      },
      (err) => {
        console.error(`Failed to load ${label}:`, err);
        serverDone += 1;
        publishBoot(label);
      }
    );

    const loadServerData = () => Promise.all([
      trackServer('CAREER', playerStore.loadFromServer()),
      trackServer('SETTINGS', loadUserSettings().then((result) => {
        if (isLoggedIn && result && !result.appliedMobile) {
          // First-time account: upload local/guest mobile prefs into user_settings.
          persistControlSettings();
        }
      })),
      trackServer('LEADERBOARDS', leaderboards.loadFromServer()),
      trackServer('FACEPLACE', marketplace.loadFaceSpaceFromServer()),
    ]);

    const startedLoggedIn = isLoggedIn;
    let loadedFor = sessionKey();
    let loadedAssets = null;
    await Promise.all([
      loadAllAssets(MAPS[0], (progress) => {
        imageLoaded = progress.loaded;
        imageTotal = progress.total;
        publishBoot(progress.label);
      }).then((assets) => {
        loadedAssets = assets;
      }),
      menuUI.loadArt(),
      loadServerData(),
    ]);
    // A login or logout can arrive from another tab while loading.
    while (sessionKey() !== loadedFor) {
      loadedFor = sessionKey();
      serverDone = 0;
      await loadServerData();
    }

    if (manifestOk) persistAssetManifest();
    gameState.assets = loadedAssets;
    gameState.currentMap = MAPS[0];
    ensureMapDoodads(MAPS[0]);
    gameState.track = new Track(
      gameState.assets.trackSurface,
      gameState.assets.trackHeight,
      MAPS[0],
      null,
      gameState.assets.trackScenery
    );
    gameState.renderer = createMode7Renderer(canvas, hudCanvas, gameState.assets);
    gameState.renderer.setMapAssets(gameState.assets, gameState.track.waterLevelMap);
    garage.setAssets(gameState.assets);
    garage.syncUI();
    setupRacers(true);
    gameState.boot.loaded = gameState.boot.total;
    gameState.boot.phase = 'loaded';
    gameState.boot.label = 'READY TO RACE';
    gameState.boot.error = '';

    if (!bootFocusBound) {
      bootFocusBound = true;
      window.addEventListener('focus', () => {
        if (isLoggedIn && (gameState.mode === 'TITLE' || gameState.mode === 'GARAGE')) {
          playerStore.loadFromServer();
        }
      });
    }
    // Logged out while loading: confirm the player again.
    // Otherwise the loading screen now shows START (startLoadedGame).
    if (startedLoggedIn && !isLoggedIn) exitToGate();
  } catch (err) {
    bootFailed = true;
    console.error('Failed to boot Full Send:', err);
    gameState.mode = 'LOADING';
    gameState.boot.phase = 'error';
    gameState.boot.label = 'LOAD FAILED';
    gameState.boot.error = (err && err.message) || 'Asset load error. Serve via: npm start';
  } finally {
    booting = false;
  }
}

authClient.connect({
  // The first sign of a stopped server: this socket closes at once.
  onSocketClosed: () => serverLink.check(),
  onAuthUpdate: handleRemoteAuthUpdate,
  onPopupBlocked: () => {
    if (gameState.mode !== 'LOADING') {
      openLoginRequiredModal();
    }
  },
});

window.__FULL_SEND__ = {
  state: gameState,
  store: playerStore,
  marketplace,
  garage,
  leaderboards,
  audio,
  menuUI,
  playDialogue: (speaker, ...pages) => playDialogueScript(dialogueFromParts(speaker, pages)),
  playDialogueFile,
  maps: MAPS,
  cups: CUPS,
  user: currentUser,
  getActiveQuiz: () => activeQuiz,
};

syncUICanvasVisibility();
scheduleLoop();
