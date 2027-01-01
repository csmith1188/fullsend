import crypto from 'crypto';
import { WebSocketServer, WebSocket } from 'ws';
import {
  VEHICLES,
  TOTAL_LAPS,
  getRaceStartTimer,
  RACE_GRID_SIZE,
  TOURNAMENT_POINTS,
  DNF_REASONS,
  applyBuildToSpec,
  buildAiRacerSpec,
  selectBalancedAiVehicles,
} from '../public/src/config.js';
import {
  CUPS,
  getCupById,
  getCupClassById,
  getMapsByCup,
  getTournamentLaps,
} from '../public/src/track-data.js';
import { computeBuildStats, getBuildColorIdx, checkBuildClassEligibility } from '../public/src/parts-data.js';
import { sortSlotLabels } from '../public/src/part-order.js';
import { detachRaceExtras } from '../public/src/race-extras.js';
import {
  createRacer,
  restingHeightAt,
  spawnTrackBoulders,
} from '../public/src/physics.js';
import { stepWorld } from '../public/src/sim/world-step.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';
import { prepareRouteBakes } from '../public/src/route-bake.js';
import { convertLegacyBuild } from './legacy-parts.mjs';
import { normalizeRaceInput, checkSimCompat, reissueRaceDescriptor } from '../public/src/race-sim.js';
import { stampTrackDigest } from './replay-verifier.mjs';
import { PrivateRaceRoom } from './private-race-room.mjs';
import {
  SNAPSHOT_EVERY_TICKS,
  FINISH_GRACE_SEC,
  MAX_RACE_TIME_SEC,
  serializeRacerSnapshot as serializeRacerSnapshotCore,
  serializeBouldersSnapshot,
  ServerInputRecorder,
  stepHumanFinishWindow,
  extrapolateUnfinishedRacersSliced,
} from './race-room-core.mjs';
import { recordServerRaceLeaderboardEntry } from './leaderboard-service.mjs';
import { loadServerTrack } from './track-loader.mjs';
import {
  loadPlayerSave,
  makeStarterBuild,
  selectActiveBuild,
  recordTournamentWin,
  commitBrokenPartUids,
  pitGirlRepairSingleBrokenRequiredPart,
  assertCareerAction,
  commitMapRecord,
} from './player-service.mjs';

const MAX_PLAYERS = RACE_GRID_SIZE;
const MIN_PLAYERS = 2;
const WAIT_FOR_MORE_MS = 15000;
const FIXED_DT = 1 / 60;
const MAX_INPUTS_PER_SEC = 180;
const WS_MAX_PAYLOAD_BYTES = 16 * 1024;
const ROUND_INTERMISSION_MS = 10000;

const LIVERY_RGB = [
  [45, 165, 255],
  [245, 62, 54],
  [255, 198, 36],
  [62, 224, 96],
  [186, 86, 255],
  [255, 128, 36],
];

function sendJson(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors on closing sockets
    }
  }
}

function isRacerDone(r) {
  return Boolean(r && (r.finished || r.exploded));
}

function serializeRacerSnapshot(r) {
  return {
    id: r.id,
    x: r.x,
    y: r.y,
    z: r.z,
    groundZ: r.groundZ,
    vx: r.vx,
    vy: r.vy,
    vz: r.vz,
    heading: r.heading,
    speed: r.speed,
    visualYaw: r.visualYaw,
    bounceOffset: r.bounceOffset,
    bouncePhase: r.bouncePhase,
    airborne: r.airborne,
    airTime: r.airTime,
    recentClimbVz: r.recentClimbVz,
    landingBoostFlash: r.landingBoostFlash,
    prevFwdSlope: r.prevFwdSlope,
    inclineDamageCooldown: r.inclineDamageCooldown,
    collisionDamageCooldown: r.collisionDamageCooldown,
    exploded: r.exploded,
    explodeTimer: r.explodeTimer,
    dnfReason: r.dnfReason || null,
    disconnected: Boolean(r.disconnected),
    surface: r.surface,
    integrity: r.integrity,
    recharging: r.recharging,
    boostTimer: r.boostTimer,
    boostPadCooldown: r.boostPadCooldown,
    manualBoosting: r.manualBoosting,
    wasDrifting: r.wasDrifting,
    driftExitTimer: r.driftExitTimer,
    rumble: r.rumble,
    controllerRumble: r.controllerRumble || 0,
    gear: r.gear,
    maxGears: r.maxGears || 4,
    inReverse: Boolean(r.inReverse),
    rpm: r.rpm,
    shiftCooldown: r.shiftCooldown,
    autoReverseTimer: r.autoReverseTimer ?? -1,
    fourWdEngaged: Boolean(r.fourWdEngaged),
    drivetrainCooldown: r.drivetrainCooldown || 0,
    drivetrainMode: r.drivetrainMode || (r.spec && r.spec.drivetrainMode) || 'AWD',
    lostGear: r.lostGear ?? null,
    tireDragSide: r.tireDragSide || 0,
    suspensionBrokenEnd: r.suspensionBrokenEnd || 0,
    axleBrokenEnd: r.axleBrokenEnd || 0,
    stuckSteer: r.stuckSteer ?? null,
    engineBroken: Boolean(r.spec && r.spec.engineBroken),
    noPowerOutput: Boolean(r.spec && r.spec.noPowerOutput),
    steeringBroken: Boolean(r.spec && r.spec.steeringBroken),
    frontBrakesBroken: Boolean(r.spec && r.spec.frontBrakesBroken),
    rearBrakesBroken: Boolean(r.spec && r.spec.rearBrakesBroken),
    tiresBroken: Boolean(r.spec && r.spec.tiresBroken),
    suspensionBroken: Boolean(r.spec && r.spec.suspensionBroken),
    wearArmor: r.spec ? (r.spec.wearArmor || 0) : 0,
    liftArmor: r.spec ? (r.spec.liftArmor || 0) : 0,
    liftFactor: r.spec ? (r.spec.liftFactor ?? 0.5) : 0.5,
    capabilities: (r._partHooks && r._partHooks.capabilities) || r.capabilities || (r.spec && r.spec.capabilities) || {},
    hasLightBar: Boolean(r.hasLightBar),
    hasCucarachaHorn: Boolean(r.hasCucarachaHorn),
    hasSnorkel: Boolean(r.hasSnorkel),
    brokenPartLabels: Array.isArray(r.brokenPartLabels) ? r.brokenPartLabels : [],
    pitRepairs: r.pitRepairs || 0,
    splineIdx: r.splineIdx,
    trackT: r.trackT,
    lap: r.lap,
    sectorPassed: r.sectorPassed,
    totalProgress: r.totalProgress,
    startedRace: r.startedRace,
    finished: r.finished,
    finishTime: r.finishTime,
    lapStartTime: r.lapStartTime,
    bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
    wrongWay: r.wrongWay,
    rank: r.rank,
  };
}

class OnlineRaceRoom {
  constructor(id, humanEntries, options, onClose) {
    this.id = id;
    this.onClose = onClose;
    this.mode = (options && options.mode === 'tournament') ? 'tournament' : 'single';
    this.cup = this.mode === 'tournament' ? (options.cup || getCupById('blue-square')) : null;
    this.cupClass = getCupClassById(options && (options.classId || (options.cupClass && options.cupClass.id)));
    this.classId = this.cupClass.id;
    this.entryFee = 0;
    this.dbGet = options && options.dbGet ? options.dbGet : null;
    this.dbRun = options && options.dbRun ? options.dbRun : null;
    this.dbAll = options && options.dbAll ? options.dbAll : null;
    this.seed = crypto.randomBytes(4).readUInt32BE(0) || 1;
    this.inputRecorder = new ServerInputRecorder();
    this.finishLatched = false;
    this.humansDoneNotified = false;
    const singleMapPool = getMapsByCup('blue-square');
    this.maps = this.mode === 'tournament'
      ? getMapsByCup(this.cup.id)
      : [singleMapPool[Math.floor(Math.random() * singleMapPool.length)]];
    this.round = 0;
    this.totalRounds = this.maps.length;
    this.mapDef = this.maps[0];
    // Weather rolls removed — online races always run clear; lighting is time-of-day when applicable.
    this.isRain = false;
    this.track = loadServerTrack(this.mapDef, this.isRain);
    this.totalLaps = this.mode === 'tournament'
      ? getTournamentLaps(this.cup, this.mapDef)
      : (this.mapDef.laps || TOTAL_LAPS);
    this.phase = 'COUNTDOWN'; // COUNTDOWN | RACING | INTERMISSION | FINISHED
    this.countdownTimer = getRaceStartTimer(true); // online rooms are always contests or tournaments
    this.raceTime = 0;
    this.finishGraceTimer = null;
    this.intermissionTimer = null;
    this.tickCount = 0;
    this.closed = false;

    this.clients = new Map(); // racerId -> clientEntry
    this.racers = [];
    this.roster = [];
    this.boulders = spawnTrackBoulders(this.track);
    this.dummyParticles = [];
    this.tournamentStandings = new Map(); // racerId -> { id, displayName, buildName, isHuman, points }

    this._setupRacers(humanEntries);
    this._warmRouteCosts();
    this._broadcastMatchStart();

    this.lastHrMs = performance.now();
    this.accumulator = 0;
    this.interval = setInterval(() => this._loopStep(), 16);
  }

