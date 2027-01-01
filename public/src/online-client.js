// WebSocket Online Multiplayer Client:
// - Matchmaking queue & lobby state sync
// - Server-authoritative state reconciliation with client-side prediction & visual smoothing
// - Remote entity interpolation (100ms jitter buffer + short extrapolation fallback)

import { RACE_GRID_SIZE } from './config.js';
import { stepRacerPhysics, stepBoulders, syncRacerBrokenParts } from './physics.js';
import { normalizeRaceInput, simCompatHash } from './race-sim.js';
import { quantizeRacerState } from './sim/world-step.js';

const FIXED_DT = 1 / 60;
let cachedCompat = null;
const compatHash = () => (cachedCompat || (cachedCompat = simCompatHash()));
const MIN_INTERP_DELAY_MS = 24; // ~1.5 frames at 60Hz for tight collision alignment
const MAX_INTERP_DELAY_MS = 75;
const SNAP_ERROR_THRESHOLD = 28;
const CONTACT_VEL_SNAP_THRESHOLD = 28;
const MAX_SNAPSHOTS = 30;
const MAX_PENDING_INPUTS = 90;
const MAX_PENDING_AGE_MS = 400;
const INPUT_PUMP_MS = 16; // 60 Hz input transmission decoupled from requestAnimationFrame

