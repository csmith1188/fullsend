const config = require('./config');

function createQuizBankError(status, message, code = 'QUIZBANK_ERROR') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function requireQuizBankConfig() {
  if (!config.quizbankUrl) {
    throw createQuizBankError(
      503,
      'QUIZBANK_URL is not configured on the Full Send server.',
      'QUIZBANK_NOT_CONFIGURED'
    );
  }
  if (!config.apiKey || config.apiKey === 'change-me') {
    throw createQuizBankError(
      503,
      'Formbar API_KEY is not configured on the Full Send server. Ask your teacher to set API_KEY in .env.',
      'API_KEY_NOT_CONFIGURED'
    );
  }
}

function requireFormbarId(formbarId) {
  if (formbarId == null || !Number.isFinite(Number(formbarId))) {
    throw createQuizBankError(
      400,
      'Your Formbar user ID is missing from your session. Please log out and sign back in through Formbar.',
      'MISSING_FORMBAR_ID'
    );
  }
}

function quizBankApiHeaders() {
  return {
    // Single casing only — Node fetch joins API+api into "key, key".
    api: config.apiKey,
    Accept: 'application/json',
  };
}

function extractRemoteErrorMessage(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.error === 'string') return payload.error;
  if (payload.error && typeof payload.error.message === 'string') return payload.error.message;
  if (typeof payload.message === 'string') return payload.message;
  return '';
}

async function parseQuizBankJsonResponse(resp, endpointLabel) {
  if (resp.status >= 300 && resp.status < 400) {
    const location = resp.headers.get('location') || '';
    throw createQuizBankError(
      502,
      `QuizBank redirected (${resp.status} -> ${location || 'unknown'}). Ensure ${config.quizbankUrl} is updated with the ${endpointLabel} endpoint.`,
      'QUIZBANK_ENDPOINT_UNAVAILABLE'
    );
  }

  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw createQuizBankError(
      502,
      `QuizBank returned non-JSON response (${resp.status} ${contentType || 'unknown'}). Ensure ${config.quizbankUrl} supports ${endpointLabel}.`,
      'QUIZBANK_INVALID_RESPONSE'
    );
  }

  let payload = null;
  try {
    payload = await resp.json();
  } catch {
    payload = null;
  }
  return payload;
}

function throwForQuizBankHttpError(resp, payload, { forWrite = false } = {}) {
  const remoteMsg = extractRemoteErrorMessage(payload);
  if (resp.status === 404) {
    throw createQuizBankError(
      404,
      remoteMsg || 'No QuizBank mastery questions found for your account. Check your Formbar class and QuizBank course enrollment.',
      forWrite && /attempt/i.test(remoteMsg) ? 'MASTERY_ATTEMPT_NOT_FOUND' : 'NO_MASTERY_QUESTIONS'
    );
  }
  if (resp.status === 409) {
    throw createQuizBankError(
      409,
      remoteMsg || 'QuizBank mastery attempt has already been graded.',
      'MASTERY_ATTEMPT_ALREADY_GRADED'
    );
  }
  if (resp.status === 403 && /not enrolled/i.test(remoteMsg)) {
    throw createQuizBankError(403, remoteMsg, 'STUDENT_NOT_ENROLLED');
  }
  if (resp.status === 401 || resp.status === 403) {
    throw createQuizBankError(
      502,
      remoteMsg
        ? `QuizBank rejected Full Send API_KEY (HTTP ${resp.status}): ${remoteMsg}`
        : 'Full Send is not authorized to query QuizBank mastery. Ask your teacher to verify API_KEY permissions.',
      'QUIZBANK_AUTH_ERROR'
    );
  }
  throw createQuizBankError(
    resp.status >= 400 && resp.status < 500 ? resp.status : 502,
    remoteMsg || `QuizBank returned an error (HTTP ${resp.status}).`,
    'QUIZBANK_HTTP_ERROR'
  );
}

