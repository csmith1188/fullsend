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
import { stepWorld } from '../public/src/sim/world-step.js';
import { computeAIInput } from '../public/src/ai.js';
import { DNF_REASONS, TOURNAMENT_POINTS, getRaceStartTimer } from '../public/src/config.js';
import { MAPS } from '../public/src/track-data.js';
import { loadServerTrack } from './track-loader.mjs';
import {
  SNAPSHOT_EVERY_TICKS,
  MAX_RACE_TIME_SEC,
  serializeRacerSnapshot,
  serializeBouldersSnapshot,
  ServerInputRecorder,
  stepHumanFinishWindow,
  computeOfficialStandingsSnapshot,
} from './race-room-core.mjs';
import { commitRaceWreckDamage } from './race-settlement.mjs';

const RECONNECT_GRACE_MS = 60 * 1000;
const MAX_INPUTS_PER_SEC = 180;
const POST_FINISH_AI_MAX_SEC = 90;

function sendJson(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(payload)); } catch {}
  }
}

function isFiniteInput(raw) {
  if (!raw || typeof raw !== 'object') return makeNeutralInput();
  // Quantized on receipt so the applied input and the recorded input are the same numbers.
  return normalizeRaceInput(raw);
}

export class PrivateRaceRoom {
  constructor({ id, descriptor, userId, ws, username, dbGet, dbRun, dbAll, onClose }) {
    this.id = id;
    this.descriptor = descriptor;
    this.userId = userId;
    this.username = username || 'PLAYER';
    this.dbGet = dbGet;
    this.dbRun = dbRun;
    this.dbAll = dbAll;
    this.onClose = onClose;
    this.ownerToken = crypto.randomBytes(16).toString('hex');
    this.closed = false;
    this.phase = 'COUNTDOWN'; // COUNTDOWN | RACING | PAUSED | ROUND_WAIT_NEXT | FINISHING | POST_FINISH_AI | FINISHED
    this.round = descriptor.round || 0;
    this.countdownTimer = getRaceStartTimer(descriptor.mode === 'CONTEST' || descriptor.mode === 'TOURNAMENT');
    this.raceTime = 0;
    this.finishGraceTimer = null;
    this.postFinishAiTimer = 0;
    this.tickCount = 0;
    this.accumulator = 0;
    this.lastHrMs = performance.now();
    this.finishLatched = false;
    this.humansDoneNotified = false;
    this.settlementStatus = 'NONE';
    this.receipt = null;
    this.disconnectAt = null;
    this.reconnectGraceTimer = null;
    this.inputRecorder = new ServerInputRecorder();
    this._breakCommitChain = Promise.resolve();
    this._committedBreakUids = new Set();

    const mapDef = MAPS.find((m) => m.id === descriptor.mapId);
    if (!mapDef) throw new Error(`Unknown mapId: ${descriptor.mapId}`);
    this.track = loadServerTrack(mapDef, Boolean(descriptor.isRain), descriptor.weather);
    this.sim = createRaceSimulation(descriptor, this.track);
    if (!this.sim.ok) throw new Error(this.sim.error);

    this.clients = new Map();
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
    if (this.finishLatched && this.receipt) {
      sendJson(ws, {
        type: 'race_finished',
        authorityMode: 'live',
        raceId: this.id,
        round: this.round,
        settlementStatus: this.settlementStatus,
        receiptId: this.receipt?.receiptId || null,
        result: this.receipt,
      });
    }
  }

  handleJoin(ws) {
    this._broadcastMatchStart([ws]);
  }

  handleReady(ws) {
    sendJson(ws, { type: 'private_ready_ack', raceId: this.id, round: this.round, phase: this.phase });
  }

  handlePause(ws, commandId) {
    if (this.closed || this.finishLatched || this.phase === 'ROUND_WAIT_NEXT' || this.phase === 'POST_FINISH_AI') return;
    if (this.phase === 'RACING' || this.phase === 'COUNTDOWN') {
      this._prePausePhase = this.phase;
      this.phase = 'PAUSED';
      this._clearInputs();
      this._broadcastSnapshot();
      sendJson(ws, { type: 'pause_ack', raceId: this.id, round: this.round, commandId: commandId || null, paused: true });
    }
  }

  handleResume(ws, commandId) {
    if (this.closed || this.phase !== 'PAUSED') return;
    this.phase = this._prePausePhase || 'RACING';
    this._clearInputs();
    this._broadcastSnapshot();
    sendJson(ws, { type: 'resume_ack', raceId: this.id, round: this.round, commandId: commandId || null, paused: false });
  }