  _setupRacers(humanEntries) {
    const grid = this.track.getStartGrid(MAX_PLAYERS);
    const cupDef = getCupById(this.mapDef.cup);
    const aiDifficulty = (cupDef && cupDef.aiDifficulty) || 1.0;

    // Shuffle human grid order slightly among the front slots for fairness
    const humans = [...humanEntries];
    for (let i = humans.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [humans[i], humans[j]] = [humans[j], humans[i]];
    }

    const humanChassisIds = humans.map(
      (h) => (h.build && h.build.chassisId) || (h.stats && h.stats.body) || 'suv_4dr'
    );
    const aiVehicles = selectBalancedAiVehicles(humanChassisIds, MAX_PLAYERS);
    let aiVehicleIdx = 0;
    for (let slotIdx = 0; slotIdx < MAX_PLAYERS; slotIdx++) {
      const slot = grid[slotIdx];
      const initialZ = restingHeightAt(this.track, slot.x, slot.y, slot.heading);

      if (slotIdx < humans.length) {
        const h = humans[slotIdx];
        const racerId = `human_${slotIdx}_${h.clientId}`;
        const vehicleId = `online_${racerId}`;
        const baseSpec = { ...VEHICLES[0], id: vehicleId, name: h.buildName, color: h.color };
        const spec = applyBuildToSpec(baseSpec, h.stats);
        const racer = createRacer(spec, slot, true, slotIdx, initialZ, h.stats.transmissionMode, {
          build: h.build || null,
          baseSpec,
          seed: this.seed || Math.floor(Math.random() * 0x7fffffff),
        });
        racer.id = racerId;
        racer.vehicleId = vehicleId;
        racer.isHuman = true;
        racer.disconnected = false;
        racer.displayName = h.username;
        racer.buildName = h.buildName;
        racer.body = h.stats.body || 'suv';
        racer.color = h.color;

        this.racers.push(racer);
        this.clients.set(racerId, {
          clientId: h.clientId,
          userId: h.userId,
          build: h.build || null,
          buildId: h.buildId || null,
          racerId,
          ws: h.ws,
          username: h.username,
          buildName: h.buildName,
          stats: h.stats,
          color: h.color,
          baseSpec,
          spec,
          playerMoney: h.playerMoney,
          connected: true,
          racer,
          latestInput: normalizeRaceInput(null),
          latestReceivedSeq: 0,
          lastProcessedSeq: 0,
          pendingShiftUp: false,
          pendingShiftDown: false,
          pendingToggle4wd: false,
          roundBreakageRound: -1,
          roundBreakagePromise: null,
          carBroken: false,
          eliminatedNoVehicle: false,
          eligibleBackupIndices: [],
          pendingBackupIdx: null,
        });

        this.roster.push({
          id: racerId,
          vehicleId,
          displayName: h.username,
          buildName: h.buildName,
          isHuman: true,
          disconnected: false,
          body: racer.body,
          color: h.color,
          transmission: racer.transmission,
          spec,
          slot,
          initialZ,
          index: slotIdx,
        });

        this.tournamentStandings.set(racerId, {
          id: racerId,
          displayName: h.username,
          buildName: h.buildName,
          isHuman: true,
          points: 0,
        });

        h.room = this;
        h.racerId = racerId;
      } else {
        const aiBase = aiVehicles[aiVehicleIdx++] || VEHICLES[1];
        const spec = buildAiRacerSpec(aiBase, this.classId);
        const racer = createRacer(spec, slot, false, slotIdx, initialZ, 'AUTO');
        racer.id = `bot_${slotIdx}_${aiBase.id}`;
        racer.vehicleId = aiBase.id;
        racer.isHuman = false;
        racer.displayName = aiBase.name;
        racer.buildName = aiBase.name;
        racer.body = spec.body || aiBase.body || 'suv';
        racer.color = aiBase.color;
        racer._aiBase = aiBase;
        initAIProfile(racer, slotIdx, aiDifficulty);

        this.racers.push(racer);
        this.roster.push({
          id: racer.id,
          vehicleId: racer.vehicleId,
          displayName: racer.displayName,
          buildName: racer.buildName,
          isHuman: false,
          body: racer.body,
          color: racer.color,
          transmission: 'AUTO',
          spec: racer.spec,
          slot,
          initialZ,
          index: slotIdx,
        });

        this.tournamentStandings.set(racer.id, {
          id: racer.id,
          displayName: racer.displayName,
          buildName: racer.buildName,
          isHuman: false,
          points: 0,
        });
      }
    }
  }

  /** Each bot build's own route costs, searched before the start rather than at the first fork. */
  _warmRouteCosts() {
    prepareRouteBakes(this.track, this.racers.filter((r) => !r.isHuman).map((r) => r.spec));
  }

  _resetRacersForNextRound() {
    const grid = this.track.getStartGrid(MAX_PLAYERS);
    const cupDef = getCupById(this.mapDef.cup);
    const aiDifficulty = (cupDef && cupDef.aiDifficulty) || 1.0;

    // Order grid by reverse tournament points (underdogs up front, leaders in back) or keep stable slots
    const prevRacers = [...this.racers];
    this.racers = [];
    this.roster = [];

    for (let slotIdx = 0; slotIdx < prevRacers.length; slotIdx++) {
      const prev = prevRacers[slotIdx];
      const slot = grid[slotIdx];
      const initialZ = restingHeightAt(this.track, slot.x, slot.y, slot.heading);
      const client = prev.isHuman ? this.clients.get(prev.id) : null;

      if (client) {
        const racer = createRacer(client.spec, slot, true, slotIdx, initialZ, client.stats.transmissionMode, {
          build: client.build || null,
          baseSpec: client.baseSpec || client.spec,
          seed: this.seed || Math.floor(Math.random() * 0x7fffffff),
        });
        racer.id = client.racerId;
        racer.vehicleId = prev.vehicleId;
        racer.isHuman = true;
        racer.disconnected = !client.connected;
        racer.displayName = client.username;
        racer.buildName = client.buildName;
        racer.body = client.stats.body || 'suv';
        racer.color = client.color;
        if (!client.connected) {
          racer.exploded = true;
          racer.dnfReason = DNF_REASONS.QUIT;
          racer.explodeTimer = 1.2;
          racer.finished = true;
          racer.totalProgress = -100;
        }
        client.racer = racer;
        client.latestInput = normalizeRaceInput(null);
        client.latestReceivedSeq = 0;
        client.lastProcessedSeq = 0;
        client.pendingShiftUp = false;
        client.pendingShiftDown = false;
        client.pendingToggle4wd = false;
        client.roundBreakageRound = -1;
        client.roundBreakagePromise = null;

        this.racers.push(racer);
        this.roster.push({
          id: racer.id,
          vehicleId: racer.vehicleId,
          displayName: racer.displayName,
          buildName: racer.buildName,
          isHuman: true,
          disconnected: !client.connected,
          body: racer.body,
          color: racer.color,
          transmission: racer.transmission,
          spec: client.spec,
          slot,
          initialZ,
          index: slotIdx,
        });
      } else {
        const aiBase = prev._aiBase || VEHICLES[1];
        const spec = buildAiRacerSpec(aiBase, this.classId);
        const racer = createRacer(spec, slot, false, slotIdx, initialZ, 'AUTO');
        racer.id = prev.id;
        racer.vehicleId = prev.vehicleId;
        racer.isHuman = false;
        racer.displayName = prev.displayName;
        racer.buildName = prev.buildName;
        racer.body = prev.body || 'suv';
        racer.color = prev.color;
        racer._aiBase = aiBase;
        initAIProfile(racer, slotIdx, aiDifficulty);

        this.racers.push(racer);
        this.roster.push({
          id: racer.id,
          vehicleId: racer.vehicleId,
          displayName: racer.displayName,
          buildName: racer.buildName,
          isHuman: false,
          body: racer.body,
          color: racer.color,
          transmission: 'AUTO',
          spec: racer.spec,
          slot,
          initialZ,
          index: slotIdx,
        });
      }
    }
    this._warmRouteCosts();
  }

  _broadcastMatchStart() {
    const serverTime = Date.now();
    const tournamentStandings = this.mode === 'tournament'
      ? Array.from(this.tournamentStandings.values())
          .sort((a, b) => b.points - a.points)
          .map((entry, idx) => {
            const c = this.clients.get(entry.id);
            return {
              rank: idx + 1,
              id: entry.id,
              displayName: entry.displayName,
              buildName: entry.buildName,
              isHuman: Boolean(entry.isHuman),
              disconnected: Boolean(c && !c.connected),
              points: entry.points,
            };
          })
      : null;

    for (const c of this.clients.values()) {
      if (!c.connected) continue;
      sendJson(c.ws, {
        type: 'match_start',
        roomId: this.id,
        mode: this.mode,
        cupId: this.cup ? this.cup.id : null,
        cupName: this.cup ? this.cup.name : null,
        classId: this.classId,
        classLabel: this.cupClass.fullLabel,
        entryFee: this.entryFee,
        round: this.round,
        totalRounds: this.totalRounds,
        mapId: this.mapDef.id,
        isRain: this.isRain,
        totalLaps: this.totalLaps,
        yourRacerId: c.racerId,
        playerMoney: this.round === 0 && c.playerMoney != null ? c.playerMoney : null,
        countdownTimer: this.countdownTimer,
        serverTime,
        roster: this.roster,
        boulders: this.boulders.map((b) => ({
          id: b.id,
          x: b.x,
          y: b.y,
          z: b.z,
          groundZ: b.groundZ,
          size: b.size,
          radius: b.radius,
          height: b.height,
          weightFactor: b.weightFactor,
          variant: b.variant,
        })),
        tournamentStandings,
      });
    }
  }

  handleInput(racerId, msg) {
    if (this.closed || this.phase === 'FINISHED' || this.phase === 'INTERMISSION') return;
    const client = this.clients.get(racerId);
    if (!client || !client.connected) return;
    const seq = Number(msg.seq) | 0;
    if (seq <= client.latestReceivedSeq) return;

    const input = normalizeRaceInput(msg.input);
    client.latestReceivedSeq = seq;
    client.latestInput = {
      ...input,
      shiftUp: false,
      shiftDown: false,
      toggle4wd: false,
    };
    if (input.shiftUp) client.pendingShiftUp = true;
    if (input.shiftDown) client.pendingShiftDown = true;
    if (input.toggle4wd) client.pendingToggle4wd = true;
  }

  handleSelectTournamentBuild(racerId, buildIdx) {
    if (this.mode !== 'tournament' || this.phase !== 'INTERMISSION') return;
    const client = this.clients.get(racerId);
    if (!client || !client.connected || !client.carBroken || client.eliminatedNoVehicle) return;
    const idx = parseInt(buildIdx, 10);
    if (!Number.isFinite(idx) || !Array.isArray(client.eligibleBackupIndices) || !client.eligibleBackupIndices.includes(idx)) {
      return;
    }
    client.pendingBackupIdx = idx;
    if (client.ws && client.ws.readyState === WebSocket.OPEN) {
      sendJson(client.ws, { type: 'tournament_build_selected', buildIdx: idx });
    }
  }

  handleForfeit(racerId) {
    if (this.closed || (this.phase !== 'COUNTDOWN' && this.phase !== 'RACING')) return;
    const client = this.clients.get(racerId);
    if (!client || !client.connected || !client.racer) return;
    const r = client.racer;
    if (r.finished || r.exploded) return;

    r.finished = true;
    r.exploded = true;
    r.dnfReason = DNF_REASONS.FORFEIT;
    r.explodeTimer = 1.2;
    r.speed = 0;
    r.vx = 0;
    r.vy = 0;
    r.vz = 0;
    r.recharging = false;
    r.manualBoosting = false;
    r.boostTimer = 0;

    this._commitBrokenPartsForClient(client);

    const sorted = [...this.racers].sort((a, b) => b.totalProgress - a.totalProgress);
    sorted.forEach((rc, idx) => { rc.rank = idx + 1; });

    this._broadcastSnapshot();

    const connectedHumans = Array.from(this.clients.values()).filter((c) => c.connected);
    if (connectedHumans.length > 0 && connectedHumans.every((c) => isRacerDone(c.racer))) {
      this._finishMatch(sorted);
    }
  }

  handleDisconnect(racerId) {
    const client = this.clients.get(racerId);
    if (!client || !client.connected) return;
    client.connected = false;
    client.ws = null;

    // Mark disconnected human as left/disconnected so remaining players see them greyed out and keep racing
    const r = client.racer;
    if (r) {
      r.disconnected = true;
      if (!r.finished && !r.exploded) {
        r.exploded = true;
        r.dnfReason = DNF_REASONS.QUIT;
        r.explodeTimer = 1.2;
        r.finished = true;
        r.vx = 0;
        r.vy = 0;
        r.vz = 0;
        r.speed = 0;
        r.recharging = false;
        r.manualBoosting = false;
        r.boostTimer = 0;
        r.totalProgress = -100;
      }
      // Always ensure any parts broken before disconnect are committed to SQLite
      this._commitBrokenPartsForClient(client);
    }

    const anyConnected = Array.from(this.clients.values()).some((c) => c.connected);
    if (!anyConnected) {
      this.close();
      return;
    }

    // Notify all remaining connected clients so the departed player is greyed out immediately in all menus
    for (const c of this.clients.values()) {
      if (c.connected && c.ws && c.ws.readyState === WebSocket.OPEN) {
        sendJson(c.ws, {
          type: 'player_disconnected',
          racerId,
        });
      }
    }

    if (this.phase === 'COUNTDOWN' || this.phase === 'RACING' || this.phase === 'FINISHING') {
      this._broadcastSnapshot();
    }
  }