function normalizeMasteryQuestionWithoutKeys(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const prompt = String(raw.prompt ?? raw.question ?? raw.text ?? '').trim();
  if (!prompt) return null;

  const rawList = raw.answers ?? raw.choices ?? raw.options ?? raw.responses;
  if (!Array.isArray(rawList) || rawList.length < 2) return null;

  const answers = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (item && typeof item === 'object') {
      const txt = String(item.answer ?? item.text ?? item.label ?? item.choice ?? item.value ?? '').trim();
      if (txt) answers.push(txt);
    } else {
      const txt = String(item ?? '').trim();
      if (txt) answers.push(txt);
    }
  }
  if (answers.length < 2) return null;

  return {
    id: raw.id ?? null,
    prompt,
    answers,
    hierarchy: raw.hierarchy || null,
  };
}

/**
 * Fetch mastery-targeted questions for a student from QuizBank (read-only).
 * Uses GET /api/mastery/question so QuizBank task_mastery is NOT modified.
 * Prefer issueStudentMasteryAttempt for in-game graded play.
 */
async function fetchStudentMasteryQuestions({ formbarId, classId = null, count = 1 }) {
  requireQuizBankConfig();
  requireFormbarId(formbarId);

  const pick = Math.max(1, Math.min(25, Number(count) || 1));
  const params = new URLSearchParams({
    student: String(formbarId),
    pick: String(pick),
  });
  const normClass = classId != null ? String(classId).trim() : '';
  if (normClass) {
    params.set('class', normClass);
  }
  const url = `${config.quizbankUrl}/api/mastery/question?${params.toString()}`;

  let resp;
  try {
    resp = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: quizBankApiHeaders(),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw createQuizBankError(
      502,
      'Could not reach QuizBank to load mastery questions. Please try again or notify your teacher.',
      'QUIZBANK_UNREACHABLE'
    );
  }

  const payload = await parseQuizBankJsonResponse(resp, '/api/mastery/question');
  if (!resp.ok) throwForQuizBankHttpError(resp, payload);

  const questions = Array.isArray(payload && payload.questions) ? payload.questions : [];
  if (questions.length === 0) {
    throw createQuizBankError(
      404,
      'No eligible QuizBank mastery questions are available for your enrolled classes/courses.',
      'NO_MASTERY_QUESTIONS'
    );
  }

  return {
    scope: payload.scope || null,
    questions,
  };
}

/**
 * Issue a one-time graded external mastery attempt (POST /api/mastery/question).
 * Returns attemptId + questions without correctAnswer/correctIndex.
 */
async function issueStudentMasteryAttempt({
  formbarId,
  classId = null,
  count = 1,
  sourceApp = 'fullsend',
} = {}) {
  requireQuizBankConfig();
  requireFormbarId(formbarId);

  const pick = Math.max(1, Math.min(25, Number(count) || 1));
  const body = {
    student: Number(formbarId),
    count: pick,
    sourceApp: String(sourceApp || 'fullsend'),
  };
  const normClass = classId != null ? String(classId).trim() : '';
  if (normClass) body.class = normClass;

  const url = `${config.quizbankUrl}/api/mastery/question`;
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        ...quizBankApiHeaders(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw createQuizBankError(
      502,
      'Could not reach QuizBank to start a mastery attempt. Please try again or notify your teacher.',
      'QUIZBANK_UNREACHABLE'
    );
  }

  const payload = await parseQuizBankJsonResponse(resp, 'POST /api/mastery/question');
  if (!resp.ok) throwForQuizBankHttpError(resp, payload, { forWrite: true });

  const attemptId = payload && payload.attemptId != null ? Number(payload.attemptId) : NaN;
  if (!Number.isFinite(attemptId) || attemptId <= 0) {
    throw createQuizBankError(
      502,
      'QuizBank did not return a valid mastery attemptId.',
      'QUIZBANK_INVALID_RESPONSE'
    );
  }

  const rawQuestions = Array.isArray(payload.questions) ? payload.questions : [];
  const questions = rawQuestions.map(normalizeMasteryQuestionWithoutKeys).filter(Boolean);
  if (questions.length === 0) {
    throw createQuizBankError(
      404,
      'No eligible QuizBank mastery questions are available for your enrolled classes/courses.',
      'NO_MASTERY_QUESTIONS'
    );
  }

  return {
    attemptId,
    scope: payload.scope || null,
    student: payload.student || null,
    questions,
  };
}

