// Fixed-timestep 60 Hz multi-car simulation engine for the Balance Simulator.
// Uses the exact shared Track, Parts, Config, Physics, and AI modules from /shared/.

import { VEHICLES, applyBuildToSpec, SPEED_TO_MPH, weatherUsesMudLayer } from '/shared/config.js';
import { tintTrackMapForWeather } from '/shared/weather-look.js';
import { MAX_TERRAIN_HEIGHT, SURFACE_TYPES, getCupById } from '/shared/track-data.js';
import { Track } from '/shared/track.js';
import { decodeTrackHeight } from '/shared/height-codec.js';
import { computeBuildStats } from '/shared/parts-data.js';
import {
  createRacer,
  spawnTrackBoulders,
  setDamageObserver,
  DAMAGE_CAUSES,
} from '/shared/physics.js';
import { stepWorld } from '/shared/sim/world-step.js';
import { simCompatHash } from '/shared/race-sim.js';
import { initAIProfile, computeAIInput } from '/shared/ai.js';
import { setAIDecisionObserver, setAITraceTick } from '/shared/ai/trace.js';
import { buildReadout } from '/shared/build-readout.js';
import { DecisionRecorder } from './decision-trace.js';

export const FIXED_DT = 1 / 60;
const TRAIL_SAMPLE_INTERVAL = 2; // Sample every 2 physics ticks (30 Hz)
const MAX_TRAIL_POINTS = 240;    // ~8 seconds of recent trail
const MAX_SIM_SECONDS = 300;     // Safety cap for Instant Finish

const SURFACE_NAME_BY_CODE = {};
for (const [name, code] of Object.entries(SURFACE_TYPES)) {
  SURFACE_NAME_BY_CODE[code] = name;
}

export function getSurfaceName(code) {
  return SURFACE_NAME_BY_CODE[code] || `CODE_${code}`;
}