  _loopStep() {
    if (this.closed) return;
    const now = performance.now();
    const elapsed = Math.min(0.1, (now - this.lastHrMs) / 1000);
    this.lastHrMs = now;
    this.accumulator += elapsed;

    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < 5) {
      this._stepFixed(FIXED_DT);
      this.accumulator -= FIXED_DT;
      steps++;
    }
  }

  _stepFixed(dt) {
    this.tickCount++;

    if (this.phase === 'COUNTDOWN') {
      this.countdownTimer -= dt;
      if (this.countdownTimer <= -0.45) {
        this.phase = 'RACING';
      }
    } else if (this.phase === 'RACING') {
      this.raceTime += dt;
      this.dummyParticles.length = 0;

      // Determine leading human for AI rubber-banding
      let leadHuman = null;
      for (const c of this.clients.values()) {
        if (!c.connected) continue;
        if (!leadHuman || c.racer.totalProgress > leadHuman.totalProgress) {
          leadHuman = c.racer;
        }
      }
      if (!leadHuman) leadHuman = this.racers[0];

      stepWorld(this, (r) => {
        let input;
        const client = r.isHuman ? this.clients.get(r.id) : null;
        if (client && client.connected && !r.finished) {
          client.lastProcessedSeq = client.latestReceivedSeq;
          input = {
            ...client.latestInput,
            shiftUp: client.pendingShiftUp,
            shiftDown: client.pendingShiftDown,
            toggle4wd: client.pendingToggle4wd,
          };
          client.pendingShiftUp = false;
          client.pendingShiftDown = false;
          client.pendingToggle4wd = false;
          // Record the applied input (incl. the one-tick shift/4WD pulses) for top-5 disk replays
          if (!r.exploded) this.inputRecorder.record(client.racerId, input);
        } else if (!r.exploded && !r.disconnected) {
          input = computeAIInput(r, this.track, this.racers, leadHuman, dt, this.totalLaps, this.boulders);
        } else {
          input = normalizeRaceInput(null);
        }
        return input;
      }, { dt, particles: this.dummyParticles });

      // Immediately commit & broadcast any mid-race single-part breaks for human clients
      for (const c of this.clients.values()) {
        if (c.racer && Array.isArray(c.racer.brokenEvents) && c.racer.brokenEvents.length > 0) {
          const events = c.racer.brokenEvents.splice(0, c.racer.brokenEvents.length);
          if (c.connected && c.ws && c.ws.readyState === WebSocket.OPEN) {
            sendJson(c.ws, { type: 'part_broken', events });
          }
          this._commitBrokenPartsForClient(c);
        }
      }
      // Drain AI brokenEvents so queues don't grow
      for (const r of this.racers) {
        if (!r.isHuman && Array.isArray(r.brokenEvents) && r.brokenEvents.length > 0) {
          r.brokenEvents.length = 0;
        }
      }

      const sorted = [...this.racers].sort((a, b) => b.totalProgress - a.totalProgress);
      sorted.forEach((r, idx) => { r.rank = idx + 1; });

      // Check finish condition for connected humans (60s grace window -> no-part-break DNF)
      const connectedHumans = Array.from(this.clients.values()).filter((c) => c.connected);
      if (connectedHumans.length === 0) {
        this.close();
        return;
      }

      const winCheck = stepHumanFinishWindow({
        humanRacers: connectedHumans.map((c) => c.racer).filter(Boolean),
        finishGraceTimer: this.finishGraceTimer,
        dt,
      });
      this.finishGraceTimer = winCheck.finishGraceTimer;

      const maxTimeExpired = this.raceTime >= MAX_RACE_TIME_SEC;

      if (!this.finishLatched && (winCheck.allHumansDone || maxTimeExpired)) {
        const anyAiRunning = this.racers.some((r) => !r.isHuman && !isRacerDone(r));
        if (this.mode === 'tournament' && anyAiRunning && !maxTimeExpired) {
          this.phase = 'ROUND_WAIT_NEXT';
          this._broadcastRoundHumansDone();
        } else {
          this._finishMatch(sorted);
        }
      }
    } else if (this.phase === 'ROUND_WAIT_NEXT') {
      // Humans are done; AI continue racing live until all finish or any human clicks Next.
      this.tickCount++;
      this.raceTime += dt;
      this._stepAiOnly(dt);
      const anyAiRunning = this.racers.some((r) => !r.isHuman && !isRacerDone(r));
      if (!anyAiRunning || this.raceTime >= MAX_RACE_TIME_SEC) {
        this._finishMatch([...this.racers].sort((a, b) => b.totalProgress - a.totalProgress));
      }
    } else if (this.phase === 'FINISHING') {
      this.raceTime += dt;
      this._stepVisualFinish(dt);
    } else if (this.phase === 'POST_FINISH_AI' || this.phase === 'INTERMISSION') {
      // Keep AI visually racing in clients after official result is locked
      const anyAiRunning = this.racers.some((r) => !r.isHuman && !isRacerDone(r));
      if (anyAiRunning) {
        this.tickCount++;
        this.raceTime += dt;
        this._stepAiOnly(dt);
      }
    }

    if (this.tickCount % SNAPSHOT_EVERY_TICKS === 0) {
      this._broadcastSnapshot();
    }
  }

  /** After the humans are done: only unfinished AI drive; everyone stays collidable. */
  _stepAiOnly(dt) {
    stepWorld(this, (r) => (
      (!r.isHuman && !r.exploded && !r.finished)
        ? computeAIInput(r, this.track, this.racers, null, dt, this.totalLaps, this.boulders)
        : null
    ), { dt, particles: this.dummyParticles });
  }

  /** Settlement cooldown: finished humans keep driving, unfinished AI keep racing. */
  _stepVisualFinish(dt) {
    this.dummyParticles.length = 0;
    stepWorld(this, (r) => {
      const client = r.isHuman ? this.clients.get(r.id) : null;
      if (client && client.connected && !r.exploded) {
        client.lastProcessedSeq = client.latestReceivedSeq;
        const input = {
          ...client.latestInput,
          shiftUp: client.pendingShiftUp,
          shiftDown: client.pendingShiftDown,
          toggle4wd: client.pendingToggle4wd,
        };
        client.pendingShiftUp = false;
        client.pendingShiftDown = false;
        client.pendingToggle4wd = false;
        return input;
      }
      if (!r.isHuman && !r.exploded && !r.finished) {
        return computeAIInput(r, this.track, this.racers, null, dt, this.totalLaps, this.boulders);
      }
      return null;
    }, { dt, particles: this.dummyParticles });
  }

  handleFastForward() {
    if (this.closed || this.finishLatched) return;
    if (this.phase === 'ROUND_WAIT_NEXT') {
      this._finishMatch([...this.racers].sort((a, b) => b.totalProgress - a.totalProgress));
    }
  }

  _broadcastRoundHumansDone() {
    if (this.humansDoneNotified) return;
    this.humansDoneNotified = true;
    const sorted = [...this.racers].sort((a, b) => {
      const aFin = a.finished && !a.exploded;
      const bFin = b.finished && !b.exploded;
      if (aFin && bFin) return (a.finishTime || Infinity) - (b.finishTime || Infinity);
      if (aFin) return -1;
      if (bFin) return 1;
      return (b.totalProgress || 0) - (a.totalProgress || 0);
    });
    const liveStandings = sorted.map((r, idx) => {
      const entry = this.tournamentStandings.get(r.id);
      return {
        rank: idx + 1,
        id: r.id,
        displayName: (entry && entry.displayName) || r.displayName || r.name,
        buildName: (entry && entry.buildName) || r.buildName || r.name,
        isHuman: Boolean(entry ? entry.isHuman : r.isHuman),
        body: r.body || 'suv',
        color: r.color || LIVERY_RGB[0],
        finished: Boolean(r.finished),
        exploded: Boolean(r.exploded),
        dnfReason: r.dnfReason || null,
        finishTime: r.finished && !r.exploded ? r.finishTime : null,
        roundPoints: r.exploded ? 0 : (TOURNAMENT_POINTS[idx] || 0),
      };
    });
    for (const c of this.clients.values()) {
      if (c.connected && c.ws && c.ws.readyState === WebSocket.OPEN) {
        sendJson(c.ws, {
          type: 'round_humans_done',
          mode: this.mode,
          round: this.round,
          canFastForward: true,
          liveStandings,
        });
      }
    }
  }

  async _recordPublicLeaderboardFinishes() {
    if (!this.dbGet || !this.dbRun || !this.dbAll) return;
    const db = { get: this.dbGet, run: this.dbRun, all: this.dbAll };
    const weather = 'clear';
    const serverInputLog = this.inputRecorder.toJSON();
    // Fastest first, so only the best run of this race can be the new #1.
    const byTime = [...this.clients.values()].sort((a, b) => (a.racer?.finishTime || Infinity) - (b.racer?.finishTime || Infinity));
    for (const c of byTime) {
      const r = c.racer;
      if (!r || !r.finished || r.exploded || !(r.finishTime > 0)) continue;
      try {
        const rec = await recordServerRaceLeaderboardEntry(db, {
          mapId: this.mapDef.id,
          weather,
          isWet: false,
          userId: c.userId ?? null,
          playerName: c.username || 'PLAYER',
          buildName: c.buildName || 'CUSTOM 4X4',
          finishTime: Number(r.finishTime),
          bestLapTime: r.bestLapTime,
          totalLaps: this.totalLaps,
          replayPayload: {
            mode: this.mode === 'tournament' ? 'ONLINE_TOURNAMENT' : 'ONLINE_CONTEST',
            raceId: this.id,
            round: this.round,
            mapId: this.mapDef.id,
            weather,
            isRain: Boolean(this.isRain),
            seed: this.seed,
            totalLaps: this.totalLaps,
            serverInputLog,
            terminalTick: this.tickCount,
            raceTime: this.raceTime,
          },
        });
        if (rec.newRecord && c.userId != null) {
          await commitMapRecord(db, c.userId, {
            id: `online:${rec.insertedId}`,
            mapId: this.mapDef.id,
            recordTime: Number(r.finishTime),
          });
        }
      } catch (err) {
        console.warn('[Online] Leaderboard record warning:', err?.message || err);
      }
    }
  }

  _broadcastSnapshot() {
    const acks = {};
    for (const c of this.clients.values()) {
      acks[c.racerId] = c.lastProcessedSeq;
    }

    const hitBoulders = [];
    for (let i = 0; i < this.boulders.length; i++) {
      const b = this.boulders[i];
      if (!b.hit) continue;
      if (b.despawned) {
        hitBoulders.push({ id: b.id, despawned: true });
      } else {
        hitBoulders.push({
          id: b.id,
          x: b.x,
          y: b.y,
          z: b.z,
          groundZ: b.groundZ,
          vx: b.vx,
          vy: b.vy,
          vz: b.vz,
          hit: true,
          stoppedTimer: b.stoppedTimer,
          despawned: false,
        });
      }
    }

    const payload = {
      type: 'state_snapshot',
      tick: this.tickCount,
      serverTime: Date.now(),
      phase: this.phase,
      countdownTimer: this.countdownTimer,
      raceTime: this.raceTime,
      finishGraceTimer: this.finishGraceTimer,
      acks,
      racers: this.racers.map(serializeRacerSnapshot),
      boulders: hitBoulders,
    };

    const encoded = JSON.stringify(payload);
    for (const c of this.clients.values()) {
      if (c.connected && c.ws && c.ws.readyState === WebSocket.OPEN) {
        try {
          c.ws.send(encoded);
        } catch {
          // Ignore send errors on closing sockets; close handler will clean up
        }
      }
    }
  }

  _shouldBreakPartsForClient(client) {
    return Boolean(
      client &&
      client.userId != null &&
      this.dbGet &&
      this.dbRun &&
      client.racer &&
      ((client.racer.brokenPartUids || []).length > 0 || (client.racer.pitRepairedUids || []).length > 0)
    );
  }

  _commitBrokenPartsForClient(client) {
    if (!this._shouldBreakPartsForClient(client)) {
      return Promise.resolve({ brokenParts: [], player: null });
    }
    const uids = [...(client.racer.brokenPartUids || [])];
    const repairedUids = [...(client.racer.pitRepairedUids || [])];
    const db = { get: this.dbGet, run: this.dbRun };
    client.roundBreakageRound = this.round;
    const prev = client.roundBreakagePromise || Promise.resolve();
    const promise = prev
      .then(() => commitBrokenPartUids(db, client.userId, client.buildId, uids, repairedUids))
      .then((res) => {
        if (res && res.player && client.connected && client.ws && client.ws.readyState === WebSocket.OPEN) {
          sendJson(client.ws, {
            type: 'player_state_sync',
            player: res.player,
            brokenParts: res.brokenParts || [],
          });
        }
        return res;
      })
      .catch((err) => {
        console.error('[Online] Immediate part breakage error:', err.message);
        return { brokenParts: [], player: null };
      });
    client.roundBreakagePromise = promise;
    return promise;
  }

  _ensureExplosionBreakage(client) {
    return this._commitBrokenPartsForClient(client);
  }

  async _applyPostRaceConsequences(client, { payout = 0, refreshFaceSpace = false, allowPitGirlRepair = false } = {}) {
    if (!client || client.userId == null || !this.dbGet || !this.dbRun) {
      return { brokenParts: [], pitGirlRepairedPart: null, facePlaceSales: null, listings: null, player: null, playerMoney: null };
    }
    const db = { get: this.dbGet, run: this.dbRun };
    let brokenParts = [];
    let pitGirlRepairedPart = null;
    let latestPlayer = null;
    try {
      if (this._shouldBreakPartsForClient(client)) {
        const brk = await this._ensureExplosionBreakage(client);
        brokenParts = brk.brokenParts || [];
        latestPlayer = brk.player || null;
      }
      if (allowPitGirlRepair) {
        const repairRes = await pitGirlRepairSingleBrokenRequiredPart(db, client.userId, client.buildId);
        if (repairRes && repairRes.repairedPart) {
          pitGirlRepairedPart = repairRes.repairedPart;
          brokenParts = brokenParts.filter((bp) => bp.uid !== pitGirlRepairedPart.uid);
          latestPlayer = repairRes.player || latestPlayer;
        }
      }
      // FaceSpace sales/listing refresh moved to career day advance (not post-race).
      if (!latestPlayer) {
        try {
          latestPlayer = await loadPlayerSave(db, client.userId);
        } catch {
          latestPlayer = null;
        }
      }
      return {
        brokenParts,
        pitGirlRepairedPart,
        facePlaceSales: { sold: [], soldBuilds: [], totalEarned: 0, remainingListed: 0 },
        listings: null,
        player: latestPlayer,
        playerMoney: latestPlayer ? latestPlayer.money : null,
      };
    } catch (err) {
      console.error('[Online] Post-race consequence error:', err.message);
      return { brokenParts: [], pitGirlRepairedPart: null, facePlaceSales: null, listings: null, player: null, playerMoney: null };
    }
  }

  async _finishMatch(sortedRacers) {
    if (this.finishLatched || this.phase === 'FINISHED' || this.phase === 'INTERMISSION') return;
    this.finishLatched = true;
    this.phase = 'FINISHING';
    this._broadcastSnapshot();
    const extrapolatedPromise = extrapolateUnfinishedRacersSliced({
      racers: this.racers,
      track: this.track,
      boulders: this.boulders,
      raceTime: this.raceTime,
      totalLaps: this.totalLaps,
      seed: this.seed,
    });
    await this._recordPublicLeaderboardFinishes();

    if (this.mode === 'tournament') {
      const extrapolatedRacers = await extrapolatedPromise;

      const roundPoints = new Map();
      extrapolatedRacers.forEach((r, idx) => {
        const pts = r.exploded ? 0 : (TOURNAMENT_POINTS[idx] || 0);
        roundPoints.set(r.id, pts);
        const entry = this.tournamentStandings.get(r.id);
        if (entry) entry.points += pts;
      });

      const isFinalRound = this.round >= this.totalRounds - 1;
      const champTable = Array.from(this.tournamentStandings.values())
        .sort((a, b) => b.points - a.points);

      const roundRacerById = new Map(extrapolatedRacers.map((r) => [r.id, r]));
      const raceStandings = extrapolatedRacers.map((r, idx) => {
        const c = this.clients.get(r.id);
        const entry = this.tournamentStandings.get(r.id);
        return {
          rank: idx + 1,
          id: r.id,
          displayName: (entry && entry.displayName) || r.displayName || r.name,
          buildName: (entry && entry.buildName) || r.buildName || r.name,
          isHuman: Boolean(entry ? entry.isHuman : r.isHuman),
          body: r.body || 'suv',
          color: r.color || LIVERY_RGB[0],
          finished: Boolean(r.finished),
          exploded: Boolean(r.exploded),
          dnfReason: r.dnfReason || (c && !c.connected ? DNF_REASONS.QUIT : null),
          disconnected: Boolean((c && !c.connected) || r.disconnected || r.dnfReason === DNF_REASONS.QUIT),
          finishTime: r.finished && !r.exploded ? r.finishTime : null,
          bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
          roundPoints: roundPoints.get(r.id) || 0,
          extrapolated: Boolean(r.extrapolated),
        };
      });

      if (!isFinalRound) {
        this.phase = 'INTERMISSION';
        const nextMap = this.maps[this.round + 1];
        const standings = champTable.map((entry, idx) => {
          const r = roundRacerById.get(entry.id);
          const c = this.clients.get(entry.id);
          return {
            rank: idx + 1,
            id: entry.id,
            displayName: entry.displayName,
            buildName: entry.buildName,
            isHuman: Boolean(entry.isHuman),
            body: (r && r.body) || 'suv',
            color: (r && r.color) || LIVERY_RGB[0],
            exploded: Boolean(r && r.exploded),
            dnfReason: (r && r.dnfReason) || (c && !c.connected ? DNF_REASONS.QUIT : null),
            disconnected: Boolean(c && !c.connected),
            points: entry.points,
            roundPoints: roundPoints.get(entry.id) || 0,
          };
        });

        for (const c of this.clients.values()) {
          if (!c.connected) continue;
          // Pit Girl fixes 1 broken part after finish, DNF, or forfeit, before legality is checked.
          const post = await this._applyPostRaceConsequences(c, {
            payout: 0,
            refreshFaceSpace: false,
            allowPitGirlRepair: true,
          });

          let carBroken = false;
          let eliminatedNoVehicle = false;
          let backupBuildIndices = [];
          let selectedBackupIdx = null;

          if (post.player && Array.isArray(post.player.builds)) {
            const curBuild = post.player.builds.find((b) => b.id === c.buildId) || null;
            const curStats = curBuild ? computeBuildStats(curBuild) : null;
            const curEligible = Boolean(
              curBuild &&
              !curBuild.listedForSale &&
              curStats &&
              curStats.isRaceReady &&
              checkBuildClassEligibility(curBuild, this.classId).eligible
            );

            if (curEligible) {
              c.build = curBuild;
              c.stats = curStats;
              c.spec = applyBuildToSpec(c.baseSpec || c.spec, curStats);
            } else {
              carBroken = true;
              post.player.builds.forEach((b, idx) => {
                if (!b || b.listedForSale) return;
                const st = computeBuildStats(b);
                if (!st || !st.isRaceReady) return;
                if (!checkBuildClassEligibility(b, this.classId).eligible) return;
                backupBuildIndices.push(idx);
              });
              if (backupBuildIndices.length > 0) {
                selectedBackupIdx = backupBuildIndices[0];
              } else {
                eliminatedNoVehicle = true;
              }
            }
          }

          c.carBroken = carBroken;
          c.eliminatedNoVehicle = eliminatedNoVehicle;
          c.eligibleBackupIndices = backupBuildIndices;
          c.pendingBackupIdx = selectedBackupIdx;

          if (c.connected && c.ws && c.ws.readyState === WebSocket.OPEN) {
            sendJson(c.ws, {
              type: 'round_finished',
              mode: 'tournament',
              cupId: this.cup.id,
              cupName: this.cup.name,
              classId: this.classId,
              classLabel: this.cupClass.fullLabel,
              round: this.round,
              totalRounds: this.totalRounds,
              mapId: this.mapDef.id,
              mapName: this.mapDef.name,
              nextMapName: nextMap ? nextMap.name : '',
              intermissionSec: Math.round(ROUND_INTERMISSION_MS / 1000),
              raceStandings,
              standings,
              brokenParts: post.brokenParts,
              pitGirlRepairedPart: post.pitGirlRepairedPart || null,
              carBroken,
              eliminatedNoVehicle,
              backupBuildIndices,
              selectedBackupIdx,
              facePlaceSales: post.facePlaceSales,
              player: post.player,
              playerMoney: post.playerMoney,
            });
          }
        }

        this.intermissionTimer = setTimeout(() => {
          this.intermissionTimer = null;
          if (this.closed) return;
          this._startNextRound().catch((err) => {
            console.error('[Online] Failed to start next round:', err);
          });
        }, ROUND_INTERMISSION_MS);
        return;
      }

      // Final round of online tournament -> no cash payouts; still record 1st place cup trophy & post-race consequences
      const postByRacerId = new Map();

      for (let idx = 0; idx < champTable.length; idx++) {
        const entry = champTable[idx];
        const overallRank = idx + 1;
        const client = this.clients.get(entry.id);
        if (!client || !client.connected) {
          if (overallRank === 1 && client && client.userId != null && this.dbGet && this.dbRun) {
            await recordTournamentWin(
              { get: this.dbGet, run: this.dbRun },
              client.userId,
              this.cup.id,
              this.classId
            );
          }
          continue;
        }
        const post = await this._applyPostRaceConsequences(client, { payout: 0, refreshFaceSpace: true });
        if (overallRank === 1 && client.userId != null && this.dbGet && this.dbRun) {
          const winRes = await recordTournamentWin(
            { get: this.dbGet, run: this.dbRun },
            client.userId,
            this.cup.id,
            this.classId
          );
          if (winRes && winRes.player) {
            post.player = winRes.player;
            post.playerMoney = winRes.player.money;
          }
        }
        postByRacerId.set(entry.id, post);
      }

      const standings = champTable.map((entry, idx) => {
        const r = roundRacerById.get(entry.id);
        const c = this.clients.get(entry.id);
        return {
          rank: idx + 1,
          id: entry.id,
          displayName: entry.displayName,
          buildName: entry.buildName,
          isHuman: Boolean(entry.isHuman),
          body: (r && r.body) || 'suv',
          color: (r && r.color) || LIVERY_RGB[0],
          exploded: Boolean(r && r.exploded),
          dnfReason: (r && r.dnfReason) || (c && !c.connected ? DNF_REASONS.QUIT : null),
          disconnected: Boolean(c && !c.connected),
          points: entry.points,
          roundPoints: roundPoints.get(entry.id) || 0,
          payout: 0,
        };
      });

      for (const c of this.clients.values()) {
        if (c.connected && c.ws && c.ws.readyState === WebSocket.OPEN) {
          const post = postByRacerId.get(c.racerId) || {};
          sendJson(c.ws, {
            type: 'match_finished',
            mode: 'tournament',
            cupId: this.cup.id,
            cupName: this.cup.name,
            classId: this.classId,
            classLabel: this.cupClass.fullLabel,
            entryFee: 0,
            mapId: this.mapDef.id,
            mapName: this.mapDef.name,
            raceStandings,
            standings,
            yourPayout: 0,
            playerMoney: post.playerMoney ?? null,
            player: post.player ?? null,
            brokenParts: post.brokenParts || [],
            facePlaceSales: post.facePlaceSales || null,
            listings: post.listings || null,
          });
        }
      }

      this.phase = 'FINISHED';
      setTimeout(() => this.close(), 2000);
      return;
    }

    // Single Race mode (no entry fee, no cash payout, still resolves explosion breakage & FaceSpace sales)
    const extrapolatedSingle = await extrapolatedPromise;
    const standings = extrapolatedSingle.map((r, idx) => {
      const c = this.clients.get(r.id);
      const isDisconnected = Boolean((c && !c.connected) || r.disconnected || r.dnfReason === DNF_REASONS.QUIT);
      return {
        rank: idx + 1,
        id: r.id,
        displayName: r.displayName,
        buildName: r.buildName,
        isHuman: Boolean(r.isHuman),
        body: r.body || 'suv',
        color: r.color || LIVERY_RGB[0],
        exploded: Boolean(r.exploded),
        dnfReason: r.dnfReason || (isDisconnected ? DNF_REASONS.QUIT : null),
        disconnected: isDisconnected,
        finished: Boolean(r.finished),
        finishTime: r.finished && !r.exploded ? r.finishTime : null,
        bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
        extrapolated: Boolean(r.extrapolated),
      };
    });

    for (const c of this.clients.values()) {
      if (!c.connected) continue;
      const post = await this._applyPostRaceConsequences(c, { payout: 0, refreshFaceSpace: true });
      if (c.connected && c.ws && c.ws.readyState === WebSocket.OPEN) {
        sendJson(c.ws, {
          type: 'match_finished',
          mode: 'single',
          mapId: this.mapDef.id,
          mapName: this.mapDef.name,
          standings,
          playerMoney: post.playerMoney ?? null,
          player: post.player ?? null,
          brokenParts: post.brokenParts || [],
          facePlaceSales: post.facePlaceSales || null,
          listings: post.listings || null,
        });
      }
    }

    this.phase = 'FINISHED';
    setTimeout(() => this.close(), 2000);
  }

  async _startNextRound() {
    if (this.closed) return;

    // Enforce vehicle eligibility between tournament rounds:
    // - Players whose car broke with no eligible backup are removed from subsequent rounds.
    // - Players whose car broke with a selected backup switch to that backup build.
    const db = (this.dbGet && this.dbRun) ? { get: this.dbGet, run: this.dbRun } : null;
    for (const c of this.clients.values()) {
      if (!c.connected) continue;
      if (c.eliminatedNoVehicle) {
        c.connected = false;
        c.ws = null;
        c.carBroken = false;
        c.pendingBackupIdx = null;
        c.eligibleBackupIndices = [];
        continue;
      }
      if (c.carBroken && c.pendingBackupIdx != null && db && c.userId != null) {
        try {
          const selRes = await selectActiveBuild(db, c.userId, c.pendingBackupIdx);
          const nextBuild = selRes && selRes.ok && selRes.player
            ? selRes.player.builds[selRes.player.activeBuildIdx]
            : null;
          const nextStats = nextBuild ? computeBuildStats(nextBuild) : null;
          const nextEligible = Boolean(
            nextBuild &&
            !nextBuild.listedForSale &&
            nextStats &&
            nextStats.isRaceReady &&
            checkBuildClassEligibility(nextBuild, this.classId).eligible
          );
          if (nextEligible) {
            const colorIdx = getBuildColorIdx(nextBuild);
            const color = LIVERY_RGB[colorIdx] || LIVERY_RGB[0];
            const vehicleId = (c.racer && c.racer.vehicleId) || `online_${c.racerId}`;
            c.build = nextBuild;
            c.buildId = nextBuild.id;
            c.buildName = nextBuild.name;
            c.stats = nextStats;
            c.color = color;
            c.baseSpec = { ...VEHICLES[0], id: vehicleId, name: nextBuild.name, color };
            c.spec = applyBuildToSpec(c.baseSpec, nextStats);
            const stEntry = this.tournamentStandings.get(c.racerId);
            if (stEntry) stEntry.buildName = nextBuild.name;
          } else {
            c.eliminatedNoVehicle = true;
            c.connected = false;
            c.ws = null;
          }
        } catch (err) {
          console.error('[Online] Failed to switch tournament backup build:', err.message);
          c.eliminatedNoVehicle = true;
          c.connected = false;
          c.ws = null;
        }
      }
      c.carBroken = false;
      c.pendingBackupIdx = null;
      c.eligibleBackupIndices = [];
    }

    if (this.closed) return;
    const anyConnected = Array.from(this.clients.values()).some((c) => c.connected);
    if (!anyConnected) {
      this.close();
      return;
    }

    this.round += 1;
    this.mapDef = this.maps[this.round] || this.maps[0];
    this.isRain = false;
    this.track = loadServerTrack(this.mapDef, this.isRain);
    this.totalLaps = this.mode === 'tournament'
      ? getTournamentLaps(this.cup, this.mapDef)
      : (this.mapDef.laps || TOTAL_LAPS);
    this.phase = 'COUNTDOWN';
    this.countdownTimer = getRaceStartTimer(true); // online rooms are always contests or tournaments
    this.raceTime = 0;
    this.finishGraceTimer = null;
    this.finishLatched = false;
    this.humansDoneNotified = false;
    this.seed = crypto.randomBytes(4).readUInt32BE(0) || 1;
    this.inputRecorder.reset();
    this.boulders = spawnTrackBoulders(this.track);
    this._resetRacersForNextRound();
    this._broadcastMatchStart();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.intermissionTimer) {
      clearTimeout(this.intermissionTimer);
      this.intermissionTimer = null;
    }
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.onClose) this.onClose(this.id);
  }
}