/**
 * Grade an external mastery attempt (POST /api/mastery/answer).
 * Prefer chosenAnswer (choice text) so client-side shuffling stays correct.
 */
async function gradeStudentMasteryAnswer({
  formbarId,
  attemptId,
  chosenAnswer = null,
  chosenIndex = null,
} = {}) {
  requireQuizBankConfig();
  requireFormbarId(formbarId);

  const id = Number(attemptId);
  if (!Number.isFinite(id) || id <= 0) {
    throw createQuizBankError(400, 'Valid QuizBank attemptId required.', 'INVALID_ATTEMPT_ID');
  }

  const body = {
    attemptId: id,
    student: Number(formbarId),
  };
  if (chosenAnswer != null && String(chosenAnswer).trim()) {
    body.chosenAnswer = String(chosenAnswer);
  } else if (chosenIndex != null && Number.isFinite(Number(chosenIndex))) {
    body.chosenIndex = Number(chosenIndex);
  } else {
    throw createQuizBankError(400, 'chosenAnswer or chosenIndex required.', 'MISSING_CHOICE');
  }

  const url = `${config.quizbankUrl}/api/mastery/answer`;
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        ...quizBankApiHeaders(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw createQuizBankError(
      502,
      'Could not reach QuizBank to grade your answer. Please try again.',
      'QUIZBANK_UNREACHABLE'
    );
  }

  const payload = await parseQuizBankJsonResponse(resp, 'POST /api/mastery/answer');
  if (!resp.ok) throwForQuizBankHttpError(resp, payload, { forWrite: true });

  const correct = Boolean(payload && payload.correct);
  return {
    attemptId: payload.attemptId != null ? Number(payload.attemptId) : id,
    correct,
    correctIndex: payload.correctIndex != null ? Number(payload.correctIndex) : null,
    correctAnswer: payload.correctAnswer != null ? String(payload.correctAnswer) : null,
    taskMastery: payload.taskMastery || null,
    courseMastery: payload.courseMastery != null ? Number(payload.courseMastery) : null,
    results: Array.isArray(payload.results) ? payload.results : [],
    raw: payload,
  };
}

/**
 * Issue `count` separate one-question mastery attempts in parallel.
 * One attempt per shown question so garage fail-fast / job play can grade each independently.
 */
async function issueStudentMasteryAttempts({ formbarId, classId = null, count = 1, sourceApp = 'fullsend' } = {}) {
  const n = Math.max(1, Math.min(25, Number(count) || 1));
  const results = await Promise.all(
    Array.from({ length: n }, () =>
      issueStudentMasteryAttempt({ formbarId, classId, count: 1, sourceApp })
    )
  );

  const questions = [];
  let scope = null;
  for (const result of results) {
    if (!scope && result.scope) scope = result.scope;
    const q = result.questions[0];
    if (!q) continue;
    questions.push({
      ...q,
      attemptId: result.attemptId,
    });
  }

  if (questions.length === 0) {
    throw createQuizBankError(
      404,
      'No eligible QuizBank mastery questions are available for your enrolled classes/courses.',
      'NO_MASTERY_QUESTIONS'
    );
  }

  return { scope, questions, source: 'mastery' };
}

function validateQuizOverrideUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw createQuizBankError(400, 'Please enter a QuizBank question pick API URL.', 'MISSING_OVERRIDE_URL');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createQuizBankError(400, 'Invalid URL format. Expected an http:// or https:// URL.', 'INVALID_OVERRIDE_URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createQuizBankError(400, 'Only http:// and https:// URLs are allowed.', 'INVALID_OVERRIDE_URL');
  }
  return parsed;
}

function normalizeSingleQuizQuestion(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const promptRaw = raw.prompt ?? raw.question ?? raw.text ?? raw.title ?? '';
  const prompt = String(promptRaw || '').trim();
  if (!prompt) return null;

  const rawList = raw.answers ?? raw.choices ?? raw.options ?? raw.responses;
  if (!Array.isArray(rawList) || rawList.length < 2) return null;

  const answers = [];
  let inferredCorrectIdx = -1;

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (item && typeof item === 'object') {
      const txt = String(item.answer ?? item.text ?? item.label ?? item.choice ?? item.value ?? '').trim();
      if (!txt) continue;
      if (
        inferredCorrectIdx < 0 &&
        (item.correct === true || item.isCorrect === true || item.is_correct === true)
      ) {
        inferredCorrectIdx = answers.length;
      }
      answers.push(txt);
    } else {
      const txt = String(item ?? '').trim();
      if (!txt) continue;
      answers.push(txt);
    }
  }

  if (answers.length < 2) return null;

  let correctIndex = inferredCorrectIdx;
  const rawIdx = raw.correctIndex ?? raw.correct_index ?? raw.answerIndex ?? raw.correctOptionIndex;
  if (correctIndex < 0 && rawIdx !== undefined && rawIdx !== null && rawIdx !== '') {
    const parsedIdx = Number(rawIdx);
    if (Number.isInteger(parsedIdx) && parsedIdx >= 0 && parsedIdx < answers.length) {
      correctIndex = parsedIdx;
    }
  }

  if (correctIndex < 0) {
    const rawCorrect = raw.correctAnswer ?? raw.correct_answer ?? raw.answer ?? raw.correct;
    if (rawCorrect !== undefined && rawCorrect !== null && rawCorrect !== '') {
      const target = String(rawCorrect).trim();
      const exactIdx = answers.findIndex((a) => a === target);
      if (exactIdx >= 0) {
        correctIndex = exactIdx;
      } else {
        const lowerIdx = answers.findIndex((a) => a.toLowerCase() === target.toLowerCase());
        if (lowerIdx >= 0) {
          correctIndex = lowerIdx;
        } else if (/^\d+$/.test(target)) {
          const numIdx = Number(target);
          if (numIdx >= 0 && numIdx < answers.length) {
            correctIndex = numIdx;
          }
        }
      }
    }
  }

  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= answers.length) {
    return null;
  }

  return {
    id: raw.id ?? null,
    prompt,
    answers,
    correctIndex,
    correctAnswer: answers[correctIndex],
    hierarchy: raw.hierarchy || null,
  };
}

function normalizeQuizPollPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return { scope: null, questions: [] };
  }

  const root = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? payload.data
    : payload;

  let rawCandidates = [];
  if (Array.isArray(payload)) {
    rawCandidates = payload;
  } else if (Array.isArray(payload.data)) {
    rawCandidates = payload.data;
  } else if (Array.isArray(root.questions)) {
    rawCandidates = root.questions;
  } else if (Array.isArray(root.polls)) {
    rawCandidates = root.polls;
  } else if (root.question && typeof root.question === 'object') {
    rawCandidates = [root.question];
  } else if (root.poll && typeof root.poll === 'object') {
    rawCandidates = [root.poll];
  } else {
    rawCandidates = [root];
  }

  const questions = rawCandidates
    .map(normalizeSingleQuizQuestion)
    .filter(Boolean);

  return {
    scope: root.scope || payload.scope || 'custom-override',
    questions,
  };
}