function emptyCauseTable() {
  const out = {};
  for (const cause of Object.values(DAMAGE_CAUSES)) out[cause] = 0;
  return out;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

function imageToPixelData(img) {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const imgData = ctx.getImageData(0, 0, img.width, img.height);
  return {
    width: img.width,
    height: img.height,
    data: imgData.data,
    canvas: c,
  };
}

function buildRainMapCanvas(baseImg, mudPixelData) {
  const c = document.createElement('canvas');
  c.width = baseImg.width;
  c.height = baseImg.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(baseImg, 0, 0);
  // Subtle rain darkening
  ctx.fillStyle = 'rgba(12, 22, 42, 0.22)';
  ctx.fillRect(0, 0, c.width, c.height);

  if (mudPixelData) {
    const imgData = ctx.getImageData(0, 0, c.width, c.height);
    const dst = imgData.data;
    const mud = mudPixelData.data;
    const len = Math.min(dst.length, mud.length);
    for (let i = 0; i < len; i += 4) {
      if (mud[i] > 120 && mud[i + 3] > 20) {
        dst[i] = Math.round(dst[i] * 0.48 + 52);
        dst[i + 1] = Math.round(dst[i + 1] * 0.42 + 34);
        dst[i + 2] = Math.round(dst[i + 2] * 0.35 + 18);
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }
  return c;
}

/**
 * Weathers that change how cars drive (Night and Hell only change the look, so they drive as Clear):
 * rain and storm wet the pavement and load the mud overlay; snow loads the overlay and freezes water
 * into ice; a snow storm also turns every drivable surface into mud (Track.setWeather, driveSurfaceFor).
 */
export const SIM_WEATHERS = ['clear', 'rain', 'storm', 'snow', 'snowstorm'];

/**
 * The map image for a weather, as the game paints it: the rain-darkened map with mud zones for rain
 * and storms, the game's snow recolor (weather-look.js) for snow and snow storms. Built once per
 * weather and kept on the bundle. `preview` prefers the high-res preview where the weather has one.
 */
export function weatherMapCanvas(bundle, weather, { preview = false } = {}) {
  if (!bundle) return null;
  if (weather === 'rain' || weather === 'storm') {
    return preview ? (bundle.rainPreviewCanvas || bundle.rainCanvas) : bundle.rainCanvas;
  }
  if (weather === 'snow' || weather === 'snowstorm') {
    bundle.snowCanvases = bundle.snowCanvases || {};
    if (!bundle.snowCanvases[weather]) {
      const base = imageToPixelData(bundle.mapImg);
      const tinted = tintTrackMapForWeather(base, bundle.surfaceData, weather, bundle.mudData);
      const c = document.createElement('canvas');
      c.width = tinted.width;
      c.height = tinted.height;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(tinted.data), tinted.width, tinted.height), 0, 0);
      bundle.snowCanvases[weather] = c;
    }
    return bundle.snowCanvases[weather];
  }
  return preview ? (bundle.previewImg || bundle.mapImg) : bundle.mapImg;
}

export class BalanceSimEngine {
  constructor() {
    this.mapBundle = null; // { source, mapDef, mapImg, rainCanvas, surfaceData, heightObj, mudData, sceneryData }
    this.track = null;
    this.weather = 'clear'; // one of SIM_WEATHERS
    this.bouldersEnabled = true;
    this.collisionsEnabled = false;
    this.sharedBoulders = [];
    this.totalLaps = 3;
    this.seed = 1337;

    this.state = 'idle'; // 'idle' | 'running' | 'paused' | 'finished'
    this.raceTime = 0;
    this.tickCount = 0;
    this.particles = [];

    // Array of { entry, stats, spec, racer, telemetry, trail }
    this.simCars = [];

    // NPC decision trace (read-only observer of the shared AI; off unless the panel turns it on).
    this.trace = new DecisionRecorder();
  }

  setTraceEnabled(enabled) {
    this.trace.enabled = Boolean(enabled);
  }

  setSeed(seed) {
    const n = Math.floor(Number(seed));
    this.seed = Number.isFinite(n) && n > 0 ? n : 1337;
  }

  async loadMap(source, mapId) {
    const resp = await fetch(`/api/maps/${encodeURIComponent(source)}/${encodeURIComponent(mapId)}`);
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${resp.status}`);
    }
    const payload = await resp.json();
    const { mapDef, layerUrls } = payload;

    if (!layerUrls.map || !layerUrls.surface || !layerUrls.height) {
      throw new Error(`Map '${mapId}' is missing required PNG layers (map/surface/height).`);
    }

    const [mapImg, previewImg, surfImg, heightImg, mudImg, sceneryImg] = await Promise.all([
      loadImage(layerUrls.map),
      layerUrls.preview ? loadImage(layerUrls.preview).catch(() => null) : Promise.resolve(null),
      loadImage(layerUrls.surface),
      loadImage(layerUrls.height),
      layerUrls.mud ? loadImage(layerUrls.mud).catch(() => null) : Promise.resolve(null),
      layerUrls.scenery ? loadImage(layerUrls.scenery).catch(() => null) : Promise.resolve(null),
    ]);

    const surfaceData = imageToPixelData(surfImg);
    const heightRaw = imageToPixelData(heightImg);
    const mudData = mudImg ? imageToPixelData(mudImg) : null;
    const sceneryData = sceneryImg ? imageToPixelData(sceneryImg) : null;

    const heightObj = decodeTrackHeight(heightRaw, mapDef);

    const rainCanvas = buildRainMapCanvas(mapImg, mudData);
    const rainPreviewCanvas = previewImg ? buildRainMapCanvas(previewImg, mudData) : rainCanvas;

    this.mapBundle = {
      source,
      mapDef,
      mapImg,
      previewImg,
      rainCanvas,
      rainPreviewCanvas,
      surfaceData,
      heightObj,
      mudData,
      sceneryData,
    };
    this.totalLaps = mapDef.laps || 3;
    this.rebuildTrack();
    return this.mapBundle;
  }

  setWeather(weather) {
    this.weather = SIM_WEATHERS.includes(weather) ? weather : 'clear';
    if (this.mapBundle) {
      this.rebuildTrack();
    }
  }

  setBouldersEnabled(enabled) {
    this.bouldersEnabled = Boolean(enabled);
  }

  setCollisionsEnabled(enabled) {
    this.collisionsEnabled = Boolean(enabled);
  }

  setTotalLaps(laps) {
    const n = Math.max(1, Math.min(20, Math.round(Number(laps) || 3)));
    this.totalLaps = n;
  }

  rebuildTrack() {
    if (!this.mapBundle) return;
    const { surfaceData, heightObj, mapDef, mudData, sceneryData } = this.mapBundle;
    const activeMud = weatherUsesMudLayer(this.weather) ? mudData : null;
    this.track = new Track(surfaceData, heightObj, mapDef, activeMud, sceneryData);
    // Wet pavement, ice on water and snow-storm mud, exactly as a race in this weather sets them.
    this.track.setWeather(this.weather);
  }

  /**
   * Prepare / reset all cars at the exact same starting slot with zero collisions
   * and normalized AI profiles so builds are compared purely on physics & parts.
   */
  setupRace(carEntries) {
    if (!this.track) return;
    this.raceTime = 0;
    this.tickCount = 0;
    this.particles = [];
    this.state = 'idle';
    this.trace.reset();

    const grid = this.collisionsEnabled
      ? this.track.getStartGrid(Math.max(1, carEntries.length))
      : this.track.getStartGrid(1);
    this.sharedBoulders = (this.collisionsEnabled && this.bouldersEnabled)
      ? spawnTrackBoulders(this.track, this.seed)
      : [];

    this.simCars = carEntries.map((entry, idx) => {
      const slot = this.collisionsEnabled ? (grid[idx] || grid[0]) : grid[0];
      const initZ = this.track.getHeightAt(slot.x, slot.y);
      const stats = computeBuildStats(entry.build);
      const spec = applyBuildToSpec(VEHICLES[0], stats);
      const readout = buildReadout(stats, spec);
      const racer = createRacer(spec, slot, false, idx, initZ, 'AUTO', {
        build: entry.build,
        baseSpec: VEHICLES[0],
        seed: this.seed,
      });
      racer.vehicleId = entry.id;
      racer.name = entry.name;

      // Use per-car driver skill (defaults to 1.05 Blue Square Std class), with
      // slotIndex = 2 (standard 1.00 baseline tier) and neutral lane so slot order never biases results.
      const driverSkill = Number.isFinite(Number(entry.driverSkill))
        ? Math.max(0.80, Math.min(1.25, Number(entry.driverSkill)))
        : 1.05;
      initAIProfile(racer, 2, driverSkill, this.seed);
      if (driverSkill < 1.0) {
        racer.ai.skill = driverSkill;
      }
      racer.ai.preferredLane = 0;
      racer.ai.currentLane = 0;
      racer.ai.boostCooldown = 0.7;
      if ('driftBoostCooldown' in racer.ai) {
        racer.ai.driftBoostCooldown = 0.4;
      }

      // In standard collision mode, all cars share one world boulder set;
      // in ghost/no-collision mode, each car gets its own independent copy of track boulders.
      const boulders = this.collisionsEnabled
        ? this.sharedBoulders
        : (this.bouldersEnabled ? spawnTrackBoulders(this.track, this.seed) : []);

      const startSurface = this.track.getSurfaceAt(slot.x, slot.y);
      racer.surface = startSurface;

      return {
        carId: entry.id,
        entry,
        stats,
        spec,
        readout,
        racer,
        boulders,
        trail: [
          {
            x: racer.x,
            y: racer.y,
            mph: 0,
            integrity: 100,
            boosting: false,
            drifting: false,
            airborne: false,
            surface: startSurface,
          },
        ],
        telemetry: {
          mph: 0,
          maxMph: 0,
          speedSum: 0,
          paveSpeedSum: 0,
          paveFrames: 0,
          offroadSpeedSum: 0,
          offroadFrames: 0,
          surfaceStats: {}, // surfaceName -> { frames, speedSum }
          driftFrames: 0,
          manualBoostFrames: 0,
          padBoostFrames: 0,
          brakeFrames: 0,
          fourWdToggles: 0,
          boulderHits: 0,
          // Every integrity loss, by cause, from the simulation's single damage path (resolveDamage).
          damageByCause: emptyCauseTable(),
          damageEvents: emptyCauseTable(),
          partBreakRestore: 0,
          crestLiftFrames: 0,
          airTimeTotal: 0,
          airEvents: 0,
          wasAirborne: false,
          wallHits: 0,
          otherDmg: 0,
          boostDmg: 0,
          pitHeal: 0,
          branchFrames: 0,
          totalFrames: 0,
          lastProgress: 0,
          lastLapRecorded: 1,
          lastLapStartTime: 0,
          lapTimes: [],
          wreckReason: '',
          slope: 0,
        },
      };
    });
  }

  /**
   * Advance the simulation by one fixed 1/60s physics tick.
   * Cars have NO collision with each other and do not see each other in AI avoidance.
   */
  stepTick() {
    if (!this.track || this.simCars.length === 0) return false;

    let anyActive = false;
    this.tickCount++;
    const sampleTrailNow = this.tickCount % TRAIL_SAMPLE_INTERVAL === 0;
    const allRacers = this.simCars.map((sc) => sc.racer);
    const bySim = new Map(this.simCars.map((sc) => [sc.racer, sc]));
    const stepped = [];

    // Inputs are computed inside stepWorld, just before each car steps, as in a race.
    const inputFor = (r) => {
      const sc = bySim.get(r);
      if (!sc || r.finished || r.exploded) return null;
      anyActive = true;
      const t = sc.telemetry;
      t.lastProgress = r.totalProgress;
      // In collision mode, pass allRacers so bots exhibit real traffic awareness;
      // in ghost mode, pass [r] so cars never swerve for each other.
      const visibleRacers = this.collisionsEnabled ? allRacers : [r];
      const activeBoulders = this.collisionsEnabled ? this.sharedBoulders : sc.boulders;
      const input = computeAIInput(r, this.track, visibleRacers, null, FIXED_DT, this.totalLaps, activeBoulders);
      if (input.toggle4wd) t.fourWdToggles++;
      stepped.push({
        sc, input,
        prevInt: r.integrity, prevX: r.x, prevY: r.y, prevZ: r.z,
      });
      return input;
    };

    // Damage by cause, straight from resolveDamage (the one path every integrity loss takes).
    setDamageObserver((racer, cause, amount) => {
      const sc = bySim.get(racer);
      if (!sc) return;
      const t = sc.telemetry;
      t.damageByCause[cause] = (t.damageByCause[cause] || 0) + amount;
      t.damageEvents[cause] = (t.damageEvents[cause] || 0) + 1;
      if (cause === DAMAGE_CAUSES.BOOST) t.boostDmg += amount;
      else t.otherDmg += amount;
      if (cause === DAMAGE_CAUSES.WALL || cause === DAMAGE_CAUSES.FLANK) t.wallHits++;
      if (cause === DAMAGE_CAUSES.BOULDER) t.boulderHits++;
    });
    if (this.trace.enabled) {
      const raceTime = this.raceTime;
      setAITraceTick(this.tickCount);
      setAIDecisionObserver((racer, kind, data) => {
        const sc = bySim.get(racer);
        if (sc) this.trace.record(sc.carId, kind, data, this.tickCount, raceTime);
      });
    }
    try {
      if (this.collisionsEnabled) {
        stepWorld(
          { racers: allRacers, track: this.track, boulders: this.sharedBoulders, raceTime: this.raceTime, totalLaps: this.totalLaps },
          inputFor,
          { dt: FIXED_DT, particles: this.particles },
        );
      } else {
        // Ghost mode: every car runs alone on its own copy of the track boulders.
        for (const sc of this.simCars) {
          stepWorld(
            { racers: [sc.racer], track: this.track, boulders: sc.boulders, raceTime: this.raceTime, totalLaps: this.totalLaps },
            inputFor,
            { dt: FIXED_DT, particles: this.particles, collide: false },
          );
        }
      }
    } finally {
      setDamageObserver(null);
      setAIDecisionObserver(null);
    }

    for (const step of stepped) {
      const { sc, input, prevInt, prevX, prevY, prevZ } = step;
      const r = sc.racer;
      const t = sc.telemetry;

      // Keep particle array bounded
      if (this.particles.length > 200) {
        this.particles.length = 0;
      }

      // Integrity gains are not damage: pit-strip repair, or the restore after a part breaks.
      // (Losses are counted by cause in the damage observer above.)
      const gained = r.integrity - prevInt;
      if (gained > 0) {
        if (r.surface === SURFACE_TYPES.PIT_STRIP) t.pitHeal += gained;
        else t.partBreakRestore += gained;
      }
      // The AI lifting off (or braking) for a crest or drop it would land too hard from.
      if (r.ai && r.ai.crestSafeSpeed > 0 && input.throttle <= 0) t.crestLiftFrames++;

      if (r.airborne) {
        t.airTimeTotal += FIXED_DT;
        if (!t.wasAirborne) t.airEvents++;
      }
      t.wasAirborne = Boolean(r.airborne);

      t.totalFrames++;
      if (r.ai && r.ai.activeBranchIdx >= 0) {
        t.branchFrames++;
      }

      const mph = r.speed * SPEED_TO_MPH;
      t.mph = mph;
      t.speedSum += r.speed;
      if (mph > t.maxMph) t.maxMph = mph;

      const isDriftingNow = Boolean(r.wasDrifting || (input.drift && !r.airborne && r.speed > 35));
      if (isDriftingNow) t.driftFrames++;
      if (r.manualBoosting) t.manualBoostFrames++;
      if (r.boostTimer > 0) t.padBoostFrames++;
      if (input.brake > 0.1) t.brakeFrames++;

      const surfName = getSurfaceName(r.surface);
      let ss = t.surfaceStats[surfName];
      if (!ss) {
        ss = { frames: 0, speedSum: 0 };
        t.surfaceStats[surfName] = ss;
      }
      ss.frames++;
      ss.speedSum += r.speed;

      const distXY = Math.hypot(r.x - prevX, r.y - prevY);
      t.slope = distXY > 0.01 ? (r.z - prevZ) / distXY : 0;

      if (r.surface === SURFACE_TYPES.PAVEMENT || r.surface === SURFACE_TYPES.START_FINISH) {
        t.paveSpeedSum += r.speed;
        t.paveFrames++;
      } else if (
        r.surface === SURFACE_TYPES.DIRT ||
        r.surface === SURFACE_TYPES.ROCKS ||
        r.surface === SURFACE_TYPES.OFFROAD ||
        r.surface === SURFACE_TYPES.MUD
      ) {
        t.offroadSpeedSum += r.speed;
        t.offroadFrames++;
      }

      // Lap split recording
      const currentLap = r.lap || 1;
      if (currentLap > t.lastLapRecorded) {
        const lapSplit = (this.raceTime + FIXED_DT) - t.lastLapStartTime;
        t.lapTimes.push(lapSplit);
        t.lastLapStartTime = this.raceTime + FIXED_DT;
        t.lastLapRecorded = currentLap;
      }

      if (r.finished && !r.exploded && t.lapTimes.length < this.totalLaps) {
        const finalSplit = (r.finishTime || (this.raceTime + FIXED_DT)) - t.lastLapStartTime;
        t.lapTimes.push(finalSplit);
      }

      if (r.exploded) {
        t.wreckReason = r.dnfReason
          ? String(r.dnfReason).toUpperCase()
          : (r.surface === SURFACE_TYPES.OUT_OF_BOUNDS ? 'OOB' : 'WRECK');
        t.mph = 0;
      }

      if (sampleTrailNow || r.finished || r.exploded) {
        sc.trail.push({
          x: r.x,
          y: r.y,
          mph,
          integrity: Math.max(0, Math.min(100, r.integrity)),
          boosting: Boolean(r.manualBoosting || r.boostTimer > 0),
          drifting: Boolean(r.wasDrifting || (input.drift && !r.airborne && r.speed > 35)),
          airborne: Boolean(r.airborne),
          surface: r.surface,
        });
        if (sc.trail.length > MAX_TRAIL_POINTS) {
          sc.trail.shift();
        }
      }
    }

    if (anyActive) {
      this.raceTime += FIXED_DT;
    }

    // Check if all cars are done or time cap reached
    const allDone = this.simCars.every((sc) => sc.racer.finished || sc.racer.exploded);
    if (allDone || this.raceTime >= MAX_SIM_SECONDS) {
      this.state = 'finished';
      return false;
    }
    return true;
  }

  /**
   * Synchronously simulate the remainder of the race to completion (up to MAX_SIM_SECONDS).
   */
  runToFinish() {
    if (!this.track || this.simCars.length === 0) return;
    this.state = 'running';
    let guard = Math.ceil((MAX_SIM_SECONDS - this.raceTime) / FIXED_DT) + 10;
    while (guard-- > 0 && this.stepTick()) {
      // advance until all cars finish/wreck or cap reached
    }
    this.state = 'finished';
  }

  getCarById(carId) {
    return this.simCars.find((sc) => sc.carId === carId) || null;
  }

  getStandings() {
    return [...this.simCars].sort((a, b) => {
      const ra = a.racer;
      const rb = b.racer;
      const aFin = ra.finished && !ra.exploded;
      const bFin = rb.finished && !rb.exploded;
      if (aFin !== bFin) return aFin ? -1 : 1;
      if (aFin && bFin) return (ra.finishTime || 0) - (rb.finishTime || 0);
      if (ra.exploded !== rb.exploded) return ra.exploded ? 1 : -1;
      const pa = ra.exploded ? a.telemetry.lastProgress : ra.totalProgress;
      const pb = rb.exploded ? b.telemetry.lastProgress : rb.totalProgress;
      return pb - pa;
    });
  }

  /**
   * Build a structured, compact JSON report optimized for AI / LLM balance analysis.
   */
  exportAnalysisJSON() {
    const r2 = (n) => Number((Number(n) || 0).toFixed(2));
    const r1 = (n) => Number((Number(n) || 0).toFixed(1));
    const standings = this.getStandings();
    const mapDef = this.mapBundle ? this.mapBundle.mapDef : null;
    const parTime = mapDef?.parTime || null;

    const finishers = standings.filter((sc) => sc.racer.finished && !sc.racer.exploded);
    const leaderTime = finishers.length > 0 ? finishers[0].racer.finishTime : null;
    const lastFinisherTime = finishers.length > 0 ? finishers[finishers.length - 1].racer.finishTime : null;

    let fastestLap = null;

    const carsReport = standings.map((sc, idx) => {
      const r = sc.racer;
      const t = sc.telemetry;
      const s = sc.stats;
      const spec = sc.spec;
      const finished = Boolean(r.finished && !r.exploded);
      const status = finished ? 'FINISHED' : (r.exploded ? 'WRECKED' : 'DNF');

      const bestLapSec = t.lapTimes.length > 0 ? Math.min(...t.lapTimes) : null;
      if (bestLapSec != null && (!fastestLap || bestLapSec < fastestLap.timeSec)) {
        fastestLap = { car: sc.entry.name, timeSec: r2(bestLapSec) };
      }

      const surfaceBreakdown = {};
      for (const [surfName, info] of Object.entries(t.surfaceStats)) {
        if (info.frames <= 0) continue;
        surfaceBreakdown[surfName] = {
          timeSec: r2(info.frames * FIXED_DT),
          sharePct: t.totalFrames > 0 ? r1((info.frames / t.totalFrames) * 100) : 0,
          avgMph: r1((info.speedSum / info.frames) * SPEED_TO_MPH),
        };
      }

      // Collect required & optional parts cleanly
      const requiredParts = {};
      const optionalParts = [];
      for (const [k, v] of Object.entries(sc.entry.build.parts || {})) {
        if (k === 'options') {
          for (const opt of Array.isArray(v) ? v : []) {
            if (opt && opt.partId) {
              optionalParts.push({ partId: opt.partId, quality: opt.quality || 'STANDARD' });
            }
          }
        } else if (v && v.partId) {
          requiredParts[k] = { partId: v.partId, quality: v.quality || 'STANDARD' };
        }
      }

      // Check parts broken during the race on liveBuild
      const brokenInRace = [];
      if (r.liveBuild && r.liveBuild.parts) {
        for (const [k, v] of Object.entries(r.liveBuild.parts)) {
          if (Array.isArray(v)) {
            for (const item of v) {
              if (item && item.broken) brokenInRace.push(item.partId);
            }
          } else if (v && v.broken) {
            brokenInRace.push(`${k}:${v.partId}`);
          }
        }
      }

      const progressLaps = r.exploded ? t.lastProgress : r.totalProgress;

      return {
        rank: idx + 1,
        name: sc.entry.name,
        status,
        timing: {
          finishTimeSec: finished ? r2(r.finishTime) : null,
          gapToLeaderSec: finished && leaderTime != null ? r2(r.finishTime - leaderTime) : null,
          deltaVsParSec: finished && parTime != null ? r2(r.finishTime - parTime) : null,
          progressLaps: r2(progressLaps),
          progressPct: r1((progressLaps / Math.max(1, this.totalLaps)) * 100),
          lapTimesSec: t.lapTimes.map((lt) => r2(lt)),
          bestLapSec: bestLapSec != null ? r2(bestLapSec) : null,
        },
        speed: {
          gearedTopMph: r1((spec.gearedTopSpeed ?? spec.topSpeed) * SPEED_TO_MPH),
          ratedTopMph: r1(spec.topSpeed * SPEED_TO_MPH),
          peakMph: r1(t.maxMph),
          avgMph: t.totalFrames > 0 ? r1((t.speedSum / t.totalFrames) * SPEED_TO_MPH) : 0,
          avgPavementMph: t.paveFrames > 0 ? r1((t.paveSpeedSum / t.paveFrames) * SPEED_TO_MPH) : 0,
          avgOffroadMph: t.offroadFrames > 0 ? r1((t.offroadSpeedSum / t.offroadFrames) * SPEED_TO_MPH) : 0,
        },
        durability: {
          finalIntegrityPct: Math.max(0, Math.round(r.integrity)),
          terrainAndImpactDmg: r1(t.otherDmg),
          boostWearDmg: r1(t.boostDmg),
          pitHeal: r1(t.pitHeal),
          partBreakRestore: r1(t.partBreakRestore),
          damageByCause: Object.fromEntries(Object.entries(t.damageByCause).filter(([, v]) => v >= 0.05).map(([k, v]) => [k, r1(v)])),
          damageEvents: Object.fromEntries(Object.entries(t.damageEvents).filter(([, v]) => v > 0)),
          wallHits: t.wallHits,
          wreckReason: t.wreckReason || null,
          brokenPartsInRace: brokenInRace,
        },
        driving: {
          driverSkill: r2(r.ai ? r.ai.difficulty : (sc.entry.driverSkill ?? 1.05)),
          effectiveAiSkill: r2(r.ai ? r.ai.skill : 1.0),
          driftBoostAggression: r2(r.ai && Number.isFinite(r.ai.driftBoostAggression) ? r.ai.driftBoostAggression : 0),
          driftTimeSec: r2(t.driftFrames * FIXED_DT),
          manualBoostTimeSec: r2(t.manualBoostFrames * FIXED_DT),
          padBoostTimeSec: r2(t.padBoostFrames * FIXED_DT),
          brakeTimeSec: r2(t.brakeFrames * FIXED_DT),
          crestLiftTimeSec: r2(t.crestLiftFrames * FIXED_DT),
          fourWdToggles: t.fourWdToggles,
          boulderHits: t.boulderHits,
          airEvents: t.airEvents,
          airTimeSec: r2(t.airTimeTotal),
          branchTimeSec: r2(t.branchFrames * FIXED_DT),
          branchSharePct: t.totalFrames > 0 ? r1((t.branchFrames / t.totalFrames) * 100) : 0,
          branchDecisions: r.ai && r.ai.branchDecisions ? { ...r.ai.branchDecisions } : {},
          surfaceBreakdown,
        },
        build: {
          chassisId: sc.entry.build.chassisId,
          chassisQuality: sc.entry.build.chassisQuality || 'STANDARD',
          totalWeightLbs: s.totalWeight,
          maxWeightLbs: s.maxWeight,
          weightRatio: r2(s.weightRatio),
          isOverweight: Boolean(s.isOverweight),
          drivetrainMode: s.drivetrainMode,
          transmissionMode: s.transmissionMode,
          maxGears: s.maxGears,
          stars: { ...s.stars },
          rawTotals: Object.fromEntries(
            Object.entries(s.totals).map(([k, v]) => [k, r2(v)])
          ),
          norms: {
            handling: r2(s.handlingNorm),
            lift: r2(s.liftNorm),
            power: r2(s.powerNorm),
            torque: r2(s.torqueNorm),
          },
          armorPct: {
            lift: Math.round(s.liftArmor * 100),
            impact: Math.round(s.impactArmor * 100),
            wear: Math.round(s.wearArmor * 100),
          },
          // Soft caps: raw points, effective norm and the gain from one more point.
          statDetails: s.statDetails
            ? Object.fromEntries(Object.entries(s.statDetails).map(([k, d]) => [k, { raw: r2(d.raw), effective: r2(d.effective), marginal: r2(d.marginal) }]))
            : null,
          mechProfile: Object.fromEntries((sc.readout?.mech || []).map((m) => [m.field, r2(m.value)])),
          chassisPhysical: s.chassisPhysical || null,
          requiredParts,
          optionalParts,
        },
        // What the build physically is (physics v5), from the same functions the racer step uses.
        physics: sc.readout ? {
          massRel: r2(sc.readout.mass),
          powerP: Math.round(sc.readout.power),
          torqueT: r1(sc.readout.torque),
          cda: r2(sc.readout.cda),
          downforce: r2(sc.readout.downforce),
          downforceGripAtTopPct: r1(sc.readout.downforceLoadAtTop * 100),
          launchAccel: r1(sc.readout.launchAccel),
          grip: Object.fromEntries(Object.entries(sc.readout.grip).map(([k, v]) => [k, r2(v)])),
          maxClimbGradePct: Object.fromEntries(Object.entries(sc.readout.climb).map(([k, v]) => [k, r1(v * 100)])),
          sustainedMph: Object.fromEntries(Object.entries(sc.readout.sustainedMph).map(([k, v]) => [k, r1(v)])),
          brakeDecel: { at60Mph: r1(sc.readout.brakeDecel.at60Mph), atTop: r1(sc.readout.brakeDecel.atTop) },
          crestHoldMph: Object.fromEntries(Object.entries(sc.readout.crestHoldMph).map(([k, v]) => [`r${k}`, Number.isFinite(v) ? r1(v) : null])),
          landingSafeSpeed: r1(sc.readout.landingSafeSpeed),
        } : null,
      };
    });

    const avgFinishTimeSec = finishers.length > 0
      ? r2(finishers.reduce((sum, sc) => sum + sc.racer.finishTime, 0) / finishers.length)
      : null;

    return {
      schema: 'full-send-balance-sim/v2',
      exportedAt: new Date().toISOString(),
      meta: {
        simCompatHash: simCompatHash(),
        map: mapDef
          ? {
              id: mapDef.id,
              name: mapDef.name,
              source: this.mapBundle.source,
              cup: mapDef.cup || null,
              sizePx: mapDef.size || 1024,
              laps: this.totalLaps,
              parTimeSec: parTime,
              maxHeight: mapDef.maxHeight || MAX_TERRAIN_HEIGHT,
              branchCount: (mapDef.branches || []).length,
            }
          : null,
        weather: this.weather,
        bouldersEnabled: this.bouldersEnabled,
        seed: this.seed,
        collisionsEnabled: this.collisionsEnabled,
        sameStartSlot: !this.collisionsEnabled,
        aiDifficulty: (mapDef && getCupById(mapDef.cup)?.aiDifficulty) || 1.0,
        simDurationSec: r2(this.raceTime),
        carCount: carsReport.length,
      },
      summary: {
        winner: finishers.length > 0 ? finishers[0].entry.name : null,
        leaderTimeSec: leaderTime != null ? r2(leaderTime) : null,
        spreadSec: leaderTime != null && lastFinisherTime != null ? r2(lastFinisherTime - leaderTime) : null,
        avgFinishTimeSec,
        finishersCount: finishers.length,
        wrecksCount: standings.filter((sc) => sc.racer.exploded).length,
        fastestLap,
        overweightCars: carsReport.filter((c) => c.build.isOverweight).map((c) => c.name),
        rankOrder: carsReport.map((c) => ({
          rank: c.rank,
          name: c.name,
          chassisId: c.build.chassisId,
          status: c.status,
          finishTimeSec: c.timing.finishTimeSec,
          gapSec: c.timing.gapToLeaderSec,
          integrityPct: c.durability.finalIntegrityPct,
          avgMph: c.speed.avgMph,
        })),
      },
      cars: carsReport,
    };
  }
}
