// Mechanic Skill Check & Job Quiz Engine (Server-Authoritative)
// - Garage skill checks are bound to a concrete pending garage action via POST /api/garage/action/start.
// - Server verifies teacher status, computes requiredStreak, rolls breakage on failure, and mutates SQLite.
// - Mechanic Job credits the configured job reward (default $25) directly in SQLite on each correct answer.

import { getRequiredQuestions, previewGarageActionQuestions } from './parts-data.js';
import { openFormbarLogin } from './auth-client.js';

function quizCareerFromPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return { player: null, advancedDay: false };
  }
  return {
    player: payload.player || null,
    advancedDay: Boolean(payload.advancedDay),
  };
}

export class MechanicQuizSession {
  constructor({
    action,
    buildId = null,
    slotKey = null,
    partUid = null,
    actionLabel,
    partName,
    complexity,
    requiredStreak = null,
    quality = 'STANDARD',
    isRepair = false,
    inPlace = false,
    inventory = null,
    tournamentId = null,
  }) {
    this.action = action;
    this.buildId = buildId;
    this.slotKey = slotKey;
    this.partUid = partUid;
    /** Set during a pit stop between tournament rounds. */
    this.tournamentId = tournamentId;
    /** Pit stop questions left after the latest answer (null outside a pit stop). */
    this.pitQuestionsLeft = null;
    this.actionLabel = actionLabel;
    this.partName = partName;
    this.quality = quality;
    this.isRepair = isRepair;
    this.inPlace = Boolean(inPlace);
    const mult = (typeof window !== 'undefined' && window.FULL_SEND_USER && Number(window.FULL_SEND_USER.complexityMultiplier)) || 1;
    if (Number.isFinite(Number(requiredStreak)) && Number(requiredStreak) > 0) {
      this.requiredStreak = Math.max(1, Math.ceil(Number(requiredStreak) * mult));
    } else if (Array.isArray(inventory) && action) {
      this.requiredStreak = previewGarageActionQuestions(complexity, action, inventory, mult);
    } else {
      this.requiredStreak = getRequiredQuestions(complexity, isRepair, this.inPlace, mult);
    }
    this.correctStreak = 0;

    this.sessionId = null;
    this.scope = null;
    this.currentQuestion = null;
    this.skipped = false;
    this.done = false;
    this.passed = false;
    this.brokeItem = false;
    this.brokeTool = false;
    this.brokeToolName = null;
  }

