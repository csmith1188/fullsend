/**
 * Unanswered quiz retention helpers.
 * Keeps QuizBank / local questions when a player backs out mid-check.
 */

function getUnansweredSessionQuestions(session) {
  if (!session || !Array.isArray(session.questions)) return [];
  const idx = Math.max(0, Math.floor(Number(session.currentIndex) || 0));
  return session.questions.slice(idx).filter((q) => q && Array.isArray(q.choices) && q.choices.length >= 2);
}

function sessionHasUnansweredQuestion(session) {
  return getUnansweredSessionQuestions(session).length > 0;
}

/**
 * Park unanswered questions when abandoning a session so the next quiz
 * must face them first (blocks backing out to fish for easier QuizBank picks).
 */
function stashUnansweredQuizQuestions(req, session) {
  if (!req || !req.session || !session) return;
  const remaining = getUnansweredSessionQuestions(session);
  if (remaining.length === 0) return;
  const held = Array.isArray(req.session.heldQuizQuestions) ? req.session.heldQuizQuestions : [];
  req.session.heldQuizQuestions = held.concat(remaining);
}

function takeHeldQuizQuestions(req, count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (!req || !req.session || n <= 0) return [];
  const held = Array.isArray(req.session.heldQuizQuestions) ? req.session.heldQuizQuestions : [];
  if (held.length === 0) return [];
  const take = held.splice(0, n);
  req.session.heldQuizQuestions = held;
  return take;
}

function pendingGarageActionsEqual(a, b) {
  if (!a || !b) return false;
  return (
    a.action === b.action &&
    String(a.buildId || '') === String(b.buildId || '') &&
    String(a.slotKey || '') === String(b.slotKey || '') &&
    String(a.partUid || '') === String(b.partUid || '') &&
    String((a.pitStop && a.pitStop.tournamentId) || '') === String((b.pitStop && b.pitStop.tournamentId) || '')
  );
}

function questionsGradeWithQuizBank(questions) {
  return Array.isArray(questions) && questions.some((q) => q && q.attemptId != null);
}

module.exports = {
  getUnansweredSessionQuestions,
  sessionHasUnansweredQuestion,
  stashUnansweredQuizQuestions,
  takeHeldQuizQuestions,
  pendingGarageActionsEqual,
  questionsGradeWithQuizBank,
};
