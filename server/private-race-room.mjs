import { WebSocket } from 'ws';
import crypto from 'node:crypto';
import {
  createRaceSimulation,
  stepRaceSimulation,
  normalizeRaceInput,
  makeNeutralInput,
  isRacerDone,
  FIXED_DT,
} from '../public/src/race-sim.js';
import { DNF_REASONS } from '../public/src/config.js';
import { MAPS } from '../public/src/track-data.js';
import { loadServerTrack } from './track-loader.mjs';

const SNAPSHOT_EVERY_TICKS = 2;
const RECONNECT_GRACE_MS = 60 * 1000;
const MAX_RACE_TIME_SEC = 900;
const MAX_INPUTS_PER_SEC = 120;

function sendJson(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(payload)); } catch {}
  }
}

function isFiniteInput(raw) {
  if (!raw || typeof raw !== 'object') return makeNeutralInput();
  return normalizeRaceInput(raw, { quantize: false });
}

export class PrivateRaceRoom {
  constructor({ id, descriptor, userId, ws, username, dbGet, dbRun, onClose }) {
    this.id = id;
    this.descriptor = descriptor;
    this.userId = userId;
    this.username = username || 'PLAYER';
    this.dbGet = dbGet;
    this.dbRun = dbRun;
    this.onClose = onClose;
    this.ownerToken = crypto.randomBytes(16).toString('hex');
    this.closed = false;
    this.phase = 'COUNTDOWN';
    this.round = descriptor.round || 0;
    this.countdownTimer = 3;
    this.raceTime = 0;
    this.tickCount = 0;
    this.accumulator = 0;
    this.lastHrMs = performance.now();
    this.finishLatched = false;
    this.settlementStatus = 'NONE';
    this.receipt = null;
    this.disconnectAt = null;
    this.reconnectGraceTimer = null;

    const mapDef = MAPS.find((m) => m.id === descriptor.mapId) || MAPS[0];
    this.track = loadServerTrack(mapDef, Boolean(descriptor.isRain));
    this.sim = createRaceSimulation(descriptor, this.track);
    if (!this.sim.ok) throw new Error(this.sim.error);

    this.clients = new Map();
    const racerIds = ['P1'];
    if (descriptor.player2Active) racerIds.push('P2');
    this.clients.set('P1', this._makeClient('P1', ws));
    if (descriptor.player2Active) this.clients.set('P2', this._makeClient('P2', ws));

    this.interval = setInterval(() => this._loopStep(), 16);
    this.ownerHeartbeatInterval = setInterval(() => {
      if (!this.dbRun || this.closed) return;
      this.dbRun(
        `UPDATE race_sessions
         SET owner_heartbeat = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE race_id = ? AND round = ? AND owner_token = ?`,
        [this.id, this.round, this.ownerToken]
      ).catch(() => {});
    }, 30000);
  }

  _makeClient(racerId, ws) {
    return {
      racerId,
      ws,
      connected: true,
      epoch: 1,
      latestSeq: 0,
      appliedSeq: 0,
      latestInput: makeNeutralInput(),
      pendingShiftUp: false,
      pendingShiftDown: false,
      pendingToggle4wd: false,
      inputWindowStart: Date.now(),
      inputWindowCount: 0,
    };
  }

  bindSocket(ws, racerIds = ['P1']) {
    for (const racerId of racerIds) {
      const client = this.clients.get(racerId);
      if (!client) continue;
      client.ws = ws;
      client.connected = true;
      client.epoch += 1;
      client.latestSeq = 0;
      client.appliedSeq = 0;
      client.latestInput = makeNeutralInput();
      client.pendingShiftUp = false;
      client.pendingShiftDown = false;
      client.pendingToggle4wd = false;
    }
    if (this.reconnectGraceTimer) {
      clearTimeout(this.reconnectGraceTimer);
      this.reconnectGraceTimer = null;
    }
    this.disconnectAt = null;
    if (this.phase === 'PAUSED') {
      this._clearInputs();
    }
    this._broadcastMatchStart();
  }

  handleJoin(ws) {
    this._broadcastMatchStart([ws]);
  }

  handleReady(ws) {
    if (this.phase !== 'COUNTDOWN') {
      sendJson(ws, { type: 'private_ready_ack', raceId: this.id, round: this.round, phase: this.phase });
      return;
    }
    sendJson(ws, { type: 'private_ready_ack', raceId: this.id, round: this.round, phase: this.phase });
  }