  handleDisconnect() {
    this._commitBrokenPartsNow();
    for (const client of this.clients.values()) {
      client.connected = false;
      client.ws = null;
      client.latestInput = makeNeutralInput();
    }
    if (this.phase === 'POST_FINISH_AI' || this.phase === 'FINISHED') {
      this.close();
      return;
    }
    if (this.phase === 'RACING' || this.phase === 'COUNTDOWN') {
      this._prePausePhase = this.phase;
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
    if (this.closed || (this.phase !== 'RACING' && this.phase !== 'FINISHING' && this.phase !== 'POST_FINISH_AI')) return;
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

  handleFastForward() {
    if (this.closed) return;
    if (this.finishLatched) {
      // Already settled; re-emit race_finished so the client advances cleanly.
      // Still settling: the broadcast at the end of _freezeTerminal carries the result.
      if (this.receipt) this._broadcastRaceFinished();
      return;
    }
    if (this.phase === 'ROUND_WAIT_NEXT') {
      this._freezeTerminal('FAST_FORWARD');
    }
  }

  handleForfeit(ws, reason = DNF_REASONS.FORFEIT) {
    if (this.closed || this.finishLatched) return;
    this._commitBrokenPartsNow();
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

  /**
   * Player quits the whole tournament. The quit request scores this round and the rest itself,
   * so an unfinished round is dropped here instead of simulating the field to the flag.
   * A round a player already finished keeps its real result.
   */
  async handleQuitTournament(ws) {
    if (this.closed || this.finishLatched) return;
    const humans = this.sim.racers.filter((r) => r.playerNum === 1 || (this.descriptor.player2Active && r.playerNum === 2));
    if (this.descriptor.mode !== 'TOURNAMENT' || humans.some((r) => r.finished && !r.exploded)) {
      this.handleForfeit(ws);
      return;
    }
    this.finishLatched = true;
    this.phase = 'FINISHED';
    this._clearInputs();
    this._commitBrokenPartsNow();
    try { await this._breakCommitChain; } catch {}
    this.settlementStatus = 'ABANDONED';
    this._broadcastRaceFinished();
    this.close();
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

  _commitBrokenPartsNow() {
    if (!this.dbGet || !this.dbRun || this.userId == null) {
      return Promise.resolve(null);
    }
    // Both split-screen cars belong to this user; part uids are unique across builds.
    const uidsToCommit = [this.sim && this.sim.p1, this.descriptor.player2Active && this.sim && this.sim.p2]
      .flatMap((r) => (r && Array.isArray(r.brokenPartUids) ? r.brokenPartUids : []));
    if (uidsToCommit.length === 0) return Promise.resolve(null);
    const hasNew = uidsToCommit.some((uid) => uid && !this._committedBreakUids.has(uid));
    if (!hasNew) return this._breakCommitChain;

    this._breakCommitChain = this._breakCommitChain.then(async () => {
      try {
        const db = { get: this.dbGet, run: this.dbRun, all: this.dbAll };
        const res = await commitRaceWreckDamage(db, {
          userId: this.userId,
          mode: this.descriptor.mode,
          raceId: this.id,
          round: this.round,
          brokenPartUids: uidsToCommit,
        });
        if (res && res.ok) {
          for (const uid of uidsToCommit) this._committedBreakUids.add(uid);
          if (res.data && res.data.player) {
            const p1Client = this.clients.get('P1');
            if (p1Client && p1Client.connected && p1Client.ws) {
              sendJson(p1Client.ws, {
                type: 'player_state_sync',
                player: res.data.player,
                brokenParts: res.data.brokenParts || [],
              });
            }
          }
        }
        return res;
      } catch (err) {
        console.error('[PrivateRace] Immediate part breakage commit error:', err?.message || err);
        return null;
      }
    });
    return this._breakCommitChain;
  }

  _emitBrokenPartEvents() {
    let humanBrokePart = false;
    for (const racer of this.sim.racers) {
      if (racer.isHuman && Array.isArray(racer.brokenEvents) && racer.brokenEvents.length > 0) {
        const events = racer.brokenEvents.splice(0, racer.brokenEvents.length);
        const key = racer.playerNum === 2 ? 'P2' : 'P1';
        humanBrokePart = true;
        const client = this.clients.get(key);
        if (client && client.connected && client.ws) {
          sendJson(client.ws, { type: 'part_broken', racerId: key, events });
        }
      } else if (!racer.isHuman && Array.isArray(racer.brokenEvents) && racer.brokenEvents.length > 0) {
        racer.brokenEvents.length = 0;
      }
    }
    if (humanBrokePart) {
      this._commitBrokenPartsNow();
    }
  }

  _humanDriveInput(racerId) {
    const client = this.clients.get(racerId);
    if (!client || !client.connected) return makeNeutralInput();
    const input = {
      ...client.latestInput,
      shiftUp: client.pendingShiftUp,
      shiftDown: client.pendingShiftDown,
      toggle4wd: client.pendingToggle4wd,
    };
    client.pendingShiftUp = false;
    client.pendingShiftDown = false;
    client.pendingToggle4wd = false;
    client.appliedSeq = client.latestSeq;
    return input;
  }

  /** Visual cooldown after the official result is captured: humans keep driving, AI keep racing. */
  _stepVisualRace(dt) {
    const p1Input = this._humanDriveInput('P1');
    const p2Input = this.descriptor.player2Active ? this._humanDriveInput('P2') : null;
    let leadHuman = this.sim.p1;
    if (
      this.descriptor.player2Active &&
      this.sim.p2 &&
      !this.sim.p2.finished &&
      (this.sim.p1.finished || this.sim.p2.totalProgress > this.sim.p1.totalProgress)
    ) {
      leadHuman = this.sim.p2;
    }
    stepWorld(this.sim, (r) => {
      if (r.playerNum === 1 && !r.exploded) return p1Input;
      if (r.playerNum === 2 && !r.exploded) return p2Input || makeNeutralInput();
      if (!r.isHuman && !r.exploded && !r.finished) {
        return computeAIInput(r, this.track, this.sim.racers, leadHuman, dt, this.sim.totalLaps, this.sim.boulders);
      }
      return makeNeutralInput();
    }, {
      dt,
      particles: [],
      countLaps: this.sim.countLaps !== false,
    });
  }

  _stepFixed(dt) {
    if (this.phase === 'PAUSED' || this.phase === 'FINISHED') return;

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

      if (this.sim.p1 && !this.sim.p1.finished) {
        this.inputRecorder.record('P1', p1Input);
      }
      if (this.descriptor.player2Active && this.sim.p2 && !this.sim.p2.finished) {
        this.inputRecorder.record('P2', p2Input);
      }

      stepRaceSimulation(this.sim, {
        p1Input,
        p2Input: this.descriptor.player2Active ? p2Input : null,
        isRacing: true,
        particles: [],
      });
      this._emitBrokenPartEvents();

      const humanRacers = this.descriptor.player2Active && this.sim.p2
        ? [this.sim.p1, this.sim.p2]
        : [this.sim.p1];
      const winCheck = stepHumanFinishWindow({
        humanRacers,
        finishGraceTimer: this.finishGraceTimer,
        dt,
      });
      this.finishGraceTimer = winCheck.finishGraceTimer;

      if (!this.finishLatched && (winCheck.allHumansDone || this.raceTime >= MAX_RACE_TIME_SEC)) {
        const anyAiRunning = this.sim.racers.some((r) => !r.isHuman && !isRacerDone(r));
        if (this.descriptor.mode === 'TOURNAMENT' && anyAiRunning && this.raceTime < MAX_RACE_TIME_SEC) {
          this.phase = 'ROUND_WAIT_NEXT';
          this._clearInputs();
          this._broadcastRoundHumansDone();
        } else {
          this._freezeTerminal(winCheck.allHumansDone ? 'COMPLETE' : 'TIME_LIMIT');
        }
      }
    } else if (this.phase === 'ROUND_WAIT_NEXT') {
      // Humans are done; keep AI racing live until either all AI finish naturally or player clicks Next.
      this.tickCount++;
      this.raceTime += dt;
      stepRaceSimulation(this.sim, {
        p1Input: makeNeutralInput(),
        p2Input: this.descriptor.player2Active ? makeNeutralInput() : null,
        isRacing: true,
        particles: [],
      });
      this._emitBrokenPartEvents();

      const anyAiRunning = this.sim.racers.some((r) => !r.isHuman && !isRacerDone(r));
      if (!anyAiRunning || this.raceTime >= MAX_RACE_TIME_SEC) {
        this._freezeTerminal('AI_NATURAL_COMPLETE');
      }
    } else if (this.phase === 'FINISHING') {
      // Official result is being saved; keep the live field moving for the client.
      this.tickCount++;
      this.raceTime += dt;
      this._stepVisualRace(dt);
      this._emitBrokenPartEvents();
    } else if (this.phase === 'POST_FINISH_AI') {
      // Official result is already frozen & settled; keep ticking AI visually for the client!
      this.tickCount++;
      this.raceTime += dt;
      this.postFinishAiTimer += dt;
      this._stepVisualRace(dt);
      this._emitBrokenPartEvents();
      const anyAiRunning = this.sim.racers.some((r) => !r.isHuman && !isRacerDone(r));
      if (!anyAiRunning || this.postFinishAiTimer >= POST_FINISH_AI_MAX_SEC) {
        this.phase = 'FINISHED';
      }
    }

    if (this.tickCount % SNAPSHOT_EVERY_TICKS === 0) this._broadcastSnapshot();
  }

  _broadcastRoundHumansDone() {
    if (this.humansDoneNotified) return;
    this.humansDoneNotified = true;
    const sorted = [...this.sim.racers].sort((a, b) => {
      const aFin = a.finished && !a.exploded;
      const bFin = b.finished && !b.exploded;
      if (aFin && bFin) return (a.finishTime || Infinity) - (b.finishTime || Infinity);
      if (aFin) return -1;
      if (bFin) return 1;
      return (b.totalProgress || 0) - (a.totalProgress || 0);
    });
    const liveStandings = sorted.map((r, idx) => ({
      id: r.id,
      vehicleId: r.vehicleId || r.id,
      name: r.name,
      playerNum: r.playerNum || 0,
      isHuman: Boolean(r.isHuman),
      body: r.body || 'suv',
      color: r.color || [180, 200, 230],
      rank: idx + 1,
      finished: Boolean(r.finished),
      exploded: Boolean(r.exploded),
      dnfReason: r.dnfReason || null,
      finishTime: r.finished && !r.exploded ? r.finishTime : null,
      roundPoints: r.exploded ? 0 : (TOURNAMENT_POINTS[idx] || 0),
    }));

    const sent = new Set();
    for (const client of this.clients.values()) {
      if (!client.connected || !client.ws || sent.has(client.ws)) continue;
      sent.add(client.ws);
      sendJson(client.ws, {
        type: 'round_humans_done',
        authorityMode: 'live',
        raceId: this.id,
        round: this.round,
        canFastForward: true,
        liveStandings,
      });
    }
  }

  async _buildOfficialTerminalResult() {
    // Visual ticks keep moving the live field while this awaits. Stamp the official
    // clock from the moment settlement started, not from later cooldown motion.
    const officialRaceTime = this.raceTime;
    const officialTick = this.sim.tick || this.tickCount;
    const officialSorted = this.descriptor.includeAI
      ? await computeOfficialStandingsSnapshot({
          racers: this.sim.racers,
          track: this.track,
          boulders: this.sim.boulders,
          raceTime: officialRaceTime,
          totalLaps: this.sim.totalLaps,
          seed: this.sim.seed,
        })
      : [...this.sim.racers]
          .sort((a, b) => (b.totalProgress || 0) - (a.totalProgress || 0))
          .map((r, idx) => ({ ...r, rank: idx + 1, extrapolated: false }));

    const p1 = officialSorted.find((r) => r.playerNum === 1) || this.sim.p1;
    const p2 = this.descriptor.player2Active
      ? (officialSorted.find((r) => r.playerNum === 2) || this.sim.p2)
      : null;

    const resultRacer = (r) => r ? {
      id: r.id,
      vehicleId: r.vehicleId || r.id,
      name: r.name,
      playerNum: r.playerNum || 0,
      finished: Boolean(r.finished),
      exploded: Boolean(r.exploded),
      dnfReason: r.dnfReason || null,
      graceTimeoutDnf: Boolean(r.graceTimeoutDnf),
      finishTime: r.finished && !r.exploded ? r.finishTime : null,
      bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
      rank: r.rank,
      integrity: Number.isFinite(r.integrity) ? r.integrity : null,
      axleBrokenEnd: Number(r.axleBrokenEnd) || 0,
      brokenPartUids: Array.isArray(r.brokenPartUids) ? [...r.brokenPartUids] : [],
      pitRepairedUids: Array.isArray(r.pitRepairedUids) ? [...r.pitRepairedUids] : [],
      pitRepairs: Number(r.pitRepairs) || 0,
    } : null;

    return {
      raceId: this.id,
      round: this.round,
      terminalTick: officialTick,
      raceTime: officialRaceTime,
      mode: this.descriptor.mode,
      standings: officialSorted.map((r, idx) => ({
        id: r.id,
        vehicleId: r.vehicleId || r.id,
        name: r.name,
        playerNum: r.playerNum || 0,
        isHuman: Boolean(r.isHuman),
        body: r.body || 'suv',
        color: r.color || [180, 200, 230],
        rank: r.rank || (idx + 1),
        finished: Boolean(r.finished),
        exploded: Boolean(r.exploded),
        dnfReason: r.dnfReason || null,
        finishTime: r.finished && !r.exploded ? r.finishTime : null,
        bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
        extrapolated: Boolean(r.extrapolated),
      })),
      p1: resultRacer(p1),
      p2: resultRacer(p2),
    };
  }

  _broadcastRaceFinished(terminal = null) {
    const sent = new Set();
    for (const client of this.clients.values()) {
      if (!client.connected || !client.ws || sent.has(client.ws)) continue;
      sent.add(client.ws);
      sendJson(client.ws, {
        type: 'race_finished',
        authorityMode: 'live',
        raceId: this.id,
        round: this.round,
        terminalTick: terminal?.terminalTick ?? this.sim.tick,
        settlementStatus: this.settlementStatus,
        receiptId: this.receipt?.receiptId || null,
        terminal,
        result: this.receipt,
      });
    }
  }

  async _freezeTerminal(reason) {
    if (this.finishLatched) return;
    this.finishLatched = true;
    this.phase = 'FINISHING';
    this.settlementStatus = 'PERSISTING';
    this._broadcastSnapshot();

    // Clone the official field before later visual ticks move the live cars.
    const terminalPromise = this._buildOfficialTerminalResult();

    // Ensure any in-flight immediate part breakage commits finish before settlement
    this._commitBrokenPartsNow();
    try { await this._breakCommitChain; } catch {}

    let terminal = null;
    try {
      terminal = await terminalPromise;
      terminal.reason = reason;
      const serverInputLog = this.inputRecorder.toJSON();
      const raceSettlement = await import('./race-settlement.mjs');
      const db = { get: this.dbGet, run: this.dbRun, all: this.dbAll };
      let result;
      if (this.descriptor.mode === 'CONTEST') {
        result = await raceSettlement.settleLiveContestFinish(db, {
          userId: this.userId,
          playerName: this.username,
          contestId: this.id,
          terminalResult: terminal,
          serverInputLog,
        });
      } else if (this.descriptor.mode === 'TOURNAMENT') {
        result = await raceSettlement.settleLiveTournamentRoundFinish(db, {
          userId: this.userId,
          playerName: this.username,
          tournamentId: this.id,
          round: this.round,
          terminalResult: terminal,
          serverInputLog,
        });
      } else {
        result = await raceSettlement.settleLiveTimeTrialFinish(db, {
          userId: this.userId,
          playerName: this.username,
          raceId: this.id,
          terminalResult: terminal,
          serverInputLog,
        });
      }
      if (result.ok) {
        this.receipt = result.data;
        this.settlementStatus = 'SETTLED';
      } else {
        this.settlementStatus = result.code && result.code.startsWith('AUDIT_') ? 'REJECTED' : 'SAVE_RETRYABLE_ERROR';
        this.receipt = { code: result.code, error: result.error };
      }
    } catch (err) {
      this.settlementStatus = 'SAVE_RETRYABLE_ERROR';
      this.receipt = { code: 'SETTLEMENT_FAILED', error: err?.message || 'Settlement failed.' };
    }

    const anyAiRunning = this.sim.racers.some((r) => !r.isHuman && !isRacerDone(r));
    this.phase = anyAiRunning ? 'POST_FINISH_AI' : 'FINISHED';
    this._broadcastRaceFinished(terminal);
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
    if (Array.isArray(targets)) {
      for (const ws of targets) sendJson(ws, payload);
      return;
    }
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
      finishGraceTimer: this.finishGraceTimer,
      acks,
      racers: this.sim.racers.map((r) => {
        const key = r.playerNum === 1 ? 'P1' : (r.playerNum === 2 ? 'P2' : r.id);
        const disconnected = (r.playerNum === 1 || r.playerNum === 2) &&
          !this.clients.get(key)?.connected;
        return serializeRacerSnapshot(r, { idOverride: key, disconnected });
      }),
      boulders: serializeBouldersSnapshot(this.sim.boulders, { hitOnly: true }),
    };
    const sent = new Set();
    for (const client of this.clients.values()) {
      if (client.connected && client.ws && !sent.has(client.ws)) {
        sent.add(client.ws);
        sendJson(client.ws, payload);
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.interval) clearInterval(this.interval);
    if (this.ownerHeartbeatInterval) clearInterval(this.ownerHeartbeatInterval);
    if (this.reconnectGraceTimer) clearTimeout(this.reconnectGraceTimer);
    if (this.onClose) this.onClose(`${this.id}:${this.round}`);
  }
}