  async start() {
    const resp = await fetch('/api/garage/action/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        action: this.action,
        buildId: this.buildId,
        slotKey: this.slotKey,
        partUid: this.partUid,
        ...(this.tournamentId ? { tournamentId: this.tournamentId } : {}),
      }),
    });

    if (resp.status === 401) {
      openFormbarLogin({ fallbackToRedirect: false });
      throw new Error('Session expired. Please log in with Formbar.');
    }

    let payload = null;
    try {
      payload = await resp.json();
    } catch {
      payload = null;
    }

    if (!resp.ok) {
      const err = new Error(
        (payload && payload.error) ||
          'Unable to load QuizBank mastery questions. Check your Formbar class enrollment.'
      );
      err.status = resp.status;
      err.code = (payload && payload.code) || null;
      throw err;
    }

    this.brokeTool = Boolean(payload.brokeTool);
    this.brokeToolName = payload.brokeToolName || null;

    if (payload.skipped) {
      this.skipped = true;
      this.done = true;
      this.passed = true;
      this.brokeItem = Boolean(payload.brokeItem);
      return {
        skipped: true,
        done: true,
        passed: true,
        brokeItem: this.brokeItem,
        fubar: Boolean(payload.fubar),
        brokeTool: this.brokeTool,
        brokeToolName: this.brokeToolName,
        count: payload.count ?? null,
        player: payload.player || null,
      };
    }

    this.sessionId = payload.sessionId;
    this.requiredStreak = payload.requiredStreak || this.requiredStreak;
    this.correctStreak = payload.correctStreak || 0;
    this.scope = payload.scope || null;
    this.currentQuestion = payload.question || null;

    if (!this.currentQuestion) {
      throw new Error('QuizBank did not return a question.');
    }

    return {
      skipped: false,
      done: false,
      passed: false,
      brokeItem: false,
      brokeTool: this.brokeTool,
      brokeToolName: this.brokeToolName,
      player: payload.player || null,
    };
  }

  getCurrentQuestion() {
    return this.currentQuestion;
  }

  async submitAnswer(choiceIdx) {
    if (this.done) {
      return { done: true, passed: this.passed, brokeItem: this.brokeItem, player: null };
    }

    const resp = await fetch('/api/quiz/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        sessionId: this.sessionId,
        choiceIdx,
      }),
    });

    if (resp.status === 401) {
      openFormbarLogin({ fallbackToRedirect: false });
      throw new Error('Session expired. Please log in with Formbar.');
    }

    let payload = null;
    try {
      payload = await resp.json();
    } catch {
      payload = null;
    }

    if (!resp.ok || !payload) {
      throw new Error((payload && payload.error) || 'Failed to verify quiz answer');
    }

    this.correctStreak = payload.correctStreak ?? this.correctStreak;
    this.requiredStreak = payload.requiredStreak ?? this.requiredStreak;
    this.pitQuestionsLeft = payload.pitQuestionsLeft ?? this.pitQuestionsLeft;

    if (payload.correct) {
      if (payload.done && payload.passed) {
        this.done = true;
        this.passed = true;
        this.brokeItem = Boolean(payload.brokeItem);
        return {
          correct: true,
          done: true,
          passed: true,
          brokeItem: this.brokeItem,
          fubar: Boolean(payload.fubar),
          count: payload.count ?? null,
          ...quizCareerFromPayload(payload),
        };
      }
      if (payload.done) {
        this.done = true;
        this.passed = false;
        return {
          correct: true,
          done: true,
          passed: false,
          interrupted: Boolean(payload.interrupted),
          brokeItem: false,
          ...quizCareerFromPayload(payload),
        };
      }
      this.currentQuestion = payload.nextQuestion || null;
      return {
        correct: true,
        done: false,
        passed: false,
        brokeItem: false,
        ...quizCareerFromPayload(payload),
      };
    }

    // Wrong answer -> server rolled breakage and already persisted SQLite state
    this.done = true;
    this.passed = false;
    this.brokeItem = Boolean(payload.brokeItem);
    return {
      correct: false,
      done: true,
      passed: false,
      brokeItem: this.brokeItem,
      fubar: Boolean(payload.fubar),
      brokenPartName: payload.brokenPartName || null,
      ...quizCareerFromPayload(payload),
    };
  }
}

export class JobQuizSession {
  constructor() {
    this.isJob = true;
    this.sessionId = null;
    this.scope = null;
    this.currentQuestion = null;
    this.hasJob = true;
    this.mode = 'WORK';
    this.missStreak = 0;
    this.maxMisses = 3;
    this.hireStreak = 0;
    this.requiredHireStreak = 5;
    this.correctCount = 0;
    this.earnedCash = 0;
    this.jobRaiseLevel = 0;
    this.jobRaiseBonus = 5;
    const defaultReward = (typeof window !== 'undefined' && window.FULL_SEND_USER)
      ? (
        Number.isFinite(Number(window.FULL_SEND_USER.effectiveJobReward))
          ? Number(window.FULL_SEND_USER.effectiveJobReward)
          : (Number.isFinite(Number(window.FULL_SEND_USER.jobReward)) ? Number(window.FULL_SEND_USER.jobReward) : 25)
      )
      : 25;
    this.rewardPerCorrect = defaultReward;
    this.done = false;
  }

  async start() {
    const resp = await fetch('/api/quiz/job/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({}),
    });

    if (resp.status === 401) {
      openFormbarLogin({ fallbackToRedirect: false });
      throw new Error('Session expired. Please log in with Formbar.');
    }

    let payload = null;
    try {
      payload = await resp.json();
    } catch {
      payload = null;
    }

    if (!resp.ok || !payload) {
      throw new Error(
        (payload && payload.error) ||
          'Unable to load QuizBank mastery questions. Check your Formbar class enrollment.'
      );
    }