/** Phases where the live field is still being shown, including post-finish settlement. */
export function isLiveVisualPhase(phase) {
  return phase === 'RACING' || phase === 'FINISHING' || phase === 'ROUND_WAIT_NEXT' || phase === 'POST_FINISH_AI';
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function wrapAngle(a) {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function lerpAngle(a, b, t) {
  return a + wrapAngle(b - a) * t;
}

export function applySnapshotToRacer(r, s) {
  if (!r || !s) return;
  r.x = s.x;
  r.y = s.y;
  r.z = s.z;
  r.groundZ = s.groundZ;
  r.vx = s.vx;
  r.vy = s.vy;
  r.vz = s.vz;
  r.heading = s.heading;
  r.speed = s.speed;
  r.visualYaw = s.visualYaw;
  r.bounceOffset = s.bounceOffset;
  r.bouncePhase = s.bouncePhase;
  r.airborne = s.airborne;
  r.airTime = s.airTime;
  r.recentClimbVz = s.recentClimbVz;
  r.landingBoostFlash = s.landingBoostFlash;
  r.prevFwdSlope = s.prevFwdSlope;
  r.inclineDamageCooldown = s.inclineDamageCooldown;
  r.collisionDamageCooldown = s.collisionDamageCooldown;
  r.exploded = s.exploded;
  r.explodeTimer = s.explodeTimer;
  r.dnfReason = s.dnfReason || null;
  r.disconnected = Boolean(s.disconnected || s.dnfReason === 'quit');
  r.surface = s.surface;
  r.integrity = s.integrity;
  r.recharging = s.recharging;
  r.boostTimer = s.boostTimer;
  r.boostPadCooldown = s.boostPadCooldown;
  r.manualBoosting = s.manualBoosting;
  r.wasDrifting = s.wasDrifting;
  r.driftExitTimer = s.driftExitTimer;
  r.rumble = s.rumble;
  r.controllerRumble = s.controllerRumble || 0;
  // A part broke on the server: rebuild the local spec & hooks from the same build when we have
  // it, then take the server's values below so prediction never runs on a stale vehicle.
  // The broken ends come first: the axle end decides the drive mode of the rebuilt spec.
  if (s.suspensionBrokenEnd !== undefined) r.suspensionBrokenEnd = s.suspensionBrokenEnd;
  if (s.axleBrokenEnd !== undefined) r.axleBrokenEnd = s.axleBrokenEnd;
  if (s.pitRepairs !== undefined) r.pitRepairs = s.pitRepairs;
  if (Array.isArray(s.brokenPartUids)) syncRacerBrokenParts(r, s.brokenPartUids);
  r.gear = s.gear;
  if (s.maxGears !== undefined) r.maxGears = s.maxGears;
  if (s.inReverse !== undefined) r.inReverse = Boolean(s.inReverse);
  r.rpm = s.rpm;
  r.shiftCooldown = s.shiftCooldown;
  if (s.autoReverseTimer !== undefined) r.autoReverseTimer = s.autoReverseTimer;
  if (s.fourWdEngaged !== undefined) r.fourWdEngaged = Boolean(s.fourWdEngaged);
  if (s.drivetrainCooldown !== undefined) r.drivetrainCooldown = s.drivetrainCooldown;
  if (s.drivetrainMode !== undefined) r.drivetrainMode = s.drivetrainMode;
  if (s.lostGear !== undefined) r.lostGear = s.lostGear;
  if (s.tireDragSide !== undefined) r.tireDragSide = s.tireDragSide;
  if (s.stuckSteer !== undefined) r.stuckSteer = s.stuckSteer;
  if (s.capabilities && typeof s.capabilities === 'object') r.capabilities = { ...s.capabilities };
  if (s.hasLightBar !== undefined) r.hasLightBar = Boolean(s.hasLightBar);
  if (s.hasCucarachaHorn !== undefined) r.hasCucarachaHorn = Boolean(s.hasCucarachaHorn);
  if (s.hasSnorkel !== undefined) r.hasSnorkel = Boolean(s.hasSnorkel);
  if (s.specSync && r.spec) Object.assign(r.spec, s.specSync);
  if (Array.isArray(s.brokenPartLabels)) r.brokenPartLabels = s.brokenPartLabels;
  if (r.spec) {
    if (s.drivetrainMode !== undefined) r.spec.drivetrainMode = s.drivetrainMode;
    if (s.engineBroken !== undefined) r.spec.engineBroken = Boolean(s.engineBroken);
    if (s.noPowerOutput !== undefined) r.spec.noPowerOutput = Boolean(s.noPowerOutput);
    if (s.steeringBroken !== undefined) r.spec.steeringBroken = Boolean(s.steeringBroken);
    if (s.frontBrakesBroken !== undefined) r.spec.frontBrakesBroken = Boolean(s.frontBrakesBroken);
    if (s.rearBrakesBroken !== undefined) r.spec.rearBrakesBroken = Boolean(s.rearBrakesBroken);
    if (s.tiresBroken !== undefined) r.spec.tiresBroken = Boolean(s.tiresBroken);
    if (s.suspensionBroken !== undefined) r.spec.suspensionBroken = Boolean(s.suspensionBroken);
    if (s.wearArmor !== undefined) r.spec.wearArmor = s.wearArmor;
    if (s.liftArmor !== undefined) r.spec.liftArmor = s.liftArmor;
    if (s.liftFactor !== undefined) r.spec.liftFactor = s.liftFactor;
  }
  r.splineIdx = s.splineIdx;
  r.trackT = s.trackT;
  r.lap = s.lap;
  r.sectorPassed = s.sectorPassed;
  r.totalProgress = s.totalProgress;
  r.startedRace = s.startedRace;
  r.finished = s.finished;
  r.finishTime = s.finishTime;
  r.lapStartTime = s.lapStartTime;
  r.bestLapTime = s.bestLapTime == null ? Infinity : s.bestLapTime;
  r.wrongWay = s.wrongWay;
  r.rank = s.rank;
}

/** Local racers whose predicted car has crossed the final line, but whose finish the server has not confirmed. */
const unconfirmedFinish = new WeakSet();

/**
 * Take back a finish the local prediction made on its own: only the server finishes a car.
 * The final lap does not advance `lap`, so until the server confirms, the racer step would put
 * the car back at the start of that lap (a whole lap behind, "passed" by every rival). Keep its
 * progress running on past the line instead.
 */
function holdPredictedFinish(racer, totalLaps) {
  if (racer.finished) {
    racer.finished = false;
    racer.finishTime = 0;
    unconfirmedFinish.add(racer);
  }
  if (unconfirmedFinish.has(racer) && Number.isFinite(totalLaps)) {
    const t = racer.trackT || 0;
    racer.totalProgress = totalLaps + (t > 0.85 ? t - 1 : t);
  }
}

export class OnlineClient {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.ws = null;
    this.connected = false;
    this.pingInterval = null;

    this.rttMs = 0;
    this.clockOffsetMs = 0; // serverTime - clientTime
    this.hasClockSync = false;
    this.hasRttSync = false;

    this.queueConfig = { mode: 'single', cupId: 'blue-square', classId: 'STANDARD', scope: 'global', anyEligible: false };
    this.lobbyState = {
      status: 'CONNECTING',
      message: 'CONNECTING TO SERVER...',
      mode: 'single',
      anyEligible: false,
      scope: 'global',
      cupId: 'blue-square',
      cupName: '',
      classId: 'STANDARD',
      classLabel: 'STD CLASS',
      onlineClassOnly: false,
      entryFee: 0,
      playerCount: 0,
      maxPlayers: RACE_GRID_SIZE,
      waitDeadline: null,
      remainingMs: null,
      serverTime: Date.now(),
      players: [],
      error: '',
    };

    this.yourRacerId = null;
    this.latestPhase = 'COUNTDOWN';
    this.latestCountdownTimer = 3.0;
    this.latestRaceTime = 0;
    this.latestFinishGraceTimer = null;
    this.authFinished = false;
    this.authExploded = false;
    this.authDoneP2 = false; // split-screen Player 2 finished or wrecked (server confirmed)
    this.authExplodedP2 = false;
    this.smoothedFrameDt = FIXED_DT;

    this.inputSeq = 0;
    this.inputSeqP2 = 0;
    this.pendingInputs = [];
    this.pendingInputsP2 = [];
    this.snapshots = [];
    this.lastSnapshotReceivedAt = 0;
    this.snapshotJitterMs = 3;
    this.adaptiveInterpDelayMs = 28;
    this.visualErr = { x: 0, y: 0, z: 0, heading: 0 };
    this.visualErrP2 = { x: 0, y: 0, z: 0, heading: 0 };
    this.dummyParticles = [];
    this.pendingReconcile = null;
    this.pendingReconcileP2 = null;
    this.pendingBoulderUpdates = null;
    this.inputPumpInterval = null;
    this.inputReader = null;
  }

  _resetMatchBuffers() {
    this.stopInputPump();
    this.inputSeq = 0;
    this.inputSeqP2 = 0;
    this.pendingInputs = [];
    this.pendingInputsP2 = [];
    this.snapshots = [];
    this.lastSnapshotReceivedAt = 0;
    this.snapshotJitterMs = 3;
    this.adaptiveInterpDelayMs = 28;
    this.visualErr = { x: 0, y: 0, z: 0, heading: 0 };
    this.visualErrP2 = { x: 0, y: 0, z: 0, heading: 0 };
    this.pendingReconcile = null;
    this.pendingReconcileP2 = null;
    this.pendingBoulderUpdates = null;
    this.latestPhase = 'COUNTDOWN';
    this.latestCountdownTimer = 3.0;
    this.latestRaceTime = 0;
    this.latestFinishGraceTimer = null;
    this.authFinished = false;
    this.authExploded = false;
    this.authDoneP2 = false; // split-screen Player 2 finished or wrecked (server confirmed)
    this.authExplodedP2 = false;
  }

  _visualErrorFor(racerId) {
    return this.privateRaceId && racerId === 'P2' ? this.visualErrP2 : this.visualErr;
  }

  /**
   * Decoupled input pump so low-FPS render frames never starve the server.
   */
  startInputPump(readInputFn, readInputP2Fn = null) {
    this.stopInputPump();
    if (typeof readInputFn !== 'function') return;
    this.inputReader = readInputFn;
    this.inputReaderP2 = readInputP2Fn;
    this.inputPumpInterval = setInterval(() => this._pumpInput(), INPUT_PUMP_MS);
  }

  sendFastForwardRound() {
    this._send({
      type: 'fast_forward_round',
      raceId: this.privateRaceId || undefined,
      round: this.privateRound || 0,
    });
  }

  stopInputPump() {
    if (this.inputPumpInterval) {
      clearInterval(this.inputPumpInterval);
      this.inputPumpInterval = null;
    }
    this.inputReader = null;
    this.inputReaderP2 = null;
  }

  flushInputNow() {
    this._pumpInput();
  }

  _pumpInput() {
    if (!this.connected || !this.inputReader) return;
    if (!isLiveVisualPhase(this.latestPhase)) return;

    // Keep driving after the flag until the official result arrives, unless the car is wrecked.
    const raw = this.authExploded ? null : this.inputReader();
    if (raw) {
      this.inputSeq++;
      const cleanInput = normalizeRaceInput(raw);

      this._send({
        type: 'input',
        raceId: this.privateRaceId || undefined,
        round: this.privateRound || 0,
        racerId: 'P1',
        seq: this.inputSeq,
        input: cleanInput,
      });

      this.pendingInputs.push({
        seq: this.inputSeq,
        input: cleanInput,
        sentAt: performance.now(),
      });
      if (this.pendingInputs.length > MAX_PENDING_INPUTS) {
        this.pendingInputs.shift();
      }
    }

    if (this.inputReaderP2 && !this.authExplodedP2) {
      const rawP2 = this.inputReaderP2();
      if (rawP2) {
        this.inputSeqP2++;
        const cleanP2 = normalizeRaceInput(rawP2);
        this._send({
          type: 'input',
          raceId: this.privateRaceId || undefined,
          round: this.privateRound || 0,
          racerId: 'P2',
          seq: this.inputSeqP2,
          input: cleanP2,
        });
        this.pendingInputsP2.push({
          seq: this.inputSeqP2,
          input: cleanP2,
          sentAt: performance.now(),
        });
        if (this.pendingInputsP2.length > MAX_PENDING_INPUTS) {
          this.pendingInputsP2.shift();
        }
      }
    }
  }

  updateFrameMetrics(rawFrameDt) {
    const clamped = Math.max(0.004, Math.min(0.25, Number(rawFrameDt) || FIXED_DT));
    this.smoothedFrameDt = lerp(this.smoothedFrameDt, clamped, 0.15);
  }

  connectPrivateRace(raceId, round = 0) {
    this.disconnect();
    this._resetMatchBuffers();
    this.queueConfig = { mode: 'time-trial', cupId: null, classId: null, scope: 'private', anyEligible: false };
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/online`);
    this.ws = ws;
    this.privateRaceId = String(raceId);
    this.privateRound = Number(round) || 0;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this._sendPing();
      this.pingInterval = setInterval(() => this._sendPing(), 2000);
      this._send({
        type: 'join_private_race',
        raceId: this.privateRaceId,
        round: this.privateRound,
        protocolVersion: 3,
        compatHash: compatHash(),
      });
    });
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      this._handleMessage(msg);
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.stopInputPump();
      if (this.pingInterval) {
        clearInterval(this.pingInterval);
        this.pingInterval = null;
      }
      if (this.callbacks.onDisconnect) this.callbacks.onDisconnect();
    });
  }

  sendPrivateReady() {
    this._send({
      type: 'ready',
      raceId: this.privateRaceId,
      round: this.privateRound,
    });
  }

  sendPrivatePause(commandId = null) {
    this._send({
      type: 'pause_request',
      raceId: this.privateRaceId,
      round: this.privateRound,
      commandId,
    });
  }

  sendPrivateResume(commandId = null) {
    this._send({
      type: 'resume_request',
      raceId: this.privateRaceId,
      round: this.privateRound,
      commandId,
    });
  }

  connectAndQueue({ mode = 'single', cupId = 'blue-square', classId = 'STANDARD', scope = 'global', anyEligible = false } = {}) {
    this.disconnect();
    this._resetMatchBuffers();
    const normMode = mode === 'tournament' ? 'tournament' : 'single';
    const normCupId = cupId || 'blue-square';
    const normClassId = classId || 'STANDARD';
    const normScope = scope === 'local' ? 'local' : 'global';
    const normAny = Boolean(anyEligible && normMode === 'tournament');
    this.queueConfig = { mode: normMode, cupId: normCupId, classId: normClassId, scope: normScope, anyEligible: normAny };
    this.lobbyState = {
      status: 'CONNECTING',
      message: 'CONNECTING TO SERVER...',
      mode: normMode,
      anyEligible: normAny,
      scope: normScope,
      cupId: normAny ? null : normCupId,
      cupName: normAny ? 'ANY ELIGIBLE CUP' : '',
      classId: normAny ? null : normClassId,
      classLabel: normAny ? 'ANY ELIGIBLE CLASS' : '',
      onlineClassOnly: normScope === 'local',
      entryFee: 0,
      playerCount: 0,
      maxPlayers: RACE_GRID_SIZE,
      waitDeadline: null,
      remainingMs: null,
      serverTime: Date.now(),
      players: [],
      error: '',
    };

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/online`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this._sendPing();
      this.pingInterval = setInterval(() => this._sendPing(), 2000);
      if (normAny) {
        this._send({ type: 'join_any_tournament', scope: normScope, compatHash: compatHash() });
      } else {
        this._send({ type: 'join_queue', mode: normMode, cupId: normCupId, classId: normClassId, scope: normScope, compatHash: compatHash() });
      }
    });

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this._handleMessage(msg);
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.stopInputPump();
      if (this.pingInterval) {
        clearInterval(this.pingInterval);
        this.pingInterval = null;
      }
      if (this.callbacks.onDisconnect) {
        this.callbacks.onDisconnect();
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      this.lobbyState.error = 'Connection error. Please try again.';
    });
  }

  disconnect() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        if (old.readyState === WebSocket.OPEN) {
          old.send(JSON.stringify({ type: 'leave_queue' }));
        }
        old.close();
      } catch {
        // Ignore close errors
      }
    }
    this.connected = false;
    this.yourRacerId = null;
    this.privateRaceId = null;
    this.privateRound = 0;
    this._resetMatchBuffers();
  }

  selectTournamentBuild(buildIdx) {
    this._send({ type: 'select_tournament_build', buildIdx });
  }

  sendForfeit({ quitTournament = false } = {}) {
    this._send(quitTournament ? { type: 'forfeit', quitTournament: true } : { type: 'forfeit' });
  }

  _send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  _sendPing() {
    this._send({ type: 'ping', t: Date.now() });
  }

  _updateClockSync(serverTime, rttMs = 0, fromPong = false) {
    const estimatedOffset = serverTime - (Date.now() - rttMs * 0.5);
    if (!this.hasClockSync || (fromPong && !this.hasRttSync)) {
      this.clockOffsetMs = estimatedOffset;
      this.hasClockSync = true;
      if (fromPong) this.hasRttSync = true;
    } else if (fromPong) {
      this.clockOffsetMs = lerp(this.clockOffsetMs, estimatedOffset, 0.15);
    }
  }

  _handleMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'pong') {
      const rtt = Math.max(0, Date.now() - Number(msg.t || 0));
      this.rttMs = this.rttMs === 0 ? rtt : Math.round(lerp(this.rttMs, rtt, 0.25));
      this._updateClockSync(msg.serverTime, rtt, true);
      return;
    }

    if (msg.type === 'part_broken') {
      if (this.callbacks.onPartBroken && Array.isArray(msg.events)) {
        this.callbacks.onPartBroken(msg.events, msg.racerId);
      }
      return;
    }

    if (msg.type === 'player_state_sync') {
      if (this.callbacks.onPlayerStateSync && msg.player) {
        this.callbacks.onPlayerStateSync(msg.player, Array.isArray(msg.brokenParts) ? msg.brokenParts : []);
      }
      return;
    }

    if (msg.type === 'lobby_state') {
      this._updateClockSync(msg.serverTime, this.rttMs);
      this.lobbyState = {
        status: msg.status,
        message: msg.message,
        mode: msg.mode || this.queueConfig.mode,
        anyEligible: Boolean(msg.anyEligible),
        scope: msg.scope || this.queueConfig.scope || 'global',
        cupId: msg.cupId || (msg.anyEligible ? null : this.queueConfig.cupId),
        cupName: msg.cupName || '',
        classId: msg.classId || (msg.anyEligible ? null : (this.queueConfig.classId || 'STANDARD')),
        classLabel: msg.classLabel || '',
        onlineClassOnly: Boolean(msg.onlineClassOnly),
        entryFee: Number(msg.entryFee) || 0,
        playerCount: msg.playerCount,
        maxPlayers: msg.maxPlayers,
        waitDeadline: msg.waitDeadline,
        remainingMs: msg.remainingMs,
        serverTime: msg.serverTime,
        players: msg.players || [],
        error: '',
      };
      if (this.callbacks.onLobbyState) this.callbacks.onLobbyState(this.lobbyState);
      return;
    }

    if (msg.type === 'queue_error') {
      this.lobbyState = {
        ...this.lobbyState,
        status: 'ERROR',
        message: 'CANNOT JOIN QUEUE',
        error: msg.error || 'Unable to join online queue.',
      };
      if (this.callbacks.onError) this.callbacks.onError(this.lobbyState.error);
      return;
    }

    if (msg.type === 'private_join_error') {
      if (this.callbacks.onPrivateJoinError) {
        this.callbacks.onPrivateJoinError({
          code: msg.code || 'PRIVATE_JOIN_FAILED',
          scope: msg.scope || null,
          serverCompat: msg.serverCompat || null,
          error: msg.error || 'Unable to join the private race.',
        });
      }
      return;
    }

    if (msg.type === 'match_start') {
      this._resetMatchBuffers();
      this._updateClockSync(msg.serverTime, this.rttMs);
      this.yourRacerId = msg.yourRacerId;
      this.latestCountdownTimer = msg.countdownTimer;
      this.latestPhase = 'COUNTDOWN';
      if (this.callbacks.onMatchStart) this.callbacks.onMatchStart(msg);
      if (msg.authorityMode === 'private') this.sendPrivateReady();
      return;
    }

    if (msg.type === 'state_snapshot') {
      const receivedAt = Date.now();
      if (!this.hasClockSync) {
        this._updateClockSync(msg.serverTime, this.rttMs);
      }
      if (this.lastSnapshotReceivedAt > 0) {
        const deltaMs = receivedAt - this.lastSnapshotReceivedAt;
        const expectedMs = 1000 / 60;
        const instJitter = Math.min(60, Math.abs(deltaMs - expectedMs));
        this.snapshotJitterMs = lerp(this.snapshotJitterMs, instJitter, 0.15);
        this.adaptiveInterpDelayMs = Math.max(
          MIN_INTERP_DELAY_MS,
          Math.min(MAX_INTERP_DELAY_MS, MIN_INTERP_DELAY_MS + this.snapshotJitterMs * 2.0)
        );
      }
      this.lastSnapshotReceivedAt = receivedAt;

      this.latestPhase = msg.phase;
      this.latestCountdownTimer = msg.countdownTimer;
      this.latestRaceTime = msg.raceTime;
      this.latestFinishGraceTimer = msg.finishGraceTimer != null ? Number(msg.finishGraceTimer) : null;

      const byId = new Map();
      for (const r of msg.racers || []) {
        byId.set(r.id, r);
      }

      const authSelf = this.yourRacerId ? byId.get(this.yourRacerId) : null;
      if (authSelf) {
        this.authFinished = Boolean(authSelf.finished);
        this.authExploded = Boolean(authSelf.exploded);
      }
      const authP2 = this.privateRaceId ? byId.get('P2') : null;
      if (authP2) {
        this.authDoneP2 = Boolean(authP2.finished || authP2.exploded);
        this.authExplodedP2 = Boolean(authP2.exploded);
      }

      const snap = {
        serverTime: msg.serverTime,
        receivedAt,
        phase: msg.phase,
        countdownTimer: msg.countdownTimer,
        raceTime: msg.raceTime,
        acks: msg.acks || {},
        byId,
      };
      this.snapshots.push(snap);
      if (this.snapshots.length > MAX_SNAPSHOTS) {
        this.snapshots.shift();
      }
      this.pendingReconcile = snap;
      if (authP2) this.pendingReconcileP2 = snap;
      if (Array.isArray(msg.boulders)) {
        this.pendingBoulderUpdates = msg.boulders;
      }
      return;
    }

    if (msg.type === 'round_humans_done') {
      this.latestPhase = 'ROUND_WAIT_NEXT';
      this.stopInputPump();
      if (this.callbacks.onRoundHumansDone) this.callbacks.onRoundHumansDone(msg);
      return;
    }

    if (msg.type === 'player_disconnected') {
      if (this.callbacks.onPlayerDisconnected) {
        this.callbacks.onPlayerDisconnected(msg.racerId);
      }
      return;
    }

    if (msg.type === 'race_finished') {
      this.latestPhase = 'FINISHED';
      this.stopInputPump();
      if (this.callbacks.onRaceFinished) this.callbacks.onRaceFinished(msg);
      return;
    }

    if (msg.type === 'round_finished') {
      this.latestPhase = 'INTERMISSION';
      this.stopInputPump();
      if (this.callbacks.onRoundFinished) this.callbacks.onRoundFinished(msg);
      return;
    }

    if (msg.type === 'match_finished') {
      this.latestPhase = 'FINISHED';
      this.stopInputPump();
      if (this.callbacks.onMatchFinished) this.callbacks.onMatchFinished(msg);
    }
  }

  getLobbyRemainingSec() {
    if (!this.lobbyState || !this.lobbyState.waitDeadline) return null;
    const estServerNow = Date.now() + this.clockOffsetMs;
    return Math.max(0, (this.lobbyState.waitDeadline - estServerNow) / 1000);
  }

  /**
   * Reconcile local player with latest authoritative snapshot and replay unacknowledged inputs.
   * Caps prediction replay on low-FPS clients so they stay synced with authoritative server state.
   */
  reconcileLocalPlayer(localRacer, track, totalLaps, racerId = this.yourRacerId) {
    // Each split-screen car takes the snapshot once: sharing one slot would leave Player 2 on pure
    // prediction (no contacts, no confirmed finish).
    const isLocalP2 = Boolean(this.privateRaceId && racerId === 'P2');
    const slot = isLocalP2 ? 'pendingReconcileP2' : 'pendingReconcile';
    if (!this[slot] || !localRacer || !track) return;
    const snap = this[slot];
    this[slot] = null;

    const auth = snap.byId.get(racerId);
    if (!auth) return;

    const racerDone = Boolean(auth.finished || auth.exploded);
    if (isLocalP2) {
      this.authDoneP2 = racerDone;
      this.authExplodedP2 = Boolean(auth.exploded);
    } else {
      this.authFinished = Boolean(auth.finished);
      this.authExploded = Boolean(auth.exploded);
    }

    const nowMs = performance.now();
    const ackSeq = Number(snap.acks[racerId] || 0);
    const pendingForRacer = isLocalP2 ? this.pendingInputsP2 : this.pendingInputs;
    while (
      pendingForRacer.length > 0 &&
      (pendingForRacer[0].seq <= ackSeq || (nowMs - pendingForRacer[0].sentAt) > MAX_PENDING_AGE_MS)
    ) {
      pendingForRacer.shift();
    }

    // Capture current smooth visual pose, velocity & cosmetic bounce before resetting to authoritative state
    const prevVisX = localRacer.x;
    const prevVisY = localRacer.y;
    const prevVisZ = localRacer.z;
    const prevVisHeading = localRacer.heading;
    const prevVx = localRacer.vx || 0;
    const prevVy = localRacer.vy || 0;
    const prevCollisionCd = localRacer.collisionDamageCooldown || 0;
    const prevBounceOffset = localRacer.bounceOffset || 0;
    const prevBouncePhase = localRacer.bouncePhase || 0;
    const prevRumble = localRacer.rumble || 0;
    const wasExploded = Boolean(localRacer.exploded);

    // Reset to authoritative server state
    applySnapshotToRacer(localRacer, auth);
    unconfirmedFinish.delete(localRacer); // the replay below crosses the line again if it still applies

    const serverCollisionHit = (auth.collisionDamageCooldown || 0) > prevCollisionCd + 0.01;
    const visualErr = this._visualErrorFor(racerId);

    // Cap replay when a focused client is actually rendering slowly, so the
    // player stays on the server pose instead of diverging. Unfocused and
    // hidden windows pause animation frames; that gap must not lock prediction.
    const presentationAsleep = typeof document !== 'undefined'
      && (document.hidden || !document.hasFocus());
    let maxReplayTicks = 15; // Up to 250ms RTT at 60Hz without rubberbanding
    if (!presentationAsleep && this.smoothedFrameDt > 0.05) {
      maxReplayTicks = 0; // < 20 FPS: lock tightly to server pose
    } else if (!presentationAsleep && this.smoothedFrameDt > 0.035) {
      maxReplayTicks = 6; // 20-28 FPS: short prediction window
    }

    // Replay each unacknowledged 60Hz input as exactly 1 fixed tick (avoids setInterval timestamp jitter).
    // After a confirmed finish, keep predicting only while settlement is showing the cooldown lap.
    const finishConfirmed = racerDone;
    const predictAfterFinish = snap.phase === 'FINISHING' || snap.phase === 'POST_FINISH_AI';
    if ((((snap.phase === 'RACING' && !finishConfirmed) || predictAfterFinish) && !auth.exploded && maxReplayTicks > 0)) {
      this.dummyParticles.length = 0;
      const replayCount = Math.min(pendingForRacer.length, maxReplayTicks);
      for (let i = 0; i < replayCount; i++) {
        const item = pendingForRacer[i];
        stepRacerPhysics(
          localRacer,
          item.input,
          track,
          FIXED_DT,
          snap.raceTime + (i + 1) * FIXED_DT,
          this.dummyParticles,
          totalLaps
        );
        // Same tick-boundary snap as the server's stepWorld.
        quantizeRacerState(localRacer);
        // Never allow client prediction to mark the player finished before server confirms
        if (!finishConfirmed) holdPredictedFinish(localRacer, totalLaps);
      }
    } else if (auth.exploded || (!predictAfterFinish && (finishConfirmed || snap.phase !== 'RACING'))) {
      pendingForRacer.length = 0;
    }

    // Keep cosmetic suspension bounce continuous and never let older snapshots cause micro-rumble
    localRacer.bouncePhase = prevBouncePhase;
    localRacer.bounceOffset = lerp(prevBounceOffset, localRacer.bounceOffset || 0, 0.25);
    const authDone = Boolean(auth.finished || auth.exploded || snap.phase !== 'RACING');
    if (authDone) {
      localRacer.controllerRumble = 0;
      if (wasExploded && auth.exploded) {
        localRacer.rumble = Math.min(prevRumble, auth.rumble || 0);
      } else {
        localRacer.rumble = auth.rumble || 0;
      }
    } else {
      localRacer.rumble = Math.max(prevRumble, auth.rumble || 0);
    }

    // Compare POST-replay velocity against previous predicted velocity (both at client time T)
    // so normal acceleration/braking/turning never false-triggers a hard snap under RTT.
    const postReplayVelErr = Math.hypot((localRacer.vx || 0) - prevVx, (localRacer.vy || 0) - prevVy);
    const serverContact = serverCollisionHit || postReplayVelErr > CONTACT_VEL_SNAP_THRESHOLD;

    // Snap immediately on genuine server-detected collisions or large errors so cars never
    // blend/phase through each other; smooth out minor sub-threshold drift.
    const dx = prevVisX - localRacer.x;
    const dy = prevVisY - localRacer.y;
    const dz = prevVisZ - localRacer.z;
    const dHeading = wrapAngle(prevVisHeading - localRacer.heading);
    const posErr = Math.hypot(dx, dy);

    if (serverContact || posErr > SNAP_ERROR_THRESHOLD || localRacer.exploded) {
      visualErr.x = 0;
      visualErr.y = 0;
      visualErr.z = 0;
      visualErr.heading = 0;
    } else if (posErr > 0.12 || Math.abs(dz) > 0.12 || Math.abs(dHeading) > 0.005) {
      visualErr.x = dx;
      visualErr.y = dy;
      visualErr.z = dz;
      visualErr.heading = dHeading;
      localRacer.x += dx;
      localRacer.y += dy;
      localRacer.z += dz;
      localRacer.heading += dHeading;
    } else {
      visualErr.x = 0;
      visualErr.y = 0;
      visualErr.z = 0;
      visualErr.heading = 0;
    }
  }

  /**
   * Predict local player physics for one 60Hz fixed tick.
   * No client-side racer or boulder collisions are simulated — server snapshots are authoritative.
   */
  stepLocalPrediction(localRacer, input, track, dt, raceTime, particles, totalLaps, racers = null, boulders = null, authoritativeDone = null, racerId = 'P1') {
    if (!localRacer || !track) return;
    localRacer.deferPartBreakageToServer = true;
    const visualErr = this._visualErrorFor(racerId);

    // Strip visual error so physics runs strictly on pure predicted state
    localRacer.x -= visualErr.x;
    localRacer.y -= visualErr.y;
    localRacer.z -= visualErr.z;
    localRacer.heading -= visualErr.heading;

    const exploded = Boolean(localRacer.exploded)
      || (racerId === 'P2' ? this.authExplodedP2 : this.authExploded);
    const finishConfirmed = racerId === 'P2' ? this.authDoneP2 : (this.authFinished || this.authExploded);
    const predictAfterFinish = this.latestPhase === 'FINISHING' || this.latestPhase === 'POST_FINISH_AI';
    if (!exploded && ((this.latestPhase === 'RACING' && !finishConfirmed) || predictAfterFinish)) {
      const cleanInput = normalizeRaceInput(input);

      stepRacerPhysics(localRacer, cleanInput, track, dt, raceTime, particles, totalLaps);
      quantizeRacerState(localRacer);
      // Gate finish strictly on authoritative server state so local prediction
      // never falsely finishes the car or drops progress before the server confirms.
      if (!finishConfirmed) holdPredictedFinish(localRacer, totalLaps);
    } else {
      localRacer.controllerRumble = 0;
      if (localRacer.rumble > 0) {
        localRacer.rumble *= Math.exp(-(localRacer.exploded ? 3.5 : 4.5) * dt);
        if (localRacer.rumble < 0.01) localRacer.rumble = 0;
      }
    }

    // Re-apply smooth visual offset for rendering & camera
    localRacer.x += visualErr.x;
    localRacer.y += visualErr.y;
    localRacer.z += visualErr.z;
    localRacer.heading += visualErr.heading;
  }

  /**
   * Decay visual reconciliation offset once per render frame using real elapsed time
   * so low-FPS clients don't smooth corrections in slow motion.
   */
  decayVisualError(localRacer, rawDt, racerId = 'P1') {
    if (!localRacer) return;
    const visualErr = this._visualErrorFor(racerId);
    if (
      visualErr.x === 0 &&
      visualErr.y === 0 &&
      visualErr.z === 0 &&
      visualErr.heading === 0
    ) {
      return;
    }

    localRacer.x -= visualErr.x;
    localRacer.y -= visualErr.y;
    localRacer.z -= visualErr.z;
    localRacer.heading -= visualErr.heading;

    const clampedDt = Math.max(0.001, Math.min(0.25, Number(rawDt) || FIXED_DT));
    const decay = Math.exp(-14 * clampedDt);
    visualErr.x *= decay;
    visualErr.y *= decay;
    visualErr.z *= decay;
    visualErr.heading *= decay;
    if (Math.abs(visualErr.x) < 0.01) visualErr.x = 0;
    if (Math.abs(visualErr.y) < 0.01) visualErr.y = 0;
    if (Math.abs(visualErr.z) < 0.01) visualErr.z = 0;
    if (Math.abs(visualErr.heading) < 0.001) visualErr.heading = 0;

    localRacer.x += visualErr.x;
    localRacer.y += visualErr.y;
    localRacer.z += visualErr.z;
    localRacer.heading += visualErr.heading;
  }

  /**
   * Interpolate all remote racers (other humans & server bots) strictly from buffered snapshots.
   * If a snapshot is late, holds the last authoritative pose without extrapolating forward.
   */
  applyRemoteInterpolation(racers) {
    if (this.snapshots.length === 0) return;

    const latest = this.snapshots[this.snapshots.length - 1];
    const renderServerTime = Date.now() + this.clockOffsetMs - this.adaptiveInterpDelayMs;

    // Find bracketing snapshots s0 <= renderServerTime <= s1
    let s0 = this.snapshots[0];
    let s1 = latest;
    let foundBracket = false;

    for (let i = this.snapshots.length - 1; i >= 1; i--) {
      if (this.snapshots[i - 1].serverTime <= renderServerTime && renderServerTime <= this.snapshots[i].serverTime) {
        s0 = this.snapshots[i - 1];
        s1 = this.snapshots[i];
        foundBracket = true;
        break;
      }
    }

    for (const r of racers) {
      if (r.id === this.yourRacerId) continue;
      if (this.privateRaceId && r.id === 'P2') continue;

      const latestState = latest.byId.get(r.id);
      if (!latestState) continue;

      // Sync discrete / HUD / status fields from latest authoritative snapshot
      applySnapshotToRacer(r, latestState);

      if (foundBracket) {
        const a = s0.byId.get(r.id);
        const b = s1.byId.get(r.id);
        if (a && b) {
          const span = Math.max(1, s1.serverTime - s0.serverTime);
          const t = Math.max(0, Math.min(1, (renderServerTime - s0.serverTime) / span));
          r.x = lerp(a.x, b.x, t);
          r.y = lerp(a.y, b.y, t);
          r.z = lerp(a.z, b.z, t);
          r.groundZ = lerp(a.groundZ, b.groundZ, t);
          r.vx = lerp(a.vx, b.vx, t);
          r.vy = lerp(a.vy, b.vy, t);
          r.vz = lerp(a.vz, b.vz, t);
          r.heading = lerpAngle(a.heading, b.heading, t);
          r.speed = lerp(a.speed, b.speed, t);
          r.visualYaw = lerp(a.visualYaw, b.visualYaw, t);
          r.bounceOffset = lerp(a.bounceOffset, b.bounceOffset, t);
          r.rpm = lerp(a.rpm, b.rpm, t);
        }
      } else if (renderServerTime < this.snapshots[0].serverTime) {
        const earliest = this.snapshots[0].byId.get(r.id);
        if (earliest) {
          r.x = earliest.x;
          r.y = earliest.y;
          r.z = earliest.z;
          r.groundZ = earliest.groundZ;
          r.heading = earliest.heading;
          r.speed = earliest.speed;
          r.visualYaw = earliest.visualYaw;
          r.bounceOffset = earliest.bounceOffset;
          r.rpm = earliest.rpm;
        }
      }
      // If renderServerTime > latest.serverTime: hold latestState pose (no extrapolation).
    }
  }

  /**
   * Sync authoritative hit/despawned boulder updates from the server and step hit boulders smoothly at 60Hz.
   */
  applyBoulderSync(boulders, dt, track, particles) {
    if (!boulders || boulders.length === 0) return;

    if (this.pendingBoulderUpdates) {
      const updates = this.pendingBoulderUpdates;
      this.pendingBoulderUpdates = null;
      for (let i = 0; i < updates.length; i++) {
        const u = updates[i];
        const b = boulders[u.id];
        if (!b) continue;
        if (u.despawned) {
          b.hit = true;
          b.despawned = true;
          b.vx = 0;
          b.vy = 0;
          b.vz = 0;
        } else {
          b.hit = true;
          b.despawned = false;
          b.x = u.x;
          b.y = u.y;
          b.z = u.z;
          b.groundZ = u.groundZ;
          b.vx = u.vx;
          b.vy = u.vy;
          b.vz = u.vz;
          b.stoppedTimer = u.stoppedTimer;
        }
      }
    }

    stepBoulders(boulders, track, dt, particles);
  }
}