  handlePause(ws, commandId) {
    if (this.closed || this.phase === 'FINISHED' || this.phase === 'FINISHING') return;
    if (this.phase === 'RACING' || this.phase === 'COUNTDOWN') {
      this.phase = 'PAUSED';
      this._clearInputs();
      this._broadcastSnapshot();
      sendJson(ws, { type: 'pause_ack', raceId: this.id, round: this.round, commandId: commandId || null, paused: true });
    }
  }

  handleResume(ws, commandId) {
    if (this.closed || this.phase !== 'PAUSED') return;
    this.phase = 'RACING';
    this._clearInputs();
    this._broadcastSnapshot();
    sendJson(ws, { type: 'resume_ack', raceId: this.id, round: this.round, commandId: commandId || null, paused: false });
  }

  handleDisconnect() {
    for (const client of this.clients.values()) {
      client.connected = false;
      client.ws = null;
      client.latestInput = makeNeutralInput();
    }
    if (this.phase === 'RACING' || this.phase === 'COUNTDOWN') {
      this.phase = 'PAUSED';
    }
    this.disconnectAt = Date.now();
    this._broadcastSnapshot();
    if (this.reconnectGraceTimer) clearTimeout(this.reconnectGraceTimer);
    this.reconnectGraceTimer = setTimeout(() => {
      if (this.closed) return;
      this.handleForfeit(null, DNF_REASONS.QUIT);
      this.close();
    }, RECONNECT_GRACE_MS);
  }