    this.sessionId = payload.sessionId;
    this.scope = payload.scope || null;
    this.currentQuestion = payload.question || null;
    this.hasJob = payload.hasJob !== false;
    this.mode = payload.mode || (this.hasJob ? 'WORK' : 'JOB_HUNT');
    this.missStreak = payload.missStreak || 0;
    this.maxMisses = payload.maxMisses || 3;
    this.hireStreak = payload.hireStreak || 0;
    this.requiredHireStreak = payload.requiredHireStreak || 5;
    this.correctCount = payload.correctCount || 0;
    this.earnedCash = payload.earnedCash || 0;
    this.jobRaiseLevel = Number.isFinite(Number(payload.jobRaiseLevel))
      ? Math.max(0, Math.floor(Number(payload.jobRaiseLevel)))
      : 0;
    this.jobRaiseBonus = Number.isFinite(Number(payload.jobRaiseBonus))
      ? Math.max(0, Math.floor(Number(payload.jobRaiseBonus)))
      : 5;
    this.rewardPerCorrect = Number.isFinite(Number(payload.rewardPerCorrect))
      ? Number(payload.rewardPerCorrect)
      : this.rewardPerCorrect;

    if (!this.currentQuestion) {
      throw new Error('QuizBank did not return a question.');
    }

    return { done: false, hasJob: this.hasJob, mode: this.mode };
  }

  getCurrentQuestion() {
    return this.currentQuestion;
  }

  async submitAnswer(choiceIdx) {
    if (this.done) return { done: true };

    const resp = await fetch('/api/quiz/job/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        sessionId: this.sessionId,
        choiceIdx,
      }),
    });

    if (resp.status === 401) {
      openFormbarLogin({ fallbackToRedirect: false });
      throw new Error('Session expired. Please log in with Formbar.');
    }

    let payload = null;
    try {
      payload = await resp.json();
    } catch {
      payload = null;
    }

    if (!resp.ok || !payload) {
      throw new Error((payload && payload.error) || 'Failed to verify job quiz answer');
    }

    this.hasJob = payload.hasJob !== false;
    this.mode = payload.mode || this.mode;
    this.missStreak = payload.missStreak ?? this.missStreak;
    this.maxMisses = payload.maxMisses ?? this.maxMisses;
    this.hireStreak = payload.hireStreak ?? this.hireStreak;
    this.requiredHireStreak = payload.requiredHireStreak ?? this.requiredHireStreak;
    this.correctCount = payload.correctCount ?? this.correctCount;
    this.earnedCash = payload.earnedCash ?? this.earnedCash;
    if (Number.isFinite(Number(payload.jobRaiseLevel))) {
      this.jobRaiseLevel = Math.max(0, Math.floor(Number(payload.jobRaiseLevel)));
    }
    if (Number.isFinite(Number(payload.jobRaiseBonus))) {
      this.jobRaiseBonus = Math.max(0, Math.floor(Number(payload.jobRaiseBonus)));
    }
    if (Number.isFinite(Number(payload.rewardPerCorrect))) {
      this.rewardPerCorrect = Number(payload.rewardPerCorrect);
    }
    this.currentQuestion = payload.nextQuestion || null;
    if (payload.done) this.done = true;

    return {
      correct: Boolean(payload.correct),
      reward: Number(payload.reward) || 0,
      correctAnswerText: payload.correctAnswerText || null,
      hasJob: this.hasJob,
      mode: this.mode,
      fired: Boolean(payload.fired),
      hired: Boolean(payload.hired),
      raised: Boolean(payload.raised),
      missStreak: this.missStreak,
      maxMisses: this.maxMisses,
      hireStreak: this.hireStreak,
      requiredHireStreak: this.requiredHireStreak,
      jobRaiseLevel: this.jobRaiseLevel,
      jobRaiseBonus: this.jobRaiseBonus,
      rewardPerCorrect: this.rewardPerCorrect,
      correctCount: this.correctCount,
      earnedCash: this.earnedCash,
      playerMoney: payload.playerMoney ?? null,
      done: Boolean(payload.done),
      shiftOver: Boolean(payload.shiftOver),
      answered: payload.answered !== false,
      shiftOverReason: payload.error || null,
      ...quizCareerFromPayload(payload),
    };
  }
}