/**
 * Fetch and validate quiz poll question(s) from a teacher-configured QuizBank pick API URL.
 */
async function fetchQuestionsFromOverrideUrl({ url, count = 1, testOnly = false }) {
  const parsed = validateQuizOverrideUrl(url);
  const pick = Math.max(1, Math.min(25, Number(count) || 1));

  const requestUrl = new URL(parsed.toString());
  if (!testOnly && pick > 1 && requestUrl.searchParams.has('pick')) {
    const existingPick = Number(requestUrl.searchParams.get('pick'));
    if (!Number.isFinite(existingPick) || existingPick < pick) {
      requestUrl.searchParams.set('pick', String(pick));
    }
  }

  const headers = { Accept: 'application/json' };
  if (config.apiKey && config.apiKey !== 'change-me' && config.quizbankUrl) {
    try {
      const qbOrigin = new URL(config.quizbankUrl).origin;
      if (requestUrl.origin === qbOrigin) {
        headers.api = config.apiKey;
      }
    } catch {
      // Ignore malformed QUIZBANK_URL
    }
  }

  let resp;
  try {
    resp = await fetch(requestUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw createQuizBankError(
      502,
      'Could not reach the configured QuizBank URL. Check the link and try again.',
      'OVERRIDE_URL_UNREACHABLE'
    );
  }

  if (resp.status >= 300 && resp.status < 400) {
    const location = resp.headers.get('location') || '';
    throw createQuizBankError(
      502,
      `QuizBank URL redirected (${resp.status} -> ${location || 'unknown'}). Make sure it points directly to a JSON question pick API endpoint.`,
      'OVERRIDE_URL_REDIRECT'
    );
  }

  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw createQuizBankError(
      502,
      `URL returned non-JSON response (${resp.status} ${contentType || 'unknown'}). Expected a JSON quiz poll.`,
      'OVERRIDE_URL_NON_JSON'
    );
  }

  let payload = null;
  try {
    payload = await resp.json();
  } catch {
    payload = null;
  }

  if (!resp.ok) {
    const remoteMsg = extractRemoteErrorMessage(payload);
    throw createQuizBankError(
      resp.status >= 400 && resp.status < 500 ? 400 : 502,
      remoteMsg || `QuizBank URL returned HTTP ${resp.status}.`,
      'OVERRIDE_URL_HTTP_ERROR'
    );
  }

  const normalized = normalizeQuizPollPayload(payload);
  if (normalized.questions.length === 0) {
    throw createQuizBankError(
      400,
      'Response is not a valid quiz poll (must include a prompt, at least 2 answer choices, and a valid correct answer).',
      'INVALID_QUIZ_POLL'
    );
  }

  return { ...normalized, source: 'local' };
}

/**
 * Fetch quiz question(s) from the server-configured DEFAULT_URL_PICK (.env)
 * when the user is not currently in a Formbar class.
 */
async function fetchDefaultPickQuestions({ count = 1 } = {}) {
  if (!config.defaultUrlPick) {
    throw createQuizBankError(
      503,
      'You are not currently in a Formbar class and DEFAULT_URL_PICK is not configured on the Full Send server.',
      'DEFAULT_URL_PICK_NOT_CONFIGURED'
    );
  }
  const result = await fetchQuestionsFromOverrideUrl({
    url: config.defaultUrlPick,
    count,
  });
  return {
    scope: result.scope === 'custom-override' ? 'default-pick' : (result.scope || 'default-pick'),
    questions: result.questions,
    source: 'local',
  };
}

module.exports = {
  fetchStudentMasteryQuestions,
  issueStudentMasteryAttempt,
  issueStudentMasteryAttempts,
  gradeStudentMasteryAnswer,
  fetchQuestionsFromOverrideUrl,
  fetchDefaultPickQuestions,
  validateQuizOverrideUrl,
  normalizeQuizPollPayload,
  createQuizBankError,
};