  handleInput(racerId, msg) {
    if (this.closed || this.phase !== 'RACING') return;
    if (!['P1', 'P2'].includes(racerId)) return;
    if (racerId === 'P2' && !this.descriptor.player2Active) return;
    const client = this.clients.get(racerId);
    if (!client || !client.connected) return;
    if (String(msg.raceId) !== String(this.id) || Number(msg.round) !== this.round) return;

    const now = Date.now();
    if (now - client.inputWindowStart >= 1000) {
      client.inputWindowStart = now;
      client.inputWindowCount = 0;
    }
    client.inputWindowCount += 1;
    if (client.inputWindowCount > MAX_INPUTS_PER_SEC) return;

    const seq = Number.isInteger(msg.seq) ? msg.seq : parseInt(msg.seq, 10);
    if (!Number.isInteger(seq) || seq <= client.latestSeq) return;
    const input = isFiniteInput(msg.input);
    client.latestSeq = seq;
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

  handleForfeit(ws, reason = DNF_REASONS.FORFEIT) {
    if (this.closed || this.phase === 'FINISHED' || this.phase === 'FINISHING') return;
    for (const racer of this.sim.racers) {
      if (racer.playerNum === 1 || (this.descriptor.player2Active && racer.playerNum === 2)) {
        if (!racer.finished && !racer.exploded) {
          racer.finished = true;
          racer.exploded = true;
          racer.dnfReason = reason;
          racer.speed = 0;
          racer.vx = 0;
          racer.vy = 0;
        }
      }
    }
    this._freezeTerminal('FORFEIT');
  }

  _clearInputs() {
    for (const client of this.clients.values()) {
      client.latestInput = makeNeutralInput();
      client.pendingShiftUp = false;
      client.pendingShiftDown = false;
      client.pendingToggle4wd = false;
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
    if (this.phase === 'PAUSED' || this.phase === 'FINISHED' || this.phase === 'FINISHING') return;

    if (this.phase === 'COUNTDOWN') {
      this.tickCount++;
      this.countdownTimer -= dt;
      if (this.countdownTimer <= -0.45) this.phase = 'RACING';
    } else if (this.phase === 'RACING') {
      this.tickCount++;
      this.raceTime += dt;

      const p1 = this.clients.get('P1');
      const p2 = this.clients.get('P2');
      const p1Input = p1 && p1.connected ? {
        ...p1.latestInput,
        shiftUp: p1.pendingShiftUp,
        shiftDown: p1.pendingShiftDown,
        toggle4wd: p1.pendingToggle4wd,
      } : makeNeutralInput();
      const p2Input = p2 && p2.connected ? {
        ...p2.latestInput,
        shiftUp: p2.pendingShiftUp,
        shiftDown: p2.pendingShiftDown,
        toggle4wd: p2.pendingToggle4wd,
      } : makeNeutralInput();
      if (p1) {
        p1.pendingShiftUp = false;
        p1.pendingShiftDown = false;
        p1.pendingToggle4wd = false;
        p1.appliedSeq = p1.latestSeq;
      }
      if (p2) {
        p2.pendingShiftUp = false;
        p2.pendingShiftDown = false;
        p2.pendingToggle4wd = false;
        p2.appliedSeq = p2.latestSeq;
      }

      stepRaceSimulation(this.sim, {
        p1Input,
        p2Input: this.descriptor.player2Active ? p2Input : null,
        isRacing: true,
        particles: [],
      });

      if (this.sim.allHumansDone || this.raceTime >= MAX_RACE_TIME_SEC) {
        this._freezeTerminal(this.sim.allHumansDone ? 'COMPLETE' : 'TIME_LIMIT');
        return;
      }
    }

    if (this.tickCount % SNAPSHOT_EVERY_TICKS === 0) this._broadcastSnapshot();
  }

  _terminalResult() {
    const sorted = [...this.sim.racers].sort((a, b) => b.totalProgress - a.totalProgress);
    sorted.forEach((r, idx) => { r.rank = idx + 1; });
    const p1 = sorted.find((r) => r.playerNum === 1);
    const p2 = this.descriptor.player2Active ? sorted.find((r) => r.playerNum === 2) : null;
    const resultRacer = (r) => r ? {
      id: r.id,
      playerNum: r.playerNum,
      finished: Boolean(r.finished),
      exploded: Boolean(r.exploded),
      dnfReason: r.dnfReason || null,
      finishTime: r.finished && !r.exploded ? r.finishTime : null,
      bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
      rank: r.rank,
      brokenPartUids: Array.isArray(r.brokenPartUids) ? [...r.brokenPartUids] : [],
    } : null;
    return {
      raceId: this.id,
      round: this.round,
      terminalTick: this.tickCount,
      raceTime: this.raceTime,
      mode: this.descriptor.mode,
      standings: sorted.map((r) => ({
        id: r.id,
        rank: r.rank,
        finished: Boolean(r.finished),
        exploded: Boolean(r.exploded),
        dnfReason: r.dnfReason || null,
        finishTime: r.finished && !r.exploded ? r.finishTime : null,
        extrapolated: false,
      })),
      p1: resultRacer(p1),
      p2: resultRacer(p2),
    };
  }

  async _freezeTerminal(reason) {
    if (this.finishLatched) return;
    this.finishLatched = true;
    this.phase = 'FINISHING';
    this.settlementStatus = 'PERSISTING';
    this._clearInputs();
    this._broadcastSnapshot();

    const terminal = this._terminalResult();
    terminal.reason = reason;

    try {
      const raceSettlement = await import('./race-settlement.mjs');
      const db = { get: this.dbGet, run: this.dbRun };
      let result;
      if (this.descriptor.mode === 'CONTEST') {
        result = await raceSettlement.settleLiveContestFinish(db, {
          userId: this.userId,
          contestId: this.id,
          terminalResult: terminal,
        });
      } else if (this.descriptor.mode === 'TOURNAMENT') {
        result = await raceSettlement.settleLiveTournamentRoundFinish(db, {
          userId: this.userId,
          tournamentId: this.id,
          round: this.round,
          terminalResult: terminal,
        });
      } else {
        result = await raceSettlement.settleLiveTimeTrialFinish(db, {
          userId: this.userId,
          playerName: this.username,
          raceId: this.id,
          terminalResult: terminal,
        });
      }
      if (result.ok) {
        this.receipt = result.data;
        this.phase = 'FINISHED';
        this.settlementStatus = 'SETTLED';
      } else {
        this.phase = 'FINISHED';
        this.settlementStatus = 'SAVE_RETRYABLE_ERROR';
        this.receipt = { code: result.code, error: result.error };
      }
    } catch (err) {
      this.phase = 'FINISHED';
      this.settlementStatus = 'SAVE_RETRYABLE_ERROR';
      this.receipt = { code: 'SETTLEMENT_FAILED', error: err?.message || 'Settlement failed.' };
    }

    for (const client of this.clients.values()) {
      if (!client.connected) continue;
      sendJson(client.ws, {
        type: 'race_finished',
        authorityMode: 'live',
        raceId: this.id,
        round: this.round,
        terminalTick: terminal.terminalTick,
        settlementStatus: this.settlementStatus,
        receiptId: this.receipt?.receiptId || null,
        terminal,
        result: this.receipt,
      });
    }
  }

  _broadcastMatchStart(targets = null) {
    const payload = {
      type: 'match_start',
      authorityMode: 'private',
      raceId: this.id,
      round: this.round,
      protocolVersion: 3,
      mode: this.descriptor.mode === 'CONTEST'
        ? 'contest'
        : (this.descriptor.mode === 'TOURNAMENT' ? 'tournament' : 'single'),
      mapId: this.descriptor.mapId,
      isRain: Boolean(this.descriptor.isRain),
      weather: this.descriptor.weather,
      totalLaps: this.descriptor.totalLaps,
      countdownTimer: this.countdownTimer,
      serverTime: Date.now(),
      descriptor: this.descriptor,
      yourRacerId: 'P1',
      authorizedRacerIds: this.descriptor.player2Active ? ['P1', 'P2'] : ['P1'],
      racers: this.sim.racers.map((r) => ({
        id: r.id,
        index: r.index,
        isHuman: r.isHuman,
        playerNum: r.playerNum,
        name: r.name,
        buildName: r.buildName,
        body: r.body,
        color: r.color,
      })),
    };
    const sent = new Set();
    for (const client of this.clients.values()) {
      if (!client.connected || sent.has(client.ws)) continue;
      sent.add(client.ws);
      sendJson(client.ws, payload);
    }
  }

  _broadcastSnapshot() {
    const acks = {};
    for (const client of this.clients.values()) acks[client.racerId] = client.appliedSeq;
    const payload = {
      type: 'state_snapshot',
      authorityMode: 'private',
      raceId: this.id,
      round: this.round,
      tick: this.tickCount,
      serverTime: Date.now(),
      phase: this.phase,
      countdownTimer: this.countdownTimer,
      raceTime: this.raceTime,
      acks,
      racers: this.sim.racers.map((r) => ({
        id: r.playerNum === 1 ? 'P1' : (r.playerNum === 2 ? 'P2' : r.id),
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
        surface: r.surface,
        integrity: r.integrity,
        recharging: r.recharging,
        gear: r.gear,
        maxGears: r.maxGears,
        inReverse: Boolean(r.inReverse),
        rpm: r.rpm,
        shiftCooldown: r.shiftCooldown,
        fourWdEngaged: Boolean(r.fourWdEngaged),
        drivetrainCooldown: r.drivetrainCooldown || 0,
        drivetrainMode: r.drivetrainMode || (r.spec && r.spec.drivetrainMode) || 'AWD',
        lostGear: r.lostGear ?? null,
        tireDragSide: r.tireDragSide || 0,
        stuckSteer: r.stuckSteer ?? null,
        boostTimer: r.boostTimer,
        boostPadCooldown: r.boostPadCooldown,
        manualBoosting: r.manualBoosting,
        wasDrifting: r.wasDrifting,
        driftExitTimer: r.driftExitTimer,
        rumble: r.rumble,
        controllerRumble: r.controllerRumble || 0,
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
        hasLightBar: Boolean(r.hasLightBar),
        hasCucarachaHorn: Boolean(r.hasCucarachaHorn),
        hasSnorkel: Boolean(r.hasSnorkel),
        brokenPartLabels: Array.isArray(r.brokenPartLabels) ? r.brokenPartLabels : [],
        splineIdx: r.splineIdx,
        trackT: r.trackT,
        lap: r.lap,
        sectorPassed: r.sectorPassed,
        totalProgress: r.totalProgress,
        startedRace: r.startedRace,
        finished: r.finished,
        finishTime: r.finishTime,
        lapStartTime: r.lapStartTime,
        bestLapTime: r.bestLapTime,
        wrongWay: r.wrongWay,
        exploded: r.exploded,
        explodeTimer: r.explodeTimer,
        dnfReason: r.dnfReason || null,
        disconnected: (r.playerNum === 1 || r.playerNum === 2) &&
          !this.clients.get(r.playerNum === 1 ? 'P1' : 'P2')?.connected,
        rank: r.rank,
      })),
      boulders: this.sim.boulders.map((b) => ({
        id: b.id,
        x: b.x,
        y: b.y,
        z: b.z,
        groundZ: b.groundZ,
        vx: b.vx || 0,
        vy: b.vy || 0,
        vz: b.vz || 0,
        size: b.size,
        radius: b.radius,
        height: b.height,
        weightFactor: b.weightFactor,
        variant: b.variant || 0,
        hit: Boolean(b.hit),
        stoppedTimer: b.stoppedTimer || 0,
        despawned: Boolean(b.despawned),
      })),
    };
    for (const client of this.clients.values()) {
      if (client.connected) sendJson(client.ws, payload);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.interval) clearInterval(this.interval);
    if (this.ownerHeartbeatInterval) clearInterval(this.ownerHeartbeatInterval);
    if (this.reconnectGraceTimer) clearTimeout(this.reconnectGraceTimer);
    if (this.onClose) this.onClose(this.id);
  }
}