export function attachOnlineServer({
  server,
  sessionMiddleware,
  dbGet,
  dbRun,
  dbAll,
  onlineClassOnly = false,
  hasAnyOnlineClassOnlyEnabled = null,
  getEffectiveClassSettings = null,
  fetchLiveFormbarActiveClass = null,
}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
  wss.on('error', (err) => {
    console.error('[Online] WebSocketServer error:', err && err.message ? err.message : err);
  });
  const activeRooms = new Map();
  const privateRooms = new Map();
  const db = { get: dbGet, run: dbRun, all: dbAll };
  // Recover persisted live terminal results on process startup. This only
  // retries terminal jobs that reached FINISHING; it never recreates an active room.
  setImmediate(async () => {
    if (!dbGet || !dbRun || !dbAll) return;
    try {
      const resultRows = await dbAll(
        `SELECT user_id, mode, race_id, round, meta_json
         FROM race_sessions
         WHERE status = 'FINISHING'
         LIMIT 200`
      );
      if (resultRows.length === 0) return;
      const raceSettlement = await import('./race-settlement.mjs');
      for (const row of resultRows) {
        let meta = {};
        try { meta = JSON.parse(row.meta_json || '{}'); } catch {}
        if (!meta.liveTerminal) continue;
        if (row.mode === 'TIME_TRIAL') {
          await raceSettlement.settleLiveTimeTrialFinish(db, {
            userId: row.user_id,
            playerName: 'PLAYER',
            raceId: row.race_id,
            terminalResult: meta.liveTerminal,
          });
        } else if (row.mode === 'CONTEST') {
          await raceSettlement.settleLiveContestFinish(db, {
            userId: row.user_id,
            contestId: row.race_id,
            terminalResult: meta.liveTerminal,
          });
        } else if (row.mode === 'TOURNAMENT') {
          await raceSettlement.settleLiveTournamentRoundFinish(db, {
            userId: row.user_id,
            tournamentId: row.race_id,
            round: row.round,
            terminalResult: meta.liveTerminal,
          });
        }
      }
    } catch (err) {
      console.warn('[Online] Pending live terminal recovery scan failed:', err?.message || err);
    }
  });
  const validCupIds = new Set(CUPS.map((c) => c.id));
  const staticClassOnly = Boolean(onlineClassOnly);

  function resolveEffectiveScope(requestedScope, classOnlyOverride = staticClassOnly) {
    return (classOnlyOverride || requestedScope === 'local') ? 'local' : 'global';
  }

  function makeLobby(key, mode, cup, cupClass = null, formbarClassId = null, scope = 'global') {
    return {
      key,
      mode,
      scope: scope === 'local' ? 'local' : 'global',
      cup: cup || null,
      cupClass: cupClass || getCupClassById('STANDARD'),
      formbarClassId,
      players: [],
      waitDeadline: null,
      waitTimer: null,
    };
  }

  const lobbies = new Map();
  const anyTournamentSeekers = new Set();

  function getLobbyForRequest(mode, cupId, classId = 'STANDARD', scope = 'global', formbarClassId = null) {
    const effectiveScope = resolveEffectiveScope(scope);
    const scopeSuffix = effectiveScope === 'local' ? `:class:${formbarClassId}` : ':global';
    if (mode === 'tournament') {
      const safeCupId = validCupIds.has(cupId) ? cupId : 'blue-square';
      const cup = getCupById(safeCupId);
      const cupClass = getCupClassById(classId);
      const key = `tournament:${cup.id}:${cupClass.id}${scopeSuffix}`;
      if (!lobbies.has(key)) lobbies.set(key, makeLobby(key, 'tournament', cup, cupClass, formbarClassId, effectiveScope));
      return lobbies.get(key);
    }
    const key = `single${scopeSuffix}`;
    if (!lobbies.has(key)) lobbies.set(key, makeLobby(key, 'single', null, getCupClassById('STANDARD'), formbarClassId, effectiveScope));
    return lobbies.get(key);
  }

  function pruneLobbyIfEmpty(lobby) {
    if (lobby && lobby.players.length === 0) {
      clearLobbyTimer(lobby);
      lobbies.delete(lobby.key);
    }
  }

  function isUserAlreadyActiveElsewhere(userId, currentEntry) {
    if (userId == null) return false;
    for (const lobby of lobbies.values()) {
      if (lobby.players.some((p) => p !== currentEntry && Number(p.userId) === Number(userId))) {
        return true;
      }
    }
    for (const seeker of anyTournamentSeekers) {
      if (seeker.entry !== currentEntry && Number(seeker.entry.userId) === Number(userId)) {
        return true;
      }
    }
    for (const room of activeRooms.values()) {
      for (const c of room.clients.values()) {
        if (c.connected && Number(c.userId) === Number(userId) && c.clientId !== currentEntry.clientId) {
          return true;
        }
      }
    }
    return false;
  }

  function buildInfoFromBuild(build, stateMoney, cargoState = null) {
    // Online races park trailer + cargo the same way offline descriptors do.
    const detached = detachRaceExtras(build, cargoState);
    const raceBuild = detached.raceBuild || build;
    const stats = computeBuildStats(raceBuild, { cargoWeightLbs: 0 });
    const colorIdx = getBuildColorIdx(raceBuild);
    const color = LIVERY_RGB[colorIdx] || LIVERY_RGB[0];
    return {
      build: raceBuild,
      buildId: raceBuild.id || null,
      buildName: String(raceBuild.name || 'CUSTOM RIG').slice(0, 22),
      stats,
      color,
      money: stateMoney,
      extras: detached.extras,
    };
  }

  async function loadAuthoritativePlayer(userId, preferredBuildId = null) {
    const state = await loadPlayerSave(db, userId);
    let build = null;
    if (preferredBuildId && Array.isArray(state.builds)) {
      const found = state.builds.find((b) => b && !b.listedForSale && b.id === preferredBuildId);
      if (found) build = found;
    }
    if (!build) {
      build = state.builds[state.activeBuildIdx] || state.builds[0] || makeStarterBuild();
    }
    return buildInfoFromBuild(build, state.money, state);
  }

  function getPlayerLegalBuilds(state) {
    const results = [];
    const builds = Array.isArray(state && state.builds) ? state.builds : [];
    const activeIdx = state ? (state.activeBuildIdx || 0) : 0;
    for (let i = 0; i < builds.length; i++) {
      const b = builds[i];
      if (!b || b.listedForSale) continue;
      // Eligibility uses the garage build; race info strips trailer/cargo.
      const garageStats = computeBuildStats(b);
      if (!garageStats || !garageStats.isRaceReady) continue;
      const info = buildInfoFromBuild(b, state.money, state);
      results.push({ ...info, isActive: i === activeIdx });
    }
    return results;
  }

  function pickLegalBuildForClass(legalBuilds, classId) {
    const matching = legalBuilds.filter((item) => checkBuildClassEligibility(item.build, classId).eligible);
    if (matching.length === 0) return null;
    const active = matching.find((item) => item.isActive);
    if (active) return active;
    matching.sort((a, b) => ((b.stats && b.stats.topSpeed) || 0) - ((a.stats && a.stats.topSpeed) || 0));
    return matching[0];
  }

  function clearLobbyTimer(lobby) {
    if (lobby.waitTimer) {
      clearTimeout(lobby.waitTimer);
      lobby.waitTimer = null;
    }
    lobby.waitDeadline = null;
  }

  function broadcastLobbyState(lobby) {
    const count = lobby.players.length;
    if (count === 0) return;

    const status = count >= MIN_PLAYERS ? 'LOOKING_FOR_MORE' : 'SEARCHING';
    const message = count >= MIN_PLAYERS ? 'LOOKING FOR MORE...' : 'SEARCHING FOR PLAYER...';
    const now = Date.now();
    const remainingMs = lobby.waitDeadline ? Math.max(0, lobby.waitDeadline - now) : null;

    const cupClass = lobby.cupClass || getCupClassById('STANDARD');
    const entryFee = 0;
    const payload = JSON.stringify({
      type: 'lobby_state',
      status,
      message,
      mode: lobby.mode,
      anyEligible: false,
      scope: lobby.scope || 'global',
      cupId: lobby.cup ? lobby.cup.id : null,
      cupName: lobby.cup ? lobby.cup.name : '',
      classId: cupClass.id,
      classLabel: cupClass.fullLabel,
      onlineClassOnly: lobby.scope === 'local',
      entryFee,
      playerCount: count,
      maxPlayers: MAX_PLAYERS,
      waitDeadline: lobby.waitDeadline,
      remainingMs,
      serverTime: now,
      players: lobby.players.map((p) => ({
        clientId: p.clientId,
        username: p.username,
        buildName: p.buildName,
        chassisName: p.stats.chassisDef ? p.stats.chassisDef.name : 'SUV',
        body: (p.stats && p.stats.body) || 'suv',
        color: p.color || LIVERY_RGB[0],
        liftNorm: (p.stats && p.stats.liftNorm) || 0,
      })),
    });

    for (const p of lobby.players) {
      if (p.ws && p.ws.readyState === WebSocket.OPEN) {
        try {
          p.ws.send(payload);
        } catch {
          // Ignore send errors on closing sockets
        }
      }
    }
  }

  async function startMatchFromLobby(lobby) {
    clearLobbyTimer(lobby);
    if (lobby.players.length < MIN_PLAYERS) {
      broadcastLobbyState(lobby);
      return;
    }

    const candidates = lobby.players.splice(0, MAX_PLAYERS);
    const eligible = [];
    const cupClass = lobby.cupClass || getCupClassById('STANDARD');

    if (lobby.mode === 'tournament' && lobby.cup) {
      for (const p of candidates) {
        p.lobbyKey = null;
        if (p.userId == null) {
          sendJson(p.ws, { type: 'queue_error', error: 'Authentication required for online tournaments.' });
          continue;
        }
        try {
          const freshInfo = await loadAuthoritativePlayer(p.userId, p.buildId);
          if (!freshInfo.stats || !freshInfo.stats.isRaceReady) {
            sendJson(p.ws, { type: 'queue_error', error: 'Selected build is no longer race-ready.' });
            continue;
          }
          const classCheck = checkBuildClassEligibility(freshInfo.build, cupClass.id);
          if (!classCheck.eligible) {
            sendJson(p.ws, {
              type: 'queue_error',
              error: `Online ${cupClass.fullLabel} allows max ${cupClass.label} quality parts (build has ${classCheck.maxFoundQuality} parts).`,
            });
            continue;
          }
          p.build = freshInfo.build;
          p.buildId = freshInfo.buildId;
          p.buildName = freshInfo.buildName;
          p.stats = freshInfo.stats;
          p.color = freshInfo.color;
          eligible.push(p);
        } catch (err) {
          console.error('[Online] Failed to validate tournament player:', err.message);
          sendJson(p.ws, { type: 'queue_error', error: 'Failed to validate tournament entry.' });
        }
      }

      if (eligible.length < MIN_PLAYERS) {
        for (const p of eligible) {
          if (p.ws && p.ws.readyState === WebSocket.OPEN) {
            p.lobbyKey = lobby.key;
            lobby.players.push(p);
          }
        }
        broadcastLobbyState(lobby);
        return;
      }
    } else {
      for (const p of candidates) {
        p.lobbyKey = null;
        p.playerMoney = null;
        try {
          const freshInfo = await loadAuthoritativePlayer(p.userId, p.buildId);
          if (!freshInfo.stats || !freshInfo.stats.isRaceReady) {
            sendJson(p.ws, { type: 'queue_error', error: 'Selected build is no longer race-ready.' });
            continue;
          }
          p.build = freshInfo.build;
          p.buildId = freshInfo.buildId;
          p.buildName = freshInfo.buildName;
          p.stats = freshInfo.stats;
          p.color = freshInfo.color;
          eligible.push(p);
        } catch (err) {
          console.error('[Online] Failed to validate single-race build:', err.message);
          sendJson(p.ws, { type: 'queue_error', error: 'Failed to validate your build for online race.' });
        }
      }

      if (eligible.length < MIN_PLAYERS) {
        for (const p of eligible) {
          if (p.ws && p.ws.readyState === WebSocket.OPEN) {
            p.lobbyKey = lobby.key;
            lobby.players.push(p);
          }
        }
        broadcastLobbyState(lobby);
        return;
      }
    }

    const roomId = `room_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const room = new OnlineRaceRoom(
      roomId,
      eligible,
      { mode: lobby.mode, cup: lobby.cup, cupClass: lobby.cupClass, classId: cupClass.id, dbGet, dbRun, dbAll },
      (closedId) => {
        activeRooms.delete(closedId);
      }
    );
    activeRooms.set(roomId, room);

    if (lobby.players.length > 0) {
      broadcastLobbyState(lobby);
    } else {
      pruneLobbyIfEmpty(lobby);
    }
  }

  function removeFromAllLobbies(entry) {
    let removed = false;
    for (const seeker of Array.from(anyTournamentSeekers)) {
      if (seeker.entry === entry) {
        anyTournamentSeekers.delete(seeker);
        removed = true;
      }
    }
    for (const lobby of Array.from(lobbies.values())) {
      const idx = lobby.players.indexOf(entry);
      if (idx !== -1) {
        lobby.players.splice(idx, 1);
        entry.lobbyKey = null;
        if (lobby.players.length < MIN_PLAYERS) {
          clearLobbyTimer(lobby);
        }
        if (lobby.players.length > 0) {
          broadcastLobbyState(lobby);
        } else {
          pruneLobbyIfEmpty(lobby);
        }
        removed = true;
      }
    }
    return removed;
  }

  async function resolveScopeAndFormbarClass(entry, requestedScope = 'global') {
    let anyClassOnly = staticClassOnly;
    if (!anyClassOnly && typeof hasAnyOnlineClassOnlyEnabled === 'function') {
      anyClassOnly = await hasAnyOnlineClassOnlyEnabled();
    }

    const needLiveClassCheck = requestedScope === 'local' || anyClassOnly;
    if (!needLiveClassCheck) {
      return { ok: true, effectiveScope: 'global', activeClass: null };
    }

    if (entry.formbarRefreshToken && typeof fetchLiveFormbarActiveClass === 'function') {
      const live = await fetchLiveFormbarActiveClass(entry.formbarRefreshToken);
      if (live.ok) {
        entry.activeClass = live.activeClass;
        if (live.refreshToken) {
          entry.formbarRefreshToken = live.refreshToken;
        }
      } else if (requestedScope === 'local' || staticClassOnly) {
        return { ok: false, error: live.error || 'Could not verify your active Formbar class.' };
      } else {
        const defaultSettings = typeof getEffectiveClassSettings === 'function'
          ? await getEffectiveClassSettings(null)
          : { onlineClassOnly: false };
        if (defaultSettings && defaultSettings.onlineClassOnly) {
          return { ok: false, error: live.error || 'Could not verify your active Formbar class.' };
        }
        return { ok: true, effectiveScope: 'global', activeClass: null };
      }
    }

    let forcedClassOnly = staticClassOnly;
    if (!forcedClassOnly && typeof getEffectiveClassSettings === 'function') {
      const settings = await getEffectiveClassSettings(entry.activeClass);
      forcedClassOnly = Boolean(settings && settings.onlineClassOnly);
    }

    const effectiveScope = resolveEffectiveScope(requestedScope, forcedClassOnly);
    if (effectiveScope !== 'local') {
      return { ok: true, effectiveScope: 'global', activeClass: entry.activeClass || null };
    }

    if (!entry.activeClass) {
      if (!entry.formbarRefreshToken) {
        return {
          ok: false,
          error: 'Class info missing from your session. Please log out and sign back in through Formbar.',
        };
      }
      return {
        ok: false,
        error: 'You must be in an active Formbar class to play Local Class online right now. Join your class in Formbar and try again.',
      };
    }
    return { ok: true, effectiveScope: 'local', activeClass: entry.activeClass };
  }

  function addPlayerToLobby(lobby, entry, playerInfo) {
    entry.buildId = playerInfo.buildId;
    entry.buildName = playerInfo.buildName;
    entry.stats = playerInfo.stats;
    entry.color = playerInfo.color;
    entry.lobbyKey = lobby.key;

    lobby.players.push(entry);

    if (lobby.players.length >= MAX_PLAYERS) {
      startMatchFromLobby(lobby);
      return true;
    }

    if (lobby.players.length >= MIN_PLAYERS) {
      // Reset 15s countdown after every new player joins
      clearLobbyTimer(lobby);
      lobby.waitDeadline = Date.now() + WAIT_FOR_MORE_MS;
      lobby.waitTimer = setTimeout(() => {
        startMatchFromLobby(lobby);
      }, WAIT_FOR_MORE_MS);
    } else {
      clearLobbyTimer(lobby);
    }

    broadcastLobbyState(lobby);
    return false;
  }

  async function matchSeekersIntoLobby(lobby) {
    if (!lobby || lobby.mode !== 'tournament' || !lobby.cup) return;
    if (lobby.players.length === 0 || lobby.players.length >= MAX_PLAYERS) return;
    const cupClass = lobby.cupClass || getCupClassById('STANDARD');

    for (const seeker of Array.from(anyTournamentSeekers)) {
      if (lobby.players.length >= MAX_PLAYERS || !lobbies.has(lobby.key)) break;
      const e = seeker.entry;
      if (!e || !e.ws || e.ws.readyState !== WebSocket.OPEN) {
        anyTournamentSeekers.delete(seeker);
        continue;
      }
      if (seeker.scope !== lobby.scope) continue;
      if (lobby.scope === 'local' && seeker.formbarClassId !== lobby.formbarClassId) continue;

      try {
        const state = await loadPlayerSave(db, e.userId);
        if (!anyTournamentSeekers.has(seeker) || !e.ws || e.ws.readyState !== WebSocket.OPEN) continue;
        if (lobby.players.length >= MAX_PLAYERS || !lobbies.has(lobby.key)) break;
        const legalBuilds = getPlayerLegalBuilds(state);
        const chosen = pickLegalBuildForClass(legalBuilds, cupClass.id);
        if (!chosen) continue;

        anyTournamentSeekers.delete(seeker);
        const started = addPlayerToLobby(lobby, e, chosen);
        if (started) break;
      } catch (err) {
        console.error('[Online] Failed to match seeker into lobby:', err.message);
      }
    }
  }

  async function joinAnyTournament(entry, scope = 'global') {
    const attemptId = ++entry.joinAttemptId;
    if (entry.userId == null) {
      sendJson(entry.ws, { type: 'queue_error', error: 'Authentication required.' });
      return;
    }
    if (isUserAlreadyActiveElsewhere(entry.userId, entry)) {
      sendJson(entry.ws, {
        type: 'queue_error',
        error: 'You are already in an online queue or match in another tab.',
      });
      return;
    }

    try {
      const careerState = await loadPlayerSave(db, entry.userId);
      const gate = assertCareerAction(careerState.career, 'online');
      if (!gate.ok) {
        sendJson(entry.ws, { type: 'queue_error', error: gate.error || 'Online closed after 6PM.' });
        return;
      }
    } catch (err) {
      sendJson(entry.ws, { type: 'queue_error', error: 'Failed to validate career clock.' });
      return;
    }

    const classCheckRes = await resolveScopeAndFormbarClass(entry, scope);
    if (entry.joinAttemptId !== attemptId || !entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (!classCheckRes.ok) {
      sendJson(entry.ws, { type: 'queue_error', error: classCheckRes.error });
      return;
    }
    const effectiveScope = classCheckRes.effectiveScope;

    // Leave any other lobby or active room first
    removeFromAllLobbies(entry);
    if (entry.room && entry.racerId) {
      entry.room.handleDisconnect(entry.racerId);
      entry.room = null;
      entry.racerId = null;
    }

    const state = await loadPlayerSave(db, entry.userId);
    if (entry.joinAttemptId !== attemptId || !entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const legalBuilds = getPlayerLegalBuilds(state);
    if (legalBuilds.length === 0) {
      sendJson(entry.ws, {
        type: 'queue_error',
        error: 'No race-ready vehicles in your Garage. Visit Garage first.',
      });
      return;
    }

    // Find all open tournament lobbies matching scope & player eligibility
    const matchingLobbies = [];
    for (const lobby of lobbies.values()) {
      if (lobby.mode !== 'tournament' || !lobby.cup) continue;
      if (lobby.scope !== effectiveScope) continue;
      if (effectiveScope === 'local' && lobby.formbarClassId !== classCheckRes.activeClass) continue;
      if (lobby.players.length === 0 || lobby.players.length >= MAX_PLAYERS) continue;
      const cupClass = lobby.cupClass || getCupClassById('STANDARD');
      const chosen = pickLegalBuildForClass(legalBuilds, cupClass.id);
      if (!chosen) continue;
      matchingLobbies.push({ lobby, chosen });
    }

    if (matchingLobbies.length > 0) {
      matchingLobbies.sort((a, b) => b.lobby.players.length - a.lobby.players.length);
      const best = matchingLobbies[0];
      addPlayerToLobby(best.lobby, entry, best.chosen);
      return;
    }

    // No open eligible tournament lobby right now -> wait in seeker pool and auto-join next eligible lobby
    const previewBuild = legalBuilds.find((b) => b.isActive) || legalBuilds[0];
    entry.buildId = previewBuild.buildId;
    entry.buildName = previewBuild.buildName;
    entry.stats = previewBuild.stats;
    entry.color = previewBuild.color;
    entry.lobbyKey = null;

    anyTournamentSeekers.add({
      entry,
      scope: effectiveScope,
      formbarClassId: classCheckRes.activeClass,
    });

    sendJson(entry.ws, {
      type: 'lobby_state',
      status: 'SEARCHING_ANY',
      message: 'SEARCHING FOR OPEN ELIGIBLE TOURNAMENTS...',
      mode: 'tournament',
      anyEligible: true,
      scope: effectiveScope,
      onlineClassOnly: effectiveScope === 'local',
      cupId: null,
      cupName: 'ANY ELIGIBLE CUP',
      classId: null,
      classLabel: 'ANY ELIGIBLE CLASS',
      entryFee: 0,
      playerCount: 1,
      maxPlayers: MAX_PLAYERS,
      waitDeadline: null,
      remainingMs: null,
      serverTime: Date.now(),
      players: [{
        clientId: entry.clientId,
        username: entry.username,
        buildName: entry.buildName,
        chassisName: entry.stats.chassisDef ? entry.stats.chassisDef.name : 'SUV',
        body: (entry.stats && entry.stats.body) || 'suv',
        color: entry.color || LIVERY_RGB[0],
        liftNorm: (entry.stats && entry.stats.liftNorm) || 0,
      }],
    });
  }

  async function joinLobby(entry, mode = 'single', cupId = 'blue-square', classId = 'STANDARD', scope = 'global') {
    const attemptId = ++entry.joinAttemptId;
    if (entry.userId == null) {
      sendJson(entry.ws, { type: 'queue_error', error: 'Authentication required.' });
      return;
    }
    if (isUserAlreadyActiveElsewhere(entry.userId, entry)) {
      sendJson(entry.ws, {
        type: 'queue_error',
        error: 'You are already in an online queue or match in another tab.',
      });
      return;
    }

    try {
      const careerState = await loadPlayerSave(db, entry.userId);
      const gate = assertCareerAction(careerState.career, 'online');
      if (!gate.ok) {
        sendJson(entry.ws, { type: 'queue_error', error: gate.error || 'Online closed after 6PM.' });
        return;
      }
    } catch (err) {
      sendJson(entry.ws, { type: 'queue_error', error: 'Failed to validate career clock.' });
      return;
    }

    const classCheckRes = await resolveScopeAndFormbarClass(entry, scope);
    if (entry.joinAttemptId !== attemptId || !entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (!classCheckRes.ok) {
      sendJson(entry.ws, { type: 'queue_error', error: classCheckRes.error });
      return;
    }
    const effectiveScope = classCheckRes.effectiveScope;

    const lobby = getLobbyForRequest(mode, cupId, classId, effectiveScope, classCheckRes.activeClass);

    // Already in this lobby?
    if (lobby.players.includes(entry)) {
      broadcastLobbyState(lobby);
      return;
    }

    // Leave any other lobby or active room first
    removeFromAllLobbies(entry);
    if (entry.room && entry.racerId) {
      entry.room.handleDisconnect(entry.racerId);
      entry.room = null;
      entry.racerId = null;
    }

    const playerInfo = await loadAuthoritativePlayer(entry.userId);
    if (entry.joinAttemptId !== attemptId || !entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (!playerInfo.stats || !playerInfo.stats.isRaceReady) {
      sendJson(entry.ws, {
        type: 'queue_error',
        error: `Build not race-ready! Missing: ${playerInfo.stats ? sortSlotLabels(playerInfo.stats.missingRequired).join(', ') : 'parts'}. Visit Garage first.`,
      });
      return;
    }

    const cupClass = lobby.cupClass || getCupClassById('STANDARD');
    if (lobby.mode === 'tournament' && lobby.cup) {
      const classCheck = checkBuildClassEligibility(playerInfo.build, cupClass.id);
      if (!classCheck.eligible) {
        sendJson(entry.ws, {
          type: 'queue_error',
          error: `Online ${cupClass.fullLabel} allows max ${cupClass.label} quality parts (your build has ${classCheck.maxFoundQuality} parts).`,
        });
        return;
      }
    }

    const started = addPlayerToLobby(lobby, entry, playerInfo);
    if (!started && lobby.mode === 'tournament') {
      matchSeekersIntoLobby(lobby);
    }
  }

  function getOpenTournamentLobbies({ scope = 'global', formbarClassId = null } = {}) {
    const effectiveScope = resolveEffectiveScope(scope);
    const out = [];
    for (const lobby of lobbies.values()) {
      if (lobby.mode !== 'tournament' || !lobby.cup) continue;
      if (lobby.scope !== effectiveScope) continue;
      if (effectiveScope === 'local' && lobby.formbarClassId !== formbarClassId) continue;
      if (lobby.players.length === 0 || lobby.players.length >= MAX_PLAYERS) continue;
      const cupClass = lobby.cupClass || getCupClassById('STANDARD');
      out.push({
        key: lobby.key,
        cupId: lobby.cup.id,
        cupName: lobby.cup.name,
        cupShortName: lobby.cup.shortName,
        classId: cupClass.id,
        classLabel: cupClass.fullLabel,
        entryFee: 0,
        playerCount: lobby.players.length,
        maxPlayers: MAX_PLAYERS,
        scope: lobby.scope,
      });
    }
    out.sort((a, b) => b.playerCount - a.playerCount);
    return out;
  }

  server.on('upgrade', (req, socket, head) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath !== '/ws/online') {
      return;
    }

    sessionMiddleware(req, {}, async () => {
      if (!req.session || !req.session.user || !req.session.verifiedAuth) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      if (req.session.userId == null && dbGet) {
        try {
          const row = await dbGet('SELECT id FROM users WHERE username = ?', [req.session.user]);
          if (row) req.session.userId = row.id;
        } catch {
          // fall through to rejection below
        }
      }

      if (req.session.userId == null) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });
  });

  wss.on('connection', (ws, req) => {
    const clientId = crypto.randomBytes(4).toString('hex');
    const entry = {
      clientId,
      ws,
      username: String(req.session.user || 'PLAYER').slice(0, 18),
      userId: req.session.userId,
      activeClass: req.session.activeClass ?? null,
      formbarRefreshToken: req.session.formbarRefreshToken ?? null,
      joinAttemptId: 0,
      buildId: null,
      buildName: 'CUSTOM RIG',
      stats: null,
      color: LIVERY_RGB[0],
      lobbyKey: null,
      playerMoney: null,
      room: null,
      racerId: null,
      inputWindowStart: Date.now(),
      inputWindowCount: 0,
    };

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      // Every join names the rules the page runs; a page that sends none predates the check.
      const clientCompatError = () => checkSimCompat({
        clientCompat: typeof msg.compatHash === 'string' ? msg.compatHash.slice(0, 64) : 'missing',
      });

      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong', t: msg.t, serverTime: Date.now() });
      } else if (msg.type === 'join_private_race' && clientCompatError()) {
        const err = clientCompatError();
        sendJson(ws, { type: 'private_join_error', code: err.code, scope: err.scope, serverCompat: err.serverCompat, error: err.error });
      } else if ((msg.type === 'join_queue' || msg.type === 'join_any_tournament') && clientCompatError()) {
        const err = clientCompatError();
        sendJson(ws, { type: 'queue_error', code: err.code, scope: err.scope, serverCompat: err.serverCompat, error: err.error });
      } else if (msg.type === 'join_private_race') {
        const raceId = String(msg.raceId || '').slice(0, 64);
        const round = Number(msg.round);
        if (!raceId || !Number.isInteger(round) || round < 0) {
          sendJson(ws, { type: 'private_join_error', code: 'ROUND_MISMATCH', error: 'Invalid private race identity.' });
        } else {
          dbGet(
            'SELECT status, mode, descriptor_json, meta_json FROM race_sessions WHERE user_id = ? AND race_id = ? AND round = ?',
            [entry.userId, raceId, round]
          ).then(async (row) => {
            if (!row) {
              sendJson(ws, { type: 'private_join_error', code: 'SESSION_MISSING', error: 'Private race session not found.' });
              return;
            }
            let descriptor;
            try { descriptor = JSON.parse(row.descriptor_json); } catch { descriptor = null; }
            if (!descriptor || String(descriptor.raceId) !== raceId) {
              sendJson(ws, { type: 'private_join_error', code: 'ROUND_MISMATCH', error: 'Race descriptor mismatch.' });
              return;
            }
            let sessionMeta = {};
            try { sessionMeta = JSON.parse(row.meta_json || '{}'); } catch {}
            if (sessionMeta.pitStop && sessionMeta.pitStop.open) {
              sendJson(ws, { type: 'private_join_error', code: 'PIT_STOP_OPEN', error: 'Finish the pit stop before the next race.' });
              return;
            }
            const roomKeyForCompat = `${raceId}:${round}`;
            if (row.status !== 'SETTLED' && !privateRooms.has(roomKeyForCompat)) {
              // An update landed after this session was made (e.g. between tournament rounds).
              // Re-issue the round under the current rules and race it from the start.
              const sessionMismatch = checkSimCompat({ descriptor, track: loadServerTrack(descriptor.mapId, Boolean(descriptor.isRain), descriptor.weather) });
              if (sessionMismatch) {
                const previous = descriptor.compat || `v${descriptor.version ?? '?'}`;
                try {
                  descriptor = stampTrackDigest(reissueRaceDescriptor({
                    ...descriptor,
                    p1Build: convertLegacyBuild(descriptor.p1Build).build,
                    p2Build: convertLegacyBuild(descriptor.p2Build).build,
                  }));
                } catch (err) {
                  sendJson(ws, { type: 'private_join_error', code: 'VERSION_MISMATCH', error: 'This race was made by an earlier version of the game and cannot be resumed.' });
                  return;
                }
                await dbRun(
                  `UPDATE race_sessions SET descriptor_json = ?, updated_at = CURRENT_TIMESTAMP
                   WHERE user_id = ? AND race_id = ? AND round = ? AND status != 'SETTLED'`,
                  [JSON.stringify(descriptor), entry.userId, raceId, round]
                );
                console.warn(`[Online] Re-issued ${descriptor.mode} ${raceId}:${round} under ${descriptor.compat} (was ${previous}, scope ${sessionMismatch.scope})`);
              }
            }
            const roomKey = `${raceId}:${round}`;
            // Close any previous round room for the same raceId so round N+1 never reuses round N
            for (const [existingKey, existingRoom] of privateRooms.entries()) {
              if (existingKey.startsWith(`${raceId}:`) && existingKey !== roomKey) {
                existingRoom.close();
                privateRooms.delete(existingKey);
              }
            }
            let room = privateRooms.get(roomKey);
            if (room) {
              room.bindSocket(ws, descriptor.player2Active ? ['P1', 'P2'] : ['P1']);
            } else {
              if (row.status === 'SETTLED') {
                sendJson(ws, { type: 'race_finished', authorityMode: 'live', raceId, round, settlementStatus: 'SETTLED' });
                return;
              }
              room = new PrivateRaceRoom({
                id: raceId,
                descriptor,
                userId: entry.userId,
                ws,
                username: entry.username,
                dbGet,
                dbRun,
                dbAll,
                onClose: (closedKey) => privateRooms.delete(closedKey),
              });
              privateRooms.set(roomKey, room);
              dbRun(
                `UPDATE race_sessions
                 SET owner_token = ?, owner_heartbeat = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                 WHERE user_id = ? AND race_id = ? AND round = ?`,
                [room.ownerToken, entry.userId, raceId, round]
              ).catch((err) => console.warn('[Online] Failed to claim private room owner:', err?.message || err));
              room.handleJoin(ws);
            }
            entry.room = room;
            entry.racerId = 'P1';
          }).catch((err) => {
            console.error('[Online] Private race join failed:', err.message);
            sendJson(ws, { type: 'private_join_error', code: 'SESSION_MISSING', error: 'Unable to join private race.' });
          });
        }
      } else if (msg.type === 'ready') {
        if (entry.room && typeof entry.room.handleReady === 'function') {
          entry.room.handleReady(ws);
        }
      } else if (msg.type === 'pause_request') {
        if (entry.room && typeof entry.room.handlePause === 'function') {
          entry.room.handlePause(ws, msg.commandId);
        }
      } else if (msg.type === 'resume_request') {
        if (entry.room && typeof entry.room.handleResume === 'function') {
          entry.room.handleResume(ws, msg.commandId);
        }
      } else if (msg.type === 'fast_forward_round') {
        if (entry.room && typeof entry.room.handleFastForward === 'function') {
          entry.room.handleFastForward();
        }
      } else if (msg.type === 'join_queue') {
        joinLobby(
          entry,
          msg.mode === 'tournament' ? 'tournament' : 'single',
          msg.cupId || 'blue-square',
          msg.classId || 'STANDARD',
          msg.scope === 'local' ? 'local' : 'global'
        );
      } else if (msg.type === 'join_any_tournament') {
        joinAnyTournament(
          entry,
          msg.scope === 'local' ? 'local' : 'global'
        );
      } else if (msg.type === 'leave_queue') {
        entry.joinAttemptId += 1;
        removeFromAllLobbies(entry);
        if (entry.room && entry.racerId) {
          if (entry.room instanceof PrivateRaceRoom) {
            entry.room.handleDisconnect();
          } else {
            entry.room.handleDisconnect(entry.racerId);
          }
          entry.room = null;
          entry.racerId = null;
        }
      } else if (msg.type === 'select_tournament_build') {
        if (entry.room && entry.racerId) {
          entry.room.handleSelectTournamentBuild(entry.racerId, msg.buildIdx);
        }
      } else if (msg.type === 'forfeit') {
        if (entry.room && entry.racerId) {
          if (typeof entry.room.handleForfeit === 'function') {
            if (entry.room instanceof PrivateRaceRoom) {
              if (msg.quitTournament) entry.room.handleQuitTournament(ws);
              else entry.room.handleForfeit(ws);
            } else {
              entry.room.handleForfeit(entry.racerId);
            }
          }
        }
      } else if (msg.type === 'input') {
        const now = Date.now();
        if (now - entry.inputWindowStart >= 1000) {
          entry.inputWindowStart = now;
          entry.inputWindowCount = 0;
        }
        entry.inputWindowCount += 1;
        if (entry.inputWindowCount > MAX_INPUTS_PER_SEC) {
          return;
        }
        if (entry.room && entry.racerId) {
          if (entry.room instanceof PrivateRaceRoom) {
            entry.room.handleInput(msg.racerId === 'P2' ? 'P2' : 'P1', msg);
          } else {
            entry.room.handleInput(entry.racerId, msg);
          }
        }
      }
    });

    const handleSocketGone = () => {
      entry.joinAttemptId += 1;
      removeFromAllLobbies(entry);
      if (entry.room && entry.racerId) {
        if (entry.room instanceof PrivateRaceRoom) {
          entry.room.handleDisconnect();
        } else {
          entry.room.handleDisconnect(entry.racerId);
        }
        entry.room = null;
        entry.racerId = null;
      }
    };

    ws.on('error', (err) => {
      console.warn('[Online] Client socket error:', err && err.message ? err.message : err);
      handleSocketGone();
    });

    ws.on('close', handleSocketGone);
  });

  function isUserInActiveOnlineMatch(userId) {
    if (userId == null) return false;
    const uid = Number(userId);
    for (const room of activeRooms.values()) {
      if (room.closed || room.phase === 'FINISHED') continue;
      for (const c of room.clients.values()) {
        if (c.connected && Number(c.userId) === uid) {
          return true;
        }
      }
    }
    return false;
  }

  console.log('[FullSend] Online WebSocket server attached at /ws/online');
  return { wss, getOpenTournamentLobbies, isUserInActiveOnlineMatch };
}
